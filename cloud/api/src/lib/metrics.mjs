/**
 * The boards' own hourly heartbeat (docs/own-observability.md, stage 3; firmware 1.22.0): once an hour a
 * board without the Memfault SDK (the default build) sends what it counted to its board log as one line
 * with the tag `metrics` (firmware/app/src/own/heartbeat_line.h):
 *
 *   1 3600000,3598012,3600000,0,0,120,0,-58,312,1024,5012,1,0,0,0,0,
 *
 * A format number, a space, then the values by position, comma-separated, each empty when the board
 * had none that hour: a signal that could not be read, and chunk retries, which only a build with
 * Memfault had. A value
 * outside its range is left out as unknown, the rest of the hour kept. The recorder keeps each line as
 * one item of the events table instead of a log line:
 *
 *   pk = <thing>, sk = "M#<ISO time>"   { boot, seq, format, <name>: number, ... }, kept 90 days
 *
 * A format is never changed once a board sends it: a new metric goes at the end of the list (a board
 * with fewer values sends fewer), and a metric whose meaning changes takes a new format number.
 *
 * No AWS here, and no clock.
 */

export const METRIC_DAYS = 90;
export const METRICS_TAG = 'metrics';

/** What each value of a format is, in order: its name, and the most it can be. */
export const METRIC_FORMATS = Object.freeze({
  1: Object.freeze([
    // The heartbeat's length, and the time on AWS IoT and on Wi-Fi in it, in ms. A timer that never ran
    // that hour is empty: no time.
    { name: 'intervalMs', min: 0, max: 2 ** 32 - 1 },
    { name: 'cloudMs', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'wifiMs', min: 0, max: 2 ** 32 - 1, count: true },
    // Counts in the hour.
    { name: 'wifiDrops', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'mqttReconnects', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'reportsSent', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'reportsFailed', min: 0, max: 2 ** 32 - 1, count: true },
    // The Wi-Fi signal at its last reading, dBm. 0 is the board's failed reading, which it leaves empty
    // (HEARTBEAT_RSSI_MIN to HEARTBEAT_RSSI_MAX in heartbeat_line.h): a 0 from any board is unknown too.
    { name: 'rssi', min: -127, max: -1 },
    // CPU in use since the last heartbeat (the cycles not spent idle), in hundredths of a percent.
    { name: 'cpuX100', min: 0, max: 10_000 },
    // The least free stack of the timer thread, bytes.
    { name: 'timerStackFree', min: 0, max: 2 ** 32 - 1 },
    // Supply voltage in mV, and USB power (0 or 1).
    { name: 'supplyMv', min: 0, max: 10_000 },
    { name: 'usb', min: 0, max: 1 },
    // Updates that ended in the hour (counted with their outcome, after the update's restart), those of
    // them that failed or rolled back, and jobs the board refused.
    { name: 'updates', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'updatesFailed', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'updatesRefused', min: 0, max: 2 ** 32 - 1, count: true },
    { name: 'stuckRestarts', min: 0, max: 2 ** 32 - 1 },
    // Memfault chunks sent again: a board without Memfault leaves it empty, which is unknown, not 0.
    { name: 'chunkRetries', min: 0, max: 2 ** 32 - 1 },
  ]),
});

/** Every name any format has, for reading items back. */
export const METRIC_NAMES = Object.freeze([
  ...new Set(Object.values(METRIC_FORMATS).flatMap((list) => list.map((metric) => metric.name))),
]);

const LINE = /^([1-9][0-9]{0,2}) ([-0-9,]{0,200})$/;
const VALUE = /^-?[0-9]{1,10}$/;
const KEY = /^M#(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

/**
 * The values of one heartbeat line: { format, values: { name: number } }, or null for a line that is
 * not one of a format this cloud knows. A counter the board left empty is 0 (it did not move that
 * hour, or a timer never ran); any other empty value is left out (unknown), and so is a number
 * outside its range: one bad reading does not lose the hour.
 */
export function parseHeartbeatLine(text) {
  if (typeof text !== 'string') return null;
  const match = LINE.exec(text);
  if (match === null) return null;
  const format = Number(match[1]);
  const list = METRIC_FORMATS[format];
  if (list === undefined) return null;
  const fields = match[2].split(',');
  // The format's values by position: fewer from an older board of that format are fine, and a newer board's
  // values after them (a metric added at the end) wait for a console that knows them, numbers all the same.
  if (fields.slice(list.length).some((field) => field !== '' && !VALUE.test(field))) return null;
  const values = {};
  for (let i = 0; i < list.length; i++) {
    const metric = list[i];
    const field = fields[i];
    if (field === undefined || field === '') {
      if (metric.count && field !== undefined) values[metric.name] = 0;
      continue;
    }
    if (!VALUE.test(field)) return null;
    const value = Number(field);
    if (Number.isSafeInteger(value) && value >= metric.min && value <= metric.max) values[metric.name] = value;
  }
  return { format, values };
}

export function metricsKey(atMs) {
  return `M#${new Date(atMs).toISOString()}`;
}

/** The lower and upper bound of the heartbeats between two times, for a query on the sort key. */
export function metricsRange(fromMs, toMs) {
  return { low: `M#${new Date(fromMs).toISOString()}`, high: `M#${new Date(toMs).toISOString()}~` };
}

/** The item a heartbeat line becomes, at the time the board took it. */
export function metricsItem(thing, atMs, { boot, seq }, parsed) {
  return {
    pk: thing,
    sk: metricsKey(atMs),
    boot,
    seq,
    format: parsed.format,
    ...parsed.values,
    ttl: Math.floor(atMs / 1000) + METRIC_DAYS * 86_400,
  };
}

/**
 * A heartbeat as the API returns it, or null for an item that is not one: { at, boot, <name>... }.
 * Items are checked again on the way out: the table is not trusted either.
 */
export function metricsFromItem(item) {
  const match = typeof item?.sk === 'string' ? KEY.exec(item.sk) : null;
  if (match === null) return null;
  const list = METRIC_FORMATS[item.format];
  if (list === undefined) return null;
  const point = { at: match[1], format: item.format };
  if (Number.isSafeInteger(item.boot) && item.boot >= 0) point.boot = item.boot;
  for (const metric of list) {
    const value = item[metric.name];
    if (Number.isSafeInteger(value) && value >= metric.min && value <= metric.max) point[metric.name] = value;
  }
  return point;
}

/**
 * What a board's heartbeats say over a window: the hours they cover, the share of them on AWS IoT and
 * on Wi-Fi, and the totals and extremes the Vitals page shows. Null without heartbeats.
 */
export function summarizeHeartbeats(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  let intervalMs = 0;
  let cloudMs = 0;
  let wifiMs = 0;
  let cloudKnownMs = 0;
  let wifiKnownMs = 0;
  const totals = {
    wifiDrops: 0,
    mqttReconnects: 0,
    reportsSent: 0,
    reportsFailed: 0,
    updatesFailed: 0,
  };
  // Only a board with Memfault counted these: null when no heartbeat had them.
  let chunkRetries = null;
  let cpuMax = null;
  let stackLeast = null;
  let supplyLeast = null;
  let supplyMost = null;
  for (const point of points) {
    const length = point.intervalMs;
    if (Number.isSafeInteger(length) && length > 0) {
      intervalMs += length;
      if (Number.isSafeInteger(point.cloudMs)) {
        cloudMs += Math.min(point.cloudMs, length);
        cloudKnownMs += length;
      }
      if (Number.isSafeInteger(point.wifiMs)) {
        wifiMs += Math.min(point.wifiMs, length);
        wifiKnownMs += length;
      }
    }
    for (const name of Object.keys(totals)) {
      if (Number.isSafeInteger(point[name])) totals[name] += point[name];
    }
    if (Number.isSafeInteger(point.chunkRetries)) chunkRetries = (chunkRetries ?? 0) + point.chunkRetries;
    if (Number.isSafeInteger(point.cpuX100)) cpuMax = Math.max(cpuMax ?? 0, point.cpuX100);
    if (Number.isSafeInteger(point.timerStackFree)) {
      stackLeast = stackLeast === null ? point.timerStackFree : Math.min(stackLeast, point.timerStackFree);
    }
    if (Number.isSafeInteger(point.supplyMv) && point.supplyMv > 0) {
      supplyLeast = supplyLeast === null ? point.supplyMv : Math.min(supplyLeast, point.supplyMv);
      supplyMost = supplyMost === null ? point.supplyMv : Math.max(supplyMost, point.supplyMv);
    }
  }
  return {
    heartbeats: points.length,
    hours: Math.round((intervalMs / 3_600_000) * 10) / 10,
    cloudShare: cloudKnownMs > 0 ? cloudMs / cloudKnownMs : null,
    wifiShare: wifiKnownMs > 0 ? wifiMs / wifiKnownMs : null,
    ...totals,
    chunkRetries,
    cpuMaxX100: cpuMax,
    timerStackLeast: stackLeast,
    supplyLeastMv: supplyLeast,
    supplyMostMv: supplyMost,
  };
}
