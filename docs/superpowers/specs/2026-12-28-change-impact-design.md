# Change impact: design

Status: built, measured and mostly removed on 28 December 2026. Two pilots showed no saving over plain search, so parts 1 and 2
(the notes on reads and edits) were taken out. Part 3, the ranking of tests in `nervura impact` and `nervura affected`, stays.
The rest of this document describes what was built and measured. The code is in this branch's history, up to `f9c71d78`.

## Goal

An agent learns what a change affects before it edits, without asking, and hears about the callers it
missed afterwards. It must cost less than the searching it replaces. That is unproven until measured
against plain search, and the feature ships only if it wins.

Not goals: blocking or rewriting a tool call, model calls, a shared server, `nervura_explore`'s answers,
return type changes, and Antigravity (its hook can only replace a tool's output).

## 1. When code is read

After a file read, or a shell `cat`, `nl`, `sed`, `head` or `tail`:

    Nervura: `sync`: called from 4 places in 2 files. Tests: sync.test.ts.

- Only for a function on the lines shown that is called from **another file**. Otherwise silent.
- At most three functions, the most called first, then `+5 more are called from other files`. At most 400
  characters in all.
- Once per function in a session. After a compaction it may be said again, as notes are today.
- Test calls are not counted as places. Where the index is guessing, the count has a `~`. With no test
  found it says `Tests: none found`. If the file changed since it was indexed, the hook says nothing.

**Deciding cheaply.** Indexing writes a small list beside the index: the names of files that hold a
function called from another file. `bin/nervura` looks for those names in the tool call, as it already
does for notes, and starts the program only on a match. In this repository that is 416 of 1,711 files.

## 2. After an edit

A new hook on `Edit` and `Write` (Claude Code) and `apply_patch` (Codex):

    Nervura: `sync(root)` is now `sync(root, force)`. 2 of 4 calls do not fit it yet:
    src/a.ts:12 (run), src/b.ts:40 (start). Tests: sync.test.ts.

| The edit | What the agent hears |
|---|---|
| Removed or renamed a function | Calls that still use the old name |
| Added a required input, or removed one | Calls whose number of arguments no longer fits |
| Changed the type or order of inputs | The calls, marked "to check": the count cannot settle it |
| Added an optional input, or changed only the body | Nothing |

Up to five calls are listed and the rest counted. A call it cannot read, such as `sync(...args)`, is
"to check", never "wrong". Calls are read from disk at that moment, so one already updated is left out.

**How the old signature is known.** From the edit itself, not from the index, which the background process
may already have updated:

1. Claude Code sends the file's earlier text with the result (`originalFile`). This is in the installed
   version, 2.1.303, but not in the documentation I read, and it can be empty.
2. Without it, or in Codex, the edit is undone in memory: old text for new, or the patch in reverse.
3. If the undo is not certain, for example because the text occurs twice, the index is used only if it
   still holds the earlier version. Otherwise the hook is silent.

Both versions are parsed with the parser the index uses, and their functions compared. If the background
process has already dropped the callers of an old name, they are found among the index's unmatched calls.

**Edits made in several steps.** A small file per session remembers each changed function's name, its
inputs before the session's first change, and what was already said.

- While the file does not parse, the hook waits and compares with the remembered version later.
- Each change is reported once. Updating the callers one by one brings no more messages.
- Changing it back clears the entry. A further change of the same function is reported again.
- If calls still do not fit when the user sends the next message, one reminder lists them. This is what
  catches the caller the agent forgot.
- Moving a function in two edits can bring one early message. It is worded as a fact ("no longer in
  src/a.ts; 4 calls still use it"), and importers usually do need the change.

The file is `~/.nervura/edits/<session>.json`: names and inputs, no function bodies, private to the
account, checked for foreign owners and links like the other stores, deleted after seven days and by
`nervura uninstall`. `SECURITY.md` will describe it.

## 3. Which tests to run

One ranking, in `src/graph/`, used by both hooks, `impact` and `affected`:

1. fewest calls between the test and the changed code
2. then a test file named after the source file
3. then the most calls, then the path

Hooks name up to three. A trial on the index gave `numbered-rows`, `large-corpus-regressions` and
`refs-by-files-spread` for `getUnresolvedReferencesByFiles`, all calling it directly. A test that starts
the program instead of calling the function is not seen: `runGrepHook` finds none, though it has tests.

- `nervura impact`: direct callers, the five closest tests, and a count of the rest. `--all` prints
  today's full list.
- `nervura affected`: the five closest tests and `+946 more`. `--all` prints every one.
- `--json` and `affected --quiet` stay complete, because scripts read them. Tests come closest first.

## Speed

Measured here on a busy Mac (load about 10), 20 runs each. To be repeated before and after on a quiet one.

| | Median |
|---|---|
| Read hook today, no notes | 18 ms |
| Read hook today, with an empty notes folder | 23 ms |
| Program started, with nothing to say | 167 ms |
| Parsing the 279 KB `queries.ts` once | 219 ms |

Limits for this work: 30 ms for a read with nothing to add, 200 ms for one with a note, 300 ms for an
edit of an ordinary file. Past its time limit the hook says nothing. The list written while indexing must
not slow a sync noticeably; that is measured on a large project.

`CODEGRAPH_NO_GREP_HOOK=1` still turns everything off. `NERVURA_NO_IMPACT=1` turns off only this.

## Approaches considered

- **Warn on the read, check after the edit (chosen, approved).** Arrives in time and never blocks.
- **Warn just before the edit.** The text reaches the agent after the edit, so it is too late.
- **Remind when the agent stops.** In Claude Code that text makes the agent carry on working, which is
  close to blocking. In Codex it is not documented. The next user message is used instead.
- **Run the hook in the background.** No delay, but the note comes a turn late, possibly after the edit.
- **Old signature from the index or a hook before every edit.** The index may already be updated, and a
  second hook doubles the cost of each edit.

## Known limits

- Files changed by shell commands (`sed -i`, scripts) are not checked.
- Calls the index cannot see (reflection, other projects) are not counted.
- Where a language's parser gives no reliable list of inputs, only removals and renames are checked. The
  build will test each language and the documentation will say which is which.
- Codex's hook is built from its documentation and tested with sample input, not in a signed-in session.

## Proof

Tests first, for each row and rule above. Then the full suite, `npm run gate` alone, and hook times before
and after. Then a proposed benchmark, with its cost in dollars, for agents editing code with Nervura
against plain search. No paid run without a yes.

## Changes made while building

- Calls of a function the index no longer has are not kept in it as unmatched calls. They are looked for in the files
  recorded as callers before, in the files that import the edited one or a file that passes it on, and, in languages that
  need no import, in the same folder. Those not tied to the edited file by an import are "to check".
- A function counts as gone only when nothing in the file still gives its name to something: a constant, an export, a
  class that kept its methods under a new name. While a file does not parse, or cannot be checked, nothing is said.
- A call is "to check" when a comma in it may belong to a closure, a generator or a quoted text, or when it stands inside
  a text such as `${sync(1)}`.
- Calls are read for 1.5 seconds and in 200 files at most. What was not read is counted in the note.

## Hook time, measured 28 December 2026

Medians on one Mac (load about 7), this repository, a stand-in for the released program. All three targets were missed.

| Tool call | Before | Now | Target |
|---|---|---|---|
| Read with nothing to add | 26 ms | 50 ms | 30 ms |
| Read of code other files call | 25 ms | 359 ms | 200 ms |
| Edit of an ordinary file | no hook | 386 ms | 300 ms |
| Edit of a 279 KB file | no hook | 1,032 ms | none set |

Starting the program takes 213 ms of a read with this feature off. The feature adds about 70 ms, and the launcher 85 ms.
A read pays the full time again when the session was already told, since only the program knows that.

## Pilot benchmark, 28 December 2026

Twelve runs of Claude Sonnet 5.5, one at a time, $0.93 in all. Two tasks, each changing the inputs of one function and every
call to it: `make_hashable` in Django and `lookupCommand` in Redis. A script checked each result.

| Setup | Correct | Average cost, as billed | Average cost, caching evened out |
|---|---|---|---|
| Plain search | 4 of 4 | $0.066 | $0.063 |
| Nervura, change impact off | 4 of 4 | $0.086 | $0.083 |
| Nervura, change impact on | 4 of 4 | $0.082 | $0.071 |

- **No saving was shown.** With the notes on, a run cost 23% more than plain search as billed, and 14% more with caching evened out.
- **There was no mistake to prevent.** Every agent searched for the callers before its first edit, and the task told it to update them.
- `nervura_explore` was called in none of the eight runs that had it.
- Two runs a setup are too few to rank the setups. The gap between notes on and off is mostly one run in which a command was refused.
- "Evened out" prices the fixed start of a session as read from the cache, as `docs/benchmarks/side-by-side.md` does.

The notes are therefore unproven. The case still to test is a task that does not mention the callers.

## Second pilot, 28 December 2026

The case left open above: four requests that change a function and do not mention its callers. Three setups, three runs each,
36 runs of Claude Sonnet 5.5, two at a time, $1.55 in all. The tasks and checks were fixed before the first run.

| Setup | Correct | Average cost, as billed | Average cost, caching evened out |
|---|---|---|---|
| Plain search | 12 of 12 | $0.042 | $0.039 |
| Nervura, change impact off | 12 of 12 | $0.040 | $0.037 |
| Nervura, change impact on | 12 of 12 | $0.047 | $0.041 |

| Task (average as billed) | Plain | Off | On |
|---|---|---|---|
| Django `validate_file_name`: a default removed | $0.029 | $0.029 | $0.046 |
| Django `redirect_to_login`: two inputs made keyword-only | $0.039 | $0.044 | $0.051 |
| Redis `killRDBChild`: an input added | $0.057 | $0.045 | $0.044 |
| Redis `sendChildCowInfo`: an input removed | $0.044 | $0.041 | $0.049 |

- **No saving, and no mistake prevented.** All 36 agents searched for the callers before their first edit without being told
  to, also after a note had already counted them.
- With the notes on, a run cost 12% more than plain search as billed, and 5% more with caching evened out.
- The notes were shown in nine of the twelve runs that had them on. The other three were `redirect_to_login`.
- **A gap in the check after an edit:** it says nothing when an optional input becomes keyword-only, though calls that give
  it by position break. Four of seven did here. It is not fixed.
- Limits: one model, small well-named functions that are easy to grep, two projects, and agents told not to run tests. A
  weaker model, or callers that a text search does not find, was not tested.

By the rule in the goal, change impact on reads and edits was removed. The ranking of tests in `impact` and `affected` was not
part of either pilot.
