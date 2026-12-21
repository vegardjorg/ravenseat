// =============================================================
// llmToCodeL1L5.test.ts: L1 deterministic pre-triage & L5 safe batchSuggestion file-cap + cycle filtering.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage');
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch');

describe('L1 deterministicPreTriage', () => {
  const queue = { resolved: [], tasks: [] };

  it('approves pure doc/test tasks and unchanged single-file K/mechanical tasks', () => {
    expect(
      T.deterministicPreTriage(
        { id: 'DOC-1', status: 'waiting', class: 'D', owned_files: ['docs/readme.md', 'tests/foo.test.ts'], added_at: '2026-12-10T00:00:00Z' },
        queue,
        { now: Date.parse('2026-12-10T05:00:00Z'), headAt: () => 'abc1234', commitsSince: () => 0 },
      ).ready,
    ).toBe(true);

    expect(
      T.deterministicPreTriage(
        { id: 'K-1', status: 'waiting', class: 'K', owned_files: ['src/format.js'], added_at: '2026-12-10T00:00:00Z' },
        queue,
        { headAt: () => 'abc1234', commitsSince: () => 0 },
      ).ready,
    ).toBe(true);
  });

  // WEEKEND-REVIEW-1 Q3: a docs/tests task was ready with no check of git, age or dependencies.
  it('a docs/tests task is ready only with codeVerdict: no commit since, a known base, fresh enough, dependencies in', () => {
    const o = { id: 'DOC-1', status: 'waiting', class: 'D', owned_files: ['docs/readme.md', 'tests/foo.test.ts'], added_at: '2026-12-10T00:00:00Z' };
    const git = { now: Date.parse('2026-12-10T05:00:00Z'), headAt: () => 'abc1234', commitsSince: () => 0 };
    const ready = (extra: object, over: object = {}) => T.deterministicPreTriage({ ...o, ...extra }, { resolved: [], tasks: [{ id: 'DEP-1', status: 'done', done: '2026-12-10T03:00:00Z' }] }, { ...git, ...over }).ready;
    expect(ready({})).toBe(true);
    expect(ready({}, { commitsSince: () => 1 })).toBe(false);
    expect(ready({}, { commitsSince: () => null })).toBe(false);
    expect(ready({}, { headAt: () => null })).toBe(false);
    expect(ready({}, { headAt: null, commitsSince: null })).toBe(false);
    expect(ready({ added_at: '2026-12-01T00:00:00Z' })).toBe(false);
    expect(ready({ added_at: undefined })).toBe(false);
    expect(ready({ depends_on: ['DEP-1'] })).toBe(false); // merged after the task was added
    expect(ready({ depends_on: ['GONE-1'] })).toBe(false); // not in the queue
    expect(ready({}, { config: { triage: { skipMaxAgeHours: 2 } } })).toBe(false);
  });

  // MECHANICAL_ADDED_BY_RE was a prefix match, so a task id (the track that added it) counted as a mechanical source.
  it('a mechanical source is matched by its whole name: base gate and ci watch are, GATE-20 and AUTO-UNBLOCK-2 are not', () => {
    const ready = (by: string) =>
      T.deterministicPreTriage(
        { id: 'M-1', status: 'waiting', class: 'D', owned_files: ['src/format.js'], added_at: '2026-12-10T00:00:00Z', added_by: by },
        queue,
        { headAt: () => 'abc1234', commitsSince: () => 0 },
      ).ready;
    for (const by of ['base gate', 'base-gate', 'ci watch', 'review-item', 'ravenseat review-item', 'gate']) expect([by, ready(by)]).toEqual([by, true]);
    for (const by of ['GATE-20', 'AUTO-UNBLOCK-2', 'LINT-3', 'CI-WATCH-1', 'gate agent']) expect([by, ready(by)]).toEqual([by, false]);
  });

  it('fails closed on sensitive paths, D+, planNeed, open questions, >3 files, or recent commits', () => {
    expect(
      T.deterministicPreTriage(
        { id: 'S-1', status: 'waiting', class: 'K', owned_files: ['src/auth/login.ts'] },
        queue,
      ).ready,
    ).toBe(false);

    expect(
      T.deterministicPreTriage(
        { id: 'DP-1', status: 'waiting', class: 'D+', owned_files: ['docs/guide.md'] },
        queue,
      ).ready,
    ).toBe(false);

    expect(
      T.deterministicPreTriage(
        { id: 'PL-1', status: 'waiting', class: 'K', owned_files: ['docs/guide.md'] },
        queue,
        { planNeed: true },
      ).ready,
    ).toBe(false);

    expect(
      T.deterministicPreTriage(
        { id: 'Q-1', status: 'waiting', class: 'K', owned_files: ['docs/guide.md'], waiting_on: ['Q1'] },
        queue,
      ).ready,
    ).toBe(false);

    expect(
      T.deterministicPreTriage(
        { id: 'CHG-1', status: 'waiting', class: 'K', owned_files: ['src/format.js'], added_at: '2026-12-10T00:00:00Z' },
        queue,
        { headAt: () => 'abc1234', commitsSince: () => 2 },
      ).ready,
    ).toBe(false);

    // Fails closed on hold, stale/done verdict, directory/glob ownership, compound sensitive names, or missing git callbacks.
    expect(
      T.deterministicPreTriage(
        { id: 'H-1', status: 'waiting', class: 'K', owned_files: ['docs/guide.md'], hold: { reason: 'wait', at: '2026-12-10T00:00:00Z' } },
        queue,
      ).ready,
    ).toBe(false);
    expect(
      T.deterministicPreTriage(
        { id: 'ST-1', status: 'waiting', class: 'K', owned_files: ['docs/guide.md'], triage: { verdict: 'stale' } },
        queue,
      ).ready,
    ).toBe(false);
    expect(
      T.deterministicPreTriage(
        { id: 'DIR-1', status: 'waiting', class: 'K', owned_files: ['docs/'] },
        queue,
      ).ready,
    ).toBe(false);
    expect(
      T.deterministicPreTriage(
        { id: 'AUTH-1', status: 'waiting', class: 'K', owned_files: ['src/useAuth.ts'], added_at: '2026-12-10T00:00:00Z' },
        queue,
        { headAt: () => 'abc1234', commitsSince: () => 0 },
      ).ready,
    ).toBe(false);
    expect(
      T.deterministicPreTriage(
        { id: 'NOGIT-1', status: 'waiting', class: 'K', owned_files: ['src/format.js'], added_at: '2026-12-10T00:00:00Z' },
        queue,
      ).ready,
    ).toBe(false);
  });
});

describe('L5 batchSuggestion maxFiles cap and cycle filtering', () => {
  it('splits bins when unique owned_files would exceed maxFiles (hard cap even when sum < min)', () => {
    const q = {
      projects: { app: { title: 'App', prefixes: ['A-'] } },
      tasks: [
        { id: 'A-1', title: 't1', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm1.md', batched: true, content_min: 20, owned_files: ['f1.js', 'f2.js', 'f3.js'] },
        { id: 'A-2', title: 't2', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm2.md', batched: true, content_min: 20, owned_files: ['f4.js', 'f5.js', 'f6.js'] },
        { id: 'A-3', title: 't3', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm3.md', batched: true, content_min: 20, owned_files: ['f7.js', 'f8.js'] },
        { id: 'A-4', title: 't4', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm4.md', batched: true, content_min: 20, owned_files: ['f9.js', 'f10.js'] },
      ],
    };
    const res = B.batchSuggestion(q, { maxFiles: 6, checkCycles: true });
    expect(res.length).toBe(2);
    expect(res.every((p: { files: number }) => p.files <= 6)).toBe(true);

    // Two 4-file tasks (total 8 > 6) must NOT be merged into an 8-file package even when a single task is below measure.min.
    const qHard = {
      projects: { app: { title: 'App', prefixes: ['A-'] } },
      tasks: [
        { id: 'A-1', title: 't1', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm1.md', batched: true, content_min: 20, owned_files: ['f1.js', 'f2.js', 'f3.js', 'f4.js'] },
        { id: 'A-2', title: 't2', status: 'waiting', class: 'D', domain: 'core', value: 2, source: 'test', mission: 'm2.md', batched: true, content_min: 20, owned_files: ['f5.js', 'f6.js', 'f7.js', 'f8.js'] },
      ],
    };
    // They stay in the batch queue, and the caller hears it with the reason (WEEKEND-REVIEW-1 Q2: they vanished silently).
    const left: { parts: string[]; why: string }[] = [];
    expect(B.batchSuggestion(qHard, { maxFiles: 6, checkCycles: true, left })).toEqual([]);
    expect(left.map((x) => x.parts)).toEqual([['A-1'], ['A-2']]);
    for (const x of left) expect(x.why).toBe('20 min is under the 30 min floor, and more would pass the file cap of 6');
  });

  // WEEKEND-REVIEW-1 Q2: K is 90-120 min, so two 70 min tasks fit no bin under the max; the old path packs them (140).
  it('a bin under the floor goes past the max to reach it, as without a cap, but never past the file cap', () => {
    const k = (id: string, files: string[], min = 70) => ({ id, title: id, status: 'waiting', class: 'K', domain: 'core', value: 2, source: 'test', mission: 'm.md', batched: true, content_min: min, owned_files: files });
    const projects = { app: { title: 'App', prefixes: ['A-'] } };
    const two = { projects, tasks: [k('A-1', ['a.js']), k('A-2', ['b.js'])] };
    const left: { parts: string[]; why: string }[] = [];
    const capped = B.batchSuggestion(two, { maxFiles: 6, checkCycles: true, left });
    expect(capped).toMatchObject([{ parts: ['A-1', 'A-2'], sum: 140, files: 2, out: false }]);
    expect(B.batchSuggestion(two)).toMatchObject([{ parts: ['A-1', 'A-2'], sum: 140 }]);
    expect(left).toEqual([]);
    expect(B.batchSuggestion({ projects, tasks: [k('A-1', ['a.js', 'b.js']), k('A-2', ['c.js'])] }, { maxFiles: 2, left })).toEqual([]);
    expect(left.map((x) => x.parts)).toEqual([['A-1'], ['A-2']]);
  });

  it('a rest under the floor is said with its reason, with and without a file cap', () => {
    const k = (id: string, min: number) => ({ id, title: id, status: 'waiting', class: 'K', domain: 'core', value: 2, source: 'test', mission: 'm.md', batched: true, content_min: min, owned_files: [`${id}.js`] });
    const q = { projects: { app: { title: 'App', prefixes: ['A-'] } }, tasks: [k('A-1', 60), k('A-2', 60), k('A-3', 30)] };
    for (const maxFiles of [6, null]) {
      const left: { parts: string[]; why: string }[] = [];
      expect(B.batchSuggestion(q, { maxFiles, left }).map((p: { parts: string[] }) => p.parts)).toEqual([['A-1', 'A-2']]);
      expect(left).toMatchObject([{ class: 'K', parts: ['A-3'], sum: 30, why: '30 min is under the 90 min floor' }]);
    }
  });

  it('drops cyclic batch packages when checkCycles is true', () => {
    const q = {
      projects: { app: { title: 'App', prefixes: ['A-'] } },
      tasks: [
        { id: 'A-1', title: 't1', status: 'waiting', class: 'K', batched: true, content_min: 50, owned_files: ['a.js'] },
        { id: 'A-MID', title: 'mid', status: 'waiting', class: 'D', depends_on: ['A-1'], owned_files: ['m.js'] },
        { id: 'A-2', title: 't2', status: 'waiting', class: 'K', batched: true, content_min: 50, depends_on: ['A-MID'], owned_files: ['b.js'] },
      ],
    };
    const left: { parts: string[]; why: string }[] = [];
    expect(B.batchSuggestion(q, { checkCycles: true, left })).toEqual([]);
    expect(left).toMatchObject([{ parts: ['A-1', 'A-2'] }]);
    expect(left[0].why).toMatch(/cycle/i);
  });
});
