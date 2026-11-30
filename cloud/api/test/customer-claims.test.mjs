import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCustomerWorld } from './fake-customers.mjs';

const BOARD = 'cranium-00000000000000aa';
const DAY = 86_400_000;

async function world() {
  const w = createCustomerWorld();
  const admin = w.addStaff('admin', ['release-managers']);
  const ada = w.addCustomer('ada');
  const ben = w.addCustomer('ben');
  w.fake.addThing(BOARD);
  const prepared = await w.console('POST', `/api/customers/${ada.sub}/boards/${BOARD}/claim`, {
    as: admin,
    body: { label: 'Home deck' },
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  return { ...w, admin, ada, ben, claim: prepared.body.claim };
}

test('a customer redeems a board code once and another customer cannot use or read it', async () => {
  const w = await world();
  assert.match(w.claim.code, /^[0-9a-f]{64}$/);
  assert.equal(typeof w.claim.expiresAt, 'string');

  const denied = await w.customer('/api/c/claims', { as: w.ben, method: 'POST', body: { code: w.claim.code } });
  assert.equal(denied.status, 404);
  assert.equal(w.store.ownership(BOARD), undefined);

  const claimed = await w.customer('/api/c/claims', { as: w.ada, method: 'POST', body: { code: w.claim.code } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  const ref = claimed.body.board.id;
  assert.equal(w.store.ownership(BOARD).owner, w.ada.sub);
  assert.equal(claimed.body.board.name, 'Home deck');

  for (const [path, method, body] of [
    [`/api/c/boards/${ref}`, 'GET', undefined],
    [`/api/c/boards/${ref}/label`, 'POST', { label: 'stolen' }],
    [`/api/c/boards/${ref}/unclaim`, 'POST', {}],
  ]) {
    const response = await w.customer(path, { as: w.ben, method, body });
    assert.equal(response.status, 404, path);
  }
  const reused = await w.customer('/api/c/claims', { as: w.ada, method: 'POST', body: { code: w.claim.code } });
  assert.equal(reused.status, 404);

  const released = await w.customer(`/api/c/boards/${ref}/unclaim`, { as: w.ada, method: 'POST', body: {} });
  assert.equal(released.status, 200);
  assert.equal(w.store.ownership(BOARD).owner, undefined);
  assert.equal((await w.customer(`/api/c/boards/${ref}`, { as: w.ada })).status, 404);
});

test('the BLE identity resolves only to a board claimed by the signed-in customer', async () => {
  const w = await world();
  const identity = '00000000000000aa';
  const path = `/api/c/pairing/${identity}`;
  assert.equal((await w.customer(path, { as: w.ada })).status, 404);
  await w.customer('/api/c/claims', { as: w.ada, method: 'POST', body: { code: w.claim.code } });
  const owned = await w.customer(path, { as: w.ada });
  assert.equal(owned.status, 200);
  assert.equal(owned.body.board.name, 'Home deck');
  assert.equal((await w.customer(path, { as: w.ben })).status, 404);
  assert.equal((await w.customer('/api/c/pairing/not-an-id', { as: w.ada })).status, 404);
});

test('an expired claim code cannot be redeemed', async () => {
  const w = await world();
  w.advance(DAY + 1000);
  const response = await w.customer('/api/c/claims', { as: w.ada, method: 'POST', body: { code: w.claim.code } });
  assert.equal(response.status, 404);
  assert.equal(w.store.ownership(BOARD), undefined);
});

test('claim attempts are rate limited and recorded without storing the submitted code', async () => {
  const w = await world();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await w.customer('/api/c/claims', {
      as: w.ada,
      method: 'POST',
      body: { code: String(attempt).padStart(64, '0') },
    });
    assert.equal(response.status, 404);
  }
  const limited = await w.customer('/api/c/claims', {
    as: w.ada,
    method: 'POST',
    body: { code: w.claim.code },
  });
  assert.equal(limited.status, 429);
  const customerActions = w.fake.customerActionLog();
  assert.equal(customerActions.filter((entry) => entry.action === 'customer_action.claim').length, 6);
  assert.ok(customerActions.every((entry) => !JSON.stringify(entry).includes(w.claim.code)));
});
