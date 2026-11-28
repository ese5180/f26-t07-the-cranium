#!/usr/bin/env python3
"""Scenarios for the board simulator (docs/board-simulator.md), each on a new simulator process.

    make -C firmware/tests/host sim

or, with the simulator built, BOARD_SIM=firmware/tests/host/build/board_sim python3 this file.

The scenario of #328 (a revoke during a golden promotion) is an expected failure while the simulated
cloud follows console 2.31.2, whose revoke leaves gold-* jobs queued. When console 2.31.3 (#329) is
merged, sim_cloud.c's default follows it and the decorator goes.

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

    @unittest.expectedFailure
    def test_a_revoke_during_a_promotion_stops_it_328(self):
        # Console 2.31.2: revoke cancels only cranium-* jobs, so the board takes the gold-* job and
        # seals the revoked release (#328). Fixed in console 2.31.3 (#329).
        job = self.revoke_while_offline()
        self.assertIsNone(self.sim.state()["flash"]["golden"]["version"])
        self.assertEqual(self.sim.job(job)["status"], "CANCELED")

    def test_with_console_2_31_3_rule_a_revoke_stops_the_promotion(self):
        self.sim.cloud("rules", revoke_cancels_golden=True)
        job = self.revoke_while_offline()
        self.assertIsNone(self.sim.state()["flash"]["golden"]["version"])
        self.assertEqual(self.sim.job(job)["status"], "CANCELED")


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
        self.assertEqual(sections, ["device", "wifi", "cloud", "certs", "bluetooth", "update"])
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
        self.assertEqual(self.error('{"cmd":"pi"}'), "unsupported")
        self.assertEqual(self.error('{"cmd":"cloud","op":"deploy","version":"9.9.9+0"}'), "cloud")
        self.assertEqual(self.error('{"cmd":"run","seconds":-1}'), "argument")


if __name__ == "__main__":
    if not os.access(BOARD_SIM, os.X_OK):
        sys.exit(f"{BOARD_SIM} is not built: make -C firmware/tests/host build/board_sim")
    unittest.main(verbosity=2)
