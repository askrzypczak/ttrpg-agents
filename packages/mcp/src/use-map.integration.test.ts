import {
  TableUnavailableError,
  type TableMapItem,
  type TablePort,
  type TableSceneMap,
  staticMonsterIndex,
} from "@ttrpg-agents/engine";
import { loadSrdDifficultyTables, loadSrdMonsters } from "@ttrpg-agents/srd";
import {
  SqliteEncounterDirectory,
  SqliteTokenArtRepository,
  SqliteTokenImageRepository,
  openDatabase,
} from "@ttrpg-agents/store-sqlite";
import { describe, expect, it } from "vitest";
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

/** Trollskull Manor: 3000x4000 px at 125 dpi on a 150-unit grid, rotated 270 (32 x 24 cells). */
const trollskull: TableMapItem = {
  id: "map-1",
  name: "Trollskull Manor",
  imageWidth: 3000,
  imageHeight: 4000,
  imageDpi: 125,
  imageOffset: { x: 0, y: 0 },
  position: { x: 0, y: 0 },
  rotation: 270,
  scale: { x: 1, y: 1 },
};

const sewers: TableMapItem = { ...trollskull, id: "map-2", name: "Sewers" };

function scene(...maps: TableMapItem[]): TableSceneMap {
  return { grid: { dpi: 150, type: "SQUARE" }, maps };
}

function contextWith(sceneMap: TablePort["sceneMap"]): ToolContext {
  const db = openDatabase(":memory:");
  return {
    table: {
      sceneStatus: () => Promise.reject(new Error("not stubbed")),
      sceneMap,
      sceneTokens: () => Promise.reject(new Error("not stubbed")),
      mapImage: () => Promise.reject(new Error("not stubbed")),
    },
    encounters: new SqliteEncounterDirectory(db),
    monsters: staticMonsterIndex(loadSrdMonsters()),
    creatures: makeTestCreatureRepository(),
    rng: { nextInt: () => 0 },
    now: () => new Date("2026-01-01T00:00:00Z"),
    newGroupId: () => "group",
    browser: { showPage: () => Promise.reject(new Error("not stubbed")) },
    setup: makeTestSetupPorts(),
    difficultyTables: loadSrdDifficultyTables(),
    party: makeTestPartyStore(),
    tokeniser: makeTestTokeniser(),
    imageSource: makeTestImageSource(),
    tooManyTokens: makeTestTooManyTokensIndex(),
    art: new SqliteTokenArtRepository(db),
    images: new SqliteTokenImageRepository(db),
    newCommandId: () => "command",
  };
}

async function useMap(
  ctx: ToolContext,
  args: unknown = {},
): Promise<ToolResult> {
  return tools.find((t) => t.name === "use_map")!.handler(ctx, args);
}

function text(r: ToolResult): string {
  return r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
}

describe("use_map", () => {
  it("`use_map` reports the map name and its 32 x 24 grid with column and row labels for the Trollskull transform", async () => {
    const ctx = contextWith(() => Promise.resolve(scene(trollskull)));
    const r = await useMap(ctx);
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Trollskull Manor");
    expect(text(r)).toContain("32 x 24");
    expect(text(r)).toContain("A-AF");
    expect(text(r)).toContain("1-24");
    expect(r.structuredContent).toEqual({
      encounter: "Encounter 1",
      summary: text(r),
      itemId: "map-1",
      name: "Trollskull Manor",
      cols: 32,
      rows: 24,
    });
  });

  it("`use_map` passes `name` to pick among several maps", async () => {
    const ctx = contextWith(() => Promise.resolve(scene(trollskull, sewers)));
    const r = await useMap(ctx, { name: "sewers" });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Sewers");
    expect(r.structuredContent?.itemId).toBe("map-2");
  });

  it("`use_map` returns an `isError` result carrying the port's `TableUnavailableError` message", async () => {
    const message = "no Owlbear GM tab is connected to the bridge";
    const ctx = contextWith(() =>
      Promise.reject(new TableUnavailableError(message)),
    );
    const r = await useMap(ctx);
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(message);
  });
});

describe("use_map per encounter", () => {
  it("`use_map` in one encounter leaves another encounter's map unchanged", async () => {
    const ctx = contextWith(() => Promise.resolve(scene(trollskull, sewers)));
    const tavern = ctx.encounters.createEncounter("Tavern");
    const sewerFight = ctx.encounters.createEncounter("Sewer fight");
    ctx.encounters.setCurrentEncounter(tavern.id);
    expect(
      (await useMap(ctx, { name: "Trollskull Manor" })).isError,
    ).toBeFalsy();

    ctx.encounters.setCurrentEncounter(sewerFight.id);
    const r = await useMap(ctx, { name: "Sewers" });

    expect(r.isError).toBeFalsy();
    expect(
      ctx.encounters.mapRepositoryFor(sewerFight.id).getActiveMap()?.itemId,
    ).toBe("map-2");
    expect(
      ctx.encounters.mapRepositoryFor(tavern.id).getActiveMap()?.itemId,
    ).toBe("map-1");
  });

  it("`use_map` records its undo record on the encounter whose map it set, even when another encounter becomes current while the table is read", async () => {
    const ctx: ToolContext = contextWith(() => {
      ctx.encounters.setCurrentEncounter(sewerFight.id);
      return Promise.resolve(scene(trollskull));
    });
    const tavern = ctx.encounters.createEncounter("Tavern");
    const sewerFight = ctx.encounters.createEncounter("Sewer fight");
    ctx.encounters.setCurrentEncounter(tavern.id);

    const r = await useMap(ctx);

    expect(r.isError).toBeFalsy();
    expect(ctx.encounters.getCurrentEncounter()?.id).toBe(sewerFight.id);
    expect(
      ctx.encounters.mapRepositoryFor(tavern.id).getActiveMap()?.itemId,
    ).toBe("map-1");
    expect(
      ctx.encounters.mapRepositoryFor(sewerFight.id).getActiveMap(),
    ).toBeUndefined();
    expect(
      ctx.encounters.repositoryFor(tavern.id).latestUndoRecord(),
    ).toMatchObject({ commandId: "command", command: "use_map" });
    expect(
      ctx.encounters.repositoryFor(sewerFight.id).latestUndoRecord(),
    ).toBeUndefined();
  });

  it("use_map in an open scene with no encounter registers the map on a new encounter bound to the scene", async () => {
    const ctx = contextWith(() => Promise.resolve(scene(trollskull)));
    const tavern = ctx.encounters.createEncounter("Tavern");
    ctx.encounters.setCurrentEncounter(tavern.id);
    ctx.encounters.setOpenScene("scene-1");

    const r = await useMap(ctx);

    expect(r.isError).toBeFalsy();
    const created = ctx.encounters
      .listEncounters()
      .filter((e) => e.id !== tavern.id);
    expect(created.map((e) => e.name)).toEqual(["Encounter 1"]);
    const encounter = created[0]!;
    expect(ctx.encounters.getOpenScene()).toEqual({
      sceneId: "scene-1",
      encounter,
    });
    expect(ctx.encounters.getCurrentEncounter()).toEqual(encounter);
    expect(
      ctx.encounters.mapRepositoryFor(encounter.id).getActiveMap()?.itemId,
    ).toBe("map-1");
    expect(
      ctx.encounters.mapRepositoryFor(tavern.id).getActiveMap(),
    ).toBeUndefined();
  });
});
