/**
 * A firmware build's symbols, for reading its coredumps and heartbeats (docs/own-observability.md, stage 3), as
 * Memfault reads them with the build's ELF. tools/own_symbols.py takes them from build/app/zephyr/zephyr.elf,
 * scripts/firmware/upload-to-console.sh sends them with the release, and the console keeps them in the
 * firmware bucket at symbols/<version>.json:
 *
 *   { "format": 1, "version": "1.19.3+0", "buildId": "<hex>", "functions": [[start, size, "name"], ...],
 *     "metrics": ["MemfaultSdkMetric_IntervalMs", ...] }
 *
 * `functions` are the ELF's function symbols, by address; `metrics` the names of the heartbeat's keys in the
 * order the SDK writes their values (the build's enum MfltMetricsIndex, heartbeat session).
 *
 * No AWS here.
 */

import { strictVersion } from './validate.mjs';

export const SYMBOLS_FORMAT = 1;
export const FUNCTIONS_MAX = 50_000;
export const METRICS_MAX = 256;
export const SYMBOLS_BYTES_MAX = 4 * 1024 * 1024;

const NAME = /^[A-Za-z_][A-Za-z0-9_.$]{0,127}$/;
const BUILD_ID = /^[0-9a-f]{8,64}$/;
const METRIC = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export class SymbolsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The object key of a version's symbols in the firmware bucket. */
export function symbolsKey(version) {
  return `symbols/${version}.json`;
}

/**
 * Symbols as sent, checked and put in order: { format, version, buildId, functions, metrics }. Throws a
 * SymbolsError with a code and words for a person.
 */
export function checkSymbols(raw, { version = null } = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SymbolsError('invalid_symbols', 'The symbols must be a JSON object.');
  }
  if (raw.format !== SYMBOLS_FORMAT) {
    throw new SymbolsError('invalid_symbols', `The symbols must be of format ${SYMBOLS_FORMAT}.`);
  }
  const parsed = strictVersion(raw.version);
  if (parsed === null) throw new SymbolsError('invalid_symbols', 'The symbols must name their version, as 1.2.3+4.');
  if (version !== null && parsed.text !== version) {
    throw new SymbolsError('symbols_version', `These symbols are of ${parsed.text}, not of ${version}.`);
  }
  const buildId = raw.buildId === undefined || raw.buildId === null ? null : raw.buildId;
  if (buildId !== null && (typeof buildId !== 'string' || !BUILD_ID.test(buildId))) {
    throw new SymbolsError('invalid_symbols', 'The build ID must be hex digits.');
  }
  if (!Array.isArray(raw.functions) || raw.functions.length === 0 || raw.functions.length > FUNCTIONS_MAX) {
    throw new SymbolsError('invalid_symbols', `The symbols need 1 to ${FUNCTIONS_MAX} functions.`);
  }
  const functions = [];
  for (const one of raw.functions) {
    if (
      !Array.isArray(one) ||
      one.length !== 3 ||
      !Number.isInteger(one[0]) ||
      one[0] < 0 ||
      one[0] > 0xffffffff ||
      !Number.isInteger(one[1]) ||
      one[1] < 1 ||
      one[1] > 0x100000 ||
      typeof one[2] !== 'string' ||
      !NAME.test(one[2])
    ) {
      throw new SymbolsError('invalid_symbols', 'Each function must be [start, size, name].');
    }
    functions.push([one[0], one[1], one[2]]);
  }
  functions.sort((a, b) => a[0] - b[0]);
  const metrics = raw.metrics === undefined ? [] : raw.metrics;
  if (!Array.isArray(metrics) || metrics.length > METRICS_MAX || !metrics.every((name) => METRIC.test(name))) {
    throw new SymbolsError('invalid_symbols', `The metrics must be at most ${METRICS_MAX} names.`);
  }
  return { format: SYMBOLS_FORMAT, version: parsed.text, buildId, functions, metrics: [...metrics] };
}

/** Checked symbols with lookups: { ...symbols, functionAt(address) -> { start, size, name } | null }. */
export function withLookups(symbols) {
  const { functions } = symbols;
  return {
    ...symbols,
    functionAt(address) {
      let low = 0;
      let high = functions.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const [start, size, name] = functions[mid];
        if (address < start) high = mid - 1;
        else if (address >= start + size) low = mid + 1;
        else return { start, size, name };
      }
      return null;
    },
  };
}
