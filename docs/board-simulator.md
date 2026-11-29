# Board simulator

The nRF7002 DK's own application code on a simulated board and a simulated cloud, with no hardware: to try an update, a rollback or a golden promotion in seconds, to check a change before it reaches a board, and, in the console, to show what a board does. The nRF5340 DK is on ice and is not simulated.

It is modelled on the simulators that some device makers ship with their products: the product's real firmware runs on the build machine or in the browser from a configuration, the main loop is pumped, buttons and LEDs are on a page, and scripts drive the same thing headless.

## What is real and what is simulated

Real: the code that decides, compiled from `firmware/app/src` unchanged.

- `src/ota/ota.c`, `ota_job.c`, `ota_outcome.c`, `image_compat.c`, `image_compat_slot.c`, `version.c`: the update manager, the job parser, the restart outcome, the board-type and layout check
- `src/ota/golden_promote.c`, `src/policy/golden_job_policy.c`, and the bootloader's `golden_record.c` (`golden_promote_decide()`): golden image promotion, on both sides of the restart
- `src/health.c` (the trial's deadline), `src/ui.c` (LED patterns, short and long presses)
- the serial console: `console_cmd.c`, `console_parser.c`, `console_stream.c`, `device.c`, `factory.c`, `identity.c`, on the fake board of `firmware/tests/host/console_fakes.c`, as `console_sim.c` runs it
- built as the nRF7002 DK ships (`sysbuild.conf`, `bt_ota.conf`): with `CONFIG_APP_BT_OTA`, offline mode (`CONFIG_APP_BT_OFFLINE`) and with it the board's own passkey (`CONFIG_APP_BT_STATIC_PASSKEY`), so HELP, STATUS, `BT_PASSKEY` and `BT_OFFLINE|NEW` are the board's. `src/bt/bt_passkey.c` and the policies `bt_ota_policy.c`, `bt_passkey_policy.c` and `bt_offline_policy.c` decide the window, the passkey and when it locks

Simulated, in `firmware/tests/host/sim/`:

| Part | How |
| --- | --- |
| Main loop | `sim_board.c` does what `main.c` does around those modules, in a copy of its own: the 1 s tick, the event queue, the UI state, the buttons (Button 2's factory reset among them), a cloud-up, and the board's side of `cloud.c`'s job flow. `main.c` is not compiled in: it starts threads and the network stack. `test_app.c` tests it, and a change to it gets nothing from a scenario run. |
| Flash and MCUboot | Both slots as bytes. A trial swap sector by sector, the trailer (magic, `image_ok`), confirm, a revert at the next reset, a swap that resumes after a power cut. The hash TLV is checked; the signature is not. |
| Golden image | The two external-flash sectors that `golden_promote.c` writes, and the bootloader's answer through the real `golden_promote_decide()`. A record's signature is not checked: the simulated cloud signs with a marker. |
| Test images | A real MCUboot header, body, protected TLVs (board type 0xa1, layout 0xa2), SHA-256 TLV (`sim_image.c`) |
| Downloader | Copies the release's bytes into the secondary slot at a set rate, with progress, and fails when the link goes |
| Wi-Fi and MQTT | Up or down, joined in a second. No `net.c` or `cloud.c`; what the console shows comes from the fake board |
| Bluetooth | `sim_bt.c`: what `bt_ota.c` and `bt_offline.c` do around the real policy and `bt_passkey.c`, in copies: neither file is compiled in, so a change to either (Button 1's window, `BT_OFFLINE NEW` refused while a window is open) gets nothing from a scenario run. Holding Button 1 opens the window (or says why not), Button 2 or the time closes it, and the protocol's `bluetooth` command is a phone that connects, pairs with a passkey, reads the image list and goes. TF-M's protected storage is one record that a restart and a power cut keep and a factory reset erases. No radio, GATT or MCUmgr: no image comes over Bluetooth, so a window never offers one. |
| Cloud | AWS IoT jobs for one thing (queued, in progress, terminal states, forced cancel, notify-next, update acks, signed URLs) and the shadow, plus the console's rules: deploy, revoke, promote golden (`sim_cloud.c`) |
| Time | Simulated. It moves only when the driver says `run`, so a 300 s trial takes milliseconds. A browser pumps it in real time. |

## Mapping

| The commercial simulator | Ours |
| --- | --- |
| Real firmware compiled to WebAssembly, run from a config, main loop pumped in real time, no hardware | The modules above, native (`make -C firmware/tests/host build/board_sim`) and WebAssembly (`make -C firmware/tests/host wasm`); `run` pumps the loop, and the console's page pumps it in real time or faster |
| Placeholder identities for devices not yet installed | The simulated board's thing name, endpoint and download host are placeholders (`*.sim.invalid`); nothing reaches AWS |
| Radio relay between device harnesses and the base unit | The simulated MQTT link between board and cloud; the radio itself is not simulated |
| A page with the device's controls: buttons with real gestures, LEDs the firmware drives, sensors, scheduled routines now | The console's Simulate page (Developer). Buttons go down and up with the pointer or the keys (`ui.c` tells a long press), LEDs are what `ui.c` sets, "fire now" is Skip 30 s or 5 min |
| Live mode, mirroring a real unit read-only | Later: a real board's shadow on the same page |
| Replay of a unit's recorded events through today's firmware | Later: a board's events, played into the simulator |
| Headless: a check runs proposed changes through it; a pre-push check flags bad provisioning data | `firmware/tests/host/sim/test_board_sim.py` in local CI's `board-sim` job. A provisioning check is later |
| Error classes and documented limits | Every reply says `ok`, or an error with a class (below). Limits are listed below |

## The protocol

JSON lines on standard input and output (`firmware/tests/host/sim/board_sim.c` lists every command). Each command gets the events it caused and then one reply, `{"re": <cmd>, "ok": true, ...}`, so a script can wait for it.

```
{"cmd":"power_on"}                               a provisioned board with 1.19.3+0, Wi-Fi in range
{"cmd":"run","seconds":5}                        let the simulated time go by
{"cmd":"cloud","op":"release","version":"1.20.0+0"}
{"cmd":"cloud","op":"deploy","version":"1.20.0+0"}
{"cmd":"button","n":1,"action":"click"}          or "press" and "release"
{"cmd":"console","line":"STATUS"}
{"cmd":"wifi","up":false}
{"cmd":"power_cut","during":"swap","after_sectors":10}
{"cmd":"state"}                                  slots, trailers, update state, LEDs, golden sectors
{"cmd":"cloud","op":"shadow"}                    and "jobs", "revoke", "promote_golden", "rules"
{"cmd":"button","n":1,"action":"hold"}           opens the Bluetooth window
{"cmd":"bluetooth","op":"connect"}               a phone, then "pair" with "passkey", "read_list", "disconnect"
{"cmd":"pi","op":"transfer","hex":"434c01..."}   a Pi build: one SPI transfer; "card", "load_card", "os_file"
```

Events: `serial` (the UART's lines), `log` (the firmware's log lines), `boot`, `bootloader`, `power`, `led` (with `watch`), `cloud`, `bluetooth` (`open`, `connected`, `paired`, `pairing_failed`, `disconnected`, `closed`).

Error classes: `protocol` (not a JSON object, no or unknown `cmd`), `argument` (a field missing or wrong), `state` (not now: the board is off, a button that is not there), `cloud` (the simulated console refused: an unknown or revoked release), `unsupported` (not simulated).

## Scenarios

`test_board_sim.py`: the update's happy path (download, swap, trial, confirm, SUCCEEDED), rollback when the trial is not confirmed, a power cut during the swap, an image for another board refused, an image whose hash TLV is wrong refused by the bootloader, a download that is not the release (its SHA-256 differs from the job's, `"tampered":true`) failed by the board's own check before any swap, Wi-Fi lost during a download and the update finishing after it, HELP and STATUS on the console, a revoke during a golden promotion, a revoke after the board took the promotion (#345: an expected failure before 1.19.5, when the board's last look at the job before it writes anything came in), and a promotion still wanted at that last look sealed. Bluetooth: HELP names every section STATUS has (#327), the board's own passkey survives a restart and a power cut but not a factory reset, a phone pairs with it in the window and a wrong passkey counts, three wrong ones lock it (also after a restart) and close the window, a board with no passkey of its own shows a new one for each pairing, and the window closes by itself.

A scenario of a bug that a firmware version fixes is an expected failure on firmware before that version, which the runner reads from the VERSION file of the firmware built in (`make sim` passes it, also with `SIM_SRC`). HELP's STATUS row is one: it names three of the six sections before 1.19.4 (#366); the revoke after the board took the promotion is another (1.19.5, #378). A branch with a higher version that does not have the fix yet (one not rebuilt on main since) fails it, which is what it should be told.

Our own diagnostics (#365, `TestOwnDiagnostics`): on a firmware with `src/own/`, the host Makefile builds the boot diary, the crash record's fatal error hook (`src/own/own_crash.c`, with the CPU faked as `test_own_crash.c` fakes it, `sim/sim_own_crash.c`) and the hourly heartbeat (`sim/sim_own.c`) into the simulator, as the default build has them. The scenarios: an unsent crash goes with the boot diary at the next connection and is marked sent once AWS IoT acknowledges it, two crashes before a connection send the first with its lost count, a record that landed without its acknowledgement goes again with its count, a power-off loses an unsent record, and the hourly heartbeat's line reaches the board log. The protocol's `own` command (`crash`, `ack_lost`, `record`) exists only in that build. The scenarios are skipped on a firmware without `src/own/`, and fail on one that has it when the simulator was built without them, so a Makefile that misses them cannot leave the run green; the WebAssembly never has it.

The simulated cloud follows main's console: since 2.31.3 (#329) a revoke cancels the release's open golden promotions as well as its deployments, so a revoke during a promotion stops it (#328). The rule of console 2.31.2, which cancelled only `cranium-*` jobs so that the board sealed the revoked release, is still there as `{"cmd":"cloud","op":"rules","revoke_cancels_golden":false}`, and a scenario shows the bug with it.

## Another branch's firmware

While no board can be connected, a run of the scenarios on a firmware pull request's own sources counts as its board test for merging into main, for a change in the files the simulator compiles: the `firmware/app` files in `board-sim.json`'s `sources`. `main.c`, `bt/bt_ota.c`, `bt/bt_offline.c`, `cloud/cloud.c`, `cloud/command.c`, `net.c` and `stuck.c` are not among them (`sim_board.c` and `sim_bt.c` do what they do in copies of their own), so a change to one of those gets nothing from this run and still needs a board. A test on a real board is still needed before anything is deployed. With the pull request's worktree:

```
make -C firmware/tests/host sim SIM_SRC=~/cranium-work/<worktree>
```

builds `build/<worktree>/board_sim` from that checkout's `firmware/app` (its update manager, golden code, console and the rest), with this checkout's stubs, fakes and simulator, and runs the scenarios on it. `make -C firmware/tests/host SIM_SRC=<root>` runs the host tests on it the same way. A branch that adds a module the simulator does not compile, or calls something its fakes do not have, fails to build: the simulator gets it first.

The console is built with the board's Bluetooth options, so a change to HELP, STATUS or the passkey commands shows here: #366's firmware (HELP lists STATUS's six sections) passes the HELP scenario, which fails on 1.19.3.

## The Pi link

On a firmware that has the Raspberry Pi's message link (#58, and #321 to #323 on it), `make sim SIM_SRC=<its worktree>` builds `board_sim_pi` in place of `board_sim` and runs the scenarios on it (`make sim-pi` does the same, and fails on a firmware without the link). The board is then a Pi build: `CONFIG_APP_PI_LINK`, and with `src/pi/pi_dlink.c` also `CONFIG_APP_PI_DELTA`, as `build.sh --pi` makes it. `sim_pi.c` includes the real `src/pi/pi_link.c` and gives it the nRF5340's SPIS peripheral: what `pi_link.c` arms is what the board clocks out in the next transfer, then 0xff, and what the Pi clocks in goes to the driver's callback and the link's work, as on a board. `pi_rx.c` and `pi_frame.c` take the frames; in a Pi delta build `pi_dlink.c` answers the Pi's requests from the real `pi_card.c`, on an SD card in memory that a restart and a power cut keep.

The Pi is the protocol's `pi` command, one transfer of 512 bytes each way (`{"cmd":"pi","op":"transfer","hex":...}`), and `stand_in_pi.py` packs the frames as `pi/cranium_link.py` does: a message (DATA, then a POLL until STATUS names it), and the requests INFO, MANIFEST, CHANGED and READ (0x10 to 0x13) and, from 1.20.2, FILE_INFO, FILE_READ, RESULT and OS_STATUS (0x20 to 0x23). `TestStandInPi` holds its numbers to the board's own `src/pi/pi_dlink.h` and to the firmware's own stand-ins for the Pi (`pi/cranium_link.py`, `tools/pi_delta_sim.py`, `tools/pi_os_sim.py`), and its frames to theirs. Its `SimTransport` is the simulated board's link as those tools' own transports are, so the scenarios also run the firmware's own Pi (`take_update()`, `fetch()`) on it.

In place of the jobs, two more `pi` operations put something on the card:

- `load_card` with the `path` of a card written from a computer (the firmware's `tools/pi_image.py card`, of an unsigned package: a card is not checked against the key, the download is). The board reads it at its next start, as any card.
- From 1.20.2, `os_file` with the `path`, `version`, `sha256` and maybe `from` of a Pi OS update's file: the real `pi_os.c` brings it onto the card's file area from the file, with `pi_delta_ota.c`'s settings, checks it, and it is offered as the job offers it (unless `"offer":false`). The state's `pi.file` has the file area and `watch`, what the job would make of it now (`pi_os_watch()`: `offered`, `fetched`, `on_trial`, `succeeded`, `failed`), until a restart, which loses the offer as a board does.

The scenarios. `TestPiLink`: a message is delivered once and acknowledged, a damaged frame gets STATUS and is counted, STATUS|pi on the console, the link after a restart, no file offered on a new card (FILE_INFO, and FILE_READ refused), OS_STATUS kept and a RESULT for no file not kept. `TestPiUpdates` (a Pi delta build): a new card holds no image and MANIFEST, CHANGED and READ are refused; a card written from a computer is served (INFO, the block hashes, the list of changed blocks, every block read back to the image's SHA-256; requests out of range refused; a restart and a power cut keep it); with the card taken out a read finds the slot empty; the firmware's own Pi takes only the blocks that differ, with damaged transfers both ways and messages on the same link. With `pi_os.c` (from 1.20.2): a Pi OS update offered and taken by the firmware's own Pi (FILE_INFO, FILE_READ, RESULT "applied" and "confirmed", OS_STATUS), after which the job would succeed, with FILE_READ's own bounds (more than a frame, past the file's end) refused; the firmware's own Pi refusing a delta from another version, after which it would fail; the file held, not offered and not read, after a restart and when no job offers it; a file that reads back with another SHA-256 than the job's never offered. They are skipped on a firmware without the link, those that need the firmware's tools without them, and the Pi OS update's on a simulator built without `pi_os.c` (no `pi.file` in its state), whatever the firmware's number: a Pi branch rebuilt on main takes a number above 1.20.2 without it.

Not yet: the jobs (phase 3.4's Pi offers). `pi_delta_ota.c` (the cloud's jobs, the downloads, the delta update onto the card, the card watch that forgets a card taken out at the next tick) is not compiled in; a stand-in for `pi_delta_ota.h` opens the card, serves it to the link and takes no job.

## Not simulated

- **The radio.** No nRF7002 chip, Wi-Fi driver, `net.c`, TLS, MQTT or `cloud.c`: the link is up or down. Bluetooth has the window, the pairing and the passkey, not the radio: no advertising data, GATT (offline mode's status and accept-update), MCUmgr or an update over Bluetooth.
- **TF-M.** Internal trusted storage is the fake board's records in memory, and protected storage `sim_bt.c`'s one record for the passkey; PSA crypto is only the SHA-256 that `ota.c` asks for. No key ever exists. The passkeys that `BT_OFFLINE|NEW` and a pairing draw come from the simulator's own random numbers, the same in every run.
- **Signatures.** MCUboot's ECDSA check and the golden key are not run. The hash TLV is.
- **Real timing.** One thread, no preemption, no interrupts: what runs on the downloader's or MQTT's thread on the board is an event here. The watchdog does not bite. The Pi link's work runs at the end of the transfer that scheduled it, so the Pi never finds READY low between two transfers.
- **Memory limits.** The host has plenty. Stack, heap and flash budgets are `tools/memory_budget.py`'s check, on a real build.
- **Other code in an image.** Every image runs this simulator's code; a test image's version and TLVs are real, its code is not. So a release that never confirms is made by keeping the cloud away from it, not by its code.
- **A restart** clears the modules' RAM (their state structs) and keeps the slots, the records and the cloud. Static variables inside functions are not cleared.
- **Kconfig.** No Kconfig is run: the values the modules read are set by hand, six of them as numbers (and the heartbeat's interval on a firmware with our own diagnostics) (`sim_board.c`: download attempts, the self-test timeout, the watchdog; the host Makefile: the Bluetooth window, the trial minimum, the passkey's failure budget). `TestKconfig` fails when one is not the firmware's Kconfig default or a `.conf` of the firmware sets it, so a firmware pull request that changes one is told to change the simulator's too.

## Phases

1. **Native simulator and scenarios** (this pull request): the protocol, the OTA and golden scenarios, local CI's `board-sim` job.
2. **WebAssembly and a page with its own cloud** (this pull request, console 2.32.2, a first step): the same C built with emscripten into one ES module with the WebAssembly inside (`cloud/web/src/site/assets/board-sim.js`, with `board-sim.json`, what it was built from). The page (`simulate.js`) has the board (4 LEDs, 4 buttons, of which the firmware uses LED1-2 and Button 1-2), a serial terminal, run at 1, 10 or 60 times real time, Wi-Fi and power, and the simulated cloud. It stays as the board's offline mode, for trying things with no AWS at all. Phase 3 replaces its cloud with the real one.
3. **A simulated board that is a real board to the console** (this pull request, next): below.
4. **Live mode** (later): a real board's shadow, read-only, on the same page.
5. **Replay** (later): a board's recorded events played into the simulator, which flags where today's firmware decides differently.

## Phase 3: a simulated board on the real console

When no board can be connected, the Simulate page makes one, and everything that is built and tested on a board is built and tested on it: registration, the fleet's pages, deployments of real releases, rollback, golden promotion, revoke, console commands, Pi update offers. To the console and to AWS IoT it is a board: a thing with a shadow and job executions, talking MQTT. It differs in three places only: it is marked simulated, it has no certificate, and its firmware runs in a browser tab.

### The parts

| Part | How |
| --- | --- |
| The firmware's cloud code | The WebAssembly gets a second cloud mode, `bridge`, besides `local` (`sim_cloud.c`). In it the real `src/cloud/cloud.c` is compiled in, on the AWS IoT library's stub (`stubs/net/aws_iot.h`, `mqtt_helper.h`, as `test_cloud.c` has it): its topics, its job parsing, its acks and their codes, its shadow topic. What it would send goes out of the protocol as `{"ev":"mqtt_publish","topic","payload"}` and what arrives comes in as `{"cmd":"mqtt_message","topic","payload"}`, with `mqtt_up` and `mqtt_down`. `src/cloud/command.c` (console commands) and `diag.c` (the shadow's report as `main.c` builds it) are compiled in as well, so the shadow and the commands are the board's own. |
| Downloads | In `bridge` mode the downloader asks the page: `{"ev":"http_get","url"}`, and the page answers with `http_data` (base64 pieces), `http_done` or `http_error`. The page fetches the job's presigned S3 URL itself. |
| The MQTT link | `simulate-mqtt.js`: MQTT 3.1.1 over a WebSocket to the account's AWS IoT endpoint (`/mqtt`), the URL signed with SigV4 from short-lived credentials (WebCrypto's HMAC-SHA-256). CONNECT with the thing name as client ID, SUBSCRIBE, PUBLISH at QoS 0 and 1, PINGREQ. No dependency. |
| Credentials | `POST /api/sim/boards/{thing}/credentials`: the API assumes a new role, `SimBoardRole`, with a session policy for that one thing, for 15 minutes: `iot:Connect` on `client/cranium-sim-<id>`, `iot:Publish` and `iot:Receive` on `topic/$aws/things/cranium-sim-<id>/*` and the board's own event and command topics, `iot:Subscribe` on the matching `topicfilter/`. The role's own policy allows no more than `cranium-sim-*` things, so a session policy can only narrow it. The page asks again before they expire. Release managers only, on record. |
| Registration | `POST /api/sim/boards`: a thing `cranium-sim-<8 hex>` with the attributes `simulated=true`, `owner` (a hash) and `expires`, three, the most AWS IoT keeps on a thing with no thing type, and no certificate. With no `board` attribute it is an nRF7002 DK's, as every thing without one is ([`fleet.md`](fleet.md)). Not in the project's thing group, so nothing aimed at the fleet reaches it by itself. At most a few per person. The register handler for real boards (a CSR, a certificate) is not changed. |
| The fleet's pages | A simulated board is shown on Devices and its own page with a "Simulated" badge, and left out of Vitals, the fleet's counts, the weekly report and alerts. A rollout and Update everything leave it out unless it is picked by hand. |
| Releases | Deploying a release from the Firmware page to the simulated board is a real job. The board takes it as any board does: the job, the download of the real signed image, the header, TLV and board checks, the swap (the hash TLV checked; the signature still not), the trial, the confirm or the rollback. |
| A version's own firmware | `scripts/firmware/build.sh` also builds that version's simulator (`make -C firmware/tests/host wasm`, when `emcc` is there, as `binaries/<image>.sim.js`; only for an image of the default configuration, the one the simulator is built as, so none for a `--cmake-arg` build) and `upload-to-console.sh` uploads it after the image (`POST /api/firmware/{version}/simulator`, once, an active release's, release managers, on record as `firmware.simulator`), stored next to the signed image as `firmware/<sha256>.sim.js`; `GET` on the same path gives it back. Without `emcc` the build says so and the release has none; a console before 2.32.2 answers 404 and the upload stands. Still to come: after the board's restart the page loads the simulator of the version it now runs (that `GET`), and falls back to its own when a release has none. The upload is checked only for the simulator's three exports, so the file is any release manager's script: the page must never `import()` it into the console's origin (that would put `blob:` or the API's origin in `/simulate`'s `script-src` and run it with the viewer's session). It runs in a Worker in a sandboxed frame, or is signed when it is built, and `/simulate`'s policy stays as it is. The board's flash, records and golden sectors go from one to the next (`snapshot` and `restore`). |
| Commands, golden, revoke, Pi offers | Through the console's own paths, unchanged: a command reaches `command.c`, a promotion `golden_promote.c` and the bootloader's decision, a revoke cancels what it cancels (so #328 shows on the simulated board until 2.31.3), and a Pi image job is refused as a board built without `--pi` refuses it. |
| The page's policy | The Simulate page is a document of its own, `/simulate`, with its own Content-Security-Policy: the console's, with `script-src 'self' 'wasm-unsafe-eval'`. The console at `/` keeps its policy, without it. `connect-src` gains `wss://` the IoT endpoint with 3.2's MQTT link and `https://` the firmware bucket with 3.3's downloads, at `/simulate` only. The Developer tab opens it. The apps keep their policy and say to use a browser. |
| AWS | Only through `cloud/infra/template.yaml` and the API's code, covered by `infra.test.mjs` and `sim-infra.test.mjs`: `SimBoardRole`, the API role's `sts:AssumeRole` on it and `iot:CreateThing`/`DeleteThing` for `cranium-sim-*`, and GET in the firmware bucket's CORS for the console's origins. Nothing is created by hand; it goes live with the owner's deploy. In the template now: `SimBoardRole`, with the device policy's actions and topics for `cranium-sim-*` things and nothing else, sessions of at most an hour, trusted by the API's role alone, which gets `sts:AssumeRole` on it from `ApiAssumesSimBoardRole` (a policy of its own: in `ApiRole` the two roles would wait for each other), and `SIM_BOARD_ROLE_ARN` for the API function. |

### Why STS and not a custom authorizer

A browser cannot present a client certificate on a WebSocket, so the board's usual mutual TLS is out. AWS IoT takes SigV4-signed WebSocket connections from IAM credentials; STS issues them for 15 minutes with a session policy that narrows them to one client ID and its topics, and AWS IoT evaluates that policy itself. A custom authorizer needs a Lambda function run at every connection, a token format and a signing key of its own, the authorizer resource and its permissions, and its own tests: more to build, run and get wrong, for the same result.

### What needs the owner

- STS with a session policy (above), or a custom authorizer.
- Things with no certificate, for `cranium-sim-*` only, outside the project's thing group, and how many per person.
- GET in the firmware bucket's CORS, so that a page can download a release as a board does.
- `emcc` on the machine that builds releases, and `build.sh` uploading a `.sim.js` beside each signed image (a new optional file in the upload API).
- The Simulate page as a document of its own for its policy, rather than `'wasm-unsafe-eval'` for the whole console.
- The changes to `lib/boards.mjs`, `lib/golden.mjs` and `lib/deployments.mjs` that the fleet's exclusions need are another worker's files: they are made together with that worker.
- Size: phase 3 is several days of work across the firmware simulator, the API, the template and the page. It goes into this pull request in the order above, each step behind its tests.
