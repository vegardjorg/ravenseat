// =============================================================
// lifecycleRenameFiles.test.ts: task.files in the before.merge payload (lib/lifecycle.js changedFiles) lists both sides
// of a rename (HOOKS-RENAME-SRC-1), so a hook rule on the old, protected path still sees a file moved out of it.
//
// Locks: (1) the diff runs with --no-renames (a rename is a delete of the source plus an add of the target, whatever
// diff.renames says); (2) both paths come back, once each; (3) git failing gives [] (never a throw).
// Unit level: no child process (spawn is a fake git; the hook runner is a stub).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/* eslint-disable @typescript-eslint/no-require-imports */
const LC = require('../../../../plugin/scripts/orchestrator/lib/lifecycle.js');

type Call = { cmd: string; args: string[]; opts: { cwd: string } };

function fakeSpawn(stdout: string, status = 0) {
  const calls: Call[] = [];
  const spawn = (cmd: string, args: string[], opts: { cwd: string }) => {
    calls.push({ cmd, args, opts });
    return { status, stdout, stderr: '' };
  };
  return { calls, spawn };
}

describe('changedFiles (HOOKS-RENAME-SRC-1)', () => {
  it('asks git for the diff with renames off, so the source path of a rename is listed (acceptance 2)', () => {
    const { calls, spawn } = fakeSpawn('');
    LC.changedFiles('queue/A-1', '/repo', spawn);
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('git');
    expect(calls[0].args).toContain('--no-renames');
    expect(calls[0].args).toContain('--name-only');
    expect(calls[0].args).not.toContain('-M');
    expect(calls[0].args.at(-1)).toBe('HEAD...queue/A-1');
    expect(calls[0].opts.cwd).toBe('/repo');
  });

  it('a rename out of a protected path gives the old path and the new one, once each (acceptance 1)', () => {
    const { spawn } = fakeSpawn('protected/secret.js\0moved/secret.js\0src/a.js\0src/a.js\0');
    expect(LC.changedFiles('queue/A-1', '/repo', spawn)).toEqual(['protected/secret.js', 'moved/secret.js', 'src/a.js']);
  });

  it('git failing (or no answer) gives [] and never throws', () => {
    expect(LC.changedFiles('queue/A-1', '/repo', fakeSpawn('x\0', 128).spawn)).toEqual([]);
    expect(LC.changedFiles('queue/A-1', '/repo', () => null)).toEqual([]);
  });
});

/**
 * A fake git with diff.renames on, as real git answers `diff --name-only` for one `git mv protected/secret.js
 * moved/secret.js`: only the new path unless --no-renames is given, then both (checked against real git by hand).
 */
const renameGit = (cmd: string, args: string[]) => ({
  status: 0,
  stdout: args.includes('--no-renames') ? 'moved/secret.js\0protected/secret.js\0' : 'moved/secret.js\0',
  stderr: '',
});

describe('before.merge payload on a rename out of a protected path (HOOKS-RENAME-SRC-1)', () => {
  const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/x.mjs'], timeoutSec: 5 }] } };

  function project() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-rename-src-')));
    temps.push(root);
    fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', 'x.mjs'), '// hook\n');
    const folder = path.join(root, '.queue');
    fs.mkdirSync(folder);
    return { root, folder };
  }

  it('task.files has the old (protected) path as well as the new one (acceptance 1)', () => {
    const { root, folder } = project();
    const inputs: string[] = [];
    const run = (o: { input: string }) => {
      inputs.push(o.input);
      return { ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: '' };
    };
    const r = LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'queue/A-1' }, { cfg, root, folder, run, gitCwd: root, gitSpawn: renameGit, log: () => {}, error: () => {} });
    expect(r.stop).toBeNull();
    expect(inputs).toHaveLength(1);
    const files: string[] = JSON.parse(inputs[0]).task.files;
    expect(files).toContain('protected/secret.js');
    expect(files).toContain('moved/secret.js');
  });

  it('a hook rule on the protected path sees the rename and can block it (acceptance 2)', () => {
    const { root, folder } = project();
    const run = (o: { input: string }) => {
      const files: string[] = JSON.parse(o.input).task.files;
      const hit = files.some((f) => f.startsWith('protected/'));
      return { ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: hit ? JSON.stringify({ block: 'protected path' }) : '' };
    };
    const r = LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'queue/A-1' }, { cfg, root, folder, run, gitCwd: root, gitSpawn: renameGit, log: () => {}, error: () => {} });
    expect(r.stop).toBe('blocked by your hook node .ravenseat/hooks/x.mjs: "protected path"');
  });
});
