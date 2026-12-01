#!/usr/bin/python3
"""Write-protected USB inputs and verified whole-drive removal. Never repairs a disk."""
import argparse
import array
import fcntl
import json
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

DEVICE = re.compile(r'^/dev/(sd[a-z]+(?:[0-9]+)?)$')
DISK = re.compile(r'^sd[a-z]+$')
RULE = b'''# Lock USB storage before UDisks sees the completed udev event.
ACTION=="add|change", SUBSYSTEM=="block", ENV{ID_BUS}=="usb", ENV{CRANIUM_USB_LOCKED}=""
ACTION=="add|change", SUBSYSTEM=="block", ENV{ID_BUS}=="usb", PROGRAM="/usr/bin/python3 /usr/local/bin/cranium-storage udev /dev/%k", RESULT=="locked", ENV{CRANIUM_USB_LOCKED}="1"
ACTION=="add|change", SUBSYSTEM=="block", ENV{ID_BUS}=="usb", ENV{CRANIUM_USB_LOCKED}!="1", ENV{UDISKS_IGNORE}="1"
'''
BLKROSET, BLKROGET = 0x125d, 0x125e  # Linux include/uapi/linux/fs.h.


class Refused(RuntimeError):
    pass


def read(path):
    return path.read_text().strip()


def mounts(root):
    rows = []
    for line in (root / 'proc/self/mountinfo').read_text().splitlines():
        fields = line.split()
        if len(fields) < 10 or '-' not in fields:
            raise Refused('Cannot verify mounted storage. Keep the USB connected.')
        decode = lambda s: re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), s)
        rows.append({'dev': fields[2], 'path': decode(fields[4]),
                     'options': fields[5].split(',')})
    if not rows:
        raise Refused('Cannot verify mounted storage. Keep the USB connected.')
    return rows


def drive(root, device):
    match = DEVICE.fullmatch(device) if isinstance(device, str) else None
    if not match:
        raise Refused('Select a USB storage device.')
    node = root / 'sys/class/block' / match[1]
    path = node.resolve(strict=True)
    if not path.is_relative_to((root / 'sys/devices').resolve()):
        raise Refused('Storage identity is unavailable.')
    disk = path.parent.name if (path / 'partition').exists() else path.name
    if not DISK.fullmatch(disk):
        raise Refused('This device is not removable USB storage.')
    diskpath = (root / 'sys/class/block' / disk).resolve(strict=True)
    usb = next((p for p in diskpath.parents if (p / 'idVendor').is_file()), None)
    if usb is None or ((usb / 'bDeviceClass').is_file() and read(usb / 'bDeviceClass') == '09'):
        raise Refused('This device is not a USB storage drive.')
    seq = read(diskpath / 'diskseq')
    if not seq.isdecimal():
        raise Refused('Cannot verify the USB connection identity.')
    nodes = {}
    for candidate in (root / 'sys/class/block').iterdir():
        resolved = candidate.resolve(strict=True)
        if resolved == diskpath or (resolved.parent == diskpath and (resolved / 'partition').is_file()):
            number = read(resolved / 'dev')
            if not re.fullmatch(r'\d+:\d+', number):
                raise Refused('Invalid block-device identity.')
            nodes[candidate.name] = number
    if match[1] not in nodes or disk not in nodes:
        raise Refused('USB connection changed. Select it again.')
    return {'disk': disk, 'sequence': seq, 'sysfs': str(diskpath),
            'usb': str(usb), 'nodes': nodes}


def same(root, expected, check_nodes=True):
    current = drive(root, '/dev/' + expected['disk'])
    keys = ('sequence', 'sysfs', 'usb', 'nodes') if check_nodes else ('sequence', 'sysfs', 'usb')
    if any(current[k] != expected[k] for k in keys):
        raise Refused('USB connection changed. Keep the newly connected drive in place.')
    return current


def related_mounts(root, target):
    numbers = set(target['nodes'].values())
    return [m for m in mounts(root) if m['dev'] in numbers]


def protect_system(root, target):
    mounted = related_mounts(root, target)
    if any(m['path'] == '/' or m['path'] == '/boot' or m['path'].startswith('/boot/')
           for m in mounted):
        raise Refused('System storage cannot be removed or write-locked.')
    swap = (root / 'proc/swaps').read_text().splitlines()
    for line in swap[1:]:
        source = line.split()[0]
        if source in ['/dev/' + n for n in target['nodes']] or any(
                source.startswith(m['path'].rstrip('/') + '/') for m in mounted):
            raise Refused('This drive is used by the system. Keep it connected.')
    for name in target['nodes']:
        holders = root / 'sys/class/block' / name / 'holders'
        if holders.is_dir() and any(holders.iterdir()):
            raise Refused('This drive has another active storage user. Keep it connected.')
    return mounted


def system_drive(root, target):
    """Whether the system itself runs from this drive: its root, boot files or swap."""
    mounted = related_mounts(root, target)
    if any(m['path'] == '/' or m['path'] == '/boot' or m['path'].startswith('/boot/')
           for m in mounted):
        return True
    devices = ['/dev/' + n for n in target['nodes']]
    for line in (root / 'proc/swaps').read_text().splitlines()[1:]:
        source = line.split()[0]
        if source in devices or any(source.startswith(m['path'].rstrip('/') + '/') for m in mounted):
            return True
    return False


def write_protected(root, target):
    """Every mount of this drive is read-only, and so is each mounted node in the kernel."""
    for entry in related_mounts(root, target):
        name = next(n for n, number in target['nodes'].items() if number == entry['dev'])
        try:
            kernel = read(root / 'sys/class/block' / name / 'ro') == '1'
        except OSError:
            kernel = False
        if 'ro' not in entry['options'] or not kernel:
            return False
    return True


def usb_drives(root):
    targets = []
    for node in sorted((root / 'sys/class/block').iterdir()):
        if not DISK.fullmatch(node.name):
            continue
        try:
            target = drive(root, '/dev/' + node.name)
        except Refused as error:
            if 'not a USB storage' in str(error):
                continue
            raise
        targets.append(target)
    return targets


def set_read_only(root, device, opener=os.open, ioctl=fcntl.ioctl, closer=os.close, fstat=os.fstat):
    target = drive(root, device)
    if any('rw' in m['options'] for m in protect_system(root, target)):
        raise Refused('USB is mounted writable. Safely remove and reconnect it to enable protection.')
    same(root, target, check_nodes=False)
    descriptor = opener(str(root / device.lstrip('/')), os.O_RDONLY | os.O_CLOEXEC)
    try:
        value = fstat(descriptor)
        expected = target['nodes'][Path(device).name]
        if not stat.S_ISBLK(value.st_mode) or f'{os.major(value.st_rdev)}:{os.minor(value.st_rdev)}' != expected:
            raise Refused('Block-device identity changed; write protection was not applied.')
        flag = array.array('i', [0]);ioctl(descriptor, BLKROGET, flag, True)
        if not flag[0]:
            ioctl(descriptor, BLKROSET, array.array('i', [1]))
        flag[0] = 0;ioctl(descriptor, BLKROGET, flag, True)
        if flag[0] != 1:
            raise Refused('Kernel write protection could not be verified.')
        same(root, target, check_nodes=False)
    finally:
        closer(descriptor)
    return {'status': 'locked', 'device': device, 'disk_sequence': target['sequence']}


# A file closed a moment ago can still hold an unmount up: a refused one is tried again
# for a few seconds. A command that does not answer at all is not.
BUSY_TRIES, BUSY_WAIT = 5, 1
# How long the offer to shut down with a busy, write-protected USB stands.
ANYWAY_SECONDS = 60


class Busy(Refused):
    """An unmount that UDisks refused: the drive is still in use."""


def execute(args, run, sleep=None, tries=1):
    for attempt in range(tries):
        try:
            result = run(args, capture_output=True, text=True, timeout=15, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise Refused('USB removal did not finish. Keep it connected and try again.') from error
        if not result.returncode:
            return
        if attempt + 1 < tries:
            sleep(BUSY_WAIT)
    detail = (result.stderr or result.stdout).strip()[-220:]
    raise (Busy if tries > 1 else Refused)('USB is still in use or could not be safely removed. ' + detail)


def anyway_offered(state, busy, clock):
    """Whether the person was told of exactly these busy drives, and confirmed shutdown again in time."""
    try:
        offer = json.loads(state.read_text())
        state.unlink()
    except (OSError, ValueError):
        return False
    if not (isinstance(offer, dict) and isinstance(offer.get('until'), (int, float)) and
            not isinstance(offer['until'], bool) and isinstance(offer.get('drives'), list)):
        return False
    told = {(d[0], d[1]) for d in offer['drives']
            if isinstance(d, list) and len(d) == 2 and all(isinstance(part, str) for part in d)}
    return clock() <= offer['until'] and {(t['disk'], t['sequence']) for t in busy} <= told


def offer_anyway(state, busy, clock):
    state.parent.mkdir(parents=True, exist_ok=True)
    state.write_text(json.dumps({'until': clock() + ANYWAY_SECONDS,
                                 'drives': [[t['disk'], t['sequence']] for t in busy]}) + '\n')


def remove(root, device=None, mount=None, shutdown=False, run=subprocess.run,
           progress=lambda _: None, sleep=time.sleep, state=None, clock=time.time):
    busy = []
    if shutdown:
        # The drive the system itself runs from is the OS's to unmount, as it powers off.
        targets = [t for t in usb_drives(root) if not system_drive(root, t)]
    else:
        if not mount or not (mount.startswith('/media/') or mount.startswith('/run/media/')):
            raise Refused('Select a mounted music USB first.')
        selected = drive(root, device)
        if not any(m['path'] == mount and m['dev'] == selected['nodes'][Path(device).name]
                   for m in mounts(root)):
            raise Refused('USB changed; select it again.')
        targets = [selected]
        if sum(t['usb'] == selected['usb'] for t in usb_drives(root)) != 1:
            raise Refused('This reader contains multiple drives. Use System Shut Down to remove it safely.')
    # Validate every target before unmounting even the first one.
    for target in targets:
        protect_system(root, target)
    for index, target in enumerate(targets):
        same(root, target)
        mounted = protect_system(root, target)
        # A bind/duplicate mount is refused rather than unmounting the wrong path.
        if len({m['dev'] for m in mounted}) != len(mounted):
            raise Refused('A USB has multiple active mount points. Close its users and try again.')
        for entry in sorted(mounted, key=lambda m: len(m['path']), reverse=True):
            same(root, target)
            name = next(n for n, number in target['nodes'].items() if number == entry['dev'])
            progress(f'Safely unmounting USB {index+1} of {len(targets)}… keep it connected.')
            try:
                execute(['/usr/bin/udisksctl', 'unmount', '--block-device', '/dev/' + name,
                         '--no-user-interaction'], run, sleep, BUSY_TRIES)
            except Busy:
                same(root, target)
                # Shutdown only, and only a drive nothing can write to: the OS unmounts it
                # as it powers off, if the person confirms that once more.
                if not shutdown or state is None or not write_protected(root, target):
                    raise
                if not busy or busy[-1]['disk'] != target['disk']:
                    busy.append({**target, 'labels': []})
                # The name is the drive's own label: plain characters only, and not many.
                busy[-1]['labels'].append(re.sub(r'[^\w .-]', '', Path(entry['path']).name)[:32] or name)
                continue
            same(root, target)
            if any(m['dev'] == entry['dev'] for m in mounts(root)):
                raise Refused('USB is still mounted. Keep it connected.')
        if busy and busy[-1]['disk'] == target['disk']:
            continue
        if related_mounts(root, target):
            raise Refused('Another USB partition is still mounted. Keep it connected.')
        if not shutdown:
            progress('Finishing USB removal… keep it connected.')
            same(root, target)
            execute(['/usr/bin/udisksctl', 'power-off', '--block-device', '/dev/' + target['disk'],
                     '--no-user-interaction'], run)
            # UDisks success alone is not enough: wait for this disk to disappear.
            for _ in range(30):
                node = root / 'sys/class/block' / target['disk']
                # The kernel removes a disk's partitions before the disk, so only the disk's
                # own sequence says whether this drive is still there. A new drive under the
                # old name means the old one is gone.
                try:
                    if read(node / 'diskseq') != target['sequence']:
                        break
                except FileNotFoundError:
                    break
                sleep(.1)
            else:
                raise Refused('USB removal is not confirmed. Keep it connected.')
    if shutdown:
        # Re-scan: newly inserted/mounted USBs must not be omitted from shutdown.
        current = [t for t in usb_drives(root) if not system_drive(root, t)]
        if {(t['disk'], t['sequence']) for t in current} != {(t['disk'], t['sequence']) for t in targets}:
            raise Refused('USB connections changed during shutdown. Please try again.')
        left = {t['disk'] for t in busy}
        for target in current:
            same(root, target)
            if target['disk'] in left:
                if not write_protected(root, target):
                    raise Refused('A busy USB is no longer write-protected. Shutdown was stopped; keep power connected.')
            elif protect_system(root, target):
                raise Refused('A USB mounted again. Shutdown was stopped; keep power connected.')
        if busy and not anyway_offered(state, busy, clock):
            try:
                offer_anyway(state, busy, clock)
            except OSError as error:
                raise Refused('USB is still in use or could not be safely removed. Keep it connected.') from error
            names = ', '.join(label for t in busy for label in t['labels'])
            raise Refused(f'USB {names} is still in use, and is write-protected. To power off anyway, '
                          f'confirm SHUT DOWN again within {ANYWAY_SECONDS} seconds; keep the USB connected.')
    result = {'status': 'safe', 'operation': 'shutdown-usb' if shutdown else 'eject',
              'drives': len(targets)}
    if shutdown and state is not None and not busy:
        state.unlink(missing_ok=True)
    if busy:
        # Still mounted read-only, by the person's word: the OS unmounts them as it powers off.
        result['left_mounted'] = len(busy)
    return result


def log_event(value, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > 1_000_000:
        path.replace(path.with_suffix('.previous.jsonl'))
    descriptor = os.open(path, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_CLOEXEC, 0o600)
    with os.fdopen(descriptor, 'a') as stream:
        stream.write(json.dumps({'time': time.time(), **value}) + '\n')


def mass_storage_devices(root):
    """Include interfaces that exist before their block disks are ready."""
    devices = set()
    for interface in (root / 'sys/bus/usb/devices').glob('*'):
        kind = interface / 'bInterfaceClass'
        if not kind.exists() or read(kind).lower() != '08':
            continue
        parent = next((p for p in interface.resolve(strict=True).parents
                       if (p / 'idVendor').is_file()), None)
        if parent is None:
            raise Refused('USB storage identity is not ready. Startup reset was stopped.')
        devices.add(str(parent))
    return devices


def prepare_boot_power_cycle(root, run=subprocess.run, sleep=time.sleep,
                             lock=set_read_only, clock=time.monotonic):
    """Boot-only caller must exclude sessions/apps first. Never switch USB power.

    Lock, normally unmount, flush/detach every music drive through UDisks,
    then verify no USB storage remains visible. Only the boot supervisor may
    subsequently power-cycle the shared ports. A failed step is never safe.
    """
    deadline = clock() + 15
    def bounded_run(args, **kwargs):
        remaining = deadline - clock()
        if remaining <= 0:
            raise Refused('USB preparation timed out. Startup reset was stopped.')
        kwargs['timeout'] = min(4, remaining)
        return run(args, **kwargs)
    previous = None
    for _ in range(12):
        targets = usb_drives(root)
        unready = mass_storage_devices(root) - {t['usb'] for t in targets}
        snapshot = [(t['disk'], t['sequence'], sorted(t['nodes'].items())) for t in targets]
        if not unready and snapshot == previous:
            break
        previous = None if unready else snapshot
        sleep(.25)
    else:
        raise Refused('USB storage is still enumerating. Startup reset was stopped.')
    # A shared reader needs all-LUN coordination. Refuse instead of guessing.
    if len({t['usb'] for t in targets}) != len(targets):
        raise Refused('A multi-drive reader is attached. Startup reset was stopped.')
    for target in targets:
        protect_system(root, target)
    for target in targets:
        for name in sorted(target['nodes']):
            same(root, target)
            lock(root, '/dev/' + name)
    # The normal shutdown stage already validates identity, unmounts every
    # partition without force, and refuses new/remounted devices.
    remove(root, shutdown=True, run=bounded_run, sleep=sleep, state=None)
    if mass_storage_devices(root) - {t['usb'] for t in targets}:
        raise Refused('USB connections changed. Startup reset was stopped.')
    for target in targets:
        same(root, target)
        if protect_system(root, target):
            raise Refused('USB mounted again. Startup reset was stopped.')
        execute(['/usr/bin/udisksctl', 'power-off', '--block-device',
                 '/dev/' + target['disk'], '--no-user-interaction'], bounded_run)
        for _ in range(30):
            present = (root / 'sys/class/block' / target['disk']).exists()
            if not present and target['usb'] not in mass_storage_devices(root):
                break
            if present:
                same(root, target, check_nodes=False)
            sleep(.1)
        else:
            raise Refused('USB safe removal is not confirmed. Startup reset was stopped.')
    if usb_drives(root) or mass_storage_devices(root):
        raise Refused('USB storage remains connected. Startup reset was stopped.')
    return {'status': 'safe', 'operation': 'boot-usb-quiesce', 'drives': len(targets)}


def stage_boot_guard(volume, source):
    """The OLD boot recovery recognizes this marker, before the update runs."""
    marker=volume/'cranium-no-usb-recovery';state=volume/'CNUPDATE/storage-boot-guard.json'
    if marker.exists():
        # A user-owned override must never be removed by the installer.
        if not state.exists():state.write_text(json.dumps({'created':False})+'\n')
        return
    data=('CRANIUM USB protection update '+source+'\n').encode()
    with marker.open('xb') as stream:
        stream.write(data);stream.flush();os.fsync(stream.fileno())
    state.write_text(json.dumps({'created':True,'sha256':hashlib.sha256(data).hexdigest()})+'\n')


def finish_boot_guard(volume):
    marker=volume/'cranium-no-usb-recovery';state=volume/'CNUPDATE/storage-boot-guard.json'
    if not state.exists():return
    try:metadata=json.loads(state.read_text())
    except (OSError,ValueError):return
    if not isinstance(metadata,dict):return
    if metadata.get('created') and marker.is_file() and hashlib.sha256(marker.read_bytes()).hexdigest()==metadata.get('sha256'):
        marker.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['udev', 'eject', 'shutdown-usb'])
    parser.add_argument('device', nargs='?')
    parser.add_argument('--mount')
    args = parser.parse_args()
    if sys.platform != 'linux':
        parser.error('USB lifecycle operations run on the CRANIUM device only.')
    try:
        if args.action == 'udev':
            if os.geteuid() != 0:
                raise Refused('Kernel write protection requires the device service.')
            result = set_read_only(Path('/'), args.device)
            print('locked', flush=True)
        else:
            def progress(message):
                print(json.dumps({'status': 'progress', 'message': message}), flush=True)
            runtime = os.environ.get('XDG_RUNTIME_DIR') or '/run/user/%d' % os.getuid()
            result = remove(Path('/'), args.device, args.mount,
                            shutdown=args.action == 'shutdown-usb', progress=progress,
                            state=Path(runtime) / 'cranium-shutdown-anyway.json')
            print(json.dumps(result), flush=True)
        code = 0
    except (OSError, ValueError, Refused) as error:
        result = {'status': 'error', 'operation': args.action, 'message': str(error)}
        print(json.dumps(result), file=sys.stderr if args.action == 'udev' else sys.stdout, flush=True)
        code = 1
    try:
        if args.action == 'udev':
            log_event(result, Path('/var/lib/cranium/usb-guard.jsonl'))
        else:
            log_event(result, Path.home() / '.local/state/cranium/usb-lifecycle.jsonl')
    except OSError:
        pass
    raise SystemExit(code)


if __name__ == '__main__':
    main()
