#!/usr/bin/env python3
"""Tests of pi/cranium_fetch.py (cranium-update fetch) against the board's own C code.

The board is firmware/tests/host/build/pi_delta_harness (src/pi/pi_rx.c, pi_dlink.c and pi_os.c, as
pi_link.c runs them), from PR #58's branch: its `os-update` puts an update file on a stand-in SD card
as a "pi_os" job downloads it, and its `serve --offer` is the board's end of the SPI link. The Pi is
the real pi/cranium_ota.py on files that stand for its card (as in test_cranium_ota.py).

    CRANIUM_PI_HARNESS=<path to pi_delta_harness> python3 pi/tests/test_cranium_fetch.py

Build the harness on #58's branch: make -C firmware/tests/host build/pi_delta_harness ZEPHYR_BASE=...
Without CRANIUM_PI_HARNESS the tests are skipped, and say so.
"""
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import unittest
from contextlib import contextmanager, redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import cranium_fetch as cf  # noqa: E402
import cranium_link as cl  # noqa: E402
import cranium_ota as ota  # noqa: E402
from test_cranium_ota import CardTest  # noqa: E402

HARNESS = os.environ.get("CRANIUM_PI_HARNESS", "")


class Board:
    """pi_delta_harness serve: each 512 bytes in is a transfer, each 512 out what the board clocked out.
    flip_every damages one transfer in so many, each way; die_after ends the link after so many."""

    def __init__(self, card, offer=True, flip_every=0, die_after=None, busy_every=0):
        extra = (["--offer"] if offer else []) + (["--busy-every", str(busy_every)] if busy_every else [])
        self.proc = subprocess.Popen([HARNESS, "serve", card, *extra], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.flip_every, self.die_after, self.count = flip_every, die_after, 0

    def transfer(self, mosi):
        self.count += 1
        if self.die_after is not None and self.count > self.die_after:
            return bytes(cl.FRAME_SIZE)                  # the board went away: nothing comes back
        if self.flip_every and self.count % self.flip_every == 0:
            mosi = bytearray(mosi)
            mosi[20] ^= 0x04
            mosi = bytes(mosi)
        self.proc.stdin.write(mosi)
        self.proc.stdin.flush()
        miso = self.proc.stdout.read(cl.FRAME_SIZE)
        if self.flip_every and self.count % self.flip_every == self.flip_every // 2:
            miso = bytearray(miso)
            miso[30] ^= 0x01
            miso = bytes(miso)
        return miso

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=30)
        lines = self.proc.stderr.read().decode().strip().splitlines()
        self.proc.stdout.close()
        self.proc.stderr.close()
        head, _, reason = lines[-1].partition(" reason=")
        out = dict(re.findall(r"(\w+)=(\S+)", head))
        out["reason"] = reason.strip()
        return out


@unittest.skipUnless(HARNESS and os.path.exists(HARNESS),
                     "needs CRANIUM_PI_HARNESS: the board's pi_delta_harness, from #58's branch")
class Fetch(CardTest):
    def setUp(self):
        super().setUp()
        self.board_card = self.path("board-card.img")
        self.state = cf.State(self.path("data/cranium-ota/fetch.json"))
        self.reboots = 0
        self.boot = "boot-1"
        self.board = {}

    # ---- the board
    def download(self, update, version, start="1.0.0"):
        with open(update, "rb") as f:
            data = f.read()
        got = subprocess.run([HARNESS, "os-update", self.board_card, update, version, start or "",
                              hashlib.sha256(data).hexdigest()], capture_output=True, text=True, timeout=120)
        self.assertEqual(got.returncode, 0, got.stderr)
        self.assertIn("result=ok", got.stdout)
        return data

    @contextmanager
    def link(self, **kw):
        board = Board(self.board_card, **kw)
        try:
            yield board
        finally:
            self.board = board.close()

    # ---- the Pi
    def fetch(self, **kw):
        """One run of fetch, as the timer starts it; the restart into a trial is recorded, not made."""
        with self.link(**kw) as board:
            client = cf.Client(board.transfer, sleep=lambda _: None)
            run = cf.Fetch(client, self.card, self.conf, self.state, log=self.log.append,
                           reboot=self.reboot, this_boot=lambda: self.boot)
            return run.run()

    def reboot(self):
        self.reboots += 1

    def parts(self):
        work = self.conf["CRANIUM_OTA_WORKDIR"]
        return [os.path.join(work, p) for p in sorted(os.listdir(work)) if p.endswith(".part")]

    def restart_into(self, slot, tryboot):
        """The Pi restarts: a new boot, from the slot the bootloader picks."""
        self.boot = f"boot-{int(self.boot.split('-')[1]) + 1}"
        if self.card.load_state().get("pending"):
            self.slot_versions[self.card.load_state()["pending"]["slot"]] = \
                self.card.load_state()["pending"]["version"]
        self.boot_from(partition={"a": 2, "b": 3}[slot], tryboot=tryboot)

    def confirm(self, healthy):
        return ota.confirm(self.card, self.conf, reboot=False, log=self.log.append,
                           check=lambda conf, log: healthy)

    def offer(self, version="1.1.0", changed=(1, 2), key=None, delta_from=True, start="1.0.0"):
        update = self.make(version, self.new_version(version, changed=changed), key=key, delta_from=delta_from)
        return self.download(update, version, start if delta_from else None)

    # ---- the tests
    def test_an_update_from_the_board_is_applied_and_confirmed(self):
        data = self.offer()
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(self.reboots, 1)
        self.assertEqual((self.board["result"], self.board["read"]), ("applied", str(len(data))))
        self.assertEqual((self.board["os_slot"], self.board["os_version"]), ("a", "1.0.0"))
        self.assertEqual(self.card.load_state()["pending"]["version"], "1.1.0")
        self.assertEqual(self.parts(), [], "the .part file is gone")
        # The trial: slot B, which confirm keeps; then fetch tells the board.
        self.restart_into("b", tryboot=True)
        self.assertEqual(self.confirm(True), "confirmed")
        self.assertEqual(self.fetch(), "trial confirmed")
        self.assertEqual((self.board["result"], self.board["os_slot"], self.board["os_version"],
                          self.board["os_last"]), ("confirmed", "b", "1.1.0", "confirmed"))
        # And then nothing more for that offer.
        self.assertEqual(self.fetch(), "handled already (confirmed)")
        self.assertEqual(self.reboots, 1)

    def test_the_same_file_offered_again_after_a_rollback_is_taken(self):
        # 1.1.0 confirmed; then the Pi goes back to 1.0.0 (a rollback), the board restarts and numbers
        # its offers from 1 again, and 1.1.0 is deployed again: the same file under the same key.
        self.offer()
        key = None
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        key = self.state["trial"]["key"]
        self.restart_into("b", tryboot=True)
        self.assertEqual(self.confirm(True), "confirmed")
        self.assertEqual(self.fetch(), "trial confirmed")
        self.assertEqual(self.state["handled"][key], "confirmed")
        self.assertEqual(self.fetch(), "handled already (confirmed)")   # still on 1.1.0: nothing to do
        # The rollback, as a signed downgrade leaves it: slot A, 1.0.0, kept.
        self.slot_versions["a"] = "1.0.0"
        state = self.card.load_state()
        state["last"] = {"version": "1.0.0", "slot": "a", "result": "confirmed"}
        self.card.save_state(state)
        self.restart_into("a", tryboot=False)
        self.board_card = self.path("board-card-2.img")
        self.offer()
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(self.reboots, 2)

    def test_the_trial_record_is_saved_before_the_file_is_dropped(self):
        self.offer()
        with mock.patch.object(cf.os, "unlink", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.fetch()
        saved = cf.State(self.path("data/cranium-ota/fetch.json"))
        self.assertEqual(saved["trial"]["version"], "1.1.0")

    def test_an_unreadable_running_version_with_nothing_confirmed_refuses_the_offer(self):
        self.offer()
        self.slot_versions["a"] = None
        self.boot_from(partition=2, tryboot=False)
        self.assertIn("running version is unknown", self.fetch())
        self.assertEqual(self.board["result"], "refused")

    def test_a_failed_trial_is_rolled_back_with_its_reason(self):
        self.offer()
        self.fetch()
        self.restart_into("b", tryboot=True)
        self.assertEqual(self.confirm(False), "failed")
        self.assertEqual(self.fetch(), "on trial: confirm has not decided yet")    # before the restart back
        self.restart_into("a", tryboot=False)
        self.assertEqual(self.confirm(True), "normal")
        self.assertEqual(self.fetch(), "trial rolled back: health check failed")
        self.assertEqual((self.board["result"], self.board["os_slot"], self.board["os_version"]),
                         ("rolled_back", "a", "1.0.0"))
        self.assertTrue(self.board["reason"].startswith("health check failed"), self.board)

    def test_a_trial_that_hung_or_lost_power_is_rolled_back(self):
        self.offer()
        self.fetch()
        self.restart_into("b", tryboot=True)                 # slot B never gets to confirm
        self.restart_into("a", tryboot=False)                # the power is cut; [all] boots A
        self.confirm(True)
        self.assertEqual(self.fetch(), "trial rolled back: the trial ended before its health check passed")
        self.assertEqual(self.board["result"], "rolled_back")

    def test_not_newer_is_refused_before_any_of_it_is_read(self):
        self.slot_versions["a"] = "1.2.0"
        self.boot_from(partition=2, tryboot=False)
        self.offer("1.1.0")
        self.assertEqual(self.fetch(), "refused: 1.1.0 is not newer than the running 1.2.0")
        self.assertEqual((self.board["result"], self.board["read"]), ("refused", "0"))
        self.assertEqual(self.board["reason"], "1.1.0 is not newer than the runn")   # the board keeps 32 bytes
        self.assertIsNone(self.card.load_state().get("pending"))

    def test_a_delta_from_another_version_is_refused_before_it_is_read(self):
        self.offer("1.1.0", start="0.9.0")
        self.assertTrue(self.fetch().startswith("refused: the running slot's boot partition is not 0.9.0"))
        self.assertEqual(self.board["read"], "0")

    def test_a_bad_signature_is_refused_in_applys_words(self):
        self.offer(key=self.other_key)
        self.assertEqual(self.fetch(), "refused: the signature does not match the Pi OS signing key")
        self.assertEqual(self.board["result"], "refused")
        self.assertEqual(self.reboots, 0)
        self.assertEqual(self.autoboot().count("boot_partition=3"), 1, "[tryboot] still names B, unused")

    def test_a_full_image_goes_in_too(self):
        self.offer(delta_from=False)
        self.assertEqual(self.fetch(), "applied: restarting into the trial")

    def test_a_read_cut_off_goes_on_from_where_it_stopped(self):
        data = self.offer(changed=range(1, 40))
        with self.assertRaises(cf.LinkError):
            with self.link(die_after=30) as board:
                cf.Fetch(cf.Client(board.transfer, sleep=lambda _: None), self.card, self.conf, self.state,
                         log=self.log.append, reboot=self.reboot, this_boot=lambda: self.boot).run()
        part = self.parts()
        self.assertEqual(len(part), 1)
        have = os.path.getsize(part[0])
        self.assertGreater(have, 0)
        self.assertLess(have, len(data))
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(int(self.board["read"]), len(data))
        self.assertIn(f"# reading 1.1.0 from the board: {have} of {len(data)} bytes here", self.log)

    def test_a_noisy_wire_and_a_busy_card_still_get_it_whole(self):
        self.offer(changed=range(1, 30))
        self.assertEqual(self.fetch(flip_every=7, busy_every=5), "applied: restarting into the trial")
        self.assertEqual(self.board["result"], "applied")

    def test_nothing_offered_is_nothing_to_do(self):
        self.offer()
        self.assertEqual(self.fetch(offer=False), "nothing offered (a file is held)")
        self.assertEqual(self.board["os_version"], "1.0.0", "the status went all the same")

    def test_while_audio_plays_the_file_waits_unanswered(self):
        self.offer()
        with mock.patch.object(ota, "audio_busy", return_value="audio is playing"):
            self.assertEqual(self.fetch(), "not now: audio is playing")
        self.assertEqual(self.board["result"], "none")
        self.assertEqual(len(self.parts()), 1, "the file read is kept for the next run")
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(self.board["read"].isdigit(), True)

    def test_the_restart_waits_for_the_music_and_a_stopped_restart_happens_next_run(self):
        self.offer()
        self.reboot = mock.Mock(side_effect=KeyboardInterrupt)        # fetch stopped before it restarts
        with self.assertRaises(KeyboardInterrupt):
            self.fetch()
        self.reboot = mock.Mock()
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.reboot.assert_called_once()
        self.assertEqual(self.board["result"], "applied")

    def test_no_new_offer_is_taken_while_a_trial_is_undecided(self):
        self.offer()
        self.fetch()
        self.restart_into("b", tryboot=True)
        self.state["trial"] = None                         # as if fetch's own state were lost
        self.state.save()
        self.assertEqual(self.fetch(), "a trial is undecided: the offer waits")

    def test_the_next_update_goes_in_the_same_boot_once_the_trial_is_kept(self):
        self.offer()
        self.fetch()
        self.restart_into("b", tryboot=True)
        self.confirm(True)
        self.assertEqual(self.fetch(), "trial confirmed")
        update = self.make("1.2.0", self.new_version("1.2.0", changed=(5,)), delta_from=False)
        self.download(update, "1.2.0", None)
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(self.card.load_state()["pending"]["slot"], "a")
        self.assertEqual(self.reboots, 2)

    def test_an_error_of_the_pis_own_is_tried_three_runs_then_refused(self):
        self.offer()
        full = OSError(28, "No space left on device")
        with mock.patch.object(ota, "apply_update", side_effect=full):
            self.assertEqual(self.fetch(), "not applied (No space left on device): tried again next run")
            self.assertEqual(self.board["result"], "none")
            self.fetch()
            self.assertEqual(self.fetch(), "refused: local: No space left on device")
        self.assertEqual(self.board["result"], "refused")
        self.assertTrue(self.board["reason"].startswith("local: No space"))

    def test_a_result_the_board_did_not_answer_goes_first_next_run(self):
        self.offer()
        self.state["unanswered"].append({"code": cf.REFUSED, "generation": 99, "version": "9.9.9",
                                         "reason": "an old one", "key": None})
        self.state.save()
        self.fetch()
        self.assertIn("# RESULT refused for 9.9.9 (generation 99): an old one; the board no longer holds it",
                      self.log)
        self.assertEqual(self.state["unanswered"], [])

    def test_the_status_message_is_the_status_line(self):
        self.offer()
        self.fetch(offer=False)
        line = cf.status_message(ota.status(self.card))
        self.assertTrue(line.startswith('{"t":"os","slot":"a"'))
        self.assertLessEqual(len(line.encode()), cl.PAYLOAD_MAX)
        self.assertEqual((self.board["os_known"], self.board["os_slot"]), ("1", "a"))

    def test_the_health_check_after_another_programs_request_still_reads_status(self):
        self.offer()
        with self.link() as board:
            # fetch's FILE_INFO, whose answer nobody takes (fetch was stopped): the next transfer brings it.
            board.transfer(cl.encode(cl.Frame(cf.FILE_INFO, 1, 7)))
            link = cl.Link(board, cl.NoReady(), sleep=lambda _: None)
            self.assertIsNotNone(link.check())


class StreamBoard(Board):
    """pi_delta_harness stream: a board with no SD card (APP_PI_OS_STREAM), whose windows are filled from
    the update file between transfers, as its thread fills them from the server. fail_every: every Nth
    fill fails and is asked for again."""

    def __init__(self, update, version, start, window=1024, fail_every=0, **_):
        with open(update, "rb") as f:
            sha = hashlib.sha256(f.read()).hexdigest()
        args = [HARNESS, "stream", update, version, start or "", sha, "--window", str(window)]
        if fail_every:
            args += ["--fail-every", str(fail_every)]
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.flip_every, self.die_after, self.count = 0, None, 0

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=30)
        lines = self.proc.stderr.read().decode().strip().splitlines()
        self.proc.stdout.close()
        self.proc.stderr.close()
        head, _, reason = lines[-1].partition(" reason=")
        out = dict(re.findall(r"(\w+)=(\S+)", head))
        out.update(dict(re.findall(r"(\w+)=(\d+)", lines[-2])))
        out["reason"] = reason.strip()
        return out


@unittest.skipUnless(HARNESS and os.path.exists(HARNESS),
                     "needs CRANIUM_PI_HARNESS: the board's pi_delta_harness, with its stream command")
class StreamFetch(Fetch):
    """The same fetch, against a board that streams the file instead of keeping it on a card: every
    window the Pi reads past is fetched only once it is wanted, so FILE_READ hears "busy" until then."""

    stream_kw = {}

    def download(self, update, version, start="1.0.0"):
        with open(update, "rb") as f:
            data = f.read()
        self.streamed = (update, version, start)
        return data

    @contextmanager
    def link(self, **kw):
        kw.pop("offer", None)
        board = StreamBoard(*self.streamed, **{**self.stream_kw, **kw})
        try:
            yield board
        finally:
            self.board = board.close()

    def test_a_streamed_update_is_applied_and_confirmed(self):
        data = self.offer(changed=tuple(range(1, 30)))
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertGreater(int(self.board["pending"]), 0, "the Pi heard busy while windows came")
        self.assertEqual(int(self.board["failed_fills"]), 0)
        self.assertEqual((self.board["result"], self.board["read"]), ("applied", str(len(data))))
        self.restart_into("b", tryboot=True)
        self.assertEqual(self.confirm(True), "confirmed")
        self.assertEqual(self.fetch(), "trial confirmed")
        self.assertEqual((self.board["result"], self.board["os_version"]), ("confirmed", "1.1.0"))

    def test_fills_that_fail_are_asked_for_again(self):
        self.stream_kw = {"fail_every": 3}
        self.offer(changed=tuple(range(1, 30)))
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertGreater(int(self.board["failed_fills"]), 0)

    def test_the_smallest_window_streams_too(self):
        self.stream_kw = {"window": 512}
        data = self.offer(changed=tuple(range(1, 30)))
        self.assertEqual(self.fetch(), "applied: restarting into the trial")
        self.assertEqual(self.board["read"], str(len(data)))

    def test_a_streamed_file_with_a_bad_signature_is_refused_by_the_pi(self):
        # The board checks nothing of a streamed file: the Pi's apply is what refuses it.
        self.offer(key=self.other_key)
        self.assertEqual(self.fetch(), "refused: the signature does not match the Pi OS signing key")
        self.assertEqual(self.board["result"], "refused")
        self.assertEqual(self.reboots, 0)

    def test_a_streamed_file_that_is_not_newer_is_refused_before_any_of_it_is_read(self):
        self.slot_versions["a"] = "1.2.0"
        self.boot_from(partition=2, tryboot=False)
        self.offer("1.1.0")
        self.assertEqual(self.fetch(), "refused: 1.1.0 is not newer than the running 1.2.0")
        self.assertEqual((self.board["read"], self.board["misses"]), ("0", "0"))


# Fetch's own tests are a card's: a streaming board keeps nothing across runs (its card is RAM), so they
# are not run here; StreamFetch takes only Fetch's helpers.
for _name in [n for n in vars(Fetch) if n.startswith("test_") and n not in vars(StreamFetch)]:
    setattr(StreamFetch, _name, None)


class Pieces(unittest.TestCase):
    def test_a_reason_is_cut_on_a_character(self):
        self.assertEqual(cf.cut("a" * 300), b"a" * 255)
        text = "a" * 254 + "é"
        self.assertEqual(cf.cut(text), b"a" * 254)
        self.assertEqual(cf.cut("é" * 3, 5), "éé".encode())

    def test_state_survives_a_bad_file(self):
        d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "__pycache__")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "fetch-state-test.json")
        with open(path, "w") as f:
            f.write("{not json")
        s = cf.State(path)
        self.assertEqual((s["handled"], s["unanswered"], s["trial"]), ({}, [], None))
        os.unlink(path)


if __name__ == "__main__":
    unittest.main()
