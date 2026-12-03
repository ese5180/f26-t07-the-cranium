/**
 * Tests for the engineering report, the second half of the public project page (src/site/home.html, between its
 * report markers): every number and claim it gives is found in the project document it comes from, every part is
 * there with its heading, the requirements carry the result the evidence gives them, and nothing on it is secret or
 * leads anywhere but the page itself and the public repository.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

const PAGE = read('cloud/web/src/site/home.html');
const START = '<!-- report:start -->';
const END = '<!-- report:end -->';
const REPORT = PAGE.slice(PAGE.indexOf(START) + START.length, PAGE.indexOf(END));

const PARTS = ['engineering', 'firmware', 'cloud', 'apps', 'pi', 'security', 'requirements', 'testing'];
const REPOSITORY = 'https://github.com/ese5180/f26-t07-the-cranium';

// The sources the report may draw on, by a short name.
const README = 'README.md';
const DEMO = 'docs/final-demo.md';
const EVIDENCE = 'docs/requirements-evidence.md';
const NRF = 'docs/evidence/nrf-cloud.md';
const CATALOG = 'docs/feature-catalog.md';
const TESTS = 'docs/test-results.md';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", times: '×' };

/** The words a reader sees in some HTML, in lower case, with one space between them. */
function pageWords(html) {
  return html
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
      return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    })
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The words of a Markdown document, without its emphasis, code marks, quote marks and link targets. */
function sourceWords(markdown) {
  return markdown
    .replace(/^>\s?/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const said = pageWords(REPORT);
const sources = new Map();
const source = (path) => {
  if (!sources.has(path)) sources.set(path, sourceWords(read(path)));
  return sources.get(path);
};

/**
 * Every number and claim the report gives: [the words on the page, the source, the words there]. When the words are
 * the same in both, the third is left out.
 */
const CLAIMS = [
  // The opening.
  ['apps for iPhone, Android, desktop and Mac', DEMO, 'iPhone, Android, desktop and Mac apps'],

  // Firmware and updates.
  ['an nRF5340 with the nRF7002 Wi-Fi 6 chip', README, 'an nRF5340 plus the nRF7002 Wi-Fi 6 chip'],
  ['nRF Connect SDK v3.4.0', README, 'nRF Connect SDK v3.4.0 (Zephyr RTOS, MCUboot)'],
  [
    "runs on the nRF5340's application core, non-secure beside TF-M, started by MCUboot",
    EVIDENCE,
    "the nRF5340's application core, non-secure beside TF-M, started by MCUboot",
  ],
  ['a board updates itself in about three minutes', EVIDENCE, 'update over Wi-Fi in about three minutes'],
  ['the nRF7002 Wi-Fi chip on QSPI', EVIDENCE],
  [
    'Bluetooth LE with its controller on the network core',
    EVIDENCE,
    'Bluetooth LE, with its controller on the network core',
  ],
  [
    "the update slot in the DK's 8 MB external flash, and two buttons",
    README,
    'an 8 MB external flash for the update slot and two buttons',
  ],
  ['One sealed image in external flash that only the bootloader restores, from a button held at boot', CATALOG],
  ['the last way back with no laptop, Wi-Fi or cloud', CATALOG],
  ['Of 22 tests, 21 passed and 1 is partial because a part needs a person', TESTS],
  ['a restore took 61 to 64 s', TESTS, 'restored 1.5.0 in 61 s'],
  ['61 to 64 s', TESTS, 'restored 1.5.0 in 64 s'],
  ['restarts itself and reports why', CATALOG, 'Restarts a board whose Wi-Fi chip or update hangs, and reports why'],
  ['its boot diary keeps the last eight boots', CATALOG, 'Last eight boots (version, cause, stage)'],
  [
    'after 15 minutes with no cloud a board restarted itself',
    TESTS,
    'after 15 minutes with no cloud it restarted itself',
  ],
  ['Passkey pairing with LE Secure Connections', EVIDENCE, 'paired with LE Secure Connections'],
  ['844,762 bytes, took 57 s', EVIDENCE, '844,762 bytes in 57 s'],
  ['about 14.8 KB/s', TESTS, '57 s for the whole image, about 14.8 KB/s'],
  ['In the Pi build, Bluetooth is for pairing only', EVIDENCE, 'In the 1.22.7 Pi build Bluetooth is for pairing only'],
  ['Internal flash nRF5340, 1 MB', DEMO, 'INTERNAL FLASH (nRF5340, 1 MB)'],
  ['MCUboot 64 KiB', DEMO, '| 64 KiB |'],
  ['Primary slot, 912 KiB', DEMO, 'primary slot, 912 KiB: TF-M + application'],
  ['TF-M + application: the image that runs', DEMO, 'the image that runs'],
  ['TF-M storage', DEMO, '| storage |'],
  ['External flash 8 MB', DEMO, 'EXTERNAL FLASH (8 MB)'],
  ['Secondary slot, 912 KiB', DEMO],
  ['the downloaded image, then the old one', DEMO],
  ['Golden image for recovery', DEMO, '| for recovery |'],
  ['MCUboot checks the signature, then swaps the slots', DEMO],
  ['A release manager uploads a signed image', DEMO],
  ['The console checks its signature against our public key', DEMO],
  ['a version can be uploaded only once, and only above every earlier one', DEMO],
  ['That makes an AWS IoT job for the chosen boards', DEMO],
  ['The board hears about it over MQTT and checks that the version is newer than its own and that it fits', DEMO],
  ['from an S3 link signed for 10 minutes', DEMO, 'an S3 link signed for 10 minutes'],
  ['into the secondary slot', DEMO, 'Over HTTPS, from a signed S3 link, into the secondary slot'],
  ["The board compares the image's SHA-256 with the job's and checks the version in its header", DEMO],
  ['It asks MCUboot for a test swap and restarts', DEMO],
  [
    'The new image has 5 minutes to reach AWS IoT',
    DEMO,
    'the new image has 5 minutes to reach AWS IoT and confirm itself',
  ],
  ['it confirms itself and reports success to the job', DEMO],
  ['If it never confirms, the next restart swaps the old image back, and the job reports the failure', DEMO],
  [
    'Five updates over Wi-Fi on 2026-12-01, start to end, each kept 177.5 to 178.9 s',
    EVIDENCE,
    '5 on 2026-12-01, on three boards, each succeeded and kept, 177.5 to 178.9 s from start to end',
  ],
  [
    'Firmware deployments that succeeded and were kept, on all four boards 12 of 13',
    NRF,
    'Of 13 firmware deployments, 12 succeeded and were kept, on all four boards',
  ],
  [
    'The signed image, about 883 KB, in a 912 KiB update slot 95 %',
    DEMO,
    'about 883 KB, in a 912 KiB update slot (95 % of it)',
  ],
  [
    "From a board's first log line to AWS IoT, five power-on boots 11.099 to 11.109 s",
    EVIDENCE,
    '11.099 to 11.109 s from its first log line to AWS IoT',
  ],
  ['Application, flash 752,120 of 794,474 bytes', DEMO, '752,120 of 794,474 bytes of flash'],
  ['Application, RAM 403,056 of 405,504 bytes', DEMO, '403,056 of 405,504 bytes of RAM'],
  ['TF-M, flash 130,008 of 130,560 bytes', DEMO, '130,008 of 130,560 bytes of flash'],
  ['MCUboot, flash 53,052 of 65,536 bytes', DEMO, '53,052 of 65,536 bytes of flash'],
  ['a build below its floor fails', CATALOG],
  ['The Pi build of 1.22.7', EVIDENCE, 'the Pi build of firmware 1.22.7'],
  ['keeps every memory floor', EVIDENCE, 'the 1.22.7 build keeps every memory floor'],
  ['42,354 B of flash free, floor 41,984', EVIDENCE, '42,354 B of flash free (floor 41,984)'],
  ['2,448 B of RAM, floor 2,048', EVIDENCE, '2,448 B of RAM (floor 2,048)'],
  ['that build has not run on a board', EVIDENCE, 'It has not run on a board'],
  ['The update times come from the live console', EVIDENCE, "read-only requests to the live console's API"],

  // Cloud and console.
  [
    'Each board talks to AWS IoT Core over MQTT with mutual TLS',
    DEMO,
    'It talks to AWS IoT Core over MQTT with mutual TLS',
  ],
  [
    'The console is a web app on AWS: API Gateway and Lambda in front of DynamoDB, S3 for the firmware images, Cognito for sign-in',
    DEMO,
    'web app on AWS: API Gateway and Lambda in front of DynamoDB, S3 for the firmware images, Cognito for sign-in',
  ],
  ['the fleet health score (online, crash-free, update success, Wi-Fi signal)', DEMO],
  ["Its firmware and the bootloader's two slots, signal, uptime", DEMO, "its firmware and the bootloader's two slots"],
  ['its location from the Wi-Fi access points it hears', DEMO],
  ['no GPS needed', CATALOG, 'Needs no GPS on the board'],
  ['Send a release to one board, a group or the fleet, in waves, with rollback to the last good', CATALOG],
  [
    'A canary that has not confirmed within 6 minutes halts the rest',
    CATALOG,
    'A canary that has not confirmed within 6 minutes (3 to 30 per rollout) halts the rest',
  ],
  [
    'A board sends its uptime every 5 s and a full report every 30 s',
    DEMO,
    'The board sends its uptime every 5 s and a full report every 30 s',
  ],
  ['offline after about 13 s of silence (2 × 5 s + 3 s)', DEMO, 'about 13 s of silence (2 × 5 s + 3 s)'],
  ['longer while it updates or restarts', DEMO],
  ['Every action and every board event, with what changed field by field', CATALOG],
  ['An open page hears of a board connecting, updating or failing as it happens', CATALOG],
  ["reboot reasons, coredumps, hourly metrics and update events over the board's own AWS link", CATALOG],
  [
    'our own Issues and Vitals pages read the events boards already send',
    CATALOG,
    'from the events boards already send',
  ],
  ["Between heartbeats: the board's uptime alone 5 s", CATALOG, 'sends its uptime alone every 5 s'],
  [
    'unplugged by hand showed offline after it lost power 8 to 14 s',
    EVIDENCE,
    'unplugged by hand: shown offline 8 to 14 s after it lost power',
  ],
  ['Kinds of action in the activity log, in readable words 62', CATALOG, '62 action types, readable words'],
  [
    "DynamoDB tables: state, audit, events, and the live updates' connections 4",
    CATALOG,
    "four DynamoDB tables (state, audit, events, and the live updates' connections)",
  ],
  [
    "The Raspberry Pi's OS releases live on the same Firmware page",
    CATALOG,
    "On the Firmware page they have a part of their own beside the board's firmware",
  ],
  ['an on-demand Fargate task verifies their hashes, signs a full package and deltas', CATALOG],
  [
    'the delta for the version it reports',
    CATALOG,
    'Deployment groups boards by their reported Pi OS version and selects the matching delta',
  ],
  ['Releases go live only from the prod branch, after review', DEMO],

  // Customer site and apps.
  ['Owners see their own boards and nothing else', CATALOG, 'see their own boards and nothing else'],
  ['The customer site is where device owners sign in', CATALOG, 'where device owners sign in'],
  ['Every app is a thin native shell around the same web', CATALOG],
  ['so a console change reaches all of them at once and they look exactly like the website', CATALOG],
  ['E-mail and password, then an authenticator code; a team account always needs one', CATALOG],
  ['Each board with a health dot, its week in a sentence, restarts by day, firmware and last report', CATALOG],
  ['the Mixes with title, artist, BPM and key', CATALOG, 'title, artist, BPM, key'],
  ['Nothing is made up', CATALOG],
  ['Hold Button 1 on the board for 5 s to open Bluetooth', DEMO],
  [
    "scan its printed label with the iPhone app or the laptop's camera",
    DEMO,
    "printed label with the iPhone app (or the laptop's camera",
  ],
  ['checks that the board answering is the one on the label, and links it to the account', DEMO],
  ['Android pairing is deferred', CATALOG],
  ['Swift and WKWebView', CATALOG, 'iOS, Swift, WKWebView'],
  ['Bluetooth update and offline mode, Face ID sign-in', CATALOG],
  ['the camera for QR labels', CATALOG, 'camera for QR'],
  ['Kotlin and WebView', CATALOG, 'Kotlin, WebView'],
  ['USB serial to the board', CATALOG],
  ['app updates from what is published on the console', CATALOG],
  ['Electron for Windows and Linux', CATALOG, 'Electron, Windows and Linux'],
  ['USB serial (Web Serial)', CATALOG],
  ['keep-awake during long jobs', CATALOG],
  ['macOS 13+ and WKWebView', CATALOG, 'macOS 13+, WKWebView'],
  ['native serial, menus and a file picker', CATALOG, 'Native serial (IOKit, J-Link only), menus, file picker'],
  ['Each app ships a copy of the web pages and also downloads the live ones', CATALOG],
  ['The built-in copy wins when it is newer, and an app falls back after two failed starts', CATALOG],
  [
    'the iPhone app has paired with a board and read its Offline status card',
    TESTS,
    'the iPhone app paired with it and read the Offline status card',
  ],
  [
    'accepting an update that way has not been tried',
    TESTS,
    'Accepting an update from the Offline page has not been tried',
  ],

  // Raspberry Pi and CRANIUM Mix.
  ["CRANIUM Mix, the team's DJ application", EVIDENCE, "CRANIUM Mix is the team's DJ application"],
  ['built from Mixxx', EVIDENCE],
  ['The Pi has no network of its own', DEMO, 'it has no network of its own'],
  ['everything it sends or receives goes through the board over SPI', DEMO],
  ['the board is its only link to the cloud', CATALOG, "The board is the Pi's only link to the cloud"],
  ['SOURCE, BROWSE, TAG LIST, PLAYLIST, SEARCH, MENU and INFO along the top', EVIDENCE],
  ['LOAD1/LOAD2 load the selected track into each deck', EVIDENCE],
  ['The master goes to FLX4 channels 1-2, the headphones to 3-4', EVIDENCE],
  ['Music drives are mounted read-only', EVIDENCE, 'mounted read-only'],
  ['the two-tap SHUT DOWN unmounts and checks each drive first', EVIDENCE, 'unmounts and checks each drive first'],
  ['two-tap SHUT DOWN', CATALOG],
  ['the FLX4 is found even with music drives plugged in', CATALOG, 'it is found even with music drives plugged in'],
  ['the Pi is the controller and the board the target', EVIDENCE],
  ['512 bytes each way per transfer', EVIDENCE],
  [
    "The board's STATUS frame names the last DATA frame it accepted, and the Pi sends again, up to 5 times, until it does",
    EVIDENCE,
  ],
  [
    'goes to the board over SPI, then to AWS IoT',
    DEMO,
    'The Pi tells the board over SPI, the board sends it to AWS IoT',
  ],
  ["shows under Plays on the console and in the customer's Mixes", DEMO],
  ['A signed delta of about 10 KB', DEMO],
  ["from the console's Firmware page", DEMO, "From the Firmware page's Raspberry Pi OS part"],
  ['The board fetches it in 1 KiB pieces and hands it to the Pi over SPI', DEMO],
  ['If music is playing, the Pi waits', DEMO],
  ['takes it when the music stops', DEMO],
  ['The Pi checks the signature before it writes anything', DEMO],
  ['writes it to its other A/B partition', DEMO],
  ['boots it on trial (tryboot), keeping the old one until the new one comes up', DEMO],
  [
    "Plays from the Pi's Mixxx that reached the console through the board 7",
    EVIDENCE,
    "7 plays from the Pi's Mixxx reached the console through the board",
  ],
  [
    'Pi OS updates through the board, each succeeded and kept 9',
    EVIDENCE,
    '9 Pi OS updates went through the board to the Pi, each succeeded and kept',
  ],
  ['messages over the link, nothing resent 100 in 5.5 s', EVIDENCE, '100 messages in 5.5 s, nothing resent'],
  [
    'Hot Cues and Hot Loops kept across 71 tracks of a real export 180 of 180',
    EVIDENCE,
    '180 of 180 Hot Cues and Hot Loops kept across 71 tracks',
  ],
  [
    'a Raspberry Pi 4 (2 GB) with a 7-inch 800 x 480 touchscreen',
    EVIDENCE,
    'the Raspberry Pi 4 with the 7-inch 800 x 480 DSI touchscreen',
  ],
  ['Raspberry Pi 4 (2 GB)', README],
  [
    "the Pi on the board's link and in the final demo is a Pi 5",
    EVIDENCE,
    'the Pi recorded there, and in the final demo, is a Pi 5',
  ],
  ['The stream through the board runs at about 1 KB/s', EVIDENCE],
  ['98 MB update was canceled', EVIDENCE, '1.9.0 (98 MB) was canceled'],
  ['Pi OS 1.11.0 went to the Pi over Wi-Fi', EVIDENCE, '1.11.0 went to the Pi over Wi-Fi'],
  ['the SD card path of delta updates', CATALOG, 'the SD card path never did'],
  ['was never run on hardware', CATALOG, 'never run on hardware'],
  ['on the build machine, not yet on the Pi', EVIDENCE, 'but on the build machine'],

  // Security.
  [
    'The console checks an image when it is uploaded',
    DEMO,
    "The console checked the image's ECDSA P-256 signature when it was uploaded",
  ],
  ['the board checks it before it installs', DEMO, 'It checks the SHA-256 and restarts'],
  ['MCUboot checks it at every boot', DEMO, 'MCUboot checks the ECDSA P-256 signature at every boot'],
  ['AWS IoT checks the board on every connection', DEMO, 'it connects to AWS IoT Core with mutual TLS'],
  ['MCUboot checks the ECDSA P-256 signature at every boot and refuses anything else', DEMO],
  [
    'on the bench it refused an image signed with another key',
    TESTS,
    'an image signed with another key, and the golden image with a flipped byte. Each was refused at two boots',
  ],
  ['only a release manager can deploy it', DEMO, 'Release managers may upload and deploy'],
  [
    'The private key is never on the board or in the cloud; the console holds only the public key, and checks uploads with it too',
    DEMO,
  ],
  [
    "Each upload must be newer than every earlier one, and the board refuses a job for a version that isn't newer than its own",
    DEMO,
  ],
  ['Each image says which board and flash layout it is for; the board refuses others', CATALOG],
  ['The download goes to the secondary slot, so the running image is untouched', DEMO],
  ['the swap is resumable', DEMO],
  ['A new image runs on trial', DEMO, 'It runs on trial'],
  ['On 2026-11-01', TESTS, 'All on 2026-11-01'],
  ['two updates failed', TESTS, 'The two failures are not explained'],
  ['the board recovered by itself each time', TESTS],
  ['Each board has its own X.509 certificate and key', DEMO],
  ['connects to AWS IoT Core with mutual TLS', DEMO],
  ['its IoT policy lets it use only its own topics, shadow and jobs', DEMO],
  [
    "the secure side of the nRF5340 (Arm TrustZone): it holds the keys and the crypto, and the application, on the non-secure side, can't read them",
    DEMO,
  ],
  ['e-mail, password and an authenticator code', DEMO],
  ['Release managers may upload and deploy; viewers may only look. Every action goes to the activity log', DEMO],
  ['Passkey pairing, no bonds kept', CATALOG],
  ['three failed pairings close the window', CATALOG],
  ["The board's own 6-digit passkey", CATALOG, 'own 6-digit passkey'],
  ['locks after 3 wrong tries', CATALOG],
  ['A customer sees only their boards', CATALOG],
  ["a board already in another account can't be claimed", DEMO],
  ['one-time handoff code', CATALOG],
  ['256-bit, with a 24-hour expiry, hashed at rest', CATALOG, '256-bit code, 24-hour expiry, hashed at rest'],
  [
    'Pi OS updates are signed, and the Pi checks the signature before it writes anything',
    DEMO,
    'Updates are signed, and the Pi checks the signature before it writes anything',
  ],
  ["doesn't come up, the Pi boots the old one again", DEMO],
  ['the failure scenarios', TESTS, 'ten updates in a row, the failure scenarios'],
  ['a corrupted download', TESTS],
  ['a bad signature', TESTS],
  ['an older version', TESTS],
  ['ten updates in a row', TESTS],
  ['the golden image promotion over the air', TESTS],
  ['signed by a second, offline key', CATALOG, 'A second key for the way back'],
  ['offline key', CATALOG, 'signed by an offline golden key'],

  // Requirements and evidence.
  ['None of the eight is met in full by recorded data', EVIDENCE],
  ['HW 01 Processors', EVIDENCE, '| HW 01 | Processors |'],
  ['HW 02 Operable without laptop', EVIDENCE, '| HW 02 | Operable without laptop |'],
  ['HW 03 Deck Interface', EVIDENCE, '| HW 03 | Deck Interface |'],
  ['HW 04 Wired Audio Outputs', EVIDENCE, '| HW 04 | Wired Audio Outputs |'],
  ['SRS 01 Boot and Device Detection', EVIDENCE, '| SRS 01 | Boot and Device Detection |'],
  ['SRS 03 MCU/PI Handshake', EVIDENCE, '| SRS 03 | MCU/PI Handshake |'],
  ['SRS 04 Library Support', EVIDENCE, '| SRS 04 | Library Support |'],
  ['SRS 05 Data Integrity', EVIDENCE, '| SRS 05 | Data Integrity |'],
  ["The nRF5340 clause is met for the DK's I/O", EVIDENCE],
  ['5 firmware updates over Wi-Fi on 2026-12-01, 177.5 to 178.9 s each', EVIDENCE],
  ['the 1.22.7 build keeps every memory floor', EVIDENCE],
  ["a record of the Pi 4's model and RAM", EVIDENCE, "A record that reads out the Pi 4's model and RAM"],
  ["the Pi on the board's link is a Pi 5", EVIDENCE, 'is a Pi 5'],
  ['The demo Pi restarted straight into CRANIUM Mix', EVIDENCE],
  ['up 11 s after boot (one run)', EVIDENCE, 'up 11 s after boot" (one run)'],
  ['with only the touchscreen and the FLX4 attached', EVIDENCE],
  ["the board's Wi-Fi is still set from a keyboard", EVIDENCE],
  [
    'A 7-inch 800 x 480 capacitive display in the BOM; two-finger touch passed at 800×480 with injected touches',
    EVIDENCE,
  ],
  ["the unit's ports counted", EVIDENCE, "the unit's ports not counted"],
  ['touch on the physical screen', EVIDENCE],
  ['0 audio parts in the BOM; the master goes to FLX4 channels 1-2, the headphones to 3-4', EVIDENCE],
  ['FLX4 output recorded on hardware', EVIDENCE],
  [
    '5 power-on boots of a board: 11.099 to 11.109 s from its first log line to AWS IoT, against 30 s',
    EVIDENCE,
    '11.099 to 11.109 s from its first log line to AWS IoT, against 30 s',
  ],
  ['power-on to a usable DJ screen', EVIDENCE],
  ['the controller recognised within 5 s', EVIDENCE],
  ['Bench: 100 messages in 5.5 s, nothing resent; live: 7 plays and 9 Pi OS updates through the board', EVIDENCE],
  ['the link is SPI, not UART', EVIDENCE, 'SPI, not UART'],
  ['no power value', EVIDENCE],
  ['180 of 180 Hot Cues and Hot Loops kept across 71 tracks', EVIDENCE],
  ['a 47-track playlist opened with one tap', EVIDENCE],
  ['on a copy of a real export', EVIDENCE],
  ['a recorded run on the Pi with a physical drive', EVIDENCE],
  ['42 of 42 storage tests pass; FAT16, FAT32 and exFAT images refuse writes with their hashes unchanged', EVIDENCE],
  ['a shutdown triggered by the MCU (none is built)', EVIDENCE, 'A shutdown triggered by the MCU: none is built'],
  ['a recorded test of cutting the power while the unit runs', EVIDENCE],
  [
    'The evidence was gathered on 2026-12-01 without touching a board',
    EVIDENCE,
    'gathered on 2026-12-01 between 20:09 and 20:40 UTC, without touching a board',
  ],
  ['from records dated 2026-11-01 to 2026-12-01', EVIDENCE, 'dated 2026-11-01 to 2026-12-01'],
  ['Not assessed here: HW 05 (Mechanical) and SRS 02 (Audio Performance)', EVIDENCE],

  // Testing.
  ["Host tests of the firmware's logic", DEMO, "Host tests of the firmware's logic on the computer"],
  [
    "the console's and API's own tests, a local CI that runs the jobs a change calls for before anything merges, and every firmware build checked against flash and RAM floors",
    DEMO,
  ],
  [
    '12 of 13 firmware deployments succeeded and were kept, on all four boards',
    NRF,
    'Of 13 firmware deployments, 12 succeeded and were kept, on all four boards',
  ],
  ['in 173.1 to 179.2 s each', NRF, 'each taking 173.1 to 179.2 s'],
  ['canceled after 19 s, before it installed', EVIDENCE],
  ['The live console, 2026-11-30 to 2026-12-01', NRF, '2026-11-30 02:46 to 2026-12-01 18:52'],
  ['The first whole image, 844,762 bytes in 57 s', EVIDENCE, '844,762 bytes in 57 s'],
  [
    'from an iPhone on 2026-11-03',
    TESTS,
    'On 2026-11-03, on the real board, with nRF Connect Device Manager on an iPhone',
  ],
  ['then 1.13.0', TESTS, 'the owner sent 1.13.0 to the board from the iPhone app'],
  [
    "and 1.14.0 from the team's own iPhone app on 2026-11-05",
    TESTS,
    'On 2026-11-05 the owner sent 1.14.0 to the board over Bluetooth from the iPhone app',
  ],
  ['Of 22 tests on firmware 1.5.0', TESTS, 'The golden image, on firmware 1.5.0'],
  ['on firmware 1.5.0 on 2026-11-01', TESTS, 'at 08:34 to 08:41 on 2026-11-01'],
  [
    'A bench on an nRF7002 DK and a Pi 5 on 2026-11-09',
    EVIDENCE,
    'an nRF7002 DK on 1.15.0+1 wired to a Pi 5, 2026-11-09',
  ],
  ['all 9 steps passed', EVIDENCE],
  ['Live from 2026-11-30 to 2026-12-01', EVIDENCE, '2026-11-30 05:27 to 2026-12-01 06:38'],
  ['Unplugged by hand on 2026-11-30', EVIDENCE, '2026-11-30 19:05 US Eastern'],
  ['a board showed offline 8 to 14 s after it lost power', EVIDENCE, 'shown offline 8 to 14 s after it lost power'],
  ["One board over 24 hours, in the console's 144 s means", EVIDENCE, 'each the mean of a 144 s slot'],
  ['over 24 hours', EVIDENCE],
  ['-71 to -49 dBm, median -60 dBm', EVIDENCE],
  ['On a Mac, 2026-12-01', EVIDENCE, 'a Mac, commit 83ba90ce, 2026-12-01'],
  ['pi_rx 50,778 checks, pi_rx_frames 45 and app_pi 15,522, none failed', EVIDENCE],
  ['link 11 of 11, collector 7 of 7', EVIDENCE],
  ['42 of 42 storage tests', EVIDENCE],
  ['test_appliance.py 19 of 19 and test_kiosk.py 6 of 6', EVIDENCE],
  ['test_usb.py 26 of 26', EVIDENCE, 'test_usb.py passed 26 of 26'],
  ['shadow 19 of 19, plays 11 of 11', EVIDENCE],
  [
    '250 checks with the Rekordbox USB suite: 233 passed, 17 optional skipped, none failed (2026-11-22)',
    EVIDENCE,
    '250 checks with the Rekordbox USB suite: 233 passed, 17 optional skipped, none failed',
  ],
  ['(2026-11-22)', EVIDENCE, 'ARM64 Bookworm build, 2026-11-22'],
  ['power-on to a usable DJ screen on the Pi 4 unit', EVIDENCE, "power-on to a usable DJ screen on the README's unit"],
  [
    "sound from the FLX4's own outputs",
    EVIDENCE,
    "with sound from the FLX4's RCA master output and its headphone jack",
  ],
  ['any supply voltage', EVIDENCE, 'No supply voltage is recorded anywhere'],
  ["Memfault names none of the boards' metrics", NRF, 'Memfault names none of the metrics'],
  ['a power cut while the unit runs', EVIDENCE, 'cutting the power while the unit runs'],
  [
    'Nothing records a hardware test of pairing over Bluetooth on the Pi build',
    TESTS,
    "Nothing records a hardware test of #447's pairing over Bluetooth with Pi updates",
  ],
];

/** The words of a text that hold a digit, without the punctuation around them. */
function numbers(words) {
  return words
    .split(' ')
    .filter((word) => /\d/.test(word))
    .map((word) => word.replace(/^[(,.;:'"]+|[),.;:'"]+$/g, ''));
}

test('the report sits between its two markers, once, as one div.report', () => {
  for (const marker of [START, END]) {
    assert.equal(PAGE.split(marker).length, 2, `${marker} is on the page once`);
  }
  assert.ok(PAGE.indexOf(START) < PAGE.indexOf(END), 'the start marker comes first');
  assert.match(REPORT.trim(), /^<div class="report">[\s\S]*<\/div>$/);
});

test('every part is a section with its id, an eyebrow, a headline and a subline, in order', () => {
  let last = -1;
  for (const id of PARTS) {
    const at = REPORT.indexOf(`<section class="section" id="${id}" aria-labelledby="${id}-title">`);
    assert.ok(at > last, `the ${id} part is there, after the one before it`);
    last = at;
    const part = REPORT.slice(at, REPORT.indexOf('</section>', at));
    assert.match(
      part,
      new RegExp(
        `<div class="section-head">\\s*<p class="eyebrow">[^<]+</p>\\s*` +
          `<h2 class="headline" id="${id}-title">[^<]+</h2>\\s*<p class="subline">[^<]+</p>\\s*</div>`
      ),
      `the ${id} part opens with its eyebrow, headline and subline`
    );
  }
  assert.equal(REPORT.match(/<section /g).length, PARTS.length, 'no other section');
});

test('the opening links to each of the other parts', () => {
  const opening = REPORT.slice(0, REPORT.indexOf('</section>'));
  for (const id of PARTS.slice(1)) assert.ok(opening.includes(`href="#${id}"`), `a link to #${id}`);
});

test('every number and claim is in the report and in the source it comes from', () => {
  const missing = [];
  for (const [onPage, path, inSource = onPage] of CLAIMS) {
    if (!said.includes(pageWords(onPage))) missing.push(`not on the page: "${onPage}"`);
    if (!source(path).includes(sourceWords(inSource))) missing.push(`not in ${path}: "${inSource}"`);
  }
  assert.deepEqual(missing, []);
});

test('every number the report gives is one the table of claims checks', () => {
  const checked = new Set(CLAIMS.flatMap(([onPage]) => numbers(pageWords(onPage))));
  const unchecked = numbers(said).filter((number) => !checked.has(number));
  assert.deepEqual([...new Set(unchecked)], [], 'numbers on the page with no source in the table');
});

test('each requirement carries the result the evidence gives it', () => {
  const results = [...read(EVIDENCE).matchAll(/^\| ((?:HW|SRS) \d\d) +\| [^|]+\| ([^|:]+?)[:|]/gm)];
  assert.equal(results.length, 8, 'the evidence has its eight results');
  const rows = [...REPORT.matchAll(/<dt>((?:HW|SRS) \d\d) [^<]+<span class="tag (is-[a-z]+)">([^<]+)<\/span><\/dt>/g)];
  assert.deepEqual(
    rows.map(([, code, tag, words]) => [code, tag, words]),
    results.map(([, code, result]) => {
      const words = result.trim();
      const tag = /^partly met/i.test(words) ? 'is-partly' : /^met/i.test(words) ? 'is-met' : 'is-target';
      return [code, tag, words.replace(/^partly met/i, 'Partly met').replace(/^met/i, 'Met')];
    })
  );
});

test('the report links only to its own page and the public repository', () => {
  const ids = new Set([...PAGE.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id));
  const links = [...REPORT.matchAll(/\shref="([^"]*)"/g)].map(([, href]) => href);
  assert.ok(links.length > PARTS.length, 'the report has its links');
  for (const href of links) {
    if (href.startsWith('#')) assert.ok(ids.has(href.slice(1)), `${href} is an id on the page`);
    else assert.ok(href === REPOSITORY || href.startsWith(`${REPOSITORY}/`), `${href} is in the public repository`);
  }
});

test('ids in the report are its own, and used once on the page', () => {
  for (const [, id] of REPORT.matchAll(/\sid="([^"]+)"/g)) {
    assert.equal(PAGE.split(`id="${id}"`).length, 2, `id="${id}" once`);
  }
});

test('nothing in the report is secret, run or styled in a way the page policy refuses', () => {
  assert.doesNotMatch(REPORT, /@/, 'no e-mail address or handle');
  assert.doesNotMatch(REPORT, /\d{12}/, 'no account ID or other run of 12 digits');
  assert.doesNotMatch(
    REPORT,
    /<(img|script|style|iframe|form|link)\b/i,
    'no image, script, style, frame, form or link tag'
  );
  assert.doesNotMatch(REPORT, /\sstyle=|\son[a-z]+=/i, 'no inline style or handler');
  assert.doesNotMatch(REPORT, /\bCR[A-Za-z0-9]{8}\b/, "no board's ID");
  assert.doesNotMatch(REPORT, /amazonaws|\.com\b(?!\/ese5180)/i, 'no endpoint or address');
});
