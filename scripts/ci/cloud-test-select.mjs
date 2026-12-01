#!/usr/bin/env node
// Which of the cloud tests a change reaches: scripts/ci/cloud-tests.sh runs what this prints. Node's own modules only.
// docs/ci.md, "Which cloud tests run", says it in prose.
//
// Reads the changed files on stdin, one per line from the repository's root, and prints the plan, a line each:
//
//   job whole|some <why>
//   prettier whole|some|none <files> <why>                then "check <file>" for each file Prettier checks
//   suite <dir> whole|some|none <test files run> <of> <why>  then "run <dir> <test file, from dir>" for each one run
//
// <why> starts with the first changed file that decided the line. Never fewer than the change can reach; more is fine.
//
// The test files of a suite are the ones `node --test` finds there with no arguments. Where not all of them run, one
// runs when
//  (a) it changed;
//  (b) what it imports, step by step, holds a changed file: import and export ... from, import '...', import('...')
//      and new URL('...', import.meta.url), relative ones only, without ?query or #hash; a file that is gone counts
//      by its path;
//  (c) the text of the files of (b) names a changed file: its name, anywhere; its name without the extension, in
//      quotes, where they also put that extension after a name (`${name}.json`, name + '.json'); the name of a
//      file other than Markdown whose own text names the changed file outside its comment lines (one step, for
//      apps/shared/pages.json, a page template, or a site script that imports the changed one); or the name of a
//      file that is neither code nor Markdown whose own text holds the changed file's name without the extension as
//      a whole word outside its comment lines, where they also put that extension after a name (one step, for
//      template.yaml's `Handler: live.handler`, which config-env-infra.test.mjs makes `${handler}.mjs`);
//  (d) the files of (b) list or copy folders, start programs or import a file that is not there: these always run.
// And more runs where a change can reach tests that none of that shows:
//  - the runner (local-ci.sh, cloud-tests.sh, this file, ci.yml) or Node's configuration: the whole job;
//  - Prettier's configuration: Prettier on the whole tree, and tests only by (c);
//  - a file in a suite's test/ that is not a test file itself (a helper, a fixture): that whole suite;
//  - a changed file that (a) to (c) tie to no test file: in a suite, that whole suite; elsewhere, the test files whose
//    files of (b) hold its top folder between quotes or slashes (for cloud/<x>/..., <x>), or every whole suite when
//    none does or it has no folder.

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SUITES = ['cloud/api', 'cloud/web', 'cloud/dev'];
const RUNNER = [
  'scripts/ci/local-ci.sh',
  'scripts/ci/cloud-tests.sh',
  'scripts/ci/cloud-test-select.mjs',
  '.github/workflows/ci.yml',
];
const NODE_CONFIG = ['package.json', 'package-lock.json', '.npmrc', '.nvmrc', '.node-version', 'node.config.json'];
const CODE = /\.[cm]?[jt]s$/;
// Node's default patterns, by name: test, test-*, *.test, *-test and *_test (and everything in a test/ folder).
const TEST_NAME = /^(?:test|test-.*|.*[._-]test)\.[cm]?[jt]s$/;
const PRETTIER_CONFIG = /^(?:\.prettierrc.*|\.prettierignore|\.editorconfig|prettier\.config\..*)$/;
const WIDE = /\breaddir|\bopendir|\bglob(?:Sync)?\b|\bcp(?:Sync)?\s*\(|child_process|worker_threads/;
const NAME = /^[\w.-]+$/;
// Whole lines of comment, by the file's kind: names there are not what the file reads.
const SLASH_COMMENT = [
  /\.(?:[cm]?[jt]s|css|swift|kts?|java|[ch]|cc|cpp|hpp|m|gradle)$/,
  /^\s*(?:\/\/|\/\*|\*(?:\s|\/|$))/,
];
const HASH_COMMENT = [/\.(?:ya?ml|sh|bash|py|toml|cfg|conf|cmake)$|(?:^|\/)(?:Makefile|CMakeLists\.txt)$/, /^\s*#/];
// [pattern, an import (a missing target counts)], each with the specifier as its second group.
const EDGES = [
  [/^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"\n]+)\1/gm, true],
  [/^[ \t]*import\s*(['"])([^'"\n]+)\1/gm, true],
  [/\bimport\s*\(\s*(['"`])([^'"`$\n]+)\1\s*[,)]/g, true],
  [/\bnew\s+URL\(\s*(['"`])([^'"`$\n]+)\1\s*,\s*import\.meta\.url\s*\)/g, false],
];

const base = (path) => posix.basename(path);
const stem = (path) => posix.parse(path).name;
const extension = (path) => posix.parse(path).ext;
const exists = (path) => statSync(ROOT + path, { throwIfNoEntry: false });
const suiteOf = (path) => SUITES.find((suite) => path.startsWith(`${suite}/`));
const isRunner = (path) =>
  RUNNER.includes(path) || (NODE_CONFIG.includes(base(path)) && (!path.includes('/') || path.startsWith('cloud/')));
const topFolder = (path) => {
  const parts = path.split('/');
  if (parts[0] === 'cloud') return parts.length > 2 ? parts[1] : null;
  return parts.length > 1 ? parts[0] : null;
};

function testFiles(suite) {
  const found = [];
  const walk = (dir, inTest) => {
    let entries = [];
    try {
      entries = readdirSync(ROOT + dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path, inTest || entry.name === 'test');
      else if (CODE.test(entry.name) && (inTest || TEST_NAME.test(entry.name))) found.push(path);
    }
  };
  walk(suite, false);
  return found.sort();
}

// The wanted names that a text holds as whole names (a name followed by a full stop counts).
function namesIn(text, wanted) {
  const found = new Set();
  for (const [token] of text.matchAll(/[\w.-]+/g)) {
    if (wanted.has(token)) found.add(token);
    else if (wanted.has(token.replace(/\.+$/, ''))) found.add(token.replace(/\.+$/, ''));
  }
  for (const name of wanted) if (!NAME.test(name) && text.includes(name)) found.add(name);
  return found;
}

// What finds the wanted words a text holds as whole words, as git grep -w takes one: with no letter, digit or _ just
// before or after (live in `Handler: live.handler` and in `--bar-live`). In a run of [\w.-], a word starts where the
// run does or after a . or -, and ends where it does or before one; that takes one pass over the text however many
// words are wanted.
function wholeWords(wanted) {
  const longest = Math.max(0, ...[...wanted].map((word) => word.length));
  const others = [...wanted]
    .filter((word) => !NAME.test(word))
    .map((word) => [word, new RegExp(`(?<![A-Za-z0-9_])${word.replace(/\W/g, '\\$&')}(?![A-Za-z0-9_])`)]);
  return (text) => {
    const found = new Set();
    for (const [run] of text.matchAll(/[\w.-]+/g)) {
      const starts = [0];
      const ends = [];
      for (let i = 0; i < run.length; i++) {
        if (run[i] === '.' || run[i] === '-') {
          starts.push(i + 1);
          ends.push(i);
        }
      }
      ends.push(run.length);
      let next = 0;
      for (const start of starts) {
        while (ends[next] <= start) next++;
        for (let k = next; k < ends.length && ends[k] - start <= longest; k++) {
          const word = run.slice(start, ends[k]);
          if (wanted.has(word)) found.add(word);
        }
      }
    }
    for (const [word, pattern] of others) if (pattern.test(text)) found.add(word);
    return found;
  };
}

// A file's text without its whole lines of comment.
function withoutComments(file, text) {
  const comment = [SLASH_COMMENT, HASH_COMMENT].find(([kind]) => kind.test(file));
  return comment ? text.replace(/^.*$/gm, (line) => (comment[1].test(line) ? '' : line)) : text;
}

const changed = [
  ...new Set(
    readFileSync(0, 'utf8')
      .split('\n')
      .map((line) => line.replace(/\r$/, '').replace(/^\.\//, ''))
      .filter(Boolean)
  ),
];
const tests = Object.fromEntries(SUITES.map((suite) => [suite, testFiles(suite)]));
const out = [];

let whole = changed.length ? null : 'no changed files';
for (const path of changed) {
  if (whole) break;
  if (path.startsWith('"')) whole = `${path}: a name git quoted`;
  else if (isRunner(path)) whole = `${path} changed`;
}
if (whole) {
  out.push(`job whole ${whole}`, `prettier whole 0 ${whole}`);
  for (const suite of SUITES) out.push(`suite ${suite} whole ${tests[suite].length} ${tests[suite].length} ${whole}`);
  console.log(out.join('\n'));
  process.exit(0);
}

// The files other than Markdown, tracked or not, that hold one of the words anywhere (git grep -F).
function filesHolding(words) {
  if (!words.size) return [];
  const patterns = [...words].flatMap((word) => ['-e', word]);
  const notMarkdown = ['--', '.', ':!*.md', ':!*.markdown', ':!*.mdx'];
  const args = ['grep', '-z', '-I', '-l', '-F', '--untracked', ...patterns, ...notMarkdown];
  const grep = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (grep.status !== 0 && grep.status !== 1) throw new Error(`git grep failed: ${grep.stderr || grep.error}`);
  return grep.stdout.split('\0').filter(Boolean);
}

// A file's text outside its whole lines of comment ('' when it cannot be read).
function textOf(file) {
  try {
    return withoutComments(file, readFileSync(ROOT + file, 'utf8'));
  } catch {
    return '';
  }
}

// One step out (c): the files other than Markdown that name a changed file, by their own names.
const bases = new Set(changed.map(base));
const hops = new Map(changed.map((path) => [path, new Set()]));
for (const file of filesHolding(bases)) {
  const named = namesIn(textOf(file), bases);
  for (const path of changed) if (named.has(base(path))) hops.get(path).add(base(file));
}

// And by stems: the files that are neither code nor Markdown that hold a changed file's name without its extension
// as a whole word outside their comment lines. git grep finds the stems anywhere and wholeWords keeps the whole
// words: git grep -w takes far longer with many words (19 s against 0.4 s for the stems of 165 changed files).
const stemPaths = new Map();
for (const path of changed.filter(extension)) stemPaths.set(stem(path), [...(stemPaths.get(stem(path)) ?? []), path]);
const wantedStems = new Set(stemPaths.keys());
const stemsIn = wholeWords(wantedStems);
const stemHops = new Map(changed.map((path) => [path, new Set()]));
for (const file of filesHolding(wantedStems)) {
  if (CODE.test(file)) continue;
  for (const word of stemsIn(textOf(file))) for (const path of stemPaths.get(word)) stemHops.get(path).add(base(file));
}

const wantedNames = new Set([...bases, ...[...hops.values(), ...stemHops.values()].flatMap((names) => [...names])]);
const wantedExtensions = new Set(changed.map(extension).filter(Boolean));
const wantedFolders = new Set(changed.map(topFolder).filter(Boolean));

// What one file imports, and what it says, as far as the plan needs: the wanted names it holds, the stems it holds
// in quotes, the extensions it puts after a name made of parts, and the top folders it holds between quotes or slashes.
const KINDS = ['names', 'stems', 'ends', 'folders'];
const modules = new Map();
function load(path) {
  let info = modules.get(path);
  if (info) return info;
  info = { deps: [], missing: false, wide: false };
  for (const kind of KINDS) info[kind] = new Set();
  modules.set(path, info);
  if (!CODE.test(path)) return info;
  let text;
  try {
    text = readFileSync(ROOT + path, 'utf8');
  } catch {
    return info;
  }
  info.wide = WIDE.test(text);
  info.names = namesIn(text, wantedNames);
  for (const [, , quoted] of text.matchAll(/(['"`])([\w.-]+)\1/g)) if (wantedStems.has(quoted)) info.stems.add(quoted);
  for (const word of wantedStems) {
    if (!NAME.test(word) && ["'", '"', '`'].some((quote) => text.includes(quote + word + quote))) info.stems.add(word);
  }
  // An extension that follows a name made of parts: `${name}.json`, name + '.json'.
  for (const end of wantedExtensions) {
    if (new RegExp(`[}'"\`]${end.replace(/\W/g, '\\$&')}(?!\\w)`).test(text)) info.ends.add(end);
  }
  for (const [segment] of text.matchAll(/(?<=['"`/])[\w.-]+(?=['"`/])/g)) {
    if (wantedFolders.has(segment)) info.folders.add(segment);
  }
  for (const [pattern, isImport] of EDGES) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[2].replace(/[?#].*$/s, '');
      if (!/^\.\.?\//.test(specifier) || specifier.endsWith('/')) continue;
      const target = posix.normalize(posix.join(posix.dirname(path), specifier));
      if (target.startsWith('../')) continue;
      info.deps.push(target);
      if (isImport && !exists(target)) info.missing = true;
    }
  }
  return info;
}

function closureOf(test) {
  const seen = new Set([test]);
  const stack = [test];
  while (stack.length) {
    for (const dep of load(stack.pop()).deps) {
      if (!seen.has(dep)) {
        seen.add(dep);
        stack.push(dep);
      }
    }
  }
  return seen;
}

// (a) to (d), for every test file.
const tied = new Set();
const infos = [];
for (const suite of SUITES) {
  for (const test of tests[suite]) {
    const closure = closureOf(test);
    const info = { suite, test, first: Infinity, always: false };
    for (const kind of KINDS) info[kind] = new Set();
    for (const path of closure) {
      const part = load(path);
      if (part.wide || part.missing) info.always = true;
      for (const kind of KINDS) for (const value of part[kind]) info[kind].add(value);
    }
    changed.forEach((path, index) => {
      const reached =
        path === test ||
        closure.has(path) ||
        info.names.has(base(path)) ||
        [...hops.get(path)].some((name) => info.names.has(name)) ||
        (info.stems.has(stem(path)) && info.ends.has(extension(path))) ||
        ([...stemHops.get(path)].some((name) => info.names.has(name)) && info.ends.has(extension(path)));
      if (reached) {
        tied.add(path);
        info.first = Math.min(info.first, index);
      }
    });
    infos.push(info);
  }
}

// Helpers, fixtures, and what nothing above ties to a test file.
const wholeSuite = {};
changed.forEach((path, index) => {
  const suite = suiteOf(path);
  const name = base(path);
  if (suite && path.startsWith(`${suite}/test/`) && !TEST_NAME.test(name)) {
    wholeSuite[suite] ??= `${path}: a helper or fixture of the tests`;
  }
  if (tied.has(path) || PRETTIER_CONFIG.test(name)) return;
  if (suite && TEST_NAME.test(name) && !exists(path)) return; // a test file that is gone: nothing to run
  if (suite) {
    wholeSuite[suite] ??= `${path} reaches no test file`;
    return;
  }
  const folder = topFolder(path);
  const naming = folder ? infos.filter((info) => info.folders.has(folder)) : [];
  if (naming.length) {
    for (const info of naming) info.first = Math.min(info.first, index);
    return;
  }
  const why = folder ? `${path}: no test file names ${folder}` : `${path} reaches no test file`;
  for (const each of SUITES) wholeSuite[each] ??= why;
});

out.push(`job some ${changed.length} changed files`);
const config = changed.find((path) => PRETTIER_CONFIG.test(base(path)));
const present = changed.filter((path) => exists(path)?.isFile());
if (config) out.push(`prettier whole 0 ${config}: Prettier's configuration`);
else if (present.length) out.push(`prettier some ${present.length} ${present[0]}`, ...present.map((f) => `check ${f}`));
else out.push('prettier none 0 no changed file is left to check');

for (const suite of SUITES) {
  const total = tests[suite].length;
  if (wholeSuite[suite]) {
    out.push(`suite ${suite} whole ${total} ${total} ${wholeSuite[suite]}`);
    continue;
  }
  const picked = infos.filter((info) => info.suite === suite && (info.first < Infinity || info.always));
  if (!picked.length) {
    out.push(`suite ${suite} none 0 ${total} no test file here is reached`);
    continue;
  }
  const first = Math.min(...picked.map((info) => info.first));
  const why = first < Infinity ? changed[first] : 'only the test files that always run';
  out.push(`suite ${suite} some ${picked.length} ${total} ${why}`);
  for (const info of picked) out.push(`run ${suite} ${info.test.slice(suite.length + 1)}`);
}
console.log(out.join('\n'));
