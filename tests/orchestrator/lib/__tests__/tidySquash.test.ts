// =============================================================
// tidySquash.test.ts: GITFLOW-2B, cleanup after a squash merge (merge.strategy squash).
//
// Why: a squash commit has one parent, so a merged task's tip is no ancestor of the base; tidy, cleanup-worktree and
// the merge's own branch delete asked `git merge-base --is-ancestor` / `git branch -d` and kept every squash-merged
// worktree and branch ("git branch -d refused"). Locks, against temporary repos (never the real project):
//   (1) tidy removes a squash-merged worktree and its branch, and a squash-merged branch with no worktree (-D);
//   (2) an unmerged branch (worktree or not) and the same squash without merge.strategy squash are still kept;
//   (3) a branch that moved after its squash merge is kept (-D only at the squashed tip);
//   (4) cleanup-worktree's assess (the merge's cleanup) sees a squash-merged worktree, also a detached one at an older
//       commit of the branch, as merged; the merge's branch delete (deleteMergedBranch) uses -D only then.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { assess, worktreeList } from '../../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/tidy.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const SQUASH = { merge: { strategy: 'squash' } };
const PLAIN = { merge: { strategy: 'merge' } };
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

function project() {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-squash-')));
  temporary.push(top);
  const root = path.join(top, 'repo');
  fs.mkdirSync(root);
  copyRepo(root, { branch: 'main', files: { 'README.md': 'x\n', '.gitignore': 'node_modules\n.claude/\n' }, message: 'start' });
  const run = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
  const g = (...args: string[]) => run(root, ...args);
  const wts = path.join(root, '.claude', 'worktrees');
  fs.mkdirSync(wts, { recursive: true });
  /** A worktree on branch `name` with `commits` commits of its own; returns its path and tip. */
  const worktree = (name: string, commits = 1) => {
    const wt = path.join(wts, name.replace('/', '-'));
    g('worktree', 'add', '-q', wt, '-b', name, 'main');
    for (let i = 0; i < commits; i++) {
      fs.writeFileSync(path.join(wt, `${name.replace('/', '-')}-${i}.txt`), `${i}\n`);
      run(wt, 'add', '.');
      run(wt, 'commit', '-q', '-m', `${name} ${i}`);
    }
    return { wt, tip: run(wt, 'rev-parse', 'HEAD') };
  };
  /** The queue's squash merge: one commit with one parent on main, Queue-Task and Queue-Tip in its trailer. */
  const squash = (branch: string, id: string) => {
    const tip = g('rev-parse', `refs/heads/${branch}`);
    g('merge', '-q', '--squash', branch);
    const msg = BM.withTipTrailer(`Squash ${id} (${id})\n\nQueue-Task: ${id}`, tip);
    g('commit', '-q', '-m', msg);
    return tip;
  };
  const branches = () => g('branch', '--format=%(refname:short)').split('\n').map((s) => s.trim()).filter(Boolean);
  const opts = (config: object, extra: object = {}) => ({ main: root, base: 'main', prefix: 'queue/', tasks: [], cwd: root, minAgeHours: 0, sharedLinks: ['node_modules'], config, ...extra });
  const read = (args: string[]) => {
    try {
      return run(root, ...args);
    } catch {
      return null;
    }
  };
  return { root, g, run, worktree, squash, branches, opts, read };
}

describe('GITFLOW-2B: tidy after a squash merge', () => {
  it('removes a squash-merged worktree, its branch and a squash-merged branch with no worktree; keeps unmerged ones', () => {
    const p = project();
    const done = p.worktree('queue/S-1', 2);
    p.squash('queue/S-1', 'S-1');
    const open = p.worktree('queue/U-1');
    p.worktree('queue/S-2');
    p.g('worktree', 'remove', path.join(p.root, '.claude', 'worktrees', 'queue-S-2'));
    p.squash('queue/S-2', 'S-2');
    p.g('branch', 'queue/U-2', open.tip); // unmerged, no worktree

    const picture = T.scan(p.opts(SQUASH));
    const by = (wt: string) => picture.worktrees.find((w: { path: string }) => w.path.toLowerCase() === wt.toLowerCase());
    expect(by(done.wt).merged).toBe(true);
    expect(by(done.wt).squashTip).toBe(done.tip);
    expect(by(done.wt).removable).toBe(true);
    expect(by(open.wt).reason).toBe('not merged');
    expect(picture.branches.map((b: { name: string }) => b.name)).toEqual(['queue/S-2']);

    const r = T.execute(p.opts(SQUASH));
    expect(r.stopped).toBeNull();
    expect(fs.existsSync(done.wt)).toBe(false);
    expect(fs.existsSync(open.wt)).toBe(true);
    const left = p.branches();
    expect(left).not.toContain('queue/S-1');
    expect(left).not.toContain('queue/S-2');
    expect(left).toContain('queue/U-1');
    expect(left).toContain('queue/U-2');
  });

  it('without merge.strategy squash the same squash commit counts for nothing: worktree and branch stay', () => {
    const p = project();
    const done = p.worktree('queue/S-3');
    p.squash('queue/S-3', 'S-3');
    const picture = T.scan(p.opts(PLAIN));
    const w = picture.worktrees.find((x: { path: string }) => x.path.toLowerCase() === done.wt.toLowerCase());
    expect(w.merged).toBe(false);
    expect(w.squashTip).toBeNull();
    T.execute(p.opts(PLAIN));
    expect(fs.existsSync(done.wt)).toBe(true);
    expect(p.branches()).toContain('queue/S-3');
  });

  it('a branch that moved after its squash merge is kept; deleteBranch takes -D only at the squashed tip', () => {
    const p = project();
    const done = p.worktree('queue/S-4');
    p.g('worktree', 'remove', done.wt);
    const tip = p.squash('queue/S-4', 'S-4');
    // A commit on the branch after the squash: its new tip is in no squash commit.
    p.g('branch', 'queue/S-4b', tip);
    p.g('checkout', '-q', 'queue/S-4b');
    fs.writeFileSync(path.join(p.root, 'late.txt'), 'late\n');
    p.g('add', 'late.txt');
    p.g('commit', '-q', '-m', 'late');
    p.g('checkout', '-q', 'main');
    p.g('branch', '-f', 'queue/S-4', 'queue/S-4b');
    p.g('branch', '-D', 'queue/S-4b');
    const picture = T.scan(p.opts(SQUASH));
    expect(picture.branches.map((b: { name: string }) => b.name)).not.toContain('queue/S-4');
    const git = (args: string[]) => {
      try {
        return { ok: true, out: p.g(...args), error: '' };
      } catch (e) {
        return { ok: false, out: '', error: String((e as Error).message) };
      }
    };
    const d = T.deleteBranch(git, 'queue/S-4', tip);
    expect(d.ok).toBe(false);
    expect(d.error).toMatch(/moved after its squash merge/);
    expect(p.branches()).toContain('queue/S-4');
  });
});

describe('GITFLOW-2B: the merge cleanup (cleanup-worktree assess, deleteMergedBranch)', () => {
  it('assess sees a squash-merged worktree as merged, also a detached one at an older commit (branchTip)', () => {
    const p = project();
    const done = p.worktree('queue/S-5', 2);
    const older = p.run(done.wt, 'rev-parse', 'HEAD~1');
    const detached = path.join(p.root, '.claude', 'worktrees', 'detached-5');
    p.g('worktree', 'add', '-q', '--detach', detached, older);
    p.squash('queue/S-5', 'S-5');
    const list = worktreeList(p.root);
    const w = list.find((x: { branch: string }) => x.branch === 'queue/S-5');
    const dw = list.find((x: { path: string }) => path.resolve(x.path).toLowerCase() === detached.toLowerCase());
    expect(assess(w, { against: 'main', main: p.root, squashConfig: SQUASH }).cleanup).toBe(true);
    expect(assess(w, { against: 'main', main: p.root, squashConfig: PLAIN }).reason).toBe('not merged');
    expect(assess(dw, { against: 'main', main: p.root, squashConfig: SQUASH }).reason).toBe('not merged');
    expect(assess(dw, { against: 'main', main: p.root, squashConfig: SQUASH, branchTip: done.tip }).cleanup).toBe(true);
  });

  it('deleteMergedBranch: -d for a merged branch, -D for a squash-merged one, kept otherwise', () => {
    const p = project();
    const s = p.worktree('queue/S-6');
    p.g('worktree', 'remove', s.wt);
    p.squash('queue/S-6', 'S-6');
    const u = p.worktree('queue/U-6');
    p.g('worktree', 'remove', u.wt);
    expect(T.deleteMergedBranch(p.read, 'queue/U-6', { base: 'main', cfg: SQUASH })).toEqual({ deleted: false, squash: false });
    expect(T.deleteMergedBranch(p.read, 'queue/S-6', { base: 'main', cfg: PLAIN })).toEqual({ deleted: false, squash: false });
    expect(T.deleteMergedBranch(p.read, 'queue/S-6', { base: 'main', cfg: SQUASH })).toEqual({ deleted: true, squash: true });
    p.g('branch', 'queue/M-6', 'main');
    expect(T.deleteMergedBranch(p.read, 'queue/M-6', { base: 'main', cfg: SQUASH })).toEqual({ deleted: true, squash: false });
    const left = p.branches();
    expect(left).toContain('queue/U-6');
    expect(left).not.toContain('queue/S-6');
    expect(left).not.toContain('queue/M-6');
  });
});
