# Roadmap: where the project ended

The project ended on 2026-12-01, after the final demo. This page says what was done last, what was left unfinished or
archived, what was planned and not done, and what stayed on hold, in plain words. The versions are in
[`versions.md`](versions.md); what each change did is in the changelogs.

## Done recently

Newest first. Console 2.31.32 is live (deployed 2026-12-03), so every console version below is live. The ordered work
list was the pinned issue #128.

- **The final demo** (2026-12-01): its run sheet and study guide ([`final-demo.md`](final-demo.md)), and a demo Pi set
  up from a blank card ([`demo-pi-setup.md`](demo-pi-setup.md), #471).
- **Pages that take a new version by themselves** (console 2.31.31, #462), **lists that fold** (console 2.31.30, #464),
  and labels printed from the console read by the customer site's laptop camera (console 2.31.29, #473).
- **Local CI runs only what a change reaches** (#463): a job that passed on the same inputs is reused, and the cloud
  tests run only the test files the changes reach ([`ci.md`](ci.md)).
- **Firmware 1.22.1 to 1.22.3** (#474): the code of 1.20.4 under newer numbers, builds for the over-the-air demo. The
  console also holds 1.22.5 to 1.22.7, the same code again ([`versions.md`](versions.md)).
- **Online and offline in about 15 s** (firmware 1.20.4, #466, and console 2.31.26, #460): the light heartbeat, tried
  on a board on 2026-11-30 ([`test-results.md`](test-results.md)).
- **The Raspberry Pi through the board** (Demetrius's Pi link, #58, firmware 1.20.0 to 1.20.3; console 2.31.12 to
  2.31.25): plays from the Pi to the console (1.20.1), Pi OS updates with A/B slots and tryboot, streamed with no SD
  card (1.20.2, #438) and run on hardware (#445, #458), Pi OS releases made on the Pi with deltas made on demand (#445),
  plays and updates at once (#458), and a golden card made from the console (#471)
  ([`pi-os-update.md`](pi-os-update.md), [`pi-tryboot.md`](pi-tryboot.md)). The SD card path of the delta updates
  never ran on hardware ([`pi-delta-update.md`](pi-delta-update.md)).
- **CRANIUM Mix on the Pi** (Adam's #272, #440, #454 and #475, and Demetrius's #471): the DJ application, its audio
  and FLX4 recovery, safe music USBs and shutdown, the FLX4 found at boot with music drives attached, and Raspberry Pi
  OS trixie ([`../pi/cranium-mix/README.md`](../pi/cranium-mix/README.md)).
- **Customers claim and pair their boards** (console 2.31.15 to 2.31.21, apps 0.9.17 and 0.9.18; #433, #439, #443 and
  #447): a one-time code from a release manager, or Pair on Devices with the printed label and a Bluetooth check of the
  board, which the Pi build allows from firmware 1.20.3 ([`customer-site.md`](customer-site.md)).
- **Nothing made up** (console 2.31.23 and 2.31.24, apps 0.9.19 and 0.9.20; #448 and #451): the customer site shows only
  what a board sent or the customer imported.
- **The release flow** (#372, which replaced #339): `main` holds reviewed work and `prod` what is live
  ([`release-flow.md`](release-flow.md)).
- **Mac app 0.4.2 and desktop app 0.1.21** (#360, which replaced #341): Board setup reaches the board that was chosen
  when two are on the cable.

- **Console 2.31.10** (#406, which replaced #400): the rollout tick's log names a board that
  sealed a promotion it cancels as an error, and one that only took it as a warning.
- **Console 2.31.8** (#395): the Serial page's STATUS offers the bluetooth section, and the rollout
  tick's log names a board that had finished a promotion it cancels.
- **Firmware 1.19.5** (#378, which replaced #371; the case itself was never tried on a board): a golden promotion
  cancelled after the board took it is not sealed, if AWS has applied the cancellation by the board's last look (the
  firmware half of #345).
- **Console 2.31.7** (#377): a golden promotion a board has taken never reads as stopped after a
  revocation, the rollout tick's sweep or Make golden (the console half of #345).
- **Firmware 1.19.4** (#366, which replaced #357 and #330): HELP on the nRF7002 DK
  lists every STATUS section.
- **Console 2.31.5** (#355): the rollout tick cancels open golden promotions of revoked releases, and
  revoking again answers 200 when it still cancelled something.
- **Apps 0.9.10** (#351): with two J-Links on the cable, the Android app asks which board at every serial open; the
  iPhone app keeps the same number.
- **Code scanning** (#350): the real alerts fixed, the false positives recorded
  ([`code-scanning.md`](code-scanning.md)).
- **Apps 0.9.7** (#340): no page of the bundle is served without its security policy, also when it is asked for by its
  file's path (#333).
- **Revoking a release cancels its golden promotions** (console 2.31.3, #329): a board that was away no
  longer comes back to seal a revoked release as its golden image, and what a board says its type is comes before what
  its thing says.
- **The nRF5340 DK put on ice** (#314, console 2.31.2, apps 0.9.6, desktop 0.1.20): its board files, Bluetooth-only mode,
  tools and tests left `main`; the tag `archive/nrf5340dk` keeps them, and #319, which would have brought them back,
  was closed ([`versions.md`](versions.md)).
- **Local CI** (#312): `scripts/ci/local-ci.sh` runs the workflows' checks on a teammate's computer and sets the
  `local-ci` commit status, since GitHub Actions is off ([`ci.md`](ci.md)).
- **A redesign of the customer site** (#309, console 2.31.1): boards before mixes, health in plain words, the label first,
  a floating tab bar for the iPhone 17 Pro ([`customer-site.md`](customer-site.md)).
- **Our own Vitals under Monitoring** (#304, console 2.31.0, apps 0.9.5, desktop 0.1.19): stage 2 of our own
  Memfault. Crash-free boards, connected time and the newest release by day, board and version, from what the boards
  already send ([`own-observability.md`](own-observability.md)).
- **AWS lets the console make Pi image deployments and golden promotions** (#301, console 2.30.4): the API role allows
  jobs named `cranium-*`, `gold-*` and `pi-*`.
- **Our own Issues under Crashes** (#298, console 2.30.3, apps 0.9.4, desktop 0.1.18): stage 1 of our
  own Memfault. The boards' crashes, faults and stuck restarts grouped by what went wrong, with the boards and versions
  they hit and whether one came back after a fix ([`own-observability.md`](own-observability.md)).
- **Mac app 0.4.1** (#295): Disconnect frees the board's serial port ([`mac-app.md`](mac-app.md)).
- **A time limit for a canary** (#293, console 2.30.1, apps 0.9.3, desktop 0.1.17): a canary that has not
  confirmed within 6 minutes (3 to 30, chosen per rollout) halts the rest, unless it is visibly still downloading or
  restarting, and a deployment of several boards from the API goes to a canary first ([`fleet.md`](fleet.md)).
- **Raspberry Pi images** (#288, console 2.30.0, apps 0.9.2, desktop 0.1.16): the Firmware page uploads a Pi image package,
  checks it as a board does and deploys it as `pi_delta` jobs to the nRF7002 DKs wired to a Pi. The board side came
  with #58 ([`pi-delta-update.md`](pi-delta-update.md)).
- **Plays** (#283, console 2.29.0): what each board played from its Pi, on its page and in the customer's Mixes. No board
  sends them before firmware 1.20.1, with the Pi link of #58 ([`customer-data.md`](customer-data.md)).
- **Golden image promotion over the air** (firmware 1.19.3, console 2.27.7): the golden image in external flash can be
  replaced with a record signed by an offline key, from Make golden on the Firmware page. It needs 1.19.3's bootloader,
  which takes one flash through the debug port. The owner's nRF7002 DK has run 1.19.3 with that bootloader since
  2026-11-12; **the promotion itself was never tried on a board**, and the golden image in external flash is still
  1.5.0 ([`../firmware/README.md`](../firmware/README.md), "Golden image").
- **A new console layout** (console 2.28.0): navigation in groups, a floating tab bar shaped for the iPhone 17 Pro's
  corners, Fleet folded into Devices and Deployments, and Memfault named Crashes ([`console-design.md`](console-design.md)).
- **Readable counts on the Events timeline** (console 2.27.7): no two numbers overlap, also on a phone.
- **Console fixes** (console 2.27.4 to 2.27.6): a customer sees a board's activity, sessions and health only from when it
  became theirs; Look for boards stays in reach; a Bluetooth passkey set at the serial console goes on record; Wi-Fi location
  lines are kept; a refused update for another board is shown, warned and alerted.
- **Firmware 1.19.1 and 1.19.2** (offline mode on top of listening sessions; the board's own passkey is read at every start,
  a Bluetooth window closes when its time is up, Memfault's metric names match the SDK's). Both ran on the owner's
  board on 2026-11-11 (#205, #207).
- **Offline Bluetooth mode** (console 2.27.0, apps 0.9.0, Mac app 0.4.0): the console's Offline page, in the iPhone, Android and
  Mac apps, reads a board's status and accepts a waiting update over Bluetooth with the board's own passkey, no cloud
  ([`mobile-apps.md`](mobile-apps.md#offline-mode)). Apps 0.9.1 put the serial passkey commands on record.
- **Desktop app 0.1.15** for Windows and Linux: the Bluetooth reader refuses malformed answers. The files are at 0.1.21
  now. The installers kept in `apps/dist/` are the 0.1.0 ones of 2026-11-09 and are stale; the release job that built
  newer ones is off with the rest of GitHub Actions ([`desktop-app.md`](desktop-app.md#releases)).
- **The closed-loop bench** (pull requests #261 and #263): a host-side bench with a Bluetooth telemetry app, a logic analyser
  and a power profiler, MCP tools and 29 host tests that run in CI, and the Hapimatic demo runbook ([`../closed-loop/README.md`](../closed-loop/README.md),
  [`hapimatic-demo.md`](hapimatic-demo.md)). Not run on hardware when the project ended.
- **Documentation**: the feature catalog ([`feature-catalog.md`](feature-catalog.md)); the concept refinement ported into
  the root README's 3.1 and 3.2, beside the power budget, the BOMs and the financial model; and the demonstrations,
  sections 3.5 to 3.7, moved to [`demonstrations.md`](demonstrations.md).
- **A firmware build image on GitHub Packages** (pull request #93): the NCS 3.4.0 toolchain and SDK in one image, built
  by `firmware-image.yml`; the firmware jobs move to it once it is published ([`ci.md`](ci.md)).

## Left unfinished

Nothing was in review when the project ended. What was built and not merged is kept as a tag:

- **Our own crash record and hourly heartbeat line** (stage 3 of our own Memfault, #469: firmware 1.22.0, console
  2.32.0): `archive/own-crash-record`, archived on 2026-12-01; Memfault stays the boards' diagnostics
  ([`own-observability.md`](own-observability.md)).
- **A Bluetooth relay for the cloud connection** (#407, firmware 1.21.0, and #408, the apps):
  `archive/ble-relay-firmware` and `archive/ble-relay-apps`.
- **The board simulator** (#417, which replaced #335): `archive/board-simulator`.
- **Board setup and the Bluetooth update on a real board, in the Mac and desktop apps** (#220):
  `archive/mac-app-hardware-test`.
- **Demetrius's end-to-end tests of Pi OS updates** (#429): `archive/pi-os-e2e-tests`.

Never tried on hardware: the SD card path of the Pi delta updates, the golden image promotion over the air, pairing on
the Pi build, and the closed-loop bench ([`test-results.md`](test-results.md)).

## Not done

Planned, and not done when the project ended:

1. Console fixes from the third bug hunt.
2. More page redesign on top of 2.28.0's, which closed #116 to #121.
3. Push notifications for board events, then home-screen widgets and Live Activities (they need the Apple and Firebase
   keys).

## On hold

- **Firmware RAM and flash headroom** (issue #243), parked: the nRF7002 DK's RAM is nearly full (932 bytes free in
  1.19.3).
- **The nRF5340 DK**, on ice since #314: the tag `archive/nrf5340dk` keeps it; #319, which would have brought it back,
  was closed. Board setup's detection of both board types waits with it.
- **Customer e-mails (SES)**: the choices are kept, but nothing is sent until an SES identity exists
  ([`customer-site.md`](customer-site.md)).
- **Remote update approval** from the site or the apps.
- **The Mixxx Zephyr port**, a side project, archived.
- **Matter over Thread**, dropped by the team on 2026-11-20 and archived on 2026-11-24: #240 is closed and the tag
  `archive/matter-thread` keeps the work.

## Done earlier

- **Listening stats** (console 2.22.0, apps 0.8.20): a "Your listening" tab on the customer site and in the apps'
  customer mode ([`customer-site.md`](customer-site.md)).
- **Security hardening** (console 2.21.1): the live connection rechecks the account, customers' own names are clamped,
  and the customer change limit is atomic.
- **Bulk board setup** (console 2.21.0): several boards in a row from Board setup, with a shared group, name pattern and
  Wi-Fi, each marked done or failed, and the QR labels printed together ([`new-board-setup.md`](new-board-setup.md)).
- **"Roll back to last good" as the one way back** (console 2.20.1): the group "Roll back" button is removed
  ([`fleet.md`](fleet.md)).
- **Scheduled deployments and maintenance windows** (console 2.20.0, apps 0.8.19, desktop app 0.1.14)
  ([`mass-updates.md`](mass-updates.md), [`fleet.md`](fleet.md)).
- **A weekly fleet report** (console 2.19.0, apps 0.8.18, desktop app 0.1.13) ([`reports.md`](reports.md)).
- **Customer actions** (console 2.18.0, apps 0.8.17, desktop app 0.1.12): rename a board, choose notifications, see a
  waiting update ([`customer-site.md`](customer-site.md)), and Adam's photo on the About page (2.18.1).
- **Search and filters** on the long lists (console 2.12.0): kept in the page's address ([`search-filters.md`](search-filters.md)).
- **A rollout health gate and alert rules** (console 2.13.0): a rollout waits on Memfault's data, and rules send alerts
  ([`alerts.md`](alerts.md), [`fleet.md`](fleet.md)).
- **A view of what an activity entry changed**, before and after (console 2.13.1) ([`audit-diff.md`](audit-diff.md)).
- **The rollout schedule fix** (console 2.13.2): the schedule gets all the settings it needs, with a test for that.
- **The iPhone app updates itself through SideStore** (console 2.13.3, apps 0.8.12) ([`mobile-apps.md`](mobile-apps.md)).
- **QR codes and labels for boards**, and Scan board in the phone apps (console 2.13.4, apps 0.8.13, desktop app 0.1.8)
  ([`new-board-setup.md`](new-board-setup.md)).
- **Release notes from the commits** (`scripts/release/notes.sh`, and `--notes` in `github-release.sh`).
- **Console deploys by tag:** pushing `console-v<version>` deployed it from GitHub Actions, until Actions was turned
  off ([`ci.md`](ci.md)). Since 2026-11-28 only a commit on `prod` is deployed ([`release-flow.md`](release-flow.md)).
- **Staged rollouts with parallel stages** (console 2.8.0): a canary, then 1 to 10 stages that each update all their
  boards at once, with a soak time and a failure limit, and a suggested plan in the Roll out dialog
  ([`fleet.md`](fleet.md)).
- **Board setup from the console** (console 2.6.1 to 2.8.1): a board on USB is registered and brought online from the
  Developer section, with the Wi-Fi defaults kept in AWS. It works in Chrome and Edge, in the desktop app and, from
  0.8.8, in the Android app over USB. The iPhone cannot open a USB serial port, so its app has neither Board setup nor
  the Serial console ([`new-board-setup.md`](new-board-setup.md)).
- **Memfault in the console** (console 2.6.0 and 2.11.0): issues, crash backtraces, reboot reasons, a board's heartbeat
  metrics charted over 24 hours or 7 days, and the fleet's reboots, software versions and latest metrics
  ([`memfault.md`](memfault.md)). Firmware 1.15.0 adds the power status and Zephyr's default metrics.
- **A Database page** for release managers (console 2.10.0): the console's tables, read only, with export
  ([`database.md`](database.md)).
- **A new look for the console** (console 2.9.0): an app's frame, grouped lists, phone first
  ([`console-design.md`](console-design.md)).
- **The apps and the desktop app** show all of these pages (apps 0.8.9, desktop app 0.1.5); the Windows and Linux
  desktop app is released ([`desktop-app.md`](desktop-app.md), [`mobile-apps.md`](mobile-apps.md)).
- **One sign-in form** for the team and for customers (console 2.4.5, apps 0.8.3).
- **Every release image kept in git**, and the console deployed from GitHub Actions until Actions was turned off on
  2026-11-24; since then it is deployed from the owner's laptop ([`ci.md`](ci.md)).
- **A native Mac app** (Mac app 0.3.0): the console's own pages, with the Serial console, Board setup, Bluetooth updates
  and the Mac's menus ([`mac-app.md`](mac-app.md)).
