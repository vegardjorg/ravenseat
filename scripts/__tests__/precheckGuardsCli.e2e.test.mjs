// precheckGuardsCli.e2e.test.mjs: one smoke run of scripts/precheck-guards.mjs on real repo files (PRECHECK-GUARDS-1).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

it('is green on the guard files themselves and fast', () => {
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    ['scripts/precheck-guards.mjs', 'scripts/precheck-guards.mjs', 'scripts/lib/repoGuardScans.mjs', 'tests/orchestrator/lib/__tests__/renameGuard.test.ts', 'tests/orchestrator/__tests__/redteam/hermeticEnv.test.ts'],
    { cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, timeout: 30000 },
  );
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('repo guards green');
  expect(Date.now() - t0).toBeLessThan(3000);
});

// The red path through the real command (review M1): a new test that spawns a child with no env fails with exit 1 and
// the guard message. The script reads the repo it sits in, so it runs from a throw-away copy (the script, its scans
// and the three baselines), never writing into the live test tree that other guard tests walk.
it('is red with exit 1 and the guard message on a test that spawns a child with no scrubbed env', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cli-'));
  try {
    const copy = (rel) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
    };
    copy('scripts/precheck-guards.mjs');
    copy('scripts/lib/repoGuardScans.mjs');
    copy('scripts/lib/e2eFiles.mjs');
    copy('scripts/test-pools.mjs');
    for (const b of ['hermeticEnv', 'rawQueueSeed', 'renameAllowed', 'e2eFiles']) copy(`tests/orchestrator/__tests__/redteam/${b}.baseline.json`);
    const rel = 'tests/orchestrator/__tests__/redProbe.test.ts';
    fs.writeFileSync(path.join(tmp, rel), "import { spawnSync } from 'node:child_process';\nspawnSync('node', ['-v']);\n");
    const r = spawnSync(process.execPath, ['scripts/precheck-guards.mjs', rel], {
      cwd: tmp,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      timeout: 30000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('REPO GUARDS RED');
    expect(r.stderr).toContain(`hermeticEnv: ${rel}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
