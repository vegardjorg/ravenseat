// =============================================================
// queueBoardStatsInstant.test.ts: the Statistics view in parts (STATS-INSTANT-1, queue-board/data/statistics.mjs
// statPart and statisticsPart, queue-board/api/views.mjs ?part=):
//   - each part carries exactly its panel's fields, never another tab's,
//   - the first ask builds in the background and answers when the part's steps have run,
//   - after an input change a part answers at once from the last result ("updating") and the fresh one follows,
//   - a write that leaves queue.json's content as it was starts no rebuild,
//   - a reset (demo mode) drops a build that still runs,
//   - a part is published as soon as its steps have run, before the last step,
//   - a build that fails (a corrupt queue.json) is named: a stale part with the reason, no endless rebuild,
//   - the route answers a part with its own version and "unchanged",
//   - STATS-INSTANT-2: the build runs in a worker thread with the same answer, and statisticsLast never waits.
// The real builder on a temporary data folder; no server and no process is started.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, appendFileSync, utimesSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import {
  contentStamp,
  statPart,
  statisticsData,
  STAT_PARTS,
  STAT_PART_NEEDS,
  STAT_STEPS,
} from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const QARCH = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js') as { archiveFile: (folder: string) => string };

const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A builder on a fresh data folder (`gap`: the least time between two background builds). */
function build(gap = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'stat-instant-'));
  made.push(dir);
  const file = join(dir, 'queue.json');
  const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  writeFileSync(file, JSON.stringify({ tasks: [{ id: 'A-1', status: 'done', class: 'K', added_at: ago(3), started: ago(2), done: ago(1) }] }));
  writeFileSync(join(dir, 'times.jsonl'), '');
  return { st: statisticsData({ ...ctxOf(file), STAT_REFRESH_GAP_MS: gap }), file };
}

/** The builder's context on the data folder of `file` (queue.json there, an empty time log next to it). */
function ctxOf(file: string) {
  const dir = dirname(file);
  return {
    ROOT: dir,
    MAIN_TREE: dir,
    FOLDER: dir,
    REAL: { FOLDER: dir },
    FILE: file,
    PLAN_FILE: join(dir, 'plans.json'),
    TIME_LOG: join(dir, 'times.jsonl'),
    revertedNow: () => new Set(),
    STAT_REFRESH_GAP_MS: 0,
  };
}

/** A whole answer with a marker in every field a panel reads. */
const whole = () => ({
  windowDays: 14,
  nightWindow: '23-06',
  keyFigures: { inOut: { in: 1, out: 2, net: -1 } },
  costPerDay: [{ day: '2026-12-01', usd: 1, night: 0 }],
  orchestratorDays: { note: null },
  notMeasured: { count: 0, line: null },
  metrics: { agents: 1 },
  inOutPerDay: [{ in: 1 }],
  donePerDay: [{ day: '2026-12-01', K: 1 }],
  perClass: [],
  excluded: { class: 0 },
  blockers: [],
  guards: { byTrack: [] },
  prompts: { days: 14 },
  dialogNights: { perNight: [] },
  stuckWeeks: {},
  forecast: { enough: false },
  timeLogError: null,
  changelogArchive: { rows: 3 },
  flow: { rightFirstTime: { merged: 1 }, firstPass: { merged: 1 } },
  sections: {
    windowDays: 14,
    top: { growing: false },
    cost: { phases: [], roles: { cache1h: { x: 1 }, rows: [] } },
    efficiency: { days: 28 },
    machine: { load: [], turnCheck: { state: 'ok' } },
    settings: { machineSampleMin: 5 },
    quality: { gates: null },
    autonomy: { steps: null },
    briefs: { rows: [] },
    plans: { rows: [] },
  },
});

describe('statPart: a part carries its panel\'s fields and no other tab\'s', () => {
  it('each tab part has its own sections only', () => {
    const d = whole();
    expect(Object.keys(statPart(d, 'cost').sections).sort()).toEqual(['cost', 'efficiency', 'windowDays']);
    expect(Object.keys(statPart(d, 'flow').sections).sort()).toEqual(['plans', 'windowDays']);
    expect(Object.keys(statPart(d, 'quality').sections).sort()).toEqual(['autonomy', 'briefs', 'quality', 'windowDays']);
    expect(Object.keys(statPart(d, 'machine').sections).sort()).toEqual(['machine', 'settings', 'windowDays']);
    // Top-level: the cost figures stay out of the machine part, the flow figures out of the cost part.
    expect(statPart(d, 'machine')).not.toHaveProperty('costPerDay');
    expect(statPart(d, 'cost')).not.toHaveProperty('flow');
    expect(statPart(d, 'quality').flow).toEqual(d.flow);
  });

  it('the summary: the tiles, Needs attention and the Focus line, with only the two deep fields the strip reads', () => {
    const s = statPart(whole(), 'summary');
    expect(Object.keys(s).sort()).toEqual(['flow', 'forecast', 'keyFigures', 'sections', 'timeLogError', 'windowDays']);
    expect(s.flow).toEqual({ rightFirstTime: { merged: 1 } });
    expect(s.sections).toEqual({ windowDays: 14, top: { growing: false }, cost: { roles: { cache1h: { x: 1 } } }, machine: { turnCheck: { state: 'ok' } } });
  });

  it('no sections (the sections failed) stay null in every part; an unknown part throws', () => {
    const d = { ...whole(), sections: null };
    for (const p of STAT_PARTS) expect(statPart(d, p).sections, p).toBeNull();
    expect(() => statPart(d, 'all')).toThrow(/no statistics part/);
  });

  it('every part needs the core step, and the steps it needs exist', () => {
    for (const p of STAT_PARTS) {
      expect(STAT_PART_NEEDS[p][0]).toBe('core');
      for (const s of STAT_PART_NEEDS[p]) expect(STAT_STEPS).toContain(s);
    }
  });
});

describe('statisticsPart: the last result at once, a fresh one in the background', () => {
  it('the first ask waits for the build; each part is the same cut of the whole answer statistics() gives', async () => {
    const { st } = build();
    const first = await Promise.all(STAT_PARTS.map((p) => st.statisticsPart(14, p)));
    for (const [i, p] of STAT_PARTS.entries()) {
      expect(first[i].updating, p).toBe(false);
      expect(first[i].data, p).toEqual(statPart(st.statistics(14).data, p));
    }
    // Asked again with nothing changed: the same version, answered without a promise.
    const again = st.statisticsPart(14, 'cost');
    expect(again).not.toBeInstanceOf(Promise);
    expect(again.version).toBe(first[1].version);
  });

  it('after a change in queue.json the poll answers from the last result at once and the new one follows', async () => {
    const { st, file } = build();
    const before = await st.statisticsPart(14, 'flow');
    const text = JSON.stringify({ tasks: [] });
    writeFileSync(file, text);
    const now = st.statisticsPart(14, 'flow');
    // No promise: the last answer, marked as updating, while the build runs.
    expect(now).not.toBeInstanceOf(Promise);
    expect(now).toMatchObject({ version: before.version, updating: true });
    await st.statisticsSettled();
    const after = st.statisticsPart(14, 'flow');
    expect(after.updating).toBe(false);
    expect(after.version).not.toBe(before.version);
    expect(after.data.donePerDay.reduce((a: number, r: { sum?: number }) => a + (r.sum ?? 0), 0)).toBe(0);
  });

  it('a write that leaves the content as it was (a touch) starts no rebuild', async () => {
    const { st, file } = build();
    const before = await st.statisticsPart(14, 'summary');
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    expect(st.statisticsPart(14, 'summary')).toMatchObject({ version: before.version, updating: false });
  });

  it('a busy queue: the next build waits for the gap, the answer stays the last one until then', async () => {
    const { st, file } = build(40);
    const before = await st.statisticsPart(14, 'machine');
    appendFileSync(file, '\n');
    expect(st.statisticsPart(14, 'machine')).toMatchObject({ version: before.version, updating: true });
    const t0 = Date.now();
    await st.statisticsSettled();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(20);
    expect(st.statisticsPart(14, 'machine').updating).toBe(false);
  });

  it('one cache per window: a 7-day part never answers with the 14-day figures', async () => {
    const { st } = build();
    const w14 = await st.statisticsPart(14, 'flow');
    const w7 = await st.statisticsPart(7, 'flow');
    expect(w14.data.windowDays).toBe(14);
    expect(w7.data.windowDays).toBe(7);
    expect(w7.data.inOutPerDay).toHaveLength(7);
  });

  it('a reset while a build runs (demo mode): the old build publishes nothing and its waiters get an error', async () => {
    const { st } = build();
    const waiting = st.statisticsPart(14, 'cost');
    st.resetStatistics();
    await expect(waiting).rejects.toThrow(/reset/);
    // The next ask builds again on the paths that hold now.
    expect((await st.statisticsPart(14, 'cost')).data.windowDays).toBe(14);
  });

  // Fix round 1 (reviewer-tests#1:M2): a part is published when its steps have run, not after the last step.
  it('a cold build: the machine part answers while the summary (it needs the flow step too) is still pending', async () => {
    const { st } = build();
    let summaryIn = false;
    // The summary is asked first: if every part waited for the whole build, its answer would come before machine's.
    const summary = st.statisticsPart(14, 'summary').then((p: unknown) => {
      summaryIn = true;
      return p;
    });
    const machine = await st.statisticsPart(14, 'machine');
    for (let i = 0; i < 3; i++) await Promise.resolve();
    expect(machine.data.sections).not.toBeUndefined();
    expect(summaryIn).toBe(false);
    expect((await summary).data.windowDays).toBe(14);
  });

  // Fix round 1 (reviewer-tests#1:M1): a refresh that fails is named, never "updating" forever.
  it('a corrupt queue.json on the first ask: the ask rejects, and the next ask on the same content fails at once', async () => {
    const { st, file } = build();
    writeFileSync(file, '{ not json');
    await expect(st.statisticsPart(14, 'cost')).rejects.toThrow();
    const again = st.statisticsPart(14, 'cost');
    expect(again).toBeInstanceOf(Promise);
    await expect(again).rejects.toThrow();
    await st.statisticsSettled();
  });

  // Fix round 2 (reviewer-tests#2:M1): the cold ask on inputs that already failed fails at once, it never rebuilds.
  it('a cold ask on inputs that already failed: rejected without a rebuild (a fixed file written right after is not read)', async () => {
    const { st, file } = build();
    writeFileSync(file, '{ not json');
    await expect(st.statisticsPart(14, 'cost')).rejects.toThrow();
    await st.statisticsSettled();
    const again = st.statisticsPart(14, 'cost');
    // Before any await: a rebuild would read this valid file in its next step and resolve.
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    await expect(again).rejects.toThrow();
    await st.statisticsSettled();
  });

  it('a good build, then a corrupt queue.json: the last part is served stale with the reason, not updating forever', async () => {
    const { st, file } = build();
    const good = await st.statisticsPart(14, 'flow');
    writeFileSync(file, '{ not json');
    // The poll that sees the change: the last answer, updating, while the build runs (and fails).
    expect(st.statisticsPart(14, 'flow')).toMatchObject({ version: good.version, updating: true });
    await st.statisticsSettled();
    const stale = st.statisticsPart(14, 'flow');
    expect(stale).toMatchObject({ version: good.version, data: good.data, updating: false });
    expect(stale.stale.error).toBeTruthy();
    expect(Number.isNaN(Date.parse(stale.stale.since))).toBe(false);
    // No new build on the same inputs (the endless retry is gone): nothing runs after the ask.
    await st.statisticsSettled();
    expect(st.statisticsPart(14, 'flow').updating).toBe(false);
    // The queue fixed: a fresh build, and the stale mark goes.
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    expect(st.statisticsPart(14, 'flow')).toMatchObject({ updating: true });
    await st.statisticsSettled();
    const after = st.statisticsPart(14, 'flow');
    expect(after.updating).toBe(false);
    expect(after.stale).toBeUndefined();
  });

  it('a reset while a stale part is served: the old build publishes nothing, the next ask builds anew', async () => {
    const { st, file } = build();
    const before = await st.statisticsPart(14, 'machine');
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    expect(st.statisticsPart(14, 'machine')).toMatchObject({ version: before.version, updating: true });
    st.resetStatistics();
    const next = st.statisticsPart(14, 'machine');
    expect(next).toBeInstanceOf(Promise);
    const fresh = await next;
    expect(fresh.updating).toBe(false);
    await st.statisticsSettled();
    expect(st.statisticsPart(14, 'machine')).toMatchObject({ version: fresh.version, updating: false });
  });

  // FIX-REVIEW-1812B-1 (finding 4): Settings builds the whole window for newer inputs while a build on older ones runs.
  it('a build on older inputs never replaces the newer answer statistics() made while it ran', async () => {
    for (const STAT_WORKER of [false, undefined]) {
      const { file } = build();
      const st = statisticsData({ ...ctxOf(file), STAT_WORKER });
      const waiting = st.statisticsPart(14, 'flow'); // the job takes its key here
      writeFileSync(file, JSON.stringify({ tasks: [] }));
      const newer = st.statistics(14);
      await waiting;
      await st.statisticsSettled();
      // The same entry, not one built again; and every part is current.
      expect(st.statistics(14)).toBe(newer);
      for (const p of STAT_PARTS) expect(st.statisticsPart(14, p), p).toMatchObject({ updating: false });
      expect(st.statisticsPart(14, 'flow').data).toEqual(statPart(newer.data, 'flow'));
      st.resetStatistics();
    }
  });

  /** A builder whose build fails with EBUSY while `busy.on`; the inputs (the key) stay the same. */
  function lockable(ttl: number) {
    const { file } = build();
    const busy = { on: false, builds: 0 };
    const st = statisticsData({
      ...ctxOf(file),
      STAT_FAIL_TTL_MS: ttl,
      // workerInput reads it once per build, on this thread.
      revertedNow: () => {
        busy.builds += 1;
        if (busy.on) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        return new Set();
      },
    });
    return { st, file, busy };
  }

  it('a transient failure on the same inputs: refused at once inside its TTL, built again after it', async () => {
    const { st, busy } = lockable(60);
    busy.on = true;
    await expect(st.statisticsPart(14, 'cost')).rejects.toThrow(/EBUSY/);
    await st.statisticsSettled();
    busy.on = false;
    const builds = busy.builds;
    await expect(st.statisticsPart(14, 'cost')).rejects.toThrow('EBUSY');
    expect(busy.builds).toBe(builds);
    await new Promise((r) => setTimeout(r, 80));
    expect((await st.statisticsPart(14, 'cost')).data.windowDays).toBe(14);
    await st.statisticsSettled();
  });

  it('with an older answer: the retry after the TTL keeps the stale mark until it succeeds', async () => {
    const { st, file, busy } = lockable(60);
    const good = await st.statisticsPart(14, 'flow');
    await st.statisticsSettled();
    busy.on = true;
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    st.statisticsPart(14, 'flow');
    await st.statisticsSettled();
    expect(st.statisticsPart(14, 'flow')).toMatchObject({ updating: false, stale: { error: 'EBUSY' } });
    busy.on = false;
    await new Promise((r) => setTimeout(r, 80));
    expect(st.statisticsPart(14, 'flow')).toMatchObject({ version: good.version, updating: true, stale: { error: 'EBUSY' } });
    await st.statisticsSettled();
    const after = st.statisticsPart(14, 'flow');
    expect(after.updating).toBe(false);
    expect(after.stale).toBeUndefined();
    expect(after.version).not.toBe(good.version);
  });

  it('after a failed cold build with a follow-up held for the gap, a cold ask starts it at once', async () => {
    const { st, file } = build(60_000);
    writeFileSync(file, '{ not json');
    const first = st.statisticsPart(14, 'cost');
    // The inputs change while it runs: one more build follows, held back for the gap.
    writeFileSync(file, '{ still not json');
    const second = st.statisticsPart(14, 'cost');
    await expect(first).rejects.toThrow();
    await expect(second).rejects.toThrow();
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    const slow = new Promise((r) => setTimeout(() => r('waited'), 4000).unref());
    const got: any = await Promise.race([st.statisticsPart(14, 'cost'), slow]);
    expect(got).not.toBe('waited');
    expect(got.data.windowDays).toBe(14);
    st.resetStatistics();
  });

  it('an archive that cannot be read: the summary has its figures and says so; no archive or a good one says nothing', async () => {
    const summary = async (prepare: (archive: string) => void) => {
      const { st, file } = build();
      prepare(QARCH.archiveFile(dirname(file)));
      return (await st.statisticsPart(14, 'summary')).data;
    };
    for (const prepare of [(f: string) => writeFileSync(f, '{ not json'), (f: string) => mkdirSync(f)]) {
      const d = await summary(prepare);
      expect(d.archiveUnread).toBe(true);
      expect(d.keyFigures).toHaveProperty('inOut');
    }
    expect(await summary(() => {})).not.toHaveProperty('archiveUnread');
    expect(await summary((f) => writeFileSync(f, JSON.stringify({ tasks: [] })))).not.toHaveProperty('archiveUnread');
  });

  it('no queue.json at all: the parts are built on an empty queue', async () => {
    const { st, file } = build();
    rmSync(file);
    const p = await st.statisticsPart(14, 'flow');
    expect(p.updating).toBe(false);
    expect(p.data.windowDays).toBe(14);
  });
});

describe('statWaiting (board/statistics.js): the loading bar only while the figures for the chosen days are missing', () => {
  const file = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board', 'statistics.js');
  const text = /^function statWaiting\([\s\S]*?^\}/m.exec(readFileSync(file, 'utf8'))![0];
  // eslint-disable-next-line no-new-func
  const statWaiting = new Function(`${text}\nreturn statWaiting;`)() as (parts: unknown, days: number, tab: string, version: string | null) => boolean;
  const part = (days: number, updating = false) => ({ days, version: 'v', data: { x: 1 }, updating });

  it('a part with data for the chosen days that is being refreshed shows no loading bar', () => {
    expect(statWaiting({ summary: part(14, true), cost: part(14, true) }, 14, 'cost', 'v')).toBe(false);
  });

  it('a part that is missing, has no data or is for other days still shows the loading bar', () => {
    expect(statWaiting({ summary: part(14) }, 14, 'cost', 'v')).toBe(true);
    expect(statWaiting({ summary: part(14), cost: { ...part(14, true), data: null } }, 14, 'cost', 'v')).toBe(true);
    expect(statWaiting({ summary: part(14), cost: part(14) }, 7, 'cost', 'v')).toBe(true);
    expect(statWaiting({ summary: part(7), cost: part(14, true) }, 7, 'cost', 'v')).toBe(true);
    expect(statWaiting({ summary: part(7), cost: part(7) }, 7, 'cost', 'v')).toBe(false);
  });
});

// STATS-INSTANT-2: the build runs in a worker thread; the state poll's daily budget reads the last answer.
describe('the worker build and statisticsLast', () => {
  it('the worker build gives the same answer as the steps run on this thread (STAT_WORKER false)', async () => {
    const { st, file } = build();
    const viaWorker = await st.statisticsPart(14, 'machine');
    const here = statisticsData({ ...ctxOf(file), STAT_WORKER: false });
    const viaThread = await here.statisticsPart(14, 'machine');
    expect(viaWorker.data).toEqual(viaThread.data);
    expect(st.buildWindow(14).windowDays).toBe(14);
  });

  it('statisticsLast never waits: null before the first build, then the last answer while a fresh one is built', async () => {
    const { st, file } = build();
    // Nothing built yet: null at once (never a promise), and a build has started in the background.
    expect(st.statisticsLast(14)).toBeNull();
    await st.statisticsSettled();
    const first = st.statisticsLast(14);
    expect(first).toMatchObject({ updating: false });
    expect(first.data.keyFigures).toHaveProperty('usageToday');
    // The inputs change: the last answer at once, marked updating, and the fresh one after the build.
    writeFileSync(file, JSON.stringify({ tasks: [] }));
    expect(st.statisticsLast(14)).toMatchObject({ version: first.version, updating: true });
    await st.statisticsSettled();
    expect(st.statisticsLast(14)).toMatchObject({ updating: false });
  });

  it('statisticsLast on inputs that fail before any build: null without a throw, and no rejection left unhandled', async () => {
    const { st, file } = build();
    writeFileSync(file, '{ not json');
    expect(st.statisticsLast(14)).toBeNull();
    await st.statisticsSettled();
    expect(st.statisticsLast(14)).toBeNull();
  });
});

describe('contentStamp', () => {
  it('the same content gives the same stamp, other content another, a missing file 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stat-stamp-'));
    made.push(dir);
    const a = join(dir, 'a.json');
    const b = join(dir, 'b.json');
    writeFileSync(a, '{"tasks":[]}');
    writeFileSync(b, '{"tasks":[]}');
    expect(contentStamp(a)).toBe(contentStamp(b));
    expect(contentStamp(a)).toMatch(/^12:[0-9a-f]{16}$/);
    writeFileSync(b, '{"tasks":[1]}');
    expect(contentStamp(b)).not.toBe(contentStamp(a));
    expect(contentStamp(join(dir, 'missing.json'))).toBe(0);
  });

  it('the file is read again only when its times or size changed, and always while it was just written', () => {
    let text = 'aaaa';
    let st = { mtimeMs: Date.now() - 60_000, ctimeMs: Date.now() - 60_000, size: 4 };
    let reads = 0;
    const fsImpl = { statSync: () => st, readFileSync: () => (reads++, Buffer.from(text)) };
    const stamp = () => contentStamp('memo-test/queue.json', { fsImpl });
    const first = stamp();
    expect(stamp()).toBe(first);
    expect(reads).toBe(1);
    // A touch: read once more, the same stamp (the key follows the content).
    st = { ...st, mtimeMs: st.mtimeMs + 1000 };
    expect(stamp()).toBe(first);
    expect(reads).toBe(2);
    // Written this moment: another write of the same size may carry the same time, so it is read every time.
    st = { ...st, mtimeMs: Date.now(), ctimeMs: Date.now() };
    expect(stamp()).toBe(first);
    text = 'bbbb';
    expect(stamp()).not.toBe(first);
  });
});

describe('GET /api/statistics?part=', () => {
  const route = async (query: string, part: { version: string; data: unknown; updating: boolean; stale?: unknown } | Error) => {
    const views = await import('../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs');
    let answer: { status: number; body: any } | null = null;
    const asked: unknown[] = [];
    const ctx = {
      json: (_res: unknown, status: number, body: unknown) => (answer = { status, body }),
      statisticsPart: async (days: number, name: string) => {
        asked.push([days, name]);
        if (part instanceof Error) throw part;
        return part;
      },
    };
    await views.viewRoutes(ctx).getStatistics({}, {}, new URL(`http://x/api/statistics${query}`));
    return { asked, answer: answer! };
  };

  it('answers the part with its version and the updating mark; "unchanged" for the same version', async () => {
    const p = { version: 'c1', data: { windowDays: 7 }, updating: true };
    const r = await route('?days=7&part=cost', p);
    expect(r.asked).toEqual([[7, 'cost']]);
    expect(r.answer.body).toEqual({ part: 'cost', version: 'c1', updating: true, data: { windowDays: 7 } });
    expect((await route('?days=7&part=cost&version=c1', p)).answer.body).toEqual({ part: 'cost', version: 'c1', updating: true, unchanged: true });
  });

  it('a build that fails is a 503 with the reason', async () => {
    const r = await route('?part=cost', new Error('bad JSON'));
    expect(r.answer.status).toBe(503);
    expect(r.answer.body).toEqual({ ok: false, message: 'Could not build the statistics (bad JSON).' });
  });

  it('a stale part carries its reason and time, in "unchanged" too', async () => {
    const p = { version: 'c1', data: {}, updating: false, stale: { error: 'bad JSON', since: '2026-12-18T10:00:00.000Z' } };
    expect((await route('?part=cost&version=c1', p)).answer.body).toEqual({ part: 'cost', version: 'c1', updating: false, stale: p.stale, unchanged: true });
  });

  it('an unknown part is a 400 and builds nothing', async () => {
    const r = await route('?part=everything', { version: 'x', data: {}, updating: false });
    expect(r.answer.status).toBe(400);
    expect(r.asked).toEqual([]);
  });
});
