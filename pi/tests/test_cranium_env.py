#!/usr/bin/env python3
"""Tests that the update scripts, run as root, take nothing from a user's files (bin/cranium-env), and that
the units run the root-owned copy. No root needed: CRANIUM_ASSUME_ROOT makes cranium-env behave as for root
(it can only make it stricter), with CRANIUM_INSTALL_DIR standing for /usr/local/lib/cranium-ota.
Run with: python3 pi/tests/test_cranium_env.py"""
import os
import re
import shutil
import stat
import subprocess
import tempfile
import unittest

PI = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
PRINT = 'printf "%s|%s|%s|%s\\n" "${CRANIUM_OTA_PUBKEY-unset}" "${CRANIUM_OTA_HEALTH-unset}" "${CRANIUM_OTA_REBOOT-unset}" "$CRANIUM_PI"'


@unittest.skipIf(shutil.which("bash") is None, "needs bash")
class RootEnv(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, ignore_errors=True)
        self.install = os.path.realpath(os.path.join(self.d, "lib"))
        os.makedirs(os.path.join(self.install, "bin"))
        shutil.copy(os.path.join(PI, "cranium.conf.default"), self.install)
        for n in ("cranium-env", "cranium-update", "cranium-link"):
            shutil.copy(os.path.join(PI, "bin", n), os.path.join(self.install, "bin", n))
        self.user_conf = os.path.join(self.d, "user.conf")
        with open(self.user_conf, "w") as f:
            f.write('CRANIUM_OTA_PUBKEY=/home/x/evil.pem\nCRANIUM_OTA_HEALTH=true\nCRANIUM_OTA_REBOOT="touch /pwned"\n')
        # A script that sources the env the way bin/cranium-update does, then prints what it got.
        self.script = os.path.join(self.install, "bin", "show")
        with open(self.script, "w") as f:
            f.write('#!/usr/bin/env bash\nset -euo pipefail\n. "$(dirname "$(readlink -f "$0")")/cranium-env"\n' + PRINT + "\n")
        os.chmod(self.script, 0o755)

    def run_script(self, script=None, **env):
        e = {**os.environ, "HOME": self.d, "CRANIUM_CONF": self.user_conf, "CRANIUM_ASSUME_ROOT": "1",
             "CRANIUM_INSTALL_DIR": self.install, **env}
        return subprocess.run([script or self.script], env=e, capture_output=True, text=True)

    def test_the_users_conf_and_environment_are_ignored(self):
        r = self.run_script(CRANIUM_OTA_PUBKEY="/tmp/evil.pem", CRANIUM_OTA_HEALTH="evil", CRANIUM_OTA_REBOOT="evil")
        self.assertEqual(r.returncode, 0, r.stderr)
        pub, health, reboot, pi = r.stdout.strip().split("|")
        self.assertEqual(pi, self.install)
        self.assertNotIn("evil", pub + health + reboot)
        self.assertNotIn("pwned", reboot)
        self.assertTrue(health.endswith("/bin/cranium-link --status"), health)

    def test_the_roots_own_conf_is_used(self):
        conf = os.path.join(self.install, "cranium.conf")
        with open(conf, "w") as f:
            f.write("CRANIUM_OTA_CONFIRM_SECONDS=42\n")
        os.chmod(conf, 0o644)
        shutil.copy(self.script, self.script + "2")
        with open(self.script + "2", "a") as f:
            f.write('echo "$CRANIUM_OTA_CONFIRM_SECONDS"\n')
        os.chmod(self.script + "2", 0o755)
        r = self.run_script(self.script + "2")
        self.assertEqual(r.stdout.strip().splitlines()[-1], "42", r.stderr)

    def test_a_conf_others_can_write_is_refused(self):
        conf = os.path.join(self.install, "cranium.conf")
        with open(conf, "w") as f:
            f.write("CRANIUM_OTA_CONFIRM_SECONDS=42\n")
        os.chmod(conf, 0o666)
        r = self.run_script()
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("writable by no one else", r.stderr)

    def test_a_checkout_in_a_home_runs_the_installed_copy_instead(self):
        checkout = os.path.realpath(os.path.join(self.d, "home", "cranium", "pi"))
        shutil.copytree(os.path.join(PI, "bin"), os.path.join(checkout, "bin"))
        shutil.copy(self.script, os.path.join(checkout, "bin", "show"))
        r = self.run_script(os.path.join(checkout, "bin", "show"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip().split("|")[-1], self.install, "the installed copy ran, not the checkout")

    def test_without_an_installed_copy_it_refuses(self):
        checkout = os.path.join(self.d, "home", "pi")
        shutil.copytree(os.path.join(PI, "bin"), os.path.join(checkout, "bin"))
        shutil.copy(os.path.join(PI, "cranium.conf.default"), checkout)
        shutil.copy(self.script, os.path.join(checkout, "bin", "show"))
        shutil.rmtree(os.path.join(self.install, "bin"))
        r = self.run_script(os.path.join(checkout, "bin", "show"))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("runs only the copy in", r.stderr)

    def test_a_user_still_gets_their_own_conf(self):
        r = self.run_script(CRANIUM_ASSUME_ROOT="")
        self.assertEqual(r.stdout.strip().split("|")[:2], ["/home/x/evil.pem", "true"], r.stderr)


class Units(unittest.TestCase):
    def test_the_services_run_the_root_owned_copy_only(self):
        for name in ("cranium-update-confirm.service", "cranium-update-fetch.service"):
            with open(os.path.join(PI, "ota", name)) as f:
                text = f.read()
            lines = [l for l in text.splitlines() if not l.startswith("#")]
            exec_start = [l for l in lines if l.startswith("ExecStart=")]
            self.assertEqual(len(exec_start), 1, name)
            self.assertTrue(exec_start[0].startswith("ExecStart=/usr/local/lib/cranium-ota/bin/cranium-update "), name)
            self.assertFalse([l for l in lines if "CRANIUM_CONF" in l or re.search(r"/home/\S*/(cranium|\.config)", l)], name)

    def test_setup_installs_the_code_the_units_need(self):
        # cranium-install-ota does it, for cranium-ab-setup's new card and for every release
        # (cranium-make-release), as the read-only root keeps nothing installed later.
        with open(os.path.join(PI, "bin", "cranium-ab-setup")) as f:
            self.assertIn('"$PI/bin/cranium-install-ota" "$work/root"', f.read())
        with open(os.path.join(PI, "bin", "cranium-make-release")) as f:
            self.assertIn('"cranium-install-ota"', f.read())
        with open(os.path.join(PI, "bin", "cranium-install-ota")) as f:
            text = f.read()
        self.assertIn('dest="$root/usr/local/lib/cranium-ota"', text)
        for unit in ("cranium-update-confirm.service", "cranium-update-fetch.service", "cranium-update-fetch.timer"):
            self.assertIn(unit, text, unit)
        self.assertIn("timers.target.wants", text)
        for need in ("cranium_ota.py", "cranium_fetch.py", "cranium_link.py", "cranium-update", "cranium-env",
                     "cranium-link", "pi_os_signing_pub.pem", "cranium.conf.default"):
            self.assertIn(need, text, need)
        self.assertNotIn("/home/cranium/cranium/pi#", text, "units are no longer rewritten to a home path")


    def test_install_ota_puts_the_fetch_timer_into_a_root(self):
        """The fix for a Pi that only took updates over SSH: every release carries the services itself."""
        import subprocess
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "etc", "systemd", "system"))
            conf = os.path.join(root, "usr", "local", "lib", "cranium-ota", "cranium.conf")
            env = dict(os.environ, CRANIUM_ASSUME_ROOT="1")
            for _ in range(2):  # twice: a second install changes nothing it should keep
                subprocess.run(["bash", os.path.join(PI, "bin", "cranium-install-ota"), root], env=env, check=True,
                               capture_output=True)
                with open(conf, "a") as f:
                    f.write("#owner's setting\n")
            units = os.path.join(root, "etc", "systemd", "system")
            timer = os.path.join(units, "timers.target.wants", "cranium-update-fetch.timer")
            self.assertEqual(os.readlink(timer), "../cranium-update-fetch.timer")
            self.assertTrue(os.path.isfile(os.path.join(units, "cranium-update-fetch.service")))
            self.assertTrue(os.path.islink(os.path.join(units, "multi-user.target.wants",
                                                        "cranium-update-confirm.service")))
            dest = os.path.join(root, "usr", "local", "lib", "cranium-ota")
            for need in ("cranium_ota.py", "cranium_fetch.py", "bin/cranium-update", "ota/pi_os_signing_pub.pem"):
                self.assertTrue(os.path.isfile(os.path.join(dest, need)), need)
            with open(conf) as f:
                self.assertEqual(f.read().count("#owner's setting"), 2, "an existing cranium.conf is kept")
            with open(os.path.join(units, "cranium-update-fetch.service")) as f:
                self.assertIn("ExecStart=/usr/local/lib/cranium-ota/bin/cranium-update fetch", f.read())
            # Every unit runs only the root-owned copy, never code from /home.
            for unit in ("cranium-update-confirm.service", "cranium-update-fetch.service"):
                with open(os.path.join(units, unit)) as f:
                    starts = [line for line in f.read().splitlines() if line.startswith("ExecStart=")]
                self.assertTrue(starts, unit)
                for line in starts:
                    self.assertTrue(line.startswith("ExecStart=/usr/local/lib/cranium-ota/"), line)
            # Nothing installed is group- or other-writable; the scripts are 0755, the rest 0644.
            scripts = {os.path.join(dest, "bin", n) for n in ("cranium-update", "cranium-env", "cranium-link")}
            for folder, _, files in os.walk(dest):
                for name in files:
                    path = os.path.join(folder, name)
                    mode = os.stat(path).st_mode & 0o777
                    self.assertEqual(mode, 0o755 if path in scripts else 0o644, path)
            for unit in ("cranium-update-confirm.service", "cranium-update-fetch.service", "cranium-update-fetch.timer"):
                self.assertEqual(os.stat(os.path.join(units, unit)).st_mode & 0o777, 0o644, unit)

    def test_install_ota_refuses_the_running_system_unless_named(self):
        import subprocess
        import tempfile
        env = dict(os.environ, CRANIUM_ASSUME_ROOT="1")
        script = os.path.join(PI, "bin", "cranium-install-ota")
        for target in ("/", "/.", "//"):
            run = subprocess.run(["bash", script, target], env=env, capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0, target)
            self.assertIn("is the running system", run.stderr)
        with tempfile.TemporaryDirectory() as d:
            link = os.path.join(d, "root")
            os.symlink("/", link)
            run = subprocess.run(["bash", script, link], env=env, capture_output=True, text=True)
            self.assertIn("is the running system", run.stderr)

    def test_make_release_runs_only_code_root_alone_can_change(self):
        import importlib.machinery
        import importlib.util
        import tempfile
        path = os.path.join(PI, "bin", "cranium-make-release")
        loader = importlib.machinery.SourceFileLoader("cranium_make_release", path)
        module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(module)
        with tempfile.TemporaryDirectory() as d:   # this user's, as a checkout in /home is
            with self.assertRaises(SystemExit) as stop:
                module.root_owned_only(d)
            self.assertIn("is not root's alone", str(stop.exception))

if __name__ == "__main__":
    unittest.main()
