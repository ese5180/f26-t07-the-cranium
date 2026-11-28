# Release flow: `main` and `prod`

Two long-lived branches:

| Branch | What it holds | How it moves |
| --- | --- | --- |
| `main` | Reviewed work: every pull request that was reviewed "OK to merge" with `local-ci` green, rebase-merged | A merged pull request, never a direct push |
| `prod` | What is live: the console, the customer site, the API and AWS stack, and the firmware releases the fleet gets | Only fast-forward to a commit of `main`, at a prod deploy |

So `main` can run ahead of what is live, and a merge no longer means a deploy. `prod` is always a commit of `main`
(or the same commit), so it never has work of its own: no commit is made on `prod`, nothing is merged into it, and it is
never force-pushed.

## A prod deploy

Every now and then, or when a fix has to go live, move `prod` to a reviewed commit of `main` and deploy it:

```sh
git fetch origin
git push origin origin/main:prod            # or <commit of main>:prod, to stop short of the newest
git worktree add ../cranium-prod origin/prod  # a clean checkout of prod (or git switch --detach origin/prod)
cd ../cranium-prod
AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/deploy.sh
AWS_PROFILE=cranium AWS_REGION=us-east-1 cloud/smoke.sh
git tag -a console-v$(cat cloud/VERSION) -m "<the first paragraph of its changelog entry>"
git push origin console-v$(cat cloud/VERSION)
```

- The push to `prod` is refused unless it is a fast-forward, so `prod` can only move forward along `main`.
- `cloud/deploy.sh` checks that the commit checked out is on `prod` (its tip, or an older commit of it to roll back),
  with `cloud/` as committed, and deploys nothing otherwise. `CRANIUM_DEPLOY_ANY_COMMIT=1` skips the check, for an
  emergency the owner asked for.
- The `console-v<version>` tag goes on the `prod` commit that was deployed. Tags are only added, never moved.
- Only tag a version that is newer than the last deployed one: a tag push starts a deploy where Actions is on.

## Firmware

`scripts/firmware/build.sh` still uploads every release build to the console's Firmware page, and a board gets one only
when someone deploys it there. Releases for the fleet are built from a checkout of `prod`. A build from any other commit
uploads with a note that it is not on `prod`, for a test on one board.

## Rolling back

Deploy an older commit of `prod` (`git switch --detach <older prod commit>`, then `cloud/deploy.sh`), or fix forward
on `main` and do a prod deploy. `prod` itself is not moved back.

## Where it started

`prod` was created on 2026-11-28 at `16c5ffb2`, the commit console 2.31.2 was deployed from (`console-v2.31.2`).
