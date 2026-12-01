# Raspberry Pi OS updates with A/B slots and tryboot: the board's side

From firmware 1.20.0, a board wired to a Raspberry Pi can carry an update of the Pi's own system, as
Demetrius's tryboot design has it (`docs/pi-tryboot.md` and `pi/cranium_ota.py`). The board downloads one update
file onto its SD card, checks it, and offers it to the Pi over the Pi's message link; the Pi applies it into its
spare slot, boots it once on trial, and tells the board how it went. This page is **the board's side and the contract
for the Pi's
`cranium-update fetch`** (phase 2 of `docs/pi-tryboot.md`). The Pi's side is Demetrius's; nothing under
`pi/` changes here.

It sits next to the delta updates of [`docs/pi-delta-update.md`](pi-delta-update.md) (the same firmware, 1.20.0, on #58,
which merged on 2026-11-29, beside Demetrius's message link) on the same plumbing: the same Pi build
(`scripts/firmware/build.sh --pi`), SD card, update thread, range downloader with resume and retries, SPI link and
frames, and heartbeat report.

**Part of this has run on hardware:** Pi OS updates from the console, on the board with its Pi, with no SSH (#445), and
with plays going at the same time (#458). What has not is listed under [Untested on hardware](#untested-on-hardware).

## Contents

- [In short](#in-short)
- [What phase 2 asks, and where it is](#what-phase-2-asks-and-where-it-is)
- [The job](#the-job)
- [The SD card](#the-sd-card)
- [Streaming, with no SD card](#streaming-with-no-sd-card)
- [Releases made on the Pi, updates with no SSH](#releases-made-on-the-pi-updates-with-no-ssh)
- [The download](#the-download)
- [The link: three requests and a message](#the-link-three-requests-and-a-message)
- [What `cranium-update fetch` does](#what-cranium-update-fetch-does)
- [How a job ends](#how-a-job-ends)
- [The heartbeat](#the-heartbeat)
- [Memory](#memory)
- [Tests](#tests)
- [Questions for the Pi's side](#questions-for-the-pis-side)
- [Untested on hardware](#untested-on-hardware)

## In short

- A job `{"op":"pi_os","v":1,"pi":{"version","from","size","sha256","url"}}` names one update file:
  the tar that `cranium_ota.py make` writes (manifest.json, manifest.sig, boot.delta, root.delta).
  `from` is the Pi version it updates from, or `null` for a full image. The board never looks inside it.
- The board downloads it whole into the **file area** at the end of its SD card, with HTTP range
  requests that go on after a lost connection or a power cut, reads it back from the card, and checks its
  size and SHA-256. Only then does it **offer** it to the Pi.
- The Pi asks **FILE_INFO** (`0x20`) and reads it with **FILE_READ** (`0x21`), 480 bytes at a time, on the
  same link and frames as the message link and the delta requests. It says what it did with **RESULT**
  (`0x22`: applied, confirmed, rolled back, refused, with a reason): the three request types phase 2 asks
  for. What it runs is **a message**, as phase 2 also asks: the line `cranium-update status` prints, with
  `"t":"os"` first, sent like `np` and `hb`.
- The job reports the download's progress, then "offered", "fetched" (bytes the Pi has read), "applied",
  and ends **SUCCEEDED** when the Pi confirms the new slot (or says it runs that version, off trial), or
  **FAILED** when it refuses the file or rolls it back, with its reason.
- The heartbeat's `pi` object gains `os`: what the Pi runs (version, slot, last result) and the file
  (state, the Pi's result for it, progress).
- A build without `--pi` has none of it: everything here is behind `CONFIG_APP_PI_DELTA`. Its RAM is
  unchanged; its flash, 16 bytes less ([Memory](#memory)).

## What phase 2 asks, and where it is

`docs/pi-tryboot.md`, "What the nRF side needs (phase 2)", against this work:

| Phase 2 asks | Here |
| --- | --- |
| nRF 1. **Storing the update** (a few MB; external flash, or the SD card of #196) | The delta updates' SD card (`pi_card.c`), in a new **file area** at its end, with a header of two copies in sectors no earlier layout uses ([The SD card](#the-sd-card)). Files up to 4 GiB − 1. External flash was not used: the card already holds the delta mirror, and a file of any size fits it |
| nRF 2. **Getting it from the cloud**: a job with URL, size, SHA-256; HTTPS with resume; check the SHA-256 before offering it | `"op":"pi_os"` ([The job](#the-job)); the delta updates' TLS range client and retries ([The download](#the-download)); the SHA-256 of the file **as read back from the card**, before it is offered |
| nRF 3. **Answering the Pi**: the manifest, and chunks from storage, at most about 490 bytes a frame | FILE_INFO (version, from, size, SHA-256, generation) and FILE_READ (480 bytes a frame, the frame's CRC over them), answered in the next transfer like every request on the link ([The link](#the-link-three-requests-and-a-message)). The manifest itself is the first member of the tar: the Pi reads it with FILE_READ |
| nRF 4. **Reporting** the Pi's version and each update's result (shadow and job status) | RESULT, and the Pi's status message; the job's IN_PROGRESS, SUCCEEDED and FAILED reports ([How a job ends](#how-a-job-ends)); `os` in the heartbeat's `pi` ([The heartbeat](#the-heartbeat)) |
| nRF 5. **Agreeing with #196** (the Pi is the SPI controller) | As the delta updates: the board is the SPI target on #58's link; the Pi drives every transfer |
| Pi 1. `cranium-update fetch`: ask, read the manifest first, decline what is not for this Pi, pull in chunks into `/data/cranium-ota/` with resume, run `apply` | Not here (`pi/` is Demetrius's). What it must do, step by step: [What `cranium-update fetch` does](#what-cranium-update-fetch-does). `tools/pi_os_sim.py` is a stand-in that does all of it against the board's real code |
| Pi 2. Frame types: "what update do you have", "bytes from offset X with a CRC", "here is the result" | FILE_INFO, FILE_READ, RESULT, byte by byte below |
| Pi 3. The Pi telling the nRF what it runs, at start and after each update: a new message type; `np`/`hb` unchanged | A message, `{"t":"os",...}` with the rest of `cranium-update status`'s line, sent by `cranium-link`'s own `Link` ([The Pi's status](#the-pis-status)); `os` stands in for the type's name until the Pi side picks one. `np` and `hb` are untouched |
| Cloud 1, 2: keep every release's images, make a delta from each version in use, pick the delta by the Pi's reported version | The console accepts boot and root source images, uploads them directly to S3, and starts an on-demand Fargate builder. It stores a signed full package and a signed delta from each earlier active release with source images. The Firmware page selects the delta matching `reported.pi.os.version`, or the full package when there is no matching delta. See `cloud/pi-os-builder/` and the Firmware page. |

## The job

```json
{ "op": "pi_os", "v": 1,
  "pi": { "version": "1.1.0", "from": "1.0.0", "size": 4194304,
          "sha256": "<64 hex: SHA-256 of the whole file>",
          "url": "${aws:iot:s3-presigned-url-v2:https://s3.<region>.amazonaws.com/<bucket>/firmware/pi-os-1.1.0-<sha256>.update}" } }
```

| Field | Rule |
| --- | --- |
| `version` | 1 to 31 of `A-Z a-z 0-9 . _ + -`, as `cranium_ota.py` versions (`1.1.0`) are |
| `from` | The same, or `null` for a full image. It must be there |
| `size` | 1 to 4,294,967,295 bytes: the file's |
| `sha256` | The file's, lowercase hex |
| `url` | Under the board's provisioned download prefix, as for firmware and `pi_delta` |

- Any other build answers `"op":"pi_os"` as `unsupported`, as it does any `op` it does not know.
- **One Pi job at a time**, of either kind: AWS IoT names the job in progress first, so another job named
  while one runs means it was withdrawn (as for `pi_delta`).
- **In-progress timeout:** the job waits for the Pi, which reads the file at its own pace and restarts
  twice (into the trial, and back if it fails). Give it hours, as for `pi_delta`.
- **The board does not judge the file.** It checks size and SHA-256 only; whether it is for this Pi (the
  version it runs, newer, the signature) is the Pi's to say, with RESULT "refused".

## The SD card

The delta updates' layout is unchanged; the file area is new and takes nothing they use. In 512-byte sectors:

| Where | What | New? |
| --- | --- | --- |
| 0 to 2047 | Not touched by the board (`tools/pi_image.py card` puts a partition table there) | |
| 2048, 2049 | Two copies of the delta state header (`CPDS`) | |
| **2050, 2051** | **Two copies of the file header (`CPOF`)** | **1.20.0** |
| 4096 onward | The delta slots, list, staging and mirror, as the delta updates lay them out | |
| **at the end of the card** | **The file, from a 1 MiB boundary, never below the end of the mirror's images** | **1.20.0** |

**Compatibility with cards the delta updates laid out:** sectors 2050 and 2051 sit between the state header
and slot 0, which they never write (`tools/pi_image.py card` leaves zeros there), so such a card simply has no file
until a `pi_os` job writes one. A header whose CRC fails, or that places its file where it cannot be
(inside the layout or the mirror's images, past the card's end), counts as no file. The two kinds keep out
of each other's way: a file is placed past the mirror's current image and any update in progress, and a
delta image that would reach the file takes its room if no job offers it ([How a job
ends](#how-a-job-ends)), or is refused with `too_large` if one does.

**The file header** (one sector, little-endian; the good copy with the higher sequence counts, and each
save goes to the other, so a save cut by a power cut leaves the one before):

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | Magic `CPOF` |
| 4 | 2 | Format, 1 |
| 8 | 4 | Sequence |
| 12 | 1 | State: 0 none, 1 downloading (or being checked), 2 ready (whole, its SHA-256 the job's) |
| 13 | 1 | The Pi's result for this generation: 0 none, 1 applied, 2 confirmed, 3 rolled back, 4 refused |
| 16 | 4 | Generation: one up each time a job takes the file area |
| 20 | 4 | Size in bytes |
| 24 | 4 | Bytes on the card: whole sectors, until the last |
| 28 | 4 | The job that took it: CRC-32 of its ID |
| 32 | 8 | The file's first sector |
| 40 | 32 | SHA-256 of the file |
| 72 | 32 | Version, padded with zeros |
| 104 | 32 | The version it updates from; zeros for a full image |
| 136 | 32 | The Pi's reason for its result, cleaned (below) and cut on a character, padded with zeros |
| 508 | 4 | CRC-32 (zlib's) of bytes 0 to 507 |

**The generation** identifies an offer. A new file starts the next one; so does another job for the same
file (redeployed after a refusal, say), which offers it anew with no result. The same job named again
(after a restart, or for a fresh URL) keeps it. The Pi keys everything it remembers on the generation.

## Streaming, with no SD card

`CONFIG_APP_PI_OS_STREAM`, on in `pi_delta.conf` (so in every `build.sh --pi` build) from firmware 1.20.2, for a
board whose SD card does not work or that has none. Delete that line from `pi_delta.conf` to go back to the card.

- **No download.** A `pi_os` job's file is recorded (size, SHA-256, version, the version it starts from, the next
  generation) and offered to the Pi at once. The job's reports go from `download` straight to `offered`.
- **The card is RAM** (`src/pi/pi_stream.c`). The file area's header is kept in two sectors of RAM; every other
  sector of the layout reads as an empty card's zeros; the file's own sectors come from three read-ahead windows of
  `CONFIG_APP_PI_OS_STREAM_WINDOW` bytes (1024 by default, so 3 KiB of RAM).
- **A FILE_READ the windows do not hold yet** asks for its window and is answered ERROR 5 with state 0 ("busy, send
  it again"), exactly as a busy card's. The update's thread, idle while a file is offered, fetches the window with
  one range request on its kept-alive connection. While the Pi reads the second half of a window, the next is asked
  for ahead. Why three windows: when the Pi hears "busy" its next FILE_READ is already sent, and a 480-byte read can
  cross into the next window, so two reads in flight can want three windows. With two, each pushed out the other's
  and neither was ever answered (`pi/tests/test_cranium_fetch.py`, `StreamFetch`, found it).
- **The URL.** A range the server refuses (403: the presigned URL has run out), or three that fail in a row, has the
  main loop ask the cloud for the job again every 10 s until a fresh URL comes; the Pi hears "busy" meanwhile.
- **What is checked where.** The board checks nothing of a streamed file. The Pi checks the whole file's SHA-256
  against FILE_INFO's, and the manifest's Ed25519 signature, before it applies anything, as it always does.
- **The Pi's side** (`pi/cranium_fetch.py`): a FILE_READ round answered "busy" is not a lost one. Up to `BUSY_READS`
  (600) rounds `BUSY_WAIT` (0.1 s) apart with nothing new, about a minute, before the run gives up; the timer's
  next run goes on from the `.part` file.
- **Limits.** Each window is a request over Wi-Fi, so expect kilobytes to tens of kilobytes a second: right for
  deltas, not for a full image of gigabytes. A board restart forgets the file (the next job report offers it again
  under a new generation, and the Pi sends its result again). A `pi_delta` job, which needs the card for its mirror,
  fails at once as `sd_absent`.
- **Tests.** `pi_delta_harness stream` runs the board's code with the windows filled from a file between transfers
  (`--fail-every N` fails every Nth fill); `StreamFetch` in `pi/tests/test_cranium_fetch.py` runs the Pi's real fetch
  and apply against it. `make -C firmware/tests/host test` also compiles `pi_delta_ota.c`'s streaming build
  against the host's stubs. Not yet run on a board.

## Releases made on the Pi, updates with no SSH

**Every release carries its own update services.** The root is read-only on a running Pi (overlayroot): anything
installed on it later is gone at the next boot. A card set up before the fetch timer existed (2026-11-20) never
took an update unless someone ran `cranium-update fetch` over SSH. `pi/bin/cranium-install-ota ROOT` installs the
services (confirm at boot, fetch every minute) and the root-owned code they run into a root file system;
`cranium-ab-setup` uses it for a new card, and `cranium-make-release` for the first release it makes, which every
later release inherits. Pi OS 1.5.0 is that first release, the **golden** one: a Pi on it, or on anything after
it, takes every update the console deploys with nobody logging in.

**Making releases.** `sudo pi/bin/cranium-make-release --from 1.4.0 --from-root-sha256 <sha> --out /data/rel
--install-ota 1.5.0 1.6.0` makes each release as a device-mapper snapshot of the one before (the running root
first, through a read-only loop device, as device-mapper cannot open a mounted partition), with a delta for each
step signed with a throwaway key; the real signature goes on where the Pi OS key is kept. No 6 GiB slot is copied
and the card is not changed. With `--keep` the snapshots stay up as `/dev/mapper/cranium-release-*`, the release
images that `scripts/console/upload-pi-os-images.py` can send to the console.

**A new Pi.** The console holds a release's own images (sent in parts by `scripts/console/upload-pi-os-images.py`)
and one release is **golden** (Make golden on the Firmware page, `POST /api/pi-os/{version}/golden`).
`scripts/console/golden-images.py --out images.json` fetches hour-long links to the golden images
(`GET /api/pi-os/golden/images`); on a Pi with the new card in a reader,
`sudo pi/bin/cranium-flash-golden --device /dev/sda --erase /dev/sda --from-console images.json` streams them
into slot A, checks each SHA-256 on the way and as a release hash on the card, and lays out the rest as
`cranium-ab-setup` does, with a fresh data partition (no Wi-Fi, no keys). `--boot`/`--root` take image files
instead (the golden images on a USB drive), and a file `--device` makes a card image. The new Pi then takes any
later release from the console: a delta from golden to it is made on demand when none is there.

**The way back.** A Pi takes no older version, unless the update is a **signed downgrade**: `"downgrade": true`
in its signed manifest (`cranium_ota.py make --downgrade`), a delta from exactly the release the Pi runs to an
older one; a full image is never one, so no old image can be replayed onto a Pi. `cranium-make-release --back-to
1.5.0 --back-boot … --back-root … --back-root-sha256 …` makes one on the Pi from a slot or from image files. The
console keeps it under `1.5.0-from-1.8.0` (a version is used once) and deploys it, as "Way back from 1.8.0", only
to boards whose Pi runs 1.8.0. The nRF needs no change: it checks that the Pi reports the job's version, never
that it is newer. A Pi's running OTA code must know downgrades (cranium_ota.py from console 2.31.22's PR on).

**On the console.** The Firmware page has a part for each kind of update, "Board firmware (nRF)" and "Raspberry
Pi OS", with the same things in the same order inside, each drawn by one function for both kinds (`views.js`): the
upload, the versions and releases, the deployments. At its top each kind says what is current of it: its newest
release that can be deployed and how many boards, or Pis, run it.

- **The upload** is the board firmware's panel (`uploadFrame`), in a fold, "Upload, verify, deploy", open when the
  page opens and held open while a file is in hand: a strip of three stages, a drop zone, and beside it what is
  checked where. The strip follows the Pi OS upload's own stages: choose a file or images, the server checks or
  builds it, deploy it to boards. The `.update` file is dropped on the zone or chosen in it; in hand it shows what
  was read of it (version, what it starts from, size, SHA-256), and once checked it offers Deploy this release.
  Under it is the second way, a release built from its boot and root images, each in a small drop zone of its own.
  The inputs, limits, progress and refusals are the ones the two forms had.
- **What is checked where** (`piOsTrustPanel`) says what is so of Pi OS, in the board firmware's form: signed when
  made, with the project's Pi OS key (`cranium_ota.py make`, or the console's builder for a release built from
  images); checked on upload by the server; checked by the Pi before it writes its spare slot. The server checks a
  signature only where the console has the public half of the key (`signatureKey` of `GET /api/pi-os`): without it
  the panel says that this console checks the file and no signature, and that the Pi does. A viewer has this panel
  to read, as in the board firmware's part.
- **Versions and releases** is one list (`versionsAndReleases`), open when the page opens for both kinds: the
  timeline card, "Releases", the search bar and the rows. A reader may fold either: it stays as they left it while
  the page refreshes, and the browser keeps it for their next visit; it is held open while its search or filters
  are set. The Pi OS bar searches by version, notes, who uploaded it, what the release holds and why it was
  stopped, and filters by state (active; uploading or building; failed or refused). Its filters are a named set
  beside the page's own, in the same address: `#/firmware?status=revoked&pi.status=active`
  ([search-filters.md](search-filters.md)).
- **A Pi OS release** is drawn as a firmware release is: its version and state (Active, Images uploading, Building
  packages, Build failed, Refused), what it holds in the place of a firmware release's board type (Full image,
  Delta from 1.2.1, the number of deltas with a full package), its size, who uploaded it, its SHA-256 with a copy
  button, its buttons (Deploy, Make golden, Images, Delta from…) and its Details: each package's size and digest,
  its own images, the signature. Golden, Way back, Images held and a delta being built are badges on the row.
- **Deploy** opens the three steps of a firmware deployment (Release, Boards, Review): a board is listed with what
  its Pi runs and, where it cannot take the release, why not; one with an update that is not over is locked, with
  the way to that deployment, as in a firmware deployment.
- **Deployments.** Each part lists the deployments the console reads of its kind (the 25 newest of board firmware,
  the ten newest of the Pi OS) in a fold, "Deployments (n)", open when the page opens, in the same row (its state,
  who started it and its boards by how each went), and ends in the same line, which leads to the Deployments page,
  where they are searched and filtered. The Firmware page reads the board firmware's with everything else it reads:
  every 30 s, and every 15 s while a Pi OS deployment is under way or a board is at work on one of board firmware.
  The Deployments page has the same two titled parts, each with its deployments under a search bar of its own
  (`#/deployments?status=ended&pi.status=underway`); it reads `GET /api/pi-os` for the Pi OS ones, as seldom as the
  releases and every 15 s while one is under way. New deployment on that page is the board firmware's; a Pi OS
  deployment starts from its release.
- **A Pi OS deployment's row** opens a page of its own (`#/deployments/pi-os-…`), as a firmware deployment's does:
  a card for each board, as for a firmware update, with the six steps the job's reports tell apart (Board has it,
  Offered to the Pi, Pi reading, Pi writing its slot, On trial, Kept), the bar while the board downloads or its Pi
  reads, the way back when it stopped, and Cancel deployment.

The older Pi image packages stay under "Raspberry Pi images", inside the Raspberry Pi's part.
`node cloud/dev/preview.mjs --scenario firmware-and-pi-os` shows both kinds on these pages: the board firmware
history of the `revoked` scenario, then the boards with a Pi of the `pi-os` scenario.

## The download

`pi_os.c`, on the delta updates' thread, through their TLS client (`pi_delta_ota.c`). Every call starts from
what the card says.

1. **Take the file area.** The file the card holds already, if it is the job's (size, SHA-256, version,
   from); otherwise a new one, placed at the end of the card, saved as "downloading" with nothing counted.
   The header is saved before any of the file is written.
2. **Download** the rest in one range, from the first byte the card does not hold. A sector at a time
   onto the card (the last padded with zeros); the header counts them every 64 sectors (32 KiB) and when
   the transfer ends, for whatever reason. A sector is always written before a save counts it.
3. **Check:** read the whole file back from the card and hash it. The job's SHA-256: the header says
   "ready". Not: nothing on the card counts any more, and it is downloaded once more; wrong twice, the job
   fails with `digest_mismatch`.

| What breaks | What happens |
| --- | --- |
| Power cut, at any write | The next call goes on from the last save: at most 64 sectors come again. The card never says "ready" for bytes that are not the file (the test cuts the power at each of 58 writes in turn, from a blank card and from one that holds another file) |
| Connection lost, URL expired, server short | `download_failed` for this call: what reached the card is saved, the board asks for the job again (a fresh URL), waits 10 s × attempts, and goes on. 10 attempts in a row with nothing new fail the job, as for `pi_delta` |
| The file comes wrong, or the card stores it wrong | Found when it is read back; downloaded once more; twice fails the job (`digest_mismatch`). Never offered |
| No room past the mirror's image | `too_large`; the card is not written |
| Card taken out | `sd_absent` (or `sd_io`); a job for the same file later goes on from the card |
| Withdrawn | Stops at the next piece, nothing reported; the card keeps its progress |

## The link: three requests and a message

**The same link and rules as the delta updates** ([The SPI protocol](pi-delta-update.md#the-spi-protocol)): the Pi is
the SPI controller, every transfer is 512 bytes each way, frames are #58's (`CL`, version 1, type, session,
seq, ack, length, payload, CRC-32 of everything before it), and **the board answers each frame in the next
transfer**. A request's answer has its type with `0x80` set and its seq; a refusal is ERROR (`0xff`), whose
payload names the request's type. Anything else (DATA, POLL, a damaged frame, nothing) gets the message
link's STATUS, so POLL's answer is always STATUS. An answer carries the message link's session and ack.
Numbers are little-endian. **Every request is safe to send again**: FILE_INFO and FILE_READ only read;
RESULT stores the same thing twice. What the Pi runs is not a request: it is a message ([The Pi's
status](#the-pis-status)).

| Request (Pi to board) | Type | Payload | Answer (board to Pi) |
| --- | --- | --- | --- |
| FILE_INFO | `0x20` | none | `0xa0`, 116 bytes, below |
| FILE_READ | `0x21` | offset u32, length u16 (1 to 480), 0 u16: 8 bytes | `0xa1`: generation u32, offset u32, length u16, 0 u16, size u32, then *length* bytes |
| RESULT | `0x22` | code u8, *n* u8 (0 to 255), 0 u16, generation u32, version 32 bytes (zero-padded), then *n* bytes of reason: 40 + *n* bytes | `0xa2`, 8 bytes: generation u32, state u8, kept u8 (1 if the board kept it), 0 u16 |

**FILE_INFO** (116 bytes):

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 2 | Protocol version, 1 |
| 2 | 1 | State: 0 no file, 1 downloading (or being checked), **2 offered**, 3 held (whole, but no job offers it now) |
| 3 | 1 | Flags: 1 a full image (no version it updates from), 4 no card (the rest says nothing) |
| 4 | 4 | Generation |
| 8 | 4 | Size in bytes |
| 12 | 4 | Bytes on the board's card so far (state 1) |
| 16 | 1 | The result the board holds for this generation (RESULT's codes; 0 none) |
| 17 | 3 | 0 |
| 20 | 32 | SHA-256 of the file |
| 52 | 32 | Version, zero-padded |
| 84 | 32 | The version it updates from, zero-padded; zeros for a full image |

**Only state 2 may be read.** A file is offered while a job waits for the Pi, and only then: one whose job
ended, was withdrawn, or has not come back after the board restarted is held (state 3), and FILE_READ is
refused. Until the board has read its card after starting, FILE_INFO says no card.

**RESULT codes:** 1 applied (written into the spare slot; the Pi restarts into it on trial), 2 confirmed,
3 rolled back, 4 refused (not installed: not for this Pi, not newer, bad signature, or anything else
`apply` refused). The board **keeps** a RESULT (with the file's header, on the card, so a restart loses
nothing) when it names the generation the card holds, ready, and that file's version; it answers any
other well-formed one with kept 0 (a result for a file the board no longer holds). The reason is the Pi's
text, taken as #58 takes a message: up to any zero in it, cleaned with `pi_rx_clean_text()` (control
characters and bytes that are not valid UTF-8 become `?`; valid UTF-8, such as a file name `apply` quotes,
stays as it is), and kept to its first 32 bytes with `pi_rx_text_cut()`, which never cuts inside a
character. Then `"` and `\` become `?` too, for the JSON reports.

### The Pi's status

What the Pi runs goes as **a message**, a DATA frame like `np` and `hb`, sent by `cranium-link`'s own
`Link.send()` (delivered once, acknowledged by STATUS), as phase 2's Pi item 3 asks: the line
`cranium-update status` prints (`cranium_ota.status()`), with `"t":"os"` first, as the Pi's other messages
start. Compact, as the collector writes its messages; a space after each colon, as `json.dumps()` writes
by default, is fine too:

```json
{"t":"os","slot":"b","version":"1.1.0","trial":true,"pending":null,"default":"b","last":{"slot":"b","version":"1.1.0","since":1764400000,"result":"confirmed","at":1764400300}}
```

The board takes `slot` (`a` or `b`), `default` (`a`, `b` or null), `trial` (true or false), `version`, and
`last.result`: his `confirmed` and `rolled back` (with a space) are RESULT's codes 2 and 3, and anything
else, or no `last`, is none. A `version` the Pi's `version_key()` would not take (whole numbers between
dots, at most 31 characters), or null, is kept as not known. A status without a good `slot`, `default`
or `trial`, or with anything after its object, is not taken, and the last one stays. Nor, without being
parsed at all, is one nested deeper than his line (two levels: `last` and `pending` are objects in it) or
holding more than 32 values (his has at most 16): cJSON calls itself for each level, about 100 bytes of the
link's stack a level, and takes an item of the heap for each value. **On trial**, for
the board, is `trial` with the running slot not the default one: `status` says `trial` for the whole boot
that tryboot started, also after `confirm` has kept the slot (and made it the default), until the Pi next
restarts; with the default not known, `trial` alone counts. The board keeps the slot, that on-trial, the
last result and the version in RAM: a board that restarts knows nothing until the Pi sends it again, so
send it at the start of every run. If the card is busy when it comes, the board keeps it until the next
message or request.

The type's name, `os`, stands in until the Pi side picks one ([question 10](#questions-for-the-pis-side)).

**ERROR** (12 bytes, as the delta requests'): code u8, the file's state u8 (FILE_INFO's), 0 u16, the file's generation
u32, the request's type u8, 0 × 3.

| Code | For the file requests | What the Pi does |
| --- | --- | --- |
| 2 `bad_request` | A payload of the wrong length, a reserved field not 0, a length of 0 or over 480, a RESULT code out of range, a RESULT whose length is not 40 + *n* | Fix the request: it will never be taken |
| 4 `no_image` | FILE_READ with no file offered (none, or held) | Ask FILE_INFO again later |
| 5 `updating` | FILE_READ while the file is downloading or being checked; or, **with state 0 and generation 0, any request while the card was busy** for 150 ms (the update's thread writing it) | Ask FILE_INFO again later; with state 0, send the same request again |
| 6 `out_of_range` | FILE_READ past the file's end | A bug on the Pi's side |
| 7 `card` | No card, the card could not be read or written, or (just after the board starts) the link not yet set up | Send it again later |

**Retries.** As the delta requests': an answer whose CRC fails, STATUS where an answer was due, or an answer with
another seq or type, and the request goes again (the stand-ins try 5 times). Use seq 1 to 65535, never 0,
which STATUS carries. **READY** is back within `cranium-link`'s 0.5 s (its `READY_TIMEOUT`): a request
waits at most 150 ms for the SD card, and is otherwise answered ERROR 5 with state 0, to be sent again.
And as for the delta requests ([What the Pi's side needs for the
shared link](pi-delta-update.md#what-the-pis-side-needs-for-the-shared-link)): one process at a time on
the spidev (a lock around each request and the transfer that brings its answer), and a `--status` health
check that tries twice.

**Speed, estimated:** a FILE_READ every transfer, pipelined, 480 bytes per transfer: about 240 to 480 KB/s
at 8 MHz, so a 5 MB delta in 10 to 20 s. `cranium-link` clocks at 1 MHz unless told otherwise (`--hz`): a
transfer then takes 4.1 ms, so at most about 115 KB/s, and a 5 MB delta takes about a minute. A full
image of several GB would take hours. Not measured.

## What `cranium-update fetch` does

One run, at boot after `cranium-update-confirm` and then every minute or so (it costs two transfers when
nothing is offered). `tools/pi_os_sim.py` does every step against the board's code. In
`/data/cranium-ota/` it keeps a small state: the generations it has handled and with what result, a result
not yet answered, and the partial file.

1. **A result not yet answered** (the Pi restarted before the board's answer came): send that RESULT first.
2. **Its status**: the line `cranium-update status` prints, as a message (`{"t":"os",...}`,
   [The Pi's status](#the-pis-status)), sent with `cranium-link`'s `Link.send()`.
3. **FILE_INFO.** Nothing to do unless state is 2 (offered). A generation it has handled already: stop
   (its result went with it). **No new offer while a trial is undecided:** while `status` has `pending`
   set, or says `trial` with the running slot not its `default`, take no generation it has not handled
   yet and send no RESULT for it; stop. `apply` refuses then (`this boot is a trial: confirm or roll it
   back before the next update`), and a RESULT refused would fail a job whose file is good. **Once
   `confirm` has kept the slot** (nothing pending, the running slot the default) the trial is decided,
   and the next offer goes in that same boot, though `status` says `trial` until the Pi restarts
   ([question 7](#questions-for-the-pis-side), decided). The trial's own RESULT (step 9) goes first.
4. **Not for this Pi, before reading any of it:** `version` not newer than the one it runs
   (`version_key`, as `apply` compares), or `from` set and not the version it runs: RESULT refused, with
   the reason in `apply`'s own words (`1.1.0 is not newer than the running 1.2.0`; `the running slot's
   boot partition is not 1.0.0: this delta does not apply to it (a full image does)`). Stop.
5. **Read** with FILE_READ from where its partial file (`<sha256>.part`) ends, 480 bytes at a time,
   pipelined: each transfer carries the next FILE_READ and brings the last one's answer; the last answer
   comes with a POLL. **Every answer's generation must be FILE_INFO's**; if it changes, or FILE_READ is
   refused with `no_image` or `updating`, the offer changed: stop and start again from 3, later. **Keep
   the partial file while FILE_INFO names the same SHA-256** (it is named by it): after the board restarts,
   or its card is put back, the same file is held (state 3) for a moment before its job offers it again,
   perhaps under another generation, and those bytes are still good. Drop it only for another SHA-256.
   Write each piece at its offset; fsync now and then.
6. **The whole file's SHA-256** must be FILE_INFO's. If not: delete it and start again (a few times at most).
7. **`apply`** it (`apply_update(..., reboot=False)`): the signature, the manifest against the running slot,
   the new slot written and checked. If it raises `UpdateError`: RESULT refused, with its message. Stop.
   The message's first 255 bytes go (*n* is one byte), cut on a character boundary; the board keeps 32
   of them. **The file's fault is an `UpdateError`**: a file that is not a tar, or a manifest that is not
   what `make` writes, is `bad_file: ...`, refused at once, as the same bytes fail the same way. **The
   Pi's own errors are not** (an `OSError` such as `/data` full or an I/O error, `MemoryError`, anything
   else): send no RESULT, keep the file, and try again on the next run, at most **3 runs for one
   generation** (counted in fetch's state); on the third, RESULT refused with `local: <the error>`, so
   the job fails with the reason instead of waiting out its timeout. For `/data` full, delete other
   generations' `.part` files before trying again ([question 8](#questions-for-the-pis-side), decided).
8. **RESULT applied**, then `reboot '0 tryboot'`. Keep the generation with the pending update in
   `state.json` (or beside it), so that the next step knows which one it was.
9. **After the trial** (`confirm` has run at boot): RESULT confirmed, or rolled back with the reason (the
   health check that failed), for that generation and version. Then its status again. A run does this
   before step 3, as it does step 1: confirmed goes in the boot that tryboot started, where `status` still
   says `trial` (or in the next boot, if the Pi went down before a run sent it), and rolled back in the old
   slot's boot, where step 3 would find the generation handled already and stop.

A RESULT goes again until its `0xa2` answer comes; *kept* 0 means the board no longer holds that file, and
there is nothing more to tell it.

## How a job ends

The job's reports (`statusDetails`, every value a string), from `pi_delta_ota.c` with the details built in
`pi_os.c`:

| When | Status | Details |
| --- | --- | --- |
| The job starts | IN_PROGRESS | `step: download` |
| Every 30 s while downloading or checking | IN_PROGRESS | `step` (`download`, `verify`), `progress` (%), `done`, `total` (bytes) |
| Checked, offered | IN_PROGRESS | `step: offered`, `generation`, `read: 0`, `total` |
| The Pi reads it (at once, then at most every 30 s) | IN_PROGRESS | `step: fetched`, `generation`, `read` (bytes the Pi has read, the furthest), `total` |
| RESULT applied | IN_PROGRESS | `step: applied`, ... |
| RESULT confirmed, or its status says it runs the job's version off trial | SUCCEEDED | `pi_version`, `generation`, `bytes` (downloaded for this job since the board last started, over every retry), `read`, `running` |
| RESULT refused or rolled back | FAILED | `reason` (`refused`, `rolled_back`), `pi_reason` (the Pi's, cleaned), `step: result`, `running` |
| The download fails | FAILED | `reason` (`download_failed`, `digest_mismatch`, `too_large`, `sd_absent`, `sd_io`), `step`, `running` |

- **A Pi that already runs the version** (its last status says so, off trial) ends the job SUCCEEDED at
  once, with nothing downloaded.
- **A restart of the board** while the Pi is on trial: the job comes back in progress, its file is still
  on the card under the same generation, and it is offered again. A RESULT the Pi sent meanwhile is on the
  card already; one it sends later is taken; and if the Pi's next status shows it runs the version, the
  job succeeds.
- **The card taken out** while the file is offered: the Pi gets nothing. Whatever card goes in next,
  the job takes its file again, as at its start: the same card's file, with this job's tag, is offered
  again at once; another card's file is never offered, nor its result taken for this job, even with the
  same generation (each card counts its own), and the job's file is downloaded onto it.
- **The file stays on the card** after the job, held: the Pi is offered nothing without a job. A delta
  update whose image would reach a held file (or one left downloading) takes its room: the file is
  dropped (the card says it has none; its generation goes on) and a later `pi_os` job downloads it again.
  A file a job offers now is never dropped; the delta job then fails with `too_large`.

## The heartbeat

A Pi build's `pi` object ([The card in the shadow](pi-delta-update.md#the-card-in-the-shadow)) ends with
`os`:

```json
"pi": { "card": "ready", "version": "2026.11.24-1", "generation": 3, "step": "idle", "done": 10, "total": 10,
        "os": { "version": "1.1.0", "slot": "b", "last": "confirmed",
                "file": "ready", "result": "none", "done": 4194304, "size": 4194304 } }
```

| Key | Value |
| --- | --- |
| `version`, `slot`, `last` | The Pi's last status: what it runs, `a`/`b`, and the last result in its state (`none`, `confirmed`, `rolled_back`: the board's own spelling of his `rolled back`). `""`, `""`, `none` before it has sent one since the board started |
| `file` | `none`, `downloading` (or being checked), `ready` (offered to the Pi now), `held` (whole, no job offers it) |
| `result` | What the Pi said it did with that file: `none`, `applied`, `confirmed`, `rolled_back`, `refused` |
| `done`, `size` | Bytes of the file on the card, and its size; 0 and 0 with no file |

**Size.** At its longest the `pi` object is 305 bytes (`PI_DELTA_REPORT_MAX` is 306 with the terminating
zero, from 143): the heartbeat's buffer is 711 bytes in a Pi build (on the main loop's stack, of 6 KiB),
and the shadow document 736 bytes (`CLOUD_REPORTED_MAX` 713). `main.c`'s `BUILD_ASSERT` checks the longest
heartbeat fits the document; `test_app.c` and `test_pi_os.c` check the longest is exactly that.

## Memory

From local builds of the branch that became #58 on 2026-11-29
(`scripts/firmware/build.sh --keep --no-upload --without-key`, with and without `--pi`), read with
`tools/memory_budget.py`. The Pi build has the delta updates, these OS updates and plays together, as in the merged
#58.

| Build | App flash free (of 794,474) | App RAM free (of 405,504) | MCUboot flash free | TF-M flash / RAM free |
| --- | --- | --- | --- | --- |
| Default (Bluetooth, the message link, no Pi updates, no plays), this branch | 33,194 | 1,860 | 12,484 | 552 / 12,532 |
| Default, #58's head alone (0e5f6da8), for comparison | 33,178 | 1,860 | 12,484 | 552 / 12,532 |
| `--pi` (delta and OS updates, plays, no Bluetooth), this branch | 90,170 | 18,128 | 12,484 | 552 / 12,532 |
| `--pi`, OS updates before matching #58 and without plays, for comparison | 91,850 | 18,448 | 12,484 | 552 / 12,532 |
| `--pi`, delta updates only, for comparison | 98,338 | 18,880 | 12,484 | 552 / 12,532 |

**The default build pays nothing**: 16 bytes more flash free than #58's own head, and the same RAM (LTO
places code between functions). Everything here is behind `CONFIG_APP_PI_DELTA` and `CONFIG_APP_PI_PLAYS`,
both off in that build; the job record's `pi_from` is only in a Pi build. #58's floors (32,768 / 900) hold,
426 and 960 bytes above, and are unchanged.

**The OS updates take about 6.4 KB of flash and 432 bytes of RAM** in a Pi build. The flash, from the
builds' symbols (LTO moves code between functions, so roughly): the download, its read-back check and the
placement (about 1 KB, in the update's thread), the three requests (about 700 bytes, in the link's work), the
job's offer and its watch for the Pi's result (about 780), the file header's format, open, load and store
(about 1.3 KB), the job document and the heartbeat's `os` (about 700), and the reports' text. The RAM: the
shadow document's 160 more bytes for `os`, the job record's `from` in its two copies (64), the card's file
state and the Pi's status (108), the job's own state, and the engine (48 bytes, packed from 80).

**Matching #58 and plays add about 1.7 KB of flash and 320 bytes of RAM** to that: plays about 550 bytes of
flash and 270 of RAM (the play's `np`, whole up to 255 bytes, in a buffer of its own beside #58's `last_np`,
and its counts), and taking the Pi's status as a message (cJSON, his status line's keys), the card's lock
with a time limit and the busy answer about 1 KB of flash and 40 bytes of RAM (the status kept until the
card is free), and the bound on what cJSON is given (112 bytes).

**Floors:** in `tools/memory_budgets.json` the Pi build's flash floor goes from 91,648 to **90,112** (3
steps of 512), and its RAM floor from 18,432 to **17,920** (one step), for plays and the status message; the
build keeps 58 and 208 bytes above them. **Lowering a floor is the owner's call**: this proposes it and
says why. Both floors are the Pi build's, which only this work builds; the default build's are #58's and
unchanged.

## Tests

| Where | What | Count |
| --- | --- | --- |
| `make -C firmware/tests/host`: `pi_os_tests` | The file header (every field, every refusal, a reason with `"`, `\`, controls and UTF-8 cleaned); the download onto a blank card, the same job again (nothing downloaded), another job for the same file (offered anew), another file, a full image, a whole number of sectors; **the power cut at each of 58 writes in turn**, from a blank card and from one holding another file, each resuming in one call with at most a save's worth again and never "ready" with the wrong bytes; a lost connection, a short server, a withdrawn job (half way, and before it starts), the card pulled and put back, a card that cannot be written, no card; a wrong SHA-256 (twice, then refused, nothing kept), a byte wrong from the server once, a bit stored wrong once; next to the delta updates' mirror (placed past it, the mirror and its state untouched, a delta image that would reach the file refused), a file too large, a header that points into the mirror, a torn newer copy, a failed save leaving RAM as it was, garbage where the header goes; **every file request**: before the link has a card, a card not read yet, no file, downloading, held, offered, the whole file in 480-byte pieces, nine malformed or out-of-range FILE_READs, malformed RESULTs, a RESULT for another generation or version, kept ones (on the card after a reopen), a long and dirty reason, a card that cannot be written; the Pi's status as messages (before there is a card, the Pi's other messages, ten that are not whole or not first with their type, on trial and kept, his `confirmed` and `rolled back`, a version his `version_key()` would not take, spaces after the colons); a card held longer than the link waits (ERROR 5 for FILE_INFO, FILE_READ and RESULT, the status kept until it is free); a new file where the old one was with the link's cache full (the card open all along), a full image's flag, the card taken out and put back, a header that cannot be read, a message between requests; what a job decides from each result and status; each report's JSON; the heartbeat's `os` in each state, at its longest exactly `PI_DELTA_REPORT_MAX`; the job document (14 bad ones); the delta update's progress report, which now shares the same function; a header whose place wraps around 64 bits; a delta image taking a held file's room (never an offered one's), alone and through a whole delta update; the bytes of a job counted over its calls; a Pi on trial only while the slot it runs is not its default (`status` says trial until the restart after `confirm`); a reason as long as *n* can say, cleaned with #58's rule (UTF-8 kept) and cut on a character; Pi versions as `version_key()` takes them, in the job (seven more bad ones) and on their own; a status nested deeper or holding more than his line can, refused before cJSON allocates anything (a frame of brackets, an array a value too long), and his line at its fullest taken | 843 checks |
| `make -C firmware/tests/host`: `pi_delta_ota_tests` | The board's glue (`pi_delta_ota.c`, the real source) with the card in memory, a cloud that records the job's reports, no network, and the update's thread run until it waits: a `pi_os` job whose download keeps failing ends FAILED after 10 calls in a row, also after a delta job fetched blocks; a card swapped while a file is offered, for one with the same generation and a stored "confirmed": neither its file nor its result is taken, the job's file goes onto it, and the first card put back is offered again at once and ends the job with its own result; the same card taken out and put back; a withdrawn job | 52 checks |
| `pi_delta_tests`, `app_pi_tests`, `pi_rx_frames_tests`, `pi_rx_frames_delta_tests`, `host_tests` | The delta updates', with `os` in every card report and the longest heartbeat, every answer checked against #58's `pi_frame_encode()`, and a READ on a held card; `0x20` to `0x22` taken in a Pi build and unknown in any other, `0x23` unknown in both; `"op":"pi_os"` unsupported in a build without Pi updates | 1046, 13,964, 45, 46, 482 checks |
| `firmware/tests/hil/test_pi_os.py` | The board's C code on the host (`pi_delta_harness os-update` and `serve --offer`) and `tools/pi_os_sim.py` as the Pi, with update files laid out as `cranium_ota.py make` writes them and signed with Ed25519: an update end to end (status, offer, read, signature, applied, trial, confirmed, status; the board keeps the result across a restart); a file that is not a tar refused at once (`bad_file`); an error of the Pi's own tried again, then refused with `local: ...`, and one that clears installing; the status as his `status()` line, a message delivered once; nothing without a job; the Pi cut off half way and going on; refused before reading (wrong `from`; not newer), with `apply`'s words; a bad signature; rolled back; a full image; a noisy wire with messages between the requests; a result sent again after a Pi restart; six malformed requests, and `0x23` no request now; a card busy for every seventh request, asked again; the download with a lost connection and a power cut; a wrong SHA-256 never offered; a delta image and an OS file on one card, each taken by its own stand-in; the next update installed in the boot that tryboot started, once its trial was kept, and none taken while a trial is undecided; a reason longer than *n* can say, its first 255 bytes cut on a character boundary (backing up out of a character, and all 255 when it ends on one); a restart during a trial not kept yet, which the stand-in refuses | 24 tests |
| `firmware/tests/hil/test_pi_os_tryboot.py` | The Pi's own `pi/cranium_ota.py` (read with `git show` when the tests run, never copied here; skipped, saying so, without it) on both ends of the board's C code: `make` builds and signs a real update (throwaway Ed25519 key, small images), the board downloads and offers it, it is read back whole over FILE_READ (its manifest and signature first, checked with the Pi's own `verify`), and the Pi's `apply`, on files that stand for its partitions as in its own tests, checks and installs the bytes the board served; its `status` line, sent by his `Link` as a message, before, on and after the trial, `confirm` kept and rolled back, a full image, and `apply`'s three refusals (another key, not newer, another starting point) as RESULT with its words; `pi/cranium_link.py` sending before every request of a whole update, and its `--status` right after a request whose answer nobody took; its `apply` refusing an update while the trial is undecided and installing the next one from the board in that same boot once `confirm` has kept the slot; a file that is not a tar refused with its `bad_file` words | 10 tests |
| `firmware/tests/hil/test_pi_delta.py` | The delta updates', on #58's frames and `Link`, and a card busy for every fifth request | 20 tests |

All 47 host suites the Makefile's test recipe names pass, built and run one target at a time (#58's aggregate `test` target stops at its line 44, a literal `\n`, which is his to fix). CI is off (GitHub Actions is paused); all of it was run locally.

## Questions for the Pi's side

All eleven were settled with Demetrius's `cranium-update fetch` (`pi/cranium_fetch.py`); his answers are in the table
at the end of [`pi-tryboot.md`](pi-tryboot.md#phase-2-the-update-comes-from-the-nrf), and 7, 8 and 9 are marked
decided below. The questions are kept as they were asked.

1. **The generation across the trial.** Step 8 asks `fetch` to keep FILE_INFO's generation with the
   pending update, so that the RESULT after the trial names it. Is `state.json`'s `pending` the place, or a
   file of `fetch`'s own?
2. **`apply` without its reboot.** `fetch` sends RESULT applied before the restart, so it needs
   `apply_update(reboot=False)` and then the reboot itself. Is that how you want it, or should `apply`
   send it?
3. **Refused versus not for me.** The board fails the job on any refusal. A Pi that is simply on another
   version (the cloud picked the wrong delta) fails it too, with the reason. Fine, or should "not for me"
   be a code of its own, for the console to send the right file?
4. **Health check and the link.** The trial's health check is `cranium-link --status`; `fetch` and
   `cranium-link` must not both drive the spidev at once (a lock, as in the delta updates' notes). Which lock file?
   `test_pi_os_tryboot.py` shows why: `--status` is one POLL and takes only STATUS, so right after a
   request whose answer nobody took it prints `no status frame: {'bad_reply': 1}` and exits 1 (the next
   one passes). `confirm` tries again every 10 s, so one costs 10 s of the trial; a second POLL in
   `--status` would cost nothing.
5. **Reason text.** The board keeps 32 bytes of it (UTF-8 as the Pi sent it, cut on a character). `apply`'s refusals run 19 to 110 bytes (`the
   signature does not match the Pi OS signing key`, `1.1.0 is not newer than the running 1.2.0`, `the
   running slot's root partition is not 1.0.0: this delta does not apply to it (a full image does)`, and
   110 for a card that is not A/B). RESULT takes any reason *n* can say (255 bytes; 64 before), so `fetch`
   can send `str(e)` (its first 255 bytes: a message that quotes a file name can be longer), but the board
   keeps `the signature does not match the`, `1.1.0 is not newer than the runn` and `the
   running slot's root partitio`. A short word first (`signature`, `not_newer`, `wrong_start`), or more
   room on the board (32 bytes more of RAM in a Pi build, which is 16 bytes above its floor)?
6. **The SPI clock.** `cranium-link` clocks at 1 MHz by default: about 115 KB/s at most for FILE_READ.
   This page's and the delta updates' estimates assume 8 MHz, not tried on the board's SPI target. Will `fetch` use
   `--hz`, or is a minute for a 5 MB delta fine?
7. **Another update in the boot that tryboot started. Decided (#58):** `apply` takes an update once
   `confirm` has kept the slot, in that same boot. It refuses only while a trial is undecided (an update
   `pending`, or a tryboot into a slot that is not the default), no longer for the device tree's tryboot
   flag alone, which stays set until the Pi restarts: a Pi left running after a good trial took no update,
   and its job timed out with no reason. `confirm` does not restart the Pi itself: a DJ unit must not
   restart on its own after coming up from a trial. In `pi/cranium_ota.py` (`trial_undecided()`); step 3 above, and
   `test_pi_os_tryboot.py`, follow it.
8. **Errors that are not `UpdateError`. Decided (#58):** by whose fault it is. The file's (not a tar, a
   manifest not as `make` writes it): `apply` raises `UpdateError("bad_file: ...")`, and `fetch` refuses at
   once, since the board has checked the SHA-256 and the same bytes fail the same way. The Pi's own (an
   `OSError` such as `/data` full, an I/O error, anything else): no RESULT, tried again on the next run, 3
   runs at most for one generation, then refused with `local: <the error>`. Step 7 above, and
   `tools/pi_os_sim.py` (`LOCAL_TRIES`).
9. **Where the file waits. Decided (#58): the SD card**, as this work has it. Every Pi build already needs
   the microSD breakout for the delta updates' mirror ([The SD card](pi-delta-update.md#the-sd-card)), so
   the OS file costs no new hardware. A partition in external flash would change a layout that boards in
   the field cannot change by an update, share the flash with MCUboot's secondary slot and the golden
   image, and, at about 6 MB, still need the card for full images and larger deltas: two code paths for
   one feature. To revisit only if Pi OS updates are wanted on a board without the delta updates' card.
10. **The status message's type.** Phase 2 asks for a new message type for what the Pi runs; its name is
    yours to pick. The board takes `{"t":"os",...}` for now (`PI_OS_STATUS_TYPE` in `src/pi/pi_os.h`, and
    `STATUS_TYPE` in `tools/pi_os_sim.py`), the rest being `status()`'s own keys. Keep `os`, or another?
11. **A reason for a rollback.** `confirm` keeps no reason in `state.last` for a trial that failed its
    health check, while RESULT rolled back carries one. `fetch` sends `health check failed` (the stand-in
    does too). Should `confirm` keep what failed?

## Untested on hardware

What ran, on the nRF7002 DK CRDEMI0001 and its Pi 5, with the streaming Pi build (no SD card): #445 on 2026-11-30, Pi
OS 1.4.0 to 1.5.0 and then 1.6.0, each deployed from the console and kept, the second with nothing done on the Pi;
and #458 on 2026-11-30, 1.6.0 deployed while a song was playing (the Pi waited, then restarted and kept the trial),
and a play reaching the console after the update. Pi OS releases up to 1.12.3 were later put on the console,
the last ones for the final demo; git holds none of those versions, so this page does not record their runs. The first golden card
and its demo are in [`demo-pi-setup.md`](demo-pi-setup.md).

What never ran, when the project ended on 2026-12-01: the card path of this page, on a board, a card or a Pi. Every
item below needs the SD card, which the streaming build leaves out:

- The file area on a real SD card through Zephyr's SD host: placement at the card's end, single-sector
  writes, the read-back check's time for a few MB.
- The download onto the card over TLS from S3 with range requests (the same client as the delta updates, which has
  not run either).
- READY's timing while a FILE_READ waits up to 150 ms for the card, and the speed estimate above.
- A restart of the board while the Pi is on trial with the card's file, and the heartbeat's longer `pi` with the
  console.
- The stacks: the update thread's (5 KiB, TLS) and the link queue's (2 KiB) with these requests; from the
  build's code the link queue takes at most about 1.4 KB, the Pi's status about 1,140 bytes of it.
  `take()` and `verify()`, which hold a decoded header (about 180 bytes) and a SHA-256 state, are kept out
  of line so that neither is on the stack below the TLS download; not measured.

The Pi's side, `cranium-update fetch`, exists (`pi/cranium_fetch.py`).

Report what cannot be run as not run, never as passed.
