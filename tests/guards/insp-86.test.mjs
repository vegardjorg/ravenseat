// Gate INSP-86 (repo-guards, signature a9be1a0deaa8): "store register: checked" was the stored error of 17 red prechecks
// in 17 tasks on 22.12. It is no error: PRECHECK-REGISTER-1 made scripts/precheck-guards.mjs print that status line on
// stdout, also on a red run, and the precheck joins stdout and stderr, so lib/gatePrecheck.js rowErrors took it as the
// first line. Every repo guard red without the word error or fail became one signature again (as in INSP-33, INSP-64).
// The fix: a red run prints its problems only; the status line is for a green run.
//
// One smoke run of the real script (a few seconds): --store-register makes the status line due, and a link to
// nothing (a path that cannot be resolved) makes the run red. Whatever the script prints on a red run, the row must name the problem.
//
// Run: node --test tests/guards/insp-86.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const P = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'gatePrecheck.js'));

/** The parent's env without GIT_*, HOME, RAVENSEAT_* and QUEUE_* (as precheckErrorLineE2e.test.mjs). */
function scrubbedEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k) || /^HOME$/i.test(k) || k === 'NODE_TEST_CONTEXT') continue;
    env[k] = v;
  }
  return env;
}

test('INSP-86: a red repo-guards run stores its problem in the gate row, never the store register status line', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-insp86-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dangling = path.join(dir, 'link');
  fs.symlinkSync(path.join(dir, 'gone'), dangling, 'junction');
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'precheck-guards.mjs'), '--store-register', dangling], {
    cwd: REPO,
    encoding: 'utf8',
    env: scrubbedEnv(),
    timeout: 120_000,
    windowsHide: true,
  });
  assert.equal(r.status, 1, `the run is not red:\n${r.stdout}\n${r.stderr}`);
  const errors = P.errorLines(`${r.stdout}${r.stderr}`, REPO);
  const row = P.rowErrors([{ name: 'repo-guards', status: 'RED', errors }]);
  assert.match(row['repo-guards'], /^REPO GUARDS RED: precheck: cannot resolve /, `the row's error line: "${row['repo-guards']}"`);
});
