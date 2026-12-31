// =============================================================
// queueStatistics.test.ts: the statistics on the kanban board for the work queue (scripts/orchestrator/lib/queueStatistics.js).
//
// Proves that the numbers are computed from the queue and the time log without a copy of the rules: the estimate is queueLogic.estimate
// (content × class weight), usage is timeCost.usageEvents (cumulative rows per agent), the night share follows
// the night window, and the dates are local dates (Europe/Oslo in the tests). The median is the main number; tasks without a start time or with impossible times
// are not counted in the times, and the number excluded is in the answer.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = {
  id: string;
  class: 'K' | 'D' | 'D+' | 'U';
  status: string;
  content_min?: number;
  started?: string;
  delivered?: string;
  done?: string;
  external?: boolean;
};
type Row = Record<string, unknown>;
type Stat = {
  windowDays: number;
  keyFigures: {
    cycleMedian: number | null;
    cycleCount: number;
    accuracy: number | null;
    usageToday: number;
    dailyBudget: number | null;
  };
  donePerDay: { day: string; K: number; D: number; 'D+': number; U: number; sum: number }[];
  perClass: {
    class: string;
    count: number;
    work: { median: number | null; average: number | null };
    review: { median: number | null; average: number | null };
    estimateAverage: number | null;
  }[];
  costPerDay: { day: string; usd: number; night: number }[];
  context: { count: number; median: number | null; max: number | null; cap: number };
  excluded: { cycle: number; class: number; context: number };
  models: { model: string; count: number }[];
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics') as {
  WINDOW_DAYS: number;
  CONTEXT_CAP: number;
  median: (xs: number[]) => number | null;
  average: (xs: number[]) => number | null;
  daysBackward: (now: number, n: number) => string[];
  statistics: (
    queue: { tasks: Task[]; limits?: Record<string, unknown> },
    rows: Row[],
    option?: { now?: number },
  ) => Stat;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost') as {
  costUsd: (tokens: Record<string, number>, model?: string) => number;
};

// Now: 30.09.2026 at 12:00 in Oslo (summer time, UTC+2).
const NOW = Date.parse('2026-09-30T10:00:00Z');
const ts = (iso: string) => new Date(Date.parse(iso)).toISOString();

describe('helpers', () => {
  it('median and average', () => {
    expect(S.median([])).toBeNull();
    expect(S.median([5, 1, 3])).toBe(3);
    expect(S.median([4, 1, 3, 2])).toBe(2.5);
    expect(S.average([1, 2, 6])).toBe(3);
  });

  it('daysBackward: Oslo dates, today last, no day skipped at the daylight saving switch', () => {
    const d = S.daysBackward(NOW, 3);
    expect(d).toEqual(['2026-09-28', '2026-09-29', '2026-09-30']);
    // 26.10.2026 at 00:30 Oslo time (standard time); summer time ended the night before 25.10.
    const after = S.daysBackward(Date.parse('2026-10-25T23:30:00Z'), 3);
    expect(after).toEqual(['2026-10-24', '2026-10-25', '2026-10-26']);
    // Late evening UTC is the next day in Oslo.
    expect(S.daysBackward(Date.parse('2026-09-30T22:30:00Z'), 1)).toEqual(['2026-10-01']);
  });
});

describe('statistics: tasks', () => {
  const queue = {
    limits: { dailyBudget: 50 },
    tasks: [
      // K: estimate 30 min. 60 min work + 30 min review = 90 min cycle (3.0 × the estimate).
      {
        id: 'K1',
        class: 'K',
        status: 'done',
        content_min: 30,
        started: ts('2026-09-30T06:00:00Z'),
        delivered: ts('2026-09-30T07:00:00Z'),
        done: ts('2026-09-30T07:30:00Z'),
      },
      // K: 20 + 10 = 30 min (1.0 ×).
      {
        id: 'K2',
        class: 'K',
        status: 'done',
        content_min: 30,
        started: ts('2026-09-29T06:00:00Z'),
        delivered: ts('2026-09-29T06:20:00Z'),
        done: ts('2026-09-29T06:30:00Z'),
      },
      // D: estimate 30 × 1.3 = 39 min. Done 23:30 UTC 28.09 = 29.09 Oslo date. 78 min (2.0 ×).
      {
        id: 'D1',
        class: 'D',
        status: 'done',
        content_min: 30,
        started: ts('2026-09-28T22:12:00Z'),
        delivered: ts('2026-09-28T23:00:00Z'),
        done: ts('2026-09-28T23:30:00Z'),
      },
      // Without delivered: included in the cycle time, excluded from the time per class.
      {
        id: 'U1',
        class: 'U',
        status: 'done',
        content_min: 50,
        started: ts('2026-09-27T10:00:00Z'),
        done: ts('2026-09-27T10:30:00Z'),
      },
      // Done outside the queue (no started): counted as done, excluded from the times.
      { id: 'X1', class: 'K', status: 'done', done: ts('2026-09-30T08:00:00Z') },
      // Impossible time (done before started): excluded.
      {
        id: 'X2',
        class: 'K',
        status: 'done',
        started: ts('2026-09-30T08:00:00Z'),
        done: ts('2026-09-30T07:00:00Z'),
      },
      // Older than 7 days: not in "finished last 7 days", but in the 14-day window.
      {
        id: 'G1',
        class: 'K',
        status: 'done',
        content_min: 30,
        started: ts('2026-09-20T06:00:00Z'),
        delivered: ts('2026-09-20T06:30:00Z'),
        done: ts('2026-09-20T06:30:00Z'),
      },
      // Outside the 14-day window: not included at all.
      {
        id: 'G2',
        class: 'K',
        status: 'done',
        started: ts('2026-09-01T06:00:00Z'),
        done: ts('2026-09-01T09:00:00Z'),
      },
      // Not done, and an entry outside the queue: never included.
      { id: 'V1', class: 'K', status: 'waiting' },
      {
        id: 'E1',
        class: 'K',
        status: 'done',
        external: true,
        started: ts('2026-09-30T06:00:00Z'),
        done: ts('2026-09-30T09:00:00Z'),
      },
    ] as Task[],
  };
  const s = S.statistics(queue, [], { now: NOW });

  it('finished last 7 days (Oslo date), without entries outside the queue', () => {
    // K1, K2, D1, U1, X1, X2 (G1 is 10 days old, G2 outside the window, E1 is an external entry).
    expect(s.donePerDay.slice(-7).reduce((n, r) => n + r.sum, 0)).toBe(6);
  });

  it('median cycle time and accuracy; without a start time and impossible times are excluded', () => {
    // Cycles: K1 90, K2 30, D1 78, U1 30, G1 30 → median 30.
    expect(s.keyFigures.cycleMedian).toBe(30);
    expect(s.keyFigures.cycleCount).toBe(5);
    expect(s.excluded.cycle).toBe(2); // X1, X2
    // Actual / estimated: K1 3.0, K2 1.0, D1 2.0, U1 30/30 = 1.0, G1 1.0 → median 1.0.
    expect(s.keyFigures.accuracy).toBe(1);
  });

  it('finished per day, stacked per class, by Oslo date', () => {
    expect(s.donePerDay).toHaveLength(S.WINDOW_DAYS);
    const day = (d: string) => s.donePerDay.find((r) => r.day === d);
    expect(day('2026-09-30')).toMatchObject({ K: 3, sum: 3 }); // K1, X1, X2
    expect(day('2026-09-29')).toMatchObject({ K: 1, D: 1, sum: 2 }); // K2, D1 (23:30 UTC 28.09)
    expect(day('2026-09-28')?.sum).toBe(0);
  });

  it('time per class: work and review, median and average, and estimated average from queueLogic.estimate', () => {
    const k = s.perClass.find((x) => x.class === 'K');
    // K1 (60/30), K2 (20/10), G1 (30/0).
    expect(k).toMatchObject({
      count: 3,
      work: { median: 30, average: 37 },
      review: { median: 10, average: 13 },
      estimateAverage: 30,
    });
    const d = s.perClass.find((x) => x.class === 'D');
    expect(d).toMatchObject({
      count: 1,
      work: { median: 48 },
      review: { median: 30 },
      estimateAverage: 39,
    });
    expect(s.perClass.find((x) => x.class === 'U')?.count).toBe(0); // U1 missing delivered
    expect(s.excluded.class).toBe(3); // X1, X2, U1
  });

  it('the daily budget is included when it is set', () => {
    expect(s.keyFigures.dailyBudget).toBe(50);
    expect(S.statistics({ tasks: [] }, [], { now: NOW }).keyFigures.dailyBudget).toBeNull();
  });
});

describe('TIME-HONEST-1: quiet time is not work', () => {
  const at = (min: number) => new Date(Date.parse('2026-09-30T00:00:00Z') + min * 60_000).toISOString();
  type Quiet = Stat & { excluded: { quiet: { gaps: number; minutes: number } } };
  const run = (tasks: Partial<Task>[], activityRows?: Row[]) =>
    S.statistics({ tasks: tasks.map((o, i) => ({ id: `T${i}`, class: 'K', status: 'done', content_min: 30, ...o })) as Task[] }, [], {
      now: NOW,
      activityRows,
    } as { now: number }) as Quiet;
  const times = (s: Quiet) => {
    const k = s.perClass.find((x) => x.class === 'K');
    return { cycle: s.keyFigures.cycleMedian, work: k?.work.median, review: k?.review.median };
  };
  /** A row every 5 minutes, with none between `from` and `to`. */
  const log = (from: number, to: number) =>
    Array.from({ length: 60 }, (_, i) => i * 5)
      .filter((m) => m <= from || m >= to)
      .map((m) => ({ time: at(m), event: 'session' }));

  it('a 100 minute gap with no rows leaves the cycle time unchanged', () => {
    const awake = times(run([{ started: at(0), delivered: at(40), done: at(60) }], log(0, 5)));
    expect(awake).toEqual({ cycle: 60, work: 40, review: 20 });
    // The same task with the machine asleep for 100 minutes: in the work, then in the review.
    const work = run([{ started: at(0), delivered: at(140), done: at(160) }], log(20, 120));
    expect(times(work)).toEqual(awake);
    expect(work.excluded.quiet).toEqual({ gaps: 1, minutes: 100 });
    expect(times(run([{ started: at(0), delivered: at(40), done: at(160) }], log(50, 150)))).toEqual(awake);
  });

  it('a long quiet run of an agent stays in the times', () => {
    const rows = [...log(20, 120), { time: at(10), event: 'start', agent_id: 'a1' }, { time: at(130), event: 'done', agent_id: 'a1' }];
    const s = run([{ started: at(0), delivered: at(140), done: at(160) }], rows);
    expect(times(s)).toEqual({ cycle: 160, work: 140, review: 20 });
    expect(s.excluded.quiet).toEqual({ gaps: 0, minutes: 0 });
  });

  it('without the log rows nothing is taken out, and a gap outside every task is not named', () => {
    const task = { started: at(0), delivered: at(140), done: at(160) };
    for (const rows of [undefined, []]) {
      const s = run([task], rows);
      expect(times(s).cycle).toBe(160);
      expect(s.excluded.quiet).toEqual({ gaps: 0, minutes: 0 });
    }
    expect(run([{ started: at(0), delivered: at(10), done: at(20) }], log(50, 150)).excluded.quiet.gaps).toBe(0);
  });

  it('a gap across two tasks is named once', () => {
    const task = { started: at(0), delivered: at(140), done: at(160) };
    expect(run([task, task], log(20, 120)).excluded.quiet).toEqual({ gaps: 1, minutes: 100 });
  });

  it('a gap that starts before a task: only the part inside it leaves its times, and excluded.quiet names the whole gap', () => {
    // Quiet from 20 to 120; the task started at 100, so 20 of the 100 minutes are its own.
    const s = run([{ started: at(100), delivered: at(150), done: at(170) }], log(20, 120));
    expect(times(s)).toEqual({ cycle: 50, work: 30, review: 20 });
    expect(s.excluded.quiet).toEqual({ gaps: 1, minutes: 100 });
  });

  it('the Statistics page passes the whole time log, so the quiet time leaves its times', async () => {
    const { statisticsData } = (await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs')) as any;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statistics-quiet-'));
    const saved = process.env.QUEUE_CONFIG;
    try {
      const file = (name: string, text: string) => (fs.writeFileSync(path.join(dir, name), text), path.join(dir, name));
      process.env.QUEUE_CONFIG = file('queue.config.json', '{}');
      const from = Date.now() - 300 * 60_000;
      const ago = (min: number) => new Date(from + min * 60_000).toISOString();
      const rows = log(20, 120).map((r) => ({ ...r, time: new Date(Date.parse(r.time) - Date.parse(at(0)) + from).toISOString(), event: 'fill' }));
      const page = statisticsData({
        ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, PLAN_FILE: path.join(dir, 'plans.json'), revertedNow: () => new Set(),
        FILE: file('queue.json', JSON.stringify({ tasks: [{ id: 'T', class: 'K', status: 'done', content_min: 30, started: ago(0), delivered: ago(140), done: ago(160) }] })),
        TIME_LOG: file('times.jsonl', rows.map((r) => `${JSON.stringify(r)}\n`).join('')),
      }).statistics().data as Quiet;
      expect(times(page)).toEqual({ cycle: 60, work: 40, review: 20 });
      expect(page.excluded.quiet).toEqual({ gaps: 1, minutes: 100 });
    } finally {
      if (saved === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = saved;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('responseTimesOf: an answer late in the evening UTC belongs to the next day in Oslo', () => {
    const RT = S as unknown as { responseTimesOf: (queue: object, option: object) => number[] };
    const queue = { question: { Q: { added_at: '2026-09-29T22:30:00Z' } }, resolutions: { Q: { time: '2026-09-29T23:30:00Z' } } };
    expect(RT.responseTimesOf(queue, { days: ['2026-09-30'], tz: 'Europe/Oslo' })).toEqual([60]);
    expect(RT.responseTimesOf(queue, { days: ['2026-09-29'], tz: 'Europe/Oslo' })).toEqual([]);
    expect(RT.responseTimesOf(queue, { days: ['2026-09-29'], tz: 'UTC' })).toEqual([60]);
  });

  it('M10: a second delivery after a fix round keeps the first delivery time, so review never counts as work', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
      setStatus: (o: Record<string, unknown>, status: string, now: string) => unknown;
    };
    const o: Record<string, unknown> = { id: 'T', class: 'K', status: 'running', started: at(0) };
    QL.setStatus(o, 'review', at(10));
    QL.setStatus(o, 'running', at(12));
    QL.setStatus(o, 'review', at(19));
    QL.setStatus(o, 'done', at(23));
    expect(o.delivered).toBe(at(10));
    expect(times(run([o as Partial<Task>]))).toEqual({ cycle: 23, work: 10, review: 13 });
  });
});

describe('statistics: the time log', () => {
  const tok = (output: number) => ({
    input: 0,
    output,
    cache_read: 0,
    cache_written: 0,
    cache_written_5m: 0,
    cache_written_1h: 0,
  });
  const usd = (output: number) => TK.costUsd(tok(output), 'claude-opus-5-5');
  const rows: Row[] = [
    // Agent a1 (track): two cumulative rows; growth at night (00:30 Oslo time) and during the day (11:00).
    {
      time: '2026-09-29T22:30:00Z',
      event: 'done',
      agent_id: 'a1',
      agent_type: 'track',
      track: 'K1',
      tokens: tok(100_000),
      model: 'claude-opus-5-5',
      context: { start: 1, median: 2, end: 100_000 },
    },
    {
      time: '2026-09-30T09:00:00Z',
      event: 'done',
      agent_id: 'a1',
      agent_type: 'track',
      track: 'K1',
      tokens: tok(300_000),
      model: 'claude-opus-5-5',
      context: { start: 1, median: 2, end: 250_000 },
    },
    // Agent a2 (track) yesterday during the day, large context.
    {
      time: '2026-09-29T10:00:00Z',
      event: 'done',
      agent_id: 'a2',
      agent_type: 'track',
      track: 'D1',
      tokens: tok(50_000),
      model: 'claude-opus-5-5',
      context: { start: 1, median: 2, end: 400_000 },
    },
    // Reviewer: included in the cost, not in the context of the track agents.
    {
      time: '2026-09-30T08:00:00Z',
      event: 'done',
      agent_id: 'r1',
      agent_type: 'reviewer',
      tokens: tok(10_000),
      context: { start: 1, median: 2, end: 900_000 },
    },
    // Track without context: excluded from the context.
    { time: '2026-09-30T08:30:00Z', event: 'done', agent_id: 'a3', agent_type: 'track' },
    // Other events do not count.
    { time: '2026-09-30T08:00:00Z', event: 'gate', agent_id: 'x', tokens: tok(999_999) },
  ];
  const s = S.statistics({ tasks: [] }, rows, { now: NOW });

  it('cost per day with the night share (default window 23-06), deduplicated per agent', () => {
    const today = s.costPerDay.find((r) => r.day === '2026-09-30');
    const yesterday = s.costPerDay.find((r) => r.day === '2026-09-29');
    const r2 = (x: number) => Math.round(x * 100) / 100;
    // 30.09: a1 first row (00:30, night) + a1 growth (11:00) + r1 (10:00).
    expect(today?.usd).toBe(r2(usd(300_000) + usd(10_000)));
    expect(today?.night).toBe(r2(usd(100_000)));
    expect(yesterday).toEqual({ day: '2026-09-29', usd: r2(usd(50_000)), night: 0, orchestrator: null });
    expect(s.keyFigures.usageToday).toBe(today?.usd);
  });

  it('a different night window gives a different night share', () => {
    const s2 = S.statistics({ tasks: [], limits: { nightWindow: '01-05' } }, rows, { now: NOW });
    expect(s2.costPerDay.find((r) => r.day === '2026-09-30')?.night).toBe(0);
  });

  it('context: last row per track agent, median and max against the cap; a track without context is excluded', () => {
    expect(s.context).toEqual({
      count: 2,
      median: 325_000,
      max: 400_000,
      cap: S.CONTEXT_CAP,
    });
    expect(s.excluded.context).toBe(1);
  });

  it('the model in the last tracks', () => {
    expect(s.models).toEqual([{ model: 'claude-opus-5-5', count: 2 }]);
  });

  it('track-d (D and D+) is a build agent and counts in context and model; reviewer does not', () => {
    const withD: Row[] = [
      ...rows,
      {
        time: '2026-09-30T07:00:00Z',
        event: 'done',
        agent_id: 'd1',
        agent_type: 'track-d',
        track: 'D2',
        tokens: tok(20_000),
        model: 'claude-opus-5-5',
        context: { start: 1, median: 2, end: 600_000 },
      },
    ];
    const sd = S.statistics({ tasks: [] }, withD, { now: NOW });
    expect(sd.context).toEqual({
      count: 3,
      median: 400_000,
      max: 600_000,
      cap: S.CONTEXT_CAP,
    });
    expect(sd.models).toEqual([{ model: 'claude-opus-5-5', count: 3 }]);
  });
});

// =============================================================
// In versus out, median time from question to answer, and the age limits (p85) for aging work.
// =============================================================
type O3 = Task & { added_at?: string; waiting_on?: string[] };
type Queue3 = {
  tasks: O3[];
  question?: Record<string, { type: string; text: string; added_at?: string }>;
  resolutions?: Record<string, { time: string; answer: string | null; by: string | null }>;
};
type Stat3 = Stat & {
  keyFigures: Stat['keyFigures'] & {
    inOut: { in: number; out: number; net: number };
    responseTime: { median: number; count: number } | null;
  };
  inOutPerDay: { day: string; in: number; out: number }[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const S3 = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics') as {
  AGE_MIN_COUNT: number;
  RESPONSE_TIME_MIN_COUNT: number;
  percentile: (xs: number[], p: number) => number | null;
  ageBounds: (
    queue: Queue3,
    option?: { now?: number },
  ) => Record<string, { work: number | null; cycle: number | null; count: number }>;
  statistics: (queue: Queue3, rows: Row[], option?: { now?: number; windowDays?: number }) => Stat3 & {
    windowDays: number;
    doneDays: number;
    donePerDay: unknown[];
    costPerDay: unknown[];
    keyFigures: { growing: boolean };
  };
  WINDOWS: number[];
  windowOf: (x: unknown) => number;
  growingTwoWeeks: (queue: Queue3, now?: number) => boolean;
};

describe('percentile and ageBounds (aging work over p85)', () => {
  it('percentile by nearest rank', () => {
    expect(S3.percentile([], 85)).toBeNull();
    expect(S3.percentile([10, 20, 30, 40, 50], 85)).toBe(50);
    expect(S3.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 85)).toBe(9);
    expect(S3.percentile([7], 85)).toBe(7);
  });

  it('per class p85 of work (start–delivered) and cycle (start–done); too few finished gives no limit', () => {
    // Five K tasks in the window: work 10, 20, 30, 40, 100 min; review 10 min each.
    const k = [10, 20, 30, 40, 100].map((min, i) => ({
      id: `K${i}`,
      class: 'K' as const,
      status: 'done',
      started: ts('2026-09-29T06:00:00Z'),
      delivered: new Date(Date.parse('2026-09-29T06:00:00Z') + min * 60_000).toISOString(),
      done: new Date(Date.parse('2026-09-29T06:10:00Z') + min * 60_000).toISOString(),
    }));
    // Four D tasks: below the minimum.
    const d = [1, 2, 3, 4].map((i) => ({ ...k[0], id: `D${i}`, class: 'D' as const }));
    // A K outside the window (20 days ago) does not count.
    const old = {
      ...k[0],
      id: 'OLD',
      started: ts('2026-09-10T06:00:00Z'),
      delivered: ts('2026-09-10T20:00:00Z'),
      done: ts('2026-09-10T21:00:00Z'),
    };
    const g = S3.ageBounds({ tasks: [...k, ...d, old] }, { now: NOW });
    expect(g.K).toEqual({ work: 100, cycle: 110, count: 5 });
    expect(g.D).toEqual({ work: null, cycle: null, count: 4 });
    expect(g['D+']).toEqual({ work: null, cycle: null, count: 0 });
    expect(S3.AGE_MIN_COUNT).toBe(5);
  });
});

describe('in versus out and time from question to answer', () => {
  const day = (d: string, t = '08:00') => ts(`${d}T${t}:00Z`);
  const done = (id: string, d: string): O3 => ({
    id,
    class: 'K',
    status: 'done',
    started: day(d, '06:00'),
    done: day(d),
    added_at: day(d, '05:00'),
  });
  const waiting = (id: string, d: string, field: Partial<O3> = {}): O3 => ({
    id,
    class: 'K',
    status: 'waiting',
    added_at: day(d),
    ...field,
  });

  it('added and finished per day for 14 days; the key figure is the average per day over the window, net > 0 = queue grows', () => {
    const queue: Queue3 = {
      tasks: [
        done('F1', '2026-09-30'),
        done('F2', '2026-09-29'),
        waiting('V1', '2026-09-30'),
        waiting('V2', '2026-09-30'),
        waiting('V3', '2026-09-24'),
        waiting('V4', '2026-09-20'), // added within the 14-day window, but before the last 7
        { ...waiting('EXT', '2026-09-30'), external: true }, // an entry outside the queue does not count
      ],
    };
    const s = S3.statistics(queue, [], { now: NOW });
    expect(s.inOutPerDay).toHaveLength(14);
    expect(s.inOutPerDay.at(-1)).toEqual({ day: '2026-09-30', in: 3, out: 1 });
    expect(s.inOutPerDay.at(-2)).toEqual({ day: '2026-09-29', in: 1, out: 1 });
    expect(s.inOutPerDay.find((r) => r.day === '2026-09-20')?.in).toBe(1);
    // ST-B: the whole 14-day window: 6 added (F1, F2, V1, V2, V3, V4) and 2 finished.
    expect(s.keyFigures.inOut).toEqual({ in: 0.4, out: 0.1, net: 0.3 });
    // The 7-day window: 5 added and 2 finished over 7 days.
    const w7 = S3.statistics(queue, [], { now: NOW, windowDays: 7 });
    expect(w7.inOutPerDay).toHaveLength(7);
    expect(w7.keyFigures.inOut).toEqual({ in: 0.7, out: 0.3, net: 0.4 });
  });

  it('ST-B: the window is 7, 14 or 28 days; anything else is 14', () => {
    expect(S3.WINDOWS).toEqual([7, 14, 28]);
    expect([7, '28', 14, null, undefined, '', 'abc', 30, 0].map((x) => S3.windowOf(x))).toEqual([7, 28, 14, 14, 14, 14, 14, 14, 14]);
    for (const w of [7, 28]) {
      const s = S3.statistics({ tasks: [] }, [], { now: NOW, windowDays: w });
      expect(s.windowDays).toBe(w);
      expect(s.doneDays).toBe(w);
      expect(s.inOutPerDay).toHaveLength(w);
      expect(s.donePerDay).toHaveLength(w);
      expect(s.costPerDay).toHaveLength(w);
      expect((s as unknown as { costPerMergedDay: unknown[] }).costPerMergedDay).toHaveLength(w);
    }
    expect(S3.statistics({ tasks: [] }, [], { now: NOW, windowDays: 30 }).windowDays).toBe(14);
  });

  it('ST-B: growing is more added than done in both of the last two weeks, whatever the window', () => {
    const grows: Queue3 = { tasks: [waiting('A', '2026-09-20'), waiting('B', '2026-09-28')] };
    expect(S3.statistics(grows, [], { now: NOW, windowDays: 7 }).keyFigures.growing).toBe(true);
    expect(S3.growingTwoWeeks(grows, NOW)).toBe(true);
    // Only the last week grew: not two weeks running.
    expect(S3.growingTwoWeeks({ tasks: [waiting('B', '2026-09-28')] }, NOW)).toBe(false);
    // The older week has one added and one done (added long before): net 0.
    const oldDone = { ...done('F', '2026-09-21'), added_at: day('2026-09-01') };
    expect(S3.growingTwoWeeks({ tasks: [waiting('A', '2026-09-20'), oldDone, waiting('B', '2026-09-28')] }, NOW)).toBe(false);
  });

  it('median time from question to answer only with enough resolutions; from when the question existed', () => {
    const tasks: O3[] = [];
    const resolutions: Queue3['resolutions'] = {};
    // Four resolutions: too few, the number is left out.
    for (let i = 1; i <= 4; i++) {
      tasks.push(waiting(`V${i}`, '2026-09-28', { waiting_on: [`S${i}`] }));
      resolutions[`S${i}`] = {
        time: day('2026-09-28', `${String(8 + i).padStart(2, '0')}:00`),
        answer: 'Yes',
        by: 'owner',
      };
    }
    expect(
      S3.statistics({ tasks, resolutions }, [], { now: NOW }).keyFigures.responseTime,
    ).toBeNull();
    // The fifth: the question was registered earlier (question.added_at) than the task came in.
    tasks.push(waiting('V5', '2026-09-29', { waiting_on: ['S5'] }));
    resolutions.S5 = { time: day('2026-09-29', '10:00'), answer: 'Yes', by: 'owner' };
    const question = { S5: { type: 'question', text: '?', added_at: day('2026-09-28') } };
    const s = S3.statistics({ tasks, resolutions, question }, [], { now: NOW });
    // The response times: 60, 120, 180, 240 and 26 h (1560) min; the median is 180.
    expect(s.keyFigures.responseTime).toEqual({ median: 180, count: 5 });
    expect(S3.RESPONSE_TIME_MIN_COUNT).toBe(5);
  });

  describe('TIME-HONEST-1: the answer clock starts at the question', () => {
    type Times = (queue: Queue3, option?: { days?: string[] | null; tz?: string }) => number[];
    const times = (S3 as unknown as { responseTimesOf: Times }).responseTimesOf;
    const old = waiting('OLD', '2026-09-01', { waiting_on: ['Q'] });
    const asked = (added_at?: string) => ({ Q: { type: 'question', text: '?', added_at } });
    const resolutions = { Q: { time: day('2026-09-28', '09:00'), answer: 'Yes', by: 'owner' } };

    it('an old task with a new question gives the short answer time', () => {
      expect(times({ tasks: [old], question: asked(day('2026-09-28', '08:30')), resolutions })).toEqual([30]);
    });

    it('a question with no readable time falls back to the time of the task', () => {
      const long = (Date.parse(day('2026-09-28', '09:00')) - Date.parse(day('2026-09-01'))) / 60_000;
      expect(times({ tasks: [old], question: asked('not a time'), resolutions })).toEqual([long]);
      expect(times({ tasks: [old], question: asked(undefined), resolutions })).toEqual([long]);
      expect(times({ tasks: [old], resolutions })).toEqual([long]);
    });

    it('an answer before its question (the clock moved back) is left out, never negative', () => {
      expect(times({ tasks: [old], question: asked(day('2026-09-28', '10:00')), resolutions })).toEqual([]);
    });

    it('the page counts only the answers given in its window', () => {
      const question: Queue3['question'] = {};
      const answers: Queue3['resolutions'] = {};
      for (let i = 0; i < 10; i++) {
        const d = i < 5 ? '2026-09-28' : '2026-09-20';
        question[`Q${i}`] = { type: 'question', text: '?', added_at: day(d) };
        answers[`Q${i}`] = { time: day(d, i < 5 ? '08:10' : '18:00'), answer: 'Yes', by: 'owner' };
      }
      const queue = { tasks: [], question, resolutions: answers };
      const w = (windowDays: number) => S3.statistics(queue, [], { now: NOW, windowDays }).keyFigures.responseTime;
      expect(w(7)).toEqual({ median: 10, count: 5 });
      expect(w(14)?.count).toBe(10);
      // Without a window (the Timeline) every answer counts.
      expect(times(queue)).toHaveLength(10);
    });
  });

  it('an old queue.json without the new fields gives numbers without error', () => {
    const s = S3.statistics({ tasks: [done('F1', '2026-09-30')] }, [], { now: NOW });
    expect(s.keyFigures.responseTime).toBeNull();
    // ST-B: one done over the 14-day window.
    expect(s.keyFigures.inOut.out).toBe(0.1);
  });
});

describe('statistics: USD per merged change (keyFigures.costPerMerged, lib/costEstimate.js)', () => {
  const tok = (output: number) => ({ input: 0, output, cache_read: 0, cache_written: 0 });
  const row = (agent: string, track: string, time: string, output: number): Row => ({
    time,
    event: 'done',
    agent_id: agent,
    agent_type: 'track',
    track,
    model: 'claude-opus-5-5',
    tokens: tok(output),
  });
  // $20 per MTok output: 100k = $2.
  const rows = [
    row('a1', 'M1', '2026-09-29T10:00:00Z', 100_000),
    row('a2', 'X1', '2026-09-29T11:00:00Z', 100_000), // the cancelled task
    row('a3', 'free', '2026-09-30T08:00:00Z', 50_000), // an agent without a task
    row('a4', 'M1', '2026-08-01T08:00:00Z', 500_000), // outside the 14-day window
  ];
  const tasks: Task[] = [
    { id: 'M1', class: 'K', status: 'done', content_min: 30, done: ts('2026-09-29T12:00:00Z') },
    { id: 'M2', class: 'D', status: 'done', content_min: 50, done: ts('2026-09-30T09:00:00Z') },
    { id: 'X1', class: 'K', status: 'cancelled' },
  ];

  it('all measured cost in the window (also cancelled work and agents without a task) / merged tasks', () => {
    const s = S.statistics({ tasks }, rows, { now: NOW }) as Stat & {
      keyFigures: { costPerMerged: Record<string, unknown> };
    };
    expect(s.keyFigures.costPerMerged).toMatchObject({
      merged: 2,
      total_usd: 5,
      usd_per_merged: 2.5,
      source: 'time-log',
      parts: { merged: 2, cancelled: 2, open: 0, unattributed: 1 },
      content_min: 80,
      usd_per_content_min: 0.06,
    });
  });
});

describe('ST-DATA-1: the orchestrator part of the cost per day', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const SX = S as any;
  const sessionRow = (iso: string, own: number, orchestrator = true) => ({
    time: iso,
    usage_at: iso,
    event: 'session',
    session_id: 'S1',
    orchestrator,
    usd: own,
    own_usd: own,
  });
  const days = (stat: any) => Object.fromEntries(stat.costPerDay.map((r: any) => [r.day, r.orchestrator]));

  it('carries the orchestrator own cost per day from orchestratorSplit, next to the subagents (usd unchanged)', () => {
    const rows = [sessionRow('2026-09-28T08:00:00Z', 1), sessionRow('2026-09-28T12:00:00Z', 3), sessionRow('2026-09-29T09:00:00Z', 5)];
    const stat = SX.statistics({ tasks: [] }, [], { now: NOW, sessionRows: rows });
    expect(days(stat)['2026-09-28']).toBe(3);
    expect(days(stat)['2026-09-29']).toBe(2);
    expect(days(stat)['2026-09-30']).toBeNull();
    expect(stat.costPerDay.every((r: any) => r.usd === 0)).toBe(true);
    expect(stat.orchestratorDays).toMatchObject({ state: 'ok', days: 2, note: null });
  });

  it('a session that is not the orchestrator adds nothing', () => {
    const stat = SX.statistics({ tasks: [] }, [], { now: NOW, sessionRows: [sessionRow('2026-09-28T08:00:00Z', 4, false)] });
    expect(stat.orchestratorDays.state).toBe('empty');
  });

  it('states: empty (no session usage), too-few (one day) and error, each with its note', () => {
    const empty = SX.statistics({ tasks: [] }, [], { now: NOW });
    expect(empty.orchestratorDays).toMatchObject({ state: 'empty', days: 0 });
    expect(empty.orchestratorDays.note).toContain('no session usage logged');
    expect(empty.costPerDay.every((r: any) => r.orchestrator === null)).toBe(true);

    const few = SX.statistics({ tasks: [] }, [], { now: NOW, sessionRows: [sessionRow('2026-09-29T09:00:00Z', 2)] });
    expect(few.orchestratorDays).toMatchObject({ state: 'too-few', days: 1 });
    expect(few.orchestratorDays.note).toContain('measured on 1 day(s) only');

    const broken = {
      [Symbol.iterator]() {
        throw new Error('unreadable rows');
      },
    };
    const err = SX.statistics({ tasks: [] }, [], { now: NOW, sessionRows: broken });
    expect(err.orchestratorDays).toMatchObject({ state: 'error', error: 'unreadable rows' });
    expect(err.orchestratorDays.note).toContain('could not be computed');
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

// BOARD-COST-PER-MERGE-DAY-1: the 'Cost per merged task per day' series beside Cost per day, from the same day buckets.
describe('BOARD-COST-PER-MERGE-DAY-1: cost per merged task per day', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const SX = S as any;
  const tok = (output: number) => ({ input: 0, output, cache_read: 0, cache_written: 0, cache_written_5m: 0, cache_written_1h: 0 });
  const usage = (iso: string, id: string, output: number) => ({
    time: iso,
    event: 'done',
    agent_id: id,
    agent_type: 'track',
    tokens: tok(output),
    model: 'claude-opus-5-5',
  });
  const done = (id: string, iso: string) => ({ id, class: 'K', status: 'done', done: iso });
  const byDay = (stat: any) => Object.fromEntries(stat.costPerMergedDay.map((r: any) => [r.day, r]));

  it("each day is that day's total cost (orchestrator part included) divided by the tasks merged that day", () => {
    const rows = [usage('2026-09-29T09:00:00Z', 'a1', 200_000)];
    const sessionRows = [
      { time: '2026-09-29T08:00:00Z', usage_at: '2026-09-29T08:00:00Z', event: 'session', session_id: 'S1', orchestrator: true, usd: 1, own_usd: 1 },
      { time: '2026-09-29T12:00:00Z', usage_at: '2026-09-29T12:00:00Z', event: 'session', session_id: 'S1', orchestrator: true, usd: 3, own_usd: 3 },
    ];
    const queue = { tasks: [done('A', '2026-09-29T10:00:00Z'), done('B', '2026-09-29T11:00:00Z')] };
    const stat = SX.statistics(queue, rows, { now: NOW, sessionRows });
    const bar = stat.costPerDay.find((r: any) => r.day === '2026-09-29');
    const total = Math.round((bar.usd + bar.orchestrator) * 100) / 100;
    expect(bar.orchestrator).toBeGreaterThan(0);
    expect(byDay(stat)['2026-09-29']).toEqual({ day: '2026-09-29', cost: total, merged: 2, perTask: Math.round((total / 2) * 100) / 100, noMerge: false });
    expect(stat.costPerMergedDay).toHaveLength(stat.costPerDay.length);
    expect(stat.costPerMergedDay.map((r: any) => r.day)).toEqual(stat.costPerDay.map((r: any) => r.day));
  });

  it("a day with cost and no merge is marked 'no merge' with no value, never a divide by zero", () => {
    const stat = SX.statistics({ tasks: [] }, [usage('2026-09-28T09:00:00Z', 'a1', 100_000)], { now: NOW });
    const d = byDay(stat)['2026-09-28'];
    expect(d.cost).toBeGreaterThan(0);
    expect(d).toMatchObject({ merged: 0, perTask: null, noMerge: true });
    expect(stat.costPerMergedDay.every((r: any) => r.perTask === null || Number.isFinite(r.perTask))).toBe(true);
    // A day with neither cost nor merge is empty, not marked.
    expect(byDay(stat)['2026-09-27']).toMatchObject({ cost: 0, merged: 0, perTask: null, noMerge: false });
  });

  it('a merge with no cost record is $0 per task, shown', () => {
    const stat = SX.statistics({ tasks: [done('A', '2026-09-30T08:00:00Z')] }, [], { now: NOW });
    expect(byDay(stat)['2026-09-30']).toMatchObject({ cost: 0, merged: 1, perTask: 0, noMerge: false });
  });

  it("a merge at 23:59 and one at 00:01 land on different days in the board's time zone", () => {
    // Oslo is UTC+2 in September: 21:59Z is 23:59 on 28.09, 22:01Z is 00:01 on 29.09.
    const queue = { tasks: [done('A', '2026-09-28T21:59:00Z'), done('B', '2026-09-28T22:01:00Z')] };
    const stat = SX.statistics(queue, [], { now: NOW });
    expect(byDay(stat)['2026-09-28'].merged).toBe(1);
    expect(byDay(stat)['2026-09-29'].merged).toBe(1);
  });

  it('the pure helper never divides by zero', () => {
    expect(
      SX.costPerMergedDays(
        [{ day: 'd1', usd: 2, night: 0, orchestrator: 1 }, { day: 'd2', usd: 0, night: 0, orchestrator: null }],
        [{ day: 'd1', sum: 0 }, { day: 'd2', sum: 3 }],
      ),
    ).toEqual([
      { day: 'd1', cost: 3, merged: 0, perTask: null, noMerge: true },
      { day: 'd2', cost: 0, merged: 3, perTask: 0, noMerge: false },
    ]);
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

// ST-B: statisticsSections.sections follows the page's window: the day lists, the Quality window (findings, catch report)
// and the all-in cost tile read windowDays; anything but 7, 14 or 28 is 14.
describe('ST-B: the sections follow the window', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections') as { sections: (o: any) => any };
  const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
  // A finding 10 days ago: inside the 14- and 28-day windows, outside the 7-day one.
  const findings = [{ time: daysAgo(10), caught_by: 'reviewer', severity: 'M' }];
  const run = (windowDays?: number) => SX.sections({ queue: { tasks: [] }, rows: [], findings, now: NOW, tz: 'UTC', windowDays });

  it('the day lists, the Quality window and the findings counted are the window\'s', () => {
    for (const w of [7, 14, 28]) {
      const s = run(w);
      expect(s.windowDays).toBe(w);
      expect(s.cost.tokenMix).toHaveLength(w);
      expect(s.machine.gateWait).toHaveLength(w);
      expect(s.quality.catches.days).toBe(w);
      expect(s.quality.findings.sources.length, `window ${w}`).toBe(w === 7 ? 0 : 1);
    }
  });

  it('no window or another value is 14', () => {
    for (const w of [undefined, 30, 0]) {
      const s = run(w);
      expect(s.windowDays).toBe(14);
      expect(s.cost.tokenMix).toHaveLength(14);
    }
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

// example-RV37 (reviewer-security#1:L1): a failed build's reason goes to the page with every poll, so it names no folder.
describe('pageError: the reason of a failed build as the page may show it', () => {
  it('the code, else the first line with each absolute path cut to its last part', async () => {
    const { pageError } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
    expect(pageError(Object.assign(new Error("EBUSY: open 'C:\\Users\\Some One\\q\\queue.json'"), { code: 'EBUSY' }))).toBe('EBUSY');
    expect(pageError(new Error("Cannot find module 'C:\\Users\\Some One\\lib\\x.js'\nRequire stack:\n- C:\\Users\\y.js"))).toBe("Cannot find module 'x.js'");
    expect(pageError(new Error('C:\\Users\\Some One\\q\\queue.json does not parse'))).toBe('queue.json does not parse');
    expect(pageError(new Error('bad row in /home/someone/q/times.jsonl: line 3'))).toBe('bad row in times.jsonl: line 3');
    expect(pageError(new Error('\\\\server\\share\\q\\queue.json is gone'))).toBe('queue.json is gone');
    expect(pageError(new Error('a rate of 3/4 per day/week'))).toBe('a rate of 3/4 per day/week');
    expect(pageError('boom')).toBe('boom');
    expect(pageError(null)).toBe('unknown error');
  });
});

// STATS-28D-SPEED-1: the faster Statistics build gives the same figures as the old one. Each changed lookup is compared
// with the old code (kept here as the reference) on one generated fixture: the right-first-time figures (indexed lists),
// the tracks running at a gate's start (parsed spans) and the night share (the hour remembered per quarter hour).
describe('STATS-28D-SPEED-1: the same figures as the old build', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  /* eslint-disable @typescript-eslint/no-require-imports */
  const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics') as any;
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections') as any;
  const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const OWNER_BY = new Set(['owner', 'theBoard']);
  const fixesOf = (o: any) => (Array.isArray(o?.fixes) ? o.fixes : typeof o?.fixes === 'string' && o.fixes ? [o.fixes] : []);

  // A small deterministic generator, so the fixture is the same on every run.
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const ids = Array.from({ length: 40 }, (_, i) => `T-${i}`);
  const tasks: any[] = ids.map((id, i) => {
    const o: any = { id, status: pick(['done', 'done', 'active', 'delivered', 'queued']), started: rnd() < 0.9 ? at(600 - i * 12) : undefined };
    if (rnd() < 0.7) o.delivered = at(590 - i * 12 - Math.floor(rnd() * 20));
    if (o.status === 'done') o.done = at(580 - i * 12);
    const kind = rnd();
    if (kind < 0.15) o.fixes = pick(ids);
    else if (kind < 0.3) o.fixes = [pick(ids), pick(ids), pick(ids)];
    else if (kind < 0.4) o.qa_original = pick([...ids, id]);
    if (rnd() < 0.1) o.qa_note = 'deviation';
    if (rnd() < 0.2) o.resumed = [{ round: 1, reason: 'fix', time: o.started ?? at(600 - i * 12) }];
    return o;
  });
  // A few merged tasks nothing else names, so some are right first time too.
  for (let i = 0; i < 6; i++) tasks.push({ id: `R-${i}`, status: 'done', started: at(300 - i * 20), done: at(290 - i * 20) });
  // Every 1.5 h, naming mostly the task running then (task j runs from 600 - 12j to 580 - 12j hours ago).
  const changelog = Array.from({ length: 400 }, (_, i) => {
    const h = 620 - i * 1.5;
    const near = () => pick([ids[Math.max(0, Math.min(39, Math.round((600 - h) / 12)))], pick(ids)]);
    return {
      nr: i + 1,
      at: at(h),
      by: pick(['owner', 'theBoard', 'agent', ' owner ']),
      changes: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () =>
        pick([
          { id: near(), field: 'status', before: 'done', after: 'active' },
          { id: near(), field: 'status', before: 'active', after: 'done' },
          { id: near(), field: 'title', before: 'a', after: 'b' },
        ]),
      ),
    };
  });
  const queue = { tasks, changelog };
  const plans = { entries: ids.slice(0, 12).map((id, i) => ({ id: `F-${i}`, finding: { causes: [id, pick(ids), id] } })) };
  const merged = tasks.filter((o) => o.status === 'done');
  /** Every fifth merged task was undone after its merge. */
  const undone = new Set(merged.filter((_, i) => i % 5 === 0).map((o) => o.id));
  const wasReverted = (o: any) => undone.has(o.id);

  /** The old right-first-time loop (before STATS-28D-SPEED-1), the figures it counts. */
  function oldRightFirstTime() {
    const log = changelog;
    const findings = plans.entries;
    let right = 0;
    let defects = 0;
    let interventions = 0;
    let known = 0;
    const misses: any[] = [];
    for (const o of merged) {
      const fixTasks = tasks.filter((t) => t.id !== o.id && (fixesOf(t).includes(o.id) || t.qa_original === o.id));
      const caused = findings.filter((p) => p.finding.causes.includes(o.id));
      const qa = o.qa_status === 'deviation' || (typeof o.qa_note === 'string' && !!o.qa_note);
      const reopened = log.some((e) => e.changes.some((c: any) => c?.id === o.id && c.field === 'status' && c.before === 'done' && c.after !== 'done'));
      const reverted = wasReverted(o);
      const d = fixTasks.length + caused.length + (reverted ? 1 : 0);
      defects += d;
      const rounds = ES.fixRounds(o);
      if (!rounds && !qa && !reopened && !d) right += 1;
      else
        misses.push({
          id: o.id,
          fix_rounds: rounds,
          qa_deviation: qa,
          reopened,
          reverted,
          defects: [...fixTasks.map((t) => t.id), ...caused.map((p) => p.id), ...(reverted ? [`${o.id} reverted`] : [])],
        });
      const start = Date.parse(o.started ?? o.picked_at ?? '');
      const end = Date.parse(o.done ?? '');
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      known += 1;
      interventions += log.filter((e) => {
        const t = Date.parse(e.at ?? '');
        return OWNER_BY.has(String(e.by ?? '').trim()) && t >= start && t <= end && e.changes.some((c: any) => c?.id === o.id);
      }).length;
    }
    return { right, defects, interventions, known, misses };
  }

  it('right first time: the same defects, misses (in order), reopenings and owner interventions', () => {
    const now = ES.rightFirstTime(merged, queue, plans, wasReverted);
    const old = oldRightFirstTime();
    expect(merged.length).toBeGreaterThan(5);
    expect(old.interventions).toBeGreaterThan(0);
    expect(old.misses.some((m: any) => m.reopened)).toBe(true);
    expect(old.defects).toBeGreaterThan(0);
    expect(now.defects).toBe(old.defects);
    expect(now.interventions).toBe(old.interventions);
    expect(now.interventions_known).toBe(old.known);
    expect(old.misses.some((m: any) => m.fix_rounds > 0)).toBe(true);
    expect(old.misses.some((m: any) => m.reverted)).toBe(true);
    expect(old.right).toBeGreaterThan(0);
    expect(now.misses).toEqual(old.misses);
    expect(now.right).toBe(old.right);
  });

  it('tracks running at a gate start: runningCounter gives what the old count gave, for every point', () => {
    const endOf = (o: any) => Date.parse(o.delivered ?? '') || Date.parse(o.done ?? '') || (QL.ACTIVE?.has?.(o.status) ? NOW : NaN);
    const old = (t: number) => tasks.filter((o) => Date.parse(o.started ?? '') <= t && endOf(o) > t).length;
    const count = SX.runningCounter(tasks, NOW);
    let most = 0;
    for (let h = -5; h <= 640; h += 1.5) {
      const t = NOW - h * 3_600_000;
      most = Math.max(most, old(t));
      expect(count(t), `at ${h} h ago`).toBe(old(t));
    }
    expect(most).toBeGreaterThan(0);
    expect(count(NaN)).toBe(0);
  });

  it('the night share: nightTest answers as inNightWindow for every minute across a change of daylight saving time', () => {
    const cases: [string, string, string][] = [
      ['23-06', 'Europe/Oslo', '2026-10-24T18:00:00Z'], // summer time ends 25.10 at 01:00 UTC
      ['22-07', 'Europe/Oslo', '2026-03-28T18:00:00Z'], // summer time starts 29.03 at 01:00 UTC
      ['01-05', 'Asia/Kolkata', '2026-06-01T18:00:00Z'], // a half-hour offset
      ['02-04', 'Australia/Lord_Howe', '2026-10-03T12:00:00Z'], // a half-hour change of offset (04.10)
    ];
    for (const [spec, tz, from] of cases) {
      const w = QL.parseNightWindow(spec);
      const night = (S as any).nightTest(w, tz);
      const start = Date.parse(from);
      for (let t = start; t < start + 18 * 3_600_000; t += 60_000)
        expect(night(t), `${spec} ${tz} ${new Date(t).toISOString()}`).toBe(QL.inNightWindow(w, t, tz));
    }
  });

  it('a 28-day statistics build over the same rows gives the same night share per day as the old per-row test', () => {
    const tokens = { input: 0, output: 1000, cache_read: 0, cache_written: 0, cache_written_5m: 0, cache_written_1h: 0 };
    const one = TK.costUsd(tokens, 'claude-opus-5-5');
    const rows: Row[] = [];
    for (let h = 0.25; h < 28 * 24; h += 0.75)
      rows.push({ event: 'done', agent_type: 'track', agent_id: `a${h}`, track: 'K1', time: new Date(NOW - h * 3_600_000).toISOString(), tokens, model: 'claude-opus-5-5' });
    const stat = (S as any).statistics({ tasks: [], limits: { nightWindow: '23-06' } }, rows, { now: NOW, tz: 'Europe/Oslo', windowDays: 28 }) as Stat;
    const w = QL.parseNightWindow('23-06');
    const want = new Map<string, number>();
    for (const r of rows) {
      const day = (TK as any).dayFor(String(r.time), 'Europe/Oslo');
      if (QL.inNightWindow(w, Date.parse(String(r.time)), 'Europe/Oslo')) want.set(day, (want.get(day) ?? 0) + one);
    }
    expect(stat.costPerDay).toHaveLength(28);
    expect(stat.costPerDay.some((d) => d.night > 0)).toBe(true);
    for (const d of stat.costPerDay) expect(d.night, d.day).toBeCloseTo(want.get(d.day) ?? 0, 6);
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});
