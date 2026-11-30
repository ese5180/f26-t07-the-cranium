#!/usr/bin/env node
/**
 * The console's part of a Pi OS update, for firmware/tests/e2e/ota_e2e.py, with the console's own code
 * (cloud/api/src/lib/pi-os.mjs) and no AWS. One JSON object on stdin, one on stdout.
 *
 *   node console_step.mjs release   { version, pubkey: <PEM path or null>, variants: [{ from, file }] }
 *       What the builder stored is checked as the console checks it: each package's manifest
 *       (decodeUpdateManifest), its signature when the stack has the key (updateSignatureHolds), and the
 *       stored item as a whole (piOsUpdateFromItem). -> { ok: true } or { ok: false, refused: "<words>" }
 *
 *   node console_step.mjs deploy    { ...release's input, running: "<the Pi's reported version>" }
 *       What Deploy on the Firmware page sends to a board whose Pi runs `running`: not newer is refused
 *       (pi_os_not_newer), the variant is piOsVariantFor's, and the job document buildPiOsJobDocument's.
 *       -> { ok: true, file, document } or { ok: false, refused: "<words>" }
 *
 *   node console_step.mjs read      { status, details }
 *       What the console makes of the board's report on its job execution (piOsExecutionDetails).
 *       -> { status, ...the details as the console reads them }
 */

import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const lib = await import(pathToFileURL(join(REPO, 'cloud/api/src/lib/pi-os.mjs')).href);

// Stand-ins for the stack's own names: the job document only carries them inside the presigned-URL
// placeholder, which AWS IoT fills in and the board never sees as written.
const REGION = 'us-east-1';
const BUCKET = 'cranium-e2e-firmware';

function input() {
  return JSON.parse(readFileSync(0, 'utf8'));
}

/** Each variant as the builder stores it, checked as the console checks an upload. */
function variants({ version, pubkey, variants: list }) {
  const key = pubkey ? createPublicKey(readFileSync(pubkey)) : null;
  return list.map(({ from, file }) => {
    const bytes = readFileSync(file);
    const members = lib.tarMembers(bytes);
    const manifest = members.find((m) => m.name === 'manifest.json');
    const signature = members.find((m) => m.name === 'manifest.sig');
    if (!manifest || !signature) throw new lib.UpdateFileError('The package has no manifest.json and manifest.sig.');
    const decoded = lib.decodeUpdateManifest(manifest.data.toString('utf8'));
    if (decoded.version !== version) {
      throw new lib.UpdateFileError(`The package is ${decoded.version}, not ${version}.`);
    }
    if ((decoded.from?.version ?? null) !== from) {
      throw new lib.UpdateFileError(`The package starts from ${decoded.from?.version ?? 'nothing'}, not ${from}.`);
    }
    if (key !== null && !lib.updateSignatureHolds(manifest.data, signature.data, key)) {
      throw new lib.UpdateFileError('The signature does not match the Pi OS signing key.');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return {
      file,
      item: {
        from,
        object: lib.piOsObjectKey(version, sha256),
        size: bytes.length,
        sha256,
        manifest: manifest.data.toString('utf8'),
        signature: signature.data.toString('hex'),
      },
    };
  });
}

/** The release as DynamoDB would hold it once the builder is done, read back through the console's reader. */
function stored(request) {
  const checked = variants(request);
  const hex = (text) => createHash('sha256').update(text).digest('hex');
  const update = lib.piOsUpdateFromItem({
    version: request.version,
    status: 'active',
    variants: checked.map((v) => v.item),
    sourceBoot: `firmware/pi-os-source-${request.version}-0123456789abcdef-boot.img`,
    sourceRoot: `firmware/pi-os-source-${request.version}-0123456789abcdef-root.img`,
    sourceBootSize: 1,
    sourceRootSize: 1,
    sourceBootSha256: hex('boot'),
    sourceRootSha256: hex('root'),
    signatureChecked: request.pubkey !== null,
  });
  if (update === null) throw new lib.UpdateFileError('The console cannot read the stored release back.');
  return { update, files: new Map(checked.map((v) => [v.item.from ?? '', v.file])) };
}

function refused(error) {
  if (error instanceof lib.UpdateFileError || error instanceof TypeError || error instanceof RangeError) {
    return { ok: false, refused: error.message };
  }
  throw error;
}

const steps = {
  release(request) {
    try {
      stored(request);
      return { ok: true };
    } catch (error) {
      return refused(error);
    }
  },

  deploy(request) {
    let release;
    try {
      release = stored(request);
    } catch (error) {
      return refused(error);
    }
    const { update, files } = release;
    if (request.running !== null && !lib.isNewer(update.version, request.running)) {
      return { ok: false, refused: `${update.version} is not newer than what this Pi runs (${request.running})` };
    }
    const variant = lib.piOsVariantFor(update, request.running);
    if (variant === null) {
      return { ok: false, refused: `no package of ${update.version} for a Pi on ${request.running}` };
    }
    try {
      const document = lib.buildPiOsJobDocument({
        version: update.version,
        from: variant.from,
        size: variant.size,
        sha256: variant.sha256,
        key: variant.object,
        region: REGION,
        bucket: BUCKET,
      });
      return { ok: true, file: files.get(variant.from ?? ''), document: JSON.parse(document) };
    } catch (error) {
      return refused(error);
    }
  },

  read({ status, details }) {
    return { status, ...lib.piOsExecutionDetails(details) };
  },
};

const step = steps[process.argv[2]];
if (!step) {
  process.stderr.write('usage: node console_step.mjs release|deploy|read < request.json\n');
  process.exit(2);
}
process.stdout.write(`${JSON.stringify(step(input()))}\n`);
