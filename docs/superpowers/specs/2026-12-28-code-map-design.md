# One-screen code map: design

Status: waiting for approval. Nothing is built yet; the sample comes from a throwaway prototype.

## Why

An agent that asks `nervura_explore` a broad question gets unrelated code. On this repository, on
28 December 2026:

| Question | Today's answer |
|---|---|
| "project architecture overview" | 2,937 characters, starting with a constant in `src/directory.ts` |
| "how is this organised" | "No relevant code found" |
| "where do I start" | a `started` variable in a script |
| "map of the main modules and entry points" | 2,997 characters, starting with a viewer type |

It should get a short, accurate map: the main folders, what each does, how they connect, where to start.

## What an agent would see

Folders, counts, descriptions and links below are the prototype's output for this repository, from
the index and files on disk. The wording and layout around them are the proposed ones.

```
Map of this project: 1,711 indexed files. Text after a dash is quoted from the file in brackets.
"uses" lists up to 3 folders, most links first; test code is left out of it.

src/ (333 files) - A local-first code intelligence system that builds a semantic knowledge graph from any codebase. [index.ts]
  src/resolution/ (111) - Coordinates all reference resolution strategies. [index.ts] uses db, search, extraction
  src/extraction/ (71) - Coordinates file scanning, parsing, and database storage. [index.ts] uses resolution, db, search
  src/mcp/ (42) - Model Context Protocol server that exposes CodeGraph functionality as tools for AI assistants like Claude. [index.ts] uses graph, search, sync
  src/ui-server/ (36) - The `codegraph ui` server. [index.ts] uses graph, search, extraction
  src/graph/ (18) - Provides graph traversal and query functionality for the code knowledge graph. [index.ts] uses search, extraction, db
  src/db/ (11) - Handles SQLite database initialization and connection management. [index.ts] uses search, resolution, extraction
  src/sync/ (7) - Provides synchronization functionality for keeping the code graph up-to-date with file system changes. [index.ts] uses extraction, db
  src/search/ (6) no description found; most used: isTestPath, isTestFile. uses db
  src/bin/ (5) no description found; files: codegraph.ts, command-supervision.ts, fatal-handler.ts. uses graph, ui, mcp
  src/context/ (3) - Builds rich context for tasks by combining FTS search with graph traversal. [index.ts] uses search, graph, db
  src/ui/ (5) no description found; most used: getGlyphs
  directly in src/ (18), most used: index.ts, types.ts, directory.ts, utils.ts
ui/ (91) - `nervura-ui` — the CodeGraph reader as Svelte components. [index.ts]
codegraph-kernel/ (54) - codegraph-kernel — native extraction kernel (napi-rs). [lib.rs] no links to other folders found
scripts/ (48) no description found; files: other-languages.mjs, gate.mjs, parse-run.mjs. uses src
tests: __tests__/ (1,175)

Start here (files that run code and that no other indexed file uses):
  src/bin/codegraph.ts - Command-line interface for CodeGraph code intelligence.
  src/resolution/resolver-worker.ts - Resolver worker — one member of the parallel-resolution pool.
  src/extraction/store-worker.ts - Store worker — dedicated writer thread for the bulk-index store phase.

Not shown: assets/ (1 file), 24 uncertain links. For more, ask about a folder's names, e.g. "CodeGraph ResolutionContext".
```

About 2,700 characters. The prototype took about 0.8 seconds on this repository, unoptimised.

## Goals

- A broad question gets this map from `nervura_explore` and `nervura explore`.
- It is built to about 3,000 characters and never passes 8,000, or the host's cap if that is lower.
- Every statement comes from the index or a file. No model calls.
- A question that names a symbol, a file or a feature gets exactly today's answer.

Out of scope: a new tool, text sent at session start, any hook, a shared server, projects not on the
machine, maps of one folder ("overview of src/mcp" keeps today's answer), and broad questions in
languages other than English, which also keep today's answer. The last two can follow if the map earns
its place.

It would be a failure if the map appeared for a question about specific code, or stated a guess as
fact.

## Approaches

1. **Answer inside `nervura_explore`, only for a broad question (chosen).** Agents already call it, and
   nobody pays for the map unless they ask. The cost is having to recognise a broad question.
2. **A new map tool.** No recognition needed, but `AGENTS.md` records that agents rarely pick new tools.
3. **Send the map at session start.** Always seen, but every session pays for it on every turn.

## Recognising a broad question

The default is today's answer. A question is broad only when **every word in it is known**, so one
unfamiliar word is enough to leave it alone. All of these must hold:

1. The query pins no file, path, line or copybook, and holds no name written like code (`getUser`,
   `parse_args`, `App.run`) and no capitalised word other than the first word of a sentence.
2. Every word is in one of four short lists: question words (how, is, the, show, me, explain, main…),
   words for the whole project (project, codebase, repo, repository, code, app), strong words
   (architecture, overview, organised, organized, codebase map, entry points, main modules), and weak
   words (structure, layout, modules, folders, components, map, start, work).
3. It has a strong word, or a weak word with a word for the whole project. "Where do I start" is
   accepted as a phrase.
4. If the query is a single word, the index defines nothing with that name.

| Gets the map | Keeps today's answer | Because |
|---|---|---|
| project architecture overview | auth architecture | "auth" is unknown |
| how is this organised | how is the cache organised | "cache" |
| where do I start | where does the server start | "server" |
| map of the main modules and entry points | buildEntryPoints modules | written like code |
| explain the structure of this repo | layout structure | two weak words, no project word |
| how does this codebase work | how does it work | "it" may mean something earlier |

The project's own folder name counts as a word for the project ("redis architecture" in `redis/`) only
beside a strong word, and only if the index has no definition with that name.

## Building the map

**Folders.** Reuse the viewer's rules for naming folders, joining chains such as `src/main/java/…` and
counting links. Start with top-level folders; open one that holds more than 40% of the non-test
symbols. Order by symbols. Test-only folders share one line. Generated files do not count towards
size. When space runs out, the smallest folders go first and the last line says how many.

**What a folder does.** The first of these that exists, always with its source:

1. the first sentence of the opening comment in its main file (`index`, `main`, `lib`, `mod`,
   `__init__`, `doc`), directly in the folder or in its `src/`
2. the first sentence of prose in its README
3. the opening comment of a file with the folder's own name
4. otherwise "no description found", then its three most used symbols, or its largest files

Licence headers, linter directives and "generated by" lines are skipped. A sentence is one line of at
most 140 characters.

**Links.** Only links the code declares (an import, a qualified name, inheritance or a typed receiver),
at least three between two folders, not from tests. Name-only guesses are counted in the last line,
never drawn. "No links to other folders found" is printed because a real link can be invisible to the
index, as it is for the native kernel here.

**Where to start.** Up to five, in this order: `main` functions; then files that run code when loaded
and that no other indexed file uses, those reaching the most files first. The viewer's ranking puts a
library file first here, `callback-synthesizer.ts`, which nine files use; the "no other file uses it"
rule removes it. A web project also gets one line with its number of routes and the files that hold
them. Routes in test code are not counted: this repository has 153 routes, all in tests, so the map
must show none.

**Stale or partial data.** Explore already updates the index for recent edits before answering. The
map says when files were too large to index, and quotes no comment from a file that has changed since
it was indexed.

**Safety.** YAML, properties and manifest files such as `package.json` are never read for the map, so
no configuration value can appear. Every file read is an indexed file or a README inside the project,
through the existing path and size checks. Quoted text is repository text, as any explore answer is; it
is cut to one line and labelled with its file.

## Where the code goes

| File | Purpose |
|---|---|
| `src/graph/module-map.ts` | Folder naming, default view and link counts, moved from `src/ui-server/api/map.ts` |
| `src/graph/entry-files.ts` | Files that run something, moved from `src/ui-server/api/entrypoints.ts` |
| `src/graph/project-map.ts` | Puts the map's facts together: folders, descriptions, links, starts |
| `src/search/broad-question.ts` | Decides whether a question is broad; no index access except rule 4 |
| `src/mcp/explore-map.ts` | Writes the text and keeps it within budget |
| `src/mcp/tools.ts` | One check in `handleExplore`, after paths are pinned and before the other answers |

The viewer's two endpoints call the moved code and must return the same data as now. The map is kept in
memory until the index changes. It applies whatever explore cap a host sets.

## How it will be checked

- Tests first, for each part above, including a project with secrets in its configuration files.
- Broad questions: at least 60 phrasings that must get the map and 150 that must not, including
  near misses such as the table's.
- Unchanged answers: run several hundred non-broad questions on this build and on `44a7730b`, over at
  least three projects, and compare the text byte for byte.
- Read the map on at least three real projects of different sizes and languages, and check each claim
  against the code.
- Time a first and a repeated map on a large project while the machine is quiet. Target: under
  1 second and under 50 ms. If a large project misses it, the measured time is reported.
- Full test suite, then `npm run gate` alone. `expected.json` is not changed to pass.

## What is not known

- Whether the map saves money. It is unproven until compared with plain search on the same tasks, which
  needs approval because it costs money. It ships only if it wins.
- Whether agents ask explore broad questions often enough. The session instructions stay unchanged; the
  benchmark will show whether agents find the map by themselves.
- How well descriptions work in projects with few comments. Only this repository has been tried.
