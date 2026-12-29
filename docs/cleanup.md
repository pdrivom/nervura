# Keep worktrees and local indexes small

Run this from a checkout at the end of a task, or pass its path. The default preview changes no files. If you installed the plugin, replace `nervura` below with the full path to its `bin/nervura` executable.

```sh
nervura cleanup
nervura cleanup --base main --sizes
nervura cleanup --base origin/main --json
```

The worktree report covers one repository. The index report covers **all projects under this account**. Use `--sizes` to walk linked checkouts and see the three largest top-level directories in each. Sizes include ignored build outputs and dependencies, exclude Git metadata and symlinks, and count logical file bytes. Shared blocks, hard links and snapshots can make the space actually recovered smaller.

## Finish a checkout

1. Choose a base ref you trust. Nervura defaults to the local `main` and never fetches. A merged tip is an ancestor of that ref. A squash merge or rebase can leave the original tip outside the history.
2. Check that the task is finished and no editor, agent or build is still using the folder. Lock any checkout you intend to keep with `git worktree lock <path>`. Git cannot tell you that another agent has finished.
3. Review changes and ignored files with `git -C <path> status --short --ignored`. The report shows at most five ignored paths. Review the rest before acting. Git can delete ignored credentials, local data and build products together, even without force.
4. From another checkout, run `git worktree remove <path>` only for a finished worktree you have reviewed. This leaves the branch intact. For missing checkouts, inspect `git worktree prune --dry-run --verbose` before using `git worktree prune`. Leave registrations for offline drives alone.
5. Preview again, then run `nervura cleanup --prune-indexes` to remove eligible orphaned indexes.

Nervura never deletes a Git worktree, branch, dependency directory or ignored file. Treat locked, detached, dirty, unverified or unmerged checkouts as active until you establish otherwise. The report also avoids recommending the main checkout, current checkout and base branch for removal.

## Reclaim Nervura space

An index qualifies for pruning when its project path is missing, its parent is accessible, the folder matches the private index path and no lock file is present. Review moved or unmounted projects before pruning. Nervura also checks for these orphans when creating an index. A retained index may be in use or inaccessible.

For an existing checkout whose index you no longer want, use `nervura uninit <path>` and review the confirmation. The cleanup command leaves notes, decisions, history and session summaries alone. Rebuilding an index does not require deleting those memories.

## Agent reminder

With the Claude Code or Codex session hook enabled, startup and resume can add one short handoff reminder. It appears when the checkout volume has less than 5 GB available or Git lists at least three linked worktrees. It asks the agent to review disk use, finished checkouts and open or draft pull requests before handoff.

The hook reads free space and runs a bounded local worktree listing. It sends only counts and a fixed message into the session. It does not walk directories, contact GitHub, claim a PR is open, close PRs or delete files. A busy Git process can time out and skip the worktree signal. The complete review is available through `nervura cleanup`.

Set `NERVURA_CLEANUP_REMINDER=always` in the agent host environment for a reminder even below the worktree threshold with ample disk space. Set `NERVURA_CLEANUP_REMINDER=off` to silence it. Compact and clear events skip the reminder.
