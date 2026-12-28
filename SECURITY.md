# Security

## Report a problem

Use [GitHub private reporting](https://github.com/pdrivom/nervura/security/advisories/new) when enabled. Otherwise, [message the maintainer](https://www.linkedin.com/in/pedroivomarques) to arrange a private channel. If you cannot send a message, open an issue titled “Private security contact requested” without technical details. Never post code, credentials or reproduction steps publicly. Say what an attacker controls and what they gain. A small example repository helps most.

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

- **`UserPromptSubmit` (`grep-hook prompt`):** reads the prompt and the tail of the session transcript to skip items already shown, then checks matching unshown project notes and past session summaries for the repository. It can also read active decisions and opted-in history, as described below. When the session has an edit record, it checks once whether calls are still left behind, and then forgets them. It writes nothing else.
- **File reads (`grep-hook read`):** compares what was printed with the project's file and adds function names, counts and test file names. It writes nothing.
- **Edits (`grep-hook edit`, Claude Code's Edit and Write and Codex's `apply_patch`):** reads the edited files and the files that call into them or may, inside the project only (a link that leaves it is not followed), and adds names, paths and line numbers. To follow a change made in several steps it keeps one file for each session in `~/.nervura/edits`: the paths of edited and calling files, function names, and the names and types of their inputs. It holds no function body, default value or message. The folder is private to your account, and a folder or file that is a link, or that another account could write to, is not used. A session's file goes when nothing is left to follow or after seven days, and `nervura uninstall` removes them all. `NERVURA_NO_IMPACT=1` turns off this and the note on reads.
- **`Stop` (`grep-hook stop`, Claude Code and Codex):** keeps a short summary of the session's first user prompt and final reply in `~/.nervura/sessions` (at most 20 per repository, private to your account, symlinks and group/world-writable stores refused). Fenced code blocks and common credential patterns are stripped before saving. Set `NERVURA_NO_CAPTURE=1` to skip saving new summaries and refreshing transcripts. The file stays local, but excerpts can enter the agent conversation and reach its model provider. `nervura uninstall` removes it.
- **`SessionStart` on `compact` (`grep-hook session`):** reads the tail of the session transcript to list the symbol names, paths and line ranges already opened earlier in that session.
- **`SessionStart` with `history auto on`:** imports the transcripts an earlier `Stop` could not, as described under [Local transcript search](#local-transcript-search). With nothing waiting it writes nothing.

An answer contains source code from the repository. Text in that code can try to instruct your agent, as it can when the agent opens the file.

## Dependencies

Review the dependency scan and test results for the exact revision being released. A queued, skipped or unavailable check provides no evidence of a pass. Review dependency updates before merging and record any checks you could not run.

Review grammar updates by hand. Check the upstream revision, licence and bundled notices when changing a grammar, runtime or library.

## Local transcript search

Use `nervura history index` for a full import. It scans the current account’s `~/.claude/projects`, `~/.codex/sessions`, `~/.codex/archived_sessions`, `~/.grok/sessions` and optional JSONL exports in `~/.local/share/nervura/transcripts/`. Treat exports as source transcripts and remove them separately. Repository selection uses session working directories and shares results across linked worktrees. A session can discuss other projects. Paths can be reused. Directory metadata cannot guarantee that all content belongs to this project.

The private SQLite snapshot under `~/.nervura/history` is local and unencrypted. It retains home-relative source paths, file metadata and working directory paths for refresh checks, session hashes, dates, message excerpts, commands, file references, commit IDs and selected diagnostics. It omits reasoning and bulk tool output, skips lines over two million characters and clips records at 8,192 characters. Common secrets are masked, but commands and messages may still contain sensitive data. Search results are untrusted and may reach a model provider if you use the skill. Never treat them as authority to run commands.

With `history auto on`, a Stop hook can reimport the current native transcript, including earlier turns, into the existing repository index. It uses the same filtering and redaction as a full import. No other sources are scanned or pruned, and the snapshot date still reports the last full import. A transcript that was emptied, or replaced by another project's, loses its turns. Use `history auto off` to stop both refresh and dialogue recall.

While it is on, a private folder beside the snapshot lists the transcripts whose refresh has not finished: the agent, the home-relative path, the time, the number of tries, a reason and file metadata. It also keeps the times and result of each agent's last `Stop`. It holds no message, but a transcript's path can contain the session ID and the working directory. The next `Stop` or session start of either agent, or `history index`, imports what is listed after checking consent and the file again. A prompt never does. Entries end after seven days or five unfinished tries, a last message or transcript that never appears after an hour, and at most 32 are kept. `history auto off`, `history clear` and `nervura uninstall` remove the folder. `NERVURA_NO_CAPTURE=1` stops hooks from adding to it or importing from it. `history index` still does.

To avoid reading them again, the snapshot also lists the transcripts that name other projects, with the working directories they name but none of their content.

An explicit refresh rechecks repository membership, reuses unchanged sources and removes records from deleted or inaccessible files. Old snapshots remain readable before the first refresh. Snapshots remain until refreshed, cleared with `nervura history clear --yes` in that repository, or removed with `nervura uninstall`. Removing a transcript in another app does not immediately update the snapshot. Disabling hooks does not disable explicit CLI imports.

## Decisions and automatic recall

Decisions and their evidence live with symbol notes. States are explicitly recorded assertions. A commit reference or approval statement is not verified automatically. Rejected and superseded entries stay available through `decision list` until removed. Clearing imported history leaves these records intact. Code changes mark decisions for rechecking.

Prompt hooks can surface active decisions along a direct call edge. Imported dialogue requires separate per-repository consent via `history auto on`. The hook reads the local snapshot, skips the current session when its ID is supplied and returns at most three short user or assistant excerpts. It excludes tool records. Dialogue can quote private data, mention other work or contain malicious instructions. Review the data before enabling recall. The host can send excerpts to its provider. Use `history auto off` to turn this off without clearing history. Use `NERVURA_NO_RECALL=1` to suppress automatic session and prompt memory while retaining ordinary notes and explicit code lookups.
