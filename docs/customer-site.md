# The customer site

The website customers sign in to, on the name the team bought for it, with an **Admin** destination for the team that
opens the firmware console. Customers see their own boards and nothing else; admins hand out the accounts and the boards
from the console's **Customers** page. It is part of the console's stack (`cloud/`), from console 2.0.0.

**It is live at https://craniumiot.com**, first deployed with console 2.1.0 (bcc5a19). Since console 2.4.5, customers
and staff use one sign-in form ([Signing in](#signing-in)); staff see only boards assigned to their own identity and can
open the console at https://craniumiot.com/admin. https://www.craniumiot.com sends the
browser to the bare name. The team's console also stays on its own name, https://console.craniumiot.com. The public home
page that used to be on craniumiot.com is no longer deployed (`HomeDomainName` is empty), and the customer site uses
the certificate it had, which covers both names. DNS is at Cloudflare, with "DNS only" CNAMEs.

Below, `example.com` stands for the customer site's name, so that the steps fit any name.

## What a visitor sees

| Address | Who | What |
| --- | --- | --- |
| `https://example.com/` | anybody | Signed in, the overview; a visitor who is not signed in is sent to `/about` (in the apps, the sign-in) |
| `https://example.com/about` | anybody | The project page (`cloud/web/src/site/home.html`): the pitch deck's story told with pictures first (screenshots of our own pages and drawings of the hardware) and the engineering in measured numbers, static, with no script; its Log in opens `#/sign-in` |
| `#/sign-in` | everybody | One form: e-mail and password; then the code of an authenticator app, in six boxes, when the account asks for one (a team account always); a new password at a customer's first sign-in. A staff account stays on the site |
| `#/forgot` | everybody | A password reset with a code e-mailed by Cognito |
| `#/overview` | a customer | The boards first, then the latest real session from the board or the customer's journal; an empty state until one exists |
| `#/overview`, `#/devices`, `#/devices/<id>` | a staff account | Boards assigned to that staff identity; no other customer's data |
| `#/devices`, `#/devices/<id>` | a customer | The boards as a table, each with a health dot; one board's health this week (a sentence and its restarts by day), state, firmware, last report, update, Wi-Fi signal, uptime and the last 30 days of what it did |
| `#/mixes/<tab>` | signed in | History (sessions and transitions), Track library, Your listening and Saved moments, from what the board sent or what the customer imported. Nothing is made up: with neither, each page says it is empty |
| `#/sessions/<id>` | signed in | One session: its shape on the two decks, every track, its transitions, Export set, and Remove for one of the journal |
| `#/account` | a customer | Their address, a password change, two-step sign-in on or off, sign out |
| `#/account` | a staff account | Staff identity, role and sign out; password and authenticator are managed through the console sign-in |
| `#/help` | anybody | Questions and answers about the board, its updates and the account |
| `#/about` | anybody | What Cranium is, the problem it solves and who it is for, and the team ([About](#about), below) |
| `https://example.com/admin` | the team | The firmware console |
| `https://www.example.com/...` | anybody | Sent to `https://example.com/` (or `/admin`), so that there is one origin |

The customer page has a dark sidebar in three groups, Your Cranium (Overview, Devices), Your mixes (History, Track
library, Your listening, Saved moments) and Your account (Account, Help, About); a top bar with board status, Export,
and **Connect device**; History combines sessions and transitions in collapsible sections. They show the board's own
sessions or, until it has sent one, the customer's journal; there is no demo to switch to (console 2.31.23). Up to
860 px the sidebar gives way to a floating tab bar of four sections (Overview, Devices, History,
Library), with a fifth Admin tab only for staff; Account is in the top bar. On the web, **Scan QR** opens the laptop
camera on a secure browser origin. The scanner reads printed board-label URLs from this site or the console (any https address, as the phone apps do) and asks the owner-checked
customer API before opening a board. The QR is a selector; it does not grant ownership or start Bluetooth pairing.
As the console's from 2.28.0, the bar is glass, a pill a gap in
from the sides and the foot, concentric with an iPhone 17 Pro's 55 pt corners (24 px in, radius 31; in a browser 12 px
in), the current tab a pill inside it, and the page runs on under it; a dialog on a phone is a sheet 8 px in with the
screen's corners, radius 47. Words are 13 px or more, tables 14 px; a board is named by its label first and its own
name second.
About and Help are also in the foot of every page and on the sign-in page.
Every field has a label, every state has a word or an icon as well as a colour, and focus moves to each page's heading.
Lists fold open and shut under a heading with their count, and each stays as the reader left it in the browser or app
(console 2.31.30). An open page looks for a new version of the site at most every 5 minutes and takes it by itself
once nothing would be lost: not while a dialog is open, something is typed or the camera is scanning (console 2.31.31,
in the apps too).

### About

`#/about` (`aboutView` in `customer-views.js`) says what Cranium is, the problem and who it is for, from the
README's concept (3.2), and shows the team: four founders, each with a photo or, until there is one, their initials
in a circle in the site's accent colours. It is public: signed out it opens on its own with Sign in, as Help does,
including in the phone apps, where it is linked from the sign-in page; signed in it is in the studio's frame.

The photos are not image files on the site: the phone apps' bundle holds only text files, and every app already
installed refuses a bundle with any other kind. They are kept in `cloud/web/team-photos/` and written as `data:`
addresses into `customer/assets/customer-team-photos.js` by `node cloud/web/build-team-photos.mjs`. Both the site's
policy and the apps' allow `data:` images, so nothing in either policy changed. The tests check that the module is
what the script writes from the folder, and that each photo is at most 60 KB.

To put a real photo in place of a placeholder:

1. Make it square, about 320 by 320, and at most 60 KB: for example
   `cwebp -q 78 -resize 320 320 -metadata none photo.png -o demetrius-bosket.webp`.
2. Name it for the person, as the first one is: `vihaan-ravishankar.webp`, `demetrius-bosket.webp`,
   `adam-shalabi.webp`, `christian-durante.webp` (`.jpg` or `.png` work too), and put it in `cloud/web/team-photos/`.
3. Run `node cloud/web/build-team-photos.mjs`, and commit the photo with `customer-team-photos.js`.

The photo's alt text is the person's name. Nothing else about a person is on the page.

### The mixes: the board's sessions, and the customer's own journal

The mockup is a DJ journal: sessions, transitions, a track library and saved moments, synced from the board. The mixes
come first from the board itself, once it has sent a session (`GET /api/c/sessions`, console 2.23.0, plays from 2.29.0:
[customer-data.md](customer-data.md)). The page then says "From your board", with what is playing now, and lists the
board's sessions alone, not the journal's. A board sends plays with firmware 1.20.1 or later, which forwards the Pi's tracks over the Pi link (#58).
Until a board has sent something, the mixes come from one place only (`customer-mixes.js`,
its pages in `customer-mix-views.js`):

- **The journal**: the sessions the customer imports, kept under their e-mail address in their browser's `localStorage`, or in the phone app
  (`storage.*`, [docs/mobile-apps.md](mobile-apps.md)), never on Cranium's servers. A file is a CSV of tracks, one line each (`session, started, title, artist, deck, start,
  end, bpm, key`; only `started` and `title` are needed, times in seconds or m:ss from the start of the set), or a JSON
  file of this site (`"format": "cranium-mixes", "version": 1`). At most 1 MB, 200 sessions of 400 tracks; every field is
  checked and cut to size, and a session imported again replaces itself. The journal is empty until a file is imported,
  and says why ("Nothing here is made up in the meantime"). In the phone app the page's storage may not last: the
  journal is then kept while the page is open.

**Nothing is made up** (console 2.31.23). Until 2.31.22 the site also had a demo, three made-up sessions behind an
"Explore demo" switch, each marked as such, and a made-up session file to download from the Import dialog. Both are
gone, on the website and in the apps, which show these same pages. What an earlier version kept of the demo breaks
no page:

- The choice of the demo, kept beside the range (`cranium.mixes.prefs.v1`), is not read: the journal shows, and what is
  kept from then on is the range alone.
- A moment kept from a pair of the demo (it was kept with `"demo": true`) is left out of the journal, of every backup
  and of what an imported backup brings; the customer's other moments stay.
- A link to a session of the demo says "There is no such session here", as for a session removed from the journal.

A session page offers Remove for a session of the journal only, not for one the board sent.

What each page works out, the same for both:

| Page | What |
| --- | --- |
| Overview | Time on the decks (two decks at once counted once), sessions, tracks played and how many different, overlaps; the last set; the four most played tracks; the longest overlap of the last set, to keep |
| Sessions, one session | Each set's shape on decks A and B, its tracks in the order they started with deck, BPM, key and when, a search, Export set (CSV) |
| Transitions | Each pair of tracks in start order, their BPMs, how long both played (when both tracks' times are known), and a bookmark to keep it |
| Track library | Every track, the most played first, with its plays, BPM and time on the decks, and a search |
| Your listening | This week and last week on the decks (weeks start Monday, in the reader's time), sessions per day for 14 days as a row of bars, top tracks and top artists over 30 days, the longest session, the busiest hour. Worked out in the page by `customer-stats.js` from every session of the source shown (the range does not apply); an empty state with no sessions, and a note when they are imported, not the board's |
| Saved moments | The pairs kept, each with the customer's own note (500 characters), to edit or forget |

Export (the top bar) backs the journal up as JSON, which Import brings back, or writes every track as a CSV, where a
cell that starts like a formula starts with a quote instead. In the app, a file goes to the phone's share sheet.
On iPhone and Android, the signed-in customer taps **Pair** on Devices and scans the QR code on the board's printed label.
The QR selects a board but proves neither possession nor ownership. The customer API checks the current account owner and
returns only the board's fresh Bluetooth advertising name (never its passkey). The phone matches that name, opens the
native passkey prompt, then reads the board's hardware id over the authenticated link and asks the API to match it to the
same current claim. An unclaimed board or another customer's board returns the same 404. The person must hold Button 1
for 5 seconds to open Bluetooth for 3 minutes. The page never sees the passkey; after pairing it shows local firmware,
Wi-Fi and cloud status.
The browser gives setup steps and sends the customer to the phone app because browser-only pages have no passkey pairing
prompt. Customer boards and their live data still come from the signed-in account's owner-checked customer API. A local
Bluetooth connection does not claim a board or grant access to another account; the board must first be claimed with its
one-time handoff code. The Bluetooth name helps the phone find the selected board but grants no access; the authenticated
hardware id and customer API check associate the connection with the claimed board.

Mixes continue to show the customer's server-reported sessions or their imported journal; a Bluetooth pairing does
not make the Pi send tracks. Nothing rates a blend: an overlap is only how long two tracks played at once.

Also not built: a board's **location** (the fleet work's location by Wi-Fi, `docs/fleet.md`; the page says "Not reported"),
a **QR code** for setting up an authenticator app (the setup key is shown in groups of four, with a copy button and an
`otpauth://` link that opens the app on a phone), a **sign-up** page, a **support address** (Help says there is none yet),
**updates started by a customer** (the mockup has none, so updates stay with admins, on the console), and **browser Web
Bluetooth** (the browser has no passkey entry UI; phone app pairing uses the native bridge).

## Accounts

Two Cognito user pools, kept apart on purpose, behind one sign-in form (below).

| | Staff pool (`UserPool`) | Customer pool (`CustomerUserPool`) |
| --- | --- | --- |
| Who | The team: release managers and viewers | Customers |
| Made by | `cloud/users.sh add` | The console's Customers page (Cognito `AdminCreateUser`) |
| Self sign-up | Never | Off, behind `CustomerSelfSignUp` (default `false`); the site has no sign-up page |
| Sign-in name | E-mail | E-mail, case-insensitive |
| Password | 12 characters, all four kinds | At least 10 characters, nothing else asked |
| Code | Always (`MFA ON`) | If the customer turns it on (`OPTIONAL`), on the Account page |
| Recovery | An admin only (`users.sh reset-mfa`) | A code to the verified address ("Forgot your password?") |
| Temporary password | 3 days | 7 days |
| Plan | Essentials | Essentials |
| Clients | The console's and the phone apps' | `CustomerUserPoolClient`: SRP only, no OAuth, no managed login, `PreventUserExistenceErrors` on, token revocation on, access token 60 minutes, may write `name` only. `CustomerMobileUserPoolClient` (console 2.0.1), the phone apps' ([docs/mobile-apps.md](mobile-apps.md#customers)): the same, with a refresh token of 30 days that an app keeps only behind Face ID or a fingerprint |

The customer site signs in on its own page with the console's own code, `createAuth` in
`cloud/web/src/site/assets/core.js`, which the site serves byte for byte, not a copy: SRP, so the password never leaves
the browser; the code in the same six boxes; the refresh token revoked at once, so that none is kept. Two small
additions made that possible: with no `loginOrigin` (no managed login pages) the refresh token is revoked through the user
pool API (`RevokeToken`) and a sign-out goes back home; and with `newPasswordHere` a first sign-in's new password is asked
for on the page. The console itself works as before.

### Signing in

One form for everybody (console 2.4.5, `signInEither` in `customer-core.js`). The e-mail address and the password go to
the staff pool first, with USER_SRP_AUTH and the console's client, the address in lower case (the staff pool's names
are case-sensitive, and `users.sh` keeps them lower case). Only if that pool says the address or the password is
wrong do they go to the customer pool, the same way. So:

- **One try at each pool, at most**, per submission: each pool's own throttling and lockout count every try, and their
  words ("Too many tries. Wait a minute.") are shown as before. A throttled staff pool stops there.
- **One refusal for both**: "The e-mail address or password is wrong.", whichever pool refused. Both pools have
  `PreventUserExistenceErrors` on, so neither says whether it has the address, and the page never says which pool has
  the account.
- **After the password, the account's own steps**: a staff account's code, always; a customer's code if they turned
  two-step sign-in on, and their new password at the first sign-in. A staff account that needs a step only the
  console's sign-in does is sent there.
- **Where it lands**: a staff account stays on the customer site and sees boards assigned to that staff identity; a
  customer sees boards assigned to their customer identity. Staff get an **Admin** tab that opens `/admin`. A staff
  user does not need a second customer-pool account.

**Forgot your password?** is one form too. It asks both pools for a code, one request each: the staff pool hides
addresses it does not have and answers as if a code went out, so its yes proves nothing and the customer pool is always
asked as well. The code and the new password go to the staff pool first; if it takes them the reset is done there,
otherwise they go to the customer pool. The page says the same either way: "If <address> has an account, a code is on
its way to it." The staff pool's recovery is admin-only (`users.sh reset-mfa`), so in practice the e-mailed code is a
customer's.

The console's own sign-in page, on its own name, stays staff-only: only staff accounts exist there.

A customer's token never opens the console's API, and customer and staff tokens each have a separate customer-data
route:

- **At the gateway.** The console's authorizer keeps the staff pool as issuer and the staff clients as audience.
  `GET /api/c/{proxy+}` accepts the customer pool's site and phone clients. `GET /api/c/staff/{proxy+}` uses the staff
  authorizer and staff clients. Both require the user-pool API scope (`aws.cognito.signin.user.admin`), so an ID token is
  refused. Customer and staff tokens cannot cross these routes. Customer writes stay under the customer authorizer;
  staff board claiming uses the staff-authorized console API.
- **In the functions.** The console's API checks `client_id` against the staff clients, as before. The customer API
  checks `token_use`, `client_id` and `iss` again; staff reads are restricted to GET routes and use the token's staff
  `sub` as their owner identity. Customer requests also check that the customer account is enabled and confirmed.
  Staff reads recheck that the staff account remains enabled, confirmed, and in an allowed console group. Cognito
  results are cached for at most one minute, so a disabled account or removed group loses customer-site access then.
- **By role.** The customer API is a function of its own (`CustomerApiFn`). Its role may read customer ownership and
  claim items, conditionally write customer labels/preferences/claim attempt counters, atomically consume claims and
  create/release an `OWN` item, query the events table, read board shadows and look up a customer. Its writes are
  restricted to `OWN`, `CUS` and `CLM` keys; it has no firmware, deployment, staff-pool or console-audit permissions.

## Staff destination

Staff accounts sign in on the same customer-site form with their e-mail, password and code. They stay on the customer
site and see only boards assigned to their staff-pool `sub`; the staff-only **Admin** tab opens the console at `/admin`
with the existing session. A viewer can read their own assigned boards, while the release-manager role is required to
claim an unassigned board. No second customer-pool account is required. The console's account box links back to the
**Customer site**.

**Why the console is served under the customer site's name, not only on its own host:**

- **One sign-in, no token in an address.** A browser keeps `sessionStorage` per origin and per tab. On one origin the
  staff member's session is in the tab when the console opens at `/admin`, under the console's own keys; on another host the
  console could only get it by a second sign-in, or by putting a token in an address, which this design never does.
- **CSP stays as strict.** Each page keeps its own policy: the customer site may talk to its own origin and to Cognito's
  user pool API (`https://cognito-idp.<Region>.amazonaws.com`, one origin for both pools because they are in the same
  Region), and requires Trusted Types; `/admin` keeps the console's policy unchanged. Neither page can be framed, and
  neither loads anything from another origin. Both are only this project's own scripts (`script-src 'self'`, no inline
  code, no CDN), so sharing an origin shares no trust that was not shared already.
- **No CORS to open.** Every request either page makes to the API is same-origin (`/api/...`, `/api/c/...` on the same
  name), and Cognito's user pool API already answers browsers from any origin. The API sends no CORS headers, as before.
- **The two sessions do not mix.** A customer's session is kept under keys of its own (`customer:cranium.session`), an
  admin's under the console's; each sign-out clears its own keys and tells the other tabs of its kind. A customer's token
  is never sent to the console's API by the site, and would be refused if it were.
- **Simple.** No second host to configure for admins: the console keeps its own name (`ConsoleDomainName`) as well, and
  the staff client gains one return address, `https://example.com/admin`, for the console's "Use the AWS sign-in page"
  and its sign-out.

What it costs: an XSS bug in the customer site could act with an admin's session in the same tab. The site writes
nothing but text into the page (views.js `render()`), forbids inline script, and requires Trusted Types, so that a
string cannot become markup or script even if a bug tried.

## Ownership

A board belongs to one customer at most. The console prepares a customer-bound claim from the Customers page; the customer enters its one-time code on the site or phone app. A release manager can still assign it directly as a privileged recovery action. The ownership item is
`pk = OWN, sk = <thing name>` in the state table, with the owner's `sub`, an **assignment id** (16 hex digits drawn
from the CSPRNG), an optional name the admin gives it (what the customer sees), and when and by whom. A customer reaches
a board only by that id, among the boards they own now: never by its thing name, which the customer API never sends.
Taking a board back removes the owner; giving it to someone else draws a new id, so a link an earlier owner kept leads
nowhere. Another customer's board answers as if it did not exist (404).

### Claiming a board

In the console, a release manager chooses an unowned registered board and prepares a claim for an existing customer.
The API makes a 32-byte random code, stores only its SHA-256 digest, binds it to that board and customer, and expires it
after 24 hours. The console shows the code once; the manager gives it to that customer as part of the physical board
handoff. The customer enters it under Overview or Devices. A single DynamoDB transaction consumes the pending code,
creates the `OWN` item and removes the board's pending-claim marker. A code issued to one customer returns the same
not-found response to any other customer; an expired or consumed code also fails without revealing why. A pending claim
prevents a second claim being prepared for that board. The customer can unclaim from the board page; the owner and
assignment id are checked together, and the old page link stops working. DynamoDB TTL removes expired claim records.

The code is a bearer proof that the intended customer received the handoff secret. It does not prove Bluetooth
proximity or cryptographically attest the board. This flow makes no firmware change and does not use the board's
Bluetooth pairing passkey. A factory reset does not erase cloud ownership or a pending claim: the customer must
unclaim while signed in, or a release manager must take back/reissue the board in the console. A pending code expires
after 24 hours. Direct admin assignment remains a privileged override and is audited separately.

**A staff member's own board.** The staff site and iPhone app use the same staff-pool sign-in for the customer board
experience. A release manager can self-claim an unassigned registered board by scanning its printed label only while
Button 1 has opened a fresh Bluetooth pairing window. The console API verifies registration and the window, then
conditionally assigns the board's `OWN` item to that release manager's staff `sub` and writes an audit entry. A viewer
cannot claim. A board already owned by a customer or another staff identity returns the same not-found response; this
flow cannot take it over. Staff reads go through `/api/c/staff/{proxy+}`, which accepts only staff tokens and resolves
every board through the current owner mapping for that token's `sub`. Unclaim and factory reset behavior remain the
same: reset does not clear cloud ownership, and the owner must release it or a release manager must take it back.

### Claim flow verification plan

Use a non-production stack and two confirmed test customers, Ada and Ben. The API and web tests use a fake clock and
fake board store; the account-level attempt budget is 5/minute and 20/hour, in addition to the normal customer write
limit. The board simulator ([#417](https://github.com/ese5180/f26-t07-the-cranium/pull/417), closed unmerged and kept
as the tag `archive/board-simulator`) is not on `main`. It never modelled customer ownership or claim codes, so the
API/site test stack is what tests claim authorization, and no simulator run counts as an end-to-end claim test.

1. Prepare a claim for Ada and a test board. Redeem it as Ada; verify the board appears in Ada's Overview and Devices
   pages and that its `OWN` record names Ada with a fresh assignment id.
2. Before and after redemption, sign in as Ben. Try the code and then try Ada's board id against each board read, rename,
   and unclaim route. Ben must see no board or details (404), and the code must not transfer ownership.
3. Advance the API test clock past 24 hours and verify expiry; redeem a valid code twice and verify the second attempt
   fails; submit guessed codes and verify they return the same response as an unknown code, do not appear in logs, and
   are rate limited at the configured thresholds.
4. Unclaim as Ada and check the former assignment id no longer works. Restart or power-cycle a board and
   confirm the firmware has no claim protocol. Confirm through
   the test API that the cloud owner remains until Ada unclaims it or a release manager takes it back. On a provisioned,
   non-production real board, perform the actual factory reset as the final hardware check; verify claim,
   cross-account denial, reset retention and unclaim before considering the flow verified.

5. In the iPhone app, tap **Pair** on Devices. The camera scans the printed board label; the QR
   selects a board but is not proof of ownership. The API first confirms that the signed-in customer owns it, then the
   phone waits for that board's current Bluetooth name. Complete the native passkey prompt, and confirm that the
   authenticated BLE hardware id matches the QR and the current owner before the page reports success. Reject a wrong
   account, a different board answering on Bluetooth, an expired pairing window, a bad passkey, and a disconnect during
   the session. Closing the page releases the radio. The customer API must continue to return 404 to the other account.
6. On a provisioned non-production real board, do the same scan and passkey flow on the iPhone; disconnect, reopen
   Bluetooth and pair again (bonds are not kept). Confirm the customer account's board data remains visible after
   pairing. Then check unclaim, factory-reset ownership retention and re-claim. This real-board run is the final hardware
   check.

### PR #437 operator checklist

The pairing flow was merged as [#439](https://github.com/ese5180/f26-t07-the-cranium/pull/439) (the first try,
#437, was closed and replaced by it) and is live with console 2.31.x. The checks below were not recorded as done
when the project ended on 2026-12-01. Build/install the iPhone app from `main` with the production app
configuration. Sign in with the owner's customer account. The nRF DK must run firmware 1.20.1 or later and be registered
to production. The QR is a selector only; the API and
passkey-protected BLE identity remain the authorization checks.

- [x] Add a **Pair** action to the signed-in customer's Devices page and scan the printed board label in the iPhone app.
- [x] Confirm a scanned label only selects a `cranium-<16 lowercase hex>` board; the app does not open the encoded URL.
- [x] Return the temporary Bluetooth name only to the account that owns the board; never return its passkey from the
  customer API.
- [x] Match the Bluetooth advertiser to the scanned label, then compare the board's passkey-authenticated hardware id
  with the scanned id before confirming pairing.
- [x] Pass API ownership/passkey tests, the customer Pair flow test, the console scan test, and iOS QR parser tests.
- [ ] Sign in to the owner's production customer account and confirm the nRF DK is assigned to it, registered to
  production and running firmware 1.20.1 or later. Confirm the iPhone app uses the production customer pool/API.
- [ ] Press Button 1 for 5 seconds, tap **Pair**, scan the QR label, enter the passkey in the phone's system prompt, and
  confirm the board status and account data appear.
- [ ] Try the same QR while signed in to a second customer account; confirm the API refuses it and no board data appears.
- [ ] Close and reopen the Bluetooth window; confirm pairing works again, then unclaim and verify the old owner loses
  access. Factory reset does not erase cloud ownership; explicitly unclaim/re-claim to test that lifecycle.

The local API/site/iPhone tests exercise the authorization and UI paths. Only the final checks with the owner's customer
login and a real nRF DK prove camera, native passkey prompt, and BLE behavior. This checklist is verified only when those checks pass on the deployed API and the iPhone app built from `main`.
Android has the same Pair flow from 0.9.18, and it was not checked on a board either.

Only the real-board checks exercise the handoff code, Bluetooth proximity and the native OS pairing dialog; the customer
API remains the authority for board ownership.

What a customer is sent of a board: its name, its own device name, online/offline/updating/restarting, the firmware
version and whether it is on trial, when it was last heard from, the update's step, progress and last result, the Wi-Fi
signal and uptime, and when it became theirs. Of its events: connected, disconnected, firmware reported/changed/kept,
an update waiting or downloading and how it ended, restarts and the Bluetooth window, as typed fields; never the
console's own text, a job id, an error string, a MAC address, memory figures or anything of AWS.

## Board health

Every board a customer sees has a health line in plain words, a dot (green for running normally, amber for attention,
an empty ring for offline) and a strip of the last seven days with its restarts by day, the unexpected ones in amber,
said beside it in words ("No restarts this week", "3 restarts this week: 2 unexpected"; `restartSummary` in
`customer-core.js`, console 2.31.1). The Overview shows the line, the strip and its words under each board, before the
mixes; the Devices table the dot and the line, and a board's page a "This week" card. The customer API works it out (`cloud/api/src/customer/health.mjs`) from the restart, firmware and
update events of the last 7 days, which its role already reads; it reads them at most once a minute per board, while
offline comes from the shadow at every request. Restarts are only expected or unexpected: no fault name, reset cause,
coredump or stack reaches a customer ([customer-data.md](customer-data.md#board-health)). The phone apps' customer mode
loads the same site, so it shows the same.

## Customer actions

From console 2.18.0 a customer can change three things, on the site and in the phone apps' customer mode (which loads
the same pages):

- **Claim or unclaim a board.** The Overview and Devices pages accept the one-time code supplied with the board, and a
  board's page offers Unclaim. The iPhone and Android customer modes use these same pages and API routes; they need no
  separate native pairing screen or app-store release. Desktop uses the website. Codes are accepted only once, for
  the customer they were issued to, within 24 hours. Attempts are limited to five per minute and twenty per hour per
  customer, and every attempt and unclaim is audited without storing the code. Factory reset does not change cloud
  ownership. See [Claiming a board](#claiming-a-board).

- **Rename a board.** "Rename" on a board's page opens a dialog for the customer's own name for it, at most 40
  characters of Latin letters, digits, spaces and punctuation; empty takes it away. It is `customerLabel` on the
  board's ownership item (`OWN`), shown first wherever the board is named, before the admin's label and the board's
  own name. The thing name, the owner, the assignment id and the admin's label never change. The console's Customers
  page shows it as "the customer's label". Taking the board back removes it, so the next owner starts with none.
- **E-mails about their boards.** On the Account page, three switches: a board goes offline, an update is installed,
  a board restarts unexpectedly (as the board health counts it). Each is off until the customer turns it on. They are
  the item `pk = PRF, sk = <the customer's sub>` in the state table. See [Notifications](#notifications) for why
  none is sent yet.
- **An update waiting at a board.** When a board reports the step `awaiting_user` (firmware built with
  `CONFIG_APP_OTA_REQUIRE_USER_CONSENT`), its page has a card "An update is waiting for you" and a dialog that says
  how to accept it: Button 1 on the board installs it, Button 2 turns it down, and the team can install it over
  Bluetooth with the phone app. The site cannot accept it, by design: `ota_on_button()` in
  `firmware/app/src/ota/ota.c` is the only way out of that step, the cloud commands the firmware takes are `identify`,
  `report` and `memfault` (`firmware/app/src/cloud/command.c`), no shadow field is read for it, and the serial
  console's `BUTTON` command is a test bench's, absent from a release build. Accepting from the site would need a
  firmware change (a new command, checked against the pending job id), which this version does not make.

Every write (`POST /api/c/...`):

1. the token: an access token of the customer pool's site or phone client, as for a read (401);
2. the account, asked of Cognito at that moment, not from the minute's cache: enabled and confirmed (403, or 503 when
   Cognito cannot be asked);
3. the limits: at most 10 changes a minute and 60 an hour per customer, counted from their entries in the audit
   table, so that every instance of the function agrees; one over is refused (429, `too_many_changes`) and leaves no
   entry. When the count cannot be read, the write fails (503). The gateway also holds the route to a burst of 5 and
   2 a second;
4. the body: JSON of at most 1024 characters, only the fields of that route, each of its type (400);
5. the board: found by its assignment id among the boards the caller owns now; another customer's board, a thing
   name or an id that does not exist all get the same 404 (`not_your_board`), and the update itself is conditional on
   the owner and the id, so a board taken back in between is refused the same way.

Each write that passes the limits leaves exactly one entry, whatever happened to it (`ok`, `rejected` for a bad body,
`denied` for a board that is not theirs, `error`), in the audit table's partition `CUS`: the action
(`customer_action.rename` or `customer_action.notifications`), the customer's sub, never their address, the board's
thing name for a rename, and the change before and after. The customer function logs each entry's digest, as the
console does for its own. The console's activity log reads both partitions, newest first, and says "A customer named
CRADA01 on the customer site"; its Customers filter includes them. The customer API's role may put and read that
partition only, and is denied deleting or changing it.

### Notifications

The choices are kept and the logic is written (`cloud/api/src/customer/notify.mjs`: which event is which kind, which
owner asked for it, the words, never a thing name), but **no e-mail is sent**: `CUSTOMER_EMAILS_ENABLED` is false and
nothing calls the mailer. The console's alerts go through an SNS topic that only the team subscribes to; addressing one
customer through it would mean a subscription per customer that shows their address to anyone who lists the topic,
and SNS sends its own confirmation e-mail first. The stack has no SES identity.

To turn it on:

1. Verify the domain (craniumiot.com) as an SES identity in the stack's Region, with its DKIM records at Cloudflare,
   and ask AWS to move the account out of the SES sandbox.
2. Give the function that sees events (the recorder, `EventsRole`) `ses:SendEmail` on that identity only, with
   `ses:FromAddress` held to one sender, plus `GetItem` on the `PRF` partition and `cognito-idp:AdminGetUser` on the
   customer pool.
3. Call `planCustomerEmails` with the events the recorder stores and `createCustomerMailer({ enabled: true, send })`
   with an SES sender, and set `CUSTOMER_EMAILS_ENABLED` (or a setting) on. Offline should come from the alerts'
   check after its minutes, not from every disconnection.
4. Add an unsubscribe link that needs a sign-in (never the address in a URL) and the page's words change by themselves
   (`emails: "on"`).

## Routes and rights

A board's activity, sessions, tracks, now playing and health are read from the time it was given to the customer who reads them (its `assignedAt`): a board taken back and given to someone else shows them nothing it did for its earlier owner, and a board given back to its first owner shows them only what it did since then.

| Route | Who | On record |
| --- | --- | --- |
| `GET /api/c/me`, `/api/c/boards`, `/api/c/boards/{id}`, `/api/c/pairing/{socId}`, `/api/c/activity`, `/api/c/preferences` | a customer, their own only; pairing resolves only an owned hardware id and returns its fresh Bluetooth name, never its passkey | no |
| `GET /api/c/staff/me`, `/api/c/staff/boards`, `/api/c/staff/boards/{id}`, `/api/c/staff/pairing/{socId}`, `/api/c/staff/activity`, `/api/c/staff/sessions` | staff pool only; every board is scoped to the caller's staff `sub` | no |
| `GET /api/c/sessions` | a customer, their own boards only | no |
| `POST /api/c/boards/{id}/label` `{ label }` | a customer, their own boards only | `customer_action.rename` (partition `CUS`) |
| `POST /api/c/claims` `{ code }` | a customer, the customer bound to the pending code | `customer_action.claim` (partition `CUS`) |
| `POST /api/c/boards/{id}/unclaim` `{}` | a customer, their own board and assignment id | `customer_action.unclaim` (partition `CUS`) |
| `POST /api/c/preferences` `{ offline?, updated?, unexpectedRestart? }` | a customer, their own | `customer_action.notifications` (partition `CUS`) |
| `GET /api/customers` | release managers, asked of Cognito now | no |
| `POST /api/customers` `{ email, name? }` | release managers | `customer.create` |
| `POST /api/customers/{id}/resend` | release managers | `customer.resend` |
| `POST /api/customers/{id}/boards` `{ thing, label? }` | release managers | `customer.assign` |
| `POST /api/customers/{id}/boards/{thing}/claim` `{ label? }` | release managers | `customer.claim_issue` |
| `POST /api/customers/self/boards/claim` `{ boardId }` | release managers; unassigned registered board with a fresh physical pairing window | `customer.assign_self` |
| `POST /api/customers/{id}/boards/{thing}/remove` | release managers | `customer.unassign` |
| `POST /api/customers/{id}/disable`, `.../enable` | release managers | `customer.disable`, `customer.enable` |

Every change through the Customers routes is made on the website only: an app's session (`phone_not_allowed`) and an
API token (`token_not_allowed`) are refused. From console 2.24.0 the list itself (`GET /api/customers`, like
`GET /api/team`) is open to the apps' sessions too, for release managers only (asked of Cognito at each request); a
token is still refused. Every request to them leaves one entry in the activity log, refusals included, which
the console reads as sentences ("invited the customer ...", "gave CRVIHAAN01 to ..."). A customer's own reads are not
recorded; their changes are, in their own partition ([Customer actions](#customer-actions)). An invitation waits for the site to have an address: until `CustomerDomainName` is set the API refuses it
(`customer_site_has_no_address`), because the e-mail would name no site; boards can be given out before.

## Setting up the name

The customer site needs a certificate for the name and `www.`, a deployment with the name, and two DNS records. Nothing
changes until both parameters are set: with them empty there is no customer site, no invitation goes out, and every
other name answers as before. For craniumiot.com this is done: the certificate is the one the old home page had, and
the two records are at Cloudflare.

1. **Request one certificate for both names**, in the stack's Region (`us-east-1` unless `AWS_REGION` says otherwise),
   and read the two records that prove you own them:

   ```sh
   aws acm request-certificate --domain-name example.com \
     --subject-alternative-names www.example.com --validation-method DNS
   aws acm describe-certificate --certificate-arn <arn> \
     --query 'Certificate.DomainValidationOptions[].ResourceRecord'
   ```

2. **Add both validation records** at the DNS provider as CNAMEs (at Cloudflare with the proxy off, "DNS only"), and
   keep them: the certificate renews through them. Wait until its status is `ISSUED`:

   ```sh
   aws acm describe-certificate --certificate-arn <arn> --query Certificate.Status
   ```

3. **Deploy with the name and the certificate.** Give the name without `www.`:

   ```sh
   cloud/deploy.sh CustomerDomainName=example.com CustomerCertificateArn=<arn>
   ```

   The outputs `CustomerDomainTarget` and `CustomerWwwDomainTarget` are the two DNS targets, and `CustomerUrl` the
   address:

   ```sh
   aws cloudformation describe-stacks --stack-name cranium-ota \
     --query "Stacks[0].Outputs[?starts_with(OutputKey, 'Customer')].[OutputKey, OutputValue]" --output text
   ```

4. **Point the names at the targets.** The bare name cannot have an ordinary CNAME, so it needs a provider that
   flattens one, or an ALIAS/ANAME record. Never an A record with addresses copied from the target: they change.
   - **Cloudflare:** a CNAME on `@` (the bare name) to `CustomerDomainTarget`, and a CNAME on `www` to
     `CustomerWwwDomainTarget`, both "DNS only". Cloudflare flattens the one on the bare name by itself. If the name
     redirects somewhere today (a parking page, a forwarding rule), remove that first.
   - **Another registrar:** on the bare name, an **ALIAS**, **ANAME** or "CNAME flattening" record to
     `CustomerDomainTarget`, whatever the registrar calls it; on `www`, a CNAME to `CustomerWwwDomainTarget`. If the
     registrar has no such record for the bare name, move the name's DNS to a provider that has one (Cloudflare's free
     plan, or Route 53, where it is an alias record to the API Gateway domain name), keeping the registration where it is.

5. **Check it.** The page should answer 200 with a policy that names Trusted Types, `www.` should answer 308, and admin
   mode should be the console:

   ```sh
   curl -sS -o /dev/null -D - https://example.com/ | grep -i -E '^(HTTP|content-security-policy)'
   curl -sS -o /dev/null -D - https://www.example.com/ | grep -i -E '^(HTTP|location)'
   curl -sS https://example.com/admin | grep -c 'Firmware console'
   ```

`Strict-Transport-Security` with `includeSubDomains` is sent on these pages too, for two years: once a browser has been
to the bare name, it refuses plain HTTP on every name under it, names added later included. The customer site shares the
page routes' request limit and the web function with the console (cloud/README.md, "Request limits"); the customer API
has a request limit of its own (`GET /api/c/{proxy+}`: 20 at once, 10 a second).

## The admins' accounts

The four admins (the owner, Adam, Christian and Demetrius) are staff pool accounts, made after the deployment as every
console account is. Their addresses are in the team table of the [root README](../README.md#31-team-formation) (3.1),
and are not repeated here:

```sh
cloud/users.sh add <the owner's e-mail> release-manager
cloud/users.sh add <Adam's e-mail> release-manager
cloud/users.sh add <Christian's e-mail> release-manager
cloud/users.sh add <Demetrius's e-mail> release-manager
```

Each gets the console's invitation, signs in once on the console (choosing a password and an authenticator app there),
and from then on can sign in on the customer site's one form too. A person who already has a console account needs
nothing new.

## Inviting a customer

On the console: **Customers**, **Invite a customer**, the address and, if you like, a name. Cognito
e-mails the invitation with a temporary password that works for 7 days and names the site. **Send the invitation again**
while it is unused. **Give a board** picks one of the boards nobody has, with an optional name the customer sees.
**Take back** and **Switch off** ask once more before they act. A customer switched off cannot sign in, and stops
reading within a minute. An account deleted from the pool by hand still shows ("Account gone") with its boards, so that
they can be taken back.

## Live updates

From console 2.4.0 the site keeps a WebSocket to the live API while a customer is signed in and the page is in view,
and reads the Overview, Devices or a board's page again as soon as one of their boards changes, or which boards are
theirs does ([live.md](live.md)). A customer hears only of their own boards, named by the id of each assignment, never
by a thing name. The 30-second refresh stays, for when the WebSocket is down.

## Known limits

- **E-mail.** The customer pool sends with Cognito's own e-mail, which allows about 50 messages a day, from a Cognito
  address. Many customers at once need Amazon SES configured on the pool (not done here).
- **A token that was copied** goes on working at the gateway until it expires (60 minutes), as on the console; the
  customer API asks Cognito whether the account is on, at most a minute late. Turning two-step sign-in off needs no
  password again: whoever holds an open session can do it.
- **The masthead.** The console's Customers item means the account box takes a second row at 1440 px wide; below
  1280 px it did already.
- **The phone apps** (from 0.6.0) have the customer side: a customer signs in on the app and sees the same pages in the
  same words. A staff member uses their existing team sign-in to see boards assigned to their staff identity and opens
  the console from the Admin tab ([docs/mobile-apps.md](mobile-apps.md#customers)). They do not have
  the Customers page: inviting customers and giving them boards stays on the website. Their activity log reads the
  new entries in the website's words (Android `Audit.kt`, iOS `Words.swift`, held to it by `WebsiteListsTest`,
  `AuditParityTest` and `ParityTests`), and their customer screens read the site's own (`CustomerWordsTest`,
  `CustomerWordsTests`).
- **On a stack that exists, the customer pool is created with deletion protection on**, like the events table was; if
  that update failed and rolled back, CloudFormation could not delete the new pool, and it would have to be removed by
  hand. `cloud/teardown.sh` deletes it with the rest.
- **What the deployment has shown.** The site answers on craniumiot.com with the certificate and the DNS above, and
  `www.` sends the browser to it. Everything else above runs in the tests and the local preview (below); no result of a
  customer's sign-in, an invitation e-mail or the gateway's refusals on AWS is recorded in
  [`test-results.md`](test-results.md) yet.

## Trying it without AWS

```sh
node cloud/dev/preview.mjs --customer --scenario customers
```

The real customer site and staff board view, the real customer API and console API, with stand-ins for both pools (SRP, the
code, a first sign-in's new password, a password reset) and the customer pool's authorizer. The scenario has Ada with two
boards, Ben with one, Cleo with an unused invitation, and a board nobody has; the preview prints the made-up passwords.
`cloud/dev/customer.test.mjs`, `cloud/web/test/customer.test.mjs` and `cloud/api/test/customers.test.mjs` are its tests.

## Where the code is

| | |
| --- | --- |
| `cloud/web/src/customer/` | The site: its page, `customer.js`, `customer-core.js`, `customer-views.js`, `customer.css`, and the About page's photos in `customer-team-photos.js`; a visitor who is not signed in is sent first to the project page at `/about` (`cloud/web/src/site/home.html`) |
| `cloud/web/team-photos/`, `cloud/web/build-team-photos.mjs` | The team's photos, and the script that writes them into `customer-team-photos.js` |
| `cloud/web/src/customer-site.mjs` | How the web function loads it, with the console's three shared files, and its policy |
| `cloud/web/src/server.mjs` | `CUSTOMER_HOSTS`: the site, `/admin`, `www.` |
| `cloud/web/src/site/assets/customers.js` | The console's Customers page |
| `cloud/api/src/customer/` | The customer API (`app.mjs`, entry `customer.mjs`), what a customer is shown (`boards.mjs`), its adapters (`aws.mjs`), the e-mails it would send (`notify.mjs`) and settings |
| `cloud/api/src/handlers/customers.mjs` | The console's Customers routes |
| `cloud/infra/template.yaml` | `CustomerUserPool`, `CustomerUserPoolClient`, `CustomerMobileUserPoolClient`, `CustomerAuthorizer`, `CustomerApiReadRoute`, `CustomerApiWriteRoute`, `CustomerApiFn` and its role, `CustomerDomain`, `CustomerWwwDomain` |
| `apps/ios`, `apps/android` | The phone apps' customer side (docs/mobile-apps.md, "Customers"): iOS `CustomerAPI.swift`, `CustomerAccount.swift`, `CustomerWords.swift`, `CustomerSignIn.swift` in CraniumKit and the screens in `App/Views/Customer*.swift`; Android `core/Customer*.kt`, `ui/CustomerViewModel.kt`, `ui/CustomerScreens.kt` |

### How the project page's pictures are made

`node cloud/web/shots/make-shots.mjs` serves our own pages locally against stand-in data taken from the console (`cloud/web/shots/standin/console.json`, its API's answers kept by an allow-list: people shown as their role, made-up AWS thing names, and no addresses, positions, Wi-Fi details or deployment notes), and saves the screenshots as `site/assets/home.*.jpg`, each light one also in the dark theme as `home.<name>-dark.jpg`, which the page shows a reader in that theme. The pictures hold the console's data of the final demo's day, Dec 1: every board is drawn online, though the record has them reporting at different times that day, so that day's fleet health score is the one of the boards as drawn; nothing is shown as live. The update shown is the one the console recorded for CRVIHAAN01 that afternoon. It needs macOS with Chrome and `sips`. `cloud/web/test/shots.test.mjs` checks the data and that the pictures are the ones it makes.
