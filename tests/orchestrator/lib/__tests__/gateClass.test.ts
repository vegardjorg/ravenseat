// =============================================================
// gateClass.test.ts: the per-track quick gate by risk class (GL-6, lib/gateClass.js gatesForTask).
//
// Locks: a K task gets the K list; a K task whose diff touches a protected path gets the D+ list with the rule named;
// a diff git could not list raises too; a class with no entry and no byClass at all fall back to gates.quick.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const GC = require('../../../../plugin/scripts/orchestrator/lib/gateClass.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const QUICK = ['npm run lint', 'npm test'];
const BY = { U: ['npm run lint'], K: ['npm run lint', 'node scripts/test-changed.mjs --gate --unit-only'], 'D+': [...QUICK, 'npm run redteam'] };
const gates = { quick: QUICK, full: ['npm test'], byClass: BY };
const PROTECTED = ['plugin/scripts/orchestrator/', 'package.json'];

describe('gatesForTask', () => {
  it('a K task gets its class list', () => {
    const p = GC.gatesForTask({ class: 'K' }, ['src/a.ts', 'tests/a.test.ts'], { gates, protectedPaths: PROTECTED });
    expect(p).toMatchObject({ asked: 'K', cls: 'K', commands: BY.K, from: 'gates.byClass.K', rule: null });
    expect(GC.line(p)).toBe('class K: gates.byClass.K');
  });

  it('a K task touching a protected path gets D+, and the rule is named', () => {
    const p = GC.gatesForTask({ class: 'K' }, ['src/a.ts', 'plugin/scripts/orchestrator/gates.mjs'], { gates, protectedPaths: PROTECTED });
    expect(p).toMatchObject({ asked: 'K', cls: 'D+', commands: BY['D+'], from: 'gates.byClass.D+' });
    expect(p.rule).toContain('plugin/scripts/orchestrator/gates.mjs');
    expect(GC.line(p)).toMatch(/^class K raised to D\+ by protected path plugin\/scripts\/orchestrator\/gates\.mjs/);
    // The floor (CORE_PROTECTED) counts even when the project's list is empty.
    expect(GC.gatesForTask({ class: 'U' }, ['CLAUDE.md'], { gates, protectedPaths: [] }).cls).toBe('D+');
  });

  it('a diff git could not list raises to D+', () => {
    const p = GC.gatesForTask({ class: 'U' }, null, { gates, protectedPaths: PROTECTED });
    expect(p.cls).toBe('D+');
    expect(p.rule).toMatch(/not known/);
  });

  it('a raise with no D+ entry runs gates.quick', () => {
    const p = GC.gatesForTask({ class: 'K' }, ['package.json'], { gates: { quick: QUICK, byClass: { K: ['npm run lint'] } }, protectedPaths: PROTECTED });
    expect(p).toMatchObject({ cls: 'D+', commands: QUICK, from: 'gates.quick' });
  });

  it('no byClass, an empty one or a class with no entry falls back to gates.quick', () => {
    for (const g of [{ quick: QUICK }, { quick: QUICK, byClass: {} }]) {
      const p = GC.gatesForTask({ class: 'K' }, ['plugin/scripts/orchestrator/gates.mjs'], { gates: g, protectedPaths: PROTECTED });
      expect(p).toMatchObject({ commands: QUICK, from: 'gates.quick', rule: null });
    }
    expect(GC.gatesForTask({ class: 'D' }, ['src/a.ts'], { gates, protectedPaths: PROTECTED })).toMatchObject({ cls: 'D', commands: QUICK, from: 'gates.quick' });
  });
});
