// =============================================================
// queueBoardGate.test.ts: UXD-2B (G-10). The board row carries the live gate activity for the card's status slot:
// k.gate = { kind, state: 'running'|'queued', elapsedSec } from the machine queue's lanes (lib/pulseRuns.js
// gateLanes(), passed in as the `gateLanes` option), only on the row a gate runs or waits for.
// =============================================================
import { describe, it, expect } from 'vitest';

const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard') as {
  board: (q: unknown, o?: Record<string, unknown>) => { columns: Record<string, Array<Record<string, unknown>>> };
};

const NOW = Date.parse('2026-12-18T12:00:00Z');
const started = '2026-12-18T11:00:00Z';

const queue = {
  tasks: [
    { id: 'G-1', title: 'one', status: 'running', class: 'K', started, owned_files: ['a.js'] },
    { id: 'G-2', title: 'two', status: 'running', class: 'K', started, owned_files: ['b.js'] },
    { id: 'G-3', title: 'three', status: 'review', class: 'K', started, delivered: started, owned_files: ['c.js'] },
  ],
};

const rows = (gateLanes: unknown) => {
  const t = T.board(queue, { now: NOW, gateLanes });
  return Object.fromEntries(Object.values(t.columns).flat().map((k) => [k.id as string, k]));
};

describe('board row gate activity (UXD-2B)', () => {
  it('a running quick gate on one task: gate.kind quick and a whole elapsedSec on that row only', () => {
    const r = rows({
      enabled: true,
      lanes: [{ name: 'gates', slots: 1, holders: [{ slot: 1, kind: 'quick', track: 'G-1', ageSec: 100.4, ageMin: 2 }], waiters: [] }],
    });
    expect(r['G-1'].gate).toEqual({ kind: 'quick', state: 'running', elapsedSec: 100 });
    expect(Number.isInteger((r['G-1'].gate as { elapsedSec: number }).elapsedSec)).toBe(true);
    expect('gate' in r['G-2']).toBe(false);
    expect('gate' in r['G-3']).toBe(false);
  });

  it('a waiting gate is state queued (the card text "waits for a quick gate slot"); running wins over waiting', () => {
    const r = rows({
      enabled: true,
      lanes: [
        { name: 'gates', slots: 1, holders: [{ kind: 'full', track: 'G-3', ageSec: 30 }], waiters: [{ position: 1, kind: 'quick', track: 'G-2', waitSec: 42 }] },
        { name: 'receive', slots: 1, holders: [], waiters: [{ position: 1, kind: 'quick', track: 'G-3', waitSec: 5 }] },
      ],
    });
    expect(r['G-2'].gate).toEqual({ kind: 'quick', state: 'queued', elapsedSec: 42 });
    expect(r['G-3'].gate).toEqual({ kind: 'full', state: 'running', elapsedSec: 30 });
    expect('gate' in r['G-1']).toBe(false);
  });

  it('no field without lanes, with the queue off, or for a heavy run', () => {
    for (const gl of [null, { enabled: false, lanes: [] }, { enabled: true, lanes: [{ name: 'gates', holders: [{ kind: 'heavy', track: 'G-1', ageSec: 9 }], waiters: [] }] }]) {
      const r = rows(gl);
      for (const id of ['G-1', 'G-2', 'G-3']) expect('gate' in r[id]).toBe(false);
    }
  });
});
