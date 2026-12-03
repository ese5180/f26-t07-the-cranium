/**
 * Tests for the public home page: which host names get it, that the console does not
 * change because of it, how it and its files are served, and what the template and the
 * deployment script promise about it. What is on it: project-page.test.mjs and
 * project-report.test.mjs.
 */

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createWebHandler, handler, loadSite } from '../src/server.mjs';

const SITE = new URL('../src/site/', import.meta.url);
const HOME = 'home.example.test';
const WWW = `www.${HOME}`;
const CONSOLE = 'console.example.test';
const LOGIN = 'https://cranium-0a1b2c3d.auth.region-1.login.test';
const SETTINGS = {
  clientId: 'client-id-for-tests',
  loginOrigin: LOGIN,
  scope: 'openid cranium/console',
  userPoolId: 'xx-test-1_Pool0Tests',
};

// The customer site's names: the first serves it, and the home page at /about.
const CUSTOMER = 'site.example.test';
const CUSTOMER_WWW = `www.${CUSTOMER}`;
const WITH_CUSTOMER = {
  ...SETTINGS,
  customer: { hosts: [CUSTOMER, CUSTOMER_WWW], userPoolId: 'xx-test-1_Customer0Pool', clientId: 'customer-client' },
};
// Where the page's Log in leads: the sign-in of the site of the name that serves it.
const SIGN_IN = '/#/sign-in';

const HOME_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; " +
  "form-action 'none'; frame-ancestors 'none'";

const read = (name) => readFileSync(new URL(name, SITE), 'utf8');
const html = read('home.html');
const css = read('assets/home.css');
const jpeg = readFileSync(new URL('assets/home.render.jpg', SITE));
const consoleCss = read('assets/app.css');
const template = readFileSync(new URL('../../infra/template.yaml', import.meta.url), 'utf8');
const deployScript = readFileSync(new URL('../../deploy.sh', import.meta.url), 'utf8');

function request(rawPath, domainName, method = 'GET') {
  return { rawPath, requestContext: { requestId: 'request-1', domainName, http: { method } } };
}

const quiet = (settings) => createWebHandler({ ...settings, log: () => {} });
const serve = quiet({ ...SETTINGS, homeHosts: [HOME, WWW] });
const serveAll = quiet({ ...WITH_CUSTOMER, homeHosts: [HOME, WWW] });
const site = loadSite(SITE);

/** The home page as a name serves it: the Log in written for that name. */
const pageFor = (login) => site.home.page.replaceAll('%LOGIN%', login);

test('a console host gets the same bytes and headers as when there is no home page', async () => {
  const without = quiet(SETTINGS);
  const paths = [
    '/',
    '/about',
    '/nothing',
    '/assets/000000000000/app.js',
    ...site.console.assets.keys(),
    ...site.home.assets.keys(),
  ];
  for (const path of paths) {
    for (const method of ['GET', 'POST', 'HEAD']) {
      assert.deepEqual(
        await serve(request(path, CONSOLE, method)),
        await without(request(path, CONSOLE, method)),
        `${method} ${path}`
      );
    }
  }
  const page = await serve(request('/', CONSOLE));
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<meta name="cranium-config" content="[^"]+">/);
  assert.match(page.body, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(
    page.headers['content-security-policy'],
    new RegExp(`connect-src 'self' ${LOGIN} https://cognito-idp\\.xx-test-1\\.amazonaws\\.com;`)
  );
});

test('an unknown host gets the console, and only the exact names get the home page', async () => {
  for (const name of [
    'other.example.test',
    `x.${HOME}`,
    `www.${WWW}`,
    `${HOME}.evil.example`,
    'example.test',
    'a1b2c3d4e5.execute-api.region-1.cloud.test',
  ]) {
    const page = await serve(request('/', name));
    assert.equal(page.statusCode, 200, name);
    assert.match(page.body, /cranium-config/, name);
    assert.equal(
      JSON.parse(/content="([^"]+)"/.exec(page.body.split('cranium-config')[1])[1].replaceAll('&quot;', '"'))
        .redirectUri,
      `https://${name}/`
    );
    assert.match(page.headers['content-security-policy'], /script-src 'self'/, name);
  }
  // What is not a host name in lower case is refused as it always was, not repaired.
  for (const name of [HOME.toUpperCase(), `${HOME}.`, `${HOME}:443`, '', undefined, null, 7, ['x']]) {
    const page = await serve(request('/', name));
    assert.equal(page.statusCode, 400, String(name));
  }
});

test("a home host gets the home page at / and /about, with a stricter policy and none of the console's settings", async () => {
  for (const [answer, login] of [
    [serve, SIGN_IN],
    // A home name has no sign-in of its own: Log in leads to the customer site's, when there is one.
    [serveAll, `https://${CUSTOMER}${SIGN_IN}`],
  ]) {
    for (const name of [HOME, WWW]) {
      for (const path of ['/', '/about']) {
        const page = await answer(request(path, name));
        assert.equal(page.statusCode, 200);
        assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
        assert.equal(page.headers['cache-control'], 'no-cache');
        assert.equal(page.headers['content-security-policy'], HOME_CSP);
        assert.equal(page.isBase64Encoded, false);
        assert.match(page.body, /^<!doctype html>/);
        assert.equal(page.body, pageFor(login), `${name}${path}`);
        assert.doesNotMatch(page.body, /%BUILD%|%CONFIG%|%LOGIN%|cranium-config/);
        const everything = JSON.stringify(page);
        for (const secretless of [
          SETTINGS.clientId,
          LOGIN,
          SETTINGS.userPoolId,
          WITH_CUSTOMER.customer.clientId,
          WITH_CUSTOMER.customer.userPoolId,
          'cognito-idp',
          'cranium/console',
          'oauth2',
        ]) {
          assert.equal(everything.includes(secretless), false, secretless);
        }
      }
    }
  }
});

test("the console's names and the customer site's first serve the home page at /about, its Log in to their sign-in", async () => {
  const homeOf = await serve(request('/', HOME));
  for (const [answer, name] of [
    [serve, CONSOLE],
    [serveAll, CONSOLE],
    [quiet(SETTINGS), 'a1b2c3d4e5.execute-api.region-1.cloud.test'],
    [serveAll, CUSTOMER],
  ]) {
    const page = await answer(request('/about', name));
    assert.equal(page.statusCode, 200, name);
    assert.equal(page.body, pageFor(SIGN_IN), name);
    assert.doesNotMatch(page.body, /%BUILD%|%CONFIG%|%LOGIN%|cranium-config/, name);
    // The home page's own headers, whichever name serves it: not the console's, nor the customer site's.
    assert.deepEqual(page.headers, homeOf.headers, name);
    assert.equal(page.headers['content-security-policy'], HOME_CSP, name);
    assert.equal(page.headers['cache-control'], 'no-cache', name);
    // Only GET, as everywhere; and only that path.
    assert.equal((await answer(request('/about', name, 'POST'))).statusCode, 405, name);
    for (const near of ['/about/', '/About', '/about.html', '/about?x', '/home.html']) {
      assert.equal((await answer(request(near, name))).statusCode, 404, `${name}${near}`);
    }
  }
});

test("the customer site's other names send /about to the first, as they do / and /admin", async () => {
  for (const [path, to] of [
    ['/about', '/about'],
    ['/admin', '/admin'],
    ['/', '/'],
    ['/other', '/'],
    ['/about/', '/'],
  ]) {
    const moved = await serveAll(request(path, CUSTOMER_WWW));
    assert.equal(moved.statusCode, 308, path);
    assert.equal(moved.headers.location, `https://${CUSTOMER}${to}`, path);
  }
});

test('every reply on a home host carries the same security headers as the console', async () => {
  const consolePage = await serve(request('/', CONSOLE));
  for (const [path, method] of [
    ['/', 'GET'],
    ...[...site.home.assets.keys()].map((path) => [path, 'GET']),
    ['/nothing', 'GET'],
    ['/', 'HEAD'],
    ['/', 'POST'],
  ]) {
    const { headers } = await serve(request(path, HOME, method));
    assert.equal(headers['content-security-policy'], HOME_CSP, `${method} ${path}`);
    for (const name of [
      'strict-transport-security',
      'x-content-type-options',
      'referrer-policy',
      'cross-origin-opener-policy',
      'cross-origin-resource-policy',
    ]) {
      assert.equal(headers[name], consolePage.headers[name], `${method} ${path}: ${name}`);
    }
    // The same, except that only the console has a page that uses a serial port.
    assert.match(headers['permissions-policy'], /(^|, )serial=\(\)(,|$)/, `${method} ${path}`);
    assert.equal(
      headers['permissions-policy'],
      consolePage.headers['permissions-policy'].replace('serial=(self)', 'serial=()'),
      `${method} ${path}`
    );
  }
  const head = await serve(request('/', HOME, 'HEAD'));
  assert.equal(head.statusCode, 405);
  assert.equal(head.headers.allow, 'GET');
  // The home page has no API, so it is never asked about one.
  assert.equal((await serve(request('/api/me', HOME, 'OPTIONS'))).statusCode, 405);
});

test('a home host serves its stylesheet and its image, and cannot reach a file of the console', async () => {
  assert.deepEqual([...site.home.assets.keys()].sort(), [
    `/assets/${site.home.buildId}/home.css`,
    `/assets/${site.home.buildId}/home.render.jpg`,
  ]);
  const stylesheet = await serve(request(`/assets/${site.home.buildId}/home.css`, HOME));
  assert.equal(stylesheet.statusCode, 200);
  assert.equal(stylesheet.body, css);
  assert.equal(stylesheet.isBase64Encoded, false);
  assert.equal(stylesheet.headers['content-type'], 'text/css; charset=utf-8');
  assert.equal(stylesheet.headers['cache-control'], 'public, max-age=31536000, immutable');

  // The image, as base64 that API Gateway decodes: the very bytes of the file.
  const image = await serve(request(`/assets/${site.home.buildId}/home.render.jpg`, HOME));
  assert.equal(image.statusCode, 200);
  assert.equal(image.isBase64Encoded, true);
  assert.equal(image.headers['content-type'], 'image/jpeg');
  assert.equal(image.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.deepEqual(Buffer.from(image.body, 'base64'), jpeg);
  assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  // Small enough to load quickly on a phone.
  assert.ok(jpeg.length < 300 * 1024, `${jpeg.length} bytes`);

  const paths = [
    ...site.console.assets.keys(),
    '/index.html',
    '/home.html',
    `/assets/${site.home.buildId}/app.js`,
    `/assets/${site.home.buildId}/index.html`,
    `/assets/${site.console.buildId}/home.css`,
    '/api/',
    '/api/me',
  ];
  for (const path of paths) {
    const reply = await serve(request(path, HOME));
    assert.equal(reply.statusCode, 404, path);
    assert.equal(reply.body, 'Not found\n');
    assert.equal(reply.headers['cache-control'], 'no-store');
  }
});

test("the console's names and the customer site's first serve the home page's two files, and no other path of it", async () => {
  const stylesheet = `/assets/${site.home.buildId}/home.css`;
  const image = `/assets/${site.home.buildId}/home.render.jpg`;
  const onHome = { css: await serve(request(stylesheet, HOME)), image: await serve(request(image, HOME)) };
  for (const [answer, name] of [
    [serve, CONSOLE],
    [serveAll, CONSOLE],
    [serveAll, CUSTOMER],
  ]) {
    // Byte for byte and header for header as on a home name: the home page's files keep its headers.
    assert.deepEqual(await answer(request(stylesheet, name)), onHome.css, name);
    const picture = await answer(request(image, name));
    assert.deepEqual(picture, onHome.image, name);
    assert.equal(picture.statusCode, 200, name);
    assert.equal(picture.isBase64Encoded, true, name);
    assert.equal(picture.headers['content-type'], 'image/jpeg', name);
    assert.equal(picture.headers['cache-control'], 'public, max-age=31536000, immutable', name);
    assert.deepEqual(Buffer.from(picture.body, 'base64'), jpeg, name);
    for (const path of [
      '/home.html',
      '/home.css',
      `/assets/${site.console.buildId}/home.css`,
      `/assets/${site.console.buildId}/home.render.jpg`,
      `/assets/${site.home.buildId}/app.js`,
      `/assets/${site.home.buildId}/home.html`,
      `/assets/${site.home.buildId}/`,
    ]) {
      assert.equal((await answer(request(path, name))).statusCode, 404, `${name}${path}`);
    }
  }
});

test('everything the home page refers to is served by the name that serves it', async () => {
  const stylesheet = `/assets/${site.home.buildId}/home.css`;
  const image = `/assets/${site.home.buildId}/home.render.jpg`;
  for (const [answer, name, path] of [
    [serve, HOME, '/'],
    [serve, HOME, '/about'],
    [serveAll, HOME, '/'],
    [serve, CONSOLE, '/about'],
    [serveAll, CONSOLE, '/about'],
    [serveAll, CUSTOMER, '/about'],
  ]) {
    const page = await answer(request(path, name));
    // Each address on the same name, without what follows a #.
    const links = [...page.body.matchAll(/\s(?:href|src|srcset)="(\/[^"#]*)[^"]*"/g)].map((match) => match[1]);
    assert.ok(links.includes(stylesheet), `${name}${path}`);
    assert.ok(new RegExp(`<img src="${image}" alt="[^"]{20,}"`).test(page.body), `${name}${path}: the render`);
    for (const link of links) {
      const reply = await answer(request(link, name));
      assert.equal(reply.statusCode, 200, `${name}${path}: ${link}`);
      if (link === image) {
        assert.equal(reply.headers['content-type'], 'image/jpeg');
        assert.equal(reply.isBase64Encoded, true);
        assert.equal(reply.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.deepEqual(Buffer.from(reply.body, 'base64'), jpeg);
      }
    }
  }
});

test("the page's Log in is written for each name: its own sign-in, or on a home name the customer site's", async () => {
  const marks = (site.home.page.match(/href="%LOGIN%"/g) ?? []).length;
  // At the top and at the end, at least; and nowhere but in a link.
  assert.ok(marks >= 2, `${marks} Log in links`);
  assert.equal((site.home.page.match(/%LOGIN%/g) ?? []).length, marks);
  for (const [answer, name, path, login] of [
    [serve, CONSOLE, '/about', SIGN_IN],
    [serveAll, CUSTOMER, '/about', SIGN_IN],
    [serve, HOME, '/', SIGN_IN],
    [serveAll, HOME, '/', `https://${CUSTOMER}${SIGN_IN}`],
    [serveAll, WWW, '/about', `https://${CUSTOMER}${SIGN_IN}`],
  ]) {
    const { body } = await answer(request(path, name));
    assert.equal(body.split(`href="${login}"`).length - 1, marks, `${name}${path}`);
    assert.equal(body.includes('%LOGIN%'), false, `${name}${path}`);
  }
  // Where each leads: the sign-in of the console and of the customer site, as they serve it.
  assert.match((await serve(request('/', CONSOLE))).body, /cranium-config/);
  assert.match((await serveAll(request('/', CUSTOMER))).body, /cranium-config/);
});

test('a list of home hosts that is not a list of host names is refused when the handler is made', () => {
  for (const homeHosts of [
    'one.example',
    [HOME.toUpperCase()],
    ['two words.example'],
    [`${HOME},${WWW}`],
    [''],
    [7],
    [null],
    [`${HOME}:443`],
    ['-leading.example'],
  ]) {
    assert.throws(() => createWebHandler({ ...SETTINGS, homeHosts }), TypeError, JSON.stringify(homeHosts));
  }
});

test('HOME_HOSTS names the home hosts, and left out or empty there are none', async (t) => {
  const names = ['USER_POOL_CLIENT_ID', 'LOGIN_DOMAIN', 'OAUTH_SCOPE', 'USER_POOL_ID', 'HOME_HOSTS'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const consoleLog = console.log;
  console.log = () => {};
  t.after(() => {
    console.log = consoleLog;
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  process.env.USER_POOL_CLIENT_ID = 'deployed-client';
  process.env.OAUTH_SCOPE = 'openid cranium/console';
  process.env.LOGIN_DOMAIN = LOGIN.slice('https://'.length);
  process.env.USER_POOL_ID = SETTINGS.userPoolId;

  // The handler keeps its settings once made, so each case needs a module of its own.
  const fresh = async (value, tag) => {
    if (value === undefined) delete process.env.HOME_HOSTS;
    else process.env.HOME_HOSTS = value;
    return (await import(`../src/server.mjs?${tag}`)).handler;
  };

  for (const [value, tag] of [
    [undefined, 'absent'],
    ['', 'empty'],
  ]) {
    const page = await (await fresh(value, tag))(request('/', HOME));
    assert.match(page.body, /cranium-config/, tag);
  }

  const deployed = await fresh(`${HOME},${WWW}`, 'both');
  for (const name of [HOME, WWW]) {
    assert.equal((await deployed(request('/', name))).headers['content-security-policy'], HOME_CSP);
  }
  assert.match((await deployed(request('/', CONSOLE))).body, /cranium-config/);

  const refusing = await fresh(`${HOME}, ${WWW}`, 'space');
  await assert.rejects(refusing(request('/', CONSOLE)), TypeError);

  assert.equal(typeof handler, 'function');
});

/** A copy of the site to change, and a way to load it. */
function copyOfSite(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cranium-site-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(fileURLToPath(SITE), directory, { recursive: true });
  return { directory, load: () => loadSite(pathToFileURL(`${directory}/`)) };
}

test('a change to the home page does not change a byte of the console', (t) => {
  const { directory, load } = copyOfSite(t);
  const before = load();
  assert.deepEqual(before, site);

  writeFileSync(join(directory, 'assets', 'home.css'), `${css}\n/* changed */\n`);
  writeFileSync(join(directory, 'home.html'), html.replace('Cranium', 'Cranium changed'));
  const after = load();
  assert.deepEqual(after.console, before.console);
  assert.notEqual(after.home.buildId, before.home.buildId);

  writeFileSync(join(directory, 'assets', 'app.css'), `${consoleCss}\n/* changed */\n`);
  const later = load();
  assert.notEqual(later.console.buildId, after.console.buildId);
  assert.equal(later.home.buildId, after.home.buildId);
});

test('the function does not start with a file in the site that it does not expect', (t) => {
  const unexpected = /Unexpected entry in site\//;
  const strays = [
    ['a page beside the two', unexpected, (directory) => writeFileSync(join(directory, 'about.html'), 'x')],
    ['a script for the home page', unexpected, (directory) => writeFileSync(join(directory, 'assets', 'home.js'), 'x')],
    [
      'a second home stylesheet',
      unexpected,
      (directory) => writeFileSync(join(directory, 'assets', 'home.print.css'), 'x'),
    ],
    ['an image', unexpected, (directory) => writeFileSync(join(directory, 'assets', 'logo.png'), 'x')],
    ['an image for the console', unexpected, (directory) => writeFileSync(join(directory, 'assets', 'logo.jpg'), 'x')],
    ['a second home image', unexpected, (directory) => writeFileSync(join(directory, 'assets', 'home.photo.jpg'), 'x')],
    ['a subdirectory', unexpected, (directory) => mkdirSync(join(directory, 'assets', 'more'))],
    [
      'settings in the home page',
      /must not contain %CONFIG%/,
      (directory) => writeFileSync(join(directory, 'home.html'), `${html}%CONFIG%`),
    ],
    ['no home page', /ENOENT/, (directory) => rmSync(join(directory, 'home.html'))],
    ['no home stylesheet', /home\.css is missing/, (directory) => rmSync(join(directory, 'assets', 'home.css'))],
    [
      'no home image',
      /home\.render\.jpg is missing/,
      (directory) => rmSync(join(directory, 'assets', 'home.render.jpg')),
    ],
  ];
  for (const [name, expected, add] of strays) {
    const { directory, load } = copyOfSite(t);
    load();
    add(directory);
    assert.throws(load, expected, name);
  }
});

/** The line that says `key:` at this indentation, with everything indented below it. */
function block(text, key, indent = 2) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${' '.repeat(indent)}${key}:`));
  assert.notEqual(start, -1, `${key} is missing`);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break;
    end += 1;
  }
  return lines.slice(start, end).join('\n');
}

test('the template sends what no route claims to the web function, and opens nothing else', () => {
  const route = block(template, 'DefaultRoute');
  assert.ok(route.includes('RouteKey: $default'));
  assert.ok(route.includes('AuthorizationType: NONE'));
  assert.ok(route.includes('integrations/${WebIntegration}'));

  // The whole list of routes, whatever each one is called: every resource of that type. Those of the live
  // API (docs/live.md) are its three own, to the live function, which checks each token itself
  // (cloud/api/test/live-infra.test.mjs); every other is the HTTP API's.
  const all = template
    .split('\n')
    .filter((line) => /^ {2}\w+:$/.test(line))
    .map((line) => block(template, line.trim().slice(0, -1)))
    .filter((text) => text.includes('Type: AWS::ApiGatewayV2::Route'));
  const liveRoutes = all.filter((text) => text.includes('ApiId: !Ref LiveApi\n'));
  assert.deepEqual(liveRoutes.map((text) => /RouteKey: (\S+)/.exec(text)[1]).sort(), [
    '$connect',
    '$default',
    '$disconnect',
  ]);
  for (const text of liveRoutes) assert.ok(text.includes('integrations/${LiveIntegration}'));
  const routes = all.filter((text) => !liveRoutes.includes(text));
  for (const text of routes) assert.ok(text.includes('ApiId: !Ref Api\n'));
  const open = routes.filter((text) => text.includes('AuthorizationType: NONE'));
  const keyOf = (text) => /RouteKey: '?([^'\n]+)'?/.exec(text)[1];
  // Open, and to the web function: the page, its files, the phone apps' copy of them (bundle.mjs) and what
  // no route claims.
  const web = open.filter((text) => text.includes('integrations/${WebIntegration}'));
  assert.deepEqual(web.map(keyOf).sort(), ['$default', 'GET /', 'GET /app/{proxy+}', 'GET /assets/{proxy+}']);
  // Open, and to the API function: only the routes whose API token the function checks, and SideStore's,
  // whose key in the path the function checks (docs/mobile-apps.md). PUT changes a release's note (docs/fleet.md).
  const tokens = open.filter((text) => !text.includes('integrations/${WebIntegration}'));
  assert.deepEqual(tokens.map(keyOf).sort(), [
    'GET /api/sidestore/{proxy+}',
    'GET /api/t/{proxy+}',
    'POST /api/t/{proxy+}',
    'PUT /api/t/{proxy+}',
  ]);
  for (const text of tokens) assert.ok(text.includes('integrations/${ApiIntegration}'), keyOf(text));

  const guarded = routes.filter((text) => !text.includes('AuthorizationType: NONE'));
  assert.deepEqual(guarded.map(keyOf).sort(), [
    'GET /api/c/staff/{proxy+}',
    'GET /api/c/{proxy+}',
    'GET /api/{proxy+}',
    'POST /api/c/{proxy+}',
    'POST /api/{proxy+}',
    'PUT /api/{proxy+}',
  ]);
  for (const text of guarded) {
    assert.ok(text.includes('AuthorizationType: JWT'), keyOf(text));
    // Customer routes use their own function and authorizer. The staff-only customer read route uses that
    // function but the staff pool's authorizer (docs/customer-site.md).
    const routeKey = keyOf(text);
    const customer = routeKey.includes(' /api/c/');
    const staffCustomer = routeKey.includes(' /api/c/staff/');
    assert.ok(
      text.includes(customer ? 'integrations/${CustomerApiIntegration}' : 'integrations/${ApiIntegration}'),
      routeKey
    );
    assert.ok(
      text.includes(
        customer && !staffCustomer ? 'AuthorizerId: !Ref CustomerAuthorizer' : 'AuthorizerId: !Ref Authorizer'
      ),
      routeKey
    );
  }
});

test("the home page's names are optional, and do nothing unless they are set", () => {
  const parameters = block(template, 'Parameters', 0);
  for (const name of ['HomeDomainName', 'HomeCertificateArn']) {
    assert.ok(block(parameters, name).includes("Default: ''"), name);
    assert.ok(block(parameters, name).includes("AllowedPattern: '^$|"), name);
  }
  assert.ok(template.includes("HasHomeDomain: !Not [!Equals [!Ref HomeDomainName, '']]"));

  for (const [resource, type] of [
    ['HomeDomain', 'DomainName'],
    ['HomeDomainMapping', 'ApiMapping'],
    ['HomeWwwDomain', 'DomainName'],
    ['HomeWwwDomainMapping', 'ApiMapping'],
  ]) {
    const text = block(template, resource);
    assert.ok(text.includes(`Type: AWS::ApiGatewayV2::${type}`), resource);
    assert.ok(text.includes('Condition: HasHomeDomain'), resource);
  }
  assert.ok(block(template, 'HomeDomain').includes('DomainName: !Ref HomeDomainName'));
  assert.ok(block(template, 'HomeWwwDomain').includes("DomainName: !Sub 'www.${HomeDomainName}'"));
  assert.ok(block(template, 'HomeDomainMapping').includes('DomainName: !Ref HomeDomain\n'));
  assert.ok(block(template, 'HomeWwwDomainMapping').includes('DomainName: !Ref HomeWwwDomain\n'));

  const hosts = block(block(template, 'WebFn'), 'HOME_HOSTS', 10);
  assert.ok(hosts.includes('- HasHomeDomain'));
  assert.ok(hosts.includes("- !Sub '${HomeDomainName},www.${HomeDomainName}'"));
  assert.ok(hosts.includes('- !Ref AWS::NoValue'));

  const outputs = block(template, 'Outputs', 0);
  for (const [output, value] of [
    ['HomeUrl', 'https://${HomeDomainName}/'],
    ['HomeDomainTarget', '!GetAtt HomeDomain.RegionalDomainName'],
    ['HomeWwwDomainTarget', '!GetAtt HomeWwwDomain.RegionalDomainName'],
  ]) {
    assert.ok(block(outputs, output).includes('Condition: HasHomeDomain'), output);
    assert.ok(block(outputs, output).includes(value), output);
  }
});

test('Cognito is not told about the home page', () => {
  for (const resource of ['UserPool', 'UserPoolClient', 'UserPoolDomain']) {
    assert.equal(/Home/.test(block(template, resource)), false, resource);
  }
});

test("deploy.sh takes the home page's two parameters", () => {
  const accepted = /^\s+([A-Za-z=*|]+)\)$/m;
  const line = deployScript.split('\n').find((text) => text.includes('ConsoleCertificateArn=*'));
  assert.match(line, accepted);
  assert.ok(line.includes('HomeDomainName=*'));
  assert.ok(line.includes('HomeCertificateArn=*'));
  assert.ok(deployScript.split('\n\n')[0].includes('HomeDomainName'), 'the usage names it');
});
