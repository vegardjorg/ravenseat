// =============================================================
// pulseCheck.test.ts: the pulse's auto-unblock dry run (cli/pulseCheck.mjs autoUnblockStep -> lib/autoUnblock.js
// dryStep) makes no copy of the queue when nothing is in review or parked (PERF-SMALL-1). Measured 17.12: every pulse
// deep-copied the whole 1.65 MB queue for a dry run that could change nothing. Pure logic only: no process starts.
// =============================================================
import { describe, it, expect, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;

const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, status: 'waiting', attempts: [], ...extra });
const facts = (gone: unknown = []) => ({ now: Date.now(), heldIds: [], busy: [], merging: [], cli: 'ravenseat', gone, gateWaiting: [], unknown: [], unmerged: null, reviewRows: null });
const copy = (q: object) => JSON.parse(JSON.stringify(q));

describe('PERF-SMALL-1: the auto-unblock dry run skips the queue copy when nothing is in review or parked', () => {
  it('no task in review and none parked: the clone is never called and nothing changes', () => {
    const queue = { tasks: [task('A'), task('B', { status: 'running' }), task('C', { status: 'done' })] };
    const clone = vi.fn(copy);
    const r = AU.dryStep(queue, facts(), { clone });
    expect(clone).not.toHaveBeenCalled();
    expect(r).toEqual({ changed: false, lines: [], items: [], rows: [] });
    // The same answer the full step gives on that queue.
    const full = AU.step(copy(queue), facts());
    expect(full.changed).toBe(false);
    expect(full.lines).toEqual([]);
    expect(full.items).toEqual([]);
  });

  it('a task in review, a parked task, a gone mark or GONE facts: the step runs on a copy', () => {
    const cases = [
      { tasks: [task('A', { status: 'review' })] },
      { tasks: [task('A', { parked: { by: 'owner', at: new Date().toISOString() } })] },
      { tasks: [task('A', { status: 'running', attempts: [{ id: 'a1', gone: { at: new Date().toISOString(), sign: 'gone' } }] })] },
    ];
    for (const queue of cases) {
      const clone = vi.fn(copy);
      AU.dryStep(queue, facts(), { clone });
      expect(clone).toHaveBeenCalledTimes(1);
    }
    const plain = { tasks: [task('A', { status: 'running' })] };
    for (const gone of [null, [{ id: 'A', attempt: 'a1' }]]) {
      const clone = vi.fn(copy);
      AU.dryStep(plain, facts(gone), { clone });
      expect(clone).toHaveBeenCalledTimes(1);
    }
  });

  it('the dry run never changes the queue it was given', () => {
    const queue = { tasks: [task('A', { status: 'review' })] };
    const before = JSON.stringify(queue);
    AU.dryStep(queue, facts(), { clone: copy });
    expect(JSON.stringify(queue)).toBe(before);
  });
});
