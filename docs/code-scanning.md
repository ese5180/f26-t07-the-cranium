# Code scanning

GitHub code scanning runs CodeQL (`.github/workflows/codeql.yml`) over the JavaScript, the Python and the workflows,
with the security-extended queries, and lists what it finds as alerts on the repository's Security tab
([ci.md](ci.md#what-runs)). Kotlin and Swift need full builds and are left out.

**The alerts are from the last scan, on 2026-11-20.** GitHub Actions is off for this repository since 2026-11-24
([ci.md](ci.md#local-ci-github-actions-is-off)), so no new scan has run and the Security tab still shows the alerts
fixed below as open; they close on the next scan that sees the fix. `scripts/ci/local-ci.sh` runs the same analysis
when the CodeQL CLI is installed, and fails on any result.

Of the 35 alerts, 3, 4, 5 and 11 were closed by earlier scans. Every other alert is either fixed here or a false
positive, with its reason below. No alert is left open.

## Fixed

| Alert | Rule | Fix |
| --- | --- | --- |
| 30 | `js/redos` | `apps/desktop/scripts/version-of.mjs`: each indented line of `extraMetadata` now starts with exactly one `[ \t]` before `.*`, so it can be read only one way; a malformed file can no longer hang the release job |
| 12, 13 | `js/incomplete-sanitization` | `cloud/web/test/views.test.mjs`: `escaped()` escapes every regex metacharacter, and the run-title match uses it |
| 35 | `js/incomplete-sanitization` | `cloud/web/test/site.test.mjs`: `rule()` escapes every regex metacharacter |
| 14 | `js/bad-tag-filter` | `cloud/web/test/customer.test.mjs`: the "no inline script" check takes `</script >`, `</script foo>` and `</script/>` as end tags, and not `</scriptx>` |
| 15 | `js/bad-tag-filter` | `cloud/web/test/site.test.mjs`: the same end-tag pattern |
| 18, 19, 21 | `js/incomplete-url-substring-sanitization` | `cloud/web/test/app.test.mjs`: the fake router and the "every API request went to the console" check match the origin plus `/`, not a bare prefix |
| 20 | `js/incomplete-url-substring-sanitization` | `cloud/web/test/bridge.test.mjs`: the "only the user pool API was called" check matches the origin plus `/` |
| 23 | `js/unnecessary-use-of-cat` | `cloud/api/test/publish.test.mjs`: reads `apps/android/build-release.sh` with `readFileSync`, not a `cat` process |

## False positives

These stay open on the Security tab until someone dismisses them there; the reason for each is here.

| Alert | Rule | File | Why it is not a problem |
| --- | --- | --- | --- |
| 32, 33, 34 | `py/clear-text-logging-sensitive-data` | `tools/cranium_secrets.py` | The three prints (lines 99, 109, 114) print only file-system paths: `WIFI` is `local.WIFI_SECRETS` (`~/.cranium/wifi_secrets.h`) and `SECRETS` is `local.LOCAL_DIR` (`~/.cranium`). CodeQL flags them only because of those names. The passphrase only ever goes to `os.fdopen().write` or to sudo's stdin, never to stdout |
| 1 | `py/clear-text-logging-sensitive-data` | `tools/provision_device.py` | `provision_wifi` (line 139) prints only the SSID and the security type. CodeQL taints them because they come out of the same `read_wifi_secrets()` tuple as the passphrase, which is sent only to the board |
| 2 | `py/clear-text-logging-sensitive-data` | `tools/provision_device.py` | `show()` (line 341) prints the board's `STATUS` key/value lines. In `firmware/app/src/console_cmd.c`, `wifi password`, `private key` and `certificate` are `set_or_unset()` flags and `bt passkey` is a state name, so no secret value is ever printed |
| 31 | `js/http-to-file-access` | `apps/desktop/src/lib/store.mjs` | Writing the downloaded bundle to disk is the store's whole job. No file name comes from the server: objects are written to `objects/<sha256>`, where the SHA-256 has passed `manifest.mjs`'s `/^[0-9a-f]{64}$/` check, plus the fixed `state.json` and `current.json`. `fetchObject` writes a body only after its size and SHA-256 match the validated manifest, and `bodyOf` caps the size |
| 16, 17 | `js/biased-cryptographic-random` | `cloud/web/src/site/assets/live.js` | `random()` (`getRandomValues` / 2**32, line 75) is used only at line 154 to stretch a reconnect delay by up to 25%, so that a team's pages do not all reconnect at once. Nothing security-relevant depends on it being exactly uniform, and the bias from `Math.round` on a millisecond delay does not matter |
| 7, 8, 9, 10 | `js/insufficient-password-hash` | `apps/android/app/src/test/resources/srp/make-vectors.mjs`, `apps/ios/CraniumKit/Tests/srp-vectors.mjs`, `cloud/web/test/cognito.mjs` | The Cognito SRP stand-in and the test-vector generators for the iOS and Android SRP code. SHA-256 and HMAC-SHA256 are the hashes the SRP-6a/Cognito protocol prescribes (x = H(salt \| H(pool user:password)), the claim HMAC), reproduced so the clients can be checked against what Cognito accepts. No password is stored, and the algorithm cannot change without breaking compatibility with Cognito |
| 27, 28, 29 | `js/user-controlled-bypass` | `cloud/dev/preview.mjs`, `cloud/web/test/cognito.mjs` | The local stand-ins for Cognito: the preview's managed-login routes (`path === '/oauth2/authorize'`) and the user-pool API's `ChallengeName` dispatch (`PASSWORD_VERIFIER`, `SOFTWARE_TOKEN_MFA`). They route on the request exactly as the real service does, and each handler still checks the SRP claim, the code or PKCE itself. Nothing in `cloud/dev` is packaged or deployed, and `cognito.mjs` is test scaffolding |
| 25, 26 | `js/file-system-race` | `cloud/web/test/history.test.mjs`, `cloud/web/test/versions.test.mjs` | Each test stats and then reads a file that its own child process has just written into the test's private temporary directory, to check its mode and its contents. Nothing else touches the file, and no decision about access depends on the stat |
| 22 | `js/shell-command-injection-from-environment` | `cloud/web/test/history.test.mjs` | The shell command is the constant `'umask 077; exec "$0" "$@"'`. `process.execPath` and the script's arguments reach it as separate argv entries (`$0` and `$@`, quoted), never spliced into the command text, so the path cannot inject anything |
| 24 | `js/file-access-to-http` | `cloud/dev/preview.test.mjs` | The test uploads a committed fixture image (`fixture(file)`, base64) to the local preview server on a loopback address to exercise the upload flow. No local data leaves the machine |
| 6 | `py/overly-permissive-file` | `firmware/tests/hil/test_check_image.py` | `test_a_token_file_others_can_read_is_refused` deliberately sets a dummy `crn_x` token in a `TemporaryDirectory` to `0o644`, to prove that `check_image.console_token()` refuses a world-readable token, then restores `0o600`. The permissive mode is what the test is about |

## Left open

None: every fix passed review.
