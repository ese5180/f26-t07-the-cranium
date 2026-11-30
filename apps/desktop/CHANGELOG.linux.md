# The desktop app for Linux: changes

One entry per version, newest first; the version is `extraMetadata.version` in `electron-builder.linux.yml`, and each
released version is tagged `desktop-linux-v<version>` ([docs/versions.md](../../docs/versions.md)). The first
paragraph is what a release says.

## 0.1.22

Crashes and hourly metrics from the boards' own records (console 2.32.0 and later): a board on firmware 1.22.0 sends its last crash, and a crash is an issue under Crashes with its registers and the addresses it was called from; every hour it also sends what it counted itself, and a board's Vitals show it (time on AWS IoT and Wi-Fi, Wi-Fi drops, reconnects, reports not sent, CPU and supply voltage), with a chart of each hour of the last 7 days.

Nothing of the app changed but its version and one line of its security policy (`src/lib/policy.mjs`), which leaves the shared template's place for the Pi package upload's address empty, as the desktop app has no such upload (#421, which gave the app no number): the pages are the console's, and the app loads them as before.

## 0.1.21

Pages on screen stay there through console updates, and a page always comes with its security policy.

- Two console deploys while the app stayed open deleted the files of the pages on screen, so Admin mode (`/admin`) or the customer site then answered Not found until Reload. An update now keeps the files of the bundle the window shows when the files are deleted (`store.update(consoleUrl, { keeping: () => launched })`), and an update that joins one under way keeps its caller's too, as the iPhone and Mac apps keep theirs. A Reload still choosing its bundle when the files go waits for the deletion, or the deletion for it, so the bundle it shows is the one kept (#331).
- A page asked for by its file's own address (`/admin/index.html`, `/index.html`) came whole with no Content-Security-Policy. The app now serves a page only through its route, with the route's policy, and answers any other `.html` with Not found (`lib/manifest.mjs` `resolveRequest`), as the phone and Mac apps do (#333).

## 0.1.20

One board type (console 2.31.2 and later): the nRF5340 DK is set aside, and the pages no longer mark a board as "Bluetooth only".

Nothing of the app changed but its version and a comment in `src/lib/serial-ports.mjs`, which names the nRF7002 DK alone: the pages are the console's, and the app loads them as before.

## 0.1.19

Vitals (console 2.31.0 and later): a new page under Monitoring shows how the boards are doing over 7, 30 or 90 days, from what they already send: the share of boards with no crash, the share of the time they were connected, the share on the newest release, restarts, connection drops and memory that ran low, by day, by board and by version. A board's vitals add its Wi-Fi signal, lowest free heap and longest uptime of the last 7 days.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.18

Our own Issues (console 2.30.3 and later): under Crashes, a tab beside Memfault's issues lists the boards' crashes, faults and stuck restarts grouped by what went wrong, with how often, on which boards and versions, and whether one came back after a fix. The customer pages' Connect device and empty journal now say that the tracks from the Raspberry Pi are built and need firmware 1.20.1 on the board.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.17

A canary's time limit (console 2.30.1 and later): the rollout dialogs and New deployment have a Canary time limit, and a rollout whose canary has not confirmed in time stops and says why.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.16

Raspberry Pi images from the console (2.30.0 and later): the Firmware page lists them, deploys one to the boards wired to a Pi with what each would download, and follows each board's progress; the Devices list marks the boards with a Pi. A package is uploaded from the console's website, since the app's pages may talk to the console alone.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.15

The app reads only well-formed answers from a board over Bluetooth. Its CBOR reader took a "break" byte where none may stand (inside a list or map of known length, or after a tag) as a value, read a number as part of a text string sent in pieces, and took a key named "__proto__" as the shape of the whole answer instead of as a key. Each of these is now refused as a reading error, as other malformed answers already were; what Zephyr's MCUmgr sends reads as before.

src/lib/cbor.mjs; smp.test.mjs checks each case.

## 0.1.14

Scheduled starts and maintenance windows from the console (2.20.0 and later): a deployment, a staged rollout or a roll back to last good can be scheduled for later, and a group can have a maintenance window.

## 0.1.13

The weekly fleet report from the console (2.19.0 and later): the Reports page, a printable page per week, its CSV, and the Monday e-mail for release managers.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.12

Customer actions on the customer site (console 2.18.0 and later): customers rename their boards and choose their e-mails, and the console's activity log shows what they did.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.11

Account management from the console (2.17.0 and later): the Team page, where release managers manage the team's accounts, and a customer's password reset and removal.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.10

Compare boards and a version timeline from the console (2.16.0 and later): every version a board ran on its page, and 2 to 4 boards side by side.

Nothing of the app changed but its version: the pages are the console's, and the app loads them as before.

## 0.1.9

Roll back to last good from the console (2.14.0 and later): on a group or the Fleet page, every board back to the last version it ran confirmed, after a preview, as staged rollouts with the health gate always on.

Nothing of the app changed but its version: the page is the console's, and the app loads it as before.

## 0.1.8

Boards' QR codes and labels from the console (2.13.4 and later): Show QR / Print label on a board's page, and the label after Board setup. The desktop app prints them like the website; it has no Scan board, as a computer doesn't scan its boards' labels.

The bridge's new feature `camera` (`camera.scan`, the phones' Scan board) is not offered here: it is in
`NOT_OFFERED` in src/lib/features.mjs with the reason, so `test/bridge.test.mjs` holds the app to the contract. No page
is left out, and nothing else in the app changed.

## 0.1.7

Alerts and safer rollouts in the app (console 2.13.0 and later): an Alerts page where release managers turn each alert rule on or off and set its threshold, a toast in the open app as soon as an alert goes out, and a Health gate on a staged rollout that holds the next stage until Memfault shows no new issue and no unexpected reboot.

The Alerts page (`#/alerts`) is in apps/shared/pages.json, so `test/pages.test.mjs` checks that the console has it
and that its route takes the app's sign-in. Nothing else in the app changed.

## 0.1.6

Search and filters on the console's long lists in the app (console 2.12.0 and later): the activity log, the events and the board log are searched by the server, and the boards, releases, deployments, tokens, customers and Memfault issues as they are shown, each with filters that fold under a Filters button on a phone.

The pages are the console's, so nothing new is listed in apps/shared/pages.json and nothing else in the app changed.

## 0.1.5

The console's Memfault pages in the app (console 2.11.0 and later): a board's page charts its Memfault heartbeat metrics over 24 hours or 7 days, and the Memfault page shows the fleet's reboots by reason, the software versions and each board's latest metrics.

The board card "Memfault metrics" is in apps/shared/pages.json, so `test/pages.test.mjs` checks that the console draws it and that
its route takes the app's sign-in. Nothing else in the app changed.

## 0.1.4

The console's Database page comes with the app, under Developer, for release managers: the console's tables, read only, with filters, each item's fields, and an export as CSV or JSON that is saved where you choose.

The page is the console's own (2.10.0 and later); `test/pages.test.mjs` checks it through `apps/shared/pages.json`, and
the export goes through the app's `file.share`.

## 0.1.3

The console's Memfault page comes with the app: the issue list, an issue's traces, backtraces and registers, and the In Memfault card on a board's page, with its reboots, events and issues. A test now fails if a console page is missing from the app.

The window shows the console's own pages, so the Memfault page comes with the console (2.6.0 and later).
`test/pages.test.mjs` reads `apps/shared/pages.json` with the console's sources and checks each page: its section,
its script in the bundle, its API routes open to the app's sign-in, and the window's rules (docs/mobile-apps.md,
"Pages in every app").

## 0.1.2

Staged rollouts as on the console from 2.8.0: after the canary, the boards update in stages, all of a stage at once, with the number of stages, the batch size, the wait between stages and the failure limit chosen in the Roll out form from the console's suggestion. A rollout's page shows each stage as it goes.

The window shows the console's own pages, so the form and the stage view come with the console; nothing in the app
itself changed but its version.

## 0.1.1

When the page asks for a serial port, the app names a J-Link's two ports, the console port and the log port, and offers the console port first. Board setup can register a board from the app, and fills in the Wi-Fi network from the console's defaults.

`src/lib/serial-ports.mjs`: the higher-numbered of a J-Link's two ports is its console (VCOM1), by number, with
`defaultId` on it. The register route takes the app's sign-in from console 2.6.3. Not yet tried with a board on Linux.

## 0.1.0

The first Linux app: the console and the customer site in a window of their own, with their pages kept on the computer and brought up to date from the console, the USB console over a J-Link, and updates to a board over Bluetooth. An AppImage for any distribution, and a .deb and an .rpm that add the menu entry and the board's USB rule.

Electron 44.9.3, x64: `Cranium-0.1.0.AppImage`, `cranium_0.1.0_amd64.deb` and `cranium-0.1.0.x86_64.rpm`. The .deb
and the .rpm install the app in `/opt/Cranium`, the command `cranium`, the menu entry with its icon, the J-Link's
udev rule (`70-cranium-jlink.rules`, with `uaccess`) and, on Ubuntu 24.04, electron-builder's AppArmor profile for
the sandbox. Web Bluetooth is switched on for Linux. None is signed. Not yet tried on a Linux computer by a person:
CI builds all three on Ubuntu with the example configuration, and installs and removes the .deb.
