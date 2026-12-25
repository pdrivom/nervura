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
- **Cheap worktrees.** A new git worktree starts from a copy of another worktree's index. On Django that took about 5 seconds and 40 MB, against about 21 seconds and 186 MB for a full build.
- **Help inside a search.** When an agent greps for a name or a few, a hook adds a short note saying which function each call stands in, so the agent does not open the files to find out. It stays silent when it has nothing to add. It never blocks or changes a tool call; the agent waits about half a second for it, longer on a busy computer, and 5 seconds at the very most. `CODEGRAPH_NO_GREP_HOOK=1` turns it off. In Codex you approve it once with `/hooks`. Antigravity has no way for a hook to add a note, so it has none there.
- **Notes for the next agent.** `nervura note add parseToken "ids arrive padded"` keeps a short note on a function, and `nervura note add --project "use pnpm, not npm"` one on the project. The next agent gets the first when it searches for, reads or asks about that function, marked "check again" once the code has changed, and the second when its session starts. Notes stay in your home folder, shared by the repository's worktrees (a submodule has its own) and by Claude Code and Codex. In Antigravity only the notes on functions arrive, with the answers of `nervura_explore`.
- **Nothing in the way.** No blocked tools, no telemetry, no background model calls.

## Measured

Four questions about public repositories, six runs each with Claude Sonnet 5.5. Every setup answered all of them correctly. The table adds up the four medians.

| | Tokens | Cost | Tool calls |
|---|---|---|---|
| **Nervura** | **113,685** | **$0.103** | 8 |
| CodeGraph 1.6.7 <!-- rebrand-keep --> | 129,249 | $0.138 | **6** |
| Plain text search | 137,016 | $0.120 | 12 |
| code-review-graph 2.4.0 | 159,686 | $0.118 | 12 |
| Graphicle 0.1.27 | 166,067 | $0.113 | 10 |

It does not win everywhere. Most of the gain comes from one question about a flow through React. On simple lookups agents used text search and Nervura only added a little overhead, and on a Django call path it cost more than plain search. 

**In long sessions plain search is still cheaper.** Over 12 questions about Django in one session, five sessions each, Nervura cost $0.543 and plain search $0.508 by median. It needed slightly fewer tool calls, but its answers are longer and stay in the conversation. [Method, every task and the limits](docs/benchmarks/side-by-side.md).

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

Run the plugin's `setup` skill (`/nervura:setup` in Claude Code) and ask it to uninstall Nervura from this computer. It runs `nervura uninstall`, which lists what it will delete, stops the background servers, and removes every index, every note, the git hooks, the temporary sockets and the downloaded program. Nothing else in your projects changes.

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

Next is measuring the notes: they ship only if they beat the same text in a file every session loads. Details and the rules we hold ourselves to are in [ROADMAP.md](ROADMAP.md).

## Privacy

Nervura has no telemetry code at all, and nothing about your code leaves your machine. The plugin makes one download, its own release, and checks it against a pinned SHA-256.

## Licence

[MIT](LICENSE). CodeGraph's copyright and licence are kept in full; see [NOTICE.md](NOTICE.md). <!-- rebrand-keep -->
