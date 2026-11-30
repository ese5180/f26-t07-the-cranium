import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('runtime_collector', Path(__file__).with_name('collect-pi-runtime.py'))
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class RuntimeCollectorTests(unittest.TestCase):
    def test_bounded_read_only_copy_keeps_source_and_previous_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = base / 'root/home/pi/.local/state/cranium/nauticmixxx.log'
            source.parent.mkdir(parents=True)
            source.write_bytes(b'earlier evidence\nLATEST')
            linked = source.parent / 'media.log'
            linked.symlink_to(source)
            original = source.read_bytes()
            calls = []
            def run(command, **kwargs):
                calls.append(command)
                kwargs['stdout'].write(b'journal evidence')
                return subprocess.CompletedProcess(command, 0)
            with mock.patch.object(collector, 'MAX_FILE_BYTES', 6), mock.patch.object(collector.os, 'sync'):
                report = collector.collect(base / 'evidence', base / 'root', run)
                with self.assertRaises(FileExistsError):
                    collector.collect(base / 'evidence', base / 'root', run)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual((base / 'evidence/home__pi__.local__state__cranium__nauticmixxx.log').read_bytes(), b'LATEST')
            self.assertIn('error', report['files']['/home/pi/.local/state/cranium/media.log'])
            self.assertEqual(len(calls), len(collector.COMMANDS))
            self.assertFalse(report['application_changed'])

    def test_unavailable_or_timed_out_diagnostic_does_not_abort_collection(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            def run(command, **kwargs):
                if command[0] == 'journalctl':
                    raise subprocess.TimeoutExpired(command, 12)
                raise FileNotFoundError(command[0])
            with mock.patch.object(collector.os, 'sync'):
                report = collector.collect(base / 'evidence', base / 'root', run)
            self.assertTrue((base / 'evidence/report.json').exists())
            self.assertTrue(all('error' in entry for entry in report['commands'].values()))


if __name__ == '__main__':
    unittest.main()
