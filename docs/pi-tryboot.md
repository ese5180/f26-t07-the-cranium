# Pi OS updates: A/B slots, tryboot, and deltas

The Pi's system is updated the way the nRF's firmware is (the bootloading poster): a new image goes into the slot
that is not running, boots once on trial, and is kept only if it is healthy; otherwise the old one boots again.
On the nRF, MCUboot does this with its test swap. On the Pi, the bootloader's `tryboot` does it, with two copies of
the system on the SD card. An update carries only the 4 KiB blocks that changed, so most are a few MB: small
enough to come from the nRF over SPI.

| nRF (MCUboot) | Pi (tryboot) |
| --- | --- |
| Secondary slot | The slot that is not running (`boot_b` + `root_b`, or A) |
| Download, check SHA-256 | Apply the delta onto a copy of the running slot, check SHA-256 |
| Mark test swap, reset | `[tryboot]` names the new slot, `reboot '0 tryboot'` |
| Boots on trial | The bootloader boots `[tryboot]`'s slot, once |
| Confirmed if it reaches AWS IoT in 5 min | Kept if the health check passes in 5 min (`cranium-link --status`) |
| Else MCUboot swaps the old one back | Else the next boot is `[all]`'s slot: the old one |

## The files

| File | Runs on | What it does |
| --- | --- | --- |
| `pi/cranium_ota.py` | Pi, PC, CI | `make` an update; `apply` it; `confirm` at boot; `status`; `export` a slot as release images |
| `pi/bin/cranium-update` | Pi | Runs `cranium_ota.py` (or, for `fetch`, `cranium_fetch.py`) with the settings of `cranium.conf` |
| `pi/cranium_fetch.py` | Pi | `cranium-update fetch`: takes the update the nRF offers over SPI, and tells it each result (phase 2) |
| `pi/bin/cranium-ab-setup` | Pi | Sets up a second SD card for A/B from the running system (it erases that card) |
| `pi/ota/cranium-update-confirm.service` | Pi, at boot | Runs `cranium-update confirm` at every boot |
| `pi/ota/cranium-update-fetch.timer`, `.service` | Pi | Runs `cranium-update fetch` a minute after boot, then every minute |
| `pi/cranium.conf.default` | Pi | The health check and its time limit (`CRANIUM_OTA_HEALTH`, `CRANIUM_OTA_CONFIRM_SECONDS`); the audio check (`CRANIUM_OTA_AUDIO_SNAPSHOT`, `CRANIUM_OTA_AUDIO_MAX_AGE`) |
| `pi/tests/test_cranium_ota.py` | PC, Pi, CI | 39 tests on files that stand for the card's partitions |
| `pi/tests/test_cranium_fetch.py` | PC | 20 tests of `fetch` against the board's own C code (`pi_delta_harness` from #58's branch, `CRANIUM_PI_HARNESS`); skipped without it |
| `pi/ota/pi_os_signing_pub.pem` | Pi | The public key updates are checked with (to be made: see Step 0) |

## The card

| Partition | Label | What |
| --- | --- | --- |
| 1 | `autoboot` (FAT, 64 MB) | `autoboot.txt`: which slot boots, and which one a `tryboot` boots |
| 2 | `boot_a` (FAT, 512 MB) | Slot A: kernel, device tree, `config.txt`, `cmdline.txt` |
| 3 | `boot_b` (FAT, 512 MB) | Slot B |
| 4 | `root_a` (ext4, 6 GB) | Slot A's root filesystem, mounted read-only |
| 5 | `root_b` (ext4, 6 GB) | Slot B's |
| 6 | `data` (ext4, the rest) | `/home` (Mixxx's settings and library, `~/.cranium`, this repository), the Wi-Fi connections, the update state |

```
[all]
tryboot_a_b=1
boot_partition=2
[tryboot]
boot_partition=3
```

Three things make it work, and they are all `cranium-ab-setup` changes in the system:

- **The root is read-only**, with Raspberry Pi OS's overlay file system (`overlayroot=tmpfs:recurse=0` in
  `cmdline.txt`, the `overlayroot` package): changes go to RAM and are gone at the next boot. So a slot stays,
  byte for byte, the release it was installed as, and a delta made from that release applies to it.
  (`recurse=0` keeps `/data` writable; raspi-config's own option would overlay it as well.)
- **What must outlive a reboot is on `data`**: `/home` and the Wi-Fi connections, mounted from it in `fstab`.
  Swap is zram only, as a swap file would now be in RAM. A udev rule
  (`/etc/udev/rules.d/90-cranium-ab.rules`) keeps the desktop from mounting the slots' partitions: a mounted
  slot changes its bytes, and a delta no longer applies to it.
- **Each slot mounts its own root**: `cmdline.txt` says `root=PARTLABEL=root_a` in slot A and `root_b` in slot B.
  That one letter is the only byte where the two slots differ. Releases, deltas and their hashes always have
  `a`; the installer writes the slot's letter after it has checked the slot.

The running version is the one in the running root's own `/etc/cranium-os`, which is part of the release, so it
cannot disagree with what runs. `/data/cranium-ota/state.json` holds only what is not in a release: the update
on trial, and the last result.

## How to use it

### Step 0: the signing key (once, on your PC)

```bash
openssl genpkey -algorithm ed25519 -out ~/.cranium/pi_os_signing_key.pem
openssl pkey -in ~/.cranium/pi_os_signing_key.pem -pubout -out pi/ota/pi_os_signing_pub.pem
```

The private key stays off git, like the firmware key; whoever builds releases needs it. The public key is
committed in `pi/ota/`, and the Pi refuses any update it did not sign.

### Step 1: set up the A/B card (once per card, on the Pi)

1. Put the new card in a USB card reader on the Pi. `lsblk` shows it, for example as `sda`.
2. Copy this repository to the Pi (`~/cranium`), with the public key in it.
3. Run, naming the card twice (it is erased):

   ```bash
   sudo ~/cranium/pi/bin/cranium-ab-setup --device /dev/sda --erase /dev/sda
   ```

   It refuses the card the Pi runs from, a mounted card, and a card too small for two slots. It takes a few
   minutes: it copies this Pi's system into slot A (version 1.0.0), and `/home` and the Wi-Fi connections to `data`.
4. Shut the Pi down, put the new card in its SD slot (keep the old one: it is the way back), and start it.
5. Check: `~/cranium/pi/bin/cranium-update status` says `"slot": "a"`, `"version": "1.0.0"`, `"trial": false`.
   `findmnt /` shows an `overlay` root; `findmnt /data` shows `data` mounted.

### Step 2: save release 1.0.0 (to make deltas from)

Every delta is made from the images of the release the Pi runs, so keep each release's images (about 6.5 GB),
off the card. On the Pi, to a USB drive:

```bash
sudo ~/cranium/pi/bin/cranium-update export --out /media/usb/cranium-os/1.0.0
```

### Step 3: make a new version (on the Pi or a Linux PC)

A new version is the old one with something changed. For a first test, one changed file:

```bash
cp -r /media/usb/cranium-os/1.0.0 /media/usb/cranium-os/1.1.0
sudo mount -o loop /media/usb/cranium-os/1.1.0/root.img /mnt
echo 1.1.0 | sudo tee /mnt/etc/cranium-os
sudo umount /mnt
```

### Step 4: make the update (on your PC, with the private key)

```bash
python3 pi/cranium_ota.py make --version 1.1.0 \
    --boot 1.1.0/boot.img --root 1.1.0/root.img \
    --from-version 1.0.0 --from-boot 1.0.0/boot.img --from-root 1.0.0/root.img \
    --out cranium-os-1.1.0.update
```

It prints how many blocks changed and the update's size; for one file, a few KB. Without the `--from-*`
options it makes a full image, which works on any Pi but is large.

### Step 5: install it (on the Pi by hand; from the nRF: [phase 2](#phase-2-the-update-comes-from-the-nrf))

```bash
sudo ~/cranium/pi/bin/cranium-update apply cranium-os-1.1.0.update
```

It checks the signature, that each part matches the manifest, that 1.1.0 is newer than what runs, and that
the running slot really is 1.0.0. Then it writes slot B (a copy of A, then the delta), checks slot B's
SHA-256, points `[tryboot]` at it, and reboots with `tryboot`. Slot A is never written, and `[all]` still
names it.

**Not while audio is playing** (SEC 04): `apply` first reads the collector's `latest.json`. While a deck plays,
or while Mixxx (or CRANIUM Mix's `nauticmixxx`) runs and `latest.json` is missing, older than 30 s or not
live, it changes nothing and exits 3 (`not now: audio is playing`). With Mixxx not running, nothing plays.
The restart into the trial waits the same way. Under `sudo`, the settings and `latest.json` are the user's
(`SUDO_USER`), not root's.

### Step 6: the trial (automatic)

The Pi starts slot B once. `cranium-update-confirm.service` runs the health check, `cranium-link --status`
(the nRF answers over SPI), every 10 s for up to 5 min:

- **It passes:** `[all]` now names slot B, and it boots from now on. `status` says `"slot": "b"`,
  `"version": "1.1.0"`, `"last": {"result": "confirmed"}`.
- **It fails** (or slot B hangs, or the power goes): the Pi reboots, and the bootloader starts slot A, as
  `[all]` still names it. `status` says `"version": "1.0.0"`, `"last": {"result": "rolled back"}`, and
  `last.reason` says why: `health check failed`, or `the trial ended before its health check passed` (it
  hung, lost power or restarted first).

A slot that does not boot should give way too, as `tryboot` holds for one boot only: `cmdline.txt` has
`panic=10` (`cranium-ab-setup` adds it), so a kernel that panics restarts after 10 s and the bootloader starts
`[all]`'s slot; a hang once systemd runs is for the hardware watchdog, which Raspberry Pi OS arms
(`RuntimeWatchdogSec`, 1 min). A kernel that hangs without panicking before systemd starts waits for a power
cycle. **Not yet seen on a Pi:** a test release with `init=` naming a missing file booted normally, as the
initramfs (there for the overlay root) falls back to `/sbin/init`, so `panic=10` was never reached.

To see a rollback on purpose, unplug the SPI wires before step 5.

The next update goes the other way: from slot B into slot A. It can go in as soon as the trial is kept, in
the same boot: `apply` refuses only while a trial is undecided (an update pending, or a tryboot into a slot
that is not `[all]`'s), not merely because the device tree still says tryboot until the Pi restarts.

### If something goes wrong

| What you see | What to do |
| --- | --- |
| `apply`: the signature does not match | The update was signed with another key than `pi/ota/pi_os_signing_pub.pem` |
| `apply`: this delta does not apply to it | The Pi does not run the delta's starting version: send a full image, or the delta from the version `status` shows |
| `apply`: not newer | Updates only go forward. To go back to older contents, release them again under a higher version |
| `apply`: this boot is a trial | A trial is not decided yet: wait for `cranium-update-confirm` to keep it or roll it back |
| `apply`: `bad_file: ...` | The file is not an update tar, or its manifest is not what `make` writes: build and release it again |
| `apply`: an `OSError` (no space left, an I/O error) | The Pi's own problem, not the file's: free `/data` (old `.part` files in `/data/cranium-ota/`) and run it again |
| `apply`: `not now: audio is playing` (exit 3) | Nothing changed: run it again when the music stops. `cannot tell` means Mixxx runs but the collector's `latest.json` is not fresh: start `cranium-collect`, or quit Mixxx |
| `status`: not a slot's boot partition | The Pi did not boot from an A/B card |
| Neither slot boots | Put the old card back in: it was never changed |

## With CRANIUM Mix

The Pi runs CRANIUM Mix ([adamshal/cranium-mix](https://github.com/adamshal/cranium-mix), checked at `0cd82db`
from its source, not yet on its Pi): a Pi 4, Debian 12 Bookworm (arm64), its app in `/opt/cranium/nauticmixxx`
and its profile in `~/.cranium-nauticmixxx`. Its own offline installer and the A/B slots both change the
system, so:

- **Install the appliance first, then run `cranium-ab-setup`.** Slot A is copied from the running system,
  `/opt/cranium` and the appliance's boot changes (`cmdline.txt`, `config.txt`) with it. `/home`, and so the
  profile, the music and the app's backups, is on `data` and outlives every update.
- **After that, never run cranium-mix's `installer.py`, its boot-volume `install.sh` or its SD staging on that
  Pi.** They write `/opt/cranium` (a slot's root) and `/boot/firmware` (a slot's boot) in place: the running
  slot then no longer matches its release, and the next delta is refused ("this delta does not apply to it");
  only a full image goes in. A new CRANIUM Mix goes into a release instead: install it on the build Pi, then
  `export` (step 2) and `make` (step 4).
- **The same goes for the files its docs put on the boot volume** (`cranium-console-enabled`,
  `cranium-no-diagnostics`, `cranium-app.txt`): each slot has its own boot partition, and a file added to the
  running one changes it. Put them in the release.
- **Do not use its `cmdline.before.txt` recovery on an A/B card.** That copy is from before the A/B setup: it
  has the old `root=`, not `root=PARTLABEL=root_a`/`root_b`, so the slot would mount the wrong root (and
  `apply` refuses a boot partition without exactly one marker). Roll back with the A/B slots instead.
- **Its USB automounter** (udiskie) follows `UDISKS_IGNORE`, which `90-cranium-ab.rules` sets for the slots'
  partitions. Its fallback, devmon, is not checked.
- **The Pi 4's bootloader** must know `autoboot.txt` and `tryboot_a_b`: check `rpi-eeprom-update` before
  step 1, and update it if it is old. The tryboot steps here were run on files that stand for the card, not
  yet on a Pi 4.
- **Python 3.11** (Bookworm's): `cranium_ota.py` and its tests run on it. Where its `tarfile` has no extraction
  filter, `apply` extracts without one: each member is checked to be a plain file with a bare name first.

## Phase 2: the update comes from the nRF

The console deploys an update file to a board as a `pi_os` job; the board downloads it onto its SD card,
checks it and offers it to the Pi over the message link. The board's side and the contract for the Pi's side
are in `docs/pi-os-update.md` (on #58's branch, firmware 1.20.0). The Pi stays the SPI controller: Linux on a
Pi cannot be an SPI target (`spi-dw`: "spi-slave is not yet supported").

**On the Pi: `cranium-update fetch`** (`pi/cranium_fetch.py`), from `cranium-update-fetch.timer` a minute after
boot and then every minute. One run:

1. Sends again any RESULT the board has not answered (the Pi restarted first).
2. After a trial that `confirm` has decided: RESULT confirmed, or rolled back with `last.reason`.
3. Sends what the Pi runs, as a message: `{"t":"os",` then the keys of `cranium-update status`.
4. Asks FILE_INFO. Nothing to do unless a file is offered that it has not handled (by generation and
   SHA-256), and never while a trial is undecided.
5. Not for this Pi (not newer, or a delta from a version it does not run): RESULT refused, in `apply`'s words,
   before any of it is read.
6. Reads it with FILE_READ, 480 bytes a transfer, pipelined, into `/data/cranium-ota/<sha256>.part`, going on
   from where a run that was cut off stopped; then checks the whole file's SHA-256 (3 tries, then refused).
7. Runs `apply` without its restart. An `UpdateError` (`bad_file:`, the signature, the starting point) is
   RESULT refused at once, as the same bytes fail the same way. An error of the Pi's own (an `OSError` such
   as `/data` full) is tried again on the next run, 3 runs at most, then refused with `local: <the error>`.
   Audio playing: nothing is sent, and the file waits for the next run.
8. RESULT applied, its status again, then the restart into the trial once no audio plays. If that restart
   does not happen (fetch was stopped), the next run in the same boot does it.

`fetch` keeps its own state in `/data/cranium-ota/fetch.json`. While it holds `/run/lock/cranium-spi.lock`
(around each request and the transfer that brings its answer, and each burst of reads), `cranium-link`
waits; `cranium-link --status` polls twice, so an answer nobody took does not fail the health check.

The contract's questions for the Pi's side (`docs/pi-os-update.md`), as answered here:

| # | Question | Answer |
| --- | --- | --- |
| 1 | Where the generation waits across the trial | `fetch.json`'s `trial`, not `state.json` |
| 2 | `apply` without its restart | Yes: `apply_update(reboot=False)`, RESULT applied, then fetch restarts the Pi |
| 3 | A Pi on another version | Refused, with `apply`'s reason; no code of its own |
| 4 | The lock, and `--status` after a request | `/run/lock/cranium-spi.lock` (flock); `--status` polls twice |
| 5 | Reason text | `str(e)`, cut at 255 bytes on a character; the board keeps 32 |
| 6 | The SPI clock | `CRANIUM_SPI_HZ`, 1 MHz by default: about a minute for 5 MB |
| 10 | The status message's type | `os` |
| 11 | A reason for a rollback | `confirm` keeps it in `last.reason` |

**Tested:** `pi/tests/test_cranium_fetch.py` runs `fetch` and the real `cranium_ota.py` against the board's C
code: applied and confirmed; rolled back after a failed health check and after a trial that never got to
`confirm`; refused before reading (not newer, another start); a bad signature; a full image; a read cut off
and resumed; a noisy wire and a busy card; audio playing; a stopped restart; no offer during a trial; the next
update in the same boot once the trial is kept; an error of the Pi's own three times; a result sent again;
`--status` right after another program's request. On the bench Pi, `fetch` sends its status over the real
SPI link; the DK there runs 1.19.3, which does not know FILE_INFO yet, so the rest waits for a `--pi` build
(1.20.0) with its SD card.

**On the nRF (`firmware/app`)**

1. **Storing the update: on the SD card** (decided, #58). Every Pi build already has the delta updates' SD card
   (`docs/pi-delta-update.md`), so the OS file goes in a file area at its end, of any size. External flash
   was the first idea (per the poster, about 6 MB unused between the secondary slot and the golden image), but
   a partition there changes a layout that boards in the field cannot change by an update, competes with the
   firmware's own slots, and a size cap would still need the card for full images.
2. **Getting it from the cloud.** An update job like the firmware's, with the update file's URL, size and
   SHA-256: download over HTTPS with resume, check the SHA-256, and only then offer it to the Pi (PR #196's
   `pi_dl` does this part).
3. **Answering the Pi** on the message link (`src/pi/`): the manifest, and chunks from storage. RAM is short
   (about 2 KB free), so a chunk is at most about 490 bytes per frame: roughly 100–300 KB/s, so a delta of a
   few MB takes seconds to a minute; a full image would take hours.
4. **Reporting** the Pi's version and each update's result to the cloud (shadow and job status), like its
   own firmware's.
5. **Agreeing with PR #196**, whose contract has the nRF as SPI controller and the Pi as target: that cannot
   run on the Pi, so its SPI part becomes the responder above, on the message link's pins.

**In the cloud and CI**

1. Keep the images of every release (`export`), and make a signed delta from each version still in use to
   the new one (`make`); a full image for any other.
2. The update job picks the delta whose starting version is the one the Pi reported.
