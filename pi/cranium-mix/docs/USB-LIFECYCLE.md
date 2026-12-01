# Verified music USB lifecycle

This update hardens the latest key-browser build. It does not diagnose or repair
an already damaged drive. The affected drive and current Pi logs were not
available during preparation; the attached spare music USB was left untouched.

## Findings

The existing appliance already blocked Rekordbox database/cue/rating writes,
saved history internally, and requested read-only mounts. Those protections
remain. Two gaps needed correction:

- SOURCE eject unmounted only the selected partition. It did not verify all
  partitions or physical-device removal before reporting success.
- The Pi 4 FLX4 boot workaround can switch power to all USB ports together.
  Its old guard excluded mounted USBs, but allowed attached, unmounted storage.
  Saved boot evidence contains such a reset with a flash drive attached.

The reset is an avoidable risk, not proof of what corrupted the reported drive.
Earlier abrupt power removal, damaged filesystems and failing drives or
connections remain possible causes. A drive reading on Linux does not establish
that its filesystem is healthy on macOS/Rekordbox.

## Protection before browsing

1. A udev rule applies and verifies Linux block-device read-only protection to
   USB disks/partitions before UDisks receives the completed device event. The
   helper opens devices read-only and never clears write protection. Failed
   locking hides the device from UDisks instead of silently mounting it writable.
2. The single udiskie automounter retains `ro,nosuid,nodev,noexec`. It launches
   neither file-manager windows nor password prompts.
3. Appliance Rekordbox discovery checks the actual filesystem and kernel
   read-only flags before opening an export. Unprotected sources are refused.
   Existing application-level write guards remain in force.

The guard refuses system/root/boot/swap storage and devices with active holders.
Music exports are inputs, not recording destinations. Nothing runs filesystem
repair, formats a drive, changes an export or unlocks a music device.

## SOURCE eject

Playback on any partition of the selected physical drive and active recording
block eject. Stopped tracks/previews from that drive are unloaded first. The
asynchronous helper validates disk identity (including Linux disk sequence),
normally unmounts every mounted partition, and verifies the mounts disappeared.
It then requests device-specific UDisks power-off and confirms the disk is gone:
by the disk's own sequence, because the kernel takes a disk's partitions away
before the disk, and a new drive under the old name means the old one is gone.
Only that verified result permits **Safe to remove**. There is no forced/lazy
unmount or shared-hub power cycle. A shared multi-drive reader is refused for
individual eject; use System Shut Down to unmount its drives together.

An unmount that UDisks refuses is asked again for about five seconds, since a
file closed a moment ago can still hold it up; a command that does not answer
is not asked again. Busy mounts, connection replacement, command failures and
timeouts produce an error, never success. Keep the drive connected when an operation fails.
[UDisks documents the distinction between unmount and safe power-off](https://storaged.org/udisks/docs/udisksctl.1.html).

## Shutdown with music drives connected

After playback/recording stops and shutdown is confirmed, CRANIUM unloads tracks,
normally unmounts every partition on every attached USB disk, then rescans mounts
and connections. The settings page displays progress and remains responsive.
Only verified completion requests OS shutdown. Failure restores the controls
and keeps CRANIUM running with an error. There is no separate USB power-off
operation during this stage; the subsequent OS shutdown handles system storage
and hardware teardown.

Two cases are left to the OS on purpose:

- **The drive the system itself runs from.** A Pi that boots from a USB drive
  (an SSD, or its SD card in a USB reader) has that drive among its USB disks.
  Shutdown leaves it out, with any drive that holds swap: the OS unmounts its
  own storage as it powers off. Eject and the write lock still refuse it.
- **A music USB that is still in use but cannot be written to.** If an unmount
  is still refused after the five seconds, and every mount of that drive is
  read-only at the filesystem and its node read-only in the kernel, the error
  names the drive and says so. A second confirmed SHUT DOWN within 60 seconds
  then powers off, and the OS unmounts the drive on the way down; everything
  else was unmounted first. The offer is for the drives it named only, and
  runs out. A busy drive that is not verified read-only at both levels stops
  shutdown however often it is confirmed. Without this, a drive that will not
  unmount left the plug as the only way to power off, which is the risk to
  the SD card described below.

Wait for shutdown to finish and storage activity to stop before removing power.
Read-only music protection cannot make arbitrary power cuts safe for the Pi's
writable internal SD card, or repair defective flash hardware.

## FLX4 recovery and the first update boot

The original safety update refused shared-port recovery whenever storage was
attached. The December 1 [boot readiness correction](FLX4-BOOT-READINESS.md)
first safely ejects every protected drive before permitting the pre-login reset.
Attached/unready storage, failed removal and new connections still block reset.
Ordinary MIDI discovery, hot-plug and failed-open retries remain. Physical cold
boot with FLX4 and music drives attached requires acceptance testing.

SD staging also writes an owned `cranium-no-usb-recovery` marker recognized by
the *old* boot helper. This protects the first installation boot before the new
guard is installed. The installer removes only its own unmodified marker after
installing the new helper and rule; developer overrides are preserved. The
existing update workflow still uses one installation reboot.

## Evidence and remaining checks

- Host checks: 93 helper tests, two diagnostic-collector tests, 18 controller
  suites and existing preset/package/Windows/XML contracts. Eleven of the helper
  tests came with the review of the pull request: a disk whose partitions go
  before it, a replaced name after power-off, the system's own drive, a refused
  unmount asked again, and a busy write-protected drive at shutdown. Those
  fixes are in the storage helper only; no native code changed for them, and
  like the rest they have not run on a Pi.
- ARM64 Debian 12 native release selection, in the run of this update before the
  shutdown shortcut was added: 376 executed, 359 passed, 17 optional
  external-fixture skips, zero failures/errors; three preexisting disabled tests.
  The run of the final code, with the shortcut's four tests, is in
  [VALIDATION.md](VALIDATION.md): 380 executed, 363 passed.
- Native cases cover whole-drive identity, read-only acceptance, typed async
  acknowledgements, shutdown sequencing, and settings progress/failure recovery.
- The real fullscreen 800 x 480 app passed 373 GUI assertions in that earlier
  run (390 with the shortcut, in VALIDATION.md) and exits with code 0. This checks navigation, performance/settings regressions, a missing
  source eject error and first-tap shutdown confirmation; it never powers off
  the builder. Actual shutdown success/failure ordering uses mocked services
  in the native tests.
- Synthetic sysfs/proc cases cover sibling partitions, busy/duplicate mounts,
  replaced connections, new/remounted drives during shutdown, system/swap
  refusal, power-off failure and owned first-boot markers.
- Disposable Linux FAT16, FAT32 and exFAT images rejected both filesystem and
  raw-block writes after locking. Requested writable mounts were effectively
  read-only. Entire image SHA-256 values remained unchanged after browsing and
  unmounting; read-only filesystem checks returned success. No user media was
  used for these tests.

Private logs, fingerprints and screenshots stay outside Git. Test images are
not physical Pi/UDisks/flash-drive acceptance. After installation, use a spare
known-good Rekordbox export: check both read-only flags, play/load tracks, eject,
and verify it in Finder/Rekordbox. Repeat after MENU shutdown with the drive
connected, and check FLX4 cold boot. Do not test with the damaged original.

Internal diagnostic files are `~/.local/state/cranium/usb-mounts.jsonl`,
`usb-lifecycle.jsonl` and `/var/lib/cranium/usb-guard.jsonl`. The offline installer
preserves bounded copies and mount information in its diagnostic capture. No
diagnostics are saved to the music USB.
