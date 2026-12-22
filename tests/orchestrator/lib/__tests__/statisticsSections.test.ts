// =============================================================
// statisticsSections.test.ts: the figures for the reworked Statistics tab (lib/statisticsSections.js, steps S2 to S5 of
// plans/stats-vurdering-2026-11-18.md).
//
// What the tests prove:
//   - the context cap is the compaction window from the first Claude Code settings file that sets it, 300k without one,
//   - "waiting on you" counts the open owner questions now and the oldest wait, and warns over 4 h median or 1 day,
//   - the quota is the 7-day percentage against the share of the quota week gone, warn when the pace passes 100 %,
//     and nothing for a reading whose week has reset,
//   - the token mix prices each event's tokens at ITS model (a Haiku agent is not priced as Opus),
//   - the cost per phase per class sums the done tasks' cost.phases, and the fix share is of the whole,
//   - one context point per build agent, "near the cap" over 80 % of the cap,
//   - the machine section counts limited and stopped fills per day, the gate queue wait, and buckets the gate time by
//     the tracks running when the gate started,
//   - the quality section has the gate health and the findings per source and severity, deferred and fixed,
//   - ST-B: the all-in cost per merged task over the page window (usd null without a merged task, the orchestrator
//     share and its warning, the window before), the direct median, the 24 h open-question warning and top.growing,
//   - STATS-QA-DATA-1: the catch report as numbers (H and M apart from L, silent from 50 runs, the attributed share),
//     and the gate load in the machine part of the board's answer.
// =============================================================
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const X = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');

const now = Date.parse('2026-11-18T12:00:00Z');
const iso = (min: number) => new Date(now - min * 60_000).toISOString();
const H = 60;

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  project: 'a',
  title: id,
  class: 'K',
  status: 'done',
  content_min: 60,
  added_at: iso(30 * H),
  started: iso(20 * H),
  delivered: iso(10 * H),
  done: iso(9 * H),
  ...extra,
});

describe('compactWindow', () => {
  it('takes the first settings file with a window, else 300k', () => {
    expect(
      X.compactWindow([
        { name: 'settings.local.json', settings: {} },
        { name: 'settings.json', settings: { autoCompactWindow: 400000 } },
        { name: 'user', settings: { autoCompactWindow: 200000 } },
      ]),
    ).toEqual({ cap: 400000, source: 'settings.json' });
    expect(X.compactWindow([{ name: 'x', settings: null }])).toEqual({ cap: 300000, source: 'default' });
  });
});

describe('top figures', () => {
  const queue = {
    tasks: [
      task('A', { status: 'waiting', waiting_on: ['Q1'], added_at: iso(30 * H), done: undefined }),
      task('B', { status: 'waiting', waiting_on: ['Q2'], added_at: iso(2 * H), done: undefined }),
      task('C', { status: 'waiting', waiting_on: ['Q3'], done: undefined }),
    ],
    resolved: ['Q3'],
    resolutions: {},
    question: {},
  };

  it('counts the open questions and the oldest wait, and warns past a day', () => {
    const out = X.sections({ queue, rows: [], statistics: S.statistics(queue, [], { now }), now });
    expect(out.top.waiting.open).toBe(2);
    expect(out.top.waiting.oldest_min).toBe(30 * H);
    expect(out.top.waiting.warn).toBe(true);
  });

  it('the week quota: used against the week gone, warn when the pace passes 100 %', () => {
    // 3.5 days of 7 gone (reset in 3.5 days), 60 % used: pace 120 %.
    const resets = (now + 3.5 * 86_400_000) / 1000;
    const q = X.weekQuota({ time: iso(5), seven_day: { used_percentage: 60, resets_at: resets } }, now);
    expect(q.elapsed_pct).toBe(50);
    expect(q.pace_pct).toBe(120);
    expect(q.warn).toBe(true);
    expect(X.weekQuota({ seven_day: { used_percentage: 60, resets_at: (now - 1000) / 1000 } }, now)).toBeNull();
  });
});

describe('ST-B: the top tiles\' backend figures over the page window', () => {
  const D = 24 * H;
  // A and B merged 9 h ago (measured 3 and 1 USD), P 10 days ago (5 USD): P is in the 14-day window, and in the
  // window before when the page shows 7 days.
  const queue = { tasks: [task('A', { cost: { usd: 3 } }), task('B', { cost: { usd: 1 } }), task('P', { done: iso(10 * D), cost: { usd: 5 } })] };
  // One orchestrator session: its own cost 1 then 3 (cumulative), both read in the window: 3 USD.
  const session = (min: number, own: number) => ({ time: iso(min), usage_at: iso(min), event: 'session', session_id: 'S', orchestrator: true, usd: own, own_usd: own });
  const sessions = [session(120, 1), session(60, 3)];
  const top = (q: object, extra: Record<string, unknown> = {}) =>
    X.sections({ queue: q, rows: [], statistics: S.statistics(q, [], { now }), now, ...extra }).top;

  it('costAllIn without a merged task: usd null, the orchestrator still in the total and the share', () => {
    const c = top({ tasks: [] }, { eventRows: sessions }).costAllIn;
    expect(c).toMatchObject({ merged: 0, usd: null, total_usd: 3, orchestrator_usd: 3, direct_median: null, previous: null });
    // No subagent cost at all: the orchestrator is the whole measured cost, over the 30 % warning.
    expect(c).toMatchObject({ share_pct: 100, warn: true, warn_pct: 30 });
    // No session: no share and no warning.
    expect(top({ tasks: [] }).costAllIn).toMatchObject({ usd: null, total_usd: 0, share_pct: null, warn: false });
  });

  it('costAllIn: the subagents plus the orchestrator per merged task, the direct median and the window before', () => {
    const c = top(queue, { eventRows: sessions, windowDays: 7 }).costAllIn;
    // 7 days: A and B merged (3 + 1) plus the orchestrator's 3 = 7 over 2 tasks; P alone in the window before is no trend.
    expect(c).toMatchObject({ merged: 2, total_usd: 7, usd: 3.5, orchestrator_usd: 3, direct_median: 2, previous: null });
    // 14 days: P is in the window; nothing merged in the 14 days before it.
    const w = top(queue, { eventRows: sessions }).costAllIn;
    expect(w).toMatchObject({ merged: 3, total_usd: 12, usd: 4, direct_median: 3, previous: null });
  });

  it('STATS-BOARD-NOISE-1: costAllIn.previous only with 5 merged tasks in both windows', () => {
    const merged = (n: number, day: number, usd: number) => Array.from({ length: n }, (_, i) => task(`T${day}-${i}`, { done: iso(day * D), cost: { usd } }));
    const previous = (now_: number, before: number) => top({ tasks: [...merged(now_, 1, 2), ...merged(before, 10, 4)] }, { windowDays: 7 }).costAllIn.previous;
    expect(previous(5, 5)).toBe(4);
    expect(previous(5, 4)).toBeNull();
    expect(previous(4, 5)).toBeNull();
  });

  it('costAllIn: the share stays under the warning when the subagents cost most', () => {
    // A Haiku track for A with 20M output tokens: 10 USD at the Haiku 5 price (0.5 per 1M).
    const rows = [{ time: iso(60), event: 'done', agent_id: 'h1', agent_type: 'track', track: 'A', model: 'claude-haiku-5-5', tokens: { output: 20_000_000 } }];
    const c = X.sections({ queue, rows, eventRows: [...rows, ...sessions], statistics: S.statistics(queue, rows, { now }), now, windowDays: 7 }).top.costAllIn;
    expect(c.total_usd).toBeCloseTo(13, 2);
    expect(c.usd).toBeCloseTo(6.5, 2);
    expect(c.share_pct).toBeCloseTo(23.1, 1);
    expect(c.warn).toBe(false);
  });

  it('waiting.oldest_warn: an open question warns only past 24 h', () => {
    const waitingSince = (min: number) => ({ tasks: [task('W', { status: 'waiting', waiting_on: ['Q1'], added_at: iso(min), done: undefined })] });
    const at = top(waitingSince(24 * H)).waiting;
    expect(at).toMatchObject({ oldest_min: 1440, oldest_warn: false, oldest_warn_min: 1440 });
    expect(top(waitingSince(24 * H + 1)).waiting.oldest_warn).toBe(true);
    expect(top({ tasks: [] }).waiting).toMatchObject({ open: 0, oldest_min: null, oldest_warn: false });
  });

  it('top.growing: queueStatistics\' two-week figure wins; without it, net > 0 in both of the last two weeks', () => {
    const grow = (statistics: object) => X.sections({ queue: { tasks: [] }, rows: [], statistics, now }).top.growing;
    const days = (n: number, first: { in: number; out: number }, last: { in: number; out: number }) =>
      Array.from({ length: n }, (_, i) => (i < n - 7 ? first : last));
    expect(grow({ inOutPerDay: [], keyFigures: { growing: true } })).toBe(true);
    expect(grow({ inOutPerDay: days(14, { in: 2, out: 1 }, { in: 2, out: 1 }), keyFigures: { growing: false } })).toBe(false);
    expect(grow({ inOutPerDay: days(14, { in: 2, out: 1 }, { in: 2, out: 1 }), keyFigures: {} })).toBe(true);
    // In equals out in either week (net 0): not growing.
    expect(grow({ inOutPerDay: days(14, { in: 2, out: 1 }, { in: 1, out: 1 }), keyFigures: {} })).toBe(false);
    expect(grow({ inOutPerDay: days(14, { in: 1, out: 1 }, { in: 2, out: 1 }), keyFigures: {} })).toBe(false);
    // The week before shrank: not growing. Fewer than 14 days: too few for the fallback.
    expect(grow({ inOutPerDay: days(14, { in: 0, out: 1 }, { in: 2, out: 1 }), keyFigures: {} })).toBe(false);
    expect(grow({ inOutPerDay: days(13, { in: 2, out: 1 }, { in: 2, out: 1 }), keyFigures: {} })).toBe(false);
  });
});

describe('cost section', () => {
  const rows = [
    // One Haiku track with 1M output tokens: 0.5 USD at the Haiku 5 price, not 20 USD at Opus 5.5.
    { time: iso(60), event: 'done', agent_id: 'h1', agent_type: 'track', track: 'A', model: 'claude-haiku-5-5', tokens: { output: 1_000_000 }, context: { end: 250_000 }, cache_expiry: 2 },
    { time: iso(30), event: 'done', agent_id: 'o1', agent_type: 'track', track: 'B', model: 'claude-opus-5-5', tokens: { cache_written: 1_000_000 }, context: { end: 100_000 } },
  ];
  const queue = {
    tasks: [
      task('A', { cost: { usd: 3, phases: { build: 2, review: 0.5, fix: 0.5, fix_rounds: 1 } } }),
      task('B', { class: 'D', cost: { usd: 1, phases: { build: 1, review: 0, fix: 0, fix_rounds: 0 } } }),
    ],
  };
  const out = X.sections({ queue, rows, cap: 300000, statistics: S.statistics(queue, rows, { now }), now });

  it('prices each event at its own model', () => {
    const today = out.cost.tokenMix[out.cost.tokenMix.length - 1];
    expect(today.output).toBe(0.5);
    // 1M cache write tokens at the Opus 5.5 5-minute price (4 x 1.25).
    expect(today.cache_write).toBe(5);
    expect(out.cost.cacheWriteShare).toBe(91);
  });

  it('PC-1: 1 h writes on two models are priced at the 1 h price per model, and the mix adds up to the measured USD', () => {
    // Agent m1: two cumulative rows, Opus 5.5 and Sonnet 5.5, all writes 1 h. Agent m2: an older row with the split but
    // no byModel. Before PC-1 every write was priced at Opus's 5 min price: (2.5M + 1M) x $5 = $17.50.
    const mt = (cw1h: number, out = 0) => ({ output: out, cache_written: cw1h, cache_written_5m: 0, cache_written_1h: cw1h });
    const r2 = [
      { time: iso(90), event: 'done', agent_id: 'm1', agent_type: 'track', track: 'M', model: 'claude-opus-5-5', tokens: mt(1_500_000, 100_000),
        byModel: { 'claude-opus-5-5': { turns: 1, tokens: mt(1_000_000, 100_000) }, 'claude-sonnet-5-5': { turns: 1, tokens: mt(500_000) } } },
      { time: iso(60), event: 'done', agent_id: 'm1', agent_type: 'track', track: 'M', model: 'claude-opus-5-5', tokens: mt(2_500_000, 100_000),
        byModel: { 'claude-opus-5-5': { turns: 2, tokens: mt(2_000_000, 100_000) }, 'claude-sonnet-5-5': { turns: 1, tokens: mt(500_000) } } },
      { time: iso(30), event: 'done', agent_id: 'm2', agent_type: 'track', track: 'N', model: 'claude-opus-5-5', tokens: mt(1_000_000) },
    ];
    const q2 = { tasks: [] };
    const o2 = X.sections({ queue: q2, rows: r2, cap: 300000, statistics: S.statistics(q2, r2, { now }), now });
    const sum = (k: string) => o2.cost.tokenMix.reduce((s: number, r: Record<string, number>) => s + (r[k] ?? 0), 0);
    // Opus 2M x $8 + Sonnet 0.5M x $4 + the older row 1M x $8 = $26.
    expect(sum('cache_write')).toBeCloseTo(26, 2);
    expect(sum('output')).toBeCloseTo(2, 2);
    // The bars add up to the measured cost (costOf of the last row per agent).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js');
    const measured = TK.costOf(r2[1]) + TK.costOf(r2[2]);
    expect(sum('input') + sum('output') + sum('cache_read') + sum('cache_write')).toBeCloseTo(measured, 2);
    expect(o2.cost.cacheWriteShare).toBe(93);
  });

  it('sums the phases per class and the fix share', () => {
    expect(out.cost.phases.map((p: { class: string; fix: number }) => [p.class, p.fix])).toEqual([
      ['K', 0.5],
      ['D', 0],
    ]);
    expect(out.cost.fixShare).toBe(13);
  });

  it('cache expiries per day, the most expensive tasks and one context point per track', () => {
    expect(out.cost.cacheExpiry.reduce((s: number, e: { count: number }) => s + e.count, 0)).toBe(2);
    expect(out.cost.expensive[0]).toMatchObject({ id: 'A', usd: 3, fix_rounds: 1, context_max: 250000 });
    expect(out.cost.context.points.map((p: { end: number }) => p.end)).toEqual([100000, 250000]);
    expect(out.cost.context.near).toBe(1);
  });
});

describe('efficiency: the orchestrator part of the all-in cost', () => {
  it('uses the session own_usd, so the subagents in the status line total are not counted again', () => {
    const queue = { tasks: [task('A')] };
    // Status line total 2 -> 10 (it includes the subagents); its own transcript cost 1 -> 3.
    const sessionRow = (min: number, usd: number, own: number) => ({
      time: iso(min),
      usage_at: iso(min),
      event: 'session',
      session_id: 'S',
      orchestrator: true,
      usd,
      own_usd: own,
    });
    const rows = [sessionRow(120, 2, 1), sessionRow(60, 10, 3)];
    const from = now - 14 * 86_400_000;
    const to = now + 1;
    const figures = X.costFigures({ queue, rows, events: [], from, to });
    expect(figures.orchestration).toMatchObject({ usd: 3, gross_usd: 10, own_known: true });
    const block = X.efficiencyBlock({ queue, events: [], from, to, figures });
    const allIn = block.items.find((i: { key: string }) => i.key === 'costAllIn');
    expect(allIn.value).toBe(3);
  });
});

describe('machine section', () => {
  // Two tasks running at the same time from 5 h to 1 h ago; one gate inside that window, one before.
  const queue = {
    tasks: [
      task('A', { started: iso(5 * H), delivered: iso(1 * H) }),
      task('B', { started: iso(5 * H), delivered: iso(1 * H) }),
    ],
  };
  const gateRows = [
    { time: iso(2 * H), event: 'gate', gates: ['test'], failed: [], duration_s: 120, wait_sec: 30, min_free_memory_pct: 22 },
    { time: iso(8 * H), event: 'gate', gates: ['test'], failed: ['test'], duration_s: 60, wait_sec: 0 },
  ];
  const loadRows = [
    { time: iso(3 * H), event: 'load', command: 'fill', limited_by: 'memory', free_memory_pct: 18 },
    { time: iso(2 * H), event: 'load', command: 'start', stopped: true, free_memory_pct: 9 },
    { time: iso(1 * H), event: 'load', command: 'sample', free_memory_pct: 40 },
  ];
  const out = X.sections({ queue, rows: [], gateRows, loadRows, statistics: S.statistics(queue, [], { now }), now });

  it('counts limited and stopped per day and the lowest free memory', () => {
    const today = out.machine.load[out.machine.load.length - 1];
    expect(today).toMatchObject({ rows: 2, limited: 1, stopped: 1, min_free: 9, samples: 1 });
    expect(out.machine.lowestGateFree).toBe(22);
  });

  it('the gate wait and the gate time per number of tracks running', () => {
    expect(out.machine.waitAll).toMatchObject({ p50: 0, p95: 30, n: 2 });
    const by = Object.fromEntries(out.machine.byConcurrency.map((b: { tracks: string; p50: number | null }) => [b.tracks, b.p50]));
    expect(by).toEqual({ 1: 60, 2: 120, 3: null, '4+': null });
  });
});

describe('quality section', () => {
  const findings = [
    { id: 'F-1', time: iso(60), caught_by: 'review:security', severity: 'H', disposition: { kind: 'fixed', ref: 'x' } },
    { id: 'F-2', time: iso(50), caught_by: 'review:security', severity: 'L', disposition: { kind: 'task', ref: 'T-9' }, fixed_by: 'abc1234' },
    { id: 'F-3', time: iso(40), caught_by: 'gate', severity: 'M', disposition: { kind: 'batch', ref: 'T-8' } },
    { id: 'F-4', time: iso(30 * 24 * H), caught_by: 'gate', severity: 'M' },
  ];
  const gateRows = [{ time: iso(60), event: 'gate', gates: ['lint'], failed: [], duration_s: 10, flaky: ['lint'] }];
  const out = X.sections({ queue: { tasks: [] }, rows: [], gateRows, findings, statistics: S.statistics({ tasks: [] }, [], { now }), now });

  it('per source and severity in the window, and the deferred that were fixed', () => {
    expect(out.quality.findings.sources).toEqual([
      { source: 'review:security', H: 1, M: 0, L: 1 },
      { source: 'gate', H: 0, M: 1, L: 0 },
    ]);
    expect(out.quality.findings).toMatchObject({ deferred: 2, deferredFixed: 1 });
  });

  it('has the gate health with the flaky count', () => {
    expect(out.quality.gates.runs).toBe(1);
    expect(out.quality.gates.commands[0]).toMatchObject({ command: 'lint', runs: 1, flaky: 1, p50: 10 });
    expect(out.quality.gates.flaky).toBe(1);
  });

  it('has the top lines of the catch report (GF-2, lib/findingStats.js) over the same window', () => {
    expect(out.quality.catches.days).toBe(S.WINDOW_DAYS);
    expect(out.quality.catches.lines.length).toBeLessThanOrEqual(4);
    expect(out.quality.catches.lines[0]).toBe('Findings in the last 14 days: 3. By stage: unknown 3.');
    expect(out.quality.catches.lines.join('\n')).toContain('Only review caught (gate candidates): 0 H/M row(s).');
  });

  it('the slim gate row keeps the reuse mark, so reused runs are counted apart', () => {
    expect(X.slimGateRow({ time: iso(1), event: 'gate', gates: ['lint'], failed: [], duration_s: 1, reused: ['lint'] }).reused).toEqual(['lint']);
  });
});

describe('STATS-QA-DATA-1: the catch report as numbers, and the gate load in the machine part', () => {
  const numbersOf = (o: { findings?: object[]; gateRows?: object[]; tasks?: object[] }) => {
    const queue = { tasks: o.tasks ?? [] };
    return X.sections({ queue, rows: [], gateRows: o.gateRows, findings: o.findings, statistics: S.statistics(queue, [], { now }), now }).quality.catches.numbers;
  };
  const finding = (id: string, stage: string | undefined, severity: string, extra: object = {}) => ({ id, time: iso(60), stage, severity, caught_by: 'x', class: 'other', ...extra });
  const gates = (n: number, command: string, extra: (i: number) => object = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({ time: iso(60 + i), event: 'gate', gates: [command], failed: [], durations: { [command]: 10 }, ...extra(i) }));

  it('no finding and no gate run in the window: empty numbers, no throw', () => {
    expect(numbersOf({ findings: [finding('OLD', 'ci', 'H', { time: iso(30 * 24 * H) })] })).toEqual({
      stages: [],
      onlyReview: { rows: 0, classes: [] },
      slipped: { rows: 0, low: 0, items: [] },
      gates: { minRuns: 50, silent: [], commands: [] },
      attribution: { attributed: 0, fix_rounds: 0, review_rounds: 0, share: null },
    });
  });

  it('stages in pipeline order with H and M counted apart from L', () => {
    const findings = [
      finding('F1', undefined, 'M'),
      finding('F2', 'post-merge', 'L'),
      finding('F3', 'review', 'L'),
      finding('F4', 'review', 'H'),
      finding('F5', 'review', 'M'),
      finding('F6', 'review', 'L'),
    ];
    expect(numbersOf({ findings }).stages).toEqual([
      { stage: 'review', hm: 2, low: 2 },
      { stage: 'post-merge', hm: 0, low: 1 },
      { stage: 'unknown', hm: 1, low: 0 },
    ]);
  });

  it('only review and slipped past: the H and M rows, the top 5 classes and items, L apart', () => {
    const tasks = [task('G', { gate_check: { ok: true } })];
    const findings = [
      ...['a', 'b', 'c', 'd', 'e', 'f', 'f'].map((c, i) => finding(`R${i}`, 'review', 'M', { task: `T${i}`, class: c })),
      finding('RL', 'review', 'L', { task: 'T9', class: 'a' }),
      ...Array.from({ length: 6 }, (_, i) => finding(`S${i}`, 'ci', 'M', { task: 'G' })),
      finding('SH', 'qa', 'H', { task: 'G' }),
      finding('SL', 'ci', 'L', { task: 'G' }),
    ];
    const n = numbersOf({ findings, tasks });
    expect(n.onlyReview.rows).toBe(7);
    expect(n.onlyReview.classes).toHaveLength(5);
    expect(n.onlyReview.classes[0]).toEqual({ class: 'f', H: 0, M: 2, tasks: 2 });
    expect(n.slipped).toMatchObject({ rows: 7, low: 1 });
    // The most severe first; the L row never takes a place.
    expect(n.slipped.items.map((x: { id: string }) => x.id)).toEqual(['SH', 'S0', 'S1', 'S2', 'S3']);
  });

  it('a gate command is silent from 50 real runs, never on fewer, not when flaky, and reused runs do not count', () => {
    const silent = (rows: object[]) => numbersOf({ gateRows: rows }).gates.silent;
    expect(silent(gates(49, 'lint'))).toEqual([]);
    expect(silent(gates(50, 'lint'))).toEqual(['lint']);
    expect(silent(gates(50, 'lint', (i) => (i === 0 ? { reused: true } : {})))).toEqual([]);
    expect(silent(gates(50, 'lint', (i) => (i === 0 ? { flaky: ['lint'] } : {})))).toEqual([]);
    expect(silent(gates(50, 'lint', (i) => (i === 0 ? { failed: ['lint'] } : {})))).toEqual([]);
  });

  it('per command the catches and the seconds per catch: null without a catch or without a measured time', () => {
    const rows = [
      ...gates(4, 'test', (i) => (i < 2 ? { failed: ['test'] } : {})),
      ...gates(2, 'lint'),
      ...gates(1, 'old', () => ({ failed: ['old'], durations: undefined })),
    ];
    const by = Object.fromEntries(numbersOf({ gateRows: rows }).gates.commands.map((c: { command: string }) => [c.command, c]));
    expect(by.test).toEqual({ command: 'test', runs: 4, catches: 2, secondsPerCatch: 20 });
    expect(by.lint).toMatchObject({ catches: 0, secondsPerCatch: null });
    expect(by.old).toMatchObject({ catches: 1, secondsPerCatch: null });
  });

  it('sends the attributed share of the review rounds, also when few rounds name a reviewer', () => {
    const fix = (round: number, from?: string[], cause?: string) => ({ round, reason: 'fix', from, cause });
    const own = [fix(1, ['reviewer-tests']), fix(2), fix(3), fix(4), fix(5)];
    const of = (resumed: object[]) => numbersOf({ tasks: [task('A', { cost: { usd: 1, agents: [] }, resumed })] }).attribution;
    expect(of(own)).toEqual({ attributed: 1, fix_rounds: 5, review_rounds: 5, share: 0.2 });
    // A round a red gate caused is no reviewer's, so it is not in the share.
    expect(of([...own, fix(6, undefined, 'gate-red')])).toEqual({ attributed: 1, fix_rounds: 6, review_rounds: 5, share: 0.2 });
  });

  it('statPart(machine) carries the gate load the builder made, and Quality keeps its copy', async () => {
    // @ts-expect-error a JavaScript module without types
    const D = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'stat-qa-'));
    const saved = process.env.QUEUE_CONFIG;
    try {
      const file = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
      const loadOf = (name: string, seconds: number[]) => {
        const time = new Date(Date.now() - 86_400_000).toISOString();
        const rows = seconds.map((s) => JSON.stringify({ event: 'gate', time, kind: 'quick', gates: ['lint'], failed: [], durations: { lint: s }, min_free_memory_pct: 80 }));
        process.env.QUEUE_CONFIG = file(`${name}.config.json`, '{}');
        const st = D.statisticsData({
          ROOT: dir,
          MAIN_TREE: dir,
          FOLDER: dir,
          REAL: { FOLDER: dir },
          FILE: file(`${name}.queue.json`, JSON.stringify({ tasks: [] })),
          PLAN_FILE: join(dir, 'plans.json'),
          TIME_LOG: file(`${name}.jsonl`, `${rows.join('\n')}\n`),
          revertedNow: () => [],
        });
        const { data } = st.statistics(14);
        expect(D.statPart(data, 'quality').sections.quality.gates.load).toEqual(data.sections.machine.gateLoad);
        return D.statPart(data, 'machine').sections.machine.gateLoad;
      };
      expect(loadOf('busy', [10, 10, 10, 30])).toEqual({ state: 'ok', rows: [{ command: 'lint', loadNow: 3, loadCalm: 1, reading: 'busy' }] });
      // A project with few runs: the empty state, not a missing field.
      expect(loadOf('few', [10])).toEqual({ state: 'empty', rows: [] });
    } finally {
      if (saved === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = saved;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe('ST-DATA-1: kept gate fields,the gate window, the orchestrator cost and the 5-hour window', () => {
  const fullGate = {
    time: iso(60),
    event: 'gate',
    kind: 'track',
    gates: ['test'],
    failed: [],
    duration_s: 5,
    flaky_files: ['a.test.ts'],
    layers: ['deferral'],
    clean: true,
    excerpt: 'never kept',
  };

  it('slimGateRow keeps flaky_files, layers, clean and kind, never the excerpt; a gateLayer row keeps its layer', () => {
    const slim = X.slimGateRow(fullGate);
    expect(slim).toMatchObject({ flaky_files: ['a.test.ts'], layers: ['deferral'], clean: true, kind: 'track' });
    expect(slim.excerpt).toBeUndefined();
    expect(X.slimGateRow({ time: iso(1), event: 'gateLayer', layer: 'deferral', source: 'receive', reason: 'long text' })).toEqual({
      time: iso(1),
      event: 'gateLayer',
      layer: 'deferral',
      source: 'receive',
    });
  });

  it('the gate health reads the slim rows: flaky files and layer counts are no longer 0, and only the window counts', () => {
    const old = { ...fullGate, time: iso(30 * 24 * H), flaky_files: ['old.test.ts'] };
    const layer = X.slimGateRow({ time: iso(10), event: 'gateLayer', layer: 'deferral', source: 'merge' });
    const gateRows = [X.slimGateRow(old), X.slimGateRow(fullGate), layer];
    const out = X.sections({ queue: { tasks: [] }, rows: [], gateRows, statistics: S.statistics({ tasks: [] }, [], { now }), now });
    expect(out.quality.gates.runs).toBe(1);
    expect(out.quality.gates.flakyFiles).toMatchObject({ runs: 1, top: [{ file: 'a.test.ts', count: 1 }] });
    const quick = out.quality.gates.layers.counts.find((c: { layer: string }) => c.layer === 'deferral');
    expect(out.quality.gates.layers).toMatchObject({ recorded: 1, outside: 1 });
    expect(quick).toMatchObject({ runs: 1, acts: 1 });
  });

  it('cost.orchestrator is the whole orchestratorSplit answer, with its state (ok, empty, error)', () => {
    const session = (min: number, own: number) => ({ time: iso(min), usage_at: iso(min), event: 'session', session_id: 'S', orchestrator: true, usd: own, own_usd: own });
    const rows = [session(120, 1), session(60, 4)];
    const out = X.sections({ queue: { tasks: [] }, rows: [], eventRows: rows, statistics: S.statistics({ tasks: [] }, [], { now }), now });
    expect(out.cost.orchestrator).toMatchObject({ state: 'ok', sessions: 1, usd: 4 });
    expect(out.cost.orchestrator.pulse).toBeDefined();
    expect(out.cost.orchestrator.by_kind).toBeDefined();
    const none = X.sections({ queue: { tasks: [] }, rows: [], statistics: S.statistics({ tasks: [] }, [], { now }), now });
    expect(none.cost.orchestrator).toMatchObject({ state: 'empty', sessions: 0 });
    const broken = X.orchestratorCost({ queue: { tasks: [] }, rows: { [Symbol.iterator]: () => { throw new Error('bad rows'); } }, events: [], from: 0, to: now });
    expect(broken).toEqual({ state: 'error', error: 'bad rows' });
  });

  it('the 5-hour window next to the 7-day one: ok, empty (no line), too-few (old reading) and error', () => {
    const resets5 = (now + 2 * 3_600_000) / 1000;
    const resets7 = (now + 3 * 86_400_000) / 1000;
    const observed = { time: iso(5), five_hour: { used_percentage: 42, resets_at: resets5 }, seven_day: { used_percentage: 30, resets_at: resets7 } };
    const q = X.weekQuota(observed, now);
    expect(q.five_hour).toMatchObject({ state: 'ok', used_pct: 42, age_min: 5, line: '5-hour window 42 %' });
    const top = X.sections({ queue: { tasks: [] }, rows: [], observed, statistics: S.statistics({ tasks: [] }, [], { now }), now }).top;
    expect(top.fiveHour.line).toBe('5-hour window 42 %');
    // No rate-limits file (observed null) or no 5-hour window: empty, no line.
    expect(X.fiveHourQuota(null, now)).toEqual({ state: 'empty', line: null });
    expect(X.fiveHourQuota({ time: iso(5), five_hour: null }, now)).toEqual({ state: 'empty', line: null });
    // A reading older than the hour rateLimits accepts: too few data, said in the line.
    const stale = X.fiveHourQuota({ time: iso(3 * H), five_hour: { used_percentage: 42, resets_at: resets5 } }, now);
    expect(stale.state).toBe('too-few');
    expect(stale.line).toContain('no fresh reading');
    const bad = X.fiveHourQuota({ time: 'not a time', five_hour: { used_percentage: 42 } }, now);
    expect(bad.state).toBe('error');
    expect(bad.line).toContain('cannot be read');
  });

  it('the cost figures read costQueue (without unmeasured clients), the open questions the whole queue', () => {
    const queue = {
      tasks: [
        task('A', { cost: { usd: 3 } }),
        task('CX', { client: 'codex', cost: { usd: 2 } }),
        task('W', { status: 'waiting', waiting_on: ['Q1'], client: 'codex', done: undefined }),
      ],
    };
    const costQueue = { tasks: [queue.tasks[0]] };
    const out = X.sections({ queue, costQueue, rows: [], statistics: S.statistics(queue, [], { now }), now });
    expect(out.top.waiting.open).toBe(1);
    expect(out.cost.expensive.map((e: { id: string }) => e.id)).toEqual(['A']);
    const whole = X.sections({ queue, rows: [], statistics: S.statistics(queue, [], { now }), now });
    expect(whole.cost.expensive.map((e: { id: string }) => e.id)).toEqual(['A', 'CX']);
  });
});

// BR-3: fix rounds per accepted task, grouped by the brief set stamped at start (versions left out of the set name).
describe('BR-3: fix rounds per task by brief set', () => {
  const fix = (round: number) => ({ reason: 'fix', round });
  const queue = {
    tasks: [
      task('B1', { resumed: [fix(1), fix(2)] }),
      task('B2'),
      task('N1', { briefs: ['R@aaaaaa', 'P@bbbbbb'], resumed: [fix(1)] }),
      task('N2', { briefs: ['P@cccccc', 'R@aaaaaa'] }),
      task('N3', { briefs: [] }),
      // Not counted: a fix task (counts with the task it fixes), one not done, one done before the 28-day window.
      task('F1', { fixes: 'N1', briefs: ['R@aaaaaa'] }),
      task('W1', { status: 'running', briefs: ['R@aaaaaa'] }),
      task('O1', { done: iso(40 * 24 * H), briefs: ['G@dddddd'] }),
      // A non-fix resume is not a fix round.
      task('N4', { briefs: ['G@eeeeee', 'R@aaaaaa', 'P@bbbbbb'], resumed: [{ reason: 'continue', round: 1 }] }),
    ],
  };

  it('one row with its own key; each set with its tasks and fix rounds per task, the largest set first', () => {
    const b = X.briefSetSection({ queue, now });
    expect(b.groups).toEqual([
      { set: 'before briefs', tasks: 2, rounds: 2, per_task: 1 },
      { set: 'P+R', tasks: 2, rounds: 1, per_task: 0.5 },
      { set: 'G+P+R', tasks: 1, rounds: 0, per_task: 0 },
      { set: 'no brief', tasks: 1, rounds: 0, per_task: 0 },
    ]);
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0].key).toBe('fixRoundsByBriefs');
    expect(b.rows[0].label).toBe('Fix rounds per task by brief set');
    expect(b.rows[0].text).toBe('before briefs 1 (2 tasks) · P+R 0.5 (2 tasks) · G+P+R 0 (1 task) · no brief 0 (1 task)');
  });

  it('has no rows without an accepted task, so the board hides the fold; sections carries it', () => {
    expect(X.briefSetSection({ queue: { tasks: [task('W', { status: 'running' })] }, now }).rows).toEqual([]);
    const all = X.sections({ queue, rows: [], statistics: S.statistics(queue, [], { now }), now });
    expect(all.briefs.rows[0].key).toBe('fixRoundsByBriefs');
  });
});
