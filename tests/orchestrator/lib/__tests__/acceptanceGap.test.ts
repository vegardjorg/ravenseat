// =============================================================
// acceptanceGap.test.ts: a task with acceptance criteria gets the gap reviewer when the main one does not run (DR-3,
// plans/drift-vurdering-2026-11-21.md section 5; lib/queueHelpers.js reviewersForTask, the helper field `acceptance`).
//
// Locks: (1) a task with criteria gets reviewer-gap with one reason line ("acceptance: 2 criteria") even while the helper
// is off, as the drift signal lifts it; (2) a task without criteria is unchanged; (3) helpers.reviewer-gap.acceptance
// false removes it; (4) with the helper on and its own condition hitting, the reason is added once, not a second entry;
// (5) the default is on in STANDARD.
// Pure.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const conf = (own: object = {}) => KK.merge(KK.STANDARD, own);
const gap = (o: object, c: object) => H.reviewersForTask(o, { config: c }).find((r: any) => r.type === 'reviewer-gap');

describe('acceptance criteria lift the gap reviewer in', () => {
  it('is on by default, with the helper itself off', () => {
    expect(KK.STANDARD.helpers['reviewer-gap'].acceptance).toBe(true);
    expect(KK.STANDARD.helpers['reviewer-gap'].enabled).toBe(false);
  });

  it('a task with criteria gets reviewer-gap with one reason line', () => {
    const r = gap({ class: 'K', acceptance: ['The export has a header row', 'Empty input gives an empty file'] }, conf());
    expect(r).toEqual({ type: 'reviewer-gap', fixed: false, acceptance: true, reasons: ['acceptance: 2 criteria'] });
    expect(gap({ class: 'K', acceptance: ['One'] }, conf()).reasons).toEqual(['acceptance: 1 criterion']);
  });

  it('a task without criteria is unchanged', () => {
    expect(gap({ class: 'K' }, conf())).toBe(undefined);
    expect(gap({ class: 'K', acceptance: [] }, conf())).toBe(undefined);
    expect(H.reviewersForTask({ class: 'D' }, { config: conf() }).map((r: any) => r.type)).toEqual(['reviewer']);
  });

  it('on D and D+ criteria alone do not start it: the main reviewer answers them; K and U without it get the gap reviewer', () => {
    for (const cls of ['D', 'D+']) {
      const o = { id: 'H', class: cls, acceptance: ['One', 'Two'] };
      expect(H.reviewersForTask(o, { config: conf() }).map((r: any) => r.type)).toEqual(KK.STANDARD.reviewers[cls]);
      const part = { id: 'P', status: 'cancelled', folded_into: 'H', fold: { part: 'H.2' }, acceptance: ['Part'] };
      expect(H.reviewersForTask(o, { config: conf(), queue: { tasks: [o, part] } }).map((r: any) => r.type)).toEqual(KK.STANDARD.reviewers[cls]);
    }
    for (const cls of ['K', 'U']) expect(gap({ class: cls, acceptance: ['One', 'Two'] }, conf()).reasons).toEqual(['acceptance: 2 criteria']);
  });

  it('on D and D+ it still comes when the main reviewer does not run', () => {
    const c = conf({ reviewers: { D: [], 'D+': ['reviewer-security'] } });
    for (const cls of ['D', 'D+']) expect(gap({ class: cls, acceptance: ['One'] }, c)).toMatchObject({ acceptance: true, reasons: ['acceptance: 1 criterion'] });
  });

  it('on D it comes back when the main reviewer was taken off the list afterwards (a plugin\'s choice), once', () => {
    const o = { class: 'D', acceptance: ['One'] };
    const list = [{ type: 'reviewer-security', fixed: false, reasons: ['x'] }];
    H.addCriteriaReviewer(list, o, { config: conf() });
    H.addCriteriaReviewer(list, o, { config: conf() });
    expect(list.map((r) => r.type)).toEqual(['reviewer-security', 'reviewer-gap']);
    expect(list[1].reasons).toEqual(['acceptance: 1 criterion']);
  });

  const guardFile = { changedPaths: ['src/auth/session.ts'] };
  const large = { changedPaths: Array.from({ length: 8 }, (_, i) => `src/m${i}.ts`) };
  const typesOf = (o: object, x: object, c: object = conf()) => H.reviewersForTask(o, { config: c, ...x }).map((r: any) => r.type);

  it('on K and U criteria start no reviewer-gap when a security path, a large batch or a signal lifted reviewer in', () => {
    const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,0 +1,1 @@', '+  await supabase.auth.signInWithPassword({ email });', ''].join('\n');
    const signal = conf({ review: { signals: { auth: { reviewer: 'reviewer' } } } });
    for (const cls of ['K', 'U']) {
      const o = { id: 'T', class: cls, acceptance: ['One', 'Two'] };
      const lifted = [typesOf(o, guardFile), typesOf({ ...o, merged_from: ['A', 'B'] }, large), typesOf(o, { changedPaths: ['src/a.ts'], diff }, signal)];
      for (const t of lifted) {
        expect(t).toContain('reviewer');
        expect(t).not.toContain('reviewer-gap');
      }
      // The criteria of a folded part alone are answered by it too.
      const host = { id: 'T', class: cls };
      const part = { id: 'P', status: 'cancelled', folded_into: 'T', fold: { part: 'T.2' }, acceptance: ['Part'] };
      expect(typesOf(host, { ...guardFile, queue: { tasks: [host, part] } })).not.toContain('reviewer-gap');
    }
  });

  it('on K it comes when the lifted reviewer is blocked, so the criteria are never left without an answer', () => {
    const c = conf({ helpers: { reviewer: { source: 'custom', path: 'reviewer.md' } } });
    expect(typesOf({ id: 'T', class: 'K', acceptance: ['One'] }, guardFile, c)).toEqual(['reviewer-security', 'reviewer-gap']);
  });

  it('after a plugin changed the list, on every class: reviewer off brings it, reviewer on takes it away, another reason keeps it', () => {
    const row = (type: string, more: object = {}) => ({ type, fixed: false, reasons: ['x'], ...more });
    const after = (standard: any[], list: any[], o: object = {}) => {
      H.keepCriteriaAnswered(list, standard, { id: 'T', acceptance: ['One'], ...o }, { config: conf() });
      return list.map((r) => r.type);
    };
    for (const cls of ['K', 'U', 'D', 'D+']) {
      const o = { class: cls };
      expect(after([row('reviewer')], [], o)).toEqual(['reviewer-gap']);
      expect(after([row('reviewer-gap', { acceptance: true })], [], o)).toEqual(['reviewer-gap']);
      expect(after([row('reviewer-gap', { acceptance: true })], [row('reviewer-gap', { acceptance: true }), row('reviewer')], o)).toEqual(['reviewer']);
      expect(after([row('reviewer-gap')], [row('reviewer-gap'), row('reviewer')], o)).toEqual(['reviewer-gap', 'reviewer']);
    }
    // Nobody was to answer them (review.classK off), or there are none: the plugin's list stays as it is.
    expect(after([], [row('reviewer-docs')], { class: 'K' })).toEqual(['reviewer-docs']);
    expect(after([row('reviewer')], [], { class: 'D', acceptance: [] })).toEqual([]);
  });

  it('on D its other conditions still start it: switched on with a plan or mission points', () => {
    const c = conf({ helpers: { 'reviewer-gap': { enabled: true } } });
    const one = { class: 'D', acceptance: ['One'] };
    expect(gap(one, c)).toBe(undefined);
    expect(gap({ ...one, plan: 'PL-3' }, c).reasons).toEqual(['plan PL-3', 'acceptance: 1 criterion']);
    const r = H.reviewersForTask(one, { config: c, missionText: '1. a\n'.repeat(8) }).find((x: any) => x.type === 'reviewer-gap');
    expect(r.reasons[0]).toBe('8 numbered points in the mission');
  });

  it('the switch off removes it', () => {
    expect(gap({ class: 'K', acceptance: ['One'] }, conf({ helpers: { 'reviewer-gap': { acceptance: false } } }))).toBe(undefined);
  });

  it('the helper\'s condition text says it (the Helper agents tab, ravenseat helpers)', () => {
    const h = H.helperSetup(conf())['reviewer-gap'];
    expect(H.conditionText(h)).toMatch(/Also, even while off: a task with acceptance criteria \(only when the main reviewer does not run\)\.$/);
    expect(H.conditionText(H.helperSetup(conf())['reviewer-docs'])).not.toMatch(/acceptance/);
  });

  it('adds the reason once when the helper already runs for another reason', () => {
    const c = conf({ helpers: { 'reviewer-gap': { enabled: true } } });
    const r = H.reviewersForTask({ class: 'K', plan: 'PL-3', acceptance: ['One'] }, { config: c }).filter((x: any) => x.type === 'reviewer-gap');
    expect(r).toHaveLength(1);
    expect(r[0].reasons).toEqual(['plan PL-3', 'acceptance: 1 criterion']);
  });
});
