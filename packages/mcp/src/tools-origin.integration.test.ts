import {
  type ChangeOrigin,
  type EncounterDirectory,
  type EncounterRepository,
  type NewMonsterInstance,
  type Rng,
  resolveEncounter,
  staticMonsterIndex,
} from "@ttrpg-agents/engine";
import { loadSrdDifficultyTables, loadSrdMonsters } from "@ttrpg-agents/srd";
import {
  SqliteEncounterDirectory,
  SqliteTokenArtRepository,
  SqliteTokenImageRepository,
  openDatabase,
} from "@ttrpg-agents/store-sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import type { ToolContext } from "./context.js";
import { tools, type ToolResult } from "./tools.js";
import {
  makeTestCreatureRepository,
  makeTestPartyStore,
  makeTestImageSource,
  makeTestSetupPorts,
  makeTestTokeniser,
  makeTestTooManyTokensIndex,
} from "@ttrpg-agents/engine/testing";

const SHADOW = "srd-2024_shadow";
const seedOrigin: ChangeOrigin = { source: "table", commandId: "seed" };

const rng: Rng = { nextInt: (max) => 3 % max };

interface Write {
  method: string;
  origin: ChangeOrigin;
}

/** Delegates to `inner` and records the origin of every mutation. */
function recordingRepo(
  inner: EncounterRepository,
  writes: Write[],
): EncounterRepository {
  const record = (method: string, origin: ChangeOrigin): void => {
    writes.push({ method, origin });
  };
  return {
    listInstances: () => inner.listInstances(),
    addInstances: (build, origin) => (
      record("addInstances", origin),
      inner.addInstances(build, origin)
    ),
    applyDamage: (id, amount, origin) => (
      record("applyDamage", origin),
      inner.applyDamage(id, amount, origin)
    ),
    applyHealing: (id, amount, origin) => (
      record("applyHealing", origin),
      inner.applyHealing(id, amount, origin)
    ),
    removeInstances: (ids, origin) => (
      record("removeInstances", origin),
      inner.removeInstances(ids, origin)
    ),
    listRemovedInstances: () => inner.listRemovedInstances(),
    listRestoreSeqs: () => inner.listRestoreSeqs(),
    restoreInstances: (ids, name, origin) => (
      record("restoreInstances", origin),
      inner.restoreInstances(ids, name, origin)
    ),
    renameInstance: (id, name, origin) => (
      record("renameInstance", origin),
      inner.renameInstance(id, name, origin)
    ),
    setInitiative: (id, initiative, origin) => (
      record("setInitiative", origin),
      inner.setInitiative(id, initiative, origin)
    ),
    setGroupId: (id, groupId, origin) => (
      record("setGroupId", origin),
      inner.setGroupId(id, groupId, origin)
    ),
    setHp: (id, hp, origin) => (
      record("setHp", origin),
      inner.setHp(id, hp, origin)
    ),
    setMaxHp: (id, maxHp, origin) => (
      record("setMaxHp", origin),
      inner.setMaxHp(id, maxHp, origin)
    ),
    setArmorClass: (id, armorClass, origin) => (
      record("setArmorClass", origin),
      inner.setArmorClass(id, armorClass, origin)
    ),
    setStatsVisible: (id, visible, origin) => (
      record("setStatsVisible", origin),
      inner.setStatsVisible(id, visible, origin)
    ),
    setSpawnPositions: (positions, origin) => (
      record("setSpawnPositions", origin),
      inner.setSpawnPositions(positions, origin)
    ),
    changeMonsters: (changes, origin) => (
      record("changeMonsters", origin),
      inner.changeMonsters(changes, origin)
    ),
    clearEncounter: (origin) => (
      record("clearEncounter", origin),
      inner.clearEncounter(origin)
    ),
    noteCommand: (origin) => (
      record("noteCommand", origin),
      inner.noteCommand(origin)
    ),
    transaction: (fn) => inner.transaction(fn),
    latestUndoRecord: () => inner.latestUndoRecord(),
    forgetCommands: (ids) => inner.forgetCommands(ids),
  };
}

/** Delegates to `inner`, handing out each repository wrapped by `recordingRepo`. */
function recordingDirectory(
  inner: EncounterDirectory,
  writes: Write[],
): EncounterDirectory {
  return {
    listEncounters: () => inner.listEncounters(),
    createEncounter: (name) => inner.createEncounter(name),
    getCurrentEncounter: () => inner.getCurrentEncounter(),
    setCurrentEncounter: (id) => inner.setCurrentEncounter(id),
    findEncounterOfInstance: (id) => inner.findEncounterOfInstance(id),
    findLiveInstancesOfMonster: (key) => inner.findLiveInstancesOfMonster(key),
    repositoryFor: (id) => recordingRepo(inner.repositoryFor(id), writes),
    mapRepositoryFor: (id) => inner.mapRepositoryFor(id),
    getOpenScene: () => inner.getOpenScene(),
    setOpenScene: (sceneId) => inner.setOpenScene(sceneId),
    bindScene: (sceneId, encounterId) => inner.bindScene(sceneId, encounterId),
    setEncounterName: (encounterId, name) =>
      inner.setEncounterName(encounterId, name),
    findSceneOfEncounter: (encounterId) =>
      inner.findSceneOfEncounter(encounterId),
    transaction: (fn) => inner.transaction(fn),
  };
}

let ctx: ToolContext;
let writes: Write[];
let issuedCommandIds: string[];

beforeEach(() => {
  writes = [];
  issuedCommandIds = [];
  const db = openDatabase(":memory:");
  const inner = new SqliteEncounterDirectory(db);
  ctx = {
    table: {
      sceneStatus: () => Promise.reject(new Error("table not stubbed")),
      sceneMap: () => Promise.reject(new Error("not stubbed")),
      sceneTokens: () => Promise.reject(new Error("not stubbed")),
      mapImage: () => Promise.reject(new Error("not stubbed")),
    },
    encounters: recordingDirectory(inner, writes),
    monsters: staticMonsterIndex(loadSrdMonsters()),
    creatures: makeTestCreatureRepository(),
    rng,
    now: () => new Date("2026-01-01T00:00:00Z"),
    newGroupId: () => "group-1",
    browser: { showPage: () => Promise.reject(new Error("not stubbed")) },
    setup: makeTestSetupPorts(),
    difficultyTables: loadSrdDifficultyTables(),
    party: makeTestPartyStore(),
    tokeniser: makeTestTokeniser(),
    imageSource: makeTestImageSource(),
    tooManyTokens: makeTestTooManyTokensIndex(),
    art: new SqliteTokenArtRepository(db),
    images: new SqliteTokenImageRepository(db),
    newCommandId: () => {
      const id = `command-${String(issuedCommandIds.length + 1)}`;
      issuedCommandIds.push(id);
      return id;
    },
  };
});

async function call(name: string, args: unknown = {}): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.handler(ctx, args);
}

/** Seeds through the repository, then forgets the recorded seed write. */
function seed(...names: string[]): void {
  const items: NewMonsterInstance[] = names.map((displayName) => ({
    monsterKey: SHADOW,
    displayName,
    maxHp: 20,
    initiative: 10,
  }));
  repoOf(ctx).addInstances(() => items, seedOrigin);
  writes.length = 0;
}

/** The current encounter's repository (created when there is none), resolved as a tool call does. */
function repoOf(context: ToolContext): EncounterRepository {
  return context.encounters.repositoryFor(
    resolveEncounter(context.encounters, { writes: true }).encounter.id,
  );
}

describe("tool write origin", () => {
  it("add_monsters passes source mcp and a fresh commandId to the repository", async () => {
    const result = await call("add_monsters", {
      groups: [{ monster: SHADOW, count: 2 }],
    });

    expect(result.isError).toBeUndefined();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      method: "addInstances",
      origin: {
        source: "mcp",
        commandId: issuedCommandIds[0],
        command: "add_monsters",
      },
    });
    expect(issuedCommandIds).toHaveLength(1);
  });

  it("apply_damage, heal, set_hp, set_max_hp, set_armor_class, remove_monsters, rename_monster, set_initiative, set_stats_visibility and clear_encounter each pass source mcp to the repository", async () => {
    seed("Shadow 1", "Shadow 2");

    const calls: [string, unknown, string][] = [
      ["apply_damage", { target: "Shadow 1", amount: 3 }, "applyDamage"],
      ["heal", { target: "Shadow 1", amount: 1 }, "applyHealing"],
      ["set_hp", { target: "Shadow 1", hp: 12 }, "setHp"],
      ["set_max_hp", { target: "Shadow 1", maxHp: 25 }, "setMaxHp"],
      [
        "set_armor_class",
        { target: "Shadow 1", armorClass: 14 },
        "setArmorClass",
      ],
      [
        "rename_monster",
        { target: "Shadow 1", name: "Boss" },
        "renameInstance",
      ],
      [
        "set_initiative",
        { targets: ["Boss"], initiative: 15 },
        "setInitiative",
      ],
      [
        "set_stats_visibility",
        { targets: ["Boss"], visible: true },
        "setStatsVisible",
      ],
      ["remove_monsters", { targets: ["Boss"] }, "removeInstances"],
      ["clear_encounter", {}, "clearEncounter"],
    ];
    for (const [name, args, method] of calls) {
      writes.length = 0;
      const result = await call(name, args);

      expect(result.isError, name).toBeUndefined();
      expect(
        writes.map((w) => w.method),
        name,
      ).toEqual([method]);
      expect(writes[0]?.origin.source, name).toBe("mcp");
      expect(writes[0]?.origin.commandId, name).toMatch(/^command-/);
    }
  });

  it("restore_monsters passes source mcp and a fresh commandId to the repository", async () => {
    seed("Shadow 1", "Shadow 2");
    const removed = await call("remove_monsters", { targets: ["Shadow 2"] });
    expect(removed.isError).toBeUndefined();
    writes.length = 0;
    issuedCommandIds.length = 0;

    const result = await call("restore_monsters", { targets: ["Shadow 2"] });

    expect(result.isError).toBeUndefined();
    expect(writes).toEqual([
      {
        method: "restoreInstances",
        origin: {
          source: "mcp",
          commandId: issuedCommandIds[0],
          command: "restore_monsters",
        },
      },
    ]);
    expect(issuedCommandIds).toHaveLength(1);
  });

  it("restore_encounter passes source mcp and a fresh commandId to the repository", async () => {
    seed("Shadow 1", "Shadow 2");
    const cleared = await call("clear_encounter");
    expect(cleared.isError).toBeUndefined();
    writes.length = 0;
    issuedCommandIds.length = 0;

    const result = await call("restore_encounter");

    expect(result.isError).toBeUndefined();
    expect(writes).toEqual([
      {
        method: "restoreInstances",
        origin: {
          source: "mcp",
          commandId: issuedCommandIds[0],
          command: "restore_encounter",
        },
      },
    ]);
    expect(issuedCommandIds).toHaveLength(1);
  });

  it("two tool calls get different command ids", async () => {
    seed("Shadow 1");

    await call("apply_damage", { target: "Shadow 1", amount: 1 });
    await call("apply_damage", { target: "Shadow 1", amount: 1 });

    expect(writes).toHaveLength(2);
    expect(writes[0]?.origin.source).toBe("mcp");
    expect(writes[0]?.origin.commandId).not.toBe(writes[1]?.origin.commandId);
  });

  it("the writes within one tool call share one command id", async () => {
    seed("Shadow 1", "Shadow 2", "Shadow 3");

    const result = await call("set_stats_visibility", {
      targets: ["Shadow 1", "Shadow 2", "Shadow 3"],
      visible: true,
    });

    expect(result.isError).toBeUndefined();
    expect(writes).toHaveLength(3);
    expect(writes[0]?.origin.source).toBe("mcp");
    expect(new Set(writes.map((w) => w.origin.commandId)).size).toBe(1);
  });

  it("roll_initiative passes source mcp and one command id to every setInitiative write", async () => {
    seed("Shadow 1", "Shadow 2", "Shadow 3");

    const result = await call("roll_initiative", {
      targets: ["Shadow 1", "Shadow 2", "Shadow 3"],
      mode: "each",
    });

    expect(result.isError).toBeUndefined();
    expect(writes.map((w) => w.method)).toEqual([
      "setInitiative",
      "setInitiative",
      "setInitiative",
    ]);
    expect(issuedCommandIds).toHaveLength(1);
    for (const write of writes) {
      expect(write.origin).toEqual({
        source: "mcp",
        commandId: issuedCommandIds[0],
        command: "roll_initiative",
      });
    }
  });

  it("split_initiative and merge_initiative pass source mcp and one command id to every setGroupId and setInitiative write", async () => {
    seed("Shadow 1", "Shadow 2");
    const cases: [string, Record<string, unknown>, string[]][] = [
      [
        "split_initiative",
        { targets: ["Shadow 1", "Shadow 2"], roll: true },
        ["setGroupId", "setInitiative", "setGroupId", "setInitiative"],
      ],
      [
        "merge_initiative",
        { targets: ["Shadow 1", "Shadow 2"] },
        ["setGroupId", "setGroupId", "setInitiative"],
      ],
    ];
    for (const [name, args, methods] of cases) {
      if (name === "merge_initiative") {
        const [, second] = repoOf(ctx).listInstances();
        repoOf(ctx).setInitiative(second?.id ?? "", 1, seedOrigin);
      }
      writes.length = 0;
      issuedCommandIds.length = 0;

      const result = await call(name, args);

      expect(result.isError, name).toBeUndefined();
      expect(
        writes.map((w) => w.method),
        name,
      ).toEqual(methods);
      expect(issuedCommandIds, name).toHaveLength(1);
      for (const write of writes) {
        expect(write.origin, name).toEqual({
          source: "mcp",
          commandId: issuedCommandIds[0],
          command: name,
        });
      }
    }
  });

  it("reset_max_hp passes source mcp and one command id to every setMaxHp and setHp write", async () => {
    // At full HP with a max below the Shadow's average, so each reset raises
    // the max and then refills the HP.
    seed("Shadow 1", "Shadow 2");

    const result = await call("reset_max_hp", {
      targets: ["Shadow 1", "Shadow 2"],
      hp: "average",
    });

    expect(result.isError).toBeUndefined();
    expect(writes.map((w) => w.method).sort()).toEqual([
      "setHp",
      "setHp",
      "setMaxHp",
      "setMaxHp",
    ]);
    expect(issuedCommandIds).toHaveLength(1);
    for (const write of writes) {
      expect(write.origin).toEqual({
        source: "mcp",
        commandId: issuedCommandIds[0],
        command: "reset_max_hp",
      });
    }
  });

  it("every mutating tool passes its own name as the origin's command", async () => {
    seed("Shadow 1", "Shadow 2", "Shadow 3");
    const [, , third] = repoOf(ctx).listInstances();
    repoOf(ctx).setInitiative(third?.id ?? "", 1, seedOrigin);

    const calls: [string, unknown][] = [
      ["add_monsters", { groups: [{ monster: SHADOW, count: 1 }] }],
      ["apply_damage", { target: "Shadow 1", amount: 3 }],
      ["heal", { target: "Shadow 1", amount: 1 }],
      ["set_hp", { target: "Shadow 1", hp: 12 }],
      ["set_max_hp", { target: "Shadow 1", maxHp: 15 }],
      ["reset_max_hp", { targets: ["Shadow 1"], hp: "average" }],
      ["set_armor_class", { target: "Shadow 1", armorClass: 14 }],
      ["rename_monster", { target: "Shadow 1", name: "Boss" }],
      [
        "change_monster_type",
        { targets: ["Shadow 4"], monster: "srd-2024_wolf" },
      ],
      ["set_initiative", { targets: ["Boss"], initiative: 15 }],
      ["roll_initiative", { targets: ["Boss"] }],
      ["split_initiative", { targets: ["Shadow 2", "Shadow 3"] }],
      ["merge_initiative", { targets: ["Shadow 2", "Shadow 3"] }],
      ["set_stats_visibility", { targets: ["Boss"], visible: true }],
      ["remove_monsters", { targets: ["Boss"] }],
      ["restore_monsters", { targets: ["Boss"] }],
      ["clear_encounter", {}],
      ["restore_encounter", {}],
    ];
    for (const [name, args] of calls) {
      writes.length = 0;
      issuedCommandIds.length = 0;

      const result = await call(name, args);

      expect(result.isError, name).toBeUndefined();
      expect(writes.length, name).toBeGreaterThan(0);
      for (const write of writes) {
        expect(write.origin, `${name} ${write.method}`).toEqual({
          source: "mcp",
          commandId: issuedCommandIds[0],
          command: name,
        });
      }
    }
  });
});
