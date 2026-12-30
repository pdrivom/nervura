<p align="center"><img src="src/mcp/icon.svg" width="120" alt="Nervura: a leaf whose veins are a graph"></p>

<h1 align="center">Nervura</h1>

<p align="center">A local code graph for AI coding agents.<br>Accurate callers, compact answers, no telemetry.</p>

<p align="center">
  <a href="https://github.com/pdrivom/nervura/actions/workflows/ci.yml"><img src="https://github.com/pdrivom/nervura/actions/workflows/ci.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/pdrivom/nervura/actions/workflows/dependencies.yml"><img src="https://github.com/pdrivom/nervura/actions/workflows/dependencies.yml/badge.svg?branch=main" alt="Dependency scan"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="License: MIT"></a>
</p>

*Nervura* is the Portuguese word for the veins of a leaf. Every part connects to the rest, and you can trace how.

Nervura indexes a repository into a small SQLite graph of symbols, calls and files. Agents ask it who calls a function, what a change affects or how a flow works, instead of searching and reading file after file. It runs on your machine.

> **Status: early.** Nervura starts from the code of [CodeGraph](https://github.com/colbymchenry/codegraph) 1.6.7 by Colby Mchenry (MIT). <!-- rebrand-keep --> The [latest release](https://github.com/pdrivom/nervura/releases/latest) includes the four platform runtimes. Access follows repository visibility.

## Quick start

Nervura runs locally in **Codex, Claude Code and Antigravity** on macOS and Linux (Apple silicon, ARM64 and x64). The plugin includes its MCP configuration. ChatGPT web and Claude.ai cannot run this local executable directly.

### Install from GitHub

Choose your client. The first launch verifies the runtime archive against the SHA-256 shipped with the plugin. For a private repository, first sign in with `gh auth login` using an account that can read the repository. The launcher tries GitHub CLI if the normal release download returns 404.

**Codex**

```sh
codex plugin marketplace add pdrivom/nervura
codex plugin add nervura@nervura
```

Open your project in a new session. Select Nervura’s setup action or choose the Nervura setup skill with `$` and ask it to index this project. Review optional hooks with `/hooks`.

**Claude Code**

```text
/plugin install nervura --marketplace pdrivom/nervura
```

Open your project in a new session and run `/nervura:setup`. The plugin and MCP server ship the same leaf artwork. Claude Code uses the [plugin icon for Anthropic’s directory](https://code.claude.com/docs/en/plugins/manifest-reference#directory-listing-fields). A local marketplace can show generic symbols for the plugin, skills or server. Check the installed version and enabled status with `claude plugin list`.

#### Antigravity

**Desktop app**

1. [Download the repository ZIP](https://github.com/pdrivom/nervura/archive/refs/heads/main.zip) and unzip it, or open your existing clone or offline package.
2. Copy the entire `plugin` folder into `~/.gemini/config/plugins/` and name the copy `nervura`. In Finder, press **Shift–Command–G** to open the path. Create any missing folders. You should now have `~/.gemini/config/plugins/nervura/plugin.json`.
3. Open **Plugins → Installed** in Antigravity and check that Nervura is enabled. Earlier 2.x versions call this **Customizations**. If the plugin is missing, restart the app.
4. Open your project in a new session, select Nervura’s `setup` skill and ask it to index the project. [Check the result](#check-the-installation) with a function you know.

For [one workspace only](https://antigravity.google/docs/plugins/), use `<project>/.agents/plugins/nervura/` instead of the global folder. Choose one location. The desktop app does not require the CLI.

**Command line**

With the [Antigravity CLI](https://antigravity.google/docs/plugins/?tab=cli) installed, run these commands in a terminal. If you already have a clone, start with the last two commands from its root.

```sh
git clone --depth 1 https://github.com/pdrivom/nervura.git
cd nervura
agy plugin install ./plugin
agy plugin list --json
```

Look for an enabled `nervura` entry with the `setup` and `history` skills and the `nervura` MCP server. Antigravity skips the Claude Code hooks in `hooks/hooks.json`. A warning about that file is expected.

Follow step 4 above to index your project. The CLI installs to the same global folder as the desktop instructions.

### Offline installation

Unpack the [offline marketplace](BUNDLING.md#private-installation) for your platform and keep the folder in place. From the directory containing `plugin/`, run the commands for your client.

```sh
# Codex
codex plugin marketplace add "$PWD"
codex plugin add nervura@nervura

# Claude Code
claude plugin marketplace add "$PWD"
claude plugin install nervura@nervura

# Antigravity CLI
agy plugin install ./plugin
agy plugin list --json
```

### Check the installation

Setup reports the indexed file count and any warnings. Ask “Use Nervura to show which functions call `parseToken`” with a function from your project. The agent should use `nervura_explore` and return file locations.

- **Missing plugin**. In Antigravity, check **Plugins → Installed** or `agy plugin list --json` for `nervura`. In Codex or Claude Code, check `codex plugin list` or `claude plugin list` for `nervura@nervura`, then open a new session.
- **No index**. Run setup in the repository root. In a multi-project session, give the agent the absolute project path.
- **Download or checksum error**. For a private release, check `gh auth status` in the same environment as the client. From a checkout run `./plugin/bin/nervura --version`. Use the complete package for your OS and processor. Never bypass a checksum failure.

## What it changes

- **Short answers.** Multi-symbol and question outlines are built to about 3,000 characters (`CODEGRAPH_EXPLORE_MAX_CHARS` overrides the cap). Each answer shows the source you named without its comments, who calls it, and compact `→ name file:line` callee summaries prioritizing domain calls over shared utilities; a long function comes as its calls, conditions and returns.
- **A map for broad questions.** "Project architecture overview" or "where do I start" gets the main folders, what each does, how they connect and where to start, in about 3,000 characters. Descriptions are quoted from the project's own comments and READMEs, with the file named; a folder without one says so. It is sent only when asked for, in English. Nervura tells the agent to ask for it. [See the map token counts](docs/benchmarks/code-map.md), including a case where reading the repository directly was shorter.
- **Post-compaction continuity.** After a compaction (`SessionStart` with `source: "compact"`), the session hook lists the functions already opened earlier in that session with their current line ranges from the index (up to 1,500 characters, nothing stored).
- **After an edit.** Nervura checks for file changes. A slow sync can still leave a reply stale. See the [edit benchmark](docs/benchmarks/side-by-side.md#immediately-after-edits).
- **Cheap worktrees.** A new git worktree starts from a copy of another worktree's index. It then reads only the files that differ, instead of building everything again.
- **[Disk cleanup](docs/cleanup.md).** Run `nervura cleanup --base main --sizes` to review merged worktrees, ignored files and large directories. Use `nervura cleanup --prune-indexes` to clear orphaned indexes across projects. Worktree removal stays in Git. The session hook reminds agents to review disk space, worktrees and open or draft PRs when space is low or worktrees accumulate.
- **Help inside a search.** When an agent greps for a name or a few, a hook adds a short note saying which function each call stands in, so the agent does not open the files to find out. It stays silent when it has nothing to add. It never blocks or changes a tool call; the agent waits about half a second for it, longer on a busy computer, and 5 seconds at the very most. `CODEGRAPH_NO_GREP_HOOK=1` turns it off. In Codex you approve it once with `/hooks`. Antigravity has no way for a hook to add a note, so it has none there.
- **Notes for the next agent.** `nervura note add parseToken "ids arrive padded"` keeps a short note on a function, `nervura note add --project "use pnpm, not npm"` one on the project, and `nervura note add --replace <id>` atomically replaces an existing note with a fresh id (adding another note on the same symbol prints a hint with existing ids). The next agent gets the first when it searches for, reads or asks about that function (including partial-pattern greps and callers), marked "check again" once the code has changed, and the second at session start or when a prompt matches an unshown project note. On `Stop` in Claude Code and Codex, Nervura also keeps short local redacted session conclusions in `~/.nervura/sessions` (no model call, no project files). These files live in your home folder, shared by the repository's worktrees (a submodule has its own) and by Claude Code and Codex. In Antigravity only the notes on functions arrive, with the answers of `nervura_explore`.
- **Nothing in the way.** No blocked tools, no telemetry, no background model calls.

## Search earlier work

Use the **Nervura History** skill in Codex or `/nervura:history` in Claude Code. Run setup once to enable capture. Review the Stop hook in Codex with `/hooks`. Search includes the last 20 saved session summaries for the repository. To include older conversations, run these commands from the project with the CLI or the plugin’s `bin/nervura`.

```sh
nervura history index
nervura history search "invoice upload"
nervura history how test --agent codex
nervura history fix "missing locale"
nervura history trail src/upload.ts
nervura history origin abc1234
nervura history handoff --limit 3
```

`index` refreshes a local snapshot from Claude Code projects, Codex sessions and archives (including Zstandard rollouts), and Grok sessions. With `history auto on`, Claude Code and Codex Stop hooks update their current transcripts automatically. A turn that could not be imported, because history was busy or the hook was stopped, comes with the next finished turn or session start of either agent. Run `history index` again to rescan all sources or remove stale entries. The first refresh upgrades older snapshots. Later refreshes reuse unchanged sources and reread changed files, updating the records that changed. The report counts updated, reused and skipped files, skipped lines and clipped records.

`search` and `recall` match all words as literal substrings. SQLite FTS5 ranks matching terms when available. Partial symbols and punctuation still work. If no single record matches, Nervura tries adjacent dialogue turns from the same source and session. A result can include the surrounding conversation, so check whether a later message corrected the answer. These excerpts are limited to 600 characters each. Use `--role` to restrict results to one role and omit surrounding dialogue.

`last` lists the newest record per session, `files` lists file references from tools and `stats` counts records by agent. `tests` finds likely test and build commands. `friction` finds identical diagnostics across sessions. A command following an error may have failed. `origin` shows commit IDs from tool results and the closest earlier user turn. Check the actual diff before inferring intent.

For other agents, place user-owned JSONL exports in `~/.local/share/nervura/transcripts/` and rerun `history index`. Each line needs a lowercase agent name distinct from the native readers, an absolute working directory, a session ID, a type and text content. Accepted types are `user`, `assistant`, `command`, `file`, `error` and `commit` (hex ID). Include a timestamp for chronological search.

```json
{"agent":"editor","cwd":"/path/to/project","sessionId":"a1","timestamp":"2026-01-01T10:00:00Z","type":"user","content":"Which parser failed?"}
```

Use `nervura history show ID --agent codex --from 12 --to 20` with an ID and inclusive transcript line range from search. Omit the range to read from the beginning. Add `--source` to see home-relative paths. Numbers after # identify transcript lines, with zero for saved summaries. Filter with `--role`, `--session` or `--since YYYY-MM-DD`. Page with `--limit` and `--offset`. Use `--json` for scripts.

`nervura history clear --yes` removes the current repository’s snapshot. Original transcripts and recent summaries stay in place. Review [privacy and retention](SECURITY.md) before importing.

### Follow a decision through the graph

From an indexed project, run `nervura history graph persistInvoice` to see the definition, direct callers and callees, current notes and matching history. Use `--file src/billing.ts` when names collide. Graph edges come from the index. History matches use the file path or a symbol name and can refer to unrelated work. The result flags when more than 12 callers or callees exist.

```sh
nervura decision propose persistInvoice "Commit retries with the invoice" --evidence "editor 123456789abc#3"
nervura decision set ID accepted --evidence "Approved in review"
nervura decision set ID implemented --evidence "Commit abc1234"
nervura decision list
```

Replace `ID` with the returned ID. Each change records the time and your evidence. A proposal can be accepted or rejected. An accepted decision can be implemented, rejected or superseded. To retire an accepted or implemented decision in favor of another on the same symbol, use `nervura decision set ID superseded --by NEW_ID --evidence "reason"` after accepting the replacement. Rejected and superseded entries are final and stay in the decision list. Only accepted and implemented decisions appear as active notes. The stale flag reports whether the code still matches the proposal's source, independently of the recorded state. Without a graph this flag is unknown. Use `nervura note remove ID` to delete a decision and its events.

### Get a short session sketch

Run `nervura history last`, then `nervura history sketch ID --agent codex`. The sketch selects the opening and latest requests, last reply, recent commands and files, latest diagnostic, commit and saved summary when available. Excerpts are limited to 400 characters and cite their lines. Read the exchange with `history show` before relying on it.

### Control automatic recall

With prompt hooks enabled in Claude Code or Codex, naming a symbol can surface active decisions on that symbol or its direct callers and callees. Imported dialogue is **off by default**. After `nervura history index`, use `nervura history auto on` to allow a matching excerpt and up to two following messages in prompt context for this repository and its linked worktrees. This requires FTS5. When enabled, each Claude Code or Codex Stop hook refreshes the current transcript in the index. The next prompt can recall it across agents. Run `history index` for a full rescan after deleting transcripts, importing other agents or missing a hook. Inspect with `history auto status` and disable with `history auto off`. Clearing the snapshot also resets consent.

Recall does not run models, scan transcripts for import or run earlier commands. Excerpts may reach the host model provider. Set `NERVURA_NO_RECALL=1` before launch to suppress automatic session summaries, prompt decision matches and imported dialogue. Ordinary notes and code lookup still work. Set `CODEGRAPH_NO_GREP_HOOK=1` to disable all hooks.

## Measured

### How much context does a caller lookup save?

On 32 caller questions in Gin, Django and Redis, Nervura returned **432 of 432 expected caller names** in 9,410 tokens. Graphify returned 427 in 12,053 tokens. A stricter [file and caller check](docs/benchmarks/side-by-side.md#do-names-appear-beside-the-right-file) found 457 of 457 expected pairs for Nervura and 441 for Graphify. Both tools also returned names outside the reference set.

For a closer comparison, keep only questions where **both** tools returned every expected name. Each row covers a different subset.

| Compared with | Shared complete answers | Nervura tokens | Other tokens | Fewer tokens |
| --- | ---: | ---: | ---: | ---: |
| git grep -p | 20 | 5,016 | 16,957 | 70.4% |
| Graphify | 30 | 8,523 | 11,695 | 27.1% |
| SpannerCG, local | 12 | 2,664 | 60,663 | 95.6% |

These are **tool reply tokens** measured locally. We checked names in the results. We did not grade agent answers or measure whole-session savings. On eight short questions both tools covered, Nervura used 6.1% more tokens than git grep. Graphify returned less text on the 12 sequence turns both covered.

### Does it remember the right lesson?

Nervura found **12 of 12 policy IDs** among 500 notes with both exact and reworded prompts. The exact prompts averaged 449 tokens including session startup, **94.0% fewer** than reading all 7,425 tokens. Searching for the exact two-word key took 15 tokens. The [reworded prompts](docs/benchmarks/side-by-side.md#how-the-same-500-notes-compare) averaged 482.5 tokens and covered three substitutions.

On a [separate 500-note test](docs/benchmarks/paraphrases.csv), the intended note appeared in the **top five for 20 of 20 paraphrases** and **ranked first for 17**. All ten controls stayed silent. The matcher uses a 6.4 MB local English vector table and requires two cues for semantic recall. In a separate code test, Nervura returned all eight relevant function notes and flagged all three changed functions for review.

### How fast is it, and how much space does it use?

The [local Apple silicon bundle](docs/benchmarks/side-by-side.md#runtime-size) measured 61.7 MB compressed and 269.3 MB unpacked. Each checkout adds its own index.

Nervura had a **lower median indexing time than SpannerCG on four of five projects** in [three local comparisons per project](docs/benchmarks/cold-runs.csv). Median time was 39.7% lower on Go, 18.7% on Svelte and 9.1% on Excalidraw. Django’s 37 ms lead was within the observed variation. SpannerCG won every Elk pair, with a median of 1.106 seconds against Nervura’s 1.326. Nervura’s indexes were **42–57% smaller**. Peak process memory was lower on four projects and 8.9% higher on Go. All five [graph fingerprints](docs/benchmarks/graph-parity.csv) and all 67 retrieval replies matched the baseline. See [the indexing measurements](docs/benchmarks/side-by-side.md#indexing-and-memory).

After caller renames in Express, Nervura returned the new caller on the first request in all 15 cases. SpannerCG needed retries in all 15. Both returned current answers within eight seconds. Under heavy machine load, [13 Nervura and 14 SpannerCG answers](docs/benchmarks/side-by-side.md#time-to-the-first-current-answer) were current within eight seconds.

[See all local comparisons](docs/benchmarks/side-by-side.md), including the [questions and misses](docs/benchmarks/retrieval.csv), [build measurements](docs/benchmarks/indexing.csv), [memory lookups](docs/benchmarks/memory.csv), [project maps](docs/benchmarks/code-map.md) and limits of each test.

## Uninstall

Run the plugin's `setup` skill (`/nervura:setup` in Claude Code) and ask it to uninstall Nervura from this computer. It runs `nervura uninstall`, which lists what it will delete, stops the background servers, and removes every index, every note, every saved session summary and history snapshot, the git hooks, the temporary sockets and the downloaded program. Nothing else in your projects changes.

Then remove the plugin itself, or the next session installs the runtime again:

```bash
claude plugin uninstall nervura && claude plugin marketplace remove nervura
codex plugin remove nervura@nervura && codex plugin marketplace remove nervura
agy plugin uninstall nervura
```

If you built from source, run `nervura uninstall`, then `npm unlink -g nervura`.

## Build from source

You need Node.js 22.15 or newer, below 25.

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

We want fewer missed callers, faster first builds, lower peak memory and useful recall even when the prompt uses different words from the note. [The roadmap](ROADMAP.md) explains how we’ll test those goals.

## Privacy

Nervura indexes locally and sends no telemetry. Tool results can include source code, paths and notes. Hooks also add context to the conversation. Your agent may send that content to its model provider under your account settings.

The Claude Code and Codex Stop hooks each save a redacted excerpt of the first prompt and final reply under `~/.nervura/sessions` (up to 20 per repository). Redaction can miss sensitive text. Set `NERVURA_NO_CAPTURE=1` to skip new Stop summaries and transcript refreshes. Set `CODEGRAPH_NO_GREP_HOOK=1` before starting the client to disable all Nervura hooks. See [security and storage](SECURITY.md) and [uninstall](#uninstall).

Offline packages include the runtime. Otherwise the launcher requests its platform archive from GitHub. Both paths verify the pinned SHA-256 before extraction.

## Licence

[MIT](LICENSE). CodeGraph's copyright and licence are kept in full; see [NOTICE.md](NOTICE.md) and [third-party notices](THIRD_PARTY_NOTICES.txt). <!-- rebrand-keep -->
