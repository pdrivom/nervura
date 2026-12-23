<p align="center"><img src="assets/brand/icon.svg" width="120" alt="Nervura: a leaf whose veins are a graph"></p>

<h1 align="center">Nervura</h1>

<p align="center">A local code graph for AI coding agents.<br>Accurate callers, compact answers, no telemetry.</p>

*Nervura* is the Portuguese word for the veins of a leaf. Every part connects to the rest, and you can trace how.

Nervura indexes a repository into a small SQLite graph of symbols, calls and files. Agents ask it who calls a function, what a change affects or how a flow works, instead of searching and reading file after file. It runs on your machine.

> **Status: early.** Nervura starts from the code of [CodeGraph](https://github.com/colbymchenry/codegraph) 1.6.7 by Colby Mchenry (MIT). Today it is that engine with its telemetry, installer, self-upgrade, update check and sign-up prompt removed. The improvements below are planned, not shipped. It will ship only as a plugin for Claude Code, Codex and Antigravity. Nothing is released yet.

## Why start from CodeGraph

We compared several code graph tools on public repositories. CodeGraph found every caller in our reference sets:

| Reference set | CodeGraph 1.6.7 | code-review-graph 2.4.0 |
|---|---|---|
| Nuxt app (elk), 303 calling files | 303 | 52 |
| Django, 200 calling files | 200 | 174 (stops at 100 results per query, and says so) |

It also halved an agent's tool calls against plain text search (6 against 13). It did **not** make the agent cheaper: 5% fewer tokens but 28% higher cost, over 12 short runs per setup. Closing that gap is the first goal here.

## Try it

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

The engine's internal names have not changed yet. The index lives in `.codegraph/`, settings start with `CODEGRAPH_`, and the MCP tool is `codegraph_explore`. The `codegraph` command also still works, so `npm link` will shadow an existing CodeGraph install. For every command, see [CodeGraph's documentation](https://github.com/colbymchenry/codegraph/tree/v1.6.7#readme).

## Where it is going

1. **Fewer tokens.** Shorter agent instructions, answers that lead with signatures and line references, and stable output that caches well.
2. **Honest freshness.** Never answer from a stale file without saying so.
3. **Cheap worktrees.** Reuse a sibling checkout's index instead of building it again.
4. **Lessons learned.** Short, reviewed notes tied to symbols, flagged when the code they describe changes.

Details and the rules we hold ourselves to are in [ROADMAP.md](ROADMAP.md).

## Privacy

Nervura has no telemetry code at all. Nothing about your code leaves your machine.

## Licence

[MIT](LICENSE). CodeGraph's copyright and licence are kept in full; see [NOTICE.md](NOTICE.md).
