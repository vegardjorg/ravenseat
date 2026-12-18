// Gates INSP-64 and INSP-65 (npm run test:guards): the repo-guards red names itself on both gate rows.
// TEST-CONSOLIDATE-1 (test audit 18.12) merged INSP-65's file into this one: both pin scripts/precheck-guards.mjs redLines
// against the quick gate row and the precheck row.
//
// INSP-64 (signature a23a5556f7cd): "REPO GUARDS RED (the same checks the guard tests make, caught here before
// commit):" was the first error line of 5 red quick gates in 5 tasks (UXD-6, REDTEAM-SLIM-1, B8-5, SPLIT-GATES-1,
// AUD-B3-6F, 17.12). That line is the header scripts/precheck-guards.mjs printed above its problems: it names no
// failure, so every repo guard red (e2eFiles, hermeticEnv, renameGuard, noRawQueueSeed) through the quick gate was one
// signature, "failed 5 times the same way", and the same red was counted again under its own precheck signature
// (REDTEAM-SLIM-1 is in INSP-65 too). INSP-33 fixed the precheck row (lib/gatePrecheck.js rowErrors skips the header);
// the quick gate row reads lib/failureSignature.js gateExcerpt (orchestratorHelp.firstErrorLine), which took the header.
// The fix: precheck-guards' first red line names the first problem (redLines), so both rows keep the failure itself.
// Red on a minimal reproduction (the old header shape: two different guards, one excerpt), green on redLines.
//
// INSP-65 (repo-guards, signature 68c74dcd5cf1): "e2eFiles: <n> E2E test file(s), baseline max <n>: lower max to <n> in
// tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json, so the drop is locked in" went red 6 times in 5 tasks
// (PPM-2, REDTEAM-SLIM-1, TESTRAM-2, REDTEAM-UNIT-1, GUARD-RETIRE-B5b, 16.12 to 17.12). The baseline's history shows two
// causes: a change that retired or moved E2E files without lowering max in the same commit, and max edited out of
// order (raised before the new file was on the branch, or set from a count measured before another merge). Each red was
// the ratchet working; the lesson is an instruction (lower max in the same change, never raise it ahead of the file),
// given in the INSP-65 report. These tests pin the guard path the lesson relies on: an under-max red names itself and
// the value to set on both gate rows. Red on a minimal reproduction (a throw-away repo with one E2E file and max 2,
// printed with the old header), green on redLines, and green once max is lowered.
//
// A unit check (no process; INSP-65 uses one throw-away folder, made before its tests and removed after them).
// Run: node --test tests/guards/insp-64.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { BASELINE_REL, checkE2eFiles } from '../../scripts/lib/e2eFiles.mjs';
import { redLines } from '../../scripts/precheck-guards.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const LIB = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib');
const FS = require(path.join(LIB, 'failureSignature.js'));
const P = require(path.join(LIB, 'gatePrecheck.js'));

const OLD_HEADER = 'REPO GUARDS RED (the same checks the guard tests make, caught here before commit):';

/** The quick gate's excerpt for a red `npm run test:guards` whose output holds these lines. */
const quickExcerpt = (lines) => FS.gateExcerpt({ command: 'npm run test:guards', output: lines.join('\n') });
/** The precheck row's line for a red repo-guards check with these lines. */
const precheckLine = (lines) => P.rowErrors([{ name: 'repo-guards', status: 'RED', errors: lines }])['repo-guards'];

// ---------------------------------------------------------------------------------------------------------------------
// INSP-64: the bare header
// ---------------------------------------------------------------------------------------------------------------------

const E2E = 'e2eFiles: 358 E2E test file(s), baseline max 361: lower max to 358 in tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json, so the drop is locked in';
const SEED = 'noRawQueueSeed: tests/orchestrator/__tests__/applyCli.test.ts: 1 raw queue write(s), baseline 0';

test('INSP-64 red: with the old bare header, two different guard reds are one quick-gate signature', () => {
  // The minimal reproduction of the shape before INSP-64; the header is the first line the gate row keeps.
  const a = quickExcerpt([OLD_HEADER, E2E]);
  const b = quickExcerpt([OLD_HEADER, SEED]);
  assert.equal(a, b, 'the reproduction must show the merged signature');
});

test('INSP-64 green: redLines names the failure first, so each guard red is its own signature on both gate rows', () => {
  const e2e = redLines([E2E]);
  const seed = redLines([SEED, E2E]);
  assert.match(quickExcerpt(e2e), /e2eFiles: <n> E2E test file\(s\), baseline max <n>/);
  assert.match(quickExcerpt(seed), /noRawQueueSeed: /);
  assert.notEqual(quickExcerpt(e2e), quickExcerpt(seed));
  // The precheck row (INSP-33) still names the guard, and the e2e red there reads the same as in the quick gate.
  assert.match(precheckLine(e2e), /e2eFiles: <n> E2E test file\(s\)/);
  assert.match(precheckLine(seed), /noRawQueueSeed: /);
  // Every problem is still printed, in order, after the two lead lines.
  assert.deepEqual(seed.slice(2), [SEED, E2E]);
});

// ---------------------------------------------------------------------------------------------------------------------
// INSP-65: the e2eFiles under-max red (a throw-away repo; the tests below run in order and share it)
// ---------------------------------------------------------------------------------------------------------------------

let repo = null;
const put = (rel, text) => {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const baseline = (max) => put(BASELINE_REL, JSON.stringify({ max, reasons: [] }));
before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-65-'));
  // One E2E file (E2E by its folder), and a baseline that still allows two: the retired file's slot was not given back.
  put('tests/orchestrator/__tests__/a.test.ts', "import { it } from 'vitest';\nit('x', () => {});\n");
});
after(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
});

/** The two inspection excerpts of one red: the quick gate row (test:guards) and the precheck row (repo-guards). */
const excerpts = (lines) => ({ quick: quickExcerpt(lines), precheck: precheckLine(lines) });

const E2E_LINE = /e2eFiles: <n> E2E test file\(s\), baseline max <n>: lower max to <n> in /;

test('INSP-65 red: under max, printed with the old bare header, the quick gate row does not name the e2eFiles failure', () => {
  baseline(2);
  const problems = checkE2eFiles(repo);
  assert.equal(problems.length, 1, JSON.stringify(problems));
  const x = excerpts([OLD_HEADER, ...problems]);
  assert.doesNotMatch(x.quick, E2E_LINE, 'the reproduction must show the bare header as the quick excerpt');
  assert.match(x.precheck, E2E_LINE);
});

test('INSP-65 green: with redLines both gate rows name the under-max red and its fix; a lowered max is green', () => {
  baseline(2);
  const problems = checkE2eFiles(repo);
  const x = excerpts(redLines(problems));
  assert.match(x.precheck, E2E_LINE);
  assert.match(x.quick, E2E_LINE);
  assert.match(problems[0], /lower max to 1 in /, 'the line gives the exact value to set');
  baseline(1);
  assert.deepEqual(checkE2eFiles(repo), []);
});

// cicd-RV100 (reviewer-gap#1:L2): the max-drift cause itself, not only the header shape. A change moves an E2E file out
// of the E2E folders and leaves max alone: red with the value to set. The same change with max lowered is green.
test('INSP-65 cause: moving an E2E file out without lowering max goes red; lowering max in the same change is green', () => {
  put('tests/orchestrator/__tests__/b.test.ts', "import { it } from 'vitest';\nit('y', () => {});\n");
  baseline(2);
  assert.deepEqual(checkE2eFiles(repo), [], 'two E2E files at max 2 is the green start');
  const from = path.join(repo, 'tests', 'orchestrator', '__tests__', 'b.test.ts');
  const to = path.join(repo, 'tests', 'unit', 'b.test.ts');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  const red = checkE2eFiles(repo);
  assert.equal(red.length, 1, JSON.stringify(red));
  assert.match(red[0], /1 E2E test file\(s\), baseline max 2: lower max to 1 in /);
  baseline(1);
  assert.deepEqual(checkE2eFiles(repo), []);
});
