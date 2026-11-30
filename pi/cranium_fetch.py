#!/usr/bin/env python3
"""cranium-update fetch: take a Pi OS update that the nRF7002 DK offers, over the SPI message link.

The board downloads the update file (the tar `cranium_ota.py make` writes) when the console deploys it,
checks its size and SHA-256, and offers it. One run of fetch (at boot, and then every minute, from
cranium-update-fetch.timer) does what the board's contract asks of the Pi (docs/pi-os-update.md, on
#58), in this order:

1. Results the board has not answered yet (the Pi restarted first) go again.
2. After a trial that `confirm` has decided: RESULT confirmed, or rolled back with its reason.
3. The Pi's status, the line `cranium-update status` prints, as a message ({"t":"os",...}).
4. FILE_INFO. Nothing to do unless a file is offered that this Pi has not handled, and never while a
   trial is undecided (apply would refuse).
5. Not for this Pi (not newer, or a delta from another version): RESULT refused, before reading it.
6. FILE_READ, 480 bytes at a time, pipelined, into /data/cranium-ota/<sha256>.part, going on from
   where the last run stopped; then the whole file's SHA-256.
7. `apply` (cranium_ota.apply_update, without its restart). The file's fault (an UpdateError): RESULT
   refused with apply's words. The Pi's own (an OSError such as /data full): tried again on the next
   run, three runs at most, then refused with "local: ...". Audio playing: nothing sent, try later.
8. RESULT applied, its status again, then the restart into the new slot on trial, once no audio plays.

The Pi is the SPI controller; the board answers each frame in the next transfer. Every request is
sent again until its answer comes. While fetch holds /run/lock/cranium-spi.lock, cranium-link waits.
"""
import argparse
import errno
import fcntl
import glob
import hashlib
import json
import os
import random
import shlex
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cranium_link as cl  # noqa: E402
import cranium_ota as ota  # noqa: E402

FILE_INFO, FILE_READ, RESULT = 0x20, 0x21, 0x22
ANSWER, ERROR = 0x80, 0xFF
READ_MAX = 480
INFO_SIZE = 116
NONE, DOWNLOADING, OFFERED, HELD = 0, 1, 2, 3
APPLIED, CONFIRMED, ROLLED_BACK, REFUSED = 1, 2, 3, 4
WORDS = {APPLIED: "applied", CONFIRMED: "confirmed", ROLLED_BACK: "rolled back", REFUSED: "refused"}
FLAG_FULL, FLAG_NO_CARD = 1, 4
ERRORS = {2: "bad_request", 4: "no_image", 5: "updating", 6: "out_of_range", 7: "card"}
REASON_MAX = 255             # what RESULT's one-byte length can say (the board keeps 32)
STATUS_TYPE = "os"           # the Pi's status message: {"t":"os", ...cranium-update status...}
ATTEMPTS = 5                 # sends of one request before the run gives up
BUSY_TRIES = 40              # ERROR 5 for a busy card (state 0, generation 0): asked again
# FILE_READ answered "busy" round after round: a board that streams the file (APP_PI_OS_STREAM) says
# so while those bytes come from the server. Rounds with nothing new, BUSY_WAIT apart, before giving up.
BUSY_READS = 600
BUSY_WAIT = 0.1
# How long fetch waits for READY before a transfer. A streaming board can hold READY low for longer than
# cranium-link's 0.5 s while it fetches from the server (TLS runs in the secure firmware), and a transfer
# with no READY counts as "busy" in a file read, not as a lost answer.
FETCH_READY_TIMEOUT = 3.0
BURST = 64                   # FILE_READs between releases of the SPI lock (about 30 KB)
LOCAL_TRIES = 3              # runs an error of the Pi's own is tried before the offer is refused
SHA_TRIES = 3                # whole reads that may come out wrong before the offer is refused
LOCK = "/run/lock/cranium-spi.lock"

NOT_NEWER = "{version} is not newer than the running {running}"
NOT_FROM = ("the running slot's boot partition is not {start}: "
            "this delta does not apply to it (a full image does)")


class LinkError(Exception):
    """The board did not answer as it should: this run stops, the next one goes on."""


class OfferChanged(Exception):
    """The board no longer offers the file being read (another generation, or none)."""


class BoardError(Exception):
    def __init__(self, code, state, generation, kind):
        super().__init__(f"{ERRORS.get(code, code)} for request 0x{kind:02x} (state {state}, generation {generation})")
        self.code, self.state, self.generation = code, state, generation

    @property
    def busy(self):
        """The board's card was busy for longer than it waits: send the same request again."""
        return self.code == 5 and self.state == 0 and self.generation == 0


def cut(text, limit=REASON_MAX):
    """At most limit bytes of UTF-8, never inside a character (as the board's pi_rx_text_cut())."""
    data = text.encode("utf-8", errors="replace")
    n = min(len(data), limit)
    while 0 < n < len(data) and data[n] & 0xC0 == 0x80:
        n -= 1
    return data[:n]


def status_message(status):
    return json.dumps({"t": STATUS_TYPE, **status}, ensure_ascii=False, separators=(",", ":"))


# ---- the link

class Client:
    """The board's three file requests and the Pi's messages, one transfer at a time.

    transfer(mosi) -> miso is one 512-byte exchange, READY already waited for. lock is held around each
    request and the transfer that brings its answer, so that cranium-link's own transfers come between."""

    def __init__(self, transfer, lock=None, sleep=time.sleep, session=None):
        self.xfer, self.lock, self.sleep = transfer, lock or cl.NoLock(), sleep
        self.session = session or random.randint(1, 0xFFFF)
        self.seq = random.randint(1, 0xFFFF)
        self.transfers = self.retries = 0
        self._busy = False           # the last burst ended on a "busy" FILE_READ
        # The Pi's messages go through #58's own sender, on the same transfers.
        self.messages = cl.Link(_Bus(self), cl.NoReady(), session=self.session, sleep=lambda _: None)

    def _next_seq(self):
        self.seq = (self.seq + 1) & 0xFFFF or 1
        return self.seq

    def _frame(self, kind, seq=0, payload=b""):
        self.transfers += 1
        return self.xfer(cl.encode(cl.Frame(kind, self.session, seq, 0, payload)))

    @staticmethod
    def _answer(raw, seq, kind):
        """The answer to request seq, or None for anything else (STATUS, damage, another's answer)."""
        got, _ = cl.decode(raw)
        if got is None or got.seq != seq:
            return None
        if got.type == ERROR and len(got.payload) >= 12 and got.payload[8] == kind:
            raise BoardError(got.payload[0], got.payload[1], struct.unpack_from("<I", got.payload, 4)[0], kind)
        return got if got.type == kind | ANSWER else None

    def request(self, kind, payload=b""):
        busy = tries = 0
        while True:
            seq = self._next_seq()
            with self.lock:
                self._frame(kind, seq, payload)
                raw = self._frame(cl.POLL)
            try:
                got = self._answer(raw, seq, kind)
            except BoardError as e:
                if not e.busy or busy >= BUSY_TRIES:
                    raise
                busy += 1
                self.sleep(0.05)
                continue
            if got is not None:
                return got
            tries += 1
            self.retries += 1
            if tries >= ATTEMPTS:
                raise LinkError(f"no answer to request 0x{kind:02x}")

    def say(self, line):
        """A message (the Pi's status), sent like np and hb: once, acknowledged by the board."""
        with self.lock:
            if not self.messages.send(line):
                raise LinkError(f"the board did not take the message: {dict(self.messages.stats)}")

    def file_info(self):
        p = self.request(FILE_INFO).payload
        if len(p) < INFO_SIZE:
            raise LinkError(f"FILE_INFO of {len(p)} bytes")
        return {"protocol": struct.unpack_from("<H", p, 0)[0], "state": p[2], "flags": p[3],
                "generation": struct.unpack_from("<I", p, 4)[0], "size": struct.unpack_from("<I", p, 8)[0],
                "done": struct.unpack_from("<I", p, 12)[0], "result": p[16], "sha256": bytes(p[20:52]),
                "version": p[52:84].rstrip(b"\0").decode("utf-8", "replace"),
                "from": p[84:116].rstrip(b"\0").decode("utf-8", "replace")}

    def result(self, code, generation, version, reason=""):
        """RESULT; True if the board kept it (it still holds that generation and version)."""
        text = cut(reason)
        payload = struct.pack("<BBHI32s", code, len(text), 0, generation, version.encode()[:32]) + text
        return self.request(RESULT, payload).payload[5] == 1

    def read(self, generation, size, at, out):
        """The file from at to size, appended to out, pipelined: each transfer carries the next FILE_READ
        and brings the last one's answer. Stops at the first answer that does not come; the next burst
        goes on from there. Returns how far out holds the file. A round the board answered "busy" is
        not a lost one: a streaming board says so until the bytes arrive, so up to BUSY_READS of them."""
        stalls = busy = 0
        while at < size:
            self._busy = False
            with self.lock:
                got = self._burst(generation, size, at, out)
            if got == at and self._busy:
                busy += 1
                self.retries += 1
                if busy >= BUSY_READS:
                    raise LinkError(f"FILE_READ at offset {at} still busy after {BUSY_READS} rounds")
            elif got == at:
                stalls += 1
                self.retries += 1
                if stalls >= ATTEMPTS:
                    raise LinkError(f"no FILE_READ answered at offset {at}")
            else:
                stalls = busy = 0
                out.flush()
                os.fsync(out.fileno())
            at = got
        return at

    def _burst(self, generation, size, at, out):
        asked = at
        pending = None
        for i in range(BURST + 1):
            if i < BURST and asked < size:
                n = min(READ_MAX, size - asked)
                seq = self._next_seq()
                current = (seq, asked, n)
                raw = self._frame(FILE_READ, seq, struct.pack("<IHH", asked, n, 0))
                asked += n
            else:
                current = None
                raw = self._frame(cl.POLL)
            if pending is not None:
                try:
                    got = self._answer(raw, pending[0], FILE_READ)
                except BoardError as e:
                    if e.busy:
                        self._busy = True
                        self.sleep(BUSY_WAIT)
                        return at
                    if e.code in (4, 5):
                        raise OfferChanged(str(e)) from None
                    raise
                if got is None and raw == bytes(cl.FRAME_SIZE):
                    self._busy = True                # no READY: a streaming board still at work
                    return at
                if got is None or len(got.payload) < 16:
                    return at
                g, off, n = struct.unpack_from("<IIH", got.payload, 0)
                if g != generation:
                    raise OfferChanged(f"generation {g} while reading {generation}")
                if (off, n) != pending[1:] or len(got.payload) < 16 + n:
                    return at
                out.write(got.payload[16:16 + n])
                at += n
            if current is None:
                return at
            pending = current
        return at


class _Bus:
    """cranium_link.Link's bus, on the Client's transfers (so they are counted, and share its wire)."""

    def __init__(self, client):
        self.client = client

    def transfer(self, data):
        self.client.transfers += 1
        return self.client.xfer(data)


def spi_transfer(bus, ready, ready_timeout=cl.READY_TIMEOUT, clock=time.monotonic, sleep=time.sleep):
    """One transfer on the hardware, READY first, as cranium_link.Link.transfer() does it."""
    def transfer(mosi):
        deadline = clock() + ready_timeout
        while not ready.is_high():
            if clock() >= deadline:
                return bytes(cl.FRAME_SIZE)          # nothing: the request goes again
            sleep(0.0005)
        miso = bus.transfer(mosi)
        sleep(0.0005)
        return miso
    return transfer


# ---- what fetch keeps in /data/cranium-ota/fetch.json

class State:
    def __init__(self, path):
        self.path = path
        try:
            with open(path, encoding="utf-8") as f:
                self.d = json.load(f)
        except (OSError, ValueError):
            self.d = {}
        for key, empty in (("handled", {}), ("unanswered", []), ("trial", None), ("tries", {}),
                           ("sha_tries", {})):
            self.d.setdefault(key, empty)

    def save(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        ota.atomic_write(self.path, json.dumps(self.d, sort_keys=True, indent=1).encode())

    def __getitem__(self, key):
        return self.d[key]

    def __setitem__(self, key, value):
        self.d[key] = value


def offer_key(info):
    """An offer: the board's generation, and the file (each card counts its own generations)."""
    return f"{info['generation']}:{info['sha256'].hex()}"


def boot_id(path="/proc/sys/kernel/random/boot_id"):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


# ---- one run

class Fetch:
    def __init__(self, client, card, conf, state, log=print, reboot=None, this_boot=boot_id):
        self.c, self.card, self.conf, self.s, self.log = client, card, conf, state, log
        self.reboot = reboot or (lambda: ota.run(shlex.split(conf["CRANIUM_OTA_REBOOT_TRY"])))
        self.this_boot = this_boot
        self.work = conf["CRANIUM_OTA_WORKDIR"]

    def send_result(self, code, generation, version, reason="", key=None):
        """Kept until the board answers it, so a restart sends it first."""
        entry = {"code": code, "generation": generation, "version": version, "reason": reason, "key": key}
        self.s["unanswered"].append(entry)
        self.s.save()
        self._flush_results()

    def _flush_results(self):
        while self.s["unanswered"]:
            r = self.s["unanswered"][0]
            kept = self.c.result(r["code"], r["generation"], r["version"], r["reason"])
            self.log(f"# RESULT {WORDS[r['code']]} for {r['version']} (generation {r['generation']})"
                     f"{': ' + r['reason'] if r['reason'] else ''}{'' if kept else '; the board no longer holds it'}")
            if r.get("key"):
                self.s["handled"][r["key"]] = WORDS[r["code"]]
            self.s["unanswered"].pop(0)
            self.s.save()

    def say_status(self):
        self.c.say(status_message(ota.status(self.card)))

    def run(self):
        self._flush_results()                                    # 1
        outcome = self.after_trial()                             # 2
        if outcome:
            return outcome
        self.say_status()                                        # 3
        info = self.c.file_info()                                # 4
        if info["flags"] & FLAG_NO_CARD:
            return "the board has no card"
        if info["state"] != OFFERED:
            return {NONE: "nothing offered", DOWNLOADING: "the board is still downloading",
                    HELD: "nothing offered (a file is held)"}.get(info["state"], f"state {info['state']}")
        key = offer_key(info)
        state, active = self.card.load_state(), self.card.active()
        if key in self.s["handled"]:
            if not self.handled_since_undone(info, key, state):
                return f"handled already ({self.s['handled'][key]})"
            del self.s["handled"][key]               # a new offer of the same file: take it again
            self.s.save()
        if ota.trial_undecided(self.card, state, active):
            return "a trial is undecided: the offer waits"
        g, version = info["generation"], info["version"]
        try:
            running = ota.newest_known(self.card, state)
            why = self.not_for_me(info, running)                 # 5
        except ota.UpdateError as e:
            why = str(e)
        if why:
            self.send_result(REFUSED, g, version, why, key)
            return f"refused: {why}"
        self.drop_parts(keep=info["sha256"].hex())
        part = os.path.join(self.work, f"{info['sha256'].hex()}.part")
        try:
            path = self.take(info, part)                         # 6
        except OfferChanged as e:
            return f"the offer changed: {e}"
        if path is None:
            tries = self.s["sha_tries"].get(key, 0) + 1
            self.s["sha_tries"][key] = tries
            self.s.save()
            if tries < SHA_TRIES:
                return "the file read did not match its SHA-256: read again next run"
            self.send_result(REFUSED, g, version, "the file read from the board does not match its SHA-256", key)
            return "refused: SHA-256"
        try:                                                     # 7
            ota.apply_update(self.card, self.conf, path, reboot=False, log=self.log)
        except ota.Busy as e:
            return str(e)
        except ota.UpdateError as e:
            self.send_result(REFUSED, g, version, str(e), key)
            os.unlink(path)
            return f"refused: {e}"
        except Exception as e:                                   # the Pi's own: /data full, an I/O error
            tries = self.s["tries"].get(key, 0) + 1
            self.s["tries"][key] = tries
            self.s.save()
            text = e.strerror if isinstance(e, OSError) and e.strerror else str(e) or type(e).__name__
            if isinstance(e, OSError) and e.errno == errno.ENOSPC:
                self.drop_parts(keep=info["sha256"].hex())
            if tries < LOCAL_TRIES:
                return f"not applied ({text}): tried again next run"
            self.send_result(REFUSED, g, version, f"local: {text}", key)
            return f"refused: local: {text}"
        # The trial record first: a crash after apply must not lose it (the file is only dropped after).
        self.s["trial"] = {"key": key, "generation": g, "version": version, "boot": self.this_boot()}
        self.s["tries"].pop(key, None)
        self.s.save()
        os.unlink(path)
        self.send_result(APPLIED, g, version)                    # 8
        self.say_status()
        self.restart()
        return "applied: restarting into the trial"

    def restart(self):
        ota.wait_until_quiet(self.conf, log=self.log)
        self.log("# restarting into the new slot on trial")
        self.reboot()

    def after_trial(self):
        """The trial's outcome, once confirm has decided it; None to go on with the run."""
        t = self.s["trial"]
        if not t:
            return None
        st = ota.status(self.card)
        if st["pending"]:
            if t.get("boot") == self.this_boot():
                # Applied in this boot (perhaps one tryboot started, once its trial was kept), but the
                # restart did not happen: audio was playing, or fetch was stopped.
                self.say_status()
                self.restart()
                return "applied: restarting into the trial"
            if self.card.is_tryboot():
                return "on trial: confirm has not decided yet"
            return "a trial is pending: confirm decides it at boot"
        last = st["last"] or {}
        if last.get("version") == t["version"] and last.get("result") == "confirmed":
            code, reason = CONFIRMED, ""
        else:
            code = ROLLED_BACK
            reason = last.get("reason") or "the trial was not kept"
        self.s["trial"] = None
        self.send_result(code, t["generation"], t["version"], reason, t["key"])
        self.say_status()
        return f"trial {WORDS[code]}" + (f": {reason}" if reason else "")

    def handled_since_undone(self, info, key, state):
        """True when a confirmed offer's key is back and the Pi has since gone back to the version that
        file starts from (a rollback): a new offer of the same file. The board numbers its offers from 1
        again after it restarts, so a file deployed again then has the key it had the first time."""
        if self.s["handled"][key] != "confirmed" or not info["from"]:
            return False
        try:
            running = ota.newest_known(self.card, state)
        except ota.UpdateError:
            return False
        return running == info["from"] and running != info["version"]

    @staticmethod
    def not_for_me(info, running):
        """What apply would refuse, from FILE_INFO alone, in apply's own words; None if it may be."""
        try:
            if running and ota.version_key(info["version"]) <= ota.version_key(running):
                return NOT_NEWER.format(version=info["version"], running=running)
        except ota.UpdateError as e:
            return str(e)
        if info["from"] and info["from"] != running:
            return NOT_FROM.format(start=info["from"])
        return None

    def take(self, info, part):
        """The whole file in part (going on from what it holds), or None if it is not the board's SHA-256."""
        os.makedirs(self.work, exist_ok=True)
        with open(part, "ab") as out:
            have = out.tell()
            if have > info["size"]:
                out.truncate(0)
                have = 0
            if have < info["size"]:
                self.log(f"# reading {info['version']} from the board: {have} of {info['size']} bytes here")
            self.c.read(info["generation"], info["size"], have, out)
        h = hashlib.sha256()
        with open(part, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        if h.digest() != info["sha256"]:
            os.unlink(part)
            return None
        return part

    def drop_parts(self, keep):
        for p in glob.glob(os.path.join(self.work, "*.part")):
            if os.path.basename(p) != f"{keep}.part":
                os.unlink(p)


# ---- the command line

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spi", default="0.0", help="SPI bus.device (default 0.0)")
    ap.add_argument("--hz", type=int, default=1_000_000)
    ap.add_argument("--gpiochip", default="/dev/gpiochip0")
    ap.add_argument("--ready-gpio", type=int, default=25)
    ap.add_argument("--no-ready", action="store_true", help="no READY wire: transfer without waiting")
    ap.add_argument("--lock", default=os.environ.get("CRANIUM_SPI_LOCK", LOCK))
    ap.add_argument("--no-reboot", action="store_true", help="apply, but do not restart into the trial")
    args = ap.parse_args(argv)
    conf = ota.load_conf()
    card = ota.Card(conf)
    state = State(os.path.join(conf["CRANIUM_OTA_WORKDIR"], "fetch.json"))
    bus_no, dev_no = (int(x) for x in args.spi.split("."))
    bus = cl.SpidevBus(bus_no, dev_no, args.hz)
    ready = cl.NoReady() if args.no_ready else cl.GpiodReady(args.gpiochip, args.ready_gpio)
    client = Client(spi_transfer(bus, ready, ready_timeout=FETCH_READY_TIMEOUT), lock=cl.SpiLock(args.lock, ready))
    reboot = (lambda: print("# --no-reboot: restart later with: reboot '0 tryboot'")) if args.no_reboot else None
    try:
        print(f"cranium-update fetch: {Fetch(client, card, conf, state, reboot=reboot).run()}")
        return 0
    except (LinkError, BoardError) as e:
        print(f"cranium-update fetch: the board: {e}", file=sys.stderr)
        return 1
    except ota.UpdateError as e:
        print(f"cranium-update fetch: {e}", file=sys.stderr)
        return 1
    finally:
        ready.close()
        bus.close()


if __name__ == "__main__":
    sys.exit(main())
