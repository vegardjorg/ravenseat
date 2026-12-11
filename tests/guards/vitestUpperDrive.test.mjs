// Gate INSP-18 (signature 4457888bcd2a, the same class as DRIVE-CASE-1 / FR-82): a script that starts vitest must give
// it a root with an upper-case drive letter on Windows. From a lower-case one (c:\prosjekter\... after a worktree
// switch) vitest loads itself twice under two spellings of one path, and every file fails with "Vitest failed to find
// the runner". test-changed.mjs got the fix in DRIVE-CASE-1; test-phases.mjs (the full gate) did not, and went red 4
// times on 11.12 (QUEUE-ARCHIVE-1, PERM-6, REVIEW-HOLD-1, HOOK-TIMEOUT).
//
// The check reads the gate scripts' source: the ROOT they run vitest from (and test-phases.mjs's own path, which its
// phase child is started with) must go through upperDrive. Static on purpose: the bug shows only on Windows from a
// lower-case cwd, which a CI runner never has, and a real vitest run would take tens of seconds.
// Not checked here: scripts/redteam-report.mjs, which upper-cases its ROOT inline since the test audit of 11.12.
//
// Run: node --test tests/guards/vitestUpperDrive.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const OWN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// UPPER_DRIVE_ROOT points the check at another tree's scripts/, only for the red-first run on the code before the fix.
// It must hold scripts/test-phases.mjs, and the check says on stderr that it is set.
function rootUnderTest(env = process.env) {
  if (!env.UPPER_DRIVE_ROOT) return OWN;
  const r = path.resolve(env.UPPER_DRIVE_ROOT);
  if (!fs.existsSync(path.join(r, 'scripts', 'test-phases.mjs'))) throw new Error(`UPPER_DRIVE_ROOT must hold scripts/test-phases.mjs, got ${r}`);
  console.error(`vitestUpperDrive: UPPER_DRIVE_ROOT is set, checking ${r} instead of this tree`);
  return r;
}
const ROOT = rootUnderTest();
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** The right-hand side of `const <name> = ...;` in a script, or null. */
const rhs = (text, name) => new RegExp(`^const ${name} = (.+);$`, 'm').exec(text)?.[1] ?? null;

// The scripts the gates start vitest through (gates.full and test:changed). Add one here when a new one starts vitest.
const VITEST_STARTERS = ['scripts/test-changed.mjs', 'scripts/test-phases.mjs'];

for (const rel of VITEST_STARTERS) {
  test(`${rel}: vitest's root has an upper-case drive letter (upperDrive)`, () => {
    const r = rhs(src(rel), 'ROOT');
    assert.ok(r, `${rel} has no top-level "const ROOT = ...;"`);
    assert.match(r, /^upperDrive\(/, `${rel}: const ROOT = ${r}`);
  });
}

test('scripts/test-phases.mjs: the phase child is started with an upper-case script path, and vitest gets the root', () => {
  const text = src('scripts/test-phases.mjs');
  const self = rhs(text, 'SELF');
  assert.ok(self, 'no top-level "const SELF = ...;"');
  assert.match(self, /^upperDrive\(/, `const SELF = ${self}`);
  // Both phases' options name the root, so vitest never falls back to a cwd spelled another way.
  const opts = [...text.matchAll(/\{ root: ROOT, run: true, watch: false/g)];
  assert.equal(opts.length, 2, 'both startVitest option objects start with root: ROOT');
});

test('upperDrive upper-cases a lower-case drive on win32 and leaves the rest alone', async () => {
  const { upperDrive } = await import(pathToFileURL(path.join(OWN, 'scripts', 'test-changed.mjs')).href);
  assert.equal(upperDrive('c:\\prosjekter\\repo', 'win32'), 'C:\\prosjekter\\repo');
  assert.equal(upperDrive('C:\\x', 'win32'), 'C:\\x');
  assert.equal(upperDrive('c:/odd', 'linux'), 'c:/odd');
});
