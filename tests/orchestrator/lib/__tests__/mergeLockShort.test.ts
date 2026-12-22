// =============================================================
// mergeLockShort.test.ts: the rules of MERGE-LOCK-SHORT-1 (cli/merge/afterMerge.mjs), without a process or a repo.
//
// Locks: the release is noted in the merge state before the lock goes back, and a state that cannot be written keeps the
// lock (releaseBeforeFill); which merge still runs without its lock, and which is cut off (stillFinishing); the time log
// is read before the queue lock is taken (editWithReviewStart). The real merge: __tests__/mergeLockShort.e2e.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import * as AM from '../../../../plugin/scripts/orchestrator/cli/merge/afterMerge.mjs';

type State = { lock_released?: { pid: number; host: string; at: string } };
const M = AM as unknown as {
  releaseBeforeFill: (x: { lockCtl: { release: () => void }; mstate: State; saveState: () => boolean }) => boolean;
  stillFinishing: (state: State | null, x?: { host?: string; alive?: (h: { pid: number }) => boolean; now?: number }) => State['lock_released'] | null;
  editWithReviewStart: (id: string, o: object, write: (q: object, start: string | null) => unknown, io: object) => unknown;
};

describe('releaseBeforeFill', () => {
  it('saves the release in the merge state first, then gives the lock back', () => {
    const order: string[] = [];
    const mstate: State = {};
    const ok = M.releaseBeforeFill({
      lockCtl: { release: () => order.push('release') },
      mstate,
      saveState: () => order.push(`save ${mstate.lock_released?.pid}`) > 0,
    });
    expect(ok).toBe(true);
    expect(order).toEqual([`save ${process.pid}`, 'release']);
  });

  it('keeps the lock when the merge state cannot be written', () => {
    const mstate: State = {};
    let released = false;
    const ok = M.releaseBeforeFill({ lockCtl: { release: () => { released = true; } }, mstate, saveState: () => false });
    expect(ok).toBe(false);
    expect(released).toBe(false);
    expect(mstate).toEqual({});
  });
});

describe('stillFinishing', () => {
  const at = '2026-12-22T10:00:00.000Z';
  const state: State = { lock_released: { pid: 42, host: 'pc', at } };
  const now = Date.parse(at) + 60_000;
  const hour = now + 3_600_000;

  it.each([
    ['a live pid on this host', state, { host: 'pc', alive: () => true, now }, true],
    ['a dead pid on this host: cut off', state, { host: 'pc', alive: () => false, now }, false],
    ['another host, where the pid cannot be checked', state, { host: 'other', alive: () => false, now }, true],
    ['a live pid long after the last step must have ended: reused', state, { host: 'pc', alive: () => true, now: hour }, false],
    ['another host long after', state, { host: 'other', alive: () => true, now: hour }, false],
    ['a time that cannot be read', { lock_released: { pid: 42, host: 'pc', at: '?' } }, { host: 'pc', alive: () => true, now }, false],
    ['a merge that still has its lock', {}, { host: 'pc', alive: () => true, now }, false],
    ['no merge state', null, { host: 'pc', alive: () => true, now }, false],
  ] as const)('%s', (_name, s, x, expected) => {
    expect(M.stillFinishing(s as State | null, x) !== null).toBe(expected);
  });
});

describe('editWithReviewStart', () => {
  const run = (o: object, rows: object[]) => {
    const order: string[] = [];
    let start: string | null | undefined;
    M.editWithReviewStart('A', o, (_q, s) => { order.push('write'); start = s; }, {
      readLog: () => { order.push('read the time log'); return rows; },
      editQueue: (fn: (q: object) => unknown) => { order.push('take the queue lock'); fn({ tasks: [] }); },
    });
    return { order, start };
  };

  it('reads the time log before it takes the queue lock', () => {
    expect(run({ t_receive: '2026-12-22T09:00:00.000Z' }, [])).toEqual({ order: ['read the time log', 'take the queue lock', 'write'], start: null });
  });

  it('reads no log for a task that has its review start', () => {
    expect(run({ t_review: '2026-12-22T09:00:00.000Z' }, []).order).toEqual(['take the queue lock', 'write']);
  });
});
