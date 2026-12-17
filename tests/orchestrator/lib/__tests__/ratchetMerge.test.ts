// =============================================================
// ratchetMerge.test.ts: RATCHET-MERGE-1. Two branches that each tighten the same ratchet baseline merge without a
// conflict and keep both tightenings; nothing is ever loosened by the merge. Pure logic (lib/ratchetMerge.js), no git.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RM = require('../../../../plugin/scripts/orchestrator/lib/ratchetMerge.js');

const about = 'SEED-QUEUE-2 ratchet: raw queue.json writes allowed per test file. Only shrinks.';
const text = (files: Record<string, unknown>, extra: Record<string, unknown> = {}) => `${JSON.stringify({ about, files, ...extra }, null, 2)}\n`;
const merged = (b: string, o: string, t: string) => {
  const r = RM.mergeRatchet(b, o, t);
  expect(r.ok, r.reason).toBe(true);
  return JSON.parse(r.text);
};

// The shape of rawQueueSeed.baseline.json, where PRECHECK-GUARDS-1, SEED-QUEUE-4 and SEED-QUEUE-5 met on 14.12.
const BASE = { 'a/queueBaseGate.test.ts': 2, 'a/queueClient.test.ts': 1, 'a/queueDecide.test.ts': 7, 'a/runOnce.test.ts': 1 };

describe('ratchet baseline files are recognised', () => {
  it('*.baseline.json anywhere, nothing else', () => {
    expect(RM.isRatchetBaseline('tests/orchestrator/__tests__/redteam/rawQueueSeed.baseline.json')).toBe(true);
    expect(RM.isRatchetBaseline('x\\y\\e2eFiles.baseline.json')).toBe(true);
    expect(RM.isRatchetBaseline('queue.config.json')).toBe(false);
    expect(RM.isRatchetBaseline('plugin/locales/en.json')).toBe(false);
    expect(RM.isRatchetBaseline('baseline.json.bak')).toBe(false);
  });
});

describe('two tightenings of one baseline merge into both (RATCHET-MERGE-1)', () => {
  it('neighbouring entries tightened on each side (the conflict git gives) keep both', () => {
    const ours = text({ ...BASE, 'a/queueBaseGate.test.ts': 1 });
    const { 'a/queueClient.test.ts': _gone, ...rest } = BASE;
    const theirs = text(rest);
    expect(merged(text(BASE), ours, theirs).files).toEqual({ 'a/queueBaseGate.test.ts': 1, 'a/queueDecide.test.ts': 7, 'a/runOnce.test.ts': 1 });
  });

  it('the same entry lowered on both sides keeps the stricter value', () => {
    const r = merged(text(BASE), text({ ...BASE, 'a/queueDecide.test.ts': 6 }), text({ ...BASE, 'a/queueDecide.test.ts': 5 }));
    expect(r.files['a/queueDecide.test.ts']).toBe(5);
  });

  it('an entry removed on one side stays removed when the other side lowered it', () => {
    const { 'a/queueDecide.test.ts': _gone, ...rest } = BASE;
    const r = merged(text(BASE), text(rest), text({ ...BASE, 'a/queueDecide.test.ts': 3 }));
    expect(r.files).not.toHaveProperty('a/queueDecide.test.ts');
  });

  it('never loosens: no merged value is above what either side allowed', () => {
    const ours = { ...BASE, 'a/queueBaseGate.test.ts': 1, 'a/queueDecide.test.ts': 6 };
    const theirs = { ...BASE, 'a/runOnce.test.ts': 0, 'a/queueDecide.test.ts': 4 };
    const r = merged(text(BASE), text(ours), text(theirs)).files;
    for (const [k, v] of Object.entries(r)) expect(v as number).toBeLessThanOrEqual(Math.min(ours[k as keyof typeof ours], theirs[k as keyof typeof theirs]));
  });

  it('an entry a side added (a new file with its own count) is kept', () => {
    const r = merged(text(BASE), text({ ...BASE, 'a/new.test.ts': 1 }), text({ ...BASE, 'a/runOnce.test.ts': 0 }));
    expect(r.files['a/new.test.ts']).toBe(1);
    expect(r.files['a/runOnce.test.ts']).toBe(0);
    expect(r.about).toBe(about);
  });

  it('a total max: a raise with a reason and a lowering are both applied, and both reasons kept', () => {
    const base = { about: 'E2E-RATCHET-1', max: 370, reasons: [{ file: 'a.e2e.ts', reason: 'one' }] };
    const ours = { ...base, max: 369 };
    const theirs = { ...base, max: 371, reasons: [...base.reasons, { file: 'b.e2e.ts', reason: 'two' }] };
    const r = merged(JSON.stringify(base), JSON.stringify(ours), JSON.stringify(theirs));
    expect(r.max).toBe(370);
    expect(r.reasons.map((x: { file: string }) => x.file)).toEqual(['a.e2e.ts', 'b.e2e.ts']);
    expect(merged(JSON.stringify(base), JSON.stringify({ ...base, max: 368 }), JSON.stringify(ours)).max).toBe(368);
  });

  it('entries with a count and a reason (renameAllowed) merge per field', () => {
    const base = { files: { 'x.js': { count: 3, why: 'w' }, 'y.js': { count: 1, why: 'v' } } };
    const ours = { files: { 'x.js': { count: 2, why: 'w' }, 'y.js': { count: 1, why: 'v' } } };
    const theirs = { files: { 'x.js': { count: 3, why: 'w' } } };
    expect(merged(JSON.stringify(base), JSON.stringify(ours), JSON.stringify(theirs))).toEqual({ files: { 'x.js': { count: 2, why: 'w' } } });
  });

  it('keeps CRLF line ends when the base branch has them', () => {
    const r = RM.mergeRatchet(text(BASE), text({ ...BASE, 'a/runOnce.test.ts': 0 }).replace(/\n/g, '\r\n'), text({ ...BASE, 'a/queueDecide.test.ts': 6 }));
    expect(r.text).toMatch(/\r\n/);
    expect(r.text).not.toMatch(/[^\r]\n/);
  });
});

describe('what stays a conflict by hand', () => {
  it('a text both sides changed differently, a key both added with different counts, a side that does not parse', () => {
    expect(RM.mergeRatchet(text(BASE), JSON.stringify({ about: 'one', files: BASE }), JSON.stringify({ about: 'two', files: BASE })).ok).toBe(false);
    expect(RM.mergeRatchet(text(BASE), text({ ...BASE, 'n.ts': 1 }), text({ ...BASE, 'n.ts': 2 })).ok).toBe(false);
    const bad = RM.mergeRatchet(text(BASE), '{ "files": ', text(BASE));
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/does not parse/);
  });
});

// ---- FRICTION-SMALL-1: the merge checks a granted baseline; a lowered count passes, a raised one stops for the owner ----
describe('ratchetRaises and raisedBaselines (the counts a branch raises)', () => {
  it('a lowered count, a removed entry and a changed reason text raise nothing', () => {
    const lower = { ...BASE, 'a/queueDecide.test.ts': 5 };
    delete (lower as Record<string, number>)['a/runOnce.test.ts'];
    expect(RM.ratchetRaises(text(BASE), text(lower))).toEqual([]);
    expect(RM.ratchetRaises(text({ f: { count: 2, why: 'x' } }), text({ f: { count: 1, why: 'y, reworded' } }))).toEqual([]);
    expect(RM.ratchetRaises(JSON.stringify({ max: 10, reasons: [] }), JSON.stringify({ max: 9, reasons: [{ file: 'a', reason: 'b' }] }))).toEqual([]);
  });

  it('a raised count, a new counted entry and a raised max are each named', () => {
    const r = RM.ratchetRaises(text(BASE), text({ ...BASE, 'a/queueClient.test.ts': 2, 'a/new.test.ts': 1 }));
    expect(r).toEqual(['files.a/queueClient.test.ts: 1 -> 2', 'files.a/new.test.ts: added (1)']);
    expect(RM.ratchetRaises(JSON.stringify({ max: 10 }), JSON.stringify({ max: 11 }))).toEqual(['max: 10 -> 11']);
    expect(RM.ratchetRaises(text({ f: { count: 1 } }), text({ f: { count: 3 } }))).toEqual(['files.f.count: 1 -> 3']);
  });

  it('a new or deleted baseline raises nothing; a tip that does not parse is a stop (fail closed)', () => {
    expect(RM.ratchetRaises(null, text(BASE))).toEqual([]);
    expect(RM.ratchetRaises(text(BASE), null)).toEqual([]);
    expect(RM.ratchetRaises(text(BASE), '{ "files": ')[0]).toMatch(/does not parse/);
  });

  it('raisedBaselines keeps only ratchet baselines that raise', () => {
    const entries = [
      { path: 'x/a.baseline.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 0 }) },
      { path: 'x/b.baseline.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 4 }) },
      { path: 'x/c.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 4 }) },
    ];
    expect(RM.raisedBaselines(entries)).toEqual([{ path: 'x/b.baseline.json', raises: ['files.a/runOnce.test.ts: 1 -> 4'] }]);
  });
});

describe('checkBaselinesAtMerge (the merge step, with a fake git)', () => {
  const BL = 'tests/guards/x.baseline.json';
  /** A fake git: the diff names, the merge base and two versions of the baseline. */
  const fakeGit = (tipText: string) => (...args: string[]) => {
    if (args[0] === 'diff') return { status: 0, stdout: `${BL}\0src/a.js\0` };
    if (args[0] === 'merge-base') return { status: 0, stdout: 'fork\n' };
    if (args[0] === 'show') return args[1] === `fork:${BL}` ? { status: 0, stdout: text(BASE) } : { status: 0, stdout: tipText };
    return { status: 1, stdout: '' };
  };
  const quiet = () => {
    const err = console.error;
    const log = console.log;
    const lines: string[] = [];
    console.error = (s: string) => lines.push(s);
    console.log = (s: string) => lines.push(s);
    return { lines, restore: () => ((console.error = err), (console.log = log)) };
  };

  it('a lowered baseline passes: no stop, nothing printed', () => {
    const exits: number[] = [];
    const q = quiet();
    try {
      const r = RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 3 })), exit: (c: number) => exits.push(c) });
      expect(r).toEqual([]);
    } finally {
      q.restore();
    }
    expect(exits).toEqual([]);
    expect(q.lines).toEqual([]);
  });

  it('a raised count stops for the owner (exit 4) and names the count; --allow-guard prints it and logs the override', () => {
    const exits: number[] = [];
    const rows: object[] = [];
    const raised = text({ ...BASE, 'a/queueDecide.test.ts': 8 });
    const q = quiet();
    try {
      RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(raised), exit: (c: number) => exits.push(c) });
      RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(raised), allowGuard: true, log: (row: object) => rows.push(row), exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4]);
    expect(q.lines[0]).toMatch(/RATCHET BASELINE: queue\/X raises counts/);
    expect(q.lines[0]).toMatch(/files\.a\/queueDecide\.test\.ts: 7 -> 8/);
    expect(q.lines[0]).toMatch(/--allow-guard/);
    expect(q.lines[1]).toMatch(/OVERRIDDEN \(--allow-guard\)/);
    expect(rows).toEqual([expect.objectContaining({ event: 'guard-overridden', branch: 'queue/X', baselines: [BL] })]);
  });

  it('a branch without a baseline change, or a diff git cannot give, is left alone', () => {
    const exits: number[] = [];
    const none = () => ({ status: 0, stdout: 'src/a.js\0' });
    expect(RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: none, exit: (c: number) => exits.push(c) })).toEqual([]);
    expect(RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: () => ({ status: 128, stdout: '' }), exit: (c: number) => exits.push(c) })).toEqual([]);
    expect(exits).toEqual([]);
  });
});
