# Roadmap

## Rules

- A change that claims to save tokens or money is measured against plain text search, on the same
  tasks, before it ships.
- Never hide a miss. Say when results are capped, stale or uncertain.
- Never block, remove or deny an agent's other tools. Earn use by being the better answer.
- No model calls in the background. Anything that runs unasked is deterministic and free.
- Nervura sends no code over the network. The host agent controls how it shares tool results and hook context. Keep private code out of this repository.

## Next

Use the [local comparisons](docs/benchmarks/side-by-side.md) to decide what to improve. Keep the public comparison on the current build. Replace superseded scores and include misses, timeouts and untested cases.

1. **Caller coverage.** Check the additional file and caller pairs against source. Improve coverage of Rust test callers and Redis expiry flows. Keep uncertain references separate from confirmed calls.
2. **Token efficiency.** Compare complete answers on the same questions. Improve repeated questions where Graphify returns less text. Keep text search available. Measure tool calls and whole-session input separately when agent runs are available.
3. **Performance and size.** Measure the remaining cost of loading whole files and resolving inherited methods on Django. Reduce small-project startup on Elk and JavaScript scope checks on Excalidraw. Repeat cold builds on a dedicated machine. Keep the Svelte and Go leads while reducing peak memory on Elk and Go. Verify graph fingerprints, caller coverage and reply token counts on each run. Reduce peak memory relative to Graphify. Track compressed download, installed runtime, project index, CPU and peak memory separately. Keep checking the first answer after edits.
4. **Long-term memory.** Improve first-place ranking on ambiguous prompts and test unseen paraphrases beyond the English vocabulary, conflicting decisions, stale notes and handoffs between clients. Check whether an agent avoids a known mistake in at least seven of ten cases without being asked to save anything. Retrieving the right note alone cannot establish that.
5. **Windows.** The plugin launcher supports macOS and Linux. Add Windows coverage before shipping a Windows launcher.

## Open release work

- Release with [the workflow](.github/workflows/release.yml) following [the distribution guide](BUNDLING.md#release-the-plugin).
- Compare history search, decisions and automatic recall with plain text search on the same tasks.
- Have that workflow publish a patch release when a security update that ships in the bundle is merged. Until then such a fix
  reaches `main` by itself, but users only with the next release.
- Make a tool call through the plugin in Codex and in Antigravity, signed in.
- Check the name for trademark conflicts.
