<p align="center"><img src="assets/icon.png" alt="Nervura" width="72"></p>

# Nervura

Trace calls and check which code a change affects. Open the project you want to index in a new session.

- In Claude Code, run `/nervura:setup`.
- In Codex, select Nervura’s setup skill and ask it to index the current project. Review optional hooks with `/hooks`.
- In Antigravity, select Nervura’s `setup` skill and ask it to index the current project.

## Install in Antigravity

- **Desktop app** — Copy this folder to `~/.gemini/config/plugins/nervura/` so that `plugin.json` sits directly inside `nervura/`. Check **Plugins → Installed** (or **Customizations** on earlier versions).
- **CLI** — From the folder containing `plugin/`, run `agy plugin install ./plugin`. Check `agy plugin list --json` for the two skills and the MCP server.

Choose one method, then start a new session in your project. See the [Antigravity quick start](https://github.com/pdrivom/nervura#antigravity) for a workspace-only install.

## Check setup

Check the reported file count, then ask “Use Nervura to show who calls this function” with a function name. If the tool is missing, verify that Nervura is enabled and start a new session.

The graph stays in `~/.nervura`. Tool results and hook context can reach the agent’s model provider. The Codex and Claude Code Stop hooks save redacted conversation excerpts locally. Set `CODEGRAPH_NO_GREP_HOOK=1` before launch to disable all Nervura hooks.

For removal, ask the setup skill to show what uninstalling would delete before confirming.

For the private package, run `claude plugin marketplace add "$PWD"` and `claude plugin install nervura@nervura` from the directory containing `plugin/`. For a private GitHub release, sign in with `gh auth login` first. To install directly in Claude Code, run

```text
/plugin install nervura --marketplace pdrivom/nervura
```

Use Nervura History in Codex or `/nervura:history` in Claude Code to search recent project summaries. Run setup once and review Stop capture with `/hooks` in Codex. Set `NERVURA_NO_CAPTURE=1` to disable new summaries and automatic transcript refreshes. For older conversations, explicitly request a [local import](https://github.com/pdrivom/nervura#search-earlier-work). Redaction can miss private text.

Ask the History skill for a session sketch or the decisions behind a function. Active decisions can appear on matching prompts. Automatic recall from imported conversations requires `history auto on` for the repository. This also lets Stop hooks refresh the current Claude Code or Codex transcript. See [recall controls](https://github.com/pdrivom/nervura#control-automatic-recall).

## A conversation is missing

Run `nervura history auto status` in the repository.

| It shows | What to do |
|---|---|
| `autoRecall` is `false` | Run `nervura history index` once, then `nervura history auto on`. |
| `hook` is `unknown` for an agent | No finished turn of that agent was seen. Approve the plugin's hooks in that agent, and check that `NERVURA_NO_CAPTURE` and `CODEGRAPH_NO_GREP_HOOK` are not set. Codex can ask again after an update. |
| `pending` is above 0 | It is imported at the next finished turn or session start. `nervura history index` does it now. |
| `source-missing` or `unsupported-location` | The agent saved no transcript, or saved it outside its usual folder. |
| `unsafe-input` | Another account could write to the transcript, or its path goes through a link. |
| `no-matching-dialogue` | The transcript has no conversation held in this repository. |
| `expired` | It could not be imported in time. Run `nervura history index`, unless `lastFullScan` is later than `lastResultAt`. |

Nervura cannot see whether a host approved its hooks, so `hookApproval` is always `unknown`.
