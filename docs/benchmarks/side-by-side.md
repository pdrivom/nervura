# Local comparisons

We measured what the tools put into context, how often the replies included the requested names, and what it took to build the indexes. We ran the same fixed inputs locally without an agent. The sample covers seven repositories for retrieval and five for indexing.

**On the 20 caller questions that Nervura and git grep -p both covered completely, Nervura returned 5,016 tokens to Git’s 16,957, a 70.4% reduction.** On the eight shared short tasks Nervura used 5,054 tokens to Git’s 4,765, or 6.1% more.

These percentages apply only to tool results. One query per turn fixes the number of calls by design. Model input totals, cache reuse, tool schemas, agent reasoning, follow-up reads, time to finish a task and correctness of the final change are outside this test. Don’t compare these percentages with a multi-turn agent benchmark.

We ran three fresh builds per repository for Nervura and SpannerCG, all 67 Nervura retrieval questions and the paraphrase test. Other retrieval replies, edit freshness and the remaining memory comparisons use saved measurements on the same fixtures.

## All questions, including misses

Each cell gives **total reply tokens / markers found / replies with all required markers**. The three groups have 24, 276 and 432 expected markers respectively. A marker is a name or other required text in the answer. A wrong answer can still include a required name. This checks coverage. It does not measure precision.

| Tool | 11 short questions | 24 sequence turns | 32 caller questions |
| --- | ---: | ---: | ---: |
| **Nervura** | 8,231 / 18 / 8 | 5,320 / 180 / 21 | 9,410 / 432 / 32 |
| git grep -p | 6,818 / 24 / 11 | 16,625 / 162 / 18 | 31,993 / 338 / 20 |
| ripgrep | 4,680 / 19 / 8 | 11,376 / 9 / 2 | 20,389 / 13 / 1 |
| ripgrep -B5 | 17,790 / 22 / 9 | 52,471 / 58 / 4 | 94,045 / 168 / 10 |
| SpannerCG | 50,795 / 14 / 5 | 109,886 / 43 / 7 | 158,235 / 131 / 12 |
| Graphify | 11,530 / 14 / 6 | 3,502 / 136 / 12 | 12,053 / 427 / 30 |
| Graphicle | 15,970 / 13 / 5 | 4,526 / 136 / 12 | 14,374 / 427 / 30 |
| CodeGraph <!-- rebrand-keep --> | 49,279 / 15 / 7 | 129,626 / 86 / 8 | 184,096 / 204 / 19 |
| code-review-graph | 34,947 / 11 / 4 | 67,404 / 164 / 19 | 260,656 / 432 / 32 |
| codebase-memory-mcp | 19,451 / 12 / 4 | 5,493 / 164 / 19 | 15,404 / 425 / 29 |

## Equal coverage

Each cell gives the number of questions where both tools found every required marker, followed by Nervura tokens vs the other tool’s tokens. The subsets differ across rows. A result with no expected markers cannot qualify.

| Other tool | Short | Sequence | Caller |
| --- | ---: | ---: | ---: |
| git grep -p | 8 · 5,054 vs 4,765 | 18 · 3,468 vs 5,222 | 20 · 5,016 vs 16,957 |
| ripgrep | 6 · 3,647 vs 2,471 | 2 · 170 vs 78 | 1 · 643 vs 262 |
| ripgrep -B5 | 7 · 4,176 vs 10,632 | 4 · 636 vs 3,731 | 10 · 2,084 vs 9,126 |
| SpannerCG | 3 · 790 vs 11,933 | 7 · 757 vs 26,182 | 12 · 2,664 vs 60,663 |
| Graphify | 6 · 3,601 vs 4,492 | 12 · 3,262 vs 2,663 | 30 · 8,523 vs 11,695 |
| Graphicle | 5 · 2,669 vs 2,795 | 12 · 3,262 vs 3,678 | 30 · 8,523 vs 14,015 |
| CodeGraph <!-- rebrand-keep --> | 5 · 2,646 vs 19,999 | 8 · 1,163 vs 32,458 | 19 · 3,636 vs 109,806 |
| code-review-graph | 3 · 1,193 vs 8,241 | 19 · 4,406 vs 63,283 | 32 · 9,410 vs 260,656 |
| codebase-memory-mcp | 3 · 1,961 vs 3,600 | 19 · 4,406 vs 4,580 | 29 · 8,436 vs 13,825 |

Graphify used 2,663 tokens to Nervura’s 3,262 on the 12 sequence turns both covered. On the 30 caller questions both covered, Nervura used 27.1% fewer tokens. Nervura missed most names for ripgrep’s `search_reader` and parts of the Redis expiry flow. These runs included no recent-edit warnings. Such warnings can increase reply size when a sync is pending. The sequence score includes names shown under uncertain references.

### Do names appear beside the right file?

We also checked [file and caller pairs](caller-pairs.csv) on the same 32 questions. This distinguishes identically named callers in different files. We counted a named caller beside its file in the first level of output, including marked guesses and named references. We skipped second hops, raw matching source lines without an enclosing caller, Go test files and directories named `tests`.

| Tool | Expected pairs found | Additional pairs | Recall |
| --- | ---: | ---: | ---: |
| Nervura | 457/457 | 21 | 100% |
| Graphify | 441/457 | 5 | 96.5% |

Graphify surfaced Gin’s `writeContentType` call lines through its text fallback, without naming the enclosing functions. The reference set covers direct calls to bare identifiers. It omits real calls too. For example, 15 extra Nervura pairs are typed calls like `getTyped[int](c, key)` in Gin. The extra pairs need individual review before drawing conclusions about precision.

### Recheck the counts

[Per-question measurements](retrieval.csv) include the questions, search expressions, expected markers and misses. Group by tool and group, sum tokens and matched markers, and count rows with matched = expected > 0. For pairs, join complete rows by group, repo and id before summing. Each percentage reduction is 100 × (1 − Nervura tokens / baseline tokens).

- We used tiktoken 0.14.0 with o200k_base on MCP text or trimmed CLI stdout. Empty stdout counts as zero tokens and zero matches. Graphify and Graphicle each had one empty short reply, three empty sequence replies and one empty caller reply. We counted repeated queries every time.
- The 11 short questions use hand-selected markers, some visible in the question. The text searches use prepared patterns, sometimes including names from the answer. This gives search a head start on flow questions.
- Redis and ripgrep each have a 12-question sequence with four repeated questions. Two Redis turns ask about `setCommand`, for which the source check found no direct callers. Their tokens count, but they cannot score a complete answer.
- An independent tree-sitter pass collected named functions enclosing direct calls to bare identifiers in Gin, Django and Redis. We excluded tests under tests/ and Go test files. Targets have one eligible definition, at least six characters and 1–3, 4–10, 11–40 or 41–200 calling lines. We sorted each bucket by SHA-256 of the target name and took up to three per repo. The sample has 9 Gin, 11 Django and 12 Redis questions. Sequence checks also include Rust method calls. We deduplicated enclosing names within each question and matched them case-sensitively at word boundaries anywhere in the reply. Same-name functions can be confused. Collapsed lists can hide real graph edges.

### Inputs and adapters

| CSV key | Local tool and query |
| --- | --- |
| nv | Current local Nervura build, MCP explore |
| sp | SpannerCG 0.1.19, local index and MCP explore, no cloud backend |
| cg | CodeGraph 1.6.7, MCP explore <!-- rebrand-keep --> |
| gf | Graphify 0.9.133, update then callers or query |
| gc | Graphicle 0.1.27, code-only extract then callers or query |
| cr | code-review-graph 2.4.0, build --wait then callers_of or search |
| cb | codebase-memory-mcp 0.13.0, inbound trace_path or search_graph |
| git | Git 2.54, git grep -npE with enclosing function context |
| rg, context | ripgrep 16, line numbers alone or with five preceding lines |

Text searches limit extensions by language and exclude test paths. The structured tools take the first target name and a second hop where supported. The explore tools receive the whole question. Different defaults, result caps and parsing rules matter.

Checkouts are Gin 83c3daf, Express 43fca52, Django bb4be85, Redis a69622c, ripgrep 496a9db, Sinatra 2e3f791 and Gson e44a74a. See also [the map comparison](code-map.md).

## Runtime size

The local Apple silicon build at `4ea62449` measured **61.6 MB compressed** and **269.2 MB unpacked** before indexing a project. The installed directory occupied 273.3 MB on APFS. This build includes Node, the native parser, grammars, the viewer, a 6.4 MB English word vector table and production dependencies. An installation that keeps the download alongside the extracted runtime needs space for both.

We counted archive bytes, summed regular file sizes, then measured the extracted directory with `du -sk` (266,888 KiB). The bundle passed the version, native parser, TypeScript caller and uninstall checks in `scripts/smoke-bundle.sh`. This is a local test build. The [release assets](https://github.com/pdrivom/nervura/releases/latest) give the download sizes for published platforms. We did not compare the sizes of packages that require a separately installed runtime.

## Indexing and memory

Each cell shows **index MB / build seconds / peak process MB**. MB means one million bytes. Nervura and SpannerCG show medians from three fresh builds on battery power. We reversed their order on the second pass. Other jobs shared this Mac. Other tools have one saved run per cell for context. A dash means no usable measurement. [Raw runs, including CPU seconds](indexing.csv).

| Tool | Elk | Svelte | Excalidraw | Go src | Django |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Nervura** | 4.2 / 1.678 / 446 | 55.8 / 10.353 / 1122 | 32.4 / 7.879 / 1099 | 306.9 / 51.127 / 3560 | 96.4 / 18.714 / 2008 |
| SpannerCG | 7.4 / 1.227 / 361 | 106.7 / 11.105 / 1383 | 75.7 / 7.720 / 1399 | 537.8 / 81.815 / 3160 | 167.3 / 17.311 / 2140 |
| Graphify | 4.6 / 5.93 / 157 | 40.9 / 42.37 / 568 | 17.6 / 25.07 / 308 | — | 177.7 / 57.99 / 920 |
| CodeGraph <!-- rebrand-keep --> | 8.1 / 2.98 / 492 | 113.4 / 18.75 / 1396 | 74.5 / 11.56 / 1452 | 614.2 / 106.06 / 3640 | 185.9 / 27.19 / 2572 |
| Graphicle | 2.2 / 2.36 / 70 | 32.6 / 12.98 / 460 | 14.5 / 8.36 / 253 | — | 186.8 / 14.70 / 1442 |
| code-review-graph | 12.8 / 3.21 / 111 | 232.6 / 27.42 / 206 | 286.6 / 39.90 / 226 | 1231.4 / 101.54 / 801 | 721.5 / 69.66 / 454 |
| codebase-memory-mcp | 54.1 / 2.50 / — | 192.3 / 8.43 / — | 159.7 / 6.77 / — | 1288.8 / 42.68 / — | 432.8 / 16.51 / — |

Apple silicon, eight cores, Node 24.24.0 with --liftoff-only. Each tool started in a fresh copy with a separate home and temporary directory. OS caches could stay warm. For Nervura and SpannerCG we timed a fresh Node process from startup through `CodeGraph.init(root, {index: true})`, statistics, database close and exit. Checkout and installation were outside the timer. Projects were Elk 8b6ffc7, Svelte 3e8a773, Excalidraw 65d0ecd, the Go 1.27.1 src directory and Django bb4be85.

For the three Node engines we measured the closed SQLite file. For other tools we counted output folders and isolated home files, including any reports and caches. Tools index different file sets and edge types. These are logical file sizes. The peak reported by macOS time -l is for the timed process, so workers and background services can be missed. We omit the codebase-memory-mcp launcher peak from this table because it does not represent the indexing service.

**Nervura had the lower median cold build time on two of five projects in the lower-load batch.** Go took 37.5% less time and won all three pairs. Svelte took 6.8% less time and won two pairs. Nervura took 2.1% longer on Excalidraw, 8.1% longer on Django and 36.8% longer on Elk. SpannerCG won two pairs on Excalidraw and all three on Django and Elk.

We repeated the complete comparison because the Mac’s one-minute load average reached 245 during the first batch. Median load at process launch was 94 in the first batch and 44 in the repeat. Both were busy for an eight-core machine. The table uses the entire repeat. Under heavier load Nervura had lower medians on Elk, Excalidraw and Go. Only Go and Django had the same winner in both batches. Treat the results as local measurements. [All 60 builds with load, CPU, elapsed time and peak memory](cold-runs.csv).

Nervura used less median CPU time on Go and Svelte. On Elk, Excalidraw and Django it used 15.3%, 4.1% and 12.3% more respectively. Peak process memory was lower on Svelte, Excalidraw and Django, and higher on Elk and Go. Nervura’s indexes were 42–57% smaller. The tools produced different graphs. For example, Nervura recorded 17,565 nodes on Excalidraw and SpannerCG recorded 15,098. More nodes alone do not establish better accuracy. Graphify and Graphicle each exceeded ten minutes on Go.

### Where the time went

We traced one additional cold build per tool on each project where SpannerCG led. The table shows **Nervura / SpannerCG** in milliseconds. These runs include tracing overhead and are excluded from the medians. Time to resolution starts at process launch and includes startup, Git checks, parsing and database preparation. The parse loop is part of that interval.

| Project | Time to resolution | Parse loop alone | Reference resolution |
| --- | ---: | ---: | ---: |
| Elk | 1,180 / 940 | 443 / 488 | 654 / 350 |
| Excalidraw | 3,141 / 3,588 | 1,336 / 2,723 | 7,423 / 5,549 |
| Django | 6,095 / 8,549 | 3,471 / 6,812 | 20,493 / 12,691 |

Both engines use Node, SQLite and worker threads. In these separate traces both disabled their resolver pools on Excalidraw and Django because their memory budgets were too low. The parse loop was faster for Nervura on all three projects, but resolution took longer. We did not record pool decisions in the timed batches.

Nervura starts parser workers during Git status and waits for the initial working-tree snapshot before reading source. A dirty file can revert during indexing, so dropping the snapshot could leave a stale graph that appears current.

For fresh indexes of up to 65,536 nodes, Nervura builds two shared lookup tables after framework passes finish updating declarations. The tables together use up to 2 MiB, plus file paths and per-worker caches. When a name points to one cached file, the resolver checks the exact spelling there. Ambiguous names, uncached files and files with more than 128 visible nodes go to SQLite. Python alias and shadow checks share local bindings. TypeScript receivers only need a scope check for casts when an assignment could supply one.

In separate instrumented builds, we counted calls to `getNodesByName` and `getNodesByQualifiedNameExact` across the main thread and resolver workers. Against a control build without the resolver changes, the combined count fell from 1,615 to 694 on Elk, 12,876 to 4,471 on Excalidraw and 60,332 to 25,638 on Django. Both builds used the native parser on the same number of files per project. These [lookup counts](resolver-lookups.csv) cover two query types. They exclude the initial symbol scan and do not measure total SQL time or wall-clock savings.

Fresh builds share up to 16 MiB of source bytes across resolver workers. Each worker reads one SQLite snapshot per chunk of references. Vue, Svelte and Astro scripts use the native parser where available and fall back to WebAssembly. All 67 retrieval replies matched the baseline text and token counts. On all five projects, the [sorted graph fingerprints](graph-parity.csv) from the first run matched the pre-optimization baseline. We hashed files, nodes, edges and unresolved references with the repository’s `scripts/dump-graph.mjs` after timing stopped. This checks for changes in graph content. The separate caller test checks accuracy against expected answers.

The full suite recorded 12,875 passes, four failures, two expected failures and 44 skips. One daemon test timed out and three grep-hook subprocesses returned no exit code. All 105 tests in those two suites passed on serial retry with unchanged limits. The regression gate passed all 172 projects and 171 growth cases.

## Immediately after edits

We indexed Express with a new helper and one caller. We warmed the query once, then renamed the caller five times in lib/utils.js. A pass requires the new name and absence of the old one in the first reply, without requesting a rebuild. A second series waits four seconds after each of five more edits. Median times include CLI startup where applicable. ripgrep returns matching lines, including a one-line caller in this fixture.

| Tool | Initial caller found | Immediate out of 5 | After 4 s out of 5 | Immediate ms |
| --- | ---: | ---: | ---: | ---: |
| **Nervura** | yes | 5 | 5 | 459 |
| SpannerCG | yes | 0 | 5 | 26 |
| Graphify | yes | 0 | 0 | 138 |
| CodeGraph <!-- rebrand-keep --> | yes | 4 | 5 | 18 |
| Graphicle | yes | 0 | 0 | 59 |
| code-review-graph | yes | 0 | 0 | 478 |
| codebase-memory-mcp | yes | 0 | 2 | 16 |
| ripgrep | yes | 5 | 5 | 11 |


We repeated the Nervura and SpannerCG rows after machine load dropped. Under heavy load, their immediate scores were 3/5 and 0/5 respectively. These settings test what happens without an explicit refresh or a separately started watcher. An outdated answer can arrive quickly.

### Time to the first current answer

We repeated the Express test in three fresh projects per tool, reversing the order in the middle pass. After each of five renames we queried immediately. If the answer was stale, we waited 100 ms and tried again for up to eight seconds. [All 30 observations](freshness.csv) include those waits.

| Tool | Current on first request | Current within 8 s | Total requests | Median time to current answer |
| --- | ---: | ---: | ---: | ---: |
| Nervura | 15/15 | 15/15 | 15 | 661 ms |
| SpannerCG | 0/15 | 15/15 | 60 | 698 ms |

In a separate [high-load run](freshness-busy.csv), the Mac’s load average exceeded 200.

| Tool | Current on first request | Current within 8 s | Total requests | Median time to current answer |
| --- | ---: | ---: | ---: | ---: |
| Nervura | 7/15 | 13/15 | 23 | 2,878 ms |
| SpannerCG | 0/15 | 14/15 | 72 | 2,493.5 ms |

Two Nervura replies completed after the eight-second deadline and contained the new caller. One SpannerCG lookup timed out without a current answer. Medians include all successful replies, including late arrivals. [Raw requests and elapsed times](freshness-busy.csv) record whether the answer was current when it arrived.

## Can a new session find the right lesson?

We saved synthetic policy notes and checked for the exact policy ID in the text the agent would receive. Each row uses the same 12 evenly spaced policies within its file. The 500 notes pair 20 topics with 25 actions, so each word alone is ambiguous. For example, “Please review the avocado shipping logic.” refers to the note “avocado shipping: preserve the external identifier and use policy P10000.”

| Input | Method | IDs found | Mean tokens per case |
| --- | --- | ---: | ---: |
| 40 notes | Entire file | 12/12 | 600 |
| 40 notes | Nervura session + prompt | 12/12 | 449 |
| 500 notes | Entire file | 12/12 | 7,425 |
| 500 notes | Nervura session + prompt | 12/12 | 449 |
| 500 notes | ripgrep exact two words | 12/12 | 15 |
| 500 notes | No notes | 0/12 | 0 |

Nervura used **94.0% fewer tokens than the entire 500-note file** and 25.2% fewer at 40 notes. The count includes session notes on every case, even if a prompt would be part of a longer session. The synthetic projects did not trigger a disk or worktree reminder. Three unrelated prompts per file produced no prompt matches. The session start still supplies context. When the exact phrase is known, searching a file directly was cheapest in tokens.

### How the same 500 notes compare

Each cell gives **target IDs present out of 12 · mean reply tokens**. A short reply with no match does not solve the task. [Per-query results](memory.csv) include how many different policy IDs were returned. A hit can be surrounded by irrelevant notes. At 500 notes the 12 evenly spaced probes cover only three actions, so these checks do not estimate general recall.

| Tool | Full prompt | Two-word key | Reworded prompt |
| --- | ---: | ---: | ---: |
| Nervura | 12/12 · 449 | 12/12 · 449 | 12/12 · 482.5 |
| agentmemory 0.9.40 | 0/12 · 61 | 12/12 · 245 | 0/12 · 61 |
| ai-memory 3.8.2 | 12/12 · 1,015 | 12/12 · 1,015 | 4/12 · 1,002 |
| MemPalace 3.12.0 | 12/12 · 1,319 | 12/12 · 1,315 | 8/12 · 1,319 |
| claude-mem 17.20.0 | 12/12 · 1,714 | 12/12 · 359 | 0/12 · 1,708 |
| ECX 435a4ed | 0/12 · 3 | 12/12 · 20 | 0/12 · 3 |
| beads 1.4.2 | 0/12 · 11 | 12/12 · 27 | 0/12 · 12 |
| Gortex 0.64.14 | 0/12 · 15 | 12/12 · 165 | 0/12 · 15 |
| basic-memory 1.1.0 | 12/12 · 429 | 12/12 · 69 | 4/12 · 427 |
| ripgrep 16 | — | 12/12 · 15 | — |

**Changing the wording.** The 12 policies retained their topic word. The prompts replaced supply with procurement, courier with messenger and storage with warehousing. Nervura returned **12/12 IDs**, averaging 482.5 tokens including session start. None of the 12 targets appeared in the startup text. MemPalace had the next highest score at 8/12 among eight memory tools. Three substitutions provide limited evidence about other wording.

**Paraphrased recall.** On a separate grid of 500 two-word notes, the target appeared in the first five results for **20/20 prompts** and ranked first for **17/20**. Ten prompts changed both terms. Ten retained one term. All ten ambiguous or unrelated controls returned no notes. These prompts informed the matcher settings, so this is a regression test. It excludes session startup and cannot predict performance on unseen prompts.

| Prompt | Intended note | First result |
| --- | --- | --- |
| restore rollout | deployment recovery | timeout recovery |
| review dropoff | delivery review | timeout review |
| dispatch region | shipping region | delivery region |

Nervura compares literal words first. For paraphrases it looks for two distinct cues using a local table of 61,148 English word vectors. A lone semantic association cannot trigger a note. The table loads on demand and covers a fixed vocabulary. [The offline build script](../../scripts/build-recall.py) quantizes MiniLM vectors to two bits per component and incorporates relationships from WordNet. [Inputs and licenses](../../src/recall-LICENSE.txt) ship with the project. The generator reads no test prompts, note text or hand-written synonym pairs. No model runs at query time.

Run `node scripts/benchmarks/paraphrases.cjs` after `npm run build` to reproduce the [20 questions and ten controls](paraphrases.csv).

Each setup used the same policy text locally, with no paid agent. Interfaces and output formats differ. Nervura includes startup context. The other tools measure explicit lookup only, excluding any automatic startup notes. These checks do not establish which product helps an agent avoid more mistakes.

- agentmemory used its standalone local fallback, with the server unavailable. [ai-memory](https://github.com/akitaonrails/ai-memory) used MCP wiki pages and memory_query with its default local MiniLM setup. MemPalace used add_drawer and search with sqlite_exact and local MiniLM.
- claude-mem used local manual saves with vector search and background observation off. Its search returns titles. We counted that text plus a second request for up to five observation records.
- [ECX](https://github.com/saksham10arora-dotcom/everything-claude-codex/tree/435a4ed0e280b89e0cce0e21e7dbf9d4c54fb202) used search_notes on a Markdown vault, beads used remember and memories, and Gortex used memory store and recall --text without embeddings. All three are literal lookups, which explains why a whole sentence can miss where the exact phrase succeeds.
- basic-memory used bm_write and bm_search in text mode, followed by bm_read for up to five results. We counted all replies. ripgrep used case-insensitive fixed-string search on one file.

### Automatic capture and code-linked notes

- **Session summaries.** We passed ten synthetic final messages through the Claude session recorder. All ten policy IDs were present with matching cues, averaging 146 tokens. The final message already contained the lesson.
- **Code plus memory.** In a generated JavaScript project we attached 250 notes to functions and changed three implementations. A separate MCP process returned the correct route caller on 10/10 probes, the policy ID on 8/8 annotated functions and no corresponding ID on two unannotated controls. All three changed functions were flagged for review. We did not test a signed-in Claude-to-Codex handoff.
- **Scope.** These are retrieval checks. They do not grade edits, decisions or whether an agent acts on a warning. The original agent prompts and scoring fixtures were unavailable. Claude Code native memory and combined agent setups have no comparable score in this run.
