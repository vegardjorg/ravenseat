// Gate INSP-69 (local eslint, signature cb790b50de59): "'child_process' moves every test in this file to the E2E fork
// pool" went red in 2 tasks (RESOLVE-HELP-1, PARK-DEP-CHECK-1, 17.12 to 18.12). Each track wrote a CLI test (a
// child_process import and an execFileSync or runNode run of the queue CLI) into a unit-pool lib test file, met the rule
// at its precheck, and spent a fix round on the way out: PARK-DEP-CHECK-1 first marked a new file e2e-ok, then moved the
// cases into the existing E2E file for the command (queueFocus.test.ts, in the rule's BASELINE) because a new E2E file
// also counts against the e2eFiles ratchet. The rule is right and is already the earliest gate; the lesson is an
// instruction (a CLI case goes into the command's existing E2E file), given in the INSP-69 report. This file pins the
// gate and both ways out on the real rule (eslint-rules/no-spawn-in-unit-tests.mjs, as eslint.config.js loads it): red
// on a minimal reproduction (a child_process import and a run in a new lib test file), green on the fixed forms (the
// same cases in an E2E file of the BASELINE, or the file marked /* e2e-ok: <reason> */), a pure file green unmarked.
//
// Pure: ESLint's Linter in memory, no process, no file written.
// Run: node --test tests/guards/insp-69.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Linter } from 'eslint';
import { BASELINE, configs, REPO_ROOT } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const LIB = path.join(REPO_ROOT, 'tests', 'orchestrator', 'lib', '__tests__');
const RULE = 'test-level/no-spawn-in-unit-tests';
// The shape both tracks wrote: the CLI run through child_process beside the pure cases.
const CLI_CASE =
  "import { it, expect } from 'vitest';\n" +
  "import { execFileSync } from 'node:child_process';\n" +
  "it('park lists dependents', () => { expect(execFileSync(process.execPath, ['queue.mjs', 'park', 'A'])).toBeTruthy(); });\n";
const PURE_CASE = "import { it, expect } from 'vitest';\nit('lists dependents', () => { expect([1].length).toBe(1); });\n";

/** The rule's messages for a lib test file with this name and text, through the flat config the repo uses. */
function lint(name, text) {
  const linter = new Linter({ cwd: REPO_ROOT });
  return linter.verify(text, configs, { filename: path.join(LIB, name) }).filter((m) => m.ruleId === RULE);
}

test('red: a child_process CLI case in a new lib test file fails the lint, and the message names both ways out', () => {
  const out = lint('parkDepsInsp69.test.ts', CLI_CASE);
  assert.ok(out.length >= 1, JSON.stringify(out));
  assert.ok(out.every((m) => m.severity === 2), 'errors, so the precheck stops');
  assert.match(out[0].message, /'node:child_process' moves every test in this file to the E2E fork pool/);
  assert.match(out[0].message, /E2E test file/);
  assert.match(out[0].message, /\/\* e2e-ok: <reason> \*\//);
});

test('green: the same case in the command\'s existing E2E file (BASELINE) passes', () => {
  // PARK-DEP-CHECK-1's way out: queueFocus.test.ts is an E2E file the rule already knows.
  assert.ok(BASELINE.includes('queueFocus.test.ts'), 'the E2E file the fix moved into is in BASELINE');
  assert.deepEqual(lint('queueFocus.test.ts', CLI_CASE), []);
});

test('green: the file marked e2e-ok passes, and a pure file needs no mark', () => {
  assert.deepEqual(lint('parkDepsInsp69.test.ts', `/* e2e-ok: runs the queue CLI */\n${CLI_CASE}`), []);
  assert.deepEqual(lint('parkDepsInsp69.test.ts', PURE_CASE), []);
});
