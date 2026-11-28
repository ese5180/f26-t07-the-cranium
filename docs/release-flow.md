# Release flow: `main` and `prod`

Two long-lived branches:

| Branch | What it holds | How it moves |
| --- | --- | --- |
| `main` | Reviewed work: every pull request that was reviewed "OK to merge" with `local-ci` green, rebase-merged | A merged pull request, never a direct push |
| `prod` | What is live: the console, the customer site, the API and AWS stack, and the firmware and app releases | Only fast-forward to a commit of `main`, at a prod deploy |

So `main` can run ahead of what is live, and a merge no longer means a deploy. `prod` is always a commit of `main`
(or the same commit), so it never has work of its own: no commit is made on `prod`, nothing is merged into it, and it is
never force-pushed. Nothing deploys from `main`, by a merge or by a tag.

## A prod deploy

Every now and then, or when a fix has to go live, move `prod` to a reviewed commit of `main` and deploy it. The steps
work every time, the first and every later one, from a clone of the repository.

**1. Check first; `prod` does not move yet.**

```sh
git fetch origin
commit=$(git rev-parse origin/main)       # or an older reviewed commit of main, to stop short of the newest
git merge-base --is-ancestor origin/prod "$commit" && echo "prod can move there"
git worktree prune                        # forgets a ../cranium-prod that was deleted by hand
git worktree add --detach ../cranium-prod "$commit" 2>/dev/null ||                         # made the first time,
  { git -C ../cranium-prod fetch -q origin && git -C ../cranium-prod switch --detach "$commit"; }  # reused after that
cd ../cranium-prod
git status --porcelain -- cloud firmware/keys   # prints nothing
echo "console $(cat cloud/VERSION); newest tag $(git ls-remote --tags --refs --sort=-v:refname origin 'console-v*' | head -1 | sed 's#.*/##')"
(cd cloud/api && node --test) && (cd cloud/web && node --test)   # the tests cloud/deploy.sh runs first
AWS_PROFILE=cranium aws sts get-caller-identity > /dev/null && echo "signed in"
```

Go on only when every line said yes: `prod` can move there, nothing is printed for `cloud/` and `firmware/keys/`, the
console's version is newer than the newest tag, the tests pass and the sign-in works. `../cranium-prod` can also be a
separate clone instead of a worktree; the same two lines move it. Any other checkout works too, detached at `$commit`
and clean.

**2. Then move `prod`, deploy and tag**, in `../cranium-prod`:

```sh
git push origin "$commit:prod"            # prod moves only now; refused unless it is a fast-forward
AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/deploy.sh
AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/smoke.sh
git tag -a "console-v$(cat cloud/VERSION)" -m "<the first paragraph of its changelog entry>"
git push origin "console-v$(cat cloud/VERSION)"
```

- `prod` moves after every check that can be made on the commit before it, and right before `cloud/deploy.sh`, which
  needs the commit to be on `prod` already.
- The push to `prod` is refused unless it is a fast-forward. A fast-forward could still bring a commit that is not on
  `main` (a branch made from `prod`'s tip), so `cloud/deploy.sh` also checks that the commit is on `main`.
- `cloud/deploy.sh` checks that the commit checked out is on `prod` (its tip, or an older commit of it to roll back)
  and on `main`, with `cloud/` and `firmware/keys/` as committed: a changed or an untracked file there stops it, an
  ignored one (`cloud/.deploy/`, the generated JSON) does not. It deploys nothing otherwise. A copy with no git (an
  unpacked archive) cannot be checked and deploys with a warning. `CRANIUM_DEPLOY_ANY_COMMIT=1` skips the check, for an
  emergency the owner asked for.
- The `console-v<version>` tag goes on the `prod` commit that was deployed. Tags are only added, never moved.
- Only tag a version that is newer than the last deployed one. Where the Deploy console workflow is on (it is off now,
  [`docs/ci.md`](ci.md)), the tag push is itself a deploy, so the steps above would deploy the same commit twice: there,
  push the tag on the `prod` commit instead of running `cloud/deploy.sh`, then run `cloud/smoke.sh` once its run is done.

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

Deploy an older commit of `prod` (`git switch --detach <older prod commit>`, then `cloud/deploy.sh`), or fix forward
on `main` and do a prod deploy. `prod` itself is not moved back, so until the fix goes out its tip is newer than what is
live. The same holds when a deploy fails after `prod` was moved: fix forward.

## Open, for the owner to decide

- **Protecting `prod` on GitHub.** The fast-forward rule is git's, on the client: `prod` has no branch protection or
  ruleset on GitHub, so a force push or a delete would go through. A ruleset on `prod` that blocks force pushes and
  deletion (free on a public repository) would hold it on the server as well. It is a repository setting, so the owner
  decides it; until then, `cloud/deploy.sh`'s check is what refuses a commit that is not on `main`.
- **The Deploy console workflow.** GitHub Actions is off ([`docs/ci.md`](ci.md)). If the workflow is ever turned on
  again, it must run on `prod`: a `console-v*` tag on a `prod` commit, or Run workflow on `prod`. Its role trusts only
  `main` and `console-v*` tags (`cloud/infra/github-deploy.yaml`), so Run workflow on `prod` also needs `refs/heads/prod`
  in that trust and the stack updated. A change under `.github/` and to the role both need the owner's approval.

## Where it started

`prod` was created on 2026-11-28 at `16c5ffb2`, the commit console 2.31.2 was deployed from (`console-v2.31.2`).
