// Tests for simulated boards (src/handlers/sim.mjs, src/lib/simulated.mjs, docs/board-simulator.md): who may make
// one, what its thing is, that the console's pages that act on a board take it in and the fleet's counts leave it
// out, the limit per person, the time-to-live, deletion, and what goes on record.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ownerOf } from '../src/handlers/sim.mjs';
import {
  SIMULATED_PER_PERSON,
  SIMULATED_TTL_HOURS,
  isSimulatedThing,
  readSimulated,
  simulatedAttributes,
  simulatedThingName,
  withoutSimulated,
} from '../src/lib/simulated.mjs';
import { isThing } from '../src/lib/validate.mjs';
import { createTestConsole } from './fake-aws.mjs';
import { createCustomerWorld } from './fake-customers.mjs';

const PATH = '/api/sim/boards';

function world() {
  const console_ = createTestConsole();
  const manager = console_.addUser('manager', ['release-managers']);
  const other = console_.addUser('other', ['release-managers']);
  const viewer = console_.addUser('viewer', ['viewers']);
  const entries = (action) => console_.fake.auditLog().filter((entry) => entry.action === action);
  return { ...console_, manager, other, viewer, entries };
}

test('a simulated board is a thing named cranium-sim-<8 hex>, marked simulated, with its owner hashed', () => {
  assert.equal(simulatedThingName(new Uint8Array([0xde, 0xad, 0xbe, 0xef])), 'cranium-sim-deadbeef');
  assert.ok(isSimulatedThing('cranium-sim-deadbeef'));
  assert.ok(isThing('cranium-sim-deadbeef'));
  assert.ok(isThing('cranium-fe5b26c0c5b1dcd7'));
  for (const name of ['cranium-sim-DEADBEEF', 'cranium-sim-deadbee', 'cranium-sim-deadbeef0', 'cranium-simdeadbeef']) {
    assert.equal(isThing(name), false, name);
  }
  const attributes = simulatedAttributes({ owner: ownerOf('a-sub'), nowMs: Date.UTC(2026, 10, 28, 12, 0, 0) });
  // Three at most, as AWS IoT keeps on a thing with no thing type; no board attribute, so an nRF7002 DK's.
  assert.deepEqual(attributes, {
    simulated: 'true',
    owner: ownerOf('a-sub'),
    expires: `2026-12-01T12:00:00Z`,
  });
  assert.equal(SIMULATED_TTL_HOURS, 72);
  assert.match(attributes.owner, /^[0-9a-f]{16}$/);
  assert.equal(JSON.stringify(attributes).includes('a-sub'), false);
  // Only a thing so named and marked is one.
  assert.equal(readSimulated({ thing: 'cranium-sim-deadbeef', attributes: { simulated: 'false' } }), null);
  assert.equal(readSimulated({ thing: 'cranium-fe5b26c0c5b1dcd7', attributes: { simulated: 'true' } }), null);
  assert.deepEqual(withoutSimulated(['cranium-sim-deadbeef', 'cranium-fe5b26c0c5b1dcd7']), [
    'cranium-fe5b26c0c5b1dcd7',
  ]);
});

test('a release manager makes one: the thing, no certificate, outside the group, on record', async () => {
  const { call, manager, fake, entries } = world();
  const answer = await call('POST', PATH, { as: manager, body: {} });
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  const { thing } = answer.body;
  assert.ok(isSimulatedThing(thing), thing);
  assert.deepEqual(Object.keys(answer.body), ['thing', 'board', 'expiresAt', 'endpoint', 'downloadPrefix']);
  assert.equal(answer.body.board, 'nrf7002dk');
  assert.equal(answer.body.endpoint, 'a1b2c3d4e5f6g7-ats.iot.us-east-1.amazonaws.com');
  assert.equal((await fake.describeThing(thing)).attributes.simulated, 'true');
  assert.deepEqual(await fake.listThingPrincipals(thing), []);
  assert.equal((await fake.listGroupThings()).includes(thing), false);
  const [entry] = entries('sim.create');
  assert.equal(entry.target, thing);
  assert.equal(entry.outcome, 'ok');
});

test('the pages that act on a board take it in, marked; the fleet that is counted leaves it out', async () => {
  const { call, manager, viewer } = world();
  const { thing } = (await call('POST', PATH, { as: manager, body: {} })).body;

  const devices = (await call('GET', '/api/devices', { as: viewer })).body.devices;
  const device = devices.find((item) => item.thing === thing);
  assert.ok(device, 'on Devices');
  assert.equal(device.simulated, true);
  assert.ok(devices.filter((item) => item.thing !== thing).every((item) => !('simulated' in item)));
  assert.equal((await call('GET', `/api/devices/${thing}`, { as: viewer })).status, 200);

  const overview = (await call('GET', '/api/fleet', { as: viewer })).body;
  assert.equal(
    overview.boards.some((board) => board.thing === thing),
    false,
    'not in the fleet'
  );

  const listed = (await call('GET', PATH, { as: viewer })).body.boards;
  assert.deepEqual(
    listed.map((board) => [board.thing, board.mine]),
    [[thing, false]]
  );
  assert.equal((await call('GET', PATH, { as: manager })).body.boards[0].mine, true);
});

test("a simulated board is no customer's: the Customers page cannot give one away", async () => {
  // It goes within days, so a customer would keep a board that no longer exists (handlers/customers.mjs).
  const w = createCustomerWorld();
  const manager = w.addStaff('manager', ['release-managers']);
  const ada = w.addCustomer('ada');
  const { thing } = (await w.console('POST', PATH, { as: manager, body: {} })).body;
  const given = await w.console('POST', `/api/customers/${ada.sub}/boards`, { as: manager, body: { thing } });
  assert.equal(given.status, 404, JSON.stringify(given.body));
  assert.equal(given.body.error.code, 'unknown_device');
  assert.deepEqual((await w.customer('/api/c/boards', { as: ada })).body.boards, []);
  // A board of the fleet still can be.
  w.fake.addThing('cranium-00000000000000aa');
  const real = await w.console('POST', `/api/customers/${ada.sub}/boards`, {
    as: manager,
    body: { thing: 'cranium-00000000000000aa' },
  });
  assert.equal(real.status, 200, JSON.stringify(real.body));
});

test(`at most ${SIMULATED_PER_PERSON} a person; one that has expired makes room, and is deleted`, async () => {
  const { call, manager, other, advance, fake } = world();
  const made = [];
  for (let i = 0; i < SIMULATED_PER_PERSON; i += 1) {
    made.push((await call('POST', PATH, { as: manager, body: {} })).body.thing);
  }
  assert.equal(new Set(made).size, SIMULATED_PER_PERSON);
  const refused = await call('POST', PATH, { as: manager, body: {} });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'too_many_simulated');
  // Another person has their own.
  assert.equal((await call('POST', PATH, { as: other, body: {} })).status, 201);

  advance(SIMULATED_TTL_HOURS * 3600_000 + 1000);
  // Expired: no longer listed, nor on Devices.
  assert.equal((await call('GET', PATH, { as: manager })).body.boards.length, 0);
  const again = await call('POST', PATH, { as: manager, body: {} });
  assert.equal(again.status, 201);
  for (const thing of made) assert.equal(await fake.describeThing(thing), null, `${thing} deleted`);
});

test('a viewer cannot make or delete one; a release manager deletes it, on record', async () => {
  const { call, manager, viewer, entries } = world();
  assert.equal((await call('POST', PATH, { as: viewer, body: {} })).status, 403);
  const { thing } = (await call('POST', PATH, { as: manager, body: {} })).body;
  assert.equal((await call('POST', `${PATH}/${thing}/delete`, { as: viewer, body: {} })).status, 403);

  const deleted = await call('POST', `${PATH}/${thing}/delete`, { as: manager, body: {} });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.deepEqual(deleted.body, { thing, deleted: true });
  // The viewer's refusal is on record too, before the handler knew the board.
  assert.equal(entries('sim.delete').find((entry) => entry.outcome === 'ok').target, thing);
  assert.equal((await call('GET', PATH, { as: manager })).body.boards.length, 0);
  assert.equal((await call('POST', `${PATH}/${thing}/delete`, { as: manager, body: {} })).status, 404);
  // A real board is never deleted here.
  const real = await call('POST', `${PATH}/cranium-fe5b26c0c5b1dcd7/delete`, { as: manager, body: {} });
  assert.equal(real.status, 404);
});
