# Board simulator

The nRF7002 DK's own application code on a simulated board and a simulated cloud, with no hardware: to try an update, a rollback or a golden promotion in seconds, to check a change before it reaches a board, and, in the console, to show what a board does. The nRF5340 DK is on ice and is not simulated.

It is modelled on the simulators that some device makers ship with their products: the product's real firmware runs on the build machine or in the browser from a configuration, the main loop is pumped, buttons and LEDs are on a page, and scripts drive the same thing headless.

## What is real and what is simulated

Real: the code that decides, compiled from `firmware/app/src` unchanged.

- `src/ota/ota.c`, `ota_job.c`, `ota_outcome.c`, `image_compat.c`, `image_compat_slot.c`, `version.c`: the update manager, the job parser, the restart outcome, the board-type and layout check
- `src/ota/golden_promote.c`, `src/policy/golden_job_policy.c`, and the bootloader's `golden_record.c` (`golden_promote_decide()`): golden image promotion, on both sides of the restart
- `src/health.c` (the trial's deadline), `src/ui.c` (LED patterns, short and long presses)
- the serial console: `console_cmd.c`, `console_parser.c`, `console_stream.c`, `device.c`, `factory.c`, `identity.c`, on the fake board of `firmware/tests/host/console_fakes.c`, as `console_sim.c` runs it

Simulated, in `firmware/tests/host/sim/`:

| Part | How |
| --- | --- |
| Main loop | `sim_board.c` does what `main.c` does around those modules: the 1 s tick, the event queue, the UI state, the buttons, a cloud-up. `main.c` is not compiled in: it starts threads and the network stack. `test_app.c` tests it. |
| Flash and MCUboot | Both slots as bytes. A trial swap sector by sector, the trailer (magic, `image_ok`), confirm, a revert at the next reset, a swap that resumes after a power cut. The hash TLV is checked; the signature is not. |
| Golden image | The two external-flash sectors that `golden_promote.c` writes, and the bootloader's answer through the real `golden_promote_decide()`. A record's signature is not checked: the simulated cloud signs with a marker. |
| Test images | A real MCUboot header, body, protected TLVs (board type 0xa1, layout 0xa2), SHA-256 TLV (`sim_image.c`) |
| Downloader | Copies the release's bytes into the secondary slot at a set rate, with progress, and fails when the link goes |
| Wi-Fi and MQTT | Up or down, joined in a second. No `net.c` or `cloud.c`; what the console shows comes from the fake board |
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
```

Events: `serial` (the UART's lines), `log` (the firmware's log lines), `boot`, `bootloader`, `power`, `led` (with `watch`), `cloud`.

Error classes: `protocol` (not a JSON object, no or unknown `cmd`), `argument` (a field missing or wrong), `state` (not now: the board is off, a button that is not there), `cloud` (the simulated console refused: an unknown or revoked release), `unsupported` (not simulated).

## Scenarios

`test_board_sim.py`: the update's happy path (download, swap, trial, confirm, SUCCEEDED), rollback when the trial is not confirmed, a power cut during the swap, an image for another board refused, Wi-Fi lost during a download and the update finishing after it, HELP and STATUS on the console, and a revoke during a golden promotion.

The last one is #328: the console of 2.31.2 cancels only `cranium-*` jobs when a release is revoked, and the simulated cloud does the same (`revoke_cancels_golden` off), so the board seals the revoked release. The test is an expected failure until console 2.31.3 (#329) is merged and the simulated cloud's default follows it. With the rule on, the same scenario passes.

## Not simulated

- **The radio.** No nRF7002 chip, Wi-Fi driver, `net.c`, TLS, MQTT or `cloud.c`: the link is up or down. Bluetooth (update, offline mode, passkey) is not in it yet.
- **TF-M.** Protected storage is the fake board's records in memory; PSA crypto is only the SHA-256 that `ota.c` asks for. No key ever exists.
- **Signatures.** MCUboot's ECDSA check and the golden key are not run. The hash TLV is.
- **Real timing.** One thread, no preemption, no interrupts: what runs on the downloader's or MQTT's thread on the board is an event here. The watchdog does not bite.
- **Memory limits.** The host has plenty. Stack, heap and flash budgets are `tools/memory_budget.py`'s check, on a real build.
- **Other code in an image.** Every image runs this simulator's code; a test image's version and TLVs are real, its code is not. So a release that never confirms is made by keeping the cloud away from it, not by its code.
- **A restart** clears the modules' RAM (their state structs) and keeps the slots, the records and the cloud. Static variables inside functions are not cleared.

## Phases

1. **Native simulator and scenarios** (this pull request): the protocol, the OTA and golden scenarios, local CI's `board-sim` job.
2. **WebAssembly and the console's Simulate page** (this pull request, console 2.32.0): the same C built with emscripten into one ES module with the WebAssembly inside (`cloud/web/src/site/assets/board-sim.js`, with `board-sim.json`, what it was built from), so that the console serves it as a script. The page (`simulate.js`) has the board (4 LEDs, 4 buttons, of which the firmware uses LED1-2 and Button 1-2), a serial terminal, run at 1, 10 or 60 times real time, Wi-Fi and power, and the cloud (shadow, jobs, deploy, revoke, make golden). The console's releases can be loaded into the simulated cloud as test images with their version, size, board and layout: the page reads the firmware list the console already has and writes nothing to the API. The console's Content-Security-Policy gains `'wasm-unsafe-eval'` (WebAssembly only, no `eval()`). The apps get the page with the web bundle, but their pages have their own policy without it, so there the page says to open the console in a browser; adding it to `apps/shared/bridge.json` and the apps' shells is a follow-up that needs their builds.
3. **Live mode** (later): a real board's shadow, read-only, on the same page.
4. **Replay** (later): a board's recorded events played into the simulator, which flags where today's firmware decides differently.
5. **A virtual board on the real AWS IoT** (later, with the owner's approval): a thing and certificate of its own.
