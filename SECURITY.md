# Security

## Report a problem

While the repository is private, contact the maintainer directly through the channel that provided your build. When GitHub private reporting is available, use [a private report](https://github.com/pdrivom/nervura/security/advisories/new), not a public issue. Say what an attacker controls and what they gain. A small example repository helps most.

## What Nervura protects against

Nervura reads repositories you may not trust. The content of a repository must not be able to:

- run a program, including through its git configuration
- write or read outside the project and Nervura's own folder in your home
- show the values of configuration keys in an answer
- supply or change the index: it is kept in your home, never in the project, and an index folder found in a project is ignored

Another user of the computer must not reach your index or the background process. The plugin runs only the release whose SHA-256 it carries.

After an agent's grep in Claude Code or Codex, a hook runs `nervura grep-hook`. It reads that one tool call and the index, opened read-only, and checks the project's files that are named in either, and, when the command changes folder, whether the printed paths exist from each. It adds names, paths and line numbers to the conversation, never a line of a file. It downloads nothing, changes no file of yours (SQLite may put its two helper files beside the index), and gives up after about a second, or 3 seconds when a session starts or where you keep notes; the host stops it after 5. `CODEGRAPH_NO_GREP_HOOK=1` turns it off.

The same hook delivers the notes you or an agent wrote with `nervura note`, after a search, after a file read and when a session starts. They are kept in `~/.nervura/notes`, readable by your account only, and a file or symlink another account could write to is ignored. A repository cannot bring notes: none are read from a project, and a folder that only claims to be a worktree of another repository gets none of its notes. Notes belong to a folder on this computer: they outlive its index, and a new repository in the same place gets them until you remove them. They also come with the answers of `nervura explore`. For a note it is about to add, the hook also reads the end of the session's own record, to see whether the session already has it. A note is shown as one quoted line, labelled as information. It is still text an agent reads, and an agent that a hostile file has misled could write one, so look through `nervura note list` if something seems off.

Additional hook events stay local and make no model calls:

- **`UserPromptSubmit` (`grep-hook prompt`):** reads the prompt and the tail of the session transcript to skip items already shown, then checks matching unshown project notes and past session summaries for the repository. It writes nothing.
- **`Stop` (`grep-hook stop`, Claude Code only):** keeps a short summary of the session's first user prompt and final reply in `~/.nervura/sessions` (at most 20 per repository, private to your account, symlinks and group/world-writable stores refused). Fenced code blocks and common credential patterns are stripped before saving. The file stays local, but excerpts can enter the agent conversation and reach its model provider. `nervura uninstall` removes it.
- **`SessionStart` on `compact` (`grep-hook session`):** reads the tail of the session transcript to list the symbol names, paths and line ranges already opened earlier in that session. It writes nothing.

An answer contains source code from the repository. Text in that code can try to instruct your agent, as it can when the agent opens the file.

## Dependencies

Every change, and `main` every day, is scanned for known vulnerabilities in the npm packages, the Rust crates and the bundled Node.js. A security fix is proposed when its advisory appears and merged automatically once the full test suite passes. Other updates wait for a person, and all but Node.js also wait a week, because a hijacked release is mostly found within days. A fix to a GitHub Action also waits for a person.

The tree-sitter grammars built into this repository are not covered by a scanner and are updated by hand.
