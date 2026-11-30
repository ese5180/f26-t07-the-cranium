#!/usr/bin/env python3
"""Copy bounded, read-only runtime evidence to an explicit local directory.

Run on the Pi. Does not install software, repair filesystems, access music USBs,
or change app/profile settings. Only the chosen output directory is written.
"""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess


FILES = (
    '/home/pi/.local/state/cranium/nauticmixxx.log',
    '/home/pi/.local/state/cranium/startup-performance.json',
    '/home/pi/.local/state/cranium/performance.json',
    '/home/pi/.local/state/cranium/media.log',
    '/home/pi/.cranium-nauticmixxx/mixxx.log',
    '/home/pi/.cranium-nauticmixxx/mixxx.log.1',
    '/home/pi/.cranium-nauticmixxx/mixxx.cfg',
    '/var/log/syslog', '/var/log/kern.log',
    '/proc/uptime', '/proc/meminfo', '/proc/version',
    '/proc/sys/kernel/random/boot_id', '/proc/sys/kernel/core_pattern',
    '/sys/class/thermal/thermal_zone0/temp',
    '/boot/firmware/CNUPDATE/install-result.json',
    '/boot/firmware/CNUPDATE/manifest.json',
)
COMMANDS = {
    'boots': ['journalctl', '--list-boots', '--no-pager'],
    'previous-boot': ['journalctl', '-b', '-1', '-n', '2500', '--no-pager', '-o', 'short-monotonic'],
    'current-boot': ['journalctl', '-b', '0', '-n', '1000', '--no-pager', '-o', 'short-monotonic'],
    'previous-kernel': ['journalctl', '-k', '-b', '-1', '-n', '500', '--no-pager'],
    'previous-warnings': ['journalctl', '-b', '-1', '-p', 'warning', '-n', '500', '--no-pager'],
    'app-journal': ['journalctl', '_COMM=NauticMixxx', '-n', '500', '--no-pager'],
    'coredump-list': ['coredumpctl', '--no-pager', 'list'],
    'latest-coredump': ['coredumpctl', '--no-pager', '-1', 'info'],
    'throttling': ['vcgencmd', 'get_throttled'],
}
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_COMMAND_BYTES = 1024 * 1024


def collect(output, root=Path('/'), run=subprocess.run):
    output = Path(output)
    # A new directory prevents replacing earlier evidence or following a link.
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    report = {'diagnostic_only': True, 'application_changed': False,
              'captured_utc': datetime.now(timezone.utc).isoformat(),
              'files': {}, 'commands': {}}
    for name in FILES:
        source = root / name.lstrip('/')
        try:
            if source.is_symlink():
                raise OSError('Symbolic link skipped')
            with source.open('rb') as stream:
                # procfs reports size zero, so seek only ordinary non-proc files.
                if not name.startswith(('/proc/', '/sys/')):
                    stream.seek(0, 2)
                    stream.seek(max(0, stream.tell() - MAX_FILE_BYTES))
                limit = min(MAX_FILE_BYTES, 4096) if name.startswith(('/proc/', '/sys/')) else MAX_FILE_BYTES
                data = stream.read(limit)
            filename = name.strip('/').replace('/', '__')
            (output / filename).write_bytes(data)
            report['files'][name] = {'file': filename, 'bytes': len(data)}
        except OSError as error:
            report['files'][name] = {'error': str(error)}
    for name, command in COMMANDS.items():
        filename = name + '.txt'
        target = output / filename
        try:
            # Redirect to disk instead of accumulating command output in RAM.
            with target.open('wb') as stream:
                result = run(command, stdout=stream, stderr=subprocess.STDOUT,
                             timeout=12, check=False)
            report['commands'][name] = {'code': result.returncode, 'file': filename}
        except (OSError, subprocess.TimeoutExpired) as error:
            report['commands'][name] = {'error': str(error), 'file': filename}
        if target.exists() and target.stat().st_size > MAX_COMMAND_BYTES:
            with target.open('rb') as stream:
                stream.seek(-MAX_COMMAND_BYTES, 2)
                tail = stream.read(MAX_COMMAND_BYTES)
            target.write_bytes(tail)
    (output / 'report.json').write_text(json.dumps(report, indent=2) + '\n')
    os.sync()
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    collect(args.output)
