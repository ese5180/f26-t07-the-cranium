# Firmware changes

One entry per version, newest first. **The first paragraph of an entry is that release's note on the console's Firmware
page**: `scripts/upload-to-console.sh` (which `scripts/build.sh` runs after every build) sends it with the image, and
`scripts/release-notes.sh` sets it for releases already on the console. Keep that paragraph to what changed for someone
choosing a release, in at most 440 characters. Anything after it is detail for this file only.

A version without an entry here still gets a note: the subjects of the firmware commits since the previous version.

## 1.22.4

The board's diagnostics are our own, not yet tried on a board: after a crash it sends why, where and the addresses it was called from with its boot diary, and every hour the metrics it counted itself as one board-log line, for the console's own Issues and Vitals (console 2.32.0). The Memfault SDK is no longer in the default build, which leaves about 13 KB more flash and 7.9 KB more RAM free, in the Pi build too.

- The crash record (`src/own/crash_record.c`, `src/own/own_crash.c`, `CONFIG_APP_OWN_CRASH_RECORD`): Zephyr's fatal error hook, `k_sys_fatal_error_handler()`, fills 60 bytes in RAM that outlives the reset (`CRASH_RECORD` at 0x2006ff7c, right after the application's RAM, 64 bytes below MCUboot's heap marker) and restarts the board: the reason, the version and boot that crashed, `pc`, `lr`, `sp`, `psr` as stacked, CFSR, MMFAR or BFAR when CFSR keeps one, and up to four return addresses from the stack (a word that points just after a BL or BLX in the code). `sp` and the stack come from the frame `EXC_RETURN` points at (`CONFIG_EXTRA_EXCEPTION_INFO`). A failed `__ASSERT()` is told from a `k_panic()`, and its `pc` is where it failed, the return address of its call into `assert_post_action()`. Only a boot's first fatal error is recorded: a fault while it is handled (the log's flush, the restart) goes straight to the restart. A crash before `main()` began the diary gets its boot number from the next boot's diary. A magic number, a format and a check keep an older image's leftovers out.
- The fault as it came in: Zephyr's fault handlers clear CFSR, MMARVALID and BFARVALID with it, before the hook runs, so `__wrap_z_arm_fault()` (linked with `--wrap=z_arm_fault`, as the Memfault SDK's `MEMFAULT_CACHE_FAULT_REGS`) keeps CFSR, MMFAR and BFAR first. The class of a CPU fault is Zephyr's reason (`K_ERR_ARM_MEM/BUS/USAGE/SECURE_*`, checked against Zephyr's numbers, `SIMPLIFIED_EXCEPTION_CODES` off), so a fault that escalated to a hard fault keeps its class; IPSR counts only for a fault with none. A bus fault, a SecureFault or the SPU's interrupt is TF-M's to take first: NCS's callback passes it on without `z_arm_fault()`, and the vector and registers come from TF-M's copy (`tfm_ns_fault_get_context()`). A secure fault is the new reason 11, with SFSR and SFAR in place of CFSR and the address.
- An unsent record is kept: a crash takes the record's place only once AWS IoT has acknowledged the one before; until then it counts itself in it as lost (at most 255, sent as `"lost"` every time, 0 too, since AWS IoT merges an update into the shadow key by key), so a crash loop before the board reaches the cloud sends its first crash and how many came after. The diary's report sends the record as `"crash"` in the shadow on every connection, in its 480-byte buffer; a record not yet sent waits for the PUBACK (`cloud_shadow_report_acked()`, 5 s at most, once per crash) and is marked sent only then.
- Build checks: the bootloader's build stops if MCUboot would clear the record (`MCUBOOT_CLEANUP_RAM`) or its heap's end marker came within 64 bytes of it, and the application's if the record's region is anywhere but `crash_record_region.cmake`'s, or if an image without Memfault has lost the crash record or the heartbeat line because an option they depend on changed.
- The heartbeat line (`src/own/heartbeat_line.c`, `src/own/own_heartbeat.c`, `CONFIG_APP_OWN_HEARTBEAT`): the calls of `mflt.h` count the links' time up, Wi-Fi drops, MQTT reconnects, reports (from 1.20.4 the light heartbeats among them, one every 5 s) and updates; every hour (`CONFIG_APP_OWN_HEARTBEAT_SECONDS`) they, the signal (empty when `net_rssi()` could not read it; only -127 to -1 dBm is sent), CPU since the last heartbeat (the cycles not spent idle, from the kernel's run-time statistics, which `prj.conf` asks for; the POSIX API had them on already), the system work queue's least free stack, the supply and USB power and the stuck count go to the board log with the tag `metrics` (a new source in `cloud_events.c`) as `1 <values>`, the same 17 by position as before, empty where there is none (Memfault chunk retries). The line takes no count of the board log's lost lines, which the next line says, and no network name is taken out of it, since a network named with digits only would turn its values into words. An update counts with its outcome, after its restart, not at its start, whose count that restart lost. The `memfault` command sends one at once. The supply readings moved from `mflt.c` to `src/own/supply.c`.
- Memfault is opt-in: `scripts/firmware/build.sh --memfault` (`SB_CONFIG_APP_MEMFAULT`) adds `memfault.conf`, the SDK's settings that were in `prj.conf`, and `memfault.overlay`, its reboot reason and coredump regions, for the course's demonstration. That image is 1.20.4's build with Memfault, without our own record and line, and its `binaries/*.json` record says `"memfault": true` (`tools/check_image.py` warns that it is no release for the fleet). Without it the application's RAM runs to 0x2006ff7c: the 4 KiB of Memfault's regions are its own again (RAM only, the flash layout is unchanged). A board on the default build sends Memfault nothing, so a staged rollout's health gate and the alerts for a new Memfault issue, a crash loop and low supply voltage, which read Memfault, see nothing of it: they do not read our own record and line yet (stage 5 of `docs/own-observability.md`).
- Flash and RAM (`tools/memory_budget.py`, on `main`'s 1.20.4, local CI's check builds and the same with `--memfault`): the default build leaves 45,606 bytes of flash and 9,720 of RAM free in the application, against 32,554 and 1,844 for `main`'s default build with Memfault (as 1.20.4's entry measured it), 13,052 and 7,876 more. The Pi build (`--pi`) leaves 55,526 and 10,340, against 42,354 and 2,448 for 1.20.4, 13,172 and 7,892 more, and the build without Bluetooth 133,790 and 42,628, against 120,778 and 34,920, 13,012 and 7,708 more. The floors hold and are not changed: 32,512 and 900 for the default build, 41,984 and 2,048 for the Pi build, 120,320 and 32,768 without Bluetooth. The `--memfault` build, 1.20.4's image with Memfault, leaves 32,586 and 1,844: 32 bytes of flash more than `main`'s default build and the same RAM, and 74 bytes of flash above the default build's floor, which no local CI job checks for it (on 1.19.7 it was 16 bytes of flash under that version's own image, from how LTO laid out `on_tick()` and `golden_promote_on_job()`). The crash record's `CONFIG_EXTRA_EXCEPTION_INFO` would have turned on Zephyr's stack walker (`CONFIG_ARCH_STACKWALK`) and its 23 KB of unwind tables: it is off, as the SDK had it. Design and sizes: `docs/memfault.md`, "Our own crash record and heartbeat".
- Host tests: `crash_record_tests` (35,836 checks: why it crashed, Zephyr's classes and TF-M's vectors, TF-M's copy, an unsent record kept, an assert's site, the boot's number, where the frame is and the stack pointer before it), `own_crash_tests` (120, the hook and the wrapper, with the board's memory mapped onto the test's own: the registers as the fault came in, TF-M's copy, a crash loop, a thread three calls deep, an interrupt, the end of RAM, the first record kept through a fault in the panic path, two asserts at two pcs), `boot_diary_tests` (69, new: the record sent after the diary and marked sent only on its acknowledgement, a crash from before `main()` numbered), `own_heartbeat_tests` (30), `heartbeat_line_tests` (33), and the `metrics` line in `cloud_events_tests`.
- The heartbeat line (`src/own/heartbeat_line.c`, `src/own/own_heartbeat.c`, `CONFIG_APP_OWN_HEARTBEAT`): the calls of `mflt.h` count the links' time up, Wi-Fi drops, MQTT reconnects, reports, updates; every hour (`CONFIG_APP_OWN_HEARTBEAT_SECONDS`) they, the signal (empty when `net_rssi()` could not read it; only -127 to -1 dBm is sent), the system work queue's least free stack, the supply and USB power and the stuck count go to the board log with the tag `metrics` (a new source in `cloud_events.c`) as `1 <values>`, the same 17 by position as before, empty where there is none (CPU, Memfault chunk retries). The `memfault` command sends one at once. The supply readings moved from `mflt.c` to `src/own/supply.c`.
- Memfault is opt-in: `scripts/firmware/build.sh --memfault` (`SB_CONFIG_APP_MEMFAULT`) adds `memfault.conf`, the SDK's settings that were in `prj.conf`, and `memfault.overlay`, its reboot reason and coredump regions, for the course's demonstration. That image is 1.19.3's Memfault build, without our own record and line. Without it the application's RAM runs to 0x2006ff80: the 4 KiB of Memfault's regions are its own again (RAM only, the flash layout is unchanged).
- Flash and RAM (`tools/memory_budget.py`): the default build leaves 51,622 bytes of flash and 8,828 of RAM free in the application, against 38,178 and 932 for 1.19.3 with Memfault; with `--memfault` it is 38,178 and 932 again. The crash record's `CONFIG_EXTRA_EXCEPTION_INFO` would have turned on Zephyr's stack walker (`CONFIG_ARCH_STACKWALK`) and its 23 KB of unwind tables: it is off, as the SDK had it. Design and sizes: `docs/memfault.md`, "Our own crash record and heartbeat".
- Host tests: `crash_record_tests` (3,185 checks: why it crashed, an assert's site, the boot's number, where the frame is and the stack pointer before it), `own_crash_tests` (54, the hook itself: the first record kept through a fault in the panic path, two asserts at two pcs), `own_heartbeat_tests` (21), `heartbeat_line_tests` (33), and the `metrics` line in `cloud_events_tests`.
`TEST_FAULT|USAGE` or `TEST_FAULT|BUS` on the serial console makes a real CPU fault on purpose, in an image with our own crash record, to try the record on a board.

## 1.22.3

The same code as 1.20.4 under a newer number, for trying the over-the-air demo: the third of three (1.22.1, 1.22.2, 1.22.3). Deploy them in that order: a board takes no version older than the one it runs.

## 1.22.2

The same code as 1.20.4 under a newer number, for trying the over-the-air demo: the second of three (1.22.1, 1.22.2, 1.22.3). Deploy them in that order: a board takes no version older than the one it runs.

## 1.22.1

The same code as 1.20.4 under a newer number, for trying the over-the-air demo: the first of three (1.22.1, 1.22.2, 1.22.3). Deploy them in that order: a board takes no version older than the one it runs.

Built as 1.20.4's release was, for an nRF7002 DK wired to a Raspberry Pi (`scripts/firmware/build.sh --pi`), from main with only `firmware/app/VERSION` changed (PR #472). As with 1.7.5 to 1.7.9, nothing else is in them. They were numbered after 1.22.0, which the open PR #469 held then; #469 took 1.22.4 when its board test came, and the next demo builds are 1.22.5 to 1.22.7.

## 1.20.4

The board tells the console it is there every 5 seconds, not every 30: its uptime alone between its full reports, which say the pace ("beat": 5). A console that reads it (PR #460) shows a board that lost power or Wi-Fi as offline in about 15 seconds, not 90. Six times the shadow updates, and a link that stalls for half a minute now ends the connection for about a minute. Pi build (build.sh --pi), for boards wired to a Raspberry Pi.

`CONFIG_APP_BEAT_INTERVAL_SECONDS` (default 5, 0 to 60, 0 turns it off) and `publish_beat()` in `src/main.c`, in every
build. While the cloud is connected, when that many seconds have passed since the last message that carried the uptime,
the board sends a shadow update whose reported state is `{"uptime":<seconds since boot>}` and nothing else, through
`cloud_shadow_report()` as the report goes. A report carries the uptime too and starts the count again, whether or not
it gets out, so five light heartbeats go between two reports. Offline nothing is sent, and one that does not get out is
not tried again every second. The count goes by the uptime and not by ticks: a main loop that was held up sends at the
first tick it gets to. With a pace that is not below the report's 30 s no light heartbeat is due before the next
report, so one goes only when a report is late, and the report says the pace all the same. The option's value is
written into the report as it was typed, so the build stops if it has a sign or a leading zero (`+5`, `05`), which
Kconfig hands on as they are and which would be no JSON.

The report itself is as it was, every 30 s and at once on a change, with one member more: `"beat":5`, just before
`"uptime"`, in a build with the light heartbeat on. The console goes by it: a board whose last report said `"beat": N`,
and which is not updating, is online while its uptime's stamp is under 2 x N + 3 seconds old (13 s for 5, never more
than 90 s, and never less than 13 s: the console counts a pace under 5 as 5); a board that does not say it, the
golden image and a board that is updating (`downloading`, `verifying` or, over Bluetooth, `bluetooth`) keep 90 s,
and `rebooting` keeps 240 s. A board on this firmware with a
console that does not read `beat` yet is online and offline as before, by the 90 s.

A link that stalls costs more than it did, and that is the firmware's doing, whatever the console reads. TCP on the
board ends a connection 15 to 23 s after the first segment that got no answer (it goes again after 0.2 to 0.3 s, then
after half as long again each time, nine times: `CONFIG_NET_TCP_RETRY_COUNT`), and the main loop then waits 30 s
(`CONFIG_APP_CLOUD_RETRY_SECONDS`) before it connects again, with a new TLS handshake. With something sent every 5 s
such a segment is at most 5.5 s into a stall: one of over 28.5 s always ends the connection, one of under 15 s never
does, and the board is then away for about a minute. Up to 1.20.3 a stall that fell between two reports went unnoticed,
and only one of over 53 s was sure to end the connection. That is from the SDK's source (`subsys/net/ip/tcp.c`) and the
build's `.config`, not timed on a board; neither setting is changed here.

Where a light heartbeat can be late, and what it costs in messages: [`README.md`](README.md#the-light-heartbeat) and
[`docs/aws-iot.md`](../docs/aws-iot.md#the-light-heartbeat). Each one is a shadow update, 17,280 a day per board
instead of 2,880, and each passes the events rule to the recorder, which writes a sample for it only in a console before 2.31.26 (#460).

Memory, with every floor in `tools/memory_budgets.json` as it was. The default build (a check build of this version):
the application has 32,554 bytes of flash and 1,844 bytes of RAM free, against floors of 32,512 and 900; the light
heartbeat takes 136 bytes of flash and 8 of RAM there, and leaves 42 bytes above the flash floor. The Pi build (this
image, signed): 42,354 bytes of flash and 2,448 bytes of RAM free, against floors of 41,984 and 2,048; 120 bytes of
flash, and no RAM. The build without Bluetooth (a check build): 120,778 and 34,920 free, against floors of 120,320 and
32,768. TF-M and MCUboot are unchanged.

Host tests: `test_app.c` counts the light heartbeats apart from the reports, so every test of the report's schedule
runs unchanged with the heartbeat on; eight new tests are the heartbeat's own at the board's 5 s, a report that fails
among them; `app_no_beat_tests` is the file built with the option at 0, and `app_beat_1_tests`, `app_beat_10_tests`,
`app_beat_30_tests` and `app_beat_60_tests` at those paces; and `beat_pace_as_typed` holds that a pace written as `05`,
`010` or `+5` stops the build. Not yet run on a board, and not uploaded to the console.

## 1.20.3

Pi build only (build.sh --pi): the board wired to a Raspberry Pi has Bluetooth again, for pairing only. Hold Button 1 for 5 seconds and a phone can pair with the board's passkey and read its status and hardware id, so customer QR pairing works on the same image that updates the Pi. It takes no firmware over Bluetooth: firmware and Pi updates still come from the cloud.

`CONFIG_APP_BT_PAIR_ONLY` (on with `SB_CONFIG_APP_PI_DELTA` and `SB_CONFIG_APP_BT_OTA` together, `pi_delta_bt.conf`): the
Bluetooth host, the window, the status service, the offline service and the shadow's `btpair` report as in the
standard build, with the same pairing rules (LE Secure Connections only, MITM protected, a 16-byte key, no bonds,
the board's own passkey). MCUmgr, its image group, its SMP service and zcbor are left out, and with them the
upload's bookkeeping in `src/bt/bt_ota.c`: that is where the room comes from. The standard build and the build
without Bluetooth are unchanged.

The network core has to run the Bluetooth controller (`hci_ipc`), as on a board set up from the standard build. A
board whose network core has the LED image says "no controller" when Button 1 is held, until that core is flashed
over the debug port; the application itself still updates over the air.

Memory, Pi build with pairing-only Bluetooth (signed build of 1.20.3): the application has 42,474 bytes of flash
and 2,448 bytes of RAM free, with the system heap at 42,192. The first try with MCUmgr in had 1,002 bytes of flash
free and fitted the RAM only with the heap cut to 24,576, below what Wi-Fi and TLS use. Leaving MCUmgr out gave back
13,704 bytes of flash and 2,912 of RAM; the text and unreachable code dropped in `pi_delta_bt.conf` gave 28,000 bytes
of flash; Mbed TLS's heap went from 81,920 to 75,776 for the RAM of the heap. The Pi build's floors in
`tools/memory_budgets.json` are now 41,984 flash and 2,048 RAM. Not yet run on a board.

## 1.20.2

Pi build only (build.sh --pi): Raspberry Pi OS updates are streamed from the server to the Pi, with no SD card. The board offers the update at once and fetches each piece as the Pi reads it; the Pi checks the file's SHA-256 and signature as before. Pi delta-image jobs, which need the card, are refused as sd_absent. Run on hardware with Pi OS 1.3.0 (kept).

`CONFIG_APP_PI_OS_STREAM` (on in `pi_delta.conf`), `src/pi/pi_stream.c`: the card's sector operations kept in RAM,
with three read-ahead windows of `CONFIG_APP_PI_OS_STREAM_WINDOW` bytes filled by the update's thread over its
kept-alive connection; a FILE_READ that is not here yet is answered "busy" (ERROR 5, state 0). The Pi's
`cranium_fetch.py` waits through up to 600 busy rounds instead of 5. Details and limits:
`docs/pi-os-update.md`, "Streaming, with no SD card".

First built and run on a board as 1.20.1 from `feature/pi-os-stream`, before main's 1.20.1 (customer pairing)
took that number; 1.20.2 is the first build with both.

## 1.20.1

The customer's phone can confirm a QR-selected board over its passkey-authenticated Bluetooth link and check it against the signed-in account's claim. When the Bluetooth window opens, the board reports its temporary advertising name without reporting its stored passkey.

The identity is a read-only characteristic on the offline service and uses the same passkey-protected link as the status. No thing name, passkey or customer data is sent over Bluetooth.

The default build leaves 32,690 bytes of app flash free. Its floor is lowered one 256-byte step to 32,512 for the temporary pairing-name report and cleanup path, leaving 178 bytes above the floor; the RAM and other image floors are unchanged.

## 1.20.0

Raspberry Pi updates and plays, in the build for boards wired to a Pi only (build.sh --pi, no Bluetooth), on Demetrius's Pi message link, not yet tried on hardware: the Pi's image kept on an SD card and updated with only the blocks that changed, the Pi's own A/B updates with tryboot offered to it over the link, and each track it plays sent to the cloud. The default build is unchanged.

All of it is on PR #58, on top of Demetrius's message link (`src/pi/pi_frame.*`, `pi_rx.*`, `pi_link.*`,
`pi/cranium_link.py`), which it uses as it is: none of his lines is changed, our code sits beside his under
`CONFIG_APP_PI_DELTA` and `CONFIG_APP_PI_PLAYS`, and where the two disagreed ours was made to match his (below).

**Delta updates.** Design and protocol: `docs/pi-delta-update.md`. A `"op": "pi_delta"` job names one package (`tools/pi_image.py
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
work runs on a queue of its own, as a READ waits for the SD card (150 ms at most, then a retryable ERROR 5, so READY is
back within the 0.5 s `pi/cranium_link.py` waits). `tools/pi_delta_sim.py` is the protocol's executable
contract for the Pi's side. The Pi's own program is not part of this.

The card in the shadow: a Pi build's heartbeat carries its SD card after the uptime, in the same report, as
`"pi":{"card","version","generation","step","done","total"}` (`pi_delta_report()`), which the console (#285) needs
before it offers a board a Pi image: it counts the card only when it comes with the uptime. `card` is `empty`, `ready`,
`updating` or `no_card`; a version that is not one of the manifest's characters is reported as `""`, so nothing from a
card can break the JSON; `done` is never more than `total`. The report takes the card's lock, waiting 500 ms at most; a
card that stays busy (a failing one) leaves `pi` out of that heartbeat rather than hold up the main loop. In a Pi build
the card's report is at most 306 bytes (`PI_DELTA_REPORT_MAX`), the heartbeat's buffer 711 (`REPORT_MAX`) and the
shadow document 736 (`CLOUD_REPORTED_MAX` 713 of it, which a `BUILD_ASSERT` checks the heartbeat against); other builds
report exactly as before. Details: `docs/pi-delta-update.md`, "The card in the shadow".

**The Pi's own A/B updates with tryboot** (Demetrius's design, `docs/pi-tryboot.md` on `feature/tryboot`). Design and
contract for the Pi's `cranium-update fetch`: `docs/pi-os-update.md`. On the same card, thread, range downloader and
link. The job, `{"op":"pi_os","v":1,"pi":{"version","from","size","sha256","url"}}`, names the tar that
`cranium_ota.py make` writes; the board never looks inside it, and refuses at once a version his `version_key()` would
not take (whole numbers between dots). It goes into a file area at the end of the card (header copies in sectors 2050
and 2051, which the delta layout never writes), past the mirror's images. The header counts the file every 64 sectors,
so a power cut costs at most 32 KiB; the file is offered only once it hashes right off the card, and only while its job
waits for the Pi. Three requests on the link, the three phase 2 asks for, answered in the next transfer like every
other: FILE_INFO (`0x20`), FILE_READ (`0x21`, 480 bytes a frame) and RESULT (`0x22`: applied, confirmed, rolled back,
refused, with a reason, kept on the card so a restart loses nothing; the reason cleaned and cut with #58's own
`pi_rx_clean_text()` and `pi_rx_text_cut()`). What the Pi runs comes as a message, as phase 2 asks: the line
`cranium-update status` prints, with `"t":"os"` first (the type's name is the Pi side's to pick). The job reports the
download, "offered", "fetched" (bytes the Pi has read) and "applied", and ends SUCCEEDED when the Pi confirms the
update (or says it runs that version off trial), FAILED when it refuses or rolls it back, with its reason. The
heartbeat's `pi` gains `os`: the Pi's version, slot and last result, and the file's state, result and progress. The
Pi counts as on trial only while the slot it runs is not its default one, as `cranium-update status` says `trial` for
the whole boot that tryboot started. The Pi takes the next offer in that same boot once `confirm` has kept the slot,
and none while a trial is undecided, as his `apply` refuses then. The update file waits on the SD card.

**Plays** (`CONFIG_APP_PI_PLAYS`: on in the Pi build, `pi_delta.conf`; off in the default build, whose `[PI]` lines stay
on the serial console as `docs/pi-link.md` says). Each `np` the Pi reports goes to the cloud as
`{"v":1,"type":"play","ageS":<s>,"np":<the np as it came>}` on `cranium/<thing>/session` at QoS 0, at most one every
`CONFIG_APP_PI_PLAYS_INTERVAL_SECONDS` (5), for the console's Plays card and the customer site's Mixes (console 2.29.0).
The play keeps the `np` whole, up to 255 bytes, in a buffer of its own beside #58's `last_np`, cut on a character with
his `pi_rx_text_cut()`; `pi_link_plays_on_tick()` sends it from the main loop while the cloud is connected
(`session_format_play()`, in place in one 305-byte buffer on the main loop's stack). The board does not parse the
`np`; it has no clock, so `ageS` says how long ago it came in. An `np` replaced before it went, or longer than 255
bytes, counts as skipped; `STATUS|pi` says `pi plays  <n> sent, <n> skipped, <n> failed`.

**Matching #58.** `pi_frame.h`, `pi_link.c`, `docs/pi-link.md`, `firmware/README.md` and `src/README.md` keep his lines
byte for byte; ours are beside them (`#if` branches, new comment blocks, new paragraphs and rows). His Makefile line 44
is left as he wrote it: our host tests are a prerequisite-only `test:` line of their own. Nothing under `.github/`
changes: the Pi build's floors are named as coming in `test_memory_budget.py`. The answers are built in place, the
same bytes as his `pi_frame_encode()` (checked for every answer in `test_pi_delta.c`). `tools/pi_delta_sim.py` and
`tools/pi_os_sim.py` use his `pi/cranium_link.py` (frames and `Link`) and, when it loads, his `cranium_ota.py`
(`version_key()`), and the reasons in RESULT are his `UpdateError` texts.

Tests: `firmware/tests/host/test_pi_delta.c`, `test_pi_os.c`, `test_pi_delta_ota.c`, `test_pi_rx_frames.c` (with and
without this), `test_sessions.c` (the play) and `test_app.c` built as a Pi build (`app_pi_tests`), beside #58's
`test_pi_rx.c`; `firmware/tests/hil/test_pi_delta.py`, `test_pi_os.py` and `test_pi_os_tryboot.py` (the board's C code
on the host, against packages the tools signed and against the Pi's own `cranium_ota.py` and `cranium_link.py`).
Memory (local builds, 2026-11-29): the default build has 33,194 bytes of flash and 1,860 of RAM free, #58's head alone
33,178 and 1,860, so it pays nothing, and #58's floors (32,768 / 900) are unchanged. A `--pi` build has 90,170 of
flash and 18,128 of RAM free; its floors in `tools/memory_budgets.json` (`Pi delta updates`, a build only this work
makes) are proposed at 90,112 and 17,920, lowering a floor being the owner's call: details in
`docs/pi-os-update.md`, "Memory".

## 1.19.7

STATUS with a section the board does not have, such as STATUS|nothing, now lists the board's sections in a buffer as long as HELP's row and never writes past it. Up to 1.19.6, one section more than an nRF7002 DK with the Raspberry Pi link has would have written past it on the serial console's stack; no board has that many yet. Nothing else changes on the board; not yet tried on a board.

`src/console_cmd.c`: `cmd_status()` put that list together in `char names[48]` with `strcat()` and no bound. On the
nRF7002 DK it takes 41 characters, 44 with the Pi link's ` pi` (#58), and one more section of three letters or more
would have written past it (review of #403, which saw it under the address sanitizer). It is now `HELP_OPTIONAL_MAX`
+ 1 bytes, 80, filled with a bounded `snprintk()`: never longer than STATUS's arguments in HELP, which put ` or `
where the list has a space, and cut short rather than overrun if a section were ever left out of HELP. STATUS's
usage is built from pieces, one for each section only some boards have (`STATUS_BLUETOOTH`, then the Pi link's), so
a board with several of them has them all in its one row instead of an `#if`/`#elif` row for each combination, and a
`BUILD_ASSERT` makes every build check that HELP shows it whole. Tests: `console_more_sections_tests` builds
`test_console_bt_offline.c` again with two sections more than the nRF7002 DK has (` pi diag`, 49 characters), and every
check there runs with them under the address sanitizer, with a new one that STATUS|nothing names each section whole.
With `names[48]` and `strcat()` back, that build stops at `stack-buffer-overflow ... WRITE of size 5 ... in strcat`
in `cmd_status()`; with 48 bytes and the bounded write, 3 of its 205 checks fail (the list cut to ` pi di`); with the
extra piece left out of the usage, 1 fails (HELP against STATUS); with 25 more characters in `STATUS_BLUETOOTH` the
build stops at the `BUILD_ASSERT`. 1.19.6's note above says what it does without backticks, and that no build has
lost the row's end so far (review of #403).

Memory (nRF7002 DK, default, `tools/memory_budget.py`): the application has 37,986 bytes of flash free, 16 more than
1.19.6, and 932 of RAM, as on 1.19.6 (the list's 32 more bytes are on the console thread's stack while STATUS
runs), against floors of 37,888 and 900; TF-M has 552 bytes of flash free, MCUboot 12,484 and the network core
128,912, none of which this changes.

## 1.19.6

HELP on the nRF7002 DK has room for one more STATUS section, so a later release with the Raspberry Pi link can show its pi section there in full. Nothing else changes on the board; not yet tried on a board.

`src/console_cmd.c`: HELP puts a row's optional arguments together as `[<...>]` in `HELP_OPTIONAL_MAX` + 1 bytes,
80, instead of 64. STATUS's on the nRF7002 DK take 59 characters; with the Pi link's ` or pi` they take 65, and the
last two, `>]`, would be lost. A comment at STATUS's two rows says that a section only some boards have goes into each
row whose board has it: every nRF7002 DK has the passkey, so not into an `#elif` after the first row (review of
#366). Test: `console_bt_offline_tests`, which now includes `console_cmd.c`, checks that every row of HELP has its
arguments whole as the nRF7002 DK ships, and puts STATUS's row with ` or pi` added through `help_row()`; with 64
bytes that check fails.

`src/ota/golden_promote.h`, comments only (review of #378): what is not sealed is a promotion whose cancellation AWS
IoT has applied by the last look, and `golden_promote_on_tick()` also does the restart after the hand-over. Tests:
`test_golden_promote.c` is also built with `CONFIG_APP_BT_OTA`, as the nRF7002 DK ships (`golden_promote_bt_tests`,
with stubs of the three calls `ota.c` makes into `bt_ota.c`), with two cases through `ota.c`'s own `ota_bt_enter()`
and `ota_bt_leave()`: a Bluetooth window opened 10 s after the IN_PROGRESS answer holds the last look off until 20
idle seconds after it closes, and nothing listed during it or at its close counts as the look; a window opened right
after the hand-over holds the restart until it closes. With `ota.c` telling `golden_promote.c` that every tick is
idle, 12 of that build's 120 checks fail, while the build without Bluetooth passes all of its 93.

Memory (nRF7002 DK, default): the application has 37,970 bytes of flash and 932 of RAM free, as on 1.19.5 (the
wider buffer is on the console thread's stack, 16 bytes more there), against floors of 37,888 and 900; TF-M, the
network core and MCUboot unchanged.

## 1.19.5

A golden image promotion that is cancelled after the board took it is no longer sealed (#345): the board writes the record for the bootloader only after it has looked at the job once more, 20 s after answering it IN_PROGRESS, and only if the job is still in progress. A revoke now stops a promotion a board has already taken, if AWS IoT has applied the cancellation by that look.

Up to 1.19.4 `src/ota/golden_promote.c` wrote the record into the request sector as it answered the job IN_PROGRESS,
and restarted 10 s later; the bootloader seals whatever that sector holds at the start, so a cancellation in between
changed nothing. Now the job is answered IN_PROGRESS with `"step":"settling"` and nothing is written. After
`LAST_LOOK_SECONDS` (20) with no update and no Bluetooth session the board asks for the next job, as an update does
before its restart (`ota.c`, `SETTLE_SECONDS`), and asks again every 20 s until it gets an answer. Listed and still in
progress: the record goes into the request sector and the board restarts within a second. Listed as queued (the
IN_PROGRESS answer was lost): answered again, and the wait starts again. Anything else, or nothing: the promotion is
withdrawn, nothing is written, and an update listed instead goes ahead. A listing that arrives before the look, or
during a Bluetooth session, counts for nothing. A restart before the look seals nothing: the job is listed in progress
again and taken afresh. What is left is the time from the look to the restart, as for an update; AWS IoT applies a
forced cancellation 5 to 15 s after it is asked for, so a revoke has to come about that long before the look. A
promotion that is sealed is answered SUCCEEDED with `"step":"sealed"`.

`ota.c` no longer closes a promotion it has only taken, so that the look's answer gets through, and hands every
listing to `golden_promote.c` while one waits (`golden_promote_on_job()` now says whether its answer ended the job).
Memory (nRF7002 DK, default): the application has 37,970 bytes of flash and 932 of RAM free (38,146 and 932 on
1.19.4), so this takes 176 bytes of flash and no RAM; every floor holds. Tests:
`firmware/tests/host/test_golden_promote.c` (the real `ota.c` and `golden_promote.c` on a fake of the two golden
sectors; on 1.19.4's code 44 of its 93 checks fail), and a simulated-board run with a scenario of a revoke after the
board took the promotion, `test_a_revoke_after_the_board_took_the_promotion_stops_it_345` (a local patch when this
merged; the board simulator's pull request, #379, adds it to `firmware/tests/host/sim/test_board_sim.py`).

## 1.19.4

HELP on the nRF7002 DK lists every section STATUS can show: device, wifi, cloud, certs, bluetooth and update. It listed only device, bluetooth and update, the nRF5340 DK's list, ever since offline mode brought the board's own passkey with it. Nothing else changes; not yet tried on a board.

`src/console_cmd.c`: STATUS's usage under `CONFIG_APP_BT_STATIC_PASSKEY` gives the sections in the order of
`status_sections` (#327, from the review of #314). Test: `console_bt_offline_tests` reads HELP, built the way the
nRF7002 DK ships, and checks that `BT_PASSKEY` and `BT_OFFLINE` are listed and that STATUS's arguments are exactly
the sections STATUS itself names, `certs` and `bluetooth` among them; without the fix it fails.

Memory (nRF7002 DK, default): application 38,146 bytes of flash and 932 of RAM free (38,178 and 932 in 1.19.3, so the
longer usage costs 32 bytes of flash), against floors of 37,888 and 900; TF-M, the network core and MCUboot unchanged.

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

Offline Bluetooth mode, as 1.19.0, together with listening sessions (1.18.0): 1.19.0 was built and uploaded from a source that did not have 1.18.0 yet, so this build, from the same source on top of 1.18.0, takes the next number. The phone and Mac apps show offline mode on the console's Offline page from console 2.27.0. On 2026-11-11 the owner's board took it over the air (#205), and the iPhone app paired with it and read the Offline status card.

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
