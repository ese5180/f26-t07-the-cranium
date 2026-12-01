#!/usr/bin/env bash
#
# Tests scripts/ci/local-ci.sh's reuse of earlier passes in a temporary repository, whose host tests are a
# stand-in Makefile that counts its runs outside the repository: a pass is kept, and reused while the job's
# inputs stay the same; a change outside them keeps it reused; a change inside them, an uncommitted file, a
# failure and --whole each run the job again; a moved file is handed under both its names; a change to the
# script itself, another compiler and another base run it again; a job's note, log and memory table are kept
# with its pass, and a reuse names the log and copies the table, also once the pass's run folder is gone; two
# commits are named in one status; a job that leaves a file in the tree keeps nothing. No real build runs.
# Not tested here: that lint's key includes HEAD (its secret scan reads the history), which needs lint's tools.
# local-ci runs it in its lint job.
#
#   scripts/tests/local-ci-reuse-test.sh

set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ci" && pwd)/local-ci.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
REPO="$WORK/repo"
# One line per run of the stand-in host tests, with what local-ci handed them; while FAIL exists, they fail.
COUNT="$WORK/runs"
FAIL="$WORK/fail"
fails=0
checks=0

check() { # description, output, text, want (yes|no)
  local got=no
  checks=$((checks + 1))
  if grep -qF -- "$3" <<< "$2"; then got=yes; fi
  if [ "$got" != "$4" ]; then
    echo "FAIL: $1 (wanted '$3' to be present: $4)"
    fails=$((fails + 1))
  fi
}

same() { # description, got, want
  checks=$((checks + 1))
  if [ "$2" != "$3" ]; then
    echo "FAIL: $1 (got '$2', wanted '$3')"
    fails=$((fails + 1))
  fi
}

g() { git -C "$REPO" "$@"; }

commit() { # file, content
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%s\n' "$2" >> "$REPO/$1"
  g add "$1"
  g commit -q -m "Change $1"
}

runs() { wc -l < "$COUNT" | tr -d ' '; }

kept() {
  local dir="$REPO/.local-ci/cache/passes/host-tests"
  if [ -d "$dir" ]; then find "$dir" -maxdepth 1 -type f ! -name '.*' | wc -l | tr -d ' '; else echo 0; fi
}

files() { (cd "$REPO" && find . -path ./.git -prune -o -print | sort); }

# local-ci in the repository, without a memory gate: its output in OUT, its exit status in STATUS.
ci() {
  STATUS=0
  OUT="$(CRANIUM_HEAVY=off "$REPO/scripts/ci/local-ci.sh" "$@" 2>&1)" || STATUS=$?
}

mkdir -p "$REPO/scripts/ci" "$REPO/scripts/firmware" "$REPO/firmware/tests/host"
git init -q -b main "$REPO"
g config user.email t@example.com
g config user.name t
g config commit.gpgsign false
# The script finds its repository from its own place, so a copy sits in the temporary one.
cp "$SCRIPT" "$REPO/scripts/ci/local-ci.sh"
printf '/.local-ci/\n' > "$REPO/.gitignore"
printf 'NCS_VERSION=v3.4.0\n' > "$REPO/scripts/firmware/build.sh"
printf 'all:\n\t@echo "run whole=$$LOCALCI_WHOLE changed=$$(xargs < "$$LOCALCI_CHANGED")" >> "%s"\n\t@test ! -f "%s"\n' \
  "$COUNT" "$FAIL" > "$REPO/firmware/tests/host/Makefile"
printf '#!/bin/sh\nmkdir -p "$1/zephyr"\n' > "$REPO/firmware/tests/fetch-sdk-files.sh"
chmod +x "$REPO/scripts/ci/local-ci.sh" "$REPO/firmware/tests/fetch-sdk-files.sh"
# A stand-in for the cloud tests: counts its runs and writes a note, as cloud-tests.sh does.
CLOUD="$WORK/cloud-runs"
DIRTY="$WORK/dirty"
: > "$CLOUD"
mkdir -p "$REPO/cloud/api/src"
printf 'export const x = 1;\n' > "$REPO/cloud/api/src/x.mjs"
printf '/cloud/api/src/versions.json\n' >> "$REPO/.gitignore"
printf '#!/bin/sh\necho "cloud whole=$LOCALCI_WHOLE" >> "%s"\necho "3 of 9 test files" > "$LOCALCI_RUN_DIR/cloud-tests.note"\n' \
  "$CLOUD" > "$REPO/scripts/ci/cloud-tests.sh"
chmod +x "$REPO/scripts/ci/cloud-tests.sh"
printf '\t@if [ -f "%s" ]; then touch "%s/made-by-the-job.txt"; fi\n' "$DIRTY" "$REPO" >> "$REPO/firmware/tests/host/Makefile"
# A memory table in the run's folder, as a firmware build writes one.
printf '\t@echo "| app | 1 KB free |" > "$$LOCALCI_RUN_DIR/host-tests-memory.md"\n' >> "$REPO/firmware/tests/host/Makefile"
: > "$COUNT"
g add -A
g commit -q -m Base
g update-ref refs/remotes/origin/main HEAD
commit firmware/app/main.c one
first="$(g rev-parse --short=8 HEAD)"

# The first run runs the tests, hands them the changed files, and keeps the pass.
ci --job host-tests
same "the first run passes" "$STATUS" 0
same "the first run runs the tests" "$(runs)" 1
same "the first pass is kept" "$(kept)" 1
check "a clean tree reuses" "$OUT" "Reuse: on" yes
same "the job is handed its changed files, not whole" "$(tail -n 1 "$COUNT")" "run whole=0 changed=firmware/app/main.c"

# The same inputs again: reused, with the commit in the output and in the status.
ci --job host-tests
same "the second run passes" "$STATUS" 0
same "the second run does not run the tests" "$(runs)" 1
check "the output names the pass" "$OUT" "reused: passed on $first" yes
check "the total counts it" "$OUT" "1 passed (1 reused), 0 failed" yes
check "the status names it" "$(tail -n 1 "$REPO/.local-ci/latest/summary.txt")" \
  "Status: success: 1 passed (1 reused from $first: host-tests)" yes

# The pass keeps its log and memory table: a reuse names the log and copies the table into its run, also once
# the folder of the run that passed is gone (only twenty runs stay).
find "$REPO/.local-ci/runs" -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
ci --job host-tests
same "a reuse after the runs are gone does not run the tests" "$(runs)" 1
kept_log="$(sed -n 's/^Its log, kept with the pass: //p' "$REPO/.local-ci/latest/host-tests.log")"
same "the reused log names a kept log that is there" "$([ -n "$kept_log" ] && [ -f "$REPO/$kept_log" ] && echo yes)" yes
check "the kept log is a run's log" "$(cat "$REPO/$kept_log" 2> /dev/null)" "local-ci: Host tests" yes
check "of the run that passed, not of a reuse" "$(cat "$REPO/$kept_log" 2> /dev/null)" "Reused, not run" no
same "the memory table is copied into the run" "$(cat "$REPO/.local-ci/latest/host-tests-memory.md" 2> /dev/null)" \
  "| app | 1 KB free |"

# --list says so, and makes no file.
before="$(files)"
ci --list --job host-tests
same "--list makes no file" "$(files)" "$before"
check "--list shows the reuse" "$OUT" "reuse  passed on $first with the same inputs" yes

# A change outside the job's inputs: still the first pass.
commit docs/notes.md one
ci --job host-tests
same "a docs change does not run the tests" "$(runs)" 1
check "a docs change reuses the first pass" "$OUT" "reused: passed on $first" yes

# A change inside them: run again (and LOCALCI_WHOLE is never taken from outside).
commit firmware/app/main.c two
OUT="$(LOCALCI_WHOLE=1 CRANIUM_HEAVY=off "$REPO/scripts/ci/local-ci.sh" --job host-tests 2>&1)" || true
same "a firmware change runs the tests" "$(runs)" 2
same "its pass is kept" "$(kept)" 2
same "LOCALCI_WHOLE from outside is not taken" "$(tail -n 1 "$COUNT")" "run whole=0 changed=firmware/app/main.c"

# An untracked file: run, and nothing kept.
printf 'x\n' > "$REPO/untracked.txt"
ci --job host-tests
same "an untracked file runs the tests" "$(runs)" 3
same "an untracked file keeps nothing" "$(kept)" 2
check "it says why" "$OUT" "Reuse: off (uncommitted changes: untracked.txt)" yes
rm "$REPO/untracked.txt"

# An untracked file stays seen when git is set not to show them.
g config status.showUntrackedFiles no
printf 'x\n' > "$REPO/untracked.txt"
before_kept="$(kept)"
ci --job host-tests
check "a hidden untracked file still turns reuse off" "$OUT" "Reuse: off (uncommitted changes: untracked.txt)" yes
same "so the tests run" "$(runs)" 4
same "and keeps nothing" "$(kept)" "$before_kept"
rm "$REPO/untracked.txt"
g config --unset status.showUntrackedFiles

# A failure is never kept: the next run runs again.
commit firmware/app/main.c three
touch "$FAIL"
ci --job host-tests
same "a failing run fails" "$STATUS" 1
same "a failing run runs the tests" "$(runs)" 5
same "a failure keeps nothing" "$(kept)" 2
rm "$FAIL"
ci --job host-tests
same "after a failure the tests run again" "$(runs)" 6
same "and pass" "$STATUS" 0
same "and that pass is kept" "$(kept)" 3

# --whole runs the job whole, with nothing reused; --all reuses nothing either.
ci --job host-tests --whole
same "--whole runs the tests" "$(runs)" 7
check "--whole says so" "$OUT" "Reuse: off (--whole)" yes
check "--whole is in the status line" "$OUT" "(chosen, whole, " yes
same "--whole hands the job LOCALCI_WHOLE=1" "$(tail -n 1 "$COUNT" | cut -d' ' -f2)" "whole=1"
ci --list --all
check "--all says so" "$OUT" "Reuse: off (--all)" yes
check "--all lists no reuse" "$OUT" "reuse  passed on" no

# A moved file is handed to the job under both its names, so that what read the old one is reached too.
g update-ref refs/remotes/origin/main HEAD
g mv firmware/app/main.c firmware/app/moved.c
g commit -q -m "Move firmware/app/main.c"
ci --job host-tests
same "a moved file runs the tests" "$(runs)" 8
same "a moved file is handed under both its names" "$(tail -n 1 "$COUNT")" \
  "run whole=0 changed=firmware/app/main.c firmware/app/moved.c"

# This script changed on main, the branch's changes the same: its passes no longer stand.
ci --job host-tests
same "the move's pass is reused" "$(runs)" 8
g checkout -q -b runner refs/remotes/origin/main
printf '# changed\n' >> "$REPO/scripts/ci/local-ci.sh"
g commit -q -am "Change the runner"
g update-ref refs/remotes/origin/main HEAD
g checkout -q main
g rebase -q runner
ci --job host-tests
same "a change to this script on main runs the tests again" "$(runs)" 9

# Another C compiler, nothing else changed: the host tests run again.
mkdir -p "$WORK/bin"
printf '#!/bin/sh\necho "cc 99.0 (a stand-in)"\n' > "$WORK/bin/cc"
chmod +x "$WORK/bin/cc"
PATH="$WORK/bin:$PATH" ci --job host-tests
same "another compiler runs the tests again" "$(runs)" 10

# The same tree against another base, which changes other inputs of the job: run again.
ci --job host-tests --base "$(g rev-list --max-parents=0 HEAD)"
same "another set of changed inputs runs the tests again" "$(runs)" 11

if command -v node > /dev/null && command -v npx > /dev/null; then
# A job's own note goes into the summary, and stays with its pass.
cloud_runs() { wc -l < "$CLOUD" | tr -d ' '; }
ci --job cloud-tests
same "the cloud tests run" "$(cloud_runs)" 1
check "the summary has their note" "$OUT" "3 of 9 test files" yes
ci --job cloud-tests
same "their pass is reused" "$(cloud_runs)" 1
check "the reused pass keeps its note" "$OUT" "; 3 of 9 test files" yes

# An ignored file they read changed: they run again.
printf '{"v":2}\n' > "$REPO/cloud/api/src/versions.json"
ci --job cloud-tests
same "a changed generated file runs the cloud tests again" "$(cloud_runs)" 2

# Node's configuration at the root is one of their inputs too, though no path of theirs takes it.
commit package.json '{ "type": "commonjs" }'
ci --job cloud-tests
same "a root package.json runs the cloud tests again" "$(cloud_runs)" 3

# Passes of two commits: the status names each commit with its jobs.
commit firmware/app/moved.c three
ci --job host-tests
h="$(g rev-parse --short=8 HEAD)"
commit cloud/api/src/x.mjs two
ci --job cloud-tests
c="$(g rev-parse --short=8 HEAD)"
commit notes.txt one
ci --job host-tests --job cloud-tests
check "the status names both commits" "$(tail -n 1 "$REPO/.local-ci/latest/summary.txt")" \
  "2 passed (2 reused from $h: host-tests; $c: cloud-tests)" yes
fi

# A job that leaves a file in the tree keeps no pass, and the status says why.
commit firmware/app/moved.c four
before_kept="$(kept)"
touch "$DIRTY"
ci --job host-tests
same "a job that changes the tree keeps nothing" "$(kept)" "$before_kept"
check "and the status says so" "$(tail -n 1 "$REPO/.local-ci/latest/summary.txt")" "Status: error: the run changed files in the tree" yes
rm -f "$DIRTY" "$REPO/made-by-the-job.txt"

echo "$((checks - fails)) of $checks checks passed"
[ "$fails" = 0 ]
