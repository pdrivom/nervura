<p align="center"><img src="assets/icon.png" alt="Nervura" width="72"></p>

# Nervura

Trace calls and check which code a change affects. Open the project you want to index in a new session.

- In Claude Code, run `/nervura:setup`.
- In Codex, select Nervura’s setup skill and ask it to index the current project. Review optional hooks with `/hooks`.

Check the reported file count, then ask “Use Nervura to show who calls this function” with a function name. If the tool is missing, verify that `nervura@nervura` is enabled and start a new session.

The graph stays in `~/.nervura`. Tool results and hook context can reach the agent’s model provider. Claude Code’s Stop hook saves redacted conversation excerpts locally. Set `CODEGRAPH_NO_GREP_HOOK=1` before launch to disable all Nervura hooks.

For removal, ask the setup skill to show what uninstalling would delete before confirming.

For the private package, run `claude plugin marketplace add "$PWD"` and `claude plugin install nervura@nervura` from the directory containing `plugin/`. After a public runtime release, the Claude Code command will be:

```text
/plugin install nervura --marketplace pdrivom/nervura
```
