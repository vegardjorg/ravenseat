// Gate INSP-67 (repo-guards, signature 517883457789): "e2eFiles: <n> E2E test file(s), baseline max <n> (<n> over)"
// went red 3 times in 3 tasks (ST-B, RESOLVE-GRANT-E2E-1, GITFLOW-2B, 18.12). The over-max red is the ratchet doing its
// job (E2E-RATCHET-1, owner 14.12): a track added a new E2E (spawn) test file, and the baseline in
// tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json is a ratchet file a track cannot raise on its own (the
// raises in its history came with an owner yes, 7e95137f2, 0b6696b73, 051b66abb). It is caught in the track's own precheck, the earliest
// point there is, so a new gate would add nothing. The guard chosen is an instruction line (in the KS-S59 report): new
// cases go into an existing E2E file or a unit test in tests/orchestrator/lib/__tests__; a new E2E file needs the
// owner's raise asked for (ravenseat question) before it is written. INSP-65 covers the under-max side.
// This file pins what the instruction relies on: the over-max red names the new file and the fix, and both cheap fixes
// (the case in an existing E2E file, or a plain unit test in lib/__tests__) are green without touching the baseline.
// Red on a minimal reproduction (a throw-away repo, max 1, a second spawn test file), green on each fix.
//
// A unit check (no process; a throw-away folder). Run: node --test tests/guards/insp-67.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_REL, checkE2eFiles } from '../../scripts/lib/e2eFiles.mjs';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-67-'));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
const put = (rel, text) => {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const drop = (rel) => fs.rmSync(path.join(repo, ...rel.split('/')), { force: true });

// A spawn test file is E2E in either folder (lib/__tests__ only by its spawn sign).
const SPAWN = "import { it } from 'vitest';\nimport { spawnSync } from 'node:child_process';\nit('runs', () => { spawnSync(process.execPath, ['-v']); });\n";
const UNIT = "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n";
const OLD = 'tests/orchestrator/__tests__/old.test.ts';
const NEW = 'tests/orchestrator/__tests__/grantFlow.test.ts';
const UNIT_FILE = 'tests/orchestrator/lib/__tests__/grantFlow.test.ts';

put(OLD, SPAWN);
put(BASELINE_REL, JSON.stringify({ max: 1, reasons: [] }));

test('red: a new E2E file over the baseline names itself and the fix', () => {
  put(NEW, SPAWN);
  const problems = checkE2eFiles(repo, [NEW]);
  drop(NEW);
  assert.match(problems[0] ?? '', /^e2eFiles: 2 E2E test file\(s\), baseline max 1 \(1 over\)$/, JSON.stringify(problems));
  assert.ok(problems.includes(`  new or changed E2E file: ${NEW}`), JSON.stringify(problems));
  assert.ok(problems.some((l) => /Fix: add the cases to an existing E2E file, or a unit test in lib\/__tests__/.test(l)));
});

test('green: the case in the existing E2E file, or a plain unit test in lib/__tests__, keeps the baseline', () => {
  put(OLD, `${SPAWN}it('the new case', () => {});\n`);
  assert.deepEqual(checkE2eFiles(repo, [OLD]), []);
  put(UNIT_FILE, UNIT);
  assert.deepEqual(checkE2eFiles(repo, [UNIT_FILE]), []);
  drop(UNIT_FILE);
});

test('red again: the same file in lib/__tests__ with a spawn in it is still an E2E file', () => {
  put(UNIT_FILE, SPAWN);
  const problems = checkE2eFiles(repo, [UNIT_FILE]);
  drop(UNIT_FILE);
  assert.match(problems[0] ?? '', /\(1 over\)$/, JSON.stringify(problems));
});
