<p align="center"><img src="assets/brand/icon.svg" width="120" alt="Nervura: a leaf whose veins are a graph"></p>

<h1 align="center">Nervura</h1>

<p align="center">A local code graph for AI coding agents.<br>Accurate callers, compact answers, no telemetry.</p>

<p align="center">
  <a href="https://github.com/pdrivom/nervura/actions/workflows/ci.yml"><img src="https://github.com/pdrivom/nervura/actions/workflows/ci.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/pdrivom/nervura/actions/workflows/dependencies.yml"><img src="https://github.com/pdrivom/nervura/actions/workflows/dependencies.yml/badge.svg?branch=main" alt="Dependency scan"></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/security%20updates-automatic-2ea44f" alt="Security updates: automatic"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="License: MIT"></a>
</p>

*Nervura* is the Portuguese word for the veins of a leaf. Every part connects to the rest, and you can trace how.

Nervura indexes a repository into a small SQLite graph of symbols, calls and files. Agents ask it who calls a function, what a change affects or how a flow works, instead of searching and reading file after file. It runs on your machine.

> **Status: early.** Nervura starts from the code of [CodeGraph](https://github.com/colbymchenry/codegraph) 1.6.7 by Colby Mchenry (MIT). <!-- rebrand-keep --> There is no release yet, so the plugin cannot be installed until the first one.

## What it changes

- **Short answers.** An answer is built to about 5,000 characters. It shows the source you named without its comments, who calls it and where each of its calls leads; a long function comes as its calls, conditions and returns.
- **No stale answers after an edit.** A question asked right after an edit waits for that file to be indexed.
- **Cheap worktrees.** A new git worktree starts from a copy of another worktree's index. It then reads only the files that differ, instead of building everything again.
- **Help inside a search.** When an agent greps for a name or a few, a hook adds a short note saying which function each call stands in, so the agent does not open the files to find out. It stays silent when it has nothing to add. It never blocks or changes a tool call; the agent waits about half a second for it, longer on a busy computer, and 5 seconds at the very most. `CODEGRAPH_NO_GREP_HOOK=1` turns it off. In Codex you approve it once with `/hooks`. Antigravity has no way for a hook to add a note, so it has none there.
- **Notes for the next agent.** `nervura note add parseToken "ids arrive padded"` keeps a short note on a function, and `nervura note add --project "use pnpm, not npm"` one on the project. The next agent gets the first when it searches for, reads or asks about that function (including partial-pattern greps and callers), marked "check again" once the code has changed, and the second at session start or when a prompt matches an unshown project note. On `Stop`, Nervura also keeps short local redacted session conclusions in `~/.nervura/sessions` (no model call, no project files). Everything stays in your home folder, shared by the repository's worktrees (a submodule has its own) and by Claude Code and Codex. In Antigravity only the notes on functions arrive, with the answers of `nervura_explore`.
- **Nothing in the way.** No blocked tools, no telemetry, no background model calls.

## Measured

Every figure is for Claude Sonnet 5.5 in Claude Code on one Apple silicon Mac, with public repositories. We ran every tool ourselves. The code graph and the notes are measured apart, then together. [Method, every task, the spread and the limits](docs/benchmarks/side-by-side.md).

### Code graph: short tasks

Ten questions, four runs each. The table adds up the medians.

| | Cost | Tokens | Tool calls |
|---|---|---|---|
| Graphify 0.9.133 | $0.341 | 668,000 | 36 |
| **Nervura** | $0.347 | **564,000** | 35.5 |
| Plain text search | $0.444 | 661,000 | 51.5 |
| CodeGraph 1.6.7 <!-- rebrand-keep --> | $0.455 | 728,000 | **29** |
| Graphicle 0.1.27 | $0.495 | 777,000 | 54 |
| codebase-memory-mcp 0.13.0 | $0.540 | 821,000 | 49 |
| code-review-graph 2.4.0 | $0.542 | 807,000 | 60 |
| SpannerCG 0.1.19 | $0.605 | 875,000 | 36.5 |

Nervura and Graphify are level: the difference is smaller than the spread between runs. Nervura cost 22% less than plain search. Every tool found at least 99% of the expected functions.

### Code graph: long sessions

Twelve questions in one session, on Redis and on ripgrep, three sessions each. The cost adds up the two medians.

| | Cost | Tokens | Tool calls |
|---|---|---|---|
| **Graphify** | **$1.68** | **3.35 M** | **71** |
| Nervura | $1.98 | 3.55 M | 89 |
| Graphicle | $2.44 | 4.29 M | 121 |
| codebase-memory-mcp | $2.47 | 4.47 M | 111 |
| SpannerCG | $2.76 | 4.12 M | 98 |
| Plain text search | $2.83 | 4.45 M | 166 |
| code-review-graph | $2.86 | 4.49 M | 149 |
| CodeGraph <!-- rebrand-keep --> | $3.08 | 4.16 M | 86 |

Nervura cost 30% less than plain search, and Graphify less still. We ran the two again side by side, five sessions each: Graphify $1.62, Nervura $1.79. Gortex 0.64.14 was measured later, on its own: $3.09.

### Index size and first build

| Repository | Nervura | CodeGraph <!-- rebrand-keep --> | SpannerCG | code-review-graph | Graphicle |
|---|---|---|---|---|---|
| Elk | 5 MB, 1.1 s | 8 MB, 0.9 s | 7 MB, **0.6 s** | 12 MB, 0.9 s | 41 MB, 2.1 s |
| Svelte | **8 MB**, 1.7 s | 16 MB, 1.7 s | 15 MB, **1.0 s** | 29 MB, 1.7 s | 56 MB, 2.0 s |
| Excalidraw | 32 MB, 5.0 s | 74 MB, 4.9 s | 76 MB, **3.4 s** | 250 MB, 16.2 s | 268 MB, 13.5 s |
| Go standard library | **71 MB**, 6.7 s | 155 MB, **6.6 s** | 144 MB, 7.4 s | 340 MB, 12.0 s | 513 MB, 15.9 s |
| Django | **93 MB**, 11.0 s | 186 MB, 11.7 s | 167 MB, **7.3 s** | 641 MB, 29.1 s | 872 MB, 25.2 s |

Graphify's index was measured for size only: smaller than Nervura's on Elk (4.7 against 5.1 MB) and Excalidraw (17 against 32 MB), larger on Svelte and Go. Nervura's build was made faster after these times, which have not been measured again.

### Notes

500 lessons in store, twelve tasks with a known mistake, three runs each.

| | Mistakes avoided | Cost of a task |
|---|---|---|
| **Nervura** | **34 of 36** | **$0.0198** |
| **Project file** with every lesson | **34 of 36** | $0.0239 |
| Claude Code's own memory | 30 of 36 | $0.0206 |
| Nervura (earlier build) | 30 of 36 | $0.0215 |
| agentmemory | 22 of 36 | $0.0276 |
| ECX | 21 of 36 | $0.0226 |
| beads 1.4.2 | 17 of 36 | $0.0237 |
| claude-mem, without its background agent | 7 of 36 | $0.0256 |
| MemPalace | 6 of 36 | $0.0218 |
| ai-memory 3.8.2 | 6 of 36 | $0.0241 |
| basic-memory | 3 of 36 | $0.0220 |
| Gortex | 3 of 36 | $0.0566 |
| No notes | 3 of 36 | $0.0208 |

The updated Nervura build (re-run after adding prompt-matched project notes and partial-pattern grep lookup) ties the project file at 34 of 36 while costing 17% less ($0.0198 against $0.0239, 12,367 start tokens against 29,094); earlier it had 30 of 36 at $0.0215. `beads 1.4.2` and `ai-memory 3.8.2` ran afterwards on the same fixed tasks. In an earlier test with 40 notes, Nervura avoided 66 of 66 mistakes and a project file 63 of 66.

**When nobody asks the agent to save a lesson,** agentmemory avoided 8 of 10 mistakes ($0.0501). Nervura's local redacted `Stop` summaries avoided 6 of 10 ($0.0491, up from 0 of 10 and 1 short of our 7 of 10 rule, with no model calls and no project files). `beads`, `ai-memory` and the other five setups avoided none.

### Code graph and notes together

Ten changes to the Go standard library, eight of which need a lesson from earlier work. 250 lessons in store, three runs each.

| | Tasks that need a lesson, solved | Cost of a task |
|---|---|---|
| **Nervura with notes** | **20 of 24** | $0.0446 |
| **Graphify + project file** | 19 of 24 | **$0.0440** |
| Nervura with notes (earlier build) | 17 of 24 | $0.0465 |
| Graphify + Claude Code's own memory | 8 of 24 | $0.0549 |
| Nervura without notes | 0 of 24 | $0.0519 |
| Gortex | 0 of 24 | $0.1069 |

The updated Nervura build (re-run after adding caller notes and plain-function disambiguation) beats Graphify + project file on the official count (20 against 19 of 24) and ties at 24 of 24 with two strict graders corrected for every setup, at essentially the same cost ($0.0446 against $0.0440).

### Where Nervura loses

- **Graphify** is cheaper in long sessions and on questions about how a flow works, and its index is smaller on two of the four repositories where we measured it.
- **SpannerCG** builds its index faster on four of the five repositories.
- **CodeGraph** needs fewer tool calls on short tasks. <!-- rebrand-keep -->
- **agentmemory** avoids more mistakes when nobody asks to save (8 of 10 against 6 of 10).

Not tested: Serena, GitNexus, Understand-Anything (builds its graph with a multi-agent LLM pipeline) and Claude Context for code; mem0, Hindsight, cognee, supermemory and OpenViking for memory.

## Install

After the first release, in Claude Code:

```text
/plugin install nervura --marketplace pdrivom/nervura
```

In Codex:

```bash
codex plugin marketplace add pdrivom/nervura
codex plugin add nervura@nervura
```

In Antigravity, from a clone of this repository:

```bash
agy plugin install ./plugin
```

Installing the plugin also sets up its MCP server, so there is nothing to add to a config file. The first start downloads the program, about 60 MB.

Then build the graph for a project with the plugin's `setup` skill (`/nervura:setup` in Claude Code). After that it keeps itself current. The plugin runs on macOS and Linux.

## Uninstall

Run the plugin's `setup` skill (`/nervura:setup` in Claude Code) and ask it to uninstall Nervura from this computer. It runs `nervura uninstall`, which lists what it will delete, stops the background servers, and removes every index, every note, every saved session summary, the git hooks, the temporary sockets and the downloaded program. Nothing else in your projects changes.

Then remove the plugin itself, or the next session downloads Nervura again:

```bash
claude plugin uninstall nervura && claude plugin marketplace remove nervura
codex plugin remove nervura@nervura && codex plugin marketplace remove nervura
agy plugin uninstall nervura
```

If you built from source, run `nervura uninstall`, then `npm unlink -g nervura`.

## Build from source

You need Node.js 22.12 or newer, below 25.

```bash
git clone https://github.com/pdrivom/nervura
cd nervura
npm ci
npm run build
npm link
```

Then, inside a project:

```bash
nervura init
nervura callers someFunction
nervura serve --mcp
```

Everything Nervura stores is in `~/.nervura/`, one index for each checkout and one file of notes for each repository, so your projects stay as they are. The MCP tool is `nervura_explore`. Nervura can sit beside a CodeGraph install without touching it. <!-- rebrand-keep --> Settings still use `CODEGRAPH_` environment variables, as the engine does. For the commands, run `nervura --help`.

## Where it is going

Next is closing the gap with Graphify in long sessions, and improving unasked session summaries toward `agentmemory`. Details and the rules we hold ourselves to are in [ROADMAP.md](ROADMAP.md).

## Privacy

Nervura has no telemetry code at all, and nothing about your code leaves your machine. The plugin makes one download, its own release, and checks it against a pinned SHA-256.

## Licence

[MIT](LICENSE). CodeGraph's copyright and licence are kept in full; see [NOTICE.md](NOTICE.md). <!-- rebrand-keep -->
