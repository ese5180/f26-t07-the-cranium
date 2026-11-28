/**
 * The boards' hourly heartbeats, from our own copy of what they send Memfault (docs/own-observability.md,
 * stage 3). Every hour the Memfault SDK on a board takes a heartbeat of its metrics and sends it as an event in
 * its chunks; the forwarder keeps a copy (lib/own-memfault.mjs), lib/mflt-decode.mjs reads its values, and the
 * build's symbols (lib/symbols.mjs) name them, in the order of the build's heartbeat keys. What the Vitals page
 * shows is kept, under our own names, as one item of the events table:
 *
 *   pk = <thing>, sk = "M#<ISO time>"   { version, <name>: number, ... }, kept 90 days
 *
 * No AWS here, and no clock.
 */

export const METRIC_DAYS = 90;
const U32 = 2 ** 32 - 1;

/**
 * Our name for each metric we keep, and the Memfault metric it is (firmware/app/config/
 * memfault_metrics_heartbeat_config.def and the SDK's own). A counter or timer the SDK did not set that hour
 * is 0 (it did not move); any other is left out (unknown).
 */
export const METRIC_FIELDS = Object.freeze([
  { name: 'intervalMs', from: 'MemfaultSdkMetric_IntervalMs', min: 0, max: U32 },
  { name: 'cloudMs', from: 'connectivity_connected_time_ms', min: 0, max: U32, count: true },
  { name: 'wifiMs', from: 'wifi_connected_time_ms', min: 0, max: U32, count: true },
  { name: 'wifiDrops', from: 'wifi_disconnect_count', min: 0, max: U32, count: true },
  { name: 'mqttReconnects', from: 'mqtt_reconnect_count', min: 0, max: U32, count: true },
  { name: 'reportsSent', from: 'sync_successful', min: 0, max: U32, count: true },
  { name: 'reportsFailed', from: 'sync_failure', min: 0, max: U32, count: true },
  { name: 'rssi', from: 'wifi_sta_rssi', min: -127, max: 0 },
  { name: 'cpuX100', from: 'cpu_usage_pct', min: 0, max: 10_000 },
  { name: 'timerStackFree', from: 'TimerTaskFreeStack', min: 0, max: U32 },
  { name: 'heapFree', from: 'Heap_BytesFree', min: 0, max: U32 },
  { name: 'supplyMv', from: 'supply_mv', min: 0, max: 10_000 },
  { name: 'usb', from: 'power_usb_present', min: 0, max: 1 },
  { name: 'updates', from: 'ota_attempt_count', min: 0, max: U32, count: true },
  { name: 'updatesFailed', from: 'ota_failure_count', min: 0, max: U32, count: true },
  { name: 'updatesRefused', from: 'ota_refusal_count', min: 0, max: U32, count: true },
  { name: 'stuckRestarts', from: 'stuck_restart_count', min: 0, max: U32 },
  { name: 'chunkRetries', from: 'memfault_chunk_retry_count', min: 0, max: U32, count: true },
]);
export const METRIC_NAMES = Object.freeze(METRIC_FIELDS.map((field) => field.name));
const BY_MEMFAULT_NAME = new Map(METRIC_FIELDS.map((field) => [field.from, field]));
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,5}\+\d{1,10}$/;
const KEY = /^M#(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

const fits = (field, value) => Number.isSafeInteger(value) && value >= field.min && value <= field.max;

/**
 * Our fields of one heartbeat: its values (in the build's order, null where not set) named by the build's
 * heartbeat keys. Returns { fields, named }: `named` is how many of our fields the build has.
 */
export function metricsOfHeartbeat(names, values) {
  const fields = {};
  let named = 0;
  for (let i = 0; i < names.length && i < values.length; i++) {
    const field = BY_MEMFAULT_NAME.get(names[i]);
    if (field === undefined) continue;
    named += 1;
    const value = values[i];
    if (value === null || value === undefined) {
      if (field.count) fields[field.name] = 0;
    } else if (fits(field, value)) {
      fields[field.name] = value;
    }
  }
  return { fields, named };
}

export function metricsKey(atMs) {
  return `M#${new Date(atMs).toISOString()}`;
}

/** The lower and upper bound of the heartbeats between two times, for a query on the sort key. */
export function metricsRange(fromMs, toMs) {
  return { low: `M#${new Date(fromMs).toISOString()}`, high: `M#${new Date(toMs).toISOString()}~` };
}

/** The item of one heartbeat, at the time it was taken. */
export function metricsItem(thing, atMs, { version = null } = {}, fields) {
  const item = { pk: thing, sk: metricsKey(atMs), ttl: Math.floor(atMs / 1000) + METRIC_DAYS * 86_400 };
  if (typeof version === 'string' && VERSION.test(version)) item.version = version;
  for (const field of METRIC_FIELDS) if (fits(field, fields[field.name])) item[field.name] = fields[field.name];
  return item;
}

/**
 * A heartbeat as the API returns it, or null for an item that is not one: { at, version?, <name>... }.
 * Items are checked again on the way out: the table is not trusted either.
 */
export function metricsFromItem(item) {
  const match = typeof item?.sk === 'string' ? KEY.exec(item.sk) : null;
  if (match === null) return null;
  const point = { at: match[1] };
  if (typeof item.version === 'string' && VERSION.test(item.version)) point.version = item.version;
  for (const field of METRIC_FIELDS) if (fits(field, item[field.name])) point[field.name] = item[field.name];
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
    chunkRetries: 0,
  };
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
    cpuMaxX100: cpuMax,
    timerStackLeast: stackLeast,
    supplyLeastMv: supplyLeast,
    supplyMostMv: supplyMost,
  };
}
