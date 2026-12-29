// =============================================================
// ownerWait.test.ts: `ravenseat wait` exits when the owner acts, and only then.
//
// The orchestrator only runs when an agent finishes or the owner types in the session, so a board answer could sit
// unseen. `ravenseat wait` (cli/wait.mjs, rules in lib/ownerWait.js) runs in the background and exits on an owner action. Proven
// where it is enforced: the pure rules in ownerWait.js, and queue.mjs wait spawned as a child process against a queue in
// a temporary folder (never the real one), with short debounce and timeout values:
//   - an owner resolve fires it (exit 0, one OWNER ACTED line, never the answer text),
//   - agent and orchestrator writes and actions from before the start do not; --since moves the start point,
//   - the debounce window batches several actions into one line,
//   - TIMEOUT exits 0 with "TIMEOUT, nothing changed" (FB-1 #69: exit 10 woke the session as if it failed),
//   - one waiter at a time (ALREADY WAITING), a stale lock is taken over, the lock and the heartbeat are removed on exit,
//   - the heartbeat file is written, and the board's heartbeatState reads it.
// And the reminder line (IN-9 #61): waitingOnYouLine gives "N waiting on you: <ids>" for the open owner questions, and
// `orchestrator pulse` prints it, so the orchestrator can repeat it in the chat instead of a blocking dialog.
// OQ-QUIET: with `quiet` the line comes only when the set of open ids changed since the last print in the session
// (again after compaction through forgetQuiet, or when asked with force), from a small state file.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// TSTL-6: every command this file starts gets an explicit, clean environment: only what the OS and node need to start
// a process, the test's own QUEUE_* paths, and a home folder inside the test's temp folder. Before, each child got the
// whole inherited process.env: inside a gate run or a track that carries RAVENSEAT_*, GIT_*, QUEUE_* and the owner's
// home (installed plugin, settings), so the child ran another setup than the test meant. VITEST stays set on purpose:
// the product reads it to stay off the network and away from the browser under a test runner.
const OS_KEYS = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|LANG)$/i;
function cleanEnv(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (OS_KEYS.test(k) && v != null) env[k] = v;
  return { ...env, HOME: root, USERPROFILE: root, VITEST: '1', NODE_ENV: 'test', DISABLE_UPDATES: '1', ...extra };
}

type Change = { id?: string; pid?: string; field: string; before: unknown; after: unknown };
type Entry = { nr: number; at: string; by: string; action: string; changes: Change[]; undone?: { at: string; by: string } };
type Task = Record<string, unknown> & { id: string };
type Queue = {
  tasks: Task[];
  changelog?: Entry[];
  resolutions?: Record<string, { time: string; answer: string | null; by: string | null }>;
  auto_accepted?: { id: string; at: string }[];
  [k: string]: unknown;
};
type Act = { action: string; id: string };
type Quiet = { folder?: string; file?: string; session?: string | null; kind?: string; force?: boolean; now?: number };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const W = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as {
  OWNER_BY: Set<string>;
  HEARTBEAT_FILE: string;
  LISTENING_MAX_AGE_MS: number;
  lastLogNr: (q: Queue) => number;
  snapshot: (q: Queue, o?: { since?: number | null }) => unknown;
  startBase: (q: Queue, saved: unknown, o?: { since?: number | null }) => unknown;
  ownerActions: (q: Queue, base: unknown) => Act[];
  actedLine: (acts: Act[]) => string;
  trackKeys: (noAgent: unknown[], silent: unknown[]) => string[];
  tracksLine: (keys: string[]) => string;
  pidAlive: (pid: unknown) => boolean;
  heartbeatState: (folder: string, now?: number) => { listening: boolean; beatAt: string | null };
  waitingOnYouLine: (q: Queue, o?: { max?: number; reminder?: string; quiet?: Quiet | null }) => string | null;
  QUIET_KEEP: number;
  quietFile: (folder: string | null | undefined) => string | null;
  quietStep: (
    state: unknown,
    o: { key: string; ids: string[]; force?: boolean; now?: number },
  ) => { print: boolean; write: boolean; state: { lines: Record<string, { ids: string[]; at: string }> } };
  quietSays: (ids: string[], o?: Quiet) => boolean;
  forgetQuiet: (folder: string | null, o?: { file?: string | null; session?: string | null }) => boolean;
  decideLine: (
    q: Queue | null | (() => Queue | null),
    o?: { reminder?: string; now?: number; quiet?: Quiet | null; stamp?: { mtimeMs: number; size: number } | null },
  ) => string | null;
  HELPER_RUN_ENV: string;
  inTrackSession: (input: { agent?: { id?: string; type?: string }; cwd?: string }, env?: Record<string, string>) => boolean;
};

const T0 = '2026-10-01T00:00:00.000Z';
const T1 = '2026-11-01T10:00:00.000Z';
const SECRET = 'the-secret-answer-text';

function task(id: string, x: Record<string, unknown> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    domain: 'client',
    class: 'K',
    status: 'waiting',
    mission: 'Do it.',
    project: 'tasks',
    feature: 'f',
    value: 5,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    added_at: T0,
    ...x,
  };
}

/** A queue with: T-1 plain, T-2 waiting on Q1/Q2, T-3 proposed by an agent, T-4 done and waiting on QA. */
function baseQueue(): Queue {
  return {
    created: T0,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7 },
    resolved: [],
    projects: { tasks: { title: 'Tasks', prefixes: ['T-'] } },
    tasks: [
      task('T-1'),
      task('T-2', { waiting_on: ['Q1', 'Q2'] }),
      task('T-3', { status: 'proposed', added_by: 'T-1' }),
      task('T-4', { status: 'done', qa_status: 'waiting', done: T0 }),
    ],
    question: {
      Q1: { type: 'question', text: 'Which one?', added_at: T0 },
      Q2: { type: 'question', text: 'And this?', added_at: T0 },
    },
    changed: T0,
  };
}

const entry = (nr: number, by: string, id = 'T-1', action = 'edit'): Entry => ({
  nr,
  at: T1,
  by,
  action,
  changes: [{ id, field: 'value', before: 5, after: 6 }],
});

// ---- The pure rules ----
describe('ownerWait.js: what counts as an owner action', () => {
  it('a changelog entry by owner or theBoard after the start point counts; agents, ravenseat and older entries do not', () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'theBoard')];
    const base = W.snapshot(q);
    q.changelog.push(entry(2, 'T-2'), entry(3, 'ravenseat'), entry(4, 'theBoard', 'T-2', 'cancel'));
    expect(W.ownerActions(q, base)).toEqual([{ action: 'cancel', id: 'T-2' }]);
    // --since 0: the first entry counts too.
    expect(W.ownerActions(q, W.snapshot(baseQueue(), { since: 0 }))).toEqual([
      { action: 'edit', id: 'T-1' },
      { action: 'cancel', id: 'T-2' },
    ]);
  });

  it('resolve, approve, qa ok, qa fail, add and undo by the owner are found; auto and agent ones are not', () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'T-2')];
    const base = W.snapshot(q);
    q.resolutions = {
      Q1: { time: T1, answer: SECRET, by: 'owner' },
      Q2: { time: T1, answer: 'x', by: null },
    };
    q.tasks[2].approved = T1;
    q.tasks[3].qa_ok = T1;
    q.tasks[0].qa_status = 'deviation';
    q.tasks[0].qa_note = SECRET;
    q.tasks.push(task('T-5', { added_by: 'owner' }), task('T-6', { added_by: 'T-1' }));
    q.tasks.push(task('T-1-QA1', { added_by: 'owner', qa_original: 'T-1' }));
    q.changelog[0].undone = { at: T1, by: 'theBoard' };
    const acts = W.ownerActions(q, base);
    expect(acts).toEqual([
      { action: 'undo', id: 'T-1' },
      { action: 'resolve', id: 'Q1' },
      { action: 'qa fail', id: 'T-1' },
      { action: 'approve', id: 'T-3' },
      { action: 'qa ok', id: 'T-4' },
      { action: 'add', id: 'T-5' },
    ]);
    expect(W.actedLine(acts)).toBe('OWNER ACTED: undo T-1; resolve Q1; qa fail T-1; approve T-3; qa ok T-4; add T-5');
    expect(W.actedLine(acts)).not.toContain(SECRET);
  });

  it('an approval and a QA ok by a plugin are not owner actions; the owner in chat is', () => {
    const acts = (by: string) => {
      const q = baseQueue();
      const base = W.snapshot(q);
      Object.assign(q.tasks[2], { approved: T1, approved_by: by });
      Object.assign(q.tasks[3], { qa_ok: T1, qa_ok_by: by });
      return W.ownerActions(q, base);
    };
    expect(acts('hook:bot')).toEqual([]);
    expect(acts('owner in chat (bot)')).toEqual([{ action: 'approve', id: 'T-3' }, { action: 'qa ok', id: 'T-4' }]);
  });

  it('an auto-accepted proposal and an auto QA close are not owner actions', () => {
    const q = baseQueue();
    const base = W.snapshot(q);
    q.tasks[2].approved = T1;
    q.auto_accepted = [{ id: 'T-3', at: T1 }];
    q.tasks[3].qa_ok = T1;
    q.tasks[3].qa_ok_by = 'auto';
    expect(W.ownerActions(q, base)).toEqual([]);
  });

  it('an owner answer through ravenseat resume is an action, a new answer again, and an orchestrator answer is not', () => {
    const q = baseQueue();
    const base = W.snapshot(q);
    q.tasks[0].resumed = [{ round: 1, reason: 'context', answer: SECRET, answered_at: T1 }];
    expect(W.ownerActions(q, base)).toEqual([]);
    q.tasks[0].resumed = [{ round: 1, reason: 'context', answer: SECRET, answered_at: T1, by: 'owner' }];
    const acts = W.ownerActions(q, base);
    expect(acts).toEqual([{ action: 'answer', id: 'T-1' }]);
    expect(W.actedLine(acts)).toBe('OWNER ACTED: answer T-1');
    expect(W.ownerActions(q, W.snapshot(q))).toEqual([]);
  });

  it('an answer whose `by` only looks like the owner in chat, or is a plugin, is no owner answer', () => {
    for (const by of ['owner in chat (bot)', 'hook:bot']) {
      const q = baseQueue();
      const base = W.snapshot(q);
      q.tasks[0].resumed = [{ round: 1, reason: 'context', answer: SECRET, answered_at: T1, by }];
      expect(W.ownerActions(q, base), by).toEqual([]);
    }
  });

  it('startBase: what the owner did after the last waiter ended counts; the session\'s own chat answers and what was said do not', () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'theBoard')];
    q.resolutions = { Q1: { time: T0, answer: 'said', by: 'owner' } };
    // As the file holds it: written without the empty fields.
    const saved = JSON.parse(JSON.stringify(W.snapshot(q), (_k, v) => (v === null ? undefined : v)));
    const since = (o?: { since?: number }) => W.ownerActions(q, W.startBase(q, saved, o));
    expect(since()).toEqual([]);
    q.resolutions.Q2 = { time: T1, answer: SECRET, by: 'owner', owner_said: 'yes' } as never;
    expect(since(), 'recorded by the session from the chat').toEqual([]);
    q.resolutions.Q2 = { time: T1, answer: SECRET, by: 'owner' };
    q.tasks[2].approved = T1;
    q.changelog.push(entry(2, 'theBoard', 'T-2', 'cancel'));
    expect(since()).toEqual([{ action: 'cancel', id: 'T-2' }, { action: 'resolve', id: 'Q2' }, { action: 'approve', id: 'T-3' }]);
    expect(since({ since: 2 }), '--since moves the changelog start point only').toEqual([{ action: 'resolve', id: 'Q2' }, { action: 'approve', id: 'T-3' }]);
    // Nothing saved, a broken value, or one from a longer changelog (another queue): it starts from now.
    for (const bad of [null, undefined, 'text', [], {}, { ...saved, nr: 'x' }, { ...saved, resolutions: [] }, { ...saved, ids: 'T-1' }, { ...saved, nr: 9 }])
      expect(W.startBase(q, bad), JSON.stringify(bad)).toEqual(W.snapshot(q));
  });

  it('trackKeys and tracksLine: a new round is a new key, and only ids are printed', () => {
    const keys = W.trackKeys(
      [{ id: 'G1' }, { id: 'G7', prepared: true, round: 2 }],
      [{ id: 'G3' }],
    );
    expect(keys).toEqual(['no-agent G1', 'no-agent G7 r2', 'silent G3']);
    expect(W.tracksLine(keys)).toBe('TRACKS NEED A LOOK: no-agent G1, G7 r2; silent G3');
  });

  it('heartbeatState: fresh is listening, old or missing or broken is not', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wait-hb-'));
    try {
      expect(W.heartbeatState(dir).listening).toBe(false);
      const file = path.join(dir, W.HEARTBEAT_FILE);
      const now = Date.parse(T1);
      fs.writeFileSync(file, JSON.stringify({ pid: 1, startedAt: T1, beatAt: T1 }));
      expect(W.heartbeatState(dir, now + 30_000).listening).toBe(true);
      expect(W.heartbeatState(dir, now + W.LISTENING_MAX_AGE_MS + 1).listening).toBe(false);
      fs.writeFileSync(file, '{ not json');
      expect(W.heartbeatState(dir).listening).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- queue.mjs wait as a child process ----
describe('queue.mjs wait', () => {
  const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let root = '';
  let folder = '';
  let env: NodeJS.ProcessEnv = {};
  const children: ChildProcess[] = [];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wait-'));
    folder = path.join(root, 'q');
    fs.mkdirSync(folder);
    env = cleanEnv(root, {
      QUEUE_ROOT: root,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(root, 'no-config.json'),
      QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      QUEUE_GIT: root,
    });
  });
  afterEach(async () => {
    // A waiter still running holds the folder open (its cwd) on Windows: stop it and wait for it to close first.
    for (const c of children.splice(0))
      if (c.exitCode == null && c.signalCode == null) {
        const closed = new Promise((r) => c.on('close', r));
        c.kill();
        await closed;
      }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const writeQueue = (q: Queue) => fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(q, null, 2));
  // The waiter lock: a lib/queueLock.js folder; wait.lock is the file of older versions (still honoured).
  const lockFile = () => path.join(folder, '.waitLock');
  const legacyLock = () => path.join(folder, 'wait.lock');
  /** The token of the waiter that holds the lock. */
  const lockOwner = () => {
    const names = fs.readdirSync(lockFile()).filter((n) => /^owner-\d+\.json$/.test(n));
    return JSON.parse(fs.readFileSync(path.join(lockFile(), names[0]), 'utf8'));
  };
  const beatFile = () => path.join(folder, W.HEARTBEAT_FILE);
  /** Asks whether the answer of review AR-1's Claude agent is held, with the beat the running waiter has written. */
  const holdHandBack = (): string | null => {
    const at = new Date().toISOString();
    const claude = { state: 'waiting', at, told: at, session: true };
    fs.writeFileSync(path.join(folder, 'adv-review.json'), JSON.stringify({ seq: 1, running: { id: 'AR-1', at, status: 'running', agents: { claude } } }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AR = require('../../../../plugin/scripts/orchestrator/lib/advReview.js');
    const mission = 'Read C:/q/assignment-claude.md and follow it. Adversarial review AR-1 of main, read-only.';
    return AR.holdHandBack({ folder, mission, typeOf: () => 'reviewer-challenger' });
  };

  /** Starts queue.mjs with the arguments; `done` resolves with the exit code and the output. */
  function start(...args: string[]) {
    const p = spawn(process.execPath, [QUEUE_MJS, ...args], { cwd: root, env });
    children.push(p);
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.stderr!.on('data', (d) => (out += String(d)));
    const done = new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      p.on('error', reject);
      p.on('close', (code) => resolve({ code, out }));
    });
    return { p, done, out: () => out };
  }
  const ravenseat = async (...args: string[]) => {
    const r = await start(...args).done;
    expect(r.code, r.out).toBe(0);
    return r.out;
  };
  /** Polls until the waiter has written its start line (it then holds the lock and has taken its snapshot). */
  async function started(w: { out: () => string }) {
    const deadline = Date.now() + 30_000;
    while (!/Waiting for the owner/.test(w.out())) {
      if (Date.now() > deadline) throw new Error(`the waiter did not start: ${w.out()}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  it('fires on an owner resolve: one OWNER ACTED line with the id, never the answer text; lock and heartbeat removed', async () => {
    writeQueue(baseQueue());
    const w = start('wait', '--debounce', '0.5', '--timeout', '0.05');
    await started(w);
    expect(fs.existsSync(lockFile())).toBe(true);
    const beat = JSON.parse(fs.readFileSync(beatFile(), 'utf8'));
    expect(beat.pid).toBe(w.p.pid);
    expect(beat.mode).toBe('plain');
    // The real plain waiter's beat never holds the answer of the review's Claude agent.
    expect(holdHandBack()).toBeNull();
    expect(Number.isFinite(Date.parse(beat.startedAt))).toBe(true);
    expect(Number.isFinite(Date.parse(beat.beatAt))).toBe(true);
    expect(W.heartbeatState(folder).listening).toBe(true);
    await ravenseat('resolve', 'Q1', '--answer', SECRET, '--by', 'owner');
    const r = await w.done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('OWNER ACTED: resolve Q1\n');
    expect(r.out).toContain('run: ravenseat resolutions --unlogged Q1\n');
    expect(r.out).not.toContain(SECRET);
    expect(r.out.match(/OWNER ACTED/g)).toHaveLength(1);
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(fs.existsSync(beatFile())).toBe(false);
  });

  it('an answer given between two waiters wakes the second one at once, and never a third; a broken saved state starts from now', async () => {
    writeQueue(baseQueue());
    const first = start('wait', '--debounce', '0', '--timeout', '0.05');
    await started(first);
    await ravenseat('resolve', 'Q1', '--answer', SECRET, '--by', 'owner');
    expect((await first.done).out).toContain('OWNER ACTED: resolve Q1\n');
    // The session works; the owner answers the next question on the board.
    await ravenseat('resolve', 'Q2', '--answer', SECRET, '--by', 'owner');
    // The debounce is longer than the timeout: only a wake at once gives the line.
    const second = await start('wait', '--debounce', '60', '--timeout', String(20 / 3600)).done;
    expect(second.code, second.out).toBe(0);
    expect(second.out).toContain('OWNER ACTED: resolve Q2\n');
    const short = ['wait', '--debounce', '0', '--timeout', String(1 / 3600)];
    const third = await start(...short).done;
    expect(third.out).toContain('TIMEOUT, nothing changed');
    expect(third.out).not.toContain('OWNER ACTED');
    // A waiter that ended on a timeout has a start point too: what comes after it wakes the next.
    await ravenseat('approve', 'T-3');
    expect((await start('wait', '--debounce', '60', '--timeout', String(20 / 3600)).done).out).toContain('OWNER ACTED: approve T-3\n');
    const saved = path.join(folder, 'wait-handover.json');
    expect(fs.existsSync(saved)).toBe(true);
    await ravenseat('qa', 'ok', 'T-4');
    fs.writeFileSync(saved, '{ not json');
    expect((await start(...short).done).out).toContain('TIMEOUT, nothing changed');
  }, 120_000);

  it('ignores agent and orchestrator writes and what was there before it started; TIMEOUT exits 0, nothing changed', async () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'theBoard')];
    q.resolutions = { Q2: { time: T0, answer: 'old', by: 'owner' } };
    writeQueue(q);
    const w = start('wait', '--debounce', '0', '--timeout', String(4 / 3600));
    await started(w);
    await ravenseat('edit', 'T-1', '--json', '{"value":7}', '--by', 'T-2');
    await ravenseat('resolve', 'Q1', '--answer', 'from the orchestrator');
    const r = await w.done;
    expect(r.out).not.toContain('OWNER ACTED');
    expect(r.out).toContain('TIMEOUT, nothing changed\n');
    expect(r.code).toBe(0);
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('an answered id that needs shell quoting is left out of the run line', async () => {
    const q = baseQueue();
    q.resolutions = { 'Q 1; x': { time: T1, answer: SECRET, by: 'owner' } };
    writeQueue({ ...q, resolutions: {} });
    const w = start('wait', '--debounce', '0', '--timeout', '0.05');
    await started(w);
    writeQueue(q);
    const r = await w.done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('OWNER ACTED: resolve Q 1; x\n');
    expect(r.out).toContain('run: ravenseat resolutions --unlogged\n');
  });

  it('--since moves the start point: an owner entry already in the changelog fires at once', async () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'theBoard', 'T-1'), entry(2, 'theBoard', 'T-2', 'cancel')];
    writeQueue(q);
    const r = await start('wait', '--since', '1', '--debounce', '0', '--timeout', '0.01').done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('OWNER ACTED: cancel T-2\n');
    // No question was answered: no id in the run line (a task id is not a question).
    expect(r.out).toContain('run: ravenseat resolutions --unlogged\n');
  });

  it('the debounce window batches several owner actions into one line', async () => {
    writeQueue(baseQueue());
    // The window opens at the first owner action and must hold the four queue.mjs runs after it; under a loaded gate
    // run one start can take several seconds, so 6 s lost the last edit (12.12), and on the Windows CI machine five runs
    // one after the other passed 20 s (CI 51860421873). So the four after the first run at the same time (the queue lock
    // orders their writes): the window then holds about one start, not four. Q1 first: resolutions are named in the order written.
    // CI 51868655274 (Windows shard, the file at 211 s against 67 s) still lost the two last writers of the four with a
    // fixed 20 s window. So the window is sized from this machine as it is now: four agent writes through the same lock
    // (by T-2, never an owner action, and before the waiter starts) are timed first, and the window is four times that,
    // at least 20 s and at most 240 s. A fast machine keeps the 20 s; a loaded one gets the time it needs.
    const probeStart = Date.now();
    await Promise.all([1, 2, 3, 4].map((v) => ravenseat('edit', 'T-2', '--json', JSON.stringify({ value: v }), '--by', 'T-2')));
    const probeMs = Date.now() - probeStart;
    const debounceS = Math.min(240, Math.max(20, Math.ceil((4 * probeMs) / 1000)));
    const w = start('wait', '--debounce', String(debounceS), '--timeout', '0.1');
    await started(w);
    await ravenseat('resolve', 'Q1', '--answer', SECRET, '--by', 'owner');
    const t = Date.now();
    await Promise.all([
      ravenseat('resolve', 'Q2', '--answer', 'b', '--by', 'theBoard'),
      ravenseat('approve', 'T-3'),
      ravenseat('qa', 'ok', 'T-4'),
      ravenseat('edit', 'T-1', '--json', '{"value":8}', '--by', 'theBoard'),
    ]);
    const writersMs = Date.now() - t;
    const r = await w.done;
    expect(r.code, r.out).toBe(0);
    // Every write is on disk: a write lost between the four (a lock or journal fault) fails here, not as a timing miss.
    const after = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
    expect(after.resolutions?.Q2?.by).toBe('theBoard');
    expect(after.tasks.find((o) => o.id === 'T-1')?.value).toBe(8);
    expect(after.tasks.find((o) => o.id === 'T-3')?.approved).toBeTruthy();
    expect(after.tasks.find((o) => o.id === 'T-4')?.qa_ok).toBeTruthy();
    const lines = r.out.split('\n').filter((l) => l.startsWith('OWNER ACTED'));
    expect(lines).toHaveLength(1);
    // The logged edits come first, then resolutions, then the task fields. The message says whether the four writers
    // ended inside the window (a red with writers over the window is the machine, not the waiter).
    const timing = `probe ${probeMs} ms, window ${debounceS} s, four writers ${writersMs} ms`;
    expect(lines[0], timing).toBe('OWNER ACTED: edit T-1; resolve Q1, Q2; approve T-3; qa ok T-4');
    expect(r.out).toContain('run: ravenseat resolutions --unlogged Q1 Q2\n');
    expect(r.out).not.toContain(SECRET);
  }, 600_000);

  it('an owner answer through ravenseat resume wakes it, and it says the round still needs its agent', async () => {
    const q = baseQueue();
    q.tasks[0] = { ...q.tasks[0], status: 'review', branch: 'queue/T-1', started: T0 };
    writeQueue(q);
    const w = start('wait', '--debounce', '0', '--timeout', '0.05');
    await started(w);
    // Written as the board's answer is: the fields ravenseat resume --answer --by owner stores (it needs a whole track to run).
    const now = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
    now.tasks[0].resumed = [{ round: 1, reason: 'context', answer: SECRET, answered_at: T1, by: 'owner' }];
    writeQueue(now);
    const r = await w.done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('OWNER ACTED: answer T-1\n');
    expect(r.out).toContain('resume T-1 --reason context');
    expect(r.out).not.toContain(SECRET);
  });

  it('a track without an agent wakes it with exit 0, and the same finding never wakes it twice', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main', root], { env });
    const q = baseQueue();
    q.tasks = [task('G1', { status: 'running', branch: 'queue/G1', started: T0 })];
    writeQueue(q);
    const first = await start('wait', '--check-min', '0.01', '--timeout', String(30 / 3600)).done;
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain('TRACKS NEED A LOOK: no-agent G1\n');
    expect(first.out).toContain('run: ravenseat show');
    expect(fs.existsSync(lockFile())).toBe(false);
    // Started again with the same finding: it waits. The check (every 0.6 s) and the timeout are timers set at the same
    // moment in one process, and checkTracks is synchronous, so a 1.5 s timeout always sees two checks first.
    const again = await start('wait', '--check-min', '0.01', '--timeout', String(1.5 / 3600)).done;
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('TIMEOUT, nothing changed');
    expect(again.out).not.toContain('TRACKS NEED A LOOK');
    // --check-min 0 turns the check off: with the seen file gone, a check that still ran would print the finding.
    fs.rmSync(path.join(folder, 'wait-tracks-seen.json'));
    const off = await start('wait', '--check-min', '0', '--timeout', String(1 / 3600)).done;
    expect(off.code, off.out).toBe(0);
    expect(off.out).toContain('TIMEOUT, nothing changed');
    expect(off.out).not.toContain('TRACKS NEED A LOOK');
  }, 90_000);

  it('one waiter at a time: a second one prints ALREADY WAITING (pid n) and exits 0', async () => {
    writeQueue(baseQueue());
    const w = start('wait', '--timeout', '0.05');
    await started(w);
    const second = await start('wait').done;
    expect(second.code).toBe(0);
    // HF-FLOW-A: the line names the holder's mode and the next step.
    expect(second.out.trim()).toMatch(new RegExp(`^ALREADY WAITING \\(pid ${w.p.pid}\\) as a plain ravenseat wait: it wakes on owner actions only; ravenseat wait --pulse takes over`));
    // The second one must not have touched the first one's lock.
    expect(lockOwner().pid).toBe(w.p.pid);
  });

  it('HF-FLOW-A: wait --pulse takes over from a plain waiter, which ends cleanly with one HANDED OVER line', async () => {
    writeQueue(baseQueue());
    const w = start('wait', '--timeout', '0.05');
    await started(w);
    const p = start('wait', '--pulse', '--check-min', '60', '--timeout', String(20 / 3600));
    const first = await w.done;
    expect(first.code, first.out).toBe(0);
    expect(first.out).toMatch(/^HANDED OVER: ravenseat wait --pulse \(pid \d+\) waits now/m);
    // Its own beat says pulse, so it holds the review answer the plain waiter let through.
    await started(p);
    // The plain waiter left its start point in the file the request came in, and the request itself is gone.
    const left = JSON.parse(fs.readFileSync(path.join(folder, 'wait-handover.json'), 'utf8'));
    expect(left).toMatchObject({ base: { nr: 0, ids: ['T-1', 'T-2', 'T-3', 'T-4'] } });
    expect(left.pid).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(beatFile(), 'utf8'))).toMatchObject({ pid: p.p.pid, mode: 'pulse' });
    expect(holdHandBack()).toMatch(/AR-1/);
    // Read while it still waits (afterEach stops it): waiting to its own 20 s timeout proved nothing more.
    expect(p.out()).not.toContain('ALREADY WAITING');
    expect(p.out()).toContain('Waiting for the owner');
  }, 60_000);

  it('a stale lock (dead pid) is taken over', async () => {
    const q = baseQueue();
    q.changelog = [entry(1, 'theBoard')];
    writeQueue(q);
    // A pid that existed and is gone: a node process that has exited.
    const gone = spawn(process.execPath, ['-e', '0']);
    await new Promise((r) => gone.on('close', r));
    const deadPid = gone.pid!;
    expect(W.pidAlive(deadPid)).toBe(false);
    // Both kinds of leftover: an old wait.lock file and a lock folder whose token's pid is gone.
    fs.writeFileSync(legacyLock(), JSON.stringify({ pid: deadPid, startedAt: T0 }));
    fs.mkdirSync(lockFile());
    fs.writeFileSync(path.join(lockFile(), 'owner-1.json'), JSON.stringify({ generation: 1, pid: deadPid, nonce: 'n', hostname: os.hostname(), started: T0 }));
    const r = await start('wait', '--since', '0', '--debounce', '0', '--timeout', '0.01').done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('ALREADY WAITING');
    expect(r.out).toContain('OWNER ACTED: edit T-1');
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(fs.existsSync(legacyLock())).toBe(false);
  });
});

describe('waitingOnYouLine: the reminder the orchestrator repeats in the chat', () => {
  const q = (x: Partial<Queue> = {}): Queue => ({
    tasks: [task('T-1', { waiting_on: ['Q-1'], added_at: T0 })],
    question: {
      'Q-1': { type: 'question', text: 'One?', added_at: T0 },
      'Q-2': { type: 'question', text: 'Two?', added_at: T1 },
    },
    ...x,
  });

  const NONE = 'no recommendation, see ravenseat decide';

  it('names the open owner questions, oldest first, then one numbered item each', () => {
    expect(W.waitingOnYouLine(q())).toBe(['2 waiting on you: Q-1, Q-2', `  1. Q-1 One?: ${NONE}`, `  2. Q-2 Two?: ${NONE}`].join('\n'));
  });

  it('leaves out answered ones, and says nothing when none is open', () => {
    expect(W.waitingOnYouLine(q({ resolved: ['Q-1'] }))).toBe(`1 waiting on you: Q-2\n  1. Q-2 Two?: ${NONE}`);
    expect(W.waitingOnYouLine(q({ resolved: ['Q-1', 'Q-2'] }))).toBeNull();
    expect(W.waitingOnYouLine({ tasks: [] })).toBeNull();
  });

  it('keeps the reminder short: past max, the rest is a count and has no item', () => {
    expect(W.waitingOnYouLine(q(), { max: 1 })).toBe(`2 waiting on you: Q-1 (+1 more)\n  1. Q-1 One?: ${NONE}`);
  });

  // OQ-LINE-REC: each item has an id, a short title and its own recommendation (or says it has none).
  describe('the numbered items (OQ-LINE-REC)', () => {
    it('the title is the question title, else its text, else the waiting task title; long ones are cut', () => {
      const line =
        W.waitingOnYouLine({
          tasks: [task('T-9', { title: 'Pick a vendor', waiting_on: ['Q-3'], added_at: T1 })],
          question: {
            'Q-1': { type: 'question', title: 'Short title', text: 'A long text?', added_at: T0, recommendation: 'A' },
            'Q-2': { type: 'question', text: `Why ${'y'.repeat(100)}?`, added_at: T0 },
          },
        }) ?? '';
      const items = line.split('\n').slice(1);
      expect(items[0]).toBe('  1. Q-1 Short title: Recommend: A');
      expect(items[1]).toMatch(/^ {2}2\. Q-2 Why y+…: no recommendation, see ravenseat decide$/);
      expect(items[1].length).toBeLessThan(120);
      expect(items[2]).toBe(`  3. Q-3 Pick a vendor: ${NONE}`);
    });

    it('an item without any title is just the id; whitespace in a recommendation is folded', () => {
      const line = W.waitingOnYouLine({ tasks: [], question: { 'Q-1': { type: 'question', added_at: T0, recommendation: ' Yes,\n  ship it ' } } });
      expect(line).toBe('1 waiting on you: Q-1, I recommend "as recommended"\n  1. Q-1: Recommend: Yes, ship it');
    });
  });

  // IN-20 FL-1: the reminder ladder. The question comes in full once; later rounds give this one line, with the answer
  // the owner can type when every open question has a recommendation.
  describe('the reminder ladder (IN-20 FL-1)', () => {
    const rec = (a: string | null, b: string | null): Queue =>
      q({
        question: {
          'Q-1': { type: 'question', text: 'One?', added_at: T0, ...(a ? { recommendation: a } : {}) },
          'Q-2': { type: 'question', text: 'Two?', added_at: T1, ...(b ? { recommendation: b } : {}) },
        },
      });

    it('one question with a recommendation: its item names it', () => {
      expect(W.waitingOnYouLine(rec('Vendor B', 'yes'), {}) ?? '').toContain('waiting on you');
      expect(W.waitingOnYouLine({ ...rec('Vendor B', null), resolved: ['Q-2'] })).toBe(
        '1 waiting on you: Q-1, I recommend "as recommended"\n  1. Q-1 One?: Recommend: Vendor B',
      );
    });

    it('several, each with a recommendation: "as recommended" and one each; one without: it says so', () => {
      expect(W.waitingOnYouLine(rec('Vendor B', 'yes'))).toBe(
        '2 waiting on you: Q-1, Q-2, I recommend "as recommended"\n  1. Q-1 One?: Recommend: Vendor B\n  2. Q-2 Two?: Recommend: yes',
      );
      // The HMS chat style finding: before, one item without a recommendation hid the other's recommendation too.
      expect(W.waitingOnYouLine(rec('Vendor B', null))).toBe(
        `2 waiting on you: Q-1, Q-2\n  1. Q-1 One?: Recommend: Vendor B\n  2. Q-2 Two?: ${NONE}`,
      );
    });

    it('a long recommendation is cut so each item stays one line', () => {
      const line = W.waitingOnYouLine({ ...rec('x'.repeat(200), null), resolved: ['Q-2'] }) ?? '';
      const item = line.split('\n')[1];
      expect(item.length).toBeLessThan(110);
      expect(item).toMatch(/Recommend: x+…$/);
    });

    it('ownerQuestions.reminder: ladder and full give the line, off gives none', () => {
      expect(W.waitingOnYouLine(rec('a', 'b'), { reminder: 'ladder' })).toContain('I recommend');
      expect(W.waitingOnYouLine(rec('a', 'b'), { reminder: 'full' })).toContain('I recommend');
      expect(W.waitingOnYouLine(rec('a', 'b'), { reminder: 'off' })).toBeNull();
      // An unknown value is the default (ladder).
      expect(W.waitingOnYouLine(rec('a', 'b'), { reminder: 'shout' })).toContain('2 waiting on you');
    });

    it('the rule block in CLAUDE.queue.md names the ladder and the setting', () => {
      const md = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'CLAUDE.queue.md'), 'utf8');
      const block = /^## Orchestrator rules\r?\n([\s\S]*?)(?=^## )/m.exec(md)?.[1].replace(/\s+/g, ' ') ?? '';
      expect(block).toContain('`ownerQuestions.reminder`');
      expect(block).toMatch(/in full once/);
      expect(block).toMatch(/after compaction/);
    });
  });

  it('queue.mjs orchestrator pulse prints the line, and none without open questions', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-waiting-'));
    try {
      const env = cleanEnv(root, {
        QUEUE_ROOT: root,
        QUEUE_FOLDER: root,
        QUEUE_CONFIG: path.join(root, 'no-config.json'),
        QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
        QUEUE_GIT: root,
      });
      // TSTL-6: the CI red (run 47687681688, 06.12, third pulse) said only "Command failed" with no stderr. A failing
      // pulse now names its exit code, signal, stderr and the tail of stdout, and a hung one stops at its own budget.
      const pulse = () => {
        const r = spawnSync(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), 'orchestrator', 'pulse', '--session', 't'], {
          cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, windowsHide: true,
        });
        if (r.status !== 0 || r.error)
          throw new Error(`pulse failed: exit ${r.status}, signal ${r.signal}, error ${r.error?.message ?? '-'}\nstderr: ${r.stderr}\nstdout (tail): ${String(r.stdout).slice(-2000)}`);
        return r.stdout;
      };
      fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify(q()));
      expect(pulse()).toContain('2 waiting on you: Q-1, Q-2');
      fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify(q({ resolved: ['Q-1', 'Q-2'] })));
      expect(pulse()).not.toContain('waiting on you');
      // IN-20 FL-1: ownerQuestions.reminder off takes the line away.
      fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify(q()));
      fs.writeFileSync(path.join(root, 'no-config.json'), JSON.stringify({ ownerQuestions: { reminder: 'off' } }));
      expect(pulse()).not.toContain('waiting on you');
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 200_000);

  it('TSTL-6: the children get an explicit clean environment, never the run around them', () => {
    const before = { ...process.env };
    try {
      Object.assign(process.env, { RAVENSEAT_TRACK: 'X-1', GIT_DIR: 'C:/elsewhere/.git', QUEUE_FOLDER: 'C:/real/queue', HOME: 'C:/owner' });
      const env = cleanEnv('C:/tmp/t', { QUEUE_ROOT: 'C:/tmp/t' });
      expect(Object.keys(env).filter((k) => /^(RAVENSEAT_|GIT_)/i.test(k))).toEqual([]);
      expect(env.QUEUE_FOLDER).toBeUndefined();
      expect(env.HOME).toBe('C:/tmp/t');
      expect(env.QUEUE_ROOT).toBe('C:/tmp/t');
      expect(env.VITEST).toBe('1');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
      Object.assign(process.env, before);
    }
  });
});

// OQ-QUIET: the same 7 ids came on 13 pulses in a row. With quiet, the line comes only when the open set changed since
// the last print in the session, again after compaction (forgetQuiet) or when asked (force).
describe('the quiet reminder (OQ-QUIET): the line only when the set of open ids changes', () => {
  const NOW = Date.parse(T1);
  const open = (...ids: string[]): Queue => ({
    tasks: [],
    question: Object.fromEntries(
      ids.map((id, i) => [id, { type: 'question', text: `${id}?`, added_at: new Date(Date.parse(T0) + i * 60_000).toISOString() }]),
    ),
  });
  // The quiet rule is about the first line; the numbered items under it (OQ-LINE-REC) are tested above.
  const firstLine = (queue: Queue, o?: Parameters<typeof W.waitingOnYouLine>[1]): string | null =>
    W.waitingOnYouLine(queue, o)?.split('\n')[0] ?? null;
  let dir = '';
  let file = '';
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-quiet-'));
    file = path.join(dir, 'quiet-state.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  describe('quietStep (pure)', () => {
    it('prints the first time, stays quiet on the same set in any order, prints when the set grows or shrinks', () => {
      const a = W.quietStep(null, { key: 'waiting s', ids: ['Q-2', 'Q-1'], now: NOW });
      expect(a).toMatchObject({ print: true, write: true });
      expect(a.state.lines['waiting s']).toEqual({ ids: ['Q-1', 'Q-2'], at: T1 });
      const b = W.quietStep(a.state, { key: 'waiting s', ids: ['Q-1', 'Q-2', 'Q-2'], now: NOW + 1 });
      expect(b).toMatchObject({ print: false, write: false });
      expect(b.state).toEqual(a.state);
      expect(W.quietStep(a.state, { key: 'waiting s', ids: ['Q-1', 'Q-2', 'Q-3'] }).print).toBe(true);
      expect(W.quietStep(a.state, { key: 'waiting s', ids: ['Q-2'] }).print).toBe(true);
      // The same count with another id is a change too.
      expect(W.quietStep(a.state, { key: 'waiting s', ids: ['Q-1', 'Q-9'] }).print).toBe(true);
    });

    it('nothing open never prints; the empty set is remembered, so the same ids opening again print again', () => {
      expect(W.quietStep(null, { key: 'k', ids: [] })).toMatchObject({ print: false, write: false });
      const a = W.quietStep(null, { key: 'k', ids: ['Q-1'], now: NOW });
      const none = W.quietStep(a.state, { key: 'k', ids: [], now: NOW + 1 });
      expect(none).toMatchObject({ print: false, write: true });
      expect(W.quietStep(none.state, { key: 'k', ids: ['Q-1'] }).print).toBe(true);
    });

    it('force prints an unchanged set (when asked); another key (session or kind) has its own record', () => {
      const a = W.quietStep(null, { key: 'waiting s1', ids: ['Q-1'], now: NOW });
      expect(W.quietStep(a.state, { key: 'waiting s1', ids: ['Q-1'], force: true })).toMatchObject({ print: true, write: false });
      expect(W.quietStep(a.state, { key: 'waiting s2', ids: ['Q-1'] }).print).toBe(true);
    });

    it('keeps the newest QUIET_KEEP records, and a broken state counts as nothing printed', () => {
      let state: unknown = null;
      for (let i = 0; i < W.QUIET_KEEP + 5; i++) state = W.quietStep(state, { key: `k${i}`, ids: ['Q-1'], now: NOW + i * 1000 }).state;
      const keys = Object.keys((state as { lines: object }).lines);
      expect(keys).toHaveLength(W.QUIET_KEEP);
      expect(keys).toContain(`k${W.QUIET_KEEP + 4}`);
      expect(keys).not.toContain('k0');
      for (const broken of ['text', [], { lines: [] }, { lines: 'x' }, { lines: { k: { ids: 'Q-1' } } }])
        expect(W.quietStep(broken, { key: 'k', ids: ['Q-1'] }).print).toBe(true);
    });
  });

  describe('waitingOnYouLine with quiet (the state file)', () => {
    it('the first round prints, an unchanged round is quiet, a resolved question prints the new set', () => {
      const quiet = { file, session: 's1' };
      expect(firstLine(open('Q-1', 'Q-2'), { quiet })).toBe('2 waiting on you: Q-1, Q-2');
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).lines['waiting s1'].ids).toEqual(['Q-1', 'Q-2']);
      for (let i = 0; i < 12; i++) expect(firstLine(open('Q-1', 'Q-2'), { quiet })).toBeNull();
      expect(firstLine({ ...open('Q-1', 'Q-2'), resolved: ['Q-1'] }, { quiet })).toBe('1 waiting on you: Q-2');
      expect(firstLine({ ...open('Q-1', 'Q-2'), resolved: ['Q-1'] }, { quiet })).toBeNull();
      // All answered: no line; the same question opening again (an undo) prints again.
      expect(firstLine({ ...open('Q-2'), resolved: ['Q-2'] }, { quiet })).toBeNull();
      expect(firstLine(open('Q-2'), { quiet })).toBe('1 waiting on you: Q-2');
    });

    it('when asked (force) and after compaction (forgetQuiet) it prints again', () => {
      const quiet = { file, session: 's1' };
      firstLine(open('Q-1'), { quiet });
      expect(firstLine(open('Q-1'), { quiet })).toBeNull();
      expect(firstLine(open('Q-1'), { quiet: { ...quiet, force: true } })).toBe('1 waiting on you: Q-1');
      expect(W.forgetQuiet(null, { file })).toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      expect(firstLine(open('Q-1'), { quiet })).toBe('1 waiting on you: Q-1');
      expect(firstLine(open('Q-1'), { quiet })).toBeNull();
    });

    it('the session comes from the orchestrator cursor: a new pulse name or a newly bound session prints again', () => {
      const cursor = (x: Record<string, unknown>) => fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify(x));
      const quiet = { file, folder: dir };
      cursor({ session: 'main', session_id: 'abc' });
      expect(firstLine(open('Q-1'), { quiet })).toBe('1 waiting on you: Q-1');
      expect(firstLine(open('Q-1'), { quiet })).toBeNull();
      cursor({ session: 'main', session_id: 'def' });
      expect(firstLine(open('Q-1'), { quiet })).toBe('1 waiting on you: Q-1');
      cursor({ session: 'rotated', session_id: 'def' });
      expect(firstLine(open('Q-1'), { quiet })).toBe('1 waiting on you: Q-1');
      expect(firstLine(open('Q-1'), { quiet })).toBeNull();
    });

    it('reminder full prints every round, off never; without quiet the line comes every time', () => {
      const quiet = { file, session: 's1' };
      for (let i = 0; i < 3; i++) expect(firstLine(open('Q-1'), { quiet, reminder: 'full' })).toBe('1 waiting on you: Q-1');
      expect(fs.existsSync(file)).toBe(false);
      expect(firstLine(open('Q-1'), { quiet, reminder: 'off' })).toBeNull();
      for (let i = 0; i < 3; i++) expect(firstLine(open('Q-1'))).toBe('1 waiting on you: Q-1');
    });

    it('fails open: a broken state file, an unwritable place or no family row prints the line', () => {
      fs.writeFileSync(file, '{ not json');
      expect(firstLine(open('Q-1'), { quiet: { file, session: 's1' } })).toBe('1 waiting on you: Q-1');
      // A state "file" that is a folder: it can be neither read nor replaced, so every round prints.
      const folderFile = path.join(dir, 'a-folder');
      fs.mkdirSync(folderFile);
      for (let i = 0; i < 2; i++) expect(W.quietSays(['Q-1'], { file: folderFile, session: 's1' })).toBe(true);
      // No folder: no state file, so the line comes.
      expect(W.quietSays(['Q-1'], {})).toBe(true);
      expect(W.quietFile(null)).toBeNull();
      expect(W.forgetQuiet(null)).toBe(false);
    });

    it('quietFile: the waiting-line family file in the data folder (null until lib/store/families.js has the row)', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js') as { all: () => { name: string; file?: string }[] };
      const row = FAM.all().find((f) => f.name === 'waiting-line');
      expect(W.quietFile(dir)).toBe(row?.file ? path.join(dir, row.file) : null);
    });
  });
});

// REMIND-LIB: the decide-list reminder both hooks give (hook-context.mjs every main-session turn, hook-after-compact.mjs
// after a compaction) is one function here, so the two lines cannot drift. The hook side is in contextGuard.test.ts.
describe('decideLine and inTrackSession: the decide-list reminder both hooks share', () => {
  const NOW = Date.parse('2026-12-01T12:00:00.000Z');
  /** n open owner questions, each with a waiting task; added in order, so Q-1 is the oldest. */
  const withQuestions = (n: number, recommendation: string | null = 'Option A, because it is simpler'): Queue => {
    const question: Record<string, unknown> = {};
    const tasks: Task[] = [];
    for (let i = 1; i <= n; i++) {
      question[`Q-${i}`] = {
        text: `Pick ${i}?`,
        ...(recommendation ? { recommendation } : {}),
        added_at: new Date(NOW - (n - i + 1) * 60_000).toISOString(),
      };
      tasks.push(task(`T${i}`, { waiting_on: [`Q-${i}`] }));
    }
    return { tasks, question };
  };

  it('an open owner question: the id and its recommendation', () => {
    expect(W.decideLine(withQuestions(1), { now: NOW })).toBe(
      '1 waiting on you: Q-1, I recommend "as recommended", or answer by id\n  - Q-1: Recommend: Option A, because it is simpler',
    );
  });

  // SLOT-COUNT-1: the reminder recommended an answer for the first id only.
  it('each id it names has its own recommendation, or says it has none', () => {
    const q = withQuestions(3);
    (q.question as Record<string, { recommendation?: string }>)['Q-2'].recommendation = 'Vendor B';
    delete (q.question as Record<string, { recommendation?: string }>)['Q-3'].recommendation;
    const [head, ...items] = (W.decideLine(q, { now: NOW }) ?? '').split('\n');
    expect(head).toMatch(/^3 waiting on you: /);
    expect(head).not.toContain('as recommended'); // one of them has none, so the owner must look
    const ids = head.replace('3 waiting on you: ', '').replace(/, answer by id$/, '').split(', ');
    const rec: Record<string, string> = {
      'Q-1': 'Recommend: Option A, because it is simpler',
      'Q-2': 'Recommend: Vendor B',
      'Q-3': 'no recommendation',
    };
    expect([...ids].sort()).toEqual(['Q-1', 'Q-2', 'Q-3']);
    expect(items).toEqual(ids.map((id) => `  - ${id}: ${rec[id]}`)); // no numbers: decide's list can differ
  });

  // SLOT-COUNT-1 r1: a blanket yes must cover only what the reminder shows, and never a line queued in away mode.
  it('"as recommended" only when every item is named, whole and no away line; otherwise answer by id', () => {
    const head = (q: Queue) => (W.decideLine(q, { now: NOW }) ?? '').split('\n')[0];
    const BULK = 'I recommend "as recommended", or answer by id';
    expect(head(withQuestions(3))).toBe(`3 waiting on you: Q-1, Q-2, Q-3, ${BULK}`);
    // Longer than 60 characters, or cut below that to share the room: not whole.
    expect(head(withQuestions(1, 'w'.repeat(60)))).toBe(`1 waiting on you: Q-1, ${BULK}`);
    expect(head(withQuestions(1, 'w'.repeat(61)))).toBe('1 waiting on you: Q-1, answer by id');
    const shared = W.decideLine(withQuestions(5, 'w'.repeat(60)), { now: NOW }) ?? '';
    expect(shared).toMatch(/^5 waiting on you: (Q-\d, ){5}answer by id\n/);
    expect(shared).toContain('w…');
    // An away line, by its id or by its "Run it" option.
    const away = (id: string, extra: Record<string, unknown>): Queue => ({
      tasks: [task('T1', { waiting_on: [id] })],
      question: { [id]: { text: 'Run this?', recommendation: 'Run it', added_at: new Date(NOW - 60_000).toISOString(), ...extra } },
    });
    expect(head(away('ask-1', { recommendation: 'Yes' }))).toBe('1 waiting on you: ask-1, answer by id');
    expect(head(away('Q-1', { choices: ['Run it', 'Leave it'] }))).toBe('1 waiting on you: Q-1, answer by id');
  });

  it('"as recommended" is not offered for what that answer cannot apply, or does more than the reminder says', () => {
    const head = (q: Queue) => (W.decideLine(q, { now: NOW }) ?? '').split('\n')[0];
    const old = new Date(NOW - 80 * 3_600_000).toISOString();
    // A picked task with no commits for 72 h: "Release to the queue" is no owner answer (cli/decide.mjs bulkPlan refuses it).
    expect(head({ tasks: [task('T1', { status: 'picked', picked_by: 'x', picked_at: old })] })).toBe('1 waiting on you: T1, answer by id');
    // A question whose answer grants files, by its stored action or by its text.
    const asks = (extra: Record<string, unknown>): Queue => ({
      tasks: [task('T1', { waiting_on: ['Q-1'] })],
      question: { 'Q-1': { text: 'Pick?', recommendation: 'Yes', choices: ['Yes', 'No'], added_at: new Date(NOW - 60_000).toISOString(), ...extra } },
    });
    expect(head(asks({}))).toContain('as recommended');
    expect(head(asks({ actions: { Yes: { task: 'T1', addFiles: ['src/a.js'] } } }))).toBe('1 waiting on you: Q-1, answer by id');
    // A finished delivery to check: offered, but not behind a one-way door.
    const qa = (door: string): Queue => ({ tasks: [task('T1', { status: 'done', qa_status: 'waiting', done: old, merge_danger: { door, blast: 'data' } })] });
    const [open, oneWay] = [head(qa('two-way')), head(qa('one-way'))];
    expect(open).toContain('1 waiting on you: T1, I recommend "as recommended"');
    expect(oneWay).toBe('1 waiting on you: T1, answer by id');
    // Nor when only a reviewer calls the door one-way; a reviewer who agrees, or differs on the blast radius, changes nothing.
    const reviewed = (r: Record<string, string>) => {
      const q = qa('two-way');
      Object.assign(q.tasks[0].merge_danger as object, { reviewers: [{ type: 'reviewer', ...r }] });
      return head(q);
    };
    expect(reviewed({ door: 'one-way' })).toBe('1 waiting on you: T1, answer by id');
    for (const r of [{ door: 'two-way' }, { blast: 'users' }]) expect(reviewed(r)).toContain('as recommended');
    // A file grant named by the question's text alone.
    expect(head(asks({ text: 'Grant src/a.js to T1?', recommendation: 'Grant the file', choices: ['Grant the file', 'Leave it'] }))).toBe('1 waiting on you: Q-1, answer by id');
  });

  it('bulkOk: a recommended option with a text to fill in, or a card that shares its id with another, is answered by id', () => {
    const { bulkOk } = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as { bulkOk: (x: unknown, items: unknown[], q: Queue) => boolean };
    const card = (verb: string, option: Record<string, unknown>) => ({ id: 'T1', verb, options: [{ label: 'Do it', recommended: true, ...option }] });
    const ok = (x: unknown, others: unknown[] = []) => bulkOk(x, [...others, x], { tasks: [] });
    const answer = { type: 'track-answer', id: 'T1' };
    expect(ok(card('answer', { action: answer }))).toBe(true);
    expect(ok(card('answer', { action: answer, needsText: true }))).toBe(false);
    expect(ok(card('answer', { action: answer, needsText: true, optionalText: true }))).toBe(true);
    // An option that only marks the card as read is taken by "as recommended" too.
    expect(ok(card('look', { action: { type: 'keep' } }))).toBe(true);
    // Two cards on one id: only the first of them would be answered.
    expect(ok(card('answer', { action: answer }), [card('approve', { action: { type: 'approve', id: 'T1' } })])).toBe(false);
  });

  it('an id too long for the reminder: the count and the command, never a text the hook drops', () => {
    const id = `Q-${'x'.repeat(400)}`;
    const q: Queue = { tasks: [task('T1', { waiting_on: [id] })], question: { [id]: { text: 'Pick?', recommendation: 'A' } } };
    expect(W.decideLine(q, { now: NOW })).toBe('1 waiting on you: see ravenseat decide');
  });

  it('nothing waits, no queue, or the reminder off: null', () => {
    expect(W.decideLine({ tasks: [] }, { now: NOW })).toBeNull();
    expect(W.decideLine(null, { now: NOW })).toBeNull();
    expect(W.decideLine(withQuestions(1), { reminder: 'off', now: NOW })).toBeNull();
    // ladder, full and an unset value all give the line
    expect(W.decideLine(withQuestions(1), { reminder: 'full', now: NOW })).toMatch(/^1 waiting on you: Q-1/);
    expect(W.decideLine(withQuestions(1))).toMatch(/^1 waiting on you: Q-1/);
  });

  it('kept short: at most 5 ids with one item each, then +k more', () => {
    const line = W.decideLine(withQuestions(7), { now: NOW }) ?? '';
    expect(line).toMatch(/^7 waiting on you: (Q-\d, ){4}Q-\d \+2 more, answer by id\n/);
    expect(line.split('\n')).toHaveLength(6);
    expect(line.length).toBeLessThanOrEqual(400);
  });

  it('no recommendation: it says so; a long one is cut to 60 characters with an ellipsis', () => {
    expect(W.decideLine(withQuestions(1, null), { now: NOW })).toBe('1 waiting on you: Q-1, answer by id\n  - Q-1: no recommendation');
    const line = W.decideLine(withQuestions(1, `x${' y'.repeat(100)}\n`), { now: NOW }) ?? '';
    const rec = line.split('Recommend: ')[1] ?? '';
    expect(rec).toHaveLength(60);
    expect(rec.endsWith('…')).toBe(true);
    expect(rec).not.toMatch(/\n|  /);
  });

  it('a broken queue never throws: null (the hooks fail open)', () => {
    expect(W.decideLine({ tasks: 'not a list' } as unknown as Queue, { now: NOW })).toBeNull();
  });

  // AUD-B5-3: the decide cache. The board (queueBoard and its graph) is built only when the queue stamp, the reminder or
  // the 10-minute time bucket changed; an unchanged key gives what the quiet rule would, without loading the board.
  describe('the decide cache (AUD-B5-3)', () => {
    const BOARD = require.resolve('../../../../plugin/scripts/orchestrator/lib/queueBoard.js');
    let dir: string;
    let quiet: Quiet;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-decide-cache-'));
      quiet = { file: path.join(dir, 'quiet.json'), session: 'hook|s1' };
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    /** decideLine with a counted lazy queue: `loads` counts how often the queue (and so the board) was built. */
    const counted = (q: Queue) => {
      const c = { loads: 0, load: () => (c.loads++, q) };
      return c;
    };

    it('an unchanged key: the board is not loaded, the queue not read, and the answer is the one a full build gives', () => {
      const stamp = { mtimeMs: 1000, size: 50 };
      const c = counted(withQuestions(2));
      const first = W.decideLine(c.load, { now: NOW, quiet, stamp, reminder: 'full' });
      expect(first).toMatch(/^2 waiting on you: Q-1, Q-2, I recommend "as recommended", or answer by id\n {2}- Q-1: Recommend: Option A/);
      expect(c.loads).toBe(1);
      delete require.cache[BOARD];
      const again = W.decideLine(c.load, { now: NOW + 60_000, quiet, stamp, reminder: 'full' });
      expect(again).toBe(first);
      expect(c.loads).toBe(1);
      expect(require.cache[BOARD]).toBeUndefined();
      // The same answer as a build without the cache (same quiet rule: full prints every turn).
      expect(W.decideLine(withQuestions(2), { now: NOW, reminder: 'full' })).toBe(first);
    });

    it('ladder: the cached turn stays quiet as an unchanged set does; a compaction (forgetQuiet) gives the line again', () => {
      const stamp = { mtimeMs: 1000, size: 50 };
      const c = counted(withQuestions(1));
      expect(W.decideLine(c.load, { now: NOW, quiet, stamp })).toMatch(/^1 waiting on you: Q-1/);
      expect(W.decideLine(c.load, { now: NOW, quiet, stamp })).toBeNull();
      expect(c.loads).toBe(1);
      W.forgetQuiet(null, { file: quiet.file, session: 's1' });
      expect(W.decideLine(c.load, { now: NOW, quiet, stamp })).toMatch(/^1 waiting on you: Q-1/);
      expect(c.loads).toBe(2);
    });

    it('a changed mtime, size, reminder or time bucket rebuilds the line; no stamp never caches', () => {
      const c = counted(withQuestions(1));
      const opts = { now: NOW, quiet, reminder: 'full' };
      W.decideLine(c.load, { ...opts, stamp: { mtimeMs: 1000, size: 50 } });
      expect(c.loads).toBe(1);
      W.decideLine(c.load, { ...opts, stamp: { mtimeMs: 1001, size: 50 } });
      expect(c.loads).toBe(2);
      W.decideLine(c.load, { ...opts, stamp: { mtimeMs: 1001, size: 51 } });
      expect(c.loads).toBe(3);
      W.decideLine(c.load, { ...opts, now: NOW + 10 * 60_000, stamp: { mtimeMs: 1001, size: 51 } });
      expect(c.loads).toBe(4);
      W.decideLine(c.load, { ...opts, now: NOW + 10 * 60_000, reminder: 'ladder', stamp: { mtimeMs: 1001, size: 51 } });
      expect(c.loads).toBe(5);
      W.decideLine(c.load, { ...opts, stamp: null });
      W.decideLine(c.load, { ...opts, stamp: null });
      expect(c.loads).toBe(7);
    });

    it('a changed queue behind a changed stamp gives the new line, as a full build does', () => {
      const one = W.decideLine(() => withQuestions(1), { now: NOW, quiet, stamp: { mtimeMs: 1, size: 1 } });
      expect(one).toMatch(/^1 waiting on you/);
      const three = W.decideLine(() => withQuestions(3), { now: NOW, quiet, stamp: { mtimeMs: 2, size: 1 } });
      expect(three).toMatch(/^3 waiting on you: Q-1, Q-2, Q-3/);
    });
  });

  // HOOK-PERF-INBOX-1: on a cache miss decideBuild builds only the inbox (queueBoard.inboxOnly), not every card. It must
  // equal the board's inbox for the same queue, or the hook's line would drift from `ravenseat decide`.
  it('inboxOnly equals board().inbox on a mixed queue, and the line is the one the board gives', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
      board: (q: Queue, o?: { now?: number }) => { inbox: unknown };
      inboxOnly: (q: Queue, o?: { now?: number }) => unknown;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as {
      decisions: (inbox: unknown) => { id: string }[];
    };
    const old = new Date(NOW - 5 * 24 * 3600_000).toISOString();
    const q: Queue = {
      ...withQuestions(3),
      projects: { tasks: { title: 'Tasks', prefixes: ['T'] } },
      tasks: [
        ...withQuestions(3).tasks,
        task('P1', { status: 'proposed', value: 3, added_by: 'T1' }),
        task('P2', { status: 'proposed', value: 8, depends_on: [], added_by: 'owner' }),
        task('P3', { status: 'proposed', batched: true, value: 4 }),
        task('W1', { depends_on: ['P2'] }),
        task('R1', { status: 'running', started: old, picked_by: 'agent' }),
        task('K1', { status: 'picked', picked_at: old }),
        task('V1', { status: 'review', started: old, delivered: old, blocks: [{ code: 'gate-red', from: old, note: 'red' }] }),
        task('V2', { status: 'review', merge_waiting_on: ['Q-9'], delivered: old }),
        task('D1', { status: 'done', qa_status: 'waiting', done: old }),
        task('X1', { status: 'cancelled' }),
      ],
      question: { ...withQuestions(3).question, 'Q-9': { text: 'Merge it?', recommendation: 'Yes', added_at: old } },
    };
    const full = B.board(q, { now: NOW }).inbox;
    expect(B.inboxOnly(q, { now: NOW })).toEqual(full);
    expect(DEC.decisions(B.inboxOnly(q, { now: NOW })).map((x) => x.id)).toEqual(DEC.decisions(full).map((x) => x.id));
    expect(DEC.decisions(full).length).toBeGreaterThan(4);
    expect(W.decideLine(q, { now: NOW })).toMatch(/^\d+ waiting on you: /);
    // An empty queue: the same empty inbox.
    expect(B.inboxOnly({ tasks: [] }, { now: NOW })).toEqual(B.board({ tasks: [] }, { now: NOW }).inbox);
  });

  it('inTrackSession: a helper Ravenseat started is no owner session; an owner session with --agent is one (HOST-REV-1)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-helper-'));
    try {
      // The payload is the same for both: an agent type, no agent id, the main checkout.
      const input = { agent: { type: 'ravenseat:reviewer' }, cwd: root };
      expect(W.inTrackSession(input, { [W.HELPER_RUN_ENV]: '1' })).toBe(true);
      expect(W.inTrackSession(input, {})).toBe(false);
      for (const v of ['', '0', 'true']) expect(W.inTrackSession(input, { [W.HELPER_RUN_ENV]: v })).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('inTrackSession: a subagent or a linked git worktree is a track; the main tree and a plain folder are not', () => {
    expect(W.inTrackSession({ agent: { id: 'a1' } })).toBe(true);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-intrack-'));
    try {
      const main = path.join(root, 'main');
      const meta = path.join(main, '.git', 'worktrees', 'wt');
      fs.mkdirSync(meta, { recursive: true });
      fs.writeFileSync(path.join(meta, 'commondir'), '../..\n');
      const wt = path.join(root, 'wt');
      fs.mkdirSync(wt);
      fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${meta}\n`);
      expect(W.inTrackSession({ cwd: wt })).toBe(true);
      expect(W.inTrackSession({ cwd: main })).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

// AUD-B3-4 (B8): night 2 of a fixed `--until 08:00` loop ended on its first tick: rolledEnd took tonight's end (tomorrow
// 08:00) for last night's ended loop rolled a day on, so the ended state came back. Pure: no process, no file.
describe('awayLoopTick: a fixed --until HH:MM loop runs again the next night (B8)', () => {
  type Tick = { state: Record<string, unknown>; end: string | null };
  const L = W as unknown as {
    awayLoopTick: (state: unknown, o: { until: number; maxTicks?: number | null; now?: number }) => Tick;
    parseUntil: (text: string, now?: number) => number;
    awayLoopRunning: (state: unknown) => boolean;
  };
  const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
  const tick = (state: unknown, now: number) => L.awayLoopTick(state, { until: L.parseUntil('08:00', now), maxTicks: null, now });

  it('night 1 ends at 08:00, a late tick stays ended, and night 2 starts at tick 1 with the next 08:00', () => {
    const n1 = tick(null, at(17, 22));
    expect(n1.end).toBeNull();
    const mid = tick(n1.state, at(18, 3));
    expect(mid.end).toBeNull();
    const done = tick(mid.state, at(18, 8, 5));
    expect(done.end).toMatch(/08:00 has passed/);
    // the cron not stopped yet: the next tick still ends (UNTIL-1 kept)
    const late = tick(done.state, at(18, 8, 30));
    expect(late.end).toMatch(/08:00 has passed/);
    // night 2: the same --until 08:00 in the evening is a new loop, not last night's end
    const n2 = tick(late.state, at(18, 22));
    expect(n2.end).toBeNull();
    expect(n2.state.ticks).toBe(1);
    expect(n2.state.until).toBe(new Date(at(19, 8)).toISOString());
    expect(L.awayLoopRunning(n2.state)).toBe(true);
    // and night 2 itself ends by time the next morning
    expect(tick(tick(n2.state, at(19, 2)).state, at(19, 8, 1)).end).toMatch(/08:00 has passed/);
  });

  it('a loop ended by the owner coming back runs again the next night', () => {
    const n1 = tick(null, at(17, 22));
    const back = { ...n1.state, last_tick: new Date(at(18, 6, 50)).toISOString(), ended: { at: new Date(at(18, 7)).toISOString(), why: 'the owner is back' } };
    // a tick soon after (before 08:00, the same end) stays ended
    expect(tick(back, at(18, 7, 10)).end).toBe('the owner is back');
    const n2 = tick(back, at(18, 22));
    expect(n2.end).toBeNull();
    expect(n2.state.ticks).toBe(1);
  });
});
