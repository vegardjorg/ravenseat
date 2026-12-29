// BOARD-SETTINGS-SPEED-2 (owner 19.12: "Fetch settings tar lang tid"): measured on this repo's queue, every part of GET
// /api/settings took under 20 ms except the statistics model (4.5 s cold), which the first answer built only for today's
// usage and the model in the last tracks. Now the first answer says `stats: { pending: true }` and GET
// /api/settings?part=stats sends those two figures alone (board/settings.js getStatsLater fills them in). This file: the
// ?part= routes, which read no queue file. The first answer is in queueBoardLimitBelow.test.ts and the board's fill-in in queueBoardDecideRefresh.test.ts
// (they need a seeded queue and the jsdom window).
import { describe, it, expect } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, SETTINGS_PARTS } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js') as { dayFor: (iso: string) => string };

/** getSettings with a fake context: `statistics` and `statisticsPart` as given, the calls recorded in order. */
function routes(o: { statistics?: () => any; statisticsPart?: (...a: unknown[]) => any } = {}) {
  const calls: string[] = [];
  const ctx: Record<string, unknown> = {
    FILE: 'no-queue-file-is-read-for-a-part.json',
    CONFIG: {},
    MAIN_TREE: '.',
    json: (_res: unknown, status: number, body: any) => ({ status, body }),
    setup: () => ({ rules: [] }),
    statistics: () => {
      calls.push('statistics');
      return (o.statistics ?? (() => ({ data: { keyFigures: { usageToday: 1.25 }, models: [{ model: 'opus', count: 3 }] } })))();
    },
    tidySummary: () => ({}),
  };
  if (o.statisticsPart)
    ctx.statisticsPart = (...a: unknown[]) => {
      calls.push('statisticsPart');
      return o.statisticsPart!(...a);
    };
  const r = settingRoutes(ctx);
  return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), calls };
}

describe('POST /api/limit asks for the usage only for the daily budget, and never builds the statistics', () => {
  /** limit() with a fake context: what was read, and the usage the guard rules got. */
  const limit = async (name: string, last: unknown) => {
    const calls: string[] = [];
    const ctx = {
      guard: (_queue: unknown, _what: unknown, given: { usageToday?: number }) => (calls.push(`usage ${given.usageToday ?? 'none'}`), { info: [] }),
      statistics: () => (calls.push('statistics'), { data: { keyFigures: { usageToday: 1 } } }),
      statisticsLast: () => (calls.push('statisticsLast'), last),
    };
    const c = { info: [], queueNow: () => ({ tasks: [], limits: {} }), no: (message: string) => ({ message }), run: async (args: string[]) => (calls.push(args.join(' ')), { status: 200, answer: { ok: true } }) };
    await settingRoutes(ctx).limit({ name, val: '3' }, c);
    return calls;
  };
  const built = (daysAgo: number) => ({ data: { keyFigures: { usageToday: 7 }, costPerDay: [{ day: TK.dayFor(new Date(Date.now() - daysAgo * 36 * 3_600_000).toISOString()), usd: 7 }] } });

  it.each(['maxConcurrent', 'nightRun', 'maxPerDomain'])('%s reads neither', async (name) => {
    expect(await limit(name, built(0))).toEqual(['usage none', `limit ${name} 3`]);
  });

  it('dailyBudget takes the last answer; none yet, or one from another day, is no usage', async () => {
    expect(await limit('dailyBudget', built(0))).toEqual(['statisticsLast', 'usage 7', 'limit dailyBudget 3']);
    expect(await limit('dailyBudget', built(1))).toEqual(['statisticsLast', 'usage none', 'limit dailyBudget 3']);
    expect(await limit('dailyBudget', null)).toEqual(['statisticsLast', 'usage none', 'limit dailyBudget 3']);
  });
});

describe('GET /api/settings?part=stats and unknown parts (BOARD-SETTINGS-SPEED-2)', () => {
  it("?part=stats sends today's usage and the models alone, after the background build", async () => {
    const r = routes({ statisticsPart: async () => ({ data: {} }) });
    expect(await r.get('?part=stats')).toEqual({ status: 200, body: { ok: true, usageToday: 1.25, models: [{ model: 'opus', count: 3 }] } });
    // The worker's build first (the server keeps answering), then the whole model from its cache.
    expect(r.calls).toEqual(['statisticsPart', 'statistics']);
  });

  it('?part=stats uses cost part alone when it already carries keyFigures and models (no synchronous fallback)', async () => {
    const r = routes({
      statisticsPart: async (_days: unknown, part: unknown) => {
        expect(part).toBe('cost');
        return { data: { keyFigures: { usageToday: 2.5 }, models: [{ model: 'sonnet', count: 4 }] } };
      },
    });
    expect(await r.get('?part=stats')).toEqual({
      status: 200,
      body: { ok: true, usageToday: 2.5, models: [{ model: 'sonnet', count: 4 }] },
    });
    expect(r.calls).toEqual(['statisticsPart']);
  });

  // SETTINGS-STATS-WAIT-1: an older part is sent at once with its mark; the synchronous build never runs beside it.
  const dayOf = (ms: number) => TK.dayFor(new Date(ms).toISOString());
  const costPart = (day: string | null, mark: object) => ({
    data: { keyFigures: { usageToday: 9.99 }, models: [{ model: 'old', count: 1 }], ...(day ? { costPerDay: [{ day: '2020-01-01', usd: 1 }, { day, usd: 9.99 }] } : {}) },
    ...mark,
  });
  const STALE = { error: 'worker stopped', since: '2026-12-20T10:00:00Z' };

  it('while the statistics rebuild: the last figures at once, marked updating, and no synchronous build', async () => {
    const r = routes({ statisticsPart: () => costPart(dayOf(Date.now()), { updating: true }) });
    expect((await r.get('?part=stats')).body).toEqual({ ok: true, usageToday: 9.99, models: [{ model: 'old', count: 1 }], updating: true });
    expect(r.calls).toEqual(['statisticsPart']);
  });

  it('a part kept after a failed build: the last figures with the reason, and no synchronous build', async () => {
    const r = routes({ statisticsPart: () => costPart(dayOf(Date.now()), { updating: false, stale: STALE }) });
    expect((await r.get('?part=stats')).body).toEqual({ ok: true, usageToday: 9.99, models: [{ model: 'old', count: 1 }], stale: STALE });
    expect(r.calls).toEqual(['statisticsPart']);
  });

  it('figures from another day, or of an unknown day, are never sent as used today; the models stay', async () => {
    const yesterday = dayOf(Date.now() - 36 * 3_600_000);
    for (const day of [yesterday, null])
      for (const mark of [{ updating: true }, { updating: false, stale: STALE }]) {
        const r = routes({ statisticsPart: () => costPart(day, mark) });
        expect((await r.get('?part=stats')).body, `${day} ${JSON.stringify(mark)}`).toMatchObject({ ok: true, usageToday: null, models: [{ model: 'old', count: 1 }] });
        expect(r.calls).toEqual(['statisticsPart']);
      }
  });

  it('a failed background build with no last figures answers 503 with its reason, and no synchronous build', async () => {
    const r = routes({ statisticsPart: async () => { throw new Error('worker stopped'); } });
    expect(await r.get('?part=stats')).toEqual({ status: 503, body: { ok: false, message: 'Could not read the statistics (worker stopped).' } });
    expect(r.calls).toEqual(['statisticsPart']);
  });

  it('nothing built yet: the answer waits for the background build', async () => {
    let built = (_v: unknown) => {};
    const r = routes({ statisticsPart: () => new Promise((resolve) => { built = resolve; }) });
    let landed = false;
    const answer = Promise.resolve(r.get('?part=stats')).then((a: any) => { landed = true; return a; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(landed).toBe(false);
    built(costPart(dayOf(Date.now()), { updating: false }));
    expect((await answer).body).toEqual({ ok: true, usageToday: 9.99, models: [{ model: 'old', count: 1 }] });
    expect(r.calls).toEqual(['statisticsPart']);
  });

  it('?part=stats that fails answers 503 with its reason', async () => {
    const r = routes({ statistics: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
    expect(await r.get('?part=stats')).toEqual({ status: 503, body: { ok: false, message: 'Could not read the statistics (EACCES).' } });
  });

  it('missing figures come as null, never as a made-up 0', async () => {
    const r = routes({ statistics: () => ({ data: { keyFigures: {} } }) });
    expect((await r.get('?part=stats')).body).toEqual({ ok: true, usageToday: null, models: null });
  });

  it('an unknown ?part= is a 400 that names the known parts, and builds nothing', () => {
    const r = routes();
    const a = r.get('?part=nope');
    expect(a.status).toBe(400);
    expect(a.body.ok).toBe(false);
    expect(SETTINGS_PARTS).toEqual(['tidy', 'stats', 'clients']);
    for (const p of SETTINGS_PARTS) expect(a.body.message).toContain(p);
    expect(r.calls).toEqual([]);
  });
});
