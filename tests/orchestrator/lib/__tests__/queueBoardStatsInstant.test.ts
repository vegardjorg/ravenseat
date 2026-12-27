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
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, appendFileSync, utimesSync } from 'fs';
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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WRITE_INTERVAL_MS } = require('../../../../plugin/scripts/orchestrator/lib/rateLimits.js') as { WRITE_INTERVAL_MS: number };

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

// CODEX-COMPACT-1: a client that leads without a status line has its quota in the tile, from lib/clientQuota.js.
describe('the quota of a leading client without a status line', () => {
  const HOUR = 3_600_000;
  type Quota = { windows: { minutes: number; used: number; resetsAt: number | null }[]; measured: number | null; state: string };
  const reading = (used: number): Quota => ({
    state: 'ok',
    measured: Date.now() - 60_000,
    windows: [
      { minutes: 300, used, resetsAt: Date.now() + 2 * HOUR },
      { minutes: 10_080, used: 40, resetsAt: Date.now() + 90 * HOUR },
    ],
  });
  /** A builder on a project led by `host`, as takeover records it; `quotaOf` counts what it is asked. */
  function led(host: string, quotaOf: (id: string) => Promise<Quota>, extra: object = {}) {
    const { file } = build();
    writeFileSync(join(dirname(file), 'orchestrator.json'), JSON.stringify({ host }));
    const asked: string[] = [];
    const st = statisticsData({ ...ctxOf(file), QUOTA_OF: (id: string) => (asked.push(id), quotaOf(id)), ...extra });
    return { st, asked, file };
  }
  const topOf = async (st: any) => (await st.statisticsPart(14, 'summary')).data.sections.top;

  it('Codex leads: both windows are in the first answer, in the worker and on this thread', async () => {
    for (const STAT_WORKER of [false, undefined]) {
      const { st, asked } = led('codex', async () => reading(62), { STAT_WORKER });
      const top = await topOf(st);
      expect(top.fiveHour).toMatchObject({ state: 'ok', used_pct: 62 });
      expect(top.quota).toMatchObject({ used_pct: 40 });
      expect(asked).toEqual(['codex']);
      // Asked once, and nothing is built again while the reading holds.
      expect(st.statisticsPart(14, 'summary').updating).toBe(false);
      expect(asked).toEqual(['codex']);
      st.resetStatistics();
    }
  });

  it("the real reader: Codex's own session file gives the figure", async () => {
    const { st, file } = led('codex', async () => reading(1), { QUOTA_OF: undefined });
    const home = join(dirname(file), 'codex-home');
    const day = join(home, 'sessions', '2026', '12', '27');
    mkdirSync(day, { recursive: true });
    const rate_limits = { limit_id: 'codex', primary: { used_percent: 55, window_minutes: 300, resets_at: Math.round((Date.now() + HOUR) / 1000) }, secondary: null };
    writeFileSync(join(day, 'rollout-a.jsonl'), `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits } })}\n`);
    const before = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    try {
      const top = await topOf(st);
      expect(top.fiveHour).toMatchObject({ state: 'ok', used_pct: 55 });
      expect(top.quota).toBeNull(); // no weekly window in that row
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = before;
      st.resetStatistics();
    }
  });

  it('a slow reader (Antigravity) holds nothing back: the tile gets the quota when it comes', async () => {
    let give: (q: Quota) => void = () => {};
    const { st } = led('antigravity', () => new Promise<Quota>((r) => (give = r)), { STAT_WORKER: false });
    expect((await topOf(st)).quota).toBeNull();
    give(reading(30));
    await new Promise((r) => setImmediate(r));
    expect(st.statisticsPart(14, 'summary').updating).toBe(true);
    await st.statisticsSettled();
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 30 });
  });

  it('a reader that fails or has nothing: no quota, so the tile keeps the text it has today', async () => {
    const none: Quota = { windows: [], measured: null, state: 'unknown' };
    for (const quotaOf of [() => Promise.reject(new Error('unreadable')), () => { throw new Error('unreadable'); }, async () => none]) {
      const top = await topOf(led('codex', quotaOf as () => Promise<Quota>, { STAT_WORKER: false }).st);
      expect(top.quota).toBeNull();
      expect(top.fiveHour).toEqual({ state: 'empty', line: null });
    }
  });

  /** A reader answered by hand, and a clock moved by hand: `give[n]` answers ask number n. */
  function byHand(host: string) {
    const give: ((q: Quota) => void)[] = [];
    const clock = { now: Date.now() };
    const l = led(host, () => new Promise<Quota>((r) => give.push(r)), { STAT_WORKER: false, QUOTA_NOW: () => clock.now });
    /** Answers ask number n, and waits for the build that takes it in. */
    const answer = async (n: number, used: number) => {
      give[n](reading(used));
      await new Promise((r) => setImmediate(r));
      l.st.statisticsPart(14, 'summary');
      await l.st.statisticsSettled();
    };
    return { ...l, clock, answer };
  }

  it('asked again only when the interval has passed, and the last reading stays while the new one is on its way', async () => {
    const { st, asked, clock, answer } = byHand('codex');
    await topOf(st);
    await answer(0, 62);
    clock.now += WRITE_INTERVAL_MS - 1;
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 62 });
    expect(asked).toEqual(['codex']);
    clock.now += 1;
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 62 });
    expect(asked).toEqual(['codex', 'codex']);
    // Still on its way an interval later: not asked a third time.
    clock.now += WRITE_INTERVAL_MS;
    expect(st.statisticsPart(14, 'summary')).toMatchObject({ updating: false });
    expect(asked).toHaveLength(2);
    await answer(1, 70);
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 70 });
  });

  it('another client takes over: it is asked at once, the old figure goes, and a late answer of the old one is not used', async () => {
    const { st, asked, clock, answer, file } = byHand('codex');
    await topOf(st);
    await answer(0, 62);
    clock.now += WRITE_INTERVAL_MS;
    await topOf(st); // Codex is asked again, and has not answered when Antigravity takes over
    writeFileSync(join(dirname(file), 'orchestrator.json'), JSON.stringify({ host: 'antigravity' }));
    st.statisticsPart(14, 'summary');
    await st.statisticsSettled();
    expect(asked).toEqual(['codex', 'codex', 'antigravity']);
    expect((await topOf(st)).quota).toBeNull();
    await answer(1, 70);
    expect((await topOf(st)).quota).toBeNull();
    await answer(2, 30);
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 30 });
  });

  it('Claude Code leads: its status line is the reading, and no other reader is asked', async () => {
    const { st, asked, file } = led('claude', async () => reading(62), { STAT_WORKER: false });
    const at = Date.now();
    writeFileSync(join(dirname(file), 'rate-limits.json'), JSON.stringify({ time: new Date(at).toISOString(), client: 'claude', five_hour: { used_percentage: 7, resets_at: (at + HOUR) / 1000 } }));
    expect((await topOf(st)).fiveHour).toMatchObject({ used_pct: 7 });
    expect(asked).toEqual([]);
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
