// JAM-9b: a PARTIAL whose only gap is gates that never ran counts as DONE when receive's own gates are green
// (lib/stuckSweep.js partialGatesCandidate and partialUpgrade). Never with open WIRE lines, unanswered owner questions
// or unfinished code, and never on the track's word or a gate that is off, deferred, timed out or red.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SW = require('../lib/stuckSweep.js') as any;

const LINE = (status: string, gates: string, q = 0) =>
  `RESULT status=${status} branch=queue/A commits=2 migr=- gates=${gates} probe=- ownerQuestions=${q} edge=-`;
const report = (extra = '', status = 'PARTIAL', gates = '-', q = 0) =>
  `${LINE(status, gates, q)}\n\nThe gate queue was full, so the gates never ran.\n${extra}`;
const PARTIAL = { status: 'PARTIAL', gates: '-' };
const GREEN = { status: 'green', record: { ok: true, kind: 'quick', tip: 'abc', ran: true, evidence_id: 'e1' } };
const base = (o: object = {}) => ({ result: PARTIAL, reportText: report(), reply: '', asked: null, handover: false, commits: 2, ...o });

describe('partialUpgrade: a PARTIAL gates=- report with a green gate fixture', () => {
  it('upgrades when the only gap is gates and receive ran them green', () => {
    expect(SW.partialUpgrade(base({ gate: GREEN }))).toMatchObject({ upgrade: true });
  });

  it('stored evidence from ravenseat itself for the same tip (ran false) counts', () => {
    const gate = { status: 'green', record: { ok: true, kind: 'quick', tip: 'abc', ran: false, evidence_id: 'e1' } };
    expect(SW.partialUpgrade(base({ gate })).upgrade).toBe(true);
  });

  it('never without a green gate of its own: red, off, deferred, timeout, missing, or the track\'s word', () => {
    for (const gate of [
      { status: 'red', record: { ok: false } },
      { status: 'off' },
      { status: 'deferred', record: { ok: null } },
      { status: 'timeout', record: { ok: false } },
      null,
      { status: 'green', record: { ok: true, ran: false, source: 'track' } },
    ])
      expect(SW.partialUpgrade(base({ gate })).upgrade).toBe(false);
  });
});

describe('partialGatesCandidate: never with open work', () => {
  it('open WIRE lines', () => {
    const r = SW.partialGatesCandidate(base({ reportText: report('WIRE src/nav.js | after the last item: add X') }));
    expect(r).toEqual({ ok: false, why: 'open WIRE lines' });
    expect(SW.partialUpgrade(base({ reportText: report('WIRE src/nav.js | x'), gate: GREEN })).upgrade).toBe(false);
  });

  it('unanswered owner questions (asked, or ownerQuestions above 0 on the RESULT line)', () => {
    expect(SW.partialGatesCandidate(base({ asked: { count: 1 } })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: report('', 'PARTIAL', '-', 1) })).ok).toBe(false);
    expect(SW.partialUpgrade(base({ asked: { count: 1 }, gate: GREEN })).upgrade).toBe(false);
  });

  it('unfinished code: a handover, no commits, a remaining section, a criterion not met, or the words', () => {
    expect(SW.partialGatesCandidate(base({ handover: true })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ commits: 0 })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: report('## Remaining\n- the CLI part') })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: report('1. NOT MET: the row does not act') })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: report('The receive side is not implemented.') })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reply: 'Stopped at the context cap.' })).ok).toBe(false);
  });

  it('only a PARTIAL that says the gates are the gap', () => {
    expect(SW.partialGatesCandidate(base({ result: { status: 'DONE' } })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: `${LINE('PARTIAL', 'TARGETED')}\nhalf done` })).ok).toBe(false);
    expect(SW.partialGatesCandidate(base({ reportText: report('', 'PARTIAL', 'RED') })).ok).toBe(false);
    // the gap stated in the reply only
    expect(SW.partialGatesCandidate(base({ reportText: '', reply: report() })).ok).toBe(true);
  });
});
