// =============================================================
// pulseCheck.test.ts: the pulse's auto-unblock dry run (cli/pulseCheck.mjs autoUnblockStep -> lib/autoUnblock.js
// dryStep) makes no copy of the queue when nothing is in review or parked (PERF-SMALL-1). Measured 17.12: every pulse
// deep-copied the whole 1.65 MB queue for a dry run that could change nothing. Pure logic only: no process starts.
// PULSE-WIRING-TEST-1: the pulse's call sites autoReentryStep and autoUnblockStep with injected doubles and a temporary
// data folder (autonomy off, a held lock, a state file that does not parse, a prepared round, the dry run's facts).
// WAKE-ONCE-1: which lines only wait on the owner (cli/pulse/collect.mjs ownerOnlyLines), said once through pulseSaid.js.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const AU = require('../../../../plugin/scripts/orchestrator/lib/autoUnblock') as any;

const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, status: 'waiting', attempts: [], ...extra });
const facts = (gone: unknown = []) => ({ now: Date.now(), heldIds: [], busy: [], merging: [], cli: 'ravenseat', gone, gateWaiting: [], unknown: [], unmerged: null, reviewRows: null });
const copy = (q: object) => JSON.parse(JSON.stringify(q));

describe('PERF-SMALL-1: the auto-unblock dry run skips the queue copy when nothing is in review or parked', () => {
  it('no task in review and none parked: the clone is never called and nothing changes', () => {
    const queue = { tasks: [task('A'), task('B', { status: 'running' }), task('C', { status: 'done' })] };
    const clone = vi.fn(copy);
    const r = AU.dryStep(queue, facts(), { clone });
    expect(clone).not.toHaveBeenCalled();
    expect(r).toEqual({ changed: false, lines: [], items: [], rows: [] });
    // The same answer the full step gives on that queue.
    const full = AU.step(copy(queue), facts());
    expect(full.changed).toBe(false);
    expect(full.lines).toEqual([]);
    expect(full.items).toEqual([]);
  });

  it('a task in review, a parked task, a gone mark or GONE facts: the step runs on a copy', () => {
    const cases = [
      { tasks: [task('A', { status: 'review' })] },
      { tasks: [task('A', { parked: { by: 'owner', at: new Date().toISOString() } })] },
      { tasks: [task('A', { status: 'running', attempts: [{ id: 'a1', gone: { at: new Date().toISOString(), sign: 'gone' } }] })] },
    ];
    for (const queue of cases) {
      const clone = vi.fn(copy);
      AU.dryStep(queue, facts(), { clone });
      expect(clone).toHaveBeenCalledTimes(1);
    }
    const plain = { tasks: [task('A', { status: 'running' })] };
    for (const gone of [null, [{ id: 'A', attempt: 'a1' }]]) {
      const clone = vi.fn(copy);
      AU.dryStep(plain, facts(gone), { clone });
      expect(clone).toHaveBeenCalledTimes(1);
    }
  });

  it('the dry run never changes the queue it was given', () => {
    const queue = { tasks: [task('A', { status: 'review' })] };
    const before = JSON.stringify(queue);
    AU.dryStep(queue, facts(), { clone: copy });
    expect(JSON.stringify(queue)).toBe(before);
  });
});

describe('WAKE-ONCE-1: an item that only waits on the owner is said once, and again when it changes', () => {
  const PS = require('../../../../plugin/scripts/orchestrator/lib/pulseSaid') as any;
  const WIRING = 'WIRING W: 1 open item(s) (w1 .github/workflows/ci.yml). Apply each on the base branch and commit it.';
  const OPEN = 'WIRING F: 1 open item(s) (w1 src/routes.ts). Apply each on the base branch and commit it.';
  const jammed = (n: number) => `JAMMED J: in review with no agent, holds 2 file(s) that block ${n} waiting task(s).`;
  const CALL = "OWNER CALL C: an open finding needs the owner's call (security-design).";
  const SILENT = 'SILENT J: no sign of life for 40 min. Next: ravenseat explain J';
  // W, J and C have their owner question registered; F has none.
  const queue = () => ({
    resolved: [] as string[],
    question: {
      Q1: { text: 'Which one?' },
      Q2: { text: 'May I make guard change w1 of W in .github/workflows/ci.yml?' },
      'C.fixcap0': { text: 'Should the guard keep its rule? Findings in this question: r1.' },
    } as Record<string, { text: string; track?: string }>,
    tasks: [
      task('W', { status: 'done', waiting_on: ['Q2'], wiring: [{ id: 'w1', status: 'open', file: '.github/workflows/ci.yml', text: 'add a step' }] }),
      task('F', { status: 'done', wiring: [{ id: 'w1', status: 'open', file: 'src/routes.ts', text: 'add a route' }] }),
      task('J', { status: 'review', waiting_on: ['Q1'] }),
      task('C', {
        status: 'review',
        waiting_on: ['C.fixcap0'],
        review_items: [{ key: 'r1', status: 'open', sha: 'aaa', severity: 'M', class: 'security-design', mark: 'fix-round', text: 'x' }],
      }),
    ] as any[],
  });
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-owner-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
  /** One pulse as pulse-check says it: the lines printed and the Unchanged line. */
  const pulse = async (q: object, lines: string[], now = Date.now()) => {
    const { ownerOnlyLines } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    const said = PS.apply(folder, lines, { cursor: { session_id: 's' }, once: ownerOnlyLines(q, lines), now });
    return { printed: lines.filter((l) => !said.hidden.has(l)), line: said.line };
  };

  it('printed in the first pulse, not in the second (nor an hour later), and counted; the session own work is said every time', async () => {
    const all = [WIRING, OPEN, jammed(3), CALL];
    expect((await pulse(queue(), all)).printed).toEqual(all);
    const second = await pulse(queue(), [WIRING, OPEN, jammed(4), CALL], Date.now() + 3 * 3_600_000);
    expect(second.printed).toEqual([OPEN]);
    expect(second.line).toMatch(/3 waiting on the owner \(W: Q2, J: Q1, C: C\.fixcap0\)/);
  });

  it('an OWNER CALL is said in every pulse until its question is registered, then once; the question must name the finding', async () => {
    const { fixRouteItems } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    const q = queue();
    const c = q.tasks[3];
    c.waiting_on = [];
    delete q.question['C.fixcap0'];
    const line = fixRouteItems({ tasks: [c] });
    expect(line).toEqual([expect.stringMatching(/^OWNER CALL C: .*resume C --reason fix registers the owner question/)]);
    for (let i = 0; i < 3; i++) expect((await pulse(q, line)).printed).toEqual(line);
    // An open question about something else, also one whose quoted text mentions the key, is not this finding's question.
    c.waiting_on = ['C.fixcap0'];
    q.question['C.fixcap0'] = { text: 'Finding r2: see r1 too. Findings in this question: r2.' };
    for (let i = 0; i < 2; i++) expect((await pulse(q, line)).printed).toEqual(line);
    q.question['C.fixcap0'] = { text: 'Findings in this question: r2, r1.' };
    expect((await pulse(q, line)).printed).toEqual(line);
    expect((await pulse(q, line)).printed).toEqual([]);
  });

  it('a WIRING line with no question of its own is said in every pulse, whatever path it targets', async () => {
    const q = queue();
    const w = q.tasks[0];
    for (const file of ['plugin/scripts/orchestrator/cli/wait.mjs', 'package.json', '.github/workflows/ci.yml']) {
      w.waiting_on = [];
      w.wiring = [{ id: 'w1', status: 'open', file, text: 'a line' }];
      const line = [`WIRING W: 1 open item(s) (w1 ${file}). Apply each on the base branch and commit it.`];
      for (let i = 0; i < 3; i++) expect((await pulse(q, line)).printed, file).toEqual(line);
      // A question about another matter leaves the item with the session; so does one that names only one of two items.
      w.waiting_on = ['Q1'];
      for (let i = 0; i < 2; i++) expect((await pulse(q, line)).printed, file).toEqual(line);
      w.waiting_on = ['Q2'];
      w.wiring.push({ id: 'w2', status: 'open', file: 'src/b.ts', text: 'b' });
      for (let i = 0; i < 2; i++) expect((await pulse(q, line)).printed, file).toEqual(line);
    }
  });

  it('a WIRING item is asked about only when a question says "<id> of <this task>", never by its file or a bare id', async () => {
    const file = '.github/workflows/ci.yml';
    const line = [`WIRING W: 2 open item(s) (W1 ${file}; W2 ${file}). Apply each on the base branch and commit it.`];
    const hiddenBy = async (text: string) => {
      const q = queue();
      q.tasks[0].wiring = ['W1', 'W2'].map((id) => ({ id, status: 'open', file, text: `line ${id}` }));
      q.question.Q2 = { text };
      await pulse(q, line);
      return (await pulse(q, line)).printed.length === 0;
    };
    for (const text of [`May I make guard change W1 of W in ${file}?`, `May I change ${file}?`, 'May I make W1 and W2?', 'May I make W1 of W and W2 of F?'])
      expect(await hiddenBy(text), text).toBe(false);
    for (const text of ['May I make W1 and W2 of W?', 'May I make guard change w1 of W, and w2 of W?', `(W1, W2 of W) in ${file}?`])
      expect(await hiddenBy(text), text).toBe(true);
  });

  it('an item text quoted in a question (guardAsk) asks about nothing, also cut at 300 characters', async () => {
    const { guardAsk } = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js') as any;
    const file = '.github/workflows/ci.yml';
    const line = [`WIRING W: 2 open item(s) (W1 ${file}; W2 ${file}). Apply each on the base branch and commit it.`];
    for (const full of ['the same line\n as W2 of W', `W2 of W, ${'long '.repeat(80)}`]) {
      const q = queue();
      const item = { id: 'W1', status: 'open', file, text: 'the same line', full };
      q.tasks[0].wiring = [item, { id: 'W2', status: 'open', file, text: 'line W2' }];
      q.question.Q2.text = guardAsk('W', item, 'a reason');
      await pulse(q, line);
      expect((await pulse(q, line)).printed, full).toEqual(line);
      q.question.Q2.text += ' And W2 of W?';
      await pulse(q, line);
      expect((await pulse(q, line)).printed, full).toEqual([]);
    }
  });

  it('a JAMMED holder with a wait nobody registered a question for is said in every pulse', async () => {
    const q = queue();
    q.tasks[2].waiting_on = [];
    q.tasks[2].blocks = [{ code: 'track-question', from: new Date().toISOString(), registered: ['Q1'], unfilled: 1 }];
    for (let i = 0; i < 2; i++) expect((await pulse(q, [jammed(3)])).printed).toEqual([jammed(3)]);
    q.tasks[2].blocks[0].unfilled = 0;
    expect((await pulse(q, [jammed(3)])).printed).toEqual([jammed(3)]);
    expect((await pulse(q, [jammed(3)])).printed).toEqual([]);
  });

  it('a finding that gets another severity or class is said again', async () => {
    const q = queue();
    await pulse(q, [CALL]);
    q.tasks[3].review_items[0].severity = 'H';
    expect((await pulse(q, [CALL])).printed).toEqual([CALL]);
    expect((await pulse(q, [CALL])).printed).toEqual([]);
    q.tasks[3].review_items[0].class = 'architecture';
    expect((await pulse(q, [CALL])).printed).toEqual([CALL]);
  });

  it('an item that changes after it was said is said again', async () => {
    const lines = [WIRING, jammed(3), CALL];
    await pulse(queue(), lines);
    const q = queue();
    q.tasks[0].wiring[0].text = 'add another step';
    expect((await pulse(q, lines)).printed).toEqual([WIRING]);
    q.question.Q1.text = 'Which one of the three?';
    expect((await pulse(q, lines)).printed).toEqual([jammed(3)]);
    q.tasks[3].review_items[0].sha = 'bbb';
    expect((await pulse(q, lines)).printed).toEqual([CALL]);
    // Answered: the task is the session's own work again, so its line comes every pulse.
    q.resolved.push('Q1');
    expect((await pulse(q, lines)).printed).toEqual([jammed(3)]);
    expect((await pulse(q, lines)).printed).toEqual([jammed(3)]);
  });

  it('the file with what was said cannot be read: everything is said', async () => {
    const lines = [WIRING, jammed(3), CALL];
    await pulse(queue(), lines);
    fs.writeFileSync(path.join(folder, PS.SHOWN_FILE), '{ not json');
    expect((await pulse(queue(), lines)).printed).toEqual(lines);
  });

  it('a silent track is printed in every pulse, also when it has an open owner question', async () => {
    for (let i = 0; i < 3; i++) expect((await pulse(queue(), [SILENT])).printed).toEqual([SILENT]);
  });

  it('the waiter dies while a receive runs: the next pulse-check names the finished receive', () => {
    const PR = require('../../../../plugin/scripts/orchestrator/lib/pulseRuns') as any;
    const runs = path.join(folder, 'runs');
    fs.mkdirSync(runs);
    const meta = { id: 'receive-a1', command: 'receive', args: ['J'], what: 'ravenseat receive J', startedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(runs, 'receive-a1.json'), JSON.stringify(meta));
    fs.writeFileSync(path.join(runs, 'receive-a1.out'), 'done\n');
    fs.writeFileSync(path.join(runs, 'receive-a1.done.json'), JSON.stringify({ exit: 0 }));
    // What the dead waiter kept is its own file, which pulse-check does not read.
    fs.writeFileSync(path.join(folder, 'wait-pulse-seen.json'), JSON.stringify({ keys: ['run receive-a1'] }));
    expect(PR.runItems(folder)).toEqual([expect.stringMatching(/^RUN receive-a1 finished \(exit 0\): ravenseat receive J/)]);
  });
});

describe('FRICTION-FLOW-1 (FR-176): the FIX ROUTE line only when no round is on its way', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 22, 12, min)).toISOString();
  const now = Date.parse(at(60));
  const finding = (x: object = {}) => ({ key: 'R1-H1', status: 'open', severity: 'H', class: 'correctness', mark: 'fix-round', text: 'x', added: at(10), sha: 'aaa', ...x });
  const review = (x: object = {}) => task('A', { status: 'review', review_at: at(5), review_sha: 'aaa', review_items: [finding()], ...x });
  const lines = async (o: object, facts: object = {}) => {
    const { fixRouteItems } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    return fixRouteItems({ tasks: [o] }, { now, deliveries: () => [], busy: () => new Set(), rows: () => [], ...facts });
  };
  const GIVEN = [expect.stringMatching(/^FIX ROUTE A: .*resume A --reason fix$/)];
  const fix = (min: number, mode = 'new') => ({ round: 2, reason: 'fix', mode, time: at(min) });

  it('the round is not started: the line is given', async () => {
    expect(await lines(review())).toEqual(GIVEN);
    expect(await lines(review({ attempts: [{ id: 'a1', state: 'ended' }] }))).toEqual(GIVEN);
  });

  it('the round is reserved, running or continued by the warm agent: no line', async () => {
    for (const state of ['reserved', 'running']) expect(await lines(review({ attempts: [{ id: 'a1', state: 'ended' }, { id: 'a2', state }] }))).toEqual([]);
    expect(await lines(review({ resumed: [fix(20, 'continue')] }))).toEqual([]);
  });

  it('the round is delivered (not received, being received, or received): no line', async () => {
    expect(await lines(review(), { deliveries: (q: any) => q.tasks.map((o: any) => ({ id: o.id })) })).toEqual([]);
    expect(await lines(review(), { busy: () => new Set(['A']) })).toEqual([]);
    expect(await lines(review({ resumed: [fix(20)], report_received: Date.parse(at(30)), review_sha: 'bbb' }))).toEqual([]);
  });

  it('a reviewer of this delivery still runs: no line; when it has answered, the line comes', async () => {
    const o = review({ review_package: '/p', review_reviewers: ['reviewer-tests'] });
    const start = { event: 'start', agent_id: 'fake-agent-1', agent_type: 'reviewer-tests', time: at(50), track: 'A' };
    expect(await lines(o, { rows: () => [start] })).toEqual([]);
    expect(await lines(o, { rows: () => [start, { ...start, event: 'done', time: at(55) }] })).toEqual(GIVEN);
  });

  it('the review of the delivered round found something new, or the same again: the next round gets its line', async () => {
    const received = { resumed: [fix(20)], report_received: Date.parse(at(30)), review_sha: 'bbb' };
    expect(await lines(review({ ...received, review_items: [finding(), finding({ key: 'R2-H1', added: at(40), sha: 'bbb' })] }))).toEqual(GIVEN);
    expect(await lines(review({ ...received, review_items: [finding({ sha: 'bbb' })] }))).toEqual(GIVEN);
    expect(await lines(review({ ...received, review_items: [finding({ reopened: [{ at: at(40) }] })] }))).toEqual(GIVEN);
  });

  it('a round that ended with no delivery, or only a context round: the line is given', async () => {
    expect(await lines(review({ resumed: [fix(20)], attempts: [{ id: 'a2', state: 'ended' }], report_received: Date.parse(at(4)) }))).toEqual(GIVEN);
    expect(await lines(review({ resumed: [{ round: 2, reason: 'context', mode: 'new', time: at(20) }], report_received: Date.parse(at(30)) }))).toEqual(GIVEN);
  });

  it('failure path: a broken or missing attempt record, or a fact that cannot be read, gives the line as before', async () => {
    for (const attempts of [undefined, null, 'broken', [null], [{}]]) expect(await lines(review({ attempts }))).toEqual(GIVEN);
    const fail = () => {
      throw new Error('cannot be read');
    };
    const o = review({ resumed: 'broken', review_package: '/p', review_reviewers: ['reviewer-tests'] });
    expect(await lines(o, { deliveries: fail, busy: fail, rows: fail })).toEqual(GIVEN);
  });
});

// PULSE-WIRING-TEST-1: the pulse's own call sites, with injected doubles and a temporary data folder (no process start:
// the resume command, the track worktree check, the slot reading and the event log are doubles).
const { autoReentryStep, autoUnblockStep } = await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');
const ACT = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs')) as any;
const AUT = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js') as any;

describe('MERGE-BUSY-REST-1: busyTrees sees the worktree under another name, and a cut name holds no other worktree', () => {
  const T = require('../../../../plugin/scripts/orchestrator/lib/tidy.js') as any;
  const WIN = process.platform === 'win32';
  let top = '';
  let repo = '';
  const tree = (name: string) => path.join(repo, '.claude', 'worktrees', name);
  beforeEach(() => {
    top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-busy-')));
    repo = path.join(top, 'repo');
    for (const n of ['agent-a1', 'agent-a12', 'other-b']) fs.mkdirSync(path.join(tree(n), 'tests'), { recursive: true });
    fs.symlinkSync(tree('agent-a1'), path.join(top, 'short'), WIN ? 'junction' : 'dir');
  });
  afterEach(() => {
    T.removeLinkOnly(path.join(top, 'short'));
    fs.rmSync(top, { recursive: true, force: true });
  });
  /** The tasks a live run with this command, started in `cwd`, holds: T-1 has agent-a1, T-2 agent-a12, T-3 other-b. */
  const held = (command: string, { cwd = repo, rows = [] as object[], gateQueue = true } = {}) => {
    const folder = fs.mkdtempSync(path.join(top, 'data-'));
    fs.mkdirSync(path.join(folder, 'runs'));
    fs.writeFileSync(path.join(folder, 'runs', 'heavy-x1.json'), JSON.stringify({ id: 'heavy-x1', command: 'heavy', args: ['--now', '--', command], keyCwd: cwd, cwd, startedAt: new Date().toISOString(), hardSec: 600 }));
    fs.writeFileSync(path.join(folder, 'runs', 'heavy-x1.pid'), String(process.pid));
    const block = (p: string, branch: string) => `worktree ${p.replace(/\\/g, '/')}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/${branch}\n`;
    const list = [block(repo, 'main'), block(tree('agent-a1'), 'queue/T-1'), block(tree('agent-a12'), 'queue/T-2'), block(tree('other-b'), 'queue/T-3')].join('\n');
    const tasks = ['T-1', 'T-2', 'T-3'].map((id) => ({ id, branch: `queue/${id}` }));
    return [...ACT.busyTrees(tasks, { folder, worktrees: () => list, tipOf: () => null, rows, gateQueue }).keys()];
  };

  it('a run that names the worktree by a relative path, a junction or the long path prefix holds its merge, and only its', () => {
    const rel = held('npx vitest run --root ../agent-a1 a.test.ts', { cwd: tree('other-b') });
    expect(rel).toEqual(['T-1', 'T-3']); // T-3: the run was started in it
    for (const command of [
      'npx vitest run --root=../short/tests a.test.ts',
      `npx vitest run --root "${path.join(top, 'short')}"`,
      'cd .claude/./worktrees/agent-a1 && npx vitest run a.test.ts',
      ...(WIN ? [`npx vitest run --root \\\\?\\${path.join(top, 'short')}`] : []),
    ])
      expect(held(command), command).toEqual(['T-1']);
    expect(held('npx vitest run', { cwd: path.join(top, 'short', 'tests') })).toEqual(['T-1']);
    expect(held('npx vitest run --root ../elsewhere a.test.ts')).toEqual([]);
  });

  it('the cleanup after a merge keeps the folder for the same run (lib/tidy.js busyRun)', () => {
    const row = (command: string, cwd: string) => ({ cfg: {}, rows: [{ pid: -1, kind: 'heavy', command, cwd }] });
    expect(T.busyRun(tree('agent-a1'), row('npx vitest run --root ../agent-a1', tree('other-b')))).toMatch(/^a live heavy run/);
    expect(T.busyRun(tree('agent-a1'), row('npx vitest run --root ../short', repo))).toMatch(/^a live heavy run/);
    expect(T.busyRun(tree('agent-a12'), row('npx vitest run --root ../short', repo))).toBeNull();
  });

  it('a cut name that fits several worktrees holds only the one it surely names', () => {
    const abs = (name: string) => `npx vitest run --root ${tree(name)}`;
    // With the gate queue off no row has the whole path, so a name that fits two worktrees holds both.
    expect(held(`${abs('agent-a')}…`, { gateQueue: false })).toEqual(['T-1', 'T-2']);
    expect(held(`${abs('agent-a')}…`)).toEqual([]); // agent-a1 or agent-a12
    expect(held(`${abs('agent-a1')}…`)).toEqual(['T-1']);
    expect(held(`${abs('oth')}…`)).toEqual(['T-3']);
    expect(held(`${abs('agent-a12')}${path.sep}te…`)).toEqual(['T-2']);
    // The same for a relative path.
    const from = path.join(repo, '.claude');
    expect(held('npx vitest run --root worktrees/agent-a…', { cwd: from })).toEqual([]);
    expect(held('npx vitest run --root worktrees/oth…', { cwd: from })).toEqual(['T-3']);
    // The gate queue's row of the same run has the whole path.
    const rows = [{ pid: 2 ** 30, kind: 'heavy', command: `${abs('agent-a')}…`, cwd: repo, worktrees: ['.claude/worktrees/agent-a12'] }];
    expect(held(`${abs('agent-a')}…`, { rows })).toEqual(['T-2']);
  });

  it('a path that cannot be resolved is compared as text, as before', () => {
    fs.rmSync(tree('agent-a1'), { recursive: true });
    expect(held(`npx vitest run --root ${tree('agent-a1')}/tests`)).toEqual(['T-1']);
    expect(held('npx vitest run --root ../agent-a1', { cwd: path.join(repo, '.claude', 'worktrees', 'gone') })).toEqual(['T-1']);
    expect(held('npx vitest run https://example.invalid/agent-a1 //no-such-host/agent-a1')).toEqual([]);
  });
});

describe('PULSE-WIRING-TEST-1: autoReentryStep (cli/pulseCheck.mjs) around lib/reentryAutoResume.js runStep', () => {
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-reentry-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const now = () => Date.now();
  /** A review task back from a park with a conflict in a file it owns (a REENTRY CONFLICT item). */
  const conflict = (id: string, t: number) => ({
    id,
    status: 'review',
    branch: `queue/${id}`,
    owned_files: ['src/a.js'],
    attempts: [],
    merge_conflict: { source: 'reentry', at: new Date(t - 60_000).toISOString(), tip_sha: 'abc123', base_sha: 'def456', files: [{ file: 'src/a.js', tasks: ['B'], commits: [] }] },
  });
  /** The doubles: a resume that reserves attempt a2, one free slot, no busy task, no track worktree. */
  const doubles = (queue: any, over: Record<string, unknown> = {}) => {
    const ran: string[][] = [];
    const events: unknown[] = [];
    const slots = vi.fn(() => 1);
    const deps: any = {
      mode: 'safe',
      folder,
      fromTrack: () => false,
      busy: () => new Set(),
      slots,
      noAgent: () => [],
      logEvent: (rows: unknown[]) => events.push(...rows),
      attemptOf: (id: string) => queue.tasks.find((o: any) => o.id === id)?.attempts?.at(-1) ?? null,
      run: (args: string[]) => {
        ran.push(args);
        const o = queue.tasks.find((x: any) => x.id === args[1]);
        o.attempts = [...(o.attempts ?? []), { id: 'a2', round: 2, state: 'reserved', reserved: new Date().toISOString() }];
        return { code: 0, out: `RESUME ${o.id}-r2 (fix): prompt C:/s/prompt-${o.id}-r2.md\n` };
      },
      ...over,
    };
    return { deps, ran, events, slots };
  };
  const lockFile = () => path.join(folder, 'auto-transitions.lock');
  const stateFile = () => path.join(folder, AUT.STATE_FILE);

  it('autonomy off: nothing, no lock taken and no command run', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    const { deps, ran } = doubles(queue, { mode: 'off' });
    expect(autoReentryStep(queue, { now: t, deps })).toEqual({ items: [], lines: [], changed: false });
    expect(ran).toEqual([]);
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('no conflict and no prepared round of ours: nothing, and the lock is never taken', () => {
    const t = now();
    const queue = { tasks: [{ id: 'A', status: 'review', attempts: [] }] };
    const { deps, ran } = doubles(queue);
    expect(autoReentryStep(queue, { now: t, deps })).toEqual({ items: [], lines: [], changed: false });
    expect(ran).toEqual([]);
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('from a track worktree: nothing', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    const { deps, ran } = doubles(queue, { fromTrack: () => true });
    expect(autoReentryStep(queue, { now: t, deps }).items).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('a lock another pulse holds: nothing, and its lock is left alone', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    const held = JSON.stringify({ pid: 1, at: new Date(t).toISOString(), token: 'other' });
    fs.writeFileSync(lockFile(), held);
    const { deps, ran } = doubles(queue);
    expect(autoReentryStep(queue, { now: t, deps })).toEqual({ items: [], lines: [], changed: false });
    expect(ran).toEqual([]);
    expect(fs.readFileSync(lockFile(), 'utf8')).toBe(held);
  });

  it('a state file that does not parse: nothing (fail closed), and the lock is released', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    fs.writeFileSync(stateFile(), '{ not json');
    const { deps, ran } = doubles(queue);
    expect(autoReentryStep(queue, { now: t, deps })).toEqual({ items: [], lines: [], changed: false });
    expect(ran).toEqual([]);
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(fs.readFileSync(stateFile(), 'utf8')).toBe('{ not json');
  });

  it('a conflict with a free slot: the round is prepared, its START REENTRY FIX item reaches the pulse, once', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    const { deps, ran, events, slots } = doubles(queue);
    const r = autoReentryStep(queue, { now: t, deps, scratch: 'C:/s' });
    expect(r.changed).toBe(true);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatch(/^START REENTRY FIX A: .*prompt C:\/s\/prompt-A-r2\.md/);
    expect(ran).toEqual([['resume', 'A', '--reason', 'fix', '--new-agent', '--scratchpad', 'C:/s']]);
    expect(slots).toHaveBeenCalledWith(queue); // slotsNow is read only with a conflict
    expect(events).toMatchObject([{ event: 'auto-transition', kind: 'auto-reentry-fix', tasks: ['A'] }]);
    const memory = AUT.readState(folder);
    expect(memory).toMatchObject([{ kind: 'auto-reentry-fix', task_id: 'A', status: 'done', attempt: 'a2' }]);
    expect(fs.existsSync(lockFile())).toBe(false);
    // The next pulse on the same conflict: prepared once already, nothing runs again.
    const again = autoReentryStep(queue, { now: t + 1000, deps });
    expect(again.items).toEqual([]);
    expect(ran).toHaveLength(1);
  });

  it('no free slot: nothing prepared, the REENTRY CONFLICT line stays the pulse\'s own', () => {
    const t = now();
    const queue = { tasks: [conflict('A', t)] };
    const { deps, ran } = doubles(queue, { slots: () => 0 });
    expect(autoReentryStep(queue, { now: t, deps }).items).toEqual([]);
    expect(ran).toEqual([]);
  });
});

describe('PULSE-WIRING-TEST-1: autoUnblockStep (cli/pulseCheck.mjs) hands the pulse\'s facts to lib/autoUnblock.js dryStep', () => {
  const fakeLib = (dry: Record<string, unknown>) => ({ dryStep: vi.fn(() => dry), step: vi.fn() });

  it('the dry run gets the held ids, GONE facts, gate waiters, review rows and run readers; nothing changed, no edit', async () => {
    const lib = fakeLib({ changed: false, lines: ['GONE MARK CLEARED X: ...'], items: [], rows: [] });
    const queue = { tasks: [task('A', { status: 'review' })] };
    const heldIds = new Set(['H']);
    const gone = [{ id: 'G', attempt: 'a1' }];
    const rows = [{ event: 'agent-start', task: 'A' }];
    const r = autoUnblockStep(queue, {
      heldIds,
      gone,
      gateWaiting: ['W'],
      reviewRows: () => rows,
      deps: { lib, busy: () => new Set(['B']), merging: () => new Set(['M']) },
    });
    expect(r).toEqual({ lines: ['GONE MARK CLEARED X: ...'], items: [], changed: false });
    expect(lib.dryStep).toHaveBeenCalledTimes(1);
    const [q, f, o] = lib.dryStep.mock.calls[0] as any[];
    expect(q).toBe(queue);
    expect(f).toMatchObject({ heldIds, gone, gateWaiting: ['W'], unknown: heldIds, reviewRows: rows, busy: new Set(['B']), merging: new Set(['M']) });
    const { taskMergeHold } = (await import('../../../../plugin/scripts/orchestrator/cli/projects.mjs')) as any;
    expect(f.mergeHoldOf).toBe(taskMergeHold); // without it step() has no hold and names the merge of a held task
    expect(typeof f.cli).toBe('string');
    expect(typeof f.now).toBe('number');
    expect(typeof o.clone).toBe('function');
    expect(lib.step).not.toHaveBeenCalled();
  });

  it('review rows that cannot be read are null; a failing dry run changes nothing and never throws', () => {
    const lib = fakeLib({ changed: false, lines: [], items: [] });
    autoUnblockStep({ tasks: [] }, {
      heldIds: new Set(),
      reviewRows: () => {
        throw new Error('fake-unreadable');
      },
      deps: { lib, busy: () => new Set(), merging: () => new Set() },
    });
    expect((lib.dryStep.mock.calls[0] as any[])[1].reviewRows).toBeNull();
    const broken = { dryStep: () => { throw new Error('fake-broken'); }, step: vi.fn() };
    expect(autoUnblockStep({ tasks: [] }, { heldIds: new Set(), deps: { lib: broken, busy: () => new Set(), merging: () => new Set() } })).toEqual({ lines: [], items: [], changed: false });
    expect(broken.step).not.toHaveBeenCalled();
  });

  describe('AUDIT-QUEUE-1: a failing step keeps what it changed and is said once per cause', () => {
    let folder = '';
    beforeEach(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-unblock-'));
      ACT.DECISIONS.splice(0);
    });
    afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    const rows = [{ id: 'A', event: 'auto-parked', remark: 'x' }, { id: 'B', event: 'auto-parked', remark: 'y' }];
    const done = { changed: true, lines: ['AUTO-PARK A: x'], items: [], rows };
    const fail = (message: string, code?: string) => () => {
      throw Object.assign(new Error(message), code ? { code } : {});
    };
    /** One pulse: the step, then the lines the pulse prints from the decision log. */
    const pulse = (over: Record<string, unknown> = {}) => {
      const lib = { dryStep: () => done, step: () => done };
      const deps = { lib, busy: () => new Set(), merging: () => new Set(), edit: (fn: any) => fn({ tasks: [] }), logTime: () => {}, logEvent: () => true, ...over };
      const r = autoUnblockStep({ tasks: [] }, { heldIds: new Set(), deps });
      return { r, said: ACT.autonomyLogLines({ folder }) as string[] };
    };

    it('red first: a log error after the edit still returns changed=true with its lines, and the other rows are logged', () => {
      const events: string[] = [];
      const logTime = (id: string) => {
        if (id === 'A') throw new Error('fake-log-broken');
      };
      const over = { logTime, logEvent: (list: any[]) => events.push(list[0].task) };
      const { r, said } = pulse(over);
      expect(r).toEqual({ lines: ['AUTO-PARK A: x'], items: [], changed: true });
      expect(events).toEqual(['B']);
      expect(said).toEqual([expect.stringMatching(/^AUTO SKIP auto-park \(unblock\): .*log.*fake-log-broken/)]);
      expect(pulse(over).said).toEqual([]);
    });

    it('red first: a log writer that answers false (the real logEvent never throws) is said too, once', () => {
      const over = { logEvent: () => false };
      const { r, said } = pulse(over);
      expect(r).toEqual({ lines: ['AUTO-PARK A: x'], items: [], changed: true });
      expect(said).toEqual([expect.stringMatching(/^AUTO SKIP auto-park \(unblock\): the queue was changed, but its time log row or event could not be written/)]);
      expect(pulse(over).said).toEqual([]);
    });

    it('red first: an error before the edit gives changed=false and one line, not one per pulse; a new cause gives its own', () => {
      const broken = (message: string, code?: string) => ({ lib: { dryStep: fail(message, code), step: () => done } });
      const first = pulse(broken('fake-broken at 101'));
      expect(first.r).toEqual({ lines: [], items: [], changed: false });
      expect(first.said).toEqual([expect.stringMatching(/^AUTO SKIP auto-park \(unblock\): .*fake-broken/)]);
      expect(pulse(broken('fake-broken at 202')).said).toEqual([]); // the same cause, another number
      expect(pulse(broken('fake-path-1', 'EPERM')).said).toHaveLength(1);
      expect(pulse(broken('fake-path-other', 'EPERM')).said).toEqual([]); // the same code, another path
    });

    it('an edit that fails before it ran changed nothing; one that fails after it is read again (changed=true)', () => {
      expect(pulse({ edit: fail('fake-lock-busy') }).r).toEqual({ lines: [], items: [], changed: false });
      const late = pulse({
        edit: (fn: any) => {
          fn({ tasks: [] });
          throw new Error('fake-write-cut');
        },
      });
      expect(late.r).toEqual({ lines: [], items: [], changed: true });
      expect(late.said).toEqual([expect.stringMatching(/fake-write-cut/)]);
    });
  });
});

describe('SMALL11-REST-1: a task held back from merge (pause --merges --task) gets its reason where a line would suggest its merge', () => {
  const HEAD = 'a'.repeat(40);
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-held-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const hold = (id: string, h: unknown = { since: '2026-12-24T10:00:00.000Z', reason: 'asked in chat' }) => ({ merge_hold: { tasks: { [id]: h } } });

  /** Two automatic receives that ended with no reviewer to start: the end step's answer, and what it logged. */
  const ended = async (more: object = {}) => {
    const { autoReceiveEndStep } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs')) as any;
    const ids = ['A-1', 'B-1'];
    AUT.writeState(folder, ids.map((id) => ({ kind: 'auto-receive', status: 'started', task_id: id, head_sha: HEAD, run: `r-${id}` })));
    const queue = { tasks: ids.map((id) => task(id, { status: 'review', review_sha: HEAD, result: { status: 'DONE', head: HEAD } })), ...more };
    const logged: any[] = [];
    const marked: string[] = [];
    const deps = {
      mode: 'safe', folder, fromTrack: () => false, queue: () => queue, state: () => ({ done: true, exit: 0 }), mark: (run: string) => marked.push(run),
      output: (run: string) => ({ text: `Class A: no review (docs only)\nMerge (from Bash): ravenseat merge ${run.slice(2)}\n`, read: false, out: 1, err: 0 }),
      note: (_kind: string, row: object) => logged.push(row), logEvent: () => {},
    };
    const r = autoReceiveEndStep(queue, { deps });
    for (const m of r.show) m();
    return { ...r, logged, marked };
  };

  it('READY TO MERGE after an automatic receive: the held task gets no action and no merge command, the other one keeps its line', async () => {
    const free = await ended();
    expect(free.items).toEqual([expect.stringMatching(/^READY TO MERGE A-1: .*merge A-1$/), expect.stringMatching(/^READY TO MERGE B-1: .*merge B-1$/)]);
    const r = await ended(hold('A-1'));
    expect(r.items).toEqual([free.items[1]]);
    expect(r.held).toEqual([expect.stringMatching(/^AUTO RECEIVE A-1: received at head a{12} \(run r-A-1\), no reviewer to start\. It is held back from automatic merge since .*asked in chat .*--off --task A-1 lifts it\)$/)]);
    expect(JSON.stringify([r.held, r.logged[0]])).not.toContain('ravenseat merge');
    expect(r.marked).toEqual(['r-A-1', 'r-B-1']); // both are told, so both outputs are read
    expect((await ended(hold('A-1', { since: 'x' }))).held[0]).toContain('no reviewer to start. Its merge hold cannot be read (');
    expect((await ended(hold('OTHER'))).items).toEqual(free.items);
  });

  it('a merge that was cut off: the held task gets the reason; one whose commit is in the base is finished as before', async () => {
    const { heldCutOff } = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;
    const cut = (id: string, merged = false) => ({ id, merged, line: `MERGE CUT OFF ${id}: its merge was cut off (steps done: none); the branch is not in the base. Next: ravenseat merge ${id}` });
    const queue = { tasks: [task('A-1', { status: 'review' }), task('B-1', { status: 'review' })], ...hold('A-1') };
    expect(heldCutOff(queue, queue.tasks[0], cut('A-1')).line).toMatch(/not in the base\. It is held back from automatic merge .*asked in chat/);
    expect(heldCutOff(queue, queue.tasks[0], cut('A-1')).line).not.toContain('merge A-1');
    for (const [o, c] of [[queue.tasks[1], cut('B-1')], [queue.tasks[0], cut('A-1', true)], [queue.tasks[0], null]] as const) expect(heldCutOff(queue, o, c)).toBe(c);
  });
});

describe('RECEIVE-ALL-1: no automatic merge while a delivery is PARTIAL or the owner has not answered', () => {
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  const TIP = 'a'.repeat(40);
  const BASE = 'b'.repeat(40);
  const t = (id: string, o: object = {}) => ({ id, status: 'review', class: 'K', branch: `queue/${id}`, gate_check: { ok: true, tip: TIP }, ...o });
  // One task per way a question can be open; none has a block, which every path checks already.
  const queue = {
    question: { 'Q-TRACK': { text: 'x', track: 'TRACK' }, 'Q-OLD': { text: 'x', track: 'ANSWERED' }, 'Q-LATER': { text: 'x', track: 'STAGE', after: ['STAGE'] }, 'Q-HID': { text: 'x', track: 'HIDDEN', after: ['FREE'] } },
    resolved: ['Q-OLD'],
    tasks: [t('FREE'), t('ANSWERED', { waiting_on: ['Q-OLD'] }), t('STAGE'), t('TRACK'), t('MERGE', { merge_waiting_on: ['Q-X'] }), t('WAIT', { waiting_on: ['Q-X'] }), t('HIDDEN')],
  };
  const asked = ['TRACK', 'MERGE', 'WAIT', 'HIDDEN']; // HIDDEN: its question waits for another task, so the owner has not seen it
  const facts = async () => {
    const { withReports } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs')) as any;
    return withReports(queue.tasks.map((task) => ({ id: task.id, task, tip: TIP, gate: null, blockCode: null })), () => [], {}, queue);
  };

  it('the batch does not count or run a task with an open question, and says which one', async () => {
    const f = await facts();
    const r = BM.autoReviewed(f);
    expect(r.facts.map((c: { id: string }) => c.id)).toEqual(['FREE', 'ANSWERED', 'STAGE']);
    expect(r.left.map((x: { reason: string }) => x.reason)).toEqual(['Q-TRACK', 'Q-X', 'Q-X', 'Q-HID'].map((q) => `it waits for the owner's answer to ${q}`));
    const run = (ids: string[], one = false) =>
      BM.autoRunRefusal({ ids, threshold: 1, known: queue.tasks.map((o) => o.id), memory: { key: BM.autoKey(ids, BASE), ...(one ? { one } : {}) }, base: BASE, ...BM.autoRunFacts(f, 'safe') });
    expect(run(['FREE', 'TRACK'])).toMatch(/^TRACK may not merge by itself: it waits for the owner's answer to Q-TRACK$/);
    expect(run(['FREE'], true)).toBeNull();
  });

  it('nor does the merge of one', async () => {
    for (const c of await facts()) {
      const d = BM.autoOneDecision({ mode: 'safe', batch: 'below', candidates: [c], base: BASE });
      expect(d.start, c.id).toBe(!asked.includes(c.id));
    }
  });

  it('a run asks again right before each merge: a delivery that became PARTIAL, or a question asked since, is left out', async () => {
    const { ownerTask } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs')) as any;
    expect(ownerTask(queue, ['merge', 'FREE', 'ANSWERED', 'STAGE'])).toBeNull();
    expect(ownerTask(queue, ['merge', 'FREE', 'TRACK'])).toEqual({ id: 'TRACK', reason: "waits for the owner's answer to Q-TRACK" });
    expect(ownerTask({ tasks: [t('P', { delivered_partial: true })] }, ['P'])).toEqual({ id: 'P', reason: 'has a PARTIAL delivery' });
  });
});

describe('CDX-STATUS-1: pulse-check names a reviewer run that has ended, and wait does not name it again', () => {
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-ended-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  /** The files a reviewer run Ravenseat started leaves beside its prompt (lib/reviewerStart.js). */
  const run = (role: string, outcome: string, id = `run-${role}`) => {
    fs.writeFileSync(path.join(folder, `reviewer-${role}.run.json`), JSON.stringify({ schema: 'ravenseat.helper.v1', run: id, client: 'codex' }));
    fs.writeFileSync(path.join(folder, `reviewer-${role}.state.json`), JSON.stringify({ run: id, pid: process.pid, outcome, started_at: new Date().toISOString() }));
  };
  const queue = () => ({ tasks: [task('T-1', { status: 'review', review_package: folder })] });
  const load = async () => {
    const { endedHelpers } = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;
    const { unsaidEnded } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const RS = require('../../../../plugin/scripts/orchestrator/lib/reviewerStart.js') as any;
    const pulse = (o: object = {}) => {
      const r = endedHelpers(queue(), { folder, ...o });
      r.mark();
      return r.items.map((x: { line: string }) => x.line);
    };
    const waits = (mode: boolean) => unsaidEnded(RS.helperItems(RS.helperRuns(queue()), { cli: 'ravenseat' }), { pulse: mode, folder });
    return { endedHelpers, pulse, waits };
  };

  it('the ended one is named once, the running one is not; neither kind of waiter names it after that', async () => {
    const { pulse, waits } = await load();
    run('reviewer', 'done');
    run('reviewer-security', 'running');
    expect([waits(true).length, waits(false).length]).toEqual([1, 1]);
    fs.writeFileSync(path.join(folder, 'wait-pulse-seen.json'), JSON.stringify({ at: 'x', keys: ['other'] }));
    expect(pulse()).toEqual([expect.stringMatching(/^REVIEWER DONE T-1 reviewer: it answered\. Next: read .*review-reviewer-codex\.md \(1 other reviewer of T-1 still running\)$/)]);
    expect([waits(true), waits(false)]).toEqual([[], []]);
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'wait-pulse-seen.json'), 'utf8')).keys[0]).toBe('other');
    expect(pulse()).toEqual([]);
    // The other one ends: only that one is new, for both.
    run('reviewer-security', 'crashed');
    expect(waits(true).map((x: { line: string }) => x.line)).toEqual([expect.stringMatching(/^REVIEWER NOT DONE T-1 reviewer-security: /)]);
    expect(pulse()).toEqual([expect.stringMatching(/^REVIEWER NOT DONE T-1 reviewer-security: .*receive T-1/)]);
    // A new run of the same reviewer is new.
    run('reviewer', 'done', 'run-2');
    expect(waits(false)).toHaveLength(1);
    expect(pulse()).toHaveLength(1);
  });

  it('a held task and a run --once tick mark nothing; --full and a new session name it again', async () => {
    const { pulse, waits } = await load();
    run('reviewer', 'done');
    expect(pulse({ heldIds: new Set(['T-1']) })).toEqual([]);
    expect(pulse({ skip: true })).toHaveLength(1);
    expect(waits(true)).toHaveLength(1);
    expect(pulse()).toHaveLength(1);
    expect(pulse({ full: true })).toHaveLength(1);
    expect(pulse({ cursor: { session: 'new' } })).toHaveLength(1);
  });

  it('failure path: runs that cannot be read are said in a display line, and nothing is marked', async () => {
    const { endedHelpers } = await load();
    const r = endedHelpers(queue(), { folder, runs: () => { throw new Error('fake-unreadable'); } });
    r.mark();
    expect(r).toMatchObject({ items: [], lines: [expect.stringContaining('fake-unreadable')] });
    expect(fs.existsSync(path.join(folder, 'wait-pulse-seen.json'))).toBe(false);
  });
});

describe('CODEX-QUOTA-PAUSE-1 acceptance 3: the usage limit pause in pulse-check, and the end of a wait --pulse', () => {
  const UL = require('../../../../plugin/scripts/orchestrator/lib/usageLimit.js') as any;
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-limit-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const save = (ms: number) => {
    const rec = { until: new Date(Date.now() + ms).toISOString(), at: new Date(Date.now() - 7200_000).toISOString(), type: null, source: 'client' };
    UL.write(folder, rec);
    return UL.whenText(rec);
  };
  const running = [task('RUN-1', { status: 'running', started: '2026-01-01T00:00:00.000Z' })];
  const said = async (tasks: object[], o: object = {}) => {
    const { usageLimitSaid } = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;
    return usageLimitSaid({ tasks }, { folder, cfg: {}, stopNow: () => UL.guard(UL.read(folder)), ...o }) as { look: string[]; lines: string[] };
  };

  it('shows the pause with its end and the running tracks, as a line to read', async () => {
    const when = save(3600_000);
    expect(await said(running)).toEqual({ look: [], lines: [expect.stringContaining(`is reached until ${when}`), 'Running when it hit: RUN-1.'] });
    expect(UL.read(folder)).not.toBeNull();
  });

  it('after the reset the running tracks are an item with their next step, once; with none it is only a line', async () => {
    save(-1000);
    expect(await said(running, { skip: true })).toEqual({ look: [], lines: [] }); // a run --once tick leaves it
    expect(await said(running)).toEqual({ look: [expect.stringMatching(/^The usage limit has reset\. .*RUN-1\. .*resume <id> --reason context/)], lines: [] });
    expect(await said(running)).toEqual({ look: [], lines: [] });
    save(-1000);
    expect(await said([])).toEqual({ look: [], lines: ['The usage limit has reset.'] });
  });

  it('a wait ends once when a pause it saw is over, and never for one that was over before it started', async () => {
    const { pauseEnd } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    let on = false;
    const over = pauseEnd(() => (on ? { code: 12 } : null));
    expect(over()).toBe(false);
    on = true;
    expect([over(), over()]).toEqual([false, false]);
    on = false;
    expect([over(), over()]).toEqual([true, false]);
  });
});

// AUD-B5-1: the sweep's drop set comes from the actions that succeeded, and it filters the GONE lines too.
const { goneLines, sweepDrop } = await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');
const SWP = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as any;

describe('AUD-B5-1: the pulse never hides a failed resume and never prints GONE and FIXED for one task', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const silentFacts = { now: NOW, tasks: [task('A', { status: 'running', started: new Date(NOW - 7_200_000).toISOString() })], silent: [{ id: 'A', silent_ms: 3_600_000 }], scratch: '/s' };
  const gone = [{ id: 'A', attempt: 1, agent: 'fake-agent', sign: 'session-ended', quietMs: 3_600_000 }];
  const runSweep = (code: number) => {
    const setup = SWP.setupFrom({});
    const planned = SWP.plan(SWP.detect(silentFacts, { setup }), { setup, memory: {} });
    const deps = { runSync: () => ({ code, out: 'AGENT: start the agent for A round 2\n' }), log: () => {} };
    return SWP.act(planned, { deps, memory: {}, now: NOW });
  };

  it('a resume that worked: FIXED, and both the SILENT and the GONE line are dropped', () => {
    const r = runSweep(0);
    const printed = [...r.items, ...r.lines, ...goneLines(gone, { drop: sweepDrop([], r.acted) })];
    expect(printed.filter((l) => /^FIXED silent A:/.test(l))).toHaveLength(1);
    expect(printed.filter((l) => /^GONE A:/.test(l))).toEqual([]);
  });

  it('a resume that exited 1: STUCK, not dropped, so the track stays visible (GONE line kept, no FIXED)', () => {
    const r = runSweep(1);
    const drop = sweepDrop([], r.acted);
    expect(drop.has('A')).toBe(false);
    const printed = [...r.items, ...r.lines, ...goneLines(gone, { drop })];
    expect(printed.some((l) => /^FIXED/.test(l))).toBe(false);
    expect(printed.filter((l) => /^STUCK silent A: .*tried and failed \(exit 1\)/.test(l))).toHaveLength(1);
    expect(printed.filter((l) => /^GONE A:/.test(l))).toHaveLength(1);
  });

  it('a gate waiter is dropped whatever the sweep did; a waiting track has no GONE line', () => {
    expect([...sweepDrop(['W'], [{ state: 'delivered', task: 'D' }, { state: 'silent', task: 'S' }])].sort()).toEqual(['S', 'W']);
    expect(goneLines([{ ...gone[0], id: 'W' }], { waiting: new Set(['W']) })).toEqual([]);
  });
});

// WEEKEND-REVIEW-1 Q1: the sweep resumes a GONE track by itself only when findSilent's filters hold for it too.
const { mergeLockStrict, reportStrict, resumableGone } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');

describe('WEEKEND-REVIEW-1: resumableGone, the GONE tracks the sweep may resume by itself', () => {
  const since = '2026-12-17T10:00:00.000Z';
  const gone = [{ id: 'G-1', attempt: 'a1', agent: 'x', sign: 'session-ended', quietMs: 3_600_000 }];
  const queueWith = (extra: Record<string, unknown> = {}) => ({
    tasks: [
      task('G-1', { status: 'running', branch: 'queue/G-1', started: since, attempts: [{ id: 'a1', state: 'running', reserved: since }], ...extra }),
      task('OTHER-1', { status: 'review' }),
    ],
  });
  const pick = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    resumableGone(queueWith(extra) as any, gone, {
      found: [],
      branches: () => ['queue/G-1'],
      busy: () => new Set<string>(),
      mergeLock: () => null,
      reportOf: () => null,
      ...over,
    } as any).map((x: any) => x.id);
  const unreadable = () => {
    throw new Error('fake-unreadable');
  };
  const written = (text: string) => ({ path: '/s/G-1/track-result.md', mtimeMs: Date.parse(since) + 60_000, text });

  it('a gone track nobody works on is kept; with an empty list nothing is read', () => {
    expect(pick()).toEqual(['G-1']);
    expect(resumableGone(queueWith() as any, [], { found: [], branches: unreadable } as any)).toEqual([]);
  });

  it.each([
    ['found as a delivery in this pulse', { found: [{ id: 'G-1' }] }, {}],
    ['a delivery report since the start', { reportOf: () => written('RESULT status=DONE branch=queue/G-1 commits=1\n') }, {}],
    ['another report since the start', { reportOf: () => written('RESULT status=BLOCKED branch=queue/G-1 commits=0\n') }, {}],
    ['being received or merged by a run', { busy: () => new Set(['G-1']) }, {}],
    ['holding the merge lock', { mergeLock: () => ({ task: 'G-1', command: 'merge' }) }, {}],
    ['maybe in a batch that holds the merge lock', { mergeLock: () => ({ task: 'batch', command: 'merge' }) }, {}],
    ['no worktree on its branch', { branches: () => [] }, {}],
    ['picked by a person', {}, { picked_by: 'owner' }],
    ['a cloud track', {}, { cloud: { state: 'running' } }],
  ])('not resumed: %s', (_what, over, extra) => {
    expect(pick(over, extra)).toEqual([]);
  });

  it('BUILDER-CRASH-1: a builder that has just ended is only named; the sweep resumes it after limits.silentMin, so a crash is no loop', () => {
    const queue = { ...queueWith(), limits: { silentMin: 20 } };
    const over = { found: [], branches: () => ['queue/G-1'], busy: () => new Set<string>(), mergeLock: () => null, reportOf: () => null };
    const after = (quietMin: number, sleptMin = 0) =>
      resumableGone(queue as any, [{ ...gone[0], sign: 'builder-ended', quietMs: quietMin * 60_000 }], { ...over, sleptMs: () => sleptMin * 60_000 } as any);
    expect(after(1)).toEqual([]);
    expect(after(20)).toHaveLength(1);
    // reviewer#1:M1: the time the machine slept is no quiet time.
    expect(after(120, 110)).toEqual([]);
    expect(after(120, 100)).toHaveLength(1);
  });

  it('SELF-LIVE-CODEX: a report the pulse holds back (the builder crashed with uncommitted work) is no delivery, so the crash is resumed after the quiet time', () => {
    const report = { reportOf: () => written('RESULT status=DONE branch=queue/G-1 commits=1\n') };
    expect(pick({ ...report, heldBack: () => true })).toEqual(['G-1']);
    expect(pick({ ...report, heldBack: () => false })).toEqual([]);
    expect(pick({ ...report, heldBack: unreadable })).toEqual([]);
  });

  it('SELF-LIVE-CODEX: the same with no heldBack given: the finish file of the crashed run decides, and limits.silentMin 0 is passed on', () => {
    const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js') as any;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-heldback-'));
    try {
      const report_file = path.join(dir, 'track-result.md');
      const text = 'RESULT status=DONE branch=queue/G-1 commits=1\n';
      fs.writeFileSync(report_file, text);
      const files = CR.runFiles(report_file, 'a1');
      const ended = (uncommitted: boolean) =>
        fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'G-1', attempt_id: 'a1', done: false, outcome: 'crashed', exit_code: 1, commits: 0, ahead: 1, uncommitted, report_status: 'DONE', finished_at: since }));
      const attempts = [{ id: 'a1', state: 'running', reserved: since, launched: { at: since, report_file, heartbeat_file: files.beat } }];
      const real = (limits: object) =>
        resumableGone({ ...queueWith({ attempts }), limits } as any, gone, {
          found: [], branches: () => ['queue/G-1'], busy: () => new Set<string>(), mergeLock: () => null, reportOf: () => written(text),
        } as any).map((x: any) => x.id);
      ended(true);
      expect(real({})).toEqual(['G-1']);
      expect(real({ silentMin: 0 })).toEqual([]);
      ended(false);
      expect(real({})).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('another task merging does not hold it back; an old report from before the start does not either', () => {
    expect(pick({ mergeLock: () => ({ task: 'OTHER-1', command: 'merge' }) })).toEqual(['G-1']);
    expect(pick({ reportOf: () => ({ ...written('RESULT status=DONE'), mtimeMs: Date.parse(since) - 1 }) })).toEqual(['G-1']);
  });

  it.each(['branches', 'busy', 'mergeLock', 'reportOf'])('state that cannot be read (%s): not resumed', (reader) => {
    expect(pick({ [reader]: unreadable })).toEqual([]);
  });

  it('a merge lock that is there and cannot be read holds every track back; none, or a stale readable one, does not (REVIEW-GUARDS-FIX-1)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gonelock-'));
    try {
      const picked = () => pick({ mergeLock: () => mergeLockStrict(root) });
      expect(picked()).toEqual(['G-1']);
      const lock = path.join(root, '.mergeLock');
      const token = path.join(lock, 'owner-1.json');
      fs.mkdirSync(lock);
      expect(picked()).toEqual([]);
      for (const text of ['', '{"pid": 1']) {
        fs.writeFileSync(token, text);
        expect(picked(), `token: ${text}`).toEqual([]);
      }
      fs.writeFileSync(token, JSON.stringify({ generation: 1, pid: 2 ** 30, hostname: os.hostname(), started: since, nonce: 'n', task: 'G-1', command: 'merge' }));
      expect(picked()).toEqual(['G-1']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('reportStrict: a missing report is null, one that cannot be read throws', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gone-'));
    try {
      const o = { id: 'G-1', scratchpad: root, attempts: [] };
      expect(reportStrict(o as any)).toBeNull();
      fs.mkdirSync(path.join(root, 'G-1'));
      const file = path.join(root, 'G-1', 'track-result.md');
      fs.writeFileSync(file, 'RESULT status=DONE\n');
      expect(reportStrict(o as any)?.text).toContain('status=DONE');
      const locked = { ...fs, readFileSync: () => { throw Object.assign(new Error('fake-locked'), { code: 'EBUSY' }); } };
      expect(() => reportStrict(o as any, locked as any)).toThrow(/cannot be read/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

// PPM-2: the pulse's part of push mode per-merge (cli/autoPush.mjs pulseAutoPush, pure): a failed background push is
// retried once its backoff is due, and the pulse prints one line only on a failure or a pause.
const { pulseAutoPush } = await import('../../../../plugin/scripts/orchestrator/cli/autoPush.mjs');
const APL = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js') as any;

describe('PPM-2: the pulse retries a failed background push once its backoff is due', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const mode = 'per-merge';

  it('a failure past its backoff: retry, with the failure line', () => {
    const r = pulseAutoPush({ mode, state: { status: 'failed', attempts: 1, at: ago(APL.BACKOFF_MS + 1000) }, now });
    expect(r.retry).toBe(true);
    expect(r.line).toBe('Push: failed (1 in a row), retrying now.');
  });

  it('a failure inside its backoff: no retry, the line says when', () => {
    const r = pulseAutoPush({ mode, state: { status: 'failed', attempts: 2, at: ago(60_000) }, now });
    expect(r.retry).toBe(false);
    expect(r.line).toBe('Push: failed, will retry in 9 min.');
  });

  it('many failures in a row: still retried, once the longest wait is over', () => {
    const state = { status: 'failed', attempts: 12, at: ago(APL.MAX_BACKOFF_MS) };
    expect(pulseAutoPush({ mode, state, now })).toEqual({ retry: true, line: 'Push: failed (12 in a row), retrying now.' });
    expect(pulseAutoPush({ mode, state, now: now - 60_000 })).toEqual({ retry: false, line: 'Push: failed, will retry in 1 min.' });
    // With the cause: a lasting one (a deleted branch, uncommitted changes) is retried without end, so it must be seen.
    const why = { ...state, error: 'the main checkout has uncommitted tracked changes.' };
    expect(pulseAutoPush({ mode, state: why, now }).line).toBe('Push: failed (12 in a row), retrying now: the main checkout has uncommitted tracked changes.');
    expect(pulseAutoPush({ mode, state: why, now: now - 60_000 }).line).toBe('Push: failed, will retry in 1 min: the main checkout has uncommitted tracked changes.');
  });

  it('a block (secret, red base, hold) is a line and no retry; a running push (lock held) is quiet', () => {
    expect(pulseAutoPush({ mode, state: { status: 'blocked', reason: 'secret-found' }, now })).toEqual({ retry: false, line: 'Push: blocked: secret found' });
    expect(pulseAutoPush({ mode, state: { status: 'pushing' }, lockBusy: true, now })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode, state: { status: 'failed', attempts: 1, at: ago(APL.BACKOFF_MS * 2) }, lockBusy: true, now })).toEqual({ retry: false, line: null });
  });

  it('PPM-2 r1 M2: a pushing state with the push lock free is a dead worker: retried, with a line', () => {
    const r = pulseAutoPush({ mode, state: { status: 'pushing', sha: 'a1' }, lockBusy: false, now });
    expect(r.retry).toBe(true);
    expect(r.line).toMatch(/stopped mid-round/);
  });

  it('PPM-2 r1 L1: a lifted merge-hold, base-red or push-check wait is retried, a remote ahead (synced now) and a secret hold with its recorded yes (blockLifted: autoPushRun.test.ts); a rejected push never is', () => {
    for (const reason of ['merge-hold', 'base-red', 'push-check-blocked', 'remote-ahead', 'secret-found']) {
      expect(pulseAutoPush({ mode, state: { status: 'blocked', reason }, lifted: true, now }).retry).toBe(true);
      expect(pulseAutoPush({ mode, state: { status: 'blocked', reason }, lifted: false, now }).retry).toBe(false);
    }
    for (const reason of ['rejected', 'sync-conflict', 'remote-rewritten', 'unsafe-push'])
      expect(pulseAutoPush({ mode, state: { status: 'blocked', reason }, lifted: true, now }).retry).toBe(false);
  });

  it('PPM-2 r1 M1: a wait on push-check\'s verdict prints "push per merge waits: <why>"', () => {
    const state = { status: 'blocked', reason: 'push-check-blocked', error: 'push per merge waits: CI is red at abc1234' };
    expect(pulseAutoPush({ mode, state, now })).toEqual({ retry: false, line: 'Push: push per merge waits: CI is red at abc1234' });
  });

  it('an ok push prints nothing; a pending tip newer than the pushed one is taken along', () => {
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a1' }, now })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a1', pending_tip: 'a1' }, now })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode, state: { status: 'ok', sha: 'a1', pending_tip: 'b2' }, now })).toEqual({ retry: true, line: null });
  });

  it('owner or threshold mode, or no state: nothing at all', () => {
    for (const m of ['owner', 'threshold']) expect(pulseAutoPush({ mode: m, state: { status: 'failed', attempts: 1, at: ago(APL.BACKOFF_MS * 2) }, now })).toEqual({ retry: false, line: null });
    expect(pulseAutoPush({ mode, state: null, now })).toEqual({ retry: false, line: null });
  });
});
