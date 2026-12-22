// =============================================================
// batchFast.test.ts: BATCH-FAST-1 (owner 22.12: tests at merge must go fast). The pure rules of a merge --batch that lands
// on the green quick gates its tasks already have: which gate set runs when one must, how the single merge's own reuse
// rule is read, which tasks of the chain it covers, the cost and the closing line. The command itself, with the real
// merge-track.mjs and push-check.mjs, is in batchQuick.test.ts (its last block).
// =============================================================

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const sha = (c: string) => c.repeat(40);

describe('BATCH-FAST-1: the pure rules', () => {
  it('AC1: gateKindFor never asks for the full gate for U, K and D tasks, and knows no push setting', () => {
    const k = BM.gateKindFor([{ id: 'A', class: 'U' }, { id: 'B', class: 'K' }, { id: 'C', class: 'D' }]);
    expect(k).toMatchObject({ kind: 'quick', cls: 'D' });
    expect(k.why).toContain('the full run before push stays');
  });

  it('AC4: gateKindFor: a raised path runs the D+ list, class D+, a migration and an unknown class the full gate', () => {
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }, { id: 'B', class: 'D', raised: 'x/y.js (x/)' }])).toMatchObject({ kind: 'quick', cls: 'D+' });
    expect(BM.gateKindFor([{ id: 'A', class: 'D+' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', migr_block: 'M3600' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', raised: 'x (x)' }, { id: 'B', class: null }]).kind).toBe('full');
    expect(BM.gateKindFor([]).kind).toBe('full');
  });

  it('reuseVerdict: only a REUSED line for exactly the tip, from a merge that finished, is a pass', () => {
    const tip = sha('a');
    expect(BM.reuseVerdict({ code: 0, out: `x\nREUSED TIP EVIDENCE ${tip} | clean merge (3 ms)\n` }, tip)).toEqual({ ok: true, layer: 'reuseTip', why: 'clean merge (3 ms)' });
    expect(BM.reuseVerdict({ code: 0, out: `REUSED RECEIVE EVIDENCE ${tip} | same tree` }, tip)).toMatchObject({ ok: true, layer: 'reuseReceive' });
    // A green gate on an older tip, a merge that stopped, and no line at all.
    expect(BM.reuseVerdict({ code: 0, out: `REUSED TIP EVIDENCE ${sha('b')} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 1, out: `REUSED TIP EVIDENCE ${tip} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: null, out: '' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: 'merged' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: `GATE SCOPE base-delta ${tip} ${sha('c')} | the base moved and 1 file(s) changed on both sides` }, tip))
      .toEqual({ ok: false, why: 'the base moved and 1 file(s) changed on both sides' });
  });

  it('chainReuse: each task is asked on the chain before it; one whose gate is missing or older is never a pass and is not asked', () => {
    const base = sha('0');
    const chain = [{ id: 'A', tip: sha('a'), commit: sha('1'), gate: 'green' }, { id: 'B', tip: sha('b'), commit: sha('2'), gate: 'green' }];
    const asked: string[] = [];
    const yes = (prev: string, c: { id: string }) => { asked.push(`${c.id} on ${prev.slice(0, 1)}`); return { ok: true, layer: 'reuseTip', why: 'ok' }; };
    expect(BM.chainReuse({ base, chain, reuse: yes })).toMatchObject({ all: true, missed: [], reused: [{ id: 'A' }, { id: 'B' }] });
    expect(asked).toEqual(['A on 0', 'B on 1']);
    for (const gate of ['missing', 'stale', 'deferred', 'timeout', undefined]) {
      asked.length = 0;
      const r = BM.chainReuse({ base, chain: [{ ...chain[0], gate }, chain[1]], reuse: yes });
      expect(r.all, String(gate)).toBe(false);
      expect(r.why).toContain('A: no green quick gate on its tip to reuse');
      expect(r.missed).toEqual(['A']);
      expect(asked).toEqual(['B on 1']);
    }
    expect(BM.chainReuse({ base, chain: [{ ...chain[0], wired: ['w1'] }], reuse: yes }).all).toBe(false);
    expect(BM.chainReuse({ base, chain, reuse: () => null }).all).toBe(false);
    expect(BM.chainReuse({ base, chain: [], reuse: yes }).all).toBe(false);
  });

  it('AC6: gateUsedText names the gate, how long and why; an older state still reads', () => {
    expect(BM.gateUsedText({ gate_runs: 0, gate_kind: 'reused', gate_sec: 4, gate_why: 'all green' })).toBe("no new gate run (reused the tasks' green quick gates) in 4 s: all green");
    expect(BM.gateUsedText({ gate_runs: 1, gate_kind: 'quick', gate_sec: 300, gate_why: 'B: shared' })).toBe('1 quick gate run(s) in 5.0 min: B: shared');
    expect(BM.gateUsedText({ gate_runs: 2 })).toBe('2 full gate run(s)');
  });

  it('batchCost: a batch with a quick gate never costs more than one at a time, so it pays', () => {
    expect(BM.batchCost({ shares: [0.1, 0.1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 120, batch: 120, pays: true });
    expect(BM.batchCost({ shares: [1, 1, 1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 1800, batch: 600, pays: true });
    expect(BM.batchCost({ shares: [1, 1], Q: null, F: null, kind: 'quick' }).pays).toBe(true);
  });
});
