import {
  DomainError,
  NoSceneEncounterError,
  TargetError,
  addMonstersInRooms,
  assessDifficulty,
  canRestoreEncounter,
  changeMonsterTypeWithDefaultArt,
  compareByInitiative,
  createCreature,
  creatureChangesSchema,
  dndBeyondUrl,
  editCreature,
  formatColumnLabel,
  getMapImage,
  getSetupStatus,
  getTableStatus,
  listCreatures,
  listEncounterSummaries,
  listRooms,
  moveMonstersIntoRoom,
  noteCommandOnCurrentEncounter,
  previewMonstersInRooms,
  proposeRooms,
  removeCreature,
  removeRooms,
  mergeInitiative,
  renameEncounter,
  resetMaxHp,
  resolveEncounter,
  resolveParty,
  resolveTargets,
  restoreEncounterWithDefaultArt,
  restoreMonstersWithDefaultArt,
  rollInitiative,
  setRooms,
  setParty,
  splitInitiative,
  getMonsterByKey,
  searchMonsters,
  undoLastCommand,
  useEncounter,
  useMap,
  makeToken,
  setOwnTokenArt,
  setTooManyTokensVariant,
  tooManyTokensSheet,
  type ChangeOrigin,
  type DifficultyAssessment,
  type DefaultArtDeps,
  type DefaultArtOutcome,
  type EncounterRepository,
  type MadeToken,
  type MapRepository,
  type MonsterInstance,
  type Party,
  type PreviewInstance,
  type PreviewPlacement,
  type ResolvedEncounter,
  type RestoredMonster,
  type RoomPlacement,
  type SetOwnTokenArtResult,
  type SetTooManyTokensVariantResult,
  type TableArtWait,
  type TokenArtSource,
  type TokenImageMime,
  type TooManyTokensSheet,
  type UndoChange,
  type UndoField,
  type UndoNext,
} from "@ttrpg-agents/engine";
import { z } from "zod";
import type { ToolCallContext, ToolContext } from "./context.js";
import {
  creatureContent,
  formatCreatureCheck,
  formatKeptInstances,
} from "./creature-reply.js";
import { formatSetupStatus } from "./setup-status.js";
import {
  formatCr,
  formatSource,
  formatStatblock,
  signed,
} from "./statblock.js";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  [key: string]: unknown;
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/** A transport-free tool: the server layer only registers these. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  annotations?: ToolAnnotations;
  /** Validates `args` against `inputSchema`; domain errors become isError results. */
  handler(ctx: ToolContext, args: unknown): ToolResult | Promise<ToolResult>;
}

/**
 * A successful reply. The text is also the structured content's `summary`, so
 * a client that forwards only structured content still gets the reply.
 */
function ok(text: string, structured?: Record<string, unknown>): ToolResult {
  const result: ToolResult = { content: [{ type: "text", text }] };
  // `summary` last, so a tool's own `summary` key can never replace the text.
  if (structured) result.structuredContent = { ...structured, summary: text };
  return result;
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** The optional `encounter` argument: an encounter's name, any case. */
const encounterArgument = z
  .string()
  .min(1)
  .optional()
  .describe(
    "The encounter to act on, by name (any case). Default: the open scene's encounter, or with no scene open the current one. With no scene open, naming one makes it current.",
  );

/**
 * The reply of a call that resolved its encounter: its first text block begins
 * with `New encounter: <name>` when the call created it, else with
 * `Encounter: <name>` when the engine says to mention it; structured content,
 * where the reply has one, carries the name as `encounter` and the decorated
 * text as `summary`.
 */
function withEncounter(
  result: ToolResult,
  resolved: ResolvedEncounter,
): ToolResult {
  const { name } = resolved.encounter;
  const line = resolved.created
    ? `New encounter: ${name}`
    : resolved.mention
      ? `Encounter: ${name}`
      : undefined;
  const first = result.content.findIndex((block) => block.type === "text");
  const content =
    line === undefined
      ? result.content
      : result.content.map((block, index) =>
          index === first && block.type === "text"
            ? { ...block, text: `${line}\n\n${block.text}` }
            : block,
        );
  const decorated: ToolResult = { ...result, content };
  if (result.structuredContent) {
    const summary = result.structuredContent["summary"];
    decorated.structuredContent = {
      ...result.structuredContent,
      encounter: name,
      summary:
        line !== undefined && typeof summary === "string"
          ? `${line}\n\n${summary}`
          : summary,
    };
  }
  return decorated;
}

function defineTool<S extends z.ZodRawShape>(def: {
  name: string;
  description: string;
  inputSchema: S;
  annotations?: ToolAnnotations;
  /**
   * The call resolves its encounter with the write form, which creates one in
   * an open scene with no encounter; otherwise with the read form.
   */
  startsEncounter?: boolean;
  /**
   * The tool reads or changes an encounter: its input takes an optional
   * `encounter` name, and its reply names the encounter it acted on.
   */
  takesEncounter?: boolean;
  /**
   * `origin()` is the origin of every write in one call: source `mcp`, one
   * command id minted on first use, and the tool's name as its command.
   */
  run(
    ctx: ToolCallContext,
    args: z.infer<z.ZodObject<S>>,
    origin: () => ChangeOrigin,
  ): ToolResult | Promise<ToolResult>;
}): ToolDefinition {
  const inputSchema: z.ZodRawShape = def.takesEncounter
    ? { ...def.inputSchema, encounter: encounterArgument }
    : def.inputSchema;
  const schema = z.object(inputSchema);
  return {
    name: def.name,
    description: def.description,
    inputSchema,
    annotations: def.annotations,
    handler(ctx, args) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        return fail(`Invalid arguments: ${issues}`);
      }
      const domainErrorToResult = (e: unknown): ToolResult => {
        if (e instanceof DomainError) {
          return fail(e.message);
        }
        throw e;
      };
      let minted: ChangeOrigin | undefined;
      const origin = (): ChangeOrigin => {
        minted ??= {
          source: "mcp",
          commandId: ctx.newCommandId(),
          command: def.name,
        };
        return minted;
      };
      // The call's encounter is resolved by the engine's rule on the first
      // access of `repo` or `maps` and kept for the rest of the call, so a
      // tool that never reads it creates none and a switch of the current
      // encounter mid-call moves neither repository. In an open scene with no
      // encounter only a tool that starts an encounter creates one (the write
      // form); every other tool fails there (the read form), as a domain
      // error reply. A tool that takes an encounter passes the one named in
      // its `encounter` argument.
      const data = parsed.data as z.infer<z.ZodObject<S>>;
      const named = def.takesEncounter
        ? (parsed.data as { encounter?: string }).encounter
        : undefined;
      let resolved: ResolvedEncounter | undefined;
      const callEncounterId = (): string =>
        (resolved ??= resolveEncounter(ctx.encounters, {
          ...(named !== undefined && { name: named }),
          writes: def.startsEncounter === true,
        })).encounter.id;
      // A reply names the encounter the call resolved; a call whose
      // resolution failed, or that never resolved one, is left as it is.
      const decorate = (result: ToolResult): ToolResult =>
        def.takesEncounter && resolved
          ? withEncounter(result, resolved)
          : result;
      let repo: EncounterRepository | undefined;
      let maps: MapRepository | undefined;
      const callCtx: ToolCallContext = {
        ...ctx,
        get repo(): EncounterRepository {
          repo ??= ctx.encounters.repositoryFor(callEncounterId());
          return repo;
        },
        get maps(): MapRepository {
          maps ??= ctx.encounters.mapRepositoryFor(callEncounterId());
          return maps;
        },
      };
      try {
        const result = def.run(callCtx, data, origin);
        return result instanceof Promise
          ? result.catch(domainErrorToResult).then(decorate)
          : decorate(result);
      } catch (e) {
        return decorate(domainErrorToResult(e));
      }
    },
  };
}

function cell(value: string | number | null): string {
  return String(value ?? "-").replaceAll("|", "\\|");
}

function table(headers: string[], rows: (string | number | null)[][]): string {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ].join("\n");
}

function instanceView(i: MonsterInstance): Record<string, unknown> {
  return {
    id: i.id,
    name: i.displayName,
    monsterKey: i.monsterKey,
    hp: i.currentHp,
    maxHp: i.maxHp,
    initiative: i.initiative,
    armorClass: i.armorClass,
  };
}

const searchMonstersTool = defineTool({
  name: "search_monsters",
  annotations: { readOnlyHint: true },
  description:
    "Search monsters by name (case-insensitive, plural-tolerant). Also matches older SRD 5.1 names (aliases) and says when a monster was renamed. Returns up to 10 matches with their keys.",
  inputSchema: { query: z.string() },
  run(ctx, { query }) {
    const matches = searchMonsters(ctx.monsters, query).slice(0, 10);
    if (matches.length === 0) {
      return ok(`No monsters match "${query}".`, { results: [] });
    }
    const renames = matches.flatMap((m) =>
      m.alias === undefined
        ? []
        : [`${m.alias} is now ${m.monster.name} (${m.monster.source.book}).`],
    );
    return ok(
      [
        ...renames,
        table(
          ["key", "name", "CR", "source"],
          matches.map(({ monster: m }) => [m.key, m.name, m.cr, m.source.book]),
        ),
      ].join("\n"),
      {
        results: matches.map(({ monster: m, alias }) => ({
          key: m.key,
          name: m.name,
          cr: m.cr,
          source: m.source,
          ...(alias === undefined ? {} : { alias }),
        })),
      },
    );
  },
});

/** The error for a key that names no monster, shared by the statblock tools. */
function unknownMonster(key: string): ToolResult {
  return fail(`Unknown monster "${key}". Use search_monsters to find keys.`);
}

const getStatblockTool = defineTool({
  name: "get_statblock",
  annotations: { readOnlyHint: true },
  description: "Get the full statblock of a monster by its exact key.",
  inputSchema: { key: z.string() },
  run(ctx, { key }) {
    const monster = getMonsterByKey(ctx.monsters, key);
    if (!monster) return unknownMonster(key);
    return ok(formatStatblock(monster), { monster });
  },
});

const openStatblockTool = defineTool({
  name: "open_statblock",
  annotations: { readOnlyHint: true },
  description:
    "Open a monster's D&D Beyond 2024 Monster Manual page in the DM's default browser, by its exact key; replies with the link. The page needs a D&D Beyond login that owns the 2024 Monster Manual.",
  inputSchema: { key: z.string() },
  async run(ctx, { key }) {
    const monster = getMonsterByKey(ctx.monsters, key);
    if (!monster) return unknownMonster(key);
    const url = dndBeyondUrl(ctx.monsters, monster);
    if (url === undefined) {
      const reply = `${monster.name} has no D&D Beyond 2024 page. Use get_statblock for its statblock.`;
      return ok(reply, { key, url: null, opened: false });
    }
    try {
      await ctx.browser.showPage(url);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return ok(
        `Could not open a browser (${reason}). D&D Beyond page for ${monster.name}: ${url}`,
        { key, url, opened: false },
      );
    }
    return ok(`Opened the D&D Beyond page for ${monster.name}: ${url}`, {
      key,
      url,
      opened: true,
    });
  },
});

/** The add_monsters input, shared with preview_monsters so the same arguments validate the same way. */
const addMonstersInput = {
  groups: z.array(
    z.object({
      monster: z.string().describe("Monster key, e.g. srd-2024_shadow"),
      count: z.number().int().min(1),
      hp: z.enum(["rolled", "average"]).optional(),
      statsVisible: z
        .boolean()
        .optional()
        .describe(
          "Players can see the Stat Bubbles (HP/AC); default false, GM-only",
        ),
      room: z
        .string()
        .min(1)
        .optional()
        .describe(
          "A saved room of the map in use, by name (any case); its monsters are placed on free cells in that room. Needs the bridge running.",
        ),
      join: z
        .string()
        .min(1)
        .optional()
        .describe(
          "A monster already in the encounter, by id or exact name: this group's monsters join its initiative group and take its current initiative (no roll), and its stats visibility unless statsVisible is set",
        ),
    }),
  ),
  initiative: z
    .enum(["group", "each", "none"])
    .optional()
    .describe(
      "group: one roll per group (default); each: one roll per monster; none: no roll, and new monsters start with no initiative. A group with join rolls none and takes its member's initiative in every mode",
    ),
};

const addMonstersTool = defineTool({
  name: "add_monsters",
  takesEncounter: true,
  annotations: { destructiveHint: false },
  startsEncounter: true,
  description:
    "Add groups of monsters to the encounter in one call. Rolls HP (or uses average) and initiative (initiative none: no roll, new monsters start with no initiative and stay out of the Initiative Tracker), and numbers names automatically. A group's optional room places its monsters on free cells of that saved room of the map in use (needs the bridge running). A group's optional join names a monster already in the encounter (id or exact name): its monsters join that monster's initiative group and take its current initiative, without a roll.",
  inputSchema: addMonstersInput,
  async run(ctx, { groups, initiative }, origin) {
    const result = await addMonstersInRooms(
      {
        repo: ctx.repo,
        monsters: ctx.monsters,
        rng: ctx.rng,
        now: ctx.now,
        newGroupId: ctx.newGroupId,
        table: ctx.table,
        maps: ctx.maps,
        defaultArt: defaultArtDeps(ctx),
      },
      groups,
      origin(),
      initiative === undefined ? {} : { initiative },
    );
    const artLines = defaultArtLines(result.art);
    const text = [
      table(
        ["id", "name", "AC", "HP", "initiative"],
        result.instances.map((i) => [
          i.id,
          i.name,
          i.ac,
          i.maxHp,
          i.initiative,
        ]),
      ),
      ...placementLines(result.placements, result.instances).flatMap((line) => [
        "",
        line,
      ]),
      ...(result.moved ? ["", movedLine] : []),
      ...(artLines.length > 0 ? ["", ...artLines] : []),
      ...(result.rolls.length > 0
        ? [
            "",
            "Rolls:",
            ...result.rolls.map(
              (r) =>
                `- ${r.label ?? r.expression}: ${r.expression} = ${String(r.total)}`,
            ),
          ]
        : []),
    ].join("\n");
    return ok(text, {
      instances: result.instances,
      rolls: result.rolls,
      placements: result.placements,
      mapMoved: result.moved,
    });
  },
});

const previewMonstersTool = defineTool({
  name: "preview_monsters",
  takesEncounter: true,
  annotations: { readOnlyHint: true },
  description:
    "Preview an add_monsters call without adding anything: same groups and initiative, same checks. Returns each would-be monster's name, AC, average HP with its dice, initiative modifier (- with initiative none; for a group with join, that monster's initiative) and footprint; with a room, the cells they would take or which would not fit (needs the bridge running). Nothing is stored or rolled.",
  inputSchema: addMonstersInput,
  async run(ctx, { groups, initiative }) {
    const preview = await previewMonstersInRooms(
      {
        repo: ctx.repo,
        monsters: ctx.monsters,
        table: ctx.table,
        maps: ctx.maps,
      },
      groups,
      initiative === undefined ? {} : { initiative },
    );
    const text = [
      "Preview only: nothing was added or rolled.",
      "",
      table(
        ["name", "AC", "HP", "initiative", "footprint"],
        preview.instances.map((i) => [
          i.name,
          i.ac,
          `${String(i.averageHp)} (${i.hpDice})`,
          i.joins !== null
            ? `${String(i.joins.initiative ?? "-")} (joins ${i.joins.name})`
            : initiative === "none"
              ? "-"
              : signed(i.initiativeModifier),
          `${String(i.footprint)} x ${String(i.footprint)}`,
        ]),
      ),
      ...previewPlacementLines(preview.placements, preview.instances).flatMap(
        (line) => ["", line],
      ),
      ...(preview.moved ? ["", movedLine] : []),
    ].join("\n");
    return ok(text, {
      instances: preview.instances,
      placements: preview.placements,
      mapMoved: preview.moved,
    });
  },
});

const moveMonstersTool = defineTool({
  name: "move_monsters",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Move existing monsters, by instance id or exact name, into a saved room of the map in use: each gets a free cell there and its token moves on the table, keeping its id, HP, initiative and name. All targets must resolve, otherwise nothing is moved. Monsters left without a free cell stay where they are. Needs the bridge running.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    room: z
      .string()
      .min(1)
      .describe("A saved room of the map in use, by name (any case)."),
  },
  async run(ctx, { targets, room }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was moved.`);
      }
      throw e;
    }
    const result = await moveMonstersIntoRoom(
      { repo: ctx.repo, table: ctx.table, maps: ctx.maps },
      resolved.map((i) => i.id),
      room,
      origin(),
    );
    return ok(
      withMovedLine(moveLines(result.placements).join("\n\n"), result.moved),
      { placements: result.placements, mapMoved: result.moved },
    );
  },
});

const listEncounterTool = defineTool({
  name: "list_encounter",
  takesEncounter: true,
  annotations: { readOnlyHint: true },
  description:
    "List an encounter's monsters in initiative order (highest first), with each monster's AC, HP and initiative.",
  inputSchema: {},
  run(ctx) {
    const instances = ctx.repo.listInstances().sort(compareByInitiative);
    const restorable = ctx.repo.listRemovedInstances();
    const removed = restorable.filter((r) => !r.cleared).map((r) => r.instance);
    const cleared = restorable.filter((r) => r.cleared).map((r) => r.instance);
    const body =
      instances.length === 0
        ? "The encounter is empty."
        : table(
            ["id", "name", "AC", "HP", "initiative"],
            instances.map((i) => [
              i.id,
              i.displayName,
              i.armorClass,
              `${String(i.currentHp)}/${String(i.maxHp)}`,
              i.initiative,
            ]),
          );
    const removedLine =
      removed.length === 0
        ? []
        : [
            `Removed, can be restored: ${removed.map((i) => i.displayName).join(", ")}.`,
          ];
    const clearedLine = clearedListLine(cleared);
    return ok([body, ...removedLine, ...clearedLine].join("\n\n"), {
      instances: instances.map(instanceView),
      removed: removed.map(instanceView),
      cleared: cleared.map(instanceView),
    });
  },
});

function hpTool(kind: "damage" | "heal"): ToolDefinition {
  const damage = kind === "damage";
  return defineTool({
    name: damage ? "apply_damage" : "heal",
    takesEncounter: true,
    description: damage
      ? "Apply damage to a monster (HP clamped at 0). Target is an instance id or exact name."
      : "Heal a monster (HP clamped at max). Target is an instance id or exact name.",
    inputSchema: { target: z.string(), amount: z.number().int().min(0) },
    run(ctx, { target, amount }, origin) {
      const [instance] = resolveTargets(ctx.repo.listInstances(), [target]);
      if (!instance) return fail(`Unknown target "${target}"`);
      const { before, after } = damage
        ? ctx.repo.applyDamage(instance.id, amount, origin())
        : ctx.repo.applyHealing(instance.id, amount, origin());
      return ok(
        `${after.displayName}: ${String(before.currentHp)} -> ${String(after.currentHp)}/${String(after.maxHp)} HP`,
        { instance: instanceView(after) },
      );
    },
  });
}

const setHpTool = defineTool({
  name: "set_hp",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Set a monster's current HP to an exact value (clamped to 0..max HP). Target is an instance id or exact name.",
  inputSchema: { target: z.string(), hp: z.number().int() },
  run(ctx, { target, hp }, origin) {
    const [instance] = resolveTargets(ctx.repo.listInstances(), [target]);
    // Defensive: resolveTargets throws for an unknown target.
    if (!instance) return fail(`Unknown target "${target}"`);
    const { before, after } = ctx.repo.setHp(instance.id, hp, origin());
    return ok(
      `${after.displayName}: HP ${String(before.currentHp)} -> ${String(after.currentHp)}/${String(after.maxHp)}${clampNote(hp, after.currentHp, "lowered to max HP")}`,
      { instance: instanceView(after), before: instanceView(before) },
    );
  },
});

const setMaxHpTool = defineTool({
  name: "set_max_hp",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Set a monster's max HP to an exact value (at least 1); current HP is lowered if above the new max, never raised. Target is an instance id or exact name.",
  inputSchema: { target: z.string(), maxHp: z.number().int() },
  run(ctx, { target, maxHp }, origin) {
    const [instance] = resolveTargets(ctx.repo.listInstances(), [target]);
    // Defensive: resolveTargets throws for an unknown target.
    if (!instance) return fail(`Unknown target "${target}"`);
    const { before, after } = ctx.repo.setMaxHp(instance.id, maxHp, origin());
    return ok(
      `${after.displayName}: max HP ${String(before.maxHp)} -> ${String(after.maxHp)}, HP ${String(before.currentHp)} -> ${String(after.currentHp)}/${String(after.maxHp)}${clampNote(maxHp, after.maxHp)}`,
      { instance: instanceView(after), before: instanceView(before) },
    );
  },
});

const resetMaxHpTool = defineTool({
  name: "reset_max_hp",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Set monsters' max HP to their statblock average (hp average) or a new roll of their HP dice (hp rolled). A monster at full HP stays at full HP; a damaged one keeps its current HP, lowered to the new max if above it. Targets are instance ids or exact names. All targets must resolve, otherwise nothing changes.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    hp: z.enum(["average", "rolled"]),
  },
  run(ctx, { targets, hp }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const result = resetMaxHp(
      { repo: ctx.repo, monsters: ctx.monsters, rng: ctx.rng, now: ctx.now },
      resolved.map((i) => i.id),
      hp,
      origin(),
    );
    const lines = result.instances.map(
      ({ before, after }) =>
        `${after.displayName}: max HP ${String(before.maxHp)} -> ${String(after.maxHp)}, HP ${String(before.currentHp)} -> ${String(after.currentHp)}/${String(after.maxHp)}`,
    );
    const rollLines = result.rolls.map(
      (r) =>
        `- ${r.label ?? r.expression}: ${r.expression} = ${String(r.total)}`,
    );
    const text = [
      ...lines,
      ...(rollLines.length > 0 ? ["", "Rolls:", ...rollLines] : []),
    ].join("\n");
    return ok(text, {
      instances: result.instances.map((c) => instanceView(c.after)),
      before: result.instances.map((c) => instanceView(c.before)),
      rolls: result.rolls,
    });
  },
});

const setArmorClassTool = defineTool({
  name: "set_armor_class",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Set a monster's armor class to an exact value (at least 0). Target is an instance id or exact name.",
  inputSchema: { target: z.string(), armorClass: z.number().int() },
  run(ctx, { target, armorClass }, origin) {
    const [instance] = resolveTargets(ctx.repo.listInstances(), [target]);
    // Defensive: resolveTargets throws for an unknown target.
    if (!instance) return fail(`Unknown target "${target}"`);
    const before = instance.armorClass;
    const updated = ctx.repo.setArmorClass(instance.id, armorClass, origin());
    return ok(
      `${updated.displayName}: AC ${String(before ?? "unset")} -> ${String(updated.armorClass)}${clampNote(armorClass, updated.armorClass)}`,
      {
        instance: instanceView(updated),
        armorClass: updated.armorClass,
        before,
      },
    );
  },
});

const removeMonstersTool = defineTool({
  name: "remove_monsters",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Remove monsters by instance id or exact name. All targets must resolve, otherwise nothing is removed.",
  inputSchema: { targets: z.array(z.string()).min(1) },
  run(ctx, { targets }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was removed.`);
      }
      throw e;
    }
    const removed = ctx.repo.removeInstances(
      resolved.map((i) => i.id),
      origin(),
    );
    const names = removed.map((i) => i.displayName);
    return ok(`Removed ${String(names.length)}: ${names.join(", ")}`, {
      removed: removed.map(instanceView),
    });
  },
});

/** The reply of a restore: "Restored N: name (HP, was old name), ...", then the default art lines. */
function restoredReply(
  restored: readonly RestoredMonster[],
  art: readonly DefaultArtOutcome[],
): ToolResult {
  const parts = restored.map(({ instance, renamedFrom }) => {
    const hp = `${String(instance.currentHp)}/${String(instance.maxHp)} HP`;
    const was = renamedFrom === null ? "" : `, was ${renamedFrom}`;
    return `${instance.displayName} (${hp}${was})`;
  });
  const artLines = defaultArtLines(art);
  const text = [
    `Restored ${String(restored.length)}: ${parts.join(", ")}`,
    ...(artLines.length > 0 ? ["", ...artLines] : []),
  ].join("\n");
  return ok(text, {
    restored: restored.map(({ instance, renamedFrom }) => ({
      ...instanceView(instance),
      renamedFrom,
    })),
  });
}

const restoreMonstersTool = defineTool({
  name: "restore_monsters",
  takesEncounter: true,
  annotations: { destructiveHint: false },
  description:
    "Bring back monsters removed from the encounter, by instance id or exact name, with the HP, initiative and group they had. All targets must resolve, otherwise nothing is restored. list_encounter names what can be restored; a name taken meanwhile gets a new number.",
  inputSchema: { targets: z.array(z.string()).min(1) },
  async run(ctx, { targets }, origin) {
    let result: { restored: RestoredMonster[]; art: DefaultArtOutcome[] };
    try {
      result = await restoreMonstersWithDefaultArt(
        {
          repo: ctx.repo,
          monsters: ctx.monsters,
          defaultArt: defaultArtDeps(ctx),
        },
        targets,
        origin(),
      );
    } catch (e) {
      if (e instanceof DomainError) {
        return fail(`${e.message}. Nothing was restored.`);
      }
      throw e;
    }
    return restoredReply(result.restored, result.art);
  },
});

const renameMonsterTool = defineTool({
  name: "rename_monster",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Rename a monster. Target is an instance id or exact name; the new name must be non-empty and not used by another monster.",
  inputSchema: { target: z.string(), name: z.string() },
  run(ctx, { target, name }, origin) {
    const [instance] = resolveTargets(ctx.repo.listInstances(), [target]);
    // Defensive: resolveTargets throws for an unknown target.
    if (!instance) return fail(`Unknown target "${target}"`);
    const updated = ctx.repo.renameInstance(instance.id, name, origin());
    return ok(`${instance.displayName} renamed to ${updated.displayName}`, {
      instance: instanceView(updated),
    });
  },
});

const changeMonsterTypeTool = defineTool({
  name: "change_monster_type",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Change monsters to another monster type, keeping their tokens' places. Targets are instance ids or exact names; monster is a monster key. Each gets a new numbered name and the new monster's max HP (hp: rolled by default, or average), AC and size; damage taken, the initiative roll (with the new modifier), group and stats visibility are kept. All targets must resolve, otherwise nothing changes.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    monster: z.string(),
    hp: z.enum(["rolled", "average"]).optional(),
  },
  async run(ctx, { targets, monster, hp }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const result = await changeMonsterTypeWithDefaultArt(
      {
        repo: ctx.repo,
        monsters: ctx.monsters,
        rng: ctx.rng,
        now: ctx.now,
        defaultArt: defaultArtDeps(ctx),
      },
      resolved.map((i) => i.id),
      monster,
      hp ?? "rolled",
      origin(),
    );
    const lines = result.instances.map(
      ({ before, after, noLongerFits, initiativeRoll }) => {
        const kept =
          initiativeRoll !== null &&
          after.initiative !== null &&
          after.initiative !== before.initiative
            ? ` (kept roll ${String(initiativeRoll)}, modifier ${signed(after.initiative - initiativeRoll)})`
            : "";
        const line = `${typeChangeLine(before, after)}${kept}`;
        return noLongerFits
          ? `${line}; no longer fits its cell (now ${String(after.footprint)}x${String(after.footprint)} cells)`
          : line;
      },
    );
    const rollLines = result.rolls.map(
      (r) =>
        `- ${r.label ?? r.expression}: ${r.expression} = ${String(r.total)}`,
    );
    const artLines = defaultArtLines(result.art);
    const text = [
      ...lines,
      ...(artLines.length > 0 ? ["", ...artLines] : []),
      ...(rollLines.length > 0 ? ["", "Rolls:", ...rollLines] : []),
    ].join("\n");
    return ok(text, {
      instances: result.instances.map((c) => instanceView(c.after)),
      before: result.instances.map((c) => instanceView(c.before)),
      noLongerFits: result.instances
        .filter((c) => c.noLongerFits)
        .map((c) => c.after.displayName),
      rolls: result.rolls,
    });
  },
});

const setInitiativeTool = defineTool({
  name: "set_initiative",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Set the initiative of one or more monsters to one exact value. Targets are instance ids or exact names. initiative null clears it: the monsters have no initiative and their tokens leave the Initiative Tracker until roll_initiative or set_initiative gives them one. All targets must resolve, otherwise nothing changes.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    initiative: z.number().int().nullable(),
  },
  run(ctx, { targets, initiative }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const changed = resolved.map((instance) => ({
      before: instance.initiative,
      updated: ctx.repo.setInitiative(instance.id, initiative, origin()),
    }));
    const text = changed
      .map(
        ({ before, updated }) =>
          `${updated.displayName}: initiative ${String(before ?? "unset")} -> ${String(updated.initiative ?? "unset")}`,
      )
      .join("\n");
    return ok(text, {
      instances: changed.map(({ before, updated }) => ({
        ...instanceView(updated),
        before,
      })),
    });
  },
});

const rollInitiativeTool = defineTool({
  name: "roll_initiative",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Roll initiative (1d20 plus the monster's initiative modifier) for monsters already in the encounter, replacing any value they have. Targets are instance ids or exact names. mode group (default): named monsters of one group share one roll; each: one roll per monster. All targets must resolve, otherwise nothing changes.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    mode: z.enum(["group", "each"]).optional(),
  },
  run(ctx, { targets, mode }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const result = rollInitiative(
      { repo: ctx.repo, monsters: ctx.monsters, rng: ctx.rng, now: ctx.now },
      resolved.map((i) => i.id),
      origin(),
      mode,
    );
    const text = result.instances
      .map(
        (r) =>
          `${r.instance.displayName}: initiative ${String(r.before ?? "unset")} -> ${String(r.instance.initiative)} (d20 ${String(r.roll)}, modifier ${signed(r.modifier)})`,
      )
      .join("\n");
    return ok(text, {
      instances: result.instances.map((r) => ({
        ...instanceView(r.instance),
        before: r.before,
        roll: r.roll,
        modifier: r.modifier,
      })),
      rolls: result.rolls,
    });
  },
});

const splitInitiativeTool = defineTool({
  name: "split_initiative",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Give each named monster its own initiative group, so it acts on its own. Targets are instance ids or exact names. Each keeps its initiative unless roll is true, then each rolls its own. All targets must resolve, otherwise nothing changes.",
  inputSchema: {
    targets: z.array(z.string()).min(1),
    roll: z.boolean().optional(),
  },
  run(ctx, { targets, roll }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const result = splitInitiative(
      {
        repo: ctx.repo,
        monsters: ctx.monsters,
        rng: ctx.rng,
        now: ctx.now,
        newGroupId: ctx.newGroupId,
      },
      resolved.map((i) => i.id),
      origin(),
      { roll: roll === true },
    );
    const text = result.instances
      .map((r) => {
        const after = String(r.instance.initiative ?? "unset");
        if (r.rolled === undefined) {
          return `${r.instance.displayName}: own initiative group, initiative ${after}`;
        }
        const before = String(r.before ?? "unset");
        return `${r.instance.displayName}: own initiative group, initiative ${before} -> ${after} (d20 ${String(r.rolled.roll)}, modifier ${signed(r.rolled.modifier)})`;
      })
      .join("\n");
    return ok(text, {
      instances: result.instances.map((r) => ({
        ...instanceView(r.instance),
        before: r.before,
        ...(r.rolled === undefined
          ? {}
          : { roll: r.rolled.roll, modifier: r.rolled.modifier }),
      })),
      rolls: result.rolls,
    });
  },
});

const mergeInitiativeTool = defineTool({
  name: "merge_initiative",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Put the named monsters into one initiative group, so they act together. Targets are instance ids or exact names; each takes the initiative of the first named monster that has one, without a roll. All targets must resolve, otherwise nothing changes.",
  inputSchema: { targets: z.array(z.string()).min(1) },
  run(ctx, { targets }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const result = mergeInitiative(
      { repo: ctx.repo, newGroupId: ctx.newGroupId },
      resolved.map((i) => i.id),
      origin(),
    );
    const names = result.instances.map((r) => r.instance.displayName);
    const shared = String(result.initiative ?? "unset");
    const lines = [
      `One initiative group: ${names.join(", ")}; shared initiative ${shared}.`,
      ...result.instances.map(
        (r) =>
          `${r.instance.displayName}: initiative ${String(r.before ?? "unset")} -> ${String(r.instance.initiative ?? "unset")}`,
      ),
    ];
    return ok(lines.join("\n"), {
      instances: result.instances.map((r) => ({
        ...instanceView(r.instance),
        before: r.before,
      })),
      initiative: result.initiative,
    });
  },
});

const setStatsVisibilityTool = defineTool({
  name: "set_stats_visibility",
  takesEncounter: true,
  annotations: { destructiveHint: false },
  description:
    "Reveal monsters' stats to players (visible: true) or hide them again (visible: false). Targets are instance ids or exact names. All targets must resolve, otherwise nothing changes.",
  inputSchema: { targets: z.array(z.string()).min(1), visible: z.boolean() },
  run(ctx, { targets, visible }, origin) {
    let resolved: MonsterInstance[];
    try {
      resolved = resolveTargets(ctx.repo.listInstances(), targets);
    } catch (e) {
      if (e instanceof TargetError) {
        return fail(`${e.message}. Nothing was changed.`);
      }
      throw e;
    }
    const updated = resolved.map((i) =>
      ctx.repo.setStatsVisible(i.id, visible, origin()),
    );
    const names = updated.map((i) => i.displayName).join(", ");
    return ok(
      `${visible ? "Revealed stats to players" : "Hid stats from players"}: ${names}`,
      { instances: updated.map(instanceView) },
    );
  },
});

const clearEncounterTool = defineTool({
  name: "clear_encounter",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Remove every monster from the encounter. The cleared monsters can be brought back with restore_encounter.",
  inputSchema: {},
  run(ctx, _args, origin) {
    const cleared = ctx.repo.clearEncounter(origin());
    if (cleared.length === 0) {
      return ok("The encounter is already empty; nothing was cleared.", {
        removed: 0,
        cleared: [],
      });
    }
    const count = cleared.length;
    const names = cleared.map((i) => i.displayName).join(", ");
    const pronoun = count === 1 ? "It" : "They";
    return ok(
      `Cleared ${String(count)} ${count === 1 ? "monster" : "monsters"}: ${names}. ${pronoun} can be restored with restore_encounter.`,
      { removed: count, cleared: cleared.map(instanceView) },
    );
  },
});

const restoreEncounterTool = defineTool({
  name: "restore_encounter",
  takesEncounter: true,
  annotations: { destructiveHint: false },
  description:
    "Bring back every monster the last clear_encounter removed, with the HP, initiative, group and stats visibility they had; their tokens are created again. Monsters added since stay; a name taken meanwhile gets a new number. Fails when nothing cleared is left to restore.",
  inputSchema: {},
  async run(ctx, _args, origin) {
    const { restored, art } = await restoreEncounterWithDefaultArt(
      {
        repo: ctx.repo,
        monsters: ctx.monsters,
        defaultArt: defaultArtDeps(ctx),
      },
      origin(),
    );
    return restoredReply(restored, art);
  },
});

const undoTool = defineTool({
  name: "undo",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Undo the agent's last encounter change; say it again to go one change further back (no redo). A value changed at the table since is left as set there. The reply ends with what the next undo would reverse. Does not undo clear_encounter (use restore_encounter). Map and room changes (use_map, set_rooms, remove_rooms), encounter renames and bindings (rename_encounter, use_encounter), creature changes (create_creature, edit_creature, remove_creature), party changes (set_party) and token art changes (set_token_art) are not undone: when one is the last change, undo says so, changes nothing and names what the next undo would reach.",
  inputSchema: {},
  run(ctx, _args, origin) {
    const snapshot = ctx.repo.listInstances();
    const result = undoLastCommand(ctx.repo, origin());
    const view: UndoView = {
      before: snapshot,
      after: ctx.repo.listInstances(),
      monsterName: (key) => getMonsterByKey(ctx.monsters, key)?.name ?? key,
    };
    switch (result.kind) {
      case "nothing":
        return ok(
          canRestoreEncounter(ctx.repo)
            ? "Nothing to undo. The last clear_encounter can be brought back with restore_encounter."
            : "Nothing to undo.",
          {
            undone: null,
            notCovered: null,
            changes: [],
            kept: [],
            next: null,
          },
        );
      case "not-covered":
        return ok(
          [
            `The last change was ${result.command ?? "a map or room change"}, which undo does not cover; nothing was changed.`,
            nextUndoLine(result.next),
          ].join("\n"),
          {
            undone: null,
            notCovered: result.command,
            changes: [],
            kept: [],
            next: result.next,
          },
        );
      case "undone": {
        const head = `Undid ${result.command ?? "the last change"}:`;
        const lines = result.changes.map((change) => undoLine(change, view));
        const body =
          lines.length === 0
            ? `${head} nothing had changed.`
            : lines.length === 1
              ? `${head} ${lines[0] ?? ""}`
              : [head, ...lines].join("\n");
        return ok([body, nextUndoLine(result.next)].join("\n"), {
          undone: result.command,
          notCovered: null,
          changes: result.changes.flatMap((change) =>
            fieldChanges(change, view),
          ),
          kept: result.changes.flatMap(keptFields),
          next: result.next,
        });
      }
    }
  },
});

const tableStatusTool = defineTool({
  name: "table_status",
  annotations: { readOnlyHint: true },
  description:
    "Ask the connected Owlbear GM tab for its scene status (scene ready, the token count of the open scene's encounter, applied instance count, room id) and compare it with the open scene's encounter, which it names (or says the scene has none yet, or that no scene is open). Counts our tokens of another encounter or none, which do not affect sync. Also names the monster types whose token art waits on the GM, with what to click (waitingOnGm). Needs the bridge running.",
  inputSchema: {},
  async run(ctx) {
    const {
      sceneReady,
      tokenCount,
      appliedInstanceCount,
      encounterCount,
      inSync,
      artWaits,
      roomId,
      openScene,
      holdsOpenScene,
      unmanagedTokenCount = 0,
    } = await getTableStatus(ctx.encounters, ctx.table);
    const counts = `${String(tokenCount)} tokens on the scene, ${String(appliedInstanceCount)} instances applied, ${String(encounterCount)} in the encounter`;
    const room =
      roomId === undefined
        ? "room unknown: reload the Owlbear tab"
        : `room ${roomId}`;
    const status = inSync
      ? `Owlbear is in sync (${room}): scene ready, ${counts}.`
      : `Owlbear is out of sync (${room}): ${sceneReady ? "scene ready" : "scene not ready"}, ${counts}.`;
    const held =
      holdsOpenScene === undefined
        ? " (the tab's encounter unknown: reload the Owlbear tab)"
        : holdsOpenScene
          ? ""
          : "; the Owlbear tab has not caught up yet";
    const encounterLine =
      openScene === undefined
        ? "No scene is open."
        : openScene.encounter
          ? `Encounter: ${openScene.encounter.name}${held}.`
          : `This scene has no encounter yet${held}.`;
    const unmanaged =
      unmanagedTokenCount === 0
        ? []
        : [
            unmanagedTokenCount === 1
              ? "1 token of ours on the scene is left alone: it belongs to another encounter or to none, and does not count toward sync."
              : `${String(unmanagedTokenCount)} tokens of ours on the scene are left alone: they belong to another encounter or to none, and do not count toward sync.`,
          ];
    const waitingOnGm = artWaitLines(artWaits);
    return ok(
      [status, encounterLine, ...unmanaged, ...waitingOnGm].join("\n"),
      {
        sceneReady,
        tokenCount,
        appliedInstanceCount,
        encounterCount,
        inSync,
        encounter: openScene?.encounter?.name ?? null,
        ...(roomId !== undefined ? { roomId } : {}),
        ...(unmanagedTokenCount > 0 ? { unmanagedTokenCount } : {}),
        ...(waitingOnGm.length > 0 ? { waitingOnGm } : {}),
      },
    );
  },
});

const setupStatusTool = defineTool({
  name: "setup_status",
  annotations: { readOnlyHint: true },
  description:
    "Check whether this setup is ready: profile, config file and its problems, settings, the encounter database and its stored creature count, the bridge (with this profile's agent token), the Owlbear GM tab and the tokeniser, with one fix per problem. Does not need the bridge running: a missing bridge or tab is a row. For scene sync use table_status.",
  inputSchema: {},
  async run(ctx) {
    const status = await getSetupStatus(ctx.setup);
    return ok(formatSetupStatus(status), {
      ready: status.ready,
      rows: status.rows,
    });
  },
});

/**
 * One line per art step the table waits on the GM for, naming its monster
 * types and what the GM does: the fresh picker, then the re-uploads.
 */
function artWaitLines(waits: readonly TableArtWait[]): string[] {
  const named = (step: TableArtWait["step"]): string[] =>
    waits.filter((w) => w.step === step).map((w) => w.monsterName);
  const andList = (names: readonly string[]): string =>
    names.length <= 1
      ? names.join("")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
  const picks = named("pick");
  const reuploads = named("reupload");
  return [
    ...(picks.length > 0
      ? [
          `Tokens are waiting on the GM: art for ${andList(picks)} is being chosen in Owlbear's image picker; cancelling it gives circles.`,
        ]
      : []),
    ...(reuploads.length > 0
      ? [
          `Art for ${andList(reuploads)} needs re-uploading: click Re-upload next to ${reuploads.length === 1 ? "it" : "each"} in the extension panel, then Pick the uploaded image.`,
        ]
      : []),
  ];
}

const useMapTool = defineTool({
  name: "use_map",
  takesEncounter: true,
  annotations: { destructiveHint: false },
  startsEncounter: true,
  description:
    "Use the map the GM aligned on the Owlbear scene: reads the scene's maps, picks one by name when there are several, records how it sits on the grid and makes it the map of the encounter the call acts on. Needs the bridge running.",
  inputSchema: { name: z.string().min(1).optional() },
  async run(ctx, { name }, origin) {
    const { map, cols, rows } = await useMap(ctx.table, ctx.maps, name);
    ctx.repo.noteCommand(origin());
    return ok(
      `Using ${map.name}: ${String(cols)} x ${String(rows)} cells, columns A-${formatColumnLabel(cols - 1)} left to right, rows 1-${String(rows)} top to bottom.`,
      { itemId: map.itemId, name: map.name, cols, rows },
    );
  },
});

const setRoomsTool = defineTool({
  name: "set_rooms",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Name rooms on the map in use by display-cell ranges such as T5:AB11; a room with several ranges (an L shape) lists each. A room named like a saved one (ignoring case) replaces it. Status is confirmed unless given as proposed. Reads where the map sits now; needs the bridge running.",
  inputSchema: {
    rooms: z
      .array(
        z.object({
          name: z.string().min(1),
          ranges: z.array(z.string().min(1)).min(1),
        }),
      )
      .min(1),
    status: z.enum(["confirmed", "proposed"]).optional(),
  },
  async run(ctx, { rooms, status }, origin) {
    const result = await setRooms(ctx.table, ctx.maps, rooms, status);
    ctx.repo.noteCommand(origin());
    const saved = result.rooms
      .map((room) => `${room.name} ${room.ranges.join(", ")}`)
      .join("; ");
    const text = `Saved ${roomCount(result.rooms.length)} on ${result.map.name} (${result.rooms[0]?.status ?? ""}): ${saved}.`;
    return ok(withMovedLine(text, result.moved), {
      map: result.map,
      rooms: result.rooms,
      mapMoved: result.moved,
    });
  },
});

const listRoomsTool = defineTool({
  name: "list_rooms",
  takesEncounter: true,
  annotations: { readOnlyHint: true },
  description:
    "List the rooms saved for the map in use, with their status and display-cell ranges where the map sits now. Needs the bridge running.",
  inputSchema: {},
  async run(ctx) {
    const result = await listRooms(ctx.table, ctx.maps);
    const text =
      result.rooms.length === 0
        ? `No rooms saved for ${result.map.name} yet.`
        : `Rooms on ${result.map.name}:\n\n${table(
            ["Room", "Status", "Cells"],
            result.rooms.map((room) => [
              room.name,
              room.status,
              room.ranges.length === 0 ? null : room.ranges.join(", "),
            ]),
          )}`;
    return ok(withMovedLine(text, result.moved), {
      map: result.map,
      rooms: result.rooms,
      mapMoved: result.moved,
    });
  },
});

const removeRoomsTool = defineTool({
  name: "remove_rooms",
  takesEncounter: true,
  annotations: { destructiveHint: true },
  description:
    "Remove saved rooms from the map in use by name, ignoring case. Every name must match a saved room, or nothing is removed.",
  inputSchema: { names: z.array(z.string().min(1)).min(1) },
  run(ctx, { names }, origin) {
    const result = removeRooms(ctx.maps, names);
    ctx.repo.noteCommand(origin());
    return ok(
      `Removed ${roomCount(result.removed.length)} from ${result.map.name}: ${result.removed.join(", ")}.`,
      { ...result },
    );
  },
});

const getMapImageTool = defineTool({
  name: "get_map_image",
  takesEncounter: true,
  annotations: { readOnlyHint: true },
  description:
    "Get an image of the map in use as the DM sees it, with the column letters and row numbers of its display cells drawn on its edges, plus its grid size. Read room interiors from it to propose rooms. Needs the bridge running.",
  inputSchema: {},
  async run(ctx) {
    const { map, cols, rows, moved, image } = await getMapImage(
      ctx.table,
      ctx.maps,
    );
    const text = withMovedLine(
      `${map.name}: ${String(cols)} x ${String(rows)} cells, columns A-${formatColumnLabel(cols - 1)} left to right, rows 1-${String(rows)} top to bottom, labelled on the image's edges.`,
      moved,
    );
    return {
      content: [
        { type: "image", data: image.data, mimeType: image.mimeType },
        { type: "text", text },
      ],
    };
  },
});

const listEncountersTool = defineTool({
  name: "list_encounters",
  annotations: { readOnlyHint: true },
  description:
    "List every encounter: its name, live monster count, whether its scene is the open one, another or none, and which is current. Creates none.",
  inputSchema: {},
  run(ctx) {
    const listing = listEncounterSummaries(ctx.encounters);
    const structured = {
      encounters: listing.encounters.map((summary) => ({
        encounter: summary.encounter.name,
        monsters: summary.monsterCount,
        bound: summary.bound,
        openScene: summary.openScene,
        current: summary.current,
      })),
      sceneOpen: listing.sceneOpen,
    };
    if (listing.encounters.length === 0)
      return ok("There are no encounters yet.", structured);
    const rows = table(
      ["encounter", "monsters", "scene", "current"],
      listing.encounters.map((summary) => [
        summary.encounter.name,
        summary.monsterCount,
        summary.openScene ? "open" : summary.bound ? "another" : null,
        summary.current ? "yes" : null,
      ]),
    );
    const sceneLine = !listing.sceneOpen
      ? ["No scene is open."]
      : listing.encounters.some((summary) => summary.openScene)
        ? []
        : ["The open scene has no encounter yet."];
    return ok([rows, ...sceneLine].join("\n\n"), structured);
  },
});

const renameEncounterTool = defineTool({
  name: "rename_encounter",
  annotations: { destructiveHint: true },
  description:
    "Rename the open scene's encounter (with no scene open, the current one), or the one named in encounter. The name must not be empty or taken by another encounter, ignoring case.",
  inputSchema: { name: z.string(), encounter: encounterArgument },
  run(ctx, { name, encounter }, origin) {
    const renamed = renameEncounter(ctx.encounters, {
      name,
      ...(encounter !== undefined && { encounter }),
    });
    // Undo does not cover a rename: it leaves a barrier, as map changes do.
    ctx.encounters.repositoryFor(renamed.encounter.id).noteCommand(origin());
    const line = `Renamed ${renamed.renamedFrom} to ${renamed.encounter.name}.`;
    return ok(
      renamed.created
        ? `New encounter: ${renamed.renamedFrom}\n\n${line}`
        : line,
      { encounter: renamed.encounter.name, renamedFrom: renamed.renamedFrom },
    );
  },
});

const useEncounterTool = defineTool({
  name: "use_encounter",
  annotations: { destructiveHint: false },
  description:
    "Make the named encounter the open scene's encounter. The scene must have no encounter and the encounter no scene; it also becomes current. Needs a scene open in Owlbear.",
  inputSchema: { encounter: z.string().min(1) },
  run(ctx, { encounter }, origin) {
    const used = useEncounter(ctx.encounters, encounter);
    // Undo does not cover a binding: it leaves a barrier, as map changes do.
    ctx.encounters.repositoryFor(used.id).noteCommand(origin());
    return ok(`${used.name} is now this scene's encounter.`, {
      encounter: used.name,
    });
  },
});

const createCreatureTool = defineTool({
  name: "create_creature",
  annotations: { destructiveHint: false },
  description:
    "Store a new creature statblock in a book (a lower-case tag such as homebrew or mm-2024; srd tags are reserved), from scratch or as a copy of any monster (from: its key) with changes applied. Its key is <book>_<slug of name>; a name the book already has (any case) is refused. From scratch, give name, size, type, alignment, ac, hp, speeds, abilities, saves, initiativeModifier, cr and languages. hp.average defaults to the dice's average. abilities, saves, speeds, senses and skills merge by key (null removes one); section changes remove, then replace (by entry name), then add. The reply lists the entries that roll, the text-only ones and number findings, which never block. Creates no encounter; undo does not cover it.",
  inputSchema: {
    book: z.string().describe("The book tag, e.g. homebrew or mm-2024."),
    page: z.number().int().min(1).optional(),
    from: z
      .string()
      .optional()
      .describe("The key of the monster to copy; without it, from scratch."),
    changes: creatureChangesSchema.optional(),
  },
  run(ctx, { book, page, from, changes }, origin) {
    const created = createCreature(
      {
        monsters: ctx.monsters,
        creatures: ctx.creatures,
        directory: ctx.encounters,
      },
      {
        book,
        ...(page !== undefined && { page }),
        ...(from !== undefined && { from }),
        changes: changes ?? {},
      },
      origin(),
    );
    const { monster, check } = created;
    const copied = created.from
      ? `, from ${created.from.name} (${created.from.key})`
      : "";
    return ok(
      `Created ${monster.name} (${monster.key}) in ${formatSource(monster.source)}${copied}.\n\n${formatCreatureCheck(check)}`,
      creatureContent(monster, check),
    );
  },
});

const editCreatureTool = defineTool({
  name: "edit_creature",
  annotations: { destructiveHint: true },
  description:
    "Change a stored creature (by key; list_creatures lists them) with the same changes as create_creature, plus page. Its key and book never change; a rename to a name another creature of the book has (any case) is refused. Built-in SRD monsters cannot be edited: store a changed copy with create_creature, from: <key>. Monsters already in encounters keep their max HP, AC, size and name; the reply names them. The reply lists the entries that roll, the text-only ones and number findings, which never block. Creates no encounter; undo does not cover it.",
  inputSchema: {
    key: z.string().describe("The stored creature's key."),
    page: z.number().int().min(1).optional(),
    changes: creatureChangesSchema.optional(),
  },
  run(ctx, { key, page, changes }, origin) {
    const edited = editCreature(
      {
        monsters: ctx.monsters,
        creatures: ctx.creatures,
        directory: ctx.encounters,
      },
      {
        key,
        ...(page !== undefined && { page }),
        changes: changes ?? {},
      },
      origin(),
    );
    const { monster, before, check, liveInstances } = edited;
    const renamed =
      before.name === monster.name ? "" : `, renamed from ${before.name}`;
    const kept = formatKeptInstances(liveInstances);
    return ok(
      [
        `Edited ${monster.name} (${monster.key}) in ${formatSource(monster.source)}${renamed}.`,
        ...(kept === undefined ? [] : [kept]),
        "",
        formatCreatureCheck(check),
      ].join("\n"),
      {
        ...creatureContent(monster, check),
        liveInstances: liveInstances.map(({ encounter, instance }) => ({
          id: instance.id,
          name: instance.displayName,
          encounter: encounter.name,
        })),
      },
    );
  },
});

const removeCreatureTool = defineTool({
  name: "remove_creature",
  annotations: { destructiveHint: true },
  description:
    "Delete a stored creature by key (list_creatures lists them). Refused while a monster in any encounter uses it: the reply names them; remove them with remove_monsters or give them another type with change_monster_type first. Built-in SRD monsters cannot be removed. Creates no encounter; undo does not cover it.",
  inputSchema: { key: z.string().describe("The stored creature's key.") },
  run(ctx, { key }, origin) {
    const removed = removeCreature(
      {
        monsters: ctx.monsters,
        creatures: ctx.creatures,
        directory: ctx.encounters,
      },
      key,
      origin(),
    );
    const what =
      removed.monster === undefined
        ? removed.key
        : `${removed.monster.name} (${removed.key})`;
    return ok(`Removed ${what}.`, { key: removed.key });
  },
});

const listCreaturesTool = defineTool({
  name: "list_creatures",
  annotations: { readOnlyHint: true },
  description:
    "List the stored creatures (not the built-in SRD monsters) with key, name, book, page and CR, sorted by key; with book, only that book's.",
  inputSchema: {
    book: z
      .string()
      .optional()
      .describe("Only this book tag's creatures, e.g. homebrew."),
  },
  run(ctx, { book }) {
    const creatures = listCreatures(ctx.monsters, book);
    const content = {
      creatures: creatures.map((m) => ({
        key: m.key,
        name: m.name,
        source: m.source,
        cr: m.cr,
      })),
    };
    if (creatures.length === 0)
      return ok(
        book === undefined
          ? "No stored creatures."
          : `No stored creatures in ${book}.`,
        content,
      );
    return ok(
      table(
        ["key", "name", "book", "page", "CR"],
        creatures.map((m) => [
          m.key,
          m.name,
          m.source.book,
          m.source.page ?? null,
          m.cr,
        ]),
      ),
      content,
    );
  },
});

/** "1 character" for one, else "n characters". */
function characters(n: number): string {
  return `${String(n)} ${n === 1 ? "character" : "characters"}`;
}

/** A party as the reply words it: "4 characters, level 1", "1 character" for one. */
function partyText(party: Party): string {
  return `${characters(party.size)}, level ${String(party.level)}`;
}

const setPartyTool = defineTool({
  name: "set_party",
  annotations: { destructiveHint: true },
  description:
    "Store the party's size (number of characters, 1 or more) and level (1 to 20), the numbers assess_difficulty uses. Give either or both; the other keeps its stored value. Not an encounter command: takes no encounter and creates none; undo does not cover it.",
  inputSchema: {
    size: z
      .number()
      .int()
      .optional()
      .describe("The number of characters in the party: 1 or more."),
    level: z.number().int().optional().describe("The party's level: 1 to 20."),
  },
  run(ctx, { size, level }, origin) {
    const change = setParty(ctx.party, { size, level });
    noteCommandOnCurrentEncounter(ctx.encounters, origin());
    const was = change.before === null ? "none set" : partyText(change.before);
    return ok(`Party: ${partyText(change.after)} (was: ${was}).`, {
      before: change.before,
      after: change.after,
    });
  },
});

const BAND_NAMES: Record<DifficultyAssessment["band"], string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  "above-high": "above High",
};

function yesNo(fact: boolean): string {
  return fact ? "yes" : "no";
}

/** The party line: the party assessed, and for an override, the stored party it replaces. */
function partyLine(
  party: Party,
  stored: Party | null,
  overridden: boolean,
): string {
  if (!overridden) return `Party: ${partyText(party)}.`;
  const was = stored === null ? "none stored" : `stored: ${partyText(stored)}`;
  return `Party: ${partyText(party)}, for this call only (${was}).`;
}

function difficultyLine(a: DifficultyAssessment): string {
  const { low, moderate, high } = a.party.budgets;
  return `Difficulty: ${BAND_NAMES[a.band]}. ${String(a.totals.xp)} XP against budgets of Low ${String(low)}, Moderate ${String(moderate)}, High ${String(high)}.`;
}

function monsterTable(monsters: DifficultyAssessment["monsters"]): string {
  return table(
    [
      "monster",
      "CR",
      "count",
      "XP each",
      "XP total",
      "Multiattack",
      "legendary",
      "lair",
    ],
    monsters.map((m) => [
      m.name,
      formatCr(m.cr),
      m.hypotheticalCount > 0
        ? `${String(m.encounterCount)} (+${String(m.hypotheticalCount)} hypothetical)`
        : m.encounterCount,
      m.xpEach,
      m.xpTotal,
      yesNo(m.multiattack),
      yesNo(m.legendaryActions),
      yesNo(m.lairVariant),
    ]),
  );
}

function crowdingLine(a: DifficultyAssessment): string {
  const crowded = a.crowding.moreThanTwoPerCharacter
    ? ", more than two per character"
    : "";
  return `Monsters: ${String(a.totals.monsterCount)} for ${characters(a.party.size)}${crowded}.`;
}

function hpLine(a: DifficultyAssessment): string {
  return `HP: ${String(a.totals.currentHp)} current, ${String(a.totals.maxHp)} max; ${String(a.totals.atZeroHp)} at 0 HP.`;
}

/** The lair line, for the monsters with a lair variant; says whether inLair counted them at the next CR's XP. */
function lairLine(
  monsters: DifficultyAssessment["monsters"],
  inLair: boolean,
): string | undefined {
  const names = monsters.filter((m) => m.lairVariant).map((m) => m.name);
  if (names.length === 0) return undefined;
  const list = names.join(", ");
  return inLair
    ? `In lair: ${list} counted at the next CR's XP.`
    : `Lair variant: ${list}. With inLair, each counts at the next CR's XP.`;
}

function problemLine(
  problem: DifficultyAssessment["problems"][number],
): string {
  return problem.kind === "unknown-monster"
    ? `Not counted in XP: unknown monster "${problem.monsterKey}" (${problem.instances.join(", ")}).`
    : `Not counted in XP: ${problem.name} (CR ${formatCr(problem.cr)}) has no row in the XP table.`;
}

const assessDifficultyTool = defineTool({
  name: "assess_difficulty",
  takesEncounter: true,
  annotations: { readOnlyHint: true },
  description:
    "Assess the encounter's difficulty for the party with the SRD's XP budgets: total XP against the Low, Moderate and High budgets and the band; per monster type its CR, count, XP each and whether it has Multiattack, legendary actions or a lair variant; the monster count against the party size; HP totals and how many monsters are at 0 HP; and monsters it could not count. Uses the stored party (set_party); partySize and partyLevel override it for this call only. with adds hypothetical monsters (monster key and count, as add_monsters takes them) without storing them; in an open scene with no encounter, with assesses them alone. inLair counts monsters with a lair variant at the next CR's XP.",
  inputSchema: {
    partySize: z
      .number()
      .int()
      .optional()
      .describe(
        "Overrides the stored party's size for this call only: 1 or more.",
      ),
    partyLevel: z
      .number()
      .int()
      .optional()
      .describe(
        "Overrides the stored party's level for this call only: 1 to 20.",
      ),
    with: z
      .array(
        z.object({
          monster: z.string().describe("Monster key, e.g. srd-2024_shadow."),
          count: z.number().int().min(1),
        }),
      )
      .optional()
      .describe(
        "Hypothetical monsters, counted with the encounter's but not stored: monster key and count, as add_monsters takes them.",
      ),
    inLair: z
      .boolean()
      .optional()
      .describe(
        "Counts each monster with a lair variant at the next CR's XP. Default false.",
      ),
  },
  run(ctx, { partySize, partyLevel, with: hypothetical, inLair }) {
    const stored = ctx.party.get();
    const party = resolveParty(stored, { size: partySize, level: partyLevel });
    let instances: readonly MonsterInstance[];
    let alone = false;
    try {
      instances = ctx.repo.listInstances();
    } catch (e) {
      // The read form fails in an open scene with no encounter. With monsters
      // to assess, they are assessed alone; without, the failure is the reply.
      if (
        !(e instanceof NoSceneEncounterError) ||
        hypothetical === undefined ||
        hypothetical.length === 0
      )
        throw e;
      instances = [];
      alone = true;
    }
    const assessment = assessDifficulty(
      { tables: ctx.difficultyTables, monsters: ctx.monsters },
      {
        instances,
        hypothetical: hypothetical?.map((g) => ({
          monsterKey: g.monster,
          count: g.count,
        })),
        party,
        inLair,
      },
    );
    const lair = lairLine(assessment.monsters, inLair === true);
    const lines = [
      ...(alone
        ? [
            "This scene has no encounter yet; assessed the hypothetical monsters alone.",
          ]
        : []),
      partyLine(
        party,
        stored,
        partySize !== undefined || partyLevel !== undefined,
      ),
      difficultyLine(assessment),
      assessment.monsters.length === 0
        ? assessment.problems.length > 0
          ? "No monsters counted in XP."
          : "No monsters."
        : monsterTable(assessment.monsters),
      crowdingLine(assessment),
      hpLine(assessment),
      ...(lair === undefined ? [] : [lair]),
      ...assessment.problems.map(problemLine),
    ];
    return ok(lines.join("\n\n"), { ...assessment });
  },
});

const proposeRoomsTool = defineTool({
  name: "propose_rooms",
  annotations: { readOnlyHint: true },
  description:
    "Turn room interiors read on the map image (display-cell ranges such as T5:AB11) into proposals: each range is shrunk by one cell on every side where the room is at least three cells wide. Saves nothing; save the proposals with set_rooms.",
  inputSchema: {
    rooms: z
      .array(
        z.object({
          name: z.string().min(1),
          ranges: z.array(z.string().min(1)).min(1),
        }),
      )
      .min(1),
  },
  run(_ctx, { rooms }) {
    const proposals = proposeRooms(rooms);
    const text = `Proposed ${roomCount(proposals.length)} (not saved): ${proposals
      .map((r) => `${r.name} ${r.ranges.join(", ")}`)
      .join("; ")}.`;
    return ok(text, { rooms: proposals });
  },
});

/** "1 room" or "2 rooms". */
function roomCount(n: number): string {
  return `${String(n)} ${n === 1 ? "room" : "rooms"}`;
}

const movedLine =
  "The map moved since it was registered; cells are read where it is now. Use the map again to confirm the new position.";

/** Splits placements into runs of consecutive ones of the same group. */
function runsByGroup<P>(
  placements: readonly P[],
  groupOf: (placement: P) => unknown,
): P[][] {
  const runs: P[][] = [];
  let previous: unknown;
  for (const placement of placements) {
    const group = groupOf(placement);
    const last = runs.at(-1);
    if (last === undefined || group !== previous) runs.push([placement]);
    else last.push(placement);
    previous = group;
  }
  return runs;
}

/**
 * One "Placed in" line and one "No free cell left" line per group with a
 * room, in group order; a group's placements are consecutive.
 */
function placementLines(
  placements: readonly RoomPlacement[],
  instances: readonly { id: string; groupId: string }[],
): string[] {
  const groupOf = new Map(instances.map((i) => [i.id, i.groupId] as const));
  return runsByGroup(placements, (p) => groupOf.get(p.id)).flatMap((run) => {
    const room = run[0]?.room ?? "";
    const placed = run.filter((p) => p.cell !== null);
    const unplaced = run.filter((p) => p.cell === null);
    const lines: string[] = [];
    if (placed.length > 0) {
      lines.push(
        `Placed in ${room}: ${placed.map((p) => `${p.name} at ${String(p.cell)}`).join(", ")}.`,
      );
    }
    if (unplaced.length > 0) {
      const names = unplaced.map((p) => p.name).join(", ");
      lines.push(
        unplaced.length === 1
          ? `No free cell left in ${room} for ${names}: its token appears in a row at the centre of the GM's view.`
          : `No free cell left in ${room} for ${names}: their tokens appear in a row at the centre of the GM's view.`,
      );
    }
    return lines;
  });
}

/**
 * One "Would be placed in" line and one "No free cell left" line per group
 * with a room, in group order; a group's placements are consecutive.
 */
function previewPlacementLines(
  placements: readonly PreviewPlacement[],
  instances: readonly PreviewInstance[],
): string[] {
  const groupOf = new Map(instances.map((i) => [i.name, i.group] as const));
  return runsByGroup(placements, (p) => groupOf.get(p.name)).flatMap((run) => {
    const room = run[0]?.room ?? "";
    const placed = run.filter((p) => p.cell !== null);
    const unplaced = run.filter((p) => p.cell === null);
    const lines: string[] = [];
    if (placed.length > 0) {
      lines.push(
        `Would be placed in ${room}: ${placed.map((p) => `${p.name} at ${String(p.cell)}`).join(", ")}.`,
      );
    }
    if (unplaced.length > 0) {
      lines.push(
        `No free cell left in ${room} for ${unplaced.map((p) => p.name).join(", ")}.`,
      );
    }
    return lines;
  });
}

/**
 * The "Moved into" line for the placed monsters and the "No free cell left"
 * line for the rest, each only when it names someone.
 */
function moveLines(placements: readonly RoomPlacement[]): string[] {
  const room = placements[0]?.room ?? "";
  const placed = placements.filter((p) => p.cell !== null);
  const unplaced = placements.filter((p) => p.cell === null);
  const lines: string[] = [];
  if (placed.length > 0) {
    lines.push(
      `Moved into ${room}: ${placed.map((p) => `${p.name} at ${String(p.cell)}`).join(", ")}.`,
    );
  }
  if (unplaced.length > 0) {
    const names = unplaced.map((p) => p.name).join(", ");
    lines.push(
      unplaced.length === 1
        ? `No free cell left in ${room} for ${names}: it stays where it is.`
        : `No free cell left in ${room} for ${names}: they stay where they are.`,
    );
  }
  return lines;
}

function withMovedLine(text: string, moved: boolean): string {
  return moved ? `${text}\n\n${movedLine}` : text;
}

/**
 * Notes a value the repo applied other than the one asked for, such as
 * " (asked 25, lowered to max HP 10)"; empty when they match or there is no
 * applied value to compare.
 */
function clampNote(
  asked: number,
  applied: number | null,
  loweredTo = "lowered to",
): string {
  if (applied === null || applied === asked) return "";
  const direction = applied < asked ? loweredTo : "raised to";
  return ` (asked ${String(asked)}, ${direction} ${String(applied)})`;
}

function orNone(value: number | null): string {
  return value === null ? "none" : String(value);
}

/** One instance's change of monster type: name, HP, AC and initiative before and after. */
function typeChangeLine(from: MonsterInstance, to: MonsterInstance): string {
  return `${from.displayName} -> ${to.displayName}: HP ${String(from.currentHp)}/${String(from.maxHp)} -> ${String(to.currentHp)}/${String(to.maxHp)}, AC ${orNone(from.armorClass)} -> ${orNone(to.armorClass)}, initiative ${orNone(from.initiative)} -> ${orNone(to.initiative)}`;
}

/** A value an undo change writes back: a name, a number, a flag, the names of a group's other members, or none. */
type UndoValue = string | number | boolean | string[] | null;

/** One field an undo wrote back: the monster's name after the undo, and the field's value before and after it. */
interface UndoFieldChange {
  monster: string;
  field: string;
  before: UndoValue;
  after: UndoValue;
}

/** One field an undo left alone, and why. */
interface UndoKept {
  monster: string;
  field: UndoField;
  reason: string;
}

/** The encounter an undo reply reads against: before the undo, after it, and monster names by key. */
interface UndoView {
  before: readonly MonsterInstance[];
  after: readonly MonsterInstance[];
  monsterName: (key: string) => string;
}

/** The names of the instances in `list` other than `id` that share `groupId`, in list order; none for no group. */
function groupNames(
  list: readonly MonsterInstance[],
  id: string,
  groupId: string | null,
): string[] {
  if (groupId === null) return [];
  return list
    .filter((i) => i.id !== id && i.groupId === groupId)
    .map((i) => i.displayName);
}

/**
 * The other members of `groupId` before the undo, named as they are after it
 * (a member the undo removed keeps its name from before).
 */
function groupNamesBefore(
  view: UndoView,
  id: string,
  groupId: string | null,
): string[] {
  if (groupId === null) return [];
  return view.before
    .filter((i) => i.id !== id && i.groupId === groupId)
    .map(
      (i) =>
        view.after.find((a) => a.id === i.id)?.displayName ?? i.displayName,
    );
}

/** The fields one undo change wrote back, with their values before and after. */
function fieldChanges(change: UndoChange, view: UndoView): UndoFieldChange[] {
  switch (change.kind) {
    case "removed":
      return [
        {
          monster: change.instance.displayName,
          field: "existence",
          before: "in the encounter",
          after: "removed",
        },
      ];
    case "restored":
      return [
        {
          monster: change.instance.displayName,
          field: "existence",
          before: "removed",
          after: "in the encounter",
        },
      ];
    case "reverted":
      return revertedFields(change.from, change.to, change.field, view);
    case "kept-table":
    case "kept-no-value":
      return [];
  }
}

/**
 * The entries for one reverted field. A type change expands into the type and
 * the values it carries (name, max HP, HP, AC, initiative), each only when it
 * differs; HP is split into max HP and current HP the same way.
 */
function revertedFields(
  from: MonsterInstance,
  to: MonsterInstance,
  field: Exclude<UndoField, "existence">,
  view: UndoView,
): UndoFieldChange[] {
  const monster = to.displayName;
  const entry = (
    fieldName: string,
    before: UndoValue,
    after: UndoValue,
  ): UndoFieldChange[] => [{ monster, field: fieldName, before, after }];
  const type = (): UndoFieldChange[] =>
    from.monsterKey === to.monsterKey
      ? []
      : entry(
          "type",
          view.monsterName(from.monsterKey),
          view.monsterName(to.monsterKey),
        );
  const name = (): UndoFieldChange[] =>
    from.displayName === to.displayName
      ? []
      : entry("name", from.displayName, to.displayName);
  const maxHp = (): UndoFieldChange[] =>
    from.maxHp === to.maxHp ? [] : entry("maxHp", from.maxHp, to.maxHp);
  const hp = (): UndoFieldChange[] =>
    from.currentHp === to.currentHp
      ? []
      : entry("hp", from.currentHp, to.currentHp);
  const armorClass = (): UndoFieldChange[] =>
    from.armorClass === to.armorClass
      ? []
      : entry("armorClass", from.armorClass, to.armorClass);
  const initiative = (): UndoFieldChange[] =>
    from.initiative === to.initiative
      ? []
      : entry("initiative", from.initiative, to.initiative);
  switch (field) {
    case "type":
      return [
        ...type(),
        ...name(),
        ...maxHp(),
        ...hp(),
        ...armorClass(),
        ...initiative(),
      ];
    case "name":
      return name();
    case "hp":
      return [...maxHp(), ...hp()];
    case "armorClass":
      return armorClass();
    case "initiative":
      return initiative();
    case "group":
      return from.groupId === to.groupId
        ? []
        : entry(
            "group",
            groupNamesBefore(view, from.id, from.groupId),
            groupNames(view.after, to.id, to.groupId),
          );
    case "statsVisible":
      return from.statsVisible === to.statsVisible
        ? []
        : entry("statsVisible", from.statsVisible, to.statsVisible);
    case "position":
      return entry("position", "moved", "moved back");
  }
}

/** The fields one undo change left alone, each with its reason. */
function keptFields(change: UndoChange): UndoKept[] {
  switch (change.kind) {
    case "removed":
    case "restored":
    case "reverted":
      return [];
    case "kept-table":
      return [
        {
          monster: change.instance.displayName,
          field: change.field,
          reason:
            change.field === "existence"
              ? "removed at the table"
              : "changed at the table",
        },
      ];
    case "kept-no-value":
      return [
        {
          monster: change.instance.displayName,
          field: change.field,
          reason: "no earlier value",
        },
      ];
  }
}

/** The last line of an undo reply: what the next undo would reverse, or that nothing is left. */
function nextUndoLine(next: UndoNext | null): string {
  if (next === null) return "Nothing left to undo.";
  if (!next.covered) {
    return `Next undo would reach ${next.command ?? "a map or room change"}, which it does not cover.`;
  }
  const command = next.command ?? "an earlier change";
  if (next.monsters.length === 0) return `Next undo would reverse ${command}.`;
  const names =
    next.monsters.length > 5
      ? `${String(next.monsters.length)} monsters`
      : next.monsters.join(", ");
  return `Next undo would reverse ${command}: ${names}.`;
}

/** The undo reply line for one change; names are the display names after the undo. */
function undoLine(change: UndoChange, view: UndoView): string {
  switch (change.kind) {
    case "removed":
      return `${change.instance.displayName} removed`;
    case "restored":
      return `${change.instance.displayName} restored`;
    case "reverted":
      return revertedLine(change.field, change.from, change.to, view);
    case "kept-table":
      return keptTableLine(change.field, change.instance);
    case "kept-no-value": {
      const name = change.instance.displayName;
      switch (change.field) {
        case "group":
          return `${name} initiative group not restored: it had none`;
        case "armorClass":
          return `${name} AC not restored: it had none`;
      }
    }
  }
}

function revertedLine(
  field: Exclude<UndoField, "existence">,
  from: MonsterInstance,
  to: MonsterInstance,
  view: UndoView,
): string {
  const name = to.displayName;
  switch (field) {
    case "type":
      return typeChangeLine(from, to);
    case "name":
      return `${from.displayName} renamed to ${to.displayName}`;
    case "hp":
      return from.maxHp === to.maxHp
        ? `${name} HP ${String(from.currentHp)} -> ${String(to.currentHp)}/${String(to.maxHp)}`
        : `${name} max HP ${String(from.maxHp)} -> ${String(to.maxHp)}, HP ${String(from.currentHp)} -> ${String(to.currentHp)}/${String(to.maxHp)}`;
    case "armorClass":
      return `${name} AC ${orNone(from.armorClass)} -> ${orNone(to.armorClass)}`;
    case "initiative":
      return `${name} initiative ${orNone(from.initiative)} -> ${orNone(to.initiative)}`;
    case "group": {
      const members = groupNames(view.after, to.id, to.groupId);
      const alone =
        members.length === 0 ? "on its own" : `with ${members.join(", ")}`;
      return `${name} back in its earlier initiative group, ${alone}`;
    }
    case "statsVisible":
      return to.statsVisible
        ? `${name} stats revealed to players`
        : `${name} stats hidden from players`;
    case "position":
      return `${name} token moved back`;
  }
}

function keptTableLine(field: UndoField, instance: MonsterInstance): string {
  const name = instance.displayName;
  return field === "existence"
    ? `${name} was removed at the table; left removed`
    : `${name} ${tableValue(field, instance)} left as set at the table`;
}

/** A field as the table left it, for a kept-table line. */
function tableValue(
  field: Exclude<UndoField, "existence">,
  instance: MonsterInstance,
): string {
  switch (field) {
    case "hp":
      return `HP ${String(instance.currentHp)}/${String(instance.maxHp)}`;
    case "armorClass":
      return `AC ${orNone(instance.armorClass)}`;
    case "initiative":
      return `initiative ${orNone(instance.initiative)}`;
    case "type":
      return "monster type";
    case "name":
      return "name";
    case "group":
      return "initiative group";
    case "statsVisible":
      return "stats visibility";
    case "position":
      return "token position";
  }
}

/** The list_encounter line for the last clear's monsters: named up to five, else counted. */
function clearedListLine(cleared: readonly MonsterInstance[]): string[] {
  if (cleared.length === 0) return [];
  if (cleared.length > 5) {
    return [
      `Cleared encounter: ${String(cleared.length)} monsters, can be restored with restore_encounter.`,
    ];
  }
  const names = cleared.map((i) => i.displayName).join(", ");
  return [
    `Cleared encounter, can be restored with restore_encounter: ${names}.`,
  ];
}

/** The input shared by preview_token and set_token_art: the image, focus and zoom. */
const tokenInput = {
  image: z.string(),
  focus: z.object({ x: z.number(), y: z.number() }).optional(),
  zoom: z.number().optional(),
};

const previewTokenTool = defineTool({
  name: "preview_token",
  annotations: { readOnlyHint: true },
  description:
    "Preview a round token made from an image: an absolute file path or an https URL (PNG, JPEG or WebP, at most 20 MiB and 8192 px a side). The crop centres on the image's most salient point (sharp's attention strategy) unless focus (fractions 0 to 1 of the width and height) is given, which overrides it. Zoom 1 to 8 (default 1) narrows the crop. Replies with the token and its source size, focus, zoom and crop. Stores nothing.",
  inputSchema: tokenInput,
  async run(ctx, { image, focus, zoom }) {
    const token = await makeToken(ctx, image, { focus, zoom });
    return {
      content: [
        {
          type: "image",
          data: Buffer.from(token.bytes).toString("base64"),
          mimeType: "image/webp",
        },
        { type: "text", text: tokenPreviewText(token) },
      ],
    };
  },
});

const setTokenArtTool = defineTool({
  name: "set_token_art",
  annotations: { destructiveHint: true },
  description:
    "Set the token art of a monster type, by monster key (search_monsters and list_creatures give keys), from image or variant (exactly one). image: an absolute file path or an https URL (PNG, JPEG or WebP, at most 20 MiB and 8192 px a side), made into a round token as preview_token does (focus, zoom); the GM then publishes it from the extension panel: Re-upload, then Pick the uploaded image. variant: a TooManyTokens variant number from show_token_variants, used as it is (no focus or zoom) and published at once. Either replaces the type's art whatever set it (a GM pick in Owlbear, an earlier image or variant, the TooManyTokens default); the reply names what it replaced. Takes no encounter and creates none; undo does not cover it.",
  inputSchema: {
    monster: z.string().describe("The monster key."),
    ...tokenInput,
    image: z.string().optional(),
    variant: z
      .number()
      .optional()
      .describe(
        "A TooManyTokens variant number from show_token_variants; instead of image.",
      ),
  },
  async run(ctx, { monster, image, variant, focus, zoom }, origin) {
    if (image !== undefined && variant !== undefined)
      return fail("Give image or variant, not both.");
    if (variant !== undefined) {
      if (focus !== undefined || zoom !== undefined)
        return fail(
          "focus and zoom apply to image only; a variant is used as it is.",
        );
      const chosen = await setTooManyTokensVariant(
        {
          monsters: ctx.monsters,
          art: ctx.art,
          images: ctx.images,
          imageSource: ctx.imageSource,
          tooManyTokens: ctx.tooManyTokens,
          directory: ctx.encounters,
        },
        monster,
        variant,
        origin(),
      );
      const text = setTokenVariantText(chosen);
      if (chosen.outcome === "set")
        return ok(text, {
          outcome: "set",
          monsterKey: chosen.monster.key,
          sha256: chosen.sha256,
          replaced: chosen.replaced?.source ?? null,
          kept: null,
          published: true,
        });
      return ok(text, {
        outcome: "unchanged",
        monsterKey: chosen.monster.key,
        sha256: chosen.sha256,
        replaced: null,
        kept: chosen.kept.source,
        published: chosen.kept.art.url !== undefined,
      });
    }
    if (image === undefined)
      return fail(
        "Give image (an absolute file path or an https URL) or variant (a number from show_token_variants).",
      );
    const result = await setOwnTokenArt(
      {
        imageSource: ctx.imageSource,
        tokeniser: ctx.tokeniser,
        monsters: ctx.monsters,
        art: ctx.art,
        images: ctx.images,
        directory: ctx.encounters,
      },
      monster,
      image,
      { focus, zoom },
      origin(),
    );
    const text = setTokenArtText(result, image);
    if (result.outcome === "set")
      return ok(text, {
        outcome: "set",
        monsterKey: result.monster.key,
        sha256: result.sha256,
        replaced: result.replaced?.source ?? null,
        kept: null,
        published: result.published,
      });
    return ok(text, {
      outcome: "unchanged",
      monsterKey: result.monster.key,
      sha256: result.sha256,
      replaced: null,
      kept: result.kept.source,
      published: result.published,
    });
  },
});

const showTokenVariantsTool = defineTool({
  name: "show_token_variants",
  annotations: { readOnlyHint: true },
  description:
    "Show a monster type's TooManyTokens token art variants, by monster key (search_monsters and list_creatures give keys), as one contact-sheet image: 20 variants a page in 5 columns, numbered left to right, top to bottom, with no numbers drawn. page (default 1) picks the page. The reply line gives the variant numbers on the sheet, the total, the current art's variant number and how many images could not be loaded (blank cells). Choose one with set_token_art and variant. Stores nothing; takes no encounter and creates none.",
  inputSchema: {
    monster: z.string().describe("The monster key."),
    page: z
      .number()
      .optional()
      .describe("The page, from 1 (default 1); 20 variants a page."),
  },
  async run(ctx, { monster, page }) {
    const sheet = await tooManyTokensSheet(
      {
        monsters: ctx.monsters,
        art: ctx.art,
        imageSource: ctx.imageSource,
        tokeniser: ctx.tokeniser,
        tooManyTokens: ctx.tooManyTokens,
      },
      monster,
      page ?? 1,
    );
    return {
      content: [
        {
          type: "image",
          data: Buffer.from(sheet.bytes).toString("base64"),
          mimeType: "image/webp",
        },
        { type: "text", text: tokenVariantsText(sheet) },
      ],
    };
  },
});

const MIME_WORD: Record<TokenImageMime, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
};

function tokenPreviewText({ source, focus, zoom, crop }: MadeToken): string {
  return [
    `Source: ${String(source.width)} x ${String(source.height)} px ${MIME_WORD[source.mime]}.`,
    `Focus: x ${focus.x.toFixed(2)}, y ${focus.y.toFixed(2)}.`,
    `Zoom: ${String(zoom)}.`,
    `Crop: ${String(crop.side)} px square at x ${String(crop.left)}, y ${String(crop.top)}.`,
  ].join(" ");
}

const ART_SOURCE_WORDS: Record<TokenArtSource, string> = {
  table: "a GM pick in Owlbear",
  agent: "art set through the agent (the DM's own image or a chosen variant)",
  default: "the TooManyTokens default",
};

/** What the engine needs to give a monster type with no art its TooManyTokens default. */
function defaultArtDeps(ctx: ToolContext): DefaultArtDeps {
  return {
    art: ctx.art,
    images: ctx.images,
    imageSource: ctx.imageSource,
    tooManyTokens: ctx.tooManyTokens,
  };
}

/** One reply line per type that got its default art or failed to; none for a type that has art or no default. */
function defaultArtLines(art: readonly DefaultArtOutcome[]): string[] {
  return art.flatMap((a) => {
    switch (a.outcome) {
      case "set":
        return [`${a.name}: token art set to ${ART_SOURCE_WORDS.default}.`];
      case "failed":
        return [
          `No TooManyTokens art for ${a.name}; the GM will be asked to pick. ${a.reason}`,
        ];
      case "has-art":
      case "not-covered":
        return [];
    }
  });
}

/** The reply of set_token_art: what was set or kept, the token's source, focus, zoom and crop, and how the art reaches the table. */
function setTokenArtText(result: SetOwnTokenArtResult, image: string): string {
  const { name, key } = result.monster;
  const waits = `It waits on the GM: in the extension panel, click Re-upload next to ${name}, then Pick the uploaded image. ${name} is listed there while the open scene's encounter has one. Until it is published, new ${name} tokens are circles and existing ones keep their look.`;
  if (result.outcome === "unchanged")
    return [
      `${name} (${key}) already has this token as its art, from ${ART_SOURCE_WORDS[result.kept.source]}; nothing changed.`,
      tokenPreviewText(result.token),
      result.published ? "It is published in Owlbear." : waits,
    ].join("\n");
  const replaced =
    result.replaced === null
      ? "It had no art before."
      : `It replaces ${ART_SOURCE_WORDS[result.replaced.source]}.`;
  return [
    `Set ${name} (${key}) token art to a token made from ${image}. ${replaced}`,
    tokenPreviewText(result.token),
    waits,
  ].join("\n");
}

/** The reply line of show_token_variants: the variant numbers on the sheet, the total, the current art's variant and the blank cells. */
function tokenVariantsText({
  monster,
  first,
  last,
  total,
  failed,
  current,
}: TooManyTokensSheet): string {
  const range =
    first === last
      ? `variant ${String(first)} of ${String(total)}`
      : `variants ${String(first)}-${String(last)} of ${String(total)}`;
  const currentClause =
    current === null
      ? "none of the variants is the current art."
      : `the current art is ${String(current)}.`;
  const blank =
    failed === 0
      ? ""
      : failed === 1
        ? " 1 could not be loaded and is left blank."
        : ` ${String(failed)} could not be loaded and are left blank.`;
  return `${monster.name}: ${range}, numbered left to right, top to bottom; ${currentClause}${blank}`;
}

/** The reply of set_token_art with variant: the variant set and the art it replaced, or that nothing changed. */
function setTokenVariantText(result: SetTooManyTokensVariantResult): string {
  const { name, key } = result.monster;
  const number = String(result.variant);
  if (result.outcome === "unchanged")
    return `${name} (${key}) already has TooManyTokens variant ${number} as its art, from ${ART_SOURCE_WORDS[result.kept.source]}; nothing changed.`;
  const replaced =
    result.replaced === null
      ? "It had no art before."
      : `It replaces ${ART_SOURCE_WORDS[result.replaced.source]}.`;
  const { folder, file } = result.image;
  return [
    `Set ${name} (${key}) token art to TooManyTokens variant ${number} (${folder}/${file}). ${replaced}`,
    `It is published in Owlbear: new ${name} tokens are drawn with it, and those in the open scene are redrawn once.`,
  ].join("\n");
}

export const tools: readonly ToolDefinition[] = [
  searchMonstersTool,
  getStatblockTool,
  openStatblockTool,
  addMonstersTool,
  previewMonstersTool,
  moveMonstersTool,
  listEncounterTool,
  hpTool("damage"),
  hpTool("heal"),
  setHpTool,
  setMaxHpTool,
  resetMaxHpTool,
  setArmorClassTool,
  removeMonstersTool,
  restoreMonstersTool,
  renameMonsterTool,
  changeMonsterTypeTool,
  setInitiativeTool,
  rollInitiativeTool,
  splitInitiativeTool,
  mergeInitiativeTool,
  setStatsVisibilityTool,
  clearEncounterTool,
  restoreEncounterTool,
  undoTool,
  tableStatusTool,
  setupStatusTool,
  useMapTool,
  setRoomsTool,
  listRoomsTool,
  removeRoomsTool,
  getMapImageTool,
  proposeRoomsTool,
  listEncountersTool,
  renameEncounterTool,
  useEncounterTool,
  createCreatureTool,
  editCreatureTool,
  removeCreatureTool,
  listCreaturesTool,
  assessDifficultyTool,
  setPartyTool,
  previewTokenTool,
  setTokenArtTool,
  showTokenVariantsTool,
];
