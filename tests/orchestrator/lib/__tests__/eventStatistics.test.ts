// =============================================================
// eventStatistics.test.ts: the views over the event rows (lib/eventStatistics.js): the cumulative session cost and
// the orchestration overhead, the flow figures (first pass, fix rounds, merge conflicts, base gate, pushes, triage) and
// the load history.
//
// Locks: growth per session from cumulative readings, with a restart and a window; the overhead minus the subagents
// the session started (from the transcript folders), the share and the per merged figure, other sessions apart; the
// flow figures from a queue and rows (fix tasks and external tasks are not merged changes, guard stops are not
// conflicts, a push logged twice counts once); the load counts and the latest stops; the main session's permission
// prompts per hour of main-session work, per tool and per first word (PERM-1).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics.js');

const DAY = 86_400_000;
const T0 = Date.parse('2026-03-01T00:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();
const session = (id: string, usd: number, ms: number, orchestrator = true) => ({
  time: at(ms),
  event: 'session',
  session_id: id,
  usd,
  orchestrator,
});

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('session cost and the orchestration overhead', () => {
  it('sessionCosts: growth per session, a restart counts from 0, and only the growth inside the window', () => {
    const rows = [
      session('S', 1, 0),
      session('S', 3, 1000),
      session('S', 0.5, 2000), // the counter started over
      session('S', 2, 3000),
      session('O', 4, 1000, false),
      { time: at(1000), event: 'done', usd: 99 },
    ];
    const all = ES.sessionCosts(rows);
    expect(all).toEqual([
      { session_id: 'S', usd: 5, orchestrator: true, readings: 4, last_usd: 2 }, // 1 + 2 + 0.5 + 1.5
      { session_id: 'O', usd: 4, orchestrator: false, readings: 1, last_usd: 4 },
    ]);
    // The window [1500, 3500): the restart (0.5) and the growth to 2 (1.5).
    expect(ES.sessionCosts(rows, { from: T0 + 1500, to: T0 + 3500 })).toEqual([
      { session_id: 'S', usd: 2, orchestrator: true, readings: 2, last_usd: 2 },
    ]);
  });

  it('STATS-MEASURE-1: a session that only rises keeps its total', () => {
    expect(ES.sessionCosts([session('S', 1, 0), session('S', 3, 1000), session('S', 7.5, 2000)])[0].usd).toBe(7.5);
  });

  it('STATS-MEASURE-1: a small dip adds 0 and keeps the high-water mark (the real 395.51 / 395.10 pair)', () => {
    // The two rows carry the same time; the rise after them counts from 395.51, not from 395.10.
    const rows = [session('S', 395.51, 1000), session('S', 395.1, 1000), session('S', 400, 2000)];
    expect(ES.sessionCosts(rows)[0].usd).toBe(400);
    // The same dip at a later time (a compaction), and the largest one seen (620.72 then 333.41).
    expect(ES.sessionCosts([session('S', 395.51, 1000), session('S', 395.1, 1500), session('S', 400, 2000)])[0].usd).toBe(400);
    expect(ES.sessionCosts([session('S', 620.72, 1000), session('S', 333.41, 1500), session('S', 630, 2000)])[0].usd).toBe(630);
    // ownCosts follows the same rule.
    const own = (usd: number, ms: number) => ({ ...session('S', usd, ms), own_usd: usd, usage_at: at(ms) });
    expect(ES.ownCosts([own(395.51, 1000), own(395.1, 1500), own(400, 2000)]).get('S')).toBe(400);
  });

  it('STATS-MEASURE-1: a true reset to near 0 counts the new run', () => {
    expect(ES.sessionCosts([session('S', 100, 0), session('S', 0.2, 1000), session('S', 5, 2000)])[0].usd).toBe(105);
    expect(ES.counterStep(100, 25)).toEqual({ growth: 25, reset: true, hwm: 25 });
    expect(ES.counterStep(100, 25.1)).toEqual({ growth: 0, reset: false, hwm: 100 });
  });

  it('orchestrationOverhead subtracts the subagents the session started, and readAgentsBySession finds them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-stat-'));
    temporary.push(dir);
    fs.mkdirSync(path.join(dir, 'S', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'S', 'subagents', 'agent-a1.jsonl'), '');
    fs.writeFileSync(path.join(dir, 'S', 'subagents', 'notes.txt'), '');
    const agents = ES.readAgentsBySession(dir, ['S', 'O']);
    expect([...agents.get('S')]).toEqual(['a1']);
    expect(agents.get('O').size).toBe(0);

    const rows = [session('S', 2, 0), session('S', 10, DAY), session('O', 3, DAY, false)];
    const events = [
      { agent: 'a1', time: at(DAY / 2), usd: 6 },
      { agent: 'a1', time: at(-DAY), usd: 100 }, // outside the window
      { agent: 'zz', time: at(DAY / 2), usd: 50 }, // not the session's
    ];
    const o = ES.orchestrationOverhead({ rows, events, from: T0 - 1, to: T0 + 2 * DAY, merged: 4, trackUsd: 12, agentsBySession: agents });
    expect(o).toMatchObject({
      sessions: 1,
      gross_usd: 10,
      subagent_usd: 6,
      usd: 4,
      usd_per_merged: 1,
      share_pct: 25,
      subagents_known: true,
      other: { sessions: 1, gross_usd: 3, subagent_usd: 0, usd: 3 },
    });
    const text = ES.overheadLines(o, 'last 28 days').join('\n');
    expect(text).toContain('Orchestration overhead (last 28 days): $4.00 in 1 orchestrator session(s) = $1.00 per merged change, 25 % of track cost + overhead');
    expect(text).toContain('minus $6.00 for the subagents');
    expect(text).toContain('other main sessions');
    // Without rows: the line says how to get them.
    const none = ES.orchestrationOverhead({ rows: [], from: 0, to: 1 });
    expect(none).toMatchObject({ sessions: 0, usd: 0, usd_per_merged: null, share_pct: null });
    expect(ES.overheadLines(none, 'x')[0]).toContain('no session cost recorded');
  });

  it('orchestrationOverhead uses the own_usd columns when the session rows carry them: no subagent spend in it', () => {
    // The status line total (usd) grows 2 -> 10; the session's own transcript cost (own_usd) grows 1 -> 3.
    const own = (usd: number, ownUsd: number, ms: number) => ({ ...session('S', usd, ms), own_usd: ownUsd, usage_at: at(ms) });
    const rows = [own(2, 1, 0), own(10, 3, DAY), session('O', 3, DAY, false)];
    // The subagent events say only 1, so subtracting them would leave 9: own_usd says 3.
    const events = [{ agent: 'a1', time: at(DAY / 2), usd: 1 }];
    const agents = new Map([['S', new Set(['a1'])]]);
    const o = ES.orchestrationOverhead({ rows, events, from: T0 - 1, to: T0 + 2 * DAY, merged: 3, trackUsd: 9, agentsBySession: agents });
    expect(o).toMatchObject({
      sessions: 1,
      gross_usd: 10,
      subagent_usd: 7,
      usd: 3,
      own_known: true,
      usd_per_merged: 1,
      share_pct: 25,
      other: { sessions: 1, gross_usd: 3, usd: 3 },
    });
    // A window from the middle: the growth inside it only (own 1 -> 3 = 2), never the reading before it.
    const late = ES.orchestrationOverhead({ rows, events, from: T0 + 1, to: T0 + 2 * DAY, agentsBySession: agents });
    expect(late.usd).toBe(2);
    const text = ES.overheadLines(o, 'x').join('\n');
    expect(text).toContain("own transcript cost $3.00");
    expect(text).not.toContain('nothing subtracted');
    expect(o.own_sessions).toBe(1);
    expect(text).not.toContain('without own_usd');
  });

  it('cicd-RV54: a session without own_usd rows keeps the estimate, and the line says how many sessions are estimated', () => {
    const own = (usd: number, ownUsd: number, ms: number) => ({ ...session('S', usd, ms), own_usd: ownUsd, usage_at: at(ms) });
    // S carries own_usd (1 -> 3); T is an older session with the status line total only (0 -> 5), one subagent for 2.
    const rows = [own(2, 1, 0), own(10, 3, DAY), session('T', 0, 0), session('T', 5, DAY)];
    const events = [{ agent: 't1', time: at(DAY / 2), usd: 2 }];
    const agents = new Map([['T', new Set(['t1'])]]);
    const o = ES.orchestrationOverhead({ rows, events, from: T0 - 1, to: T0 + 2 * DAY, agentsBySession: agents });
    expect(o).toMatchObject({ sessions: 2, own_sessions: 1, own_known: true, usd: 6 });
    expect(ES.overheadLines(o, 'x').join('\n')).toContain('1 session(s) without own_usd rows estimated as the status line minus their subagent events');
  });
});

describe('flow figures', () => {
  it('a fix round that never ran is not counted; a reverted or cancelled merge is a defect', () => {
    const done = at(DAY);
    const sha = 'a'.repeat(40);
    const queue = {
      tasks: [
        // Prepared with ravenseat resume, no agent ever started.
        { id: 'A', status: 'done', done, resumed: [{ round: 1, reason: 'fix' }], attempts: [{ round: 1, state: 'ended', outcome: 'expired' }] },
        // Ran and delivered.
        { id: 'B', status: 'done', done, resumed: [{ round: 1, reason: 'fix' }], attempts: [{ round: 1, state: 'ended', delivered_sha: 'x' }] },
        // Merged, then undone on the base.
        { id: 'C', status: 'done', done, merge_commit: sha },
        // Merged, then cancelled.
        { id: 'D', status: 'cancelled', t_merge: done, merge_commit: 'b'.repeat(40) },
        // Cancelled without ever merging: not in the figures.
        { id: 'E', status: 'cancelled' },
      ],
    };
    const rows = [
      { time: done, event: 'fixRound', task: 'A', reason: 'fix', round: 1 },
      { time: done, event: 'fixRound', task: 'B', reason: 'fix', round: 1 },
    ];
    const revertedCommits = ES.revertedCommitsIn(`Revert "x"\n\nThis reverts commit ${sha}, reversing\n`);
    const f = ES.flowStatistics(queue, rows, { from: T0, to: T0 + 14 * DAY, revertedCommits });
    expect(f.fixRounds.started).toBe(1);
    expect(f.firstPass).toMatchObject({ merged: 3, first_pass: 2 });
    expect(f.rightFirstTime).toMatchObject({ merged: 4, right: 1, defects: 2 });
    expect(f.rightFirstTime.misses.filter((m: { reverted: boolean }) => m.reverted).map((m: { id: string }) => m.id)).toEqual(['C', 'D']);
  });

  it('flowStatistics: first pass, fix rounds, conflicts, base gate, pushes and triage in the window', () => {
    const done = at(DAY);
    const queue = {
      tasks: [
        { id: 'A', status: 'done', done, resumed: [] },
        { id: 'B', status: 'done', done, resumed: [{ reason: 'fix' }, { reason: 'context' }, { reason: 'fix' }] },
        { id: 'C', status: 'done', done },
        { id: 'B-FIX', status: 'done', done, fixes: ['B'] }, // a fix task is no merged change
        { id: 'X', status: 'done', done, external: true },
        { id: 'OLD', status: 'done', done: at(-10 * DAY) },
        { id: 'R', status: 'running' },
      ],
    };
    const rows = [
      { time: at(DAY), event: 'fixRound', task: 'B', reason: 'fix' },
      { time: at(DAY), event: 'fixRound', task: 'B', reason: 'context' },
      { time: at(DAY), event: 'mergeConflict', task: 'B', files: 2 },
      { time: at(DAY), event: 'mergeConflict', task: 'C', files: null, guard: true },
      { time: at(DAY), event: 'baseGate', tip: 't1', ok: true, skipped: null, duration_s: 10 },
      { time: at(DAY), event: 'baseGate', tip: 't2', ok: false, skipped: null, duration_s: 30 },
      { time: at(DAY), event: 'baseGate', tip: 't2', ok: false, skipped: null, duration_s: 20 },
      { time: at(DAY), event: 'baseGate', tip: 't3', ok: true, skipped: 'track-gate', duration_s: null },
      { time: at(DAY), event: 'push', tip: 'p1', task_count: 2, commits: 4, base_health: 'green' },
      { time: at(DAY), event: 'push', tip: 'p1', task_count: 2, commits: 4, base_health: 'green' }, // logged twice
      { time: at(2 * DAY), event: 'push', tip: 'p2', task_count: 1, commits: 1, base_health: 'red' },
      { time: at(DAY), event: 'triage', task: 'T', verdict: 'ready' },
      { time: at(DAY), event: 'triage', task: 'U', verdict: 'ready' },
      { time: at(DAY), event: 'triage', task: 'V', verdict: 'stale' },
      { time: at(-20 * DAY), event: 'mergeConflict', task: 'Z', files: 1 }, // outside the window
    ];
    const f = ES.flowStatistics(queue, rows, { from: T0, to: T0 + 14 * DAY });
    expect(f.firstPass).toEqual({ merged: 3, first_pass: 2, rate_pct: 66.7 });
    expect(f.fixRounds).toEqual({ per_task: 0.67, started: 1, continuations: 1 });
    expect(f.mergeConflicts).toEqual({ count: 1, per_week: 0.5, files: 2, guard_stops: 1 });
    expect(f.baseGate).toEqual({ verdicts: 4, skipped: 1, red: 2, red_tips: 1, median_s: 20 });
    expect(f.pushes).toEqual({ count: 2, per_week: 1, tasks_per_push: 1.5, max_tasks: 2, commits_per_push: 2.5, red_tip: 1 });
    expect(f.triage).toEqual({ ready: 2, stale: 1 });
    const text = ES.flowLines(f, 'last 14 days').join('\n');
    expect(text).toContain('first pass: 2 of 3 merged with 0 fix rounds (66.7 %)');
    expect(text).toContain('merge conflicts: 1 (0.5 per week, 2 file(s)); merge guard stops 1');
    expect(text).toContain('triage verdicts: ready 2, stale 1');
    // Nothing in the window: no division by zero.
    const empty = ES.flowStatistics({ tasks: [] }, [], { from: T0, to: T0 + DAY });
    expect(empty.firstPass.rate_pct).toBeNull();
    expect(empty.fixRounds.per_task).toBeNull();
    expect(empty.pushes.tasks_per_push).toBeNull();
  });
});

describe('STATS-QA-DATA-1: why and where a task missed right first time', () => {
  const done = at(DAY);
  const fix = (round: number) => ({ round, reason: 'fix' });
  const flow = (tasks: object[], extra: object = {}) => ES.flowStatistics({ tasks }, [], { from: T0, to: T0 + 14 * DAY, ...extra });

  it('byClass sums to merged and right, in class order, with a task without a class last', () => {
    const r = flow([
      { id: 'N', status: 'done', done },
      { id: 'D1', class: 'D', status: 'done', done, resumed: [fix(1), fix(2)] },
      { id: 'K1', class: 'K', status: 'done', done },
      { id: 'K2', class: 'K', status: 'done', done, resumed: [fix(1)] },
    ]).rightFirstTime;
    expect(r.byClass).toEqual([
      { class: 'K', merged: 2, right: 1, fix_rounds: 1 },
      { class: 'D', merged: 1, right: 0, fix_rounds: 2 },
      { class: '?', merged: 1, right: 1, fix_rounds: 0 },
    ]);
    const sum = (k: string) => r.byClass.reduce((s: number, c: Record<string, number>) => s + c[k], 0);
    expect([sum('merged'), sum('right')]).toEqual([r.merged, r.right]);
  });

  it('a task with a fix round and a defect counts under both reasons; a revert is its own reason, not also a defect', () => {
    const sha = 'c'.repeat(40);
    const r = flow(
      [
        { id: 'A', class: 'K', status: 'done', done, resumed: [fix(1), fix(2)] },
        { id: 'A-FIX', class: 'K', status: 'done', done, fixes: ['A'] },
        { id: 'B', class: 'K', status: 'done', done, merge_commit: sha },
        { id: 'C', class: 'K', status: 'done', done, qa_status: 'deviation' },
      ],
      { revertedCommits: new Set([sha]) },
    ).rightFirstTime;
    expect(r.reasons).toEqual({ fix_round: 1, qa_deviation: 1, reopened: 0, reverted: 1, defect: 1 });
    // The defect figure is as before: the fix task and the revert.
    expect(r.defects).toBe(2);
  });

  it('nothing merged: no class rows and every reason 0', () => {
    const r = flow([]).rightFirstTime;
    expect(r.byClass).toEqual([]);
    expect(r.reasons).toEqual({ fix_round: 0, qa_deviation: 0, reopened: 0, reverted: 0, defect: 0 });
  });
});

// CI-1 (roadmap 6h): measure before building. How often the base gate's skip rule reuses the track's green run after a
// merge, how often the same gates ran again on the merge commit (and how long that took), and the wait in the gate
// queue. Read only, from the baseGate and gate rows that already exist.
describe('gates run twice (CI-1)', () => {
  const rows = [
    // After a merge: the skip rule reused the track's run.
    { time: at(DAY), event: 'baseGate', tip: 'm1', ok: true, skipped: 'the merge commit has the tree of the track tip', duration_s: null },
    // After a merge: ran again (the base gate commands are not the quick gates, so the row has the run time).
    { time: at(DAY), event: 'baseGate', tip: 'm2', ok: true, skipped: null, duration_s: 40 },
    // After a merge: ran again as the merge step's quick gates (the row has no time; the gate row on that sha has).
    { time: at(DAY), event: 'baseGate', tip: 'm3', ok: false, skipped: null, duration_s: null, made_red_by: 'B' },
    { time: at(DAY), event: 'gate', kind: 'quick', track: null, sha: 'm3', duration_s: 25, ok: false, wait_sec: 12 },
    // Not after a merge: a check before one, a CI watch verdict and an undo's check.
    { time: at(DAY), event: 'baseGate', tip: 'b1', ok: true, skipped: null, duration_s: 30, note: 'checked before merging C' },
    { time: at(DAY), event: 'baseGate', tip: 'c1', ok: false, skipped: null, duration_s: null, note: 'ci watch: CI red at c1' },
    { time: at(DAY), event: 'baseGate', tip: 'u1', ok: true, skipped: null, duration_s: 5, note: 'after ravenseat undo D' },
    // Track gate runs: one waited 90 s for a slot, one under a second (not a wait), one with no wait field.
    { time: at(DAY), event: 'gate', kind: 'quick', track: 'A', sha: 'x1', duration_s: 50, ok: true, wait_sec: 90 },
    { time: at(DAY), event: 'gate', kind: 'quick', track: 'A', sha: 'x2', duration_s: 50, ok: true, wait_sec: 0.4 },
    { time: at(DAY), event: 'gate', kind: 'full', track: 'B', sha: 'x3', duration_s: 50, ok: true },
    // Outside the window.
    { time: at(-20 * DAY), event: 'baseGate', tip: 'old', ok: true, skipped: null, duration_s: 99 },
  ];

  it('counts the merges, the skip rule hits, the reruns with their time, the checks before a merge and the gate queue wait', () => {
    const f = ES.flowStatistics({ tasks: [] }, rows, { from: T0, to: T0 + 14 * DAY });
    expect(f.gatesTwice).toMatchObject({
      merges: 3,
      skipped: 1,
      ran_again: 2,
      extra_s: 65,
      skip_pct: 33.3,
      before_merge: 1,
      wait: { runs: 4, waited: 2, total_s: 102, max_s: 90 },
    });
    expect(f.gatesTwice.text).toBe(
      '2 of 3 merges ran the gates again on the merge commit (65 s in all); the skip rule reused the track\'s green run for 1. ' +
        'Gate queue: 2 of 4 runs waited for a slot, 2 min in all, longest 90 s.',
    );
    expect(f.gatesTwice.meaning).toMatch(/same tree as the track/);
    const text = ES.flowLines(f, 'last 14 days').join('\n');
    expect(text).toContain(`  gates run twice: ${f.gatesTwice.text}`);
  });

  it('with no merge and no gate run it says so, without a division by zero', () => {
    const f = ES.flowStatistics({ tasks: [] }, [], { from: T0, to: T0 + DAY });
    expect(f.gatesTwice).toMatchObject({ merges: 0, skipped: 0, ran_again: 0, extra_s: 0, skip_pct: null, wait: { runs: 0, waited: 0 } });
    expect(f.gatesTwice.text).toBe('No merges checked yet in the window. Gate queue: no gate run in the window.');
  });

  // EVENTS-HONEST-1 (M6): no baseGate rows is not "no merge" when the base gate is off.
  it('with the base gate off it says so; on with no rows: no merges checked yet', () => {
    const window = { from: T0, to: T0 + 14 * DAY };
    const off = ES.flowStatistics({ tasks: [] }, [], { ...window, baseGateOn: false });
    expect(off.gatesTwice).toMatchObject({ merges: 0, base_gate_off: true });
    expect(off.gatesTwice.text).toMatch(/^The base gate is off, so no merge is checked again\. /);
    expect(ES.flowLines(off, 'x').join('\n')).toContain('gates run twice: The base gate is off');
    const on = ES.flowStatistics({ tasks: [] }, [], { ...window, baseGateOn: true });
    expect(on.gatesTwice.base_gate_off).toBe(false);
    expect(on.gatesTwice.text).toMatch(/^No merges checked yet in the window\. /);
    // Turned off inside the window: the checks that ran are still counted.
    const late = ES.flowStatistics({ tasks: [] }, rows, { ...window, baseGateOn: false });
    expect(late.gatesTwice).toMatchObject({ merges: 3, base_gate_off: false });
    // The cost report passes the setting on (lib/statisticsSections.js costFigures).
    const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
    expect(SX.costFigures({ queue: { tasks: [] }, ...window, baseGateOn: false }).flow.gatesTwice.base_gate_off).toBe(true);
  });
});

// EVENTS-HONEST-1 (L4): a fix-cap answer counts for its own task only.
describe('the fix-cap answer and "fixed without you"', () => {
  const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
  /** How many of the task's one fix round counts as fixed without the owner, with this question resolved. */
  const alone = (id: string, resolved: string) => {
    const task = { id, status: 'done', started: at(0), done: at(DAY), resumed: [{ reason: 'fix', round: 1, time: at(1000) }] };
    const f = ES.flowStatistics({ tasks: [task], resolved: [resolved] }, [], { from: T0, to: T0 + 2 * DAY });
    expect(f.autonomy.corrected.total).toBe(1);
    return f.autonomy.corrected.without_owner;
  };

  it('T-1.fixcap3 never counts for T-10', () => {
    expect(alone('T-10', 'T-1.fixcap3')).toBe(1);
    expect(alone('T-1', 'T-1.fixcap3')).toBe(0);
    expect(alone('T-1', 'T-1.fixcap3.2')).toBe(0);
  });

  it('an id cut to fit the question id still counts, and a shorter prefix does not', () => {
    const long = 'L'.repeat(38);
    expect(alone(long, DC.capQuestionId(long, 3))).toBe(0);
    expect(alone(long, DC.capQuestionId(long, 3, 2))).toBe(0);
    expect(alone(long, `${'L'.repeat(20)}.fixcap3`)).toBe(1);
  });
});

// PERM-1: the main session's permission prompts (hook-approval-wait.mjs writes the rows), per hour of main-session work,
// per tool and per first word. An hour of work is a clock hour with a session cost row or a prompt row.
describe('main-session permission prompts (PERM-1)', () => {
  const HOUR = 3_600_000;
  const p = (ms: number, tool: string, first: string | null, mode = 'default') => ({ time: at(ms), event: 'permission-prompt', tool, first, mode });
  const rows = [
    session('S', 1, 10 * 60_000), // hour 0
    session('S', 2, 50 * 60_000), // hour 0 again
    session('O', 1, 2 * HOUR + 5 * 60_000, false), // hour 2 (the owner's own session counts too)
    p(5 * 60_000, 'Bash', 'cd'),
    p(20 * 60_000, 'Bash', 'cd'),
    p(30 * 60_000, 'Bash', 'git commit'),
    p(HOUR + 60_000, 'Bash', 'cd', 'acceptEdits'), // hour 1: a prompt is main-session work too
    p(2 * HOUR + 10 * 60_000, 'Write', null),
    p(2 * HOUR + 20 * 60_000, 'PowerShell', 'cd'),
    { time: at(30 * 60_000), event: 'load', command: 'fill' }, // another event: not work, not a prompt
    p(-2 * DAY, 'Bash', 'rm'), // outside the window
  ];

  it('counts the prompts per hour of main-session work, per tool, per first word and per mode', () => {
    const s = ES.promptStatistics(rows, { from: T0, to: T0 + DAY });
    expect(s).toMatchObject({
      prompts: 6,
      work_hours: 3,
      per_hour: 2,
      by_tool: [
        { tool: 'Bash', n: 4 },
        { tool: 'PowerShell', n: 1 },
        { tool: 'Write', n: 1 },
      ],
      by_first: [
        { first: 'cd', n: 4 },
        { first: 'git commit', n: 1 },
      ],
      by_mode: { default: 5, acceptEdits: 1 },
    });
    const text = ES.promptLines(s, 'last 7 days').join('\n');
    expect(text).toContain('Permission prompts in the main session (last 7 days): 6 in 3 hour(s) of main-session work = 2 per hour');
    expect(text).toContain('by tool: Bash 4, PowerShell 1, Write 1');
    expect(text).toContain('top first words: cd 4, git commit 1');
    expect(text).toContain('by mode: default 5, acceptEdits 1');
  });

  it('keeps the top first words only, and says so when nothing is recorded, without a division by zero', () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((w, i) => p(i * 1000, 'Bash', w));
    expect(ES.promptStatistics(many, { from: T0, to: T0 + DAY, top: 3 }).by_first).toHaveLength(3);
    const none = ES.promptStatistics([session('S', 1, 0)], { from: T0, to: T0 + DAY });
    expect(none).toMatchObject({ prompts: 0, work_hours: 1, per_hour: 0 });
    const empty = ES.promptStatistics([], { from: T0, to: T0 + DAY });
    expect(empty).toMatchObject({ prompts: 0, work_hours: 0, per_hour: null });
    expect(ES.promptLines(empty, 'x')[0]).toContain('no permission prompt and no main-session work recorded yet');
  });
});

describe('load history', () => {
  it('loadStatistics counts the limits by reason, the stops, the overrides and the latest stops first', () => {
    const load = (ms: number, x: Record<string, unknown>) => ({
      time: at(ms),
      event: 'load',
      command: 'fill',
      free_memory_pct: 50,
      slots: 5,
      max_slots: 5,
      running: 1,
      limited_by: null,
      stopped: false,
      ...x,
    });
    const rows = [
      load(1, {}),
      load(2, { limited_by: 'memory', reason: 'free memory 20 %', slots: 2, free_memory_pct: 20 }),
      load(3, { limited_by: 'cpu', reason: 'cpu 95 %', slots: 3 }),
      load(4, { stopped: true, stop_reason: 'the machine is full: free memory 4 %', free_memory_pct: 4, command: 'start' }),
      load(5, { override: true, free_memory_pct: null }),
    ];
    const s = ES.loadStatistics(rows, { from: T0, to: T0 + DAY });
    expect(s).toMatchObject({ rows: 5, limited: 2, stopped: 1, override: 1, by: { memory: 1, cpu: 1 }, min_free_memory_pct: 4 });
    expect(s.recent.map((r: { reason: string }) => r.reason)).toEqual([
      'the machine is full: free memory 4 %',
      'cpu 95 %',
      'free memory 20 %',
    ]);
    const text = ES.loadLines(s, 'last 7 days').join('\n');
    expect(text).toContain('Load history (last 7 days): 5 fill/start, slots limited 2 (memory 1, cpu 1)');
    expect(text).toContain('stopped (machine full, exit 7) 1, guard skipped by the owner 1; lowest free memory 4 %');
    expect(text).toContain('start STOPPED: the machine is full');
    expect(ES.loadLines(ES.loadStatistics([], { from: 0, to: 1 }), 'x')[0]).toContain('no fill or start recorded yet');
  });
});

describe('ST-DATA-1: the archived changelog in the owner and reopen figures', () => {
  const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive.js');
  const change = (id: string, field: string, before: unknown, after: unknown) => ({ id, field, before, after });
  const entry = (nr: number, ms: number, by: string, changes: object[]) => ({ nr, at: at(ms), by, action: 'edit', changes });
  const tasks = [
    { id: 'A', class: 'K', status: 'done', started: at(2 * DAY), done: at(5 * DAY) },
    { id: 'B', class: 'K', status: 'done', started: at(1 * DAY), done: at(6 * DAY) },
  ];
  // queue.json: its last 20 entries, all after both tasks ran and none by the owner.
  const kept = Array.from({ length: 20 }, (_, i) => entry(31 + i, 6.5 * DAY + i * 60_000, 'agent', [change('Z', 'title', 'a', 'b')]));
  // The archive: entry 1, an owner edit of A while it ran, and B reopened (done -> running) while it ran.
  const archived = [
    entry(1, 0.5 * DAY, 'agent', [change('Y', 'title', 'a', 'b')]),
    entry(5, 3 * DAY, 'theBoard', [change('A', 'content_min', 30, 60)]),
    entry(6, 3.5 * DAY, 'agent', [change('B', 'status', 'done', 'running')]),
    entry(7, 3.6 * DAY, 'agent', [change('Y', 'title', 'b', 'c')]),
  ];
  const window = { from: T0, to: T0 + 10 * DAY };

  function folderWith(lines: string[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-st-data-1-'));
    temporary.push(dir);
    fs.writeFileSync(CA.archiveFile(dir), lines.join('\n') + '\n');
    return dir;
  }

  it('without the archive the interventions are unknown and the reopen is missed', () => {
    const f = ES.flowStatistics({ tasks, changelog: kept }, [], window);
    expect(f.rightFirstTime.interventions_known).toBe(0);
    expect(f.rightFirstTime.right).toBe(2);
  });

  it('with 20 entries in queue.json and older owner entries in the archive: the interventions count them and the reopen breaks right first time', () => {
    const dir = folderWith(archived.map((e) => JSON.stringify(e)));
    const joined = CA.statisticsQueue(dir, { tasks, changelog: kept }, { from: T0 });
    expect(joined.archive).toMatchObject({ covered: true, broken: 0, error: null });
    const rft = ES.flowStatistics(joined.queue, [], window).rightFirstTime;
    expect(rft.interventions_known).toBe(2);
    expect(rft.interventions).toBe(1);
    expect(rft.right).toBe(1);
    expect(rft.misses).toEqual([expect.objectContaining({ id: 'B', reopened: true })]);
  });

  it('the owner action times and "touched by the owner" read the archived entries too', () => {
    const dir = folderWith(archived.map((e) => JSON.stringify(e)));
    const q = CA.statisticsQueue(dir, { tasks, changelog: kept }, { from: T0 }).queue;
    expect(ES.ownerActionTimes(q)).toEqual([Date.parse(at(3 * DAY))]);
    expect(ES.ownerTouched(tasks[0], q)).toBe(true);
    expect(ES.ownerTouched(tasks[0], { tasks, changelog: kept })).toBe(false);
  });

  it('changelog_from: a task started after it is known though the oldest kept entry is later; one started before is not', () => {
    const run = [
      { id: 'C', class: 'K', status: 'done', started: at(2 * DAY), done: at(5 * DAY) },
      { id: 'D', class: 'K', status: 'done', started: at(0.5 * DAY), done: at(5 * DAY) },
    ];
    const changelog = [entry(40, 3 * DAY, 'owner', [change('C', 'title', 'a', 'b')])];
    const rft = ES.flowStatistics({ tasks: run, changelog, changelog_from: at(1 * DAY) }, [], window).rightFirstTime;
    expect(rft.interventions_known).toBe(1);
    expect(rft.interventions).toBe(1);
    // Without changelog_from the oldest kept entry (nr 40, day 3) decides: both tasks started before it, so neither is known.
    expect(ES.flowStatistics({ tasks: run, changelog }, [], window).rightFirstTime.interventions_known).toBe(0);
  });

  it('a broken archive line is counted and skipped; the rest still counts', () => {
    const dir = folderWith([JSON.stringify(archived[0]), '{"by":"owner", broken', ...archived.slice(1).map((e) => JSON.stringify(e))]);
    const joined = CA.statisticsQueue(dir, { tasks, changelog: kept }, { from: T0 });
    expect(joined.archive.broken).toBe(1);
    expect(ES.flowStatistics(joined.queue, [], window).rightFirstTime.interventions).toBe(1);
  });
});
