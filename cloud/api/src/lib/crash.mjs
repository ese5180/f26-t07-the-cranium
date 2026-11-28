/**
 * The boards' own record of their last crash (docs/own-observability.md, stage 3; firmware 1.22.0).
 * On a fault the board keeps 56 bytes in RAM that outlive the reset (firmware/app/src/own/crash_record.h),
 * and after the restart sends them in the shadow with its boot diary, on every connection, as numbers:
 *
 *   "crash": { "f": 1, "boot": 12, "v": 18219008, "why": 4, "r": [pc, lr, sp, psr, cfsr, far, f0, f1, f2, f3] }
 *
 * its format, the boot that crashed, the version as one number (major << 24 | minor << 16 | revision << 8 |
 * build: 18219008 is 1.22.0+0), the reason's number in CRASH_REASONS, and ten words in decimal: the
 * registers, then the return addresses found on the stack, 0 where none was. readCrash() turns it into
 * { boot, version, reason, pc, lr, sp, psr, cfsr, far, frames } with the words in hex. A failed assert's
 * pc is where it failed (the return address of its call into the board's assert handler), not the one
 * pc every assert's exception has, so each assert is an issue of its own.
 *
 * The same crash comes again with every connection, so a crash is new when its boot, version or pc
 * differ from the one the shadow had (lib/events.mjs makes one `fault` event of it). Our own Issues
 * group it by its reason and pc with its version.
 *
 * No AWS here.
 */

import { strictVersion } from './validate.mjs';

// By the number the board sends (firmware/app/src/own/crash_record.h enum crash_reason): never reordered.
// 7 and 10 are numbers no board gives out (a watchdog reset and running out of memory reach no fault
// handler of the firmware's): an unknown fault if one ever came.
export const CRASH_REASONS = Object.freeze([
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
]);

export const CRASH_FRAMES_MAX = 4;
export const CRASH_FORMAT = 1;
// pc, lr, sp, psr, cfsr, far and the four frames.
export const CRASH_WORDS = 10;
export const ADDRESS = /^0x[0-9a-f]{1,8}$/;

/** Each reason in words, for a sentence: "Crashed: a usage fault". */
export const REASON_WORDS = Object.freeze({
  unknown: 'an unknown fault',
  hardfault: 'a hard fault',
  memmanage: 'a memory protection fault',
  busfault: 'a bus fault',
  usagefault: 'a usage fault',
  assert: 'a failed assertion',
  panic: 'a kernel panic',
  stack_overflow: 'a stack overflow',
  nmi: 'a non-maskable interrupt',
});

/** The Configurable Fault Status Register's bits that say what went wrong (Armv8-M), in words. */
const CFSR_BITS = Object.freeze([
  [0, 'an instruction fetch the MPU forbids'],
  [1, 'a data access the MPU forbids'],
  [3, 'a MemManage fault while unstacking'],
  [4, 'a MemManage fault while stacking'],
  [5, 'a MemManage fault saving the FPU state'],
  [8, 'an instruction bus error'],
  [9, 'a precise data bus error'],
  [10, 'an imprecise data bus error'],
  [11, 'a bus fault while unstacking'],
  [12, 'a bus fault while stacking'],
  [13, 'a bus fault saving the FPU state'],
  [16, 'an undefined instruction'],
  [17, 'an invalid state (no Thumb bit)'],
  [18, 'an invalid return address'],
  [19, 'no coprocessor'],
  [20, 'a stack overflow (stack limit)'],
  [24, 'an unaligned access'],
  [25, 'a divide by zero'],
]);
const MMARVALID = 1 << 7;
const BFARVALID = 1 << 15;

function own(value, key) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)
    ? value[key]
    : undefined;
}

const word = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function address(value) {
  return typeof value === 'string' && ADDRESS.test(value) ? value : null;
}

/** The crash in a board's reported state, or null when there is none or it is not well formed. */
export function readCrash(reported) {
  const crash = own(reported, 'crash');
  if (crash === undefined) return null;
  const boot = own(crash, 'boot');
  const packed = own(crash, 'v');
  const why = own(crash, 'why');
  const words = own(crash, 'r');
  if (own(crash, 'f') !== CRASH_FORMAT || !word(boot) || !word(packed)) return null;
  if (!Number.isInteger(why) || why < 0 || why > 255) return null;
  if (!Array.isArray(words) || words.length !== CRASH_WORDS || !words.every(word)) return null;
  const version = strictVersion(`${packed >>> 24}.${(packed >>> 16) & 255}.${(packed >>> 8) & 255}+${packed & 255}`);
  if (version === null) return null;
  const hex = (value) => `0x${value.toString(16)}`;
  const [pc, lr, sp, psr, cfsr, far, ...frames] = words.map(hex);
  return {
    boot,
    version: version.text,
    reason: CRASH_REASONS[why] ?? 'unknown',
    pc,
    lr,
    sp,
    psr,
    cfsr,
    far,
    frames: frames.filter((frame) => frame !== '0x0').slice(0, CRASH_FRAMES_MAX),
  };
}

/** Whether two crashes are the same one: the same boot, version and pc. */
export function sameCrash(a, b) {
  return a !== null && b !== null && a.boot === b.boot && a.version === b.version && a.pc === b.pc;
}

/** What the fault status register says, in words: [] when it says nothing. */
export function cfsrWords(cfsr) {
  const bits = typeof cfsr === 'string' && ADDRESS.test(cfsr) ? Number.parseInt(cfsr.slice(2), 16) : 0;
  return CFSR_BITS.filter(([bit]) => (bits & (2 ** bit)) !== 0).map(([, words]) => words);
}

/** The address the fault was at, when the status register says the board kept it: null otherwise. */
export function faultAddress(cfsr, far) {
  const bits = typeof cfsr === 'string' && ADDRESS.test(cfsr) ? Number.parseInt(cfsr.slice(2), 16) : 0;
  return (bits & (MMARVALID | BFARVALID)) !== 0 && address(far) !== null ? far : null;
}

/** "Crashed: a usage fault (an undefined instruction) at 0x1a2b4 on 1.22.0+0, boot 12". */
export function crashText(crash) {
  const why = cfsrWords(crash.cfsr);
  const at = faultAddress(crash.cfsr, crash.far);
  return (
    `Crashed: ${REASON_WORDS[crash.reason] ?? REASON_WORDS.unknown}` +
    `${why.length > 0 ? ` (${why.join(', ')})` : ''} at ${crash.pc}` +
    `${at === null ? '' : `, address ${at}`} on ${crash.version}, boot ${crash.boot}`
  ).slice(0, 200);
}
