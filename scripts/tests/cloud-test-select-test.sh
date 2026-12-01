#!/usr/bin/env bash
#
# Tests which cloud test files a change reaches (scripts/ci/cloud-tests.sh --plan and
# scripts/ci/cloud-test-select.mjs) against a temporary repository with three tiny suites. Only the plan runs, no
# test. Run: scripts/tests/cloud-test-select-test.sh

set -euo pipefail

CI="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ci" && pwd)"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
REPO="$WORK/repo"
fails=0
checks=0

check() { # description, output, line (a whole line of it, or its start with a trailing *), want (yes|no)
  local got=no line
  checks=$((checks + 1))
  while IFS= read -r line; do
    # shellcheck disable=SC2053 # the pattern is the point
    if [[ "$line" == $3 ]]; then got=yes; fi
  done <<< "$2"
  if [ "$got" != "$4" ]; then
    echo "FAIL: $1 (wanted a line '$3': $4)"
    fails=$((fails + 1))
  fi
}

put() { # file, content
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%s\n' "$2" > "$REPO/$1"
}

plan() { # LOCALCI_WHOLE, then the changed files, one per argument
  local whole="$1"
  shift
  printf '%s\n' "$@" | sed '/^$/d' > "$WORK/changed"
  (
    unset LOCALCI_RUN_DIR
    LOCALCI_WHOLE="$whole" LOCALCI_CHANGED="$WORK/changed" bash "$REPO/scripts/ci/cloud-tests.sh" --plan
  )
}

# The scripts find their repository from their own place, so copies sit in the temporary one.
mkdir -p "$REPO/scripts/ci"
cp "$CI/cloud-tests.sh" "$CI/cloud-test-select.mjs" "$REPO/scripts/ci/"

# a.test.mjs reaches b.mjs only through a.mjs, a2.mjs and a3.mjs: more steps than an import and a name (rule (c))
# can bridge, so only the imports, followed step by step, reach it. lazy.test.mjs reaches deep.mjs in three.
put cloud/api/src/a.mjs "import { a2 } from './a2.mjs';
export const a = a2;"
put cloud/api/src/a2.mjs "import { a3 } from './a3.mjs';
export const a2 = () => a3();"
put cloud/api/src/a3.mjs "import { b } from './b.mjs';
export const a3 = () => b();"
put cloud/api/src/b.mjs "export const b = () => 1;"
put cloud/api/src/c.mjs "export const c = 3;"
put cloud/api/src/d.mjs "import { gone } from './gone.mjs';
export const d = gone;"
put cloud/api/src/lazy.mjs "import { mid } from './mid.mjs';
export const lazy = mid;"
put cloud/api/src/mid.mjs "import { deep } from './deep.mjs';
export const mid = deep;"
put cloud/api/src/deep.mjs "export const deep = 1;"
put cloud/api/src/orphan.mjs "export const orphan = 1;"
# A data file that names h.mjs only by its stem, which handlers.test.mjs makes a module's name of (stack.test.mjs
# reads it too, but makes no name ending in .mjs). It holds h2 only on a comment line, and handle only inside a longer
# word. h.test.mjs imports h.mjs, h2.mjs and handle.mjs, so all three are tied to a test file and no whole suite runs.
put cloud/api/src/h.mjs "export const handler = () => 1;"
put cloud/api/src/h2.mjs "export const handler = () => 2;"
put cloud/api/src/handle.mjs "export const handle = 3;"
put cloud/infra/template.yaml "# h2 is named in a comment only.
Resources:
  HFn:
    Properties:
      Handler: h.handler"
put cloud/api/test/handlers.test.mjs "import { readFileSync } from 'node:fs';
const template = readFileSync(new URL('../../infra/template.yaml', import.meta.url), 'utf8');
for (const [, handler] of template.matchAll(/Handler: (\\w+)\\./g)) console.log(\`\${handler}.mjs\`);"
put cloud/api/test/stack.test.mjs "const TEMPLATE = 'template.yaml';"
put cloud/api/test/h.test.mjs "import { handler } from '../src/h.mjs';
import { handler as other } from '../src/h2.mjs';
import { handle } from '../src/handle.mjs';"
put cloud/api/test/a.test.mjs "import {
  a,
} from '../src/a.mjs';
a();"
put cloud/api/test/b.test.mjs "import { b } from '../src/b.mjs';"
put cloud/api/test/c.test.mjs "import { c } from '../src/c.mjs';
import { help } from './helper.mjs';"
put cloud/api/test/d.test.mjs "import { d } from '../src/d.mjs';"
put cloud/api/test/lazy.test.mjs "const { lazy } = await import('../src/lazy.mjs?x');"
put cloud/api/test/run.test.mjs "import { execFileSync } from 'node:child_process';"
put cloud/api/test/docs.test.mjs "const GUIDE = new URL('../../../docs/guide.md', import.meta.url);"
put cloud/api/test/helper.mjs "export const help = 1;"
put cloud/web/src/site/assets/fleet.js "export const fleet = 1;"
put cloud/web/src/site/assets/app.js "export const load = () => import('./fleet.js');"
put cloud/web/src/site/assets/map.js "/**
 * Draws what fleet.js says.
 */
export const map = 1;"
put cloud/web/src/site/assets/versions.json "{}"
put cloud/web/test/page.mjs "export const FLEET = 'fleet.js';"
put cloud/web/test/fleet.test.mjs "import { FLEET } from './page.mjs';"
put cloud/web/test/other.test.mjs "export const other = 1;"
put cloud/web/test/app.test.mjs "const APP = 'app.js';"
put cloud/web/test/map.test.mjs "const MAP = 'map.js';"
put cloud/web/test/data.test.mjs "for (const name of ['versions']) console.log(\`\${name}.json\`);"
put cloud/web/test/word.test.mjs "const route = 'versions';"
put cloud/dev/dev.test.mjs "import { b } from '../api/src/b.mjs';"
put docs/guide.md "A guide."
put docs/other.md "Another."
put tools/x.py "x = 1"
put .prettierrc.json "{}"
git -C "$REPO" init -q
git -C "$REPO" add -A
git -C "$REPO" -c user.email=t@example.com -c user.name=t -c commit.gpgsign=false commit -q -m base

out=$(plan 0 cloud/api/src/b.mjs)
check "a module: its test" "$out" "run cloud/api test/b.test.mjs" yes
check "a module: the test of a module that imports it, on several lines" "$out" "run cloud/api test/a.test.mjs" yes
check "a module: in another suite" "$out" "run cloud/dev dev.test.mjs" yes
check "a module: not a test whose import has a query" "$out" "run cloud/api test/lazy.test.mjs" no
check "a module: not the others" "$out" "run cloud/api test/c.test.mjs" no
check "a module: not the website's" "$out" "run cloud/web test/other.test.mjs" no
check "a module: no whole suite" "$out" "suite * whole *" no
check "a module: Prettier on it" "$out" "check cloud/api/src/b.mjs" yes
check "a module: not a test that makes module names from a data file without its stem" "$out" \
  "run cloud/api test/handlers.test.mjs" no
check "a module: the note" "$out" "note 5 of 19 test files, Prettier given 1 changed file" yes
check "a test that starts programs is always in" "$out" "run cloud/api test/run.test.mjs" yes

out=$(plan 0 cloud/api/src/h.mjs)
check "a module a data file names by its stem: the test that makes its name from that file" "$out" \
  "run cloud/api test/handlers.test.mjs" yes
check "a module a data file names by its stem: its own test" "$out" "run cloud/api test/h.test.mjs" yes
check "a module a data file names by its stem: not a test that reads the file but makes no such name" "$out" \
  "run cloud/api test/stack.test.mjs" no
check "a module a data file names by its stem: no whole suite" "$out" "suite * whole *" no

out=$(plan 0 cloud/api/src/h2.mjs)
check "a stem in a comment of a data file only: not the test that reads that file" "$out" \
  "run cloud/api test/handlers.test.mjs" no
check "a stem in a comment of a data file only: its own test" "$out" "run cloud/api test/h.test.mjs" yes
check "a stem in a comment of a data file only: no whole suite" "$out" "suite * whole *" no

out=$(plan 0 cloud/api/src/handle.mjs)
check "a stem inside a longer word of a data file only: not the test that reads that file" "$out" \
  "run cloud/api test/handlers.test.mjs" no
check "a stem inside a longer word of a data file only: its own test" "$out" "run cloud/api test/h.test.mjs" yes

out=$(plan 0 cloud/api/test/helper.mjs)
check "a helper: its suite whole" "$out" "suite cloud/api whole *" yes
check "a helper: not the other suites" "$out" "suite cloud/web whole *" no

out=$(plan 0 cloud/web/src/site/assets/fleet.js)
check "a site script: the tests of the helper that names it" "$out" "run cloud/web test/fleet.test.mjs" yes
check "a site script: the tests of a script that imports it" "$out" "run cloud/web test/app.test.mjs" yes
check "a site script: not through a comment" "$out" "run cloud/web test/map.test.mjs" no
check "a site script: not the others" "$out" "run cloud/web test/other.test.mjs" no

out=$(plan 0 cloud/web/src/site/assets/versions.json)
check "a name made of parts" "$out" "run cloud/web test/data.test.mjs" yes
check "the same word, no name made of it" "$out" "run cloud/web test/word.test.mjs" no

out=$(plan 0 docs/guide.md)
check "a named document: its test" "$out" "run cloud/api test/docs.test.mjs" yes
check "a named document: not the others" "$out" "run cloud/api test/c.test.mjs" no
check "a named document: no whole suite" "$out" "suite * whole *" no
check "a named document: the test that starts programs" "$out" "run cloud/api test/run.test.mjs" yes

out=$(plan 0 docs/other.md)
check "an unnamed document: the tests that name its folder" "$out" "run cloud/api test/docs.test.mjs" yes
check "an unnamed document: not the others" "$out" "run cloud/api test/c.test.mjs" no
check "an unnamed document: no whole suite" "$out" "suite * whole *" no

out=$(plan 0 tools/x.py)
check "a file whose folder no test names: every suite whole" "$out" "suite cloud/web whole *" yes

out=$(plan 0 cloud/api/src/orphan.mjs)
check "a module no test reaches: its suite whole" "$out" "suite cloud/api whole *" yes
check "a module no test reaches: not the other suites" "$out" "suite cloud/web whole *" no

out=$(plan 0 scripts/ci/local-ci.sh)
check "the runner: the whole job" "$out" "job whole scripts/ci/local-ci.sh changed" yes
check "the runner: the note" "$out" "note whole: scripts/ci/local-ci.sh changed" yes

out=$(plan 0 .prettierrc.json)
check "Prettier's configuration: Prettier whole" "$out" "prettier whole *" yes
check "Prettier's configuration: not the tests" "$out" "run cloud/api test/a.test.mjs" no
check "Prettier's configuration: no whole suite" "$out" "suite * whole *" no

out=$(plan 0 cloud/api/src/deep.mjs)
check "import('...?x')" "$out" "run cloud/api test/lazy.test.mjs" yes
check "import('...?x'): not the others" "$out" "run cloud/api test/b.test.mjs" no
check "import('...?x'): no whole suite" "$out" "suite * whole *" no

out=$(plan 0 cloud/api/src/gone.mjs)
check "a deleted module: its importers' tests" "$out" "run cloud/api test/d.test.mjs" yes
check "a deleted module: by its path" "$out" "suite cloud/api some * cloud/api/src/gone.mjs" yes
check "a deleted module: nothing for Prettier" "$out" "prettier none *" yes

out=$(plan 1 cloud/api/src/b.mjs)
check "--all or --whole" "$out" "job whole --all or --whole" yes
out=$(plan 0 "")
check "an empty list" "$out" "job whole no list of the changed files" yes

if [ "$fails" -gt 0 ]; then
  echo "$fails of $checks checks failed"
  exit 1
fi
echo "All $checks checks passed."
