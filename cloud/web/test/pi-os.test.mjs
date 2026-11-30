/**
 * Raspberry Pi OS updates on the console: the Firmware page's part for them, drawn with the rows, the dialog and
 * the deployment page of the board's own firmware; what a board's Pi runs, the words for progress, and the start
 * of an update file read in the browser. The files are the ones the Pi's own cranium_ota.py make wrote
 * (cloud/api/test/fixtures/pi-os.json).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CORE, VIEWS, all, createDocument, one, textOf } from './page.mjs';
import { deployment as firmwareDeployment, release } from './world.mjs';

const core = await import(CORE);
const views = await import(VIEWS);
globalThis.document = createDocument();

const FIXTURE = JSON.parse(readFileSync(new URL('../../api/test/fixtures/pi-os.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-11-29T12:00:00Z');
const at = (msAgo) => new Date(NOW - msAgo).toISOString();
const loaded = (value) => ({ value, error: null, loadedAt: NOW, loading: false });
const A = 'cranium-00000000000000aa';
const B = 'cranium-00000000000000bb';
const C = 'cranium-00000000000000cc';
const D = 'cranium-00000000000000dd';

function draw(node) {
  const box = document.createElement('div');
  views.render(box, node);
  return box;
}

const os = (version, changes = {}) => ({
  version,
  slot: 'a',
  last: 'confirmed',
  file: 'none',
  result: 'none',
  done: 0,
  size: 0,
  ...changes,
});
const card = (pios) => ({
  card: 'ready',
  version: null,
  generation: 1,
  step: 'idle',
  done: 0,
  total: 0,
  ...(pios ? { os: pios } : {}),
});
const board = (thing, fw, pi) => ({ thing, fw: { version: fw, confirmed: true }, ...(pi ? { pi } : {}) });

const update = (changes = {}) => ({
  kind: 'pi_os',
  version: '1.3.0',
  from: '1.2.1',
  status: 'active',
  size: 10240,
  sha256: 'e'.repeat(64),
  signatureChecked: true,
  notes: 'tryboot demo',
  uploadedBy: { sub: 's', email: 'manager@example.invalid' },
  uploadedAt: at(60_000),
  verifiedAt: at(50_000),
  refusedReason: '',
  ...changes,
});

/** The Firmware page, or with `view` and `route` another one, for a console that holds these Pi OS updates. */
function page({
  canWrite = true,
  updates = [update()],
  deployments = [],
  devices = [],
  app = null,
  firmwareReleases = [],
  firmwareDeployments = [],
  view = views.firmwareView,
  route = { view: 'firmware' },
} = {}) {
  const calls = [];
  const box = draw(
    view({
      state: {
        now: NOW,
        interval: 0,
        me: { canWrite },
        app,
        route,
        upload: { stage: 'idle', over: false },
        firmware: loaded({
          releases: firmwareReleases,
          fingerprint: 'd'.repeat(64),
          slotSize: 933888,
          goldenKey: false,
        }),
        deployments: loaded(firmwareDeployments),
        devices: loaded({ devices }),
        deviceDetails: new Map(),
        pi: loaded({ images: [], deployments: [], firstFirmware: '1.20.0', maxPackageSize: 5 * 1024 ** 3 }),
        piUpload: { stage: 'idle', file: null, header: null, notes: '', sent: 0, error: null, image: null },
        piOs: loaded({ updates, deployments, maxUpdateSize: 256 * 1024 ** 2, signatureKey: true }),
        piOsUpload: {
          stage: 'idle',
          file: null,
          head: null,
          sha256: null,
          notes: '',
          sent: 0,
          error: null,
          update: null,
        },
      },
      actions: new Proxy(
        {},
        {
          get:
            (target, name) =>
            (...args) =>
              calls.push([name, ...args]),
        }
      ),
    })
  );
  return { box, calls };
}

/** A Pi OS deployment's own page. */
const deploymentPage = (deployment, options = {}) =>
  page({
    deployments: [deployment],
    view: views.piOsDeploymentView,
    route: { view: 'pi-os-deployment', id: deployment.id },
    ...options,
  });

const counts = (changes = {}) => ({
  queued: 0,
  inProgress: 0,
  succeeded: 0,
  failed: 0,
  rejected: 0,
  canceled: 0,
  timedOut: 0,
  removed: 0,
  ...changes,
});

/**
 * An element's own shape and that of what it holds: its tag and classes, then its child elements the same way.
 * `without` are the classes that only say which kind of thing a row is, and nothing of how it looks.
 */
function shape(el, without = []) {
  const classes = el.className.split(/\s+/).filter((name) => name !== '' && !without.includes(name));
  return [[el.localName, ...classes].join('.'), ...el.children.map((child) => shape(child, without))];
}

// --- the file, read in the browser -----------------------------------------------------------------

test('the start of a file cranium_ota.py make wrote reads as its manifest and signature say', () => {
  const bytes = new Uint8Array(Buffer.from(FIXTURE.delta.file, 'base64'));
  const head = core.readPiOsHead(bytes);
  assert.equal(head.version, '1.3.0');
  assert.equal(head.from, '1.2.1');
  assert.equal(head.signature.length, 128);
  assert.match(head.manifest, /"version": "1.3.0"/);
  assert.equal(core.readPiOsHead(new Uint8Array(Buffer.from(FIXTURE.full.file, 'base64'))).from, null);
  assert.throws(() => core.readPiOsHead(new Uint8Array(4096).fill(7)), /not an update file/);
  assert.throws(() => core.readPiOsHead(new Uint8Array(10)), /too short/);
});

test('an uploaded .update file, which has no variants, is read with the list, not as an unreadable reply', async () => {
  // What GET /api/pi-os answers for an update uploaded as one file (POST /api/pi-os), from the API's own code.
  const api = await import(new URL('../../api/src/lib/pi-os.mjs', import.meta.url).href);
  const sha256 = 'ca54b4195a158b2480b2857fea52cfae0f372765120bc9696478a56715e85836';
  const item = {
    version: '1.3.0',
    from: '1.2.1',
    status: 'active',
    size: 10240,
    sha256,
    manifest: '{}',
    signature: 'ab'.repeat(64),
    signatureChecked: false,
    notes: '',
    uploadedBy: { sub: 'sub', email: 'person@example.com' },
    uploadedAt: at(60_000),
    verifiedAt: at(30_000),
    refusedReason: '',
    rev: 1,
  };
  const presented = api.presentPiOsUpdate(api.piOsUpdateFromItem(item));
  assert.equal(Object.hasOwn(presented, 'variants'), false, 'the API leaves variants out for an uploaded file');
  const read = core.readPiOsUpdates({ updates: [presented], deployments: [], maxUpdateSize: 1, signatureKey: false });
  assert.equal(read.updates.length, 1);
  assert.deepEqual(
    [read.updates[0].version, read.updates[0].from, read.updates[0].status, read.updates[0].variants],
    ['1.3.0', '1.2.1', 'active', []]
  );
  assert.equal(read.updates[0].sha256, sha256);
  // A variants field that is there but not a list is still a broken reply.
  assert.throws(
    () => core.readPiOsUpdates({ updates: [{ ...presented, variants: 'x' }], deployments: [] }),
    /could not read/
  );
});

test('its SHA-256 is the whole file’s, as the board checks it', async () => {
  const bytes = Buffer.from(FIXTURE.delta.file, 'base64');
  assert.equal(await core.fileSha256(new Blob([bytes])), FIXTURE.delta.sha256);
});

// --- what a board's Pi runs, and who takes an update -----------------------------------------------

test('what a board reports of its Pi comes through, and which boards take an update, and why not', () => {
  assert.deepEqual(core.readPiCard(card(os('1.2.1'))).os, os('1.2.1'));
  assert.equal(core.readPiCard(card(null)).os, undefined);
  assert.equal(core.readPiOs({ version: 'x', slot: 'q' }).version, null);
  const delta = update();
  assert.equal(core.piOsRefusal(board(A, '1.20.0+0', card(os('1.2.1'))), delta), null);
  assert.match(core.piOsRefusal(board(B, '1.20.0+0', card(os('1.1.0'))), delta), /starts from 1.2.1/);
  assert.match(core.piOsRefusal(board(B, '1.20.0+0', card(os('1.3.0'))), delta), /runs 1.3.0 already/);
  assert.match(core.piOsRefusal(board(C, '1.20.0+0', card(null)), delta), /not said what it runs/);
  assert.match(core.piOsRefusal(board(D, '1.19.3+0', card(os('1.2.1'))), delta), /1.20.0 or later/);
  // A full image goes to any older version.
  assert.equal(core.piOsRefusal(board(B, '1.20.0+0', card(os('1.1.0'))), update({ from: null })), null);
  assert.equal(core.piOsNewer('1.10.0', '1.9.0'), true);
  assert.equal(core.piOsNewer('1.3', '1.3.0'), false);
});

test('the words for each step and each end', () => {
  const row = (changes) => ({ status: 'IN_PROGRESS', step: null, progress: null, read: null, total: null, ...changes });
  assert.equal(core.piOsProgressWords(row({ step: 'download', progress: 40 })), 'Downloading the update (40 %)');
  assert.match(core.piOsProgressWords(row({ step: 'fetched', read: 4800, total: 10240 })), /Its Pi is reading it: /);
  assert.equal(
    core.piOsProgressWords(row({ step: 'applied' })),
    'Its Pi applied it: on trial, waiting for its health check'
  );
  assert.equal(
    core.piOsProgressWords({ status: 'SUCCEEDED', piVersion: '1.3.0' }),
    'Done: its Pi runs 1.3.0, kept after its trial'
  );
  assert.equal(
    core.piOsProgressWords({ status: 'FAILED', reason: 'rolled_back', piReason: 'health check failed' }),
    'Failed: its Pi rolled the trial back (“health check failed”)'
  );
});

// --- the page --------------------------------------------------------------------------------------

test('the Firmware page lists the Pi OS releases as it lists firmware releases, and a release manager deploys one', () => {
  const { box, calls } = page({
    updates: [
      update(),
      update({ version: '1.2.9', status: 'uploading' }),
      update({ version: '1.2.8', status: 'refused', refusedReason: 'The SHA-256 of what arrived is not the one.' }),
      update({ version: '2.0.0', from: null, signatureChecked: false }),
    ],
    devices: [board(A, '1.20.0+0', card(os('1.2.1')))],
    firmwareReleases: [release('1.20.0+0')],
  });
  const words = textOf(box);
  assert.match(words, /1 board reports what its Pi runs/);
  const rows = all(box, 'li.pi-os-update');
  assert.equal(rows.length, 4);
  // Its state first, in the badge a firmware release has; then what the package is, in the chip that says what a
  // firmware release is built for.
  assert.deepEqual(
    rows.map((row) => textOf(all(one(row, 'div.release-title'), 'span.badge')[0])),
    ['Active', 'Images uploading', 'Refused', 'Active']
  );
  assert.deepEqual(
    rows.map((row) => textOf(one(row, 'span.board-chip'))),
    ['Delta from 1.2.1', 'Delta from 1.2.1', 'Delta from 1.2.1', 'Full image']
  );
  assert.deepEqual(
    rows.map((row) => row.className),
    [
      'row release pi-os-update',
      'row release pi-os-update',
      'row release pi-os-update is-revoked',
      'row release pi-os-update',
    ]
  );
  assert.match(textOf(one(rows[2], 'p.release-revoked')), /The SHA-256 of what arrived is not the one\./);
  assert.match(textOf(rows[3]), /Signature not checked/);
  // The part of the page says which kind these are: no row says it again.
  for (const row of rows) assert.doesNotMatch(textOf(one(row, 'div.release-title')), /Pi OS/);
  // The size, who uploaded it, and the digest with its copy button: the firmware release's numbers.
  assert.equal(textOf(one(rows[0], 'p.row-note.dotted')), '10 KiB Uploaded 1 min ago by manager@example.invalid');
  one(one(rows[0], 'p.digest-row'), 'button').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    calls.filter(([name]) => name === 'copy').map(([, value, label]) => [value, label]),
    [['e'.repeat(64), 'the SHA-256 of Pi OS 1.3.0']]
  );
  // Its Details, as a firmware release has them, closed until opened.
  const details = one(rows[0], 'details.more');
  assert.equal(details.hasAttribute('open'), false);
  assert.match(textOf(one(details, 'summary')), /^Details of Pi OS 1\.3\.0$/);
  const facts = Object.fromEntries(all(details, 'div.fact').map((fact) => [textOf(one(fact, 'dt')), textOf(one(fact, 'dd'))]));
  assert.match(facts['Delta from 1.2.1'], /^10,240 bytes File SHA-256 e{64}: what a board checks after downloading\.$/);
  assert.match(facts.Signature, /^Checked by this console against the Pi OS key\./);
  assert.match(facts.Uploaded, /account s$/);
  assert.match(
    textOf(one(rows[3], 'details.more')),
    /Not checked by this console, which has no Pi OS key\. The Pi checks it again/
  );
  one(rows[0], 'button', 'Deploy').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    calls.filter(([name]) => name === 'openPiOsDeploy').map(([, item]) => item.version),
    ['1.3.0']
  );
  for (const item of rows.slice(1, 3))
    assert.equal(
      all(item, 'button').some((el) => textOf(el) === 'Deploy'),
      false
    );
  assert.ok(all(box, 'input').some((el) => (el.getAttribute('accept') ?? '').includes('.img')));
});

test('the Firmware page has a part for each kind of update, in the same order, with nothing of one in the other', () => {
  const { box } = page({
    updates: [update(), update({ version: '1.2.1', from: null })],
    deployments: [
      {
        id: 'pi-os-1-3-0-20261129T110000Z-beef',
        version: '1.3.0',
        status: 'IN_PROGRESS',
        createdAt: at(3_600_000),
        createdBy: { sub: 's', email: 'manager@example.invalid' },
        note: '',
        things: [A],
        counts: counts({ inProgress: 1 }),
        executions: [{ thing: A, status: 'IN_PROGRESS', step: 'offered', read: 0, total: 10240 }],
      },
    ],
    devices: [board(A, '1.20.0+0', card(os('1.2.1'))), board(B, '1.20.0+0', card(os('1.3.0')))],
    firmwareReleases: [release('1.20.0+0')],
  });
  const main = box.children[0];
  // The two titles, each with an address of its own on the page, in this order.
  const titles = all(main, 'h2.part-title');
  assert.deepEqual(
    titles.map((title) => [title.getAttribute('id'), textOf(title)]),
    [
      ['board-firmware', 'Board firmware (nRF)'],
      ['pi-os', 'Raspberry Pi OS'],
    ]
  );
  // What stands under each title, by its heading: upload, versions and releases, deployments.
  const heading = (el) => {
    if (el.localName === 'details') return textOf(el.children[0]).replace(/ \(\d+\)$/, '');
    if (el.localName === 'h2' && /section-title/.test(el.className)) return textOf(el);
    if (el.className.split(' ').some((name) => name === 'upload' || name === 'upload-pair')) return 'upload';
    return null;
  };
  const parts = [[], []];
  let part = -1;
  for (const el of main.children) {
    if (/part-title/.test(el.className)) part += 1;
    else if (part >= 0 && heading(el) !== null) parts[part].push(heading(el));
  }
  assert.deepEqual(parts[0], ['upload', 'Versions and releases', 'Deployments']);
  assert.deepEqual(parts[1], ['upload', 'Versions and releases', 'Deployments', 'Raspberry Pi images']);
  // No Pi OS release among the board's firmware, and no firmware release under the Raspberry Pi.
  const position = (el) => main.children.findIndex((child) => child === el || child.contains(el));
  const piTitle = position(titles[1]);
  for (const row of all(main, 'li.release')) {
    const pi = /pi-os-update|pi-image/.test(row.className);
    assert.equal(position(row) > piTitle, pi, textOf(one(row, 'span.release-version')));
  }
  for (const row of all(main, 'li.deployment-row')) assert.equal(position(row) > piTitle, true);
  // The versions and releases are the same disclosure in both: the board's long list closed, the Pi's open, as
  // that is where its releases are deployed from. Each has the timeline and then the list.
  const histories = all(main, 'details.firmware-history');
  assert.deepEqual(
    histories.map((el) => [textOf(el.children[0]), el.hasAttribute('open')]),
    [
      ['Versions and releases (1)', false],
      ['Versions and releases (2)', true],
    ]
  );
  for (const history of histories) {
    assert.deepEqual(
      history.children.slice(1, 3).map((el) => `${el.localName}.${el.className}`),
      ['section.timeline-panel is-on-paper', 'h2.section-title']
    );
    assert.equal(textOf(history.children[2]), 'Releases');
  }
  // The Pi's timeline counts Pis, on what each reports, and names the newest release.
  const stations = all(histories[1], 'li.station').map((el) => textOf(el));
  assert.match(stations[0], /^1\.2\.1Active.*1 Pi on it/);
  assert.match(stations[1], /^1\.3\.0Newest release.*1 Pi on it/);
});

test('at the top of the Firmware page each kind says what is current of it, in the same card', () => {
  const { box } = page({
    updates: [update(), update({ version: '1.2.1', from: null, golden: true })],
    devices: [board(A, '1.20.0+0', card(os('1.2.1'))), board(B, '1.19.0+0', card(os('1.3.0'))), board(C, '1.20.0+0')],
    firmwareReleases: [release('1.20.0+0'), release('1.19.0+0')],
  });
  const kinds = all(box, 'section.firmware-kind');
  assert.equal(kinds.length, 2);
  assert.deepEqual(
    kinds.map((kind) => textOf(one(kind, 'h2'))),
    ['Board firmware (nRF)', 'Raspberry Pi OS']
  );
  assert.match(
    textOf(kinds[0]),
    /^Board firmware \(nRF\) 1\.20\.0\+0 Active Uploaded .* by \S+ 2 of 3 boards on it 2 releases Its upload, releases and deployments$/
  );
  assert.match(
    textOf(kinds[1]),
    /^Raspberry Pi OS 1\.3\.0 Active Uploaded .* by \S+ 1 of 2 Pis on it 2 releases, golden 1\.2\.1 Its upload, releases and deployments$/
  );
  // The same card for both, part for part: with nothing golden, which only the Raspberry Pi's OS has.
  const [firmwareKind, piKind] = all(
    page({
      updates: [update()],
      devices: [board(A, '1.20.0+0', card(os('1.3.0')))],
      firmwareReleases: [release('1.20.0+0')],
    }).box,
    'section.firmware-kind'
  );
  assert.deepEqual(shape(firmwareKind), shape(piKind));
  // A console with no Pi OS state has one kind, and so no parts.
  const plain = draw(
    views.firmwareView({
      state: {
        now: NOW,
        me: { canWrite: true },
        route: { view: 'firmware' },
        upload: { stage: 'idle', over: false },
        firmware: loaded({ releases: [], fingerprint: 'd'.repeat(64), slotSize: 933888, goldenKey: false }),
        deployments: loaded([]),
        devices: loaded({ devices: [] }),
      },
      actions: {},
    })
  );
  assert.equal(all(plain, 'h2.part-title').length, 0);
  assert.equal(all(plain, 'section.firmware-kind').length, 0);
});

test('a viewer reads them and deploys nothing; a release manager can upload in the apps too', () => {
  const viewer = page({ canWrite: false });
  assert.equal(all(one(viewer.box, 'li.pi-os-update'), 'button.is-small').length, 0);
  assert.equal(all(one(viewer.box, 'li.pi-os-update'), 'div.release-actions').length, 0);
  // The Details stay, and the digest's copy button.
  assert.equal(all(one(viewer.box, 'li.pi-os-update'), 'details.more').length, 1);
  const inApp = page({ app: { name: 'iPhone', piUpload: true } });
  assert.match(textOf(inApp.box), /Boot image/);
  assert.match(textOf(inApp.box), /Root image/);
  assert.ok(all(inApp.box, 'input').some((el) => (el.getAttribute('accept') ?? '').includes('.img')));
});

test('an app without the upload origin, such as the desktop apps, sends the images from the website', () => {
  const noOrigin = page({ app: { name: 'Mac', piUpload: false } });
  assert.match(textOf(noOrigin.box), /Pi OS images are sent from the console’s website/);
  assert.doesNotMatch(textOf(noOrigin.box), /Boot image/);
  assert.equal(
    all(noOrigin.box, 'input').some((el) => (el.getAttribute('accept') ?? '').includes('.img')),
    false
  );
  const absent = page({ app: { name: 'Mac' } });
  assert.doesNotMatch(textOf(absent.box), /Boot image/);
  // The website itself, with no app, still shows the form.
  assert.match(textOf(page().box), /Boot image/);
});

test('both source images must be more than nothing and within the console’s limit', () => {
  const file = (size) => ({ size });
  assert.equal(core.piOsSourcesFit({ boot: file(10), root: file(20) }, 100), true);
  assert.equal(core.piOsSourcesFit({ boot: file(100), root: file(100) }, 100), true);
  assert.equal(core.piOsSourcesFit({ boot: file(0), root: file(20) }, 100), false);
  assert.equal(core.piOsSourcesFit({ boot: file(10), root: file(101) }, 100), false);
  assert.equal(core.piOsSourcesFit({ boot: file(10), root: null }, 100), false);
  assert.equal(core.piOsSourcesFit({ boot: file(10), root: file(20) }, undefined), true);
});

test('a Pi OS deployment shows each board, then its end, and a release manager can cancel it', () => {
  const deployment = {
    id: 'pi-os-1-3-0-20261129T110000Z-beef',
    version: '1.3.0',
    status: 'IN_PROGRESS',
    createdAt: at(3_600_000),
    createdBy: { sub: 's', email: 'manager@example.invalid' },
    note: '',
    things: [A, B],
    counts: { queued: 0, inProgress: 1, succeeded: 0, failed: 1, rejected: 0, canceled: 0, timedOut: 0, removed: 0 },
    executions: [
      { thing: A, status: 'IN_PROGRESS', step: 'fetched', progress: null, read: 4800, total: 10240 },
      { thing: B, status: 'FAILED', step: 'result', reason: 'refused', piReason: '1.3.0 is not newer than the runn' },
    ],
  };
  const { box, calls } = page({ deployments: [deployment] });
  const item = one(box, 'li.pi-os-deployment');
  assert.match(textOf(item), /Its Pi is reading it/);
  assert.match(textOf(item), /Failed: its Pi refused it \(“1.3.0 is not newer than the runn”\)/);
  one(item, 'button', 'Cancel').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    calls.filter(([name]) => name === 'openPiOsCancel').map(([, value]) => value.id),
    [deployment.id]
  );
});

test('the deploy dialog ticks only the boards that take it, and says why the others do not', () => {
  const boards = [
    board(A, '1.20.0+0', card(os('1.2.1'))),
    board(B, '1.20.0+0', card(os('1.1.0'))),
    board(C, '1.20.0+0', card(null)),
  ];
  const model = {
    update: update(),
    boards,
    chosen: new Set([A]),
    note: '',
    sending: false,
    error: null,
    close() {},
    submit() {},
    toggle() {},
    setNote() {},
  };
  const box = draw(views.piOsDeployDialog(model));
  const boxes = all(box, 'input').filter((el) => el.getAttribute('type') === 'checkbox');
  assert.equal(boxes.length, 3);
  assert.deepEqual(
    boxes.map((el) => el.disabled === true || el.getAttribute('disabled') !== null),
    [false, true, true]
  );
  const words = textOf(box);
  assert.match(words, /Pi OS 1.2.1, slot a/);
  assert.match(words, /this delta starts from 1.2.1/);
  assert.match(words, /not said what it runs yet/);
  assert.match(words, /Deploy to 1 board/);
});

test('the API client keeps every Pi OS deployment when a mixed fleet needs separate jobs', async () => {
  const deployments = ['a', 'b'].map((suffix) => ({
    id: `pi-os-1-3-0-20261129T110000Z-${suffix.repeat(4)}`,
    version: '1.3.0',
    status: 'QUEUED',
    things: [],
    counts: {},
    executions: [],
  }));
  const calls = [];
  const api = core.createApi({
    auth: { accessToken: () => 'token' },
    crypto: globalThis.crypto,
    clock: core.createClock(),
    onUnauthorized() {},
    pause: async () => {},
    fetch: async (path, options) => {
      calls.push({ path, options });
      return new Response(JSON.stringify({ deployments }), { status: 201 });
    },
  });
  assert.deepEqual(
    await api.deployPiOs({ version: '1.3.0', things: [A, B] }),
    deployments.map((deployment) => ({
      ...deployment,
      createdAt: null,
      createdBy: null,
      note: '',
      counts: { queued: 0, inProgress: 0, succeeded: 0, failed: 0, rejected: 0, canceled: 0, timedOut: 0, removed: 0 },
      executions: [],
    }))
  );
  assert.equal(calls.length, 1);
});

// --- the demo's gaps (console 2.31.18) ---------------------------------------------------------------

test('each board of a Pi OS deployment shows its stage, with a meter while its Pi reads the file', () => {
  const row = (changes) => ({ thing: A, status: 'IN_PROGRESS', progress: null, read: null, total: null, ...changes });
  assert.deepEqual(core.piOsStage({ thing: A, status: 'QUEUED' }), { at: -1, failed: false, percent: null });
  assert.equal(core.piOsStage(row({ step: 'offered', read: 0, total: 10240 })).at, 1);
  assert.deepEqual(core.piOsStage(row({ step: 'fetched', read: 5120, total: 10240 })), {
    at: 2,
    failed: false,
    percent: 50,
  });
  // All of it read and nothing new since: the Pi is writing its spare slot, the long quiet part.
  assert.equal(core.piOsStage(row({ step: 'fetched', read: 10240, total: 10240 })).at, 3);
  assert.match(
    core.piOsProgressWords(row({ step: 'fetched', read: 10240, total: 10240 })),
    /^Its Pi has all .* and is writing its spare slot \(about 15 min\), then restarts on trial$/
  );
  assert.equal(core.piOsStage(row({ step: 'applied' })).at, 4);
  assert.deepEqual(core.piOsStage({ thing: A, status: 'SUCCEEDED' }), { at: 5, failed: false, percent: null });
  assert.deepEqual(core.piOsStage({ thing: A, status: 'FAILED', step: 'result', reason: 'rolled_back' }), {
    at: 4,
    failed: true,
    percent: null,
  });
  assert.equal(core.PI_OS_STAGES.length, 6);

  const deployment = {
    id: 'pi-os-1-4-0-20261130T150000Z-c0de',
    version: '1.4.0',
    status: 'IN_PROGRESS',
    createdAt: at(120_000),
    createdBy: null,
    note: '',
    things: [A],
    counts: { queued: 0, inProgress: 1, succeeded: 0, failed: 0, rejected: 0, canceled: 0, timedOut: 0, removed: 0 },
    executions: [row({ step: 'fetched', read: 2560, total: 10240, lastUpdatedAt: at(5_000) })],
  };
  const { box } = page({ deployments: [deployment] });
  const item = one(box, 'li.pi-os-deployment');
  const stages = all(item, '.pi-stage');
  assert.deepEqual(
    stages.map((stage) => textOf(stage)),
    ['Board has it', 'Offered to the Pi', 'Pi reading', 'Pi writing its slot', 'On trial', 'Kept']
  );
  assert.deepEqual(
    stages.map((stage) => stage.className.replace('pi-stage ', '')),
    ['is-done', 'is-done', 'is-now', 'is-later', 'is-later', 'is-later']
  );
  assert.equal(all(item, '.meter').length, 1, 'a meter while the Pi reads');
  assert.match(textOf(item), /Last heard from the board/);
});

test('a ready-made .update file can be chosen and uploaded on the Firmware page', () => {
  const { box, calls } = page();
  const byId = (root, id) => all(root, 'input').filter((el) => el.getAttribute('id') === id);
  const [input] = byId(box, 'pi-os-file');
  assert.ok(input, 'the file input is there');
  assert.equal(input.getAttribute('type'), 'file');
  assert.match(textOf(box), /Pi OS update file \(\.update, from pi\/cranium_ota\.py make\)/);
  input.dispatchEvent({ type: 'change', target: { files: ['the-file'] } });
  assert.deepEqual(
    calls.filter(([name]) => name === 'choosePiOsFile'),
    [['choosePiOsFile', 'the-file']]
  );
  // A viewer gets no upload form.
  assert.equal(byId(page({ canWrite: false }).box, 'pi-os-file').length, 0);
});

test('a Pi OS deployment has its version in update history, and odd deployments hide nothing', () => {
  assert.equal(core.piOsJobLabel('pi-os-1-3-0-20261130T052725Z-446d'), 'Pi OS 1.3.0');
  assert.equal(core.piOsJobLabel('pi-os-12-20261130T052725Z-446d'), 'Pi OS 12');
  assert.equal(core.piOsJobLabel('pi-1-3-0-20261130T052725Z-446d'), null);
  assert.equal(core.piOsJobLabel('fw-1-20-1-something'), null);
  assert.equal(core.piOsJobLabel(null), null);
  const read = core.readPiOsDeployment({ id: 'pi-os-1-3-0-20261130T052725Z-446d', version: '1.3.0', things: [] });
  assert.deepEqual(read.executions, []);
  assert.equal(read.counts.succeeded, 0);
});

// --- golden, images, deltas on demand, and the way back ------------------------------------------------------

const built = (version, changes = {}) =>
  update({ version, from: null, size: null, sha256: '', variants: [], imagesHeld: true, ...changes });

test('a release the console holds the images of: Make golden, its images, and a delta from an older one', () => {
  const { box, calls } = page({
    updates: [
      built('1.8.0', {
        variants: [{ from: null, size: 1, sha256: 'a'.repeat(64) }],
        deltaBuilds: [{ from: '1.6.0', status: 'building', failure: '' }],
      }),
      built('1.6.0'),
      built('1.5.0', { golden: true }),
      update({ version: '1.4.0' }),
    ],
  });
  const rows = all(box, 'li.pi-os-update');
  assert.match(textOf(rows[0]), /Images held/);
  assert.match(textOf(rows[0]), /Delta from 1\.6\.0: building/);
  assert.match(textOf(rows[2]), /Golden/);
  assert.equal(
    all(rows[2], 'button').some((el) => textOf(el) === 'Make golden'),
    false,
    'golden already'
  );
  one(rows[0], 'button', 'Make golden').dispatchEvent({ type: 'click' });
  one(rows[0], 'button', 'Images').dispatchEvent({ type: 'click' });
  // From 1.5.0 only: 1.6.0's is building, and 1.4.0's images are not held.
  const select = all(rows[0], 'select')[0];
  assert.deepEqual(
    all(select, 'option').map((el) => textOf(el)),
    ['Delta from…', '1.5.0']
  );
  select.value = '1.5.0';
  select.dispatchEvent({ type: 'change', target: select });
  assert.deepEqual(
    calls
      .filter(([name]) => ['makePiOsGolden', 'openPiOsImages', 'buildPiOsDelta'].includes(name))
      .map(([name, item, from]) => [name, item.version, from]),
    [
      ['makePiOsGolden', '1.8.0', undefined],
      ['openPiOsImages', '1.8.0', undefined],
      ['buildPiOsDelta', '1.8.0', '1.5.0'],
    ]
  );
  // An uploaded file has no images: none of these.
  assert.equal(
    all(rows[3], 'button').some((el) => ['Make golden', 'Images'].includes(textOf(el))),
    false
  );
});

test('a way back is read by its key, and deploys only to a Pi on the release it starts from', () => {
  const read = core.readPiOsUpdates({
    updates: [{ ...update({ version: '1.5.0', from: '1.8.0' }), downgrade: true, key: '1.5.0-from-1.8.0' }],
    deployments: [],
  });
  const back = read.updates[0];
  assert.deepEqual([back.key, back.downgrade], ['1.5.0-from-1.8.0', true]);
  assert.equal(core.piOsRefusal(board(A, '1.20.0+0', card(os('1.8.0'))), back), null);
  assert.match(core.piOsRefusal(board(B, '1.20.0+0', card(os('1.6.0'))), back), /starts from 1\.8\.0/);
  const { box, calls } = page({ updates: [back], devices: [board(A, '1.20.0+0', card(os('1.8.0')))] });
  const row = all(box, 'li.pi-os-update')[0];
  assert.match(textOf(row), /Way back from 1\.8\.0/);
  assert.match(textOf(row), /Back to 1\.5\.0 from 1\.8\.0/);
  one(row, 'button', 'Deploy').dispatchEvent({ type: 'click' });
  assert.equal(calls.find(([name]) => name === 'openPiOsDeploy')[1].key, '1.5.0-from-1.8.0');
});
