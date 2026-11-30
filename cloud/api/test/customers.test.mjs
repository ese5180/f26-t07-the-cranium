// Tests for the customer site's two halves (docs/customer-site.md): the customer API, which a
// customer reads their own boards through, and the console's Customers routes, which release
// managers invite customers and hand out boards with. Above all, that the two never mix: a
// customer's token opens nothing of the console's, a staff token nothing of the customer API's,
// and a customer sees their own boards and nothing else of the fleet.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { authenticateCustomer } from '../src/customer/app.mjs';
import { customerEvent as shownEvent } from '../src/customer/boards.mjs';
import { clampedName } from '../src/handlers/customers.mjs';
import { loadCustomerAdminConfig, loadCustomerApiConfig } from '../src/customer/config.mjs';
import { accessClaims, apiEvent, createFakeAws, fakeEnv } from './fake-aws.mjs';
import {
  CUSTOMER_CLIENT_ID,
  CUSTOMER_MOBILE_CLIENT_ID,
  CUSTOMER_POOL_ID,
  createCustomerWorld,
  customerClaims,
  createFakeCustomers,
} from './fake-customers.mjs';

const MINUTE = 60_000;
const BOARD_A = 'cranium-00000000000000aa';
const BOARD_B = 'cranium-00000000000000bb';
const BOARD_C = 'cranium-00000000000000cc';

/** Two customers, three boards, a release manager and a viewer; the first board online on 1.11.2. */
async function world({ siteUrl } = {}) {
  const w = createCustomerWorld(siteUrl === undefined ? {} : { siteUrl });
  const admin = w.addStaff('admin', ['release-managers']);
  const viewer = w.addStaff('viewer', ['viewers']);
  const ada = w.addCustomer('ada', { name: 'Ada' });
  const ben = w.addCustomer('ben');
  for (const thing of [BOARD_A, BOARD_B, BOARD_C]) w.fake.addThing(thing);
  w.fake.device(BOARD_A).connect();
  w.fake.device(BOARD_A).report({
    fw: { version: '1.11.2+0', confirmed: true },
    uptime: 600,
    wifi: { rssi: -58 },
    ota: { state: 'idle', progress: 0, last: 'succeeded', error: '' },
    diag: { id: 'CRADA01', mac: 'f4:ce:36:12:34:56', channel: 6, heap: { free: 21000, least: 9000, size: 44000 } },
  });
  w.advance(MINUTE);
  const assign = async (customer, thing, label) => {
    const response = await w.console('POST', `/api/customers/${customer.sub}/boards`, {
      as: admin,
      body: { thing, label },
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response;
  };
  return { ...w, admin, viewer, ada, ben, assign };
}

const auditOf = (w) =>
  w.fake.auditLog().map((entry) => [entry.action, entry.outcome, entry.target, entry.detail.code ?? '']);

// The two sides do not mix.

test("a customer's token opens nothing of the console's API, read or write", async () => {
  const w = await world();
  for (const [method, path] of [
    ['GET', '/api/me'],
    ['GET', '/api/devices'],
    ['GET', `/api/devices/${BOARD_A}`],
    ['GET', '/api/events'],
    ['GET', '/api/issues'],
    ['GET', '/api/vitals'],
    ['GET', `/api/vitals/${BOARD_A}`],
    ['GET', '/api/firmware'],
    ['GET', '/api/audit'],
    ['GET', '/api/customers'],
    ['GET', '/api/tokens'],
    ['POST', '/api/deployments'],
    ['POST', '/api/customers'],
  ]) {
    const response = await w.console(method, path, { claims: w.ada.claims, body: method === 'POST' ? {} : undefined });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test("a staff token, a phone app's, an ID token and another pool's are all refused by the customer API", async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A);
  const refused = [
    w.admin.claims,
    accessClaims({ sub: w.admin.sub, groups: ['release-managers'], clientId: 'localmobile' }),
    customerClaims({ sub: w.ada.sub, tokenUse: 'id' }),
    customerClaims({ sub: w.ada.sub, clientId: 'localclient' }),
    customerClaims({ sub: w.ada.sub, poolId: 'us-east-1_local' }),
    { ...customerClaims({ sub: w.ada.sub }), sub: 'not a sub!' },
  ];
  for (const claims of refused) {
    for (const path of ['/api/c/me', '/api/c/boards']) {
      const response = await w.customer(path, { claims });
      assert.deepEqual(
        [response.status, response.body.error.code],
        [401, 'unauthorized'],
        `${path} ${JSON.stringify(claims)}`
      );
    }
  }
  assert.equal((await w.customer('/api/c/boards')).status, 401);
  // And the customer's own token works, so the refusals are about the tokens.
  assert.equal((await w.customer('/api/c/boards', { as: w.ada })).status, 200);
});

test("the phone apps' client of the customer pool reads the same as the site's, and the log says which it was", async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A, 'Living room deck');
  const phone = customerClaims({ sub: w.ada.sub, clientId: CUSTOMER_MOBILE_CLIENT_ID });
  const site = await w.customer('/api/c/boards', { as: w.ada });
  const fromPhone = await w.customer('/api/c/boards', { claims: phone });
  assert.equal(fromPhone.status, 200);
  assert.deepEqual(fromPhone.body, site.body);
  const id = site.body.boards[0].id;
  assert.equal((await w.customer(`/api/c/boards/${id}`, { claims: phone })).status, 200);
  assert.deepEqual(
    (await w.customer('/api/c/me', { claims: phone })).body,
    (await w.customer('/api/c/me', { as: w.ada })).body
  );
  const lines = w.logs.filter((line) => line.api === 'customer' && line.status === 200);
  assert.deepEqual([...new Set(lines.map((line) => line.client))].sort(), ['phone', 'site']);
  // The phone apps' client of the staff pool is still refused, and so is an ID token of the phone's customer client.
  for (const claims of [
    accessClaims({ sub: w.ada.sub, groups: [], clientId: 'localmobile' }),
    customerClaims({ sub: w.ada.sub, clientId: CUSTOMER_MOBILE_CLIENT_ID, tokenUse: 'id' }),
    { ...phone, client_id: undefined },
    { ...phone, client_id: [CUSTOMER_MOBILE_CLIENT_ID] },
  ]) {
    assert.equal((await w.customer('/api/c/boards', { claims })).status, 401, JSON.stringify(claims));
  }
  // Without the phone client in the settings, a token of it is refused, and no missing setting lets one through.
  const bare = { ...w.customerConfig, customerMobileClientId: undefined };
  const event = { requestContext: { authorizer: { jwt: { claims: { ...phone, client_id: undefined } } } } };
  assert.throws(() => authenticateCustomer(event, bare), /Sign in/);
  assert.throws(
    () => authenticateCustomer({ requestContext: { authorizer: { jwt: { claims: phone } } } }, bare),
    /Sign in/
  );
  assert.deepEqual(
    authenticateCustomer({ requestContext: { authorizer: { jwt: { claims: phone } } } }, w.customerConfig),
    { sub: w.ada.sub, client: 'phone' }
  );
});

test('the customer API only reads: any other method and any other path are nothing', async () => {
  const w = await world();
  assert.equal((await w.customer('/api/c/boards', { as: w.ada, method: 'POST' })).status, 404);
  for (const path of ['/api/c/', '/api/c/firmware', '/api/c/boards/x/y', '/api/devices', '/api/c/me/']) {
    assert.equal((await w.customer(path, { as: w.ada })).status, 404, path);
  }
});

// Ownership.

test('a customer sees their own boards and no other: by assignment id, never by thing name', async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A, 'Living room deck');
  await w.assign(w.ada, BOARD_B);
  await w.assign(w.ben, BOARD_C, 'Studio');

  const ada = await w.customer('/api/c/boards', { as: w.ada });
  assert.equal(ada.status, 200);
  assert.deepEqual(
    ada.body.boards.map((board) => board.name),
    ['Living room deck', null]
  );
  const ben = await w.customer('/api/c/boards', { as: w.ben });
  assert.deepEqual(
    ben.body.boards.map((board) => board.name),
    ['Studio']
  );

  // Nothing of the fleet, of AWS or of the board's internals is in what a customer is sent.
  for (const body of [ada.body, ben.body]) {
    const text = JSON.stringify(body);
    for (const secret of ['cranium-', 'f4:ce:36', 'mac', 'channel', 'heap', 'thing', 'job', 'certificate', 'arn:']) {
      assert.equal(text.includes(secret), false, `${secret} in ${text}`);
    }
  }

  const [first] = ada.body.boards;
  assert.match(first.id, /^[0-9a-f]{16}$/);
  const socId = BOARD_A.slice('cranium-'.length);
  const closedWindow = await w.customer(`/api/c/pairing/${socId}`, { as: w.ada });
  assert.equal(closedWindow.body.bluetoothName, null);
  w.fake.device(BOARD_A).report({ btpair: { name: 'Cranium-1A2B', passkey: null, window: true } });
  const target = await w.customer(`/api/c/pairing/${socId}`, { as: w.ada });
  assert.equal(target.status, 200, JSON.stringify(target.body));
  assert.equal(target.body.bluetoothName, 'Cranium-1A2B');
  assert.equal(JSON.stringify(target.body).includes('012345'), false, 'the BLE passkey never leaves the API');
  const deniedTarget = await w.customer(`/api/c/pairing/${socId}`, { as: w.ben });
  assert.deepEqual([deniedTarget.status, deniedTarget.body.error.code], [404, 'not_your_board']);
  assert.deepEqual(
    [first.status, first.online, first.firmware, first.update, first.rssi, first.boardName, first.location],
    [
      'online',
      true,
      { version: '1.11.2+0', confirmed: true },
      { state: 'idle', progress: 0, last: 'succeeded' },
      -58,
      'CRADA01',
      null,
    ]
  );
  assert.equal(ada.body.boards[1].status, 'new');
  // How long a board may stay silent before it counts as offline, and how long it had been when this was
  // answered: the page times its next read by them. A board that never reported says neither.
  assert.deepEqual([first.window, first.silent], [90, 60]);
  assert.deepEqual([ada.body.boards[1].window, ada.body.boards[1].silent], [null, null]);
  // With the light heartbeat of firmware 1.20.4 its time is 13 s, on its own page as in the list.
  w.fake.device(BOARD_A).report({ fw: { version: '1.20.4+0', confirmed: true }, beat: 5 });
  w.advance(4000);
  const [beating] = (await w.customer('/api/c/boards', { as: w.ada })).body.boards;
  assert.deepEqual([beating.online, beating.window, beating.silent], [true, 13, 4]);
  const own = (await w.customer(`/api/c/boards/${first.id}`, { as: w.ada })).body.board;
  assert.deepEqual([own.online, own.window, own.silent], [true, 13, 4]);
  w.advance(9000);
  const [gone] = (await w.customer('/api/c/boards', { as: w.ada })).body.boards;
  assert.deepEqual([gone.online, gone.status, gone.window, gone.silent], [false, 'offline', 13, 13]);

  // Ben cannot open Ada's board, however he comes by its id, and a thing name is no id at all.
  assert.equal((await w.customer(`/api/c/boards/${first.id}`, { as: w.ada })).status, 200);
  for (const path of [`/api/c/boards/${first.id}`, `/api/c/boards/${BOARD_A}`, '/api/c/boards/0123456789abcdef']) {
    const response = await w.customer(path, { as: w.ben });
    assert.deepEqual([response.status, response.body.error.code], [404, 'not_your_board'], path);
  }
  assert.deepEqual((await w.customer('/api/c/me', { as: w.ada })).body, {
    email: 'ada@example.invalid',
    name: 'Ada',
    boards: 2,
  });
});

test('a board taken back and given to someone else gets a new id: the old one leads nowhere', async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A);
  const old = (await w.customer('/api/c/boards', { as: w.ada })).body.boards[0].id;
  assert.equal(
    (await w.console('POST', `/api/customers/${w.ada.sub}/boards/${BOARD_A}/remove`, { as: w.admin })).status,
    200
  );
  assert.deepEqual((await w.customer('/api/c/boards', { as: w.ada })).body.boards, []);
  assert.equal((await w.customer(`/api/c/boards/${old}`, { as: w.ada })).status, 404);

  await w.assign(w.ben, BOARD_A);
  const fresh = (await w.customer('/api/c/boards', { as: w.ben })).body.boards[0].id;
  assert.notEqual(fresh, old);
  assert.equal((await w.customer(`/api/c/boards/${old}`, { as: w.ben })).status, 404);
  assert.equal((await w.customer(`/api/c/boards/${old}`, { as: w.ada })).status, 404);
});

test("a board's activity: what its owner can make sense of, in typed fields, never the console's text", async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A);
  w.fake.device(BOARD_A).report({ uptime: 5, fw: { version: '1.11.3+0', confirmed: false } });
  w.fake.device(BOARD_A).report({ fw: { version: '1.11.3+0', confirmed: true } });
  w.fake.device(BOARD_A).report({
    diag: { id: 'CRADA01', mac: 'f4:ce:36:12:34:56', channel: 11, heap: { free: 900, least: 100, size: 44000 } },
  });
  w.fake.device(BOARD_A).disconnect('CONNECTION_LOST');
  w.advance(MINUTE);
  const id = (await w.customer('/api/c/boards', { as: w.ada })).body.boards[0].id;
  const { body } = await w.customer(`/api/c/boards/${id}`, { as: w.ada });
  const seen = body.activity.map((event) => `${event.kind} ${event.what}`);
  assert.ok(seen.includes('firmware changed'), seen.join(', '));
  assert.ok(seen.includes('firmware confirmed'));
  assert.ok(seen.includes('restart restarted'));
  assert.ok(seen.includes('connection disconnected'));
  assert.equal(
    seen.some((line) => line.startsWith('health')),
    false,
    "memory, channel and names are the console's"
  );
  for (const event of body.activity) {
    assert.equal(event.board, id);
    assert.equal(Object.hasOwn(event, 'text'), false);
    assert.equal(Object.hasOwn(event, 'reason'), false);
    assert.equal(Object.hasOwn(event, 'thing'), false);
  }
  const changed = body.activity.find((event) => event.what === 'changed');
  assert.deepEqual([changed.from, changed.version, changed.confirmed], ['1.11.2+0', '1.11.3+0', false]);
  // The overview's list: every board of hers, the last week.
  const overview = await w.customer('/api/c/activity', { as: w.ada });
  assert.ok(overview.body.activity.length >= 4);
  assert.deepEqual((await w.customer('/api/c/activity', { as: w.ben })).body.activity, []);
});

test('an update step names its version, taken from the job, and the job id itself is never passed on', () => {
  const event = {
    at: '2026-11-04T12:00:00.000Z',
    kind: 'update',
    what: 'step',
    state: 'downloading',
    progress: 40,
    job: 'cranium-1-12-0-b0-20261104T115500Z-0a0a',
    text: 'Downloading 1.12.0+0',
    thing: BOARD_A,
  };
  assert.deepEqual(shownEvent(event, 'abc'), {
    at: event.at,
    board: 'abc',
    kind: 'update',
    what: 'step',
    state: 'downloading',
    progress: 40,
    version: '1.12.0+0',
  });
  // The steps after the download say nothing to an owner that the result does not.
  for (const state of ['verifying', 'rebooting', 'testing', 'idle'])
    assert.equal(shownEvent({ ...event, state }, 'abc'), null);
  assert.equal(shownEvent({ ...event, kind: 'health', what: 'memory' }, 'abc'), null);
  assert.equal(shownEvent(null, 'abc'), null);
});

// The account behind the token, asked of Cognito.

test('a customer switched off stops reading within a minute; one who never set a password cannot read', async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A);
  assert.equal((await w.customer('/api/c/boards', { as: w.ada })).status, 200);
  assert.equal((await w.console('POST', `/api/customers/${w.ada.sub}/disable`, { as: w.admin })).status, 200);
  // The answer from a moment ago still counts, for at most a minute.
  assert.equal((await w.customer('/api/c/boards', { as: w.ada })).status, 200);
  w.advance(MINUTE);
  const refused = await w.customer('/api/c/boards', { as: w.ada });
  assert.deepEqual([refused.status, refused.body.error.code], [403, 'account_inactive']);
  assert.equal((await w.console('POST', `/api/customers/${w.ada.sub}/enable`, { as: w.admin })).status, 200);
  w.advance(MINUTE);
  assert.equal((await w.customer('/api/c/boards', { as: w.ada })).status, 200);

  const invited = w.addCustomer('cleo', { status: 'FORCE_CHANGE_PASSWORD' });
  assert.equal((await w.customer('/api/c/boards', { as: invited })).status, 403);
  // An account that is gone from the pool is refused like one that is switched off.
  w.store.removeCustomer(w.ben.sub);
  assert.equal((await w.customer('/api/c/boards', { as: w.ben })).status, 403);
});

test('when Cognito cannot be asked and there is no answer from the last minute, the request fails', async () => {
  const w = await world();
  w.store.failNext('getCustomer');
  const failed = await w.customer('/api/c/boards', { as: w.ada });
  assert.deepEqual([failed.status, failed.body.error.code], [503, 'unavailable']);
  assert.ok(w.logs.some((line) => line.event === 'live_check_failed'));
  assert.equal((await w.customer('/api/c/boards', { as: w.ada })).status, 200);
});

// The console's Customers routes.

test('only a release manager sees the customers, and an invitation is on record either way', async () => {
  const w = await world();
  const denied = await w.console('GET', '/api/customers', { as: w.viewer });
  assert.deepEqual([denied.status, denied.body.error.code], [403, 'release_manager_required']);
  const listed = await w.console('GET', '/api/customers', { as: w.admin });
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.customers.map((customer) => [customer.email, customer.status]),
    [
      ['ada@example.invalid', 'active'],
      ['ben@example.invalid', 'active'],
    ]
  );
  assert.equal(listed.body.siteUrl, 'https://customer.example/');

  const byViewer = await w.console('POST', '/api/customers', { as: w.viewer, body: { email: 'dee@example.invalid' } });
  assert.equal(byViewer.status, 403);
  assert.equal(w.store.invitations.length, 0);

  const invited = await w.console('POST', '/api/customers', {
    as: w.admin,
    body: { email: ' Dee@Example.INVALID ', name: 'Dee' },
  });
  assert.equal(invited.status, 201);
  assert.deepEqual(
    [invited.body.customer.email, invited.body.customer.status, invited.body.customer.name],
    ['dee@example.invalid', 'invited', 'Dee']
  );
  assert.deepEqual(w.store.invitations, [{ email: 'dee@example.invalid', resent: false }]);

  const again = await w.console('POST', '/api/customers', { as: w.admin, body: { email: 'dee@example.invalid' } });
  assert.deepEqual([again.status, again.body.error.code], [409, 'customer_exists']);
  const bad = await w.console('POST', '/api/customers', { as: w.admin, body: { email: 'not an address' } });
  assert.deepEqual([bad.status, bad.body.error.code], [400, 'invalid_email']);

  assert.deepEqual(auditOf(w), [
    ['customer.create', 'denied', '', 'release_manager_required'],
    ['customer.create', 'ok', invited.body.customer.id, ''],
    ['customer.create', 'rejected', '', 'customer_exists'],
    ['customer.create', 'rejected', '', 'invalid_email'],
  ]);
  assert.equal(w.fake.auditLog()[1].detail.email, 'dee@example.invalid');
  assert.equal(w.fake.auditLog()[1].actor.email, 'admin@example.invalid');
});

test('an invitation waits for the customer site to have an address, and can be sent again until it is used', async () => {
  const early = await world({ siteUrl: '' });
  const refused = await early.console('POST', '/api/customers', {
    as: early.admin,
    body: { email: 'dee@example.invalid' },
  });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'customer_site_has_no_address']);
  assert.equal(early.store.invitations.length, 0);

  const w = await world();
  const { body } = await w.console('POST', '/api/customers', { as: w.admin, body: { email: 'dee@example.invalid' } });
  const id = body.customer.id;
  assert.equal((await w.console('POST', `/api/customers/${id}/resend`, { as: w.admin })).status, 200);
  assert.deepEqual(
    w.store.invitations.map((sent) => sent.resent),
    [false, true]
  );
  w.store.confirm(id);
  const used = await w.console('POST', `/api/customers/${id}/resend`, { as: w.admin });
  assert.deepEqual([used.status, used.body.error.code], [409, 'customer_not_invited']);
  assert.deepEqual(
    auditOf(w).map(([action, outcome]) => `${action} ${outcome}`),
    ['customer.create ok', 'customer.resend ok', 'customer.resend rejected']
  );
});

test('a board has one owner: assigning is checked, and every assignment and return is on record', async () => {
  const w = await world();
  const path = (customer) => `/api/customers/${customer.sub}/boards`;
  const viewerTry = await w.console('POST', path(w.ada), { as: w.viewer, body: { thing: BOARD_A } });
  assert.equal(viewerTry.status, 403);
  await w.assign(w.ada, BOARD_A, 'Deck');

  const cases = [
    [w.ben, { thing: BOARD_A }, 409, 'board_taken'],
    [w.ada, { thing: BOARD_A }, 409, 'already_assigned'],
    [w.ada, { thing: 'cranium-0000000000000099' }, 404, 'unknown_device'],
    [w.ada, { thing: 'not-a-board' }, 400, 'invalid_thing'],
    [w.ada, { thing: BOARD_B, label: 'x'.repeat(41) }, 400, 'invalid_label'],
    [{ sub: '00000000-0000-4000-8000-00000000abcd' }, { thing: BOARD_B }, 404, 'unknown_customer'],
  ];
  for (const [customer, body, status, code] of cases) {
    const response = await w.console('POST', path(customer), { as: w.admin, body });
    assert.deepEqual([response.status, response.body.error?.code], [status, code], JSON.stringify(body));
  }
  assert.equal(
    (await w.console('POST', '/api/customers/nobody/boards', { as: w.admin, body: { thing: BOARD_B } })).status,
    400
  );

  const notHers = await w.console('POST', `/api/customers/${w.ben.sub}/boards/${BOARD_A}/remove`, { as: w.admin });
  assert.deepEqual([notHers.status, notHers.body.error.code], [404, 'not_assigned']);
  const back = await w.console('POST', `/api/customers/${w.ada.sub}/boards/${BOARD_A}/remove`, { as: w.admin });
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.customer.boards, []);

  const entries = w.fake.auditLog();
  assert.deepEqual(
    entries.map((entry) => `${entry.action} ${entry.outcome} ${entry.detail.code ?? ''}`.trim()),
    [
      'customer.assign denied release_manager_required',
      'customer.assign ok',
      'customer.assign rejected board_taken',
      'customer.assign rejected already_assigned',
      'customer.assign rejected unknown_device',
      'customer.assign rejected invalid_thing',
      'customer.assign rejected invalid_label',
      'customer.assign rejected unknown_customer',
      'customer.assign rejected invalid_customer',
      'customer.unassign rejected not_assigned',
      'customer.unassign ok',
    ]
  );
  const assigned = entries[1];
  assert.deepEqual(
    [assigned.target, assigned.detail.customer, assigned.detail.email, assigned.detail.label],
    [BOARD_A, w.ada.sub, 'ada@example.invalid', 'Deck']
  );
  // Whose the board was and is (docs/audit-diff.md).
  assert.deepEqual(assigned.changes, [
    { field: 'owner', from: null, to: 'ada@example.invalid' },
    { field: 'label', from: null, to: 'Deck' },
  ]);
  assert.deepEqual(entries.at(-1).changes, [{ field: 'owner', from: 'ada@example.invalid', to: null }]);
});

test('a staff member uses customer views under their own identity and can claim only a present unassigned board', async () => {
  const w = await world();
  const boardId = BOARD_C.slice('cranium-'.length);
  w.fake.device(BOARD_C).report({ btpair: { name: 'Cranium-ABCD', window: true } });

  const claimed = await w.console('POST', '/api/customers/self/boards/claim', {
    as: w.admin,
    body: { boardId },
  });
  assert.deepEqual([claimed.status, claimed.body.board], [200, { id: boardId, claimed: true }], JSON.stringify(w.logs));

  const staffBoards = await w.customer('/api/c/staff/boards', { as: w.admin });
  assert.equal(staffBoards.status, 200);
  assert.equal(staffBoards.body.boards.length, 1);
  const staffRef = staffBoards.body.boards[0].id;
  assert.equal((await w.customer('/api/c/boards', { as: w.admin })).status, 401);
  assert.equal((await w.customer('/api/c/staff/boards', { as: w.ada })).status, 401);

  await w.assign(w.ada, BOARD_A);
  const otherRef = (await w.customer('/api/c/boards', { as: w.ada })).body.boards[0].id;
  const crossAccount = await w.customer(`/api/c/staff/boards/${otherRef}`, { as: w.admin });
  assert.deepEqual([crossAccount.status, crossAccount.body.error.code], [404, 'not_your_board']);
  assert.equal((await w.customer(`/api/c/staff/boards/${staffRef}`, { as: w.admin })).status, 200);

  const viewerTry = await w.console('POST', '/api/customers/self/boards/claim', {
    as: w.viewer,
    body: { boardId: BOARD_B.slice('cranium-'.length) },
  });
  assert.equal(viewerTry.status, 403);
  assert.equal(
    w.fake.auditLog().some((entry) => entry.action === 'customer.assign_self'),
    true
  );
});

test('staff customer reads stop after the account is disabled or removed from its current group', async () => {
  const w = await world();
  assert.equal((await w.customer('/api/c/staff/boards', { as: w.admin })).status, 200);

  w.fake.user(w.admin.sub).setGroups([]);
  w.advance(60_000);
  const removed = await w.customer('/api/c/staff/boards', { as: w.admin });
  assert.deepEqual([removed.status, removed.body.error.code], [403, 'forbidden']);

  const other = await world();
  assert.equal((await other.customer('/api/c/staff/boards', { as: other.admin })).status, 200);
  other.fake.user(other.admin.sub).disable();
  other.advance(60_000);
  const disabled = await other.customer('/api/c/staff/boards', { as: other.admin });
  assert.deepEqual([disabled.status, disabled.body.error.code], [403, 'account_inactive']);
});

test('staff cannot self-assign without a fresh button pairing window or take an assigned board', async () => {
  const w = await world();
  const boardId = BOARD_C.slice('cranium-'.length);
  const noWindow = await w.console('POST', '/api/customers/self/boards/claim', {
    as: w.admin,
    body: { boardId },
  });
  assert.deepEqual([noWindow.status, noWindow.body.error.code], [409, 'pairing_window_closed']);
  assert.equal((await w.customer('/api/c/staff/boards', { as: w.admin })).body.boards.length, 0);

  await w.assign(w.ada, BOARD_A);
  w.fake.device(BOARD_A).report({ btpair: { name: 'Cranium-A1A1', window: true } });
  const taken = await w.console('POST', '/api/customers/self/boards/claim', {
    as: w.admin,
    body: { boardId: BOARD_A.slice('cranium-'.length) },
  });
  assert.deepEqual([taken.status, taken.body.error.code], [404, 'unknown_device']);
});

test('switching a customer off and on is on record, and the list says which they are', async () => {
  const w = await world();
  assert.equal((await w.console('POST', `/api/customers/${w.ben.sub}/disable`, { as: w.viewer })).status, 403);
  const off = await w.console('POST', `/api/customers/${w.ben.sub}/disable`, { as: w.admin });
  assert.deepEqual([off.status, off.body.customer.status], [200, 'disabled']);
  assert.equal(w.store.customer(w.ben.sub).enabled, false);
  const listed = (await w.console('GET', '/api/customers', { as: w.admin })).body.customers;
  assert.equal(listed.find((customer) => customer.id === w.ben.sub).status, 'disabled');
  const on = await w.console('POST', `/api/customers/${w.ben.sub}/enable`, { as: w.admin });
  assert.deepEqual([on.status, on.body.customer.status], [200, 'active']);
  // A refusal before the handler runs has no target, as on every route: the entry names who asked.
  assert.deepEqual(
    auditOf(w).map(([action, outcome, target]) => [action, outcome, target]),
    [
      ['customer.disable', 'denied', ''],
      ['customer.disable', 'ok', w.ben.sub],
      ['customer.enable', 'ok', w.ben.sub],
    ]
  );
  assert.deepEqual(
    w.fake.auditLog().map((entry) => entry.changes ?? null),
    [
      null,
      [{ field: 'account', from: 'enabled', to: 'disabled' }],
      [{ field: 'account', from: 'disabled', to: 'enabled' }],
    ]
  );
});

test('an account gone from the pool still shows with its boards, so that they can be taken back', async () => {
  const w = await world();
  await w.assign(w.ben, BOARD_C);
  w.store.removeCustomer(w.ben.sub);
  const listed = (await w.console('GET', '/api/customers', { as: w.admin })).body.customers;
  const gone = listed.find((customer) => customer.id === w.ben.sub);
  assert.deepEqual([gone.status, gone.email, gone.boards.map((board) => board.thing)], ['gone', '', [BOARD_C]]);
  const back = await w.console('POST', `/api/customers/${w.ben.sub}/boards/${BOARD_C}/remove`, { as: w.admin });
  assert.equal(back.status, 200);
  assert.equal(w.store.ownership(BOARD_C).owner, undefined);
});

test("the apps' release managers read the customers; every change stays on the website, and an API token is refused", async () => {
  const w = await world();
  const phone = accessClaims({
    sub: w.admin.sub,
    groups: ['release-managers'],
    clientId: 'localmobile',
    authTime: Math.floor(w.clock.ms / 1000),
  });
  const read = await w.console('GET', '/api/customers', { claims: phone });
  assert.equal(read.status, 200);
  const change = await w.console('POST', '/api/customers', { claims: phone, body: { email: 'dee@example.invalid' } });
  assert.deepEqual([change.status, change.body.error.code], [403, 'phone_not_allowed']);
  const made = await w.console('POST', '/api/tokens', { as: w.admin, body: { name: 'script' } });
  assert.equal(made.status, 201);
  const viaToken = await w.consoleApp(
    apiEvent('GET', '/api/t/customers', { headers: { authorization: `Bearer ${made.body.token}` } })
  );
  assert.equal(viaToken.statusCode, 403);
  assert.equal(JSON.parse(viaToken.body).error.code, 'token_not_allowed');
});

test('in the apps, only a release manager sees the team and the customers: a viewer is refused', async () => {
  const w = await world();
  const viewer = accessClaims({
    sub: w.viewer.sub,
    groups: ['viewers'],
    clientId: 'localmobile',
    authTime: Math.floor(w.clock.ms / 1000),
  });
  for (const path of ['/api/customers', '/api/team']) {
    const read = await w.console('GET', path, { claims: viewer });
    assert.deepEqual([read.status, read.body.error.code], [403, 'release_manager_required'], path);
  }
});

test('a deployment with no customer pool says so, and changes nothing', async () => {
  const w = createCustomerWorld({ customers: false });
  const admin = w.addStaff('admin', ['release-managers']);
  const listed = await w.console('GET', '/api/customers', { as: admin });
  assert.deepEqual([listed.status, listed.body], [200, { configured: false, siteUrl: '', customers: [] }]);
  const invite = await w.console('POST', '/api/customers', { as: admin, body: { email: 'dee@example.invalid' } });
  assert.deepEqual([invite.status, invite.body.error.code], [409, 'customers_not_set_up']);
});

// Configuration.

test('the customer API needs all of its settings, and the console only the pool and the address', () => {
  const env = {
    AWS_REGION: 'us-east-1',
    STATE_TABLE: 'local-state',
    EVENTS_TABLE: 'local-events',
    AUDIT_TABLE: 'local-audit',
    CUSTOMER_POOL_ID: CUSTOMER_POOL_ID,
    CUSTOMER_CLIENT_ID: CUSTOMER_CLIENT_ID,
    CUSTOMER_MOBILE_CLIENT_ID: CUSTOMER_MOBILE_CLIENT_ID,
    USER_POOL_ID: 'us-east-1_local',
    USER_POOL_CLIENT_ID: 'localclient',
    MOBILE_CLIENT_ID: 'localmobile',
  };
  const config = loadCustomerApiConfig(env);
  assert.equal(config.issuer, `https://cognito-idp.us-east-1.amazonaws.com/${CUSTOMER_POOL_ID}`);
  assert.equal(config.customerMobileClientId, CUSTOMER_MOBILE_CLIENT_ID);
  assert.equal(config.staffClientId, 'localclient');
  assert.equal(config.staffMobileClientId, 'localmobile');
  for (const name of Object.keys(env)) {
    assert.throws(() => loadCustomerApiConfig({ ...env, [name]: '' }), new RegExp(name));
  }
  assert.equal(loadCustomerAdminConfig({}), null);
  assert.deepEqual(
    { ...loadCustomerAdminConfig({ CUSTOMER_POOL_ID }) },
    { customerPoolId: CUSTOMER_POOL_ID, siteUrl: '', mobileClientId: '' }
  );
  assert.equal(
    loadCustomerAdminConfig({ CUSTOMER_POOL_ID, CUSTOMER_MOBILE_CLIENT_ID }).mobileClientId,
    CUSTOMER_MOBILE_CLIENT_ID
  );
  assert.throws(
    () => loadCustomerAdminConfig({ CUSTOMER_POOL_ID, CUSTOMER_MOBILE_CLIENT_ID: 'not a client' }),
    /CUSTOMER_MOBILE_CLIENT_ID/
  );
  assert.equal(
    loadCustomerAdminConfig({ CUSTOMER_POOL_ID, CUSTOMER_SITE_URL: 'https://cranium.example/' }).siteUrl,
    'https://cranium.example/'
  );
  for (const url of [
    'http://cranium.example/',
    'https://cranium.example',
    'https://cranium.example/x',
    'javascript:x',
  ]) {
    assert.throws(() => loadCustomerAdminConfig({ CUSTOMER_POOL_ID, CUSTOMER_SITE_URL: url }), /CUSTOMER_SITE_URL/);
  }
});

test("the console's API takes the customer store beside its own adapter, and names no customer method twice", async () => {
  const fake = createFakeAws();
  const store = createFakeCustomers();
  for (const name of Object.keys(store)) {
    if (
      typeof store[name] === 'function' &&
      !['failNext', 'addCustomer', 'customer', 'confirm', 'removeCustomer', 'ownership'].includes(name)
    ) {
      assert.equal(Object.hasOwn(fake, name), false, name);
    }
  }
  const app = createApp({
    aws: { ...fake, ...store },
    config: { ...loadConfig(fakeEnv()), customers: { customerPoolId: CUSTOMER_POOL_ID, siteUrl: '' } },
    log: () => {},
  });
  fake.addUser({
    sub: '00000000-0000-4000-8000-000000000001',
    email: 'a@example.invalid',
    groups: ['release-managers'],
  });
  const claims = accessClaims({ sub: '00000000-0000-4000-8000-000000000001', groups: ['release-managers'] });
  const response = await app(apiEvent('GET', '/api/customers', { claims }));
  assert.equal(response.statusCode, 200);
});

// The status view, and a reset of the password and a removal (console 2.17.0).

test("the list has each customer's state from Cognito: enabled, confirmed and the authenticator", async () => {
  const w = await world();
  w.store.setMfa(w.ada.sub, true);
  const { body } = await w.console('GET', '/api/customers', { as: w.admin });
  const ada = body.customers.find((customer) => customer.id === w.ada.sub);
  const ben = body.customers.find((customer) => customer.id === w.ben.sub);
  assert.deepEqual([ada.enabled, ada.confirmed, ada.mfa], [true, true, true]);
  assert.deepEqual([ben.enabled, ben.confirmed, ben.mfa], [true, true, false]);
});

test("reset a customer's password: Cognito e-mails a code, nobody here sees a password; refused while invited", async () => {
  const w = await world();
  const reset = await w.console('POST', `/api/customers/${w.ada.sub}/reset-password`, { as: w.admin, body: {} });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.body.customer.status, 'reset');
  assert.deepEqual(w.store.codes, [{ email: 'ada@example.invalid' }]);
  const viewer = await w.console('POST', `/api/customers/${w.ben.sub}/reset-password`, { as: w.viewer, body: {} });
  assert.equal(viewer.status, 403);
  const invited = await w.console('POST', '/api/customers', { as: w.admin, body: { email: 'cat@example.invalid' } });
  const early = await w.console('POST', `/api/customers/${invited.body.customer.id}/reset-password`, {
    as: w.admin,
    body: {},
  });
  assert.deepEqual([early.status, early.body.error.code], [409, 'customer_not_signed_in']);
  await w.console('POST', `/api/customers/${w.ben.sub}/disable`, { as: w.admin, body: {} });
  const off = await w.console('POST', `/api/customers/${w.ben.sub}/reset-password`, { as: w.admin, body: {} });
  assert.deepEqual([off.status, off.body.error.code], [409, 'customer_disabled']);
  const entry = w.fake.auditLog().find((item) => item.action === 'customer.reset_password' && item.outcome === 'ok');
  assert.deepEqual(entry.changes, [{ field: 'account', from: 'active', to: 'reset' }]);
  assert.equal(/password"\s*:|Temporary/i.test(JSON.stringify([w.fake.auditLog(), w.logs, reset.body])), false);
});

test('remove a customer: the account is deleted and its boards stay listed under it, to be taken back', async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A, 'Deck');
  const removed = await w.console('POST', `/api/customers/${w.ada.sub}/remove`, { as: w.admin, body: {} });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.customer.status, 'gone');
  assert.equal(w.store.customer(w.ada.sub), null);
  const listed = (await w.console('GET', '/api/customers', { as: w.admin })).body.customers;
  assert.deepEqual(
    listed
      .filter((customer) => customer.status === 'gone')
      .map((customer) => customer.boards.map((board) => board.thing)),
    [[BOARD_A]]
  );
  const again = await w.console('POST', `/api/customers/${w.ada.sub}/remove`, { as: w.admin, body: {} });
  assert.deepEqual([again.status, again.body.error.code], [404, 'unknown_customer']);
  const entry = w.fake.auditLog().find((item) => item.action === 'customer.remove' && item.outcome === 'ok');
  assert.deepEqual(entry.changes, [{ field: 'account', from: 'active', to: null }]);
  assert.equal((await w.console('POST', `/api/customers/${w.ben.sub}/remove`, { as: w.viewer, body: {} })).status, 403);
});

test('a name a customer set themselves is clamped: no control or direction characters, folded spaces, 60 characters', () => {
  assert.equal(clampedName('Ada Lovelace'), 'Ada Lovelace');
  assert.equal(clampedName('\u202Eevil\u202C  name\n\t\u0000x\u2028y'), 'evil name x y');
  assert.equal([...clampedName('é'.repeat(100))].length, 60);
  assert.equal(clampedName(undefined), '');
  assert.equal(clampedName({ toString: () => 'x' }), '');
});

test('a board given to another customer shows them none of its activity from before it was theirs', async () => {
  const w = await world();
  await w.assign(w.ada, BOARD_A);
  w.fake.device(BOARD_A).report({ uptime: 5, fw: { version: '1.11.3+0', confirmed: false } });
  w.fake.device(BOARD_A).disconnect('CONNECTION_LOST');
  w.advance(MINUTE);
  assert.ok((await w.customer('/api/c/activity', { as: w.ada })).body.activity.length >= 2);
  assert.equal(
    (await w.console('POST', `/api/customers/${w.ada.sub}/boards/${BOARD_A}/remove`, { as: w.admin })).status,
    200
  );
  w.advance(MINUTE);
  await w.assign(w.ben, BOARD_A);
  const id = (await w.customer('/api/c/boards', { as: w.ben })).body.boards[0].id;
  assert.deepEqual((await w.customer(`/api/c/boards/${id}`, { as: w.ben })).body.activity, []);
  assert.deepEqual((await w.customer('/api/c/activity', { as: w.ben })).body.activity, []);
  const health = (await w.customer('/api/c/boards', { as: w.ben })).body.boards[0].health;
  assert.deepEqual(health?.restarts7d ?? [], []);
  assert.equal(health?.unexpectedRestarts7d ?? 0, 0);
  // What happens to it from then on is Ben's to see.
  w.advance(MINUTE);
  w.fake.device(BOARD_A).disconnect('CONNECTION_LOST');
  w.advance(MINUTE);
  assert.ok((await w.customer(`/api/c/boards/${id}`, { as: w.ben })).body.activity.length >= 1);
});
