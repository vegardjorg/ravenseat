// =============================================================
// hfBatchEntry.test.ts: HF-1 (BM-AUDIT-3 parts 1+2), the batch entry.
//
// Locks: (1) the gate setup hash is kept per gate list: a quick (or delta) entry is voided only by a change to the quick
// commands, a full entry only by a change to the full commands; an entry written with the old v1 hash (both lists in one
// hash) is still read while the setup is the same; (2) a task whose green evidence is on its exact tip under an older
// setup hash enters a batch ('stale', the batch's full gate is the verdict), at most mergeBatch.maxStale (default 4) per
// batch; a proven red gate (current or older setup) still refuses.
// =============================================================
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const A = 'a'.repeat(40);
const quick = ['npm run lint', 'npm run test:changed -- --gate'];
const full = ['npm run lint', 'node scripts/test-phases.mjs'];
const e = (x: Record<string, unknown> = {}) =>
  GE.entry({ kind: 'quick', sha: A, clean: true, exit: 0, gates: quick, time: 't1', ...x });
/** The hash as main wrote it before HF-1 (v1: both lists in one hash). */
const v1 = (g: { quick?: string[]; full?: string[] }) =>
  crypto.createHash('sha256').update(JSON.stringify({ v: 1, quick: g.quick ?? [], full: g.full ?? [] })).digest('hex');

describe('HF-1 part 1: the setup hash per gate list', () => {
  const now = GE.setupHash({ quick, full });
  const fullChanged = GE.setupHash({ quick, full: [...full, 'npm run redteam'] });
  const quickChanged = GE.setupHash({ quick: [...quick, 'npm run typecheck'], full });

  it('a quick entry is voided only by a quick change', () => {
    const list = [e({ setupHash: now })];
    expect(GE.verdict(list, { sha: A, commands: quick, setupHash: fullChanged, legacy: false })).toBe('green');
    expect(GE.verdict(list, { sha: A, commands: quick, setupHash: quickChanged, legacy: false })).toBe('missing');
  });

  it('a delta entry follows the quick list too', () => {
    const d = GE.entry({ kind: 'delta', sha: A, base: 'b'.repeat(40), clean: true, cleanAfter: true, exit: 0, gates: quick, setupHash: now });
    expect(GE.trusted(d, { setupHash: fullChanged, legacy: false })).toBe(true);
    expect(GE.trusted(d, { setupHash: quickChanged, legacy: false })).toBe(false);
  });

  it('a full entry is voided only by a full change', () => {
    const list = [e({ kind: 'full', gates: full, setupHash: now })];
    expect(GE.verdict(list, { sha: A, kinds: ['full'], commands: full, setupHash: quickChanged, legacy: false })).toBe('green');
    expect(GE.verdict(list, { sha: A, kinds: ['full'], commands: full, setupHash: fullChanged, legacy: false })).toBe('missing');
  });

  it('an entry with the old v1 hash is still read while the setup is the same', () => {
    const old = { ...e(), setup_hash: v1({ quick, full }) };
    expect(GE.verdict([old], { sha: A, commands: quick, setupHash: now, legacy: false })).toBe('green');
    expect(GE.verdict([old], { sha: A, commands: quick, setupHash: fullChanged, legacy: false })).toBe('missing');
  });

  it('the hash starts with the v1 hash (question ids that take its first 8 characters stay the same)', () => {
    expect(now.slice(0, 64)).toBe(v1({ quick, full }));
    expect(GE.setupHash({ quick: [' npm run lint ', 'npm run test:changed -- --gate', ''], full })).toBe(now);
  });
});

describe('HF-1 part 2: green evidence under an older setup enters a batch', () => {
  const now = GE.setupHash({ quick: [...quick, 'npm run typecheck'], full });
  const older = GE.setupHash({ quick, full });
  const commands = [...quick, 'npm run typecheck'];
  const o = { id: 'X', status: 'review', class: 'K' };

  it('tipGate: green now, stale under an older setup, red when proven red, missing without evidence', () => {
    const cmdsGates = { gates: commands };
    expect(BM.tipGate(o, A, [e({ ...cmdsGates, setupHash: now })], { commands, setupHash: now })).toBe('green');
    expect(BM.tipGate(o, A, [e({ ...cmdsGates, setupHash: older })], { commands, setupHash: now })).toBe('stale');
    expect(BM.tipGate(o, A, [e({ ...cmdsGates, setupHash: older, exit: 1 })], { commands, setupHash: now })).toBe('red');
    expect(BM.tipGate(o, A, [e({ ...cmdsGates, setupHash: now, exit: 1 })], { commands, setupHash: now })).toBe('red');
    expect(BM.tipGate(o, A, [], { commands, setupHash: now })).toBe('missing');
    // Another sha or another writer is no evidence at all.
    expect(BM.tipGate(o, 'c'.repeat(40), [e({ ...cmdsGates, setupHash: older })], { commands, setupHash: now })).toBe('missing');
    expect(BM.tipGate(o, A, [{ ...e({ ...cmdsGates, setupHash: older }), writer: 'track' }], { commands, setupHash: now })).toBe('missing');
    // A newer red under the current setup beats an older green under the old one.
    expect(
      BM.tipGate(o, A, [e({ ...cmdsGates, setupHash: older }), e({ ...cmdsGates, setupHash: now, exit: 1 })], { commands, setupHash: now }),
    ).toBe('red');
    // The 12.12 case: the old green run did not run the command added since (typecheck), and is still 'stale'.
    expect(BM.tipGate(o, A, [e({ gates: quick, setupHash: older })], { commands, setupHash: now })).toBe('stale');
    // An entry that ran no gate command is no evidence.
    expect(BM.tipGate(o, A, [e({ gates: [], setupHash: older })], { commands, setupHash: now })).toBe('missing');
    // receiveWaived still holds.
    const waived = { ...o, gate_check: { ok: null, tip: A, state: 'deferred' } };
    expect(BM.tipGate(waived, A, [], { commands, setupHash: now })).toBe('deferred');
  });

  it("eligibility: 'stale' goes in, red still refuses", () => {
    const ok = { tip: A, ahead: 1, done: 'off' };
    expect(BM.eligibility(o, { ...ok, gate: 'stale' })).toEqual({ ok: true, reason: null });
    expect(BM.eligibility(o, { ...ok, gate: 'red' }).ok).toBe(false);
  });

  it('at most mergeBatch.maxStale (default 4) stale tasks per batch', () => {
    expect(BM.setupOf({}).maxStale).toBe(4);
    expect(BM.setupOf({ mergeBatch: { maxStale: 2 } }).maxStale).toBe(2);
    expect(BM.setupOf({ mergeBatch: { maxStale: -1 } }).maxStale).toBe(4);
    expect(BM.staleCap('green', 9, 4)).toBeNull();
    expect(BM.staleCap('stale', 3, 4)).toBeNull();
    expect(BM.staleCap('stale', 4, 4)).toMatch(/4 tasks with green evidence under an older gate setup.*receive it first/);
  });
});
