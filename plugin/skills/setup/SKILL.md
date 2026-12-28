---
name: setup
description: Build the Nervura code graph for a project. Use only when the user asks to set up, index or remove Nervura, in a project or from the computer.
disable-model-invocation: true
---

# Set up Nervura in a project

The program is `bin/nervura` in this plugin's folder, two folders above this file.
In Claude Code that is `${CLAUDE_PLUGIN_ROOT}/bin/nervura`. In Codex and Antigravity, resolve the plugin root from this skill’s directory (`../..`). Quote both the executable and project paths. The first run checks the bundled archive or downloads about 60 MB. If verification fails, stop and request a matching package.

1. Find the project's root folder. If it is a home folder or holds several unrelated
   projects, ask the user which project they mean.
2. Run `<plugin>/bin/nervura init --yes <project>`. The graph goes into
   `~/.nervura/`, outside the project.
3. Run `<plugin>/bin/nervura status <project>` and tell the user how many files were
   indexed and any warning it prints.
4. Verify `nervura_explore` is available. If it is missing, report that the CLI succeeded but MCP needs a new session.

After that the graph updates itself on every edit, and new git worktrees of the project
start from a copy of it. No further command is needed.

To remove it from one project, run `<plugin>/bin/nervura uninit --force <project>`.

To remove it from the computer:

1. Run `<plugin>/bin/nervura uninstall`. Without `--yes` it deletes nothing and lists
   the projects whose graphs would go and how many notes go with them, which cannot be
   rebuilt. Show the user that and ask them to confirm.
2. Run `<plugin>/bin/nervura uninstall --yes`.
3. Give the user the command it prints for removing the plugin from this app. Until they
   run it, the next session reinstalls the runtime.
