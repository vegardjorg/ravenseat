// =============================================================
// startChain.test.ts: AUD-B1-3, the start chain outside the attempt module (that part is in attempt.test.ts).
//   (3) the free-disk floor holds fix and unblock tasks too (lib/logic/select.js selectNext);
//   (4) a queue start clears a stale picked_by (cli/tracks.mjs markStarted);
//   (7h) `fill --ids A,A` names A once (lib/logic/select.js fillIds).
// Pure calls on in-memory queues: no process, no file written.
// =============================================================
import { describe, expect, it } from 'vitest';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[]; limits?: Record<string, unknown>; resolved?: string[] };
/* eslint-disable @typescript-eslint/no-require-imports */
const S = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js') as {
  selectNext: (queue: Queue, now?: number, opt?: { load?: Record<string, unknown> }) => { id: string }[];
  fillIds: (values: string[]) => string[];
};
/* eslint-enable @typescript-eslint/no-require-imports */

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  ...extra,
});
const queueOf = (tasks: Task[]): Queue => ({
  tasks,
  limits: { maxConcurrent: 4, maxDPlus: 2, maxPerDomain: 7, maxDb: 6, minFreeMemoryPct: 10 },
  resolved: [],
});

describe('AUD-B1-3 (3): the free-disk floor holds every start', () => {
  const tasks = () => [task('F', { fixes: ['X'] }), task('U', { labels: ['unblock'] }), task('N')];

  it('a full disk starts nothing, fix and unblock tasks included', () => {
    expect(S.selectNext(queueOf(tasks()), Date.now(), { load: { freeMemoryPct: 90, freeDiskGb: 0.1 } })).toEqual([]);
  });

  it('with disk to spare all three start, and the fix task may still pass a full slot count', () => {
    expect(S.selectNext(queueOf(tasks()), Date.now(), { load: { freeMemoryPct: 90, freeDiskGb: 500 } }).map((x) => x.id).sort()).toEqual(['F', 'N', 'U']);
    const full = { ...queueOf([task('F', { fixes: ['X'] })]), limits: { maxConcurrent: 0, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 } };
    expect(S.selectNext(full).map((x) => x.id)).toEqual(['F']);
  });
});

describe('AUD-B1-3 (7h): fill --ids', () => {
  it('splits on commas, trims and names each task once, in the order given', () => {
    expect(S.fillIds(['A,A', ' B ', 'A', 'C,,B'])).toEqual(['A', 'B', 'C']);
    expect(S.fillIds([])).toEqual([]);
  });
});

describe('AUD-B1-3 (4): a queue start is the queue agent', () => {
  it('markStarted clears a stale picked_by and picked_at', async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const o = task('P', { picked_by: 'someone', picked_at: '2026-12-01T10:00:00.000Z' });
    const q = queueOf([o]);
    T.markStarted(q, o);
    expect(o.status).toBe('running');
    expect(o).not.toHaveProperty('picked_by');
    expect(o).not.toHaveProperty('picked_at');
  });
});
