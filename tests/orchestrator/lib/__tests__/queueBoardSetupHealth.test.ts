// =============================================================
// queueBoardSetupHealth.test.ts: the board's G-11 health data (UXD-5), the builders in queue-board/data/setup.mjs:
// - withDrift(notice, drift): the update notice carries versionDrift's list as `drift` only when there is one;
// - tidyHealth(scratch, idle, io): tidy.scratch and tidy.idleAgents { bytes, size, count } only when there is something.
// The shapes are the ones board/settings.js healthLines reads. Pure: no git, no process, no files.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = () => import(path.join(ORCH, 'queue-board', 'data', 'setup.mjs'));
const MB = 1024 * 1024;
const sizeText = (b: number, capped = false) => `${Math.round(b / MB)} MB${capped ? '+' : ''}`;

describe('withDrift (UXD-5 G-11)', () => {
  const notice = { installed: '0.31.0', newVersion: null, setup: 'run', setupVersion: null };

  it('no drift keeps the notice as it was, and null stays null', async () => {
    const { withDrift } = await load();
    expect(withDrift(notice, [])).toBe(notice);
    expect(withDrift(null, [])).toBeNull();
    expect(withDrift(null, undefined)).toBeNull();
  });

  it('a drift is added to the notice, or stands alone when there is no notice', async () => {
    const { withDrift } = await load();
    const drift = [
      { kind: 'restart', running: '0.31.0', installed: '0.32.0' },
      { kind: 'repo', installed: '0.32.0', repo: '0.33.0' },
    ];
    expect(withDrift(notice, drift)).toEqual({ ...notice, drift });
    expect(withDrift(null, drift)).toEqual({ drift });
  });

  it('an entry of an unknown kind is left out', async () => {
    const { withDrift } = await load();
    expect(withDrift(null, [{ kind: 'other' }, null])).toBeNull();
  });
});

describe('tidyHealth (UXD-5 G-11)', () => {
  it('nothing to remove gives no fields', async () => {
    const { tidyHealth } = await load();
    expect(tidyHealth([], [], { sizeText })).toEqual({});
    expect(tidyHealth([], [{ path: 'a', removable: false }], { sizeText, sizeOf: () => ({ bytes: 500 * MB, capped: false }) })).toEqual({});
  });

  it('old scratch sums its entries with size and count', async () => {
    const { tidyHealth } = await load();
    const r = tidyHealth([{ bytes: 100 * MB, capped: false }, { bytes: 50 * MB, capped: true }], [], { sizeText });
    expect(r).toEqual({ scratch: { bytes: 150 * MB, size: '150 MB+', count: 2 } });
  });

  it('idle agent worktrees count only the removable ones, sized through sizeOf', async () => {
    const { tidyHealth } = await load();
    const seen: string[] = [];
    const sizeOf = (p: string) => {
      seen.push(p);
      return { bytes: 200 * MB, capped: false };
    };
    const r = tidyHealth([], [{ path: 'w1', removable: true }, { path: 'w2', removable: false, reason: 'changed' }], { sizeText, sizeOf });
    expect(r).toEqual({ idleAgents: { bytes: 200 * MB, size: '200 MB', count: 1 } });
    expect(seen).toEqual(['w1']);
  });

  it('the shapes give the board its lines (board/settings.js healthLines contract)', async () => {
    const { tidyHealth } = await load();
    const r = tidyHealth([{ bytes: 300 * MB }], [{ path: 'w', removable: true }], { sizeText, sizeOf: () => ({ bytes: 120 * MB }) });
    for (const k of ['scratch', 'idleAgents']) {
      expect(Number.isFinite(r[k].bytes)).toBe(true);
      expect(typeof r[k].size).toBe('string');
      expect(r[k].count).toBe(1);
    }
  });
});
