// GATE-LOG-1 (FR-75): a test:changed row goes to the main tree's log (from the git common dir) with the task id,
// also from a track worktree or a receive's gate run on a detached tip.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mainTreeRoot, taskIdFor } from '../test-changed.mjs';

/** A fake git: answers by the first argument. */
function fakeGit({ branch = null, pointing = '' } = {}) {
  return (args) => {
    if (args[0] === 'symbolic-ref') return branch == null ? null : `${branch}\n`;
    if (args[0] === 'for-each-ref') return pointing;
    return null;
  };
}

describe('mainTreeRoot', () => {
  it('is the folder of the .git common dir, for the main checkout and a linked worktree alike', () => {
    const main = path.resolve('/repo/main');
    // The drive letter's case follows the cwd (a staging copy may run from c:\ where the main tree runs from C:\).
    const same = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : p);
    expect(same(mainTreeRoot(path.join(main, '.git')))).toBe(same(main));
    expect(same(mainTreeRoot(`${path.join(main, '.git')}\n`))).toBe(same(main));
  });

  it('is null when git gave nothing or the common dir is not a .git folder (a bare repo)', () => {
    expect(mainTreeRoot(null)).toBe(null);
    expect(mainTreeRoot('')).toBe(null);
    expect(mainTreeRoot(path.resolve('/srv/repo.git'))).toBe(null);
  });
});

describe('taskIdFor', () => {
  it('takes RAVENSEAT_TASK_ID first', () => {
    expect(taskIdFor({ git: fakeGit({ branch: 'queue/OTHER' }), env: { RAVENSEAT_TASK_ID: 'EX-S13' } })).toBe('EX-S13');
  });

  it('takes the id from the current queue branch', () => {
    expect(taskIdFor({ git: fakeGit({ branch: 'queue/GATE-LOG-1' }), env: {} })).toBe('GATE-LOG-1');
    expect(taskIdFor({ git: fakeGit({ branch: 'work/X1' }), env: {}, prefix: 'work/' })).toBe('X1');
  });

  it('gives null on a branch that is not a queue branch (the main checkout on main)', () => {
    expect(taskIdFor({ git: fakeGit({ branch: 'main' }), env: {} })).toBe(null);
  });

  it('on a detached HEAD takes the one queue branch that points at it (a receive gate copy)', () => {
    expect(taskIdFor({ git: fakeGit({ pointing: 'queue/RV-1\n' }), env: {} })).toBe('RV-1');
  });

  it('on a detached HEAD gives null for none or several queue branches', () => {
    expect(taskIdFor({ git: fakeGit({ pointing: '' }), env: {} })).toBe(null);
    expect(taskIdFor({ git: fakeGit({ pointing: 'queue/A\nqueue/B\n' }), env: {} })).toBe(null);
  });

  it('ignores a RAVENSEAT_TASK_ID that is not a task id', () => {
    expect(taskIdFor({ git: fakeGit({ branch: 'queue/OK-1' }), env: { RAVENSEAT_TASK_ID: 'a b; rm' } })).toBe('OK-1');
  });
});
