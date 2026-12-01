# Validation and current limits

Group integration on December 1 passes 108 helper tests plus the collector,
controller and package checks. It preserves the merged USB review changes and
the native compatibility fixes already in group main; this PR changes no native
source relative to that base. Boot preparation explicitly opts out of the manual
shutdown-anyway path, forwards its bounded retry timing and permits partitions
to disappear before the safely detached disk. The hardware report below concerns
the deployed canonical `03f081b` helpers, rather than a separate deployment of
this combined group tree. Native/GUI figures below identify their original runs.

Latest local FLX4 boot-readiness correction: see
[FLX4-BOOT-READINESS.md](FLX4-BOOT-READINESS.md). Returned SD reports confirm that
the installed `419e082` build skipped recovery with music storage attached.
The startup helpers now safely detach storage through UDisks before a bounded
pre-login USB reset. Host checks pass with 95 helper tests, two collector tests,
18 controller suites and the existing package/preset/XML checks. All 95 helper
tests also pass under ARM64 Bookworm's Python 3.11. Bookworm systemd verifies the
new dependency graph against the real UDisks and packaged Debian LightDM units;
a negative control detects the cycle caused by retaining old sysinit ordering.
No C++/skin/controller/audio code changes: the exact `419e082` app archive is
reused, including its previous 363 native passes and 390 GUI assertions. Those
native/GUI checks are existing evidence, not a new hardware reliability test.
After deployment of startup helpers `03f081b`, the user reported on December 1
that the startup fix worked on the physical setup. Repeated cold-start count,
long-session behavior and full USB/Mac round-trip acceptance remain unconfirmed.

Latest review fixes to the USB storage helper: see
[USB-LIFECYCLE.md](USB-LIFECYCLE.md). Host checks pass (93 helper tests, two
collector tests, 18 controller suites and existing package/preset/XML checks).
Eleven new helper tests cover a disk whose partitions go before it, a replaced
name after power-off, the system's own drive at shutdown, a refused unmount
asked again, and a busy write-protected drive that takes a second confirmation.
No native code changed: the native and GUI figures in the next paragraph are
still those of the final code. Not run on a Pi.

Latest local performance shutdown shortcut: see
[PERFORMANCE-SHUTDOWN.md](PERFORMANCE-SHUTDOWN.md). ARM64 Bookworm selection:
380 executed, 363 passed, 17 optional fixture skips, zero failures/errors and
three preexisting disabled tests. Four new native tests cover two-tap intent,
expiry/hide cancellation, rechecked refusal, shared shutdown progress and audio
setup blocking. The real 800 x 480 staged app passes 390 GUI assertions,
including visible red confirmation, a usable touch target, navigation/timeout
reset and actual second-tap routing with power actions explicitly disabled.
It exits normally with code 0. Host checks pass (82 helper tests, two collector
tests, 18 controller suites and existing package/preset/XML checks). Physical
Pi shutdown/USB acceptance remains pending; no OS power-off is run in tests.
This package includes the preceding USB-lifecycle repair and changes no audio
DSP, gain, routing or controller mappings. Source and package remain local.

Latest local USB-lifecycle update: see [USB-LIFECYCLE.md](USB-LIFECYCLE.md).
These figures are of its own run, before the shutdown shortcut above added four
native tests and its GUI checks; the figures above are of the final code.
The ARM64 Bookworm release selection executes 376 checks: 359 pass, 17 optional
fixture checks skip, zero failures/errors; three existing disabled tests remain.
Root host checks pass (82 helper tests, two collector tests, 18 controller
suites and the existing package/preset/XML contracts). Disposable Linux FAT16,
FAT32 and exFAT images reject filesystem and raw-block writes after protection;
whole-image hashes stay unchanged and read-only filesystem checks succeed.
The real fullscreen 800 x 480 app passes 373 GUI assertions and exits with
code 0; the GUI only arms shutdown, and native fake services test later stages.
These are software and virtual block-device checks, not physical Pi/drive
acceptance or a diagnosis of the reported corruption. The affected USB is not
connected and the spare music USB was left untouched. Audio DSP/gain, controller
mappings, key browsing and played tags are preserved. No SD installation or
GitHub push accompanies update preparation.

Latest local harmonic key-browser update: see [KEY-BROWSING.md](KEY-BROWSING.md).
The ARM64 Bookworm release selection executes 370 checks: 353 pass, 17 optional
external-fixture checks skip, zero failures/errors; three existing disabled
tests remain disabled. Eleven new native tests verify published same/related
key ranges across all 24 keys, wheel wraparound, normalized spellings including
F♯/G♭, complete results and bounded previews, reference-deck rules, real control
and metadata changes, and touch/back navigation with green selected-row
rendering at 800 x 480 and 1280 x 800 using the actual skin stylesheet.
The real fullscreen app passes the existing 373 navigation/settings/performance
GUI assertions and exits normally with code 0. Root host checks pass (56 helper
tests, two collector tests, 18 controller suites, package/preset contracts and
40 XML files). Music USB writes, gain, effects, audio routing and MIDI mappings
are unchanged. Physical Pi/FLX4 key-browsing acceptance follows SD installation.

Latest local session played-tag update: see [PLAYED-TRACK-TAGS.md](PLAYED-TRACK-TAGS.md).
The ARM64 Bookworm release selection executes 359 checks: 342 pass, 17 optional
external-fixture checks skip, zero failures/errors; three existing disabled
tests remain disabled. Eight new tests cover the immediate fader-gated tags,
manual reset, both decks, source identity, preview exclusion, event-driven
tracking between polls and persisted preference versus fresh session state.
The existing 60-second history tests still pass. Host checks pass (56 helper
tests, two collector tests, 18 controller suites, package/preset contracts and
40 XML files). The real 800 x 480 app passes 373 GUI assertions, including
opening and committing OFF/ON in the actual utility menu and manual reset.
The GUI exits cleanly with code 0; no real shutdown or USB eject is executed.
Physical Pi/FLX4 played-color acceptance follows SD installation. No audio
processing, gain, output routing or controller mapping is changed.

Latest local FLX4 deck-meter calibration: see [DECK-METER.md](DECK-METER.md).
The ARM64 release selection passes 334 tests with 17 optional skips and three
disabled tests. Host checks pass, including the complete LED ladder, +6 dB
channel-warning reference and zero gain writes from the meter callback.
Centered trim/EQ unity and unchanged audio level are checked natively. This
changes the channel LED reference; physical output headroom and protection
are unchanged. No touchscreen meter is added.

Latest local CFX tuning: see [COLOR-FILTER.md](COLOR-FILTER.md). The ARM64 release
selection passes 332 tests, with 17 optional skips, zero failures/errors and
three disabled tests. Audio rendering verifies the new audible endpoints,
center bypass, gradual rolloff and isolation from the ordinary Beat FX filter.
Host checks pass 56 helper tests plus two collector tests and existing contracts.
Hardware listening follows deployment; these results are software checks.

Latest local Master Level update: see [MASTER-LEVEL.md](MASTER-LEVEL.md).
The ARM64 release selection passes 329 tests, with 17 optional fixture skips,
zero failures/errors and three disabled tests. Host checks (55 helper tests,
two collector tests and existing controller/package/XML checks) and 361 native
GUI assertions pass. Physical knob/audio acceptance follows the SD update.

Latest local FLX4 boot-USB update: see [FLX4-BOOT-USB.md](FLX4-BOOT-USB.md).
The ARM64 release selection passes 305 tests with 17 optional skips; host
checks and 361 native GUI assertions pass. Real cold-boot USB recovery is
pending hardware testing. That document records the boot-service safeguards
and the separate failing test found outside the release selection.

## Source being handed off

- Overlay: e3a124f61d9d43d09565b3b2a89bc5994cd585ce.
- Engine: 0351701e897af7e9eca882bfa9a7dca7a99f00e0.
- Latest saved feature package: November 16, 2026, FLX4 Beat FX buttons.
- Historical app archive SHA-256: 5b80d0a8086691260a3fc548ae1b902ebf0ce7924f06c53065cee08a22c7e8de.

All tracked native source and overlay files are included. The original local
checkouts are preserved. SOURCE-PROVENANCE.json lists the small handoff changes;
no native audio/UI algorithm was changed to publish the repository. Git history
starts with this snapshot rather than importing original local author history.

## Historical native build

The saved ARM64 Debian Bookworm test XML reports 221 checks: 211 passed,
10 optional fixture checks skipped, zero failures/errors. The original XML
hash and build fingerprints are recorded in validation.json. The XML and local
logs remain private because they can contain local paths and test media data.
This native run was performed before the handoff, not rerun during publishing.

## Fresh handoff checks

The root tools/test.sh passed locally: 11 Python unit tests, all 16 controller
JavaScript suites, the Windows identifier/installer contract, FLX4 and other
controller preset checks, FX labels, Linux package fixture checks, and parsing
of 40 skin/controller/effect XML files. The full-source layout check no longer
requires original local Git tags or a separate BiteDJ source checkout. CI uses
the same host command; it does not connect to a Pi or measure audio performance.

## Physical work still pending

The final Beat FX button package's saved record says physical_pi_tested=false
and sd_staged=false. Do not equate that package with a confirmed running SD image.
This handoff did not modify a Pi, write an SD card, reflash firmware, or test
physical audio. Track-loading freezes/heat, sustained two-deck audio, final
controller effect sound and Color FX UX still need hardware validation.

Build and native-test scripts are included. A complete build of the new
monorepo layout has not been performed in this publishing step. The native
application files are the same ones used by the recorded successful build.

## Appliance startup update, November 20, 2026

The startup-only update passes the root host checks: **29 Python tests**, all
16 controller JavaScript suites, preset/FX/Windows contract/Linux package
checks, and all 40 XML parses. The new cases cover root/display/serial argument
preservation, pending-installer refusal, LightDM login preflight, failed boot
write rollback, exact startup restore, later-edit/corruption/symlink refusal,
helper checksum tampering, one-automounter selection, keyboard process identity,
bounded metric capture, CPU/iowait arithmetic and historical/current throttling.

No C++, skin, controller mapping or native audio code changes are needed. The
offline package reuses the exact saved app archive above and records the new
startup sources separately. Host checks do not execute LightDM/Sway on ARM64,
measure boot time or establish audio quality. The Pi is offline and hardware
startup, USB mounting, Developer Mode, cooling/load and playback checks remain
pending. No SD card was connected when this update was prepared.

## Local performance-controls update, November 21, 2026

The ARM64 Debian 12 Bookworm Release build completes. The targeted native run
reports **212 checks: 202 passed, 10 optional fixture checks skipped, zero
failures/errors**. This run includes new defaults/filter/queued-selection tests
and the existing RX3 UI, waveform touch, controller and Rekordbox regression
coverage selected by the native recipe. Totals are not directly comparable to
historical runs that selected additional external fixtures or suites.

Root host checks pass: 29 Python tests, 16 JavaScript suites, preset/FX labels,
Windows/Linux package contracts and 40 XML parses. The native application in
an isolated 800 x 480 headless Wayland session passes 335 UI assertions, including
80 independent touch-toggle clicks, initial Q/MT state, REVERB selection, visible
button bounds and fullscreen state. No physical Pi/controller/audio test is
claimed. See PERFORMANCE-CONTROLS.md for behavior and pending hardware checks.

The source changes and build outputs remain local; no GitHub push is part of
this work. Private logs, screenshots and native test XML are retained outside
the repository in the build directory.

## Local WIDE tempo-range update, November 22, 2026

Both tempo-range inputs now offer 6%, 10% and WIDE. The native ARM64 Bookworm
Release build reports 214 targeted checks: 204 passed, 10 optional fixtures
skipped, zero failures/errors. The new engine test processes transport at zero,
normal and double speed with Master Tempo off/on, including stop/resume. UI
regressions exercise three Settings choices, persisted WIDE, legacy range
migration and USB MY SETTINGS WIDE import. The original metadata reader/writer
retains support for other traditional ranges in its external file format.

Host checks pass: 29 Python tests, 17 controller JavaScript suites and the
existing package/preset/XML checks. New FLX4 tests cover 60 independent deck
range presses, Note Off release velocities, invalid/legacy range recovery and
all 32768 possible fader samples across both decks, including exact endpoints
and center. Physical FLX4, audio and SD first-boot installation remain separate
hardware checks. Sources and packages stay local; GitHub is untouched.

The native app also passes 352 GUI assertions in an isolated 800 x 480 Wayland
session: all prior Q/MT checks, the touchscreen MENU to SHORTCUT path, exactly
three choices per deck, WIDE selection on both decks, visible WIDE badges on
return to performance, and fullscreen preservation. This is software UI
validation, not a physical touchscreen/controller test.

## USB protection / two-deck CPU repair, November 22, 2026

ARM64 Bookworm native build: 250 checks, 233 passed, 17 optional external fixture
checks skipped, zero failures/errors. This run also selects the full
RekordboxUsbSessionTest suite, so totals differ from the earlier tempo-only run.
Host checks pass (29 Python tests, 17 JavaScript suites and package/preset/XML
contracts). The native 800 x 480 Wayland app passes 358 GUI assertions, including
Eject USB availability/bounds, a safe error for no selected drive, confirmed
shutdown arming without a power action, and fullscreen preservation.

A direct ARM64 Rubber Band 3.1.2 benchmark (generated stereo signals, two decks,
44.1 kHz, 256-frame blocks, 12 audio seconds per deck, 0.97/1.03 time ratios)
measured R2/Faster at 0.381 CPU seconds and R3/Finer at 1.267 CPU seconds, about
3.3x the CPU time. No retrieval warnings were emitted. This is a builder VM DSP
comparison, not physical Pi performance or audio-quality acceptance. The
Bookworm udiskie 2.4.2 parser accepts the protection config and resolves its
mount options to ro,nosuid,nodev,noexec.

The user's physical two-deck slowdown and unreadable export are recorded in
USB-SAFETY-AND-AUDIO-LOAD.md. Mac checks could not open export.pdb or its backup;
46 other metadata files were backed up privately. A normal unmount/verification
was blocked by macOS Spotlight, and raw verification requires administrator
access. No drive repair, forced unmount, format or export replacement was done.
The Mac can access the Pi boot partition, not its Linux root logs without
administrator/device access; the updated installer collects bounded old logs
on the next Pi boot. Hardware audio, unmount success/busy cases and thermal/power
behavior remain pending. GitHub is unchanged.

## Audio headroom / output protection, November 28, 2026

The ARM64 Bookworm native Release build reports 289 checks: 272 passed,
17 optional external fixture checks skipped, zero failures/errors. The filter
now includes the real output-limiter/device tests, existing mixer/transport and
audio-taper suites alongside all prior RX3/Rekordbox checks. The build recipe
uses that filter for future audio changes. Root host checks pass: 34 Python
tests, 18 controller JavaScript suites and existing package/preset/XML contracts.
The native 800 x 480 GUI run passes 358 assertions and retains the prior controls.

Real EnginePregain and Biquad EQ tests reserve 15 dB at unity trim; the modeled
75% bass boost remains below the limiter even for aligned two-deck summing.
SoundDevice composition tests prove that real Pi-style stereo/mono output and
independent main/headphone groups receive protection before hard clipping,
including read offsets. Limiter tests cover fixed-delay transparency, rates,
random blocks/large peaks, linked channels, invalid float sanitization with
Release fast-math, and low-frequency waveform preservation during overload.

A separate ARM64 48 kHz generated-sine DSP comparison at input peak 3.0 measured
steady-state THD+N below 0.001% at 40, 440 and 10000 Hz; the old hard clamp
measured roughly 31%. Normal signals stay unchanged except for ~2 ms lookahead.
These are isolated software measurements, not physical Pi or acoustic results.
Analogue helper tests verify a positive built-in headphone gain cap, retention
of quieter and per-channel levels, missing-scale/failed verification handling,
and no USB/HDMI volume changes. The actual Pi mixer setting is still unknown.

The user confirmed Pi 3.5 mm output, distortion with one deck, and improvement
when bass/trim are reduced. Actual DAC/speaker listening, intersample true-peak
performance and physical FLX4 LED thresholds remain unverified. This update is
prepared for a future SD transfer and does not touch the damaged music USB.
No GitHub publication is part of the work. See AUDIO-HEADROOM.md.

## Volume-preserving correction, November 28, 2026

The previous 15 dB fixed-pad candidate was rejected before deployment because
the user reported an already quiet output. That pad is removed. EnginePregain
is restored byte-for-byte to its pre-candidate behavior, retaining unity trim
and original ReplayGain/vinyl-speed handling. The original engine already uses
floating-point processing; final hard clipping needed protection, not permanent
attenuation of every track.

The rebuilt ARM64 Bookworm run reports 290 checks: 273 passed, 17 optional
fixture checks skipped, no failures/errors. New/updated cases prove exact
sample-level and RMS preservation through the real Pi-style SoundDevice output
at normal levels, unity trim without a pad, and protected output from actual
Biquad EQ plus aligned two-deck boosts. Boosted full-scale tracks can engage
gain reduction rather than clipping. All existing limiter quality/bounds,
mixer/transport, USB and prior feature regressions remain selected.

Root host checks pass: 34 Python tests, 18 JavaScript suites, preset/package/XML
contracts. The isolated 800 x 480 GUI check is rerun before packaging. The new
installer diagnostic reads the actual built-in headphone mixer before any
positive-boost cap so that low hardware output gain can be identified on the
next Pi boot. No unknown device gain is automatically raised. Physical jack
listening, actual hardware gain and speaker level are still unverified.
The new prepared package supersedes the uninstalled fixed-pad candidate;
GitHub and the SD card remain untouched.

## FLX4 startup recovery, November 29, 2026

The ARM64 Bookworm Release build passes the expanded native selection: 309
executed, 292 passed, 17 optional external-fixture checks skipped, zero failures.
Three pre-existing disabled tests remain disabled. This includes four new
production-manager startup/retry tests, the ALSA hardware-port topology test and
the existing PortMidi transport tests, alongside all prior selected audio,
RX3 and Rekordbox checks. Root host checks pass: 34 Python tests, 18 JavaScript
suites and the preset/package/XML contracts (40 XML files).

The production manager tests use a fake transport on the actual manager thread,
with real mapping-file loading. They verify that preconnected controllers wait
for native UI readiness, recover from two failed opens without re-enumeration,
start polling, and leave working mappings alone. Late attachment, intentional
disable/enable and bounded retries under persistent failure are also covered.
The hardware-topology parser detects late ALSA ports but ignores subscription
changes and application-owned clients. These are software integration tests;
the physical Pi boot order, cable and FLX4 handshake still need verification.

The real app also passes 358 GUI assertions in an isolated 800 x 480 headless
Wayland session with appliance mode enabled, including fullscreen, default
Q/MT/REVERB controls, WIDE selection, USB eject and system navigation. No actual
USB eject or shutdown is executed. The rebuilt offline package is prepared
for the next SD transfer; neither the SD card nor GitHub is changed here.

## FLX4 interface selection and runtime exception recovery, November 29, 2026

The user's returned SD confirms the preceding `f6a0eda` build installed. Its
diagnostic logs contain an uncaught `QUnhandledException` followed by a fresh
app launch, an incorrectly opened FLX4 HID interface using the MIDI preset,
and repeated PortMidi host read failures. The latest changes address these
confirmed paths; the first startup fix alone was insufficient on the hardware.

The revised ARM64 Bookworm Release selection executes 317 tests: 300 pass,
17 optional external-fixture checks skip, zero failures/errors. Three old
disabled tests remain disabled. New tests exercise correct-interface selection
and mapped MIDI input, mapping initialization/cleanup, read-failure reopening,
and four asynchronous-result failure/success cases. The final host suite passes
the existing 34 Python tests plus two collector tests, 18 controller JavaScript
suites and the package/preset contracts, including 40 XML files. No audio output
selection, fixed playback attenuation or music-USB write policy is changed.

An initial GUI stress run exposed `std::bad_alloc` in local history saving;
the exception handler contained it and allowed diagnosis. The history worker
had captured a deferred QStringBuilder holding a destroyed temporary path.
The path is now materialized as an owning QString before queueing. A real
queued-writer test verifies path and data lifetime after caller destruction.

The rebuilt 800 x 480 app also passes the 358 existing fullscreen/navigation,
Q/MT, REVERB, WIDE, eject and shutdown-arming GUI checks. Longer playback/idle
stress evidence and the final archive hashes are kept in the private deployment
record; physical startup/input and audio checks remain pending after transfer.
