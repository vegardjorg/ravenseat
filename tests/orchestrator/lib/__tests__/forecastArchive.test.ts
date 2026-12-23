// =============================================================
// forecastArchive.test.ts: the Plan forecast counts the archived done tasks too (FORECAST-ARCHIVE-1).
//
// Why: done tasks move to queue-archive.json after a day. The Plan state read queue.json only, so it saw a small part of
// the real pace and gave far later dates than Statistics for the same tasks. Here the real builders
// (queue-board/data/state.mjs and statistics.mjs) run in this process on a temporary data folder: the same date in both,
// no archive file, an unreadable archive, and nothing written back. The CLI's side is in queueForecast.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
/* eslint-disable @typescript-eslint/no-require-imports */
const FC = require('../../../../plugin/scripts/orchestrator/lib/queueForecast.js') as any;
const QA = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const DAY = 86_400_000;
const NOTE = /The archive could not be read, so only the done tasks still in the queue are counted\./;
const doneTask = (id: string, back: number) => ({ id, title: id, class: 'K', status: 'done', done: new Date(Date.now() - back * DAY).toISOString() });
/** 5 done live (one a day), 50 in the archive (ten a day) and 20 waiting: 11 a day with the archive, 1 a day without. */
const live = () => ({
  tasks: [
    ...[1, 2, 3, 4, 5].map((d) => doneTask(`L-${d}`, d)),
    ...Array.from({ length: 20 }, (_, i) => ({ id: `W-${i}`, title: 'w', class: 'K', status: 'waiting' })),
  ],
});
const archived = () => Array.from({ length: 50 }, (_, i) => doneTask(`A-${i}`, 1 + (i % 5)));

const made: string[] = [];
const saved: Record<string, string | undefined> = {};
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forecast-archive-'));
  made.push(dir);
  return dir;
};
beforeAll(() => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}\n');
  for (const k of ['QUEUE_CONFIG', 'QUEUE_ROOT']) saved[k] = process.env[k];
  process.env.QUEUE_CONFIG = path.join(dir, 'queue.config.json');
  process.env.QUEUE_ROOT = dir;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The board's two builders on a data folder with this archive text (null = no archive file). */
async function board(archiveText: string | null) {
  const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
  const { statisticsData } = await import(path.join(ORCH, 'queue-board', 'data', 'statistics.mjs'));
  const dir = temp();
  const file = path.join(dir, 'queue.json');
  fs.writeFileSync(file, JSON.stringify(live()));
  fs.writeFileSync(path.join(dir, 'times.jsonl'), '');
  if (archiveText != null) fs.writeFileSync(path.join(dir, QA.FILE_NAME), archiveText);
  const paths = { ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: file, PLAN_FILE: path.join(dir, 'plans.json'), TIME_LOG: path.join(dir, 'times.jsonl') };
  const stat = statisticsData({ ...paths, revertedNow: () => [] });
  const empty = () => [];
  const known: Record<string, unknown> = {
    ...paths,
    CONFIG: {},
    FEATURES: {},
    BASE: 'main',
    TITLE: 'test',
    MASCOT_MODE: 'off',
    MASCOT_FILE: path.join(dir, 'none.json'),
    demoOn: false,
    BRANCH_PREFIX: 'queue/',
    uncommitted: () => ({ time: 1, uncommitted: [], sincePush: [], pushedHead: null, error: false }),
    isFile: () => false,
    timeLogRows: () => ({ events: [], gates: [] }),
    usage: empty,
    branchFor: (o: { id: string }) => `queue/${o.id}`,
    silentNow: empty,
    spinningNow: empty,
    reviewsNow: empty,
    withoutAgentNow: empty,
    approvalNow: empty,
    toolTroubleNow: empty,
    boardForecast: stat.boardForecast,
    queueMjs: () => Promise.resolve({ ok: false, out: '' }),
  };
  const ctx = new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) });
  return { dir, file, state: stateData(ctx), stat };
}

describe('the board forecast with the archive', () => {
  it('5 done live and 50 archived: Plan, Statistics and the CLI function give the same P50 date', async () => {
    const b = await board(QA.archiveText(archived()));
    const plan = b.state.state().data.forecast;
    const page = b.stat.statistics().data.forecast;
    const cli = FC.queueForecast(QA.withArchive(live(), b.dir), { rng: FC.seededRandom(FC.BOARD_SEED) });
    expect(plan).toMatchObject({ enough: true, sample: 55, fullDays: 5, remaining: 20 });
    expect(plan.p50.days).toBe(2);
    expect(page.p50).toEqual(plan.p50);
    expect(cli.p50).toEqual(plan.p50);
    expect(plan.text).toContain('Based on 55 done in 5 full days');
    expect(plan.text).not.toMatch(NOTE);
  });

  it('the archived copies are a view: building the board leaves queue.json and the archive as they were', async () => {
    const text = QA.archiveText(archived());
    const b = await board(text);
    const before = fs.readFileSync(b.file, 'utf8');
    b.state.state();
    b.stat.statistics();
    expect(fs.readFileSync(b.file, 'utf8')).toBe(before);
    expect(fs.readFileSync(path.join(b.dir, QA.FILE_NAME), 'utf8')).toBe(text);
  });

  it('no archive file: the forecast from the live queue, with no note', async () => {
    const f = (await board(null)).state.state().data.forecast;
    expect(f).toEqual(FC.boardForecast(live()));
    expect(f).toMatchObject({ sample: 5, p50: { days: 20 } });
    expect(f.text).not.toMatch(NOTE);
  });

  it('an unreadable archive: the forecast from the live queue, with a line that says so', async () => {
    const f = (await board('{ "tasks": [')).state.state().data.forecast;
    expect(f).toMatchObject({ sample: 5, p50: { days: 20 }, archiveUnread: true });
    expect(f.text).toMatch(NOTE);
  });

  it('an archive with no tasks is not an unreadable one', async () => {
    const f = (await board(QA.archiveText([]))).state.state().data.forecast;
    expect(f.sample).toBe(5);
    expect(f.text).not.toMatch(NOTE);
  });
});
