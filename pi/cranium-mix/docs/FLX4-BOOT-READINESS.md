# FLX4 startup with music USBs attached

The December 1 returned SD confirms successful installation of `419e082`. Both
saved boot reports say `USB storage is attached; shared power recovery skipped`.
The music drive is present, but the FLX4 is absent from USB enumeration. The
recovery guard introduced for drive safety therefore exposed the earlier cold
startup problem. Another MIDI-only rescan cannot discover absent USB hardware.

After deploying startup helper revision `03f081b`, the user reported on December
1 that the fix worked on the physical setup. This is a reported successful
hardware check; the number of repeated cold starts and the full audio/USB
round-trip acceptance sequence were not reported.

## Corrected boot sequence

The Pi 4 shares power across its USB ports. Recovery now runs after UDisks is
available, before graphical login or any DJ application, once per boot:

1. If the FLX4 is already visible, leave USB power and storage alone and load
   the MIDI sequencer module. Otherwise allow a brief natural-enumeration grace.
2. When storage blocks recovery, validate every USB disk and partition, reject
   system/swap/active-holder storage and ambiguous multi-drive readers, and
   require kernel read-only locking. Unready mass-storage interfaces are refused.
3. Normally unmount all partitions and verify they disappeared. Ask UDisks to
   safely power off each drive, which flushes outstanding data and detaches it.
   Verify block disks and mass-storage interfaces are gone. New/remounted drives,
   failed commands, identity replacement or a timeout stop recovery.
4. Only after verified safe removal, and a fresh check that no user session or
   DJ app has started, cycle the Pi USB group once. Power-off lasts three seconds
   instead of one, followed by up to eight seconds for FLX4 enumeration. The
   power-on fallback remains in `finally` and systemd `ExecStopPost`.
5. Start the interface. Music drives reconnect under the existing kernel and
   filesystem read-only policy; ordinary MIDI discovery/open retries continue.

This is a pre-performance operation. CHECK CONNECTION never power-cycles a
running set, and no periodic/background shared USB reset is added. Recovery
does not reboot the Pi. The installer still uses its usual single update reboot.
If safe removal cannot be proven, USB power is left alone and the reason is
retained in the private boot report. A partially ejected drive may need to be
reconnected after a failed preparation; failure must not trigger an unsafe reset.

UDisks documents [safe power-off](https://storaged.org/udisks/docs/udisksctl.1.html).
The [uhubctl hardware notes](https://github.com/mvp/uhubctl#raspberry-pi-turns-power-off-on-all-ports-not-just-the-one-i-specified)
explain why selecting a single onboard Pi port does not provide independent
electrical power control. This update uses verified safe removal before a
shared reset, rather than assuming a controller-only power switch exists.

## Service ordering and diagnostics

`cranium-usb-startup.service` now waits for `udisks2.service` and precedes
LightDM/display-manager. The old sysinit ordering drop-in becomes a comment;
keeping its old dependency would create a cycle through UDisks/basic startup.
A new display-manager drop-in ensures recovery completes before graphical login.
Both drop-ins are backed up and restored together; older partial restores are
refused while the newer ordering remains installed.

The current boot report is written as `checking` before hardware work, with
boot ID/uptime, so a timeout cannot masquerade as an older successful boot.
Completion replaces that report without losing the previous boot's result.
Reports remain in `CNUPDATE/usb-startup.json` and `usb-startup.previous.json`.
Staging preserves the returned reports privately and retains the owned
first-update recovery-disable marker until the new startup files are installed.

## Validation boundaries

This change updates the startup/installer helpers. It retains the exact tested
`419e082` ARM64 application archive; native audio, MIDI mapping, UI and profiles
are unchanged. Host tests cover the full synthetic sequence with attached
storage: all nodes lock, every partition unmounts, safe drive detach completes,
then shared power changes and the controller is discovered. Failure/timeout,
unready/new storage, late sessions, bounded operations, report rotation and
restore ordering have independent checks. Service dependencies are verified
with Bookworm systemd and the packaged Debian LightDM/UDisks units, including
an old-ordering negative control.

These checks establish sequencing, not physical startup reliability. After
installation, test several complete cold starts with FLX4 and a known-good music
USB already connected. Confirm actual button/jog input, both USB browsing and
audio, then a Mac/Rekordbox round-trip. A failed USB cable, power supply, drive
or controller firmware can still require hardware changes; no software test
claims to rule those out. Do not repair or format the original affected drive.
