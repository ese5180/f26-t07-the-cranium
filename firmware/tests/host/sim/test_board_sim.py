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

import json
import os
import re
import subprocess
import sys
import unittest

from stand_in_pi import FILE_NONE, BoardRefused, StandInPi, encode

HERE = os.path.dirname(os.path.abspath(__file__))
BOARD_SIM = os.environ.get("BOARD_SIM", os.path.join(HERE, "..", "build", "board_sim"))
VERSION_FILE = os.environ.get("BOARD_SIM_VERSION", os.path.join(HERE, "..", "..", "..", "app", "VERSION"))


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


@unittest.skipIf(PI_LEVEL is None, "the simulator has no Pi link: make sim-pi SIM_SRC=<a firmware with src/pi>")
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
        if PI_LEVEL != level or built_version() < version:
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

    def test_the_simulators_kconfig_values_are_the_firmwares(self):
        import glob

        app = os.path.dirname(os.path.abspath(VERSION_FILE))
        with open(os.path.join(app, "Kconfig"), encoding="utf-8") as handle:
            kconfig = handle.read()
        with open(os.path.join(HERE, "sim_board.c"), encoding="utf-8") as handle:
            ours = dict(re.findall(r"^#define CONFIG_(\w+)\s+(\d+)\s*$", handle.read(), re.M))
        with open(os.path.join(HERE, "..", "Makefile"), encoding="utf-8") as handle:
            ours.update(re.findall(r"-DCONFIG_(\w+)=(\d+)\b", handle.read()))
        confs = {}
        for path in glob.glob(os.path.join(app, "*.conf")) + glob.glob(os.path.join(app, "boards", "*.conf")):
            with open(path, encoding="utf-8") as handle:
                for name, value in re.findall(r"^CONFIG_(\w+)=(\S+)", handle.read(), re.M):
                    confs.setdefault(name, []).append((os.path.relpath(path, app), value))
        for name in self.BY_HAND:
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
