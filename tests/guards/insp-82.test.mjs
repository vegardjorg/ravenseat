// Gate INSP-82 (repo-guards, signature 4bb68e41085f): "spawnSync: env variable env copies process.env and drops
// nothing" went red in 2 tasks on 22.12 (LOWS-REVIEW-1, LOWS-LIST-1). Both added a CLI case to queueFindings.test.ts
// and copied the file's own `const env = { ...process.env, QUEUE_FOLDER: ... }`, so the child also got the caller's
// GIT_*, HOME and RAVENSEAT_*. The precheck is already the earliest gate, and e06e7a119 took the bad pattern out of the
// file with cleanEnvNoGit (tests/orchestrator/__tests__/helpers/runNode.ts). The file's entry in
// hermeticEnv.baseline.json stayed at 2, so two new copies would have passed: INSP-82 removed it.
// scripts/__tests__/precheckGuards.test.mjs pins only the "no env option" form through the precheck; this file pins the
// variable form, with the repo's own baselines: red on the lines before e06e7a119 (also when the stale entry comes
// back), green on the lines after it, and the real file stays at zero hits.
//
// In process, one temp folder. Run: node --test tests/guards/insp-82.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFiles } from '../../scripts/precheck-guards.mjs';
import { scanHermetic } from '../../scripts/lib/repoGuardScans.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REL = 'tests/orchestrator/lib/__tests__/queueFindings.test.ts';
const BASELINES = 'tests/orchestrator/__tests__/redteam';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-insp82-'));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
fs.mkdirSync(path.join(repo, BASELINES), { recursive: true });
for (const f of ['hermeticEnv', 'rawQueueSeed', 'renameAllowed'])
  fs.copyFileSync(path.join(REPO, BASELINES, `${f}.baseline.json`), path.join(repo, BASELINES, `${f}.baseline.json`));

/** The precheck's repo-guards lines for this text as the test file REL. */
function guard(text) {
  fs.mkdirSync(path.dirname(path.join(repo, REL)), { recursive: true });
  fs.writeFileSync(path.join(repo, REL), text);
  return checkFiles([REL], repo);
}
const withEnv = (env) =>
  [
    "import { spawnSync } from 'node:child_process';",
    `const env = ${env};`,
    "const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], { encoding: 'utf8', env, cwd: folder });",
    '',
  ].join('\n');

test('INSP-82 red: a child env that copies process.env and drops nothing stops the precheck', () => {
  const out = guard(withEnv('{ ...process.env, QUEUE_FOLDER: folder }'));
  assert.equal(out[0], `hermeticEnv: ${REL}: 1 hit(s), baseline 0`, `the copied env passed: ${JSON.stringify(out)}`);
  assert.equal(out[1], `  ${REL}:3 spawnSync: env variable env copies process.env and drops nothing`);
});

test('INSP-82 green: the same call with cleanEnvNoGit passes', () => {
  assert.deepEqual(guard(withEnv('cleanEnvNoGit({ QUEUE_FOLDER: folder })')), []);
});

test('INSP-82: queueFindings.test.ts itself keeps no such env for the next case to copy', () => {
  assert.deepEqual(scanHermetic(fs.readFileSync(path.join(REPO, REL), 'utf8')), []);
});
