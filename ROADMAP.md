# Roadmap

## Rules

- A change that claims to save tokens or money is measured against plain text search, on the same
  tasks, before it ships.
- Never hide a miss. Say when results are capped, stale or uncertain.
- Never block, remove or deny an agent's other tools. Earn use by being the better answer.
- No model calls in the background. Anything that runs unasked is deterministic and free.
- Nothing about a user's code leaves their machine, and no private code enters this repository.

## Next

1. **Lessons learned.** Markdown notes in the user's own repository, tied to symbols, reviewed like code,
   and marked "check again" when the symbol changes. We found no public measurement showing that such
   notes help an agent, so a small one must show it before this ships.
2. **Agents that search first.** On short tasks agents often use text search and never ask the graph.
   Ordering them to use a tool makes sessions dearer, so the answer has to be worth asking for.
3. **Windows.** The engine has Windows code from CodeGraph, but the plugin's launcher is macOS and Linux only. <!-- rebrand-keep -->

## Before the first release

- Add a release workflow that compiles the Rust parser for each platform. Bundles built without it work, but index more slowly.
- Have that workflow publish a patch release when a security update that ships in the bundle is merged. Until then such a fix
  reaches `main` by itself, but users only with the next release.
- Build and pin the four archives, following [BUNDLING.md](BUNDLING.md).
- Make a tool call through the plugin in Codex and in Antigravity, signed in.
- Check the name for trademark conflicts.
