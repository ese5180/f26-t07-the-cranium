/**
 * Our own copy of what the boards send Memfault (docs/own-observability.md, stage 3). The forwarder
 * (forwarder.mjs) hands this each chunk it has passed on to Memfault, before it answers the board, so a board's
 * chunks come here one at a time and in order. Here they are put back together into the SDK's messages
 * (lib/mflt-decode.mjs), and each message becomes what our console shows:
 *
 *   a coredump    one `restart` event, what `fault` (lib/events.mjs faultItem): its reason, registers,
 *                 return addresses and, with the build's symbols, the functions; our Issues group it
 *   a heartbeat   one `M#` item of the board's metrics (lib/metrics.mjs), named with the build's symbols;
 *                 a board's Vitals sum and chart them
 *
 * What a board's message has so far waits in the events table (pk <thing>, sk "MF#pending": { total, data in
 * base64 }, kept a day). Nothing here ever fails the forwarding: a problem is a line in the log.
 *
 * Like forwarder.mjs, nothing here imports the AWS SDK: the store is passed in (aws-memfault.mjs).
 */

import { createHash } from 'node:crypto';

import { faultItem } from './events.mjs';
import { crashOf, readCoredump, readEvents, readMessage, takeChunk } from './mflt-decode.mjs';
import { metricsItem, metricsOfHeartbeat } from './metrics.mjs';
import { checkSymbols, withLookups } from './symbols.mjs';

export const PENDING_SK = 'MF#pending';
export const PENDING_DAYS = 1;
// How long a version's symbols, or that it has none, are kept in memory.
export const SYMBOLS_CACHE_MS = 10 * 60_000;
// The SDK's heartbeat session (metrics/src/memfault_metrics.c): sessions of their own are not hourly.
const HEARTBEAT_SESSION = 0;
const HOUR_MS = 3_600_000;

/**
 * @param {object} options
 * @param {{ readPending(thing): Promise<{ total, data: Buffer }|null>,
 *           writePending(thing, pending, ttl): Promise<void>,
 *           clearPending(thing): Promise<void>,
 *           putEvent(item): Promise<void>,
 *           readSymbols(version): Promise<object|null> }} options.store
 * @param {(line: object) => void} options.log
 */
export function createOwnCopy({ store, log }) {
  const symbolsCache = new Map();

  /** A version's symbols with lookups, or null when none were stored with its release. */
  async function symbolsOf(version, nowMs) {
    if (typeof version !== 'string') return null;
    const kept = symbolsCache.get(version);
    if (kept !== undefined && nowMs - kept.at < SYMBOLS_CACHE_MS) return kept.symbols;
    let symbols = null;
    try {
      const raw = await store.readSymbols(version);
      symbols = raw === null ? null : withLookups(checkSymbols(raw, { version }));
    } catch (error) {
      log({
        level: 'warn',
        event: 'symbols_unreadable',
        version,
        error: String(error?.code ?? error?.name ?? 'error'),
      });
    }
    symbolsCache.set(version, { symbols, at: nowMs });
    return symbols;
  }

  async function coredump(thing, payload, atMs, digest) {
    const core = readCoredump(payload);
    if (core === null) {
      log({ level: 'warn', event: 'own_copy_unread', thing, kind: 'coredump' });
      return 0;
    }
    const symbols = await symbolsOf(core.version, atMs);
    const crash = crashOf(core, symbols);
    if (crash === null) {
      log({ level: 'warn', event: 'own_copy_unread', thing, kind: 'coredump_registers' });
      return 0;
    }
    await store.putEvent(faultItem(thing, atMs, digest.slice(0, 6), crash));
    log({ event: 'own_copy', thing, kind: 'coredump', reason: crash.reason, symbols: symbols !== null });
    return 1;
  }

  async function events(thing, payload, atMs) {
    const heartbeats = readEvents(payload).filter(
      (event) => event.type === 'heartbeat' && event.heartbeat && event.heartbeat.session === HEARTBEAT_SESSION
    );
    // Several in one message (the board was offline): the newest at the time it came, each before it an
    // interval earlier.
    let at = atMs;
    let kept = 0;
    for (const event of heartbeats.reverse()) {
      const symbols = await symbolsOf(event.version, atMs);
      if (symbols === null || symbols.metrics.length === 0) {
        log({ level: 'warn', event: 'own_copy_unnamed', thing, kind: 'heartbeat', version: event.version });
        continue;
      }
      const { fields, named } = metricsOfHeartbeat(symbols.metrics, event.heartbeat.values);
      if (named === 0) continue;
      await store.putEvent(metricsItem(thing, at, { version: event.version }, fields));
      kept += 1;
      at -= Number.isSafeInteger(fields.intervalMs) && fields.intervalMs > 0 ? fields.intervalMs : HOUR_MS;
    }
    if (kept > 0) log({ event: 'own_copy', thing, kind: 'heartbeat', heartbeats: kept });
    return kept;
  }

  /** One chunk of a board, which Memfault has been given. Returns how many records it made. */
  return async function take({ thing, chunk, atMs }) {
    const pending = await store.readPending(thing);
    const step = takeChunk(pending, chunk);
    if (step.problem !== undefined && step.problem !== 'repeated') {
      log({ level: 'warn', event: 'own_copy_chunk', thing, problem: step.problem });
    }
    if (step.message === undefined) {
      if (step.pending === null && pending !== null) await store.clearPending(thing);
      else if (step.pending !== null && step.pending !== pending) {
        await store.writePending(thing, step.pending, Math.floor(atMs / 1000) + PENDING_DAYS * 86_400);
      }
      return 0;
    }
    if (pending !== null) await store.clearPending(thing);
    const message = readMessage(step.message);
    if (message === null) {
      log({ level: 'warn', event: 'own_copy_unread', thing, kind: 'message' });
      return 0;
    }
    const digest = createHash('sha256').update(step.message).digest('hex');
    if (message.type === 'coredump') return coredump(thing, message.payload, atMs, digest);
    if (message.type === 'events') return events(thing, message.payload, atMs);
    return 0;
  };
}
