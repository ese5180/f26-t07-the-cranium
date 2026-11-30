/**
 * Raspberry Pi OS updates on the Firmware page (lib/pi-os.mjs; docs/pi-tryboot.md, docs/pi-os-update.md).
 * A release manager deploys them: SEC 04's "updates start only when a release manager deploys them".
 *
 *   GET  /api/pi-os
 *        The Pi OS updates, newest first, and the latest Pi OS deployments with each board's progress.
 *
 *   POST /api/pi-os        { "manifest": "<manifest.json>", "signature": "<128 hex>", "size": n,
 *                            "sha256": "<64 hex>", "notes": "..." }
 *        A release manager describes an update file (cranium_ota.py make's tar) by its first two members and
 *        the size and SHA-256 the page computed. Its manifest is checked as the Pi's apply checks it, and its
 *        signature with the Pi OS key when the stack has one, before anything is stored; then the record is
 *        "uploading" and the answer holds a URL to PUT the file to, for its exact size and "only if new".
 *        On record as firmware.pi_upload, with kind pi_os.
 *
 *   POST /api/pi-os/{version}/verify
 *        What arrived in S3 is read back whole (at most 256 MiB): its size, its SHA-256 (what the job names,
 *        and all the board checks) and its first two members, byte for byte the manifest and signature that
 *        were checked. Good, it is "active"; else "refused", and the bucket stops serving it.
 *        On record as firmware.pi_verify, with kind pi_os.
 *
 *   POST /api/pi-os/{version}/deploy       { "things": [...], "note": "..." }
 *        A pi_os job to boards whose Pi has told them what it runs (a Pi build of 1.20.0 or later, with a
 *        card): refused for a board whose Pi runs another version than the delta starts from, or one not
 *        older than the update (the Pi would refuse it), and for a board with an unfinished job.
 *        On record as deployment.pi_create, with kind pi_os.
 *
 *   POST /api/pi-os-deployments/{id}/cancel   { "force": false }
 *        On record as deployment.pi_cancel, with kind pi_os.
 */

import { createHash } from 'node:crypto';

import { badRequest, conflict, describeError, field, notFound, unprocessable } from '../http.mjs';
import { change } from '../lib/audit.mjs';
import {
  EXECUTION_STATUSES,
  MAX_IN_FLIGHT,
  countExecutions,
  isActiveExecution,
  isoTime,
  mapLimit,
  parseJobDescription,
} from '../lib/jobs.mjs';
import {
  PI_FIRST_FIRMWARE,
  PI_URL_EXPIRES_SEC,
  UPLOAD_EXPIRES_SEC,
  takesPiDelta,
  timeoutMinutes,
} from '../lib/pi-images.mjs';
import {
  MAX_MANIFEST,
  MAX_UPDATE_SIZE,
  PI_OS_PK,
  PI_OS_VERSION,
  UpdateFileError,
  buildPiOsJobDescription,
  buildPiOsJobDocument,
  buildPiOsJobId,
  decodeUpdateManifest,
  isNewer,
  parsePiOsJobId,
  piOsVariantFor,
  piOsExecutionDetails,
  piOsUpdateFromItem,
  piOsVersionOfDescription,
  presentPiOsUpdate,
  tarMembers,
  updateSignatureHolds,
} from '../lib/pi-os.mjs';
import { MAX_NOTE, MAX_NOTES, requireBoolean, requireText, requireThings } from '../lib/validate.mjs';

const LIST_LIMIT = 10;
const CACHE_MS = 2000;
const MAX_BOARDS_NAMED = 200;
const MAX_CACHED = 1000;
// What verify reads at a time from S3, hashing the file on its way through.
const CHUNK = 8 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const SIGNATURE_HEX = /^[0-9a-f]{128}$/;
const MAX_SOURCE_SIZE = 5_000_000_000;

function requireVersion(value) {
  if (typeof value !== 'string' || !PI_OS_VERSION.test(value)) {
    throw badRequest('invalid_version', 'A Pi OS version is whole numbers between dots, such as 1.3.0.');
  }
  return value;
}

function unknownUpdate(version) {
  return notFound('unknown_pi_os_update', `There is no Raspberry Pi OS update ${version}.`);
}

function unknownDeployment() {
  return notFound('unknown_deployment', 'There is no Pi OS deployment with that id.');
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** A release 'building' for longer than this lost its builder task; building it again is allowed. */
const PI_OS_BUILD_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export function createPiOsHandlers({ aws, config, now, randomHex, log }, { devices, deployments }) {
  const closed = new Map(); // "id/thing" -> an execution that has ended, described once
  let listed = null; // { body, at }

  async function find(version) {
    return piOsUpdateFromItem(await aws.getFleetItem({ pk: PI_OS_PK, sk: version }));
  }

  async function requireActive(version) {
    const update = await find(version);
    if (update === null) throw unknownUpdate(version);
    if (update.status === 'uploading') {
      throw conflict('pi_not_uploaded', `Pi OS update ${version} has not been uploaded and checked yet.`);
    }
    if (update.status !== 'active') {
      throw conflict('pi_os_refused', `Pi OS update ${version} was refused: ${update.refusedReason}`);
    }
    if (Array.isArray(update.variants)) {
      const good =
        update.variants.length > 0 &&
        update.variants.every((variant) => {
          let manifest;
          try {
            manifest = decodeUpdateManifest(variant.manifest);
          } catch {
            return false;
          }
          return (
            manifest.version === update.version &&
            (manifest.from?.version ?? null) === variant.from &&
            config.piOsKey !== null &&
            updateSignatureHolds(variant.manifest, Buffer.from(variant.signature, 'hex'), config.piOsKey)
          );
        });
      if (!good)
        throw conflict(
          'pi_os_build_invalid',
          `The packages built for ${version} failed their manifest or signature check.`
        );
    }
    return update;
  }

  async function uploadFor(update) {
    const signed = await aws.presignPiUpload({ key: update.object, size: update.size, expiresIn: UPLOAD_EXPIRES_SEC });
    return { method: 'PUT', url: signed.url, headers: signed.headers, size: update.size, expiresAt: signed.expiresAt };
  }

  async function uploadSource(key, size) {
    const signed = await aws.presignPiUpload({ key, size, expiresIn: UPLOAD_EXPIRES_SEC });
    return { method: 'PUT', url: signed.url, headers: signed.headers, size, expiresAt: signed.expiresAt };
  }

  /** The SHA-256 of what S3 holds under key, size bytes, read a piece at a time; null if a piece is missing. */
  async function digestOf(key, size) {
    const hash = createHash('sha256');
    for (let first = 0; first < size; first += CHUNK) {
      const last = Math.min(size, first + CHUNK) - 1;
      const piece = await aws.getFirmwareRange(key, first, last);
      if (piece === null || piece.length !== last - first + 1) return null;
      hash.update(piece);
    }
    return hash.digest('hex');
  }

  async function executionOf(id, item) {
    const key = `${id}/${item.thing}`;
    const kept = closed.get(key);
    if (kept !== undefined && kept.lastUpdatedAt === item.lastUpdatedAt && kept.status === item.status) return kept.row;
    let described = null;
    try {
      described = await aws.describeJobExecution(id, item.thing);
    } catch (error) {
      log({
        level: 'warn',
        event: 'execution_unreadable',
        deployment: id,
        thing: item.thing,
        error: describeError(error).message,
      });
    }
    const row = {
      thing: item.thing,
      status: item.status,
      ...piOsExecutionDetails(described?.statusDetails ?? null),
      lastUpdatedAt: isoTime(item.lastUpdatedAt),
      secondsLeft: Number.isInteger(described?.secondsLeft) ? described.secondsLeft : null,
    };
    if (described !== null && !isActiveExecution(item.status)) {
      if (closed.size >= MAX_CACHED) closed.clear();
      closed.set(key, { status: item.status, lastUpdatedAt: item.lastUpdatedAt, row });
    }
    return row;
  }

  async function deploymentOf(id) {
    const parsed = parsePiOsJobId(id);
    const job = parsed === null ? null : await aws.describeJob(id);
    if (job === null) return null;
    const version = piOsVersionOfDescription(job.description);
    if (version === null) return null;
    const listedExecutions = (await aws.listJobExecutionsForJob(id)).filter((item) =>
      EXECUTION_STATUSES.includes(item.status)
    );
    const executions = await mapLimit(listedExecutions, MAX_IN_FLIGHT, (item) => executionOf(id, item));
    const { createdBy, note } = parseJobDescription(job.description);
    return {
      id,
      version,
      status: job.status,
      createdAt: isoTime(job.createdAt) ?? isoTime(parsed.createdAt),
      completedAt: isoTime(job.completedAt),
      createdBy,
      note,
      things: [...(job.things ?? [])].sort(),
      counts: countExecutions(listedExecutions),
      executions: executions.sort((a, b) => (a.thing < b.thing ? -1 : 1)),
    };
  }

  return {
    async list() {
      if (listed !== null && now() - listed.at < CACHE_MS) return { body: listed.body };
      const updates = (await aws.listFleetItems(PI_OS_PK))
        .map(piOsUpdateFromItem)
        .filter((update) => update !== null)
        .sort((a, b) => (b.uploadedAt < a.uploadedAt ? -1 : b.uploadedAt > a.uploadedAt ? 1 : 0))
        .map(presentPiOsUpdate);
      const jobs = (await aws.listJobs())
        .filter((job) => parsePiOsJobId(job.jobId) !== null)
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        .slice(0, LIST_LIMIT);
      const found = await mapLimit(jobs, MAX_IN_FLIGHT, (job) => deploymentOf(job.jobId));
      const body = {
        updates,
        deployments: found.filter((deployment) => deployment !== null),
        firstFirmware: PI_FIRST_FIRMWARE.replace(/\+0$/, ''),
        maxUpdateSize: MAX_UPDATE_SIZE,
        maxSourceSize: MAX_SOURCE_SIZE,
        signatureKey: config.piOsKey !== null,
        builderReady: config.piOsKey !== null && config.piOsBuilderEnabled,
      };
      listed = { body, at: now() };
      return { body };
    },

    async upload({ actor, json, entry }) {
      const body = json();
      entry.detail.kind = 'pi_os';
      const manifestText = field(body, 'manifest');
      if (typeof manifestText !== 'string' || manifestText.length === 0 || manifestText.length > MAX_MANIFEST) {
        throw badRequest('invalid_manifest', 'The manifest is manifest.json from the update file, as text.');
      }
      const signatureHex = field(body, 'signature');
      if (typeof signatureHex !== 'string' || !SIGNATURE_HEX.test(signatureHex)) {
        throw badRequest('invalid_signature', 'The signature is manifest.sig from the update file: 64 bytes, in hex.');
      }
      const size = field(body, 'size');
      if (!Number.isSafeInteger(size) || size < 1)
        throw badRequest('invalid_size', "The size is the file's, in bytes.");
      const sha256 = field(body, 'sha256');
      if (typeof sha256 !== 'string' || !HEX64.test(sha256)) {
        throw badRequest('invalid_sha256', "The SHA-256 is the whole file's, in lowercase hex.");
      }
      const notes = requireText(field(body, 'notes'), 'notes', { max: MAX_NOTES });
      let manifest;
      try {
        manifest = decodeUpdateManifest(manifestText);
      } catch (error) {
        if (error instanceof UpdateFileError) throw unprocessable('bad_update', error.message);
        throw error;
      }
      entry.target = manifest.version;
      entry.detail.sha256 = sha256;
      entry.detail.size = String(size);
      if (size > MAX_UPDATE_SIZE) {
        throw unprocessable(
          'pi_os_too_large',
          `The file is ${size} bytes; the console takes updates of at most ${MAX_UPDATE_SIZE} bytes. Send a delta.`
        );
      }
      const signatureChecked = config.piOsKey !== null;
      if (signatureChecked && !updateSignatureHolds(manifestText, Buffer.from(signatureHex, 'hex'), config.piOsKey)) {
        throw unprocessable(
          'bad_signature',
          "The manifest's signature does not hold with the Pi OS signing key: every Pi would refuse it. " +
            'Make it again with cranium_ota.py make and the Pi OS key.'
        );
      }
      entry.detail.signature = signatureChecked ? 'checked' : 'not_checked';

      const update = {
        version: manifest.version,
        from: manifest.from === null ? null : manifest.from.version,
        status: 'uploading',
        size,
        sha256,
        manifest: manifestText,
        signature: signatureHex,
        signatureChecked,
        notes,
        uploadedBy: { sub: actor.sub, email: actor.email },
        uploadedAt: new Date(now()).toISOString(),
        verifiedAt: null,
        refusedReason: '',
        rev: 0,
      };
      const existing = await find(manifest.version);
      if (existing !== null) {
        // The same file again, while it has not arrived: a new URL, so that a broken upload can start over.
        if (existing.status === 'uploading' && existing.sha256 === sha256 && existing.manifest === manifestText) {
          return { status: 201, body: { update: presentPiOsUpdate(existing), upload: await uploadFor(existing) } };
        }
        throw conflict(
          'version_exists',
          `There is a Pi OS update ${manifest.version} already. A version is used once.`
        );
      }
      const put = await aws.putFleetItem({ pk: PI_OS_PK, sk: manifest.version, item: update });
      if (!put.ok) throw conflict('version_exists', `There is a Pi OS update ${manifest.version} already.`);
      listed = null;
      change(entry, 'pi_os_update', null, manifest.version);
      const stored = piOsUpdateFromItem(update);
      return { status: 201, body: { update: presentPiOsUpdate(stored), upload: await uploadFor(stored) } };
    },

    async uploadSources({ actor, json, entry }) {
      const body = json();
      entry.detail.kind = 'pi_os';
      const version = requireVersion(field(body, 'version'));
      const notes = requireText(field(body, 'notes'), 'notes', { max: MAX_NOTES });
      const boot = field(body, 'boot');
      const root = field(body, 'root');
      for (const [name, image] of [
        ['boot', boot],
        ['root', root],
      ]) {
        if (
          image === null ||
          typeof image !== 'object' ||
          Array.isArray(image) ||
          !Number.isSafeInteger(image.size) ||
          image.size < 1 ||
          image.size > MAX_SOURCE_SIZE
        )
          throw badRequest('invalid_source_image', `The ${name} image needs its size in bytes.`);
      }
      entry.target = version;
      entry.detail.version = version;
      const existing = await find(version);
      if (existing !== null) {
        if (
          existing.status === 'uploading' &&
          existing.sourceBootSize === boot.size &&
          existing.sourceRootSize === root.size
        ) {
          return {
            status: 201,
            body: {
              update: presentPiOsUpdate(existing),
              uploads: {
                boot: await uploadSource(existing.sourceBoot, boot.size),
                root: await uploadSource(existing.sourceRoot, root.size),
              },
            },
          };
        }
        if (existing.status === 'failed' || existing.status === 'uploading') {
          // A failed build may have found a wrong image, and an upload described with other sizes can never
          // be completed under its write-once keys. S3 objects are write-once, so a retry must
          // use fresh keys even when the corrected image has the same size.
          const attempt = String(randomHex(8)).slice(0, 16);
          const sourceBoot = `firmware/pi-os-source-${version}-${attempt}-boot.img`;
          const sourceRoot = `firmware/pi-os-source-${version}-${attempt}-root.img`;
          const uploads = {
            boot: await uploadSource(sourceBoot, boot.size),
            root: await uploadSource(sourceRoot, root.size),
          };
          const retried = await aws.updateFleetItem({
            pk: PI_OS_PK,
            sk: version,
            rev: existing.rev,
            set: {
              status: 'uploading',
              sourceBoot,
              sourceRoot,
              sourceBootSize: boot.size,
              sourceRootSize: root.size,
              sourceBootSha256: '',
              sourceRootSha256: '',
              variants: [],
              buildProgress: null,
              failure: '',
              notes,
              uploadedBy: { sub: actor.sub, email: actor.email },
              uploadedAt: new Date(now()).toISOString(),
            },
          });
          if (!retried.ok)
            throw conflict('upload_conflict', 'The Pi OS release changed meanwhile. Load the page again.');
          listed = null;
          change(entry, 'source_retry', null, version);
          return { status: 201, body: { update: presentPiOsUpdate(piOsUpdateFromItem(retried.item)), uploads } };
        }
        throw conflict('version_exists', `There is a Pi OS update ${version} already.`);
      }
      const attempt = String(randomHex(8)).slice(0, 16);
      const sourceBoot = `firmware/pi-os-source-${version}-${attempt}-boot.img`;
      const sourceRoot = `firmware/pi-os-source-${version}-${attempt}-root.img`;
      const uploads = {
        boot: await uploadSource(sourceBoot, boot.size),
        root: await uploadSource(sourceRoot, root.size),
      };
      const item = {
        version,
        status: 'uploading',
        variants: [],
        sourceBoot,
        sourceRoot,
        sourceBootSize: boot.size,
        sourceRootSize: root.size,
        sourceBootSha256: '',
        sourceRootSha256: '',
        notes,
        uploadedBy: { sub: actor.sub, email: actor.email },
        uploadedAt: new Date(now()).toISOString(),
        verifiedAt: null,
        refusedReason: '',
        failure: '',
        rev: 0,
      };
      const put = await aws.putFleetItem({ pk: PI_OS_PK, sk: version, item });
      if (!put.ok) throw conflict('version_exists', `There is a Pi OS update ${version} already.`);
      listed = null;
      change(entry, 'pi_os_release', null, version);
      return {
        status: 201,
        body: {
          update: presentPiOsUpdate(piOsUpdateFromItem(item)),
          uploads,
        },
      };
    },

    async build({ params, entry }) {
      const version = requireVersion(params.version);
      entry.target = version;
      entry.detail.kind = 'pi_os';
      const update = await find(version);
      if (update === null) throw unknownUpdate(version);
      if (update.status === 'active') return { body: { update: presentPiOsUpdate(update) } };
      if (update.status === 'building') {
        // A builder task that died leaves its release 'building'; after the timeout the build may start again.
        const raw = await aws.getFleetItem({ pk: PI_OS_PK, sk: version });
        const startedAt = Date.parse(raw?.buildStartedAt ?? '');
        if (!Number.isFinite(startedAt) || now() - startedAt < PI_OS_BUILD_TIMEOUT_MS) {
          throw conflict('pi_os_building', `Pi OS update ${version} is being built.`);
        }
      }
      if (!['uploading', 'failed', 'building'].includes(update.status)) {
        throw conflict('pi_os_build_failed', `Pi OS update ${version} is ${update.status}.`);
      }
      if (config.piOsKey === null) {
        throw conflict('pi_os_key_missing', 'The Pi OS signing public key is not configured on this stack.');
      }
      for (const [name, key, size] of [
        ['boot', update.sourceBoot, update.sourceBootSize],
        ['root', update.sourceRoot, update.sourceRootSize],
      ]) {
        const arrived = await aws.headFirmwareObject(key);
        if (arrived === null || arrived.size !== size) {
          throw conflict('pi_source_not_uploaded', `The ${name} image has not arrived at its described size.`);
        }
      }
      const changed = await aws.updateFleetItem({
        pk: PI_OS_PK,
        sk: version,
        rev: update.rev,
        set: { status: 'building', buildStartedAt: new Date(now()).toISOString(), failure: '' },
      });
      if (!changed.ok) throw conflict('upload_conflict', 'The Pi OS release changed meanwhile. Load the page again.');
      let started;
      try {
        started = await aws.startPiOsBuild({ version });
      } catch (error) {
        await aws.updateFleetItem({ pk: PI_OS_PK, sk: version, rev: changed.item.rev, set: { status: 'uploading' } });
        throw error;
      }
      if (!started.ok) {
        await aws.updateFleetItem({ pk: PI_OS_PK, sk: version, rev: changed.item.rev, set: { status: 'uploading' } });
        throw conflict('pi_os_builder_unavailable', 'The Pi OS builder did not accept this release. Try again.');
      }
      listed = null;
      change(entry, 'status', update.status, 'building');
      return { status: 202, body: { update: presentPiOsUpdate(piOsUpdateFromItem(changed.item)) } };
    },

    async verify({ params, entry }) {
      const version = requireVersion(params.version);
      entry.target = version;
      entry.detail.kind = 'pi_os';
      const update = await find(version);
      if (update === null) throw unknownUpdate(version);
      if (update.status === 'active') return { body: { update: presentPiOsUpdate(update) } };
      if (update.status === 'refused') {
        throw conflict('pi_os_refused', `Pi OS update ${version} was refused: ${update.refusedReason}`);
      }
      if (Array.isArray(update.variants)) {
        throw conflict(
          'pi_os_built_release',
          `Pi OS update ${version} is built by the console; it has no single file to check.`
        );
      }
      const arrived = await aws.headFirmwareObject(update.object);
      if (arrived === null) {
        throw conflict('pi_not_uploaded', `The file of ${version} has not arrived. Send it, then check again.`);
      }
      let wrong = null;
      if (arrived.size !== update.size) {
        wrong = `${arrived.size} bytes arrived, and the page said ${update.size}.`;
      } else {
        const head = await aws.getFirmwareRange(update.object, 0, Math.min(update.size, 4 * MAX_MANIFEST) - 1);
        let members = [];
        try {
          members = head === null ? [] : tarMembers(head);
        } catch {
          members = [];
        }
        const [first, second] = members;
        if (
          first?.name !== 'manifest.json' ||
          second?.name !== 'manifest.sig' ||
          first.data.toString('utf8') !== update.manifest ||
          second.data.toString('hex') !== update.signature
        ) {
          wrong = 'The manifest and signature that arrived are not the ones that were checked.';
        } else if ((await digestOf(update.object, update.size)) !== update.sha256) {
          wrong = 'The SHA-256 of what arrived is not the one the page computed.';
        }
      }
      const at = new Date(now()).toISOString();
      const set = wrong === null ? { status: 'active', verifiedAt: at } : { status: 'refused', refusedReason: wrong };
      const updated = await aws.updateFleetItem({ pk: PI_OS_PK, sk: version, rev: update.rev, set });
      if (!updated.ok) throw conflict('upload_conflict', 'The Pi OS update changed meanwhile. Load the page again.');
      listed = null;
      change(entry, 'status', 'uploading', set.status);
      if (wrong !== null) {
        try {
          await aws.tagFirmwareRevoked(update.object);
        } catch (error) {
          log({ level: 'error', event: 'pi_os_refused_untagged', version, error: describeError(error) });
        }
        throw unprocessable('pi_os_mismatch', `${wrong} The file is refused; upload it under a new version.`);
      }
      return { body: { update: presentPiOsUpdate(piOsUpdateFromItem(updated.item)) } };
    },

    async deploy({ actor, params, json, entry }) {
      const version = requireVersion(params.version);
      entry.target = version;
      entry.detail.kind = 'pi_os';
      const body = json();
      const things = requireThings(field(body, 'things'));
      entry.detail.things = String(things.length);
      const named = things.join(' ');
      if (named.length <= MAX_BOARDS_NAMED) entry.detail.boards = named;
      const note = requireText(field(body, 'note'), 'note', { max: MAX_NOTE });
      const update = await requireActive(version);

      const members = new Set(await devices.groupThings());
      const strangers = things.filter((thing) => !members.has(thing));
      if (strangers.length > 0)
        throw unprocessable('unknown_device', `Not registered boards: ${strangers.join(', ')}.`);
      const reported = await devices.loadDevices(things);
      // A Pi build of 1.20.0 or later with a card, whose Pi has told it what it runs (the board's heartbeat
      // carries pi.os then): any other board answers "unsupported", or the console cannot tell what to send.
      const unable = reported.filter((device) => !takesPiDelta(device) || !device.pi.os).map((device) => device.thing);
      if (unable.length > 0) {
        throw conflict(
          'pi_unsupported',
          `These boards do not report what their Pi runs, which a Pi build reports from ` +
            `${PI_FIRST_FIRMWARE.replace(/\+0$/, '')} once its Pi has said it: ${unable.join(', ')}.`,
          { boards: unable }
        );
      }
      // What the Pi would refuse: refused here, so that the board does not download it for nothing.
      const notNewer = reported.filter((d) => d.pi.os.version !== null && !isNewer(update.version, d.pi.os.version));
      if (notNewer.length > 0) {
        throw conflict(
          'pi_os_not_newer',
          `${update.version} is not newer than what these Pis run: ` +
            notNewer.map((d) => `${d.thing} (${d.pi.os.version})`).join(', ') +
            '.',
          { boards: notNewer.map((d) => d.thing) }
        );
      }
      const groups = new Map();
      const noPackage = [];
      for (const device of reported) {
        const variant = piOsVariantFor(update, device.pi.os.version);
        if (variant === null) noPackage.push(device);
        else {
          const key = variant.from ?? '';
          if (!groups.has(key)) groups.set(key, { variant, things: [] });
          groups.get(key).things.push(device.thing);
        }
      }
      if (noPackage.length > 0) {
        throw conflict(
          'pi_os_wrong_start',
          `No package for ${noPackage.map((d) => `${d.thing} (${d.pi.os.version ?? 'unknown'})`).join(', ')}.`,
          { boards: noPackage.map((d) => d.thing) }
        );
      }
      const busy = await deployments.unfinishedOn(things);
      if (busy.length > 0) {
        const boards = [...new Set(busy.map((item) => item.thing))];
        throw conflict(
          'device_busy',
          `${boards.length === 1 ? `${boards[0]} has` : `${boards.length} boards have`} an unfinished update. ` +
            'Wait for it or cancel it first.',
          busy
        );
      }

      // The download, at a slow link, and hours for the Pi: it reads the file at its own pace and restarts
      // twice (into the trial, and back if it fails).
      const description = buildPiOsJobDescription({
        email: actor.email,
        sub: actor.sub,
        note,
        version: update.version,
      });
      const createdIds = [];
      let createFailure = null;
      for (const { variant, things: groupThings } of groups.values()) {
        const minutes = timeoutMinutes(variant.size);
        const document = buildPiOsJobDocument({
          version: update.version,
          from: variant.from,
          size: variant.size,
          sha256: variant.sha256,
          key: variant.object,
          region: config.region,
          bucket: config.firmwareBucket,
        });
        try {
          let id = null;
          for (let attempt = 0; attempt < 3 && id === null; attempt += 1) {
            const candidate = buildPiOsJobId(update.version, now(), String(randomHex(4)).slice(0, 4));
            const created = await aws.createJob({
              jobId: candidate,
              things: groupThings,
              document,
              description,
              urlExpiresInSec: PI_URL_EXPIRES_SEC,
              inProgressTimeoutMinutes: minutes,
            });
            if (created.ok) id = candidate;
            else if (created.reason === 'target_not_found') {
              throw unprocessable('unknown_device', 'One of the chosen boards is no longer registered.');
            } else if (created.reason !== 'exists') {
              throw new Error(`The job could not be created: ${String(created.reason)}`);
            }
          }
          if (id === null) throw new Error('No free job id after three attempts');
          createdIds.push(id);
        } catch (error) {
          createFailure = error;
          break;
        }
      }
      if (createFailure !== null) {
        if (createdIds.length === 0) throw createFailure;
        const stopped = [];
        const unresolved = [];
        for (const id of createdIds) {
          try {
            const cancelled = await aws.cancelJob({
              jobId: id,
              force: true,
              reasonCode: 'CONSOLE_CANCEL',
              comment: actor.sub,
            });
            if (cancelled.ok || cancelled.reason === 'not_found') stopped.push(id);
            else unresolved.push(id);
          } catch (error) {
            unresolved.push(id);
            log({
              level: 'error',
              event: 'pi_os_partial_deploy_cancel_failed',
              deployment: id,
              error: describeError(error),
            });
          }
        }
        listed = null;
        entry.detail.deployments = createdIds.join(' ');
        change(entry, 'deployments', null, `stopped ${stopped.length}; unresolved ${unresolved.length}`);
        if (unresolved.length > 0) {
          throw conflict(
            'pi_os_partial_deploy',
            `The version groups could not all be started. These jobs could not be canceled: ${unresolved.join(', ')}. Check Pi OS deployments before retrying.`,
            { deployments: unresolved }
          );
        }
        throw conflict(
          'pi_os_deploy_stopped',
          'AWS could not start every version group. Jobs already started were canceled; check Pi OS deployments, then retry.'
        );
      }
      listed = null;
      if (createdIds.length === 1) {
        entry.detail.deployment = createdIds[0];
        change(entry, 'deployment', null, createdIds[0]);
      } else {
        entry.detail.deployments = createdIds.join(' ');
        change(entry, 'deployments', null, createdIds.join(' '));
      }
      change(entry, 'boards', null, plural(things.length, 'board'));
      const deploymentsCreated = [];
      for (const id of createdIds) {
        try {
          deploymentsCreated.push(await deploymentOf(id));
        } catch (error) {
          log({ level: 'warn', event: 'deployment_unreadable', deployment: id, error: describeError(error).message });
          deploymentsCreated.push(null);
        }
      }
      const bodies = deploymentsCreated.map(
        (deployment, index) => deployment ?? { id: createdIds[index], version: update.version }
      );
      return { status: 201, body: { ...(bodies.length === 1 ? { deployment: bodies[0] } : {}), deployments: bodies } };
    },

    async cancel({ actor, params, json, entry }) {
      const parsed = parsePiOsJobId(params.id);
      if (parsed === null) throw badRequest('invalid_deployment', 'That is not the id of a Pi OS deployment.');
      entry.target = parsed.id;
      entry.detail.kind = 'pi_os';
      const force = requireBoolean(field(json(), 'force'), 'force', false);
      entry.detail.force = String(force);
      const job = await aws.describeJob(parsed.id);
      if (job === null || piOsVersionOfDescription(job.description) === null) throw unknownDeployment();
      if (job.status === 'COMPLETED' || job.status === 'DELETION_IN_PROGRESS') {
        throw conflict(
          'already_finished',
          'This Pi OS deployment has already finished; there is nothing left to cancel.'
        );
      }
      if (job.status === 'CANCELED' && !force) {
        throw conflict(
          'already_cancelled',
          'This Pi OS deployment is already cancelled. Cancel with force to stop boards at work.'
        );
      }
      const result = await aws.cancelJob({ jobId: parsed.id, force, reasonCode: 'CONSOLE_CANCEL', comment: actor.sub });
      if (!result.ok) {
        if (result.reason === 'not_found') throw unknownDeployment();
        throw conflict('cancel_refused', 'AWS did not accept the cancellation. Try again in a moment.');
      }
      listed = null;
      change(entry, 'status', job.status, force ? 'CANCELED (force)' : 'CANCELED');
      return { body: { deployment: await deploymentOf(parsed.id) } };
    },
  };
}
