# Cranium IoT platform: feature catalog

As of 2026-12-01, when the project ended. Every feature of the platform, as a reference for building other IoT devices.

## How to use this catalog

Cranium is a complete IoT fleet platform: firmware on Nordic nRF7002 DK boards, a cloud console on AWS, phone and desktop apps, and a customer website. Every feature here can be lifted into a new IoT product.

- **Firmware** (`firmware/`): Zephyr / nRF Connect SDK app, MCUboot bootloader, AWS IoT over Wi-Fi, Bluetooth update and offline mode.
- **Cloud and console** (`cloud/`): AWS SAM stack (API, IoT jobs, device shadow, state table) and the team console at console.craniumiot.com.
- **Apps** (`apps/`): iPhone, Android, Electron desktop and native Mac apps, all hosting the same web bundle.
- **Customer site**: craniumiot.com, for the people who own the devices.

Each entry says what the feature does, how it works, where it lives in the repo and what to change to reuse it on another device. New features are added here as they merge; the last section logs each addition.

## Firmware features

The firmware is one Zephyr application (`firmware/app`) behind MCUboot, documented section by section in `firmware/README.md`. Versions and memory per release are in `firmware/CHANGELOG.md`.

| Feature | What it does | Since | Where | Reuse notes |
| --- | --- | --- | --- | --- |
| Cloud update (OTA) | Takes an AWS IoT job, downloads a signed image, checks it, swaps on restart, confirms or rolls back | 1.0 | `src/ota/ota.c` | Any MCUboot device with a network link; keep the job states and the rollback trial |
| Signed images | Every image is signed; the bootloader holds only the public key | 1.0 | `firmware/keys/`, `scripts/firmware/build.sh` | Keep the private key off CI; build and sign on a trusted machine |
| Update recovery | Interrupted, cancelled, stalled and refused updates each have a defined end state | 1.x | README "When an update fails" | The same table works for any OTA design |
| Stuck detection | Restarts a board whose Wi-Fi chip or update hangs, and reports why | 1.7.0 | `src/policy/stuck_policy.h` | Watch progress, not just liveness |
| Golden image | One sealed image in external flash that only the bootloader restores, from a button held at boot | 1.x | README "Golden image", `sysbuild/mcuboot/golden` | The last way back with no laptop, Wi-Fi or cloud |
| Golden image promotion | Replaces the golden image over the air with a record signed by an offline golden key; the bootloader checks it, keeps a counter that only goes up, and seals only the confirmed image that runs | 1.19.3 | README "Golden image", `golden/src/golden_record.h`, `src/ota/golden_promote.c`, `tools/golden_promote.py` | A second key for the way back, so a stolen image key cannot change it; needs one debug-port flash of the bootloader per board |
| Pi OS updates (tryboot) | Downloads the Pi's own A/B update file (Demetrius's tryboot design) onto the SD card's file area with resume, checks its SHA-256 as read back, and offers it to the Pi over its link (FILE_INFO, FILE_READ); the Pi says what it runs (its `cranium-update status` line, as a message) and how the update went (RESULT: applied, confirmed, rolled back, refused), which ends the `pi_os` job; the heartbeat's `pi.os` carries both | 1.20.0 (#58; the streamed form of 1.20.2 ran on hardware with the Pi's `cranium-update fetch`, the card path never did) | `docs/pi-os-update.md`, `src/pi/pi_os.c`, `src/pi/pi_dlink.c`, `tools/pi_os_sim.py` | Any target that applies its own signed update and only needs the file and a channel back; the file area, frames and job decisions are plain C with host tests |
| Pi delta updates | Keeps the Raspberry Pi's image on an SD card and brings it up to date by downloading only the blocks whose hash changed (signed block manifest, HTTP ranges, each block checked before it is written, resume after a power cut); the Pi takes the changed blocks over its message link, SPI (INFO, MANIFEST, CHANGED, READ); the board reports its card (`pi`: state, version, generation, progress) with every heartbeat, which the console reads | 1.20.0 (#58; never run on hardware) | `docs/pi-delta-update.md`, `src/pi/`, `tools/pi_image.py`, `tools/pi_delta_sim.py` | Any device that must update a large image over a slow link; the manifest, card layout and protocol are plain C with host tests |
| Pi OS updates with no SD card | On the Pi build, streams the Pi's OS update from the server as the Pi reads it, with three 1 KiB read-ahead windows in RAM instead of the card; a read the windows do not hold yet is answered "busy" and the Pi asks again; the Pi still checks the file's SHA-256 and signature; Pi delta-image jobs, which need the card, fail as `sd_absent` | 1.20.2 (Demetrius; run on a board with Pi OS 1.3.0, kept) | `docs/pi-os-update.md` "Streaming, with no SD card", `src/pi/pi_stream.c`, `src/pi/pi_delta_ota.c`, `pi/cranium_fetch.py` | Any device whose storage fails or is missing; the Pi must wait through busy answers (up to 600 rounds) |
| Bluetooth pairing on the Pi build | The Pi build's Button 1 window (5 s hold) opens a passkey-protected pairing link that shows the board's status and hardware id over the offline service, so customer QR pairing works on the image that updates the Pi; pair-only: no MCUmgr, so no firmware over Bluetooth, and Pi and cloud updates are unchanged | 1.20.3 (CRDEMI0001 runs it; no pairing test on a board recorded) | `CONFIG_APP_BT_PAIR_ONLY`, `firmware/app/pi_delta_bt.conf`, `src/bt/bt_ota.c`, `tools/memory_budgets.json` | Drop the upload stack to fit pairing beside a large feature; the Pi build's floors are now 41,984 flash and 2,048 RAM; the network core must run the Bluetooth controller |
| Serial recovery | MCUboot takes an image over UART | 1.x | README "Serial recovery" | Needs neither Wi-Fi nor a debugger |
| Factory mode | A board with no valid ID boots into setup, off the network | 1.x | README "Factory mode" | Clean provisioning path |
| Serial console | Line commands: `STATUS`, `WIFI`, `CLOUD`, `KEYGEN`, `REBOOT`, `FACTORY_RESET`, `BT_PASSKEY` and more | 1.x | `src/console_cmd.c` | One command table, help text built in |
| Boot diary | Last eight boots (version, cause, stage) kept in storage and sent to the shadow | 1.7.4 | README "Boot diary" | Explains a reset with no serial port |
| Events to the console | Every console line (`[BT]`, `[WIFI]`, `[CMD]`…) also goes to the cloud's activity log, with secrets filtered out | 1.12.0 | README "Events to the console" | A remote serial log for free |
| Board compatibility | Each image says which board and flash layout it is for; the board refuses others | 1.13.0 | README "Board type and compatibility" | Stops a wrong-board image before it flashes |
| Remote commands | A release manager sends a board commands from the console | 1.13.0 | README "Commands" | Signed, role-checked commands |
| Location by Wi-Fi | Reports the access points it hears, for a map position | 1.13.0 | README "Location by Wi-Fi" | No GPS needed |
| Memfault | Reboot reasons, coredumps, hourly metrics and update events over the board's own AWS link | 1.14.0 | `src/mflt/`, README "Memfault" | Crash reporting without a second cloud link |
| Own crash record (archived) | A crash record in flash and an hourly heartbeat line over the board's own AWS link, with Memfault made opt-in: built in #469 (firmware 1.22.0, test build 1.22.4, console 2.32.0) and archived unmerged on 2026-12-01; Memfault stays the boards' diagnostics | — | Tag `archive/own-crash-record`, `docs/own-observability.md` | Never tried with a real CPU fault on a board |
| Bluetooth update | A phone or laptop uploads a signed image over BLE (SMP) in a window opened by Button 1; Button 2 closes it | 1.x | `src/bt/bt_ota.c`, README "Firmware update over Bluetooth" | Passkey pairing, no bonds kept, three failed pairings close the window |
| Board's own passkey | The nRF7002 DK's own 6-digit passkey for offline mode (from 1.19.0), drawn on the board by `BT_OFFLINE\|NEW` or stored with `BT_PASSKEY`, kept in protected storage | 1.x | `src/bt/bt_passkey.c` | Locks after 3 wrong tries |
| Offline mode | With no Wi-Fi or cloud, a paired phone reads the board's status and accepts a waiting update | 1.19.0 | `src/bt/bt_offline.c` | Own GATT service, authenticated link only |
| Listening sessions | Sends what is played to the cloud for the customer site | 1.18.0 | README "Sessions" | Product-specific telemetry over MQTT |
| Plays from the Pi | Forwards each Mixxx `np` through SPI to the cloud; the Pi includes its key and optional age from the history timestamp, and the cloud combines it with the board's wait time to preserve play order and duration on the customer site | firmware 1.20.1 (on main; a play reached the console from a Pi on 2026-11-30, #458), Pi metadata in #427 | `pi/cranium_collect.py`, `src/pi/pi_link.c`, `src/cloud/sessions.c`, `cloud/api/src/lib/sessions.mjs` | Keep the Pi message intact over SPI; date it in the cloud using both source and board ages |
| Light heartbeat | Between its full shadow reports the board sends its uptime alone every 5 s (`{"uptime":N}`), and each report says the pace (`"beat":5`), so the console can tell an online board from an offline one in about 15 s instead of 90; counted by the uptime, so a main loop that was held up sends at its next tick; a build with the option at 0, and older firmware, keep the 90 s | 1.20.4 (#466; tried on a board on 2026-11-30) | `src/main.c` (`publish_beat()`), `CONFIG_APP_BEAT_INTERVAL_SECONDS`, README "The light heartbeat" | The cheapest message that proves the device is there; let the device say its pace, so the cloud's window follows the firmware and old firmware keeps the old window |
| LED and button language | Fixed patterns for every state on the nRF7002 DK | 1.x | `docs/led-guide.md`, README "Buttons" | One table a customer can read |
| Memory budgets | Every build reports flash and RAM free per board; CI fails below the floors | — (#189) | `tools/memory_budget.py`, `tools/memory_budgets.json` | Catch growth before it reaches the board |
| nRF5340 DK support | On ice since 2026-11-27: the tag `archive/nrf5340dk` keeps the same app as a Bluetooth-only board (the pull request to bring it back, #319, was closed unmerged) | 1.x | `docs/versions.md` "On ice" | Shows how to port to a board with no Wi-Fi |

## Cloud and console features

The cloud is one AWS SAM stack (`cloud/infra/template.yaml`): an HTTP API, AWS IoT Core jobs and device shadows, and four DynamoDB tables (state, audit, events, and the live updates' connections). The console at console.craniumiot.com is a single-page app (`cloud/web/src/site`) that the apps also host. Each topic has its own doc in `docs/`.

| Feature | What it does | Since | Where | Reuse notes |
| --- | --- | --- | --- | --- |
| Devices and board pages | Every board as it last reported: version, Wi-Fi, cloud, update state, boot diary, diagnostics | 1.x | `devices`, `device` pages | Reads the device shadow; no polling of boards |
| Make golden | A release manager uploads a release's signed promotion record (checked against the golden public key and the release's image hash) and makes it golden on one board, a group or every board that runs it; each board's golden version on its page; both on the activity log | 2.27.7 | `cloud/api/src/handlers/golden.mjs`, Firmware page | The console verifies and never signs: the golden private key stays offline |
| Raspberry Pi images | Upload a Pi image package from the website or phone apps (its header and signature checked before anything is stored; then direct to S3, and what arrived checked); deploy it as a `pi_delta` job to boards that report a Pi; what each would download, each board's progress, Pi marks on images and boards | 2.30.0, app upload 2.31.11 | `cloud/api/src/handlers/pi-images.mjs`, `lib/pi-images.mjs`, Firmware page | Needs firmware 1.20.0 built with `--pi`; a package of up to 5 GiB (one PUT) |
| Pi OS updates with no SSH | A Pi release's own boot and root images (a 6 GiB root included) go from the Pi to the console in 256 MiB parts (up to 64 GiB); the builder makes a delta on demand and Deploy starts it for boards whose Pi runs a version with no package; a golden release gives new Pis hour-long image links; a Pi takes no older version, except a signed way back (a downgrade from exactly the release it runs); the Pi's update services are built into every release, and releases are made on the Pi, each a snapshot of the one before | 2.31.22 (Demetrius; | `cloud/api/src/handlers/pi-os.mjs`, `cloud/pi-os-builder/build.py`, `pi/bin/cranium-install-ota`, `pi/bin/cranium-make-release`, `scripts/console/upload-pi-os-images.py`, `docs/pi-os-update.md` | Big images need multipart uploads outside a write-once prefix; the update services must live where a read-only root cannot drop them |
| Lists that fold | Every long list sits under one heading that names it and its count and opens and shuts it (a real details element, so keyboard and screen readers work); the choice is kept per page and list in the browser or app, and a list whose search or filters are set stays open | 2.31.30 | `fold` in `views.js`; the Firmware, Deployments, board, Map, Alerts, Customers, Apps, History pages and the customer site | Call `fold({ page, list, title, count, open }, ...body)` for any new long list; never write a second disclosure look |
| Raspberry Pi OS updates | Upload boot and root source images from the console or phone apps; an on-demand Fargate task verifies their hashes, signs a full package and deltas from previous active releases, and records build progress. Deployment groups boards by their reported Pi OS version and selects the matching delta, with a full package fallback. On the Firmware page they have a part of their own beside the board's firmware, drawn with the same pieces: the release row and its Details, the three steps of a deployment, and a page for each deployment with a card and the steps of each board's Pi. | 2.31.12 | `cloud/api/src/handlers/pi-os.mjs`, `cloud/pi-os-builder/`, Firmware page (`views.js` `piOsSection`, `piOsDeploymentView`) | The private Ed25519 key stays in Secrets Manager; the Pi OS public key must match the key in the Pi image. Fargate builds require Docker-based publishing and a configured VPC. |
| Board names | A label first, the hardware ID second, everywhere | 2.25.14 | console 2.25.14 | People recognise names, not IDs |
| Console navigation | Sections in groups in the sidebar; on a phone a floating pill tab bar (Overview, Devices, Deploy, Alerts, More) whose corners follow the screen's; old addresses redirect | 2.28.0 | `views.js` `navView`, `core.js` `MOVED`, `app.css` "The frame", `docs/console-design.md` | Concentric radii from one token, `--radius-screen` |
| Firmware releases | Upload a signed image; the console checks the signature and registers the version once | 1.x | `firmware` page, `scripts/firmware/upload-to-console.sh` | A version number is burned once uploaded |
| Revoked releases stay off boards | Revoking a release refuses its image and cancels its unfinished deployments and its golden promotions not yet taken; revoking again finishes what an earlier revocation missed; once a minute the rollout tick cancels any golden promotion of a revoked release that is still open | 2.31.5 | `cloud/api/src/handlers/firmware.mjs` `revoke`, `handlers/golden-sweep.mjs`, `tick.mjs` | A backstop outside the request for what one request cannot close: a job listing that lags, a request cut off while its job is made |
| Deployments and staged rollouts | Send a release to one board, a group or the fleet, in waves, with rollback to the last good | 1.x | `deployments`, `rollout`, `docs/mass-updates.md` | Built on AWS IoT jobs |
| Canary time limit | A canary that has not confirmed within 6 minutes (3 to 30 per rollout) halts the rest and says what it was doing; one still visibly downloading or restarting gets longer; a deployment of several boards gets a canary too | 2.30.1 | `cloud/api/src/lib/fleet.mjs` `canaryClock`, `handlers/rollouts.mjs`, `docs/fleet.md` | Judge a hang by progress, not by time alone: a limit from measured update times, extended while the device reports progress |
| Groups | Boards grouped by type and by hand; roll out or roll back per group | 1.x | Devices page | Groups by board type are automatic |
| Activity log and audit | Every action and every board event, with what changed field by field | 2.13.1 | `activity`, `events`, `docs/audit-diff.md` | 62 action types, readable words |
| Live updates | An open page hears of a board connecting, updating or failing as it happens | 2.4.0 | `docs/live.md` | WebSocket push, no refresh |
| Online and offline in seconds | A board that sends the light heartbeat (firmware 1.20.4) counts as offline two paces and 3 seconds after its last one (13 s for a pace of 5 s, and never less), where a board without it, the golden image or a board busy with an update (downloading, checking, or with its Bluetooth window open) keeps 90 s; each board says its time and how long it has been silent, and the console and the customer site read their boards again, the boards alone and once for each answer, the moment one would turn offline, and 3 s after a live message | 2.31.26 | `cloud/api/src/lib/shadow.mjs`, `cloud/api/src/lib/events.mjs`, `boardsCheckIn`, `createBoardsWatch` and `nextRead` in `cloud/web/src/site/assets/core.js`, `docs/aws-iot.md` "The heartbeat" | The pace is the device's own word and counts only with the stamp of its last full report, so older firmware is never judged by it; the recorder keeps nothing of a heartbeat that only says the device is alive, and a list of boards that cannot be read is left to the page's own pace |
| Alerts | What the console tells people about and how a release manager tunes it | 2.13.0 | `alerts`, `docs/alerts.md` | Per-fleet thresholds |
| Fleet health score | One number 0 to 100 with its trend | 2.x | Overview, `docs/fleet-health.md` | Summarises the fleet at a glance |
| Search and filters | The same search and filter bar on every long list | 2.12.0 | `docs/search-filters.md` | One shared component |
| Compare two boards | Why one board behaves differently from another | 2.16.0 | `compare`, `docs/compare.md` | Side-by-side config and history |
| Plays | What each board played on its Raspberry Pi, shown on the board page and in the customer's Mixes: title, artist, BPM, key, time played and order; the newest track is marked as playing | 2.29.0; firmware 1.20.1 on main; Pi key and event age in 2.31.13 | `plays.js`, `cloud/api/src/handlers/plays.mjs`, `docs/customer-data.md` "Plays" | Forward the Pi event whole; combine its source age with the board's wait time in the cloud |
| Weekly reports | One page per week: how the fleet did, what was sent, what changed | 2.19.0 | `reports`, `docs/reports.md` | Generated, not hand-written |
| Map | Boards placed by the Wi-Fi they hear | 2.x | `map` | Needs no GPS on the board |
| Memfault page | Crashes and metrics from Memfault inside the console | 2.x | `memfault`, `docs/memfault.md` | Nav label: Crashes |
| Issues (our own) | Crashes, faults and stuck restarts grouped by signature from the boards' own events: counts, boards, versions, fixed and regressed | 2.30.3 | `cloud/api/src/lib/issues.mjs`, `handlers/issues.mjs`, `issues-page.js`, `docs/own-observability.md` | Needs only restart events with a reason; a fault's function or address joins the signature when the firmware sends it |
| Vitals (our own) | Crash-free boards, connected time and the share on the newest release over 7, 30 or 90 days, by day, board and version (cohorts); a board's days with its signal, lowest free heap and longest uptime | 2.31.0 | `cloud/api/src/lib/vitals.mjs`, `handlers/vitals.mjs`, `vitals-page.js`, `docs/own-observability.md` | From the events and samples boards already send; samples are kept 7 days, so signal and memory reach back a week |
| Diagnostics and serial console | Read a board's diagnostics; talk to it over USB from the browser | 2.x | `diagnostics`, `serial` | Web Serial in Chrome, native serial in apps |
| Board setup | First-time setup of an nRF7002 DK over USB | 2.x | `setup`, `docs/new-board-setup.md` | Guided, step by step |
| Bluetooth update | Send a release to a board from a phone or laptop over BLE | 2.x | `bluetooth` | Passkey relayed through the console |
| Offline page | Read a board's status and accept an update with no network | 2.27.0 | `offline` | Opens from the sign-in screen; a page of its own beside Bluetooth (#202, which would have merged them, was closed) |
| Accounts and roles | Release managers manage who signs in; only they see Team and Customers | 2.17.0 | `team`, `customers`, `docs/accounts.md` | Role checks on every write |
| API tokens | Scoped tokens, e.g. upload-only for build machines | 2.x | `tokens` | Least privilege for CI |
| Release notes and What's new | A tab per product and every version, from the CHANGELOGs | 2.25.5 | `history`, release notes | Built from the CHANGELOG's first paragraph |
| Versions | One version per product; the last number for small changes | 2.x | `docs/versions.md` | Never the first number |
| Database page | The console's own tables, read-only | 2.x | `database`, `docs/database.md` | For debugging |
| Design system | Tokens v2 and shared components (cards, tables, buttons, badges, meters, dialogs) | 2.25.17 | `app.css`, `docs/console-design.md` | `ui-*` names, light and dark |
| Deploy from `prod` | Only a commit on `prod` (and `main`) is deployed, by `cloud/deploy.sh` from a checkout of `prod`; only the owner starts a prod deploy, after approving its deploy package, and `console-v<version>` tags the deployed commit with the package's summary | 2.x | `cloud/deploy.sh`, `docs/release-flow.md`, `.github/workflows/deploy-console.yml` | A merge or a tag deploys nothing; testing happens on `main`; a release moves a branch forward |
| Pages that take a new version by themselves | An open console or customer site looks at the page deployed (the build folder it names for its script) at most every 5 minutes, as it comes back into view and when the live updates tell of a change, and reloads where it is once that names newer pages; in the phone and desktop apps `app.bundleReady` leads to `app.reload` by the same rule, and in the Mac app, whose reload takes every window, the page names its Reload (Command-R). Never while it would lose something: a hidden tab, an open dialog or a message on the screen, a file chosen or on its way, a typed form or name, the camera scanning a board, a pairing or a Bluetooth or offline link, a board setup, a serial port or a board's lines, an export | 2.31.31 | `core.js` `createVersionWatch`, `reloadWouldLose` in `app.js` and `customer.js`, `docs/mobile-apps.md` "The app shell" | Content-hashed asset folders make "is there a new version" one GET of the page; hold the reload with the same rules that hold a refresh or a sign-in |

## Apps

Every app is a thin native shell around the same web bundle, so a console change reaches all of them at once and they look exactly like the website. Native code only adds what a browser can't do, through one bridge contract (`apps/shared/bridge.json`).

| App | Platform | Where | What the shell adds |
| --- | --- | --- | --- |
| iPhone | iOS, Swift, WKWebView | `apps/ios` | Bluetooth update and offline mode, Face ID sign-in, camera for QR, safe areas for the iPhone 17 Pro |
| Android | Kotlin, WebView | `apps/android` | Bluetooth, USB serial to the board, camera, app updates from what is published on the console |
| Desktop | Electron, Windows and Linux | `apps/desktop` | USB serial (Web Serial), Bluetooth, keep-awake during long jobs; it does not replace itself, but says when a newer build is out and opens its download |
| Mac | macOS 13+, WKWebView | `apps/macos` | Native serial (IOKit, J-Link only), menus, file picker, radio sharing between windows |

Bridge features, each named in the contract and checked by tests: `auth`, `biometric`, `ble`, `bleOffline`, `usb`, `camera`, `clipboard`, `share`, `open`, `haptics`, `keepAwake`, `settings`, `storage`, `appUpdate`.

Shared behaviour worth reusing:

- **Built-in and downloaded bundle:** each app ships a copy of the web pages and also downloads the live ones. The built-in copy wins when it is newer, and an app falls back after two failed starts.
- **One look:** no native screens redraw a console page (`docs/mobile-apps.md`, `docs/desktop-app.md`, `docs/mac-app.md`).
- **Releases:** `.github/workflows/release-apps.yml` built and published an app for a pushed `ios-v<version>` or `android-v<version>` tag; it is disabled with the rest of GitHub Actions, so a tag builds nothing now, and the apps are published from a computer (`apps/android/build-release.sh`, `apps/ios/scripts/build-ipa.sh --publish`). Apps 0.9.0 carry the Offline page.

## Customer website

craniumiot.com is where device owners sign in and see their own boards and nothing else. It is part of the console's stack from console 2.0.0, and the team reaches the console from it through admin mode (`docs/customer-site.md`).

| Feature | What it does | Reuse notes |
| --- | --- | --- |
| One sign-in form | E-mail and password, then an authenticator code; a team account always needs one | Cognito; password reset by e-mailed code |
| Admin destination | Staff open the console from a staff-only Admin link; customer board data remains owner-scoped | One sign-in origin, separate console and customer APIs |
| Customer accounts | Release managers hand out accounts and boards from the console's Customers page | A customer sees only their boards |
| Customer board claims | Release managers prepare a customer-bound one-time handoff code; customers claim and unclaim boards on the shared site | 256-bit code, 24-hour expiry, hashed at rest, owner-checked routes, attempt limits and audit records |
| Customer hardware pairing | A customer scans the printed board label on the web or in the signed-in iPhone app; Android pairing is deferred | QR selects only; owner-only API lookup and passkey-protected hardware id enforce the claim; no passkey or ownership change through pairing |
| Customer web QR scanner | The customer Devices page can open the laptop camera to scan printed board labels, from this site or the console | Secure browser camera access; exact-origin label parsing; the customer API checks ownership before opening the board |
| My boards | Each board with a health dot, its week in a sentence, restarts by day, firmware and last report | Health in plain words, not raw metrics |
| Boards-first redesign | The Overview opens on the boards and their health in words, then the mixes; a floating tab bar and sheets shaped for the iPhone 17 Pro's corners | Same tokens and phone frame as the console |
| Product pages | Mixes, Now playing, play times and Your listening, from the board's sessions or, from console 2.29.0, its plays (with BPM and key), else from the session files the customer imported; nothing is made up, and with neither a page says it is empty (console 2.31.23) | Swap in your own product's telemetry |
| Project page | A public page before the sign-in, at `/about` on the console and the customer site: the pitch deck's story told in pictures, one headline and one moving picture a screen, then the engineering as measured numbers with the full documents a link away; its Log in leads to the sign-in, and a signed-in person or an app never sees it | Static HTML and CSS, no script (motion in CSS, still with reduced motion), no API call, its own policy |
| Shared design | The console's tokens, with the site's own dark sidebar | One design system, two products |

## Raspberry Pi updates

The Raspberry Pi beside an nRF7002 DK has no Wi-Fi: the board updates it. Matter over Thread on the same board, with our own Matter library, commissioner, Thread border router and OTA provider (never run on hardware), was dropped by the team on 2026-11-20 and archived on 2026-11-24: #198 and #240 are closed, and the tag `archive/matter-thread` keeps the work.

```text
 +----------------+  AWS IoT job   +---------------------------------+   SPI   +----------------------+
 | Console        |  ----------->  | nRF7002 DK                      |  ---->  | Raspberry Pi         |
 | Pi image pkg   |                | fetches the changed blocks to   |         | no Wi-Fi, SD updates |
 +----------------+                | its SD card                     |         +----------------------+
                                   +---------------------------------+
```

| Feature | State | Where | Reuse notes |
| --- | --- | --- | --- |
| Raspberry Pi updates through the board | On main since the Pi link (#58, firmware 1.20.0): delta updates and Pi OS updates with A/B slots and tryboot. The streamed Pi OS updates of the Pi build (1.20.2 on, no SD card) ran on hardware (#445, #458); the SD card path never did | `docs/pi-os-update.md`, `docs/pi-delta-update.md`, `docs/pi-tryboot.md` | The board is the Pi's only link to the cloud |
| Raspberry Pi delta updates from the console | The Firmware page uploads a Pi image package and deploys it; each board downloads only the changed blocks to its card | console 2.30.0; board side on main with #58 | The card path was never run on hardware |
| Golden card and demo Pi | A new Pi's card is made from the golden Pi OS release the console keeps (`pi/bin/cranium-flash-golden --from-console`), with CRANIUM Mix starting at login and the plays link running; plays and Pi OS updates share the SPI link at once (READY held with the SPI lock), and an update deployed again after a rollback is taken (Pi OS 1.12.0; #471, #458) | `docs/demo-pi-setup.md`, `pi/bin/` | A Pi made from the golden release takes every later release from the console on its own |

## Pi DJ application

CRANIUM Mix is the touchscreen DJ application that runs on the Raspberry Pi (`pi/cranium-mix/`, source recorded in `pi/cranium-mix-source.json`). It is Adam's, and it is separate from the board's update path above.

| Feature | What it does | Since | Where | Reuse notes |
| --- | --- | --- | --- | --- |
| Audio, FLX4 recovery and key browsing | Overload protection and volume preservation, FLX4 cold-start and input recovery, Master Level, CFX filter endpoints, deterministic performance controls and WIDE tempo mode, played-track tags, and live master-key highlighting with exact and related key-range browsing | Source `1405e71` (#440; no acceptance on a physical Pi recorded) | `pi/cranium-mix/`, `pi/cranium-mix-source.json` | A touchscreen app on a Pi can keep one canonical source and a provenance record |
| Safe music USBs and shutdown | Music USBs are locked read-only in the kernel and the filesystem (checked); eject unmounts every partition and confirms the device is gone; every music USB is unmounted before the Pi powers off; a two-tap SHUT DOWN button (red CONFIRM) on the performance screen; the boot recovery that resets shared USB power is blocked while any storage is attached | Source `419e082` (#454; installed on the Pi; the full USB round trip unconfirmed) | `pi/cranium-mix/cranium-nauticmixxx/cranium/pi/usb.py`, `pi/cranium-mix/docs/USB-LIFECYCLE.md`, `PERFORMANCE-SHUTDOWN.md` | Verify a drive is safe by what the kernel reports, never by one partition |
| FLX4 recovery with music USBs attached | At boot, before the graphical login, every attached music USB is protected, unmounted and safely detached, then the FLX4's USB power is reset and the controller waited for, so it is found even with music drives plugged in | Source `bc1237c` (#475; the startup fix worked on the physical setup on 2026-12-01) | `pi/cranium-mix/cranium-nauticmixxx/cranium/pi/usb.py`, `storage.py`, `pi/cranium-mix/docs/FLX4-BOOT-READINESS.md` | Recover a USB device only after every storage device on the shared power is safely gone |

## Closed-loop HIL bench

Adam's bench for manual section 3.7 (`closed-loop/`, docs/README.md "Closed-loop bench"): its own Zephyr app on the
nRF7002 DK and a Python workbench that builds, flashes, measures and judges it, so a coding agent can change the
firmware against fixed, measured tests. Built and host-tested; not run on hardware when the project ended.

| Feature | What it does | Since | Where | Reuse notes |
| --- | --- | --- | --- | --- |
| UART to Bluetooth telemetry | The nRF5340 takes `C1` frames (CRC-16, length, uint32 sequence) over UART0, answers `ACK`, `CRC`, `DUP` or `FRAME`, and forwards each event as a Nordic UART Service notification | — | `closed-loop/app/src/` | Any board with a UART and NUS; an ACK means receipt, not radio delivery |
| Baseline and low-power profiles | Two builds of one source, differing only in advertising interval, heartbeat and status LED, from JSON | — | `closed-loop/app/profiles/`, `CMakeLists.txt` | CMake writes the header from the JSON, so the settings are checked after the build |
| Measured acceptance | Saleae capture of the UART edges (ACK within 50 ms) and PPK2 current over three matched pairs (25% lower, 90% sample coverage), judged against `requirements.json` | — | `closed-loop/workbench/`, `requirements.json` | Thresholds are fixed before a change; a failed candidate is flashed back to the baseline |
| PPK2 measure and hold | Standalone current reading or a powered hold, with no analyzer and no flash | — | `closed-loop/GeneratedFiles/ppk2/ppk2.py` | Refuses unverified wiring; holds are capped at 15 minutes |
| MCP bench tools | Seven fixed tools (doctor, build, test, run, power, job status, latest) over stdio, long jobs by ID, at most three runs per loop | — | `closed-loop/workbench/mcp.py` | No shell or paths from the caller; the agent is chosen in the Git-ignored `bench.local.json` |
| Host tests in CI | 29 tests: the C protocol code compiled and loaded, the capture and power analysis, the MCP adapter, refusal without a verified rig | — | `closed-loop/tests/`, CI job "Closed-loop bench" | No hardware result is claimed |

## Engineering workflow

The way the platform is built and released is as reusable as the features.

1. **Local CI before every merge** (`scripts/ci/local-ci.sh`, [docs/ci.md](ci.md#local-ci-github-actions-is-off)): the jobs of `.github/workflows/` run on a teammate's computer (GitHub Actions is off since 2026-11-24): cloud and web tests, host tests for firmware logic, firmware builds of the nRF7002 DK's configurations (default and no Bluetooth, and the Pi one on a branch that has it), the iPhone, Android, Mac and desktop apps, lint and secrets, and a check that no private key is in git. `--post` sets the `local-ci` commit status a pull request needs. A job that passed before on exactly the same inputs is not run again: its pass is reused, and the summary and the status name it with its commit. The cloud tests run only the test files the changed files reach, and Prettier checks only the changed files; `--whole` or `--all` runs everything ([docs/ci.md](ci.md#which-cloud-tests-run)).
2. **Memory floors.** Each firmware build reports flash and RAM free per board; a build below its floor fails (`tools/memory_budgets.json`).
3. **Release from `prod`.** `main` holds reviewed work and `prod` what is live; a prod deploy moves `prod` forward to `main`, and `cloud/deploy.sh` deploys only a commit on `prod` ([docs/release-flow.md](release-flow.md)). Only the owner starts a prod deploy, after approving its deploy package; testing happens on `main`, never by deploying. `console-v<version>` tags the deployed commit; `ios-v` and `android-v` release the apps. Firmware builds are signed on a trusted machine and uploaded to the console; people deploy them to boards.
4. **A demo helper for the Pi.** `scripts/pi/demo-pi.sh` (Demetrius) runs the Pi OS update and plays demo beside the console: `status`, `ready` (stops the play link and waits for a clean update check), `watch` (offered, reading, writing, rebooting on trial, kept), `plays-on`, `plays-off` and `board` (the board's STATUS over USB). Run on a board with firmware 1.20.3 and a Pi 5.

Versions go up by the last number for almost everything, the middle number for something big, never the first (`docs/versions.md`). An uploaded firmware number is never reused.

## Catalog log

Each feature as it lands, newest first. Earlier features are in the sections above, from the repo's CHANGELOGs.

| Date | Feature | Version | PR |
| --- | --- | --- | --- |
| 2026-12-03 | The project page, visual first: one idea, one headline and one moving picture a screen, the engineering as measured numbers, motion in CSS only | console 2.31.33 | #478 |
| 2026-12-03 | A public project page before the sign-in, on the console's address and the customer site: the pitch deck's story and the engineering report, with Log in leading to the sign-in | console 2.31.32 | #477 |
| 2026-12-01 | Pages that take a new version by themselves: an open console or customer site reloads itself after a deploy, and the phone and desktop apps show the newer pages they fetched at once (the Mac app at its Reload), never while something would be lost | console 2.31.31 | #462 |
| 2026-12-01 | Local CI runs only what a change reaches: a job that passed on exactly the same inputs is reused, and the status names it with its commit; the cloud tests run only the test files the changed files reach, with Prettier on the changed files; `--whole` and `--all` run everything | — | #463 |
| 2026-12-01 | Lists that fold open and shut under a heading with their count, kept as the reader left them; the Firmware page folds its upload, versions and deployments and lists every deployment | console 2.31.30 | #464 |
| 2026-12-01 | A board label printed from the console opens on the customer site's laptop camera too, as on the phones | console 2.31.29 | #473 |
| 2026-12-01 | Pi DJ application: the FLX4 recovered at boot with music USBs attached, after each drive is safely detached | Mix source bc1237c | #475 |
| 2026-12-01 | Pi: plays and Pi OS updates at once (READY held with the SPI lock; the link and collector as user services), and an update deployed again after a rollback is taken | — | #458 |
| 2026-12-01 | CRANIUM Mix on Raspberry Pi OS trixie with over-the-air updates, a golden card made from the console, and the demo Pi's setup guide | Pi OS 1.12.0 | #471 |
| 2026-12-01 | Our own crash record and hourly heartbeat line, Memfault made opt-in: never merged, archived on 2026-12-01 as the tag `archive/own-crash-record`; Memfault stays | firmware 1.22.0 (test build 1.22.4), console 2.32.0 | #469, closed |
| 2026-11-30 | Light heartbeat: between its full reports a board sends its uptime alone every 5 s and says the pace (`beat`), so the console can tell online from offline in about 15 s instead of 90 (the console's side is #460; tried on a board on 2026-11-30) | firmware 1.20.4 | #466 |
| 2026-11-30 | Online and offline in seconds: a board with the light heartbeat counts as offline 13 s after its last one, and an open page reads its boards again the moment one would turn offline, and 3 s after a live message | console 2.31.26, with firmware 1.20.4 | #460, #466 |
| 2026-11-30 | Board firmware and Pi OS alike on the console: two titled parts on the Firmware and Deployments pages, each with the same upload panel, open list of versions and releases with its search bar, release rows, three-step deploy dialog, deployment rows and deployment page | console 2.31.25 | #456 |
| 2026-11-30 | Pi DJ application: music USBs locked read-only, a verified whole-drive eject, every music USB unmounted before power-off, a two-tap SHUT DOWN on the performance screen, and boot recovery kept away from attached storage | Mix source 419e082 | #454 |
| 2026-11-30 | The Pi OS update and plays demo helper `scripts/pi/demo-pi.sh` | scripts only | #450 |
| 2026-11-30 | Customer site without made-up data: the demo sessions, the Explore demo switch, the Demo tags and the sample file are gone; the mixes show only what a board sent or what the customer imported | console 2.31.23 | #448 |
| 2026-11-30 | Bluetooth pairing on the Pi build (pair-only, Button 1 window, status and hardware id over the offline service, no MCUmgr), with Pi updates kept | firmware 1.20.3 | #447 |
| 2026-11-30 | Pi OS updates with no SSH: update services built into each release, releases made on the Pi, full images sent in parts up to 64 GiB, deltas built on demand, a golden release with image links, signed ways back that keep the rule against older versions | console 2.31.22 | #445 |
| 2026-11-30 | Customer web QR scanning and simpler customer navigation: real-data default, History disclosures, and Admin only in staff navigation | console 2.31.20 | #443 |
| 2026-11-30 | The Pi build streams Pi OS updates to the Pi with no SD card | firmware 1.20.2 | #438 |
| 2026-11-30 | Pi DJ application: audio overload protection, FLX4 recovery and harmonic (key) browsing | Mix source 1405e71 | #440 |
| 2026-11-29 | Customer Pair scans a printed board QR, then matches its passkey-protected BLE identity against the signed-in account's claim | console 2.31.17, firmware 1.20.1, iPhone and Android 0.9.18 | #439 (replaced #437) |
| 2026-11-29 | Customer-bound one-time board claims with 24-hour expiry, customer-side redemption/unclaim, per-account attempt limits and audit records | console 2.31.15 | #433 |
| 2026-11-29 | Pi OS updates with A/B slots and tryboot (Demetrius's design): the board downloads and checks the Pi's update file, offers it over the Pi's link, and ends the job with the Pi's result (the streamed form of 1.20.2 ran on hardware; the card path never did) | firmware 1.20.0 | #58 |
| 2026-11-29 | Pi Mixxx plays carry the key and source age so the nRF's SPI queue preserves customer Mixes' keys, order and played times | console 2.31.16, firmware 1.20.1 | #427 |
| 2026-11-29 | Pi delta updates: only the changed blocks of the Pi's image travel, onto the board's SD card and from it to the Pi over SPI (never run on hardware) | firmware 1.20.0 | #58 |
| 2026-11-29 | Upload Raspberry Pi image packages from the phone apps to the configured firmware bucket | console 2.31.11, iPhone and Android apps 0.9.14 | #421 |
| 2026-11-29 | Upload Pi OS boot and root images from the console and phone apps; build signed full and per-version delta packages on demand, then deploy by each Pi's reported version | console 2.31.12 | #419 |
| 2026-11-28 | Release flow: `main` holds reviewed work, the new `prod` branch holds what is live; only the owner starts a prod deploy, after approving its deploy package; `cloud/deploy.sh` deploys only a commit on `prod` that is on `main` too, and firmware builds from elsewhere upload with a note in the release's notes | — | #372 |
| 2026-11-28 | Revoked releases stay off boards: the rollout tick cancels, within a minute, any open golden promotion of a revoked release; revoking again answers 200 when it still cancelled something | console 2.31.5 | #355 |
| 2026-11-27 | The nRF5340 DK put on ice: its board files, Bluetooth-only mode, tools, tests, board type and words leave `main`; the tag `archive/nrf5340dk` keeps them (the pull request to bring it back, #319, was closed unmerged) | console 2.31.2, apps 0.9.6, desktop 0.1.20 | #314 |
| 2026-11-26 | Local CI: `scripts/ci/local-ci.sh` runs the workflows' checks on a teammate's computer, picked by the changed files, and sets the `local-ci` commit status (GitHub Actions off) | — | #312 |
| 2026-11-26 | Customer site redesign: boards before mixes, health in plain words, label first, floating tab bar for the iPhone 17 Pro | console 2.31.1 | #309 |
| 2026-11-26 | Our own Vitals: crash-free boards, connected time and the newest release, by day, board and version, from the events boards already send | console 2.31.0, apps 0.9.5, desktop 0.1.19 | #304 |
| 2026-11-25 | Our own Issues: crashes, faults and stuck restarts grouped by signature, with boards, versions and regressions | console 2.30.3 | #298 |
| 2026-11-25 | Canary time limit: a canary that has not confirmed in time halts the rest, unless visibly still at work; a deployment of several boards gets a canary | console 2.30.1, apps 0.9.3, desktop 0.1.17 | #293 |
| 2026-11-24 | Raspberry Pi images on the Firmware page: upload checked as a board checks it, deploy as `pi_delta` jobs, download estimates, each board's progress, Pi marks (boards need firmware 1.20.0 built with `--pi`, on main with #58) | console 2.30.0, apps 0.9.2, desktop 0.1.16 | #288 |
| 2026-11-24 | Plays: what each board played from its Pi, in order with BPM, key and time played, on its page and the customer's Mixes | console 2.29.0 | #283 |
| 2026-11-16 | Golden image promotion over the air: signed record, counter floor, the bootloader seals it (board runs it; the promotion itself was never tried on hardware) | firmware 1.19.3 | v1.19.3 |
| 2026-11-15 | Closed-loop HIL bench (Adam's): UART to Bluetooth telemetry app, Saleae and PPK2 acceptance, MCP bench tools, host tests in CI (never run on hardware) | — | #261 |
| 2026-11-12 | Console navigation in groups, a floating tab bar shaped for the iPhone 17 Pro's corners, Fleet folded into Devices and Deployments, Memfault named Crashes | console 2.28.0 | #258 |
| 2026-11-12 | Events timeline: group numbers readable, no overlaps, inside the plot on a phone | console 2.27.7 | #250 |
| 2026-11-12 | Make golden: a release's signed golden record, its promotion to boards, each board's golden image | console 2.27.7 | #250 |
| 2026-11-11 | Board log keeps location lines; refused Bluetooth and cloud updates for another board shown, warned and alerted | console 2.27.6 | #241 |
| 2026-11-11 | Customer site: a reassigned board's health, like its activity and sessions, covers only the new owner's time | console 2.27.5 | #227 |
| 2026-11-11 | Update over Bluetooth: Look for boards stays in reach after choosing a release | console 2.27.5 | #227 |
| 2026-11-11 | A Bluetooth passkey set at the serial console (`BT_PASSKEY`, `BT_OFFLINE\|NEW`) goes on record, never the passkey | console 2.27.5 | #227 |
| 2026-11-11 | Apps: the serial passkey commands in the activity log, and on record from the Android app's USB serial console | apps 0.9.1 | #227 |
| 2026-11-11 | Matter over Thread on the nRF7002 DK: own Matter library, commissioner, border router, OTA provider (never on hardware); never merged, dropped on 2026-11-20 and archived on 2026-11-24 as the tag `archive/matter-thread` | — | #198, closed |
| 2026-11-11 | Apps with the Offline page | apps 0.9.0 | tags `ios-v0.9.0`, `android-v0.9.0` |
| 2026-11-11 | Offline page: board status and updates over Bluetooth with no network | console 2.27.0, firmware 1.19.1 | #205 |
| 2026-11-11 | Shared components: one set of cards, tables, buttons, badges, dialogs | console 2.25.17 | #203 |
| 2026-11-11 | Design tokens v2 | console 2.25.16 | #194 |
| 2026-11-10 | Board names, label first | console 2.25.14 | #190 |
| 2026-11-10 | Firmware memory floors in CI | — | #189 |
| 2026-11-10 | iPhone 17 Pro screen fit | console 2.25.11 | #185 |
| 2026-11-10 | Release notes tab per product | console 2.25.5 | #162 |
