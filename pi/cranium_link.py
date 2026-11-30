#!/usr/bin/env python3
"""Cranium step 2: send the collector's messages to the nRF7002 DK over SPI.

Follows ~/.cranium/messages.jsonl (written by cranium_collect.py) and sends each new line, one
message per frame, to the board. The Pi is the SPI controller; the board is the peripheral and
raises READY while it can take a transfer. The frame format and the wiring are in docs/pi-link.md;
the board's side is firmware/app/src/pi/.

A message is sent again until the board acknowledges it, and the board never delivers one twice.
While the board is away the messages wait here, the newest MAX_WAITING of them.

Usage:
  python3 cranium_link.py                      # follow ~/.cranium/messages.jsonl until Ctrl+C
  python3 cranium_link.py --send '{"t":"hb"}'  # send one message; exit 0 once the board has it
  python3 cranium_link.py --status             # read the board's status frame once
Needs python3-spidev and python3-libgpiod (both in Raspberry Pi OS), and the user in the spi and
gpio groups. SPI must be on: dtparam=spi=on in /boot/firmware/config.txt.
"""
import argparse
import collections
import fcntl
import os
import random
import sys
import time
import zlib

FRAME_SIZE = 512
HEADER = 12
CRC = 4
PAYLOAD_MAX = FRAME_SIZE - HEADER - CRC
VERSION = 1
DATA, POLL, STATUS = 0x01, 0x02, 0x81

READY_TIMEOUT = 0.5      # seconds to wait for the board to raise READY before a transfer
ATTEMPTS = 5             # transfers of one message before it waits for the next round
MAX_WAITING = 500        # messages kept while the board is away
HOME = os.path.expanduser("~")


class Frame:
    __slots__ = ("type", "session", "seq", "ack", "payload")

    def __init__(self, type, session=0, seq=0, ack=0, payload=b""):
        self.type, self.session, self.seq, self.ack, self.payload = type, session, seq, ack, payload

    def __repr__(self):
        return (f"Frame(type=0x{self.type:02x}, session={self.session}, seq={self.seq}, ack={self.ack}, "
                f"payload={self.payload!r})")


def encode(frame):
    """The frame, padded with zeros to FRAME_SIZE bytes."""
    if len(frame.payload) > PAYLOAD_MAX:
        raise ValueError(f"payload of {len(frame.payload)} bytes; at most {PAYLOAD_MAX}")
    head = (b"CL" + bytes([VERSION, frame.type]) + frame.session.to_bytes(2, "little")
            + frame.seq.to_bytes(2, "little") + frame.ack.to_bytes(2, "little")
            + len(frame.payload).to_bytes(2, "little") + frame.payload)
    body = head + zlib.crc32(head).to_bytes(4, "little")
    return body + bytes(FRAME_SIZE - len(body))


def decode(buf):
    """(Frame, None), or (None, why not): "nothing", "magic", "version", "length" or "crc"."""
    buf = bytes(buf)
    if not buf or buf.count(0) == len(buf) or buf.count(0xff) == len(buf):
        return None, "nothing"
    if len(buf) < HEADER + CRC or buf[:2] != b"CL":
        return None, "magic"
    if buf[2] != VERSION:
        return None, "version"
    length = int.from_bytes(buf[10:12], "little")
    end = HEADER + length
    if length > PAYLOAD_MAX or end + CRC > len(buf):
        return None, "length"
    if int.from_bytes(buf[end:end + CRC], "little") != zlib.crc32(buf[:end]):
        return None, "crc"
    return Frame(buf[3], int.from_bytes(buf[4:6], "little"), int.from_bytes(buf[6:8], "little"),
                 int.from_bytes(buf[8:10], "little"), buf[HEADER:end]), None


# ---- the hardware

class SpidevBus:
    """/dev/spidevB.D, mode 0."""

    def __init__(self, bus=0, device=0, hz=1_000_000):
        import spidev
        self.spi = spidev.SpiDev()
        self.spi.open(bus, device)
        self.spi.mode = 0
        self.spi.max_speed_hz = hz
        self.spi.bits_per_word = 8

    def transfer(self, data):
        return bytes(self.spi.xfer2(list(data)))

    def close(self):
        self.spi.close()


class GpiodReady:
    """The board's READY pin, an input with a pull-down: low while the board is away.

    Only one program can hold a GPIO line, and cranium-link and cranium-update fetch both need this one.
    So it is held only while the SPI lock is (SpiLock claims and releases it): claim() asks for the line,
    release() gives it back. A line another program holds (an older fetch, from a Pi OS release before
    this, holds it for its whole run) reads as low: the board is not ready for us, and messages wait."""

    def __init__(self, chip="/dev/gpiochip0", line=25):
        import gpiod
        from gpiod.line import Bias, Direction, Value
        self.chip, self.line, self.active, self.gpiod = chip, line, Value.ACTIVE, gpiod
        self.settings = {line: gpiod.LineSettings(direction=Direction.INPUT, bias=Bias.PULL_DOWN)}
        self.request = None
        self.busy = 0                    # claims refused because another program held the line

    def claim(self):
        if self.request is None:
            try:
                self.request = self.gpiod.request_lines(self.chip, consumer="cranium-link", config=self.settings)
            except OSError:
                self.busy += 1           # EBUSY: another program has READY; is_high() says no

    def release(self):
        if self.request is not None:
            request, self.request = self.request, None
            request.release()

    def is_high(self):
        if self.request is None:
            return False                 # not claimed (no SpiLock held), or another program has it
        return self.request.get_value(self.line) == self.active

    def close(self):
        self.release()


class NoReady:
    """No READY wire: every transfer is tried at once."""

    def claim(self):
        pass

    def release(self):
        pass

    def is_high(self):
        return True

    def close(self):
        pass


class SpiLock:
    """One program at a time on the spidev (cranium-link, and cranium-update fetch): a request and the
    transfer that brings its answer must not have another's transfer between them. A flock on a file
    in /run/lock, which anyone may open; the lock goes with the process.

    With ready (a GpiodReady), the READY line is claimed once the lock is taken and given back before it
    is let go: the line goes with the lock, so the other program finds it free."""

    def __init__(self, path="/run/lock/cranium-spi.lock", ready=None):
        self.path, self.fd, self.ready, self.depth = path, None, ready, 0

    def __enter__(self):
        if self.depth == 0:
            if self.fd is None:
                self.fd = self._open()
            fcntl.flock(self.fd, fcntl.LOCK_EX)
            if self.ready is not None:
                self.ready.claim()
        self.depth += 1
        return self

    def _open(self):
        # Open it as it is when it exists: /run/lock is sticky and shared, and with fs.protected_regular
        # (2 on Debian) an O_CREAT open of another user's file there is refused, even to root. So
        # cranium-link (the user) and fetch (root) would each fail on the file the other made first.
        try:
            return os.open(self.path, os.O_RDONLY)
        except FileNotFoundError:
            pass
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_CREAT, 0o666)
        except PermissionError:
            return os.open(self.path, os.O_RDONLY)  # the other one made it in between
        try:
            os.fchmod(fd, 0o666)
        except OSError:
            pass                        # another user's file: reading it is enough for flock
        return fd

    def __exit__(self, *exc):
        self.depth -= 1
        if self.depth == 0:
            try:
                if self.ready is not None:
                    self.ready.release()
            finally:
                fcntl.flock(self.fd, fcntl.LOCK_UN)


class NoLock:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        pass


# ---- the protocol

class Link:
    """Sends messages; each is acknowledged in the transfer after the one that carried it."""

    def __init__(self, bus, ready, session=None, clock=time.monotonic, sleep=time.sleep,
                 ready_timeout=READY_TIMEOUT, lock=None):
        self.bus, self.ready, self.clock, self.sleep = bus, ready, clock, sleep
        self.lock = lock or NoLock()
        self.ready_timeout = ready_timeout
        self.session = session or random.randint(1, 0xffff)
        self.seq = random.randint(0, 0xffff)
        self.stats = collections.Counter()
        # The last message could not be sent: the board is away (for follow()'s notices).
        self.away = False

    def wait_ready(self):
        deadline = self.clock() + self.ready_timeout
        while not self.ready.is_high():
            if self.clock() >= deadline:
                return False
            self.sleep(0.0005)
        return True

    def transfer(self, frame):
        """One transfer: sends the frame, returns the board's frame (or None, and counts why)."""
        if not self.wait_ready():
            self.stats["not_ready"] += 1
            return None
        reply = self.bus.transfer(encode(frame))
        # Give the board time to lower READY before the next wait_ready() looks at it.
        self.sleep(0.0005)
        got, why = decode(reply)
        if got is None or got.type != STATUS:
            self.stats["no_status" if got is None and why == "nothing" else "bad_reply"] += 1
            return None
        return got

    def status(self):
        """The board's status: a POLL, and what the board answered."""
        with self.lock:
            return self.transfer(Frame(POLL))

    def check(self):
        """The board's status for the health check: a second POLL if the first brought something else,
        as it does right after another program's request (its answer comes in the next transfer)."""
        return self.status() or self.status()

    def send(self, payload, attempts=ATTEMPTS):
        """True once the board has acknowledged the message."""
        if isinstance(payload, str):
            payload = payload.encode("utf-8")
        if len(payload) > PAYLOAD_MAX:
            raise ValueError(f"message of {len(payload)} bytes; at most {PAYLOAD_MAX}")
        # The seq moves on only once the board has acknowledged: a message that comes back here after
        # a failed round keeps its seq, so a board that took it but whose ack was lost does not take it twice.
        seq = (self.seq + 1) & 0xffff
        data = Frame(DATA, self.session, seq, 0, payload)
        for attempt in range(attempts):
            if attempt:
                self.stats["resent"] += 1
            with self.lock:
                self.transfer(data)
                got = self.transfer(Frame(POLL))
            if got is not None and got.session == self.session and got.ack == seq:
                self.seq = seq
                self.stats["sent"] += 1
                return True
        self.stats["failed"] += 1
        return False


# ---- where the messages come from

class JsonlFollower:
    """New lines of messages.jsonl. A file that is there at startup is read from its end.

    The collector moves the file to messages.jsonl.1 when it is full and starts a new one: what is
    left of the old file is read first, then the new one from its start, so no line is lost."""

    def __init__(self, path):
        self.path, self.f, self.ino, self.buf = path, None, None, ""
        self._open(at_end=True)

    def _open(self, at_end=False):
        try:
            self.f = open(self.path, "r", encoding="utf-8", errors="replace")
        except FileNotFoundError:
            self.f = None
            return
        self.ino = os.fstat(self.f.fileno()).st_ino
        if at_end:
            self.f.seek(0, os.SEEK_END)

    def _changed(self):
        """The path is now another file (moved, then made again), or this one was cut short."""
        try:
            st = os.stat(self.path)
        except FileNotFoundError:
            return False                # moved, and not made again yet: keep reading the old one
        return st.st_ino != self.ino or st.st_size < self.f.tell()

    def lines(self):
        if self.f is None:
            self._open()
            if self.f is None:
                return []
        self.buf += self.f.read()       # the rest of the file in hand, also after it was moved
        if self._changed():
            self.f.close()
            self._open()
            if self.f is not None:
                self.buf += self.f.read()
        *out, self.buf = self.buf.split("\n")
        return [line.strip() for line in out if line.strip()]

    def close(self):
        if self.f is not None:
            self.f.close()
            self.f = None


def follow(link, follower, waiting=None, report_every=60.0, clock=time.monotonic, sleep=time.sleep,
           rounds=None):
    """Sends every new line; messages wait in order, in `waiting`, while the board is away."""
    if waiting is None:
        waiting = collections.deque(maxlen=MAX_WAITING)
    next_report = clock() + report_every
    n = 0
    while rounds is None or n < rounds:
        n += 1
        for line in follower.lines():
            if len(line.encode("utf-8")) > PAYLOAD_MAX:
                print(f"# skipped a message of {len(line.encode())} bytes (at most {PAYLOAD_MAX})", flush=True)
                link.stats["too_long"] += 1
                continue
            if len(waiting) == waiting.maxlen:
                link.stats["dropped"] += 1
                # The dropped message's seq is used up: the board may have taken it.
                link.seq = (link.seq + 1) & 0xffff
            waiting.append(line)
        while waiting:
            if not link.send(waiting[0]):
                if not link.away:
                    print("# the board does not answer: messages wait here until it does", flush=True)
                link.away = True
                break
            if link.away:
                print("# the board answers again", flush=True)
                link.away = False
            waiting.popleft()
        if clock() >= next_report:
            s = link.stats
            print(f"# sent {s['sent']}, resent {s['resent']}, waiting {len(waiting)}, "
                  f"not ready {s['not_ready']}, bad replies {s['bad_reply']}", flush=True)
            next_report = clock() + report_every
        sleep(1.0 if link.away else 0.2)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--messages", default=os.path.join(HOME, ".cranium", "messages.jsonl"),
                    help="the collector's messages (default ~/.cranium/messages.jsonl)")
    ap.add_argument("--spi", default="0.0", help="SPI bus.device: /dev/spidev0.0 is 0.0 (CE0)")
    ap.add_argument("--hz", type=int, default=1_000_000, help="SPI clock (default 1 MHz)")
    ap.add_argument("--gpiochip", default="/dev/gpiochip0")
    ap.add_argument("--ready-gpio", type=int, default=25, help="the READY pin's GPIO number (default 25)")
    ap.add_argument("--no-ready", action="store_true", help="no READY wire: transfer without waiting")
    ap.add_argument("--send", metavar="MESSAGE", help="send this one message and exit")
    ap.add_argument("--status", action="store_true", help="print the board's status once and exit")
    ap.add_argument("--lock", default=os.environ.get("CRANIUM_SPI_LOCK", "/run/lock/cranium-spi.lock"),
                    help="the lock shared with cranium-update fetch (default /run/lock/cranium-spi.lock)")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    bus_no, dev_no = (int(x) for x in args.spi.split("."))
    bus = SpidevBus(bus_no, dev_no, args.hz)
    ready = NoReady() if args.no_ready else GpiodReady(args.gpiochip, args.ready_gpio)
    link = Link(bus, ready, lock=SpiLock(args.lock, ready))
    try:
        if args.status:
            got = link.check()
            print(got if got else f"no status frame: {dict(link.stats)}")
            return 0 if got else 1
        if args.send is not None:
            ok = link.send(args.send)
            print("sent" if ok else f"not acknowledged: {dict(link.stats)}")
            return 0 if ok else 1
        print(f"# following {args.messages}; SPI {args.spi} at {args.hz} Hz, "
              f"READY {'none' if args.no_ready else f'GPIO{args.ready_gpio}'}  (Ctrl+C to stop)", flush=True)
        follow(link, JsonlFollower(args.messages))
    except KeyboardInterrupt:
        pass
    finally:
        ready.close()
        bus.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
