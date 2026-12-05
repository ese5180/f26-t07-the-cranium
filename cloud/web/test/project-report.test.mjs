/**
 * Tests for the engineering report, the second half of the public project page (src/site/home.html, between its
 * report markers): every number and claim it gives is found in the project document it comes from, the part has
 * its heading, the requirements carry the result the evidence gives them, its pictures are the page's own, and
 * nothing on it is secret or leads anywhere but the page itself and the public repository.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

const PAGE = read('cloud/web/src/site/home.html');
const START = '<!-- report:start -->';
const END = '<!-- report:end -->';
const REPORT = PAGE.slice(PAGE.indexOf(START) + START.length, PAGE.indexOf(END));

const REPOSITORY = 'https://github.com/ese5180/f26-t07-the-cranium';

// The sources the report may draw on, by a short name.
const README = 'README.md';
const DEMO = 'docs/final-demo.md';
const EVIDENCE = 'docs/requirements-evidence.md';
const NRF = 'docs/evidence/nrf-cloud.md';
const CATALOG = 'docs/feature-catalog.md';
const TESTS = 'docs/test-results.md';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", times: '×' };

/** The words a reader sees in some HTML, in lower case, with one space between them. */
function pageWords(html) {
  return html
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
      return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    })
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The words of a Markdown document, without its emphasis, code marks, quote marks and link targets. */
function sourceWords(markdown) {
  return markdown
    .replace(/^>\s?/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const said = pageWords(REPORT);
const sources = new Map();
const source = (path) => {
  if (!sources.has(path)) sources.set(path, sourceWords(read(path)));
  return sources.get(path);
};

/**
 * Every number and claim the report gives: [the words on the page, the source, the words there]. When the words are
 * the same in both, the third is left out.
 */
const CLAIMS = [
  // The opening.
  ['nRF7002 DK', EVIDENCE],
  ['three apps', CATALOG, 'iPhone, Android and native Mac apps'],

  // The console's Overview.
  ['Online boards', DEMO, 'boards online'],
  ['health score', DEMO, 'the fleet health score'],
  ['what needs attention', DEMO],

  // The release: signed, and checked twice.
  ['P-256', DEMO, 'ECDSA P-256 signature'],
  ['checked at upload', DEMO, "The console checked the image's ECDSA P-256 signature when it was uploaded"],
  ['at every boot', DEMO, 'MCUboot checks the ECDSA P-256 signature at every boot'],

  // The update.
  ['~3 min', EVIDENCE, 'about three minutes'],
  ['A board updates itself over Wi-Fi in about three minutes', EVIDENCE, 'update over Wi-Fi in about three minutes'],
  [
    '12 of 13 deployments kept, on all four boards',
    NRF,
    'Of 13 firmware deployments, 12 succeeded and were kept, on all four boards',
  ],

  // The trial.
  ['2 slots', DEMO, "the bootloader's two slots"],
  ['On trial until it confirms', DEMO, 'The new image runs on trial and confirms itself only once it reaches AWS IoT'],
  ['if not, the old image returns', DEMO, 'If it never confirms, the next restart swaps the old image back'],

  // The heartbeat.
  ['~13 s', DEMO, 'about 13 s of silence'],
  ['Offline after about 13 s of silence', DEMO, 'about 13 s of silence'],

  // The Pi.
  ['~10 KB', DEMO, 'A signed delta of about 10 KB'],
  ['Signed Pi OS deltas, through the board', DEMO, 'The update is a signed delta of about 10 KB; the board fetches it'],
  ['9 sent, each kept', EVIDENCE, '9 Pi OS updates went through the board to the Pi, each succeeded and kept'],

  // The requirements.
  ['8 requirements, each partly met by recorded data', EVIDENCE, 'None of the eight is met in full by recorded data'],
  ...['HW 01', 'HW 02', 'HW 03', 'HW 04', 'SRS 01', 'SRS 03', 'SRS 04', 'SRS 05'].map((code) => [
    code,
    EVIDENCE,
    `| ${code} |`,
  ]),
];

/** The words of a text that hold a digit, without the punctuation around them. */
function numbers(words) {
  return words
    .split(' ')
    .filter((word) => /\d/.test(word))
    .map((word) => word.replace(/^[(,.;:'"]+|[),.;:'"]+$/g, ''));
}

test('the report sits between its two markers, once, as one div.report', () => {
  for (const marker of [START, END]) {
    assert.equal(PAGE.split(marker).length, 2, `${marker} is on the page once`);
  }
  assert.ok(PAGE.indexOf(START) < PAGE.indexOf(END), 'the start marker comes first');
  assert.match(REPORT.trim(), /^<div class="report">[\s\S]*<\/div>$/);
});

test('the report is one section with its id, an eyebrow, a headline and a subline', () => {
  assert.equal(REPORT.match(/<section\b/g)?.length, 1, 'one section');
  const at = REPORT.indexOf('<section ');
  assert.match(REPORT.slice(at), /^<section class="[^"]*" id="engineering" aria-labelledby="engineering-title">/);
  const part = REPORT.slice(at, REPORT.indexOf('</section>', at));
  assert.match(
    part,
    /<p class="eyebrow">[^<]+<\/p>\s*<h2 class="headline" id="engineering-title">[^<]+<\/h2>\s*<p class="subline">[^<]+<\/p>/,
    'it opens with its eyebrow, headline and subline'
  );
});

test('the report links only to its own page and the public repository, and to the two documents', () => {
  const ids = new Set([...PAGE.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id));
  const links = [...REPORT.matchAll(/\shref="([^"]*)"/g)].map(([, href]) => href);
  for (const href of links) {
    if (href.startsWith('#')) assert.ok(ids.has(href.slice(1)), `${href} is an id on the page`);
    else assert.ok(href === REPOSITORY || href.startsWith(`${REPOSITORY}/`), `${href} is in the public repository`);
  }
  for (const document of ['final-demo.md', 'requirements-evidence.md']) {
    assert.ok(links.includes(`${REPOSITORY}/blob/main/docs/${document}`), `a link to ${document}`);
  }
});

test('every claim is in the source it names', () => {
  const missing = [];
  for (const [onPage, path, inSource = onPage] of CLAIMS) {
    if (!source(path).includes(sourceWords(inSource))) missing.push(`not in ${path}: "${inSource}"`);
  }
  assert.deepEqual(missing, []);
});

test('every claim is on the page', () => {
  const missing = CLAIMS.filter(([onPage]) => !said.includes(pageWords(onPage))).map(([onPage]) => `"${onPage}"`);
  assert.deepEqual(missing, []);
});

test('every number the report gives is one the table of claims checks', () => {
  const checked = new Set(CLAIMS.flatMap(([onPage]) => numbers(pageWords(onPage))));
  const unchecked = numbers(said).filter((number) => !checked.has(number));
  assert.deepEqual([...new Set(unchecked)], [], 'numbers on the page with no source in the table');
});

test('each requirement pill carries the result the evidence gives it', () => {
  const results = [...read(EVIDENCE).matchAll(/^\| ((?:HW|SRS) \d\d) +\| [^|]+\| ([^|:]+?)[:|]/gm)];
  assert.equal(results.length, 8, 'the evidence has its eight results');
  const pills = [...REPORT.matchAll(/<li class="req (is-[a-z]+)">((?:HW|SRS) \d\d)<\/li>/g)];
  assert.deepEqual(
    pills.map(([, tag, code]) => [code, tag]),
    results.map(([, code, result]) => {
      const words = result.trim();
      return [code, /^partly met/i.test(words) ? 'is-partly' : /^met/i.test(words) ? 'is-met' : 'is-target'];
    })
  );
});

test('ids in the report are its own, and used once on the page', () => {
  for (const [, id] of REPORT.matchAll(/\sid="([^"]+)"/g)) {
    assert.equal(PAGE.split(`id="${id}"`).length, 2, `id="${id}" once`);
  }
});

test('nothing in the report is secret, run or styled in a way the page policy refuses', () => {
  assert.doesNotMatch(REPORT, /@/, 'no e-mail address or handle');
  assert.doesNotMatch(REPORT, /\d{12}/, 'no account ID or other run of 12 digits');
  assert.doesNotMatch(
    REPORT,
    /<(script|style|iframe|form|link|object|embed|video|audio)\b/i,
    'no script, style, frame, form, link or media tag'
  );
  assert.doesNotMatch(REPORT, /\sstyle=|\son[a-z]+=/i, 'no inline style or handler');
  assert.doesNotMatch(REPORT, /\bCR[A-Za-z0-9]{8}\b/, "no board's ID");
  assert.doesNotMatch(REPORT, /amazonaws|\.com\b(?!\/ese5180)/i, 'no endpoint or address');
});

test("the report's pictures are the page's own, each with words for what it shows or kept from screen readers", () => {
  const images = [...REPORT.matchAll(/<img\b[^>]*>/g)].map(([image]) => image);
  assert.ok(images.length >= 6, `${images.length} pictures`);
  for (const image of images) {
    assert.match(
      image,
      /^<img (?:class="[a-z-]+" )?src="\/assets\/%BUILD%\/home\.[a-z0-9-]+\.(?:jpg|png)" alt="/,
      image
    );
    assert.match(image, /\salt="(?:[^"]{20,})?"/, image);
  }
  // The only pictures with no words are the update's frames before its end, in a box screen readers skip.
  const hidden = REPORT.slice(REPORT.indexOf('<div class="ota-frames" aria-hidden="true">'));
  const unnamed = images.filter((image) => /\salt=""/.test(image));
  assert.equal(unnamed.length, 2);
  for (const image of unnamed) assert.ok(hidden.slice(0, hidden.indexOf('</div>')).includes(image), image);
});
