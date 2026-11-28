// Tests for stage 3 of our own Memfault (docs/own-observability.md): our own copy of what the boards send
// Memfault. The chunks the forwarder passes on are put back together and read as Memfault reads them
// (src/lib/mflt-decode.mjs), named with the build's symbols (src/lib/symbols.mjs), and become fault events for
// our Issues and hourly items for a board's Vitals (src/lib/own-memfault.mjs). The bytes here are made as the
// Memfault SDK 1.40.0 makes them: its chunk transport, message header, CBOR events and coredump, written
// again below from its sources.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { crashText, cfsrWords, faultAddress } from '../src/lib/crash.mjs';
import { eventFromItem } from '../src/lib/events.mjs';
import { groupIssues, occurrenceOf, withVersions } from '../src/lib/issues.mjs';
import {
  cborItem,
  crashOf,
  crc16,
  readCoredump,
  readEvents,
  readMessage,
  readVarint,
  rleDecode,
  takeChunk,
} from '../src/lib/mflt-decode.mjs';
import { metricsFromItem, metricsOfHeartbeat, summarizeHeartbeats } from '../src/lib/metrics.mjs';
import { PENDING_SK, createOwnCopy } from '../src/lib/own-memfault.mjs';
import { checkSymbols, withLookups } from '../src/lib/symbols.mjs';
import { createForwarder } from '../src/forwarder.mjs';
import { A, fleetConsole, report } from './fleet-world.mjs';

const THING = 'cranium-0123456789abcdef';
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// The SDK's formats, written again from its sources, to make what a board sends.

function varint(value) {
  const out = [];
  while (value >= 128) {
    out.push(0x80 | (value & 0x7f));
    value = Math.floor(value / 128);
  }
  out.push(value);
  return Buffer.from(out);
}

/** memfault_chunk_transport_get_next_chunk(), chunks of at most `max` bytes. */
function chunksOf(message, max = 400) {
  const chunks = [];
  const crc = Buffer.alloc(2);
  crc.writeUInt16LE(crc16(message));
  if (1 + 2 + message.length <= max) return [Buffer.concat([Buffer.from([0x08]), message, crc])];
  const total = varint(message.length);
  const first = max - 1 - total.length;
  chunks.push(Buffer.concat([Buffer.from([0x08 | 0x40]), total, message.subarray(0, first)]));
  let offset = first;
  for (;;) {
    const at = varint(offset);
    const room = max - 1 - at.length;
    const data = message.subarray(offset, offset + room);
    offset += data.length;
    const more = room - data.length < 2;
    const header = Buffer.from([0x80 | (more ? 0x40 : 0)]);
    chunks.push(Buffer.concat([header, at, data, more ? Buffer.alloc(0) : crc]));
    if (!more) break;
  }
  return chunks;
}

/** The SDK's minimal CBOR encoder, enough for its events. */
function cbor(value) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) {
      const b = Buffer.alloc(3);
      b[0] = (major << 5) | 25;
      b.writeUInt16BE(n, 1);
      return b;
    }
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (value === null) return Buffer.from([0xf6]);
  if (Number.isInteger(value)) return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  const entries = [...value.entries()];
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

// The heartbeat keys of the nRF7002 DK's build, as tools/own_symbols.py takes them from its ELF.
const METRICS = [
  'MemfaultSdkMetric_IntervalMs',
  'MemfaultSdkMetric_UnexpectedRebootCount',
  'sync_successful',
  'sync_failure',
  'connectivity_connected_time_ms',
  'connectivity_expected_time_ms',
  'operational_hours',
  'operational_crashfree_hours',
  'uptime_s',
  'TimerTaskFreeStack',
  'cpu_usage_pct',
  'TimerTaskCpuUsage',
  'AllTasksCpuUsage',
  'memory_pct_max',
  'Heap_BytesFree',
  'memory_idle_pct_max',
  'memory_sysworkq_pct_max',
  'boot_time_ms',
  'wifi_connected_time_ms',
  'wifi_disconnect_count',
  'wifi_sta_rssi',
  'wifi_primary_channel',
  'mqtt_reconnect_count',
  'ota_attempt_count',
  'ota_failure_count',
  'ota_refusal_count',
  'stuck_restart_count',
  'memfault_chunk_retry_count',
  'power_usb_present',
  'supply_mv',
];
const VALUES = {
  MemfaultSdkMetric_IntervalMs: 3_600_000,
  sync_successful: 120,
  sync_failure: 1,
  connectivity_connected_time_ms: 3_598_012,
  TimerTaskFreeStack: 1024,
  cpu_usage_pct: 1234,
  Heap_BytesFree: 21_312,
  wifi_connected_time_ms: 3_600_000,
  wifi_disconnect_count: 2,
  wifi_sta_rssi: -58,
  power_usb_present: 1,
  supply_mv: 5012,
};
const VERSION = '1.19.3+0';

function heartbeatEvent({ version = VERSION, values = VALUES } = {}) {
  return new Map([
    [2, 1],
    [3, 1],
    [
      4,
      new Map([
        [2, 0],
        [1, METRICS.map((name) => (name in values ? values[name] : null))],
      ]),
    ],
    [6, 'nrf7002dk'],
    [9, version],
    [10, 'app'],
  ]);
}

const eventsMessage = (...events) =>
  Buffer.concat([Buffer.from([0x02]), events.length === 1 ? cbor(events[0]) : cbor(events)]);

// A coredump of a usage fault in crash_demo_on_tick(), called from mflt_on_tick() and main_loop().
const FUNCTIONS = [
  [0x10000, 0x100, 'main_loop'],
  [0x1a200, 0x100, 'crash_demo_on_tick'],
  [0x1b000, 0x80, 'mflt_on_tick'],
  [0x1c000, 0x40, 'z_thread_entry'],
];
const SYMBOLS = { format: 1, version: VERSION, functions: FUNCTIONS, metrics: METRICS };
const SP = 0x2003f1c0;

function coredumpPayload({ version = VERSION } = {}) {
  const block = (type, address, data) => {
    const head = Buffer.alloc(12);
    head[0] = type;
    head.writeUInt32LE(address, 4);
    head.writeUInt32LE(data.length, 8);
    return Buffer.concat([head, data]);
  };
  const words = (...list) => {
    const b = Buffer.alloc(4 * list.length);
    list.forEach((w, i) => b.writeUInt32LE(w >>> 0, 4 * i));
    return b;
  };
  const regs = words(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, SP, 0x1a2a1, 0x1a2b4, 0x61000000, SP, SP);
  // The stack: a pointer to main_loop itself (not a return), lr again, data, then the two callers.
  const stack = words(0x10001, 0x1a2a1, 0x2000_1000, 0x1b021, 0xdeadbeef, 0x2000_1001, 0x1c011, 0);
  // SHCSR, CFSR (UNDEFINSTR), HFSR, DFSR, MMFAR, BFAR, AFSR
  const scb = words(0, 0x10000, 0, 0, 0, 0, 0);
  const body = Buffer.concat([
    block(7, 0, words(40)),
    block(0, 0, regs),
    block(5, 0, words(0x9300)),
    block(10, 0, Buffer.from(`${version}\0`)),
    block(4, 0, Buffer.from('nrf7002dk\0')),
    block(1, SP, stack),
    block(1, 0xe000ed24, scb),
  ]);
  const footer = words(0x504d5544, 0, 0, 0);
  const header = words(0x45524f43, 2, 12 + body.length + footer.length);
  return Buffer.concat([header, body, footer]);
}

/** A message as the packetizer makes it, optionally RLE-coded as the SDK codes coredumps. */
function rleEncode(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    let run = 1;
    while (i + run < bytes.length && bytes[i + run] === bytes[i] && run < 1000) run++;
    if (run >= 3) {
      out.push(...varint(run * 2), bytes[i]);
      i += run;
    } else {
      let n = 0;
      while (i + n < bytes.length && n < 100) {
        let r = 1;
        while (i + n + r < bytes.length && bytes[i + n + r] === bytes[i + n]) r++;
        if (r >= 3) break;
        n += 1;
      }
      out.push(...varint(2 * n - 1), ...bytes.subarray(i, i + n));
      i += n;
    }
  }
  return Buffer.from(out);
}
const coredumpMessage = (options, { rle = true } = {}) => {
  const payload = coredumpPayload(options);
  return rle ? Buffer.concat([Buffer.from([0x81]), rleEncode(payload)]) : Buffer.concat([Buffer.from([0x01]), payload]);
};

// The formats.

test("the SDK's CRC, varints, RLE and CBOR are read back", () => {
  assert.equal(crc16(Buffer.from('123456789')), 0x31c3);
  assert.deepEqual(readVarint(Buffer.from([0xac, 0x02]), 0), { value: 300, next: 2 });
  assert.equal(readVarint(Buffer.from([0x80]), 0), null);
  // 5 x 0xaa, then 3 bytes as they are.
  assert.deepEqual([...rleDecode(Buffer.from([10, 0xaa, 5, 1, 2, 3]))], [0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 1, 2, 3]);
  assert.throws(() => rleDecode(Buffer.from([5, 1])));
  const bytes = Buffer.from('a coredump with 0000000000 runs');
  assert.deepEqual(rleDecode(rleEncode(bytes)), bytes);
  assert.deepEqual(cborItem(cbor([1, -5, 'x', null, new Map([[1, 300]])])).value, [
    1,
    -5,
    'x',
    null,
    new Map([[1, 300]]),
  ]);
  assert.throws(() => cborItem(Buffer.from([0x9f])));
  assert.equal(readMessage(Buffer.from([0x3f, 1])), null);
  assert.deepEqual(readMessage(Buffer.from([0x82, 4, 0x41])), { type: 'events', payload: Buffer.from([0x41, 0x41]) });
});

test('chunks are put back together as the board sent them, and a chunk sent again changes nothing', () => {
  const message = coredumpMessage({}, { rle: false });
  const chunks = chunksOf(message, 64);
  assert.ok(chunks.length > 2);
  let pending = null;
  let whole = null;
  for (const [i, chunk] of chunks.entries()) {
    const step = takeChunk(pending, chunk);
    assert.equal(step.problem, undefined, `chunk ${i}`);
    // The board got no answer and sent it again.
    if (i === 1) assert.equal(takeChunk(step.pending, chunk).problem, 'repeated');
    pending = step.pending;
    if (step.message) whole = step.message;
  }
  assert.deepEqual(whole, message);
  assert.equal(pending, null);

  // A message in one chunk, and one whose CRC only fits a chunk of its own.
  const small = eventsMessage(heartbeatEvent());
  assert.deepEqual(takeChunk(null, chunksOf(small, 400)[0]).message, small);
  const exact = Buffer.alloc(397 + 396 - 1, 7);
  const split = chunksOf(Buffer.concat([Buffer.from([1]), exact]), 400);
  assert.equal(split.at(-1).length, 1 + varint(exact.length + 1).length + 2);
  let state = null;
  let out = null;
  for (const chunk of split) ({ pending: state, message: out = out } = takeChunk(state, chunk));
  assert.equal(out.length, exact.length + 1);

  // What goes wrong: a lost chunk, a continuation with no start, a bad CRC, other bytes at an offset.
  const [first, second, third] = chunks;
  const started = takeChunk(null, first).pending;
  assert.equal(takeChunk(started, third).problem, 'gap');
  assert.equal(takeChunk(null, second).problem, 'no_start');
  const bad = Buffer.from(chunksOf(small, 400)[0]);
  bad[bad.length - 1] ^= 1;
  assert.equal(takeChunk(null, bad).problem, 'crc');
  const other = Buffer.from(first);
  other[other.length - 1] ^= 1;
  assert.equal(
    takeChunk(
      takeChunk(started, second).pending,
      Buffer.concat([Buffer.from([0x40 | 0x80]), varint(5), other.subarray(10, 20)])
    ).problem,
    'mismatch'
  );
});

test("a heartbeat is read in the order of its keys, and named with the build's symbols", () => {
  const [event] = readEvents(eventsMessage(heartbeatEvent()).subarray(1));
  assert.equal(event.type, 'heartbeat');
  assert.equal(event.version, VERSION);
  assert.equal(event.hardware, 'nrf7002dk');
  assert.equal(event.heartbeat.values.length, METRICS.length);
  const { fields, named } = metricsOfHeartbeat(METRICS, event.heartbeat.values);
  assert.equal(named, 18);
  assert.deepEqual(fields, {
    intervalMs: 3_600_000,
    reportsSent: 120,
    reportsFailed: 1,
    cloudMs: 3_598_012,
    timerStackFree: 1024,
    cpuX100: 1234,
    heapFree: 21_312,
    wifiMs: 3_600_000,
    wifiDrops: 2,
    rssi: -58,
    // A counter the SDK did not set this hour did not move.
    mqttReconnects: 0,
    updates: 0,
    updatesFailed: 0,
    updatesRefused: 0,
    chunkRetries: 0,
    usb: 1,
    supplyMv: 5012,
  });
  // Batched events: an array of them.
  const batch = readEvents(eventsMessage(heartbeatEvent(), heartbeatEvent({ version: '1.19.4+0' })).subarray(1));
  assert.deepEqual(
    batch.map((one) => one.version),
    [VERSION, '1.19.4+0']
  );
  assert.deepEqual(readEvents(Buffer.from([0xff])), []);
  const summary = summarizeHeartbeats([fields, { ...fields, cloudMs: 1_800_000 }]);
  assert.equal(summary.hours, 2);
  assert.equal(summary.wifiDrops, 4);
});

test('a coredump says where the board crashed: registers, fault status and the callers, with names', () => {
  const message = readMessage(coredumpMessage());
  assert.equal(message.type, 'coredump');
  const core = readCoredump(message.payload);
  assert.equal(core.version, VERSION);
  assert.equal(core.hardware, 'nrf7002dk');
  assert.equal(core.registers.pc, 0x1a2b4);
  const symbols = withLookups(checkSymbols(SYMBOLS));
  const crash = crashOf(core, symbols);
  assert.deepEqual(crash, {
    version: VERSION,
    reason: 'usagefault',
    pc: '0x1a2b4',
    lr: '0x1a2a1',
    sp: '0x2003f1c0',
    psr: '0x61000000',
    cfsr: '0x10000',
    hfsr: '0x0',
    far: null,
    // Not main_loop's own address, not lr again, not data: the two places it returns to.
    frames: ['0x1b021', '0x1c011'],
    frame: 'crash_demo_on_tick',
    calls: ['mflt_on_tick', 'z_thread_entry'],
    truncated: false,
  });
  assert.equal(
    crashText(crash),
    'Crashed: a usage fault (an undefined instruction) at 0x1a2b4 in crash_demo_on_tick, on 1.19.3+0'
  );
  // Without symbols: no names, and any odd word in the image's code range is a frame.
  const bare = crashOf(core, null);
  assert.equal(bare.frame, null);
  assert.deepEqual(bare.frames, ['0x10001', '0x1b021', '0x1c011']);
  assert.equal(readCoredump(Buffer.from('not a coredump')), null);
  assert.deepEqual(cfsrWords('0x82'), ['a data access the MPU forbids']);
  assert.equal(faultAddress('0x82', '0x20001000'), '0x20001000');
});

// The copy, as the forwarder hands it each chunk.

function fakeStore({ symbols = SYMBOLS } = {}) {
  const items = new Map();
  let pending = null;
  return {
    items,
    calls: [],
    async readPending() {
      return pending;
    },
    async writePending(thing, value) {
      this.calls.push('write');
      pending = { total: value.total, data: Buffer.from(value.data) };
    },
    async clearPending() {
      this.calls.push('clear');
      pending = null;
    },
    async putEvent(item) {
      items.set(item.sk, item);
    },
    async readSymbols(version) {
      return symbols !== null && version === symbols.version ? structuredClone(symbols) : null;
    },
  };
}

async function send(take, message, atMs = NOW) {
  let made = 0;
  for (const chunk of chunksOf(message, 160)) made += await take({ thing: THING, chunk, atMs });
  return made;
}

test('our copy makes a fault event of a coredump, which our Issues group by the function it crashed in', async () => {
  const store = fakeStore();
  const lines = [];
  const take = createOwnCopy({ store, log: (line) => lines.push(line) });
  assert.equal(await send(take, coredumpMessage()), 1);
  assert.ok(store.calls.includes('write') && store.calls.at(-1) === 'clear');
  const [item] = [...store.items.values()];
  const event = eventFromItem(item);
  assert.equal(event.kind, 'restart');
  assert.equal(event.what, 'fault');
  assert.equal(event.reason, 'usagefault');
  assert.equal(event.frame, 'crash_demo_on_tick');
  assert.deepEqual(event.frames, ['0x1b021', '0x1c011']);
  assert.deepEqual(event.calls, ['mflt_on_tick', 'z_thread_entry']);
  assert.equal(event.version, VERSION);
  assert.equal(occurrenceOf(event, VERSION).signature, 'fault:usagefault@crash_demo_on_tick');
  // Reported after an update: still the version that crashed.
  const update = {
    kind: 'firmware',
    what: 'changed',
    level: 'info',
    text: 'x',
    at: new Date(NOW - HOUR).toISOString(),
    id: '000001',
    from: VERSION,
    version: '1.19.4+0',
  };
  assert.equal(withVersions([update, event], '1.19.4+0')[1].version, VERSION);
  const [issue] = groupIssues([{ thing: THING, current: '1.19.4+0', events: [update, event] }], {
    nowMs: NOW + HOUR,
    fromMs: NOW - DAY,
  });
  assert.equal(issue.timeline?.[0]?.fault?.frame ?? issue.occurrences?.[0]?.fault?.frame, 'crash_demo_on_tick');
  assert.ok(lines.some((line) => line.event === 'own_copy' && line.kind === 'coredump'));

  // Without the release's symbols the fault is still an issue, by its address on its version.
  const bare = fakeStore({ symbols: null });
  await send(createOwnCopy({ store: bare, log: () => {} }), coredumpMessage());
  const unnamed = eventFromItem([...bare.items.values()][0]);
  assert.equal(unnamed.frame, undefined);
  assert.equal(occurrenceOf(unnamed, VERSION).signature, 'fault:usagefault@0x1a2b4/1.19.3+0');
});

test('our copy keeps each heartbeat as an hourly item, and only with the names of its build', async () => {
  const store = fakeStore();
  const take = createOwnCopy({ store, log: () => {} });
  assert.equal(await send(take, eventsMessage(heartbeatEvent())), 1);
  const point = metricsFromItem([...store.items.values()][0]);
  assert.equal(point.at, new Date(NOW).toISOString());
  assert.equal(point.version, VERSION);
  assert.equal(point.cloudMs, 3_598_012);
  assert.equal(point.rssi, -58);
  // Two from a board that was offline: an hour apart, the newest at the time they came.
  store.items.clear();
  await send(take, eventsMessage(heartbeatEvent(), heartbeatEvent()), NOW + DAY);
  assert.deepEqual([...store.items.keys()].sort(), [
    `M#${new Date(NOW + DAY - HOUR).toISOString()}`,
    `M#${new Date(NOW + DAY).toISOString()}`,
  ]);
  // A build whose symbols the console does not have: nothing to name the values with, so nothing kept.
  const lines = [];
  const bare = fakeStore({ symbols: null });
  assert.equal(
    await send(createOwnCopy({ store: bare, log: (line) => lines.push(line) }), eventsMessage(heartbeatEvent())),
    0
  );
  assert.equal(bare.items.size, 0);
  assert.ok(lines.some((line) => line.event === 'own_copy_unnamed'));
  assert.equal(PENDING_SK, 'MF#pending');
});

test('the forwarder hands our copy each chunk Memfault took or refused, before it answers, and never stops for it', async () => {
  const order = [];
  const frame = (seq, chunk) => {
    const head = Buffer.from([1, seq >> 8, seq & 0xff]);
    return { thing: THING, frame: Buffer.concat([head, chunk]).toString('base64'), received: NOW };
  };
  let status = 202;
  const forward = createForwarder({
    store: {
      readProjectKey: async () => 'abcdefghijklmnop1234',
      postChunk: async () => {
        order.push('post');
        return { status };
      },
      publishAck: async () => order.push('ack'),
    },
    log: () => {},
    keepCopy: async ({ thing, chunk }) => {
      order.push(`copy ${thing === THING} ${chunk.length}`);
      if (status === 400) throw new Error('the table is away');
      return 0;
    },
  });
  assert.equal((await forward(frame(1, Buffer.from([0x08, 2, 3, 4])))).outcome, 'forwarded');
  assert.deepEqual(order, ['post', 'copy true 4', 'ack']);
  // Refused for good: kept all the same, and a copy that fails does not stop the answer.
  status = 400;
  order.length = 0;
  assert.equal((await forward(frame(2, Buffer.from([0x08, 2, 3, 4])))).outcome, 'refused');
  assert.deepEqual(order, ['post', 'copy true 4', 'ack']);
  // Not taken: the board sends it again, so nothing is kept yet.
  status = 503;
  order.length = 0;
  assert.equal((await forward(frame(3, Buffer.from([0x08, 2, 3, 4])))).outcome, 'failed');
  assert.deepEqual(order, ['post']);
});

test('symbols are checked and looked up by address', () => {
  const symbols = withLookups(checkSymbols({ ...SYMBOLS, functions: [...FUNCTIONS].reverse() }));
  assert.equal(symbols.functionAt(0x1a2b4).name, 'crash_demo_on_tick');
  assert.equal(symbols.functionAt(0x1a300), null);
  assert.equal(symbols.functionAt(0x1000), null);
  for (const bad of [
    { ...SYMBOLS, format: 2 },
    { ...SYMBOLS, version: '1.2' },
    { ...SYMBOLS, functions: [] },
    { ...SYMBOLS, functions: [[1, 0, 'x']] },
    { ...SYMBOLS, functions: [[1, 2, 'no spaces']] },
    { ...SYMBOLS, metrics: ['a-b'] },
    { ...SYMBOLS, buildId: 'xyz' },
  ]) {
    assert.throws(() => checkSymbols(bad), { code: 'invalid_symbols' });
  }
  assert.throws(() => checkSymbols(SYMBOLS, { version: '1.19.4+0' }), { code: 'symbols_version' });
});

// The routes, on the fake.

test("a board's Vitals have its hourly heartbeats, and the issue of its crash has the registers", async () => {
  const w = fleetConsole({ startMs: NOW - DAY });
  await w.release(VERSION);
  w.fake.addThing(A);
  w.fake.device(A).connect();
  w.fake.device(A).report(report(VERSION, { uptime: 3600 }));
  const own = createOwnCopy({
    store: {
      ...fakeStore(),
      putEvent: async (item) => w.fake.putEventItem({ ...item, pk: A }),
    },
    log: () => {},
  });
  w.advance(HOUR);
  for (const chunk of chunksOf(eventsMessage(heartbeatEvent()), 400)) await own({ thing: A, chunk, atMs: w.clock.ms });
  w.advance(HOUR);
  for (const chunk of chunksOf(coredumpMessage(), 400)) await own({ thing: A, chunk, atMs: w.clock.ms });
  w.advance(60_000);

  const vitals = await w.call('GET', `/api/vitals/${A}`, undefined, w.viewer);
  assert.equal(vitals.status, 200);
  assert.equal(vitals.body.heartbeats.length, 1);
  assert.equal(vitals.body.heartbeats[0].wifiDrops, 2);
  assert.equal(vitals.body.heartbeat.reportsFailed, 1);
  assert.equal(vitals.body.heartbeatsUnread, false);
  assert.equal(vitals.body.vitals.unexpected, 1);

  const issues = await w.call('GET', '/api/issues?days=7', undefined, w.viewer);
  const fault = issues.body.issues.find((one) => one.type === 'fault');
  assert.equal(fault.signature, 'fault:usagefault@crash_demo_on_tick');
  const page = await w.call('GET', `/api/issues/${fault.id}`, undefined, w.viewer);
  assert.deepEqual(page.body.issue.timeline[0].fault.calls, ['mflt_on_tick', 'z_thread_entry']);
});
