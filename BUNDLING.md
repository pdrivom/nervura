# Distribution: self-contained bundles

Nervura ships only as a plugin for Claude Code, Codex and Antigravity. The plugin uses the bundle built here. The runtime archives are distributed through GitHub Releases.

Nervura ships a **vendored Node runtime** alongside the app. Because Node 22.13+
has a built-in real SQLite (`node:sqlite`, with WAL + FTS5), bundling Node means:

- **No native build** — `better-sqlite3` is gone, so there are zero native addons
  to compile or rebuild.
- **No wasm fallback** — and therefore no more `database is locked` (issue #238).
- **No Node-version dependence** — the app always runs on the bundled Node,
  whatever the user has (or doesn't have) installed.

## What's in a bundle

Built by [`scripts/build-bundle.sh`](scripts/build-bundle.sh) — one archive per
platform, identical recipe (only the Node download differs):

```
nervura-<target>/
  LICENSE, NOTICE.md, NODE-LICENSE, THIRD_PARTY_NOTICES.txt
  node | node.exe          # official Node runtime for <target>
  lib/
    dist/                  # compiled app (+ tree-sitter .wasm grammars, schema.sql)
    node_modules/          # production deps only (pure JS / wasm — portable)
  bin/
    nervura | nervura.cmd   # launcher → runs the bundled Node with the app
```

Targets: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`,
`win32-arm64`. Unix targets produce `.tar.gz` (shell launcher); Windows produces
`.zip` (`node.exe` + a `.cmd` launcher).

```bash
scripts/build-bundle.sh linux-x64            # -> release/nervura-linux-x64.tar.gz
scripts/build-bundle.sh win32-x64            # -> release/nervura-win32-x64.zip
```

The Node runtime is the official nodejs.org release named in
[`runtime/Dockerfile`](runtime/Dockerfile) (or by the script's second argument).
Dependabot updates that file. The download is refused
unless it matches the SHA-256 listed in that release's `SHASUMS256.txt`.

Because dropping better-sqlite3 left **zero native addons**, building a bundle is
pure file-packaging — **any** target builds on **any** OS. Cross-compilation isn't a concern; only *run-testing* a
bundle needs the target platform (or emulation, e.g. `docker run --platform
linux/amd64`).

## Private installation

Use the original archives that match `plugin/runtime.sha256`. To test a local build, work in a separate checkout, build with a new version, and regenerate the pins with `(cd release && shasum -a 256 nervura-*.tar.gz) > plugin/runtime.sha256`. Never commit those pins. Keep the offline copy outside the checkout so it cannot change the contents of later builds.

```sh
# Run from the repository root. Choose the target machine's platform.
target=darwin-arm64
dest="$(mktemp -d)"
(cd release && grep "  nervura-$target.tar.gz$" ../plugin/runtime.sha256 | shasum -a 256 -c -) &&
  cp -R .agents .claude-plugin plugin "$dest/" &&
  mkdir -p "$dest/plugin/runtime" &&
  cp "release/nervura-$target.tar.gz" "$dest/plugin/runtime/" &&
  echo "Offline marketplace ready in $dest"
```

Move the folder to a permanent location before following [Quick start](README.md#quick-start). Its runtime is verified before extraction. No GitHub token or release is needed. The installer reuses a runtime of the same version, so test fresh installs with a clean home directory.

For the Antigravity desktop app, [copy the complete plugin folder](README.md#antigravity) from this offline package, including `runtime/`. For the Antigravity CLI, open a terminal in the permanent folder containing `plugin/` and run

```sh
agy plugin install ./plugin
agy plugin list --json
```

Check that `nervura` is enabled, then [set up the target project](README.md#antigravity) in a new session. The offline archive stays inside `plugin/runtime/`.

## Release checks

Review [third-party notices](THIRD_PARTY_NOTICES.txt) against the lockfiles and the grammar inventory whenever dependencies change. The build copies the licence from the verified Node archive. Check the four notice files inside every archive, and verify that the two npm fallback grammars are present.

Keep repository visibility unchanged during a release. When the repository plan allows it, require a pull request on `main`, block force pushes and deletion, and enable private vulnerability reporting. Verify the reporting link from a non-maintainer account before announcing a public launch.

## Release the plugin

When no offline archive is present, the launcher in [`plugin/`](plugin) downloads the archive for the
user's platform from the GitHub release `v<version>` and runs it only if its SHA-256 matches
`plugin/runtime.sha256`. While that file is empty, the launcher refuses to run.

1. On a branch named `release/v<version>`, cut from `main`, set the same version in `package.json`,
   `package-lock.json`, `ui/package.json`, `codegraph-kernel/Cargo.toml` and `Cargo.lock`, `plugin/plugin.json`,
   `plugin/.claude-plugin/plugin.json` and `plugin/.codex-plugin/plugin.json`. Name the version in
   `CHANGELOG.md`. Run `npm test` and `npm run gate`, then push the branch.
   That starts the [macOS tests](.github/workflows/macos.yml), which no pull request runs: wait for them to pass.
2. Run the [Release workflow](.github/workflows/release.yml) on that branch. It builds the four bundles, runs each
   one on its own platform, attests their provenance, pins their SHA-256 on the branch, tags that commit and
   leaves a draft release. The launcher does not support Windows.
3. Open the pull request from the link in the run's summary. Open it yourself and after the run: GitHub starts no
   checks for a commit a workflow pushed.
4. When the checks pass, publish the draft, then merge at once with a merge commit. In that order `main` never
   names a runtime nobody can download yet. A squash would leave the tag outside `main`.

Never build an archive by hand for a release: it has no provenance, and building again gives a different SHA-256.
Check one with `gh attestation verify nervura-linux-x64.tar.gz --repo pdrivom/nervura`. Releases up to 0.1.6 were
built by hand and have none.

To test an unreleased bundle, set `NERVURA_DOWNLOAD_BASE` to a `file://` URL of the `release` folder.
