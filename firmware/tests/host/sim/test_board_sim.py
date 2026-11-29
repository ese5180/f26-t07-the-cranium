#!/usr/bin/env python3
"""Scenarios for the board simulator (docs/board-simulator.md), each on a new simulator process.

    make -C firmware/tests/host sim

or, with the simulator built, BOARD_SIM=firmware/tests/host/build/board_sim python3 this file.

The simulated cloud follows main's console (2.31.3 and later, #329): a revoke cancels the release's
gold-* jobs too. The rule of console 2.31.2, which left them queued (#328), is kept as a scenario.

A scenario of a bug that a firmware version fixes is an expected failure on the firmware before it
(expected_failure_before()). BOARD_SIM_VERSION names the VERSION file of the firmware built into the
simulator, which `make sim` sets, also for SIM_SRC=<another checkout>.
"""

import hashlib
import importlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

from stand_in_pi import (BAD_REQUEST, CARD, CARD_EMPTY, CARD_READY, CHANGED_MAX, FILE_DOWNLOADING, FILE_HELD,
                         FILE_NONE, FILE_OFFERED, INFO_LIST, MANIFEST_MAX, NO_IMAGE, OUT_OF_RANGE,
                         READ_MAX, UPDATING, BoardRefused, SimTransport, StandInPi, encode)

HERE = os.path.dirname(os.path.abspath(__file__))
BOARD_SIM = os.environ.get("BOARD_SIM", os.path.join(HERE, "..", "build", "board_sim"))
VERSION_FILE = os.environ.get("BOARD_SIM_VERSION", os.path.join(HERE, "..", "..", "..", "app", "VERSION"))
# The checkout of the firmware under test (SIM_SRC, or this one), and its source.
FIRMWARE_ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(VERSION_FILE)), "..", ".."))
FIRMWARE_SRC = os.path.join(FIRMWARE_ROOT, "firmware", "app", "src")


def firmware_tool(name):
    """A module of the firmware under test's tools/ (its own stand-ins for the Pi), or None without it."""
    tools = os.path.join(FIRMWARE_ROOT, "tools")
    if not os.path.exists(os.path.join(tools, name + ".py")):
        return None
    if tools not in sys.path:
        sys.path.insert(0, tools)
    # Nothing written into the other checkout.
    sys.dont_write_bytecode = True
    return importlib.import_module(name)


def built_version():
    """The firmware's version as (major, minor, patch), from its VERSION file."""
    fields = {}
    with open(VERSION_FILE, encoding="utf-8") as handle:
        for line in handle:
            name, _, value = line.partition("=")
            fields[name.strip()] = value.strip()
    return tuple(int(fields[name]) for name in ("VERSION_MAJOR", "VERSION_MINOR", "PATCHLEVEL"))


def expected_failure_before(version, why):
    """An expected failure on a firmware older than version, which fixes what the scenario checks."""
    def decorate(test):
        if built_version() < version:
            test = unittest.expectedFailure(test)
        test.__doc__ = f"{why} (fixed in {'.'.join(map(str, version))})"
        return test
    return decorate

START = "1.19.3+0"
NEXT = "1.20.0+0"


class Sim:
    """One simulator process, driven by its JSON lines."""

    def __init__(self):
        self.process = subprocess.Popen(
            [BOARD_SIM],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self.events = []
        # Where the next run_until() starts looking: right after what the last one found.
        self.cursor = 0
        ready = json.loads(self.process.stdout.readline())
        assert ready["ev"] == "ready", ready

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.write('{"cmd":"quit"}\n')
            self.process.stdin.close()
            self.process.wait(timeout=10)
        self.process.stdout.close()

    def send(self, cmd, **fields):
        """The command's reply; its events are added to self.events."""
        self.process.stdin.write(json.dumps({"cmd": cmd, **fields}) + "\n")
        self.process.stdin.flush()
        while True:
            line = self.process.stdout.readline()
            if not line:
                raise AssertionError(f"the simulator ended during {cmd}")
            message = json.loads(line)
            if "re" in message:
                return message
            self.events.append(message)

    def ok(self, cmd, **fields):
        reply = self.send(cmd, **fields)
        if not reply["ok"]:
            raise AssertionError(f"{cmd} {fields}: {reply['error']}")
        return reply

    def run(self, seconds):
        self.ok("run", seconds=seconds)

    def clear(self):
        self.events = []
        self.cursor = 0

    def run_until(self, predicate, seconds, step=0.25):
        """The first event after the last one found that matches, running at most seconds for it.

        Events that a command brought already count, so that a boot from REBOOT or power_on is found.
        """
        waited = 0.0
        while True:
            for index in range(self.cursor, len(self.events)):
                if predicate(self.events[index]):
                    self.cursor = index + 1
                    return self.events[index]
            self.cursor = len(self.events)
            if waited >= seconds:
                break
            self.run(step)
            waited += step
        raise AssertionError(f"nothing matched in {seconds} s; last events: {self.events[-8:]}")

    def state(self):
        return self.ok("state")["board"]

    def cloud(self, op, **fields):
        return self.ok("cloud", op=op, **fields)

    def job(self, job_id):
        for job in self.cloud("jobs")["jobs"]:
            if job["id"] == job_id:
                return job
        raise AssertionError(f"no job {job_id}")

    def serial(self):
        return [e["text"] for e in self.events if e["ev"] == "serial"]

    def console(self, line):
        """What the board answered to one console line: the lines after its echo, up to OK or ERR."""
        self.clear()
        self.ok("console", line=line)
        lines = self.serial()
        start = lines.index(line) + 1 if line in lines else 0
        reply = []
        for text in lines[start:]:
            reply.append(text)
            if text == "OK" or text.startswith(("OK ", "ERR")):
                break
        return reply

    def bluetooth(self, op, **fields):
        return self.ok("bluetooth", op=op, **fields)["bluetooth"]

    def logs(self):
        return [e["text"] for e in self.events if e["ev"] == "log"]

    def online(self):
        """A provisioned board on START, on the cloud."""
        self.ok("power_on", version=START)
        self.run_until(lambda e: e["ev"] == "log" and e["text"] == "Connected to AWS IoT", 10)

    def deploy(self, version=NEXT, **release):
        self.cloud("release", version=version, **release)
        return self.cloud("deploy", version=version)["job"]


def is_boot(version):
    return lambda e: e["ev"] == "boot" and e.get("version") == version


def job_status(job_id, status):
    return lambda e: (
        e["ev"] == "cloud" and e["what"] == "job_update" and e["job"] == job_id
        and e.get("status") == status and e["accepted"]
    )


class Scenario(unittest.TestCase):
    def setUp(self):
        self.sim = Sim()

    def tearDown(self):
        self.sim.close()


class TestConsole(Scenario):
    def test_help_and_status(self):
        sim = self.sim
        sim.online()
        sim.clear()
        sim.ok("console", line="HELP")
        text = "\n".join(sim.serial())
        for command in ("STATUS", "WIFI", "REBOOT", "FACTORY_RESET"):
            self.assertIn(command, text)

        sim.clear()
        sim.ok("console", line="STATUS")
        text = "\n".join(sim.serial())
        self.assertIn(START, text)
        self.assertIn("idle", text)

    def test_a_console_reboot_boots_the_same_image(self):
        sim = self.sim
        sim.online()
        sim.ok("console", line="REBOOT")
        sim.run_until(is_boot(START), 5)
        self.assertEqual(sim.state()["flash"]["primary"]["trailer"], False)


class TestUpdate(Scenario):
    def test_happy_path_download_swap_trial_confirm(self):
        sim = self.sim
        sim.online()
        job = sim.deploy()

        sim.run_until(job_status(job, "IN_PROGRESS"), 10)
        sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "swapped", 60)
        sim.run_until(is_boot(NEXT), 1)
        self.assertTrue(sim.state()["ota"]["trial"])
        sim.run_until(job_status(job, "SUCCEEDED"), 20)

        state = sim.state()
        self.assertEqual(state["version"], NEXT)
        self.assertEqual(state["ota"]["last_result"], "succeeded")
        self.assertFalse(state["ota"]["trial"])
        self.assertTrue(state["flash"]["primary"]["image_ok"])
        self.assertEqual(state["flash"]["secondary"]["version"], START)
        sim.run(2)
        reported = sim.cloud("shadow")["shadow"]["reported"]
        self.assertEqual(reported["firmware"], NEXT)
        self.assertEqual(reported["ota"]["state"], "idle")

    def test_rollback_when_the_trial_is_not_confirmed(self):
        sim = self.sim
        sim.online()
        job = sim.deploy()

        sim.run_until(is_boot(NEXT), 90)
        # The new image never reaches the cloud, so it cannot prove itself.
        sim.ok("wifi", up=False)
        sim.run_until(lambda e: e["ev"] == "log" and "not confirmed" in e["text"], 310, step=5)
        sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "reverted", 1)
        sim.run_until(is_boot(START), 1)

        sim.ok("wifi", up=True)
        event = sim.run_until(job_status(job, "FAILED"), 20)
        self.assertEqual(event["details"]["reason"], "rolled_back")
        state = sim.state()
        self.assertEqual(state["version"], START)
        self.assertEqual(state["ota"]["last_result"], "rolled_back")
        self.assertEqual(state["flash"]["secondary"]["version"], NEXT)

    def test_power_cut_during_the_swap(self):
        sim = self.sim
        sim.online()
        sim.ok("power_cut", during="swap", after_sectors=10)
        job = sim.deploy()

        lost = sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "power_lost", 90)
        self.assertEqual(lost["sector"], 10)
        self.assertFalse(sim.state()["powered"])
        self.assertEqual(sim.state()["flash"]["swap"]["sector"], 10)

        sim.ok("power_on")
        sim.run_until(is_boot(NEXT), 1)
        self.assertTrue(any(e["ev"] == "bootloader" and e["action"] == "resume_swap" for e in sim.events))
        sim.run_until(job_status(job, "SUCCEEDED"), 20)
        self.assertEqual(sim.state()["version"], NEXT)

    def test_an_image_for_another_board_is_refused(self):
        sim = self.sim
        sim.online()
        job = sim.deploy(board="nrf5340dk")

        event = sim.run_until(job_status(job, "FAILED"), 30)
        self.assertEqual(event["details"]["reason"], "incompatible_board")
        self.assertIn("nrf5340dk", event["details"]["detail"])
        state = sim.state()
        self.assertEqual(state["version"], START)
        self.assertIsNone(state["flash"]["secondary"]["version"])
        self.assertFalse(any(e["ev"] == "bootloader" and e["action"] == "swap" for e in sim.events))

    def test_wifi_lost_during_the_download_and_the_update_finishes(self):
        sim = self.sim
        sim.online()
        job = sim.deploy(size=600 * 1024)

        sim.run_until(job_status(job, "IN_PROGRESS"), 10)
        sim.run(3)
        self.assertEqual(sim.state()["ota"]["state"], "downloading")
        sim.ok("wifi", up=False)
        sim.run(5)
        self.assertFalse(sim.state()["network"]["wifi"])

        sim.ok("wifi", up=True)
        sim.run_until(job_status(job, "SUCCEEDED"), 180, step=1)
        self.assertEqual(sim.state()["version"], NEXT)

    def test_an_image_whose_hash_is_wrong_is_never_installed(self):
        sim = self.sim
        sim.online()
        job = sim.deploy(bad_hash=True)
        # The job's SHA-256 is of the file as it is, so the board takes it: the bootloader refuses it.
        sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "refused", 90)
        event = sim.run_until(job_status(job, "FAILED"), 20)
        self.assertEqual(event["details"]["reason"], "not_installed")
        self.assertEqual(sim.state()["version"], START)

    def test_a_download_that_is_not_the_release_never_reaches_the_bootloader(self):
        sim = self.sim
        sim.online()
        job = sim.deploy(tampered=True)
        # The file differs from the job's SHA-256: the board's own check (ota.c) fails it, before any swap.
        event = sim.run_until(job_status(job, "FAILED"), 120)
        self.assertEqual(event["details"]["reason"], "digest_mismatch")
        self.assertFalse([e for e in sim.events if e["ev"] == "bootloader" and e.get("action") in ("swap", "refused")])
        self.assertEqual(sim.state()["version"], START)


class TestGolden(Scenario):
    def updated(self):
        sim = self.sim
        sim.online()
        job = sim.deploy()
        sim.run_until(job_status(job, "SUCCEEDED"), 120, step=1)

    def test_promotion_seals_the_confirmed_image(self):
        sim = self.sim
        self.updated()
        job = sim.cloud("promote_golden", version=NEXT)["job"]
        sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "golden", 60)
        sim.run_until(job_status(job, "SUCCEEDED"), 20)
        golden = sim.state()["flash"]["golden"]
        self.assertEqual(golden["version"], NEXT)
        self.assertEqual(golden["floor"], 1)

    def revoke_while_offline(self):
        sim = self.sim
        self.updated()
        sim.ok("wifi", up=False)
        sim.run(2)
        job = sim.cloud("promote_golden", version=NEXT)["job"]
        sim.cloud("revoke", version=NEXT)
        sim.ok("wifi", up=True)
        sim.run(60)
        return job

    def test_a_revoke_during_a_promotion_stops_it_328(self):
        # Console 2.31.3 (#329), on main: a revoke cancels the release's gold-* jobs too.
        job = self.revoke_while_offline()
        self.assertIsNone(self.sim.state()["flash"]["golden"]["version"])
        self.assertEqual(self.sim.job(job)["status"], "CANCELED")

    def test_with_console_2_31_2_rule_the_board_seals_the_revoked_release(self):
        # The bug of #328, kept as what the simulated cloud can still show.
        self.sim.cloud("rules", revoke_cancels_golden=False)
        job = self.revoke_while_offline()
        self.assertEqual(self.sim.state()["flash"]["golden"]["version"], NEXT)
        self.assertNotEqual(self.sim.job(job)["status"], "CANCELED")

    @expected_failure_before((1, 19, 5), "A revoke after the board took the promotion stops it (#345)")
    def test_a_revoke_after_the_board_took_the_promotion_stops_it_345(self):
        # The board answers the gold-* job IN_PROGRESS; then the release is revoked, and console 2.31.3's
        # revoke (the simulated cloud's rule by default) cancels the promotion with force. Up to 1.19.4
        # the record was already in the request sector and the restart 10 s later sealed it. From 1.19.5
        # the board looks at the job once more before it writes anything, and the cancelled promotion is
        # never sealed.
        sim = self.sim
        self.updated()
        job = sim.cloud("promote_golden", version=NEXT)["job"]
        sim.run_until(job_status(job, "IN_PROGRESS"), 20)
        self.assertEqual(sim.cloud("revoke", version=NEXT)["cancelled"], [job])
        sim.run(90)
        golden = sim.state()["flash"]["golden"]
        self.assertFalse([e for e in sim.events if e["ev"] == "bootloader" and e["action"] == "golden"])
        self.assertIsNone(golden["version"])
        self.assertIsNone(golden["request"])
        self.assertEqual(golden["floor"], 0)
        self.assertEqual(sim.job(job)["status"], "CANCELED")
        self.assertEqual(sim.state()["version"], NEXT)

    def test_a_promotion_still_wanted_at_the_last_look_is_sealed(self):
        # The same promotion with no revoke: sealed, the job SUCCEEDED, on every firmware.
        sim = self.sim
        self.updated()
        job = sim.cloud("promote_golden", version=NEXT)["job"]
        sim.run_until(job_status(job, "IN_PROGRESS"), 20)
        sim.run_until(lambda e: e["ev"] == "bootloader" and e["action"] == "golden", 60)
        sim.run_until(job_status(job, "SUCCEEDED"), 30)
        self.assertEqual(sim.state()["flash"]["golden"]["version"], NEXT)


class TestBoard(Scenario):
    def test_online_leds_take_turns(self):
        sim = self.sim
        sim.online()
        sim.ok("watch", leds=True)
        sim.clear()
        sim.run(2)
        changes = [e for e in sim.events if e["ev"] == "led"]
        self.assertTrue(any(e["n"] == 1 for e in changes))
        self.assertTrue(any(e["n"] == 2 for e in changes))

    def test_holding_button_2_is_a_factory_reset(self):
        sim = self.sim
        sim.online()
        sim.ok("button", n=2, action="hold", ms=5500)
        sim.run_until(is_boot(START), 2)
        self.assertTrue(sim.state()["factory"])

    def test_a_short_press_of_button_2_is_not(self):
        sim = self.sim
        sim.online()
        sim.ok("button", n=2, action="click")
        sim.run(1)
        self.assertFalse(sim.state()["factory"])


def help_rows(lines):
    """HELP's table as {command: arguments}, each row's wrapped ARGUMENTS cell put back together."""
    rows = {}
    command = None
    for text in lines:
        match = re.match(r"^[* ] (\S+)?\s+(.*)$", text)
        if text.startswith("+") or match is None:
            command = None
            continue
        name = text[2:20].strip()
        cell = text[20:45].strip()
        if name:
            command = name
            rows[command] = cell
        elif command is not None and cell:
            rows[command] = f"{rows[command]} {cell}".strip()
    return rows


class TestBluetooth(Scenario):
    """The simulated Bluetooth of the nRF7002 DK as it ships: offline mode and the board's own passkey."""

    def new_passkey(self):
        reply = self.sim.console("BT_OFFLINE|NEW")
        match = re.match(r"OK passkey (\d{6}), advertising as (Cranium-[0-9A-F]{4})", reply[-1])
        self.assertIsNotNone(match, reply)
        return match.group(1), match.group(2)

    def open_window(self):
        self.sim.ok("button", n=1, action="hold")
        self.sim.run_until(lambda e: e["ev"] == "bluetooth" and e["what"] == "open", 1)

    @expected_failure_before((1, 19, 4), "#327: HELP names every section that STATUS has")
    def test_help_names_every_status_section(self):
        sim = self.sim
        sim.online()
        rows = help_rows(sim.console("HELP"))
        self.assertIn("BT_PASSKEY", rows)
        self.assertIn("BT_OFFLINE", rows)
        known = sim.console("STATUS|nothing")[-1]
        self.assertTrue(known.startswith("ERR unknown section, use one of: "), known)
        sections = known.split(": ", 1)[1].split()
        # The board's six, and "pi" in a build with the Pi's link.
        for section in ("device", "wifi", "cloud", "certs", "bluetooth", "update"):
            self.assertIn(section, sections)
        self.assertEqual(rows["STATUS"], "[<" + " or ".join(sections) + ">]")
        for section in sections:
            self.assertEqual(sim.console(f"STATUS|{section}")[-1], "OK", section)

    def test_the_boards_own_passkey_survives_a_restart_not_a_factory_reset(self):
        sim = self.sim
        sim.online()
        _, name = self.new_passkey()
        status = sim.console("STATUS|bluetooth")
        self.assertIn("bt passkey     set", status)
        self.assertIn(f"bt name        {name}", status)
        sim.ok("console", line="REBOOT")
        sim.run_until(is_boot(START), 5)
        self.assertIn("bt passkey     set", sim.console("STATUS|bluetooth"))
        sim.ok("power_off")
        sim.ok("power_on")
        sim.run(1)
        self.assertIn("bt passkey     set", sim.console("STATUS|bluetooth"))
        sim.ok("button", n=2, action="hold", ms=5500)
        sim.run_until(is_boot(START), 2)
        # The factory reset erased it with everything else (STATUS waits for INIT in factory mode).
        self.assertTrue(sim.state()["factory"])
        self.assertFalse(sim.state()["bluetooth"]["stored"])

    def test_a_phone_pairs_with_the_boards_own_passkey_in_the_window(self):
        sim = self.sim
        sim.online()
        passkey, _ = self.new_passkey()
        sim.clear()
        self.open_window()
        self.assertEqual(sim.state()["ota"]["state"], "bluetooth")
        self.assertIn("bt window      open", sim.console("STATUS|bluetooth"))
        sim.clear()
        sim.bluetooth("connect")
        self.assertIn("[BT] pairing with the board's own passkey: it is never shown here", sim.serial())
        self.assertFalse(any(passkey in text for text in sim.serial()))
        wrong = "000000" if passkey != "000000" else "000001"
        sim.bluetooth("pair", passkey=wrong)
        sim.run(1)
        self.assertIn("bt failures    1 of 3", sim.console("STATUS|bluetooth"))
        self.assertTrue(sim.bluetooth("pair", passkey=passkey)["paired"])
        sim.bluetooth("disconnect")
        # Button 2 closes the window, and the board is back where it was.
        sim.ok("button", n=2, action="click")
        sim.run_until(lambda e: e["ev"] == "bluetooth" and e["what"] == "closed", 2)
        self.assertEqual(sim.state()["ota"]["state"], "idle")
        self.assertIn("bt window      closed", sim.console("STATUS|bluetooth"))

    def test_three_wrong_passkeys_lock_it_and_close_the_window(self):
        sim = self.sim
        sim.online()
        passkey, _ = self.new_passkey()
        wrong = "000000" if passkey != "000000" else "000001"
        self.open_window()
        sim.bluetooth("connect")
        for _ in range(3):
            sim.bluetooth("pair", passkey=wrong)
        sim.run_until(lambda e: e["ev"] == "bluetooth" and e["what"] == "closed", 3)
        self.assertIn("bt passkey     locked", sim.console("STATUS|bluetooth"))
        # Locked is stored: a restart does not give the passkey another three tries.
        sim.ok("reset")
        self.assertIn("bt passkey     locked", sim.console("STATUS|bluetooth"))

    def test_a_board_without_its_own_passkey_shows_a_new_one_for_each_pairing(self):
        sim = self.sim
        sim.online()
        self.open_window()
        sim.clear()
        sim.bluetooth("connect")
        shown = [t for t in sim.serial() if re.match(r"^\[BT\] passkey \d{6}$", t)]
        self.assertEqual(len(shown), 1, sim.serial())
        self.assertTrue(sim.bluetooth("pair", passkey=shown[0][-6:])["paired"])

    def test_the_window_closes_by_itself(self):
        sim = self.sim
        sim.online()
        self.open_window()
        sim.run_until(lambda e: e["ev"] == "bluetooth" and e["what"] == "closed", 200, step=5)
        self.assertEqual(sim.state()["bluetooth"]["window"], "closed")
        self.assertEqual(sim.state()["ota"]["state"], "idle")


def pi_level():
    """What Pi link the simulator has: None, "link" (#58's) or "delta" (with Pi updates' requests)."""
    sim = Sim()
    try:
        return sim.ok("info").get("pi")
    finally:
        sim.close()


PI_LEVEL = pi_level() if os.access(BOARD_SIM, os.X_OK) else None


@unittest.skipIf(PI_LEVEL is None, "the simulator has no Pi link: make sim SIM_SRC=<a firmware with src/pi>")
class TestPiLink(Scenario):
    """A stand-in Raspberry Pi on the board's SPI link (stand_in_pi.py), on the real pi_link.c."""

    def setUp(self):
        super().setUp()
        self.sim.online()
        self.pi = StandInPi(self.sim)

    def test_a_message_is_delivered_once_and_acknowledged(self):
        sim, pi = self.sim, self.pi
        self.assertTrue(sim.state()["pi"]["ready"])
        sim.clear()
        self.assertTrue(pi.send('{"t":"hb","n":1}'))
        self.assertIn("[PI] link up", sim.serial())
        self.assertIn('[PI] {"t":"hb","n":1}', sim.serial())
        # The same frame again, as a Pi whose STATUS was lost sends it: acknowledged, not delivered twice.
        sim.clear()
        pi.transfer(encode(0x01, pi.session, pi.seq, b'{"t":"hb","n":1}'))
        status = pi.poll()
        self.assertEqual((status.session, status.ack), (pi.session, pi.seq))
        self.assertEqual(sim.serial(), [])
        self.assertEqual((pi.last["delivered"], pi.last["duplicates"]), (1, 1))
        self.assertEqual(pi.last["last_hb"], '{"t":"hb","n":1}')

    def test_a_damaged_frame_gets_status_and_counts(self):
        pi = self.pi
        frame = bytearray(encode(0x01, pi.session, pi.next_seq(), b'{"t":"np","title":"x"}'))
        frame[20] ^= 0x04
        pi.transfer(bytes(frame))
        status = pi.poll()
        self.assertEqual(status.kind, 0x81)
        self.assertEqual(status.ack, 0)
        self.assertEqual((pi.last["bad"], pi.last["bad_crc"], pi.last["delivered"]), (1, 1, 0))

    def test_status_pi_on_the_console(self):
        sim, pi = self.sim, self.pi
        self.assertTrue(pi.send('{"t":"np","title":"a"}'))
        status = sim.console("STATUS|pi")
        self.assertIn("pi messages    1", status)
        self.assertIn('pi last np     {"t":"np","title":"a"}', status)
        self.assertTrue(any(line.startswith("pi link        up") for line in status), status)

    def test_a_restart_starts_the_link_again(self):
        sim, pi = self.sim, self.pi
        self.assertTrue(pi.send('{"t":"hb","n":1}'))
        sim.ok("console", line="REBOOT")
        sim.run_until(is_boot(START), 5)
        self.assertTrue(sim.state()["pi"]["ready"])
        self.assertEqual(sim.state()["pi"]["delivered"], 0)
        self.assertTrue(pi.send('{"t":"hb","n":2}'))

    def needs(self, version, level="delta"):
        # By what the simulator was built with, not the number: a Pi branch rebuilt on main can take a
        # number above 1.20.2 without pi_os.c (#321 as 1.22.1 fails these).
        if PI_LEVEL != level or "file" not in self.sim.state()["pi"]:
            self.skipTest(f"the Pi link of firmware {'.'.join(map(str, version))} with {level}")

    def test_no_file_is_offered_on_a_new_card(self):
        self.needs((1, 20, 2))
        info = self.pi.file_info()
        self.assertEqual(info["state"], FILE_NONE)
        with self.assertRaises(BoardRefused) as refused:
            self.pi.file_read(0, 64)
        self.assertEqual(refused.exception.code, 4)

    def test_os_status_is_kept_and_a_result_for_no_file_is_not(self):
        self.needs((1, 20, 2))
        sim, pi = self.sim, self.pi
        self.assertTrue(pi.os_status("a", "a", False, 0, "2026.11.1")["taken"])
        self.assertEqual(sim.state()["pi"]["os"], {"slot": "a", "trial": False, "last": 0,
                                                   "version": "2026.11.1"})
        self.assertFalse(pi.result(2, 0, "2026.11.2", "confirmed")["taken"])
        # Not a version: kept as not known.
        self.assertTrue(pi.os_status("b", "a", True, 1, "bad version!")["taken"])
        self.assertEqual(sim.state()["pi"]["os"]["version"], "")


def disk_image(blocks, block_size=4096, tail=1024, seed=1):
    """A Pi's disk image of that many whole blocks and a tail, its bytes made from seed."""
    size = blocks * block_size + tail
    data = bytearray()
    while len(data) < size:
        data += hashlib.sha256(b"%d:%d" % (seed, len(data))).digest()
    return bytes(data[:size])


@unittest.skipIf(PI_LEVEL != "delta", "the simulator has no Pi update link: make sim SIM_SRC=<a firmware with "
                 "src/pi/pi_dlink.c>")
class TestPiUpdates(Scenario):
    """The Pi's update requests on the board's link (the real pi_dlink.c, from the real pi_card.c's card).

    INFO, MANIFEST, CHANGED and READ serve the image of a card written from a computer (the firmware's
    own tools/pi_image.py card); from 1.20.2, FILE_INFO, FILE_READ, RESULT and OS_STATUS a Pi OS update's
    file that the real pi_os.c brought onto the card and that is offered as its job offers it. They are
    asked by this stand-in (stand_in_pi.py), and, where the firmware has them, by its own stand-ins for
    the Pi (tools/pi_delta_sim.py's take_update(), tools/pi_os_sim.py's fetch()), all through the real
    pi_link.c, with damaged transfers and messages on the same link.
    """

    VERSION = "2026.11.24-1"

    def setUp(self):
        super().setUp()
        self.sim.online()
        self.pi = StandInPi(self.sim)
        work = tempfile.TemporaryDirectory(prefix="board-sim-pi-")
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)

    def tool(self, name):
        module = firmware_tool(name)
        if module is None:
            self.skipTest(f"this firmware has no tools/{name}.py")
        return module

    def needs(self, version):
        # By what the simulator was built with (the state's file area), not the number: see TestPiLink.
        if "file" not in self.sim.state()["pi"]:
            self.skipTest(f"the Pi link of firmware {'.'.join(map(str, version))}")

    def refused(self, ask):
        with self.assertRaises(BoardRefused) as refused:
            ask()
        return refused.exception.code

    def card(self, image, block_size=4096):
        """A card written from a computer with image on it (tools/pi_image.py card) in the slot, read at a reset.

        The package is not signed: a card is not checked against the key (the download is), and this
        needs no key. Returns the table of block hashes.
        """
        pi_image = self.tool("pi_image")
        raw = self.work / "image.img"
        raw.write_bytes(image)
        manifest, table = pi_image.build_manifest(raw, self.VERSION, block_size)
        package = self.work / "image.cpd"
        package.write_bytes(manifest.encode() + table + bytes(manifest.image_offset - pi_image.HEADER_SIZE - len(table))
                            + image)
        card = self.work / "card.img"
        pi_image.write_card(package, card)
        self.assertGreater(self.sim.ok("pi", op="load_card", path=str(card))["sectors"], 0)
        self.sim.ok("reset")
        self.sim.run(1)
        return table

    def read_image(self, info):
        image = bytearray()
        for block in range(info["block_count"]):
            length = min(info["block_size"], info["image_size"] - block * info["block_size"])
            for offset in range(0, length, READ_MAX):
                generation, got_block, got_offset, data = self.pi.read(block, offset, min(READ_MAX, length - offset))
                self.assertEqual((generation, got_block, got_offset), (info["generation"], block, offset))
                image += data
        return bytes(image)

    def test_a_new_card_holds_no_image_and_every_read_is_refused(self):
        info = self.pi.info()
        self.assertEqual((info["protocol"], info["state"], info["flags"]), (1, CARD_EMPTY, 0))
        self.assertEqual(self.refused(lambda: self.pi.manifest(0, 1)), NO_IMAGE)
        self.assertEqual(self.refused(lambda: self.pi.changed(0, 1)), NO_IMAGE)
        self.assertEqual(self.refused(lambda: self.pi.read(0, 0, 16)), NO_IMAGE)
        self.assertEqual(self.sim.state()["pi"]["refused"], 3)

    def test_a_card_written_from_a_computer_is_served_to_the_pi(self):
        sim, pi = self.sim, self.pi
        image = disk_image(4)
        table = self.card(image)
        info = pi.info()
        self.assertEqual((info["state"], info["flags"], info["generation"]), (CARD_READY, INFO_LIST, 1))
        self.assertEqual((info["block_size"], info["block_count"], info["image_size"]), (4096, 5, len(image)))
        self.assertEqual(info["image_sha256"], hashlib.sha256(image).digest())
        self.assertEqual(info["table_sha256"], hashlib.sha256(table).digest())
        self.assertEqual((info["version"], info["changed"]), (self.VERSION, 5))
        self.assertEqual(pi.manifest(0, 5), (1, 0, [table[32 * i:32 * i + 32] for i in range(5)]))
        self.assertEqual(pi.manifest(3, 2)[1:], (3, [table[96:128], table[128:160]]))
        # Every block is new on a card written from a computer.
        self.assertEqual(pi.changed(0, CHANGED_MAX), (1, 5, 0, [0, 1, 2, 3, 4]))
        self.assertEqual(self.read_image(info), image)
        # Past the end, and requests out of their range.
        self.assertEqual(self.refused(lambda: pi.read(5, 0, 16)), OUT_OF_RANGE)
        self.assertEqual(self.refused(lambda: pi.manifest(5, 1)), OUT_OF_RANGE)
        self.assertEqual(self.refused(lambda: pi.manifest(0, 0)), BAD_REQUEST)
        self.assertEqual(self.refused(lambda: pi.manifest(0, MANIFEST_MAX + 1)), BAD_REQUEST)
        self.assertEqual(self.refused(lambda: pi.read(0, 0, READ_MAX + 1)), BAD_REQUEST)
        # The card is the card's: a restart and a power cut keep it.
        sim.ok("console", line="REBOOT")
        sim.run_until(is_boot(START), 5)
        sim.ok("power_off")
        sim.ok("power_on")
        sim.run(1)
        self.assertEqual(pi.info()["image_sha256"], hashlib.sha256(image).digest())
        self.assertEqual(pi.read(4, 512, 480)[3], image[4 * 4096 + 512:4 * 4096 + 992])

    def test_with_the_card_taken_out_nothing_is_read_from_it(self):
        # pi_card.c finds the slot empty at the read. (A board also forgets the card at its next tick,
        # and INFO says NO_CARD then: pi_delta_ota.c's card watch, which is not simulated yet.)
        self.card(disk_image(2))
        self.sim.ok("pi", op="card", present=False)
        self.assertEqual(self.refused(lambda: self.pi.read(1, 0, 16)), CARD)
        self.assertEqual(self.refused(lambda: self.pi.manifest(1, 1)), CARD)

    def test_the_firmwares_own_pi_takes_only_the_blocks_that_differ(self):
        pi_delta_sim = self.tool("pi_delta_sim")
        image = disk_image(6)
        self.card(image)
        # The Pi's image: blocks 1 and 3 differ.
        old = bytearray(image)
        old[4096 + 7] ^= 0x01
        old[3 * 4096] ^= 0x80
        transport = SimTransport(self.sim, flip_every=11)
        messages = pi_delta_sim.MessageSender(transport)
        client = pi_delta_sim.PiClient(transport, messages=messages, messages_every=2)
        new, stats = pi_delta_sim.take_update(client, bytes(old), "2026.11.1")
        self.assertEqual(new, image)
        self.assertEqual((stats["how"], stats["blocks"], stats["of"], stats["version"]),
                         ("compared", 2, 7, self.VERSION))
        # Damaged transfers both ways, asked again; the messages beside them delivered once each.
        self.assertGreater(stats["retries"], 0)
        state = self.sim.state()["pi"]
        self.assertGreater(state["bad"], 0)
        self.assertGreater(messages.sent, 0)
        self.assertEqual(state["delivered"], messages.sent)
        # A Pi with nothing: every block.
        new, stats = pi_delta_sim.take_update(pi_delta_sim.PiClient(SimTransport(self.sim)), b"", "")
        self.assertEqual((new, stats["blocks"]), (image, 7))

    def os_update(self, version="1.1.0", start="1.0.0", sha256=None, **offer):
        """A Pi OS update's file as `cranium_ota.py make` builds it (a tar of a manifest, its signature and a
        delta), brought onto the card by the real pi_os.c and offered."""
        manifest = json.dumps({"version": version, "from": {"version": start} if start else None}).encode()
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as tar:
            for name, data in (("manifest.json", manifest), ("manifest.sig", bytes(64)),
                               ("rootfs.delta", disk_image(1, tail=1536, seed=7))):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))
        data = raw.getvalue()
        path = self.work / "update.tar"
        path.write_bytes(data)
        fields = {"from": start} if start else {}
        reply = self.sim.ok("pi", op="os_file", path=str(path), version=version,
                            sha256=sha256 or hashlib.sha256(data).hexdigest(), **fields, **offer)
        return data, reply

    def test_a_pi_os_update_is_offered_and_the_firmwares_own_pi_takes_it(self):
        self.needs((1, 20, 2))
        pi_os_sim = self.tool("pi_os_sim")
        data, reply = self.os_update()
        self.assertEqual(reply["result"], "ok")
        file = self.sim.state()["pi"]["file"]
        self.assertEqual((file["state"], file["offered"], file["size"], file["watch"]),
                         ("ready", True, len(data), "offered"))
        info = self.pi.file_info()
        self.assertEqual((info["state"], info["generation"], info["size"], info["sha256"]),
                         (FILE_OFFERED, reply["generation"], len(data), hashlib.sha256(data).digest()))
        self.assertEqual((info["version"], info["from"]), ("1.1.0", "1.0.0"))
        # FILE_READ's own bounds: more than a frame carries, and past the file's end.
        self.assertEqual(self.refused(lambda: self.pi.file_read(0, READ_MAX + 1)), BAD_REQUEST)
        self.assertEqual(self.refused(lambda: self.pi.file_read(len(data) - 10, 16)), OUT_OF_RANGE)

        transport = SimTransport(self.sim, flip_every=13)
        messages = pi_os_sim.MessageSender(transport)
        client = pi_os_sim.OsClient(transport, session=0x0505, messages=messages, messages_every=3)
        pi = pi_os_sim.Pi(self.work / "pi", "1.0.0", "a")
        self.assertEqual(pi_os_sim.fetch(client, pi), "confirmed")
        self.assertEqual((pi.state["version"], pi.state["slot"]), ("1.1.0", "b"))
        state = self.sim.state()["pi"]
        self.assertEqual((state["file"]["result"], state["file"]["read"]), ("confirmed", len(data)))
        # What the job does next: it ends, SUCCEEDED.
        self.assertEqual(state["file"]["watch"], "succeeded")
        self.assertEqual((state["os"]["slot"], state["os"]["version"], state["os"]["last"]), ("b", "1.1.0", 2))
        self.assertEqual(state["delivered"], messages.sent)
        # The next run has it as handled.
        self.assertEqual(pi_os_sim.fetch(client, pi), "handled already")

    def test_the_firmwares_own_pi_refuses_a_delta_from_another_version(self):
        self.needs((1, 20, 2))
        pi_os_sim = self.tool("pi_os_sim")
        self.os_update(version="1.1.0", start="1.0.0")
        client = pi_os_sim.OsClient(SimTransport(self.sim), session=0x0505)
        self.assertEqual(pi_os_sim.fetch(client, pi_os_sim.Pi(self.work / "pi", "0.9.0", "a")), "refused")
        file = self.sim.state()["pi"]["file"]
        self.assertEqual((file["result"], file["read"], file["watch"]), ("refused", 0, "failed"))
        self.assertTrue(file["reason"].startswith("a delta from 1.0.0"), file["reason"])

    def test_after_a_restart_with_no_job_the_file_is_held_and_not_read(self):
        # Until pi_delta_ota.c takes the job again and offers it again, which a board does and this does not.
        self.needs((1, 20, 2))
        _, reply = self.os_update()
        self.sim.ok("reset")
        self.sim.run(1)
        file = self.sim.state()["pi"]["file"]
        self.assertEqual((file["state"], file["offered"]), ("ready", False))
        self.assertNotIn("watch", file)
        info = self.pi.file_info()
        self.assertEqual((info["state"], info["generation"]), (FILE_HELD, reply["generation"]))
        self.assertEqual(self.refused(lambda: self.pi.file_read(0, 64)), NO_IMAGE)

    def test_a_file_that_is_not_the_jobs_is_never_offered(self):
        # Read back with another SHA-256 than the job's: nothing of it counts, and the Pi is told
        # it is still to come (DOWNLOADING), as pi_os.c leaves it for the job's next try.
        self.needs((1, 20, 2))
        _, reply = self.os_update(sha256="00" * 32)
        self.assertEqual(reply["result"], "digest_mismatch")
        file = self.sim.state()["pi"]["file"]
        self.assertEqual((file["state"], file["done"], file["offered"]), ("downloading", 0, False))
        self.assertEqual(self.pi.file_info()["state"], FILE_DOWNLOADING)
        self.assertEqual(self.refused(lambda: self.pi.file_read(0, 64)), UPDATING)

    def test_a_file_held_without_an_offer_is_not_read(self):
        self.needs((1, 20, 2))
        self.os_update(offer=False)
        self.assertEqual(self.pi.file_info()["state"], FILE_HELD)
        self.assertEqual(self.refused(lambda: self.pi.file_read(0, 64)), NO_IMAGE)


OWN = "1.22.0+0"


class TestOwnDiagnostics(Scenario):
    """Our own diagnostics (#365): the boot diary, our own crash record and the hourly heartbeat.

    The record is seeded by the firmware's own fatal error hook (src/own/own_crash.c), with a usage
    fault as the CPU would raise it, while the board is off the network: an unsent record.
    """

    def setUp(self):
        super().setUp()
        reply = self.sim.send("own", op="record")
        if not reply["ok"]:
            # Never a silent skip on a firmware that has them (the Makefile's SIM_OWN looks for own_crash.c).
            self.assertFalse(os.path.isdir(os.path.join(FIRMWARE_SRC, "own")),
                             "the firmware has src/own/, but the simulator was built without it")
            self.skipTest("this simulator is not built with our own diagnostics (src/own/)")

    def offline(self):
        """A board on OWN with the access point out of range."""
        self.sim.ok("power_on", version=OWN)
        self.sim.ok("wifi", up=False)
        self.sim.run(3)

    def crash(self, pc):
        sim = self.sim
        boots = len([e for e in sim.events if e["ev"] == "boot"])
        sim.ok("own", op="crash", pc=pc)
        # The hook restarts the board: the next boot says "software".
        boot = [e for e in sim.events if e["ev"] == "boot"][boots:]
        self.assertTrue(boot and boot[0]["reason"] == "software", sim.events[-6:])
        sim.run(3)

    def connect(self):
        sim = self.sim
        sim.clear()
        sim.ok("wifi", up=True)
        sim.run_until(lambda e: e["ev"] == "log" and e["text"] == "Connected to AWS IoT", 10)
        sim.run(1)
        return [e for e in sim.events if e["ev"] == "shadow_report"]

    def record(self):
        return self.sim.ok("own", op="record")

    def test_an_unsent_crash_goes_with_the_diary_on_connection_and_is_marked_sent(self):
        sim = self.sim
        self.offline()
        self.crash(0x10080)
        record = self.record()
        self.assertTrue(record["valid"])
        self.assertFalse(record["sent"])
        self.assertEqual(record["pc"], 0x10080)
        self.assertEqual(record["stray_reads"], 0)
        sim.run(30)
        self.assertFalse(self.record()["sent"], "nothing acknowledged it while offline")

        reports = self.connect()
        # The diary first, then the crash, which waits for AWS IoT's acknowledgement.
        self.assertEqual([list(r["reported"]) for r in reports], [["diary"], ["crash"]])
        diary = reports[0]["reported"]["diary"]
        self.assertEqual(diary["boots"], 2)
        # Boot 1 never reached the network (stage 2, the update manager ready) and ended in a software
        # reset, the hook's; boot 2 is on the cloud now.
        self.assertEqual(diary["log"], [f"{OWN}/0/2", f"{OWN}/2/4"])
        crash = reports[1]["reported"]["crash"]
        self.assertTrue(reports[1]["waits_for_ack"] and reports[1]["acked"])
        self.assertEqual(crash["f"], 1)
        self.assertEqual(crash["boot"], 1)
        self.assertEqual(crash["v"], (1 << 24) | (22 << 16))
        self.assertEqual(crash["why"], 4)  # a usage fault
        # From firmware 1.22.0 "lost" goes every time, 0 too, as AWS IoT merges a shadow update key by key
        # (review of #401); before, only when it is not 0.
        self.assertEqual(crash.get("lost", 0), 0)
        pc, lr, sp, psr, cfsr, far, f0, f1, f2, f3 = crash["r"]
        self.assertEqual((pc, lr, cfsr, far), (0x10080, 0x10101, 0x10000, 0))
        self.assertEqual(psr, 0x21000000)
        self.assertEqual(sp, 0x2006ff7c - 0x400 + 0x20)
        self.assertEqual((f0, f1, f2, f3), (0x10201, 0, 0, 0))
        self.assertTrue(self.record()["sent"])
        self.assertEqual(sim.cloud("shadow")["shadow"]["reported"]["crash"], crash)

        # The next connection sends it again, without waiting: the cloud makes no new event of it.
        sim.ok("wifi", up=False)
        sim.run(2)
        again = self.connect()
        self.assertEqual([list(r["reported"]) for r in again], [["diary"], ["crash"]])
        self.assertFalse(again[1]["waits_for_ack"])
        self.assertEqual(again[1]["reported"]["crash"], crash)

    def test_two_crashes_before_a_connection_send_the_first_with_lost_1(self):
        self.offline()
        self.crash(0x10080)
        self.crash(0x10090)
        record = self.record()
        self.assertEqual((record["pc"], record["lost"], record["sent"]), (0x10080, 1, False))
        reports = self.connect()
        crash = reports[-1]["reported"]["crash"]
        self.assertEqual((crash["boot"], crash["r"][0], crash["lost"]), (1, 0x10080, 1))
        self.assertEqual(reports[0]["reported"]["diary"]["boots"], 3)
        # Sent: the next crash takes its place.
        self.assertTrue(self.record()["sent"])
        self.sim.ok("wifi", up=False)
        self.sim.run(2)
        self.crash(0x100a0)
        record = self.record()
        self.assertEqual((record["pc"], record["lost"], record["sent"]), (0x100a0, 0, False))

    def test_a_record_that_landed_without_its_ack_goes_again_with_its_lost_count(self):
        # The review's case on #365: the shadow has the record, the PUBACK never reaches the board.
        sim = self.sim
        self.offline()
        self.crash(0x10080)
        sim.ok("own", op="ack_lost", lost=True)
        first = self.connect()[-1]
        self.assertTrue(first["waits_for_ack"])
        self.assertFalse(first["acked"])
        self.assertFalse(self.record()["sent"])
        landed = sim.cloud("shadow")["shadow"]["reported"]["crash"]
        self.assertEqual(landed.get("lost", 0), 0)

        sim.ok("wifi", up=False)
        sim.run(2)
        self.crash(0x10090)
        self.assertEqual((self.record()["pc"], self.record()["lost"]), (0x10080, 1))
        sim.ok("own", op="ack_lost", lost=False)
        second = self.connect()[-1]
        self.assertTrue(second["waits_for_ack"] and second["acked"])
        crash = second["reported"]["crash"]
        self.assertEqual((crash["boot"], crash["r"][0], crash["lost"]), (1, 0x10080, 1))
        self.assertTrue(self.record()["sent"])
        # For the cloud's side (cloud/api/src/lib/events.mjs, changesBetween()): both shadows.
        out = os.environ.get("OWN_SHADOWS_OUT")
        if out:
            with open(out, "w", encoding="utf-8") as handle:
                json.dump({"before": {"crash": landed}, "after": {"crash": crash}}, handle)

    def test_a_power_off_loses_an_unsent_record(self):
        self.offline()
        self.crash(0x10080)
        self.sim.ok("power_off")
        self.sim.ok("power_on", version=OWN)
        self.assertFalse(self.record()["valid"])
        reports = self.connect()
        self.assertEqual([list(r["reported"]) for r in reports], [["diary"]])

    def test_the_hourly_heartbeat_line_goes_to_the_board_log(self):
        sim = self.sim
        sim.ok("power_on", version=OWN)
        sim.run_until(lambda e: e["ev"] == "log" and e["text"] == "Connected to AWS IoT", 10)
        sim.clear()
        sim.run(3590)
        self.assertFalse([e for e in sim.events if e["ev"] == "board_log" and e.get("tag") == "metrics"])
        line = sim.run_until(lambda e: e["ev"] == "board_log" and e.get("tag") == "metrics", 20)
        self.assertTrue(line["cloud_connected"])
        self.assertEqual(line["t"], 3600000)
        fmt, _, values = line["text"].partition(" ")
        self.assertEqual(fmt, "1")
        values = values.split(",")
        self.assertEqual(len(values), 17)
        (interval, cloud_ms, wifi_ms, wifi_drops, reconnects, sync_ok, sync_failed, rssi, cpu, stack,
         mv, usb, ota, ota_failed, refused, stuck, retries) = values
        self.assertEqual(int(interval), 3600000)
        # Wi-Fi from 1 s after the start, AWS IoT from 2 s.
        self.assertEqual(int(wifi_ms), 3599000)
        self.assertEqual(int(cloud_ms), 3598000)
        self.assertEqual((wifi_drops, reconnects, sync_failed), ("0", "0", "0"))
        self.assertGreaterEqual(int(sync_ok), 1)
        self.assertEqual(rssi, "-51")
        # CPU and the work queue's stack are not taken by the simulator's build (no run-time stats).
        self.assertEqual((cpu, stack), ("", ""))
        self.assertEqual((mv, usb), ("5012", "1"))
        self.assertEqual((ota, ota_failed, refused, stuck), ("0", "0", "0", "0"))
        self.assertEqual(retries, "")
        # The next hour starts from zero, and a Wi-Fi drop in it is counted.
        sim.ok("wifi", up=False)
        sim.run(60)
        sim.ok("wifi", up=True)
        nxt = sim.run_until(lambda e: e["ev"] == "board_log" and e.get("tag") == "metrics", 3610)
        self.assertEqual(nxt["t"], 7200000)
        values = nxt["text"].partition(" ")[2].split(",")
        self.assertEqual(int(values[0]), 3600000)
        self.assertEqual(values[3], "1")
        self.assertLess(int(values[2]), 3600000 - 60000 + 1)


class TestProtocol(Scenario):
    def error(self, line):
        self.sim.process.stdin.write(line + "\n")
        self.sim.process.stdin.flush()
        while True:
            message = json.loads(self.sim.process.stdout.readline())
            if "re" in message:
                self.assertFalse(message["ok"], message)
                return message["error"]["class"]

    def test_error_classes(self):
        self.assertEqual(self.error("not json"), "protocol")
        self.assertEqual(self.error('{"cmd":"fly"}'), "protocol")
        self.assertEqual(self.error('{"cmd":"button","n":7}'), "argument")
        self.assertEqual(self.error('{"cmd":"console","line":"STATUS"}'), "state")
        self.assertEqual(self.error('{"cmd":"bluetooth","op":"state"}'), "state")
        if PI_LEVEL is None:
            self.assertEqual(self.error('{"cmd":"pi"}'), "unsupported")
        self.assertEqual(self.error('{"cmd":"cloud","op":"deploy","version":"9.9.9+0"}'), "cloud")
        self.assertEqual(self.error('{"cmd":"run","seconds":-1}'), "argument")


class TestStandInPi(unittest.TestCase):
    """The stand-in packs and reads frames as the Pi does, when the firmware under test has pi/cranium_link.py."""

    def test_the_stand_in_packs_frames_as_the_pi_does(self):
        import importlib.util

        from stand_in_pi import DATA, FILE_READ, POLL, STATUS, decode

        root = os.path.join(os.path.dirname(os.path.abspath(VERSION_FILE)), "..", "..")
        path = os.path.join(root, "pi", "cranium_link.py")
        if not os.path.exists(path):
            self.skipTest("this firmware has no pi/cranium_link.py")
        spec = importlib.util.spec_from_file_location("cranium_link", path)
        pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pi)
        # The same numbers for the frames both have, not only the same packing.
        self.assertEqual((DATA, POLL, STATUS), (pi.DATA, pi.POLL, pi.STATUS))
        for kind, payload in ((DATA, b'{"t":"hb"}'), (POLL, b""), (STATUS, b"\x01"), (FILE_READ, bytes(range(40)))):
            raw = encode(kind, 7, 9, payload, ack=3)
            self.assertEqual(raw, pi.encode(pi.Frame(kind, 7, 9, 3, payload)))
            # Both read it back the same, and both refuse it with one bit changed.
            frame, why = pi.decode(raw)
            self.assertIsNone(why)
            ours = decode(raw)
            self.assertEqual((ours.kind, ours.session, ours.seq, ours.ack, ours.payload),
                             (frame.type, frame.session, frame.seq, frame.ack, frame.payload))
            damaged = raw[:12] + bytes([raw[12] ^ 1]) + raw[13:]
            self.assertIsNone(decode(damaged))
            self.assertEqual(pi.decode(damaged), (None, "crc"))


    def test_the_stand_ins_update_requests_are_the_boards_and_the_firmwares_own_pis(self):
        import stand_in_pi as ours

        header = os.path.join(FIRMWARE_SRC, "pi", "pi_dlink.h")
        if not os.path.exists(header):
            self.skipTest("this firmware has no src/pi/pi_dlink.h")
        with open(header, encoding="utf-8") as handle:
            text = handle.read()
        board = {name: int(value, 0) for name, value in
                 re.findall(r"^\s*(?:#define\s+)?PI_DLINK_(\w+)\s*=?\s*(0x[0-9a-fA-F]+|\d+)u?\b", text, re.M)}
        # The board's header has each number the stand-in uses (PI_DLINK_<name>), and the same.
        names = ["INFO", "MANIFEST", "CHANGED", "READ", "ANSWER", "ERROR", "BAD_REQUEST", "NO_IMAGE", "UPDATING",
                 "OUT_OF_RANGE", "CARD", "MANIFEST_MAX", "CHANGED_MAX", "READ_MAX", "INFO_LIST", "INFO_PREPARING",
                 "INFO_NO_CARD"]
        if "FILE_INFO" in board:
            names += ["FILE_INFO", "FILE_READ", "RESULT", "OS_STATUS", "FILE_NONE", "FILE_DOWNLOADING",
                      "FILE_OFFERED", "FILE_HELD", "RESULT_HEAD"]
        for name in names:
            self.assertIn(name, board, f"PI_DLINK_{name} is not in {header}")
            self.assertEqual(getattr(ours, name), board[name], f"{name}: the stand-in's is not the board's")

        delta = firmware_tool("pi_delta_sim")
        if delta is None:
            self.skipTest("this firmware has no tools/pi_delta_sim.py")
        for name in ("INFO", "MANIFEST", "CHANGED", "READ", "ANSWER", "ERROR", "MANIFEST_MAX", "CHANGED_MAX",
                     "READ_MAX", "INFO_LIST", "INFO_PREPARING", "INFO_NO_CARD"):
            self.assertEqual(getattr(ours, name), getattr(delta, name), name)
        self.assertEqual((ours.CARD_EMPTY, ours.CARD_READY, ours.CARD_UPDATING),
                         (delta.STATE_EMPTY, delta.STATE_READY, delta.STATE_UPDATING))
        for kind in (ours.INFO, ours.MANIFEST, ours.READ):
            raw = encode(kind, 0x5A5A, 3, bytes(range(10)))
            self.assertEqual(raw, delta.encode(kind, 0x5A5A, 3, bytes(range(10))))
        os_sim = firmware_tool("pi_os_sim")
        if os_sim is not None:
            for name in ("FILE_INFO", "FILE_READ", "RESULT", "OS_STATUS"):
                self.assertEqual(getattr(ours, name), getattr(os_sim, name), name)
            self.assertEqual((ours.FILE_NONE, ours.FILE_DOWNLOADING, ours.FILE_OFFERED, ours.FILE_HELD),
                             (os_sim.NONE, os_sim.DOWNLOADING, os_sim.OFFERED, os_sim.HELD))


class TestKconfig(unittest.TestCase):
    """The Kconfig values the simulator sets by hand are the firmware's own, so a run is on today's values."""

    # Set in sim_board.c (#define) or the Makefile (-D), since main.c and its build are not compiled in.
    BY_HAND = (
        "APP_OTA_DOWNLOAD_ATTEMPTS",
        "APP_OTA_SELF_TEST_TIMEOUT_SECONDS",
        "APP_WATCHDOG_TIMEOUT_SECONDS",
        "APP_BT_OTA_WINDOW_SECONDS",
        "APP_BT_OTA_TRIAL_MIN_SECONDS",
        "APP_BT_PASSKEY_FAILURE_BUDGET",
    )

    @staticmethod
    def kconfig(path):
        """A Kconfig file with the files it sources beside it (rsource, as Kconfig.bt_only is on some branches)."""
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        for name in re.findall(r'^\s*o?rsource\s+"([^"$]+)"', text, re.M):
            sourced = os.path.join(os.path.dirname(path), name)
            if os.path.exists(sourced):
                text += "\n" + TestKconfig.kconfig(sourced)
        return text

    def test_the_simulators_kconfig_values_are_the_firmwares(self):
        import glob

        app = os.path.dirname(os.path.abspath(VERSION_FILE))
        kconfig = self.kconfig(os.path.join(app, "Kconfig"))
        with open(os.path.join(HERE, "sim_board.c"), encoding="utf-8") as handle:
            ours = dict(re.findall(r"^#define CONFIG_(\w+)\s+(\d+)\s*$", handle.read(), re.M))
        with open(os.path.join(HERE, "..", "Makefile"), encoding="utf-8") as handle:
            ours.update(re.findall(r"-DCONFIG_(\w+)=(\d+)\b", handle.read()))
        confs = {}
        for path in glob.glob(os.path.join(app, "*.conf")) + glob.glob(os.path.join(app, "boards", "*.conf")):
            with open(path, encoding="utf-8") as handle:
                for name, value in re.findall(r"^CONFIG_(\w+)=(\S+)", handle.read(), re.M):
                    confs.setdefault(name, []).append((os.path.relpath(path, app), value))
        names = list(self.BY_HAND)
        if os.path.exists(os.path.join(FIRMWARE_SRC, "own", "own_crash.c")):
            # The Makefile's SIM_OWN sets the heartbeat's interval too, on a firmware with our own diagnostics.
            names.append("APP_OWN_HEARTBEAT_SECONDS")
        for name in names:
            block = re.search(rf"^config {name}\n(.*?)(?=^\S|\Z)", kconfig, re.M | re.S)
            self.assertIsNotNone(block, f"{name} is not in {app}/Kconfig")
            default = re.search(r"^\s+default (\d+)\s*$", block.group(1), re.M)
            self.assertIsNotNone(default, f"{name}: no plain default in Kconfig for the simulator to follow")
            self.assertIn(name, ours, f"{name}: the simulator does not set it")
            self.assertEqual(ours[name], default.group(1),
                             f"{name}: the simulator sets {ours[name]}, Kconfig's default is {default.group(1)}")
            self.assertFalse(name in confs, f"{name}: a .conf sets it ({confs.get(name)}), the simulator does not")


if __name__ == "__main__":
    if not os.access(BOARD_SIM, os.X_OK):
        sys.exit(f"{BOARD_SIM} is not built: make -C firmware/tests/host build/board_sim")
    unittest.main(verbosity=2)
