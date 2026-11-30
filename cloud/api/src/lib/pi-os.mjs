/**
 * Raspberry Pi OS updates with A/B slots and tryboot, through the board (docs/pi-tryboot.md on feature/tryboot,
 * the board's side in docs/pi-os-update.md on #58, firmware 1.20.0).
 *
 * An update file is the tar `pi/cranium_ota.py make` writes: manifest.json, manifest.sig (Ed25519 over
 * manifest.json, by the Pi OS signing key), boot.delta and root.delta. The board downloads it whole onto its SD
 * card, checks its size and SHA-256 (it does not look inside), and offers it to the Pi; the Pi's
 * `cranium-update fetch` checks the signature, that it is newer and that it starts from the version it runs,
 * applies it into its spare slot and boots it once on trial.
 *
 * The console keeps the update, checks its manifest as the Pi's apply would (and its signature, when the stack
 * has the Pi OS public key), and sends it as an AWS IoT job:
 *
 *   { "op": "pi_os", "v": 1,
 *     "pi": { "version": "1.3.0", "from": "1.2.1" | null, "size": 10240, "sha256": "<64 hex>",
 *             "url": "${aws:iot:s3-presigned-url-v2:https://s3.<region>.amazonaws.com/<bucket>/firmware/pios-...}" } }
 *
 * with an id pi-os-<version, other characters as "-">-<yyyymmddThhmmssZ>-<4 hex> (under the pi-* jobs the
 * API role may create), and a description whose "pios" names the version. The board reports (strings):
 *
 *   IN_PROGRESS  step (download, verify, offered, fetched, applied), progress, done, total, generation, read
 *   SUCCEEDED    pi_version, generation, bytes, read, running
 *   FAILED       reason (refused, rolled_back, download_failed, digest_mismatch, too_large, sd_absent, sd_io),
 *                pi_reason (the Pi's words, cleaned and cut to 32 bytes), step, running
 *
 * And a Pi build's heartbeat carries what the Pi runs under "pi": { ..., "os": { "version", "slot", "last",
 * "file", "result", "done", "size" } }.
 */

import { verify } from 'node:crypto';

import { asciiJson } from './jobs.mjs';

// The state table's partition of the Pi OS updates (aws.mjs FLEET_PKS): one item per version.
export const PI_OS_PK = 'PIOS';

// A version as the Pi's version_key() takes it: whole numbers between dots, and the board's 31 characters.
export const PI_OS_VERSION = /^(?=.{1,31}$)\d+(\.\d+)*$/;
/** The key of a downgrade update: the version it goes back to and the one it starts from (1.5.0-from-1.8.0). */
export const PI_OS_DOWNGRADE_KEY = /^(?=.{1,70}$)(\d+(?:\.\d+)*)-from-(\d+(?:\.\d+)*)$/;

/** Where a Pi OS update is kept: its version, or for a downgrade, "<version>-from-<from>". */
export function piOsKeyOf(version, from, downgrade) {
  return downgrade ? `${version}-from-${from}` : version;
}
// What the console checks before the board serves it: every byte of the file is hashed on its way through.
export const MAX_UPDATE_SIZE = 256 * 1024 * 1024;
// The Pi's on-card file size and job document use a uint32. Builder output bypasses the
// Lambda's whole-object verification and may legitimately be larger than a browser upload.
export const MAX_PI_OS_PACKAGE_SIZE = 0xffffffff;
// How much of the file the page sends to describe it: manifest.json and manifest.sig, the tar's first members.
export const MAX_MANIFEST = 4096;
const FORMAT = 1;
const BLOCK = 4096;
const PARTS = ['boot', 'root'];
const HEX64 = /^[0-9a-f]{64}$/;
const PART_FILE = /^[A-Za-z0-9._-]{1,64}$/;
const OBJECT_KEY =
  /^firmware\/(?:pios-[0-9.]{1,31}-[0-9a-f]{64}|pi-os-built\/pi-os-[0-9.]{1,31}-(?:full|from-[0-9.]{1,31})-[0-9a-f]{64})\.update$/;
const PI_OS_JOB_ID = /^pi-os-([0-9-]{1,31})-(\d{8}T\d{6}Z)-[0-9a-f]{4}$/;
const DOCUMENT_LIMIT = 512;

export class UpdateFileError extends Error {
  constructor(message) {
    super(message);
    this.code = 'bad_update';
  }
}

/** The Pi's version_key(): the numbers, for comparing. */
export function versionKey(text) {
  if (typeof text !== 'string' || !PI_OS_VERSION.test(text)) return null;
  return text.split('.').map(Number);
}

/** Whether a is newer than b, as the Pi's apply compares them (tuples of whole numbers). */
export function isNewer(a, b) {
  const x = versionKey(a);
  const y = versionKey(b);
  if (x === null || y === null) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const p = x[i] ?? -1;
    const q = y[i] ?? -1;
    if (p !== q) return p > q;
  }
  return false;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function image(value, what) {
  if (!isObject(value) || !Number.isSafeInteger(value.size) || value.size <= 0 || !HEX64.test(value.sha256 ?? '')) {
    throw new UpdateFileError(`The manifest's ${what} is not a size and a SHA-256.`);
  }
  return { size: value.size, sha256: value.sha256 };
}

/**
 * The manifest of an update, with the checks the Pi's apply makes on it before it reads the parts (format,
 * version, starting point, parts). Throws UpdateFileError, in words. `text` is manifest.json as it is in the tar.
 */
export function decodeUpdateManifest(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    throw new UpdateFileError('manifest.json is not JSON: this is not a file cranium_ota.py make wrote.');
  }
  if (!isObject(m)) throw new UpdateFileError('manifest.json is not an object.');
  if (m.format !== FORMAT)
    throw new UpdateFileError(`The update format is ${String(m.format)}; the Pi takes ${FORMAT}.`);
  if (m.block !== undefined && m.block !== BLOCK) throw new UpdateFileError(`The block size is not ${BLOCK}.`);
  if (versionKey(m.version) === null) {
    throw new UpdateFileError('The version is not whole numbers between dots (1.3.0), at most 31 characters.');
  }
  let from = null;
  if (m.from !== null && m.from !== undefined) {
    if (!isObject(m.from) || versionKey(m.from.version) === null) {
      throw new UpdateFileError('The version the delta starts from is not whole numbers between dots.');
    }
    if (m.downgrade === true) {
      // Signed as a way back (cranium_ota.py make --downgrade): to an older release, from exactly this one.
      if (!isNewer(m.from.version, m.version)) {
        throw new UpdateFileError(
          `A downgrade goes to an older version: ${m.version} is not older than ${m.from.version}.`
        );
      }
    } else if (!isNewer(m.version, m.from.version)) {
      throw new UpdateFileError(`${m.version} is not newer than ${m.from.version}, the version it starts from.`);
    }
    from = {
      version: m.from.version,
      boot: image(m.from.boot, 'starting boot'),
      root: image(m.from.root, 'starting root'),
    };
  }
  const to = isObject(m.to) ? m.to : null;
  const parts = isObject(m.parts) ? m.parts : null;
  if (to === null || parts === null) throw new UpdateFileError('The manifest has no images or parts.');
  if (m.downgrade !== undefined && m.downgrade !== true) throw new UpdateFileError('"downgrade" is only ever true.');
  // The anti-rollback floor (cranium_ota.py make --floor): a version, at most the release's own.
  if (m.floor !== undefined && (versionKey(m.floor) === null || isNewer(m.floor, m.version))) {
    throw new UpdateFileError('"floor" is a version no newer than the release itself.');
  }
  if (m.downgrade === true && from === null) {
    throw new UpdateFileError('A downgrade is a delta from the release a Pi runs, never a full image.');
  }
  const out = { version: m.version, from, to: {}, parts: {}, downgrade: m.downgrade === true };
  for (const name of PARTS) {
    out.to[name] = image(to[name], `${name} image`);
    const part = parts[name];
    if (!isObject(part) || !PART_FILE.test(part.file ?? '')) {
      throw new UpdateFileError(`The manifest names no file for the ${name} part.`);
    }
    out.parts[name] = { file: part.file };
  }
  return out;
}

/** Whether manifest.sig is an Ed25519 signature of manifest.json by the Pi OS key (a KeyObject). */
export function updateSignatureHolds(manifest, signature, key) {
  try {
    return verify(null, Buffer.from(manifest), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

// --- the tar: what the page reads, and what verify reads back ---------------------------------------

/** The first members of a tar (ustar, as Python's tarfile writes them): [{ name, data }], up to `bytes`. */
export function tarMembers(bytes, limit = 2) {
  const out = [];
  let at = 0;
  while (out.length < limit && at + 512 <= bytes.length) {
    const head = bytes.subarray(at, at + 512);
    if (head.every((byte) => byte === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : head[i];
    const stored = parseInt(head.subarray(148, 156).toString('latin1').replace(/\0.*$/s, '').trim(), 8);
    if (sum !== stored) throw new UpdateFileError('This is not a tar file (a header checksum does not hold).');
    const name = head.subarray(0, 100).toString('latin1').replace(/\0.*$/s, '');
    const size = parseInt(head.subarray(124, 136).toString('latin1').replace(/\0.*$/s, '').trim() || '0', 8);
    const type = head[156];
    if (!Number.isSafeInteger(size) || size < 0) throw new UpdateFileError('The tar header of a member is broken.');
    const start = at + 512;
    if (start + size > bytes.length) break;
    if (type === 0x30 || type === 0) out.push({ name, data: Buffer.from(bytes.subarray(start, start + size)) });
    at = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

// --- where it goes, and the job --------------------------------------------------------------------

export function piOsObjectKey(version, sha256) {
  if (versionKey(version) === null || !HEX64.test(sha256)) throw new TypeError('Not a Pi OS version and SHA-256');
  return `firmware/pios-${version}-${sha256}.update`;
}

export function buildPiOsJobId(version, nowMs, suffix) {
  if (versionKey(version) === null) throw new TypeError('Not a Pi OS version');
  if (typeof suffix !== 'string' || !/^[0-9a-f]{4}$/.test(suffix)) throw new TypeError('The suffix is 4 hex digits');
  const stamp = new Date(nowMs)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const id = `pi-os-${version.replaceAll('.', '-')}-${stamp}-${suffix}`;
  if (parsePiOsJobId(id) === null) throw new TypeError('The version or the time does not make a job id');
  return id;
}

/** { id, createdAt } of a Pi OS deployment's id, or null. */
export function parsePiOsJobId(value) {
  const match = typeof value === 'string' ? PI_OS_JOB_ID.exec(value) : null;
  if (match === null) return null;
  const s = match[2];
  const ms = Date.UTC(
    +s.slice(0, 4),
    +s.slice(4, 6) - 1,
    +s.slice(6, 8),
    +s.slice(9, 11),
    +s.slice(11, 13),
    +s.slice(13, 15)
  );
  return Number.isFinite(ms) ? { id: value, createdAt: ms } : null;
}

/** The job document (docs/pi-os-update.md, "The job"). Throws when a value does not fit it or the board's buffer. */
export function buildPiOsJobDocument({ version, from, size, sha256, key, region, bucket }) {
  if (versionKey(version) === null) throw new TypeError('Not a Pi OS version');
  if (from !== null && versionKey(from) === null) throw new TypeError('Not a starting version');
  if (!Number.isSafeInteger(size) || size < 1 || size > 0xffffffff) throw new TypeError('Not a size');
  if (!HEX64.test(sha256 ?? '')) throw new TypeError('The digest is not SHA-256 hex');
  if (!OBJECT_KEY.test(key ?? '')) throw new TypeError('Not the key of a Pi OS update');
  if (!/^[a-z0-9-]{1,32}$/.test(region ?? '')) throw new TypeError('The region is not usable');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket ?? '')) throw new TypeError('The bucket name is not usable');
  const url = `\${aws:iot:s3-presigned-url-v2:https://s3.${region}.amazonaws.com/${bucket}/${key}}`;
  const document = JSON.stringify({ op: 'pi_os', v: 1, pi: { version, from, size, sha256, url } });
  const bytes = Buffer.byteLength(document);
  if (bytes >= DOCUMENT_LIMIT) {
    throw new RangeError(`The job document is ${bytes} bytes; the board accepts fewer than ${DOCUMENT_LIMIT}`);
  }
  return document;
}

export function buildPiOsJobDescription({ email, sub, note, version }) {
  const text = asciiJson({ by: email, sub, note, pios: version });
  return text.length <= 2028 ? text : asciiJson({ by: '', sub, note, pios: version });
}

export function piOsVersionOfDescription(text) {
  try {
    const value = JSON.parse(text);
    return typeof value?.pios === 'string' && versionKey(value.pios) !== null ? value.pios : null;
  } catch {
    return null;
  }
}

// --- what a board reports ---------------------------------------------------------------------------

const STEPS = Object.freeze(['download', 'verify', 'offered', 'fetched', 'applied', 'result']);
const REASONS = Object.freeze([
  'refused',
  'rolled_back',
  'download_failed',
  'digest_mismatch',
  'too_large',
  'sd_absent',
  'sd_io',
]);

function count(value, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= max ? number : null;
}

/** The Pi's own words, as the board passes them on: printable, at most 64 characters, else null. */
function piWords(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64 && /^[^\p{Cc}]*$/u.test(value)
    ? value
    : null;
}

/** What a board wrote into its execution of a Pi OS job, each key checked on its own (the board is outside). */
export function piOsExecutionDetails(statusDetails) {
  const read = (name) =>
    isObject(statusDetails) && Object.hasOwn(statusDetails, name) ? statusDetails[name] : undefined;
  const step = read('step');
  const reason = read('reason');
  const piVersion = read('pi_version');
  const running = read('running');
  return {
    step: typeof step === 'string' && STEPS.includes(step) ? step : null,
    progress: count(read('progress'), 100),
    done: count(read('done'), 2 ** 32),
    total: count(read('total'), 2 ** 32),
    generation: count(read('generation'), 2 ** 32),
    read: count(read('read'), 2 ** 32),
    bytes: count(read('bytes')),
    piVersion: typeof piVersion === 'string' && versionKey(piVersion) !== null ? piVersion : null,
    reason: typeof reason === 'string' && REASONS.includes(reason) ? reason : null,
    piReason: piWords(read('pi_reason')),
    running: typeof running === 'string' && /^\d+\.\d+\.\d+\+\d+$/.test(running) ? running : null,
  };
}

const OS_LAST = Object.freeze(['none', 'confirmed', 'rolled_back']);
const OS_FILE = Object.freeze(['none', 'downloading', 'ready', 'held']);
const OS_RESULT = Object.freeze(['none', 'applied', 'confirmed', 'rolled_back', 'refused']);

/**
 * What the Pi runs, as a Pi build's heartbeat reports it under pi.os, or null when it does not (yet): the
 * board knows only after the Pi has sent its status since the board started.
 */
export function readPiOs(pi) {
  const os = isObject(pi) && Object.hasOwn(pi, 'os') ? pi.os : null;
  if (!isObject(os)) return null;
  const pick = (name, allowed) => (typeof os[name] === 'string' && allowed.includes(os[name]) ? os[name] : 'none');
  const whole = (name) => (Number.isInteger(os[name]) && os[name] >= 0 && os[name] <= 2 ** 32 ? os[name] : 0);
  return {
    version: typeof os.version === 'string' && versionKey(os.version) !== null ? os.version : null,
    slot: os.slot === 'a' || os.slot === 'b' ? os.slot : null,
    last: pick('last', OS_LAST),
    file: pick('file', OS_FILE),
    result: pick('result', OS_RESULT),
    done: whole('done'),
    size: whole('size'),
  };
}

// --- the record ------------------------------------------------------------------------------------

export const PI_OS_STATUSES = Object.freeze(['uploading', 'building', 'active', 'failed', 'refused']);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function text(value, max) {
  return typeof value === 'string' && value.length <= max ? value : '';
}

/** Where source images sent in parts are kept: outside firmware/, whose write-once rule a part cannot meet. */
export const PI_OS_SOURCE_PREFIX = 'pi-os-sources/';

/** A stored Pi OS update, checked, or null if the item is not one. */
export function piOsUpdateFromItem(item) {
  if (!isObject(item)) return null;
  if (Array.isArray(item.variants)) {
    const variants = item.variants.map((variant) => {
      if (
        !isObject(variant) ||
        (variant.from !== null && versionKey(variant.from) === null) ||
        !OBJECT_KEY.test(variant.object ?? '') ||
        !Number.isSafeInteger(variant.size) ||
        variant.size < 1 ||
        variant.size > MAX_PI_OS_PACKAGE_SIZE ||
        !HEX64.test(variant.sha256 ?? '') ||
        typeof variant.manifest !== 'string' ||
        variant.manifest.length > MAX_MANIFEST ||
        !/^[0-9a-f]{128}$/.test(variant.signature ?? '')
      )
        return null;
      return {
        from: variant.from,
        object: variant.object,
        size: variant.size,
        sha256: variant.sha256,
        manifest: variant.manifest,
        signature: variant.signature,
      };
    });
    const bootSize = item.sourceBootSize;
    const rootSize = item.sourceRootSize;
    const progress =
      isObject(item.buildProgress) &&
      Number.isSafeInteger(item.buildProgress.done) &&
      item.buildProgress.done >= 0 &&
      Number.isSafeInteger(item.buildProgress.total) &&
      item.buildProgress.total >= item.buildProgress.done
        ? { done: item.buildProgress.done, total: item.buildProgress.total, from: text(item.buildProgress.from, 31) }
        : null;
    // Sources are kept under firmware/ (one PUT each, up to 5 GB) or, sent in parts, under pi-os-sources/.
    const sourceKeyHolds = (key, name) =>
      typeof key === 'string' &&
      [`firmware/pi-os-source-${item.version}-`, `${PI_OS_SOURCE_PREFIX}${item.version}-`].some(
        (prefix) => key.startsWith(prefix) && new RegExp(`^[0-9a-f]{16}-${name}\\.img$`).test(key.slice(prefix.length))
      );
    const sourceKeysHold = sourceKeyHolds(item.sourceBoot, 'boot') && sourceKeyHolds(item.sourceRoot, 'root');
    // Deltas built on demand onto an active release (POST /api/pi-os/{version}/deltas): from -> its build.
    const deltaBuilds = {};
    if (isObject(item.deltaBuilds)) {
      for (const [from, build] of Object.entries(item.deltaBuilds)) {
        if (versionKey(from) === null || !isObject(build) || !['building', 'failed'].includes(build.status)) continue;
        deltaBuilds[from] = {
          status: build.status,
          startedAt: ISO_TIME.test(build.startedAt ?? '') ? build.startedAt : null,
          failure: text(build.failure, 240),
        };
      }
    }
    if (
      versionKey(item.version) === null ||
      !PI_OS_STATUSES.includes(item.status) ||
      !sourceKeysHold ||
      !Number.isSafeInteger(bootSize) ||
      bootSize < 1 ||
      !Number.isSafeInteger(rootSize) ||
      rootSize < 1 ||
      (item.sourceBootSha256 !== '' && !HEX64.test(item.sourceBootSha256 ?? '')) ||
      (item.sourceRootSha256 !== '' && !HEX64.test(item.sourceRootSha256 ?? '')) ||
      (item.status === 'active' &&
        (!HEX64.test(item.sourceBootSha256 ?? '') || !HEX64.test(item.sourceRootSha256 ?? ''))) ||
      variants.some((variant) => variant === null) ||
      new Set(variants.map((variant) => variant.from ?? '')).size !== variants.length
    )
      return null;
    return {
      version: item.version,
      key: item.version,
      from: null,
      status: item.status,
      variants,
      sourceBoot: item.sourceBoot,
      sourceRoot: item.sourceRoot,
      sourceBootSize: bootSize,
      sourceRootSize: rootSize,
      signatureChecked: item.signatureChecked === true,
      buildProgress: progress,
      deltaBuilds,
      // The release new Pis start from (cranium-flash-golden): one at a time, POST /api/pi-os/{version}/golden.
      golden: item.golden === true,
      imagesHeld: HEX64.test(item.sourceBootSha256 ?? '') && HEX64.test(item.sourceRootSha256 ?? ''),
      sourceBootSha256: HEX64.test(item.sourceBootSha256 ?? '') ? item.sourceBootSha256 : '',
      sourceRootSha256: HEX64.test(item.sourceRootSha256 ?? '') ? item.sourceRootSha256 : '',
      notes: text(item.notes, 500),
      uploadedBy: { sub: text(item.uploadedBy?.sub, 128), email: text(item.uploadedBy?.email, 320) },
      uploadedAt: text(item.uploadedAt, 40),
      verifiedAt: ISO_TIME.test(item.verifiedAt ?? '') ? item.verifiedAt : null,
      refusedReason: text(item.refusedReason, 300),
      failure: text(item.failure, 300),
      rev: Number.isInteger(item.rev) ? item.rev : 0,
    };
  }
  const ok =
    versionKey(item.version) !== null &&
    (item.from === null || versionKey(item.from) !== null) &&
    HEX64.test(item.sha256 ?? '') &&
    Number.isSafeInteger(item.size) &&
    item.size > 0 &&
    item.size <= MAX_UPDATE_SIZE &&
    typeof item.manifest === 'string' &&
    typeof item.signature === 'string' &&
    /^[0-9a-f]{128}$/.test(item.signature) &&
    typeof item.signatureChecked === 'boolean' &&
    PI_OS_STATUSES.includes(item.status);
  if (!ok) return null;
  return {
    version: item.version,
    from: item.from,
    status: item.status,
    size: item.size,
    sha256: item.sha256,
    manifest: item.manifest,
    signature: item.signature,
    signatureChecked: item.signatureChecked,
    object: piOsObjectKey(item.version, item.sha256),
    downgrade: item.downgrade === true && item.from !== null,
    key: piOsKeyOf(item.version, item.from, item.downgrade === true && item.from !== null),
    notes: text(item.notes, 500),
    uploadedBy: { sub: text(item.uploadedBy?.sub, 128), email: text(item.uploadedBy?.email, 320) },
    uploadedAt: text(item.uploadedAt, 40),
    verifiedAt: ISO_TIME.test(item.verifiedAt ?? '') ? item.verifiedAt : null,
    refusedReason: text(item.refusedReason, 300),
    rev: Number.isInteger(item.rev) ? item.rev : 0,
  };
}

/** A Pi OS update as the API returns it. */
export function presentPiOsUpdate(update) {
  const { manifest: _m, signature: _s, rev: _rev, object: _object, variants, ...shown } = update;
  if (variants)
    return {
      ...shown,
      variants: variants.map(({ manifest: _manifest, signature: _signature, ...v }) => v),
      kind: 'pi_os',
    };
  return { ...shown, kind: 'pi_os' };
}

/** Select the prebuilt package that exactly matches a Pi's reported current version. */
export function piOsVariantFor(update, runningVersion) {
  if (!Array.isArray(update?.variants)) return update?.from === null || update?.from === runningVersion ? update : null;
  return (
    update.variants.find((variant) => variant.from === runningVersion) ??
    update.variants.find((variant) => variant.from === null) ??
    null
  );
}
