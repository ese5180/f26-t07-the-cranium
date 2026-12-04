# docs

The project's documents, grouped by what a reader comes for. The project ended on 2026-12-01, after the final demo:
these pages describe it as it stood then. The course manual's own sections are in the [root README](../README.md).
Each part of the repository has its own README as well: the [firmware](../firmware/README.md), the
[cloud stack](../cloud/README.md), the [apps](../apps/README.md), the [Raspberry Pi's side](../pi/README.md), the
[firmware images](../binaries/README.md) and the [scripts](../scripts/README.md).

## Start here

| Document | What it covers |
| --- | --- |
| [`roadmap.md`](roadmap.md) | Where the project ended: what was done last, what was built and archived, what was not done, what is on hold |
| [`feature-catalog.md`](feature-catalog.md) | The active features in one place: what each does, where it lives and how to reuse it on another IoT device |
| [`versions.md`](versions.md) | The versions of the firmware, console, apps and Pi OS, which are live, and the rule for raising them |

## Firmware and boards

| Document | What it covers |
| --- | --- |
| [`new-board-setup.md`](new-board-setup.md) | Setting up a blank board: with the script, from the console's Board setup, or by hand |
| [`led-guide.md`](led-guide.md) | What every LED pattern on the nRF7002 DK means, and what to do about it |
| [`memfault.md`](memfault.md) | Memfault, the boards' diagnostics: crashes, reboots and fleet metrics over the AWS IoT connection |
| [`own-observability.md`](own-observability.md) | Our own Issues and Vitals, built from what the boards send, and the archived design of the rest |

## Cloud and console

| Document | What it covers |
| --- | --- |
| [`aws-iot.md`](aws-iot.md) | Firmware updates through AWS IoT: the stack, a board's identity, the shadow, an update step by step, the console, security, the threat model and cost |
| [`fleet.md`](fleet.md) | Board types and names, groups and staged rollouts, commands, location by Wi-Fi and alerts |
| [`mass-updates.md`](mass-updates.md) | Updating many boards at once, and a Memfault-led design that was not built |
| [`fleet-health.md`](fleet-health.md) | The fleet health score on the Overview: its parts, weights, daily snapshots and API |
| [`compare.md`](compare.md) | Compare 2 to 4 boards side by side, and each board's version timeline |
| [`alerts.md`](alerts.md) | The alert rules, how each is checked and how alerts reach people |
| [`reports.md`](reports.md) | The weekly fleet report: a printable page per week, its CSV and the Monday e-mail |
| [`live.md`](live.md) | Live updates: how an open page hears of a change, and takes a new console version by itself |
| [`search-filters.md`](search-filters.md) | Search and filters on the long lists, kept in the page's address |
| [`audit-diff.md`](audit-diff.md) | What each activity entry changed, before and after, and what is never recorded |
| [`database.md`](database.md) | The Database page: the console's DynamoDB tables, read only, for release managers |
| [`accounts.md`](accounts.md) | The Team page: the team's accounts, tiers and states; customers' password resets and removal |
| [`console-design.md`](console-design.md) | The console's look: phone first, grouped lists, and the principles behind it |

## Customers and apps

| Document | What it covers |
| --- | --- |
| [`customer-site.md`](customer-site.md) | The customer site: its pages, accounts, ownership, and claiming and pairing a board |
| [`customer-data.md`](customer-data.md) | What the customer sees, page by page, and what the board must send |
| [`mobile-apps.md`](mobile-apps.md) | The iPhone and Android apps: the app shell, sign-in, Bluetooth updates, offline mode and releases |
| [`desktop-app.md`](desktop-app.md) | The desktop app for Windows and Linux: what both share |
| [`desktop-windows.md`](desktop-windows.md) | The desktop app on Windows |
| [`desktop-linux.md`](desktop-linux.md) | The desktop app on Linux |
| [`mac-app.md`](mac-app.md) | The Mac app: the console's own pages in a native macOS app, with the serial console and Board setup |

## Raspberry Pi

The Pi has no network of its own: it reaches the cloud only through the board, over SPI. CRANIUM Mix, the DJ
application it runs, is in [`pi/cranium-mix/`](../pi/cranium-mix/README.md).

| Document | What it covers |
| --- | --- |
| [`pi-link.md`](pi-link.md) | The SPI link from the Pi to the board, and setting up a bench step by step |
| [`pi-os-update.md`](pi-os-update.md) | Pi OS updates with A/B slots and tryboot, the board's side: the job, the link, the download, what ran on hardware |
| [`pi-tryboot.md`](pi-tryboot.md) | The Pi's side of those updates: the card's layout, the tools and how to use them |
| [`pi-delta-update.md`](pi-delta-update.md) | Pi delta updates: only the changed blocks, through the board's SD card (never run on hardware) |
| [`demo-pi-setup.md`](demo-pi-setup.md) | A demo Pi from a blank card: the golden card, the wiring, and the over-the-air updates to show |

## Releases, CI and testing

| Document | What it covers |
| --- | --- |
| [`release-flow.md`](release-flow.md) | `main` and `prod`: the deploy package, a prod deploy, firmware and app releases, rolling back |
| [`ci.md`](ci.md) | Local CI: what runs, what it proves and what it does not, and the GitHub workflows, which are off |
| [`test-results.md`](test-results.md) | What was tried on a real board, and what was not |
| [`code-scanning.md`](code-scanning.md) | The CodeQL alerts: which were fixed, and why the rest are false positives |

## The course and its demos

| Document | What it covers |
| --- | --- |
| [`demonstrations.md`](demonstrations.md) | The manual's demonstrations: 3.5 wireless demo and secure firmware updates, 3.6 fleet management, 3.7 closing the loop |
| [`requirements-evidence.md`](requirements-evidence.md) | The evidence for the root README's software and hardware requirements |
| [`final-demo.md`](final-demo.md) | The final demo of 2026-12-01: the run sheet and the study guide |
| [`hapimatic-demo.md`](hapimatic-demo.md) | The closed-loop bench's runbook for manual 3.7: the checklist, the run, the results and putting Cranium back |
| [`fleet-demo.md`](fleet-demo.md) | The 3.11 fleet-management checkoff, step by step: a record, since the checkoff has passed (`scripts/fleet/fleet-check.sh` still checks it) |

## Closed-loop bench

[`closed-loop/`](../closed-loop/README.md) is Adam's hardware-in-the-loop bench for manual section 3.7, brought in from
[adamshal/cranium-closed-loop](https://github.com/adamshal/cranium-closed-loop) with its history and kept apart from
`firmware/`. It follows the course's [Hapimatic example](https://github.com/ese5180/hapimatic-test-v1): its own Zephyr
app on the nRF7002 DK takes track events over UART with CRC and sequence checks and forwards them over Bluetooth, and a
Python workbench (`./bench`) builds a baseline and a low-power profile, flashes them, checks UART timing on a Saleae and
current on a PPK2 against `requirements.json`, and keeps the evidence. Its 29 host tests run in local CI
([ci.md](ci.md)); it was not run on hardware before the project ended. Flashing the bench app replaces the product
firmware and its bootloader on that DK: set the board up again afterwards ([new-board-setup.md](new-board-setup.md)).
MIT, with Adam's `LICENSE` and `NOTICE.md`; Hapimatic (AGPL-3.0) is downloaded by `setup.sh`, never committed.

## History and archive

Records of past decisions and demos, in [`archive/`](archive/), kept as they were and no longer kept up to date:

| Document | What it records |
| --- | --- |
| [`archive/raspberry-pi-ota.md`](archive/raspberry-pi-ota.md) | The study that chose the Raspberry Pi's operating system and update design |
| [`archive/code-map.md`](archive/code-map.md) | Where in the code to point for the 3.11 checkoff, by file and function |

Work that was built and not merged is kept as git tags, nothing of it on `main` (`git show <tag>` says what each holds):

| Tag | What it holds |
| --- | --- |
| `archive/own-crash-record` | Our own crash record and hourly heartbeat line, Memfault made opt-in (#469; firmware 1.22.0, console 2.32.0) |
| `archive/ble-relay-firmware`, `archive/ble-relay-apps` | A Bluetooth relay for a board's cloud connection through a paired phone (#407, #408) |
| `archive/board-simulator` | The real firmware on a simulated nRF7002 DK, headless and in the console (#417) |
| `archive/mac-app-hardware-test` | The Mac and desktop apps' hardware test checklist (#220) |
| `archive/pi-os-e2e-tests` | End-to-end tests of Pi OS updates, console to board to Pi (#429) |
| `archive/nrf5340dk` | The nRF5340 DK, Bluetooth only, on ice since 2026-11-27 ([versions.md](versions.md#on-ice)) |
| `archive/matter-thread` | Matter over Thread on the nRF7002 DK (#240) |
| `archive/mixxx-zephyr` | The Mixxx DJ engine ported to Zephyr (#133) |
