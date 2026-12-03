import { describe, expect, it } from "vitest";
import { tools, type ToolAnnotations } from "./tools.js";

const expected: Record<string, ToolAnnotations | undefined> = {
  search_monsters: { readOnlyHint: true },
  get_statblock: { readOnlyHint: true },
  open_statblock: { readOnlyHint: true },
  list_encounter: { readOnlyHint: true },
  add_monsters: { destructiveHint: false },
  preview_monsters: { readOnlyHint: true },
  move_monsters: { destructiveHint: true },
  remove_monsters: { destructiveHint: true },
  restore_monsters: { destructiveHint: false },
  rename_monster: { destructiveHint: true },
  change_monster_type: { destructiveHint: true },
  set_initiative: { destructiveHint: true },
  roll_initiative: { destructiveHint: true },
  split_initiative: { destructiveHint: true },
  merge_initiative: { destructiveHint: true },
  set_hp: { destructiveHint: true },
  set_max_hp: { destructiveHint: true },
  reset_max_hp: { destructiveHint: true },
  set_armor_class: { destructiveHint: true },
  set_stats_visibility: { destructiveHint: false },
  clear_encounter: { destructiveHint: true },
  restore_encounter: { destructiveHint: false },
  undo: { destructiveHint: true },
  apply_damage: undefined,
  heal: undefined,
  table_status: { readOnlyHint: true },
  setup_status: { readOnlyHint: true },
  use_map: { destructiveHint: false },
  set_rooms: { destructiveHint: true },
  list_rooms: { readOnlyHint: true },
  remove_rooms: { destructiveHint: true },
  get_map_image: { readOnlyHint: true },
  propose_rooms: { readOnlyHint: true },
  list_encounters: { readOnlyHint: true },
  rename_encounter: { destructiveHint: true },
  use_encounter: { destructiveHint: false },
  create_creature: { destructiveHint: false },
  edit_creature: { destructiveHint: true },
  remove_creature: { destructiveHint: true },
  list_creatures: { readOnlyHint: true },
  assess_difficulty: { readOnlyHint: true },
  set_party: { destructiveHint: true },
  preview_token: { readOnlyHint: true },
  set_token_art: { destructiveHint: true },
  show_token_variants: { readOnlyHint: true },
};

describe("tool annotations", () => {
  it("every tool in `tools` has exactly the expected annotations", () => {
    expect(Object.keys(expected).sort()).toEqual(
      tools.map((t) => t.name).sort(),
    );
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toEqual(expected[tool.name]);
    }
  });
});
