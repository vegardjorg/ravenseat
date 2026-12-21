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
        { id: 'DOC-1', status: 'waiting', class: 'D', owned_files: ['docs/readme.md', 'tests/foo.test.ts'] },
        queue,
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
    expect(B.batchSuggestion(qHard, { maxFiles: 6, checkCycles: true })).toEqual([]);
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
    expect(B.batchSuggestion(q, { checkCycles: true })).toEqual([]);
  });
});
