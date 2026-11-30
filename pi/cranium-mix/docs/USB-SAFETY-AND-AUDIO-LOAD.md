# Music USB protection and two-deck audio load

This local repair follows a physical report of a severe two-deck slowdown and
an export that became unreadable after power was removed. Software checks do
not establish the remaining physical drive condition or sustained Pi performance.

## Findings

The shipped profile chose Rubber Band Finer (R3), while the performance-controls
update enabled Master Tempo on both decks at launch. EngineBuffer uses the
keylock processor even at unity rate when MT is on. Quantization itself does
not activate this processor. The Pi now starts with Rubber Band Faster (R2),
including existing profiles; Q/MT controls and their requested default-on state
are retained. Other saved audio routing/buffer settings are preserved.

An isolated ARM64 Bookworm benchmark with two stereo generated signals, 44.1 kHz,
256-frame blocks, 12 seconds per deck and +/-3% time stretch measured R2 at
0.381 CPU seconds and R3 at 1.267 CPU seconds: about 3.3x the CPU time. This is
a processor comparison in the builder VM, not a two-deck Pi acceptance test,
an audible quality comparison, or a full application latency measurement.

The previous browser timer automatically wrote history into export.pdb,
including rewriting an on-drive backup. This existed before the tempo update.
The two files macOS could not read were export.pdb and that backup; other
metadata was readable. This is consistent with interrupted filesystem writes
but does not establish whether the flash drive also has a hardware fault.
46 readable metadata files were saved privately. No USB repair/format was done.

## Changes

- Automatic history snapshots now save asynchronously to the application's
  internal cranium-history directory, never to the music export database.
- Appliance mode rejects USB database, cue/grid and rating writes at the
  session entry points, before lock files or backups can be created.
- The single udiskie automounter uses ro,nosuid,nodev,noexec for music volumes.
  Its Bookworm parser and resolved mount options were checked. There is no
  silent writable devmon fallback if udiskie is missing.
- SOURCE has EJECT USB. It refuses while a deck on that USB is playing or
  recording is active. When stopped, it unloads that USB's decks/previews and
  requests a normal asynchronous UDisks unmount. Busy/failure/timeout is an
  error, never a success indication. There is no forced/lazy unmount, shell
  command interpolation or power-off of an entire sibling device.
- MENU > SYSTEM / DEVELOPER > SYSTEM has SHUT DOWN. It requires stopped
  playback/recording and two explicit taps within five seconds. It requests
  system shutdown asynchronously rather than inviting a power-cable reset.
- The offline installer captures bounded previous app/performance/media logs,
  throttling status and available kernel warnings into its private diag.json
  before replacing the app. Historical kernel logs may be unavailable.

Music browsing, imported analysis/cues, playback, live touch controls and WIDE
remain. Protected music volumes are not writable recording destinations;
export/cue/rating saves are refused in appliance mode. A separate writable
recording/export workflow is future work. Read-only mounting cannot repair an
already damaged export, fix a failing drive, or make arbitrary power cuts safe
for the Pi's own system card.

## Validation and remaining hardware work

Root host tests, ARM64 build/native tests and actual 800 x 480 GUI checks run
before packaging. Private logs/package hashes are retained in the build handoff.
Native cases cover unchanged export bytes with all protected write entry points,
local history isolation/path rejection, dangerous eject targets, shutdown
confirmation/playback guards and the existing MT/Q/FX/WIDE regressions.
The GUI check exercises SOURCE eject with no device (correctly an error), button
bounds, shutdown arming without executing power actions and fullscreen behavior.

Actual UDisks busy/success behavior with the project's USB, power/temperature,
CPU/xruns and sustained two-deck Pi audio remain to be measured. A missing or
unreadable drive is never a reason to automatically run filesystem repair,
format it, or silently restore an old export database. Preserve recoverable
files and use the known original Rekordbox library for a fresh export only after
the drive/filesystem is made healthy or a replacement drive is chosen.
