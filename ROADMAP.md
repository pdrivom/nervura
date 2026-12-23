# Roadmap

## Rules

- A change that claims to save tokens or money is measured against plain text search, on the same
  tasks, before it ships.
- Never hide a miss. Say when results are capped, stale or uncertain.
- Never block, remove or deny an agent's other tools. Earn use by being the better answer.
- No model calls in the background. Anything that runs unasked is deterministic and free.
- Nothing about a user's code leaves their machine, and no private code enters this repository.

## Next

1. **Token cost.** Cut the MCP instructions (about 11 KB of source today) to the few lines an agent
   needs. Return signatures and line references first, with bodies on request. Keep output order stable.
   Done when a repeatable benchmark costs no more than plain search on short tasks and less on long ones.
2. **Freshness.** In our tests, answers right after an edit were wrong, mostly without a warning, and
   right four seconds later. Done when an edited, renamed or deleted file is never answered from
   silently.
3. **Worktrees.** Seed a new worktree's index from a sibling. Copying one and syncing gave an identical
   graph for about 27 MB of new disk instead of 194 MB. Done when it is one command and tested.
4. **Lessons learned.** Markdown notes in the user's own repository, tied to symbols, reviewed like code,
   and marked "check again" when the symbol changes. On by default only if they are visible and easy to
   remove.

## Before the first release

- Own the npm names, preferably under a scope: the package, its `-ui` and every per-platform one. Until
  then `upgrade` refuses to run and the installer never installs from npm.
- Rename the remaining `codegraph` names, with a migration for existing indexes.
- Add a release workflow, and check the name for trademark conflicts.
