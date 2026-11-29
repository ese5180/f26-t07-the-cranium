// The rollout tick's sweep of golden image promotions (handlers/golden-sweep.mjs, tick.mjs; issues #347
// and #344): an open gold-* job of a revoked release is cancelled with force by the next run, whatever
// the request that made it and the revocation missed. Every key here is made by the test, in memory.

import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';

import { releaseKey } from '../src/handlers/firmware.mjs';
import { SWEEP_COMMENT, createGoldenSweep } from '../src/handlers/golden-sweep.mjs';
import { RECORD_SIZE, buildGoldenJobId, parseGoldenJobId } from '../src/lib/golden.mjs';
import { buildJobId } from '../src/lib/jobs.mjs';
import { parseVersion } from '../src/lib/mcuboot.mjs';
import { createRolloutTick } from '../src/tick.mjs';
import { createTestConsole, manualTimers } from './fake-aws.mjs';
import { fleetConsole } from './fleet-world.mjs';
import { buildImage, imageKey, keyEnv } from './images.mjs';

const THING = 'cranium-fe5b26c0c5b1dcd7';
const OTHER_THING = 'cranium-0123456789abcdef';
const V = '1.19.3+0';
const QUIET = { checked: 0, advanced: 0, stopped: 0, done: 0, failed: 0 };

const key = imageKey();
const goldenKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const goldenKeyDer = goldenKey.publicKey.export({ type: 'spki', format: 'der' });

/** A promotion record, as tools/golden_promote.py sign writes it, for a release as the console holds it. */
function recordOf(release, counter) {
  const { major, minor, revision, build } = parseVersion(release.version);
  const body = Buffer.alloc(56);
  body.write('CGLD', 0, 'ascii');
  body[4] = 1;
  body.writeUInt32LE(counter, 8);
  body.writeUInt32LE(release.size, 12);
  body[16] = major;
  body[17] = minor;
  body.writeUInt16LE(revision, 18);
  body.writeUInt32LE(build, 20);
  Buffer.from(release.imageHash, 'hex').copy(body, 24);
  const signature = sign('sha256', body, { key: goldenKey.privateKey, dsaEncoding: 'der' });
  const out = Buffer.alloc(RECORD_SIZE);
  body.copy(out, 0);
  out[56] = signature.length;
  signature.copy(out, 58);
  return out;
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

function setup(options = {}) {
  const env = { ...keyEnv(key), GOLDEN_PUBLIC_KEY_B64: goldenKeyDer.toString('base64') };
  const console_ = createTestConsole({ ...options, env });
  const { fake } = console_;
  const manager = console_.addUser('manager', ['release-managers']);
  for (const thing of [THING, OTHER_THING]) {
    fake.addThing(thing);
    fake.device(thing).report({
      fw: { version: V, confirmed: true },
      uptime: 60,
      golden: { version: null, counter: 0, state: 'none' },
    });
  }
  const tickLogs = [];
  const tick = createRolloutTick({
    aws: fake,
    config: console_.config,
    now: () => console_.clock.ms,
    log: (line) => tickLogs.push(line),
  });
  const sweepLogs = [];
  const { sweep } = createGoldenSweep({ aws: fake, log: (line) => sweepLogs.push(line) });

  async function release(version) {
    const response = await console_.call('POST', '/api/firmware', {
      as: manager,
      body: { filename: 'zephyr.signed.bin', data: buildImage({ version, key }).toString('base64') },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.release;
  }
  /** A release with its promotion record, ready to promote. */
  async function ready(version = V, counter = 1) {
    const made = await release(version);
    const stored = await console_.call('POST', `/api/firmware/${encodeURIComponent(version)}/golden`, {
      as: manager,
      body: { record: recordOf(made, counter).toString('base64') },
    });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
  }
  const promote = (things, version = V) =>
    console_.call('POST', '/api/golden/promotions', { as: manager, body: { version, things, note: 'golden' } });
  const revoke = (version = V) =>
    console_.call('POST', `/api/firmware/${encodeURIComponent(version)}/revoke`, {
      as: manager,
      body: { reason: 'bad build' },
    });
  /** Revoked in the table only: as if the revocation's listing had missed the promotion. */
  const markRevoked = (version = V) =>
    fake.markReleaseRevoked({
      sk: releaseKey(parseVersion(version)),
      revoked: { by: { sub: 'x', email: '' }, at: 'now', reason: 'r' },
    });
  /** A job put straight into AWS IoT, with an id of the test's choosing. */
  const rawJob = (jobId, thing = OTHER_THING) =>
    fake.createJob({
      jobId,
      things: [thing],
      document: '{"op":"golden_promote","v":1}',
      description: 'test',
      urlExpiresInSec: 3600,
      inProgressTimeoutMinutes: 30,
    });
  const callsFrom = (start, method) => fake.calls.slice(start).filter((call) => call.method === method);
  return {
    ...console_,
    manager,
    tick,
    tickLogs,
    sweep,
    sweepLogs,
    release,
    ready,
    promote,
    revoke,
    markRevoked,
    rawJob,
    callsFrom,
  };
}

test('an open promotion of a revoked release is cancelled by the next tick, with force, and offered to no board', async () => {
  const world = setup();
  await world.ready();
  const made = await world.promote([THING]);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const { id } = made.body.promotion;
  // Revoked after the promotion's own re-read, and the revocation's listing missed the job.
  assert.equal((await world.markRevoked()).ok, true);
  assert.equal(world.fake.device(THING).nextJob()?.jobId, id);

  // What a run returns is unchanged: there are no rollouts.
  assert.deepEqual(await world.tick(), QUIET);
  const job = world.fake.jobs.get(id);
  assert.deepEqual(
    [job.status, job.forceCanceled, job.reasonCode, job.comment],
    ['CANCELED', true, 'RELEASE_REVOKED', SWEEP_COMMENT]
  );
  assert.equal(world.fake.device(THING).nextJob(), null);
  assert.deepEqual(
    world.tickLogs.filter((line) => line.event === 'golden_sweep_cancelled'),
    [{ event: 'golden_sweep_cancelled', versions: [V], promotions: [id] }]
  );
  // The promotions page says so too, and nothing is left to cancel on the next run.
  const listed = await world.call('GET', '/api/golden/promotions', { as: world.manager });
  assert.equal(listed.body.promotions.find((promotion) => promotion.id === id)?.status, 'CANCELED');
  assert.deepEqual(await world.sweep(), { open: 0, cancelled: [], unconfirmed: [], failed: [] });
});

test('only promotions of a revoked release or of none are cancelled: other versions, look-alikes and deployments stay', async () => {
  const world = setup();
  await world.ready();
  const { id: promoted } = (await world.promote([THING])).body.promotion;
  for (const version of ['1.19.3+1', '1.19.4+0', '1.19.30+0']) await world.release(version);
  const at = world.clock.ms;
  const gold = (version, counter, suffix) => buildGoldenJobId(version, counter, at, suffix);
  const ids = {
    second: gold(V, 1, 'ffff'),
    noRelease: gold('1.19.9+0', 3, 'a1b2'),
    build1: gold('1.19.3+1', 2, 'a1b2'),
    active: gold('1.19.4+0', 2, 'a1b2'),
    longer: gold('1.19.30+0', 2, 'a1b2'),
    cancelledBefore: gold(V, 1, 'eeee'),
  };
  for (const jobId of Object.values(ids)) assert.deepEqual(await world.rawJob(jobId), { ok: true });
  await world.fake.cancelJob({ jobId: ids.cancelledBefore, force: true, reasonCode: 'TEST', comment: 'test' });
  // Not promotions at all (lib/golden.mjs parseGoldenJobId): a counter of 0, a leading zero, a suffix after the hex.
  const nearMisses = [
    `gold-1-19-3-b0-c0-20261010T221500Z-a1b2`,
    `gold-01-19-3-b0-c1-20261010T221500Z-a1b2`,
    `gold-1-19-3-b0-c1-20261010T221500Z-a1b2x`,
  ];
  // A deployment of the revoked release: the revocation's to cancel, not the sweep's.
  const deployment = buildJobId(parseVersion(V), at, 'a1b2');
  for (const jobId of [...nearMisses, deployment]) {
    assert.equal(parseGoldenJobId(jobId), null);
    assert.deepEqual(await world.rawJob(jobId), { ok: true });
  }
  assert.equal((await world.markRevoked()).ok, true);

  const start = world.fake.calls.length;
  const swept = await world.sweep();
  const cancelled = [promoted, ids.second, ids.noRelease].sort();
  assert.deepEqual(swept, { open: 6, cancelled, unconfirmed: [], failed: [] });
  // Each version's release read once, and only the open promotions of the two without an active one cancelled.
  assert.deepEqual(
    world
      .callsFrom(start, 'getRelease')
      .map((call) => call.args[0])
      .sort(),
    ['1.19.3+0', '1.19.3+1', '1.19.4+0', '1.19.9+0', '1.19.30+0']
      .map((version) => releaseKey(parseVersion(version)))
      .sort()
  );
  assert.deepEqual(
    world
      .callsFrom(start, 'cancelJob')
      .map((call) => call.args[0])
      .sort((a, b) => (a.jobId < b.jobId ? -1 : 1)),
    cancelled.map((jobId) => ({ jobId, force: true, reasonCode: 'RELEASE_REVOKED', comment: SWEEP_COMMENT }))
  );
  for (const jobId of [ids.build1, ids.active, ids.longer, ...nearMisses, deployment]) {
    assert.equal(world.fake.jobs.get(jobId).status, 'IN_PROGRESS', jobId);
  }
  assert.equal(world.fake.jobs.get(ids.cancelledBefore).reasonCode, 'TEST');
  assert.deepEqual(world.sweepLogs, [
    { event: 'golden_sweep_cancelled', versions: ['1.19.3+0', '1.19.9+0'], promotions: cancelled },
  ]);
});

test('with no promotion open, a run reads no release and cancels nothing', async () => {
  const world = setup();
  assert.deepEqual(await world.sweep(), { open: 0, cancelled: [], unconfirmed: [], failed: [] });
  await world.ready();
  // A promotion the revocation cancelled, a deployment still open, and a promotion that is over.
  const { id } = (await world.promote([THING])).body.promotion;
  assert.equal((await world.revoke()).status, 200);
  assert.equal(world.fake.jobs.get(id).status, 'CANCELED');
  assert.deepEqual(await world.rawJob(buildJobId(parseVersion(V), world.clock.ms, 'a1b2')), { ok: true });
  const start = world.fake.calls.length;
  assert.deepEqual(await world.sweep(), { open: 0, cancelled: [], unconfirmed: [], failed: [] });
  assert.deepEqual(
    world.fake.calls.slice(start).map((call) => call.method),
    ['listJobs']
  );
  assert.deepEqual(world.sweepLogs, []);
});

test('a throttled or refused cancel is logged and counted as failed, and the next run cancels it', async () => {
  const world = setup();
  await world.ready();
  const { id } = (await world.promote([THING])).body.promotion;
  await world.markRevoked();

  world.fake.failNext('cancelJob', { code: 'throttled', awsName: 'ThrottlingException' });
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [], failed: [id] });
  assert.equal(world.fake.device(THING).nextJob()?.jobId, id);
  const [throttled] = world.sweepLogs;
  assert.deepEqual(
    [throttled.level, throttled.event, throttled.promotion],
    ['error', 'golden_sweep_cancel_failed', id]
  );
  assert.match(throttled.error, /cancelJob/i);

  // AWS refuses it: still open as far as this run knows, so it is a failure, not a cancel.
  const cancel = world.fake.cancelJob;
  world.fake.cancelJob = async () => ({ ok: false, reason: 'refused', detail: 'InvalidStateTransitionException' });
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [], failed: [id] });
  world.fake.cancelJob = cancel;
  assert.deepEqual(world.sweepLogs[1], {
    level: 'error',
    event: 'golden_sweep_cancel_failed',
    promotion: id,
    reason: 'refused',
  });

  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [id], unconfirmed: [], failed: [] });
  assert.equal(world.fake.device(THING).nextJob(), null);
  assert.deepEqual(await world.sweep(), { open: 0, cancelled: [], unconfirmed: [], failed: [] });
});

test('a job that is gone by the time it is cancelled is neither cancelled nor failed', async () => {
  const world = setup();
  await world.ready();
  await world.promote([THING]);
  await world.markRevoked();
  const cancel = world.fake.cancelJob;
  world.fake.cancelJob = async () => ({ ok: false, reason: 'not_found' });
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [], failed: [] });
  world.fake.cancelJob = cancel;
  assert.deepEqual(world.sweepLogs, []);
});

test('a release that cannot be read is left alone that run, and its promotion is cancelled on the next', async () => {
  const world = setup();
  await world.ready();
  const { id } = (await world.promote([THING])).body.promotion;
  await world.markRevoked();
  world.fake.failNext('getRelease');
  const start = world.fake.calls.length;
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [], failed: [] });
  assert.deepEqual(world.callsFrom(start, 'cancelJob'), []);
  assert.equal(world.fake.device(THING).nextJob()?.jobId, id);
  const [unread] = world.sweepLogs;
  assert.deepEqual([unread.level, unread.event, unread.version], ['warn', 'golden_sweep_release_unread', V]);
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [id], unconfirmed: [], failed: [] });
  assert.equal(world.fake.device(THING).nextJob(), null);
});

// Issue #344, repro 2d of the review of #329: CreateJob is slow and the release is revoked while it waits;
// the revocation lists no job and writes enforcedAt; the promotion's request runs out of time, after which
// its adapter refuses its re-read and its cancel; AWS IoT makes the job anyway. The next tick cancels it.
test('a promotion whose request ran out of time around CreateJob while its release was revoked is cancelled by the next tick', async () => {
  const timers = manualTimers();
  const world = setup({ timers });
  await world.ready();
  const { fake } = world;
  const create = fake.createJob;
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let reached = false;
  fake.createJob = async (input) => {
    reached = true;
    await gate;
    return create(input);
  };
  const pending = world.promote([THING]);
  while (!reached) await turn();
  fake.createJob = create;
  const revoked = await world.revoke();
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.notEqual(revoked.body.release.revoked.enforcedAt, null);
  timers.expire(); // the promotion's request runs out of time
  assert.equal((await pending).status, 500);
  open();
  for (let i = 0; i < 50; i += 1) await turn();
  // What #344 is about: a revoked release offered as a board's golden image.
  const [job] = [...fake.jobs.values()].filter((each) => parseGoldenJobId(each.jobId) !== null);
  assert.equal(job.status, 'IN_PROGRESS');
  assert.equal(fake.device(THING).nextJob()?.jobId, job.jobId);

  assert.deepEqual(await world.tick(), QUIET);
  const after = await fake.describeJob(job.jobId);
  assert.deepEqual([after.status, after.forceCanceled, after.reasonCode], ['CANCELED', true, 'RELEASE_REVOKED']);
  assert.equal(fake.device(THING).nextJob(), null);
  assert.deepEqual(
    world.tickLogs.filter((line) => line.event === 'golden_sweep_cancelled'),
    [{ event: 'golden_sweep_cancelled', versions: [V], promotions: [job.jobId] }]
  );
});

// Issue #346's suspicion: ListJobs does not show a promotion made a moment earlier while the revocation
// lists the jobs, and the promotion's own re-read saw the release still active.
test('a promotion that the revocation did not see listed is cancelled by the next tick', async () => {
  const world = setup();
  await world.ready();
  const { fake } = world;
  const made = await world.promote([THING]);
  assert.equal(made.status, 201);
  const { id } = made.body.promotion;
  const list = fake.listJobs;
  fake.listJobs = async () => (await list()).filter((job) => parseGoldenJobId(job.jobId) === null);
  const revoked = await world.revoke();
  fake.listJobs = list;
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.deepEqual(revoked.body.cancelled, []);
  assert.notEqual(revoked.body.release.revoked.enforcedAt, null);
  assert.equal(fake.device(THING).nextJob()?.jobId, id);

  assert.deepEqual(await world.tick(), QUIET);
  assert.equal(fake.jobs.get(id).status, 'CANCELED');
  assert.equal(fake.device(THING).nextJob(), null);
  assert.deepEqual(
    world.tickLogs.filter((line) => line.event === 'golden_sweep_cancelled'),
    [{ event: 'golden_sweep_cancelled', versions: [V], promotions: [id] }]
  );
});

test('a sweep that fails is logged and the rollouts still move on in the same run', async () => {
  const world = fleetConsole();
  const boards = ['cranium-00000000000000aa', 'cranium-00000000000000bb', 'cranium-00000000000000cc'];
  for (const thing of boards) world.online(thing, '1.12.0+0');
  await world.release('1.13.0+0');
  const { rollout } = (await world.call('POST', '/api/rollouts', { version: '1.13.0+0', target: { kind: 'fleet' } }))
    .body;
  const [canary] = rollout.canary.things;
  world.finish(rollout.canary.job, canary, 'SUCCEEDED', '1.13.0+0');
  world.advance(60_000);
  // The run's first listing of the jobs is the sweep's: it fails, once.
  world.fake.failNext('listJobs');
  assert.deepEqual(await world.tick(), { checked: 1, advanced: 1, stopped: 0, done: 0, failed: 0 });
  const failed = world.tickLogs.filter((line) => line.event === 'golden_sweep_failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].level, 'error');
  assert.match(failed[0].error, /listJobs/i);
  assert.equal(
    world.tickLogs.some((line) => line.event === 'schedules_not_read'),
    false
  );
});

// Issue #345, the console's half: a board that answered the promotion IN_PROGRESS may seal it at its restart
// all the same (up to firmware 1.19.4 it hands the record to its bootloader as it takes the job), so the sweep
// must not count such a promotion as cancelled. Before console 2.31.7 it did, and logged it as cancelled.
for (const { name, cancelDelayMs } of [
  { name: 'AWS applies the cancel at once', cancelDelayMs: 0 },
  { name: 'AWS applies the cancel 10 s later', cancelDelayMs: 10_000 },
]) {
  test(`a promotion that a board took before the tick cancelled it is not counted as cancelled (#345; ${name})`, async () => {
    const world = setup({ cancelDelayMs });
    await world.ready();
    const { id } = (await world.promote([THING, OTHER_THING])).body.promotion;
    // THING takes it, as firmware 1.19.3 does (no step); OTHER_THING has not asked yet.
    assert.deepEqual(world.fake.execution(id, THING).update('IN_PROGRESS'), { accepted: true });
    await world.markRevoked();

    assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [id], failed: [] });
    const job = world.fake.jobs.get(id);
    assert.deepEqual([job.status, job.forceCanceled, job.reasonCode], ['CANCELED', true, 'RELEASE_REVOKED']);
    // Only the board that had taken it is named, and nothing says it was cancelled.
    assert.deepEqual(world.sweepLogs, [
      { level: 'warn', event: 'golden_sweep_cancel_unconfirmed', promotion: id, taken: [THING] },
    ]);
    world.advance(cancelDelayMs);
    assert.equal(world.fake.device(OTHER_THING).nextJob(), null);
    // The job is CANCELED: the next run does not look at it again.
    assert.deepEqual(await world.sweep(), { open: 0, cancelled: [], unconfirmed: [], failed: [] });
  });
}

test('a promotion whose executions cannot be read after the tick cancelled it is not counted as cancelled', async () => {
  const world = setup();
  await world.ready();
  const { id } = (await world.promote([THING])).body.promotion;
  await world.markRevoked();
  world.fake.failNext('listJobExecutionsForJob');
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [], unconfirmed: [id], failed: [] });
  assert.equal(world.fake.jobs.get(id).status, 'CANCELED');
  const [line] = world.sweepLogs;
  assert.deepEqual([line.level, line.event, line.promotion], ['warn', 'golden_sweep_cancel_unconfirmed', id]);
  assert.match(line.error, /listJobExecutionsForJob/i);
  assert.equal(world.sweepLogs.length, 1);
});

test('a promotion that a board finished, beside one still queued, is cancelled and the board is named at error level', async () => {
  // A board that SUCCEEDED has sealed it already, before or after the revocation (the sweep cannot tell; most
  // likely after, since the sweep only sees promotions the revocation missed): no cancel can undo that, and it
  // is not at work on the job any more. The other board never took it. Before console 2.31.8 the only line
  // was golden_sweep_cancelled, at info level, so nothing said a board's golden image may be the revoked release.
  const world = setup();
  await world.ready();
  const { id } = (await world.promote([THING, OTHER_THING])).body.promotion;
  const board = world.fake.execution(id, THING);
  assert.deepEqual(board.update('IN_PROGRESS'), { accepted: true });
  assert.deepEqual(board.update('SUCCEEDED'), { accepted: true });
  await world.markRevoked();
  assert.deepEqual(await world.sweep(), { open: 1, cancelled: [id], unconfirmed: [], failed: [] });
  const [sealed, cancelled, ...rest] = world.sweepLogs;
  assert.deepEqual(
    [sealed.level, sealed.event, sealed.promotion, sealed.sealed],
    ['error', 'golden_sweep_promotion_sealed', id, [THING]]
  );
  assert.match(sealed.note, /most likely after the revocation/);
  assert.deepEqual(cancelled, { event: 'golden_sweep_cancelled', versions: [V], promotions: [id] });
  assert.deepEqual(rest, []);
});
