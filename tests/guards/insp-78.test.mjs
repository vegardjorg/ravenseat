// Gate INSP-78 (repo-guards, signature 517883457789): "e2eFiles: <n> E2E test file(s), baseline max <n> (<n> over)" kept
// coming after INSP-67 chose an instruction line (23 reds in 22 tasks, 18.12 to 22.12). The ratchet itself is right and
// already runs in the track's own precheck, the earliest point there is. What INSP-67 did not pin is how the two checks
// on a new lib test file meet: the lint rule test-level/no-spawn-in-unit-tests offers a /* e2e-ok: <reason> */ mark as a
// way out, and a file marked so passes the lint but is still an E2E file, so the ratchet goes red right after.
// This file pins that on the real code of both checks: red on the marked file (the lint silent, the ratchet over max and
// naming the file), green when the case moves to an existing E2E file or the new file holds only pure logic.
// Not caught: a raise of max with a reason, which is the owner's call. This gate stops no track from writing a new E2E
// file; it keeps the two checks agreeing on one. Nor is it shown that the mark caused the 23 reds.
//
// A unit check (no process; a throw-away folder). Run: node --test tests/guards/insp-78.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Linter } from 'eslint';

import { BASELINE_REL, checkE2eFiles } from '../../scripts/lib/e2eFiles.mjs';
import { configs, REPO_ROOT } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-78-'));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
const put = (rel, text) => {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

const OLD = 'tests/orchestrator/__tests__/old.test.ts';
const NEW = 'tests/orchestrator/lib/__tests__/rowsInsp78.test.ts';
const SPAWN =
  "import { it } from 'vitest';\nimport { spawnSync } from 'node:child_process';\nit('runs', () => { spawnSync(process.execPath, ['-v']); });\n";
const MARKED = `/* e2e-ok: runs the queue CLI */\n${SPAWN}`;
const PURE = "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n";

put(OLD, SPAWN);
put(BASELINE_REL, JSON.stringify({ max: 1, reasons: [] }));

/** The lint rule's errors for the new lib test file with this text. */
const lint = (text) =>
  new Linter({ cwd: REPO_ROOT })
    .verify(text, configs, { filename: path.join(REPO_ROOT, ...NEW.split('/')) })
    .filter((m) => m.ruleId === 'test-level/no-spawn-in-unit-tests');

/** The ratchet's problems with the new file holding this text. */
function ratchet(text) {
  put(NEW, text);
  try {
    return checkE2eFiles(repo, [NEW]);
  } finally {
    fs.rmSync(path.join(repo, ...NEW.split('/')));
  }
}

test('red: a new lib test file marked e2e-ok passes the lint and is still one over the baseline', () => {
  assert.equal(lint(SPAWN).length > 0, true, 'unmarked, the lint stops it first');
  assert.deepEqual(lint(MARKED), []);
  const problems = ratchet(MARKED);
  assert.equal(problems[0], 'e2eFiles: 2 E2E test file(s), baseline max 1 (1 over)', JSON.stringify(problems));
  assert.ok(problems.includes(`  new or changed E2E file: ${NEW}`), JSON.stringify(problems));
  assert.ok(problems.some((l) => /Fix: add the cases to an existing E2E file, or a unit test/.test(l)), JSON.stringify(problems));
});

test('green: the case in the existing E2E file keeps the count', () => {
  put(OLD, `${SPAWN}it('the new case', () => { spawnSync(process.execPath, ['-p', '1']); });\n`);
  assert.deepEqual(checkE2eFiles(repo, [OLD]), []);
});

test('green (near misses): a pure new file, also one that names a process start only in a comment or a string', () => {
  for (const text of [PURE, `// no spawnSync( here\n${PURE}`, `${PURE}const says = 'spawnSync(x) is for E2E files';\n`]) {
    assert.deepEqual(lint(text), []);
    assert.deepEqual(ratchet(text), []);
  }
});
