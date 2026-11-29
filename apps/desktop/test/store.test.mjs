// The bundle store: the built-in copy, an update from a stand-in console, the current and previous
// bundles, the two-starts rule, and files that do not check out.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { makeBundle } from '../../../cloud/web/src/bundle.mjs';
import { createBundleStore, isNewerConsole } from '../src/lib/store.mjs';

const CONSOLE = 'https://console.test';

function bundleOf(label, extra = {}, version = '2.4.1') {
  const files = [
    { path: 'index.html', bytes: Buffer.from(`<!doctype html><title>${label}</title>`) },
    { path: 'admin/index.html', bytes: Buffer.from(`<!doctype html><title>${label} console</title>`) },
    { path: 'assets/0123456789ab/core.js', bytes: Buffer.from(`export const label = '${label}';`) },
    { path: 'assets/0123456789ab/shared.js', bytes: Buffer.from('export const same = 1;') },
  ];
  const { manifest, objects } = makeBundle(files, { version, commit: null, builtAt: null });
  return { manifest: { ...manifest, ...extra }, objects };
}

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'cranium-desktop-'));
  // Best-effort: on Windows a file may still be held for a moment (by the antivirus), and that is no failure.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}));
  return root;
}

async function writeBuiltIn(dir, bundle) {
  await mkdir(join(dir, 'files'), { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(bundle.manifest));
  for (const [sha, { bytes }] of bundle.objects) await writeFile(join(dir, 'files', sha), bytes);
}

/** A console that serves one bundle, and counts what it was asked. */
function consoleServing(bundle, { corrupt = null } = {}) {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    const ok = (bytes) => new Response(bytes, { status: 200 });
    if (url === `${CONSOLE}/app/manifest.json`) return ok(JSON.stringify(bundle.manifest));
    const sha = url.startsWith(`${CONSOLE}/app/files/`) ? url.slice(`${CONSOLE}/app/files/`.length) : null;
    const object = sha ? bundle.objects.get(sha) : null;
    if (!object) return new Response('no', { status: 404 });
    return ok(sha === corrupt ? Buffer.from('not it') : object.bytes);
  };
  return { fetch, asked };
}

test('a first start shows the built-in copy; an update takes the console\'s, which the next start shows', async (t) => {
  const root = await folder(t);
  const builtIn = join(root, 'built-in');
  const first = bundleOf('built in');
  await writeBuiltIn(builtIn, first);
  const second = bundleOf('from the console');
  const { fetch, asked } = consoleServing(second);
  const store = createBundleStore({ root: join(root, 'store'), builtIn, fetch });

  const launched = await store.launch();
  assert.equal(launched.source, 'built-in');
  assert.equal(launched.manifest.id, first.manifest.id);
  assert.match((await store.read(launched, 'index.html')).bytes.toString(), /built in/);
  assert.equal(await store.read(launched, 'nothing.js'), null);

  const result = await store.update(CONSOLE);
  assert.deepEqual(result, { status: 'new', id: second.manifest.id, console: '2.4.1' });
  // Four distinct files, each fetched once, by its SHA-256.
  assert.equal(asked.filter((url) => url.includes('/app/files/')).length, 4);
  assert.deepEqual(await store.update(CONSOLE), { status: 'same' });

  const next = await store.launch();
  assert.equal(next.source, 'downloaded');
  assert.equal(next.manifest.id, second.manifest.id);
  assert.match((await store.read(next, 'admin/index.html')).bytes.toString(), /from the console console/);
});

test('a file that is not what the manifest says keeps the bundle out, and nothing changes', async (t) => {
  const root = await folder(t);
  const bundle = bundleOf('corrupt');
  const [corrupt] = bundle.objects.keys();
  const store = createBundleStore({ root, builtIn: null, fetch: consoleServing(bundle, { corrupt }).fetch });
  assert.deepEqual(await store.update(CONSOLE), { status: 'failed' });
  assert.equal(await store.launch(), null);
  assert.equal((await readdir(root)).includes('current.json'), false);
});

test('a bundle that needs a newer bridge is not taken, and the app says it needs an update', async (t) => {
  const root = await folder(t);
  const bundle = bundleOf('newer');
  const newer = { ...bundle.manifest, bridge: 2 };
  const { bundleId } = await import('../src/lib/manifest.mjs');
  newer.id = bundleId(newer);
  const store = createBundleStore({ root, builtIn: null, fetch: consoleServing({ ...bundle, manifest: newer }).fetch });
  assert.deepEqual(await store.update(CONSOLE), { status: 'needsNewerApp' });
  assert.equal(store.needsNewerApp, true);
});

test('a bundle that never said app.ready is marked bad after two starts, and the previous one is shown', async (t) => {
  const root = await folder(t);
  const good = bundleOf('good');
  const broken = bundleOf('never ready');
  const store = createBundleStore({ root, builtIn: null, fetch: consoleServing(good).fetch });
  await store.update(CONSOLE);
  const launched = await store.launch();
  await store.ready(launched.manifest.id);

  const later = createBundleStore({ root, builtIn: null, fetch: consoleServing(broken).fetch });
  assert.equal((await later.update(CONSOLE)).status, 'new');
  assert.equal((await later.launch()).manifest.id, broken.manifest.id);
  assert.equal((await later.launch()).manifest.id, broken.manifest.id);
  // The third start: it has had two, without a word from its pages.
  const third = await later.launch();
  assert.equal(third.manifest.id, good.manifest.id);
  const state = JSON.parse(await readFile(join(root, 'state.json'), 'utf8'));
  assert.deepEqual(state.bad, [broken.manifest.id]);
  // And it is never fetched again.
  assert.deepEqual(await later.update(CONSOLE), { status: 'same' });
});

test('a file changed on disk is not served, and that bundle is not shown again', async (t) => {
  const root = await folder(t);
  const bundle = bundleOf('changed');
  const store = createBundleStore({ root, builtIn: null, fetch: consoleServing(bundle).fetch });
  await store.update(CONSOLE);
  const launched = await store.launch();
  const file = launched.manifest.files.find((entry) => entry.path === 'index.html');
  await writeFile(join(root, 'objects', file.sha256), 'something else');
  assert.equal(await store.read(launched, 'index.html'), null);
  assert.equal(await store.launch(), null);
});

test('files neither manifest names are deleted after an update', async (t) => {
  const root = await folder(t);
  const store = createBundleStore({ root, builtIn: null, fetch: consoleServing(bundleOf('one')).fetch });
  await store.update(CONSOLE);
  const two = createBundleStore({ root, builtIn: null, fetch: consoleServing(bundleOf('two')).fetch });
  await two.update(CONSOLE);
  const three = createBundleStore({ root, builtIn: null, fetch: consoleServing(bundleOf('three')).fetch });
  await three.update(CONSOLE);
  // 'three' and 'two' (previous) share shared.js: 3 + 3 + 1 shared = 7 objects, none of 'one'.
  assert.equal((await readdir(join(root, 'objects'))).length, 7);
});

test('the bundle on screen keeps its files through two updates in one run (#331)', async (t) => {
  const root = await folder(t);
  const state = { bundle: bundleOf('A') };
  const fetch = (url) => consoleServing(state.bundle).fetch(url);
  const store = createBundleStore({ root, builtIn: null, fetch });
  await store.update(CONSOLE);
  const launched = await store.launch(); // A, downloaded, on screen
  assert.equal(launched.source, 'downloaded');
  state.bundle = bundleOf('B');
  await store.update(CONSOLE, { keeping: launched }); // the console deploys B
  state.bundle = bundleOf('C');
  await store.update(CONSOLE, { keeping: launched }); // and C, while the window still shows A
  // The window opens Admin mode (/admin) from the bundle it launched with.
  const page = await store.read(launched, 'admin/index.html');
  assert.notEqual(page, null, "the running bundle's admin page was deleted: /admin answers 404");
  assert.match(page.bytes.toString(), /A console/);
  // After Reload the window shows C; A is no longer on screen, and the next update lets it go.
  const reloaded = await store.launch();
  state.bundle = bundleOf('D');
  await store.update(CONSOLE, { keeping: reloaded });
  assert.equal(await store.read(launched, 'admin/index.html'), null);
  assert.notEqual(await store.read(reloaded, 'admin/index.html'), null);
});

test('an update() that joins one under way still keeps the bundle it was given (#331)', async (t) => {
  const root = await folder(t);
  const bundles = { A: bundleOf('A'), B: bundleOf('B'), C: bundleOf('C') };
  let serving = bundles.A;
  let hold = null;
  const fetch = async (url) => {
    if (hold && url.includes('/app/files/')) await hold;
    return consoleServing(serving).fetch(url);
  };
  const store = createBundleStore({ root, builtIn: null, fetch });
  await store.update(CONSOLE);
  const a = await store.launch(); // A
  serving = bundles.B;
  await store.update(CONSOLE, { keeping: a }); // current B, previous A
  const b = await store.launch(); // the window shows B
  // C is being fetched, for the window showing B ...
  serving = bundles.C;
  let release;
  hold = new Promise((resolve) => (release = resolve));
  const first = store.update(CONSOLE, { keeping: b });
  // ... when Reload falls back to A (launch() passes over a current bundle that is bad), and the next look
  // for pages asks to keep A: it joins the update under way.
  const second = store.update(CONSOLE, { keeping: a });
  assert.equal(first, second, 'one update at a time');
  release();
  await Promise.all([first, second]);
  // After C: current C, previous B, so only keeping holds A, which the window shows.
  assert.notEqual(await store.read(b, 'admin/index.html'), null, "the first caller's bundle (B) is kept");
  assert.notEqual(await store.read(a, 'admin/index.html'), null, "the second caller's bundle (A), on screen, is kept");
});

test('keeping read when the files are deleted: a Reload during the update is the bundle kept (#331)', async (t) => {
  const root = await folder(t);
  let serving = bundleOf('A');
  let hold = null;
  const fetch = async (url) => {
    if (hold && url.includes('/app/files/')) await hold;
    return consoleServing(serving).fetch(url);
  };
  const store = createBundleStore({ root, builtIn: null, fetch });
  await store.update(CONSOLE);
  let launched = await store.launch(); // A
  serving = bundleOf('B');
  await store.update(CONSOLE, { keeping: () => launched }); // current B, previous A
  const a = launched;
  launched = await store.launch(); // B on screen
  serving = bundleOf('C');
  let release;
  hold = new Promise((resolve) => (release = resolve));
  const running = store.update(CONSOLE, { keeping: () => launched });
  launched = a; // a Reload while C is fetched shows A (as when B is marked bad); read at the call, B would be kept
  release();
  await running;
  assert.notEqual(await store.read(a, 'admin/index.html'), null, 'the bundle on screen when the files went is kept');
});

test('a Reload still checking the previous bundle when an update drops it gets its files kept (#331)', async (t) => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const root = await folder(t);
  let serving = bundleOf('A');
  let hold = null;
  const fetch = async (url) => {
    if (hold && url.includes('/app/files/')) await hold;
    return consoleServing(serving).fetch(url);
  };
  const store = createBundleStore({ root, builtIn: null, fetch });
  await store.update(CONSOLE);
  let launched = await store.launch(); // A, and its pages started
  const a = launched;
  await store.ready(a.manifest.id);
  serving = bundleOf('B');
  await store.update(CONSOLE, { keeping: () => launched }); // current B, previous A
  launched = await store.launch();
  await store.launch(); // B started twice without app.ready: the next launch() passes over it, to A
  serving = bundleOf('C');
  let release;
  hold = new Promise((resolve) => (release = resolve));
  const running = store.update(CONSOLE, { keeping: () => launched });
  // Reload: launch() checks A and is writing state.json (A's start) when C's files arrive and A is dropped.
  const writeFile = fs.writeFile;
  let atState;
  const reached = new Promise((resolve) => (atState = resolve));
  let go;
  const held = new Promise((resolve) => (go = resolve));
  fs.writeFile = async (path, ...rest) => {
    if (String(path).includes('state.json')) {
      atState();
      await held;
    }
    return writeFile(path, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.writeFile = writeFile;
    syncBuiltinESMExports();
  });
  const reload = store.launch().then((next) => (launched = next));
  await reached;
  release();
  await new Promise((resolve) => setTimeout(resolve, 200)); // the update renames, writes current.json and deletes
  go();
  await Promise.all([reload, running]);
  assert.equal(launched.manifest.id, a.manifest.id, 'Reload shows A');
  assert.notEqual(await store.read(launched, 'admin/index.html'), null, 'the bundle Reload shows lost its files: /admin answers 404');
});

test('built-in pages of a newer console win over an older download; a newer, equal or unversioned one still wins', async (t) => {
  const root = await folder(t);
  const builtIn = join(root, 'built-in');
  await writeBuiltIn(builtIn, bundleOf('built in', {}, '2.27.0'));
  const older = bundleOf('older console', {}, '2.25.5');
  const served = consoleServing(older);
  const store = createBundleStore({ root: join(root, 'store'), builtIn, fetch: served.fetch });
  // Nothing older than the app's own pages is fetched.
  assert.deepEqual(await store.update(CONSOLE), { status: 'same' });
  assert.equal(served.asked.filter((url) => url.includes('/app/files/')).length, 0);
  assert.equal((await store.launch()).source, 'built-in');

  // An older download kept from before the app was updated gives way too, and its starts are not counted.
  const kept = join(root, 'kept');
  const before = createBundleStore({ root: kept, builtIn: null, fetch: consoleServing(older).fetch });
  assert.equal((await before.update(CONSOLE)).status, 'new');
  const after = createBundleStore({ root: kept, builtIn, fetch: consoleServing(older).fetch });
  // Two starts of the built-in pages with no app.ready: the download is shown again.
  assert.equal((await after.launch()).source, 'built-in');
  assert.equal((await after.launch()).source, 'built-in');
  assert.equal((await after.launch()).source, 'downloaded');
  assert.equal((await after.launch()).source, 'downloaded');

  // Built-in pages that said app.ready keep winning.
  const keptGood = join(root, 'kept-good');
  const earlier = createBundleStore({ root: keptGood, builtIn: null, fetch: consoleServing(older).fetch });
  await earlier.update(CONSOLE);
  const good = createBundleStore({ root: keptGood, builtIn, fetch: consoleServing(older).fetch });
  const shown = await good.launch();
  assert.equal(shown.source, 'built-in');
  await good.ready(shown.manifest.id);
  for (let i = 0; i < 3; i += 1) assert.equal((await good.launch()).source, 'built-in');

  for (const [deployed, label] of [
    ['2.27.1', 'newer'],
    ['2.27.0', 'equal'],
    [null, 'unversioned'],
  ]) {
    const place = join(root, label);
    const fresh = bundleOf(label, {}, deployed);
    const other = createBundleStore({ root: place, builtIn, fetch: consoleServing(fresh).fetch });
    assert.equal((await other.update(CONSOLE)).status, 'new', label);
    assert.equal((await other.launch()).manifest.id, fresh.manifest.id, label);
  }
  assert.equal(isNewerConsole('2.10.0', '2.9.9'), true);
  assert.equal(isNewerConsole('2.25.5', '2.27.0'), false);
  assert.equal(isNewerConsole('2.27.0', null), false);
});
