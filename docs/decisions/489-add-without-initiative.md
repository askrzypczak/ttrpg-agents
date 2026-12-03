# feature: add monsters without initiative and clear it on existing ones, for prep

Issue: [#489](https://github.com/askrzypczak/ttrpg-agents/issues/489).

## 489.1 Initiative is cleared through `set_initiative`, which takes `targets` and a nullable `initiative`, not through a new tool

- Decided by: maintainer, 2026-12-03, plan gate.
- Context: the ticket asked for one call that clears initiative on several monsters, either by letting `set_initiative` accept null or with a small new tool. `set_initiative` took one `target` and an integer.
- Options:
  - Chosen: `set_initiative` takes `targets` (replacing `target`) and `initiative: number | null`; null clears. No new tool, and "the goblins act on 14" becomes one call too. Replacing `target` breaks no stored call: the agent reads the tool schemas at each session start.
  - A new `clear_initiative { targets }` tool, shaped like `roll_initiative`: one more tool, and `set_initiative` stays single-target.
- Where: `setInitiativeTool` in `packages/mcp/src/tools.ts`; "Changing initiative" in `.claude/skills/dm-encounter/SKILL.md`.
- Status: active

## 489.2 With `initiative: "none"`, a group that joins a member still takes the member's current initiative

- Decided by: maintainer, 2026-12-03, plan gate (question raised by the spec-auditor).
- Context: 286.2 has a `join` group take its member's current initiative, null included, in every mode. With `none`, the ticket asks that new monsters start with no initiative.
- Options:
  - Chosen: `none` applies to groups that would roll; a `join` group takes the member's value as in the other modes, so a group never holds mixed values because of the add.
  - `none` wins and joined monsters start with no initiative: the group holds mixed values until the next roll.
- Where: `addMonsters` in `packages/engine/src/encounter/add-monsters.ts`.
- Status: active

## 489.3 An agent clear removes the token from the Initiative Tracker instead of the extension adopting its count back

- Decided by: maintainer, 2026-12-03, plan gate (fix in this ticket rather than a prerequisite ticket); rule shape by the work-ticket orchestrator and the spec-auditor.
- Context: the extension adopted a tracker count on a token whose instance has no initiative, whatever the baseline. A clear of a monster already in the tracker would be reverted by the table about 1.5 s later, and so would `undo` of a roll on a monster that had none.
- Options:
  - Chosen: when an `mcp` change cleared the initiative, or a snapshot finds it cleared while the token's count still has a baseline, the planner deletes the tracker key and drops the baseline; the snapshot case is listed in the panel's override list. A count typed on a token with no baseline is still adopted.
  - A separate prerequisite ticket: smaller PRs, but a clear stays useless at the table until both land.
  - Leave the extension as it is: clearing only works for tokens not in the tracker.
- Where: `planSync` in `packages/owlbear/src/sync-plan.ts`; `docs/architecture.md` ("Table edits are written back", "Who owns what"); `packages/owlbear/README.md`.
- Status: active

## 489.4 `list_encounter` keeps printing `-` for a monster with no initiative

- Decided by: maintainer, 2026-12-03, plan gate.
- Context: the ticket asked that `list_encounter` show a monster with no initiative as unset. It already prints `-`, the table's mark for any empty value, with `null` in structured content, and sorts it last.
- Options:
  - Chosen: keep `-`; no change.
  - Print `unset` in the initiative column of the `list_encounter`, `add_monsters` and preview tables: one more AC and test, and other empty cells keep `-`.
- Where: `listEncounterTool` in `packages/mcp/src/tools.ts`.
- Status: active

## 489.5 A tracker removal for a cleared initiative is skipped only for a value the table itself is clearing, and noted in the panel only when no `mcp` change explains it

- Decided by: implementer, 2026-12-03, implementation; not human-approved.
- Context: 489.3's removal can meet a table edit of the same count in flight or settled, and a reconcile can both follow a snapshot and carry an `mcp` clear.
- Options:
  - Chosen: the removal is skipped only when every value read off the token equals an in-flight or settled edit (the same filter adoption uses); a removal is listed in the panel's override list only on the snapshot path with no `mcp` change of the field, as other snapshot writes are.
  - Skip the removal whenever any edit of the field is in flight: a stale in-flight edit would keep a cleared count on the tracker.
  - Note every removal that follows a snapshot: an `mcp` clear the DM asked for would also show as an override.
- Where: `planSync` and `clearOverrideNote` in `packages/owlbear/src/sync-plan.ts`.
- Status: active
