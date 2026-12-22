// =============================================================
// guardRegistry.test.ts: the guard registry (lib/guardRegistry.js), the tracked list of the guards a project has built.
//
// Locks: (1) the entry shape: id, title, a one-sentence explanation, kind, what it guards against, task, date, status and
// a `measures` object; (2) validation (kind, one line, something it guards against); (3) entries from an inspection
// task; (4) retire keeps the entry; (5) measures for a gate whose command the gate rows know: red runs, caught since it
// was built, last red, without writing them to the file; (6) the file text is stable (2-space JSON, LF) and unknown
// fields survive a round trip, so later measures need no migration.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const GR = require('../../../../plugin/scripts/orchestrator/lib/guardRegistry');

const NOW = '2026-11-13T12:00:00.000Z';
const base = { title: 'Secret scan before commit', explain: 'Stops a key in a config file before it reaches CI.', kind: 'gate', command: 'npm run scan', against: { signature: 'abc123def456' } };

describe('adding and validating', () => {
  it('the entry has every field, with measures reserved', () => {
    const reg = GR.empty();
    const r = GR.addGuard(reg, { ...base, task: 'INSP-1' }, { now: NOW });
    expect(r.error).toEqual([]);
    expect(reg.guards).toEqual([
      {
        id: 'G-1',
        title: 'Secret scan before commit',
        explain: 'Stops a key in a config file before it reaches CI.',
        kind: 'gate',
        against: { signature: 'abc123def456', lesson: null },
        command: 'npm run scan',
        task: 'INSP-1',
        built: '2026-11-13',
        status: 'active',
        measures: { runs: null, redRuns: null, caughtSince: null, lastRed: null },
      },
    ]);
    expect(GR.addGuard(reg, { title: 'Ask before a schema change', explain: 'A lesson from a review.', kind: 'instruction', against: { lesson: 'two migrations with the same number' } }, { now: NOW }).guard.id).toBe('G-2');
  });

  it('refuses an unknown kind, a multi-line text, nothing to guard against, and a second entry for the same task', () => {
    const reg = GR.empty();
    expect(GR.addGuard(reg, { ...base, kind: 'magic' }, { now: NOW }).error.join(' ')).toContain('kind');
    expect(GR.addGuard(reg, { ...base, explain: 'one.\ntwo.' }, { now: NOW }).error.join(' ')).toContain('one line');
    expect(GR.addGuard(reg, { ...base, title: '' }, { now: NOW }).error.join(' ')).toContain('title');
    expect(GR.addGuard(reg, { ...base, against: {} }, { now: NOW }).error.join(' ')).toContain('against');
    expect(GR.addGuard(reg, { ...base, task: 'INSP-1' }, { now: NOW }).error).toEqual([]);
    expect(GR.addGuard(reg, { ...base, task: 'INSP-1' }, { now: NOW }).error.join(' ')).toContain('INSP-1');
    expect(GR.KINDS).toEqual(['gate', 'instruction', 'review', 'none']);
  });

  it('from an inspection task: the title, the signature and the lesson are filled in', () => {
    const entry = { id: 'abc123def456', name: 'npm run scan', excerpt: 'Error: leaks found: <n>' };
    const input = GR.fromTask({ task: { id: 'INSP-1', title: 'Guard: npm run scan failed 9 times the same way' }, entry });
    expect(input).toMatchObject({ task: 'INSP-1', title: 'npm run scan failed 9 times the same way', against: { signature: 'abc123def456', lesson: 'npm run scan: Error: leaks found: <n>' } });
  });

  it('retire keeps the entry with status retired', () => {
    const reg = GR.empty();
    GR.addGuard(reg, base, { now: NOW });
    expect(GR.retire(reg, 'G-1')).toBe(null);
    expect(reg.guards[0].status).toBe('retired');
    expect(GR.retire(reg, 'G-9')).toContain('G-9');
  });
});

describe('a guard against a failure class and area (guards add --class --area, ROADMAP 0t)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const FR = require('../../../../plugin/scripts/orchestrator/lib/findingRepeats');
  const classes = [...FC.coreClasses(), { id: 'audit-trail', title: 'Audit trail missing' }];
  const gate = { title: 'A lint rule for unchecked results', explain: 'Stops a result used without its error check.', kind: 'gate', command: 'npm run lint' };

  it('stores the class and the area, and the class alone is enough to say what it guards against', () => {
    const reg = GR.empty();
    const r = GR.addGuard(reg, { ...gate, against: { class: 'unchecked-error', area: 'src/api' } }, { now: NOW, classes });
    expect(r.error).toEqual([]);
    expect(reg.guards[0].against).toEqual({ signature: null, lesson: null, class: 'unchecked-error', area: 'src/api' });
    // The project's own class counts too.
    expect(GR.addGuard(reg, { ...gate, against: { class: 'audit-trail' } }, { now: NOW, classes }).guard.against).toEqual({ signature: null, lesson: null, class: 'audit-trail' });
    // An entry without a class keeps the shape it had.
    expect(GR.addGuard(reg, { ...gate, against: { lesson: 'a lesson' } }, { now: NOW, classes }).guard.against).toEqual({ signature: null, lesson: 'a lesson' });
  });

  it('refuses an unknown class, the class other, an area without a class and an area that is not one plain line', () => {
    const add = (against: Record<string, unknown>) => GR.addGuard(GR.empty(), { ...gate, against }, { now: NOW, classes }).error.join(' ');
    expect(add({ class: 'no-such-class' })).toContain('no-such-class');
    expect(add({ class: 'Unchecked-Error' })).toContain('class');
    expect(add({ class: 'other' })).toContain('other');
    expect(add({ area: 'src/api', lesson: 'x' })).toContain('--class');
    expect(add({ class: 'unchecked-error', area: 'src/a\nsrc/b' })).toContain('one line');
    expect(add({ class: 'unchecked-error', area: '-x' })).toContain('area');
    expect(add({ class: 'unchecked-error', area: 'x'.repeat(201) })).toContain('area');
  });

  it('the area * is the whole project (stored explicitly as * so it is distinct from omitted null)', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...gate, against: { class: 'unchecked-error', area: '*' } }, { now: NOW, classes });
    expect(reg.guards[0].against.area).toBe('*');
  });

  it('WEEKEND-REVIEW-1 (G1): a class without an area is written without the area key, so it is never read as the old null (whole project)', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...gate, against: { class: 'unchecked-error', area: null } }, { now: NOW, classes });
    expect('area' in reg.guards[0].against).toBe(false);
    expect(FR.guardsFrom({ registry: reg })[0].area).toBeNull();
    expect(GR.lines(reg, [], { cli: 'ravenseat' }).join('\n')).toContain('class unchecked-error (no area)');
    // The form written before: area null meant the whole project.
    const old = { version: 1, guards: [{ ...reg.guards[0], against: { ...reg.guards[0].against, area: null } }] };
    expect(FR.guardsFrom({ registry: old })[0].area).toBe('*');
    expect(GR.lines(old, [], { cli: 'ravenseat' }).join('\n')).toContain('class unchecked-error across the project');
  });

  it('the repeat count reads it as a guard for that class and area (findingRepeats.guardsFrom)', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...gate, against: { class: 'unchecked-error', area: 'src/api' } }, { now: NOW, classes });
    expect(FR.guardsFrom({ registry: reg })).toEqual([{ id: 'G-1', class: 'unchecked-error', area: 'src/api', since: Date.parse('2026-11-13') }]);
  });

  it('from a gate task proposed from the finding log: the class and area come from its source', () => {
    const task = { id: 'GATE-2', title: 'Gate: Unchecked error or result in src/api', source: 'finding-log unchecked-error@src/api', labels: ['gate', 'finding-log'] };
    expect(GR.fromTask({ task, entry: null })).toMatchObject({ task: 'GATE-2', against: { class: 'unchecked-error', area: 'src/api' } });
    const wide = { ...task, source: 'finding-log unchecked-error@*' };
    expect(GR.fromTask({ task: wide, entry: null }).against).toMatchObject({ class: 'unchecked-error', area: '*' });
    // No source, no class (an inspection task keeps its signature).
    expect(GR.fromTask({ task: { id: 'INSP-1', title: 'Guard: x' }, entry: null }).against.class).toBeUndefined();
  });

  it('the lines name the class and the area, never more than the one sentence', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...gate, against: { class: 'unchecked-error', area: 'src/api' } }, { now: NOW, classes });
    expect(GR.lines(reg, [], { cli: 'ravenseat' }).join('\n')).toContain('class unchecked-error in src/api');
  });
});

describe('the file', () => {
  it('parses and writes stable text; unknown fields survive; a broken file is an error, not an empty list', () => {
    const reg = GR.empty();
    GR.addGuard(reg, base, { now: NOW });
    reg.guards[0].measures.sabotage = 'CATCHES';
    reg.guards[0].note = 'kept';
    const text = GR.serialize(reg);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('\r');
    expect(text).toContain('\n  "guards": [');
    const back = GR.parse(text);
    expect(back.error).toBe(null);
    expect(back.registry.guards[0]).toMatchObject({ note: 'kept', measures: { sabotage: 'CATCHES' } });
    expect(GR.parse('{ nope').error).toBeTruthy();
    expect(GR.parse(null)).toEqual({ registry: GR.empty(), error: null });
  });
});

describe('measures from the gate rows', () => {
  const row = (time: string, failed: boolean, command = 'npm run scan') => ({ time, event: 'gate', gates: [command, 'npm test'], failed: failed ? [command] : [] });
  const rows = [
    row('2026-11-01T10:00:00Z', true),
    row('2026-11-12T09:00:00Z', false),
    row('2026-11-13T13:00:00Z', true),
    row('2026-11-14T09:00:00Z', true),
    row('2026-11-14T10:00:00Z', false),
    row('2026-11-14T11:00:00Z', true, 'npm run other'),
  ];

  it('a gate entry with a command: runs and red runs since it was built, all red runs, the last red', () => {
    const reg = GR.empty();
    GR.addGuard(reg, base, { now: NOW });
    GR.addGuard(reg, { ...base, kind: 'instruction', command: undefined, title: 'A rule' }, { now: NOW });
    const [gate, rule] = GR.withMeasures(reg, rows);
    expect(gate.measures).toEqual({ runs: 3, redRuns: 3, caughtSince: 2, lastRed: '2026-11-14T09:00:00Z' });
    expect(rule.measures).toEqual({ runs: null, redRuns: null, caughtSince: null, lastRed: null });
    // The registry itself is not changed (the measures are never written back).
    expect(reg.guards[0].measures.redRuns).toBe(null);
  });

  it('WEEKEND-REVIEW-1 (G2): a red suite counts as a run for every guard file, red only for the one its output names', () => {
    const SUITE = 'npm run test:guards';
    const reg = GR.empty();
    GR.addGuard(reg, { ...base, command: 'node --test tests/guards/one.test.mjs' }, { now: NOW });
    GR.addGuard(reg, { ...base, command: 'node --test tests/guards/two.test.mjs' }, { now: NOW });
    const suite = (time: string, error?: string) => ({ time, event: 'gate', gates: [SUITE], failed: [SUITE], ...(error ? { errors: { [SUITE]: error } } : {}) });
    const none = { redRuns: 0, caughtSince: 0, lastRed: null };
    // Red without an excerpt, or with one that names no guard file (or a longer name): a run, never a red one.
    const unnamed = [suite('2026-11-14T09:00:00Z'), suite('2026-11-14T10:00:00Z', 'Error: npm failed'), suite('2026-11-14T11:00:00Z', 'not ok tests/guards/not-one.test.mjs')];
    for (const g of GR.withMeasures(reg, unnamed)) expect(g.measures).toEqual({ runs: 3, ...none });
    // The excerpt names one file: red for that guard only.
    const [one, two] = GR.withMeasures(reg, [suite('2026-11-14T09:00:00Z', 'not ok tests\\guards\\one.test.mjs')]);
    expect(one.measures).toEqual({ runs: 1, redRuns: 1, caughtSince: 1, lastRed: '2026-11-14T09:00:00Z' });
    expect(two.measures).toEqual({ runs: 1, ...none });
    // The exact command and the guard's own runner count as red as before.
    const own = 'node --test tests/guards/two.test.mjs';
    const exact = GR.withMeasures(reg, [{ time: '2026-11-14T09:00:00Z', event: 'gate', gates: [own], failed: [own] }]);
    expect(exact.map((g: { measures: { redRuns: number } }) => g.measures.redRuns)).toEqual([0, 1]);
    reg.guards[0].runner = 'node run-one.mjs';
    const viaRunner = GR.withMeasures(reg, [{ time: '2026-11-14T09:00:00Z', event: 'gate', gates: ['node run-one.mjs'], failed: ['node run-one.mjs'] }]);
    expect(viaRunner.map((g: { measures: { redRuns: number } }) => g.measures.redRuns)).toEqual([1, 0]);
  });

  it('the lines and the board data say "caught N times since built"', () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...base, task: 'INSP-1' }, { now: NOW });
    const text = GR.lines(reg, rows, { cli: 'ravenseat' }).join('\n');
    expect(text).toContain('G-1');
    expect(text).toContain('[gate]');
    expect(text).toContain('built 2026-11-13 by INSP-1');
    expect(text).toContain('Stops a key in a config file before it reaches CI.');
    expect(text).toContain('caught 2 times since built');
    expect(GR.lines(GR.empty(), [], { cli: 'ravenseat' }).join('\n')).toContain('ravenseat guards add');
    expect(GR.boardData(reg, rows).guards[0]).toMatchObject({ id: 'G-1', kind: 'gate', task: 'INSP-1', measures: { caughtSince: 2 } });
  });
});

describe('a gate guard without a red fixture (GF-4)', () => {
  /** Three active gates (one with a fixture that exists, one with a fixture that is gone, one with none), a retired gate
   *  and an instruction: only the two gates without a fixture on disk are listed. */
  const registry = () => {
    const reg = GR.empty();
    GR.addGuard(reg, { ...base, fixture: 'tests/scan.red.test.ts' }, { now: NOW });
    GR.addGuard(reg, { ...base, title: 'Gone', fixture: 'tests/gone.test.ts' }, { now: NOW });
    GR.addGuard(reg, { ...base, title: 'None' }, { now: NOW });
    GR.addGuard(reg, { ...base, title: 'Retired' }, { now: NOW });
    GR.retire(reg, 'G-4');
    GR.addGuard(reg, { title: 'Rule', explain: 'A rule.', kind: 'instruction', against: { lesson: 'x' } }, { now: NOW });
    return reg;
  };
  const exists = (p: string) => p === 'tests/scan.red.test.ts';

  it('stores the fixture only when given, checks it is one relative line, and sets it on an entry', () => {
    const reg = registry();
    expect(reg.guards[0].fixture).toBe('tests/scan.red.test.ts');
    expect('fixture' in reg.guards[2]).toBe(false);
    for (const bad of ['/etc/x', '../x.test.ts', 'a\nb', 'C:\\x.test.ts'])
      expect(GR.addGuard(GR.empty(), { ...base, fixture: bad }, { now: NOW }).error.join(' '), bad).toMatch(/fixture/);
    expect(GR.setFixture(reg, 'G-3', 'tests/none.red.test.ts')).toBeNull();
    expect(reg.guards[2].fixture).toBe('tests/none.red.test.ts');
    expect(GR.setFixture(reg, 'G-9', 'tests/x.test.ts')).toMatch(/no guard G-9/);
    expect(GR.setFixture(reg, 'G-5', 'tests/x.test.ts')).toMatch(/gate/);
    expect(GR.setFixture(reg, 'G-3', '../x')).toMatch(/fixture/);
  });

  it('lists the active gates with no fixture on disk, and one line with the count, a few ids and the command', () => {
    const list = GR.withoutFixture(registry(), { exists });
    expect(list.map((g: { id: string }) => g.id)).toEqual(['G-2', 'G-3']);
    expect(list[0]).toMatchObject({ fixture: 'tests/gone.test.ts', missing: true });
    expect(list[1]).toMatchObject({ fixture: null, missing: false });
    const line = GR.fixtureLine(list, { cli: 'ravenseat' });
    expect(line.message).toBe('2 active gate guard(s) with no red fixture that shows they fire: G-2 (fixture file gone), G-3');
    expect(line.fix).toBe('ravenseat guards fixture <G-n> <test file that is red without the guard>');
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `G-${i + 1}`, fixture: null, missing: false }));
    expect(GR.fixtureLine(many, { cli: 'ravenseat' }).message).toMatch(/G-1, G-2, G-3 and 2 more$/);
    expect(GR.fixtureLine([], { cli: 'ravenseat' })).toBeNull();
  });
});
