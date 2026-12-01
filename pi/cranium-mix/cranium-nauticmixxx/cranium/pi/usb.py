#!/usr/bin/python3
"""Boot-only USB recovery for the Pi 4 CRANIUM prototype.

Pi 4 USB power is ganged. Never cycle it after user login or while a DJ app is
running. Attached storage must first be protected and safely detached by UDisks.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import time

APP = 'opt/cranium/nauticmixxx'
TOOL = APP + '/libexec/nauticmixxx/uhubctl'
REPORT = 'boot/firmware/CNUPDATE/usb-startup.json'
PENDING = 'run/cranium-usb-power-pending'
SERVICE = b'''[Unit]
Description=CRANIUM controller USB startup
DefaultDependencies=no
Wants=systemd-udev-trigger.service udisks2.service
After=local-fs.target systemd-udev-trigger.service udisks2.service
Before=display-manager.service lightdm.service shutdown.target
Conflicts=shutdown.target
ConditionPathExists=/opt/cranium/nauticmixxx/libexec/nauticmixxx/uhubctl

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/bin/cranium-usb startup
ExecStopPost=/usr/bin/python3 /usr/local/bin/cranium-usb ensure-on
TimeoutStartSec=60
TimeoutStopSec=8
RemainAfterExit=yes
'''
DROPIN = b'# Recovery now runs after UDisks, not before sysinit.\n'
DISPLAY_DROPIN = b'[Unit]\nWants=cranium-usb-startup.service\nAfter=cranium-usb-startup.service\n'


def text(path):
    try:
        with path.open() as stream:
            return stream.read(4096).strip().strip('\0')
    except OSError:
        return ''


def devices(root):
    found = []
    for path in sorted((root / 'sys/bus/usb/devices').glob('*')):
        vendor = text(path / 'idVendor')
        if vendor:
            found.append({'path': path.name, 'vendor': vendor.lower(),
                          'product_id': text(path / 'idProduct').lower(),
                          'product': text(path / 'product')})
    return found


def flx4_present(found):
    return any(d['vendor'] == '2b73' and
               ('FLX4' in d['product'].upper() or d['product_id'] == '0045') for d in found)


def storage_refusal(root):
    try:
        lines = (root / 'proc/self/mountinfo').read_text().splitlines()
        entries = [line.split() for line in lines]
        if not entries or any(len(fields) < 7 for fields in entries):
            return 'Mount state unavailable.'
        mounted_root = next(fields for fields in entries if fields[4] == '/')
        root_device = (root / 'sys/dev/block' / mounted_root[2]).resolve(strict=True)
        if 'mmc_host' not in root_device.parts:
            return 'Recovery requires a verified internal SD root filesystem.'
        for fields in entries:
            if fields[2].startswith('0:'):
                continue
            device = (root / 'sys/dev/block' / fields[2]).resolve(strict=True)
            if any(re.fullmatch(r'usb\d+', part) for part in device.parts):
                return 'USB storage is mounted; power recovery skipped.'
        # USB power is ganged: an unmounted flash drive is still a drive.
        # Never bounce its power as a side effect of controller recovery.
        for path in (root / 'sys/dev/block').iterdir():
            device = path.resolve(strict=True)
            if any(re.fullmatch(r'usb\d+', part) for part in device.parts):
                return 'USB storage is attached; shared power recovery skipped.'
        return ''
    except (OSError, StopIteration, ValueError):
        return 'Cannot verify mounted block devices; power recovery skipped.'


def execute(root, args, run):
    env = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin',
           'LD_LIBRARY_PATH': str(root / APP / 'lib/cranium')}
    try:
        result = run(args, capture_output=True, text=True, timeout=3, check=False, env=env)
        return {'code': result.returncode, 'text': (result.stdout + result.stderr)[-3000:]}
    except (OSError, subprocess.TimeoutExpired) as error:
        return {'code': -1, 'text': str(error)}


def ensure_on(root=Path('/'), run=subprocess.run):
    pending = root / PENDING
    if not pending.exists():
        return {'status': 'no_pending_power_change'}
    location = text(pending)
    if ('Raspberry Pi 4 Model B' not in text(root / 'proc/device-tree/model') or
            not re.fullmatch(r'\d{1,3}', location)):
        return {'status': 'invalid_recovery_state'}
    result = execute(root, [str(root / TOOL), '-l', location, '-a', '1'], run)
    if result['code'] == 0:
        pending.unlink(missing_ok=True)
    return {'status': 'power_on' if result['code'] == 0 else 'power_on_failed', 'command': result}


def storage_blocked(root):
    refusal = storage_refusal(root)
    if refusal:
        return refusal
    if any(text(p / 'bInterfaceClass').lower() == '08'
           for p in (root / 'sys/bus/usb/devices').glob('*')):
        return 'USB mass storage is attached; shared power recovery skipped.'
    return ''


def prepare_storage(root, run, sleep):
    # Installed helpers have no .py suffix, so use an explicit source loader.
    from importlib.machinery import SourceFileLoader
    helper = Path(__file__).with_name('cranium-storage')
    if not helper.exists():
        helper = Path(__file__).with_name('storage.py')
    spec = importlib.util.spec_from_loader('boot_storage', SourceFileLoader('boot_storage', str(helper)))
    storage = importlib.util.module_from_spec(spec);spec.loader.exec_module(storage)
    try:
        return storage.prepare_boot_power_cycle(root, run=run, sleep=sleep)
    except (OSError, ValueError, storage.Refused) as error:
        return {'status': 'error', 'message': str(error)}


def active_session(root):
    return (any(p.name.isdigit() and int(p.name) >= 1000 for p in (root / 'run/user').glob('*'))
            or any(text(p).lower() in ('nauticmixxx', 'mixxx', 'bitedj')
                   for p in (root / 'proc').glob('[0-9]*/comm')))


def startup(root=Path('/'), run=subprocess.run, sleep=time.sleep, prepare=prepare_storage):
    report = {'format': 1, 'operation': 'boot_usb_recovery', 'actions': [], 'before': devices(root)}
    if 'Raspberry Pi 4 Model B' not in text(root / 'proc/device-tree/model'):
        return {**report, 'status': 'skipped', 'reason': 'Unsupported board.'}
    if (root / 'boot/firmware/cranium-no-usb-recovery').exists():
        return {**report, 'status': 'skipped', 'reason': 'Developer recovery override.'}
    marker = root / 'run/cranium-usb-checked'
    marker.parent.mkdir(parents=True, exist_ok=True)
    try:
        with marker.open('x') as stream:
            stream.write('Checked once this boot.\n')
    except FileExistsError:
        return {**report, 'status': 'already_checked'}

    # A visible controller is never power-cycled. Prepare the ALSA sequencer.
    if flx4_present(report['before']):
        report['actions'].append(execute(root, ['/sbin/modprobe', 'snd-seq-midi'], run))
        return {**report, 'status': 'controller_already_present'}
    if any(path.name.isdigit() and int(path.name) >= 1000
           for path in (root / 'run/user').glob('*')):
        return {**report, 'status': 'skipped', 'reason': 'User session already started.'}
    for comm in (root / 'proc').glob('[0-9]*/comm'):
        if text(comm).lower() in ('nauticmixxx', 'mixxx', 'bitedj'):
            return {**report, 'status': 'skipped', 'reason': 'DJ application is running.'}
    refusal = storage_blocked(root)
    if refusal and not refusal.startswith(('USB storage', 'USB mass storage')):
        return {**report, 'status': 'skipped', 'reason': refusal}
    found = report['before']
    hubs = [d for d in found if d['vendor'] == '2109' and d['product_id'] == '3431']
    roots = [d for d in found if d['vendor'] == '1d6b' and d['product_id'] == '0003'
             and re.fullmatch(r'usb\d{1,3}', d['path'])]
    if len(hubs) != 1 or len(roots) != 1 or not (root / TOOL).is_file():
        return {**report, 'status': 'skipped', 'reason': 'Expected Pi 4 hub or recovery tool unavailable.'}
    # Brief natural-enumeration grace, still before any graphical login.
    for _ in range(8):
        sleep(.25)
        if flx4_present(devices(root)):
            report['actions'].append(execute(root, ['/sbin/modprobe', 'snd-seq-midi'], run))
            return {**report, 'status': 'controller_appeared_before_recovery'}
    refusal = storage_blocked(root)
    if refusal:
        if not refusal.startswith(('USB storage', 'USB mass storage')):
            return {**report, 'status': 'skipped', 'reason': refusal}
        prepared = prepare(root, run, sleep)
        report['storage_preparation'] = prepared
        if prepared.get('status') != 'safe' or prepared.get('operation') != 'boot-usb-quiesce':
            return {**report, 'status': 'skipped', 'reason': refusal + ' Safe removal was not confirmed.'}
        # A claimed success must agree with fresh kernel state. New or early
        # storage interfaces still block power switching.
        remaining = storage_blocked(root)
        if remaining:
            return {**report, 'status': 'skipped', 'reason': remaining}
    if active_session(root):
        return {**report, 'status': 'skipped', 'reason': 'User session or DJ application started; power recovery skipped.'}
    location = roots[0]['path'][3:]
    pending = root / PENDING
    pending.write_text(location + '\n')
    pending.chmod(0o600)
    try:
        off = execute(root, [str(root / TOOL), '-l', location, '-a', '0'], run)
        report['actions'].append({'power_off': off})
        if off['code'] == 0:
            sleep(3) # Allow the controller to discharge, rather than a brief dip.
    finally:
        # Also attempted by systemd ExecStopPost if this process is interrupted.
        restored = ensure_on(root, run)
        report['actions'].append(restored)
    if restored['status'] != 'power_on' or off['code'] != 0:
        return {**report, 'status': 'recovery_failed'}
    report['actions'].append(execute(root, ['/sbin/modprobe', 'snd-seq-midi'], run))
    report['actions'].append(execute(root, ['/usr/bin/udevadm', 'settle', '--timeout=3'], run))
    for _ in range(32):
        report['after'] = devices(root)
        if flx4_present(report['after']):
            return {**report, 'status': 'controller_detected_after_power_cycle'}
        sleep(.25)
    return {**report, 'status': 'controller_still_absent_after_power_cycle'}


def save_report(root, report, rotate=True):
    target = root / REPORT
    target.parent.mkdir(parents=True, exist_ok=True)
    previous = target.with_name('usb-startup.previous.json')
    if rotate and target.exists():
        previous.write_bytes(target.read_bytes())
    temporary = target.with_suffix('.new')
    with temporary.open('w') as stream:
        json.dump(report, stream, indent=2);stream.write('\n');stream.flush();os.fsync(stream.fileno())
    temporary.replace(target)


def main(argv=None, root=Path('/'), run=subprocess.run, sleep=time.sleep):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['startup', 'ensure-on'])
    args = parser.parse_args(argv)
    if os.geteuid() != 0 or platform.system() != 'Linux':
        raise SystemExit('Run only on the Pi as root.')
    first_check = args.action == 'startup' and not (root / 'run/cranium-usb-checked').exists()
    context = {'boot_id': text(root / 'proc/sys/kernel/random/boot_id'),
               'started_uptime': text(root / 'proc/uptime').split(' ')[0]}
    if first_check:
        # A service timeout must leave evidence for THIS boot, not an old result.
        save_report(root, {**context, 'status': 'checking', 'operation': 'boot_usb_recovery'})
    try:
        result = startup(root, run=run, sleep=sleep) if args.action == 'startup' else ensure_on(root, run=run)
    except Exception as error:
        result = {'status': 'failed', 'message': str(error)}
    if first_check and result['status'] != 'already_checked':
        save_report(root, {**context, **result}, rotate=False)
    print(json.dumps(result))
    # Mark failed power work as failed so systemd runs ExecStopPost now,
    # rather than retaining a successful oneshot until the next shutdown.
    return 1 if result['status'] in ('failed', 'recovery_failed', 'power_on_failed') else 0


if __name__ == '__main__':
    raise SystemExit(main())
