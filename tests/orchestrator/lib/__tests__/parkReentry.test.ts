// =============================================================
// parkReentry.test.ts: a parked task comes back on an up-to-date branch (PARK-REENTRY-1, lib/parkReentry.js; the
// marker from lib/logic/focus.js proceed; the batch filter in lib/batchMerge.js eligibility).
// Owner 16.12: a parked task A released its files, task B merged a change to one of them, and A's next agent built on
// a branch without it, or A's merge met the conflict only in the merge step.
// Pure: a scripted git runner (the git calls the check and the sync make, and what each answers), no process. The same
// cases against real temporary repos: conflictPredict.test.ts, "PARK-REENTRY-1".
// =============================================================
import { describe, expect, it } from 'vitest';
import { pinHardLocks } from './hardLocks';

pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PR = require('../../../../plugin/scripts/orchestrator/lib/parkReentry.js') as any;
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;

const NOW_ISO = '2026-12-16T08:00:00.000Z';
const BASE = 'b'.repeat(40);
const TIP = 'a'.repeat(40);
const FORK = 'f'.repeat(40);
const TREE = 'e'.repeat(40);
const MERGE = 'c'.repeat(40);

/**
 * A scripted git: each call is logged; the answer is the first rule whose prefix matches the arguments. A conflict
 * trial merge answers exit 1 with "<tree>\0<path>\0", as `git merge-tree --name-only -z` does.
 */
function fakeGit({ fork = FORK, onBase = 'lib/a.js\n', onBranch = 'lib/a.js\n', trial = { code: 0, stdout: `${TREE}\0` }, status = '', holder = null as string | null } = {}) {
  const calls: string[][] = [];
  const rules: [string[], { code: number | null; stdout: string }][] = [
    [['rev-parse', '-q', '--verify', 'main^{commit}'], { code: 0, stdout: `${BASE}\n` }],
    [['rev-parse', '-q', '--verify', 'refs/heads/queue/A^{commit}'], { code: 0, stdout: `${TIP}\n` }],
    [['rev-parse'], { code: 1, stdout: '' }],
    [['merge-base'], { code: 0, stdout: `${fork}\n` }],
    [['diff', '--name-only', '--no-renames', fork, BASE], { code: 0, stdout: onBase }],
    [['diff', '--name-only', '--no-renames', fork, TIP], { code: 0, stdout: onBranch }],
    [['merge-tree'], trial],
    [['worktree', 'list'], { code: 0, stdout: holder ? `worktree /main\nHEAD ${BASE}\nbranch refs/heads/main\n\nworktree ${holder}\nHEAD ${TIP}\nbranch refs/heads/queue/A\n` : `worktree /main\nHEAD ${BASE}\nbranch refs/heads/main\n` }],
    [['-C', String(holder), 'status'], { code: 0, stdout: status }],
    [['commit-tree'], { code: 0, stdout: `${MERGE}\n` }],
    [['update-ref'], { code: 0, stdout: '' }],
    [['-C', String(holder), 'merge'], { code: 0, stdout: '' }],
    [['log'], { code: 0, stdout: '' }],
  ];
  const run = (raw: string[]) => {
    // The path-list reads carry `-c core.quotepath=off` (GATE-23); the fake matches the git command without it.
    const at = raw.indexOf('core.quotepath=off');
    const args = at > 0 && raw[at - 1] === '-c' ? [...raw.slice(0, at - 1), ...raw.slice(at + 1)] : raw;
    calls.push(args);
    const hit = rules.find(([p]) => p.every((x, i) => args[i] === x));
    return hit ? hit[1] : { code: 128, stdout: '' };
  };
  const did = (word: string) => calls.some((c) => c.includes(word));
  return { run, calls, did };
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
const queueOf = (o: any) => ({ tasks: [o], resolved: [], projects: {}, limits: { maxConcurrent: 20, maxPerDomain: 5 } });
const reentryConflict = { at: NOW_ISO, source: 'reentry', files: [{ file: 'lib/a.js', tasks: ['B'], commits: [] }] };

describe('the marker: a lifted park checks the branch on its way back', () => {
  it('continue (focus.js proceed) marks a review task with a branch; needsReentry is true', () => {
    const o: any = taskA();
    expect(PR.needsReentry(o)).toBe(false);
    const q = queueOf(o);
    expect(L.park(q, ['A'], { by: 'owner', now: NOW_ISO }).error).toEqual([]);
    expect(PR.needsReentry(o)).toBe(true);
    expect(L.continue(q, ['A'], { by: 'owner', now: NOW_ISO }).still).toEqual(['A']);
    expect(o.parked).toBeUndefined();
    expect(o.reentry).toEqual({ at: NOW_ISO, by: 'continue' });
    expect(PR.needsReentry(o)).toBe(true);
  });

  it('HF-FLOW-B: an expired park (its `to` passed) is lifted by reclaimReady with the marker; a live one stays', () => {
    const past = '2026-12-16T07:00:00.000Z';
    const future = '2026-12-16T09:00:00.000Z';
    const o: any = taskA({ parked: { by: 'owner', at: '2026-12-15T08:00:00.000Z', to: past } });
    const live: any = taskA({ id: 'B', branch: 'queue/B', owned_files: ['lib/b.js'], parked: { by: 'owner', at: NOW_ISO, to: future } });
    const w: any = taskA({ id: 'C', status: 'waiting', branch: undefined, owned_files: ['lib/c.js'], parked: { by: 'owner', at: NOW_ISO, to: past } });
    const q = { ...queueOf(o), tasks: [o, live, w] };
    expect(L.reclaimReady(q, Date.parse(NOW_ISO))).toEqual([]);
    expect(o.parked).toBeUndefined();
    expect(o.reentry).toEqual({ at: NOW_ISO, by: 'expired' });
    expect(live.parked).toBeTruthy();
    expect(live.reentry).toBeUndefined();
    expect(w.parked).toBeUndefined();
    expect(w.reentry).toBeUndefined();
  });

  it('a waiting task without a branch gets no marker', () => {
    const o: any = taskA({ status: 'waiting', branch: undefined });
    const q = queueOf(o);
    L.park(q, ['A'], { by: 'owner', now: NOW_ISO });
    L.continue(q, ['A'], { by: 'owner', now: NOW_ISO });
    expect(o.reentry).toBeUndefined();
  });
});

describe('reentryCheck', () => {
  it('a base that did not move is up to date after one merge-base, with no trial merge', () => {
    const g = fakeGit({ fork: BASE });
    expect(PR.reentryCheck({ run: g.run, base: 'main', branch: 'queue/A' }).state).toBe('up-to-date');
    expect(g.did('merge-tree')).toBe(false);
  });
  it('a base that moved only in other files is up to date (no overlap, no trial merge)', () => {
    const g = fakeGit({ onBase: 'lib/other.js\n' });
    expect(PR.reentryCheck({ run: g.run, base: 'main', branch: 'queue/A' })).toMatchObject({ state: 'up-to-date', overlap: [] });
    expect(g.did('merge-tree')).toBe(false);
  });
  it('an overlap with a clean trial merge is clean, with the tree', () => {
    const g = fakeGit();
    expect(PR.reentryCheck({ run: g.run, base: 'main', branch: 'queue/A' })).toMatchObject({ state: 'clean', overlap: ['lib/a.js'], tree: TREE });
  });
  it('a conflicting trial merge is a conflict with the paths (gitSync.js parseMergeTree)', () => {
    const g = fakeGit({ trial: { code: 1, stdout: `${TREE}\0lib/a.js\0` } });
    expect(PR.reentryCheck({ run: g.run, base: 'main', branch: 'queue/A' })).toMatchObject({ state: 'conflict', conflicts: ['lib/a.js'] });
  });
  it('a missing branch or a trial merge that cannot run is an error, never a sync', () => {
    expect(PR.reentryCheck({ run: fakeGit().run, base: 'main', branch: 'queue/NOPE' }).state).toBe('error');
    expect(PR.reentryCheck({ run: fakeGit({ trial: { code: 129, stdout: '' } }).run, base: 'main', branch: 'queue/A' }).state).toBe('error');
  });
});

describe('acceptance 1: a clean check brings the base onto the branch as a merge commit', () => {
  it('no worktree holds the branch: commit-tree from the trial tree (parents: the tip, then the base), update-ref guarded by the old tip', () => {
    const g = fakeGit();
    const out = PR.reenter({ run: g.run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('synced');
    expect(out.lines).toEqual([`SYNCED A: 1 file(s) from main (merge commit ${MERGE.slice(0, 12)} on queue/A).`]);
    const ct = g.calls.find((c) => c[0] === 'commit-tree')!;
    expect(ct.slice(0, 6)).toEqual(['commit-tree', TREE, '-p', TIP, '-p', BASE]);
    expect(ct[7]).toContain('Queue: orchestrator');
    const ur = g.calls.find((c) => c[0] === 'update-ref')!;
    expect(ur.slice(-3)).toEqual(['refs/heads/queue/A', MERGE, TIP]);
    expect(g.calls.some((c) => c.includes('rebase') || c.includes('push') || c.includes('--force'))).toBe(false);
  });
  it('a clean worktree holds the branch: a fast-forward there, no update-ref', () => {
    const g = fakeGit({ holder: '/wt/A' });
    expect(PR.reenter({ run: g.run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' }).state).toBe('synced');
    expect(g.calls).toContainEqual(['-C', '/wt/A', 'merge', '--ff-only', '-q', MERGE]);
    expect(g.did('update-ref')).toBe(false);
  });
  it('applyOutcome clears the marker and a re-entry conflict record once synced or up to date', () => {
    const o: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' }, merge_conflict: reentryConflict });
    PR.applyOutcome(o, { state: 'synced' });
    expect(o.reentry).toBeUndefined();
    expect(o.merge_conflict).toBeUndefined();
  });
  it('cicd-RV49: a dirty or failed outcome is noted with its tips, so fill skips it until a tip moves', () => {
    const o: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' } });
    PR.applyOutcome(o, { state: 'dirty', check: { tipSha: 'tip1', baseSha: 'base1' } });
    expect(o.reentry).toEqual({ at: NOW_ISO, by: 'continue', noted: { state: 'dirty', tip_sha: 'tip1', base_sha: 'base1' } });
    expect(PR.alreadyNoted(o, 'tip1', 'base1')).toBe(true);
    expect(PR.alreadyNoted(o, 'tip2', 'base1')).toBe(false);
    expect(PR.alreadyNoted(o, 'tip1', 'base2')).toBe(false);
    expect(PR.alreadyNoted(o, null, null)).toBe(false);
    // An error check without tips notes nothing; a clean outcome clears the marker with its note.
    const e: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' } });
    PR.applyOutcome(e, { state: 'error', check: { state: 'error', error: 'no base branch main' } });
    expect(e.reentry.noted).toBeUndefined();
    PR.applyOutcome(o, { state: 'up-to-date' });
    expect(o.reentry).toBeUndefined();
    // No marker, nothing noted (a task without a re-entry is never given one).
    const none: any = taskA({});
    PR.noteOutcome(none, 'on-main', 'tip1', 'base1');
    expect(none.reentry).toBeUndefined();
  });
});

describe('HF2-PARK (A3): a reviewed task is never stranded by the sync, and an unknown worktree is never moved', () => {
  it('sync false (a task in review outside resume): a clean check is deferred, no commit and no ref move; the marker goes', () => {
    const g = fakeGit();
    const o: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' }, review_sha: TIP, gate_check: { ok: true, tip: TIP }, merge_conflict: reentryConflict });
    const out = PR.reenter({ run: g.run, task: o, tasks: [o], base: 'main', branch: 'queue/A', sync: false });
    expect(out.state).toBe('deferred');
    expect(out.lines).toEqual([expect.stringMatching(/^CHECKED A: main changed 1 of its file\(s\) .*the merge takes them in\. The reviewed branch is left as it is/)]);
    expect(g.did('commit-tree') || g.did('update-ref') || g.did('worktree')).toBe(false);
    PR.applyOutcome(o, out);
    expect(o.reentry).toBeUndefined();
    expect(o.merge_conflict).toBeUndefined();
    expect(o.review_sha).toBe(TIP);
  });
  it('sync false still records a conflict (no ref is moved for one anyway)', () => {
    const g = fakeGit({ trial: { code: 1, stdout: `${TREE}\0lib/a.js\0` } });
    expect(PR.reenter({ run: g.run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A', sync: false }).state).toBe('conflict');
  });
  it('holderOf fails closed: a worktree list that cannot be read throws, and reenter syncs nothing', () => {
    const g = fakeGit();
    const run = (args: string[]) => (args.includes('worktree') ? { code: 128, stdout: '' } : g.run(args));
    expect(() => PR.holderOf(run, 'queue/A')).toThrow(/worktree list failed/);
    const out = PR.reenter({ run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('error');
    expect(out.lines[0]).toMatch(/^NOTE A: git worktree list failed.*the branch is left as it is\./);
    expect(g.did('commit-tree') || g.did('update-ref')).toBe(false);
  });
});

describe('acceptance 2: a conflict names the paths in the brief and keeps the task out of merge --batch', () => {
  it('reenter: the CONFLICT line names the path; the branch is not moved; merge_conflict gets source reentry', () => {
    const g = fakeGit({ trial: { code: 1, stdout: `${TREE}\0lib/a.js\0` } });
    const o: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' } });
    const out = PR.reenter({ run: g.run, task: o, tasks: [o], base: 'main', branch: 'queue/A', now: new Date(NOW_ISO) });
    expect(out.state).toBe('conflict');
    expect(out.lines[0]).toMatch(/^CONFLICT A: main changed .* conflicts in lib\/a\.js\. .*resume A --reason fix/);
    expect(g.did('commit-tree') || g.did('update-ref')).toBe(false);
    PR.applyOutcome(o, out);
    expect(o.merge_conflict).toMatchObject({ source: 'reentry', files: [{ file: 'lib/a.js' }] });
    expect(o.reentry).toBeTruthy();
  });
  it('the fix round brief (resumeBlock) and a context prompt (promptLines) name the path and say to merge the base', () => {
    const o: any = taskA({ merge_conflict: reentryConflict });
    const brief = L.resumeBlock({ o, round: 1, reason: 'fix', original: '' });
    expect(brief).toContain('lib/a.js (also touched by B)');
    expect(brief).toMatch(/git merge main/);
    const ctx = PR.promptLines(o, { base: 'main', branch: 'queue/A' }).join('\n');
    expect(ctx).toContain('lib/a.js');
    expect(ctx).toContain('git merge main');
    expect(PR.promptLines(taskA(), { base: 'main', branch: 'queue/A' })).toEqual([]);
  });
  it('merge --batch (eligibility) leaves it out with the reason in one line', () => {
    const e = BM.eligibility(taskA({ merge_conflict: reentryConflict }), { tip: 'abc', ahead: 1, gate: 'green', done: 'off', into: 'main' });
    expect(e).toEqual({ ok: false, reason: 'back from a park with a conflict with main in lib/a.js: it merges alone after its conflict round (ravenseat resume A --reason fix)' });
  });
  it('a conflict a stopped merge recorded is not this rule, and is never replaced by a re-entry one', () => {
    const real = { at: NOW_ISO, files: [{ file: 'lib/x.js', tasks: [], commits: [] }] };
    expect(PR.batchReason(taskA({ merge_conflict: real }))).toBeNull();
    const o: any = taskA({ merge_conflict: real });
    PR.applyOutcome(o, { state: 'conflict', conflict: reentryConflict });
    expect(o.merge_conflict).toBe(real);
  });
});

describe('AUD-B6-2: a re-entry conflict on an auto-parked task is checked again after the lift', () => {
  const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js') as any;
  it('red first: the conflict keeps a marker through the lift, and a clean check later clears the record', () => {
    const o: any = taskA({ parked: { by: C.AUTO_PARK_BY, at: NOW_ISO, reason: 'gate-red', wait_on: ['gate-red'], wait_kind: 'gate-red' } });
    expect(C.isAutoPark(o)).toBe(true);
    const bad = PR.reenter({ run: fakeGit({ trial: { code: 1, stdout: `${TREE}\0lib/a.js\0` } }).run, task: o, tasks: [o], base: 'main', branch: 'queue/A', sync: false });
    expect(bad.state).toBe('conflict');
    PR.applyOutcome(o, bad);
    // The resume lifts an auto park (run.mjs liftParkOnResume): the park goes, nothing else is set.
    delete o.parked;
    // Fill's catch-up picks marked tasks (x.reentry) and resume asks needsReentry: both see it.
    expect(o.reentry).toBeTruthy();
    expect(PR.needsReentry(o)).toBe(true);
    // The conflict round merged the base: the trial merge is clean now, and the record and marker are cleared.
    const ok = PR.reenter({ run: fakeGit().run, task: o, tasks: [o], base: 'main', branch: 'queue/A', sync: false });
    expect(['deferred', 'up-to-date']).toContain(ok.state);
    PR.applyOutcome(o, ok);
    expect(o.merge_conflict).toBeUndefined();
    expect(o.reentry).toBeUndefined();
    expect(PR.needsReentry(o)).toBe(false);
  });
  it('a recorded re-entry conflict alone (no marker, no park) still needs the re-entry check', () => {
    expect(PR.needsReentry(taskA({ merge_conflict: reentryConflict }))).toBe(true);
    expect(PR.needsReentry(taskA({ merge_conflict: { at: NOW_ISO, files: [{ file: 'lib/x.js' }] } }))).toBe(false);
  });
});

describe('acceptance 3: a worktree with uncommitted changes is never touched', () => {
  it('a dirty worktree (tracked or untracked): NOT SYNCED, no commit, no ref move, no merge; the marker stays', () => {
    const g = fakeGit({ holder: '/wt/A', status: ' M lib/other.js\n?? lib/new.js\n' });
    const o: any = taskA({ reentry: { at: NOW_ISO, by: 'continue' } });
    const out = PR.reenter({ run: g.run, task: o, tasks: [o], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('dirty');
    expect(out.lines[0]).toMatch(/^NOT SYNCED A: \/wt\/A has 2 uncommitted change\(s\), so it is not touched/);
    expect(g.did('commit-tree')).toBe(false);
    expect(g.did('update-ref')).toBe(false);
    expect(g.calls.some((c) => c.includes('merge') && c[0] === '-C')).toBe(false);
    PR.applyOutcome(o, out);
    // The marker stays; cicd-RV49: with the outcome noted at the tips it was seen at.
    expect(o.reentry).toMatchObject({ at: NOW_ISO, by: 'continue', noted: { state: 'dirty' } });
    expect(PR.alreadyNoted(o, out.check.tipSha, out.check.baseSha)).toBe(true);
    expect(out.lines[0]).toContain('never track-result.md');
  });
  it('HF-FLOW-B: an untracked track-result.md alone (tidy.js IGNORE_UNTRACKED) is not dirty: the fast-forward goes ahead', () => {
    const g = fakeGit({ holder: '/wt/A', status: '?? track-result.md\n' });
    expect(PR.reenter({ run: g.run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' }).state).toBe('synced');
    expect(g.calls).toContainEqual(['-C', '/wt/A', 'merge', '--ff-only', '-q', MERGE]);
  });
  it('HF-FLOW-B: a tracked track-result.md change or another untracked file still counts', () => {
    const g = fakeGit({ holder: '/wt/A', status: '?? track-result.md\n M track-result.md\n' });
    const out = PR.reenter({ run: g.run, task: taskA(), tasks: [], base: 'main', branch: 'queue/A' });
    expect(out.state).toBe('dirty');
    expect(out.sync.dirty).toBe(1);
  });
});
