// Gate INSP-65 (repo-guards, signature 68c74dcd5cf1): "e2eFiles: <n> E2E test file(s), baseline max <n>: lower max to
// <n> in tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json, so the drop is locked in" went red 6 times in 5
// tasks (PPM-2, REDTEAM-SLIM-1, TESTRAM-2, REDTEAM-UNIT-1, GUARD-RETIRE-B5b, 16.12 to 17.12). The baseline's history
// shows two causes: a change that retired or moved E2E files without lowering max in the same commit, and max edited
// out of order (raised before the new file was on the branch, or set from a count measured before another merge).
// Each red was the ratchet working; the lesson is an instruction (lower max in the same change, never raise it ahead
// of the file), given in the INSP-65 report. This file pins the guard path the lesson relies on: an under-max red names
// itself and the value to set on both gate rows. Before INSP-64 the quick gate (npm run test:guards) kept the bare
// "REPO GUARDS RED" header while the precheck row kept the e2eFiles line, so the same red also landed in INSP-64's
// mixed bucket (REDTEAM-SLIM-1 is in both). Red on a minimal reproduction (a throw-away repo with one E2E file and
// max 2, printed with the old header), green on scripts/precheck-guards.mjs redLines, and green once max is lowered.
//
// A unit check (no process; a throw-away folder). Run: node --test tests/guards/insp-65.test.mjs
import { test, after } from 'node:test';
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

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-65-'));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
const put = (rel, text) => {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
// One E2E file (E2E by its folder), and a baseline that still allows two: the retired file's slot was not given back.
put('tests/orchestrator/__tests__/a.test.ts', "import { it } from 'vitest';\nit('x', () => {});\n");
const baseline = (max) => put(BASELINE_REL, JSON.stringify({ max, reasons: [] }));

/** The two inspection excerpts of one red: the quick gate row (test:guards) and the precheck row (repo-guards). */
function excerpts(lines) {
  return {
    quick: FS.gateExcerpt({ command: 'npm run test:guards', output: lines.join('\n') }),
    precheck: P.rowErrors([{ name: 'repo-guards', status: 'RED', errors: lines }])['repo-guards'],
  };
}

const E2E_LINE = /e2eFiles: <n> E2E test file\(s\), baseline max <n>: lower max to <n> in /;

test('red: under max, printed with the old bare header, the quick gate row does not name the e2eFiles failure', () => {
  baseline(2);
  const problems = checkE2eFiles(repo);
  assert.equal(problems.length, 1, JSON.stringify(problems));
  const x = excerpts([OLD_HEADER, ...problems]);
  assert.doesNotMatch(x.quick, E2E_LINE, 'the reproduction must show the bare header as the quick excerpt');
  assert.match(x.precheck, E2E_LINE);
});

test('green: with redLines both gate rows name the under-max red and its fix; a lowered max is green', () => {
  baseline(2);
  const problems = checkE2eFiles(repo);
  const x = excerpts(redLines(problems));
  assert.match(x.precheck, E2E_LINE);
  assert.match(x.quick, E2E_LINE);
  assert.match(problems[0], /lower max to 1 in /, 'the line gives the exact value to set');
  baseline(1);
  assert.deepEqual(checkE2eFiles(repo), []);
});
