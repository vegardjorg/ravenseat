// JAM-9b: a PARTIAL whose only gap is gates that never ran counts as DONE when receive's own gates are green
// (lib/stuckSweep.js partialGatesCandidate and partialUpgrade). Never with open WIRE lines, unanswered owner questions
// or unfinished code, and never on the track's word or a gate that is off, deferred, timed out or red.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ORCH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SW = require('../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as any;

const LINE = (status: string, gates: string, q = 0) =>
  `RESULT status=${status} branch=queue/A commits=2 migr=- gates=${gates} probe=- ownerQuestions=${q} edge=-`;
const report = (extra = '', status = 'PARTIAL', gates = '-', q = 0) =>
  `${LINE(status, gates, q)}\n\nThe gate queue was full, so the gates never ran.\n${extra}`;
const PARTIAL = { status: 'PARTIAL', gates: '-' };
const GREEN = { status: 'green', record: { ok: true, kind: 'quick', tip: 'abc1234', ran: true, evidence_id: 'e1' } };
const base = (o: object = {}) => ({ result: PARTIAL, reportText: report(), reply: '', asked: null, handover: false, commits: 2, tip: 'abc1234', ...o });

describe('partialUpgrade: a PARTIAL gates=- report with a green gate fixture', () => {
  it('upgrades when the only gap is gates and receive ran them green', () => {
    expect(SW.partialUpgrade(base({ gate: GREEN }))).toMatchObject({ upgrade: true });
  });

  it('stored evidence from ravenseat itself for the same tip (ran false) counts', () => {
    const gate = { status: 'green', record: { ok: true, kind: 'quick', tip: 'abc1234', ran: false, evidence_id: 'e1' } };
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

describe('partialUpgrade: the green gate must be for the delivered tip (when known)', () => {
  it('same tip (full or abbreviated) upgrades; another tip or none does not', () => {
    const gate = (tip: string | null) => ({ status: 'green', record: { ok: true, ran: true, tip } });
    expect(SW.partialUpgrade(base({ gate: gate('abcdef1234567'), tip: 'abcdef1234567' })).upgrade).toBe(true);
    expect(SW.partialUpgrade(base({ gate: gate('abcdef1'), tip: 'abcdef1234567' })).upgrade).toBe(true);
    expect(SW.partialUpgrade(base({ gate: gate('1234567890'), tip: 'abcdef1234567' })).upgrade).toBe(false);
    expect(SW.partialUpgrade(base({ gate: gate(null), tip: 'abcdef1234567' })).upgrade).toBe(false);
  });

  it('EX-S10: the tip is required; a caller without it never upgrades, even on a green gate', () => {
    const gate = { status: 'green', record: { ok: true, ran: false, tip: 'abcdef1234567' } };
    for (const tip of [null, undefined, ''])
      expect(SW.partialUpgrade(base({ gate, tip }))).toMatchObject({ upgrade: false, why: expect.stringMatching(/tip is not known/) });
  });

  it('EX-S10: unfinished work phrased otherwise (a TODO line, tests failing, a skipped part) keeps it PARTIAL', () => {
    for (const extra of ['- TODO: wire the CLI part', 'Two tests failing in the merge file.', 'The CLI part was skipped for now.', 'Left as follow-up: the docs.'])
      expect(SW.partialGatesCandidate(base({ reportText: report(extra) })).ok).toBe(false);
    // The words in the gates-only gap itself do not count.
    expect(SW.partialGatesCandidate(base()).ok).toBe(true);
  });
});

// ---- receive: the one call receiveEvidence makes (partialGatesReceive with receive's intake fields) ----------------

const TIP = 'abcdef1234567890';
/** receive's intake fields for a PARTIAL gates=- delivery (cli/merge/receive.mjs receiveIntake). */
const intake = (o: object = {}) => ({
  result: { status: 'PARTIAL', gates: '-', line: LINE('PARTIAL', '-') },
  reportText: report(),
  trackReply: '',
  asked: null,
  trackFound: { report: { path: 'track-result.md' }, handover: null },
  gi: { exists: true, commits: 2 },
  tip: TIP,
  ...o,
});
const GREEN_TIP = { status: 'green', record: { ok: true, kind: 'quick', tip: TIP, ran: true, evidence_id: 'e1' } };

/**
 * The delivered_partial rule of cli/merge/receiveRecord.mjs: PARTIAL sets it, DONE clears it, and a report without a
 * RESULT line (result null) leaves it and the earlier result as they were (PARTIAL-KEEP-1).
 */
const afterReceive = (o: Record<string, unknown>, result: { status: string } | null) => {
  const t = { ...o, ...(result ? { result } : {}) };
  if (result?.status === 'PARTIAL') t.delivered_partial = true;
  else if (result) delete t.delivered_partial;
  return t;
};

describe('receive turns a gates-only PARTIAL into DONE (partialGatesReceive)', () => {
  it('a candidate: receive runs its gate; green gives result DONE, marked upgraded_from PARTIAL', () => {
    const p = SW.partialGatesReceive(intake());
    expect(p.run).toBe(true);
    const v = p.after(GREEN_TIP);
    expect(v.upgrade).toBe(true);
    expect(v.result).toMatchObject({ status: 'DONE', upgraded_from: 'PARTIAL', gates: '-' });
  });

  it('red, off, deferred or timed out: the result stays PARTIAL (red is the existing fix round)', () => {
    const p = SW.partialGatesReceive(intake());
    for (const gate of [{ status: 'red', record: { ok: false, tip: TIP } }, { status: 'off' }, { status: 'deferred', record: { ok: null } }, { status: 'timeout', record: { ok: null } }]) {
      const v = p.after(gate);
      expect(v.upgrade).toBe(false);
      expect(v.result.status).toBe('PARTIAL');
    }
  });

  it('never a candidate with open WIRE lines, owner questions, a handover, no commits or unfinished words', () => {
    for (const o of [
      { reportText: report('WIRE src/nav.js | add X') },
      { asked: { count: 1 } },
      { reportText: report('', 'PARTIAL', '-', 2) },
      { trackFound: { report: { path: 'x' }, handover: { path: 'handover.md' } } },
      { gi: { exists: true, commits: 0 } },
      { trackReply: 'The CLI side is not implemented.' },
    ]) {
      const p = SW.partialGatesReceive(intake(o));
      expect(p.run).toBe(false);
      expect(p.after(GREEN_TIP)).toMatchObject({ upgrade: false, result: { status: 'PARTIAL' } });
    }
  });

  it('a DONE delivery is not touched', () => {
    const p = SW.partialGatesReceive(intake({ result: { status: 'DONE', gates: 'TARGETED' } }));
    expect(p.run).toBe(false);
    expect(p.after(GREEN_TIP).result.status).toBe('DONE');
  });
});

describe('merge after an upgraded receive', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ML = require('../../../plugin/scripts/orchestrator/lib/logic/merge.js') as any;
  const plan = (o: Record<string, unknown>) =>
    ML.mergePlan({ o, files: [], migrations: {}, keepReview: !!o.delivered_partial }); // cli/merge/mergeChecks.mjs keepReview

  it('upgraded: no delivered_partial, so merge needs no --allow-partial and the task is set done', () => {
    const v = SW.partialGatesReceive(intake()).after(GREEN_TIP);
    const o = afterReceive({ id: 'A', delivered_partial: true }, v.result);
    expect(o.delivered_partial).toBeUndefined();
    expect(plan(o).step).toContain('done');
  });

  it('not upgraded (red gate): delivered_partial stays, so merge stops without --allow-partial and keeps review', () => {
    const v = SW.partialGatesReceive(intake()).after({ status: 'red', record: { ok: false, tip: TIP } });
    const o = afterReceive({ id: 'A' }, v.result);
    expect(o.delivered_partial).toBe(true);
    expect(plan(o).step).not.toContain('done');
  });

  it('PARTIAL-KEEP-1: a report without a RESULT after a PARTIAL keeps delivered_partial and the PARTIAL result; merge still stops', () => {
    const first = afterReceive({ id: 'A' }, { status: 'PARTIAL' });
    expect(first.delivered_partial).toBe(true);
    const noResult = afterReceive(first, null);
    expect(noResult.delivered_partial).toBe(true);
    expect(noResult.result).toEqual({ status: 'PARTIAL' });
    expect(plan(noResult).step).not.toContain('done');
    // A DONE delivery clears it; a missing RESULT on a task that was never PARTIAL adds nothing.
    expect(afterReceive(noResult, { status: 'DONE' }).delivered_partial).toBeUndefined();
    expect(afterReceive({ id: 'B' }, null).delivered_partial).toBeUndefined();
  });

  it('the mirrored rules match the source (receiveRecord.mjs delivered_partial, mergeChecks.mjs keepReview)', () => {
    const rec = fs.readFileSync(path.join(ORCH, 'cli/merge/receiveRecord.mjs'), 'utf8');
    expect(rec).toMatch(/if \(result\) o\.result = result;/);
    expect(rec).toMatch(/if \(result\?\.status === 'PARTIAL'\) o\.delivered_partial = true;\s*else if \(result\) delete o\.delivered_partial;/);
    const mc = fs.readFileSync(path.join(ORCH, 'cli/merge/mergeChecks.mjs'), 'utf8');
    expect(mc).toMatch(/const keepReview = !!o\.delivered_partial;/);
  });
});

// ---- The receive wiring (WIRE lines in track-result.md for cli/merge/receiveChecks.mjs, owned elsewhere). The
// wiring is in main since 0.31.0; a hard check, not a skip, so a lost wiring goes red (TEST-P0-1). --------------------
const RC_FILE = path.join(ORCH, 'cli/merge/receiveChecks.mjs');
const RC = fs.existsSync(RC_FILE) ? fs.readFileSync(RC_FILE, 'utf8') : '';
const wired = RC.includes('partialGatesReceive(');

describe('receiveEvidence calls the rule (the WIRE lines are in)', () => {
  it('cli/merge/receiveChecks.mjs calls partialGatesReceive', () => {
    expect(wired, 'cli/merge/receiveChecks.mjs no longer calls partialGatesReceive(').toBe(true);
  });

  it('runs the gate for a candidate, upgrades on green, and returns the result to cmdReceive', () => {
    expect(RC).toMatch(/result\?\.status === 'PARTIAL' && !partialGates\.run/);
    expect(RC).toMatch(/partialGates\.run \? partialGates\.after\(gateCheck\)/);
    expect(RC).toMatch(/upgrade\?\.upgrade \? \{ result \} : \{\}/);
    expect(RC).toMatch(/partial-gates-upgraded/);
  });

  it('EX-S10 (JAM-9b review L2): receiveEvidence passes the delivered tip, so the required tip check can upgrade', () => {
    expect(RC).toMatch(/partialGatesReceive\(\{[^)]*\btip:/);
  });
});
