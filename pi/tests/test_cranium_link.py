#!/usr/bin/env python3
"""Tests for pi/cranium_link.py against a fake board that follows firmware/app/src/pi/pi_rx.c: it
delivers a DATA frame unless its (session, seq) is the last one it took, and its STATUS frame
acknowledges that last one. The fake can lose its replies, as a late READY or a glitch on MISO would.

    python3 pi/tests/test_cranium_link.py
Standard library only.
"""
import collections
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import cranium_link as cl  # noqa: E402


class FakeBoard:
    """The SPI bus with the board on it. Each transfer clocks out the armed STATUS frame and takes
    the Pi's frame, as the board's peripheral does."""

    def __init__(self):
        self.delivered = []
        self.session, self.seq, self.accepted_any = 0, 0, False
        self.lose_replies = 0       # this many of the next transfers answer with 0xff (nothing)
        self.take_data = True       # False: DATA frames are not taken either (the board is away)

    def transfer(self, data):
        reply = cl.encode(cl.Frame(cl.STATUS, self.session if self.accepted_any else 0, 0,
                                   self.seq if self.accepted_any else 0))
        frame, _ = cl.decode(data)
        if frame is not None and frame.type == cl.DATA and self.take_data:
            if not (self.accepted_any and (frame.session, frame.seq) == (self.session, self.seq)):
                self.accepted_any, self.session, self.seq = True, frame.session, frame.seq
                self.delivered.append(frame.payload.decode())
        if self.lose_replies:
            self.lose_replies -= 1
            return b"\xff" * cl.FRAME_SIZE
        return reply


class Lines:
    """A follower with lines handed to it by the test."""

    def __init__(self):
        self.next = []

    def lines(self):
        out, self.next = self.next, []
        return out


def make(board, seq=100):
    link = cl.Link(board, cl.NoReady(), session=7, sleep=lambda s: None)
    link.seq = seq
    return link


def run(link, follower, waiting, rounds=1):
    cl.follow(link, follower, waiting, clock=lambda: 0.0, sleep=lambda s: None, rounds=rounds)


class LinkTest(unittest.TestCase):
    def test_sends_in_order(self):
        board = FakeBoard()
        link, lines, waiting = make(board), Lines(), collections.deque(maxlen=10)
        lines.next = ["a", "b", "c"]
        run(link, lines, waiting)
        self.assertEqual(board.delivered, ["a", "b", "c"])
        self.assertEqual(link.stats["sent"], 3)
        self.assertFalse(waiting)

    def test_lost_acks_do_not_deliver_twice(self):
        # The board takes "b", but every status reply of that round is lost: the sender keeps "b"
        # for the next round, and must send it with the same seq so that the board drops it.
        board = FakeBoard()
        link, lines, waiting = make(board), Lines(), collections.deque(maxlen=10)
        lines.next = ["a"]
        run(link, lines, waiting)
        lines.next = ["b"]
        board.lose_replies = 2 * cl.ATTEMPTS
        run(link, lines, waiting)
        self.assertEqual(list(waiting), ["b"])
        run(link, lines, waiting)
        self.assertEqual(board.delivered, ["a", "b"])
        self.assertFalse(waiting)

    def test_seq_moves_on_only_when_acknowledged(self):
        board = FakeBoard()
        board.take_data = False
        link = make(board, seq=100)
        self.assertFalse(link.send("x"))
        self.assertEqual(link.seq, 100)
        board.take_data = True
        self.assertTrue(link.send("x"))
        self.assertEqual(link.seq, 101)

    def test_dropped_message_uses_up_its_seq(self):
        # "a" reaches the board but its acks are lost. Then "b" arrives with the queue full, so "a" is
        # dropped unacknowledged. "b" must not reuse "a"'s seq, or the board would take it for "a" again
        # and acknowledge it without delivering it.
        board = FakeBoard()
        link, lines, waiting = make(board), Lines(), collections.deque(maxlen=1)
        lines.next = ["a"]
        board.lose_replies = 2 * cl.ATTEMPTS
        run(link, lines, waiting)
        self.assertEqual(list(waiting), ["a"])
        lines.next = ["b"]
        run(link, lines, waiting)
        self.assertEqual(link.stats["dropped"], 1)
        self.assertEqual(board.delivered, ["a", "b"])
        self.assertFalse(waiting)

    def test_board_restart_takes_the_waiting_message(self):
        board = FakeBoard()
        link, lines, waiting = make(board), Lines(), collections.deque(maxlen=10)
        lines.next = ["a"]
        run(link, lines, waiting)
        restarted = FakeBoard()             # a new board knows no session: it takes everything new
        link.bus = restarted
        lines.next = ["b"]
        run(link, lines, waiting)
        self.assertEqual(restarted.delivered, ["b"])


class SpiLockTest(unittest.TestCase):
    """The lock is shared by cranium-link (the user) and fetch (root). /run/lock is sticky, and with
    fs.protected_regular an O_CREAT open of a file another user made there is refused, even to root:
    imitated here by refusing every O_CREAT open of a file that exists."""

    def setUp(self):
        import tempfile
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "cranium-spi.lock")
        self.real_open = os.open

    def tearDown(self):
        os.open = self.real_open
        self.dir.cleanup()

    def protected_regular(self):
        real = self.real_open

        def guarded(path, flags, *mode):
            if flags & os.O_CREAT and os.path.exists(path):
                raise PermissionError(13, "Permission denied", path)
            return real(path, flags, *mode)
        os.open = guarded

    def test_a_lock_another_user_made_is_taken(self):
        os.close(self.real_open(self.path, os.O_RDONLY | os.O_CREAT, 0o666))   # the other program's
        self.protected_regular()
        with cl.SpiLock(self.path) as lock:
            self.assertIsNotNone(lock.fd)

    def test_the_first_program_makes_it(self):
        self.protected_regular()
        with cl.SpiLock(self.path):
            self.assertTrue(os.path.exists(self.path))


class FakeGpiod:
    """gpiod as the kernel has it: one holder per line; a second request_lines is refused with EBUSY."""

    def __init__(self):
        import types
        self.held, self.high, self.requests = None, True, 0
        fake = self

        class Request:
            def __init__(self, owner):
                self.owner = owner

            def get_value(self, line):
                return "active" if fake.high else "inactive"

            def release(self):
                assert fake.held is self, "released a line it did not hold"
                fake.held = None

        def request_lines(chip, consumer, config):
            if fake.held is not None:
                raise OSError(16, "Device or resource busy")
            fake.requests += 1
            fake.held = Request(consumer)
            return fake.held

        self.module = types.SimpleNamespace(request_lines=request_lines, LineSettings=lambda **kw: kw)
        self.line = types.SimpleNamespace(
            Bias=types.SimpleNamespace(PULL_DOWN="pull-down"),
            Direction=types.SimpleNamespace(INPUT="input"),
            Value=types.SimpleNamespace(ACTIVE="active"))

    def ready(self):
        with mock.patch.dict(sys.modules, {"gpiod": self.module, "gpiod.line": self.line}):
            return cl.GpiodReady("/dev/gpiochip0", 25)


class ReadyWithTheLockTest(unittest.TestCase):
    """cranium-link and cranium-update fetch both use READY (GPIO 25). Only one program can hold a line,
    so each holds it only while it holds the SPI lock: plays go out and updates come in, both at once."""

    def setUp(self):
        import tempfile
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "cranium-spi.lock")
        self.gpio = FakeGpiod()

    def tearDown(self):
        self.dir.cleanup()

    def test_the_line_is_held_only_with_the_lock(self):
        link, fetch = self.gpio.ready(), self.gpio.ready()
        for _ in range(3):                       # they take turns, as the two programs do
            for ready in (link, fetch):
                with cl.SpiLock(self.path, ready):
                    self.assertTrue(ready.is_high())
                self.assertIsNone(self.gpio.held)
        self.assertEqual((link.busy, fetch.busy), (0, 0))

    def test_without_the_lock_the_line_reads_low(self):
        ready = self.gpio.ready()
        self.assertFalse(ready.is_high())
        self.assertIsNone(self.gpio.held)

    def test_a_line_an_older_fetch_holds_reads_low_and_the_message_waits(self):
        # An older Pi OS release's fetch holds READY for its whole run, lock or not.
        older_fetch = self.gpio.module.request_lines("/dev/gpiochip0", "cranium-update", {})
        board = FakeBoard()
        ready = self.gpio.ready()
        link = cl.Link(board, ready, session=7, sleep=lambda s: None, clock=iter(range(10**6)).__next__,
                       lock=cl.SpiLock(self.path, ready))
        self.assertFalse(link.send('{"t":"np"}'))      # no crash: not ready, the message waits
        self.assertGreater(ready.busy, 0)
        older_fetch.release()                          # fetch is done
        self.assertTrue(link.send('{"t":"np"}'))
        self.assertEqual(board.delivered, ['{"t":"np"}'])
        self.assertIsNone(self.gpio.held)

    def test_a_nested_hold_keeps_the_line_until_the_outer_one_ends(self):
        ready = self.gpio.ready()
        lock = cl.SpiLock(self.path, ready)
        with lock:
            with lock:
                self.assertTrue(ready.is_high())
            self.assertTrue(ready.is_high())
        self.assertIsNone(self.gpio.held)
        self.assertEqual(self.gpio.requests, 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
