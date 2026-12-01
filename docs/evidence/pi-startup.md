# HW 02 and SRS 01: the unit on its own, and its startup

Evidence for two requirements of the root [README](../../README.md): HW 02 (section 3.2.7) and SRS 01 (section 3.2.8).
Gathered on 2026-12-01 at commit `83ba90ce` (the commit PR #475 added to main). Times are UTC unless a line says
otherwise. Line numbers are as on main at `257d4a06`; the files under `docs/` that they cite were edited between the two
commits, the others were not.

Three pieces of hardware appear below:

| Name here     | What it is                                                                                                                                                                                                                                                  | Where its records come from                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| The appliance | The unit the CRANIUM Mix docs call "the existing CRANIUM setup: Pi 4, ARM64 Debian 12 Bookworm, 800 x 480 DSI display" ([PI-DEPLOYMENT.md](../../pi/cranium-mix/docs/PI-DEPLOYMENT.md) lines 3-4), with the DDJ-FLX4, running CRANIUM Mix in appliance mode | The `pi/cranium-mix` docs and the user's reports recorded in them  |
| The demo Pi   | CRDEMI0001's Raspberry Pi 5, running CRANIUM Mix on the team's Pi OS; its setup guide uses an HDMI screen, a keyboard and a mouse                                                                                                                           | [PR #471](https://github.com/ese5180/f26-t07-the-cranium/pull/471) |
| CRVIHAAN01    | An nRF7002 DK, on firmware 1.22.4 (the test build of PR #469, closed unmerged) and then 1.22.5 (1.20.4's code under a newer number; [versions.md](../versions.md) line 10)                                                                                  | The live console's records of the board, read on 2026-12-01        |

## Summary

| Requirement                                               | Result     | Strongest number                                                                                                                                                             |
| --------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HW 02 Operable without laptop                             | Partly met | The demo Pi restarted straight into CRANIUM Mix, "up 11 s after boot" (#471). The board's Wi-Fi still needs its serial console, and a card or an app update needs a computer |
| SRS 01 (a) boot within 30 s of power-on                   | Partly met | 5 power-on boots of CRVIHAAN01: 11.099 to 11.109 s from its first log line to AWS IoT (median 11.107 s). No power-on to usable time on the Pi                                |
| SRS 01 (b) controller recognised within 5 s of connection | Not shown  | Not timed on hardware. By design: a 1 s discovery tick, and a 3 s answer from CHECK CONNECTION                                                                               |
| SRS 01 (c) resumes after a reconnect, with no restart     | Partly met | One user observation: "Reconnecting the controller still restored inputs."                                                                                                   |

## HW 02 Operable without laptop

### README

Section 3.2.7, [README.md](../../README.md) line 120:

> All playback functions, mixing, library browsing, and setup shall be fully operable using only the controller and
> built in screen. No external computer is required at any point.

MVP Changes, line 90: the same text, with no revision. Status: "Complete - Adam’s Demo".

### How it was verified

1. What the appliance offers on its touchscreen and on the FLX4 was read from the CRANIUM Mix docs.
2. The host tests of the appliance's startup helpers were run on 2026-12-01 (software only: no Pi was attached).
3. The hardware records were collected: PR #471's run on the demo Pi, and the user's reports from the appliance that the
   `pi/cranium-mix` docs record.
4. Every routine step of the setup guides that still needs a computer or a keyboard was listed.

No written record of "Adam’s Demo" (its date, its steps or a video) was found in the repository, so it is not used
below.

### Data

| What                              | Value                                                                                                                                                                                                                                                          | Where and when                                                           | How it was measured                                                                                                                              | Source                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start into the DJ app             | "Restart with autostart: CRANIUM Mix up 11 s after boot; link and collector active; metrics live in 10 s"                                                                                                                                                      | The demo Pi (Pi 5), run dated 2026-11-30 / 12-01                         | One run. How the 11 s and the 10 s were timed is not stated                                                                                      | [#471](https://github.com/ese5180/f26-t07-the-cranium/pull/471), "Tested on hardware"                                                                                                                                                                                                                                        |
| Plays from the Pi                 | Two plays reached the console, at 06:22:41Z and 06:38:35Z                                                                                                                                                                                                      | The demo Pi, same run                                                    | The console's Plays. The FLX4 was not connected (#471 gap 1), and what started the plays is not stated                                           | #471, "Tested on hardware"                                                                                                                                                                                                                                                                                                   |
| Startup on the appliance          | "the user reported on December 1 that the fix worked on the physical setup"                                                                                                                                                                                    | The appliance, December 1 (date as written)                              | A user report: "the number of repeated cold starts and the full audio/USB round-trip acceptance sequence were not reported"                      | [FLX4-BOOT-READINESS.md](../../pi/cranium-mix/docs/FLX4-BOOT-READINESS.md) lines 9-12, [#475](https://github.com/ese5180/f26-t07-the-cranium/pull/475)                                                                                                                                                                       |
| Played and mixed on the appliance | "The physical report was one or two decks, Pi 3.5 mm output, centered trim and bass boosted above center"; "a physical report of a severe two-deck slowdown"; "The user reported early red indications on the FLX4 channel LEDs"                               | The appliance. Recorded by 2026-11-30; the dates of use are not stated   | Problem reports from real use, not acceptance tests. Whether a computer was attached is not stated                                               | [AUDIO-HEADROOM.md](../../pi/cranium-mix/docs/AUDIO-HEADROOM.md) lines 17-18, [USB-SAFETY-AND-AUDIO-LOAD.md](../../pi/cranium-mix/docs/USB-SAFETY-AND-AUDIO-LOAD.md) lines 8-9, [DECK-METER.md](../../pi/cranium-mix/docs/DECK-METER.md) lines 3-4, all from [#440](https://github.com/ese5180/f26-t07-the-cranium/pull/440) |
| Startup with no desktop           | "Normal startup shows the CRANIUM background and application without a desktop bar. MENU opens embedded Controller, Audio and System settings." tty1's text login is skipped                                                                                   | The appliance's design                                                   | Read from the docs                                                                                                                               | [PI-TRIAL.md](../../pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md) lines 28-29, [APPLIANCE-STARTUP.md](../../pi/cranium-mix/docs/APPLIANCE-STARTUP.md) lines 11-17                                                                                                                                                  |
| The touchscreen                   | SOURCE, BROWSE, TAG LIST, PLAYLIST, SEARCH (with its own keyboard), MENU and INFO along the top; MENU → CONTROLLER SETUP; MENU → AUDIO OUTPUT SETUP, with Play/Pause for both decks; SOURCE → EJECT USB; SHUT DOWN beneath INFO, and MENU → SYSTEM → SHUT DOWN | The appliance's design                                                   | Read from the docs                                                                                                                               | PI-TRIAL.md lines 7-10, 125-140, 151-162 and 191-194; [PERFORMANCE-SHUTDOWN.md](../../pi/cranium-mix/docs/PERFORMANCE-SHUTDOWN.md) lines 3-11                                                                                                                                                                                |
| The FLX4 in the browser           | "BROWSE press opens/enters, encoder turn selects, SHIFT+BROWSE goes BACK, SHIFT+LOAD1 opens SOURCE, and LOAD1/LOAD2 load the selected track into each deck"                                                                                                    | The appliance's design                                                   | Read from the docs                                                                                                                               | PI-TRIAL.md lines 41-43                                                                                                                                                                                                                                                                                                      |
| Host tests                        | `test_appliance.py` 19 of 19 pass, among them `test_tty1_suppression_requires_independent_graphical_login`; `test_kiosk.py` 6 of 6 pass, among them `test_config_preserves_hardware_but_removes_desktop_startup`                                               | A macOS laptop, 2026-12-01 at 20:11:46Z and 20:11:49Z, commit `83ba90ce` | `python3 -m unittest discover -s cranium -p 'test_appliance.py' -v` (and `test_kiosk.py`) in `pi/cranium-mix/cranium-nauticmixxx`. Software only | [pi-helper-tests.txt](data/pi-startup/pi-helper-tests.txt)                                                                                                                                                                                                                                                                   |

Steps that still need a computer or a keyboard:

| Step                                          | What it needs                                                                                                                                                                                                                                                                 | When            | Source                                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------ |
| Set the board's Wi-Fi network                 | The DK's serial console at 115200 baud, from a terminal on the Pi or on a Mac, typed on a keyboard. "The board remembers one network only, so redo this after it has been used elsewhere."                                                                                    | Each new place  | [demo-pi-setup.md](../demo-pi-setup.md) lines 74-77; #471 gap 5                                        |
| Write the card of a new Pi                    | A helper Pi with internet ("Write the card (25 min, on the helper Pi)"), or Raspberry Pi Imager on any computer                                                                                                                                                               | Once per Pi     | demo-pi-setup.md lines 20-53                                                                           |
| Set up the demo Pi                            | The guide asks for "an HDMI screen (micro-HDMI on both), a USB keyboard and mouse"                                                                                                                                                                                            | Demo set-up     | demo-pi-setup.md lines 11-12 and 72                                                                    |
| Install a CRANIUM Mix update on the appliance | The SD card staged on a Mac with the staging helper, or the installer run from a terminal on the Pi; the update "needs the next authorized SD-card transfer". (The demo Pi's Pi OS takes its updates over the air through the board instead, deployed from the console: #471) | Each app update | PI-DEPLOYMENT.md lines 27-38; [FLX4-STARTUP.md](../../pi/cranium-mix/docs/FLX4-STARTUP.md) lines 45-46 |
| Recover when graphics won't start             | "power down and return the SD to the Mac"                                                                                                                                                                                                                                     | When it fails   | APPLIANCE-STARTUP.md lines 108-113                                                                     |
| Set up a new board                            | A computer or a phone: the setup script on macOS or Linux, or the console's Board setup "in Chrome or Edge on a computer, the Windows or Linux desktop app, the Mac app (from 0.3.0) or the Android app", with the board plugged in by USB                                    | Once per board  | [new-board-setup.md](../new-board-setup.md) lines 12-20 and 57-60                                      |

Two setup steps are on the touchscreen: choosing the FLX4 as the audio output ("First time only: in CRANIUM Mix, open
MENU → audio settings and pick the DDJ-FLX4 as the output", demo-pi-setup.md line 78), and Developer Mode on the
appliance ("MENU → SYSTEM / DEVELOPER → hold DEVELOPER TOOLS for two seconds", APPLIANCE-STARTUP.md line 90).

Checked in software only, or not at all, on hardware:

- Touch, USB and shutdown: "Physical Pi/touch/USB acceptance follows installation" (PERFORMANCE-SHUTDOWN.md line 37),
  and "USB browsing still needs a physical hot-plug test" (APPLIANCE-STARTUP.md line 20).
- The five hardware acceptance checks of APPLIANCE-STARTUP.md (lines 115-127: start-up time, touch and menus, music
  USBs, FLX4 controls and audio, reports) have no recorded result.
- "Track-loading freezes/heat, sustained two-deck audio, final controller effect sound and Color FX UX still need
  hardware validation." ([VALIDATION.md](../../pi/cranium-mix/docs/VALIDATION.md) lines 157-158)

### Result

**Partly met.** A recorded hardware run shows the demo Pi starting by itself into CRANIUM Mix (#471), and the user's
reports describe playing the appliance with one or two decks, the FLX4 attached. Missing:

1. A recorded run in which a set is played, browsed, mixed and set up with only the touchscreen and the FLX4 attached.
2. The board's Wi-Fi is changed at its serial console, with a keyboard (#471 gap 5).
3. Writing a card, and installing an app update on the appliance, need a computer.
4. The demo Pi's guide uses an HDMI screen, a keyboard and a mouse, and #471's run had no FLX4 (gap 1).
5. Touch, USB browsing and shutdown on the appliance are checked in software only.

### Raw data

- [pr471-hardware-excerpt.txt](data/pi-startup/pr471-hardware-excerpt.txt): #471's hardware table and gaps 1 to 5
- [pi-helper-tests.txt](data/pi-startup/pi-helper-tests.txt): the host test runs of 2026-12-01

## SRS 01 Boot and Device Detection

### README

Section 3.2.8, [README.md](../../README.md) line 129:

> The system shall boot within 30 seconds of power-on and shall recognize the controller within 5 seconds of connection.
> If the controller is disconnected, the system shall resume operation upon reconnection without requiring a restart.

MVP Changes, line 97: the same text, with no revision. Status: "Complete - statistically significant testing pending".

It has three checks: (a) boot within 30 s of power-on; (b) the controller recognised within 5 s of connection; (c)
operation resumes after the controller is reconnected, with no restart.

### How it was verified

- (a) For each boot of CRVIHAAN01 during today's two over-the-air updates (to 1.22.4 and 1.22.5), the seconds from its
  first log line to its "Connected to AWS IoT" line, from the live console's records, read-only. Each boot's start cause
  from the board's own boot diary. The Pi's recorded start time from #471, and the board's earlier records from
  [test-results.md](../test-results.md).
- (b) The controller-detection timings, read in the source and the docs; the boot USB-recovery host tests run; the
  user's hardware reports collected.
- (c) The user's reconnect observation, and the design, collected.

### Data: (a) boot within 30 s of power-on

**The board, CRVIHAAN01, 2026-12-01.** Read with two read-only GET requests to the console's API, with an API token (as
the scripts in `scripts/console/` call it): `/events/log?thing=<the
board>&from=2026-12-01T18:02:00Z&to=2026-12-01T18:22:00Z&limit=500` (the board's log lines) and `/events?thing=<the
board>&from=2026-12-01T18:00:00Z&to=2026-12-01T18:22:00Z&limit=500` (its boot diary and AWS IoT's connection events): 63
lines and 42 events, each in one page. A log line is dated "when AWS IoT got the message, less (up - t), the
milliseconds the line waited on the board" ([lines.mjs](../../cloud/api/src/lib/lines.mjs) lines 37 and 219), so a
difference within one boot is the board's own uptime difference, plus any difference in the two messages' trips to AWS
IoT. A boot diary cause with no reset bit set is a power-on ([shadow.mjs](../../cloud/api/src/lib/shadow.mjs) lines
143-146).

| Boot | Started by                         | Firmware | First line   | "Network is up" | "Connected to AWS IoT" | Seconds, first line to connected |
| ---- | ---------------------------------- | -------- | ------------ | --------------- | ---------------------- | -------------------------------- |
| 95   | software restart (into the update) | 1.22.4+0 | 18:02:13.405 | 18:02:21.373    | 18:02:24.516           | 11.111                           |
| 96   | power-on reset                     | 1.22.4+0 | 18:03:19.682 | 18:03:27.735    | 18:03:30.781           | 11.099                           |
| 97   | power-on reset                     | 1.22.4+0 | 18:06:23.456 | 18:06:31.401    | 18:06:34.560           | 11.104                           |
| 101  | power-on reset                     | 1.22.4+0 | 18:08:25.340 | 18:08:33.278    | 18:08:36.449           | 11.109                           |
| 102  | power-on reset                     | 1.22.4+0 | 18:14:19.698 | 18:14:27.642    | 18:14:30.805           | 11.107                           |
| 104  | power-on reset                     | 1.22.4+0 | 18:15:41.257 | 18:15:49.222    | 18:15:52.366           | 11.109                           |
| 105  | software restart (into the update) | 1.22.5+0 | 18:20:58.427 | 18:21:06.433    | 18:21:09.577           | 11.150                           |

- All 7 boots: 11.099 to 11.150 s from the first line to AWS IoT, median 11.109 s. The 5 power-on boots: 11.099 to
  11.109 s, median 11.107 s. From the first line to "Network is up": 7.938 to 8.053 s, median 7.965 s.
- AWS IoT's own connection events came 0.442 to 0.651 s (median 0.595 s) before the board's "Connected to AWS IoT" line,
  so AWS IoT confirms each connection.
- Left out: boots 98 and 99 reached AWS IoT (its connection events at 18:07:08.714 and 18:08:05.032), but the log holds
  only the first line of boot 98 and nothing of boot 99. Boots 100 and 103 lost power after starting the update manager,
  before reaching the cloud (the boot diary at boots 101 and 104).
- Why the power was lost before boots 96 to 104 is not in these records.
- **Not included:** the time from reset to the first line, which is MCUboot's check, TF-M and the start of the
  application. It is not in the console's records.

Two earlier records cover a whole restart by software, at one-second resolution, as test-results.md writes them:

| Date                         | Firmware                             | Record                                                                                                                                                 | Source                        |
| ---------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| 2026-11-04 (UTC)             | 1.12.0 (installed at 17:59 that day) | "restarted itself (18:45:01, reason `no_cloud`, the first time), joined Wi-Fi on channel 64 instead of 132 at 18:45:06, and was connected at 18:45:09" | test-results.md lines 128-132 |
| 2026-11-01 (zone not stated) | 1.7.0                                | `[STUCK] restarting reason=wifi_silent count=1` at 12:30:30, booted at 12:30:35                                                                        | test-results.md lines 371-377 |

**The Pi.**

| What                                       | Value                            | Where and when                                   | How it was measured                                                                                                                                                                                                                                                                                                          | Source                                              |
| ------------------------------------------ | -------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Restart with autostart                     | "CRANIUM Mix up 11 s after boot" | The demo Pi (Pi 5), run dated 2026-11-30 / 12-01 | One run, after a restart, not a power-on. The PR does not say how the 11 s was timed, or which moment it counts from (power, kernel or login)                                                                                                                                                                                | #471                                                |
| Power-on to usable on the appliance (Pi 4) | not recorded                     | The appliance                                    | "There is no measured boot-time, RAM or audio improvement yet." The acceptance check "Time power-on → first usable performance screen on two normal boots" has no recorded result. The Pi's own startup report, which holds systemd's boot timing, stays on the Pi ("Keep device reports private") and is not available here | APPLIANCE-STARTUP.md lines 29-30, 55-71 and 117-118 |

**Result (a): partly met.** Each measured part is well under 30 s: the Pi 5's 11 s, and the board's 11.099 to 11.109 s
from its first log line to AWS IoT on 5 power-on boots. Not shown: power-on to a usable DJ screen on the README's unit
(Pi 4, touchscreen, FLX4); the board's time from reset to its first line; the Pi's time before "boot". The Pi figure is
one run, on a Pi 5.

### Data: (b) the controller recognised within 5 s of connection

| What                                                                                            | Value                                                                                                                                                                                                                    | Source                                                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time from plugging in the FLX4 to its recognition, on hardware                                  | not recorded                                                                                                                                                                                                             |                                                                                                                                                   |
| Discovery tick                                                                                  | 1000 ms ("the next one-second discovery tick then opens the controller")                                                                                                                                                 | `controllermanager.cpp` line 163; FLX4-STARTUP.md lines 12-13                                                                                     |
| A new USB or MIDI layout                                                                        | waits one more tick before it is scanned                                                                                                                                                                                 | `portmidienumerator.cpp` line 180                                                                                                                 |
| A found FLX4 that fails to open                                                                 | retried after 1 s, doubling, at most 30 s                                                                                                                                                                                | `controllermanager.cpp` lines 315-316; FLX4-STARTUP.md line 15                                                                                    |
| A scan that finds nothing                                                                       | retried after 1 s, doubling, at most 30 s                                                                                                                                                                                | `portmidienumerator.cpp` line 196; [FLX4-BOOT-USB.md](../../pi/cranium-mix/docs/FLX4-BOOT-USB.md) lines 49-50                                     |
| CHECK CONNECTION                                                                                | answers after 3000 ms ("Controller checking finishes after 3 seconds with a connected, disabled, or not-detected result.")                                                                                               | `wcraniumsettings.h` line 88; [REFINEMENTS-VALIDATION.md](../../pi/cranium-mix/cranium-nauticmixxx/cranium/REFINEMENTS-VALIDATION.md) lines 12-13 |
| Cold-boot recovery (the appliance's Pi 4; at boot, before login, only when the FLX4 is missing) | 8 checks 0.25 s apart; USB power off for 3 s; `udevadm settle` for at most 3 s; then up to 32 checks 0.25 s apart. "Power-off lasts three seconds instead of one, followed by up to eight seconds for FLX4 enumeration." | [usb.py](../../pi/cranium-mix/cranium-nauticmixxx/cranium/pi/usb.py) lines 181-182, 209, 217 and 218-222; FLX4-BOOT-READINESS.md lines 29-30      |
| Host tests of that recovery                                                                     | `test_usb.py` 26 of 26 pass (a macOS laptop, 2026-12-01T20:11:42Z, commit `83ba90ce`; synthetic filesystems and mocked commands)                                                                                         | [pi-helper-tests.txt](data/pi-startup/pi-helper-tests.txt)                                                                                        |

The C++ files are under `pi/cranium-mix/cranium-nauticmixxx-engine/src/` (`controllers/`, `controllers/midi/` and
`widget/`). These are design values, not measurements.

Hardware records:

| When                                                               | What happened                                                                                                                                                                                      | Source                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| A failed cold start, before the cold-boot update (date not stated) | "The returned SD diagnostics show no FLX4 in USB sysfs, ALSA or raw MIDI during the failed startup. The previous kernel journal first enumerates the FLX4 after the user's later cable reconnect." | FLX4-BOOT-USB.md lines 7-9, from #440   |
| November 29, 2026                                                  | "The user reported the cold-boot update worked on November 29, 2026. This is a user hardware report, not a direct automated hardware measurement."                                                 | FLX4-BOOT-USB.md lines 84-85            |
| December 1, on the card returned before fix `03f081b`              | "Both saved boot reports say `USB storage is attached; shared power recovery skipped`. The music drive is present, but the FLX4 is absent from USB enumeration."                                   | FLX4-BOOT-READINESS.md lines 3-5        |
| December 1, after fix `03f081b`                                    | The fix "worked on the physical setup"; the number of repeated cold starts was not reported                                                                                                        | FLX4-BOOT-READINESS.md lines 9-12, #475 |
| The demo Pi run (#471)                                             | "The FLX4 has not been connected to any of this."                                                                                                                                                  | #471 gap 1                              |

**Result (b): not shown.** No hardware record times how long the controller takes to be recognised. By design a
connected controller is looked for every second and CHECK CONNECTION answers in 3 s. At a cold start the FLX4 at first
did not appear on USB at all; the fix was reported working on December 1, with the number of starts not reported.

### Data: (c) operation resumes after a reconnect, with no restart

| What                   | Value                                                                                                                                                                                                                                                    | Where and when                                                                                                                                                                | Source                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| The user's observation | "Reconnecting the controller still restored inputs."                                                                                                                                                                                                     | The appliance, after the first retry update (`f6a0eda`), during a cold-boot input failure. Recorded in #440 (merged 2026-11-30T05:29:23Z); the date of the test is not stated | FLX4-STARTUP.md lines 51-52           |
| The kernel's record    | The FLX4 was enumerated after the user's cable reconnect                                                                                                                                                                                                 | The returned SD card                                                                                                                                                          | FLX4-BOOT-USB.md lines 8-9            |
| The design             | "Linux discovery checks hardware ALSA sequencer ports as well as raw MIDI nodes, so ports that become available later during boot cause a refresh." "Hot-plug discovery refreshes only MIDI, explaining why a reconnect follows a different setup path." | Design                                                                                                                                                                        | FLX4-STARTUP.md lines 17-19 and 55-56 |
| The planned check      | "Disconnect/reconnect once, then use MENU's controller disable/enable controls." No result is recorded                                                                                                                                                   |                                                                                                                                                                               | FLX4-STARTUP.md lines 36-42           |
| The demo guide's fix   | Its table of problems gives "Unplug and replug it" for "FLX4 does nothing"                                                                                                                                                                               |                                                                                                                                                                               | demo-pi-setup.md line 111             |

**Result (c): partly met.** One user observation on the appliance shows the inputs coming back after a reconnect, with
no restart mentioned. It was a cold-boot failure, not a disconnect during play; how many times it was done, and whether
playback carried on, are not recorded; and the planned disconnect and reconnect check has no recorded result.

### Result

**Partly met:** (a) partly met, (b) not shown, (c) partly met. The README's status, "statistically significant testing
pending", still holds: the board's 5 power-on boots are the only repeated measurement, and they cover the board, not the
DJ app.

### Raw data

- [board-boot-to-cloud.csv](data/pi-startup/board-boot-to-cloud.csv): each boot measured, with its start cause and AWS
  IoT's own connection time
- [board-boot-to-cloud-summary.json](data/pi-startup/board-boot-to-cloud-summary.json): ranges, medians, the boots left
  out and why
- [board-log-excerpt.json](data/pi-startup/board-log-excerpt.json): the board's log lines of that window (Wi-Fi and
  location lines, and the lines that name its AWS IoT thing, left out)
- [board-events-excerpt.json](data/pi-startup/board-events-excerpt.json): the board's events of that window (boot diary,
  connections, updates)
- [controller-timing-source.txt](data/pi-startup/controller-timing-source.txt): the source lines behind (b)
- [pi-helper-tests.txt](data/pi-startup/pi-helper-tests.txt): the host test runs of 2026-12-01
- [pr471-hardware-excerpt.txt](data/pi-startup/pr471-hardware-excerpt.txt): #471's hardware table and gaps 1 to 5

## Not shown, and what would show it

| Not shown                                                 | A check that would show it                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Power-on to a usable DJ screen on the appliance           | Time it from the power switch on repeated cold starts, with the FLX4 and a music USB connected                |
| The controller recognised within 5 s                      | Plug the FLX4 in repeatedly and time until Controller Setup reports input                                     |
| Resuming after a disconnect during play                   | Unplug and replug the FLX4 while a deck plays, repeatedly, and note whether the decks respond with no restart |
| A whole set with no computer                              | Load, play, mix, browse, set up audio and shut down with only the touchscreen and the FLX4 attached, on video |
| The board's time from reset to its first line             | Time a power-on to the first serial console line of the board                                                 |
| Changing the board's Wi-Fi without a computer or keyboard | No such way is documented: the demo guide sets it at the board's serial console                               |
