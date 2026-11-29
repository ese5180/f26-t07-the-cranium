"""A stand-in Raspberry Pi on the simulated board's SPI link (sim_pi.c, docs/board-simulator.md).

The frames are #58's (src/pi/pi_frame.h, docs/pi-link.md): "CL", version 1, type, session, seq, ack,
length, payload, CRC-32, padded to the transfer's 512 bytes. The Pi is the SPI controller: each
transfer is one frame each way, and the board answers each frame in the next transfer. The requests
are those of Pi delta and OS updates (src/pi/pi_dlink.h): INFO 0x10, MANIFEST 0x11, CHANGED 0x12 and
READ 0x13, and FILE_INFO 0x20, FILE_READ 0x21, RESULT 0x22 and OS_STATUS 0x23 from firmware 1.20.2.
What a field means is the board's header's to say; this only packs and unpacks them, as
pi/cranium_link.py, tools/pi_delta_sim.py and tools/pi_os_sim.py do (test_board_sim.TestStandInPi
holds it to their numbers).

SimTransport is the simulated board's link as those tools' own transports are, so that a firmware's own
stand-ins for the Pi (tools/pi_delta_sim.py's take_update(), tools/pi_os_sim.py's fetch()) run on the
simulated board's real pi_link.c too.
"""

import struct
import zlib
from dataclasses import dataclass

FRAME = 512
HEADER = 12
VERSION = 1
DATA, POLL, STATUS = 0x01, 0x02, 0x81
INFO, MANIFEST, CHANGED, READ = 0x10, 0x11, 0x12, 0x13
FILE_INFO, FILE_READ, RESULT, OS_STATUS = 0x20, 0x21, 0x22, 0x23
ANSWER, ERROR = 0x80, 0xFF
VERSION_FIELD = 32
RESULT_HEAD = 40
# FILE_INFO's state (enum pi_dlink_file_state).
FILE_NONE, FILE_DOWNLOADING, FILE_OFFERED, FILE_HELD = 0, 1, 2, 3
# INFO's state (the card's) and flags.
CARD_EMPTY, CARD_READY, CARD_UPDATING = 0, 1, 2
INFO_LIST, INFO_PREPARING, INFO_NO_CARD = 0x01, 0x02, 0x04
# ERROR's codes (enum pi_dlink_code).
BAD_REQUEST, NO_IMAGE, UPDATING, OUT_OF_RANGE, CARD = 2, 4, 5, 6, 7
# The most a MANIFEST, CHANGED or READ (and FILE_READ) answer carries.
MANIFEST_MAX, CHANGED_MAX, READ_MAX = 15, 120, 480


def encode(kind, session, seq, payload=b"", ack=0):
    """One frame, padded with zeros to the transfer's 512 bytes."""
    body = struct.pack("<2sBBHHHH", b"CL", VERSION, kind, session, seq, ack, len(payload)) + payload
    frame = body + struct.pack("<I", zlib.crc32(body))
    return frame + bytes(FRAME - len(frame))


@dataclass
class Frame:
    kind: int
    session: int
    seq: int
    ack: int
    payload: bytes


def decode(raw):
    """The frame at the start of raw, or None for nothing (0xff), damage or another protocol."""
    if len(raw) < HEADER + 4 or raw[:2] != b"CL" or raw[2] != VERSION:
        return None
    kind, session, seq, ack, length = struct.unpack_from("<BHHHH", raw, 3)
    if HEADER + length + 4 > len(raw):
        return None
    if zlib.crc32(raw[:HEADER + length]) != struct.unpack_from("<I", raw, HEADER + length)[0]:
        return None
    return Frame(kind, session, seq, ack, raw[HEADER:HEADER + length])


def version_field(text):
    raw = text.encode()
    assert len(raw) < VERSION_FIELD
    return raw + bytes(VERSION_FIELD - len(raw))


class BoardRefused(Exception):
    """ERROR (0xff): code, state, generation."""

    def __init__(self, payload):
        self.code, self.state = payload[0], payload[1]
        self.generation = struct.unpack_from("<I", payload, 4)[0]
        super().__init__(f"refused: code {self.code}, state {self.state}, generation {self.generation}")


class StandInPi:
    """The Pi's side of the link, driving a simulator through its pi command (test_board_sim.Sim)."""

    def __init__(self, sim, session=0x5A5A):
        self.sim = sim
        self.session = session
        self.seq = 0
        self.last = None

    def transfer(self, raw):
        """One transfer: what the board clocked out while the Pi clocked out raw."""
        reply = self.sim.ok("pi", op="transfer", hex=raw.hex())
        self.last = reply["pi"]
        return bytes.fromhex(reply["hex"])

    def next_seq(self):
        self.seq = (self.seq + 1) & 0xFFFF or 1
        return self.seq

    def poll(self):
        return decode(self.transfer(encode(POLL, self.session, 0)))

    def send(self, text, attempts=3):
        """A message (a JSON line), sent until a STATUS names it, as cranium-link sends."""
        seq = self.next_seq()
        for _ in range(attempts):
            self.transfer(encode(DATA, self.session, seq, text.encode()))
            status = self.poll()
            if status is not None and status.kind == STATUS and status.session == self.session \
                    and status.ack == seq:
                return True
        return False

    def request(self, kind, payload=b"", attempts=3):
        """A request, then a POLL for its answer, and the request again on anything else."""
        for _ in range(attempts):
            seq = self.next_seq()
            self.transfer(encode(kind, self.session, seq, payload))
            answer = self.poll()
            if answer is None or answer.seq != seq:
                continue
            if answer.kind == ERROR:
                raise BoardRefused(answer.payload)
            if answer.kind == kind | ANSWER:
                return answer.payload
        raise AssertionError(f"no answer to request 0x{kind:02x}")

    def info(self):
        """INFO: the card's state, generation and image, and the base of the last update."""
        p = self.request(INFO)
        assert len(p) == 196, len(p)
        return {
            "protocol": struct.unpack_from("<H", p, 0)[0], "state": p[2], "flags": p[3],
            "generation": struct.unpack_from("<I", p, 4)[0], "block_size": struct.unpack_from("<I", p, 8)[0],
            "block_count": struct.unpack_from("<I", p, 12)[0], "image_size": struct.unpack_from("<Q", p, 16)[0],
            "image_sha256": p[24:56], "table_sha256": p[56:88], "version": p[88:120].rstrip(b"\0").decode(),
            "changed": struct.unpack_from("<I", p, 120)[0], "base_version": p[124:156].rstrip(b"\0").decode(),
            "base_sha256": p[156:188], "done": struct.unpack_from("<I", p, 188)[0],
            "total": struct.unpack_from("<I", p, 192)[0],
        }

    def manifest(self, first, count):
        """MANIFEST: (generation, first, the block hashes)."""
        p = self.request(MANIFEST, struct.pack("<IHH", first, count, 0))
        generation, got_first, got = struct.unpack_from("<IIH", p, 0)
        return generation, got_first, [p[16 + 32 * i:48 + 32 * i] for i in range(got)]

    def changed(self, first, count):
        """CHANGED: (generation, how many the list has, first, its entries)."""
        p = self.request(CHANGED, struct.pack("<IHH", first, count, 0))
        generation, total, got_first, got = struct.unpack_from("<IIIH", p, 0)
        return generation, total, got_first, list(struct.unpack_from(f"<{got}I", p, 16))

    def read(self, block, offset, length):
        """READ: (generation, block, offset, the bytes)."""
        p = self.request(READ, struct.pack("<IIHH", block, offset, length, 0))
        generation, got_block, got_offset, got = struct.unpack_from("<IIIH", p, 0)
        return generation, got_block, got_offset, p[16:16 + got]

    def file_info(self):
        p = self.request(FILE_INFO)
        return {
            "protocol": struct.unpack_from("<H", p, 0)[0], "state": p[2], "flags": p[3],
            "generation": struct.unpack_from("<I", p, 4)[0], "size": struct.unpack_from("<I", p, 8)[0],
            "done": struct.unpack_from("<I", p, 12)[0], "result": p[16], "sha256": p[20:52],
            "version": p[52:84].rstrip(b"\0").decode(), "from": p[84:116].rstrip(b"\0").decode(),
        }

    def file_read(self, offset, length):
        return self.request(FILE_READ, struct.pack("<IHH", offset, length, 0))

    def result(self, code, generation, version, reason=""):
        raw = reason.encode()
        payload = struct.pack("<BBHI", code, len(raw), 0, generation) + version_field(version) + raw
        assert len(payload) == RESULT_HEAD + len(raw)
        return self.ack(self.request(RESULT, payload))

    def os_status(self, slot, default, trial, last, version, last_version=""):
        payload = struct.pack("<BBBB", ord(slot) if slot else 0, ord(default) if default else 0,
                              1 if trial else 0, last) + version_field(version) + version_field(last_version)
        return self.ack(self.request(OS_STATUS, payload))

    @staticmethod
    def ack(p):
        return {"generation": struct.unpack_from("<I", p, 0)[0], "state": p[4], "taken": p[5] == 1}


class SimTransport:
    """The simulated board's SPI link as tools/pi_delta_sim.py's HarnessTransport is: 512 bytes each way.

    With flip_every, one bit of what the Pi sends goes wrong in one transfer of that many, and one bit of
    what the board sends in another, as HarnessTransport damages them.
    """

    def __init__(self, sim, flip_every=0):
        self.sim = sim
        self.flip_every = flip_every
        self.count = 0

    def transfer(self, mosi):
        assert len(mosi) == FRAME
        self.count += 1
        if self.flip_every and self.count % self.flip_every == 0:
            mosi = bytearray(mosi)
            mosi[20] ^= 0x04
            mosi = bytes(mosi)
        miso = bytes.fromhex(self.sim.ok("pi", op="transfer", hex=mosi.hex())["hex"])
        if self.flip_every and self.count % self.flip_every == self.flip_every // 2:
            miso = bytearray(miso)
            miso[30] ^= 0x01
            miso = bytes(miso)
        return miso
