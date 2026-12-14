// =============================================================
// suiteMetric.test.mjs: scripts/suite-metric.mjs, full-suite time per release (SUITE-METRIC).
//
// Why: the suite time is the shared budget of every gate; these lock which rows count (green full gates, suite step
// only), how rows fall into releases, and the budget verdict. Pure functions only: no git, no files, no process.
// =============================================================
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { budgetVerdict, byRelease, lines, logFiles, logPath, parseArgs, parseRows, quantile, suiteSeconds, UNRELEASED } from '../suite-metric.mjs';

const gate = (time, suite, extra = {}) => ({
  event: 'gate',
  kind: 'full',
  ok: true,
  time,
  durations: { 'npm run lint': 5, 'node scripts/test-phases.mjs': suite, 'npm run redteam': 12 },
  ...extra,
});
const TAGS = [
  { name: 'v0.2.0', time: '2026-12-05T12:00:00+01:00' },
  { name: 'v0.1.0', time: '2026-12-01T12:00:00+01:00' },
];

describe('suiteSeconds', () => {
  it('counts the suite step of a green full gate, not lint or redteam', () => {
    expect(suiteSeconds(gate('2026-12-01T00:00:00Z', 600))).toBe(600);
  });

  it('leaves out red, quick, non-gate rows and rows with no suite step', () => {
    expect(suiteSeconds(gate('2026-12-01T00:00:00Z', 600, { ok: false }))).toBeNull();
    expect(suiteSeconds(gate('2026-12-01T00:00:00Z', 600, { kind: 'quick' }))).toBeNull();
    expect(suiteSeconds({ event: 'load', kind: 'full', ok: true, durations: { vitest: 1 } })).toBeNull();
    expect(suiteSeconds({ event: 'gate', kind: 'full', ok: true, durations: { 'npm run lint': 5 } })).toBeNull();
    expect(suiteSeconds({ event: 'gate', kind: 'full', ok: true })).toBeNull();
  });

  it('adds several suite commands (a split suite)', () => {
    const row = { event: 'gate', kind: 'full', ok: true, durations: { 'npx vitest run a': 100, 'npm test': 50, 'npm run lint': 9 } };
    expect(suiteSeconds(row)).toBe(150);
  });
});

describe('byRelease', () => {
  it('puts each run in the first release tagged at or after it, then unreleased, oldest first', () => {
    const rows = [
      gate('2026-11-30T10:00:00Z', 1500),
      gate('2026-11-30T11:00:00Z', 1500),
      gate('2026-12-03T10:00:00Z', 1800),
      gate('2026-12-10T10:00:00Z', 2280),
      { event: 'gate', kind: 'full', ok: false, time: '2026-12-10T11:00:00Z', durations: { vitest: 99999 } },
    ];
    const r = byRelease(rows, TAGS);
    expect(r.map((x) => x.release)).toEqual(['v0.1.0', 'v0.2.0', UNRELEASED]);
    expect(r.map((x) => x.runs)).toEqual([2, 1, 1]);
    expect(r[0].change_pct).toBeNull();
    expect(r[1].change_pct).toBe(20);
    expect(r[2].change_pct).toBe(27);
  });

  it('leaves out releases with no runs and rows with a broken time', () => {
    const r = byRelease([gate('2026-12-03T10:00:00Z', 60), gate('not a time', 60)], TAGS);
    expect(r).toEqual([{ release: 'v0.2.0', runs: 1, median_s: 60, p85_s: 60, max_s: 60, change_pct: null }]);
  });

  it('median, p85 and max per release', () => {
    const rows = [100, 200, 300, 400, 500, 600, 700].map((s, i) => gate(`2026-11-2${i}T00:00:00Z`, s));
    const [r] = byRelease(rows, TAGS);
    expect(r).toMatchObject({ runs: 7, median_s: 400, p85_s: 600, max_s: 700 });
  });
});

describe('helpers', () => {
  it('quantile is nearest rank, null on an empty list', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('parseRows skips broken lines', () => {
    expect(parseRows('{"a":1}\n{broken\n\n{"b":2}\r\n')).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('budgetVerdict judges the newest release against the median budget', () => {
    const rel = byRelease([gate('2026-11-30T10:00:00Z', 1500), gate('2026-12-10T10:00:00Z', 2400)], TAGS);
    expect(budgetVerdict(rel, 30)).toEqual({ release: UNRELEASED, median_s: 2400, budget_s: 1800, over: true });
    expect(budgetVerdict(rel, 45)?.over).toBe(false);
    expect(budgetVerdict(rel, null)).toBeNull();
    expect(budgetVerdict([], 30)).toBeNull();
  });

  it('lines prints one row per release and the budget line', () => {
    const rel = byRelease([gate('2026-11-30T10:00:00Z', 1500), gate('2026-12-03T10:00:00Z', 1800)], TAGS);
    const out = lines(rel, budgetVerdict(rel, 25));
    expect(out).toHaveLength(5);
    expect(out[2]).toContain('v0.1.0');
    expect(out[3]).toContain('30.0 min');
    expect(out[3]).toContain('+20%');
    expect(out[4]).toBe('Budget: v0.2.0 median 30.0 min against 25.0 min: OVER budget.');
    expect(lines([])[0]).toMatch(/no green full gate/);
  });

  it('logPath: --log first, then QUEUE_TIME_LOG, then the data folder', () => {
    expect(logPath('/r', { log: 'x.jsonl', env: {} })).toBe(path.resolve('x.jsonl'));
    expect(logPath('/r', { env: { QUEUE_TIME_LOG: '/t/times.jsonl' } })).toBe('/t/times.jsonl');
    expect(logPath('/no-such-root', { env: {} })).toBe(path.join('/no-such-root', 'scripts/.queue', 'times.jsonl'));
  });

  it('logFiles reads the month archives oldest first, then the log, and nothing else', () => {
    const names = ['times.jsonl', 'times-2026-12.jsonl', 'times-2026-11.jsonl', 'times-2026-11-2.jsonl', 'test-file-times.jsonl', 'times.jsonl.starts.idx'];
    expect(logFiles(names, 'times.jsonl')).toEqual(['times-2026-11-2.jsonl', 'times-2026-11.jsonl', 'times-2026-12.jsonl', 'times.jsonl']);
    expect(logFiles([], 'other.jsonl')).toEqual(['other.jsonl']);
  });

  it('parseArgs reads the flags and refuses an unknown one', () => {
    expect(parseArgs(['--budget', '30', '--check', '--last', '3', '--json'])).toEqual({ log: null, last: 3, budget: 30, check: true, json: true });
    expect(() => parseArgs(['--nope'])).toThrow(/unknown argument/);
  });
});
