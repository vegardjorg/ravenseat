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
