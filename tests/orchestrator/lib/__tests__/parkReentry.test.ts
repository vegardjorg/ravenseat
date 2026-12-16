// =============================================================
// parkReentry.test.ts: a parked task comes back on an up-to-date branch (PARK-REENTRY-1, lib/parkReentry.js; the
// marker from lib/logic/focus.js proceed and reclaimReady; the batch filter in lib/batchMerge.js eligibility).
// Owner 16.12: a parked task A released its files, task B merged a change to one of them, and A's next agent built on
// a branch without it, or A's merge met the conflict only in the merge step. Locks, against temporary git repos (git
// only, no CLI run): up to date / clean / conflict; a clean check merges the base into the branch (no worktree, or a
// clean worktree); a conflict names the paths in the fix brief and keeps the task out of merge --batch; a worktree with
// uncommitted changes is never touched.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinHardLocks } from './hardLocks';

pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PR = require('../../../../plugin/scripts/orchestrator/lib/parkReentry.js') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/conflictPredict.js') as any;
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;

const NOW_ISO = '2026-12-16T08:00:00.000Z';
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const text = (over: Record<number, string> = {}) => LINES.map((l, i) => over[i] ?? l).join('\n') + '\n';

/** main with lib/a.js and lib/other.js; queue/A changes the first line of lib/a.js. */
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-reentry-'));
  dirs.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'fake-test@example.invalid');
  git(root, 'config', 'user.name', 'Fake Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'lib/a.js'), text());
  fs.writeFileSync(path.join(root, 'lib/other.js'), 'other\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'switch', '-q', '-c', 'queue/A');
  fs.writeFileSync(path.join(root, 'lib/a.js'), text({ 0: 'one (A)' }));
  git(root, 'commit', '-q', '-am', 'A: its change');
  git(root, 'switch', '-q', 'main');
  return root;
}

/** Task B merges a change to main: `line` is the line of lib/a.js it changes (0 = the line A changed too). */
function mergeB(root: string, line: number, file = 'lib/a.js') {
  git(root, 'switch', '-q', '-c', 'queue/B');
  if (file === 'lib/a.js') fs.writeFileSync(path.join(root, file), text({ [line]: `${LINES[line]} (B)` }));
  else fs.writeFileSync(path.join(root, file), 'other (B)\n');
  git(root, 'commit', '-q', '-am', 'B: its change');
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--no-ff', '-m', "Merge branch 'queue/B'", 'queue/B');
}

const taskA = (extra: Record<string, unknown> = {}) => ({
  id: 'A',
  title: 'Task A',
  domain: 'd-A',
  class: 'K',
  status: 'review',
  branch: 'queue/A',
  mission: 'Mission for A.',
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: ['lib/a.js'],
  project: 'app',
  delivered: '2026-12-15T10:00:00.000Z',
  ...extra,
});

/** Parks A, then lifts the park the way `continue` does (focus.js proceed). */
function parkAndContinue(o: any) {
  const q = { tasks: [o], resolved: [], projects: {}, limits: { maxConcurrent: 20, maxPerDomain: 5 } };
  expect(L.park(q, ['A'], { by: 'owner', now: NOW_ISO }).error).toEqual([]);
  expect(o.parked).toBeTruthy();
  const r = L.continue(q, ['A'], { by: 'owner', now: NOW_ISO });
  expect(r.error).toEqual([]);
  return q;
}

describe('reentryCheck: up to date, clean or conflict', () => {
  it('a base that did not move, or moved only in files the branch does not change, is up to date', () => {
    const root = repo();
    const run = CP.makeRunner(root);
    expect(PR.reentryCheck({ run, base: 'main', branch: 'queue/A' }).state).toBe('up-to-date');
    mergeB(root, 0, 'lib/other.js');
    const c = PR.reentryCheck({ run, base: 'main', branch: 'queue/A' });
    expect(c.state).toBe('up-to-date');
    expect(c.overlap).toEqual([]);
  });

  it('an overlap the trial merge takes cleanly is clean, with the tree; changes nothing', () => {
    const root = repo();
    mergeB(root, 9);
    const run = CP.makeRunner(root);
    const tip = git(root, 'rev-parse', 'queue/A');
    const c = PR.reentryCheck({ run, base: 'main', branch: 'queue/A' });
    expect(c.state).toBe('clean');
    expect(c.overlap).toEqual(['lib/a.js']);
    expect(c.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(git(root, 'rev-parse', 'queue/A')).toBe(tip);
  });

  it('the same line on both sides is a conflict with the path', () => {
    const root = repo();
    mergeB(root, 0);
    const c = PR.reentryCheck({ run: CP.makeRunner(root), base: 'main', branch: 'queue/A' });
    expect(c.state).toBe('conflict');
    expect(c.conflicts).toEqual(['lib/a.js']);
  });

  it('a branch that does not exist is an error, never a sync', () => {
    const root = repo();
    expect(PR.reentryCheck({ run: CP.makeRunner(root), base: 'main', branch: 'queue/NOPE' }).state).toBe('error');
  });
});

describe('the marker: a lifted park checks the branch on its way back', () => {
  it('continue (proceed) marks a review task with a branch; needsReentry is true', () => {
    const o: any = taskA();
    expect(PR.needsReentry(o)).toBe(false);
    parkAndContinue(o);
    expect(o.parked).toBeUndefined();
    expect(o.reentry).toEqual({ at: NOW_ISO, by: 'continue' });
    expect(PR.needsReentry(o)).toBe(true);
  });

  it('a waiting task without a branch gets no marker', () => {
    const o: any = taskA({ status: 'waiting', branch: undefined });
    const q = { tasks: [o], resolved: [], projects: {}, limits: { maxConcurrent: 20, maxPerDomain: 5 } };
    L.park(q, ['A'], { by: 'owner', now: NOW_ISO });
    L.continue(q, ['A'], { by: 'owner', now: NOW_ISO });
    expect(o.reentry).toBeUndefined();
  });
});

describe('acceptance 1: a clean trial merge brings B\'s change onto the parked branch', () => {
  it('no worktree holds the branch: a merge commit from the trial tree, with B\'s change and A\'s', () => {
    const root = repo();
    const o: any = taskA();
    parkAndContinue(o);
    mergeB(root, 9);
    const run = CP.makeRunner(root);
    const before = git(root, 'rev-parse', 'queue/A');
    const out = PR.reenter({ run, task: o, tasks: [o], base: 'main', branch: 'queue/A', worktree: null });
    expect(out.state).toBe('synced');
    expect(out.lines).toEqual([expect.stringMatching(/^SYNCED A: 1 file\(s\) from main /)]);
    const after = git(root, 'show', 'queue/A:lib/a.js');
    expect(after).toContain('ten (B)');
    expect(after).toContain('one (A)');
    // A merge commit: the old tip and main are its parents; never a rebase.
    expect(git(root, 'rev-list', '--parents', '-n', '1', 'queue/A').split(' ').slice(1)).toEqual([before, git(root, 'rev-parse', 'main')]);
    expect(git(root, 'log', '-1', '--format=%B', 'queue/A')).toContain('Queue: orchestrator');
    PR.applyOutcome(o, out);
    expect(o.reentry).toBeUndefined();
    expect(PR.reentryCheck({ run, base: 'main', branch: 'queue/A' }).state).toBe('up-to-date');
  });

  it('a clean worktree holds the branch: it moves there too (fast-forward to the merge commit)', () => {
    const root = repo();
    const wt = path.join(root, '..', `${path.basename(root)}-wt`);
    dirs.push(wt);
    git(root, 'worktree', 'add', '-q', wt, 'queue/A');
    mergeB(root, 9);
    const run = CP.makeRunner(root);
    expect(PR.holderOf(run, 'queue/A')).toBeTruthy();
    const out = PR.reenter({ run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('synced');
    expect(fs.readFileSync(path.join(wt, 'lib/a.js'), 'utf8')).toContain('ten (B)');
    expect(git(wt, 'status', '--porcelain')).toBe('');
  });
});

describe('acceptance 2: a conflict names the paths in the brief and keeps the task out of the batch', () => {
  it('reenter records merge_conflict (source reentry); the fix brief and a context prompt name the path', () => {
    const root = repo();
    const o: any = taskA();
    parkAndContinue(o);
    mergeB(root, 0);
    const run = CP.makeRunner(root);
    const tip = git(root, 'rev-parse', 'queue/A');
    const out = PR.reenter({ run, task: o, tasks: [o], base: 'main', branch: 'queue/A', worktree: null });
    expect(out.state).toBe('conflict');
    expect(out.lines[0]).toMatch(/^CONFLICT A: .*lib\/a\.js/);
    expect(git(root, 'rev-parse', 'queue/A')).toBe(tip);
    PR.applyOutcome(o, out);
    expect(o.merge_conflict.source).toBe('reentry');
    expect(o.merge_conflict.files.map((f: any) => f.file)).toEqual(['lib/a.js']);
    // B is named as the task that touched it (its merge on main since the fork).
    expect(o.merge_conflict.files[0].tasks).toEqual(['B']);
    const brief = L.resumeBlock({ o, round: 1, reason: 'fix', original: '' });
    expect(brief).toContain('lib/a.js');
    expect(brief).toMatch(/git merge main/);
    expect(PR.promptLines(o, { base: 'main', branch: 'queue/A' }).join('\n')).toContain('lib/a.js');
  });

  it('merge --batch leaves it out with the reason in one line (eligibility); a solved one is let through again', () => {
    const o: any = taskA({ merge_conflict: { at: NOW_ISO, source: 'reentry', files: [{ file: 'lib/a.js', tasks: ['B'], commits: [] }] } });
    const e = BM.eligibility(o, { tip: 'abc', ahead: 1, gate: 'green', done: 'off', into: 'main' });
    expect(e.ok).toBe(false);
    expect(e.reason).toBe('back from a park with a conflict with main in lib/a.js: it merges alone after its conflict round');
    expect(e.reason).not.toContain('\n');
    // A conflict a stopped merge recorded (no source) is not this rule.
    expect(PR.batchReason(taskA({ merge_conflict: { files: [{ file: 'lib/a.js' }] } }))).toBeNull();
    // Up to date again (the conflict round merged main): the record is cleared, the batch may take it.
    PR.applyOutcome(o, { state: 'up-to-date' });
    expect(o.merge_conflict).toBeUndefined();
    expect(PR.batchReason(o)).toBeNull();
  });

  it('a conflict record from a stopped merge is never replaced by a re-entry one', () => {
    const real = { at: NOW_ISO, files: [{ file: 'lib/x.js', tasks: [], commits: [] }] };
    const o: any = taskA({ merge_conflict: real });
    PR.applyOutcome(o, { state: 'conflict', conflict: { source: 'reentry', files: [{ file: 'lib/a.js' }] } });
    expect(o.merge_conflict).toBe(real);
  });
});

describe('acceptance 3: a worktree with uncommitted changes is never touched', () => {
  it.each([
    ['a changed tracked file', (wt: string) => fs.writeFileSync(path.join(wt, 'lib/other.js'), 'work in progress\n')],
    ['an untracked file', (wt: string) => fs.writeFileSync(path.join(wt, 'lib/new.js'), 'new\n')],
  ])('%s: NOT SYNCED, the branch tip and the files stay as they are, the marker stays', (_name, dirty) => {
    const root = repo();
    const wt = path.join(root, '..', `${path.basename(root)}-wt`);
    dirs.push(wt);
    git(root, 'worktree', 'add', '-q', wt, 'queue/A');
    const o: any = taskA();
    parkAndContinue(o);
    mergeB(root, 9);
    dirty(wt);
    const run = CP.makeRunner(root);
    const tip = git(root, 'rev-parse', 'queue/A');
    const status = git(wt, 'status', '--porcelain');
    const out = PR.reenter({ run, task: o, tasks: [o], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('dirty');
    expect(out.lines[0]).toMatch(/^NOT SYNCED A: .* 1 uncommitted change\(s\), so it is not touched/);
    expect(git(root, 'rev-parse', 'queue/A')).toBe(tip);
    expect(git(wt, 'status', '--porcelain')).toBe(status);
    expect(fs.readFileSync(path.join(wt, 'lib/a.js'), 'utf8')).not.toContain('(B)');
    PR.applyOutcome(o, out);
    expect(o.reentry).toBeTruthy();
  });
});
