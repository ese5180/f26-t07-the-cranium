/**
 * The Simulate page (simulate.js): its session against a stand-in engine that speaks the board simulator's
 * JSON lines (firmware/tests/host/sim/board_sim.c), what the page draws and what its controls send, and
 * that it never calls the API. Then, where board-sim.js is built, the real WebAssembly through the same
 * session: an update from 1.19.3+0 to 1.20.0+0, on the firmware's own code.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { BOARD_SIM_FILE, SIMULATE } from './page.mjs';

const sim = await import(SIMULATE);

/** A stand-in for board-sim.js: a small model of the protocol, and every command it was sent. */
function fakeEngine({ failStart = false } = {}) {
  const sent = [];
  const board = { powered: false, running: false, leds: [false, false, false, false], version: null };
  const releases = [];
  const jobs = [];
  let t = 0;
  const line = (value) => JSON.stringify(value);
  const reply = (re, fields = {}) => line({ re, ok: true, ...fields });
  return {
    sent,
    start() {
      if (failStart) throw new Error('no WebAssembly here');
      return line({ ev: 'ready', t, protocol: 1 });
    },
    command(text) {
      const command = JSON.parse(text);
      sent.push(command);
      const out = [];
      switch (command.cmd) {
        case 'power_on':
          Object.assign(board, { powered: true, running: true, version: '1.19.3+0' });
          board.leds[0] = true;
          out.push(line({ ev: 'boot', t, version: '1.19.3+0', reason: 'power on' }));
          out.push(line({ ev: 'serial', t, text: '[app] Cranium firmware 1.19.3+0' }));
          out.push(line({ ev: 'led', t, n: 1, on: true }));
          out.push(reply('power_on'));
          break;
        case 'run':
          t += command.ms ?? command.seconds * 1000;
          board.leds[1] = true;
          out.push(line({ ev: 'led', t, n: 2, on: true }));
          out.push(line({ ev: 'log', t, module: 'ota', level: 'inf', text: 'Image verified' }));
          out.push(reply('run'));
          break;
        case 'console':
          out.push(line({ ev: 'serial', t, text: `OK ${command.line}` }));
          out.push(reply('console'));
          break;
        case 'state':
          out.push(
            reply('state', {
              board: { ...board, leds: [...board.leds], network: { in_range: true, wifi: true, cloud: true } },
            })
          );
          break;
        case 'cloud':
          if (command.op === 'jobs') out.push(reply('cloud', { jobs }));
          else if (command.op === 'releases') out.push(reply('cloud', { releases }));
          else if (command.op === 'shadow')
            out.push(reply('cloud', { shadow: { reported: { firmware: board.version } } }));
          else if (command.op === 'release') {
            if (releases.some((r) => r.version === command.version)) {
              out.push(line({ re: 'cloud', ok: false, error: { class: 'cloud', message: 'release exists' } }));
            } else {
              releases.push({
                version: command.version,
                board: command.board,
                layout: command.layout,
                size: command.size ?? 215040,
                revoked: false,
              });
              out.push(reply('cloud', { version: command.version }));
            }
          } else if (command.op === 'revoke') {
            for (const r of releases) if (r.version === command.version) r.revoked = true;
            out.push(reply('cloud', { cancelled: [] }));
          } else if (command.op === 'deploy') {
            jobs.push({ id: `cranium-${command.version}`, status: 'QUEUED', details: {} });
            out.push(line({ ev: 'cloud', t, what: 'job_update', job: jobs.at(-1).id, accepted: true }));
            out.push(reply('cloud', { job: jobs.at(-1).id }));
          } else out.push(reply('cloud'));
          break;
        case 'button':
          out.push(
            command.n > 4
              ? line({ re: 'button', ok: false, error: { class: 'argument', message: 'n' } })
              : reply('button')
          );
          break;
        default:
          out.push(reply(command.cmd));
      }
      return out.join('\n') + '\n';
    },
  };
}

/** A clock of the test's own, for the pump. */
function fakeTimers() {
  const timers = { next: 1, ticks: new Map() };
  timers.setInterval = (fn) => {
    const id = timers.next++;
    timers.ticks.set(id, fn);
    return id;
  };
  timers.clearInterval = (id) => timers.ticks.delete(id);
  timers.fire = (times = 1) => {
    for (let i = 0; i < times; i += 1) for (const fn of [...timers.ticks.values()]) fn();
  };
  return timers;
}

async function started(options = {}) {
  const engine = fakeEngine(options);
  const timers = fakeTimers();
  let changes = 0;
  const session = sim.createSimSession({ loadEngine: async () => engine, onChange: () => (changes += 1), timers });
  await session.start();
  return { engine, session, timers, changes: () => changes };
}

const commands = (engine, name) => engine.sent.filter((c) => c.cmd === name);

/** The nodes of a view that match. */
function find(node, match, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) find(item, match, out);
  } else if (node && typeof node === 'object') {
    if (match(node)) out.push(node);
    find(node.children ?? [], match, out);
  }
  return out;
}
const words = (node) =>
  find(node, (n) => n.tag === null)
    .map((n) => n.text)
    .join(' ');
const withClass = (node, name) =>
  find(node, (n) =>
    String(n.props?.class ?? '')
      .split(' ')
      .includes(name)
  );
const buttonNamed = (node, label) => find(node, (n) => n.tag === 'button' && words(n).trim() === label)[0];

test('the lines: one JSON object each, anything else left out', () => {
  assert.deepEqual(sim.parseLines('{"ev":"ready"}\nnot json\n\n[1]\n{"re":"x","ok":true}\n'), [
    { ev: 'ready' },
    [1],
    { re: 'x', ok: true },
  ]);
  assert.equal(sim.logLine({ level: 'inf', module: 'ota', text: 'Image verified' }), '<inf> ota: Image verified');
});

test('starting: the engine loads, LEDs are watched, the board is switched on and read', async () => {
  const { engine, session } = await started();
  assert.equal(session.phase, 'ready');
  assert.deepEqual(
    engine.sent.slice(0, 3).map((c) => c.cmd),
    ['watch', 'power_on', 'state']
  );
  assert.equal(engine.sent[0].leds, true);
  assert.equal(session.board.version, '1.19.3+0');
  assert.equal(session.leds[0], true);
  assert.ok(session.transcript.some((l) => l.kind === 'boot' && l.text.includes('Booting 1.19.3+0')));
  assert.ok(session.transcript.some((l) => l.text === '[app] Cranium firmware 1.19.3+0'));
});

test('an engine that cannot start leaves the page with the reason', async () => {
  const { session } = await started({ failStart: true });
  assert.equal(session.phase, 'failed');
  assert.match(session.problem, /could not start: no WebAssembly here/);
  const page = sim.simulateView({ state: {} }, session);
  assert.match(words(page), /could not start/);
});

test("off the console's /simulate (admin mode on the customer site) it says where the simulator runs", async () => {
  globalThis.location = { pathname: '/admin' };
  try {
    const { session } = await started({ failStart: true });
    assert.equal(session.phase, 'failed');
    assert.match(session.problem, /runs on the console’s own address, under Developer, Simulate/);
  } finally {
    delete globalThis.location;
  }
});

test('a button is down as long as it is held: press, then release, each once', async () => {
  const { engine, session } = await started();
  session.press(2);
  session.press(2);
  assert.equal(session.held[1], true);
  session.release(2);
  session.release(2);
  assert.deepEqual(
    commands(engine, 'button').map((c) => [c.n, c.action]),
    [
      [2, 'press'],
      [2, 'release'],
    ]
  );
});

test('the serial console: one line at a time, with what the board answers', async () => {
  const { engine, session } = await started();
  session.type('STATUS');
  assert.equal(session.type('WIFI|a\nREBOOT'), null);
  assert.equal(session.type(''), null);
  assert.deepEqual(
    commands(engine, 'console').map((c) => c.line),
    ['STATUS']
  );
  const texts = session.transcript.map((l) => l.text);
  assert.ok(texts.includes('> STATUS'));
  assert.ok(texts.includes('OK STATUS'));
});

test('running: each pump moves the simulated time on by its share, faster at a higher speed', async () => {
  const { engine, session, timers } = await started();
  session.play();
  timers.fire(2);
  session.setSpeed(60);
  session.setSpeed(7);
  timers.fire(3);
  assert.equal(session.speed, 60);
  assert.deepEqual(
    commands(engine, 'run').map((c) => c.ms),
    [100, 100, 6000, 6000, 6000]
  );
  // Every fifth pump reads the board again.
  assert.equal(commands(engine, 'state').length, 2);
  assert.ok(session.transcript.some((l) => l.text === '<inf> ota: Image verified'));
  session.pause();
  timers.fire(3);
  assert.equal(commands(engine, 'run').length, 5);
  assert.equal(session.running, false);
});

test("the console's releases go into the simulated cloud, read only: nothing reaches the API", async () => {
  const { engine, session } = await started();
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    fetched.push(args);
    throw new Error('the Simulate page must not call the API');
  };
  try {
    const added = session.importReleases([
      { version: '1.20.0+0', size: 300000, board: 'nrf7002dk', layout: 1, status: 'active' },
      { version: '1.19.9+0', size: 290000, status: 'revoked' },
      { version: '1.20.0+0', size: 300000 },
      { version: null },
    ]);
    assert.equal(added, 2);
    assert.equal(session.importReleases([{ version: '1.20.0+0', size: 300000 }]), 0);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetched.length, 0);
  const asked = engine.sent.filter((c) => c.cmd === 'cloud' && ['release', 'revoke'].includes(c.op));
  assert.deepEqual(
    asked.map((c) => [c.op, c.version, c.board, c.layout, c.size]),
    [
      ['release', '1.20.0+0', 'nrf7002dk', 1, 300000],
      ['release', '1.19.9+0', 'nrf7002dk', 1, 290000],
      ['revoke', '1.19.9+0', undefined, undefined, undefined],
    ]
  );
  assert.deepEqual(
    session.releases.map((r) => [r.version, r.revoked]),
    [
      ['1.20.0+0', false],
      ['1.19.9+0', true],
    ]
  );
});

test('the page: the board with four LEDs and four buttons, the terminal, the controls and the cloud', async () => {
  const { engine, session } = await started();
  session.importReleases([{ version: '1.20.0+0', size: 300000 }]);
  const ctx = { state: { firmware: { value: { releases: [{ version: '1.20.0+0' }, { version: '1.19.3+0' }] } } } };
  const page = sim.simulateView(ctx, session);

  const tabs = find(page, (n) => n.tag === 'nav' && n.props?.class === 'dev-tabs')[0];
  const current = find(tabs, (n) => n.props?.['aria-current'] === 'page')[0];
  assert.equal(current.props.href, '#/simulate');
  const lede = words(withClass(page, 'page-head')[0]);
  assert.match(lede, /simulated board and cloud/);

  const leds = withClass(page, 'sim-led');
  assert.equal(leds.length, 4);
  assert.equal(leds.filter((n) => n.props.class.includes('is-on')).length, 1);
  const buttons = withClass(page, 'sim-button');
  assert.equal(buttons.length, 4);
  buttons[0].props.onPointerDown({ preventDefault() {} });
  buttons[0].props.onPointerUp();
  buttons[3].props.onKeyDown({ key: 'Enter', preventDefault() {} });
  buttons[3].props.onKeyUp({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(
    commands(engine, 'button').map((c) => [c.n, c.action]),
    [
      [1, 'press'],
      [1, 'release'],
      [4, 'press'],
      [4, 'release'],
    ]
  );

  assert.match(words(page), /Load the console’s 2 releases/);
  buttonNamed(page, 'Deploy').props.onClick();
  assert.ok(engine.sent.some((c) => c.cmd === 'cloud' && c.op === 'deploy' && c.version === '1.20.0+0'));
  buttonNamed(page, 'Wi-Fi gone').props.onClick();
  assert.ok(engine.sent.some((c) => c.cmd === 'wifi' && c.up === false));
  buttonNamed(page, 'Cut power in the next swap').props.onClick();
  assert.ok(engine.sent.some((c) => c.cmd === 'power_cut' && c.during === 'swap'));
  buttonNamed(page, 'Skip 5 min').props.onClick();
  assert.ok(engine.sent.some((c) => c.cmd === 'run' && c.seconds === 300));

  const again = sim.simulateView(ctx, session);
  assert.match(words(again), /cranium-1\.20\.0\+0/);
  assert.equal(withClass(again, 'sim-transcript').length, 1);
});

test('a refusal is shown, with its class', async () => {
  const { session } = await started();
  session.send('button', { n: 9, action: 'press' });
  assert.equal(session.problem, 'n (argument)');
  const page = sim.simulateView({ state: {} }, session);
  assert.match(words(page), /n \(argument\)/);
});

const built = existsSync(BOARD_SIM_FILE);

test(
  'the real board simulator, as WebAssembly: an update on the firmware’s own code',
  { skip: !built && 'board-sim.js is not built' },
  async () => {
    const stamp = JSON.parse(readFileSync(new URL('board-sim.json', BOARD_SIM_FILE), 'utf8'));
    assert.match(stamp.sha256, /^[0-9a-f]{64}$/);
    assert.ok(stamp.sources.includes('firmware/app/src/ota/ota.c'));
    // The stamp was written for this board-sim.js (wasm_stamp.py): one changed without a build is found.
    assert.equal(stamp.js_sha256, createHash('sha256').update(readFileSync(BOARD_SIM_FILE)).digest('hex'));

    const session = sim.createSimSession({ loadEngine: sim.loadEngine, timers: fakeTimers() });
    await session.start();
    assert.equal(session.phase, 'ready', session.problem);
    session.advance(5);
    assert.equal(session.board.network.cloud, true);
    assert.equal(session.board.version, '1.19.3+0');

    assert.ok(session.addRelease({ version: '1.20.0+0' }).ok);
    assert.ok(session.deploy('1.20.0+0').ok);
    for (let i = 0; i < 12 && session.board.version !== '1.20.0+0'; i += 1) session.advance(10);
    session.advance(10);
    assert.equal(session.board.version, '1.20.0+0');
    assert.equal(session.board.ota.last_result, 'succeeded');
    assert.equal(session.jobs[0].status, 'SUCCEEDED');
    assert.ok(session.transcript.some((l) => l.text.startsWith('MCUboot: swapping in 1.20.0+0')));
    assert.equal(session.shadow.firmware, '1.20.0+0');
  }
);

test('simulated boards on the console: listed, made and deleted through the API, and shown with a way to Devices', async () => {
  const boards = [];
  const asked = [];
  const api = {
    simulatedBoards: async () => {
      asked.push('list');
      return boards.map((thing) => ({ thing, expiresAt: '2026-12-01T12:00:00.000Z', mine: true }));
    },
    makeSimulatedBoard: async () => {
      asked.push('make');
      boards.push(`cranium-sim-0000000${boards.length}`);
      return { thing: boards.at(-1) };
    },
    deleteSimulatedBoard: async (thing) => {
      asked.push(`delete ${thing}`);
      boards.splice(boards.indexOf(thing), 1);
      return true;
    },
  };
  const engine = fakeEngine();
  const session = sim.createSimSession({ loadEngine: async () => engine, timers: fakeTimers(), api });
  await session.start();
  await session.loadConsoleBoards();
  assert.deepEqual(session.consoleBoards, []);
  const made = await session.makeConsoleBoard();
  assert.equal(made.thing, 'cranium-sim-00000000');
  const page = sim.simulateView({ state: { me: { canWrite: true } } }, session);
  const link = find(page, (n) => n.tag === 'a' && n.props?.href === '/#/devices/cranium-sim-00000000');
  assert.equal(link.length, 1);
  buttonNamed(page, 'Delete').props.onClick();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.deepEqual(asked, ['list', 'make', 'list', 'delete cranium-sim-00000000', 'list']);
  assert.deepEqual(session.consoleBoards, []);
  // A viewer sees them and no button.
  const viewer = sim.simulateView({ state: { me: { canWrite: false } } }, session);
  assert.equal(buttonNamed(viewer, 'Make a simulated board'), undefined);
});
