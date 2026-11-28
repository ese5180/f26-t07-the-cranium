// Tests for a release's board simulator (docs/board-simulator.md, phase 3.3): POST and GET
// /api/firmware/{version}/simulator. scripts/firmware/build.sh uploads the simulator built from the same
// firmware as the image; the Simulate page reads it. An active release's, once, beside its image.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { simulatorKey } from '../src/handlers/firmware.mjs';
import { createTestConsole, fixture } from './fake-aws.mjs';

const VERSION = '1.2.3+4';
const PATH = `/api/firmware/${encodeURIComponent(VERSION)}/simulator`;
// What a build of the simulator holds, as far as the console looks: its three exports.
const MODULE = 'var Module=function(){};Module._board_sim_start;Module._board_sim_command;Module._board_sim_quit;';

async function setup() {
  const console_ = createTestConsole();
  const manager = console_.addUser('manager', ['release-managers']);
  const viewer = console_.addUser('viewer', ['viewers']);
  const uploaded = await console_.call('POST', '/api/firmware', {
    as: manager,
    body: {
      filename: 'zephyr.signed.bin',
      data: fixture('valid-1.2.3+4.signed.bin').toString('base64'),
      notes: 'first',
    },
  });
  assert.equal(uploaded.status, 201);
  const release = uploaded.body.release;
  const entries = () => console_.fake.auditLog().filter((entry) => entry.action === 'firmware.simulator');
  return { ...console_, manager, viewer, release, entries };
}

const body = (text) => ({ data: Buffer.from(text).toString('base64') });
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

test("a release manager uploads a release's simulator once, beside its image, on record", async () => {
  const { call, manager, release, fake, entries } = await setup();
  assert.equal((await call('GET', PATH, { as: manager })).status, 404);

  const response = await call('POST', PATH, { as: manager, body: body(MODULE) });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.deepEqual(response.body, { version: VERSION, simulator: { sha256: sha256(MODULE), size: MODULE.length } });
  assert.ok(fake.objects.has(simulatorKey(release.sha256)));
  assert.equal(simulatorKey(release.sha256), `firmware/${release.sha256}.sim.js`);
  const [entry] = entries();
  assert.deepEqual([entry.target, entry.outcome, entry.detail.sha256], [VERSION, 'ok', sha256(MODULE)]);

  // The same bytes again count as uploaded; other bytes are refused, and the first stay.
  assert.equal((await call('POST', PATH, { as: manager, body: body(MODULE) })).status, 200);
  const other = await call('POST', PATH, { as: manager, body: body(`${MODULE}//2`) });
  assert.equal(other.status, 409);
  assert.equal(other.body.error.code, 'simulator_exists');

  const got = await call('GET', PATH, { as: manager });
  assert.equal(got.status, 200);
  assert.equal(got.body.toString(), MODULE);
  assert.match(got.headers['content-disposition'] ?? '', /cranium-1\.2\.3-4\.sim\.js/);
});

test('a simulator is the board simulator: UTF-8, at most 1 MiB, with its exports', async () => {
  const { call, manager, fake } = await setup();
  for (const [data, why] of [
    [Buffer.from([0xff, 0xfe, 0x00]).toString('base64'), 'not UTF-8'],
    [Buffer.from('export default 1;').toString('base64'), 'no exports of the simulator'],
    ['', 'empty'],
    [Buffer.alloc(1_048_577, 0x20).toString('base64'), 'too large'],
  ]) {
    const response = await call('POST', PATH, { as: manager, body: { data } });
    assert.equal(response.status, 400, why);
  }
  assert.equal(
    [...fake.objects.keys()].some((key) => key.endsWith('.sim.js')),
    false
  );
});

test('only an active release gets one, and only a release manager uploads it', async () => {
  const { call, manager, viewer } = await setup();
  assert.equal((await call('POST', PATH, { as: viewer, body: body(MODULE) })).status, 403);
  const unknown = `/api/firmware/${encodeURIComponent('9.9.9+0')}/simulator`;
  assert.equal((await call('POST', unknown, { as: manager, body: body(MODULE) })).status, 404);
  assert.equal((await call('POST', PATH, { as: manager, body: body(MODULE) })).status, 201);
  // A viewer may read it, as every member reads the releases.
  assert.equal((await call('GET', PATH, { as: viewer })).status, 200);

  const revoked = await call('POST', `/api/firmware/${encodeURIComponent(VERSION)}/revoke`, {
    as: manager,
    body: { reason: 'a test' },
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal((await call('GET', PATH, { as: manager })).status, 404);
  assert.equal((await call('POST', PATH, { as: manager, body: body(MODULE) })).status, 404);
});
