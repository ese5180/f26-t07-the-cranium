/**
 * Simulate: the board simulator (docs/board-simulator.md) in a tab. The nRF7002 DK's own update,
 * golden, LED, button and console code, compiled to WebAssembly from firmware/tests/host/sim
 * (board-sim.js, `make -C firmware/tests/host wasm`), runs here on a simulated board and a simulated
 * cloud. Its time is pumped in real time, or faster.
 *
 * The simulated cloud stays in this tab: the console's own firmware list, which the page already has, puts
 * a real release into it as a test image with its version, size, board type and layout, and deploying it
 * there creates no deployment. The one thing written to the API is a simulated board on the console
 * (cloud/api/src/handlers/sim.mjs): made, listed and deleted here, it is a board on Devices, marked
 * Simulated (docs/board-simulator.md, "Phase 3").
 *
 * The engine speaks the simulator's JSON lines (board_sim.c): createSimSession() takes anything with
 * start() and command(line), which the tests give a stand-in for.
 *
 * Loaded when the page is first opened, and the engine with it.
 */

import { button, developerTabs, h, mono, notice, pageHead } from './views.js';

// Real time: every PUMP_MS, the simulator is moved on by PUMP_MS times the speed.
export const PUMP_MS = 100;
export const SPEEDS = Object.freeze([1, 10, 60]);
// How often the board's state, the jobs and the shadow are asked for while it runs: every so many pumps.
const REFRESH_EVERY = 5;
// What the terminal keeps, however long the board goes on.
export const LINES_KEPT = 500;
const CLOUD_KEPT = 100;
// What a test release is, unless the form says otherwise.
const DEFAULT_SIZE = 210 * 1024;

const LEDE = 'The board’s own firmware on a simulated board and cloud, in this tab.';
const HOW = {
  title: 'How Simulate works',
  text: [
    'The update manager, golden promotion, LED patterns and serial console are the firmware\u2019s own code ' +
      '(firmware/app/src), built to WebAssembly. The main loop, Bluetooth, the flash, the bootloader, Wi-Fi and ' +
      'the cloud are simulated.',
    'A release from the firmware list goes into the simulated cloud as a test image with its version, size, ' +
      'board type and layout: deploying it here creates no deployment. docs/board-simulator.md says what is real ' +
      'and what is not.',
  ],
};

/** The engine as the page loads it: board-sim.js, emscripten's module with the WebAssembly inside. */
export async function loadEngine() {
  const { default: createModule } = await import('./board-sim.js');
  const module = await createModule();
  return {
    start: () => module.ccall('board_sim_start', 'string', [], []),
    command: (line) => module.ccall('board_sim_command', 'string', ['string'], [line]),
  };
}

/** In the iPhone, Android, Mac or desktop app (views.js serialPagesHidden() has the same test, and bridge.js). */
function inApp(win = globalThis) {
  return Boolean(win?.webkit?.messageHandlers?.cranium || win?.craniumNative || win?.cranium?.bridge);
}

/** In a browser, on a page other than the console's /simulate, the only one whose policy lets WebAssembly run. */
function offSimulatePage(win = globalThis) {
  const path = win?.location?.pathname;
  return typeof path === 'string' && path !== '/simulate';
}

/** The simulator's output: one JSON object per line. A line that is not one is left out. */
export function parseLines(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object') out.push(value);
    } catch {
      // The engine writes nothing else; a broken line says nothing.
    }
  }
  return out;
}

/** A log line as the board's UART shows it: "<inf> ota: Image verified". */
export function logLine(event) {
  return `<${event.level}> ${event.module}: ${event.text}`;
}

const BOOTLOADER_WORDS = {
  swap: (e) => `MCUboot: swapping in ${e.version}`,
  swapped: () => 'MCUboot: swap done, the new image runs on trial',
  revert: () => 'MCUboot: the image on trial was not confirmed, going back',
  reverted: () => 'MCUboot: reverted',
  resume_swap: (e) => `MCUboot: resuming the swap at sector ${e.sector} of ${e.of}`,
  power_lost: (e) => `Power lost during the swap, at sector ${e.sector} of ${e.of}`,
  refused: () => 'MCUboot: the image in the secondary slot does not verify, not swapped',
  golden: (e) => `MCUboot: golden promotion ${e.status}${e.version ? ` (${e.version})` : ''}`,
  golden_restore: () => 'MCUboot: restored the golden image',
  halted: () => 'MCUboot: nothing to boot',
};

/**
 * A simulated board and cloud, driven through an engine. onChange is called after anything that changes
 * what the page shows; timers has setInterval and clearInterval (the tests' own clock).
 */
export function createSimSession({ loadEngine: load, onChange = () => {}, timers = globalThis, api = null }) {
  const session = {
    phase: 'idle',
    problem: null,
    leds: [false, false, false, false],
    held: [false, false, false, false],
    transcript: [],
    cloudLog: [],
    board: null,
    jobs: [],
    releases: [],
    shadow: null,
    running: false,
    speed: 1,
    time: 0,
    imported: 0,
    // The simulated boards on the console (phase 3): null until read, and what went wrong with them.
    consoleBoards: null,
    consoleProblem: null,
  };
  let engine = null;
  let pump = null;
  let pumps = 0;

  function keep(list, item, max) {
    list.push(item);
    if (list.length > max) list.splice(0, list.length - max);
  }

  function say(kind, text) {
    keep(session.transcript, { kind, text, t: session.time }, LINES_KEPT);
  }

  function apply(event) {
    if (typeof event.t === 'number') session.time = event.t;
    switch (event.ev) {
      case 'serial':
        say('serial', String(event.text ?? ''));
        break;
      case 'log':
        say(event.level === 'err' ? 'error' : event.level === 'wrn' ? 'warn' : 'log', logLine(event));
        break;
      case 'led':
        if (event.n >= 1 && event.n <= 4) session.leds[event.n - 1] = event.on === true;
        break;
      case 'boot':
        say('boot', event.version ? `*** Booting ${event.version} (${event.reason}) ***` : `*** ${event.result} ***`);
        break;
      case 'bootloader':
        say('boot', (BOOTLOADER_WORDS[event.action] ?? (() => `MCUboot: ${event.action}`))(event));
        break;
      case 'power':
        say('boot', '*** Power off ***');
        session.leds = [false, false, false, false];
        break;
      case 'cloud':
        keep(session.cloudLog, event, CLOUD_KEPT);
        break;
      default:
        break;
    }
  }

  /** One command; its events are applied, and its reply returned. A refusal is shown as the problem. */
  function send(cmd, fields = {}) {
    if (!engine) return { ok: false, error: { class: 'state', message: 'The simulator has not started.' } };
    let reply = null;
    for (const message of parseLines(engine.command(JSON.stringify({ cmd, ...fields })))) {
      if ('re' in message) reply = message;
      else apply(message);
    }
    reply ??= { ok: false, error: { class: 'internal', message: 'The simulator gave no answer.' } };
    session.problem = reply.ok ? null : `${reply.error?.message ?? 'Refused'} (${reply.error?.class ?? 'error'})`;
    return reply;
  }

  function refresh() {
    const state = send('state');
    if (state.ok) {
      session.board = state.board;
      session.leds = (state.board?.leds ?? session.leds).map((on) => on === true);
    }
    const jobs = send('cloud', { op: 'jobs' });
    if (jobs.ok) session.jobs = jobs.jobs ?? [];
    const releases = send('cloud', { op: 'releases' });
    if (releases.ok) session.releases = releases.releases ?? [];
    const shadow = send('cloud', { op: 'shadow' });
    if (shadow.ok) session.shadow = shadow.shadow?.reported ?? null;
    if (state.ok) session.problem = null;
  }

  /** A command from the page: sent, then what the page shows is read again. */
  function act(cmd, fields) {
    const reply = send(cmd, fields);
    const problem = session.problem;
    refresh();
    session.problem = problem;
    onChange();
    return reply;
  }

  function tick() {
    send('run', { ms: PUMP_MS * session.speed });
    pumps += 1;
    if (pumps % REFRESH_EVERY === 0) refresh();
    onChange();
  }

  Object.assign(session, {
    /** Loads the engine and switches the board on: a provisioned board on 1.19.3+0, in range of Wi-Fi. */
    async start() {
      if (session.phase !== 'idle' && session.phase !== 'failed') return;
      session.phase = 'loading';
      onChange();
      try {
        engine = await load();
        for (const message of parseLines(engine.start())) apply(message);
        send('watch', { leds: true });
        send('power_on', {});
        refresh();
        session.phase = 'ready';
      } catch (error) {
        engine = null;
        session.phase = 'failed';
        // The apps' pages have a policy of their own, which does not let WebAssembly run.
        session.problem = inApp()
          ? 'The simulator could not start: it runs in a browser, not in the apps. Open the console in a browser.'
          : offSimulatePage()
            ? 'The simulator could not start on this page: it runs on the console\u2019s own address, under ' +
              'Developer, Simulate. Open the console there.'
            : `The simulator could not start: ${error?.message ?? error}`;
      }
      onChange();
    },
    play() {
      if (!engine || pump) return;
      session.running = true;
      pump = timers.setInterval(tick, PUMP_MS);
      onChange();
    },
    pause() {
      if (pump) timers.clearInterval(pump);
      pump = null;
      session.running = false;
      onChange();
    },
    setSpeed(speed) {
      if (SPEEDS.includes(speed)) session.speed = speed;
      onChange();
    },
    /** Moves the simulated time on at once, as "fire now" does. */
    advance(seconds) {
      return act('run', { seconds });
    },
    power(on) {
      return act(on ? 'power_on' : 'power_off', {});
    },
    reset: () => act('reset', {}),
    wifi: (up) => act('wifi', { up }),
    cutDuringSwap: (sectors = 10) => act('power_cut', { during: 'swap', after_sectors: sectors }),
    /** A button goes down or up when the pointer or the key does: a hold is as long as it is held. */
    press(n) {
      if (session.held[n - 1]) return null;
      session.held[n - 1] = true;
      return act('button', { n, action: 'press' });
    },
    release(n) {
      if (!session.held[n - 1]) return null;
      session.held[n - 1] = false;
      return act('button', { n, action: 'release' });
    },
    type(line) {
      const text = String(line ?? '');
      if (!text || /[\r\n]/.test(text)) return null;
      say('typed', `> ${text}`);
      return act('console', { line: text });
    },
    addRelease({ version, board = 'nrf7002dk', layout = 1, size = DEFAULT_SIZE }) {
      return act('cloud', { op: 'release', version, board, layout, size });
    },
    deploy: (version) => act('cloud', { op: 'deploy', version }),
    revoke: (version) => act('cloud', { op: 'revoke', version }),
    promoteGolden: (version) => act('cloud', { op: 'promote_golden', version }),
    /**
     * The console's own releases, from the firmware list it already read, as test images in the simulated
     * cloud: version, size, board type and layout. A revoked one is revoked there too. Nothing is written
     * anywhere but in the simulator.
     */
    importReleases(releases) {
      let added = 0;
      const known = new Set(session.releases.map((item) => item.version));
      for (const release of releases ?? []) {
        if (!release?.version || known.has(release.version)) continue;
        const reply = send('cloud', {
          op: 'release',
          version: release.version,
          board: release.board ?? 'nrf7002dk',
          layout: release.layout ?? 1,
          ...(Number.isInteger(release.size) && release.size >= 1024 ? { size: release.size } : {}),
        });
        if (!reply.ok) continue;
        added += 1;
        known.add(release.version);
        if (release.status === 'revoked') send('cloud', { op: 'revoke', version: release.version });
      }
      session.imported += added;
      refresh();
      onChange();
      return added;
    },
    /** The simulated boards the console knows (GET /api/sim/boards). */
    async loadConsoleBoards() {
      if (!api) return;
      try {
        session.consoleBoards = await api.simulatedBoards();
        session.consoleProblem = null;
      } catch (error) {
        session.consoleProblem = error?.message ?? String(error);
      }
      onChange();
    },
    /** A new simulated board on the console: a thing of its own, on Devices, marked Simulated. */
    async makeConsoleBoard() {
      if (!api) return null;
      try {
        const made = await api.makeSimulatedBoard();
        await session.loadConsoleBoards();
        return made;
      } catch (error) {
        session.consoleProblem = error?.message ?? String(error);
        onChange();
        return null;
      }
    },
    async deleteConsoleBoard(thing) {
      if (!api) return;
      try {
        await api.deleteSimulatedBoard(thing);
      } catch (error) {
        session.consoleProblem = error?.message ?? String(error);
      }
      await session.loadConsoleBoards();
    },
    /** The protocol itself, for what the page has no control for. */
    send: (cmd, fields) => act(cmd, fields),
  });
  return session;
}

// The page.

const LED_NAMES = ['LED1', 'LED2', 'LED3', 'LED4'];
const BUTTON_NAMES = ['Button 1', 'Button 2', 'Button 3', 'Button 4'];
// What the firmware uses, the rest are on the board and do nothing in this application.
const BUTTON_HINTS = ['Install an offered update', 'Hold 5 s: factory reset', 'Not used', 'Not used'];
const LED_HINTS = ['State', 'Online, with LED1', 'Not used', 'Not used'];

function boardDrawing(session) {
  const press = (n) => (event) => {
    event?.preventDefault?.();
    session.press(n);
  };
  const release = (n) => () => session.release(n);
  const key = (n, down) => (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault?.();
    if (down) session.press(n);
    else session.release(n);
  };
  return h(
    'section',
    { class: 'panel sim-board', key: 'board', 'aria-label': 'The simulated nRF7002 DK' },
    h('p', { class: 'sim-board-name' }, 'nRF7002 DK', session.board?.version ? mono(session.board.version) : null),
    h(
      'ul',
      { class: 'sim-leds', 'aria-label': 'LEDs' },
      LED_NAMES.map((name, index) =>
        h(
          'li',
          { key: name, class: `sim-led${session.leds[index] ? ' is-on' : ''}`, title: LED_HINTS[index] },
          h('span', { class: 'sim-led-lamp', 'aria-hidden': 'true' }),
          h(
            'span',
            { class: 'sim-led-name' },
            name,
            h('span', { class: 'sr-only' }, session.leds[index] ? ' on' : ' off')
          )
        )
      )
    ),
    h(
      'div',
      { class: 'sim-buttons' },
      BUTTON_NAMES.map((name, index) =>
        h(
          'button',
          {
            key: name,
            type: 'button',
            class: `sim-button${session.held[index] ? ' is-down' : ''}`,
            'aria-pressed': session.held[index] ? 'true' : 'false',
            title: BUTTON_HINTS[index],
            disabled: session.phase !== 'ready',
            onPointerDown: press(index + 1),
            onPointerUp: release(index + 1),
            onPointerLeave: release(index + 1),
            onPointerCancel: release(index + 1),
            onKeyDown: key(index + 1, true),
            onKeyUp: key(index + 1, false),
          },
          h('span', { class: 'sim-button-cap', 'aria-hidden': 'true' }),
          h('span', { class: 'sim-button-name' }, name)
        )
      )
    )
  );
}

function controls(session) {
  const board = session.board;
  const ready = session.phase === 'ready';
  return h(
    'div',
    { class: 'sim-controls', key: 'controls' },
    session.running ? button('', () => session.pause(), 'Pause') : button('is-primary', () => session.play(), 'Run'),
    h(
      'span',
      { class: 'segmented', role: 'group', 'aria-label': 'Speed' },
      SPEEDS.map((speed) =>
        h(
          'button',
          {
            key: `speed-${speed}`,
            type: 'button',
            class: 'ui-btn btn',
            'aria-pressed': session.speed === speed ? 'true' : 'false',
            onClick: () => session.setSpeed(speed),
          },
          `${speed}×`
        )
      )
    ),
    button('', () => session.advance(30), 'Skip 30 s'),
    button('', () => session.advance(300), 'Skip 5 min'),
    board?.powered
      ? button('', () => session.power(false), 'Power off')
      : button('', () => session.power(true), 'Power on'),
    button('', () => session.reset(), 'Reset'),
    board?.network?.in_range === false
      ? button('', () => session.wifi(true), 'Wi-Fi back')
      : button('', () => session.wifi(false), 'Wi-Fi gone'),
    button('', () => session.cutDuringSwap(10), 'Cut power in the next swap'),
    ready ? null : h('span', { class: 'quiet' }, session.phase === 'loading' ? 'Starting…' : '')
  );
}

function facts(session) {
  const board = session.board;
  const rows = [
    ['Running', board?.version ?? (board?.powered ? 'not running' : 'off')],
    ['Update', board?.ota ? `${board.ota.state}${board.ota.progress ? ` ${board.ota.progress}%` : ''}` : '—'],
    [
      'Last result',
      board?.ota ? `${board.ota.last_result}${board.ota.last_error ? ` (${board.ota.last_error})` : ''}` : '—',
    ],
    ['On trial', board?.ota ? (board.ota.trial ? 'yes' : 'no') : '—'],
    [
      'Wi-Fi',
      board?.network?.wifi ? 'connected' : board?.network?.in_range === false ? 'out of range' : 'not connected',
    ],
    ['Cloud', board?.network?.cloud ? 'connected' : 'not connected'],
    ['Secondary slot', board?.flash?.secondary?.version ?? 'empty'],
    ['Golden image', board?.flash?.golden?.version ?? 'none'],
    ['Simulated time', `${Math.floor(session.time / 1000)} s`],
  ];
  return h(
    'dl',
    { class: 'sim-facts', key: 'facts' },
    rows.map(([name, value]) => [h('dt', { key: `${name}-t` }, name), h('dd', { key: `${name}-d` }, String(value))])
  );
}

const LINE_CLASS = { error: 'is-bad', warn: 'is-warn', boot: 'is-boot', typed: 'is-typed', log: 'is-log' };

function terminal(session) {
  let typed = '';
  return h(
    'section',
    { class: 'panel on-ink sim-terminal', key: 'terminal', 'aria-label': 'Serial console' },
    h(
      'ol',
      { class: 'sim-transcript', id: 'sim-transcript', 'aria-live': 'off' },
      session.transcript.map((line, index) =>
        h('li', { key: `l${index}`, class: LINE_CLASS[line.kind] ?? '' }, line.text)
      )
    ),
    h(
      'form',
      {
        class: 'sim-input',
        onSubmit: (event) => {
          event.preventDefault?.();
          const input = event.currentTarget?.querySelector?.('input');
          typed = input?.value ?? typed;
          session.type(typed);
          if (input) input.value = '';
        },
      },
      h('label', { class: 'sr-only', for: 'sim-line' }, 'A line for the serial console'),
      h('input', {
        id: 'sim-line',
        class: 'input mono',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: 'STATUS, HELP, REBOOT…',
        disabled: session.phase !== 'ready',
        onInput: (event) => {
          typed = event.currentTarget?.value ?? '';
        },
      }),
      h('button', { type: 'submit', class: 'ui-btn btn', disabled: session.phase !== 'ready' }, 'Send')
    )
  );
}

function releaseForm(session) {
  return h(
    'form',
    {
      class: 'sim-release-form',
      onSubmit: (event) => {
        event.preventDefault?.();
        const form = event.currentTarget;
        const value = (name) => form?.querySelector?.(`[name="${name}"]`)?.value ?? '';
        session.addRelease({
          version: value('version').trim(),
          board: value('board') || 'nrf7002dk',
          layout: Number(value('layout')) || 1,
        });
      },
    },
    h(
      'label',
      {},
      'Version ',
      h('input', { name: 'version', class: 'input mono', placeholder: '1.20.0+0', required: true })
    ),
    h(
      'label',
      {},
      'For ',
      h(
        'select',
        { name: 'board', class: 'input' },
        h('option', { value: 'nrf7002dk' }, 'nRF7002 DK'),
        h('option', { value: 'nrf5340dk' }, 'nRF5340 DK (refused)')
      )
    ),
    h('label', {}, 'Layout ', h('input', { name: 'layout', class: 'input mono', value: '1', inputmode: 'numeric' })),
    h('button', { type: 'submit', class: 'ui-btn btn' }, 'Add a test release')
  );
}

function consolePanel(ctx, session) {
  const boards = session.consoleBoards;
  const canWrite = ctx.state.me?.canWrite !== false;
  return h(
    'section',
    { class: 'panel sim-console', key: 'console', 'aria-label': 'Simulated boards on the console' },
    h('h2', { class: 'section-title' }, 'On the console'),
    h(
      'p',
      { class: 'quiet' },
      'A simulated board the console knows is a board on Devices, marked Simulated, and lives three days. ' +
        'This tab\u2019s firmware connects to it in the next step of the simulator.'
    ),
    session.consoleProblem ? notice('warn', 'alert', session.consoleProblem) : null,
    boards === null
      ? h('p', { class: 'quiet' }, 'Reading the simulated boards\u2026')
      : boards.length
        ? h(
            'ul',
            { class: 'sim-console-boards' },
            boards.map((board) =>
              h(
                'li',
                { key: board.thing },
                h('a', { href: `/#/devices/${board.thing}` }, mono(board.thing)),
                board.expiresAt
                  ? h('span', { class: 'quiet' }, ` until ${board.expiresAt.slice(0, 16).replace('T', ' ')} UTC`)
                  : null,
                board.mine && canWrite
                  ? button('is-small', () => session.deleteConsoleBoard(board.thing), 'Delete')
                  : null
              )
            )
          )
        : h('p', { class: 'quiet' }, 'No simulated board on the console yet.'),
    canWrite ? button('', () => session.makeConsoleBoard(), 'Make a simulated board') : null
  );
}

function cloudPanel(ctx, session) {
  const consoleReleases = ctx.state.firmware?.value?.releases ?? [];
  return h(
    'section',
    { class: 'panel sim-cloud', key: 'cloud', 'aria-label': 'The simulated cloud' },
    h('h2', { class: 'section-title' }, 'Simulated cloud'),
    h('p', { class: 'quiet' }, 'Releases, jobs and the shadow here are the simulator’s. Nothing is deployed for real.'),
    h(
      'div',
      { class: 'sim-cloud-tools' },
      button(
        '',
        () => session.importReleases(consoleReleases),
        consoleReleases.length ? `Load the console’s ${consoleReleases.length} releases` : 'Load the console’s releases'
      ),
      releaseForm(session)
    ),
    session.releases.length
      ? h(
          'table',
          { class: 'ui-table sim-table', key: 'releases' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Release', 'For', 'Size', '', ''].map((name, i) => h('th', { key: `h${i}` }, name))
            )
          ),
          h(
            'tbody',
            {},
            session.releases.map((release) =>
              h(
                'tr',
                { key: release.version },
                h(
                  'td',
                  {},
                  mono(release.version),
                  release.revoked ? h('span', { class: 'ui-badge badge is-bad' }, 'revoked') : null
                ),
                h('td', {}, release.board ? `${release.board}, layout ${release.layout}` : 'legacy'),
                h('td', {}, `${Math.round(release.size / 1024)} KB`),
                h(
                  'td',
                  {},
                  button('is-small', () => session.deploy(release.version), 'Deploy'),
                  button('is-small', () => session.promoteGolden(release.version), 'Make golden')
                ),
                h(
                  'td',
                  {},
                  release.revoked ? null : button('is-small', () => session.revoke(release.version), 'Revoke')
                )
              )
            )
          )
        )
      : h('p', { class: 'quiet' }, 'No releases in the simulated cloud yet.'),
    session.jobs.length
      ? h(
          'table',
          { class: 'ui-table sim-table', key: 'jobs' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Job', 'Status', 'Reason'].map((name) => h('th', { key: name }, name))
            )
          ),
          h(
            'tbody',
            {},
            session.jobs.map((job) =>
              h(
                'tr',
                { key: job.id },
                h('td', {}, mono(job.id)),
                h('td', {}, job.status),
                h('td', {}, job.details?.reason ?? job.details?.step ?? '')
              )
            )
          )
        )
      : null,
    h(
      'details',
      { class: 'sim-shadow' },
      h('summary', {}, 'Shadow (reported)'),
      h('pre', { class: 'code' }, session.shadow ? JSON.stringify(session.shadow, null, 2) : 'Nothing reported yet.')
    )
  );
}

export function simulateView(ctx, session) {
  if (session.phase === 'idle') session.start();
  return h(
    'div',
    { class: 'page sim-page', key: 'page' },
    developerTabs('simulate'),
    pageHead({ title: 'Simulate', lede: LEDE, how: HOW }),
    session.problem ? notice(session.phase === 'failed' ? 'bad' : 'warn', 'alert', session.problem) : null,
    controls(session),
    h(
      'div',
      { class: 'sim-layout', key: 'layout' },
      h('div', { class: 'sim-left', key: 'left' }, boardDrawing(session), facts(session)),
      terminal(session)
    ),
    cloudPanel(ctx, session),
    consolePanel(ctx, session)
  );
}

/** After a draw: the newest line in view. */
export function keepTerminalInView(doc = globalThis.document) {
  const list = doc?.getElementById?.('sim-transcript');
  if (list) list.scrollTop = list.scrollHeight;
}
