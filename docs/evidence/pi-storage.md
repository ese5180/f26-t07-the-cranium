# Evidence: SRS 04 Library Support and SRS 05 Data Integrity

Collected 2026-12-01 from repository commit 83ba90ce. Raw excerpts are in [data/pi-storage/](data/pi-storage/). Numbers
are copied from the cited source or from command output; "not recorded" means nothing exists.

## SRS 04 Library Support

**README text (section 3.2.8, line 132; the same in MVP Changes, line 100):**

> The system shall support libraries prepared directly from a USB drive, keeping the user’s playlists and saved track
> markers.

**MVP Changes status:** "Complete - Adam Mixxx implementation".

### How it was verified

Software runs of the Mixxx-based player on a disposable copy of the user's Rekordbox USB export (not the live music
drive), on the build machine. Not a recorded run on the Pi with a physical USB drive.

### Data

| Measure                                                 | Value                                                             | Where / when / how                                                   | Source                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Tracks keeping exported key and grid after audio decode | 95                                                                | copy of the user's updated export, 2026-11-09, packaged-app run      | [USB-DRAG-VALIDATION.md](../../pi/cranium-mix/cranium-nauticmixxx/cranium/USB-DRAG-VALIDATION.md) lines 23-33           |
| Tracks carrying saved Hot Cues/Hot Loops                | 71                                                                | same run                                                             | same                                                                                                                    |
| Hot Cues/Hot Loops retained after projection            | 180 of 180                                                        | same run                                                             | same                                                                                                                    |
| Playlist opened by one tap                              | 1 real exported playlist, 47 tracks                               | same run                                                             | same                                                                                                                    |
| Songs and playlists detected                            | 9 songs, 1 playlist                                               | copy of a nine-track export, 800x480 window, 2026-11-09              | [SCALING-TRIAL-VALIDATION.md](../../pi/cranium-mix/cranium-nauticmixxx/cranium/SCALING-TRIAL-VALIDATION.md) lines 31-34 |
| Original export database hashes                         | unchanged afterward                                               | same copy-based run                                                  | USB-DRAG-VALIDATION.md                                                                                                  |
| Native tests (historical run)                           | 211 passed of 221, 10 optional skipped, 0 failures                | ARM64 Bookworm builder, feature date 2026-11-16, not re-run          | [validation.json](../../pi/cranium-mix/docs/validation.json)                                                            |
| Native checks, with the Rekordbox USB suite             | 250 checks, 233 passed, 17 optional skipped, 0 failures           | ARM64 Bookworm build, 2026-11-22                                     | [VALIDATION.md](../../pi/cranium-mix/docs/VALIDATION.md) lines 224-228                                                  |
| Rekordbox USB tests in the build for the demo Pi        | 25 failed: they "check real mounts (they can't pass in a chroot)" | PR #471's build in a chroot of the demo Pi's OS, 2026-11-30 or 12-01 | [PR #471](https://github.com/ese5180/f26-t07-the-cranium/pull/471) gap 9                                                |

Playlists and cue counts above come from the 2026-11-09 copy of the user's export. Physical incident: "an export that
became unreadable after power was removed"; the two files macOS could not read were export.pdb and its backup
([USB-SAFETY-AND-AUDIO-LOAD.md](../../pi/cranium-mix/docs/USB-SAFETY-AND-AUDIO-LOAD.md) lines 8-9 and 26-31). The
earlier browser timer wrote history into export.pdb and its backup; those writes were moved off the USB, and music
volumes are now mounted ro,nosuid,nodev,noexec (same file; the udiskie parser resolves that option set). The file says
this is consistent with interrupted writes but does not establish whether the drive also has a hardware fault.

### Result

**Partly met: met on a copy, not shown on the Pi.** A library prepared on a USB export opens with its saved cue points
intact (180 of 180), and one tap opens a real exported playlist (47 tracks), measured on a disposable copy on the build
machine. Not recorded: a run on the Pi with a physical drive. PR #471 (the CRDEMI0001 hardware run), gap 10, says:
"Tracks loaded by file path miss tags: the first play had no artist, BPM or key. Loading through the library or USB
SOURCE reads them." PR #454 left on-device USB/Mac round-trip acceptance pending. In PR #471's build for the demo Pi, 25
Rekordbox USB tests that check real mounts failed in its chroot (gap 9).

### Raw data

[library-counts.txt](data/pi-storage/library-counts.txt),
[historical-counts.json](data/pi-storage/historical-counts.json)

## SRS 05 Data Integrity

**README text (section 3.2.8, line 133; the same in MVP Changes, line 101):**

> The MCU shall trigger a graceful shutdown, with no filesystem corruption, when the user powers off or the supply runs
> low (battery below 5% once a battery is fitted).

**MVP Changes status:** "Complete". The README also says (line 151): "There is no battery in the MVP".

### How it was verified

1. `python3 -m unittest discover -s cranium -p 'test_storage.py' -v` in pi/cranium-mix/cranium-nauticmixxx on 2026-12-01
   (synthetic sysfs, no device).
2. A search of the nRF Pi link code for any shutdown or supply sensing.
3. Results recorded in PR #454 (merged 2026-11-30T20:32:08Z) and pi/cranium-mix/docs/VALIDATION.md.

### Data

| Measure                                                    | Value                                                                                                                                                                                                                     | Where / when / how                                                                                      | Source                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Storage helper tests                                       | 42 run, all OK, 5.512 s                                                                                                                                                                                                   | a macOS laptop, 2026-12-01T20:40:07Z, command above (an earlier run that day: the same 42, OK, 5.552 s) | [test_storage-run.txt](data/pi-storage/test_storage-run.txt)                            |
| Helper tests, group integration                            | 108 pass                                                                                                                                                                                                                  | 2026-12-01                                                                                              | [VALIDATION.md](../../pi/cranium-mix/docs/VALIDATION.md) line 3                         |
| Filesystems rejecting writes after protection              | FAT16, FAT32, exFAT disposable images; whole-image hashes unchanged                                                                                                                                                       | Linux, virtual block devices, USB-LIFECYCLE update                                                      | [VALIDATION.md](../../pi/cranium-mix/docs/VALIDATION.md) lines 57-59; PR #454           |
| Two-tap SHUT DOWN                                          | first tap CONFIRM, second tap within 5 s starts shutdown that checks every USB partition is unmounted before power-off; a drive still busy after 5 s but verified read-only can be confirmed past, and the OS unmounts it | software checks, builder never powered off                                                              | [PERFORMANCE-SHUTDOWN.md](../../pi/cranium-mix/docs/PERFORMANCE-SHUTDOWN.md) lines 7-21 |
| MCU shutdown trigger or supply sensing in nRF Pi link code | none found                                                                                                                                                                                                                | grep on firmware/app/src/pi, pi/cranium_link.py, pi/cranium_collect.py                                  | [mcu-shutdown-grep.txt](data/pi-storage/mcu-shutdown-grep.txt)                          |
| Physical power-cut test                                    | not recorded                                                                                                                                                                                                              |                                                                                                         |                                                                                         |
| Battery                                                    | none fitted                                                                                                                                                                                                               | README                                                                                                  | [README.md](../../README.md) line 151                                                   |

Names of the tests that cover protection, unmounting, eject and shutdown:
[storage-test-names.txt](data/pi-storage/storage-test-names.txt).

### Result

**Partly met.** Exists: a user-started two-tap shutdown on the Pi that verifies drives are unmounted before power-off
(a busy drive that is verified read-only can be confirmed past); read-only protection tested on FAT16/FAT32/exFAT
images; the test counts above. Missing: no trigger from the MCU (the board sends the Pi no shutdown), no supply sensing,
no battery, no recorded physical power-cut test, and the software checks are explicitly not physical acceptance
([VALIDATION.md](../../pi/cranium-mix/docs/VALIDATION.md) line 62). Nor does the shutdown "protect the writable system
card from pulling power" ([PI-TRIAL.md](../../pi/cranium-mix/cranium-nauticmixxx/cranium/PI-TRIAL.md) lines 141-142).
The physical incident (unreadable export.pdb after power was removed) shows the risk was real; the fix is read-only
mounting and moving history writes off the USB.

### Raw data

[test_storage-run.txt](data/pi-storage/test_storage-run.txt),
[storage-test-names.txt](data/pi-storage/storage-test-names.txt),
[mcu-shutdown-grep.txt](data/pi-storage/mcu-shutdown-grep.txt)
