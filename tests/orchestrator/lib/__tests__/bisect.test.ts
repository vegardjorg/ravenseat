// GIT-BISECT-1: the pure parts of lib/bisect.js (the first bad commit git names, the task of a commit, the printed
// lines). The bisect itself (git, a seeded repo) is in __tests__/queueUndoMerge.test.ts.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const B = require('../../../../plugin/scripts/orchestrator/lib/bisect.js');

const SHA = 'a'.repeat(40);

describe('parseFirstBad', () => {
  it('reads the sha git names, and null without one', () => {
    expect(B.parseFirstBad(`Bisecting: 0 revisions left\n${SHA} is the first bad commit\ncommit ${SHA}`)).toBe(SHA);
    expect(B.parseFirstBad('Bisecting: 2 revisions left to test after this (roughly 1 step)')).toBeNull();
    expect(B.parseFirstBad(null)).toBeNull();
  });
});

describe('culpritOf', () => {
  const tasks = [
    { id: 'T-3', title: 'third', owned_files: ['lib/c.js'] },
    { id: 'T-9', title: 'recorded', owned_files: [], merge_commit: SHA },
  ];
  it('a queue merge subject names its task, with title and owned files', () => {
    expect(B.culpritOf({ sha: 'b', parents: ['p1', 'p2'], subject: "Merge branch 'queue/T-3'" }, tasks)).toEqual({ id: 'T-3', title: 'third', files: ['lib/c.js'], known: true });
  });
  it('a merge of a task no longer in the queue file is still named', () => {
    expect(B.culpritOf({ sha: 'b', parents: ['p1', 'p2'], subject: "Merge branch 'queue/GONE-1'" }, tasks)).toEqual({ id: 'GONE-1', title: '', files: [], known: false });
  });
  it('a task found by its recorded merge_commit (a squash or a reworded subject)', () => {
    expect(B.culpritOf({ sha: SHA, parents: ['p1'], subject: 'squash' }, tasks)?.id).toBe('T-9');
  });
  it('a commit by hand, or a one-parent commit with a merge-like subject, is no task', () => {
    expect(B.culpritOf({ sha: 'c', parents: ['p1'], subject: 'fix: by hand' }, tasks)).toBeNull();
    expect(B.culpritOf({ sha: 'c', parents: ['p1'], subject: "Merge branch 'queue/T-3'" }, tasks)).toBeNull();
    expect(B.culpritOf({ sha: 'c', parents: ['p1', 'p2'], subject: "Merge branch 'other/T-3'" }, tasks)).toBeNull();
  });
  it('the Queue-Task trailer names the task, also on a one-parent commit and before the subject (GITFLOW-1)', () => {
    expect(B.culpritOf({ sha: 'd', parents: ['p1'], subject: 'feat: squash', trailer: 'T-3' }, tasks)).toEqual({ id: 'T-3', title: 'third', files: ['lib/c.js'], known: true });
    expect(B.culpritOf({ sha: 'd', parents: ['p1', 'p2'], subject: "Merge branch 'queue/GONE-1'", trailer: 'T-3' }, tasks)?.id).toBe('T-3');
    expect(B.culpritOf({ sha: 'd', parents: ['p1'], subject: 'fix: by hand', trailer: '' }, tasks)).toBeNull();
  });
  it('a custom branch prefix', () => {
    expect(B.culpritOf({ sha: 'b', parents: ['p1', 'p2'], subject: "Merge branch 'q-T-3'" }, tasks, 'q-')?.id).toBe('T-3');
  });
});

describe('resultLines', () => {
  const ok = { ok: true, sha: SHA, subject: "Merge branch 'queue/T-3'", good: 'g'.repeat(40), bad: 'b'.repeat(40), steps: 2 };
  it('names the task and prints its undo line', () => {
    const lines = B.resultLines({ ...ok, culprit: { id: 'T-3', title: 'third', files: ['lib/c.js'], known: true } }, { cli: 'ravenseat' });
    expect(lines[0]).toContain(`first bad commit on the first-parent line: ${SHA.slice(0, 12)}`);
    expect(lines).toContain('Task: T-3 "third"');
    expect(lines).toContain('Owned files: lib/c.js');
    expect(lines).toContain('Undo it: ravenseat undo T-3');
  });
  it('a commit by hand gets a git revert line, never an undo', () => {
    const lines = B.resultLines({ ...ok, culprit: null }).join('\n');
    expect(lines).toContain(`git revert ${SHA.slice(0, 12)}`);
    expect(lines).not.toMatch(/Undo it: \S+ undo /);
  });
  it('no culprit: the reason and the candidates', () => {
    const lines = B.resultLines({ ok: false, reason: 'Only skipped commits are left.', candidates: [SHA] }).join('\n');
    expect(lines).toContain('no culprit named. Only skipped commits are left.');
    expect(lines).toContain(SHA.slice(0, 12));
  });
});

describe('confirmOnBase (BISECT-BASE-1)', () => {
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  const chain = ['KS-S10', 'KS-S20', 'SLIM-APPROVALASK-1'].map((id, i) => ({ id, commit: `c${i + 1}` }));
  const RED = 'tests/orchestrator/lib/__tests__/compactRestore.test.ts';

  it('16.12: a red file that is red on the base too in a full run gives BASE-RED and blames no task', () => {
    // Run alone the order-dependent file is green on the base, so the search blames a task; the full gate on the base
    // (the same shape as the batch gate) is red on the same file.
    const filesRed = (s: string) => s !== 'base';
    const c = BM.findCulprit({ base: 'base', chain, failing: [RED], filesRed });
    expect(c.id).not.toBeNull();
    const asked: string[] = [];
    const gate = (s: string) => (asked.push(s), { ok: false, files: [RED.replace(/\//g, '\\')] });
    const lines: string[] = [];
    const r = B.confirmOnBase(c, { base: 'base', gate, tipFiles: [RED], log: (l: string) => lines.push(l) });
    expect(asked).toEqual(['base']); // one extra gate run, on the base
    expect(r).toMatchObject({ id: null, index: -1, atBase: true, baseRed: true, baseFiles: [RED], cleared: c.id });
    expect(r.fullRuns).toBe(c.fullRuns + 1);
    expect(r.how).toMatch(/^BASE-RED: .*compactRestore\.test\.ts red on the base base too/);
    expect(r.how).toMatch(/Fix or quarantine the test on the base/);
    expect(lines).toEqual([r.how]);
    expect(r.how).not.toMatch(/CULPRIT/);
  });

  it('the full-gate search on trusted base evidence (baseGreen) is checked as well', () => {
    const gateRed = (s: string) => s !== 'base';
    const c = BM.findCulprit({ base: 'base', chain, gateRed, baseGreen: true });
    expect(c.id).toBe('KS-S10');
    const r = B.confirmOnBase(c, { base: 'base', gate: () => ({ ok: false }), tipFiles: [] });
    expect(r).toMatchObject({ id: null, atBase: true });
  });

  it('a red file that is green on the base still names the culprit as today', () => {
    const filesRed = (s: string) => s === 'c2' || s === 'c3';
    const c = BM.findCulprit({ base: 'base', chain, failing: [RED], filesRed });
    expect(c.id).toBe('KS-S20');
    const r = B.confirmOnBase(c, { base: 'base', gate: () => ({ ok: true }), tipFiles: [RED] });
    expect(r).toMatchObject({ id: 'KS-S20', index: 1, baseChecked: true });
    expect(r.how).toMatch(/green under the same gate/);
    // The base red on other files only: the tip's files are green there, so the blame stands.
    const other = B.confirmOnBase(c, { base: 'base', gate: () => ({ ok: false, files: ['tests/other.test.ts'] }), tipFiles: [RED] });
    expect(other.id).toBe('KS-S20');
  });

  it('no extra run when nobody is blamed or the search proved the base already; once per base with a memo', () => {
    let runs = 0;
    const gate = () => (runs++, { ok: true });
    const none = { id: null, index: -1, how: 'a flake', runs: 1, fullRuns: 0 };
    expect(B.confirmOnBase(none, { base: 'base', gate })).toBe(none);
    const checked = { id: 'T', index: 0, how: 'x', runs: 0, fullRuns: 2, baseChecked: true };
    expect(B.confirmOnBase(checked, { base: 'base', gate })).toBe(checked);
    expect(runs).toBe(0);
    const memo = new Map();
    const blamed = { id: 'T', index: 0, how: 'x', runs: 2, fullRuns: 0 };
    expect(B.confirmOnBase(blamed, { base: 'base', gate, memo }).fullRuns).toBe(1);
    expect(B.confirmOnBase(blamed, { base: 'base', gate, memo }).fullRuns).toBe(0);
    expect(runs).toBe(1);
  });

  it('a base check without a verdict blames nobody', () => {
    const blamed = { id: 'T', index: 0, how: 'x', runs: 2, fullRuns: 0 };
    expect(B.confirmOnBase(blamed, { base: 'base', gate: () => ({ ok: false, notRun: 'exit 3' }) })).toMatchObject({ id: null, notRun: true });
  });

  it('sharedRed folds slashes and case', () => {
    expect(B.sharedRed(['Tests/a.test.ts', 'b.test.ts'], ['tests\\a.test.ts'])).toEqual(['Tests/a.test.ts']);
    expect(B.sharedRed(null, ['x'])).toEqual([]);
  });
});

describe('cleanEnv', () => {
  it('drops every variable that points git at another repository or index', () => {
    const e = B.cleanEnv({ PATH: 'x', GIT_DIR: '/main/.git', GIT_INDEX_FILE: '/main/.git/index', GIT_WORK_TREE: '/main' });
    expect(e).toEqual({ PATH: 'x' });
  });
});
