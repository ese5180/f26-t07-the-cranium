// Raspberry Pi OS updates through the board (handlers/pi-os.mjs, lib/pi-os.mjs): the update file's manifest
// checked as the Pi's apply checks it, its Ed25519 signature, the upload straight to S3 and the check of what
// arrived, the pi_os job to boards whose Pi runs the version a delta starts from, its progress and its
// cancellation. The files are the ones the Pi's own cranium_ota.py make wrote (fixtures/pi-os.json).

import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parsePiJobId } from '../src/lib/pi-images.mjs';
import {
  buildPiOsJobDocument,
  buildPiOsJobId,
  decodeUpdateManifest,
  isNewer,
  parsePiOsJobId,
  piOsExecutionDetails,
  piOsObjectKey,
  piOsUpdateFromItem,
  piOsVariantFor,
  readPiOs,
  tarMembers,
  updateSignatureHolds,
} from '../src/lib/pi-os.mjs';
import { readReported } from '../src/lib/shadow.mjs';
import { createTestConsole } from './fake-aws.mjs';

const fixtures = new URL('./fixtures/', import.meta.url);
const FIXTURE = JSON.parse(readFileSync(new URL('pi-os.json', fixtures), 'utf8'));
const FW_KEY = createPublicKey(readFileSync(new URL('pi_test_signing_pub.pem', fixtures), 'utf8'))
  .export({ type: 'spki', format: 'der' })
  .toString('base64');
const OS_KEY = createPublicKey({ key: Buffer.from(FIXTURE.publicKey, 'base64'), format: 'der', type: 'spki' });

const BOARD = 'cranium-fe5b26c0c5b1dcd7'; // its Pi runs 1.2.1, what the delta starts from
const BEHIND = 'cranium-1111111111111111'; // its Pi runs 1.1.0
const AHEAD = 'cranium-3333333333333333'; // its Pi runs 1.3.0 already
const SILENT = 'cranium-0123456789abcdef'; // a Pi build whose Pi has not said what it runs
const PLAIN = 'cranium-2222222222222222'; // no Pi build

const fileOf = (part) => Buffer.from(part.file, 'base64');

/** What the Firmware page sends: the tar's first two members, and the size and SHA-256 of the whole file. */
function described(part, notes = '') {
  const [manifest, signature] = tarMembers(fileOf(part));
  return {
    manifest: manifest.data.toString('utf8'),
    signature: signature.data.toString('hex'),
    size: part.size,
    sha256: part.sha256,
    notes,
  };
}

function setup({ withKey = true } = {}) {
  const env = { SIGNING_PUBLIC_KEY_B64: FW_KEY, ...(withKey ? { PI_OS_PUBLIC_KEY_B64: FIXTURE.publicKey } : {}) };
  const world = createTestConsole({ env });
  const manager = world.addUser('manager', ['release-managers']);
  const viewer = world.addUser('viewer', ['viewers']);
  const card = (os) => ({
    card: 'ready',
    version: '',
    generation: 1,
    step: 'idle',
    done: 0,
    total: 0,
    ...(os
      ? { os: { version: os, slot: 'a', last: 'confirmed', file: 'none', result: 'none', done: 0, size: 0 } }
      : {}),
  });
  const report = (thing, fw, pi) =>
    world.fake.device(thing).report({ fw: { version: fw, confirmed: true }, uptime: 60, ...(pi ? { pi } : {}) });
  for (const thing of [BOARD, BEHIND, AHEAD, SILENT, PLAIN]) world.fake.addThing(thing);
  report(BOARD, '1.20.0+0', card('1.2.1'));
  report(BEHIND, '1.20.0+0', card('1.1.0'));
  report(AHEAD, '1.20.1+0', card('1.3.0'));
  report(SILENT, '1.20.0+0', card(null));
  report(PLAIN, '1.20.0+0', null);
  return { world, manager, viewer };
}

async function uploaded(world, manager, part, { body = fileOf(part) } = {}) {
  const made = await world.call('POST', '/api/pi-os', { as: manager, body: described(part) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(world.fake.piUploads.receive(piOsObjectKey(part.version, part.sha256), body).stored, true);
  return world.call('POST', `/api/pi-os/${part.version}/verify`, { as: manager });
}

// --- the formats, against the Pi's own tool ---------------------------------------------------------

test('the file cranium_ota.py make wrote: its manifest reads as the Pi reads it, and its signature holds', () => {
  const [manifest, signature, boot, root] = tarMembers(fileOf(FIXTURE.delta), 4);
  assert.deepEqual(
    [manifest.name, signature.name, boot.name, root.name],
    ['manifest.json', 'manifest.sig', 'boot.delta', 'root.delta']
  );
  const m = decodeUpdateManifest(manifest.data.toString('utf8'));
  assert.equal(m.version, '1.3.0');
  assert.equal(m.from.version, '1.2.1');
  assert.equal(m.parts.root.file, 'root.delta');
  assert.equal(updateSignatureHolds(manifest.data, signature.data, OS_KEY), true);
  const spoiled = Buffer.from(manifest.data);
  spoiled[10] ^= 1;
  assert.equal(updateSignatureHolds(spoiled, signature.data, OS_KEY), false);
  const full = decodeUpdateManifest(tarMembers(fileOf(FIXTURE.full))[0].data.toString('utf8'));
  assert.equal(full.from, null);
  assert.equal(full.version, '2.0.0');
});

test('a Pi OS release picks a matching delta and otherwise its full package', () => {
  const update = {
    variants: [
      { from: null, object: 'full' },
      { from: '1.2.1', object: 'delta-1.2.1' },
      { from: '1.1.0', object: 'delta-1.1.0' },
    ],
  };
  assert.equal(piOsVariantFor(update, '1.2.1').object, 'delta-1.2.1');
  assert.equal(piOsVariantFor(update, '1.1.0').object, 'delta-1.1.0');
  assert.equal(piOsVariantFor(update, '1.0.0').object, 'full');
  assert.equal(piOsVariantFor(update, null).object, 'full');
});

test('a builder package may exceed the browser upload limit but never the Pi file format limit', () => {
  const item = {
    pk: 'PIOS',
    sk: '2.0.0',
    version: '2.0.0',
    status: 'active',
    sourceBoot: 'firmware/pi-os-source-2.0.0-aaaaaaaaaaaaaaaa-boot.img',
    sourceRoot: 'firmware/pi-os-source-2.0.0-aaaaaaaaaaaaaaaa-root.img',
    sourceBootSize: 1,
    sourceRootSize: 1,
    sourceBootSha256: 'a'.repeat(64),
    sourceRootSha256: 'b'.repeat(64),
    signatureChecked: true,
    variants: [
      {
        from: null,
        object: `firmware/pi-os-built/pi-os-2.0.0-full-${'c'.repeat(64)}.update`,
        size: 300 * 1024 * 1024,
        sha256: 'c'.repeat(64),
        manifest: '{}',
        signature: 'd'.repeat(128),
      },
    ],
  };
  assert.equal(piOsUpdateFromItem(item).variants[0].size, 300 * 1024 * 1024);
  assert.equal(piOsUpdateFromItem({ ...item, variants: [{ ...item.variants[0], size: 0x100000000 }] }), null);
});

test('a manifest the Pi would refuse is refused, in words', () => {
  const good = JSON.parse(tarMembers(fileOf(FIXTURE.delta))[0].data.toString('utf8'));
  const cases = [
    [{ ...good, format: 2 }, /format/],
    [{ ...good, version: '1.3.0-rc1' }, /whole numbers/],
    [{ ...good, version: '1'.repeat(32) }, /whole numbers/],
    [{ ...good, from: { ...good.from, version: '1.3.0' } }, /not newer/],
    [{ ...good, from: { ...good.from, version: 'x' } }, /starts from/],
    [{ ...good, to: { boot: good.to.boot } }, /root image/],
    [{ ...good, parts: { ...good.parts, boot: { file: '../boot' } } }, /no file/],
  ];
  for (const [manifest, words] of cases) assert.throws(() => decodeUpdateManifest(JSON.stringify(manifest)), words);
  assert.throws(() => decodeUpdateManifest('{not json'), /not JSON/);
  assert.throws(() => tarMembers(Buffer.alloc(512, 7)), /not a tar/);
});

test('versions compare as the Pi compares them', () => {
  assert.equal(isNewer('1.10.0', '1.9.9'), true);
  assert.equal(isNewer('1.3', '1.3.0'), false);
  assert.equal(isNewer('1.3.0.1', '1.3.0'), true);
  assert.equal(isNewer('1.3.0', '1.3.0'), false);
  assert.equal(isNewer('2', 'x'), false);
});

test('the object key, the job id, the document, and no mix-up with the block updates', () => {
  assert.equal(piOsObjectKey('1.3.0', FIXTURE.delta.sha256), `firmware/pios-1.3.0-${FIXTURE.delta.sha256}.update`);
  const id = buildPiOsJobId('1.3.0', Date.UTC(2026, 10, 29, 14, 5, 6), 'ab12');
  assert.equal(id, 'pi-os-1-3-0-20261129T140506Z-ab12');
  assert.equal(parsePiOsJobId(id).createdAt, Date.UTC(2026, 10, 29, 14, 5, 6));
  // A block update's deployments (pi-..., lib/pi-images.mjs) never take a Pi OS one, nor the other way.
  assert.equal(parsePiJobId(id), null);
  assert.equal(parsePiOsJobId('pi-2026-11-24-1-20261129T140506Z-ab12'), null);
  const document = buildPiOsJobDocument({
    version: '1.3.0',
    from: '1.2.1',
    size: 10240,
    sha256: FIXTURE.delta.sha256,
    key: piOsObjectKey('1.3.0', FIXTURE.delta.sha256),
    region: 'us-east-1',
    bucket: 'cranium-firmware-123456789012',
  });
  const parsed = JSON.parse(document);
  assert.deepEqual(Object.keys(parsed.pi), ['version', 'from', 'size', 'sha256', 'url']);
  assert.equal(parsed.op, 'pi_os');
  assert.ok(Buffer.byteLength(document) < 512);
  assert.match(
    parsed.pi.url,
    /^\$\{aws:iot:s3-presigned-url-v2:https:\/\/s3\.us-east-1\.amazonaws\.com\/.+\.update\}$/
  );
  assert.throws(() => buildPiOsJobDocument({ ...parsed.pi, from: 'x', key: 'firmware/x', region: 'r', bucket: 'b' }));
});

test("what the Pi runs comes with a Pi build's card report, only when the board knows it", () => {
  const pi = { card: 'ready', version: '', generation: 1, step: 'idle', done: 0, total: 0 };
  assert.equal(readReported({ pi, uptime: 1 }).pi.os, undefined);
  const os = { version: '1.2.1', slot: 'b', last: 'rolled_back', file: 'ready', result: 'applied', done: 7, size: 9 };
  assert.deepEqual(readReported({ pi: { ...pi, os }, uptime: 1 }).pi.os, os);
  assert.deepEqual(readPiOs({ os: { version: '1.2.1-x', slot: 'c', last: 'maybe', done: -1 } }), {
    version: null,
    slot: null,
    last: 'none',
    file: 'none',
    result: 'none',
    done: 0,
    size: 0,
  });
});

test("a board's report on its execution is read key by key", () => {
  assert.deepEqual(
    piOsExecutionDetails({ step: 'fetched', generation: '3', read: '4800', total: '10240', pi_reason: 'x\u0007' }),
    {
      step: 'fetched',
      progress: null,
      done: null,
      total: 10240,
      generation: 3,
      read: 4800,
      bytes: null,
      piVersion: null,
      reason: null,
      piReason: null,
      running: null,
    }
  );
  const failed = piOsExecutionDetails({ reason: 'refused', pi_reason: '1.3.0 is not newer than the runn' });
  assert.equal(failed.reason, 'refused');
  assert.equal(failed.piReason, '1.3.0 is not newer than the runn');
  assert.equal(piOsExecutionDetails({ reason: 'exploded' }).reason, null);
});

// --- the API ---------------------------------------------------------------------------------------

test('only a release manager uploads, and a signature that does not hold is refused before anything is stored', async () => {
  const { world, manager, viewer } = setup();
  assert.equal((await world.call('POST', '/api/pi-os', { as: viewer, body: described(FIXTURE.delta) })).status, 403);
  const bad = described(FIXTURE.delta);
  bad.signature = `${bad.signature.slice(0, 126)}${bad.signature.slice(126) === '00' ? '01' : '00'}`;
  const refused = await world.call('POST', '/api/pi-os', { as: manager, body: bad });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, 'bad_signature');
  assert.deepEqual(await world.fake.listFleetItems('PIOS'), []);
  const broken = await world.call('POST', '/api/pi-os', {
    as: manager,
    body: { ...described(FIXTURE.delta), manifest: '{"format":1,"version":"one"}' },
  });
  assert.equal(broken.status, 422);
  assert.equal(broken.body.error.code, 'bad_update');
});

test('an upload: a URL for exactly the file, what arrived is checked whole, and it can be deployed', async () => {
  const { world, manager } = setup();
  const made = await world.call('POST', '/api/pi-os', { as: manager, body: described(FIXTURE.delta, 'demo') });
  assert.equal(made.status, 201);
  assert.equal(made.body.update.status, 'uploading');
  assert.equal(made.body.update.signatureChecked, true);
  assert.equal(made.body.upload.size, FIXTURE.delta.size);
  assert.deepEqual(world.fake.piUploads.issued.at(-1).key, piOsObjectKey('1.3.0', FIXTURE.delta.sha256));
  // Before it arrives, it cannot be checked or deployed.
  assert.equal((await world.call('POST', '/api/pi-os/1.3.0/verify', { as: manager })).status, 409);
  assert.equal(
    (await world.call('POST', '/api/pi-os/1.3.0/deploy', { as: manager, body: { things: [BOARD], note: '' } })).status,
    409
  );
  world.fake.piUploads.receive(piOsObjectKey('1.3.0', FIXTURE.delta.sha256), fileOf(FIXTURE.delta));
  const verified = await world.call('POST', '/api/pi-os/1.3.0/verify', { as: manager });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.update.status, 'active');
  const list = await world.call('GET', '/api/pi-os', { as: manager });
  assert.deepEqual(
    list.body.updates.map((u) => [u.version, u.from, u.status, u.kind]),
    [['1.3.0', '1.2.1', 'active', 'pi_os']]
  );
  assert.equal(list.body.signatureKey, true);
  assert.equal(list.body.updates[0].manifest, undefined, 'the manifest and signature stay on the server');
  // On record, as the block updates' actions, with their kind: the refused tries before it arrived too.
  const audit = await world.call('GET', '/api/audit', { as: manager });
  const entries = audit.body.entries.filter((entry) => entry.detail?.kind === 'pi_os');
  assert.deepEqual([...new Set(entries.map((entry) => entry.action))].sort(), [
    'deployment.pi_create',
    'firmware.pi_upload',
    'firmware.pi_verify',
  ]);
  assert.ok(entries.every((entry) => entry.target === '1.3.0'));
});

test('a file whose bytes are not the ones described is refused, and the bucket stops serving it', async () => {
  const { world, manager } = setup();
  const body = Buffer.from(fileOf(FIXTURE.delta));
  body[body.length - 600] ^= 1; // inside root.delta: the manifest is still the same
  const verified = await uploaded(world, manager, FIXTURE.delta, { body });
  assert.equal(verified.status, 422);
  assert.equal(verified.body.error.code, 'pi_os_mismatch');
  assert.match(verified.body.error.message, /SHA-256/);
  assert.equal(world.fake.piUploads.object(piOsObjectKey('1.3.0', FIXTURE.delta.sha256)).tags.revoked, 'true');
  const again = await world.call('POST', '/api/pi-os/1.3.0/deploy', {
    as: manager,
    body: { things: [BOARD], note: '' },
  });
  assert.equal(again.body.error.code, 'pi_os_refused');
});

test('without the Pi OS key on the stack, the signature is left to the Pi, and the page is told', async () => {
  const { world, manager } = setup({ withKey: false });
  const bad = described(FIXTURE.delta);
  bad.signature = '00'.repeat(64);
  const made = await world.call('POST', '/api/pi-os', { as: manager, body: bad });
  assert.equal(made.status, 201);
  assert.equal(made.body.update.signatureChecked, false);
  assert.equal((await world.call('GET', '/api/pi-os', { as: manager })).body.signatureKey, false);
});

test('boot and root images upload separately, then start the signed release build', async () => {
  const { world, manager } = setup();
  const boot = Buffer.from('boot image bytes');
  const root = Buffer.from('root image bytes');
  const created = await world.call('POST', '/api/pi-os/releases', {
    as: manager,
    body: {
      version: '1.4.0',
      boot: { size: boot.length },
      root: { size: root.length },
      notes: 'Pi OS release',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.update.status, 'uploading');
  const bootKey = created.body.update.sourceBoot;
  const rootKey = created.body.update.sourceRoot;
  assert.match(bootKey, /^firmware\/pi-os-source-1\.4\.0-[0-9a-f]{16}-boot\.img$/);
  assert.match(rootKey, /^firmware\/pi-os-source-1\.4\.0-[0-9a-f]{16}-root\.img$/);
  assert.equal(created.body.update.sourceBoot, bootKey);
  world.fake.piUploads.receive(bootKey, boot);
  world.fake.piUploads.receive(rootKey, root);
  assert.equal(world.fake.piUploads.object(bootKey).size, boot.length);
  const started = await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.update.status, 'building');
  assert.ok(world.fake.methodsCalled().includes('startPiOsBuild'));
  assert.equal((await world.call('GET', '/api/pi-os', { as: manager })).body.updates[0].status, 'building');
});

test('a failed source-image build can be retried under fresh write-once S3 keys', async () => {
  const { world, manager } = setup();
  const images = {
    version: '1.4.0',
    boot: { size: 1024 },
    root: { size: 2048 },
    notes: '',
  };
  const first = await world.call('POST', '/api/pi-os/releases', { as: manager, body: images });
  assert.equal(first.status, 201);
  const item = await world.fake.getFleetItem({ pk: 'PIOS', sk: '1.4.0' });
  assert.equal(
    (await world.fake.updateFleetItem({ pk: 'PIOS', sk: '1.4.0', rev: item.rev, set: { status: 'failed' } })).ok,
    true
  );

  const retry = await world.call('POST', '/api/pi-os/releases', { as: manager, body: images });
  assert.equal(retry.status, 201, JSON.stringify(retry.body));
  assert.equal(retry.body.update.status, 'uploading');
  assert.notEqual(retry.body.update.sourceBoot, first.body.update.sourceBoot);
  assert.notEqual(retry.body.update.sourceRoot, first.body.update.sourceRoot);
  assert.match(retry.body.update.sourceBoot, /^firmware\/pi-os-source-1\.4\.0-[0-9a-f]{16}-boot\.img$/);
});

test('a deployment goes to boards whose Pi runs what the delta starts from, as a pi_os job', async () => {
  const { world, manager, viewer } = setup();
  assert.equal((await uploaded(world, manager, FIXTURE.delta)).status, 200);
  const path = '/api/pi-os/1.3.0/deploy';
  const refusal = async (things) =>
    (await world.call('POST', path, { as: manager, body: { things, note: '' } })).body.error.code;
  assert.equal(await refusal([BOARD, PLAIN]), 'pi_unsupported');
  assert.equal(await refusal([BOARD, SILENT]), 'pi_unsupported');
  assert.equal(await refusal([BOARD, AHEAD]), 'pi_os_not_newer');
  assert.equal(await refusal([BOARD, BEHIND]), 'pi_os_wrong_start');
  assert.equal((await world.call('POST', path, { as: viewer, body: { things: [BOARD], note: '' } })).status, 403);
  assert.equal(world.fake.methodsCalled().includes('createJob'), false);

  const created = await world.call('POST', path, { as: manager, body: { things: [BOARD], note: 'tryboot demo' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(created.body.deployment.id, /^pi-os-1-3-0-\d{8}T\d{6}Z-[0-9a-f]{4}$/);
  const [{ document, description, inProgressTimeoutMinutes }] = world.fake.calls.find(
    (item) => item.method === 'createJob'
  ).args;
  const job = JSON.parse(document);
  assert.deepEqual(
    [job.op, job.v, job.pi.version, job.pi.from, job.pi.size, job.pi.sha256],
    ['pi_os', 1, '1.3.0', '1.2.1', FIXTURE.delta.size, FIXTURE.delta.sha256]
  );
  assert.equal(JSON.parse(description).pios, '1.3.0');
  assert.ok(inProgressTimeoutMinutes >= 360);
  assert.equal(world.fake.device(BOARD).nextJob().document.op, 'pi_os');
  // Not a firmware deployment, nor a block update's.
  assert.equal((await world.call('GET', '/api/deployments', { as: manager })).body.deployments.length, 0);
  assert.equal((await world.call('GET', '/api/pi-images', { as: manager })).body.deployments.length, 0);
  assert.equal((await world.call('GET', '/api/pi-os', { as: manager })).body.deployments[0].version, '1.3.0');
  // A board with an unfinished job takes no other.
  assert.equal(await refusal([BOARD]), 'device_busy');
});

test('a full image goes to a Pi on any older version', async () => {
  const { world, manager } = setup();
  await uploaded(world, manager, FIXTURE.full);
  const created = await world.call('POST', '/api/pi-os/2.0.0/deploy', {
    as: manager,
    body: { things: [BOARD, BEHIND, AHEAD], note: '' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const job = JSON.parse(world.fake.calls.find((item) => item.method === 'createJob').args[0].document);
  assert.equal(job.pi.from, null);
});

test("progress while the Pi reads it, then the trial's result, and a cancellation on record", async () => {
  const { world, manager } = setup();
  await uploaded(world, manager, FIXTURE.full);
  const created = await world.call('POST', '/api/pi-os/2.0.0/deploy', {
    as: manager,
    body: { things: [BOARD, BEHIND], note: '' },
  });
  const { id } = created.body.deployment;
  world.fake
    .execution(id, BOARD)
    .update('IN_PROGRESS', { step: 'fetched', generation: '2', read: '4800', total: '10240' });
  world.fake.execution(id, BEHIND).update('IN_PROGRESS', { step: 'download', progress: '50' });
  world.advance(5000);
  let shown = (await world.call('GET', '/api/pi-os', { as: manager })).body.deployments[0];
  let rows = new Map(shown.executions.map((row) => [row.thing, row]));
  assert.deepEqual([rows.get(BOARD).step, rows.get(BOARD).read, rows.get(BOARD).total], ['fetched', 4800, 10240]);
  assert.equal(rows.get(BEHIND).progress, 50);

  world.fake.execution(id, BOARD).update('SUCCEEDED', {
    pi_version: '2.0.0',
    generation: '2',
    bytes: '10240',
    read: '10240',
    running: '1.20.0+0',
  });
  world.fake.execution(id, BEHIND).update('FAILED', {
    reason: 'rolled_back',
    pi_reason: 'health check failed',
    step: 'result',
    running: '1.20.0+0',
  });
  world.advance(5000);
  shown = (await world.call('GET', '/api/pi-os', { as: manager })).body.deployments[0];
  rows = new Map(shown.executions.map((row) => [row.thing, row]));
  assert.equal(rows.get(BOARD).piVersion, '2.0.0');
  assert.deepEqual([rows.get(BEHIND).reason, rows.get(BEHIND).piReason], ['rolled_back', 'health check failed']);
  assert.deepEqual([shown.counts.succeeded, shown.counts.failed], [1, 1]);

  const again = await world.call('POST', '/api/pi-os/2.0.0/deploy', {
    as: manager,
    body: { things: [BOARD], note: '' },
  });
  const second = again.body.deployment.id;
  const cancelled = await world.call('POST', `/api/pi-os-deployments/${second}/cancel`, {
    as: manager,
    body: { force: false },
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.deployment.status, 'CANCELED');
  assert.equal(
    (await world.call('POST', `/api/pi-os-deployments/${second}/cancel`, { as: manager, body: { force: false } })).body
      .error.code,
    'already_cancelled'
  );
  assert.equal(
    (
      await world.call('POST', '/api/pi-os-deployments/pi-2026-11-24-1-20261129T140506Z-ab12/cancel', {
        as: manager,
        body: {},
      })
    ).status,
    400
  );
});

// --- a build that cannot start, a builder that died, and releases that cannot recover --------------------

async function readyRelease(world, manager, version = '1.4.0', sizes = { boot: 16, root: 16 }) {
  const created = await world.call('POST', '/api/pi-os/releases', {
    as: manager,
    body: { version, boot: { size: sizes.boot }, root: { size: sizes.root }, notes: '' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  world.fake.piUploads.receive(created.body.update.sourceBoot, Buffer.alloc(sizes.boot, 1));
  world.fake.piUploads.receive(created.body.update.sourceRoot, Buffer.alloc(sizes.root, 2));
  return created;
}

test('a build the task start fails on leaves the release uploading, so it can be tried again', async () => {
  const { world, manager } = setup();
  await readyRelease(world, manager);
  const original = world.fake.startPiOsBuild;
  world.fake.startPiOsBuild = async () => {
    throw new Error('throttled');
  };
  const failed = await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} });
  assert.ok(failed.status >= 400, JSON.stringify(failed.body));
  assert.equal((await world.fake.getFleetItem({ pk: 'PIOS', sk: '1.4.0' })).status, 'uploading');
  world.fake.startPiOsBuild = original;
  const again = await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} });
  assert.equal(again.status, 202, JSON.stringify(again.body));
});

test('a release whose builder died may be built again after the timeout, and not before', async () => {
  const { world, manager } = setup();
  await readyRelease(world, manager);
  assert.equal((await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} })).status, 202);
  world.advance(60 * 60 * 1000);
  const early = await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'pi_os_building');
  world.advance(61 * 60 * 1000);
  const late = await world.call('POST', '/api/pi-os/1.4.0/build', { as: manager, body: {} });
  assert.equal(late.status, 202, JSON.stringify(late.body));
  assert.equal(world.fake.methodsCalled().filter((name) => name === 'startPiOsBuild').length, 2);
});

test('verify of a release the console builds is a clear conflict, not a server error', async () => {
  const { world, manager } = setup();
  await readyRelease(world, manager);
  const verify = await world.call('POST', '/api/pi-os/1.4.0/verify', { as: manager });
  assert.equal(verify.status, 409, JSON.stringify(verify.body));
  assert.equal(verify.body.error.code, 'pi_os_built_release');
});

test('an upload described with other sizes gets fresh keys and the new sizes', async () => {
  const { world, manager } = setup();
  const first = await readyRelease(world, manager, '1.4.0', { boot: 16, root: 16 });
  const retry = await world.call('POST', '/api/pi-os/releases', {
    as: manager,
    body: { version: '1.4.0', boot: { size: 32 }, root: { size: 48 }, notes: '' },
  });
  assert.equal(retry.status, 201, JSON.stringify(retry.body));
  assert.notEqual(retry.body.update.sourceBoot, first.body.update.sourceBoot);
  assert.equal(retry.body.update.status, 'uploading');
  const item = await world.fake.getFleetItem({ pk: 'PIOS', sk: '1.4.0' });
  assert.equal(item.sourceBootSize, 32);
  assert.equal(item.sourceRootSize, 48);
});

test("the builder's copy of cranium_ota.py is the Pi's, byte for byte", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url));
  assert.ok(read('../../pi-os-builder/cranium_ota.py').equals(read('../../../pi/cranium_ota.py')));
});
