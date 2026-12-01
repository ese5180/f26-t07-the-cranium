# FLX4 cold-boot USB recovery

The December 1 [boot readiness correction](FLX4-BOOT-READINESS.md) supersedes the
original ordering and attached-storage refusal below: recovery now runs after
UDisks, safely ejects storage before a shared reset, and precedes graphical login.

The returned SD diagnostics show no FLX4 in USB sysfs, ALSA or raw MIDI during
the failed startup. The previous kernel journal first enumerates the FLX4 after
the user's later cable reconnect. A visible LED or an open mapping is therefore
insufficient evidence that controller input works. These observations establish
a USB-enumeration failure, but do not yet establish its electrical/firmware cause.

## Boot path

The offline update installs a separate `cranium-usb-startup.service`, ordered
after local filesystems and the initial udev trigger, before `sysinit.target`,
graphical login and `udisks2.service`. It does not reboot the Pi on normal boots.
The update installer itself retains its existing one-time reboot.

If the FLX4 is already visible, the helper leaves USB power untouched and loads
the ALSA MIDI sequencer module. Otherwise, on a verified Pi 4 Model B with the
expected VIA USB2 hub and USB3 root hub, it allows a brief enumeration grace,
then requests one one-second USB power cycle using the bundled ARM64 `uhubctl`.
USB power on the Pi 4 is shared across ports: this is a whole-port-group boot
workaround, not a controller-only reset. It must finish before user automounting.
See [uhubctl's Pi 4 power-control notes](https://github.com/mvp/uhubctl#raspberry-pi-turns-power-off-on-all-ports-not-just-the-one-i-specified).

Recovery is refused if root is not verified as internal MMC storage, mounted
block-device state cannot be verified, **any USB storage is attached**
(including unmounted/read-only block devices and early mass-storage interfaces),
a normal user runtime exists, or a DJ application
is running. There is no runtime power-cycle action in CHECK CONNECTION. No
unmount, filesystem repair, EEPROM update or audio-routing change is performed.
This stricter guard is part of [USB lifecycle](USB-LIFECYCLE.md). The shared-power
workaround is unavailable with a music drive attached; physical FLX4 cold-boot
acceptance in that configuration remains necessary.
The power-on command is attempted in `finally`, with a pending marker and a
systemd `ExecStopPost` retry if the process is interrupted. Commands and service
execution have bounded timeouts; a failure does not prevent the app from opening.

The current and previous bounded reports are saved to
`CNUPDATE/usb-startup.json` and `usb-startup.previous.json` on the SD boot volume.
Create `cranium-no-usb-recovery` on that volume to disable this workaround.
Startup backup/restore includes the helper, service and target drop-in. Restoring
an older backup is refused while newer USB startup files remain installed.

## App discovery and input status

An empty PortMidi device snapshot now retries with a bounded 1–30 second
backoff even when the ALSA topology remains empty. A newly appearing topology
gets the existing settling tick and bypasses that empty-snapshot backoff.
CHECK CONNECTION forces an empty/closed MIDI snapshot to refresh; it does not
reinitialize a working open MIDI connection or switch audio devices.

Controller Setup distinguishes an open MIDI stream from received input. It
shows packet/read/error counts, updates dropdown data without resetting its
selection, and reports unconfirmed input rather than a false success. Only the
first few FLX4 input packets are logged, avoiding continuous packet logging.

## Validation and limits

Host checks pass: 54 Python helper tests plus two collector tests, 18 controller
JavaScript suites, package/preset/Windows checks and 40 XML parses. New cases
exercise absent/present/naturally appearing controllers, mounted USB and unknown
storage refusal, active sessions/apps, command failure/timeout, power restoration,
report rotation and compatible startup restore. They use synthetic filesystems
and mocked commands: no Mac or builder USB power is changed.

The ARM64 Bookworm native release selection runs 322 tests: 305 pass, 17 optional
fixtures skip, zero failures/errors; three existing tests remain disabled. New
native cases cover empty-backend retries, forced CHECK CONNECTION, preserving
open MIDI, real packet counts and status updates. The installed app passes the
361 assertions (including controller-page bounds and fullscreen checks) in an isolated 800×480 Wayland session and exits cleanly.
`systemd-analyze verify` passes for the service and sysinit target/drop-in on
Bookworm. The Python helpers also pass under Bookworm Python 3.11.

An exploratory run beyond the release selection exposed an existing failing
`PlayerManagerTest.RevokingLoadedRekordboxTrackClosesPlaybackSource`: its expected
cache-miss-driven ejection does not occur in that test. That unrelated path was
not changed here and needs separate review; this is not a claim that the full
upstream test suite passes. Initial exploratory full-suite runs also lacked the
skin test environment and included timer/decoder/metadata fixture failures.

**The user reported the cold-boot update worked on November 29, 2026.** This is
a user hardware report, not a direct automated hardware measurement. For future
regression checks, test with
the FLX4 connected to its computer/data port before applying Pi power. Once the
performance screen appears, press a controller button and check input status;
then test a clean shutdown and another cold boot. If still absent, return the SD
for the new power-recovery report and kernel evidence. Do not treat app opening,
LED output or simulated USB recovery as proof of physical input or audio quality.

All changes and build/deployment artifacts remain local unless explicitly
published later. GitHub is not updated by this work.
