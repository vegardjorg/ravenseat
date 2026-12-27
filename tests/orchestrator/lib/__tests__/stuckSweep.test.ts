// =============================================================
// stuckSweep.test.ts: the stuck sweep (JAM-9, lib/stuckSweep.js).
//
// Per state, with fixtures: the detector fires, the safe action runs once, the second find asks (no loop), and the
// switch off leaves only the line. Also the gate-queue waiter that is not silent (1e), the PARTIAL-only-gates rule,
// the pulse watchdog, the weekly counts, the memory file and the settings rows (settings/stuck.js).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ST = require('../../../../plugin/scripts/orchestrator/lib/settings/stuck.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const RESUME = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Deps that record what they were asked to do; a queue to edit. */
function fakeDeps(queue: Any = { tasks: [] }) {
  const calls: Any[] = [];
  const rows: Any[] = [];
  return {
    calls,
    rows,
    queue,
    deps: {
      startRun: (command: string, args: string[]) => {
        calls.push(['run', command, ...args]);
        return { id: `${command}-abc123` };
      },
      spawn: (args: string[]) => calls.push(['spawn', ...args]),
      runSync: (args: string[]) => {
        calls.push(['sync', ...args]);
        return { code: 0, out: 'AGENT: start the agent for A round 2\n' };
      },
      editQueue: (fn: (q: Any) => unknown) => fn(queue),
      log: (row: Any) => rows.push(row),
    },
  };
}

/** Detect, plan and act once; returns the result and the planned findings. */
function sweep(facts: Any, { cfg = {}, memory = {}, deps = fakeDeps().deps, mode = 'pulse', pulseStale = false } = {}) {
  const setup = SW.setupFrom(cfg);
  const planned = SW.plan(SW.detect({ now: NOW, ...facts }, { setup }), { setup, memory, mode, pulseStale });
  return { planned, ...SW.act(planned, { deps, memory, now: NOW, liveReceives: SW.liveReceiveCount(facts.runs) }) };
}

/** Runs the sweep twice on the same facts (the memory carried over) and returns both runs. */
function twice(facts: Any, o: Any = {}) {
  const f = fakeDeps(o.queue);
  const first = sweep(facts, { ...o, deps: f.deps });
  const second = sweep(facts, { ...o, deps: f.deps, memory: first.memory });
  return { f, first, second };
}

const RES = (s: string, gates = 'TARGETED') => `RESULT status=${s} branch=queue/A commits=1 migr=- gates=${gates} probe=- ownerQuestions=0 edge=-\n`;

describe('delivered: receive started once', () => {
  const facts = { deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 30 * MIN }], scratch: '/s' };

  it('a delivery older than receiveAfterMin starts receive as a run, once; the second find asks', () => {
    const { f, first, second } = twice(facts);
    expect(f.calls).toEqual([['run', 'receive', 'A', '--scratchpad', '/s']]);
    expect(first.lines[0]).toMatch(/^FIXED delivered A: .*started ravenseat receive A --scratchpad \/s as run receive-abc123/);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ event: 'stuck-fixed', state: 'delivered', task: 'A' });
    expect(second.items[0]).toMatch(/^STUCK delivered A: .*acted once already.*Next: ravenseat receive A --scratchpad \/s/);
    expect(f.calls).toHaveLength(1);
  });

  it('a report from before the last resume starts no receive; one from after it does (RESUME-STALE-REPORT-1)', () => {
    const task = { id: 'A', status: 'running', started: ago(120 * MIN), resumed: [{ round: 1, time: ago(40 * MIN) }] };
    const callsFor = (minutesOld: number) => {
      const f = fakeDeps();
      const d = RESUME.assessDelivery(task, { path: 'x', mtimeMs: NOW - minutesOld * MIN, text: RES('PARTIAL') });
      sweep({ deliveries: [d].filter(Boolean) }, { deps: f.deps });
      return f.calls;
    };
    expect(callsFor(41)).toEqual([]);
    expect(callsFor(39)).toEqual([['run', 'receive', 'A']]);
  });

  // cli/tracks.mjs findDeliveries: a picked task handed in with `ravenseat deliver`, status 'handed in' when it has no report.
  const handedIn = (ahead: number | null, status = 'handed in') => ({
    deliveries: [{ id: 'A', status, mtimeMs: NOW - 30 * MIN, ahead }],
    tasks: [{ id: 'A', status: 'review', picked_by: 'Kim' }],
  });

  it('handed in with no commits on the branch: ask who picked it, never "set done" or a receive', () => {
    for (const status of ['handed in', 'DONE']) {
      const { f, first, second } = twice(handedIn(0, status));
      expect(f.calls, status).toEqual([]);
      for (const r of [first, second]) {
        expect(r.items, status).toHaveLength(1);
        expect(r.items[0]).toMatch(/^STUCK delivered A: handed in by Kim .*30 min.* no commits.*Next: ask Kim /);
        expect(r.items[0]).not.toMatch(/set A done|set done|already on main/);
      }
    }
    // The task is not in the facts: still no "set done".
    const r = sweep({ ...handedIn(0), tasks: [] });
    expect(r.items[0]).toMatch(/Next: ask the one who picked it /);
    // A track's own delivery keeps its line.
    expect(sweep({ ...handedIn(0, 'DONE'), tasks: [{ id: 'A', status: 'review' }] }).items[0]).toMatch(/already on main.*set done\?/);
  });

  it('handed in with commits: receive is started once, as for any delivery', () => {
    const { f, first, second } = twice(handedIn(2));
    expect(f.calls).toEqual([['run', 'receive', 'A']]);
    expect(first.lines[0]).toMatch(/^FIXED delivered A: handed in, not received for 30 min.*started ravenseat receive A as run receive-abc123/);
    expect(second.items[0]).toMatch(/^STUCK delivered A: .*acted once already.*Next: ravenseat receive A/);
  });

  it('a fresh delivery is left to the orchestrator', () => {
    expect(sweep({ deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 2 * MIN }] }).planned).toEqual([]);
  });

  it('switch off: only the line', () => {
    const f = fakeDeps();
    const r = sweep(facts, { cfg: { stuck: { delivered: false } }, deps: f.deps });
    expect(f.calls).toEqual([]);
    expect(r.items[0]).toMatch(/stuck\.delivered is off/);
  });

  it('a new report (another mtime) is a new instance', () => {
    const f = fakeDeps();
    const first = sweep(facts, { deps: f.deps });
    sweep({ ...facts, deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 20 * MIN }] }, { deps: f.deps, memory: first.memory });
    expect(f.calls).toHaveLength(2);
  });
});

// GL-2 (12.12): one sweep started three receives within 0.1 s, and one beside the orchestrator's own receive.
describe('delivered: at most one receive per sweep, never beside a live one (GL-2)', () => {
  const three = ['A', 'B', 'C'].map((id) => ({ id, status: 'DONE', mtimeMs: NOW - 30 * MIN }));

  it('three deliveries: one receive now, the others wait for the next sweep (not marked done)', () => {
    const f = fakeDeps();
    const first = sweep({ deliveries: three }, { deps: f.deps });
    expect(f.calls).toEqual([['run', 'receive', 'A']]);
    expect(first.lines.filter((l: string) => /Left for the next sweep/.test(l))).toHaveLength(2);
    sweep({ deliveries: three }, { deps: f.deps, memory: first.memory });
    expect(f.calls).toEqual([['run', 'receive', 'A'], ['run', 'receive', 'B']]);
  });

  it('a task with a live receive run gets no second one', () => {
    const f = fakeDeps();
    const runs = [
      { id: 'receive-x', running: true, command: 'receive', track: 'A', args: ['A', '--scratchpad', '/s'] },
      { id: 'receive-y', running: true, command: 'receive', track: null, args: ['t12'] },
    ];
    const deliveries = [...three.slice(0, 2), { id: 't12', status: 'DONE', mtimeMs: NOW - 30 * MIN }];
    const r = sweep({ deliveries, runs }, { deps: f.deps });
    // GL-2b: the live receives fill the cap too, so B waits instead of starting beside them.
    expect(f.calls).toEqual([]);
    expect(r.lines.filter((l: string) => /^STUCK delivered B: .*Left for the next sweep/.test(l))).toHaveLength(1);
  });

  // FIXUSER-4 (FR-97): the delivered sweep started a receive beside a live merge run of the same task.
  it('a task with a live merge run gets no receive; a merge run of another task changes nothing', () => {
    const f = fakeDeps();
    const runs = [
      { id: 'merge-x', running: true, command: 'merge', track: 'A', args: ['A'] },
      { id: 'merge-y', running: true, command: 'merge', track: null, args: ['t12', '--wait'] },
    ];
    const deliveries = [...three.slice(0, 2), { id: 't12', status: 'DONE', mtimeMs: NOW - 30 * MIN }];
    const r = sweep({ deliveries, runs }, { deps: f.deps });
    expect(f.calls).toEqual([['run', 'receive', 'B']]);
    expect(r.lines.some((l: string) => /^STUCK delivered (A|t12):/.test(l))).toBe(false);
  });

  // GL-2b: the cap counted from 0 and ignored the receives already running.
  it('a live receive of another task fills the cap: no second receive starts; once it ends, one does', () => {
    const f = fakeDeps();
    const live = [{ id: 'receive-x', running: true, command: 'receive', track: 'Z', args: ['Z'] }];
    expect(SW.liveReceiveCount(live)).toBe(1);
    expect(SW.liveReceiveCount([{ running: false, command: 'receive' }, { running: true, command: 'gates' }])).toBe(0);
    const first = sweep({ deliveries: three, runs: live }, { deps: f.deps });
    expect(f.calls).toEqual([]);
    expect(first.lines.filter((l: string) => /Left for the next sweep/.test(l))).toHaveLength(3);
    sweep({ deliveries: three, runs: [{ ...live[0], running: false }] }, { deps: f.deps, memory: first.memory });
    expect(f.calls).toEqual([['run', 'receive', 'A']]);
  });
});

describe('partialGates: PARTIAL only because the gates never ran', () => {
  it('reads the RESULT line and the report', () => {
    expect(SW.partialOnlyGates(RES('PARTIAL', '-'))).toBe(true);
    expect(SW.partialOnlyGates(`${RES('PARTIAL')}\nThe gate queue was full, so the gates never ran.`)).toBe(true);
    expect(SW.partialOnlyGates(RES('PARTIAL', 'RED'))).toBe(false);
    expect(SW.partialOnlyGates(RES('PARTIAL'))).toBe(false);
    expect(SW.partialOnlyGates(RES('DONE', '-'))).toBe(false);
  });

  it('JAM-9b: starts receive once (receive runs the quick gate and counts it DONE when green); the second find asks', () => {
    const facts = { deliveries: [{ id: 'A', status: 'PARTIAL', mtimeMs: NOW - 30 * MIN }], reports: { A: RES('PARTIAL', '-') }, scratch: '/s' };
    const { f, first, second } = twice(facts);
    expect(f.calls).toEqual([['run', 'receive', 'A', '--scratchpad', '/s']]);
    expect(first.lines[0]).toMatch(/^FIXED partialGates A: PARTIAL only because the gates never ran.*started ravenseat receive A --scratchpad \/s/);
    expect(f.rows[0]).toMatchObject({ event: 'stuck-fixed', state: 'partialGates', task: 'A' });
    expect(second.items[0]).toMatch(/^STUCK partialGates A: .*acted once already.*Next: ravenseat receive A/);
  });

  it('JAM-9b: a PARTIAL with open WIRE lines or owner questions is no partialGates row (a plain delivered row)', () => {
    for (const report of [`${RES('PARTIAL', '-')}WIRE src/nav.js | add X\n`, RES('PARTIAL', '-').replace('ownerQuestions=0', 'ownerQuestions=1')]) {
      const r = sweep({ deliveries: [{ id: 'A', status: 'PARTIAL', mtimeMs: NOW - 30 * MIN }], reports: { A: report } });
      expect(r.planned.map((p: Any) => p.state)).toEqual(['delivered']);
    }
  });

  it('switch off: only the line', () => {
    const f = fakeDeps();
    const r = sweep(
      { deliveries: [{ id: 'A', status: 'PARTIAL', mtimeMs: NOW - 30 * MIN }], reports: { A: RES('PARTIAL', '-') } },
      { cfg: { stuck: { partialGates: false } }, deps: f.deps },
    );
    expect(f.calls).toEqual([]);
    expect(r.items[0]).toMatch(/stuck\.partialGates is off/);
  });
});

describe('base states', () => {
  it('unverified: the full gate rerun once with no budget; a piggyback run leaves it for the pulse', () => {
    const facts = { base: { status: 'unverified', tip: 'abcdef1234', timed_out: true } };
    const { f, second } = twice(facts);
    expect(f.calls).toEqual([['run', 'gates', '--full', '--evidence', '--timeout-sec', '0']]);
    expect(second.items[0]).toMatch(/acted once already/);
    const p = fakeDeps();
    const r = sweep(facts, { deps: p.deps, mode: 'piggyback' });
    expect(p.calls).toEqual([]);
    expect(r.lines[0]).toMatch(/Left for the pulse/);
    // With the pulse stopped, the piggyback run takes it itself.
    sweep(facts, { deps: p.deps, mode: 'piggyback', pulseStale: true });
    expect(p.calls).toHaveLength(1);
  });

  it('ciGreen: a red the CI watch set runs the watch again; a local red does not', () => {
    const red = { status: 'red', tip: 'abcdef1234', note: 'ci watch: 2 failed', fix_task: 'CI-abcdef1' };
    const { f } = twice({ base: red, ciWatchOn: true });
    expect(f.calls).toEqual([['spawn', 'push-check', '--watch-ci', 'abcdef1234']]);
    expect(sweep({ base: { ...red, note: 'base gate: red' }, ciWatchOn: true }).planned.filter((x: Any) => x.state === 'ciGreen')).toEqual([]);
    expect(sweep({ base: red, ciWatchOn: false }).planned.filter((x: Any) => x.state === 'ciGreen')).toEqual([]);
  });

  it('fixFirst: a waiting fix task without the unblock rule gets the label, once and logged', () => {
    const queue = { tasks: [{ id: 'BASE-1', status: 'waiting', added_by: 'orchestrator' }] };
    const facts = { base: { status: 'red', tip: 'abc1234', fix_task: 'BASE-1' }, tasks: queue.tasks };
    const { f, first } = twice(facts, { queue });
    expect(queue.tasks[0]).toMatchObject({ labels: ['unblock'] });
    expect((queue.tasks[0] as Any).remarks[0]).toMatch(/stuck sweep: label unblock/);
    expect(first.lines[0]).toMatch(/^FIXED fixFirst BASE-1: .*labelled unblock/);
    expect(f.rows).toHaveLength(1);
    // A fix task the base gate added already jumps the slots: nothing to do.
    expect(sweep({ ...facts, tasks: [{ id: 'BASE-1', status: 'waiting', added_by: 'base gate' }] }).planned).toEqual([]);
  });
});

describe('silent: resume once, then ask; a gate-queue waiter is not silent (1e)', () => {
  const tasks = [{ id: 'A', status: 'running', started: ago(120 * MIN) }];
  const silent = [{ id: 'A', silent_ms: 60 * MIN }];

  it('resume --reason context once, its output shown as an item', () => {
    const { f, first, second } = twice({ tasks, silent, scratch: '/s' });
    expect(f.calls).toEqual([['sync', 'resume', 'A', '--reason', 'context', '--scratchpad', '/s']]);
    expect(first.items[0]).toMatch(/^FIXED silent A: .*ran ravenseat resume A --reason context --scratchpad \/s \(exit 0\): AGENT: start the agent/);
    expect(second.items[0]).toMatch(/^STUCK silent A: .*now it is yours/);
  });

  it('without a scratchpad: only the line', () => {
    const f = fakeDeps();
    const r = sweep({ tasks, silent }, { deps: f.deps });
    expect(f.calls).toEqual([]);
    expect(r.items[0]).toMatch(/resume needs --scratchpad/);
  });

  it('red first (1e): a track with a live ticket in the gate queue is waiting, not silent', () => {
    const gate = { holders: [], waiters: [{ position: 2, track: 'A', pid: 1 }] };
    expect(sweep({ tasks, silent, scratch: '/s', gate }).planned).toEqual([]);
    const g = SW.waitingForGate('A', gate);
    expect(SW.gateWaitText('A', g)).toBe('WAITING A: waiting for a gate slot (place 2); not silent');
    expect(SW.gateWaitText('A', SW.waitingForGate('A', { holders: [{ slot: 1, track: 'A' }] }))).toMatch(/running its gate in slot 1/);
    expect(SW.waitingForGate('B', gate)).toBe(null);
  });

  it('AUD-B5-1: a track that holds or waits for the evidence lock (gate.lock) waits for the gate, not silent', () => {
    const held = { holders: [], waiters: [], lock: { holders: [{ slot: 1, track: 'A' }], waiters: [] } };
    expect(SW.waitingForGate('A', held)).toEqual({ holds: true, slot: 1 });
    expect(sweep({ tasks, silent, scratch: '/s', gate: held }).planned).toEqual([]);
    const queued = { lock: { holders: [], waiters: [{ position: 1, track: 'A' }] } };
    expect(SW.waitingForGate('A', queued)).toEqual({ holds: false, position: 1 });
    expect(SW.waitingForGate('B', held)).toBe(null);
    expect(SW.waitingForGate('A', null)).toBe(null);
  });

  it('AUD-B5-1: a resume that exits non-zero is STUCK (tried and failed), never FIXED, and not in acted', () => {
    const f = fakeDeps();
    f.deps.runSync = (args: string[]) => {
      f.calls.push(['sync', ...args]);
      return { code: 1, out: 'resume: the attempt is still live\n' };
    };
    const r = sweep({ tasks, silent, scratch: '/s' }, { deps: f.deps });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^STUCK silent A: .*The sweep tried and failed \(exit 1\): resume: the attempt is still live\. Next: /);
    expect(r.items.join('\n')).not.toMatch(/FIXED/);
    expect(r.acted).toEqual([]);
    expect(f.rows).toEqual([]);
    expect(Object.keys(r.memory.done)).toHaveLength(1);
    const killed = fakeDeps();
    killed.deps.runSync = () => ({ code: null, out: '' });
    expect(sweep({ tasks, silent, scratch: '/s' }, { deps: killed.deps }).items[0]).toMatch(/tried and failed \(exit killed\)/);
  });

  it('QUOTA-PAUSE-REST-1: during the usage limit pause the resume is not spent and says nothing; after the reset it runs once', () => {
    const f = fakeDeps();
    const resume = f.deps.runSync;
    let paused = true;
    f.deps.runSync = (args: string[]) => {
      const r = resume(args);
      return paused ? { code: 12, out: 'USAGE LIMIT: the weekly limit is reached\n' } : r;
    };
    // B is silent and C is gone: the first refusal holds the other resumes of the same sweep too.
    const facts = {
      tasks: [...tasks, { id: 'B', status: 'running', started: ago(120 * MIN) }, { id: 'C', status: 'running', started: ago(120 * MIN) }],
      silent: [...silent, { id: 'B', silent_ms: 60 * MIN }],
      gone: [{ id: 'C', quietMs: 60 * MIN }],
      scratch: '/s',
    };
    const during = sweep(facts, { deps: f.deps });
    expect(during).toMatchObject({ items: [], lines: [], acted: [] });
    expect(during.memory.done).toEqual({});
    expect(f.calls).toHaveLength(1);

    paused = false;
    f.calls.length = 0;
    const after = sweep(facts, { deps: f.deps, memory: during.memory });
    expect(f.calls.map((c) => c[2]).sort()).toEqual(['A', 'B', 'C']);
    expect(after.items.filter((l: string) => l.startsWith('FIXED silent '))).toHaveLength(3);
    const again = sweep(facts, { deps: f.deps, memory: after.memory });
    expect(f.calls).toHaveLength(3);
    expect(again.acted).toEqual([]);
  });

  it('REL-SMALL-1: a resume the pause refused holds the other resumes only: a task no agent took still gives its slot back', () => {
    const f = fakeDeps();
    const run = f.deps.runSync;
    f.deps.runSync = (args: string[]) => {
      const r = run(args);
      return args[0] === 'resume' ? { code: 12, out: 'USAGE LIMIT: the weekly limit is reached\n' } : r;
    };
    const facts = {
      tasks: [
        ...tasks,
        { id: 'B', status: 'running', started: ago(120 * MIN) },
        { id: 'N', status: 'running', started: ago(40 * MIN), branch: 'queue/N', attempts: [{ id: 1, state: 'reserved' }] },
      ],
      silent: [...silent, { id: 'B', silent_ms: 60 * MIN }],
      noAgent: [{ id: 'N', age_ms: 40 * MIN, commits: 0, worktree: null, dirty: null }],
      scratch: '/s',
    };
    const r = sweep(facts, { deps: f.deps });
    expect(f.calls.map((c) => c.slice(1, 3))).toEqual([['resume', 'A'], ['set', 'N']]);
    expect(r.acted).toMatchObject([{ state: 'silent', task: 'N' }]);
  });
});

// HF-FLOW-B: a first start no agent took held its run slot until someone read the NO AGENT line.
describe('noAgent: a first start no agent took goes back to waiting once', () => {
  const tasks = [{ id: 'N', status: 'running', started: ago(40 * MIN), branch: 'queue/N', attempts: [{ id: 1, state: 'reserved' }] }];
  const fact = { id: 'N', age_ms: 40 * MIN, commits: 0, worktree: null, dirty: null };

  it('no commits, no worktree, past the grace: set waiting once (logged), then ask', () => {
    const { f, first, second } = twice({ tasks, noAgent: [fact] });
    expect(f.calls).toEqual([['sync', 'set', 'N', 'waiting', '--expect-status', 'running', '--remark', 'stuck sweep: no agent took its first start']]);
    expect(first.items[0]).toMatch(/^FIXED silent N: running for 40 min on its first start, but no agent took it/);
    expect(f.rows[0]).toMatchObject({ event: 'stuck-fixed', state: 'silent', task: 'N' });
    expect(second.items[0]).toMatch(/^STUCK silent N: .*now it is yours/);
    expect(f.calls).toHaveLength(1);
  });

  it('an empty worktree counts as none; a dirty one, commits, an unknown count, a later round or a fresh start never', () => {
    expect(sweep({ tasks, noAgent: [{ ...fact, worktree: '/wt/N', dirty: 0 }] }).planned).toHaveLength(1);
    for (const x of [
      { ...fact, worktree: '/wt/N', dirty: 2 },
      { ...fact, worktree: '/wt/N', dirty: null },
      { ...fact, commits: 1 },
      { ...fact, commits: null },
      { ...fact, report: true },
      { ...fact, age_ms: 5 * MIN },
    ])
      expect(sweep({ tasks, noAgent: [x] }).planned).toEqual([]);
    expect(sweep({ tasks: [{ ...tasks[0], resumed: [{ round: 1 }] }], noAgent: [fact] }).planned).toEqual([]);
    expect(sweep({ tasks: [{ ...tasks[0], status: 'review' }], noAgent: [fact] }).planned).toEqual([]);
  });

  it('switch off (stuck.silent): only the line', () => {
    const f = fakeDeps();
    const r = sweep({ tasks, noAgent: [fact] }, { cfg: { stuck: { silent: false } }, deps: f.deps });
    expect(f.calls).toEqual([]);
    expect(r.items[0]).toMatch(/stuck\.silent is off/);
  });

  it('noAgentFacts: commits, the holding worktree and its status from git; a prepared round is left out', () => {
    const git = (args: string[]) => {
      if (args[0] === 'rev-list') return args[2].endsWith('queue/N') ? '0\n' : '3\n';
      if (args[0] === 'worktree') return 'worktree /main\nHEAD x\nbranch refs/heads/main\n\nworktree /wt/N\nHEAD y\nbranch refs/heads/queue/N\n';
      if (args[0] === '-C') return '';
      return null;
    };
    const list = [
      { id: 'N', branch: 'queue/N', age_ms: 1 },
      { id: 'M', branch: 'queue/M', age_ms: 2 },
      { id: 'R', branch: 'queue/R', age_ms: 3, prepared: true, round: 1 },
    ];
    expect(SW.noAgentFacts(list, { base: 'main', git })).toEqual([
      { id: 'N', age_ms: 1, commits: 0, worktree: '/wt/N', dirty: 0 },
      { id: 'M', age_ms: 2, commits: 3, worktree: null, dirty: null },
    ]);
    expect(SW.noAgentFacts(list, {})).toEqual([]);
  });

  it('AUD-B5-1: a branch that was never made has commits 0 and gives one HF-FLOW-B row; an unreadable repo stays unknown', () => {
    const repo = (refs: string[]) => (args: string[]) => {
      if (args[0] === 'rev-list') return null; // git fails on the missing ref
      if (args[0] === 'rev-parse') return refs.includes(args[3]) ? 'abc123\n' : null;
      if (args[0] === 'worktree') return 'worktree /main\nHEAD x\nbranch refs/heads/main\n';
      return null;
    };
    const list = [{ id: 'N', branch: 'queue/N', age_ms: 40 * MIN }];
    const got = SW.noAgentFacts(list, { base: 'main', git: repo(['refs/heads/main']) });
    expect(got).toEqual([{ id: 'N', age_ms: 40 * MIN, commits: 0, worktree: null, dirty: null }]);
    const f = fakeDeps();
    const r = sweep({ tasks, noAgent: got }, { deps: f.deps });
    expect(r.planned).toHaveLength(1);
    expect(r.planned[0]).toMatchObject({ state: 'silent', task: 'N' });
    expect(r.items[0]).toMatch(/^FIXED silent N: running for 40 min on its first start, but no agent took it/);
    // The base does not resolve either (git unusable): unknown, so no row.
    expect(SW.noAgentFacts(list, { base: 'main', git: repo([]) })[0].commits).toBe(null);
    expect(sweep({ tasks, noAgent: SW.noAgentFacts(list, { base: 'main', git: repo([]) }) }).planned).toEqual([]);
  });
});

describe('the line-only rows', () => {
  it('staleReview: in review for reviewDays', () => {
    const r = sweep({ tasks: [{ id: 'R', status: 'review', delivered: ago(4 * 86_400_000) }, { id: 'S', status: 'review', delivered: ago(MIN) }] });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^STUCK staleReview R: in review for 4 days \(limit 3 days\)/);
    expect(sweep({ tasks: [{ id: 'R', status: 'review', delivered: ago(4 * 86_400_000) }] }, { cfg: { stuck: { staleReview: false } } }).lines).toEqual([]);
  });

  it('pickedLong (LH-10): picked for pickedHours, a cloud track left out', () => {
    const r = sweep({
      tasks: [
        { id: 'P', status: 'picked', picked_by: 'laptop', picked_at: ago(2 * 86_400_000) },
        { id: 'C', status: 'picked', picked_by: 'cloud', cloud: {}, picked_at: ago(2 * 86_400_000) },
      ],
    });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^STUCK pickedLong P: picked by laptop for 2 days/);
  });

  it('lostWaiter: a waiter whose heartbeat stopped and whose pid is gone', () => {
    const r = sweep({ waiter: { pid: 4242, beatAt: ago(20 * MIN), alive: false } });
    expect(r.items[0]).toMatch(/^STUCK lostWaiter: the background wait \(pid 4242\) stopped without ending, last beat 20 min ago/);
    expect(sweep({ waiter: { pid: 4242, alive: true } }).planned).toEqual([]);
  });

  it('stuckRun (STUCK-RUN): a running run quiet for runQuietMin is reported; a finished or busy one is not', () => {
    const r = sweep({
      runs: [
        { id: 'gates-aaa', running: true, quietMs: 40 * MIN, ageMs: 50 * MIN, command: 'gates', what: 'ravenseat gates --full' },
        { id: 'gates-bbb', running: true, quietMs: MIN, command: 'gates' },
        { id: 'gates-ccc', running: false, quietMs: 90 * MIN, command: 'gates' },
      ],
    });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^STUCK stuckRun: ravenseat gates --full \(run gates-aaa\) running for 50 min, no output for 40 min.*Next: ravenseat gates --wait gates-aaa/);
  });
});

describe('cancelledDep (LH-11): a dependency on a cancelled task with one replacement', () => {
  it('moved to the replacement, logged in remarks; two candidates: nothing', () => {
    const queue = {
      tasks: [
        { id: 'OLD', status: 'cancelled', remarks: ['2026-12-01 merged into NEW'] },
        { id: 'NEW', status: 'waiting' },
        { id: 'W', status: 'waiting', depends_on: ['OLD', 'X'] },
        { id: 'X', status: 'done' },
      ],
    };
    const { f, first } = twice({ tasks: queue.tasks }, { queue });
    expect((queue.tasks[2] as Any).depends_on).toEqual(['NEW', 'X']);
    expect((queue.tasks[2] as Any).remarks[0]).toMatch(/dependency OLD \(cancelled, merged into NEW\) moved to NEW/);
    expect(first.lines[0]).toMatch(/^FIXED cancelledDep W/);
    expect(f.rows).toHaveLength(1);
    const two = [
      { id: 'OLD', status: 'cancelled', remarks: ['merged into N1', 'merged into N2'] },
      { id: 'N1', status: 'waiting' },
      { id: 'N2', status: 'waiting' },
      { id: 'W', status: 'waiting', depends_on: ['OLD'] },
    ];
    expect(sweep({ tasks: two }).planned).toEqual([]);
  });
});

describe('the pulse watchdog', () => {
  it('stale after 2 x pulseEveryMin; never written is not stale', () => {
    const setup = SW.setupFrom({});
    expect(SW.heartbeatStale(ago(61 * MIN), { now: NOW, setup })?.text).toBe('the pulse has not run for 61 min');
    expect(SW.heartbeatStale(ago(59 * MIN), { now: NOW, setup })).toBe(null);
    expect(SW.heartbeatStale(null, { now: NOW, setup })).toBe(null);
  });
});

describe('an action that throws', () => {
  it('is one item, remembered, never a stop', () => {
    const deps = { startRun: () => { throw new Error('lock busy\nmore'); } };
    const r = sweep({ deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 30 * MIN }] }, { deps });
    expect(r.items[0]).toMatch(/^STUCK delivered A: .*tried and failed \(lock busy\)/);
    expect(Object.keys(r.memory.done)).toHaveLength(1);
  });

  // AGY-WAIT-FOREGROUND-1 (cli/pulse/act.mjs refuseDetached): a host where a run dies with the pulse refuses the start.
  it('a refused start is not recorded and takes no receive slot: every delivery names its command, on each sweep', () => {
    const refuse = () => { throw Object.assign(new Error('this host ends a run, so nothing was started'), { notStarted: true }); };
    const facts = { deliveries: ['A', 'B'].map((id) => ({ id, status: 'DONE', mtimeMs: NOW - 30 * MIN })) };
    const deps = { startRun: refuse, spawn: refuse };
    const first = sweep(facts, { deps });
    const second = sweep(facts, { deps, memory: first.memory });
    for (const r of [first, second]) {
      expect(r.items).toEqual(['A', 'B'].map((id) => expect.stringMatching(new RegExp(`^STUCK delivered ${id}: .*Not fixed by itself \\(this host ends a run, so nothing was started\\)\\. Next: ravenseat receive ${id}$`))));
      expect(r.lines).toEqual([]);
      expect(r.acted).toEqual([]);
      expect(r.memory.done).toEqual({});
    }
  });
});

describe('statistics, memory and settings', () => {
  it('weekly counts of stuck-fixed rows', () => {
    const rows = [
      SW.stuckRow({ time: NOW, state: 'delivered', task: 'A', action: 'x' }),
      SW.stuckRow({ time: NOW, state: 'delivered', task: 'B', action: 'x' }),
      SW.stuckRow({ time: NOW - 7 * 86_400_000, state: 'silent', task: 'C', action: 'x' }),
      { event: 'other', time: ago(0) },
    ];
    expect(SW.weeklyCounts(rows)).toEqual({ '2026-W50': { delivered: 2 }, '2026-W49': { silent: 1 } });
  });

  it('the memory round-trips and forgets once-keys after onceDays', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-sweep-'));
    temporary.push(dir);
    expect(SW.readMemory(dir)).toEqual({});
    expect(SW.hasMemory(dir)).toBe(false);
    SW.writeMemory(dir, { heartbeat: ago(0), done: { new: ago(MIN), old: ago(8 * 86_400_000) } }, { now: NOW });
    expect(SW.hasMemory(dir)).toBe(true);
    expect(SW.readMemory(dir)).toEqual({ heartbeat: ago(0), done: { new: ago(MIN) } });
  });

  it('every state has a switch row and every number a row, with the defaults of the sweep', () => {
    const keys = ST.ROWS.map((r: Any) => r.key);
    for (const s of SW.STATES) expect(keys).toContain(`stuck.${s.state}`);
    for (const k of Object.keys(SW.DEFAULTS)) expect(keys).toContain(`stuck.${k}`);
    expect(keys).toHaveLength(SW.STATES.length + Object.keys(SW.DEFAULTS).length);
    for (const r of ST.ROWS) expect(r.category).toBe('load');
    const setup = SW.setupFrom({ stuck: { receiveAfterMin: 5, silent: false, reviewDays: -1 } });
    expect(setup.receiveAfterMin).toBe(5);
    expect(setup.reviewDays).toBe(3);
    expect(setup.on.silent).toBe(false);
    expect(setup.on.delivered).toBe(true);
  });
});

// GUARD-FOLD-B2 (owner answer GUARD-REGISTRY-2-RESCUE choice 1, 14.12): the rescue offer (guard B-2) caught two stalls
// the sweep did not; they are the sweep's rows now, each reported once, and the offer is gone.
describe('folded from the rescue offer (B-2): each stall reported once', () => {
  const slow = (extra: Any = {}) => ({ deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 40 * MIN }], ...extra });
  const liveReceive = { id: 'receive-x', running: true, command: 'receive', track: 'A', args: ['A'], quietMs: MIN, ageMs: 10 * MIN };

  it('a delivery with a live receive, unreceived past 2 x receiveAfterMin: one line, no second receive', () => {
    const f = fakeDeps();
    const r = sweep(slow({ runs: [liveReceive] }), { deps: f.deps });
    expect(f.calls).toEqual([]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^STUCK delivered A: track-result\.md DONE not received for 40 min, though a receive runs for it.*Next: ravenseat receive --wait receive-x/);
  });

  it('the same with a receive claim (waiting for the receive lane); under 2 x receiveAfterMin: nothing', () => {
    expect(sweep(slow({ receiveClaims: ['A'] })).items[0]).toMatch(/^STUCK delivered A: .*though a receive runs for it.*Next: ravenseat explain A/);
    expect(sweep({ deliveries: [{ id: 'A', status: 'DONE', mtimeMs: NOW - 20 * MIN }], receiveClaims: ['A'] }).planned).toEqual([]);
  });

  it('a quiet receive run is the stuckRun line only (no second line for the delivery)', () => {
    const r = sweep(slow({ runs: [{ ...liveReceive, quietMs: 30 * MIN }] }));
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^STUCK stuckRun A: /);
  });

  it('a gate slot holder alive with no progress: one stuckRun line; with a quiet run of the same track, only that one', () => {
    const gate = { holders: [{ slot: 1, pid: 77, track: 'B', stuck: 'STUCK: pid 77 is alive but has had no output and no child CPU for 25 min' }, { slot: 2, pid: 78, track: 'C' }] };
    const r = sweep({ gate });
    expect(r.items).toEqual([
      'STUCK stuckRun B: gate slot 1 held by B (pid 77) with no progress: pid 77 is alive but has had no output and no child CPU for 25 min. ' +
        'Next: the GATE QUEUE line of ravenseat pulse-check --include-owner; free the slot the way the gate queue docs say (nothing is stopped by itself)',
    ]);
    const both = sweep({ gate, runs: [{ id: 'gates-b', running: true, command: 'gates', track: 'B', quietMs: 30 * MIN, ageMs: 30 * MIN }] });
    expect(both.items).toHaveLength(1);
    expect(both.items[0]).toMatch(/\(run gates-b\)/);
    expect(sweep({ gate }, { cfg: { stuck: { stuckRun: false } } }).items).toEqual([]);
  });
});

describe('RESILIENCE-CLEANUP-1: GONE auto-recovery and per-task scratchpad fallback', () => {
  it('resumes a GONE task once under state silent, and takes precedence over silent on the same task', () => {
    const tasks = [{ id: 'G1', status: 'running', started: ago(90 * MIN), scratchpad: '/task-scratch' }];
    const gone = [{ id: 'G1', quietMs: 45 * MIN }];
    const silent = [{ id: 'G1', silent_ms: 45 * MIN }];
    // Without facts.scratch, falls back to o.scratchpad and deduplicates GONE vs SILENT.
    const { f, first, second } = twice({ tasks, gone, silent });
    expect(f.calls).toEqual([['sync', 'resume', 'G1', '--reason', 'context', '--scratchpad', '/task-scratch']]);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatch(/^FIXED silent G1: session ended while attempt was running \(quiet 45 min\)/);
    expect(first.acted).toMatchObject([{ state: 'silent', task: 'G1' }]);
    expect(second.items[0]).toMatch(/^STUCK silent G1: .*now it is yours/);
  });

  it('skips a GONE task waiting in the gate queue', () => {
    const tasks = [{ id: 'G2', status: 'running', started: ago(90 * MIN), scratchpad: '/task-scratch' }];
    const gate = { holders: [{ slot: 1, track: 'G2' }], waiters: [] };
    expect(sweep({ tasks, gone: [{ id: 'G2', quietMs: 45 * MIN }], gate }).planned).toEqual([]);
  });

  it('WEEKEND-REVIEW-1: never resumes a GONE task that delivered, is received or merged, is picked, or is unknown', () => {
    const own = { id: 'G4', status: 'running', started: ago(90 * MIN), scratchpad: '/task-scratch' };
    const base = { tasks: [own], gone: [{ id: 'G4', quietMs: 45 * MIN }] };
    const run = (command: string) => [{ id: `${command}-1`, running: true, command, args: ['G4'], track: 'G4', quietMs: 0, ageMs: 0 }];
    const cases: Any[] = [
      { ...base, deliveries: [{ id: 'G4', status: 'DONE', mtimeMs: NOW }] },
      { ...base, runs: run('receive') },
      { ...base, receiveClaims: ['G4'] },
      { ...base, runs: run('merge') },
      { ...base, tasks: [{ ...own, picked_by: 'owner' }] },
      { ...base, tasks: [] },
    ];
    for (const facts of cases) expect(sweep(facts).planned.filter((f: Any) => f.state === 'silent')).toEqual([]);
    expect(sweep(base).planned).toHaveLength(1);
  });

  it('WEEKEND-REVIEW-1: receiveClaimIds says when a claim cannot be read (onError), and still never throws', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-claims-'));
    temporary.push(dir);
    fs.mkdirSync(path.join(dir, 'receive-claims'));
    fs.writeFileSync(path.join(dir, 'receive-claims', 'p--G5.json'), '{ half');
    const seen: unknown[] = [];
    expect(SW.receiveClaimIds(dir, { onError: (e: unknown) => seen.push(e) })).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(SW.receiveClaimIds(dir)).toEqual([]);
  });

  it('BYO-WIRING-CLEANUP-1: preserves AGENT:/RESUME prompt line even when resume stdout exceeds 3 lines', () => {
    const tasks = [{ id: 'G3', status: 'running', started: ago(90 * MIN), scratchpad: '/task-scratch' }];
    const r = sweep(
      { tasks, gone: [{ id: 'G3', quietMs: 45 * MIN }] },
      {
        deps: {
          runSync: () => ({
            code: 0,
            out: 'AGENT: track /scratch/G3/prompt.md\nNOTE 1\nNOTE 2\nNOTE 3\nNOTE 4\n',
          }),
        },
      },
    );
    expect(r.items[0]).toContain('AGENT: track /scratch/G3/prompt.md');
  });
});
