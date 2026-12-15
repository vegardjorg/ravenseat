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

describe('cleanEnv', () => {
  it('drops every variable that points git at another repository or index', () => {
    const e = B.cleanEnv({ PATH: 'x', GIT_DIR: '/main/.git', GIT_INDEX_FILE: '/main/.git/index', GIT_WORK_TREE: '/main' });
    expect(e).toEqual({ PATH: 'x' });
  });
});
