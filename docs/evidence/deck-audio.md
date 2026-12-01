# Evidence: HW 03 Deck Interface and HW 04 Wired Audio Outputs

README.md as at commit 83ba90ce of this repository (unchanged on main at 257d4a06; line numbers refer to it). Line
numbers of files under `docs/` are as on main at 257d4a06; the data files give theirs at 83ba90ce. Test runs below were
made on 2026-12-01 at 20:09 UTC on a Mac, Python 3.12.4, from `pi/cranium-mix/cranium-nauticmixxx`. No board was
connected, and no board, serial port or build was touched.

Everything here is quoted or copied from a file, a pull request or a command output. Where nothing was recorded, the
text says "not recorded".

---

## HW 03 Deck Interface

### README text (verbatim)

3.2.7 Hardware Requirements Specification, line 121:

> USB-C female port, 2 buttons, 2 USB-A female ports, and a 7-inch 800 x 480 capacitive touchscreen

MVP Changes, line 91, the definition as it stands there, with its revision:

> USB-C female port, 2 USB-A female ports, and a 7-inch 800 x 480 capacitive touchscreenREVISION - 2 pressbutton
> functionality originally desired for emergency debug processes. Since made redundant by case allowing access to the
> 7002DK’s reset as well as fleet management operations.

and its status, "Complete". So the MVP drops the two buttons: the case gives access to the DK's reset button.

Parts that implement it (README Hardware BOM, quoted): "Raspberry Pi 4 Model B, 2 GB RAM"; "Hosyond 7-inch IPS
capacitive DSI display, 800 x 480"; "USB-C power supply ... Official US wall supply, 5.1 V / 3 A, 1.5 m cord". Block
table (line 70): "5.1 V / 3 A USB-C wall supply into the Raspberry Pi 4 ... its USB ports power the FLX4, the music
drive and (planned) the nRF7002 DK."

### How it was verified

By reading the README, the bill of materials and the Pi documents in the repository, by reading the recorded test
reports, and by running the two Pi helper test files listed under Data. No document records a count or photograph of the
finished unit's external ports; that needs someone to look at the unit.

### Data

| #   | Item                                                | Value                                                                                                                                                                                                                     | Where                                                              | When                                                                                             | How measured                                                          | Source                                                                                  |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | USB-C power input                                   | Official 5.1 V / 3 A USB-C supply listed, quantity 1                                                                                                                                                                      | BOM                                                                | README at 83ba90ce                                                                               | Read                                                                  | README.md, BOM row "USB-C power supply"; power row of block table, line 70              |
| 2   | Two USB-A ports in use                              | Block table says the Pi's USB ports power the FLX4, the music drive and (planned) the nRF7002 DK. The Pi 4 Model B in the BOM is the board that provides the USB-A ports. Count of ports on the case: not recorded        | BOM, block table                                                   | README at 83ba90ce                                                                               | Read                                                                  | README.md lines 70-72 and BOM                                                           |
| 3   | FLX4 and music drive on the Pi's USB ports together | Two saved boot reports on the returned SD card say "USB storage is attached; shared power recovery skipped"; the music drive was present and the FLX4 was absent from USB enumeration                                     | Pi deployment, SD card readback                                    | Returned SD of 2026-12-01 (hour not stated); install of commit 419e082                           | Boot reports read back from the card                                  | pi/cranium-mix/docs/FLX4-BOOT-READINESS.md lines 1-8                                    |
| 4   | Display size and type                               | 7-inch IPS capacitive DSI display, 800 x 480, quantity 1                                                                                                                                                                  | BOM                                                                | README at 83ba90ce                                                                               | Read                                                                  | README.md BOM row "Touchscreen"                                                         |
| 5   | Deployed setup                                      | "Pi 4, ARM64 Debian 12 Bookworm, 800 x 480 DSI display, ..."                                                                                                                                                              | Pi deployment scope                                                | Not dated in the file                                                                            | Read                                                                  | pi/cranium-mix/docs/PI-DEPLOYMENT.md lines 3-4                                          |
| 6   | App window size                                     | "The final app reported an 800×480 window"                                                                                                                                                                                | Headless Sway/Mesa display in the builder, not the physical screen | 2026-11-09                                                                                       | App's own report in a scripted run                                    | pi/cranium-mix/cranium-nauticmixxx/cranium/SCALING-TRIAL-VALIDATION.md lines 19 and 31  |
| 7   | Same file's own limit                               | "Physical Pi installation, touchscreen usability, FLX4 MIDI/audio, latency" are listed as not covered                                                                                                                     | as above                                                           | 2026-11-09                                                                                       | Read                                                                  | SCALING-TRIAL-VALIDATION.md lines 54-56                                                 |
| 8   | Two-finger touch                                    | Packaged native OpenGL-window touch checks passed at 800x480 and 1280x800 (spread 5 to 4 once, inward 4 to 5 once, cross-deck pinch 5 to 4 once, while playing). Native regression suite: 188 passed, 10 optional skipped | Builder, injected touch events                                     | 2026-11-09                                                                                       | Test run in the builder                                               | PINCH-ZOOM-VALIDATION.md lines 1-53                                                     |
| 9   | Physical-screen touch                               | "The physical screen's two-finger reporting and final feel still require an on-Pi trial"; "No real touchscreen or audio hardware was used during automated validation"                                                    | Same                                                               | 2026-11-09                                                                                       | Read                                                                  | PINCH-ZOOM-VALIDATION.md lines 36-37, 53-54; SMOOTH-PINCH-VALIDATION.md lines 29 and 55 |
| 10  | Buttons as first designed                           | G5a to G5e: a person held Button 2 on the nRF7002 DK; 5 of 5 passed (G5a 15 s, G5b 71 s, G5c 121 s, G5d 139 s, G5e 115 s)                                                                                                 | nRF7002 DK on the bench, USB cable                                 | 2026-11-01, 08:34 to 08:41 (local time, zone not stated in the file), commit 53b0049, clean tree | Person held the button; results logged                                | [docs/test-results.md](../test-results.md) lines 265-276, 294-296                       |
| 11  | Button 1 on the DK                                  | Held for 5 s: "[BT] open for 180 s" (17:42:28); pressed: "[BT] restarting into the bootloader" and MCUboot found a test swap (17:45:09)                                                                                   | nRF7002 DK, update of 1.11.3 to 1.11.4                             | 2026-11-03 (zone not stated)                                                                     | Board log                                                             | [docs/test-results.md](../test-results.md) lines 148 and 154                            |
| 12  | Buttons revised away                                | The README drops the two buttons from the unit. Rows 10 and 11 are the DK's own buttons, not buttons on the case; no test of a button on the case                                                                         | README                                                             | 83ba90ce                                                                                         | Read                                                                  | README.md lines 91, 121                                                                 |
| 13  | Pi helper tests, audio probe                        | Ran 2 tests, OK (0.000 s): `test_aliases_and_other_apis_keep_their_port_index`, `test_alsa_hardware_identity_does_not_depend_on_enumeration_order`                                                                        | Mac, no hardware                                                   | 2026-12-01 20:09 UTC                                                                             | `python3 -m unittest discover -s cranium -p 'test_audio_probe.py' -v` | [test_audio_probe.txt](data/deck-audio/test_audio_probe.txt)                            |
| 14  | Pi helper tests, profile                            | Ran 6 tests, OK (0.026 s): master-level, touch, encoder, fx, color-filter and audio-copy profile updates                                                                                                                  | Mac, no hardware                                                   | 2026-12-01 20:09 UTC                                                                             | `python3 -m unittest discover -s cranium -p 'test_pi_profile.py' -v`  | [test_pi_profile.txt](data/deck-audio/test_pi_profile.txt)                              |

Rows 13 and 14 test software only. They support the touch-unlock and audio-profile helpers, and say nothing about ports
or the screen.

### Result

**Partly met.** Shown by records: the bill of materials names a USB-C 5.1 V / 3 A supply, the Pi 4 Model B (the source
of the USB-A ports), and a 7-inch 800 x 480 capacitive DSI display; the Pi runs on that display setup; the app opens an
800x480 window in a headless run, with no screen attached; two-finger touch is built and passes injected-event tests.
The revised button story (no buttons on the unit, case access to the DK's reset) is recorded in the README only.

Not shown by data:

- That the finished unit has exactly one USB-C female and two USB-A female ports, and where they are. Only looking at
  the unit can confirm it.
- That the touchscreen's touch input and two-finger feel were tried on the physical screen (the repository says this is
  still untested).
- That the case gives access to the DK's reset button (README statement only).
- That two USB-A ports are in use at once with the FLX4 working. The saved boot reports of the FLX4 and music drive
  together (row 3) found the FLX4 absent from USB enumeration at boot; the fix that followed (`03f081b`) was reported
  working on December 1, without the number of cold starts (FLX4-BOOT-READINESS.md lines 9-12).

### Raw data

- [readme-excerpt.txt](data/deck-audio/readme-excerpt.txt)
- [hw03-sources.txt](data/deck-audio/hw03-sources.txt)
- [test_audio_probe.txt](data/deck-audio/test_audio_probe.txt)
- [test_pi_profile.txt](data/deck-audio/test_pi_profile.txt)

---

## HW 04 Wired Audio Outputs

### README text (verbatim)

3.2.7 Hardware Requirements Specification, line 122 (MVP Changes, line 92, has the same definition):

> Audio shall play through the controller’s built-in sound card (on the FLX4, the RCA master output and the 3.5 mm
> headphone jack), so the MVP adds no audio hardware. Dual XLR outputs should be added in a later revision.

Its status in MVP Changes, line 92:

> Complete - see block diagram. Dual XLR not possible with final board choice

The block diagram's Peripherals row (line 72) says audio leaves through the FLX4’s RCA master output and headphone jack.

### How it was verified

By reading the BOM for audio hardware, reading the Pi documents that set up FLX4 routing, reading the hardware report of
pull request 471, and running the two helper test files (same runs as rows 13 and 14 above). No document records
listening to, or measuring, the FLX4's RCA or headphone output on hardware.

### Data

| #   | Item                             | Value                                                                                                       | Where                                           | When                     | How measured                       | Source                                                                                                                   |
| --- | -------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | No added audio hardware          | BOM lists Raspberry Pi 4, display, USB-A to USB-C cable, USB-C supply, screws, casework, box. No audio part | README BOM                                      | README at 83ba90ce       | Read, every row                    | README.md BOM                                                                                                            |
| 2   | FLX4 routing documented          | "For FLX4 use master 1–2 and headphones 3–4" (Audio Output Setup)                                           | Pi trial guide                                  | Not dated in the file    | Read                               | pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md lines 158-160                                                     |
| 3   | First-time setup                 | Pick the DDJ-FLX4 as the output in the app's audio settings                                                 | Demo guide                                      | Not dated in the file    | Read                               | [docs/demo-pi-setup.md](../demo-pi-setup.md) lines 18, 78, 110                                                           |
| 4   | Hardware master volume on RCA    | "FLX4 RCA channels 1–2 retain their hardware volume without doubling the attenuation"                       | Design statement                                | Not dated in the file    | Read; software, not a hardware run | PI-TRIAL.md lines 99-102; pi/cranium-mix/docs/MASTER-LEVEL.md line 22                                                    |
| 5   | FLX4 output groups               | "FLX4 main and cue" are configured as separate output groups                                                | Mixing code notes                               | Not dated in the file    | Read                               | pi/cranium-mix/docs/AUDIO-HEADROOM.md lines 36-38                                                                        |
| 6   | What the recorded listening used | "The physical report was one or two decks, Pi 3.5 mm output ..."                                            | Pi's own 3.5 mm jack, physical listening report | Not dated in the file    | A person's report                  | AUDIO-HEADROOM.md lines 3-6 and 17-21                                                                                    |
| 7   | RCA hardware path check          | MASTER-LEVEL.md says to "Repeat with RCA when available to verify the hardware path": a to-do, not a result | Pi                                              | Not dated in the file    | Read                               | MASTER-LEVEL.md lines 56-61                                                                                              |
| 8   | FLX4 on the hardware run         | "The FLX4 has not been connected to any of this" (gap 1, pull request 471 body)                             | A demo board with its Pi 5                      | 2026-11-30 to 2026-12-01 | Read from the pull request         | [PR #471](https://github.com/ese5180/f26-t07-the-cranium/pull/471)                                                       |
| 9   | Dual XLR                         | No XLR output in the BOM or any record; the README says not possible with the final board choice            | README                                          | 83ba90ce                 | Read                               | README.md line 92, 122                                                                                                   |
| 10  | Helper tests                     | 2 audio-probe tests OK and 6 profile tests OK (see HW 03 rows 13 and 14); software only                     | Mac                                             | 2026-12-01 20:09 UTC     | `python3 -m unittest`              | [test_audio_probe.txt](data/deck-audio/test_audio_probe.txt), [test_pi_profile.txt](data/deck-audio/test_pi_profile.txt) |
| 11  | Audio level numbers              | Any dB, level or sample-rate measurement at the FLX4 RCA or headphone output: not recorded                  |                                                 |                          |                                    |                                                                                                                          |

### Result

**Partly met.** Shown: the BOM adds no audio hardware, and the FLX4 routing (master on channels 1-2, headphones on 3-4,
RCA volume left to the hardware) is documented and covered by software checks. The README's own "Dual XLR not possible"
is consistent with the BOM.

Not shown by data:

- A recorded hardware run that played audio out of the FLX4's RCA master output and its headphone jack. The only
  recorded physical listening used the Pi's 3.5 mm output, and pull request 471 says the FLX4 was not connected in its
  hardware run.
- Any level, noise or latency number at the FLX4 outputs.
- Dual XLR outputs (not built; the README says it is not possible).

To close it: connect the FLX4 to a Pi, play a deck, and record that sound came from the RCA outputs and from the
headphone jack, with the date and the setup used.

### Raw data

- [readme-excerpt.txt](data/deck-audio/readme-excerpt.txt)
- [hw04-sources.txt](data/deck-audio/hw04-sources.txt)
- [test_audio_probe.txt](data/deck-audio/test_audio_probe.txt)
- [test_pi_profile.txt](data/deck-audio/test_pi_profile.txt)
