/**
 * The project page's look and the pitch deck's story: what home.html and home.css may hold
 * (no script, nothing loaded from elsewhere, nothing private), the way to the sign-in, and
 * that the pitch's numbers are on the page as the deck states them.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('its images are the concept render, the first with alt text, the rest decorative', () => {
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0]);
  assert.ok(images.length >= 1 && images.length <= 4, `${images.length} images`);
  images.forEach((image, i) => {
    assert.match(image, /\ssrc="\/assets\/%BUILD%\/home\.render\.jpg"/);
    assert.match(image, /\swidth="922"/);
    assert.match(image, /\sheight="556"/);
    if (i === 0) {
      assert.match(image, /^<img src="[^"]*" alt="Concept render of CRANIUM: [^"]{20,}"/);
    } else {
      assert.match(image, /\salt=""/);
    }
  });
  assert.doesNotMatch(html, /\ssrcset=/i);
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

test('the page stays within its budget: 800 words, 150 KB with its stylesheet', () => {
  const body = html.slice(html.indexOf('<body'));
  const words = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  assert.ok(words.length <= 800, `${words.length} words`);
  assert.ok(Buffer.byteLength(html) + Buffer.byteLength(css) <= 150 * 1024);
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
    'The U.S. first. Worldwide, the same 1 in 20 earns $4.8M a year.',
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

test('the diagram is text: every box and every link has words, in reading order', () => {
  const how = html.indexOf('<figure', html.search(/<section\b[^>]*\sid="how"/));
  const system = html.slice(how, html.indexOf('</figure>', how));
  const words = system.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const flow = [
    'Music USB',
    'USB',
    'CRANIUM',
    'USB',
    'FLX4',
    'Audio',
    'Speakers',
    'Activity data',
    'nRF7002 DK',
    'Wi-Fi',
    'Cloud (AWS)',
  ];
  let from = 0;
  for (const name of flow) {
    const at = words.indexOf(name, from);
    assert.ok(at >= 0, name);
    from = at + name.length;
  }
  assert.doesNotMatch(system, /<img\b/);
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
