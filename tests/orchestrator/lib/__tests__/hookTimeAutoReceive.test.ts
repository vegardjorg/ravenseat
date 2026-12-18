// RECEIVE-STOP-1: hook-time.mjs starts the detached auto-receive from SubagentStop only for a queue track that ended
// with a DONE report under autonomy safe or full, and never while the receive lock is held. Unit level: the facts and
// the detached start are test doubles (no process is started).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoReceiveArgs, autoReceiveFromStop, autoReceiveIdOf, receiveLockHeld, stopReceiveDecision, RECEIVE_SOURCE } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';

const DONE = 'RESULT status=DONE branch=queue/T1 head=abc1234 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';

type Over = { mode?: string; report?: string | null; lockHeld?: boolean; receiving?: string[]; held?: boolean; status?: string };

function deps(o: Over = {}) {
  const calls = { start: [] as unknown[], queue: 0 };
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
  };
  return { d, calls };
}

const track = { agent: { type: 'ravenseat:track' }, cwd: '/main' };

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
    ['PARTIAL', DONE.replace('status=DONE', 'status=PARTIAL'), 'status=PARTIAL'],
    ['RED status', DONE.replace('status=DONE', 'status=RED'), 'status=RED'],
    ['RED gates', DONE.replace('gates=TARGETED', 'gates=RED'), 'gates=RED'],
    ['no RESULT line', 'nothing here', 'no RESULT line in track-result.md'],
  ])('a %s report is refused and starts no receive', (_n, report, reason) => {
    const { d, calls } = deps({ report });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d })).toMatchObject({ started: false, reason });
    expect(calls.start).toHaveLength(0);
  });

  it('autonomy off is refused, starts no receive and reads no queue', () => {
    const { d, calls } = deps({ mode: 'off' });
    expect(autoReceiveFromStop(track, { trackId: 'T1', deps: d })).toMatchObject({ started: false, reason: 'autonomy.transitions off' });
    expect(calls.start).toHaveLength(0);
    expect(calls.queue).toBe(0);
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

  it('logs under the source subagent-stop', () => {
    expect(RECEIVE_SOURCE).toBe('subagent-stop');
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
