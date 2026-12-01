# Cranium on the Pi: Mixxx metrics to JSON, and to the board

The Pi runs **CRANIUM Mix** ([adamshal/cranium-mix](https://github.com/adamshal/cranium-mix): NauticMixxx,
from Mixxx 2.5.6, on a Pi 4 with Debian 12 Bookworm, arm64): see [With CRANIUM Mix](#with-cranium-mix). This
folder was first written and tested against the team's earlier fork ([dbosket/mixxx](https://github.com/dbosket/mixxx),
branch `cranium`, 2.7.0-alpha, Pi 5, trixie). It turns what Mixxx is doing into the JSON messages that the later
steps send to the nRF5340.
Its full source (the Bookworm, 800 x 480 touchscreen variant), controller mappings and build
instructions are also in [`cranium-mix/`](cranium-mix/README.md).

| File | What it is |
| --- | --- |
| `mixxx/controllers/Cranium-Metrics.midi.xml`, `.js` | A Mixxx mapping with no controls, loaded on the Midi Through port. Once a second it logs one `CRANIUM_METRICS {...}` line to `mixxx.log`, and a `CRANIUM_LOADED {...}` line each time a deck loads a track. |
| `cranium_collect.py` | Reads those lines, the play history in `mixxxdb.sqlite` and the files the decks load, and writes the `np`/`hb` messages. |
| `cranium_stats.py`, `bin/cranium-stats` | An HTML dashboard of the play history. `cranium-stats --serve` serves a live one at http://127.0.0.1:8080, on the Pi only; `--host 0.0.0.0` opens it to the Pi's networks, with no password. |
| `cranium_mixxxdb.py` | Mixxx's play-history queries, shared by the collector and the dashboard. |
| `bin/cranium-mixxx` | Starts Mixxx with the arguments the metrics need. |
| `bin/cranium-collect` | Runs the collector with the settings of `cranium.conf`. |
| `bin/cranium-install` | Copies the mapping into Mixxx's folder, makes the desktop menu start Mixxx through `cranium-mixxx`, and runs the collector and the link as this user's services, started at every login (`--no-services` leaves them out). |
| `cranium_link.py`, `bin/cranium-link` | Step 2: sends each new message to the nRF7002 DK over SPI. Wiring and frames: [`docs/pi-link.md`](../docs/pi-link.md). |
| `cranium.conf.default` | The settings. Change them in `~/.config/cranium/cranium.conf`, which is never in git. |

## The messages

The collector prints each message and appends it to `~/.cranium/messages.jsonl`. At 10 MB
(`CRANIUM_MESSAGES_MAX_MB`) that file is moved to `messages.jsonl.1`, replacing the one before. Every heartbeat
(`CRANIUM_HEARTBEAT`, at least 1 s) it also rewrites `~/.cranium/latest.json` (the last `hb`, now playing, and the
raw metrics). The values are integers;
a key ending in `10` is in tenths:

```json
{"t":"np","ti":"Title","ar":"Artist","ge":"House","bpm10":1240,"dur":312,"ky":"8A","ageS":2}
{"t":"hb","up":600,"mx":1,"pl":1,"bpm10":1240,"cpu10":24,"cpux10":31,"lat10":213,"xr":0,"xrd":0,"tp":7,"min10":315}
```

The full list of keys is at the top of `cranium_collect.py`. `np.ky` is Mixxx's key when known; `np.ageS` is optional and says how many whole seconds passed since Mixxx added that play to its history. The nRF forwards the message unchanged, and the cloud adds the board's own waiting time when it dates the play. A few things to know:

- `np` for a track in Mixxx's library comes from Mixxx's History, which records a track when it becomes
  the main track. If a track was played within Mixxx's last 6 history entries, Mixxx does not record it
  again, so it gets no `np`. An untagged track takes its file name as its title.
- A track loaded from a USB stick through SOURCE, on screen or from the FLX4, is not in the library, and
  Mixxx's History never records it. Its `np` comes from `mixxx.log` instead: the file a deck loaded, sent
  once that deck has played for two metrics lines in a row (so a tap of CUE is not a play), with the
  file's tags (or the stick's `Contents/Artist/Album/` folders) and the deck's BPM. Each load sends one
  `np`, including loading the same track again. `CRANIUM_LOADED` says which deck loaded, so a profile
  needs this repository's `Cranium-Metrics.js` (`cranium-install` copies it). With an older one, the
  log's reader-thread number stands in for the deck, which is usually but not always right. A
  collector restarted while a USB track plays sends that track again.
- `mx` is 1 while metrics lines arrive, and 0 within about 5 s of Mixxx quitting.
- `xr` is Mixxx's `audio_latency_overload_count`. Mixxx counts at most one overload every 500 ms, so `xr` counts
  overload episodes, not raw xruns. `xrd` is how many are new since the last `hb` in which Mixxx was running:
  0 while Mixxx is quiet, and counted from 0 again when Mixxx starts again with a new log.
- `cpu10` is the audio callback's share of its time budget (`audio_latency_usage`), not system CPU.

## Setting up a Pi

From a clone of this repository on the Pi (`~/cranium` below):

```bash
sudo modprobe snd-seq-dummy                          # the Midi Through port; add snd-seq-dummy to /etc/modules to keep it
~/cranium/pi/bin/cranium-install
~/cranium/pi/bin/cranium-mixxx                       # or Mixxx from the desktop menu
```

`cranium-install` copies the mapping into `~/.mixxx/controllers`. It also adds a per-user copy of Mixxx's menu
entry, `~/.local/share/applications/org.mixxx.Mixxx.desktop`, which starts Mixxx through `cranium-mixxx`.
Without that copy, Mixxx started from the menu writes the metrics lines in late bursts: `mx` flickers
between 1 and 0, and the collector prints `metrics lines arrive N s late`. Deleting the copy undoes it.

In Mixxx: Preferences > Controllers > **Midi Through Port-0**: load the mapping **Cranium Metrics** and
tick **Enabled**. Mixxx saves these choices in `mixxx.cfg`, as `[ControllerPreset] Midi_Through_Port-0` (the
mapping's path) and `[Controller] Midi_Through_Port-0 1`. With Mixxx closed, you can write those lines
yourself instead of using the preferences.

Mixxx hides Midi Through unless `[Controller] midi_through_enabled 1` is set (the **Show MIDI Through
Port** box on the same page) or it runs with `--developer`. If the setting is missing, `cranium-mixxx` adds `--developer`.

`cranium-install` also starts the collector and the link as this user's services (`cranium-collect`,
`cranium-link`), now and at every login, so they come back on their own after a Pi OS update restarts the Pi
(`--no-services` leaves them out). To watch the collector by hand instead, stop its service first, or every
message is written twice:

```bash
systemctl --user stop cranium-collect
~/cranium/pi/bin/cranium-collect --heartbeat 2
```

It is working when every `hb` shows `"mx":1` while Mixxx runs, and a track played to the main mix
gives one `np`. If `mx` stays 0, check that the mapping is loaded and enabled on Midi Through Port-0
(above), then restart Mixxx: it loads the mapping only when it starts. If the collector prints
`metrics lines arrive N s late`, Mixxx was started without `cranium-mixxx`.

### Why the launcher

`bin/cranium-mixxx` passes these to Mixxx:

- `--log-flush-level warning`: the metrics lines are warnings. Without this flag Mixxx flushes them to the
  file only when its buffer fills or after a critical message, so they arrive late and in bursts.
- `--log-max-file-size` (`MIXXX_LOG_MAX_BYTES`, 500 MB): Mixxx stops logging at 100 MB by default, and it writes
  its own debug lines to the same file.
- `--settings-path`, if `MIXXX_DIR` is not `~/.mixxx`. The collector then reads that folder too.
- With `MIXXX_AUDIO=pw-jack` it runs `pw-jack mixxx`, for Mixxx's JACK API on PipeWire. With `native`, the
  default, Mixxx uses the API chosen in its preferences.

Mixxx rotates `mixxx.log` each time it starts (to `mixxx.log.1`, ...). The collector follows the new file.

## With CRANIUM Mix

The native touchscreen application in [`cranium-mix/`](cranium-mix/README.md) is
includes the December 1 FLX4 startup recovery fix (`03f081b`, with reported
hardware success). If storage is attached while the controller is missing,
startup first safely ejects the protected drives, then performs one bounded
USB reset before the interface opens. The group's USB review and compatibility
fixes are preserved. It also includes kernel/filesystem read-only music inputs,
verified whole-drive eject and USB unmounting before shutdown, plus a two-tap
SHUT DOWN / red CONFIRM button beneath INFO. The recent audio protection,
controller startup, Master Level, CFX, channel LED, session played-tag and
related-key browsing changes remain included. Exact source
provenance and application validation are in
[`cranium-mix-source.json`](cranium-mix-source.json); build instructions are in
[`cranium-mix/README.md`](cranium-mix/README.md).

The collector-specific compatibility assessment below was made against the older
source indicated. It is not a fresh physical telemetry/OTA integration test of
the updated application.

Checked against cranium-mix `0cd82db` (2026-11-20), from its source; not yet on its Pi.

- **Same files and tables.** Its engine writes `mixxx.log` and `mixxxdb.sqlite` under the same names, keeps
  History playlists as `hidden = 2`, and has the `[App]` controls the mapping reads. `cranium_mixxxdb.py`'s
  queries run unchanged on a database built from its `res/schema.xml` (revisions 1 to 39).
- **Its profile is `~/.cranium-nauticmixxx`**, the default `MIXXX_DIR` now. Its NauticMixxx is
  `/opt/cranium/nauticmixxx/bin/nauticmixxx` (`MIXXX_BIN`), which `bin/cranium-mixxx` starts when it is there.
- **On the appliance, its own launcher starts the app** (`cranium-launch`, from its `cranium/pi/launch.py`, in
  Sway's fullscreen session), not `bin/cranium-mixxx`, with `--full-screen` only. For the collector it must
  also pass `--log-flush-level warning` (or the metrics lines arrive late) and `--log-max-file-size 500000000`.
  That change is in cranium-mix, not here.
- **The mapping's MIDI port.** Its engine shows the Midi Through port only with `--developer`, which also
  turns on developer tooltips, menus and debug behaviour: not for the appliance. Load the Cranium Metrics
  mapping on an ALSA virtual port instead (`snd-virmidi`, `/etc/modules-load.d/`), which Mixxx does not hide;
  `bin/cranium-mixxx`, for testing outside the appliance, keeps `--developer`.
- **Python 3.11** (Bookworm's): this folder's code and tests run on it.

## Sending to the board

With the board wired as in [`docs/pi-link.md`](../docs/pi-link.md) and SPI on (`dtparam=spi=on`), the
`cranium-link` service sends the messages (by hand: `systemctl --user stop cranium-link`, then
`~/cranium/pi/bin/cranium-link`). It shares the board's READY line with the Pi's update check, so plays and
Pi OS updates run at the same time ([`docs/pi-link.md`](../docs/pi-link.md), step 7).

It sends each new message from `messages.jsonl` to the board, and the board prints it on its serial console as
`[PI] {...}`. While the board doesn't answer, messages wait and are sent in order once it does.
`cranium-link --status` reads the board's status once.

## Tested

On a Pi 5 (Raspberry Pi OS trixie, Mixxx 2.7.0-alpha, ALSA at 48 kHz) on 2026-11-09: `mx` was 1 while
Mixxx ran and 0 within about 5 s of quitting it, `latest.json` updated every heartbeat, and each track
played gave one `np` with the right title and artist. A real audio overload (`xr`) has not been seen yet.
