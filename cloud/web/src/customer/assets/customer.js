/**
 * The customer site's entry point (docs/customer-site.md): who is signed in, following the
 * address bar, loading what each page shows, and the sign-in pages.
 *
 * Two sessions, each with the console's own code (core.js createAuth), behind one sign-in form
 * (customer-core.js signInEither): the team's pool is asked first, then the customer pool.
 *
 *   - a customer's, with the customer pool. Its session is kept under keys of its own in this
 *     tab's sessionStorage (customer-core.js namespaced), and it reads the customer API.
 *   - an admin's, with the staff pool and the console's own web client, password and code always.
 *     Its session is kept under the console's own keys, which is what makes admin mode one
 *     sign-in: the console, served at /admin of this same origin, finds the session in this tab
 *     and opens without asking again. No token is ever put in an address.
 *
 * The home page for people who are not signed in is HTML in the page itself; everything else is
 * drawn here into #app from the state, with views.js's render().
 *
 * In the phone app (bridge.js, docs/mobile-apps.md "The app shell") the settings come from the app, each
 * session is kept in memory with the app holding its refresh token, the two APIs are at their own
 * addresses, and a person who is not signed in starts on the sign-in page rather than the home page.
 */

import {
  CODE_LENGTH,
  LIVE_SETTLE_MS,
  SESSION_CHANNEL,
  SIGNED_OUT_SIGNAL,
  codeComplete,
  createAuth,
  createBoardsWatch,
  createVersionWatch,
  enterCode,
  keyInCode,
  nextRead,
  scriptBuild,
} from './core.js';
import { h, render, toastView } from './views.js';
import {
  CUSTOMER_CHANNEL,
  CUSTOMER_PREFIX,
  PUBLIC_VIEWS,
  authConfig,
  boardIdFromLabel,
  createAccount,
  createCustomerApi,
  labelProblem,
  namespaced,
  parseRoute,
  signInEither,
  passwordProblem,
  readSiteConfig,
  routeHash,
} from './customer-core.js';
import {
  aboutView,
  accountView,
  aloneView,
  deviceView,
  devicesView,
  forgotView,
  helpView,
  mixesView,
  overviewView,
  sessionView,
  shellView,
  signInView,
} from './customer-views.js';
import {
  ImportProblem,
  boardSession,
  nowPlayingOf,
  LIMITS,
  RANGES,
  cleanJournal,
  emptyJournal,
  fileName,
  inRange,
  journalFile,
  mergeJournal,
  momentOf,
  readImport,
  sessionsCsv,
  transitionsOf,
  withMoment,
  withoutMoment,
  withoutSession,
} from './customer-mixes.js';

const REFRESH_MS = 30000;
const SESSION_CHECK_MS = 5000;
const TOAST_MS = 6000;

const landing = document.getElementById('landing');
const app = document.getElementById('app');
const toasts = document.getElementById('toasts');
const announcer = document.getElementById('announcer');

// The website's settings; in the app, the app's (setUp, below).
let site = readSiteConfig(document.querySelector('meta[name="cranium-config"]')?.content);
// The phone app's bridge, in the app only; bridge.js itself is fetched only there.
let bridgeScript = null;
let appBridge = null;
// Live updates (live.js, docs/live.md): fetched once the site has started, when its settings name the live API.
let live = null;
let liveQueued = false;
let refreshing = 0;
// Newer pages, once deployed (core.js createVersionWatch): made by fromApp, which knows whether this is the app.
let versionWatch = null;

function resource() {
  return { value: null, error: null, loadedAt: 0, loading: false };
}

const emptyCode = () => Array(CODE_LENGTH).fill('');

const state = {
  route: { view: 'landing' },
  // Where a page that needed a sign-in was going.
  after: null,
  customer: false,
  // A staff sign-in is also the customer identity for boards assigned to that staff sub.
  staffCustomer: false,
  admin: false,
  me: resource(),
  staff: resource(),
  boards: resource(),
  activity: resource(),
  // What their boards played (customer-mixes.js boardSession): the real sessions, which the mixes show when there are any.
  sessions: resource(),
  details: new Map(),
  // A customer's changes (docs/customer-site.md, "Customer actions"): the rename dialog, and their e-mails.
  boardDialog: null,
  claimForm: { code: '', busy: false, problem: null },
  // A nearby board is a local Bluetooth connection. Account data still comes only from the
  // customer API, which checks ownership on every request.
  pairing: { step: 'start', boards: [], board: null, target: null, accountBoard: null, status: null, problem: null },
  webScan: null,
  preferences: resource(),
  preferencesSave: { busy: false, problem: null, done: false },
  account: {
    profile: resource(),
    password: { busy: false, problem: null, done: false },
    authenticator: { step: 'idle', secret: '', digits: emptyCode(), busy: false, problem: null, done: null },
  },
  signIn: null,
  forgot: { step: 'email', email: '', digits: emptyCode(), busy: false, problem: null },
  sessionLeft: 0,
  // In the phone app: which app, and the biometric of the customer's sign-in on this phone. Null on the website.
  app: null,
};

// The two sign-ins and their tabs' channels.

function channel(name) {
  try {
    return typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel(name) : null;
  } catch {
    return null;
  }
}

const customerChannel = channel(CUSTOMER_CHANNEL);
// The console's own: its tabs, at /admin, sign the admin out here too, and the other way round.
const consoleChannel = channel(SESSION_CHANNEL);

const common = {
  location: window.location,
  history: window.history,
  fetch: window.fetch.bind(window),
  crypto: window.crypto,
};
let customerAuth = null;
let adminAuth = null;
let api = null;
let account = null;
let webCameraStream = null;
let webCameraVideo = null;
let webCameraFrame = 0;
let webCameraReading = false;
let webScanGeneration = 0;
// Where the console's API is: this origin on the website, the console's address in the app.
let consoleApi = '';

/**
 * The two sign-ins and the customer API, for the site's settings. On the website each session is kept in
 * this tab's sessionStorage, the admin's under the console's own keys, which the console under /admin
 * reads. In the app each is kept in memory, and the app keeps the refresh tokens (`vaults`); the console
 * under /admin asks the app for the admin's.
 */
function setUp({ storage, vaults = null, customerBase = '' }) {
  customerAuth = createAuth({
    ...common,
    config: authConfig(site, 'customer'),
    storage: storage(CUSTOMER_PREFIX),
    newPasswordHere: true,
    tellOtherTabs: () => customerChannel?.postMessage(SIGNED_OUT_SIGNAL),
    vault: vaults?.customer ?? null,
  });
  // The console's own keys, unprefixed: what the console under /admin reads. Clearing them clears them only.
  adminAuth = createAuth({
    ...common,
    config: authConfig(site, 'admin'),
    storage: storage(''),
    tellOtherTabs: () => consoleChannel?.postMessage(SIGNED_OUT_SIGNAL),
    vault: vaults?.admin ?? null,
  });
  api = createCustomerApi({
    auth: customerAuth,
    staffAuth: adminAuth,
    useStaff: () => state.staffCustomer,
    fetch: common.fetch,
    onUnauthorized: (staff) =>
      staff ? adminEnded() : customerEnded('Your session has ended. Sign in again to carry on.'),
    base: customerBase,
  });
  account = createAccount({ fetch: common.fetch, site, accessToken: () => customerAuth.accessToken() });
}

// Drawing.

let toastTimer = 0;
// Whether a message is on the screen: newer pages wait until it has been read.
let toastShown = false;

function clearToast() {
  clearTimeout(toastTimer);
  toastShown = false;
  render(toasts, h('div', { class: 'toast-gone', key: 'none' }));
}

function toast(message) {
  clearTimeout(toastTimer);
  toastShown = true;
  render(toasts, h('div', { class: 'toast', key: 'toast' }, toastView(message, clearToast)));
  announcer.textContent = message;
  toastTimer = setTimeout(clearToast, TOAST_MS);
}

const VIEWS = {
  overview: overviewView,
  devices: devicesView,
  device: deviceView,
  mixes: mixesView,
  session: sessionView,
  account: accountView,
  help: helpView,
  about: aboutView,
};
const TITLES = {
  landing: 'Cranium · Your DJ controller, without the laptop',
  'sign-in': 'Sign in',
  forgot: 'A new password',
  overview: 'Overview',
  devices: 'Devices',
  device: 'Your board',
  mixes: 'Mixes',
  session: 'Session',
  account: 'Account',
  help: 'Help',
  about: 'About',
};
const MIX_TITLES = {
  history: 'History',
  sessions: 'History',
  transitions: 'History',
  library: 'Track library',
  listening: 'Your listening',
  moments: 'Saved moments',
};

let drawnView = null;

function draw() {
  if (!site) return;
  const { view } = state.route;
  const title = view === 'mixes' ? (MIX_TITLES[state.route.tab] ?? TITLES.mixes) : TITLES[view];
  document.title = view === 'landing' ? TITLES.landing : `${title ?? 'Cranium'} · Cranium`;
  if (view === 'landing') {
    landing.hidden = false;
    app.hidden = true;
    drawnView = view;
    return;
  }
  landing.hidden = true;
  app.hidden = false;
  const ctx = context();
  let tree;
  if (view === 'sign-in') tree = signInView(signInModel());
  else if (view === 'forgot') tree = forgotView(forgotModel());
  else if ((view === 'help' || view === 'about') && !state.customer && !state.admin) tree = aloneView(VIEWS[view](ctx));
  else tree = shellView(ctx, VIEWS[view](ctx));
  render(app, tree);
  if (drawnView !== view) {
    drawnView = view;
    window.scrollTo?.(0, 0);
    document.getElementById('page-title')?.focus();
  }
}

// Following the address bar.

function go(route) {
  const hash = routeHash(route);
  if (window.location.hash === hash) follow();
  else window.location.hash = hash;
}

function follow() {
  const route = parseRoute(window.location.hash);
  const signedIn = state.customer || state.admin;
  // An anchor of the home page, such as #how: the home page, scrolled there by the browser.
  if (route === null) {
    if (signedIn) {
      go({ view: 'overview' });
      return;
    }
    // The app is not a place to be told what Cranium is: it opens on the sign-in.
    if (appBridge) {
      go({ view: 'sign-in' });
      return;
    }
    state.route = { view: 'landing' };
    draw();
    return;
  }
  if (route.view === 'landing' && signedIn) return go({ view: 'overview' });
  if (route.view === 'landing' && appBridge) return go({ view: 'sign-in' });
  if (!PUBLIC_VIEWS.includes(route.view) && !signedIn) {
    state.after = route;
    return go({ view: 'sign-in' });
  }
  if (
    route.view !== 'devices' &&
    ['reading-label', 'scanning', 'connecting', 'connected'].includes(state.pairing.step)
  ) {
    pairingActions.close();
  }
  // An admin without a customer account has no boards of their own: a board's page is the list's page.
  if (route.view === 'device' && !state.customer) return go({ view: 'devices' });
  if (route.view === 'sign-in' && state.customer) return go({ view: 'overview' });
  if (route.view !== 'sign-in') state.signIn = null;
  else beginSignIn();
  if (route.view === 'forgot' && state.route.view !== 'forgot') {
    state.forgot = { step: 'email', email: lastEmail, digits: emptyCode(), busy: false, problem: null };
  }
  state.route = route;
  draw();
  refresh(true);
  return undefined;
}

// Loading.

async function load(target, read) {
  if (target.loading) return;
  target.loading = true;
  try {
    target.value = await read();
    target.error = null;
    target.loadedAt = Date.now();
  } catch (error) {
    target.error = error;
  } finally {
    target.loading = false;
  }
}

function detailOf(id) {
  if (!state.details.has(id)) state.details.set(id, resource());
  return state.details.get(id);
}

async function readSessions() {
  const { sessions, nowPlaying } = await api.sessions();
  return {
    sessions: sessions.map(boardSession).filter((session) => session !== null),
    nowPlaying: nowPlaying.map(nowPlayingOf).filter((item) => item !== null),
  };
}

async function readProfile() {
  const profile = await account.profile();
  if (!profile.ok) {
    throw new Error(
      profile.problem === 'session-ended' ? 'Your session has ended.' : 'Your account could not be read.'
    );
  }
  return profile;
}

let timer = 0;
// When the page next reads all that it shows. A read of the boards alone, made before that on a board's
// account, leaves it where it is.
let wholeAt = 0;
// Until when a live message about a board is still to be followed by one more read (LIVE_SETTLE_MS).
let settleAt = 0;
// The reads made on the boards' account, one for each answer (core.js, as on the console).
const boardsWatch = createBoardsWatch();

/**
 * Read what the page shows. `boardsOnly` for a read on a board's account, when its time is about to run out
 * or a live message has just spoken of it: the boards alone, and what else the page shows keeps its pace.
 */
async function refresh(full, boardsOnly = false) {
  clearTimeout(timer);
  const { view } = state.route;
  const jobs = [];
  if (state.customer) {
    if (state.me.value === null) jobs.push(load(state.me, () => api.me()));
    if (view === 'overview' || view === 'devices') jobs.push(load(state.boards, () => api.boards()));
    if (view === 'overview' && !boardsOnly) jobs.push(load(state.activity, () => api.activity()));
    if (['overview', 'mixes', 'session'].includes(view) && !boardsOnly) jobs.push(load(state.sessions, readSessions));
    if (view === 'device') {
      const { id } = state.route;
      jobs.push(load(detailOf(id), () => api.board(id)));
    }
    if (view === 'account' && !state.staffCustomer && (full || state.account.profile.value === null))
      jobs.push(load(state.account.profile, readProfile));
    if (view === 'account' && !state.staffCustomer && (full || state.preferences.value === null))
      jobs.push(load(state.preferences, () => api.preferences()));
  }
  if (state.admin && state.staff.value === null) jobs.push(load(state.staff, staffMe));
  if (view === 'account' && full && state.app) jobs.push(readBiometric());
  if (jobs.length === 0) return;
  draw();
  refreshing += 1;
  try {
    await Promise.all(jobs);
  } finally {
    refreshing -= 1;
  }
  draw();
  // A change was told while this refresh was reading: read once more, now.
  if (liveQueued && refreshing === 0) {
    liveQueued = false;
    await refresh(false);
    return;
  }
  if (['overview', 'devices', 'device'].includes(view) && document.visibilityState !== 'hidden') {
    // What the page holds of its boards: the list, or on a board's page that board.
    const held = view === 'device' ? detailOf(state.route.id) : state.boards;
    const boards = view === 'device' ? (held.value?.board ? [held.value.board] : []) : held.value;
    const now = Date.now();
    // The page's usual pace counts from its last read of everything, and after a read that failed from that.
    if (!boardsOnly || held.error) wholeAt = now + REFRESH_MS;
    if (settleAt <= now) settleAt = 0;
    const next = nextRead({
      own: wholeAt - now,
      boards: boardsWatch.due(held, boards, now),
      settle: settleAt > 0 ? settleAt - now : 0,
    });
    timer = setTimeout(() => {
      if (next.boardsOnly) boardsWatch.asked(held);
      refresh(false, next.boardsOnly);
    }, next.wait);
  }
}

/**
 * The live API said a board of this customer's changed, or which boards are theirs did (live.js): the
 * pages that show boards read them again at once. A board's page, only for its own board.
 */
function liveChanged({ boards, what, resync }) {
  // A moment to ask whether newer pages are deployed too (at most every 5 minutes, core.js).
  if (document.visibilityState !== 'hidden') versionWatch.check();
  if (!state.customer || state.staffCustomer || document.visibilityState === 'hidden') return;
  const { view, id } = state.route;
  if (!['overview', 'devices', 'device'].includes(view)) return;
  if (view === 'device' && !resync && !what.includes('ownership') && !boards.includes(id)) return;
  if (what.includes('board')) settleAt = Date.now() + LIVE_SETTLE_MS;
  if (refreshing > 0) {
    liveQueued = true;
    return;
  }
  refresh(false);
}

/** Fetch live.js once, and keep the WebSocket while a customer is signed in and the page is in view. */
function startLive() {
  if (!site?.liveUrl || live !== null) return;
  live = { sync() {} };
  import('./live.js')
    .then((module) => {
      live = module.createLive({
        url: module.readLiveUrl(site.liveUrl),
        accessToken: () => (state.customer && !state.staffCustomer ? customerAuth.accessToken() : null),
        onChange: liveChanged,
      });
      live.start();
    })
    .catch((error) => {
      console.error(error);
      live = null;
    });
}

/** Who the admin is, from the console's own API: their address and whether they may change things. */
async function staffMe() {
  const token = adminAuth.accessToken();
  if (token === null) throw new Error('The admin session has ended.');
  let response;
  try {
    response = await common.fetch(`${consoleApi}/api/me`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
    });
  } catch {
    throw new Error('The console could not be reached.');
  }
  if (response.status === 401) {
    adminAuth.tokenRefused();
    adminEnded();
    throw new Error('The admin session has ended.');
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || body === null) throw new Error('This account has no access to the console.');
  return { email: typeof body.email === 'string' ? body.email.slice(0, 320) : '', canWrite: body.canWrite === true };
}

// Sessions.

function customerEnded(lead) {
  if (!state.customer) return;
  state.customer = false;
  state.staffCustomer = false;
  state.me = resource();
  state.boards = resource();
  state.activity = resource();
  state.sessions = resource();
  state.details.clear();
  state.account.profile = resource();
  state.boardDialog = null;
  state.preferences = resource();
  state.preferencesSave = { busy: false, problem: null, done: false };
  if (state.admin) {
    state.customer = true;
    state.staffCustomer = true;
    draw();
    refresh(true);
    return;
  }
  if (!state.admin && !PUBLIC_VIEWS.includes(state.route.view)) {
    state.after = state.route;
    state.signIn = null;
    beginSignIn(lead);
    go({ view: 'sign-in' });
    return;
  }
  draw();
}

function adminEnded() {
  if (!state.admin) return;
  state.admin = false;
  state.staff = resource();
  if (state.staffCustomer) {
    state.staffCustomer = false;
    state.customer = customerAuth.accessToken() !== null;
    state.me = resource();
    state.boards = resource();
    state.activity = resource();
    state.sessions = resource();
    state.details.clear();
    if (state.customer) state.sessionLeft = customerAuth.secondsLeft();
  }
  if (!state.customer && !PUBLIC_VIEWS.includes(state.route.view)) {
    state.signIn = null;
    beginSignIn('Your admin session has ended. Sign in again to carry on.');
    go({ view: 'sign-in' });
    return;
  }
  draw();
}

let renewing = false;

function checkSessions() {
  // Newer pages: asked for while the page is in view (at most every 5 minutes), taken once nothing would be lost.
  if (document.visibilityState !== 'hidden') versionWatch.check();
  versionWatch.settle();
  // The WebSocket follows the customer's sign-in: closed while signed out or hidden, opened again with a new token.
  live?.sync();
  // In the app, the app renews a session that is about to end; it is over only if the app cannot.
  if (appBridge && !renewing) {
    const due = [
      [state.customer && !state.staffCustomer, customerAuth],
      [state.admin, adminAuth],
    ].filter(([on, auth]) => on && auth.inApp && auth.needsRenewal());
    if (due.length > 0) {
      renewing = true;
      Promise.all(due.map(([, auth]) => auth.renew())).finally(() => {
        renewing = false;
      });
      return;
    }
  }
  if (state.customer && !state.staffCustomer && customerAuth.accessToken() === null)
    customerEnded('Your session has ended. Sign in again to carry on.');
  if (state.admin && adminAuth.accessToken() === null) adminEnded();
  if (state.customer) state.sessionLeft = state.staffCustomer ? adminAuth.secondsLeft() : customerAuth.secondsLeft();
}

function signOut() {
  stopWebCamera();
  clearTimeout(timer);
  // The admin's keys first, then the customer's, whose sign-out takes the tab home.
  if (state.admin && state.customer) {
    adminAuth.signedOutElsewhere();
    consoleChannel?.postMessage(SIGNED_OUT_SIGNAL);
    // In the app the admin's sign-in is kept by the app: it forgets and revokes that one too.
    if (adminAuth.inApp) appBridge.call('auth.signOut', { pool: 'admin' }).catch(() => {});
    customerAuth.signOut();
  } else if (state.customer) {
    customerAuth.signOut();
  } else if (state.admin) {
    adminAuth.signOut();
  }
}

function stopWebCamera() {
  if (webCameraFrame) cancelAnimationFrame(webCameraFrame);
  webCameraFrame = 0;
  webCameraReading = false;
  for (const track of webCameraStream?.getTracks?.() ?? []) track.stop();
  webCameraStream = null;
  if (webCameraVideo) webCameraVideo.srcObject = null;
  webCameraVideo = null;
}

async function claimStaffBoard(boardId) {
  const token = adminAuth.accessToken();
  if (token === null) throw new Error('Your session has ended. Sign in again, then try once more.');
  let response;
  try {
    response = await common.fetch(`${consoleApi}/api/customers/self/boards/claim`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ boardId }),
      cache: 'no-store',
      credentials: 'omit',
    });
  } catch {
    throw new Error('Cranium could not be reached. Check the connection.');
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || payload === null) {
    const message = payload?.error?.message;
    throw new Error(typeof message === 'string' ? message : 'This board could not be added to your account.');
  }
}

async function pairingTargetForSignedIn(boardId) {
  try {
    return await api.pairingTarget(boardId);
  } catch (error) {
    if (!state.staffCustomer || error?.status !== 404) throw error;
    // A staff user may add only an unassigned board. The console verifies the board is registered
    // and its physical button has opened a fresh Bluetooth window before assigning it to this sub.
    await claimStaffBoard(boardId);
    return await api.pairingTarget(boardId);
  }
}

function closeWebScanner() {
  webScanGeneration += 1;
  stopWebCamera();
  state.webScan = null;
  draw();
}

async function readWebCameraFrame(generation) {
  if (generation !== webScanGeneration || !state.webScan || !webCameraVideo || !webCameraStream || webCameraReading)
    return;
  if (webCameraVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    webCameraFrame = requestAnimationFrame(() => readWebCameraFrame(generation));
    return;
  }
  webCameraReading = true;
  try {
    const [code] = await state.webScan.detector.detect(webCameraVideo);
    if (code?.rawValue) {
      const id = boardIdFromLabel(code.rawValue, site.home);
      if (id === null) throw new Error('That QR code is not a Cranium board label.');
      const { board } = await pairingTargetForSignedIn(id);
      if (generation !== webScanGeneration || !state.webScan) return;
      stopWebCamera();
      state.webScan = null;
      go({ view: 'device', id: board.id });
      return;
    }
  } catch (error) {
    // A failed match (including a board not owned by this account) stops the scan and says why.
    if (generation !== webScanGeneration || !state.webScan) return;
    if (error instanceof Error) {
      stopWebCamera();
      state.webScan = { status: 'error', problem: error.message || 'This board could not be opened.' };
      draw();
      return;
    }
  } finally {
    webCameraReading = false;
  }
  if (generation === webScanGeneration && state.webScan && webCameraStream) {
    webCameraFrame = requestAnimationFrame(() => readWebCameraFrame(generation));
  }
}

async function scanWebLabel() {
  const generation = ++webScanGeneration;
  stopWebCamera();
  state.webScan = { status: 'starting', problem: null, detector: null };
  draw();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    state.webScan = { status: 'error', problem: 'Camera access needs a secure connection and browser permission.' };
    draw();
    return;
  }
  if (typeof window.BarcodeDetector !== 'function') {
    state.webScan = {
      status: 'error',
      problem: 'QR scanning is not supported by this browser. Use the iPhone app instead.',
    };
    draw();
    return;
  }
  try {
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    if (generation !== webScanGeneration || !state.webScan) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    webCameraStream = stream;
    state.webScan = { status: 'scanning', problem: null, detector };
    draw();
    if (webCameraVideo) {
      webCameraVideo.srcObject = webCameraStream;
      await webCameraVideo.play();
      webCameraFrame = requestAnimationFrame(() => readWebCameraFrame(generation));
    }
  } catch (error) {
    if (generation !== webScanGeneration || !state.webScan) return;
    stopWebCamera();
    state.webScan = {
      status: 'error',
      problem:
        error?.name === 'NotAllowedError'
          ? 'Allow camera access in your browser, then try again.'
          : 'The camera could not be opened. Check that it is connected and not in use by another app.',
    };
    draw();
  }
}

// Sign-in pages.

let lastEmail = '';
let passwordField = null;
let currentField = null;
let newField = null;
let againField = null;

const authOf = (kind) => (kind === 'admin' ? adminAuth : customerAuth);

/**
 * The one sign-in page, fresh unless a sign-in is under way; `lead` says why it is shown. Whose
 * account it is (`kind`, admin or customer) is known only once a pool has taken the password.
 */
function beginSignIn(lead = null) {
  if (state.signIn && lead === null) return;
  adminAuth.cancelPasswordSignIn();
  customerAuth.cancelPasswordSignIn();
  state.signIn = {
    kind: null,
    step: 'password',
    email: lastEmail,
    digits: emptyCode(),
    busy: false,
    problem: null,
    tries: 0,
    lead,
  };
}

function setSignIn(changes) {
  state.signIn = { ...state.signIn, ...changes };
  draw();
}

function focusOn(id) {
  const el = document.getElementById(id);
  el?.focus();
  el?.select?.();
}

const focusBox = (prefix, index) => focusOn(`${prefix}-digit-${index + 1}`);

function afterStep(outcome) {
  if (!state.signIn) return;
  const { kind } = state.signIn;
  const tries = state.signIn.tries + 1;
  if (outcome.step === 'done') {
    signedIn(kind);
  } else if (outcome.step === 'code') {
    const cleared = !outcome.problem || outcome.problem === 'wrong-code' || outcome.problem === 'too-many';
    setSignIn({
      step: 'code',
      busy: false,
      problem: outcome.problem ?? null,
      tries,
      digits: cleared ? emptyCode() : state.signIn.digits,
    });
    if (cleared) focusBox('code', 0);
  } else if (outcome.step === 'new-password') {
    setSignIn({ step: 'new-password', busy: false, problem: outcome.problem ?? null, tries });
    focusOn('first-password');
  } else if (outcome.step === 'elsewhere') {
    setSignIn({ step: 'elsewhere', busy: false, problem: null, tries });
  } else {
    setSignIn({ step: 'password', busy: false, problem: outcome.problem ?? 'failed', tries, digits: emptyCode() });
    focusOn(state.signIn.email === '' ? 'signin-email' : 'signin-password');
  }
}

async function signedIn(kind) {
  state.signIn = null;
  if (kind === 'admin') {
    state.admin = true;
    state.staffCustomer = true;
    state.customer = true;
    state.sessionLeft = adminAuth.secondsLeft();
    state.me = resource();
    state.boards = resource();
    state.activity = resource();
    state.sessions = resource();
    state.staff = resource();
    state.details.clear();
    state.after = null;
    go({ view: 'overview' });
    await authOf(kind).revocation();
    refresh(true);
    return;
  }
  state.customer = true;
  state.sessionLeft = customerAuth.secondsLeft();
  const after = state.after ?? { view: 'overview' };
  state.after = null;
  go(after);
  const revoked = await authOf(kind).revocation();
  if (revoked === 'refused' || revoked === 'failed') {
    toast(
      'The sign-in service did not confirm that the unused refresh token was revoked. It expires by itself within the hour.'
    );
  }
}

/** The six boxes of a code, for whichever form holds them. `whenFull` sends a code once all six are in. */
function boxes(read, write, prefix, whenFull = null) {
  const entered = (digits, focus) => {
    write({ digits, problem: null });
    focusBox(prefix, focus);
    if (whenFull && codeComplete(digits) && !read().busy) whenFull();
  };
  return {
    enterDigits(index, text) {
      const { digits, focus } = enterCode(read().digits, index, text);
      entered(digits, focus);
    },
    pasteDigits(index, event) {
      const text = event.clipboardData?.getData('text') ?? '';
      event.preventDefault();
      const { digits, focus } = enterCode(read().digits, index, text);
      entered(digits, focus);
    },
    keyInBox(index, event) {
      const moved = keyInCode(read().digits, index, event.key);
      if (moved === null) return;
      event.preventDefault();
      write({ digits: moved.digits });
      focusBox(prefix, moved.focus);
    },
  };
}

const fieldRefs = {
  passwordRef: (el) => {
    passwordField = el;
  },
  newRef: (el) => {
    newField = el;
  },
  againRef: (el) => {
    againField = el;
  },
};

const signInControls = {
  ...fieldRefs,
  setEmail(value) {
    lastEmail = value;
    state.signIn = { ...state.signIn, email: value };
  },
  async submitPassword() {
    const password = passwordField?.value ?? '';
    if (passwordField) passwordField.value = '';
    setSignIn({ busy: true, problem: null });
    // The team's pool first, then the customer pool: one try each, and the same words whichever refused.
    const { kind, outcome } = await signInEither(
      { admin: adminAuth, customer: customerAuth },
      state.signIn.email,
      password
    );
    if (!state.signIn) return;
    state.signIn = { ...state.signIn, kind };
    afterStep(outcome);
  },
  async submitCode() {
    if (!codeComplete(state.signIn.digits)) {
      setSignIn({ problem: 'short-code', tries: state.signIn.tries + 1 });
      return;
    }
    setSignIn({ busy: true, problem: null });
    afterStep(await authOf(state.signIn.kind).sendCode(state.signIn.digits.join('')));
  },
  async submitNewPassword() {
    const next = newField?.value ?? '';
    const problem = passwordProblem(next, againField?.value ?? '');
    if (problem) {
      setSignIn({ problem, tries: state.signIn.tries + 1 });
      return;
    }
    for (const field of [newField, againField]) if (field) field.value = '';
    setSignIn({ busy: true, problem: null });
    afterStep(await authOf(state.signIn.kind).sendNewPassword(next));
  },
  startOver() {
    adminAuth.cancelPasswordSignIn();
    customerAuth.cancelPasswordSignIn();
    setSignIn({ step: 'password', kind: null, busy: false, problem: null, digits: emptyCode() });
    focusOn('signin-password');
  },
  ...boxes(
    () => state.signIn,
    setSignIn,
    'code',
    () => signInControls.submitCode()
  ),
};

function signInModel() {
  // Between a finished sign-in and the page it leads to, the page it came from is drawn once more.
  const model = state.signIn ?? {
    kind: null,
    step: 'password',
    email: lastEmail,
    digits: emptyCode(),
    busy: true,
    problem: null,
    tries: 0,
    lead: null,
  };
  // Offline mode, above the form in the apps that offer it (the console's Offline page needs no sign-in).
  return { ...model, ...signInControls, adminPath: site.adminPath, offline: state.app?.offline === true };
}

function setForgot(changes) {
  state.forgot = { ...state.forgot, ...changes };
  draw();
}

const forgotControls = {
  ...fieldRefs,
  setEmail(value) {
    lastEmail = value;
    state.forgot = { ...state.forgot, email: value };
  },
  async submitEmail() {
    setForgot({ busy: true, problem: null });
    const result = await account.forgotPassword(state.forgot.email);
    if (result.ok) {
      setForgot({ step: 'code', busy: false, digits: emptyCode() });
      focusBox('reset', 0);
    } else {
      setForgot({ busy: false, problem: result.problem });
    }
  },
  async submitReset() {
    const next = newField?.value ?? '';
    const problem = codeComplete(state.forgot.digits) ? passwordProblem(next, againField?.value ?? '') : 'short-code';
    if (problem) {
      setForgot({ problem });
      return;
    }
    setForgot({ busy: true, problem: null });
    const result = await account.confirmForgotPassword(state.forgot.email, state.forgot.digits.join(''), next);
    if (result.ok) {
      for (const field of [newField, againField]) if (field) field.value = '';
      setForgot({ step: 'done', busy: false });
    } else {
      setForgot({
        busy: false,
        problem: result.problem,
        digits: result.problem === 'wrong-code' ? emptyCode() : state.forgot.digits,
      });
    }
  },
  startOver() {
    setForgot({ step: 'email', problem: null, digits: emptyCode() });
  },
  // The code of a reset goes with the new password, so it is not sent by itself.
  ...boxes(() => state.forgot, setForgot, 'reset'),
};

function forgotModel() {
  return { ...state.forgot, ...forgotControls };
}

// The account page.

function setPassword(changes) {
  state.account.password = { ...state.account.password, ...changes };
  draw();
}

const passwordControls = {
  refs: {
    current: (el) => {
      currentField = el;
    },
    next: fieldRefs.newRef,
    again: fieldRefs.againRef,
  },
  async submit() {
    const current = currentField?.value ?? '';
    const next = newField?.value ?? '';
    const problem = passwordProblem(next, againField?.value ?? '');
    if (problem) {
      setPassword({ problem, done: false });
      return;
    }
    setPassword({ busy: true, problem: null, done: false });
    const result = await account.changePassword(current, next);
    if (result.ok) for (const field of [currentField, newField, againField]) if (field) field.value = '';
    setPassword({ busy: false, problem: result.ok ? null : result.problem, done: result.ok });
  },
};

function setAuthenticator(changes) {
  state.account.authenticator = { ...state.account.authenticator, ...changes };
  draw();
}

const authenticatorControls = {
  async start() {
    setAuthenticator({ busy: true, problem: null, done: null });
    const result = await account.startAuthenticator();
    if (result.ok) setAuthenticator({ step: 'secret', secret: result.secret, digits: emptyCode(), busy: false });
    else setAuthenticator({ busy: false, problem: result.problem });
  },
  async confirm() {
    const { digits } = state.account.authenticator;
    if (!codeComplete(digits)) {
      setAuthenticator({ problem: 'short-code' });
      return;
    }
    setAuthenticator({ busy: true, problem: null });
    const result = await account.confirmAuthenticator(digits.join(''));
    if (!result.ok) {
      setAuthenticator({ busy: false, problem: result.problem, digits: emptyCode() });
      focusBox('mfa', 0);
      return;
    }
    await load(state.account.profile, readProfile);
    setAuthenticator({
      step: 'idle',
      secret: '',
      busy: false,
      done: 'Two-step sign-in is on. From your next sign-in, Cranium asks for a code too.',
    });
  },
  askToStop() {
    setAuthenticator({ step: 'confirm-off', problem: null, done: null });
  },
  async stop() {
    setAuthenticator({ busy: true, problem: null });
    const result = await account.stopAuthenticator();
    if (result.ok) await load(state.account.profile, readProfile);
    setAuthenticator({
      step: result.ok ? 'idle' : 'confirm-off',
      busy: false,
      problem: result.ok ? null : result.problem,
      done: result.ok ? 'Two-step sign-in is off.' : null,
    });
  },
  cancel() {
    setAuthenticator({ step: 'idle', secret: '', problem: null, busy: false });
  },
  async copy() {
    try {
      const { secret } = state.account.authenticator;
      if (appBridge?.has('clipboard')) await appBridge.call('clipboard.write', { text: secret, expiresIn: 600 });
      else await window.navigator.clipboard.writeText(secret);
      toast('The setup key is copied.');
    } catch {
      toast('It could not be copied. Select the key and copy it by hand.');
    }
  },
  ...boxes(
    () => state.account.authenticator,
    setAuthenticator,
    'mfa',
    () => authenticatorControls.confirm()
  ),
};

/** What the views are given: the state, with the controls of the account page beside its data. */
function context() {
  return {
    state: {
      ...state,
      account: {
        ...state.account,
        password: { ...state.account.password, ...passwordControls },
        authenticator: { ...state.account.authenticator, ...authenticatorControls },
      },
    },
    site,
    mixes: mixesContext(),
    actions: {
      refresh: () => refresh(true),
      signOut,
      mix: mixActions,
      board: boardActions,
      claim: claimActions,
      preferences: preferenceActions,
      pairing: pairingActions,
      scanWeb: {
        open: scanWebLabel,
        close: closeWebScanner,
        attach: (video) => {
          webCameraVideo = video;
        },
      },
      ...appActions,
    },
    now: Date.now(),
  };
}

// The mixes (customer-mixes.js): what the boards sent, and the journal of what this person imported, kept under
// their e-mail address. On the website it is this browser's localStorage. In the app the page's own storage does not
// last (the iPhone app's web view keeps nothing on disk), so the app keeps it (storage.*, apps/shared/bridge.json),
// on the phone only; an app without storage.* keeps it as long as the page. Export makes a backup either way.

const JOURNAL_KEY = 'cranium.mixes.journal.v1:';
const PREFS_KEY = 'cranium.mixes.prefs.v1';
const mixes = {
  owner: null,
  journal: emptyJournal(),
  range: 'all',
  query: '',
  libraryQuery: '',
  dialog: null,
  storage: true,
};

function localStore() {
  try {
    const store = window.localStorage;
    const probe = 'cranium.mixes.probe';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch {
    return null;
  }
}

/** The app, when it keeps what the page means to keep; null on the website and in an app without storage.*. */
function appStore() {
  return appBridge?.has('storage') ? appBridge : null;
}

function ownerOf() {
  const person = state.customer ? state.me.value : state.staff.value;
  return typeof person?.email === 'string' && person.email !== '' ? person.email.toLowerCase() : null;
}

/** The journal and the choices from their kept text; anything unreadable is the empty journal and the defaults. */
function takeKept(journalText, prefsText) {
  try {
    mixes.journal = cleanJournal(JSON.parse(journalText ?? 'null'));
  } catch {
    mixes.journal = emptyJournal();
  }
  let prefs = null;
  try {
    prefs = JSON.parse(prefsText ?? 'null');
  } catch {
    prefs = null;
  }
  // Only the range: the "source" an earlier version kept beside it (the journal, or the demo the site had before
  // console 2.31.23) is not read, and the journal is what shows.
  mixes.range = RANGES.some(([value]) => value === prefs?.range) ? prefs.range : 'all';
}

/** The journal of whoever is signed in, read once for each person. */
function followOwner() {
  const owner = ownerOf();
  if (owner === mixes.owner) return;
  mixes.owner = owner;
  mixes.dialog = null;
  const app = appStore();
  if (app) {
    mixes.storage = true;
    takeKept(null, null);
    if (owner) readFromApp(app, owner);
    return;
  }
  const store = localStore();
  mixes.storage = store !== null;
  takeKept(store && owner ? store.getItem(JOURNAL_KEY + owner) : null, store?.getItem(PREFS_KEY) ?? null);
}

/**
 * What the app kept for this person, and then the page again. What an app before storage.* left in the page's
 * own storage (the Android app's lasts) is taken over once. Nothing is replaced that the person changed meanwhile.
 */
async function readFromApp(app, owner) {
  const before = mixes.journal;
  const key = JOURNAL_KEY + owner;
  try {
    const [journal, prefs] = await Promise.all([
      app.call('storage.get', { key }).then((answer) => answer?.value ?? null),
      app.call('storage.get', { key: PREFS_KEY }).then((answer) => answer?.value ?? null),
    ]);
    const page = localStore();
    const earlier = journal === null ? (page?.getItem(key) ?? null) : null;
    const earlierPrefs = prefs === null ? (page?.getItem(PREFS_KEY) ?? null) : null;
    if (earlier !== null) app.call('storage.set', { key, value: earlier }).catch(() => {});
    if (earlierPrefs !== null) app.call('storage.set', { key: PREFS_KEY, value: earlierPrefs }).catch(() => {});
    if (mixes.owner !== owner || mixes.journal !== before) return;
    takeKept(journal ?? earlier, prefs ?? earlierPrefs);
  } catch {
    if (mixes.owner !== owner) return;
    mixes.storage = false;
  }
  draw();
}

function keepJournal() {
  if (!mixes.owner) {
    mixes.storage = false;
    return;
  }
  const app = appStore();
  if (app) {
    const owner = mixes.owner;
    app.call('storage.set', { key: JOURNAL_KEY + owner, value: JSON.stringify(mixes.journal) }).catch(() => {
      if (mixes.owner !== owner) return;
      mixes.storage = false;
      toast('The app did not keep your journal: export a backup before you close it.');
      draw();
    });
    return;
  }
  const store = localStore();
  if (!store) {
    mixes.storage = false;
    return;
  }
  try {
    store.setItem(JOURNAL_KEY + mixes.owner, JSON.stringify(mixes.journal));
  } catch {
    mixes.storage = false;
    toast('This browser did not keep your journal: export a backup before you close the page.');
  }
}

function keepPrefs() {
  const value = JSON.stringify({ range: mixes.range });
  const app = appStore();
  if (app) {
    // Only a preference: the page goes on without it.
    app.call('storage.set', { key: PREFS_KEY, value }).catch(() => {});
    return;
  }
  try {
    localStore()?.setItem(PREFS_KEY, value);
  } catch {
    // Only a preference: the page goes on without it.
  }
}

function mixesContext() {
  followOwner();
  const now = Date.now();
  // The board's own sessions when it has sent any; else the journal of what this person imported. Nothing else.
  const sent = state.customer ? (state.sessions.value?.sessions ?? []) : [];
  const fromBoard = sent.length > 0;
  const all = fromBoard ? sent : mixes.journal.sessions;
  const pairs = new Map(transitionsOf([...sent, ...mixes.journal.sessions]).map((pair) => [pair.id, pair]));
  return {
    ...mixes,
    fromBoard,
    source: fromBoard ? 'board' : 'journal',
    nowPlaying: fromBoard ? (state.sessions.value?.nowPlaying ?? []) : [],
    // Where the journal is kept, as the pages say it.
    app: state.app !== null,
    place: state.app ? 'this app' : 'this browser',
    elsewhere: state.app ? 'the website or another phone' : 'another browser',
    allSessions: all,
    sessions: inRange(all, mixes.range, now),
    pairs,
    find: (id) =>
      sent.find((session) => session.id === id) ?? mixes.journal.sessions.find((session) => session.id === id) ?? null,
  };
}

function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return window.btoa(binary);
}

/** A file for the person: the app's share sheet in the app, a download on the website. */
async function giveFile(name, type, body) {
  if (appBridge?.has('share')) {
    try {
      await appBridge.call('file.share', { name, type, data: utf8Base64(body) });
    } catch (error) {
      if (error?.code !== 'cancelled') toast(error?.message ?? 'The app could not share the file.');
    }
    return;
  }
  const url = URL.createObjectURL(new Blob([body], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// A customer's changes: a board's name of their own, and which e-mails they want.

/** Put a board as the API answered it after a change into every list that shows it. */
function boardChanged(board) {
  const detail = state.details.get(board.id);
  if (detail?.value) detail.value = { ...detail.value, board };
  if (Array.isArray(state.boards.value)) {
    state.boards.value = state.boards.value.map((item) => (item.id === board.id ? board : item));
  }
}

const boardActions = {
  rename(board) {
    state.boardDialog = {
      kind: 'rename',
      id: board.id,
      name: board.label ?? '',
      shown: board.name,
      busy: false,
      problem: null,
    };
    draw();
  },
  waiting(board) {
    state.boardDialog = { kind: 'waiting', id: board.id, shown: board.name };
    draw();
  },
  unclaim(board) {
    state.boardDialog = { kind: 'unclaim', id: board.id, shown: board.name, busy: false, problem: null };
    draw();
  },
  async release() {
    const model = state.boardDialog;
    if (model?.kind !== 'unclaim' || model.busy) return;
    state.boardDialog = { ...model, busy: true, problem: null };
    draw();
    try {
      await api.unclaimBoard(model.id);
      state.boards.value = (state.boards.value ?? []).filter((board) => board.id !== model.id);
      state.details.delete(model.id);
      state.boardDialog = null;
      toast('The board was removed from your account.');
      go({ view: 'devices' });
      await refresh(true);
    } catch (error) {
      state.boardDialog = { ...model, busy: false, problem: error?.message || 'The board could not be unclaimed.' };
    }
    draw();
  },
  setName(value) {
    if (state.boardDialog?.kind !== 'rename') return;
    state.boardDialog = { ...state.boardDialog, name: String(value), problem: null };
    draw();
  },
  close() {
    if (state.boardDialog === null || state.boardDialog.busy) return;
    state.boardDialog = null;
    draw();
  },
  async save() {
    const model = state.boardDialog;
    if (model?.kind !== 'rename' || model.busy) return;
    const problem = labelProblem(model.name);
    if (problem) {
      state.boardDialog = { ...model, problem };
      draw();
      return;
    }
    state.boardDialog = { ...model, busy: true, problem: null };
    draw();
    try {
      const board = await api.renameBoard(model.id, model.name);
      boardChanged(board);
      state.boardDialog = null;
      toast(board.label ? `Renamed to “${board.label}”.` : 'Your name for the board is taken away.');
    } catch (error) {
      state.boardDialog = { ...model, busy: false, problem: error?.message || 'The name could not be saved.' };
    }
    draw();
  },
};

const claimActions = {
  setCode(code) {
    state.claimForm = {
      ...state.claimForm,
      code: String(code)
        .replace(/[^0-9a-f]/gi, '')
        .toLowerCase()
        .slice(0, 64),
      problem: null,
    };
    draw();
  },
  async submit() {
    const model = state.claimForm;
    if (model.busy) return;
    if (!/^[0-9a-f]{64}$/.test(model.code)) {
      state.claimForm = { ...model, problem: 'Enter the 64-character claim code that came with your board.' };
      draw();
      return;
    }
    state.claimForm = { ...model, busy: true, problem: null };
    draw();
    try {
      const board = await api.claimBoard(model.code);
      state.boards.value = [...(Array.isArray(state.boards.value) ? state.boards.value : []), board];
      state.claimForm = { code: '', busy: false, problem: null };
      toast(`${board.name || 'Your board'} is on your account.`);
      await refresh(true);
    } catch (error) {
      state.claimForm = { ...model, busy: false, problem: error?.message || 'The board could not be claimed.' };
    }
    draw();
  },
};

const preferenceActions = {
  async toggle(kind, on) {
    if (state.preferencesSave.busy) return;
    state.preferencesSave = { busy: true, problem: null, done: false };
    draw();
    try {
      state.preferences.value = await api.setPreferences({ [kind]: on === true });
      state.preferences.error = null;
      state.preferencesSave = { busy: false, problem: null, done: true };
    } catch (error) {
      state.preferencesSave = {
        busy: false,
        problem: error?.message || 'Your choice could not be saved.',
        done: false,
      };
    }
    draw();
  },
};

const mixActions = {
  setRange(range) {
    if (!RANGES.some(([value]) => value === range)) return;
    mixes.range = range;
    keepPrefs();
    draw();
  },
  setQuery(query) {
    mixes.query = String(query).slice(0, LIMITS.text);
    draw();
  },
  setLibraryQuery(query) {
    mixes.libraryQuery = String(query).slice(0, LIMITS.text);
    draw();
  },
  open({ kind, id = null }) {
    const saved = id ? mixes.journal.moments.find((moment) => moment.id === id) : null;
    mixes.dialog = { kind, id, busy: false, problem: null, done: null, note: saved?.note ?? '' };
    draw();
  },
  close() {
    if (mixes.dialog === null) return;
    if (mixes.dialog.kind === 'connect') pairingActions.close();
    mixes.dialog = null;
    draw();
  },
  setNote(note) {
    if (mixes.dialog?.kind !== 'moment') return;
    mixes.dialog = { ...mixes.dialog, note: String(note).slice(0, LIMITS.note) };
    draw();
  },
  saveMoment() {
    const model = mixes.dialog;
    if (model?.kind !== 'moment') return;
    const pair = mixesContext().pairs.get(model.id);
    const saved = mixes.journal.moments.find((moment) => moment.id === model.id);
    const moment = pair ? momentOf(pair, model.note, Date.now()) : saved ? { ...saved, note: model.note } : null;
    if (!moment) return;
    mixes.journal = withMoment(mixes.journal, moment);
    keepJournal();
    mixes.dialog = null;
    toast(`Kept: ${moment.from.title} to ${moment.to.title}.`);
    draw();
  },
  forgetMoment(id) {
    const moment = mixes.journal.moments.find((item) => item.id === id);
    if (!moment) return;
    mixes.journal = withoutMoment(mixes.journal, id);
    keepJournal();
    if (mixes.dialog?.id === id) mixes.dialog = null;
    toast(`Forgot ${moment.from.title} to ${moment.to.title}.`);
    draw();
  },
  forgetSession(id) {
    const session = mixes.journal.sessions.find((item) => item.id === id);
    if (!session) return;
    mixes.journal = withoutSession(mixes.journal, id);
    keepJournal();
    mixes.dialog = null;
    toast(`Removed “${session.title}” from your journal.`);
    go({ view: 'mixes', tab: 'sessions' });
    draw();
  },
  async importFile(file) {
    const model = mixes.dialog;
    if (model?.kind !== 'import' || !file) return;
    if (file.size > LIMITS.bytes) {
      mixes.dialog = {
        ...model,
        problem: 'The file is larger than 1 MB. Import fewer sessions at a time.',
        done: null,
      };
      draw();
      return;
    }
    mixes.dialog = { ...model, busy: true, problem: null, done: null };
    draw();
    let outcome;
    try {
      const imported = readImport(await file.text(), file.name);
      mixes.journal = mergeJournal(mixes.journal, imported);
      keepJournal();
      const sessions = imported.sessions.length === 1 ? '1 session' : `${imported.sessions.length} sessions`;
      const moments = imported.moments.length
        ? ` and ${imported.moments.length === 1 ? '1 saved moment' : `${imported.moments.length} saved moments`}`
        : '';
      const skipped = imported.skipped
        ? ` ${imported.skipped === 1 ? 'One session' : `${imported.skipped} sessions`} had no start time or no named track, and stayed out.`
        : '';
      outcome = { done: `Imported ${sessions}${moments} into your journal.${skipped}`, problem: null };
    } catch (error) {
      outcome = { done: null, problem: error instanceof ImportProblem ? error.message : 'The file could not be read.' };
    }
    if (mixes.dialog?.kind === 'import') mixes.dialog = { ...mixes.dialog, busy: false, ...outcome };
    draw();
  },
  exportJournal(kind) {
    const now = Date.now();
    if (kind === 'csv') giveFile(fileName('sessions', now, 'csv'), 'text/csv', sessionsCsv(mixes.journal.sessions));
    else giveFile(fileName('journal', now, 'json'), 'application/json', journalFile(mixes.journal, now));
  },
  exportSession(id) {
    const session = mixesContext().find(id);
    if (session) giveFile(fileName(session.title, Date.now(), 'csv'), 'text/csv', sessionsCsv([session]));
  },
};

function pairingStatus(payload) {
  if (typeof payload !== 'string' || payload.length > 64) return null;
  try {
    const raw = atob(payload);
    if (raw.length < 20 || raw.charCodeAt(0) !== 1) return null;
    const byte = (at) => raw.charCodeAt(at);
    const u16 = (at) => byte(at) | (byte(at + 1) << 8);
    const u32 = (at) => (u16(at) + u16(at + 2) * 65536) >>> 0;
    return {
      wifi: ['No Wi-Fi', 'Wi-Fi disconnected', 'Wi-Fi connected'][byte(1)] ?? 'Wi-Fi status unknown',
      cloud: ['No cloud connection', 'Cloud disconnected', 'Cloud connected'][byte(2)] ?? 'Cloud status unknown',
      running: `${byte(6)}.${byte(7)}.${u16(8)}+${u32(10)}`,
    };
  } catch {
    return null;
  }
}

const pairingActions = {
  async scan() {
    if (!appBridge?.has('bleOffline') || !appBridge.has('camera')) {
      state.mixes.dialog = { kind: 'connect' };
      draw();
      return;
    }
    const previousStep = state.pairing.step;
    if (['scanning', 'connecting', 'connected'].includes(previousStep)) {
      await appBridge.call('ble.scan', { on: false }).catch(() => {});
      if (['connecting', 'connected'].includes(previousStep)) {
        await appBridge.call('ble.offline.disconnect').catch(() => {});
      }
    }
    state.pairing = { step: 'reading-label', boards: [], board: null, target: null, status: null, problem: null };
    draw();
    try {
      const { thing } = await appBridge.call('camera.scan');
      const match = /^cranium-([0-9a-f]{16})$/.exec(thing ?? '');
      if (!match) throw new Error('This QR code is not a Cranium board label.');
      const target = { ...(await pairingTargetForSignedIn(match[1])), socId: match[1] };
      if (!target.bluetoothName) {
        throw new Error(
          'Board selected. Hold Button 1 for 5 seconds to open Bluetooth, keep the board online, then scan its label again.'
        );
      }
      state.pairing = { ...state.pairing, step: 'scanning', target, boards: [] };
      draw();
      await appBridge.call('ble.scan', { on: true });
    } catch (error) {
      state.pairing = { ...state.pairing, step: 'failed', problem: error?.message || 'Bluetooth could not scan.' };
      draw();
    }
  },
  async connect(board) {
    if (!appBridge?.has('bleOffline') || typeof board?.id !== 'string' || !state.pairing.target) return;
    await appBridge.call('ble.scan', { on: false }).catch(() => {});
    state.pairing = { ...state.pairing, step: 'connecting', board, problem: null };
    draw();
    try {
      const result = await appBridge.call('ble.offline.connect', { id: board.id });
      const status = pairingStatus(result?.payload);
      if (!status) throw new Error('The board sent a status this app cannot read.');
      if (!/^[0-9a-f]{16}$/.test(result?.boardId ?? '')) {
        throw new Error('This board needs firmware 1.20.1 or later before it can be linked to your account.');
      }
      if (result.boardId !== state.pairing.target.socId) {
        throw new Error('The board answering over Bluetooth does not match the QR label.');
      }
      const accountBoard = await api.verifyPairing(result.boardId);
      state.pairing = {
        ...state.pairing,
        step: 'connected',
        board: { ...board, name: result.name || board.name },
        accountBoard,
        status,
      };
    } catch (error) {
      await appBridge.call('ble.offline.disconnect').catch(() => {});
      state.pairing = {
        ...state.pairing,
        step: 'failed',
        problem: error?.message || 'The board could not be connected.',
      };
    }
    draw();
  },
  async close() {
    const wasConnected = ['connecting', 'connected'].includes(state.pairing.step);
    state.pairing = {
      step: 'start',
      boards: [],
      board: null,
      target: null,
      accountBoard: null,
      status: null,
      problem: null,
    };
    if (appBridge?.has('bleOffline')) {
      await appBridge.call('ble.scan', { on: false }).catch(() => {});
      if (wasConnected) await appBridge.call('ble.offline.disconnect').catch(() => {});
    }
  },
  async disconnect() {
    await appBridge?.call('ble.offline.disconnect').catch(() => {});
    state.pairing = {
      step: 'start',
      boards: [],
      board: null,
      target: null,
      accountBoard: null,
      status: null,
      problem: null,
    };
    draw();
  },
};

// The phone app's own controls on the Account page: the biometric of this sign-in, and the app's settings.
const appActions = {
  appSettings: () => appBridge?.call('app.settings').catch(() => toast('The app could not show its settings.')),
  async setBiometric(enabled) {
    if (!appBridge?.has('biometric')) return;
    try {
      const answer = await appBridge.call('biometric.set', { pool: 'customer', enabled });
      state.app = { ...state.app, biometric: { ...state.app.biometric, enabled: answer.enabled === true } };
    } catch (error) {
      if (error?.code !== 'cancelled') toast(error?.message ?? 'The app could not change that.');
    }
    draw();
  },
};

/** The biometric of the customer's sign-in on this phone, for the Account page. */
async function readBiometric() {
  if (!appBridge?.has('biometric') || !state.customer) return;
  try {
    const answer = await appBridge.call('biometric.status', { pool: 'customer' });
    const kinds = { faceID: 'Face ID', touchID: 'Touch ID', fingerprint: 'fingerprint' };
    state.app = {
      ...state.app,
      biometric: {
        available: answer.available === true,
        enabled: answer.enabled === true,
        name: kinds[answer.kind] ?? null,
      },
    };
    draw();
  } catch {
    // The page goes without the switch.
  }
}

// Newer pages. On the website the page asks for the page now deployed (core.js createVersionWatch) and reloads
// itself when that names a newer build; in the app, the app says when it has newer pages (app.bundleReady) and
// shows them at the page it is on. Either way, never while that would lose something.

const typed = (field) => Boolean(field?.isConnected && field.value);

/**
 * Whether newer pages now would lose something: while the page is out of sight or a session is being renewed,
 * a dialog or the camera is open, a board is being paired, a form has something typed or under way, or the
 * journal holds what only this page has. A failed pairing holds them only while its words are on the page.
 */
function reloadWouldLose() {
  const { view } = state.route;
  const { signIn, forgot, claimForm, pairing, account: mine } = state;
  const { journal } = mixes;
  return (
    document.visibilityState === 'hidden' ||
    toastShown ||
    renewing ||
    state.boardDialog !== null ||
    mixes.dialog !== null ||
    state.webScan !== null ||
    (pairing.step !== 'start' && (pairing.step !== 'failed' || view === 'devices')) ||
    claimForm.busy ||
    claimForm.code !== '' ||
    (signIn !== null &&
      (signIn.step !== 'password' ||
        signIn.busy ||
        signIn.lead !== null ||
        state.after !== null ||
        signIn.email !== '' ||
        typed(passwordField))) ||
    (view === 'forgot' && (forgot.step !== 'email' || forgot.busy || forgot.email !== '')) ||
    (view === 'account' && [currentField, newField, againField].some(typed)) ||
    mine.password.busy ||
    mine.authenticator.step !== 'idle' ||
    mine.authenticator.busy ||
    state.preferencesSave.busy ||
    (['mixes', 'session'].includes(view) && (mixes.query !== '' || mixes.libraryQuery !== '')) ||
    (!mixes.storage && journal.sessions.length + journal.moments.length > 0)
  );
}

// Starting.

/** In the app: the settings and the sessions from the app. False when the app has no customer side to show. */
async function fromApp() {
  try {
    const inApp = Boolean(window.webkit?.messageHandlers?.cranium || window.craniumNative);
    bridgeScript = inApp ? await import('./bridge.js') : null;
    appBridge = bridgeScript ? await bridgeScript.connectBridge(window) : null;
  } catch (error) {
    console.error(error);
    site = null;
    return true;
  }
  versionWatch = createVersionWatch({
    // The app runs its own copy of the pages: it says when it has newer ones, so it is never asked.
    own: appBridge ? null : scriptBuild(import.meta.url),
    page: window.location.pathname,
    fetch: common.fetch,
    now: () => Date.now(),
    wouldLose: reloadWouldLose,
    reload: appBridge
      ? () => {
          // The Mac app cannot show them without a reload by hand.
          if (appBridge.platform === 'macos') {
            toast('The app has new pages from Cranium. Reload (Command-R) or its next start shows them.');
            return;
          }
          appBridge
            .call('app.reload')
            .catch(() => toast('The app has new pages from Cranium. They show the next time it opens.'));
        }
      : () => window.location.reload(),
  });
  appBridge?.on('app.bundleReady', () => versionWatch.ready());
  if (!appBridge) return true;
  const config = bridgeScript.readAppConfig(await appBridge.call('app.config').catch(() => null));
  site = config ? bridgeScript.appSiteConfig(config, window.location.origin) : null;
  // A build of the app without the customer pool: admin mode is all there is.
  if (config && !site) {
    window.location.replace('/admin');
    return false;
  }
  state.app = {
    words: bridgeScript.appWords(appBridge.hello),
    biometric: null,
    // Offline mode: the console's Offline page, a board over Bluetooth with no network (bridge.json bleOffline).
    offline: appBridge.has('bleOffline'),
  };
  appBridge.on('auth.locked', () => window.location.reload());
  if (appBridge.has('bleOffline')) {
    appBridge.on('ble.boards', ({ boards }) => {
      if (state.pairing.step !== 'scanning') return;
      const wanted = state.pairing.target?.bluetoothName;
      const candidates = (Array.isArray(boards) ? boards : []).filter(
        (board) => typeof board?.id === 'string' && board?.name === wanted
      );
      if (candidates.length > 0) {
        state.pairing = { ...state.pairing, boards: candidates };
        draw();
        pairingActions.connect(candidates[0]);
        return;
      }
      state.pairing = {
        ...state.pairing,
        boards: [],
      };
      draw();
    });
    appBridge.on('ble.offline.status', ({ payload }) => {
      if (state.pairing.step !== 'connected') return;
      const status = pairingStatus(payload);
      if (!status) return;
      state.pairing = { ...state.pairing, status };
      draw();
    });
    appBridge.on('ble.offline.link', ({ error }) => {
      if (!['connecting', 'connected'].includes(state.pairing.step)) return;
      state.pairing = {
        ...state.pairing,
        step: 'failed',
        problem: error || 'The board closed its Bluetooth window. Hold Button 1 for 5 seconds to reopen it.',
      };
      draw();
    });
  }
  return true;
}

async function start() {
  if (!(await fromApp())) return;
  if (!site) return;
  // In the browser, the web host serves both APIs. The app bridge supplies the console API's
  // absolute origin because its customer API can be hosted separately.
  consoleApi = site.consoleApi ?? '';
  if (appBridge) {
    const vault = appBridge.has('auth');
    setUp({
      storage: () => bridgeScript.memoryStorage(),
      vaults: vault
        ? {
            customer: bridgeScript.createVault(appBridge, 'customer'),
            admin: bridgeScript.createVault(appBridge, 'admin'),
          }
        : null,
      customerBase: site.customerApi,
    });
  } else {
    setUp({ storage: (prefix) => namespaced(window.sessionStorage, prefix) });
  }
  const [mine, theirs] = await Promise.all([customerAuth.resume(), adminAuth.resume()]);
  state.admin = theirs.status === 'signed-in';
  state.staffCustomer = mine.status !== 'signed-in' && state.admin;
  state.customer = mine.status === 'signed-in' || state.staffCustomer;
  if (state.customer) state.sessionLeft = state.staffCustomer ? adminAuth.secondsLeft() : customerAuth.secondsLeft();
  customerChannel?.addEventListener('message', (event) => {
    if (event.data !== SIGNED_OUT_SIGNAL || !state.customer || state.staffCustomer) return;
    customerAuth.signedOutElsewhere();
    customerEnded('You signed out in another tab.');
  });
  consoleChannel?.addEventListener('message', (event) => {
    if (event.data !== SIGNED_OUT_SIGNAL || !state.admin) return;
    adminAuth.signedOutElsewhere();
    adminEnded();
  });
  window.addEventListener('hashchange', follow);
  document.addEventListener('visibilitychange', () => {
    live?.sync();
    if (document.visibilityState !== 'visible') return;
    // Newer pages known while the page was out of sight are taken now, and whether there are any is asked again.
    versionWatch.settle();
    versionWatch.check();
    refresh(false);
  });
  setInterval(checkSessions, SESSION_CHECK_MS);
  startLive();
  document.getElementById('skip')?.addEventListener('click', () => {
    (
      document.getElementById('content') ??
      document.getElementById('page-title') ??
      document.getElementById('landing-main')
    )?.focus();
  });
  follow();
  // The pages have started: the app keeps this bundle as a good one.
  appBridge?.call('app.ready').catch(() => {});
}

start();
