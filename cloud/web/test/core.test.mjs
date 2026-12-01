/**
 * Tests for the part of the console that does not touch the page: grammar, the sign-in
 * flow, the API client and the wording. The module is the very file the browser loads;
 * the browser pieces it uses (storage, location, history, fetch) are stood in for here.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The site's scripts are plain ".js" files with no package.json beside them, which Node
// only takes for ES modules from 22.7 on. Importing the source through a data: URL
// works on every Node 22; it suits core.js because core.js imports nothing.
const source = readFileSync(new URL('../src/site/assets/core.js', import.meta.url));
const core = await import(`data:text/javascript;base64,${source.toString('base64')}`);

const THING = 'cranium-fe5b26c0c5b1dcd7';
const DEPLOYMENT = 'cranium-1-1-0-b7-20261010T221500Z-9f3a';
const LARGEST_DEPLOYMENT = 'cranium-255-255-65535-b4294967295-20261010T221500Z-ffff';
const NOON = '2026-10-10T12:00:00Z';
const CONFIG = {
  clientId: 'client-1',
  loginOrigin: 'https://login.example',
  scope: 'openid cranium/console',
  redirectUri: 'https://console.example/',
  userPoolId: 'xx-test-1_Pool0Tests',
  idpOrigin: 'https://idp.example',
};

// Grammar.

test('versions are major.minor.revision+build within u8.u8.u16+u32', () => {
  assert.deepEqual(core.parseVersion('1.10.300+4000000000'), { major: 1, minor: 10, revision: 300, build: 4000000000 });
  assert.deepEqual(core.parseVersion('0.0.0+0'), { major: 0, minor: 0, revision: 0, build: 0 });
  assert.deepEqual(core.parseVersion('255.255.65535+4294967295'), {
    major: 255,
    minor: 255,
    revision: 65535,
    build: 4294967295,
  });

  const others = [
    '1.0.0',
    '1.0+1',
    '256.0.0+0',
    '0.256.0+0',
    '0.0.65536+0',
    '0.0.0+4294967296',
    '01.0.0+0',
    '1.0.0+01',
    ' 1.0.0+1',
    '1.0.0+1 ',
    '1.0.0+1\n',
    'v1.0.0+1',
    '1.0.0-rc+1',
    '1.0.0+',
    '',
    null,
    undefined,
    100,
    {},
  ];
  for (const text of others) {
    assert.equal(core.parseVersion(text), null, String(text));
    assert.equal(core.isVersion(text), false);
  }
  assert.equal(core.formatVersion(core.parseVersion('1.2.3+4')), '1.2.3+4');
});

test('versions compare by number, not by text', () => {
  const order = ['1.9.0+0', '1.10.0+0', '1.10.0+1', '1.10.1+0', '2.0.0+0'].map(core.parseVersion);
  for (let i = 0; i < order.length; i += 1) {
    for (let j = 0; j < order.length; j += 1) {
      assert.equal(Math.sign(core.compareVersions(order[i], order[j])), Math.sign(i - j));
    }
  }
});

test('board names and deployment ids follow their patterns exactly', () => {
  assert.equal(core.isThing(THING), true);
  const notThings = [
    'cranium-FE5B26C0C5B1DCD7',
    'cranium-fe5b26c0c5b1dcd',
    'cranium-fe5b26c0c5b1dcd77',
    'cranium-fe5b26c0c5b1dcdg',
    `${THING}/`,
    `x${THING}`,
    'cranium-*',
    '',
    null,
    undefined,
  ];
  for (const name of notThings) {
    assert.equal(core.isThing(name), false, String(name));
    assert.equal(core.deviceHref(name), null);
  }
  assert.equal(core.deviceHref(THING), `#/devices/${THING}`);

  assert.equal(core.isDeploymentId(DEPLOYMENT), true);
  assert.equal(core.isDeploymentId(LARGEST_DEPLOYMENT), true);
  const notDeployments = [
    'cranium-1-1-0-7-20261010T221500Z-9f3a',
    'cranium-1-1-0-b7-20261010T221500-9f3a',
    'cranium-1-1-0-b7-20261010T221500Z-9F3A',
    'cranium-1-1-0-b7-20261010T221500Z-9f3',
    `${DEPLOYMENT}/cancel`,
    `../${DEPLOYMENT}`,
    '',
    null,
  ];
  for (const id of notDeployments) {
    assert.equal(core.isDeploymentId(id), false, String(id));
    assert.equal(core.deploymentHref(id), null);
  }
  assert.equal(core.deploymentHref(DEPLOYMENT), `#/deployments/${DEPLOYMENT}`);
});

test('a board is called by its own name where it has one, and by its thing name where it has not', () => {
  for (const name of ['CRVIHAAN01', 'b', '7', 'A'.repeat(32), 'crBench2'])
    assert.equal(core.isBoardName(name), true, name);
  for (const name of [
    '',
    'A'.repeat(33),
    'CR VIHAAN',
    'CR-01',
    'CR_01',
    THING,
    'Crânium',
    'CR01\n',
    '<b>',
    7,
    null,
    undefined,
    ['CR01'],
  ]) {
    assert.equal(core.isBoardName(name), false, String(name));
  }

  const named = { thing: THING, name: 'CRVIHAAN01' };
  const unnamed = { thing: THING, name: null };
  assert.equal(core.boardName(named), 'CRVIHAAN01');
  assert.equal(core.boardName(unnamed), THING);
  // A list from before 1.11.4 has no name at all; one that is not a name is none.
  assert.equal(core.boardName({ thing: THING }), THING);
  assert.equal(core.boardName({ thing: THING, name: '<img src=x onerror=alert(1)>' }), THING);
  assert.equal(core.boardName({ thing: THING, name: 'CR-01' }), THING);
  // For a tab or a sentence read out, a thing name is cut to its start; a name never is.
  assert.equal(core.boardName(unnamed, { short: true }), 'cranium-fe5b…');
  assert.equal(core.boardName(named, { short: true }), 'CRVIHAAN01');
  // For a tooltip, both.
  assert.equal(core.boardName(named, { full: true }), `CRVIHAAN01 · ${THING}`);
  assert.equal(core.boardName(unnamed, { full: true }), THING);
  assert.equal(core.boardName(null), '');

  // A name given in the console leads, before the board's own name and its thing name.
  const labelled = { thing: THING, name: 'CRVIHAAN01', label: 'Demo deck 1' };
  assert.equal(core.boardName(labelled), 'Demo deck 1');
  assert.equal(core.boardName(labelled, { full: true }), `Demo deck 1 · ${THING}`);
  assert.equal(core.boardName({ thing: THING, label: 'Bench · left' }), 'Bench · left');
  // One printable line of 1 to 40 characters, as the API keeps it; anything else is no name, and the next one shows.
  for (const label of ['', ' Demo', 'Demo ', 'a\nb', 'tab\there', 'x'.repeat(41), 42, null]) {
    assert.equal(core.isBoardLabel(label), false, JSON.stringify(label));
    assert.equal(core.boardName({ thing: THING, name: 'CRVIHAAN01', label }), 'CRVIHAAN01');
  }
  assert.equal(core.isBoardLabel('x'.repeat(40)), true);
  assert.equal(core.isBoardLabel('Café rack 2'), true);

  // A view that has only the thing name finds the board in the list, or one without a name.
  const other = { thing: 'cranium-00000000000000aa', name: 'CRBENCH02', online: true };
  assert.equal(core.boardOf(other.thing, [named, other]), other);
  assert.deepEqual(core.boardOf('cranium-00000000000000bb', [named, other]), {
    thing: 'cranium-00000000000000bb',
    name: null,
  });
  assert.deepEqual(core.boardOf(THING, null), { thing: THING, name: null });
  assert.equal(core.boardName(core.boardOf(THING, [named])), 'CRVIHAAN01');
});

test('the version is recovered from a deployment id', () => {
  assert.equal(core.versionOfDeployment(DEPLOYMENT), '1.1.0+7');
  assert.equal(core.versionOfDeployment(LARGEST_DEPLOYMENT), '255.255.65535+4294967295');
  assert.equal(core.versionOfDeployment('cranium-999-0-0-b1-20261010T221500Z-ffff'), null);
  assert.equal(core.versionOfDeployment('something else'), null);
  assert.equal(core.versionOfDeployment(null), null);
});

// Routes.

const ROUTES = [
  '#/overview',
  '#/devices',
  `#/devices/${THING}`,
  '#/diagnostics',
  `#/diagnostics/${THING}`,
  '#/events',
  '#/firmware',
  '#/deployments',
  `#/deployments/${DEPLOYMENT}`,
  '#/activity',
];

test('the console has exactly ten kinds of route', () => {
  assert.deepEqual(ROUTES.map(core.parseRoute), [
    { view: 'overview' },
    { view: 'devices' },
    { view: 'device', thing: THING },
    { view: 'diagnostics' },
    { view: 'diagnostics', thing: THING },
    { view: 'events' },
    { view: 'firmware' },
    { view: 'deployments' },
    { view: 'deployment', id: DEPLOYMENT },
    { view: 'activity' },
  ]);
  for (const hash of ROUTES) assert.equal(core.routeHash(core.parseRoute(hash)), hash);
});

test('anything else is not a route, and never becomes one', () => {
  const others = [
    '',
    '#',
    '#/',
    '#overview',
    '/overview',
    '#/Overview',
    '#/overview/',
    '#/overview/x',
    '#/device',
    '#/devices/',
    '#/devices/cranium-xyz',
    `#/devices/${THING}/x`,
    `#/deployments/${THING}`,
    `#/devices/${DEPLOYMENT}`,
    '#/firmware/1.1.0+7',
    '#/settings',
    '#/events/x',
    `#/events/${THING}`,
    '#/diagnostics/cranium-xyz',
    `#/diagnostics/${DEPLOYMENT}`,
    '#//evil.example',
    '#/https://evil.example',
    'https://evil.example/#/overview',
    'javascript:alert(1)',
    '#/overview?next=https://evil.example',
    '#/devices/../firmware',
    null,
    undefined,
    3,
    {},
  ];
  for (const hash of others) {
    assert.equal(core.parseRoute(hash), null, String(hash));
    assert.equal(core.routeHash(core.parseRoute(hash)), '#/overview');
  }
  assert.equal(core.routeHash({ view: 'device', thing: '../../evil' }), '#/overview');
  assert.equal(core.routeHash({ view: 'deployment', id: 'x' }), '#/overview');
  assert.equal(core.routeHash({ view: 'nowhere' }), '#/overview');
});

// Numbers and times.

test('times are told relative to now', () => {
  const now = Date.parse(NOON);
  const ago = (ms) => core.timeAgo(new Date(now - ms).toISOString(), now);
  assert.equal(ago(0), 'just now');
  assert.equal(ago(4999), 'just now');
  assert.equal(ago(-30000), 'just now');
  assert.equal(ago(5000), '5 s ago');
  assert.equal(ago(59999), '59 s ago');
  assert.equal(ago(3 * 60000), '3 min ago');
  assert.equal(ago(59 * 60000), '59 min ago');
  assert.equal(ago(5 * 3600000), '5 h ago');
  assert.equal(ago(3 * 86400000), '3 d ago');
  assert.notEqual(ago(30 * 86400000), '30 d ago');
  assert.equal(core.timeAgo(null, now), '');
  assert.equal(core.timeAgo('not a time', now), '');
  assert.equal(core.exactTime('not a time'), '');
  assert.notEqual(core.exactTime(NOON), '');
});

test('durations, sizes and signal strength read naturally', () => {
  assert.equal(core.duration(42), '42 s');
  assert.equal(core.duration(300), '5 min');
  assert.equal(core.duration(8040), '2 h 14 min');
  assert.equal(core.duration(7200), '2 h');
  assert.equal(core.duration(273600), '3 d 4 h');
  assert.equal(core.duration(-1), '');
  assert.equal(core.duration(null), '');

  assert.equal(core.fileSize(933888), '912 KiB');
  assert.equal(core.fileSize(815284), '796 KiB');
  assert.equal(core.fileSize(512), '512 bytes');
  assert.equal(core.fileSize(2 * 1024 * 1024), '2.00 MiB');
  assert.equal(core.exactBytes(815284), '815,284 bytes');

  assert.deepEqual(core.signalQuality(-52), { bars: 4, label: 'Excellent' });
  assert.deepEqual(core.signalQuality(-67), { bars: 3, label: 'Good' });
  assert.deepEqual(core.signalQuality(-75), { bars: 2, label: 'Fair' });
  assert.deepEqual(core.signalQuality(-90), { bars: 1, label: 'Weak' });
  assert.equal(core.signalQuality(null), null);

  assert.equal(core.plural(1, 'board'), '1 board');
  assert.equal(core.plural(2, 'board'), '2 boards');
  assert.equal(core.plural(0, 'board is', 'boards are'), '0 boards are');
});

test('free text is reduced to one line without control characters', () => {
  assert.equal(core.singleLine('  two\nlines\tand a bell\x07  '), 'two lines and a bell');
  assert.equal(core.singleLine('plain text, with accents: é'), 'plain text, with accents: é');
  assert.equal(core.singleLine('\x00\x1f\x7f\x85'), '');
  assert.equal(core.singleLine(null), '');

  // What the API refuses as a control character is wider than what a keyboard types:
  // the separators and the invisible characters of pasted text go as well.
  assert.equal(core.singleLine('line\u2028separator\u2029here'), 'line separator here');
  assert.equal(core.singleLine('zero\u200bwidth, soft\u00adhyphen, mark\u200f'), 'zerowidth, softhyphen, mark');
  assert.equal(core.singleLine('\ufeffwith a byte order mark'), 'with a byte order mark');
  assert.equal(core.singleLine('half a pair \ud83d and private \ue000'), 'half a pair  and private');
  assert.equal(core.singleLine('rocket \u{1F680}, tick \u2714\ufe0f'), 'rocket \u{1F680}, tick \u2714\ufe0f');
  assert.equal(core.singleLine('joined \u{1F468}\u200d\u{1F469}'), 'joined \u{1F468}\u{1F469}');
});

// Firmware images.

function imageHeader(fields = {}) {
  const { magic = 0x96f3b83d, headerSize = 512, payloadSize = 814000, version = [1, 2, 300, 70000] } = fields;
  const bytes = new Uint8Array(fields.length ?? 64);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, 0x30000, true);
  view.setUint16(8, headerSize, true);
  view.setUint32(12, payloadSize, true);
  view.setUint8(20, version[0]);
  view.setUint8(21, version[1]);
  view.setUint16(22, version[2], true);
  view.setUint32(24, version[3], true);
  return bytes;
}

test('the image header is read at the offsets MCUboot uses', () => {
  assert.deepEqual(core.readImageHeader(imageHeader()), {
    ok: true,
    headerSize: 512,
    payloadSize: 814000,
    version: '1.2.300+70000',
  });
  const largest = imageHeader({ version: [255, 255, 65535, 4294967295] });
  assert.equal(core.readImageHeader(largest).version, '255.255.65535+4294967295');

  // A view into the middle of a larger buffer, and a bare ArrayBuffer.
  const padded = new Uint8Array(100);
  padded.set(imageHeader(), 36);
  assert.equal(core.readImageHeader(padded.subarray(36)).version, '1.2.300+70000');
  assert.equal(core.readImageHeader(imageHeader().buffer).version, '1.2.300+70000');
});

test('a file that is not an image is said to be one', () => {
  assert.equal(core.readImageHeader(new Uint8Array(0)).ok, false);
  assert.equal(core.readImageHeader(imageHeader().subarray(0, 31)).ok, false);
  const wrong = core.readImageHeader(imageHeader({ magic: 0x96f3b83c }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /not an MCUboot image/);
  // The magic number read big endian is not the magic number.
  const bigEndian = Uint8Array.from([0x96, 0xf3, 0xb8, 0x3d, ...new Array(60).fill(0)]);
  assert.equal(core.readImageHeader(bigEndian).ok, false);
});

test('the preview agrees with a real signed image', async (t) => {
  const fixture = new URL('../../api/test/fixtures/valid-1.2.3+4.signed.bin', import.meta.url);
  if (!existsSync(fixture)) {
    t.skip('the firmware fixtures of the API are not present');
    return;
  }
  const bytes = new Uint8Array(readFileSync(fixture));
  assert.deepEqual(core.readImageHeader(bytes), { ok: true, headerSize: 512, payloadSize: 600, version: '1.2.3+4' });
  assert.equal(await core.sha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(core.toBase64(bytes), Buffer.from(bytes).toString('base64'));
});

test('base64 is the standard, padded form at every length', () => {
  for (const length of [0, 1, 2, 3, 4, 0x7fff, 0x8000, 0x8001, 0x10000, 100003]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 31 + 7) & 0xff;
    assert.equal(core.toBase64(bytes), Buffer.from(bytes).toString('base64'), `length ${length}`);
  }
});

test('SHA-256 is computed with the platform, as lowercase hex', async () => {
  assert.equal(
    await core.sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});

test('the recorded file name uses only what the API accepts', () => {
  assert.equal(core.recordedFilename('zephyr.signed.bin'), 'zephyr.signed.bin');
  assert.equal(core.recordedFilename('valid-1.2.3+4.signed.bin'), 'valid-1.2.3_4.signed.bin');
  assert.equal(core.recordedFilename('my build (2).signed.bin'), 'my_build__2_.signed.bin');
  assert.equal(core.recordedFilename('../../etc/passwd'), '.._.._etc_passwd');
  const long = core.recordedFilename(`${'a'.repeat(100)}.signed.bin`);
  assert.equal(long.length, 64);
  assert.equal(long.endsWith('.signed.bin'), true);
  assert.equal(core.recordedFilename(''), 'image.signed.bin');
  for (const name of ['zephyr.signed.bin', 'x y.bin', '<script>.bin', 'é.bin', '']) {
    assert.match(core.recordedFilename(name), /^[A-Za-z0-9._-]{1,64}$/);
  }
});

test('a chosen file is reviewed against the slot and the releases', () => {
  const header = { ok: true, headerSize: 512, payloadSize: 1000, version: '1.2.0+1' };
  const firmware = {
    slotSize: 933888,
    releases: [
      { version: '1.1.0+7', sha256: 'aa' },
      { version: '1.3.0+0', sha256: 'bb' },
      { version: '1.0.0+0', sha256: 'cc' },
    ],
  };
  const review = (changes = {}, known = firmware) =>
    core.reviewImage({ header, size: 1000, digest: 'dd', ...changes }, known);
  const tones = (result) => result.notes.map((note) => note.tone);

  const notAnImage = review({ header: { ok: false, message: 'Not an image.' } });
  assert.deepEqual(notAnImage, { blocked: true, notes: [{ tone: 'bad', text: 'Not an image.' }] });

  assert.equal(review({ size: 933889 }).blocked, true);

  const notNewer = review({ size: 933888 });
  assert.equal(notNewer.blocked, false);
  assert.deepEqual(tones(notNewer), ['good', 'warn']);
  assert.match(notNewer.notes[1].text, /Not newer than 1\.3\.0\+0/);

  assert.deepEqual(tones(review({ header: { ...header, version: '1.10.0+0' } })), ['good', 'good']);
  assert.match(review({ digest: 'aa' }).notes[1].text, /already registered as 1\.1\.0\+7/);
  assert.match(review({ header: { ...header, version: '1.1.0+7' } }).notes[1].text, /can be used once/);
  assert.match(review({ header: { ...header, version: '0.0.0+0' } }).notes[1].text, /never accepted/);
  assert.match(review({}, { slotSize: 933888, releases: [] }).notes[1].text, /first release/);
  // Before the list of releases has arrived nothing is claimed about the slot or the others.
  assert.deepEqual(review({}, null), { blocked: false, notes: [] });

  // What is registered already says for certain that the server will refuse the file.
  assert.equal(review({ digest: 'aa' }).doomed, true, 'the same file');
  assert.equal(review({ header: { ...header, version: '1.1.0+7' } }).doomed, true, 'a version in use');
  assert.equal(notNewer.doomed, true, 'an older version');
  assert.equal(review({ header: { ...header, version: '0.0.0+0' } }).doomed, true, 'version zero');
  assert.equal(review({ header: { ...header, version: '1.10.0+0' } }).doomed, false);
  assert.equal(review({}, { slotSize: 933888, releases: [] }).doomed, false, 'the first release');
});

// Sign-in.

function memory() {
  const items = new Map();
  const writes = [];
  return {
    writes,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem(key, value) {
      writes.push([key, String(value)]);
      items.set(key, String(value));
    },
    removeItem: (key) => items.delete(key),
    clear: () => items.clear(),
    contents: () => Object.fromEntries(items),
  };
}

function reply(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

const TOKENS = {
  access_token: 'ACCESS-TOKEN',
  id_token: 'ID-TOKEN',
  refresh_token: 'REFRESH-TOKEN',
  token_type: 'Bearer',
  expires_in: 3600,
};

/** A browser as far as sign-in is concerned. `answer` decides what each fetch returns. */
function browser(options = {}) {
  const { search = '', hash = '', answer = () => reply(200, TOKENS), storage = memory() } = options;
  const events = [];
  let time = Date.parse(NOON);
  const location = {
    search,
    hash,
    pathname: '/',
    assign: (url) => events.push({ type: 'navigate', url }),
  };
  const history = {
    replaceState(_state, _title, url) {
      events.push({ type: 'replaceState', url });
      location.search = '';
    },
  };
  const fetch = async (url, request = {}) => {
    events.push({ type: 'fetch', url, options: request });
    return answer(url, request);
  };
  const auth = core.createAuth({
    config: CONFIG,
    storage,
    location,
    history,
    fetch,
    crypto: options.crypto ?? globalThis.crypto,
    now: () => time,
  });
  return {
    auth,
    events,
    storage,
    location,
    fetches: () => events.filter((event) => event.type === 'fetch'),
    navigations: () => events.filter((event) => event.type === 'navigate').map((event) => new URL(event.url)),
    pending: () => JSON.parse(storage.contents()['cranium.signin']),
    advance(seconds) {
      time += seconds * 1000;
    },
  };
}

/** Start a sign-in in one tab and return what the login page would send back. */
async function began(route = '#/firmware') {
  const tab = browser();
  await tab.auth.signIn(route);
  const [authorize] = tab.navigations();
  return { storage: tab.storage, state: authorize.searchParams.get('state'), authorize };
}

/** A tab that has just come back from the login page with a code for its own sign-in. */
async function returned(options = {}) {
  const { storage, state } = await began(options.route);
  return browser({ search: `?code=THE-CODE&state=${state}`, storage, ...options });
}

test('sign-in settings are read from the page, or not at all', () => {
  assert.deepEqual(core.readConfig(JSON.stringify(CONFIG)), CONFIG);
  const local = {
    ...CONFIG,
    loginOrigin: 'http://127.0.0.1:8787',
    idpOrigin: 'http://127.0.0.1:8787',
    redirectUri: 'http://127.0.0.1:8787/',
  };
  assert.deepEqual(core.readConfig(JSON.stringify({ ...local, extra: 1 })), local);

  const unusable = [
    undefined,
    null,
    '',
    '%CONFIG%',
    'null',
    '[]',
    '{}',
    JSON.stringify({ ...CONFIG, clientId: '' }),
    JSON.stringify({ ...CONFIG, scope: 5 }),
    JSON.stringify({ ...CONFIG, loginOrigin: 'javascript:alert(1)' }),
    JSON.stringify({ ...CONFIG, loginOrigin: 'https://login.example/path' }),
    JSON.stringify({ ...CONFIG, redirectUri: '/relative' }),
    // The console's own sign-in page needs the pool and the address of its API.
    JSON.stringify({ ...CONFIG, userPoolId: undefined }),
    JSON.stringify({ ...CONFIG, userPoolId: 'Pool0Tests' }),
    JSON.stringify({ ...CONFIG, userPoolId: 'xx-test-1_Pool 0' }),
    JSON.stringify({ ...CONFIG, idpOrigin: undefined }),
    JSON.stringify({ ...CONFIG, idpOrigin: 'https://idp.example/path' }),
    JSON.stringify({ ...CONFIG, idpOrigin: 'javascript:alert(1)' }),
  ];
  for (const text of unusable) assert.equal(core.readConfig(text), null, String(text));
});

test('starting a sign-in sends the browser to the login page with state and an S256 challenge', async () => {
  const tab = browser();
  await tab.auth.signIn(`#/devices/${THING}`);

  assert.equal(tab.fetches().length, 0);
  const [authorize] = tab.navigations();
  assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://login.example/oauth2/authorize');
  const query = authorize.searchParams;
  assert.deepEqual([...query.keys()].sort(), [
    'client_id',
    'code_challenge',
    'code_challenge_method',
    'prompt',
    'redirect_uri',
    'response_type',
    'scope',
    'state',
  ]);
  // Every sign-in asks for the password and the code, also while the login page's cookie is valid.
  assert.equal(query.get('prompt'), 'login');
  assert.equal(query.get('response_type'), 'code');
  assert.equal(query.get('client_id'), 'client-1');
  assert.equal(query.get('redirect_uri'), 'https://console.example/');
  assert.equal(query.get('scope'), 'openid cranium/console');
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.match(query.get('state'), /^[A-Za-z0-9_-]{43}$/);

  const stored = tab.pending();
  assert.deepEqual(Object.keys(stored).sort(), ['route', 'state', 'verifier']);
  assert.equal(stored.state, query.get('state'));
  assert.equal(stored.route, `#/devices/${THING}`);
  assert.match(stored.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(stored.verifier, stored.state);
  assert.equal(query.get('code_challenge'), createHash('sha256').update(stored.verifier).digest('base64url'));
  // The verifier itself never leaves the tab.
  assert.equal(authorize.href.includes(stored.verifier), false);
});

test('state and verifier are 32 bytes each from the CSPRNG, and the challenge matches RFC 7636', async () => {
  // The verifier of RFC 7636 appendix B, as the bytes it is the encoding of.
  const octets = [
    116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105, 214, 191, 240, 91,
    88, 5, 88, 83, 132, 141, 121,
  ];
  const asked = [];
  const crypto = {
    subtle: globalThis.crypto.subtle,
    getRandomValues(array) {
      asked.push(array.length);
      if (asked.length === 2) array.set(octets);
      else array.fill(asked.length);
      return array;
    },
  };
  const tab = browser({ crypto });
  await tab.auth.signIn('#/overview');

  assert.deepEqual(asked, [32, 32]);
  assert.equal(tab.pending().verifier, 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  assert.equal(tab.navigations()[0].searchParams.get('code_challenge'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('two sign-ins never share a state or a verifier', async () => {
  const seen = new Set();
  for (let i = 0; i < 20; i += 1) {
    const tab = browser();
    await tab.auth.signIn('#/overview');
    seen.add(tab.pending().state);
    seen.add(tab.pending().verifier);
  }
  assert.equal(seen.size, 40);
});

test('only a route of the console is remembered for after sign-in', async () => {
  const cases = [
    ['#/firmware', '#/firmware'],
    [`#/deployments/${DEPLOYMENT}`, `#/deployments/${DEPLOYMENT}`],
    ['', '#/overview'],
    ['#/nowhere', '#/overview'],
    ['https://evil.example/', '#/overview'],
    ['#//evil.example', '#/overview'],
    ['javascript:alert(1)', '#/overview'],
    [undefined, '#/overview'],
  ];
  for (const [given, kept] of cases) {
    const tab = browser();
    await tab.auth.signIn(given);
    assert.equal(tab.pending().route, kept, String(given));
  }
});

test('coming back with the right state redeems the code and keeps only the access token', async () => {
  const tab = await returned();
  const outcome = await tab.auth.resume('');
  assert.deepEqual(outcome, { status: 'signed-in', route: '#/firmware' });

  // The address bar is cleaned before anything is requested.
  assert.deepEqual(tab.events[0], { type: 'replaceState', url: '/' });
  assert.equal(
    tab.events.slice(1).every((event) => event.type === 'fetch'),
    true
  );

  const [token] = tab.fetches();
  assert.equal(token.url, 'https://login.example/oauth2/token');
  assert.equal(token.options.method, 'POST');
  assert.equal(token.options.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(token.options.credentials, 'omit');
  const sent = new URLSearchParams(token.options.body);
  assert.deepEqual([...sent.keys()].sort(), ['client_id', 'code', 'code_verifier', 'grant_type', 'redirect_uri']);
  assert.equal(sent.get('grant_type'), 'authorization_code');
  assert.equal(sent.get('client_id'), 'client-1');
  assert.equal(sent.get('code'), 'THE-CODE');
  assert.equal(sent.get('redirect_uri'), 'https://console.example/');
  assert.match(sent.get('code_verifier'), /^[A-Za-z0-9_-]{43}$/);

  // What is left in storage: the access token and when it ends.
  const kept = tab.storage.contents();
  assert.deepEqual(Object.keys(kept), ['cranium.session']);
  assert.deepEqual(JSON.parse(kept['cranium.session']), {
    accessToken: 'ACCESS-TOKEN',
    expiresAt: Date.parse('2026-10-10T13:00:00Z') / 1000,
  });
  assert.equal(tab.auth.accessToken(), 'ACCESS-TOKEN');
  assert.equal(tab.navigations().length, 0);
});

test('the refresh token is revoked at once and never stored, nor the ID token or the code', async () => {
  const tab = await returned();
  await tab.auth.resume('');

  assert.equal(tab.fetches().length, 2);
  const revoke = tab.fetches()[1];
  assert.equal(revoke.url, 'https://login.example/oauth2/revoke');
  assert.equal(revoke.options.method, 'POST');
  assert.equal(revoke.options.credentials, 'omit');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(revoke.options.body)), {
    token: 'REFRESH-TOKEN',
    client_id: 'client-1',
  });
  assert.equal(await tab.auth.revocation(), 'revoked');

  for (const [, value] of tab.storage.writes) {
    for (const secret of ['REFRESH-TOKEN', 'ID-TOKEN', 'THE-CODE']) {
      assert.equal(value.includes(secret), false, `${secret} must never be stored`);
    }
  }
});

test('the hash of the address is kept when the query string is removed', async () => {
  const tab = await returned({ hash: '#/activity' });
  await tab.auth.resume('#/activity');
  assert.deepEqual(tab.events[0], { type: 'replaceState', url: '/#/activity' });
});

test('a reply with an unknown state is discarded without redeeming the code', async () => {
  const { state } = await began();
  const replies = [
    '?code=STOLEN&state=someone-elses',
    '?code=STOLEN',
    `?code=STOLEN&state=${state}x`,
    '?code=STOLEN&state=',
  ];
  for (const search of replies) {
    const tab = browser({ search });
    await tab.auth.signIn('#/firmware');
    tab.events.length = 0;
    const outcome = await tab.auth.resume('');
    assert.deepEqual(outcome, { status: 'signed-out', reason: 'unknown-reply' }, search);
    assert.deepEqual(tab.events, [{ type: 'replaceState', url: '/' }], 'nothing is fetched or navigated');
    assert.deepEqual(tab.storage.contents(), {}, 'the pending sign-in is spent');
  }
  // With nothing pending at all.
  const cold = browser({ search: `?code=STOLEN&state=${state}` });
  assert.deepEqual(await cold.auth.resume(''), { status: 'signed-out', reason: 'unknown-reply' });
  assert.equal(cold.fetches().length, 0);
});

test('a state works once', async () => {
  const { storage, state } = await began();
  const first = browser({ search: `?code=FIRST&state=${state}`, storage });
  assert.equal((await first.auth.resume('')).status, 'signed-in');

  // The same reply again, for instance from the browser's history: the session that
  // exists is kept, but the code is not redeemed a second time.
  const second = browser({ search: `?code=SECOND&state=${state}`, storage });
  assert.deepEqual(await second.auth.resume(''), { status: 'signed-in', route: null });
  assert.equal(second.fetches().length, 0);
});

test('an error from the login page is reported without redeeming anything', async () => {
  const { storage, state } = await began();
  const search = `?error=access_denied&error_description=%3Cb%3Ehello%3C%2Fb%3E&state=${state}`;
  const tab = browser({ search, storage });
  assert.deepEqual(await tab.auth.resume(''), {
    status: 'signed-out',
    reason: 'login-error',
    message: 'access_denied',
  });
  assert.equal(tab.fetches().length, 0);
  assert.deepEqual(storage.contents(), {});

  // An error code that is not a code is not repeated.
  const other = await began();
  const hostile = browser({
    search: `?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E&state=${other.state}`,
    storage: other.storage,
  });
  assert.deepEqual(await hostile.auth.resume(''), { status: 'signed-out', reason: 'login-error', message: '' });
});

test('a failed token request signs nobody in and is not retried', async () => {
  const unreadable = /could not read/;
  const cases = [
    [
      () => reply(400, { error: 'invalid_grant', error_description: '<b>hello</b>' }),
      /refused to issue a token \(invalid_grant\)\.$/,
    ],
    [() => reply(400, { error: '<script>' }), /refused to issue a token\.$/],
    [() => reply(500), /refused to issue a token\.$/],
    [
      () => {
        throw new TypeError('network down');
      },
      /could not be reached/,
    ],
    [() => reply(200, { ...TOKENS, access_token: '' }), unreadable],
    [() => reply(200, { ...TOKENS, access_token: undefined }), unreadable],
    [() => reply(200, { ...TOKENS, token_type: 'mac' }), unreadable],
    [() => reply(200, { ...TOKENS, expires_in: 0 }), unreadable],
    [() => reply(200, { ...TOKENS, expires_in: '3600' }), unreadable],
    [() => new Response('<html>not json</html>', { status: 200 }), unreadable],
  ];
  for (const [answer, message] of cases) {
    const tab = await returned({ answer });
    const outcome = await tab.auth.resume('');
    assert.equal(outcome.status, 'signed-out');
    assert.equal(outcome.reason, 'no-token');
    assert.match(outcome.message, message);
    assert.doesNotMatch(outcome.message, /[<>]/);
    assert.equal(tab.fetches().length, 1);
    assert.deepEqual(tab.storage.contents(), {});
    assert.equal(tab.auth.accessToken(), null);
    assert.equal(tab.navigations().length, 0);
  }
});

test('how the revocation went is known even when its reply cannot be read', async () => {
  const run = async (answerRevoke) => {
    const answer = (url, options) => (url.endsWith('/oauth2/token') ? reply(200, TOKENS) : answerRevoke(options));
    const tab = await returned({ answer });
    await tab.auth.resume('');
    return { result: await tab.auth.revocation(), revokes: tab.fetches().slice(1) };
  };

  assert.equal((await run(() => reply(200))).result, 'revoked');
  assert.equal((await run(() => reply(400, { error: 'invalid_request' }))).result, 'refused');

  // The reply may not be read across origins: the request is sent once more without
  // asking to read it, which succeeds if the network does.
  const blocked = await run((options) => {
    if (options.mode !== 'no-cors') throw new TypeError('Failed to fetch');
    return reply(200);
  });
  assert.equal(blocked.result, 'sent');
  assert.equal(blocked.revokes.length, 2);
  assert.equal(blocked.revokes[1].options.mode, 'no-cors');
  assert.equal(blocked.revokes[1].options.body, blocked.revokes[0].options.body);

  const offline = await run(() => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(offline.result, 'failed');

  // Without a refresh token in the reply there is nothing to revoke.
  const none = await returned({ answer: () => reply(200, { ...TOKENS, refresh_token: undefined }) });
  await none.auth.resume('');
  assert.equal(await none.auth.revocation(), 'none');
  assert.equal(none.fetches().length, 1);
});

test("without a session, loading the page asks for a sign-in on the console's own page, and goes nowhere", async () => {
  const tab = browser({ hash: `#/devices/${THING}` });
  assert.deepEqual(await tab.auth.resume(), { status: 'sign-in' });
  // Nothing is asked of anybody, the address stays as it is, and no sign-in is pending.
  assert.deepEqual(tab.events, []);
  assert.equal(tab.location.hash, `#/devices/${THING}`);
  assert.deepEqual(tab.storage.contents(), {});
});

test('with a session, loading the page asks nobody', async () => {
  const signedIn = await returned();
  await signedIn.auth.resume('');

  const tab = browser({ storage: signedIn.storage, hash: '#/activity' });
  assert.deepEqual(await tab.auth.resume('#/activity'), { status: 'signed-in', route: null });
  assert.deepEqual(tab.events, []);
});

test('the session ends with the token, and is renewed a minute before', async () => {
  const tab = await returned();
  await tab.auth.resume('');

  assert.equal(tab.auth.secondsLeft(), 3600);
  assert.equal(tab.auth.needsRenewal(), false);
  assert.equal(tab.auth.signedInWithin(30), true);
  tab.advance(31);
  assert.equal(tab.auth.signedInWithin(30), false);
  tab.advance(3508);
  assert.equal(tab.auth.secondsLeft(), 61);
  assert.equal(tab.auth.needsRenewal(), false);
  tab.advance(1);
  assert.equal(tab.auth.needsRenewal(), true);
  assert.equal(tab.auth.accessToken(), 'ACCESS-TOKEN');
  tab.advance(60);
  assert.equal(tab.auth.accessToken(), null);

  // A page loaded with less than a minute left asks for a sign-in straight away.
  const late = browser({ storage: tab.storage });
  late.advance(3600 - 30);
  assert.deepEqual(await late.auth.resume(), { status: 'sign-in' });
  assert.equal(late.storage.contents()['cranium.session'], undefined);
  assert.deepEqual(late.events, []);
});

test('a damaged session record counts as none', async () => {
  const damaged = [
    '',
    'null',
    '[]',
    '{}',
    'not json',
    JSON.stringify({ accessToken: 5, expiresAt: 9e9 }),
    JSON.stringify({ accessToken: 'x', expiresAt: 'soon' }),
    JSON.stringify({ accessToken: '', expiresAt: 9e9 }),
  ];
  for (const value of damaged) {
    const storage = memory();
    storage.setItem('cranium.session', value);
    const tab = browser({ storage });
    assert.equal(tab.auth.accessToken(), null, value);
    assert.equal(tab.auth.needsRenewal(), true);
    assert.equal(tab.auth.signedInWithin(30), false);
  }
});

test('signing out clears the tab and ends the session at the login pages', async () => {
  const tab = await returned();
  const { storage } = tab;
  await tab.auth.resume('');
  storage.setItem('something.else', 'left by another script');

  tab.auth.signOut();
  assert.deepEqual(storage.contents(), { 'cranium.signedout': '1' });
  assert.equal(tab.auth.accessToken(), null);
  const [logout] = tab.navigations();
  assert.equal(`${logout.origin}${logout.pathname}`, 'https://login.example/logout');
  assert.deepEqual(Object.fromEntries(logout.searchParams), {
    client_id: 'client-1',
    logout_uri: 'https://console.example/',
  });

  // Back from the login pages: signed out, and no sign-in starts by itself.
  const back = browser({ storage });
  assert.deepEqual(await back.auth.resume(''), { status: 'signed-out', reason: 'signed-out' });
  assert.deepEqual(back.events, []);
  assert.deepEqual(storage.contents(), {});
  // The next load is an ordinary one.
  assert.deepEqual(await browser({ storage }).auth.resume(''), { status: 'sign-in' });
});

// The API client.

function client({ answers, token = 'TOKEN-1' }) {
  const calls = [];
  const pauses = [];
  let refused = 0;
  const queue = [...answers];
  const api = core.createApi({
    auth: { accessToken: () => token },
    crypto: globalThis.crypto,
    clock: core.createClock(),
    onUnauthorized: () => {
      refused += 1;
    },
    pause: async (ms) => {
      pauses.push(ms);
    },
    fetch: async (path, options) => {
      calls.push({ path, options });
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { api, calls, pauses, refused: () => refused };
}

/** The API client with a single reply waiting for it. */
const answering = (status, body) => client({ answers: [reply(status, body)] });

const failure = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the request to fail');
};

test('requests carry the access token and nothing else that identifies the browser', async () => {
  const { api, calls } = answering(200, { devices: [], generatedAt: NOON });
  assert.deepEqual(await api.devices(), { devices: [], generatedAt: NOON });
  assert.equal(calls[0].path, '/api/devices');
  assert.equal(calls[0].options.method, 'GET');
  assert.deepEqual(calls[0].options.headers, { authorization: 'Bearer TOKEN-1', accept: 'application/json' });
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.body, undefined);
});

test('without a token nothing is sent', async () => {
  const { api, calls, refused } = client({ answers: [], token: null });
  const error = await failure(api.devices());
  assert.equal(error.status, 401);
  assert.equal(calls.length, 0);
  assert.equal(refused(), 1);
});

test('a 401 is not retried and is reported so that sign-in can start again', async () => {
  const { api, calls, refused } = answering(401, { message: 'Unauthorized' });
  const error = await failure(api.firmware());
  assert.equal(error instanceof core.ApiError, true);
  assert.equal(error.status, 401);
  assert.equal(calls.length, 1);
  assert.equal(refused(), 1);
});

test('a GET is tried three times on 429, 502, 503 and 504, with a growing, jittered pause', async () => {
  for (const status of [429, 502, 503, 504]) {
    const busy = () => reply(status, { message: 'Busy' });
    const { api, calls, pauses } = client({ answers: [busy(), busy(), reply(200, { deployments: [] })] });
    assert.deepEqual(await api.deployments(), []);
    assert.equal(calls.length, 3, String(status));
    assert.equal(pauses.length, 2);
    assert.equal(pauses[0] >= 200 && pauses[0] < 600, true, `first pause ${pauses[0]}`);
    assert.equal(pauses[1] >= 400 && pauses[1] < 1200, true, `second pause ${pauses[1]}`);
  }

  const down = () => reply(503, { message: 'Service Unavailable' });
  const { api, calls } = client({ answers: [down(), down(), down()] });
  const error = await failure(api.deployments());
  assert.equal(calls.length, 3);
  assert.equal(error.status, 503);
  assert.equal(error.message, 'Service Unavailable (HTTP 503).');
});

test('a GET is not retried on other failures', async () => {
  for (const status of [400, 403, 404, 409, 422, 500]) {
    const { api, calls, pauses } = answering(status, { error: { code: 'some_code', message: 'No.' } });
    const error = await failure(api.devices());
    assert.equal(calls.length, 1, String(status));
    assert.equal(pauses.length, 0);
    assert.equal(error.status, status);
  }
});

const SOME_DEPLOYMENT = {
  id: DEPLOYMENT,
  version: '1.1.0+7',
  status: 'IN_PROGRESS',
  things: [THING],
  executions: [],
};

test('a POST is retried on 429 only', async () => {
  const throttled = () => reply(429, { message: 'Too Many Requests' });
  const twice = client({ answers: [throttled(), throttled(), reply(200, { deployment: SOME_DEPLOYMENT })] });
  assert.equal((await twice.api.cancel(DEPLOYMENT, true)).id, DEPLOYMENT);
  assert.equal(twice.calls.length, 3);
  assert.deepEqual(JSON.parse(twice.calls[0].options.body), { force: true });
  assert.equal(twice.calls[0].options.headers['content-type'], 'application/json');

  for (const status of [500, 502, 503, 504]) {
    const { api, calls } = answering(status, { message: 'Bad Gateway' });
    await failure(api.cancel(DEPLOYMENT, false));
    assert.equal(calls.length, 1, String(status));
  }
});

test("a failed request carries the server's own message", async () => {
  const busy = {
    code: 'device_busy',
    message: 'A board still has an unfinished update.',
    requestId: 'req-7',
    details: [{ thing: THING, deployment: DEPLOYMENT }, { thing: '<img>', deployment: 'x' }, null],
  };
  const { api } = answering(409, { error: busy });
  const error = await failure(api.deploy({ version: '1.1.0+7', things: [THING] }));
  assert.equal(error.status, 409);
  assert.equal(error.code, 'device_busy');
  assert.equal(error.message, 'A board still has an unfinished update.');
  assert.equal(error.requestId, 'req-7');
  assert.deepEqual(core.busyBoards(error), [{ thing: THING, deployment: DEPLOYMENT }]);
  assert.deepEqual(core.busyBoards(new Error('other')), []);

  const gateway = await failure(answering(403, { message: 'Forbidden' }).api.me());
  assert.equal(gateway.message, 'Forbidden (HTTP 403).');
  assert.equal(gateway.code, 'gateway');

  const page = new Response('<html>oops</html>', { status: 500 });
  const bare = await failure(client({ answers: [page] }).api.me());
  assert.equal(bare.message, 'The server answered with HTTP 500.');

  const offline = new TypeError('Failed to fetch');
  assert.equal((await failure(client({ answers: [offline] }).api.me())).code, 'network');
  const slow = new DOMException('timed out', 'TimeoutError');
  assert.equal((await failure(client({ answers: [slow] }).api.me())).code, 'timeout');
  const garbled = new Response('not json', { status: 200 });
  assert.equal((await failure(client({ answers: [garbled] }).api.me())).code, 'bad_response');
});

test('names are checked before they are put into a path', async () => {
  const { api, calls } = client({ answers: [] });
  const attempts = [
    () => api.device('../firmware'),
    () => api.device(`${THING}/../../me`),
    () => api.device(''),
    () => api.deployment('cranium-1'),
    () => api.deployment(`${DEPLOYMENT}?x=1`),
    () => api.cancel('../../firmware/1.0.0+1/revoke', true),
    () => api.revoke('1.0.0', 'reason'),
    () => api.revoke('1.0.0+1/../..', 'reason'),
    () => api.deploy({ version: 'latest', things: [THING] }),
    () => api.deploy({ version: '1.0.0+1', things: [THING, 'cranium-*'] }),
    () => api.audit({ before: 'a b' }),
    () => api.audit({ before: '../x' }),
  ];
  for (const attempt of attempts) {
    assert.equal((await failure(attempt())) instanceof core.ApiError, true);
  }
  assert.equal(calls.length, 0);
});

test('a deployment to several boards answers with its rollout, and the page is told which (console 2.30.1)', async () => {
  const rollout = 'rol-20261124T120000Z-0a1b2c';
  const { api, calls } = client({
    answers: [
      reply(201, { deployment: SOME_DEPLOYMENT, rollout: { id: rollout, stage: 'canary' } }),
      reply(201, { deployment: SOME_DEPLOYMENT }),
      reply(201, { deployment: SOME_DEPLOYMENT, rollout: { id: 'not a rollout' } }),
    ],
  });
  const staged = await api.deploy({ version: '1.1.0+7', things: [THING, 'cranium-0123456789abcdef'] });
  assert.equal(staged.rollout, rollout);
  assert.equal(staged.id, SOME_DEPLOYMENT.id);
  assert.equal((await api.deploy({ version: '1.1.0+7', things: [THING] })).rollout, undefined);
  assert.equal((await api.deploy({ version: '1.1.0+7', things: [THING] })).rollout, undefined);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    version: '1.1.0+7',
    things: [THING, 'cranium-0123456789abcdef'],
  });
  assert.equal(
    core.REFUSAL_WORDS.invalid_canaryMinutes,
    'The canary’s time limit was not a whole number of minutes from 3 to 30'
  );
});

test('paths and bodies are what the API expects', async () => {
  const deployment = { deployment: SOME_DEPLOYMENT };
  const revokedRelease = {
    version: '1.1.0+7',
    status: 'revoked',
    revoked: { by: { sub: 's', email: 'e' }, at: NOON, reason: 'r' },
  };
  const { api, calls } = client({
    answers: [
      reply(200, { device: { thing: THING }, certificates: [], executions: [] }),
      reply(200, deployment),
      reply(200, { entries: [], next: null }),
      reply(200, { entries: [], next: null }),
      reply(201, deployment),
      reply(201, deployment),
      reply(200, deployment),
      reply(200, { release: revokedRelease, cancelled: [DEPLOYMENT, 'not-an-id'] }),
    ],
  });

  await api.device(THING);
  await api.deployment(DEPLOYMENT);
  await api.audit();
  await api.audit({ limit: 6, before: 'MjAyNi0xMC0xMA_-' });
  await api.deploy({ version: '1.1.0+7', things: [THING], note: 'a note' });
  await api.deploy({ version: '1.1.0+7', things: [THING], note: '' });
  await api.cancel(DEPLOYMENT, false);
  const revoked = await api.revoke('1.1.0+7', 'the reason');

  assert.deepEqual(
    calls.map((call) => `${call.options.method} ${call.path}`),
    [
      `GET /api/devices/${THING}`,
      `GET /api/deployments/${DEPLOYMENT}`,
      'GET /api/audit?limit=50',
      'GET /api/audit?limit=6&before=MjAyNi0xMC0xMA_-',
      'POST /api/deployments',
      'POST /api/deployments',
      `POST /api/deployments/${DEPLOYMENT}/cancel`,
      'POST /api/firmware/1.1.0+7/revoke',
    ]
  );
  const sent = (index) => JSON.parse(calls[index].options.body);
  assert.deepEqual(sent(4), { version: '1.1.0+7', things: [THING], note: 'a note' });
  assert.deepEqual(sent(5), { version: '1.1.0+7', things: [THING] });
  assert.deepEqual(sent(6), { force: false });
  assert.deepEqual(sent(7), { reason: 'the reason' });
  assert.deepEqual(revoked.cancelled, [DEPLOYMENT]);
  assert.equal(revoked.release.revoked.reason, 'r');
});

test('what a board reports is cut down to known shapes', async () => {
  const hostile = {
    thing: THING,
    online: 'yes',
    lastSeen: 'not a date',
    fw: { version: '<script>alert(1)</script>', confirmed: 1 },
    ota: {
      state: '<img src=x onerror=alert(1)>',
      job: '../../etc/passwd',
      progress: 4000,
      last: 'none\u202eevil',
      error: `${'x'.repeat(200)}\x07`,
    },
    rssi: 12,
    uptime: -5,
    name: '<img src=x onerror=alert(1)>',
    // A right-to-left override would turn the name around on the page.
    label: 'Demo\u202e1kced',
    extra: { nested: true },
  };
  const honest = {
    thing: THING,
    online: true,
    lastSeen: NOON,
    fw: { version: '1.0.0+3', confirmed: true },
    ota: { state: 'downloading', job: DEPLOYMENT, progress: 40, last: 'none', error: '' },
    rssi: -52,
    uptime: 8040,
  };
  const { api } = answering(200, { devices: [hostile, { thing: 7 }, honest], generatedAt: 5 });
  const { devices, generatedAt } = await api.devices();

  assert.equal(generatedAt, null);
  assert.equal(devices.length, 2, 'a row without a name is dropped');
  const [bad, good] = devices;
  assert.deepEqual(Object.keys(bad).sort(), [
    'beat',
    'bt',
    'diag',
    'diary',
    'fw',
    'label',
    'lastSeen',
    'location',
    'name',
    'online',
    'ota',
    'position',
    'rssi',
    'silent',
    'stuck',
    'thing',
    'uptime',
    'window',
  ]);
  // Its time, and how long it has been silent, are whole seconds in range or nothing (boardsCheckIn).
  assert.deepEqual([bad.window, bad.silent, bad.beat], [null, null, null]);
  const timed = async (window, silent) => {
    const [device] = (await answering(200, { devices: [{ ...honest, window, silent }] }).api.devices()).devices;
    return [device.window, device.silent];
  };
  assert.deepEqual(await timed(13, 5), [13, 5]);
  assert.deepEqual(await timed(90, 0), [90, 0]);
  assert.deepEqual(await timed(0, -1), [null, null]);
  assert.deepEqual(await timed('13', '5'), [null, null]);
  assert.deepEqual(await timed(12.5, 4.5), [null, null]);
  assert.deepEqual(await timed(3601, 2 ** 33), [null, null]);
  // The pace of its light heartbeat, as the API says it: 1 to 60 s, or none. The page reads it as it reads
  // every member of a board, and goes by the time alone.
  const paced = async (beat) =>
    (await answering(200, { devices: [{ ...honest, beat }] }).api.devices()).devices[0].beat;
  assert.equal(await paced(5), 5);
  assert.equal(await paced(1), 1);
  assert.equal(await paced(60), 60);
  for (const beat of [0, 61, 2.5, '5', null, undefined, {}]) assert.equal(await paced(beat), null, String(beat));
  // A board that says a pace but was busy when it stopped has 90 s: it is left to the page's own pace.
  assert.equal(core.boardsCheckIn([{ online: false, window: 90, silent: 95, beat: 5 }], 0), 0);
  // No position, and nothing said of where it is (docs/fleet.md).
  assert.deepEqual([bad.position, bad.location], [null, { status: 'none', at: null, apCount: null, checkedAt: null }]);
  assert.deepEqual([bad.name, bad.stuck, bad.diag, bad.diary, bad.bt], [null, null, null, null, null]);
  assert.equal(bad.online, false);
  assert.equal(bad.lastSeen, null);
  assert.equal(bad.fw, null);
  assert.equal(bad.rssi, null);
  assert.equal(bad.uptime, null);
  assert.equal(bad.ota.job, null);
  assert.equal(bad.ota.progress, 0);
  assert.equal(bad.ota.state.length <= 24, true);
  assert.equal(bad.ota.last, 'none?evil');
  assert.equal(bad.label, null);
  assert.equal(bad.ota.error.length, 64);
  assert.match(bad.ota.error, /^[\x20-\x7e]*$/);
  assert.deepEqual(good, {
    ...honest,
    name: null,
    label: null,
    // An API before console 2.31.26 says none of the three.
    window: null,
    silent: null,
    beat: null,
    stuck: null,
    diag: null,
    diary: null,
    bt: null,
    position: null,
    location: { status: 'none', at: null, apCount: null, checkedAt: null },
  });

  // From firmware 1.11.4 a board reports its own name; only letters and digits, at most 32, are one.
  const names = ['CRVIHAAN01', 'A'.repeat(33), 'CR 01', 'CR\u202e01', 7, null];
  const { api: named } = answering(200, { devices: names.map((name) => ({ ...honest, name })) });
  assert.deepEqual(
    (await named.devices()).devices.map((device) => device.name),
    ['CRVIHAAN01', null, null, null, null, null]
  );
});

test('what a board reports beside its heartbeat is read field by field, and nothing else of it', async () => {
  const board = {
    thing: THING,
    online: true,
    lastSeen: NOON,
    fw: null,
    ota: null,
    rssi: -52,
    uptime: 60,
    stuck: { count: 2, reason: 'wifi_silent' },
    diag: { mac: 'f4:ce:36:12:34:56', channel: 6, heap: { free: 21312, least: 9840, size: 44240 }, at: NOON },
    diary: { boots: 9, entries: [{ version: '1.10.0+0', cause: '10', causes: ['watchdog'], stage: 4 }] },
    bt: { from: '1.5.0+0', to: '1.6.0+0', result: 'succeeded', proof: 'person', count: 3 },
    btpair: { name: 'Cranium-1A2B', passkey: '480913' },
  };
  const hostile = {
    thing: THING,
    stuck: { count: -1, reason: 'Bad' },
    diag: { mac: '<b>', channel: 999, heap: { free: 50, least: 10, size: 20 }, at: 'never' },
    diary: { boots: 'x', entries: [] },
    bt: { from: '1', to: '2', result: 'succeeded' },
  };
  const odd = {
    thing: THING,
    diary: {
      boots: 3,
      entries: [
        { version: '1.0.0+0', cause: 'zz', causes: [], stage: 1 },
        { version: '1.0.0+0', cause: '4', causes: ['brownout', 'rm -rf'], stage: 2 },
      ],
    },
  };
  const { api } = answering(200, { devices: [board, hostile, odd] });
  const [read, bad, partial] = (await api.devices()).devices;
  assert.deepEqual(read.stuck, board.stuck);
  assert.deepEqual(read.diag, board.diag);
  assert.deepEqual(read.diary, board.diary);
  assert.deepEqual(read.bt, board.bt);
  assert.equal(JSON.stringify(read).includes('480913'), false);
  assert.deepEqual([bad.stuck, bad.diary, bad.bt], [null, null, null]);
  assert.deepEqual(bad.diag, { mac: null, channel: null, heap: null, at: null });
  assert.deepEqual(partial.diary, {
    boots: 3,
    entries: [{ version: '1.0.0+0', cause: '4', causes: ['brownout'], stage: 2 }],
  });
});

test('the event log is read event by event: a board, a time and a kind, or it is left out', async () => {
  const event = {
    thing: THING,
    at: NOON,
    id: 'a1b2c3',
    kind: 'update',
    what: 'result',
    level: 'warn',
    text: 'Update to 1.2.3+5 failed: download_failed',
    result: 'failed',
    error: 'download_failed',
    job: DEPLOYMENT,
    progress: 40,
    admin: true,
  };
  const { api, calls } = answering(200, {
    events: [
      event,
      { ...event, thing: 'nope' },
      { ...event, kind: 'gossip' },
      { ...event, at: 'soon' },
      'x',
      { ...event, text: 'line\u0007bell', level: 'panic', job: '../x', id: '<>' },
    ],
    cursor: 'abc_DEF-1',
    from: NOON,
    to: NOON,
  });
  const read = await api.events({ from: NOON, to: NOON, thing: THING, kinds: ['update', 'restart'], cursor: 'xyz' });
  assert.deepEqual(read.events[0], {
    thing: THING,
    at: NOON,
    id: 'a1b2c3',
    kind: 'update',
    what: 'result',
    level: 'warn',
    text: 'Update to 1.2.3+5 failed: download_failed',
    result: 'failed',
    error: 'download_failed',
    job: DEPLOYMENT,
    progress: 40,
  });
  assert.equal(read.events.length, 2);
  assert.deepEqual(
    [read.events[1].text, read.events[1].level, read.events[1].id, read.events[1].job],
    ['line?bell', 'info', '000000', undefined]
  );
  assert.equal(read.cursor, 'abc_DEF-1');
  const asked = new URL(calls[0].path, 'https://console.test');
  assert.equal(asked.pathname, '/api/events');
  assert.deepEqual(Object.fromEntries(asked.searchParams), {
    from: NOON,
    to: NOON,
    thing: THING,
    kinds: 'update,restart',
    cursor: 'xyz',
  });
  await assert.rejects(api.events({ from: NOON, to: NOON, kinds: ['gossip'] }), /not valid/);
  await assert.rejects(api.events({ from: 'soon', to: NOON }), /not valid/);

  // A name the board reported, or changed, comes with its event; one that is not a name does not.
  const renamed = {
    ...event,
    kind: 'health',
    what: 'named',
    level: 'info',
    text: 'Name changed from CRVIHAAN01 to CRBENCH02',
  };
  const { api: names } = answering(200, {
    events: [
      { ...renamed, name: 'CRBENCH02', nameBefore: 'CRVIHAAN01' },
      { ...renamed, name: '<b>', nameBefore: 'x'.repeat(33) },
    ],
  });
  const [kept, dropped] = (await names.events({ from: NOON, to: NOON })).events;
  assert.deepEqual([kept.name, kept.nameBefore], ['CRBENCH02', 'CRVIHAAN01']);
  assert.deepEqual([Object.hasOwn(dropped, 'name'), Object.hasOwn(dropped, 'nameBefore')], [false, false]);
});

test("a board's readings are read with their times, and a reading that is not one is left out", async () => {
  const { api, calls } = answering(200, {
    samples: [
      { at: NOON, rssi: -60, uptime: 5, heapFree: 100, heapLeast: 50 },
      { at: 'x', rssi: -1 },
      { at: NOON, rssi: 7, heapFree: -1 },
    ],
    hours: 24,
    bucketSeconds: 0,
    from: NOON,
    to: NOON,
  });
  const read = await api.samples(THING, 24);
  assert.deepEqual(read.samples, [
    { at: NOON, rssi: -60, uptime: 5, heapFree: 100, heapLeast: 50 },
    { at: NOON, rssi: null, uptime: null, heapFree: null, heapLeast: null },
  ]);
  assert.equal(calls[0].path, `/api/devices/${THING}/samples?hours=24`);
  await assert.rejects(api.samples(THING, 200), /not valid/);
  await assert.rejects(api.samples('board', 24), /not valid/);
});

test("a board's reason and note are plain ASCII and short", async () => {
  const execution = {
    thing: THING,
    status: 'FAILED',
    phase: 'failed',
    progress: 'half',
    reason: 'café\u202e<script>',
    detail: 'y'.repeat(300),
    ranAtEnd: '9.9.9',
    reported: 'latest',
    online: 1,
    queuedAt: NOON,
    startedAt: null,
    lastUpdatedAt: 'x',
    secondsLeft: -3,
  };
  const { api } = answering(200, {
    deployment: {
      id: DEPLOYMENT,
      version: '1.1.0+7',
      status: 'COMPLETED',
      createdAt: NOON,
      completedAt: null,
      createdBy: null,
      note: 4,
      things: [THING, 9],
      counts: { failed: 1, queued: 'many' },
      executions: [execution, { thing: null }],
    },
  });
  const deployment = await api.deployment(DEPLOYMENT);

  assert.deepEqual(deployment.things, [THING]);
  assert.equal(deployment.note, '');
  assert.deepEqual(deployment.counts, {
    queued: 0,
    inProgress: 0,
    succeeded: 0,
    failed: 1,
    rejected: 0,
    canceled: 0,
    timedOut: 0,
    removed: 0,
  });
  assert.equal(deployment.executions.length, 1);
  const [read] = deployment.executions;
  assert.equal(read.reason, 'caf??<script>');
  assert.equal(read.detail.length, 96);
  assert.equal(read.ranAtEnd, null);
  assert.equal(read.reported, null);
  assert.equal(read.progress, null);
  assert.equal(read.online, false);
  assert.equal(read.lastUpdatedAt, null);
  assert.equal(read.secondsLeft, null);
});

test('a reply with the wrong outline is an error, not a blank page', async () => {
  const cases = [
    [(api) => api.devices(), { devices: 'none' }],
    [(api) => api.devices(), []],
    [(api) => api.devices(), null],
    [(api) => api.device(THING), { device: null, certificates: [], executions: [] }],
    [(api) => api.firmware(), { releases: {} }],
    [(api) => api.deployments(), { deployments: null }],
    [(api) => api.deployment(DEPLOYMENT), { deployment: [] }],
    [(api) => api.deployment(DEPLOYMENT), { deployment: { id: DEPLOYMENT } }],
    [(api) => api.audit(), { entries: 5 }],
    [(api) => api.me(), 'text'],
  ];
  for (const [call, body] of cases) {
    const error = await failure(call(answering(200, body).api));
    assert.equal(error.code, 'bad_response', JSON.stringify(body));
  }
});

test('releases, the audit log and the caller are read field by field', async () => {
  const release = {
    version: '1.1.0+7',
    size: 815284,
    sha256: 'a'.repeat(64),
    imageHash: 'b'.repeat(64),
    keyHash: 'c'.repeat(64),
    payloadSize: 814000,
    headerSize: 512,
    loadAddress: 196608,
    filename: 'zephyr.signed.bin',
    notes: 'n',
    uploadedBy: { sub: 's', email: 'e', role: 'x' },
    uploadedAt: NOON,
    status: 'anything else',
    revoked: null,
    extra: 1,
  };
  const entry = {
    at: NOON,
    actor: { sub: 's', email: 'e' },
    action: 'firmware.upload',
    target: '1.1.0+7',
    outcome: 'ok',
    detail: { size: 815284, nested: { a: 1 }, code: 'x' },
    requestId: 'r-1',
  };
  const { api } = client({
    answers: [
      reply(200, { releases: [release], signingKey: { fingerprint: 'd'.repeat(64) }, slotSize: 933888 }),
      reply(200, { entries: [entry], next: 'not a cursor!' }),
      reply(200, { sub: 's', email: 'e', groups: ['release-managers', 4], canWrite: 'yes', expiresAt: 1 }),
    ],
  });

  const firmware = await api.firmware();
  assert.equal(firmware.fingerprint, 'd'.repeat(64));
  assert.equal(firmware.slotSize, 933888);
  assert.equal(firmware.releases[0].status, 'revoked', 'only "active" counts as active');
  assert.deepEqual(firmware.releases[0].uploadedBy, { sub: 's', email: 'e' });
  assert.equal('extra' in firmware.releases[0], false);

  const audit = await api.audit();
  assert.deepEqual(audit.entries[0].detail, [
    ['size', '815284'],
    ['code', 'x'],
  ]);
  assert.equal(audit.next, null);

  assert.deepEqual(await api.me(), {
    sub: 's',
    email: 'e',
    groups: ['release-managers'],
    canWrite: false,
    // The console's own version and commit (docs/versions.md): none in this answer.
    console: { version: null, commit: null },
  });
});

test('uploading reports progress and returns the release', async () => {
  const sent = [];
  const answers = [
    { status: 429, body: { message: 'Too Many Requests' } },
    { status: 201, body: { release: { version: '1.2.3+4', status: 'active', size: 1264 } } },
    { status: 422, body: { error: { code: 'wrong_key', message: 'Signed with a different key' } } },
  ];
  // The little of XMLHttpRequest the upload uses.
  class Request {
    constructor() {
      this.headers = {};
      this.upload = {};
    }

    open(method, path) {
      this.method = method;
      this.path = path;
    }

    setRequestHeader(name, value) {
      this.headers[name] = value;
    }

    getResponseHeader() {
      return null;
    }

    send(body) {
      sent.push(this);
      this.body = body;
      const answer = answers.shift();
      this.upload.onprogress({ lengthComputable: true, loaded: 50, total: 200 });
      this.upload.onload();
      this.status = answer.status;
      this.responseText = JSON.stringify(answer.body);
      this.onload();
    }
  }
  const progress = [];
  const pauses = [];
  const api = core.createApi({
    auth: { accessToken: () => 'TOKEN-1' },
    XMLHttpRequest: Request,
    crypto: globalThis.crypto,
    clock: core.createClock(),
    onUnauthorized: () => {},
    pause: async (ms) => {
      pauses.push(ms);
    },
    fetch: async () => {
      throw new Error('the upload does not use fetch');
    },
  });

  const image = { filename: 'zephyr.signed.bin', notes: '', data: 'AAAA' };
  const release = await api.upload(image, (step) => progress.push(step));
  assert.equal(release.version, '1.2.3+4');
  assert.equal(sent.length, 2, 'a throttled upload is sent again');
  assert.equal(pauses.length, 1);
  assert.equal(sent[1].method, 'POST');
  assert.equal(sent[1].path, '/api/firmware');
  assert.equal(sent[1].headers.authorization, 'Bearer TOKEN-1');
  assert.equal(sent[1].headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(sent[1].body), { filename: 'zephyr.signed.bin', data: 'AAAA' });
  assert.deepEqual(progress.slice(-3), [
    { stage: 'sending', sent: 0 },
    { stage: 'sending', sent: 0.25 },
    { stage: 'checking', sent: 1 },
  ]);

  const refused = await failure(api.upload({ ...image, notes: 'with notes' }));
  assert.equal(refused.status, 422);
  assert.equal(refused.code, 'wrong_key');
  assert.equal(refused.message, 'Signed with a different key');
  assert.equal(JSON.parse(sent[2].body).notes, 'with notes');
});

test("a clock that is far off is corrected from the server's Date header", () => {
  let local = Date.parse('2026-10-10T10:00:00Z');
  const clock = core.createClock(() => local);
  assert.equal(clock.now(), local);
  clock.observe('Sat, 10 Oct 2026 10:00:02 GMT');
  assert.equal(clock.now(), local, 'a couple of seconds is within what the header can tell');
  clock.observe('Sat, 10 Oct 2026 12:00:00 GMT');
  assert.equal(clock.now(), Date.parse(NOON));
  local += 5000;
  assert.equal(clock.now(), Date.parse('2026-10-10T12:00:05Z'));
  clock.observe(null);
  clock.observe('yesterday-ish');
  assert.equal(clock.now(), Date.parse('2026-10-10T12:00:05Z'));
});

// Polling.

test('a deployment is polled every 3 s while a board can move, every 10 s while it cannot, otherwise not', () => {
  assert.equal(core.pollInterval(['SUCCEEDED', 'IN_PROGRESS', 'QUEUED']), 3000);
  assert.equal(core.pollInterval(['QUEUED', 'IN_PROGRESS']), 3000);
  assert.equal(core.pollInterval(['SUCCEEDED', 'QUEUED', 'FAILED']), 10000);
  const finished = ['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'REJECTED', 'REMOVED', 'CANCELED'];
  for (const status of [...finished, null, 'SOMETHING_NEW']) {
    assert.equal(core.pollInterval([status]), 0, String(status));
  }
  assert.equal(core.pollInterval([]), 0);

  const counts = (values) => ({ counts: { queued: 0, inProgress: 0, succeeded: 0, ...values } });
  assert.equal(core.summaryActivity(counts({ inProgress: 1, queued: 3 })), 'IN_PROGRESS');
  assert.equal(core.summaryActivity(counts({ queued: 3 })), 'QUEUED');
  assert.equal(core.summaryActivity(counts({ succeeded: 2 })), null);
  // Someone may be standing at a board that is online: the summary is watched as closely
  // as a board that is at work, once the board list has said that one is.
  const waiting = { ...counts({ queued: 1 }), things: ['a', 'b'] };
  assert.equal(
    core.summaryActivity(waiting, [
      { thing: 'a', online: false },
      { thing: 'b', online: false },
    ]),
    'QUEUED'
  );
  assert.equal(
    core.summaryActivity(waiting, [
      { thing: 'a', online: false },
      { thing: 'b', online: true },
    ]),
    'IN_PROGRESS'
  );
  assert.equal(core.summaryActivity(waiting, [{ thing: 'c', online: true }]), 'QUEUED');

  assert.equal(core.executionActivity({ status: 'QUEUED', online: true }), 'IN_PROGRESS');
  assert.equal(core.executionActivity({ status: 'QUEUED', online: false }), 'QUEUED');
  assert.equal(core.executionActivity({ status: 'CANCELED', online: true }), 'CANCELED');

  const board = (online, state) => ({ online, ota: state === null ? null : { state } });
  assert.equal(core.deviceActivity(board(true, 'awaiting_user')), 'IN_PROGRESS');
  for (const state of ['downloading', 'verifying', 'rebooting', 'testing']) {
    assert.equal(core.deviceActivity(board(true, state)), 'IN_PROGRESS');
    assert.equal(core.deviceActivity(board(false, state)), null, 'an offline board is not waited on');
  }
  assert.equal(core.deviceActivity(board(true, 'idle')), null);
  assert.equal(core.deviceActivity(board(true, null)), null);

  assert.equal(core.isUnfinished('QUEUED'), true);
  assert.equal(core.isUnfinished('IN_PROGRESS'), true);
  assert.equal(core.isUnfinished('CANCELED'), false);
});

test('a deployment is under way while a board is waiting or at work, whatever the job says', () => {
  const deployment = (status, counts = {}) => ({
    status,
    counts: { queued: 0, inProgress: 0, succeeded: 0, canceled: 0, ...counts },
  });
  assert.equal(core.isUnderWay(deployment('IN_PROGRESS', { queued: 1 })), true);
  assert.equal(core.isUnderWay(deployment('IN_PROGRESS', { inProgress: 1 })), true);
  // AWS creates the executions a moment after the job.
  assert.equal(core.isUnderWay(deployment('IN_PROGRESS')), true);
  // Cancelled without force while a board was installing: that board carries on.
  assert.equal(core.isUnderWay(deployment('CANCELED', { inProgress: 1, canceled: 1 })), true);
  assert.equal(core.isUnderWay(deployment('CANCELED', { queued: 1 })), true, 'the counts follow the status');
  assert.equal(core.isUnderWay(deployment('CANCELED', { canceled: 2 })), false);
  assert.equal(core.isUnderWay(deployment('COMPLETED', { succeeded: 2 })), false);
  assert.equal(core.isUnderWay(deployment('DELETION_IN_PROGRESS')), false);
});

// The decisions of the timers.

test('a page is read again on its schedule, more slowly after a failure, and not in the background', () => {
  const plan = (interval, failed = false, visible = true) => core.refreshPlan({ interval, failed, visible });
  assert.deepEqual(plan(3000), { every: 3000, wait: 3000 });
  assert.deepEqual(plan(10000), { every: 10000, wait: 10000 });
  assert.deepEqual(plan(0), { every: 0, wait: 0 });
  assert.deepEqual(plan(0, true), { every: 0, wait: 0 }, 'a page that is not polled is not retried either');
  assert.deepEqual(plan(3000, true), { every: 15000, wait: 15000 });
  assert.deepEqual(plan(30000, true), { every: 30000, wait: 30000 });
  // In the background the page still says how often it is read, but no timer is set.
  assert.deepEqual(plan(3000, false, false), { every: 3000, wait: 0 });
  assert.deepEqual(plan(3000, true, false), { every: 15000, wait: 0 });
});

test('the boards are read again a moment after the first of them would turn offline', () => {
  const online = (window, silent) => ({ online: true, window, silent });
  // The light heartbeat: 13 s, heard 5 s before the answer was made, so 8 s are left, and a second on top.
  assert.equal(core.boardsCheckIn([online(13, 5)], 0), 9000);
  // By the page's own clock from when the answer came.
  assert.equal(core.boardsCheckIn([online(13, 5)], 4000), 5000);
  // The first of them counts; a board without the light heartbeat has its 90 s.
  assert.equal(core.boardsCheckIn([online(90, 20), online(13, 5), online(13, 1)], 0), 9000);
  assert.equal(core.boardsCheckIn([online(90, 20)], 0), 71000);
  assert.equal(core.boardsCheckIn([online(240, 100)], 0), 141000);
  // Never under a second, however late the page is.
  assert.equal(core.boardsCheckIn([online(13, 13)], 0), 1000);
  assert.equal(core.boardsCheckIn([online(13, 5)], 60000), 1000);

  // A board with the light heartbeat that has just turned offline may be back with its next one: every 5 s
  // for two minutes. One without it, or gone for longer, waits for the page's usual pace.
  const gone = (window, silent) => ({ online: false, window, silent });
  assert.equal(core.GONE_CHECK_MS, 5000);
  assert.equal(core.boardsCheckIn([gone(13, 14)], 0), 5000);
  assert.equal(core.boardsCheckIn([gone(13, 14)], 1500), 3500);
  assert.equal(core.boardsCheckIn([gone(13, 14)], 9000), 1000);
  assert.equal(core.boardsCheckIn([gone(13, 119)], 0), 5000);
  assert.equal(core.boardsCheckIn([gone(13, 120)], 0), 0);
  assert.equal(core.boardsCheckIn([gone(13, 86400)], 0), 0);
  assert.equal(core.boardsCheckIn([gone(90, 95)], 0), 0);
  // The sooner of the two reasons.
  assert.equal(core.boardsCheckIn([gone(13, 14), online(13, 10)], 0), 4000);

  // Nothing to go by: no boards, boards that never reported, an API that does not say.
  assert.equal(core.boardsCheckIn([], 0), 0);
  assert.equal(core.boardsCheckIn(null, 0), 0);
  assert.equal(core.boardsCheckIn(undefined, 0), 0);
  for (const device of [
    null,
    {},
    { online: true },
    { online: true, window: null, silent: null },
    { online: true, window: 13 },
    { online: true, silent: 5 },
    { online: true, window: '13', silent: 5 },
    { online: true, window: 13, silent: '5' },
    { online: true, window: 0, silent: 0 },
    { online: true, window: -13, silent: 0 },
    { online: true, window: 13, silent: -1 },
    { online: true, window: NaN, silent: 1 },
    { online: true, window: Infinity, silent: 1 },
    { online: 'yes', window: 90, silent: 1 },
  ]) {
    assert.equal(core.boardsCheckIn([device], 0), 0, JSON.stringify(device));
  }
});

test("a read on the boards' account is made once for each answer, and not for one that could not be read", () => {
  const beating = [{ online: true, window: 13, silent: 5 }];
  const watch = core.createBoardsWatch();
  // What a page holds of a list: when the answer came, and the error of a read that failed since.
  const list = { loadedAt: 100_000, error: null };
  assert.equal(watch.due(list, beating, 100_000), 9000);
  assert.equal(watch.due(list, beating, 104_000), 5000);
  assert.equal(watch.due(list, beating, 160_000), 1000);
  assert.equal(watch.due(list, [{ online: true, window: 90, silent: 20 }], 100_000), 71_000);

  // Asked for: no second read on account of the same answer, however long ago its time ran out. Without
  // this, a list that the read does not renew would be asked for every second.
  watch.asked(list);
  for (const now of [100_000, 109_000, 110_000, 400_000]) assert.equal(watch.due(list, beating, now), 0, `${now}`);
  // A newer answer is a new reason.
  list.loadedAt = 110_000;
  assert.equal(watch.due(list, beating, 110_000), 9000);
  assert.equal(watch.due(list, beating, 119_500), 1000);
  // Each list by itself, and each watch.
  const other = { loadedAt: 110_000, error: null };
  watch.asked(other);
  assert.equal(watch.due(other, beating, 111_000), 0);
  assert.equal(watch.due(list, beating, 111_000), 8000);
  watch.asked(list);
  assert.equal(core.createBoardsWatch().due(list, beating, 111_000), 8000);

  // A list whose last read failed keeps the answer it had: the page tries again at its own pace, not sooner
  // on that answer's account. Once it has been read, the boards count again.
  const failed = { loadedAt: 100_000, error: new Error('unavailable') };
  assert.equal(watch.due(failed, beating, 100_000), 0);
  assert.equal(watch.due(failed, beating, 200_000), 0);
  failed.error = null;
  failed.loadedAt = 200_000;
  assert.equal(watch.due(failed, beating, 200_000), 9000);

  // Never read, or nothing held: no reason.
  assert.equal(watch.due({ loadedAt: 0, error: null }, beating, 100_000), 0);
  assert.equal(watch.due({ error: null }, beating, 100_000), 0);
  assert.equal(watch.due(null, beating, 100_000), 0);
  assert.equal(watch.due(undefined, beating, 100_000), 0);
  assert.equal(watch.due({ loadedAt: 100_000, error: null }, null, 100_000), 0);
  assert.equal(watch.due({ loadedAt: 100_000, error: null }, [], 100_000), 0);
});

test("a read before the page's own is of the boards alone, and the page's own read stays when it was", () => {
  // Nothing sooner: the page's own read, of all that it shows.
  assert.deepEqual(core.nextRead({ own: 30_000 }), { wait: 30_000, boardsOnly: false });
  assert.deepEqual(core.nextRead({ own: 30_000, boards: 0, settle: 0 }), { wait: 30_000, boardsOnly: false });
  assert.deepEqual(core.nextRead({ own: 30_000, boards: 71_000 }), { wait: 30_000, boardsOnly: false });
  assert.deepEqual(core.nextRead({ own: 3000, boards: 9000, settle: 3000 }), { wait: 3000, boardsOnly: false });
  // A board's time, or the wait after a live message, whichever is first.
  assert.deepEqual(core.nextRead({ own: 30_000, boards: 9000 }), { wait: 9000, boardsOnly: true });
  assert.deepEqual(core.nextRead({ own: 10_000, boards: 9000 }), { wait: 9000, boardsOnly: false });
  assert.deepEqual(core.nextRead({ own: 30_000, settle: 3000 }), { wait: 3000, boardsOnly: true });
  assert.deepEqual(core.nextRead({ own: 30_000, boards: 9000, settle: 3000 }), { wait: 3000, boardsOnly: true });
  assert.deepEqual(core.nextRead({ own: 30_000, boards: 1000, settle: 3000 }), { wait: 1000, boardsOnly: true });
  assert.deepEqual(core.nextRead({ own: 21_000, boards: 9000 }), { wait: 9000, boardsOnly: true });
  // The page's own read is overdue, as after a slow read of the boards: now, and never a negative wait.
  assert.deepEqual(core.nextRead({ own: 0, boards: 9000 }), { wait: 0, boardsOnly: false });
  assert.deepEqual(core.nextRead({ own: -400, boards: 1000, settle: 2000 }), { wait: 0, boardsOnly: false });
  // Nonsense for a wait is no reason to read sooner.
  assert.deepEqual(core.nextRead({ own: 30_000, boards: -5, settle: NaN }), { wait: 30_000, boardsOnly: false });
});

test('sign-in starts again shortly before the token ends, unless work is in hand', () => {
  const idle = { needsRenewal: true, visible: true, gate: false, dialogOpen: false, uploadStage: 'idle' };
  const renew = (changes) => core.shouldRenew({ ...idle, ...changes });
  assert.equal(renew({}), true);
  assert.equal(renew({ needsRenewal: false }), false);
  assert.equal(renew({ visible: false }), false, 'not while the tab is in the background');
  assert.equal(renew({ gate: true }), false, 'a message already fills the page');
  assert.equal(renew({ dialogOpen: true }), false, 'a dialog is left alone');
  // A chosen file would be gone after the round trip, and an upload on its way cut off.
  for (const stage of ['reading', 'ready', 'sending', 'checking', 'refused']) {
    assert.equal(core.uploadInHand(stage), true, stage);
    assert.equal(renew({ uploadStage: stage }), false, stage);
  }
  for (const stage of ['idle', 'done']) {
    assert.equal(core.uploadInHand(stage), false, stage);
    assert.equal(renew({ uploadStage: stage }), true, stage);
  }
  assert.equal(core.SESSION_WARNING_S > 60, true, 'the warning comes before the token is about to end');
});

test('a refused token leads back to sign-in, except where that would go round in circles', () => {
  assert.equal(core.afterUnauthorized({ gate: null, fresh: false }), 'sign-in');
  // Straight after signing in, signing in again would only repeat the refusal.
  assert.equal(core.afterUnauthorized({ gate: null, fresh: true }), 'refused');
  // A message that only says "loading" gives way; one about signing in stays.
  assert.equal(core.afterUnauthorized({ gate: { waiting: true }, fresh: false }), 'sign-in');
  assert.equal(core.afterUnauthorized({ gate: { waiting: true }, fresh: true }), 'refused');
  assert.equal(core.afterUnauthorized({ gate: { title: 'You are signed out' }, fresh: false }), 'stay');
  assert.equal(core.afterUnauthorized({ gate: { leaving: true }, fresh: true }), 'stay');
  // With work in hand the console stays, and the request that failed says what happened.
  assert.equal(core.afterUnauthorized({ gate: null, fresh: false, holding: true }), 'stay');
  assert.equal(core.afterUnauthorized({ gate: null, fresh: true, holding: true }), 'stay');
});

// An open page takes a new version by itself (createVersionWatch). The page deployed and the clock are the test's.
const OWN_BUILD = '0123456789ab';
const NEW_BUILD = 'ba9876543210';
const servedPage = (build, file = 'app.js') =>
  `<link rel="modulepreload" href="/assets/${build}/core.js">\n<script type="module" src="/assets/${build}/${file}"></script>`;
const pageReply = (text, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => text });

/** A page of build OWN_BUILD whose checks get `replies` in turn: an answer, an Error to throw, or a function. */
function versionWatch({ own = { build: OWN_BUILD, file: 'app.js' }, replies = [] } = {}) {
  const tab = { at: 1_000_000, asked: [], reloads: 0, losing: false };
  const watch = core.createVersionWatch({
    own,
    page: '/admin',
    fetch: async (address, options) => {
      tab.asked.push({ address, options });
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return typeof reply === 'function' ? reply() : reply;
    },
    now: () => tab.at,
    wouldLose: () => (typeof tab.losing === 'function' ? tab.losing() : tab.losing),
    reload: () => {
      tab.reloads += 1;
    },
  });
  return { tab, watch };
}

test('an open page asks for the page deployed once it has been open five minutes, and then at most that often', async () => {
  const { tab, watch } = versionWatch({
    replies: [
      pageReply(servedPage(OWN_BUILD)),
      new Error('offline'),
      pageReply('', 503),
      pageReply(servedPage(OWN_BUILD)),
    ],
  });
  const start = tab.at;
  await watch.check();
  tab.at = start + core.VERSION_CHECK_MS - 1;
  await watch.check();
  assert.equal(tab.asked.length, 0, 'not before the page has been open five minutes');
  tab.at = start + core.VERSION_CHECK_MS;
  await watch.check();
  // The page's own path, past every cache.
  assert.deepEqual(tab.asked, [{ address: '/admin', options: { cache: 'no-store', credentials: 'same-origin' } }]);
  // Never again within five minutes of the last check, whether it failed (the second and third) or not.
  for (let round = 2; round <= 4; round += 1) {
    tab.at = start + round * core.VERSION_CHECK_MS - 1;
    await watch.check();
    assert.equal(tab.asked.length, round - 1, `round ${round}`);
    tab.at = start + round * core.VERSION_CHECK_MS;
    await watch.check();
    assert.equal(tab.asked.length, round, `round ${round}`);
  }
  assert.equal(tab.reloads, 0);
  assert.equal(watch.pending(), false);
  // A clock set back an hour does not hold the next check back an hour.
  tab.at -= 3_600_000;
  await watch.check();
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.asked.length, 5);
});

test('a check under way is not made again', async () => {
  let answer;
  const { tab, watch } = versionWatch({ replies: [() => new Promise((resolve) => (answer = resolve))] });
  tab.at += core.VERSION_CHECK_MS;
  const first = watch.check();
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.asked.length, 1);
  answer(pageReply(servedPage(NEW_BUILD)));
  await first;
  assert.equal(tab.reloads, 1);
});

test('an idle page that finds another build deployed reloads at once, and never twice', async () => {
  const { tab, watch } = versionWatch({ replies: [pageReply(servedPage(NEW_BUILD))] });
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.reloads, 1);
  assert.equal(watch.pending(), false);
  watch.settle();
  watch.ready();
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.reloads, 1, 'never twice');
  assert.equal(tab.asked.length, 1, 'nor is the page deployed asked for again');
});

test('a page that would lose work by reloading waits, and reloads at the first settle once it would not', async () => {
  const { tab, watch } = versionWatch({ replies: [pageReply(servedPage(NEW_BUILD))] });
  tab.losing = true;
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.reloads, 0);
  assert.equal(watch.pending(), true);
  watch.settle();
  assert.equal(tab.reloads, 0);
  // A question that cannot be answered is no reason to throw work away.
  tab.losing = () => {
    throw new Error('no such page');
  };
  watch.settle();
  assert.equal(tab.reloads, 0);
  tab.losing = false;
  watch.settle();
  assert.equal(tab.reloads, 1);
  assert.equal(watch.pending(), false);
  watch.settle();
  assert.equal(tab.reloads, 1);
});

test('a check that finds the same build, fails, or finds no build named for the script changes nothing', async () => {
  const unreadable = {
    ok: true,
    status: 200,
    text: async () => {
      throw new Error('cut off');
    },
  };
  const nothing = [
    pageReply(servedPage(OWN_BUILD)),
    new Error('offline'),
    pageReply(servedPage(NEW_BUILD), 500),
    pageReply('<!doctype html><title>Back in a moment</title>'),
    pageReply(servedPage(NEW_BUILD, 'customer.js')),
    pageReply(servedPage(NEW_BUILD.toUpperCase())),
    unreadable,
    undefined,
  ];
  const { tab, watch } = versionWatch({ replies: [...nothing, pageReply(servedPage(NEW_BUILD))] });
  for (let index = 0; index < nothing.length; index += 1) {
    tab.at += core.VERSION_CHECK_MS;
    await watch.check();
    assert.equal(tab.reloads, 0, `reply ${index}`);
    assert.equal(watch.pending(), false, `reply ${index}`);
  }
  assert.equal(tab.asked.length, nothing.length);
  // The watch still works after all that.
  tab.at += core.VERSION_CHECK_MS;
  await watch.check();
  assert.equal(tab.reloads, 1);
});

test('a page that does not know its own build never asks, and reloads when told of a newer one by the same rule', async () => {
  const { tab, watch } = versionWatch({ own: null, replies: [pageReply(servedPage(NEW_BUILD))] });
  for (let round = 0; round < 3; round += 1) {
    tab.at += core.VERSION_CHECK_MS;
    await watch.check();
  }
  assert.equal(tab.asked.length, 0);
  assert.equal(watch.pending(), false);
  tab.losing = true;
  watch.ready();
  assert.equal(tab.reloads, 0, 'not while work would be lost');
  assert.equal(watch.pending(), true);
  tab.losing = false;
  watch.settle();
  assert.equal(tab.reloads, 1);
  watch.ready();
  watch.settle();
  assert.equal(tab.reloads, 1, 'only once');
  const told = versionWatch({ own: null });
  told.watch.ready();
  assert.equal(told.tab.reloads, 1, 'an idle page at once');
});

test("a page's build is read from its script's address and from the page deployed, in exactly one form", () => {
  assert.deepEqual(core.scriptBuild('https://console.example/assets/0123456789ab/app.js'), {
    build: '0123456789ab',
    file: 'app.js',
  });
  assert.deepEqual(core.scriptBuild('https://shop.example/assets/0123456789ab/customer.js?x=1#y'), {
    build: '0123456789ab',
    file: 'customer.js',
  });
  for (const address of [
    'https://console.test/assets/build/app.js', // where the tests' scripts say they are: they never check
    'https://console.example/assets/0123456789AB/app.js',
    'https://console.example/assets/0123456789a/app.js',
    'https://console.example/assets/0123456789abc/app.js',
    'https://console.example/assets/0123456789ab/',
    'https://console.example/assets/0123456789ab/js/app.js',
    'https://console.example/admin/assets/0123456789ab/app.js',
    'file:///bundle/assets/app.js',
    'not an address',
    undefined,
  ]) {
    assert.equal(core.scriptBuild(address), null, String(address));
  }

  const page =
    '<link rel="modulepreload" href="/assets/aaaaaaaaaaaa/customer-core.js">\n' +
    '<script type="module" src="/assets/0123456789ab/customer.js"></script>';
  assert.equal(core.pageBuild(page, 'customer.js'), '0123456789ab');
  assert.equal(core.pageBuild(page, 'customer-core.js'), 'aaaaaaaaaaaa');
  assert.equal(core.pageBuild(page, 'core.js'), null, 'the very name, not one that ends with it');
  assert.equal(core.pageBuild(page, 'app.js'), null);
  for (const text of [
    'src="/assets/0123456789AB/app.js"',
    'src="/assets/0123456789a/app.js"',
    'src="/assets/0123456789abc/app.js"',
    'src="/assets/0123456789ab/app.js?v=2"',
    'src="/assets/0123456789ab/appxjs"',
    '',
  ]) {
    assert.equal(core.pageBuild(text, 'app.js'), null, text);
  }
  assert.equal(core.pageBuild(null, 'app.js'), null);
  assert.equal(core.pageBuild('src="/assets/0123456789ab/a/b.js"', 'a/b.js'), null);
  // The pages as the server makes them name their build for their own script.
  for (const [index, file] of [
    ['site/index.html', 'app.js'],
    ['customer/index.html', 'customer.js'],
  ]) {
    const served = readFileSync(new URL(`../src/${index}`, import.meta.url), 'utf8').replaceAll('%BUILD%', OWN_BUILD);
    assert.equal(core.pageBuild(served, file), OWN_BUILD, index);
  }
});

test('a board that a cancellation found at work is followed until it has settled', () => {
  const id = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const at = Date.parse(NOON);
  const cancelled = { status: 'CANCELED', startedAt: NOON, lastUpdatedAt: NOON };
  const board = (state, job = id) => ({ ota: { state, job } });
  const settling = (execution, device, now = at + 60000) => core.stillSettling(execution, device, id, now);

  assert.equal(settling(cancelled, board('rebooting')), true);
  assert.equal(settling(cancelled, board('downloading')), true);
  // The board has moved on, is on to something else, or never said anything.
  assert.equal(settling(cancelled, board('idle')), false);
  assert.equal(settling(cancelled, board('rebooting', 'another')), false);
  assert.equal(settling(cancelled, { ota: null }), false);
  assert.equal(settling(cancelled, undefined), false);
  // Withdrawn before it had started, or not cancelled at all: nothing to follow.
  assert.equal(settling({ ...cancelled, startedAt: null }, board('rebooting')), false);
  assert.equal(settling({ ...cancelled, status: 'IN_PROGRESS' }, board('rebooting')), false);
  // A board that never comes back is not followed for ever.
  assert.equal(settling(cancelled, board('rebooting'), at + 3600000), false);
});

test('a board that said that it restarts counts as restarting only while it counts as online', () => {
  const restarting = { online: true, ota: { state: 'rebooting' } };
  assert.equal(core.isRestarting(restarting), true);
  assert.equal(core.isRestarting({ ...restarting, online: false }), false);
  assert.equal(core.isRestarting({ online: true, ota: { state: 'downloading' } }), false);
  assert.equal(core.isRestarting({ online: true, ota: null }), false);
});

test('a screen reader hears when a board changes state, and not at every percent', () => {
  const board = (state, progress = 0) => ({
    thing: 'cranium-f55e9c7723a34296',
    online: true,
    fw: null,
    ota: { state, job: 'cranium-1-2-3-b5-20261010T115900Z-0a0a', progress, last: 'none', error: '' },
  });
  // The first look at a board says nothing: that is not news.
  const first = core.boardChanges(new Map(), [board('awaiting_user')]);
  assert.deepEqual(first.said, []);
  assert.equal(first.seen.size, 1);

  const pressed = core.boardChanges(first.seen, [board('downloading', 10)]);
  assert.deepEqual(pressed.said, ['cranium-f55e…: Downloading 1.2.3+5.']);
  assert.deepEqual(core.boardChanges(pressed.seen, [board('downloading', 20)]).said, []);
  // A board with a name of its own is called by it.
  const verifying = core.boardChanges(pressed.seen, [{ ...board('verifying', 100), name: 'CRVIHAAN01' }]);
  assert.deepEqual(verifying.said, ['CRVIHAAN01: Checking the download of 1.2.3+5.']);
});

// Failed requests.

test('a failed request is a refusal, or it is not known whether it went through', () => {
  const error = (status, code = 'some_code') => new core.ApiError(status, code, 'No.');
  for (const status of [400, 403, 404, 409, 413, 422, 429]) {
    assert.equal(core.isRefusal(error(status)), true, String(status));
  }
  for (const status of [0, 500, 502, 503, 504]) {
    assert.equal(core.isRefusal(error(status)), false, String(status));
  }

  // The page is read again unless the server plainly said no. A conflict is a no that
  // says the page is out of date.
  assert.equal(core.staleAfter(error(422)), false);
  assert.equal(core.staleAfter(error(403)), false);
  assert.equal(core.staleAfter(error(404)), false);
  assert.equal(core.staleAfter(error(409, 'device_busy')), true);
  assert.equal(core.staleAfter(error(409, 'already_finished')), true);
  assert.equal(core.staleAfter(error(500)), true);
  assert.equal(core.staleAfter(error(0, 'network')), true);
});

test('an upload is offered again only where the same file could end differently', () => {
  const error = (status, code) => new core.ApiError(status, code, 'No.');
  const final = [
    [422, 'wrong_key'],
    [422, 'unsigned'],
    [422, 'bad_signature'],
    [422, 'trailing_data'],
    [422, 'wrong_target'],
    [422, 'version_zero'],
    [422, 'version_not_newer'],
    [409, 'version_exists'],
    [413, 'gateway'],
    [400, 'invalid_data'],
    [403, 'release_manager_required'],
  ];
  for (const [status, code] of final) {
    assert.equal(core.canRetryUpload(error(status, code)), false, code);
  }
  const passing = [
    [429, 'gateway'],
    [409, 'upload_conflict'],
    [500, 'internal'],
    [503, 'gateway'],
    [0, 'network'],
    [0, 'timeout'],
    [0, 'bad_response'],
  ];
  for (const [status, code] of passing) {
    assert.equal(core.canRetryUpload(error(status, code)), true, code);
  }
});

test('a message of the server is finished as a sentence', () => {
  assert.equal(
    core.sentence("The image is signed with a different key than this project's"),
    "The image is signed with a different key than this project's."
  );
  assert.equal(
    core.sentence('This is not an MCUboot image (upload the *.signed.bin file)'),
    'This is not an MCUboot image (upload the *.signed.bin file).'
  );
  assert.equal(core.sentence('There is no release 1.2.3+4.'), 'There is no release 1.2.3+4.');
  assert.equal(core.sentence('Is it?'), 'Is it?');
  assert.equal(core.sentence('Wait…'), 'Wait…');
  assert.equal(core.sentence('  padded  '), 'padded.');
  assert.equal(core.sentence(''), '');
  assert.equal(core.sentence(undefined), '');
});

// Revocation.

test('a revocation counts as complete only when the server has recorded that it is', async () => {
  const mark = { by: { sub: 's', email: 'e' }, at: NOON, reason: 'r' };
  const release = (revoked, status = 'revoked') => ({ version: '1.1.0+7', status, revoked });
  const done = '2026-10-10T12:00:05Z';
  const { api } = answering(200, {
    releases: [
      release(null, 'active'),
      release(mark),
      release({ ...mark, enforcedAt: null }),
      release({ ...mark, enforcedAt: done }),
      release({ ...mark, enforcedAt: 'not a time' }),
      release({ ...mark, enforcedAt: 1 }),
      release(null),
    ],
    signingKey: { fingerprint: 'd'.repeat(64) },
    slotSize: 933888,
  });
  const { releases } = await api.firmware();

  // 'unknown' is a server that keeps no record at all; the field is then left out here
  // too, so that the console holds exactly what the API sent.
  assert.deepEqual(releases.map(core.revocationState), [
    null,
    'unknown',
    'incomplete',
    'complete',
    'incomplete',
    'incomplete',
    'unknown',
  ]);
  assert.deepEqual(Object.keys(releases[1].revoked), ['by', 'at', 'reason']);
  assert.deepEqual(Object.keys(releases[2].revoked), ['by', 'at', 'reason', 'enforcedAt']);
  assert.equal(releases[2].revoked.enforcedAt, null);
  assert.equal(releases[3].revoked.enforcedAt, done);
  // Anything that is not a time is no record of completion.
  assert.equal(releases[4].revoked.enforcedAt, null);
  assert.equal(releases[5].revoked.enforcedAt, null);
});

test('a repeated revocation that finds everything in place is a success, and is said as one', async () => {
  const already = { code: 'already_revoked', message: 'Release 1.1.0+7 is already revoked.' };
  const { api } = answering(409, { error: already });
  assert.equal(core.revocationInPlace(await failure(api.revoke('1.1.0+7', 'the reason'))), true);

  assert.equal(core.revocationInPlace(new core.ApiError(409, 'version_exists', 'x')), false);
  assert.equal(core.revocationInPlace(new core.ApiError(404, 'already_revoked', 'x')), false);
  // Marked revoked, but a step after the mark failed: that is not in place.
  assert.equal(core.revocationInPlace(new core.ApiError(500, 'revoke_incomplete', 'x')), false);
  assert.equal(core.revocationInPlace(new Error('other')), false);

  const notice = (result) => core.revocationNotice('1.1.0+7', result);
  // A board that runs the release is not touched by the revocation. That has to be said.
  const online = { thing: THING, online: true };
  const offline = { thing: THING, online: false };
  assert.match(
    notice({ cancelled: [], again: false, running: [online] }),
    new RegExp(`^Revoked 1\\.1\\.0\\+7\\. No deployment of it was still open\\. ${THING} still runs it; `)
  );
  assert.match(notice({ cancelled: null, again: true, running: [online, online] }), /2 boards still run it; /);
  // Of a board that is offline it is only known what it last reported.
  assert.equal(
    core.stillRunning([online]),
    `${THING} still runs it; to replace it there, upload a newer version and deploy that.`
  );
  assert.equal(
    core.stillRunning([offline]),
    `${THING} last reported running it; to replace it there, upload a newer version and deploy that.`
  );
  assert.match(core.stillRunning([online, online]), /^2 boards still run it; /);
  assert.match(core.stillRunning([offline, offline]), /^2 boards last reported running it; /);
  assert.match(core.stillRunning([online, offline]), /^1 board still runs it and 1 board last reported running it; /);
  assert.match(
    core.stillRunning([online, online, offline, offline]),
    /^2 boards still run it and 2 boards last reported running it; /
  );
  assert.match(
    notice({ cancelled: [], again: false, running: [offline] }),
    new RegExp(`${THING} last reported running it; `)
  );
  assert.match(core.stillRunning([{ ...online, name: 'CRVIHAAN01' }]), /^CRVIHAAN01 still runs it; /);
  assert.doesNotMatch(notice({ cancelled: [], again: false, running: [] }), /still run/);
  assert.equal(notice({ cancelled: [], again: false }), 'Revoked 1.1.0+7. No deployment of it was still open.');
  assert.equal(
    notice({ cancelled: [DEPLOYMENT], again: false }),
    'Revoked 1.1.0+7. 1 unfinished deployment was cancelled.'
  );
  assert.equal(
    notice({ cancelled: [DEPLOYMENT, DEPLOYMENT], again: true }),
    'The revocation of 1.1.0+7 is in place. 2 unfinished deployments were cancelled.'
  );
  assert.equal(
    notice({ cancelled: [], again: true }),
    'The revocation of 1.1.0+7 is in place. No deployment of it was still open.'
  );
  // The server only said "already revoked": nothing is claimed about what it cancelled.
  assert.match(notice({ cancelled: null, again: true }), /^The revocation of 1\.1\.0\+7 is in place: /);
  assert.match(notice({ cancelled: null, again: false }), /^1\.1\.0\+7 was revoked already, and that /);
  for (const cancelled of [null, [], [DEPLOYMENT]]) {
    for (const again of [true, false]) {
      assert.doesNotMatch(notice({ cancelled, again }), /\bnot\b|\bfailed\b/i);
    }
  }
});

// Choosing boards.

test('the only free board is chosen without being asked, unless it would refuse the offer', () => {
  const board = (thing, version) => ({ thing, fw: version ? { version, confirmed: true } : null });
  const older = board('cranium-00000000000000aa', '1.0.0+3');
  const same = board('cranium-00000000000000bb', '1.1.0+7');
  const silent = board('cranium-00000000000000cc', null);

  assert.equal(core.alreadyRuns(older, '1.1.0+7'), false);
  assert.equal(core.alreadyRuns(same, '1.1.0+7'), true);
  assert.equal(core.alreadyRuns(same, '1.0.0+3'), true, 'newer than the release counts too');
  assert.equal(core.alreadyRuns(silent, '1.1.0+7'), false, 'a board that has said nothing is not held back');
  assert.equal(core.alreadyRuns(older, null), false);

  const none = new Map();
  assert.equal(core.onlyChoice([older], none, '1.1.0+7'), older.thing);
  assert.equal(core.onlyChoice([silent], none, '1.1.0+7'), silent.thing);
  assert.equal(core.onlyChoice([older, silent], none, '1.1.0+7'), null, 'there is a choice to make');
  assert.equal(core.onlyChoice([older, silent], new Map([[silent.thing, {}]]), '1.1.0+7'), older.thing);
  assert.equal(core.onlyChoice([older], new Map([[older.thing, {}]]), '1.1.0+7'), null);
  assert.equal(core.onlyChoice([same], none, '1.1.0+7'), null);
  assert.equal(core.onlyChoice([], none, '1.1.0+7'), null);
});

test('which boards hold an update until Button 1 is pressed goes by the firmware they report', () => {
  const on = (version) => ({ fw: { version, confirmed: true } });
  for (const version of ['1.5.0+0', '1.7.1+0', '1.7.1+99', '0.9.0+1'])
    assert.equal(core.asksForButton(on(version)), true, version);
  for (const version of ['1.7.2+0', '1.7.2+1', '1.7.10+0', '1.8.0+0', '2.0.0+0'])
    assert.equal(core.asksForButton(on(version)), false, version);
  // A board that has reported nothing, or nothing that can be read, is not said to ask.
  assert.equal(core.asksForButton({ fw: null }), false);
  assert.equal(core.asksForButton({ fw: { version: 'nonsense' } }), false);
});

// Words.

const PHASES = [
  'waiting_for_device',
  'waiting_for_button',
  'starting',
  'downloading',
  'verifying',
  'rebooting',
  'testing',
  'succeeded',
  'failed',
  'rolled_back',
  'declined',
  'refused',
  'cancelled',
  'timed_out',
  'removed',
];
const TONES = ['act', 'wait', 'live', 'good', 'warn', 'bad', 'idle'];
const STEP_STATES = ['done', 'current', 'failed', 'stopped', 'skipped', 'upcoming', 'unknown'];
const STEP_NAMES = [
  'Offered',
  'Accepted by the board',
  'Downloading',
  'Download checked',
  'Restarting',
  'On trial',
  'Confirmed',
];
const STARTED = '2026-10-10T12:01:00Z';

function execution(phase, extra = {}) {
  return {
    thing: THING,
    phase,
    status: 'QUEUED',
    progress: null,
    reason: null,
    detail: null,
    ranAtEnd: null,
    reported: null,
    online: true,
    queuedAt: NOON,
    startedAt: null,
    lastUpdatedAt: NOON,
    secondsLeft: null,
    ...extra,
  };
}

const describe = (phase, extra) => core.describeExecution(execution(phase, extra));
/** The version on an execution in this phase, under the name the API gives it there. */
const recorded = (phase, version) =>
  ['succeeded', 'failed', 'rolled_back', 'declined', 'refused'].includes(phase)
    ? { ranAtEnd: version }
    : { reported: version };
const states = (description) => description.steps.map((step) => step.state);
const labels = (description) => description.steps.map((step) => step.label);

/** Every phase, in the variations that change its words. */
function everyDescription() {
  const variations = [
    {},
    { online: false },
    { ranAtEnd: '1.0.0+3', reported: '1.0.0+3', startedAt: STARTED, reason: 'something_new' },
  ];
  const reasons = [
    'download_failed',
    'digest_mismatch',
    'header_mismatch',
    'flash_error',
    'interrupted',
    'not_installed',
    'not_newer',
    'declined',
    'rolled_back',
  ];
  const all = [];
  for (const phase of PHASES) {
    for (const extra of variations) all.push([phase, describe(phase, extra)]);
    for (const reason of reasons) all.push([phase, describe(phase, { reason })]);
  }
  return all;
}

test('every phase has plain words, a tone, an icon and seven steps', () => {
  for (const [phase, description] of everyDescription()) {
    assert.equal(TONES.includes(description.tone), true, phase);
    assert.match(description.icon, /^[a-z-]+$/);
    assert.equal(description.title.length > 3, true, phase);
    assert.match(description.text, /\.$/, `${phase}: a full sentence`);
    assert.equal(description.text.startsWith(description.brief), true);
    assert.equal(description.steps.length, 7, phase);
    assert.equal(
      states(description).every((state) => STEP_STATES.includes(state)),
      true
    );
    assert.equal(states(description).filter((state) => state === 'current').length <= 1, true);
    assert.equal(
      labels(description).every((label) => label.length > 3),
      true
    );
  }
  assert.deepEqual(
    core.STEPS.map((step) => step.name),
    STEP_NAMES
  );
});

test('a step is called by what is true of it: done, being waited for, or where it stopped', () => {
  // Done and still ahead: the name. Everything is done after a success.
  assert.deepEqual(labels(describe('succeeded')), STEP_NAMES);
  assert.deepEqual(labels(describe('waiting_for_device')), STEP_NAMES);
  assert.equal(labels(describe('downloading'))[1], 'Accepted by the board');
  assert.equal(labels(describe('rebooting'))[3], 'Download checked');

  // Nothing is accepted while the board waits for its button, or after Button 2.
  // "Button 1" is one word to a line break: the space in it is a no-break space.
  assert.equal(labels(describe('waiting_for_button'))[1], 'Waiting for Button\u00a01');
  assert.equal(labels(describe('declined'))[1], 'Not accepted');
  // No step of a board that did not ask reads as if it had: only the board's own word does that.
  for (const phase of PHASES.filter((name) => name !== 'waiting_for_button')) {
    assert.doesNotMatch(labels(describe(phase)).join(' '), /Button|Approved/, phase);
  }
  // A board that has started, and AWS has not agreed yet.
  assert.equal(describe('starting').title, 'Starting');
  assert.equal(describe('starting').tone, 'live');
  assert.equal(labels(describe('starting'))[1], 'Accepted by the board');
  assert.doesNotMatch(describe('starting').text, /Button|press/);
  // A board that refuses has not been turned down by anybody.
  assert.equal(labels(describe('refused', { reason: 'not_newer' }))[1], 'Refused');

  // Nothing is verified while the board is checking, or after the check failed.
  assert.equal(labels(describe('verifying'))[3], 'Checking the download');
  assert.equal(labels(describe('failed', { reason: 'digest_mismatch' }))[3], 'Check failed');
  assert.equal(labels(describe('failed', { reason: 'header_mismatch' }))[3], 'Check failed');

  assert.equal(labels(describe('failed', { reason: 'download_failed' }))[2], 'Download failed');
  assert.equal(labels(describe('failed', { reason: 'not_installed' }))[4], 'Did not start');
  assert.equal(labels(describe('rolled_back'))[5], 'Rolled back');

  // Whatever the phase: the step a board is at, or stopped at, never reads as done,
  // and every other step keeps its name.
  for (const [phase, description] of everyDescription()) {
    description.steps.forEach((step, index) => {
      if (step.state === 'current' || step.state === 'failed' || step.state === 'stopped') {
        assert.doesNotMatch(step.label, /^(?:Accepted|Download checked|Confirmed)/, `${phase}: ${step.label}`);
      } else {
        assert.equal(step.label, STEP_NAMES[index], phase);
      }
    });
  }
});

test('waiting is told apart: offline, not picked up yet, waiting for the button', () => {
  const upcoming = new Array(6).fill('upcoming');
  const offline = describe('waiting_for_device', { online: false });
  assert.equal(offline.text, 'The board is offline; it will see this update when it reconnects.');
  assert.deepEqual(states(offline), ['current', ...upcoming]);

  const idle = describe('waiting_for_device', { online: true });
  assert.notEqual(idle.title, offline.title);
  assert.match(idle.text, /has not picked up the offer yet/);
  assert.equal(idle.tone, 'wait');
  assert.equal(offline.tone, 'wait');

  // The one state that waits for a person is an instruction, in a tone of its own.
  const button = describe('waiting_for_button');
  assert.equal(button.tone, 'act');
  // A heading that takes two lines must not end the first one on "Button".
  assert.equal(button.title, 'Press Button\u00a01 on the board');
  assert.equal(button.brief, 'The board has the offer and waits for someone to press Button\u00a01.');
  assert.match(button.text, /LED1 blinks quickly while the offer is open; Button 2 declines it\.$/);
  assert.deepEqual(states(button), ['done', 'current', ...upcoming.slice(1)]);
  for (const [phase, description] of everyDescription()) {
    assert.equal(description.tone === 'act', phase === 'waiting_for_button', phase);
  }
});

test('the installing phases move along the steps, with the download in percent', () => {
  const downloading = describe('downloading', { status: 'IN_PROGRESS', progress: 40 });
  assert.equal(downloading.title, 'Downloading 40%');
  assert.equal(downloading.progress, 40);
  assert.equal(downloading.tone, 'live');
  assert.deepEqual(states(downloading), ['done', 'done', 'current', 'upcoming', 'upcoming', 'upcoming', 'upcoming']);
  // Without a figure from the board there is no percentage to show.
  assert.equal(describe('downloading').title, 'Downloading');
  assert.equal(describe('downloading').progress, null);

  for (const [phase, step] of [
    ['verifying', 3],
    ['rebooting', 4],
    ['testing', 5],
  ]) {
    assert.equal(states(describe(phase)).indexOf('current'), step);
    assert.equal(describe(phase).progress, null);
  }
});

test('the ways an update ends are said plainly', () => {
  const reportsOld = /The board reports that it runs 1\.0\.0\+3\.$/;

  const done = describe('succeeded', { ranAtEnd: '1.1.0+7' });
  assert.equal(done.tone, 'good');
  assert.equal(done.text, 'The board confirmed 1.1.0+7 when this update ended.');
  assert.deepEqual(states(done), new Array(7).fill('done'));

  const rolledBack = describe('rolled_back', { reason: 'rolled_back', ranAtEnd: '1.0.0+3' });
  assert.equal(rolledBack.tone, 'bad');
  assert.match(rolledBack.text, /^The bootloader put the previous firmware back\./);
  assert.match(rolledBack.text, /That left the board on 1\.0\.0\+3\.$/);
  assert.deepEqual(states(rolledBack), ['done', 'done', 'done', 'done', 'done', 'failed', 'skipped']);

  const refused = describe('refused', { reason: 'not_newer' });
  assert.equal(refused.text, 'Refused: the board already ran this version or a newer one.');
  assert.equal(refused.code, null);
  assert.deepEqual(states(refused), ['done', 'failed', ...new Array(5).fill('skipped')]);
  for (const reason of ['too_large', 'bad_document', 'unsupported', 'url_not_allowed']) {
    assert.match(describe('refused', { reason }).text, /^Refused: /);
  }

  const declined = describe('declined', { reason: 'declined' });
  assert.match(declined.text, /Button 2/);
  assert.match(declined.text, /Nothing was installed\./);

  // The offer was made, and withdrawn before the board acted on it.
  const early = describe('cancelled');
  assert.match(early.text, /^Cancelled before the board started\./);
  assert.deepEqual(states(early), ['done', ...new Array(6).fill('skipped')]);
  const late = describe('cancelled', { startedAt: STARTED, reported: '1.0.0+3' });
  assert.match(late.text, /^Cancelled after the board had started\./);
  assert.match(late.text, reportsOld);
  // It got as far as the download, and no further: that is a place, not a failure.
  assert.deepEqual(states(late), ['done', 'done', 'stopped', ...new Array(4).fill('skipped')]);
  assert.equal(late.tone, 'idle');

  const timedOut = describe('timed_out', { reported: '1.0.0+3' });
  assert.equal(timedOut.tone, 'bad');
  assert.match(timedOut.text, reportsOld);
});

test('a board that has never connected is not said to be offline, or to come back', () => {
  const never = core.describeExecution(execution('waiting_for_device', { online: false }), {
    board: { lastSeen: null },
  });
  assert.equal(never.title, 'Never connected');
  assert.match(never.text, /Power it up and check that it was provisioned/);
  assert.match(never.text, /when it first connects/);
  assert.doesNotMatch(never.text, /reconnect/);

  // A board that has been seen is offline; without the board list that is all that is known.
  const seen = core.describeExecution(execution('waiting_for_device', { online: false }), {
    board: { lastSeen: NOON },
  });
  assert.equal(seen.title, 'Board offline');
  assert.equal(describe('waiting_for_device', { online: false }).title, 'Board offline');
});

test('a cancelled update says what became of the board, not only that it was cancelled', () => {
  const id = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const known = (ota, fw = { version: '1.0.0+3', confirmed: true }) => ({
    board: { lastSeen: NOON, fw, ota },
    deployment: id,
    version: '1.1.0+7',
  });
  const cancelled = (changes, board) =>
    core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.0.0+3', ...changes }), board);

  // Stopped at the step the board last reported, with the steps before it done.
  const verifying = cancelled({}, known({ state: 'verifying', job: id }));
  assert.deepEqual(states(verifying), ['done', 'done', 'done', 'stopped', 'skipped', 'skipped', 'skipped']);
  assert.equal(labels(verifying)[3], 'Checking the download');
  assert.equal(verifying.retry, true);

  // Too far along to be stopped: the page does not claim that it was.
  for (const [state, step] of [
    ['rebooting', 4],
    ['testing', 5],
  ]) {
    const finishing = cancelled({}, known({ state, job: id }));
    assert.equal(finishing.title, 'Finishing despite the cancellation');
    assert.equal(finishing.tone, 'live');
    assert.equal(states(finishing).indexOf('current'), step);
    assert.equal(finishing.retry, false);
    assert.doesNotMatch(finishing.text, /not installed/);
  }
  // A report about another deployment says nothing about this one.
  assert.equal(cancelled({}, known({ state: 'rebooting', job: 'another' })).title, 'Cancelled');

  // And there it is: the board runs what was cancelled.
  const installed = core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7' }), {
    ...known({ state: 'idle', job: null, last: 'succeeded' }, { version: '1.1.0+7', confirmed: true }),
    history: [],
  });
  assert.equal(installed.title, 'Installed despite the cancellation');
  assert.equal(installed.tone, 'warn');
  assert.deepEqual(states(installed), new Array(7).fill('done'));
  assert.match(installed.text, /It now runs 1\.1\.0\+7\.$/);
  assert.match(installed.next, /upload a newer version/);
  // On something else: that its last update went through is not about this one.
  const other = core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.0.0+3' }), {
    ...known({ state: 'idle', job: null, last: 'succeeded' }),
    history: [],
  });
  assert.equal(other.title, 'Cancelled');
  assert.equal(other.installed, undefined);
  assert.match(other.text, /it stops there and keeps the firmware it had/);

  // Not confirmed: the board has not said that its update went through.
  const onTrial = core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7' }), {
    ...known({ state: 'idle', job: null, last: 'succeeded' }, { version: '1.1.0+7', confirmed: false }),
    history: [],
  });
  assert.equal(onTrial.unsure, true);
  assert.equal(onTrial.installed, undefined);
});

test('a version on a board that another deployment put there is not put down to this one', () => {
  const id = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const other = 'cranium-1-1-0-b7-20261010T120500Z-0b0b';
  const board = {
    lastSeen: NOON,
    fw: { version: '1.1.0+7', confirmed: true },
    ota: { state: 'idle', job: null, last: 'succeeded' },
  };
  const entry = (deployment, status, version = '1.1.0+7') => ({ deployment, version, status });
  const told = (history, known) =>
    core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7' }), {
      board,
      deployment: id,
      version: '1.1.0+7',
      history,
      ...known,
    });

  // Offered again, and installed by that: this deployment stopped where it was told to.
  const later = told([entry(id, 'CANCELED'), entry(other, 'SUCCEEDED')]);
  assert.equal(later.title, 'Cancelled');
  assert.equal(later.tone, 'idle');
  assert.equal(later.installed, undefined);
  assert.equal(later.installedBy, other);
  assert.match(later.text, /and it stopped there\. Another deployment installed 1\.1\.0\+7\.$/);
  assert.deepEqual(states(later), ['done', 'done', 'stopped', ...new Array(4).fill('skipped')]);
  assert.equal(later.retry, false, 'the board runs it already: offering it again would be refused');
  assert.equal(
    told([entry(id, 'CANCELED'), entry(other, 'IN_PROGRESS')]).installedBy,
    other,
    'on trial under the other'
  );

  // Nobody else installed it, and the board says that its last update went through: it did so all the same.
  for (const history of [
    [],
    [entry(id, 'CANCELED')],
    [entry(id, 'CANCELED'), entry(other, 'REJECTED')],
    [entry(id, 'CANCELED'), entry(other, 'SUCCEEDED', '1.0.0+3')],
  ]) {
    const installed = told(history);
    assert.equal(installed.title, 'Installed despite the cancellation');
    assert.equal(installed.installed, true);
    assert.equal(installed.installedBy, undefined);
  }
  // Without a version on the entry, the name of the deployment has it.
  assert.equal(told([{ deployment: other, version: null, status: 'SUCCEEDED' }]).installedBy, other);

  // Not read yet: nothing is claimed either way.
  const unknown = told(null);
  assert.equal(unknown.title, 'Cancelled');
  assert.equal(unknown.unsure, true);
  assert.equal(
    unknown.text,
    'Cancelled after the board had started. The board now runs 1.1.0+7; how it got there is not on record.'
  );
  assert.doesNotMatch(unknown.text, /keeps the firmware it had/);
  assert.equal(unknown.retry, false);
  assert.equal(told(undefined).unsure, true, 'where the list is not asked for, the same');

  // The list is cut, and the rest of it may hold the job that installed it. One that it does hold still counts.
  const cut = told([entry(id, 'CANCELED')], { historyCut: true });
  assert.equal(cut.title, 'Cancelled');
  assert.equal(cut.unsure, true);
  assert.equal(cut.installed, undefined);
  assert.match(cut.text, /how it got there is not on record\.$/);
  assert.equal(told([entry(other, 'SUCCEEDED')], { historyCut: true }).installedBy, other);

  // It came some other way, for all anyone knows: flashed over USB, which leaves no record.
  const flashed = told([entry(id, 'CANCELED')], {
    board: { ...board, ota: { state: 'idle', job: null, last: 'none' } },
  });
  assert.equal(flashed.title, 'Cancelled');
  assert.equal(flashed.unsure, true);
  assert.equal(flashed.installed, undefined);
  assert.deepEqual(states(flashed), ['done', 'done', ...new Array(5).fill('unknown')]);
  assert.equal(told([entry(id, 'CANCELED')], { board: { ...board, ota: null } }).unsure, true);

  // Or from a job that this console did not start, whose version it cannot know.
  const outside = (status, deployment = 'cranium-bench-20261010T100000-0a0a') =>
    told([entry(id, 'CANCELED'), { deployment, version: null, status }]);
  assert.equal(outside('SUCCEEDED').unsure, true);
  assert.equal(outside('IN_PROGRESS').unsure, true);
  assert.equal(outside('FAILED').installed, true, 'a job that failed installed nothing');

  // When last seen.
  const quiet = core.describeExecution(
    execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7', online: false }),
    { board: { ...board, online: false }, deployment: id, version: '1.1.0+7', history: [] }
  );
  assert.match(quiet.text, /had gone too far to be stopped\. When last seen, it ran 1\.1\.0\+7\.$/);
  const quietUnsure = core.describeExecution(
    execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7', online: false }),
    { board: { ...board, online: false }, deployment: id, version: '1.1.0+7', history: null }
  );
  assert.equal(
    quietUnsure.text,
    'Cancelled after the board had started. When last seen, the board ran 1.1.0+7; how it got there is not on record.'
  );

  // A board that is still restarting says so, whatever its list holds.
  const restarting = core.describeExecution(execution('cancelled', { startedAt: STARTED, reported: '1.1.0+7' }), {
    board: { ...board, ota: { state: 'rebooting', job: id } },
    deployment: id,
    version: '1.1.0+7',
    history: null,
  });
  assert.equal(restarting.title, 'Finishing despite the cancellation');
});

test('how a cancelled update ended is not claimed where it cannot be known', () => {
  const id = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const board = (fw, ota = { state: 'idle', job: null }) => ({
    lastSeen: NOON,
    fw: { version: fw, confirmed: true },
    ota,
  });
  const said = (changes, known) =>
    core.describeExecution(execution('cancelled', changes), { deployment: id, version: '1.1.0+7', ...known });

  // A newer version came later. Whether this one had finished before that is on no record.
  const movedOn = said({ startedAt: STARTED, reported: '2.0.0+0' }, { board: board('2.0.0+0'), history: [] });
  assert.equal(movedOn.title, 'Cancelled');
  assert.equal(movedOn.unsure, true);
  assert.equal(movedOn.retry, false, 'the board would refuse an older version');
  assert.equal(
    movedOn.text,
    'Cancelled after the board had started. The board reports that it runs 2.0.0+0. This page cannot tell how this update ended.'
  );
  assert.doesNotMatch(movedOn.text, /stops there|keeps the firmware/);
  assert.deepEqual(states(movedOn), ['done', 'done', ...new Array(5).fill('unknown')]);

  // The board list has not been read, so a restart cannot be told from a stop.
  const unread = said({ startedAt: STARTED, reported: '1.0.0+3' }, { board: null, history: null, unread: true });
  assert.equal(unread.unsure, true);
  assert.equal(unread.retry, false);
  assert.doesNotMatch(unread.text, /stops there|keeps the firmware/);
  assert.deepEqual(states(unread), ['done', 'done', ...new Array(5).fill('unknown')]);
  // Once it has been, it can.
  const read = said({ startedAt: STARTED, reported: '1.0.0+3' }, { board: board('1.0.0+3'), history: null });
  assert.match(read.text, /it stops there and keeps the firmware it had/);
  assert.equal(read.retry, true);

  // The board runs this version, and its own list has not been read.
  const unsure = said({ startedAt: STARTED, reported: '1.1.0+7' }, { board: board('1.1.0+7'), history: null });
  assert.deepEqual(states(unsure), ['done', 'done', ...new Array(5).fill('unknown')]);

  // Cancelled at the button, and the board has this version or a newer one all the same.
  for (const reported of ['1.1.0+7', '2.0.0+0']) {
    const later = said({ reported }, { board: board(reported), history: null });
    assert.equal(later.retry, false);
    assert.equal(later.next, null);
    // Whether that came before the offer or after it is on no record either.
    assert.equal(
      later.text,
      `Cancelled before the board started, so this deployment installed nothing. The board reports that it runs ${reported}.`
    );
    assert.doesNotMatch(later.text, /since|moved/);
    // How it got there is not known: no deployment gets the credit.
    assert.doesNotMatch(later.text, /later one|another deployment/i);
  }
  // With the old version still on it, it can be offered again as before.
  const early = said({ reported: '1.0.0+3' }, { board: board('1.0.0+3') });
  assert.equal(early.retry, true);
});

test('a board that a cancellation found restarting keeps a deployment going until it has settled', () => {
  const at = Date.parse(NOON);
  const job = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const run = { id: job, status: 'CANCELED' };
  const board = (state, online = true, lastSeen = NOON) => ({ online, lastSeen, ota: { state, job } });
  assert.equal(core.stillFinishing(run, [board('rebooting')], at), true);
  assert.equal(core.stillFinishing(run, [board('testing')], at), true);
  // A board can drop off AWS during the swap, which takes over a minute.
  assert.equal(core.stillFinishing(run, [board('rebooting', false)], at + 60000), true);
  // And not for ever.
  assert.equal(core.stillFinishing(run, [board('rebooting', false)], at + 3600000), false);
  // Nothing else counts.
  assert.equal(core.stillFinishing(run, [board('downloading')], at), false);
  assert.equal(core.stillFinishing(run, [board('idle')], at), false);
  assert.equal(core.stillFinishing({ ...run, id: 'another' }, [board('rebooting')], at), false);
  assert.equal(core.stillFinishing({ ...run, status: 'COMPLETED' }, [board('rebooting')], at), false);
  assert.equal(core.stillFinishing(run, null, at), false);
  assert.equal(core.stillFinishing(run, [{ online: false, lastSeen: null, ota: null }], at), false);
});

test('a board that already runs a version is not offered it again', () => {
  const refused = describe('refused', { reason: 'not_newer' });
  assert.equal(refused.retry, false);
  assert.match(refused.next, /upload a newer version and deploy that/);
  assert.doesNotMatch(refused.next, /Deal with that/);
});

test('what the server checks about an image has a name for every way it can refuse one', () => {
  const source = new URL('../../api/src/lib/mcuboot.mjs', import.meta.url);
  const handler = new URL('../../api/src/handlers/firmware.mjs', import.meta.url);
  const named = new Set(core.IMAGE_CHECKS.flatMap((check) => check.codes));
  // The one that is not about an image: the server's own key does not load.
  const refusals = [...readFileSync(source, 'utf8').matchAll(/\bfail\('([a-z_]+)'/g)]
    .map((match) => match[1])
    .filter((code) => code !== 'bad_signing_key');
  assert.equal(refusals.length > 10, true);
  for (const code of refusals) {
    assert.equal(named.has(code), true, `the refusal ${code} has no check`);
    assert.notEqual(core.failedCheck(code), null, code);
  }
  for (const code of ['version_zero', 'version_exists', 'version_not_newer']) {
    assert.match(readFileSync(handler, 'utf8'), new RegExp(`'${code}'`));
    assert.equal(core.failedCheck(code), 'Version');
  }
  // Not a check of the image.
  for (const code of ['upload_conflict', 'release_manager_required', 'gateway', 'constructor']) {
    assert.equal(core.failedCheck(code), null, code);
  }
});

test('an update that ended short says what to do next, and whether offering it again makes sense', () => {
  const rolledBack = describe('rolled_back');
  assert.match(rolledBack.next, /upload a newer version/);
  assert.equal(rolledBack.retry, false, 'the same image would only roll back again');
  for (const [phase, extra] of [
    ['declined', {}],
    ['refused', { reason: 'too_large' }],
    ['failed', { reason: 'download_failed' }],
    ['failed', { reason: 'something_new' }],
    ['cancelled', {}],
    ['timed_out', {}],
  ]) {
    const ended = describe(phase, extra);
    assert.equal(ended.retry, true, phase);
    assert.match(ended.next, /new deployment/, phase);
  }
  for (const phase of ['waiting_for_device', 'waiting_for_button', 'downloading', 'succeeded']) {
    assert.equal(describe(phase).next, null, phase);
    assert.equal(describe(phase).retry, false, phase);
  }
});

test("the newest entry of a board's history uses the board's own word for how it ended", () => {
  const label = (status, last) => core.describeHistory(status, last).label;
  assert.equal(label('FAILED', 'rolled_back'), 'Rolled back');
  assert.equal(label('REJECTED', 'declined'), 'Declined on the board');
  assert.equal(label('REJECTED', 'refused'), 'Refused by the board');
  // Only where the status leaves it open, and where the board's word fits the status.
  assert.equal(label('FAILED', 'declined'), 'Failed');
  assert.equal(label('SUCCEEDED', 'rolled_back'), 'Installed');
  assert.equal(label('REJECTED', null), 'Refused or declined');
  assert.equal(label('FAILED', 'constructor'), 'Failed');
});

test('what the server says in the terms of the file format is said in plain words', () => {
  const said = (code, message = 'Its own words.') => core.plainMessage(new core.ApiError(422, code, message));
  assert.match(said('unexpected_tlv'), /not signed the way this project requires/);
  assert.match(said('malformed_tlv'), /cannot be read/);
  assert.equal(said('wrong_key'), 'Its own words.');
  assert.equal(said('constructor'), 'Its own words.');
});

test('what a cancellation did is told by what the boards were doing, and as asked for', () => {
  const said = (changes) => core.cancelNotice({ force: false, withdrawn: false, started: 0, ...changes });
  assert.match(said({}), /no longer offered/);
  assert.match(said({ started: 1 }), /^Cancelled\. 1 board that had started carries on\.$/);
  assert.match(said({ started: 2 }), /^Cancelled\. 2 boards that had started carry on\.$/);
  assert.match(said({ force: true }), /no longer offered/);
  assert.match(said({ force: true, started: 1 }), /have been asked to stop/);
  assert.match(said({ force: true, withdrawn: true, started: 1 }), /^Stop requested\./);
  assert.doesNotMatch(said({ force: true, started: 1 }), /being stopped/);
});

test('the time of day is said for today, and with the day for another day', () => {
  const now = Date.parse('2026-10-10T12:00:00');
  assert.doesNotMatch(core.clockTime('2026-10-10T09:30:00', now), /Oct/);
  assert.match(core.clockTime('2026-10-10T09:30:00', now), /09|9/);
  assert.match(core.clockTime('2026-10-08T09:30:00', now), /Oct/);
  assert.equal(core.clockTime('not a time', now), '');
});

test('an image that lost its trial is not said to have kept the old firmware', () => {
  const description = describe('failed', { reason: 'trial_lost', ranAtEnd: '1.5.1+0' });
  assert.equal(description.tone, 'bad');
  assert.equal(description.title, 'Its trial was cut short');
  assert.doesNotMatch(description.text, /kept running/);
  assert.match(description.text, /proved nothing/);
  assert.equal(states(description).indexOf('failed'), 5);
});

test('a failure is pinned to the step the board names, and only then', () => {
  const failedAt = (reason) => states(describe('failed', { reason })).indexOf('failed');
  assert.equal(failedAt('download_failed'), 2);
  assert.equal(failedAt('digest_mismatch'), 3);
  assert.equal(failedAt('header_mismatch'), 3);
  assert.equal(failedAt('not_installed'), 4);
  assert.equal(failedAt('flash_error'), -1);
  assert.equal(failedAt('interrupted'), -1);
  assert.equal(failedAt('something_new'), -1);
  assert.equal(failedAt(null), -1);

  const known = [
    'download_failed',
    'digest_mismatch',
    'header_mismatch',
    'flash_error',
    'interrupted',
    'not_installed',
  ];
  for (const reason of known) {
    const description = describe('failed', { reason });
    assert.equal(description.tone, 'bad');
    assert.equal(description.code, null);
    assert.match(description.text, /It kept running the firmware it had\./);
  }
});

test('a reason the console has no words for is shown as the board gave it', () => {
  assert.equal(describe('failed', { reason: 'something_new' }).code, 'something_new');
  assert.equal(describe('refused', { reason: 'something_new' }).code, 'something_new');
  assert.equal(describe('failed', { reason: null }).code, null);
  // A refusal reported while the update was already under way is a failure with that reason.
  assert.match(describe('failed', { reason: 'not_newer' }).text, /already ran this version or a newer one/);

  const unknown = describe('a_phase_from_the_future');
  assert.equal(unknown.code, 'a_phase_from_the_future');
  assert.equal(unknown.steps.length, 7);
});

test('a word from a board is never mistaken for something every object has', () => {
  const inherited = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
  for (const word of inherited) {
    for (const phase of ['failed', 'refused']) {
      const description = describe(phase, { reason: word });
      assert.equal(description.code, word);
      assert.doesNotMatch(description.text, /undefined|native code|\[object/);
    }
    const update = core.describeUpdate({
      thing: THING,
      online: true,
      ota: { state: 'idle', job: null, progress: 0, last: word, error: word },
    });
    assert.equal(update.title, 'No update in progress');
    assert.equal(update.text, '');

    const line = core.describeAudit({ action: word, target: word, outcome: word });
    assert.equal(line.verb, word);
    assert.deepEqual(line.outcome, { tone: 'idle', icon: 'minus', label: word });
    assert.equal(line.href, null);
  }
});

test('an execution status has words even when the phase is not known', () => {
  const statuses = [
    'QUEUED',
    'IN_PROGRESS',
    'SUCCEEDED',
    'FAILED',
    'TIMED_OUT',
    'REJECTED',
    'REMOVED',
    'CANCELED',
    'NEW_STATUS',
  ];
  for (const status of statuses) {
    const description = core.describeStatus(status);
    assert.equal(TONES.includes(description.tone), true);
    assert.equal(description.label.length > 3, true);
  }
});

test('what a board last reported about updates is put into words', () => {
  const ota = (state, extra = {}) => ({ state, job: DEPLOYMENT, progress: 0, last: 'none', error: '', ...extra });
  const update = (report, online = true) => core.describeUpdate({ thing: THING, online, ota: report });
  const idle = (extra = {}) => update(ota('idle', { job: null, ...extra }));

  assert.equal(update(null).title, 'Nothing reported');
  assert.equal(idle().title, 'No update in progress');
  assert.equal(idle({ last: 'succeeded' }).tone, 'good');
  assert.equal(idle({ last: 'rolled_back', error: 'not confirmed' }).tone, 'bad');
  assert.equal(idle({ last: 'failed', error: 'download_failed' }).text, 'The download failed');
  assert.match(idle({ last: 'refused', error: 'not_newer' }).text, /already ran this version/);
  assert.equal(idle({ last: 'a new word' }).title, 'No update in progress');

  const downloading = update(ota('downloading', { progress: 40 }));
  assert.equal(downloading.title, 'Downloading 1.1.0+7');
  assert.equal(downloading.progress, 40);
  assert.equal(downloading.deployment, DEPLOYMENT);
  assert.equal(update(ota('downloading', { job: null })).title, 'Downloading an update');

  // A board that waits for its button asks for a person, in the tone kept for that.
  const waiting = update(ota('awaiting_user'));
  assert.equal(waiting.title, 'Press Button\u00a01 on the board');
  assert.equal(waiting.tone, 'act');
  assert.match(waiting.text, /^1\.1\.0\+7 is on offer\. Button 1 on the board installs it/);
  assert.equal(waiting.deployment, DEPLOYMENT);

  // An offline board's words are old news and say so.
  const stale = update(ota('downloading', { progress: 40 }), false);
  assert.equal(stale.title, 'Was downloading 1.1.0+7 when last seen');
  assert.equal(stale.progress, null);
  assert.equal(stale.tone, 'idle');
  const gone = update(ota('awaiting_user'), false);
  assert.equal(gone.title, 'Was waiting for Button\u00a01 when last seen');
  assert.equal(gone.tone, 'idle');
  assert.equal(gone.text, '');
  for (const state of [
    'awaiting_user',
    'downloading',
    'verifying',
    'rebooting',
    'testing',
    'bluetooth',
    'a_new_state',
  ]) {
    assert.match(update(ota(state), false).title, /^Was [a-z].* when last seen$/, state);
  }

  // A person at the board opened Bluetooth for a phone: no deployment is moving it.
  const bluetooth = update(ota('bluetooth', { job: null }));
  assert.equal(bluetooth.title, 'Open for an update over Bluetooth');
  assert.equal(bluetooth.tone, 'live');
  assert.match(bluetooth.text, /Updates from here wait until it closes/);
  assert.equal(update(ota('bluetooth'), false).title, 'Was open for an update over Bluetooth when last seen');

  assert.equal(TONES.includes(update(ota('a_new_state')).tone), true);
});

test('a deployment as a whole is summed up from its boards', () => {
  const none = {
    queued: 0,
    inProgress: 0,
    succeeded: 0,
    failed: 0,
    rejected: 0,
    canceled: 0,
    timedOut: 0,
    removed: 0,
  };
  const summary = (status, counts) =>
    core.describeDeployment({ status, things: [THING, THING], counts: { ...none, ...counts } }).label;
  assert.equal(summary('IN_PROGRESS', { inProgress: 1, queued: 1 }), 'Updating');
  assert.equal(summary('IN_PROGRESS', { queued: 2 }), 'Waiting for boards');
  assert.equal(summary('COMPLETED', { succeeded: 2 }), 'Succeeded');
  assert.equal(summary('COMPLETED', { succeeded: 1, failed: 1 }), 'Partly succeeded');
  assert.equal(summary('COMPLETED', { failed: 1, timedOut: 1 }), 'Failed');
  assert.equal(summary('COMPLETED', { rejected: 2 }), 'Not installed');
  assert.equal(summary('CANCELED', { canceled: 2 }), 'Cancelled');
  // Cancelling leaves boards that had started alone, and the badge does not hide them.
  assert.equal(summary('CANCELED', { inProgress: 1, canceled: 1 }), 'Cancelled, 1 board still working');
  assert.equal(summary('CANCELED', { succeeded: 2 }), 'Cancelled, 2 boards finished');
  // A deployment that is over and went wrong has a sentence of its own, for the overview.
  const said = (status, counts) =>
    core.describeDeployment({ status, things: [THING, THING], counts: { ...none, ...counts } }).said ?? null;
  assert.equal(said('COMPLETED', { failed: 2 }), 'The last deployment failed.');
  assert.equal(said('COMPLETED', { succeeded: 1, failed: 1 }), 'The last deployment partly succeeded.');
  assert.equal(said('CANCELED', { succeeded: 1 }), 'The last deployment was cancelled, but 1 board finished it.');
  // One that went through has its own, so that it is not the quietest outcome.
  // Without the board list it is only told as something that happened.
  assert.equal(said('COMPLETED', { succeeded: 2 }), 'The update was installed and confirmed on 2 boards.');
  const through = { status: 'COMPLETED', version: '1.1.0+7', things: [THING], counts: { ...none, succeeded: 1 } };
  assert.equal(core.describeDeployment(through).said, '1.1.0+7 was installed and confirmed.');
  const board = (changes) => ({ thing: THING, online: true, fw: { version: '1.1.0+7', confirmed: true }, ...changes });
  assert.equal(core.describeDeployment(through, [board()]).said, '1.1.0+7 is installed and confirmed.');
  assert.equal(
    core.describeDeployment(through, [board({ online: false })]).said,
    '1.1.0+7 was installed and confirmed.'
  );
  assert.equal(
    core.describeDeployment(through, [board({ fw: { version: '2.0.0+0', confirmed: true } })]).said,
    '1.1.0+7 was installed and confirmed.'
  );
  assert.equal(said('CANCELED', { canceled: 2 }), null);
  assert.equal(summary('SCHEDULED', {}), 'Scheduled');
  assert.equal(summary('DELETION_IN_PROGRESS', {}), 'Being deleted');
  assert.equal(summary('SOMETHING_NEW', {}), 'Unknown');

  const counted = core.describeCounts({ ...none, queued: 2, inProgress: 1, failed: 1 });
  assert.deepEqual(
    counted.map((entry) => `${entry.count} ${entry.label}`),
    ['1 updating', '2 waiting', '1 failed']
  );
  // A board that waits for a person is told apart from one that only has yet to come online.
  const words = (counts, atButton) =>
    core.describeCounts({ ...none, ...counts }, atButton).map((entry) => `${entry.count} ${entry.label}`);
  assert.deepEqual(words({ queued: 3 }, 1), ['1 waiting for Button\u00a01', '2 waiting']);
  assert.deepEqual(words({ queued: 1 }, 1), ['1 waiting for Button\u00a01']);
  assert.deepEqual(words({ queued: 1 }, 5), ['1 waiting for Button\u00a01'], 'never more than are waiting');
  assert.equal(core.describeCounts({ ...none, queued: 1 }, 1)[0].tone, 'act');
});

test('an entry of the activity log reads as a sentence and links only to what exists', () => {
  const entry = (action, target, outcome = 'ok', detail = []) =>
    core.describeAudit({ action, target, outcome, detail });
  const said = (line) => [line.verb, line.label, line.tail, core.auditBoards(line)].filter(Boolean).join(' ');

  assert.deepEqual(entry('firmware.upload', '1.1.0+7'), {
    icon: 'upload',
    verb: 'uploaded firmware',
    label: '1.1.0+7',
    tail: '',
    outcome: null,
    href: '#/firmware',
    facts: [],
    scripted: false,
    boards: [],
    boardCount: 0,
    byName: false,
  });
  // What a script sent past the gateway is told apart. A request through the gateway cannot carry this id.
  assert.equal(
    core.describeAudit({
      action: 'firmware.revoke',
      target: '1.1.0+7',
      outcome: 'ok',
      detail: [],
      requestId: 'bench-0123',
    }).scripted,
    true
  );
  assert.equal(
    core.describeAudit({
      action: 'firmware.revoke',
      target: '1.1.0+7',
      outcome: 'ok',
      detail: [],
      requestId: 'LvC5hbench-=',
    }).scripted,
    false
  );
  assert.equal(said(entry('firmware.revoke', '1.1.0+7')), 'revoked firmware 1.1.0+7');

  // A deployment is called by the version it installs. Its id is one of the details,
  // and the version is not said twice.
  // Which boards it went to: by name where the entry names them, else how many.
  const started = entry('deployment.create', DEPLOYMENT, 'ok', [
    ['version', '1.1.0+7'],
    ['things', '2'],
  ]);
  assert.equal(said(started), 'deployed 1.1.0+7 to 2 boards');
  assert.equal(started.href, `#/deployments/${DEPLOYMENT}`);
  assert.deepEqual(
    started.facts.map((fact) => [fact.label, fact.value, fact.code]),
    [['Deployment', DEPLOYMENT, true]]
  );
  assert.equal(said(entry('deployment.cancel', DEPLOYMENT)), 'cancelled the deployment of 1.1.0+7');
  assert.equal(said(entry('deployment.cancel', DEPLOYMENT, 'rejected')), 'tried to cancel the deployment of 1.1.0+7');
  assert.equal(said(entry('deployment.create', '1.1.0+7', 'rejected')), 'tried to deploy 1.1.0+7');
  assert.equal(said(entry('deployment.create', DEPLOYMENT, 'rejected')), 'tried to deploy 1.1.0+7');
  assert.equal(said(entry('deployment.create', DEPLOYMENT)), 'deployed 1.1.0+7');
  // An id whose version is out of range is shown as it is.
  const odd = 'cranium-999-0-0-b1-20261010T221500Z-ffff';
  assert.equal(entry('deployment.cancel', odd).label, odd);
  // Without a target no sentence ends in "of".
  assert.equal(said(entry('deployment.cancel', '', 'rejected')), 'tried to cancel a deployment');
  assert.equal(said(entry('deployment.create', '')), 'started a deployment');
  assert.equal(said(entry('deployment.create', '', 'rejected')), 'tried to start a deployment');
  // Nor does one stop short: a refused request may not have named anything.
  assert.equal(said(entry('firmware.upload', '', 'rejected')), 'tried to upload a file');
  assert.equal(said(entry('firmware.revoke', '', 'denied')), 'tried to revoke a release');

  const refused = entry('firmware.upload', 'zephyr.signed.bin', 'rejected');
  assert.equal(refused.href, null);
  assert.equal(said(refused), 'tried to upload zephyr.signed.bin');
  assert.equal(refused.outcome.label, 'Refused');
  assert.equal(entry('deployment.create', '1.1.0+7', 'denied').outcome.label, 'Not allowed');
  assert.equal(entry('deployment.create', '1.1.0+7', 'error').outcome.label, 'Server error');
  assert.equal(entry('something.new', 'javascript:alert(1)', 'odd').href, null);
  assert.equal(entry('something.new', 'x', 'odd').verb, 'something.new');
});

test("the details of an entry are put in the words of the console, not in the API's field names", () => {
  const facts = (action, outcome, detail) => core.describeAudit({ action, target: '1.1.0+7', outcome, detail }).facts;
  const said = (list) => list.map((fact) => `${fact.label}${fact.phrase ? '' : ':'} ${fact.value}`);
  const digest = 'ab'.repeat(32);

  // In an order that reads well, whatever order the API sent them in.
  const upload = facts('firmware.upload', 'rejected', [
    ['sha256', digest],
    ['size', '1264'],
    ['filename', 'zephyr.signed.bin'],
    ['code', 'wrong_key'],
  ]);
  assert.deepEqual(said(upload), [
    'Refused with wrong_key',
    'File zephyr.signed.bin',
    'Size 1,264 bytes',
    `SHA-256 ${digest}`,
  ]);
  // Identifiers are marked as such; a size or a count is not one.
  assert.deepEqual(
    upload.map((fact) => fact.code),
    [true, true, false, true]
  );
  // A refusal is said in words where there are words for it, and only there.
  assert.equal(upload[0].words, 'Signed with a different key than this project’s');
  assert.equal(facts('firmware.upload', 'rejected', [['code', 'something_new']])[0].words, null);
  // The name of the file is not said twice, when it is what the entry is about.
  const named = core.describeAudit({
    action: 'firmware.upload',
    target: 'x.bin',
    outcome: 'rejected',
    detail: [['filename', 'x.bin']],
  });
  assert.deepEqual(named.facts, []);

  // A reason is prose, kept whole, and a revocation counts the deployments it cancelled.
  const reason = 'Pads stop responding after a few minutes of use.';
  const revoke = facts('firmware.revoke', 'ok', [
    ['reason', reason],
    ['cancelled', '1'],
  ]);
  assert.deepEqual(said(revoke), [`Reason: ${reason}`, 'Deployments cancelled 1']);
  assert.equal(revoke[0].code, false);

  assert.deepEqual(said(facts('deployment.cancel', 'ok', [['force', 'true']])), [
    'Asked to withdraw the offer and stop boards that had started',
  ]);
  assert.deepEqual(
    said(
      facts('deployment.cancel', 'error', [
        ['force', 'false'],
        ['cancelled', 'true'],
        ['code', 'internal'],
      ])
    ),
    ['Failed with internal', 'Asked to withdraw the offer', 'Cancelled all the same']
  );
  assert.deepEqual(
    said(
      facts('deployment.create', 'rejected', [
        ['version', '1.1.0+7'],
        ['things', '2'],
        ['code', 'device_busy'],
      ])
    ),
    ['Refused with device_busy']
  );
  // A version that is not the target is said.
  assert.deepEqual(said(facts('deployment.create', 'ok', [['version', '9.9.9+9']])), ['Version 9.9.9+9']);

  // A revocation that could not be completed says which steps are left. One that
  // completes what an earlier request began says so in its sentence.
  assert.deepEqual(
    said(
      facts('firmware.revoke', 'error', [
        ['reason', 'A fault.'],
        ['cancelled', '0'],
        ['incomplete', 'tag cancel record'],
        ['code', 'revoke_incomplete'],
      ])
    ),
    [
      'Failed with revoke_incomplete',
      'Left undone: refusing the image, cancelling the deployments, recording that it is done',
      'Reason: A fault.',
      'Deployments cancelled 0',
    ]
  );
  assert.deepEqual(said(facts('firmware.revoke', 'error', [['incomplete', 'a_new_step']])), [
    'Left undone: a_new_step',
  ]);
  const finished = core.describeAudit({
    action: 'firmware.revoke',
    target: '1.1.0+7',
    outcome: 'ok',
    detail: [
      ['cancelled', '1'],
      ['resumed', 'true'],
    ],
  });
  assert.equal(finished.verb, 'finished revoking firmware');
  assert.deepEqual(said(finished.facts), ['Deployments cancelled 1']);

  // What the console has no word for is shown as the API named it, last.
  assert.deepEqual(
    said(
      facts('firmware.upload', 'ok', [
        ['somethingNew', 'x'],
        ['size', 'unknown'],
        ['constructor', 'y'],
      ])
    ),
    ['Size unknown', 'somethingNew: x', 'constructor: y']
  );
});

test('a detail of the activity log is kept as long as the API stores it', async () => {
  const reason = 'r'.repeat(200);
  const { api } = answering(200, {
    entries: [
      {
        at: NOON,
        actor: { sub: 's', email: 'e' },
        action: 'firmware.revoke',
        target: '1.1.0+7',
        outcome: 'ok',
        detail: { reason: `${reason}and more`, ['k'.repeat(30)]: 'v' },
        requestId: 'r-1',
      },
    ],
    next: null,
  });
  const [entry] = (await api.audit()).entries;
  assert.deepEqual(entry.detail, [
    ['reason', reason],
    ['k'.repeat(24), 'v'],
  ]);
});

test('a person is named by the address, and the account id is never far', () => {
  const sub = '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
  assert.equal(core.shortAccount(sub), '0b1c2d3e…');
  assert.equal(core.shortAccount('short'), 'short');
  assert.equal(core.shortAccount(undefined), '');
  assert.equal(core.shortAccount(7), '');

  // A reserved domain that can never receive mail; the address exists only here.
  const address = `teammate@${'example.invalid'}`;
  assert.equal(core.nameOf({ sub, email: address }), address);
  // Without an address the account is named by its id, not as "someone".
  assert.equal(core.nameOf({ sub, email: '' }), 'account 0b1c2d3e…');
  assert.equal(core.nameOf({ sub: '', email: '' }), 'an unknown account');
  assert.equal(core.nameOf(null), 'an unknown account');
});

test('entries of the log are filed under the day they happened', () => {
  const now = new Date(2026, 9, 10, 15, 0, 0).getTime();
  assert.equal(core.dayLabel(new Date(2026, 9, 10, 0, 0, 1).toISOString(), now), 'Today');
  assert.equal(core.dayLabel(new Date(2026, 9, 9, 23, 59, 59).toISOString(), now), 'Yesterday');
  assert.notEqual(core.dayLabel(new Date(2026, 9, 8, 12, 0, 0).toISOString(), now), 'Yesterday');
  assert.equal(core.dayLabel('not a time', now), 'Undated');
});

test('an update that is over is told in the past, from what its job recorded', () => {
  const version = '1.1.0+7';
  const board = (fw, online = true) => ({
    thing: THING,
    online,
    lastSeen: NOON,
    fw: { version: fw, confirmed: true },
    ota: null,
  });
  const said = (phase, changes, known) =>
    core.describeExecution(execution(phase, { ...recorded(phase, '1.0.0+3'), ...changes }), { version, ...known });

  // Still so, as far as a board online can say: in the present.
  assert.equal(
    said('succeeded', { ranAtEnd: version }, { board: board(version) }).text,
    'The board runs 1.1.0+7 and has confirmed it.'
  );
  // Not said of a board that cannot say so, or that has left it, or that has not confirmed it.
  assert.equal(
    said('succeeded', { ranAtEnd: version, online: false }, { board: board(version, false) }).text,
    'The board confirmed 1.1.0+7 when this update ended.'
  );
  assert.equal(
    said('succeeded', { ranAtEnd: version }, { board: board('2.0.0+0') }).text,
    'The board confirmed 1.1.0+7 when this update ended. It has since moved to 2.0.0+0.'
  );
  assert.equal(
    said('succeeded', { ranAtEnd: version, online: false }, { board: board('2.0.0+0', false) }).text,
    'The board confirmed 1.1.0+7 when this update ended. When last seen, it had moved to 2.0.0+0.'
  );
  assert.equal(
    said(
      'succeeded',
      { ranAtEnd: version },
      {
        board: { ...board(version), fw: { version, confirmed: false } },
      }
    ).text,
    'The board confirmed 1.1.0+7 when this update ended.'
  );

  // Every ending keeps to what was recorded, whatever the board says today.
  const later = board('2.0.0+0');
  for (const [phase, changes] of [
    ['declined', { reason: 'declined' }],
    ['refused', { reason: 'too_large' }],
    ['failed', { reason: 'download_failed' }],
    ['failed', { reason: 'something_new' }],
    ['rolled_back', { reason: 'rolled_back' }],
  ]) {
    const told = said(phase, changes, { board: later });
    assert.match(told.text, /1\.0\.0\+3/, phase);
    assert.match(told.text, /It has since moved to 2\.0\.0\+0\.$/, phase);
    assert.doesNotMatch(told.text, /\b(?:reports|keeps|runs|is larger)\b/, phase);
  }
  // Timed out and cancelled have no such record: what they name is the board's own latest report.
  assert.match(said('timed_out').text, /The board reports that it runs 1\.0\.0\+3\.$/);
  assert.match(said('timed_out', { online: false }).text, /When last seen, the board reported 1\.0\.0\+3\.$/);
  assert.match(
    said('cancelled', { online: false }).text,
    /Nothing was installed\. When last seen, the board reported 1\.0\.0\+3\.$/
  );
  assert.equal(
    said('cancelled', { reported: '2.0.0+0', online: false }).text,
    'Cancelled before the board started, so this deployment installed nothing. When last seen, the board reported 2.0.0+0.'
  );
});

test('an update is offered again only where the board would not refuse it: the rule of the dialog', () => {
  const version = '1.1.0+7';
  const board = (fw) => ({
    thing: THING,
    online: true,
    lastSeen: NOON,
    fw: { version: fw, confirmed: true },
    ota: null,
  });
  const said = (phase, changes, known) =>
    core.describeExecution(execution(phase, { ...recorded(phase, '1.0.0+3'), ...changes }), { version, ...known });
  const endings = [
    ['declined', { reason: 'declined' }],
    ['refused', { reason: 'too_large' }],
    ['failed', { reason: 'download_failed' }],
    ['failed', { reason: 'something_new' }],
    ['timed_out', {}],
    ['cancelled', {}],
  ];
  for (const [phase, changes] of endings) {
    const behind = said(phase, changes, { board: board('1.0.0+3') });
    assert.equal(behind.retry, true, phase);
    assert.notEqual(behind.next, null, phase);
    assert.equal(core.alreadyRuns(board('1.0.0+3'), version), false);
    for (const fw of [version, '2.0.0+0']) {
      assert.equal(core.alreadyRuns(board(fw), version), true);
      const ahead = said(phase, changes, { board: board(fw) });
      assert.equal(ahead.retry, false, `${phase} on ${fw}`);
      assert.equal(ahead.next, null, `${phase} on ${fw}`);
    }
    assert.equal(said(phase, changes, { board: null, unread: true }).retry, false, phase);
  }
});

test('a version is off the list only once there is a list', () => {
  const list = [{ version: '1.2.0+0' }, { version: '1.1.6+0' }];
  assert.equal(core.isUnregistered('1.3.0+0', list), true);
  assert.equal(core.isUnregistered('1.1.5+0', list), true);
  assert.equal(core.isUnregistered('1.2.0+0', list), false);
  assert.equal(core.isUnregistered('1.3.0+0', null), false, 'not read yet');
  assert.equal(core.isUnregistered('1.3.0+0', []), false, 'nothing uploaded yet');
  assert.equal(core.isUnregistered(undefined, list), false);
  assert.equal(core.isUnregistered('', list), false);
});

test('where the boards of a finished deployment stand is for the boards to say', () => {
  const run = { version: '1.1.0+7', things: ['a', 'b'] };
  const board = (thing, changes) => ({ thing, online: true, fw: { version: '1.1.0+7', confirmed: true }, ...changes });
  const stateOf = (devices, deployment = run) => core.installStanding(deployment, devices).state;
  assert.equal(stateOf([board('a'), board('b')]), 'current');
  assert.equal(stateOf([board('a'), board('b', { online: false })]), 'unheard');
  assert.equal(stateOf([board('a')]), 'unheard', 'a board that is no longer listed cannot say');
  assert.equal(stateOf([board('a'), board('b', { fw: null })]), 'unheard');
  assert.equal(stateOf([board('a'), board('b', { fw: { version: '1.1.0+7', confirmed: false } })]), 'unheard');
  assert.equal(stateOf(null), 'unheard');
  assert.equal(stateOf([]), 'unheard');
  const moved = core.installStanding(run, [board('a'), board('b', { fw: { version: '2.0.0+0', confirmed: true } })]);
  assert.equal(moved.state, 'moved');
  assert.deepEqual(
    moved.moved.map((device) => device.thing),
    ['b']
  );
  assert.equal(
    stateOf([board('a', { fw: { version: '2.0.0+0', confirmed: true } })], { version: null, things: ['a'] }),
    'unheard'
  );
  // A board outside the deployment has no say in it.
  assert.equal(
    stateOf([board('a'), board('b'), board('c', { fw: { version: '9.9.9+9', confirmed: true } })]),
    'current'
  );
});

test('every code the API can put in a log entry has words', () => {
  const folder = new URL('../../api/src/', import.meta.url);
  const sources = [];
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const at = new URL(`${item.name}${item.isDirectory() ? '/' : ''}`, dir);
      if (item.isDirectory()) walk(at);
      else if (item.name.endsWith('.mjs')) sources.push(readFileSync(at, 'utf8'));
    }
  };
  walk(folder);
  const text = sources.join('\n');
  const codes = new Set(['internal_error', 'throttled']);
  for (const pattern of [
    /\b(?:badRequest|forbidden|conflict|notFound|unprocessable|fail)\(\s*'([a-z_0-9]+)'/g,
    /new HttpError\(\s*\d+,\s*'([a-z_0-9]+)'/g,
  ]) {
    for (const [, code] of text.matchAll(pattern)) codes.add(code);
  }
  // Only reads answer with these, and reads are not logged.
  for (const code of ['invalid_cursor', 'invalid_limit']) assert.equal(codes.delete(code), true, code);
  assert.ok(codes.size > 30, `found ${codes.size} codes`);
  const missing = [...codes].filter((code) => !Object.hasOwn(core.REFUSAL_WORDS, code));
  assert.deepEqual(missing, []);
  for (const words of Object.values(core.REFUSAL_WORDS)) {
    assert.doesNotMatch(words, /[a-z]_[a-z]/, 'words, not a code');
    assert.doesNotMatch(words, /\.$/, 'the page ends the sentence');
  }
  const word = (code) =>
    core.describeAudit({ action: 'firmware.upload', target: '', outcome: 'rejected', detail: [['code', code]] })
      .facts[0].words;
  assert.equal(word('release_manager_required'), 'Only a release manager can do this');
  assert.equal(word('invalid_filename'), 'The file name has characters the server does not accept, or is too long');
});

test('times are told once: by how long ago with the time of day, or by the date and time', () => {
  const now = Date.parse(NOON);
  const recent = new Date(now - 13 * 86400000).toISOString();
  const old = new Date(now - 14 * 86400000).toISOString();
  assert.equal(core.toldByDate(recent, now), false);
  assert.equal(core.toldByDate(old, now), true);
  assert.equal(core.toldByDate('not a time', now), false);
  assert.match(core.timeAgo(recent, now), /^13 d ago$/);
  assert.doesNotMatch(core.timeAgo(old, now), /ago/);
  assert.equal(core.dateAndTime('not a time'), '');
  assert.equal(core.timeOfDay('not a time'), '');
  assert.ok(core.dateAndTime(old).includes(core.timeOfDay(old)));
  assert.ok(core.dateAndTime(old).includes('2026'));
});

test('the client reads how many older updates the server left out, and only a whole number of them', async () => {
  const older = async (olderExecutions) =>
    (
      await answering(200, {
        device: { thing: THING },
        certificates: [],
        executions: [],
        olderExecutions,
      }).api.device(THING)
    ).olderExecutions;
  assert.equal(await older(3), 3);
  assert.equal(await older(0), 0);
  assert.equal(await older(2 ** 32), 2 ** 32);
  for (const nonsense of ['3', 1.5, -1, 2 ** 32 + 1, null, undefined, true, [3], { count: 3 }]) {
    assert.equal(await older(nonsense), 0, JSON.stringify(nonsense));
  }
});

test('the client reads what a job recorded and what a board reports as two things', async () => {
  const read = async (fields) =>
    (
      await answering(200, {
        deployment: {
          id: DEPLOYMENT,
          version: '1.1.0+7',
          status: 'COMPLETED',
          createdAt: NOON,
          things: [THING],
          counts: {},
          executions: [{ thing: THING, status: 'SUCCEEDED', phase: 'succeeded', ...fields }],
        },
      }).api.deployment(DEPLOYMENT)
    ).executions[0];
  const both = async (fields) => {
    const { ranAtEnd, reported } = await read(fields);
    return [ranAtEnd, reported];
  };
  assert.deepEqual(await both({ ranAtEnd: '1.1.0+7', reported: null }), ['1.1.0+7', null]);
  assert.deepEqual(await both({ ranAtEnd: null, reported: '1.0.0+3' }), [null, '1.0.0+3']);
  assert.deepEqual(await both({}), [null, null]);
  // An older server's one field, which meant both, counts as neither.
  assert.deepEqual(await both({ running: '1.0.0+3' }), [null, null]);
  assert.equal(Object.hasOwn(await read({ running: '1.0.0+3' }), 'running'), false);
});

test('a finished update with no version on record names none, and not what the board runs today', () => {
  const today = { thing: THING, online: true, lastSeen: NOON, fw: { version: '2.0.0+0', confirmed: true }, ota: null };
  const told = (phase, reason) =>
    core.describeExecution(execution(phase, { reason }), { board: today, version: '1.1.0+7' });
  assert.equal(told('succeeded').text, 'The board confirmed the new firmware.');
  assert.equal(
    told('declined', 'declined').text,
    'Someone pressed Button 2 on the board to decline this update. Nothing was installed.'
  );
  assert.equal(told('refused', 'too_large').text, 'Refused: the image was larger than the board’s update slot.');
  assert.match(told('failed', 'download_failed').text, / It kept running the firmware it had\.$/);
  assert.match(told('rolled_back', 'rolled_back').text, /so it was never confirmed\.$/);
  for (const [phase, reason] of [
    ['succeeded'],
    ['declined', 'declined'],
    ['refused', 'too_large'],
    ['failed', 'download_failed'],
    ['rolled_back', 'rolled_back'],
  ]) {
    assert.doesNotMatch(told(phase, reason).text, /2\.0\.0\+0|moved/, phase);
  }
  // What a board reports is not taken for the record, should it ever stand there.
  const reportedOnly = core.describeExecution(execution('declined', { reason: 'declined', reported: '2.0.0+0' }), {
    board: today,
    version: '1.1.0+7',
  });
  assert.doesNotMatch(reportedOnly.text, /2\.0\.0\+0/);
});

test('an update that ended with no reason on record does not say which way it went', () => {
  const unread = core.describeExecution(execution('refused', { status: 'REJECTED' }), { version: '1.1.0+7' });
  assert.equal(unread.title, 'Refused or declined');
  assert.equal(unread.text, 'This update was turned down on the board before anything was installed.');
  assert.equal(unread.code, null);
  assert.equal(unread.retry, true);
  assert.equal(unread.next, 'To try again, start a new deployment.');
  assert.deepEqual(states(unread), ['done', 'failed', ...new Array(5).fill('skipped')]);
  assert.equal(labels(unread)[1], 'Not accepted');
  // A reason, known or not, is the board's refusal.
  assert.equal(describe('refused', { reason: 'too_large' }).title, 'Refused by the board');
  const unheard = describe('refused', { reason: 'something_new' });
  assert.equal(unheard.title, 'Refused by the board');
  assert.equal(unheard.text, 'The board refused this update before installing anything.');

  const failed = describe('failed');
  assert.equal(failed.title, 'Failed');
  assert.deepEqual(states(failed), ['done', 'done', ...new Array(5).fill('unknown')]);
  assert.deepEqual(states(describe('failed', { reason: 'something_new' })), [
    'done',
    'done',
    'stopped',
    ...new Array(4).fill('skipped'),
  ]);
});

test('a board that a cancellation found restarting and that has gone offline since is told as last seen', () => {
  const id = 'cranium-1-1-0-b7-20261010T115900Z-0a0a';
  const told = (state, online) =>
    core.describeExecution(
      execution('cancelled', { status: 'CANCELED', startedAt: STARTED, reported: '1.0.0+3', online }),
      {
        board: { online, lastSeen: NOON, fw: { version: '1.0.0+3', confirmed: true }, ota: { state, job: id } },
        deployment: id,
        version: '1.1.0+7',
        history: [],
      }
    );
  const restart = told('rebooting', false);
  assert.equal(restart.title, 'Was restarting into 1.1.0+7 when last seen');
  assert.equal(restart.tone, 'idle');
  assert.match(restart.text, /and it has gone offline since\. What it ends up running will show here\.$/);
  assert.equal(states(restart).includes('current'), false);
  assert.equal(states(restart)[4], 'stopped');
  assert.equal(restart.steps[4].word, 'last seen here');
  const trial = told('testing', false);
  assert.equal(trial.title, 'Was on trial with 1.1.0+7 when last seen');
  assert.equal(states(trial)[5], 'stopped');
  assert.equal(told('rebooting', true).title, 'Finishing despite the cancellation');
  assert.equal(told('testing', true).tone, 'live');
});

test('a board that went offline in the middle of an update is told by where it was, not by what it is doing', () => {
  const version = '1.1.0+7';
  const off = (phase, changes) =>
    core.describeExecution(execution(phase, { status: 'IN_PROGRESS', online: false, ...changes }), { version });
  const on = (phase, changes) =>
    core.describeExecution(execution(phase, { status: 'IN_PROGRESS', online: true, ...changes }), { version });

  const download = off('downloading', { progress: 40 });
  assert.equal(download.title, 'Was downloading 1.1.0+7 when last seen');
  assert.equal(download.tone, 'idle');
  assert.equal(download.progress, null, 'no bar that says it is moving');
  assert.equal(download.said, undefined);
  assert.equal(
    download.text,
    'The board went offline with the download at 40%. The update stays open until the board reports back or the time limit ends.'
  );
  assert.equal(download.brief, 'The board went offline with the download at 40%.');
  assert.deepEqual(states(download), ['done', 'done', 'stopped', 'unknown', 'unknown', 'unknown', 'unknown']);
  assert.equal(download.steps[2].word, 'last seen here');
  assert.equal(download.steps[2].label, 'Downloading');
  assert.equal(download.steps[1].word, undefined);
  assert.equal(
    off('downloading').text,
    'The board went offline during the download. The update stays open until the board reports back or the time limit ends.'
  );

  const checking = off('verifying');
  assert.equal(checking.title, 'Was checking the download of 1.1.0+7 when last seen');
  assert.match(checking.text, /^The board went offline while it was checking the download\. The update stays open/);
  assert.equal(states(checking).indexOf('stopped'), 3);
  const restarting = off('rebooting');
  assert.equal(restarting.title, 'Was restarting into 1.1.0+7 when last seen');
  assert.match(restarting.text, /^The board went offline while it was restarting\. The update stays open/);
  assert.equal(states(restarting).indexOf('stopped'), 4);
  const trial = off('testing');
  assert.equal(trial.title, 'Was on trial with 1.1.0+7 when last seen');
  assert.match(trial.text, /^The board went offline with the new firmware on trial\. It is kept once/);
  assert.equal(states(trial).indexOf('stopped'), 5);
  for (const told of [download, checking, restarting, trial]) {
    assert.doesNotMatch(told.text, /\bis (downloading|checking|restarting|running)\b/);
    assert.equal(told.tone, 'idle');
    assert.equal(states(told).includes('current'), false);
  }
  // Without the version, in words.
  assert.equal(
    core.describeExecution(execution('downloading', { online: false }), {}).title,
    'Was downloading an update when last seen'
  );

  // A board that is there is at it.
  const live = on('downloading', { progress: 40 });
  assert.equal(live.title, 'Downloading 40%');
  assert.equal(live.tone, 'live');
  assert.equal(live.progress, 40);
  assert.equal(live.said, 'Downloading');
  assert.equal(states(live)[2], 'current');
  assert.equal(live.steps[2].word, undefined);
  assert.match(on('testing').text, /^The new firmware is running on trial\. It is kept once/);
  assert.equal(on('verifying').title, 'Checking the download');
  assert.equal(on('rebooting').title, 'Restarting');
  assert.equal(on('testing').title, 'On trial');
});

test('a rollback gives no advice on a build the board has since left behind', () => {
  const version = '1.1.0+7';
  const board = (fw) => ({
    thing: THING,
    online: true,
    lastSeen: NOON,
    fw: { version: fw, confirmed: true },
    ota: null,
  });
  const rolled = (known) =>
    core.describeExecution(execution('rolled_back', { reason: 'rolled_back', ranAtEnd: '1.0.0+3' }), {
      version,
      ...known,
    });
  const advice = 'Fix the build, then upload a newer version and deploy that.';
  assert.equal(rolled({ board: board('1.0.0+3') }).next, advice);
  assert.equal(rolled({}).next, advice);
  assert.equal(rolled({ board: board('2.0.0+0') }).next, null);
  assert.equal(rolled({ board: board(version) }).next, null);
  assert.equal(rolled({ board: null, unread: true }).next, null);
  assert.match(
    rolled({ board: board('2.0.0+0') }).text,
    /That left the board on 1\.0\.0\+3\. It has since moved to 2\.0\.0\+0\.$/
  );
  assert.equal(rolled({ board: board('2.0.0+0') }).retry, false);
});

test("an offline board's silence on updates is told as of when it was last seen", () => {
  const update = (online) =>
    core.describeUpdate({
      thing: THING,
      online,
      ota: { state: 'idle', job: null, progress: 0, last: 'none', error: '' },
    });
  assert.equal(update(true).title, 'No update in progress');
  assert.equal(update(false).title, 'No update in progress when last seen');
  assert.equal(update(false).quiet, true);
});

// API tokens.

const A_TOKEN = `crn_${'A'.repeat(43)}`;
const TOKEN_ID = '0123456789abcdef';

test('the API tokens page has a route of its own, in the Developer section', () => {
  assert.deepEqual(core.parseRoute('#/tokens'), { view: 'tokens' });
  assert.equal(core.routeHash({ view: 'tokens' }), '#/tokens');
  for (const hash of ['#/tokens/', `#/tokens/${TOKEN_ID}`, '#/token', '#/Tokens']) {
    assert.equal(core.parseRoute(hash), null, hash);
  }
});

test("a token's lifetime is a whole number of days from 1 to 90, as typed into its field", () => {
  assert.deepEqual(core.TOKEN_DAYS, { least: 1, most: 90, usual: 30 });
  for (const [typed, days] of [
    ['30', 30],
    [' 7 ', 7],
    ['1', 1],
    ['90', 90],
    [90, 90],
  ]) {
    assert.equal(core.tokenDays(typed), days, String(typed));
  }
  for (const typed of ['', '0', '91', '1.5', '-3', '1e1', 'thirty', '0x10', null, undefined]) {
    assert.equal(core.tokenDays(typed), null, String(typed));
  }
});

test('tokens are listed, made and revoked at the addresses the API has, and read with care', async () => {
  const listed = {
    tokens: [
      { id: TOKEN_ID, name: 'laptop', createdAt: NOON, expiresAt: NOON, revokedAt: null, status: 'active' },
      {
        id: 'fedcba9876543210',
        name: 'x'.repeat(80),
        createdAt: NOON,
        expiresAt: NOON,
        revokedAt: NOON,
        status: 'odd',
      },
      { id: 'not an id', name: 'dropped', status: 'active' },
    ],
    limit: 10,
    maxDays: 90,
  };
  const made = { token: A_TOKEN, id: TOKEN_ID, name: 'laptop', createdAt: NOON, expiresAt: NOON };
  const { api, calls } = client({
    answers: [
      reply(200, listed),
      reply(201, made),
      reply(200, { token: { ...listed.tokens[0], revokedAt: NOON, status: 'revoked' } }),
    ],
  });

  const tokens = await api.tokens();
  assert.deepEqual(
    tokens.tokens.map((token) => [token.id, token.name.length, token.status]),
    [
      [TOKEN_ID, 6, 'active'],
      ['fedcba9876543210', 40, 'expired'],
    ]
  );
  assert.deepEqual([tokens.limit, tokens.maxDays], [10, 90]);
  assert.deepEqual(await api.createToken({ name: 'laptop', days: 30 }), made);
  assert.equal((await api.revokeToken(TOKEN_ID)).status, 'revoked');
  assert.deepEqual(
    calls.map((call) => `${call.options.method} ${call.path}`),
    ['GET /api/tokens', 'POST /api/tokens', `POST /api/tokens/${TOKEN_ID}/revoke`]
  );
  assert.deepEqual(JSON.parse(calls[1].options.body), { name: 'laptop', days: 30 });

  // A reply that does not carry a token of the right form is not taken for one.
  for (const odd of [
    { ...made, token: 'crn_short' },
    { ...made, token: undefined },
    { ...made, id: 'x' },
  ]) {
    assert.equal((await failure(answering(201, odd).api.createToken({ name: 'a', days: 1 }))).code, 'bad_response');
  }
  // An id is checked before it is put into a path.
  const none = client({ answers: [] });
  assert.equal((await failure(none.api.revokeToken('../../firmware'))) instanceof core.ApiError, true);
  assert.equal(none.calls.length, 0);
});

test('the check before a Bluetooth send reads as what it was, with its board and why it was refused', () => {
  const said = (line) => [line.verb, line.label, line.tail].filter(Boolean).join(' ');
  const sha = 'ab'.repeat(32);
  const cleared = core.describeAudit({
    action: 'firmware.bluetooth_send',
    target: '1.1.0+7',
    outcome: 'ok',
    detail: [
      ['sha256', sha],
      ['board', 'Cranium-1A2B'],
    ],
  });
  assert.deepEqual(
    [cleared.icon, said(cleared), cleared.href],
    ['chip', 'was cleared to send 1.1.0+7 over Bluetooth', '#/firmware']
  );
  assert.deepEqual(
    cleared.facts.map((fact) => [fact.label, fact.value, fact.code]),
    [
      ['SHA-256', sha, true],
      ['To board', 'Cranium-1A2B', true],
    ]
  );
  const refused = core.describeAudit({
    action: 'firmware.bluetooth_send',
    target: '1.1.0+7',
    outcome: 'rejected',
    detail: [
      ['code', 'release_revoked'],
      ['sha256', sha],
    ],
  });
  assert.equal(said(refused), 'tried to send 1.1.0+7 over Bluetooth');
  assert.equal(refused.facts[0].words, 'The release is revoked');
  const alone = core.describeAudit({
    action: 'firmware.bluetooth_send',
    target: '',
    outcome: 'rejected',
    detail: [['code', 'invalid_version']],
  });
  assert.equal(said(alone), 'tried to send firmware over Bluetooth');
  const other = core.describeAudit({
    action: 'firmware.bluetooth_send',
    target: '1.1.0+7',
    outcome: 'rejected',
    detail: [['code', 'sha256_mismatch']],
  });
  assert.equal(other.facts[0].words, 'The phone’s image is not the release’s');
  // A phone app's sign-in where it may not go.
  const phone = core.describeAudit({
    action: 'deployment.create',
    target: '1.1.0+7',
    outcome: 'denied',
    detail: [['code', 'phone_not_allowed']],
  });
  assert.equal(phone.facts[0].words, 'The phone app’s sign-in cannot be used for that');
});

test('a deployment says which boards it went to, by the name each has now, and a download reads as one', () => {
  const A = 'cranium-0123456789abcdef';
  const B = 'cranium-fedcba9876543210';
  const C = 'cranium-00000000000000aa';
  const devices = [
    { thing: A, name: 'CRVIHAAN01' },
    { thing: B, name: null },
  ];
  const deployed = (boards, things = String(boards.length)) => ({
    action: 'deployment.create',
    target: DEPLOYMENT,
    outcome: 'ok',
    actor: { sub: 's', email: 'vihaan@example.invalid' },
    detail: [['version', '1.1.0+7'], ['things', things], ...(boards.length > 0 ? [['boards', boards.join(' ')]] : [])],
  });
  assert.equal(core.auditSentence(deployed([A]), devices), 'vihaan@example.invalid deployed 1.1.0+7 to CRVIHAAN01');
  assert.equal(
    core.auditSentence(deployed([A, B]), devices),
    `vihaan@example.invalid deployed 1.1.0+7 to CRVIHAAN01 and ${B}`
  );
  // Three and more: how many in the sentence, and every one among the details.
  const three = core.describeAudit(deployed([A, B, C]));
  assert.equal(core.auditSentence(deployed([A, B, C]), devices), 'vihaan@example.invalid deployed 1.1.0+7 to 3 boards');
  assert.deepEqual(
    three.facts.map((fact) => [fact.key, fact.value]),
    [
      ['boards', `${A} ${B} ${C}`],
      ['target', DEPLOYMENT],
    ]
  );
  // More than the entry could name; and an entry from before the names were recorded.
  assert.equal(core.auditSentence(deployed([], '12'), devices), 'vihaan@example.invalid deployed 1.1.0+7 to 12 boards');
  assert.equal(core.auditBoards(core.describeAudit(deployed([], 'x'))), '');
  // A name that is not a thing name is not taken for one.
  assert.deepEqual(core.describeAudit(deployed(['CRVIHAAN01'])).boards, []);

  const download = {
    action: 'firmware.download',
    target: '1.1.0+7',
    outcome: 'ok',
    actor: { email: 'a@b' },
    detail: [],
  };
  assert.equal(core.auditSentence(download), 'a@b downloaded 1.1.0+7 to a phone');
  assert.equal(core.auditSentence({ ...download, target: '' }), 'a@b downloaded firmware to a phone');
  assert.equal(core.auditSentence({ ...download, outcome: 'denied' }), 'a@b tried to download 1.1.0+7');
  const fromPhone = core.describeAudit({
    ...deployed([A]),
    detail: [
      ['things', '1'],
      ['boards', A],
      ['from', 'phone'],
    ],
  });
  assert.deepEqual(
    fromPhone.facts.map((fact) => [fact.label, fact.value]),
    [
      ['From', 'the phone app'],
      ['Deployment', DEPLOYMENT],
    ]
  );
});

test('a sign-in says where it was made, and nothing more', () => {
  const signIn = (client) => ({
    action: 'account.sign_in',
    target: '',
    outcome: 'ok',
    actor: { sub: 's', email: 'vihaan@example.invalid' },
    detail: [['client', client]],
    requestId: `signin.s.${client}.1793700000`,
  });
  assert.equal(core.auditSentence(signIn('web')), 'vihaan@example.invalid signed in on the website');
  assert.equal(core.auditSentence(signIn('phone')), 'vihaan@example.invalid signed in on the phone app');
  assert.equal(core.auditSentence(signIn('tv')), 'vihaan@example.invalid signed in');
  const line = core.describeAudit(signIn('web'));
  assert.deepEqual([line.icon, line.label, line.facts, line.href, line.scripted], ['user', '', [], null, false]);
});

test("a command at a board's serial console reads as what it did, to which board, never with a value", () => {
  const command = (name, device = 'CRVIHAAN01', outcome = 'ok', extra = []) => ({
    action: 'serial.command',
    target: device,
    outcome,
    actor: { email: 'a@b' },
    detail: [['command', name], ['version', '1.12.0+0'], ...extra],
  });
  assert.equal(core.auditSentence(command('WIFI')), 'a@b set the Wi-Fi network of CRVIHAAN01 over USB');
  assert.equal(core.auditSentence(command('SET_ID')), 'a@b changed the device ID of CRVIHAAN01 over USB');
  assert.equal(core.auditSentence(command('INIT', '')), 'a@b set up a board from factory mode over USB');
  assert.equal(
    core.auditSentence(command('ENTER_BOOTLOADER')),
    'a@b restarted CRVIHAAN01 into its bootloader over USB'
  );
  assert.equal(core.auditSentence(command('NEWER_ONE')), 'a@b ran a command on CRVIHAAN01 over USB');
  assert.equal(
    core.auditSentence(command('WIFI', 'CRVIHAAN01', 'rejected', [['code', 'unexpected_field']])),
    'a@b tried to put on record a command on CRVIHAAN01 over USB'
  );
  assert.equal(core.auditSentence(command('WIFI', '', 'denied')), 'a@b tried to put on record a command run over USB');
  // Every command the API records has its own words, each with a place for the board.
  for (const name of [
    'INIT',
    'SET_ID',
    'RESET_CONFIG',
    'FACTORY_RESET',
    'WIFI',
    'WIFI_SEC',
    'CLEAR_WIFI',
    'CLOUD',
    'KEYGEN',
    'MQTT_HOST',
    'MQTT_RECONNECT',
    'BUTTON',
    'REBOOT',
    'ENTER_BOOTLOADER',
    'BT_PASSKEY',
    'BT_OFFLINE',
  ]) {
    assert.match(core.SERIAL_WORDS[name], /\{\}/, name);
  }
  const line = core.describeAudit(command('WIFI', 'CRVIHAAN01', 'ok', [['from', 'phone']]));
  assert.equal(line.byName, true);
  assert.deepEqual(
    line.facts.map((fact) => [fact.label, fact.value, fact.code]),
    [
      ['Running', '1.12.0+0', true],
      ['Command', 'WIFI', true],
      ['From', 'the phone app', false],
    ]
  );
  assert.equal(core.describeAudit(command('WIFI', '')).byName, false);
});

test("a command at the serial console is posted once, with its name, the board's ID and version, and nothing else", async () => {
  const sent = client({
    answers: [reply(201, { recorded: { command: 'WIFI', device: 'CRVIHAAN01', version: '1.12.0+0' } })],
  });
  assert.deepEqual(await sent.api.recordSerialCommand({ command: 'WIFI', device: 'CRVIHAAN01', version: '1.12.0+0' }), {
    command: 'WIFI',
    device: 'CRVIHAAN01',
    version: '1.12.0+0',
  });
  assert.equal(sent.calls[0].path, '/api/serial/commands');
  assert.equal(sent.calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(sent.calls[0].options.body), {
    command: 'WIFI',
    device: 'CRVIHAAN01',
    version: '1.12.0+0',
  });
  const bare = client({ answers: [reply(201, { recorded: { command: 'INIT', device: null, version: null } })] });
  await bare.api.recordSerialCommand({ command: 'INIT' });
  assert.deepEqual(JSON.parse(bare.calls[0].options.body), { command: 'INIT' });
  // Too many in a minute is not waited out: one try, and the refusal as the server put it.
  const limited = client({
    answers: [reply(429, { error: { code: 'rate_limited', message: 'At most 30 a minute.' } }), reply(201, {})],
  });
  const error = await failure(limited.api.recordSerialCommand({ command: 'REBOOT' }));
  assert.deepEqual(
    [error.status, error.code, limited.calls.length, limited.pauses.length],
    [429, 'rate_limited', 1, 0]
  );
  // What is not a command name, a device ID or a version is not sent at all.
  const none = client({ answers: [] });
  for (const body of [
    { command: 'WIFI|Lab|secret' },
    { command: 'WIFI', device: 'CR-01' },
    { command: 'WIFI', version: '1.12.0' },
  ]) {
    assert.equal(
      (await failure(none.api.recordSerialCommand(body))) instanceof core.ApiError,
      true,
      JSON.stringify(body)
    );
  }
  assert.equal(none.calls.length, 0);
});

test('the board log is asked for with its range, board, kinds and sources, and read line by line', async () => {
  const thing = 'cranium-0123456789abcdef';
  const { api, calls } = answering(200, {
    lines: [
      {
        thing,
        at: NOON,
        id: '42.17',
        kind: 'health',
        tag: 'WIFI',
        level: 'warn',
        text: 'connected\u0007 é',
        boot: 42,
        seq: 17,
        dropped: 3,
      },
      { thing, at: NOON, id: '42.18', kind: 'connection', tag: 'WIFI', text: 'not a kind of the log' },
      { thing, at: NOON, id: '42.19', kind: 'log', tag: 'zephyr', text: 'not a source of the log' },
      { thing: 'someone', at: NOON, id: '42.20', kind: 'log', tag: 'app', text: 'not a board' },
    ],
    cursor: 'abc_-1',
    from: NOON,
    to: NOON,
  });
  const read = await api.boardLog({
    from: NOON,
    to: NOON,
    thing,
    kinds: ['health', 'setting'],
    tags: ['WIFI', 'net'],
    cursor: 'xyz',
  });
  const asked = new URL(calls[0].path, 'https://console.example');
  assert.equal(asked.pathname, '/api/events/log');
  assert.deepEqual(Object.fromEntries(asked.searchParams), {
    from: NOON,
    to: NOON,
    thing,
    kinds: 'health,setting',
    tags: 'WIFI,net',
    cursor: 'xyz',
  });
  assert.deepEqual(read.lines, [
    {
      thing,
      at: NOON,
      id: '42.17',
      kind: 'health',
      tag: 'WIFI',
      level: 'warn',
      text: 'connected? ?',
      boot: 42,
      seq: 17,
      dropped: 3,
    },
  ]);
  assert.equal(read.cursor, 'abc_-1');
  const none = client({ answers: [] });
  for (const query of [{ kinds: ['connection'] }, { tags: ['zephyr'] }]) {
    assert.equal((await failure(none.api.boardLog({ from: NOON, to: NOON, ...query }))) instanceof core.ApiError, true);
  }
  assert.equal(none.calls.length, 0);
});

test('a passkey that was read names its board by its thing name, for the page to call it by its own', () => {
  const read = core.describeAudit({
    action: 'pairing.read',
    target: 'Cranium-1A2B',
    outcome: 'ok',
    detail: [['thing', THING]],
  });
  assert.equal(`${read.verb} ${read.label}`, 'read the Bluetooth passkey of Cranium-1A2B');
  assert.deepEqual(
    read.facts.map((fact) => [fact.key, fact.label, fact.value, fact.code]),
    [['thing', 'Board', THING, true]]
  );
});

test('the log says what was done with a token, and which token made a change', () => {
  const made = core.describeAudit({
    action: 'token.create',
    target: TOKEN_ID,
    outcome: 'ok',
    detail: [
      ['name', 'laptop'],
      ['days', '30'],
    ],
  });
  assert.deepEqual([made.icon, made.verb, made.label, made.href], ['key', 'made API token', TOKEN_ID, null]);
  assert.deepEqual(
    made.facts.map((fact) => [fact.label, fact.value]),
    [
      ['Named', 'laptop'],
      ['Valid for', '30 days'],
    ]
  );
  const ended = core.describeAudit({
    action: 'token.revoke',
    target: TOKEN_ID,
    outcome: 'ok',
    detail: [['name', 'laptop']],
  });
  assert.equal(ended.verb, 'revoked API token');
  const refused = core.describeAudit({
    action: 'token.create',
    target: '',
    outcome: 'rejected',
    detail: [['code', 'too_many_tokens']],
  });
  assert.equal(refused.verb, 'tried to make an API token');
  assert.equal(refused.facts[0].words, 'That person already had as many API tokens as one may have');

  const scripted = core.describeAudit({
    action: 'deployment.create',
    target: DEPLOYMENT,
    outcome: 'ok',
    detail: [
      ['token', TOKEN_ID],
      ['version', '1.1.0+7'],
    ],
  });
  const token = scripted.facts.find((fact) => fact.key === 'token');
  assert.deepEqual([token.label, token.value, token.code], ['With API token', TOKEN_ID, true]);
  const late = core.describeAudit({
    action: 'firmware.upload',
    target: '',
    outcome: 'denied',
    detail: [
      ['token', TOKEN_ID],
      ['tokenState', 'revoked'],
      ['code', 'invalid_token'],
    ],
  });
  assert.deepEqual(
    late.facts.map((fact) => [fact.label, fact.value]),
    [
      ['Refused with', 'invalid_token'],
      ['With API token', TOKEN_ID],
      ['The token had', 'been revoked'],
    ]
  );
});

test('a board type this console does not know, such as one on ice, shows as unknown', () => {
  assert.equal(core.boardTypeLabel('nrf7002dk'), 'nRF7002 DK');
  assert.equal(core.boardTypeLabel('nrf5340dk'), 'nrf5340dk (unknown type)');
  assert.equal(core.boardTypeLabel(null), '');
  assert.equal(core.boardTypeLabel(''), '');
  assert.equal(core.compatibilityWords({ board: 'nrf5340dk', layout: 1 }), 'For nrf5340dk (unknown type) · layout 1');
  assert.equal(core.compatibilityWords({ board: 'nrf7002dk' }), 'For nRF7002 DK · layout 1');
});
