# Firmware changes

One entry per version, newest first. **The first paragraph of an entry is that release's note on the console's Firmware
page**: `scripts/upload-to-console.sh` (which `scripts/build.sh` runs after every build) sends it with the image, and
`scripts/release-notes.sh` sets it for releases already on the console. Keep that paragraph to what changed for someone
choosing a release, in at most 440 characters. Anything after it is detail for this file only.

A version without an entry here still gets a note: the subjects of the firmware commits since the previous version.

## 1.20.2

Raspberry Pi OS updates, Demetrius's A/B slots with tryboot, in the Pi build only (build.sh --pi), not yet tried on hardware: a "pi_os" job downloads the Pi's update file onto the board's SD card, resuming after a power cut, checks its SHA-256 as read back from the card, and offers it to the Pi, which reads it over its link and says whether it applied, kept or rolled back the update. Other builds are unchanged.

Design and contract for the Pi's `cranium-update fetch`: `docs/pi-os-update.md`. Next to 1.20.0's delta updates on the
same card, thread, range downloader and link. The job, `{"op":"pi_os","v":1,"pi":{"version","from","size","sha256",
"url"}}`, names the tar that `cranium_ota.py make` writes; the board never looks inside it. It goes into a new file
area at the end of the card (header copies in sectors 2050 and 2051, which no earlier layout uses; cards that 1.20.0
laid out keep everything), past the mirror's images. The header counts the file every 64 sectors, so a power cut costs
at most 32 KiB; the file is offered only once it hashes right off the card, and only while its job waits for the Pi.
Four requests on the Pi's link, answered in the next transfer like every other: FILE_INFO (`0x20`), FILE_READ
(`0x21`, 480 bytes a frame), RESULT (`0x22`: applied, confirmed, rolled back, refused, with a reason, kept on the card
so a restart loses nothing) and OS_STATUS (`0x23`: what the Pi runs). The job reports the download, "offered",
"fetched" (bytes the Pi has read) and "applied", and ends SUCCEEDED when the Pi confirms the update (or says it runs
that version off trial), FAILED when it refuses or rolls it back, with its reason. The heartbeat's `pi` gains `os`:
the Pi's version, slot and last result, and the file's state, result and progress. `tools/pi_os_sim.py` is a stand-in
for the Pi's side, run against the board's code by `firmware/tests/hil/test_pi_os.py`.

Checked against the Pi's own `pi/cranium_ota.py` (tryboot branch) by `firmware/tests/hil/test_pi_os_tryboot.py`:
its `make` builds the file, its `apply` installs the bytes the board served. Two changes came of it. The Pi counts
as on trial only while the slot it runs is not its default one, as `cranium-update status` says `trial` for the
whole boot that tryboot started, also after `confirm` has kept the slot. And RESULT takes a reason of any length its
*n* can say (255 bytes, from 64), as `apply`'s refusals run to about 100; the board still keeps the first 32.

## 1.20.1

Plays, not yet tried on hardware: each track Mixxx plays, as the Pi reports it (its `np` message: title, artist, genre, BPM, length), goes to the cloud, for the console's Plays card on each board's page and the customer site's Mixes. At most one every 5 seconds; when tracks change faster, the newest goes. Needs console 2.29.0.

`CONFIG_APP_PI_PLAYS` (on where the Pi link is): `src/pi/pi_link.c` keeps the last `np` whole up to 255 bytes (128
before) and marks it waiting; `pi_link_plays_on_tick()`, on the main loop once a second, sends it while the cloud is
connected, as `{"v":1,"type":"play","ageS":<s>,"np":<the np as it came>}` on `cranium/<thing>/session` at QoS 0
(`session_format_play()` in `src/cloud/sessions.c`, wrapping it in place in one 305-byte buffer on the main loop's
stack). The board does not parse the `np`: the cloud checks every field, and a field the Pi adds later (the key)
needs no new firmware. The board has no clock, so `ageS` says how long ago the `np` came in and the cloud dates the
play from when AWS IoT took it. An `np` replaced before it went, or longer than 255 bytes, counts as skipped;
`STATUS|pi` says `pi plays  <n> sent, <n> skipped, <n> failed`. While the board is offline the last `np` waits, with
its age. The interval is `CONFIG_APP_PI_PLAYS_INTERVAL_SECONDS` (5).

Tests: `tests/host/test_sessions.c` (the play's JSON from its own buffer and in place, the largest age, what is not an
`np`, an `np` cut short, the exact size, no byte written past the end). Memory (local builds): the default build has
32,674 bytes of flash and 1,708 of RAM free (552 and 152 more used than 1.20.0), a `--pi` build 97,906 and 18,800
(536 and 144 more); both flash floors are one 512-byte step lower in `tools/memory_budgets.json`, as each had less
than the feature takes (458 and 138 bytes to spare).

## 1.20.0

Raspberry Pi delta updates, a build for boards wired to a Pi only (build.sh --pi, no Bluetooth), not yet tried on hardware: the board keeps the Pi's image on an SD card and brings it up to date by downloading only the blocks that changed, each checked against a signed manifest before it is written; the Pi takes them over its message link. Other builds are unchanged.

Design and protocol: `docs/pi-delta-update.md`. A `"op": "pi_delta"` job names one package (`tools/pi_image.py
package`): a 512-byte manifest header signed with the firmware signing key, a SHA-256 per 64 KiB block, then the
image. The board checks the header's signature (PSA), downloads the table into the card slot the current image does
not use, compares the two tables a sector at a time, and fetches only the blocks whose hash differs, with HTTP range
requests on one kept-alive TLS connection (its own small client: the firmware's downloader keeps offsets in 32 bits,
and a Pi image can pass 4 GiB). Each block goes to a staging block, is hashed, and only then copied into the mirror,
read back and hashed again. The SD card is used in raw sectors (no FAT32 file limit): two copies of a state header,
two manifest slots, the list of changed blocks, staging and the mirror. While the mirror is written the card says
"updating" and the Pi gets nothing from it. A power cut, a lost connection, an expired URL or a card taken out costs at
most one block: the next attempt goes on from the card's state, asking the cloud for a fresh URL.

The Pi's link: the requests share the Pi's message link (#58) as one link, its `pi_link.c` taking every transfer on
SPIS3 (D10 to D13, READY on D9) and its `pi_rx.c` handing the delta requests (`0x10` to `0x13`) to `pi_dlink.c`. One
rule for every frame: the board answers it in the next transfer, a delta request with its answer and anything else,
POLL included, with STATUS. Requests INFO, MANIFEST, CHANGED and READ; each answer carries the card's generation, the
message link's session and ack, and the request's seq. In a Pi build the link's transmit buffer is a whole frame and its
work runs on a queue of its own, as a READ waits for the SD card. `tools/pi_delta_sim.py` is the protocol's executable
contract for the Pi's side. The Pi's own program is not part of this.

The card in the shadow: a Pi build's heartbeat carries its SD card after the uptime, in the same report, as
`"pi":{"card","version","generation","step","done","total"}` (`pi_delta_report()`), which the console (#285) needs
before it offers a board a Pi image: it counts the card only when it comes with the uptime. `card` is `empty`, `ready`,
`updating` or `no_card`; a version that is not one of the manifest's characters is reported as `""`, so nothing from a
card can break the JSON; `done` is never more than `total`. The report takes the card's lock, waiting 500 ms at most; a
card that stays busy (a failing one) leaves `pi` out of that heartbeat rather than hold up the main loop. In a Pi build
the heartbeat's buffer is 548 bytes and the shadow document 576 (`CLOUD_REPORTED_MAX`, checked by a `BUILD_ASSERT`);
other builds report exactly as before. Details: `docs/pi-delta-update.md`, "The card in the shadow".

Tests: `firmware/tests/host/test_pi_delta.c` (the formats, the card, the update with a power cut at every write in
turn, a card pulled out, lost connections, wrong blocks, every link request including malformed ones, the job document,
the HTTP head, the card's report: no card, empty, ready, mid-update, a version that is not one, the longest),
`test_app.c` built as a Pi build (`app_pi_tests`: the heartbeat with its card, and without it when the card cannot be
read) and `firmware/tests/hil/test_pi_delta.py` (the tool, and the board's C code on the host with real
ECDSA against packages the tool signed, with the stand-in Pi taking only the changed blocks, messages between its
requests, and `pi/cranium_link.py` beside them), and `test_pi_rx_frames.c` (the message link's receiver with and without this). Memory (local builds): the default build is #58's to the byte, 33,194 bytes of flash and 1,860 of RAM free; a `--pi` build has
98,338 of flash and 18,880 of RAM free, its floors in `tools/memory_budgets.json` (`Pi delta updates`); the card
in the heartbeat (392 bytes of flash) is paid for by the SD stack's notes, which a Pi build leaves out (it logs their
warnings and errors), and two of the update's log lines.

## 1.19.3

Golden image promotion, not yet tried on a board: the golden image can be replaced over the air with a record signed by the offline golden key, from the console's Make golden. The board seals only a release it runs and has confirmed, and never an older golden image. Needs this version's bootloader, which takes one debug-port flash; the gesture works as before.

The bootloader (`sysbuild/mcuboot/golden/src/golden.c`, `golden_record.c`): at every start it reads one word of
external flash at 0x7e4100 (the request sector, right after `golden_partition` and in no partition, so the flash
layout and its number are unchanged). A pending record is checked: format, ECDSA P-256 signature with the golden
public key compiled in (tinycrypt, which checks every image already), counter above the stored floor, and the image in
the primary slot validated and equal in hash, size and version, and confirmed (image_ok set, or no trailer). Then it
copies that image into `golden_partition`, checks the copy, appends the new pin to the last 4 KiB page of its own
partition (64-byte entries, magic written last; that page is write-protected with the rest before the application
starts), writes a copy of the record to the info sector at 0x7e5000, answers in the request sector and restarts. A
refusal is answered there too, with its reason. Before any promotion the pin is the one compiled in, as before, with
counter 0. The bootloader is built with promotion only when `firmware/keys/golden_promote_pub.pem` (or the file
`CRANIUM_GOLDEN_PROMOTE_KEY` names) exists; its build stops if its code reaches 0xf000.

The application (`src/ota/golden_promote.c`, `src/policy/golden_job_policy.c`): a `golden_promote` job is checked
(format, the running version, confirmed, counter above the golden one), written to the request sector and answered
IN_PROGRESS; the board restarts after 10 s with no update and no Bluetooth session. After the restart the job ends
SUCCEEDED, or FAILED with the bootloader's reason, or `bootloader_unsupported` on a bootloader without promotion. The
diagnostics report carries `"golden":{"version","counter","state"}`. The record shares the job's URL buffer, so a job
takes no more RAM.

Memory (nRF7002 DK, default, with a throwaway golden key): MCUboot 53,052 bytes (50,324 before), 12,484 free of 64 KiB
and 8,388 below its state page; application 38,154 bytes of flash and 932 of RAM free with #235 in (38,218 without it) (40,810 and 1,004 in 1.19.1).
The floors in `tools/memory_budgets.json` were lowered to 37,888 / 900, and MCUboot's to 12,288. Tests:
`firmware/tests/host/test_golden_record.c`, `firmware/tests/hil/test_golden_promote.py`.

A Bluetooth passkey set, erased or drawn at the serial console (BT_PASSKEY, BT_OFFLINE|NEW) now leaves a 'Bluetooth pairing code changed' line in the board log, never the passkey (#235).

## 1.19.2

Three fixes, not yet tried on a board. The board's own Bluetooth passkey is read at every start again, so it no longer shows as unset after a restart or an update. A Bluetooth window closes when its time is up unless an image is still arriving. Memfault gets this firmware's metrics under the right names, with no more "Invalid type" errors every minute.

The passkey (#199): `bt_passkey_init()`, which reads the record from protected storage, was only called by the
Bluetooth-only main loop (`src/bt_only/bt_only_main.c`). On the nRF7002 DK nothing read it, so after every restart
`STATUS` said `bt passkey unset` with 0 failures and each window drew a one-time passkey, though the record was still
stored. `main.c` now reads it right after the mode is decided. Offline mode (1.19.0) is what turned the board's own
passkey on for this board, so 1.19.0 and 1.19.1 had the fault.

The window (#204): a phone on an authenticated link kept a window open until the 900-s session limit, as long as it
sent anything (a status read every few seconds, image-list polls) or came back within a second of being dropped for
being quiet, which the main loop never saw as a lost link. Once the window's time is up, a link now keeps it only
while an upload is under way and pieces of it keep coming: `BT_OTA_OVERTIME_QUIET_SECONDS` (15) without one closes it,
as "its time is up". A proof window that is trying its proof is unchanged. Host tests: `test_bt_ota_policy.c`.

Memfault (#200): Memfault's `memfault/ports/zephyr/version.h` includes `<version.h>`, which in `src/mflt/mflt.c`
found `src/ota/version.h` (on the app's include path first) instead of Zephyr's. `KERNEL_VERSION_MAJOR` was then
undefined, the SDK's metric list left out `cpu_usage_pct` and `memory_pct_max` in that file only, and every metric
of this firmware's own was two keys off from the SDK's table: `wifi_sta_rssi`, set every minute, landed on key 18,
`wifi_connected_time_ms`, a timer. Earlier releases sent their own metrics under the wrong names. `mflt.c` now
includes `<zephyr/version.h>` first and stops the build if the kernel version is missing there.

Flash 753,968 of 794,474 bytes (40,506 free, over the 40,448 floor; 1.19.1: 40,810 free, the passkey's start-up
read is most of the difference); RAM 404,500 of 405,504 (1,004 free, as in 1.19.1); signed image 885,213 bytes, built
with `--keep --no-upload`. Host tests: all, with the new window and passkey tests.

## 1.19.1

Offline Bluetooth mode, as 1.19.0, together with listening sessions (1.18.0): 1.19.0 was built and uploaded from a source that did not have 1.18.0 yet, so this build, from the same source on top of 1.18.0, takes the next number. The phone and Mac apps show offline mode on the console's Offline page from console 2.27.0. Not yet used from a phone against a board.

Flash and RAM, nRF7002 DK, built with `--keep --no-upload --without-key`: signed image 884,909 bytes of a 933,888-byte slot;
flash 753,664 of 794,474 bytes (40,810 free; 1.18.0 left 45,298, so offline mode takes about 4.5 KB); RAM 404,500 of 405,504
bytes (1,004 free; 1.18.0 leaves 1,100, so offline mode takes 96 bytes). The write is checked against the status bytes
themselves rather than a copy of the waiting version, which keeps RAM above the 1,000-byte floor; the app's flash floor in
tools/memory_budgets.json is lowered from 40,960 to 40,448 for this feature. The header's figures for 1.19.0 below were from
before 1.18.0 was in.

## 1.19.0

Offline Bluetooth mode: with no Wi-Fi or cloud, a phone app reads the board's status (firmware version, uptime, Wi-Fi, cloud, update state, last restart reason) and accepts a waiting update over Bluetooth, after pairing with the board's own passkey. Built from a source without 1.18.0 (sessions) and uploaded; it runs on an nRF7002 DK. 1.19.1 is the same on top of 1.18.0.

A GATT service of its own (`9112B1B6-...`, src/bt/bt_offline.c, bytes in src/policy/bt_offline_policy.h): a status characteristic
(read) and a control point (write, `[0x01, major, minor]`), both with the permission for an authenticated, encrypted link, so
that the Bluetooth host refuses a phone that has not paired with the passkey (LE Secure Connections, MITM). The write only
sets a flag on the Bluetooth thread, and the main loop carries it out (`bt_ota_accept_offer()`) if an image from a phone
waits, as a press of the install button would; nothing else changes the install path. The passkey is the board's own, stored in
protected storage by `BT_OFFLINE|NEW`, which draws it from the board's entropy source, shows it once in its reply and
keeps no copy anywhere else (CONFIG_APP_BT_OFFLINE selects CONFIG_APP_BT_STATIC_PASSKEY, which was a Bluetooth-only
board's, so an nRF7002 DK now can keep one too; with none stored it draws a new passkey for each attempt, as before).

Flash and RAM of that build (without 1.18.0), nRF7002 DK, `--no-upload --without-key`: signed image 882,261 bytes; RAM
404,516 of 405,504 (988 free, as the board's build reported; an earlier note said 999). nRF5340 DK: signed image 329,913 bytes.

## 1.18.0

The board can send listening sessions and what is on the decks to the cloud, for the customer site's Mixes pages and Now playing. Until the Raspberry Pi link is in the firmware, the console's SESSION_TEST command sends a made-up session to try it. Needs console 2.23.0 deployed first (the device policy). Tested on an nRF7002 DK: SESSION_TEST sends three messages that reach the cloud.

The messages go to `cranium/<thing name>/session` at QoS 0 and are checked again by the cloud
(docs/customer-data.md, "The messages"). `src/cloud/sessions.c` builds the JSON and checks what the cloud would refuse;
`cloud_session_publish()` sends it. They use no RAM of their own: the caller gives the buffer and the topic is built on
the stack. `SESSION_TEST|<UTC time>` (Test bench in HELP) sends three messages; `CONFIG_APP_SESSIONS=n` leaves it all out.

Flash 749,176 of 794,474 bytes (1.15.0: 746,488); RAM 404,404 of 405,504 (1,100 free, as in 1.15.0); signed image
880,422 bytes, built without the signing key. Host tests: sessions (78,058 checks), console and cloud.

## 1.15.0

The release after the fault demonstration (1.14.7+0), for every board at once. Memfault's heartbeat now has the power status (USB present and the supply in mV, as the DK has no battery) and Zephyr's default metrics: CPU use and the stack use of the idle thread and the system work queue. Nothing else changes in what the board does.

Power status, in place of a battery's state of charge: `power_usb_present`, 1 when the USB regulator sees VBUS
(USBREGSTATUS), and `supply_mv`, the supply VDD from one uncalibrated SAADC sample (gain 1/6, internal reference),
read when the heartbeat is taken (src/mflt.c). Both peripherals are non-secure under TF-M. Zephyr's default metrics:
`CONFIG_INIT_STACKS=y` turns on the SDK's default set (`cpu_usage_pct`, `TimerTaskCpuUsage`, `AllTasksCpuUsage`,
`TimerTaskFreeStack`) and its thread metrics (`memory_idle_pct_max`, `memory_sysworkq_pct_max`); the heap
(`Heap_BytesFree`, `memory_pct_max`), the connection (`connectivity_connected_time`, `sync_successful`,
`sync_failure`) and `boot_time_ms` were on already. Left out: the TCP/IP counters (they need `CONFIG_NET_STATISTICS`,
whose counters cost RAM there is not), the SDK's Wi-Fi metrics (the access point's OUI, docs/fleet.md), the CPU
temperature (no TEMP peripheral on the application core) and NCS's stack metrics (the thread analyzer).

The fault demonstration (`CONFIG_APP_FAULT_DEMO`, docs/memfault.md) is in these sources and off in this build. Flash
746,488 of 794,474 bytes; RAM 404,404 of 405,504 (1,100 free; 1.14.0 used 404,284); signed image 877,733
bytes.

## 1.14.2

The same firmware as 1.14.0, released after the crash demonstration (1.14.0+1) to put a board back on an ordinary build. No change in what the board does.

Built from the 1.14.0 sources with no -D settings. It exists so that the 3.11 demonstration can end on a release that
is newer than the crash demonstration's 1.14.0+1, as a board only takes a newer image. scripts/build.sh builds
the next version itself, so 1.14.1 was set by hand and never built: this is 1.14.2 (docs/memfault.md, "Showing 3.11
on the board").

## 1.14.0

The board reports to Memfault over its own AWS IoT connection: why it restarted, a coredump after a crash, an hourly
heartbeat, and each update's result. Over Bluetooth it now tells the phone how an update stands, with no pairing, also
for 2 minutes after the restart, and Button 1's line reaches the console before the board restarts. Needs the
console's device policy for the memfault topic first, and goes over the air as before.

The heartbeat carries Wi-Fi, connection, memory and update counts. All of Memfault's data goes over the board's own AWS
IoT connection, and AWS passes it on, so nothing else goes on the network.

Memfault SDK 1.40.0 with no HTTP client and no project key in the image: chunks of at most 400 bytes on
`cranium/<thing>/memfault`, one at a time, each answered by `memfault_ack` on the commands topic before the next goes,
again after 20 s without an answer and then backing off to an hour (src/mflt_link.c). The coredump (3,968 bytes) and the
reboot reason sit in two RAM regions at the same address in every image from this one, so they outlive a revert. The
reset cause has one reader now, src/reset_cause.c, so Memfault sees the real one. A `memfault` command takes a heartbeat
and sends it at once. The jobs message is read where it arrives, which saves its 4 KB copy. Flash 740,816 of 794,474 bytes;
RAM 403,972 of 405,504, and 4,032 for Memfault's regions: 1.5 KB free, from 6.1 KB (docs/memfault.md), before the
Bluetooth status below.

Bluetooth status: a GATT service of its own (9112B1B4-2A51-40F0-94D3-A76440F0E6CC) with one characteristic, read and
notify, 64 bytes of format 1 (src/bt_status.h, docs/mobile-apps.md): the window and its seconds, the image, a
refusal's reason, how the window ended, the running version, the trial and the swap, and the last update's version,
path, outcome, proof, hash and count. No pairing for it, and it carries no secret; SMP needs the authenticated link as
before, with the image group only and the same guards. Notified at once on a change, every 10 s for what counts by
itself. After the restart that an update over Bluetooth asked for, Bluetooth starts once the cloud is up or 30 s after
the boot, and the board advertises the status service for 2 minutes; such a link never pairs, and stays for the trial,
6 minutes at most.

Button 1 tells the phone (installing), then cloud_events_flush() sends what waits and the report goes with ota.state
rebooting, at QoS 1 with its own message ID, and the board restarts on that PUBACK or after 2 s (app_restart(),
cloud_shadow_report_acked()). Button 2 and the time running out tell the phone before its link goes. A full event ring
lets go of a line that is not about an update first (tags BT, bt_ota, ota). With all of it: flash 745,168 of 794,474
bytes, RAM 404,284 of 405,504 (1,220 free, 312 used by the status), signed image 876,412 bytes; the ring stays at 32
lines. Host tests: 30 programs, 0 failures.

Commit da27f3a. On the board from 2026-11-05, sent over Bluetooth from the iPhone app: confirmed, its status advertised
for 2 minutes after the restart, and its first Memfault chunks taken by Memfault (docs/test-results.md). Not yet seen:
a coredump, the hourly heartbeat in Memfault, and Button 1's line reaching the console before a restart, which needs an
update sent to a board that already runs 1.14.0.

## 1.13.0

The image now says which board and flash layout it is for, and the board refuses one for another board or layout,
over the internet or Bluetooth. From the console, Identify blinks both LEDs fast so you can find the board, and Report
now sends its status at once. The board also sends the Wi-Fi access points it hears, never network names, for the
console's map. Needs the console's device policy for the commands and location topics first.

Board type and flash layout in protected TLVs 0xa1 and 0xa2, and in the diagnostics report; an incompatible image fails
as `incompatible_board` or `incompatible_layout` before it is marked, and the build stops if the partitions change
without a new layout number. Commands on `cranium/<thing>/commands`, answered as `[CMD]` events; location on
`cranium/<thing>/location`, a 2.4 GHz scan once a boot, every 6 hours and on Report, never within 10 minutes of the last
or during an update. RAM estimated at about 0.9 KB above 1.12.0 before it was built.

Commit 8e96b39; signed image 856,081 bytes. On the board from 2026-11-05, sent over Bluetooth from the iPhone app
0.6.2, and confirmed on reaching AWS IoT (docs/test-results.md).

## 1.12.0

Every line the board prints from its own code now also goes to the console's Board log, never a passkey or a secret, with
network names and links replaced. Lines wait in memory while offline. A change in what the heartbeat carries (version,
update step, stuck restarts, Wi-Fi) is reported at once instead of at the next 30 s heartbeat. Needs the console's device
policy from 662e305 or later.

Commit 792ad07. RAM 393.2 KB of 400 KB.

## 1.11.4

The board now tells the console its own device ID, the name given with INIT or SET_ID, so the console shows it as the
board's name. It goes out in the diagnostics report as soon as it changes, and every five minutes.

Commit 2f207f0.

## 1.11.3

Bluetooth updates hold: the board no longer asks the phone for other connection timing while it pairs, which dropped an
iPhone's link (reason 0x22). The phone's timing is kept. This is the version the first Bluetooth update installed from.

Commit e755b70.

## 1.11.2

More time for a person over Bluetooth: a paired but quiet link lasts 120 s instead of 30, and the Bluetooth window 180 s
instead of 120. The serial console also explains the link: its timing, PHY and packet sizes, and why it ended.

Commit 81f8c6b.

## 1.11.1

The same code as 1.11.0 under a newer number, so that there was a version to send to a board over Bluetooth for the
first time.

Commit 5f977b0.

## 1.11.0

MQTT on the serial console: MQTT shows how the connection to AWS IoT stands, with its server, counters and topics;
MQTT_HOST changes the server; MQTT_RECONNECT reconnects.

Commit e668cbc.

## 1.10.0

A diagnostics report for the console's Diagnostics page: the board's Wi-Fi address, its Wi-Fi channel, and its memory
now, at its lowest and in all, when it reaches the cloud and every five minutes.

Commit dabd892.

## 1.9.0

Updates over Bluetooth from a phone, in every build, with the Bluetooth controller on the network core (flashed once over
USB). Hold Button 1 for 5 s to open Bluetooth. While a phone pairs, the board shows its passkey on the console.

Commit 41f9a30.

## 1.8.0

LED1 and LED2 take turns, a quarter of a second each, while the board is online. In every other state LED1 shows what it
did before, and LED2 is dark.

Commit 9165dff.

## 1.7.6

The same code as 1.7.4 under a newer number: the image for the over-the-air demo.

## 1.7.5

The same code as 1.7.4 under a newer number: the practice run for the over-the-air demo.

## 1.7.4

A boot diary: the board keeps its last eight boots, why each one ended and how far it got, and sends them to the console,
so that an update that fails away from a computer can explain itself.

Commit ad8f009.

## 1.7.3

The 1.7.2 code under a newer number (no firmware commit lies between 1.7.2 and 1.7.4): an update starts when it is
deployed, with no press of Button 1.

## 1.7.2

An update starts as soon as it is deployed, with no press of Button 1. The signature check, the version check, the trial
and the way back all stay. A board shows as restarting, not offline, through the install.

Commit 955b792.

## 1.7.1

HELP on the serial console prints a table by section. The board's report to the console is a heartbeat every 30 s, and a
board counts as offline after 90 s. Joining Wi-Fi waits for the link to settle first.

Commit cd37a99.

## 1.7.0

The board restarts itself when it is stuck: Wi-Fi silent for 2 minutes while offline, 15 minutes of Wi-Fi with no cloud,
or 10 minutes of an update that does not move. The first release with these timers.

Commit 9f8af1e.

## 1.6.0

The first release after the golden image: the same code as 1.5.0 under a newer number.

Commit 59a1b95.

## 1.5.0

The golden image: the one the bootloader always keeps a way back to. Frozen; never uploaded as a release.

Commit 907d8cd.

## 1.3.0

Updates over the air work on the board (the TLS heap no longer runs out during a download), and a serial console.

Commit f853126.

## 1.2.0

Every build keeps its signed image in binaries/, with scripts to update a board over the air and to open the console.
The older firmware with the Zephyr shell.

Commit 6da20e9.

## 1.1.6

A test image of the older firmware with the Zephyr shell, uploaded by the hardware test bench to measure updates over
the air.

## 1.0.3

The first release meant for a board over the air, after 1.0.1 and 1.0.2 tried the update server.

Commit daeab58.

## 1.0.2

The same firmware as 1.0.1 under a newer number, to check the upload, deployment and cancellation path. Revoked.

## 1.0.1

The first release on the update server: the same firmware as 1.0.0 under a newer number. Revoked.

## 1.0.0

The first firmware: MCUboot checks an ECDSA P-256 signature on every boot and swaps with revert; TF-M and the application
on the nRF5340's application core. Flashed over the debug port only.

Commit 48f28c3.
