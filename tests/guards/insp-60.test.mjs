// Gate INSP-60 (CI shard 1/3, signature 02011ba0449f): secretScan.test.ts "asks on a plain push of the base branch
// with a secret in it" went red in CI 4 times on 2 commits (CI-ae5b9bc, CI-d9312cb, 17.12). The cause each time: a
// behaviour change in lib/pushGuard.js (general-RV2, 03f2a6847: a subagent keeps the base-push deny) that the hook
// test pins only through a spawned hook-push-guard.mjs. The test imports neither file, so an import-graph pick
// (vitest related) never runs it for a pushGuard.js change, and the track's targeted run stayed green while CI went red.
// scripts/test-changed.mjs follows name mentions for exactly this case (a test that spawns a hook by its file name).
// This file pins that edge on the real files: a pushGuard.js change must pick secretScan.test.ts. Red on a minimal
// reproduction (the same test with the hook named only through a computed name, which the picker cannot see), green on
// the real text.
// What it does not cover (cicd-RV102, review of KS-S50): the red recurred because a track ran only its own test files,
// not the picker's pick, and no test can make a track run more. This file only keeps the pick right for when it is
// used (the receive and batch gates, test-changed --gate); the other half is the review point in the KS-S59 report:
// a change to a lib a hook loads names the hook's spawn test in its targeted run.
//
// Pure: a few file reads and the picker's pure selectTests; no process.
// Run: node --test tests/guards/insp-60.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectTests } from '../../scripts/test-changed.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const LIB = 'plugin/scripts/orchestrator/lib/pushGuard.js';
const HOOK = 'plugin/scripts/orchestrator/hook-push-guard.mjs';
const TEST = 'tests/orchestrator/lib/__tests__/secretScan.test.ts';
const OTHER = 'tests/orchestrator/lib/__tests__/reviewFindings.test.ts';

/** The tests the picker gives for a pushGuard.js change, over the real config, hook and lib with this test text. */
function pickFor(testText) {
  const files = new Map([
    ['vitest.config.mjs', read('vitest.config.mjs')],
    [HOOK, read(HOOK)],
    [LIB, read(LIB)],
    [TEST, testText],
    [OTHER, read(OTHER)],
  ]);
  const r = selectTests({ changed: [{ path: LIB, status: 'M' }], files, maxShare: 1 });
  return { mode: r.mode, tests: r.tests ?? [] };
}

test('red: a hook test that names the hook only through a computed name is not picked for a pushGuard.js change', () => {
  const real = read(TEST);
  // Every mention goes (a test file's whole text counts, comments and titles too); the spawn gets a computed name.
  const hidden = real
    .replace("'hook-push-guard.mjs'", "['hook', 'push', 'guard'].join('-') + '.mjs'")
    .replaceAll('hook-push-guard.mjs', 'the push hook');
  assert.notEqual(hidden, real, 'the reproduction must hide the hook name');
  const r = pickFor(hidden);
  assert.ok(!r.tests.includes(TEST), `the reproduction should not be picked: ${JSON.stringify(r)}`);
});

// The pin is on the picker edge, not on what a track runs (see the header): green here means the pick is right.
test('green: the real secretScan.test.ts is picked for a pushGuard.js change, through the hook it spawns', () => {
  const r = pickFor(read(TEST));
  assert.notEqual(r.mode, 'full', 'the pick must be targeted, not the whole suite');
  assert.ok(r.tests.includes(TEST), JSON.stringify(r));
  assert.ok(!r.tests.includes(OTHER), 'an unrelated test stays out');
});
