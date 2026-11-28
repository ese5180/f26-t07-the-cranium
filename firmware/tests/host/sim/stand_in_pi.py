"""A stand-in Raspberry Pi on the simulated board's SPI link (sim_pi.c, docs/board-simulator.md).

The frames are #58's (src/pi/pi_frame.h, docs/pi-link.md): "CL", version 1, type, session, seq, ack,
length, payload, CRC-32, padded to the transfer's 512 bytes. The Pi is the SPI controller: each
transfer is one frame each way, and the board answers each frame in the next transfer. The requests
are those of Pi delta and OS updates (src/pi/pi_dlink.h): INFO 0x10 to READ 0x13, and FILE_INFO 0x20,
FILE_READ 0x21, RESULT 0x22 and OS_STATUS 0x23 from firmware 1.20.2. What a field means is the board's
header's to say; this only packs and unpacks them, as pi/cranium_link.py and tools/pi_delta_sim.py do.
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
INFO_NO_CARD = 0x04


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
