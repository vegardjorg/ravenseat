// =============================================================
// timelineHistory.test.ts: the Timeline on the whole history (TIMELINE-HISTORY-1; lib/scheduleUncertainty.js withHistory,
// queue-board/data/statistics.mjs schedulePart):
//   - moving done tasks to the archive changes no ratio, sample count or date,
//   - the range and the backtest are counted in a worker: one that fails or takes too long leaves the bars drawn and
//     refuses the part with the reason, and is not started again at once,
//   - an archive that cannot be read gives the live queue and a line that says so.
// Through the real entries: queueBoardServe.test.ts (the board answers /api/state while the backtest of a 1,000 task queue
// is counted) and queueSchedule.test.ts (ravenseat schedule).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { statisticsData } from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';
import { viewRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const U = require('../../../../plugin/scripts/orchestrator/lib/scheduleUncertainty.js') as any;
const SC = require('../../../../plugin/scripts/orchestrator/lib/queueSchedule.js') as any;
const SF = require('../../../../plugin/scripts/orchestrator/lib/stateFile.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CLASSES = ['K', 'D', 'U'];

/** `n` done tasks spread over 14 days, with uneven lengths, and `open` waiting ones. */
function tasksOf(n: number, open: number) {
  const done = Array.from({ length: n }, (_, i) => {
    const end = NOW - 60 * MIN - Math.floor((i / n) * 13.5 * DAY);
    const start = end - (15 + ((i * 37) % 90)) * MIN;
    return {
      id: `H-${i}`, title: `Done ${i}`, class: CLASSES[i % 3], status: 'done', domain: `d${i % 7}`, mission: 'Done work.', content_min: 20 + (i % 4) * 20,
      value: 5, owned_files: [`f${i % 30}.js`], added_at: iso(start - ((i * 13) % 20) * 60 * MIN), started: iso(start), done: iso(end),
    };
  });
  const waiting = Array.from({ length: open }, (_, i) => ({
    id: `W-${i}`, title: `Open ${i}`, class: CLASSES[i % 3], status: 'waiting', domain: `d${i % 7}`, mission: 'Open work.', content_min: 30, value: 5,
    owned_files: [`f${i}.js`], added_at: iso(NOW - 60 * MIN), ...(i === 0 ? { depends_on: ['H-5'] } : {}),
  }));
  return { done, waiting };
}
const queueOf = (tasks: unknown[]) => ({ version: 1, limits: { maxConcurrent: 3 }, resolved: [], projects: {}, tasks });

const made: string[] = [];
const oldConfig = process.env.QUEUE_CONFIG;
/** A data folder with queue.json, an archive (`archived`: tasks, or a text as it is) and the Timeline on. */
function folderOf(tasks: unknown[], archived: unknown[] | string | null = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-history-'));
  made.push(dir);
  SF.writeState(path.join(dir, 'queue.json'), JSON.stringify(queueOf(tasks)));
  if (archived != null) writeArchive(dir, archived);
  fs.writeFileSync(path.join(dir, 'times.jsonl'), '');
  fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify({ board: { timeline: true } }));
  return dir;
}
const writeArchive = (dir: string, archived: unknown[] | string) =>
  fs.writeFileSync(path.join(dir, 'queue-archive.json'), typeof archived === 'string' ? archived : JSON.stringify({ version: 1, tasks: archived }));
/** The board's builder on a data folder. `extra` becomes the builder's own context, so a test can change a value later. */
function builder(dir: string, extra: Record<string, unknown> = {}) {
  process.env.QUEUE_CONFIG = path.join(dir, 'queue.config.json');
  return statisticsData(Object.assign(extra, {
    ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: path.join(dir, 'queue.json'), PLAN_FILE: path.join(dir, 'plans.json'),
    TIME_LOG: path.join(dir, 'times.jsonl'), revertedNow: () => new Set(),
  }) as any) as any;
}
/** A clock for the builder that stands still: a test moves `time` and runs what is held back in `timers` itself. */
function fakeClock() {
  const timers: { fn: () => void; ms: number }[] = [];
  const clock = {
    time: Math.floor(NOW / (5 * MIN)) * 5 * MIN,
    timers,
    now: () => clock.time,
    later(fn: () => void, ms: number) {
      const timer = { fn, ms };
      timers.push(timer);
      return () => void (timers.includes(timer) && timers.splice(timers.indexOf(timer), 1));
    },
  };
  return clock;
}
/** Every write of a file gets the same time (whole seconds, so it can be set again): with the same size, the same stamp. */
const keepStamp = (file: string) => fs.utimesSync(file, new Date(Math.floor(NOW / 1000) * 1000), new Date(Math.floor(NOW / 1000) * 1000));
/** Lets what is ready run (promises and the event loop), without a wait. */
const tick = () => new Promise((ok) => setImmediate(ok));
/** One part through the real route: { status, body }. */
async function route(st: any, part: string) {
  let got: any = null;
  const json = (_res: unknown, status: number, body: unknown) => (got = { status, body });
  await (viewRoutes({ json, schedulePart: st.schedulePart, scheduleData: st.scheduleData } as any) as any).getSchedule({}, {}, new URL(`http://x/api/schedule?part=${part}`));
  return got;
}

afterAll(() => {
  if (oldConfig === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = oldConfig;
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('the Timeline on the queue with its archive', () => {
  it('moving done tasks to the archive changes no ratio, no sample count and no date', () => {
    const { done, waiting } = tasksOf(120, 6);
    const live = U.withHistory(queueOf([...done, ...waiting]), folderOf([])).queue;
    // Every second one moved, so the order the tasks are read in changes too.
    const kept = done.filter((_, i) => i % 2 === 0);
    const moved = done.filter((_, i) => i % 2 === 1);
    const { queue: split, note } = U.withHistory(queueOf([...kept, ...waiting]), folderOf([], moved));
    expect(note).toBeNull();
    expect(split.tasks).toHaveLength(126);
    const at = { now: NOW, tz: 'UTC' };
    expect(SC.ratioModel(split, at)).toEqual(SC.ratioModel(live, at));
    expect(SC.schedule(split, at)).toEqual(SC.schedule(live, at));
    const band = U.uncertainty(split, at);
    expect(band.sample).toBe(120);
    expect(band).toEqual(U.uncertainty(live, at));
    expect(U.backtest(split, at)).toEqual(U.backtest(live, at));
  });

  it('the board reads the archive, and a change in it alone gives a new answer', () => {
    const { done, waiting } = tasksOf(60, 3);
    const dir = folderOf([...done.slice(0, 2), ...waiting], done.slice(2, 40));
    const st = builder(dir, { STAT_WORKER: false });
    const first = st.schedulePart('bars');
    // 40 done tasks, 14 of this class: only one of them is in queue.json.
    expect(first.data.schedule.tasks[0]).toMatchObject({ basis: 'class', n: 14 });
    // The titles of archived tasks are not sent, except for the ones that ran in the last day.
    const ran = new Set(first.data.ran.map((r: any) => r.id));
    expect(ran.size).toBeGreaterThan(2);
    expect(Object.keys(first.data.titles).sort()).toEqual([...new Set([...ran, 'H-0', 'H-1', 'W-0', 'W-1', 'W-2'])].sort());
    writeArchive(dir, done.slice(2));
    const next = st.schedulePart('bars');
    expect(next.version).not.toBe(first.version);
    // Now 5 of the same size too, so the length is taken from those.
    expect(next.data.schedule.tasks[0]).toMatchObject({ basis: 'class+size', n: 5 });
  });

  it('an archive that cannot be read: the live queue, and a line that says so', async () => {
    const { done, waiting } = tasksOf(12, 2);
    const dir = folderOf([...done, ...waiting], '{ not json');
    const st = builder(dir);
    const bars = await route(st, 'bars');
    expect(bars.status).toBe(200);
    expect(bars.body.data.schedule.tasks).toHaveLength(2);
    expect(bars.body.data.schedule.precision).toMatch(/^The archive of finished tasks could not be read, .*queue-archive\.json does not parse/);
    expect(bars.body.data.schedule.precision).not.toContain(dir);
    expect((await route(st, 'band')).body.data.uncertainty).toMatchObject({ enough: true, sample: 12 });
    // Repaired: the line is gone.
    writeArchive(dir, []);
    expect(st.schedulePart('bars').data.schedule.precision).toMatch(/^Rough:/);
    st.resetStatistics();
  });

  it('an archive that could not be read is read again the next minute, also when its time and size are the same', () => {
    const { done, waiting } = tasksOf(12, 2);
    const good = JSON.stringify({ version: 1, tasks: done });
    const dir = folderOf(waiting, '{'.padEnd(good.length));
    const file = path.join(dir, 'queue-archive.json');
    keepStamp(file);
    const CLOCK = fakeClock();
    const st = builder(dir, { STAT_WORKER: false, CLOCK });
    expect(st.schedulePart('bars').data.schedule.precision).toMatch(/^The archive of finished tasks could not be read/);
    fs.writeFileSync(file, good);
    keepStamp(file);
    CLOCK.time += MIN;
    expect(st.schedulePart('bars').data.schedule.precision).toMatch(/^Rough:/);
  });

  it("a drop's preview plays the same lengths whether the done tasks are in the queue or in the archive", () => {
    const { done, waiting } = tasksOf(60, 4);
    // One slot, so the order decides every start; W-0 depends on a task that is in the archive.
    const one = (tasks: unknown[]) => ({ ...queueOf(tasks), limits: { maxConcurrent: 1 } });
    const effect = (kept: unknown[], archived: unknown[] | null) => {
      const live = one([...kept, ...waiting]);
      const copy = one([...kept, ...waiting.map((o) => (o.id === 'W-0' ? { ...o, value: 500 } : o))]);
      const before = JSON.stringify([live, copy]);
      const r = builder(folderOf([], archived), { STAT_WORKER: false }).planEffectOf(live, copy, ['W-0']);
      expect(JSON.stringify([live, copy])).toBe(before);
      return r;
    };
    const whole = effect(done, null);
    expect(whole.sentence).toMatch(/W-0 starts first/);
    expect(effect(done.slice(0, 2), done.slice(2))).toEqual(whole);
    // Without the archive the preview is another one: W-0 waits for a task nobody knows.
    expect(effect(done.slice(0, 2), null)).not.toEqual(whole);
  });
});

describe('the range and the backtest in the worker', () => {
  it('the same answer as on this thread, and the whole payload never waits for them', async () => {
    const { done, waiting } = tasksOf(60, 3);
    const dir = folderOf([...done.slice(0, 5), ...waiting], done.slice(5));
    const st = builder(dir);
    const whole = st.scheduleData();
    expect(whole.uncertainty).toMatchObject({ enough: false, reason: expect.stringMatching(/being worked out/) });
    expect(whole.backtest.text).toMatch(/being worked out/);
    const band = await st.schedulePart('band');
    const backtest = await st.schedulePart('backtest');
    expect(band).toMatchObject({ updating: false, data: { uncertainty: { enough: true, sample: 60 } } });
    const here = builder(dir, { STAT_WORKER: false });
    expect(backtest.data).toEqual((await here.schedulePart('backtest')).data);
    expect(st.scheduleData().backtest).toEqual(backtest.data.backtest);
    st.resetStatistics();
  });

  it('a worker that takes too long is stopped: the bars are drawn, the range is refused with the reason', async () => {
    const { done, waiting } = tasksOf(200, 10);
    const ctx = { SCHEDULE_TIMEOUT_MS: 1 };
    const st = builder(folderOf([...done, ...waiting]), ctx);
    const [bars, band, backtest] = await Promise.all([route(st, 'bars'), route(st, 'band'), route(st, 'backtest')]);
    expect(bars.body.data.schedule.tasks.length).toBeGreaterThan(0);
    for (const p of [band, backtest]) {
      expect(p.status).toBe(503);
      expect(p.body.message).toMatch(/it took more than \d+ s and was stopped/);
    }
    // Refused again with the same reason and no new build on every poll: with this limit a new build would answer 200.
    ctx.SCHEDULE_TIMEOUT_MS = 120_000;
    expect(await route(st, 'band')).toEqual(band);
    expect(st.scheduleData().uncertainty.reason).toMatch(/could not be worked out: .*was stopped/);
    st.resetStatistics();
  });

  it('one part that takes too long says so for itself only: the other one gets its own time, and its answer', async () => {
    const { done, waiting } = tasksOf(60, 3);
    const CLOCK = fakeClock();
    const st = builder(folderOf([...done, ...waiting]), { CLOCK });
    const band = route(st, 'band');
    const backtest = route(st, 'backtest');
    await tick();
    // Only the part that is counted has a time limit running.
    expect(CLOCK.timers.map((x) => x.ms)).toEqual([180_000]);
    CLOCK.timers[0].fn();
    expect(await band).toMatchObject({ status: 503, body: { message: expect.stringMatching(/it took more than 180 s and was stopped/) } });
    expect(await backtest).toMatchObject({ status: 200, body: { updating: false, data: { backtest: { days: 14 } } } });
    expect(CLOCK.timers).toEqual([]);
    st.resetStatistics();
  });

  it('a part whose worker was stopped is tried again in a worker after 5 minutes, and then answers', async () => {
    const { done, waiting } = tasksOf(60, 3);
    const CLOCK = fakeClock();
    const st = builder(folderOf([...done, ...waiting]), { CLOCK });
    const first = route(st, 'band');
    await tick();
    CLOCK.timers[0].fn();
    const refused = await first;
    expect(refused).toMatchObject({ status: 503, body: { message: expect.stringMatching(/was stopped/) } });
    CLOCK.time += 5 * MIN - 1;
    expect(await route(st, 'band')).toEqual(refused);
    expect(CLOCK.timers).toEqual([]);
    CLOCK.time += 1;
    const again = route(st, 'band');
    await tick();
    // The new build is counted in a worker too: its time limit runs.
    expect(CLOCK.timers.map((x) => x.ms)).toEqual([180_000]);
    expect(await again).toMatchObject({ status: 200, body: { updating: false, data: { uncertainty: { enough: true, sample: 60 } } } });
    st.resetStatistics();
  });

  it('a reset while a part waits for its turn: it is refused, and starts no worker on the old paths', async () => {
    const { done, waiting } = tasksOf(60, 3);
    const CLOCK = fakeClock();
    const st = builder(folderOf([...done, ...waiting]), { CLOCK });
    const both = [route(st, 'band'), route(st, 'backtest')];
    await tick();
    st.resetStatistics();
    const [band, backtest] = await Promise.all(both);
    expect(band.body.message).toMatch(/the timeline worker stopped/);
    expect(backtest).toMatchObject({ status: 503, body: { message: expect.stringMatching(/the board changed its queue/) } });
    expect(CLOCK.timers).toEqual([]);
  });

  it('a refused part is tried again after 5 minutes, and a good build answers from then on', async () => {
    const { done, waiting } = tasksOf(20, 2);
    const dir = folderOf([...done, ...waiting]);
    const file = path.join(dir, 'queue.json');
    keepStamp(file);
    const good = fs.readFileSync(file, 'utf8');
    const CLOCK = fakeClock();
    const st = builder(dir, { STAT_WORKER: false, CLOCK });
    st.schedulePart('bars');
    fs.writeFileSync(file, '{'.padEnd(good.length));
    keepStamp(file);
    const refused = await route(st, 'band');
    expect(refused.status).toBe(503);
    fs.writeFileSync(file, good);
    keepStamp(file);
    CLOCK.time += 5 * MIN - 1;
    expect(await route(st, 'band')).toEqual(refused);
    CLOCK.time += 1;
    expect(await route(st, 'band')).toMatchObject({ status: 200, body: { updating: false, data: { uncertainty: { enough: true, sample: 20 } } } });
    expect(st.scheduleData().uncertainty).toMatchObject({ enough: true, sample: 20 });
  });

  it('a changed queue: the old answer at once, marked as updating, and one new build 5 minutes after the last', async () => {
    const { done, waiting } = tasksOf(20, 2);
    const dir = folderOf([...done.slice(0, 15), ...waiting]);
    const file = path.join(dir, 'queue.json');
    const CLOCK = fakeClock();
    const st = builder(dir, { STAT_WORKER: false, CLOCK });
    const first = await st.schedulePart('band');
    expect(first).toMatchObject({ updating: false, data: { uncertainty: { sample: 15 } } });
    SF.writeState(file, JSON.stringify(queueOf([...done, ...waiting])));
    CLOCK.time += MIN;
    for (let i = 0; i < 3; i += 1) expect(st.schedulePart('band')).toEqual({ ...first, updating: true });
    // Three asks, one build held back until 5 minutes have gone.
    expect(CLOCK.timers.map((x) => x.ms)).toEqual([4 * MIN]);
    CLOCK.time += 4 * MIN;
    CLOCK.timers.shift()!.fn();
    await tick();
    const next = st.schedulePart('band');
    expect(next).toMatchObject({ updating: false, data: { uncertainty: { sample: 20 } } });

    // The held-back build fails: the part is refused with the reason, not shown as current.
    CLOCK.time += 5 * MIN;
    expect(st.schedulePart('band')).toEqual({ ...next, updating: true });
    fs.writeFileSync(file, '{ not json');
    CLOCK.timers.shift()!.fn();
    fs.writeFileSync(file, JSON.stringify(queueOf([...done, ...waiting])));
    await tick();
    expect((await route(st, 'band')).status).toBe(503);
    // 5 minutes later the last answer is served again while a new build waits.
    CLOCK.time += 5 * MIN;
    expect(st.schedulePart('band')).toEqual({ ...next, updating: true });
    expect(CLOCK.timers).toHaveLength(1);
  });

  it('a worker whose build fails: the bars are drawn, the range is refused with the reason', async () => {
    const { done, waiting } = tasksOf(20, 2);
    const dir = folderOf([...done, ...waiting]);
    const file = path.join(dir, 'queue.json');
    const st = builder(dir);
    // The same size and time (whole seconds, so it can be set again), so this thread keeps the queue it has read and only
    // the worker meets the broken file.
    const time = new Date(Math.floor(NOW / 1000) * 1000);
    fs.utimesSync(file, time, time);
    expect((await route(st, 'bars')).status).toBe(200);
    fs.writeFileSync(file, '{'.padEnd(fs.statSync(file).size));
    fs.utimesSync(file, time, time);
    const band = await route(st, 'band');
    expect(band.status).toBe(503);
    expect(band.body.message).toMatch(/^Could not build the timeline \(.+\)\.$/);
    expect((await route(st, 'bars')).body.data.schedule.tasks).toHaveLength(2);
    st.resetStatistics();
  });
});
