#!/usr/bin/env python3
"""Tests of pi/cranium_ota.py: deltas, signed updates, and the A/B slots with tryboot, on files that
stand for the SD card's partitions (no Pi needed). Run with: python3 pi/tests/test_cranium_ota.py
Needs the openssl command (OpenSSL 3), for Ed25519."""
import io
import errno
import json
import os
import random
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock
from contextlib import redirect_stdout

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import cranium_ota as ota  # noqa: E402

BLOCK = ota.BLOCK


def random_image(path, size, seed):
    rnd = random.Random(seed)
    with open(path, "wb") as f:
        f.write(bytes(rnd.getrandbits(8) for _ in range(size)))


def change_blocks(src, dst, blocks, seed=1, size=None):
    """dst = src with some 4 KiB blocks changed, and optionally a new size."""
    rnd = random.Random(seed)
    with open(src, "rb") as f:
        data = bytearray(f.read())
    if size is not None:
        data = data[:size] + bytes(max(0, size - len(data)))
    for b in blocks:
        start = b * BLOCK
        data[start:start + BLOCK] = bytes(rnd.getrandbits(8) for _ in range(len(data[start:start + BLOCK])))
    with open(dst, "wb") as f:
        f.write(data)


MARKER_AT = 5 * BLOCK + 100          # where the stand-in boot images say which root to mount


def put_marker(path, letter="a"):
    """A stand-in for cmdline.txt's root=PARTLABEL=root_<slot>, in block 5 (block 0 is what changes)."""
    with open(path, "r+b") as f:
        f.seek(MARKER_AT)
        f.write(ota.MARKER + letter.encode())


def letter_of(path):
    with open(path, "rb") as f:
        f.seek(MARKER_AT + len(ota.MARKER))
        return f.read(1).decode()


def openssl_key(d, name):
    key, pub = os.path.join(d, name + ".pem"), os.path.join(d, name + "_pub.pem")
    subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", key], check=True, capture_output=True)
    subprocess.run(["openssl", "pkey", "-in", key, "-pubout", "-out", pub], check=True, capture_output=True)
    return key, pub


@unittest.skipIf(shutil.which("openssl") is None, "needs the openssl command")
class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys = tempfile.mkdtemp()
        cls.key, cls.pub = openssl_key(cls.keys, "team")
        cls.other_key, _ = openssl_key(cls.keys, "stranger")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.keys, ignore_errors=True)

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, ignore_errors=True)

    def path(self, name):
        return os.path.join(self.d, name)


class Deltas(Base):
    def roundtrip(self, old_size, new_size, changed):
        old, new, delta, out = (self.path(n) for n in ("old", "new", "delta", "out"))
        random_image(old, old_size, seed=3)
        change_blocks(old, new, changed, size=new_size)
        with open(delta, "wb") as f:
            written = ota.make_delta(old, new, f)
        ota.apply_delta(delta, old, old_size, out, new_size)
        with open(out, "rb") as a, open(new, "rb") as b:
            self.assertEqual(a.read(), b.read())
        return written

    def test_only_the_changed_blocks_are_sent(self):
        self.assertEqual(self.roundtrip(64 * BLOCK, 64 * BLOCK, [0, 5, 6, 7, 63]), 5)

    def test_a_larger_or_smaller_image_with_a_short_last_block(self):
        self.roundtrip(10 * BLOCK, 12 * BLOCK + 100, [2])
        self.roundtrip(12 * BLOCK + 100, 9 * BLOCK + 7, [1])

    def test_nothing_changed_is_almost_nothing(self):
        old, delta = self.path("old"), self.path("delta")
        random_image(old, 256 * BLOCK, seed=5)
        with open(delta, "wb") as f:
            self.assertEqual(ota.make_delta(old, old, f), 0)
        self.assertLess(os.path.getsize(delta), 200)

    def test_a_full_image_is_a_delta_from_nothing(self):
        new, delta, out = self.path("new"), self.path("delta"), self.path("out")
        random_image(new, 7 * BLOCK + 3, seed=9)
        with open(delta, "wb") as f:
            self.assertEqual(ota.make_delta(None, new, f), 8)
        ota.apply_delta(delta, None, 0, out, 7 * BLOCK + 3)
        with open(out, "rb") as a, open(new, "rb") as b:
            self.assertEqual(a.read(), b.read())

    def test_long_runs_are_split(self):
        self.assertEqual(self.roundtrip(600 * BLOCK, 600 * BLOCK, range(0, 600)), 600)

    def test_a_cut_or_wrong_delta_is_refused(self):
        old, new, delta, out = (self.path(n) for n in ("old", "new", "delta", "out"))
        random_image(old, 8 * BLOCK, seed=1)
        change_blocks(old, new, [3])
        with open(delta, "wb") as f:
            ota.make_delta(old, new, f)
        with self.assertRaises(ota.UpdateError):
            ota.apply_delta(delta, old, 8 * BLOCK, out, 9 * BLOCK)       # another size
        import lzma
        with lzma.open(delta, "rb") as z:
            whole = z.read()
        with lzma.open(delta, "wb") as z:
            z.write(whole[:-30])                                        # cut short
        with self.assertRaises(ota.UpdateError):
            ota.apply_delta(delta, old, 8 * BLOCK, out, 8 * BLOCK)


class CardTest(Base):
    """A card with slots A and B, booted from A, with version 1.0.0 in A."""

    SIZE_BOOT, SIZE_ROOT = 16 * BLOCK, 48 * BLOCK

    def setUp(self):
        super().setUp()
        for n in ("dt", "autoboot", "data"):
            os.makedirs(self.path(n))
        self.conf = dict(ota.DEFAULTS)
        self.conf.update({
            "CRANIUM_OTA_DISK": self.path("disk"),
            "CRANIUM_OTA_AUTOBOOT": self.path("autoboot/autoboot.txt"),
            "CRANIUM_OTA_STATE": self.path("data/cranium-ota/state.json"),
            "CRANIUM_OTA_BOOTLOADER_DT": self.path("dt"),
            "CRANIUM_OTA_VERSION_FILE": self.path("cranium-os"),
            "CRANIUM_OTA_PUBKEY": self.pub,
            "CRANIUM_OTA_WORKDIR": self.path("data"),
            "CRANIUM_OTA_CONFIRM_SECONDS": "0",
            "CRANIUM_OTA_CONFIRM_EVERY": "0",
        })
        self.card = ota.Card(self.conf)
        # Slot A: version 1.0.0, as the setup leaves it. Slot B: whatever is there (zeros).
        random_image(self.card.part("a", "boot"), self.SIZE_BOOT, seed=11)
        put_marker(self.card.part("a", "boot"), "a")
        random_image(self.card.part("a", "root"), self.SIZE_ROOT, seed=12)
        for name in ("boot", "root"):
            with open(self.card.part("b", name), "wb") as f:
                f.write(bytes(BLOCK))       # slot B is empty until the first update
        self.v1 = {n: self.path(f"v1.{n}") for n in ("boot", "root")}
        shutil.copy(self.card.part("a", "boot"), self.v1["boot"])
        shutil.copy(self.card.part("a", "root"), self.v1["root"])
        # What each slot's root says in /etc/cranium-os; the running one's is the stand-in file.
        self.slot_versions = {"a": "1.0.0", "b": None}
        self.card.write_autoboot(default_slot="a", try_slot="b")
        self.boot_from(partition=2, tryboot=False)
        self.log = []

    def boot_from(self, partition, tryboot):
        for name, value in (("partition", partition), ("tryboot", int(tryboot))):
            with open(os.path.join(self.path("dt"), name), "wb") as f:
                f.write(struct.pack(">I", value))
        slot = {2: "a", 3: "b"}.get(partition)
        with open(self.conf["CRANIUM_OTA_VERSION_FILE"], "w") as f:
            f.write((self.slot_versions.get(slot) or "") + "\n")

    def new_version(self, version, changed=(1, 2), size_root=None):
        new = {n: self.path(f"{version}.{n}") for n in ("boot", "root")}
        change_blocks(self.v1["boot"], new["boot"], [0])
        change_blocks(self.v1["root"], new["root"], list(changed), size=size_root)
        return new

    def make(self, version, new, delta_from=True, key=None):
        out = self.path(f"{version}.update")
        kw = dict(old_boot=self.v1["boot"], old_root=self.v1["root"], old_version="1.0.0") if delta_from else {}
        with redirect_stdout(io.StringIO()):
            ota.make_update(version, new["boot"], new["root"], key or self.key, out, **kw)
        return out

    def apply(self, update, **kw):
        spare = ota.apply_update(self.card, self.conf, update, reboot=False, log=self.log.append, **kw)
        # The slot now holds the new release, and its root says so in /etc/cranium-os.
        self.slot_versions[spare] = self.card.load_state()["pending"]["version"]
        return spare

    def same(self, a, b):
        with open(a, "rb") as x, open(b, "rb") as y:
            return x.read() == y.read()

    def autoboot(self):
        with open(self.conf["CRANIUM_OTA_AUTOBOOT"]) as f:
            return f.read()


class Apply(CardTest):
    def test_a_delta_rebuilds_the_spare_slot_and_sets_up_the_trial(self):
        new = self.new_version("1.1.0", size_root=50 * BLOCK + 9)
        update = self.make("1.1.0", new)
        self.assertEqual(self.apply(update), "b")
        # The release byte for byte, except that slot B's boot names root_b.
        self.assertEqual(ota.release_hash(self.card.part("b", "boot"), os.path.getsize(new["boot"]), "boot"),
                         ota.image_info(new["boot"])["sha256"])
        self.assertEqual(letter_of(self.card.part("b", "boot")), "b")
        self.assertTrue(self.same(self.card.part("b", "root"), new["root"]))
        self.assertTrue(self.same(self.card.part("a", "root"), self.v1["root"]), "the running slot is untouched")
        self.assertIn("[all]\ntryboot_a_b=1\nboot_partition=2\n[tryboot]\nboot_partition=3", self.autoboot())
        state = self.card.load_state()
        self.assertEqual((state["pending"]["slot"], state["pending"]["version"]), ("b", "1.1.0"))

    def test_the_delta_is_small_for_a_small_change(self):
        update = self.make("1.1.0", self.new_version("1.1.0", changed=(4,)))
        full = self.make("1.1.1", self.new_version("1.1.1", changed=(4,)), delta_from=False)
        self.assertLess(os.path.getsize(update), os.path.getsize(full) / 4)

    def test_a_full_image_needs_no_starting_point(self):
        with open(self.card.part("a", "root"), "r+b") as f:
            f.write(b"someone changed the running root")        # a delta could not apply now
        new = self.new_version("2.0.0")
        self.apply(self.make("2.0.0", new, delta_from=False))
        self.assertTrue(self.same(self.card.part("b", "root"), new["root"]))

    def test_a_delta_for_another_starting_point_is_refused(self):
        with open(self.card.part("a", "root"), "r+b") as f:
            f.write(b"not 1.0.0 any more")
        update = self.make("1.1.0", self.new_version("1.1.0"))
        with self.assertRaisesRegex(ota.UpdateError, "does not apply"):
            self.apply(update)
        self.assertIsNone(self.card.load_state()["pending"])
        self.assertIn("boot_partition=2\n[tryboot]\nboot_partition=3", self.autoboot())

    def test_a_wrong_signature_or_a_changed_part_is_refused(self):
        stranger = self.make("1.1.0", self.new_version("1.1.0"), key=self.other_key)
        with self.assertRaisesRegex(ota.UpdateError, "signature"):
            self.apply(stranger)
        good = self.make("1.1.1", self.new_version("1.1.1"))
        tampered = self.path("tampered.update")
        with tarfile.open(good) as src, tarfile.open(tampered, "w") as dst:
            for m in src.getmembers():
                data = src.extractfile(m).read()
                if m.name == "root.delta":
                    data = data[:-1] + bytes([data[-1] ^ 1])
                m.size = len(data)
                dst.addfile(m, io.BytesIO(data))
        with self.assertRaisesRegex(ota.UpdateError, "does not match the manifest"):
            self.apply(tampered)

    def test_an_older_or_same_version_is_refused(self):
        for running in ("1.5.0", "1.1.0"):
            self.slot_versions["a"] = running
            self.boot_from(partition=2, tryboot=False)
            update = self.make("1.1.0", self.new_version("1.1.0"))
            with self.assertRaisesRegex(ota.UpdateError, "not newer"):
                self.apply(update)
        self.assertIsNone(self.card.load_state()["pending"])

    def test_no_update_during_a_trial(self):
        self.boot_from(partition=3, tryboot=True)
        with self.assertRaisesRegex(ota.UpdateError, "trial"):
            self.apply(self.make("1.1.0", self.new_version("1.1.0")))

    def test_no_update_while_one_is_pending(self):
        # apply has run (its reboot not yet, or the power cut before confirm ran): no second one over it.
        self.apply(self.make("1.1.0", self.new_version("1.1.0")))
        with self.assertRaisesRegex(ota.UpdateError, "trial"):
            self.apply(self.make("1.2.0", self.new_version("1.2.0", changed=(3,))))
        self.assertEqual(self.card.load_state()["pending"]["version"], "1.1.0")

    def test_a_file_that_is_not_a_tar_is_a_bad_file(self):
        junk = self.path("junk.update")
        with open(junk, "wb") as f:
            f.write(b"not a tar at all" * 64)
        with self.assertRaisesRegex(ota.UpdateError, "^bad_file: not an update tar"):
            self.apply(junk)
        self.assertIsNone(self.card.load_state()["pending"])

    def test_a_full_disk_is_not_an_update_error(self):
        # The Pi's own fault, not the file's: left an OSError, for fetch to try again.
        update = self.make("1.1.0", self.new_version("1.1.0"))
        full = OSError(errno.ENOSPC, "No space left on device")
        with mock.patch.object(ota.tarfile.TarFile, "extract", side_effect=full):
            with self.assertRaises(OSError) as caught:
                self.apply(update)
        self.assertNotIsInstance(caught.exception, ota.UpdateError)
        self.assertEqual(caught.exception.errno, errno.ENOSPC)
        self.assertIsNone(self.card.load_state()["pending"])

    def test_a_python_without_extraction_filters_still_applies(self):
        # Bookworm's Python 3.11 may predate tarfile's filter argument: extract without it.
        real = ota.tarfile.TarFile.extract

        def no_filter(tar, member, path="", *args, **kw):
            if "filter" in kw:
                raise TypeError("extract() got an unexpected keyword argument 'filter'")
            return real(tar, member, path, *args, **kw)

        with mock.patch.object(ota.tarfile.TarFile, "extract", no_filter):
            self.assertEqual(self.apply(self.make("1.1.0", self.new_version("1.1.0"))), "b")

    def test_a_card_that_is_not_ab_is_said_so(self):
        self.boot_from(partition=1, tryboot=False)
        with self.assertRaisesRegex(ota.UpdateError, "A/B"):
            self.apply(self.make("1.1.0", self.new_version("1.1.0")))


class SlotLetter(CardTest):
    def test_slot_b_names_root_b_and_still_checks_out_as_the_release(self):
        new = self.new_version("1.1.0")
        self.apply(self.make("1.1.0", new))
        self.assertEqual(letter_of(self.card.part("b", "boot")), "b")
        self.assertEqual(letter_of(self.card.part("a", "boot")), "a")
        size = os.path.getsize(new["boot"])
        self.assertEqual(ota.release_hash(self.card.part("b", "boot"), size, "boot"),
                         ota.image_info(new["boot"])["sha256"])

    def test_the_next_update_from_slot_b_writes_slot_a_with_root_a(self):
        v11 = self.new_version("1.1.0")
        self.apply(self.make("1.1.0", v11))
        self.boot_from(partition=3, tryboot=True)
        ota.confirm(self.card, self.conf, reboot=False, log=self.log.append, check=lambda conf, log: True)
        self.boot_from(partition=3, tryboot=False)
        # 1.2.0, made from 1.1.0's release images: slot B's boot says root_b, the delta says root_a.
        v12 = {n: self.path(f"1.2.0.{n}") for n in ("boot", "root")}
        change_blocks(v11["boot"], v12["boot"], [1])
        change_blocks(v11["root"], v12["root"], [9])
        out = self.path("1.2.0.update")
        with redirect_stdout(io.StringIO()):
            ota.make_update("1.2.0", v12["boot"], v12["root"], self.key, out,
                            old_boot=v11["boot"], old_root=v11["root"], old_version="1.1.0")
        self.assertEqual(self.apply(out), "a")
        self.assertEqual(letter_of(self.card.part("a", "boot")), "a")
        self.assertTrue(self.same(self.card.part("a", "root"), v12["root"]))
        self.assertIn("[all]\ntryboot_a_b=1\nboot_partition=3\n[tryboot]\nboot_partition=2", self.autoboot())

    def test_export_saves_release_images_with_root_a(self):
        v11 = self.new_version("1.1.0")
        self.apply(self.make("1.1.0", v11))
        out = ota.export_slot(self.card, "b", self.path("exported"), log=self.log.append)
        self.assertEqual(letter_of(out["boot"]), "a")
        self.assertTrue(self.same(out["boot"], v11["boot"]))
        self.assertTrue(self.same(out["root"], v11["root"]))

    def test_make_refuses_a_boot_image_that_names_root_b(self):
        new = self.new_version("1.1.0")
        put_marker(new["boot"], "b")
        with self.assertRaisesRegex(ota.UpdateError, "names root_a"):
            self.make("1.1.0", new)

    def test_the_marker_is_found_across_a_read_and_must_be_there_once(self):
        path = self.path("big.boot")
        with open(path, "wb") as f:
            f.write(bytes(ota.COPY_CHUNK + 64))
        with open(path, "r+b") as f:
            f.seek(ota.COPY_CHUNK - 7)           # the marker straddles the first read
            f.write(ota.MARKER + b"b")
        self.assertEqual(ota.find_marker(path, os.path.getsize(path)), ota.COPY_CHUNK - 7 + len(ota.MARKER))
        with open(path, "r+b") as f:
            f.seek(100)
            f.write(ota.MARKER + b"a")
        with self.assertRaisesRegex(ota.UpdateError, "found 2"):
            ota.find_marker(path, os.path.getsize(path))
        empty = self.path("empty.boot")
        with open(empty, "wb") as f:
            f.write(bytes(BLOCK))
        with self.assertRaisesRegex(ota.UpdateError, "found 0"):
            ota.find_marker(empty, BLOCK)


class Confirm(CardTest):
    def trial(self):
        self.apply(self.make("1.1.0", self.new_version("1.1.0")))
        self.boot_from(partition=3, tryboot=True)            # the bootloader took [tryboot]

    def confirm(self, healthy_result):
        return ota.confirm(self.card, self.conf, reboot=False, log=self.log.append,
                           check=lambda conf, log: healthy_result)

    def test_a_healthy_trial_is_kept(self):
        self.trial()
        self.assertEqual(self.confirm(True), "confirmed")
        self.assertIn("boot_partition=3\n[tryboot]\nboot_partition=2", self.autoboot())
        state = self.card.load_state()
        self.assertIsNone(state["pending"])
        self.assertEqual(state["last"]["result"], "confirmed")
        self.boot_from(partition=3, tryboot=False)            # and from now on B boots
        self.assertEqual(ota.status(self.card)["version"], "1.1.0")

    def test_the_next_update_goes_in_the_same_boot_once_the_trial_is_kept(self):
        # The device tree says tryboot until the Pi restarts, but once confirm has kept slot B (nothing
        # pending, B the default) the trial is decided: the next update writes slot A and arms tryboot for
        # it, with no restart in between.
        self.trial()
        self.assertEqual(self.confirm(True), "confirmed")
        self.assertTrue(self.card.is_tryboot())
        self.slot_versions["b"] = "1.1.0"
        self.boot_from(partition=3, tryboot=True)            # the same boot, its version file B's
        self.assertEqual(self.apply(self.make("1.2.0", self.new_version("1.2.0", changed=(3,)),
                                              delta_from=False)), "a")
        self.assertIn("[all]\ntryboot_a_b=1\nboot_partition=3\n[tryboot]\nboot_partition=2", self.autoboot())
        self.assertEqual(self.card.load_state()["pending"]["slot"], "a")

    def test_no_update_in_a_trial_not_decided_yet(self):
        self.trial()                                         # on trial, confirm not run yet
        with self.assertRaisesRegex(ota.UpdateError, "trial"):
            self.apply(self.make("1.2.0", self.new_version("1.2.0", changed=(3,)), delta_from=False))

    def test_an_unhealthy_trial_goes_back_to_the_old_slot(self):
        self.trial()
        self.assertEqual(self.confirm(False), "failed")
        self.assertIn("[all]\ntryboot_a_b=1\nboot_partition=2", self.autoboot(), "A stays the default")
        self.boot_from(partition=2, tryboot=False)            # the reboot after a failed check
        self.assertEqual(self.confirm(True), "normal")
        state = self.card.load_state()
        self.assertIsNone(state["pending"])
        self.assertEqual((state["last"]["version"], state["last"]["result"]), ("1.1.0", "rolled back"))
        self.assertEqual(state["last"]["reason"], "health check failed")
        self.assertNotIn("failed", state["last"])
        self.assertEqual(ota.status(self.card)["version"], "1.0.0")

    def test_a_trial_that_never_got_to_confirm_is_rolled_back(self):
        self.trial()
        self.boot_from(partition=2, tryboot=False)            # B hung, the power was cut: A boots
        self.assertEqual(self.confirm(True), "normal")
        last = self.card.load_state()["last"]
        self.assertEqual(last["result"], "rolled back")
        self.assertEqual(last["reason"], "the trial ended before its health check passed")

    def test_a_normal_boot_with_nothing_on_trial_changes_nothing(self):
        before = self.autoboot()
        self.assertEqual(self.confirm(True), "normal")
        self.assertEqual(self.autoboot(), before)

    def test_a_power_cut_between_the_default_and_the_record_still_confirms(self):
        self.trial()
        self.card.write_autoboot(default_slot="b", try_slot="a")     # confirm got this far, then the power went
        self.boot_from(partition=3, tryboot=False)
        self.assertEqual(self.confirm(False), "confirmed")
        state = self.card.load_state()
        self.assertIsNone(state["pending"])
        self.assertEqual((state["last"]["version"], state["last"]["result"]), ("1.1.0", "confirmed"))

    def test_health_may_be_several_commands_that_must_all_pass(self):
        py = f'"{sys.executable}" -c'
        both = dict(self.conf, CRANIUM_OTA_HEALTH=f'{py} "raise SystemExit(0)"\n{py} "raise SystemExit(0)"')
        self.assertTrue(ota.healthy(both, log=self.log.append))
        joined = dict(self.conf, CRANIUM_OTA_HEALTH=f'{py} "raise SystemExit(0)" && {py} "raise SystemExit(1)"')
        self.assertFalse(ota.healthy(joined, log=self.log.append))
        self.assertEqual(len(ota.health_commands("a b && c\nd")), 3)
        with self.assertRaises(ota.UpdateError):
            ota.health_commands("  \n")

    def test_the_health_check_runs_the_command_until_it_passes_or_time_runs_out(self):
        conf = dict(self.conf, CRANIUM_OTA_HEALTH=f'"{sys.executable}" -c "raise SystemExit(0)"')
        self.assertTrue(ota.healthy(conf, log=self.log.append))
        conf = dict(self.conf, CRANIUM_OTA_HEALTH=f'"{sys.executable}" -c "raise SystemExit(1)"',
                    CRANIUM_OTA_CONFIRM_SECONDS="0")
        self.assertFalse(ota.healthy(conf, log=self.log.append))


class Versions(CardTest):
    def test_1_2_and_1_2_0_are_the_same_version(self):
        self.assertEqual(ota.version_key("1.2"), ota.version_key("1.2.0"))
        self.assertLess(ota.version_key("1.2"), ota.version_key("1.2.1"))
        self.assertGreater(ota.version_key("1.10"), ota.version_key("1.9.9"))

    def test_an_update_equal_to_the_running_one_with_a_shorter_number_is_refused(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        self.slot_versions["a"] = "1.1"
        self.boot_from(partition=2, tryboot=False)
        with self.assertRaisesRegex(ota.UpdateError, "not newer"):
            self.apply(update)

    def test_an_unreadable_version_file_with_nothing_confirmed_refuses(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        os.unlink(self.conf["CRANIUM_OTA_VERSION_FILE"])
        with self.assertRaisesRegex(ota.UpdateError, "running version is unknown"):
            self.apply(update)

    def test_an_unreadable_version_file_falls_back_to_the_last_confirmed_one(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        os.unlink(self.conf["CRANIUM_OTA_VERSION_FILE"])
        state = self.card.load_state()
        state["last"] = {"slot": "a", "version": "1.5.0", "result": "confirmed"}
        self.card.save_state(state)
        with self.assertRaisesRegex(ota.UpdateError, "not newer than the running 1.5.0"):
            self.apply(update)
        state["last"]["result"] = "rolled back"
        self.card.save_state(state)
        with self.assertRaisesRegex(ota.UpdateError, "running version is unknown"):
            self.apply(update)

    def test_a_missing_public_key_is_its_own_error(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        self.conf["CRANIUM_OTA_PUBKEY"] = self.path("no-such-key.pem")
        with self.assertRaisesRegex(ota.UpdateError, "pinned public key is missing"):
            self.apply(update)


class Downgrade(CardTest):
    """The way back to an older release: a delta from exactly the running one, signed as a downgrade."""

    def make_down(self, version, new, from_version="1.0.0", downgrade=True):
        out = self.path(f"{version}-down.update")
        with redirect_stdout(io.StringIO()):
            ota.make_update(version, new["boot"], new["root"], self.key, out, old_boot=self.v1["boot"],
                            old_root=self.v1["root"], old_version=from_version, downgrade=downgrade)
        return out

    def test_a_signed_downgrade_rebuilds_the_spare_slot_with_the_older_release(self):
        old = self.new_version("0.9.0", changed=(3,))
        update = self.make_down("0.9.0", old)
        self.assertEqual(self.apply(update), "b")
        self.assertTrue(self.same(self.card.part("b", "root"), old["root"]))
        self.assertEqual(self.card.load_state()["pending"]["version"], "0.9.0")
        self.assertTrue(any("downgrade" in line for line in self.log))

    def test_the_same_older_release_without_the_signed_flag_is_refused(self):
        update = self.make_down("0.9.0", self.new_version("0.9.0"), downgrade=False)
        with self.assertRaisesRegex(ota.UpdateError, "not newer"):
            self.apply(update)

    def test_a_downgrade_that_starts_from_another_release_is_refused(self):
        # Made as if from 1.0.1: the Pi runs 1.0.0, so it is not this Pi's way back.
        update = self.make_down("0.9.0", self.new_version("0.9.0"), from_version="1.0.1")
        with self.assertRaisesRegex(ota.UpdateError, "must start from the running 1.0.0"):
            self.apply(update)

    def test_make_refuses_a_full_image_or_a_newer_version_as_a_downgrade(self):
        new = self.new_version("0.9.0")
        with self.assertRaisesRegex(ota.UpdateError, "a downgrade is a delta to an older version"):
            ota.make_update("0.9.0", new["boot"], new["root"], self.key, self.path("x"), downgrade=True)
        with self.assertRaisesRegex(ota.UpdateError, "a downgrade is a delta to an older version"):
            self.make_down("1.1.0", self.new_version("1.1.0"))

    def test_a_downgrade_below_the_kept_floor_is_refused_and_one_at_it_is_not(self):
        state = self.card.load_state()
        state["floor"] = "1.0.0"
        self.card.save_state(state)
        update = self.make_down("0.9.0", self.new_version("0.9.0"))
        with self.assertRaisesRegex(ota.UpdateError, "below this Pi's floor 1.0.0"):
            self.apply(update)
        state["floor"] = "0.9.0"
        self.card.save_state(state)
        self.assertEqual(self.apply(update), "b")

    def test_a_kept_release_raises_the_floor_and_nothing_lowers_it(self):
        new = self.new_version("1.1.0")
        out = self.path("1.1.0-floor.update")
        with redirect_stdout(io.StringIO()):
            ota.make_update("1.1.0", new["boot"], new["root"], self.key, out, old_boot=self.v1["boot"],
                            old_root=self.v1["root"], old_version="1.0.0", floor="1.1.0")
        self.apply(out)
        self.assertEqual(self.card.load_state()["pending"]["floor"], "1.1.0")
        state = {"floor": "1.0.5"}
        ota.raise_floor(state, {"floor": "1.1.0"})
        self.assertEqual(state["floor"], "1.1.0")
        ota.raise_floor(state, {"floor": "1.0.0"})
        ota.raise_floor(state, {})
        self.assertEqual(state["floor"], "1.1.0", "a floor never goes down")

    def test_make_refuses_a_floor_above_the_release(self):
        new = self.new_version("1.1.0")
        with self.assertRaisesRegex(ota.UpdateError, "above the release itself"):
            ota.make_update("1.1.0", new["boot"], new["root"], self.key, self.path("x"), floor="1.2.0")

    def test_an_ordinary_update_has_no_downgrade_field(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        with tarfile.open(update) as tar:
            self.assertNotIn("downgrade", json.loads(tar.extractfile("manifest.json").read()))


class Audio(CardTest):
    """No update while audio plays: the collector's latest.json, and whether Mixxx runs."""

    def setUp(self):
        super().setUp()
        self.snap = self.path("latest.json")
        self.conf["CRANIUM_OTA_AUDIO_SNAPSHOT"] = self.snap
        self.mixxx = False

    def write(self, playing=(), live=True, age=0):
        with open(self.snap, "w", encoding="utf-8") as f:
            json.dump({"mixxx_metrics_live": live,
                       "raw_metrics": {"decks": [{"deck": i + 1, "playing": p} for i, p in enumerate(playing)]}
                       if live else None}, f)
        t = os.path.getmtime(self.snap) - age
        os.utime(self.snap, (t, t))

    def slot_b_root(self):
        with open(self.card.part("b", "root"), "rb") as f:
            return f.read()

    def busy(self):
        return ota.audio_busy(self.conf, running=lambda: self.mixxx)

    def test_a_deck_playing_waits_and_quiet_decks_do_not(self):
        self.mixxx = True
        self.write(playing=(False, True))
        self.assertEqual(self.busy(), "audio is playing")
        self.write(playing=(False, False))
        self.assertIsNone(self.busy())

    def test_mixxx_running_without_a_fresh_live_snapshot_cannot_be_told(self):
        self.mixxx = True
        self.assertIn("cannot tell", self.busy())                  # no latest.json
        self.write(playing=(True,), age=31)
        self.assertIn("cannot tell", self.busy())                  # too old to trust
        self.write(live=False)
        self.assertIn("cannot tell", self.busy())                  # Mixxx not sending metrics
        with open(self.snap, "w") as f:
            f.write("{half a fi")
        self.assertIn("cannot tell", self.busy())

    def test_without_mixxx_nothing_plays(self):
        self.assertIsNone(self.busy())
        self.write(playing=(True,), age=600)                       # an old file from the last set
        self.assertIsNone(self.busy())

    def test_off_when_no_snapshot_is_set(self):
        self.conf["CRANIUM_OTA_AUDIO_SNAPSHOT"] = ""
        self.mixxx = True
        self.assertIsNone(self.busy())

    def test_apply_while_playing_changes_nothing(self):
        update = self.make("1.1.0", self.new_version("1.1.0"))
        before = (self.autoboot(), self.slot_b_root())
        with mock.patch.object(ota, "mixxx_running", return_value=True):
            self.write(playing=(True,))
            with self.assertRaisesRegex(ota.Busy, "audio is playing"):
                self.apply(update)
        self.assertEqual((self.autoboot(), self.slot_b_root()), before)
        self.assertIsNone(self.card.load_state().get("pending"))
        self.write(playing=(False,))
        self.assertEqual(self.apply(update), "b")

    def test_the_restart_into_the_trial_waits_for_the_music_to_stop(self):
        answers = iter(["audio is playing", "audio is playing", None])
        slept = []
        ota.wait_until_quiet(self.conf, log=self.log.append, sleep=slept.append, busy=lambda conf: next(answers))
        self.assertEqual(len(slept), 2)
        self.assertEqual(self.log, ["# waiting to restart: audio is playing"])

    def test_the_command_says_busy_with_exit_3(self):
        with mock.patch.object(ota, "audio_busy", return_value="audio is playing"), \
                mock.patch.dict(os.environ, self.conf), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as err:
            self.assertEqual(ota.main(["apply", self.path("nothing.update")]), 3)
        self.assertIn("not now: audio is playing", err.getvalue())

    def test_mixxx_and_cranium_mix_are_found_by_name(self):
        proc = self.path("proc")
        for pid, comm in (("1", "systemd"), ("42", "nauticmixxx"), ("self", "x")):
            os.makedirs(os.path.join(proc, pid))
            with open(os.path.join(proc, pid, "comm"), "w") as f:
                f.write(comm + "\n")
        self.assertTrue(ota.mixxx_running(proc))
        with open(os.path.join(proc, "42", "comm"), "w") as f:
            f.write("NauticMixxx\n")              # CRANIUM Mix's process, as the Pi shows it
        self.assertTrue(ota.mixxx_running(proc))
        with open(os.path.join(proc, "42", "comm"), "w") as f:
            f.write("mixxx-helper\n")
        self.assertFalse(ota.mixxx_running(proc))


class Status(CardTest):
    def test_status_says_what_the_nrf_needs(self):
        s = ota.status(self.card)
        self.assertEqual((s["slot"], s["version"], s["trial"], s["default"]), ("a", "1.0.0", False, "a"))
        json.dumps(s)


if __name__ == "__main__":
    unittest.main()
