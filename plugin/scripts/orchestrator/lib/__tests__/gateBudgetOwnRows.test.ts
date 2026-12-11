// =============================================================
// gateBudgetOwnRows.test.ts: GT-1b, the gate budget hardening after the GT-1 security review (L1-L3).
//
// Locks: (1) only a line with exactly the `test:changed: ` prefix is a pick, so a gated command's own output under
// another `name:` prefix cannot raise its budget; (2) the budget history is the rows gates.mjs measured itself
// (<dataFolder>/gate-budget-runs.jsonl), never test-runs.jsonl, which the gated command writes; (3) the evidence lock
// holder's age ceiling comes from the granted budget and only a pick raises it (leaseCeilingSec, raisedHolderText).
// For (2) this file holds the pure part (ownRow, ownRows); the gates.mjs wiring and its end-to-end cases wait for the
// owner's grant of lib/__tests__/gateBudget.test.ts, whose fixture must move to the own rows in the same change.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const GB = require('../gateBudget.js');

describe('(1) the pick prefix is exactly test:changed:', () => {
  it('test-changed.mjs lines are picks', () => {
    expect(GB.pickFromLine('test:changed: 12 of 640 test files (3 changed files against abc; imports; 2.2 s)')).toEqual({ full: false, picked: 12, total: 640 });
    expect(GB.pickFromLine('test:changed: FULL: package-lock.json changed (2.1 s)')).toEqual({ full: true, reason: 'package-lock.json changed' });
  });
  it('any other prefix, no prefix or an extra prefix is no pick', () => {
    for (const line of [
      'vitest: FULL: the whole suite',
      'my-test: FULL: x',
      'FULL: x',
      'FULL x',
      'evil: test:changed: FULL: x',
      'test:changed:extra: FULL: x',
      'tests: 640 of 640 test files',
      '1 of 640 test files',
      'a: b: 1 of 2 test files',
    ])
      expect(GB.pickFromLine(line), line).toBe(null);
  });
});

describe('(3) the lease ceiling follows the granted budget', () => {
  it('3 x the granted budget + 600 s; 0 without a budget', () => {
    expect(GB.leaseCeilingSec(60)).toBe(780);
    expect(GB.leaseCeilingSec(900)).toBe(3300);
    expect(GB.leaseCeilingSec(0)).toBe(0);
    expect(GB.leaseCeilingSec(null)).toBe(0);
  });
  it('raisedHolderText raises only this holder\'s own ceiling, and only up', () => {
    const mine = { pid: 7, started: '2026-12-11T10:00:00.000Z' };
    const text = `${JSON.stringify({ ...mine, kind: 'quick', beatSec: 30, staleSec: 300, ceilingSec: 3300 })}\n`;
    expect(JSON.parse(GB.raisedHolderText(text, mine, 9000))).toMatchObject({ ...mine, kind: 'quick', staleSec: 300, ceilingSec: 9000 });
    expect(GB.raisedHolderText(text, mine, 3300)).toBe(null); // not higher
    expect(GB.raisedHolderText(text, mine, 1000)).toBe(null); // never down
    expect(GB.raisedHolderText(text, { ...mine, pid: 8 }, 9000)).toBe(null); // another holder took it
    expect(GB.raisedHolderText(JSON.stringify({ ...mine, ceilingSec: 0 }), mine, 9000)).toBe(null); // no age ceiling stays so
    expect(GB.raisedHolderText('{not json', mine, 9000)).toBe(null);
  });
});

describe('(2) own rows: ownRow and ownRows', () => {
  it('a row gates.mjs writes has its mark and the shape history reads; other rows do not count', () => {
    const now = Date.now();
    const own = Array.from({ length: 10 }, () => GB.ownRow({ pick: { full: false, picked: 2, total: 9 }, runSec: 30, now: now - 3600_000 }));
    expect(own[0]).toMatchObject({ source: 'gates.mjs', mode: 'some', picked: 2, total: 9, run_s: 30 });
    const forged = Array.from({ length: 20 }, () => ({ time: new Date(now - 3600_000).toISOString(), mode: 'some', picked: 1, run_s: 5000 }));
    const hist = GB.history(GB.ownRows([...own, ...forged]), { now });
    expect(hist.perFile).toMatchObject({ sec: 15, n: 10, measured: true });
    expect(GB.ownRow({ pick: { full: true, reason: 'x' }, runSec: 99 })).toMatchObject({ source: 'gates.mjs', mode: 'full', run_s: 99 });
  });
});
