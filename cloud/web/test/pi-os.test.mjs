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
import { deployment as firmwareDeployment, release, revoked } from './world.mjs';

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

function draw(node, box = document.createElement('div')) {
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

/**
 * The Firmware page, or with `view` and `route` another one, for a console that holds these Pi OS updates. Drawn
 * `into` a box that holds the page already, it is the page drawn again, as a refresh draws it.
 */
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
  piOsDeploymentRead = null,
  now = NOW,
  into = undefined,
  filters = {},
  filtersOpen = false,
  filterSetsOpen = {},
  overrides = {},
} = {}) {
  const calls = [];
  const box = draw(
    view({
      state: {
        now,
        interval: 0,
        me: { canWrite },
        app,
        route,
        filters,
        filtersOpen,
        filterSetsOpen,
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
        piOsDeploymentRead,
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
        ...overrides,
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
    }),
    into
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
 * An icon is an icon, whatever it draws. `without` are the classes that only say which kind of thing a row is,
 * and nothing of how it looks.
 */
function shape(el, without = []) {
  const classes = el.className.split(/\s+/).filter((name) => name !== '' && !without.includes(name));
  const inside = el.localName === 'svg' ? [] : el.children.map((child) => shape(child, without));
  return [[el.localName, ...classes].join('.'), ...inside];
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
  const facts = Object.fromEntries(
    all(details, 'div.fact').map((fact) => [textOf(one(fact, 'dt')), textOf(one(fact, 'dd'))])
  );
  assert.match(
    facts['Delta from 1.2.1'],
    /^10,240 bytes File SHA-256 e{64}: what the file is checked against before use\.$/
  );
  assert.match(facts.Signature, /^Checked by this console against the Pi OS key\./);
  assert.match(facts.Uploaded, /account s$/);
  assert.match(
    textOf(one(rows[3], 'details.more')),
    /Not checked by this console, which has no Pi OS key\. The Pi checks it before it writes its spare slot\./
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
    firmwareDeployments: [
      firmwareDeployment('cranium-1-20-0-b0-20261129T100000Z-0a0a', {
        status: 'COMPLETED',
        things: [A],
        counts: counts({ succeeded: 1 }),
      }),
    ],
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
  // What stands under each title, by its heading: upload, versions and releases, deployments, each a fold, and
  // the upload's fold holds the upload.
  const heading = (el) => {
    if (el.localName === 'details') return textOf(el.children[0]).replace(/ \(\d+\)$/, '');
    if (el.localName === 'h2' && /section-title/.test(el.className)) return textOf(el);
    return null;
  };
  const parts = [[], []];
  let part = -1;
  for (const el of main.children) {
    if (/part-title/.test(el.className)) part += 1;
    else if (part >= 0 && heading(el) !== null) parts[part].push(heading(el));
  }
  assert.deepEqual(parts[0], ['Upload, verify, deploy', 'Versions and releases', 'Deployments']);
  assert.deepEqual(parts[1], [
    'Upload, verify, deploy',
    'Versions and releases',
    'Deployments',
    'Raspberry Pi images',
    'Images',
  ]);
  assert.deepEqual(
    all(main, 'section.upload').map((panel) => textOf(panel.parentNode.children[0])),
    ['Upload, verify, deploy', 'Upload, verify, deploy']
  );
  // No Pi OS release among the board's firmware, and no firmware release under the Raspberry Pi.
  const position = (el) => main.children.findIndex((child) => child === el || child.contains(el));
  const piTitle = position(titles[1]);
  for (const row of all(main, 'li.release')) {
    const pi = /pi-os-update|pi-image/.test(row.className);
    assert.equal(position(row) > piTitle, pi, textOf(one(row, 'span.release-version')));
  }
  // And a deployment of each kind under its own title, in the same row.
  const jobs = all(main, 'li.deployment-row');
  assert.deepEqual(
    jobs.map((row) => [textOf(one(row, 'a.cover-link')), position(row) > piTitle]),
    [
      ['1.20.0+0', false],
      ['1.3.0', true],
    ]
  );
  for (const row of jobs) assert.equal(position(row) > piTitle, /pi-os-deployment/.test(row.className));
  // The versions and releases are the same disclosure in both, open when the page opens, so that neither kind is
  // out of sight. Each has the timeline and then the list.
  const histories = all(main, 'details.firmware-history');
  assert.deepEqual(
    histories.map((el) => [textOf(el.children[0]), el.hasAttribute('open')]),
    [
      ['Versions and releases (1)', true],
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

test('the versions and releases of both kinds are one list: the same elements, classes and order', () => {
  const { box } = page({
    updates: [update(), update({ version: '1.2.1', from: null })],
    firmwareReleases: [release('1.20.0+0'), release('1.19.0+0')],
  });
  const [boardList, piList] = all(box, 'details.firmware-history');
  // What the disclosure holds, in order: its summary, the timeline card, the heading, the search bar, and the rows
  // in their card.
  const held = (list) => list.children.map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(held(boardList), [
    'summary.ui-fold-head',
    'section.timeline-panel is-on-paper',
    'h2.section-title',
    'section.ui-filter-bar filter-bar has-controls',
    'section.ui-card card is-flush',
  ]);
  assert.deepEqual(held(piList), held(boardList));
  assert.deepEqual(
    [boardList, piList].map((list) => [textOf(list.children[0]), textOf(list.children[2])]),
    [
      ['Versions and releases (2)', 'Releases'],
      ['Versions and releases (2)', 'Releases'],
    ]
  );
  // The timeline card, element for element: two versions of each, the newer one the newest release.
  const timeline = (list) => shape(one(list, 'section.timeline-panel'));
  assert.deepEqual(timeline(piList), timeline(boardList));
  assert.deepEqual(
    all(boardList, 'li.station').map((el) => el.className),
    ['station is-active', 'station is-newest', 'station is-now']
  );
  // The rows: the same card, the same list, and a release of either kind the same row (its own test has its parts).
  const rows = (list) => {
    const card = list.children.at(-1);
    return [
      card.children.map((el) => `${el.localName}.${el.className}`),
      one(card, 'ul.rows').children.map((el) => `${el.localName}.${el.className.replace(' pi-os-update', '')}`),
    ];
  };
  assert.deepEqual(rows(boardList), [['div.ui-card-body card-body'], ['li.row release', 'li.row release']]);
  assert.deepEqual(rows(piList), rows(boardList));
  // A viewer has the timeline of each kind on the ink, where a release manager has the upload.
  const viewed = all(page({ canWrite: false, firmwareReleases: [release('1.20.0+0')] }).box, 'section.timeline-panel');
  assert.deepEqual(
    viewed.map((el) => el.className),
    ['timeline-panel panel on-ink', 'timeline-panel panel on-ink']
  );
  // With nothing uploaded, each kind says so under the same heading, in its fold, which stands with none in it.
  const bare = page({ updates: [], firmwareReleases: [] }).box;
  assert.deepEqual(
    all(bare, 'details.firmware-history').map((el) => [textOf(el.children[0]), el.hasAttribute('open')]),
    [
      ['Versions and releases (0)', true],
      ['Versions and releases (0)', true],
    ]
  );
  assert.equal(all(bare, 'h2.section-title').filter((el) => textOf(el) === 'Releases').length, 2);
  assert.match(textOf(bare), /No firmware has been uploaded yet\./);
  assert.match(textOf(bare), /No Raspberry Pi OS update has been uploaded yet\./);
  // A viewer is not told to upload: of either kind, a release manager can.
  const bareViewer = textOf(page({ canWrite: false, updates: [], firmwareReleases: [] }).box);
  assert.match(bareViewer, /A release manager can upload the first signed image\./);
  assert.match(bareViewer, /A release manager can upload the first one\./);
  assert.doesNotMatch(bareViewer, /then upload the \.update file here/);
});

test('the Pi OS releases have the search bar of the firmware releases, with a set of filters of their own', () => {
  const updates = [
    update(),
    update({ version: '1.2.9', status: 'uploading', notes: '' }),
    update({
      version: '1.2.8',
      status: 'refused',
      notes: '',
      refusedReason: 'The SHA-256 of what arrived is not the one.',
    }),
    update({
      version: '1.2.7',
      from: null,
      status: 'building',
      notes: 'Kernel 6.12',
      uploadedBy: { sub: 't', email: 'second@example.invalid' },
    }),
    update({ version: '1.2.6', status: 'failed', notes: '', failure: 'The builder ran out of disk.' }),
  ];
  const firmwareReleases = [release('1.20.0+0'), release('1.19.0+0', { status: 'revoked', revoked: revoked() })];
  const drawn = (options = {}) => {
    const { box, calls } = page({ updates, firmwareReleases, ...options });
    const [boardList, piList] = all(box, 'details.firmware-history');
    const versions = (list) => all(list, 'li.release').map((row) => textOf(one(row, 'span.release-version')));
    return {
      box,
      calls,
      boardList,
      piList,
      boardBar: one(boardList, 'section.filter-bar'),
      piBar: one(piList, 'section.filter-bar'),
      board: versions(boardList),
      pi: versions(piList),
    };
  };

  // The same bar, element for element; only the choices of the Status filter differ, as the states do.
  const plain = drawn();
  const withoutChoices = (parts) =>
    Array.isArray(parts) ? parts.filter((part) => part?.[0] !== 'option').map(withoutChoices) : parts;
  assert.deepEqual(withoutChoices(shape(plain.piBar)), withoutChoices(shape(plain.boardBar)));
  assert.deepEqual(withoutChoices(shape(plain.boardBar)), [
    'section.ui-filter-bar.filter-bar.has-controls',
    [
      'div.ui-filter-row.filter-row',
      [
        'label.ui-filter-search.filter-search',
        ['svg.icon.is-small'],
        ['span.sr-only'],
        ['input.input.ui-filter-input.filter-input'],
      ],
      ['button.ui-btn.btn.is-small.ui-filter-toggle.filter-toggle', ['svg.icon.is-small']],
    ],
    [
      'div.ui-filter-controls.filter-controls',
      ['label.inline-field.ui-filter-field.filter-field', ['span.inline-field-label'], ['select.input.is-select']],
    ],
    ['div.ui-filter-foot.filter-foot', ['p.ui-filter-count.filter-count']],
  ]);
  // It stands where the board's stands: under the Releases heading, over the rows.
  for (const list of [plain.boardList, plain.piList]) {
    const at = list.children.findIndex((el) => /filter-bar/.test(el.className));
    assert.equal(textOf(list.children[at - 1]), 'Releases');
    assert.equal(list.children[at + 1].className, 'ui-card card is-flush');
  }
  // Each says what it searches: the field in the same words, and its own name for a screen reader.
  assert.deepEqual(
    [plain.boardBar, plain.piBar].map((bar) => [
      bar.getAttribute('aria-label'),
      one(bar, 'input.filter-input').getAttribute('placeholder'),
      textOf(one(bar, 'span.inline-field-label')),
    ]),
    [
      ['Search and filter releases', 'Search by version, notes or who uploaded it', 'Status'],
      ['Search and filter Pi OS releases', 'Search by version, notes or who uploaded it', 'Status'],
    ]
  );
  const choices = (bar) => all(bar, 'option').map((option) => [option.value, textOf(option)]);
  assert.deepEqual(choices(plain.boardBar), [
    ['', 'Active and revoked'],
    ['active', 'Active'],
    ['revoked', 'Revoked'],
  ]);
  assert.deepEqual(choices(plain.piBar), [
    ['', 'Every state'],
    ['active', 'Active'],
    ['building', 'Uploading or building'],
    ['failed', 'Failed or refused'],
  ]);
  assert.deepEqual(
    [plain.boardBar, plain.piBar].map((bar) => textOf(one(bar, 'p.filter-count'))),
    ['2 shown', '5 shown']
  );
  assert.deepEqual(plain.pi, ['1.3.0', '1.2.9', '1.2.8', '1.2.7', '1.2.6']);

  // Its filters are a set of their own, beside the page's: each bar narrows its own list and not the other.
  const piOnly = (pi) =>
    drawn({ filters: { firmware: { q: '', status: '' }, 'firmware.pi': { q: '', status: '', ...pi } } });
  assert.deepEqual(piOnly({ status: 'active' }).pi, ['1.3.0']);
  assert.deepEqual(piOnly({ status: 'building' }).pi, ['1.2.9', '1.2.7']);
  assert.deepEqual(piOnly({ status: 'failed' }).pi, ['1.2.8', '1.2.6']);
  const narrowed = piOnly({ status: 'building' });
  assert.deepEqual(narrowed.board, ['1.20.0+0', '1.19.0+0']);
  assert.deepEqual(
    [narrowed.boardBar, narrowed.piBar].map((bar) => [
      textOf(one(bar, 'p.filter-count')),
      textOf(one(bar, 'button.filter-toggle')),
      all(bar, 'button.filter-clear').length,
      one(bar, 'select').value,
    ]),
    [
      ['2 shown', 'Filters', 0, ''],
      ['2 of 5 shown', 'Filters1', 1, 'building'],
    ]
  );
  const boardOnly = drawn({
    filters: { firmware: { q: '', status: 'revoked' }, 'firmware.pi': { q: '', status: '' } },
  });
  assert.deepEqual([boardOnly.board, boardOnly.pi.length], [['1.19.0+0'], 5]);
  assert.equal(textOf(one(boardOnly.piBar, 'p.filter-count')), '5 shown');
  // The search: by version, notes, who uploaded it, what the release holds, and why it was stopped.
  for (const [q, found] of [
    ['1.2.8', ['1.2.8']],
    ['kernel', ['1.2.7']],
    ['second@example', ['1.2.7']],
    ['full image', ['1.2.7']],
    ['delta 1.2.1 tryboot', ['1.3.0']],
    ['out of disk', ['1.2.6']],
    ['sha-256 arrived', ['1.2.8']],
  ]) {
    assert.deepEqual(piOnly({ q }).pi, found, q);
  }
  assert.deepEqual(piOnly({ q: '1.2', status: 'failed' }).pi, ['1.2.8', '1.2.6']);

  // Nothing matches: said under the bar, in the list's own words, with its own Clear. The rest of the list stays.
  const none = piOnly({ q: 'no such release' });
  assert.deepEqual([none.pi, none.board.length], [[], 2]);
  assert.match(textOf(none.piList), /No Pi OS releases match\./);
  assert.equal(textOf(none.piList.children[0]), 'Versions and releases (5)');
  assert.equal(all(none.piList, 'section.timeline-panel').length, 1);
  assert.doesNotMatch(textOf(none.boardList), /match\./);

  // What is typed and chosen goes to the page's actions with the set's name; the board's bar asks as it always did.
  const told = drawn({
    filters: { firmware: { q: 'x', status: '' }, 'firmware.pi': { q: 'no such release', status: '' } },
  });
  const type = (bar, text) => {
    const input = one(bar, 'input.filter-input');
    input.value = text;
    input.dispatchEvent({ type: 'input' });
  };
  const choose = (bar, value) => {
    const select = one(bar, 'select');
    select.value = value;
    select.dispatchEvent({ type: 'change' });
  };
  for (const bar of [told.piBar, told.boardBar]) {
    type(bar, 'lab');
    choose(bar, bar === told.piBar ? 'failed' : 'revoked');
    one(bar, 'button.filter-clear').dispatchEvent({ type: 'click' });
    one(bar, 'button.filter-toggle').dispatchEvent({ type: 'click' });
  }
  one(told.piList, 'button', 'Clear the search and filters').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    told.calls.map(([name, ...args]) => [name, ...args.filter((value) => typeof value === 'string')]),
    [
      ['setFilter', 'firmware', 'q', 'lab', 'pi'],
      ['setFilter', 'firmware', 'status', 'failed', 'pi'],
      ['clearFilters', 'firmware', 'pi'],
      ['toggleFilters', 'pi'],
      ['setFilter', 'firmware', 'q', 'lab'],
      ['setFilter', 'firmware', 'status', 'revoked'],
      ['clearFilters', 'firmware'],
      ['toggleFilters'],
      ['clearFilters', 'firmware', 'pi'],
    ]
  );

  // On a phone each bar unfolds its own filters.
  const unfolded = (options) => {
    const { boardBar, piBar } = drawn(options);
    return [boardBar, piBar].map((bar) => [
      /is-open/.test(bar.className),
      one(bar, 'button.filter-toggle').getAttribute('aria-expanded'),
    ]);
  };
  assert.deepEqual(unfolded(), [
    [false, 'false'],
    [false, 'false'],
  ]);
  assert.deepEqual(unfolded({ filterSetsOpen: { pi: true } }), [
    [false, 'false'],
    [true, 'true'],
  ]);
  assert.deepEqual(unfolded({ filtersOpen: true }), [
    [true, 'true'],
    [false, 'false'],
  ]);
});

test('a list the reader folded stays folded when the page is drawn again, and what they opened stays open', () => {
  const world = {
    updates: [update(), update({ version: '1.2.1', from: null })],
    firmwareReleases: [release('1.20.0+0'), release('1.19.0+0')],
  };
  const { box } = page(world);
  const lists = () => all(box, 'details.firmware-history');
  const [boardList, piList] = lists();
  assert.deepEqual(
    lists().map((el) => el.hasAttribute('open')),
    [true, true]
  );
  // The reader folds the board's list, and opens the Details of a Pi OS release: the browser takes the attribute
  // away from the one and gives it to the other. The page says nothing of either.
  boardList.removeAttribute('open');
  const [details] = all(piList, 'details.more');
  details.setAttribute('open', '');
  // The page's refresh, 30 s on, with a release more of each kind: drawn again into the same page.
  page({
    ...world,
    updates: [update({ version: '1.4.0', from: '1.3.0' }), ...world.updates],
    firmwareReleases: [release('1.21.0+0'), ...world.firmwareReleases],
    now: NOW + 30_000,
    into: box,
  });
  assert.deepEqual(lists(), [boardList, piList], 'the same elements, brought up to date');
  assert.deepEqual(
    lists().map((el) => [textOf(el.children[0]), el.hasAttribute('open')]),
    [
      ['Versions and releases (3)', false],
      ['Versions and releases (3)', true],
    ]
  );
  assert.equal(all(boardList, 'li.release').length, 3, 'its rows are kept up to date while it is folded');
  assert.equal(details.hasAttribute('open'), true);
  assert.equal(box.contains(details), true, 'the same row, under the new one');
  // The other way round: the Pi's list folded and the board's unfolded again, and both stay as they were left.
  boardList.setAttribute('open', '');
  piList.removeAttribute('open');
  for (const later of [60_000, 90_000]) page({ ...world, now: NOW + later, into: box });
  assert.deepEqual(
    lists().map((el) => el.hasAttribute('open')),
    [true, false]
  );
  // Opened afresh, the page has both unfolded.
  assert.deepEqual(
    all(page(world).box, 'details.firmware-history').map((el) => el.hasAttribute('open')),
    [true, true]
  );
});

// A deployment of each kind, `index` minutes into the hour, newest first when listed by falling index.
const boardJob = (index, changes = {}) =>
  firmwareDeployment(`cranium-1-20-${index}-b0-20261129T11${String(index).padStart(2, '0')}00Z-0a0a`, {
    status: 'COMPLETED',
    createdAt: at((60 - index) * 60_000),
    createdBy: { sub: 's', email: 'manager@example.invalid' },
    things: [A],
    counts: counts({ succeeded: 1 }),
    ...changes,
  });
const piJob = (index, changes = {}) => ({
  id: `pi-os-1-3-${index}-20261129T11${String(index).padStart(2, '0')}00Z-beef`,
  version: `1.3.${index}`,
  status: 'COMPLETED',
  createdAt: at((60 - index) * 60_000),
  createdBy: { sub: 's', email: 'manager@example.invalid' },
  note: '',
  things: [A],
  counts: counts({ succeeded: 1 }),
  executions: [{ thing: A, status: 'SUCCEEDED', piVersion: `1.3.${index}` }],
  ...changes,
});
const newestFirst = (make, count) => Array.from({ length: count }, (_, index) => make(count - index));

/** The "Deployments" folds of a page, in its order. */
const deploymentFolds = (root) =>
  all(root, 'details.ui-fold').filter((el) => /^Deployments\b/.test(textOf(el.children[0])));

test('each part of the Firmware page lists every deployment of its kind in a fold, and leads on to their search', () => {
  const { box } = page({
    firmwareReleases: [release('1.20.0+0')],
    firmwareDeployments: newestFirst(boardJob, 7),
    deployments: newestFirst(piJob, 6),
  });
  // Each part's "Deployments" fold, open, says how many there are; it holds the card of its rows, which ends in
  // the line that leads on.
  const folds = deploymentFolds(box);
  assert.deepEqual(
    folds.map((el) => [textOf(el.children[0]), el.hasAttribute('open'), el.children.length]),
    [
      ['Deployments (7)', true, 2],
      ['Deployments (6)', true, 2],
    ]
  );
  const cards = folds.map((el) => el.children[1]);
  const [boardCard, piCard] = cards;
  for (const item of cards) assert.equal(item.className, 'ui-card card is-flush');
  // The same card, element for element: the rows of the same frame, then the closing line.
  const held = (item) => one(item, 'div.card-body').children.map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(held(boardCard), ['ul.rows', 'p.ui-card-note card-note rows-more']);
  assert.deepEqual(held(piCard), held(boardCard));
  const rows = (item) => all(item, 'li.deployment-row');
  assert.deepEqual(shape(rows(piCard)[0], ['pi-os-deployment']), shape(rows(boardCard)[0]));
  assert.deepEqual(
    cards.map((item) => rows(item).map((row) => row.className)),
    [Array(7).fill('row deployment-row'), Array(6).fill('row deployment-row pi-os-deployment')]
  );
  // Every one of each, newest first, more than the five a part once had; each row opens its own deployment's page.
  assert.deepEqual(
    cards.map((item) => rows(item).map((row) => textOf(one(row, 'a.cover-link')))),
    [
      ['1.20.7+0', '1.20.6+0', '1.20.5+0', '1.20.4+0', '1.20.3+0', '1.20.2+0', '1.20.1+0'],
      ['1.3.6', '1.3.5', '1.3.4', '1.3.3', '1.3.2', '1.3.1'],
    ]
  );
  assert.deepEqual(
    cards.map((item) => one(rows(item)[0], 'a.cover-link').getAttribute('href')),
    ['#/deployments/cranium-1-20-7-b0-20261129T110700Z-0a0a', '#/deployments/pi-os-1-3-6-20261129T110600Z-beef']
  );
  // The closing line: the way to the Deployments page, where they are searched and filtered, and nothing about how
  // many are shown, as every one is.
  const closing = (item) => {
    const line = one(item, 'p.rows-more');
    const link = one(line, 'a');
    return [textOf(line), textOf(link), link.getAttribute('href')];
  };
  assert.deepEqual(closing(boardCard), [
    'Search and filter board firmware deployments',
    'Search and filter board firmware deployments',
    '#/deployments',
  ]);
  assert.deepEqual(closing(piCard), [
    'Search and filter Pi OS deployments',
    'Search and filter Pi OS deployments',
    '#/deployments',
  ]);
  assert.doesNotMatch(textOf(box), /The newest \d+ of \d+ are shown/);

  // None yet: each part's fold stands, and says so in a line.
  const none = deploymentFolds(page({ firmwareReleases: [release('1.20.0+0')] }).box);
  assert.deepEqual(
    none.map((el) => [textOf(el.children[0]), el.children[1].className, shape(el.children[1])]),
    none.map(() => [
      'Deployments (0)',
      'ui-card card',
      ['section.ui-card.card', ['div.ui-card-body.card-body', ['p.quiet']]],
    ])
  );
  assert.deepEqual(
    none.map((el) => textOf(el.children[1])),
    [
      'No firmware release has been deployed yet. Deploy sends one to the boards that can take it.',
      'No Pi OS release has been deployed yet. Deploy sends one to the boards whose Pi can take it.',
    ]
  );
  assert.equal(none.flatMap((el) => all(el, 'li.deployment-row')).length, 0);
  assert.equal(none.flatMap((el) => all(el, 'p.rows-more')).length, 0);

  // Not read yet: each part's fold stands, with no count, and says that it is loading; a list that could not be
  // read says so above its fold, where a reader who shut it still sees it.
  const unread = { value: null, error: null, loadedAt: 0, loading: true };
  const loading = deploymentFolds(
    page({
      firmwareReleases: [release('1.20.0+0')],
      overrides: { deployments: unread, piOs: unread },
    }).box
  );
  assert.deepEqual(
    loading.map((el) => [textOf(el.children[0]), textOf(one(el, 'p.loading'))]),
    [
      ['Deployments', 'Loading the deployments…'],
      ['Deployments', 'Loading the deployments…'],
    ]
  );
  const failed = page({
    firmwareReleases: [release('1.20.0+0')],
    overrides: { deployments: { ...unread, loading: false, error: { message: 'No connection.', status: 0 } } },
  }).box;
  const [failedFold] = deploymentFolds(failed);
  assert.equal(textOf(failedFold.children[0]), 'Deployments');
  assert.match(textOf(failed), /Could not load the deployments\. No connection\./);
  assert.doesNotMatch(textOf(failedFold), /Could not load/);
  const beside = failedFold.parentNode.childNodes;
  assert.match(textOf(beside[beside.indexOf(failedFold) - 1]), /^Could not load the deployments\./);
  assert.equal(all(failed, 'li.pi-os-deployment').length, 0);
});

/**
 * A browser's localStorage for the length of `body`: what is kept, by name, in `kept`. `blocked` is a browser that
 * keeps nothing, whose every call throws.
 */
function withStorage(kept, body, { blocked = false } = {}) {
  const refuse = () => {
    throw new Error('The storage is blocked.');
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: blocked
      ? { getItem: refuse, setItem: refuse, removeItem: refuse }
      : {
          getItem: (name) => kept.get(name) ?? null,
          setItem: (name, value) => kept.set(name, String(value)),
          removeItem: (name) => kept.delete(name),
        },
  });
  try {
    return body();
  } finally {
    delete globalThis.localStorage;
  }
}

/** What the reader does to a fold: the browser sets the attribute and the property, then says so. */
function toggleFold(el, open) {
  if (open) el.setAttribute('open', '');
  else el.removeAttribute('open');
  el.open = open;
  el.dispatchEvent({ type: 'toggle' });
}

test('each part of the Firmware page folds its upload, versions and deployments, and keeps what the reader shut', () => {
  const world = {
    updates: [update(), update({ version: '1.2.1', from: null })],
    firmwareReleases: [release('1.20.0+0'), release('1.19.0+0'), release('1.18.0+0')],
    firmwareDeployments: newestFirst(boardJob, 8),
    deployments: newestFirst(piJob, 7),
  };
  const folds = (box) => all(box, 'details.ui-fold');
  const read = (box) => folds(box).map((el) => [textOf(el.children[0]), el.hasAttribute('open')]);
  // In each part, three folds in the same order, open when the page opens, each named with how many it holds; the
  // older Pi images after them have one of their own.
  const { box } = page(world);
  assert.deepEqual(read(box), [
    ['Upload, verify, deploy', true],
    ['Versions and releases (3)', true],
    ['Deployments (8)', true],
    ['Upload, verify, deploy', true],
    ['Versions and releases (2)', true],
    ['Deployments (7)', true],
    ['Images (0)', true],
  ]);
  const main = box.children[0];
  const piTitle = main.children.indexOf(one(main, 'h2.part-title', 'Raspberry Pi OS'));
  assert.deepEqual(
    folds(main).map((el) => main.children.indexOf(el) > piTitle),
    [false, false, false, true, true, true, true]
  );
  // Each holds what it names: the upload, the releases, and every deployment of its kind.
  const [boardUpload, boardHistory, boardJobs, piUpload, piHistory, piJobs] = folds(main);
  assert.deepEqual(
    [boardUpload, piUpload].map((el) => el.children.slice(1).map((child) => child.className)),
    [['upload panel on-ink'], ['upload panel on-ink']]
  );
  assert.deepEqual(
    [boardHistory, piHistory].map((el) => all(el, 'li.release').length),
    [3, 2]
  );
  assert.deepEqual(
    [boardJobs, piJobs].map((el) => all(el, 'li.deployment-row').length),
    [8, 7]
  );
  // A viewer's upload fold holds what is checked where, and is named for it.
  assert.deepEqual(
    read(page({ ...world, canWrite: false }).box).map(([title]) => title),
    [
      'How a release is verified',
      'Versions and releases (3)',
      'Deployments (8)',
      'How a release is verified',
      'Versions and releases (2)',
      'Deployments (7)',
      'Images (0)',
    ]
  );

  // Without storage, a fold the reader shut stays shut as the page refreshes, and its rows are kept up to date.
  toggleFold(boardJobs, false);
  toggleFold(piUpload, false);
  page({ ...world, firmwareDeployments: newestFirst(boardJob, 9), now: NOW + 30_000, into: box });
  const again = folds(main);
  assert.ok(
    [boardUpload, boardHistory, boardJobs, piUpload, piHistory, piJobs].every((el, index) => again[index] === el),
    'the same folds, brought up to date'
  );
  assert.deepEqual(
    read(box).map(([, open]) => open),
    [true, true, false, false, true, true, true]
  );
  assert.equal(textOf(boardJobs.children[0]), 'Deployments (9)');
  assert.equal(all(boardJobs, 'li.deployment-row').length, 9);
  // And opened afresh, the page has them all open: nothing was kept.
  assert.ok(read(page(world).box).every(([, open]) => open));

  // In a browser that keeps them, what the reader shut is kept for the page by name, and only while it differs
  // from how the page opens; opened afresh, the page has it shut.
  const kept = new Map();
  withStorage(kept, () => {
    const first = page(world).box;
    const [, , jobs, , history] = folds(first);
    toggleFold(jobs, false);
    toggleFold(history, false);
    assert.deepEqual([...kept].sort(), [
      ['cranium.fold.firmware.board-firmware-deployments', 'shut'],
      ['cranium.fold.firmware.pi-os-history', 'shut'],
    ]);
    assert.deepEqual(
      read(page(world).box).map(([, open]) => open),
      [true, true, false, true, false, true, true]
    );
    // Opened again, the board's deployments are as the page opens, and nothing is kept for them.
    toggleFold(jobs, true);
    assert.deepEqual([...kept], [['cranium.fold.firmware.pi-os-history', 'shut']]);
    // A shut upload stands open while a file is in hand, so that the upload is never out of sight.
    kept.set('cranium.fold.firmware.board-firmware-upload', 'shut');
    kept.set('cranium.fold.firmware.pi-os-upload', 'shut');
    assert.deepEqual(
      read(page(world).box)
        .filter(([title]) => title === 'Upload, verify, deploy')
        .map(([, open]) => open),
      [false, false]
    );
    const busy = page({
      ...world,
      overrides: {
        upload: { stage: 'reading', over: false, name: 'zephyr.signed.bin' },
        piOsFile: {
          stage: 'sending',
          file: { name: 'cranium-os-1.3.0-from-1.2.1.update', size: 10240 },
          head: { version: '1.3.0', from: '1.2.1', manifest: '{}', signature: 'ab'.repeat(64) },
          sha256: 'e'.repeat(64),
          notes: '',
          sent: 0.5,
          error: null,
          update: null,
        },
      },
    }).box;
    assert.deepEqual(
      read(busy)
        .filter(([title]) => title === 'Upload, verify, deploy')
        .map(([, open]) => open),
      [true, true]
    );
    // What the reader does to it meanwhile is not kept: once the file is let go, their choice stands again.
    toggleFold(folds(busy)[0], false);
    assert.equal(kept.get('cranium.fold.firmware.board-firmware-upload'), 'shut');
    toggleFold(folds(busy)[0], true);
    assert.equal(kept.get('cranium.fold.firmware.board-firmware-upload'), 'shut');
    // A release being built from its images holds the Pi OS upload open as well.
    const building = page({
      ...world,
      overrides: {
        piOsUpload: {
          stage: 'sending',
          version: '1.5.0',
          boot: { name: 'boot.img', size: 256 * 1024 ** 2 },
          root: { name: 'root.img', size: 4 * 1024 ** 3 },
          notes: '',
          sent: 0.3,
          error: null,
          update: null,
        },
      },
    }).box;
    assert.deepEqual(
      read(building)
        .filter(([title]) => title === 'Upload, verify, deploy')
        .map(([, open]) => open),
      [false, true]
    );
    // The versions and releases of a kind whose search or filters are set stand open, as an address with filters
    // asks; the other kind's stay as the reader left them.
    kept.set('cranium.fold.firmware.board-firmware-history', 'shut');
    const filtered = page({ ...world, filters: { firmware: { q: '', status: '' }, 'firmware.pi': { q: '1.3' } } }).box;
    assert.deepEqual(
      all(filtered, 'details.firmware-history').map((el) => el.hasAttribute('open')),
      [false, true]
    );
    assert.deepEqual(
      all(page({ ...world, filters: { firmware: { q: '', status: 'revoked' } } }).box, 'details.firmware-history').map(
        (el) => el.hasAttribute('open')
      ),
      [true, false]
    );
  });
  // A browser that keeps nothing, and throws when asked: the page opens with every fold open, and a fold still
  // opens and shuts.
  withStorage(
    new Map(),
    () => {
      const blocked = page(world).box;
      assert.ok(read(blocked).every(([, open]) => open));
      const [first] = folds(blocked);
      toggleFold(first, false);
      page({ ...world, into: blocked });
      assert.equal(first.hasAttribute('open'), false);
    },
    { blocked: true }
  );
});

test('the Deployments page has the two parts of the Firmware page, each with its deployments in the same form', () => {
  const underWay = piJob(9, {
    status: 'IN_PROGRESS',
    note: 'To the bench.',
    things: [A, B],
    counts: counts({ inProgress: 1, queued: 1 }),
    executions: [
      { thing: A, status: 'IN_PROGRESS', step: 'fetched', progress: null, read: 4800, total: 10240 },
      { thing: B, status: 'QUEUED', step: null },
    ],
  });
  const world = {
    view: views.deploymentsView,
    route: { view: 'deployments' },
    firmwareReleases: [release('1.20.0+0')],
    firmwareDeployments: [boardJob(8, { status: 'IN_PROGRESS', counts: counts({ queued: 1 }) }), boardJob(3)],
    deployments: [underWay, piJob(2)],
    devices: [
      { ...board(A, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
      { ...board(B, '1.20.0+0', card(os('1.2.1'))), online: false, lastSeen: at(900_000) },
    ],
    overrides: { updates: loaded({ updates: [], cursor: null }) },
  };
  const { box } = page(world);
  const main = box.children[0];
  // The two titles of the Firmware page, in its order, each with what its deployments are.
  const titles = all(main, 'h2.part-title');
  assert.deepEqual(
    titles.map((title) => [title.getAttribute('id'), textOf(title)]),
    [
      ['board-firmware', 'Board firmware (nRF)'],
      ['pi-os', 'Raspberry Pi OS'],
    ]
  );
  const at0 = (el) => main.children.indexOf(el);
  for (const title of titles) assert.equal(main.children[at0(title) + 1].className, 'card-lede');
  // Under each title the same things in the same order: the fold of its deployments, and in it its heading, the
  // boards by how each went, the search bar, and the rows in their card.
  const part = (title, next) =>
    main.children.slice(at0(title) + 2, next ? at0(next) : undefined).map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(part(titles[0], titles[1]), ['details.ui-fold']);
  assert.deepEqual(part(titles[1]), part(titles[0], titles[1]));
  const inPart = (index) => main.children[at0(titles[index]) + 2].children;
  const [boardPart, piPart] = [inPart(0), inPart(1)];
  assert.deepEqual(
    boardPart.map((el) => `${el.localName}.${el.className}`),
    [
      'summary.ui-fold-head',
      'section.deployments-panel jobs-panel',
      'section.ui-filter-bar filter-bar has-controls',
      'section.ui-card card is-flush',
    ]
  );
  assert.deepEqual(
    piPart.map((el) => `${el.localName}.${el.className}`),
    boardPart.map((el) => `${el.localName}.${el.className}`)
  );
  assert.deepEqual([textOf(boardPart[0]), textOf(piPart[0])], ['Deployments (2)', 'Deployments (2)']);
  // The figures: the same panel, each of its own kind's boards.
  assert.deepEqual(
    [boardPart[1], piPart[1]].map((panel) => panel.getAttribute('aria-label')),
    ['Board firmware deployments at a glance', 'Pi OS deployments at a glance']
  );
  assert.deepEqual(
    [boardPart[1], piPart[1]].map((panel) => all(panel, 'div.stat').map((stat) => textOf(stat))),
    [
      ['Deployments 2 sent to boards', 'Under way 1 deployments'],
      ['Deployments 2 sent to boards', 'Under way 1 deployments'],
    ]
  );
  assert.match(textOf(piPart[1]), /updating · 46%/);
  // The search bar: the same bar, the Pi's with its own name; and the same row, each leading to its own page.
  assert.deepEqual(shape(piPart[2]), shape(boardPart[2]));
  assert.deepEqual(
    [boardPart[2], piPart[2]].map((bar) => [bar.getAttribute('aria-label'), textOf(one(bar, 'p.filter-count'))]),
    [
      ['Search and filter deployments', '2 shown'],
      ['Search and filter Pi OS deployments', '2 shown'],
    ]
  );
  const rows = (item) => all(item, 'li.deployment-row');
  assert.deepEqual(
    [boardPart[3], piPart[3]].map((item) => rows(item).map((row) => row.className)),
    [
      ['row deployment-row', 'row deployment-row'],
      ['row deployment-row pi-os-deployment', 'row deployment-row pi-os-deployment'],
    ]
  );
  assert.deepEqual(
    [boardPart[3], piPart[3]].map((item) => rows(item).map((row) => one(row, 'a.cover-link').getAttribute('href'))),
    [
      [
        '#/deployments/cranium-1-20-8-b0-20261129T110800Z-0a0a',
        '#/deployments/cranium-1-20-3-b0-20261129T110300Z-0a0a',
      ],
      ['#/deployments/pi-os-1-3-9-20261129T110900Z-beef', '#/deployments/pi-os-1-3-2-20261129T110200Z-beef'],
    ]
  );
  // At the top of the page, the deployments under way are of both kinds; and the page says where each kind starts.
  const top = one(main, 'section.updates-panel');
  assert.match(textOf(top), /Deployments under way 2 of 4 deployments/);
  assert.match(
    textOf(one(main, 'details.page-how')),
    /New deployment offers a release of board firmware\. A deployment of the Raspberry Pi’s OS starts from its release on the Firmware page, and goes to boards whose Pi can take it\.$/
  );

  // The Pi's list has filters of its own, beside the page's: each bar narrows its own list.
  const versions = (drawn) => {
    const [first, second] = all(drawn, 'section.is-flush');
    return [first, second].map((item) => rows(item).map((row) => textOf(one(row, 'a.cover-link'))));
  };
  assert.deepEqual(versions(box), [
    ['1.20.8+0', '1.20.3+0'],
    ['1.3.9', '1.3.2'],
  ]);
  const filtered = (filters) => versions(page({ ...world, filters }).box);
  assert.deepEqual(filtered({ deployments: { q: '', status: '' }, 'deployments.pi': { q: '', status: 'ended' } }), [
    ['1.20.8+0', '1.20.3+0'],
    ['1.3.2'],
  ]);
  assert.deepEqual(
    filtered({ deployments: { q: '', status: 'underway' }, 'deployments.pi': { q: 'bench', status: '' } }),
    [['1.20.8+0'], ['1.3.9']]
  );
  // By a board's name too, as the board firmware's are.
  assert.deepEqual(filtered({ deployments: { q: '', status: '' }, 'deployments.pi': { q: B, status: '' } })[1], [
    '1.3.9',
  ]);
  const noPi = page({
    ...world,
    filters: { deployments: { q: '', status: '' }, 'deployments.pi': { q: 'no such', status: '' } },
  });
  assert.match(textOf(noPi.box), /No Pi OS deployments match\./);
  one(noPi.box, 'button', 'Clear the search and filters').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    noPi.calls.filter(([name]) => name === 'clearFilters'),
    [['clearFilters', 'deployments', 'pi']]
  );

  // With no deployment of a kind, its part says so; a release manager is told where a Pi OS deployment starts.
  const bare = page({ ...world, firmwareDeployments: [], deployments: [] }).box;
  assert.equal(all(bare, 'h2.part-title').length, 2);
  assert.deepEqual(
    all(bare, 'p.empty-title').map((el) => textOf(el)),
    ['No deployments yet.', 'No Pi OS deployments yet.']
  );
  assert.match(textOf(bare), /Deploy a Pi OS release from the Firmware page; its deployment then appears here\./);
  assert.match(
    textOf(page({ ...world, firmwareDeployments: [], deployments: [], canWrite: false }).box),
    /When a release manager deploys a Pi OS release, it appears here\./
  );
  // Until the Pi OS deployments have been read, their part says that it is loading; a failed read says so there.
  const unread = { value: null, error: null, loadedAt: 0, loading: true };
  const loading = page({ ...world, overrides: { ...world.overrides, piOs: unread } }).box;
  assert.equal(all(loading, 'h2.part-title').length, 2);
  assert.equal(all(loading, 'li.deployment-row').length, 2);
  assert.match(textOf(loading), /Loading deployments…/);
  const failed = page({
    ...world,
    overrides: {
      ...world.overrides,
      piOs: { ...unread, loading: false, error: { message: 'No connection.', status: 0 } },
    },
  }).box;
  assert.match(textOf(failed), /Could not load the Pi OS deployments\. No connection\./);
  assert.equal(all(failed, 'li.deployment-row').length, 2);

  // A console that has no Pi OS state has one list, as it always had, and no titles of parts.
  const one0 = page({ ...world, overrides: { ...world.overrides, piOs: undefined } }).box;
  assert.equal(all(one0, 'h2.part-title').length, 0);
  assert.equal(all(one0, 'li.deployment-row').length, 2);
  assert.equal(one(one0, 'section.jobs-panel').getAttribute('aria-label'), 'All deployments at a glance');
  assert.doesNotMatch(textOf(one(one0, 'details.page-how')), /Raspberry Pi/);
});

test('the Deployments page folds every update and each kind of deployment, open while a list is searched', () => {
  const told = (index) =>
    core.readUpdate({
      id: `bluetooth:${A}:${index}:1.20.0+0:1.20.1+0`,
      thing: A,
      from: '1.20.0+0',
      to: '1.20.1+0',
      how: 'bluetooth',
      who: { sub: 's', email: 'manager@example.invalid', name: 'Manager' },
      outcome: 'kept',
      startedAt: at(index * 60_000 + 30_000),
      endedAt: at(index * 60_000),
    });
  const updates = (cursor = null) => ({ updates: loaded({ updates: [told(1), told(2)], cursor }) });
  const world = {
    view: views.deploymentsView,
    route: { view: 'deployments' },
    firmwareReleases: [release('1.20.0+0')],
    firmwareDeployments: newestFirst(boardJob, 3),
    deployments: newestFirst(piJob, 2),
    overrides: updates(),
  };
  const folds = (box) => all(box, 'details.ui-fold');
  const read = (box) => folds(box).map((el) => [textOf(el.children[0]), el.hasAttribute('open')]);
  const opened = (box) => folds(box).map((el) => el.hasAttribute('open'));
  // Every update, then each kind's deployments under its own title: open when the page opens, each named with how
  // many it holds.
  const { box } = page(world);
  assert.deepEqual(read(box), [
    ['Every update, newest first (2)', true],
    ['Deployments (3)', true],
    ['Deployments (2)', true],
  ]);
  const main = box.children[0];
  const [every, boardJobs, piJobs] = folds(main);
  const titles = all(main, 'h2.part-title').map((el) => main.children.indexOf(el));
  assert.ok(main.children.indexOf(every) < titles[0]);
  assert.deepEqual(
    [boardJobs, piJobs].map((el) => main.children.indexOf(el)),
    [titles[0] + 2, titles[1] + 2]
  );
  assert.equal(all(every, 'li.update-row').length, 2);
  assert.deepEqual(
    [boardJobs, piJobs].map((el) => all(el, 'li.deployment-row').length),
    [3, 2]
  );
  // Where the server has older updates that it did not send, the count says so.
  const cut = folds(page({ ...world, overrides: updates('older') }).box)[0];
  assert.equal(textOf(cut.children[0]), 'Every update, newest first (2+)');
  assert.match(textOf(cut), /The newest 2 are shown\./);

  // Without storage, a fold the reader shut stays shut as the page refreshes.
  toggleFold(every, false);
  page({ ...world, now: NOW + 30_000, into: box });
  assert.deepEqual(opened(box), [false, true, true]);

  // In a browser that keeps them, what the reader shut is shut on the next visit, unless that list's search or
  // filters are set, as an address with filters asks: that one stands open, and the others stay shut.
  const kept = new Map();
  withStorage(kept, () => {
    for (const el of folds(page(world).box)) toggleFold(el, false);
    assert.deepEqual([...kept].sort(), [
      ['cranium.fold.deployments.board-firmware-deployments', 'shut'],
      ['cranium.fold.deployments.every-update', 'shut'],
      ['cranium.fold.deployments.pi-os-deployments', 'shut'],
    ]);
    assert.deepEqual(opened(page(world).box), [false, false, false]);
    const filtered = (filters) => opened(page({ ...world, filters }).box);
    assert.deepEqual(filtered({ deployments: { q: '', status: '' }, 'deployments.pi': { q: '', status: 'ended' } }), [
      false,
      false,
      true,
    ]);
    assert.deepEqual(filtered({ deployments: { q: '', status: 'underway' } }), [false, true, false]);
    assert.deepEqual(filtered({ deployments: { q: '1.20.3', status: '' } }), [false, true, false]);
    // A console without the Raspberry Pi's OS has one list of deployments, the board firmware's, in the same fold.
    const single = { ...world, overrides: { ...updates(), piOs: undefined } };
    assert.deepEqual(read(page(single).box), [
      ['Every update, newest first (2)', false],
      ['Deployments (3)', false],
    ]);
    assert.deepEqual(opened(page({ ...single, filters: { deployments: { q: 'bench', status: '' } } }).box), [
      false,
      true,
    ]);
    const none = page({ ...single, firmwareDeployments: [] }).box;
    assert.equal(textOf(folds(none)[1].children[0]), 'Deployments (0)');
    assert.match(textOf(folds(none)[1]), /No deployments yet\./);
  });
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

test('a Pi OS deployment is a row that opens its page, where each board has its card, and it is cancelled there', () => {
  const deployment = {
    id: 'pi-os-1-3-0-20261129T110000Z-beef',
    version: '1.3.0',
    status: 'IN_PROGRESS',
    createdAt: at(3_600_000),
    createdBy: { sub: 's', email: 'manager@example.invalid' },
    note: 'To the two boards on the bench.',
    things: [A, B],
    counts: counts({ inProgress: 1, failed: 1 }),
    executions: [
      { thing: A, status: 'IN_PROGRESS', step: 'fetched', progress: null, read: 4800, total: 10240 },
      { thing: B, status: 'FAILED', step: 'result', reason: 'refused', piReason: '1.3.0 is not newer than the runn' },
    ],
  };
  const devices = [
    { ...board(A, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
    { ...board(B, '1.20.0+0', card(os('1.3.0'))), online: false, lastSeen: at(900_000) },
  ];
  // In the list: how it stands, who started it, and the boards by how each went. Nothing of one board.
  const listed = page({ deployments: [deployment], devices });
  const row = one(listed.box, 'li.pi-os-deployment');
  assert.equal(row.className, 'row deployment-row pi-os-deployment');
  const link = one(row, 'a.cover-link');
  assert.equal(link.getAttribute('href'), `#/deployments/${deployment.id}`);
  assert.equal(textOf(link), '1.3.0');
  assert.equal(textOf(one(row, 'span.badge')), 'Updating');
  assert.equal(textOf(one(row, 'p.release-notes')), 'To the two boards on the bench.');
  assert.equal(textOf(one(row, 'p.row-note.dotted')), 'Started 1 h ago by manager@example.invalid 2 boards');
  assert.equal(one(row, 'div.segments').getAttribute('aria-label'), 'Boards: 1 updating, 1 failed.');
  assert.deepEqual(
    all(one(row, 'ul.counts'), 'li.status').map((el) => textOf(el)),
    ['1 updating · 46%', '1 failed']
  );
  assert.equal(all(row, 'button').length, 0, 'it is cancelled on its page, as a firmware deployment is');
  assert.equal(all(row, 'ol.steps').length, 0);

  // Its page: the head of a firmware deployment's page, the boards counted, and a card for each board.
  const { box, calls } = deploymentPage(deployment, { devices });
  assert.equal(one(box, 'a.back').getAttribute('href'), '#/firmware');
  assert.equal(textOf(one(box, 'h1.page-title')), 'Deployment of Pi OS 1.3.0 Updating');
  assert.equal(textOf(one(box, 'p.page-lede')), 'To the two boards on the bench.');
  assert.match(
    textOf(one(box, 'div.page-meta')),
    /^Started .* · 1 h ago by manager@example\.invalid pi-os-1-3-0-20261129T110000Z-beef$/
  );
  assert.equal(
    one(one(box, 'div.deployment-summary'), 'div.segments').getAttribute('aria-label'),
    'Boards: 1 updating, 1 failed.'
  );
  const cards = all(box, 'article.execution');
  assert.deepEqual(
    cards.map((item) => item.className),
    // Of two boards, the one at work keeps the whole panel, and the one that was turned down takes a line.
    ['ui-card card execution is-live', 'ui-card card execution is-warn is-compact']
  );
  assert.equal(textOf(one(cards[0], 'span.badge')), 'Online');
  assert.equal(textOf(one(cards[0], 'p.execution-title')), 'Pi reading 46%');
  assert.equal(textOf(one(cards[0], 'p.execution-text')), 'Its Pi has read 5 KiB of 10 KiB.');
  assert.equal(one(cards[0], 'div.meter').getAttribute('aria-valuenow'), '46');
  assert.equal(textOf(one(cards[0], 'p.execution-figure')), '46%');
  assert.equal(textOf(one(cards[1], 'span.badge')), 'Offline');
  assert.equal(textOf(one(cards[1], 'p.execution-title')), 'Refused by its Pi');
  // The way back over its steps, as when a board declines its own firmware: from where it stopped, of six steps.
  const back = one(cards[1], 'div.return-path');
  assert.equal(back.className, 'return-path is-warn is-short');
  assert.deepEqual([back.custom.get('--at'), back.custom.get('--steps')], ['2', '6']);
  assert.equal(textOf(one(back, 'p.return-label')), 'Its Pi kept the slot it ran');
  assert.equal(all(cards[0], 'div.return-path').length, 0, 'none while a board is at work');
  assert.equal(textOf(one(cards[1], 'p.execution-text')), 'Its Pi refused it (“1.3.0 is not newer than the runn”).');
  assert.match(
    textOf(one(cards[1], 'section.moments')),
    /Its Pi last reported 1\.3\.0, slot aBoard last seen 15 min ago$/
  );
  one(box, 'button', 'Cancel deployment').dispatchEvent({ type: 'click' });
  assert.deepEqual(
    calls.filter(([name]) => name === 'openPiOsCancel').map(([, value]) => value.id),
    [deployment.id]
  );

  // A viewer reads it and cancels nothing; and once it is over there is nothing to cancel.
  const viewed = deploymentPage(deployment, { devices, canWrite: false });
  assert.equal(
    all(viewed.box, 'button').some((el) => /Cancel/.test(textOf(el))),
    false
  );
  const over = {
    ...deployment,
    status: 'COMPLETED',
    completedAt: at(60_000),
    counts: counts({ succeeded: 1, failed: 1 }),
    executions: [{ thing: A, status: 'SUCCEEDED', piVersion: '1.3.0' }, deployment.executions[1]],
  };
  const ended = deploymentPage(over, { devices });
  assert.equal(
    all(ended.box, 'button').some((el) => /Cancel/.test(textOf(el))),
    false
  );
  assert.equal(textOf(one(ended.box, 'h1.page-title')), 'Deployment of Pi OS 1.3.0 Partly succeeded');
  assert.match(textOf(one(ended.box, 'div.page-meta')), /, finished .* · 1 min ago/);
  assert.equal(
    textOf(one(all(ended.box, 'article.execution')[0], 'p.execution-text')),
    'Its Pi runs 1.3.0, kept after its trial.'
  );
  // An address that names no deployment of the list says so, and leads back.
  const route = { view: 'pi-os-deployment', id: 'pi-os-9-9-9-20261129T110000Z-0000' };
  const gone = page({ view: views.piOsDeploymentView, route, piOsDeploymentRead: route.id });
  assert.match(textOf(gone.box), /There is no Pi OS deployment with this address among the newest\./);
  assert.equal(one(gone.box, 'a.btn').getAttribute('href'), '#/firmware');
  // Until the list has been read for this address, the one the page was opened with may only be behind.
  const unread = page({ view: views.piOsDeploymentView, route });
  assert.doesNotMatch(textOf(unread.box), /There is no Pi OS deployment/);
  assert.match(textOf(unread.box), /Loading the deployment…/);
  assert.equal(textOf(one(unread.box, 'h1.page-title')), 'Deployment of Pi OS 9.9.9');
});

test('a Pi OS deployment has an address, as a firmware deployment has, and the update history leads to it', () => {
  const id = 'pi-os-1-3-0-20261130T052725Z-446d';
  assert.deepEqual(core.parseRoute(`#/deployments/${id}`), { view: 'pi-os-deployment', id });
  assert.equal(core.routeHash({ view: 'pi-os-deployment', id }), `#/deployments/${id}`);
  assert.equal(core.deploymentHref(id), `#/deployments/${id}`);
  assert.equal(
    core.isPiOsDeploymentId('pi-2026-11-24-1-20261124T110000Z-beef'),
    false,
    'a Pi image deployment has none'
  );
  assert.equal(core.parseRoute('#/deployments/pi-os-'), null);
  assert.equal(core.parseRoute('#/deployments/pi-os-a_b'), null);
  // A firmware deployment's address is its own still.
  const firmware = 'cranium-1-2-3-b5-20261010T115400Z-0a0a';
  assert.deepEqual(core.parseRoute(`#/deployments/${firmware}`), { view: 'deployment', id: firmware });
});

/** The model of the deploy dialog, as app.js makes it (openPiOsDeploy), at a step. */
function deployModel(changes = {}) {
  const calls = [];
  // A handler is also handed the event that set it off; that is left out.
  const note =
    (name) =>
    (...args) =>
      calls.push([name, ...args.filter((value) => !(value?.type && value.currentTarget))]);
  return {
    calls,
    step: 1,
    update: update(),
    updates: [update(), update({ version: '2.0.0', from: null, notes: '' })],
    boards: [
      { ...board(A, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
      { ...board(B, '1.20.0+0', card(os('1.1.0'))), online: true, lastSeen: at(20_000) },
      { ...board(C, '1.20.0+0', card(null)), online: false, lastSeen: at(900_000) },
    ],
    chosen: new Set([A]),
    note: '',
    sending: false,
    error: null,
    close: note('close'),
    signIn: note('signIn'),
    submit: note('submit'),
    choose: note('choose'),
    next: note('next'),
    back: note('back'),
    toggle: note('toggle'),
    toggleAll: note('toggleAll'),
    setNote: note('setNote'),
    ...changes,
  };
}

const dialogCtx = (devices = []) => ({ state: { now: NOW, devices: loaded({ devices }) }, actions: {} });

test('the deploy dialog has the steps of a firmware deployment, and ticks only the boards that take the release', () => {
  // Opened from a release: at the boards, with the release behind it as done.
  const model = deployModel();
  const box = draw(views.piOsDeployDialog(model, dialogCtx([...model.boards, board(D, '1.20.0+0')])));
  assert.equal(textOf(one(box, 'h2.dialog-title')), 'New Pi OS deployment');
  assert.deepEqual(
    all(one(box, 'ol.wizard-steps'), 'li').map((el) => [textOf(el), el.className]),
    [
      ['Release (done)', 'is-done'],
      ['2Boards', 'is-current'],
      ['3Review', ''],
    ]
  );
  assert.equal(textOf(one(box, 'legend')), 'Which boards get Pi OS 1.3.0?');
  assert.match(
    textOf(one(box, 'p.choice-hint')),
    /^For boards with a Raspberry Pi only: 1 board without one is not offered it\.$/
  );
  const boxes = all(box, 'input').filter((el) => el.getAttribute('type') === 'checkbox');
  assert.equal(boxes.length, 3);
  assert.deepEqual(
    boxes.map((el) => [el.checked, el.disabled]),
    [
      [true, false],
      [false, true],
      [false, true],
    ]
  );
  const choices = all(box, 'label.choice').map((el) => textOf(el));
  assert.equal(choices[0], `${A} Online Pi OS 1.2.1, slot a`);
  assert.match(choices[1], /Pi OS 1\.1\.0, slot aIts Pi runs 1\.1\.0; this delta starts from 1\.2\.1\.$/);
  assert.match(
    choices[2],
    /Offline Its Pi has not said what it runs · last seen 15 min agoIts Pi has not said what it runs yet\.$/
  );
  // Why a board cannot take it stands where a firmware deployment says that a board is busy.
  assert.equal(all(box, 'span.choice-warning').length, 2);
  assert.deepEqual(
    all(one(box, 'footer'), 'button').map((el) => textOf(el)),
    ['Cancel', 'Back', 'Next']
  );
  one(one(box, 'footer'), 'button', 'Next').dispatchEvent({ type: 'click' });
  one(box, 'form').dispatchEvent({ type: 'submit' });
  boxes[0].dispatchEvent({ type: 'change' });
  one(one(box, 'footer'), 'button', 'Back').dispatchEvent({ type: 'click' });
  assert.deepEqual(model.calls, [['next'], ['toggle', A], ['back']]);

  // No board ticked: Next says why it cannot be used.
  const none = draw(views.piOsDeployDialog(deployModel({ chosen: new Set() }), dialogCtx()));
  assert.equal(textOf(one(none, 'span.dialog-hint')), 'Choose at least one board.');
  assert.equal(one(one(none, 'footer'), 'button', 'Next').disabled, true);
  const nobody = draw(views.piOsDeployDialog(deployModel({ boards: [], chosen: new Set() }), dialogCtx()));
  assert.match(textOf(nobody), /No board reports a Raspberry Pi\./);
});

test('a board with an update that is not over cannot be ticked, in the words of a firmware deployment', () => {
  const underWay = 'pi-os-1-2-9-20261129T100000Z-cafe';
  const firmwareJob = 'cranium-1-20-1-b0-20261129T100000Z-0a0a';
  const boards = [
    { ...board(A, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
    { ...board(B, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
    { ...board(C, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
  ];
  const model = deployModel({
    boards,
    chosen: new Set([A, B, C]),
    busy: new Map([
      [B, { deployment: underWay, version: '1.2.9', kind: 'Pi OS ' }],
      [C, { deployment: firmwareJob, version: '1.20.1+0', kind: null }],
    ]),
  });
  const box = draw(views.piOsDeployDialog(model, dialogCtx(boards)));
  const boxes = all(box, 'input').filter((el) => el.getAttribute('type') === 'checkbox');
  assert.deepEqual(
    boxes.map((el) => [el.checked, el.disabled]),
    [
      [true, false],
      [false, true],
      [false, true],
    ]
  );
  const warnings = all(box, 'span.choice-warning');
  assert.deepEqual(
    warnings.map((el) => textOf(el)),
    [
      'Has an unfinished update to Pi OS 1.2.9. Finish or cancel that deployment first.',
      'Has an unfinished update to 1.20.1+0. Finish or cancel that deployment first.',
    ]
  );
  assert.deepEqual(
    warnings.map((el) => one(el, 'a').getAttribute('href')),
    [`#/deployments/${underWay}`, `#/deployments/${firmwareJob}`]
  );
  // Select all counts the one board that is free, and so is not offered.
  assert.equal(
    all(box, 'button').some((el) => /^Select all|^Clear the selection/.test(textOf(el))),
    false
  );
  // The review and the button count only the board that goes.
  const review = draw(views.piOsDeployDialog({ ...model, step: 2 }, dialogCtx(boards)));
  assert.equal(textOf(one(review, 'button.is-primary')), 'Deploy to 1 board');

  // What the server says when it refuses busy boards: where each is held up, under its sentence.
  const refused = new core.ApiError(
    409,
    'device_busy',
    '2 boards have an unfinished update. Wait for it or cancel it first.',
    {
      requestId: 'req-1',
      details: [
        { thing: B, deployment: underWay },
        { thing: C, deployment: firmwareJob },
      ],
    }
  );
  assert.deepEqual(core.busyBoards(refused), [
    { thing: B, deployment: underWay },
    { thing: C, deployment: firmwareJob },
  ]);
  const told = one(draw(views.piOsDeployDialog({ ...model, error: refused }, dialogCtx(boards))), 'div.dialog-error');
  assert.match(textOf(told), /^The deployment was not started\. 2 boards have an unfinished update\./);
  assert.deepEqual(
    all(one(told, 'ul.notice-more'), 'li').map((el) => [textOf(el), one(el, 'a').getAttribute('href')]),
    [
      [`${B}: the deployment of Pi OS 1.2.9`, `#/deployments/${underWay}`],
      [`${C}: the deployment of 1.20.1+0`, `#/deployments/${firmwareJob}`],
    ]
  );
});

test('its first step chooses among the releases that can be deployed, and its last says what will happen', () => {
  const first = deployModel({ step: 0 });
  const box = draw(views.piOsDeployDialog(first, dialogCtx()));
  assert.equal(textOf(one(box, 'legend')), 'Which release?');
  const radios = all(box, 'input').filter((el) => el.getAttribute('type') === 'radio');
  assert.deepEqual(
    radios.map((el) => el.checked),
    [true, false]
  );
  assert.deepEqual(
    all(box, 'label.choice').map((el) => textOf(el)),
    [
      '1.3.0 · Delta from 1.2.110 KiB · uploaded 1 min ago by manager@example.invalidtryboot demo',
      '2.0.0 · Full image10 KiB · uploaded 1 min ago by manager@example.invalid',
    ]
  );
  radios[1].dispatchEvent({ type: 'change' });
  assert.deepEqual(first.calls, [['choose', '2.0.0']]);
  assert.deepEqual(
    all(one(box, 'footer'), 'button').map((el) => textOf(el)),
    ['Cancel', 'Next']
  );

  const last = deployModel({ step: 2 });
  const review = draw(views.piOsDeployDialog(last, dialogCtx()));
  const facts = Object.fromEntries(
    all(review, 'div.fact').map((fact) => [textOf(one(fact, 'dt')), textOf(one(fact, 'dd'))])
  );
  assert.equal(facts.Release, `1.3.0 Delta from 1.2.1 · 10 KiB · SHA-256 ${'e'.repeat(12)}…`);
  assert.equal(facts.Boards, `${A} Online`);
  assert.equal(textOf(one(review, 'span.field-label')), 'Note (optional, shown with the deployment)');
  assert.equal(textOf(one(review, 'p.callout-title')), 'What happens when you deploy');
  assert.deepEqual(
    all(one(review, 'ul.consequences'), 'li').map((el) => textOf(el)),
    [
      'Each board gets Pi OS 1.3.0 and offers it to its Pi.',
      'The Pi checks the signature, writes its spare slot and restarts into it once on trial, when no audio is playing.',
      'It keeps the new slot only if the board answers its health check, and otherwise starts the old one again.',
      'It stays open until a board acts on it or the deployment is cancelled.',
    ]
  );
  assert.deepEqual(
    all(one(review, 'footer'), 'button').map((el) => textOf(el)),
    ['Cancel', 'Back', 'Deploy to 1 board']
  );
  one(review, 'form').dispatchEvent({ type: 'submit' });
  assert.deepEqual(last.calls, [['submit']]);
  // What the server said to a deployment it refused stands above the buttons, in the words of a firmware one.
  const refused = draw(
    views.piOsDeployDialog(
      deployModel({ step: 2, error: new core.ApiError(409, 'pi_os_not_active', 'Pi OS update 1.3.0 is refused.', {}) }),
      dialogCtx()
    )
  );
  assert.match(
    textOf(one(refused, 'div.dialog-error')),
    /^The deployment was not started\. Pi OS update 1\.3\.0 is refused\./
  );
  // A release the console built goes to each Pi as the package from what it runs.
  const built = draw(
    views.piOsDeployDialog(
      deployModel({
        step: 2,
        update: update({
          version: '1.8.0',
          from: null,
          size: null,
          sha256: '',
          variants: [
            { from: null, size: 4096, sha256: 'a'.repeat(64) },
            { from: '1.2.1', size: 512, sha256: 'b'.repeat(64) },
          ],
        }),
      }),
      dialogCtx()
    )
  );
  assert.match(textOf(built), /1 delta \+ full package · 4 KiB · SHA-256 aaaaaaaaaaaa…/);
  assert.match(
    textOf(built),
    /Each Pi gets the delta from the release it runs where this release has one, and otherwise the full package\./
  );
});

test('cancelling a Pi OS deployment is the dialog of a firmware deployment, with what the boards and their Pis do', () => {
  const deployment = {
    id: 'pi-os-1-3-0-20261129T110000Z-beef',
    version: '1.3.0',
    status: 'IN_PROGRESS',
    executions: [
      { thing: A, status: 'IN_PROGRESS' },
      { thing: B, status: 'QUEUED' },
      { thing: C, status: 'SUCCEEDED' },
    ],
  };
  const calls = [];
  const model = {
    deployment,
    force: false,
    sending: false,
    error: null,
    close() {},
    signIn() {},
    setForce: (force) => calls.push(['setForce', force]),
    submit: (force) => calls.push(['submit', force]),
  };
  const box = draw(views.piOsCancelDialog(model));
  assert.equal(textOf(one(box, 'h2.dialog-title')), 'Cancel the deployment of Pi OS 1.3.0?');
  assert.match(
    textOf(box),
    /Right now 1 board is waiting and 1 board has started\. Boards that already finished are not affected\./
  );
  assert.deepEqual(
    all(box, 'label.choice').map((el) => textOf(el)),
    [
      'Withdraw the offerBoards that have not started are no longer offered it. A board at work carries on.',
      'Withdraw the offer and stop boards that have startedForced. A board at work stops at its next piece and ' +
        'reports nothing more; its Pi keeps its own image.',
    ]
  );
  assert.deepEqual(
    all(one(box, 'footer'), 'button').map((el) => textOf(el)),
    ['Keep the deployment', 'Cancel the deployment']
  );
  one(box, 'form').dispatchEvent({ type: 'submit' });
  assert.deepEqual(calls, [['submit', false]]);
  // The same shape as the firmware dialog for the same deployment: only the words differ.
  assert.deepEqual(shape(box), shape(draw(views.cancelDialog(model))));
  // Nothing left to cancel, once every board has ended.
  const over = draw(
    views.piOsCancelDialog({ ...model, deployment: { ...deployment, executions: [{ thing: C, status: 'SUCCEEDED' }] } })
  );
  assert.match(textOf(over), /Nothing is left to cancel\./);
  assert.equal(one(over, 'button.is-danger').disabled, true);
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
      completedAt: null,
      createdBy: null,
      note: '',
      counts: { queued: 0, inProgress: 0, succeeded: 0, failed: 0, rejected: 0, canceled: 0, timedOut: 0, removed: 0 },
      executions: [],
    }))
  );
  assert.equal(calls.length, 1);
});

// --- the demo's gaps (console 2.31.18) ---------------------------------------------------------------

test('each board of a Pi OS deployment shows its steps, as a firmware update does, with a bar while its Pi reads', () => {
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
  assert.equal(core.PI_OS_STAGE_ICONS.length, core.PI_OS_STAGES.length);

  const deployment = {
    id: 'pi-os-1-4-0-20261130T150000Z-c0de',
    version: '1.4.0',
    status: 'IN_PROGRESS',
    createdAt: at(120_000),
    createdBy: null,
    note: '',
    things: [A],
    counts: counts({ inProgress: 1 }),
    executions: [row({ step: 'fetched', read: 2560, total: 10240, lastUpdatedAt: at(5_000), secondsLeft: 600 })],
  };
  const { box } = deploymentPage(deployment);
  const item = one(box, 'article.execution');
  // The list of steps a firmware update has, with the Pi's own steps in it.
  const list = one(item, 'ol.steps');
  assert.equal(list.className, 'steps is-live');
  assert.equal(list.getAttribute('aria-label'), 'Steps of the Pi OS update');
  const steps = all(list, 'li.step');
  assert.deepEqual(
    steps.map((step) => textOf(one(step, 'span.step-label'))),
    ['Board has it', 'Offered to the Pi', 'Pi reading 25%', 'Pi writing its slot', 'On trial', 'Kept']
  );
  assert.deepEqual(
    steps.map((step) => step.className),
    [
      'step is-done',
      'step is-done',
      'step is-current has-progress',
      'step is-upcoming',
      'step is-upcoming',
      'step is-upcoming',
    ]
  );
  assert.deepEqual(
    steps.map((step) => textOf(one(step, 'span.step-state'))),
    ['done', 'done', 'in progress', 'not started', 'not started', 'not started']
  );
  assert.equal(steps[2].getAttribute('aria-current'), 'step');
  assert.equal(steps[2].custom.get('--progress'), '25%');
  const bars = all(item, 'div.meter');
  assert.equal(bars.length, 1, 'a bar while the Pi reads');
  assert.equal(bars[0].getAttribute('aria-label'), `Read by the Pi on ${A}`);
  // The time of day and how long ago, as a firmware update's moments are told (in the reader's own time zone).
  assert.match(
    textOf(one(item, 'section.moments')),
    /^What happened when Last heard from the board \d{1,2}:\d{2} [AP]M · 5 s agoTimes out in 10 min$/
  );
  // One board alone is not counted: there is no bar of boards over it.
  assert.equal(all(box, 'div.deployment-summary').length, 0);

  // A trial that was rolled back: the step it stopped at, and the way back from there.
  const rolled = deploymentPage({
    ...deployment,
    status: 'COMPLETED',
    counts: counts({ failed: 1 }),
    executions: [
      { thing: A, status: 'FAILED', step: 'result', reason: 'rolled_back', piReason: 'health check failed' },
    ],
  }).box;
  assert.deepEqual(
    all(one(rolled, 'ol.steps'), 'li.step').map((step) => step.className.replace(/^step /, '')),
    [
      'is-done is-on-return is-return-start',
      'is-done is-on-return',
      'is-done is-on-return',
      'is-done is-on-return',
      'is-failed is-on-return is-return-end',
      'is-skipped',
    ]
  );
  assert.equal(one(rolled, 'ol.steps').className, 'steps is-bad');
  assert.equal(textOf(one(rolled, 'p.return-label')), 'Its Pi went back to the slot it ran before');
  assert.equal(one(rolled, 'div.return-path').className, 'return-path is-bad');
});

test('where a board stands is told in the form of a firmware update: a tone, a mark, a title, a sentence', () => {
  const told = (row) => {
    const { tone, icon, title, text, progress, code, steps } = core.describePiOsExecution({ thing: A, ...row });
    return [tone, icon, title, text, progress, code, steps.map((step) => step.state[0]).join('')];
  };
  assert.deepEqual(told({ status: 'QUEUED' }), [
    'wait',
    'clock',
    'Waiting for the board',
    'The board has not taken the update yet.',
    null,
    null,
    'uuuuuu',
  ]);
  assert.deepEqual(told({ status: 'IN_PROGRESS', step: 'download', progress: 40 }), [
    'live',
    'download',
    'Downloading 40%',
    'The board is downloading the update, to offer it to its Pi.',
    40,
    null,
    'cuuuuu',
  ]);
  assert.deepEqual(told({ status: 'IN_PROGRESS', step: 'verify' }).slice(0, 3), [
    'live',
    'shield',
    'Checking the download',
  ]);
  assert.deepEqual(told({ status: 'IN_PROGRESS', step: 'offered', read: 0, total: 10240 }), [
    'live',
    'send',
    'Offered to the Pi',
    'Its Pi asks the board about once a minute.',
    null,
    null,
    'dcuuuu',
  ]);
  assert.deepEqual(told({ status: 'IN_PROGRESS', step: 'fetched', read: 10240, total: 10240 }), [
    'live',
    'chip',
    'Pi writing its slot',
    'Its Pi has all 10 KiB and is writing its spare slot (about 15 min), then restarts on trial.',
    null,
    null,
    'dddcuu',
  ]);
  assert.deepEqual(told({ status: 'IN_PROGRESS', step: 'applied' }), [
    'live',
    'pulse',
    'On trial',
    'Its Pi applied it and waits for its health check.',
    null,
    null,
    'ddddcu',
  ]);
  assert.deepEqual(told({ status: 'SUCCEEDED', piVersion: '1.3.0' }), [
    'good',
    'check-circle',
    'Kept',
    'Its Pi runs 1.3.0, kept after its trial.',
    null,
    null,
    'dddddd',
  ]);
  // Where it stopped is the step marked, and the steps after it were not reached.
  assert.deepEqual(told({ status: 'FAILED', step: 'result', reason: 'rolled_back', piReason: 'health check failed' }), [
    'bad',
    'undo',
    'Rolled back',
    'Its Pi rolled the trial back (“health check failed”).',
    null,
    null,
    'ddddfs',
  ]);
  assert.deepEqual(told({ status: 'REJECTED', step: 'result', reason: 'refused' }).slice(0, 4), [
    'warn',
    'ban',
    'Refused by its Pi',
    'Its Pi refused it.',
  ]);
  // A reason the console has no words for is shown as the board gave it.
  assert.deepEqual(told({ status: 'FAILED', step: 'download', reason: 'odd_reason' }).slice(2, 6), [
    'Failed',
    'The board gave a reason this console has no words for.',
    null,
    'odd_reason',
  ]);
  assert.deepEqual(told({ status: 'FAILED', step: null, reason: null }).slice(2, 4), ['Failed', 'No reason given.']);
  assert.deepEqual(told({ status: 'TIMED_OUT', step: 'offered' }), [
    'bad',
    'hourglass',
    'Ran out of time',
    'The update ran out of time.',
    null,
    null,
    'dfssss',
  ]);
  // Cancelled where it was, which is no failure; cancelled before the board said anything, nowhere.
  assert.deepEqual(told({ status: 'CANCELED', step: 'fetched', read: 10, total: 10240 }).slice(0, 3), [
    'idle',
    'stop',
    'Cancelled',
  ]);
  assert.equal(told({ status: 'CANCELED', step: 'fetched', read: 10, total: 10240 })[6], 'ddssss');
  assert.equal(told({ status: 'CANCELED', step: null })[6], 'ssssss');
});

// --- parity with the board's own firmware: the same components, part for part ---------------------------

test('a Pi OS release and a firmware release are the same row, and so are their deployments', () => {
  const firmwareRelease = release('1.20.0+0', { notes: 'Reconnects faster.', board: 'nrf7002dk', layout: 1 });
  const firmwareJob = firmwareDeployment('cranium-1-20-0-b0-20261129T110000Z-0a0a', {
    version: '1.20.0+0',
    status: 'IN_PROGRESS',
    createdAt: at(3_600_000),
    createdBy: { sub: 's', email: 'manager@example.invalid' },
    note: 'To the bench.',
    things: [A, B],
    counts: counts({ inProgress: 1, failed: 1 }),
  });
  const piJob = {
    id: 'pi-os-1-3-0-20261129T110000Z-beef',
    version: '1.3.0',
    status: 'IN_PROGRESS',
    createdAt: at(3_600_000),
    createdBy: { sub: 's', email: 'manager@example.invalid' },
    note: 'To the bench.',
    things: [A, B],
    counts: counts({ inProgress: 1, failed: 1 }),
    executions: [
      { thing: A, status: 'IN_PROGRESS', step: 'offered', read: 0, total: 10240 },
      { thing: B, status: 'FAILED', step: 'result', reason: 'refused' },
    ],
  };
  const { box } = page({ updates: [update()], deployments: [piJob], firmwareReleases: [firmwareRelease] });
  const firmwareRow = all(box, 'li.release').find((row) => !/pi-/.test(row.className));
  const piRow = one(box, 'li.pi-os-update');

  // The release: the row itself, and its three parts in the same order.
  assert.equal(firmwareRow.className, 'row release');
  assert.equal(piRow.className, 'row release pi-os-update');
  const parts = (row) => row.children.map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(parts(firmwareRow), ['div.release-main', 'div.release-actions', 'details.more']);
  assert.deepEqual(parts(piRow), parts(firmwareRow));
  // Its story: the title, then the note.
  const story = (row) => one(row, 'div.release-story').children.map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(story(firmwareRow), ['div.release-title', 'p.release-notes is-clamped']);
  assert.deepEqual(story(piRow), story(firmwareRow));
  // Its title: the version, its state, then what it is for.
  const title = (row) => shape(one(row, 'div.release-title'));
  assert.deepEqual(title(firmwareRow), [
    'div.release-title',
    ['span.mono.release-version'],
    ['span.ui-badge.badge.is-good', ['svg.icon'], ['span']],
    ['span.fleet-chip.board-chip'],
  ]);
  assert.deepEqual(title(piRow), title(firmwareRow));
  assert.deepEqual(
    [firmwareRow, piRow].map((row) => textOf(all(one(row, 'div.release-title'), 'span.badge')[0])),
    ['Active', 'Active']
  );
  // Its numbers: the size and who uploaded it, then the digest and its copy button. A firmware release also says
  // how much of the board's update slot it takes, which a Pi has none of.
  const numbers = (row) =>
    shape(one(row, 'div.release-numbers')).filter((part) => !Array.isArray(part) || part[0] !== 'div.slot-fit');
  assert.deepEqual(numbers(firmwareRow), [
    'div.release-numbers',
    ['p.row-note.dotted', ['span'], ['span', ['time'], ['span.who']]],
    ['p.row-note.digest-row', ['span.mono'], ['button.ui-btn.btn.is-quiet.is-icon', ['svg.icon']]],
  ]);
  assert.deepEqual(numbers(piRow), numbers(firmwareRow));
  // Its buttons: Deploy first, the same button.
  const deploy = (row) => all(one(row, 'div.release-actions'), 'button')[0];
  assert.deepEqual(shape(deploy(firmwareRow)), ['button.ui-btn.btn.is-small', ['svg.icon']]);
  assert.deepEqual(shape(deploy(piRow)), shape(deploy(firmwareRow)));
  assert.deepEqual([textOf(deploy(firmwareRow)), textOf(deploy(piRow))], ['Deploy', 'Deploy']);
  // Its Details: a summary, and the same table of facts.
  const details = (row) =>
    shape(one(row, 'details.more'))
      .slice(0, 3)
      .map((part) => (Array.isArray(part) ? part[0] : part));
  assert.deepEqual(details(firmwareRow), ['details.more', 'summary', 'dl.facts']);
  assert.deepEqual(details(piRow), details(firmwareRow));
  const fact = (row) => shape(all(row, 'div.fact').at(-1));
  assert.deepEqual(fact(piRow).slice(0, 2), fact(firmwareRow).slice(0, 2));

  // The deployment: the same row, element for element.
  const firmwarePage = page({
    view: views.deploymentsView,
    route: { view: 'deployments' },
    firmwareReleases: [firmwareRelease],
    firmwareDeployments: [firmwareJob],
  });
  const firmwareJobRow = one(firmwarePage.box, 'li.deployment-row');
  const piJobRow = one(box, 'li.pi-os-deployment');
  assert.equal(firmwareJobRow.className, 'row deployment-row');
  assert.deepEqual(shape(firmwareJobRow), [
    'li.row.deployment-row',
    [
      'div.row-main',
      [
        'div.release-title',
        ['a.mono.release-version.cover-link'],
        ['span.ui-badge.badge.is-live', ['svg.icon'], ['span']],
      ],
      ['p.release-notes'],
      ['p.row-note.dotted', ['span', ['time'], ['span.who']], ['span']],
    ],
    [
      'div.row-outcome',
      ['div.segments.is-thin', ['span.segment.is-live'], ['span.segment.is-bad']],
      ['ul.counts', ['li.status.is-live', ['svg.icon'], ['span']], ['li.status.is-bad', ['svg.icon'], ['span']]],
    ],
    ['span.row-chevron', ['svg.icon']],
  ]);
  assert.deepEqual(shape(piJobRow, ['pi-os-deployment']), shape(firmwareJobRow));
  // And they say it in the same words: how it stands, who started it, the boards by how each went.
  for (const selector of ['span.badge', 'p.row-note.dotted', 'ul.counts']) {
    assert.equal(textOf(one(piJobRow, selector)), textOf(one(firmwareJobRow, selector)), selector);
  }
  assert.equal(
    one(piJobRow, 'div.segments').getAttribute('aria-label'),
    one(firmwareJobRow, 'div.segments').getAttribute('aria-label')
  );
  // Each opens its own page, at an address of the same form.
  assert.match(one(firmwareJobRow, 'a.cover-link').getAttribute('href'), /^#\/deployments\/cranium-/);
  assert.match(one(piJobRow, 'a.cover-link').getAttribute('href'), /^#\/deployments\/pi-os-/);
});

test('deploying a Pi OS release and deploying firmware are the same dialog, step for step', () => {
  const boards = [
    { ...board(A, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
    { ...board(B, '1.20.0+0', card(os('1.2.1'))), online: true, lastSeen: at(20_000) },
  ];
  const firmwareRelease = release('1.21.0+0', { notes: 'Reconnects faster.' });
  const firmwareModel = (changes) => ({
    step: 1,
    version: '1.21.0+0',
    things: new Set([A]),
    note: '',
    busy: new Map(),
    releases: [firmwareRelease],
    devices: boards,
    types: null,
    loading: false,
    loadError: null,
    sending: false,
    error: null,
    gone: null,
    canary: 1,
    abortPercent: 20,
    close() {},
    signIn() {},
    choose() {},
    next() {},
    back() {},
    setNote() {},
    toggle() {},
    toggleAll() {},
    reload() {},
    submit() {},
    ...changes,
  });
  const piModel = (changes) => deployModel({ boards, updates: [update()], ...changes });
  const ctx = dialogCtx(boards);
  const drawn = (step, changes = {}) => [
    draw(views.deployDialog(firmwareModel({ step, ...changes }), ctx)),
    draw(views.piOsDeployDialog(piModel({ step, ...changes }), ctx)),
  ];
  const parts = (box) => one(box, 'form').children.map((el) => `${el.localName}.${el.className}`);
  for (const step of [0, 1, 2]) {
    const [firmware, pi] = drawn(step);
    // The head, the body with the steps over it, and the foot.
    assert.deepEqual(parts(firmware), [
      'header.ui-dialog-head dialog-head',
      'div.ui-dialog-body dialog-body',
      'footer.ui-dialog-foot dialog-foot',
    ]);
    assert.deepEqual(parts(pi), parts(firmware), `step ${step}`);
    for (const selector of ['header', 'ol.wizard-steps', 'footer']) {
      assert.deepEqual(shape(one(pi, selector)), shape(one(firmware, selector)), `${selector} at step ${step}`);
    }
    assert.equal(textOf(one(pi, 'ol.wizard-steps')), textOf(one(firmware, 'ol.wizard-steps')));
    assert.equal(textOf(one(pi, 'footer')), textOf(one(firmware, 'footer')));
    assert.equal(
      one(pi, 'div.wizard-body').getAttribute('aria-label'),
      one(firmware, 'div.wizard-body').getAttribute('aria-label')
    );
  }
  // The release to choose, the board to tick and the review are the same pieces.
  const [firmwareFirst, piFirst] = drawn(0);
  assert.equal(textOf(one(piFirst, 'legend')), textOf(one(firmwareFirst, 'legend')));
  assert.deepEqual(shape(one(piFirst, 'label.choice')), shape(one(firmwareFirst, 'label.choice')));
  const [firmwareBoards, piBoards] = drawn(1);
  assert.deepEqual(shape(all(piBoards, 'label.choice')[0]), shape(all(firmwareBoards, 'label.choice')[0]));
  assert.equal(
    textOf(one(firmwareBoards, 'button', 'Select all')),
    textOf(one(piBoards, 'button', 'Select all')),
    'Select all 2 available boards'
  );
  const [firmwareReview, piReview] = drawn(2);
  for (const selector of ['dl.facts', 'label.field', 'p.callout-title']) {
    assert.deepEqual(shape(one(piReview, selector)), shape(one(firmwareReview, selector)), selector);
  }
  assert.equal(textOf(one(piReview, 'p.callout-title')), textOf(one(firmwareReview, 'p.callout-title')));
  assert.equal(textOf(one(piReview, 'label.field')), textOf(one(firmwareReview, 'label.field')));
  // A deployment the server refused: said in the same place, in the same words.
  const refusal = new core.ApiError(409, 'conflict', 'It was refused.', {});
  const [firmwareRefused, piRefused] = drawn(2, { error: refusal });
  assert.equal(textOf(one(piRefused, 'div.dialog-error')), textOf(one(firmwareRefused, 'div.dialog-error')));
  assert.deepEqual(shape(one(piRefused, 'div.dialog-error')), shape(one(firmwareRefused, 'div.dialog-error')));
  // And while it is sent, the same button waits.
  const [firmwareSending, piSending] = drawn(2, { sending: true });
  assert.equal(textOf(one(piSending, 'button.is-primary')), 'Starting…');
  assert.equal(textOf(one(firmwareSending, 'button.is-primary')), 'Starting…');
});

test('a board in a Pi OS deployment and a board in a firmware deployment are the same card', () => {
  const id = 'cranium-1-20-0-b0-20261129T110000Z-0a0a';
  const firmwareJob = {
    ...firmwareDeployment(id, { version: '1.20.0+0', status: 'IN_PROGRESS', things: [A] }),
    counts: counts({ inProgress: 1 }),
    executions: [
      {
        thing: A,
        status: 'IN_PROGRESS',
        phase: 'downloading',
        progress: 40,
        online: true,
        reason: null,
        detail: null,
        ranAtEnd: null,
        reported: null,
        queuedAt: at(120_000),
        startedAt: at(60_000),
        lastUpdatedAt: at(5_000),
        secondsLeft: 600,
      },
    ],
  };
  const piJob = {
    id: 'pi-os-1-3-0-20261129T110000Z-beef',
    version: '1.3.0',
    status: 'IN_PROGRESS',
    createdAt: at(120_000),
    createdBy: null,
    note: '',
    things: [A],
    counts: counts({ inProgress: 1 }),
    executions: [
      { thing: A, status: 'IN_PROGRESS', step: 'download', progress: 40, lastUpdatedAt: at(5_000), secondsLeft: 600 },
    ],
  };
  const devices = [
    {
      ...board(A, '1.19.0+0', card(os('1.2.1'))),
      online: true,
      lastSeen: at(20_000),
      ota: { state: 'downloading', job: id, progress: 40, last: 'none', error: '' },
    },
  ];
  const calls = [];
  const state = {
    now: NOW,
    interval: 0,
    me: { canWrite: true },
    route: { view: 'deployment', id },
    firmware: loaded({ releases: [release('1.20.0+0')], fingerprint: 'd'.repeat(64), slotSize: 933888 }),
    devices: loaded({ devices }),
    deviceDetails: new Map(),
    deploymentDetails: new Map([[id, loaded(firmwareJob)]]),
    audit: loaded({ entries: [] }),
  };
  const actions = new Proxy({}, { get: (target, name) => () => calls.push(name) });
  const firmwareCard = one(draw(views.deploymentView({ state, actions })), 'article.execution');
  const piCard = one(deploymentPage(piJob, { devices }).box, 'article.execution');
  assert.equal(piCard.className, firmwareCard.className);
  // The board and whether it is online; what it is doing, in words, as a figure and as a bar; the steps; and
  // under them what happened when.
  const parts = (item) => item.children.map((el) => `${el.localName}.${el.className}`);
  assert.deepEqual(parts(firmwareCard), [
    'header.execution-head',
    'div.execution-state',
    'div.pipeline',
    'div.execution-lower',
  ]);
  assert.deepEqual(parts(piCard), parts(firmwareCard));
  for (const selector of ['header.execution-head', 'div.execution-state']) {
    assert.deepEqual(shape(one(piCard, selector)), shape(one(firmwareCard, selector)), selector);
  }
  assert.deepEqual(
    [textOf(one(firmwareCard, 'p.execution-title')), textOf(one(piCard, 'p.execution-title'))],
    ['Downloading 40%', 'Downloading 40%']
  );
  // The steps are the same list, one step like another: seven for the board's firmware, six for a Pi's OS.
  const [firmwareSteps, piSteps] = [firmwareCard, piCard].map((item) => one(item, 'ol.steps'));
  assert.equal(piSteps.className, firmwareSteps.className);
  assert.deepEqual([all(firmwareSteps, 'li.step').length, all(piSteps, 'li.step').length], [7, 6]);
  const stepShapes = (list) => [...new Set(all(list, 'li.step').map((step) => JSON.stringify(shape(step).slice(1))))];
  assert.deepEqual(stepShapes(piSteps), stepShapes(firmwareSteps));
  assert.equal(
    one(piSteps, 'li.has-progress').custom.get('--progress'),
    one(firmwareSteps, 'li.has-progress').custom.get('--progress')
  );
  // What happened when: the same list of moments, with times in the same form.
  const moments = (item) => shape(one(item, 'section.moments'));
  assert.deepEqual(moments(piCard).slice(0, 2), moments(firmwareCard).slice(0, 2));
  assert.match(textOf(one(firmwareCard, 'section.moments')), /Times out in 10 min/);
  assert.match(textOf(one(piCard, 'section.moments')), /\d{1,2}:\d{2} [AP]M · 5 s agoTimes out in 10 min/);
});

// --- the upload: the board firmware's panel -------------------------------------------------------------------

/** A shape without what only sets a word in the fixed-width face: which words those are is each kind's own. */
const plain = (parts) => (Array.isArray(parts) ? parts.filter((part) => part?.[0] !== 'span.mono').map(plain) : parts);

/** The two upload areas of the Firmware page: the board firmware's, then the Raspberry Pi OS's. */
const uploads = (options = {}) => {
  const drawn = page({ firmwareReleases: [release('1.20.0+0')], ...options });
  const [boardPanel, piPanel] = all(drawn.box, 'section.upload');
  return { ...drawn, boardPanel, piPanel };
};

const strip = (panel) =>
  all(one(panel, 'ol.upload-stages'), 'li.upload-stage').map((stage) => [
    stage.className.replace('upload-stage ', ''),
    textOf(one(stage, 'span.upload-stage-label')),
    textOf(one(stage, 'span.upload-stage-word')),
  ]);

test('the Pi OS upload is the board firmware’s panel: the same frame, heading, strip, drop zone and trust panel', () => {
  const { boardPanel, piPanel } = uploads();
  const outline = (el) => el.children.map((child) => `${child.localName}.${child.className}`);
  // The frame: the ink panel, with what there is to do and, beside it, what is checked where.
  assert.deepEqual([boardPanel.className, piPanel.className], ['upload panel on-ink', 'upload panel on-ink']);
  assert.deepEqual(outline(boardPanel), ['div.upload-main', 'div.trust']);
  assert.deepEqual(outline(piPanel), outline(boardPanel));
  const [boardMain, piMain] = [boardPanel, piPanel].map((panel) => one(panel, 'div.upload-main'));
  for (const main of [boardMain, piMain]) {
    assert.equal(main.getAttribute('tabindex'), '-1');
    assert.equal(main.hasAttribute('data-focus-home'), true);
  }
  // The same heading, which is that of the fold the panel is in, open when the page opens; then the line a screen
  // reader hears, then the strip: before whatever is in hand.
  assert.deepEqual(
    [boardPanel, piPanel].map((panel) => [
      `${panel.parentNode.localName}.${panel.parentNode.className}`,
      textOf(panel.parentNode.children[0]),
      panel.parentNode.hasAttribute('open'),
    ]),
    [
      ['details.ui-fold', 'Upload, verify, deploy', true],
      ['details.ui-fold', 'Upload, verify, deploy', true],
    ]
  );
  assert.deepEqual(outline(boardMain).slice(0, 2), ['p.sr-only', 'ol.upload-stages']);
  assert.deepEqual(outline(piMain).slice(0, 2), outline(boardMain).slice(0, 2));
  assert.deepEqual(
    [boardMain, piMain].map((main) => main.children[0].getAttribute('role')),
    ['status', 'status']
  );
  assert.equal(all(boardMain, 'h2').length + all(piMain, 'h2').length, 0, 'no second heading in the panel');
  // The strip: the same three stages in the same form, each kind's with its own names.
  const strips = [boardPanel, piPanel].map((panel) => one(panel, 'ol.upload-stages'));
  assert.deepEqual(shape(strips[1]), shape(strips[0]));
  assert.equal(strips[1].getAttribute('aria-label'), strips[0].getAttribute('aria-label'));
  assert.deepEqual(strip(boardPanel), [
    ['is-act', 'Choose a signed image', 'your turn'],
    ['is-ahead', 'The server verifies it', 'not started'],
    ['is-ahead', 'Deploy it to boards', 'not started'],
  ]);
  assert.deepEqual(strip(piPanel), [
    ['is-act', 'Choose a file or images', 'your turn'],
    ['is-ahead', 'The server checks or builds it', 'not started'],
    ['is-ahead', 'Deploy it to boards', 'not started'],
  ]);
  // The drop zone: the same zone, element for element, with the update file's own words.
  const zones = [one(boardPanel, 'label.drop'), all(piPanel, 'label.drop')[0]];
  assert.deepEqual(plain(shape(zones[0])), [
    'label.drop',
    ['input.drop-input'],
    ['span.drop-icon', ['svg.icon']],
    ['span.drop-title'],
    ['span.drop-or', ['span.drop-pick']],
    ['span.drop-note'],
    ['span.drop-note.drop-where'],
  ]);
  assert.deepEqual(plain(shape(zones[1])), plain(shape(zones[0])));
  assert.deepEqual(
    zones.map((zone) => [textOf(one(zone, 'span.drop-title')), textOf(one(zone, 'span.drop-or'))]),
    [
      ['Drop latest.signed.bin here', 'or choose a file'],
      ['Drop a .update file here', 'or choose a file'],
    ]
  );
  assert.match(
    textOf(zones[1]),
    /A Pi OS update file \(\.update, from pi\/cranium_ota\.py make\), up to 256\.00 MiB: a delta of a few kilobytes, or a full image\. Nothing is sent until you press Upload and check\./
  );
  assert.deepEqual(
    zones.map((zone) => [...zone.listeners.keys()].sort()),
    [
      ['dragenter', 'dragleave', 'dragover', 'drop'],
      ['dragenter', 'dragleave', 'dragover', 'drop'],
    ]
  );
  // The trust panel: the title, the chain of three, and what it means; the board's also has its key's fingerprint.
  const trusts = [boardPanel, piPanel].map((panel) => one(panel, 'div.trust'));
  assert.deepEqual(outline(trusts[0]), ['h2.trust-title', 'ol.chain', 'p.', 'p.', 'div.fingerprint']);
  assert.deepEqual(outline(trusts[1]), ['h2.trust-title', 'ol.chain', 'p.', 'p.']);
  assert.deepEqual(shape(trusts[1]).slice(0, 3), shape(trusts[0]).slice(0, 3));
  const chain = (trust) =>
    all(trust, 'li.chain-link').map((link) => [
      textOf(one(link, 'span.chain-title')),
      textOf(one(link, 'span.chain-text')),
    ]);
  assert.deepEqual(chain(trusts[0]), [
    ['Signed at build', 'With the project’s private key'],
    ['Checked on upload', 'By this server, with the public key'],
    ['Checked at boot', 'By the board’s bootloader'],
  ]);
  assert.deepEqual(chain(trusts[1]), [
    ['Signed when made', 'With the project’s Pi OS key'],
    ['Checked on upload', 'By this server, with the public key'],
    ['Checked by the Pi', 'Before it writes its spare slot'],
  ]);
  assert.deepEqual(
    trusts.map((trust) => textOf(one(trust, 'h2.trust-title'))),
    ['The server verifies every upload', 'Every update is verified here, and again by the Pi']
  );
  const [server, pi] = all(trusts[1], 'p').map((el) => textOf(el));
  assert.equal(
    server,
    'An update file can be deployed only once the Ed25519 signature of its manifest has checked out against this ' +
      'project’s Pi OS key, and what arrived is the file that was described: its size, its SHA-256, and the manifest ' +
      'and signature it starts with. The Pi checks the same signature again before it writes its spare slot.'
  );
  assert.equal(
    pi,
    'An update file is signed where the Pi OS key is kept, when pi/cranium_ota.py make writes it. A Pi takes only a ' +
      'release newer than the one it runs, or one signed as a way back from it; it starts its new slot once on trial ' +
      'and keeps it only if it is healthy.'
  );
});

test('the Pi OS trust panel says what this console can check, and no more', () => {
  const told = (os) => {
    const { piPanel } = uploads({ overrides: { piOs: os } });
    const trust = one(piPanel, 'div.trust');
    return {
      title: textOf(one(trust, 'h2.trust-title')),
      upload: textOf(all(trust, 'span.chain-text')[1]),
      text: all(trust, 'p').map((el) => textOf(el)),
    };
  };
  const list = (changes) => loaded({ updates: [], deployments: [], maxUpdateSize: 1, signatureKey: true, ...changes });
  // A console with the public half of the Pi OS key checks a signature; one whose builder is set up also signs.
  const building = told(list({ builderReady: true }));
  assert.equal(building.title, 'Every update is verified here, and again by the Pi');
  assert.match(
    building.text[1],
    /when pi\/cranium_ota\.py make writes it; a release built here from its images is signed by the console’s builder, and its packages are checked against the same key before they are deployed\. A Pi takes only/
  );
  // Without the key it checks the file and no signature, and says that the Pi does.
  const keyless = told(list({ signatureKey: false }));
  assert.equal(keyless.title, 'The Pi verifies every update');
  assert.equal(keyless.upload, 'By this server: the file, not its signature');
  assert.equal(
    keyless.text[0],
    'This console has no Pi OS key, so it checks no signature. An update file can be deployed once its manifest is ' +
      'an update’s and what arrived is the file that was described: its size, its SHA-256, and the manifest and ' +
      'signature it starts with. The Pi checks the signature before it writes its spare slot.'
  );
  assert.doesNotMatch(keyless.text.join(' '), /builder|same signature again|verified here/);
  // Until the list has been read it is not known which: nothing is claimed of this console.
  const unread = told({ value: null, error: null, loadedAt: 0, loading: true });
  assert.equal(unread.title, 'The Pi verifies every update');
  assert.equal(unread.upload, 'By this server');
  assert.match(unread.text[0], /and, where the console has this project’s Pi OS key, that the Ed25519 signature/);
  assert.doesNotMatch(unread.text.join(' '), /builder|This console has no Pi OS key/);
  // Whatever the console can check, the Pi's part is the same.
  for (const { text } of [building, keyless, unread]) {
    assert.match(text[0], /The Pi checks the (same )?signature (again )?before it writes its spare slot\.$/);
    assert.match(text[1], /keeps it only if it is healthy\.$/);
  }
});

test('a viewer has, of each kind, what is checked where, and nothing to upload', () => {
  const { box, boardPanel, piPanel } = uploads({ canWrite: false });
  assert.deepEqual(
    [boardPanel.className, piPanel.className],
    ['ui-card card upload is-readonly', 'ui-card card upload is-readonly']
  );
  for (const panel of [boardPanel, piPanel]) {
    assert.deepEqual(
      panel.children.map((child) => `${child.localName}.${child.className}`),
      ['div.trust']
    );
  }
  assert.equal(textOf(one(piPanel, 'h2.trust-title')), 'Every update is verified here, and again by the Pi');
  // Each in a fold named for what it holds, open when the page opens.
  assert.deepEqual(
    [boardPanel, piPanel].map((panel) => [textOf(panel.parentNode.children[0]), panel.parentNode.hasAttribute('open')]),
    [
      ['How a release is verified', true],
      ['How a release is verified', true],
    ]
  );
  assert.equal(all(box, 'label.drop').length, 0);
  assert.equal(all(box, 'input').filter((el) => el.getAttribute('type') === 'file').length, 0);
  assert.equal(all(box, 'ol.upload-stages').length, 0);
  assert.equal(all(box, 'div.upload-way').length, 0);
});

const UPDATE_FILE = { name: 'cranium-os-1.3.0-from-1.2.1.update', size: 10240 };
const inHand = (changes = {}) => ({
  stage: 'idle',
  file: UPDATE_FILE,
  head: { version: '1.3.0', from: '1.2.1', manifest: '{}', signature: 'ab'.repeat(64) },
  sha256: 'e'.repeat(64),
  notes: '',
  sent: 0,
  error: null,
  update: null,
  ...changes,
});

test('an update file in the panel: dropped or chosen, in hand, on its way, checked, as a firmware image is', () => {
  const told = (calls) => calls.map(([name, ...args]) => [name, ...args.filter((value) => !value?.currentTarget)]);
  // Nothing in hand: the zone. A file dragged over it marks it, and a file dropped goes where a chosen one goes.
  const idle = uploads();
  const [zone, bootZone] = all(idle.piPanel, 'label.drop');
  assert.equal(zone.className, 'drop');
  zone.dispatchEvent({ type: 'dragenter' });
  zone.dispatchEvent({ type: 'dragover' });
  zone.dispatchEvent({ type: 'dragleave' });
  zone.dispatchEvent({ type: 'drop' });
  bootZone.dispatchEvent({ type: 'drop' });
  assert.deepEqual(told(idle.calls), [
    ['piOsDragOver', 'file'],
    ['piOsDragOver', 'file'],
    ['piOsDragLeave', 'file'],
    ['piOsDropFile', 'file'],
    ['piOsDropFile', 'boot'],
  ]);
  const over = uploads({ overrides: { piOsOver: 'file' } });
  assert.deepEqual(
    all(over.piPanel, 'label.drop').map((el) => el.className),
    ['drop is-over', 'drop is-small', 'drop is-small']
  );
  assert.equal(one(over.boardPanel, 'label.drop').className, 'drop', 'the board firmware’s zone is its own');

  // Being read: one line, as for a firmware image.
  const reading = uploads({ overrides: { piOsFile: inHand({ stage: 'reading', file: null, head: null }) } });
  assert.equal(textOf(one(reading.piPanel, 'div.upload-state')), 'Reading the file…');
  assert.equal(all(reading.piPanel, 'input').filter((el) => el.getAttribute('id') === 'pi-os-file').length, 0);
  assert.equal(textOf(one(reading.piPanel, 'p.sr-only')), 'Reading the file.');
  // A file that is no update: the zone again, with why, and the strip says that it cannot be used.
  const unusable = uploads({
    overrides: {
      piOsFile: inHand({
        stage: 'failed',
        file: null,
        head: null,
        error: new core.ApiError(400, 'bad_file', 'This is not an update file: it does not start with manifest.json.'),
      }),
    },
  });
  assert.equal(all(unusable.piPanel, 'label.drop').length, 3);
  assert.match(
    textOf(one(unusable.piPanel, 'div.notice')),
    /The update was not taken\. This is not an update file: it does not start with manifest\.json\./
  );
  assert.deepEqual(strip(unusable.piPanel)[0], ['is-failed', 'Choose a file or images', 'cannot be used']);

  // In hand: its name, what was read of it, the note, and the button that sends it. The inputs and what they
  // call are the ones the form had.
  const ready = uploads({ overrides: { piOsFile: inHand() } });
  const state = one(ready.piPanel, 'div.upload-state');
  assert.equal(textOf(one(state, 'p.upload-title')), UPDATE_FILE.name);
  assert.deepEqual(
    all(state, 'div.fact').map((fact) => [textOf(one(fact, 'dt')), textOf(one(fact, 'dd'))]),
    [
      ['Version', '1.3.0'],
      ['Holds', 'A delta from 1.2.1'],
      ['Size', '10,240 bytes (10 KiB)'],
      ['SHA-256', 'e'.repeat(64)],
    ]
  );
  assert.deepEqual(
    strip(ready.piPanel).map(([look, , word]) => [look, word]),
    [
      ['is-act', 'your turn'],
      ['is-ahead', 'not started'],
      ['is-ahead', 'not started'],
    ]
  );
  assert.equal(textOf(one(ready.piPanel, 'p.sr-only')), 'Pi OS 1.3.0, a delta from 1.2.1. Not sent yet.');
  const note = all(state, 'input').find((el) => el.getAttribute('id') === 'pi-os-file-note');
  assert.deepEqual(
    [textOf(one(note.parentNode, 'span.field-label')), textOf(one(note.parentNode, 'span.field-hint'))],
    ['Note (optional)', 'What changed in this release. Shown next to it.']
  );
  note.dispatchEvent({ type: 'input', target: { value: 'tryboot demo' } });
  const send = one(state, 'button', 'Upload and check');
  assert.equal(send.getAttribute('type'), 'submit');
  assert.equal(send.disabled, false);
  one(ready.piPanel, 'form.pi-upload-form', UPDATE_FILE.name).dispatchEvent({ type: 'submit' });
  one(state, 'button', 'Choose another file').dispatchEvent({ type: 'click' });
  assert.deepEqual(told(ready.calls), [
    ['setPiOsFileNotes', 'tryboot demo'],
    ['uploadPiOsFile'],
    ['choosePiOsFile', null],
  ]);
  const full = uploads({ overrides: { piOsFile: inHand({ head: { version: '1.3.0', from: null } }) } });
  assert.match(textOf(one(full.piPanel, 'div.upload-state')), /Holds A full image/);

  // On its way: each step in the strip and in the panel, with the bar while the file goes; nothing to press.
  for (const [stage, words, word] of [
    ['describing', 'Checking the manifest…', 'the server is checking its manifest'],
    ['sending', 'Sending the file to S3 (40 %)', 'uploading'],
    ['verifying', 'Checking what arrived…', 'the server is checking what arrived'],
  ]) {
    const { piPanel } = uploads({ overrides: { piOsFile: inHand({ stage, sent: 0.4 }) } });
    const progress = one(piPanel, 'div.upload-progress');
    assert.equal(textOf(one(progress, 'p')), words, stage);
    assert.deepEqual(
      strip(piPanel).map(([look, , said]) => [look, said]),
      [
        ['is-done', 'done'],
        ['is-live', word],
        ['is-ahead', 'not started'],
      ]
    );
    assert.equal(textOf(one(piPanel, 'p.sr-only')), `${words.replace(/( \(40 %\)|…)$/, '')}.`, stage);
    assert.equal(
      all(one(piPanel, 'div.upload-state'), 'button').length,
      0,
      'neither another file nor a second sending while it goes'
    );
    assert.equal(all(one(piPanel, 'div.upload-state'), 'input').length, 0);
    const bar = one(progress, 'div.meter');
    assert.equal(bar.getAttribute('aria-valuenow'), stage === 'sending' ? '40' : null, stage);
    assert.equal(/is-busy/.test(bar.className), stage !== 'sending', stage);
  }

  // Refused by the server: its words, and the strip says so; a request that failed is not finished. Either way the
  // file is still in hand, to be sent again or put down.
  for (const [error, word] of [
    [
      new core.ApiError(422, 'bad_signature', 'The manifest’s signature does not hold with the Pi OS signing key.'),
      'refused',
    ],
    [new core.ApiError(503, 'gateway', 'Unavailable.'), 'not finished'],
  ]) {
    const { piPanel } = uploads({ overrides: { piOsFile: inHand({ stage: 'failed', error }) } });
    assert.deepEqual(
      strip(piPanel).map(([look, , said]) => [look, said]),
      [
        ['is-done', 'done'],
        ['is-failed', word],
        ['is-ahead', 'not started'],
      ]
    );
    assert.match(
      textOf(one(piPanel, 'div.notice')),
      new RegExp(error.status === 422 ? 'signature does not hold' : 'Unavailable')
    );
    assert.equal(all(piPanel, 'button').filter((el) => textOf(el) === 'Upload and check').length, 1);
    assert.equal(all(piPanel, 'button').filter((el) => textOf(el) === 'Choose another file').length, 1);
  }

  // Checked: the server's answer, the next step in the reader's hands, and the release as the list has it now.
  const listed = update({ key: '1.3.0', notes: 'as the list has it' });
  const done = uploads({
    updates: [listed],
    overrides: { piOsFile: inHand({ stage: 'done', sent: 1, update: update({ key: '1.3.0' }) }) },
  });
  const verified = one(done.piPanel, 'div.upload-state');
  assert.equal(verified.className, 'upload-state is-verified');
  assert.equal(textOf(one(verified, 'p.verified-title')), 'Checked by the server');
  assert.equal(textOf(one(verified, 'p.upload-title')), 'Listed as Pi OS 1.3.0');
  assert.equal(
    textOf(one(verified, 'p.verified-text')),
    'Pi OS 1.3.0 is checked and listed below. Its signature holds with the Pi OS key, and what arrived is the file that was described.'
  );
  assert.match(textOf(one(verified, 'div.fact', 'Signature')), /^Signature Ed25519, valid Of the manifest\./);
  assert.deepEqual(
    strip(done.piPanel).map(([look, , said]) => [look, said]),
    [
      ['is-done', 'done'],
      ['is-good', 'signature valid'],
      ['is-act', 'your turn'],
    ]
  );
  assert.equal(textOf(one(done.piPanel, 'p.sr-only')), 'Pi OS 1.3.0 is checked and listed below.');
  const deploy = one(verified, 'button', 'Deploy this release');
  assert.equal(deploy.className, 'ui-btn btn is-primary is-large');
  deploy.dispatchEvent({ type: 'click' });
  one(verified, 'button', 'Upload another').dispatchEvent({ type: 'click' });
  assert.deepEqual(told(done.calls), [
    ['openPiOsDeploy', listed],
    ['choosePiOsFile', null],
  ]);
  // Once a deployment of it is there, that step is done.
  const started = uploads({
    updates: [listed],
    deployments: [piJob(0, { version: '1.3.0' })],
    overrides: { piOsFile: inHand({ stage: 'done', sent: 1, update: update({ key: '1.3.0' }) }) },
  });
  assert.deepEqual(strip(started.piPanel)[2], ['is-done', 'Deploy it to boards', 'started']);
  // A console with no Pi OS key says that the signature was not checked here.
  const unchecked = update({ key: '1.3.0', signatureChecked: false });
  const keyless = uploads({
    updates: [unchecked],
    overrides: { piOsFile: inHand({ stage: 'done', sent: 1, update: unchecked }) },
  });
  assert.match(
    textOf(one(keyless.piPanel, 'p.verified-text')),
    /What arrived is the file that was described\. Its signature was not checked here, as this console has no Pi OS key: the Pi checks it\.$/
  );
  assert.match(textOf(one(keyless.piPanel, 'div.fact', 'Signature')), /Not checked by this console/);
  assert.equal(strip(keyless.piPanel)[1][2], 'checked');
});

test('a release built from its images is the second way into the panel, and the strip follows its build', () => {
  const told = (calls) => calls.map(([name, ...args]) => [name, ...args.filter((value) => !value?.currentTarget)]);
  const images = (changes = {}) => ({
    stage: 'idle',
    version: '',
    boot: null,
    root: null,
    notes: '',
    sent: 0,
    error: null,
    update: null,
    ...changes,
  });
  const list = (updates = [], changes = {}) =>
    loaded({
      updates,
      deployments: [],
      maxUpdateSize: 256 * 1024 ** 2,
      maxSourceSize: 5 * 1024 ** 3,
      signatureKey: true,
      builderReady: true,
      ...changes,
    });
  const drawn = (upload, os = list()) => uploads({ overrides: { piOsUpload: images(upload), piOs: os } });

  // Under the update file, inside the same panel: its heading, what it does, and the form the page had.
  const idle = drawn();
  const main = one(idle.piPanel, 'div.upload-main');
  assert.deepEqual(
    main.children.slice(2).map((el) => `${el.localName}.${el.className}`),
    ['form.pi-upload-form', 'div.upload-way']
  );
  const way = one(idle.piPanel, 'div.upload-way');
  assert.equal(textOf(one(way, 'h3.upload-way-title')), 'Or build a release from its images');
  assert.equal(
    textOf(one(way, 'p.upload-way-text')),
    'From a release’s boot and root images the console’s builder makes the signed full package and version deltas.'
  );
  // Each image in a drop zone of its own, the small form of the update file's, under its name and its limit.
  const zones = all(way, 'label.drop');
  const words = (zone) =>
    all(zone, 'span')
      .filter((el) => /^drop-(title|or|note)/.test(el.className))
      .map(textOf);
  assert.deepEqual(
    zones.map((zone) => [zone.className, textOf(zone.parentNode.children[0]), ...words(zone)]),
    [
      ['drop is-small', 'Boot image (up to 5120.00 MiB)', 'Drop the image here', 'or choose a file'],
      ['drop is-small', 'Root image (up to 5120.00 MiB)', 'Drop the image here', 'or choose a file'],
    ]
  );
  const big = all(idle.piPanel, 'label.drop')[0];
  assert.deepEqual(plain(shape(zones[0], ['is-small'])), plain(shape(big)).slice(0, 5));
  const inputs = zones.map((zone) => one(zone, 'input.drop-input'));
  assert.deepEqual(
    inputs.map((input) => [input.getAttribute('type'), input.getAttribute('accept'), input.getAttribute('aria-label')]),
    [
      ['file', '.img,.bin,application/octet-stream', 'Boot image'],
      ['file', '.img,.bin,application/octet-stream', 'Root image'],
    ]
  );
  // What is typed and chosen goes where it went.
  const [version, note] = all(way, 'input').filter((el) => el.getAttribute('type') === 'text');
  version.dispatchEvent({ type: 'input', target: { value: '1.5.0' } });
  inputs[0].dispatchEvent({ type: 'change', target: { files: ['boot.img'] } });
  inputs[1].dispatchEvent({ type: 'change', target: { files: ['root.img'] } });
  note.dispatchEvent({ type: 'input', target: { value: 'From the bench Pi.' } });
  assert.deepEqual(told(idle.calls), [
    ['setPiOsVersion', '1.5.0'],
    ['choosePiOsSource', 'boot', 'boot.img'],
    ['choosePiOsSource', 'root', 'root.img'],
    ['setPiOsNotes', 'From the bench Pi.'],
  ]);
  const button = (panel) => one(one(panel, 'div.upload-way'), 'button');
  assert.deepEqual(
    [textOf(button(idle.piPanel)), button(idle.piPanel).disabled],
    ['Upload images and build packages', true]
  );

  // Both images and a version: each zone names its file, and the release can be sent.
  const chosen = {
    version: '1.5.0',
    boot: { name: 'boot.img', size: 256 * 1024 ** 2 },
    root: { name: 'root.img', size: 4 * 1024 ** 3 },
  };
  const ready = drawn(chosen);
  assert.deepEqual(
    all(one(ready.piPanel, 'div.upload-way'), 'label.drop').map((zone) => words(zone)),
    [
      ['boot.img', 'or choose another', '256.00 MiB'],
      ['root.img', 'or choose another', '4096.00 MiB'],
    ]
  );
  assert.equal(button(ready.piPanel).disabled, false);
  one(one(ready.piPanel, 'div.upload-way'), 'form').dispatchEvent({ type: 'submit' });
  assert.deepEqual(told(ready.calls), [['uploadPiOs']]);
  // An image over the limit, or a console whose builder is not set up, cannot be sent.
  assert.equal(button(drawn({ ...chosen, root: { name: 'root.img', size: 6 * 1024 ** 3 } }).piPanel).disabled, true);
  const unbuilt = drawn(chosen, list([], { builderReady: false }));
  assert.equal(button(unbuilt.piPanel).disabled, true);
  assert.match(textOf(unbuilt.piPanel), /Signed Pi OS builds are not configured on this console yet\./);

  // On their way: the strip follows the images, the zones take nothing meanwhile, and the bar says how far.
  for (const [stage, words, word] of [
    ['describing', 'Preparing the release…', 'preparing the release'],
    ['sending', 'Sending the images to S3 (30 %)', 'uploading the images'],
    ['building', 'Starting the signed package build…', 'starting the build'],
  ]) {
    const { piPanel } = drawn({ ...chosen, stage, sent: 0.3 });
    assert.deepEqual(
      strip(piPanel).map(([look, , said]) => [look, said]),
      [
        ['is-done', 'done'],
        ['is-live', word],
        ['is-ahead', 'not started'],
      ]
    );
    const held = all(one(piPanel, 'div.upload-way'), 'label.drop');
    assert.deepEqual(
      held.map((zone) => [zone.className, one(zone, 'input').disabled, all(zone, 'span.drop-or').length]),
      [
        ['drop is-small is-held', true, 0],
        ['drop is-small is-held', true, 0],
      ]
    );
    assert.deepEqual(
      held.map((zone) => zone.listeners.size),
      [0, 0],
      'nothing dropped on a zone that is held'
    );
    assert.equal(textOf(one(one(piPanel, 'div.upload-progress'), 'p')), words, stage);
    assert.deepEqual([textOf(button(piPanel)), button(piPanel).disabled], ['Working…', true]);
    assert.equal(textOf(one(piPanel, 'p.sr-only')), `${words.replace(/( \(30 %\)|…)$/, '')}.`);
  }

  // Accepted: the builder goes on by itself, and the list of releases says how far it is.
  const accepted = { ...chosen, stage: 'done', sent: 1, update: built('1.5.0', { status: 'building' }) };
  const second = (upload, os) => strip(drawn(upload, os).piPanel).map(([look, , said]) => [look, said]);
  assert.deepEqual(second(accepted, list([built('1.5.0', { status: 'building' })])), [
    ['is-done', 'done'],
    ['is-live', 'building'],
    ['is-ahead', 'not started'],
  ]);
  assert.deepEqual(
    second(accepted, list([built('1.5.0', { status: 'building', buildProgress: { done: 1, total: 3 } })]))[1],
    ['is-live', 'building 1/3']
  );
  assert.deepEqual(second(accepted, list([built('1.5.0', { status: 'failed', failure: 'No disk.' })]))[1], [
    'is-failed',
    'build failed',
  ]);
  assert.deepEqual(second(accepted, list([built('1.5.0', { signatureChecked: true })])), [
    ['is-done', 'done'],
    ['is-good', 'built and signed'],
    ['is-act', 'your turn'],
  ]);
  const said = drawn(accepted, list([built('1.5.0', { status: 'building' })])).piPanel;
  assert.match(
    textOf(one(said, 'div.upload-way')),
    /1\.5\.0 images were accepted\. The signed full package and version deltas are building; deployment appears here when ready\./
  );
  assert.equal(textOf(one(said, 'p.sr-only')), 'The images of Pi OS 1.5.0 were accepted. Its packages are building.');
  // Refused: the strip says so, and the server's words stand in the form.
  const refused = drawn({ ...chosen, stage: 'failed', error: new core.ApiError(409, 'version_exists', 'Used.') });
  assert.deepEqual(strip(refused.piPanel)[1], ['is-failed', 'The server checks or builds it', 'refused']);
  assert.match(textOf(one(refused.piPanel, 'div.notice')), /The update was not taken\. Used\./);

  // An update file that was sent keeps the strip, unless the images are at work.
  const both = (upload) =>
    strip(
      uploads({
        overrides: {
          piOsFile: inHand({ stage: 'done', update: update({ key: '1.3.0' }) }),
          piOsUpload: images(upload),
        },
      }).piPanel
    )[1][2];
  assert.equal(
    both({ ...chosen, stage: 'failed', error: new core.ApiError(409, 'version_exists', 'Used.') }),
    'signature valid'
  );
  assert.equal(both({ ...chosen, stage: 'sending', sent: 0.3 }), 'uploading the images');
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
  // It is the hidden input of the drop zone, as the firmware image's is.
  assert.equal(input.className, 'drop-input');
  assert.equal(input.parentNode.className, 'drop');
  assert.equal(input.getAttribute('accept'), '.update,application/x-tar,application/octet-stream');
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
  // What only a Pi OS release has is on its row as badges, after its state, and in its Details.
  assert.deepEqual(
    all(one(rows[0], 'div.release-title'), 'span.badge').map((el) => textOf(el)),
    ['Active', 'Images held', 'Delta from 1.6.0: building']
  );
  assert.deepEqual(
    all(one(rows[2], 'div.release-title'), 'span.badge').map((el) => [textOf(el), el.className]),
    [
      ['Active', 'ui-badge badge is-good'],
      ['Golden', 'ui-badge badge is-info'],
      ['Images held', 'ui-badge badge is-info'],
    ]
  );
  assert.equal(textOf(one(rows[0], 'span.board-chip')), 'Full package');
  const held = Object.fromEntries(
    all(one(rows[0], 'details.more'), 'div.fact').map((fact) => [textOf(one(fact, 'dt')), textOf(one(fact, 'dd'))])
  );
  assert.match(held['Full package'], /^1 bytes File SHA-256 a{64}/);
  assert.match(held['Images held'], /^The console holds its boot and root images\./);
  assert.match(held['Delta from 1.6.0'], /^Being made\. Made on demand by the builder/);
  assert.match(textOf(one(rows[2], 'details.more')), /Golden New Pis start from this release\./);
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

test('a release that is still being built says what it is built from, how far the builder is, and why it failed', () => {
  const sources = { from: null, size: null, sha256: '', variants: [], sourceBootSize: 4096, sourceRootSize: 8192 };
  const { box } = page({
    updates: [
      update({ version: '1.9.0', ...sources, status: 'building', buildProgress: { done: 1, total: 3, from: '1.8.0' } }),
      update({ version: '1.8.5', ...sources, status: 'failed', failure: 'The boot image is not a FAT file system.' }),
    ],
  });
  const [building, failed] = all(box, 'li.pi-os-update');
  assert.equal(textOf(all(one(building, 'div.release-title'), 'span.badge')[0]), 'Building packages 1/3');
  assert.equal(textOf(one(building, 'span.board-chip')), 'From boot and root images');
  assert.equal(all(building, 'p.digest-row').length, 0, 'no package yet, and so no digest');
  assert.equal(textOf(one(building, 'p.row-note.dotted')), 'Uploaded 1 min ago by manager@example.invalid');
  assert.match(
    textOf(one(building, 'details.more')),
    /Boot image 4,096 bytes Root image 8,192 bytes Build 1 of 3 packages made/
  );
  assert.equal(all(building, 'button.is-small').length, 0, 'nothing to deploy yet');
  assert.equal(textOf(all(one(failed, 'div.release-title'), 'span.badge')[0]), 'Build failed');
  assert.equal(textOf(one(failed, 'p.release-revoked')), 'The boot image is not a FAT file system.');
  assert.match(textOf(one(failed, 'details.more')), /Build failed The boot image is not a FAT file system\./);
  // Neither is on the timeline, which has the versions that can be deployed: none here.
  assert.equal(all(box, 'section.timeline-panel').length, 0);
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
