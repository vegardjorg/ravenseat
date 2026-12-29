// =============================================================
// queueNoAgent.test.ts: tracks marked running that no agent works on ("STARTED WITHOUT AGENT").
//
// Why: `fill` and `start` only mark a track running; the orchestrator starts the agent from the "Start these" lines.
// When fill ran where nobody read the output (a merge in the background, a script chaining merges), tracks stood
// "running" for hours without an agent and the queue stalled with no error. The rule is enforced in
// queueLogic.startedWithoutAgent (pure) and shown by queue.mjs show/state/pulse, so both are tested here: the pure
// function, and queue.mjs against a temporary git repo with a real worktree (never the main repo or the real queue).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

type Task = Record<string, unknown> & { id: string; status: string };
type Hit = { id: string; branch: string; migr_block: string | null; age_ms: number };

const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  startedWithoutAgent: (
    queue: { tasks: Task[] },
    option?: {
      worktreeBranches?: Set<string>;
      hasReport?: (o: Task) => boolean;
      now?: number;
      graceMin?: number;
    },
  ) => Hit[];
  withoutAgentLines: (list: Hit[]) => string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  reservedWithoutAgent: (queue: { tasks: Task[] }, option?: any) => (Hit & { prepared?: boolean; round?: number; reason?: string })[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  noAgentTracks: (queue: { tasks: Task[] }, option?: any) => (Hit & { prepared?: boolean })[];
  reportSinceStart: (o: Task, report: { mtimeMs: number } | null) => boolean;
  waitingOnCancelled: (queue: { tasks: Task[] }) => { id: string; dep: string }[];
  waitingOnCancelledLines: (list: { id: string; dep: string }[]) => string[];
  fillExcerpt: (out: string) => string[];
  filledSummary: (out: string) => { count: number; file: string | null; ids: string[] } | null;
  startReminderLine: (summary: { count: number; file: string | null; ids: string[] } | null) => string | null;
  noAgentMinFor: (queue: { limits?: Record<string, unknown> }) => number;
  parseLimit: (name: string, raw: string) => { val?: unknown; error?: string };
  NO_AGENT_GRACE_MIN: number;
  SILENT_CARD_MIN: number;
};

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const NOW = Date.parse('2026-10-31T10:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const running = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  status: 'running',
  class: 'K',
  branch: `queue/${id}`,
  started: ago(60),
  ...extra,
});

describe('startedWithoutAgent (pure)', () => {
  it('finds a running track older than the grace time with no worktree and no report', () => {
    const hits = L.startedWithoutAgent(
      { tasks: [running('A', { migr_block: '3600-3609' })] },
      { worktreeBranches: new Set(), now: NOW },
    );
    expect(hits).toEqual([{ id: 'A', branch: 'queue/A', migr_block: '3600-3609', age_ms: 60 * 60_000 }]);
  });

  it('leaves out a track whose branch is checked out in a worktree (the agent ran prepare-track)', () => {
    const hits = L.startedWithoutAgent(
      { tasks: [running('A')] },
      { worktreeBranches: new Set(['queue/A']), now: NOW },
    );
    expect(hits).toEqual([]);
  });

  it('gives a newly started track the grace time (the agent has not reached prepare-track yet)', () => {
    const fresh = running('A', { started: ago(L.NO_AGENT_GRACE_MIN - 1) });
    expect(L.startedWithoutAgent({ tasks: [fresh] }, { now: NOW })).toEqual([]);
    const late = running('A', { started: ago(L.NO_AGENT_GRACE_MIN) });
    expect(L.startedWithoutAgent({ tasks: [late] }, { now: NOW })).toHaveLength(1);
  });

  it('leaves out a delivered track (track-result.md exists, the worktree may be gone)', () => {
    const hits = L.startedWithoutAgent(
      { tasks: [running('A')] },
      { hasReport: (o) => o.id === 'A', now: NOW },
    );
    expect(hits).toEqual([]);
  });

  it('only looks at running tracks: picked, cloud, review, waiting and done are left out', () => {
    const tasks = [
      running('P', { picked_by: 'owner' }),
      running('C', { cloud: { started: ago(60) } }),
      running('R', { status: 'review' }),
      running('W', { status: 'waiting' }),
      running('D', { status: 'done' }),
      running('X', { started: 'not a date' }),
      running('N', { branch: undefined }),
    ];
    expect(L.startedWithoutAgent({ tasks }, { now: NOW })).toEqual([]);
  });

  it('the warning says what to do and names each track; nothing when all is well', () => {
    expect(L.withoutAgentLines([])).toEqual([]);
    const lines = L.withoutAgentLines(
      L.startedWithoutAgent({ tasks: [running('A'), running('B')] }, { now: NOW }),
    );
    expect(lines[0]).toMatch(/^STARTED WITHOUT AGENT \(2\)/);
    expect(lines[0]).toContain('ravenseat set <id> waiting');
    expect(lines[0]).toContain('fill --ids <id>');
    expect(lines.slice(1).map((l) => l.trim().split(/\s+/)[0])).toEqual(['A', 'B']);
  });
});

// A prepared round on a task the old worktree may still hold. The agent's start row is what turns it into running.
const HOOKS = { sandbox: false, network: 'hook', hooks: true };
const prepared = (id: string, extra: Partial<Task> = {}): Task =>
  running(id, {
    status: 'review',
    started: ago(120),
    resumed: [{ round: 1, reason: 'context', time: ago(30) }],
    attempts: [
      { id: 'a1', round: 0, state: 'ended', reserved: ago(120), ended: ago(60), guard: HOOKS },
      { id: 'a2', round: 1, state: 'reserved', reserved: ago(30), guard: HOOKS },
    ],
    ...extra,
  });
// An older agent, on another task: the proof that the start hook works in this project.
const HOOK_WORKS = [
  { time: ago(200), track: 'OLD', event: 'start', agent_id: 'x1', agent_type: 'track' },
  { time: ago(190), track: 'OLD', event: 'done', agent_id: 'x1', agent_type: 'track' },
];

describe('reservedWithoutAgent: an attempt no agent took (test report R1)', () => {
  it('finds a prepared round with no start row, whatever the old worktree does and whichever the reason', () => {
    for (const reason of ['context', 'fix']) {
      const o = prepared('G7', { resumed: [{ round: 1, reason, time: ago(30) }] });
      const hits = L.reservedWithoutAgent({ tasks: [o] }, { rows: HOOK_WORKS, now: NOW });
      expect(hits).toMatchObject([{ id: 'G7', prepared: true, round: 1, reason, age_ms: 30 * 60_000 }]);
      // The old worktree holds the branch: noAgentTracks still sees it.
      const both = L.noAgentTracks({ tasks: [o] }, { worktreeBranches: new Set(['queue/G7']), rows: HOOK_WORKS, now: NOW });
      expect(both.map((x) => x.id)).toEqual(['G7']);
    }
  });

  it('is quiet when an agent took the round: its start row, an unlabelled start, a commit or a report', () => {
    const o = prepared('G7');
    const tasks = { tasks: [o] };
    const label = (r: number) => (r ? `G7-r${r}` : 'G7');
    const live = [...HOOK_WORKS, { time: ago(20), track: label(1), event: 'start', agent_id: 'a9', agent_type: 'track' }];
    expect(L.reservedWithoutAgent(tasks, { rows: live, now: NOW })).toEqual([]);
    const unlabelled = [...HOOK_WORKS, { time: ago(20), track: null, event: 'start', agent_id: 'a9', agent_type: 'track' }];
    expect(L.reservedWithoutAgent(tasks, { rows: unlabelled, now: NOW })).toEqual([]);
    expect(L.reservedWithoutAgent(tasks, { rows: HOOK_WORKS, now: NOW, lastCommitMs: () => Date.parse(ago(5)) })).toEqual([]);
    expect(L.reservedWithoutAgent(tasks, { rows: HOOK_WORKS, now: NOW, reportOf: () => ({ mtimeMs: Date.parse(ago(5)) }) })).toEqual([]);
    // The ones from before the reservation say nothing about this round.
    expect(L.reservedWithoutAgent(tasks, { rows: HOOK_WORKS, now: NOW, lastCommitMs: () => Date.parse(ago(90)) })).toHaveLength(1);
    expect(L.reservedWithoutAgent(tasks, { rows: HOOK_WORKS, now: NOW, reportOf: () => ({ mtimeMs: Date.parse(ago(90)) }) })).toHaveLength(1);
  });

  it('is quiet in the grace time, for a task waiting for review, and on what it cannot judge', () => {
    const fresh = prepared('A', { attempts: [{ id: 'a2', round: 1, state: 'reserved', reserved: ago(L.NO_AGENT_GRACE_MIN - 1), guard: HOOKS }] });
    const ended = prepared('B', { attempts: [{ id: 'a1', round: 0, state: 'ended', reserved: ago(120), ended: ago(60), guard: HOOKS }] });
    const noHooks = prepared('C', { attempts: [{ id: 'a2', round: 1, state: 'reserved', reserved: ago(30), guard: { hooks: false } }] });
    const picked = prepared('D', { picked_by: 'owner' });
    const tasks = { tasks: [fresh, ended, noHooks, picked] };
    expect(L.reservedWithoutAgent(tasks, { rows: HOOK_WORKS, now: NOW })).toEqual([]);
    // The hook is off or broken: no start row at all, so no reservation can be judged.
    expect(L.reservedWithoutAgent({ tasks: [prepared('G7')] }, { rows: [], now: NOW })).toEqual([]);
  });

  it('a first start held by an old worktree is not prepared: it goes back in the queue, not through resume', () => {
    const o = running('G1', { attempts: [{ id: 'a1', round: 0, state: 'reserved', reserved: ago(30), guard: HOOKS }] });
    const [hit] = L.noAgentTracks({ tasks: [o] }, { worktreeBranches: new Set(['queue/G1']), rows: HOOK_WORKS, now: NOW });
    expect(hit.id).toBe('G1');
    expect(hit.prepared).toBeUndefined();
    expect(L.withoutAgentLines([hit])[0]).toMatch(/^STARTED WITHOUT AGENT \(1\)/);
  });

  it('reads the log only when a candidate exists, and lists a task once', () => {
    let reads = 0;
    const rows = () => (reads++, HOOK_WORKS);
    L.noAgentTracks({ tasks: [running('Z', { started: ago(1) })] }, { worktreeBranches: new Set(), rows, now: NOW });
    expect(reads).toBe(0);
    const o = running('G1', { attempts: [{ id: 'a1', round: 0, state: 'reserved', reserved: ago(30), guard: HOOKS }] });
    expect(L.noAgentTracks({ tasks: [o] }, { worktreeBranches: new Set(), rows, now: NOW })).toHaveLength(1);
  });

  it('the round warning gives the command that makes the same round again', () => {
    const lines = L.withoutAgentLines(L.reservedWithoutAgent({ tasks: [prepared('G7')] }, { rows: HOOK_WORKS, now: NOW }));
    expect(lines[0]).toMatch(/^ROUND WITHOUT AGENT \(1\)/);
    expect(lines[1]).toContain('ravenseat resume G7 --reason context');
  });
});

describe('a report from before the start (test report R2)', () => {
  it('turns no warning off; one from this start does', () => {
    const o = running('A');
    const old = { mtimeMs: Date.parse(ago(90)) };
    const fresh = { mtimeMs: Date.parse(ago(5)) };
    expect(L.reportSinceStart(o, old)).toBe(false);
    expect(L.reportSinceStart(o, fresh)).toBe(true);
    expect(L.reportSinceStart(o, null)).toBe(false);
    const q = { tasks: [o] };
    expect(L.noAgentTracks(q, { worktreeBranches: new Set(), reportOf: () => old, now: NOW })).toHaveLength(1);
    expect(L.noAgentTracks(q, { worktreeBranches: new Set(), reportOf: () => fresh, now: NOW })).toEqual([]);
  });
});

// PULSE-AGENT-1 (FR-76): a sign of life after the start or round keeps a live track off the NO AGENT list.
describe('activity after the start (PULSE-AGENT-1)', () => {
  it('a fresh sign of life drops the line; an old one, none or an error keeps it', () => {
    const q = { tasks: [running('A')] };
    const base = { worktreeBranches: new Set<string>(), now: NOW };
    expect(L.noAgentTracks(q, base)).toHaveLength(1);
    expect(L.noAgentTracks(q, { ...base, activityMs: () => Date.parse(ago(2)) })).toEqual([]);
    expect(L.noAgentTracks(q, { ...base, activityMs: () => Date.parse(ago(600)) })).toHaveLength(1);
    expect(L.noAgentTracks(q, { ...base, activityMs: () => null })).toHaveLength(1);
    expect(L.noAgentTracks(q, { ...base, activityMs: () => { throw new Error('x'); } })).toHaveLength(1);
    // A round prepared with no agent: activity before the round does not count, after it does.
    const o = running('G1', { attempts: [{ id: 'a1', round: 0, state: 'reserved', reserved: ago(30), guard: HOOKS }] });
    const r = { worktreeBranches: new Set(['queue/G1']), rows: HOOK_WORKS, now: NOW };
    expect(L.noAgentTracks({ tasks: [o] }, { ...r, activityMs: () => Date.parse(ago(40)) })).toHaveLength(1);
    expect(L.noAgentTracks({ tasks: [o] }, { ...r, activityMs: () => Date.parse(ago(3)) })).toEqual([]);
  });
});

describe('waiting on a cancelled task (test report R7)', () => {
  it('names the waiting task and what it waits on', () => {
    const tasks = [
      running('F9', { status: 'cancelled' }),
      running('F10', { status: 'waiting', depends_on: ['F9', 'F8'] }),
      running('F8', { status: 'waiting' }),
      running('F11', { status: 'running', depends_on: ['F9'] }),
    ];
    const list = L.waitingOnCancelled({ tasks });
    expect(list).toEqual([{ id: 'F10', dep: 'F9' }]);
    expect(L.waitingOnCancelledLines(list)[1]).toContain('F10  waits on F9');
    expect(L.waitingOnCancelledLines([])).toEqual([]);
  });
});

describe('the cards in ravenseat decide (test report R1, R4)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (q: unknown, o?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as { decisions: (inbox: unknown) => any[] };
  const cards = (tasks: Task[], option: Record<string, unknown>) =>
    D.decisions(T.board({ tasks, limits: {} }, { now: NOW, ...option }).inbox);
  const silent = (min: number) => [{ id: 'A', branch: 'queue/A', silent_ms: min * 60_000 }];

  it('a prepared round gets a card that only says what the orchestrator does', () => {
    const [card] = cards([prepared('G7')], {
      withoutAgent: [{ id: 'G7', branch: 'queue/G7', prepared: true, round: 1, reason: 'context' }],
    });
    expect(card).toMatchObject({ kind: 'stuck-no-agent', id: 'G7' });
    expect(card.context.join(' ')).toContain('ravenseat resume G7 --reason context');
    expect(card.options.map((x: { label: string }) => x.label)).toEqual(['Seen']);
  });

  it('a first start keeps the existing card with its choices', () => {
    const [card] = cards([running('A')], { withoutAgent: [{ id: 'A', branch: 'queue/A' }] });
    expect(card.kind).toBe('stuck-no-agent');
    expect(card.options.length).toBeGreaterThan(1);
  });

  it('a short silence stays off the cards, a long one gets one, and it goes when the track lives again', () => {
    expect(cards([running('A')], { silent: silent(30) })).toEqual([]);
    const [card] = cards([running('A')], { silent: silent(L.SILENT_CARD_MIN) });
    expect(card).toMatchObject({ kind: 'stuck-silent', id: 'A', kindName: 'Silent' });
    expect(card.options.map((x: { label: string }) => x.label)).toEqual(['Seen', 'Put it back in the queue']);
    expect(cards([running('A')], { silent: [] })).toEqual([]);
  });
});

describe('fillExcerpt in merge', () => {
  it('ends with the note that the tracks are only marked and that merge must not run unread', () => {
    const out = ['something', 'FILLED 1 track(s)', 'A: running', 'Start these in the SAME turn:', '  track A'].join(
      '\n',
    );
    const lines = L.fillExcerpt(out);
    expect(lines[0]).toBe('fill: FILLED 1 track(s)');
    expect(lines.at(-1)).toMatch(/only marked running/);
    expect(lines.at(-1)).toContain('--without-fill');
  });

  it('no note when nothing was filled', () => {
    expect(L.fillExcerpt('Nothing can be started now')).toEqual(['fill: Nothing can be started now']);
  });

  // FR-243: merge printed one of three triage helpers, so two ready tasks waited for a helper nobody was told to start.
  it('all helpers to start are kept when fill starts no track', () => {
    const helpers = ['TRIAGE 2 task(s) first (they do not start until they have a verdict):', '  A: added by an agent.', '  B: plan review.', 'Start these in the SAME turn:', '  subagent_type=x · message: A', '  subagent_type=x · message: B'];
    const none = 'Nothing can start now (see show and state).';
    expect(L.fillExcerpt([none, 'In the batch queue: C.', ...helpers].join('\n'))).toEqual([`fill: ${none}`, ...helpers]);
    const plan = helpers.map((l) => l.replace('TRIAGE', 'PLAN REVIEW'));
    expect(L.fillExcerpt([none, ...plan].join('\n'))).toEqual([`fill: ${none}`, ...plan]);
  });

  it('the task a limit holds is kept when fill starts no track, with and without helpers to start', () => {
    const none = 'Nothing can start now (see show and state).';
    const held = 'HELD BY A LIMIT N1: a slot is free, but 2 task(s) in the domain core run already (limit maxPerDomain 2).';
    expect(L.fillExcerpt([none, held, 'In the batch queue: C.'].join('\n'))).toEqual([`fill: ${none}`, held, 'In the batch queue: C.']);
    expect(L.fillExcerpt([none, held].join('\n'))).toEqual([`fill: ${none}`, held]);
    const helpers = ['TRIAGE 1 task(s) first (they do not start until they have a verdict):', '  A: added by an agent.'];
    expect(L.fillExcerpt([none, held, ...helpers].join('\n'))).toEqual([`fill: ${none}`, held, ...helpers]);
    expect(L.fillExcerpt([none, ...helpers, held].join('\n'))).toEqual([`fill: ${none}`, held, ...helpers]);
  });

  // fill records these lines as said (cli/context.mjs parallelWarning), so merge must show them, or no pulse does.
  it('the lines about a parked dependency that fill printed are kept, also when it started nothing or failed', () => {
    const D = require('../../../../plugin/scripts/orchestrator/lib/queueDiagnose.js');
    const parked = Array.from({ length: 12 }, (_, i) => ({ type: 'depends-on-parked', id: `T-${i}`, back: 0, class: 'complex', text: 'waits on the parked task P-1', recommendation: 'x' }));
    const said: string[] = D.diagnoseLines({ low: true, usedSlots: 0, max: 5, share: 0, threshold: 0.7, findings: parked });
    const kept = said.filter((l) => /depends-on-parked|more findings/.test(l));
    expect(kept).toHaveLength(10); // nine tasks and the "+3 more findings" line
    const out = ['Nothing can start now (see show and state).', ...said].join('\n');
    // What fill decided comes first, each parked line once, and the last line is kept too.
    expect(L.fillExcerpt(out)).toEqual(['fill: Nothing can start now (see show and state).', ...kept, said.at(-1)]);
    // A parked line that ends the output is not printed twice.
    expect(L.fillExcerpt(['Nothing can start now (see show and state).', ...kept].join('\n'))).toEqual(['fill: Nothing can start now (see show and state).', ...kept]);

    const merge = (code: number) => L.executeMerge({ o: { id: 'A' }, plan: { step: ['fill'], notes: [] }, base: 'main', currentBranch: 'main', run: () => ({ code, out }) });
    expect(merge(0).lines).toEqual(expect.arrayContaining(kept));
    const failed = merge(1);
    expect(failed.ok).toBe(false);
    expect(failed.lines).toEqual(kept);
  });
});

describe('queue.mjs show, state and pulse warn (against a temporary repo)', () => {
  it('warns about a running track without a worktree, and stops warning once a worktree has the branch', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-noagent-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], {
        env: cleanEnvNoGit(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        created: old,
        limits: {},
        next_migr: 3600,
        resolved: [],
        tasks: [
          {
            id: 'A',
            title: 'Task A',
            domain: 'dom-a',
            class: 'K',
            status: 'running',
            branch: 'queue/A',
            started: old,
            value: 5,
            content_min: 60,
            migr_tens: 0,
            depends_on: [],
            waiting_on: [],
            owned_files: ['lib/A.ts'],
          },
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({}));
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      // The stuck sweep rightly counts the agentless running task too (QUEUE-SWEEP-1); this test checks show's own warning.
      QUEUE_STUCK_PIGGYBACK: 'off',
    });
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };

    const show = run('show');
    expect(show.error).toBe('');
    // First in the output, so the after-compact hook's trimming never cuts it.
    expect(show.out.split('\n')[0]).toMatch(/^STARTED WITHOUT AGENT \(1\)/);
    expect(show.out).toMatch(/^\s+A\s+queue\/A\s+running for/m);
    expect(run('show', '--full').out.split('\n')[0]).toMatch(/^STARTED WITHOUT AGENT \(1\)/);
    const state = JSON.parse(run('state').out) as { withoutAgent: Hit[] };
    expect(state.withoutAgent.map((x) => x.id)).toEqual(['A']);
    expect(run('orchestrator', 'pulse', '--session', 'test').out).toContain('STARTED WITHOUT AGENT (1)');

    // The agent has run prepare-track: its worktree has the branch checked out.
    g(['worktree', 'add', '-q', '-b', 'queue/A', path.join(folder, 'wt-A')]);
    expect(run('show').out).not.toContain('STARTED WITHOUT AGENT');
    expect((JSON.parse(run('state').out) as { withoutAgent: Hit[] }).withoutAgent).toEqual([]);
  });
});

// GIT-SHARE-1: the track checks ask git once per question in a command (cli/tracks.mjs shareGit). The rule itself is unit
// tested in gitShare.test.ts; here real git moves the refs, and git's own trace (GIT_TRACE2_EVENT) says which git
// processes a command started. The text test runs each command twice on the same data with the clock held still: once
// with a module hook that takes the sharing out of tracks.mjs (the code as it was before), once as shipped.
describe('one git answer per question in a command (GIT-SHARE-1)', { timeout: 240_000 }, () => {
  type Git = (args: string[]) => string | null;
  const CLI = path.join(ROOT, 'scripts', 'orchestrator');
  const LIST = ['worktree', 'list', '--porcelain'];
  const lastCommit = (branch: string) => ['log', '-1', '--format=%ct', `refs/heads/${branch}`, '--'];

  /** A repo with main, and queue/A in a worktree of its own (every commit two hours old). */
  function makeRepo() {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gitshare-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const at = (cwd: string, args: string[], date = old) =>
      execFileSync('git', ['-C', cwd, ...ID, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: cleanEnvNoGit({ GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }),
      }).trim();
    const g = (...args: string[]) => at(repo, args);
    g('init', '-q', '-b', 'main');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const wt = path.join(folder, 'wt-A');
    g('worktree', 'add', '-q', '-b', 'queue/A', wt);
    return { folder, repo, wt, old, g, at };
  }

  /** The queue: A is silent in its worktree, B has a branch and no worktree, C is a round no agent took. */
  function makeQueue() {
    const r = makeRepo();
    r.g('branch', 'queue/B');
    r.g('branch', 'queue/C');
    const data = path.join(r.folder, 'data');
    fs.mkdirSync(data);
    const task = (id: string, extra: object = {}) => ({
      id, title: `Task ${id}`, domain: `dom-${id}`, class: 'K', status: 'running', branch: `queue/${id}`, started: r.old,
      value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: [`lib/${id}.ts`], ...extra,
    });
    const reserved = (id: string) => ({ attempts: [{ id: `${id}-a1`, round: 0, state: 'reserved', reserved: r.old, guard: HOOKS }] });
    fs.writeFileSync(
      path.join(data, 'queue.json'),
      JSON.stringify({ created: r.old, limits: { silentMin: 20 }, next_migr: 1, resolved: [], tasks: [task('A', reserved('A')), task('B'), task('C', reserved('C'))] }),
    );
    fs.writeFileSync(path.join(data, 'queue.config.json'), '{}');
    // The start hook works in this project: an older agent has a start row (reservedWithoutAgent needs one).
    const before = (ms: number) => new Date(Date.parse(r.old) - ms).toISOString();
    const rows = HOOK_WORKS.map((x) => ({ ...x, time: before(x.event === 'start' ? 600_000 : 500_000) }));
    fs.writeFileSync(path.join(data, 'times.jsonl'), rows.map((x) => `${JSON.stringify(x)}\n`).join(''));
    // The worktree's files are old too, so A has no sign of life.
    const old = new Date(r.old);
    fs.utimesSync(path.join(r.wt, '.git'), old, old);
    fs.utimesSync(r.wt, old, old);
    return { ...r, data };
  }

  /** The preload: a clock that stands still, and (unshared) tracks.mjs with every ask going to git, as before. */
  function writePreload(folder: string, now: number, unshared: boolean) {
    const file = path.join(folder, `preload-${unshared ? 'before' : 'after'}.mjs`);
    const hooks = path.join(folder, 'hooks.mjs');
    fs.writeFileSync(
      hooks,
      `export async function load(url, context, next) {
  const r = await next(url, context);
  if (!url.endsWith('/cli/tracks.mjs')) return r;
  const text = String(Buffer.from(r.source));
  const source = text.replace('(gitSharer ??= shareGit(gitRead, GIT_ROOT))(args)', 'gitRead(args)');
  if (source === text) throw new Error('queueNoAgent.test: the sharing line was not found in tracks.mjs');
  return { ...r, source };
}
`,
    );
    fs.writeFileSync(
      file,
      `import { register } from 'node:module';
const Real = Date;
globalThis.Date = class extends Real {
  constructor(...a) { if (a.length) super(...a); else super(${now}); }
  static now() { return ${now}; }
};
${unshared ? `register(${JSON.stringify(pathToFileURL(hooks).href)});` : ''}
`,
    );
    return pathToFileURL(file).href;
  }

  async function runTraced(q: ReturnType<typeof makeQueue>, command: string, preload: string, sweep = 'off') {
    const trace = path.join(q.folder, `trace-${fs.readdirSync(q.folder).length}.jsonl`);
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: q.data,
      QUEUE_CONFIG: path.join(q.data, 'queue.config.json'),
      QUEUE_ROOT: q.data,
      QUEUE_GIT: q.repo,
      QUEUE_TIME_LOG: path.join(q.data, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(q.data, 'transcripts'),
      QUEUE_STUCK_PIGGYBACK: sweep,
      QUEUE_LOAD: 'free=80,cpu=5',
      GIT_TRACE2_EVENT: trace,
      NODE_OPTIONS: `--import=${preload}`,
    });
    // Not spawnSync: it would hold the test worker still for the whole run, and vitest calls that a hang.
    const r = await new Promise<{ code: number | string; out: string; error: string }>((done) => {
      execFile(process.execPath, [path.join(CLI, 'queue.mjs'), ...command.split(' ')], { cwd: q.repo, env, timeout: 100_000, encoding: 'utf8' }, (e, out, error) =>
        done({ code: e ? (e.code ?? 'killed') : 0, out, error }),
      );
    });
    // The reads through lib/queueGit.js makeGit only (its --no-optional-locks), without git's own child processes.
    const argv = (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '')
      .split('\n')
      .filter((l) => l.includes('"event":"start"') && l.includes('--no-optional-locks'))
      .map((l) => (JSON.parse(l) as { argv: string[] }).argv.join(' '));
    return { ...r, argv, count: (args: string[]) => argv.filter((l) => l.endsWith(args.join(' '))).length };
  }

  // e2e-ok: only real git shows that its commits, packed refs and worktree changes move the files the sharing reads
  it('asks git again after a commit, a packed ref that moved, and a worktree added, switched or removed', async () => {
    const { shareGit } = (await import(pathToFileURL(path.join(CLI, 'cli', 'tracks.mjs')).href)) as { shareGit: (git: Git, root: string) => Git };
    const { folder, repo, wt, g, at } = makeRepo();
    let calls = 0;
    const git: Git = (args) => {
      calls += 1;
      return g(...args);
    };
    const ask = shareGit(git, repo);
    const before = ask(lastCommit('queue/A'));
    expect(ask(lastCommit('queue/A'))).toBe(before);
    ask(LIST);
    ask(LIST);
    expect(calls).toBe(2);

    at(wt, ['commit', '-q', '--allow-empty', '-m', 'new'], new Date().toISOString());
    const moved = ask(lastCommit('queue/A'));
    expect(Number(moved)).toBeGreaterThan(Number(before));
    g('pack-refs', '--all');
    expect(ask(lastCommit('queue/A'))).toBe(moved);
    g('update-ref', 'refs/heads/queue/A', 'main');
    g('pack-refs', '--all');
    expect(ask(lastCommit('queue/A'))).toBe(before);

    g('worktree', 'add', '-q', '-b', 'queue/B', path.join(folder, 'wt-B'));
    expect(ask(LIST)).toContain('refs/heads/queue/B');
    at(wt, ['switch', '-q', '--detach']);
    expect(ask(LIST)).not.toContain('refs/heads/queue/A');
    g('worktree', 'remove', path.join(folder, 'wt-B'));
    expect(ask(LIST)).not.toContain('refs/heads/queue/B');
    g('switch', '-q', '-c', 'side');
    expect(ask(LIST)).toContain('refs/heads/side');
  });

  // The pulse has one worktree list more: the stuck sweep's own look for an empty worktree (lib/stuckSweep.js
  // noAgentFacts), a check of its own that asks through the pulse round and not through tracks.mjs.
  // e2e-ok: the printed text and the git processes of the two real commands are the acceptance criteria
  // show passes its NO AGENT list on (TEST-FAST-2), so it asks for a last commit once also without the sharing.
  it.each([['show', 1, 1], ['pulse-check', 2, 2]])('%s asks once per question and prints the same text as without the sharing', async (command, lists, commits) => {
    const q = makeQueue();
    const now = Date.now();
    const start = path.join(q.folder, 'data-start');
    fs.cpSync(q.data, start, { recursive: true, preserveTimestamps: true });
    const before = await runTraced(q, command, writePreload(q.folder, now, true));
    // The first run changed the data (the sweep acts, the pulse remembers what it said): start from the same data again.
    fs.rmSync(q.data, { recursive: true, force: true, maxRetries: 5 });
    fs.cpSync(start, q.data, { recursive: true, preserveTimestamps: true });
    const after = await runTraced(q, command, writePreload(q.folder, now, false));
    expect(before.out).toMatch(/WITHOUT AGENT|NO AGENT/);
    expect(after.out).toBe(before.out);
    expect(after.error).toBe('');
    expect(after.code).toBe(before.code);
    for (const id of ['A', 'B', 'C']) {
      expect(before.count(lastCommit(`queue/${id}`))).toBeGreaterThanOrEqual(commits);
      expect(after.count(lastCommit(`queue/${id}`)), after.argv.join('\n')).toBe(1);
    }
    expect(before.count(LIST)).toBeGreaterThan(lists);
    expect(after.count(LIST), after.argv.join('\n')).toBe(lists);
  });

  // TEST-FAST-2: the track checks and the budget share one read of the time log in a command (cli/tracks.mjs timeLogOnce).
  /** A preload that notes every read of the time log in `reads`, and refuses each one when `refuse` is set. */
  function countLogReads(q: ReturnType<typeof makeQueue>, refuse = false) {
    const reads = path.join(q.folder, 'log-reads.txt');
    const file = path.join(q.folder, `count-${refuse ? 'refuse' : 'read'}.mjs`);
    fs.writeFileSync(reads, '');
    fs.writeFileSync(
      file,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { openSync, readFileSync, appendFileSync } = fs;
let inside = false;
const see = (f) => {
  if (inside || !/times[^\\\\/]*\\.jsonl$/.test(String(f))) return;
  // The sweep's sleep check looks at the last bytes for times only (lib/sleepGap.js tail): no read of the rows.
  if (/sleepGap\\.js/.test(String(new Error().stack))) return;
  appendFileSync(${JSON.stringify(reads)}, 'read\\n');
  if (${refuse}) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
};
fs.openSync = (f, flags, ...r) => {
  if ((flags ?? 'r') === 'r') see(f);
  return openSync(f, flags, ...r);
};
fs.readFileSync = (f, ...r) => {
  see(f);
  inside = true;
  try { return readFileSync(f, ...r); } finally { inside = false; }
};
syncBuiltinESMExports();
`,
    );
    return { preload: pathToFileURL(file).href, count: () => fs.readFileSync(reads, 'utf8').split('\n').filter(Boolean).length };
  }
  function withBudget(q: ReturnType<typeof makeQueue>) {
    const file = path.join(q.data, 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8')) as { limits: Record<string, unknown> };
    queue.limits.dailyBudget = 50;
    fs.writeFileSync(file, JSON.stringify(queue));
  }

  // e2e-ok: the acceptance criterion counts the reads of the real command
  it.each(['show', 'show --full', 'state'])('%s reads the time log once, also with a daily budget', async (command) => {
    const q = makeQueue();
    withBudget(q);
    const log = countLogReads(q);
    const r = await runTraced(q, command, log.preload);
    expect(r.code, r.error).toBe(0);
    expect(r.error).toBe('');
    // All three tracks are still found: B has no agent, A and C are rounds no agent took (that needs the older start row).
    if (command === 'state') expect((JSON.parse(r.out) as { withoutAgent: Hit[] }).withoutAgent.map((x) => x.id).sort()).toEqual(['A', 'B', 'C']);
    else for (const id of ['A', 'B', 'C']) expect(r.out).toMatch(new RegExp(`^\\s+${id}\\s+queue/${id}\\s`, 'm'));
    expect(log.count()).toBe(1);
  });

  // general-RV72. e2e-ok: only the real command runs the stuck sweep before the view
  it.each(['show', 'show --full'])('%s reads the time log once with the stuck sweep on too', async (command) => {
    const q = makeQueue();
    withBudget(q);
    const log = countLogReads(q);
    const r = await runTraced(q, command, log.preload, '');
    expect(r.code, r.error).toBe(0);
    // The sweep ran (its throttle mark) and the view still finds all three tracks.
    expect(JSON.parse(fs.readFileSync(path.join(q.data, 'stuck-sweep.json'), 'utf8'))).toHaveProperty('report_at');
    for (const id of ['A', 'B', 'C']) expect(r.out).toMatch(new RegExp(`^\\s+${id}\\s+queue/${id}\\s`, 'm'));
    expect(log.count()).toBe(1);
  });

  // e2e-ok: the refusal has to go through the real command to show that it still ends well
  it('show goes on when the time log cannot be read, and says that the budget is unknown', async () => {
    const q = makeQueue();
    withBudget(q);
    const log = countLogReads(q, true);
    const r = await runTraced(q, 'show', log.preload);
    expect(r.code, r.error).toBe(0);
    expect(log.count()).toBeGreaterThan(0);
    // Without rows a round no agent took is not known: B and C have no worktree, and A counts as silent.
    expect(r.out).toMatch(/^STARTED WITHOUT AGENT \(2\)/);
    expect(r.out).toMatch(/^SILENT \(1\)/m);
    expect(r.error.trim().split(/\r?\n/)).toEqual([expect.stringMatching(/^WARNING: could not find the usage in .*\(EACCES\); the budget guard assumes 0 USD today\.$/)]);
  });
});

describe('limits.noAgentMin: the grace time before NO AGENT', () => {
  it('limits.noAgentMin wins over the default, 0 turns it off, and limit accepts it', () => {
    expect(L.noAgentMinFor({})).toBe(L.NO_AGENT_GRACE_MIN);
    expect(L.noAgentMinFor({ limits: { noAgentMin: 5 } })).toBe(5);
    expect(L.noAgentMinFor({ limits: { noAgentMin: 'x' } })).toBe(L.NO_AGENT_GRACE_MIN);
    expect(L.parseLimit('noAgentMin', '5')).toEqual({ val: 5 });
    expect(L.parseLimit('noAgentMin', 'x').error).toMatch(/integer/);
  });

  it('a track 6 min old is NO AGENT with noAgentMin 5, not with the default', () => {
    const tasks = [running('A', { started: ago(6) })];
    expect(L.startedWithoutAgent({ tasks }, { now: NOW })).toEqual([]);
    const strict = { tasks, limits: { noAgentMin: 5 } };
    expect(L.startedWithoutAgent(strict, { now: NOW })).toHaveLength(1);
    expect(L.noAgentTracks(strict, { now: NOW })).toHaveLength(1);
    // An explicit graceMin still wins (the tests and callers that pass one).
    expect(L.startedWithoutAgent(strict, { now: NOW, graceMin: 10 })).toEqual([]);
  });

  it('noAgentMin 0 turns the check off', () => {
    const off = { tasks: [running('A')], limits: { noAgentMin: 0 } };
    expect(L.startedWithoutAgent(off, { now: NOW })).toEqual([]);
    expect(L.noAgentTracks(off, { now: NOW })).toEqual([]);
  });
});

describe('the start reminder at the very end of merge', () => {
  const out = [
    'something',
    'FILLED 2 track(s) (head abcdef12); the details are in /tmp/s/queue-fill.json.',
    'A  spor  migr -  (30 min $1.0)',
    'B  spor  migr 3600-3609  (was already running)  (40 min $2.0)',
    'Start these in the SAME turn:',
    '  Agent spor: Start track A',
  ].join('\n');

  it('reads the filled tracks and the fill file from the fill output', () => {
    expect(L.filledSummary(out)).toEqual({ count: 2, file: '/tmp/s/queue-fill.json', ids: ['A', 'B'] });
    expect(L.filledSummary('Nothing can be started now')).toBeNull();
  });

  it('one line that names the tracks and where the agent lines are, without repeating them', () => {
    const line = L.startReminderLine(L.filledSummary(out));
    expect(line).toMatch(/^START NOW: /);
    expect(line).toContain('A, B');
    expect(line).toContain('/tmp/s/queue-fill.json');
    expect(line).toContain('Start these in the SAME turn');
    expect(line).not.toContain('Agent spor');
    expect(L.startReminderLine(null)).toBeNull();
  });
});
