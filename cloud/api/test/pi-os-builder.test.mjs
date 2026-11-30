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

// --- an on-demand delta (PI_OS_FROM): build.py's main() for real, AWS played by pi_os_builder_run.py ---------

function runBuilder(scenario) {
  const run = spawnSync(
    'python3',
    ['-B', fileURLToPath(new URL('./pi_os_builder_run.py', import.meta.url)), JSON.stringify(scenario)],
    {
      cwd: BUILDER,
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    }
  );
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('on demand, the builder adds the one delta asked for to an active release, signed, and clears its build', () => {
  const out = runBuilder({
    version: '1.8.0',
    from: '1.5.0',
    releases: { '1.5.0': 'golden', '1.6.0': 'six', '1.8.0': 'eight' },
    building: { '1.8.0': '1.5.0' },
  });
  assert.equal(out.error, null);
  const release = out.items['1.8.0'];
  assert.equal(release.status, 'active');
  assert.deepEqual(
    release.variants.map((v) => v.from),
    ['1.5.0']
  );
  assert.deepEqual(release.deltaBuilds, {});
  assert.match(release.variants[0].object, /^firmware\/pi-os-built\/pi-os-1\.8\.0-from-1\.5\.0-[0-9a-f]{64}\.update$/);
  assert.deepEqual(out.built, [release.variants[0].object]);
  const manifest = JSON.parse(out.manifests[release.variants[0].object]);
  assert.deepEqual([manifest.version, manifest.from.version], ['1.8.0', '1.5.0']);
  // Nothing else was built: not the full package, not a delta from 1.6.0.
  assert.deepEqual(out.items['1.6.0'].variants, []);
});

test('on demand from a release whose images the console does not hold: the build fails, on its own entry', () => {
  const out = runBuilder({
    version: '1.8.0',
    from: '1.4.0',
    releases: { '1.5.0': 'golden', '1.8.0': 'eight' },
    building: { '1.8.0': '1.4.0' },
  });
  assert.match(out.error, /holds no images of 1\.4\.0/);
  assert.equal(out.items['1.8.0'].status, 'active', 'the release stays as it was');
  assert.equal(out.items['1.8.0'].deltaBuilds['1.4.0'].status, 'failed');
  assert.deepEqual(out.built, []);
});

test('a release built from its images still gets its full package and deltas, with its progress on the way', () => {
  const out = runBuilder({
    version: '1.8.0',
    releases: { '1.5.0': 'golden', '1.6.0': 'six', '1.8.0': 'eight' },
    new: ['1.8.0'],
  });
  assert.equal(out.error, null);
  const release = out.items['1.8.0'];
  assert.equal(release.status, 'active');
  assert.deepEqual(
    release.variants.map((v) => v.from),
    [null, '1.5.0', '1.6.0']
  );
  assert.deepEqual(
    release.progress.map((p) => p.done),
    [0, 1, 2, 3]
  );
  assert.equal(out.built.length, 3);
});
