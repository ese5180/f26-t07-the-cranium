#!/usr/bin/env node
/**
 * The pictures of the project page (site/home.html): our own console and customer site, drawn by Chrome from this
 * checkout's web bundle and fed from stand-in data, saved as the JPEGs the page shows (site/assets/home.*.jpg).
 *
 *   node cloud/web/shots/make-shots.mjs [--out <folder>] [--only <name>]...
 *   node cloud/web/shots/make-shots.mjs --standin <folder of saved API answers>   (then Prettier, as for any file)
 *
 * macOS only: Google Chrome draws the pages and sips makes the JPEGs; nothing is installed or downloaded. Nothing
 * leaves the Mac either. The pages are served on 127.0.0.1 by the web function's own handler (src/server.mjs
 * createWebHandler), the console and the customer site on a port each, and their API calls are answered here from
 * standin/console.json. Chrome resolves no other name, runs in a profile that is thrown away afterwards, and takes
 * one picture at a time. Without --out the pictures go to site/assets, mode 644.
 *
 * The data. standin/console.json is the console API's own answers of 2026-12-05, read with an API token
 * (docs/aws-iot.md, "API tokens") into a folder outside the repository, a file per answer (RAW below), and kept by
 * --standin through an allow-list of the fields the pages draw: the boards' printed names and versions, the
 * releases, deployments and updates, and what CRANIUM Mix played. Nothing else reaches the file: a person is their
 * role, each AWS thing name is a made-up one (thingOf), hashes, keys and certificate ids are made up, and positions,
 * locations, Wi-Fi details, MAC addresses, e-mail addresses, links and deployment notes are left out.
 * test/shots.test.mjs holds it to that.
 *
 * The moments. The pictures hold the console's data of the day of the final demo, 2026-12-01 (docs/final-demo.md),
 * not of now: the project ended that day and the boards are offline. All four are drawn online on their own versions,
 * though the record has them reporting at different times that day, and the page's notes say so. The update shown
 * is CRVIHAAN01's from 1.22.4 to 1.22.5 that afternoon, the deployment the console holds, at three moments of it
 * (FRAMES); the run sheet's 1.22.6 was never deployed, so it is not drawn. Every other picture is drawn just after
 * CRANIUM Mix played its set on CRDEMI0001's Raspberry Pi, the run sheet's step 3 (`scene`). The customer site is a
 * made-up account that owns those two boards (CUSTOMER), and what it shows is worked out from the console's data by
 * the customer API's own code (api/src/customer).
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = new URL('./', import.meta.url);
const STANDIN = new URL('standin/console.json', HERE);
const ASSETS = new URL('../src/site/assets/', HERE);

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HOST = '127.0.0.1';
// Each site on its own port, from the range kept for this work (8773 to 8775).
const PORTS = Object.freeze({ console: 8773, customer: 8774 });
// The names the handler is told the requests came to. Reserved: they can never exist.
const CONSOLE_HOST = 'console.shots.invalid';
const CUSTOMER_HOST = 'customer.shots.invalid';
// Where a sign-in would go, if one were asked for: nothing listens there.
const NOWHERE = `http://${HOST}:8775`;
// Penn's time, as the team saw the pages.
const TIME_ZONE = 'America/New_York';
const READY_MS = 20_000;
const SETTLE_MS = 800;
const MAX_BYTES = 240 * 1024;
const QUALITY = 80;

// --- The pictures ----------------------------------------------------------------------------------------------

/**
 * Every picture: its file, which site and route (worked out from the answers the site is fed), the moment (FRAMES),
 * dark or light, the window it is drawn in (CSS pixels, at `scale` device pixels each), the text that says the page
 * is ready, the rules added to the page for it (`style`, beside its site's SITE_STYLE), where it is scrolled to
 * (`top`: the text that starts the part shown, `offset` CSS pixels below the window's top edge; else the top of the
 * page), and its size in pixels. Each picture on paper (light) is drawn again in the dark theme, as
 * home.<name>-dark.jpg, for the page's dark theme.
 */
const DRAWN = [
  ...['downloading', 'restarting', 'confirmed'].map((frame) => ({
    name: `home.ota-${frame}.jpg`,
    site: 'console',
    route: () => `#/devices/${thingOf('CRVIHAAN01')}`,
    frame,
    theme: 'dark',
    window: { width: 1200, height: 750, scale: 1.6 },
    ready: {
      downloading: 'Downloading 1.22.5',
      restarting: 'Restarting into 1.22.5',
      confirmed: 'Last update succeeded',
    }[frame],
    size: [1920, 1200],
  })),
  {
    name: 'home.console-overview.jpg',
    site: 'console',
    route: () => '#/overview',
    frame: 'scene',
    theme: 'dark',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'CRVIHAAN01',
    size: [1600, 1000],
  },
  {
    name: 'home.firmware.jpg',
    site: 'console',
    route: () => '#/firmware',
    frame: 'scene',
    theme: 'light',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: '1.22.7',
    top: 'Versions and releases',
    offset: 8,
    size: [1600, 1000],
  },
  {
    name: 'home.deployment.jpg',
    site: 'console',
    route: () => `#/deployments/${DEMO_JOB}`,
    frame: 'downloading',
    theme: 'light',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'CRVIHAAN01',
    size: [1600, 1000],
  },
  {
    name: 'home.board.jpg',
    site: 'console',
    route: () => `#/devices/${thingOf('CRDEMI0001')}`,
    frame: 'scene',
    theme: 'light',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'Pi OS 1.11.1',
    // The board's name, its flash memory and its state, which takes the page's width as a list. Left out: the
    // column beside the state (its location, its compatibility and more), the way back, the lines under the name,
    // the page's tools and the flash card's note.
    style: `.page.is-board .ui-page-head > .back,
      .page.is-board :is(.ui-page-lede, .ui-page-meta, .ui-page-tools, .flash-note),
      .page.is-board .split > .stack { display: none; }
    .page.is-board .split { grid-template-columns: minmax(0, 1fr); }
    .page.is-board .card.device { container-type: normal; }`,
    size: [1600, 1000],
  },
  {
    name: 'home.site-devices.jpg',
    site: 'customer',
    route: () => '#/devices',
    frame: 'scene',
    theme: 'light',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'CRDEMI0001',
    size: [1600, 1000],
  },
  {
    name: 'home.site-mixes.jpg',
    site: 'customer',
    route: newestSet,
    frame: 'scene',
    theme: 'light',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'Turn It Up',
    // The set from its card's top: its shape, then every track.
    top: 'The shape of your set',
    offset: 100,
    size: [1600, 1000],
  },
  {
    name: 'home.desktop-app.jpg',
    site: 'customer',
    route: () => '#/overview',
    frame: 'scene',
    theme: 'dark',
    window: { width: 1200, height: 750, scale: 4 / 3 },
    ready: 'CRVIHAAN01',
    size: [1600, 1000],
  },
  // The customer site at a phone's width, as the phone apps show it: they host this same bundle.
  ...[
    // Scrolled, these two leave out what has gone up behind the bar at the top, which lets it show faintly. The
    // boards' card just under the bar, with the card to claim a board behind it and the page's foot left out.
    [
      'devices',
      () => '#/devices',
      'CRDEMI0001',
      {
        top: 'CRDEMI0001',
        offset: 20,
        style: '.card:has(.customer-claim-form), .cs-foot { visibility: hidden; }',
      },
    ],
    ['board', () => `#/devices/${refOf('CRVIHAAN01')}`, '1.22.5', {}],
    // The set from its card's top, every track above the bar of sections.
    [
      'mixes',
      newestSet,
      'Turn It Up',
      { top: 'The shape of your set', offset: 139, style: '.cs-head { visibility: hidden; }' },
    ],
  ].map(([page, route, ready, scroll]) => ({
    name: `home.phone-${page}.jpg`,
    site: 'customer',
    route,
    frame: 'scene',
    theme: 'dark',
    window: { width: 390, height: 844, scale: 2, phone: true },
    ready,
    ...scroll,
    size: [600, 1298],
  })),
];

export const SHOTS = Object.freeze([
  ...DRAWN,
  // In the dark theme the page's paper is dark too, and it shows these in place of the light ones: the same
  // pages, windows and moments.
  ...DRAWN.filter((shot) => shot.theme === 'light').map((shot) => ({
    ...shot,
    name: shot.name.replace(/\.jpg$/, '-dark.jpg'),
    theme: 'dark',
  })),
]);

/** The set CRANIUM Mix played, opened on its tracks: the newest session the customer's boards sent. */
function newestSet(answers) {
  const [newest] = [...answers.get('/api/c/sessions').sessions].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return `#/sessions/${newest.id}`;
}

/**
 * Rules added to every picture of a site. The customer site's sidebar is an ink panel (.on-ink), and in the dark
 * theme app.css marks the top of every ink panel with a 3px light rule: at the window's top edge, over the
 * sidebar, it reads as a stray line, so the pictures leave it out. (The rule is the site's own; the site draws it.)
 */
const SITE_STYLE = Object.freeze({ console: '', customer: '.cs-side { box-shadow: none; }' });

// --- The moment ------------------------------------------------------------------------------------------------

// The update shown: CRVIHAAN01's deployment of 1.22.5 that afternoon, from 1.22.4, as the console holds it
// (standin/console.json): the board took it up at STARTED and confirmed it at 18:21:09.135Z, 2 min 58 s later.
export const DEMO_JOB = 'cranium-1-22-5-b0-20261201T181808Z-8eee';
const FROM = '1.22.4+0';
const TO = '1.22.5+0';
const STARTED = '2026-12-01T18:18:11.019Z';
// An update ends when the board, back on AWS IoT after its restart, confirms it: the restart is put this long
// before the end, for the update shown at RESTARTED.
const RESTART_BEFORE_END_MS = 27_000;
const RESTARTED = '2026-12-01T18:20:42.135Z';

/**
 * The moments drawn: the update, as the board's page shows it, then the scene of every other picture, just after
 * CRANIUM Mix played its set. `done`: the board runs the new version.
 */
export const FRAMES = Object.freeze({
  downloading: { now: '2026-12-01T18:19:45.000Z', ota: { state: 'downloading', progress: 47 } },
  restarting: { now: '2026-12-01T18:20:48.000Z', ota: { state: 'rebooting', progress: 100 } },
  confirmed: { now: '2026-12-01T18:21:30.000Z', done: true },
  scene: { now: '2026-12-01T22:33:20.000Z', done: true },
});

// When each board last started, from its uptime in the answers it last sent; CRVIHAAN01 restarted again in the
// update shown (RESTARTED), so its start before that is its restart into 1.22.4, put as RESTARTED is.
const BOOTED = Object.freeze({
  CR0CHRIS01: '2026-12-01T21:20:19.000Z',
  CRAdam0001: '2026-12-01T18:52:40.000Z',
  CRDEMI0001: '2026-12-01T22:00:02.000Z',
  CRVIHAAN01: '2026-12-01T18:01:56.989Z',
});

// The made-up customer: the two boards of the pictures, CRANIUM Mix's and the updated one, theirs since the day before.
const CUSTOMER = Object.freeze({ boards: ['CRDEMI0001', 'CRVIHAAN01'], since: '2026-11-30T16:00:00.000Z' });

// --- Names that stand in for the real ones ---------------------------------------------------------------------

// The boards by their printed names. Each one's AWS thing name is made up (madeUpHash), in the real names' form.
export const BOARDS = Object.freeze(['CR0CHRIS01', 'CRAdam0001', 'CRDEMI0001', 'CRVIHAAN01']);
export const thingOf = (name) => {
  if (!BOARDS.includes(name)) throw new Error(`A board this script does not know: ${name}`);
  return `cranium-${madeUpHash(`thing ${name}`, 16)}`;
};
// A board's id on the customer site is its thing name without "cranium-".
const refOf = (name) => thingOf(name).slice('cranium-'.length);
// What a person is shown as: the role they had, never who they are.
const ROLE = 'Release manager';
const ACCOUNT = 'a0a0a0a0-b1b1-4c2c-8d3d-e4e4e4e4e4e4';

/**
 * A made-up digest in place of a real one: the SHA-256 of what it stands for, with any run of six digits or more
 * turned to letters, so that no stand-in looks like an account number.
 */
function madeUpHash(seed, length = 64) {
  const hex = createHash('sha256').update(`cranium shots: ${seed}`).digest('hex');
  return hex.replace(/\d{6,}/g, (run) => run.replace(/\d/g, (digit) => 'abcdef'[digit % 6])).slice(0, length);
}

// --- --standin: the saved answers, kept by an allow-list --------------------------------------------------------

/**
 * The files --standin reads, each the JSON of one GET of the console API as an API token gets it: `/devices`,
 * `/firmware`, `/deployments`, `/updates?limit=25`, `/fleet`, `/fleet/health?days=30`, `/pi-os`, and for each board
 * `/devices/<thing>` and `/devices/<thing>/plays?limit=50` (named by the board's printed name).
 */
export const RAW = Object.freeze({
  devices: 'devices.json',
  firmware: 'firmware.json',
  deployments: 'deployments.json',
  updates: 'updates.json',
  fleet: 'fleet.json',
  health: 'fleet-health.json',
  piOs: 'pi-os.json',
  device: (name) => `device-${name}.json`,
  plays: (name) => `plays-${name}.json`,
});

// How much of each list is kept: what the pages show of it, and a little more.
const KEEP = Object.freeze({ releases: 12, deployments: 25, updates: 25, executions: 12, piOs: 8, plays: 50 });

const pick = (from, fields) =>
  from === null || from === undefined ? null : Object.fromEntries(fields.map((field) => [field, from[field] ?? null]));

/** Keep what the pages draw of the saved answers in `folder`, with the stand-ins above. */
export function standinFrom(folder) {
  const read = (file) => JSON.parse(readFileSync(join(folder, file), 'utf8'));
  const devices = read(RAW.devices).devices;
  const things = new Map(devices.map((device) => [device.thing, device.name]));
  for (const name of things.values()) {
    if (!BOARDS.includes(name)) throw new Error(`A board this script does not know: ${name}`);
  }
  // A thing name, made up; anything that is not one of the four boards' is left out.
  const rename = (thing) => (things.has(thing) ? thingOf(things.get(thing)) : null);
  const person = (who) => (who ? { role: ROLE } : null);

  const board = (raw) => ({
    thing: rename(raw.thing),
    name: raw.name,
    online: raw.online,
    lastSeen: raw.lastSeen,
    beat: raw.beat ?? null,
    window: raw.window ?? null,
    silent: raw.silent ?? null,
    fw: pick(raw.fw, ['version', 'confirmed']),
    ota: pick(raw.ota, ['state', 'job', 'progress', 'last', 'error']),
    rssi: raw.rssi,
    uptime: raw.uptime,
    stuck: pick(raw.stuck, ['count', 'reason']),
    golden: pick(raw.golden, ['counter', 'state', 'version']),
    pi: raw.pi
      ? {
          ...pick(raw.pi, ['card', 'done', 'generation', 'step', 'total', 'version']),
          os: pick(raw.pi.os, ['done', 'file', 'last', 'result', 'size', 'slot', 'version']),
        }
      : null,
    diary: raw.diary
      ? {
          boots: raw.diary.boots,
          entries: (raw.diary.entries ?? []).map((entry) => pick(entry, ['cause', 'causes', 'stage', 'version'])),
        }
      : null,
    heap: pick(raw.diag?.heap, ['free', 'least', 'size']),
  });
  const update = (raw) => ({
    ...pick(raw, ['deployment', 'startedAt', 'endedAt', 'from', 'to', 'how', 'outcome', 'status']),
    thing: rename(raw.thing),
    who: person(raw.who),
  });
  // A deployment's note is the team's own working words, in no picture: it is left empty.
  const deployment = (raw) => ({
    ...pick(raw, ['id', 'version', 'status', 'createdAt', 'completedAt', 'counts']),
    note: '',
    createdBy: person(raw.createdBy),
    things: raw.things.map(rename).filter(Boolean),
  });

  const firmware = read(RAW.firmware);
  const piOs = read(RAW.piOs);
  const fleet = read(RAW.fleet);
  const health = read(RAW.health);
  const boards = {};
  for (const raw of devices) {
    const detail = read(RAW.device(raw.name));
    const plays = read(RAW.plays(raw.name));
    boards[raw.name] = {
      device: board(detail.device),
      executions: detail.executions
        .slice(0, KEEP.executions)
        .map((item) => pick(item, ['deployment', 'version', 'status', 'queuedAt', 'startedAt', 'lastUpdatedAt'])),
      olderExecutions: (detail.olderExecutions ?? 0) + Math.max(0, detail.executions.length - KEEP.executions),
      lastUpdate: detail.lastUpdate ? update(detail.lastUpdate) : null,
      memfault: detail.memfault ? pick(detail.memfault, ['firmware', 'keyStored']) : null,
      plays: (plays.plays ?? [])
        .slice(0, KEEP.plays)
        .map((play) => pick(play, ['title', 'artist', 'genre', 'bpm', 'key', 'lengthS', 'playedAt'])),
    };
  }
  return {
    boards,
    releases: firmware.releases.slice(0, KEEP.releases).map((release) => ({
      ...pick(release, [
        'version',
        'board',
        'layout',
        'filename',
        'size',
        'headerSize',
        'payloadSize',
        'loadAddress',
        'notes',
        'status',
        'uploadedAt',
      ]),
      uploadedBy: person(release.uploadedBy),
    })),
    slotSize: firmware.slotSize,
    deployments: read(RAW.deployments).deployments.slice(0, KEEP.deployments).map(deployment),
    updates: read(RAW.updates).updates.slice(0, KEEP.updates).map(update),
    piOs: {
      updates: piOs.updates.slice(0, KEEP.piOs).map((item) => ({
        ...pick(item, ['version', 'kind', 'from', 'downgrade', 'size', 'status', 'notes', 'uploadedAt']),
        uploadedBy: person(item.uploadedBy),
      })),
      deployments: piOs.deployments.slice(0, KEEP.piOs).map(deployment),
      ...pick(piOs, ['firstFirmware', 'maxUpdateSize', 'signatureKey']),
    },
    group: { name: fleet.groups[0]?.name ?? 'fleet', things: (fleet.groups[0]?.things ?? []).map(rename) },
    scoreParts: health.score.parts.map((part) => pick(part, ['id', 'label', 'meaning', 'href', 'weight'])),
    scoreHistory: health.score.history.map((day) => pick(day, ['day', 'parts', 'score'])),
  };
}

// --- The scene: the API's answers at one moment ----------------------------------------------------------------

const ms = (iso) => Date.parse(iso);
const iso = (time) => new Date(time).toISOString();
const before = (now) => (at) => typeof at === 'string' && ms(at) <= now;
const person = (who) => (who ? { email: who.role, sub: ACCOUNT } : null);

/**
 * The boards at `frame`, each on its version of the day of the demo and all drawn online (the record has them
 * reporting at different times that day; the page's notes say so), with CRVIHAAN01 where its update is.
 */
function boardsAt(data, frame) {
  const now = ms(FRAMES[frame].now);
  const done = FRAMES[frame].done === true;
  return BOARDS.map((name) => {
    const { device } = data.boards[name];
    const booted = name === 'CRVIHAAN01' && done ? ms(RESTARTED) : ms(BOOTED[name]);
    const quiet = device.beat ? 2 : 20;
    const board = {
      ...device,
      online: true,
      lastSeen: iso(now - quiet * 1000),
      silent: quiet,
      // During the update the other boards are in no picture, and some of them started only later that day.
      uptime: Math.max(0, Math.round((now - booted) / 1000)),
      position: null,
      location: null,
      bt: null,
      diag: device.heap ? { heap: device.heap } : null,
    };
    delete board.heap;
    if (name === 'CRVIHAAN01') {
      board.fw = { version: done ? TO : FROM, confirmed: true };
      const ota = FRAMES[frame].ota;
      board.ota = ota
        ? { state: ota.state, job: DEMO_JOB, progress: ota.progress, last: 'succeeded', error: '' }
        : { state: 'idle', job: null, progress: 0, last: 'succeeded', error: '' };
    }
    return board;
  });
}

/** The update's deployment while it runs, as the console showed it then, with its one execution; else null. */
function demoDeployment(data, frame) {
  const { ota } = FRAMES[frame];
  if (!ota) return null;
  const now = ms(FRAMES[frame].now);
  const held = data.deployments.find((item) => item.id === DEMO_JOB);
  const queued = data.boards.CRVIHAAN01.executions.find((item) => item.deployment === DEMO_JOB);
  const execution = {
    thing: thingOf('CRVIHAAN01'),
    status: 'IN_PROGRESS',
    phase: ota.state === 'rebooting' ? 'restarting' : 'downloading',
    progress: ota.progress,
    reason: null,
    detail: null,
    ranAtEnd: null,
    reported: FROM,
    online: true,
    queuedAt: queued.queuedAt,
    startedAt: STARTED,
    lastUpdatedAt: iso(now - 4000),
    // An update's job times out 30 minutes after the board takes it up (api/src/lib/jobs.mjs).
    secondsLeft: Math.round((ms(STARTED) + 30 * 60_000 - now) / 1000),
  };
  return {
    ...held,
    status: 'IN_PROGRESS',
    completedAt: null,
    createdBy: person(held.createdBy),
    counts: { queued: 0, inProgress: 1, succeeded: 0, failed: 0, rejected: 0, canceled: 0, timedOut: 0, removed: 0 },
    executions: [execution],
  };
}

/** Everything the console's pages ask for at `frame`, by request path. */
export function consoleAnswers(data, frame) {
  const now = ms(FRAMES[frame].now);
  const past = before(now);
  const devices = boardsAt(data, frame);
  const demo = demoDeployment(data, frame);
  // The update's deployment in its place while it runs; every deployment and update as it stood at `now`.
  const deployments = [
    ...(demo ? [demo] : []),
    ...data.deployments
      .filter((item) => past(item.createdAt) && item.id !== demo?.id)
      .map((item) => ({ ...item, createdBy: person(item.createdBy) })),
  ];
  const ended = data.updates.filter((item) => past(item.endedAt));
  const updates = ended.map((item) => ({
    ...item,
    id: `deployment:${item.thing}:${item.deployment}`,
    who: person(item.who),
  }));
  const releases = data.releases
    .filter((release) => past(release.uploadedAt))
    .map((release) => ({
      ...release,
      sha256: madeUpHash(`sha256 ${release.version}`),
      imageHash: madeUpHash(`image ${release.version}`),
      keyHash: madeUpHash('signing key'),
      revoked: null,
      uploadedBy: person(release.uploadedBy),
    }));
  const counted = new Map();
  for (const { fw } of devices) counted.set(fw.version, (counted.get(fw.version) ?? 0) + 1);
  const newest = releases[0]?.version ?? null;
  const online = devices.filter((device) => device.online).length;
  const strong = devices.filter((device) => device.rssi >= -75).length;
  // As the API counts them (api/src/lib/fleet-score.mjs): firmware updates that ended, kept or not, this week.
  const recent = updates.filter(
    (item) =>
      item.deployment.startsWith('cranium-') &&
      ['SUCCEEDED', 'FAILED'].includes(item.status) &&
      ms(item.endedAt) >= now - 7 * 86_400_000
  );
  const kept = recent.filter((item) => item.status === 'SUCCEEDED').length;
  const values = {
    online: online / BOARDS.length,
    crashFree: 1,
    updates: kept / Math.max(1, recent.length),
    signal: strong / online,
  };
  const counts = {
    online: [online, BOARDS.length],
    crashFree: [BOARDS.length, BOARDS.length],
    updates: [kept, recent.length],
    signal: [strong, online],
  };
  const parts = data.scoreParts.map((part) => ({
    ...part,
    value: values[part.id],
    counted: counts[part.id][0],
    of: counts[part.id][1],
  }));
  const score = Math.round(
    (100 * parts.reduce((sum, part) => sum + part.weight * part.value, 0)) /
      parts.reduce((sum, part) => sum + part.weight, 0)
  );
  const today = FRAMES[frame].now.slice(0, 10);
  // That day's point is the score of the boards as drawn, all online, in place of the one the console recorded.
  const history = [...data.scoreHistory.filter((day) => day.day < today), { day: today, parts: values, score }];
  const weekAgo = history.find((day) => day.day === iso(now - 7 * 86_400_000).slice(0, 10));
  const types = [
    {
      type: 'nrf7002dk',
      label: 'nRF7002 DK',
      boards: BOARDS.length,
      newest,
      onNewest: counted.get(newest) ?? 0,
      share: Math.round(((counted.get(newest) ?? 0) / BOARDS.length) * 100) / 100,
      unknown: 0,
      versions: [...counted].map(([version, count]) => ({ version, count, newest: version === newest })),
    },
  ];
  const fleetBoards = devices.map((device) => ({
    thing: device.thing,
    name: device.name,
    online: device.online,
    lastSeen: device.lastSeen,
    seen: null,
    type: 'nrf7002dk',
    typeFrom: 'board',
    version: device.fw.version,
    versionFrom: 'board',
    layout: 1,
    layoutFrom: 'board',
    groups: data.group.things.includes(device.thing) ? ['grp-d0d0'] : [],
  }));
  const answers = new Map([
    [
      '/api/me',
      {
        email: ROLE,
        sub: ACCOUNT,
        groups: ['release-managers'],
        canWrite: true,
        expiresAt: Math.floor(now / 1000) + 3600,
        console: { version: '2.31.31', commit: null },
      },
    ],
    ['/api/devices', { devices, generatedAt: iso(now) }],
    [
      '/api/firmware',
      {
        releases,
        signingKey: { fingerprint: madeUpHash('signing key') },
        slotSize: data.slotSize,
        goldenKey: { present: true },
      },
    ],
    ['/api/deployments', { deployments: deployments.map(({ executions, ...summary }) => summary) }],
    ['/api/updates', { updates, cursor: null, generatedAt: iso(now) }],
    [
      '/api/fleet',
      {
        boards: fleetBoards,
        groups: [
          {
            id: 'grp-d0d0',
            name: data.group.name,
            things: data.group.things,
            createdAt: '2026-11-28T15:00:00.000Z',
            createdBy: person({ role: ROLE }),
            updatedAt: '2026-11-28T15:00:00.000Z',
            updatedBy: person({ role: ROLE }),
            gone: 0,
            window: null,
          },
        ],
        types: [
          {
            type: 'nrf7002dk',
            label: 'nRF7002 DK',
            boards: BOARDS.length,
            newest,
            previous: releases[1]?.version ?? null,
          },
        ],
        generatedAt: iso(now),
      },
    ],
    [
      '/api/fleet/health',
      {
        score: {
          value: score,
          change: weekAgo ? score - weekAgo.score : 0,
          days: 7,
          parts,
          history,
          historyDays: 30,
          memfault: { state: 'ok', message: '' },
        },
        attention: [],
        types,
        updates: { days: 7, succeeded: kept, failed: 0, rolledBack: 0 },
        generatedAt: iso(now),
      },
    ],
    [
      '/api/pi-os',
      {
        updates: data.piOs.updates
          .filter((item) => past(item.uploadedAt))
          .map((item) => ({ ...item, sha256: madeUpHash(`pi ${item.version}`), uploadedBy: person(item.uploadedBy) })),
        deployments: data.piOs.deployments
          .filter((item) => past(item.createdAt))
          .map((item) => ({ ...item, createdBy: person(item.createdBy) })),
        firstFirmware: data.piOs.firstFirmware,
        maxUpdateSize: data.piOs.maxUpdateSize,
        signatureKey: data.piOs.signatureKey,
      },
    ],
    ['/api/pi-images', { images: [], deployments: [], firstFirmware: '1.20.0', maxPackageSize: 5 * 1024 ** 3 }],
    ['/api/audit', { entries: [], next: null }],
  ]);
  for (const [index, name] of BOARDS.entries()) {
    const own = data.boards[name];
    const thing = thingOf(name);
    const executions = [
      ...(demo && name === 'CRVIHAAN01'
        ? [
            {
              deployment: DEMO_JOB,
              version: TO,
              status: demo.executions[0].status,
              queuedAt: demo.executions[0].queuedAt,
              startedAt: STARTED,
              lastUpdatedAt: demo.executions[0].lastUpdatedAt,
            },
          ]
        : []),
      ...own.executions.filter((item) => past(item.queuedAt) && !(demo && item.deployment === DEMO_JOB)),
    ];
    // CRVIHAAN01's last update is the one before the update shown, until that one ends.
    const last =
      name === 'CRVIHAAN01'
        ? (ended.find((item) => item.thing === thing && item.deployment.startsWith('cranium-')) ?? null)
        : own.lastUpdate;
    answers.set(`/api/devices/${thing}`, {
      device: devices[index],
      certificates: [madeUpHash(`certificate ${name}`, 16)],
      executions,
      olderExecutions: own.olderExecutions,
      lastUpdate: last ? { ...last, id: `deployment:${thing}:${last.deployment}`, who: person(last.who) } : null,
      memfault: own.memfault,
    });
    answers.set(`/api/devices/${thing}/plays`, {
      thing,
      plays: playsAt(own.plays, now),
      more: false,
      generatedAt: iso(now),
    });
    // Two cards far down a board's page, in no picture: they are answered, with nothing in them.
    answers.set(`/api/devices/${thing}/timeline`, {
      thing,
      current: devices[index].fw.version,
      countedFrom: CUSTOMER.since,
      versions: [],
      cursor: null,
      generatedAt: iso(now),
    });
    answers.set(`/api/devices/${thing}/memfault`, {
      thing,
      known: false,
      memfault: { state: 'ok', message: '' },
      device: null,
      issues: [],
      events: [],
      reboots: [],
      traces: [],
      problems: [],
      metrics: { keys: [], series: {}, unnamed: 0 },
      hours: 24,
      from: iso(now - 86_400_000),
      to: iso(now),
      generatedAt: iso(now),
    });
  }
  for (const item of deployments) {
    answers.set(`/api/deployments/${item.id}`, { deployment: item.executions ? item : { ...item, executions: [] } });
  }
  return answers;
}

/** A board's plays before `now`, newest first, as GET /api/devices/{thing}/plays says them. */
function playsAt(plays, now) {
  const past = plays.filter((play) => ms(play.playedAt) <= now).sort((a, b) => (a.playedAt < b.playedAt ? 1 : -1));
  return past.map((play, index) => {
    const startMs = ms(play.playedAt);
    const next = index === 0 ? null : past[index - 1];
    const playing = next === null && play.lengthS !== null && now < startMs + play.lengthS * 1000;
    const playedS = next
      ? Math.min(Math.round((ms(next.playedAt) - startMs) / 1000), play.lengthS ?? 3600)
      : playing
        ? null
        : play.lengthS;
    return { ...play, playedS, playing };
  });
}

/** Everything the customer site asks for at `frame`, by request path, by the customer API's own code. */
export async function customerAnswers(data, frame) {
  const { boardStatus, customerBoard } = await import('../../api/src/customer/boards.mjs');
  const { boardHealth } = await import('../../api/src/customer/health.mjs');
  const { boardSessions } = await import('../../api/src/customer/sessions.mjs');
  const staff = consoleAnswers(data, frame);
  const now = ms(FRAMES[frame].now);
  const owned = CUSTOMER.boards.map((name) => ({ name, thing: thingOf(name), ref: refOf(name) }));
  const updates = staff.get('/api/updates').updates;
  const events = (name) => {
    const thing = thingOf(name);
    // Each firmware update the board took: it downloads, restarts into the new version, is back on AWS IoT and
    // confirms it (RESTART_BEFORE_END_MS). A Pi OS update restarts the Pi, not the board.
    const list = updates
      .filter(
        (item) =>
          item.thing === thing &&
          item.deployment.startsWith('cranium-') &&
          item.status === 'SUCCEEDED' &&
          ms(item.endedAt) >= ms(CUSTOMER.since)
      )
      .flatMap((item) => {
        const restarted = ms(item.endedAt) - RESTART_BEFORE_END_MS;
        return [
          { at: item.startedAt, kind: 'update', what: 'step', state: 'downloading', version: item.to },
          { at: iso(restarted), kind: 'restart', what: 'restarted' },
          { at: iso(restarted + 9000), kind: 'connection', what: 'connected' },
          { at: item.endedAt, kind: 'firmware', what: 'changed', from: item.from, version: item.to, confirmed: true },
          { at: item.endedAt, kind: 'update', what: 'result', result: 'succeeded', version: item.to },
        ];
      });
    // Its last start, unless that was one of those restarts.
    const booted = ms(BOOTED[name]);
    if (!list.some((event) => event.kind === 'restart' && Math.abs(ms(event.at) - booted) < 60_000)) {
      list.push({ at: iso(booted + 6000), kind: 'connection', what: 'connected' });
    }
    return list.filter((event) => ms(event.at) <= now).sort((a, b) => (a.at < b.at ? 1 : -1));
  };
  const boards = owned.map(({ name, thing, ref }) => {
    const device = staff.get(`/api/devices/${thing}`).device;
    const health = boardHealth({
      status: boardStatus(device),
      lastSeen: device.lastSeen,
      events: events(name),
      nowMs: now,
    });
    return customerBoard(device, { ref, label: null, customerLabel: null, assignedAt: CUSTOMER.since }, health);
  });
  const items = (name) =>
    data.boards[name].plays
      .filter((play) => ms(play.playedAt) <= now)
      .map((play) => ({
        sk: `P#${play.playedAt}`,
        playedAt: play.playedAt,
        title: play.title,
        artist: play.artist,
        genre: play.genre ?? '',
        key: play.key ?? '',
        ...(Number.isFinite(play.bpm) ? { bpm10: Math.round(play.bpm * 10) } : {}),
        ...(Number.isInteger(play.lengthS) ? { lengthS: play.lengthS } : {}),
      }));
  const playingNow = (name) => {
    const playing = playsAt(data.boards[name].plays, now).find((play) => play.playing);
    return playing
      ? [
          {
            sk: 'NOW',
            playing: true,
            title: playing.title,
            artist: playing.artist,
            playedAt: playing.playedAt,
            at: now - 5000,
            durationS: playing.lengthS,
          },
        ]
      : [];
  };
  const byThing = new Map(owned.map((board) => [board.thing, board.name]));
  const aws = {
    async queryEvents({ thing, low }) {
      const name = byThing.get(thing.replace(/^SES#/, ''));
      if (low === 'P#') return items(name);
      if (low === 'NOW') return playingNow(name);
      return [];
    },
  };
  const sessions = await boardSessions({
    aws,
    boards: owned.map(({ thing, ref }) => ({ thing, ref, assignedAt: CUSTOMER.since })),
    nowMs: now,
  });
  const activity = owned
    .flatMap(({ name, ref }) => events(name).map((event) => ({ ...event, board: ref })))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  const answers = new Map([
    ['/api/c/me', { email: '', name: 'Customer', boards: boards.length }],
    ['/api/c/boards', { boards }],
    ['/api/c/activity', { activity }],
    ['/api/c/sessions', sessions],
    ['/api/c/preferences', { notifications: { offline: true, updated: true, unexpectedRestart: true }, emails: 'off' }],
  ]);
  for (const [index, { ref }] of owned.entries()) {
    answers.set(`/api/c/boards/${ref}`, {
      board: boards[index],
      activity: activity.filter((event) => event.board === ref),
    });
  }
  return answers;
}

// --- Serving the pages -----------------------------------------------------------------------------------------

/** The web function's event for a request, as API Gateway makes one (payload format 2.0), for the parts it reads. */
function gatewayEvent(request, host) {
  const [path, query = ''] = request.url.split('?');
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: query,
    headers: request.headers,
    requestContext: { domainName: host, http: { method: request.method, path, protocol: 'HTTP/1.1', sourceIp: HOST } },
    isBase64Encoded: false,
  };
}

/**
 * Serve both sites until stop(): their pages and files from the web function, their API calls from `answers`,
 * which the caller points at the frame being drawn. What nobody answers is a 404, and is said once in `missed`.
 */
async function serve(state) {
  const { createWebHandler } = await import('../src/server.mjs');
  const common = {
    clientId: 'shots',
    loginOrigin: NOWHERE,
    idpOrigin: NOWHERE,
    scope: 'openid cranium/console',
    userPoolId: 'us-east-1_Shots',
    log: () => {},
  };
  const web = {
    console: createWebHandler({ ...common, redirectUri: `http://${HOST}:${PORTS.console}/` }),
    customer: createWebHandler({
      ...common,
      redirectUri: `http://${HOST}:${PORTS.customer}/`,
      customer: { hosts: [CUSTOMER_HOST], userPoolId: 'us-east-1_ShotsCustomers', clientId: 'shotscustomers' },
    }),
  };
  const servers = [];
  for (const site of ['console', 'customer']) {
    const server = createServer(async (request, response) => {
      // The pages set their clock by the server's (core.js clock.observe): every answer is dated at the frame.
      response.sendDate = false;
      response.setHeader('date', new Date(state.clock.now + (Date.now() - state.clock.from)).toUTCString());
      try {
        const [path, query = ''] = request.url.split('?');
        if (path.startsWith('/api/')) {
          const answers = state.answers[site];
          const body = answers.get(`${path}?${query}`) ?? answers.get(path);
          if (body === undefined) state.missed.add(path);
          const text = JSON.stringify(body ?? { error: { code: 'not_found', message: 'Not in the stand-in data.' } });
          response.writeHead(body === undefined ? 404 : 200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          response.end(text);
          return;
        }
        if (/^\/assets\/[0-9a-f]{12}\/versions\.json$/.test(path)) {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify(VERSIONS));
          return;
        }
        const result = await web[site](gatewayEvent(request, site === 'console' ? CONSOLE_HOST : CUSTOMER_HOST));
        const body = Buffer.from(String(result.body ?? ''), result.isBase64Encoded ? 'base64' : 'utf8');
        response.writeHead(result.statusCode, { ...result.headers, 'content-length': body.length });
        response.end(body);
      } catch (error) {
        response.writeHead(500);
        response.end(String(error));
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: HOST, port: PORTS[site], exclusive: true }, resolve);
    });
    servers.push(server);
  }
  return async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

// The console's own version as the demo had it (docs/final-demo.md), for the footer.
const VERSIONS = Object.freeze({
  console: { version: '2.31.31', commit: null, tree: 'clean', builtAt: '2026-12-01T16:00:00.000Z' },
  changelogs: { console: [], firmware: [], ios: [], android: [] },
});

// --- Chrome ----------------------------------------------------------------------------------------------------

/** Start Chrome, headless, in a profile of its own, resolving no name but this Mac's; and talk to it. */
async function launch() {
  const profile = mkdtempSync(join(tmpdir(), 'cranium-shots-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--mute-audio',
      '--no-pings',
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${HOST}`,
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const address = await new Promise((resolve, reject) => {
    let said = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start')), READY_MS);
    chrome.stderr.on('data', (chunk) => {
      said += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(said);
      if (found) {
        clearTimeout(timer);
        resolve(found[1]);
      }
    });
    chrome.once('exit', () => reject(new Error('Chrome stopped as it started')));
  });
  const browser = await devtools(address);
  return {
    browser,
    async close() {
      browser.close();
      const gone = new Promise((resolve) => (chrome.exitCode === null ? chrome.once('exit', resolve) : resolve()));
      chrome.kill();
      await gone;
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

/**
 * The DevTools protocol over a WebSocket: send(method, params, session) and its answer, and the errors each tab's
 * page reported (errors.get(session)), to say why a page never got ready.
 */
function devtools(address) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address);
    const waiting = new Map();
    const errors = new Map();
    let next = 0;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const said =
        message.method === 'Runtime.exceptionThrown'
          ? message.params.exceptionDetails.exception?.description
          : message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error'
            ? message.params.args.map((arg) => arg.value ?? arg.description).join(' ')
            : null;
      if (said && message.sessionId) errors.set(message.sessionId, [...(errors.get(message.sessionId) ?? []), said]);
      const pending = waiting.get(message.id);
      if (!pending) return;
      waiting.delete(message.id);
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      else pending.resolve(message.result);
    });
    socket.addEventListener('error', () => reject(new Error('Could not talk to Chrome')));
    socket.addEventListener('open', () =>
      resolve({
        send(method, params = {}, sessionId = undefined) {
          next += 1;
          const id = next;
          socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          return new Promise((done, fail) => waiting.set(id, { resolve: done, reject: fail, method }));
        },
        errors,
        close: () => socket.close(),
      })
    );
  });
}

/**
 * What runs in the page before its own scripts: the clock at the frame's moment, and a made-up session in this
 * tab's storage, which only this script's server takes. The page's own policy does not apply to it.
 */
function beforePage(site, frame) {
  const now = ms(FRAMES[frame].now);
  const key = site === 'console' ? 'cranium.session' : 'customer:cranium.session';
  const session = JSON.stringify({ accessToken: 'shots', expiresAt: Math.floor(now / 1000) + 3600 });
  return `(() => {
  const Real = Date;
  const start = Real.now();
  const shifted = () => ${now} + (Real.now() - start);
  function Shifted(...args) {
    if (!new.target) return new Real(shifted()).toString();
    return Reflect.construct(Real, args.length === 0 ? [shifted()] : args, new.target);
  }
  Shifted.prototype = Real.prototype;
  Object.setPrototypeOf(Shifted, Real);
  Shifted.now = shifted;
  globalThis.Date = Shifted;
  try { sessionStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(session)}); } catch {}
})();`;
}

const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));

/**
 * Draw one picture: a new tab at the shot's window size, theme and moment, its site fed `answers`; a PNG once its
 * text is there.
 */
async function capture(browser, shot, answers) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => browser.send(method, params, sessionId);
  try {
    const { width, height, scale, phone = false } = shot.window;
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: phone });
    await page('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: shot.theme },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ],
    });
    await page('Emulation.setTimezoneOverride', { timezoneId: TIME_ZONE });
    await page('Emulation.setLocaleOverride', { locale: 'en-US' });
    await page('Page.addScriptToEvaluateOnNewDocument', { source: beforePage(shot.site, shot.frame) });
    await page('Page.navigate', { url: `http://${HOST}:${PORTS[shot.site]}/${shot.route(answers)}` });
    const ready = `document.readyState === 'complete' && document.body.innerText.includes(${JSON.stringify(shot.ready)})`;
    const until = Date.now() + READY_MS;
    for (;;) {
      const { result } = await page('Runtime.evaluate', { expression: ready, returnByValue: true });
      if (result.value === true) break;
      if (Date.now() > until) {
        const { result: text } = await page('Runtime.evaluate', {
          expression: 'location.href + " " + document.body.innerText.slice(0, 400)',
          returnByValue: true,
        });
        const errors = (browser.errors.get(sessionId) ?? []).join('; ');
        throw new Error(`${shot.name}: the page never showed "${shot.ready}", only: ${text.value}; errors: ${errors}`);
      }
      await sleep(150);
    }
    const style = [SITE_STYLE[shot.site], shot.style].filter(Boolean).join('\n');
    if (style) {
      // In a sheet of its own beside the page's, made by script (CSSOM), which the page's policy allows.
      const { exceptionDetails } = await page('Runtime.evaluate', {
        expression: `(() => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(${JSON.stringify(style)});
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        })()`,
      });
      if (exceptionDetails) throw new Error(`${shot.name}: its style was not taken: ${exceptionDetails.text}`);
    }
    if (shot.top) {
      // The element with the text `top`, scrolled to `offset` px below the window's top edge, in whichever box
      // scrolls it.
      const { result } = await page('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const wanted = ${JSON.stringify(shot.top)};
          // The first element that holds the text itself, not only inside one of its children.
          const holds = (element) => element.textContent.includes(wanted);
          const found = [...document.body.querySelectorAll('*')].find(
            (element) => holds(element) && ![...element.children].some(holds)
          );
          if (!found) return false;
          found.scrollIntoView({ block: 'start' });
          let box = found.parentElement;
          while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) {
            box = box.parentElement;
          }
          (box ?? document.scrollingElement).scrollTop -= ${shot.offset ?? 24};
          return true;
        })()`,
      });
      if (result.value !== true) throw new Error(`${shot.name}: nothing on the page says "${shot.top}"`);
    }
    await sleep(SETTLE_MS);
    const { data } = await page('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  } finally {
    await browser.send('Target.closeTarget', { targetId });
  }
}

/** The PNG as the JPEG the page takes: its size in pixels, quality 80 or less to stay under MAX_BYTES, mode 644. */
function encode(png, shot, folder, scratch) {
  const source = join(scratch, shot.name.replace(/\.jpg$/, '.png'));
  const target = join(folder, shot.name);
  writeFileSync(source, png);
  const [width, height] = shot.size;
  for (let quality = QUALITY; ; quality -= 4) {
    const made = spawnSync(
      'sips',
      [
        '-z',
        String(height),
        String(width),
        '-s',
        'format',
        'jpeg',
        '-s',
        'formatOptions',
        String(quality),
        source,
        '--out',
        target,
      ],
      { encoding: 'utf8' }
    );
    if (made.status !== 0) throw new Error(`sips failed for ${shot.name}: ${made.stderr}`);
    if (statSync(target).size <= MAX_BYTES || quality <= 60) break;
  }
  chmodSync(target, 0o644);
  const said = spawnSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', target], { encoding: 'utf8' }).stdout;
  const shown = [/pixelWidth: (\d+)/.exec(said)?.[1], /pixelHeight: (\d+)/.exec(said)?.[1]].map(Number);
  if (shown[0] !== width || shown[1] !== height) throw new Error(`${shot.name} came out ${shown.join('x')}`);
  return { name: shot.name, bytes: statSync(target).size, size: shown.join('x') };
}

// --- Main ------------------------------------------------------------------------------------------------------

function options(argv) {
  const given = { out: fileURLToPath(ASSETS), only: [], standin: null };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index + 1];
    if (argv[index] === '--out' && value) given.out = value;
    else if (argv[index] === '--only' && value) given.only.push(value);
    else if (argv[index] === '--standin' && value) given.standin = value;
    else throw new Error(`Usage: make-shots.mjs [--out <folder>] [--only <name>]... | --standin <folder>`);
    index += 1;
  }
  return given;
}

async function main() {
  const given = options(process.argv.slice(2));
  if (given.standin) {
    writeFileSync(STANDIN, `${JSON.stringify(standinFrom(given.standin), null, 2)}\n`);
    console.log(`Wrote ${fileURLToPath(STANDIN)}`);
    return;
  }
  const unknown = given.only.filter((name) => !SHOTS.some((shot) => shot.name === name));
  if (unknown.length > 0) throw new Error(`No such picture: ${unknown.join(', ')}`);
  const shots = given.only.length === 0 ? SHOTS : SHOTS.filter((shot) => given.only.includes(shot.name));
  for (const made of await makeShots(shots, given.out)) console.log(`${made.name}  ${made.size}  ${made.bytes} bytes`);
}

/** Draw `shots` into `out`, one at a time; what each came out as. */
export async function makeShots(shots, out) {
  if (!existsSync(out)) throw new Error(`No folder ${out}`);
  const data = JSON.parse(readFileSync(STANDIN, 'utf8'));
  const state = {
    answers: { console: new Map(), customer: new Map() },
    clock: { now: Date.now(), from: Date.now() },
    missed: new Set(),
  };
  const scratch = mkdtempSync(join(tmpdir(), 'cranium-shots-png-'));
  const stop = await serve(state);
  let chrome = null;
  try {
    chrome = await launch();
    const made = [];
    for (const shot of shots) {
      state.answers.console = consoleAnswers(data, shot.frame);
      state.answers.customer = await customerAnswers(data, shot.frame);
      state.clock = { now: ms(FRAMES[shot.frame].now), from: Date.now() };
      made.push(encode(await capture(chrome.browser, shot, state.answers[shot.site]), shot, out, scratch));
    }
    return made;
  } finally {
    if (state.missed.size > 0) console.log(`Not in the stand-in data: ${[...state.missed].sort().join(', ')}`);
    try {
      await chrome?.close();
    } finally {
      await stop();
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
