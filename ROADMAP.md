# Roadmap

## Rules

- A change that claims to save tokens or money is measured against plain text search, on the same
  tasks, before it ships.
- Never hide a miss. Say when results are capped, stale or uncertain.
- Never block, remove or deny an agent's other tools. Earn use by being the better answer.
- No model calls in the background. Anything that runs unasked is deterministic and free.
- Nervura sends no code over the network. The host agent controls how it shares tool results and hook context. Keep private code out of this repository.

## Next

1. **Lessons learned.** Short notes on a symbol or the project, kept in the user's home folder and marked
   "check again" when the symbol changes. With prompt-matched project notes, caller notes, partial-pattern
   grep matching and plain-function disambiguation, Nervura tied a project file on 500 lessons (34 of 36) at
   17% lower cost ($0.0198 against $0.0239) and solved 20 of 24 official (24 of 24 corrected) at $0.0446 when
   joined with the code graph ([measured](docs/benchmarks/side-by-side.md)). On unasked learning, short local
   redacted `Stop` summaries in `~/.nervura/sessions` (no model calls, no project files) avoided 6 of 10
   mistakes at $0.0491 — up from 0 of 10, 1 short of our 7 of 10 rule, and still behind `agentmemory`
   (8 of 10). Notes remain written on purpose; session summaries redact secrets and strip code fences so
   private text is not stored raw or placed in repositories.
2. **Agents that search first.** On short tasks agents often use text search and never ask the graph.
   Ordering them to use a tool makes sessions dearer, so the answer has to be worth asking for.
3. **Long sessions and build speed.** With tighter outlines (`TARGET_CHARS=3000`), domain-first ranking and compact
   `→ name file:line` callee summaries, Nervura reached **$1.58** across 12-question Redis and ripgrep sessions
   (against Graphify $1.62, overlapping ranges, and earlier Nervura $1.79; [measured](docs/benchmarks/side-by-side.md))
   and **$0.269** on the 10 short tasks. Remaining gaps: ripgrep recall (97.9% median / 98.7% mean), SpannerCG's faster
   initial index builds (1.22–1.91× wall time on AC power), and bounded on-demand two-field calls. Then measure sessions
   that edit code, a second model, and Codex.
4. **Windows.** The engine has Windows code from CodeGraph, but the plugin's launcher is macOS and Linux only. <!-- rebrand-keep -->

## Open release work

- Release with [`.github/workflows/release.yml`](.github/workflows/release.yml), as [BUNDLING.md](BUNDLING.md#release-the-plugin) says. Releases up to 0.1.6 were built by hand and have no provenance.
- Measure history search, decisions and automatic recall against plain text search. They shipped in 0.1.3 to 0.1.5 without it.
- Have that workflow publish a patch release when a security update that ships in the bundle is merged. Until then such a fix
  reaches `main` by itself, but users only with the next release.
- Make a tool call through the plugin in Codex and in Antigravity, signed in.
- Check the name for trademark conflicts.
