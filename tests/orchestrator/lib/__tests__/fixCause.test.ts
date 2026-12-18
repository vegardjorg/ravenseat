// =============================================================
// fixCause.test.ts: the root cause of a fix round (FIXCAUSE-1, lib/fixRound.js).
//
// Locks: (1) the fixed list of root cause keys, apart from roundCause.js CAUSES; (2) the flag value `<key>[,<key>]`
// is parsed, deduplicated, and an unknown key is refused with the list; (3) the hint line printed without a cause;
// (4) the count of fix rounds per root cause over a window, for the stats rounds view.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const FR = require('../../../../plugin/scripts/orchestrator/lib/fixRound.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const KEYS = ['ownership', 'failure-path', 'mirror-file', 'caller-wiring', 'guard-bypass', 'test-gap', 'mission-gap', 'ci-only', 'other'];

describe('ROOT_CAUSES', () => {
  it('is the fixed list of readable keys, each with a meaning', () => {
    expect(FR.ROOT_CAUSE_KEYS).toEqual(KEYS);
    for (const k of KEYS) expect(typeof FR.ROOT_CAUSES[k]).toBe('string');
    expect(Object.isFrozen(FR.ROOT_CAUSES)).toBe(true);
  });
});

describe('parseRootCause', () => {
  it('takes one key or two, trimmed and deduplicated; no value is no cause', () => {
    expect(FR.parseRootCause('mirror-file')).toEqual({ ok: true, keys: ['mirror-file'] });
    expect(FR.parseRootCause('mirror-file, test-gap,mirror-file')).toEqual({ ok: true, keys: ['mirror-file', 'test-gap'] });
    expect(FR.parseRootCause(null)).toEqual({ ok: true, keys: [] });
    expect(FR.parseRootCause(undefined)).toEqual({ ok: true, keys: [] });
  });

  it('refuses an unknown or empty key with the list of keys', () => {
    for (const v of ['mirror', 'mirror-file,nope', '', 'test-gap,', 'review-H']) {
      const r = FR.parseRootCause(v);
      expect(r.ok, v).toBe(false);
      expect(r.error).toContain(KEYS.join(', '));
    }
    expect(FR.parseRootCause('mirror-file,nope').error).toContain('"nope"');
    expect(FR.parseRootCause('').error).toContain('(empty)');
  });
});

describe('fixRoundRow rootCause', () => {
  it('carries the root cause keys when given, and leaves the field out otherwise', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
    const ER = require('../../../../plugin/scripts/orchestrator/lib/eventRows.js') as any;
    expect(ER.fixRoundRow({ time: 0, task: 'A', reason: 'fix', round: 1, rootCause: ['mirror-file', 'test-gap'] }).rootCause).toEqual([
      'mirror-file',
      'test-gap',
    ]);
    expect('rootCause' in ER.fixRoundRow({ time: 0, task: 'A', reason: 'fix', round: 1 })).toBe(false);
  });
});

describe('rootCauseHint', () => {
  it('is one line naming the flag and every key', () => {
    const h = FR.rootCauseHint();
    expect(h).not.toMatch(/\n/);
    expect(h).toContain('--root-cause');
    for (const k of KEYS) expect(h).toContain(k);
  });
});

describe('rootCauseSummary and rootCauseLines', () => {
  const T0 = Date.parse('2026-12-18T12:00:00Z');
  const at = (d: number) => new Date(T0 - d * 86_400_000).toISOString();
  const tasks = [
    {
      id: 'A',
      resumed: [
        { round: 1, reason: 'fix', time: at(1), rootCause: ['mirror-file'] },
        { round: 2, reason: 'fix', time: at(2), rootCause: ['mirror-file', 'test-gap'] },
        { round: 3, reason: 'context', time: at(1) },
      ],
    },
    { id: 'B', resumed: [{ round: 1, reason: 'fix', time: at(3), rootCause: ['mirror-file'] }, { round: 2, reason: 'fix', time: at(20) }] },
    { id: 'C' },
  ];

  it('counts fix rounds per cause (two keys count under each), unrecorded ones apart, context rounds not at all', () => {
    const s = FR.rootCauseSummary(tasks);
    expect(s.total).toBe(4);
    expect(s.per).toEqual([
      { cause: 'mirror-file', rounds: 3, tasks: 2 },
      { cause: 'test-gap', rounds: 1, tasks: 1 },
      { cause: 'unrecorded', rounds: 1, tasks: 1 },
    ]);
  });

  it('keeps to the window', () => {
    const s = FR.rootCauseSummary(tasks, { from: T0 - 7 * 86_400_000, to: T0 });
    expect(s.total).toBe(3);
    expect(s.per.find((x: { cause: string }) => x.cause === 'unrecorded')).toBeUndefined();
    expect(FR.rootCauseSummary(tasks, { from: T0 - 1.5 * 86_400_000 }).per).toEqual([{ cause: 'mirror-file', rounds: 1, tasks: 1 }]);
  });

  it('prints one line per cause, or a none line', () => {
    const lines = FR.rootCauseLines(FR.rootCauseSummary(tasks), 'last 30 days');
    expect(lines[0]).toContain('Fix rounds by root cause (last 30 days, 4 round(s)');
    expect(lines.some((l: string) => /mirror-file\s+3 round\(s\) in 2 task\(s\)/.test(l))).toBe(true);
    expect(FR.rootCauseLines(FR.rootCauseSummary([]))).toEqual(['Fix rounds by root cause (all time): none recorded.']);
  });
});
