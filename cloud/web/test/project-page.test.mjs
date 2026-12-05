/**
 * The project page's look and the pitch deck's story: what home.html and home.css may hold
 * (no script, nothing loaded from elsewhere, nothing private), its pictures of our own system,
 * the way to the sign-in, and that the pitch's numbers are on the page as the deck states them.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const SITE = new URL('../src/site/', import.meta.url);
const html = readFileSync(new URL('home.html', SITE), 'utf8');
const css = readFileSync(new URL('assets/home.css', SITE), 'utf8');

// The page's words, without its tags and comments.
const text = html
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ');

const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));

test('the page runs nothing and asks for nothing', () => {
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<(?:iframe|object|embed|form|input|video|audio)\b/i);
});

/** An image file's width and height in pixels, read from its PNG header or its JPEG frame header. */
function pixelSize(bytes) {
  if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  assert.ok(bytes[0] === 0xff && bytes[1] === 0xd8, 'a JPEG starts with its marker');
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1];
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += marker === 0xff ? 1 : 2;
      continue;
    }
    // A frame header (SOF0 to SOF15, not DHT, JPG or DAC) holds the height, then the width.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('no JPEG frame header');
}

/** Each <img> on the page, and whether it sits inside an element with aria-hidden="true". */
function imagesOnPage(page) {
  const stack = [];
  const found = [];
  for (const [tag, close, name, attributes, selfClosing] of page.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    if (close) {
      while (stack.length && stack.pop().name !== name);
      continue;
    }
    const hidden = /\saria-hidden="true"/.test(attributes) || stack.some((open) => open.hidden);
    if (/^img$/i.test(name)) found.push({ tag, hidden });
    if (!selfClosing && !/^(img|meta|link|br|hr|input|source)$/i.test(name)) stack.push({ name, hidden });
  }
  return found;
}

test('its images are our own: home files that exist, sized as their files, each with words for what it shows', () => {
  const images = imagesOnPage(html);
  const used = new Set();
  images.forEach(({ tag, hidden }, i) => {
    const name = tag.match(/\ssrc="\/assets\/%BUILD%\/(home\.[a-z0-9-]+\.(?:jpg|png))"/)?.[1];
    assert.ok(name, `${tag} is one of the page's own images`);
    const file = new URL(`assets/${name}`, SITE);
    assert.ok(existsSync(file), `${name} is in site/assets/`);
    const [width, height] = pixelSize(readFileSync(file));
    assert.match(tag, new RegExp(`\\swidth="${width}"`), `${name} is ${width} wide`);
    assert.match(tag, new RegExp(`\\sheight="${height}"`), `${name} is ${height} high`);
    const alt = tag.match(/\salt="([^"]*)"/)?.[1];
    assert.ok(alt !== undefined, `${name} has an alt`);
    // Words for every picture, except the render seen again or a frame kept from screen readers.
    if (i === 0) assert.match(tag, /^<img src="[^"]*" alt="Concept render of CRANIUM: [^"]{20,}"/);
    else if (alt === '')
      assert.ok(hidden || name === 'home.render.jpg', `${name} with no words is the render again or hidden`);
    else assert.ok(alt.length >= 20, `${name}: "${alt}"`);
    // Below the first screen, nothing waits for an image.
    if (i > 0) {
      assert.match(tag, /\sloading="lazy"/, `${name} loads lazily`);
      assert.match(tag, /\sdecoding="async"/, `${name} decodes on the side`);
    }
    used.add(name);
  });
  assert.ok(used.has('home.render.jpg'));
  assert.ok(used.size - 1 >= 8, `${used.size - 1} pictures of the system besides the render`);
  // A light capture on paper comes with its dark capture, for the dark theme, where the paper is dark too: a
  // <picture> whose one <source> names one file, home.<name>-dark.jpg, as large as the light one. Nothing else on
  // the page has a srcset.
  const pictures = [...html.matchAll(/<picture>(<source\b[^>]*>)(<img\b[^>]*>)<\/picture>/g)];
  assert.ok(pictures.length >= 5, `${pictures.length} pictures with a dark capture`);
  for (const [, source, image] of pictures) {
    const light = image.match(/^<img src="\/assets\/%BUILD%\/(home\.[a-z0-9-]+)\.jpg"/)?.[1];
    assert.ok(light, image);
    const dark = `${light}-dark.jpg`;
    const named = new RegExp(
      `^<source media="\\(prefers-color-scheme: dark\\)" srcset="/assets/%BUILD%/${dark.replaceAll('.', '\\.')}" ` +
        'width="(\\d+)" height="(\\d+)">$'
    );
    const [, width, height] = source.match(named) ?? [];
    assert.ok(width, `${source} names ${dark} alone, for the dark theme`);
    const file = new URL(`assets/${dark}`, SITE);
    assert.ok(existsSync(file), `${dark} is in site/assets/`);
    assert.deepEqual(pixelSize(readFileSync(file)), [Number(width), Number(height)], `${dark} is as large as it says`);
    assert.match(image, new RegExp(`\\swidth="${width}" height="${height}"`), `${dark} is as large as ${light}.jpg`);
    used.add(dark);
  }
  for (const [tag] of html.matchAll(/<[a-z][^>]*\ssrcset=[^>]*>/gi)) {
    assert.ok(
      pictures.some(([, source]) => source === tag),
      `${tag}: a srcset only on the <source> of a dark capture`
    );
  }
  assert.equal(html.match(/<(?:picture|source)\b/g)?.length ?? 0, 2 * pictures.length, 'each <picture> as above');
  // A file in site/assets/ that the page does not show is not shipped.
  const files = readdirSync(new URL('assets/', SITE)).filter((name) => /^home\..+\.(?:jpg|png)$/.test(name));
  assert.deepEqual(
    files.filter((name) => !used.has(name)),
    [],
    'images the page does not use'
  );
});

test('every screen has a picture: an image or a drawing', () => {
  for (const [section] of html.matchAll(/<section\b[\s\S]*?<\/section>/g)) {
    assert.match(section, /<img\b|<svg\b/, section.match(/^<section\b[^>]*>/)[0]);
  }
});

test('the update plays as the console showed it, and still shows its confirmed end', () => {
  const at = html.indexOf('ota-shot');
  const shot = html.slice(at, html.indexOf('</figure>', at));
  const order = ['home.ota-confirmed.jpg', 'home.ota-downloading.jpg', 'home.ota-restarting.jpg'].map((name) =>
    shot.indexOf(`/${name}"`)
  );
  order.forEach((index) => assert.ok(index > 0));
  assert.ok(order[0] < order[1] && order[1] < order[2], 'the confirmed one first, then the two before it');
  const frames = shot.slice(shot.indexOf('<div class="ota-frames" aria-hidden="true">'));
  assert.equal((frames.match(/\salt=""/g) ?? []).length, 2, 'the two frames before it are hidden, with no words');
  assert.match(shot.slice(0, order[1]), /alt="[^"]*confirmed[^"]*"/i);
  // With motion off, the frames before it are not drawn at all; with it on, only their opacity moves.
  const still = stillFrame(css);
  assert.match(still, /\.ota-frames \{[^}]*display: none;/);
  assert.doesNotMatch(still, /\.ota-frames \{[^}]*display: block;/);
});

test('its links go only to the sign-in, to a place on the page or to the source', () => {
  const anchors = [...html.matchAll(/<a\b[^>]*>/gi)].map((match) => match[0]);
  assert.ok(anchors.length > 0);
  for (const anchor of anchors) {
    const href = anchor.match(/\shref="([^"]*)"/)?.[1];
    assert.ok(href !== undefined, `${anchor} has an href`);
    if (href === '%LOGIN%') continue;
    if (href.startsWith('#')) {
      assert.ok(ids.has(href.slice(1)), `${href} is on the page`);
      continue;
    }
    assert.match(href, /^https:\/\/github\.com\/ese5180\/f26-t07-the-cranium(?:\/[^\s"]*)?$/, href);
  }
  assert.match(html, /<a class="skip" href="#main">/);
});

test('Log in is there twice: top right and at the end, after the report', () => {
  assert.ok((html.match(/href="%LOGIN%"/g) ?? []).length >= 2);
  assert.equal((html.match(/<a class="login" href="%LOGIN%">Log in<\/a>/g) ?? []).length, 2);
  const first = html.indexOf('%LOGIN%');
  assert.ok(html.indexOf('<header') < first && first < html.indexOf('<main'));
  assert.ok(html.lastIndexOf('%LOGIN%') > html.indexOf('<!-- report:end -->'));
  assert.ok(html.lastIndexOf('%LOGIN%') > html.indexOf('id="closing"'));
});

test('the head loads only the icon, written out, and the stylesheet', () => {
  const links = [...head.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0]);
  assert.equal(links.length, 2);
  assert.match(links[0], /^<link rel="icon" href="data:image\/svg\+xml,/);
  assert.match(links[1], /^<link rel="stylesheet" href="\/assets\/%BUILD%\/home\.css">$/);
  assert.equal((html.match(/<link\b/gi) ?? []).length, 2);
  assert.doesNotMatch(head, /name="robots"|rel="canonical"/);
  assert.match(head, /<title>CRANIUM · Keep your board\. Lose the laptop\.<\/title>/);
  assert.match(head, /<meta name="description" content="[^"]{40,}">/);
  assert.match(head, /<meta name="color-scheme" content="light dark">/);
  assert.match(head, /<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: light\)">/);
  assert.match(head, /<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: dark\)">/);
});

test('it has landmarks, one h1, and every section named by its heading', () => {
  assert.match(html, /^<!doctype html>\n<html lang="en">/);
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
  for (const landmark of [/<header\b/, /<nav class="nav" aria-label="[^"]+">/, /<main id="main"/, /<footer\b/]) {
    assert.match(html, landmark);
  }
  const sections = [...html.matchAll(/<section\b[^>]*>/g)].map((match) => match[0]);
  assert.ok(sections.length >= 9 && sections.length <= 14, `${sections.length} sections`);
  for (const section of sections) {
    const name = section.match(/\saria-labelledby="([^"]+)"/)?.[1];
    assert.ok(name && new RegExp(`<h[1-4]\\b[^>]*\\sid="${name}"`).test(html), section);
  }
  // Headings in order: the first is an h1, and none skips a level on the way down.
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  assert.equal(levels[0], 1);
  levels.forEach((level, i) => assert.ok(i === 0 || level <= levels[i - 1] + 1, `heading ${i} is h${level}`));
});

test("the deck's screens come in its order, then the report between its marks, then the closing", () => {
  const order = ['problem', 'product', 'how', 'setup', 'competition', 'market', 'pricing', 'roadmap'];
  const at = order.map((id) => html.search(new RegExp(`<section\\b[^>]*\\sid="${id}"`)));
  at.forEach((index, i) => assert.ok(index > 0, order[i]));
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i - 1] < at[i], order[i]);
  for (const id of order) {
    const from = html.search(new RegExp(`<section\\b[^>]*\\sid="${id}"`));
    const screen = html.slice(from, html.indexOf('</section>', from));
    assert.match(
      screen,
      new RegExp(`^<section\\b[^>]*>\\s*<p class="eyebrow">[^<]+</p>\\s*<h2 class="headline" id="${id}-title">`),
      `${id} opens with its eyebrow and headline`
    );
  }
  assert.equal(html.split('<!-- report:start -->').length, 2);
  assert.equal(html.split('<!-- report:end -->').length, 2);
  const start = html.indexOf('<!-- report:start -->');
  const end = html.indexOf('<!-- report:end -->');
  assert.ok(at.at(-1) < start && start < html.indexOf('id="engineering"') && html.indexOf('id="engineering"') < end);
  assert.ok(end < html.indexOf('id="closing"') && html.indexOf('id="closing"') < html.indexOf('id="team"'));
});

test('the page stays within its budget: 600 words, 160 KB with its stylesheet', () => {
  const body = html.slice(html.indexOf('<body'));
  const words = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  assert.ok(words.length <= 600, `${words.length} words`);
  assert.ok(Buffer.byteLength(html) + Buffer.byteLength(css) <= 160 * 1024);
});

test("the pitch's numbers and words are on the page as the deck states them", () => {
  for (const figure of [
    '$200 target',
    '$1,129',
    '$1,599',
    '$2,269',
    '$299 MSRP',
    '140k',
    '7,000',
    '$1.4M',
    '480k',
    '24,000',
    '$4.8M',
    '$28M',
    '$96M',
    '$119.39',
    '$81',
    '40%',
    '50%+',
    '$250',
    '~$300',
    '1 in 20',
  ]) {
    assert.ok(text.includes(figure), figure);
  }
  assert.match(text, /\btarget\b/);
  assert.match(text, /planning assumption/);
  for (const words of [
    'ESE 5180 / IoT Venture',
    'Keep your board. Lose the laptop.',
    'A touchscreen upgrade for the DJ controller you already own.',
    'DJs want the laptop gone, not their controller.',
    'What FLX4 owners told us in interviews.',
    "Paraphrased from Adam's interviews with FLX4 owners",
    'CRANIUM makes your FLX4 standalone for $200.',
    'The music stays wired. Wi-Fi is optional.',
    'Wi-Fi carries updates and usage data, not the music.',
    'Music path: wired, works offline',
    'Connected services: optional',
    'In the planned product, connectivity moves onto the Pi and the Nordic board is no longer needed.',
    'Four steps from box to mix.',
    'Core DJing works offline.',
    'Under a fifth of a Pioneer standalone.',
    'What it costs an FLX4 owner to drop the laptop.',
    'checked Nov 21, 2026',
    '1 in 20 owners a year: $1.4M.',
    'planning assumption',
    'Team estimates, not measured demand.',
    'A 40% gross margin at $200, today.',
    'Gross margin before channel, shipping and support costs.',
    'Prototype today. Product next. Pro later.',
    'Planned, not implemented',
    'Concept render',
    'target price',
    'Behind the pitch, a working prototype.',
  ]) {
    assert.ok(text.includes(words), words);
  }
  for (const [name, role] of [
    ['Adam', 'Software / QA Engineer'],
    ['Chris', 'Hardware Engineer'],
    ['Demetrius', 'Software Engineer'],
    ['Vihaan', 'Firmware Engineer'],
  ]) {
    assert.ok(text.includes(`${name} ${role}`), `${name}, ${role}`);
  }
});

test('each screen carries its own figures, not only the closing that sums them up', () => {
  const screenText = (id) => {
    const from = html.search(new RegExp(`<section\\b[^>]*\\sid="${id}"`));
    assert.ok(from > 0, id);
    return html
      .slice(from, html.indexOf('</section>', from))
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
  };
  for (const [id, figures] of [
    ['problem', ['$250']],
    ['product', ['$200', 'target']],
    ['competition', ['$2,269', '$1,599', '$1,129', '$200 target', '$299 MSRP']],
    ['market', ['1 in 20', '140k', '7,000', '$1.4M', '480k', '24,000', '$4.8M', '$28M', '$96M', 'planning assumption']],
    ['pricing', ['$119.39', '$81', '40%', '50%+', '$250']],
    ['roadmap', ['~$300', 'Planned, not implemented']],
  ]) {
    const words = screenText(id);
    for (const figure of figures) assert.ok(words.includes(figure), `${id}: ${figure}`);
  }
});

test('the diagram is text over drawings of the hardware: every device and link has words, in reading order', () => {
  const from = html.search(/<section\b[^>]*\sid="how"/);
  const screen = html.slice(from, html.indexOf('</section>', from));
  const system = screen.slice(screen.indexOf('<figure'), screen.indexOf('</figure>'));
  const words = system.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const flow = [
    'Music USB',
    'USB',
    'CRANIUM',
    'Raspberry Pi',
    'USB',
    'FLX4',
    'Audio',
    'Speakers',
    'Activity data',
    'nRF7002 DK',
    'Wi-Fi',
    'AWS',
  ];
  let at = 0;
  for (const name of flow) {
    const found = words.indexOf(name, at);
    assert.ok(found >= 0, name);
    at = found + name.length;
  }
  // No model number on the Pi: the deck and the engineering documents name different ones.
  assert.doesNotMatch(screen, /\bPi\s*[0-9]/);
  // The words are text and the drawings decoration: no picture files, no drawn words, nothing to tab to.
  assert.doesNotMatch(system, /<img\b|<text\b|<a\b/);
  const drawings = [...system.matchAll(/<svg\b[^>]*>/g)].map((match) => match[0]);
  assert.equal(drawings.filter((svg) => /\sviewBox="/.test(svg)).length, 6, 'the six devices, drawn');
  for (const svg of drawings) assert.match(svg, /\saria-hidden="true" focusable="false"/);
  for (const [, id] of system.matchAll(/\sid="([^"]+)"/g)) assert.match(id, /^hw-/);
  // A screen to look at: 60 words at most.
  const count = screen
    .replace(/<[^>]+>/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
  assert.ok(count <= 60, `${count} words`);
});

test('setup draws the rig each step builds, with the part each step adds lit, over its four lines', () => {
  const from = html.search(/<section\b[^>]*\sid="setup"/);
  const screen = html.slice(from, html.indexOf('</section>', from));
  const steps = [...screen.matchAll(/<li class="su-step">([\s\S]*?)<\/li>/g)].map((match) => match[1]);
  assert.deepEqual(
    steps.map((step) =>
      step
        .replace(/<svg\b[\s\S]*?<\/svg>/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    ),
    [
      '01 Attach One USB cable to the FLX4.',
      '02 Connect Wall power, speakers, headphones.',
      '03 Browse Insert a USB, pick a playlist.',
      '04 Mix Load a deck and play.',
    ]
  );
  const drawn = [];
  steps.forEach((step, i) => {
    // One drawing a step, decoration only: no picture files, no drawn words, nothing to tab to.
    const drawings = step.match(/<svg\b[^>]*>/g) ?? [];
    assert.equal(drawings.length, 1, `step ${i + 1} has one drawing`);
    assert.match(drawings[0], /\sviewBox="0 0 220 132" aria-hidden="true" focusable="false"/);
    assert.doesNotMatch(step, /<img\b|<text\b|<a\b/);
    assert.match(step, /<g class="su-on">/, `step ${i + 1} lights its own part`);
    // Each part drawn before is still there: the rig grows a step at a time.
    for (const id of drawn) assert.ok(step.includes(`href="#${id}"`), `step ${i + 1} keeps #${id}`);
    const outside = step.replace(/<defs>[\s\S]*?<\/defs>/g, '');
    drawn.push(...[...outside.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
  });
  for (const [, id] of screen.matchAll(/\sid="([^"]+)"/g)) assert.match(id, /^(su-.+|setup|setup-title)$/);
  for (const [, id] of screen.matchAll(/\shref="#([^"]+)"/g)) assert.ok(ids.has(id), `#${id} is on the page`);
});

test('the bars are drawn to scale, each price over $2,269, and each price is written', () => {
  const competition = html.slice(html.search(/<section\b[^>]*\sid="competition"/));
  const screen = competition.slice(0, competition.indexOf('</section>'));
  const written = screen.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const [name, price, words] of [
    ['is-cranium', 200, '$200 target'],
    ['is-xdj-rr', 1129, '$1,129'],
    ['is-omnis-duo', 1599, '$1,599'],
    ['is-xdj-rx3', 2269, '$2,269'],
  ]) {
    const rule = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(
      ([, selector, block]) => new RegExp(`\\.${name}\\b`).test(selector) && /--share:/.test(block)
    );
    assert.ok(rule, `${name} has a rule that sets --share`);
    const share = Number(rule[2].match(/--share:\s*([0-9.]+)/)[1]);
    assert.ok(Math.abs(share - price / 2269) < 0.0005, `${name}: ${share}`);
    assert.ok(written.includes(words), words);
  }
});

test('it names no surname and holds nothing private', () => {
  assert.doesNotMatch(html, /@/);
  for (const surname of [/\bBosket\b/i, /\bShalabi\b/i, /\bDurante\b/i, /\bRavishankar\b/i]) {
    assert.doesNotMatch(html, surname);
  }
  for (const page of [html, css]) {
    for (const leak of [/amazonaws/i, /execute-api/i, /amazoncognito/i, /\barn:/i, /\d{12}/]) {
      assert.doesNotMatch(page, leak);
    }
  }
});

test('the stylesheet loads nothing, and answers dark mode, forced colours and reduced motion', () => {
  assert.doesNotMatch(css, /@import/i);
  assert.doesNotMatch(css, /url\(/i);
  assert.doesNotMatch(css, /@font-face/i);
  assert.doesNotMatch(css, /http/i);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root \{[^}]*--page:/);
  assert.match(css, /@media \(forced-colors: active\) \{/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{/);
  assert.match(css, /^body \{[^}]*background: var\(--page\);/m);
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {'));
  assert.match(reduced.slice(0, reduced.indexOf('\n}')), /animation: none !important/);
});

test('scroll-driven motion is offered only where the browser can run it', () => {
  // Blocks of every @supports (animation-timeline ...) rule, found by counting braces.
  const spans = [];
  for (const start of css.matchAll(/@supports \(animation-timeline/g)) {
    let depth = 0;
    for (let i = css.indexOf('{', start.index); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}' && --depth === 0) {
        spans.push([start.index, i]);
        break;
      }
    }
  }
  for (const use of css.matchAll(/animation-timeline:/g)) {
    assert.ok(
      spans.some(([from, to]) => from < use.index && use.index < to),
      `animation-timeline at ${use.index} is inside @supports`
    );
  }
});

/** The stylesheet without its @keyframes and without what only runs with motion on: the still frame. */
function stillFrame(source) {
  let out = source.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const opener of [/@keyframes [\w-]+ \{/g, /@media \(prefers-reduced-motion: no-preference\)[^{]*\{/g]) {
    let match;
    while ((match = opener.exec(out))) {
      let depth = 0;
      let end = match.index;
      for (let i = out.indexOf('{', match.index); i < out.length; i += 1) {
        if (out[i] === '{') depth += 1;
        if (out[i] === '}' && --depth === 0) {
          end = i + 1;
          break;
        }
      }
      out = out.slice(0, match.index) + out.slice(end);
      opener.lastIndex = match.index;
    }
  }
  return out;
}

/** The classes of elements inside aria-hidden="true" (or carrying it), from a walk over the page's tags. */
function hiddenClasses(page) {
  const stack = [];
  const hiddenOnly = new Set();
  const shown = new Set();
  for (const [tag, close, name, attributes, selfClosing] of page.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    if (close) {
      while (stack.length && stack.pop().name !== name);
      continue;
    }
    const hidden = /\saria-hidden="true"/.test(attributes) || stack.some((open) => open.hidden);
    for (const cls of (attributes.match(/\sclass="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean)) {
      (hidden ? hiddenOnly : shown).add(cls);
    }
    if (!selfClosing && !/^(img|meta|link|br|hr|input)$/i.test(name)) stack.push({ name, hidden });
  }
  for (const cls of shown) hiddenOnly.delete(cls);
  return hiddenOnly;
}

test('the still frame hides nothing a reader needs: what waits hidden for an animation is decoration', () => {
  const decorative = hiddenClasses(html);
  const still = stillFrame(css);
  for (const [, selectors, block] of still.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(^|;)\s*(opacity:\s*0(\.0+)?\s*(;|$)|visibility:\s*hidden|transform:\s*scale[XY]?\(0[,)])/m.test(block))
      continue;
    for (const selector of selectors.split(',').map((s) => s.trim())) {
      if (/::(before|after)$/.test(selector)) continue;
      const last = selector.match(/\.([\w-]+)[^.]*$/)?.[1];
      assert.ok(last && decorative.has(last), `${selector} waits hidden in the still frame, and it is not decoration`);
    }
  }
});

test('the margin bar and the market circles are drawn to scale', () => {
  const columns = css.match(/\.prc-row \{[^}]*grid-template-columns: ([0-9.]+)% ([0-9.]+)% /);
  assert.ok(columns, '.prc-row sets its columns in %');
  assert.ok(Math.abs(Number(columns[1]) - (119.39 / 250) * 100) < 0.01, 'the cost bar: $119.39 of $250');
  assert.ok(Math.abs(Number(columns[2]) - ((200 - 119.39) / 250) * 100) < 0.01, 'the margin bar: $80.61 of $250');
  const r = (name) => Number(html.match(new RegExp(`<circle class="${name}" [^>]*\\br="([0-9.]+)"`))[1]);
  assert.ok(Math.abs(r('mkt-inner') / r('mkt-outer') - Math.sqrt(28 / 96)) < 0.005, '$28M inside $96M, by area');
});

test('keyframes move only transform, translate, opacity, filter and stroke-dashoffset', () => {
  for (const [, name, body] of css.matchAll(/@keyframes ([\w-]+) \{([\s\S]*?)\n\}/g)) {
    for (const [, property] of body.matchAll(/^\s+([a-z-]+):/gm)) {
      assert.ok(
        ['transform', 'translate', 'opacity', 'filter', 'stroke-dashoffset'].includes(property),
        `${name}: ${property}`
      );
    }
  }
});

test('nothing moves unless motion is on: every transition and animation sits in a no-preference block', () => {
  const moving = stillFrame(css).match(/^\s*(transition|animation)(-[\w-]+)?:(?!\s*none\b)[^;]*;/gm);
  assert.equal(moving, null, `outside prefers-reduced-motion: no-preference: ${moving}`);
});

test('the header is opaque in both themes, and Log in keeps 4.5:1 on hover', () => {
  const headers = [...css.matchAll(/^\s*--header:\s*([^;]+);/gm)].map((match) => match[1]);
  assert.ok(headers.length >= 2, '--header in light and dark');
  for (const value of headers) assert.doesNotMatch(value, /\/|rgba|hsla|transparent|color-mix|#([0-9a-f]{4}){1,2}\b/i);
  const hover = css.match(/^\.login:hover \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(hover, /\bcolor: #fff;/);
  const token = hover.match(/background: var\((--[\w-]+)\)/)?.[1];
  const shades = [...css.matchAll(new RegExp(`^\\s*${token}:\\s*(#[0-9a-f]{6});`, 'gim'))].map((match) => match[1]);
  assert.ok(shades.length > 0, `the hover background ${token} is a colour of its own`);
  const luminance = (hex) =>
    [1, 3, 5]
      .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  for (const hex of shades) assert.ok(1.05 / (luminance(hex) + 0.05) >= 4.5, `white on ${hex}`);
});

test('focus stays visible and in page order', () => {
  assert.match(css, /^:focus-visible \{\s*outline: 2px solid /m);
  assert.doesNotMatch(css.replace(/^main:focus \{\s*outline:\s*none;\s*\}/m, ''), /outline:\s*(none|0)\b/);
  assert.doesNotMatch(html, /\stabindex="[1-9]/);
});
