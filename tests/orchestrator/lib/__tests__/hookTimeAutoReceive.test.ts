// RECEIVE-STOP-1: hook-time.mjs starts the detached auto-receive from SubagentStop only for a queue track that ended
// with a DONE report under autonomy safe or full, and never while the receive lock is held. Unit level: the facts and
// the detached start are test doubles (no process is started).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { autoReceiveArgs, autoReceiveFromStop, autoReceiveIdOf, receiveLockHeld, startAutoReceive, stopReceiveDecision, stopReceiveDeps, RECEIVE_SOURCE } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const SCR = require('../../../../plugin/scripts/orchestrator/lib/scratchRoots.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const AR = require('../../../../plugin/scripts/orchestrator/lib/autoReceiveStart.js');
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const DONE = 'RESULT status=DONE branch=queue/T1 head=abc1234 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';

type Over = { mode?: string; report?: string | null; lockHeld?: boolean; receiving?: string[]; held?: boolean; status?: string };

function deps(o: Over = {}) {
  const calls = { start: [] as unknown[], skip: [] as unknown[], queue: 0 };
  const d = {
    mode: () => o.mode ?? 'safe',
    queue: () => {
      calls.queue += 1;
      return { tasks: [{ id: 'T1', status: o.status ?? 'running', scratchpad: '/s' }] };
    },
    report: () => (o.report === null ? null : { text: o.report ?? DONE, folder: path.join('/s', 'T1') }),
    lockHeld: () => o.lockHeld ?? false,
    receiving: () => o.receiving ?? [],
    held: () => o.held ?? false,
    start: (x: unknown) => calls.start.push(x),
    skip: (x: unknown) => calls.skip.push(x),
  };
  return { d, calls };
}

const track = { agent: { type: 'ravenseat:track' }, cwd: '/main' };

describe('the report the stop hook reads (SCRATCH-OUT-TEMP)', () => {
  const TEMP = ['TEMP', 'TMP', 'TMPDIR', 'QUEUE_SCRATCHPAD'] as const;
  const saved = TEMP.map((k) => process.env[k]);
  let dir = '';
  afterEach(() => {
    TEMP.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a result only in the temp work root is found for a task in the default scratchpad, and the receive gets the scratchpad', () => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'stop-report-')));
    for (const k of ['TEMP', 'TMP', 'TMPDIR'] as const) process.env[k] = dir;
    delete process.env.QUEUE_SCRATCHPAD;
    const kept = SCR.defaultScratch(KK.dataFolder());
    const work = SCR.tempRunFolder({ gitRoot: process.env.QUEUE_GIT ?? KK.config().root });
    const id = 'STOP-REPORT-1';
    fs.mkdirSync(path.join(work, id), { recursive: true });
    fs.writeFileSync(path.join(work, id, 'track-result.md'), DONE);
    const { report } = stopReceiveDeps() as unknown as { report: (t: object) => { text: string; folder: string } | null };
    expect(report({ id, scratchpad: kept })).toMatchObject({ text: DONE, folder: path.join(kept, id) });
    expect(report({ id, scratchpad: path.join(dir, 'named') })).toBeNull();
  });
});

describe('autoReceiveFromStop (RECEIVE-STOP-1)', () => {
  it('a track ending with status=DONE under autonomy safe starts one detached receive', () => {
    const { d, calls } = deps();
    const r = autoReceiveFromStop(track, { trackId: 'T1', deps: d });
    expect(r.started).toBe(true);
    expect(calls.start).toEqual([{ id: 'T1', scratchpad: path.dirname(path.join('/s', 'T1')), cwd: '/main' }]);
  });

  it('full counts as on too, and a fix round transcript (T1-r2) starts the receive of T1', () => {
    const { d, calls } = deps({ mode: 'full' });
    expect(autoReceiveFromStop({ agent: { type: 'track-d' }, cwd: '/main' }, { trackId: 'T1-r2', deps: d }).started).toBe(true);
    expect((calls.start[0] as { id: string }).id).toBe('T1');
  });

  it('a non-track agent starts nothing and reads no queue', () => {
    const { d, calls } = deps();
    const r = autoReceiveFromStop({ agent: { type: 'reviewer-security' }, cwd: '/main' }, { trackId: 'T1', deps: d });
    expect(r).toMatchObject({ started: false, reason: 'not a track agent' });
    expect(calls.start).toHaveLength(0);
    expect(calls.queue).toBe(0);
  });

  it.each([
    ['PARTIAL', DONE.replace('status=DONE', 'status=PARTIAL')],
    ['owner question', DONE.replace('ownerQuestions=0', 'ownerQuestions=1')],
  ])('a %s report starts one receive too', (_n, report) => {
    const { d, calls } = deps({ report });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d }).started).toBe(true);
    expect(calls.start).toHaveLength(1);
    expect(calls.skip).toEqual([]);
  });

  it.each([
    ['RED status', DONE.replace('status=DONE', 'status=RED'), 'status=RED'],
    ['RED gates', DONE.replace('gates=TARGETED', 'gates=RED'), 'gates=RED'],
    ['PARTIAL, RED gates', DONE.replace('status=DONE', 'status=PARTIAL').replace('gates=TARGETED', 'gates=RED'), 'gates=RED'],
    ['no RESULT line', 'nothing here', 'no RESULT line in track-result.md'],
  ])('a %s report is refused, starts no receive and leaves the reason', (_n, report, reason) => {
    const { d, calls } = deps({ report });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d })).toMatchObject({ started: false, reason });
    expect(calls.start).toHaveLength(0);
    expect(calls.skip).toEqual([{ id: 'T1', reason }]);
  });

  it('a head that is not the branch tip is refused at once, with the reason; a tip git cannot give is left to the child', () => {
    const moved = deps();
    const r = autoReceiveFromStop(track, { trackId: 'T1', deps: { ...moved.d, tip: () => 'b'.repeat(40) } });
    expect(r).toMatchObject({ started: false, reason: expect.stringMatching(/^head=abc1234 is not the branch tip b{12}/) });
    expect(moved.calls.skip).toEqual([{ id: 'T1', reason: r.reason }]);
    for (const tip of [() => null, () => `abc1234${'0'.repeat(33)}`]) {
      const { d, calls } = deps();
      expect(autoReceiveFromStop(track, { trackId: 'T1', deps: { ...d, tip } }).started).toBe(true);
      expect(calls.skip).toEqual([]);
    }
  });

  it('autonomy off is refused, starts no receive, reads no queue and leaves no reason; nor does another agent', () => {
    const { d, calls } = deps({ mode: 'off' });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d })).toMatchObject({ started: false, reason: 'autonomy.transitions off' });
    expect(calls.start).toHaveLength(0);
    expect(calls.queue).toBe(0);
    const other = deps();
    autoReceiveFromStop({ agent: { type: 'reviewer' }, cwd: '/main' }, { trackId: 'T1', deps: other.d });
    autoReceiveFromStop(track, { trackId: 'NOPE', deps: other.d });
    expect([...calls.skip, ...other.calls.skip]).toEqual([]);
  });

  it('what the child decided becomes the same reason: none for a start, else its decision or its own line', () => {
    const why = AR.childSkipReason;
    expect(why({ decision: { kind: 'receive', outcome: 'started' } })).toBeNull();
    expect(why({ decision: { kind: 'receive', outcome: 'failed: x' } })).toBe('failed: x');
    expect(why({ decision: { kind: 'skip', reason: 'gates=RED' } })).toBe('gates=RED');
    expect(why({ lines: ['(auto receive: another pulse holds auto-transitions.lock; the RECEIVE lines stay)'] })).toBe('another pulse holds auto-transitions.lock');
    expect(why({})).toBe('no new report was found');
  });

  it('a held receive lock (a pulse) or a running hand receive starts no second receive', () => {
    const lock = deps({ lockHeld: true });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: lock.d }).started).toBe(false);
    expect(lock.calls.start).toHaveLength(0);
    const hand = deps({ receiving: ['T1'] });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: hand.d })).toMatchObject({ started: false, reason: 'a receive runs or is claimed for it already' });
    expect(hand.calls.start).toHaveLength(0);
  });

  it('a held task, a task not running or in review, an unknown track and a missing report start nothing', () => {
    for (const o of [{ held: true }, { status: 'merged' }, { report: null }] as Over[]) {
      const { d, calls } = deps(o);
      expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d }).started).toBe(false);
      expect(calls.start).toHaveLength(0);
    }
    const { d, calls } = deps();
    expect(autoReceiveFromStop(track, { trackId: 'NOPE', deps: d }).started).toBe(false);
    expect(autoReceiveFromStop(track, { trackId: null, deps: d }).started).toBe(false);
    expect(calls.start).toHaveLength(0);
  });

  it('an error in a fact read starts nothing and never throws', () => {
    const { d, calls } = deps();
    d.queue = () => {
      throw new Error('boom');
    };
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d })).toMatchObject({ started: false, reason: 'error: boom' });
    expect(calls.start).toHaveLength(0);
  });

  it('a SubagentStop whose cwd is a track worktree still starts the receive in the main checkout (AUTORECEIVE-CWD-1)', () => {
    const { d, calls } = deps();
    const withMain = { ...d, main: () => '/repo' };
    const r = autoReceiveFromStop({ agent: { type: 'ravenseat:track' }, cwd: '/repo/.claude/worktrees/agent-x' }, { trackId: 'T1', deps: withMain });
    expect(r.started).toBe(true);
    expect((calls.start[0] as { cwd: string }).cwd).toBe('/repo');
  });

  it('a main root that cannot be resolved falls back to the hook cwd and still starts', () => {
    const { d, calls } = deps();
    const broken = {
      ...d,
      main: () => {
        throw new Error('no git');
      },
    };
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: broken }).started).toBe(true);
    expect((calls.start[0] as { cwd: string }).cwd).toBe('/main');
  });

  it('logs under the source subagent-stop', () => {
    expect(RECEIVE_SOURCE).toBe('subagent-stop');
  });
});

// CDX-AUTO-RECEIVE-1: the runner of a builder Ravenseat starts itself asks the same function as the hook.
describe('autoReceiveFromRun: the end of a run by client-runner.mjs', () => {
  const run = (outcome: string) => ({ done: outcome === 'done', outcome, task_id: 'T1' });

  it('a done run starts one receive, in the main checkout', () => {
    const { d, calls } = deps();
    expect(AR.autoReceiveFromRun(run('done'), { deps: { ...d, main: () => '/repo' } }).started).toBe(true);
    expect(calls.start).toEqual([{ id: 'T1', scratchpad: path.dirname(path.join('/s', 'T1')), cwd: '/repo' }]);
  });

  it('a run that ended with a PARTIAL report starts one too; with any other report not DONE it starts none', () => {
    const partial = deps({ report: DONE.replace('status=DONE', 'status=PARTIAL') });
    expect(AR.autoReceiveFromRun(run('partial'), { deps: partial.d }).started).toBe(true);
    const red = deps({ report: DONE.replace('status=DONE', 'status=RED') });
    expect(AR.autoReceiveFromRun(run('partial'), { deps: red.d })).toMatchObject({ started: false, reason: 'status=RED' });
    expect(red.calls.start).toEqual([]);
  });

  it('every other outcome (stopped, crashed and the rest) starts none and reads no queue, also with a DONE report', () => {
    const others = Object.keys(CR.OUTCOMES).filter((o) => o !== 'done' && o !== 'partial');
    expect(others).toEqual(expect.arrayContaining(['stopped', 'crashed']));
    for (const o of others) {
      const { d, calls } = deps();
      expect(AR.autoReceiveFromRun(run(o), { deps: d }), o).toMatchObject({ started: false, reason: `the run is not done (${o})` });
      expect(calls).toEqual({ start: [], skip: [], queue: 0 });
    }
    expect(AR.autoReceiveFromRun(null).started).toBe(false);
  });

  it('the hook\'s own checks hold for it: the lock, a receive that runs, automatic steps off, a held task', () => {
    for (const o of [{ lockHeld: true }, { receiving: ['T1'] }, { mode: 'off' }, { held: true }] as Over[]) {
      const { d, calls } = deps(o);
      expect(AR.autoReceiveFromRun(run('done'), { deps: d }).started).toBe(false);
      expect(calls.start).toHaveLength(0);
    }
  });

  it('a start that fails is a reason, never a throw', () => {
    const { d } = deps();
    const start = () => {
      throw new Error('no runs folder');
    };
    expect(AR.autoReceiveFromRun(run('done'), { deps: { ...d, start } })).toEqual({ start: false, reason: 'error: no runs folder', started: false });
  });

  it('the report an attempt names is the one read, and the receive gets the scratchpad above the task folder', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'run-report-')));
    try {
      const own = path.join(dir, 'T1-r2', 'a2', 'track-result.md');
      fs.mkdirSync(path.dirname(own), { recursive: true });
      fs.writeFileSync(own, DONE);
      const task = { id: 'T1', status: 'running', scratchpad: dir, attempts: [{ id: 'a2', artifacts: { report: own, handover: null } }] };
      const { d, calls } = deps();
      const real = AR.stopReceiveDeps();
      expect(AR.autoReceiveFromRun(run('done'), { deps: { ...d, queue: () => ({ tasks: [task] }), report: real.report } }).started).toBe(true);
      expect(calls.start).toEqual([expect.objectContaining({ id: 'T1', scratchpad: dir })]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hook-time.mjs exports the same functions, so there is one rule', () => {
    expect([autoReceiveFromStop, stopReceiveDecision, startAutoReceive]).toEqual([AR.autoReceiveFromStop, AR.stopReceiveDecision, AR.startAutoReceive]);
  });
});

describe('stopReceiveDecision', () => {
  it('starts only when every check holds', () => {
    const base = { agentType: 'track', trackId: 'T1', task: { id: 'T1', status: 'review' }, reportText: DONE, mode: 'safe' };
    expect(stopReceiveDecision(base)).toEqual({ start: true, reason: null });
    expect(stopReceiveDecision({ ...base, mode: 'unknown' }).start).toBe(false);
    expect(stopReceiveDecision({ ...base, lockHeld: true }).start).toBe(false);
  });
});

describe('the detached child arguments (cicd-RV95 L3)', () => {
  it('the start arguments read back to the same task id, with and without a scratchpad', () => {
    const a = autoReceiveArgs({ id: 'T1', scratchpad: '/s', script: '/p/hook-time.mjs' });
    expect(a).toEqual(['/p/hook-time.mjs', '--auto-receive', 'T1', '--scratchpad', '/s']);
    expect(autoReceiveIdOf(['node', ...a])).toBe('T1');
    const b = autoReceiveArgs({ id: 'T2', script: '/p/hook-time.mjs' });
    expect(b).toEqual(['/p/hook-time.mjs', '--auto-receive', 'T2']);
    expect(autoReceiveIdOf(['node', ...b])).toBe('T2');
  });

  it('the default script is hook-time.mjs itself, so the child runs this entry', () => {
    expect(path.basename(autoReceiveArgs({ id: 'T1' })[0])).toBe('hook-time.mjs');
  });

  it('no --auto-receive is the hook run (null); a missing or flag-like id gives an empty id', () => {
    expect(autoReceiveIdOf(['node', 'hook-time.mjs'])).toBeNull();
    expect(autoReceiveIdOf(['node', 'hook-time.mjs', '--auto-receive'])).toBe('');
    expect(autoReceiveIdOf(['node', 'hook-time.mjs', '--auto-receive', '--scratchpad', '/s'])).toBe('');
  });
});

describe('startAutoReceive (AUTORECEIVE-CWD-1)', () => {
  let dir = '';
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('spawns the child detached in the given cwd and unrefs it', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recv-start-'));
    const seen: { args: string[]; opts: { cwd: string; detached: boolean } }[] = [];
    const child = Object.assign(new EventEmitter(), { unrefd: false, unref() { this.unrefd = true; } });
    startAutoReceive({ id: 'T1', scratchpad: '/s', cwd: '/repo' }, {
      runs: dir,
      spawnFn: (_exe: string, args: string[], opts: { cwd: string; detached: boolean }) => {
        seen.push({ args, opts });
        return child;
      },
    });
    // TEST-WINHIDE-GAPS-1: the detached start has no console, so it must hide its own window too.
    expect(seen[0].opts).toMatchObject({ cwd: '/repo', detached: true, windowsHide: true });
    expect(seen[0].args.slice(1)).toEqual(['--auto-receive', 'T1', '--scratchpad', '/s']);
    expect(child.unrefd).toBe(true);
  });

  it('a spawn error emitted later is one log line, never a throw', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recv-start-'));
    const child = Object.assign(new EventEmitter(), { unref() {} });
    const log = startAutoReceive({ id: 'T1', cwd: '/gone' }, { runs: dir, spawnFn: () => child });
    expect(() => child.emit('error', new Error('spawn ENOENT'))).not.toThrow();
    expect(fs.readFileSync(log, 'utf8')).toBe('auto-receive T1: spawn error in /gone: spawn ENOENT\n');
  });

  it('a spawn that throws at once is one log line, never a throw', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recv-start-'));
    let log = '';
    expect(() => {
      log = startAutoReceive({ id: 'T2', cwd: '/repo' }, {
        runs: dir,
        spawnFn: () => {
          throw new Error('EINVAL\nmore');
        },
      });
    }).not.toThrow();
    expect(fs.readFileSync(log, 'utf8')).toBe('auto-receive T2: spawn error in /repo: EINVAL\n');
  });
});

// WAKE-ONCE-1 (the orchestrator's criterion): a message from a track or a reviewer is never held back or refused. The
// message hook runs in process as a library on a temporary data folder, with a context far above every limit.
describe('WAKE-ONCE-1: agent messages while a receive runs', () => {
  const KEYS = ['QUEUE_FOLDER', 'CONTEXT_WARN_STATE', 'RAVENSEAT_CLAUDE_DIR', 'RAVENSEAT_INSTRUCTIONS_TOP'];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  let dir = '';
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    delete (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a report, a reviewer answer and a failed track pass unblocked; only the report gets the line that its receive runs', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recv-note-'));
    for (const k of KEYS) process.env[k] = dir;
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const now = new Date().toISOString();
    const J = JSON.stringify;
    fs.writeFileSync(path.join(dir, 'queue.json'), J({ tasks: [{ id: 'T1', title: 'T1', status: 'running', branch: 'queue/T1' }] }));
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), J({ session: 'q', updated: now, event: 'pulse', session_id: 's1' }));
    startAutoReceive({ id: 'T1', cwd: dir }, { runs: path.join(dir, 'runs'), spawnFn: () => Object.assign(new EventEmitter(), { unref() {} }) });
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(tr, J({ type: 'assistant', timestamp: now, message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 950_000 } } }) + '\n');
    const { main } = await import('../../../../plugin/scripts/orchestrator/hook-context.mjs');
    const answer = async (text: string) => {
      const real = process.stdout.write;
      let out = '';
      process.stdout.write = ((s: string | Uint8Array) => ((out += String(s)), true)) as typeof process.stdout.write;
      try {
        await main({ session_id: 's1', transcript_path: tr, prompt: `<agent-message from="a1">\n${text}\n</agent-message>`, cwd: dir });
      } finally {
        process.stdout.write = real;
      }
      return out;
    };
    const report = await answer(DONE);
    expect(report).toContain('The receive of T1 runs already: do not start your own.');
    const others = [await answer('VERDICT: APPROVED, no findings'), await answer(DONE.replace('status=DONE', 'status=RED'))];
    for (const out of others) expect(out).not.toContain('runs already');
    // RECEIVE-ALL-1: the stop hook refused it, and wrote why (through the real entry of both hooks' code).
    fs.rmSync(path.join(dir, 'runs'), { recursive: true, force: true });
    AR.noteSkip({ id: 'T1', reason: 'gates=RED' }, { runs: path.join(dir, 'runs') });
    const red = await answer(DONE.replace('gates=TARGETED', 'gates=RED'));
    expect(red.split('The receive of T1 did not start by itself: gates=RED. Next: ')).toHaveLength(2);
    expect(red).toMatch(/ receive T1\b/);
    for (const out of [report, red, ...others]) expect(out).not.toMatch(/"decision"|"continue":false|"deny"/);
  });
});

describe('receiveLockHeld', () => {
  let dir = '';
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a fresh lock is held, a stale or missing one is not', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recv-stop-'));
    expect(receiveLockHeld(dir)).toBe(false);
    fs.writeFileSync(path.join(dir, 'auto-transitions.lock'), '{}');
    const now = Date.now();
    expect(receiveLockHeld(dir, { now, staleMs: 60_000 })).toBe(true);
    expect(receiveLockHeld(dir, { now: now + 120_000, staleMs: 60_000 })).toBe(false);
  });
});
