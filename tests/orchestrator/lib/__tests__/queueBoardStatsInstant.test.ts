// =============================================================
// queueBoardStatsInstant.test.ts: the Statistics view in parts (STATS-INSTANT-1, queue-board/data/statistics.mjs
// statPart and statisticsPart, queue-board/api/views.mjs ?part=):
//   - each part carries exactly its panel's fields, never another tab's,
//   - the first ask builds in the background and answers when the part's steps have run,
//   - after an input change a part answers at once from the last result ("updating") and the fresh one follows,
//   - a write that leaves queue.json's content as it was starts no rebuild,
//   - a reset (demo mode) drops a build that still runs,
//   - the route answers a part with its own version and "unchanged".
// The real builder on a temporary data folder; no server and no process is started.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, appendFileSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  statPart,
  statisticsData,
  STAT_PARTS,
  STAT_PART_NEEDS,
  STAT_STEPS,
} from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';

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
  const ctx = {
    ROOT: dir,
    MAIN_TREE: dir,
    FOLDER: dir,
    REAL: { FOLDER: dir },
    FILE: file,
    PLAN_FILE: join(dir, 'plans.json'),
    TIME_LOG: join(dir, 'times.jsonl'),
    revertedNow: () => new Set(),
    STAT_REFRESH_GAP_MS: gap,
  };
  return { st: statisticsData(ctx), file };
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
});

describe('GET /api/statistics?part=', () => {
  const route = async (query: string, part: { version: string; data: unknown; updating: boolean }) => {
    const views = await import('../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs');
    let answer: { status: number; body: any } | null = null;
    const asked: unknown[] = [];
    const ctx = {
      json: (_res: unknown, status: number, body: unknown) => (answer = { status, body }),
      statisticsPart: async (days: number, name: string) => {
        asked.push([days, name]);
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

  it('an unknown part is a 400 and builds nothing', async () => {
    const r = await route('?part=everything', { version: 'x', data: {}, updating: false });
    expect(r.answer.status).toBe(400);
    expect(r.asked).toEqual([]);
  });
});
