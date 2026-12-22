// =============================================================
// gateClass.test.ts: the per-track quick gate by risk class (GL-6, lib/gateClass.js gatesForTask).
//
// Locks: a K task gets the K list; a K task whose diff touches a protected path gets the D+ list with the rule named;
// a diff git could not list raises too; a class with no entry and no byClass at all fall back to gates.quick.
// TEST-EFF-2: receive's probe is the class's own test command with --list (none for a lint-only U list, the fixed
// wideProbe without byClass), and the budgets per class with the estimate line held against them.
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

  it('a K task touching a protected path gets D+ under gates.raisePaths true, and the rule is named', () => {
    // Test changes (SEC-EASE-2): a protected path raises only with gates.raisePaths true (the old behaviour); by default
    // only the floor raises, so the same diff keeps the K list.
    const files = ['src/a.ts', 'plugin/scripts/orchestrator/gates.mjs'];
    expect(GC.gatesForTask({ class: 'K' }, files, { gates, protectedPaths: PROTECTED })).toMatchObject({ cls: 'K', rule: null });
    const p = GC.gatesForTask({ class: 'K' }, files, { gates: { ...gates, raisePaths: true }, protectedPaths: PROTECTED });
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

  // AUD-B1-5 (17a): a migration file raises like a protected path (the batch path already gates it in full).
  it('a K task whose diff has a migration file gets D+, with the rule named', () => {
    const p = GC.gatesForTask({ class: 'K' }, ['src/a.ts', 'db/migrations/0001_x.sql'], { gates, protectedPaths: PROTECTED });
    expect(p).toMatchObject({ asked: 'K', cls: 'D+', commands: BY['D+'] });
    expect(p.rule).toBe('migration file db/migrations/0001_x.sql');
    expect(GC.gatesForTask({ class: 'K' }, ['sql/up/1_a.sql'], { gates, protectedPaths: PROTECTED, migrations: { folder: 'sql/up' } }).cls).toBe('D+');
    expect(GC.gatesForTask({ class: 'K' }, ['src/migrationsHelp.ts'], { gates, protectedPaths: PROTECTED }).cls).toBe('K');
  });

  it('a raise with no D+ entry runs gates.quick', () => {
    // Test changes (SEC-EASE-2): raised by the floor (CLAUDE.md), since package.json no longer raises by default.
    const p = GC.gatesForTask({ class: 'K' }, ['CLAUDE.md'], { gates: { quick: QUICK, byClass: { K: ['npm run lint'] } }, protectedPaths: PROTECTED });
    expect(p).toMatchObject({ cls: 'D+', commands: QUICK, from: 'gates.quick' });
  });

  it('no byClass, an empty one or a class with no entry falls back to gates.quick', () => {
    for (const g of [{ quick: QUICK }, { quick: QUICK, byClass: {} }]) {
      const p = GC.gatesForTask({ class: 'K' }, ['plugin/scripts/orchestrator/gates.mjs'], { gates: g, protectedPaths: PROTECTED });
      expect(p).toMatchObject({ commands: QUICK, from: 'gates.quick', rule: null });
    }
    expect(GC.gatesForTask({ class: 'D' }, ['src/a.ts'], { gates, protectedPaths: PROTECTED })).toMatchObject({ cls: 'D', commands: QUICK, from: 'gates.quick' });
  });

  // RAISE-1: gates.raisePaths narrows the raise list; protectedPaths no longer raises, the floor still does.
  it('gates.raisePaths replaces protectedPaths as the raise list, and the floor still raises', () => {
    const g = { ...gates, raisePaths: ['plugin/scripts/orchestrator/hook-*.mjs', 'plugin/scripts/orchestrator/lib/*Guard*.js'] };
    const plain = GC.gatesForTask({ class: 'K' }, ['plugin/scripts/orchestrator/cli/board.mjs'], { gates: g, protectedPaths: PROTECTED });
    expect(plain).toMatchObject({ cls: 'K', commands: BY.K, rule: null });
    const hook = GC.gatesForTask({ class: 'K' }, ['plugin/scripts/orchestrator/hook-read-guard.mjs'], { gates: g, protectedPaths: PROTECTED });
    expect(hook.cls).toBe('D+');
    expect(hook.rule).toContain('gates.raisePaths entry plugin/scripts/orchestrator/hook-*.mjs');
    expect(GC.gatesForTask({ class: 'K' }, ['plugin/scripts/orchestrator/lib/writeGuard.js'], { gates: g, protectedPaths: PROTECTED }).cls).toBe('D+');
    expect(GC.gatesForTask({ class: 'K' }, ['queue.config.json'], { gates: g, protectedPaths: PROTECTED }).cls).toBe('D+');
    // Test changes (SEC-EASE-2): without raisePaths (null) only the floor raises; raisePaths true restores the old list.
    const board = ['plugin/scripts/orchestrator/cli/board.mjs'];
    expect(GC.gatesForTask({ class: 'K' }, board, { gates: { ...gates, raisePaths: null }, protectedPaths: PROTECTED }).cls).toBe('K');
    expect(GC.gatesForTask({ class: 'K' }, ['CLAUDE.md'], { gates: { ...gates, raisePaths: null }, protectedPaths: PROTECTED }).rule).toBe(
      'protected path CLAUDE.md (the core floor entry CLAUDE.md)',
    );
    expect(GC.gatesForTask({ class: 'K' }, board, { gates: { ...gates, raisePaths: true }, protectedPaths: PROTECTED }).cls).toBe('D+');
  });
});

// GATE-PATHS-OBJ-1 (review 18.12 H2): an ECO-4 object row { cmd, paths } is a gate like a string, never dropped.
describe('object gate rows (gateRows, commandsOf)', () => {
  const WEB = { cmd: 'npm --prefix apps/web test', paths: ['apps/web/**'] };
  it('commandsOf keeps the cmd of an object row, and gateRows keeps its paths', () => {
    expect(GC.commandsOf(['npm run lint', WEB, { cmd: ' npm run e2e ' }])).toEqual(['npm run lint', 'npm --prefix apps/web test', 'npm run e2e']);
    expect(GC.gateRows(['npm run lint', WEB])).toEqual([
      { cmd: 'npm run lint', paths: null },
      { cmd: 'npm --prefix apps/web test', paths: ['apps/web/**'] },
    ]);
  });
  it('an unreadable paths list makes the row always required; a row without a command is left out', () => {
    expect(GC.gateRows([{ cmd: 'a', paths: [] }, { cmd: 'b', paths: ['x', 3] }, { cmd: 'c', paths: 'x' }]).map((r: any) => r.paths)).toEqual([null, null, null]);
    expect(GC.gateRows([{ paths: ['x'] }, { cmd: '  ' }, null, 7, ['a'], ''])).toEqual([]);
  });
  it('gatesForTask keeps object rows in the class list and in gates.quick, with rows for the evidence match', () => {
    const g = { quick: ['npm run lint', WEB], byClass: { K: [WEB] } };
    const k = GC.gatesForTask({ class: 'K' }, ['src/a.ts'], { gates: g });
    expect(k).toMatchObject({ cls: 'K', commands: [WEB.cmd], rows: [{ cmd: WEB.cmd, paths: WEB.paths }], from: 'gates.byClass.K' });
    const plain = GC.gatesForTask({ class: 'K' }, ['src/a.ts'], { gates: { quick: g.quick } });
    expect(plain).toMatchObject({ commands: ['npm run lint', WEB.cmd], from: 'gates.quick', rule: null });
    expect(plain.rows[1].paths).toEqual(WEB.paths);
  });
});

// TEST-EFF-2 (Codex review 12.12): receive's probe is the class's own test command, and its estimate has a budget.
describe('probeFor, planBudget, planEstimate and overBudget (TEST-EFF-2)', () => {
  const WIDE = 'node scripts/test-changed.mjs --gate --list';
  const pickOf = (cls: string) => GC.gatesForTask({ class: cls }, ['src/a.ts'], { gates, protectedPaths: PROTECTED });

  it('a U track (lint only) gets no probe, with the reason', () => {
    const p = GC.probeFor(pickOf('U'), WIDE, gates);
    expect(p.command).toBeNull();
    expect(p.why).toMatch(/gates\.byClass\.U runs no `node scripts\/test-changed\.mjs` command/);
  });

  it("a K track's probe is its own --unit-only command with --list added", () => {
    const p = GC.probeFor(pickOf('K'), WIDE, gates);
    expect(p.command).toBe('node scripts/test-changed.mjs --gate --unit-only --list');
    expect(p.from).toContain('gates.byClass.K');
  });

  it('a raised track probes the D+ list; quoted program paths match word for word', () => {
    // Test changes (SEC-EASE-2): raised by a floor path, since package.json no longer raises by default.
    const raised = GC.gatesForTask({ class: 'K' }, ['queue.config.json'], { gates, protectedPaths: PROTECTED });
    expect(GC.probeFor(raised, 'npm test --list', gates).command).toBe('npm test --list');
    const q = 'node "C:/a b/tc.cjs"';
    const g2 = { quick: [`${q} --gate`], byClass: { K: [`${q} --gate --unit-only`] } };
    const k = GC.gatesForTask({ class: 'K' }, ['src/a.ts'], { gates: g2 });
    expect(GC.probeFor(k, `${q} --gate --list`, g2).command).toBe(`${q} --gate --unit-only --list`);
  });

  it('without byClass the fixed wideProbe runs (the fallback); no wideProbe means no probe', () => {
    const plain = { quick: QUICK };
    const p = GC.gatesForTask({ class: 'U' }, ['src/a.ts'], { gates: plain });
    expect(GC.probeFor(p, ` ${WIDE} `, plain)).toEqual({ command: WIDE, from: 'receiveChecks.wideProbe' });
    expect(GC.probeFor(p, '', plain).command).toBeNull();
    expect(GC.probeFor(pickOf('K'), null, gates).command).toBeNull();
  });

  it('the budgets per class, an override and off', () => {
    expect([GC.planBudget('U'), GC.planBudget('K'), GC.planBudget('D'), GC.planBudget('D+')]).toEqual([20, 45, 180, 300]);
    expect(GC.planBudget('K', { planBudgetSec: { K: 90 } })).toBe(90);
    expect(GC.planBudget('D', { planBudgetSec: { K: 90 } })).toBe(180);
    expect(GC.planBudget('K', { planBudgetSec: { K: 0 } })).toBeNull();
    expect(GC.planBudget('K', { planBudgetSec: false })).toBeNull();
    expect(GC.planBudget(null)).toBeNull();
    expect(GC.planBudget('X')).toBeNull();
  });

  it('reads the estimate line and says when it is over the budget', () => {
    const lines = ['test:changed: 6 of 588 test files (...)', 'test:changed: estimate 61 s for 6 test files (x)', 'tests/a.test.ts  (why)'];
    const e = GC.planEstimate(lines);
    expect(e).toEqual({ seconds: 61, line: lines[1] });
    expect(GC.planEstimate(['tests/estimate 9 s.test.ts'])).toBeNull();
    expect(GC.overBudget(e, 45, 'K')).toBe('estimated 61 s, over the class K budget of 45 s (receiveChecks.planBudgetSec)');
    expect(GC.overBudget(e, 61, 'K')).toBeNull();
    expect(GC.overBudget(e, null, 'K')).toBeNull();
    expect(GC.overBudget(null, 45, 'K')).toBeNull();
  });
});
