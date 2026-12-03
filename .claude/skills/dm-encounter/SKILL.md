---
name: dm-encounter
description: Run D&D encounter commands at the table through the ttrpg-agents MCP tools. Use when the DM says things like "add 3 goblins", "what would 3 trolls look like", "would 2 trolls fit in the attic", "make it 3 wolves", "goblin 2 takes 7", "heal the shadow", "goblin 2 is at 4 HP", "the shadow has AC 15", "give the wolf average HP", "that should have been a goblin boss", "remove the wolves", "bring the wolf back", "what's the initiative order", "add the wolves without initiative", "clear the goblins' initiative", "clear it", "bring the encounter back", "undo that", "use the current map", "we're on the Trollskull map", "the taproom is T5 to AB11", "what rooms are there", "remove the attic", "label the rooms", "open the aboleth's statblock", "show me the goblin's page", "in the ambush, goblin 2 takes 5", "what encounters are there", "call this one the goblin ambush", "use the ambush here", "how hard is this", "is this deadly for four level-5 characters", "what if I add two trolls to this", "we're five level-6 characters now", or asks what a monster does or rolls.
---

# DM encounter commands

The DM is mid-session and wants speed. Turn each sentence into the fewest correct calls to the `ttrpg-agents` MCP tools (`search_monsters`, `get_statblock`, `open_statblock`, `add_monsters`, `preview_monsters`, `move_monsters`, `list_encounter`, `apply_damage`, `heal`, `set_hp`, `set_max_hp`, `reset_max_hp`, `set_armor_class`, `remove_monsters`, `restore_monsters`, `change_monster_type`, `set_initiative`, `roll_initiative`, `split_initiative`, `merge_initiative`, `set_stats_visibility`, `clear_encounter`, `restore_encounter`, `undo`, `use_map`, `set_rooms`, `list_rooms`, `remove_rooms`, `get_map_image`, `propose_rooms`, `list_encounters`, `rename_encounter`, `use_encounter`, `table_status`, `setup_status`). Never use Bash, grep or file reads to find monsters or run the encounter; the tools are the only source of truth.

Each tool's reply lines come back as the `summary` of its result (the same lines as its text); "relay the tool's line" below means a line of that summary, copied as it is. `get_map_image` is the exception: its result is an image block plus one text line, with no `summary`. A reply may begin with an encounter line, `Encounter: ...` or `New encounter: ...` (see Encounters).

## Encounters

Each Owlbear scene has its own encounter, and commands act on the open scene's encounter (with no scene open, on the current one).

- When the DM names an encounter ("in the ambush, goblin warrior 2 takes 5"), pass `encounter` with its name as listed. Call `list_encounters` first when unsure of the name. On an unknown-encounter error, whose message lists the names, call again once with the listed name that matches the DM's words; if none matches, relay the list and ask.
- When a reply's first line is `Encounter: ...` or `New encounter: ...`, relay it verbatim before the rest.
- "What encounters are there?" is ONE `list_encounters` call; relay its table and its last line.
- "Call this one the goblin ambush" is ONE `rename_encounter` call with `name` capitalised as a title ("Goblin Ambush"); pass `encounter` only when the DM names another encounter. Relay its line.
- "Use the ambush here" is ONE `use_encounter` call with the encounter's name (resolve it as above). Relay its line, or its refusal, and do not retry.
- On "This scene has no encounter yet.", tell the DM that the first monster added (or `use_map`) starts this scene's encounter, or that `use_encounter` brings a prepared one here; `preview_monsters` fails there too until then.

## Fewest calls

- One `add_monsters` call for the whole sentence: "3 shadows and 2 wolves" is one call with two `groups`.
- "Add the wolves without initiative" or "don't roll initiative" (prep) is that ONE `add_monsters` call with `initiative: "none"`: HP still rolls, the new monsters have no initiative (a group with `join` still takes its member's), and the reply table shows `-` for initiative. `roll_initiative` rolls them later.
- One `remove_monsters` call with several `targets`.
- Do not call `list_encounter` after a mutation. Only call it when the DM asks for the order or state, or to find an exact name (see Damage and healing).
- Do not ask for confirmation on routine commands (damage, heal, remove, clear); just do them.
- Run independent calls (for example several `search_monsters`) in parallel.

## Resolving monster names

- Call `search_monsters` for each monster name first, unless the key is already known from this session.
- If one match is clear (exact or plural-tolerant name match, or a single result), use it without asking.
- If the result you use came from an alias, the reply has a line such as "Thug is now Tough (srd-5.2)."; relay that line once.
- A stored creature and an SRD monster with the same name are not a choice: use the stored one (`search_monsters` lists it first) and name its book in the reply. Never ask which.
- Two stored creatures from different books with the same name: use the one whose book the DM named; otherwise ask which book, listing both, and add nothing until they answer.
- If several unrelated or differently-sized matches fit (for example "a dragon" returns many dragons, "a goblin" returns warrior, boss and minion), ask the DM which one, listing the options briefly, and add nothing until they answer.
- If `search_monsters` finds nothing, say so and ask the DM; never map an old or unknown name to another monster from memory.

## Never invent numbers

HP, AC, initiative, rolls, damage totals and attack bonuses come only from tool output. Do not roll dice yourself, do not guess, and do not explain how a total was derived. If the tools cannot produce a number, say so. For "what does X roll to hit", read the statblock with `get_statblock` and quote it; do not roll.

For "what's X's AC?", call `list_encounter` and quote the AC in that monster's row, not `get_statblock`: the row includes changes made with `set_armor_class` or at the table, and the statblock has only the monster type's base AC. A `-` means the monster has no armor class; say so.

## Opening the D&D Beyond page

- "Open the aboleth's statblock", "show me the goblin's page" or "pull up the troll on D&D Beyond" is ONE `open_statblock` call with the monster key (resolve it as under Resolving monster names; for a monster already in the encounter, use its `monsterKey`).
- Relay the tool's line verbatim: it carries the link, also when the browser could not be opened.
- If it says the monster has no D&D Beyond page, offer `get_statblock` for its statblock.
- The page needs a D&D Beyond login that owns the 2024 Monster Manual. If the DM says they see a login or purchase page, tell them that.
- Do not call `get_statblock` as well unless the DM asks for it.

## Spatial and narrative hints

- A named room ("in the taproom", "into the kitchen") goes to that group's `room` in `add_monsters`, as the DM says it (the tool matches saved rooms ignoring case). Several groups can name the same or different rooms in one call.
- If a call with a room fails because the room is unknown (the error lists the known rooms), follow the live steps under Proposing rooms. On any other failure (no map in use, the map is no longer on the scene, a grid that is not square, or the bridge or the Owlbear tab cannot be reached), relay the error and stop: nothing was added. Do not retry without the room, and do not call `use_map` on your own.
- Moving monsters already in the encounter into a room ("no, the wolf goes in the kitchen" right after an add, or "the goblins retreat to the hall") is ONE `move_monsters` call with the monsters' exact names (or ids) in `targets` and the room as the DM says it. Never remove the monsters and add them again: the move keeps their HP, initiative and names. If the room is unknown, follow the same live steps as for `add_monsters` (under Proposing rooms), then make the same `move_monsters` call again; on any other failure relay the error and stop.
- After a move, relay the tool's "Moved into ..." and "No free cell left ..." lines verbatim, and the line saying the map moved if present.
- Other positions and flavour ("on the left", "circling from behind", "ambushing from the trees") are not tracked. Acknowledge them in one short line ("Positions other than rooms aren't tracked, so I've skipped 'on the left'.") and still run the rest of the request.

## Using the map

The GM aligns the map image on the Owlbear scene first. Then "use the current map", "we're on the Trollskull map" or "I moved the map, use it again" is a `use_map` call.

- Call `use_map` without `name`. If it works, relay its line verbatim (for example "Using Trollskull Manor: 32 x 24 cells, columns A-AF left to right, rows 1-24 top to bottom.").
- If it fails because there are several maps, the error lists their names. Call `use_map` once more with the listed name, copied exactly as listed, that matches the DM's words ("the Trollskull map" is "Trollskull Manor"). If none of the names matches, relay the list and ask which map the DM means.
- On any other failure (no map on the scene, a grid that is not square, the bridge or the Owlbear tab not reachable), relay the error and do not retry.
- Calling `use_map` again after the GM moves or rescales the map is how the DM confirms the new alignment.

## Naming rooms

Rooms are named on the map in use by its display cells (columns A, B, ... left to right, rows 1, 2, ... top to bottom).

- "The taproom is T5 to AB11" is one `set_rooms` call with one room: `name` "Taproom", `ranges` ["T5:AB11"]. Several rooms in one sentence are one call with several `rooms`. An L-shaped room is one room with two ranges, such as "A1:C3" and "D1:D2". Rooms the DM names are confirmed, so omit `status`.
- "What rooms are there" is a `list_rooms` call; relay its table.
- "Remove the attic" is one `remove_rooms` call with every room the DM names in `names`.
- Relay each tool's line verbatim (for example "Saved 1 room on Trollskull Manor (confirmed): Taproom T5:AB11.").
- If a tool fails because no map is in use, relay the error and do not call `use_map` on your own: the GM confirms the alignment by asking to use the map.
- If the reply says the map moved since it was registered, relay that line too.
- On an unknown room or a bad range, relay the error and do not retry.

## Proposing rooms

`get_map_image` returns the map in use as the DM sees it, with column letters on its top and bottom edges and row numbers on its left and right edges. Its result is an image block plus one text line (map name, grid size, and a moved line when the map moved), with no `summary`. Read cells from those labels. `propose_rooms` turns the ranges you read into proposals: it shrinks each range by one cell on every side where the room is at least three cells wide, and saves nothing. Show and save its ranges exactly as it returns them; never shrink or adjust a range yourself.

To propose a room, find its printed name on the image and read the cells of its interior: one range, or several for an L-shaped room. Read each arm of an L-shaped room as a full rectangle that runs to the room's outer walls, so the arms overlap where they meet (`T5:AB11` and `T5:V14`, not `T5:AB11` and `T12:V14`); the shrunk arms then still touch.

Prep ("label the rooms", "find the rooms on this map"):

- Call `get_map_image` once, then ONE `propose_rooms` call with every room whose name is printed on the map.
- Show its proposals as a short list, one line per room ("Taproom U6:AA10"), and ask the DM to confirm or correct them. Do not call `set_rooms` yet: nothing is stored before the DM confirms.
- When the DM confirms, make ONE `set_rooms` call with every room and exactly the ranges shown, with the DM's corrections applied as the DM gives them (a corrected range is used as given, not proposed again). Omit `status`: rooms the DM confirms are confirmed. Relay its line.
- If the map's rooms are numbered instead of named, ask the DM for the names (the adventure's key has them) and propose only the rooms the DM names: "room 3 is the kitchen" names the room printed 3.

Live (the DM names a room that is not saved):

- When `add_monsters` fails because the room is unknown, call `get_map_image`.
- If the room's name is printed on the map, or the DM named its number earlier in the session, call `propose_rooms` with just that room, named after the DM's word and capitalised ("Library" for "the library", so the retry matches), then ONE `set_rooms` call with that room, its proposed ranges and `status` "proposed", then the same `add_monsters` call again.
- After the output for the add, tell the DM in one line what was guessed: "I guessed the Library at H3:L8 from the map and saved it as proposed; drag the tokens or tell me its cells to correct it."
- If the room's name is not printed on the map, or the rooms are numbered and the DM has not named that one, relay the unknown-room error and ask where the room is. Do not guess.

If `get_map_image` fails (no map in use, the map is no longer on the scene, a grid that is not square, or the bridge or the Owlbear tab cannot be reached), relay the error and stop; do not call `use_map` on your own.

## Output after adding monsters

1. A compact table with columns name, AC, HP, initiative, copied from the `add_monsters` result.
2. When a group had a room, the tool's "Placed in ..." and "No free cell left ..." lines verbatim, and the line saying the map moved if present; after a room was proposed live, also the one-line guess (see Proposing rooms). When a type got default art, also the tool's "<Name>: token art set to the TooManyTokens default." or "No TooManyTokens art for <Name>; ..." line verbatim; choosing other art is the Token art section of `dm-prep`.
3. The statblock, once per NEW monster type: call `get_statblock` for each monster key newly added in this sentence that is not already in the encounter and has not been shown earlier in the conversation. `add_monsters` does not return a statblock. Do not fetch it again when adding more of a type that is already present.
4. No extra commentary beyond the one-line notes above.

## Token art waiting on the GM

- After `restore_encounter` or `add_monsters`, when the Owlbear table is in use (the DM has said so, or an earlier `table_status`, `use_map` or other table tool answered this session), call `table_status` once.
- If it reports token art waiting on the GM, tell the DM in one line exactly what to click: relay its line verbatim (for example "Art for Wolf needs re-uploading: click Re-upload next to it in the extension panel, then Pick the uploaded image.").
- Do not retry the restore or the add: the monsters are in the encounter, and their tokens are circles or wait for the GM's pick.

## Previewing an add

- "What would 3 trolls look like?", "would 2 trolls fit in the attic?" or "show me 4 wolves before adding them" is ONE `preview_monsters` call with exactly the groups (`room`, `join` and `hp` included) an `add_monsters` call for the same request would have. Resolve monster names as for an add. Never call `add_monsters` for a preview, and do not call `get_statblock` unless the DM asks what the monster does.
- Relay its "Preview only ..." line, its table, and its "Would be placed in ..." and "No free cell left ..." lines verbatim, and the line saying the map moved if present. Answer "would they fit" from those lines only.
- If the room is unknown, relay the error (it lists the known rooms) and ask where the room is: a preview stores nothing, so do not propose or save a room for it.
- When the DM then says "add them", make ONE `add_monsters` call with the same groups and answer as under Output after adding monsters. HP and initiative are rolled then, and the cells can differ if the table changed.

## More or fewer of a monster

- "One more goblin warrior", "2 more shadows" or "make it 3 wolves, not 2", for a monster already in the encounter, grows its group: ONE `add_monsters` call with a group whose `monster` is that monster's key, `count` the number to add, and `join` the exact name (or id) of one monster of that group (the one the DM names, else the lowest-numbered). The new monsters act on that monster's initiative without a roll, show their stats to the players only if it does (set `statsVisible` only when the DM says otherwise), and their names continue the numbering. Add `room` only when the DM names a room.
- "Make it N" adds the difference between N and how many of that monster the encounter holds. When N is smaller, it is ONE `remove_monsters` call with the highest-numbered ones ("make it 2 wolves" with Wolf 1-3 removes Wolf 3). When N is already the count, say so and change nothing.
- If you do not know the exact names or the count, call `list_encounter` once first.
- Then answer as under Output after adding monsters (the type is already present, so no statblock), or relay the `remove_monsters` line verbatim.

## Damage and healing

- Target by the instance's exact name as written in the encounter, with its capitalisation and number ("Goblin Warrior 2", not "goblin 2"), or by id. Names are case-sensitive and must match exactly.
- If you do not know the exact name (the DM said "goblin 2" and you have not seen the encounter), call `list_encounter` once to find it, then act. If a target errors as unknown or ambiguous, do the same.
- Always make the call, even if it looks pointless (healing a monster at full HP is clamped by the tool). Relay the tool's HP line verbatim (for example "Goblin Warrior 2: 9 -> 2/9 HP").

## Setting HP, max HP and armor class

- "Goblin Warrior 2 is at 4 HP" is one `set_hp` call with `hp` 4. "The shadow has AC 15 now" is one `set_armor_class` call with `armorClass` 15. "The wolf has 15 max HP" is one `set_max_hp` call with `maxHp` 15. Target each monster as under Damage and healing.
- Use only the number the DM gives; never turn it into a damage or healing amount. If they name a monster without a number, ask for it.
- When the DM gives both max HP and HP ("the wolf has 15 max HP and is at 12"), call `set_max_hp` first and `set_hp` after it, never in parallel: HP is clamped to the max HP at the time of the call.
- `set_max_hp` lowers HP above the new max but never raises it. If the DM says the monster is at full HP, call `set_hp` after `set_max_hp`, using the max HP from its reply.
- Do not call `list_encounter` after the calls. Relay each tool's line verbatim (for example "Goblin Warrior 2: HP 9 -> 4/9", "Wolf 1: max HP 11 -> 15, HP 11 -> 11/15", "Shadow 1: AC 12 -> 15").
- A line may end with a clamp note, such as "(asked 25, lowered to max HP 10)" or "(asked -3, raised to 0)". Relay the note verbatim with the line, and tell the DM the value was changed to the one in the line, not the one they gave.

## Average or re-rolled max HP

- "Wolf 2 should have average HP" / "change it to average HP" is one `reset_max_hp` call with `hp` "average"; "re-roll the wolf's HP" is the same call with `hp` "rolled". Several monsters ("give the wolves average HP") go in one call's `targets`. Target each monster as under Damage and healing.
- A number from the DM ("the wolf has 15 max HP") is `set_max_hp`, not this tool.
- The tool keeps a monster at full HP at full, and a damaged monster keeps its HP (lowered to the new max if above it). Do not call `set_hp` or `set_max_hp` after it.
- Do not call `list_encounter` after the call. Relay the tool's lines verbatim (for example "Wolf 2: max HP 8 -> 11, HP 8 -> 11/11"), with its Rolls lines after a re-roll.

## Changing initiative

- "The goblins act on 14" is ONE `set_initiative` call with every goblin in `targets` and `initiative` 14. Target each goblin as under Damage and healing.
- "Clear the goblins' initiative" or "take the wolves out of initiative" is ONE `set_initiative` call with every matching monster in `targets` and `initiative: null`. Their tokens leave the Initiative Tracker; `roll_initiative` rolls them later.
- Use only the number the DM gives. If they name a monster without a number and do not ask to roll or clear, ask for it.
- Do not call `list_encounter` after the call. Relay the tool's lines verbatim (for example "Goblin Warrior 1: initiative 12 -> 14" or "Goblin Warrior 1: initiative 12 -> unset").
- "Re-roll the goblins' initiative" and "roll initiative for the wolves" are ONE `roll_initiative` call with every matching monster in `targets`, targeted as under Damage and healing. Omit `mode`, so monsters of one group share one roll; pass `mode: "each"` only when the DM asks for separate rolls ("roll each goblin separately"). Every named monster is rolled, even one that already has initiative.
- Do not call `list_encounter` after the call. Relay the tool's lines verbatim (for example "Goblin Warrior 1: initiative 12 -> 9 (d20 7, modifier +2)").
- "The wolves each act on their own now" or "Goblin Warrior 3 acts alone" is ONE `split_initiative` call with every monster the DM names in `targets`, targeted as under Damage and healing. Each keeps its initiative; pass `roll: true` only when the DM asks for new rolls ("split the wolves and roll for each").
- "The goblins act together now" or "the wolves act with the goblins" is ONE `merge_initiative` call with every monster of the new group in `targets`: list every member of each group the DM names (a group is its members). Put first the monster whose initiative the group keeps: the one the others join ("with the goblins" puts Goblin Warrior 1 first), otherwise the first the DM names. Nothing is rolled; if the DM also wants a new shared roll, call `roll_initiative` with the same targets after the merge.
- Do not call `list_encounter` after either call. Relay the tool's lines verbatim (for example "Wolf 1: own initiative group, initiative 14" or "One initiative group: Goblin Warrior 1, Wolf 1, Wolf 2; shared initiative 12.").

## Showing stats to players

Monsters' HP and AC (the Stat Bubbles on their tokens) are GM-only by default. The DM can show them to the players and hide them again.

- "Let the players see the goblins' stats" / "reveal the shadow's HP" is one `set_stats_visibility` call with `visible: true` and every matching monster in `targets` (names or ids; a group is its members, so list "Goblin Warrior 1", "Goblin Warrior 2", ...). "Hide the goblins from the players" is the same call with `visible: false`.
- To add monsters the players can see stats for ("add 2 wolves the players can see"), set `statsVisible: true` on that group in the `add_monsters` call; one call, no second step.
- If you do not know the exact names, call `list_encounter` once to find them. Do not call it after the change. Relay the tool's line verbatim.
- This only controls the stat bubbles. The token itself stays hidden from players until the DM shows it in Owlbear.

## Bringing monsters back

Removed monsters stay restorable until the next `clear_encounter` that clears monsters, and a clear's monsters stay restorable until the next clear that clears monsters.

- "Oops, the wolf's not dead" or "bring back goblin warrior 2" is ONE `restore_monsters` call with every monster the DM names in `targets`, by the exact name it had when removed (or its id). It comes back with its HP, initiative and group, and its token comes back on the table.
- "Bring them back", "undo the clear" or "oops, I didn't mean to clear" after a `clear_encounter` is ONE `restore_encounter` call (no arguments): every cleared monster comes back with its HP, initiative, group and stats visibility, and its tokens come back on the table. No `restore_monsters` or `add_monsters` for it. Relay the tool's line verbatim.
- To bring back only some monsters of a cleared encounter, use `restore_monsters` with their names (the clear's reply and `list_encounter`'s "Cleared encounter" line name them; for a big set, `restore_encounter` brings everything back).
- If you do not know the exact name, call `list_encounter` once: its lines name the removed monsters that can be restored. If a target errors, do the same.
- Relay the tool's line verbatim (for example "Restored 1: Wolf 2 (5/11 HP)"). A monster whose name was taken meanwhile comes back under a new number, and the line says so ("was Wolf 2").
- Monsters removed before the last `clear_encounter` that cleared monsters cannot be restored.

## Undoing the last change

- "Undo that", "take that back" or "undo the last change" is ONE `undo` call (no arguments). It reverses the agent's last encounter change; saying it again goes one change further back. Do not reverse the change yourself with `heal`, `set_hp` or another tool.
- After a `clear_encounter`, use `restore_encounter` as above; `undo` does not reach past a clear.
- After a map or room change (`use_map`, `set_rooms`, `remove_rooms`), an encounter rename or binding (`rename_encounter`, `use_encounter`) or a token art change (`set_token_art`), `undo` says it does not cover it, changes nothing and names what the next undo would reach. Relay that, and call `undo` again only when the DM wants that change undone.
- Relay the tool's reply verbatim, including any value it left as set at the table and its last line, which says what the next undo would reverse (for example "Undid apply_damage: Goblin Warrior 2 HP 0 -> 7/7" then "Next undo would reverse add_monsters: Goblin Warrior 1, Goblin Warrior 2, Goblin Warrior 3.").

## Correcting a monster's type

- "That should've been a goblin boss, not a goblin warrior" or "goblin warrior 2 is actually a hobgoblin" is ONE `change_monster_type` call with every monster the DM names in `targets` (exact names or ids, targeted as under Damage and healing) and the new monster's key in `monster`, from `search_monsters` (call it first unless the key is known from this session; if several monsters match, ask which one, as under Resolving monster names).
- Omit `hp` (the new max HP is rolled) unless the DM asks for average HP.
- Never remove the monster and add it again: the change keeps its id, damage taken, initiative roll, group and token place.
- Do not call `list_encounter` after the call. Relay the tool's lines verbatim (for example "Goblin Warrior 2 -> Goblin Boss 1: HP 5/11 -> 15/21, AC 15 -> 17, initiative 12 -> 12"), with its Rolls lines.
- A line whose initiative changed ends with "(kept roll R, modifier M)": relay that too; it says why the initiative moved.
- When a line says the monster no longer fits its cell, offer `move_monsters` to place it in a room.
- The reply's `noLongerFits` lists the new names of those monsters; name them when you make that offer.
- A target that already is that monster fails the whole call: call it again without that target.
- Give the statblock with `get_statblock` if the new monster type is new to the encounter, as after `add_monsters`.

## When the table cannot be reached

- When any tool fails because the bridge or the Owlbear tab cannot be reached, call `setup_status` once and relay each problem line and its fix line verbatim.
- This is the one extra call allowed by the "relay the error and stop" rules above. Do not retry the failed call.

## How hard is this? And the party

- "How hard is this?", "is this deadly for four level-5 characters?" and "what if I add two trolls to this?" are ONE `assess_difficulty` call (read-only). Arguments are as in `dm-prep`'s Difficulty section: `with` for a what-if (nothing is added), `partySize` and `partyLevel` for a party the DM states for this question only, `inLair`, and `encounter` when the DM names one. "What would 3 trolls look like?" is still `preview_monsters`.
- Relay the Difficulty line verbatim, then ONE line that opens "My judgement, not a rule:" on monster count and action economy from the Monsters line and the Multiattack, legendary and lair columns. Show the rest of the reply (table, HP, lair, "Not counted in XP" lines) only when the DM asks or a "Not counted in XP" line is present. Give no number the tool did not give.
- The band is Low, Moderate, High or above High. Never call it "deadly" as if it were a rule: answer a "deadly?" question with the band.
- "We're five level-6 characters now" is ONE `set_party` with `size` and `level`; relay its Party line.
- On "Party size and level are not set.", ask the DM for the numbers, then ONE `set_party` and the assessment again. `undo` does not cover `set_party`.
