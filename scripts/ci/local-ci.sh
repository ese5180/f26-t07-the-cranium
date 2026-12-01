#!/usr/bin/env bash
#
# Local CI: the checks that GitHub Actions ran for this repository, run on your own computer instead.
# GitHub Actions is off for this repository (docs/ci.md, "Local CI (GitHub Actions is off)").
#
#   scripts/ci/local-ci.sh                 the jobs that the changes against origin/main call for
#   scripts/ci/local-ci.sh --all           every job, each whole
#   scripts/ci/local-ci.sh --job NAME      that job only; repeat it for more ("firmware" is all three builds)
#   scripts/ci/local-ci.sh --whole         the jobs, each whole: every cloud test, Prettier on every file, and
#                                          no earlier pass reused (with --job too)
#   scripts/ci/local-ci.sh --list          which jobs would run, and why, without running any
#   scripts/ci/local-ci.sh --doctor        what this computer can run, and what to install for the rest
#   scripts/ci/local-ci.sh --post          after the run, set the commit status "local-ci" on HEAD on GitHub
#   --base REF                             compare with REF instead of origin/main
#   --install-packages                     on Linux or Windows, also install the desktop app's package, start
#                                          it and remove it again, as the packaging workflows did
#
# A job that passed before on exactly the same inputs (its files as committed, this script, the tools'
# versions) is not run again: that pass is reused, and the summary and the status name its commit. Never
# with uncommitted changes, nor under --all or --whole. The passes are kept in .local-ci/cache/passes/.
#
# The jobs are those of .github/workflows/ci.yml, lint.yml, codeql.yml, cranium-mix.yml, firmware-image.yml,
# desktop-linux.yml and desktop-windows.yml, which this script only reads. Heavy jobs wait their turn
# through a memory gate: CRANIUM_HEAVY if set ("off" for none), else ~/cranium-work/heavy.sh if there,
# else scripts/ci/heavy.sh. Nothing here uploads, flashes or deploys anything.
#
# Exit status: 0 when no job failed (a skip is never counted as a pass, and is listed as a skip), 1 when a
# job failed, 2 when a job the changes call for could not run on this computer, 3 when --post could not
# post. Logs: .local-ci/runs/<time>-<commit>/, the newest also at .local-ci/latest (not in git).

set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SELF="$REPO/scripts/ci/local-ci.sh"
GH_REPO=ese5180/f26-t07-the-cranium
CI_DIR="$REPO/.local-ci"
CACHE="$CI_DIR/cache"
WORKFLOWS="$REPO/.github/workflows"
# The SDK version the firmware is built with, as scripts/firmware/build.sh pins it.
NCS_VERSION="$(sed -n 's/^NCS_VERSION=\(v[0-9][0-9.]*\)$/\1/p' "$REPO/scripts/firmware/build.sh")"
NCS_VERSION="${NCS_VERSION:-v3.4.0}"

JOBS="scan lint codeql host-tests python-tests closed-loop cloud-tests desktop-core android ios macos
  firmware-default firmware-no-bt firmware-pi cranium-mix firmware-image desktop-linux desktop-windows"

case "$(uname -s)" in
  Darwin) OS=macos ;;
  Linux) OS=linux ;;
  MINGW* | MSYS* | CYGWIN*) OS=windows ;;
  *) OS=other ;;
esac

die() {
  echo "local-ci: $*" >&2
  exit 2
}

usage() {
  sed -n '3,29p' "$SELF" | sed 's/^# \{0,1\}//'
}

# ---------------------------------------------------------------------------------------------------------
# The jobs: their names, workflows, the paths that call for them, and what they need.

job_title() {
  case "$1" in
    scan) echo "No private key in git" ;;
    lint) echo "Workflows, scripts and secrets" ;;
    codeql) echo "CodeQL" ;;
    host-tests) echo "Host tests" ;;
    python-tests) echo "Python tests" ;;
    closed-loop) echo "Closed-loop bench" ;;
    cloud-tests) echo "Cloud tests" ;;
    desktop-core) echo "Desktop app (core)" ;;
    android) echo "Android app" ;;
    ios) echo "iPhone app" ;;
    macos) echo "Mac app" ;;
    firmware-default) echo "Firmware (default)" ;;
    firmware-no-bt) echo "Firmware (no Bluetooth)" ;;
    firmware-pi) echo "Firmware (Pi delta updates)" ;;
    cranium-mix) echo "CRANIUM Mix host checks" ;;
    firmware-image) echo "Firmware build image" ;;
    desktop-linux) echo "Linux packages" ;;
    desktop-windows) echo "Windows installers" ;;
  esac
}

job_workflow() {
  case "$1" in
    lint) echo lint.yml ;;
    codeql) echo codeql.yml ;;
    cranium-mix) echo cranium-mix.yml ;;
    firmware-image) echo firmware-image.yml ;;
    desktop-linux) echo desktop-linux.yml ;;
    desktop-windows) echo desktop-windows.yml ;;
    *) echo ci.yml ;;
  esac
}

# The changed paths that call for a job (shell patterns, where * crosses folders). ci.yml itself has no
# path filters: these are the folders each job builds or reads, with the files its tests read from
# elsewhere (the cloud tests read apps/, firmware/, tools/, scripts/, docs/ and deploy-console.yml, and every
# app carries cloud/web's pages).
# The other workflows' filters are copied as they are.
job_paths() {
  local bundle="apps/shared/* apps/config/* cloud/web/* cloud/VERSION"
  local firmware="firmware/app/* firmware/netcore/* firmware/keys/* firmware/certs/* firmware/golden.json"
  firmware="$firmware tools/* scripts/firmware/build.sh"
  case "$1" in
    scan | lint | codeql) echo "*" ;;
    host-tests) echo "firmware/* .github/workflows/ci.yml" ;;
    # These Python tests exercise Pi and board-setup tooling. Track the Pi tools they consume
    # directly; a broad tools/* path ran Pi-only tests for unrelated firmware-budget changes.
    python-tests) echo "firmware/tests/host/pi_delta_harness.c firmware/tests/host/pi_delta_fakes.* firmware/tests/host/test_pi_*.c firmware/app/src/pi/* tools/provision_device.py tools/pi_delta_sim.py tools/pi_image.py tools/pi_os_sim.py scripts/board/* scripts/firmware/* scripts/tests/build-without-key-test.sh pi/* .github/workflows/ci.yml" ;;
    closed-loop) echo "closed-loop/* .github/workflows/ci.yml" ;;
    cloud-tests)
      echo "cloud/* apps/* firmware/* tools/* scripts/* binaries/golden/* docs/* .prettierrc* .prettierignore"
      echo ".github/workflows/ci.yml .github/workflows/deploy-console.yml"
      ;;
    # Customer pages run through their own browser tests; this Electron launch check is not
    # useful for a mobile-only bridge contract change and fails on machines without Electron.
    desktop-core) echo "apps/desktop/* apps/shared/pages.json apps/shared/help.json apps/shared/bundle-sample.json .github/workflows/ci.yml" ;;
    android) echo "apps/android/* $bundle .github/workflows/ci.yml" ;;
    ios) echo "apps/ios/* $bundle .github/workflows/ci.yml" ;;
    macos) echo "apps/macos/* $bundle .github/workflows/ci.yml" ;;
    firmware-default | firmware-no-bt) echo "$firmware .github/workflows/ci.yml" ;;
    # Pairing's authenticated identity exists only on the BLE path; no Pi build is part of this change.
    firmware-pi) echo "firmware/app/src/pi/* firmware/app/Kconfig* firmware/app/prj*.conf firmware/app/sysbuild.conf tools/pi* scripts/firmware/build.sh .github/workflows/ci.yml" ;;
    cranium-mix) echo "pi/cranium-mix/* .github/workflows/cranium-mix.yml" ;;
    firmware-image) echo "tools/firmware-image/* .github/workflows/firmware-image.yml" ;;
    desktop-linux | desktop-windows)
      echo "apps/desktop/* apps/shared/* apps/config/cranium.example.json cloud/web/src/*"
      echo "cloud/web/build-bundle.mjs cloud/VERSION .github/workflows/$1.yml"
      ;;
  esac
}

# Light jobs run at once; the rest go through the memory gate, one at a time.
job_heavy() {
  case "$1" in scan | lint) return 1 ;; esac
  return 0
}

# A skip of these never makes the run incomplete: CodeQL, the image and the packages were never checks
# of a pull request on Actions either (codeql.yml was, and needs a CLI of about a gigabyte), and the Mac
# app's job was allowed to fail.
job_optional() {
  case "$1" in codeql | firmware-image | desktop-linux | desktop-windows | macos) return 0 ;; esac
  return 1
}

# The Mac app's job had continue-on-error: a failure is shown and does not fail the run.
job_may_fail() {
  [ "$1" = macos ]
}

# The files a job reads besides those of its paths: with them, its inputs, which decide whether an earlier
# pass can stand for it (job_key). Patterns as in job_paths, which git takes as pathspecs too.
job_extra_inputs() {
  local firmware="firmware/app/* firmware/netcore/* firmware/keys/* firmware/certs/* firmware/golden.json tools/*"
  echo "scripts/ci/local-ci.sh"
  case "$1" in
    # The tests also read the rest of firmware/ (golden.json, README.md, the certificates), tools/, scripts/,
    # binaries/, and cloud/api/src/lib/shadow.mjs (test_board.py).
    python-tests) echo "firmware/* tools/* scripts/* binaries/* cloud/api/src/lib/shadow.mjs" ;;
    # pi-os.test.mjs reads pi/cranium_ota.py and setup.test.mjs binaries/cranium-1.14.5-0.signed.bin; Prettier
    # reads .editorconfig and prettier.config.*, and Node its configuration at the root.
    cloud-tests)
      echo "pi/* .editorconfig prettier.config.* binaries/cranium-1.14.5-0.signed.bin"
      echo "package.json package-lock.json .npmrc .nvmrc .node-version node.config.json"
      ;;
    # The desktop app's scripts take the pages from cloud/web/, apps/config/, apps/shared/ and
    # apps/write-dist-index.py.
    desktop-core | desktop-linux | desktop-windows)
      echo "apps/shared/* apps/config/* apps/write-dist-index.py cloud/web/* cloud/VERSION"
      ;;
    # The Mac app's project takes CraniumKit, scripts and a source file from apps/ios/.
    macos) echo "apps/ios/*" ;;
    # build.sh reads scripts/firmware/, cloud/api/verify-image.mjs and the test requirements, and takes the
    # version from binaries/ and ota-demo/. The Pi build is of the whole firmware, beyond the paths that call
    # for it.
    firmware-default | firmware-no-bt | firmware-pi)
      echo "$firmware scripts/firmware/* cloud/api/verify-image.mjs firmware/tests/requirements.txt binaries/* ota-demo/*"
      ;;
  esac
}

# ---------------------------------------------------------------------------------------------------------
# What this computer has. Found once, then handed to each job through the environment.

have() {
  command -v "$1" > /dev/null 2>&1
}

# "v3.4.0" for an SDK folder, from its nrf/VERSION, or nothing.
sdk_version_of() {
  [ -f "$1/nrf/VERSION" ] || return 0
  awk '$1 == "VERSION_MAJOR" { a = $3 } $1 == "VERSION_MINOR" { b = $3 } $1 == "PATCHLEVEL" { c = $3 }
    $1 == "EXTRAVERSION" { e = $3 } END { printf "v%s.%s.%s%s", a, b, c, (e == "" ? "" : "-" e) }' "$1/nrf/VERSION"
}

find_nrfutil() {
  local candidate
  for candidate in "${NRFUTIL:-}" "$HOME/.nrfutil/bin/nrfutil" "$(command -v nrfutil 2> /dev/null)"; do
    [ -n "$candidate" ] && [ -x "$candidate" ] && { echo "$candidate"; return 0; }
  done
  return 0
}

# The nRF Connect SDK of NCS_VERSION, into NCS: ZEPHYR_BASE's, NCS_DIR, nrfutil's install folder, then
# where nrfutil puts it on each system. One of another version is passed over, and named in SDK_NOTE.
find_ncs() {
  local install_dir="" candidate version
  NCS=""
  if [ -n "$NRFUTIL_BIN" ]; then
    install_dir="$("$NRFUTIL_BIN" sdk-manager config show 2> /dev/null | awk '$1 == "install-dir:" && $2 != "unset" { print $2; exit }')"
  fi
  for candidate in "${ZEPHYR_BASE:+$(dirname "$ZEPHYR_BASE")}" "${NCS_DIR:-}" \
    "${install_dir:+$install_dir/$NCS_VERSION}" "/opt/nordic/ncs/$NCS_VERSION" "$HOME/ncs/$NCS_VERSION" \
    "/c/ncs/$NCS_VERSION" "$HOME/ncs"; do
    [ -n "$candidate" ] && [ -d "$candidate/zephyr" ] || continue
    version="$(sdk_version_of "$candidate")"
    if [ -n "$version" ] && [ "$version" != "$NCS_VERSION" ]; then
      SDK_NOTE="${SDK_NOTE:+$SDK_NOTE; }$candidate is $version, not $NCS_VERSION"
      continue
    fi
    NCS="$(cd "$candidate" && pwd)"
    return 0
  done
  return 0
}

# The toolchain's python3 for NCS_VERSION, as nrfutil names it, else from the toolchains' index.
find_toolchain_python() {
  local dir index id
  if [ -n "$NRFUTIL_BIN" ]; then
    dir="$("$NRFUTIL_BIN" sdk-manager toolchain env --ncs-version "$NCS_VERSION" --as-script sh 2> /dev/null |
      sed -n 's/^export PATH=\([^:]*\):.*/\1/p' | head -n 1)"
    [ -n "$dir" ] && [ -x "$dir/python3" ] && { echo "$dir/python3"; return 0; }
  fi
  [ -n "$NCS" ] || return 0
  index="$(dirname "$NCS")/toolchains/toolchains.json"
  [ -f "$index" ] || return 0
  id="$(awk -v want="\"$NCS_VERSION\"" '/"bundle_id"/ { gsub(/[",]/, "", $2); id = $2 }
    { gsub(/[ ,]/, "") } $0 == want { print id; exit }' "$index")"
  [ -n "$id" ] && [ -x "$(dirname "$index")/$id/bin/python3" ] && echo "$(dirname "$index")/$id/bin/python3"
  return 0
}

# What firmware/tests/requirements.txt asks for: the Python tests, imgtool and the firmware jobs' tools.
python_has_requirements() {
  "$1" -c 'import cbor2, click, cryptography, intelhex, serial, yaml' > /dev/null 2>&1
}

# A Python with those packages: CRANIUM_PYTHON, the SDK toolchain's, python3 on the PATH, or the one this
# script made before in .local-ci/cache/venv. Without any, a job makes that one (ensure_python).
find_python() {
  local candidate path
  for candidate in "${CRANIUM_PYTHON:-}" "$TOOLCHAIN_PY" python3.12 python3 python \
    "$CACHE/venv/bin/python3" "$CACHE/venv/Scripts/python.exe"; do
    [ -n "$candidate" ] || continue
    path="$(command -v "$candidate" 2> /dev/null)" || continue
    python_has_requirements "$path" && { echo "$path"; return 0; }
  done
  return 0
}

# Any Python 3.10 or newer, to make a virtual environment from; 3.12 first, as on Actions.
find_base_python() {
  local candidate path
  for candidate in python3.12 "$TOOLCHAIN_PY" python3 python; do
    [ -n "$candidate" ] || continue
    path="$(command -v "$candidate" 2> /dev/null)" || continue
    "$path" -c 'import sys, venv; sys.exit(sys.version_info < (3, 10))' 2> /dev/null && { echo "$path"; return 0; }
  done
  return 0
}

# A JDK of 17 or newer, 17 first, as on Actions.
java_ok() {
  [ -x "$1/bin/java" ] && "$1/bin/java" -version 2>&1 |
    awk -F'"' '/version/ { split($2, v, "."); exit !(v[1] + 0 >= 17) }'
}

find_java() {
  local candidate
  for candidate in "${JAVA_HOME:-}" \
    "$([ "$OS" = macos ] && /usr/libexec/java_home -v 17 2> /dev/null)" \
    /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
    /usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
    /usr/lib/jvm/java-17-openjdk* /usr/lib/jvm/temurin-17* \
    "$([ "$OS" = macos ] && /usr/libexec/java_home 2> /dev/null)" \
    /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home /usr/lib/jvm/java-21-openjdk* \
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home" "/c/Program Files/Android/Android Studio/jbr"; do
    [ -n "$candidate" ] && java_ok "$candidate" && { echo "$candidate"; return 0; }
  done
  return 0
}

# ANDROID_HOME, local.properties (this checkout's, or the main checkout's for a git worktree), then where
# Android Studio, Homebrew and Debian put the SDK.
find_android_sdk() {
  local candidate properties main from_properties=""
  main="$(cd "$REPO" && git rev-parse --path-format=absolute --git-common-dir 2> /dev/null)"
  for properties in "$REPO/apps/android/local.properties" "${main:+$(dirname "$main")/apps/android/local.properties}"; do
    if [ -z "$from_properties" ] && [ -f "$properties" ]; then
      from_properties="$(sed -n 's/^sdk\.dir=//p' "$properties" | head -n 1)"
    fi
  done
  for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$from_properties" "$HOME/Library/Android/sdk" \
    /opt/homebrew/share/android-commandlinetools /usr/local/share/android-commandlinetools "$HOME/Android/Sdk" \
    /usr/lib/android-sdk "${LOCALAPPDATA:+$LOCALAPPDATA/Android/Sdk}"; do
    [ -n "$candidate" ] && [ -d "$candidate/platforms" ] && { echo "$candidate"; return 0; }
  done
  return 0
}

# True when this run already holds a gate's turn: under scripts/ci/heavy.sh, which says so in
# CRANIUM_HEAVY_HELD, or under any other heavy.sh among this process's parents. A second turn from the
# same gate would wait for ever for the one this run is inside.
under_gate() {
  [ -n "${CRANIUM_HEAVY_HELD:-}" ] && return 0
  local pid=$$ parent command hops=0
  while [ "$pid" -gt 1 ] && [ "$hops" -lt 30 ]; do
    parent="$(ps -o ppid= -p "$pid" 2> /dev/null | tr -d ' ')"
    [ -n "$parent" ] || return 1
    command="$(ps -o command= -p "$parent" 2> /dev/null)"
    # heavy.sh as the program, or as the script a shell runs; not a command line that only names it.
    set -f
    # shellcheck disable=SC2086 # split into words on purpose
    set -- $command
    set +f
    case "${1:-}" in
      heavy.sh | */heavy.sh) return 0 ;;
      bash | sh | zsh | */bash | */sh | */zsh) case "${2:-}" in heavy.sh | */heavy.sh) return 0 ;; esac ;;
    esac
    pid="$parent"
    hops=$((hops + 1))
  done
  return 1
}

find_gate() {
  if under_gate; then
    echo ""
    return 0
  fi
  case "${CRANIUM_HEAVY:-}" in
    off | none | 0) echo "" ;;
    "") if [ -x "$HOME/cranium-work/heavy.sh" ]; then echo "$HOME/cranium-work/heavy.sh"; else echo "$REPO/scripts/ci/heavy.sh"; fi ;;
    *) echo "$CRANIUM_HEAVY" ;;
  esac
}

detect() {
  SDK_NOTE=""
  NRFUTIL_BIN="$(find_nrfutil)"
  find_ncs
  TOOLCHAIN_PY="$(find_toolchain_python)"
  PY="$(find_python)"
  BASE_PY="$(find_base_python)"
  JDK="$(find_java)"
  ANDROID_SDK="$(find_android_sdk)"
  GATE="$(find_gate)"
  NODE_MAJOR=""
  have node && NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2> /dev/null)"
  export LOCALCI_NCS="$NCS" LOCALCI_PY="$PY" LOCALCI_BASE_PY="$BASE_PY" LOCALCI_NRFUTIL="$NRFUTIL_BIN"
  export LOCALCI_JDK="$JDK" LOCALCI_ANDROID_SDK="$ANDROID_SDK"
}

# The firmware for a board wired to a Raspberry Pi (firmware 1.20.0, #279): a configuration of ci.yml's
# matrix, built with build.sh --pi, on the branches that have it.
has_pi_configuration() {
  grep -q '^ *- configuration: Pi delta updates$' "$WORKFLOWS/ci.yml" 2> /dev/null ||
    grep -q '^ *--pi)' "$REPO/scripts/firmware/build.sh" 2> /dev/null
}

# Why a job cannot run here, as "kind|reason", or nothing when it can. The kinds: os (not on this system),
# tool (something to install), absent (not in this tree), design (never run locally).
job_blocker() {
  local missing=""
  case "$1" in
    scan) ;;
    lint)
      for tool in shellcheck actionlint gitleaks; do have "$tool" || missing="$missing $tool"; done
      [ -z "$missing" ] || echo "tool|install${missing} (brew install shellcheck actionlint gitleaks; on Linux their release binaries, at the versions lint.yml names)"
      ;;
    codeql) have codeql || echo "tool|the CodeQL CLI is not installed (github.com/github/codeql-action/releases, about 1 GB with its query packs)" ;;
    host-tests | python-tests)
      have make || missing="$missing make"
      have cc || have gcc || have clang || missing="$missing a C compiler"
      [ -n "$NCS" ] || have git || missing="$missing git"
      if [ "$1" = python-tests ] && [ -z "$PY" ] && [ -z "$BASE_PY" ]; then missing="$missing Python 3.10+"; fi
      [ -z "$missing" ] || echo "tool|install${missing}"
      ;;
    closed-loop)
      if [ "$OS" = windows ]; then
        echo "os|needs macOS or Linux (the bench runs .venv/bin/python)"
      elif [ ! -x "$REPO/closed-loop/.venv/bin/python" ] && [ -z "$BASE_PY" ]; then
        echo "tool|install Python 3.12"
      fi
      ;;
    cloud-tests)
      have node && have npx || echo "tool|install Node.js 22"
      ;;
    desktop-core)
      if ! have node || ! have npm; then
        echo "tool|install Node.js 22"
      elif [ "$OS" = linux ] && [ -z "${DISPLAY:-}" ] && ! have xvfb-run; then
        echo "tool|install xvfb (sudo apt-get install xvfb libgbm1 libnss3 libasound2t64), or run with a display"
      fi
      ;;
    android)
      [ -n "$JDK" ] || missing="$missing JDK 17 (brew install openjdk@17, or set JAVA_HOME)"
      [ -n "$ANDROID_SDK" ] || missing="$missing the Android SDK (Android Studio, or set ANDROID_HOME)"
      have node || missing="$missing Node.js 22"
      [ -z "$missing" ] || echo "tool|install${missing}"
      ;;
    ios | macos)
      if [ "$OS" != macos ]; then
        echo "os|needs macOS (Xcode)"
      else
        have xcodebuild || missing="$missing Xcode"
        have xcodegen || missing="$missing xcodegen (brew install xcodegen)"
        [ "$1" = macos ] || have node || missing="$missing Node.js 22"
        [ -z "$missing" ] || echo "tool|install${missing}"
      fi
      ;;
    firmware-default | firmware-no-bt | firmware-pi)
      if [ "$1" = firmware-pi ] && ! has_pi_configuration; then
        echo "absent|this branch has no Pi delta updates configuration (in ci.yml's firmware matrix or build.sh --pi)"
      elif [ "$OS" = windows ]; then
        echo "os|scripts/firmware/build.sh runs on macOS and Linux"
      else
        [ -n "$NRFUTIL_BIN" ] || missing="$missing nrfutil (docs/new-board-setup.md)"
        [ -n "$NCS" ] || missing="$missing the nRF Connect SDK $NCS_VERSION with its toolchain (nrfutil sdk-manager install $NCS_VERSION, or set NCS_DIR)"
        [ -n "$PY" ] || [ -n "$BASE_PY" ] || missing="$missing Python 3.10+"
        [ -z "$missing" ] || echo "tool|install${missing}${SDK_NOTE:+ ($SDK_NOTE)}"
      fi
      ;;
    cranium-mix)
      if [ ! -d "$REPO/pi/cranium-mix" ]; then
        echo "absent|pi/cranium-mix is not in this tree"
      else
        have node || missing="$missing Node.js 22"
        [ -n "$BASE_PY" ] || missing="$missing Python 3.12"
        [ -z "$missing" ] || echo "tool|install${missing}"
      fi
      ;;
    firmware-image)
      echo "design|builds a multi-gigabyte toolchain image and publishes it to GitHub Packages; build it by hand with docker build tools/firmware-image"
      ;;
    desktop-linux)
      if [ "$OS" != linux ]; then
        echo "os|needs Linux (.deb, .rpm and AppImage); its tests and the app's start are in desktop-core"
      else
        for tool in node npm dpkg-deb rpm; do have "$tool" || missing="$missing $tool"; done
        [ -n "${DISPLAY:-}" ] || have xvfb-run || missing="$missing xvfb-run"
        [ -z "$missing" ] || echo "tool|install${missing} (apps/desktop/scripts/ci-setup-linux.sh installs rpm)"
      fi
      ;;
    desktop-windows)
      if [ "$OS" != windows ]; then
        echo "os|needs Windows (the installers); its tests and the app's start are in desktop-core"
      else
        for tool in node npm powershell; do have "$tool" || missing="$missing $tool"; done
        [ -z "$missing" ] || echo "tool|install${missing}"
      fi
      ;;
  esac
}

# ---------------------------------------------------------------------------------------------------------
# Which files changed, and which jobs they call for.

BASE_REF=origin/main
CHANGED=""
CHANGED_PATHS=""

# The changed files, from the merge base with BASE_REF, uncommitted ones too. Options for git diff after it:
# with --no-renames, a moved file counts under its old name as well as its new.
changed_files() {
  local merge_base
  git -C "$REPO" rev-parse --verify --quiet "$BASE_REF^{commit}" > /dev/null ||
    die "no $BASE_REF here: git fetch origin, or name another with --base"
  merge_base="$(git -C "$REPO" merge-base "$BASE_REF" HEAD)" || die "HEAD and $BASE_REF have no common commit"
  {
    git -C "$REPO" diff --name-only "$@" "$merge_base" HEAD
    # What is not committed yet counts too, so that a run before a commit checks it.
    git -C "$REPO" diff --name-only "$@" HEAD
    git -C "$REPO" ls-files --others --exclude-standard
  } | sort -u
}

# The first changed file that calls for a job, with how many more do, or nothing.
job_reason() {
  local job="$1" patterns pattern file first="" count=0
  patterns="$(job_paths "$job")"
  if [ "$patterns" = "*" ]; then
    echo "every change"
    return 0
  fi
  # The patterns are matched against the changed names, never expanded against the files on disk.
  set -f
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    for pattern in $patterns; do
      # shellcheck disable=SC2254 # the patterns are meant as patterns
      case "$file" in $pattern)
        count=$((count + 1))
        [ -n "$first" ] || first="$file"
        break
        ;;
      esac
    done
  done <<< "$CHANGED"
  set +f
  [ "$count" -eq 0 ] && return 0
  if [ "$count" -eq 1 ]; then echo "$first"; else echo "$first and $((count - 1)) more"; fi
}

expand_job() {
  case "$1" in
    firmware) echo firmware-default firmware-no-bt firmware-pi ;;
    *)
      for known in $JOBS; do [ "$known" = "$1" ] && { echo "$1"; return 0; }; done
      die "no job named $1; the jobs: $(echo $JOBS) (and firmware, for all three builds)"
      ;;
  esac
}

# Configurations of ci.yml's firmware matrix that this script does not build: a branch that adds one has
# to add it here too. "nRF5340 DK" is on ice (docs/versions.md, "On ice"): ci.yml keeps its entry, since
# .github/ is never edited, and nothing builds it here; the draft PR "Bring back the nRF5340 DK" brings its job back.
unknown_firmware_configurations() {
  [ -f "$WORKFLOWS/ci.yml" ] || return 0
  sed -n 's/^ *- configuration: *//p' "$WORKFLOWS/ci.yml" | while IFS= read -r name; do
    case "$name" in default | "no Bluetooth" | "Pi delta updates" | "nRF5340 DK") ;; *) echo "$name" ;; esac
  done
}

# ---------------------------------------------------------------------------------------------------------
# Earlier passes. A job's pass on a clean tree is kept under .local-ci/cache/passes/<job>/<key>, and a later
# run on a clean tree reuses it when the job's key is the same: its inputs as committed and what else decides
# its result. A failure, a skip or a run with uncommitted changes keeps nothing.

PASSES="$CACHE/passes"
CLEAN=0
REUSE=off
REUSE_LINE=""

# The changed files within a job's inputs, one per line: what it is handed as LOCALCI_CHANGED. A moved file is
# there under both its names, so that what read the old one is reached too.
job_changed() {
  local patterns pattern file
  patterns="$(job_paths "$1") $(job_extra_inputs "$1")"
  set -f
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    for pattern in $patterns; do
      # shellcheck disable=SC2254 # the patterns are meant as patterns
      case "$file" in $pattern)
        echo "$file"
        break
        ;;
      esac
    done
  done <<< "$CHANGED_PATHS"
  set +f
}

# The tools a job runs with, as far as they tell it cheaply.
job_tools() {
  local py=""
  case "$1" in
    codeql | cloud-tests | desktop-core | android | ios | macos | cranium-mix | desktop-linux | desktop-windows)
      echo "node $(node --version 2> /dev/null)"
      ;;
  esac
  case "$1" in
    python-tests | firmware-default | firmware-no-bt | firmware-pi) py="${PY:-$BASE_PY}" ;;
    closed-loop)
      py="$BASE_PY"
      if [ -x "$REPO/closed-loop/.venv/bin/python" ]; then py="$REPO/closed-loop/.venv/bin/python"; fi
      ;;
    cranium-mix) py="$BASE_PY" ;;
  esac
  [ -z "$py" ] || echo "python $py $("$py" --version 2>&1)"
  case "$1" in
    host-tests | python-tests | firmware-default | firmware-no-bt | firmware-pi)
      echo "sdk $NCS_VERSION ${NCS:-none}, nrfutil ${NRFUTIL_BIN:-none}"
      ;;
  esac
  case "$1" in
    host-tests | python-tests) echo "cc $({ cc --version || gcc --version || clang --version; } 2> /dev/null | head -n 1)" ;;
    ios | macos)
      echo "xcode $(xcodebuild -version 2> /dev/null | tr '\n' ' '), xcodegen $(xcodegen --version 2> /dev/null)"
      # The iPhone project's team and bundle ID, which generate.sh takes from these and stops on a malformed
      # one. The key only hashes them; nothing shows them.
      [ "$1" != ios ] || echo "team ${CRANIUM_TEAM_ID:-} $(cat "$HOME/.cranium/apple-team-id" 2> /dev/null)," \
        "bundle ${CRANIUM_BUNDLE_ID:-} $(cat "$HOME/.cranium/apple-bundle-id" 2> /dev/null)"
      ;;
    android) echo "jdk ${JDK:-none}, android sdk ${ANDROID_SDK:-none}" ;;
    codeql) echo "codeql $(codeql version --format=terse 2> /dev/null)" ;;
    # The tests start python3 (setup.test.mjs through CRANIUM_PYTHON) and openssl, and serial.test.mjs reads
    # the firmware's source from CRANIUM_FIRMWARE_SRC if set.
    cloud-tests) echo "python $("${CRANIUM_PYTHON:-python3}" --version 2>&1) ${CRANIUM_FIRMWARE_SRC:-}, openssl $(openssl version 2> /dev/null)" ;;
    lint)
      echo "shellcheck $(shellcheck --version 2> /dev/null | sed -n 's/^version: //p')"
      echo "actionlint $(actionlint -version 2> /dev/null | head -n 1)"
      echo "gitleaks $(gitleaks version 2> /dev/null)"
      ;;
  esac
}

# The ignored files a job reads, which git's listing leaves out, each with the hash of what it holds.
job_ignored_inputs() {
  local file hash
  case "$1" in
    # test_flash_layout.py reads the last build's device trees, and test_golden.py an old image, if there.
    python-tests) printf '%s\n' build/app/zephyr/zephyr.dts build/mcuboot/zephyr/zephyr.dts binaries/cranium-1.3.0-0.signed.bin ;;
    # The generated versions, history and release notes the tests read (folders such as node_modules are not).
    cloud-tests) git -C "$REPO" ls-files -o -i --exclude-standard --directory -- cloud | awk '!/\/$/' ;;
    # The phone apps' and the Mac app's builds take apps/config/cranium.json (apps/configure.sh writes it) over
    # the example, and stop on one that lacks a value (build.gradle.kts, apps/ios/scripts/copy-config.sh).
    android | ios | macos) echo apps/config/cranium.json ;;
  esac | while IFS= read -r file; do
    if [ -f "$REPO/$file" ]; then
      hash="$(git -C "$REPO" hash-object --no-filters -- "$file")" || exit 1
      echo "ignored $file $hash"
    else
      echo "ignored $file absent"
    fi
  done
}

# The key of a job's inputs: a hash of its name, the system, the tools, the files of its paths and extra
# inputs as git has them, HEAD for lint (gitleaks reads the history), the ignored files it reads, and which of
# its inputs the branch changes (the cloud tests that run are chosen by them). Meant for a clean tree only.
# Nothing, and status 1, when git cannot list them: no pass is then reused or kept.
job_key() {
  local patterns files ignored head=""
  patterns="$(job_paths "$1") $(job_extra_inputs "$1")"
  set -f
  # shellcheck disable=SC2086 # the patterns are pathspecs, one word each; "*" is every file
  files="$(git -C "$REPO" ls-files -s -- $patterns)" || { set +f; return 1; }
  set +f
  ignored="$(job_ignored_inputs "$1")" || return 1
  if [ "$1" = lint ]; then head="$(git -C "$REPO" rev-parse HEAD)" || return 1; fi
  {
    echo "job $1"
    echo "system $OS"
    echo "install ${LOCALCI_INSTALL:-0}"
    job_tools "$1"
    echo "$files"
    echo "head $head"
    echo "$ignored"
    echo "changed"
    job_changed "$1"
  } | git -C "$REPO" hash-object --stdin
}

# Whether the tree is exactly commit $1: HEAD is it, and nothing is changed, staged or untracked.
tree_is() {
  local status
  [ "$(git -C "$REPO" rev-parse HEAD 2> /dev/null)" = "$1" ] || return 1
  status="$(git -C "$REPO" --no-optional-locks status --porcelain --untracked-files=normal 2> /dev/null)" || return 1
  [ -z "$status" ]
}

# Whether this run may reuse passes, as REUSE (on or off) and the line the run's header shows, REUSE_LINE; and
# whether the tree is clean, as CLEAN (1 or 0), without which no pass is reused or kept.
reuse_state() {
  local dirty more
  CLEAN=0
  REUSE=off
  if ! dirty="$(git -C "$REPO" --no-optional-locks status --porcelain --untracked-files=normal)"; then
    REUSE_LINE="Reuse: off (git status failed)"
    return 0
  fi
  [ -n "$dirty" ] || CLEAN=1
  if [ "$WHOLE" = 1 ]; then
    REUSE_LINE="Reuse: off ($([ "$MODE" = all ] && echo --all || echo --whole))"
  elif [ "$CLEAN" = 0 ]; then
    more=$(($(grep -c . <<< "$dirty") - 3))
    REUSE_LINE="Reuse: off (uncommitted changes: $(head -n 3 <<< "$dirty" | cut -c4- | tr '\n' ' ' | sed 's/ $//')"
    [ "$more" -le 0 ] || REUSE_LINE="$REUSE_LINE and $more more"
    REUSE_LINE="$REUSE_LINE)"
  else
    REUSE=on
    REUSE_LINE="Reuse: on"
  fi
}

# A kept pass, as PASS_COMMIT, PASS_DATE, PASS_RUN and PASS_NOTE; status 1 when there is none.
read_pass() {
  local name value
  PASS_COMMIT="" PASS_DATE="" PASS_RUN="" PASS_NOTE=""
  [ -f "$1" ] || return 1
  while IFS='=' read -r name value; do
    case "$name" in
      commit) PASS_COMMIT="$value" ;;
      date) PASS_DATE="$value" ;;
      run) PASS_RUN="$value" ;;
      note) PASS_NOTE="$value" ;;
    esac
  done < "$1"
  case "$PASS_COMMIT" in "" | *[!0-9a-f]*) return 1 ;; esac
}

# Keeps a pass of job $1 under key $2, with its note $3, written whole or not at all, and beside it, in
# <key>.d/, the job's log and memory tables, which outlive the run's folder (only twenty runs stay). The
# newest fifty passes of a job stay.
keep_pass() {
  local dir="$PASSES/$1" new file
  mkdir -p "$dir" && new="$(mktemp "$dir/.new.XXXXXX")" || return 0
  rm -f "$dir/$2.d"/* 2> /dev/null
  if mkdir -p "$dir/$2.d"; then
    for file in "$RUN_DIR/$1.log" "$RUN_DIR/$1"-memory.*; do
      [ ! -f "$file" ] || cp "$file" "$dir/$2.d/"
    done
  fi
  if printf 'commit=%s\ndate=%s\nrun=%s\nnote=%s\n' "$SHA" "$(date '+%Y-%m-%d %H:%M')" "$(basename "$RUN_DIR")" "$3" > "$new"; then
    mv -f "$new" "$dir/$2" || rm -f "$new"
  else
    rm -f "$new"
  fi
  # shellcheck disable=SC2012 # the keys are plain names
  ls -1tp "$dir" | awk '!/\/$/' | tail -n +51 | while IFS= read -r old; do
    rm -f "$dir/$old" "$dir/$old.d"/*
    rmdir "$dir/$old.d" 2> /dev/null
  done
}

# ---------------------------------------------------------------------------------------------------------
# The jobs themselves. Each runs in a process of its own (through the gate when heavy), in the root of the
# checkout, and stops at its first failing step.

step() {
  echo
  echo "==> $*"
}

# A folder whose python3 runs $1, first on the PATH. A script, not a link: a link to a virtual
# environment's python, outside that environment, would not see its packages.
python_shim() {
  mkdir -p "$2"
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$1" > "$2/python3"
  chmod +x "$2/python3"
  export PATH="$2:$PATH"
}

# PATH starts with a folder whose python3 is the Python with the test requirements, as on Actions, where
# that Python was the only one. Made in .local-ci/cache/venv when this computer has none.
ensure_python() {
  local py="$LOCALCI_PY" shim="$CACHE/python-shim"
  if [ -z "$py" ]; then
    step "No Python here has firmware/tests/requirements.txt: making .local-ci/cache/venv"
    [ -n "$LOCALCI_BASE_PY" ] || { echo "no Python 3.10+ found" >&2; return 1; }
    "$LOCALCI_BASE_PY" -m venv "$CACHE/venv"
    py="$CACHE/venv/bin/python3"
    [ -x "$py" ] || py="$CACHE/venv/Scripts/python.exe"
    "$py" -m pip install --quiet --requirement firmware/tests/requirements.txt
  fi
  python_shim "$py" "$shim"
  echo "python3 is $py ($("$py" --version 2>&1))"
}

# ZEPHYR_BASE for the host and Python tests: the SDK's, else the few files of it they read, fetched once
# into .local-ci/cache/sdk-files by firmware/tests/fetch-sdk-files.sh, as on Actions.
ensure_zephyr_base() {
  if [ -n "$LOCALCI_NCS" ]; then
    export ZEPHYR_BASE="$LOCALCI_NCS/zephyr"
  else
    local files="$CACHE/sdk-files"
    if [ ! -f "$files/.complete" ]; then
      step "No nRF Connect SDK $NCS_VERSION here: fetching the files the tests read"
      rm -rf "$files"
      mkdir -p "$files"
      firmware/tests/fetch-sdk-files.sh "$files"
      touch "$files/.complete"
    fi
    export ZEPHYR_BASE="$files/zephyr"
  fi
  echo "ZEPHYR_BASE is $ZEPHYR_BASE"
}

# Runs a command for at most $1 seconds, also where there is no timeout(1).
run_with_timeout() {
  local seconds="$1"
  shift
  if have timeout; then
    timeout "$seconds" "$@"
    return
  fi
  "$@" &
  local pid=$! watchdog status
  (sleep "$seconds" && kill "$pid" 2> /dev/null) &
  watchdog=$!
  wait "$pid"
  status=$?
  kill "$watchdog" 2> /dev/null
  wait "$watchdog" 2> /dev/null
  return "$status"
}

# Runs firmware/tests/hil/$1 and fails unless its last OK or FAILED line is one of the rest.
run_python_test() {
  local test="$1" log
  shift
  log="$(mktemp)"
  echo
  echo "--- $test"
  if [ "$test" = test_board.py ]; then
    python3 firmware/tests/hil/run_sharded.py --jobs 8 --split-classes "firmware/tests/hil/$test" 2>&1 | tee "$log"
  else
    python3 "firmware/tests/hil/$test" 2>&1 | tee "$log"
  fi
  local result want
  result="$(grep -E '^(OK|FAILED)' "$log" | tail -n 1)"
  rm -f "$log"
  for want in "$@"; do
    [ "$result" = "$want" ] && return 0
  done
  echo "error: $test ended with \"$result\", expected $(printf '"%s" ' "$@")(a new skip has to be listed in ci.yml and here, with its reason)" >&2
  return 1
}

job_scan() {
  scripts/ci/scan-tracked-files.sh
}

job_lint() {
  local pinned
  pinned="$(sed -n 's/^ *ACTIONLINT_VERSION: *//p' "$WORKFLOWS/lint.yml")"
  step "Workflows (actionlint $(actionlint -version | head -n 1), lint.yml pins $pinned)"
  actionlint
  step "Shell scripts (shellcheck $(shellcheck --version | sed -n 's/^version: //p'), warnings and errors)"
  # Like lint.yml: the imported Mixxx engine and the CRANIUM Mix overlay's packaging scripts keep their
  # upstream form and are left out; the CRANIUM scripts (cranium/, tools/) stay in.
  git ls-files -z '*.sh' ':!firmware/tests/hil/build_image.sh' ':!pi/cranium-mix/cranium-nauticmixxx-engine/**' ':!pi/cranium-mix/cranium-nauticmixxx/scripts/**' ':!pi/cranium-mix/cranium-nauticmixxx/skins/**' | xargs -0 shellcheck -S warning -f gcc
  step "Release notes script (scripts/tests/notes-test.sh)"
  scripts/tests/notes-test.sh
  step "Firmware builds' note when not on prod (scripts/tests/prod-note-test.sh)"
  scripts/tests/prod-note-test.sh
  step "Earlier passes reused on the same inputs, and only then (scripts/tests/local-ci-reuse-test.sh)"
  scripts/tests/local-ci-reuse-test.sh
  pinned="$(sed -n 's/^ *GITLEAKS_VERSION: *//p' "$WORKFLOWS/lint.yml")"
  # The whole history of this commit. Actions scanned every branch it fetched; a clone's branches differ
  # from person to person (a fetched pull request of someone else's, say), so here it is HEAD's history.
  step "Secrets (gitleaks $(gitleaks version), lint.yml pins $pinned; the history of HEAD, with .gitleaks.toml)"
  gitleaks git --redact --no-banner --no-color --config .gitleaks.toml --log-opts=HEAD .
}

# codeql.yml: javascript-typescript, python and actions, with the security-extended queries and no build.
# Actions compared the results with main's; this fails on any result, so read them in the SARIF files.
job_codeql() {
  local language pack found total=0
  for language in javascript-typescript python actions; do
    pack="${language%%-*}"
    step "CodeQL, $language"
    rm -rf "$CACHE/codeql/$language"
    mkdir -p "$CACHE/codeql"
    codeql database create "$CACHE/codeql/$language" --language="$language" --build-mode=none \
      --source-root="$REPO" --overwrite --quiet
    codeql database analyze "$CACHE/codeql/$language" --download --format=sarif-latest \
      --output="$LOCALCI_RUN_DIR/codeql-$language.sarif" \
      "codeql/$pack-queries:codeql-suites/$pack-security-extended.qls"
    found="$(node -e 'const s = require(process.argv[1]); console.log(s.runs.reduce((n, r) => n + (r.results || []).length, 0))' \
      "$LOCALCI_RUN_DIR/codeql-$language.sarif")"
    echo "$found results"
    total=$((total + found))
  done
  [ "$total" -eq 0 ] || { echo "error: CodeQL found $total results: see codeql-*.sarif in $LOCALCI_RUN_DIR" >&2; return 1; }
}

job_host_tests() {
  ensure_zephyr_base
  step "The tests, with the address and undefined-behaviour sanitizers"
  make -C firmware/tests/host
}

job_python_tests() {
  ensure_python
  ensure_zephyr_base
  step "The console's real code, built for a pseudo-terminal, and the board's Pi delta code for the Pi's tests"
  make -C firmware/tests/host build/console_sim build/console_sim_fault build/pi_delta_harness
  step "The tests of the new-board script"
  run_python_test test_new_board.py OK
  # The Pi's own tests: every pi/tests/test_*.py, not only those ci.yml lists (.github/ is never edited,
  # so a new one could not be added there). test_cranium_fetch.py drives the board's real code through
  # CRANIUM_PI_HARNESS and skips without it, so here none may skip.
  local tests pi_test pi_log pi_result file want also
  for pi_test in pi/tests/test_*.py; do
    step "$pi_test"
    pi_log="$(mktemp)"
    CRANIUM_PI_HARNESS="$PWD/firmware/tests/host/build/pi_delta_harness" python3 "$pi_test" 2>&1 | tee "$pi_log"
    pi_result="$(grep -E '^(OK|FAILED)' "$pi_log" | tail -n 1)"
    rm -f "$pi_log"
    [ "$pi_result" = OK ] || { echo "error: $pi_test ended with \"$pi_result\", expected \"OK\" with no skips" >&2; return 1; }
  done
  step "The tests, failing on any skip that ci.yml does not list"
  tests="$(sed -n "s/^ *run_test \([A-Za-z0-9_]*\.py\) '\([^']*\)'.*/\1|\2/p" "$WORKFLOWS/ci.yml")"
  [ -n "$tests" ] || { echo "error: no run_test lines in ci.yml's Python job" >&2; return 1; }
  # A test that may skip on Actions may run here instead, and pass: test_golden.py checks
  # binaries/cranium-1.3.0-0 and test_flash_layout.py the last build in build/, when a checkout has them.
  while IFS='|' read -r file want <&3; do
    case "$file" in
      # On ice with the nRF5340 DK (docs/versions.md, "On ice"): ci.yml keeps its line, since .github/ is
      # never edited, and the test is in the draft PR "Bring back the nRF5340 DK".
      test_bt_only_check.py)
        echo "$file: on ice with the nRF5340 DK, not run"
        continue
        ;;
    esac
    also=""
    case "$want" in "OK (skipped="*) also=OK ;; esac
    run_python_test "$file" "$want" ${also:+"$also"}
  done 3<<< "$tests"
  # Not in ci.yml: build.sh --without-key, which the firmware jobs here run, puts binaries/ back as it was
  # when a build stops part way.
  step "scripts/tests/build-without-key-test.sh (local CI only)"
  scripts/tests/build-without-key-test.sh
}

job_closed_loop() {
  cd closed-loop
  if [ ! -x .venv/bin/python ]; then
    step "The bench's own environment, closed-loop/.venv"
    "$LOCALCI_BASE_PY" -m venv .venv
  fi
  .venv/bin/python -m pip install --quiet --requirement requirements.txt
  step "./bench test, failing on any skip"
  ./bench test 2>&1 | tee "$LOCALCI_RUN_DIR/closed-loop-bench.log"
  [ "$(grep -E '^(OK|FAILED)' "$LOCALCI_RUN_DIR/closed-loop-bench.log" | tail -n 1)" = OK ]
}

node_note() {
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" = 22 ] || echo "note: Node.js $major here; Actions used 22"
}

# Prettier and the tests of cloud/api, cloud/web and cloud/dev that the changes reach, or all of them under
# --all or --whole (scripts/ci/cloud-tests.sh).
job_cloud_tests() {
  node_note
  scripts/ci/cloud-tests.sh
}

# The app from the checkout, started once with the example configuration, until it has drawn the customer
# site's sign-in offscreen. Up to three tries, as on Actions.
desktop_smoke() {
  local try log="$LOCALCI_RUN_DIR/desktop-smoke.log" picture="$LOCALCI_RUN_DIR/desktop-smoke.png"
  local runner=()
  if [ "$OS" = linux ] && [ -z "${DISPLAY:-}" ]; then runner=(xvfb-run -a); fi
  for try in 1 2 3; do
    rm -f "$log" "$picture"
    CRANIUM_DESKTOP_SMOKE="$picture" run_with_timeout 90 ${runner[@]+"${runner[@]}"} npx electron . > "$log" 2>&1 || true
    cat "$log"
    if grep -q '"smoke":"done","url":"cranium-app://bundle/#/sign-in"' "$log"; then
      echo "The app started and drew the sign-in page (try $try)."
      return 0
    fi
    echo "warning: the app did not start on try $try"
  done
  echo "error: the app did not start in three tries" >&2
  return 1
}

desktop_install() {
  step "Install (Electron and electron-builder, at the lockfile's versions)"
  npm ci --no-audit --no-fund
  step "Tests"
  npm test
}

job_desktop_core() {
  node_note
  cd apps/desktop
  desktop_install
  step "Start the app once"
  node node_modules/electron/install.js
  if [ "$OS" = linux ]; then
    local sandbox=node_modules/electron/dist/chrome-sandbox
    # Electron's setuid sandbox helper, as a package installs it; without sudo, no sandbox for this check.
    if sudo -n true 2> /dev/null; then
      sudo chown root:root "$sandbox" && sudo chmod 4755 "$sandbox"
    else
      echo "note: no sudo without a password, so the app starts without Chromium's sandbox here"
      export ELECTRON_DISABLE_SANDBOX=1
    fi
  fi
  node scripts/prepare.mjs --example
  desktop_smoke
}

job_android() {
  export JAVA_HOME="$LOCALCI_JDK" ANDROID_HOME="$LOCALCI_ANDROID_SDK"
  echo "JAVA_HOME=$JAVA_HOME"
  echo "ANDROID_HOME=$ANDROID_HOME"
  cd apps/android
  trap './gradlew --stop > /dev/null 2>&1 || true' EXIT
  step "Unit tests and a debug build"
  ./gradlew --console=plain --no-daemon testDebugUnitTest assembleDebug
}

xcode_cleanup() {
  xcrun simctl shutdown all > /dev/null 2>&1 || true
}

job_ios() {
  trap xcode_cleanup EXIT
  xcodebuild -version
  step "The logic package's build and tests"
  (cd apps/ios/CraniumKit && swift test)
  step "The app, compiled for iPhone without signing"
  apps/ios/scripts/generate.sh
  xcodebuild -project apps/ios/Cranium.xcodeproj -scheme Cranium -configuration Debug \
    -destination 'generic/platform=iOS' -derivedDataPath "$CACHE/DerivedData-ios" CODE_SIGNING_ALLOWED=NO build
}

job_macos() {
  trap xcode_cleanup EXIT
  xcodebuild -version
  step "The app and its tests, built for the Mac without a team"
  apps/macos/scripts/generate.sh --ad-hoc
  xcodebuild -project apps/macos/Cranium.xcodeproj -scheme Cranium -configuration Debug \
    -destination 'platform=macOS' -derivedDataPath "$CACHE/DerivedData-macos" CODE_SIGNING_ALLOWED=NO test
}

# One configuration of ci.yml's firmware matrix, built by scripts/firmware/build.sh without the signing key
# (a throwaway key signs the application, which no board takes) into .local-ci/build/, so that a checkout's
# own build/ is never touched. Then the memory floors and the configuration's own checks, as in ci.yml.
job_firmware() {
  local configuration="$1" board=nrf7002dk build="$CI_DIR/build/$2" image config imgtool
  # Not local: the trap that removes it runs after this function has returned.
  keys=""
  local args=(--keep --no-upload --without-key --build-dir "$build")
  case "$configuration" in
    "no Bluetooth") args+=(--cmake-arg -DSB_EXTRA_CONF_FILE=no_bt_sysbuild.conf) ;;
    "Pi delta updates")
      # build.sh --pi where it has it; else the matrix's own argument.
      if grep -q '^ *--pi)' scripts/firmware/build.sh; then
        args+=(--pi)
      else
        args+=(--cmake-arg -DSB_EXTRA_CONF_FILE=pi_delta_sysbuild.conf)
      fi
      ;;
  esac
  args+=(--board "$board")
  ensure_python
  export NCS_DIR="$LOCALCI_NCS"
  [ -z "$LOCALCI_NRFUTIL" ] || export NRFUTIL="$LOCALCI_NRFUTIL"

  # The golden key's public half, so that the bootloader is built with promotion over the air as a release
  # is; its private half is thrown away at once, as in ci.yml.
  keys="$(mktemp -d)"
  trap 'rm -rf "$keys"' EXIT
  python3 tools/golden_promote.py genkey --private "$keys/private.pem" --public "$keys/public.pem" > /dev/null
  rm -f "$keys/private.pem"
  export CRANIUM_GOLDEN_PROMOTE_KEY="$keys/public.pem"

  step "Build: scripts/firmware/build.sh ${args[*]}"
  scripts/firmware/build.sh "${args[@]}"
  step "The memory headroom of each image (tools/memory_budget.py, floors in tools/memory_budgets.json)"
  python3 -I tools/memory_budget.py --build "$build" --configuration "$configuration" \
    --summary "$LOCALCI_RUN_DIR/$2-memory.md" --json "$LOCALCI_RUN_DIR/$2-memory.json"

  step "The configuration's own checks"
  image="$build/app/zephyr/zephyr.signed.bin"
  config="$build/app/zephyr/.config"
  imgtool="$LOCALCI_NCS/bootloader/mcuboot/scripts/imgtool.py"
  test -s "$image"
  if python3 "$imgtool" verify -k firmware/keys/fw_signing_pub.pem "$image" > /dev/null 2>&1; then
    echo "error: this image verifies against the project's own key, which a check build must never have" >&2
    return 1
  fi
  echo "The image does not verify against the project's key: it was signed with a throwaway one."
  case "$configuration" in
    default)
      grep -qx 'CONFIG_APP_BT_OTA=y' "$config" ||
        { echo "error: the default configuration has lost firmware update over Bluetooth" >&2; return 1; }
      ;;
    "no Bluetooth")
      if grep -qx 'CONFIG_APP_BT_OTA=y' "$config" || grep -qx 'CONFIG_BT=y' "$config"; then
        echo "error: no_bt_sysbuild.conf did not turn Bluetooth off" >&2
        return 1
      fi
      test -d "$build/netcore_blinky"
      ;;
  esac
  echo
  echo "Not here: tools/build_report.py, which needs binaries/ to hold this build, and build.sh --without-key"
  echo "puts binaries/ back as it was. The sizes are in the memory table above and in build.sh's output."
}

job_cranium_mix() {
  python_shim "$LOCALCI_BASE_PY" "$CACHE/python-shim-mix"
  cd pi/cranium-mix
  step "Controller, Pi helper, package and source-layout checks"
  bash tools/test.sh
}

job_desktop_linux() {
  cd apps/desktop
  desktop_install
  step "Build the packages"
  npm run dist -- linux --example
  step "Look into them"
  local version appimage deb rpm entry list
  version="$(node scripts/version-of.mjs linux)"
  appimage="dist/Cranium-$version.AppImage"
  deb="dist/cranium_${version}_amd64.deb"
  rpm="dist/cranium-$version.x86_64.rpm"
  for file in "$appimage" "$deb" "$rpm"; do test -f "$file" || { echo "error: $file was not built" >&2; return 1; }; done
  [ "$(dpkg-deb -f "$deb" Package)" = cranium ] || { echo "error: the .deb's package is not cranium" >&2; return 1; }
  list="$(dpkg-deb -c "$deb")"
  for path in ./usr/lib/udev/rules.d/70-cranium-jlink.rules ./usr/share/applications/cranium.desktop \
    ./opt/Cranium/cranium ./opt/Cranium/chrome-sandbox; do
    grep -q " $path\$" <<< "$list" || { echo "error: the .deb has no $path" >&2; return 1; }
  done
  entry="$(dpkg-deb --fsys-tarfile "$deb" | tar -xO ./usr/share/applications/cranium.desktop)"
  grep -qx 'Name=Cranium' <<< "$entry" && grep -qx 'Icon=cranium' <<< "$entry" &&
    grep -q '^Exec=/opt/Cranium/cranium' <<< "$entry" || { echo "error: the .deb's menu entry is not right" >&2; return 1; }
  grep -qE './usr/share/icons/hicolor/[0-9]+x[0-9]+/apps/cranium\.png$' <<< "$list" ||
    { echo "error: the .deb has no icon" >&2; return 1; }
  [ "$(rpm -qp --queryformat '%{NAME}' "$rpm" 2> /dev/null)" = cranium ] || { echo "error: the .rpm's package is not cranium" >&2; return 1; }
  rpm -qlp "$rpm" 2> /dev/null | grep -qx /usr/lib/udev/rules.d/70-cranium-jlink.rules ||
    { echo "error: the .rpm has no udev rule" >&2; return 1; }
  chmod +x "$appimage"
  local extract
  extract="$(mktemp -d)"
  (cd "$extract" && "$REPO/apps/desktop/$appimage" --appimage-extract cranium.desktop > /dev/null)
  grep -qx 'Name=Cranium' "$extract/squashfs-root/cranium.desktop" || { echo "error: the AppImage's entry is not named Cranium" >&2; return 1; }
  rm -rf "$extract"
  echo "The AppImage, the .deb and the .rpm of $version look right."
  if [ "${LOCALCI_INSTALL:-0}" != 1 ]; then
    echo "Not installed: run with --install-packages to install the .deb, start it and remove it (sudo apt-get)."
    return 0
  fi
  step "Install the .deb, start the app, and remove it"
  sudo apt-get install -y -qq "./$deb" > /dev/null
  test -x /usr/bin/cranium && test -f /usr/lib/udev/rules.d/70-cranium-jlink.rules && test -f /usr/share/applications/cranium.desktop
  local code=0
  if [ -n "${DISPLAY:-}" ]; then run_with_timeout 25 cranium > /dev/null 2>&1 || code=$?; else run_with_timeout 25 xvfb-run -a cranium > /dev/null 2>&1 || code=$?; fi
  sudo apt-get remove -y -qq cranium > /dev/null
  [ "$code" = 124 ] || [ "$code" = 143 ] || { echo "error: the installed app stopped by itself (exit $code) instead of running" >&2; return 1; }
  test ! -e /usr/bin/cranium || { echo "error: the command stayed after removing the package" >&2; return 1; }
  echo "Installed, started under its sandbox, and removed."
}

job_desktop_windows() {
  cd apps/desktop
  desktop_install
  step "Start the app once from the checkout"
  node scripts/prepare.mjs --example
  desktop_smoke
  step "Build the installers"
  npm run dist -- windows --example
  step "Check what was built"
  local version names product
  version="$(node scripts/version-of.mjs windows)"
  names="$(node scripts/installers.mjs windows "$version")"
  for name in "Cranium-Setup-$version.exe" "Cranium-$version-portable.exe"; do
    grep -qx "$name" <<< "$names" || { echo "error: $name was not built" >&2; return 1; }
  done
  test -f dist/win-unpacked/Cranium.exe || { echo "error: the program is not Cranium.exe" >&2; return 1; }
  product="$(powershell -NoProfile -Command "(Get-Item 'dist/win-unpacked/Cranium.exe').VersionInfo.ProductName" | tr -d '\r')"
  [ "$product" = Cranium ] || { echo "error: the program says it is \"$product\", not Cranium" >&2; return 1; }
  echo "The installers of $version are there."
  if [ "${LOCALCI_INSTALL:-0}" != 1 ]; then
    echo "Not installed: run with --install-packages to install it silently and uninstall it again."
    return 0
  fi
  step "Install it silently, then uninstall it"
  local dir start_menu uninstallers
  dir="$(cygpath -u "$LOCALAPPDATA")/Programs/Cranium"
  start_menu="$(cygpath -u "$APPDATA")/Microsoft/Windows/Start Menu/Programs/Cranium.lnk"
  MSYS_NO_PATHCONV=1 "./dist/Cranium-Setup-$version.exe" /S
  for _ in $(seq 1 90); do [ -f "$dir/Cranium.exe" ] && [ -f "$start_menu" ] && break; sleep 1; done
  test -f "$dir/Cranium.exe" && test -f "$start_menu" || { echo "error: not installed, or no Start menu entry" >&2; return 1; }
  uninstallers=("$dir"/Uninstall*.exe)
  MSYS_NO_PATHCONV=1 "${uninstallers[0]}" /S
  for _ in $(seq 1 90); do [ -e "$dir/Cranium.exe" ] || [ -e "$start_menu" ] || break; sleep 1; done
  test ! -e "$dir/Cranium.exe" && test ! -e "$start_menu" || { echo "error: the uninstaller left the app" >&2; return 1; }
  echo "Installed, found in the Start menu, and uninstalled."
}

run_job_body() {
  cd "$REPO" || exit 1
  set -e
  case "$1" in
    scan) job_scan ;;
    lint) job_lint ;;
    codeql) job_codeql ;;
    host-tests) job_host_tests ;;
    python-tests) job_python_tests ;;
    closed-loop) job_closed_loop ;;
    cloud-tests) job_cloud_tests ;;
    desktop-core) job_desktop_core ;;
    android) job_android ;;
    ios) job_ios ;;
    macos) job_macos ;;
    firmware-default) job_firmware default "$1" ;;
    firmware-no-bt) job_firmware "no Bluetooth" "$1" ;;
    firmware-pi) job_firmware "Pi delta updates" "$1" ;;
    cranium-mix) job_cranium_mix ;;
    desktop-linux) job_desktop_linux ;;
    desktop-windows) job_desktop_windows ;;
    *) die "no job body for $1" ;;
  esac
}

# ---------------------------------------------------------------------------------------------------------
# Listing, the doctor, running, the summary and the commit status.

format_time() {
  printf '%d:%02d' $(($1 / 60)) $(($1 % 60))
}

print_list() {
  local job reason blocker
  echo "Base: $BASE_REF (merge base $(git -C "$REPO" merge-base "$BASE_REF" HEAD | cut -c1-8)); HEAD $(git -C "$REPO" rev-parse --short HEAD)"
  echo "Changed files, with what is not committed yet: $(grep -c . <<< "$CHANGED" || true)"
  echo "$REUSE_LINE"
  echo
  printf '%-20s %-6s %s\n' JOB RUNS WHY
  for job in $JOBS; do
    if [ "$MODE" = all ]; then
      reason="--all"
    elif [ -n "$ONLY" ]; then
      case " $ONLY " in *" $job "*) reason="--job" ;; *) reason="" ;; esac
    else
      reason="$(job_reason "$job")"
    fi
    blocker="$(job_blocker "$job")"
    if [ -z "$reason" ]; then
      printf '%-20s %-6s %s\n' "$job" no "no changes call for it ($(job_workflow "$job"))"
    elif [ -n "$blocker" ]; then
      printf '%-20s %-6s %s\n' "$job" skip "${blocker#*|} [called for by: $reason]"
    elif [ "$REUSE" = on ] && read_pass "$PASSES/$job/$(job_key "$job")"; then
      printf '%-20s %-6s %s\n' "$job" reuse "passed on $(cut -c1-8 <<< "$PASS_COMMIT") with the same inputs [called for by: $reason]"
    else
      printf '%-20s %-6s %s\n' "$job" yes "$reason"
    fi
  done
  list_warnings
}

list_warnings() {
  local name
  unknown_firmware_configurations | while IFS= read -r name; do
    echo "warning: ci.yml's firmware matrix has the configuration \"$name\", which this script does not build: add it here"
  done
  if [ "$ACTION" != doctor ] && [ -z "$CHANGED" ] && [ "$MODE" = changed ]; then
    echo "note: no changes against $BASE_REF, so only the jobs every change calls for run; --all runs everything"
  fi
}

print_doctor() {
  echo "System:        $OS ($(uname -sm))"
  echo "Memory gate:   ${GATE:-none ($(under_gate && echo "this run is already inside one" || echo "CRANIUM_HEAVY=off"))}"
  echo "nrfutil:       ${NRFUTIL_BIN:-not found (docs/new-board-setup.md)}"
  echo "SDK $NCS_VERSION:   ${NCS:-not found${SDK_NOTE:+ ($SDK_NOTE)}; set NCS_DIR, or install it with nrfutil sdk-manager}"
  echo "Python + reqs: ${PY:-none yet; a job makes .local-ci/cache/venv from ${BASE_PY:-a Python 3.10+, which is missing}}"
  echo "Node.js:       $(if have node; then node --version; else echo "not found (install Node.js 22)"; fi)${NODE_MAJOR:+$([ "$NODE_MAJOR" = 22 ] || echo "; Actions used 22")}"
  echo "JDK:           ${JDK:-not found (brew install openjdk@17, or set JAVA_HOME)}"
  echo "Android SDK:   ${ANDROID_SDK:-not found (Android Studio, or set ANDROID_HOME)}"
  if [ "$OS" = macos ]; then
    local xcode
    xcode="$(xcodebuild -version 2> /dev/null)" || xcode="not found"
    echo "Xcode:         $(echo "$xcode" | head -n 1)"
  fi
  local tool
  for tool in shellcheck actionlint gitleaks xcodegen codeql docker; do
    printf '%-14s %s\n' "$tool:" "$(command -v "$tool" 2> /dev/null || echo "not found")"
  done
  if have gh && gh auth token > /dev/null 2>&1; then
    echo "gh:            signed in (--post can set the status, with write access to $GH_REPO)"
  else
    echo "gh:            $(if have gh; then echo "not signed in: gh auth login"; else echo "not found: install GitHub CLI, then gh auth login"; fi) (only --post needs it)"
  fi
  echo
  printf '%-20s %s\n' JOB "ON THIS COMPUTER"
  local job blocker
  for job in $JOBS; do
    blocker="$(job_blocker "$job")"
    if [ -z "$blocker" ]; then
      printf '%-20s %s\n' "$job" "can run"
    else
      printf '%-20s %s\n' "$job" "${blocker%%|*}: ${blocker#*|}"
    fi
  done
  list_warnings
}

# Runs one job, gated when heavy, with its output in the log, and records "result|seconds|note". A pass kept
# for the same inputs is reused instead, without a run or a turn of the gate; a new pass on a clean tree is kept.
run_job() {
  local job="$1" log="$RUN_DIR/$1.log" start status blocker result note="" key="" text table
  blocker="$(job_blocker "$job")"
  if [ -n "$blocker" ]; then
    # A job that the changes call for and that cannot run on this computer leaves the run incomplete,
    # unless it is optional, not in this tree, or never run locally.
    result="not-run"
    case "${blocker%%|*}" in absent | design) result="skipped" ;; esac
    if job_optional "$job"; then result="skipped"; fi
    echo "${blocker#*|}" > "$log"
    echo "$result|0|${blocker#*|}" > "$RUN_DIR/$job.result"
    printf '%-31s %s\n' "$(job_title "$job")" "$result: ${blocker#*|}"
    return 0
  fi
  if [ "$CLEAN" = 1 ] && tree_is "$SHA"; then
    key="$(job_key "$job")"
    if [ "$REUSE" = on ] && read_pass "$PASSES/$job/$key"; then
      text="passed on $(cut -c1-8 <<< "$PASS_COMMIT") $PASS_DATE${PASS_NOTE:+; $PASS_NOTE}"
      {
        echo "local-ci: $(job_title "$job") ($(job_workflow "$job")), commit $SHA, $(date)"
        echo "Reused, not run: it passed on $PASS_COMMIT at $PASS_DATE (run $PASS_RUN) with the same inputs (key $key)."
        if [ -f "$PASSES/$job/$key.d/$job.log" ]; then
          echo "Its log, kept with the pass: ${PASSES#"$REPO"/}/$job/$key.d/$job.log"
        fi
      } > "$log"
      # A firmware build's memory tables, as its run would have left them in the run's folder.
      for table in "$PASSES/$job/$key.d/$job"-memory.*; do
        [ ! -f "$table" ] || cp "$table" "$RUN_DIR/"
      done
      echo "reused|0|$text" > "$RUN_DIR/$job.result"
      printf '%-31s %s\n' "$(job_title "$job")" "reused: $text"
      return 0
    fi
  fi
  job_changed "$job" > "$RUN_DIR/$job.changed"
  printf '%-31s running (log: %s)\n' "$(job_title "$job")" "${log#"$REPO"/}"
  start="$(date +%s)"
  {
    echo "local-ci: $(job_title "$job") ($(job_workflow "$job")), commit $(git -C "$REPO" rev-parse HEAD), $(date)"
    if job_heavy "$job" && [ -n "$GATE" ]; then
      echo "Through the memory gate $GATE"
      LOCALCI_CHANGED="$RUN_DIR/$job.changed" "$GATE" bash "$SELF" --run-job "$job"
    else
      LOCALCI_CHANGED="$RUN_DIR/$job.changed" bash "$SELF" --run-job "$job"
    fi
  } > "$log" 2>&1
  status=$?
  local seconds=$(($(date +%s) - start))
  # The job's own one-line note, if it wrote one.
  [ ! -f "$RUN_DIR/$job.note" ] || note="$(head -n 1 "$RUN_DIR/$job.note" | tr -d '|\r')"
  if [ "$status" -eq 0 ]; then
    result=passed
  elif job_may_fail "$job"; then
    result=allowed-failure
    note="allowed to fail, as on Actions${note:+; $note}"
  else
    result=failed
  fi
  [ "$status" -eq 0 ] || tail -n 15 "$log" | sed 's/^/    | /'
  echo "$result|$seconds|$note" > "$RUN_DIR/$job.result"
  # Kept only when the tree is still exactly the commit it started on.
  if [ "$result" = passed ] && [ -n "$key" ] && tree_is "$SHA"; then
    keep_pass "$job" "$key" "$note"
  fi
  printf '%-31s %s in %s\n' "$(job_title "$job")" "$result" "$(format_time "$seconds")"
}

SUMMARY_STATE=success
SUMMARY_TEXT=""

# "<commit> <job>" lines as the jobs of each commit: "1a2b3c4d: host-tests lint; 5e6f7a8b: scan".
reused_by_commit() {
  local commit out=""
  for commit in $(awk '!seen[$1]++ { print $1 }' <<< "$1"); do
    out="${out:+$out; }$commit:$(awk -v commit="$commit" '$1 == commit { printf " %s", $2 }' <<< "$1")"
  done
  echo "$out"
}

summarize() {
  local job line result seconds note passed=0 failed=0 skipped=0 notrun=0 reused=0 total=0 failed_names="" skipped_names="" notrun_names=""
  local reused_jobs="" passed_text tail
  {
    echo
    printf '%-31s %-18s %7s  %s\n' JOB RESULT TIME NOTE
    for job in $SELECTED; do
      line="$(cat "$RUN_DIR/$job.result")"
      result="${line%%|*}"
      seconds="${line#*|}"
      note="${seconds#*|}"
      seconds="${seconds%%|*}"
      total=$((total + seconds))
      case "$result" in
        passed) passed=$((passed + 1)) ;;
        # A pass reused from an earlier run counts as a pass; its note begins "passed on <commit>".
        reused)
          passed=$((passed + 1))
          reused=$((reused + 1))
          line="${note#passed on }"
          reused_jobs="$reused_jobs${line%% *} $job"$'\n'
          ;;
        failed) failed=$((failed + 1)); failed_names="$failed_names $job" ;;
        allowed-failure) skipped_names="$skipped_names $job(failed,allowed)" ;;
        skipped) skipped=$((skipped + 1)); skipped_names="$skipped_names $job" ;;
        not-run) notrun=$((notrun + 1)); notrun_names="$notrun_names $job" ;;
      esac
      printf '%-31s %-18s %7s  %s\n' "$(job_title "$job")" "$result" "$(format_time "$seconds")" "$note"
    done
    echo
    passed_text="$passed passed"
    [ "$reused" -eq 0 ] || passed_text="$passed_text ($reused reused)"
    echo "Total $(format_time "$total"): $passed_text, $failed failed, $skipped skipped, $notrun could not run here. Logs: ${RUN_DIR#"$REPO"/}"
    list_warnings
  } > "$RUN_DIR/summary.txt"
  local unknown=""
  case "$SELECTED" in *firmware-default*) unknown="$(unknown_firmware_configurations | tr '\n' ',' | sed 's/,$//')" ;; esac
  [ "$reused" -eq 0 ] || passed_text="$passed passed ($reused reused from $(reused_by_commit "$reused_jobs"))"
  if [ "$failed" -gt 0 ]; then
    SUMMARY_STATE=failure
    SUMMARY_TEXT="failed:$failed_names; $passed_text"
  elif [ -n "$unknown" ]; then
    SUMMARY_STATE=error
    SUMMARY_TEXT="ci.yml builds firmware \"$unknown\", which local-ci does not; $passed_text"
  elif [ "$notrun" -gt 0 ]; then
    SUMMARY_STATE=error
    SUMMARY_TEXT="could not run here:$notrun_names; $passed_text"
  else
    SUMMARY_STATE=success
    SUMMARY_TEXT="$passed_text"
    [ "$skipped" -eq 0 ] || SUMMARY_TEXT="$SUMMARY_TEXT, $skipped skipped:$skipped_names"
  fi
  # A status holds 140 characters: the run's mode, time and system go first.
  tail=" ($MODE$([ "$WHOLE" != 1 ] || [ "$MODE" = all ] || echo ", whole"), $(format_time "$total"), $OS)"
  if [ $((${#SUMMARY_TEXT} + ${#tail})) -le 140 ]; then
    SUMMARY_TEXT="$SUMMARY_TEXT$tail"
  else
    SUMMARY_TEXT="$(printf '%s' "$SUMMARY_TEXT" | cut -c1-140)"
  fi
  posted_status
  echo "Status: $POSTED_STATE: $POSTED_TEXT" >> "$RUN_DIR/summary.txt"
  # Written first and shown after, so that the counts stay in this shell.
  cat "$RUN_DIR/summary.txt"
}

# --post needs a commit that GitHub has and a tree that is exactly that commit.
check_postable() {
  [ -z "$ONLY" ] || die "--post describes a whole run: use it with --all or with no --job"
  # A status is the merge gate, so it covers everything the branch changes from main.
  [ "$MODE" = all ] || [ "$BASE_REF" = origin/main ] ||
    die "--post compares with origin/main, so that the status covers the whole branch: leave out --base, or use --all"
  have gh || die "--post needs the GitHub CLI: install it, then gh auth login"
  gh auth token > /dev/null 2>&1 || die "--post needs gh to be signed in: gh auth login"
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=normal)" ] ||
    die "--post needs a clean tree, so that the status describes exactly HEAD: commit or stash first"
  [ -n "$(git -C "$REPO" branch -r --contains HEAD 2> /dev/null)" ] ||
    die "--post needs HEAD on GitHub: push it first (git push), then run again"
}

# The state and description that --post sets, as POSTED_STATE and POSTED_TEXT: the summary's, unless the run
# changed files in a tree that was clean when it began (as --post's always is: check_postable); cut to the 140
# characters a status holds.
posted_status() {
  local changed
  POSTED_STATE="$SUMMARY_STATE"
  POSTED_TEXT="$SUMMARY_TEXT"
  changed="$(git -C "$REPO" --no-optional-locks status --porcelain --untracked-files=normal)"
  if { [ "$CLEAN" = 1 ] || [ "$POST" = 1 ]; } && [ -n "$changed" ]; then
    POSTED_STATE=error
    POSTED_TEXT="the run changed files in the tree: $(head -n 3 <<< "$changed" | awk '{ print $2 }' | tr '\n' ' ')"
  fi
  POSTED_TEXT="$(printf '%s' "$POSTED_TEXT" | cut -c1-140)"
}

post_status() {
  local sha="$1" state description remaining
  if [ "$(git -C "$REPO" rev-parse HEAD)" != "$sha" ]; then
    echo "local-ci: HEAD moved during the run; nothing posted" >&2
    return 3
  fi
  posted_status
  state="$POSTED_STATE"
  description="$POSTED_TEXT"
  remaining="$(gh api rate_limit --jq '.resources.core.remaining' 2> /dev/null)"
  if [ "${remaining:-0}" -lt 1 ]; then
    echo "local-ci: the GitHub API limit is used up until $(gh api rate_limit --jq '.resources.core.reset | todate' 2> /dev/null); nothing posted. Run again with --post later." >&2
    return 3
  fi
  if gh api --method POST "repos/$GH_REPO/statuses/$sha" -f state="$state" -f context=local-ci \
    -f description="$description" > /dev/null; then
    echo "Posted local-ci = $state on $(echo "$sha" | cut -c1-8): $description"
  else
    echo "local-ci: posting the status failed" >&2
    return 3
  fi
}

# ---------------------------------------------------------------------------------------------------------
# All in one function, called on the last line: bash has then read the whole file before any of it runs,
# so a checkout or an edit during a long run cannot change what this run does.

main() {
  MODE=changed
  ONLY=""
  ACTION=run
  POST=0
  WHOLE=0
  export LOCALCI_INSTALL=0

  if [ "${1:-}" = --run-job ]; then
    [ $# -ge 2 ] || die "--run-job needs a job"
    # Set by the parent run.
    : "${LOCALCI_RUN_DIR:?}" "${LOCALCI_NCS?}" "${LOCALCI_PY?}" "${LOCALCI_BASE_PY?}"
    run_job_body "$2"
    exit $?
  fi

  while [ $# -gt 0 ]; do
    case "$1" in
      --all) MODE=all ;;
      --whole) WHOLE=1 ;;
      --job)
        [ $# -ge 2 ] || die "--job needs a name"
        # die in expand_job ends only its subshell: the assignment carries its status out.
        ONLY="$ONLY $(expand_job "$2")" || exit 2
        MODE=chosen
        shift
        ;;
      --list) ACTION=list ;;
      --doctor) ACTION=doctor ;;
      --post) POST=1 ;;
      --base)
        [ $# -ge 2 ] || die "--base needs a ref"
        BASE_REF="$2"
        shift
        ;;
      --install-packages) LOCALCI_INSTALL=1 ;;
      -h | --help) usage; exit 0 ;;
      *) usage >&2; die "unknown option: $1" ;;
    esac
    shift
  done
  [ "$MODE" != all ] || [ -z "$ONLY" ] || die "use --all or --job, not both"
  # Every job whole: under --all as well. Set here for the jobs, never taken from outside.
  [ "$MODE" != all ] || WHOLE=1
  export LOCALCI_WHOLE="$WHOLE"

  detect

  if [ "$ACTION" = doctor ]; then
    print_doctor
    exit 0
  fi

  CHANGED="$(changed_files)" || exit 2
  CHANGED_PATHS="$(changed_files --no-renames)" || exit 2
  SHA="$(git -C "$REPO" rev-parse HEAD)"
  reuse_state

  if [ "$ACTION" = list ]; then
    print_list
    exit 0
  fi

  [ "$POST" = 0 ] || check_postable

  SELECTED=""
  for job in $JOBS; do
    if [ "$MODE" = all ]; then
      SELECTED="$SELECTED $job"
    elif [ "$MODE" = chosen ]; then
      case " $ONLY " in *" $job "*) SELECTED="$SELECTED $job" ;; esac
    elif [ -n "$(job_reason "$job")" ]; then
      SELECTED="$SELECTED $job"
    fi
  done

  mkdir -p "$CI_DIR/runs" "$CACHE" || die "could not make $CI_DIR"
  # A folder of its own, also for a second run in the same second (one of reused passes takes less), since a
  # kept pass names the folder of its log.
  local run_base run_n=1
  run_base="$CI_DIR/runs/$(date +%Y%m%d-%H%M%S)-$(echo "$SHA" | cut -c1-8)"
  RUN_DIR="$run_base"
  while ! mkdir "$RUN_DIR" 2> /dev/null; do
    run_n=$((run_n + 1))
    [ "$run_n" -le 20 ] || die "could not make $RUN_DIR"
    RUN_DIR="$run_base-$run_n"
  done
  export LOCALCI_RUN_DIR="$RUN_DIR"
  ln -sfn "runs/$(basename "$RUN_DIR")" "$CI_DIR/latest" 2> /dev/null || true
  # Keep the newest twenty runs.
  # shellcheck disable=SC2012 # the run folders have plain names
  ls -1d "$CI_DIR"/runs/*/ 2> /dev/null | sort | awk '{ name[NR] = $0 } END { for (i = 1; i <= NR - 20; i++) print name[i] }' |
    while IFS= read -r old; do rm -rf "$old"; done

  echo "local-ci on $OS, commit $(echo "$SHA" | cut -c1-8), $MODE jobs:$SELECTED"
  echo "Memory gate for heavy jobs: ${GATE:-none$(under_gate && echo ": the run is already inside one, so it takes no second turn")}"
  echo "$REUSE_LINE"
  echo
  for job in $SELECTED; do
    run_job "$job"
  done
  summarize

  status=0
  case "$SUMMARY_STATE" in
    failure) status=1 ;;
    error) status=2 ;;
  esac
  if [ "$POST" = 1 ]; then
    post_status "$SHA" || status=3
  fi
  exit "$status"
}

main "$@"
exit $?
