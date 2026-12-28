# Change impact implementation plan

**Goal:** an agent hears what a change affects when it reads the code, and which calls no longer fit after its edit.

**Architecture:** the existing `grep-hook` process gets two answers, one for a read and one for an edit, built on the
read-only index. The launcher decides from a small list beside the index whether to start the program. One test ranking
serves the hooks, `impact` and `affected`.

**Spec:** [the design](../specs/2026-12-28-change-impact-design.md), approved 2026-12-28.

## Constraints

- Only add text. Any failure ends in silence. Never a line of a file, a type or a default value: names, paths, line numbers.
- 400 characters after a read, 1,000 after an edit. 800 ms for a read, 3 s for an edit.
- No new dependency. Nothing stored in a project. `src/index.ts` stays light to load (`lazy-engine.test.ts`).
- `nervura_explore`'s answers and `src/mcp/tools.ts` are not touched.

## Review focus

1. An edit that leaves a syntax error: wait, compare later with the first version.
2. A call that never fitted, spread arguments, a regular expression in the arguments: "to check", never "does not fit".
3. Two definitions of one name: never credit one's calls to the other as certain.
4. Two edits of one file at once: the record is locked and written whole.
5. A session id, path or patch that is not what the host documents: silence, and no file outside `~/.nervura/edits`.

## Tasks

1. **Closest tests.** `src/graph/closest-tests.ts`: `closestTests(cg, nodes, isTest, wanted): { files: string[]; more: number; open: boolean }`
   (by calls) and `rankAffectedTests(...)` (by files). Test `closest-tests.test.ts`: distance, then a name match, then calls, then path.
2. **`impact` and `affected`.** Short text with `--all` for the old one; `--json` and `--quiet` complete, closest first.
   Test `cli-impact-tests.test.ts`.
3. **The list and the gate.** `src/called-files.ts`: `writeCalledFiles` after a full index, `addCalledFiles` after a sync, both from
   `src/index.ts`. `plugin/bin/nervura` reads it for `read`, the shell readers and `edit`. Tests: `called-files.test.ts`, `plugin.test.ts`.
4. **The note on a read.** `src/mcp/impact-hook.ts`: `impactOfRead(cg, root, input, read)`. Test `impact-hook.test.ts`, through the built CLI.
5. **Inputs and calls.** `src/graph/inputs.ts`: `inputsOf(text, node)`, `compareInputs(before, after)`, `callsIn(text, name, from, to)`,
   `fits(call, inputs)`. Pure functions; test `inputs.test.ts` holds a row for every language claimed.
6. **The text before an edit.** `src/mcp/edit-before.ts`: `editsIn(input): { file, before: string | null }[]` for Edit, Write and
   `apply_patch`. Test `edit-before.test.ts`.
7. **The check after an edit and the reminder.** `src/edit-record.ts` (the store) and `impactOfEdit`, `impactReminder` in the hook.
   Hook files, `plugin.test.ts`, and every row of the design's table in `impact-hook.test.ts`.
8. **Words.** `SECURITY.md`, `README.md`, `AGENTS.md`, `ROADMAP.md`, `CHANGELOG.md`, the plugin's own text.
9. **Proof.** Full suite, `npm run gate` alone, hook and sync times before and after, a fresh review of the whole branch.
