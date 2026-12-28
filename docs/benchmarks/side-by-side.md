# Local comparisons

We measured what the tools put into context, how often the replies included the requested names, and what it took to build the indexes. We ran the same fixed inputs locally without an agent. The sample covers seven repositories for retrieval and five for indexing.

**On 20 caller questions where both Nervura and git grep -p returned every expected name, Nervura returned 4,627 tokens to Git’s 16,957, a 72.7% reduction.** The same comparison on eight short tasks went the other way. Nervura returned 5,009 tokens to Git’s 4,765, or 5.1% more.

These percentages apply only to tool results. One query per turn fixes the number of calls by design. Model input totals, cache reuse, tool schemas, agent reasoning, follow-up reads, time to finish a task and correctness of the final change are outside this test. Don’t compare these percentages with a multi-turn agent benchmark.

## All questions, including misses

Each cell gives **total reply tokens / markers found / replies with all required markers**. The three groups have 24, 276 and 432 expected markers respectively. A marker is a name or other required text in the answer. A wrong answer can still include a required name. This checks coverage. It does not measure precision.

| Tool | 11 short questions | 24 sequence turns | 32 caller questions |
| --- | ---: | ---: | ---: |
| **Nervura** | 8,286 / 18 / 8 | 5,288 / 167 / 19 | 8,807 / 416 / 29 |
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
| git grep -p | 8 · 5,009 vs 4,765 | 16 · 2,990 vs 4,098 | 20 · 4,627 vs 16,957 |
| ripgrep | 6 · 3,653 vs 2,471 | 2 · 176 vs 78 | 1 · 214 vs 262 |
| ripgrep -B5 | 7 · 4,131 vs 10,632 | 4 · 636 vs 3,731 | 10 · 1,672 vs 9,126 |
| SpannerCG | 3 · 745 vs 11,933 | 7 · 778 vs 26,182 | 11 · 1,978 vs 56,112 |
| Graphify | 6 · 3,607 vs 4,492 | 12 · 3,298 vs 2,663 | 27 · 7,171 vs 10,101 |
| Graphicle | 5 · 2,675 vs 2,795 | 12 · 3,298 vs 3,678 | 27 · 7,171 vs 12,280 |
| CodeGraph <!-- rebrand-keep --> | 5 · 2,601 vs 19,999 | 8 · 1,175 vs 32,458 | 18 · 2,967 vs 103,957 |
| code-review-graph | 3 · 1,199 vs 8,241 | 17 · 3,931 vs 58,633 | 29 · 7,632 vs 221,588 |
| codebase-memory-mcp | 3 · 1,964 vs 3,600 | 17 · 3,931 vs 4,104 | 28 · 7,547 vs 13,328 |

Graphify used 2,663 tokens to Nervura’s 3,298 on the 12 sequence turns both covered. On callers Nervura used 29.0% fewer tokens than Graphify for the 27 questions both covered. Across all 32, Graphify found 11 more names. Only code-review-graph returned all 432. Nervura’s misses included Django’s `force_bytes`, `must_be` and `set_script_prefix` queries. On short tasks it missed parts of the Redis expiry flow.

### Recheck the counts

[Per-question measurements](retrieval.csv) include the questions, search expressions, expected markers and misses. Group by tool and group, sum tokens and matched markers, and count rows with matched = expected > 0. For pairs, join complete rows by group, repo and id before summing. Each percentage reduction is 100 × (1 − Nervura tokens / baseline tokens).

- We used tiktoken 0.14.0 with o200k_base on MCP text or trimmed CLI stdout. Empty stdout counts as zero tokens and zero matches. Graphify and Graphicle each had one empty short reply, three empty sequence replies and one empty caller reply. We counted repeated queries every time.
- The 11 short questions use hand-selected markers, some visible in the question. The text searches use prepared patterns, sometimes including names from the answer. This gives search a head start on flow questions.
- Redis and ripgrep each have a 12-question sequence with four repeated questions. Two Redis turns ask about `setCommand`, for which the source check found no direct callers. Their tokens count, but they cannot score a complete answer.
- An independent tree-sitter pass collected named functions enclosing direct calls to bare identifiers in Gin, Django and Redis. We excluded tests under tests/ and Go test files. Targets have one eligible definition, at least six characters and 1–3, 4–10, 11–40 or 41–200 calling lines. We sorted each bucket by SHA-256 of the target name and took up to three per repo. The sample has 9 Gin, 11 Django and 12 Redis questions. Sequence checks also include Rust method calls. We deduplicated enclosing names within each question and matched them case-sensitively at word boundaries anywhere in the reply. Same-name functions can be confused. Collapsed lists can hide real graph edges.

### Inputs and adapters

| CSV key | Local tool and query |
| --- | --- |
| nv | Nervura engine at `bef451d8`, MCP explore |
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

The local Apple silicon build at `adea5203` measured **56.0 MB compressed** and **262.7 MB unpacked** before indexing a project. The installed directory occupied 266.8 MB on APFS. This build includes Node, the native parser, grammars, the viewer and production dependencies. An installation that keeps the download alongside the extracted runtime needs space for both.

We counted archive bytes, summed regular file sizes, then measured the extracted directory with `du -sk` (260,516 KiB). The bundle passed the version, native parser, TypeScript caller and uninstall checks in `scripts/smoke-bundle.sh`. This is a local test build. The [release assets](https://github.com/pdrivom/nervura/releases/latest) give the download sizes for published platforms. We did not compare the sizes of packages that require a separately installed runtime.

## Indexing and memory

Each cell shows **index MB / build seconds / peak process MB**. MB means one million bytes. For Nervura and SpannerCG we use the median of three fresh builds, alternating the planned order across passes. Other tools have one completed run per cell. We repeated interrupted builds after freeing disk space, including two Go builds for SpannerCG. We replaced one Svelte timing taken during another build. A dash means no usable measurement. [Raw runs, including CPU seconds](indexing.csv).

| Tool | Elk | Svelte | Excalidraw | Go src | Django |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Nervura** | 3.9 / 2.46 / 499 | 52.9 / 16.23 / 1248 | 30.7 / 10.43 / 1264 | 292.3 / 106.24 / 3649 | 92.0 / 22.82 / 2183 |
| SpannerCG | 7.4 / 1.21 / 358 | 106.7 / 11.93 / 1386 | 75.7 / 7.23 / 1406 | 537.8 / 82.26 / 3566 | 167.3 / 17.38 / 2138 |
| Graphify | 4.6 / 5.93 / 157 | 40.9 / 42.37 / 568 | 17.6 / 25.07 / 308 | — | 177.7 / 57.99 / 920 |
| CodeGraph <!-- rebrand-keep --> | 8.1 / 2.98 / 492 | 113.4 / 18.75 / 1396 | 74.5 / 11.56 / 1452 | 614.2 / 106.06 / 3640 | 185.9 / 27.19 / 2572 |
| Graphicle | 2.2 / 2.36 / 70 | 32.6 / 12.98 / 460 | 14.5 / 8.36 / 253 | — | 186.8 / 14.70 / 1442 |
| code-review-graph | 12.8 / 3.21 / 111 | 232.6 / 27.42 / 206 | 286.6 / 39.90 / 226 | 1231.4 / 101.54 / 801 | 721.5 / 69.66 / 454 |
| codebase-memory-mcp | 54.1 / 2.50 / — | 192.3 / 8.43 / — | 159.7 / 6.77 / — | 1288.8 / 42.68 / — | 432.8 / 16.51 / — |

Apple silicon, eight cores, battery power, Node 24.24.0 with --liftoff-only. Each tool started in a fresh copy with a separate home and temporary directory. OS caches could stay warm. We timed index commands, excluding checkout and installation. Projects were Elk 8b6ffc7, Svelte 3e8a773, Excalidraw 65d0ecd, the Go 1.27.1 src directory and Django bb4be85.

For the three Node engines we measured the closed SQLite file. For other tools we counted output folders and isolated home files, including any reports and caches. Tools index different file sets and edge types. These are logical file sizes. The peak reported by macOS time -l is for the timed process, so workers and background services can be missed. We omit the codebase-memory-mcp launcher peak from this table because it does not represent the indexing service.

Graphify and Graphicle each exceeded the ten-minute limit on Go. Nervura built all four other projects faster than Graphify and used more peak process memory. SpannerCG built all five faster than Nervura.

## Immediately after edits

We indexed Express with a new helper and one caller. We warmed the query once, then renamed the caller five times in lib/utils.js. A pass requires the new name and absence of the old one in the first reply, without requesting a rebuild. A second series waits four seconds after each of five more edits. Median times include CLI startup where applicable. ripgrep returns matching lines, including a one-line caller in this fixture.

| Tool | Initial caller found | Immediate out of 5 | After 4 s out of 5 | Immediate ms |
| --- | ---: | ---: | ---: | ---: |
| **Nervura** | yes | 5 | 5 | 346 |
| SpannerCG | yes | 0 | 4 | 24 |
| Graphify | yes | 0 | 0 | 221 |
| CodeGraph <!-- rebrand-keep --> | yes | 4 | 5 | 18 |
| Graphicle | yes | 0 | 0 | 59 |
| code-review-graph | yes | 0 | 0 | 478 |
| codebase-memory-mcp | yes | 0 | 2 | 16 |
| ripgrep | yes | 5 | 5 | 11 |

These settings test what happens without an explicit refresh or a separately started watcher. An outdated answer can arrive quickly.

## Can a new session find the right lesson?

We saved synthetic policy notes and checked for the exact policy ID in the text the agent would receive. Each row uses the same 12 evenly spaced policies within its file. The 500 notes pair 20 topics with 25 actions, so each word alone is ambiguous. For example, “Please review the avocado shipping logic.” refers to the note “avocado shipping: preserve the external identifier and use policy P10000.”

| Input | Method | IDs found | Mean tokens per case |
| --- | --- | ---: | ---: |
| 40 notes | Entire file | 12/12 | 600 |
| 40 notes | Nervura session + prompt | 12/12 | 468 |
| 500 notes | Entire file | 12/12 | 7,425 |
| 500 notes | Nervura session + prompt | 12/12 | 548 |
| 500 notes | ripgrep exact two words | 12/12 | 15 |
| 500 notes | No notes | 0/12 | 0 |

Nervura used **92.6% fewer tokens than the entire 500-note file** and 22.0% fewer at 40 notes. The count includes the session start on every case, even if a prompt would be part of a longer session. Three unrelated prompts per file produced no prompt matches. The session start still supplies context. When the exact phrase is known, searching a file directly was cheapest in tokens.

### How the same 500 notes compare

Each cell gives **target IDs present out of 12 · mean reply tokens**. A short reply with no match does not solve the task. [Per-query results](memory.csv) include how many different policy IDs were returned. A hit can be surrounded by irrelevant notes. At 500 notes the 12 evenly spaced probes cover only three actions, so these checks do not estimate general recall.

| Tool | Full prompt | Two-word key |
| --- | ---: | ---: |
| Nervura | 12/12 · 548 | 12/12 · 548 |
| agentmemory 0.9.40 | 0/12 · 61 | 12/12 · 246 |
| ai-memory 3.8.2 | 12/12 · 1,008 | 12/12 · 1,008 |
| MemPalace 3.12.0 | 12/12 · 1,319 | 12/12 · 1,315 |
| claude-mem 17.20.0 | 12/12 · 1,714 | 12/12 · 359 |
| ECX 435a4ed | 0/12 · 3 | 12/12 · 20 |
| beads 1.4.2 | 0/12 · 11 | 12/12 · 27 |
| Gortex 0.64.14 | 0/12 · 15 | 12/12 · 165 |
| basic-memory 1.1.0 | 12/12 · 429 | 12/12 · 69 |
| ripgrep 16 | — | 12/12 · 15 |

**Changing the wording matters.** We also tried just Nervura with supply → procurement, courier → messenger and storage → warehousing. Only **4 of 12** target IDs remained in the replies, averaging 549 tokens. This test preserves the topic word. The full prompts above all retain the exact two-word key.

Each setup used the same policy text locally, with no paid agent. Interfaces and output formats differ. Nervura includes startup context. The other tools measure explicit lookup only, excluding any automatic startup notes. These checks do not establish which product helps an agent avoid more mistakes.

- agentmemory used its standalone local fallback, with the server unavailable. ai-memory used MCP wiki pages and memory_query with embeddings off. MemPalace used add_drawer and search with sqlite_exact and local MiniLM.
- claude-mem used local manual saves with vector search and background observation off. Its search returns titles. We counted that text plus a second request for up to five observation records.
- ECX used search_notes on a Markdown vault, beads used remember and memories, and Gortex used memory store and recall --text without embeddings. All three are literal lookups, which explains why a whole sentence can miss where the exact phrase succeeds.
- basic-memory used bm_write and bm_search in text mode, followed by bm_read for up to five results. We counted all replies. ripgrep used case-insensitive fixed-string search on one file.

### Automatic capture and code-linked notes

- **Session summaries.** We passed ten synthetic final messages through the Claude session recorder. All ten policy IDs were present with matching cues, averaging 146 tokens. The final message already contained the lesson.
- **Code plus memory.** In a generated JavaScript project we attached 250 notes to functions and changed three implementations. A separate MCP process returned the correct route caller on 10/10 probes, the policy ID on 8/8 annotated functions and no corresponding ID on two unannotated controls. All three changed functions were flagged for review. We did not test a signed-in Claude-to-Codex handoff.
- **Scope.** These are retrieval checks. They do not grade edits, decisions or whether an agent acts on a warning. The original agent prompts and scoring fixtures were unavailable. Claude Code native memory and combined agent setups have no comparable score in this run.
