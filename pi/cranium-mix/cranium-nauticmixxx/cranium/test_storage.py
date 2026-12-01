"""USB lifecycle against synthetic sysfs/proc; never access a real device."""
import importlib.util
from pathlib import Path
import os
import stat
import subprocess
import tempfile
import types
import unittest

spec = importlib.util.spec_from_file_location('storage_guard', Path(__file__).parent / 'pi/storage.py')
storage = importlib.util.module_from_spec(spec);spec.loader.exec_module(storage)


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name);self.calls = []
        self.write('proc/self/mountinfo', '1 0 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n')
        self.write('proc/swaps', 'Filename Type Size Used Priority\n')
        self.disk('sda', '1-1.3', 8, ['1', '2'])
        self.mount('8:1', '/media/pi/EFI');self.mount('8:2', '/media/pi/MUSIC\\040A')

    def write(self, path, text):
        p = self.root / path;p.parent.mkdir(parents=True, exist_ok=True);p.write_text(text);return p

    def disk(self, name, usb, major, parts):
        parent = self.root / 'sys/devices/platform/usb1/1-1' / usb
        parent.mkdir(parents=True, exist_ok=True);(parent/'idVendor').write_text('1234');(parent/'bDeviceClass').write_text('00')
        disk = parent / ('host-'+name) / 'block' / name;disk.mkdir(parents=True, exist_ok=True)
        (disk/'diskseq').write_text(str(major+10));(disk/'dev').write_text(f'{major}:0')
        for suffix in ['', *parts]:
            node = disk if not suffix else disk/(name+suffix);node.mkdir(exist_ok=True)
            if suffix:(node/'partition').write_text(suffix);(node/'dev').write_text(f'{major}:{suffix}')
            (node/'holders').mkdir(exist_ok=True)
            link=self.root/'sys/class/block'/(name+suffix);link.parent.mkdir(parents=True,exist_ok=True);link.symlink_to(node)

    def mount(self, dev, path, mode='ro'):
        with (self.root/'proc/self/mountinfo').open('a') as stream:stream.write(f'2 1 {dev} / {path} {mode} - exfat /dev/test {mode}\n')

    def remove_mount(self, dev):
        p=self.root/'proc/self/mountinfo';p.write_text('\n'.join(line for line in p.read_text().splitlines() if line.split()[2]!=dev)+'\n')

    def run(self, *args, **kwargs):
        # unittest uses run(result); keep its runner distinct from the fake command.
        return super().run(*args, **kwargs)

    def command(self, args, **kwargs):
        self.calls.append(args);self.assertGreater(kwargs['timeout'],0);self.assertLessEqual(kwargs['timeout'],15)
        name=args[args.index('--block-device')+1].split('/')[-1]
        if args[1]=='unmount':
            self.remove_mount((self.root/'sys/class/block'/name/'dev').read_text())
        elif args[1]=='power-off':
            disk=(self.root/'sys/class/block'/name).resolve()
            for p in (self.root/'sys/class/block').iterdir():
                if p.resolve()==disk or p.resolve().parent==disk:p.unlink()
        else:self.fail('Unexpected command')
        return subprocess.CompletedProcess(args,0,'','')

    def eject(self, command=None):
        return storage.remove(self.root,'/dev/sda2','/media/pi/MUSIC A',run=command or self.command,sleep=lambda _:None)

    def test_whole_drive_eject_unmounts_all_partitions_then_detaches(self):
        result=self.eject();self.assertEqual(result['status'],'safe')
        self.assertEqual([a[1] for a in self.calls],['unmount','unmount','power-off'])
        self.assertEqual({self.calls[0][3],self.calls[1][3]},{'/dev/sda1','/dev/sda2'})
        self.assertEqual(self.calls[-1][3],'/dev/sda')
        self.assertTrue(all('--force' not in a and '-l' not in a for a in self.calls))

    def test_busy_sibling_aborts_without_detaching_or_claiming_success(self):
        def command(args,**kwargs):
            self.calls.append(args);return subprocess.CompletedProcess(args,1,'','busy')
        with self.assertRaisesRegex(storage.Refused,'still in use'):self.eject(command)
        # A refused unmount is tried again for a few seconds; then nothing else is touched.
        self.assertEqual(len(self.calls),storage.BUSY_TRIES)
        self.assertTrue(all(a[1]=='unmount' and a[3]==self.calls[0][3] for a in self.calls))

    def test_partitions_removed_before_the_disk_is_still_a_removal(self):
        # The kernel takes a disk's partitions away before the disk itself: the wait may see that.
        def command(args,**kwargs):
            if args[1]!='power-off':return self.command(args,**kwargs)
            self.calls.append(args)
            for part in ('sda1','sda2'):(self.root/'sys/class/block'/part).unlink()
            return subprocess.CompletedProcess(args,0,'','')
        waits=[]
        def sleep(seconds):
            waits.append(seconds);(self.root/'sys/class/block/sda').unlink()
        result=storage.remove(self.root,'/dev/sda2','/media/pi/MUSIC A',run=command,sleep=sleep)
        self.assertEqual(result,{'status':'safe','operation':'eject','drives':1});self.assertEqual(waits,[.1])

    def test_a_new_drive_under_the_old_name_means_the_old_one_is_gone(self):
        def command(args,**kwargs):
            result=self.command(args,**kwargs)
            if args[1]=='power-off':self.disk('sda','1-1.4',8,['1']);(self.root/'sys/class/block/sda/diskseq').write_text('999')
            return result
        self.assertEqual(self.eject(command)['status'],'safe')

    def busy_on(self,*devices):
        """udisksctl as it answers for a drive in use: the unmount of these nodes is refused."""
        def command(args,**kwargs):
            if args[1]=='unmount' and args[3] in devices:
                self.calls.append(args);return subprocess.CompletedProcess(args,1,'','target is busy')
            return self.command(args,**kwargs)
        return command

    def lock(self,*names,value='1'):
        for name in names:self.write('sys/class/block/'+name+'/ro',value)

    def shutdown(self,command,now=1000.0,**kwargs):
        return storage.remove(self.root,shutdown=True,run=command,sleep=lambda _:None,
                              state=self.root/'run/cranium-shutdown-anyway.json',clock=lambda:now,**kwargs)

    def test_a_refused_unmount_is_tried_again_for_a_few_seconds(self):
        refusals=[2];waits=[]
        def command(args,**kwargs):
            if args[1]=='unmount' and refusals[0]:
                refusals[0]-=1;self.calls.append(args);return subprocess.CompletedProcess(args,1,'','target is busy')
            return self.command(args,**kwargs)
        result=storage.remove(self.root,'/dev/sda2','/media/pi/MUSIC A',run=command,sleep=waits.append)
        self.assertEqual(result['status'],'safe')
        self.assertEqual(waits[:2],[storage.BUSY_WAIT]*2)
        self.assertEqual([a[1] for a in self.calls],['unmount']*4+['power-off'])

    def test_a_command_that_does_not_answer_is_not_asked_again(self):
        def silent(args,**kwargs):
            self.calls.append(args);raise subprocess.TimeoutExpired(args,15)
        with self.assertRaisesRegex(storage.Refused,'did not finish'):
            storage.remove(self.root,shutdown=True,run=silent,sleep=lambda _:self.fail('No wait for a silent command'))
        self.assertEqual(len(self.calls),1)

    def test_shutdown_leaves_the_drive_the_system_runs_from_to_the_os(self):
        self.disk('sdb','1-1.4',9,['1','2'])
        self.mount('9:1','/boot/firmware','rw');self.mount('9:2','/','rw')
        result=self.shutdown(self.command)
        self.assertEqual(result,{'status':'safe','operation':'shutdown-usb','drives':1})
        self.assertEqual({a[3] for a in self.calls},{'/dev/sda1','/dev/sda2'})
        # A drive that only holds swap is the system's too.
        self.disk('sdc','1-1.5',10,['1'])
        self.write('proc/swaps','Filename Type Size Used Priority\n/dev/sdc1 partition 1 0 0\n')
        self.assertEqual(self.shutdown(self.command)['drives'],1)

    def test_eject_and_the_write_lock_still_refuse_the_drive_the_system_runs_from(self):
        self.disk('sdb','1-1.4',9,['1','2','3'])
        self.mount('9:1','/boot/firmware','rw');self.mount('9:2','/','rw');self.mount('9:3','/media/pi/ONBOARD')
        with self.assertRaisesRegex(storage.Refused,'System storage'):
            storage.remove(self.root,'/dev/sdb3','/media/pi/ONBOARD',run=self.command,sleep=lambda _:None)
        with self.assertRaisesRegex(storage.Refused,'System storage'):
            storage.set_read_only(self.root,'/dev/sdb3',opener=lambda *_:self.fail('Must not open'))
        self.assertEqual(self.calls,[])

    def test_shutdown_with_a_busy_write_protected_usb_takes_a_second_confirmation(self):
        self.lock('sda','sda1','sda2');state=self.root/'run/cranium-shutdown-anyway.json'
        with self.assertRaisesRegex(storage.Refused,'USB MUSIC A is still in use, and is write-protected. To power off anyway'):
            self.shutdown(self.busy_on('/dev/sda2'))
        # What could be unmounted was; the busy one was asked five times; nothing was powered off.
        self.assertEqual([a[3] for a in self.calls].count('/dev/sda2'),storage.BUSY_TRIES)
        self.assertEqual([a[3] for a in self.calls].count('/dev/sda1'),1)
        self.assertTrue(all(a[1]=='unmount' for a in self.calls));self.assertTrue(state.exists())
        # Confirmed again in time: the OS is left to unmount it, and the offer is used up.
        result=self.shutdown(self.busy_on('/dev/sda2'),now=1000.0+storage.ANYWAY_SECONDS)
        self.assertEqual(result,{'status':'safe','operation':'shutdown-usb','drives':1,'left_mounted':1})
        self.assertFalse(state.exists())
        with self.assertRaisesRegex(storage.Refused,'To power off anyway'):self.shutdown(self.busy_on('/dev/sda2'))

    def test_the_offer_runs_out_and_is_for_the_drives_it_named_only(self):
        self.lock('sda','sda1','sda2');state=self.root/'run/cranium-shutdown-anyway.json'
        with self.assertRaises(storage.Refused):self.shutdown(self.busy_on('/dev/sda2'))
        with self.assertRaisesRegex(storage.Refused,'To power off anyway'):
            self.shutdown(self.busy_on('/dev/sda2'),now=1000.0+storage.ANYWAY_SECONDS+1)
        # Another drive busy than the one the person was told of: told again, not passed.
        self.disk('sdb','1-1.4',9,['1']);self.mount('9:1','/media/pi/SECOND');self.lock('sdb','sdb1')
        with self.assertRaisesRegex(storage.Refused,'USB SECOND is still in use'):
            self.shutdown(self.busy_on('/dev/sdb1'),now=1000.0+storage.ANYWAY_SECONDS+2)
        # A file that is not an offer is none; and a shutdown that needs none clears it.
        for text in ['broken','[]','{"until":"soon","drives":[]}','{"until":9e9,"drives":"all"}',
                     '{"until":true,"drives":[["sdb","19"]]}','{"until":9e9,"drives":[[["sdb"],{}],["sdb"],["sdb",19]]}']:
            state.write_text(text)
            with self.assertRaisesRegex(storage.Refused,'To power off anyway'):self.shutdown(self.busy_on('/dev/sdb1'))
        self.assertEqual(self.shutdown(self.command)['status'],'safe');self.assertFalse(state.exists())

    def test_the_error_names_a_busy_drive_in_plain_characters_and_says_so_when_it_cannot_offer(self):
        self.remove_mount('8:2');self.mount('8:2','/media/pi/<b>MIX&\\040SET<b>'+'X'*40);self.lock('sda','sda1','sda2')
        with self.assertRaisesRegex(storage.Refused,'^USB bMIX SETb'+'X'*23+' is still in use, and is write-protected'):
            self.shutdown(self.busy_on('/dev/sda2'))
        # Nowhere to keep the offer: no promise is made that could not be kept.
        blocked=self.root/'run/blocked';blocked.write_text('a file, not a folder')
        with self.assertRaisesRegex(storage.Refused,'^USB is still in use or could not be safely removed. Keep it connected.$'):
            storage.remove(self.root,shutdown=True,run=self.busy_on('/dev/sda2'),sleep=lambda _:None,
                           state=blocked/'cranium-shutdown-anyway.json')

    def test_a_busy_usb_that_is_not_write_protected_always_stops_shutdown(self):
        state=self.root/'run/cranium-shutdown-anyway.json'
        def stopped_however_often():
            for _ in range(2):
                with self.assertRaisesRegex(storage.Refused,'still in use or could not be safely removed'):
                    self.shutdown(self.busy_on('/dev/sda2'))
            self.assertFalse(state.exists())
        stopped_however_often()  # No kernel flag at all.
        self.lock('sda','sda1');self.lock('sda2',value='0');stopped_however_often()  # Off on the busy partition.
        self.lock('sda2');self.lock('sda1',value='0');stopped_however_often()  # Off on its mounted sibling.
        self.lock('sda1');self.remove_mount('8:2');self.mount('8:2','/media/pi/MUSIC\\040A','rw')
        stopped_however_often()  # Locked in the kernel, but mounted writable.

    def test_eject_and_a_call_without_a_place_for_the_offer_never_leave_a_busy_drive(self):
        self.lock('sda','sda1','sda2')
        with self.assertRaisesRegex(storage.Refused,'still in use'):self.eject(self.busy_on('/dev/sda2'))
        with self.assertRaisesRegex(storage.Refused,'still in use'):
            storage.remove(self.root,shutdown=True,run=self.busy_on('/dev/sda2'),sleep=lambda _:None)
        self.assertFalse(any(a[1]=='power-off' for a in self.calls))

    def test_successful_exit_without_actual_unmount_is_failure(self):
        def command(args,**kwargs):return subprocess.CompletedProcess(args,0,'','')
        with self.assertRaisesRegex(storage.Refused,'still mounted'):self.eject(command)

    def test_system_mount_is_rejected_before_any_command(self):
        self.mount('8:1','/boot/firmware')
        with self.assertRaisesRegex(storage.Refused,'System storage'):self.eject()
        self.assertEqual(self.calls,[])

    def test_swap_and_device_mapper_holders_are_rejected(self):
        self.write('proc/swaps','Filename Type Size Used Priority\n/dev/sda1 partition 1 0 0\n')
        with self.assertRaisesRegex(storage.Refused,'used by the system'):self.eject()
        self.write('proc/swaps','Filename Type Size Used Priority\n')
        self.write('sys/class/block/sda2/holders/dm-0','holder')
        with self.assertRaisesRegex(storage.Refused,'active storage user'):self.eject()
        self.assertEqual(self.calls,[])

    def test_shutdown_unmounts_all_drives_and_never_itself_calls_poweroff(self):
        self.disk('sdb','1-1.4',9,['1']);self.mount('9:1','/media/pi/SECOND')
        result=storage.remove(self.root,shutdown=True,run=self.command)
        self.assertEqual(result,{'status':'safe','operation':'shutdown-usb','drives':2})
        self.assertEqual(len(self.calls),3);self.assertTrue(all(a[1]=='unmount' for a in self.calls))

    def test_shutdown_without_usb_is_safe_without_commands(self):
        for node in (self.root/'sys/class/block').iterdir():node.unlink()
        result=storage.remove(self.root,shutdown=True,run=self.command)
        self.assertEqual(result['drives'],0);self.assertEqual(self.calls,[])

    def test_new_usb_during_shutdown_is_not_silently_omitted(self):
        def command(args,**kwargs):
            result=self.command(args,**kwargs)
            if not (self.root/'sys/class/block/sdb').exists():self.disk('sdb','1-1.4',9,['1'])
            return result
        with self.assertRaisesRegex(storage.Refused,'connections changed'):storage.remove(self.root,shutdown=True,run=command)

    def test_reused_device_name_does_not_eject_replacement(self):
        def command(args,**kwargs):
            result=self.command(args,**kwargs);(self.root/'sys/class/block/sda/diskseq').write_text('999');return result
        with self.assertRaisesRegex(storage.Refused,'connection changed'):self.eject(command)
        self.assertEqual(len(self.calls),1)

    def test_duplicate_mounts_and_bad_paths_are_refused(self):
        self.mount('8:2','/media/pi/OTHER')
        with self.assertRaisesRegex(storage.Refused,'multiple active mount'):self.eject()
        for path in ['/','/boot','/media/pi/../..']:
            with self.assertRaises(storage.Refused):storage.remove(self.root,'/dev/sda2',path,run=self.command)
        self.assertEqual(self.calls,[])

    def test_shared_reader_refuses_single_drive_detach_but_shutdown_unmounts_all(self):
        self.disk('sdb','1-1.3',9,['1']);self.mount('9:1','/media/pi/OTHER')
        with self.assertRaisesRegex(storage.Refused,'multiple drives'):self.eject()
        self.assertEqual(self.calls,[])
        self.assertEqual(storage.remove(self.root,shutdown=True,run=self.command)['drives'],2)
        self.assertTrue(all(a[1]=='unmount' for a in self.calls))

    def test_detach_timeout_and_unconfirmed_disappearance_are_failures(self):
        def command(args,**kwargs):
            if args[1]=='power-off':raise subprocess.TimeoutExpired(args,15)
            return self.command(args,**kwargs)
        with self.assertRaisesRegex(storage.Refused,'did not finish'):self.eject(command)
        # Restore mount state for a second attempt with a dishonest success.
        self.mount('8:2','/media/pi/MUSIC\\040A')
        def no_detach(args,**kwargs):
            return subprocess.CompletedProcess(args,0,'','') if args[1]=='power-off' else self.command(args,**kwargs)
        with self.assertRaisesRegex(storage.Refused,'not confirmed'):self.eject(no_detach)

    def test_remount_during_shutdown_is_detected(self):
        def command(args,**kwargs):
            result=self.command(args,**kwargs)
            if args[3]=='/dev/sda1':self.mount('8:2','/media/pi/MUSIC\\040A')
            return result
        with self.assertRaisesRegex(storage.Refused,'still mounted'):storage.remove(self.root,shutdown=True,run=command)

    def test_write_lock_only_uses_read_descriptor_and_verifies_kernel_flag(self):
        events=[];flag=[0]
        def opener(path,mode):events.append(('open',path,mode));return 17
        def ioctl(fd,command,value,*args):
            events.append(('ioctl',command))
            if command==storage.BLKROGET:value[0]=flag[0]
            elif command==storage.BLKROSET:flag[0]=value[0]
            else:self.fail('Unexpected ioctl')
        fstat=lambda _:types.SimpleNamespace(st_mode=stat.S_IFBLK,st_rdev=os.makedev(8,2))
        self.assertEqual(storage.set_read_only(self.root,'/dev/sda2',opener,ioctl,lambda fd:events.append(('close',fd)),fstat)['status'],'locked')
        self.assertEqual(events[0][2],os.O_RDONLY|os.O_CLOEXEC);self.assertEqual(flag[0],1)
        self.assertEqual(events[-1],('close',17));events.clear()
        storage.set_read_only(self.root,'/dev/sda2',opener,ioctl,lambda _:None,fstat)
        self.assertNotIn(('ioctl',storage.BLKROSET),events)

    def test_write_lock_never_changes_a_writable_mounted_drive(self):
        self.mount('8:2','/media/pi/WRITABLE','rw')
        with self.assertRaisesRegex(storage.Refused,'mounted writable'):storage.set_read_only(self.root,'/dev/sda2',opener=lambda *_:self.fail('Must not open'))

    def test_lock_refuses_a_replaced_block_node_or_unverified_flag(self):
        def opener(*_):return 17
        with self.assertRaisesRegex(storage.Refused,'identity changed'):
            storage.set_read_only(self.root,'/dev/sda2',opener,lambda *_:None,lambda _:None,
                lambda _:types.SimpleNamespace(st_mode=stat.S_IFREG,st_rdev=0))
        with self.assertRaisesRegex(storage.Refused,'could not be verified'):
            storage.set_read_only(self.root,'/dev/sda2',opener,lambda *_:None,lambda _:None,
                lambda _:types.SimpleNamespace(st_mode=stat.S_IFBLK,st_rdev=os.makedev(8,2)))

    def test_non_usb_missing_disk_identity_and_malformed_mount_state_fail_closed(self):
        (self.root/'sys/class/block/sda/diskseq').write_text('unknown')
        with self.assertRaises(storage.Refused):self.eject()
        self.write('proc/self/mountinfo','broken\n')
        with self.assertRaises(storage.Refused):storage.remove(self.root,shutdown=True,run=self.command)
        self.assertEqual(self.calls,[])

    def test_mount_audit_checks_actual_filesystem_and_kernel_flags(self):
        spec=importlib.util.spec_from_file_location('media_audit',Path(__file__).parent/'pi/media.py')
        media=importlib.util.module_from_spec(spec);spec.loader.exec_module(media)
        for name in ['sda','sda1','sda2']:self.write('sys/class/block/'+name+'/ro','1')
        rows=media.mount_snapshot(storage,self.root)
        self.assertEqual(len(rows),2);self.assertTrue(all(r['protected'] for r in rows))
        self.write('sys/class/block/sda2/ro','0')
        rows=media.mount_snapshot(storage,self.root)
        self.assertFalse(next(r for r in rows if r['device']=='/dev/sda2')['protected'])

    def test_update_boot_guard_blocks_old_recovery_and_only_removes_owned_marker(self):
        volume=self.root/'boot';(volume/'CNUPDATE').mkdir(parents=True)
        storage.stage_boot_guard(volume,'source');marker=volume/'cranium-no-usb-recovery'
        self.assertTrue(marker.exists());storage.stage_boot_guard(volume,'replacement')
        storage.finish_boot_guard(volume);self.assertFalse(marker.exists())
        marker.write_text('developer override')
        (volume/'CNUPDATE/storage-boot-guard.json').unlink()
        storage.stage_boot_guard(volume,'source');storage.finish_boot_guard(volume)
        self.assertEqual(marker.read_text(),'developer override')

    def test_extensionless_installed_helper_loads_before_mounting(self):
        spec=importlib.util.spec_from_file_location('media_loader',Path(__file__).parent/'pi/media.py')
        media=importlib.util.module_from_spec(spec);spec.loader.exec_module(media)
        helper=self.root/'cranium-storage';helper.write_bytes((Path(__file__).parent/'pi/storage.py').read_bytes())
        self.assertTrue(callable(media.load_storage_helper(helper).remove))
        with self.assertRaises(FileNotFoundError):media.load_storage_helper(self.root/'missing')

    def test_malformed_boot_guard_metadata_keeps_protection_without_breaking_install(self):
        volume=self.root/'boot';(volume/'CNUPDATE').mkdir(parents=True)
        storage.stage_boot_guard(volume,'source');state=volume/'CNUPDATE/storage-boot-guard.json'
        for text in ['broken','[]','false']:
            state.write_text(text);storage.finish_boot_guard(volume)
            self.assertTrue((volume/'cranium-no-usb-recovery').exists())

    def test_modified_boot_guard_is_preserved(self):
        volume=self.root/'boot';(volume/'CNUPDATE').mkdir(parents=True)
        storage.stage_boot_guard(volume,'source');marker=volume/'cranium-no-usb-recovery';marker.write_text('manual change')
        storage.finish_boot_guard(volume);self.assertEqual(marker.read_text(),'manual change')

    def test_boot_preparation_locks_every_partition_then_unmounts_and_safely_detaches_all(self):
        self.disk('sdb','1-1.4',9,['1']);self.mount('9:1','/media/pi/SECOND')
        order=[]
        def lock(root,device):order.append(('lock',device))
        def command(args,**kwargs):
            self.assertLessEqual(kwargs['timeout'],4);order.append((args[1],args[3]))
            return self.command(args,**kwargs)
        result=storage.prepare_boot_power_cycle(self.root,run=command,lock=lock,sleep=lambda _:None)
        self.assertEqual(result,{'status':'safe','operation':'boot-usb-quiesce','drives':2})
        self.assertEqual({v for kind,v in order if kind=='lock'},{'/dev/sda','/dev/sda1','/dev/sda2','/dev/sdb','/dev/sdb1'})
        self.assertEqual([k for k,_ in order[:5]],['lock']*5)
        self.assertEqual([k for k,_ in order[5:]],['unmount','unmount','unmount','power-off','power-off'])

    def test_boot_preparation_refuses_unready_mass_storage_and_shared_readers(self):
        self.write('sys/bus/usb/devices/1-1.8/idVendor','1234')
        self.write('sys/bus/usb/devices/1-1.8/1-1.8:1.0/bInterfaceClass','08')
        link=self.root/'sys/bus/usb/devices/1-1.8:1.0';link.symlink_to(link.parent/'1-1.8/1-1.8:1.0')
        with self.assertRaisesRegex(storage.Refused,'enumerating'):
            storage.prepare_boot_power_cycle(self.root,run=self.command,lock=lambda *_:None,sleep=lambda _:None)
        self.assertEqual(self.calls,[])
        link.unlink();self.disk('sdb','1-1.3',9,['1'])
        with self.assertRaisesRegex(storage.Refused,'multi-drive'):
            storage.prepare_boot_power_cycle(self.root,run=self.command,lock=lambda *_:None)

    def test_boot_preparation_lock_failure_busy_eject_and_timeout_never_claim_safe(self):
        def lock(*_):raise storage.Refused('cannot lock')
        with self.assertRaisesRegex(storage.Refused,'cannot lock'):
            storage.prepare_boot_power_cycle(self.root,run=self.command,lock=lock)
        self.assertEqual(self.calls,[])
        def busy(args,**kwargs):
            self.calls.append(args);return subprocess.CompletedProcess(args,1,'','busy')
        with self.assertRaisesRegex(storage.Refused,'still in use'):
            storage.prepare_boot_power_cycle(self.root,run=busy,lock=lambda *_:None)
        self.assertTrue(all(args[1]=='unmount' for args in self.calls))
        def timeout(*args,**kwargs):raise subprocess.TimeoutExpired(args,kwargs['timeout'])
        with self.assertRaisesRegex(storage.Refused,'did not finish'):
            storage.prepare_boot_power_cycle(self.root,run=timeout,lock=lambda *_:None)

    def test_boot_preparation_rejects_unconfirmed_detach_and_new_storage(self):
        def no_detach(args,**kwargs):
            if args[1]=='power-off':return subprocess.CompletedProcess(args,0,'','')
            return self.command(args,**kwargs)
        with self.assertRaisesRegex(storage.Refused,'not confirmed'):
            storage.prepare_boot_power_cycle(self.root,run=no_detach,lock=lambda *_:None,sleep=lambda _:None)
        def replaced(args,**kwargs):
            result=self.command(args,**kwargs)
            if args[1]=='power-off':self.disk('sdb','1-1.8',9,['1'])
            return result
        with self.assertRaisesRegex(storage.Refused,'remains connected'):
            storage.prepare_boot_power_cycle(self.root,run=replaced,lock=lambda *_:None,sleep=lambda _:None)

    def test_complete_boot_path_safely_ejects_storage_before_recovering_controller(self):
        spec=importlib.util.spec_from_file_location('usb_boot_integration',Path(__file__).parent/'pi/usb.py')
        usb=importlib.util.module_from_spec(spec);spec.loader.exec_module(usb)
        self.write('proc/device-tree/model','Raspberry Pi 4 Model B Rev 1.4\0')
        mmc=self.root/'sys/devices/platform/mmc_host/mmc0/block/mmcblk0p2';mmc.mkdir(parents=True)
        blocks=self.root/'sys/dev/block';blocks.mkdir(parents=True);(blocks/'179:2').symlink_to(mmc)
        for name in ['sda','sda1','sda2']:
            node=self.root/'sys/class/block'/name;(blocks/(node/'dev').read_text()).symlink_to(node.resolve())
        def device(name,vendor,product):
            for key,value in [('idVendor',vendor),('idProduct',product)]:self.write('sys/bus/usb/devices/'+name+'/'+key,value)
        device('1-1','2109','3431');device('usb2','1d6b','0003');self.write(usb.TOOL,'synthetic tool')
        order=[]
        def command(args,**kwargs):
            if args[0]=='/usr/bin/udisksctl':
                order.append(args[1]);result=self.command(args,**kwargs)
                if args[1]=='power-off':
                    for link in blocks.glob('8:*'):link.unlink()
                return result
            if args[0]==str(self.root/usb.TOOL):
                order.append('ports-'+args[-1])
                if args[-1]=='1':device('1-1.4','2b73','0045')
            return subprocess.CompletedProcess(args,0,'','')
        def prepare(root,run,sleep):
            return storage.prepare_boot_power_cycle(root,run=run,sleep=sleep,lock=lambda *_:order.append('lock'))
        report=usb.startup(self.root,run=command,sleep=lambda _:None,prepare=prepare)
        self.assertEqual(report['status'],'controller_detected_after_power_cycle')
        self.assertEqual(report['storage_preparation']['drives'],1)
        self.assertEqual(order,['lock']*3+['unmount','unmount','power-off','ports-0','ports-1'])

    def test_installed_extensionless_boot_helper_loads_its_storage_dependency(self):
        from importlib.machinery import SourceFileLoader
        folder=self.root/'installed';folder.mkdir()
        for name in ['usb','storage']:
            (folder/('cranium-'+name)).write_bytes((Path(__file__).parent/'pi'/(name+'.py')).read_bytes())
        spec=importlib.util.spec_from_loader('installed_boot',SourceFileLoader('installed_boot',str(folder/'cranium-usb')))
        boot=importlib.util.module_from_spec(spec);spec.loader.exec_module(boot)
        for node in (self.root/'sys/class/block').iterdir():node.unlink()
        self.write('proc/self/mountinfo','1 0 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n')
        self.assertEqual(boot.prepare_storage(self.root,self.command,lambda _:None),
                         {'status':'safe','operation':'boot-usb-quiesce','drives':0})
        self.assertEqual(self.calls,[])

    def test_boot_preparation_waits_for_partition_enumeration_to_settle(self):
        locked=[];sleeps=[]
        def wait(_):
            sleeps.append(1)
            if len(sleeps)==1:
                disk=(self.root/'sys/class/block/sda').resolve();node=disk/'sda3';node.mkdir()
                (node/'partition').write_text('3');(node/'dev').write_text('8:3');(node/'holders').mkdir()
                (self.root/'sys/class/block/sda3').symlink_to(node)
        result=storage.prepare_boot_power_cycle(self.root,run=self.command,sleep=wait,lock=lambda _,device:locked.append(device))
        self.assertEqual(result['status'],'safe');self.assertGreaterEqual(len(sleeps),2)
        self.assertEqual(set(locked),{'/dev/sda','/dev/sda1','/dev/sda2','/dev/sda3'})


    def test_boot_wait_accepts_partition_removal_before_disk_disappears(self):
        waits=[]
        def command(args,**kwargs):
            if args[1]=='power-off':
                for name in ['sda1','sda2']:(self.root/'sys/class/block'/name).unlink()
                return subprocess.CompletedProcess(args,0,'','')
            return self.command(args,**kwargs)
        def wait(seconds):
            if seconds==.1:
                waits.append(seconds);(self.root/'sys/class/block/sda').unlink()
        result=storage.prepare_boot_power_cycle(self.root,run=command,sleep=wait,lock=lambda *_:None)
        self.assertEqual(result['status'],'safe');self.assertEqual(waits,[.1])

    def test_boot_never_uses_manual_shutdown_anyway_offer_for_busy_usb(self):
        self.lock('sda','sda1','sda2')
        storage.offer_anyway(self.root/'run/cranium-shutdown-anyway.json',[storage.drive(self.root,'/dev/sda')],storage.time.time)
        with self.assertRaisesRegex(storage.Refused,'still in use'):
            storage.prepare_boot_power_cycle(self.root,run=self.busy_on('/dev/sda2'),sleep=lambda _:None,lock=lambda *_:None)
        self.assertTrue(all(args[1]=='unmount' for args in self.calls))


if __name__=='__main__':unittest.main()
