/**
 * The recorder (EventsFn): it turns what AWS IoT rules hand it into events and samples in the
 * events table. lib/events.mjs says what is recorded from shadows and connections and why, and
 * lib/lines.mjs what is recorded from a board's log; this is the part that writes.
 *
 * A message from a rule comes from a board, or from AWS IoT about a board, and is never
 * trusted: a message that is not one of the three kinds, or not about a board of this project's
 * naming, is dropped with a line in the log that names neither its content nor its sender.
 * A line of a board's log that holds what is never stored (a passkey, a password, a key) is
 * dropped with a line in the log that names its board and its tag, never its text: count them
 * with `cloud/logs.sh events` and the word line_withheld. A write that fails is thrown, so that
 * Lambda tries the message again (EventInvokeConfig in infra/template.yaml limits how often and
 * for how long).
 *
 * The update history (lib/updates.mjs): what an event or a line says of an update is also a fact in
 * the board's partition of update facts (pk "UPD#<thing>"), put only where none is or where the one
 * there is later, so that a message tried again, or a board that says the same on every boot, leaves
 * one. A shadow document's facts are put before its events: a failure then leaves nothing for the
 * retry to repeat. A line's come after it, and a retry of the line finds its own claim and puts them.
 *
 * Alerts (alerts.mjs): once the events of a message are stored, the alerter is told about them, and
 * about a connection or disconnection; an EventBridge rule also runs this function every 5 minutes for
 * the alerts that are due. An alert that cannot be handled never fails the message.
 *
 * Like app.mjs, nothing here imports the AWS SDK: the store is passed in.
 */

import { randomBytes } from 'node:crypto';

import { isScheduledCheck } from './alerts.mjs';
import { describeError } from './http.mjs';
import { recordsOf } from './lib/events.mjs';
import { isLineMessage, recordsFromLine } from './lib/lines.mjs';
import { isSessionMessage, recordsFromSession } from './lib/sessions.mjs';
import { factsFromItems } from './lib/updates.mjs';

/**
 * @param {object} options
 * @param {{ putEvent: (item: object) => Promise<void>,
 *           claimLine: (claim: object) => Promise<{ ok: boolean }>,
 *           putUpdateFact: (fact: object) => Promise<{ ok: boolean }> }} options.store
 *        aws.mjs createEventStore
 * @param {{ afterRecord: Function, check: Function } | null} [options.alerts]
 *        the alerter (alerts.mjs): told what each message made, and run by the scheduled check;
 *        null records events only
 * @param {() => number|Date} [options.now]
 * @param {(count: number) => string} [options.randomHex]
 * @param {(line: object) => void} [options.log]
 * @returns {(message: object) => Promise<{ recorded: number }>} the Lambda handler
 */
export function createRecorder({
  store,
  alerts = null,
  now = Date.now,
  randomHex = (count) => randomBytes(count).toString('hex'),
  log = (line) => console.log(JSON.stringify(line)),
}) {
  if (store === undefined || store === null) throw new TypeError('createRecorder needs a store');
  const clock = () => {
    const value = now();
    return value instanceof Date ? value.getTime() : value;
  };

  /** One line of a board's log: its claim, then the line, unless the claim says it is here already. */
  async function recordLine(message) {
    const made = recordsFromLine(message, { nowMs: clock() });
    if (made.ignored !== undefined) {
      log({ level: 'warn', event: 'message_ignored', reason: made.ignored });
      return { recorded: 0 };
    }
    if (made.withheld !== undefined) {
      log({ level: 'warn', event: 'line_withheld', thing: made.thing, tag: made.tag, reason: made.withheld });
      return { recorded: 0 };
    }
    const [line] = made.items;
    try {
      const claimed = await store.claimLine(made.claim);
      if (!claimed.ok) {
        log({ event: 'line_repeated', thing: made.thing, boot: line.boot, seq: line.seq });
        return { recorded: 0 };
      }
      await store.putEvent(line);
      for (const fact of factsFromItems(made.items)) await store.putUpdateFact(fact);
    } catch (error) {
      log({ level: 'error', event: 'record_failed', thing: made.thing, error: describeError(error) });
      throw error;
    }
    if (made.metrics === true) {
      log({ event: 'recorded', thing: made.thing, kinds: ['metrics'], samples: 0 });
      return { recorded: 1 };
    }
    log({ event: 'recorded', thing: made.thing, kinds: [line.kind], tag: line.tag, samples: 0 });
    return { recorded: 1 };
  }

  /** A session or "now playing" message of a board (lib/sessions.mjs): idempotent puts into its own partition. */
  async function recordSession(message) {
    const made = recordsFromSession(message, { nowMs: clock() });
    if (made.ignored !== undefined) {
      log({ level: 'warn', event: 'message_ignored', reason: made.ignored, channel: 'session' });
      return { recorded: 0 };
    }
    try {
      for (const item of made.items) await store.putEvent(item);
    } catch (error) {
      log({ level: 'error', event: 'record_failed', thing: made.thing, error: describeError(error) });
      throw error;
    }
    log({ event: 'recorded', thing: made.thing, kinds: ['session'], items: made.items.length });
    return { recorded: made.items.length };
  }

  return async function handler(message) {
    if (isSessionMessage(message)) return recordSession(message);
    if (isLineMessage(message)) return recordLine(message);
    // Every 5 minutes (AlertCheckRule): the alerts that are due, and nothing to record.
    if (isScheduledCheck(message)) return { recorded: 0, alerts: alerts === null ? 0 : await alerts.check() };
    const made = recordsOf(message, { nowMs: clock(), randomHex });
    if (made.ignored !== undefined) {
      log({ level: 'warn', event: 'message_ignored', reason: made.ignored });
      return { recorded: 0 };
    }
    // A light heartbeat (firmware 1.20.4), every few seconds from each board: nothing to keep and nothing to
    // tell, so not a line in the log either.
    if (made.beat === true) return { recorded: 0 };
    const events = made.items.filter((item) => item.sk.startsWith('E#'));
    try {
      for (const fact of factsFromItems(events)) await store.putUpdateFact(fact);
      // A few items at most, in order: the events of one report keep theirs.
      for (const item of made.items) await store.putEvent(item);
    } catch (error) {
      log({ level: 'error', event: 'record_failed', thing: made.thing, error: describeError(error) });
      throw error;
    }
    log({
      event: 'recorded',
      thing: made.thing,
      kinds: events.map((item) => item.kind),
      samples: made.items.length - events.length,
    });
    // After the events are on record, and never in their way: the alerter logs its own failures.
    if (alerts !== null) await alerts.afterRecord(message, events);
    return { recorded: made.items.length };
  };
}
