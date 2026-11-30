# End-to-end OTA tests: the console, the nRF and the Pi together

`firmware/tests/e2e/ota_e2e.py` tests a Raspberry Pi OS update along its whole path, from the console to the
Pi and back, in two ways:

- **`sim`** runs on any laptop in about 10 seconds, with no hardware and no AWS. Every link of the chain is the
  project's real code; only the wires between them are stand-ins.
- **`hw`** runs the same chain on a real nRF7002 DK, a real Pi and the deployed console. It can also update
  the nRF's own firmware first.

The other tests each cover one piece: `pi/tests/` the Pi, `firmware/tests/host/` the board, `cloud/api/test/`
the console, and `firmware/tests/hil/ota_bench.py` the nRF's own update on hardware. This one checks that
those pieces agree with each other. For example, it checks that the package the builder signs is one the Pi
accepts, and that the report the board sends back is one the console can read.

## The chain

```
builder  cloud/pi-os-builder/cranium_ota.py make   signed full package + a delta from each earlier release
   │
console  cloud/api/src/lib/pi-os.mjs                checks each package, picks the one for the Pi's version,
   │     (firmware/tests/e2e/console_step.mjs)      writes the AWS IoT "pi_os" job document
   │
board    src/pi/ (pi_os.c, pi_dlink.c, pi_rx.c)     downloads the file onto its SD card, checks the SHA-256,
   │     as firmware/tests/host/build/              offers it over SPI, and builds its job report
   │     pi_delta_harness                           (os-update, serve --offer --report)
   │
Pi       pi/cranium_fetch.py, pi/cranium_ota.py     fetch over SPI, apply into the spare slot, restart on
   │     (on files that stand for its partitions)   trial (tryboot), confirm or roll back, send the result
   │
console  piOsExecutionDetails                       reads the board's report as the Firmware page shows it
```

In `hw`, AWS IoT and S3 sit between the console and the board, real SPI between the board and the Pi, and real
reboots on the Pi.

## Simulated runs (`sim`)

### What you need

Python 3.10 or later, Node 20 or later, `openssl` (OpenSSL 3, which has Ed25519), `make` and a C compiler.
On a Mac, `brew install openssl node` covers it. You don't need the nRF Connect SDK. If it isn't installed,
the first run fetches the few SDK files the board code needs into `.local-ci/cache/sdk-files`, the same way
local CI does.

### Run it

```bash
python3 firmware/tests/e2e/ota_e2e.py sim
```

```
PASS  delta-confirmed  (1.27 s)
PASS  full-fallback  (0.73 s)
...
12 passed, 0 failed
```

Useful options:

| Option | What it does |
| --- | --- |
| `--only NAME` | Runs only that scenario. Repeat it for more. `list` shows the names |
| `-v` | Prints every step of the chain, for passes too |
| `--keep` | Keeps each scenario's files (Pi card, board card, keys, packages) in `--out` |
| `--out DIR` | Where `results.jsonl` goes. The default is `build-e2e/<date-time>/`, which git ignores |

### Reading a failure

A failing scenario prints its whole chain, so you can see which link went wrong. Each line starts with the
link that did something:

```
FAIL  delta-confirmed  (0.4 s)
        console  release 1.1.0: refused: The update format is 2; the Pi takes 1.
        -> console accepts the release: The update format is 2; the Pi takes 1.
```

This example is real. It's what you get when `cloud/pi-os-builder/cranium_ota.py` drifts from
`pi/cranium_ota.py`. `results.jsonl` holds the same trace as JSON, one line per scenario.

### The scenarios

| Scenario | What has to happen |
| --- | --- |
| `delta-confirmed` | A Pi on 1.0.0 gets the delta from 1.0.0 and keeps it on trial. The job ends SUCCEEDED and the console reads 1.1.0 |
| `full-fallback` | No delta starts from the Pi's version, so the full package goes, and the Pi keeps it |
| `rollback-health` | The trial's health check fails, so the Pi goes back to slot A. The job ends FAILED / `rolled_back`, with the Pi's reason |
| `rollback-power` | The trial never reaches its health check (a hang or a power cut). The job ends FAILED / `rolled_back` |
| `not-newer-console` | The console knows the Pi is on 1.2.0, so it refuses to deploy 1.1.0 and no job is made |
| `not-newer-pi` | The console doesn't know the Pi's version yet. The Pi refuses the update before reading any of it |
| `bad-signature` | A console that has the Pi OS public key refuses the package. On a stack without the key, the Pi refuses it |
| `corrupt-download` | A wrong byte in every download fails the board's SHA-256 check (`digest_mismatch`). Nothing is offered |
| `download-resume` | A dropped connection and a power cut during the board's download. Each retry resumes from the card |
| `link-drop` | The SPI link dies while the Pi reads the file. The next fetch resumes from its `.part` file |
| `audio-playing` | While a deck plays, the Pi takes nothing (SEC 04). Once it stops, the update goes in |
| `two-updates` | 1.1.0, then 1.2.0 as a delta from 1.1.0, from slot B back into slot A |

### Adding a scenario

Add a function with the `@scenario(name, what_it_insists_on)` decorator in `ota_e2e.py`. It gets a `World`
with these helpers:

| Helper | What it does |
| --- | --- |
| `release()` | The builder makes the packages and the console checks them |
| `deploy()` | The console picks a package and writes the job |
| `download()` | The board takes the job. Faults: `drop_after`, `cut_after_writes`, `corrupt_at` |
| `fetch()` | One run of the Pi's fetch timer. Fault: `die_after` |
| `restart()` / `confirm()` | The Pi restarts, then keeps or rolls back its trial |
| `console_reads()` | The console reads the board's last report |

Check outcomes with `expect` and `expect_that`.

## Hardware runs (`plan`, `hw`)

### What you need

- **The board:** an nRF7002 DK running a `--pi` build of firmware 1.20.0 or later, with an SD card and wired
  to the Pi as in `docs/pi-link.md`. `--nrf-image` can install that firmware as the first leg of the run.
- **The Pi:** an A/B card made by `pi/bin/cranium-ab-setup` (`docs/pi-tryboot.md`), the repository in
  `~/cranium`, the fetch timer on, and SSH sign-in with your key (the run never types a password). A card set
  up before the fetch timer existed has the confirm service but not the timer. To install the timer:
  `sudo systemctl enable --now ~/cranium/pi/ota/cranium-update-fetch.service ~/cranium/pi/ota/cranium-update-fetch.timer`.
- **The console:** deployed, with its `cloud/.deploy/outputs.json` (or name the file with `--outputs`), the AWS
  CLI with a signed-in profile, and you a release manager.
- **The update, newer than what the Pi runs.** Give it one of two ways:
  - `--update FILE`: a file made with `python3 pi/cranium_ota.py make` (docs/pi-tryboot.md, step 4). The run
    uploads it as the Firmware page would, and deploys it.
  - `--version V`: a release the console holds already. Usually that's one its builder made from boot and root
    images uploaded on the Firmware page, which needs no signing key on your computer. The run checks that it
    is active, then deploys it, and the console picks the package that matches the Pi's version.

### Check first, then run

`plan` changes nothing. It checks AWS, the board's shadow, the board's serial console, the Pi over SSH and
the update file, then lists every step `hw` would take:

```bash
python3 firmware/tests/e2e/ota_e2e.py plan --thing CRDEMI0001 --pi cranium@10.0.0.65 \
    --port /dev/cu.usbmodem0010507237843 --update cranium-os-1.1.0.update --as you@seas.upenn.edu
```

When it says `Ready`, run the same command with `hw` in place of `plan`, and pick a scenario:

```bash
python3 firmware/tests/e2e/ota_e2e.py hw --thing CRDEMI0001 --pi cranium@10.0.0.65 \
    --port /dev/cu.usbmodem0010507237843 --update cranium-os-1.1.0.update --as you@seas.upenn.edu \
    --scenario confirmed
```

To update the nRF's own firmware first, as part of the same run:

```bash
python3 firmware/tests/e2e/ota_e2e.py hw ... --nrf-image binaries/cranium-1.20.0-0.signed.bin
```

That leg runs `firmware/tests/hil/ota_bench.py update`, which deploys through the console and follows the
board until its new image is confirmed. Its logs go to `nrf-leg/` in `--out`.

### What it does

1. It uploads the update the way the Firmware page does: describe it, PUT it to S3, then verify. It then
   deploys it to `--thing`. It acts in the console API as the `--as` release manager, as `ota_bench.py`
   does, so the activity log names that person.
2. Every 10 seconds, it logs whatever changed in three places: the job execution as the console reports it,
   the board's shadow (`pi.os`), and `cranium-update status` on the Pi. While the Pi reboots it shows
   "(restarting or unreachable)".
3. It waits for the Pi to settle (up again and off trial), then checks the outcome the scenario requires.

| Scenario | What has to happen |
| --- | --- |
| `confirmed` | The job ends SUCCEEDED with the new version, and the Pi runs it from its other slot |
| `rollback-health` | The Pi's health check is made to fail for this run only. The job ends FAILED / `rolled_back`, and the Pi still runs the old version |
| `audio-playing` | When the board offers the update, the run asks you to start a deck. For 150 s the Pi must take nothing. Then the run asks you to stop the deck, and the update has to go in |
| `not-newer` | The console refuses the deploy, and no job is made |

`rollback-health` changes one line of `~/.config/cranium/cranium.conf` on the Pi
(`CRANIUM_OTA_HEALTH=false`). It puts the original file back when the run ends, also when the run fails.

Each run appends a line to `results.jsonl` and writes `hw-<scenario>.log` in `--out`, with every change it
saw and when.

## What this does not cover

- **Real transports in `sim`.** AWS IoT, S3 and SPI are stand-ins, and the board's handling of the job
  document itself (`ota.c`) isn't on the simulated path. `hw` covers all of these.
- **The board's reports in the middle of a download.** `sim` reads the board's report only once the file has
  been offered. A failed download is checked through the board's own result (`digest_mismatch` and so on).
- **`hw` itself.** It has not been run end to end yet: it needs a 1.20.0 `--pi` build on the DK and an A/B
  Pi. `plan` has been run against a real DK's serial console.
- **The nRF firmware update scenarios** (bad signature, reset mid-swap, rollback). These stay in
  `firmware/tests/hil/ota_bench.py`. `hw --nrf-image` only runs its `update` as the first leg.
