import {
  type MapRegistration,
  type TableMapImage,
  type TableMapItem,
  type TableSceneMap,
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

/** Trollskull as registered by `use_map`, at scale 1x. */
const registered: MapRegistration = {
  itemId: "map-1",
  name: "Trollskull Manor",
  placement: {
    position: { x: 0, y: 0 },
    rotation: 270,
    scale: { x: 1, y: 1 },
    imageOffset: { x: 0, y: 0 },
    imageWidth: 3000,
    imageHeight: 4000,
    imageDpi: 125,
    sceneDpi: 150,
  },
};

const image: TableMapImage = {
  mimeType: "image/jpeg",
  data: "/9j/4AAQSkZJRg==",
  width: 1600,
  height: 1200,
};

const movedLine =
  "The map moved since it was registered; cells are read where it is now. Use the map again to confirm the new position.";

function scene(...maps: TableMapItem[]): TableSceneMap {
  return { grid: { dpi: 150, type: "SQUARE" }, maps };
}

/** A context whose table answers the scene and the image, recording the image requests. */
function contextWith(answer: TableSceneMap): {
  ctx: ToolContext;
  imageCalls: string[];
} {
  const imageCalls: string[] = [];
  const db = openDatabase(":memory:");
  const encounters = new SqliteEncounterDirectory(db);
  // A scene bound to the encounter is open, so replies name no encounter.
  encounters.setOpenScene("scene-1");
  encounters
    .mapRepositoryFor(
      resolveEncounter(encounters, { writes: true }).encounter.id,
    )
    .registerMap(registered);
  const ctx: ToolContext = {
    table: {
      sceneStatus: () => Promise.reject(new Error("not stubbed")),
      sceneMap: () => Promise.resolve(answer),
      sceneTokens: () => Promise.reject(new Error("not stubbed")),
      mapImage: (itemId) => {
        imageCalls.push(itemId);
        return Promise.resolve(image);
      },
    },
    encounters,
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
  return { ctx, imageCalls };
}

async function getMapImage(ctx: ToolContext): Promise<ToolResult> {
  return tools.find((t) => t.name === "get_map_image")!.handler(ctx, {});
}

function textBlocks(r: ToolResult): string[] {
  return r.content.flatMap((c) => (c.type === "text" ? [c.text] : []));
}

describe("get_map_image", () => {
  it("get_map_image returns an image content block with the table's data and mime type, and a text line with the grid size, and no structured content", async () => {
    const { ctx, imageCalls } = contextWith(scene(trollskull));
    const r = await getMapImage(ctx);
    expect(r.isError).toBeFalsy();
    expect(r.content).toEqual([
      { type: "image", data: image.data, mimeType: "image/jpeg" },
      {
        type: "text",
        text: "Trollskull Manor: 32 x 24 cells, columns A-AF left to right, rows 1-24 top to bottom, labelled on the image's edges.",
      },
    ]);
    expect(r.structuredContent).toBeUndefined();
    expect(imageCalls).toEqual(["map-1"]);
  });

  it("get_map_image adds the moved line when the map moved since it was registered, still with no structured content", async () => {
    const { ctx } = contextWith(
      scene({ ...trollskull, scale: { x: 2, y: 2 } }),
    );
    const r = await getMapImage(ctx);
    expect(r.isError).toBeFalsy();
    expect(r.content[0]).toEqual({
      type: "image",
      data: image.data,
      mimeType: "image/jpeg",
    });
    expect(textBlocks(r)).toEqual([
      `Trollskull Manor: 64 x 48 cells, columns A-BL left to right, rows 1-48 top to bottom, labelled on the image's edges.\n\n${movedLine}`,
    ]);
    expect(r.structuredContent).toBeUndefined();
  });

  it("`get_map_image` asks the table for the image of the map of the encounter it acts on", async () => {
    const sewers: TableMapItem = { ...trollskull, id: "map-2", name: "Sewers" };
    const { ctx, imageCalls } = contextWith(scene(trollskull, sewers));
    const tavern = ctx.encounters.createEncounter("Tavern");
    const sewerFight = ctx.encounters.createEncounter("Sewer fight");
    ctx.encounters.mapRepositoryFor(tavern.id).registerMap(registered);
    ctx.encounters
      .mapRepositoryFor(sewerFight.id)
      .registerMap({ ...registered, itemId: "map-2", name: "Sewers" });
    ctx.encounters.setOpenScene(null);
    ctx.encounters.setCurrentEncounter(sewerFight.id);

    const r = await getMapImage(ctx);

    expect(r.isError).toBeFalsy();
    expect(imageCalls).toEqual(["map-2"]);
    expect(textBlocks(r).join("\n")).toMatch(
      /^Encounter: Sewer fight\n\nSewers: /,
    );
  });

  it("get_map_image with no scene open names the encounter in its text line and adds no structured content", async () => {
    const { ctx } = contextWith(scene(trollskull));
    ctx.encounters.setOpenScene(null);

    const r = await getMapImage(ctx);

    expect(r.isError).toBeFalsy();
    expect(r.content).toEqual([
      { type: "image", data: image.data, mimeType: "image/jpeg" },
      {
        type: "text",
        text: "Encounter: Encounter 1\n\nTrollskull Manor: 32 x 24 cells, columns A-AF left to right, rows 1-24 top to bottom, labelled on the image's edges.",
      },
    ]);
    expect(r.structuredContent).toBeUndefined();
  });
});
