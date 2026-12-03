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

test('its one image is the concept render, with alt text and its size', () => {
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0]);
  assert.equal(images.length, 1);
  const [image] = images;
  assert.match(image, /\ssrc="\/assets\/%BUILD%\/home\.render\.jpg"/);
  assert.match(image, /\salt="Concept render of CRANIUM: [^"]{20,}"/);
  assert.match(image, /\swidth="922"/);
  assert.match(image, /\sheight="556"/);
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
  assert.ok(sections.length >= 12);
  for (const section of sections) {
    const name = section.match(/\saria-labelledby="([^"]+)"/)?.[1];
    assert.ok(name && new RegExp(`<h[1-4]\\b[^>]*\\sid="${name}"`).test(html), section);
  }
});

test("the deck's sections come in its order, then the report between its marks", () => {
  const order = [
    'problem',
    'product',
    'how',
    'competition',
    'market',
    'pricing',
    'setup',
    'prototype',
    'roadmap',
    'team',
  ];
  const at = order.map((id) => html.indexOf(`<section class="section" id="${id}"`));
  at.forEach((index, i) => assert.ok(index > 0, order[i]));
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i - 1] < at[i], order[i]);
  const start = html.indexOf('<!-- report:start -->');
  const end = html.indexOf('<!-- report:end -->');
  assert.ok(at.at(-1) < start && start < end);
  assert.equal(html.split('<!-- report:start -->').length, 2);
  assert.equal(html.split('<!-- report:end -->').length, 2);
  assert.match(html.slice(start, end), /<div class="report">[\s\S]*<section class="section" id="engineering"/);
  for (const id of order.concat('engineering')) assert.ok(ids.has(id), id);
});

test("the pitch's numbers and words are on the page as the deck states them", () => {
  for (const figure of [
    '$200 target',
    '$1,129',
    '$1,599',
    '$2,269',
    '140k',
    '7,000',
    '$1.4M',
    '480k',
    '24,000',
    '$4.8M',
    '$119.39',
    '40%',
    '$250',
    '$299 MSRP',
    '$28M',
    '$96M',
  ]) {
    assert.ok(text.includes(figure), figure);
  }
  assert.match(text, /\btarget\b/);
  assert.match(text, /planning assumption/);
  for (const words of [
    'ESE 5180 / IoT Venture',
    'Keep your board. Lose the laptop.',
    'A touchscreen upgrade for the DJ controller you already own.',
    'DJs want to lose the laptop, not their controller.',
    'Wi-Fi carries updates and usage data, not the music.',
    'Music path: wired, works offline',
    'Connected services: optional',
    'CRANIUM costs under a fifth of a Pioneer standalone.',
    'checked Nov 21, 2026',
    'Team estimates, not measured demand.',
    'Gross margin before channel, shipping and support costs.',
    'Planned, not implemented',
    'Concept render',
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

test('the diagram is text: every box and every link has words, in reading order', () => {
  const system = html.slice(
    html.indexOf('<figure class="system"'),
    html.indexOf('</figure>', html.indexOf('<figure class="system"'))
  );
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
  for (const [name, price] of [
    ['is-cranium', 200],
    ['is-xdj-rr', 1129],
    ['is-omnis-duo', 1599],
    ['is-xdj-rx3', 2269],
  ]) {
    const share = Number(css.match(new RegExp(`\\.bar\\.${name} \\{[^}]*--share: ([0-9.]+)`))?.[1]);
    assert.ok(Math.abs(share - price / 2269) < 0.0005, `${name}: ${share}`);
    assert.match(
      html,
      new RegExp(
        `<span class="bar ${name}" aria-hidden="true"></span><span class="bar-price">\\$${price.toLocaleString('en-US')}`
      )
    );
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
  // The report's own rules go below this line, and only there.
  assert.equal(css.split('/* The engineering report */').length, 2);
});

test('the stylesheet has every part the report is written with', () => {
  for (const selector of [
    '.section',
    '.section-head',
    '.eyebrow',
    '.headline',
    '.subline',
    '.cards',
    '.card',
    '.card.is-ours',
    '.card-icon',
    '.figures',
    '.figure',
    '.unit',
    '.steps',
    '.report',
    '.flow',
    '.flow-step',
    '.flow-label',
    '.flow-text',
    '.rows',
    '.row',
    '.tag.is-met',
    '.tag.is-partly',
    '.tag.is-target',
    '.note',
  ]) {
    assert.match(css, new RegExp(`^${selector.replaceAll('.', '\\.')}[ ,]`, 'm'), selector);
  }
});
