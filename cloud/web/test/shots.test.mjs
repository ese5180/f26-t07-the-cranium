/**
 * Tests for the project page's pictures and their generator (shots/make-shots.mjs): that its stand-in data holds
 * nothing private, that what it feeds the pages holds nothing private either, and that the pictures in site/assets
 * are the ones it makes, at their sizes. Files only: no Chrome, no network.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { BOARDS, DEMO_JOB, FRAMES, SHOTS, consoleAnswers, customerAnswers, thingOf } from '../shots/make-shots.mjs';

const STANDIN = new URL('../shots/standin/console.json', import.meta.url);
const ASSETS = new URL('../src/site/assets/', import.meta.url);
const text = readFileSync(STANDIN, 'utf8');
const data = JSON.parse(text);

// What the page shows: each picture's file, its size in pixels and its theme (dark ones go on the dark screens).
const CONTRACT = [
  ['home.ota-downloading.jpg', 1920, 1200, 'dark'],
  ['home.ota-restarting.jpg', 1920, 1200, 'dark'],
  ['home.ota-confirmed.jpg', 1920, 1200, 'dark'],
  ['home.console-overview.jpg', 1600, 1000, 'dark'],
  ['home.firmware.jpg', 1600, 1000, 'light'],
  ['home.deployment.jpg', 1600, 1000, 'light'],
  ['home.board.jpg', 1600, 1000, 'light'],
  ['home.site-devices.jpg', 1600, 1000, 'light'],
  ['home.site-mixes.jpg', 1600, 1000, 'light'],
  ['home.desktop-app.jpg', 1600, 1000, 'dark'],
  ['home.phone-devices.jpg', 600, 1298, 'dark'],
  ['home.phone-board.jpg', 600, 1298, 'dark'],
  ['home.phone-mixes.jpg', 600, 1298, 'dark'],
  // The pictures on paper again, for the page's dark theme.
  ['home.firmware-dark.jpg', 1600, 1000, 'dark'],
  ['home.deployment-dark.jpg', 1600, 1000, 'dark'],
  ['home.board-dark.jpg', 1600, 1000, 'dark'],
  ['home.site-devices-dark.jpg', 1600, 1000, 'dark'],
  ['home.site-mixes-dark.jpg', 1600, 1000, 'dark'],
];

// The kinds of thing that must never be in the data: an e-mail address, an IPv4 or MAC address, an AWS account
// number (any run of 12 digits), an ARN, an AWS address, Cognito, an API token, a JWT; and the team's surnames,
// as project-page.test.mjs keeps them off the page.
const PRIVATE = [
  /@/,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  /\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/i,
  /\d{12}/,
  /\barn:/i,
  /amazonaws/i,
  /execute-api/i,
  /cognito/i,
  /crn_/,
  /eyJ/,
  /\bBosket\b/i,
  /\bShalabi\b/i,
  /\bDurante\b/i,
  /\bRavishankar\b/i,
];
const PRIVATE_KEYS = new Set(['ssid', 'wifi', 'ip', 'lat', 'lon', 'location', 'position', 'endpoint', 'bucket']);
const MADE_UP = new Set(BOARDS.map(thingOf));

/** Every field in a JSON value, as [name, value], however deep. */
function fieldsOf(value, found = []) {
  if (Array.isArray(value)) for (const item of value) fieldsOf(item, found);
  else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      found.push([key, item]);
      fieldsOf(item, found);
    }
  }
  return found;
}

function thingsIn(json) {
  return new Set(json.match(/cranium-[0-9a-f]{16}\b/g) ?? []);
}

test('the stand-in data holds nothing private', () => {
  for (const kind of PRIVATE) assert.doesNotMatch(text, kind);
  for (const [key] of fieldsOf(data)) {
    assert.ok(!PRIVATE_KEYS.has(key.toLowerCase()), `a field named ${key}`);
    assert.doesNotMatch(key, /mail|token|wifi|ssid/i);
  }
  // A person is only ever their role.
  assert.ok(text.includes('"role": "Release manager"'));
  // And a deployment's note, the team's own working words, is never kept.
  for (const deployment of [...data.deployments, ...data.piOs.deployments]) assert.equal(deployment.note, '');
});

test('every board in the stand-in data is one of the four, by a made-up thing name', () => {
  assert.deepEqual(Object.keys(data.boards).sort(), [...BOARDS].sort());
  assert.equal(MADE_UP.size, BOARDS.length);
  for (const thing of MADE_UP) assert.match(thing, /^cranium-[0-9a-f]{16}$/);
  for (const thing of thingsIn(text)) assert.ok(MADE_UP.has(thing), `${thing} is not a made-up thing name`);
  for (const name of BOARDS) assert.equal(data.boards[name].device.thing, thingOf(name));
});

test('what the pages are fed holds nothing private, at every moment drawn', async () => {
  for (const frame of Object.keys(FRAMES)) {
    for (const answers of [consoleAnswers(data, frame), await customerAnswers(data, frame)]) {
      const json = JSON.stringify(Object.fromEntries(answers));
      for (const kind of PRIVATE) assert.doesNotMatch(json, kind, frame);
      for (const thing of thingsIn(json)) assert.ok(MADE_UP.has(thing), `${frame}: ${thing}`);
      // The API's shapes name a board's location; it is never known here.
      for (const [key, value] of fieldsOf(JSON.parse(json))) {
        if (PRIVATE_KEYS.has(key.toLowerCase())) assert.equal(value, null, `${frame}: ${key}`);
      }
    }
  }
});

test('the boards are drawn online on the day of the demo, and the update shown is the one CRVIHAAN01 took', () => {
  const board = (frame) =>
    consoleAnswers(data, frame)
      .get('/api/devices')
      .devices.find((device) => device.name === 'CRVIHAAN01');
  for (const frame of Object.keys(FRAMES)) {
    const now = Date.parse(FRAMES[frame].now);
    assert.equal(FRAMES[frame].now.slice(0, 10), '2026-12-01');
    for (const device of consoleAnswers(data, frame).get('/api/devices').devices) {
      assert.equal(device.online, true);
      assert.ok(Date.parse(device.lastSeen) <= now);
    }
  }
  assert.deepEqual([board('downloading').ota.state, board('downloading').ota.progress], ['downloading', 47]);
  assert.equal(board('downloading').fw.version, '1.22.4+0');
  assert.equal(board('restarting').ota.state, 'rebooting');
  assert.deepEqual(board('confirmed').fw, { version: '1.22.5+0', confirmed: true });
  assert.equal(board('confirmed').ota.last, 'succeeded');
  assert.equal(board('scene').fw.version, '1.22.5+0');

  // The update is the console's own record of it, drawn while it ran and as it ended: nothing made up.
  const record = data.deployments.find((item) => item.id === DEMO_JOB);
  assert.deepEqual([record.version, record.status, record.things], ['1.22.5+0', 'COMPLETED', [thingOf('CRVIHAAN01')]]);
  const took = data.updates.find((item) => item.deployment === DEMO_JOB);
  assert.deepEqual([took.from, took.to, took.status], ['1.22.4+0', '1.22.5+0', 'SUCCEEDED']);
  const held = new Set(data.deployments.map((item) => item.id));
  for (const frame of Object.keys(FRAMES)) {
    const answers = consoleAnswers(data, frame);
    const ids = answers.get('/api/deployments').deployments.map((item) => item.id);
    for (const id of ids) assert.ok(held.has(id), `${frame}: ${id}`);
    assert.equal(new Set(ids).size, ids.length, frame);
    const running = answers.get(`/api/deployments/${DEMO_JOB}`).deployment;
    assert.equal(running.status, FRAMES[frame].ota ? 'IN_PROGRESS' : 'COMPLETED', frame);
    assert.ok(Date.parse(running.createdAt) <= Date.parse(FRAMES[frame].now), frame);
  }
});

test('the generator makes exactly the pictures the page takes, each at its size and in its theme', () => {
  assert.deepEqual(
    SHOTS.map((shot) => [shot.name, ...shot.size, shot.theme]),
    CONTRACT
  );
  for (const shot of SHOTS) {
    // The web function serves a home page image by this pattern only (src/server.mjs).
    assert.match(shot.name, /^home\.[a-z0-9][a-z0-9._-]*\.jpg$/);
    assert.ok(Object.hasOwn(FRAMES, shot.frame), shot.name);
    // Drawn with at least the picture's pixels, in its proportions, so that it is only ever scaled down.
    const { width, height, scale } = shot.window;
    assert.ok(width * scale >= shot.size[0] - 1, shot.name);
    assert.ok(Math.abs(width / height - shot.size[0] / shot.size[1]) < 0.01, shot.name);
  }
});

/** A JPEG's width and height, from its first frame header (SOF0 to SOF15, other than DHT, JPG and DAC). */
function jpegSize(bytes) {
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

test('every picture in site/assets is one the generator makes, at its size', () => {
  const names = new Map(SHOTS.map((shot) => [shot.name, shot]));
  for (const file of readdirSync(ASSETS)) {
    if (!/^home\..+\.(?:jpg|png)$/.test(file) || file === 'home.render.jpg') continue;
    const shot = names.get(file);
    assert.ok(shot, `${file} is not made by shots/make-shots.mjs`);
    assert.deepEqual(jpegSize(readFileSync(new URL(file, ASSETS))), shot.size, file);
  }
});
