// Tests for the shell scripts, with a stand-in for the AWS CLI first on the PATH: nothing
// here reaches AWS, and every call the scripts make is written down and looked at.
// A script's functions are run by loading it without its last line, which starts it.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { apiEvent, createTestConsole } from './fake-aws.mjs';

const CLOUD = fileURLToPath(new URL('../../', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'cranium-scripts-'));
after(() => rmSync(work, { recursive: true, force: true }));

// Answers from environment variables. STUB_FAIL names a call that fails.
const STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_LOG"
if [ -n "\${STUB_FAIL:-}" ]; then
  case "$*" in
    *"$STUB_FAIL"*) echo "stand-in failure" >&2; exit 254 ;;
  esac
fi
case "$*" in
  --version) echo "aws-cli/2.31.0" ;;
  "sts get-caller-identity"*) echo 123456789012 ;;
  *"--stack-name cranium-trail"*"StackStatus"*)
    if [ -n "\${STUB_TRAIL_STACK:-}" ]; then echo "$STUB_TRAIL_STACK"; else
      echo "Stack with id cranium-trail does not exist" >&2; exit 254; fi ;;
  "cloudformation describe-stacks"*) echo stand-in-output ;;
  "cloudtrail describe-trails"*) printf '%s\\n' "\${STUB_TRAILS:-}" ;;
  "cloudtrail get-trail-status"*) echo True ;;
  "cloudtrail get-trail "*) printf 'True\\tTrue\\n' ;;
  *"admin-get-user"*"--query UserStatus"*)
    if [ "\${STUB_STATUS:-CONFIRMED}" = NONE ]; then
      echo "An error occurred (UserNotFoundException)" >&2; exit 254; fi
    echo "\${STUB_STATUS:-CONFIRMED}" ;;
  *"admin-get-user"*"--query Enabled"*) echo "\${STUB_ENABLED:-True}" ;;
  *"admin-list-groups-for-user"*) echo "\${STUB_GROUPS:-}" ;;
  *"list-users-in-group"*) echo "" ;;
  *"cognito-idp list-users"*) printf 'sub-1\\tsomeone@example.org\\tCONFIRMED\\tTrue\\n' ;;
  *"dynamodb describe-table"*)
    if [ "\${STUB_TABLE:-False}" = GONE ]; then
      echo "An error occurred (ResourceNotFoundException)" >&2; exit 254; fi
    echo "\${STUB_TABLE:-False}" ;;
  *"secretsmanager describe-secret"*) printf '%s\\n' "\${STUB_STAGES:-null}" ;;
esac
exit 0
`;

const stubDir = join(work, 'bin');
mkdirSync(stubDir);
writeFileSync(join(stubDir, 'aws'), STUB);
chmodSync(join(stubDir, 'aws'), 0o755);
writeFileSync(join(stubDir, 'docker'), '#!/usr/bin/env bash\nexit 0\n');
chmodSync(join(stubDir, 'docker'), 0o755);

let runs = 0;

/** The environment of a script: the stand-in first, and no trace of a real profile or git run. */
function environment(extra = {}) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('AWS_') && !name.startsWith('GIT_'))
  );
  return { ...clean, PATH: `${stubDir}:${process.env.PATH}`, ...extra };
}

/** Run a command line under bash. Returns its status, its output and the AWS calls it made. */
function bash(args, env = {}) {
  runs += 1;
  const log = join(work, `calls-${runs}`);
  writeFileSync(log, '');
  const result = spawnSync('bash', args, { env: environment({ STUB_LOG: log, ...env }), encoding: 'utf8' });
  const calls = readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line !== '' && line !== '--version');
  return { status: result.status, out: result.stdout, err: result.stderr, calls };
}

const script = (name, ...args) => bash([join(CLOUD, name), ...args]);
const scriptWith = (env, name, ...args) => bash([join(CLOUD, name), ...args], env);

/** Run one line in a copy of a script that has everything but the call that starts it. */
function inScript(name, line, env = {}) {
  const text = readFileSync(join(CLOUD, name), 'utf8');
  assert.ok(text.trimEnd().endsWith('main "$@"'), name);
  runs += 1;
  const copy = join(work, `script-${runs}.sh`);
  writeFileSync(copy, `${text.trimEnd().slice(0, -'main "$@"'.length)}\n${line}\n`);
  return bash([copy], env);
}

const position = (calls, words) => calls.findIndex((call) => call.includes(words));

/** deploy.sh as a clone of a test's own origin has it, with that origin as the repository whose prod and main count. */
function deployFor(origin) {
  const text = readFileSync(join(CLOUD, 'deploy.sh'), 'utf8');
  const copy = text.replace(/^ORIGIN_URLS=\([^)]*\)$/m, `ORIGIN_URLS=('${origin}')`);
  assert.notEqual(copy, text, 'ORIGIN_URLS in deploy.sh');
  return copy;
}

test('every script parses', () => {
  for (const name of ['deploy.sh', 'teardown.sh', 'users.sh', 'smoke.sh', 'trail.sh', 'logs.sh']) {
    const { status, err } = bash(['-n', join(CLOUD, name)]);
    assert.equal(status, 0, `${name}: ${err}`);
  }
});

test('reset-mfa replaces the account with the same role, and never sets a password', () => {
  for (const [groups, role, group] of [
    ['release-managers', 'release-manager', 'release-managers'],
    ['viewers', 'viewer', 'viewers'],
    ['release-managers viewers', 'release-manager', 'release-managers'],
  ]) {
    const { status, out, calls } = scriptWith({ STUB_GROUPS: groups }, 'users.sh', 'reset-mfa', 'a@example.org');
    assert.equal(status, 0, out);
    const order = [
      'admin-user-global-sign-out',
      'admin-delete-user',
      'admin-create-user',
      'admin-add-user-to-group',
    ].map((words) => position(calls, words));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      JSON.stringify(calls)
    );
    assert.ok(
      order.every((at) => at !== -1),
      JSON.stringify(calls)
    );
    assert.ok(calls[order[3]].includes(`--group-name ${group}`));
    assert.ok(out.includes(`cloud/users.sh add a@example.org ${role}`));
    assert.ok(out.includes('Done.'));
    // Cognito sends the password. The authenticator alone is no longer what goes.
    assert.equal(
      calls.some((call) => /password|delete-software-token/.test(call)),
      false
    );
  }
});

test('reset-mfa says how to finish before it deletes anything', () => {
  const { status, out, calls } = scriptWith(
    { STUB_GROUPS: 'release-managers', STUB_FAIL: 'admin-create-user' },
    'users.sh',
    'reset-mfa',
    'a@example.org'
  );
  assert.notEqual(status, 0);
  assert.ok(position(calls, 'admin-delete-user') !== -1);
  assert.ok(out.includes('cloud/users.sh add a@example.org release-manager'));
  assert.equal(out.includes('Done.'), false);
});

test('reset-mfa leaves an account alone when replacing it would change more than it should', () => {
  const cases = [
    [{ STUB_ENABLED: 'False', STUB_GROUPS: 'viewers' }, 'disabled'],
    [{ STUB_GROUPS: '' }, 'no role'],
    [{ STUB_STATUS: 'FORCE_CHANGE_PASSWORD', STUB_GROUPS: 'viewers' }, 'resend'],
    [{ STUB_STATUS: 'NONE' }, 'There is no account'],
  ];
  for (const [env, words] of cases) {
    const { status, out, err, calls } = scriptWith(env, 'users.sh', 'reset-mfa', 'a@example.org');
    assert.notEqual(status, 0, words);
    assert.ok(`${out}${err}`.includes(words), `${words}: ${out}${err}`);
    for (const change of [
      'admin-delete-user',
      'admin-create-user',
      'admin-user-global-sign-out',
      'admin-add-user-to-group',
    ]) {
      assert.equal(position(calls, change), -1, `${words}: ${change}`);
    }
  }
});

test('removing an address that has no account does not look like a success', () => {
  const missing = scriptWith({ STUB_STATUS: 'NONE' }, 'users.sh', 'remove', 'gone@example.org');
  assert.notEqual(missing.status, 0);
  assert.ok(missing.err.includes('There is no account for gone@example.org'));
  assert.ok(missing.err.includes('someone@example.org'), 'the current accounts are shown');
  assert.equal(position(missing.calls, 'admin-delete-user'), -1);

  const found = script('users.sh', 'remove', 'a@example.org');
  assert.equal(found.status, 0);
  assert.ok(position(found.calls, 'admin-delete-user') !== -1);
  assert.ok(found.out.includes('within a minute'));
});

test('adding an address that has no account says what happens to one elsewhere', () => {
  const { status, out } = scriptWith(
    { STUB_STATUS: 'NONE', STUB_GROUPS: 'viewers' },
    'users.sh',
    'add',
    'new@example.org',
    'viewer'
  );
  assert.equal(status, 0);
  assert.ok(out.includes('cloud/users.sh list'));
});

test('users.sh list keeps the form that scripts/firmware/ota.sh reads', () => {
  const { status, out } = script('users.sh', 'list');
  assert.equal(status, 0);
  assert.match(out, /^E-MAIL\s+ROLE\s+STATE\n/);
  assert.match(out, /someone@example\.org\s+none\s+active\n/);
});

test("teardown switches a table's deletion protection off first", () => {
  const protectedTable = inScript('teardown.sh', 'delete_table "audit table" t1', { STUB_TABLE: 'True' });
  assert.equal(protectedTable.status, 0, protectedTable.err);
  const order = [
    'describe-table',
    'update-table --table-name t1 --no-deletion-protection-enabled',
    'wait table-exists',
    'delete-table --table-name t1',
    'wait table-not-exists',
  ].map((words) => position(protectedTable.calls, words));
  assert.ok(
    order.every((at) => at !== -1),
    JSON.stringify(protectedTable.calls)
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b)
  );

  const open = inScript('teardown.sh', 'delete_table "audit table" t1', { STUB_TABLE: 'False' });
  assert.equal(open.status, 0);
  assert.equal(position(open.calls, 'update-table'), -1);
  assert.ok(position(open.calls, 'delete-table') !== -1);

  // It can be run again if it stopped halfway.
  const gone = inScript('teardown.sh', 'delete_table "audit table" t1', { STUB_TABLE: 'GONE' });
  assert.equal(gone.status, 0, gone.err);
  assert.ok(gone.out.includes('already gone'));
  assert.equal(position(gone.calls, 'delete-table'), -1);

  const unknown = inScript('teardown.sh', 'delete_table "audit table" ""');
  assert.equal(unknown.status, 0);
  assert.deepEqual(unknown.calls, []);

  const refused = inScript('teardown.sh', 'delete_table "audit table" t1', {
    STUB_TABLE: 'True',
    STUB_FAIL: 'update-table',
  });
  assert.notEqual(refused.status, 0);
  assert.equal(position(refused.calls, 'delete-table'), -1);
});

test('deploy.sh tells the commit and which deployed files differ from it', () => {
  const repo = join(work, 'repo');
  const git = (...args) => {
    const result = spawnSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args],
      {
        encoding: 'utf8',
        env: { ...environment(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const place = (path, text = 'x\n') => {
    const file = join(repo, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  const state = (line) =>
    inScript('deploy.sh', `REPO_DIR=${repo}; ${line}`, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

  // No checkout at all.
  mkdirSync(repo);
  assert.equal(state('source_commit').out.trim(), 'unknown');

  git('init', '-q');
  for (const path of [
    'cloud/api/src/index.mjs',
    'cloud/web/src/server.mjs',
    'cloud/infra/template.yaml',
    'firmware/keys/fw_signing_pub.pem',
    'firmware/keys/golden_promote_pub.pem',
    'firmware/app/src/main.c',
    'cloud/VERSION',
    'apps/ios/CHANGELOG.md',
    'README.md',
  ]) {
    place(path);
  }
  place('.gitignore', '.DS_Store\nnode_modules/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const head = git('rev-parse', 'HEAD');
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(state('source_commit').out.trim(), head);
  assert.equal(state('source_changes').out, '');

  // What is not deployed does not count.
  place('firmware/app/src/main.c', 'changed\n');
  place('notes.pdf');
  place('scripts/new.sh');
  // Nor a changelog in node_modules/, which is ignored.
  place('cloud/web/node_modules/some-package/CHANGELOG.md');
  assert.equal(state('source_changes').out, '');

  // What is deployed does: changed, new, ignored but packaged, and the signing key.
  const changed = [
    ['cloud/api/src/index.mjs', 'changed\n'],
    ['cloud/web/src/new.mjs', 'new\n'],
    ['cloud/web/src/.DS_Store', 'ignored\n'],
    ['cloud/infra/template.yaml', 'changed\n'],
    ['firmware/keys/fw_signing_pub.pem', 'changed\n'],
    // And what the versions files and the stack's parameters are made from.
    ['firmware/keys/golden_promote_pub.pem', 'changed\n'],
    ['cloud/VERSION', '9.9.9\n'],
    ['apps/ios/CHANGELOG.md', '## 0.9.99\n'],
    ['apps/macos/CHANGELOG.md', '## 0.4.9\n'],
  ];
  for (const [path, text] of changed) {
    place(path, text);
    assert.ok(state('source_changes').out.includes(path), path);
  }
  // New files count even with git set to hide untracked files (in the checkout's config: deploy.sh drops git's
  // environment).
  git('config', 'status.showUntrackedFiles', 'no');
  assert.ok(state('source_changes').out.includes('cloud/web/src/new.mjs'), 'with git set not to show untracked files');
  git('config', '--unset', 'status.showUntrackedFiles');
  // Except the history file, which this script writes from the commits themselves.
  const before = state('source_changes').out;
  place('cloud/web/src/site/assets/history.json', '{}\n');
  assert.equal(state('source_changes').out, before);
  // And the two versions files (web/build-versions.mjs), written from cloud/VERSION and the changelogs.
  place('cloud/web/src/site/assets/versions.json', '{}\n');
  place('cloud/api/src/versions.json', '{}\n');
  assert.equal(state('source_changes').out, before);
  // A change git was told not to look at, of which status says nothing.
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    git('update-index', flag, 'cloud/infra/template.yaml');
    assert.ok(/^[hS] cloud\/infra\/template\.yaml$/m.test(state('source_changes').out), flag);
    git('update-index', flag.replace('--', '--no-'), 'cloud/infra/template.yaml');
  }
  // Nor of an edit of the same size that a clean filter gives the commit's text, or that keeps the mtime as well
  // with git set to look at little more (core.checkStat=minimal, core.trustctime=false): its bytes are hashed.
  git('checkout', '--', 'cloud/infra/template.yaml');
  writeFileSync(join(repo, '.git/info/attributes'), 'cloud/** filter=same\n');
  git('config', 'filter.same.clean', 'git show HEAD:%f');
  place('cloud/infra/template.yaml', 'y\n');
  assert.equal(git('status', '--porcelain', '--', 'cloud/infra'), '', 'git status, through the filter');
  assert.ok(/^cloud\/infra\/template\.yaml$/m.test(state('source_changes').out), 'an edit behind a clean filter');
  rmSync(join(repo, '.git/info/attributes'));
  git('config', '--unset', 'filter.same.clean');
  git('checkout', '--', 'cloud/infra/template.yaml');
  git('config', 'core.checkStat', 'minimal');
  git('config', 'core.trustctime', 'false');
  const template = join(repo, 'cloud/infra/template.yaml');
  const old = new Date(Date.now() - 60_000);
  utimesSync(template, old, old);
  git('status');
  const { atime, mtime } = statSync(template);
  writeFileSync(template, 'y\n');
  utimesSync(template, atime, mtime);
  assert.equal(git('status', '--porcelain', '--', 'cloud/infra'), '', 'git status, by the stat data');
  assert.ok(/^cloud\/infra\/template\.yaml$/m.test(state('source_changes').out), 'an edit of the same size and mtime');
  git('config', '--unset', 'core.checkStat');
  git('config', '--unset', 'core.trustctime');
  git('checkout', '--', 'cloud/infra/template.yaml');
  // And none of this looked at the checkout in a way that changes it.
  assert.equal(git('rev-parse', 'HEAD'), head);
});

// docs/release-flow.md: only a commit of prod that is on main as well is deployed, with cloud/, firmware/keys/ and
// the changelogs as committed. Against an origin of the test's own, a bare repository on disk: nothing here reaches
// GitHub.
test('deploy.sh deploys only a commit of prod that is on main, with cloud/, firmware/keys/ and the changelogs as committed', () => {
  const root = join(work, 'prod-flow');
  const origin = join(root, 'origin.git');
  const clone = join(root, 'clone');
  mkdirSync(root);
  const quiet = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (dir, ...args) => {
    const result = spawnSync(
      'git',
      ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', env: { ...environment(), ...quiet } }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const place = (path, text = 'x\n') => {
    const file = join(clone, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  const commit = (message) => {
    git(clone, 'add', '-A');
    git(clone, 'commit', '-q', '-m', message);
    return git(clone, 'rev-parse', 'HEAD');
  };
  const at = (commitId) => git(clone, 'switch', '-q', '--detach', commitId);
  const check = (env = {}, dir = clone) =>
    inScript('deploy.sh', `REPO_DIR='${dir}'; ORIGIN_URLS=('${origin}'); check_prod`, { ...quiet, ...env });
  const passes = (why) => {
    const { status, out, err } = check();
    assert.equal(status, 0, `${why}: ${err}`);
    assert.ok(out.includes('which is on prod and main'), why);
  };
  const refused = (words, why) => {
    const { status, err } = check();
    assert.equal(status, 1, why);
    assert.ok(err.includes(words), `${why}: ${err}`);
  };

  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, clone);
  place('cloud/web/src/site/index.html');
  place('firmware/keys/fw_signing_pub.pem');
  place('firmware/keys/golden_promote_pub.pem');
  place('apps/ios/CHANGELOG.md', '## 0.9.6\n');
  place('.gitignore', '/cloud/.deploy/\n');
  // deploy.sh itself, as a checkout has it, and what its check_sources looks for.
  place('cloud/deploy.sh', deployFor(origin));
  place('cloud/api/src/index.mjs');
  place('cloud/web/src/server.mjs');
  const one = commit('one');
  git(clone, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:prod');
  place('cloud/web/src/site/index.html', 'two\n');
  const two = commit('two');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');

  at(one);
  passes("prod's tip");
  at(two);
  refused('is not on the prod branch', "main's tip, before prod moves to it");
  // deploy.sh runs the check itself, before its first AWS call.
  const run = bash([join(clone, 'cloud/deploy.sh')], quiet);
  assert.equal(run.status, 1, run.out);
  assert.ok(run.err.includes('is not on the prod branch'), run.err);
  assert.deepEqual(run.calls, [], 'an AWS call before the check');
  git(clone, 'push', '-q', 'origin', `${two}:prod`);
  passes('once prod moved to it');
  at(one);
  passes('an older commit of prod, to roll back');

  // A branch made from prod's tip fast-forwards prod, but what it adds was never on main.
  at(two);
  place('cloud/web/src/site/index.html', 'stray\n');
  const stray = commit('stray');
  git(clone, 'push', '-q', 'origin', `${stray}:prod`);
  refused('is on prod but not on main', 'a commit pushed to prod that main never had');
  at(two);
  passes('an older commit of prod that is on main');

  // What would be packaged or become a stack parameter counts: new files too, even with git set to hide them, and
  // ignored files in what is packaged. Other ignored files, the JSON deploy.sh writes itself, and the rest do not.
  place('cloud/web/src/site/notes.html');
  refused('not committed', 'an untracked file in cloud/');
  git(clone, 'config', 'status.showUntrackedFiles', 'no');
  refused('not committed', 'an untracked file in cloud/web/src/, with git set not to show untracked files');
  rmSync(join(clone, 'cloud/web/src/site/notes.html'));
  place('firmware/keys/other_pub.pem');
  refused('not committed', 'an untracked key in firmware/keys/, with git set not to show untracked files');
  rmSync(join(clone, 'firmware/keys/other_pub.pem'));
  git(clone, 'config', '--unset', 'status.showUntrackedFiles');
  writeFileSync(join(clone, '.git/info/exclude'), '*.local.json\n/cloud/api/src/versions.json\n');
  place('cloud/web/src/site/assets/notes.local.json', '{}\n');
  refused('not committed', 'an ignored file in cloud/web/src/, which the package holds');
  rmSync(join(clone, 'cloud/web/src/site/assets/notes.local.json'));
  place('cloud/api/src/versions.json', '{}\n');
  passes('the versions file deploy.sh writes itself');
  rmSync(join(clone, 'cloud/api/src/versions.json'));
  // Not only what is packaged: the tests run every file node --test finds, and the root .gitignore hides build/.
  writeFileSync(join(clone, '.git/info/exclude'), 'build/\n');
  place('cloud/api/build/x.test.mjs');
  refused('not committed', 'an ignored test file, which node --test would run');
  rmSync(join(clone, 'cloud/api/build'), { recursive: true });
  // A folder in the place of a JSON file deploy.sh writes would stop build-versions.mjs; do not recursively delete it.
  const versionsDirectory = join(clone, 'cloud/api/src/versions.json');
  mkdirSync(versionsDirectory);
  writeFileSync(join(versionsDirectory, 'keep.json'), '{"keep":true}\n');
  place('cloud/web/src/site/assets/release-notes.json', '{"planted":true}\n');
  const refusedCleanup = inScript('deploy.sh', `REPO_DIR='${clone}'; remove_generated`, quiet);
  assert.equal(refusedCleanup.status, 1, refusedCleanup.out);
  assert.ok(refusedCleanup.err.includes('cloud/api/src/versions.json is a directory'), refusedCleanup.err);
  assert.ok(existsSync(join(versionsDirectory, 'keep.json')), 'a file in the directory was deleted');
  assert.ok(existsSync(join(clone, 'cloud/web/src/site/assets/release-notes.json')), 'cleanup partially ran');
  rmSync(versionsDirectory, { recursive: true });
  const removed = inScript('deploy.sh', `REPO_DIR='${clone}'; remove_generated`, quiet);
  assert.equal(removed.status, 0, removed.err);
  assert.ok(!existsSync(join(clone, 'cloud/web/src/site/assets/release-notes.json')));
  // A .git that is not a checkout: git reads the folder as part of the checkout around it.
  const nested = join(clone, 'nested');
  mkdirSync(join(nested, '.git'), { recursive: true });
  const around = check({}, nested);
  assert.equal(around.status, 1, around.out);
  assert.ok(around.err.includes('of another checkout'), around.err);
  assert.equal(inScript('deploy.sh', `REPO_DIR='${nested}'; source_commit`, quiet).out.trim(), 'unknown');
  rmSync(nested, { recursive: true });
  place('firmware/keys/golden_promote_pub.pem', 'changed\n');
  refused('not committed', 'an edited key in firmware/keys/');
  git(clone, 'checkout', '--', 'firmware/keys');
  // git status says nothing of an edit git was told not to look at, nor of a file a sparse checkout left out.
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    git(clone, 'update-index', flag, 'firmware/keys/golden_promote_pub.pem');
    place('firmware/keys/golden_promote_pub.pem', 'changed\n');
    refused('told not to look', `an edited key marked ${flag}`);
    git(clone, 'update-index', flag.replace('--', '--no-'), 'firmware/keys/golden_promote_pub.pem');
    git(clone, 'checkout', '--', 'firmware/keys');
  }
  git(clone, 'sparse-checkout', 'set', '--no-cone', '/*', '!/cloud/web/src/site/');
  assert.ok(!existsSync(join(clone, 'cloud/web/src/site/index.html')));
  refused('sparse checkout', 'a sparse checkout that left the site out');
  git(clone, 'sparse-checkout', 'disable');
  passes('the same checkout, full again');
  // Nor of what config or the environment tells git: an fsmonitor that reports nothing, a GIT_DIR of another,
  // clean checkout or a work tree that config puts there, and a replace ref that puts a commit under prod and main.
  const hook = join(root, 'fsmonitor');
  writeFileSync(hook, "#!/bin/sh\nprintf 'token\\0'\n");
  chmodSync(hook, 0o755);
  git(clone, 'config', 'core.fsmonitor', hook);
  git(clone, 'status');
  place('cloud/web/src/site/index.html', 'status says nothing\n');
  refused('not committed', 'an edit an fsmonitor reports nothing of');
  rmSync(join(clone, 'cloud/web/src/site/index.html'));
  refused('not committed', 'a file gone that an fsmonitor reports nothing of');
  place('cloud/web/src/site/index.html', 'two\n');
  passes('the same file back, with the fsmonitor');
  place('cloud/deploy.sh', 'not packaged, but in cloud/\n');
  refused('not committed', 'an edit outside what is packaged that an fsmonitor reports nothing of');
  git(clone, 'config', '--unset', 'core.fsmonitor');
  git(clone, 'checkout', '--', 'cloud');
  // Nor a hook or an fsmonitor from a folder no check looks at (core.hooksPath, as a main clone's own .githooks/):
  // each runs a command that is in no commit. The fetch runs reference-transaction once it has a ref to change.
  const hooks = join(root, 'hooks');
  const ran = join(root, 'ran');
  mkdirSync(hooks);
  for (const name of ['reference-transaction', 'fsmonitor']) {
    writeFileSync(join(hooks, name), `#!/bin/sh\necho ${name} >> '${ran}'\nprintf 'token\\0'\n`);
    chmodSync(join(hooks, name), 0o755);
  }
  for (const [key, value] of [
    ['core.hooksPath', hooks],
    ['core.fsmonitor', join(hooks, 'fsmonitor')],
  ]) {
    git(clone, 'update-ref', '-d', 'refs/remotes/origin/main');
    git(clone, 'config', key, value);
    passes(`${key} at a folder no check looks at`);
    assert.ok(!existsSync(ran), `${key}: ${existsSync(ran) && readFileSync(ran, 'utf8')} ran`);
    git(clone, 'config', '--unset', key);
  }
  const other = join(root, 'other');
  git(root, 'clone', '-q', origin, other);
  git(other, 'switch', '-q', '--detach', two);
  place('cloud/web/src/site/extra.js');
  const elsewhere = check({ GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other });
  assert.equal(elsewhere.status, 1, `a new file, with GIT_DIR and GIT_WORK_TREE at a clean checkout: ${elsewhere.out}`);
  git(clone, 'config', 'core.worktree', other);
  refused('another folder (core.worktree)', 'a new file, with core.worktree at a clean checkout');
  git(clone, 'config', '--unset', 'core.worktree');
  rmSync(join(clone, 'cloud/web/src/site/extra.js'));
  // And config from the environment that fetches prod and main from a copy, where main has the stray commit too.
  const copyOfOrigin = join(root, 'copy.git');
  git(root, 'clone', '-q', '--bare', origin, copyOfOrigin);
  git(clone, 'push', '-q', copyOfOrigin, `${stray}:main`);
  at(stray);
  const fetchedElsewhere = check({
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${copyOfOrigin}.insteadOf`,
    GIT_CONFIG_VALUE_0: origin,
  });
  assert.equal(fetchedElsewhere.status, 1, `prod and main fetched from a copy: ${fetchedElsewhere.out}`);
  assert.ok(fetchedElsewhere.err.includes('is on prod but not on main'), fetchedElsewhere.err);
  // The same from the clone's own config: a url (with the pushurl at the real origin), a pushurl, an insteadOf.
  // Each would fetch prod and main from, or push prod to, the copy, where the stray commit is on both.
  for (const [settings, why] of [
    [
      [
        ['remote.origin.url', copyOfOrigin],
        ['remote.origin.pushurl', origin],
      ],
      'remote.origin.url at a copy, with remote.origin.pushurl at origin',
    ],
    [[['remote.origin.pushurl', copyOfOrigin]], 'remote.origin.pushurl at a copy'],
    [[[`url.${copyOfOrigin}.insteadOf`, origin]], "url.*.insteadOf in the clone's config"],
  ]) {
    for (const [key, value] of settings) git(clone, 'config', key, value);
    refused('not the repository on GitHub', why);
    for (const [key] of settings) git(clone, 'config', '--unset', key);
    git(clone, 'config', 'remote.origin.url', origin);
  }
  at(two);
  at(one);
  place('cloud/web/src/site/index.html', 'grafted\n');
  const grafted = commit('grafted');
  git(clone, 'replace', '--graft', two, one, grafted);
  refused('is not on the prod branch', 'a commit that a replace ref puts under prod and main');
  git(clone, 'replace', '-d', two);
  writeFileSync(join(clone, '.git/info/grafts'), `${two} ${one} ${grafted}\n`);
  refused('is not on the prod branch', 'a commit that a grafts file puts under prod and main');
  rmSync(join(clone, '.git/info/grafts'));
  at(two);
  passes('the same checkout, with the replace ref and the grafts gone');
  // git status compares the index with the commit through the index's cache-tree: one saved before a staged edit and
  // put back after it says nothing of the edit, and the file on disk is what the index names.
  const index = join(clone, '.git/index');
  git(clone, 'read-tree', 'HEAD');
  const saved = readFileSync(index);
  place('cloud/web/src/site/index.html', 'staged, and hidden\n');
  git(clone, 'add', 'cloud/web/src/site/index.html');
  const start = saved.indexOf('TREE', 12);
  const body = Buffer.concat([readFileSync(index).subarray(0, start), saved.subarray(start, saved.length - 20)]);
  writeFileSync(index, Buffer.concat([body, createHash('sha1').update(body).digest()]));
  assert.equal(git(clone, 'status', '--porcelain', '--', 'cloud'), '', 'git status sees the staged edit');
  refused('not committed', 'a staged edit that the cache-tree hides from git status');
  // git reset --hard goes by the cache-tree too and keeps the edit, so the index is read from the commit again.
  git(clone, 'read-tree', 'HEAD');
  git(clone, 'checkout', '--', 'cloud');
  // The tests run after the check, and the package is made from the checkout as it is then.
  const later = (line) =>
    inScript('deploy.sh', `REPO_DIR='${clone}'; ORIGIN_URLS=('${origin}'); check_prod && ${line}`, quiet);
  const same = later(`still_checked ${two}`);
  assert.equal(same.status, 0, same.err);
  for (const [line, why] of [
    [`git -C '${clone}' switch -q --detach ${grafted} && still_checked ${two}`, 'a checkout switched after the check'],
    [`printf 'later\\n' > '${clone}/cloud/web/src/site/index.html' && still_checked ${two}`, 'an edit after the check'],
    [`still_checked ${one}`, 'a commit for the stack that is not the one checked'],
  ]) {
    const moved = later(line);
    assert.equal(moved.status, 1, `${why}: ${moved.out}`);
    assert.ok(moved.err.includes('changed after the prod check'), `${why}: ${moved.err}`);
    git(clone, 'checkout', '--', 'cloud');
    at(two);
  }
  // The changelogs: web/build-versions.mjs makes the console's notes and GET /api/apps from them.
  place('apps/ios/CHANGELOG.md', '## 0.9.99\n\nNot released.\n\n## 0.9.6\n');
  refused('not committed', 'an iPhone changelog entry that is in no commit');
  // With these, '*CHANGELOG*.md' matches no changelog in a folder.
  for (const variable of ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS']) {
    const { status, err } = check({ [variable]: '1' });
    assert.equal(status, 1, `an iPhone changelog entry that is in no commit, with ${variable}=1`);
    assert.ok(err.includes('not committed'), err);
  }
  git(clone, 'checkout', '--', 'apps');
  place('apps/macos/CHANGELOG.md', '## 0.4.9\n');
  refused('not committed', 'a changelog that is in no commit');
  rmSync(join(clone, 'apps/macos'), { recursive: true });
  place('cloud/.deploy/outputs.json', '{}\n');
  place('notes.txt');
  passes('an ignored file in cloud/, and a new file outside it');

  // The owner's override.
  at(stray);
  const forced = check({ CRANIUM_DEPLOY_ANY_COMMIT: '1' });
  assert.equal(forced.status, 0, forced.err);
  assert.ok(forced.out.includes('without checking'));

  // A copy with no git of its own, alone or inside another checkout, cannot be checked: it says so and goes on.
  const copy = join(root, 'copy');
  const inner = join(clone, 'unpacked');
  mkdirSync(copy);
  mkdirSync(inner);
  for (const dir of [copy, inner]) {
    const unpacked = check({}, dir);
    assert.equal(unpacked.status, 0, unpacked.err);
    assert.ok(unpacked.err.includes('warning: this copy is not a git checkout'), dir);
    assert.ok(!unpacked.out.includes('which is on prod'), dir);
    // Nor is the commit of a checkout around it the one deployed.
    assert.equal(inScript('deploy.sh', `REPO_DIR='${dir}'; source_commit`, quiet).out.trim(), 'unknown', dir);
  }

  // A .git that git cannot read is no unpacked copy: a worktree whose main clone moved is refused.
  at(two);
  const worktree = join(root, 'worktree');
  git(clone, 'worktree', 'add', '-q', '--detach', worktree, two);
  const before = check({}, worktree);
  assert.equal(before.status, 0, before.err);
  renameSync(clone, `${clone}-moved`);
  const unreadable = check({}, worktree);
  assert.equal(unreadable.status, 1, unreadable.out);
  assert.ok(unreadable.err.includes('git cannot read this checkout'), unreadable.err);
  renameSync(`${clone}-moved`, clone);

  // No origin to ask.
  git(clone, 'remote', 'rename', 'origin', 'upstream');
  refused('not the repository on GitHub', 'no origin');
});

// The tests take a while, and step 3 deploys cloud/infra/bootstrap.yaml from the checkout as it is after them: an
// edit, or a switch to a commit that is on neither branch, while they run stops deploy.sh before any CloudFormation
// call. The checkout's own tests make the change, as someone else would.
test('deploy.sh checks the checkout again after the tests, before the bootstrap stack', () => {
  const root = join(work, 'after-tests');
  const origin = join(root, 'origin.git');
  const clone = join(root, 'clone');
  mkdirSync(root);
  const quiet = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', HOME: root };
  const git = (dir, ...args) => {
    const result = spawnSync(
      'git',
      ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', env: { ...environment(), ...quiet } }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const place = (path, text = 'x\n') => {
    const file = join(clone, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  const commit = (message) => {
    git(clone, 'add', '-A');
    git(clone, 'commit', '-q', '-m', message);
    return git(clone, 'rev-parse', 'HEAD');
  };

  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, clone);
  place('.gitignore', '/cloud/.deploy/\n');
  place('cloud/deploy.sh', deployFor(origin));
  place('cloud/api/src/index.mjs');
  place('cloud/web/src/server.mjs');
  place('cloud/infra/bootstrap.yaml', 'reviewed\n');
  place('firmware/keys/fw_signing_pub.pem');
  place(
    'cloud/api/test/meanwhile.test.mjs',
    [
      "import { execFileSync } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "import { test } from 'node:test';",
      "test('meanwhile', () => {",
      '  const { MEANWHILE } = process.env;',
      "  if (MEANWHILE === 'edit') writeFileSync(new URL('../../infra/bootstrap.yaml', import.meta.url), 'edited\\n');",
      "  if (MEANWHILE?.startsWith('switch ')) execFileSync('git', ['switch', '-q', '--detach', MEANWHILE.slice(7)]);",
      '});',
      '',
    ].join('\n')
  );
  place('cloud/web/test/web.test.mjs', "import { test } from 'node:test';\ntest('web', () => {});\n");
  const reviewed = commit('reviewed');
  git(clone, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:prod');
  place('cloud/infra/bootstrap.yaml', 'unreviewed\n');
  const unreviewed = commit('unreviewed');
  git(clone, 'switch', '-q', '--detach', reviewed);

  // NODE_TEST_CONTEXT would have the checkout's node --test skip its files, as a run inside a test.
  const deploy = (meanwhile) =>
    bash([join(clone, 'cloud/deploy.sh')], { ...quiet, MEANWHILE: meanwhile, NODE_TEST_CONTEXT: undefined });
  // Untouched, it goes on to the bootstrap stack, whose state the stand-in does not know.
  const untouched = deploy('');
  assert.equal(untouched.status, 1, untouched.out);
  assert.ok(untouched.err.includes('cranium-ota-bootstrap is in an unexpected state'), untouched.err);
  assert.ok(position(untouched.calls, 'describe-stacks --stack-name cranium-ota-bootstrap') >= 0, untouched.calls);
  for (const [meanwhile, why] of [
    ['edit', 'bootstrap.yaml edited during the tests'],
    [`switch ${unreviewed}`, 'a switch to a commit on neither branch during the tests'],
  ]) {
    const changed = deploy(meanwhile);
    assert.equal(changed.status, 1, `${why}: ${changed.out}`);
    assert.ok(changed.err.includes('changed after the prod check passed'), `${why}: ${changed.err}`);
    assert.ok(changed.err.includes('so nothing was deployed'), `${why}: ${changed.err}`);
    assert.ok(!changed.calls.some((call) => call.startsWith('cloudformation')), `${why}: ${changed.calls}`);
    git(clone, 'switch', '-q', '--detach', reviewed);
    git(clone, 'checkout', '--', 'cloud');
  }
});

test('deploy.sh does not take the commit from the command line', () => {
  for (const argument of ['DeployedCommit=abc', 'DeployedTree=clean']) {
    const { status, err, calls } = script('deploy.sh', argument);
    assert.equal(status, 1);
    assert.ok(err.includes('unknown argument'));
    assert.deepEqual(calls, []);
  }
  // The new switch is known, which the refusal above shows it would not be otherwise.
  const text = readFileSync(join(CLOUD, 'deploy.sh'), 'utf8');
  assert.ok(text.includes('RestrictIotLoggingTrust=*'));
});

// Memfault (docs/memfault.md): the key from ~/.cranium/memfault_project_key into the stack's secret, and the
// slugs for the link to a board in Memfault. HOME is a folder of the test's own: never the real ~/.cranium.
const MEMFAULT_KEY = 'AbCdEf0123456789AbCdEf0123456789';

function memfaultHome(files = {}) {
  runs += 1;
  const home = join(work, `home-${runs}`);
  mkdirSync(join(home, '.cranium'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, '.cranium', name), text, { mode: 0o600 });
  return home;
}

const digestOf = (text) =>
  spawnSync('openssl', ['dgst', '-sha256', '-hex'], { input: text, encoding: 'utf8' }).stdout.trim().split(' ').at(-1);

test('deploy.sh stores the Memfault key by the digest of its file, from the file, and never shows it', () => {
  const home = memfaultHome({ memfault_project_key: `${MEMFAULT_KEY}\n` });
  const token = digestOf(`${MEMFAULT_KEY}\n`);
  const stored = inScript('deploy.sh', 'store_memfault_secrets', { HOME: home });
  assert.equal(stored.status, 0, stored.err);
  const put = stored.calls.find((call) => call.startsWith('secretsmanager put-secret-value'));
  assert.ok(put, JSON.stringify(stored.calls));
  assert.ok(put.includes('--secret-id stand-in-output'));
  assert.ok(put.includes(`--client-request-token ${token}`));
  assert.ok(put.includes(`--secret-string file://${home}/.cranium/memfault_project_key`));
  assert.ok(stored.out.includes('stored the project key'));
  for (const text of [stored.out, stored.err, ...stored.calls]) assert.equal(text.includes(MEMFAULT_KEY), false);

  // The same key again adds no version.
  const again = inScript('deploy.sh', 'store_memfault_secrets', {
    HOME: home,
    STUB_STAGES: JSON.stringify({ [token]: ['AWSCURRENT'] }),
  });
  assert.equal(again.status, 0, again.err);
  assert.equal(
    again.calls.some((call) => call.includes('put-secret-value') || call.includes('update-secret-version-stage')),
    false
  );
  assert.ok(again.out.includes('stored already'));

  // A key stored before, and replaced since, is made the current one again.
  const back = inScript('deploy.sh', 'store_memfault_secrets', {
    HOME: home,
    STUB_STAGES: JSON.stringify({ [token]: ['AWSPREVIOUS'], 'other-version': ['AWSCURRENT'] }),
  });
  assert.equal(back.status, 0, back.err);
  const move = back.calls.find((call) => call.startsWith('secretsmanager update-secret-version-stage'));
  assert.ok(
    move.includes(`--move-to-version-id ${token}`) && move.includes('--remove-from-version-id other-version'),
    move
  );
  assert.equal(
    back.calls.some((call) => call.includes('put-secret-value')),
    false
  );
});

test('deploy.sh without a Memfault key says how to add one, and asks nothing of AWS for it', () => {
  for (const files of [{}, { memfault_project_key: '' }]) {
    const none = inScript('deploy.sh', 'store_memfault_secrets', { HOME: memfaultHome(files) });
    assert.equal(none.status, 0, none.err);
    assert.deepEqual(none.calls, []);
    assert.ok(none.out.includes('docs/memfault.md'));
  }
  // A key that others can read is still stored, with a word about it.
  const home = memfaultHome({ memfault_project_key: MEMFAULT_KEY });
  chmodSync(join(home, '.cranium', 'memfault_project_key'), 0o644);
  const open = inScript('deploy.sh', 'store_memfault_secrets', { HOME: home });
  assert.equal(open.status, 0, open.err);
  assert.ok(open.out.includes('chmod 600'));
});

test("deploy.sh stores the token for Memfault's REST API the same way, in its own secret, and never shows it", () => {
  const TOKEN = 'oat_StandInToken0123456789abcdef';
  const home = memfaultHome({ memfault_org_token: TOKEN });
  const stored = inScript('deploy.sh', 'store_memfault_secrets', { HOME: home });
  assert.equal(stored.status, 0, stored.err);
  const puts = stored.calls.filter((call) => call.startsWith('secretsmanager put-secret-value'));
  assert.equal(puts.length, 1, JSON.stringify(stored.calls));
  assert.ok(puts[0].includes(`--client-request-token ${digestOf(TOKEN)}`));
  assert.ok(puts[0].includes(`--secret-string file://${home}/.cranium/memfault_org_token`));
  assert.ok(stored.out.includes('stored the token'));
  // Without the project key it says so, and stores the token all the same.
  assert.ok(stored.out.includes('no project key'));
  for (const text of [stored.out, stored.err, ...stored.calls]) assert.equal(text.includes(TOKEN), false);
});

test('deploy.sh takes the Memfault slugs from the environment, else from ~/.cranium/memfault.json, and checks them', () => {
  const slugs = (env) => inScript('deploy.sh', 'memfault_slug_overrides', env);
  const fromFile = slugs({
    HOME: memfaultHome({ 'memfault.json': '{"org": "cranium-team", "project": "cranium-boards"}' }),
  });
  assert.equal(fromFile.status, 0, fromFile.err);
  assert.equal(fromFile.out, 'MemfaultOrgSlug=cranium-team\nMemfaultProjectSlug=cranium-boards\n');
  const fromEnv = slugs({
    HOME: memfaultHome({ 'memfault.json': '{"org": "file-org", "project": "file-project"}' }),
    MEMFAULT_ORG_SLUG: 'env-org',
    MEMFAULT_PROJECT_SLUG: 'env-project',
  });
  assert.equal(fromEnv.out, 'MemfaultOrgSlug=env-org\nMemfaultProjectSlug=env-project\n');
  // Neither: the stack keeps what it has.
  const none = slugs({ HOME: memfaultHome() });
  assert.deepEqual([none.status, none.out], [0, '']);
  for (const [env, files] of [
    [{ MEMFAULT_ORG_SLUG: 'Has Capitals', MEMFAULT_PROJECT_SLUG: 'p' }, {}],
    [{ MEMFAULT_ORG_SLUG: 'only-the-org' }, {}],
    [{}, { 'memfault.json': '{"org": "o"}' }],
    [{}, { 'memfault.json': 'not json' }],
    [{}, { 'memfault.json': '{"org": "o; rm -rf /", "project": "p"}' }],
  ]) {
    const refused = slugs({ HOME: memfaultHome(files), ...env });
    assert.notEqual(refused.status, 0, JSON.stringify([env, files]));
    assert.equal(refused.out, '');
  }
  // The arguments are known parameters: a typo is still refused before anything happens.
  const typo = script('deploy.sh', 'MemfaultOrgSlugs=x');
  assert.deepEqual([typo.status, typo.calls], [1, []]);
});

test('trail.sh deploys its own stack, and not next to another trail', () => {
  const alone = scriptWith({ STUB_TRAIL_STACK: '' }, 'trail.sh');
  assert.equal(alone.status, 0, alone.err);
  const deploy = alone.calls.find((call) => call.startsWith('cloudformation deploy'));
  assert.ok(deploy.includes('--stack-name cranium-trail'));
  assert.ok(deploy.includes('infra/trail.yaml'));
  // The stack has no role, so it needs no such right.
  assert.equal(deploy.includes('--capabilities'), false);

  const second = scriptWith({ STUB_TRAILS: 'other-trail\tus-east-1' }, 'trail.sh');
  assert.notEqual(second.status, 0);
  assert.ok(second.err.includes('$2.00 per 100,000'));
  assert.equal(
    second.calls.some((call) => call.startsWith('cloudformation deploy')),
    false
  );

  const status = scriptWith({ STUB_TRAIL_STACK: 'CREATE_COMPLETE' }, 'trail.sh', '--status');
  assert.equal(status.status, 0, status.err);
  assert.ok(status.out.includes('Logging: True'));
  assert.equal(
    status.calls.some((call) => call.startsWith('cloudformation deploy')),
    false
  );

  const none = scriptWith({ STUB_TRAIL_STACK: '' }, 'trail.sh', '--status');
  assert.equal(none.status, 0);
  assert.ok(none.out.includes('NONE'));
});

test('the event smoke.sh sends is one the API function takes, and it tells the two cases apart', async () => {
  const console_ = createTestConsole();
  const member = console_.addUser('member', ['release-managers']);
  const eventFor = (sub) => {
    const { status, out, err } = inScript(
      'smoke.sh',
      `API_HOST=abc.example.org; CLIENT_ID=${console_.config.userPoolClientId}; USER_POOL_ID=pool_1; api_event /api/devices ${sub}`
    );
    assert.equal(status, 0, err);
    return JSON.parse(out);
  };

  const real = eventFor(member.sub);
  assert.equal(real.routeKey, 'GET /api/{proxy+}');
  assert.equal((await console_.app(real)).statusCode, 200);

  const unknown = await console_.app(eventFor('00000000-0000-0000-0000-000000000000'));
  assert.equal(unknown.statusCode, 403);
  assert.equal(JSON.parse(unknown.body).error.code, 'account_inactive');
  // Writes nothing: this is a read, whoever it claims to be.
  assert.equal(console_.fake.auditLog().length, 0);
});

// scripts/firmware/ota.sh with a personal API token: curl to the console's /api/t/, no AWS at all.

const OTA = join(CLOUD, '..', 'scripts', 'firmware', 'ota.sh');
const IMAGE = fileURLToPath(new URL('./fixtures/valid-1.2.3+4.signed.bin', import.meta.url));
const BOARD = 'cranium-00000000000000aa';
const hasTools = ['curl', 'python3'].every((tool) => spawnSync(tool, ['--version']).status === 0);

/** Run ota.sh without blocking, so that the console in this process can answer it. */
function ota(args, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', [OTA, ...args], { env: environment(env) });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('close', (status) => resolve({ status, out, err }));
  });
}

/**
 * The console behind a local address, as API Gateway serves /api/t/: no authorizer, the
 * request handed to the function as it came. Each request moves the console's clock on, so
 * that nothing is answered from a cache, and `onRequest` plays the board.
 */
async function consoleServer(t, { onRequest = () => {} } = {}) {
  const console_ = createTestConsole();
  console_.fake.addThing(BOARD);
  const manager = console_.addUser('manager', ['release-managers']);
  const seen = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization ?? null });
    console_.advance(5000);
    onRequest(console_, request.method, request.url);
    const headers = request.headers.authorization === undefined ? {} : { authorization: request.headers.authorization };
    const answer = await console_.app(
      apiEvent(request.method, request.url, { headers, body: body === '' ? undefined : body })
    );
    response.writeHead(answer.statusCode, answer.headers);
    response.end(answer.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const made = await console_.call('POST', '/api/tokens', { as: manager, body: { name: 'ota' } });
  return {
    console_,
    manager,
    seen,
    token: made.body.token,
    id: made.body.id,
    url: `http://127.0.0.1:${server.address().port}`,
  };
}

test(
  'ota.sh with an API token uploads, deploys and follows the board through the console',
  { skip: !hasTools && 'needs curl and python3' },
  async (t) => {
    const { console_, seen, token, id, url } = await consoleServer(t, {
      // The board: it starts the update when the script first looks, and has it confirmed by the next look.
      onRequest(context, method, path) {
        const match = /^\/api\/t\/deployments\/([\w-]+)$/.exec(path);
        if (method !== 'GET' || !match) return;
        const execution = context.fake.execution(match[1], BOARD);
        if (execution.get().status === 'QUEUED') execution.update('IN_PROGRESS', { step: 'downloading' });
        else execution.update('SUCCEEDED', { running: '1.2.3+4' });
      },
    });
    const home = mkdtempSync(join(work, 'home-'));
    const { status, out, err } = await ota([IMAGE], {
      HOME: home,
      CRANIUM_TOKEN: token,
      CRANIUM_CONSOLE_URL: `${url}/`,
      CRANIUM_POLL_SECONDS: '1',
    });
    assert.equal(status, 0, `${out}\n${err}`);
    assert.match(out, /Using the API token from CRANIUM_TOKEN/);
    assert.match(out, /Uploaded release 1\.2\.3\+4/);
    assert.match(out, new RegExp(`Done: ${BOARD} installed 1\\.2\\.3\\+4 and reported running 1\\.2\\.3\\+4\\.`));
    // Never shown, and sent only as the header.
    for (const text of [out, err]) assert.equal(text.includes(token.slice(4)), false);
    assert.deepEqual(
      seen.map((request) => `${request.method} ${request.url.replace(/cranium-1-2-3-b4-\S+/, '<id>')}`).slice(0, 4),
      ['GET /api/t/me', 'GET /api/t/devices', 'POST /api/t/firmware', 'POST /api/t/deployments']
    );
    assert.ok(seen.every((request) => request.authorization === `Bearer ${token}`));

    // The changes are on record in the owner's name, with the token's id.
    const entries = console_.fake.auditLog().filter((entry) => entry.detail.token === id);
    assert.deepEqual(
      entries.map((entry) => [entry.action, entry.outcome]),
      [
        ['firmware.upload', 'ok'],
        ['deployment.create', 'ok'],
      ]
    );
    assert.equal(console_.fake.releases.size, 1);
  }
);

test(
  "ota.sh takes a token file only if it is its owner's alone, and never prints a token",
  { skip: !hasTools && 'needs curl and python3' },
  async (t) => {
    const { seen, token, url } = await consoleServer(t);
    const home = mkdtempSync(join(work, 'home-'));
    mkdirSync(join(home, '.cranium'));
    const file = join(home, '.cranium', 'console-token');
    const env = { HOME: home, CRANIUM_CONSOLE_URL: url };

    writeFileSync(file, `${token}\n`, { mode: 0o644 });
    chmodSync(file, 0o644);
    let run = await ota([IMAGE, '--thing', BOARD], env);
    assert.equal(run.status, 1);
    assert.match(run.err, /can be read or changed by others \(mode 644\)/);
    assert.match(run.err, /chmod 600/);
    assert.deepEqual(seen, []);

    // A link to a token is not a token file either.
    const elsewhere = join(home, 'kept');
    writeFileSync(elsewhere, token, { mode: 0o600 });
    rmSync(file);
    symlinkSync(elsewhere, file);
    run = await ota([IMAGE], env);
    assert.equal(run.status, 1);
    assert.match(run.err, /is not a plain file/);

    // Not a token of the console: refused without showing what it was.
    rmSync(file);
    writeFileSync(file, `crn_${'x'.repeat(10)}\n`, { mode: 0o600 });
    run = await ota([IMAGE], env);
    assert.equal(run.status, 1);
    assert.match(run.err, /is not one the console makes/);
    assert.equal(run.err.includes('xxxxxxxxxx'), false);
    assert.deepEqual(seen, []);

    // Well formed but unknown: the console says no, and the script says what to do.
    const unknown = `crn_${'B'.repeat(42)}A`;
    writeFileSync(file, `${unknown}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
    run = await ota([IMAGE], env);
    assert.equal(run.status, 1);
    assert.match(run.err, /did not accept the API token/);
    assert.match(run.err, /Developer > API tokens/);
    for (const text of [run.out, run.err]) assert.equal(text.includes(unknown.slice(4)), false);
    assert.deepEqual(
      seen.map((request) => request.url),
      ['/api/t/me']
    );

    // The address must be https, but for the local preview on this computer.
    run = await ota([IMAGE], { HOME: home, CRANIUM_TOKEN: token, CRANIUM_CONSOLE_URL: 'http://console.example.com' });
    assert.equal(run.status, 1);
    assert.match(run.err, /must start with https:\/\//);
    run = await ota([IMAGE], {
      HOME: home,
      CRANIUM_TOKEN: token,
      CRANIUM_CONSOLE_URL: 'https://console.example.com/x?y',
    });
    assert.match(run.err, /not the address of a console/);
  }
);

test(
  "ota.sh with a viewer's token stops before it uploads anything",
  { skip: !hasTools && 'needs curl and python3' },
  async (t) => {
    const { console_, seen, url } = await consoleServer(t);
    const viewer = console_.addUser('viewer', ['viewers']);
    const made = await console_.call('POST', '/api/tokens', { as: viewer, body: { name: 'read only' } });
    const home = mkdtempSync(join(work, 'home-'));
    const run = await ota([IMAGE], { HOME: home, CRANIUM_TOKEN: made.body.token, CRANIUM_CONSOLE_URL: url });
    assert.equal(run.status, 1);
    assert.match(run.err, /viewer@example\.invalid, is not a release manager now, so it can only read/);
    assert.deepEqual(
      seen.map((request) => request.url),
      ['/api/t/me']
    );
    assert.equal(console_.fake.releases.size, 0);
  }
);

test('deploy.sh publishes the Pi OS builder image before it updates a stack that already has its repository', () => {
  const script = readFileSync(join(CLOUD, 'deploy.sh'), 'utf8');
  const early = script.indexOf('  if pi_os_builder_repository_exists; then\n    build_and_push_pi_os_builder');
  const update = script.indexOf(
    '  deploy_stack "$STACK" "$DEPLOY_DIR/packaged.yaml" \\\n    --s3-bucket "$artifacts_bucket" --s3-prefix "$STACK" \\\n    --capabilities CAPABILITY_IAM --parameter-overrides "${overrides[@]}"\n'
  );
  assert.ok(early > 0 && update > early, 'the image is built and pushed before the stack update');
  assert.equal(script.split('\n  build_and_push_pi_os_builder\n').length - 1, 0);
  assert.match(script, /command -v docker > \/dev\/null \|\| die/);
});
