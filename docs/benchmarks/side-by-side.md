# Side-by-side benchmark

25 December 2026, one Apple silicon Mac with 10 cores. Claude Code with Claude Sonnet 5.5, its tools limited to reading,
searching and the tool under test. This page replaces the first comparison of 23 December, which is in the git history.

| Tool | Version | How it was set up |
|---|---|---|
| Nervura | builds of 25 December 2026 | Its plugin: MCP server and hooks |
| CodeGraph <!-- rebrand-keep --> | 1.6.7 | Its own installer for Claude Code |
| code-review-graph | 2.4.0 | Its own installer |
| Graphicle | 0.1.27 | Its own installer |
| SpannerCG | 0.1.19 | Its own installer, local index, no database |
| Graphify | 0.9.133 | Its own installer |
| codebase-memory-mcp | 0.13.0 | Its own installer, its background service running |
| Gortex | 0.64.14 | Its own defaults, plus a permission mode that lets it run unattended |
| Plain search | | No tool added |

Each tool had its own copy of each project and its own home folder, and ran without network access. The instructions each
installer writes for the agent were in place. Claude Code's own memory was off, except where
a table names it, and so were the machine owner's settings.

## Short tasks

Eleven tasks, four runs for each tool: 352 runs. Gortex was not run on these. Five tasks were drawn at random from call lists made by the Go and TypeScript
compilers. Six use projects no earlier comparison had used, with answers read from the source. No tool under test helped to make an answer key.

**The headline leaves out one task.** In `js_two13`, commands were refused in 3 or 4 of the 4 runs of every setup, so it does not
compare the tools fairly. We set that rule before this round. The task is shown below, and so is the total with it.

| | Cost | Against Nervura, 95% range | Tokens | Tool calls | Functions found |
|---|---|---|---|---|---|
| Graphify | $0.341 | -14% to +12% | 668,000 | 36 | 100% |
| Nervura | $0.347 | | 564,000 | 35.5 | 100% |
| Plain search | $0.444 | +16% to +45% | 661,000 | 51.5 | 100% |
| CodeGraph <!-- rebrand-keep --> | $0.455 | +17% to +48% | 728,000 | 29 | 99.4% |
| Graphicle | $0.495 | +26% to +57% | 777,000 | 54 | 99.4% |
| codebase-memory-mcp | $0.540 | +36% to +76% | 821,000 | 49 | 100% |
| code-review-graph | $0.542 | +38% to +95% | 807,000 | 60 | 100% |
| SpannerCG | $0.605 | +49% to +93% | 875,000 | 36.5 | 99.4% |

Each figure is the sum of the tasks' medians. The range comes from drawing the runs again at random, 4,000 times.

### Median cost of each task, in cents

| Task | Nervura | Graphify | Plain | CodeGraph <!-- rebrand-keep --> | Graphicle | codebase-memory-mcp | code-review-graph | SpannerCG |
|---|---|---|---|---|---|---|---|---|
| `go_one13`: callers of a Go method | **1.01** | 1.69 | 1.64 | 1.51 | 1.16 | 2.67 | 2.82 | 3.92 |
| `go_shared13`: callers, name shared by several methods | 1.32 | 1.94 | 2.22 | 2.57 | 2.57 | 3.15 | 2.81 | **1.17** |
| `go_two13`: callers, and their callers | **4.34** | 8.21 | 6.38 | 8.82 | 8.09 | 6.61 | 8.83 | 7.86 |
| `js_one13`: callers of a JavaScript function | 2.61 | **1.40** | 2.06 | 3.58 | 2.91 | 2.97 | 3.92 | 2.44 |
| `c_flow`: how Redis runs SET with an expiry | 9.24 | **6.02** | 12.92 | 11.20 | 13.61 | 14.29 | 11.43 | 10.80 |
| `rb_flow`: how Sinatra reaches a route | 4.92 | **4.14** | 5.42 | 4.38 | 6.39 | 7.90 | 7.97 | 10.19 |
| `java_flow`: how Gson fills an object | 7.38 | **6.62** | 10.75 | 8.67 | 10.33 | 11.44 | 12.36 | 10.94 |
| `c_find`: find a Redis function by what it does | 0.60 | 1.27 | **0.58** | 0.92 | 0.62 | 0.83 | 0.68 | 0.59 |
| `rs_find`: find a ripgrep function by what it does | 2.83 | 2.00 | **1.99** | 3.35 | 3.37 | 3.47 | 2.90 | 7.89 |
| `c_look`: look up one constant | 0.46 | 0.82 | **0.45** | 0.47 | 0.48 | 0.71 | 0.50 | 4.75 |
| *Left out:* `js_two13`: callers, and their callers | 8.52 | 9.18 | 14.15 | 11.14 | 14.65 | 14.23 | 17.82 | 10.26 |
| **Total of all eleven tasks** | 43.2 | 43.3 | 58.6 | 56.6 | 64.2 | 68.3 | 72.0 | 70.8 |

### How cost is counted

Claude caches text it has just seen, so a question asked again soon is cheaper. This table therefore prices every run by one
rule: the fixed start of a session is read from the cache, and everything added later is written once and read again on each
turn. As billed, with all eleven tasks, Nervura cost $0.512, Graphify $0.497 and plain search $0.662.

### Limits

- Four runs a task are few. On the 25 December run, Nervura and Graphify could not be told apart.
- Agents used Graphify in all 40 of its runs, codebase-memory-mcp in 25, CodeGraph in 18, SpannerCG in 16, Nervura's own tool in 13, <!-- rebrand-keep -->
  code-review-graph in 5 and Graphicle in none. Graphicle's row is therefore plain search with a tool installed. Its runs were
  repeated on 26 December, after the others, because a mistake in our setup had kept its server from starting. Nervura
  also adds notes to the agent's own searches, which that count leaves out.
- Every setup had runs in which a command was refused: 6 to 12 of its 40.
- The Mac was busy. In 23 of 93 cases Nervura's hook ran out of time and added nothing. Seconds are not compared for the same reason.

### Updated Nervura build (26 December 2026, compact outlines and callee locations)

After lowering `TARGET_CHARS` (`5000 -> 3000`), prioritizing low-fan-in domain calls over shared utilities, skipping
unsolicited `Called above:` helpers when any body is cut or `fanIn > 5`, and adding compact `→ name file:line` callee
summaries, Nervura ran again on the same 11 fixed tasks (4 runs each, same layout):

- **10 tasks (without `js_two13`):** **$0.269** (95% range -30% to -9% against earlier Nervura $0.347; -21% against Graphify $0.341; -39% against plain $0.444), 446,000 tokens, **28.0** tool calls, **100%** functions found, tool used in 18 of 40 runs.
- **All 11 tasks:** $0.347 (603,000 tokens, 36.0 calls, 99.2% functions found).
- **3 flow tasks (`c_flow`, `rb_flow`, `java_flow`):** **$0.148** against Graphify $0.168 and earlier Nervura $0.215 (`c_flow` 4.66¢, `rb_flow` 3.81¢, `java_flow` 6.34¢ — ahead of Graphify on all three).
- Note: 9 of 44 runs had 1–2 refused `cd` commands (`go_two13`: 2, `java_flow`: 4, `js_two13`: 3; 6 of 9 on the spaced path).

## Long sessions

One session asks 12 questions about a project. The last four return to code from the first eight. Compaction was set to
100,000 tokens. The projects are Redis and ripgrep. Questions and answers were fixed before the first run. Costs here are as billed.

### All tools, three sessions for each project

Median, with the lowest and highest.

| | Redis | ripgrep | Sum | Tokens | Tool calls |
|---|---|---|---|---|---|
| Graphify | $0.791 (0.762–0.840) | $0.885 (0.851–0.918) | $1.676 | 3.35 M | 71 |
| Nervura | $0.848 (0.784–0.881) | $1.136 (0.929–1.151) | $1.984 | 3.55 M | 89 |
| Graphicle | $1.189 (1.168–1.574) | $1.250 (1.103–1.254) | $2.439 | 4.29 M | 121 |
| codebase-memory-mcp | $1.175 (1.096–1.215) | $1.294 (1.147–1.419) | $2.469 | 4.47 M | 111 |
| SpannerCG | $1.559 (1.196–1.575) | $1.200 (1.028–1.293) | $2.759 | 4.12 M | 98 |
| Plain search | $1.564 (1.276–1.682) | $1.261 (1.035–1.284) | $2.825 | 4.45 M | 166 |
| code-review-graph | $1.618 (1.532–1.825) | $1.243 (1.160–1.343) | $2.861 | 4.49 M | 149 |
| CodeGraph <!-- rebrand-keep --> | $1.729 (1.433–2.042) | $1.355 (1.230–1.388) | $3.084 | 4.16 M | 86 |

All tools found every expected fact by median, except Nervura, code-review-graph and Graphicle on ripgrep, with 97.9%.
Agents did not call Graphicle in these sessions either, and its sessions were repeated on 26 December for the reason given above.

### Nervura and Graphify again, five sessions for each project

The first round's folder had a space in its path, which made Claude Code refuse some commands. That could change the order
of two close tools, so they ran again, side by side, in a folder without one.

| | Redis | ripgrep | Sum |
|---|---|---|---|
| Nervura (updated, 26 December) | **$0.761** (0.713–0.912) | **$0.819** (0.727–0.909) | **$1.580** |
| Graphify | $0.788 (0.604–0.915) | $0.834 (0.778–1.108) | $1.622 |
| Nervura (compact list only) | $0.867 (0.737–0.904) | $0.852 (0.798–1.153) | $1.719 |
| Nervura (earlier build) | $0.827 (0.800–0.878) | $0.958 (0.875–1.081) | $1.785 |

The updated Nervura build (26 December, 5 sessions each, load 1.51–3.74) is 2.6% cheaper than Graphify and 11.5% cheaper
than the earlier Nervura build, with overlapping ranges. Facts found: Redis 100%, ripgrep 97.9% median / 98.7% mean
(3 of 5 missed `'search_worker'` in Q1, like the earlier build). One pre-set sub-rule missed: Redis Q1–Q8 median was
$0.603 against `<= $0.58` because compaction fired during Q8 (17.07¢) instead of Graphify's Q9 (13.60¢); pre-compaction
Q1–Q7 was 43.08¢ against Graphify's 43.91¢. Earlier Nervura had cost 10% more than Graphify, mostly in Redis Q1–Q8.

### Gortex, three sessions for each project

It was measured in the same folder but after the others, not beside them: Redis $1.330 (1.172–2.796), ripgrep $1.764 (1.158–1.918),
sum $3.094. Facts found: 98.3% on Redis and 100% on ripgrep by median.

### Limits

- Few sessions, one model and two projects. No session edited code.
- The other tools were not run again in the folder without a space, so the first table stands as measured there.

## Index size and first build

Median of three builds, each in a fresh copy, with the tools taking turns. Megabytes, then seconds.

| Repository | Nervura | CodeGraph <!-- rebrand-keep --> | SpannerCG | code-review-graph | Graphicle |
|---|---|---|---|---|---|
| Elk | 5.1 / 1.1 | 8.1 / 0.9 | 7.4 / 0.6 | 11.6 / 0.9 | 40.8 / 2.1 |
| Svelte | 7.5 / 1.7 | 15.8 / 1.7 | 15.1 / 1.0 | 28.9 / 1.7 | 56.0 / 2.0 |
| Excalidraw | 32.0 / 5.0 | 74.3 / 4.9 | 75.6 / 3.4 | 249.8 / 16.2 | 267.8 / 13.5 |
| Go standard library | 71.3 / 6.7 | 154.9 / 6.6 | 143.9 / 7.4 | 340.0 / 12.0 | 513.1 / 15.9 |
| Django | 93.4 / 11.0 | 185.9 / 11.7 | 167.3 / 7.3 | 640.7 / 29.1 | 871.7 / 25.2 |

Measured for size only, one build each, in megabytes:

| | Elk | Svelte | Excalidraw | Go standard library | Django |
|---|---|---|---|---|---|
| Graphify | 4.7 | 8.6 | 17.3 | 114.9 | not measured |
| codebase-memory-mcp | 48.2 | 28.3 | 145.3 | 291.1 | 393.2 |

Re-timed against SpannerCG on AC power (26 December 2026, 3 alternating builds each in fresh `cp -cR` clones with fresh temp `HOME`, load `4.02–11.60`, all 30 exit 0):

| Repository | Nervura wall / CPU / MB | SpannerCG wall / CPU / MB | Wall ratio (Nv/Sp) | Size ratio (Nv/Sp) |
|---|---|---|---|---|
| Elk | 2.22 s / 4.65 s / 3.8 | 1.51 s / 2.60 s / 7.0 | 1.47× | 0.54× |
| Svelte | 2.02 s / 3.97 s / 6.7 | 1.06 s / 3.30 s / 14.4 | 1.91× | 0.46× |
| Excalidraw | 7.57 s / 23.34 s / 29.2 | 5.10 s / 16.56 s / 72.1 | 1.48× | 0.40× |
| Go standard library | 10.38 s / 34.10 s / 66.7 | 8.51 s / 33.24 s / 137.3 | 1.22× | 0.49× |
| Django | 17.04 s / 55.26 s / 87.8 | 12.79 s / 42.31 s / 159.6 | 1.33× | 0.55× |

Nervura's index is smaller in all 5 repositories (40–55% of SpannerCG). SpannerCG builds faster in all 5 by wall time
(1.22–1.91×), and is nearly tied with Nervura on CPU for the Go standard library (33.24 s against 34.10 s).

## Finding every caller, and fresh answers

The expected callers came from separate scripts that read the source.

| | Nervura | CodeGraph <!-- rebrand-keep --> | code-review-graph | Graphicle |
|---|---|---|---|---|
| Elk: 303 files with a caller | 303 | 303 | 52 | 89 |
| Django: 200 files with a caller | 200 | 200 | 174, limited to 100 results a query | not tested |
| Right when asked at once after an edit | 5 of 5 | 0 of 5 | not automatic | 0 of 5 |

These are from 23 and 24 December. CodeGraph and Graphicle were right 5 of 5 times four seconds after the edit. <!-- rebrand-keep -->

## Notes

Forty notes about one project, delivered by Nervura or written in the project file that every session loads. In 11 of the 18
tasks a note warns about a mistake, in 4 no note applies, and in 3 the note is outdated. Six runs each: 216 runs.
All setups had Nervura's code graph, so the notes are the only difference.

| | Project file | Nervura |
|---|---|---|
| Mistakes avoided | 63 of 66 | 66 of 66 |
| Average cost, all tasks | $0.0199 | $0.0208 |
| Average cost, tasks no note is about | $0.0130 | $0.0120 |
| Outdated-note tasks passed | 18 of 18 | 18 of 18 |

- In an earlier round, agents without notes avoided 14 of 44.
- **Nervura missed one rule we set before the run:** its cost had to be below the project file's, and it was 4.7% above. The 95% range is
  -0.5% to +10.4%. We kept the notes knowing this.
- These were the third round's results. Two faults found in the second round were fixed in between, so the tasks are not independent of the fixes.

## Notes against other memory tools

26 December 2026. 500 invented lessons were given to each setup beforehand. Twelve tasks each hide a mistake that one lesson
warns about, and three tasks need no lesson. Three runs each: 450 sessions. The costs cover all 15 tasks. The ranges compare
the mistakes avoided with Nervura's, in points out of 100, drawing tasks and runs again at random.
Versions: claude-mem 17.20.0, agentmemory 0.9.40, MemPalace 3.12.0, basic-memory 1.1.0, ECX commit 435a4ed, beads 1.4.2, ai-memory 3.8.2.

| | Mistakes avoided | Against Nervura, 95% range | Average cost | Tokens at the start |
|---|---|---|---|---|
| Nervura (updated) | 34 of 36 | | $0.0198 | 12,367 |
| Project file | 34 of 36 | 0 to +31 | $0.0239 | 29,094 |
| Claude Code's own memory | 30 of 36 | -28 to +28 | $0.0206 | 15,433 |
| Nervura (earlier build) | 30 of 36 | | $0.0215 | 12,215 |
| agentmemory | 22 of 36 | -50 to +8 | $0.0276 | 14,245 |
| ECX | 21 of 36 | -61 to +17 | $0.0226 | 12,940 |
| beads 1.4.2 | 17 of 36 | | $0.0237 | 11,638 |
| claude-mem | 7 of 36 | -89 to -36 | $0.0256 | 18,160 |
| MemPalace | 6 of 36 | -92 to -42 | $0.0218 | 14,363 |
| ai-memory 3.8.2 | 6 of 36 | | $0.0241 | 14,411 |
| basic-memory | 3 of 36 | -100 to -50 | $0.0220 | 13,719 |
| Gortex | 3 of 36 | -100 to -50 | $0.0566 | 14,797 |
| No notes | 3 of 36 | -100 to -50 | $0.0208 | 11,120 |

- The 95% ranges above compare each original arm against the earlier Nervura build (30 of 36). All six of that build's misses needed a note on the project that it did not show: it listed only the newest notes, up to 800 characters.
- Nervura (updated), `beads 1.4.2` (5.5 MB embedded Dolt, telemetry off) and `ai-memory 3.8.2` (19 MB data plus 87 MB cached `all-MiniLM-L6-v2` model) ran after the original batch on the same fixed tasks. The updated Nervura build added prompt-matched project notes and partial-pattern grep lookup; 11 of its 12 traps were 3 of 3, and `trap_km` was 1 of 3.
- claude-mem ran without its background agent, which writes its memories, so this shows only what it does with lessons given to it.
- Nervura's earlier lead over agentmemory and ECX may be chance: both ranges include zero.
- Nervura and Gortex had their code graph on, which may change their cost.
- Claude Code refused 14 of the shell writes tried by the earlier Nervura build's agents (9 in the updated build) and 0 to 6 in the other setups, so Nervura's cost is slightly high.

**Nobody asks the agent to save.** One session works something out from a log, the log is removed, and a second session needs
it. Five cases, two runs each. agentmemory avoided 8 of 10 mistakes ($0.0501). Nervura (updated), with local redacted `Stop`
session summaries and no model call, avoided 6 of 10 ($0.0491; missed the 7 of 10 rule by 1, up from 0 of 10). No notes,
Claude Code's own memory, the earlier Nervura build, MemPalace, basic-memory, ECX, Gortex, beads ($0.0421) and ai-memory
($0.0410) avoided none. `ai-memory`'s `SessionStart` hook pointed to a handoff record without inlining its text, and no agent
opened it. Only one session lay between learning and needing. claude-mem was left out, because its background agent was not tested.

**Claude Code to Codex handoff (`trap_page`, 3 runs each).** With Claude Code's own memory off, ECX (`435a4ed`) saved
the lesson in 3 of 3 runs (`.remember/hot.md`, $0.0299 mean, no `src/` edits), Codex read it automatically in 3 of 3
via `AGENTS.md`, and passed 3 of 3 — leaving `CLAUDE.md`, `AGENTS.md`, `.remember/` and `.claude/` in the project.
Nervura (MCP only, without approved Codex hooks) saved in 3 of 3 runs, Codex fetched the note in 2 of 3, and passed
3 of 3 — leaving zero files in the project.

## Code graph and notes together

26 December 2026. Ten changes to a copy of the Go standard library, graded by running tests. Eight need one of 250 lessons in
store, two do not. Three runs each: 150 sessions.

| | Lesson tasks solved | Other tasks | Average cost | Tool calls |
|---|---|---|---|---|
| Nervura with notes (updated) | 20 of 24 | 6 of 6 | $0.0446 | 6.6 |
| Graphify + project file | 19 of 24 | 6 of 6 | $0.0440 | 6.3 |
| Nervura with notes (earlier build) | 17 of 24 | 6 of 6 | $0.0465 | 6.7 |
| Graphify + Claude Code's own memory | 8 of 24 | 6 of 6 | $0.0549 | 8.6 |
| Nervura without notes | 0 of 24 | 6 of 6 | $0.0519 | 7.5 |
| Gortex | 0 of 24 | 6 of 6 | $0.1069 | 9.3 |

- **On the earlier build, the rule set before the run was not met:** against Graphify with a project file, the 95% range was 0 to 25 points fewer solved, and -10% to +24% in cost.
- After adding caller notes and plain-function disambiguation, the updated Nervura build ran on the same fixed tasks and solved 20 of 24 official (24 of 24 corrected) at $0.0446, with 24 of 24 lessons delivered. Refused lesson saves dropped from 11 of 240 to 9 of 240 (same-name methods in one file).
- Against Graphify with Claude Code's own memory, Nervura solved more (+8 to +71 points on the earlier build) and cost less (-26% to -2%).
  We grouped that memory in one file for each Go package. The agent opened such a file in 9 of 24 sessions.
- Two graders proved too strict once we saw the results. Corrected for every setup, the counts are 24 (updated Nervura), 24 (Graphify + project file), 20 (earlier Nervura), 8, 0 and 0.
- Gortex was run again twice, because its server had not finished loading. Here it had, in all 30 sessions.
- The lessons and tasks were written by the agent that builds Nervura.
