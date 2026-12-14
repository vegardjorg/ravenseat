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
