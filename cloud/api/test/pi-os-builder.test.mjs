// The builder's choice of delta sources runs in Python; this runs it, with the ordering the API uses.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isNewer } from '../src/lib/pi-os.mjs';

const BUILDER = fileURLToPath(new URL('../../pi-os-builder/', import.meta.url));

function sources(releases, version, limit) {
  const code = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(BUILDER)})`,
    'from delta_sources import delta_sources',
    'data = json.load(sys.stdin)',
    'out = delta_sources([{"sk": v} for v in data["releases"]], data["version"], *([data["limit"]] if "limit" in data else []))',
    'print(json.dumps([item["sk"] for item in out]))',
  ].join('\n');
  // -B and PYTHONDONTWRITEBYTECODE: no __pycache__ in cloud/pi-os-builder/, which deploy.sh checks after the tests.
  const run = spawnSync('python3', ['-B', '-c', code], {
    input: JSON.stringify({ releases, version, ...(limit === undefined ? {} : { limit }) }),
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('delta sources are only older releases, the latest three, oldest first', () => {
  const all = ['1.0.0', '1.1.0', '1.2.0', '1.2.1', '1.3.0', '1.10.0', '2.0'];
  assert.deepEqual(sources(all, '1.2.0'), ['1.0.0', '1.1.0']);
  assert.deepEqual(sources(all, '1.10.0'), ['1.2.0', '1.2.1', '1.3.0']);
  assert.deepEqual(sources(all, '1.2.0', 1), ['1.1.0']);
  assert.deepEqual(sources(['1.2.0', 'x', '1.2'], '1.2.0'), ['1.2']);
  assert.deepEqual(sources(['1.2'], '1.2.0'), ['1.2']);
});

test('the Python ordering agrees with the API on every pair', () => {
  const all = ['1', '1.0', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0', '10.0.0', '1.9.9.9'];
  for (const version of all) {
    const older = all.filter((other) => isNewer(version, other));
    assert.deepEqual(sources(all, version, 100).sort(), older.sort(), version);
  }
});
