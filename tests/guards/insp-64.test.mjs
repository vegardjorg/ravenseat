// Gate INSP-64 (npm run test:guards, signature a23a5556f7cd): "REPO GUARDS RED (the same checks the guard tests make,
// caught here before commit):" was the first error line of 5 red quick gates in 5 tasks (UXD-6, REDTEAM-SLIM-1, B8-5,
// SPLIT-GATES-1, AUD-B3-6F, 17.12). That line is the header scripts/precheck-guards.mjs printed above its problems: it
// names no failure, so every repo guard red (e2eFiles, hermeticEnv, renameGuard, noRawQueueSeed) through the quick gate
// was one signature, "failed 5 times the same way", and the same red was counted again under its own precheck signature
// (REDTEAM-SLIM-1 is in INSP-65 too). INSP-33 fixed the precheck row (lib/gatePrecheck.js rowErrors skips the header);
// the quick gate row reads lib/failureSignature.js gateExcerpt (orchestratorHelp.firstErrorLine), which took the header.
// The fix: precheck-guards' first red line names the first problem (redLines), so both rows keep the failure itself.
// Red on a minimal reproduction (the old header shape: two different guards, one excerpt), green on redLines.
//
// A unit check (no process). Run: node --test tests/guards/insp-64.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { redLines } from '../../scripts/precheck-guards.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const LIB = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib');
const FS = require(path.join(LIB, 'failureSignature.js'));
const P = require(path.join(LIB, 'gatePrecheck.js'));

const OLD_HEADER = 'REPO GUARDS RED (the same checks the guard tests make, caught here before commit):';
const E2E = 'e2eFiles: 358 E2E test file(s), baseline max 361: lower max to 358 in tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json, so the drop is locked in';
const SEED = 'noRawQueueSeed: tests/orchestrator/__tests__/applyCli.test.ts: 1 raw queue write(s), baseline 0';

/** The quick gate's excerpt for a red `npm run test:guards` whose output holds these lines. */
const quickExcerpt = (lines) => FS.gateExcerpt({ command: 'npm run test:guards', output: lines.join('\n') });
/** The precheck row's line for a red repo-guards check with these lines. */
const precheckLine = (lines) => P.rowErrors([{ name: 'repo-guards', status: 'RED', errors: lines }])['repo-guards'];

test('red: with the old bare header, two different guard reds are one quick-gate signature', () => {
  // The minimal reproduction of the shape before INSP-64; the header is the first line the gate row keeps.
  const a = quickExcerpt([OLD_HEADER, E2E]);
  const b = quickExcerpt([OLD_HEADER, SEED]);
  assert.equal(a, b, 'the reproduction must show the merged signature');
});

test('green: redLines names the failure first, so each guard red is its own signature on both gate rows', () => {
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
