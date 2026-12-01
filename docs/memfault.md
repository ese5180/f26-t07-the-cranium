# Memfault: crashes, reboots and fleet metrics, over AWS IoT

Course manual 3.11, from firmware 1.14.0 and console 2.1.0. AWS IoT stays the board's only cloud connection, and the
console (or the phone app over Bluetooth) its only way to be updated: Memfault gets a copy of what the board knows about
itself, through AWS. The Memfault project is the team's, in nRF Cloud. The first deployment was console 2.1.0, with the
project key in its secret, and a board on 1.14.0: its first chunks reached Memfault on 2026-11-05. The console deployed now
is in [`versions.md`](versions.md). What has been shown and what
has not: [What has run](#what-has-run).

**From firmware 1.22.0 Memfault is opt-in.** The default build has no Memfault SDK: the board's side is ours, a crash
record and an hourly heartbeat line of its own ([Our own crash record and heartbeat](#our-own-crash-record-and-heartbeat)),
and it takes less flash than the SDK did. Everything below this paragraph, up to that section, describes a build with
Memfault, for the course's 3.11 demonstration: `scripts/firmware/build.sh --memfault`, which adds
`firmware/app/memfault.conf` and `firmware/app/memfault.overlay` (`SB_CONFIG_APP_MEMFAULT`). The cloud's side of it,
the forwarder, is unchanged and serves only boards built that way.

## How it works

```text
board (Memfault SDK 1.40.0)                       AWS                                    Memfault
  coredump, reboot reason, heartbeat,   MQTT     IoT rule MemfaultRule      HTTPS
  trace events -> chunks of <= 400 B  -------->  cranium/+/memfault  ---->  MemfaultFn  -------->  chunks API
                                       QoS 0     (binary, base64 to the     posts the chunk with
  waits for the answer, then the next  <-------  function)                  the project key from
                                       commands   memfault_ack, seq <n>     Secrets Manager
```

- **The board never talks to Memfault.** It has no HTTP client for it, opens no third TLS session (RAM is short) and
  carries no project key: the image could not leak one. The SDK's chunks go on the board's own AWS IoT connection.
- **One chunk at a time, in order.** `src/mflt/mflt_link.c` takes a chunk from the SDK's packetizer, publishes it on
  `cranium/<thing>/memfault` and waits for the cloud's answer, `{"id": "...", "cmd": "memfault_ack", "seq": <n>}` on
  the board's commands topic, before it takes the next. No answer in 20 s: the same chunk goes again after 30 s, and
  the wait doubles with every chunk that gets none, up to an hour; an answer sets it back and sends the next at once.
- **When.** Whenever the SDK has data and the board is connected: after it starts (the reboot, and a coredump if it
  crashed), after each hourly heartbeat, after a trace event, and at once on the console's Report or the `memfault`
  command. Never while an update downloads or installs, and never while Bluetooth is open.
- **The frame** is byte 1 (its version), the sequence number in 2 bytes, most significant first, and the chunk. The
  number starts at a random value at every boot, so an answer meant for the boot before is not taken for this one's.
- **The function** (`MemfaultFn`, `cloud/api/src/forwarder.mjs`) checks the frame, reads the project key (kept 5
  minutes), posts the chunk to `https://chunks-nrf.memfault.com/api/v0/chunks/<thing>` with `Memfault-Project-Key` and
  `Content-Type: application/octet-stream`, and answers:

  | Memfault says | The function | The board |
  | --- | --- | --- |
  | 2xx | answers, logs `chunk_forwarded` | takes the next chunk |
  | 401 or 403 | logs `chunk_failed`, reason `key_refused`, reads the key again next time, no answer | sends it again later |
  | another 4xx (not 408 or 429) | answers, logs `chunk_refused`: Memfault will never take it | takes the next chunk |
  | 408, 429, 5xx, no answer | logs `chunk_failed`, no answer | sends it again later |
  | (no project key stored) | logs `chunk_dropped`, reason `no_project_key`, no answer | keeps its data, backs off |

  Lambda never retries it (`MemfaultFnInvokeConfig`): the board does. `MemfaultChunksHost` is `chunks-nrf.memfault.com`
  by default, where the nRF Connect SDK's own Memfault port posts an nRF board and where a project made through nRF
  Cloud is served; deploy with `MemfaultChunksHost=chunks.memfault.com` for a project made on memfault.com.
- **The device ID** in Memfault is the AWS thing name (`cranium-<16 hex digits>`), set at boot
  (`CONFIG_MEMFAULT_NCS_DEVICE_ID_RUNTIME`). The software version is the one MCUboot and the shadow say, `1.14.0+0`;
  the software type `app`; the hardware version the board type, `nrf7002dk`.

## What is sent, and what is not

- **Reboots:** the reason of every boot. The hardware's (power-on, pin, watchdog, lockup, software, brownout) and this
  firmware's own, marked before it restarts the board: `FirmwareUpdate` (an update is handed to the bootloader, over the
  internet or Bluetooth), `FirmwareUpdateError` (a new image's trial ran out and the bootloader will revert it),
  `UserReset` (RESET on the serial console), `FactoryReset` (Button 2 held), `StuckWifiSilent`, `StuckNoCloud` and
  `StuckUpdateStall` (`src/stuck.c`). A crash is the SDK's own: HardFault, UsageFault, Assert, KernelPanic and so on.
- **Coredumps** of a crash: the CPU's registers, the stack that crashed (256 bytes), the kernel's state, the MPU, the
  interrupts, and as many other threads (128 bytes of each stack) as fit in 3,968 bytes. Not the data or bss of the
  application, so no Wi-Fi password, key or certificate, none of which is in the application's RAM anyway: they are in
  TF-M.
- **Heartbeat metrics, every hour:** the heap (`Heap_BytesFree`, `memory_pct_max`), the time connected to AWS IoT
  (`connectivity_connected_time`), the shadow reports that got out or not (`sync_successful`, `sync_failure`; from
  1.20.4 the light heartbeats, every 5 s, count among them), the boot
  time, Wi-Fi (`wifi_connected_time_ms`, `wifi_disconnect_count`, `wifi_sta_rssi`, `wifi_primary_channel`),
  `mqtt_reconnect_count`, `ota_attempt_count`, `ota_failure_count`, `ota_refusal_count`, `stuck_restart_count` and
  `memfault_chunk_retry_count`.
- **Power status, from 1.15.0,** in place of a battery's state of charge: the DK has no battery and runs from USB.
  `power_usb_present` is 1 when the USB regulator sees VBUS (`USBREGSTATUS.VBUSDETECT`), and `supply_mv` is the
  supply VDD in mV, one SAADC sample against the internal reference (gain 1/6, 3.6 V full scale), not calibrated, so
  good to a few percent. Both are read when the heartbeat is taken (`src/mflt/mflt.c`), with the nrfx HAL and no driver,
  so they cost no RAM; the USB regulator and the SAADC are non-secure under TF-M.
- **Zephyr's default metrics, from 1.15.0.** `CONFIG_INIT_STACKS=y` turns on what the SDK's Zephyr port collects by
  default: CPU use (`cpu_usage_pct`, `TimerTaskCpuUsage`, `AllTasksCpuUsage`), the free stack of the timer thread
  (`TimerTaskFreeStack`) and the highest stack use of the idle thread and the system work queue
  (`memory_idle_pct_max`, `memory_sysworkq_pct_max`). With the heap, the connection and the boot time above, that is
  the default set. Left out: the TCP/IP counters (`net_bytes_*`, which need `CONFIG_NET_STATISTICS` and RAM for its
  counters), the SDK's Wi-Fi metrics (below), the CPU temperature (the application core has no TEMP peripheral) and
  NCS's per-thread stack metrics (`CONFIG_MEMFAULT_NCS_STACK_METRICS`, which needs the thread analyzer).
- **Trace events, one per update that ends:** `update_succeeded` (with the version), `update_failed`,
  `update_digest_mismatch`, `update_incompatible` (`incompatible_board` or `incompatible_layout`, with what the image
  said), `update_refused` (not newer, too large, a URL that is not allowed, a bad document) and `update_rolled_back`.
  The text is the job's own reason.
- **Never:** a network name, an access point's address or its OUI. The SDK's own Wi-Fi metrics are off
  (`CONFIG_MEMFAULT_METRICS_WIFI=n`) because they send the access point's OUI, which [`fleet.md`](fleet.md) does not let
  a board send anywhere; the four Wi-Fi metrics above are this firmware's, by the same names. No log lines go to
  Memfault (`CONFIG_MEMFAULT_LOGGING_ENABLE` is off): the console's Board log has them.

## On the board

| What | Where |
| --- | --- |
| SDK settings | `firmware/app/memfault.conf` (from 1.22.0; the Memfault block of `prj.conf` before), `firmware/app/Kconfig` (version and hardware defaults), `firmware/app/config/` (the SDK's three configuration files and the reboot reasons) |
| Turning it on | `SB_CONFIG_APP_MEMFAULT` in `firmware/app/Kconfig.sysbuild`, which `sysbuild.cmake` turns into the two files; `scripts/firmware/build.sh --memfault` |
| Chunks over AWS IoT | `src/mflt/mflt_link.c` (no hardware, host-tested) and `src/mflt/mflt.c` (the SDK, the metrics, the reasons) |
| The topic | `cloud_memfault_publish()` in `src/cloud/cloud.c`; a frame of 403 bytes fits the 512-byte MQTT buffer with its topic, which the build checks |
| The commands | `memfault` and `memfault_ack` in `src/cloud/command.c` |
| The reset cause | `src/reset_cause.c` |
| The pinned RAM | `MFLT_REBOOT` and `MFLT_COREDUMP` in `firmware/app/memfault.overlay` (from 1.22.0; the board's overlay before) |

- **The reset cause has one reader.** Zephyr's hwinfo reset cause keeps its bits until they are cleared. Up to 1.13.0
  the console read and cleared it as it started, and the SDK, which reads it later, would have found it empty, so
  every reboot would have looked like a power-on. Now `src/reset_cause.c` reads it as the kernel starts and clears it,
  once, and the console's STATS, the boot diary and Memfault (`CONFIG_MEMFAULT_REBOOT_REASON_GET_CUSTOM`) all take it
  from there. A build without the console clears it too, which nothing did before.
- **What survives a revert.** The coredump and the reboot reason are in RAM that nothing initialises, in two memory
  regions of their own at `0x2006f000` (64 bytes) and `0x2006f040` (3,968 bytes). They are at those addresses in every
  image from 1.14.0, so a crash of a new image on trial is still there when the bootloader has put 1.14.0 back, and
  that image sends it. The application's own RAM is 396 KiB, 4 KiB less than before, and its C library heap, which
  nothing uses, ends below the regions. MCUboot's RAM ends below `0x20006000`; its C library heap runs to `0x20070000`
  and writes an end marker into the last 8 bytes at every boot, which is why the last 64 bytes stay unused. The SDK
  checks what it finds there for its own magic number, so after a board ran an image from before 1.14.0 there is just
  nothing. This is RAM only: the flash layout (`CONFIG_APP_IMAGE_LAYOUT=1`), which `flash_layout.py` checks, is
  unchanged, and 1.14.0 goes over the air.
- **The fault handlers.** The SDK takes faults by wrapping Zephyr's handlers at link time, and the image is built with
  link-time optimisation, which can undo such a wrap. Checked in the ELF of the 1.14.0 build: the fault vectors call
  `__wrap_z_arm_fault`, `k_oops()` goes `z_arm_svc` to `z_do_kernel_oops` to `z_arm_fatal_error` to
  `__wrap_z_fatal_error` to `memfault_fault_handler`, as hardware faults do after `z_arm_fault`, NMI goes through
  `__wrap_z_arm_nmi`, and the kernel starts `main()` through `__wrap_main` (the boot time).
- **TF-M.** A fault in the secure domain, in TF-M, is handled by TF-M and gives no coredump: the board restarts, and
  Memfault sees the reboot with whatever reason the hardware gives. Only the non-secure application is covered.
- **No MCUmgr group.** The SDK adds an SMP group of its own whenever MCUmgr is on, which would read out the project key
  over Bluetooth and break "the image group and no other" (`bt_ota.conf`): it is off, and `src/bt/bt_ota.c` stops a build
  that has it.
- **The device policy.** AWS IoT closes the connection of a board that publishes where its policy does not allow. On a
  cloud that does not allow `cranium/<thing>/memfault` yet, a connection that ends within 5 s of a chunk, before any
  answer came, is counted, and after two the board sends no Memfault data until a restart, with a warning, so that it
  stays connected and updates go on. The trial of a new image is over before the first chunk goes.
- **RAM.** The jobs message is now read where it arrives, on the MQTT library's thread, straight into the one struct
  the update code reads (`cloud.h`; it moved there from `ota.c`), so the 4 KB copy of the message is gone; that thread
  has 512 bytes more stack for it. Thread names are 16 bytes (the SDK turns them on), and the SDK keeps 768 bytes of events
  and tracks 16 threads for a coredump. See [Flash and RAM](#flash-and-ram).

## In AWS

| Resource | What it is |
| --- | --- |
| `DevicePolicy` (`cranium-device`) | A board may publish on its own `cranium/<thing>/memfault`, and on no other board's; never subscribe or receive there |
| `MemfaultRule` | `SELECT encode(*, 'base64') AS frame, topic(2) AS thing, timestamp() AS received FROM 'cranium/+/memfault' WHERE startswith(topic(2), 'cranium-')`, to `MemfaultFn`; what it cannot hand over goes to `/aws/iot/<stack>-memfault-rule-errors` |
| `MemfaultFn` | `cloud/api/src/memfault.mjs`; its log is `/aws/lambda/<stack>-memfault`. Its role may read the one secret and publish on `cranium/cranium-*/commands`, nothing else |
| `MemfaultProjectKey` | The secret `<stack>/memfault-project-key`, made empty by the stack; `cloud/deploy.sh` fills it |
| Parameters | `MemfaultChunksHost`, `MemfaultOrgSlug`, `MemfaultProjectSlug` |
| Outputs | `MemfaultFunctionName`, `MemfaultProjectKeyArn` |

The console's API may only see whether the secret has a value (`secretsmanager:DescribeSecret`), never read it. A
board's page shows a Memfault card: forwarding on, off because no project key is stored, or that the board needs
firmware 1.14.0, with "Open in Memfault" when the slugs are set, and its menu has "Send Memfault data now", the
`memfault` command (release managers; from a phone, after a fresh sign-in, as Report). Follow the function with
`cloud/logs.sh memfault`, and the rule's errors with `cloud/logs.sh memfault-errors`. Neither log ever holds the key
or a chunk's bytes; the rule's error log would hold a chunk that AWS IoT could not deliver, which is board data and no
secret.

## In the console

From console 2.6.0 the console shows what Memfault knows, read on the server from Memfault's REST API
(`https://api.memfault.com/api/v0/organizations/<org>/projects/<project>/...`) with GETs only. The browser never
talks to Memfault, so the page's content security policy is as strict as before.

- **The Crashes page** (`#/memfault`, called Memfault before console 2.28.0): the issues, crashes and other traces grouped by kind, with how many traces on
  how many boards and the versions. An issue's page (`#/memfault/<id>`) shows each trace: the board, the version,
  and for a coredump each thread with its backtrace (function, file and line) and registers, the crashed one first.
  A backtrace needs the build's symbols in Memfault (below).
- **A board's page**, card "In Memfault": its reboots with their reasons (an unexpected one, such as `KernelPanic`
  or `HardwareWatchdog`, marked), its trace events such as `update_succeeded`, and the issues its traces belong to.
- **The routes**, for viewers and release managers, never on record: `GET /api/memfault/issues`,
  `GET /api/memfault/issues/{id}`, `GET /api/devices/{thing}/memfault?hours=1..168` (reboots, the heartbeat metrics
  of every key as series, events, traces, issues) and `GET /api/memfault/fleet` (devices tied to boards, releases
  and whether their symbols are there, reboots of the week by reason, each board's latest metrics, and what Memfault
  could not process, such as missing symbols). A board's device serial is its thing name.
- **Plain words when Memfault cannot be read**: no token stored, the token refused, Memfault limiting requests or
  unreachable. The answer is still 200; the page says which. Answers are kept a minute and failures 15 s, so the
  console never sends Memfault more than a few requests a minute.
- **The token** is the secret `<stack>/memfault-org-token` (output `MemfaultOrgTokenArn`), made empty by the stack;
  only the API function may read it (`secretsmanager:GetSecretValue` on that one secret). `cloud/deploy.sh` stores
  `~/.cranium/memfault_org_token` in it, by its digest and never printed, and the Deploy console workflow does the
  same from the repository secret `MEMFAULT_ORG_TOKEN` when it is set. Memfault's organization auth tokens have a
  project manager's rights and no read-only kind. For the console, a Memfault user with the **Viewer** role is
  safer: store `<that user's e-mail>:<their user API key>` in the file instead, and the console reads as that user,
  who can change nothing.

From console 2.11.0 the console also charts the metrics and shows the fleet:

- **A board's page**, card "Memfault metrics": a chart of each key of the board's hourly heartbeats, over the last
  24 hours or 7 days (one read of the week; the range picks what is drawn). Grouped as Power (`power_usb_present`,
  `supply_mv` in V), Wi-Fi (`wifi_sta_rssi` with the Good and Fair lines, `wifi_primary_channel`, time on Wi-Fi,
  disconnections), CPU (`cpu_usage_pct`, the timer thread's and all threads' cycles), Memory and stacks
  (`Heap_BytesFree`, `memory_pct_max`, the idle thread's and the system work queue's highest stack use,
  `TimerTaskFreeStack`), Connection to the cloud (time connected, `sync_*`, `mqtt_reconnect_count`, chunk retries),
  Restarts and boot (`stuck_restart_count`, `boot_time_ms`) and Updates (`ota_*`). Any other key is drawn under
  Other metrics with its own name, as the board sent it. A board sends whole numbers: a percentage in hundredths
  (the SDK's scale value 100) and times in ms, which the page shows as % and minutes (`memfault-page.js` `METRICS`).
  Heartbeats Memfault could not name, for want of the build's symbols, are counted under the charts.
- **The Crashes page**, under the issues, from `GET /api/memfault/fleet`: the week's reboots by reason with how
  many, on how many boards and their share, an unexpected reason marked with its icon and the word; the software
  versions the boards last ran with how many boards and whether Memfault has their symbols; and a row per board of
  its latest key metrics (USB power, supply, Wi-Fi signal and channel, CPU, free heap, work queue stack, stuck
  restarts) and when it sent them, each board a link to its page.
- **The charts** are the console's own (`telemetry.js` `lineChart`, as on Diagnostics): SVG with custom properties,
  a crosshair readout on the pointer and the arrow keys, and an hourly table under each, so the policy stays as
  strict and the dark theme and phones work as on every page. The list of board cards in
  `apps/shared/pages.json` has "Memfault metrics", which the three apps' parity tests check.

## Symbols and releases

Memfault turns a coredump into a backtrace only with the symbols of the build that crashed, found by its GNU build
ID. `scripts/firmware/build.sh --memfault` runs `tools/memfault_upload.py` after the build, before the console upload:

```sh
memfault upload-mcu-symbols --software-type app --software-version 1.14.0+0 build/app/zephyr/zephyr.elf
memfault upload-ota-payload --hardware-version nrf7002dk --software-type app --software-version 1.14.0+0 \
  build/app/zephyr/zephyr.signed.bin
```

The symbols go with the software type and version as well (0f02652): memfault-cli 1.12 does not find the GNU build ID
in this ELF and refuses symbols with neither. The board reports the same version string. The second command puts the
version in Memfault's releases, as a record: boards are never updated from Memfault. 1.14.0's symbols and release are
there. A test
image, or one built with `--symbols-only`, gets its symbols and no release. Without `~/.cranium/memfault_org_token`,
the organization and project, or the `memfault` command, it says so in one line and does nothing; it never fails a
build. The token goes to the command in its environment, never on its command line, and is never printed.
`scripts/firmware/build.sh --no-upload` uploads nothing: run `python3 -I tools/memfault_upload.py --build build` while `build/`
still holds that image.

## Setting it up

What only the owner can do, in this order. All seven are done for the team's project; they are here for a new project
or a new machine. Never put the project key, the token or the slugs in the repository:

1. **A Memfault project.** Sign in to nRF Cloud and open Memfault from it (or sign up at memfault.com), and make a
   project. Its **project key** is under Project settings. Save it, and nothing else, in
   `~/.cranium/memfault_project_key`, mode 600.
2. **An organization auth token**, for the symbols: Memfault, Admin, Organization Auth Tokens, new token. Save it in
   `~/.cranium/memfault_org_token`, mode 600.
3. **The slugs**, from the address of the project in Memfault (`/organizations/<org>/projects/<project>`), in
   `~/.cranium/memfault.json`, which is not a secret: `{"org": "<org>", "project": "<project>"}`.
4. **The command:** `pip install memfault-cli`.
5. **The cloud first:** on the owner's laptop, `AWS_PROFILE=cranium cloud/deploy.sh`, which reads the files above. (The
   Deploy console workflow, with the project key as the repository secret `MEMFAULT_PROJECT_KEY` and the slugs as the
   repository variables `MEMFAULT_ORG_SLUG` and `MEMFAULT_PROJECT_SLUG`, [docs/ci.md](ci.md#deploying-the-console-from-github-actions),
   is disabled while GitHub Actions is off, since 2026-11-24.) It stores the project key in the secret (by the file's
   SHA-256, so running it again adds no version, and it never prints the key), passes the slugs, and gives the device
   policy the memfault topic. Add `MemfaultChunksHost=chunks.memfault.com` if the project was not made through nRF
   Cloud. Every board needs that policy before it runs 1.14.0; without it the board stops sending after two tries and
   says so.
6. **Commit, then build:** `scripts/firmware/build.sh --memfault` (from 1.22.0 only a build with `--memfault` has the
   SDK; 1.14.0 was built with `--version 1.14.0`). It uploads the image to the console, and the symbols and the release
   to Memfault. No local CI job builds this image (local CI builds the default, no-Bluetooth and Pi configurations, and
   the host tests never compile `src/mflt/mflt.c`), so a change to `mflt.h`, `mflt.c`, `memfault.conf` or the code they
   share can break it, or take it under its floor, while local CI stays green: before the demonstration, build it with
   `--memfault --no-upload` and check it with `python3 -I tools/memory_budget.py --build <its build folder>
   --configuration default`, and its `.config` for `CONFIG_MEMFAULT=y` and no `CONFIG_APP_OWN_CRASH_RECORD`.
7. **Deploy 1.14.0** on the console, as any release: over the air, through AWS IoT Jobs, or send it from the phone app
   over Bluetooth, as was done on 2026-11-05.

## Showing 3.11 on the board

The checkoff, step by step, with what to show on each screen: [`fleet-demo.md`](fleet-demo.md). Run
`scripts/fleet/fleet-check.sh` first; it only reads.

1. **Updates with version information.** Deploy a release with a staged rollout (below). In Memfault each board shows
   its software version, `1.14.0+0`, the reboot before it as `FirmwareUpdate`, and an `update_succeeded` trace event
   once it is confirmed. The release is under Software. The console shows the same job, as before. 1.14.0 is on the
   board already (sent over Bluetooth), and Memfault shows its software version. 1.13.0, which installed it, had no
   Memfault to mark its restart as `FirmwareUpdate`, so the next update, from 1.14.0, is the one to watch end to end.
2. **A coredump.** Build the demonstration, one build number above, with its own build directory, and give Memfault its
   symbols. It is a test image: it is never a GitHub release, and it gets no release in Memfault:

   ```sh
   KIND=crash-demo firmware/tests/hil/build_image.sh 1.14.0 1 build-bench/images/cranium-1.14.0-1.signed.bin \
     -Dapp_CONFIG_APP_CRASH_DEMO=y
   python3 -I tools/memfault_upload.py --build build-bench/build-crash-demo
   scripts/firmware/upload-to-console.sh build-bench/images/cranium-1.14.0-1.signed.bin "Crash demonstration: crashes once"
   ```

   Deploy it to one board. It goes through its trial and is confirmed, and 60 s later it stops with `k_oops()`, once:
   the version it crashed on is kept, so it does not crash again. It restarts, still on that image, and sends the
   coredump. Memfault shows an issue with the backtrace into `crash_demo_on_tick()` in `src/mflt/mflt.c`, and the reboot as
   a kernel panic. Then deploy 1.14.1 or later, an ordinary build, to put the board back.
3. **Critical information in Memfault's cloud.** The reboot reasons, the heartbeat metrics and the update events above.
   "Send Memfault data now" on the board's page (the `memfault` command) takes a heartbeat at once instead of at the
   end of the hour, and it is in Memfault a few seconds later; `cloud/logs.sh memfault` shows each chunk forwarded.
4. **Several issues, then one release that fixes them all: the fault demonstration.** Built from 1.15.0's sources
   with `CONFIG_APP_FAULT_DEMO=y`, as a test image above every board's version (1.14.0+0 and 1.14.3+0) and the 1.14.6 release, and below
   1.15.0, with its symbols for Memfault:

   ```sh
   KIND=fault-demo firmware/tests/hil/build_image.sh 1.14.7 0 build-bench/images/cranium-1.14.7-0.signed.bin \
     -Dapp_CONFIG_APP_FAULT_DEMO=y
   python3 -I tools/memfault_upload.py --build build-bench/build-fault-demo
   scripts/firmware/upload-to-console.sh build-bench/images/cranium-1.14.7-0.signed.bin "Fault demonstration: five faults, one per boot"
   ```

   Deploy it. Each board goes through its trial and confirms the image as usual; no fault comes before the
   confirmation, so MCUboot's trial is never in danger. Then at each boot, once the board has been connected for 60 s
   (`CONFIG_APP_CRASH_DEMO_AFTER_SECONDS`) and Memfault has taken the coredump of the fault before, it faults once,
   each time in a different way, in a function of its own in `src/mflt/mflt.c`, so that each is its own issue in Memfault:

   | Boot after the confirmation | Fault | Memfault shows |
   | --- | --- | --- |
   | 1 | `MEMFAULT_ASSERT` that fails, `fault_demo_assert()` | Assert |
   | 2 | A write to the image's own code in flash, which the MPU forbids, `fault_demo_bad_write()` | MemManage fault (hard fault) |
   | 3 | An undefined instruction (`udf`), `fault_demo_undefined_instruction()` | Usage fault |
   | 4 | Recursion on the main thread until the stack limit register stops it (`CONFIG_BUILTIN_STACK_GUARD`), `fault_demo_recurse()` | Stack overflow (usage fault) |
   | 5 | The main loop hangs; Memfault's software watchdog (15 s) stops it before the hardware watchdog (120 s) would, `fault_demo_hang()` | Software watchdog |

   Which comes next is kept in storage (`STORE_TEST_FAULT`, with the version) and moves on before each fault, so
   each happens once, also if a fault went wrong; after the fifth the board runs normally. Each coredump is kept in
   the RAM that outlives the reset and sent once the board is connected again, so about 1 to 2 minutes pass between
   two faults. The log lines start with `Test image:`, so it can never become a GitHub release, and it gets symbols
   and no release in Memfault. No fault reads secure memory: a fault in TF-M would give no coredump. Then deploy
   **1.15.0**, an ordinary build, to every board at once: it has no fault demonstration, and the issues stop. The
   crash demonstration (`CONFIG_APP_CRASH_DEMO`, step 2) uses the same code with one fault, `k_oops()`; the two cannot
   be on together.
5. **Extra credit: a staged rollout, and A and B.** The console's staged rollouts (console 1.10.0, `fleet.md`) send an
   update to a canary first and to the rest in waves, and stop by themselves when the canary does not confirm; in
   Memfault the versions of the fleet change wave by wave, each board's reboot says `FirmwareUpdate`, and a canary that
   failed its trial shows `FirmwareUpdateError` and `update_rolled_back`. The board runs A and B slots: MCUboot keeps
   the previous image in the second slot and puts it back unless the new one confirms itself, and the coredump and the
   reboot reason of a new image that crashed on trial outlive that revert, so Memfault sees why B was given up.

## What has run

- **Shown, on 2026-11-05** ([`test-results.md`](test-results.md#firmware-1140-over-bluetooth-and-the-first-data-in-memfault)):
  console 2.1.0 deployed with the project key stored; 1.14.0 sent to the board over Bluetooth from the iPhone app,
  confirmed and online; the board's first two chunks posted by the forwarder at 19:32:34 UTC, Memfault answering 202,
  and the board acknowledged; Memfault listing the board with hardware `nrf7002dk` and software `1.14.0+0`. So the
  rule's `encode(*, 'base64')` hands these binary messages over, the function reads the key, and the answers reach the
  board.
- **Not run on a board yet:** the fault demonstration and 1.15.0's power status and default metrics (built and
  host-tested only, 2026-11-09).
- **Not shown yet:** a coredump (it needs the crash demonstration above on the board), and so the coredump surviving a
  reset and a revert and MCUboot leaving the regions alone; the first hourly heartbeat's metrics and their values; a
  staged rollout watched in Memfault; and what Memfault's chunks API answers other than 202.
- A chunk that Memfault got and whose answer was lost goes twice. The SDK deletes a message once its last chunk is
  taken, so a board that restarts after that and before the answer loses that one message.
- A coredump that does not fit 3,968 bytes is cut short at the end: some threads that did not crash are left out.

## Our own crash record and heartbeat

From firmware 1.22.0 (nRF7002 DK; draft, not yet on a board), stage 3 of our own diagnostics
([`own-observability.md`](own-observability.md)): **the default build's, with no Memfault code in it or under it.**
The owner's call (2026-11-28): the board's side is ours, and it takes less flash than Memfault. The default image has
no Memfault SDK at all; it sends, in formats of its own, what the console's own Issues and Vitals need from a crash and
from an hourly heartbeat. A build with `--memfault` has the SDK as before and neither of these.

**The licence.** The SDK's licence (clause 3 of `modules/lib/memfault-firmware-sdk/LICENSE`) allows the SDK only "with
the Memfault services". The default build contains no SDK code, so that question no longer applies to it, and our
cloud reads only our own formats: it keeps no copy of Memfault's chunks and decodes none of them. Only a build with
`--memfault` has the SDK, and it sends what it collects to Memfault, through the forwarder, as before.

| | Crash record | Heartbeat line |
| --- | --- | --- |
| What | Why (a number: hard, MemManage, bus, usage or secure fault, assert, kernel panic or oops, stack overflow, NMI; a CPU fault's class is Zephyr's reason, which it reads from CFSR, or from TF-M's copy, before it clears it, so a fault that escalated to a hard fault keeps its class), the version and the boot diary's boot that crashed, `pc`, `lr`, `sp`, `psr`, CFSR as the fault came in, the fault address when CFSR says one is kept (MMFAR or BFAR; for a secure fault SFSR and SFAR), how many later crashes were lost while it waited to be sent, and up to four return addresses: words of the stack, from `sp` up (64 at most), that point just after a BL or BLX in the image's code. A failed assert's `pc` is where it failed (the return address of its call into `assert_post_action()`), since the exception's own `pc` is the same for every assert: each assert is an issue of its own | 17 values of the hour, counted by this firmware: its length, the time on AWS IoT and on Wi-Fi, Wi-Fi drops, MQTT reconnects, shadow reports sent and not (from 1.20.4 the light heartbeats among them, one every 5 s), the signal, CPU, the system work queue's least free stack, supply mV, USB power, updates that ended, those that failed or rolled back, jobs refused, stuck restarts, (Memfault chunk retries). CPU is the share of cycles not spent idle since the last heartbeat, from Zephyr's run-time statistics, which `prj.conf` asks for (`THREAD_RUNTIME_STATS`, `SCHED_THREAD_USAGE_ALL`). An update counts with its outcome, which comes after its restart: counted at its start, it was lost with that boot's hour. Chunk retries need Memfault, so they are empty in the default build, and so is a signal `net_rssi()` could not read (it answers 0): only -127 to -1 dBm is sent |
| Kept | 60 bytes of RAM that nothing initialises, `CRASH_RECORD` at 0x2006ff7c, right after the application's RAM and 64 bytes below the 8 bytes MCUboot's heap marks at every boot; a magic number, a format and a check, so what an older image left there is never taken for one. A crash takes its place only once AWS IoT has acknowledged the record before it: until then a crash only counts itself in it as lost (at most 255), so the first crash of a loop before the board reaches the cloud is the one that gets there, with how many came after. A fault while one is handled (the log's flush, the restart) goes straight to the restart and leaves it. The bootloader's build stops if MCUboot would clear its RAM (`MCUBOOT_CLEANUP_RAM`) or its heap's marker came within the 64 bytes, and the application's if the region is anywhere else (`firmware/app/crash_record_region.cmake`) | About 90 bytes of counters, the CPU's last cycle counts and a lock in the application's RAM; the values and the line are on the main loop's stack while the line is made |
| Written | In `k_sys_fatal_error_handler()`, Zephyr's fatal error hook, which this firmware defines (`src/own/own_crash.c`; `CONFIG_RESET_ON_FATAL_ERROR` stays off): still in the exception, after Zephyr has logged the registers, for a CPU fault, `k_panic()`, `k_oops()`, a failed `__ASSERT()` (its `assert_post_action()` marks it) and a stack that ran into its limit. By then Zephyr's fault handlers have cleared CFSR, MMARVALID and BFARVALID with it, so `__wrap_z_arm_fault()` (the link's `--wrap=z_arm_fault`, as the Memfault SDK's `MEMFAULT_CACHE_FAULT_REGS`) keeps CFSR, MMFAR and BFAR first. A bus fault, a SecureFault or the SPU's interrupt is TF-M's to take first (`CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING`): NCS's callback passes it on without `z_arm_fault()`, and the registers and the vector come from TF-M's copy (`tfm_ns_fault_get_context()`), as the non-secure reads are zero. `pc` and `lr` come from the copy of the registers Zephyr hands it; `sp`, `psr` as stacked and the stack from the frame where `EXC_RETURN` says it is (`CONFIG_EXTRA_EXCEPTION_INFO`), taken only when its `pc` and `lr` are the copy's (Zephyr's copy rewrites the IPSR bits of its `psr`). A crash before `main()` began the boot diary (a driver's start, a `SYS_INIT`) has boot 0 until the next boot's diary counts that boot and gives the record its number. Then it restarts the board, as the SDK did | The calls of `mflt.h` the firmware already makes (Wi-Fi up and down, AWS IoT connected and lost, a report sent or not, an update ended) count into `src/own/own_heartbeat.c`, on the main loop and the MQTT library's thread, under one lock. Every `CONFIG_APP_OWN_HEARTBEAT_SECONDS` (3,600) of main-loop seconds the line is made, and the counts start again |
| Sent | In the shadow as `crash`, with the boot diary, at every connection (`boot_diary.c`), so a crash whose report was lost goes again; a record not yet sent waits for AWS IoT's acknowledgement (`cloud_shadow_report_acked()`, 5 s at most, on the main loop, once per crash) and is marked sent only then. The cloud makes one event of each crash by its boot, version and pc, and one more when the same record comes again with a higher `lost` (it reached the shadow but the acknowledgement did not reach the board, and more crashes came) | Once an hour, and when the `memfault` command takes one: one board-log line with the tag `metrics` on `cranium/<thing>/events`, which waits in the board log's ring while the board is offline. It takes no count of the board log's lost lines, which the next line says, and no network name is taken out of it: a network named with digits only would turn its values into words |
| Format | `{"crash":{"f":1,"boot":12,"v":18219008,"why":4,"lost":3,"r":[pc,lr,sp,psr,cfsr,far,f0,f1,f2,f3]}}`, numbers in decimal (`v` is major << 24 \| minor << 16 \| revision << 8 \| build: 1.22.0+0; `lost` every time, 0 too, since AWS IoT merges an update into the shadow key by key), a frame not found as 0 | `1 3600000,3597000,3598000,1,1,3,1,-58,312,1024,5012,1,1,2,1,0,`: the format and the values by position, empty where there is none |
| Size | About 125 bytes, 189 at most, per connection | About 75 characters, 160 at most (the board log's longest line; a longer one is not sent) |
| Where | `src/own/crash_record.c`, `src/own/own_crash.c`, `boards/nrf7002dk_nrf5340_cpuapp_ns.overlay` | `src/own/heartbeat_line.c`, `src/own/own_heartbeat.c`, `src/own/supply.c`, `src/cloud/cloud_events.c` (the `metrics` source) |
| Kconfig | `CONFIG_APP_OWN_CRASH_RECORD` (default y, off with Memfault); an image without Memfault that lost it, because an option it depends on changed, stops its build (`firmware/app/CMakeLists.txt`) | `CONFIG_APP_OWN_HEARTBEAT` (default y, off with Memfault; checked the same way), `CONFIG_APP_OWN_HEARTBEAT_SECONDS` |
| Tests | `tests/host/test_crash_record.c`: the layout, the check against every one-bit change and an older image's leftovers, the return addresses, why it crashed (each of Zephyr's classes at both ends, TF-M's vectors), TF-M's copy, an unsent record kept and the lost ones counted, the JSON, an assert's site, the boot's number, where the frame is and the stack pointer before it; `test_own_crash.c`, the hook and the wrapper themselves, with the board's memory mapped onto the test's own: the registers as the fault came in though Zephyr cleared them, a recovered fault leaving nothing, TF-M's copy for a NULL read, a bus fault and the SPU, a crash loop keeping its first crash, a thread three calls deep, an interrupt, nothing read past the end of RAM, the first record kept through a fault in the panic path, two asserts at two pcs; `test_boot_diary.c`: the record sent after the diary, marked sent only on its acknowledgement, and a crash from before `main()` numbered | `tests/host/test_own_heartbeat.c`: what an hour counts, the next hour from zero, reconnects, a Wi-Fi up again keeping its time, the `memfault` command starting the hour again, readings that fail, a signal that could not be read, an update counted after its restart, the CPU since the last heartbeat; `test_heartbeat_line.c`: the order, empty values, signed and unsigned, the longest line; `test_cloud_events.c`: the line goes out as it is, on a network named with digits too, and leaves the count of lost lines to the next line |

No new topic, rule or device policy: the shadow and the board log already go to AWS IoT, and a cloud before console
2.32.0 keeps the crash in the shadow and drops the line (`unknown_tag`). Console 2.32.0 turns the crash into an issue
and the line into the board's hourly metrics (`cloud/api/src/lib/crash.mjs`, `lib/metrics.mjs`): a value out of its
range is left out as unknown, not the whole hour, and chunk retries left empty are unknown. A crash keyed by its pc
on one version stays open: until the console has the release's symbols (#336) the same bug on a later version is
another issue, so no version can show it fixed. A `--memfault` image says so in its `binaries/*.json` record
(`"memfault": true`), and `tools/check_image.py` warns that it is no release for the fleet. The default build has
no Memfault topic: `cranium/<thing>/memfault` and `memfault_ack` are only in a build with Memfault, and the forwarder,
unchanged, only ever hears from such boards.

**Flash and RAM**, from `tools/memory_budget.py` on `scripts/firmware/build.sh --keep --no-upload --without-key`, and the
same with `--memfault`:

| Build | Application flash free | Application RAM free |
| --- | ---: | ---: |
| `main`'s default build, with Memfault: 1.20.4 (as its changelog entry measured it) | 32,554 | 1,844 |
| 1.22.0, the default: our own, no Memfault | 45,606 | 9,720 |
| `main`'s Pi build (`--pi`), with Memfault: 1.20.4 | 42,354 | 2,448 |
| 1.22.0 `--pi`: our own, no Memfault | 55,526 | 10,340 |
| `main`'s build without Bluetooth, with Memfault: 1.20.4 | 120,778 | 34,920 |
| 1.22.0 without Bluetooth: our own, no Memfault | 133,790 | 42,628 |
| 1.22.0 with `--memfault`: 1.20.4's image with Memfault | 32,586 | 1,844 |

The default build leaves 13,052 bytes more flash and 7,876 more RAM free than `main`'s, the Pi build 13,172 and 7,892
more, and the build without Bluetooth 13,012 and 7,708 more. Flash: the SDK and
`src/mflt/` are out and our own code is in (748,868 bytes used against 761,920 in the default build), and no unwind tables:
`CONFIG_EXTRA_EXCEPTION_INFO`, which the crash record needs, would turn on Zephyr's stack walker for the fault log
(`CONFIG_ARCH_STACKWALK`) and with it `-funwind-tables`, 23 KB of `.ARM.exidx` and `.ARM.extab`; it is off, as the SDK
has it, since the record finds its return addresses itself. RAM: the application's region is 3,964 bytes larger
(409,468, up to the record, as Memfault's two regions are its own again) and uses 3,912 bytes less (399,748: the SDK's
event storage, its coredump bookkeeping, its metrics and the thread names it turned on). Of our own, the second review
pass added 432 bytes of flash and 36 of RAM: the wrapper of `z_arm_fault()`, TF-M's copy, the record kept until it is
acknowledged (4 bytes more of it), the acknowledged send and CPU from the kernel's statistics. On 1.20.4, with its
light heartbeat and the hourly line's fixes from #461's review, the default build has 168 bytes less flash free than
on 1.20.3, and the same RAM. The `--memfault` build leaves 32,586 and 1,844 free, 32 bytes of flash more than
`main`'s default image and the same RAM, and 74 bytes of flash above the default build's floor, which no local CI job
checks for it (see "Setting it up"; on 1.19.7 it was 16 bytes under `main`'s in flash, as LTO laid out `on_tick()` and
`golden_promote_on_job()` a little differently). The floors in `tools/memory_budgets.json` (32,512 flash and 900 RAM
for the default build, 41,984 and 2,048 for the Pi build, 120,320 and 32,768 without Bluetooth) hold and are not
changed here. MCUboot (12,484 bytes of flash free), TF-M (552 of flash and 12,532 of RAM) and the network core's image
have `main`'s sizes in every build.

**Not yet**: the function names (the release's symbols in our cloud, stage 4), whole coredumps with every thread's
stack (stage 6), and a log ring buffer with a crash. **On a board** (not run yet): a crash, for example a test image with a `k_oops()` (the
crash demonstration, `CONFIG_APP_CRASH_DEMO`, is Memfault's and needs `--memfault`), shows the record in the shadow
after the restart and an issue under Crashes; a heartbeat line
comes an hour after a start, or at once with "Send Memfault data now" (the `memfault` command). To check on a board:
that MCUboot and the golden image leave the 60 bytes at 0x2006ff7c alone; that `__builtin_trap()` is a usage fault
with CFSR `0x10000`; that a NULL read is a bus or secure fault with its status register (CFSR or SFSR) and its
address; that a thread crash three calls deep gives those return addresses and an `sp` in that thread's stack, and a
crash in a `k_timer` callback an `sp` on the interrupt stack, while an `__ASSERT()` there has its `pc` and `lr` but no
`sp` or frames (`z_do_kernel_oops()` hands no MSP); that two crashes before a connection send the first,
with `lost` 1, and the next crash after it reached AWS IoT replaces it; that the hook's reads of the stack and code
never fault, and a fault in the panic path keeps the first record; and that a heartbeat's CPU is plausible (a few
percent when idle). The build's own check: `__wrap_z_arm_fault` is what Zephyr's fault entry calls (`arm-zephyr-eabi-objdump -d zephyr.elf`, in `z_arm_hard_fault` and the others of `fault_s.S`).

## Flash and RAM

The application image of the nRF7002 DK, from `west build` of the same sources before and after Memfault, and the
1.14.0 release, which also has the Bluetooth status (`firmware/CHANGELOG.md`):

| | 1.13.0 sources | With Memfault | 1.14.0 release (da27f3a) |
| --- | --- | --- | --- |
| Flash (application, of 794,474 bytes) | 724,836 bytes (91.2 %) | 740,816 bytes (93.2 %): 15,980 more | 745,168 bytes (93.8 %) |
| Signed image (of a 933,888-byte slot) | 856,082 bytes | 872,061 bytes: 15,979 more | 876,412 bytes: 57,476 left |
| RAM, the application's region | 403,508 of 409,600 bytes: 6,092 free | 403,972 of 405,504 bytes: 1,532 free | 404,284 of 405,504 bytes: 1,220 free |
| RAM for Memfault's two regions | none | 4,032 of 4,096 bytes | 4,032 of 4,096 bytes |

1.15.0, with the power status and Zephyr's default metrics: flash 746,488 of 794,474 bytes (47,986 left), RAM 404,404
of 405,504 bytes (1,100 free), signed image 877,733 bytes. `CONFIG_INIT_STACKS` costs no RAM; that is 120 bytes more
than the 1.14.0 release used.

Memfault costs 4,560 bytes of RAM in all: the 4 KiB of its regions, and 464 bytes more in the application, after the
3,425 bytes that reading the jobs message where it arrives gave back (its 4,097-byte copy, less a copy of the download
URL prefix and 512 bytes more of the MQTT thread's stack). The Bluetooth status takes 312 bytes more. MCUboot, TF-M and
the network core's image are unchanged. The first two columns were measured with `west build` of a copy of
`firmware/`, the way `firmware/tests/hil/build_image.sh` builds, so that neither `firmware/app/VERSION` nor
`binaries/` changed; the third is the release build of `scripts/firmware/build.sh`.
