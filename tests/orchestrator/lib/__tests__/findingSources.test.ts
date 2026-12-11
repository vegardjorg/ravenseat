// =============================================================
// findingSources.test.ts: what each existing source writes to the finding log (lib/findingSources.js, step 4 of the
// finding format contract).
//
// Locks: (1) every builder gives an input findingLog.makeRow accepts, with the source's caught_by, its severity and the
// class `other` (the GATE line keeps its own class); (2) the gate and CI rows carry the inspection queue's signature, and
// an infrastructure CI failure or a green run gives nothing; (3) a flaky command is L and the base gate's flaky run is
// base-gate; (4) red on base logs only unproven and tip-red; (5) the secret row has paths and rule names and never the
// matched value; (6) the fix links and the QA deviation are built from ids, never from a title or the owner's text;
// (7) record never throws: a failed write or build gives one WARNING, success gives nothing; (8) `once` skips a report
// the log already has (the same source, task, place and excerpt).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const S = require('../../../../plugin/scripts/orchestrator/lib/findingSources.js') as any;
const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLog.js') as any;
const FSIG = require('../../../../plugin/scripts/orchestrator/lib/failureSignature.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = Date.parse('2026-11-16T10:00:00Z');
const row = (x: object) => FL.makeRow(x, { now: NOW, seq: 1 });

describe('the time log sources', () => {
  it('a red gate row gives one row per red command with the inspection signature', () => {
    const gate = { event: 'gate', time: '2026-11-16T09:00:00Z', track: 'A', failed: ['npm test', 'npm run lint'], errors: { 'npm test': 'FAIL src/a.test.ts' } };
    const inputs = S.fromGateRow(gate);
    expect(inputs).toHaveLength(2);
    const sig = FSIG.fromGateRow(gate);
    const r = row(inputs[0]);
    expect(r).toMatchObject({ caught_by: 'gate', severity: 'M', class: 'other', task: 'A', signature: sig[0].id, counts: false });
    expect(r.excerpt).toContain('npm test');
    expect(row(inputs[1]).excerpt).toBe('npm run lint: red');
    expect(S.fromGateRow({ event: 'gate', failed: [] })).toEqual([]);
  });

  it('a flaky row is L; the base gate run is base-gate, a track run is gate', () => {
    const track = S.fromFlakyRow({ event: 'flakyGate', commands: ['npm test'], source: 'track gate (quick)', task: 'A' });
    expect(row(track[0])).toMatchObject({ caught_by: 'gate', severity: 'L', task: 'A', counts: false });
    const base = S.fromFlakyRow({ event: 'flakyGate', commands: ['npm test'], source: 'base gate' });
    expect(base[0].caught_by).toBe('base-gate');
    expect(S.fromFlakyRow({ event: 'flakyGate', commands: [] })).toEqual([]);
  });

  it('a failed CI check gives one row per job; infra and green give nothing', () => {
    const ci = { event: 'ciWatch', verdict: 'check', sha: 'abc1234', task: 'CI-abc1234', failures: [{ name: 'ci: CI / test / Run', excerpt: 'FAIL a.test.ts' }] };
    const r = row(S.fromCiRow(ci)[0]);
    expect(r).toMatchObject({ caught_by: 'ci', severity: 'M', task: 'CI-abc1234', signature: FSIG.fromCiRow(ci)[0].id });
    expect(S.fromCiRow({ ...ci, verdict: 'infra' })).toEqual([]);
    expect(S.fromTimeRow({ event: 'ciWatch', verdict: 'green' })).toEqual([]);
    expect(S.fromTimeRow({ event: 'baseGate', ok: false })).toEqual([]);
  });
});

describe('the task sources', () => {
  it('a base fix is H with a signature and the merge that made it red', () => {
    const r = row(S.baseFix({ run: { failed: 'npm test', tail: ['Error: boom 42'] }, causeId: 'A', madeRedBy: { task: 'A' } }));
    expect(r).toMatchObject({ caught_by: 'base-gate', severity: 'H', task: 'A', cause_task: 'A', counts: false });
    expect(r.signature).toMatch(/^[0-9a-f]{12}$/);
  });

  it('a red done command is M, a tampered one H, a green one nothing', () => {
    expect(row(S.doneCheck({ id: 'A', command: 'npm test', run: { ok: false, tail: ['Error: x'] } }))).toMatchObject({ caught_by: 'done-check', severity: 'M', task: 'A' });
    expect(S.doneCheck({ id: 'A', command: 'npm test', run: { ok: false, tail: [] }, tamperReason: 'a hook changed' }).severity).toBe('H');
    expect(S.doneCheck({ id: 'A', command: 'npm test', run: { ok: true, tail: [] } })).toBeNull();
  });

  it('red on base logs unproven and tip-red only', () => {
    const r = row(S.redOnBase({ id: 'A', record: { verdict: 'unproven', files: [{ path: 'src/a.test.ts', base: 'green' }] } }));
    expect(r).toMatchObject({ caught_by: 'red-on-base', severity: 'L', test_added: { verdict: 'unproven', files: ['src/a.test.ts'] }, where: { files: ['src/a.test.ts'] } });
    expect(r).toMatchObject({ fix: null, status: null });
    expect(S.redOnBase({ id: 'A', record: { verdict: 'tip-red', files: [] } }).severity).toBe('M');
    for (const verdict of ['proven', 'no-tests', 'tests-only', 'error']) expect(S.redOnBase({ id: 'A', record: { verdict } })).toBeNull();
  });

  it('a fix without a proven red test is a row marked fixed without test (step 6), also for no-tests', () => {
    const none = row(S.redOnBase({ id: 'F', record: { verdict: 'no-tests', files: [] }, task: { id: 'F', fixes: ['A'] }, fix: 'fixes' }));
    expect(none).toMatchObject({ caught_by: 'red-on-base', severity: 'M', task: 'F', cause_task: 'A', fix: 'fixes', status: 'fixed-without-test' });
    expect(none.test_added).toEqual({ verdict: 'no-tests', files: [] });
    const qa = row(S.redOnBase({ id: 'A-QA1', record: { verdict: 'unproven', files: [{ path: 'src/a.test.ts', base: 'green' }] }, task: { id: 'A-QA1', qa_original: 'A', fixes: ['A'] }, fix: 'qa' }));
    expect(qa).toMatchObject({ severity: 'M', cause_task: 'A', fix: 'qa', status: 'fixed-without-test', test_added: { verdict: 'unproven', files: ['src/a.test.ts'] } });
    // A proven fix is no failure: no row.
    expect(S.redOnBase({ id: 'F', record: { verdict: 'proven', files: [] }, task: { id: 'F', fixes: ['A'] }, fix: 'fixes' })).toBeNull();
    // A GATE-line fix carries the verdict on its own GATE row, so red on base adds none of its own.
    expect(S.redOnBase({ id: 'G', record: { verdict: 'no-tests', files: [] }, task: { id: 'G' }, fix: 'gate-line' })).toBeNull();
  });

  it('the GATE row carries the red on base verdict when there is one', () => {
    const gate = { title: 'unchecked error or result', where: 'src/a.ts:12', class: 'unchecked-error', text: 'the save result was ignored' };
    const r = row(S.gateLine({ id: 'G', gate, record: { verdict: 'unproven', files: [{ path: 'src/a.test.ts', base: 'green' }] } }));
    expect(r).toMatchObject({ caught_by: 'gate-line', class: 'unchecked-error', fix: 'gate-line', status: 'fixed-without-test' });
    expect(r.test_added).toEqual({ verdict: 'unproven', files: ['src/a.test.ts'] });
    expect(row(S.gateLine({ id: 'G', gate, record: { verdict: 'proven', files: [] } }))).toMatchObject({ fix: 'gate-line', status: null });
    expect(row(S.gateLine({ id: 'G', gate }))).toMatchObject({ test_added: null, status: null });
  });

  it('test weakening is its own source, with the event for the rule and never a marker line', () => {
    const weak = {
      deleted: [{ path: 'src/old.test.ts', movedTo: null }],
      markers: [{ path: 'src/a.test.ts', family: 'jest', kind: 'skip', line: "it.skip('secret stuff', () => {})" }],
      emptied: [],
      testsRemoved: 1,
      testsAdded: 0,
    };
    const x = S.testWeakening({ id: 'A', weak });
    expect(x.rule_hints).toEqual({ event: 'test-weakening' });
    const r = row(x);
    expect(r).toMatchObject({ caught_by: 'test-weakening', severity: 'M', task: 'A', where: { files: ['src/old.test.ts', 'src/a.test.ts'] } });
    expect(r.excerpt).toMatch(/1 skip marker/);
    expect(r.excerpt).toMatch(/1 deleted test file/);
    expect(r.excerpt).not.toMatch(/secret stuff/);
    expect(S.testWeakening({ id: 'A', weak: { deleted: [], markers: [], emptied: [], testsRemoved: 0, testsAdded: 0 } })).toBeNull();
    expect(S.testWeakening({ id: 'A', weak: null })).toBeNull();
  });

  it('the test weakening row gets the class test-weakening from the rule register when it is written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tw-'));
    try {
      const weak = { deleted: [], markers: [{ path: 'src/a.test.ts', family: 'jest', kind: 'focus', line: 'x' }], emptied: [], testsRemoved: 0, testsAdded: 0 };
      const out = S.record(S.testWeakening({ id: 'A', weak }), { root: dir, warn: () => {} });
      expect(out).toEqual({ written: 1, failed: 0 });
      expect(FL.read(dir).rows).toMatchObject([{ caught_by: 'test-weakening', class: 'test-weakening', class_source: 'rule' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('the secret row has the paths and the rule names, never a value', () => {
    const found = { count: 2, hits: [{ file: 'src/k.ts', line: 3, rule: 'aws-access-key' }, { file: 'src/j.ts', line: 9, rule: 'aws-access-key' }] };
    const r = row(S.secretFound({ id: 'A', found }));
    expect(r).toMatchObject({ caught_by: 'secret-scan', severity: 'H', where: { files: ['src/k.ts', 'src/j.ts'], line: null } });
    expect(r.excerpt).toBe('2 secret hit(s) at receive (rules: aws-access-key)');
    expect(S.secretFound({ id: 'A', found: { hits: [] } })).toBeNull();
  });

  it('the GATE line keeps its class and place', () => {
    const r = row(S.gateLine({ id: 'A', gate: { title: 'unchecked error or result', where: 'src/a.ts:12', class: 'unchecked-error', text: 'the save result was ignored' } }));
    expect(r).toMatchObject({ caught_by: 'gate-line', class: 'unchecked-error', class_source: 'agent', where: { files: ['src/a.ts'], line: 12 }, counts: true });
    expect(row(S.gateLine({ id: 'A', gate: { title: 'old free text', where: null } }))).toMatchObject({ class: 'other', excerpt: 'old free text' });
  });

  it('finding, fixes and QA: the cause, and ids instead of free text', () => {
    expect(row(S.finding({ title: 'the cache is never cleared', task: 'A', files: ['src/c.ts'], causes: ['B'] }))).toMatchObject({ caught_by: 'finding', task: 'A', cause_task: 'B' });
    const fx = S.fixLinks({ id: 'B-FIX', fixes: ['B', 'C', 'B-FIX'] });
    expect(fx.map((x: { cause_task: string }) => x.cause_task)).toEqual(['B', 'C']);
    expect(row(fx[0])).toMatchObject({ caught_by: 'post-merge', task: 'B-FIX', excerpt: 'fix task B-FIX fixes B, a defect after merge' });
    expect(row(S.qaDeviation({ id: 'B', fixId: 'B-QA1' }))).toMatchObject({ caught_by: 'qa', task: 'B-QA1', cause_task: 'B', excerpt: 'QA deviation on B, fix task B-QA1' });
  });
});

describe('the rule hints (lib/failureRules.js)', () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const FR = require('../../../../plugin/scripts/orchestrator/lib/failureRules.js') as any;
  const ruled = (x: object) => FR.applyRules(null, x).input;

  it('each source passes what it saw, so a rule gives the class when the row is made', () => {
    const gate = { event: 'gate', time: '2026-11-16T09:00:00Z', track: 'A', failed: ['npx tsc --noEmit'], errors: { 'npx tsc --noEmit': 'src/a.ts(3,1): error TS2532: Object is possibly undefined.' } };
    expect(ruled(S.fromGateRow(gate)[0])).toMatchObject({ class: 'null-undefined', class_source: 'rule' });
    const flaky = { event: 'flakyGate', commands: ['npm test'], source: 'track gate (quick)', task: 'A' };
    expect(ruled(S.fromFlakyRow(flaky)[0])).toMatchObject({ class: 'test-weakening', class_source: 'rule' });
    expect(ruled(S.baseFix({ run: { failed: 'npm run build', tail: ['exit 1'] } }))).toMatchObject({ class: 'dependency-build' });
    expect(ruled(S.doneCheck({ id: 'A', command: 'npx tsc', run: { ok: false, tail: ['Found 2 errors.'] } }))).toMatchObject({ class: 'contract-drift' });
    expect(ruled(S.redOnBase({ id: 'A', record: { verdict: 'unproven', files: [] } }))).toMatchObject({ class: 'test-weakening' });
    // tip-red says the new tests fail on the tip: that names no class.
    expect(ruled(S.redOnBase({ id: 'A', record: { verdict: 'tip-red', files: [] } })).class).toBe('other');
    const found = { count: 1, hits: [{ file: 'src/k.ts', line: 3, rule: 'aws-access-key' }] };
    expect(ruled(S.secretFound({ id: 'A', found }))).toMatchObject({ class: 'secret-leak', class_source: 'rule' });
  });

  it("the GATE line's own class stands over a rule", () => {
    const gate = { title: 'x', where: 'src/a.ts:12', class: 'unchecked-error', text: 'the save result was ignored' };
    expect(ruled(S.gateLine({ id: 'A', gate }))).toMatchObject({ class: 'unchecked-error', class_source: 'agent' });
  });
});

describe('record', () => {
  it('writes each input and says nothing on success', () => {
    const seen: object[] = [];
    const warn: string[] = [];
    const r = S.record([{ a: 1 }, null, { b: 2 }], { append: (_root: unknown, x: object) => seen.push(x), warn: (l: string) => warn.push(l) });
    expect(r).toEqual({ written: 2, failed: 0 });
    expect(seen).toHaveLength(2);
    expect(warn).toEqual([]);
  });

  it('once: the same report again adds no row, another one does', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-finding-sources-'));
    const before = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = root;
    try {
      const gate = { title: 'unchecked error or result', where: 'src/a.ts:12', class: 'unchecked-error', text: 'the save result was ignored' };
      expect(S.record(S.gateLine({ id: 'A', gate }), { once: true }).written).toBe(1);
      expect(S.record(S.gateLine({ id: 'A', gate }), { once: true }).written).toBe(0);
      expect(S.record(S.gateLine({ id: 'B', gate }), { once: true }).written).toBe(1);
      // Without once (a gate that ran again) every call is a row.
      expect(S.record(S.gateLine({ id: 'A', gate })).written).toBe(1);
      expect(FL.read(null).rows.map((r: { task: string }) => r.task)).toEqual(['A', 'B', 'A']);
    } finally {
      if (before === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = before;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('each source sets the stage it knows, and null where it cannot tell (GF-1)', () => {
    const gate = { event: 'gate', track: 'A', failed: ['npm test'] };
    // A gate row alone does not say where it ran: null. The caller that knows passes it.
    expect(row(S.fromGateRow(gate)[0]).stage).toBeNull();
    expect(row(S.fromTimeRow(gate, { stage: 'track-gate' })[0]).stage).toBe('track-gate');
    expect(S.gateStage({ mainTree: false })).toBe('track-gate');
    expect(S.gateStage({ mainTree: true, kind: 'quick' })).toBe('merge-gate');
    // The full gate before a batch push in the main checkout is no stage of the list; a guess would be wrong.
    expect(S.gateStage({ mainTree: true, kind: 'full' })).toBeNull();
    expect(S.gateStage({})).toBeNull();
    const flaky = (source: string) => row(S.fromFlakyRow({ event: 'flakyGate', commands: ['npm test'], source })[0]).stage;
    expect(flaky('base gate')).toBe('merge-gate');
    expect(flaky('quick gates after a merge')).toBe('test-after-merge');
    expect(flaky('track gate (quick)')).toBeNull();
    expect(row(S.fromFlakyRow({ event: 'flakyGate', commands: ['npm test'], source: 'track gate (quick)' }, { stage: 'track-gate' })[0]).stage).toBe('track-gate');
    const ci = { event: 'ciWatch', verdict: 'check', sha: 'abc1234', failures: [{ name: 'ci: CI / test / Run', excerpt: 'FAIL' }] };
    expect(row(S.fromCiRow(ci)[0]).stage).toBe('ci');
    expect(row(S.baseFix({ run: { failed: 'npm test', tail: [] } })).stage).toBe('merge-gate');
    const red = { ok: false, tail: ['Error: x'] };
    expect(row(S.doneCheck({ id: 'A', command: 'npm test', run: red, step: 'receive' })).stage).toBe('track-gate');
    expect(row(S.doneCheck({ id: 'A', command: 'npm test', run: red, step: 'merge' })).stage).toBe('merge-gate');
    expect(row(S.doneCheck({ id: 'A', command: 'npm test', run: red })).stage).toBeNull();
    expect(row(S.redOnBase({ id: 'A', record: { verdict: 'tip-red', files: [] } })).stage).toBe('track-gate');
    expect(row(S.secretFound({ id: 'A', found: { hits: [{ file: 'a.ts', line: 1, rule: 'r' }] } })).stage).toBe('track-gate');
    const weak = { deleted: [{ path: 'src/a.test.ts', movedTo: null }], markers: [], emptied: [] };
    expect(row(S.testWeakening({ id: 'A', weak })).stage).toBe('track-gate');
    // A GATE line names a bug fixed now that was caught at some earlier point; a finding is a track's own note.
    expect(row(S.gateLine({ id: 'G', gate: { where: 'a.ts:1', class: 'x', text: 't' } })).stage).toBeNull();
    expect(row(S.finding({ title: 't' })).stage).toBeNull();
    expect(row(S.fixLinks({ id: 'F', fixes: ['A'] })[0]).stage).toBe('post-merge');
    expect(row(S.qaDeviation({ id: 'A', fixId: 'A-QA1' })).stage).toBe('qa');
  });

  it('the one-time import places old rows only where the source or the time log makes it certain (GF-1)', () => {
    const at = (s: number) => new Date(Date.parse('2026-11-16T10:00:00Z') + s * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const gate = (branch: string, kind: string, t: number) => ({ event: 'gate', time: at(t), track: 'A', branch, kind, failed: ['npm test'], errors: { 'npm test': 'FAIL x' } });
    const sig = FSIG.fromGateRow(gate('queue/A', 'quick', 0))[0].id;
    const old = (id: string, x: object) => {
      const r = { ...FL.makeRow({ class: 'other', severity: 'M', excerpt: 'e', ...x }, { now: Date.parse(at(1)) }), id };
      delete r.stage;
      return r;
    };
    const rows = [
      old('F-1', { caught_by: 'ci' }),
      old('F-2', { caught_by: 'review:reviewer', round: 1 }),
      old('F-3', { caught_by: 'review:reviewer', round: 3 }),
      old('F-4', { caught_by: 'review:reviewer' }),
      old('F-5', { caught_by: 'gate', task: 'A', signature: sig }),
      old('F-6', { caught_by: 'gate', task: 'B', signature: sig }),
      old('F-7', { caught_by: 'base-gate', severity: 'H', excerpt: 'npm test: red' }),
      old('F-8', { caught_by: 'base-gate', severity: 'L', excerpt: 'flaky: npm test was red, then green' }),
      old('F-9', { caught_by: 'gate-line' }),
      old('F-10', { caught_by: 'secret-scan' }),
      old('F-11', { caught_by: 'done-check' }),
      { ...old('F-12', { caught_by: 'qa' }), stage: 'qa' },
      old('F-13', { caught_by: 'post-merge' }),
    ];
    const timeRows = [gate('queue/A', 'quick', 0), { event: 'gate', time: at(0), track: 'B', branch: 'develop', kind: 'full', failed: ['npm test'], errors: { 'npm test': 'FAIL x' } }];
    const plan = S.stagePlan(rows, timeRows, { prefix: 'queue/', base: 'develop' });
    expect(plan.placed).toEqual([
      { id: 'F-1', stage: 'ci' },
      { id: 'F-2', stage: 'review' },
      { id: 'F-3', stage: 'fix-round' },
      { id: 'F-5', stage: 'track-gate' },
      { id: 'F-7', stage: 'merge-gate' },
      { id: 'F-10', stage: 'track-gate' },
      { id: 'F-13', stage: 'post-merge' },
    ]);
    // F-12 has a stage already; the rest stay null: no round, a full gate in the main checkout, a flaky base row, a
    // GATE line, a done command without its step.
    expect(plan.without).toBe(12);
    expect(plan.unplaced).toBe(5);
    // A merge gate in the main checkout on the base branch.
    const merge = S.stagePlan([old('F-1', { caught_by: 'gate', task: 'A', signature: sig })], [gate('develop', 'quick', 0)], { prefix: 'queue/', base: 'develop' });
    expect(merge.placed).toEqual([{ id: 'F-1', stage: 'merge-gate' }]);
    // Too far apart in time, or two gate rows that disagree: no stage.
    expect(S.stagePlan([old('F-1', { caught_by: 'gate', task: 'A', signature: sig })], [gate('queue/A', 'quick', -900)], { prefix: 'queue/', base: 'develop' }).placed).toEqual([]);
    expect(S.stagePlan([old('F-1', { caught_by: 'gate', task: 'A', signature: sig })], [gate('queue/A', 'quick', 0), gate('develop', 'quick', 0)], { prefix: 'queue/', base: 'develop' }).placed).toEqual([]);
  });

  it('an external finding becomes a review:external row; a half row is refused with one line (XR-2)', () => {
    const x = S.external({ source: 'external:other-tool', stage: 'review', severity: 'M', class: 'unchecked-error', file: 'src/a.ts', line: 4, commit: 'abcdef1', summary: 'the result is ignored' });
    expect(row(x)).toMatchObject({ caught_by: 'review:external:other-tool', stage: 'review', severity: 'M', class: 'unchecked-error', class_source: 'agent', commit: 'abcdef1', where: { files: ['src/a.ts'], line: 4 }, excerpt: 'the result is ignored' });
    const half = { source: 'external:other-tool', stage: 'review', severity: 'M', class: 'x', summary: 's' };
    expect(() => S.external({ ...half, source: 'other-tool' })).toThrow(/source/);
    expect(() => S.external({ ...half, stage: undefined })).toThrow(/stage/);
    expect(() => S.external({ ...half, stage: 'somewhere' })).toThrow(/stage/);
    expect(() => S.external({ ...half, severity: 'X' })).toThrow(/severity/);
    expect(() => S.external({ ...half, class: '' })).toThrow(/class/);
    expect(() => S.external({ ...half, summary: ' ' })).toThrow(/summary/);
    expect(() => S.external({ ...half, commit: 'zz' })).toThrow(/commit/);
    const text = [JSON.stringify(half), '{not json', JSON.stringify({ ...half, severity: 'X' }), '', JSON.stringify({ ...half, summary: 'b' })].join('\n');
    const many = S.externalRows(text);
    expect(many.inputs).toHaveLength(2);
    expect(many.errors).toHaveLength(2);
    expect(many.errors[0]).toMatch(/^line 2: /);
    expect(many.errors[1]).toMatch(/^line 3: .*severity/);
  });

  it('a failed write or build gives one WARNING and never throws', () => {
    const warn: string[] = [];
    const boom = () => {
      throw new Error('disk full');
    };
    expect(S.record([{ a: 1 }, { b: 2 }], { append: boom, warn: (l: string) => warn.push(l) })).toEqual({ written: 0, failed: 2 });
    expect(warn).toEqual(['WARNING: the finding log did not get 2 row(s) (disk full); nothing else changed.']);
    expect(S.record(boom, { warn: (l: string) => warn.push(l) }).failed).toBe(1);
    expect(warn).toHaveLength(2);
    expect(() => S.record([{ a: 1 }], { append: boom, warn: boom })).not.toThrow();
  });
});
