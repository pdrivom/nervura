#!/usr/bin/env bash
#
# Run a finished bundle on the platform it is for: version, native parser, and a
# small project indexed and asked about. Uses a throwaway home folder.
#
# Usage: scripts/smoke-bundle.sh <nervura-<target>.tar.gz> <expected version>
set -euo pipefail

ARCHIVE="${1:?usage: smoke-bundle.sh <archive> <version>}"
VERSION="${2:?usage: smoke-bundle.sh <archive> <version>}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail() { echo "[smoke] error: $*" >&2; exit 1; }

mkdir "$WORK/home" "$WORK/project"
tar -xzf "$ARCHIVE" -C "$WORK"
BIN="$WORK/$(basename "$ARCHIVE" .tar.gz)/bin/nervura"
run() { (cd "$WORK/project" && HOME="$WORK/home" "$BIN" "$@"); }

got="$(run --version)"
[ "$got" = "$VERSION" ] || fail "the bundle reports version '$got', expected '$VERSION'"

git init -q "$WORK/project"
printf 'export function parseToken(t: string) { return t.trim(); }\nexport function login(t: string) { return parseToken(t); }\n' > "$WORK/project/a.ts"
# A kernel that cannot load is skipped in silence, so ask for the reason.
log="$(CODEGRAPH_KERNEL_DEBUG=1 run init --yes . 2>&1)" || fail "init failed: $log"
case "$log" in *'[codegraph-kernel] loaded '*) ;; *) fail "the native parser did not load: $log" ;; esac
callers="$(run callers parseToken)"
case "$callers" in *login*) ;; *) fail "callers of parseToken lack login: $callers" ;; esac
run uninstall --yes >/dev/null
echo "[smoke] $(basename "$ARCHIVE") works"
