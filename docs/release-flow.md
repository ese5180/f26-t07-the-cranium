# Release flow: `main` and `prod`

Two long-lived branches:

| Branch | What it holds | How it moves |
| --- | --- | --- |
| `main` | Reviewed work: every pull request that was reviewed, with `local-ci` green, rebase-merged | A merged pull request, never a direct push |
| `prod` | What is live: the console, the customer site, the API and AWS stack, and the firmware and app releases | Only fast-forward to a commit of `main`, at a prod deploy |

So `main` can run ahead of what is live, and a merge no longer means a deploy. `prod` is always a commit of `main`
(or the same commit), so it never has work of its own: no commit is made on `prod`, nothing is merged into it, and it is
never force-pushed. Nothing deploys from `main`, by a merge or by a tag.

## Who starts a prod deploy

Only the owner. A prod deploy happens when the owner starts one, and at no other time: nothing deploys on a merge, a
tag, a schedule or overnight.

Testing happens on `main`, never by deploying: the local tests, local CI (`scripts/ci/local-ci.sh`, which sets the
`local-ci` status) and the dev preview (`cloud/dev/preview.mjs`). A deploy is not a way to try a change.

## The deploy package

Every prod deploy first gets a deploy package, which the owner reviews and approves before `prod` moves. It lists:

- **What goes live:** each pull request between `prod` and the new commit, with its review verdict and its `local-ci`
  result.
- **Versions:** the version changes, each with its changelog entry.
- **The cloud stack:** what changes in AWS, in plain words, IAM and permissions first, then the rest of
  `cloud/infra/` and the parameters `cloud/deploy.sh` passes.
- **What is not included:** work on `main` after the chosen commit, open pull requests, and what goes out another way,
  such as firmware, which is deployed to boards from the console's Firmware page.
- **Checks, risks and rollback:** the results of step 1 below and of `local-ci` on the commit itself (a rebase-merge
  gives it ids that no pull request's run saw), what could go wrong, and how to go back.

The package's summary is the message of the `console-v<version>` tag, so the tag says what went live. The tag is
public, so the summary names no account, address, endpoint or bucket.

## A prod deploy

Once the owner has started one, the steps work every time, the first and every later one, from a clone of the
repository.

**1. Check first and write the deploy package; `prod` does not move yet.**

```sh
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null/none GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false &&
  unset GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS &&
  git fetch origin +refs/heads/main:refs/remotes/origin/main +refs/heads/prod:refs/remotes/origin/prod &&
  commit=$(git rev-parse --verify "refs/remotes/origin/main^{commit}") &&
  git merge-base --is-ancestor "$commit" refs/remotes/origin/main && git merge-base --is-ancestor refs/remotes/origin/prod "$commit" &&
  git ls-remote --get-url origin | grep -Eqx '(git@github\.com:|https://github\.com/)ese5180/f26-t07-the-cranium(\.git)?' &&
  git remote get-url --push origin | grep -Eqx '(git@github\.com:|https://github\.com/)ese5180/f26-t07-the-cranium(\.git)?' &&
  echo "$commit is on main, and prod can move to it" &&
  git worktree prune &&
  { git worktree add --detach ../cranium-prod "$commit" 2>/dev/null ||
    { git -C ../cranium-prod fetch -q origin && git -C ../cranium-prod switch --detach "$commit"; }; } &&
  cd ../cranium-prod && [ "$(git rev-parse HEAD)" = "$commit" ] && echo "../cranium-prod is at it" &&
  [ "$(git config --bool core.sparseCheckout)" != true ] &&
  [ -z "$(git -c core.fsmonitor=false -c core.checkStat=default -c core.trustctime=true status --porcelain --untracked-files=all -- cloud firmware/keys '*CHANGELOG*.md')" ] &&
  [ -z "$(git ls-files -v -- cloud firmware/keys '*CHANGELOG*.md' | grep '^[a-zS]')" ] &&
  [ -z "$(LC_ALL=C comm -3 <(git ls-tree -r --format='%(objectmode) %(objectname) %(path)' HEAD | LC_ALL=C sort) <(git ls-files --format='%(objectmode) %(objectname) %(path)' | LC_ALL=C sort) | grep -E ' "?(cloud/|firmware/keys/)|CHANGELOG.*\.md"?$')" ] &&
  [ -z "$(git ls-files --others --ignored --exclude-standard --directory -- cloud | grep -Ev '^cloud/(\.deploy/|api/src/versions\.json|web/src/site/assets/(history|versions|release-notes)\.json)$')" ] &&
  echo "cloud/, firmware/keys/ and the changelogs are clean" &&
  echo "console $(cat cloud/VERSION); newest tag $(git ls-remote --tags --refs --sort=-v:refname origin 'console-v*' | head -1 | sed 's#.*/##')" &&
  (cd cloud/api && node --test) && (cd cloud/web && node --test) && echo "the tests pass" &&
  AWS_PROFILE=cranium aws sts get-caller-identity > /dev/null && echo "signed in"
```

The lines are joined, so the first one that fails stops the rest, and what was printed last shows how far it got. All
of it has to pass, and the console's version has to be newer than the newest tag. The block has no comments, so it
pastes the same into bash and into any zsh, which takes a `#` after a command for a word unless `interactivecomments`
is set.

- To stop short of the newest commit of `main`, put an older commit of `main` in place of
  `refs/remotes/origin/main` on the fourth line only (the fifth line checks it against `main`): its id on `main`, not
  a pull request's head, since a rebase-merge gives the commits new ids. The block stops when it is not on `main`.
- `refs/remotes/origin/main` and `refs/remotes/origin/prod` are the full names of what was fetched. git reads a short
  `origin/main` as a branch or a tag of that name before the remote one, so a local branch `origin/main` could put a
  commit that is not on `main` into the package.
- The first line has git ignore replace refs and grafts. `git replace --graft` (or `.git/info/grafts`) can give
  `main`'s tip a parent it does not have, so that a commit on neither branch passes both checks, and step 3 would push
  it to `prod`. `/dev/null/none` is a grafts file that cannot exist, as `/dev/null` is no folder (with `/dev/null`
  itself, git prints a hint at every command). Step 3 starts with the same line. The second line drops the variables
  that change what a pathspec matches: with `GIT_LITERAL_PATHSPECS=1`, say, `'*CHANGELOG*.md'` matches no changelog
  in a folder, and the clean check would pass an edited one. The third line fetches `main` and `prod` by name into the
  refs the checks read, as `cloud/deploy.sh` does: with a plain `git fetch origin`, a `remote.origin.fetch` in the
  clone's config can fill `refs/remotes/origin/main` from another branch, and step 3 would push that branch's tip to
  `prod`. Step 3 fetches `main` the same way. The first line also turns off hooks and an fsmonitor, as
  `cloud/deploy.sh` does: each runs a command that is in no commit, and `core.hooksPath` can name a folder no check
  looks at (a main clone's own `.githooks/`, or `.githooks/` in this checkout, which is outside `cloud/`), where a
  `pre-push` could change the template `cloud/deploy.sh` hands CloudFormation after its last check. The shell keeps
  them, so do other work, such as a `git commit`, in another shell. The two lines after the fifth stop unless
  `origin` fetches from and pushes to the repository on GitHub: a `remote.origin.url`, `pushurl` or `url.*.insteadOf`
  in the clone's config would read `main` and `prod` from a copy where an unreviewed commit is the tip of both. Step 3
  has the same lines.
- The clean check stops on a changed or untracked file in `cloud/`, `firmware/keys/` or a changelog (the console's
  notes and the apps the console offers are made from the changelogs as they are in the checkout), on a file git was
  told not to look at (`git update-index --assume-unchanged` or `--skip-worktree`, which `git status` does not show),
  on a sparse checkout, and on an ignored file in `cloud/` other than `cloud/.deploy/` and the JSON `cloud/deploy.sh`
  writes: the tests run every test file `node --test` finds, and the root `.gitignore` hides any `build/` folder. A
  reused `../cranium-prod` keeps such marks from one deploy to the next. The `-c` options
  have `git status` look at each file itself, whatever an fsmonitor or `core.checkStat` in the clone's config says;
  `cloud/deploy.sh` compares the bytes as well, which a clean filter cannot hide. `git status` compares the index with
  the commit through the index's cache-tree, and an index whose saved cache-tree was put back after a `git add` hides
  that staged change from it (and from `git diff --cached`, and `git reset --hard` keeps it), so the line after the
  `ls-files -v` one compares each entry of the index with the commit's.
- `git worktree prune` forgets a `../cranium-prod` that was deleted by hand. The two lines after it make the worktree
  the first time and move it after that. `../cranium-prod` can also be a separate clone instead of a worktree: the same
  two lines move it. Any other checkout works too, detached at `$commit` and clean, as long as its `origin` is the
  repository on GitHub. In a clone of your main clone, step 3 would push `prod` and the tag to that main clone (once it
  has a `prod` branch, which `git switch prod` makes), `cloud/deploy.sh` would refuse it, as its `origin` is not GitHub's, and GitHub's `prod`
  would stay behind what is live.
- The tests are the ones `cloud/deploy.sh` runs first.
- The results go into the deploy package, with `$commit`.

**2. The owner reviews the deploy package and approves it.** Until then, `prod` does not move.

**3. Then move `prod`, deploy and tag**, in `../cranium-prod`:

```sh
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null/none GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false &&
  commit=$(git rev-parse --verify "${commit:?set commit to the commit in the package first}^{commit}") &&
  [ -s "${summary:?set summary to the file that holds the summary of the package first}" ] &&
  [ "$(git rev-parse HEAD)" = "$commit" ] &&
  git ls-remote --get-url origin | grep -Eqx '(git@github\.com:|https://github\.com/)ese5180/f26-t07-the-cranium(\.git)?' &&
  git remote get-url --push origin | grep -Eqx '(git@github\.com:|https://github\.com/)ese5180/f26-t07-the-cranium(\.git)?' &&
  git fetch -q origin +refs/heads/main:refs/remotes/origin/main &&
  git merge-base --is-ancestor "$commit" refs/remotes/origin/main &&
  git push origin "${commit}:refs/heads/prod" &&
  AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/deploy.sh &&
  AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/smoke.sh &&
  git tag -a "console-v$(cat cloud/VERSION)" -F "$summary" &&
  git push origin "console-v$(cat cloud/VERSION)"
```

In a new shell, set `commit` to the package's commit first (`commit=<the commit in the package>`), and `summary` to a
file outside the checkout that holds the package's summary (`summary=<that file>`). The tag takes the summary from the
file as it is, so nothing in it runs or expands, as backticks and `$` would inside `-m "..."`. The block stops before
`prod` moves when either is not set, or when `commit` does not name a commit, is not what is checked out, or is not on
`main`: an empty `commit` would otherwise make the push `git push origin :refs/heads/prod`, which deletes `prod`, and a
commit that is not on `main` would leave `prod` where only a force push takes it back. The lines are joined, so the tag
is made only after a good deploy and smoke test. When `cloud/deploy.sh` or `cloud/smoke.sh` fails, nothing is tagged
and `prod` has already moved: see [Rolling back](#rolling-back).

- `prod` moves after the approval and after every check that can be made on the commit before it, and right before
  `cloud/deploy.sh`, which needs the commit to be on `prod` already.
- The push to `prod` is refused unless it is a fast-forward. A fast-forward could still bring a commit that is not on
  `main` (a branch made from `prod`'s tip), so the block checks that the commit is on `main` before it pushes, and
  `cloud/deploy.sh` checks it again. The push names `refs/heads/prod` in full, as a `prod` tag would make the short
  name match two refs and the push fail after the approval, and `${commit}` keeps its braces, as zsh reads
  `$commit:r...` as `$commit` with its `:r` modifier.
- `cloud/deploy.sh` checks that `origin`, fetching and pushing, is the repository on GitHub by one of its three URLs
  (`ORIGIN_URLS`), after `url.*.insteadOf` and `pushurl`, as a clone of another repository would have prod and main
  read from, or prod pushed to, somewhere an unreviewed commit is on both. It also checks that the commit checked out is on `prod` (its tip, or an older commit of it to roll back)
  and on `main`, with `cloud/`, `firmware/keys/` and the changelogs as committed: a changed or an untracked file there
  stops it, even with git set to hide untracked files, and so does a file git was told not to look at
  (`--assume-unchanged` or `--skip-worktree`), a sparse checkout, a file whose bytes are not the commit's though
  `git status` says nothing (an fsmonitor, `core.checkStat`, a clean filter, or an index whose cache-tree hides a
  staged change), and an ignored file anywhere in `cloud/` (the tests run every test file `node --test` finds), apart
  from `cloud/.deploy/` and the JSON it writes itself, which it removes first. It leaves out git's environment
  (`GIT_DIR`, `GIT_CONFIG_COUNT`, `GIT_NOGLOB_PATHSPECS`), replace refs and grafts, stops when config puts the work
  tree in another folder (`core.worktree`), and checks again after the tests, before its first deploy (the bootstrap
  stack), and right before and after it packages, so a checkout that was switched or edited while the tests ran stops
  it too. It deploys nothing otherwise. A copy with no git (an unpacked archive) cannot be checked and deploys with a
  warning; a `.git` that is not a checkout of its own
  stops it. `CRANIUM_DEPLOY_ANY_COMMIT=1` skips the check, for an emergency the owner asked for; the deployment then
  records its tree as `dirty` when what is packaged, the keys, `cloud/VERSION` or a changelog differ from the commit.
  A commit from before this check (a branch older than it) runs its own `cloud/deploy.sh`, which has none.
- The `console-v<version>` tag goes on the `prod` commit that was deployed, with the package's summary as its message.
  Tags are only added, never moved. Only tag a version that is newer than the last deployed one.
- A tag deploys nothing while GitHub Actions stays off ([`docs/ci.md`](ci.md)). The Deploy console workflow, which as it
  stands starts on a `console-v*` tag, and Release the apps, which starts on the apps' tags, have to lose that start
  before either is turned on again (below); GitHub lets anyone with write access turn a workflow back on.

## Firmware

`scripts/firmware/build.sh` still uploads every release build to the console's Firmware page, and a board gets one only
when someone deploys it there. Releases for the fleet are built from a checkout of `prod`. A build from any other commit
uploads with a note that it is not on `prod`, for a test on one board: on the terminal, and in the release's notes on
the Firmware page, where Deploy is pressed.

## The apps

Release builds of the iPhone, Android, Mac and desktop apps come from `prod` as well: tag a commit of `prod`, once its
console is deployed, so the pages built into an app are never newer than what the console serves
([`docs/mobile-apps.md`](mobile-apps.md)). The version bump itself goes to `main` in a pull request, like any change.
`apps/release.sh` still makes its own commit on `main` and tags that one, so until it follows this flow, tag the `prod`
commit by hand ([`docs/versions.md`](versions.md#releasing-from-anywhere)).

## Rolling back

A rollback is a prod deploy too: the owner starts it, and its package names the commit it goes back to. Deploy an older
commit of `prod` (`git switch --detach <older prod commit>`, then `cloud/deploy.sh`), or fix forward on `main` and do a
prod deploy. `prod` itself is not moved back, so until the fix goes out its tip is newer than what is live. The same
holds when a deploy fails after `prod` was moved: fix forward.

## Outside the flow

`cloud/trail.sh` deploys the `cranium-trail` stack, the account's record of what is done in it
([cloud/README.md](../cloud/README.md#an-account-record)), from any checkout, with no `prod` check. It holds no console
code and nothing a board or a customer sees, so it is not part of a prod deploy; the owner runs it to set up or change
the record.

## Open, for the owner to decide

These were left to the owner. None was decided before the project ended on 2026-12-01, so each stays as described. The
last prod deploy, console 2.31.32 (`d5cd8e9d`, tag `console-v2.31.32`, 2026-12-03), was made on the owner's own permission, by the same steps (fast-forward, deploy, smoke test, tag); the one before, console 2.31.31 (`74107ba5`, 2026-12-01), followed the flow above.

- **Protecting `prod` on GitHub: not done.** The fast-forward rule is git's, on the client: `prod` has no branch
  protection or ruleset on GitHub (the repository has no rulesets), so a force push or a delete would go through. A
  ruleset on `prod` that blocks force pushes and deletion (free on a public repository) would hold it on the server as
  well. It is a repository setting that needs an organization admin. The checks in step 3 and in `cloud/deploy.sh` are
  what refuse a commit that is not on `main`.
- **The Deploy console workflow: unchanged, and off.** GitHub Actions is off ([`docs/ci.md`](ci.md)), and the workflow
  still starts on a `console-v*` tag push. Every prod deploy, the last included, was made from a laptop with
  `cloud/deploy.sh`. If the workflow is ever turned on again, it has to follow the rules above: no start on a tag push or
  a merge, only a run on `prod` that the owner starts after approving the package. That means removing its tag start
  under `.github/`, and adding `refs/heads/prod` to its role's trust (`cloud/infra/github-deploy.yaml`, which trusts
  only `main` and `console-v*` tags) with the stack updated. Both need the owner's approval.
- **The Release the apps workflow: unchanged, and off.** As it stands, it starts on an `ios-v*`, `android-v*`,
  `desktop-windows-v*` or `desktop-linux-v*` tag and publishes that app on the console's Apps page, where every device
  takes it. Before it is turned on again it needs the same change as Deploy console: no start on a tag, only a run the
  owner starts. That is a `.github/` change, for the owner to approve.

## Where it started

This is history. `prod` was created on 2026-11-28 at `16c5ffb2`, the commit console 2.31.2 was deployed from
(`console-v2.31.2`). The console 2.31.3 deploy of the same day moved it to `021d2209` (`console-v2.31.3`). It has
moved only by fast-forward since: its last deploy, on 2026-12-03, is console 2.31.32 at `d5cd8e9d`.
