/**
 * A crash in words (docs/own-observability.md, stage 3): what our own copy of a board's Memfault coredump
 * says (lib/mflt-decode.mjs crashOf), as the text of its `fault` event and on an issue's page.
 *
 * No AWS here.
 */

export const ADDRESS = /^0x[0-9a-f]{1,8}$/;
export const CRASH_FRAMES_MAX = 4;

/** Each reason (lib/mflt-decode.mjs MEMFAULT_REASONS) in words, for a sentence: "Crashed: a usage fault". */
export const REASON_WORDS = Object.freeze({
  unknown: 'an unknown fault',
  hardfault: 'a hard fault',
  memmanage: 'a memory protection fault',
  busfault: 'a bus fault',
  usagefault: 'a usage fault',
  assert: 'a failed assertion',
  panic: 'a kernel panic',
  watchdog: 'the software watchdog',
  stack_overflow: 'a stack overflow',
  nmi: 'a non-maskable interrupt',
  out_of_memory: 'running out of memory',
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

const bitsOf = (cfsr) => (typeof cfsr === 'string' && ADDRESS.test(cfsr) ? Number.parseInt(cfsr.slice(2), 16) : 0);

/** What the fault status register says, in words: [] when it says nothing. */
export function cfsrWords(cfsr) {
  const bits = bitsOf(cfsr);
  return CFSR_BITS.filter(([bit]) => (bits & (2 ** bit)) !== 0).map(([, words]) => words);
}

/** The address the fault was at, when the status register says the board kept it: null otherwise. */
export function faultAddress(cfsr, far) {
  return (bitsOf(cfsr) & (MMARVALID | BFARVALID)) !== 0 && typeof far === 'string' && ADDRESS.test(far) ? far : null;
}

/** "Crashed: a usage fault (an undefined instruction) at 0x1a2b4 in crash_demo_on_tick, on 1.19.3+0". */
export function crashText(crash) {
  const why = cfsrWords(crash.cfsr);
  const at = faultAddress(crash.cfsr, crash.far);
  return (
    `Crashed: ${REASON_WORDS[crash.reason] ?? REASON_WORDS.unknown}` +
    `${why.length > 0 ? ` (${why.join(', ')})` : ''} at ${crash.pc}` +
    `${crash.frame ? ` in ${crash.frame}` : ''}` +
    `${at === null ? '' : `, address ${at}`}` +
    `${crash.version ? `, on ${crash.version}` : ''}`
  ).slice(0, 200);
}
