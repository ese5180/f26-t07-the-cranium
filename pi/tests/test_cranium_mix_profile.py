"""Tests of pi/cranium_mix_profile.py: CRANIUM Mix's profile for the Pi wired to the board."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import cranium_mix_profile as cmp  # noqa: E402

SEEDED = """[Config]
Path /x

[ControllerPreset]
DJControl_Inpulse_500 /p/controllers/Hercules_DJControl_Inpulse_500_RX3.midi.xml

[Controller]
DJControl_Inpulse_500 1
"""


class Profile(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.profile = self.dir.name
        with open(os.path.join(self.profile, "mixxx.cfg"), "w") as f:
            f.write(SEEDED)

    def tearDown(self):
        self.dir.cleanup()

    def config(self):
        with open(os.path.join(self.profile, "mixxx.cfg")) as f:
            return f.read()

    def section(self, name):
        lines, inside = [], False
        for line in self.config().splitlines():
            if line.startswith("["):
                inside = line == f"[{name}]"
            elif inside and line.strip():
                lines.append(line)
        return lines

    def test_flx4_and_metrics_mappings_are_set_and_the_seeded_one_kept(self):
        cmp.main([self.profile, "/opt/cranium/nauticmixxx"])
        presets = self.section("ControllerPreset")
        self.assertIn("DJControl_Inpulse_500 /p/controllers/Hercules_DJControl_Inpulse_500_RX3.midi.xml", presets)
        self.assertIn(f"DDJ-FLX4 {self.profile}/controllers/Pioneer-DDJ-FLX4-RX3.midi.xml", presets)
        self.assertIn(f"Midi_Through_Port-0 {self.profile}/controllers/Cranium-Metrics.midi.xml", presets)
        self.assertEqual(self.section("Controller"), ["DJControl_Inpulse_500 1", "DDJ-FLX4 1", "Midi_Through_Port-0 1"])
        self.assertIn("StartInFullscreen 1", self.section("Config"))
        self.assertEqual(self.section("NauticUpdates"), ["CheckOnStartup 0", "AutomaticallyDownload 0"])

    def test_running_it_again_changes_nothing(self):
        cmp.main([self.profile, "/opt/cranium/nauticmixxx"])
        once = self.config()
        cmp.main([self.profile, "/opt/cranium/nauticmixxx"])
        self.assertEqual(self.config(), once)

    def test_a_setting_already_there_is_replaced_not_repeated(self):
        text = cmp.set_setting("[Config]\nStartInFullscreen 0\n", "Config", "StartInFullscreen", "1")
        self.assertEqual(text, "[Config]\nStartInFullscreen 1\n")


if __name__ == "__main__":
    unittest.main(verbosity=2)
