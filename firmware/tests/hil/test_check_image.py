#!/usr/bin/env python3
"""Tests of tools/check_image.py: what it decides from an image, its board type TLV, its record, the
local-ci commit status (and, before it, CI's runs) and the console's releases. The calls to git, gh, node
and the console are thin and are not run here. Where the SDK's imgtool can run, an image it signs is read
too."""

import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "tools"))

import check_image  # noqa: E402

PASS, WARN, FAIL, SKIP = check_image.PASS, check_image.WARN, check_image.FAIL, check_image.SKIP


def image(version=(1, 9, 0, 0), size=1024):
    header = bytearray(32)
    struct.pack_into("<I", header, 0, 0x96F3B83D)
    header[20], header[21] = version[0], version[1]
    struct.pack_into("<HI", header, 22, version[2], version[3])
    return bytes(header) + bytes(size - 32)


THIS_BOARD = ((0xA1, b"nrf7002dk"), (0xA2, b"1"))


def signed(version=(1, 13, 0, 0), protected=THIS_BOARD, body=b"\x5a" * 200, digest=None, unprotected=(),
           header_size=0x200):
    """An image laid out as imgtool lays it out: header, body, protected TLVs, then SHA-256 and a
    signature that is only its size. digest replaces the SHA-256 the image would have."""
    prot = b"".join(struct.pack("<HH", kind, len(value)) + value for kind, value in protected)
    prot = struct.pack("<HH", 0x6908, 4 + len(prot)) + prot if protected else b""
    header = bytearray(header_size)
    struct.pack_into("<IIHHII", header, 0, 0x96F3B83D, 0x30000, header_size, len(prot), len(body), 0x100)
    header[20], header[21] = version[0], version[1]
    struct.pack_into("<HI", header, 22, version[2], version[3])
    covered = bytes(header) + body + prot
    entries = [(0x10, digest if digest is not None else hashlib.sha256(covered).digest()), (0x01, bytes(32)),
               (0x22, bytes(71)), *unprotected]
    tlvs = b"".join(struct.pack("<HH", kind, len(value)) + value for kind, value in entries)
    return covered + struct.pack("<HH", 0x6907, 4 + len(tlvs)) + tlvs


def record_for(data, **changes):
    record = {
        "version": check_image.version_text(check_image.header_version(data)),
        "file": "cranium-1.9.0-0.signed.bin",
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "bluetooth": True,
        "commit": "41f9a30",
        "command_line": [],
    }
    record.update(changes)
    return record


class VersionTest(unittest.TestCase):
    def test_the_header_gives_the_version(self):
        self.assertEqual(check_image.header_version(image((1, 9, 2, 7))), (1, 9, 2, 7))
        self.assertEqual(check_image.version_text((1, 9, 2, 7)), "1.9.2+7")

    def test_what_is_not_an_mcuboot_image_has_none(self):
        self.assertIsNone(check_image.header_version(b"\x00" * 64))
        self.assertIsNone(check_image.header_version(b"short"))

    def test_versions_from_the_console_parse(self):
        self.assertEqual(check_image.parse_version("1.10.0+3"), (1, 10, 0, 3))
        self.assertEqual(check_image.parse_version("1.8.0"), (1, 8, 0, 0))
        for bad in ("", "1.8", "a.b.c+d", None):
            self.assertIsNone(check_image.parse_version(bad), bad)


class RecordTest(unittest.TestCase):
    def test_a_clean_record_passes(self):
        data = image()
        results = check_image.check_record(record_for(data), data)
        self.assertEqual([r[0] for r in results], [PASS, PASS])

    def test_no_record_fails(self):
        self.assertEqual(check_image.check_record(None, image())[0][0], FAIL)

    def test_uncommitted_changes_fail(self):
        data = image()
        for commit in ("41f9a30+uncommitted", "unknown"):
            results = check_image.check_record(record_for(data, commit=commit), data)
            self.assertEqual(results[0][0], FAIL, commit)

    def test_a_record_of_other_bytes_fails(self):
        data = image()
        self.assertEqual(check_image.check_record(record_for(data, size=5), data)[0][0], FAIL)
        self.assertEqual(check_image.check_record(record_for(data, version="1.8.0+0"), data)[0][0], FAIL)

    def test_command_line_settings_and_no_bluetooth_are_warnings(self):
        data = image()
        results = dict((title, status) for status, title, _ in check_image.check_record(
            record_for(data, command_line=["app_CONFIG_LOG=n"], bluetooth=False), data))
        self.assertEqual(results["Build settings"], WARN)
        self.assertEqual(results["Bluetooth"], WARN)
        self.assertEqual(results["Build record"], PASS)

    def test_an_old_record_does_not_say_about_bluetooth(self):
        data = image()
        old = record_for(data)
        del old["bluetooth"]
        self.assertEqual(dict((t, s) for s, t, _ in check_image.check_record(old, data))["Bluetooth"], SKIP)


class BoardTest(unittest.TestCase):
    def test_the_board_type_is_read_from_the_protected_area(self):
        self.assertEqual(check_image.board_of(signed()), "nrf7002dk")
        other = signed(protected=((0xA1, b"nrf9999dk"), (0xA2, b"1")))
        self.assertEqual(check_image.board_of(other), "nrf9999dk")
        # Among other protected TLVs, before or after it.
        self.assertEqual(check_image.board_of(signed(protected=((0x50, b"\x01\0\0\0"), (0xA1, b"nrf9999dk"),
                                                                (0xA2, b"x")))), "nrf9999dk")
        status, title, detail = check_image.check_board(signed(), None)[0]
        self.assertEqual((status, title), (PASS, "Board"))
        self.assertIn("nrf7002dk", detail)

    def test_an_image_before_1_13_0_is_for_the_nrf7002dk(self):
        old = signed(version=(1, 12, 0, 0), protected=())
        self.assertIsNone(check_image.board_of(old))
        status, _, detail = check_image.check_board(old, None)[0]
        self.assertEqual(status, PASS)
        self.assertIn("nrf7002dk", detail)

    def test_an_image_from_1_13_0_without_one_fails(self):
        for version in ((1, 13, 0, 0), (1, 13, 1, 0), (2, 0, 0, 0)):
            self.assertEqual(check_image.check_board(signed(version=version, protected=()), None)[0][0], FAIL)
        self.assertEqual(check_image.check_board(signed(protected=((0x50, b"\x01\0\0\0"),)), None)[0][0], FAIL)

    def test_a_protected_area_that_does_not_verify_fails(self):
        good = signed(protected=((0xA1, b"nrf7002dk"),))
        prot_at = 0x200 + 200
        cases = {
            # Changed after signing: the SHA-256, which the signature covers, no longer matches.
            "a changed type": good[:prot_at + 8] + b"nrf9999dk" + good[prot_at + 17:],
            "a changed digest": signed(digest=bytes(32)),
            "no digest": good[:prot_at + 17] + struct.pack("<HH", 0x6907, 4),
            # Not well formed.
            "the wrong magic": good[:prot_at] + struct.pack("<H", 0x6907) + good[prot_at + 2:],
            "a total that is not the header's": good[:prot_at + 2] + struct.pack("<H", 16) + good[prot_at + 4:],
            "an entry longer than the area": good[:prot_at + 6] + struct.pack("<H", 10) + good[prot_at + 8:],
            "a file shorter than its header says": good[:prot_at + 10],
        }
        for what, image in cases.items():
            with self.subTest(what):
                with self.assertRaises(check_image.ImageError):
                    check_image.board_of(image)
                status, _, detail = check_image.check_board(image, None)[0]
                self.assertEqual(status, FAIL)
                self.assertIn("does not verify", detail)

    def test_what_cannot_be_a_board_type_fails(self):
        for value in (b"", b"NRF7002DK", b"nrf7002dk\0", b"nrf-7002", b"a" * 17, b"\xff"):
            with self.subTest(value=value):
                image = signed(protected=((0xA1, value),))
                self.assertEqual(check_image.check_board(image, None)[0][0], FAIL)
        # Twice, or outside the signed area.
        self.assertEqual(check_image.check_board(
            signed(protected=((0xA1, b"nrf7002dk"), (0xA1, b"nrf9999dk"), (0xA2, b"1"))), None)[0][0], FAIL)
        self.assertEqual(check_image.check_board(
            signed(protected=(), unprotected=((0xA1, b"nrf7002dk"),)), None)[0][0], FAIL)
        # Well formed, and a type the console does not know.
        unknown = signed(protected=((0xA1, b"nrf9160dk"), (0xA2, b"1")))
        status, _, detail = check_image.check_board(unknown, None)[0]
        self.assertEqual(status, FAIL)
        self.assertIn("nrf9160dk", detail)

    def test_the_build_record_must_say_the_same_board(self):
        image = signed()
        self.assertEqual(check_image.check_board(image, {"board": "nrf7002dk"})[0][0], PASS)
        self.assertEqual(check_image.check_board(image, {"board": "nrf9999dk"})[0][0], FAIL)
        old = signed(version=(1, 12, 0, 0), protected=())
        self.assertEqual(check_image.check_board(old, {"board": "nrf7002dk"})[0][0], PASS)
        self.assertEqual(check_image.check_board(old, {"board": "nrf9999dk"})[0][0], FAIL)

    def test_board_and_layout_on_the_command_line(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, image, option, status, out in (
                    ("new.bin", signed(), "--board", 0, "nrf7002dk\n"),
                    ("new.bin", signed(), "--layout", 0, "1\n"),
                    ("two.bin", signed(protected=((0xA1, b"nrf7002dk"), (0xA2, b"12"))), "--layout", 0, "12\n"),
                    ("old.bin", signed(version=(1, 12, 0, 0), protected=()), "--board", 1, ""),
                    ("old.bin", signed(version=(1, 12, 0, 0), protected=()), "--layout", 1, ""),
                    ("bad.bin", signed(digest=bytes(32)), "--board", 1, ""),
                    ("bad.bin", signed(digest=bytes(32)), "--layout", 1, "")):
                path = Path(folder) / name
                path.write_bytes(image)
                command = [sys.executable, "-I", str(REPO / "tools/check_image.py"), option, str(path)]
                ran = subprocess.run(command, capture_output=True, text=True, timeout=60, check=False)
                self.assertEqual((ran.returncode, ran.stdout), (status, out), f"{name} {option}")


class LayoutTest(unittest.TestCase):
    def layouts(self, folder, content):
        path = Path(folder) / "flash_layouts.json"
        path.write_text(json.dumps(content))
        return path

    def test_the_layout_is_read_from_the_protected_area(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"_": "x", "nrf7002dk": {"1": {}, "2": {}}})
            self.assertEqual(check_image.layout_of(signed()), 1)
            status, title, detail = check_image.check_layout(signed(), None, known)[0]
            self.assertEqual((status, title), (PASS, "Layout"))
            self.assertIn("0xa2", detail)
            two = signed(protected=((0xA2, b"2"), (0xA1, b"nrf7002dk")))
            self.assertEqual(check_image.check_layout(two, None, known)[0][0], PASS)

    def test_an_image_before_1_13_0_is_for_layout_1(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"nrf7002dk": {"1": {}}})
            old = signed(version=(1, 12, 0, 0), protected=())
            self.assertIsNone(check_image.layout_of(old))
            status, _, detail = check_image.check_layout(old, None, known)[0]
            self.assertEqual(status, PASS)
            self.assertIn("1", detail)

    def test_an_image_from_1_13_0_without_one_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"nrf7002dk": {"1": {}}})
            image = signed(protected=((0xA1, b"nrf7002dk"),))
            self.assertEqual(check_image.check_layout(image, None, known)[0][0], FAIL)

    def test_a_layout_its_board_type_does_not_have_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"nrf7002dk": {"1": {}}})
            status, _, detail = check_image.check_layout(
                signed(protected=((0xA1, b"nrf7002dk"), (0xA2, b"3"))), None, known)[0]
            self.assertEqual(status, FAIL)
            self.assertIn("3", detail)
            # The type decides which layouts there are: none for a type the file does not name.
            self.assertEqual(check_image.check_layout(
                signed(protected=((0xA1, b"nrf9999dk"), (0xA2, b"1"))), None, known)[0][0], FAIL)
            # Without the file, the number is only read.
            missing = Path(folder) / "none.json"
            self.assertEqual(check_image.check_layout(
                signed(protected=((0xA1, b"nrf7002dk"), (0xA2, b"3"))), None, missing)[0][0], PASS)

    def test_what_cannot_be_a_layout_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"nrf7002dk": {"1": {}}})
            for value in (b"", b"0", b"01", b"-1", b"1.0", b"abc", b"1234567890", b"1 "):
                with self.subTest(value=value):
                    image = signed(protected=((0xA1, b"nrf7002dk"), (0xA2, value)))
                    self.assertEqual(check_image.check_layout(image, None, known)[0][0], FAIL)
            for image in (signed(protected=((0xA1, b"nrf7002dk"), (0xA2, b"1"), (0xA2, b"1"))),
                          signed(protected=((0xA1, b"nrf7002dk"),), unprotected=((0xA2, b"1"),))):
                self.assertEqual(check_image.check_layout(image, None, known)[0][0], FAIL)

    def test_the_build_record_must_say_the_same_layout(self):
        with tempfile.TemporaryDirectory() as folder:
            known = self.layouts(folder, {"nrf7002dk": {"1": {}, "2": {}}})
            self.assertEqual(check_image.check_layout(signed(), {"layout": 1}, known)[0][0], PASS)
            self.assertEqual(check_image.check_layout(signed(), {"layout": 2}, known)[0][0], FAIL)

    def test_the_committed_layouts_file_has_this_board(self):
        self.assertEqual(check_image.known_layouts("nrf7002dk"), [1])


def imgtool():
    """The SDK's imgtool, if it is there and this Python can run it."""
    zephyr = Path(os.environ.get("ZEPHYR_BASE", "/opt/nordic/ncs/v3.4.0/zephyr"))
    script = zephyr.parent / "bootloader/mcuboot/scripts/imgtool.py"
    if not script.exists():
        return None
    try:
        ran = subprocess.run([sys.executable, str(script), "version"], capture_output=True, timeout=60,
                             check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return script if ran.returncode == 0 else None


IMGTOOL = imgtool()


@unittest.skipIf(IMGTOOL is None, "the SDK's imgtool, or what it needs, is not here")
class ImgtoolTest(unittest.TestCase):
    """What imgtool --custom-tlv 0xa1 makes, as the build signs with it (firmware/app/Kconfig)."""

    def test_imgtool_puts_the_board_type_in_the_protected_area(self):
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            key, body, out = work / "key.pem", work / "body.bin", work / "signed.bin"
            body.write_bytes(os.urandom(1024))
            subprocess.run([sys.executable, str(IMGTOOL), "keygen", "-k", str(key), "-t", "ecdsa-p256"],
                           check=True, capture_output=True, timeout=60)
            # The arguments the build gives it (build/app/build.ninja), with the TLV from app/Kconfig.
            subprocess.run([sys.executable, str(IMGTOOL), "sign", "--version", "1.13.0+0", "--slot-size",
                            "0xe4000", "--header-size", "0x200", "--pad-header", "--align", "4", "--rom-fixed",
                            "0x30000", "-k", str(key), "--custom-tlv", "0xa1", "nrf7002dk",
                            "--custom-tlv", "0xa2", "1", str(body), str(out)],
                           check=True, capture_output=True, timeout=60)
            data = out.read_bytes()
            protected, _ = check_image.tlv_areas(data)
            self.assertEqual(sorted(protected), [(0xA1, b"nrf7002dk"), (0xA2, b"1")])
            self.assertEqual(check_image.board_of(data), "nrf7002dk")
            self.assertEqual(check_image.layout_of(data), 1)
            self.assertEqual(check_image.check_board(data, None)[0][0], PASS)
            self.assertEqual(check_image.check_layout(data, None)[0][0], PASS)
            # And what the board reads of it, the same: tests/host/test_image_compat.c builds such
            # images by hand, so this ties those to imgtool's.
            self.assertEqual(int.from_bytes(data[10:12], "little"), 4 + 4 + 9 + 4 + 1)


class FindRecordTest(unittest.TestCase):
    def test_the_record_next_to_the_image_comes_first_and_must_match(self):
        data = image()
        with tempfile.TemporaryDirectory() as folder:
            binaries = Path(folder)
            path = binaries / "cranium-1.9.0-0.signed.bin"
            path.write_bytes(data)
            (binaries / "cranium-1.9.0-0.json").write_text(json.dumps(record_for(data)))
            found, record = check_image.find_record(path, data, binaries)
            self.assertEqual(found.name, "cranium-1.9.0-0.json")
            self.assertEqual(record["commit"], "41f9a30")

            # A record of other bytes is not this image's.
            (binaries / "cranium-1.9.0-0.json").write_text(json.dumps(record_for(image(size=2048))))
            self.assertEqual(check_image.find_record(path, data, binaries), (None, None))

    def test_latest_json_counts_when_it_is_these_bytes(self):
        data = image()
        with tempfile.TemporaryDirectory() as folder:
            binaries = Path(folder)
            elsewhere = binaries / "copy.bin"
            elsewhere.write_bytes(data)
            (binaries / "latest.json").write_text(json.dumps(record_for(data)))
            self.assertEqual(check_image.find_record(elsewhere, data, binaries)[0].name, "latest.json")


class CiTest(unittest.TestCase):
    """Built and tested: the local-ci commit status (scripts/ci/local-ci.sh --post), since GitHub Actions
    stopped on 2026-11-20, from a run that built and tested the firmware; its ci.yml runs only for a commit
    no such status speaks for."""
    COMMIT = "a" * 40
    HEAD = "b" * 40
    LAST = "c" * 40

    def status_of(self, sha, state, where="the head of pull request #7 (bbbbbbb)", description="9 passed",
                  built=True):
        return {"sha": sha, "state": state, "description": description, "where": where, "built": built}

    def verdict(self, statuses, same=True):
        return check_image.ci_verdict(self.COMMIT, statuses, lambda a, b: same)

    def test_a_green_status_on_the_commit_passes(self):
        status, detail = self.verdict([self.status_of(self.COMMIT, "success", "this commit")], same=False)
        self.assertEqual(status, PASS)
        self.assertIn("9 passed", detail)

    def test_a_red_status_on_the_commit_fails(self):
        for state in ("failure", "error"):
            statuses = [self.status_of(self.COMMIT, state, "this commit"), self.status_of(self.HEAD, "success")]
            self.assertEqual(self.verdict(statuses)[0], FAIL, state)

    def test_a_rebase_merged_commit_has_its_pull_request_heads_status(self):
        statuses = [self.status_of(self.COMMIT, None, "this commit", ""), self.status_of(self.HEAD, "success")]
        status, detail = self.verdict(statuses)
        self.assertEqual(status, PASS)
        self.assertIn("pull request #7", detail)

    def test_a_head_with_other_firmware_does_not_count(self):
        statuses = [self.status_of(self.COMMIT, None, "this commit", ""), self.status_of(self.HEAD, "success")]
        self.assertIsNone(self.verdict(statuses, same=False))

    def test_a_run_still_going_is_a_warning_and_a_red_head_fails(self):
        self.assertEqual(self.verdict([self.status_of(self.HEAD, "pending")])[0], WARN)
        self.assertEqual(self.verdict([self.status_of(self.HEAD, "failure")])[0], FAIL)

    def test_a_red_on_the_same_firmware_counts_over_a_green(self):
        # The firmware pull request merged red; a later run on the same firmware/ passing does not undo it.
        for order in ((self.HEAD, self.LAST), (self.LAST, self.HEAD)):
            statuses = [self.status_of(order[0], "failure"), self.status_of(order[1], "success")]
            status, detail = self.verdict(statuses)
            self.assertEqual(status, FAIL, order)
            self.assertIn("failure", detail)
        statuses = [self.status_of(self.HEAD, "pending"), self.status_of(self.LAST, "success")]
        self.assertEqual(self.verdict(statuses)[0], PASS)

    def test_a_run_that_built_no_firmware_does_not_count(self):
        # A docs pull request's green says nothing of the firmware; the red of the one that changed it does.
        docs = self.status_of(self.HEAD, "success", description="3 passed (changed, 1:10, macos)", built=False)
        changed = self.status_of(self.LAST, "failure", "the head of pull request #8 (ccccccc)")
        self.assertEqual(self.verdict([docs, changed])[0], FAIL)
        self.assertIsNone(self.verdict([docs]))
        # A run with no changes, on a commit of main itself, ran scan and lint alone.
        own = self.status_of(self.COMMIT, "success", "this commit", "2 passed (changed, 0:09, macos)", built=False)
        self.assertIsNone(self.verdict([own]))
        self.assertIsNone(self.verdict([dict(own, state="failure")]))

    def test_which_runs_built_and_tested_the_firmware(self):
        base = "e" * 40

        def git_of(changed):
            # merge-base gives base; git diff --quiet exits 1 when one of the paths changed from it.
            def git(*args, timeout=30):
                if args[0] == "merge-base":
                    # local-ci's changed_files compares with origin/main, not a local main that can be stale.
                    self.assertEqual(args, ("merge-base", "origin/main", self.HEAD))
                    return subprocess.CompletedProcess(args, 0, stdout=base + "\n", stderr="")
                self.assertEqual(args[:4], ("diff", "--quiet", base, self.HEAD))
                paths = args[5:]
                hit = any(name == path or name.startswith(path + "/") for name in changed for path in paths)
                return subprocess.CompletedProcess(args, 1 if hit else 0, stdout="", stderr="")
            return git

        def built(changed, state="success", description="7 passed (changed, 5:01, macos)"):
            with mock.patch.object(check_image, "git", git_of(changed)):
                return check_image.built_and_tested(self.HEAD, state, description)

        self.assertTrue(built(["firmware/app/src/main.c"]))
        self.assertTrue(built(["tools/store_binary.py", "firmware/tests/hil/test_x.py"]))
        self.assertTrue(built([".github/workflows/ci.yml"]))
        # Docs alone, tests alone (no build) or tools alone (no host tests) are not enough.
        self.assertFalse(built(["docs/ci.md"]))
        self.assertFalse(built(["firmware/tests/hil/test_memory_budget.py", "scripts/ci/local-ci.sh"]))
        self.assertFalse(built(["tools/check_image.py"]))
        self.assertFalse(built([]))
        # A red that says it was a run of the changes is judged by them as well.
        red = "failed: cloud-tests; 6 passed (changed, 2:00, macos)"
        self.assertTrue(built(["firmware/app/src/main.c"], "failure", red))
        self.assertFalse(built(["docs/ci.md"], "failure", red))
        # A red from a run that only built the firmware, or only ran its host tests, counts as well: either
        # half can fail on this firmware/. A green needs both.
        self.assertTrue(built(["tools/store_binary.py"], "failure",
                              "failed: firmware-default; 4 passed (changed, 9:00, macos)"))
        self.assertTrue(built(["firmware/tests/host/test_x.c"], "failure",
                              "failed: host-tests; 4 passed (changed, 3:00, macos)"))
        self.assertTrue(built(["firmware/tests/host/test_x.c"], "error",
                              "could not run here: host-tests; 4 passed (changed, 3:00, macos)"))
        self.assertFalse(built(["tools/store_binary.py"]))
        self.assertFalse(built(["firmware/tests/host/test_x.c"]))
        # A run of every job counts whatever it changed, without asking git.
        with mock.patch.object(check_image, "git", side_effect=AssertionError("git")):
            self.assertTrue(check_image.built_and_tested(self.HEAD, "success", "18 passed (all, 31:12, macos)"))
            # A red that does not say which run it was counts: its description was cut, or it is the
            # error a run that changed the tree posts.
            self.assertTrue(check_image.built_and_tested(self.HEAD, "failure", "failed: " + "x " * 70))
            self.assertTrue(check_image.built_and_tested(self.HEAD, "error", "the run changed files in the tree: a"))
        # A head that is not in the checkout has no merge base, and counts for nothing.
        missing = subprocess.CompletedProcess([], 128, stdout="", stderr="bad object")
        with mock.patch.object(check_image, "git", return_value=missing):
            self.assertFalse(check_image.built_and_tested(self.HEAD, "success", "7 passed (changed, 5:01, macos)"))
        # A diff that fails or times out (git() gives 124) is no sign that the paths changed: only
        # git diff --quiet's 1 is.
        for code in (124, 128, 2):
            def failing(*args, timeout=30, code=code):
                if args[0] == "merge-base":
                    return subprocess.CompletedProcess(args, 0, stdout=base + "\n", stderr="")
                return subprocess.CompletedProcess(args, code, stdout="", stderr="timed out")

            with mock.patch.object(check_image, "git", failing):
                self.assertFalse(check_image.built_and_tested(self.HEAD, "success",
                                                              "7 passed (changed, 5:01, macos)"), code)
                self.assertFalse(check_image.built_and_tested(self.HEAD, "failure",
                                                              "failed: host-tests; 4 passed (changed, 3:00, macos)"),
                                 code)

    def history(self, merge_base, later, fork=None, changed_from=None, holding=None, merged=None):
        """A git for built_and_tested: merge-base origin/main gives merge_base, rev-list --first-parent gives
        later (main's first-parent line after the commit, oldest first), rev-list --ancestry-path gives
        holding (the commits after it that have it in their history; later by default), merge-base
        <merged>^1 gives fork (merged is later[0] by default), and git diff --quiet says changed (1) only
        from changed_from."""
        calls = []
        holding = later if holding is None else holding
        merged = merged or (later[0] if later else None)

        def listing(commits):
            return subprocess.CompletedProcess([], 0, stdout="".join(c + "\n" for c in commits), stderr="")

        def git(*args, timeout=30):
            calls.append(args)
            if args[0] == "merge-base" and args[1] == "origin/main":
                return subprocess.CompletedProcess(args, 0, stdout=merge_base + "\n", stderr="")
            if args[:2] == ("rev-list", "--first-parent"):
                self.assertEqual(args, ("rev-list", "--first-parent", "--reverse", f"{self.HEAD}..origin/main"))
                return listing(later)
            if args[0] == "rev-list":
                self.assertEqual(args, ("rev-list", "--ancestry-path", f"{self.HEAD}..origin/main"))
                return listing(reversed(holding))
            if args[0] == "merge-base":
                self.assertEqual(args, ("merge-base", merged + "^1", self.HEAD))
                return subprocess.CompletedProcess(args, 0, stdout=fork + "\n", stderr="")
            self.assertEqual(args[:2], ("diff", "--quiet"))
            return subprocess.CompletedProcess(args, 1 if args[2] == changed_from else 0, stdout="", stderr="")

        return git, calls

    def test_a_head_merged_with_a_merge_commit_is_judged_from_main_before_that_merge(self):
        # The head is in main's history, so its merge base with origin/main is the head itself. A red from it
        # is judged from main as it was before the merge, which its run before the merge compared it with: the
        # first parent of the merge, the first commit on main's first-parent line after the head.
        merge, after, fork = "f" * 40, "d" * 40, "9" * 40
        green = "7 passed (changed, 5:01, macos)"
        red = "failed: host-tests; 4 passed (changed, 3:00, macos)"
        error = "could not run here: host-tests; 4 passed (changed, 3:00, macos)"
        git, calls = self.history(self.HEAD, [merge, after], fork=fork, changed_from=fork)
        with mock.patch.object(check_image, "git", git):
            self.assertTrue(check_image.built_and_tested(self.HEAD, "failure", red))
            # An error is a red too: only a green from such a head needs a run of every job.
            self.assertTrue(check_image.built_and_tested(self.HEAD, "error", error))
        self.assertIn(("merge-base", merge + "^1", self.HEAD), calls)
        diffs = [args for args in calls if args[0] == "diff"]
        self.assertTrue(diffs and all(args[2:4] == (fork, self.HEAD) for args in diffs))
        # A green from such a head may be from a run after the merge, which compared the head with itself and
        # ran scan and lint alone ("2 passed, 1 skipped: codeql (changed, ...)"): it needs a run of every job.
        with mock.patch.object(check_image, "git", git):
            self.assertFalse(check_image.built_and_tested(self.HEAD, "success", green))
            self.assertFalse(check_image.built_and_tested(self.HEAD, "success",
                                                          "2 passed, 1 skipped: codeql (changed, 0:15, macos)"))
            self.assertTrue(check_image.built_and_tested(self.HEAD, "success", "18 passed (all, 31:12, macos)"))
        # A commit of main itself: its first-parent child's first parent is the commit, so no changes.
        git, _ = self.history(self.HEAD, [merge], fork=self.HEAD, changed_from=fork)
        with mock.patch.object(check_image, "git", git):
            self.assertFalse(check_image.built_and_tested(self.HEAD, "failure", red))
        # Main's tip has no later commit, and no changes either; nor does a rev-list that failed.
        git, calls = self.history(self.HEAD, [], changed_from=self.HEAD)
        with mock.patch.object(check_image, "git", git):
            self.assertFalse(check_image.built_and_tested(self.HEAD, "success", green))
            self.assertFalse(check_image.built_and_tested(self.HEAD, "failure", red))
        self.assertFalse([args for args in calls if args[0] == "diff"])

    def test_a_head_that_came_in_through_another_branchs_merge_is_judged_from_main_before_it(self):
        # A stacked pull request (the head merged into another branch, and that branch into main), or an earlier
        # commit of a merged branch: the merge into main does not have the head as a parent. It is the first
        # commit on main's first-parent line that has the head in its history, not that line's first commit.
        before, merge, after = "1" * 40, "f" * 40, "d" * 40
        into_other, other_tip, fork = "2" * 40, "3" * 40, "9" * 40
        red = "failed: host-tests; 4 passed (changed, 3:00, macos)"
        error = "could not run here: firmware-default; 4 passed (changed, 9:00, macos)"
        green = "7 passed (changed, 5:01, macos)"
        git, calls = self.history(self.HEAD, [before, merge, after], fork=fork, changed_from=fork,
                                  holding=[into_other, other_tip, merge, after], merged=merge)
        with mock.patch.object(check_image, "git", git):
            self.assertTrue(check_image.built_and_tested(self.HEAD, "failure", red))
            self.assertTrue(check_image.built_and_tested(self.HEAD, "error", error))
            self.assertFalse(check_image.built_and_tested(self.HEAD, "success", green))
        self.assertIn(("merge-base", merge + "^1", self.HEAD), calls)
        self.assertNotIn(("merge-base", before + "^1", self.HEAD), calls)
        # No commit on the line has it in its history (an --ancestry-path that failed): no merge base, so
        # nothing to judge by.
        git, calls = self.history(self.HEAD, [before, merge, after], changed_from=fork, holding=[])
        with mock.patch.object(check_image, "git", git):
            self.assertFalse(check_image.built_and_tested(self.HEAD, "failure", red))
        self.assertFalse([args for args in calls if args[0] in ("diff", "merge-base") and args[1] != "origin/main"])

    def test_the_merge_into_main_is_found_in_a_real_history(self):
        # Real git: main forks, a branch x (firmware and its tests) goes into branch y with a merge commit,
        # and y into main with another. Main also moves on before and after. Both of x's commits came in
        # through y's merge into main, so their reds are judged from main before it, and its first parent
        # had neither change; main's own commits and its tip still have no changes.
        if not shutil.which("git"):
            self.skipTest("no git")
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)

            def run(*args):
                return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True,
                                      check=True).stdout.strip()

            def commit(path, text):
                (repo / path).parent.mkdir(parents=True, exist_ok=True)
                (repo / path).write_text(text)
                run("add", path)
                run("commit", "-q", "-m", f"{path}: {text}")
                return run("rev-parse", "HEAD")

            run("init", "-q", "-b", "main")
            run("config", "user.email", "test@example.com")
            run("config", "user.name", "test")
            run("config", "commit.gpgsign", "false")
            commit("docs/a.md", "start")
            run("checkout", "-q", "-b", "y")
            commit("docs/y.md", "y1")
            run("checkout", "-q", "-b", "x")
            first = commit("firmware/app/src/main.c", "x1")
            head = commit("firmware/tests/host/test_x.c", "x2")
            run("checkout", "-q", "main")
            on_main = commit("docs/b.md", "m1")
            run("checkout", "-q", "y")
            run("merge", "-q", "--no-ff", "-m", "x into y", "x")
            commit("docs/y.md", "y2")
            run("checkout", "-q", "main")
            run("merge", "-q", "--no-ff", "-m", "y into main", "y")
            commit("docs/b.md", "m2")
            tip = run("rev-parse", "HEAD")
            run("update-ref", "refs/remotes/origin/main", "main")
            red = "failed: host-tests; 4 passed (changed, 3:00, macos)"
            error = "could not run here: host-tests; 4 passed (changed, 3:00, macos)"
            green = "7 passed (changed, 5:01, macos)"
            with mock.patch.object(check_image, "REPO", repo):
                for sha in (head, first):
                    self.assertTrue(check_image.built_and_tested(sha, "failure", red), sha)
                    self.assertTrue(check_image.built_and_tested(sha, "error", error), sha)
                    self.assertFalse(check_image.built_and_tested(sha, "success", green), sha)
                for sha in (on_main, tip):
                    self.assertFalse(check_image.built_and_tested(sha, "failure", red), sha)

    def test_the_firmware_paths_are_the_ones_local_ci_builds_and_tests_for(self):
        script = REPO / "scripts/ci/local-ci.sh"
        shell = 'eval "$(sed -n "/^job_paths()/,/^}/p" "$1")"; job_paths "$2"'

        def job_paths(job):
            listing = subprocess.run(["bash", "-c", shell, "bash", str(script), job], capture_output=True,
                                     text=True, check=True).stdout
            return {path[:-2] if path.endswith("/*") else path for path in listing.split()}

        for job in ("firmware-default", "firmware-no-bt", "firmware-pi"):
            self.assertEqual(job_paths(job), set(check_image.FIRMWARE_JOB_PATHS), job)
        self.assertEqual(job_paths("host-tests"), set(check_image.FIRMWARE_TEST_PATHS))

    def test_no_status_at_all_is_none(self):
        self.assertIsNone(self.verdict([]))
        self.assertIsNone(self.verdict([self.status_of(self.COMMIT, None, "this commit", "")]))

    def answers(self, table):
        return lambda path: table.get(path)

    def test_the_local_ci_status_is_read_from_the_combined_status(self):
        path = f"repos/{check_image.GH_REPO}/commits/{self.COMMIT}/status"
        combined = {"state": "pending", "statuses": [
            {"context": "other", "state": "failure", "description": "not this"},
            {"context": "local-ci", "state": "success", "description": "5 passed (changed, 4:36, macos)"}]}
        with mock.patch.object(check_image, "gh_api", self.answers({path: combined})):
            self.assertEqual(check_image.local_ci_state(self.COMMIT),
                             ("success", "5 passed (changed, 4:36, macos)"))
        with mock.patch.object(check_image, "gh_api", self.answers({path: {"statuses": []}})):
            self.assertEqual(check_image.local_ci_state(self.COMMIT), (None, ""))
        with mock.patch.object(check_image, "gh_api", self.answers({})):
            self.assertRaises(LookupError, check_image.local_ci_state, self.COMMIT)

    def test_only_pull_requests_merged_into_main_speak_for_a_commit(self):
        path = f"repos/{check_image.GH_REPO}/commits/{self.COMMIT}/pulls"
        merged = "2026-11-28T00:00:00Z"
        pulls = [
            {"number": 7, "merged_at": merged, "base": {"ref": "main"}, "head": {"sha": self.HEAD}},
            {"number": 8, "merged_at": None, "base": {"ref": "main"}, "head": {"sha": self.LAST}},
            {"number": 9, "merged_at": merged, "base": {"ref": "prod"}, "head": {"sha": self.LAST}},
        ]
        with mock.patch.object(check_image, "gh_api", self.answers({path: pulls})):
            self.assertEqual(check_image.merged_pull_heads(self.COMMIT), [(7, self.HEAD)])

    def statuses_table(self):
        # The commit came in with a docs pull request (#7), whose local-ci built no firmware; the last
        # change to firmware/ came in with #8, whose local-ci ran every job.
        repo, firmware = check_image.GH_REPO, "d" * 40
        return firmware, {
            f"repos/{repo}/commits/{self.COMMIT}/status": {"statuses": []},
            f"repos/{repo}/commits/{self.LAST}/status": {"statuses": []},
            f"repos/{repo}/commits/{self.HEAD}/status": {"statuses": [
                {"context": "local-ci", "state": "success", "description": "3 passed (changed, 1:10, macos)"}]},
            f"repos/{repo}/commits/{firmware}/status": {"statuses": [
                {"context": "local-ci", "state": "success", "description": "12 passed (all, 7:23, macos)"}]},
            f"repos/{repo}/commits/{self.COMMIT}/pulls": [
                {"number": 7, "merged_at": "x", "base": {"ref": "main"}, "head": {"sha": self.HEAD}}],
            f"repos/{repo}/commits/{self.LAST}/pulls": [
                {"number": 8, "merged_at": "x", "base": {"ref": "main"}, "head": {"sha": firmware}}],
        }

    def test_the_statuses_are_the_commits_then_its_last_firmware_change_then_their_heads(self):
        firmware, table = self.statuses_table()
        log = subprocess.CompletedProcess([], 0, stdout=self.LAST + "\n", stderr="")
        with mock.patch.object(check_image, "gh_api", self.answers(table)), \
                mock.patch.object(check_image, "git", return_value=log), \
                mock.patch.object(check_image, "have_commit", return_value=True):
            statuses = check_image.ci_statuses(self.COMMIT)
        self.assertEqual([entry["sha"] for entry in statuses], [self.COMMIT, self.LAST, self.HEAD, firmware])
        self.assertEqual([entry["state"] for entry in statuses], [None, None, "success", "success"])
        self.assertEqual([entry["built"] for entry in statuses], [False, False, False, True])
        status, detail = check_image.ci_verdict(self.COMMIT, statuses, lambda a, b: True)
        self.assertEqual(status, PASS)
        self.assertIn("#8", detail)

    def test_a_head_that_is_not_here_is_fetched_from_its_pull_request(self):
        firmware, table = self.statuses_table()
        calls = []

        def git(*args, timeout=30):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, stdout=self.LAST + "\n", stderr="")

        with mock.patch.object(check_image, "gh_api", self.answers(table)), \
                mock.patch.object(check_image, "git", git), \
                mock.patch.object(check_image, "have_commit", lambda sha: sha != firmware):
            check_image.ci_statuses(self.COMMIT)
        fetches = [args for args in calls if args[0] == "fetch"]
        self.assertEqual(fetches, [("fetch", "--quiet", "--no-tags", "origin", "refs/pull/8/head")])

    def test_check_source_asks_actions_only_when_no_local_ci_status_speaks(self):
        record = {"commit": self.COMMIT[:7]}
        done = subprocess.CompletedProcess([], 0, stdout="", stderr="")
        actions = [{"headSha": self.COMMIT, "status": "completed", "conclusion": "success", "databaseId": 7}]

        def source(statuses, runs, git=done):
            with mock.patch.object(check_image, "full_commit", return_value=self.COMMIT), \
                    mock.patch.object(check_image, "git", side_effect=git if callable(git) else None,
                                      return_value=git), \
                    mock.patch.object(check_image.shutil, "which", return_value="/usr/bin/gh"), \
                    mock.patch.object(check_image, "ci_statuses", return_value=statuses), \
                    mock.patch.object(check_image, "actions_runs", return_value=runs) as asked:
                results = dict((title, (status, detail)) for status, title, detail in
                               check_image.check_source(record))
                return results["Built and tested"], asked.called

        none = [self.status_of(self.COMMIT, None, "this commit", "", built=False)]
        (status, detail), asked = source(none, actions)
        self.assertEqual((status, asked), (PASS, True))
        self.assertIn("Actions run 7", detail)
        self.assertEqual(source(none, [])[0][0], FAIL)
        # The advice names the last commit to change the image's firmware/ (git log -1 <commit> -- firmware ...),
        # not that of the checkout's HEAD.
        def log(*args, timeout=30):
            asked = args == ("log", "-1", "--format=%H", self.COMMIT, "--", *check_image.FIRMWARE_PATHS)
            return subprocess.CompletedProcess(args, 0, stdout=self.LAST + "\n" if asked else "", stderr="")

        (status, detail), _ = source(none, [], log)
        self.assertEqual(status, FAIL)
        self.assertIn("worktree of ccccccc, the last commit to change firmware/", detail)
        own = [self.status_of(self.COMMIT, "success", "this commit", "18 passed (all, 31:12, macos)")]
        (status, detail), asked = source(own, actions)
        self.assertEqual((status, asked), (PASS, False))
        self.assertIn("local-ci passed on this commit", detail)

    def test_a_call_to_github_that_takes_too_long_is_none(self):
        late = subprocess.TimeoutExpired(["gh"], 60)
        with mock.patch.object(check_image.subprocess, "run", side_effect=late):
            self.assertIsNone(check_image.gh_api("repos/x/y"))
            self.assertEqual(check_image.actions_runs(), [])
            self.assertEqual(check_image.git("fetch", "origin").returncode, 124)

    def test_before_local_ci_a_passing_actions_run_still_counts(self):
        def run_of(sha, conclusion, status="completed"):
            return {"headSha": sha, "status": status, "conclusion": conclusion, "databaseId": 7}

        def actions(runs, ancestor=True, same=True):
            return check_image.actions_verdict(self.COMMIT, runs, lambda a, b: ancestor, lambda a, b: same)

        self.assertEqual(actions([run_of(self.COMMIT, "success")])[0], PASS)
        self.assertEqual(actions([run_of(self.COMMIT, "failure")])[0], FAIL)
        later = [run_of(self.HEAD, "success"), run_of(self.COMMIT, "cancelled")]
        self.assertEqual(actions(later)[0], PASS)
        self.assertEqual(actions(later, same=False)[0], FAIL)
        self.assertEqual(actions(later, ancestor=False)[0], FAIL)
        status, detail = actions([])
        self.assertEqual(status, FAIL)
        self.assertIn("local-ci.sh --all --post", detail)

    def test_the_fail_advice_names_the_last_commit_to_change_firmware(self):
        # ci_statuses reads the status of the last commit to change firmware/ for every later commit with
        # the same firmware/, so one run of every job there covers them all.
        def advice(last):
            status, detail = check_image.actions_verdict(self.COMMIT, [], lambda a, b: True,
                                                         lambda a, b: True, last)
            self.assertEqual(status, FAIL)
            self.assertIn("local-ci.sh --all --post in a worktree of ", detail)
            self.assertIn("every later commit with the same firmware/", detail)
            return detail

        self.assertIn("worktree of ccccccc, the last commit to change firmware/", advice(self.LAST))
        self.assertIn("worktree of this commit, the last to change firmware/", advice(self.COMMIT))
        self.assertIn("git log -1 aaaaaaa -- firmware tools/store_binary.py", advice(None))


class ConsoleTest(unittest.TestCase):
    def test_newer_than_every_release_passes_and_anything_else_fails(self):
        releases = [{"version": "1.8.0+0"}, {"version": "1.9.0+0"}, {"version": "garbage"}]
        self.assertEqual(check_image.newer_than_releases((1, 9, 1, 0), releases)[0], PASS)
        self.assertEqual(check_image.newer_than_releases((1, 9, 0, 0), releases)[0], FAIL)
        self.assertEqual(check_image.newer_than_releases((1, 8, 5, 0), releases)[0], FAIL)
        self.assertEqual(check_image.newer_than_releases((1, 0, 0, 0), [])[0], PASS)

    def test_a_token_file_others_can_read_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            token = Path(folder) / "console-token"
            token.write_text("crn_x\n")
            with mock.patch.object(check_image, "TOKEN_FILE", token), mock.patch.dict(os.environ, {}, clear=True):
                os.chmod(token, 0o644)
                with self.assertRaises(PermissionError):
                    check_image.console_token()
                os.chmod(token, 0o600)
                self.assertEqual(check_image.console_token(), "crn_x")

    def test_without_a_token_the_check_is_skipped_not_failed(self):
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(check_image, "TOKEN_FILE", Path(folder) / "none"), \
                mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(check_image.check_console((1, 9, 0, 0))[0][0], SKIP)


if __name__ == "__main__":
    unittest.main()
