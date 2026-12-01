/**
 * The fold (views.js fold): a list under a heading that names it and its count, opened and shut from the heading,
 * with the reader's choice kept by the browser. Drawn by the very views.js the browser loads, into the stand-in
 * document of page.mjs. There a <details> has no "open" property tied to its attribute, so the attribute is what
 * is read, as the browser's own stylesheet does.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { VIEWS, all, createDocument, one, textOf } from './page.mjs';

const views = await import(VIEWS);
const { fold, h } = views;
globalThis.document = createDocument();

const KEY = 'cranium.fold';

/** Draw into a new box on the page, or again into one already drawn. */
function drawn(node, box = null) {
  const into = box ?? document.body.appendChild(document.createElement('div'));
  views.render(into, node);
  return into;
}

const items = (...words) =>
  h(
    'ul',
    { class: 'rows' },
    words.map((word) => h('li', { key: word }, word))
  );

const isOpen = (details) => details.hasAttribute('open');

// What the browser does when the reader presses the heading: it takes the attribute away, or gives it, and says so.
function shut(details) {
  details.removeAttribute('open');
  details.dispatchEvent({ type: 'toggle' });
}

function reopen(details) {
  details.setAttribute('open', '');
  details.dispatchEvent({ type: 'toggle' });
}

/** The browser's localStorage, kept in a Map, until the test ends. */
function storage(t) {
  const kept = new Map();
  keeping(t, {
    value: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => kept.set(key, String(value)),
      removeItem: (key) => kept.delete(key),
    },
  });
  return kept;
}

/** localStorage as the test describes it, until the test ends. */
function keeping(t, property) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...property });
  t.after(() => {
    delete globalThis.localStorage;
  });
}

test('a fold stands open unless told otherwise, under a heading that names its list and the count', (t) => {
  keeping(t, { value: undefined });
  const box = drawn(
    h(
      'div',
      { class: 'page' },
      fold({ page: 'firmware', list: 'deployments', title: 'Deployments', count: 7 }, items('one', 'two')),
      fold({ page: 'firmware', list: 'upload', title: 'Upload, verify, deploy', open: false }, items('one')),
      fold({ page: 'apps', list: 'older', title: 'Older versions', count: '50+', className: 'app-older' }, items('a')),
      fold({ page: 'deployments', list: 'every', title: 'Every update', count: 0 }, items())
    )
  );
  const [deployments, upload, older, every] = all(box, 'details.ui-fold');
  assert.deepEqual([deployments, upload, older, every].map(isOpen), [true, false, true, true]);
  assert.deepEqual(
    all(box, 'summary.ui-fold-head').map((summary) => textOf(summary)),
    ['Deployments (7)', 'Upload, verify, deploy', 'Older versions (50+)', 'Every update (0)']
  );
  // The name and the count are pieces of their own, so the count can be quieter; without one there is no count.
  assert.equal(textOf(one(deployments, 'span.ui-fold-title')), 'Deployments');
  assert.equal(one(deployments, 'span.ui-fold-count').textContent, ' (7)');
  assert.equal(all(upload, 'span.ui-fold-count').length, 0);
  // Its own classes stand beside ui-fold.
  assert.equal(older.getAttribute('class'), 'ui-fold app-older');
  assert.equal(deployments.getAttribute('class'), 'ui-fold');
  // The heading comes first, so that the keyboard reaches it before the list: Enter or Space opens and shuts it.
  for (const details of [deployments, upload, older, every]) {
    assert.deepEqual(
      details.children.map((child) => child.localName),
      ['summary', 'ul']
    );
  }
});

test("the reader's choice is kept for the next visit, and only while it differs from how the list stands by default", (t) => {
  const kept = storage(t);
  const deployments = () =>
    fold({ page: 'firmware', list: 'deployments', title: 'Deployments', count: 2 }, items('one', 'two'));
  let details = one(drawn(deployments()), 'details.ui-fold');
  assert.equal(kept.size, 0, 'nothing is kept until the reader chooses');
  shut(details);
  assert.deepEqual([...kept], [[`${KEY}.firmware.deployments`, 'shut']]);
  // A new visit: a page of its own, which draws the list as the reader left it.
  details = one(drawn(deployments()), 'details.ui-fold');
  assert.equal(isOpen(details), false);
  // Opened again, it is back at how it stands by default, and nothing is kept.
  reopen(details);
  assert.equal(kept.size, 0);
  assert.equal(isOpen(one(drawn(deployments()), 'details.ui-fold')), true);

  // A list that stands shut by default: opening it is kept, and shutting it again forgets it.
  const upload = () => fold({ page: 'firmware', list: 'upload', title: 'Upload', open: false }, items('one'));
  details = one(drawn(upload()), 'details.ui-fold');
  reopen(details);
  assert.deepEqual([...kept], [[`${KEY}.firmware.upload`, 'open']]);
  assert.equal(isOpen(one(drawn(upload()), 'details.ui-fold')), true);
  shut(details);
  assert.equal(kept.size, 0);
  // Whatever else a browser holds under the name is no choice: the list stands as it does by default.
  kept.set(`${KEY}.firmware.upload`, 'sideways');
  assert.equal(isOpen(one(drawn(upload()), 'details.ui-fold')), false);
  kept.set(`${KEY}.firmware.deployments`, 'sideways');
  assert.equal(isOpen(one(drawn(deployments()), 'details.ui-fold')), true);
});

test('drawn again into the same page, the folds keep what the reader did, whether the browser keeps it or not', (t) => {
  for (const keeps of [true, false]) {
    if (keeps) storage(t);
    else keeping(t, { value: undefined });
    const page = (count, { withPi = true } = {}) =>
      h(
        'div',
        { class: 'page' },
        withPi ? fold({ page: 'firmware', list: 'pi', title: 'Raspberry Pi', count }, items('pi')) : null,
        fold({ page: 'firmware', list: 'versions', title: 'Versions and releases', count }, items('1.2.0')),
        fold({ page: 'firmware', list: 'deployments', title: 'Deployments', count, open: false }, items('1.2.0'))
      );
    const box = drawn(page(2));
    const [, versions, deployments] = all(box, 'details.ui-fold');
    shut(versions);
    reopen(deployments);
    // The page's refresh, with a release more: drawn again into the same page, the same elements stand as they were.
    drawn(page(3), box);
    assert.deepEqual(all(box, 'details.ui-fold').slice(1), [versions, deployments], `kept: ${keeps}`);
    assert.deepEqual([versions, deployments].map(isOpen), [false, true], `kept: ${keeps}`);
    assert.equal(textOf(one(versions, 'summary.ui-fold-head')), 'Versions and releases (3)');
    // A list that goes from beside them does not hand its place, or how it stood, to the next one.
    drawn(page(3, { withPi: false }), box);
    assert.deepEqual(all(box, 'details.ui-fold'), [versions, deployments], `kept: ${keeps}`);
    assert.deepEqual([versions, deployments].map(isOpen), [false, true], `kept: ${keeps}`);
  }
});

test('a browser that keeps nothing, or refuses to, draws each list as it stands by default, and nothing throws', (t) => {
  const refusing = () => {
    throw new Error('SecurityError: the storage may not be used');
  };
  const browsers = {
    'no storage': { value: undefined },
    'storage that may not be reached': { get: refusing },
    'storage that may not be read or written': {
      value: { getItem: refusing, setItem: refusing, removeItem: refusing },
    },
    'storage that is full': {
      value: {
        getItem: () => null,
        setItem() {
          throw new Error('QuotaExceededError');
        },
        removeItem() {},
      },
    },
    'storage without its calls': { value: {} },
  };
  for (const [browser, property] of Object.entries(browsers)) {
    keeping(t, property);
    const page = () =>
      h(
        'div',
        { class: 'page' },
        fold({ page: 'map', list: 'off-map', title: 'Not on the map', count: 3 }, items('a', 'b', 'c')),
        fold({ page: 'map', list: 'sent', title: 'Sent lately', open: false }, items('a'))
      );
    let box;
    assert.doesNotThrow(() => {
      box = drawn(page());
    }, browser);
    const [offMap, sent] = all(box, 'details.ui-fold');
    assert.deepEqual([offMap, sent].map(isOpen), [true, false], browser);
    assert.doesNotThrow(() => {
      shut(offMap);
      reopen(sent);
      shut(sent);
    }, browser);
    assert.deepEqual(all(drawn(page()), 'details.ui-fold').map(isOpen), [true, false], browser);
  }
});

test('a fold held open stands open whatever the reader chose, and what is done to it meanwhile is not kept', (t) => {
  const kept = storage(t);
  kept.set(`${KEY}.deployments.every`, 'shut');
  // While a search or filters are set (or an upload is under way) the list is held open.
  const every = (force) =>
    fold({ page: 'deployments', list: 'every', title: 'Every update', count: 4, force }, items('a'));
  assert.equal(isOpen(one(drawn(every(false)), 'details.ui-fold')), false);
  const box = drawn(every(true));
  const details = one(box, 'details.ui-fold');
  assert.equal(isOpen(details), true);
  shut(details);
  reopen(details);
  assert.deepEqual([...kept], [[`${KEY}.deployments.every`, 'shut']], "the reader's choice from before stands");
  // Held no longer: the list stands as the reader chose.
  drawn(every(false), box);
  assert.equal(isOpen(details), false);
  // And a list that stands shut by default and was never chosen is held open, then shut again.
  const upload = (force) => fold({ page: 'firmware', list: 'upload', title: 'Upload', open: false, force }, items('a'));
  const panel = drawn(upload(true));
  assert.equal(isOpen(one(panel, 'details.ui-fold')), true);
  drawn(upload(false), panel);
  assert.equal(isOpen(one(panel, 'details.ui-fold')), false);
  assert.equal(kept.has(`${KEY}.firmware.upload`), false);
});

test('each list of a page has a choice of its own, and so has a list of the same name on another page', (t) => {
  const kept = storage(t);
  const firmware = () =>
    h(
      'div',
      { class: 'page' },
      fold({ page: 'firmware', list: 'deployments', title: 'Deployments', count: 1 }, items('board')),
      fold({ page: 'firmware', list: 'pi-deployments', title: 'Deployments', count: 1 }, items('pi'))
    );
  const [board] = all(drawn(firmware()), 'details.ui-fold');
  shut(board);
  assert.deepEqual([...kept.keys()], [`${KEY}.firmware.deployments`]);
  assert.deepEqual(all(drawn(firmware()), 'details.ui-fold').map(isOpen), [false, true]);
  const elsewhere = fold({ page: 'deployments', list: 'deployments', title: 'Deployments', count: 1 }, items('x'));
  assert.equal(isOpen(one(drawn(elsewhere), 'details.ui-fold')), true);
});
