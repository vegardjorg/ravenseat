// =============================================================
// stallFingerprint.test.ts: the stall counter's pure rules (STALL-WAKE-1, lib/stallFingerprint.js): the fingerprint,
// stall.minutes (default, floor, off), the due decision over pulses, the work that could run (owner-only waits are
// none), the one STALL line and idle-ok. No process is started here.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const SF = require('../../../../plugin/scripts/orchestrator/lib/stallFingerprint.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const T0 = Date.parse('2026-12-16T12:00:00Z');
const at = (min: number) => T0 + min * 60_000;
const FACTS = {
  active: [
    { id: 'A-1', status: 'running', head: 'abc' },
    { id: 'B-2', status: 'review', head: 'def' },
  ],
  runs: ['r1'],
  slotsFree: 1,
  startable: ['C-3'],
  ownerCalls: ['q-1'],
};
const WORK = SF.workFrom({ slotsFree: 1, startable: ['C-3'] });

/** Runs the pulse's counter step and line on each minute in `mins`; returns the lines (null = no line) and the state. */
function pulses(mins: number[], { fp = SF.fingerprintOf(FACTS), work = WORK, minutes = 20, state = null as unknown } = {}) {
  let st = state;
  const lines: (string | null)[] = [];
  for (const m of mins) {
    const r = SF.stallDue({ fp, state: st, now: at(m), minutes });
    st = r.state;
    lines.push(r.due ? SF.stallLine({ ageMin: r.ageMin, work, blockers: ['C-3: waits on B-2'] }) : null);
  }
  return { lines, state: st };
}

describe('fingerprintOf', () => {
  it('is stable across order and changes with any one field', () => {
    const fp = SF.fingerprintOf(FACTS);
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(SF.fingerprintOf({ ...FACTS, active: [...FACTS.active].reverse() })).toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, active: [{ ...FACTS.active[0], head: 'zzz' }, FACTS.active[1]] })).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, active: [{ ...FACTS.active[0], status: 'review' }, FACTS.active[1]] })).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, runs: [] })).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, slotsFree: 2 })).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, startable: ['C-3', 'D-4'] })).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, ownerCalls: [] })).not.toBe(fp);
  });

  // KS-S30 (cicd-RV46 L1): an agent that dies after idle-ok (no commit, status unchanged) changes the fingerprint, so
  // the idle mark no longer covers it and the counter speaks again after stall.minutes.
  it('includes the tasks with no live agent; an empty list keeps the old hash', () => {
    const fp = SF.fingerprintOf(FACTS);
    expect(SF.fingerprintOf({ ...FACTS, noAgent: [] })).toBe(fp);
    const dead = SF.fingerprintOf({ ...FACTS, noAgent: ['A-1'] });
    expect(dead).not.toBe(fp);
    expect(SF.fingerprintOf({ ...FACTS, noAgent: ['A-1', 'A-1'] })).toBe(dead);
    // idle-ok marked the live fingerprint; the agent dies: a new period starts and is due after the limit.
    const marked = SF.markIdle(pulses([0]).state, { reason: 'owner holds the work', now: at(1) }).state;
    expect(pulses([30], { state: marked }).lines).toEqual([null]);
    const after = pulses([31, 52], { fp: dead, state: marked });
    expect(after.lines[0]).toBeNull();
    expect(after.lines[1]).toMatch(/^STALL 21 min/);
  });
});

// KS-S30 (cicd-RV46 L2): the idle-ok log names who marked, and is rotated before it grows past its cap.
describe('the idle-ok log row and its rotation', () => {
  it('markIdle puts who marked in the row (cut, never empty)', () => {
    const st = pulses([0]).state;
    expect(SF.markIdle(st, { reason: 'x', now: at(1), by: 'session s-1' }).row).toMatchObject({ by: 'session s-1' });
    expect(SF.markIdle(st, { reason: 'x', now: at(1) }).row.by).toBe('unknown');
    expect(SF.markIdle(st, { reason: 'x', now: at(1), by: 'b'.repeat(200) }).row.by).toHaveLength(80);
  });
  it('idleLogRotates only when a non-empty log would pass the cap', () => {
    expect(SF.IDLE_LOG_MAX_BYTES).toBe(256 * 1024);
    expect(SF.idleLogRotates(0, 10_000_000)).toBe(false);
    expect(SF.idleLogRotates(100, 200)).toBe(false);
    expect(SF.idleLogRotates(SF.IDLE_LOG_MAX_BYTES - 100, 200)).toBe(true);
    expect(SF.idleLogRotates(50, 60, 100)).toBe(true);
  });
});

describe('stallMinutes (hidden setting stall.minutes)', () => {
  it('defaults to 20, floors at 10, and off/0/false turn it off', () => {
    expect(SF.stallMinutes({})).toBe(20);
    expect(SF.stallMinutes({ stall: { minutes: 30 } })).toBe(30);
    expect(SF.stallMinutes({ stall: { minutes: '45' } })).toBe(45);
    expect(SF.stallMinutes({ stall: { minutes: 5 } })).toBe(10);
    expect(SF.stallMinutes({ stall: { minutes: '3' } })).toBe(10);
    expect(SF.stallMinutes({ stall: { minutes: 'off' } })).toBeNull();
    expect(SF.stallMinutes({ stall: { minutes: 0 } })).toBeNull();
    expect(SF.stallMinutes({ stall: { minutes: false } })).toBeNull();
    expect(SF.stallMinutes({ stall: { minutes: 'soon' } })).toBe(20);
  });
});

describe('acceptance 1: unchanged fingerprint past stall.minutes with startable work', () => {
  it('gives no line before the limit and one STALL line per pulse past it', () => {
    const { lines } = pulses([0, 10, 19, 21]);
    expect(lines.slice(0, 3)).toEqual([null, null, null]);
    expect(lines[3]).toMatch(/^STALL 21 min: nothing moved; blockers: C-3: waits on B-2\./);
    expect(lines[3]).toContain('I flagged this by default (nothing moved for 21 min while work could run). To change it: ravenseat settings set stall.minutes <n> (off turns it off).');
    expect(lines[3]).toContain('idle-ok --reason');
  });

  it('a changed fingerprint starts the count again', () => {
    const first = pulses([0, 15]);
    const other = SF.fingerprintOf({ ...FACTS, slotsFree: 0 });
    const r = SF.stallDue({ fp: other, state: first.state, now: at(25), minutes: 20 });
    expect(r.changed).toBe(true);
    expect(r.due).toBe(false);
    expect(SF.stallDue({ fp: other, state: r.state, now: at(44), minutes: 20 }).due).toBe(false);
    expect(SF.stallDue({ fp: other, state: r.state, now: at(46), minutes: 20 }).due).toBe(true);
  });

  it('a limit below 10 reads as 10; off gives no line', () => {
    const floor = SF.stallMinutes({ stall: { minutes: 2 } });
    expect(pulses([0, 5, 11], { minutes: floor }).lines).toEqual([null, null, expect.stringMatching(/^STALL 11 min/)]);
    const off = SF.stallMinutes({ stall: { minutes: 'off' } });
    expect(pulses([0, 60, 600], { minutes: off }).lines).toEqual([null, null, null]);
  });
});

describe('acceptance 2: an empty queue or owner-only waits give no STALL line', () => {
  it('an empty queue has no work, so no line however long it stands', () => {
    const empty = SF.workFrom({ slotsFree: 3 });
    expect(empty).toEqual([]);
    const fp = SF.fingerprintOf({ slotsFree: 3 });
    expect(pulses([0, 30, 300], { fp, work: empty }).lines).toEqual([null, null, null]);
  });

  it('owner-only waits (open questions, nothing startable, received, ready or agentless) are no work', () => {
    const work = SF.workFrom({ slotsFree: 2, startable: [], unreceived: [], ready: [], noAgent: [] });
    expect(work).toEqual([]);
    const fp = SF.fingerprintOf({ active: [{ id: 'A-1', status: 'review', head: 'abc' }], slotsFree: 2, ownerCalls: ['q-1', 'q-2'] });
    expect(pulses([0, 30, 120], { fp, work }).lines).toEqual([null, null, null]);
  });

  it('a startable task with no free slot is no work either', () => {
    expect(SF.workFrom({ slotsFree: 0, startable: ['C-3'] })).toEqual([]);
  });

  it('each kind of work that could run is named', () => {
    const w = SF.workFrom({ slotsFree: 1, startable: ['C-3'], unreceived: ['D-4'], ready: ['E-5'], noAgent: ['F-6'] });
    expect(w).toEqual([
      '1 task(s) can start on 1 free slot(s) (C-3)',
      'D-4 delivered, not received',
      'E-5 ready to merge',
      'F-6 running with no live agent',
    ]);
    expect(SF.stallLine({ ageMin: 25, work: w })).toContain('+1 more');
    expect(SF.stallLine({ ageMin: 25, work: w })).toContain('blockers: none named');
  });

  it('at most 5 blocker lines', () => {
    const line = SF.stallLine({ ageMin: 25, work: WORK, blockers: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'] });
    expect(line).toContain('b5');
    expect(line).not.toContain('b6');
  });
});

describe('acceptance 3: idle-ok silences STALL until the fingerprint changes', () => {
  it('marks the stored fingerprint, silences it, and a changed field brings the line back', () => {
    const before = pulses([0, 25]);
    expect(before.lines[1]).toMatch(/^STALL/);
    const marked = SF.markIdle(before.state, { reason: 'waiting on the owner by design', now: at(26) });
    expect(marked.row).toEqual({ at: new Date(at(26)).toISOString(), fp: SF.fingerprintOf(FACTS), reason: 'waiting on the owner by design', by: 'unknown' });
    const silenced = pulses([30, 120, 600], { state: marked.state });
    expect(silenced.lines).toEqual([null, null, null]);
    // One field changes (a branch head moves): a new period; past the limit again it speaks.
    const moved = SF.fingerprintOf({ ...FACTS, active: [{ ...FACTS.active[0], head: 'new' }, FACTS.active[1]] });
    const again = pulses([601, 615, 622], { fp: moved, state: silenced.state });
    expect(again.lines).toEqual([null, null, expect.stringMatching(/^STALL 21 min/)]);
  });

  it('needs a reason and a stored fingerprint', () => {
    expect(SF.markIdle({ fp: 'x', since: new Date(T0).toISOString() }, { reason: '  ', now: T0 }).error).toMatch(/--reason/);
    expect(SF.markIdle(null, { reason: 'ok', now: T0 }).error).toMatch(/pulse-check first/);
  });
});
