// =============================================================
// timeLogOnce.test.ts: one read of the time log for a whole command (cli/tracks.mjs timeLogOnce).
//
// `ravenseat show` asked for the log once per track check and once per track. The rows are now read at the first ask, from
// the earliest start any of the checks needs, and a read that failed stays failed for the command. The read is passed in,
// so nothing here touches a file; the real commands are counted in queueNoAgent.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Row = { event: string };
type Log = { rows: () => Row[]; rowsOrThrow: () => Row[] };
type Queue = { limits?: { dailyBudget?: number }; tasks: { status: string; started?: string }[] };

const TRACKS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'tracks.mjs');
const { timeLogOnce } = (await import(pathToFileURL(TRACKS).href)) as {
  timeLogOnce: (queue: Queue, o: { read: (w: { from: number | null }) => Row[]; now: number }) => Log;
};

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-31T10:00:00.000Z');
const running = (daysAgo: number) => ({ status: 'running', started: new Date(NOW - daysAgo * DAY).toISOString() });

function counted(queue: Queue, answer: () => Row[] = () => [{ event: 'start' }]) {
  const asked: (number | null)[] = [];
  const log = timeLogOnce(queue, {
    now: NOW,
    read: ({ from }) => {
      asked.push(from);
      return answer();
    },
  });
  return { log, asked };
}

describe('timeLogOnce', () => {
  it('reads nothing before the first ask, and once for every ask after it', () => {
    const { log, asked } = counted({ tasks: [running(1)] });
    expect(asked).toEqual([]);
    const first = log.rows();
    expect(log.rows()).toBe(first);
    expect(log.rowsOrThrow()).toBe(first);
    expect(asked).toHaveLength(1);
  });

  it('reads from the earliest start the checks need: the active tasks, and two days for a daily budget', () => {
    const from = (queue: Queue) => {
      const { log, asked } = counted(queue);
      log.rows();
      return asked[0];
    };
    expect(from({ tasks: [running(1), running(5), { status: 'done', started: new Date(NOW - 90 * DAY).toISOString() }] })).toBe(NOW - 5 * DAY);
    expect(from({ limits: { dailyBudget: 50 }, tasks: [running(1)] })).toBe(NOW - 2 * DAY);
    expect(from({ limits: { dailyBudget: 50 }, tasks: [running(5)] })).toBe(NOW - 5 * DAY);
    expect(from({ limits: { dailyBudget: 50 }, tasks: [] })).toBe(NOW - 2 * DAY);
  });

  it('reads everything when an active task has no start time, also with a daily budget', () => {
    const { log, asked } = counted({ limits: { dailyBudget: 50 }, tasks: [running(1), { status: 'running' }] });
    log.rows();
    expect(asked).toEqual([null]);
  });

  it('a log that cannot be read is no rows for the track checks and the same error for the budget, from one read', () => {
    const error = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const { log, asked } = counted({ tasks: [running(1)] }, () => {
      throw error;
    });
    expect(log.rows()).toEqual([]);
    expect(() => log.rowsOrThrow()).toThrow(error);
    expect(log.rows()).toEqual([]);
    expect(asked).toHaveLength(1);
  });
});
