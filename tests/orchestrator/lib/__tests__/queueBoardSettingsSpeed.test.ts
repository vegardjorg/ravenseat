// BOARD-SETTINGS-SPEED-2 (owner 19.12: "Fetch settings tar lang tid"): measured on this repo's queue, every part of GET
// /api/settings took under 20 ms except the statistics model (4.5 s cold), which the first answer built only for today's
// usage and the model in the last tracks. Now the first answer says `stats: { pending: true }` and GET
// /api/settings?part=stats sends those two figures alone (board/settings.js getStatsLater fills them in). This file: the
// ?part= routes, which read no queue file. The first answer and the board's fill-in are in queueBoardLimitBelow.test.ts
// (they need a seeded queue and the jsdom window).
import { describe, it, expect } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, SETTINGS_PARTS } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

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

  it('a cost part that is being updated or stale is not today\'s figure: statistics() answers (WEEKEND-REVIEW-1)', async () => {
    const data = { keyFigures: { usageToday: 9.99 }, models: [{ model: 'old', count: 1 }] };
    for (const mark of [{ updating: true }, { updating: false, stale: { error: 'worker stopped', since: '2026-12-20T10:00:00Z' } }]) {
      const r = routes({ statisticsPart: async () => ({ data, ...mark }) });
      expect((await r.get('?part=stats')).body, JSON.stringify(mark)).toEqual({ ok: true, usageToday: 1.25, models: [{ model: 'opus', count: 3 }] });
      expect(r.calls).toEqual(['statisticsPart', 'statistics']);
    }
  });

  it('a failed background build still answers: statistics() builds it here', async () => {
    const r = routes({ statisticsPart: async () => { throw new Error('worker stopped'); } });
    expect((await r.get('?part=stats')).body).toEqual({ ok: true, usageToday: 1.25, models: [{ model: 'opus', count: 3 }] });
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
    expect(SETTINGS_PARTS).toEqual(['tidy', 'stats']);
    for (const p of SETTINGS_PARTS) expect(a.body.message).toContain(p);
    expect(r.calls).toEqual([]);
  });
});
