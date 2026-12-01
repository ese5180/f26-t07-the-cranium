"""No hardware access: exercise recovery against a synthetic sysfs/proc tree."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('boot_usb', Path(__file__).parent / 'pi/usb.py')
usb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usb)


class UsbStartupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.calls = []
        self.write('proc/device-tree/model', 'Raspberry Pi 4 Model B Rev 1.4\0')
        self.write('proc/self/mountinfo', '1 0 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n')
        self.block('179:2', 'platform/mmc_host/mmc0/mmcblk0/mmcblk0p2')
        self.device('usb1', '1d6b', '0002', 'xHCI Host Controller')
        self.device('usb2', '1d6b', '0003', 'xHCI Host Controller')
        self.device('1-1', '2109', '3431', 'USB2.0 Hub')
        self.write(usb.TOOL, 'synthetic executable')

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def block(self, number, location):
        target = self.root / 'sys/devices' / location
        target.mkdir(parents=True, exist_ok=True)
        link = self.root / 'sys/dev/block' / number
        link.parent.mkdir(parents=True, exist_ok=True)
        link.unlink(missing_ok=True)
        link.symlink_to(target)

    def device(self, name, vendor='2b73', product='0045', label='DDJ-FLX4'):
        for key, value in [('idVendor', vendor), ('idProduct', product), ('product', label)]:
            self.write('sys/bus/usb/devices/' + name + '/' + key, value)

    def fake_run(self, args, **kwargs):
        self.calls.append(args)
        self.assertEqual(kwargs['timeout'], 3)
        self.assertTrue(kwargs['capture_output'])
        return subprocess.CompletedProcess(args, 0, 'simulated success', '')

    def start(self, run=None, sleep=lambda _: None, **kwargs):
        return usb.startup(self.root, run or self.fake_run, sleep, **kwargs)

    def power_calls(self):
        return [args for args in self.calls if args[0] == str(self.root / usb.TOOL)]

    def test_absent_controller_cycles_once_and_detects_enumeration(self):
        def run(args, **kwargs):
            result = self.fake_run(args, **kwargs)
            if args[-2:] == ['-a', '1']:
                self.device('1-1.4')
            return result
        report = self.start(run)
        self.assertEqual(report['status'], 'controller_detected_after_power_cycle')
        self.assertEqual([args[-1] for args in self.power_calls()], ['0', '1'])
        self.assertFalse((self.root / usb.PENDING).exists())
        self.assertEqual(self.start()['status'], 'already_checked')
        self.assertEqual(len(self.power_calls()), 2)

    def test_present_controller_is_never_power_cycled(self):
        self.device('1-1.4')
        self.assertEqual(self.start()['status'], 'controller_already_present')
        self.assertEqual(self.power_calls(), [])
        self.assertEqual(self.calls, [['/sbin/modprobe', 'snd-seq-midi']])

    def test_natural_enumeration_during_grace_skips_cycle(self):
        def sleep(_):
            self.device('1-1.4')
        self.assertEqual(self.start(sleep=sleep)['status'], 'controller_appeared_before_recovery')
        self.assertEqual(self.power_calls(), [])

    def test_unsupported_board_and_developer_override_skip(self):
        self.write('proc/device-tree/model', 'Raspberry Pi 5 Model B')
        self.assertEqual(self.start()['status'], 'skipped')
        self.write('proc/device-tree/model', 'Raspberry Pi 4 Model B')
        self.write('boot/firmware/cranium-no-usb-recovery', '')
        self.assertIn('override', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_active_user_session_skips_cycle(self):
        (self.root / 'run/user/1000').mkdir(parents=True)
        self.assertIn('User session', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_running_dj_application_skips_cycle(self):
        self.write('proc/42/comm', 'NauticMixxx\n')
        self.assertIn('application', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_usb_root_unknown_blocks_or_missing_mount_table_skip(self):
        for target in ('platform/usb1/1-1/block/sda/sda2', 'unknown/block/sda2'):
            self.block('179:2', target)
            self.assertIn('internal SD', usb.storage_refusal(self.root))
        (self.root / 'proc/self/mountinfo').unlink()
        self.assertEqual(self.start()['status'], 'skipped')
        self.assertEqual(self.calls, [])

    def test_mounted_usb_is_refused_even_read_only(self):
        self.block('8:1', 'platform/usb1/1-1/1-1.2/block/sda/sda1')
        with (self.root / 'proc/self/mountinfo').open('a') as stream:
            stream.write('2 1 8:1 / /media/music ro - vfat /dev/sda1 ro\n')
        self.assertIn('USB storage is mounted', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_unknown_mounted_device_is_refused(self):
        with (self.root / 'proc/self/mountinfo').open('a') as stream:
            stream.write('2 1 8:1 / /media/music rw - vfat /dev/sda1 rw\n')
        self.assertIn('Cannot verify', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_usb_mounted_during_grace_is_refused(self):
        def sleep(_):
            self.block('8:1', 'platform/usb1/1-1/block/sda1')
            self.write('proc/self/mountinfo', '1 0 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n'
                       '2 1 8:1 / /media/music ro - vfat /dev/sda1 ro\n')
        self.assertIn('USB storage is mounted', self.start(sleep=sleep)['reason'])
        self.assertEqual(self.calls, [])

    def test_unmounted_usb_storage_is_also_refused(self):
        self.block('8:0', 'platform/usb1/1-1/1-1.2/block/sda')
        self.assertIn('storage is attached', self.start()['reason'])
        self.assertEqual(self.power_calls(), [])

    def test_storage_interface_before_block_enumeration_is_refused(self):
        self.write('sys/bus/usb/devices/1-1.3:1.0/bInterfaceClass', '08')
        self.assertIn('mass storage', self.start()['reason'])
        self.assertEqual(self.power_calls(), [])

    def test_storage_interface_appearing_during_grace_is_refused(self):
        def sleep(_):self.write('sys/bus/usb/devices/1-1.3:1.0/bInterfaceClass', '08')
        self.assertIn('mass storage', self.start(sleep=sleep)['reason'])
        self.assertEqual(self.power_calls(), [])

    def test_missing_hub_or_tool_does_not_guess(self):
        (self.root / usb.TOOL).unlink()
        self.assertIn('unavailable', self.start()['reason'])
        self.assertEqual(self.calls, [])

    def test_off_failure_always_attempts_power_on(self):
        def run(args, **kwargs):
            self.fake_run(args, **kwargs)
            return subprocess.CompletedProcess(args, 1 if args[-1] == '0' else 0, '', 'failure')
        self.assertEqual(self.start(run)['status'], 'recovery_failed')
        self.assertEqual([args[-1] for args in self.power_calls()], ['0', '1'])
        self.assertFalse((self.root / usb.PENDING).exists())

    def test_off_timeout_always_attempts_power_on(self):
        def run(args, **kwargs):
            self.fake_run(args, **kwargs)
            if args[-1] == '0':
                raise subprocess.TimeoutExpired(args, 3)
            return subprocess.CompletedProcess(args, 0, '', '')
        self.assertEqual(self.start(run)['status'], 'recovery_failed')
        self.assertEqual([args[-1] for args in self.power_calls()], ['0', '1'])

    def test_failed_power_on_preserves_marker_for_systemd_retry(self):
        def run(args, **kwargs):
            self.fake_run(args, **kwargs)
            return subprocess.CompletedProcess(args, 1 if args[-1] == '1' else 0, '', '')
        self.assertEqual(self.start(run)['status'], 'recovery_failed')
        self.assertTrue((self.root / usb.PENDING).exists())
        self.assertEqual(usb.ensure_on(self.root, self.fake_run)['status'], 'power_on')
        self.assertFalse((self.root / usb.PENDING).exists())
        count = len(self.calls)
        self.assertEqual(usb.ensure_on(self.root, self.fake_run)['status'], 'no_pending_power_change')
        self.assertEqual(len(self.calls), count)

    def test_unconnected_controller_reports_absence_not_success(self):
        self.assertEqual(self.start()['status'], 'controller_still_absent_after_power_cycle')

    def test_malformed_pending_state_does_not_execute_commands(self):
        self.write(usb.PENDING, '2; unwanted command')
        self.assertEqual(usb.ensure_on(self.root, self.fake_run)['status'], 'invalid_recovery_state')
        self.assertEqual(self.calls, [])

    def test_report_rotates_previous_and_records_final_outcome(self):
        usb.save_report(self.root, {'status': 'before'})
        usb.save_report(self.root, {'status': 'after'})
        self.assertEqual(json.loads((self.root / usb.REPORT).read_text())['status'], 'after')
        self.assertEqual(json.loads((self.root / usb.REPORT).with_name('usb-startup.previous.json').read_text())['status'], 'before')

    def test_service_runs_before_login_and_has_power_restore_fallback(self):
        self.assertIn(b'DefaultDependencies=no', usb.SERVICE)
        self.assertIn(b'After=local-fs.target systemd-udev-trigger.service udisks2.service', usb.SERVICE)
        self.assertIn(b'Before=display-manager.service lightdm.service', usb.SERVICE)
        self.assertNotIn(b'Before=sysinit.target',usb.SERVICE)
        self.assertIn(b'ExecStopPost=/usr/bin/python3 /usr/local/bin/cranium-usb ensure-on', usb.SERVICE)
        self.assertNotIn(b'After=cranium-usb-startup.service', usb.DROPIN)
        self.assertIn(b'After=cranium-usb-startup.service', usb.DISPLAY_DROPIN)

    def test_music_storage_is_safely_detached_before_any_shared_power_change(self):
        node=self.root/'sys/dev/block/8:0';self.block('8:0','platform/usb1/1-1/block/sda')
        events=[]
        def prepare(*_):
            events.append('safe-detach');node.unlink()
            return {'status':'safe','operation':'boot-usb-quiesce','drives':1}
        def command(args,**kwargs):
            result=self.fake_run(args,**kwargs)
            if args[0]==str(self.root/usb.TOOL):events.append(args[-1])
            if args[-2:]==['-a','1']:self.device('1-1.4')
            return result
        report=self.start(command,prepare=prepare)
        self.assertEqual(report['status'],'controller_detected_after_power_cycle')
        self.assertEqual(events,['safe-detach','0','1'])

    def test_failure_or_dishonest_safe_removal_blocks_all_shared_power_changes(self):
        self.block('8:0','platform/usb1/1-1/block/sda')
        for value in [{'status':'error'},{'status':'safe','operation':'wrong'},
                      {'status':'safe','operation':'boot-usb-quiesce','drives':1}]:
            (self.root/'run/cranium-usb-checked').unlink(missing_ok=True)
            self.assertEqual(self.start(prepare=lambda *_:value)['status'],'skipped')
            self.assertEqual(self.power_calls(),[])

    def test_late_user_session_after_storage_preparation_blocks_power(self):
        node=self.root/'sys/dev/block/8:0';self.block('8:0','platform/usb1/1-1/block/sda')
        def prepare(*_):
            node.unlink();(self.root/'run/user/1000').mkdir(parents=True)
            return {'status':'safe','operation':'boot-usb-quiesce','drives':1}
        self.assertIn('User session',self.start(prepare=prepare)['reason'])
        self.assertEqual(self.power_calls(),[])

    def test_final_report_keeps_previous_boot_when_initial_check_was_saved(self):
        usb.save_report(self.root,{'status':'previous boot'})
        usb.save_report(self.root,{'status':'checking'})
        usb.save_report(self.root,{'status':'current finished'},rotate=False)
        self.assertEqual(json.loads((self.root/usb.REPORT).read_text())['status'],'current finished')
        self.assertEqual(json.loads((self.root/usb.REPORT).with_name('usb-startup.previous.json').read_text())['status'],'previous boot')

    def test_real_cli_failure_records_current_boot_and_requests_systemd_fallback(self):
        usb.save_report(self.root,{'status':'previous boot'})
        self.write('proc/sys/kernel/random/boot_id','current-test-boot')
        self.write('proc/uptime','12.5 2.0')
        def failed_on(args,**kwargs):
            self.fake_run(args,**kwargs)
            return subprocess.CompletedProcess(args,1 if args[-1]=='1' else 0,'','simulated failure')
        with mock.patch.object(usb.os,'geteuid',return_value=0),mock.patch.object(usb.platform,'system',return_value='Linux'),mock.patch('builtins.print'):
            code=usb.main(['startup'],root=self.root,run=failed_on,sleep=lambda _:None)
        self.assertEqual(code,1);self.assertTrue((self.root/usb.PENDING).exists())
        report=json.loads((self.root/usb.REPORT).read_text())
        self.assertEqual(report['status'],'recovery_failed');self.assertEqual(report['boot_id'],'current-test-boot')
        self.assertEqual(json.loads((self.root/usb.REPORT).with_name('usb-startup.previous.json').read_text())['status'],'previous boot')


if __name__ == '__main__':
    unittest.main()
