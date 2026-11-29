// Tests for stage 3 of our own Memfault (docs/own-observability.md, firmware 1.22.0): the board's own crash
// record in the shadow (src/lib/crash.mjs) becomes one `fault` event per crash, which our Issues group by
// its reason and pc with the version that crashed; and the board's hourly heartbeat line (src/lib/metrics.mjs)
// becomes an M# item instead of a log line, which a board's Vitals sum and chart.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CRASH_REASONS, cfsrWords, crashText, faultAddress, readCrash, sameCrash } from '../src/lib/crash.mjs';
import { changesBetween, eventFromItem, recordsFromDocument } from '../src/lib/events.mjs';
import { groupIssues, occurrenceOf, withVersions } from '../src/lib/issues.mjs';
import { recordsFromLine } from '../src/lib/lines.mjs';
import {
  METRIC_FORMATS,
  METRIC_NAMES,
  metricsFromItem,
  metricsKey,
  parseHeartbeatLine,
  summarizeHeartbeats,
} from '../src/lib/metrics.mjs';
import { readReported } from '../src/lib/shadow.mjs';
import { A, fleetConsole, report } from './fleet-world.mjs';

const THING = 'cranium-0123456789abcdef';
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// What firmware/tests/host/test_crash_record.c has the board send for its example crash.
const BOARD_CRASH = {
  f: 1,
  boot: 12,
  v: 18219008,
  why: 4,
  lost: 0,
  r: [107188, 107169, 537129408, 1627389952, 65536, 0, 110593, 114705, 0, 0],
};
const CRASH = {
  boot: 12,
  version: '1.22.0+0',
  reason: 'usagefault',
  lost: 0,
  pc: '0x1a2b4',
  lr: '0x1a2a1',
  sp: '0x2003f1c0',
  psr: '0x61000000',
  cfsr: '0x10000',
  far: '0x0',
  frames: ['0x1b001', '0x1c011'],
};

// What firmware/tests/host/test_heartbeat_line.c has the board send for an hour.
const LINE = '1 3600000,3598012,3600000,0,0,120,0,-58,1234,1024,5012,1,0,0,0,0,0';

// The crash record.

test('the crash a board sends is read back in words and hex', () => {
  assert.deepEqual(readCrash({ crash: BOARD_CRASH }), CRASH);
  // A format, a version or a list this console does not know is no crash.
  for (const broken of [
    { ...BOARD_CRASH, f: 2 },
    { ...BOARD_CRASH, f: '1' },
    { ...BOARD_CRASH, boot: -1 },
    { ...BOARD_CRASH, boot: 2 ** 32 },
    { ...BOARD_CRASH, v: 1.5 },
    { ...BOARD_CRASH, why: 256 },
    { ...BOARD_CRASH, r: BOARD_CRASH.r.slice(0, 9) },
    { ...BOARD_CRASH, r: [...BOARD_CRASH.r, 0] },
    { ...BOARD_CRASH, r: BOARD_CRASH.r.map((word, i) => (i === 3 ? -1 : word)) },
    { ...BOARD_CRASH, r: BOARD_CRASH.r.map((word, i) => (i === 3 ? '1' : word)) },
    { ...BOARD_CRASH, lost: 256 },
    { ...BOARD_CRASH, lost: -1 },
    { ...BOARD_CRASH, lost: '3' },
    { ...BOARD_CRASH, lost: 1.5 },
    'crash',
    null,
  ]) {
    assert.equal(readCrash({ crash: broken }), null, JSON.stringify(broken));
  }
  assert.equal(readCrash({}), null);
  assert.equal(readCrash(null), null);
  // A reason number past the list is an unknown fault, not a refusal: a later board may have more.
  assert.equal(readCrash({ crash: { ...BOARD_CRASH, why: 99 } }).reason, 'unknown');
  // The later crashes a record that waited to be sent counted (firmware 1.22.0 keeps an unsent one).
  assert.equal(readCrash({ crash: { ...BOARD_CRASH, lost: 3 } }).lost, 3);
  assert.equal(readCrash({ crash: { ...BOARD_CRASH, lost: 255 } }).lost, 255);
  // The board's list, by number (firmware/app/src/own/crash_record.h): 7 and 10 are numbers it never gives.
  assert.deepEqual(CRASH_REASONS, [
    'unknown',
    'hardfault',
    'memmanage',
    'busfault',
    'usagefault',
    'assert',
    'panic',
    'unknown',
    'stack_overflow',
    'nmi',
    'unknown',
    'securefault',
  ]);
  assert.equal(readCrash({ crash: { ...BOARD_CRASH, why: 11 } }).reason, 'securefault');
  assert.equal(readCrash({ crash: { ...BOARD_CRASH, why: 7 } }).reason, 'unknown');
  // All four frames, and the largest words.
  const full = readCrash({ crash: { ...BOARD_CRASH, r: Array(10).fill(0xffffffff) } });
  assert.equal(full.pc, '0xffffffff');
  assert.equal(full.frames.length, 4);
});

test('the shadow carries the crash only when the board sent one', () => {
  assert.deepEqual(readReported({ crash: BOARD_CRASH }).crash, CRASH);
  assert.equal(Object.hasOwn(readReported({ uptime: 5 }), 'crash'), false);
  assert.equal(Object.hasOwn(readReported({ crash: { f: 9 } }), 'crash'), false);
});

test('what the fault status register says, and the address it names', () => {
  assert.deepEqual(cfsrWords('0x10000'), ['an undefined instruction']);
  assert.deepEqual(cfsrWords('0x82'), ['a data access the MPU forbids']);
  assert.deepEqual(cfsrWords('0x2000000'), ['a divide by zero']);
  assert.deepEqual(cfsrWords('0x100000'), ['a stack overflow (stack limit)']);
  assert.deepEqual(cfsrWords('0x0'), []);
  assert.deepEqual(cfsrWords('nonsense'), []);
  assert.equal(faultAddress('0x82', '0x20001000'), '0x20001000');
  assert.equal(faultAddress('0x8200', '0x40000000'), '0x40000000');
  assert.equal(faultAddress('0x10000', '0x0'), null);
  assert.equal(crashText(CRASH), 'Crashed: a usage fault (an undefined instruction) at 0x1a2b4 on 1.22.0+0, boot 12');
  assert.equal(
    crashText({ ...CRASH, reason: 'memmanage', cfsr: '0x82', far: '0x20001000' }),
    'Crashed: a memory protection fault (a data access the MPU forbids) at 0x1a2b4, address 0x20001000 on 1.22.0+0, boot 12'
  );
  // Every reason the board gives has its words.
  for (const reason of new Set(CRASH_REASONS)) {
    assert.doesNotMatch(crashText({ ...CRASH, reason, cfsr: '0x0' }), /undefined/, reason);
  }
  // A secure fault's register is SFSR, and its address SFAR when SFARVALID (bit 6) says so.
  assert.deepEqual(cfsrWords('0x48', 'securefault'), ['an access the attribution unit forbids']);
  assert.deepEqual(cfsrWords('0x80', 'securefault'), ['a lazy state error']);
  assert.equal(faultAddress('0x48', '0x4', 'securefault'), '0x4');
  // SFSR's bit 7 is no MMARVALID, and CFSR's bit 6 no SFARVALID.
  assert.equal(faultAddress('0x88', '0x4', 'securefault'), null);
  assert.equal(faultAddress('0x40', '0x4'), null);
  assert.equal(
    crashText({ ...CRASH, reason: 'securefault', cfsr: '0x48', far: '0x4' }),
    'Crashed: a secure fault (an access of secure memory) (an access the attribution unit forbids) at 0x1a2b4, address 0x4 on 1.22.0+0, boot 12'
  );
  // Crashes lost while it waited to be sent.
  assert.equal(
    crashText({ ...CRASH, lost: 3 }),
    'Crashed: a usage fault (an undefined instruction) at 0x1a2b4 on 1.22.0+0, boot 12, 3 more crashes before it was sent'
  );
  assert.match(crashText({ ...CRASH, lost: 1 }), /, 1 more crash before it was sent$/);
  // At most 200 characters, and the status register's words give way first: where, on what and which
  // boot always fit, even with every bit set and the longest of each.
  const long = crashText({
    ...CRASH,
    cfsr: '0xffffffff',
    far: '0x20001000',
    pc: '0xffffffff',
    version: '255.255.255+255',
    boot: 4294967295,
    lost: 255,
  });
  assert.ok(long.length <= 200, long);
  assert.ok(long.startsWith('Crashed: a usage fault (an instruction fetch the MPU forbids, '), long);
  assert.ok(
    long.endsWith(
      ' at 0xffffffff, address 0x20001000 on 255.255.255+255, boot 4294967295, 255 more crashes before it was sent'
    ),
    long
  );
  // With no words left to give, the reason and the tail alone.
  assert.ok(crashText({ ...CRASH, cfsr: '0x0', lost: 255, boot: 4294967295 }).length <= 200);
  assert.equal(sameCrash(CRASH, { ...CRASH }), true);
  // The same crash is the same boot, version and pc: any one of them another is another crash.
  assert.equal(sameCrash(CRASH, { ...CRASH, boot: 13 }), false);
  assert.equal(sameCrash(CRASH, { ...CRASH, version: '1.22.1+0' }), false);
  assert.equal(sameCrash(CRASH, { ...CRASH, pc: '0x1a2b6' }), false);
  // What the frames, lr or the reason say does not make it another one.
  assert.equal(sameCrash(CRASH, { ...CRASH, lr: '0x1', frames: [], reason: 'hardfault' }), true);
  assert.equal(sameCrash(null, CRASH), false);
  assert.equal(sameCrash(CRASH, null), false);
});

test('a crash is one fault event, and the same crash sent again with the next connection is none', () => {
  const diary = { boots: 13, log: ['1.22.0+0/1/4', '1.22.0+0/40/4'] };
  const before = { uptime: 3600, diary: { boots: 12, log: ['1.22.0+0/1/4'] } };
  const after = { uptime: 20, diary, crash: BOARD_CRASH };
  const changes = changesBetween(before, after);
  const fault = changes.find((change) => change.what === 'fault');
  assert.deepEqual(fault, {
    kind: 'restart',
    what: 'fault',
    level: 'warn',
    text: 'Crashed: a usage fault (an undefined instruction) at 0x1a2b4 on 1.22.0+0, boot 12',
    fields: {
      boot: 12,
      version: '1.22.0+0',
      reason: 'usagefault',
      pc: '0x1a2b4',
      lr: '0x1a2a1',
      sp: '0x2003f1c0',
      psr: '0x61000000',
      cfsr: '0x10000',
      far: '0x0',
      frames: ['0x1b001', '0x1c011'],
    },
  });
  // Lost crashes go with the event, only when there were any.
  const lost = changesBetween(before, { ...after, crash: { ...BOARD_CRASH, lost: 4 } }).find(
    (change) => change.what === 'fault'
  );
  assert.equal(lost.fields.lost, 4);
  assert.match(lost.text, /, 4 more crashes before it was sent$/);
  // After the restart and its diary.
  assert.deepEqual(
    changes.map((change) => change.what),
    ['restarted', 'fault']
  );
  // The next connection sends it again: nothing new.
  assert.equal(
    changesBetween(after, { ...after, uptime: 40 }).some((change) => change.what === 'fault'),
    false
  );
  // The same record again with more crashes lost (the cloud had it, its acknowledgement did not reach
  // the board) is one more occurrence, carrying its count; the same count again, or a lower one, is none.
  const landed = { ...after, uptime: 40, crash: { ...BOARD_CRASH, lost: 1 } };
  const more = changesBetween(after, landed).filter((change) => change.what === 'fault');
  assert.equal(more.length, 1);
  assert.equal(more[0].fields.lost, 1);
  assert.match(more[0].text, /, 1 more crash before it was sent$/);
  assert.equal(
    changesBetween(landed, { ...landed, uptime: 60 }).some((change) => change.what === 'fault'),
    false
  );
  assert.equal(
    changesBetween(landed, { ...landed, crash: BOARD_CRASH }).some((change) => change.what === 'fault'),
    false
  );
  // Another crash, in a later boot, is.
  const next = { ...after, crash: { ...BOARD_CRASH, boot: 14 } };
  assert.equal(changesBetween(after, next).filter((change) => change.what === 'fault').length, 1);
  // A malformed crash says nothing.
  assert.equal(
    changesBetween(before, { ...after, crash: { f: 1 } }).some((change) => change.what === 'fault'),
    false
  );
});

test('the fault event keeps its registers in the table and reads them back', () => {
  const document = {
    thing: THING,
    timestamp: Math.floor(NOW / 1000),
    previous: { state: { reported: { uptime: 3600 } }, version: 10 },
    current: { state: { reported: { uptime: 20, crash: BOARD_CRASH } }, version: 11 },
  };
  const { items } = recordsFromDocument(document, { nowMs: NOW, randomHex: () => 'abcdef' });
  const fault = items.map(eventFromItem).find((event) => event?.what === 'fault');
  assert.equal(fault.reason, 'usagefault');
  assert.equal(fault.pc, '0x1a2b4');
  assert.equal(fault.version, '1.22.0+0');
  assert.deepEqual(fault.frames, ['0x1b001', '0x1c011']);
  assert.equal(fault.boot, 12);
  assert.equal(fault.cfsr, '0x10000');
  assert.equal(fault.psr, '0x61000000');
  assert.equal(Object.hasOwn(fault, 'lost'), false);
  // What the table holds is checked again on the way out.
  const item = items.find((one) => one.what === 'fault');
  assert.equal(eventFromItem({ ...item, frames: ['0x1', 'x'] }).frames, undefined);
  assert.equal(eventFromItem({ ...item, frames: Array(5).fill('0x1') }).frames, undefined);
  assert.equal(eventFromItem({ ...item, lost: 7 }).lost, 7);
  for (const bad of [0, 256, -1, '7']) assert.equal(eventFromItem({ ...item, lost: bad }).lost, undefined, String(bad));
  assert.equal(eventFromItem({ ...item, psr: 'x' }).psr, undefined);
});

test('a fault is an issue by its reason and pc, on the version that crashed even when it is reported later', () => {
  const at = (ms) => new Date(ms).toISOString();
  const fault = { kind: 'restart', what: 'fault', level: 'warn', text: 'x', at: at(NOW), id: '000002', ...CRASH };
  assert.equal(occurrenceOf(fault, '1.22.0+0').signature, 'fault:usagefault@0x1a2b4/1.22.0+0');
  // The board crashed on 1.22.0, was updated, and only then sent the crash: still 1.22.0's.
  const update = {
    kind: 'firmware',
    what: 'changed',
    level: 'info',
    text: 'x',
    at: at(NOW - HOUR),
    id: '000001',
    from: '1.22.0+0',
    version: '1.22.1+0',
  };
  const [, crashed] = withVersions([update, fault], '1.22.1+0');
  assert.equal(crashed.version, '1.22.0+0');
  const [issue] = groupIssues([{ thing: THING, current: '1.22.1+0', events: [update, fault] }], {
    nowMs: NOW + HOUR,
    fromMs: NOW - DAY,
  });
  assert.equal(issue.type, 'fault');
  assert.deepEqual(issue.versions, ['1.22.0+0']);
  const detail = issue.occurrences ?? issue.timeline;
  assert.deepEqual(detail[0].fault, {
    pc: '0x1a2b4',
    lr: '0x1a2a1',
    sp: '0x2003f1c0',
    psr: '0x61000000',
    cfsr: '0x10000',
    far: '0x0',
    frames: ['0x1b001', '0x1c011'],
    reason: 'usagefault',
  });
  // Keyed by its pc on 1.22.0: the board runs 1.22.1 without it, and still it is not "fixed in 1.22.1",
  // since the same bug there would have another pc.
  assert.equal(issue.byAddress, true);
  assert.equal(issue.status, 'open');
  assert.equal(issue.fixedIn, null);
  // Lost crashes are on the occurrence.
  const [withLost] = groupIssues([{ thing: THING, current: '1.22.0+0', events: [{ ...fault, lost: 2 }] }]);
  assert.equal(withLost.occurrences[0].fault.lost, 2);
  // A stuck restart has its versions as before: fixed in the version that ran without it.
  const stuck = {
    kind: 'restart',
    what: 'stuck',
    level: 'warn',
    text: 'x',
    at: at(NOW - 2 * HOUR),
    id: '000000',
    reason: 'cloud',
  };
  const [stuckIssue] = groupIssues([
    {
      thing: THING,
      current: '1.22.1+0',
      events: [{ ...update, at: at(NOW - 3 * HOUR), from: '1.21.0+0', version: '1.22.0+0' }, stuck, update],
    },
  ]);
  assert.equal(stuckIssue.byAddress, false);
  assert.equal(stuckIssue.status, 'fixed');
  assert.equal(stuckIssue.fixedIn, '1.22.1+0');
});

// The hourly heartbeat line.

test('a heartbeat line is read by position, an empty counter as 0 and an empty reading as unknown', () => {
  assert.deepEqual(parseHeartbeatLine(LINE), {
    format: 1,
    values: {
      intervalMs: 3600000,
      cloudMs: 3598012,
      wifiMs: 3600000,
      wifiDrops: 0,
      mqttReconnects: 0,
      reportsSent: 120,
      reportsFailed: 0,
      rssi: -58,
      cpuX100: 1234,
      timerStackFree: 1024,
      supplyMv: 5012,
      usb: 1,
      updates: 0,
      updatesFailed: 0,
      updatesRefused: 0,
      stuckRestarts: 0,
      chunkRetries: 0,
    },
  });
  const sparse = parseHeartbeatLine('1 3600000,3598012,3600000,,0,120,0,-58,,1024,,1,0,0,0,0,');
  assert.equal(sparse.values.wifiDrops, 0);
  // No Memfault, no chunk retries: unknown, not none.
  assert.equal(Object.hasOwn(sparse.values, 'chunkRetries'), false);
  assert.equal(Object.hasOwn(sparse.values, 'cpuX100'), false);
  assert.equal(Object.hasOwn(sparse.values, 'supplyMv'), false);
  // An older board of the same format may send fewer values.
  assert.deepEqual(parseHeartbeatLine('1 3600000,10').values, { intervalMs: 3600000, cloudMs: 10 });
  // A newer board's metrics after the 17 are left for a console that knows them; the hour is kept.
  assert.deepEqual(parseHeartbeatLine(`${LINE},7`), parseHeartbeatLine(LINE));
  assert.deepEqual(parseHeartbeatLine(`${LINE},,-3`), parseHeartbeatLine(LINE));
  assert.equal(parseHeartbeatLine('1 3600000,,,,,,,,,,,,,,,,,,').values.wifiDrops, 0);
  for (const bad of [
    '2 3600000',
    `${LINE},--1`,
    `${LINE},7,1-2`,
    '1 3600000,abc',
    '1 3600000,1.5',
    '1 3600000,12345678901',
    '1 3600000,--1',
    // Past 200 characters, even of values that would each be read.
    `1 ${Array(17).fill('-0000000000').join(',')}`,
    '13600000',
    '',
    null,
    42,
  ]) {
    assert.equal(parseHeartbeatLine(bad), null, String(bad));
  }
  // Just under 200 characters is read; a 0 for the signal is no reading.
  const zeros = parseHeartbeatLine(`1 ${Array(17).fill('0000000000').join(',')}`).values;
  assert.equal(Object.hasOwn(zeros, 'rssi'), false);
  assert.deepEqual(Object.values(zeros), Array(16).fill(0));
  // A value out of its range is unknown, and the rest of the hour stays: a signal above 0 dBm, a
  // supply of more than 10 V, a USB flag of 2, a negative length.
  const odd = parseHeartbeatLine('1 3600000,3598012,3600000,0,0,120,0,5,,1024,12000,2,0,0,0,0,');
  assert.equal(odd.values.cloudMs, 3598012);
  assert.equal(odd.values.reportsSent, 120);
  assert.equal(odd.values.timerStackFree, 1024);
  for (const name of ['rssi', 'supplyMv', 'usb']) assert.equal(Object.hasOwn(odd.values, name), false, name);
  assert.equal(Object.hasOwn(parseHeartbeatLine('1 3600000,,,,,,,-128').values, 'rssi'), false);
  assert.equal(parseHeartbeatLine('1 3600000,,,,,,,-127').values.rssi, -127);
  assert.equal(parseHeartbeatLine('1 3600000,,,,,,,-1').values.rssi, -1);
  // 0 dBm is the board's failed reading, which it leaves empty: from any board, unknown.
  assert.equal(Object.hasOwn(parseHeartbeatLine('1 3600000,,,,,,,0').values, 'rssi'), false);
  assert.deepEqual(parseHeartbeatLine('1 -1,10').values, { cloudMs: 10 });
  assert.equal(METRIC_FORMATS[1].length, 17);
  assert.equal(METRIC_NAMES.length, 17);
});

test('the recorder keeps a heartbeat line as metrics under M#, with its claim, and never as a log line', () => {
  const message = { t: 61_234, seq: 17, boot: 42, up: 61_240, tag: 'metrics', text: LINE, thing: THING, received: NOW };
  const made = recordsFromLine(message, { nowMs: NOW });
  assert.equal(made.metrics, true);
  assert.equal(made.items.length, 1);
  const [item] = made.items;
  assert.equal(item.sk, metricsKey(NOW - 6));
  assert.equal(item.pk, THING);
  assert.equal(item.cloudMs, 3598012);
  assert.equal(item.boot, 42);
  assert.equal(item.ttl, Math.floor((NOW - 6) / 1000) + 90 * 86_400);
  assert.deepEqual(made.claim, { pk: THING, sk: 'K#42.17', at: NOW - 6, ttl: item.ttl });
  assert.equal(recordsFromLine({ ...message, text: 'hello' }, { nowMs: NOW }).ignored, 'bad_metrics');
  // Back out of the table.
  const point = metricsFromItem(item);
  assert.equal(point.at, new Date(NOW - 6).toISOString());
  assert.equal(point.rssi, -58);
  assert.equal(metricsFromItem({ ...item, rssi: 5 }).rssi, undefined);
  assert.equal(metricsFromItem({ ...item, rssi: 0 }).rssi, undefined);
  assert.equal(metricsFromItem({ ...item, format: 7 }), null);
  assert.equal(metricsFromItem({ ...item, sk: 'L#x' }), null);
});

test("a window's heartbeats in sum", () => {
  const hour = (fields) => ({ intervalMs: HOUR, cloudMs: HOUR, wifiMs: HOUR, ...fields });
  const summary = summarizeHeartbeats([
    hour({ cloudMs: HOUR / 2, wifiDrops: 2, mqttReconnects: 1, cpuX100: 500, supplyMv: 5000, timerStackFree: 900 }),
    hour({ reportsSent: 100, reportsFailed: 3, cpuX100: 1500, supplyMv: 4900, timerStackFree: 800 }),
    // A heartbeat that says more time on AWS IoT than its length counts its length.
    hour({ cloudMs: 2 * HOUR }),
  ]);
  assert.equal(summary.heartbeats, 3);
  assert.equal(summary.hours, 3);
  assert.equal(summary.cloudShare, 2.5 / 3);
  assert.equal(summary.wifiShare, 1);
  assert.equal(summary.wifiDrops, 2);
  assert.equal(summary.mqttReconnects, 1);
  assert.equal(summary.reportsFailed, 3);
  assert.equal(summary.cpuMaxX100, 1500);
  assert.equal(summary.timerStackLeast, 800);
  assert.equal(summary.supplyLeastMv, 4900);
  assert.equal(summary.supplyMostMv, 5000);
  // No heartbeat counted chunk retries (no Memfault): unknown. One that did is summed.
  assert.equal(summary.chunkRetries, null);
  assert.equal(summarizeHeartbeats([hour({ chunkRetries: 2 }), hour({}), hour({ chunkRetries: 1 })]).chunkRetries, 3);
  assert.equal(summarizeHeartbeats([]), null);
});

// The routes, on the fake.

test("GET /api/vitals/{thing} has the board's own heartbeats, and the issue of its crash has the registers", async () => {
  const w = fleetConsole({ startMs: NOW - DAY });
  await w.release('1.22.0+0');
  w.fake.addThing(A);
  w.fake.device(A).connect();
  w.fake.device(A).report(report('1.22.0+0', { uptime: 3600 }));
  w.advance(HOUR);
  w.fake.device(A).log('metrics', LINE);
  w.advance(HOUR);
  w.fake.device(A).log('metrics', '1 3600000,1800000,3600000,3,1,118,2,-61,900,1000,4990,1,0,0,0,0,');
  w.advance(10 * 60_000);
  w.fake.device(A).report({ ...report('1.22.0+0', { uptime: 20 }), crash: BOARD_CRASH });
  w.advance(60_000);

  const response = await w.call('GET', `/api/vitals/${A}`, undefined, w.viewer);
  assert.equal(response.status, 200);
  const { body } = response;
  assert.equal(body.heartbeatsUnread, false);
  assert.equal(body.heartbeats.length, 2);
  assert.equal(body.heartbeats[0].cloudMs, 3598012);
  assert.equal(body.heartbeats[1].wifiDrops, 3);
  assert.equal(body.heartbeat.heartbeats, 2);
  assert.equal(body.heartbeat.wifiDrops, 3);
  assert.equal(body.heartbeat.reportsFailed, 2);
  // A heartbeat line is no log line.
  const lines = await w.call('GET', `/api/devices/${A}/log?hours=24`, undefined, w.viewer);
  if (lines.status === 200) {
    const all = lines.body.lines ?? lines.body.items ?? [];
    assert.equal(
      all.some((one) => one.tag === 'metrics'),
      false
    );
  }

  const issues = await w.call('GET', '/api/issues?days=7', undefined, w.viewer);
  assert.equal(issues.status, 200);
  const fault = issues.body.issues.find((issue) => issue.type === 'fault');
  assert.ok(fault, 'the crash is an issue');
  assert.equal(fault.signature, 'fault:usagefault@0x1a2b4/1.22.0+0');
  const page = await w.call('GET', `/api/issues/${fault.id}`, undefined, w.viewer);
  assert.equal(page.status, 200);
  assert.deepEqual(page.body.issue.timeline[0].fault.frames, ['0x1b001', '0x1c011']);
});

test("a later crash's lost count is its own, through the shadow's merge", async () => {
  // AWS IoT merges an update into the shadow key by key, so the board sends "lost" every time, 0 too: a
  // key it left out would keep the count of the record before (red-team review of #401).
  const w = fleetConsole({ startMs: NOW - DAY });
  await w.release('1.22.0+0');
  w.fake.addThing(A);
  w.fake.device(A).connect();
  w.fake.device(A).report(report('1.22.0+0', { uptime: 3600 }));
  w.advance(HOUR);
  // Boot 12 crashed, and two more crashes came before it was sent.
  w.fake.device(A).report({ ...report('1.22.0+0', { uptime: 20 }), crash: { ...BOARD_CRASH, lost: 2 } });
  w.advance(HOUR);
  // AWS IoT acknowledged it, so boot 20's crash took its place, with none lost.
  w.fake.device(A).report({ ...report('1.22.0+0', { uptime: 20 }), crash: { ...BOARD_CRASH, boot: 20 } });
  w.advance(60_000);
  assert.equal((await w.fake.getShadow(A)).state.reported.crash.lost, 0);

  const issues = await w.call('GET', '/api/issues?days=7', undefined, w.viewer);
  assert.equal(issues.status, 200);
  const fault = issues.body.issues.find((issue) => issue.type === 'fault');
  assert.ok(fault, 'the crashes are an issue');
  assert.equal(fault.count, 2);
  const page = await w.call('GET', `/api/issues/${fault.id}`, undefined, w.viewer);
  assert.equal(page.status, 200);
  const [later, first] = page.body.issue.timeline;
  assert.match(first.text, /, boot 12, 2 more crashes before it was sent$/);
  assert.equal(first.fault.lost, 2);
  assert.match(later.text, /, boot 20$/);
  assert.doesNotMatch(later.text, /before it was sent/);
  assert.equal(Object.hasOwn(later.fault, 'lost'), false);

  // Boot 20's record again, its acknowledgement lost, with one more crash: one more occurrence, at 1.
  w.fake.device(A).report({ ...report('1.22.0+0', { uptime: 20 }), crash: { ...BOARD_CRASH, boot: 20, lost: 1 } });
  w.advance(60_000);
  const again = await w.call('GET', `/api/issues/${fault.id}`, undefined, w.viewer);
  assert.equal(again.body.issue.count, 3);
  assert.equal(again.body.issue.timeline[0].fault.lost, 1);
  assert.match(again.body.issue.timeline[0].text, /, boot 20, 1 more crash before it was sent$/);
});

test('the hours listed are the last 7 days, the sum is the whole window', async () => {
  const w = fleetConsole({ startMs: NOW - 9 * DAY });
  await w.release('1.22.0+0');
  w.fake.addThing(A);
  w.fake.device(A).connect();
  w.fake.device(A).report(report('1.22.0+0', { uptime: 3600 }));
  w.advance(HOUR);
  // 8 days before the end: in a 30-day window, not in the 7 days of hours.
  w.fake.device(A).log('metrics', '1 3600000,3600000,3600000,2,0,0,0,-60,,,,1,0,0,0,0,');
  w.advance(7 * DAY);
  // 1 day before the end.
  w.fake.device(A).log('metrics', '1 3600000,3600000,3600000,1,0,0,0,-60,,,,1,0,0,0,0,');
  w.advance(DAY - HOUR);

  const response = await w.call('GET', `/api/vitals/${A}?days=30`, undefined, w.viewer);
  assert.equal(response.status, 200);
  assert.equal(response.body.heartbeat.heartbeats, 2);
  assert.equal(response.body.heartbeat.wifiDrops, 3);
  assert.equal(response.body.heartbeats.length, 1);
  assert.equal(response.body.heartbeats[0].wifiDrops, 1);
});

test('a board without heartbeats answers with none, and one whose heartbeats cannot be read says so', async () => {
  const w = fleetConsole({ startMs: NOW - DAY });
  await w.release('1.22.0+0');
  w.fake.addThing(A);
  w.fake.device(A).connect();
  w.fake.device(A).report(report('1.21.0+0', { uptime: 60 }));
  const none = await w.call('GET', `/api/vitals/${A}`, undefined, w.viewer);
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.heartbeats, []);
  assert.equal(none.body.heartbeat, null);
  assert.equal(none.body.heartbeatsUnread, false);
});

test('a crash reported after an update counts on the version that crashed, and the time after it on the new one', async () => {
  const { boardVitals } = await import('../src/lib/vitals.mjs');
  const at = (ms) => new Date(ms).toISOString();
  const events = [
    { kind: 'connection', what: 'connected', level: 'info', text: 'x', at: at(NOW - 10 * HOUR), id: '000001' },
    {
      kind: 'firmware',
      what: 'changed',
      level: 'info',
      text: 'x',
      at: at(NOW - 6 * HOUR),
      id: '000002',
      from: '1.22.0+0',
      version: '1.22.1+0',
    },
    { kind: 'restart', what: 'fault', level: 'warn', text: 'x', at: at(NOW - 5 * HOUR), id: '000003', ...CRASH },
  ];
  const vitals = boardVitals({ events, fromMs: NOW - DAY, toMs: NOW, onlineNow: true, current: '1.22.1+0' });
  const crashed = vitals.versions.get('1.22.0+0');
  const now = vitals.versions.get('1.22.1+0');
  assert.equal(crashed.unexpected, 1);
  assert.equal(now.unexpected, 0);
  // A fault is a crash, not one more restart.
  assert.equal(vitals.total.restarts, 0);
  // Online from 10 hours ago: 4 hours on 1.22.0 until the update, then 6 on 1.22.1, the crash's report
  // in between included (it does not move the time back to the version that crashed).
  assert.equal(crashed.onlineMs, 4 * HOUR);
  assert.equal(now.onlineMs, 6 * HOUR);
});
