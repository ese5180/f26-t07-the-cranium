/**
 * Our own copy of what the boards send Memfault (docs/own-observability.md, stage 3): the Memfault SDK's
 * chunks, which the forwarder (forwarder.mjs) already posts to Memfault, read back into the messages they
 * carry, as Memfault reads them. The formats are the SDK's own, public in its sources
 * (modules/lib/memfault-firmware-sdk 1.40.0): chunk transport (util/src/memfault_chunk_transport.c), message
 * header and RLE (core/src/memfault_data_packetizer.c, util/src/memfault_rle.c), events in CBOR
 * (core/serializer_key_ids.h, metrics/src/memfault_metrics_serializer.c) and the coredump
 * (panics/src/memfault_coredump.c).
 *
 * A chunk is
 *
 *   byte 0     bit 7 continuation, bit 6 more data to come
 *   first      [header][varint total][data...]          when more chunks follow
 *              [header][data...][crc16]                 a message in one chunk
 *   next       [header][varint offset][data...]([crc16] in the last)
 *
 * and the CRC is CRC-16/XMODEM of the whole message, little-endian. A message is one header byte (its type in
 * the low 6 bits: 1 coredump, 2 events, 3 logs, 4 a recording; bit 7: the rest is RLE-coded) and its payload.
 *
 * No AWS here and no clock: the forwarder keeps what a board's message has so far (`pending`) between frames.
 */

export const MESSAGE_TYPES = Object.freeze({ 1: 'coredump', 2: 'events', 3: 'logs', 4: 'recording' });
// The largest message kept while it is put together: a coredump of this board is 3,968 bytes.
export const MESSAGE_MAX = 64 * 1024;

const CONTINUATION = 0x80;
const MORE_DATA = 0x40;
const RLE = 0x80;

// Chunks.

/** CRC-16/XMODEM (polynomial 0x1021, from 0), as memfault_crc16_compute(). */
export function crc16(bytes, initial = 0) {
  let crc = initial;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** An unsigned LEB128 varint at `offset`: { value, next } or null. */
export function readVarint(bytes, offset) {
  let value = 0;
  let shift = 0;
  for (let i = offset; i < bytes.length && shift <= 28; i++) {
    value += (bytes[i] & 0x7f) * 2 ** shift;
    if ((bytes[i] & 0x80) === 0) return { value, next: i + 1 };
    shift += 7;
  }
  return null;
}

/**
 * One chunk, on top of what the board's message had so far. Returns { pending, message?, problem? }:
 * `pending` is what to keep for the next chunk ({ total, data } or null), `message` a whole message when this
 * chunk ended one and its CRC holds, `problem` why a chunk was not used (then `pending` says what is kept).
 * A chunk sent again (the board got no answer) is the same bytes at the same offset, and changes nothing.
 */
export function takeChunk(pending, chunk) {
  const bytes = Buffer.from(chunk);
  if (bytes.length < 2) return { pending, problem: 'short_chunk' };
  const header = bytes[0];
  const more = (header & MORE_DATA) !== 0;
  if ((header & CONTINUATION) === 0) {
    if (!more) {
      if (bytes.length < 4) return { pending: null, problem: 'short_chunk' };
      const data = bytes.subarray(1, bytes.length - 2);
      if (crc16(data) !== bytes.readUInt16LE(bytes.length - 2)) return { pending: null, problem: 'crc' };
      return { pending: null, message: Buffer.from(data) };
    }
    const total = readVarint(bytes, 1);
    if (total === null || total.value < 1 || total.value > MESSAGE_MAX) return { pending: null, problem: 'bad_total' };
    const data = bytes.subarray(total.next);
    if (data.length > total.value) return { pending: null, problem: 'too_long' };
    return { pending: { total: total.value, data: Buffer.from(data) } };
  }
  const at = readVarint(bytes, 1);
  if (at === null) return { pending, problem: 'bad_offset' };
  if (pending === null || pending === undefined) return { pending: null, problem: 'no_start' };
  const data = more ? bytes.subarray(at.next) : bytes.subarray(at.next, Math.max(at.next, bytes.length - 2));
  if (at.value < pending.data.length) {
    // The same chunk again: it must be the bytes already there.
    const before = pending.data.subarray(at.value, at.value + data.length);
    return before.equals(data) ? { pending, problem: 'repeated' } : { pending: null, problem: 'mismatch' };
  }
  if (at.value > pending.data.length) return { pending: null, problem: 'gap' };
  const joined = Buffer.concat([pending.data, data]);
  if (joined.length > pending.total) return { pending: null, problem: 'too_long' };
  if (more) return { pending: { total: pending.total, data: joined } };
  if (bytes.length < at.next + 2) return { pending: null, problem: 'short_chunk' };
  if (joined.length !== pending.total) return { pending: null, problem: 'short_message' };
  if (crc16(joined) !== bytes.readUInt16LE(bytes.length - 2)) return { pending: null, problem: 'crc' };
  return { pending: null, message: joined };
}

// Messages.

/** The SDK's RLE: a zigzag varint n, then one byte n times (n > 0) or -n bytes as they are (n < 0). */
export function rleDecode(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const head = readVarint(bytes, i);
    if (head === null) throw new RangeError('rle: bad length');
    const n = head.value % 2 === 0 ? head.value / 2 : -(head.value + 1) / 2;
    i = head.next;
    if (n > 0) {
      if (i >= bytes.length) throw new RangeError('rle: no byte to repeat');
      for (let k = 0; k < n; k++) out.push(bytes[i]);
      i += 1;
    } else if (n < 0) {
      if (i - n > bytes.length) throw new RangeError('rle: literal past the end');
      for (let k = 0; k < -n; k++) out.push(bytes[i + k]);
      i -= n;
    }
    if (out.length > MESSAGE_MAX * 4) throw new RangeError('rle: too long');
  }
  return Buffer.from(out);
}

/** A whole message: { type, payload } with the RLE undone, or null for one this cannot read. */
export function readMessage(message) {
  if (!message || message.length < 1) return null;
  const type = MESSAGE_TYPES[message[0] & 0x3f];
  if (type === undefined) return null;
  const body = message.subarray(1);
  try {
    return { type, payload: message[0] & RLE ? rleDecode(body) : Buffer.from(body) };
  } catch {
    return null;
  }
}

// CBOR, as the SDK's minimal encoder writes it: definite lengths, integers, strings, arrays, maps, null.

/** One CBOR item at `offset`: { value, next }. Throws on what the SDK never writes. */
export function cborItem(bytes, offset = 0, depth = 0) {
  if (depth > 16) throw new RangeError('cbor: too deep');
  if (offset >= bytes.length) throw new RangeError('cbor: past the end');
  const first = bytes[offset];
  const major = first >> 5;
  const minor = first & 0x1f;
  let next = offset + 1;
  let arg;
  if (minor < 24) arg = minor;
  else if (minor === 24) arg = bytes[next++];
  else if (minor === 25) {
    arg = bytes.readUInt16BE(next);
    next += 2;
  } else if (minor === 26) {
    arg = bytes.readUInt32BE(next);
    next += 4;
  } else if (minor === 27) {
    arg = Number(bytes.readBigUInt64BE(next));
    next += 8;
  } else if (major !== 7) throw new RangeError('cbor: indefinite length');
  if (next > bytes.length) throw new RangeError('cbor: past the end');
  switch (major) {
    case 0:
      return { value: arg, next };
    case 1:
      return { value: -1 - arg, next };
    case 2:
    case 3: {
      if (next + arg > bytes.length) throw new RangeError('cbor: string past the end');
      const slice = bytes.subarray(next, next + arg);
      return { value: major === 2 ? Buffer.from(slice) : slice.toString('utf8'), next: next + arg };
    }
    case 4: {
      const list = [];
      for (let i = 0; i < arg; i++) {
        const item = cborItem(bytes, next, depth + 1);
        list.push(item.value);
        next = item.next;
      }
      return { value: list, next };
    }
    case 5: {
      const map = new Map();
      for (let i = 0; i < arg; i++) {
        const key = cborItem(bytes, next, depth + 1);
        const item = cborItem(bytes, key.next, depth + 1);
        map.set(key.value, item.value);
        next = item.next;
      }
      return { value: map, next };
    }
    case 7:
      if (minor === 20) return { value: false, next };
      if (minor === 21) return { value: true, next };
      if (minor === 22 || minor === 23) return { value: null, next };
      throw new RangeError('cbor: float or simple value');
    default:
      throw new RangeError('cbor: tag');
  }
}

const EVENT_TYPES = Object.freeze({ 1: 'heartbeat', 2: 'trace', 4: 'logs', 5: 'recording', 6: 'logs' });

function hex(bytes) {
  return Buffer.isBuffer(bytes) ? bytes.toString('hex') : null;
}

function text(value, max = 64) {
  return typeof value === 'string' && /^[\x20-\x7e]{1,64}$/.test(value) ? value.slice(0, max) : null;
}

/**
 * The events of one events message: [{ type, version, hardware, serial, buildId, heartbeat?, trace? }], where
 * `heartbeat` is { values } (in the build's order of its heartbeat keys, null where not set) and `trace`
 * { reason, pc, lr, coredump }. Empty for a payload this cannot read.
 */
export function readEvents(payload) {
  let top;
  try {
    top = cborItem(payload).value;
  } catch {
    return [];
  }
  const list = Array.isArray(top) ? top : [top];
  const events = [];
  for (const map of list) {
    if (!(map instanceof Map)) continue;
    const type = EVENT_TYPES[map.get(2)];
    if (type === undefined) continue;
    const info = map.get(4);
    const event = {
      type,
      version: text(map.get(9)),
      hardware: text(map.get(6)),
      serial: text(map.get(7)),
      softwareType: text(map.get(10)),
      buildId: hex(map.get(11)),
    };
    if (type === 'heartbeat' && info instanceof Map && Array.isArray(info.get(1))) {
      event.heartbeat = {
        session: Number.isInteger(info.get(2)) ? info.get(2) : 0,
        values: info.get(1).map((value) => (Number.isSafeInteger(value) || typeof value === 'string' ? value : null)),
      };
    } else if (type === 'trace' && info instanceof Map) {
      const word = (value) => (Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : null);
      event.trace = {
        reason: word(info.get(1)),
        pc: word(info.get(2)),
        lr: word(info.get(3)),
        coredump: info.get(5) === true || info.get(5) === 1,
        userReason: word(info.get(6)),
      };
    }
    events.push(event);
  }
  return events;
}

// Coredumps.

const CORE_MAGIC = 0x45524f43;
const FOOTER_MAGIC = 0x504d5544;
const BLOCK = Object.freeze({
  registers: 0,
  memory: 1,
  serial: 2,
  hardware: 4,
  reason: 5,
  padding: 6,
  machine: 7,
  software: 10,
  softwareType: 11,
  buildId: 12,
});
export const CORTEX_M_REGISTERS = Object.freeze([
  'r0',
  'r1',
  'r2',
  'r3',
  'r4',
  'r5',
  'r6',
  'r7',
  'r8',
  'r9',
  'r10',
  'r11',
  'r12',
  'sp',
  'lr',
  'pc',
  'psr',
  'msp',
  'psp',
]);

function blockText(bytes) {
  const value = bytes.toString('utf8').replace(/\0+$/, '');
  return /^[\x20-\x7e]{1,64}$/.test(value) ? value : null;
}

/**
 * A coredump: { version, hardware, serial, softwareType, buildId, reason, registers, regions, truncated }, where
 * `registers` names the Cortex-M registers and `regions` is [{ address, bytes }]. Null for what is not one.
 */
export function readCoredump(payload) {
  if (payload.length < 12 || payload.readUInt32LE(0) !== CORE_MAGIC) return null;
  const total = payload.readUInt32LE(8);
  const end = Math.min(payload.length, total > 12 ? total : payload.length);
  const core = {
    format: payload.readUInt32LE(4),
    version: null,
    hardware: null,
    serial: null,
    softwareType: null,
    buildId: null,
    reason: null,
    registers: null,
    regions: [],
    truncated: false,
  };
  let at = 12;
  while (at + 12 <= end) {
    if (payload.readUInt32LE(at) === FOOTER_MAGIC) {
      core.truncated = (payload.readUInt32LE(at + 4) & 1) !== 0;
      break;
    }
    const type = payload[at];
    const address = payload.readUInt32LE(at + 4);
    const length = payload.readUInt32LE(at + 8);
    const start = at + 12;
    if (start + length > payload.length) {
      core.truncated = true;
      break;
    }
    const bytes = payload.subarray(start, start + length);
    if (type === BLOCK.registers && length >= 4 * 17) {
      core.registers = {};
      CORTEX_M_REGISTERS.forEach((name, i) => {
        if (4 * i + 4 <= length) core.registers[name] = bytes.readUInt32LE(4 * i);
      });
    } else if (type === BLOCK.memory) core.regions.push({ address, bytes: Buffer.from(bytes) });
    else if (type === BLOCK.reason && length >= 4) core.reason = bytes.readUInt32LE(0);
    else if (type === BLOCK.software) core.version = blockText(bytes);
    else if (type === BLOCK.hardware) core.hardware = blockText(bytes);
    else if (type === BLOCK.serial) core.serial = blockText(bytes);
    else if (type === BLOCK.softwareType) core.softwareType = blockText(bytes);
    else if (type === BLOCK.buildId) core.buildId = bytes.toString('hex');
    at = start + length;
  }
  return core;
}

/** The word of the coredump's memory at `address`, or null when no region holds it. */
export function wordAt(core, address) {
  for (const region of core.regions) {
    const offset = address - region.address;
    if (offset >= 0 && offset + 4 <= region.bytes.length) return region.bytes.readUInt32LE(offset);
  }
  return null;
}

// What a crash says.

// eMemfaultRebootReason (core/reboot_reason_types.h): the reasons of a crash, in our words.
export const MEMFAULT_REASONS = Object.freeze({
  0x8000: 'unknown',
  0x8001: 'assert',
  0x8004: 'nmi',
  0x8006: 'watchdog',
  0x8008: 'panic',
  0x800a: 'out_of_memory',
  0x800b: 'stack_overflow',
  0x800c: 'watchdog',
  0x9100: 'busfault',
  0x9200: 'memmanage',
  0x9300: 'usagefault',
  0x9400: 'hardfault',
});

const SCB_CFSR = 0xe000ed28;
const SCB_HFSR = 0xe000ed2c;
const SCB_MMFAR = 0xe000ed34;
const SCB_BFAR = 0xe000ed38;
const MMARVALID = 1 << 7;
const BFARVALID = 1 << 15;
// The words of the stack above sp looked at for return addresses, and how many are kept.
export const STACK_WORDS = 64;
export const FRAMES_MAX = 4;

const hexWord = (value) => `0x${(value >>> 0).toString(16)}`;

/**
 * What a coredump says of its crash, with the build's symbols (lib/symbols.mjs) when they are known:
 * { version, reason, pc, lr, sp, psr, cfsr, hfsr, far, frames, frame, calls }. `frames` are return addresses
 * found on the stack above sp (a word that points inside a function, past its first instruction, with the
 * Thumb bit), `frame` the function pc is in and `calls` the functions of the frames. Without symbols there are
 * no names, and a frame is any such word in the image's code range.
 */
export function crashOf(core, symbols = null) {
  if (core === null || core.registers === null) return null;
  const { pc, lr, sp, psr } = core.registers;
  const cfsr = wordAt(core, SCB_CFSR);
  const hfsr = wordAt(core, SCB_HFSR);
  let far = null;
  if (cfsr !== null && cfsr & MMARVALID) far = wordAt(core, SCB_MMFAR);
  else if (cfsr !== null && cfsr & BFARVALID) far = wordAt(core, SCB_BFAR);
  const frames = [];
  const isCode = (address) =>
    symbols !== null ? symbols.functionAt(address) !== null : address >= 0x1000 && address < 0x100000;
  for (let i = 0; i < STACK_WORDS && frames.length < FRAMES_MAX && sp !== undefined; i++) {
    const word = wordAt(core, sp + 4 * i);
    if (word === null) break;
    if ((word & 1) === 0 || word === lr) continue;
    const address = word - 1;
    if (!isCode(address)) continue;
    // A function's own address (a pointer to it on the stack) is not a place it returns to.
    const owner = symbols?.functionAt(address) ?? null;
    if (owner !== null && owner.start === address) continue;
    if (frames.at(-1) !== word) frames.push(word);
  }
  const name = (address) => symbols?.functionAt(address & ~1)?.name ?? null;
  return {
    version: core.version,
    reason: MEMFAULT_REASONS[core.reason] ?? 'unknown',
    pc: hexWord(pc),
    lr: hexWord(lr),
    sp: hexWord(sp),
    psr: hexWord(psr),
    cfsr: cfsr === null ? null : hexWord(cfsr),
    hfsr: hfsr === null ? null : hexWord(hfsr),
    far: far === null ? null : hexWord(far),
    frames: frames.map(hexWord),
    frame: name(pc),
    calls: frames.map((word) => name(word)),
    truncated: core.truncated,
  };
}
