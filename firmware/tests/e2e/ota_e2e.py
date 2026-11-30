#!/usr/bin/env python3
"""End-to-end tests of over-the-air updates through the nRF7002 DK and the Raspberry Pi.

    python3 firmware/tests/e2e/ota_e2e.py list                      the scenarios, and what each insists on
    python3 firmware/tests/e2e/ota_e2e.py sim                       every scenario, on this computer
    python3 firmware/tests/e2e/ota_e2e.py sim --only delta-confirmed --only rollback-health
    python3 firmware/tests/e2e/ota_e2e.py sim --keep                keep each scenario's files
    python3 firmware/tests/e2e/ota_e2e.py plan ...                  the hardware run's steps; touches nothing
    python3 firmware/tests/e2e/ota_e2e.py hw ...                    the same chain on a real DK, Pi and console

`sim` runs the whole chain of a Pi OS update with the project's own code at every link, and nothing
faked between them but the transports:

    builder  cloud/pi-os-builder/cranium_ota.py make, as the console's Fargate task runs it: a signed full
             package and a delta from each earlier release (the builder's own copy of the Pi's tool)
    console  cloud/api/src/lib/pi-os.mjs (console_step.mjs): each package checked as the console checks it,
             the package picked for the Pi's reported version, and the AWS IoT job document
    board    the board's C code (src/pi/: pi_os.c, pi_dlink.c, pi_rx.c), built for this computer as
             firmware/tests/host/build/pi_delta_harness: the job's download onto the SD card, the offer,
             the SPI link's board end, and the job report it sends at the end (serve --report)
    Pi       pi/cranium_fetch.py and pi/cranium_ota.py, on files that stand for the Pi's card: fetch over
             the link, apply into the spare slot, the restart on trial, confirm or roll back, the result
    console  the board's report read back as the console reads a job execution (piOsExecutionDetails)

`hw` runs the same chain on a real nRF7002 DK (built with --pi, firmware 1.20.0 or later), a real Pi with
an A/B card (pi/bin/cranium-ab-setup), and the deployed console; see docs/ota-e2e.md. Each run, either
kind, writes one line per scenario to results.jsonl in --out, as the benches in firmware/tests/hil do.

Needs Python 3.10+, Node 20+, the openssl command (OpenSSL 3, for Ed25519), make and a C compiler. The
harness is built if it is missing; without the nRF Connect SDK, the few SDK files it needs are fetched once
by firmware/tests/fetch-sdk-files.sh, as local CI does.
"""

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
HOST = REPO / "firmware" / "tests" / "host"
HARNESS = HOST / "build" / "pi_delta_harness"
BUILDER = REPO / "cloud" / "pi-os-builder"
CONSOLE_STEP = HERE / "console_step.mjs"
SDK_FILES = REPO / ".local-ci" / "cache" / "sdk-files"

sys.path.insert(0, str(REPO / "pi"))
sys.path.insert(0, str(REPO / "pi" / "tests"))

import cranium_fetch as cf  # noqa: E402
import cranium_link as cl  # noqa: E402
import cranium_ota as ota  # noqa: E402
from test_cranium_ota import BLOCK, change_blocks, openssl_key, put_marker, random_image  # noqa: E402

# The firmware the board says it runs in its reports (any x.y.z+n: the console checks the form).
BOARD_FIRMWARE = "1.20.0+0"


class Failed(AssertionError):
    pass


def expect(what, got, want):
    if got != want:
        raise Failed(f"{what}: expected {want!r}, got {got!r}")


def expect_that(what, ok, detail=""):
    if not ok:
        raise Failed(f"{what}{': ' + detail if detail else ''}")


# --------------------------------------------------------------------------------------------------
# The links of the chain

def build_harness(log=print):
    """The board's C code for this computer: firmware/tests/host/build/pi_delta_harness."""
    env = dict(os.environ)
    if not env.get("ZEPHYR_BASE"):
        for candidate in ("/opt/nordic/ncs/v3.4.0/zephyr", str(Path.home() / "ncs" / "v3.4.0" / "zephyr")):
            if Path(candidate).is_dir():
                env["ZEPHYR_BASE"] = candidate
                break
        else:
            if not (SDK_FILES / ".complete").exists():
                log("# no nRF Connect SDK here: fetching the few files of it the harness needs, once")
                shutil.rmtree(SDK_FILES, ignore_errors=True)
                SDK_FILES.mkdir(parents=True)
                subprocess.run([str(REPO / "firmware" / "tests" / "fetch-sdk-files.sh"), str(SDK_FILES)],
                               check=True)
                (SDK_FILES / ".complete").touch()
            env["ZEPHYR_BASE"] = str(SDK_FILES / "zephyr")
    built = subprocess.run(["make", "-C", str(HOST), "build/pi_delta_harness"], env=env,
                           capture_output=True, text=True)
    if built.returncode != 0 or not HARNESS.exists():
        raise SystemExit(f"cannot build the board harness:\n{built.stdout[-2000:]}{built.stderr[-2000:]}")


def console(step, request):
    """One step of the console's own code (console_step.mjs), JSON in and out."""
    done = subprocess.run(["node", str(CONSOLE_STEP), step], input=json.dumps(request), capture_output=True,
                          text=True, timeout=60)
    if done.returncode != 0:
        raise Failed(f"console {step} failed: {done.stderr.strip()[-1500:]}")
    return json.loads(done.stdout)


def builder_make(version, boot, root, key, out, start=None):
    """A package as the console's builder makes one: its own copy of cranium_ota.py, run as build.py runs it."""
    command = [sys.executable, "cranium_ota.py", "make", "--version", version, "--boot", str(boot),
               "--root", str(root), "--key", str(key), "--out", str(out)]
    if start is not None:
        command += ["--from-version", start[0], "--from-boot", str(start[1]), "--from-root", str(start[2])]
    subprocess.run(command, cwd=BUILDER, check=True, capture_output=True, text=True)
    return out


class Board:
    """The nRF7002 DK's Pi code: a "pi_os" job's download onto its card, then its end of the SPI link."""

    def __init__(self, work: Path):
        self.card = work / "board-card.img"
        self.job = None          # the job document's "pi"
        self.bytes = 0           # what the download took, over every try
        self.read = 0            # the most the Pi has read of the offered file, as the board keeps it
        self.report = None       # the last report: (status, details)

    def take_job(self, document, file, **faults):
        """The board runs a "pi_os" job: it downloads the file the job names and checks its SHA-256."""
        pi = document["pi"]
        expect("job op", document.get("op"), "pi_os")
        self.job = pi
        args = [str(HARNESS), "os-update", str(self.card), str(file), pi["version"], pi["from"] or "",
                pi["sha256"]]
        for name, value in faults.items():
            args += ["--" + name.replace("_", "-"), str(value)]
        done = subprocess.run(args, capture_output=True, text=True, timeout=300)
        if done.returncode != 0:
            raise Failed(f"the board's download crashed: {done.stderr.strip()[-800:]}")
        out = dict(re.findall(r"(\w+)=(\S+)", done.stdout))
        self.bytes += int(out.get("bytes", 0))
        expect("size in the job", pi["size"], os.path.getsize(file))
        return out

    def link(self, fault=None):
        return Link(self, fault)


class Link:
    """One session of the board's end of the SPI link (pi_delta_harness serve --offer --report)."""

    def __init__(self, board: Board, fault=None):
        self.board = board
        self.fault = fault or {}
        self.count = 0
        self.proc = subprocess.Popen(
            [str(HARNESS), "serve", str(board.card), "--offer", "--report", board.job["version"],
             "--bytes", str(board.bytes), "--read-before", str(board.read), "--running", BOARD_FIRMWARE],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def transfer(self, mosi):
        self.count += 1
        if self.fault.get("die_after") is not None and self.count > self.fault["die_after"]:
            return bytes(cl.FRAME_SIZE)             # the board went away mid-transfer: nothing comes back
        self.proc.stdin.write(mosi)
        self.proc.stdin.flush()
        return self.proc.stdout.read(cl.FRAME_SIZE)

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=60)
        text = self.proc.stderr.read().decode()
        self.proc.stdout.close()
        self.proc.stderr.close()
        match = re.search(r"^report status=(\w+) details=(\{.*\})$", text, re.M)
        if self.proc.returncode != 0 or match is None:
            raise Failed(f"the board's link ended badly: {text.strip()[-800:]}")
        details = json.loads(match.group(2))
        if details.get("read", "").isdigit():
            self.board.read = max(self.board.read, int(details["read"]))
        self.board.report = (match.group(1), details)
        return self.board.report


class Pi:
    """The Raspberry Pi: an A/B card (files that stand for its partitions), cranium-update fetch and confirm."""

    SIZE_BOOT, SIZE_ROOT = 16 * BLOCK, 48 * BLOCK

    def __init__(self, work: Path, pubkey, version="1.0.0"):
        self.work = work
        for name in ("dt", "autoboot", "data"):
            (work / name).mkdir(parents=True, exist_ok=True)
        self.conf = dict(ota.DEFAULTS)
        self.conf.update({
            "CRANIUM_OTA_DISK": str(work / "disk"),
            "CRANIUM_OTA_AUTOBOOT": str(work / "autoboot" / "autoboot.txt"),
            "CRANIUM_OTA_STATE": str(work / "data" / "cranium-ota" / "state.json"),
            "CRANIUM_OTA_BOOTLOADER_DT": str(work / "dt"),
            "CRANIUM_OTA_VERSION_FILE": str(work / "cranium-os"),
            "CRANIUM_OTA_PUBKEY": str(pubkey),
            "CRANIUM_OTA_WORKDIR": str(work / "data"),
            "CRANIUM_OTA_CONFIRM_SECONDS": "0",
            "CRANIUM_OTA_CONFIRM_EVERY": "0",
            "CRANIUM_OTA_AUDIO_SNAPSHOT": "",
        })
        self.card = ota.Card(self.conf)
        self.state = cf.State(str(work / "data" / "cranium-ota" / "fetch.json"))
        # Slot A: the release cranium-ab-setup left; slot B: empty until the first update.
        random_image(self.card.part("a", "boot"), self.SIZE_BOOT, seed=11)
        put_marker(self.card.part("a", "boot"), "a")
        random_image(self.card.part("a", "root"), self.SIZE_ROOT, seed=12)
        for name in ("boot", "root"):
            with open(self.card.part("b", name), "wb") as f:
                f.write(bytes(BLOCK))
        self.images = {version: {n: work / f"release-{version}.{n}" for n in ("boot", "root")}}
        shutil.copy(self.card.part("a", "boot"), self.images[version]["boot"])
        shutil.copy(self.card.part("a", "root"), self.images[version]["root"])
        self.slot_versions = {"a": version, "b": None}
        self.card.write_autoboot(default_slot="a", try_slot="b")
        self.boots = 1
        self.reboots = 0
        self.log = []
        self.boot_from("a", tryboot=False)

    def boot_from(self, slot, tryboot):
        for name, value in (("partition", {"a": 2, "b": 3}[slot]), ("tryboot", int(tryboot))):
            with open(self.work / "dt" / name, "wb") as f:
                f.write(struct.pack(">I", value))
        with open(self.conf["CRANIUM_OTA_VERSION_FILE"], "w") as f:
            f.write((self.slot_versions.get(slot) or "") + "\n")

    def runs(self, version):
        """Pretend the running slot is another release (the card's bytes stay what they are)."""
        self.slot_versions["a"] = version
        self.boot_from("a", tryboot=False)

    def restart_into(self, slot, tryboot):
        self.boots += 1
        pending = self.card.load_state().get("pending")
        if pending:
            self.slot_versions[pending["slot"]] = pending["version"]
        self.boot_from(slot, tryboot)

    def confirm(self, healthy):
        return ota.confirm(self.card, self.conf, reboot=False, log=self.log.append,
                           check=lambda conf, log: healthy)

    def fetch(self, link: Link):
        client = cf.Client(link.transfer, sleep=lambda _: None)
        run = cf.Fetch(client, self.card, self.conf, self.state, log=self.log.append,
                       reboot=self._reboot, this_boot=lambda: f"boot-{self.boots}")
        return run.run()

    def _reboot(self):
        self.reboots += 1

    def status(self):
        return ota.status(self.card)

    def audio(self, playing):
        """What the collector's latest.json says: Mixxx live, with a deck playing or not."""
        path = self.work / "latest.json"
        path.write_text(json.dumps({"mixxx_metrics_live": True,
                                    "raw_metrics": {"decks": [{"playing": playing}, {"playing": False}]}}))
        self.conf["CRANIUM_OTA_AUDIO_SNAPSHOT"] = str(path)

    def new_release(self, version, changed=(1, 2), seed=1, base="1.0.0"):
        """A newer release's boot and root images, a few blocks different from `base`'s."""
        new = {n: self.work / f"release-{version}.{n}" for n in ("boot", "root")}
        change_blocks(str(self.images[base]["boot"]), str(new["boot"]), [0], seed=seed)
        change_blocks(str(self.images[base]["root"]), str(new["root"]), list(changed), seed=seed)
        self.images[version] = new
        return new


# --------------------------------------------------------------------------------------------------
# One world per scenario: keys, a release built by the builder, the console, the board and the Pi

class World:
    def __init__(self, work: Path, console_has_key=True):
        self.work = work
        self.trace = []
        keys = work / "keys"
        keys.mkdir(parents=True)
        self.key, self.pub = openssl_key(str(keys), "pi_os_signing")
        self.stranger, _ = openssl_key(str(keys), "stranger")
        self.console_key = self.pub if console_has_key else None
        self.pi = Pi(work / "pi", self.pub)
        self.board = Board(work)

    def say(self, line):
        self.trace.append(line)

    def release(self, version, deltas_from=("1.0.0",), key=None, changed=(1, 2)):
        """The builder's packages of `version`: a full one, and a delta from each release in deltas_from."""
        images = self.pi.new_release(version, changed=changed)
        out = self.work / "packages"
        out.mkdir(exist_ok=True)
        variants = [{"from": None, "file": str(builder_make(version, images["boot"], images["root"],
                                                             key or self.key, out / f"{version}-full.update"))}]
        for start in deltas_from:
            if start not in self.pi.images:
                self.pi.new_release(start, changed=(3,), seed=7)
            old = self.pi.images[start]
            variants.append({"from": start, "file": str(builder_make(
                version, images["boot"], images["root"], key or self.key,
                out / f"{version}-from-{start}.update", start=(start, old["boot"], old["root"])))})
        request = {"version": version, "pubkey": self.console_key, "variants": variants}
        checked = console("release", request)
        self.say(f"console  release {version}: {'accepted' if checked['ok'] else 'refused: ' + checked['refused']}")
        return request, checked

    def deploy(self, request, running):
        """Deploy on the Firmware page, for a board whose Pi reports `running`."""
        answer = console("deploy", dict(request, running=running))
        if answer["ok"]:
            pi = answer["document"]["pi"]
            self.say(f"console  deploy to a Pi on {running}: job pi_os {pi['version']} from "
                     f"{pi['from'] or '(full image)'}, {pi['size']} bytes")
        else:
            self.say(f"console  deploy to a Pi on {running}: refused: {answer['refused']}")
        return answer

    def download(self, answer, **faults):
        out = self.board.take_job(answer["document"], answer["file"], **faults)
        self.say(f"board    download: result={out['result']} bytes={out['bytes']} requests={out['requests']}"
                 + (f" (with {faults})" if faults else ""))
        return out

    def fetch(self, **fault):
        """One run of cranium-update fetch, as its timer starts it. A link that dies ends the run with
        LinkError, as on the Pi (the service fails; the timer's next run goes on)."""
        link = self.board.link(fault)
        try:
            said = self.pi.fetch(link)
        except cf.LinkError as e:
            said = f"stopped: {e}"
        finally:
            status, details = link.close()
        self.say(f"Pi       fetch: {said}")
        self.say(f"board    report: {status} {json.dumps(details, separators=(',', ':'))}")
        return said

    def restart(self, slot, tryboot):
        self.pi.restart_into(slot, tryboot)
        self.say(f"Pi       restart into slot {slot.upper()}{' on trial (tryboot)' if tryboot else ''}")

    def confirm(self, healthy):
        result = self.pi.confirm(healthy)
        self.say(f"Pi       confirm ({'healthy' if healthy else 'health check fails'}): {result}")
        return result

    def console_reads(self):
        status, details = self.board.report
        read = console("read", {"status": status, "details": details})
        shown = {k: v for k, v in read.items() if v is not None}
        self.say(f"console  reads the job execution: {json.dumps(shown, separators=(',', ':'))}")
        return read


# --------------------------------------------------------------------------------------------------
# The scenarios

SCENARIOS = {}


def scenario(name, insists):
    def register(function):
        SCENARIOS[name] = (insists, function)
        return function
    return register


def happy_trial(w: World, answer):
    """Download, fetch and apply, restart on trial, confirm, report: the path every good update takes."""
    expect("board download", w.download(answer)["result"], "ok")
    expect("fetch", w.fetch(), "applied: restarting into the trial")
    expect("Pi asked for a restart", w.pi.reboots, 1)
    expect("job while the Pi is on trial", w.board.report[0], "IN_PROGRESS")
    w.restart("b", tryboot=True)
    expect("confirm", w.confirm(True), "confirmed")
    expect("fetch after the trial", w.fetch(), "trial confirmed")


@scenario("delta-confirmed", "a Pi on 1.0.0 gets the delta from 1.0.0, applies it, keeps it on trial; "
                             "the job SUCCEEDED and the console reads 1.1.0")
def delta_confirmed(w: World):
    request, checked = w.release("1.1.0", deltas_from=("1.0.0",))
    expect_that("console accepts the release", checked["ok"], checked.get("refused", ""))
    answer = w.deploy(request, running="1.0.0")
    expect_that("console deploys", answer["ok"], answer.get("refused", ""))
    expect("package picked", answer["document"]["pi"]["from"], "1.0.0")
    happy_trial(w, answer)
    read = w.console_reads()
    expect("job status", read["status"], "SUCCEEDED")
    expect("console's Pi version", read["piVersion"], "1.1.0")
    expect("console's read count", read["read"], answer["document"]["pi"]["size"])
    expect("Pi runs", (w.pi.status()["slot"], w.pi.status()["version"]), ("b", "1.1.0"))
    expect("fetch once more", w.fetch(), "handled already (confirmed)")


@scenario("full-fallback", "a Pi on a version no delta starts from gets the full package, and keeps it")
def full_fallback(w: World):
    request, _ = w.release("1.1.0", deltas_from=("0.9.0",))
    answer = w.deploy(request, running="1.0.0")
    expect_that("console deploys", answer["ok"], answer.get("refused", ""))
    expect("package picked", answer["document"]["pi"]["from"], None)
    happy_trial(w, answer)
    read = w.console_reads()
    expect("job status", (read["status"], read["piVersion"]), ("SUCCEEDED", "1.1.0"))


@scenario("rollback-health", "the trial's health check fails: the Pi goes back to slot A; the job FAILED, "
                             "rolled_back, with the Pi's reason")
def rollback_health(w: World):
    request, _ = w.release("1.1.0")
    answer = w.deploy(request, running="1.0.0")
    expect("board download", w.download(answer)["result"], "ok")
    expect("fetch", w.fetch(), "applied: restarting into the trial")
    w.restart("b", tryboot=True)
    expect("confirm", w.confirm(False), "failed")
    w.restart("a", tryboot=False)
    expect("confirm after the rollback", w.confirm(True), "normal")
    expect("fetch", w.fetch(), "trial rolled back: health check failed")
    read = w.console_reads()
    expect("job", (read["status"], read["reason"]), ("FAILED", "rolled_back"))
    expect_that("Pi's reason reaches the console", (read["piReason"] or "").startswith("health check failed"),
                str(read["piReason"]))
    expect("Pi runs", (w.pi.status()["slot"], w.pi.status()["version"]), ("a", "1.0.0"))


@scenario("rollback-power", "the trial never reaches its health check (hang, power cut): [all] boots slot A; "
                            "the job FAILED, rolled_back")
def rollback_power(w: World):
    request, _ = w.release("1.1.0")
    answer = w.deploy(request, running="1.0.0")
    w.download(answer)
    expect("fetch", w.fetch(), "applied: restarting into the trial")
    w.restart("b", tryboot=True)
    w.say("Pi       (the power goes before confirm runs)")
    w.restart("a", tryboot=False)
    w.confirm(True)
    expect("fetch", w.fetch(), "trial rolled back: the trial ended before its health check passed")
    read = w.console_reads()
    expect("job", (read["status"], read["reason"]), ("FAILED", "rolled_back"))


@scenario("not-newer-console", "the console knows the Pi runs 1.2.0 and refuses to deploy 1.1.0: no job")
def not_newer_console(w: World):
    request, _ = w.release("1.1.0")
    answer = w.deploy(request, running="1.2.0")
    expect_that("console refuses", not answer["ok"])
    expect_that("in words", "not newer" in answer["refused"], answer["refused"])


@scenario("not-newer-pi", "the console does not know what the Pi runs (no report yet): the full package "
                          "goes, and the Pi on 1.2.0 refuses it before reading any of it")
def not_newer_pi(w: World):
    request, _ = w.release("1.1.0")
    w.pi.runs("1.2.0")
    answer = w.deploy(request, running=None)
    expect("package picked", answer["document"]["pi"]["from"], None)
    w.download(answer)
    expect("fetch", w.fetch(), "refused: 1.1.0 is not newer than the running 1.2.0")
    read = w.console_reads()
    expect("job", (read["status"], read["reason"]), ("FAILED", "refused"))
    expect("Pi's reason, as the board keeps it (32 bytes)", read["piReason"], "1.1.0 is not newer than the runn")
    expect("Pi asked for no restart", w.pi.reboots, 0)


@scenario("bad-signature", "a package signed with another key: refused by a console that has the Pi OS "
                           "public key; on a stack without it, refused by the Pi in apply's words")
def bad_signature(w: World):
    request, checked = w.release("1.1.0", key=w.stranger)
    expect_that("console with the key refuses", not checked["ok"])
    expect_that("in words", "signature" in checked["refused"], checked["refused"])
    request["pubkey"] = None
    w.say("console  (the same release on a stack without the Pi OS public key)")
    answer = w.deploy(request, running="1.0.0")
    expect_that("console without the key deploys", answer["ok"], answer.get("refused", ""))
    w.download(answer)
    expect("fetch", w.fetch(), "refused: the signature does not match the Pi OS signing key")
    read = w.console_reads()
    expect("job", (read["status"], read["reason"]), ("FAILED", "refused"))
    expect("Pi asked for no restart", w.pi.reboots, 0)


@scenario("corrupt-download", "one byte comes wrong in every download: the board's SHA-256 check fails "
                              "(digest_mismatch) and nothing is offered to the Pi")
def corrupt_download(w: World):
    request, _ = w.release("1.1.0")
    answer = w.deploy(request, running="1.0.0")
    expect("board download", w.download(answer, corrupt_at=700)["result"], "digest_mismatch")
    expect("fetch", w.fetch(), "the board is still downloading")
    expect("board offers nothing", w.board.report[0], "NOT_OFFERED")
    expect("the Pi is untouched", (w.card_pending(), w.pi.reboots), (None, 0))
    # The board ends such a job FAILED with reason digest_mismatch; the console must read that reason.
    read = console("read", {"status": "FAILED", "details": {"reason": "digest_mismatch", "step": "verify",
                                                             "running": BOARD_FIRMWARE}})
    expect("console reads", (read["status"], read["reason"]), ("FAILED", "digest_mismatch"))


@scenario("download-resume", "the connection drops in the board's download, and the power goes once while it "
                             "writes the card: each retry goes on from the card, and the update succeeds")
def download_resume(w: World):
    request, _ = w.release("1.1.0", changed=tuple(range(1, 40)))
    answer = w.deploy(request, running="1.0.0")
    size = answer["document"]["pi"]["size"]
    expect("dropped download", w.download(answer, drop_after=size // 3)["result"], "download_failed")
    expect("power cut", w.download(answer, cut_after_writes=20)["result"], "sd_io")
    expect("the last try", w.download(answer)["result"], "ok")
    expect_that("retries took less than twice the file", w.board.bytes < 2 * size, f"{w.board.bytes} of {size}")
    happy_trial(w, answer)
    expect("job", w.console_reads()["status"], "SUCCEEDED")


@scenario("link-drop", "the SPI link dies while the Pi reads the file: the next fetch goes on from its .part "
                       "file, and the update succeeds")
def link_drop(w: World):
    request, _ = w.release("1.1.0", changed=tuple(range(1, 40)))
    answer = w.deploy(request, running="1.0.0")
    w.download(answer)
    first = w.fetch(die_after=12)
    expect_that("the first fetch stops short", not first.startswith("applied"), first)
    expect_that("the board's report shows some read", w.board.report[1].get("step") in ("offered", "fetched"),
                str(w.board.report))
    expect("next fetch", w.fetch(), "applied: restarting into the trial")
    w.restart("b", tryboot=True)
    w.confirm(True)
    expect("fetch", w.fetch(), "trial confirmed")
    expect("job", w.console_reads()["status"], "SUCCEEDED")


@scenario("audio-playing", "a deck plays: the Pi takes nothing (SEC 04) and the job waits on offered; once "
                           "the deck stops, the update goes in and is kept")
def audio_playing(w: World):
    request, _ = w.release("1.1.0")
    answer = w.deploy(request, running="1.0.0")
    w.download(answer)
    w.pi.audio(playing=True)
    w.say("Pi       (a deck is playing)")
    said = w.fetch()
    expect("Pi asked for no restart", w.pi.reboots, 0)
    expect("the Pi's slots", w.card_pending(), None)
    expect("job still waits", w.board.report[0], "IN_PROGRESS")
    expect_that("fetch says why", "audio" in said, said)
    w.pi.audio(playing=False)
    w.say("Pi       (the deck stops)")
    expect("fetch", w.fetch(), "applied: restarting into the trial")
    w.restart("b", tryboot=True)
    w.confirm(True)
    expect("fetch", w.fetch(), "trial confirmed")
    expect("job", w.console_reads()["status"], "SUCCEEDED")


@scenario("two-updates", "1.1.0 then 1.2.0 in a row: the console sends the delta from 1.1.0 once the Pi "
                         "reports 1.1.0, from slot B into slot A")
def two_updates(w: World):
    first, _ = w.release("1.1.0")
    happy_trial(w, w.deploy(first, running="1.0.0"))
    expect("job", w.console_reads()["status"], "SUCCEEDED")
    running = w.pi.status()["version"]
    second, _ = w.release("1.2.0", deltas_from=("1.0.0", "1.1.0"), changed=(4, 5))
    answer = w.deploy(second, running=running)
    expect("package picked", answer["document"]["pi"]["from"], "1.1.0")
    expect("board download", w.download(answer)["result"], "ok")
    expect("fetch", w.fetch(), "applied: restarting into the trial")
    w.restart("a", tryboot=True)
    expect("confirm", w.confirm(True), "confirmed")
    expect("fetch", w.fetch(), "trial confirmed")
    read = w.console_reads()
    expect("job", (read["status"], read["piVersion"]), ("SUCCEEDED", "1.2.0"))
    expect("Pi runs", (w.pi.status()["slot"], w.pi.status()["version"]), ("a", "1.2.0"))


def _card_pending(self):
    return self.pi.card.load_state().get("pending")


World.card_pending = _card_pending


# --------------------------------------------------------------------------------------------------
# Running them

def run_sim(args) -> int:
    for tool in ("node", "openssl", "make"):
        if shutil.which(tool) is None:
            raise SystemExit(f"needs {tool} on PATH")
    build_harness()
    names = args.only or list(SCENARIOS)
    unknown = [n for n in names if n not in SCENARIOS]
    if unknown:
        raise SystemExit(f"no scenario {', '.join(unknown)}: `list` shows them")
    out = Path(args.out or REPO / "build-e2e" / dt.datetime.now().strftime("%Y%m%d-%H%M%S"))
    out.mkdir(parents=True, exist_ok=True)
    results = out / "results.jsonl"
    failed = 0
    print(f"Pi OS update, end to end, simulated: {len(names)} scenario(s); results in {results}\n")
    for name in names:
        insists, function = SCENARIOS[name]
        work = Path(tempfile.mkdtemp(prefix=f"e2e-{name}-", dir=out if args.keep else None))
        world = World(work)
        started = time.monotonic()
        error = None
        try:
            function(world)
        except Failed as e:
            error = str(e)
        except Exception:                                   # a crash is a failure, with its traceback
            error = traceback.format_exc(limit=6)
        seconds = round(time.monotonic() - started, 2)
        ok = error is None
        failed += not ok
        print(f"{'PASS' if ok else 'FAIL'}  {name}  ({seconds} s)")
        if args.verbose or not ok:
            for line in world.trace:
                print(f"        {line}")
            if error:
                print(f"        -> {error}")
            print()
        with open(results, "a") as f:
            f.write(json.dumps({"time": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                                "kind": "sim", "scenario": name, "result": "PASS" if ok else "FAIL",
                                "seconds": seconds, "insists": insists, "error": error,
                                "trace": world.trace}) + "\n")
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)
    print(f"\n{len(names) - failed} passed, {failed} failed")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0],
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list", help="the scenarios")
    sim = sub.add_parser("sim", help="the whole chain on this computer")
    sim.add_argument("--only", action="append", help="this scenario (again for more)")
    sim.add_argument("--out", help="where results.jsonl goes (build-e2e/<time>)")
    sim.add_argument("--keep", action="store_true", help="keep each scenario's cards, keys and packages")
    sim.add_argument("-v", "--verbose", action="store_true", help="the chain's steps for passes too")
    try:
        import ota_e2e_hw as hw  # the hardware run lives beside this file
    except ImportError:
        hw = None
    if hw is not None:
        hw.add_parsers(sub)
    args = parser.parse_args()
    if args.command == "list":
        print("Simulated (sim):")
        for name, (insists, _) in SCENARIOS.items():
            print(f"  {name:20} {insists}")
        if hw is not None:
            hw.list_scenarios()
        return 0
    if args.command == "sim":
        return run_sim(args)
    return hw.run(args)


if __name__ == "__main__":
    sys.path.insert(0, str(HERE))
    sys.exit(main())
