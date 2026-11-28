#!/usr/bin/env bash
#
# scripts/firmware/build.sh notes a release that is not built from prod (docs/release-flow.md): on the terminal,
# and in the notes it uploads with. This runs build.sh's prod_note against a repository of its own, with an origin
# on disk, so nothing here reaches GitHub, and checks that build.sh calls it right before the upload.
# It needs only git. scripts/ci/local-ci.sh runs it in its lint job.
#
#   scripts/tests/prod-note-test.sh

set -euo pipefail

BUILD="$(cd "$(dirname "${BASH_SOURCE[0]}")/../firmware" && pwd)/build.sh"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.org GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.org

failures=0
check() { # description, output, text, want (yes|no)
  local got=no
  if grep -qF -- "$3" <<< "$2"; then got=yes; fi
  if [ "$got" = "$4" ]; then
    echo "ok: $1"
  else
    echo "FAILED: $1 (wanted '$3' present: $4)" >&2
    sed 's/^/    | /' <<< "$2" >&2
    failures=$((failures + 1))
  fi
}

# build.sh's own function, as it is in the script.
definition="$(sed -n '/^prod_note() {$/,/^}$/p' "$BUILD")"
[ -n "$definition" ] || { echo "error: build.sh has no prod_note" >&2; exit 1; }
eval "$definition"
# The call, on the line before the upload, so a build that uploads always says it.
called="$(grep -A1 -x 'prod_note' "$BUILD" || true)"
check "build.sh calls prod_note right before it uploads" "$called" 'upload-to-console.sh" "$file" "$notes"' yes

# What the build prints, then the notes it would upload with.
REPO_DIR="$scratch/clone"
note() {
  (
    notes="Built by scripts/firmware/build.sh from commit abc1234"
    prod_note
    printf 'notes: %s\n' "$notes"
  )
}
g() { git -C "$REPO_DIR" "$@"; }
commit() {
  printf '%s\n' "$1" > "$REPO_DIR/file"
  g add file
  g commit -q -m "$1"
  g rev-parse HEAD
}

git init -q --bare -b main "$scratch/origin.git"
git clone -q "$scratch/origin.git" "$REPO_DIR" 2> /dev/null
one="$(commit one)"
g push -q origin HEAD:main HEAD:prod
two="$(commit two)"
g push -q origin HEAD:main
g update-ref -d refs/remotes/origin/prod

g switch -q --detach "$one"
out="$(note)"
check "prod's tip: no note" "$out" "Note:" no
check "prod's tip: the notes as they were" "$out" "notes: Built by scripts/firmware/build.sh from commit abc1234" yes
check "prod's tip: nothing added to the notes" "$out" "for a test on one board" no

g switch -q --detach "$two"
out="$(note)"
check "main ahead of prod: the note" "$out" "is not on prod. Deploy this release to a board only for a test" yes
check "main ahead of prod: in the notes" "$out" "commit abc1234; not on prod, for a test on one board" yes

g push -q origin "$two:prod"
out="$(note)"
check "once prod moved to it: no note" "$out" "Note:" no

# origin cannot be reached: the prod fetched last is compared.
three="$(commit three)"
g remote set-url origin "$scratch/gone.git"
out="$(note)"
check "no origin: the prod fetched last" "$out" "is not on the prod fetched last (prod could not be fetched from origin)" yes
check "no origin: in the notes" "$out" "; not on prod, for a test on one board" yes
g switch -q --detach "$two"
out="$(note)"
check "no origin, on the prod fetched last: no note" "$out" "Note:" no

# prod gone from origin: the same.
g remote set-url origin "$scratch/origin.git"
git -C "$scratch/origin.git" update-ref -d refs/heads/prod
g switch -q --detach "$three"
out="$(note)"
check "prod gone from origin: the prod fetched last" "$out" "is not on the prod fetched last" yes

# None ever fetched: it says that prod could not be checked.
g update-ref -d refs/remotes/origin/prod
out="$(note)"
check "no prod ever fetched: the note" "$out" "could not check whether" yes
check "no prod ever fetched: in the notes" "$out" "; not checked against prod, for a test on one board" yes

if [ "$failures" -ne 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "All checks passed."
