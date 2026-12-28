// =============================================================
// inspection.test.ts: the inspection queue (lib/inspection.js): failures that repeat are counted and shown, never proposed.
//
// Locks: (1) one entry per signature with count, incidents, first/last seen, sources and example tasks; (2) the threshold
// counts incidents (a task's reruns of the same red gate are one) within the window; (3) an entry with a proposal from
// before INSP-REMOVE-1 follows its task and otherwise keeps its status, however often it repeats; (4) the settings.
// The commands (no task added, old INSP tasks approved and cancelled) are in queueArchive.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const I = require('../../../../plugin/scripts/orchestrator/lib/inspection');
const FS = require('../../../../plugin/scripts/orchestrator/lib/failureSignature');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-11-13T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const SETUP = I.setupOf({});
type Entry = Record<string, unknown> & { id: string; name: string; status: string; sources: string[] };

/** A red gate row as gates.mjs writes it. */
const red = (track: string | null, daysAgo: number, command = 'npm run scan', excerpt = 'Error: leaks found: <n>') => ({
  time: day(daysAgo),
  event: 'gate',
  track,
  branch: track ? `queue/${track}` : 'main',
  kind: 'full',
  gates: [command],
  failed: [command],
  errors: { [command]: excerpt },
});
const scan = (state: unknown, rows: object[], tasks: object[] = [], o: Record<string, unknown> = {}) =>
  I.scan(state, { occurrences: FS.occurrences(rows), tasks, now: NOW, setup: SETUP, ...o });
const entries = (r: { state: { entries: Record<string, Entry> } }) => Object.values(r.state.entries);
const TWO = [red('A-1', 5), red('B-2', 4)];
const ID = FS.occurrences(TWO)[0].id;
/** The state of an entry whose proposal INSP-1 was added before INSP-REMOVE-1. */
const old = (over: object = {}) => ({ version: 1, entries: { [ID]: { id: ID, status: 'proposed', proposal: 'INSP-1', taskStatus: 'proposed', ...over } } });
const statusWith = (state: unknown, tasks: object[], o: Record<string, unknown> = {}) => scan(state, TWO, tasks, o).state.entries[ID].status;

it('the settings: on, 2 repeats, 30 days; off and own values are read, nonsense is the default', () => {
  expect(I.DEFAULTS).toEqual({ mode: 'on', minRepeats: 2, windowDays: 30 });
  expect(SETUP).toMatchObject({ mode: 'on', enabled: true, minRepeats: 2, windowDays: 30 });
  expect(I.setupOf({ inspection: { mode: 'off', minRepeats: 4, windowDays: 7 } })).toMatchObject({ enabled: false, minRepeats: 4, windowDays: 7 });
  expect(I.setupOf({ inspection: { minRepeats: 0, windowDays: 'x' } })).toMatchObject({ minRepeats: 2, windowDays: 30 });
});

describe('one entry per signature', () => {
  it('count, incidents, first and last seen, sources and example tasks', () => {
    const list = entries(scan(null, [red('A-1', 10), red('A-1', 9), red('B-2', 3)]));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      name: 'npm run scan', excerpt: 'Error: leaks found: <n>', count: 3, incidents: 2, firstSeen: day(10), lastSeen: day(3), sources: ['gate'], tasks: ['B-2', 'A-1'],
    });
  });

  it('the same failure from a gate and from CI is one entry with both sources only when name and excerpt match; others stay apart', () => {
    const rows = [red('A-1', 2), red('A-2', 2, 'npm test', 'FAIL src/a.test.ts'), { time: day(1), event: 'ciWatch', sha: 'abc1234', verdict: 'check', task: 'CI-abc1234', failures: [{ name: 'npm run scan', excerpt: 'Error: leaks found: <n>' }] }];
    const byName = Object.fromEntries(entries(scan(null, rows)).map((e) => [e.name, e]));
    expect(byName['npm run scan'].sources).toEqual(['ci', 'gate']);
    expect(byName['npm test'].sources).toEqual(['gate']);
  });

  it('only the window counts, and reruns in one task are one incident; the threshold comes from the setup', () => {
    expect(entries(scan(null, [red('A-1', 40), red('B-2', 35), red('C-3', 1)]))[0]).toMatchObject({ count: 1, incidents: 1, status: 'watching' });
    expect(entries(scan(null, [red('A-1', 5), red('A-1', 4)]))[0].status).toBe('watching');
    expect(entries(scan(null, TWO))[0].status).toBe('due');
    expect(entries(scan(null, TWO, [], { setup: I.setupOf({ inspection: { minRepeats: 3 } }) }))[0].status).toBe('watching');
  });

  it('a CI step without an excerpt is kept by its name; green lines and names that say less are not', () => {
    const ci = (n: number, name: string, excerpt = '') => ({ time: day(n), event: 'ciWatch', sha: `abc123${n}`, verdict: 'check', failures: [{ name, excerpt }] });
    const step = 'ci: Test / unit / npm test';
    expect(entries(scan(null, [ci(1, step), ci(2, step)]))[0]).toMatchObject({ name: step, incidents: 2, excerpt: '' });
    expect(entries(scan(null, [ci(1, 'ci: Test'), ci(1, step, '✓ a passing test'), red('A-1', 2, 'npm test', '')]))).toEqual([]);
  });
});

describe('an entry with an old INSP task', () => {
  it('follows its task, also an archived one and one packed into a batch task', () => {
    for (const [status, want] of [['proposed', 'proposed'], ['waiting', 'approved'], ['done', 'built'], ['cancelled', 'rejected']])
      expect(statusWith(old(), [{ id: 'INSP-1', status }]), status).toBe(want);
    expect(statusWith(old(), [], { archived: { 'INSP-1': { status: 'done' } } })).toBe('built');
    const packed = { id: 'INSP-1', status: 'cancelled', remarks: 'packed into KS-S42.' };
    expect(statusWith(old(), [packed, { id: 'KS-S42', status: 'waiting', merged_from: ['INSP-1'] }])).toBe('approved');
    expect(statusWith(old(), [packed, { id: 'KS-S42', status: 'done' }])).toBe('built');
    expect(statusWith(old(), [{ ...packed, remarks: 'cancelled; merged into phase-2' }])).toBe('rejected');
  });

  it('a declined or snoozed one keeps its status when it repeats more, also after the snooze date', () => {
    const more = [...TWO, red('C-3', 2), red('D-4', 1), red('E-5', 1)];
    const cancelled = [{ id: 'INSP-1', status: 'cancelled' }];
    for (const over of [{ status: 'rejected', rejectedAtIncidents: 2 }, { status: 'snoozed', snoozedUntil: day(1), held: { from: 'INSP-1', files: ['a.js'], questions: [] } }]) {
      const e = scan(old({ ...over, taskStatus: 'cancelled' }), more, cancelled).state.entries[ID];
      expect(e).toMatchObject({ status: over.status, incidents: 5 });
    }
    expect(statusWith(old({ snoozedUntil: day(-5) }), cancelled)).toBe('snoozed');
  });
});

it('the lines and the board data: a repeat, a built entry without a registry entry, and off', () => {
  const repeat = I.lines(scan(null, TWO).state, { setup: SETUP, cli: 'ravenseat' }).join('\n');
  expect(repeat).toContain('npm run scan: 2 red run(s), 2 incident(s)');
  expect(repeat).not.toMatch(/propos|snooze/);
  const { state } = scan(old(), TWO, [{ id: 'INSP-1', status: 'done' }]);
  const lines = (guards: object[]) => I.lines(state, { setup: SETUP, registry: { guards }, cli: 'ravenseat' }).join('\n');
  expect(lines([])).toContain('built by INSP-1');
  expect(lines([])).toContain('ravenseat guards add --from-task INSP-1');
  expect(lines([{ id: 'G-1', task: 'INSP-1' }])).not.toContain('guards add --from-task INSP-1');
  expect(I.boardData(state, { registry: { guards: [] } }).entries[0]).toMatchObject({ count: 2, incidents: 2, status: 'built', proposal: 'INSP-1', unregistered: true });
  expect(I.lines(null, { setup: I.setupOf({ inspection: { mode: 'off' } }), cli: 'ravenseat' }).join('\n')).toContain('off');
});
