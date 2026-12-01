#!/usr/bin/env bash
#
# The cloud tests of local CI (the cloud-tests job of scripts/ci/local-ci.sh): Prettier 3.3.3, node --test in
# cloud/api, cloud/web and cloud/dev, then scripts/tests/cloud-test-select-test.sh. Given the changed files,
# Prettier checks only those and each suite runs only the test files the changes reach, as
# scripts/ci/cloud-test-select.mjs plans it (docs/ci.md, "Which cloud tests run"); without them, everything runs.
#
# Usage: scripts/ci/cloud-tests.sh [--plan]
#   --plan            print the plan and its note, and run nothing
#   LOCALCI_CHANGED   a file that lists the changed files, one per line, from the repository's root
#   LOCALCI_WHOLE=1   everything, as local-ci.sh --all or --whole (and as a missing or empty list)
#   LOCALCI_RUN_DIR   where the one-line note for the summary goes: cloud-tests.note

set -euo pipefail

SUITES="cloud/api cloud/web cloud/dev"

usage() { sed -n '3,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

step() {
  echo
  echo "==> $*"
}

plan_only=0
for arg in "$@"; do
  case "$arg" in
    --plan) plan_only=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "cloud-tests: unknown argument: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

list="${LOCALCI_CHANGED:-}"
case "$list" in "" | /*) ;; *) list="$PWD/$list" ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [ "${LOCALCI_WHOLE:-0}" = 1 ]; then
  plan="job whole --all or --whole"
elif [ -z "$list" ] || [ ! -s "$list" ]; then
  plan="job whole no list of the changed files"
elif ! plan="$(node scripts/ci/cloud-test-select.mjs < "$list")"; then
  echo "cloud-tests: the test selection failed, so everything runs" >&2
  plan="job whole the test selection failed"
fi

# The plan's first line of a kind ("prettier", or "suite cloud/web").
plan_line() {
  local line
  while IFS= read -r line; do
    case "$line" in "$1 "*)
      printf '%s\n' "$line"
      return
      ;;
    esac
  done <<< "$plan"
}

read -r _ job_mode job_why <<< "$(plan_line job)"
read -r _ prettier_mode prettier_count prettier_why <<< "$(plan_line prettier)"
if [ "$job_mode" != some ] || [ -z "$prettier_mode" ]; then prettier_mode=whole; fi

note() {
  local dir mode ran=0 all=0 _k _d n of _why files=files
  if [ "$job_mode" != some ]; then
    echo "whole: $job_why"
    return
  fi
  for dir in $SUITES; do
    read -r _k _d mode n of _why <<< "$(plan_line "suite $dir")"
    ran=$((ran + ${n:-0}))
    all=$((all + ${of:-0}))
  done
  [ "$prettier_count" != 1 ] || files="file"
  case "$prettier_mode" in
    some) echo "$ran of $all test files, Prettier given $prettier_count changed $files" ;;
    none) echo "$ran of $all test files, no file for Prettier" ;;
    *) echo "$ran of $all test files, Prettier on every file" ;;
  esac
}

if [ "$plan_only" = 1 ]; then
  printf '%s\n' "$plan"
  echo "note $(note)"
  exit 0
fi
if [ -n "${LOCALCI_RUN_DIR:-}" ] && [ -d "$LOCALCI_RUN_DIR" ]; then
  note | tr -d '|' > "$LOCALCI_RUN_DIR/cloud-tests.note"
fi

step "Formatting (Prettier 3.3.3, as ci.yml)"
files=()
while IFS= read -r line; do
  case "$line" in "check "*) files+=("${line#check }") ;; esac
done <<< "$plan"
if [ "$prettier_mode" = some ] && [ "${#files[@]}" -gt 0 ]; then
  echo "On the $prettier_count changed files, from $prettier_why"
  npx --yes prettier@3.3.3 --check --ignore-unknown -- "${files[@]}"
elif [ "$prettier_mode" = none ]; then
  echo "No changed file is left for Prettier to check."
else
  npx --yes prettier@3.3.3 --check .
fi

run_suite() { # title, folder
  local line _k _d mode n of why tests=()
  line="$(plan_line "suite $2")"
  read -r _k _d mode n of why <<< "$line"
  if [ "$job_mode" != some ] || [ -z "$line" ]; then mode=whole why="$job_why"; fi
  if [ "$mode" = some ]; then
    while IFS= read -r line; do
      case "$line" in "run $2 "*) tests+=("${line#"run $2 "}") ;; esac
    done <<< "$plan"
    [ "${#tests[@]}" -gt 0 ] || mode=whole
  fi
  case "$mode" in
    some)
      step "$1: $n of $of test files, from $why"
      (cd "$2" && node --test "${tests[@]}")
      ;;
    none)
      step "$1: no test file ($why)"
      ;;
    *)
      step "$1: every test file ($why)"
      (cd "$2" && node --test)
      ;;
  esac
}

run_suite API cloud/api
run_suite Website cloud/web
run_suite "Local preview" cloud/dev

step "Which test files a change reaches (scripts/tests/cloud-test-select-test.sh)"
bash scripts/tests/cloud-test-select-test.sh
