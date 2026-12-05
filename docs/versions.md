# Versions

These things have their own version number, and all but the Raspberry Pi OS have a changelog and git tags. The rule
is the same for all of them: the last number for almost everything (1.11.0 to 1.11.1), the middle one only for
something big (1.11.x to 1.12.0), and never the first; see [Which number goes up](#which-number-goes-up). Each version
is a git tag on the commit it was built from, so `git checkout <tag>` gives exactly that source.

| What | Version lives in | Changelog | In the files (2026-12-03) | Shown |
| --- | --- | --- | --- | --- |
| Firmware | `firmware/app/VERSION` (`scripts/firmware/build.sh` sets the next one) | [`firmware/CHANGELOG.md`](../firmware/CHANGELOG.md) | 1.22.3 on main: 1.22.1 to 1.22.3 are the code of 1.20.4 under newer numbers, builds for the over-the-air demo (#474). 1.20.4 is the light heartbeat, the uptime alone every 5 s, so that the console (#460) can tell online from offline in about 15 s (#466). The console also holds 1.22.4, the test build of the archived #469, and 1.22.5 to 1.22.7, 1.20.4's code again, demo builds whose records are not in git. CR0CHRIS01, CRAdam0001 and CRVIHAAN01 run 1.22.5; CRDEMI0001 runs 1.20.3. | On the console's Firmware page, each release with its note from the changelog |
| Console (website, API, AWS stack) | `cloud/VERSION` | [`cloud/CHANGELOG.md`](../cloud/CHANGELOG.md) | 2.31.34 on main (the project page, images first, #483); 2.31.32 is live: prod is `d5cd8e9d`, tagged `console-v2.31.32`, deployed 2026-12-03. | At the foot of every page, What's new on its History page, and `GET /api/me` |
| iPhone app | `MARKETING_VERSION` in `apps/ios/project.yml` (and `CURRENT_PROJECT_VERSION`, the build, counts the versions) | [`apps/ios/CHANGELOG.md`](../apps/ios/CHANGELOG.md) | 0.9.20 (build 59); the newest tag is `ios-v0.9.1`. | More, Help, About in the app; the console's Apps page and every member's SideStore source, each version as it was published (before the first, from the changelog as deployed) |
| Android app | `craniumVersionName` in `apps/android/gradle.properties` | [`apps/android/CHANGELOG.md`](../apps/android/CHANGELOG.md) | 0.9.19 (versionCode 56); the newest tag is `android-v0.9.1`. | More, Help, About in the app; the console's Apps page, each version as it was published |
| Desktop app, Windows and Linux (one each) | `extraMetadata.version` in `apps/desktop/electron-builder.<platform>.yml`, `windows` or `linux`; a checkout of `apps/desktop/` alone runs as 0.0.0 | `apps/desktop/CHANGELOG.<platform>.md` | 0.1.21 for each; the newest tags are `desktop-windows-v0.1.0` and `desktop-linux-v0.1.0` (the installers kept in `apps/dist/` are 0.1.0) | The app's Settings and About; the pages' foot names the app's version ([docs/desktop-app.md](desktop-app.md)) |
| Mac app | `MARKETING_VERSION` in `apps/macos/project.yml` | [`apps/macos/CHANGELOG.md`](../apps/macos/CHANGELOG.md) | 0.4.2; no tag | The app's Settings and About ([docs/mac-app.md](mac-app.md)) |
| Raspberry Pi OS | The release's own version, given when it is made on a Pi (`pi/bin/cranium-make-release`) and written to its `/etc/cranium-os` | None in git; the console keeps each release | On the console: 1.3.0, 1.4.0, 1.5.0, 1.6.0, 1.7.0, 1.8.0, 1.9.0, 1.9.1, 1.11.0 to 1.11.4, 1.12.0 (the golden release) and 1.12.1 to 1.12.3. 1.12.x is for Pis whose card was made from the golden image ([demo-pi-setup.md](demo-pi-setup.md)), 1.11.x for CRDEMI0001's Pi. Git records none of these versions. | The Firmware page's Raspberry Pi OS part, each release and its deployments |

## Which number goes up

**The last number by default.** Almost every change is a patch: 2.25.1 to 2.25.2, 1.18.0 to 1.18.1, 0.8.22 to 0.8.23.
There is no upper limit; 2.25.17 is fine.

| Change | Number |
| --- | --- |
| A fix, wording, docs, a test, a refactor nobody sees | last |
| A new control, card, column, chart or setting on a page that already exists | last |
| One step of a larger series (each page of a redesign, each part of a feature built over several PRs) | last |
| A look or layout change, however large on one page | last |
| **Something big**: a new kind of thing the product does, which someone would announce (a new way to update boards, a new board type, a new product area or set of pages, a customer-facing site) | middle |
| A change to a contract that other parts must follow together: the API in a way old apps break, the app bridge, a job document the firmware reads, the flash layout or the bootloader | middle |
| The last PR of a series that, all together, is big (for example the redesign once every page is done) | middle, once, at the end |
| The first number | never, unless the owner says so |

When in doubt, it is the last number. A middle bump resets the last to 0 (2.25.7 to 2.26.0). Firmware numbers that were
uploaded to the console are used up even if never released, so a later build takes the next free number. When two
branches claim the same number, the one that merges second renumbers.

The two phone apps keep the same number for the same features. From 0.8.0 their screens are the console's own pages,
kept on the phone and updated from the console (docs/mobile-apps.md, "The app shell"): a new console version changes
what the apps show without a new app version, and the app's settings say which console the pages are from.

## Recent versions

| Date of this list | Console | Apps | Desktop app | What |
| --- | --- | --- | --- | --- |
| 2026-11-10 | 2.18.0 | 0.8.17 | 0.1.12 | Customer actions on the customer site |
| 2026-11-10 | 2.18.1 | | | Adam Shalabi's photo on the About page |
| 2026-11-10 | 2.19.0 | 0.8.18 | 0.1.13 | A weekly fleet report |
| 2026-11-10 | 2.20.0 | 0.8.19 | 0.1.14 | Scheduled deployments and maintenance windows |
| 2026-11-10 | 2.20.1 | | | "Roll back to last good" as the one way back |
| 2026-11-10 | 2.21.0 | | | Bulk board setup |
| 2026-11-10 | 2.22.0 | 0.8.20 | | Your listening on the customer site |
| 2026-11-11 | 2.27.0 | 0.9.0 | | Offline Bluetooth mode (firmware 1.19.1; Mac app 0.4.0) |
| 2026-11-11 | 2.27.5 | 0.9.1 | | Hand-over health, Look for boards in reach, passkey commands on record (firmware 1.19.2) |
| 2026-11-11 | 2.27.6 | | | Board log location lines, refused Bluetooth updates on record, whole local days |
| 2026-11-15 | 2.27.7 | | | Make golden (firmware 1.19.3), readable timeline counts |
| 2026-11-15 | 2.28.0 | | | Navigation in groups, a floating tab bar, Fleet folded into Devices and Deployments |
| 2026-11-16 | | | 0.1.15 | The desktop app's Bluetooth reader refuses malformed answers |
| 2026-11-24 | 2.29.0 | | | Plays: what each board played from its Pi (#283; firmware 1.20.1, still draft #322) |
| 2026-11-24 | 2.30.0 | 0.9.2 | 0.1.16 | Raspberry Pi images on the Firmware page (boards need firmware 1.20.0 built with `--pi`, now draft #321, which replaced #279) |
| 2026-11-25 | 2.30.1 | 0.9.3 | 0.1.17 | A canary's time limit; a deployment to several boards goes to a canary first |
| 2026-11-25 | | | | Mac app 0.4.1: Disconnect frees the board's serial port for other programs and the app (#289) |
| 2026-11-25 | 2.30.3 | 0.9.4 | 0.1.18 | Our own Issues under Crashes, stage 1 of our own Memfault (#236); Connect device says the Pi's tracks need firmware 1.20.1 |
| 2026-11-25 | 2.30.4 | | | AWS lets the console make Pi image deployments and golden promotions (their jobs were refused; Make golden on the live console since 2.27.7) |
| 2026-11-26 | 2.31.0 | 0.9.5 | 0.1.19 | Vitals under Monitoring, stage 2 of our own Memfault (#236): crash-free boards, connected time, the newest release, by day, board and version |
| 2026-11-26 | 2.31.1 | | | The customer site redesigned: boards before mixes, health in plain words, a floating tab bar for the iPhone 17 Pro (#122) |
| 2026-11-27 | 2.31.2 | 0.9.6 | 0.1.20 | The nRF5340 DK on ice: the console and the apps know the nRF7002 DK alone, and the "Bluetooth only" board is gone from the pages (#314) |
| 2026-11-28 | | 0.9.7 | | A page of the console or the customer site always comes with its security policy: the iPhone app no longer serves one by its file's own address (`/admin/index.html`, `/index.html`), as Android already did (#333) |
| 2026-11-28 | 2.31.3 | | | Revoking a release also cancels its golden promotions not yet taken (#328); a board's own word on its type comes before its thing's (#326) |
| 2026-11-28 | | 0.9.10 | | Android: with two DKs on the phone's USB cable, every connect asks which board, Board setup's second port included, and another board is busy while one is open (#348); the iPhone app only takes the number. 0.9.8 and 0.9.9 were skipped: the relay (#353) and #342 held them, and both took numbers after 0.9.10; #351's first two commits, on `main`, still say 0.9.8 |
| 2026-11-28 | 2.31.5 | | | The rollout tick cancels, within a minute, any open golden promotion of a revoked release (#347, #344); revoking again answers 200 when it still cancelled something (#346) |
| 2026-11-28 | | | 0.1.21 | Fixes from the bug hunt of the apps (Mac app 0.4.2): with two DKs on a Mac, every connect asks which board, so Board setup reaches only the board the person chose (#332; not yet tried with two DKs plugged in); no page is served without its security policy, as in apps 0.9.7 (#333); the desktop app keeps the pages on screen through console updates (#331) |
| 2026-11-28 | 2.31.7 | | | A golden promotion a board has taken never reads as stopped: the revocation answers `revoke_incomplete`, the tick logs it as unconfirmed and Make golden names the boards (#376, part of #345) |
| 2026-11-28 | | 0.9.13 | | Android: the classic Serial console's STATUS form offers the Bluetooth section, between certs and update, as firmware 1.19.4 lists the sections (#385); the iPhone app only takes the number. 0.9.11 and 0.9.12 were skipped: the pull requests that had them took numbers after 0.9.13 |
| 2026-11-28 | 2.31.8 | | | The Serial page's STATUS offers the bluetooth section, all six of the nRF7002 DK's (#387); the tick warns about a board that had finished a promotion it cancels (#388) |
| 2026-11-29 | 2.31.10 | | | The tick's log names a board that sealed a promotion it cancels as an error, one that only took it as a warning; the repeated-revoke test pinned (#399) |
| 2026-11-29 | 2.31.11 | 0.9.14 | | Pi image package upload is available in apps, restricted to the configured firmware bucket (#421); the desktop app took the same change with no new number |
| 2026-11-29 | 2.31.12 | | | Raspberry Pi OS updates on the Firmware page: signed full packages and deltas, built on demand from uploaded boot and root images (#419) |
| 2026-11-29 | 2.31.15 | 0.9.17 | | Customers claim a board with a one-time code from a release manager, and unclaim it (#433) |
| 2026-11-29 | 2.31.16 | | | A play carries the Mixxx key and its original age, so the customer's mixes keep the order and time played (#427) |
| 2026-11-29 | 2.31.17 | 0.9.18 | | Pair on Devices: the customer scans the board's printed label, and the board's identity is checked over Bluetooth (#439) |
| 2026-11-30 | 2.31.20 | | | The customer site shows only real board and journal data, History holds sessions and transitions, and the laptop camera scans board labels (#443) |
| 2026-11-30 | 2.31.21 | | | Staff use their own sign-in on the customer site; a release manager can claim a registered board while its pairing window is open (#443) |
| 2026-11-30 | 2.31.22 | | | Pi OS releases made on the Pi and sent in parts, with deltas made on demand, and updates with no SSH (#445) |
| 2026-11-30 | 2.31.23 | 0.9.20 (Android 0.9.19) | | The customer site has no demo: the made-up sessions, the Explore demo switch and the sample file are gone, and the mixes show only what a board sent or the customer imported |
| 2026-11-30 | 2.31.24 | | | A journal that still held an import of the earlier versions' sample or demo no longer shows it (#451) |
| 2026-11-30 | 2.31.25 | | | Board firmware and Pi OS look and work alike on the Firmware and Deployments pages: two titled parts, the same upload panel, open list with its search bar, rows, deploy dialog and deployment pages (#449) |
| 2026-11-30 | 2.31.26 | | | A board shows as offline sooner: each board says its time and how long it has been silent, the pages read again when the first board's time runs out, and a board on firmware 1.20.4 counts as offline 13 s after its last light heartbeat (#460) |
| 2026-12-01 | 2.31.29 | | | The customer site's laptop camera reads a board label printed from the console too (#473) |
| 2026-12-01 | 2.31.30 | | | Lists fold open and shut under a heading with their count, and stay as the reader left them (#464, which held 2.31.28) |
| 2026-12-01 | 2.31.31 | | | An open console or customer site takes a new version by itself, once nothing would be lost; in the phone and desktop apps the newer pages the app has show at once, and in the Mac app at its Reload (Command-R) (#462, which held 2.31.27). Live since 2026-12-01 |
| 2026-12-03 | 2.31.32 | | | A public page about Cranium, the pitch deck's story and the engineering report, comes before the sign-in at `/about` on the console and the customer site; Log in leads to the sign-in (#477). Live since 2026-12-03 |
| 2026-12-03 | 2.31.33 | | | The project page is visual first: one idea, one headline and one moving picture a screen, in CSS only, with the engineering as measured numbers and the full documents a link away (#478) |
| 2026-12-05 | 2.31.34 | | | The project page leads with pictures: screenshots of the console, the customer site and the apps, drawings of the hardware and an over-the-air update, in under 600 words (#483) |

The console's 2.18.0 to 2.28.0 and 2.31.0 to 2.31.3 are tagged `console-v<version>`, except 2.25.7 and 2.27.4, which
have no tag (2.26.x, 2.27.1 to 2.27.3, 2.30.2, 2.31.4, 2.31.6 and 2.31.9 have no entry, nor have 2.31.27 and 2.31.28,
which #462 and #464 held and which were never released; 2.29.x and 2.30.x have no tags). From 2.31.3 a tag marks each
prod deploy: `console-v2.31.11`, `.14`, `.18`, `.21`, `.22`, `.25`, `.26`, `.31` and `.32`, the last on 2026-12-03; the
versions between them went live inside the next deploy and have no tag of their own. The apps' 0.8.17 to 0.8.20, 0.8.22
and 0.9.2 to 0.9.20, and the desktop app's 0.1.1 to 0.1.21 have no tags (the app tags are `ios-v0.8.21`, `ios-v0.9.0`,
`ios-v0.9.1` and the same for Android).

## On ice

A board type put aside leaves `main`, and a branch keeps it ready to come back.

| What | Since | Its way back | The last `main` with it |
| --- | --- | --- | --- |
| The nRF5340 DK (`nrf5340dk`, Bluetooth only): its board files, `CONFIG_APP_BT_ONLY` and `src/bt_only/`, `build.sh --board nrf5340dk`, the tools' and the console's board type and words, Board setup's path, its tests and the local CI job `firmware-nrf5340dk` | 2026-11-27 (#314) | None open: the pull request that reverted the removal (#319) was closed unmerged on 2026-11-29 | Tag `archive/nrf5340dk` |

What the nRF7002 DK uses stays on `main`: Bluetooth update (SMP), offline Bluetooth mode and the board's own passkey
(`CONFIG_APP_BT_STATIC_PASSKEY`, `BT_PASSKEY`), and the image's board-type and layout TLVs (`0xA1`, `0xA2`) with every
check of them. `.github/workflows/ci.yml` keeps its "nRF5340 DK" configuration and its `test_bt_only_check.py` line,
since `.github/` is never edited; local CI skips both.

The project ended with the board still on ice. To bring it back, revert #314's commits on a branch from `main`; the
tag holds the last `main` that had it.

## Making a version

1. Change the code, and bump the version in its file. Firmware: `scripts/firmware/build.sh` takes the next unused one by itself.
2. Add the entry at the top of its changelog. The first paragraph is what people see, at most 440 characters.
3. Commit both with the change, in a pull request to `main`. Merging does not deploy: the console goes live at the next
   prod deploy, when `prod` moves to that commit ([`docs/release-flow.md`](release-flow.md)). Only the owner starts a
   prod deploy, after approving its deploy package. The tag then goes on the deployed `prod` commit, with the package's
   summary as its message: `git tag -a console-v2.1.1 -F <a file with the deploy package's summary>`, then
   `git push origin console-v2.1.1`. Tags are only ever added, never moved or deleted, and a tag deploys nothing.
4. For a GitHub Release, `scripts/release/notes.sh <from> <to> <area>` writes the notes from the commits between two tags.

Every version listed in a changelog with a commit should have its tag; most of the apps' 0.8.9 to 0.8.22 and their 0.9.2
to 0.9.20, and the desktop app's 0.1.1 to 0.1.21 have none, and nor has the Mac app. The firmware's 1.14.1, 1.14.2,
1.14.6, 1.15.0, 1.18.0, 1.19.2 and 1.19.3 are tagged; no firmware after 1.19.3 is.

**Console tags mark deploys.** A `console-v<version>` tag goes on the `prod` commit that was deployed, with the deploy
package's summary as its message ([`release-flow.md`](release-flow.md)); it deploys nothing. The Deploy console workflow,
off now, would still start on one as it stands, which is why it has to lose that start before it is turned on again
([`docs/ci.md`](ci.md#deploying-the-console-from-github-actions)). The console's tags are `console-v2.4.3` and before,
`console-v2.11.0`, and `console-v2.12.0` onward made by Actions (2.13.1 has none). The versions in between, 2.4.4 to
2.10.x, have no tag and get none afterwards: with the workflow's tag start back, pushing one would redeploy that old version
over the current console.
Their commits are in the changelog.

A few early firmware numbers (1.0.1, 1.0.2, 1.1.6, 1.7.3,
1.7.5, 1.7.6) were earlier code built under a newer number and have no commit of their own, so no tag.

The console's versions before 1.9.1, and the apps' before 0.4.0, were given afterwards from the history.

The console's 2.0.0 (the customer site) broke the rule: it should have been 1.11.0. Its tag stays, because tags are
never moved, so the console goes on from 2.x (2.0.1, 2.1.0, ...) under the same rule.

## How the console shows them

`cloud/deploy.sh` writes `versions.json` while it packages the stack (`cloud/web/build-versions.mjs`), beside
`history.json`, in two places that git ignores: the site's assets and the API's code. It holds the console's version
from `cloud/VERSION`, the commit and whether the files matched it, and every entry of the four changelogs, newest
first, each its version and first paragraph (and its commit and date where the entry names them). So:

- **The console's version** is at the foot of every page, "Console 2.31.3 · <commit>", from `GET /api/me`, which says
  `console: { version, commit }`. The phone apps read it there too.
- **What's new**, on the History page, lists the console's versions with their notes, the deployed one marked.
- **Release notes** (Developer, `#/release-notes`, and `#/release-notes/<product>` for one tab: `console`, `firmware`,
  `iphone`, `android`, `desktop` or `mac`) has every version of every product in full, newest first: its date, its
  first paragraph with the rest under More, its release tag and commit, and for the firmware the boards and the flash
  and RAM its entry names. The current version is the console in use, or the newest with a tag; an untagged version
  newer than that is "Not released yet". It reads `release-notes.json`, which the same script writes beside
  `versions.json` (`--notes`) from the seven changelogs (the desktop app's two and the Mac app's too) and the
  repository's tags. Only that page fetches it, and the API does not get it. The foot's version number and its
  Release notes link lead there; in an app, the link opens that app's tab.
- **The iPhone app** on the Apps page is the newest version published as an IPA, with its note (below). Before any is
  published, the page has the version and note of the newest entry in `apps/ios/CHANGELOG.md`, as deployed.

A checkout that was never deployed has no `versions.json`: the foot says the version is not known, and What's new
points to `cloud/CHANGELOG.md`. The local preview (`cloud/dev/preview.mjs`) makes it from the checkout.

So a new console version shows once it is deployed: bump `cloud/VERSION`, add its entry, commit, merge to `main`, then do a prod deploy ([`docs/release-flow.md`](release-flow.md)) and push the tag `console-v<version>` on that `prod` commit. While Actions is off, the prod deploy is `cloud/deploy.sh` on a laptop.

## Publishing an Android version

`apps/android/build-release.sh` builds the signed APK, `apps/dist/cranium-android-<version>.apk`, and publishes it on
the console's Apps page with your API token (`apps/android/publish.sh`; `--no-publish` to skip). The note is the first
paragraph of the version's entry in `apps/android/CHANGELOG.md`, so write the entry before the build. The console takes
a version once and only upward, by `craniumVersionName` and by `craniumVersionCode`; publishing the same APK again is
fine, other bytes under a published version are refused. To publish an APK built earlier, give its `versionCode`:
`apps/android/publish.sh apps/dist/cranium-android-0.4.0.apk --version-code 4`. How it goes, step by step:
[`docs/mobile-apps.md`](mobile-apps.md#the-apps-page).

## Publishing an iPhone version

`apps/ios/scripts/build-ipa.sh` builds the unsigned IPA, `apps/dist/cranium-ios-<version>.ipa`, and
`apps/ios/scripts/publish.sh` publishes it on the console with your API token (`build-ipa.sh --publish` does both),
where every member's SideStore source lists it. The note is the first paragraph of the version's entry in
`apps/ios/CHANGELOG.md`; the build is `CURRENT_PROJECT_VERSION`, read from the IPA's own Info.plist. The console takes
a version once and only upward, by `MARKETING_VERSION` and by `CURRENT_PROJECT_VERSION`, so raise both. How it goes:
[`docs/mobile-apps.md`](mobile-apps.md#updates-on-every-phone).

## Releasing from anywhere

While GitHub Actions is off nothing here runs, and before Release the apps is turned on again its tag start has to go
([`release-flow.md`](release-flow.md#open-for-the-owner-to-decide)). As it stands, a tag does it all:
`.github/workflows/release-apps.yml` builds and publishes the app the tag names, on GitHub Actions,
once the commit has the new version and its changelog entry. Release builds come from `prod`, so the tag goes on a
`prod` commit whose console is deployed ([`release-flow.md`](release-flow.md#the-apps)). Push the tag from any clone,
or make it on GitHub's website (Releases > Draft a new release > Choose a tag > Create new tag on publish), or run the
workflow again from Actions > Release the apps > Run workflow. With `notes` set to a file that holds the entry's first
paragraph (`-F` takes it as it is, where backticks inside `-m "..."` would run as commands):

```sh
git tag -a android-v0.7.3 -F "${notes:?}" refs/remotes/origin/prod && git push origin android-v0.7.3
git tag -a ios-v0.7.3 -F "${notes:?}" refs/remotes/origin/prod && git push origin ios-v0.7.3
```

`apps/release.sh <version>` does the same for both apps, the version numbers and the commit included
([`apps/README.md`](../apps/README.md#release-a-new-version-team)), but on `main`: it commits the version numbers there
and tags that commit, so until it follows the release flow, bump the versions in a pull request and tag the `prod`
commit by hand. The workflow released both apps' 0.7.1 and 0.7.2, and
the iPhone app's 0.7.0, this way ([`docs/ci.md`](ci.md#releasing-the-apps)), and it refuses a tag that is not the version in the app's files. It needs
four repository secrets, all set now. The owner sets them from a clone (each read from standard input, none echoed;
[`docs/ci.md`](ci.md#releasing-the-apps) has what each holds and what they risk):

```sh
REPO=ese5180/f26-t07-the-cranium
base64 -i ~/.cranium/android/cranium-release.jks | gh secret set ANDROID_KEYSTORE_BASE64 --repo "$REPO"
gh secret set ANDROID_KEYSTORE_PROPERTIES --repo "$REPO" < ~/.cranium/android/keystore.properties
gh secret set CRANIUM_CONFIG_JSON --repo "$REPO" < apps/config/cranium.json
gh secret set CRANIUM_CONSOLE_TOKEN --repo "$REPO" < ~/.cranium/console-token
```

The token is a release manager's and lasts at most 90 days: set `CRANIUM_CONSOLE_TOKEN` again with a new one before it
runs out.
