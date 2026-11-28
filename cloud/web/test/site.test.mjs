/**
 * Checks on the files of the site themselves: that a cold load stays within five
 * requests, and that nothing in them needs what the page's content security policy
 * forbids or writes markup into the document.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const SITE = new URL('../src/site/', import.meta.url);

function visible(directory) {
  return readdirSync(directory, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'));
}

// The console's files. The home page's own two are checked in home.test.mjs. history.json
// is only there once something wrote it, and is checked in history.test.mjs.
const HISTORY_DATA = 'history.json';
// The same for versions.json (build-versions.mjs), checked in versions.test.mjs.
const VERSIONS_DATA = 'versions.json';
// And release-notes.json, which it writes beside it (versions.test.mjs, release-notes.test.mjs).
const RELEASE_NOTES_DATA = 'release-notes.json';
// What the Simulate page's WebAssembly was built from (firmware/tests/host/sim/wasm_stamp.py): for make sim's
// check, never fetched by the page.
const SIMULATOR_STAMP = 'board-sim.json';
// Leaflet 1.9.4, the map's library (map.js), as its npm package has it, and its licence: not the
// console's own code, so checked by their digests below and kept out of the checks of the console's.
const VENDORED = Object.freeze({
  'leaflet.js': 'db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a',
  'leaflet.css': 'a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6',
  'leaflet-license.txt': '53e8dc25862014e4324741ca18fbe3611e11d42ef69f59f86ea8c5389647d4cb',
  // The licence of the QR encoder of the Apps page (qrcode.js, which is held to the console's rules
  // and checked in apps.test.mjs).
  'qrcode-license.txt': 'fe42702c5e3361d1e14ae4b46faf85da6e4522f63405e3673e3ddabecb79054d',
});
const assets = visible(new URL('assets/', SITE))
  .map((entry) => entry.name)
  .filter(
    (name) =>
      !name.startsWith('home.') &&
      ![HISTORY_DATA, VERSIONS_DATA, RELEASE_NOTES_DATA, SIMULATOR_STAMP].includes(name) &&
      !Object.hasOwn(VENDORED, name)
  )
  .sort();
const scripts = assets.filter((name) => name.endsWith('.js'));
// Each belongs to one page and is fetched when that page is opened.
// fleet.js: board types, groups and staged rollouts, fetched once the console is shown (app.js). In order:
// the test compares this list with the sorted imports of app.js.
// account.js and map.js: the Account page, and the Map page with the map on a board's page (docs/fleet.md).
// apps.js: the Apps page, with the QR encoder it imports (qrcode.js).
// customers.js: the Customers page, the customer site's customers and their boards (docs/customer-site.md).
// team.js: the Team page, the team's accounts and their tiers (docs/accounts.md).
// reports.js: the Reports page and a week's report (docs/reports.md).
// bridge.js and bluetooth.js: the phone app's bridge, fetched only in the app, and its Bluetooth page
// (docs/mobile-apps.md, "The app shell").
// live.js: live updates, fetched once the console is shown, when its settings name the live API (docs/live.md).
// labels.js: a board's QR code and label, fetched when its page first shows them; Board setup imports it too.
// offline.js: offline mode, a board's status over Bluetooth in the apps that offer it (docs/mobile-apps.md).
// compare.js: a board's version timeline and the Compare page, fetched when either is first opened (docs/compare.md).
// plays.js: what a board played, from its Raspberry Pi, fetched when a board's page is first opened.
const ON_DEMAND = [
  'account.js',
  'apps.js',
  'bluetooth.js',
  'bridge.js',
  'compare.js',
  'customers.js',
  'db-page.js',
  'fleet.js',
  'history.js',
  'issues-page.js',
  'labels.js',
  'live.js',
  'map.js',
  'memfault-page.js',
  'offline.js',
  'plays.js',
  'release-notes.js',
  'reports.js',
  'serial.js',
  'setup.js',
  'simulate.js',
  'team.js',
  'telemetry.js',
  'vitals-page.js',
];
// Imported by a page's script, so fetched with it and never on a cold load: the Apps page's QR encoder, and
// the steps after a Bluetooth send, which the Bluetooth page imports.
// And Board setup's serial recovery (recovery.js), which setup.js imports.
const WITH_THEIR_PAGE = ['board-sim.js', 'qrcode.js', 'recovery.js', 'updatewatch.js'];
// A page script that loads an engine of its own when it starts, and nothing else on demand: the Simulate page's
// board simulator, the firmware's code as WebAssembly (docs/board-simulator.md), 180 KB that no other page needs.
const ENGINES = Object.freeze({ 'simulate.js': ['board-sim.js'] });
// What an engine imports of its own: emscripten's loader asks Node for its module loader when it runs under Node
// (the page's tests), behind ENVIRONMENT_IS_NODE, which a browser never takes.
const ENGINE_IMPORTS = Object.freeze({ 'board-sim.js': ['"node:module"'] });
const atOnce = assets.filter((name) => !ON_DEMAND.includes(name) && !WITH_THEIR_PAGE.includes(name));
const styles = assets.filter((name) => name.endsWith('.css'));
const read = (name) => readFileSync(new URL(name, SITE), 'utf8');
const page = read('index.html');
const sources = new Map(scripts.map((name) => [name, read(`assets/${name}`)]));
const css = read(`assets/${styles[0]}`);

/** Script text without comments, so that a rule may be explained without tripping it. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

test('a cold load is at most five requests: the page, one stylesheet, three scripts', () => {
  assert.deepEqual(
    visible(SITE)
      .map((entry) => entry.name)
      .sort(),
    ['assets', 'home.html', 'index.html']
  );
  assert.equal(
    visible(new URL('assets/', SITE)).every((entry) => entry.isFile()),
    true
  );
  assert.equal(styles.length, 1);
  const coldScripts = scripts.filter((name) => !ON_DEMAND.includes(name) && !WITH_THEIR_PAGE.includes(name));
  assert.equal(coldScripts.length >= 1 && coldScripts.length <= 3, true, `${coldScripts.length} scripts`);
  assert.equal(assets.length, styles.length + scripts.length, `only stylesheets and scripts: ${assets.join(', ')}`);
  assert.equal(1 + atOnce.length <= 5, true);
});

test('the page refers to its files under the build id and to nothing else', () => {
  const references = [...page.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((match) => match[1]);
  const fetched = references.filter((reference) => !/^(#|data:)/.test(reference));
  assert.deepEqual([...new Set(fetched)].sort(), atOnce.map((name) => `/assets/%BUILD%/${name}`).sort());

  // The icon is inline, so the browser does not ask for /favicon.ico.
  assert.match(page, /<link rel="icon" href="data:image\/svg\+xml,/);
  assert.equal((page.match(/%CONFIG%/g) ?? []).length, 1);
  assert.match(page, /<meta name="cranium-config" content="%CONFIG%">/);
});

test('scripts import only each other, by relative path, and only app.js fetches a page script when it opens', () => {
  const reachable = new Set();
  const entry = /<script type="module" src="\/assets\/%BUILD%\/([a-z.]+)"><\/script>/.exec(page)[1];
  const visit = (name) => {
    if (reachable.has(name)) return;
    assert.equal(sources.has(name), true, `${name} is imported but is not in the site`);
    reachable.add(name);
    const source = code(sources.get(name));
    const fetched = [...source.matchAll(/\bimport\s*\(([^)]*)\)/g)].map((match) => match[1]);
    if (name === 'app.js')
      assert.deepEqual(
        fetched.sort(),
        ON_DEMAND.map((file) => `'./${file}'`)
      );
    else
      assert.deepEqual(
        fetched,
        ENGINE_IMPORTS[name] ?? (ENGINES[name] ?? []).map((file) => `'./${file}'`),
        `${name} must not import on demand`
      );
    for (const file of name === 'app.js' ? ON_DEMAND : (ENGINES[name] ?? [])) visit(file);
    for (const match of source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      assert.match(match[1], /^\.\/[a-z]+\.js$/, `${name} imports ${match[1]}`);
      visit(match[1].slice(2));
    }
  };
  visit(entry);
  assert.deepEqual([...reachable].sort(), scripts, 'every script in the site is loaded, and none twice');
});

test('the page has no inline script, style or event handler', () => {
  assert.doesNotMatch(page, /<style[\s>]/i);
  assert.doesNotMatch(page, /\sstyle\s*=/i);
  assert.doesNotMatch(page, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(page, /javascript:/i);
  // Browsers also end a script at '</script >' or '</script foo>', but not at '</scriptx>':
  // after '</script' the end tag needs HTML whitespace (tab, LF, FF, CR, space), '/' or '>'.
  const scriptElements = /<script\b([^>]*)>([\s\S]*?)<\/script(?:[\t\n\f\r /][^>]*)?>/gi;
  assert.deepEqual(
    [...'<script>a()</script ><script>b()</script foo><script>c()</scriptx>d()</script/>'.matchAll(scriptElements)].map(
      (match) => match[2]
    ),
    ['a()', 'b()', 'c()</scriptx>d()']
  );
  for (const match of page.matchAll(scriptElements)) {
    assert.match(match[1], /\ssrc="/, 'a script element must load a file');
    assert.equal(match[2].trim(), '', 'a script element must be empty');
  }
  assert.match(page, /Loading the console<\/span>[\s\S]*Still loading\? Reload the page\./);
  // The reload hint waits 8 s for everybody, with reduced motion too (where it appears at once, unfaded).
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(css, /\.boot-hint \{[^}]*animation: fade-in [^;]* 8s backwards/);
  assert.match(reduced, /\.boot-hint \{[^}]*animation: fade-in 1ms linear 8s backwards !important/);
  assert.match(page, /<noscript>[\s\S]+<\/noscript>/);
});

test('scripts never write markup into the page or run text as code', () => {
  const forbidden = [
    [/\.innerHTML\b/, 'innerHTML'],
    [/\.outerHTML\b/, 'outerHTML'],
    [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write/, 'document.write'],
    [/createContextualFragment|DOMParser|setHTML/, 'parsing markup'],
    [/\beval\s*\(/, 'eval'],
    [/new\s+Function\b/, 'new Function'],
    [/set(?:Timeout|Interval)\s*\(\s*['"`]/, 'a timer given text to run'],
    [/javascript:/i, 'a javascript: address'],
    [/\.srcdoc\b/, 'srcdoc'],
  ];
  for (const [name, source] of sources) {
    for (const [pattern, what] of forbidden) {
      assert.doesNotMatch(code(source), pattern, `${name} uses ${what}`);
    }
  }
});

test('scripts set no inline styles: custom properties through setProperty only', () => {
  for (const [name, source] of sources) {
    const text = code(source);
    assert.doesNotMatch(text, /setAttribute\(\s*['"]style['"]/, `${name} sets a style attribute`);
    assert.doesNotMatch(text, /\.cssText\b/, `${name} sets cssText`);
    for (const match of text.matchAll(/\.style\.(\w+)/g)) {
      assert.match(match[1], /^(?:setProperty|removeProperty)$/, `${name} uses style.${match[1]}`);
    }
  }
});

test('the access token is kept for the tab only, and randomness comes from the CSPRNG', () => {
  for (const [name, source] of sources) {
    // The one thing kept beyond the tab is a choice of the Events page, which range it opens on: no token, no address.
    const text =
      name === 'telemetry.js'
        ? code(source).replaceAll(/globalThis\.localStorage\?\.(?:get|set)Item\(RANGE_KEY(?:, id)?\)/g, '')
        : code(source);
    assert.doesNotMatch(text, /localStorage|indexedDB|document\.cookie/, `${name} keeps something beyond the tab`);
    assert.doesNotMatch(text, /Math\.random/, `${name} uses Math.random`);
  }
});

test('nothing is fetched from anywhere else', () => {
  const namespaces = /http:\/\/www\.w3\.org\/2000\/svg/g;
  // The one exception is a link for a person to follow: a commit on GitHub.
  const commitLinks = /'https:\/\/github\.com\/ese5180\/f26-t07-the-cranium\/commit\/'/g;
  // And the map's: OpenStreetMap's tiles, the one other origin the page shows images from (server.mjs
  // TILE_ORIGIN), and the link to its copyright that the tile usage policy asks for.
  const tiles = /'https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png'/g;
  const copyright = /'https:\/\/www\.openstreetmap\.org\/copyright'/g;
  for (const [name, text] of [...sources, ['index.html', page], [styles[0], css]]) {
    let others = ['history.js', 'release-notes.js'].includes(name) ? text.replace(commitLinks, '') : text;
    if (name === 'map.js') others = others.replace(tiles, '');
    if (name === 'views.js') others = others.replace(copyright, '');
    // In the phone app the page is told the pool's Region, and works out Cognito's user pool API from it,
    // as server.mjs does for the website (bridge.js).
    if (name === 'bridge.js') others = others.replace(/`https:\/\/cognito-idp\.\$\{region\}\.amazonaws\.com`/g, '');
    // The Apps page's, for a person to follow or copy: the repository to clone, the setup guide, the steps for
    // updates on every phone, and SideStore's own guide to installing it.
    if (name === 'apps.js') {
      others = others
        .replace(
          /'https:\/\/github\.com\/ese5180\/f26-t07-the-cranium(?:\.git|\/blob\/main\/docs\/new-board-setup\.md#the-phone-apps|\/blob\/main\/docs\/mobile-apps\.md#updates-on-every-phone)'/g,
          ''
        )
        .replace(/'https:\/\/docs\.sidestore\.io\/docs\/installation\/prerequisites'/g, '');
    }
    // Board setup's self-check hands its simulated board a download address under .invalid (RFC 2606), which
    // nothing can fetch: data for the board's CLOUD line, never a request.
    if (name === 'setup.js') others = others.replace(/'https:\/\/self-check\.example\.invalid\/firmware\/'/g, '');
    // The board simulator's own simulated cloud names its download host under .invalid too, inside the
    // WebAssembly's data (firmware/tests/host/sim/sim.h, SIM_URL_PREFIX): never a request.
    if (name === 'board-sim.js') others = others.replace(/https:\/\/firmware\.sim\.invalid/g, '');
    assert.doesNotMatch(others.replace(namespaces, ''), /https?:\/\/[a-z0-9]/i, `${name} names another site`);
  }
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /url\(/);
  assert.doesNotMatch(css, /@font-face/);
});

test('both colour schemes and reduced motion are provided for', () => {
  assert.match(css, /--paper: #faf7f2;/);
  assert.match(css, /--accent: #b7410e;/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.match(css, /--paper: #171411;/);
  assert.match(css, /--surface: #1e1a17;/);
  assert.match(css, /--accent: #e8794a;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /:focus-visible/);
});

test('every icon a description asks for is drawn', () => {
  const drawn = new Set();
  const table = /const ICONS = \{([\s\S]*?)\n\};/.exec(sources.get('views.js'))[1];
  for (const match of table.matchAll(/^ {2}(?:'([a-z-]+)'|([a-z]+)): \[/gm)) drawn.add(match[1] ?? match[2]);
  assert.equal(drawn.size > 20, true);

  for (const [name, source] of sources) {
    const asked = [
      ...source.matchAll(/\bicon(?:Name)?: '([a-z-]+)'/g),
      ...source.matchAll(/\bicon\('([a-z-]+)'/g),
      ...source.matchAll(/\b(?:description|live)\('[a-z]+', '([a-z-]+)'/g),
      ...source.matchAll(/badge\('[a-z]+', '([a-z-]+)'/g),
      ...source.matchAll(/\['[a-zA-Z]+', '[a-z ]+', '(?:good|live|wait|warn|bad|idle)', '([a-z-]+)'\]/g),
    ].map((match) => match[1]);
    for (const icon of asked) assert.equal(drawn.has(icon), true, `${name} asks for the icon ${icon}`);
  }
});

// The stylesheet, read as rules. It is written plainly, with at most one @media or
// @container block around a rule, so two passes over its blocks are enough.

/** The blocks of a piece of CSS at its top level, as [prelude, body]. */
function blocks(text) {
  const found = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '{') {
      if (depth === 0) open = index;
      depth += 1;
    } else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        found.push([text.slice(start, open).trim(), text.slice(open + 1, index)]);
        start = index + 1;
      }
    }
  }
  return found;
}

/** Every rule of the stylesheet as { media, selectors, values }; `media` is '' outside a block. */
function readRules(text) {
  const rules = [];
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const add = (media, [prelude, body]) => {
    const values = new Map();
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon !== -1) values.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
    }
    rules.push({ media, selectors: prelude.split(',').map((selector) => selector.trim()), values });
  };
  for (const block of blocks(plain)) {
    if (/^@(?:media|container)\b/.test(block[0])) {
      for (const inner of blocks(block[1])) add(block[0], inner);
    } else if (!block[0].startsWith('@')) {
      add('', block);
    }
  }
  return rules;
}

const rules = readRules(css);

/** What the stylesheet declares for a selector, outside any block or inside the one named. */
function declared(selector, media = '') {
  const values = new Map();
  for (const rule of rules) {
    if (rule.media === media && rule.selectors.includes(selector)) {
      for (const [name, value] of rule.values) values.set(name, value);
    }
  }
  return values;
}

test('the frame is a tab bar on a phone and a sidebar from 861 px, around the pages only', () => {
  // A phone: the primary sections are tabs at the foot of the screen, above its home indicator; the
  // rest are under More, in a sheet. Each tab is a target of a finger's size, and they share the row.
  const phone = '@media (max-width: 860px)';
  assert.equal(declared('.nav', phone).get('position'), 'fixed');
  // A floating pill a gap in from the foot, concentric with the screen's corners (safe-area.test.mjs).
  assert.equal(declared('.nav', phone).get('bottom'), 'var(--edge-gap)');
  assert.equal(declared('.nav', phone).get('border-radius'), 'var(--radius-tabbar)');
  assert.equal(declared('.nav-item.is-secondary', phone).get('display'), 'none');
  assert.equal(declared('.nav-item', phone).get('flex'), '1 1 0');
  assert.equal(declared('.nav-item', phone).get('min-width'), '0');
  assert.equal(declared('.nav-link', phone).get('min-height'), 'calc(var(--tabbar) - 10px)');
  assert.equal(declared(':root').get('--tabbar'), '56px');
  assert.equal(declared(':root').get('--tap'), '44px');
  // The top bar keeps clear of the notch, and its title shows only once the large one has gone.
  assert.equal(declared('.masthead').get('padding-top'), 'env(safe-area-inset-top)');
  assert.equal(declared('.masthead-title').get('opacity'), '0');
  assert.equal(declared('body.is-scrolled .masthead-title').get('opacity'), '1');
  // Nothing on the bar may hold the tab bar and its sheet inside it, as a filter or transform would.
  for (const selector of ['.masthead', 'body.is-framed .masthead', '.nav']) {
    for (const media of ['', phone]) {
      for (const property of ['backdrop-filter', '-webkit-backdrop-filter', 'filter', 'transform']) {
        assert.equal(declared(selector, media).has(property), false, `${selector} ${property}`);
      }
    }
  }
  // Wider: every section in a sidebar, and no More.
  const wide = '@media (min-width: 861px)';
  assert.equal(declared('.nav-item.is-more', wide).get('display'), 'none');
  assert.equal(declared('body.is-framed', wide).get('padding-left'), 'calc(var(--sidebar) + var(--safe-left))');
  assert.equal(declared('body.is-framed .masthead', wide).get('position'), 'fixed');
  assert.equal(declared('.nav-list', wide).get('flex-direction'), 'column');
  // The address and the session give way with an ellipsis rather than pushing the buttons out.
  for (const selector of ['.account-email', '.account-session']) {
    assert.equal(declared(selector).get('overflow'), 'hidden', selector);
    assert.equal(declared(selector).get('text-overflow'), 'ellipsis', selector);
  }
});

/**
 * The colours of a theme, from the rules that set them, later ones over earlier ones, with every alias (tokens v2: an
 * older name that is var(--newer)) read as what it stands for in that theme.
 */
function theme(...maps) {
  const merged = new Map(maps.flatMap((map) => [...map]));
  const resolve = (value, depth = 0) => {
    const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value ?? '');
    return alias && depth < 8 && merged.has(alias[1]) ? resolve(merged.get(alias[1]), depth + 1) : value;
  };
  return new Map([...merged].map(([name, value]) => [name, resolve(value)]));
}

/** The contrast of two colours as WCAG defines it, from "#rrggbb". */
function contrast(first, second) {
  const luminance = (hex) => {
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const part = parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('lettering on a filled button or a tinted panel is readable in both themes', () => {
  const themes = {
    light: theme(declared(':root')),
    dark: theme(declared(':root'), declared(':root', '@media (prefers-color-scheme: dark)')),
  };
  // [lettering, what it stands on]
  const pairs = [
    ['--on-accent', '--accent'],
    ['--on-bad-fill', '--bad-fill'],
    ['--ink', '--accent-wash'],
    ['--ink', '--good-wash'],
    ['--ink', '--warn-wash'],
    ['--ink', '--bad-wash'],
    ['--ink', '--well'],
    ['--ink-2', '--surface'],
    ['--ink-3', '--paper'],
    ['--paper', '--ink'],
    ['--work', '--paper'],
    ['--good', '--paper'],
    ['--warn', '--paper'],
    ['--bad', '--paper'],
    ['--ink', '--work-wash'],
    ['--on-bar-live', '--bar-live'],
    ['--on-bar-good', '--bar-good'],
    ['--on-bar-bad', '--bar-bad'],
  ];
  for (const [name, colours] of Object.entries(themes)) {
    for (const [text, ground] of pairs) {
      for (const token of [text, ground]) {
        assert.match(colours.get(token) ?? '', /^#[0-9a-f]{6}$/, `${token} in the ${name} theme`);
      }
      const ratio = contrast(colours.get(text), colours.get(ground));
      assert.equal(ratio >= 4.5, true, `${text} on ${ground}, ${name}: ${ratio.toFixed(2)}:1`);
    }
  }
  // A button that destroys something is filled with a red that carries light lettering
  // in both themes: the lettering is closer to white than the fill is.
  assert.equal(declared('.btn.is-danger').get('background'), 'var(--bad-fill)');
  assert.equal(declared('.btn.is-danger').get('color'), 'var(--on-bad-fill)');
  for (const [name, colours] of Object.entries(themes)) {
    const toWhite = (token) => contrast(colours.get(token), '#ffffff');
    assert.equal(toWhite('--on-bad-fill') < toWhite('--bad-fill'), true, name);
  }
});

test('on the ink panel, lettering and marks hold up in both themes', () => {
  const light = theme(declared(':root'), declared('.on-ink'));
  const dark = theme(
    declared(':root'),
    declared(':root', '@media (prefers-color-scheme: dark)'),
    declared('.on-ink'),
    declared('.on-ink', '@media (prefers-color-scheme: dark)')
  );
  const letters = ['--ink', '--ink-2', '--ink-3', '--accent', '--work', '--good', '--warn', '--bad'];
  const marks = ['--bar-live', '--bar-good', '--bar-warn', '--bar-bad', '--line-mark'];
  const washes = [
    ['--accent', '--accent-wash'],
    ['--work', '--work-wash'],
    ['--good', '--good-wash'],
    ['--warn', '--warn-wash'],
    ['--bad', '--bad-wash'],
  ];
  for (const [name, colours] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const text of letters) {
      const ratio = contrast(colours.get(text), colours.get('--surface'));
      assert.equal(ratio >= 4.5, true, `${text} on the panel, ${name}: ${ratio.toFixed(2)}:1`);
    }
    for (const mark of marks) {
      const ratio = contrast(colours.get(mark), colours.get('--surface'));
      assert.equal(ratio >= 3, true, `${mark} on the panel, ${name}: ${ratio.toFixed(2)}:1`);
    }
    for (const [text, wash] of washes) {
      for (const lettering of [text, '--ink']) {
        const ratio = contrast(colours.get(lettering), colours.get(wash));
        assert.equal(ratio >= 4.5, true, `${lettering} on ${wash}, ${name}: ${ratio.toFixed(2)}:1`);
      }
    }
  }
  // Nearly the colour of the page: in the dark theme the panel carries the heaviest rule on it.
  assert.equal(
    declared('.on-ink', '@media (prefers-color-scheme: dark)').get('box-shadow'),
    'inset 0 3px 0 var(--ink)'
  );
});

test('colour keeps to what it means', () => {
  // Only a confirmed update turns the line green; a step that is merely done stays ink.
  assert.equal(declared('.step.is-done .step-mark').get('background'), 'var(--ink)');
  assert.equal(declared('.steps.is-good .step.is-done .step-mark').get('background'), 'var(--bar-good)');
  // A decline is amber, and a failure red; where nothing went wrong there is neither.
  assert.equal(declared('.steps.is-warn').get('--stop-fill'), 'var(--bar-warn)');
  assert.equal(declared('.steps').get('--stop-fill'), 'var(--bar-bad)');
  assert.equal(declared('.step.is-stopped .step-mark').get('background'), 'var(--ink-3)');
  // The system at work is blue, and somebody's turn is rust.
  assert.equal(declared('.steps').get('--now-fill'), 'var(--bar-live)');
  assert.equal(declared('.steps.is-act').get('--now-fill'), 'var(--accent)');
  // Only the moment when somebody is needed pulses.
  const pulsing = rules.filter((rule) => /\bbeacon\b/.test(rule.values.get('animation') ?? ''));
  assert.deepEqual(
    pulsing.flatMap((rule) => rule.selectors),
    ['.steps.is-act .step.is-current .step-mark']
  );
});

test('a change in the activity log reads in both themes and on a phone, and not by colour alone', () => {
  const themes = {
    light: theme(declared(':root')),
    dark: theme(declared(':root'), declared(':root', '@media (prefers-color-scheme: dark)')),
  };
  assert.equal(declared('.is-was .audit-diff-value').get('color'), 'var(--bad)');
  assert.equal(declared('.is-was .audit-diff-value').get('background'), 'var(--bad-wash)');
  assert.equal(declared('.is-now .audit-diff-value').get('color'), 'var(--good)');
  assert.equal(declared('.is-now .audit-diff-value').get('background'), 'var(--good-wash)');
  for (const [name, colours] of Object.entries(themes)) {
    for (const [text, ground] of [
      ['--bad', '--bad-wash'],
      ['--good', '--good-wash'],
      ['--ink-3', '--surface'],
    ]) {
      const ratio = contrast(colours.get(text), colours.get(ground));
      assert.equal(ratio >= 4.5, true, `${text} on ${ground}, ${name}: ${ratio.toFixed(2)}:1`);
    }
  }
  // On a phone the field goes over its values, and each value has a line of its own.
  const phone = '@media (max-width: 560px)';
  assert.equal(declared('.audit-change', phone).get('grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(declared('.audit-change > dd', phone).get('flex-direction'), 'column');
});

test('a line through a version means that it was revoked, and nothing else', () => {
  const struck = rules.filter((rule) => /line-through/.test(rule.values.get('text-decoration') ?? ''));
  assert.equal(struck.length >= 1, true);
  for (const rule of struck) {
    for (const selector of rule.selectors) assert.match(selector, /\.is-revoked\b/, selector);
  }
});

test('type stays in the weights that system fonts have', () => {
  const weights = new Set(rules.map((rule) => rule.values.get('font-weight')).filter(Boolean));
  for (const weight of weights) assert.match(weight, /^(?:400|500|600|700)$/);
  for (const rule of rules) {
    const tracking = /^(-?[\d.]+)em$/.exec(rule.values.get('letter-spacing') ?? '');
    if (tracking) assert.equal(Number(tracking[1]) >= -0.03, true, rule.selectors.join());
  }
});

/** A size in px from "<n>rem" or "<n>px", or null for anything else. */
function pixels(value) {
  const found = /^([\d.]+)(rem|px)$/.exec(value);
  if (!found) return null;
  return Number(found[1]) * (found[2] === 'rem' ? 16 : 1);
}

// The type scale (console 2.25.2): eight steps, as tokens on :root.
const SCALE = Object.freeze({
  '--type-label': 12.5,
  '--type-small': 13,
  '--type-table': 14,
  '--type-body': 15,
  '--type-large': 16,
  '--type-title': 20,
  '--type-heading': 32,
  '--type-display': 40,
});

/**
 * Whether a font-size keeps to the scale: one of its tokens; a size relative to the text around
 * it with a step of the scale as its floor; a fluid size between two steps; or a figure larger
 * than the scale's largest step, which is a number to glance at rather than text to read.
 */
function onTheScale(value) {
  if (/^var\(--type-[a-z]+\)$/.test(value)) return true;
  if (/^max\(var\(--type-[a-z]+\), [\d.]+em\)$/.test(value)) return true;
  if (/^clamp\(var\(--type-[a-z]+\), [^,]+, var\(--type-[a-z]+\)\)$/.test(value)) return true;
  if (['0', 'inherit', '1em'].includes(value)) return true;
  // Inside a larger title or figure: a share of it, which stays well above the floor.
  if (/^0\.(5|55|68)em$/.test(value)) return true;
  const fluid = /^clamp\(([\d.]+)rem, [^,]+, ([\d.]+)rem\)$/.exec(value);
  if (fluid) return Number(fluid[1]) * 16 >= SCALE['--type-display'];
  const fixed = pixels(value);
  return fixed !== null && fixed > SCALE['--type-display'];
}

test('type keeps to one scale, and nothing people read is under 13 px', () => {
  const root = declared(':root');
  for (const [token, size] of Object.entries(SCALE)) {
    assert.equal(pixels(root.get(token) ?? ''), size, token);
  }
  // Only labels, badges and IDs, never sentences, sit under 13 px, and none under 12.5 px.
  for (const [token, size] of Object.entries(SCALE)) {
    if (token !== '--type-label') assert.equal(size >= 13, true, token);
  }
  // Body text is 15 px on a 24 px line, and a step larger on a phone on the same line; tables 14 on 20.
  assert.equal(declared('body').get('font'), 'var(--type-body) / var(--leading-body) var(--sans)');
  assert.equal(Math.round(15 * Number(root.get('--leading-body'))), 24);
  const phone = declared(':root', '@media (max-width: 860px)');
  assert.equal(pixels(phone.get('--type-body')), 16);
  assert.equal(Math.round(16 * Number(phone.get('--leading-body'))), 24);
  assert.equal(declared('.data-table').get('font-size'), 'var(--type-table)');
  assert.equal(Math.round(14 * Number(root.get('--leading-table'))), 20);
  // Every size in the stylesheet is on the scale. A board's label is set in points, for the paper
  // it is printed on, and so is what print does to a page.
  for (const rule of rules) {
    const size = rule.values.get('font-size');
    if (!size || rule.media === '@media print') continue;
    if (rule.selectors.every((selector) => selector.startsWith('.board-label'))) {
      assert.match(size, /^[\d.]+pt$/, rule.selectors.join());
      continue;
    }
    assert.equal(onTheScale(size), true, `${rule.selectors.join()} ${size}`);
  }
  // A mono ID is a share of the text around it, never under the label step.
  assert.equal(declared('.mono').get('font-size'), 'max(var(--type-label), 0.92em)');
  // Prose keeps to a readable line.
  assert.equal(root.get('--measure'), '68ch');
  assert.equal(declared('.page-lede').get('max-width'), 'var(--measure)');
});

test('labels are in sentence case, and sentences are not in the faintest ink', () => {
  // No label is set in capitals and spaced out. The customer site keeps capitals only for the
  // lettering drawn on a record sleeve, which is part of a picture.
  for (const rule of rules) {
    assert.notEqual(rule.values.get('text-transform'), 'uppercase', rule.selectors.join());
  }
  const site = readRules(readFileSync(new URL('../src/customer/assets/customer.css', import.meta.url), 'utf8'));
  for (const rule of site) {
    if (rule.values.get('text-transform') !== 'uppercase') continue;
    for (const selector of rule.selectors) assert.match(selector, /sleeve|hero-card-caption/, selector);
  }
  for (const rule of site) {
    const size = rule.values.get('font-size');
    if (!size || rule.selectors.some((selector) => /sleeve|hero-card-caption|cover-ring|initials/.test(selector))) {
      continue;
    }
    assert.equal(onTheScale(size), true, `${rule.selectors.join()} ${size}`);
  }
  // Notes, hints and help are sentences: they take --ink-2. --ink-3 is for metadata.
  for (const selector of ['.field-hint', '.stat-note', '.chart-empty', '.menu-note', '.console .card-sub']) {
    assert.equal(declared(selector).get('color'), 'var(--ink-2)', selector);
  }
  // And both secondary inks read on every ground they stand on, in both themes.
  const themes = {
    light: theme(declared(':root')),
    dark: theme(declared(':root'), declared(':root', '@media (prefers-color-scheme: dark)')),
  };
  for (const [name, colours] of Object.entries(themes)) {
    for (const text of ['--ink', '--ink-2', '--ink-3', '--accent', '--good', '--warn', '--bad', '--work']) {
      for (const ground of ['--paper', '--surface', '--well', '--grouped']) {
        const ratio = contrast(colours.get(text), colours.get(ground));
        assert.equal(ratio >= 4.5, true, `${text} on ${ground}, ${name}: ${ratio.toFixed(2)}:1`);
      }
    }
    for (const [text, wash] of [
      ['--accent', '--accent-wash'],
      ['--good', '--good-wash'],
      ['--warn', '--warn-wash'],
      ['--bad', '--bad-wash'],
      ['--work', '--work-wash'],
      ['--ink-2', '--well'],
    ]) {
      const ratio = contrast(colours.get(text), colours.get(wash));
      assert.equal(ratio >= 4.5, true, `${text} on ${wash}, ${name}: ${ratio.toFixed(2)}:1`);
    }
  }
});

test('what a dialog says about a failed request does not scroll away with its body', () => {
  // The body takes the room that is left and scrolls. The message keeps its own height
  // between the body and the buttons, up to a share of the window.
  assert.equal(declared('.dialog-body').get('overflow-y'), 'auto');
  assert.equal(declared('.dialog-body').get('min-height'), '0');
  assert.equal(declared('.dialog-error').get('flex'), 'none');
  assert.match(declared('.dialog-error').get('max-height') ?? '', /^\d+vh$/);
  assert.equal(declared('.dialog-error').get('overflow-y'), 'auto');
});

test('a state that asks for somebody has a look of its own, and motion is never needed to read one', () => {
  assert.equal(
    rules.some((rule) => rule.selectors.includes('.execution.is-act .execution-state')),
    true
  );
  assert.equal(declared('.execution.is-act .execution-state').get('background'), 'var(--accent-wash)');
  // With reduced motion the bar that waits for the server is not left standing part full.
  const still = '@media (prefers-reduced-motion: reduce)';
  assert.equal(declared('.meter.is-busy .meter-fill', still).get('width'), '100%');
});

test('the steps of an update keep their places from one phase to the next', () => {
  // Seven equal columns. A current step is heavier, not wider, and the last one is not pinned to the edge.
  assert.equal(declared('.step').get('flex'), '1 1 0');
  assert.equal(
    rules.some((rule) => rule.selectors.includes('.step.is-current') && rule.values.has('flex-grow')),
    false
  );
  assert.equal(declared('.step').has('transition'), false);
  assert.equal(declared('.step:last-child').has('text-align'), false);
  assert.equal(
    rules.some((rule) => rule.selectors.includes('.step:last-child .step-mark')),
    false
  );
  // The rule for the step that cannot be told, in both layouts of the steps.
  assert.equal(declared('.step.is-unknown .step-mark').get('border-style'), 'dashed');
});

test('colours mean what they mean inside the upload panel too', () => {
  // Rust is not for links in a panel, and a stage that is merely finished is ink.
  assert.equal(declared('.drop-pick').get('color'), 'var(--ink)');
  assert.equal(declared('.upload-stage.is-done').get('--stage'), 'var(--ink)');
  assert.equal(declared('.upload-stage.is-good').get('--stage'), 'var(--bar-good)');
});

test('what grows with the text is measured in text, not in pixels', () => {
  assert.equal(declared('.flash-row').get('grid-template-columns'), '7rem minmax(0, 0.9fr) minmax(0, 1.5fr)');
  assert.equal(
    declared('.flash-row', '@container flash (max-width: 34rem)').get('grid-template-columns'),
    'auto minmax(0, 1fr)'
  );
  assert.equal(
    declared('.flash-row', '@container flash (max-width: 16rem)').get('grid-template-columns'),
    'minmax(0, 1fr)'
  );
  assert.match(
    declared('.device-grid', '@container page (min-width: 64rem)').get('--device-columns'),
    /^minmax\(14\.5rem, 1\.5fr\) minmax\(8\.5rem, 0\.7fr\)/
  );
  assert.equal(declared('.upload-stage-mark').get('width'), '1.625rem');
  assert.equal(declared('.wizard-number').get('width'), '1.375rem');
  // The tab bar is never a strip that scrolls: what is not a tab is under More.
  assert.equal(declared('.nav', '@media (max-width: 860px)').has('overflow-x'), false);
  // A compact list of steps hides its words from the eye and not from a screen reader.
  assert.equal(declared('.steps.is-compact .step-state').has('display'), false);
  assert.equal(declared('.steps.is-compact .step-state').get('clip-path'), 'inset(50%)');
});

test('a small button keeps its size next to text that could take the room', () => {
  assert.equal(declared('.btn.is-icon').get('flex'), 'none');
});

test('what the keyboard moves to stays in view and shows whole', () => {
  // On a phone the top bar and the tab bar stand over the page: neither covers what the keyboard moves to.
  const phone = declared('html', '@media (max-width: 860px)');
  assert.match(phone.get('scroll-padding-top'), /var\(--topbar\)/);
  assert.match(phone.get('scroll-padding-bottom'), /var\(--tabbar\)/);
  // A dot list is clipped on the left only: a focus ring in it is not cut off on the other sides.
  assert.match(declared('.dotted').get('clip-path'), /^inset\(-\d+px -\d+px -\d+px 18px\)$/);
  // A tab's focus ring is drawn inside it, in the shape of its pill, where the edge of the screen cannot cut it off.
  assert.equal(declared('.nav-link:focus-visible', '@media (max-width: 860px)').get('outline-offset'), '-2px');
  assert.equal(
    declared('.nav-link:focus-visible', '@media (max-width: 860px)').get('border-radius'),
    'var(--radius-tab)'
  );
});

test('at larger text the masthead wraps rather than laying one thing over another', () => {
  assert.equal(declared('.masthead-inner').get('flex-wrap'), 'wrap');
  assert.equal(declared('.account').get('margin-left'), 'auto');
});

test('what cannot be used is still readable, and looks the same on every kind of button', () => {
  const held = declared('.btn:disabled');
  assert.equal(held.get('color'), 'var(--ink-3)');
  assert.equal(held.get('background'), 'var(--well)');
  assert.equal(held.has('opacity'), false);
  assert.equal(
    rules.some((rule) => rule.selectors.includes('.btn[aria-disabled="true"]')),
    true
  );
  // After the looks that it has to win over, at the same specificity.
  assert.equal(css.indexOf('.btn.is-danger {') < css.indexOf('.btn:disabled'), true);
});

test('with forced colours the current section is still marked, and the steps still connect', () => {
  const forced = '@media (forced-colors: active)';
  assert.equal(declared('.nav .nav-link[aria-current="page"]', forced).get('outline'), '2px solid Highlight');
  assert.equal(declared('.nav-more-toggle.is-current', forced).get('outline'), '2px solid Highlight');
  assert.equal(declared('.step::before', forced).get('background'), 'CanvasText');
  assert.equal(declared('.step.is-done .step-mark .icon', forced).get('color'), 'Canvas');
  // The icon on a filled mark goes with the fill, and what is drawn as a background stays there.
  assert.equal(declared('.step.is-current .step-mark .icon', forced).get('color'), 'HighlightText');
  assert.equal(declared('.step.is-on-return::after', forced).get('background'), 'CanvasText');
  assert.equal(declared('.station::before', forced).get('background'), 'CanvasText');
});

test('layouts that change with the width agree on where they change', () => {
  // The steps stand in a column up to where the rail takes over from the bar.
  assert.equal(declared('.steps', '@media (max-width: 860px)').get('grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(declared('.step.has-progress::before', '@media (min-width: 861px)').has('background'), true);
  // Next to the rail the bar is hidden from the eye, not from a screen reader.
  assert.equal(declared('.execution-state .meter', '@media (min-width: 861px)').has('display'), false);
  // The tools of a page take a row of their own on every page, or on none.
  assert.equal(declared('.page-tools', '@media (max-width: 1100px)').get('flex'), '1 1 100%');
  // A dialog hangs from the same line at every step, also on a phone.
  assert.equal(declared('.dialog', '@media (max-width: 700px)').has('margin-top'), false);
  // In a window that low the whole dialog scrolls.
  assert.equal(declared('.dialog', '@media (max-height: 480px)').get('overflow-y'), 'auto');
});

test('no file of the site contains an e-mail address', () => {
  for (const [name, text] of [...sources, ['index.html', page], [styles[0], css]]) {
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, name);
  }
});

test('an update keeps no empty band for the download figure, and a headline is not hyphenated', () => {
  const stylesheet = readFileSync(new URL('../src/site/assets/app.css', import.meta.url), 'utf8');
  const rule = (selector) =>
    new RegExp(`${selector.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}[^{}]*\\{[^}]*\\}`).exec(stylesheet)?.[0] ?? '';
  // No band is kept for a download figure: once the percentage is gone the words stand at the top, whatever the phase.
  assert.doesNotMatch(stylesheet, /\.execution[^{}]*\.execution-state[^{}]*\{[^}]*min-height/);
  assert.match(rule('.execution-state'), /align-items: start/);
  // At 360 px it broke as "in-stalled".
  assert.doesNotMatch(rule('.calm-title'), /hyphens/);
});

test("on a 320 px phone the Apps page's download button wraps inside its card", () => {
  // Its column took the width of "Download cranium-android-0.4.0.apk" on one line (305 px) in a card of 256, and the
  // whole page scrolled sideways.
  assert.equal(declared('.app-latest-text').get('grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(declared('.app-actions .btn').get('white-space'), 'normal');
  assert.equal(declared('.app-actions .btn').get('overflow-wrap'), 'anywhere');
});

test("a fact's value with no space in it breaks inside its card", () => {
  // On Account at 320 px "manager@preview.invalid" ran 48 px out of its cell, and the page scrolled sideways; a
  // longer address does at 390 px.
  assert.equal(declared('.fact dd').get('overflow-wrap'), 'anywhere');
  // And a badge in one ("Not a registered release" on a board's page was 334 px wide at 320).
  assert.equal(declared('.fact dd .badge').get('white-space'), 'normal');
  assert.equal(declared('.fact dd .badge').get('max-width'), '100%');
});

test('a percentage and the name of a slot stay in one piece', () => {
  const stylesheet = readFileSync(new URL('../src/site/assets/app.css', import.meta.url), 'utf8');
  // In a narrow column of the overview it broke as "40" and "%" on two lines.
  assert.match(stylesheet, /(?:^|\n)\.status-value \{[^}]*white-space: nowrap/);
  // On a board's page at 360 px it broke as "Secondar" and "y slot".
  assert.match(stylesheet, /(?:^|\n)\.flash-name \{[^}]*white-space: nowrap/);
});

test('the place of an arrow is set for the row it belongs to', () => {
  const stylesheet = readFileSync(new URL('../src/site/assets/app.css', import.meta.url), 'utf8');
  // Moved into the second column of a board's update history, it put the status into the
  // width of an arrow, one letter to a line.
  assert.doesNotMatch(stylesheet, /(?:^|\n)\s*\.row-chevron \{[^}]*grid-(?:column|row)/);
  assert.match(stylesheet, /\.deployment-row > \.row-chevron \{[^}]*grid-column: 2/);
  assert.match(stylesheet, /\.rows > \.history-row \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto 18px/);
});

test('Leaflet is the pinned 1.9.4 of its npm package, with its licence, fetched by the map alone', () => {
  // The digests of the files of leaflet@1.9.4 (registry.npmjs.org, integrity sha512-nxS1ynzJ…FA74PA==).
  for (const [name, digest] of Object.entries(VENDORED)) {
    const bytes = readFileSync(new URL(`assets/${name}`, SITE));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, name);
  }
  assert.match(read('assets/leaflet.js'), /^\/\* @preserve\n \* Leaflet 1\.9\.4,/);
  // As the package has it, with CRLF line ends.
  assert.match(
    read('assets/leaflet-license.txt'),
    /^BSD 2-Clause License\r?\n\r?\nCopyright \(c\) 2010-2023, Volodymyr Agafonkin/
  );
  // The map's script fetches it from beside itself, from this site, and no other script names it.
  const map = code(sources.get('map.js'));
  assert.match(map, /new URL\('leaflet\.js', import\.meta\.url\)/);
  assert.match(map, /new URL\('leaflet\.css', import\.meta\.url\)/);
  for (const [name, source] of sources) {
    if (name !== 'map.js') assert.equal(/leaflet\.(?:js|css)/.test(code(source)), false, name);
  }
  // Nothing is handed to Leaflet as markup: popups are elements, and its own credit line is off.
  assert.match(map, /attributionControl: false/);
  assert.doesNotMatch(map, /bindTooltip|setContent\(['`"]|bindPopup\(['`"]/);
  assert.equal(/<a\s/.test(map), false);
  // The tiles are OpenStreetMap's, as the policy names them, asked for with the page's origin as Referer.
  assert.match(map, /referrerPolicy: 'strict-origin-when-cross-origin'/);
});

test('tokens v2: the new names hold the values, the older names are their aliases, and card edges show in the dark', () => {
  const root = declared(':root');
  for (const name of [
    '--canvas',
    '--surface',
    '--sunken',
    '--border',
    '--border-strong',
    '--accent-soft',
    '--good-soft',
    '--warn-soft',
    '--bad-soft',
    '--info',
    '--info-soft',
    '--idle',
    '--idle-soft',
  ]) {
    assert.match(root.get(name) ?? '', /^#[0-9a-f]{6}$/, name);
  }
  // The older names stand for the new ones, for every scope that sets colours (the ink panels too).
  const aliases = {
    '--grouped': '--canvas',
    '--line': '--border',
    '--line-field': '--border-strong',
    '--accent-wash': '--accent-soft',
    '--good-wash': '--good-soft',
    '--warn-wash': '--warn-soft',
    '--bad-wash': '--bad-soft',
    '--work': '--info',
    '--work-wash': '--info-soft',
    '--radius': '--radius-control',
    '--radius-small': '--radius-control',
    '--radius-group': '--radius-card',
  };
  for (const scope of [':root', '.on-ink']) {
    for (const [old, now] of Object.entries(aliases)) {
      assert.equal(declared(scope).get(old), `var(${now})`, `${old} in ${scope}`);
    }
  }
  // One radius set and one spacing scale (the design audit: 6 · 10 · 14 · pill; 4 to 48 px).
  assert.deepEqual(
    ['--radius-control', '--radius-tile', '--radius-card', '--radius-pill'].map((name) => root.get(name)),
    ['6px', '10px', '14px', '999px']
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((step) => root.get(`--space-${step}`)),
    ['4px', '8px', '12px', '16px', '24px', '32px', '48px']
  );
  // Every radius is a token, or a shape of its own: a meter's 1-4 px ends, a circle, a printed label in mm.
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, value] of plain.matchAll(/border(?:-[a-z-]+)?-radius:\s*([^;]+);/g)) {
    for (const part of value.trim().split(/\s+/)) {
      assert.match(part, /^(?:0|[1-4]px|50%|2mm|inherit|var\(--radius(?:-[a-z]+)?\))$/, `border-radius: ${value}`);
    }
  }
  // One breakpoint set.
  const widths = new Set(
    [...plain.matchAll(/@media[^{]*\((?:max|min)-width: (\d+)px\)/g)].map((match) => Number(match[1]))
  );
  assert.deepEqual(
    [...widths].sort((a, b) => a - b),
    [380, 460, 461, 560, 700, 701, 860, 861, 1100, 1101]
  );
  // A card is lifted by elevation 1: its edge, which in the dark theme stands out from the page by 1.5:1 or more.
  assert.equal(declared('.console .card-body').get('box-shadow'), 'var(--elevation-1)');
  assert.match(root.get('--elevation-1'), /^0 0 0 1px var\(--border\)/);
  const dark = theme(declared(':root'), declared(':root', '@media (prefers-color-scheme: dark)'));
  assert.equal(contrast(dark.get('--border'), dark.get('--canvas')) >= 1.5, true, 'the edge of a card, dark');
  const light = theme(declared(':root'));
  assert.equal(contrast(light.get('--border'), light.get('--canvas')) >= 1.25, true, 'the edge of a card, light');
  // An input's edge is a mark, 3:1 or better, in both themes.
  for (const colours of [light, dark]) {
    assert.equal(contrast(colours.get('--border-strong'), colours.get('--surface')) >= 3, true);
  }
});

test('shared components: one ui-* name per piece, the older name its alias, the views writing both', () => {
  // Every older name stands with its ui-* name in the rules that style the piece on its own.
  const aliases = {
    '.page-head': '.ui-page-head',
    '.page-title': '.ui-page-title',
    '.page-lede': '.ui-page-lede',
    '.page-tools': '.ui-page-tools',
    '.console .card-body': '.console .ui-card-body',
    '.stat': '.ui-stat',
    '.data-table': '.ui-table',
    '.filter-bar': '.ui-filter-bar',
    '.btn': '.ui-btn',
    '.btn.is-primary': '.ui-btn.is-primary',
    '.btn:disabled': '.ui-btn:disabled',
    '.badge': '.ui-badge',
    '.badge.is-bad': '.ui-badge.is-bad',
    '.meter': '.ui-meter',
    '.meter-fill': '.ui-meter-fill',
    '.empty': '.ui-empty',
    '.notice': '.ui-notice',
    '.toast': '.ui-toast',
    '.toasts': '.ui-toasts',
    '.dialog': '.ui-dialog',
    '.dialog-foot': '.ui-dialog-foot',
  };
  for (const [old, now] of Object.entries(aliases)) {
    const with_ = rules.filter((rule) => rule.selectors.includes(old));
    assert.ok(with_.length > 0, old);
    assert.ok(
      with_.some((rule) => rule.selectors.includes(now)),
      `${old} and ${now} in one rule`
    );
    assert.deepEqual(declared(now), declared(old), `${now} reads as ${old}`);
  }
  // Pieces that are new have rules of their own.
  for (const piece of ['.ui-card-title', '.ui-table-wrap', '.ui-board', '.ui-steps', '.ui-step', '.ui-error']) {
    assert.ok(declared(piece).size > 0, piece);
  }
  // A board is its label first, its ID second: smaller, quieter, and never under 13 px.
  assert.equal(css.indexOf('.ui-board-label {') < css.indexOf('.ui-board-id {'), true);
  assert.equal(declared('.ui-board-id').get('font-size'), 'var(--type-small)');
  // Badges are read as words: 13 px, not the label step.
  assert.equal(declared(':where(.console) .ui-badge').get('font-size'), 'var(--type-small)');
  // Buttons are a finger's height on a phone; the focus ring follows a button's corner.
  assert.equal(
    declared(':where(.console) .ui-btn:not(.is-small)', '@media (max-width: 860px)').get('min-height'),
    'var(--tap)'
  );
  assert.equal(declared('.ui-btn:focus-visible').get('border-radius'), 'var(--radius-control)');
  assert.equal(declared('.ui-btn:focus-visible').get('outline'), '2px solid var(--accent)');
  // A table scrolls sideways in its own frame, and on a phone a stacked one names each cell's column.
  assert.equal(declared('.ui-table-wrap').get('overflow-x'), 'auto');
  assert.equal(
    declared('.ui-table.is-stacked td[data-label]::before', '@media (max-width: 560px)').get('content'),
    'attr(data-label)'
  );
  // Dialogs and cards share the corners of the radius set; the dialog's scrim dims the page in both themes.
  assert.equal(declared(':where(.console) .ui-dialog').get('border-radius'), 'var(--radius-card)');
  assert.equal(declared(':where(.console) .ui-dialog::backdrop').get('background'), 'var(--scrim)');
  // Motion: the toast's rise stops with reduced motion, as everything does.
  assert.match(declared(':where(.console) .ui-toast').get('animation'), /^rise /);
  const still = rules.find(
    (rule) => rule.media === '@media (prefers-reduced-motion: reduce)' && rule.selectors.includes('*')
  );
  assert.equal(still.values.get('animation'), 'none !important');

  // The views write the ui-* name with the older one.
  const views = readFileSync(new URL('assets/views.js', SITE), 'utf8');
  for (const pair of [
    "'ui-page-head page-head'",
    "'ui-page-title page-title'",
    '`ui-card card ',
    "'ui-card-body card-body'",
    "'ui-card-title eyebrow'",
    "'ui-stat stat'",
    "'ui-meter meter'",
    "'ui-empty empty'",
    "'ui-loading loading'",
    '`ui-notice notice is-',
    '`ui-badge badge is-',
    '`ui-btn btn ',
    "'ui-dialog-foot dialog-foot'",
    "'ui-toast-body toast-body'",
  ]) {
    assert.ok(views.includes(pair), pair);
  }
  // And no page writes an older name alone.
  for (const name of scripts) {
    const text = readFileSync(new URL(`assets/${name}`, SITE), 'utf8');
    assert.equal(/class(?:Name)?:?\s*=?\s*['`](?:btn|badge|card|dialog|toast)[ '`]/.test(text), false, name);
  }
});

test('shared components: their words read in both themes', () => {
  const themes = {
    light: theme(declared(':root')),
    dark: theme(declared(':root'), declared(':root', '@media (prefers-color-scheme: dark)')),
  };
  for (const [name, colours] of Object.entries(themes)) {
    const pairs = [
      // [lettering, ground, at least]
      ['--ink', '--good-soft', 4.5], // a badge's word on its tone
      ['--ink', '--warn-soft', 4.5],
      ['--ink', '--bad-soft', 4.5], // a badge, and the error state
      ['--ink', '--info-soft', 4.5],
      ['--ink', '--accent-soft', 4.5],
      ['--ink-2', '--surface', 4.5], // a board's ID, a step's text, a stat's label
      ['--ink-2', '--sunken', 4.5], // a row under the pointer
      ['--on-accent', '--accent', 4.5], // the current step's number
      ['--surface', '--ink', 4.5], // a finished step's mark
      ['--on-bad-fill', '--bad-fill', 4.5], // a failed step's mark
      ['--bad', '--bad-soft', 3], // the error's icon
      ['--line-mark', '--surface', 3], // a step's ring and the line between steps
      ['--bar-live', '--info-soft', 3], // a meter's fill on its track
    ];
    for (const [text, ground, least] of pairs) {
      const ratio = contrast(colours.get(text), colours.get(ground));
      assert.equal(ratio >= least, true, `${name}: ${text} on ${ground} is ${ratio.toFixed(2)}`);
    }
  }
});
