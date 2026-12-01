# Requirements evidence

The data behind eight requirements of the root [README](../README.md): HW 01 to HW 04 from section 3.2.7 (Hardware
Requirements Specification), and SRS 01, SRS 03, SRS 04 and SRS 05 from section 3.2.8 (Software Requirements
Specification). For each one this page quotes the requirement, says how it was checked, gives the numbers with where,
when and how they were measured, and says whether it is met. Four documents in [evidence/](evidence/) hold the detail,
and [evidence/data/](evidence/data/) holds the raw data: the console's answers, test output, the build's memory report
and quoted excerpts.

## What was measured, on what, and when

Everything was gathered on 2026-12-01 between 20:09 and 20:40 UTC, without touching a board:

- **The boards**, by read-only requests to the live console's API: four nRF7002 DKs, CRVIHAAN01, CRAdam0001 and
  CR0CHRIS01 on firmware 1.22.5+0, and CRDEMI0001 on 1.20.3+0, which is wired to a Raspberry Pi 5.
- **The build**: the Pi build of firmware 1.22.7 (commit 23bae055, built that day), its configuration and its memory
  report. It has not run on a board. That commit is on a local demo branch, not on GitHub; its firmware source is
  main's, with only the version number changed ([versions.md](versions.md) line 10).
- **Tests**, light ones run one at a time on a Mac at commit 83ba90ce: the firmware's host tests of the Pi link, the Pi
  helpers' Python tests and two of the cloud's test files. The storage tests were run again at 257d4a06, where
  `pi/cranium-mix` is the same.

The hardware results come from pull requests #440, #453 (closed, its commits merged through #466), #454, #466, #471
and #475, from [test-results.md](test-results.md) and from the CRANIUM Mix documents in
[pi/cranium-mix](../pi/cranium-mix/), dated 2026-11-01 to 2026-12-01. CRANIUM Mix is the team's DJ application, built
from Mixxx. "The appliance" below is the Raspberry Pi 4 with the 7-inch 800 x 480 DSI touchscreen and the DDJ-FLX4 that
those documents describe; "the demo Pi" is CRDEMI0001's Pi 5.

Times are UTC unless a zone is named. Line numbers are as on main at commit 257d4a06, where the README is the same as at
83ba90ce; the data files give theirs at 83ba90ce.

## Results

_Met_: every clause of the requirement is shown by recorded data. _Partly met_: some clauses are shown, and the section
says what is missing. _Not shown_: nothing recorded shows it.

None of the eight is met in full by recorded data. The firmest numbers are for the nRF5340 half of HW 01, the board's
start under SRS 01, the Pi link's bench and live traffic under SRS 03, and the playlists and saved cues under SRS 04.

| Requirement | Name                      | Result                                                                       | Key number                                                                                                                                                     | Evidence                                    |
| ----------- | ------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| HW 01       | Processors                | Partly met: the nRF5340 clause is met for the DK's I/O, the Pi clause partly | 5 firmware updates over Wi-Fi on 2026-12-01, 177.5 to 178.9 s each; the 1.22.7 build keeps every memory floor (app: 42,354 B of flash and 2,448 B of RAM free) | [HW 01](#hw-01-processors)                  |
| HW 02       | Operable without laptop   | Partly met                                                                   | The demo Pi restarted straight into CRANIUM Mix, "up 11 s after boot" (one run); the board's Wi-Fi is still set from a keyboard                                | [HW 02](#hw-02-operable-without-laptop)     |
| HW 03       | Deck Interface            | Partly met                                                                   | A 7-inch 800 x 480 capacitive display in the BOM; two-finger touch passed at 800×480 with injected touches; the unit's ports not counted                       | [HW 03](#hw-03-deck-interface)              |
| HW 04       | Wired Audio Outputs       | Partly met                                                                   | 0 audio parts in the BOM; the master goes to FLX4 channels 1-2, the headphones to 3-4; no FLX4 output recorded on hardware                                     | [HW 04](#hw-04-wired-audio-outputs)         |
| SRS 01      | Boot and Device Detection | Partly met: (a) partly, (b) not shown, (c) partly                            | 5 power-on boots of CRVIHAAN01: 11.099 to 11.109 s from its first log line to AWS IoT, against 30 s                                                            | [SRS 01](#srs-01-boot-and-device-detection) |
| SRS 03      | MCU/PI Handshake          | Partly met                                                                   | Bench: 100 messages in 5.5 s, nothing resent; live: 7 plays and 9 Pi OS updates through the board. Over SPI, not UART, and no power value read                 | [SRS 03](#srs-03-mcupi-handshake)           |
| SRS 04      | Library Support           | Partly met: met on a copy of a real export, not shown on the Pi              | 180 of 180 Hot Cues and Hot Loops kept across 71 tracks; a 47-track playlist opened with one tap                                                               | [SRS 04](#srs-04-library-support)           |
| SRS 05      | Data Integrity            | Partly met: a shutdown by the Pi, none by the MCU                            | 42 of 42 storage tests pass; FAT16, FAT32 and exFAT images refuse writes with their hashes unchanged; the MCU triggers no shutdown                             | [SRS 05](#srs-05-data-integrity)            |

Not assessed here: HW 05 (Mechanical) and SRS 02 (Audio Performance). For SRS 02, the CRANIUM Mix validation notes still
list "sustained two-deck audio" among what needs "hardware validation"
([VALIDATION.md](../pi/cranium-mix/docs/VALIDATION.md) lines 157-158).

## HW 01 Processors

> The device shall be controlled by the nRF5340 microcontroller on a Nordic nRF7002 DK, which manages the I/O
> peripherals, the nRF7002 Wi-Fi 6 companion chip and Bluetooth LE. A Raspberry Pi 4 (2 GB) shall run Mixxx and drive
> the touchscreen.

README line 119. MVP Changes (line 89) adds "Revision - Only using the 7002 on the same DK", with the status "Complete -
Block Diagram".

**How it was checked.** The configuration and memory report of the 1.22.7 Pi build; the four boards on the live console,
with their updates, Wi-Fi signal and Bluetooth record; the hardware records in test-results.md and PR #471; and, for the
Pi, the README's BOM, the CRANIUM Mix documents and PRs #471 and #475.

| What                                     | Value                                                                                                                                                                                                                                                                                                                                                   | Where, when and how                                                                                    | Source                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| The firmware's target                    | `nrf7002dk/nrf5340/cpuapp/ns`: the nRF5340's application core, non-secure beside TF-M, started by MCUboot                                                                                                                                                                                                                                               | the 1.22.7 Pi build (commit 23bae055): its `.config` and devicetree, read 2026-12-01 at about 20:10    | [config-1.22.7-pi.txt](evidence/data/nrf-cloud/config-1.22.7-pi.txt)                                                     |
| What the nRF5340 runs                    | the nRF7002 Wi-Fi chip on QSPI; Bluetooth LE, with its controller on the network core; the SPI target for the Pi (SPIS3); the MCUboot update slot (933,888 bytes) in the DK's MX25R6435F external flash; Button 1 and Button 2                                                                                                                          | the same build                                                                                         | the same file                                                                                                            |
| Memory left in each image                | app: 42,354 B of flash free (floor 41,984) and 2,448 B of RAM (floor 2,048); TF-M: 552 B of flash (floor 500) and 12,532 B of RAM (floor 12,288); MCUboot: 12,484 B of flash (floor 12,288). No problems                                                                                                                                                | `tools/memory_budget.py --configuration "Pi delta updates"` on that build, 2026-12-01 20:09:44, exit 0 | [memory-1.22.7-pi.txt](evidence/data/nrf-cloud/memory-1.22.7-pi.txt)                                                     |
| The boards                               | 4 nRF7002 DKs, each listed by Memfault with the hardware `nrf7002dk`: CRVIHAAN01, CRAdam0001 and CR0CHRIS01 on 1.22.5+0, CRDEMI0001 on 1.20.3+0                                                                                                                                                                                                         | live console: `GET /devices` at 20:11:29, `GET /memfault/fleet` at 20:13:33                            | [devices.json](evidence/data/nrf-cloud/devices.json), [memfault-fleet.json](evidence/data/nrf-cloud/memfault-fleet.json) |
| Updates over Wi-Fi                       | 5 on 2026-12-01, on three boards, each succeeded and kept, 177.5 to 178.9 s from start to end; a sixth, CR0CHRIS01's first try, was canceled after 19 s, before it installed. Of the 13 firmware deployments among the console's 25 newest updates (2026-11-30 02:46 to 2026-12-01 18:52, all four boards), the other 12 succeeded, in 173.1 to 179.2 s | live console: `GET /updates` at 20:11:56; durations are end minus start                                | [updates.json](evidence/data/nrf-cloud/updates.json)                                                                     |
| Wi-Fi signal                             | CRVIHAAN01 over 24 hours, as the console thins its samples: 132 points, each the mean of a 144 s slot, from -71 to -49 dBm, median -60 dBm. Single samples may lie outside that range                                                                                                                                                                   | live console, 2026-11-30 20:14 to 2026-12-01 20:14                                                     | [samples-CRVIHAAN01-24h.csv](evidence/data/nrf-cloud/samples-CRVIHAAN01-24h.csv)                                         |
| Bluetooth LE                             | the first update over Bluetooth, to 1.11.4: 844,762 bytes in 57 s, at 2M PHY, paired with LE Secure Connections. In the 1.22.7 Pi build Bluetooth is for pairing only (`CONFIG_APP_BT_PAIR_ONLY=y`)                                                                                                                                                     | one nRF7002 DK and an iPhone, 2026-11-03; the board's log                                              | [test-results.md](test-results.md) lines 141-164                                                                         |
| The link to the Pi                       | 7 plays from the Pi's Mixxx reached the console through the board; Pi OS 1.11.1 went through the board to the Pi, 10,240 of 10,240 bytes, confirmed                                                                                                                                                                                                     | CRDEMI0001 and its Pi 5, 2026-11-30 17:37 to 2026-12-01 06:38                                          | [CRDEMI0001-pi.json](evidence/data/nrf-cloud/CRDEMI0001-pi.json); PR #471                                                |
| The Pi in the BOM                        | "Raspberry Pi 4 Model B, 2 GB RAM"                                                                                                                                                                                                                                                                                                                      | README, Hardware BOM                                                                                   | [README](../README.md) line 162                                                                                          |
| The Pi CRANIUM Mix is made for           | "Raspberry Pi 4, ARM64 Debian Bookworm, an 800 x 480 DSI touchscreen, and Pioneer DDJ-FLX4"                                                                                                                                                                                                                                                             | the CRANIUM Mix documents                                                                              | [pi/cranium-mix/README.md](../pi/cranium-mix/README.md) lines 3-4                                                        |
| The Pi 4 in use                          | the appliance's SD card, returned on 2026-12-01, holds two boot reports; a user reported that day that the startup fix worked on the physical setup                                                                                                                                                                                                     | the appliance                                                                                          | [FLX4-BOOT-READINESS.md](../pi/cranium-mix/docs/FLX4-BOOT-READINESS.md) lines 3-12; PR #475                              |
| The Pi on the link and in the final demo | a Raspberry Pi 5                                                                                                                                                                                                                                                                                                                                        | PR #471, 2026-11-30 and 12-01                                                                          | PR #471; [final-demo.md](final-demo.md) line 5                                                                           |
| RAM of the Pis used                      | not recorded                                                                                                                                                                                                                                                                                                                                            |                                                                                                        |                                                                                                                          |

**Result: partly met.**

- **The nRF5340 clause is met, for the I/O on the DK.** The firmware is built for the nRF5340's application core on the
  nRF7002 DK, which runs the nRF7002 Wi-Fi chip, Bluetooth LE, the Pi link, the external flash and the buttons. The
  build keeps every memory floor, and four of these boards run the product and update over Wi-Fi in about three
  minutes. The unit's other I/O, the FLX4, the touchscreen and the music drive, connect to the Pi, as the README's
  block table has it (lines 70-72).
- **The Pi clause is partly met.** The Pi 4 (2 GB) is the part in the BOM and the Pi that CRANIUM Mix is made for, and a
  user reported on 2026-12-01 that the appliance's startup fix worked on the physical setup.

Missing:

- A record that reads out the Pi 4's model and RAM, or times Mixxx running on it.
- A Pi 4 on the link to the board: the Pi recorded there, and in the final demo, is a Pi 5 ("A Pi 4B is untested",
  PR #471 gap 3).
- The Pi driving the 7-inch touchscreen, on record: the setup documents describe it, and the demo Pi's guide uses an
  HDMI screen. The screen itself is under HW 03.
- Wi-Fi 6 (802.11ax) operation: the nRF7002 is a Wi-Fi 6 chip, but the standard the boards used is not recorded.

Detail: [evidence/nrf-cloud.md](evidence/nrf-cloud.md#hw-01-processors). Raw data: the files linked above, and
[pr-excerpts.txt](evidence/data/nrf-cloud/pr-excerpts.txt) for PRs #453, #466, #471 and #475.

## HW 02 Operable without laptop

> All playback functions, mixing, library browsing, and setup shall be fully operable using only the controller and
> built in screen. No external computer is required at any point.

README line 120. MVP Changes (line 90) has the same text, with the status "Complete - Adam’s Demo". No written record of
that demonstration, its date or its steps, was found in the repository.

**How it was checked.** What the appliance offers on its touchscreen and the FLX4, from the CRANIUM Mix documents; the
host tests of its startup helpers; the hardware records of PR #471 and the user's reports in the CRANIUM Mix documents;
and each routine step of the setup guides that still needs a computer or a keyboard.

| What                                | Value                                                                                                                                                                         | Where, when and how                                                                              | Source                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Start into the DJ app               | "CRANIUM Mix up 11 s after boot; link and collector active; metrics live in 10 s"                                                                                             | the demo Pi, restarted with autostart, 2026-11-30 or 12-01; one run, how it was timed not stated | PR #471, [excerpt](evidence/data/pi-startup/pr471-hardware-excerpt.txt)                                                                    |
| Played on the appliance             | "The physical report was one or two decks, Pi 3.5 mm output, centered trim and bass boosted above center"; "The user reported early red indications on the FLX4 channel LEDs" | the user's reports from real use, recorded by 2026-11-30; the dates of use not stated            | [AUDIO-HEADROOM.md](../pi/cranium-mix/docs/AUDIO-HEADROOM.md) lines 17-18; [DECK-METER.md](../pi/cranium-mix/docs/DECK-METER.md) lines 3-4 |
| The touchscreen                     | SOURCE, BROWSE, TAG LIST, PLAYLIST, SEARCH, MENU and INFO along the top; MENU → CONTROLLER SETUP and AUDIO OUTPUT SETUP; SOURCE → EJECT USB; SHUT DOWN                        | the appliance's design                                                                           | [PI-TRIAL.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md) lines 7-10, 125-137 and 151-160                                   |
| The FLX4 in the library             | "BROWSE press opens/enters, encoder turn selects, SHIFT+BROWSE goes BACK, SHIFT+LOAD1 opens SOURCE, and LOAD1/LOAD2 load the selected track into each deck"                   | the appliance's design                                                                           | PI-TRIAL.md lines 41-43                                                                                                                    |
| Host tests                          | `test_appliance.py` 19 of 19 and `test_kiosk.py` 6 of 6 pass                                                                                                                  | a Mac, 2026-12-01 20:11:46 and 20:11:49, software only                                           | [pi-helper-tests.txt](evidence/data/pi-startup/pi-helper-tests.txt)                                                                        |
| Setting the board's Wi-Fi           | at the DK's serial console, 115200 baud, typed on a keyboard: "The board remembers one network only, so redo this after it has been used elsewhere."                          | at each new place                                                                                | [demo-pi-setup.md](demo-pi-setup.md) lines 74-77; PR #471 gap 5                                                                            |
| A new card, or a CRANIUM Mix update | a computer: a helper Pi or Raspberry Pi Imager writes the card; an update is staged on the SD card from a Mac, or installed from a terminal on the Pi                         | once per Pi; at each update                                                                      | demo-pi-setup.md lines 20-53; [PI-DEPLOYMENT.md](../pi/cranium-mix/docs/PI-DEPLOYMENT.md) lines 27-38                                      |

**Result: partly met.** PR #471's run shows the demo Pi starting by itself into CRANIUM Mix, and the user's reports
describe playing the appliance with one or two decks, the FLX4 attached. Missing:

- A recorded run in which a set is played, mixed, browsed and set up with only the touchscreen and the FLX4 attached.
- A way to set the board's Wi-Fi without a keyboard at its serial console (PR #471 gap 5).
- A way to write a card, or to install an app update, without a computer.
- A run with the FLX4 on the demo Pi: its guide uses an HDMI screen, a keyboard and a mouse, and PR #471's run had no
  FLX4 (gap 1).
- Touch, USB browsing and shutdown on the appliance's hardware: they are checked in software only.

Detail: [evidence/pi-startup.md](evidence/pi-startup.md#hw-02-operable-without-laptop).

## HW 03 Deck Interface

> USB-C female port, 2 buttons, 2 USB-A female ports, and a 7-inch 800 x 480 capacitive touchscreen

README line 121. MVP Changes (line 91) drops the buttons: "REVISION - 2 pressbutton functionality originally desired for
emergency debug processes. Since made redundant by case allowing access to the 7002DK’s reset as well as fleet
management operations." Its status is "Complete".

**How it was checked.** The README's BOM and block diagram, the CRANIUM Mix documents and test reports, and two of its
helper test files, run on a Mac. Nothing records a count or a photograph of the finished unit's ports.

| What                                | Value                                                                                                                                                                                                                              | Where, when and how                             | Source                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| USB-C input                         | an official 5.1 V / 3 A USB-C supply into the Pi                                                                                                                                                                                   | README, Hardware BOM and block diagram          | [README](../README.md) lines 70 and 165                                                                                                    |
| USB-A ports                         | the Raspberry Pi 4 Model B's; they power the FLX4, the music drive and (planned) the nRF7002 DK. How many the case exposes is not recorded                                                                                         | README, Hardware BOM and block diagram          | README lines 70 and 162                                                                                                                    |
| Touchscreen                         | Hosyond 7-inch IPS capacitive DSI display, 800 x 480                                                                                                                                                                               | README, Hardware BOM                            | README line 163                                                                                                                            |
| The app at that size                | "The final app reported an 800×480 window"                                                                                                                                                                                         | with no screen attached (headless), 2026-11-09  | [SCALING-TRIAL-VALIDATION.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/SCALING-TRIAL-VALIDATION.md) line 31                           |
| Two-finger touch                    | packaged native OpenGL-window touch checks passed at 800×480 and 1280×800; native suite: 188 passed, 10 optional skipped                                                                                                           | the build machine, injected touches, 2026-11-09 | [PINCH-ZOOM-VALIDATION.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/PINCH-ZOOM-VALIDATION.md) lines 45-48                             |
| Touch on the real screen            | "The physical screen's two-finger reporting and final feel still require an on-Pi trial."                                                                                                                                          |                                                 | PINCH-ZOOM-VALIDATION.md lines 36-37                                                                                                       |
| The FLX4 and a music drive together | both saved boot reports say "USB storage is attached; shared power recovery skipped": the drive present, the FLX4 absent from USB enumeration. The fix `03f081b` was then reported working, with the number of starts not reported | the appliance's SD card, returned 2026-12-01    | [FLX4-BOOT-READINESS.md](../pi/cranium-mix/docs/FLX4-BOOT-READINESS.md) lines 3-12                                                         |
| Helper tests                        | `test_audio_probe.py` 2 of 2 and `test_pi_profile.py` 6 of 6 pass                                                                                                                                                                  | a Mac, 2026-12-01 at about 20:09, software only | [test_audio_probe.txt](evidence/data/deck-audio/test_audio_probe.txt), [test_pi_profile.txt](evidence/data/deck-audio/test_pi_profile.txt) |

**Result: partly met.** The BOM has the parts: a USB-C supply, a Pi 4 with USB-A ports and a 7-inch 800 x 480 capacitive
screen, and the app is built and tested for that screen size. Missing:

- The finished unit's ports, one USB-C and two USB-A: only looking at the unit can show them.
- Touch on the physical screen.
- The case's access to the DK's reset button: stated in the README only.
- The FLX4 working with a music drive on the other port, on record: the saved boot reports found the FLX4 missing at
  boot, and the fix that followed was reported working without a count of starts.

Detail: [evidence/deck-audio.md](evidence/deck-audio.md#hw-03-deck-interface).

## HW 04 Wired Audio Outputs

> Audio shall play through the controller’s built-in sound card (on the FLX4, the RCA master output and the 3.5 mm
> headphone jack), so the MVP adds no audio hardware. Dual XLR outputs should be added in a later revision.

README line 122. MVP Changes (line 92) has the same text, with the status "Complete - see block diagram. Dual XLR not
possible with final board choice".

**How it was checked.** The BOM, read for audio parts; the CRANIUM Mix documents that set up the FLX4's outputs; the
hardware report of PR #471; and the two helper test files of HW 03.

| What                                              | Value                                                                                                           | Where, when and how                 | Source                                                                                 |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| Audio parts added                                 | none: the BOM has the Pi 4, the display, a USB-A to USB-C cable, the USB-C supply, screws, the case and its box | README, Hardware BOM                | [README](../README.md) lines 159-173                                                   |
| Routing to the FLX4                               | "For FLX4 use master 1–2 and headphones 3–4" (MENU → AUDIO OUTPUT SETUP)                                        | the appliance's design              | [PI-TRIAL.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md) lines 158-160 |
| Level on the RCA output                           | "FLX4 RCA channels 1–2 retain their hardware volume without doubling the attenuation"                           | the appliance's design              | PI-TRIAL.md lines 99-102                                                               |
| First-time setup                                  | pick the DDJ-FLX4 as the output in MENU → audio settings                                                        | the demo guide                      | [demo-pi-setup.md](demo-pi-setup.md) line 78                                           |
| What was listened to                              | "The physical report was one or two decks, Pi 3.5 mm output, ..."                                               | the appliance; the date not stated  | [AUDIO-HEADROOM.md](../pi/cranium-mix/docs/AUDIO-HEADROOM.md) lines 17-18              |
| The FLX4 in the recorded hardware run             | "The FLX4 has not been connected to any of this."                                                               | PR #471 gap 1, 2026-11-30 and 12-01 | PR #471                                                                                |
| The RCA check                                     | "Repeat with RCA when available to verify the hardware path is not attenuated twice": still to do               |                                     | [MASTER-LEVEL.md](../pi/cranium-mix/docs/MASTER-LEVEL.md) lines 60-61                  |
| Sound level, noise or delay at the FLX4's outputs | not recorded                                                                                                    |                                     |                                                                                        |

**Result: partly met.** Shown: the MVP adds no audio hardware, and CRANIUM Mix's audio setup sends the master to the
FLX4's channels 1-2 and the headphones to 3-4, leaving the RCA volume to the FLX4, by design. Missing:

- A recorded run on hardware with sound from the FLX4's RCA master output and its headphone jack. The listening on
  record used the Pi's own 3.5 mm jack, and PR #471's run had no FLX4.
- Any level, noise or delay number at those outputs.
- Dual XLR outputs: not built; the README now says they are not possible with the final board.

Detail: [evidence/deck-audio.md](evidence/deck-audio.md#hw-04-wired-audio-outputs).

## SRS 01 Boot and Device Detection

> The system shall boot within 30 seconds of power-on and shall recognize the controller within 5 seconds of connection.
> If the controller is disconnected, the system shall resume operation upon reconnection without requiring a restart.

README line 129. MVP Changes (line 97) has the same text, with the status "Complete - statistically significant testing
pending". It has three checks: (a) boot within 30 s of power-on; (b) the controller recognised within 5 s of connection;
(c) operation resumes after a reconnect, with no restart.

**How it was checked.** (a) For each boot of CRVIHAAN01 around its two updates over Wi-Fi on 2026-12-01, the time from
its first log line to its "Connected to AWS IoT" line, from the live console's records, with each boot's cause from the
board's own boot diary; and the Pi's start time from PR #471. (b) The controller timings in the CRANIUM Mix source and
documents, the host tests of its cold-boot recovery, and the user's hardware reports. (c) The user's reconnect report
and the design.

**(a) The board, CRVIHAAN01**, 2026-12-01 between 18:02 and 18:21, firmware 1.22.4+0 (the test build of PR #469, closed
unmerged) and 1.22.5+0 (1.20.4's code under a newer number; [versions.md](versions.md) line 10). A log line is dated
from when AWS IoT received it, less the time it waited on the board, so the differences below are the board's own, give
or take the two messages' trips to AWS IoT.

| Boots                        | Started by                      | First log line to "Network is up" | First log line to "Connected to AWS IoT" |
| ---------------------------- | ------------------------------- | --------------------------------- | ---------------------------------------- |
| 5 (96, 97, 101, 102 and 104) | power-on reset                  | 7.938 to 8.053 s                  | 11.099 to 11.109 s, median 11.107 s      |
| 2 (95 and 105)               | software restart into an update | 7.968 and 8.006 s                 | 11.111 and 11.150 s                      |

AWS IoT's own connection events came 0.442 to 0.651 s before the board's "Connected" line, so AWS IoT confirms each
connection. Not included: the time from reset to the first log line (MCUboot, TF-M and the start of the application),
which the console does not record. Sources: [board-boot-to-cloud.csv](evidence/data/pi-startup/board-boot-to-cloud.csv)
and [board-boot-to-cloud-summary.json](evidence/data/pi-startup/board-boot-to-cloud-summary.json), from the board's
[log](evidence/data/pi-startup/board-log-excerpt.json) and [events](evidence/data/pi-startup/board-events-excerpt.json).

**(a) The Pi.** The demo Pi: "CRANIUM Mix up 11 s after boot" (PR #471): one restart, not a power-on, and the PR does
not say how it was timed. The appliance: power-on to a usable screen is not recorded ("There is no measured boot-time,
RAM or audio improvement yet", [APPLIANCE-STARTUP.md](../pi/cranium-mix/docs/APPLIANCE-STARTUP.md) lines 29-30).

**(b) The controller.** No hardware record times it. By design, CRANIUM Mix looks for a controller every 1,000 ms; a new
USB layout waits one more tick; a failed open is retried after 1 s, doubling to at most 30 s; and CHECK CONNECTION
answers after 3 s. At a cold boot with the FLX4 missing, the appliance waits 2 s for it (8 checks 0.25 s apart), then
cuts USB power for 3 s and, after up to 3 s for the devices to settle, waits up to 8 s more (32 checks 0.25 s apart).
`test_usb.py` passed 26 of 26 on 2026-12-01 at 20:11:42, in software only. The user reported the cold-boot fixes working
on 2026-11-29 and on 2026-12-01, without the number of starts. Sources:
[controller-timing-source.txt](evidence/data/pi-startup/controller-timing-source.txt),
[pi-helper-tests.txt](evidence/data/pi-startup/pi-helper-tests.txt).

**(c) A reconnect.** One user observation on the appliance: "Reconnecting the controller still restored inputs."
([FLX4-STARTUP.md](../pi/cranium-mix/docs/FLX4-STARTUP.md) lines 51-52, recorded in PR #440, merged 2026-11-30; the date
of the test is not stated). It came during a cold-boot input failure, not a disconnect during play. The planned check,
"Disconnect/reconnect once" (lines 36-42), has no recorded result.

**Result: partly met.** (a) is partly met: every measured part of the start is well under 30 s (the board's on five
power-on boots), but power-on to a usable DJ screen on the README's unit is not recorded, and the Pi's 11 s is one
restart of a Pi 5. (b) is not shown. (c) is partly met: one observation, with how often it was tried and whether play
carried on not recorded. The README's own status, "statistically significant testing pending", still holds.

Detail: [evidence/pi-startup.md](evidence/pi-startup.md#srs-01-boot-and-device-detection).

## SRS 03 MCU/PI Handshake

> The nRF5340 shall exchange a heartbeat with the Pi over UART and report the unit’s power status: USB supply present
> and supply voltage today, and battery level once a battery is fitted.

README line 131. MVP Changes (line 99) names the nRF7002 instead and adds "REVISION - core MCU changed.", with the
status "Complete".

**How it was checked.** The link's design on both sides; the firmware host tests of the board's receiver, the Pi's link
and collector tests and the cloud's shadow and plays tests, run on 2026-12-01; the SPI bench of 2026-11-09, the hardware
run of PR #471 and the unplug test of PR #453; and, on the live console, CRDEMI0001's Pi records, CRVIHAAN01's events
and what Memfault received of the boards' heartbeats.

| What                                     | Value                                                                                                                                                                                                                                                                                                                                                                                                                          | Where, when and how                                                                | Source                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The link                                 | SPI, not UART: the Pi is the controller and the board the target (SPIS3), 512 bytes each way per transfer. The board's STATUS frame names the last DATA frame it accepted, and the Pi sends again, up to 5 times, until it does                                                                                                                                                                                                | both sides' design; the 1.22.7 build                                               | [pi-link.md](pi-link.md) lines 210-239; [config-1.22.7-pi.txt](evidence/data/nrf-cloud/config-1.22.7-pi.txt)                                                    |
| The Pi's heartbeat                       | `{"t":"hb",...}`: uptime, Mixxx running, decks playing, tempo, load, latency, overloads, tracks and minutes played. Every 10 s by default; every 2 s when run by hand, as pi-link.md shows                                                                                                                                                                                                                                     | the Pi's collector                                                                 | [pi/cranium_collect.py](../pi/cranium_collect.py) lines 17-25; [pi/cranium.conf.default](../pi/cranium.conf.default) line 35; [pi-link.md](pi-link.md) line 177 |
| The bench, on hardware                   | all 9 steps passed: 100 messages in 5.5 s, nothing resent. The rate is set by the SSH connection driving the bench, not by the link                                                                                                                                                                                                                                                                                            | an nRF7002 DK on 1.15.0+1 wired to a Pi 5, 2026-11-09                              | pi-link.md lines 302-307                                                                                                                                        |
| The link, live                           | 7 plays crossed from the Pi's Mixxx through the board to the console. 9 Pi OS updates went through the board to the Pi, each succeeded and kept, 698.4 to 1,347.3 s from start to end; the last, Pi OS 1.11.1: 10,240 of 10,240 bytes, confirmed. Two larger ones were canceled: the stream through the board runs at about 1 KB/s, so 1.9.0 (98 MB) was canceled and 1.11.0 went to the Pi over Wi-Fi (PR #471 gaps 6 and 13) | CRDEMI0001 and its Pi 5, 2026-11-30 05:27 to 2026-12-01 06:38; read 20:11 to 20:15 | [CRDEMI0001-pi.json](evidence/data/nrf-cloud/CRDEMI0001-pi.json), [updates.json](evidence/data/nrf-cloud/updates.json)                                          |
| Tests                                    | firmware host tests: `pi_rx` 50,778 checks, `pi_rx_frames` 45 and `app_pi` 15,522, none failed. Pi: link 11 of 11, collector 7 of 7. Cloud: shadow 19 of 19, plays 11 of 11                                                                                                                                                                                                                                                    | a Mac, commit 83ba90ce, 2026-12-01 20:15:22 to 20:16:08                            | [tests-2026-12-01.txt](evidence/data/nrf-cloud/tests-2026-12-01.txt)                                                                                            |
| Power in the heartbeat                   | none: the `hb` message has no power field, in either direction                                                                                                                                                                                                                                                                                                                                                                 | a search of both sides of the link                                                 | [power-status.txt](evidence/data/nrf-cloud/power-status.txt)                                                                                                    |
| USB present and supply voltage           | from firmware 1.15.0 the board puts `power_usb_present` and `supply_mv` in its hourly Memfault heartbeat, and the 1.22.7 Pi build has the code. But Memfault named no metric in the last 168 hours (47 heartbeats from the four boards; `SymbolFileMissing` 59 times, for seven versions), so no value can be read                                                                                                             | live console, from Memfault, 2026-11-24 20:13 to 2026-12-01 20:13                  | [mflt.c](../firmware/app/src/mflt/mflt.c) lines 136-215; [memfault-fleet.json](evidence/data/nrf-cloud/memfault-fleet.json)                                     |
| A loss of supply, as the console sees it | CRVIHAAN01 (1.20.4+0), unplugged by hand: shown offline 8 to 14 s after it lost power; plugged in again, online at 19:06:05; its next boot reported "Last boot ended by a loss of power"                                                                                                                                                                                                                                       | 2026-11-30 19:05 US Eastern (2026-12-01 00:05 UTC)                                 | PR #453; [events-unplug-CRVIHAAN01.json](evidence/data/nrf-cloud/events-unplug-CRVIHAAN01.json)                                                                 |
| Battery                                  | "There is no battery in the MVP"                                                                                                                                                                                                                                                                                                                                                                                               |                                                                                    | [README](../README.md) line 151                                                                                                                                 |

**Result: partly met.** Shown on hardware: the SPI link from the Pi to the nRF5340, on which the board acknowledges each
message (the bench: 100 messages in 5.5 s, nothing resent), carrying the Pi's messages live (7 plays) and Pi OS
updates to the Pi. The Pi's heartbeat goes over the same link every 10 s by design, but no dated record of heartbeats
arriving on the board was kept: the board prints them on its serial console only ([pi-link.md](pi-link.md) line 251).
Missing:

- UART: the link is SPI. The README's block diagram (line 73) still calls a UART link planned.
- The power status as values. USB supply present is only inferred, from the board's 5 s heartbeat to the console
  stopping (offline 8 to 14 s after an unplug) and from the next boot's report. No supply voltage is recorded anywhere.
- The board wired to the Pi, CRDEMI0001, runs 1.20.3+0, which still waits 90 s before showing a board offline; the
  unplug test was on CRVIHAAN01.
- Battery level: no battery is fitted.

Detail: [evidence/nrf-cloud.md](evidence/nrf-cloud.md#srs-03-mcupi-handshake).

## SRS 04 Library Support

> The system shall support libraries prepared directly from a USB drive, keeping the user’s playlists and saved track
> markers.

README line 132. MVP Changes (line 100) has the same text, with the status "Complete - Adam Mixxx implementation".

**How it was checked.** The CRANIUM Mix validation reports of runs on disposable copies of the user's Rekordbox USB
exports, on the build machine; its native test totals; and PR #471's hardware run.

| What                      | Value                                                                                                                                                            | Where, when and how                                                                                            | Source                                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Saved markers kept        | 71 tracks carried 180 Hot Cues and Hot Loops: all 180 kept                                                                                                       | a disposable copy of the user's updated export, in CRANIUM Mix's packaged app on the build machine, 2026-11-09 | [USB-DRAG-VALIDATION.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/USB-DRAG-VALIDATION.md) lines 23-33           |
| Key and grid kept         | 95 tracks, each with its exported key and grid after decoding                                                                                                    | the same run                                                                                                   | the same                                                                                                             |
| Playlists                 | one tap opened a real exported playlist of 47 tracks                                                                                                             | the same run                                                                                                   | the same                                                                                                             |
| The export left as it was | "Original export database hashes were checked unchanged afterward."                                                                                              | the same run                                                                                                   | the same                                                                                                             |
| Another export            | 9 songs and 1 playlist found, in an 800×480 window                                                                                                               | a copy of a nine-track export, 2026-11-09                                                                      | [SCALING-TRIAL-VALIDATION.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/SCALING-TRIAL-VALIDATION.md) lines 31-34 |
| Native tests              | 250 checks with the Rekordbox USB suite: 233 passed, 17 optional skipped, none failed                                                                            | ARM64 Bookworm build, 2026-11-22                                                                               | [VALIDATION.md](../pi/cranium-mix/docs/VALIDATION.md) lines 224-228                                                  |
| The build for the demo Pi | 25 Rekordbox USB tests failed: they "check real mounts (they can't pass in a chroot)"                                                                            | PR #471's build in a chroot of the demo Pi's OS, 2026-11-30 or 12-01                                           | PR #471 gap 9                                                                                                        |
| On the Pi                 | PR #471 gap 10: "Tracks loaded by file path miss tags ... Loading through the library or USB SOURCE reads them." No run with a music drive on the Pi is recorded |                                                                                                                | PR #471                                                                                                              |

**Result: partly met.** On a copy of a real export, a library prepared on a USB drive kept every saved cue (180 of 180),
and one tap opened a real exported playlist of 47 tracks, but on the build machine. Missing: a recorded run on the Pi
with a physical drive; in the build for the demo Pi, the 25 Rekordbox USB tests that need real mounts failed, as they
must in a chroot. One incident is on record: an export "became unreadable after power was removed"; the app had been
writing its history into it, which the notes call "consistent with interrupted filesystem writes", without ruling out a
fault in the drive. Since then music drives are mounted read-only and the history is kept off them (SRS 05).

Detail: [evidence/pi-storage.md](evidence/pi-storage.md#srs-04-library-support), with
[library-counts.txt](evidence/data/pi-storage/library-counts.txt) and
[historical-counts.json](evidence/data/pi-storage/historical-counts.json).

## SRS 05 Data Integrity

> The MCU shall trigger a graceful shutdown, with no filesystem corruption, when the user powers off or the supply runs
> low (battery below 5% once a battery is fitted).

README line 133. MVP Changes (line 101) has the same text, with the status "Complete".

**How it was checked.** The storage helpers' host tests, run on 2026-12-01; a search of both sides of the Pi link for
any shutdown or supply sensing; and the results recorded in PR #454 and the CRANIUM Mix validation notes.

| What                      | Value                                                                                                                                                                                                                                                                                                                        | Where, when and how                                             | Source                                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage helper tests      | 42 of 42 pass, in 5.512 s                                                                                                                                                                                                                                                                                                    | a Mac, 2026-12-01 20:40:07, synthetic sysfs and mocked commands | [test_storage-run.txt](evidence/data/pi-storage/test_storage-run.txt)                                                                                           |
| Write protection          | disposable FAT16, FAT32 and exFAT images refuse filesystem and raw-block writes once protected; their whole-image hashes stay unchanged                                                                                                                                                                                      | Linux test images, in software                                  | [VALIDATION.md](../pi/cranium-mix/docs/VALIDATION.md) lines 57-59; PR #454                                                                                      |
| Read-only mounts          | music volumes are mounted `ro,nosuid,nodev,noexec`                                                                                                                                                                                                                                                                           | the appliance's design                                          | [USB-SAFETY-AND-AUDIO-LOAD.md](../pi/cranium-mix/docs/USB-SAFETY-AND-AUDIO-LOAD.md) line 40                                                                     |
| Shutdown by the user      | SHUT DOWN on the performance screen: the first tap shows CONFIRM, a second within five seconds starts the safe shutdown, which unmounts every USB partition and checks it before power-off. One exception: a drive still busy after five seconds, but verified read-only, can be confirmed past, and the OS then unmounts it | the design and its software checks                              | [PERFORMANCE-SHUTDOWN.md](../pi/cranium-mix/docs/PERFORMANCE-SHUTDOWN.md) lines 7-21; [storage-test-names.txt](evidence/data/pi-storage/storage-test-names.txt) |
| Shutdown from the MCU     | none: no shutdown or supply sensing in the board's Pi link code or in the Pi's link and collector                                                                                                                                                                                                                            | a search at commit 83ba90ce                                     | [mcu-shutdown-grep.txt](evidence/data/pi-storage/mcu-shutdown-grep.txt)                                                                                         |
| A power cut while running | not recorded                                                                                                                                                                                                                                                                                                                 |                                                                 |                                                                                                                                                                 |
| Battery                   | none fitted                                                                                                                                                                                                                                                                                                                  |                                                                 | [README](../README.md) line 151                                                                                                                                 |

**Result: partly met.** The Pi guards its music drives against corruption: they are mounted read-only, and the user's
shutdown unmounts and checks each drive first (a busy drive that is verified read-only can be confirmed past). Both are
checked in software only. Missing:

- A shutdown triggered by the MCU: none is built, and the board sends the Pi no such message.
- Sensing of a low supply on the Pi; no battery is fitted.
- A recorded test of cutting the power while the unit runs.
- Protection of the Pi's own system card: the shutdown does not "protect the writable system card from pulling power"
  ([PI-TRIAL.md](../pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md) lines 141-142).

Detail: [evidence/pi-storage.md](evidence/pi-storage.md#srs-05-data-integrity).

## What would complete the evidence

| Requirement | A check that would show what is missing                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HW 01       | On the appliance, read the Pi's model and RAM, and record CRANIUM Mix running on it with the time                                                                      |
| HW 02       | Play, mix, browse, set up audio and shut down with only the touchscreen and the FLX4 attached, on video                                                                |
| HW 03       | Photograph and count the unit's ports; try two-finger touch on the physical screen                                                                                     |
| HW 04       | Play a deck through the FLX4 and record sound from its RCA output and its headphone jack, with the date and setup                                                      |
| SRS 01      | Time power-on to the first usable screen on repeated cold starts; plug the FLX4 in repeatedly and time until it is recognised; unplug and replug it while a deck plays |
| SRS 03      | Log the Pi's `hb` lines arriving on the board, with the time; read the hourly heartbeat's `power_usb_present` and `supply_mv` once Memfault names the metrics          |
| SRS 04      | On the Pi, open a library from a physical music drive and check its playlists and cues                                                                                 |
| SRS 05      | First the board needs a way to tell the Pi to shut down (none is built); then cut the power while a deck plays and check the drive                                     |
