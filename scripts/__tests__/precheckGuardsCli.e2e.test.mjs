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
  expect(Date.now() - t0).toBeLessThan(20_000); // 3 s was red on a busy machine (3.3 to 5.7 s measured)
});

/** The modules behind the script's start guard (startedAs), which every throw-away copy needs too. */
const START_GUARD = ['projectRoot', 'productNames'].map((n) => `plugin/scripts/orchestrator/lib/${n}.js`);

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
    START_GUARD.forEach(copy);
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

// GUARD-FILES-1: test:guards starts it with --changed, and it asks git itself. A real repo whose list is well over the old
// limit of 24,000 characters: the fault is in the last file of the branch, and one more in a new untracked file.
it('--changed is red on the last file of a list over 24,000 characters and on an untracked file with a space, and red without git', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-chg-'));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: path.dirname(tmp) };
  try {
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: tmp, encoding: 'utf8', env, timeout: 30000, windowsHide: true });
      expect(r.stderr + r.status).toBe('0');
    };
    const run = () => spawnSync(process.execPath, ['scripts/precheck-guards.mjs', '--changed'], { cwd: tmp, encoding: 'utf8', env, timeout: 30000, windowsHide: true });
    for (const rel of ['scripts/precheck-guards.mjs', 'scripts/lib/guardChangedFiles.mjs', 'scripts/lib/repoGuardScans.mjs', 'scripts/lib/e2eFiles.mjs', 'scripts/test-pools.mjs', ...START_GUARD,...['hermeticEnv', 'rawQueueSeed', 'renameAllowed', 'e2eFiles'].map((b) => `tests/orchestrator/__tests__/redteam/${b}.baseline.json`)]) put(rel, fs.readFileSync(path.join(REPO, rel), 'utf8'));

    // No repo at all: every git call fails, and the check is not green.
    const noGit = run();
    expect(noGit.stderr).toContain('changed files: the list is unknown');
    expect(noGit.status).toBe(1);

    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'work');
    const names = Array.from({ length: 320 }, (_, i) => `lib/${'a'.repeat(80)}${String(i).padStart(3, '0')}.js`);
    expect(names.join(' ').length).toBeGreaterThan(24_000);
    for (const n of names) put(n, '');
    const fault = "import { spawnSync } from 'node:child_process';\nspawnSync('node', ['-v']);\n";
    const last = 'tests/orchestrator/__tests__/zLast.test.ts';
    const loose = 'tests/orchestrator/__tests__/new file.test.ts';
    put(last, fault);
    git('add', '.');
    git('commit', '-q', '-m', 'work');
    put(loose, fault);
    const r = run();
    expect(r.stderr).toContain(`hermeticEnv: ${last}: 1 hit(s)`);
    expect(r.stderr).toContain(`hermeticEnv: ${loose}: 1 hit(s)`);
    expect(r.stderr).not.toContain('the list is unknown');
    expect(r.status).toBe(1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}, 60000);

// GUARD-GATE-FAST-1: test:guards starts it with --register-cases. The same kind of copy, with four small register tests:
// the first one's register misses a row. The packages come from this repo (NODE_PATH), so nothing is linked.
it('--register-cases is red with exit 1, the file and the case on a broken register, also when a later case calls process.exit(0)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-reg-'));
  try {
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };
    for (const rel of ['scripts/precheck-guards.mjs', 'scripts/lib/repoGuardScans.mjs', 'scripts/lib/e2eFiles.mjs', 'scripts/test-pools.mjs', ...START_GUARD,...['hermeticEnv', 'rawQueueSeed', 'renameAllowed', 'e2eFiles'].map((b) => `tests/orchestrator/__tests__/redteam/${b}.baseline.json`)]) put(rel, fs.readFileSync(path.join(REPO, rel), 'utf8'));
    const dir = 'tests/orchestrator/lib/__tests__';
    const head = "import { expect, it } from 'vitest';\n";
    put('register.json', '["a"]');
    put(`${dir}/sinkRegister.test.ts`, `${head}it('every sink has a row', () => { expect(require('../../../../register.json')).toEqual(['a', 'b']); });\n`);
    for (const f of ['settingsRegistry', 'ownInstructionBudget', 'skillSize']) put(`${dir}/${f}.test.ts`, `${head}it('green', () => { expect(1).toBe(1); });\n`);
    const run = () =>
      spawnSync(process.execPath, ['scripts/precheck-guards.mjs', '--register-cases'], {
        cwd: tmp,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(REPO, 'node_modules') },
        timeout: 30000,
        windowsHide: true,
      });
    const row = `register tests: ${dir}/sinkRegister.test.ts: every sink has a row: expected [ 'a' ] to deeply equal [ 'a', 'b' ]`;
    const red = run();
    expect(red.stderr).toContain(row);
    expect(red.stderr).toContain('REPO GUARDS RED');
    expect(red.stderr).not.toContain('before the verdict');
    // The flag is no file name.
    expect(red.stderr).not.toContain('--register-cases');
    expect(red.stdout).toBe('');
    expect(red.status).toBe(1);

    put(`${dir}/skillSize.test.ts`, `${head}it('leaves', () => { process.exit(0); });\n`);
    const ended = run();
    expect(ended.status).toBe(1);
    expect(ended.stderr).toContain(row);
    expect(ended.stderr).toContain(`the process ended before the verdict, in ${dir}/skillSize.test.ts: leaves`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
