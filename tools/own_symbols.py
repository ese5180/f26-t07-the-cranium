#!/usr/bin/env python3
"""A firmware build's symbols, for the console's own copy of what the boards send Memfault.

    python3 -I tools/own_symbols.py --build build --out binaries/cranium-1.19.3-0.symbols.json

Memfault reads a board's coredumps and heartbeats with the build's ELF; the console reads them the same way
with what this takes from it (cloud/api/src/lib/symbols.mjs): the function symbols, by address, and the names
of the heartbeat's metrics in the order the Memfault SDK writes their values (the enum MfltMetricsIndex, its
heartbeat session). scripts/firmware/upload-to-console.sh sends the file with the release, and the console
keeps it at symbols/<version>.json in the firmware bucket. No code, no data and nothing secret is in it.

Needs pyelftools, which the nRF Connect SDK's toolchain has. Exit status: 0 written, 1 refused, 2 no
pyelftools, so nothing was written.
"""

import argparse
import json
import re
import sys
from pathlib import Path

FORMAT = 1
METRIC_PREFIX = 'kMfltMetricsIndex_heartbeat__'
NAME = re.compile(r'^[A-Za-z_][A-Za-z0-9_.$]{0,127}$')
VERSION = re.compile(r'^\d{1,3}\.\d{1,3}\.\d{1,5}\+\d{1,10}$')


def version_of(build):
    """The version the image was built as, from the app's VERSION file of this build."""
    config = build / 'app' / 'zephyr' / '.config'
    if config.is_file():
        found = {}
        for line in config.read_text().splitlines():
            match = re.match(r'^CONFIG_MCUBOOT_IMGTOOL_SIGN_VERSION="([^"]+)"$', line)
            if match:
                found['version'] = match.group(1)
        if 'version' in found and VERSION.match(found['version']):
            return found['version']
    return None


def functions_of(elf):
    """[[start, size, name]] of the ELF's function symbols, by address, the Thumb bit cleared."""
    table = elf.get_section_by_name('.symtab')
    if table is None:
        raise SystemExit('own_symbols: the ELF has no symbol table')
    seen = {}
    for symbol in table.iter_symbols():
        if symbol['st_info']['type'] != 'STT_FUNC' or symbol['st_size'] <= 0:
            continue
        name = symbol.name
        if not NAME.match(name):
            continue
        start = symbol['st_value'] & ~1
        seen.setdefault(start, [start, int(symbol['st_size']), name])
    return sorted(seen.values())


def metrics_of(elf):
    """The heartbeat's metric names in the order of their values, from the DWARF enum MfltMetricsIndex."""
    if not elf.has_dwarf_info():
        return []
    found = {}
    for unit in elf.get_dwarf_info().iter_CUs():
        for die in unit.iter_DIEs():
            if die.tag != 'DW_TAG_enumerator':
                continue
            name = die.attributes.get('DW_AT_name')
            value = die.attributes.get('DW_AT_const_value')
            if name is None or value is None:
                continue
            text = name.value.decode('utf-8', 'replace')
            if text.startswith(METRIC_PREFIX):
                found[text[len(METRIC_PREFIX):]] = value.value
        if found:
            break
    return [name for name, _ in sorted(found.items(), key=lambda item: item[1])]


def build_id_of(elf):
    for section in elf.iter_sections():
        if section['sh_type'] != 'SHT_NOTE':
            continue
        for note in section.iter_notes():
            if note['n_type'] == 'NT_GNU_BUILD_ID':
                return note['n_desc']
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--build', required=True, type=Path, help='the sysbuild build folder')
    parser.add_argument('--out', required=True, type=Path, help='the JSON file to write')
    parser.add_argument('--version', help='the version, when the build folder does not say it')
    args = parser.parse_args()
    try:
        from elftools.elf.elffile import ELFFile
    except ImportError:
        print('own_symbols: pyelftools is not installed (the SDK toolchain has it): no symbols written',
              file=sys.stderr)
        return 2
    elf_path = args.build / 'app' / 'zephyr' / 'zephyr.elf'
    if not elf_path.is_file():
        print(f'own_symbols: {elf_path} is not there', file=sys.stderr)
        return 1
    version = args.version or version_of(args.build)
    if version is None or not VERSION.match(version):
        print('own_symbols: the version is not known; give --version 1.2.3+4', file=sys.stderr)
        return 1
    with elf_path.open('rb') as handle:
        elf = ELFFile(handle)
        symbols = {
            'format': FORMAT,
            'version': version,
            'buildId': build_id_of(elf),
            'functions': functions_of(elf),
            'metrics': metrics_of(elf),
        }
    if symbols['buildId'] is None:
        del symbols['buildId']
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(symbols, separators=(',', ':')) + '\n')
    print(f"own_symbols: {len(symbols['functions'])} functions, {len(symbols['metrics'])} heartbeat metrics, "
          f"{args.out.stat().st_size} bytes in {args.out}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
