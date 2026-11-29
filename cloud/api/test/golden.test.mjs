// Golden image promotion (handlers/golden.mjs, lib/golden.mjs): the record a release manager uploads,
// the job that promotes it, and what a board reports of its golden image. Every key here is made by the
// test, in memory.

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';

import { releaseKey } from '../src/handlers/firmware.mjs';
import { RECORD_SIZE, buildGoldenJobId, parseGoldenJobId, parseRecord, readGolden } from '../src/lib/golden.mjs';
import { parseVersion } from '../src/lib/mcuboot.mjs';
import { readReported } from '../src/lib/shadow.mjs';
import { createTestConsole } from './fake-aws.mjs';

const THING = 'cranium-fe5b26c0c5b1dcd7';
const OTHER_THING = 'cranium-0123456789abcdef';
const LOAD_ADDRESS = 0x30000;

const imageKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const imageKeyDer = imageKey.publicKey.export({ type: 'spki', format: 'der' });
const goldenKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const goldenKeyDer = goldenKey.publicKey.export({ type: 'spki', format: 'der' });
const otherKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

/** A minimal MCUboot image of the given version, signed with the image key, and its hash TLV. */
function builtImage(version, fill = 0xa5) {
  const { major, minor, revision, build } = parseVersion(version);
  const header = Buffer.alloc(0x200);
  const payload = Buffer.alloc(96, fill);
  header.writeUInt32LE(0x96f3b83d, 0);
  header.writeUInt32LE(LOAD_ADDRESS, 4);
  header.writeUInt16LE(header.length, 8);
  header.writeUInt32LE(payload.length, 12);
  header.writeUInt32LE(0x100, 16);
  header.writeUInt8(major, 20);
  header.writeUInt8(minor, 21);
  header.writeUInt16LE(revision, 22);
  header.writeUInt32LE(build, 24);
  const signed = Buffer.concat([header, payload]);
  const hash = createHash('sha256').update(signed).digest();
  const entry = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(type, 0);
    head.writeUInt16LE(data.length, 2);
    return Buffer.concat([head, data]);
  };
  const entries = Buffer.concat([
    entry(0x10, hash),
    entry(0x01, createHash('sha256').update(imageKeyDer).digest()),
    entry(0x22, sign('sha256', signed, { key: imageKey.privateKey, dsaEncoding: 'der' })),
  ]);
  const info = Buffer.alloc(4);
  info.writeUInt16LE(0x6907, 0);
  info.writeUInt16LE(info.length + entries.length, 2);
  return { image: Buffer.concat([signed, info, entries]), hash };
}

/** A promotion record, as tools/golden_promote.py sign writes it. */
function record({ version, size, hash, counter, key = goldenKey.privateKey }) {
  const { major, minor, revision, build } = parseVersion(version);
  const body = Buffer.alloc(56);
  body.write('CGLD', 0, 'ascii');
  body[4] = 1;
  body.writeUInt32LE(counter, 8);
  body.writeUInt32LE(size, 12);
  body[16] = major;
  body[17] = minor;
  body.writeUInt16LE(revision, 18);
  body.writeUInt32LE(build, 20);
  hash.copy(body, 24);
  const signature = sign('sha256', body, { key, dsaEncoding: 'der' });
  const out = Buffer.alloc(RECORD_SIZE);
  body.copy(out, 0);
  out[56] = signature.length;
  signature.copy(out, 58);
  return out;
}

/**
 * Runs `request` with the release 1.19.3+0 revoked by someone else just after its job is created: too
 * late for that revocation's listing to see the job.
 */
async function revokedWhileMade(fake, request) {
  const create = fake.createJob;
  fake.createJob = async (input) => {
    const result = await create(input);
    await fake.markReleaseRevoked({
      sk: releaseKey(parseVersion('1.19.3+0')),
      revoked: { by: { sub: 'x', email: '' }, at: 'now', reason: 'r' },
    });
    return result;
  };
  try {
    return await request();
  } finally {
    fake.createJob = create;
  }
}

/**
 * Runs `request` with the release 1.19.3+0 revoked through the console just before its job is created, as in
 * the real race: that revocation lists the jobs before this one exists, finds nothing to cancel and records
 * itself as complete. Returns the request's answer and the revocation's.
 */
async function revokedThroughTheConsoleWhileMade({ fake, call, manager }, request) {
  const create = fake.createJob;
  let revocation = null;
  fake.createJob = async (input) => {
    fake.createJob = create;
    revocation = await call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
      as: manager,
      body: { reason: 'bad build' },
    });
    return create(input);
  };
  try {
    return { response: await request(), revocation };
  } finally {
    fake.createJob = create;
  }
}

function setup({ golden = true, cancelDelayMs = 0 } = {}) {
  const env = { SIGNING_PUBLIC_KEY_B64: imageKeyDer.toString('base64') };
  if (golden) env.GOLDEN_PUBLIC_KEY_B64 = goldenKeyDer.toString('base64');
  const console_ = createTestConsole({ env, cancelDelayMs });
  const manager = console_.addUser('manager', ['release-managers']);
  const viewer = console_.addUser('viewer', ['viewers']);
  for (const thing of [THING, OTHER_THING]) {
    console_.fake.addThing(thing);
    console_.fake.device(thing).report({
      fw: { version: '1.19.3+0', confirmed: true },
      uptime: 60,
      golden: { version: null, counter: 0, state: 'none' },
    });
  }
  const releases = {};
  async function release(version, fill) {
    const built = builtImage(version, fill);
    const response = await console_.call('POST', '/api/firmware', {
      as: manager,
      body: { filename: 'zephyr.signed.bin', data: built.image.toString('base64') },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    releases[version] = built;
    return built;
  }
  const uploadRecord = (version, bytes, as = manager) =>
    console_.call('POST', `/api/firmware/${encodeURIComponent(version)}/golden`, {
      as,
      body: { record: bytes.toString('base64') },
    });
  const recordFor = (version, counter, extra = {}) =>
    record({ version, size: releases[version].image.length, hash: releases[version].hash, counter, ...extra });
  const promote = (version, things, as = manager) =>
    console_.call('POST', '/api/golden/promotions', { as, body: { version, things, note: 'golden' } });
  return { ...console_, manager, viewer, release, uploadRecord, recordFor, promote };
}

test('a record parses as the board reads it, and its job id names version and counter', () => {
  const built = builtImage('1.19.3+0');
  const bytes = record({ version: '1.19.3+0', size: built.image.length, hash: built.hash, counter: 3 });
  const parsed = parseRecord(bytes);
  assert.equal(parsed.version, '1.19.3+0');
  assert.equal(parsed.counter, 3);
  assert.equal(parsed.imageHash, built.hash.toString('hex'));
  assert.throws(() => parseRecord(bytes.subarray(1)), { code: 'record_size' });
  const trailing = Buffer.from(bytes);
  trailing[RECORD_SIZE - 1] = 1;
  if (trailing[56] < 72) assert.throws(() => parseRecord(trailing), { code: 'record_format' });

  const id = buildGoldenJobId('1.19.3+0', 3, Date.UTC(2026, 10, 11, 9, 0, 0), 'abcd');
  assert.equal(id, 'gold-1-19-3-b0-c3-20261111T090000Z-abcd');
  assert.deepEqual(parseGoldenJobId(id), { id, version: '1.19.3+0', counter: 3 });
  assert.equal(parseGoldenJobId('cranium-1-19-3-b0-20261111T090000Z-abcd'), null);
  const longest = buildGoldenJobId('255.255.65535+4294967295', 4294967295, Date.UTC(2026, 10, 11), 'ffff');
  assert.equal(longest.length, 64);
});

test('a board reports its golden image, and nothing else is read from it', () => {
  const golden = { version: '1.19.3+0', counter: 1, state: 'sealed' };
  assert.deepEqual(readGolden({ golden }), golden);
  assert.deepEqual(readGolden({ golden: { version: null, counter: 0, state: 'none' } }), {
    version: null,
    counter: 0,
    state: 'none',
  });
  assert.equal(readGolden({ golden: { ...golden, state: '<script>' } }), null);
  assert.equal(readGolden({ golden: { ...golden, version: 'v1' } }), null);
  assert.equal(readGolden({ golden: { ...golden, counter: -1 } }), null);
  assert.equal(readGolden({}), null);
  assert.deepEqual(readReported({ golden }).golden, golden);
  assert.equal('golden' in readReported({ fw: { version: '1.19.3+0' } }), false);
});

test('a release manager uploads a signed record for a release, once, and it goes on record', async () => {
  const { release, uploadRecord, recordFor, call, manager, viewer } = setup();
  await release('1.19.3+0');

  assert.equal((await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1), viewer)).status, 403);

  const response = await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(response.body.release.golden.counter, 1);
  assert.deepEqual(response.body.release.golden.uploadedBy, { sub: manager.sub, email: manager.email });

  const again = await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 2));
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'golden_record_exists');

  const listed = await call('GET', '/api/firmware', { as: viewer });
  assert.equal(listed.body.releases[0].golden.counter, 1);
  // The bytes stay with the release: the job carries them, the list never does.
  assert.equal(JSON.stringify(listed.body).includes('record'), false);

  const audit = await call('GET', '/api/audit', { as: manager });
  const entry = audit.body.entries.find((item) => item.action === 'firmware.golden_record' && item.outcome === 'ok');
  assert.ok(entry, JSON.stringify(audit.body.entries.map((item) => item.action)));
  assert.equal(entry.target, '1.19.3+0');
});

test('a record is refused unless the golden key signed it for this very release', async () => {
  const { release, uploadRecord, recordFor } = setup();
  const built = await release('1.19.3+0');
  await release('1.19.4+0', 0x5a);

  const cases = [
    ['another key', recordFor('1.19.3+0', 1, { key: otherKey.privateKey }), 422, 'bad_signature'],
    ['the image key', recordFor('1.19.3+0', 1, { key: imageKey.privateKey }), 422, 'bad_signature'],
    ['another release', recordFor('1.19.4+0', 1), 422, 'record_mismatch'],
    [
      'another size',
      record({ version: '1.19.3+0', size: built.image.length + 1, hash: built.hash, counter: 1 }),
      422,
      'record_mismatch',
    ],
    ['too short', recordFor('1.19.3+0', 1).subarray(0, 100), 422, 'invalid_record'],
  ];
  for (const [name, bytes, status, code] of cases) {
    const response = await uploadRecord('1.19.3+0', bytes);
    assert.equal(response.status, status, name);
    assert.equal(response.body.error.code, code, name);
  }
  // A changed counter breaks the signature.
  const changed = recordFor('1.19.3+0', 1);
  changed[8] = 2;
  assert.equal((await uploadRecord('1.19.3+0', changed)).body.error.code, 'bad_signature');
});

test('counters only go up across releases, as they do on a board', async () => {
  const { release, uploadRecord, recordFor } = setup();
  await release('1.19.3+0');
  await release('1.19.4+0', 0x5a);
  assert.equal((await uploadRecord('1.19.4+0', recordFor('1.19.4+0', 5))).status, 201);
  const lower = await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 5));
  assert.equal(lower.status, 409);
  assert.equal(lower.body.error.code, 'counter_not_higher');
  assert.equal((await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 6))).status, 201);
});

test('without a golden key the console takes no record and starts no promotion', async () => {
  const { release, uploadRecord, recordFor, promote, call, viewer } = setup({ golden: false });
  await release('1.19.3+0');
  const response = await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'golden_key_missing');
  assert.equal((await promote('1.19.3+0', [THING])).body.error.code, 'golden_key_missing');
  const listed = await call('GET', '/api/golden/promotions', { as: viewer });
  assert.equal(listed.body.goldenKey.present, false);
});

test('a promotion is one job with the record, to the chosen boards, and shows in the list', async () => {
  const { release, uploadRecord, recordFor, promote, call, fake, viewer, manager } = setup();
  await release('1.19.3+0');
  const bytes = recordFor('1.19.3+0', 1);

  const early = await promote('1.19.3+0', [THING]);
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'no_golden_record');

  assert.equal((await uploadRecord('1.19.3+0', bytes)).status, 201);
  assert.equal((await promote('1.19.3+0', [THING], viewer)).status, 403);

  const response = await promote('1.19.3+0', [THING, OTHER_THING]);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const { promotion } = response.body;
  assert.match(promotion.id, /^gold-1-19-3-b0-c1-\d{8}T\d{6}Z-[0-9a-f]{4}$/);
  assert.equal(promotion.version, '1.19.3+0');
  assert.equal(promotion.counter, 1);
  assert.deepEqual(promotion.things, [OTHER_THING, THING].sort());

  const job = fake.device(THING).nextJob();
  assert.equal(job.jobId, promotion.id);
  assert.deepEqual(job.document, { op: 'golden_promote', v: 1, record: bytes.toString('hex') });
  // The board's buffer for a document is 512 bytes.
  assert.ok(JSON.stringify(job.document).length < 512);

  // A promotion is not a deployment, and a board at work on it takes no other job.
  const deployments = await call('GET', '/api/deployments', { as: viewer });
  assert.equal(
    deployments.body.deployments.some((item) => item.id === promotion.id),
    false
  );
  const busy = await promote('1.19.3+0', [THING]);
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error.code, 'device_busy');

  const listed = await call('GET', '/api/golden/promotions', { as: viewer });
  assert.equal(listed.body.goldenKey.present, true);
  assert.equal(listed.body.promotions[0].id, promotion.id);

  const audit = await call('GET', '/api/audit', { as: manager });
  const entry = audit.body.entries.find((item) => item.action === 'golden.promote' && item.outcome === 'ok');
  assert.ok(entry);
  assert.equal(entry.target, promotion.id);
});

test('a promotion goes to registered boards only, and never of a revoked release', async () => {
  const { release, uploadRecord, recordFor, promote, call, manager } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const stranger = await promote('1.19.3+0', ['cranium-aaaaaaaaaaaaaaaa']);
  assert.equal(stranger.status, 422);
  assert.equal(stranger.body.error.code, 'unknown_device');

  const revoked = await call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
    as: manager,
    body: { reason: 'bad build' },
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  const response = await promote('1.19.3+0', [THING]);
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'release_revoked');
});

test('revoking a release also stops its golden promotion that a board has not taken yet', async () => {
  const { release, uploadRecord, recordFor, promote, call, fake, manager } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const promoted = await promote('1.19.3+0', [THING]);
  assert.equal(promoted.status, 201, JSON.stringify(promoted.body));
  const { id } = promoted.body.promotion;

  const revoked = await call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
    as: manager,
    body: { reason: 'bad build' },
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));

  // The board was offline; it comes back and asks for its next job.
  const next = fake.device(THING).nextJob();
  assert.equal(next, null, `the board is still offered ${next?.jobId}: it would seal the revoked release as golden`);

  const job = fake.jobs.get(id);
  assert.deepEqual([job.status, job.forceCanceled, job.reasonCode], ['CANCELED', true, 'RELEASE_REVOKED']);
  // The answer's deployments are still those alone; the promotion is counted in the activity log, and
  // cancelled on its own job, as its list shows.
  assert.deepEqual(Object.keys(revoked.body).sort(), ['cancelled', 'release']);
  assert.deepEqual(revoked.body.cancelled, []);
  const entry = fake.auditLog().at(-1);
  assert.deepEqual(
    [entry.action, entry.outcome, entry.detail],
    ['firmware.revoke', 'ok', { reason: 'bad build', cancelled: '0' }]
  );
  const listed = await call('GET', '/api/golden/promotions', { as: manager });
  assert.deepEqual(
    listed.body.promotions.map((promotion) => [promotion.id, promotion.status]),
    [[id, 'CANCELED']]
  );
});

// Issue #345, the console's half: a board that answered the promotion IN_PROGRESS may seal it at its restart all
// the same (up to firmware 1.19.4 it hands the record to its bootloader as it takes the job; from 1.19.5 it looks
// once more first, and a cancel stops it only if AWS applied it before that look). Before console 2.31.7 the
// revocation counted such a promotion as cancelled and recorded itself as complete.
test('revoking a release whose promotion a board has taken does not count it as stopped, and says so (#345)', async () => {
  const { release, uploadRecord, recordFor, promote, call, fake, logs, manager } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const { id } = (await promote('1.19.3+0', [THING, OTHER_THING])).body.promotion;
  assert.deepEqual(fake.execution(id, THING).update('IN_PROGRESS'), { accepted: true });
  const revoke = () =>
    call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
      as: manager,
      body: { reason: 'bad build' },
    });
  const stored = () => fake.releases.get(releaseKey(parseVersion('1.19.3+0'))).revoked;

  const revoked = await revoke();
  assert.equal(revoked.status, 500, JSON.stringify(revoked.body));
  assert.equal(revoked.body.error.code, 'revoke_incomplete');
  assert.match(revoked.body.error.message, new RegExp(`job ${id} could not be confirmed as stopped`));
  assert.match(revoked.body.error.message, /Revoke it again to finish/);
  // Not on record as complete, and not logged as a cancelled promotion; the log names the board that took it.
  assert.equal(stored().enforcedAt, undefined);
  assert.equal(
    logs.some((line) => line.event === 'revoke_promotions_cancelled'),
    false
  );
  const unconfirmed = logs.filter((line) => line.event === 'cancel_unconfirmed');
  assert.deepEqual(
    unconfirmed.map((line) => [line.level, line.deployment, line.accepted, line.taken]),
    [['error', id, true, [THING]]]
  );
  const entry = fake.auditLog().at(-1);
  assert.deepEqual([entry.action, entry.outcome, entry.detail.incomplete], ['firmware.revoke', 'error', 'cancel']);
  // Cancelled with force all the same: the board that had not asked yet is never offered it.
  const job = fake.jobs.get(id);
  assert.deepEqual([job.status, job.forceCanceled, job.reasonCode], ['CANCELED', true, 'RELEASE_REVOKED']);
  assert.equal(fake.device(OTHER_THING).nextJob(), null);

  // AWS has applied the cancellation: the board is no longer at work on the job, and revoking again finishes.
  const again = await revoke();
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.deepEqual(again.body.cancelled, []);
  assert.ok(stored().enforcedAt);
});

test('a promotion a board is still at work on while AWS applies the cancel reads as not stopped until it has', async () => {
  const { release, uploadRecord, recordFor, promote, call, fake, logs, manager, advance } = setup({
    cancelDelayMs: 10_000,
  });
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const { id } = (await promote('1.19.3+0', [THING])).body.promotion;
  assert.deepEqual(fake.execution(id, THING).update('IN_PROGRESS'), { accepted: true });
  const revoke = () =>
    call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
      as: manager,
      body: { reason: 'bad build' },
    });

  const first = await revoke();
  assert.equal(first.status, 500, JSON.stringify(first.body));
  assert.equal(first.body.error.code, 'revoke_incomplete');
  // Revoked again while AWS is still stopping the board: the job is CANCELED, its board still IN_PROGRESS.
  advance(5_000);
  const second = await revoke();
  assert.equal(second.status, 500, JSON.stringify(second.body));
  assert.equal(second.body.error.code, 'revoke_incomplete');
  assert.match(second.body.error.message, new RegExp(id));
  assert.deepEqual(
    logs.filter((line) => line.event === 'cancel_unconfirmed').map((line) => line.taken),
    [[THING], [THING]]
  );
  advance(5_000);
  const third = await revoke();
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.ok(fake.releases.get(releaseKey(parseVersion('1.19.3+0'))).revoked.enforcedAt);
});

test('a board at work on a promotion before a repeated revoke is named even when that revoke is what stops it', async () => {
  const { release, uploadRecord, recordFor, promote, call, fake, logs, manager, advance } = setup({
    cancelDelayMs: 10_000,
  });
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const { id } = (await promote('1.19.3+0', [THING])).body.promotion;
  assert.deepEqual(fake.execution(id, THING).update('IN_PROGRESS'), { accepted: true });
  const revoke = () =>
    call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
      as: manager,
      body: { reason: 'bad build' },
    });
  assert.equal((await revoke()).status, 500);
  // Revoked again just before AWS applies the first cancel, which lands while this request is running: the board
  // was IN_PROGRESS when it looked, and CANCELED by the time it reads the executions again. Only the executions
  // read before the call (cancelUnfinished's `before`) still name it.
  advance(9_999);
  const cancel = fake.cancelJob;
  fake.cancelJob = async (input) => {
    const result = await cancel(input);
    advance(1);
    return result;
  };
  let second;
  try {
    second = await revoke();
  } finally {
    fake.cancelJob = cancel;
  }
  assert.equal(second.status, 500, JSON.stringify(second.body));
  assert.equal(second.body.error.code, 'revoke_incomplete');
  assert.match(second.body.error.message, new RegExp(id));
  assert.equal(fake.releases.get(releaseKey(parseVersion('1.19.3+0'))).revoked.enforcedAt, undefined);
  assert.equal(
    logs.some((line) => line.event === 'revoke_promotions_cancelled'),
    false
  );
  assert.deepEqual(logs.filter((line) => line.event === 'cancel_unconfirmed').at(-1).taken, [THING]);
  // The first cancel landed while the second revocation ran, so only `before` still names the board.
  assert.equal(fake.execution(id, THING).get().status, 'CANCELED');
});

test('a promotion a board takes while it is being made, as its release is revoked, is not said to be stopped (#345)', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const create = fake.createJob;
  fake.createJob = async (input) => {
    const result = await create(input);
    // The board hears of the job at once and takes it, before the request reads the release again.
    assert.deepEqual(fake.execution(input.jobId, THING).update('IN_PROGRESS'), { accepted: true });
    return result;
  };
  let response;
  try {
    response = await revokedWhileMade(fake, () => promote('1.19.3+0', [THING]));
  } finally {
    fake.createJob = create;
  }
  const [job] = [...fake.jobs.values()];
  assert.deepEqual([job.status, job.forceCanceled], ['CANCELED', true]);
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'revoke_incomplete');
  assert.match(response.body.error.message, new RegExp(`promotion ${job.jobId} was cancelled, but board ${THING}`));
  assert.match(response.body.error.message, /may still make this release its golden image/);
});

test('a promotion made as its release is revoked, whose boards cannot be read after its cancel, is not said to be stopped', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const cancel = fake.cancelJob;
  fake.cancelJob = async (input) => {
    const result = await cancel(input);
    fake.failNext('listJobExecutionsForJob');
    return result;
  };
  let response;
  try {
    response = await revokedWhileMade(fake, () => promote('1.19.3+0', [THING]));
  } finally {
    fake.cancelJob = cancel;
  }
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'revoke_incomplete');
  assert.match(response.body.error.message, /its boards could not be read/);
});

test('a release revoked while its promotion is being created wins', async () => {
  const { release, uploadRecord, recordFor, promote, fake, manager } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const response = await revokedWhileMade(fake, () => promote('1.19.3+0', [THING]));

  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'release_revoked');
  const [job] = [...fake.jobs.values()];
  assert.ok(parseGoldenJobId(job.jobId) !== null);
  assert.deepEqual(
    [job.status, job.forceCanceled, job.reasonCode, job.comment],
    ['CANCELED', true, 'RELEASE_REVOKED', manager.sub]
  );
  assert.equal(fake.device(THING).nextJob(), null);
  const entry = fake.auditLog().at(-1);
  assert.deepEqual([entry.target, entry.outcome, entry.detail.code], [job.jobId, 'rejected', 'release_revoked']);
});

test('a promotion whose own cancel is throttled says so with its id, and revoking again stops it', async () => {
  const context = setup();
  const { release, uploadRecord, recordFor, promote, call, fake, manager } = context;
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const cancel = fake.cancelJob;
  fake.cancelJob = async () => {
    throw Object.assign(new Error('CancelJob: Rate exceeded'), { name: 'AwsError', code: 'throttled' });
  };
  const { response, revocation } = await revokedThroughTheConsoleWhileMade(context, () => promote('1.19.3+0', [THING]));
  fake.cancelJob = cancel;

  // The revocation saw no job and is on record as complete.
  assert.equal(revocation.status, 200, JSON.stringify(revocation.body));
  assert.deepEqual(revocation.body.cancelled, []);
  const done = fake.releases.get(releaseKey(parseVersion('1.19.3+0'))).revoked;
  assert.ok(done.enforcedAt);

  const [job] = [...fake.jobs.values()];
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'revoke_incomplete');
  assert.match(response.body.error.message, new RegExp(`promotion ${job.jobId} could not be cancelled`));
  assert.match(response.body.error.message, /Revoke it again to finish/);
  // Still live: nothing else has cancelled it.
  assert.equal(fake.device(THING).nextJob()?.jobId, job.jobId);

  // Revoking again, as the promoter was told, stops it and says so.
  const again = await call('POST', `/api/firmware/${encodeURIComponent('1.19.3+0')}/revoke`, {
    as: manager,
    body: { reason: 'bad build' },
  });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.deepEqual(again.body.cancelled, []);
  assert.equal(fake.jobs.get(job.jobId).status, 'CANCELED');
  assert.equal(fake.device(THING).nextJob(), null);
  assert.deepEqual(fake.releases.get(releaseKey(parseVersion('1.19.3+0'))).revoked, done);
  const entry = fake.auditLog().at(-1);
  assert.deepEqual(
    [entry.action, entry.target, entry.outcome, entry.detail],
    ['firmware.revoke', '1.19.3+0', 'ok', { cancelled: '0' }]
  );
});

test('a promotion whose own cancel is refused never says it was cancelled', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const cancel = fake.cancelJob;
  fake.cancelJob = async () => ({ ok: false, reason: 'refused', detail: 'InvalidRequestException' });
  const response = await revokedWhileMade(fake, () => promote('1.19.3+0', [THING]));
  fake.cancelJob = cancel;

  const [job] = [...fake.jobs.values()];
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'revoke_incomplete');
  assert.doesNotMatch(response.body.error.message, /was cancelled/);
  assert.match(response.body.error.message, new RegExp(job.jobId));
  assert.equal(fake.device(THING).nextJob()?.jobId, job.jobId);
});

test('a promotion whose own cancel is refused because the revocation cancelled it first says cancelled', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  const cancel = fake.cancelJob;
  fake.cancelJob = async (input) => {
    await cancel(input);
    return { ok: false, reason: 'refused', detail: 'InvalidRequestException' };
  };
  const response = await revokedWhileMade(fake, () => promote('1.19.3+0', [THING]));
  fake.cancelJob = cancel;

  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'release_revoked');
  assert.equal(fake.device(THING).nextJob(), null);
});

test("a board's golden image is on its page and in the list of boards", async () => {
  const { fake, call, viewer } = setup();
  fake.device(THING).report({ golden: { version: '1.19.3+0', counter: 1, state: 'sealed' } });
  const one = await call('GET', `/api/devices/${THING}`, { as: viewer });
  assert.deepEqual(one.body.device.golden, { version: '1.19.3+0', counter: 1, state: 'sealed' });
  const all = await call('GET', '/api/devices', { as: viewer });
  const listed = all.body.devices.find((device) => device.thing === THING);
  assert.deepEqual(listed.golden, { version: '1.19.3+0', counter: 1, state: 'sealed' });
});

test('a board whose firmware cannot take a promotion is named, and no job is made', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  // A board on firmware before 1.19.4 reports no golden image.
  fake.addThing('cranium-00000000000000ee');
  fake.device('cranium-00000000000000ee').report({ fw: { version: '1.19.3+0', confirmed: true }, uptime: 60 });
  const response = await promote('1.19.3+0', [THING, 'cranium-00000000000000ee']);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'golden_unsupported');
  assert.match(response.body.error.message, /needs firmware 1\.19\.3/);
  assert.match(response.body.error.message, /cranium-00000000000000ee/);
  assert.equal(fake.device(THING).nextJob(), null);
});

test('a promotion goes only to boards that run the release', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  // A board on another release, though its shadow still has a golden report.
  fake.device(OTHER_THING).report({ fw: { version: '1.19.4+0', confirmed: true } });
  const response = await promote('1.19.3+0', [THING, OTHER_THING]);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.code, 'golden_not_running');
  assert.match(response.body.error.message, new RegExp(OTHER_THING));
  assert.equal(fake.device(THING).nextJob(), null);
});

test('a board gone back to older firmware keeps its golden report, and still gets no job', async () => {
  const { release, uploadRecord, recordFor, promote, fake } = setup();
  await release('1.19.3+0');
  await uploadRecord('1.19.3+0', recordFor('1.19.3+0', 1));
  // Its shadow still says golden, from when it ran 1.19.3: the running version decides.
  fake.device(OTHER_THING).report({ fw: { version: '1.19.2+0', confirmed: true } });
  const response = await promote('1.19.3+0', [OTHER_THING]);
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'golden_not_running');
});

test('a release before 1.19.3 can never become golden: no record, no promotion', async () => {
  const { release, uploadRecord, recordFor, promote } = setup();
  await release('1.19.2+0', 0x33);
  const upload = await uploadRecord('1.19.2+0', recordFor('1.19.2+0', 1));
  assert.equal(upload.status, 422);
  assert.equal(upload.body.error.code, 'golden_release_too_old');
  assert.match(upload.body.error.message, /1\.19\.3\+0 and later/);
  const sent = await promote('1.19.2+0', [THING]);
  assert.equal(sent.status, 422);
  assert.equal(sent.body.error.code, 'golden_release_too_old');
});

test('the releases list says whether the stack has a golden key', async () => {
  const withKey = setup();
  assert.deepEqual((await withKey.call('GET', '/api/firmware', { as: withKey.viewer })).body.goldenKey, {
    present: true,
  });
  const without = setup({ golden: false });
  assert.deepEqual((await without.call('GET', '/api/firmware', { as: without.viewer })).body.goldenKey, {
    present: false,
  });
});
