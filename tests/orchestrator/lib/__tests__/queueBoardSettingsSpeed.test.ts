/**
 * @vitest-environment jsdom
 */
// BOARD-SETTINGS-SPEED-2 (owner 19.12: "Fetch settings tar lang tid"): measured on this repo's queue, every part of GET
// /api/settings took under 20 ms except the statistics model (4.5 s cold), which the first answer built only for today's
// usage and the model in the last tracks. Now the first answer says `stats: { pending: true }`, GET
// /api/settings?part=stats sends those two figures alone, and the board fills them in after the rows (getStatsLater,
// the getTidyLater pattern). An unknown part is a 400 naming the known ones; a failing part shows its error where the
// figures go and leaves the rest of the panel usable; a newer load always wins over a pending part.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountBoard, resetBoardWindow } from './boardClient';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, SETTINGS_PARTS } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
  board: (queue: unknown, option?: unknown) => any;
  settings: (queue: unknown, option?: unknown) => any[];
};
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

describe('GET /api/settings: the statistics after the rows (server)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'settings-speed-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function routes(o: { statistics?: () => any; statisticsPart?: (...a: unknown[]) => any } = {}) {
    const calls: string[] = [];
    const setupStats: unknown[] = [];
    const ctx: Record<string, unknown> = {
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: (_q: unknown, stat: unknown) => {
        setupStats.push(stat);
        return { rules: [] };
      },
      statistics: () => {
        calls.push('statistics');
        return (o.statistics ?? (() => ({ data: { keyFigures: { usageToday: 1.25 }, models: [{ model: 'opus', count: 3 }] } })))();
      },
      tidySummary: () => ({ worktrees: 0, branches: 0, size: '0 B', command: 'ravenseat tidy' }),
    };
    if (o.statisticsPart)
      ctx.statisticsPart = (...a: unknown[]) => {
        calls.push('statisticsPart');
        return o.statisticsPart!(...a);
      };
    const r = settingRoutes(ctx);
    return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), calls, setupStats };
  }

  it('the first answer builds no statistics: stats pending, usageToday null, Setup without the models', () => {
    seedQueue(folder);
    const r = routes({ statistics: () => { throw new Error('the first answer must not build the statistics'); } });
    const full = r.get();
    expect(full.status).toBe(200);
    expect(full.body.stats).toEqual({ pending: true });
    expect(full.body.usageToday).toBeNull();
    expect(full.body.registry.categories.length).toBeGreaterThan(0);
    expect(r.calls).toEqual([]);
    expect(r.setupStats).toEqual([{}]);
  });

  it('?part=stats sends today\'s usage and the models alone, after the background build', async () => {
    const r = routes({ statisticsPart: async () => ({ data: {} }) });
    expect(await r.get('?part=stats')).toEqual({
      status: 200,
      body: { ok: true, usageToday: 1.25, models: [{ model: 'opus', count: 3 }] },
    });
    expect(r.calls).toEqual(['statisticsPart', 'statistics']);
  });

  it('?part=stats that fails answers 503 with its reason', async () => {
    const r = routes({ statistics: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
    expect(await r.get('?part=stats')).toEqual({ status: 503, body: { ok: false, message: 'Could not read the statistics (EACCES).' } });
  });

  it('an unknown ?part= is a 400 that names the known parts', () => {
    seedQueue(folder);
    const r = routes();
    const a = r.get('?part=nope');
    expect(a.status).toBe(400);
    expect(a.body.ok).toBe(false);
    for (const p of SETTINGS_PARTS) expect(a.body.message).toContain(p);
    expect(SETTINGS_PARTS).toEqual(['tidy', 'stats']);
    expect(r.calls).toEqual([]);
  });

  it('a setting saved while the stats part is pending shows on the next load', async () => {
    const r = routes();
    seedQueue(folder, { extra: { checksPanel: { mode: 'off' } } });
    expect(r.get().body.checksPanel).toBe(false);
    seedQueue(folder, { extra: { checksPanel: { mode: 'on' } } }); // saved meanwhile
    await r.get('?part=stats');
    expect(r.get().body.checksPanel).toBe(true);
  });
});

// ---- The board: the rows first, the two figures filled in place ----

const queue = { created: new Date(Date.now() - 86_400_000).toISOString(), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
const config = KK.merge(KK.STANDARD, { mode: 'full' });

function answer() {
  return {
    ok: true,
    mode: 'full',
    field: T.settings(queue, { migrations: false, mode: 'full' }),
    registry: {
      ...SV.settingsView({ config, queue, migrations: false, publicOnly: true }),
      internal: SV.settingsView({ config, queue, migrations: false, rows: R.SETTINGS.filter((r: { key: string }) => !R.isPublic(r.key)) }).categories.flatMap(
        (c: { rows: unknown[] }) => c.rows,
      ),
    },
    guidance: 'guided',
    checksPanel: true,
    usageToday: null,
    stats: { pending: true },
    night: { active: false },
    setup: { rules: [], rulesSource: 'docs/orchestration.md' },
    tidy: { pending: true, command: 'ravenseat tidy' },
    helpers: [],
    autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
  };
}

describe('Settings fills in the statistics after the rows (board)', () => {
  const calls: string[] = [];
  /** The pending ?part=stats answers, resolved by the tests. */
  const waiting: { resolve: (v: any) => void }[] = [];

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before: () => {
        const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
        (window as any).fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/settings')) {
            calls.push(filePath);
            if (filePath.includes('part=stats')) return new Promise((resolve) => waiting.push({ resolve }));
            if (filePath.includes('part=tidy')) return { ok: true, status: 200, json: async () => ({ ok: true, tidy: { worktrees: 0, branches: 0, command: 'ravenseat tidy' } }) };
            return { ok: true, status: 200, json: async () => answer() };
          }
          if (filePath.startsWith('/api/state'))
            return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  const usage = () => document.querySelector('[data-part="usage-today"]')?.textContent;
  const setupText = () => document.querySelector('[data-part="setup"]')?.textContent ?? '';
  const reopen = async () => {
    const gear = document.getElementById('settings') as HTMLButtonElement;
    if (document.querySelector('[data-part="setup"]')) gear.click(); // closes
    gear.click();
    await flush();
  };

  it('the rows show at once with "loading", then today\'s usage and the models fill in', async () => {
    await reopen();
    expect(calls[0]).toBe('/api/settings');
    expect(calls).toContain('/api/settings?part=stats');
    expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
    expect(usage()).toBe('used today: loading …');
    expect(setupText()).toContain('Model in the last tracks');
    expect(setupText()).toContain('loading …');
    waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 2.5, models: [{ model: 'opus', count: 4 }] }) });
    await flush();
    expect(usage()).toMatch(/^used today: .*2\.5/);
    expect(setupText()).toContain('opus (4)');
  });

  it('a failing ?part=stats shows its error in both places; the rest of the panel stays usable', async () => {
    await reopen();
    waiting.shift()!.resolve({ ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the statistics (EACCES).' }) });
    await flush();
    expect(usage()).toMatch(/^used today: could not read it \(.*EACCES/);
    expect(setupText()).toMatch(/could not read it \(.*EACCES/);
    expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
    expect((document.getElementById('g-maxConcurrent') as HTMLInputElement | null)?.disabled ?? false).toBe(false);
  });

  it('a part that comes after a reload is left alone: the newer load wins', async () => {
    await reopen();
    const old = waiting.shift()!;
    await reopen();
    old.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 99, models: [{ model: 'stale', count: 1 }] }) });
    await flush();
    expect(usage()).toBe('used today: loading …');
    expect(setupText()).not.toContain('stale');
    waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 3, models: [] }) });
    await flush();
    expect(usage()).toMatch(/^used today: .*3/);
    expect(setupText()).toContain('not logged yet');
  });
});
