/**
 * Tests for the local preview, and through it for the one place where the web console
 * and the API meet.
 *
 * The preview serves the real page and the real API handler. The tests sign in with
 * the console's own code (web/src/site/assets/core.js), read every answer of the API
 * with the console's own client, and compare what the client made of an answer with
 * what the API sent. A field that one side renames or drops shows up here.
 *
 * Run with `node --test` in cloud/dev. No network beyond the loopback address, no AWS.
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { deviceFromShadow } from '../api/src/lib/shadow.mjs';
import { deriveTimeline } from '../api/src/lib/timeline.mjs';
import { PREVIEW_CODE, PREVIEW_PASSWORD, SCENARIOS, UsageError, createPreview, parseArguments } from './preview.mjs';

// The console's script, loaded as the browser loads it (web/test/core.test.mjs says
// why it goes through a data: address).
const source = readFileSync(new URL('../web/src/site/assets/core.js', import.meta.url));
const core = await import(`data:text/javascript;base64,${source.toString('base64')}`);

const FIXTURES = new URL('../api/test/fixtures/', import.meta.url);
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

const fixture = (file) => readFileSync(new URL(file, FIXTURES));
const pick = (object, ...names) => Object.fromEntries(names.map((name) => [name, object[name]]));

/**
 * A preview on two free ports. Its clock stands still unless the test moves it, apart
 * from one millisecond for every look at it, so that no two things happen at once.
 */
async function start(t, options = {}) {
  const clock = { ms: Date.UTC(2026, 9, 10, 22, 15, 0) };
  const now = () => {
    clock.ms += 1;
    return clock.ms;
  };
  const preview = await createPreview({ port: 0, now, ...options });
  t.after(() => preview.stop());
  return { preview, clock, origin: preview.consoleUrl.slice(0, -1) };
}

/** The sign-in settings in the page, read the way the console reads them. */
async function settings(origin) {
  const page = await (await fetch(`${origin}/`)).text();
  const content = /<meta name="cranium-config" content="([^"]*)">/.exec(page)[1];
  return core.readConfig(content.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
}

/** A request for an authorization code as the console builds it, with changes. */
function authorization(config, changes = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const fields = {
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state: randomBytes(32).toString('base64url'),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...changes,
  };
  for (const [name, value] of Object.entries(fields)) if (value === undefined) delete fields[name];
  return { verifier, fields, url: `${config.loginOrigin}/oauth2/authorize?${new URLSearchParams(fields)}` };
}

function redeem(config, code, verifier, changes = {}) {
  return fetch(`${config.loginOrigin}/oauth2/token`, {
    method: 'POST',
    headers: FORM,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
      ...changes,
    }),
  });
}

/** Sign in by hand, as a browser would: authorize, follow the redirect, redeem the code. */
async function accessToken(origin) {
  const config = await settings(origin);
  const { verifier, url } = authorization(config);
  const back = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location'));
  return (await (await redeem(config, back.searchParams.get('code'), verifier)).json()).access_token;
}

/** One request to the API with a token, as { status, headers, body }. */
async function call(origin, token, method, path, body) {
  const headers = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

/** The body of an upload of a fixture image. */
function image(file, fields = {}) {
  return { filename: 'zephyr.signed.bin', data: fixture(file).toString('base64'), ...fields };
}

/** The pieces of a browser tab that the console's sign-in code uses. */
function browserTab(hash) {
  const stored = new Map();
  const location = {
    search: '',
    hash,
    pathname: '/',
    assigned: null,
    assign(url) {
      location.assigned = url;
    },
  };
  return {
    stored,
    location,
    storage: {
      getItem: (key) => (stored.has(key) ? stored.get(key) : null),
      setItem: (key, value) => stored.set(key, String(value)),
      removeItem: (key) => stored.delete(key),
      clear: () => stored.clear(),
    },
    history: {
      replaceState(_state, _title, address) {
        location.search = '';
        location.replaced = address;
      },
    },
  };
}

/** The little of XMLHttpRequest that the console's upload uses, carried out with fetch. */
function requestTo(origin) {
  return class {
    constructor() {
      this.headers = {};
      this.upload = {};
    }

    open(method, path) {
      this.method = method;
      this.path = path;
    }

    setRequestHeader(name, value) {
      this.headers[name] = value;
    }

    getResponseHeader(name) {
      return this.answer.headers.get(name);
    }

    send(body) {
      const { method, headers } = this;
      fetch(`${origin}${this.path}`, { method, headers, body }).then(
        async (answer) => {
          this.answer = answer;
          this.status = answer.status;
          this.responseText = await answer.text();
          this.upload.onload();
          this.onload();
        },
        () => this.onerror()
      );
    }
  };
}

/**
 * Sign in with the console's own code and return its API client. `sent` receives the
 * body of every answer as the API sent it.
 */
async function consoleClient(origin, clock, sent) {
  const config = await settings(origin);
  const tab = browserTab('#/devices');
  const auth = core.createAuth({
    config,
    storage: tab.storage,
    location: tab.location,
    history: tab.history,
    fetch,
    crypto: webcrypto,
    now: () => clock.ms,
  });

  // Without a session the console asks on its own page; this goes by the AWS sign-in page.
  assert.deepEqual(await auth.resume(), { status: 'sign-in' });
  await auth.signIn('#/devices');
  const reply = await fetch(tab.location.assigned, { redirect: 'manual' });
  assert.equal(reply.status, 302);
  tab.location.search = new URL(reply.headers.get('location')).search;
  assert.deepEqual(await auth.resume('#/overview'), { status: 'signed-in', route: '#/devices' });

  const api = core.createApi({
    auth,
    crypto: webcrypto,
    clock: core.createClock(() => clock.ms),
    XMLHttpRequest: requestTo(origin),
    onUnauthorized: () => assert.fail('the API refused the token of the console'),
    async fetch(path, init) {
      const response = await fetch(`${origin}${path}`, init);
      sent.push(await response.clone().json());
      return response;
    },
  });
  return { api, auth, tab, config };
}

/** The error that a call of the console's client ends with. */
function failure(promise) {
  return promise.then(
    () => assert.fail('the call went through'),
    (error) => error
  );
}

test('the command line: defaults, both spellings of an option, nothing unknown', () => {
  assert.deepEqual(parseArguments([]), {
    scenario: 'empty',
    viewer: false,
    live: false,
    home: false,
    customer: false,
    verbose: false,
    help: false,
    host: '127.0.0.1',
    port: 8787,
    repeatedCancel: 'refused',
  });
  assert.equal(parseArguments(['--customer']).customer, true);
  assert.equal(parseArguments(['--scenario', 'revoked']).scenario, 'revoked');
  const options = parseArguments(['--scenario=downloading', '--viewer', '--live', '--port=9000']);
  assert.deepEqual(pick(options, 'scenario', 'viewer', 'live', 'port'), {
    scenario: 'downloading',
    viewer: true,
    live: true,
    port: 9000,
  });
  assert.equal(parseArguments(['--home']).home, true);
  assert.equal(parseArguments(['-h']).help, true);
  assert.equal(parseArguments(['--repeated-cancel', 'accepted']).repeatedCancel, 'accepted');
  assert.equal(parseArguments(['--repeated-cancel=ignored']).repeatedCancel, 'ignored');

  for (const argv of [
    ['--bind', '0.0.0.0'],
    ['--port'],
    ['--port', 'http'],
    ['--scenario'],
    ['revoked'],
    ['--repeated-cancel'],
  ]) {
    assert.throws(() => parseArguments(argv), UsageError, argv.join(' '));
  }
});

test('the preview refuses to listen anywhere but on a loopback address', async (t) => {
  const elsewhere = ['0.0.0.0', '192.168.1.20', '10.0.0.1', '::', '::1', 'localhost', '', '127.0.0.1.example'];
  for (const host of elsewhere) {
    await assert.rejects(createPreview({ host, port: 0 }), UsageError, host);
  }
  await assert.rejects(createPreview({ scenario: 'no-such-scenario', port: 0 }), UsageError);
  await assert.rejects(createPreview({ port: 70000 }), UsageError);

  const { preview } = await start(t);
  assert.equal(new URL(preview.consoleUrl).hostname, '127.0.0.1');
  assert.equal(new URL(preview.loginOrigin).hostname, '127.0.0.1');
});

test('a request that is not addressed to the preview itself is turned away', async (t) => {
  const { preview } = await start(t);
  // What a page elsewhere sends once it has pointed a host name of its own at 127.0.0.1.
  const status = (address, path) =>
    new Promise((resolve, reject) => {
      const { hostname, port } = new URL(address);
      httpRequest({ host: hostname, port, path, headers: { host: 'console.example' } }, (response) =>
        resolve(response.statusCode)
      )
        .on('error', reject)
        .end();
    });
  assert.equal(await status(preview.consoleUrl, '/'), 403);
  assert.equal(await status(preview.consoleUrl, '/api/me'), 403);
  assert.equal(await status(preview.loginOrigin, '/oauth2/authorize'), 403);
});

test('the gateway has the routes of the HTTP API, and the rest goes to the web function', async (t) => {
  const { origin } = await start(t);
  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  const html = await page.text();
  const assets = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.equal(assets.length, 4);
  for (const asset of assets) assert.equal((await fetch(`${origin}${asset}`)).status, 200, asset);

  // No route of its own: the default route takes these to the web function, which
  // answers with its security headers. Only GET is answered, so that a HEAD gets a 405.
  const unclaimed = [
    ['GET', '/assets', 404],
    ['GET', '/api', 404],
    ['GET', '/index.html', 404],
    ['GET', '/favicon.ico', 404],
    ['GET', '/oauth2/authorize', 404],
    ['POST', '/', 405],
    ['HEAD', '/', 405],
    ['HEAD', '/assets/app.css', 405],
    ['DELETE', '/assets/app.css', 405],
    ['DELETE', '/api/me', 405],
    ['PUT', '/firmware', 405],
  ];
  for (const [method, path, status] of unclaimed) {
    const answer = await fetch(`${origin}${path}`, { method });
    assert.equal(answer.status, status, `${method} ${path}`);
    assert.match(answer.headers.get('content-security-policy'), /default-src 'none'/, `${method} ${path}`);
    assert.match(answer.headers.get('strict-transport-security'), /max-age=/, `${method} ${path}`);
    if (method !== 'HEAD') assert.match(await answer.text(), /^(?:Not found|Method not allowed)\n$/);
  }

  // A route of the web function with a path it does not know: the function answers.
  for (const path of ['/assets/000000000000/app.css', '/assets/']) {
    const unknown = await fetch(`${origin}${path}`);
    assert.equal(unknown.status, 404, path);
    assert.equal(await unknown.text(), 'Not found\n');
  }
  // A route of the API: the authorizer comes first, then the function says what it has not. PUT is
  // one of its methods too, for a release's note.
  assert.equal((await fetch(`${origin}/api/`)).status, 401);
  assert.equal((await fetch(`${origin}/api/firmware/1.0.0%2B0/notes`, { method: 'PUT' })).status, 401);
  const missing = await call(origin, await accessToken(origin), 'GET', '/api/');
  assert.deepEqual([missing.status, missing.body.error.code], [404, 'not_found']);
});

test('--home serves the home page through the web function, and the console stays out of it', async (t) => {
  const { origin } = await start(t, { home: true });

  // The project's page, at / and at /about.
  for (const path of ['/', '/about']) {
    const page = await fetch(`${origin}${path}`);
    assert.equal(page.status, 200, path);
    const policy = page.headers.get('content-security-policy');
    assert.doesNotMatch(policy, /script-src|connect-src/);
    assert.match(policy, /img-src 'self' data:/);
    const html = await page.text();
    assert.match(html, /Keep your board\./);
    assert.doesNotMatch(html, /cranium-config|<script|%LOGIN%/);
    // Its stylesheet and its images, the render among them, each candidate of a srcset too (the page may show
    // one more than once). An image comes out of the function as base64 and leaves as bytes, and its first
    // bytes must be those of the type its header names.
    const addresses = [...html.matchAll(/\s(href|src|srcset)="([^"]*)"/g)].flatMap(([, attribute, value]) =>
      attribute === 'srcset' ? value.split(',').map((one) => one.trim().split(/\s+/)[0]) : [value]
    );
    const assets = [...new Set(addresses.filter((address) => address.startsWith('/assets/')))];
    const names = assets.map((asset) => asset.split('/').pop());
    assert.ok(names.includes('home.css') && names.includes('home.render.jpg'), names.join(' '));
    for (const name of names) assert.match(name, /^home\.(?:css|[a-z0-9][a-z0-9._-]*\.(?:jpg|png))$/);
    const signatures = {
      'image/jpeg': [0xff, 0xd8, 0xff],
      'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    };
    for (const asset of assets) {
      const file = await fetch(`${origin}${asset}`);
      assert.equal(file.status, 200, asset);
      if (asset.endsWith('.css')) {
        assert.equal(file.headers.get('content-type'), 'text/css; charset=utf-8', asset);
        await file.text();
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = Object.keys(signatures).find((one) => signatures[one].every((byte, at) => bytes[at] === byte));
      assert.equal(file.headers.get('content-type'), type ?? 'neither a JPEG nor a PNG', asset);
    }
  }

  const { origin: consoleOrigin } = await start(t);
  const other = await (await fetch(`${consoleOrigin}/`)).text();
  const consoleAssets = [...other.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.equal(consoleAssets.length, 4);
  for (const asset of consoleAssets) assert.equal((await fetch(`${origin}${asset}`)).status, 404, asset);
  // The console's name serves the project's page at /about, as deployed.
  const about = await fetch(`${consoleOrigin}/about`);
  assert.equal(about.status, 200);
  assert.match(await about.text(), /Keep your board\./);
});

test('the API is behind the authorizer: no token, no answer', async (t) => {
  const { origin, clock } = await start(t);
  const answerTo = (authorization) => fetch(`${origin}/api/me`, { headers: { authorization } });

  for (const headers of [{}, { authorization: 'Bearer made-up' }, { authorization: '' }]) {
    const answer = await fetch(`${origin}/api/me`, { headers });
    assert.equal(answer.status, 401);
    assert.deepEqual(await answer.json(), { message: 'Unauthorized' });
  }

  const token = await accessToken(origin);
  assert.equal((await answerTo(`Bearer ${token}`)).status, 200);
  // API Gateway takes the token with or without the word Bearer.
  assert.equal((await answerTo(token)).status, 200);

  // The token is good for an hour, like the one Cognito issues.
  clock.ms += 3590_000;
  assert.equal((await answerTo(`Bearer ${token}`)).status, 200);
  clock.ms += 10_000;
  assert.equal((await answerTo(`Bearer ${token}`)).status, 401);
});

test('an API token made in a session is used on /api/t/, which has no authorizer', async (t) => {
  const { origin } = await start(t);
  const session = await accessToken(origin);

  // No authorizer: the function itself answers, in its own words and with its headers.
  const none = await fetch(`${origin}/api/t/me`);
  assert.equal(none.status, 401);
  assert.equal((await none.json()).error.code, 'invalid_token');
  assert.equal(none.headers.get('cache-control'), 'no-store');
  // A session is not a token.
  assert.equal((await call(origin, session, 'GET', '/api/t/me')).body.error.code, 'invalid_token');

  const made = await call(origin, session, 'POST', '/api/tokens', { name: 'preview', days: 1 });
  assert.equal(made.status, 201);
  const me = await call(origin, made.body.token, 'GET', '/api/t/me');
  assert.deepEqual([me.status, me.body.canWrite], [200, true]);
  const listed = await call(origin, made.body.token, 'GET', '/api/t/firmware');
  assert.equal(listed.status, 200);
  // A token is no session: the routes behind the authorizer refuse it at the gateway.
  const gate = await call(origin, made.body.token, 'GET', '/api/firmware');
  assert.deepEqual([gate.status, gate.body], [401, { message: 'Unauthorized' }]);
  // And it cannot manage tokens.
  assert.equal((await call(origin, made.body.token, 'GET', '/api/t/tokens')).body.error.code, 'token_not_allowed');

  assert.equal((await call(origin, session, 'POST', `/api/tokens/${made.body.id}/revoke`, {})).status, 200);
  assert.equal((await call(origin, made.body.token, 'GET', '/api/t/me')).status, 401);
});

test('sign-in refuses what Cognito refuses, and insists on state and PKCE', async (t) => {
  const { origin } = await start(t);
  const config = await settings(origin);
  const ask = (changes) => fetch(authorization(config, changes).url, { redirect: 'manual' });

  // An unknown client or return address is never redirected to.
  const strangers = [
    { client_id: 'another-client' },
    { redirect_uri: 'http://127.0.0.1:9/' },
    { redirect_uri: config.redirectUri.slice(0, -1) },
    { redirect_uri: `${config.redirectUri}callback` },
  ];
  for (const changes of strangers) {
    const answer = await ask(changes);
    assert.equal(answer.status, 400, JSON.stringify(changes));
    assert.equal(answer.headers.get('location'), null);
  }

  // Anything else goes back to the console with an error, and without a code.
  const refusals = [
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ scope: 'openid aws.cognito.signin.user.admin' }, 'invalid_scope'],
    [{ scope: undefined }, 'invalid_scope'],
    [{ code_challenge: undefined }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: undefined }, 'invalid_request'],
    [{ state: undefined }, 'invalid_request'],
  ];
  for (const [changes, error] of refusals) {
    const answer = await ask(changes);
    assert.equal(answer.status, 302, JSON.stringify(changes));
    const back = new URL(answer.headers.get('location'));
    assert.equal(`${back.origin}${back.pathname}`, config.redirectUri);
    assert.equal(back.searchParams.get('error'), error, JSON.stringify(changes));
    assert.equal(back.searchParams.get('code'), null);
  }

  /** A fresh code, and the verifier that goes with it. */
  async function grant() {
    const { verifier, fields, url } = authorization(config);
    const back = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location'));
    assert.equal(back.searchParams.get('state'), fields.state);
    return { verifier, code: back.searchParams.get('code') };
  }
  const refused = async (answer, error) => {
    assert.equal(answer.status, 400);
    assert.deepEqual(await answer.json(), { error });
  };

  let { code, verifier } = await grant();
  await refused(await redeem(config, code, randomBytes(32).toString('base64url')), 'invalid_grant');
  // The failed attempt used the code up.
  await refused(await redeem(config, code, verifier), 'invalid_grant');

  ({ code, verifier } = await grant());
  await refused(await redeem(config, code, verifier, { redirect_uri: 'http://127.0.0.1:9/' }), 'invalid_grant');
  ({ code, verifier } = await grant());
  await refused(await redeem(config, code, verifier, { client_id: 'another-client' }), 'invalid_client');
  ({ code, verifier } = await grant());
  await refused(await redeem(config, code, verifier, { grant_type: 'refresh_token' }), 'unsupported_grant_type');

  ({ code, verifier } = await grant());
  const answer = await redeem(config, code, verifier);
  assert.equal(answer.status, 200);
  // The page runs on another origin and has to be allowed to read this.
  assert.equal(answer.headers.get('access-control-allow-origin'), origin);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  const tokens = await answer.json();
  assert.deepEqual(Object.keys(tokens).sort(), [
    'access_token',
    'expires_in',
    'id_token',
    'refresh_token',
    'token_type',
  ]);
  assert.deepEqual([tokens.token_type, tokens.expires_in], ['Bearer', 3600]);
  await refused(await redeem(config, code, verifier), 'invalid_grant');

  // Sign-out comes back to the console, and only to the console.
  const signOut = (uri) =>
    fetch(`${config.loginOrigin}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: uri })}`, {
      redirect: 'manual',
    });
  assert.equal((await signOut(config.redirectUri)).headers.get('location'), config.redirectUri);
  assert.equal((await signOut('http://127.0.0.1:9/')).status, 400);
});

test('the console signs in with its own code and leaves no refresh token behind', async (t) => {
  const { preview, origin, clock } = await start(t);
  const { api, auth, tab, config } = await consoleClient(origin, clock, []);

  assert.equal(tab.location.assigned.startsWith(`${config.loginOrigin}/oauth2/authorize?`), true);
  // The code is out of the address bar, and the tab keeps the access token and nothing else.
  assert.equal(tab.location.replaced, '/#/devices');
  assert.deepEqual([...tab.stored.keys()], ['cranium.session']);
  const session = JSON.parse(tab.stored.get('cranium.session'));
  assert.deepEqual(Object.keys(session).sort(), ['accessToken', 'expiresAt']);
  assert.equal(await auth.revocation(), 'revoked');
  assert.equal(preview.signIn.refreshTokensLeft(), 0);

  assert.deepEqual(await api.me(), {
    sub: preview.user.sub,
    email: preview.user.email,
    groups: ['release-managers'],
    canWrite: true,
    // The console's own version, from this checkout's cloud/VERSION; a preview is built from no commit.
    console: { version: readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim(), commit: null },
  });
  // The page may talk to the sign-in origin, and to no other: there the stand-in answers
  // for the managed login and for the user pool API alike.
  const policy = (await fetch(`${origin}/`)).headers.get('content-security-policy');
  assert.equal(policy.includes(`connect-src 'self' ${config.loginOrigin};`), true);
  assert.equal(config.idpOrigin, config.loginOrigin);
});

/** The console's own sign-in code, on its own page, with the preview's password and code. */
async function signInHere(origin, clock, email, password = PREVIEW_PASSWORD) {
  const config = await settings(origin);
  const tab = browserTab('#/devices');
  const auth = core.createAuth({
    config,
    storage: tab.storage,
    location: tab.location,
    history: tab.history,
    fetch,
    crypto: webcrypto,
    now: () => clock.ms,
  });
  const first = await auth.passwordSignIn(email, password);
  return { auth, tab, config, first };
}

test("the console's own sign-in page signs in through the user pool API, and the sign-in trigger lets it in", async (t) => {
  const { preview, origin, clock } = await start(t);
  for (const person of [
    preview.user,
    { email: 'viewer@preview.invalid', sub: '00000000-0000-4000-8000-000000000002' },
  ]) {
    const { auth, tab, config, first } = await signInHere(origin, clock, person.email);
    assert.deepEqual(first, { step: 'code' });
    assert.deepEqual(await auth.sendCode('000000'), { step: 'code', problem: 'wrong-code' });
    assert.deepEqual(await auth.sendCode(PREVIEW_CODE), { step: 'done' });
    assert.deepEqual([...tab.stored.keys()], ['cranium.session']);
    assert.equal(await auth.revocation(), 'revoked');
    assert.equal(tab.location.assigned, null, 'the browser went nowhere');

    // The gateway takes the token: the trigger gave it the console's scope. The API sees
    // whoever signed in, with that person's groups.
    const api = core.createApi({
      auth,
      crypto: webcrypto,
      clock: core.createClock(() => clock.ms),
      onUnauthorized: () => assert.fail("the API refused a token from the console's own sign-in page"),
      fetch: (path, init) => fetch(`${origin}${path}`, init),
    });
    const me = await api.me();
    assert.equal(me.sub, person.sub);
    assert.equal(me.email, person.email);
    assert.equal(me.canWrite, person.sub === preview.user.sub);
    assert.equal(config.userPoolId, 'us-east-1_local');
  }
  assert.equal(preview.signIn.refreshTokensLeft(), 0);
});

test("the stand-in for the user pool API refuses what Cognito refuses, in Cognito's form", async (t) => {
  const { origin, clock } = await start(t);
  const config = await settings(origin);
  // A wrong password and an address nobody has: the same answer.
  for (const [email, password] of [
    ['manager@preview.invalid', 'not-the-password'],
    ['nobody@preview.invalid', PREVIEW_PASSWORD],
  ]) {
    const { first } = await signInHere(origin, clock, email, password);
    assert.deepEqual(first, { step: 'password', problem: 'wrong-password' }, email);
  }

  const call = (operation, body, headers = {}) =>
    fetch(`${config.idpOrigin}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `AWSCognitoIdentityProviderService.${operation}`,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  // The flow that would send the password is not on.
  const plain = await call('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    ClientId: config.clientId,
    AuthParameters: { USERNAME: 'manager@preview.invalid', PASSWORD: PREVIEW_PASSWORD },
  });
  assert.equal(plain.status, 400);
  assert.equal((await plain.json()).__type, 'InvalidParameterException');
  assert.equal(plain.headers.get('access-control-allow-origin'), origin);
  // Another client is unknown.
  const stranger = await call('InitiateAuth', { AuthFlow: 'USER_SRP_AUTH', ClientId: 'another', AuthParameters: {} });
  assert.equal((await stranger.json()).__type, 'ResourceNotFoundException');
  // The browser asks first whether its page may call, and may.
  const preflight = await fetch(`${config.idpOrigin}/`, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,x-amz-target',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-amz-target/);
  // Something that is not the API's JSON is not read.
  const garbled = await fetch(`${config.idpOrigin}/`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: '{}',
  });
  assert.equal(garbled.status, 400);
});

test('a board can be seen offline, and on firmware that is not a release', async (t) => {
  const boardIn = async (scenario) => {
    const { origin, clock } = await start(t, { scenario });
    const { api } = await consoleClient(origin, clock, []);
    const {
      devices: [board],
    } = await api.devices();
    const { releases } = await api.firmware();
    const detail = await api.device(board.thing);
    return { board, releases, detail, deployments: await api.deployments() };
  };
  const gone = await boardIn('gone-offline');
  assert.equal(gone.board.online, false);
  assert.equal(gone.board.fw.version, '1.2.3+5');

  const flashed = await boardIn('flashed-over-usb');
  assert.equal(flashed.board.online, true);
  assert.equal(flashed.board.fw.version, '1.3.0+0');
  assert.equal(core.isUnregistered(flashed.board.fw.version, flashed.releases), true);
  // A declined, a cancelled and an installed deployment, and jobs the console had no part in.
  assert.deepEqual(
    flashed.deployments.map((deployment) => deployment.status),
    ['COMPLETED', 'CANCELED', 'COMPLETED']
  );
  assert.equal(flashed.detail.executions.filter((row) => row.version === null).length, 2);
  assert.equal(flashed.detail.olderExecutions, 0);

  const away = await boardIn('flashed-then-offline');
  assert.equal(away.board.online, false);
  assert.equal(away.board.fw.version, '1.3.0+0');
});

for (const scenario of Object.keys(SCENARIOS)) {
  test(`${scenario}: the console's client reads every answer of the API as it was sent`, async (t) => {
    const { origin, clock } = await start(t, { scenario });
    const sent = [];
    const { api } = await consoleClient(origin, clock, sent);

    const me = await api.me();
    assert.deepEqual({ ...me, expiresAt: sent.at(-1).expiresAt }, sent.at(-1));

    const fleet = await api.devices();
    assert.deepEqual(fleet, sent.at(-1));
    for (const device of fleet.devices) {
      assert.deepEqual(await api.device(device.thing), sent.at(-1));
    }

    const firmware = await api.firmware();
    assert.deepEqual(firmware, {
      releases: sent.at(-1).releases,
      fingerprint: sent.at(-1).signingKey.fingerprint,
      slotSize: sent.at(-1).slotSize,
      goldenKey: sent.at(-1).goldenKey.present,
    });

    const deployments = await api.deployments();
    assert.deepEqual(deployments, sent.at(-1).deployments);
    for (const { id } of deployments) {
      const deployment = await api.deployment(id);
      assert.deepEqual(deployment, sent.at(-1).deployment);
      // The console has words for every state the API names.
      for (const execution of deployment.executions) {
        assert.notEqual(core.describeExecution(execution).title, 'Unknown state', execution.phase);
        assert.notEqual(core.describeStatus(execution.status).label, 'Unknown', execution.status);
      }
      assert.notEqual(core.describeDeployment(deployment).label, 'Unknown', deployment.status);
    }

    const audit = await api.audit({ limit: 50 });
    assert.equal(audit.next, sent.at(-1).next);
    assert.deepEqual(
      audit.entries.map((entry) => ({ ...entry, detail: Object.fromEntries(entry.detail) })),
      sent.at(-1).entries
    );
    for (const entry of audit.entries) assert.notEqual(core.describeAudit(entry).verb, 'did something');

    // The event log of the boards, and each board's readings.
    const to = new Date(clock.ms).toISOString();
    const from = new Date(clock.ms - 7 * 86_400_000).toISOString();
    const events = await api.events({ from, to });
    assert.deepEqual(events, sent.at(-1));
    for (const event of events.events) assert.ok(core.EVENT_KINDS.includes(event.kind), event.kind);
    for (const device of fleet.devices) {
      const read = await api.samples(device.thing, 24);
      const { thing: name, ...answer } = sent.at(-1);
      assert.equal(name, device.thing);
      assert.deepEqual(read, answer);
    }
  });
}

test('firmware-and-pi-os: both kinds have releases and deployments to show, the board firmware’s first', async (t) => {
  const { origin, clock } = await start(t, { scenario: 'firmware-and-pi-os' });
  const { api } = await consoleClient(origin, clock, []);
  // The board firmware: the history of the "revoked" scenario, as that scenario has it.
  const firmware = await api.firmware();
  assert.deepEqual(
    firmware.releases.map((release) => `${release.version} ${release.status}`),
    ['2.0.0+0 revoked', '1.2.3+5 active', '1.2.3+4 active']
  );
  const deployments = await api.deployments();
  assert.deepEqual(
    deployments.map((deployment) => `${deployment.version} ${deployment.status}`),
    ['2.0.0+0 CANCELED', '2.0.0+0 CANCELED', '1.2.3+5 COMPLETED', '1.2.3+5 COMPLETED']
  );
  // The Raspberry Pi's OS: the boards of the "pi-os" scenario, with their release and its deployment.
  const os = await api.piOs();
  assert.deepEqual(
    os.updates.map((update) => [update.version, update.from, update.status, update.signatureChecked]),
    [['1.3.0', '1.2.1', 'active', true]]
  );
  assert.equal(os.signatureKey, true, 'the console of this scenario has the Pi OS key of the fixtures');
  assert.equal(os.deployments.length, 1);
  const [job] = os.deployments;
  assert.equal(job.version, '1.3.0');
  assert.deepEqual(pick(job.counts, 'inProgress', 'succeeded', 'failed', 'queued'), {
    inProgress: 4,
    succeeded: 1,
    failed: 1,
    queued: 0,
  });
  assert.deepEqual(job.executions.map((row) => row.step ?? row.status).sort(), [
    'SUCCEEDED',
    'applied',
    'fetched',
    'fetched',
    'offered',
    'result',
  ]);
  // Nine boards: the three of the firmware's history, and six with a Pi.
  const { devices } = await api.devices();
  assert.equal(devices.length, 9);
  assert.equal(devices.filter((device) => device.pi?.os).length, 6);
  assert.deepEqual(
    devices
      .filter((device) => !device.pi)
      .map((device) => device.fw?.version ?? null)
      .sort(),
    ['1.2.3+4', '1.2.3+5', null].sort()
  );
  // In an order of time the stage accepts: all of the board firmware's history lies before the Pi OS release.
  const firmwareTimes = [
    ...firmware.releases.flatMap((release) => [release.uploadedAt, release.revoked?.at ?? null]),
    ...deployments.map((deployment) => deployment.createdAt),
  ]
    .filter(Boolean)
    .map((at) => Date.parse(at));
  const piTimes = [os.updates[0].uploadedAt, job.createdAt].map((at) => Date.parse(at));
  assert.ok(Math.max(...firmwareTimes) < Math.min(...piTimes));
  // The revocation that the "revoked" scenario has 33 minutes ago is two hours earlier here.
  const revokedAgo = clock.ms - Date.parse(firmware.releases[0].revoked.at);
  assert.ok(revokedAgo > 2.5 * 3_600_000 && revokedAgo < 2.6 * 3_600_000, String(revokedAgo));
});

test('fleet: the Events and Diagnostics pages have a history of every kind to show', async (t) => {
  const { origin, clock } = await start(t, { scenario: 'fleet' });
  const { api } = await consoleClient(origin, clock, []);
  const to = new Date(clock.ms).toISOString();
  const from = new Date(clock.ms - 3 * 86_400_000).toISOString();
  const { events, cursor } = await api.events({ from, to });
  assert.equal(cursor, null);
  assert.deepEqual([...new Set(events.map((event) => event.kind))].sort(), [...core.EVENT_KINDS].sort());
  const whats = new Set(events.map((event) => `${event.kind}/${event.what}`));
  for (const what of [
    'connection/connected',
    'connection/disconnected',
    'firmware/changed',
    'update/step',
    'update/result',
    'restart/restarted',
    'restart/boot',
    'restart/stuck',
    'bluetooth/opened',
    'bluetooth/closed',
    'bluetooth/record',
    'health/channel',
    'health/memory',
    'health/named',
  ]) {
    assert.ok(whats.has(what), what);
  }
  // Newest first, and a warning where something went wrong.
  assert.deepEqual(
    events.map((event) => event.at),
    [...events.map((event) => event.at)].sort().reverse()
  );
  assert.ok(events.some((event) => event.level === 'warn' && event.what === 'stuck'));

  const { devices } = await api.devices();
  const withDiag = devices.filter((device) => device.diag !== null);
  assert.equal(withDiag.length, 1);
  // The board with diagnostics reports its own name with them; the others are their thing names alone.
  // Three more, on 1.13.0, are on the Map page with the board that took 1.13.0 in the staged rollout
  // (campusMap in preview.mjs).
  assert.deepEqual(devices.map((device) => device.name).sort(), ['CRVIHAAN01', null, null, null, null, null]);
  assert.equal(withDiag[0].name, 'CRVIHAAN01');
  assert.ok(events.some((event) => event.what === 'named' && event.text === 'Reported its name CRVIHAAN01'));
  assert.equal(withDiag[0].diag.channel, 11);
  assert.ok(withDiag[0].diag.heap.least < withDiag[0].diag.heap.size * 0.15);
  assert.equal(devices.filter((device) => device.diary !== null).length, 2);
  assert.equal(devices.filter((device) => device.online).length, 5);
  const readings = await api.samples(withDiag[0].thing, 24);
  // A minute apart for a day: over 600 readings, thinned for the chart.
  assert.equal(readings.samples.length <= 600, true);
  assert.ok(readings.bucketSeconds > 0);
  assert.ok(readings.samples.some((sample) => sample.heapFree !== null));
  assert.ok(readings.samples.every((sample) => sample.rssi !== null));

  // The board on 1.12.0 sends its log: lines of several sources, a warning, a gap, and never the passkey.
  const { lines } = await api.boardLog({ from, to });
  assert.ok(lines.length >= 10, `${lines.length} lines`);
  assert.deepEqual([...new Set(lines.map((line) => line.thing))], [withDiag[0].thing]);
  assert.deepEqual([...new Set(lines.map((line) => line.tag))].sort(), ['CONSOLE', 'WIFI', 'app', 'cloud', 'net']);
  assert.ok(lines.some((line) => line.dropped === 2));
  const leaving = lines.find((line) => line.tag === 'net');
  assert.deepEqual(
    [leaving.level, leaving.text],
    ['warn', 'ERR: Leaving the network: its security mode (2) is not allowed']
  );
  assert.equal(
    lines.some((line) => /passkey|123456/.test(line.text)),
    false
  );
  assert.ok(lines.some((line) => line.kind === 'setting' && /^WIFI done on the serial console/.test(line.text)));
  // And the activity log says who did that, and when they had signed in.
  const { entries } = await api.audit({ limit: 50 });
  const serial = entries.find((entry) => entry.action === 'serial.command');
  assert.deepEqual(
    [serial.target, Object.fromEntries(serial.detail)],
    ['CRVIHAAN01', { command: 'WIFI', version: '1.12.0+0' }]
  );
  assert.equal(
    core.auditSentence(serial, devices),
    'manager@preview.invalid set the Wi-Fi network of CRVIHAAN01 over USB'
  );
  assert.deepEqual(
    entries.filter((entry) => entry.action === 'account.sign_in').map((entry) => Object.fromEntries(entry.detail)),
    [{ client: 'web' }, { client: 'web' }, { client: 'web' }]
  );
});

test("the console's client makes every change the way the API expects it", async (t) => {
  const { preview, origin, clock } = await start(t, { scenario: 'one-board-idle' });
  const sent = [];
  const { api } = await consoleClient(origin, clock, sent);
  const [board] = preview.boards;
  const { thing } = board;
  // The changes; the sign-in through the AWS sign-in page that made them is on record once, apart.
  const outcomes = (entries) =>
    entries.filter((entry) => entry.action !== 'account.sign_in').map((entry) => `${entry.action} ${entry.outcome}`);

  // An upload, prepared as the Firmware page prepares it. What the page reads from the
  // file before sending is what the server reads from it afterwards.
  const file = 'valid-padded-signature.signed.bin';
  const bytes = new Uint8Array(fixture(file));
  const header = core.readImageHeader(bytes);
  const stages = [];
  const release = await api.upload(
    {
      filename: core.recordedFilename(file),
      notes: core.singleLine('  New pad layout.\n'),
      data: core.toBase64(bytes),
    },
    (step) => stages.push(step.stage)
  );
  assert.deepEqual(pick(release, 'version', 'sha256', 'size', 'headerSize', 'payloadSize'), {
    version: header.version,
    sha256: await core.sha256Hex(bytes),
    size: bytes.length,
    headerSize: header.headerSize,
    payloadSize: header.payloadSize,
  });
  assert.deepEqual(pick(release, 'version', 'filename', 'notes', 'status'), {
    version: '2.0.0+0',
    filename: file,
    notes: 'New pad layout.',
    status: 'active',
  });
  assert.deepEqual([stages[0], stages.at(-1)], ['sending', 'checking']);
  const firmware = await api.firmware();
  assert.deepEqual(firmware.releases[0], release);
  // Chosen again, the page says that this file is registered already.
  const review = core.reviewImage({ header, size: bytes.length, digest: release.sha256 }, firmware);
  assert.deepEqual(
    review.notes.map((note) => note.tone),
    ['good', 'warn']
  );

  const other = core.toBase64(new Uint8Array(fixture('signed-with-other-key.signed.bin')));
  const refused = await failure(api.upload({ filename: 'zephyr.signed.bin', notes: '', data: other }));
  assert.deepEqual(pick(refused, 'name', 'status', 'code'), { name: 'ApiError', status: 422, code: 'wrong_key' });
  assert.match(refused.message, /signed with a different key/);
  assert.equal(typeof refused.requestId, 'string');

  // A deployment, and the refusal that names what is in the way. The note is pasted
  // text with a line separator and characters that cannot be seen: cleaned up the way
  // the page cleans it up, the API takes it.
  const note = core.singleLine('Bench\u200b board\u2028first.\u200f');
  const deployment = await api.deploy({ version: '2.0.0+0', things: [thing], note });
  assert.deepEqual(deployment, sent.at(-1).deployment);
  assert.deepEqual(pick(deployment, 'version', 'status', 'note', 'things'), {
    version: '2.0.0+0',
    status: 'IN_PROGRESS',
    note: 'Bench board first.',
    things: [thing],
  });
  assert.equal(deployment.createdBy.email, preview.user.email);
  assert.deepEqual(
    deployment.executions.map((execution) => execution.phase),
    ['waiting_for_device']
  );

  const busy = await failure(api.deploy({ version: '1.2.3+5', things: [thing], note: '' }));
  assert.deepEqual(pick(busy, 'status', 'code'), { status: 409, code: 'device_busy' });
  assert.deepEqual(core.busyBoards(busy), [{ thing, deployment: deployment.id }]);

  // The board starts. A cancellation without force leaves it alone, and asking for the
  // same again is told what is left.
  board.lookForJob();
  board.pressButton1();
  board.download(20);
  const withdrawn = await api.cancel(deployment.id, false);
  assert.deepEqual(withdrawn, sent.at(-1).deployment);
  assert.equal(withdrawn.status, 'CANCELED');
  assert.deepEqual(pick(withdrawn.executions[0], 'status', 'phase'), { status: 'IN_PROGRESS', phase: 'downloading' });
  const repeated = await failure(api.cancel(deployment.id, false));
  assert.deepEqual(pick(repeated, 'status', 'code'), { status: 409, code: 'already_cancelled' });
  assert.match(repeated.message, /1 board is still at work/);

  // What a forced cancellation does to a deployment that is cancelled already, AWS
  // does not document. The stand-in refuses it, and the client hands the refusal on.
  const unstopped = await failure(api.cancel(deployment.id, true));
  assert.deepEqual(pick(unstopped, 'status', 'code'), { status: 409, code: 'cancel_refused' });
  assert.match(unstopped.message, /AWS did not accept the cancellation/);

  // Revoking the release while that board is at work marks the release and blocks its
  // image, but it is not complete, and the record says so to everyone who reads it.
  const incomplete = await failure(api.revoke('2.0.0+0', core.singleLine('Pads stop responding. ')));
  assert.deepEqual(pick(incomplete, 'status', 'code'), { status: 500, code: 'revoke_incomplete' });
  assert.equal(incomplete.message.includes(deployment.id), true);
  const marked = (await api.firmware()).releases[0];
  assert.deepEqual(marked, sent.at(-1).releases[0]);
  assert.deepEqual(pick(marked, 'version', 'status'), { version: '2.0.0+0', status: 'revoked' });
  assert.deepEqual(pick(marked.revoked, 'reason', 'enforcedAt'), { reason: 'Pads stop responding.', enforcedAt: null });

  // The bucket refuses the image now, so the board's download fails. With no board
  // left at work, revoking again completes the revocation and records when.
  board.download(60);
  const ended = await api.deployment(deployment.id);
  assert.deepEqual(pick(ended.executions[0], 'status', 'phase', 'reason'), {
    status: 'FAILED',
    phase: 'failed',
    reason: 'download_failed',
  });
  const revocation = await api.revoke('2.0.0+0', 'Finish it.');
  assert.deepEqual(revocation, sent.at(-1));
  assert.equal(revocation.release.status, 'revoked');
  assert.equal(revocation.release.revoked.reason, 'Pads stop responding.');
  assert.equal(revocation.release.revoked.at, marked.revoked.at);
  assert.equal(typeof revocation.release.revoked.enforcedAt, 'string');
  assert.deepEqual(revocation.cancelled, []);
  assert.deepEqual((await api.firmware()).releases[0], revocation.release);
  const again = await failure(api.revoke('2.0.0+0', 'Once more.'));
  assert.deepEqual(pick(again, 'status', 'code'), { status: 409, code: 'already_revoked' });
  const closed = await failure(api.deploy({ version: '2.0.0+0', things: [thing], note: '' }));
  assert.deepEqual(pick(closed, 'status', 'code'), { status: 409, code: 'release_revoked' });
  const unknown = await failure(api.deploy({ version: '9.9.9+9', things: [thing], note: '' }));
  assert.deepEqual(pick(unknown, 'status', 'code'), { status: 404, code: 'unknown_version' });

  // A deployment that is in progress is stopped with force in one step: that is what
  // AWS documents.
  const second = await api.deploy({ version: '1.2.3+5', things: [thing], note: '' });
  board.lookForJob();
  board.pressButton1();
  const stopped = await api.cancel(second.id, true);
  assert.deepEqual(stopped, sent.at(-1).deployment);
  assert.deepEqual(pick(stopped.executions[0], 'status', 'phase'), { status: 'CANCELED', phase: 'cancelled' });
  const finished = await failure(api.cancel(second.id, true));
  assert.deepEqual(pick(finished, 'status', 'code'), { status: 409, code: 'already_finished' });

  // Each of these left its entry, newest first, a page at a time.
  const audit = await api.audit({ limit: 8 });
  assert.deepEqual(outcomes(audit.entries), [
    'deployment.cancel rejected',
    'deployment.cancel ok',
    'deployment.create ok',
    'deployment.create rejected',
    'deployment.create rejected',
    'firmware.revoke rejected',
    'firmware.revoke ok',
    'firmware.revoke error',
  ]);
  const older = await api.audit({ limit: 50, before: audit.next });
  assert.deepEqual(outcomes(older.entries), [
    'deployment.cancel rejected',
    'deployment.cancel rejected',
    'deployment.cancel ok',
    'deployment.create rejected',
    'deployment.create ok',
    'firmware.upload rejected',
    'firmware.upload ok',
    'firmware.upload ok',
    'firmware.upload ok',
  ]);
  assert.equal(older.next, null);
});

test('the stand-in can be told what a second, forced cancellation does', async (t) => {
  /** One board at work on a deployment that was cancelled without force. */
  async function atWork(repeatedCancel) {
    const { preview, origin } = await start(t, { scenario: 'one-board-idle', repeatedCancel });
    const token = await accessToken(origin);
    const [board] = preview.boards;
    const created = await call(origin, token, 'POST', '/api/deployments', {
      version: '1.2.3+5',
      things: [board.thing],
    });
    const { id } = created.body.deployment;
    board.lookForJob();
    board.pressButton1();
    assert.equal((await call(origin, token, 'POST', `/api/deployments/${id}/cancel`, { force: false })).status, 200);
    const forced = await call(origin, token, 'POST', `/api/deployments/${id}/cancel`, { force: true });
    return { forced, status: preview.fake.execution(id, board.thing).get().status };
  }

  let { forced, status } = await atWork('refused');
  assert.deepEqual([forced.status, forced.body.error.code, status], [409, 'cancel_refused', 'IN_PROGRESS']);
  ({ forced, status } = await atWork('accepted'));
  assert.deepEqual([forced.status, forced.body.deployment.executions[0].status, status], [200, 'CANCELED', 'CANCELED']);
  ({ forced, status } = await atWork('ignored'));
  assert.deepEqual(
    [forced.status, forced.body.deployment.executions[0].status, status],
    [200, 'IN_PROGRESS', 'IN_PROGRESS']
  );

  await assert.rejects(createPreview({ port: 0, repeatedCancel: 'sometimes' }), UsageError);
});

test('each scenario is in the state its name promises', async (t) => {
  /** The scenario as the API describes it. */
  async function look(scenario) {
    const { preview, origin } = await start(t, { scenario });
    const token = await accessToken(origin);
    const get = async (path) => (await call(origin, token, 'GET', path)).body;
    const { deployments } = await get('/api/deployments');
    const details = [];
    for (const { id } of deployments) details.push((await get(`/api/deployments/${id}`)).deployment);
    const { releases } = await get('/api/firmware');
    return {
      preview,
      deployments,
      details,
      devices: (await get('/api/devices')).devices,
      releases: releases.map((release) => `${release.version} ${release.status}`),
      // What the scenario changed, without the sign-in of the page that looks at it, which is on record too.
      audit: (await get('/api/audit')).entries.filter((entry) => entry.action !== 'account.sign_in'),
    };
  }

  let state = await look('empty');
  assert.deepEqual([state.devices, state.releases, state.deployments, state.audit], [[], [], [], []]);

  state = await look('one-board-idle');
  assert.deepEqual(state.releases, ['1.2.3+5 active', '1.2.3+4 active']);
  assert.equal(state.deployments.length, 0);
  assert.equal(state.devices.length, 1);
  assert.deepEqual(pick(state.devices[0], 'online', 'fw', 'ota', 'rssi'), {
    online: true,
    fw: { version: '1.2.3+4', confirmed: true },
    ota: { state: 'idle', job: null, progress: 0, last: 'none', error: '' },
    rssi: -52,
  });
  assert.equal(state.devices[0].uptime >= 3 * 3600, true);

  state = await look('waiting-for-button');
  assert.equal(state.deployments[0].status, 'IN_PROGRESS');
  assert.deepEqual(pick(state.details[0].executions[0], 'status', 'phase', 'progress', 'online'), {
    status: 'QUEUED',
    phase: 'waiting_for_button',
    progress: null,
    online: true,
  });
  assert.deepEqual(pick(state.devices[0].ota, 'state', 'job'), {
    state: 'awaiting_user',
    job: state.deployments[0].id,
  });

  state = await look('downloading');
  assert.deepEqual(pick(state.details[0].executions[0], 'status', 'phase', 'progress', 'ranAtEnd', 'reported'), {
    status: 'IN_PROGRESS',
    phase: 'downloading',
    progress: 40,
    ranAtEnd: null,
    reported: '1.2.3+4',
  });
  assert.equal(state.details[0].executions[0].secondsLeft > 29 * 60, true);

  state = await look('rolled-back');
  assert.equal(state.deployments[0].status, 'COMPLETED');
  assert.deepEqual(pick(state.details[0].executions[0], 'status', 'phase', 'reason', 'ranAtEnd', 'reported'), {
    status: 'FAILED',
    phase: 'rolled_back',
    reason: 'rolled_back',
    ranAtEnd: '1.2.3+4',
    reported: null,
  });
  assert.deepEqual(pick(state.devices[0], 'online', 'fw', 'ota'), {
    online: true,
    fw: { version: '1.2.3+4', confirmed: true },
    ota: { state: 'idle', job: null, progress: 0, last: 'rolled_back', error: 'not confirmed' },
  });

  state = await look('succeeded');
  assert.equal(state.deployments[0].status, 'COMPLETED');
  assert.deepEqual(pick(state.details[0].executions[0], 'status', 'phase', 'ranAtEnd', 'reported'), {
    status: 'SUCCEEDED',
    phase: 'succeeded',
    ranAtEnd: '1.2.3+5',
    reported: null,
  });
  assert.deepEqual(state.devices[0].fw, { version: '1.2.3+5', confirmed: true });
  assert.equal(state.devices[0].ota.last, 'succeeded');
  assert.deepEqual(
    state.audit.map((entry) => `${entry.action} ${entry.outcome}`),
    ['deployment.create ok', 'firmware.upload ok', 'firmware.upload ok']
  );

  // A job made directly in AWS IoT: at work on it, and the console's deployments do not hold it.
  state = await look('outside-job');
  assert.equal(state.deployments.length, 0);
  assert.deepEqual(pick(state.devices[0], 'online', 'ota'), {
    online: true,
    ota: { state: 'downloading', job: null, progress: 40, last: 'none', error: '' },
  });

  // Gone quiet at 40%: the job stays open, and the board's last report stands.
  state = await look('lost-during-download');
  assert.equal(state.devices[0].online, false);
  assert.deepEqual(pick(state.details[0].executions[0], 'status', 'phase', 'progress', 'online', 'reported'), {
    status: 'IN_PROGRESS',
    phase: 'downloading',
    progress: 40,
    online: false,
    reported: '1.2.3+4',
  });
  assert.equal(state.details[0].executions[0].secondsLeft > 20 * 60, true);

  state = await look('revoked');
  assert.deepEqual(state.releases, ['2.0.0+0 revoked', '1.2.3+5 active', '1.2.3+4 active']);
  // One deployment per board for each version: two boards in one would go to a canary first.
  assert.deepEqual(
    state.deployments.map((deployment) => `${deployment.version} ${deployment.status}`),
    ['2.0.0+0 CANCELED', '2.0.0+0 CANCELED', '1.2.3+5 COMPLETED', '1.2.3+5 COMPLETED']
  );
  for (const deployment of state.deployments.slice(0, 2)) {
    assert.deepEqual(pick(deployment.counts, 'canceled', 'queued', 'inProgress'), {
      canceled: 1,
      queued: 0,
      inProgress: 0,
    });
  }
  const phases = (details) => details.flatMap((detail) => detail.executions.map((execution) => execution.phase)).sort();
  assert.deepEqual(phases(state.details.slice(0, 2)), ['cancelled', 'cancelled']);
  assert.deepEqual(phases(state.details.slice(2, 4)), ['declined', 'succeeded']);
  // One board online, one switched off half an hour ago, one that never reported.
  const [first, second, third] = state.preview.boards.map((board) =>
    state.devices.find((device) => device.thing === board.thing)
  );
  assert.deepEqual([first.online, second.online, third.online], [true, false, false]);
  assert.deepEqual([first.fw.version, second.fw.version, third.fw], ['1.2.3+5', '1.2.3+4', null]);
  assert.deepEqual([first.ota.last, second.ota.last, third.lastSeen], ['cancelled', 'cancelled', null]);
  assert.equal(state.audit.length, 9);
  assert.deepEqual(pick(state.audit[0], 'action', 'target', 'outcome'), {
    action: 'firmware.revoke',
    target: '2.0.0+0',
    outcome: 'ok',
  });
  const refusals = state.audit.filter((entry) => entry.outcome !== 'ok');
  assert.deepEqual(
    refusals.map((entry) => entry.detail.code),
    ['wrong_key']
  );
  // The revoked image can no longer be downloaded: its object carries the tag.
  const tagged = [...state.preview.fake.objects.values()].filter((object) => object.tags.revoked === 'true');
  assert.equal(tagged.length, 1);
});

test('an upload goes through the gateway to the real handler and is stored or refused', async (t) => {
  const { preview, origin } = await start(t);
  const token = await accessToken(origin);
  const upload = (file, fields) => call(origin, token, 'POST', '/api/firmware', image(file, fields));

  const accepted = await upload('valid-1.2.3+5.signed.bin', { notes: 'Second build.' });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.release.version, '1.2.3+5');
  assert.equal(accepted.body.release.uploadedBy.email, preview.user.email);
  assert.equal(accepted.headers.get('cache-control'), 'no-store');

  const refusals = [
    ['signed-with-other-key.signed.bin', 422, 'wrong_key'],
    ['hash-only-unsigned.bin', 422, 'unsigned'],
    ['padded-and-confirmed.signed.bin', 422, 'trailing_data'],
    ['other-load-address.signed.bin', 422, 'wrong_target'],
    ['valid-1.2.3+5.signed.bin', 409, 'version_exists'],
    ['valid-1.2.3+4.signed.bin', 422, 'version_not_newer'],
  ];
  for (const [file, status, code] of refusals) {
    const refused = await upload(file);
    assert.deepEqual([refused.status, refused.body.error.code], [status, code], file);
    assert.equal(typeof refused.body.error.message, 'string');
  }

  // A version in a path keeps its plus sign, written out or encoded.
  for (const path of ['/api/firmware/1.2.3+5', '/api/firmware/1.2.3%2B5']) {
    const found = await call(origin, token, 'GET', path);
    assert.equal(found.body.release.sha256, accepted.body.release.sha256, path);
  }
  assert.equal(preview.fake.objects.size, 1);
  // Seven changes tried, and the sign-in on the preview's own page that made them, once.
  const entries = (await call(origin, token, 'GET', '/api/audit')).body.entries;
  assert.equal(entries.length, 8);
  assert.deepEqual(
    entries.filter((entry) => entry.action === 'account.sign_in').map((entry) => [entry.actor.email, entry.detail]),
    [[preview.user.email, { client: 'web' }]]
  );
});

test('a viewer sees everything and changes nothing', async (t) => {
  const { preview, origin } = await start(t, { scenario: 'waiting-for-button', viewer: true });
  const token = await accessToken(origin);
  const me = await call(origin, token, 'GET', '/api/me');
  assert.deepEqual(pick(me.body, 'email', 'groups', 'canWrite'), {
    email: preview.user.email,
    groups: ['viewers'],
    canWrite: false,
  });

  const { deployments } = (await call(origin, token, 'GET', '/api/deployments')).body;
  assert.equal(deployments.length, 1);
  const attempts = [
    ['/api/firmware', image('valid-padded-signature.signed.bin')],
    ['/api/firmware/1.2.3+5/revoke', { reason: 'No reason.' }],
    ['/api/deployments', { version: '1.2.3+5', things: deployments[0].things }],
    [`/api/deployments/${deployments[0].id}/cancel`, { force: true }],
  ];
  for (const [path, body] of attempts) {
    const refused = await call(origin, token, 'POST', path, body);
    assert.deepEqual([refused.status, refused.body.error.code], [403, 'release_manager_required'], path);
  }
  const after = (await call(origin, token, 'GET', '/api/deployments')).body.deployments;
  assert.equal(after[0].status, 'IN_PROGRESS');
});

/** A preview with one idle board, a signed-in release manager and the terminal as a stream. */
async function bench(t) {
  const { preview, origin, clock } = await start(t, { scenario: 'one-board-idle' });
  const token = await accessToken(origin);
  const terminal = new PassThrough();
  const printed = [];
  preview.takeButtons(terminal, (text) => printed.push(text));
  const [board] = preview.boards;
  /** Read after the API's short caches have run out. */
  const read = (path) => {
    clock.ms += 6000;
    return call(origin, token, 'GET', path);
  };

  return {
    board,
    printed,
    /** Start a deployment of a version to the board; its id. */
    async deploy(version) {
      const created = await call(origin, token, 'POST', '/api/deployments', { version, things: [board.thing] });
      assert.equal(created.status, 201);
      return created.body.deployment.id;
    },
    cancel: (id, force) => call(origin, token, 'POST', `/api/deployments/${id}/cancel`, { force }),
    /** Type a line in the terminal. */
    async type(line) {
      terminal.write(`${line}\n`);
      await new Promise((resolve) => setImmediate(resolve));
    },
    /** Let the board live for this many seconds. */
    seconds(count) {
      for (let second = 0; second < count; second += 1) board.tick();
    },
    /** The board's part in a deployment, as the API describes it. */
    execution: async (id) => (await read(`/api/deployments/${id}`)).body.deployment.executions[0],
    device: async () => (await read('/api/devices')).body.devices[0],
  };
}

test('a live board picks up an offer, waits for Button 1 and carries the update through', async (t) => {
  const { printed, deploy, type, seconds, execution, device } = await bench(t);
  const id = await deploy('1.2.3+5');
  assert.equal((await execution(id)).phase, 'waiting_for_device');

  await type('1');
  assert.deepEqual(printed, ['No board is waiting for a button. Start a deployment in the console first.']);

  seconds(1);
  assert.equal((await execution(id)).phase, 'waiting_for_button');
  await type('3');
  assert.match(printed.at(-1), /not a button/);

  await type('1');
  assert.equal((await execution(id)).phase, 'downloading');
  seconds(8);
  assert.deepEqual(pick(await execution(id), 'status', 'phase', 'progress'), {
    status: 'IN_PROGRESS',
    phase: 'downloading',
    progress: 40,
  });

  seconds(12);
  assert.deepEqual(pick(await execution(id), 'status', 'phase'), { status: 'IN_PROGRESS', phase: 'rebooting' });
  assert.equal((await device()).fw.version, '1.2.3+4');

  seconds(12);
  assert.deepEqual(pick(await execution(id), 'status', 'phase', 'ranAtEnd', 'reported'), {
    status: 'SUCCEEDED',
    phase: 'succeeded',
    ranAtEnd: '1.2.3+5',
    reported: null,
  });
  const after = await device();
  assert.deepEqual(after.fw, { version: '1.2.3+5', confirmed: true });
  assert.deepEqual(after.ota, { state: 'idle', job: null, progress: 0, last: 'succeeded', error: '' });
  assert.equal(after.uptime < 60, true);
  assert.equal(printed.length, 2);
});

test('a live board stops when its update is cancelled with force, and says so', async (t) => {
  const { deploy, cancel, type, seconds, execution, device } = await bench(t);
  const id = await deploy('1.2.3+5');
  seconds(1);
  await type('1');
  seconds(4);
  assert.equal((await device()).ota.progress, 20);

  const cancelled = await cancel(id, true);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.deployment.status, 'CANCELED');
  seconds(1);
  assert.equal((await execution(id)).phase, 'cancelled');
  assert.deepEqual(pick((await device()).ota, 'state', 'progress', 'last'), {
    state: 'idle',
    progress: 0,
    last: 'cancelled',
  });
  // Nothing was installed.
  seconds(60);
  assert.equal((await device()).fw.version, '1.2.3+4');
});

test('a live board declines with Button 2, and refuses a version that is not newer', async (t) => {
  const { deploy, type, seconds, execution, device } = await bench(t);
  let id = await deploy('1.2.3+5');
  seconds(1);
  await type('2');
  assert.deepEqual(pick(await execution(id), 'status', 'phase', 'reason', 'ranAtEnd', 'reported'), {
    status: 'REJECTED',
    phase: 'declined',
    reason: 'declined',
    ranAtEnd: '1.2.3+4',
    reported: null,
  });
  assert.equal((await device()).ota.last, 'declined');

  id = await deploy('1.2.3+4');
  seconds(1);
  assert.deepEqual(pick(await execution(id), 'status', 'phase', 'reason'), {
    status: 'REJECTED',
    phase: 'refused',
    reason: 'not_newer',
  });
  assert.deepEqual(pick((await device()).ota, 'state', 'last', 'error'), {
    state: 'idle',
    last: 'refused',
    error: 'not_newer',
  });
});

test('through a real restart the page keeps saying Restarting, and keeps asking every 3 s', () => {
  // What a bench measured, from the report that says "rebooting": about 21 s to the reset, 81 s of
  // swap, and the first report of the new image at about 113 s. The API and the page's own code.
  const job = 'cranium-1-7-1-b0-20261101T191500Z-0000';
  const reportedAt = 1_790_000_000;
  const shadow = {
    state: {
      reported: {
        fw: { version: '1.7.0+0', confirmed: true },
        ota: { state: 'rebooting', job, progress: 100, last: 'none', error: '' },
        wifi: { rssi: -50 },
        uptime: 500,
      },
    },
    metadata: { reported: { uptime: { timestamp: reportedAt } } },
  };
  const at = (seconds) => {
    const now = (reportedAt + seconds) * 1000;
    const device = deviceFromShadow('cranium-x', shadow, now);
    const { phase, progress } = deriveTimeline({ status: 'IN_PROGRESS', step: 'rebooting', jobId: job, device });
    const execution = {
      thing: 'cranium-x',
      status: 'IN_PROGRESS',
      reason: null,
      phase,
      progress,
      online: device.online,
      startedAt: new Date(now - 200_000).toISOString(),
      lastUpdatedAt: new Date(now - 100_000).toISOString(),
      reported: '1.7.0+0',
      ranAtEnd: null,
    };
    return {
      device,
      words: core.describeExecution(execution, { board: device, deployment: job, version: '1.7.1+0' }).title,
      poll: core.pollInterval([core.deviceActivity(device)]),
    };
  };
  for (const seconds of [0, 21, 89, 90, 102, 113, 120, 239]) {
    const { device, words, poll } = at(seconds);
    assert.equal(words, 'Restarting', `${seconds} s`);
    assert.equal(core.isRestarting(device), true, `${seconds} s`);
    assert.equal(poll, core.POLL_INSTALLING_MS, `${seconds} s`);
  }
  // A board that died in this state says so from then on.
  const { device, words } = at(240);
  assert.equal(device.online, false);
  assert.match(words, /^Was restarting into 1\.7\.1\+0 when last seen/);
});

test('fleet: boards around a campus are on the map, one moved, one heard too few, and the alerts went out', async (t) => {
  const { origin, clock, preview } = await start(t, { scenario: 'fleet' });
  const { api } = await consoleClient(origin, clock, []);
  const { devices } = await api.devices();
  const placed = devices.filter((device) => device.position !== null);
  // The board that took 1.13.0 in the rollout, and two of the three new ones.
  assert.equal(
    placed.length,
    3,
    JSON.stringify(devices.map((device) => [device.thing, device.fw?.version, device.location]))
  );
  for (const device of placed) {
    // On Penn's campus or at Pennovation Works, within tens of metres.
    assert.ok(
      Math.abs(device.position.lat - 39.95) < 0.02 && Math.abs(device.position.lon + 75.195) < 0.02,
      device.thing
    );
    assert.ok(device.position.accuracy >= 12 && device.position.accuracy < 200, String(device.position.accuracy));
  }
  const reasons = devices
    .filter((device) => device.position === null)
    .map((device) => core.unplacedReason(device).code)
    .sort();
  // CRVIHAAN01 and the board on 1.9.0 send no scan; one board heard one access point.
  assert.deepEqual(reasons, ['no_scan', 'no_scan', 'too_few']);

  const moved = placed.find((device) => device.position.lon < -75.2);
  const history = await api.positions(moved.thing);
  assert.equal(history.positions.length, 2);
  const to = new Date(clock.ms).toISOString();
  const from = new Date(clock.ms - 86_400_000).toISOString();
  const { events } = await api.events({ from, to, thing: moved.thing });
  assert.deepEqual(
    events.filter((event) => event.kind === 'health').map((event) => event.what),
    ['moved', 'located']
  );

  // The release manager gets the alerts: the board offline for an hour, the stuck restart, the move.
  const alerts = await api.alerts();
  assert.equal(alerts.subscription, 'confirmed');
  const kinds = alerts.recent.map((item) => item.kind);
  for (const kind of ['offline', 'moved']) assert.ok(kinds.includes(kind), kind);
  // No access point is in what the console keeps or shows.
  assert.equal(JSON.stringify([devices, history, alerts]).includes('00:00:5e:ef'), false);

  // A board on 1.13.0 answers Identify in its log; one on older firmware does not hear it.
  const command = await api.command(placed[0].thing, 'identify', 15);
  const { lines } = await api.boardLog({
    from: new Date(clock.ms - 60_000).toISOString(),
    to: new Date(clock.ms + 1000).toISOString(),
    thing: placed[0].thing,
    tags: ['CMD'],
  });
  assert.deepEqual(
    lines.map((line) => line.text),
    [`identify for 15 s (${command.id})`]
  );
  assert.equal(preview.fake.commands.length, 1);
});

test("the Apps page: the fleet has the Android app's last two versions, a link downloads one, and the versions are the checkout's", async (t) => {
  const { origin } = await start(t, { scenario: 'fleet' });
  const token = await accessToken(origin);
  const { body: listed } = await call(origin, token, 'GET', '/api/apps');
  assert.deepEqual(
    listed.android.releases.map((release) => [release.version, release.versionCode]),
    [
      ['0.4.0', 4],
      ['0.3.0', 3],
    ]
  );
  assert.equal(listed.android.latest, '0.4.0');
  assert.match(listed.android.releases[0].notes, /fingerprint/);
  const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
  assert.equal(listed.console.version, version);
  assert.match(listed.ios.version, /^\d+\.\d+\.\d+$/);
  const me = (await call(origin, token, 'GET', '/api/me')).body;
  assert.equal(me.console.version, version);

  // The download link points at the preview's own stand-in for S3, and gives the APK under its name.
  const {
    body: { download },
  } = await call(origin, token, 'GET', '/api/apps/android/0.4.0/download');
  assert.ok(download.url.startsWith(`${origin}/local-s3/apps/android/cranium-android-0.4.0.apk?`), download.url);
  const apk = await fetch(download.url);
  assert.equal(apk.status, 200);
  assert.equal(apk.headers.get('content-disposition'), 'attachment; filename="cranium-android-0.4.0.apk"');
  assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal((await apk.arrayBuffer()).byteLength, download.size);
  // Changed, it is refused, as S3 refuses it.
  assert.equal((await fetch(download.url.replace('X-Amz-Expires=900', 'X-Amz-Expires=901'))).status, 403);

  // The site's versions.json, as deploy.sh would write it, where this checkout has none.
  const page = await (await fetch(`${origin}/`)).text();
  const build = /\/assets\/([0-9a-f]{12})\/app\.js/.exec(page)[1];
  const versions = await (await fetch(`${origin}/assets/${build}/versions.json`)).json();
  assert.equal(versions.console.version, version);
  assert.ok(versions.changelogs.console.length > 0);
  assert.deepEqual(Object.keys(versions.changelogs), ['console', 'firmware', 'ios', 'android']);
  // And the Release notes page's file, every changelog in full.
  const notes = await (await fetch(`${origin}/assets/${build}/release-notes.json`)).json();
  assert.equal(notes.console.version, version);
  assert.deepEqual(Object.keys(notes.products), ['console', 'firmware', 'ios', 'android', 'windows', 'linux', 'macos']);
  assert.ok(notes.products.macos.entries.length > 0);

  const { entries } = (await call(origin, token, 'GET', '/api/audit?limit=100')).body;
  const published = entries.filter((entry) => entry.action === 'app.publish').map((entry) => entry.target);
  assert.deepEqual(published, ['0.4.0', '0.3.0']);
});
