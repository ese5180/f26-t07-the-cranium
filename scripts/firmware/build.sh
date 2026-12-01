#!/usr/bin/env bash
#
# Build the firmware with the next version, and leave the signed image in binaries/.
#
#   scripts/firmware/build.sh                   the next unused version, for example 1.7.10 after 1.7.9
#   scripts/firmware/build.sh --version 1.8.0   that version instead
#   scripts/firmware/build.sh --keep            the version already in firmware/app/VERSION
#   scripts/firmware/build.sh --jobs 8          compile with that many jobs (default 4)
#   scripts/firmware/build.sh --no-upload       build, and upload it nowhere: not to the console, not to Memfault
#   scripts/firmware/build.sh --board nrf7002dk for that board type (docs/fleet.md): nrf7002dk, the default
#                                      and the only one
#   scripts/firmware/build.sh --keep --no-upload --without-key
#                                      with no signing key, to set up a board (scripts/board/new-board.sh):
#                                      the bootloader takes the team's public key, firmware/keys/fw_signing_pub.pem,
#                                      and the application is signed with a throwaway key, which that bootloader
#                                      refuses. binaries/ is left as it was. No release is ever built this way
#   scripts/firmware/build.sh --pi              from 1.20.0, for an nrf7002dk wired to a Raspberry Pi: Pi delta
#                                      updates (docs/pi-delta-update.md); from 1.20.3 with Bluetooth for pairing
#                                      only, and no firmware update over Bluetooth
#   scripts/firmware/build.sh --build-dir DIR   build in DIR instead of build/
#   scripts/firmware/build.sh --cmake-arg ARG   pass ARG to CMake as well, as a configuration of the CI firmware
#                                      job does (-DSB_EXTRA_CONF_FILE=no_bt_sysbuild.conf); only with --without-key,
#                                      so a check build never becomes a release (scripts/ci/local-ci.sh)
#   scripts/firmware/build.sh --memfault       with the Memfault SDK, for the course's Memfault demonstration
#                                      (firmware/app/memfault.conf and memfault.overlay, docs/memfault.md); from
#                                      1.22.4 the default build has our own crash record and heartbeat instead
#
# Each build starts clean, and stores binaries/cranium-<version>-0.signed.bin, along with
# binaries/latest.signed.bin and binaries/latest.json. For a board type other than nrf7002dk the type
# is in the names, as binaries/cranium-<type>-<version>-0.signed.bin and latest-<type>.* (tools/store_binary.py).
# From 1.13.0 the image says its board type and flash layout in protected
# TLVs (firmware/README.md, "Board type and compatibility"): this reads them back with
# tools/check_image.py, stops if they are missing or not this build's, and writes them into both
# records as "board" and "layout". It then checks the image's signature with the same code the console
# uses, and uploads it to the console's Firmware page with your API token (scripts/firmware/upload-to-console.sh):
# only uploads, so no board gets it until it is deployed, and the console offers a release only to
# boards of its type and layout. Without a token it says how to make one, and the image stays in
# binaries/. A version can be uploaded only once, which is why each build takes a new one. Exit status
# 3: built, but the upload failed. A build with --memfault also gives Memfault its symbols and the
# image as a release (tools/memfault_upload.py, docs/memfault.md), when ~/.cranium has a Memfault token.
#
# The next version is one above the highest in firmware/app/VERSION, binaries/ and ota-demo/, of any
# board type: one version is one image, and a build for another type takes the next number
# (docs/fleet.md). This checkout cannot see what else has been uploaded, so the console may still
# refuse a number. A failed build puts firmware/app/VERSION back. A good one leaves it changed and not
# committed: commit it before you build anything you mean to release, because the image records its
# commit.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NRFUTIL="${NRFUTIL:-$HOME/.nrfutil/bin/nrfutil}"
NCS_VERSION=v3.4.0
# Where nrfutil sdk-manager puts it on macOS; elsewhere, set NCS_DIR (docs/new-board-setup.md).
NCS_DIR="${NCS_DIR:-/opt/nordic/ncs/$NCS_VERSION}"
VERSION_FILE="$REPO_DIR/firmware/app/VERSION"
KEY="$HOME/.cranium/mcuboot_signing_key.pem"

die() {
  echo "error: $1" >&2
  [ $# -lt 2 ] || echo "$2" >&2
  exit 1
}

usage() {
  sed -n '3,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

field() {
  awk -v name="$1" '$1 == name { print $3 }' "$VERSION_FILE"
}

set_version() {
  local major="$1" minor="$2" patch="$3" file
  file="$(mktemp)"
  awk -v major="$major" -v minor="$minor" -v patch="$patch" '
    $1 == "VERSION_MAJOR" { print "VERSION_MAJOR = " major; next }
    $1 == "VERSION_MINOR" { print "VERSION_MINOR = " minor; next }
    $1 == "PATCHLEVEL" { print "PATCHLEVEL = " patch; next }
    $1 == "VERSION_TWEAK" { print "VERSION_TWEAK = 0"; next }
    { print }' "$VERSION_FILE" > "$file"
  cat "$file" > "$VERSION_FILE"
  rm -f "$file"
}

# The next patch number above everything this checkout knows about, of any board type, as
# "major minor patch". An nRF7002 DK's images are named cranium-<version>, any other's
# cranium-<type>-<version>.
next_version() {
  python3 -I - "$(field VERSION_MAJOR).$(field VERSION_MINOR).$(field PATCHLEVEL)" \
    "$REPO_DIR"/binaries/cranium-*.signed.bin "$REPO_DIR"/ota-demo/cranium-*.signed.bin <<'EOF'
import re, sys
seen = [tuple(int(n) for n in sys.argv[1].split("."))]
for name in sys.argv[2:]:
    found = re.search(r"(?:^|/)cranium-(?:[a-z][a-z0-9]*-)?(\d+)\.(\d+)\.(\d+)-", name)
    if found:
        seen.append(tuple(int(n) for n in found.groups()))
major, minor, patch = max(seen)
print(major, minor, patch + 1)
EOF
}

# Boards get releases built from prod (docs/release-flow.md); a build from anything else still uploads, with a
# note on the terminal and in the release's notes ($notes, added to here), which the Firmware page shows where
# Deploy is pressed. The fetch asks for nothing (no password or passphrase prompt) and gives up on a slow
# connection. When it cannot reach origin, or prod is gone there, the prod fetched last is compared; with none,
# the note says that prod could not be checked. The upload goes on either way. scripts/tests/prod-note-test.sh
# runs it against a repository of its own.
prod_note() {
  local prod_ref=prod built_at
  GIT_TERMINAL_PROMPT=0 \
    GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-$(git -C "$REPO_DIR" config core.sshCommand 2>/dev/null || echo ssh)} -o BatchMode=yes -o ConnectTimeout=10" \
    git -C "$REPO_DIR" fetch -q origin +refs/heads/prod:refs/remotes/origin/prod 2>/dev/null ||
    prod_ref="the prod fetched last (prod could not be fetched from origin)"
  built_at="$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo "this build")"
  if ! git -C "$REPO_DIR" rev-parse -q --verify refs/remotes/origin/prod > /dev/null 2>&1; then
    echo "Note: could not check whether $built_at is on prod: none was ever fetched from origin. Deploy this release"
    echo "      to a board only for a test; releases for the fleet are built from a checkout of prod (docs/release-flow.md)."
    notes="$notes; not checked against prod, for a test on one board"
  elif ! git -C "$REPO_DIR" merge-base --is-ancestor HEAD refs/remotes/origin/prod 2>/dev/null; then
    echo "Note: $built_at is not on $prod_ref. Deploy this release to a board only for a test;"
    echo "      releases for the fleet are built from a checkout of prod (docs/release-flow.md)."
    notes="$notes; not on prod, for a test on one board"
  fi
}

jobs=4
keep=false
pi=false
upload=true
without_key=false
version=""
board_type=nrf7002dk
build_dir=""
cmake_args=()
memfault=false
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) keep=true ;;
    --build-dir)
      [ $# -ge 2 ] || die "--build-dir needs a folder"
      build_dir="$2"
      shift
      ;;
    --cmake-arg)
      [ $# -ge 2 ] || die "--cmake-arg needs an argument, for example -DSB_EXTRA_CONF_FILE=no_bt_sysbuild.conf"
      cmake_args+=("$2")
      shift
      ;;
    --no-upload) upload=false ;;
    --memfault) memfault=true ;;
    --without-key) without_key=true ;;
    --pi) pi=true ;;
    --board)
      [ $# -ge 2 ] || die "--board needs a board type: nrf7002dk"
      board_type="$2"
      shift
      ;;
    --version)
      [ $# -ge 2 ] || die "--version needs a value, for example --version 1.8.0"
      version="$2"
      shift
      ;;
    --jobs)
      [ $# -ge 2 ] || die "--jobs needs a number"
      jobs="$2"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      die "unknown option: $1"
      ;;
  esac
  shift
done

[[ "$jobs" =~ ^[1-9][0-9]*$ ]] || die "--jobs must be a number, not $jobs"

# From 1.20.0, a board wired to a Raspberry Pi: Pi delta updates (docs/pi-delta-update.md). From 1.20.3 its
# Bluetooth is for pairing only: a phone pairs and reads the board, and sends it no firmware.
pi_args=()
if $pi; then
  [ "$board_type" = nrf7002dk ] || die "--pi is for an nrf7002dk: the nRF5340 DK has no cloud"
  pi_args=(-DSB_EXTRA_CONF_FILE=pi_delta_sysbuild.conf)
  echo "A build for a board with a Raspberry Pi, with Bluetooth for pairing only: deploy it only to such boards."
fi

# The board types of docs/fleet.md. An nRF7002 DK keeps the names and the build directory it always had.
case "$board_type" in
  nrf7002dk)
    BOARD=nrf7002dk/nrf5340/cpuapp/ns
    BUILD_DIR="$REPO_DIR/build"
    name_prefix=cranium-
    latest=latest
    ;;
  *) die "--board takes nrf7002dk, not $board_type" ;;
esac
if [ -n "$build_dir" ]; then
  mkdir -p "$build_dir" || die "the folder $build_dir could not be made"
  BUILD_DIR="$(cd "$build_dir" && pwd)"
fi
[ -n "$version" ] && [ "$keep" = true ] && die "use --keep or --version, not both"
if [ -n "$version" ] && ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "--version must look like 1.8.0, not $version"
fi

[ -x "$NRFUTIL" ] || die "nrfutil was not found at $NRFUTIL" "Set NRFUTIL to where it is."
[ -d "$NCS_DIR" ] || die "nRF Connect SDK $NCS_VERSION was not found at $NCS_DIR" "Set NCS_DIR to where it is."
PUBLIC_KEY="$REPO_DIR/firmware/keys/fw_signing_pub.pem"
if [ "$without_key" = true ]; then
  [ "$keep" = true ] && [ "$upload" = false ] && [ -z "$version" ] \
    || die "--without-key builds no release: use it with --keep --no-upload"
else
  [ "${#cmake_args[@]}" -eq 0 ] \
    || die "--cmake-arg builds a check image, never a release: use it with --keep --no-upload --without-key"
  [ -f "$KEY" ] || die "the signing key was not found at $KEY" \
    "See secrets/README.md. An image signed with another key will not install on a board." \
    "To set up a board without it: --keep --no-upload --without-key (scripts/board/new-board.sh does)."
fi

work="$(mktemp -d)"
version_before="$work/VERSION.before"
cp "$VERSION_FILE" "$version_before"
built=false
finish() {
  # A build that failed has used no number.
  [ "$built" = true ] || cat "$version_before" > "$VERSION_FILE"
  # A build without the key puts binaries/ back as it was, also when it stops part way: a failed check or
  # Ctrl-C after the build stored its image would otherwise leave a throwaway-signed latest.signed.bin, and
  # store_binary.py's pruning could have removed an older image. Only from a complete copy.
  if [ "$without_key" = true ] && [ -f "$work/binaries.complete" ]; then
    find "$REPO_DIR/binaries" -maxdepth 1 -type f -exec rm -f {} +
    find "$work/binaries" -maxdepth 1 -type f -exec cp -p {} "$REPO_DIR/binaries/" \;
  fi
  rm -rf "$work"
}
trap finish EXIT
# Ctrl-C has to go through the same way.
trap 'exit 130' INT TERM

if [ -n "$version" ]; then
  IFS=. read -r major minor patch <<< "$version"
  set_version "$major" "$minor" "$patch"
elif [ "$keep" = false ]; then
  # shellcheck disable=SC2046
  set_version $(next_version)
fi
expected="$(field VERSION_MAJOR).$(field VERSION_MINOR).$(field PATCHLEVEL)+$(field VERSION_TWEAK)"

log="$work/build.log"
"$NRFUTIL" sdk-manager toolchain env --ncs-version "$NCS_VERSION" --as-script sh > "$work/env.sh"
# shellcheck disable=SC1091
. "$work/env.sh"
export ZEPHYR_BASE="$NCS_DIR/zephyr"
export CMAKE_BUILD_PARALLEL_LEVEL="$jobs"

build_name="$(basename "$BUILD_DIR")"
key_args=()
# The application with the Memfault SDK (firmware/app/sysbuild.cmake adds memfault.conf and memfault.overlay).
feature_args=()
[ "$memfault" = false ] || feature_args=("-DSB_CONFIG_APP_MEMFAULT=y")
if [ "$without_key" = true ]; then
  # A throwaway key for the application, which lives as long as this build, and the team's public key for the
  # bootloader (firmware/app/sysbuild.cmake). What the build puts in binaries/ is put back as it was.
  python3 -I -c 'import sys
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
key = ec.generate_private_key(ec.SECP256R1())
open(sys.argv[1], "wb").write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                serialization.NoEncryption()))' "$work/throwaway.pem" \
    || die "a throwaway key could not be made" "That takes the Python package cryptography, which the SDK's toolchain has."
  # A string option of Kconfig is given in quotes.
  key_args=("-DSB_CONFIG_BOOT_SIGNATURE_KEY_FILE=\"$work/throwaway.pem\"" "-DCRANIUM_BOOTLOADER_KEY=$PUBLIC_KEY")
  # Every file at the top of binaries/: the build adds its image and prunes old ones (tools/store_binary.py).
  mkdir -p "$work/binaries"
  find "$REPO_DIR/binaries" -maxdepth 1 -type f -exec cp -p {} "$work/binaries/" \;
  touch "$work/binaries.complete"
  echo "No signing key: the bootloader takes the team's public key, and the application a throwaway key."
fi
with=""
[ "$memfault" = false ] || with=", with Memfault,"
echo "Building firmware $expected for the $board_type$with with $jobs jobs. This takes a minute or two."
if ! (cd "$NCS_DIR" && nice -n 5 west build -p always -d "$BUILD_DIR" -b "$BOARD" \
    --sysbuild "$REPO_DIR/firmware/app" -- ${key_args[@]+"${key_args[@]}"} ${pi_args[@]+"${pi_args[@]}"} \
    ${feature_args[@]+"${feature_args[@]}"} ${cmake_args[@]+"${cmake_args[@]}"} ) > "$log" 2>&1; then
  mkdir -p "$BUILD_DIR"
  cp "$log" "$BUILD_DIR/last-build.log"
  grep -E "error:|FATAL_ERROR|CMake Error" "$log" | head -10 >&2 || true
  die "the build failed" "The whole log is in $build_name/last-build.log."
fi
cp "$log" "$BUILD_DIR/last-build.log"

name="${name_prefix}${expected%+*}-${expected#*+}.signed.bin"
file="$REPO_DIR/binaries/$name"
[ -f "$file" ] || die "the build left no image at binaries/$name"
cmp -s "$BUILD_DIR/app/zephyr/zephyr.signed.bin" "$REPO_DIR/binaries/$latest.signed.bin" \
  || die "binaries/$latest.signed.bin is not the image that was just built"
if ! cmp -s "$file" "$REPO_DIR/binaries/$latest.signed.bin"; then
  # tools/store_binary.py never replaces a released image that git keeps: a rebuild of that version goes only to
  # latest.*. A check build (local CI's, on a head that keeps its own version's image) goes on with what it built;
  # a release build of a version that is already released does not.
  if [ "$without_key" = true ] && git -C "$REPO_DIR" ls-files --error-unmatch "binaries/$name" > /dev/null 2>&1; then
    echo "binaries/$name is the released $expected, which git keeps; this check build goes on with binaries/$latest.signed.bin."
    file="$REPO_DIR/binaries/$latest.signed.bin"
  else
    die "binaries/$latest.signed.bin is not binaries/$name" \
      "A release build of a version that git already keeps: give it a new version (--version, or no --keep)."
  fi
fi

# The board type and the flash layout, as the image itself says them, under its signature.
# tools/store_binary.py, which the build runs, does not write them: this adds them to both records of
# this image. The layout the build was configured with is in its .config.
board="$(python3 -I "$REPO_DIR/tools/check_image.py" --board "$file")" \
  || die "the image does not say its board type, or its protected TLV area does not verify" \
    "Every image from 1.13.0 carries it: see \"Board type and compatibility\" in firmware/README.md."
[ "$board" = "$board_type" ] || die "the image says it is for $board, and this build is for $board_type"
layout="$(python3 -I "$REPO_DIR/tools/check_image.py" --layout "$file")" \
  || die "the image does not say its flash layout, or its protected TLV area does not verify"
configured="$(awk -F= '$1 == "CONFIG_APP_IMAGE_LAYOUT" { print $2 }' "$BUILD_DIR/app/zephyr/.config")"
[ "$layout" = "$configured" ] \
  || die "the image says flash layout $layout, and the build was configured for ${configured:-none}"
record="binaries/${name%.signed.bin}.json"
python3 -I - "$board" "$layout" "$REPO_DIR/binaries/$latest.json" "$REPO_DIR/$record" <<'EOF' \
  || die "the board type and layout could not be written into binaries/$latest.json and $record"
import json, sys
board, layout = sys.argv[1], int(sys.argv[2])
for path in sys.argv[3:]:
    with open(path) as source:
        record = json.load(source)
    # After "bluetooth", where store_binary.py puts what the image can do.
    updated = {}
    for key, value in record.items():
        if key not in ("board", "layout"):
            updated[key] = value
        if key == "bluetooth":
            updated["board"] = board
            updated["layout"] = layout
    updated.setdefault("board", board)
    updated.setdefault("layout", layout)
    with open(path, "w") as target:
        target.write(json.dumps(updated, indent=2) + "\n")
EOF

python3 -I - "$REPO_DIR/binaries/$latest.json" "$expected" "$board_type" <<'EOF' || die "binaries/$latest.json does not match this build"
import json, sys
info = json.load(open(sys.argv[1]))
if info.get("version") != sys.argv[2]:
    sys.exit(f"it says {info.get('version')}, and this build is {sys.argv[2]}")
if info.get("board", "nrf7002dk") != sys.argv[3]:
    sys.exit(f"it says it is for {info.get('board', 'nrf7002dk')}, and this build is for {sys.argv[3]}")
print()
print(f"Version   {info['version']}")
print(f"Board     {info.get('board', 'not recorded')}, flash layout {info.get('layout', 'not recorded')}")
print(f"File      binaries/{info['file']}")
print(f"Size      {info['size']:,} bytes, of a 933,888 byte slot")
print(f"SHA-256   {info['sha256']}")
print(f"Commit    {info['commit']}")
EOF

# The bootloader must take exactly the team's public key: the one in its build is compared with
# firmware/keys/fw_signing_pub.pem, so that no build, with the key or without, makes a bootloader that takes
# images signed with another.
python3 -I - "$BUILD_DIR/mcuboot/zephyr/autogen-pubkey.c" "$PUBLIC_KEY" <<'EOF' \
  || die "the bootloader in $build_name/ does not take the team's public key" \
    "No board may get it. See secrets/README.md, and build again."
import base64, re, sys
built = bytes(int(byte, 16) for byte in re.findall(r"0x([0-9a-fA-F]{2})", open(sys.argv[1]).read()))
pem = open(sys.argv[2]).read()
team = base64.b64decode("".join(line for line in pem.splitlines() if line and not line.startswith("-----")))
if built != team:
    sys.exit("the bootloader's key is not firmware/keys/fw_signing_pub.pem")
EOF
echo "The bootloader takes the team's public key, firmware/keys/fw_signing_pub.pem."

if [ "$without_key" = true ]; then
  # Its application is signed with the throwaway key, which no board takes: it goes nowhere.
  find "$REPO_DIR/binaries" -maxdepth 1 -type f -exec rm -f {} +
  find "$work/binaries" -maxdepth 1 -type f -exec cp -p {} "$REPO_DIR/binaries/" \;
  built=true
  echo
  echo "Built without the signing key, in $build_name/: the bootloader for the board, and an application no board"
  echo "starts. binaries/ is as it was. The board gets the golden image and a release, signed with the team's key."
  exit 0
fi

if command -v node > /dev/null; then
  if ! node "$REPO_DIR/cloud/api/verify-image.mjs" "$file" > "$work/verify.txt" 2>&1; then
    cat "$work/verify.txt" >&2
    die "the image failed the signature check" \
      "A build signed with another key will not install: see secrets/README.md."
  fi
  echo "Signature checked with this project's public key."
else
  echo "node was not found, so the signature was not checked here. The console checks it on upload."
fi
built=true

echo
if git -C "$REPO_DIR" status --porcelain -- firmware tools 2>/dev/null \
    | grep -qv ' firmware/app/VERSION$'; then
  echo "warning: firmware has uncommitted changes, so this image does not match any one commit."
elif ! git -C "$REPO_DIR" diff --quiet -- firmware/app/VERSION 2>/dev/null; then
  echo "firmware/app/VERSION now says ${expected%+*}, and that change is not committed."
fi

if [ "$upload" = false ]; then
  echo "Next: upload binaries/$name on the console's Firmware page, or run scripts/firmware/upload-to-console.sh."
  if [ "$memfault" = true ]; then
    echo "Memfault gets nothing either: while build/ holds this image, run tools/memfault_upload.py --build build."
  fi
  exit 0
fi

# A build with Memfault (docs/memfault.md): the ELF's symbols, without which Memfault cannot read a coredump
# of this image, and the image as a release there. Only with an organization token and the project's
# slugs; without them it says so in one line. A failure here leaves the console's upload as it is.
if [ "$memfault" = true ]; then
  echo
  if ! python3 -I "$REPO_DIR/tools/memfault_upload.py" --build "$BUILD_DIR"; then
    echo "warning: Memfault did not get all of this build: see above. Run tools/memfault_upload.py --build build" \
      "again while build/ holds it." >&2
  fi
fi

echo
commit="$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("commit", "unknown"))' \
  "$REPO_DIR/binaries/$latest.json")"
notes="Built by scripts/firmware/build.sh from commit $commit"
case "$commit" in
  *+uncommitted) notes="$notes: firmware/ had changes that are in no commit" ;;
esac
set +e
prod_note
"$REPO_DIR/scripts/firmware/upload-to-console.sh" "$file" "$notes"
uploaded=$?
set -e
case "$uploaded" in
  0) echo "Deploy it to a board on the console's Firmware page, or with scripts/firmware/ota.sh." ;;
  2) echo "The image is in binaries/$name: upload it on the console's Firmware page by hand." ;;
  *)
    echo "warning: built, but not uploaded: see above. The image is in binaries/$name." >&2
    exit 3 ;;
esac
