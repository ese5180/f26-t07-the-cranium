#!/usr/bin/env bash
#
# Upload a Raspberry Pi OS update file (pi/cranium_ota.py make) to the console with an API token, as the
# Firmware page's Pi OS section would: it describes the file, sends it to S3 at the address the console
# gives back, and asks the console to check what arrived. It only uploads: no board gets it until a
# person deploys it on the console.
#
#   scripts/console/upload-pi-os-update.sh cranium-os-1.3.0-from-1.2.1.update
#   scripts/console/upload-pi-os-update.sh <file.update> "notes for the release"
#   scripts/console/upload-pi-os-update.sh --deploy <thing> <file.update>   then deploy it to that one board
#
# With --deploy, once the update is on the console and checked, it is deployed to the board named by its
# AWS IoT thing name (cranium-..., as the board's boot box says), as Deploy on the Firmware page does: the
# console sends the package that starts from the version the board's Pi reports, and refuses one that is
# not newer. One board only, on purpose.
#
# The token comes from CRANIUM_TOKEN, or else from ~/.cranium/console-token, which must be a plain file
# of your own with mode 600. Make one on the console under Developer > API tokens; its owner must be a
# release manager. The console's address comes from CRANIUM_CONSOLE_URL, or else from ConsoleUrl in
# cloud/.deploy/outputs.json.
#
# Before anything is sent, the file is read as the Pi reads it: a tar whose first members are
# manifest.json and manifest.sig. The console checks the manifest, and the signature when the stack has
# the Pi OS public key, before it stores anything; a version is registered once. A version that is
# already there with the same bytes counts as uploaded; with other bytes it is an error. The token and the
# upload's address are never printed and never put on a command line.
#
# Exit status: 0 uploaded or already there, 1 refused or failed, 2 no token, so nothing was tried.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOKEN_FILE="$HOME/.cranium/console-token"
OUTPUTS="$REPO_DIR/cloud/.deploy/outputs.json"

die() {
  echo "error: $1" >&2
  [ $# -lt 2 ] || echo "$2" >&2
  exit 1
}

usage() {
  sed -n '3,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

deploy_to=""
case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  '') usage >&2; exit 1 ;;
  --deploy)
    [ $# -ge 3 ] || { usage >&2; exit 1; }
    deploy_to="$2"
    shift 2
    [[ "$deploy_to" =~ ^[A-Za-z0-9_:-]{1,128}$ ]] || die "not a thing name: $deploy_to" \
      "Give the board's AWS IoT thing name, for example cranium-8e134fd93da96a19."
    ;;
esac

file="$1"
notes="${2:-Uploaded by scripts/console/upload-pi-os-update.sh}"
[ -f "$file" ] || die "no update file at $file"
command -v curl > /dev/null || die "curl was not found"
command -v python3 > /dev/null || die "python3 was not found"

read -r -d '' HELPER <<'PY' || true
import hashlib, json, os, re, stat, sys, tarfile

def say(value, limit=300):
    return re.sub(r'[^\x20-\x7e]', '?', str(value))[:limit]

def load(path):
    try:
        with open(path, encoding='utf-8') as file:
            return json.load(file)
    except (OSError, ValueError):
        return None

def quoted(value):
    # A value in a curl config file: in double quotes, with \ and " escaped.
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'

command, *args = sys.argv[1:]
if command == 'stat':
    info = os.lstat(args[0])
    print(f"{stat.S_IMODE(info.st_mode):o} {info.st_uid} {int(stat.S_ISREG(info.st_mode))} {os.getuid()}")
elif command == 'outputs':
    data = load(args[0])
    value = data.get('ConsoleUrl') if isinstance(data, dict) else None
    print(value if isinstance(value, str) else '')
elif command == 'describe':
    # What the Firmware page sends: manifest.json as text, manifest.sig in hex, the size and the SHA-256.
    path, notes, out = args
    try:
        with tarfile.open(path, 'r:') as tar:
            members = tar.getmembers()
            if len(members) < 2 or members[0].name != 'manifest.json' or members[1].name != 'manifest.sig':
                sys.exit('not an update file: its first members are not manifest.json and manifest.sig')
            manifest = tar.extractfile(members[0]).read().decode('utf-8')
            signature = tar.extractfile(members[1]).read()
    except (tarfile.TarError, UnicodeDecodeError) as error:
        sys.exit(f'not an update file: {say(error)}')
    try:
        parsed = json.loads(manifest)
        version = parsed['version']
        start = (parsed.get('from') or {}).get('version') or 'full'
        down = parsed.get('downgrade') is True
    except (ValueError, KeyError, AttributeError, TypeError):
        sys.exit('not an update file: manifest.json is not an update\'s manifest')
    if len(signature) != 64:
        sys.exit(f'not an update file: manifest.sig is {len(signature)} bytes, not 64')
    digest, size = hashlib.sha256(), 0
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            digest.update(chunk)
            size += len(chunk)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'manifest': manifest, 'signature': signature.hex(), 'size': size,
                   'sha256': digest.hexdigest(), 'notes': say(notes, 500)}, f)
    # The console keeps a downgrade under "<version>-from-<start>": a version is used once.
    key = f"{version}-from-{start}" if down else version
    print(say(version, 40), say(start, 40), size, digest.hexdigest(), say(key, 80))
elif command == 'put-config':
    # The upload's address and headers, from the console's answer, into a curl config file (mode 600).
    reply, out, local = args
    data = load(reply)
    upload = data.get('upload') if isinstance(data, dict) else None
    url = upload.get('url') if isinstance(upload, dict) else None
    allowed = r'https://[^\s"]+' if local != '1' else r'https?://[^\s"]+'
    if not isinstance(url, str) or not re.fullmatch(allowed, url):
        sys.exit('the console gave no upload address')
    if (upload.get('method') or 'PUT') != 'PUT':
        sys.exit('the console asked for another method than PUT')
    lines = ['url = ' + quoted(url)]
    for name, value in (upload.get('headers') or {}).items():
        if re.fullmatch(r'[A-Za-z0-9-]{1,64}', str(name)) and re.fullmatch(r'[\x20-\x7e]{0,1024}', str(value)):
            lines.append('header = ' + quoted(f'{name}: {value}'))
    fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write('\n'.join(lines) + '\n')
elif command == 'update':
    # status and sha256 of the update the console answered with.
    data = load(args[0])
    update = data.get('update') if isinstance(data, dict) else None
    if not isinstance(update, dict):
        print('? ?')
    else:
        print(say(update.get('status', '?'), 20), say(update.get('sha256', '?'), 64))
elif command == 'listed':
    # Of GET /api/pi-os: the version's status and SHA-256, or nothing.
    data, version = load(args[0]), args[1]
    for update in (data or {}).get('updates', []) if isinstance(data, dict) else []:
        if isinstance(update, dict) and update.get('key', update.get('version')) == version:
            print(say(update.get('status', '?'), 20), say(update.get('sha256', '?'), 64))
            break
elif command == 'deploy-body':
    thing, note, out = args
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'things': [thing], 'note': say(note, 200)}, f)
elif command == 'deployment':
    # The deployment the console made: its id, and the package it sends (from which version, or full).
    data = load(args[0])
    deployments = data.get('deployments') if isinstance(data, dict) else None
    first = deployments[0] if isinstance(deployments, list) and deployments and isinstance(deployments[0], dict) else {}
    print(say(first.get('id', '?'), 80))
elif command == 'error':
    data = load(args[0])
    error = data.get('error') if isinstance(data, dict) else None
    if isinstance(error, dict):
        print(f"{say(error.get('message', ''))} ({say(error.get('code', ''), 64)})")
    elif isinstance(data, dict) and isinstance(data.get('message'), str):
        print(f"{say(data['message'])} (from the gateway)")
    else:
        print('an answer the script could not read')
PY

py() {
  python3 -I -c "$HELPER" "$@"
}

# The token, from the environment or from its file.
if [ -n "${CRANIUM_TOKEN:-}" ]; then
  token="$CRANIUM_TOKEN"
  source_name="CRANIUM_TOKEN"
  unset CRANIUM_TOKEN
elif [ -e "$TOKEN_FILE" ]; then
  read -r mode owner regular me <<< "$(py stat "$TOKEN_FILE")" || die "$TOKEN_FILE cannot be read"
  [ "$regular" = 1 ] || die "$TOKEN_FILE is not a plain file" "Put the token itself there, not a link."
  [ "$owner" = "$me" ] || die "$TOKEN_FILE belongs to another user" "Make it yours, with mode 600."
  [ "$mode" = 600 ] || die "$TOKEN_FILE can be read or changed by others (mode $mode)" \
    "Make it readable by you alone: chmod 600 $TOKEN_FILE"
  token=""
  IFS= read -r token < "$TOKEN_FILE" || true
  source_name="$TOKEN_FILE"
else
  echo "Not uploaded: no API token. Make one on the console (Developer > API tokens), and keep it in" >&2
  echo "$TOKEN_FILE with mode 600, or set CRANIUM_TOKEN." >&2
  exit 2
fi
token="${token//[[:space:]]/}"
[[ "$token" =~ ^crn_[A-Za-z0-9_-]{43}$ ]] || die "the API token in $source_name is not one the console makes" \
  "A token is crn_ and 43 more characters. Make one on the console: Developer > API tokens."

# The console's address. Plain http only for a console on this computer.
console_url="${CRANIUM_CONSOLE_URL:-}"
if [ -z "$console_url" ]; then
  [ -f "$OUTPUTS" ] || die "the console's address is not known" \
    "Set CRANIUM_CONSOLE_URL=https://<console>, for example https://craniumiot.com, or run cloud/deploy.sh."
  console_url="$(py outputs "$OUTPUTS")"
fi
console_url="${console_url%/}"
[[ "$console_url" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]] || die "not the address of a console: $console_url"
local_console=0
case "$console_url" in
  https://*) protocols='=https' ;;
  http://127.0.0.1|http://127.0.0.1:*|http://localhost|http://localhost:*) protocols='=http,https'; local_console=1 ;;
  *) die "the console's address must start with https://: $console_url" ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(umask 077 && printf 'header = "Authorization: Bearer %s"\n' "$token" > "$work/auth")
token=""
reply="$work/reply.json"

described="$(py describe "$file" "$notes" "$work/body.json")" \
  || die "$file is not a Pi OS update file" "Make one with pi/cranium_ota.py make."
read -r version start size sha256 key <<< "$described"
[[ "$version" =~ ^[0-9]+(\.[0-9]+)*$ ]] || die "the update's version is not whole numbers between dots: $version"
[ "$key" = "$version" ] || echo "A downgrade, signed as one: back to $version from $start (kept on the console as $key)."

api() {
  local method="$1" path="$2" body="${3:-}"
  local args=(-q --silent --show-error --proto "$protocols" --max-redirs 0 --max-time 120 --config "$work/auth"
    --output "$reply" --write-out '%{http_code}' --request "$method" --header 'accept: application/json')
  [ -z "$body" ] || args+=(--header 'content-type: application/json' --data-binary "@$body")
  : > "$reply"
  http_status="$(curl "${args[@]}" "$console_url/api/t$path" 2> "$work/curl.err")" || http_status=000
}

fail_on() {
  case "$http_status" in
    000) die "the console at $console_url could not be reached" "$(tr -cd '\40-\176' < "$work/curl.err" | head -c 300)" ;;
    401) die "the console did not accept the API token" \
           "It is unknown, revoked or expired. Make a new one on the console: Developer > API tokens." ;;
    403) die "the console refused: $(py error "$reply")" "The token's owner must be a release manager." ;;
    *) die "$1 ($http_status): $(py error "$reply")" ;;
  esac
}

# With --deploy: the version to that one board, as Deploy on the Firmware page does.
deploy_if_asked() {
  [ -n "$deploy_to" ] || return 0
  echo "Deploying Pi OS update $version to $deploy_to."
  py deploy-body "$deploy_to" "Deployed by scripts/console/upload-pi-os-update.sh" "$work/deploy.json"
  api POST "/pi-os/$key/deploy" "$work/deploy.json"
  [ "$http_status" = 201 ] || fail_on "the console did not deploy it"
  echo "Deployed: $(py deployment "$reply"). The board downloads it and offers it to its Pi; follow it on the"
  echo "Firmware page or on the board's serial console (STATUS|update, STATUS|pi)."
}

echo "Pi OS update $version ($( [ "$start" = full ] && echo 'full image' || echo "delta from $start"), $size bytes)."
# First what the console has: an update it holds already, with these bytes, is not described again (the console
# would refuse it as "already registered", and the activity log would show that refusal before every --deploy).
api GET /pi-os
[ "$http_status" = 200 ] || fail_on "the console's list of Pi OS updates could not be read"
read -r status listed_sha <<< "$(py listed "$reply" "$key")"
if [ -n "${status:-}" ]; then
  if [ "$listed_sha" = "$sha256" ] && [ "$status" = active ]; then
    echo "Pi OS update $version is on the console already, with these same bytes, and checked."
    deploy_if_asked
    exit 0
  fi
  if [ "$listed_sha" != "$sha256" ]; then
    die "the console already has a Pi OS update $version ($status), with other bytes" \
      "A version is used once: make the update again with a higher version."
  fi
fi
echo "Describing it to the console."
api POST /pi-os "$work/body.json"
[ "$http_status" = 201 ] || fail_on "the console refused the update"

py put-config "$reply" "$work/put" "$local_console" || die "the console's answer had no upload address"
echo "Sending the file to the firmware bucket."
put_status="$(curl -q --silent --show-error --proto "$protocols" --max-redirs 0 --max-time 600 --config "$work/put" \
  --upload-file "$file" --output "$work/put-reply" --write-out '%{http_code}' 2> "$work/curl.err")" || put_status=000
case "$put_status" in
  200|201|204) ;;
  000) die "the file could not be sent" "$(tr -cd '\40-\176' < "$work/curl.err" | head -c 300)" ;;
  *) die "the bucket refused the file ($put_status)" "$(tr -cd '\40-\176' < "$work/put-reply" | head -c 300)" ;;
esac

echo "Asking the console to check what arrived."
api POST "/pi-os/$key/verify"
[ "$http_status" = 200 ] || fail_on "the console could not check the file"
read -r status checked_sha <<< "$(py update "$reply")"
[ "$status" = active ] || die "the console did not take it: it says $status" "$(py error "$reply")"
[ "$checked_sha" = "$sha256" ] || die "the console checked another file than this one ($checked_sha)"
echo "Uploaded and checked: Pi OS update $version is active on the console."
if [ -z "$deploy_to" ]; then
  echo "No board gets it until it is deployed: on the Firmware page, in Raspberry Pi OS updates, or with --deploy."
fi
deploy_if_asked
