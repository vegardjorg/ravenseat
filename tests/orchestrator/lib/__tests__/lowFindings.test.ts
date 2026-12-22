// =============================================================
// lowFindings.test.ts: the deferred Low findings, listed, grouped and scored (lib/lowFindings.js).
//
// Locks: every deferred Low without a recorded outcome is listed, also when its rest task or pack is done; the state
// follows merged_from; a rest task found nowhere is `unknown`; the groups are per file with the fixed score, in the same
// order whatever the input order; a recorded outcome takes a row out of the default list but never out of `all` or the
// counts; a row without one is `unknown`, never fixed. Pure: no file, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LF = require('../../../../plugin/scripts/orchestrator/lib/lowFindings.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

type Row = Record<string, unknown>;
type Group = { file: string; score: number; still_open: boolean; tasks: string[]; rows: Row[] };

const low = (n: number, o: Row = {}): Row => ({
  id: `F-${n}`,
  time: '2026-12-20T10:00:00Z',
  class: 'other',
  where: { files: ['src/a.js'], line: n, area: 'src' },
  caught_by: 'review:reviewer',
  severity: 'L',
  task: 'T-1',
  item: `reviewer#1:L${n}`,
  excerpt: `finding ${n}`,
  disposition: { kind: 'batch', ref: 'app-RV1' },
  fixed_by: null,
  ...o,
});
const inFile = (file: string) => ({ where: { files: [file], line: 1, area: 'src' } });
const deferredTo = (ref: string) => ({ disposition: { kind: 'batch', ref } });
const TASKS = [
  { id: 'app-RV1', status: 'waiting' },
  { id: 'app-RV2', status: 'done', archived: true },
  { id: 'app-RV3', status: 'cancelled' },
  { id: 'app-RV4', status: 'cancelled' },
  { id: 'app-RV5', status: 'cancelled' },
  { id: 'APP-S1', status: 'done', merged_from: ['app-RV3', 'app-RV9'] },
  { id: 'APP-S2', status: 'running', merged_from: ['app-RV4'] },
];
const list = (rows: Row[], o: Row = {}) => LF.lowFindings({ rows, tasks: TASKS, ...o });
const rowsOf = (r: { groups: Group[] }) => r.groups.flatMap((g) => g.rows);
const ids = (r: { groups: Group[] }) => rowsOf(r).map((x) => x.id).sort();

describe('which rows are listed', () => {
  it('lists every deferred Low without an outcome, also when its rest task or pack is done', () => {
    const r = list([1, 2, 3, 4, 5].map((n) => low(n, deferredTo(`app-RV${n}`))));
    expect(ids(r)).toEqual(['F-1', 'F-2', 'F-3', 'F-4', 'F-5']);
    expect(r.unknown).toBe(5);
  });

  it('leaves out what is no deferred Low: M, fixed, rejected, moved to a named task, no disposition', () => {
    const r = list([
      low(1),
      low(2, { severity: 'M' }),
      ...['fixed', 'rejected', 'task'].map((kind, i) => low(3 + i, { disposition: { kind, ref: 'x' } })),
      low(6, { disposition: null }),
    ]);
    expect(ids(r)).toEqual(['F-1']);
    expect(r.deferred).toBe(1);
  });
});

describe('the state of the rest task or pack', () => {
  const state = (ref: string) => {
    const x = rowsOf(list([low(1, deferredTo(ref))]))[0];
    return [x.state, x.held_by, x.held_status];
  };
  it('says open or finished, following merged_from to the pack', () => {
    expect(state('app-RV1')).toEqual(['open', 'app-RV1', 'waiting']);
    expect(state('app-RV2')).toEqual(['finished', 'app-RV2', 'done']);
    expect(state('app-RV3')).toEqual(['finished', 'APP-S1', 'done']);
    expect(state('app-RV4')).toEqual(['open', 'APP-S2', 'running']);
    expect(state('app-RV5')).toEqual(['finished', 'app-RV5', 'cancelled']);
  });
  it('finds the pack of a rest task that is itself gone, and says unknown when nothing is found', () => {
    expect(state('app-RV9')).toEqual(['finished', 'APP-S1', 'done']);
    expect(state('app-RV77')).toEqual(['unknown', 'app-RV77', null]);
  });
});

describe('groups and score', () => {
  const score = (rows: Row[]) => list(rows).groups[0].score;

  it('weighs the highest class of the group', () => {
    const weights: Record<number, string[]> = {
      5: ['data-loss', 'secret-leak', 'access-control', 'injection', 'security-design'],
      3: ['concurrency-order', 'unchecked-error', 'null-undefined'],
      2: ['contract-drift', 'config-env', 'ui-state'],
      1: ['other', 'duplication', 'a-class-of-the-project'],
    };
    for (const [w, classes] of Object.entries(weights)) {
      for (const c of classes) expect([c, score([low(1), low(2, { class: c })])]).toEqual([c, Number(w)]);
    }
  });

  it('adds 2 per extra task on the file, at most 6', () => {
    const hits = (n: number) => Array.from({ length: n }, (_, i) => low(i + 1, { task: `T-${i}` }));
    expect([1, 2, 3, 4, 5, 9].map((n) => score(hits(n)))).toEqual([1, 3, 5, 7, 7, 7]);
    expect(score([low(1), low(2)])).toBe(1);
  });

  it('adds 2 once when a reviewer wrote that it is still open from an earlier round', () => {
    for (const excerpt of ['Still open: the line is unchanged.', 'Still open from round 1 (LOW): x', 'L2 is still open from the previous round', 'Carried over from round 2.']) {
      expect([excerpt, score([low(1, { excerpt }), low(2, { excerpt })])]).toEqual([excerpt, 3]);
    }
    for (const excerpt of ['the ask still opens a dialog', 'warns when a question is still open', 'the file handle is still open at exit']) {
      expect([excerpt, score([low(1, { excerpt })])]).toEqual([excerpt, 1]);
    }
  });

  it('groups by file, highest score first, in the same order whatever the input order', () => {
    const rows = [
      low(1, inFile('src/b.js')),
      low(2, inFile('src/a.js')),
      low(3, { ...inFile('src/z.js'), class: 'injection' }),
      low(4, { ...inFile('src/z.js') }),
      low(5, { where: { files: [], line: null, area: null } }),
      low(10, inFile('src/a.js')),
    ];
    const r = list(rows);
    expect(r.groups.map((g: Group) => [g.file, g.rows.map((x) => x.id)])).toEqual([
      ['src/z.js', ['F-3', 'F-4']],
      ['src/a.js', ['F-2', 'F-10']],
      ['-', ['F-5']],
      ['src/b.js', ['F-1']],
    ]);
    expect(list([...rows].reverse())).toEqual(r);
  });

  it('gives rows without a file no points for extra tasks: they share no file', () => {
    const none = { where: { files: [], line: null, area: null } };
    expect(score([low(1, { ...none, task: 'A' }), low(2, { ...none, task: 'B' })])).toBe(1);
  });
});

describe('outcomes', () => {
  const left = { kind: 'left', evidence: 'cosmetic', time: '2026-12-21T10:00:00Z' };

  it('shows a row without a recorded outcome as unknown, never as fixed, also in a done pack', () => {
    for (const x of rowsOf(list([1, 2, 3].map((n) => low(n, deferredTo(`app-RV${n}`)))))) expect(x.outcome).toBe('unknown');
  });

  it('never removes or hides a Low: a recorded one stays in the counts and in all', () => {
    const rows = [low(1), low(2, { outcome: left }), low(3, { fixed_by: 'abcdef1' })];
    const frozen = JSON.stringify(rows);
    const r = list(rows);
    expect(ids(r)).toEqual(['F-1']);
    expect([r.deferred, r.unknown, r.recorded]).toEqual([3, 1, { fixed: 1, gone: 0, covered: 0, left: 1 }]);
    const all = list(rows, { all: true });
    expect(ids(all)).toEqual(['F-1', 'F-2', 'F-3']);
    expect(rowsOf(all).map((x) => [x.id, x.outcome, x.evidence])).toEqual([
      ['F-1', 'unknown', null],
      ['F-2', 'left', 'cosmetic'],
      ['F-3', 'fixed', 'abcdef1'],
    ]);
    expect(JSON.stringify(rows)).toBe(frozen);
  });

  it('names the recorded ones and the groups it does not print', () => {
    const rows = Array.from({ length: 23 }, (_, i) => low(i + 1, inFile(`src/f${i}.js`)));
    const text = LF.lines(list([...rows, low(99, { outcome: left })]), 'ravenseat').join('\n');
    expect(text).toContain('24 deferred Low finding(s): 23 with no recorded outcome (unknown), 1 recorded (left 1)');
    expect(text).toContain('3 more file(s)');
  });
});
