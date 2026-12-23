// =============================================================
// queueForecast.test.ts: the Monte Carlo forecast "when will the remaining tasks be done" (lib/queueForecast.js).
//
// The rule is enforced in queueForecast.forecast (pure, a seeded random generator) and shown by `queue.mjs forecast`,
// so both are tested here: known percentiles, zero days, not enough data, cost, what counts as remaining (focus,
// project), and the CLI against a temporary queue (never the real queue).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Point = { days: number; date: string };
type Forecast = {
  enough: boolean;
  reason: string | null;
  remaining: number;
  windowDays: number;
  sample: number;
  runs: number;
  throughput: number[];
  p50: Point | null;
  p85: Point | null;
  p95: Point | null;
  medianCost: number | null;
  costCount: number;
  expectedCost: number | null;
  today: string;
  fullDays: number;
  from: string | null;
  to: string | null;
  archiveUnread?: boolean;
  focus?: { name: string | null; stages: string[] } | null;
  project?: string | null;
  ids?: string[];
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const FC = require('../../../../plugin/scripts/orchestrator/lib/queueForecast.js') as {
  MIN_DONE: number;
  BOARD_SEED: number;
  seededRandom: (seed: number) => () => number;
  forecast: (input: Record<string, unknown>) => Forecast;
  remainingTasks: (queue: unknown, option?: Record<string, unknown>) => { tasks: { id: string }[]; focus: unknown };
  queueForecast: (queue: unknown, option?: Record<string, unknown>) => Forecast;
  boardForecast: (queue: unknown, option?: Record<string, unknown>) => Forecast & { text: string };
  forecastText: (f: Forecast) => string;
  dayText: (day: string) => string;
};

const NOW = Date.parse('2026-10-31T10:00:00.000Z'); // a Friday
const TZ = 'UTC';
const DAY = 86_400_000;
/** `n` done tasks on the day `back` days before today (noon UTC). */
const doneOn = (back: number, n = 1, usd: number | null = null) =>
  Array.from({ length: n }, () => ({ done: new Date(NOW - back * DAY + 2 * 3600_000).toISOString(), usd }));

describe('forecast (pure)', () => {
  it('a constant throughput gives exact percentiles: 2 per day and 14 left = 7 days at every level', () => {
    const done = Array.from({ length: 28 }, (_, i) => doneOn(i + 1, 2)).flat();
    const f = FC.forecast({ done, remaining: 14, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(f.enough).toBe(true);
    expect(f.sample).toBe(56);
    expect(f.runs).toBe(2000);
    expect(f.today).toBe('2026-10-31');
    for (const p of [f.p50, f.p85, f.p95]) expect(p).toEqual({ days: 7, date: '2026-11-07' });
  });

  it('counts zero days: a two-day window of [0, 5] and 5 left gives the geometric percentiles 1, 3 and 5 days', () => {
    // P(done within n days) = 1 - 0.5^n: 50 % at day 1, 87.5 % at day 3 (>= 85), 96.9 % at day 5 (>= 95).
    // The older task shows the queue was in use before the window, so the first day is a real zero day.
    const done = [...doneOn(40, 1), ...doneOn(1, 5)];
    const f = FC.forecast({ done, remaining: 5, days: 2, rng: FC.seededRandom(42), now: NOW, tz: TZ });
    expect(f.throughput).toEqual([0, 5]);
    expect([f.p50?.days, f.p85?.days, f.p95?.days]).toEqual([1, 3, 5]);
    expect(f.p85?.date).toBe('2026-11-03');
  });

  it('the same seed gives the same answer, and the levels never go backward', () => {
    const done = [...doneOn(1, 3), ...doneOn(3, 1), ...doneOn(6, 4), ...doneOn(10, 2), ...doneOn(21, 3), ...doneOn(60, 1)];
    const a = FC.forecast({ done, remaining: 12, rng: FC.seededRandom(7), now: NOW, tz: TZ });
    const b = FC.forecast({ done, remaining: 12, rng: FC.seededRandom(7), now: NOW, tz: TZ });
    expect(a).toEqual(b);
    expect(a.p50!.days).toBeLessThanOrEqual(a.p85!.days);
    expect(a.p85!.days).toBeLessThanOrEqual(a.p95!.days);
    // 13 done in 28 days (most of them zero days): 12 tasks take weeks, not days.
    expect(a.throughput.filter((x) => x === 0)).toHaveLength(23);
    expect(a.p50!.days).toBeGreaterThan(14);
  });

  it('says "not enough data" with fewer than MIN_DONE done in the window; tasks outside the window do not count', () => {
    const done = [...doneOn(1, FC.MIN_DONE - 1), ...doneOn(40, 10)];
    const f = FC.forecast({ done, remaining: 3, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(f.enough).toBe(false);
    expect(f.sample).toBe(FC.MIN_DONE - 1);
    expect(f.p50).toBeNull();
    expect(f.reason).toMatch(/^not enough data \(4 done in the last 28 days/);
    expect(FC.forecastText({ ...f, focus: null })).toMatch(/3 tasks left\. No forecast: not enough data/);
  });

  it('nothing left is day 0 (today)', () => {
    const f = FC.forecast({ done: doneOn(1, 6), remaining: 0, now: NOW, tz: TZ });
    expect(f.p95).toEqual({ days: 0, date: '2026-10-31' });
    expect(FC.forecastText({ ...f, focus: null })).toBe('The queue: nothing left.');
  });

  it('expected cost = remaining x the median measured cost in the window; null without cost data', () => {
    // A cost measured today counts (it is no pace), one from before the window does not.
    const done = [...doneOn(0, 2, 2), ...doneOn(1, 1, 3), ...doneOn(2, 1, 10), ...doneOn(3, 3, null), ...doneOn(50, 3, 99)];
    const f = FC.forecast({ done, remaining: 14, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(f.costCount).toBe(4);
    expect(f.medianCost).toBe(2.5);
    expect(f.expectedCost).toBe(35);
    const none = FC.forecast({ done: doneOn(1, 6), remaining: 4, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(none.medianCost).toBeNull();
    expect(none.expectedCost).toBeNull();
    expect(FC.forecastText({ ...none, focus: null })).toContain('No measured cost yet.');
  });

  it('today is not in the draw: the same queue at 03:00 and at 23:00 gives the same P50 within one day', () => {
    const at = (hour: number) => {
      const now = Date.parse(`2026-10-31T${String(hour).padStart(2, '0')}:00:00.000Z`);
      const today = Array.from({ length: 10 }, (_, i) => ({ done: `2026-10-31T${String(8 + i).padStart(2, '0')}:00:00.000Z` }));
      const done = [...doneOn(1, 10), ...doneOn(40, 1), ...today].filter((o) => Date.parse(o.done) <= now);
      return FC.forecast({ done, remaining: 40, days: 7, rng: FC.seededRandom(5), now, tz: TZ });
    };
    const [night, evening] = [at(3), at(23)];
    expect(night.throughput).toEqual(evening.throughput);
    expect(night.throughput).toEqual([0, 0, 0, 0, 0, 0, 10]);
    expect(Math.abs(night.p50!.days - evening.p50!.days)).toBeLessThanOrEqual(1);
  });

  it('starts at the first active day: the days before the queue was in use are not zero days', () => {
    const f = FC.forecast({ done: [...doneOn(4, 3), ...doneOn(2, 3)], remaining: 3, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(f.throughput).toEqual([3, 0, 3, 0]);
    expect(f).toMatchObject({ windowDays: 28, fullDays: 4, sample: 6, from: '2026-10-27', to: '2026-10-30' });
    // Only today has work: no full day to draw from, so no date.
    const fresh = FC.forecast({ done: doneOn(0, 9), remaining: 3, now: NOW, tz: TZ });
    expect(fresh).toMatchObject({ enough: false, sample: 0, fullDays: 0, from: null, to: null, p50: null });
    expect(fresh.reason).toBe('not enough data (0 done in the last 28 days before today, needs at least 5)');
  });

  it('a long pause after the first active day counts as zero days', () => {
    // Six done 20 days ago, then nothing until six more yesterday: 18 days of pause are in the draw.
    const f = FC.forecast({ done: [...doneOn(20, 6), ...doneOn(1, 6)], remaining: 6, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(f.throughput).toEqual([6, ...Array.from({ length: 18 }, () => 0), 6]);
    expect(f).toMatchObject({ enough: true, fullDays: 20, sample: 12, from: '2026-10-11', to: '2026-10-30' });
    // One day in ten has work, so half of the runs need about a week (0.9^7 = 0.48), not one day.
    expect(f.p50!.days).toBeGreaterThanOrEqual(6);
    expect(f.p50!.days).toBeLessThanOrEqual(8);
  });

  it('the paragraph says how many tasks and which days it is built from, and that new tasks are not counted', () => {
    const f = FC.forecast({ done: doneOn(1, 6), remaining: 6, rng: FC.seededRandom(1), now: NOW, tz: TZ });
    expect(FC.forecastText({ ...f, focus: null })).toBe(
      'The queue: 6 tasks left. 50 %: by Sun 1 Nov (1 day), 85 %: Sun 1 Nov, 95 %: Sun 1 Nov. ' +
        'Based on 6 done in 1 full day (Fri 30 Oct). New tasks are not counted. No measured cost yet.',
    );
  });
});

describe('remaining tasks and the paragraph', () => {
  const task = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: id,
    class: 'K',
    status,
    project: 'p1',
    ...extra,
  });
  const queue = {
    projects: { p1: { title: 'Project one' }, p2: { title: 'Project two' } },
    tasks: [
      task('A', 'waiting'),
      task('B', 'running'),
      task('C', 'review'),
      task('D', 'picked'),
      task('E', 'proposed'),
      task('F', 'cancelled'),
      task('G', 'waiting', { project: 'p2' }),
      ...Array.from({ length: 31 }, (_, i) => task(`X${i}`, 'done', { done: doneOn(1 + (i % 20))[0].done, cost: { usd: 3 } })),
    ],
  };

  it('without a focus: waiting, running, picked and review count; proposals, cancelled and done do not', () => {
    expect(FC.remainingTasks(queue, { now: NOW }).tasks.map((o) => o.id)).toEqual(['A', 'B', 'C', 'D', 'G']);
    expect(FC.remainingTasks(queue, { now: NOW, project: 'p2' }).tasks.map((o) => o.id)).toEqual(['G']);
  });

  it('with a focus: only the open tasks in the focus stages; --project narrows further', () => {
    const q = { ...queue, focus: { order: ['project:p2'], name: 'Two first' } };
    const r = FC.remainingTasks(q, { now: NOW });
    expect(r.tasks.map((o) => o.id)).toEqual(['G']);
    expect(r.focus).toEqual({ name: 'Two first', stages: ['Project two'] });
    expect(FC.remainingTasks(q, { now: NOW, project: 'p1' }).tasks).toEqual([]);
  });

  it('the paragraph has the focus name, the count, the three dates, the sample and the cost', () => {
    const q = {
      ...queue,
      focus: { order: ['project:p1'], name: 'X' },
      tasks: [...queue.tasks, ...Array.from({ length: 10 }, (_, i) => task(`R${i}`, 'waiting'))],
    };
    const f = FC.queueForecast(q, { rng: FC.seededRandom(3), now: NOW, tz: TZ });
    expect(f.remaining).toBe(14);
    const text = FC.forecastText(f);
    expect(text).toMatch(
      /^Focus "X": 14 tasks left\. 50 %: by \w{3} \d{1,2} \w{3} \(\d+ days\), 85 %: \w{3} \d{1,2} \w{3}, 95 %: \w{3} \d{1,2} \w{3}\. Based on 31 done in 20 full days \(Sun 11 Oct to Fri 30 Oct\)\. New tasks are not counted\. Expected cost about 42 USD\.$/,
    );
    expect(FC.dayText('2026-11-04')).toBe('Wed 4 Nov');
    // The board's version: the same numbers with a fixed seed, without the long lists.
    const b = FC.boardForecast(q, { now: NOW, tz: TZ });
    expect(b).toEqual(FC.boardForecast(q, { now: NOW, tz: TZ }));
    expect(b.text).toContain('Focus "X": 14 tasks left.');
    expect('throughput' in b || 'ids' in b).toBe(false);
  });

  it('an archived task is never remaining, and its done time counts in the pace', () => {
    const old = [task('OLD', 'done', { done: doneOn(3)[0].done, archived: true }), task('ODD', 'waiting', { archived: true })];
    const f = FC.queueForecast({ ...queue, tasks: [...queue.tasks, ...old] }, { rng: FC.seededRandom(3), now: NOW, tz: TZ });
    expect(f.ids).toEqual(['A', 'B', 'C', 'D', 'G']);
    expect(f.sample).toBe(32);
  });
});

describe('queue.mjs forecast (against a temporary queue)', () => {
  const temporary: string[] = [];
  afterAll(() => {
    for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
  });

  it('prints one paragraph, --json gives the numbers, --project narrows and an unknown project is refused', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-forecast-'));
    temporary.push(folder);
    const now = Date.now();
    const tasks = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `D-${i}`,
        title: 'done',
        class: 'K',
        status: 'done',
        project: 'p1',
        // Noon on the calendar day i days back (local time), so a daylight saving change in the window never moves a
        // task into the next or previous day (now - i * 24 h can).
        done: (() => {
          const d = new Date(now);
          d.setDate(d.getDate() - i - 1);
          d.setHours(12, 0, 0, 0);
          return d.toISOString();
        })(),
        cost: { usd: 2 },
      })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: `W-${i}`, title: 'w', class: 'K', status: 'waiting', project: 'p1' })),
      { id: 'O-1', title: 'other', class: 'K', status: 'waiting', project: 'p2' },
    ];
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ limits: {}, resolved: [], projects: { p1: { title: 'One' }, p2: { title: 'Two' } }, tasks }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_FORECAST_SEED: '5',
    };
    const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const text = run('forecast');
    expect(text.code).toBe(0);
    expect(text.out.trim()).toMatch(
      /^The queue: 7 tasks left\. 50 %: by .+ \(\d+ days?\), 85 %: .+, 95 %: .+\. Based on 20 done in 20 full days \(.+ to .+\)\. New tasks are not counted\. Expected cost about 14 USD\.$/,
    );
    const json = JSON.parse(run('forecast', '--json').out) as Forecast;
    expect(json.remaining).toBe(7);
    expect(json.sample).toBe(20);
    expect(json.p50!.days).toBeLessThanOrEqual(json.p95!.days);
    expect(json).toEqual(JSON.parse(run('forecast', '--json').out)); // the seed makes it repeatable
    const p2 = JSON.parse(run('forecast', '--project', 'p2', '--json', '--days', '14').out) as Forecast;
    expect(p2.remaining).toBe(1);
    expect(p2.windowDays).toBe(14);
    expect(p2.sample).toBe(14);
    expect(run('forecast', '--project', 'nope').code).toBe(1);
    expect(run('forecast', '--days', '0').code).toBe(1);

    // FORECAST-ARCHIVE-1: with 5 done live and 50 archived, the CLI gives the board's date (forecastArchive.test.ts has the
    // Plan state and Statistics on the same numbers), and the archived tasks stay out of queue.json.
    const file = path.join(folder, 'queue.json');
    const doneTask = (id: string, back: number) => ({ id, title: id, class: 'K', status: 'done', done: new Date(now - back * DAY).toISOString() });
    const live = {
      limits: {},
      resolved: [],
      tasks: [
        ...[1, 2, 3, 4, 5].map((d) => doneTask(`L-${d}`, d)),
        ...Array.from({ length: 20 }, (_, i) => ({ id: `W-${i}`, title: 'w', class: 'K', status: 'waiting' })),
      ],
    };
    fs.writeFileSync(file, JSON.stringify(live));
    const archive = path.join(folder, 'queue-archive.json');
    fs.writeFileSync(archive, JSON.stringify({ version: 1, tasks: Array.from({ length: 50 }, (_, i) => doneTask(`A-${i}`, 1 + (i % 5))) }));
    env.QUEUE_FORECAST_SEED = String(FC.BOARD_SEED);
    const before = fs.readFileSync(file, 'utf8');
    const joined = JSON.parse(run('forecast', '--json').out) as Forecast;
    expect(joined).toMatchObject({ sample: 55, fullDays: 5, remaining: 20, p50: { days: 2 } });
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    // A write after it: still no archived task in queue.json.
    expect(run('block', 'W-0', 'other').code).toBe(0);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: { id: string }[] };
    expect(after.tasks.map((o) => o.id)).toEqual(live.tasks.map((o) => o.id));

    // An unreadable archive: the live queue's forecast, and the paragraph says so.
    fs.writeFileSync(archive, '{ "tasks": [');
    const broken = run('forecast');
    expect(broken.code).toBe(0);
    expect(broken.out).toContain('Based on 5 done in 5 full days');
    expect(broken.out).toContain('The archive could not be read, so only the done tasks still in the queue are counted.');
    // --json says it with a flag and has no paragraph.
    const flagged = JSON.parse(run('forecast', '--json').out) as Forecast;
    expect(flagged).toMatchObject({ sample: 5, remaining: 20, archiveUnread: true });
    expect(flagged).not.toHaveProperty('text');
    expect(joined).not.toHaveProperty('archiveUnread');
    // Too few done tasks left in the queue: no date, and the note says why there are so few.
    fs.writeFileSync(file, JSON.stringify({ ...live, tasks: live.tasks.slice(1) }));
    expect(run('forecast').out).toMatch(/No forecast: not enough data \(4 done .*\)\. The archive could not be read, so only the done tasks still in the queue are counted\.\s*$/);
  });
});
