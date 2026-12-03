# @ttrpg-agents/mcp

MCP server (stdio) exposing the encounter tools from `@ttrpg-agents/engine`.

## Run

```sh
npm run build          # the server runs from packages/mcp/dist
node packages/mcp/dist/stdio.js
```

The repo-root `.mcp.json` registers it as `ttrpg-agents` for Claude Code
(approve the project server on first use).

`npm run status` prints the setup report, the same text as the `setup_status` tool:
what is set up and a fix for each problem (see [`docs/settings.md`](../../docs/settings.md), Check a setup).

The encounter is stored in SQLite (implemented by [`@ttrpg-agents/store-sqlite`](../store-sqlite/README.md)) in the file the `database` setting names; see [`docs/settings.md`](../../docs/settings.md).

The project skill `.claude/skills/dm-encounter` tells Claude how to turn DM
table commands into these tool calls (see its `EVALS.md` for the prompt evals).

## Tools

| Tool                   | Purpose                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_monsters`      | Name search (top 10) with keys; old SRD 5.1 names match too, shown as renamed (alias) hits                                                                  |
| `get_statblock`        | Markdown statblock by key                                                                                                                                   |
| `open_statblock`       | Open a monster's D&D Beyond 2024 page (by key) in the default browser; replies with the link; needs a login that owns the 2024 Monster Manual               |
| `add_monsters`         | Add groups (`monster`, `count`, `hp`) in one call; rolls HP/init; `join` (id or exact name) adds to that monster's group and initiative                     |
| `preview_monsters`     | Dry run of `add_monsters` (same arguments and checks): names, AC, average HP and dice, init modifier, footprint, room cells; adds nothing                   |
| `move_monsters`        | Move monsters (ids or exact names, all-or-nothing) into a saved room, keeping their state; one already in that room avoids its own cells                    |
| `list_encounter`       | Encounter in initiative order with AC and HP, and the removed monsters that can be restored                                                                 |
| `apply_damage`         | Damage by instance id or exact name (clamped at 0)                                                                                                          |
| `heal`                 | Heal by instance id or exact name (clamped at max)                                                                                                          |
| `set_hp`               | Set an exact current HP by id or exact name (clamped to 0..max); reports before/after and any clamp                                                         |
| `set_max_hp`           | Set an exact max HP by id or exact name; HP is lowered if above it, never raised; reports before/after and any clamp                                        |
| `reset_max_hp`         | Reset max HP (by id or exact name, all-or-nothing) to the statblock average or a new roll; full HP stays full; reports before and after                     |
| `set_armor_class`      | Set an exact armor class by id or exact name; reports before/after and any clamp                                                                            |
| `remove_monsters`      | Remove several targets, all-or-nothing                                                                                                                      |
| `restore_monsters`     | Bring back removed monsters by instance id or exact name, all-or-nothing, with HP and initiative; a taken name gets a new number                            |
| `rename_monster`       | Rename by instance id or exact name; unique, non-empty                                                                                                      |
| `change_monster_type`  | Change monsters (id or exact name, all-or-nothing) to another type: new name, HP, AC, size; keeps damage, initiative roll, group, place                     |
| `set_initiative`       | Set an exact initiative by instance id or exact name; reports before and after                                                                              |
| `roll_initiative`      | Roll initiative for several monsters by id or exact name (one roll per group, or each); reports roll, modifier, before and after                            |
| `split_initiative`     | Give several monsters their own initiative group each, by id or exact name; keeps each value, or rolls each with `roll`                                     |
| `merge_initiative`     | Put several monsters in one initiative group by id or exact name; each takes the first named monster's initiative, no roll                                  |
| `set_stats_visibility` | Show or hide several monsters' Stat Bubbles (HP and AC) to the players                                                                                      |
| `clear_encounter`      | Remove every monster; replies with their names, and `restore_encounter` can bring them back                                                                 |
| `restore_encounter`    | Bring back every monster the last clear removed, with HP, initiative, group and stats visibility; a taken name gets a new number                            |
| `undo`                 | Undo the last change, again the one before; table edits stay; not clears, map/room, renames/bindings, creature, party or token art changes; names next undo |
| `table_status`         | Owlbear room and scene status, in sync or not with the open scene's encounter (named); our tokens left alone; art for the GM to pick or re-upload           |
| `setup_status`         | Is this setup ready: profile, config, settings, database, newest backup, bridge with this profile's token, GM tab, tokeniser; a fix per problem             |
| `use_map`              | Use the map aligned on the Owlbear scene; reports its grid size                                                                                             |
| `set_rooms`            | Name rooms on the map in use by display-cell ranges (confirmed, or proposed); a room named like a saved one replaces it                                     |
| `list_rooms`           | The saved rooms of the map in use with their status and ranges where the map sits now                                                                       |
| `remove_rooms`         | Remove saved rooms by name, all-or-nothing                                                                                                                  |
| `get_map_image`        | Gridded image of the map in use as the DM sees it (an image block) and its grid size; needs the bridge                                                      |
| `propose_rooms`        | Room proposals from ranges read on the map image: each range shrunk by one cell where the room is at least three cells wide; saves nothing                  |
| `list_encounters`      | Every encounter: name, live monster count, whether its scene is the open one, another or none, which is current; creates none                               |
| `rename_encounter`     | Rename the open scene's (else the current) encounter, or the one named in `encounter`; non-empty, unique ignoring case                                      |
| `use_encounter`        | Make a named encounter that has no scene the open scene's encounter (the scene must have none); refused with the reason otherwise                           |
| `create_creature`      | Store a creature in a book, from scratch or copied (`from`) with changes; key `<book>_<slug>`; replies its rolls, text-only entries, findings               |
| `edit_creature`        | Change a stored creature by key with the same changes plus `page`; key and book kept; monsters in encounters keep their values and are named                |
| `remove_creature`      | Delete a stored creature by key; refused while a monster in any encounter uses it, naming them                                                              |
| `list_creatures`       | The stored creatures (key, name, book, page, CR), of one book with `book`                                                                                   |
| `preview_token`        | Preview a round token of an absolute path or https URL at its most salient point or `focus`, `zoom` 1 to 8; image and crop line; stores nothing             |
| `set_token_art`        | Set a type's art by key, replacing any: `image` as `preview_token` makes it, or `variant` from `show_token_variants`; the reply names what it replaced      |
| `show_token_variants`  | A monster type's TooManyTokens variants as one numbered contact-sheet image, 20 a page (`page`); stores nothing                                             |
| `set_party`            | Store the party's size and level (`size`, `level`); give either or both; takes no encounter, creates none; `undo` does not cover it                         |
| `assess_difficulty`    | XP and band against the SRD budgets for the stored party, or `partySize`/`partyLevel` for this call; `with` adds unstored monsters                          |

Every tool that reads or changes an encounter takes an optional `encounter`, an
encounter's name in any case (`use_encounter` requires it); `list_encounters`,
`table_status` and the tools that read no encounter take none. Without it a call
acts on the open scene's encounter, or with no scene open on the current one;
naming one with no scene open makes it current. In an open scene with no
encounter only `add_monsters` and `use_map` start one; the other encounter tools
reply "This scene has no encounter yet.". A reply begins with
`New encounter: <name>` when the call created its encounter, or with
`Encounter: <name>` when no scene is open or the call named an encounter other
than the open scene's; its structured content carries the name as `encounter`.

The creature tools (`create_creature`, `edit_creature`, `remove_creature`,
`list_creatures`) take no `encounter` and never create one. The three that
change a creature note their command on the open scene's encounter, or with no
scene open on the current one, when there is one, so `undo` right after one says
it does not cover the creature change. Findings never block: the creature is
stored and the reply lists them with the values the engine expects.
`edit_creature` leaves the monsters already in encounters as they are (max HP,
AC, size and name) and names them; `remove_creature` is refused while a monster
in any encounter uses the creature.

`set_party` stores the party's size and level, the two numbers the difficulty
maths needs; give either or both, and the other keeps its stored value. It takes
no `encounter`, creates none, and notes its command like the creature tools, so
`undo` right after it says it does not cover it.

`assess_difficulty` is a read-only encounter command. It totals the XP of the
encounter's monsters, plus any `with` monsters (keys and counts as
`add_monsters` takes them, never stored), against the SRD's budgets for the
stored party, or for `partySize` and `partyLevel` given for that call, and names
the band: Low, Moderate, High or above High. In an open scene with no encounter
it assesses the `with` monsters alone, or without them replies "This scene has
no encounter yet.". `inLair` counts monsters with a lair variant at the next
CR's XP. The tables are the SRD's, loaded at startup in `src/stdio.ts`.

`set_token_art` takes no `encounter` and never creates one. Like the creature
tools it notes its command on the open scene's encounter, or with no scene open
on the current one, when there is one, so `undo` right after it says it does not
cover the art change. It replaces the type's art whatever set it (a GM pick, an
earlier variant or the default) and stores the token's bytes in the same
transaction. A token whose hash the type's art already has keeps that art and
its url, and changes and notes nothing. The GM publishes a new image from the
extension panel (Re-upload, then Pick the uploaded image); a `variant` is
published at once, with its url.

`show_token_variants` takes no `encounter`, creates none and stores nothing: it
loads the sheet's images and replies with one line. A `variant` is a number from
that sheet, used as it is (no `focus` or `zoom`).

`add_monsters`, `change_monster_type`, `restore_monsters` and
`restore_encounter` give a monster type with no art its TooManyTokens default
before its monsters are written: the server fetches the image from
cdn.jsdelivr.net, else raw.githubusercontent.com (5 s per image), stores the
bytes and sets the art with source `default`. The reply gets one line per such
type: `<Name>: token art set to the TooManyTokens default.`, or
`No TooManyTokens art for <Name>; the GM will be asked to pick.` with the
reason. A failed fetch never fails the call: the monsters are written and the
GM picks the art as before. A type with art, or one the pack does not cover,
gets no line. `undo` of these calls leaves the art.

`table_status`, `use_map`, `set_rooms`, `list_rooms`, `get_map_image`,
`move_monsters`, and `add_monsters` or `preview_monsters` with a `room`, need the bridge running (`npm run bridge`) and a GM
tab open: they ask the table through the engine's `TablePort` (wired to the bridge
client in `src/stdio.ts`), and a stopped bridge, no tab or a slow tab come back as
`isError` results. `remove_rooms` and `propose_rooms` do not ask the table.
Each encounter has its own map in use, and rooms are kept per map item, so
encounters on one map share them.
`setup_status` does not need the bridge: it reports a missing bridge or tab as a row.

`open_statblock` opens the page with macOS `open` (other platforms are refused, see `src/system-browser.ts`). When the browser cannot be opened it still replies with the link, and a monster without a page (Giant Fly) gets a reply saying so.

Domain errors (unknown monster, ambiguous target, bad amount) come back as
`isError` results rather than protocol errors.
