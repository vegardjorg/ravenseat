// =============================================================
// knownToolBugs.test.ts: bugs a similar agent tool had, where no test of ours covered the real path.
//
// Why: seven known bugs were checked against our tests. Most had one already; the two here had not:
//   - a worktree with unsaved work is removed because its `git status` failed (the pure rule was tested, not the two
//     removal paths with a git that really fails),
//   - our git reads take index.lock and rewrite the index, so they get in the way of a session that commits.
// Everything runs in temporary repos under the OS temp folder, never the real repo, its worktrees or the data folder.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assess, cleanupRegistered, worktreeList } from '../../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/tidy.js');
const QG = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');
/* eslint-enable @typescript-eslint/no-require-imports */

let top: string;
let main: string;
let wt: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8', env: cleanGitEnv() });

/** A repo on main with one worktree under .claude/worktrees/ (no commits of its own, so it counts as merged). No links. */
beforeEach(() => {
  top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-known-bugs-')));
  main = path.join(top, 'repo');
  copyRepo(main, { branch: 'main', files: { 'README.md': 'x\n', '.gitignore': '.claude/\nnode_modules\n' }, message: 'start' });
  wt = path.join(main, '.claude', 'worktrees', 'wip');
  git(main, 'worktree', 'add', '-q', wt, '-b', 'wip', 'main');
});
afterEach(() => {
  fs.rmSync(top, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

const indexOf = (cwd: string) => path.resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'index').trim());

describe('a failed git status never costs unsaved work', () => {
  /** Unsaved work, and an index git cannot read, so `git status` in the worktree fails. */
  const breakStatus = () => {
    fs.writeFileSync(path.join(wt, 'unsaved.txt'), 'not committed\n');
    fs.writeFileSync(indexOf(wt), 'not an index');
    expect(() => git(wt, 'status', '--porcelain')).toThrow();
  };
  const kept = () => {
    expect(fs.readFileSync(path.join(wt, 'unsaved.txt'), 'utf8')).toBe('not committed\n');
    expect(git(main, 'branch', '--list', 'wip')).toContain('wip');
  };

  it('tidy keeps the worktree and says the status failed', () => {
    breakStatus();
    const r = T.execute({ main, base: 'main', prefix: 'queue/', tasks: [], cwd: main, minAgeHours: 0, sharedLinks: ['node_modules'] });
    kept();
    expect(r.removed).toEqual([]);
    expect(r.skipped.map((s: { reason: string }) => s.reason)).toContain('unknown state (git status failed)');
  });

  it('cleanup-worktree keeps the worktree and says the status failed', () => {
    breakStatus();
    const w = worktreeList(main).find((x: { branch: string | null }) => x.branch === 'wip');
    expect(assess(w, { against: 'main', main })).toEqual({ cleanup: false, reason: 'unknown status (git status failed)' });
    const r = cleanupRegistered(w, { against: 'main', minAgeHours: 0, main });
    expect(r.status).toBe('skipped');
    expect(r.message).toMatch(/git status failed/);
    kept();
  });
});

describe('our git reads stay out of the way of a session that commits', () => {
  /** The file's time no longer matches the index, so a plain git status wants index.lock to write the index again. */
  const makeStale = () => {
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(path.join(wt, 'README.md'), old, old);
  };

  it('the queue git reader and the tidy scan never write the index; a plain git status does', () => {
    makeStale();
    const index = indexOf(wt);
    const before = fs.readFileSync(index);
    const read = QG.makeGit(wt);
    expect(read(['status', '--porcelain'])).toBe('');
    expect(fs.readFileSync(index).equals(before), 'the queue git reader wrote the index').toBe(true);
    T.scan({ main, base: 'main', prefix: 'queue/', tasks: [], cwd: main, minAgeHours: 0, sizes: false });
    expect(fs.readFileSync(index).equals(before), 'the tidy scan wrote the index').toBe(true);
    // The control: the index really was stale, so the two checks above could fail.
    git(wt, 'status', '--porcelain');
    expect(fs.readFileSync(index).equals(before)).toBe(false);
  });
});
