<p align="center"><img src="assets/icon.png" alt="Nervura" width="72"></p>

# Nervura

Trace calls and check which code a change affects. Open the project you want to index in a new session.

- In Claude Code, run `/nervura:setup`.
- In Codex, select Nervura’s setup skill and ask it to index the current project. Review optional hooks with `/hooks`.

Check the reported file count, then ask “Use Nervura to show who calls this function” with a function name. If the tool is missing, verify that `nervura@nervura` is enabled and start a new session.

The graph stays in `~/.nervura`. Tool results and hook context can reach the agent’s model provider. The Codex and Claude Code Stop hooks save redacted conversation excerpts locally. Set `CODEGRAPH_NO_GREP_HOOK=1` before launch to disable all Nervura hooks.

For removal, ask the setup skill to show what uninstalling would delete before confirming.

For the private package, run `claude plugin marketplace add "$PWD"` and `claude plugin install nervura@nervura` from the directory containing `plugin/`. For a private GitHub release, sign in with `gh auth login` first. To install directly in Claude Code, run

```text
/plugin install nervura --marketplace pdrivom/nervura
```

Use Nervura History in Codex or `/nervura:history` in Claude Code to search recent project summaries. Run setup once and review Stop capture with `/hooks` in Codex. Set `NERVURA_NO_CAPTURE=1` to disable new summaries and automatic transcript refreshes. For older conversations, explicitly request a [local import](https://github.com/pdrivom/nervura#search-earlier-work). Redaction can miss private text.

Ask the History skill for a session sketch or the decisions behind a function. Active decisions can appear on matching prompts. Automatic recall from imported conversations requires `history auto on` for the repository. This also lets Stop hooks refresh the current Claude Code or Codex transcript. See [recall controls](https://github.com/pdrivom/nervura#control-automatic-recall).
