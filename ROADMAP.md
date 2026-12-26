# Roadmap

## Rules

- A change that claims to save tokens or money is measured against plain text search, on the same
  tasks, before it ships.
- Never hide a miss. Say when results are capped, stale or uncertain.
- Never block, remove or deny an agent's other tools. Earn use by being the better answer.
- No model calls in the background. Anything that runs unasked is deterministic and free.
- Nothing about a user's code leaves their machine, and no private code enters this repository.

## Next

1. **Lessons learned.** Short notes on a symbol or the project, kept in the user's home folder and marked
   "check again" when the symbol changes. Against the same notes in a file every session loads, they
   avoided 66 mistakes of 66, the file 63, and cost about 5% more ([measured](docs/benchmarks/side-by-side.md)).
   That missed our own rule, which asked for a lower cost, and we kept them knowing it. Against other memory
   tools they are level with a project file and Claude Code's own memory; the lead over agentmemory and ECX
   may be chance. When nobody asks the agent to save, they do nothing; agentmemory does. Closing that gap
   comes next. The first version only said "1 note" in an answer, and agents that search and read files
   never saw it, so the text now comes with the search, the read or the start of the session.
   Notes are written on purpose. Memory taken from chat transcripts records guesses as facts, and
   transcripts hold private text that must not reach a repository.
2. **Agents that search first.** On short tasks agents often use text search and never ask the graph.
   Ordering them to use a tool makes sessions dearer, so the answer has to be worth asking for.
3. **Long sessions.** Over 12 questions in one session Nervura costs about 30% less than plain search, and
   Graphify about 10% less than Nervura ([measured](docs/benchmarks/side-by-side.md)). Nervura's first answers put more text
   into the conversation, so shorter ones come first. Then measure sessions that edit code, a second model, and Codex.
4. **Windows.** The engine has Windows code from CodeGraph, but the plugin's launcher is macOS and Linux only. <!-- rebrand-keep -->

## Before the first release

- Add a release workflow that compiles the Rust parser for each platform. Bundles built without it work, but index more slowly.
- Have that workflow publish a patch release when a security update that ships in the bundle is merged. Until then such a fix
  reaches `main` by itself, but users only with the next release.
- Build and pin the four archives, following [BUNDLING.md](BUNDLING.md).
- Make a tool call through the plugin in Codex and in Antigravity, signed in.
- Check the name for trademark conflicts.
