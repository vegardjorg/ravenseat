// =============================================================
// codexWake.test.ts: the wake-up of an idle Codex session (lib/clients/codex/wake.js, CDX-WAKE-1) and the finish files the
// waiter looks for (lib/pulseRuns.js handRunEnds). Every program is made up here: no process, no codex, no port. The real
// commands with a fake codex program: __tests__/clientRunner.e2e.test.ts.
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const W = require(`${LIB}/clients/codex/wake.js`) as any;
const UL = require(`${LIB}/usageLimit.js`) as any;
const { handRunEnds } = require(`${LIB}/pulseRuns.js`) as any;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-wake-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const THREAD = '01234567-89ab-7cde-8f01-23456789abcd';
const URL = 'ws://127.0.0.1:4567';
const SESSION = { [W.ENV.url]: URL, [W.ENV.auth]: 'fake-token', CODEX_THREAD_ID: THREAD };
const PROGRAM = { command: 'codex', pre: [] };

type Call = { command: string; args: string[]; options: any; child: any };
/** A made-up spawn. `play` says how each program goes: it gets the call and may end the child. */
function programs(play: (call: Call) => void) {
  const calls: Call[] = [];
  const spawn = (command: string, args: string[], options: any) => {
    const child: any = new EventEmitter();
    child.pid = 100 + calls.length;
    child.kill = vi.fn();
    const call = { command, args, options, child };
    calls.push(call);
    setImmediate(() => play(call));
    return child;
  };
  return { calls, spawn };
}
const ends = (code: number) => (c: Call) => c.child.emit('exit', code, null);

describe('the wake message', () => {
  const send = async (o: any = {}, env: any = SESSION, play = ends(0)) => {
    const p = programs(play);
    const killed: number[] = [];
    const lines: string[] = [];
    const wake = W.wakeFor(env, { pausedUntil: () => null, find: () => PROGRAM, ownFile: () => 'the session file', idle: () => true, spawn: p.spawn, kill: (pid: number) => killed.push(pid), pollMs: 1, retryMs: 1, idleMs: 50, limitMs: 1000, ...o });
    await wake.send((l: string) => lines.push(l));
    return { wake, calls: p.calls, killed, last: lines.at(-1), lines };
  };

  it('acceptance 2: is sent once, to this session, with the one fixed text and nothing else', async () => {
    const r = await send();
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].args).toEqual(['queue', '--remote', URL, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH', '--thread', THREAD, '--message', 'Ravenseat: the queue changed. Run ravenseat pulse-check.']);
    expect(r.calls[0].args.join(' ')).not.toContain('fake-token');
    expect(r.calls[0].options.env.RAVENSEAT_CODEX_AUTH).toBe('fake-token');
    expect(r.last).toBe('Wakeup: the message was sent.');
  });

  it('waits while a turn runs, and is sent when it has ended', async () => {
    const answers = [false, false, true];
    const p = await send({ idle: () => answers.shift() });
    expect(answers).toEqual([]);
    expect(p.calls).toHaveLength(1);
  });

  it('CODEX-QUOTA-PAUSE-1 acceptance 4: is not sent before the usage limit resets, and the time for the turn counts from then', async () => {
    const until = '2026-12-27T21:53:59.000Z';
    let pauses = 40; // looks at 1 ms each: longer than idleMs below
    const sentAt: number[] = [];
    const idleAt: number[] = [];
    const r = await send({
      pausedUntil: () => (pauses > 0 ? (pauses--, until) : null),
      idleMs: 5,
      idle: () => { idleAt.push(pauses); return true; },
    }, SESSION, (c) => { sentAt.push(pauses); ends(0)(c); });
    expect([idleAt, sentAt]).toEqual([[0], [0]]); // no look at the turn and no send while the pause was on
    expect(r.calls).toHaveLength(1);
    expect(r.lines).toEqual([`Wakeup: end the turn now. The wake message comes after the usage limit resets (${UL.whenText({ until })}).`, 'Wakeup: the message was sent.']);
  });

  it('acceptance 3: a turn that never ends, no session file, no program: none is sent, and one line says so', async () => {
    for (const [o, why] of [
      [{ idle: () => false }, 'the turn did not end within'],
      [{ ownFile: () => null }, 'the file of this Codex session was not found'],
      [{ find: () => null }, 'no codex program on PATH'],
      [{ ownFile: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } }, 'EACCES'],
    ] as const) {
      const r = await send(o);
      expect(r.calls).toEqual([]);
      expect(r.last).toMatch(/^Wakeup: no wake message \(.+\)\. Run ravenseat pulse-check yourself, and keep the turn open while you wait\.$/);
      expect(r.last).toContain(why);
    }
  });

  it('CDX-WAKE-RETRY-1 acceptance 1: a send that fails once and then works reaches the session, and the wait ends after it', async () => {
    const { leaver } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const codes = [1, 0];
    const p = programs((c) => ends(codes.shift()!)(c));
    let looks = 0;
    const idle = () => (looks += 1) > 0;
    const wake = W.wakeFor(SESSION, { pausedUntil: () => null, find: () => PROGRAM, ownFile: () => 'the session file', idle, spawn: p.spawn, retryMs: 1 });
    const lines: string[] = [];
    const code = await new Promise((exit) => leaver({ wake, hold: () => {}, say: (l: string) => lines.push(l), exit })(0));
    expect(p.calls).toHaveLength(2);
    expect(p.calls[1].args).toEqual(p.calls[0].args);
    expect(looks).toBe(2); // each try waits for the turn to end
    expect(lines).toEqual(['Wakeup: end the turn now. The wake message comes when it has ended.', 'Wakeup: the message was sent.']);
    expect(code).toBe(0);
  });

  it('CDX-WAKE-RETRY-1 acceptance 2: a send that fails or hangs every time is tried three times, and one line says why', async () => {
    const failed = await send({}, SESSION, ends(1));
    expect(failed.calls).toHaveLength(3);
    expect(failed.lines).toHaveLength(2);
    expect(failed.last).toBe('Wakeup: no wake message (codex queue ended with exit code 1). Run ravenseat pulse-check yourself, and keep the turn open while you wait.');
    const gone = await send({}, SESSION, (c) => c.child.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })));
    expect(gone.last).toContain('codex queue did not start (ENOENT)');
    const hung = await send({ limitMs: 20 }, SESSION, () => {});
    expect(hung.killed).toEqual([100, 101, 102]);
    expect(hung.last).toContain('codex queue did not end within');
    let throws = 0;
    const thrown = await send({ spawn: () => { throws += 1; throw Object.assign(new Error('x'), { code: 'EBUSY' }); } });
    expect([throws, thrown.lines.length]).toEqual([3, 2]);
    expect(thrown.last).toContain('no wake message (EBUSY)');
  });

  it('CDX-WAKE-RETRY-1: a server that ends between two tries ends the wait', async () => {
    const { leaver, sessionOver } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const p = programs(ends(1));
    const refused = async () => p.calls.length > 0;
    const wake = W.wakeFor(SESSION, { pausedUntil: () => null, find: () => PROGRAM, ownFile: () => 'the session file', idle: () => true, spawn: p.spawn, refused, watchMs: 1, retryMs: 3000 });
    const lines: string[] = [];
    const o = { hold: () => {}, free: () => {}, say: (l: string) => lines.push(l), step: async () => {} };
    const code = await new Promise((exit) => {
      wake.watch(sessionOver({ ...o, exit }));
      leaver({ ...o, wake, exit })(5);
    });
    expect([code, p.calls.length]).toEqual([0, 1]);
    expect(lines.at(-1)).toContain('the local Codex server has ended');
  });

  it('CDX-WAKE-RETRY-1 acceptance 3: when the server ends, the wait ends after the step that holds the lock, or when the lock is stale', async () => {
    const { endStep, sessionOver, stepHoldsLock } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const over = (staleMs: number) => {
      const seen: any = { lines: [], held: 0, codes: [], step: { pid: 41, kill: vi.fn() } };
      const holds = () => stepHoldsLock({ pid: 41, read: () => JSON.stringify({ pid: 41 }) });
      const say = (l: string) => seen.lines.push(l);
      const step = () => endStep(new Promise(() => {}), { child: () => seen.step, holds, graceMs: 1, staleMs, lookMs: 1, say });
      seen.done = sessionOver({ hold: () => (seen.held += 1), free: () => {}, say, exit: (c: number) => seen.codes.push(c), step })('over');
      return seen;
    };
    const live = over(60_000);
    const { kill } = live.step;
    await new Promise((r) => setTimeout(r, 50));
    expect([live.held, live.lines, live.codes]).toEqual([1, ['over'], []]);
    live.step = null; // the step has ended
    await live.done;
    expect([live.codes, live.lines]).toEqual([[0], ['over']]);
    expect(kill).not.toHaveBeenCalled();
    const stale = over(20);
    await stale.done;
    expect(stale.codes).toEqual([0]);
    expect(stale.step.kill).toHaveBeenCalledTimes(1);
    expect(stale.lines[1]).toContain('a pulse step was still running and was ended');
  });

  it('CDX-WAKE-RETRY-1: when the server ends, the next wait can take the lock while the old one still waits for its step', async () => {
    const { giveBack, sessionOver } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const QL = require(`${LIB}/queueLock.js`) as any;
    const lockDir = path.join(dir, '.waitLock');
    const heartbeatFile = path.join(dir, 'wait-heartbeat.json');
    const take = () => QL.acquire(lockDir, { waitMs: 0, isAlive: () => true });
    const { me } = take();
    const beat = vi.fn(() => fs.writeFileSync(heartbeatFile, JSON.stringify({ pid: process.pid })));
    beat();
    const beats = setInterval(beat, 5);
    const free = () => giveBack({ me, beats, lockDir, heartbeatFile });
    const codes: number[] = [];
    let stepEnds = () => {};
    const step = () => new Promise<void>((r) => (stepEnds = r));
    try {
      expect(take().ok).toBe(false);
      const done = sessionOver({ hold: () => {}, free, say: () => {}, step, exit: (c: number) => codes.push(c) })('over');
      const next = take();
      expect([next.ok, fs.existsSync(heartbeatFile), codes]).toEqual([true, false, []]);
      const before = beat.mock.calls.length;
      await new Promise((r) => setTimeout(r, 30));
      expect(beat).toHaveBeenCalledTimes(before);
      stepEnds();
      await done;
      expect(codes).toEqual([0]);
      // The exit of the old waiter gives back once more: the new waiter's lock and heartbeat stay.
      fs.writeFileSync(heartbeatFile, JSON.stringify({ pid: process.pid + 1 }));
      free();
      expect([QL.isHeld(lockDir, next.me), fs.existsSync(heartbeatFile)]).toEqual([true, true]);
    } finally {
      clearInterval(beats);
    }
  });

  it('acceptance 3: a session without the local server, or without an id, has no wake', async () => {
    for (const [env, why] of [
      [{ CODEX_THREAD_ID: THREAD }, 'this session was not started with ravenseat open-codex'],
      [{ ...SESSION, [W.ENV.auth]: '' }, 'this session was not started with ravenseat open-codex'],
      [{ ...SESSION, [W.ENV.url]: 'ws://10.0.0.1:4567' }, 'this session was not started with ravenseat open-codex'],
      [{ ...SESSION, CODEX_THREAD_ID: '--last' }, 'Codex gave this command no session id'],
    ] as const) {
      const r = await send({}, env);
      expect([r.wake.ok, r.wake.why]).toEqual([false, why]);
      expect([r.calls, r.lines]).toEqual([[], []]);
    }
  });

  it('the token leaves the environment of a queue command, so what it starts does not get it, and the wait still has it', () => {
    const env: any = { ...SESSION };
    W.takeAuth(env);
    expect(env).toEqual({ [W.ENV.url]: URL, CODEX_THREAD_ID: THREAD });
    expect(W.wakeEnv(env)).toEqual(SESSION);
    W.takeAuth({});
    expect(W.wakeEnv(env)).toBe(env);
  });

  it('ravenseat takes the token out of its real environment before it does anything else', async () => {
    const { argv, exit } = process;
    const { log } = console;
    process.exit = (code) => {
      throw new Error(`exit ${code}`);
    };
    console.log = () => {};
    process.env[W.ENV.auth] = 'fake-token';
    process.argv = [process.execPath, 'ravenseat.mjs', '--version'];
    try {
      await expect(import('../../../../plugin/scripts/orchestrator/ravenseat.mjs')).rejects.toThrow('exit 0');
      expect(process.env).not.toHaveProperty(W.ENV.auth);
      // The module ravenseat itself got: the one loaded at the top is another when something emptied the cache since then.
      expect((require(`${LIB}/clients/codex/wake.js`) as any).wakeEnv(process.env)[W.ENV.auth]).toBe('fake-token');
    } finally {
      Object.assign(process, { argv, exit });
      console.log = log;
      delete process.env[W.ENV.auth];
      W.takeAuth({});
    }
  });

  it('acceptance 3: the wait says in one line that there is no wake, or that the message failed, and ends with its own exit code', async () => {
    const { leaver, wakeAdvice } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const host = require(`${LIB}/clients/codex/index.js`) as any;
    const none = host.wake({ CODEX_THREAD_ID: THREAD });
    const advice = wakeAdvice(host, { wake: none });
    expect(advice).toHaveLength(1);
    expect(advice[0]).toContain('keep the turn open');
    expect(advice[0]).toContain('No wake message here: this session was not started with ravenseat open-codex.');
    const p = programs(ends(1));
    const failing = W.wakeFor(SESSION, { pausedUntil: () => null, find: () => PROGRAM, ownFile: () => 'the session file', idle: () => true, spawn: p.spawn, retryMs: 1 });
    for (const [wake, said, holds] of [[none, [], 0], [failing, ['Wakeup: end the turn now.', 'Wakeup: no wake message (codex queue ended with exit code 1).'], 1]] as const) {
      const lines: string[] = [];
      const hold = vi.fn();
      const code = await new Promise((exit) => leaver({ wake, hold, say: (l: string) => lines.push(l), exit })(5));
      expect(code).toBe(5);
      expect(hold).toHaveBeenCalledTimes(holds);
      expect(lines.map((l, i) => l.startsWith(said[i]))).toEqual(said.map(() => true));
    }
  });

  it('acceptance 2: a second reason to end while the message waits for the turn gives no second message', async () => {
    const { leaver } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    let idle = false;
    const p = programs(ends(0));
    const wake = W.wakeFor(SESSION, { pausedUntil: () => null, find: () => PROGRAM, ownFile: () => 'the session file', idle: () => idle, spawn: p.spawn, pollMs: 1 });
    const codes: number[] = [];
    await new Promise<void>((resolve) => {
      const exit = (code: number) => {
        codes.push(code);
        setTimeout(resolve, 20); // a second message would have come by then
      };
      const leave = leaver({ wake, hold: () => {}, say: () => {}, exit });
      leave(0);
      leave(1);
      idle = true;
    });
    expect([codes, p.calls.length]).toEqual([[0], 1]);
  });

  it('a wait ends when the server of its session is gone, not when one look fails', async () => {
    const looks = [false, true, false, true, true, true];
    const ports: number[] = [];
    const refused = async (port: number) => {
      ports.push(port);
      return looks.shift();
    };
    const line = await new Promise((end) => W.wakeFor(SESSION, { refused, watchMs: 1 }).watch(end));
    expect(line).toContain('the local Codex server has ended');
    expect([looks, ports]).toEqual([[true], [4567, 4567, 4567, 4567, 4567]]);
  });

  it('a session is idle only when its last turn has ended', () => {
    const file = path.join(dir, 'session.jsonl');
    const turn = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } });
    const said = JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'the word "task_complete" in a text' } });
    for (const [rows, idle] of [
      [[turn('task_started'), turn('task_complete'), said], true],
      [[turn('task_started'), turn('turn_aborted')], true],
      [[turn('task_complete'), turn('task_started'), said], false],
      [[said], false],
      [[turn('task_started'), turn('task_complete').slice(0, 30)], false],
    ] as const) {
      fs.writeFileSync(file, `${rows.join('\n')}\n`);
      expect([rows, W.isIdle(file)]).toEqual([rows, idle]);
    }
    expect(W.isIdle(path.join(dir, 'none.jsonl'))).toBe(false);
  });
});

describe('ravenseat open-codex', () => {
  /** One session. `server` says how the server goes, `during` what happens while the terminal is open. */
  const open = async ({ server = () => {}, during = () => {}, onStop, onTerminal, ...o }: any = {}) => {
    const p = programs((c) => {
      if (c.args[0] === 'app-server') return server(c);
      during(p.calls);
      c.child.emit('exit', 7, null);
    });
    const lines: string[] = [];
    const code = await W.openSession(
      { env: { PATH: 'x', [W.ENV.url]: 'ws://127.0.0.1:1', [W.ENV.auth]: 'fake-old' }, cwd: dir, say: (l: string) => lines.push(l), onStop, onTerminal: onTerminal && (() => onTerminal(p.calls)) },
      { find: () => PROGRAM, spawn: p.spawn, port: async () => 4567, ready: async () => true, readyMs: 60, settleMs: 5, ...o },
    );
    // One pid for each time a program was ended: by its own handle, so nothing below it is.
    const killed = p.calls.flatMap((c) => c.child.kill.mock.calls.map(() => c.child.pid));
    return { code, calls: p.calls, killed, lines };
  };

  it('acceptance 1: the server listens on 127.0.0.1 only and needs a token; the terminal is connected to it', async () => {
    const r = await open();
    const [server, terminal] = r.calls;
    const token = server.options.env.RAVENSEAT_CODEX_AUTH;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(server.args).toEqual(['app-server', '--listen', URL, '--ws-auth', 'capability-token', '--ws-token-sha256', createHash('sha256').update(token).digest('hex')]);
    expect(terminal.args).toEqual(['--remote', URL, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH']);
    expect(terminal.options.stdio).toBe('inherit');
    expect(terminal.options.env).toEqual(server.options.env);
    expect(server.options.env.RAVENSEAT_CODEX_SERVER).toBe(URL);
    // Its own server is stopped, once, and the exit code is the terminal's. The token is in no line and no argument.
    expect([r.code, r.killed, r.lines]).toEqual([7, [100], []]);
    expect(JSON.stringify(r.calls.map((c) => c.args))).not.toContain(token);
  });

  it('acceptance 3: a taken port, a server that does not start or does not answer: one line, and Codex without the server', async () => {
    const cases: [any, string, number[]][] = [
      [{ server: ends(1) }, 'it stopped at once with exit code 1; another program may have taken the port', []],
      [{ server: (c: Call) => c.child.emit('error', Object.assign(new Error('x'), { code: 'EACCES' })), ready: async () => false }, 'it did not start: EACCES', []],
      [{ ready: async () => false }, 'it did not answer within', [100]],
      [{ port: async () => { throw Object.assign(new Error('x'), { code: 'EADDRNOTAVAIL' }); } }, 'no free port (EADDRNOTAVAIL)', []],
    ];
    for (const [o, why, killed] of cases) {
      const r = await open(o);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0]).toContain(why);
      expect(r.lines[0]).toContain('Codex starts without the wake message, so it keeps its turn open while it waits.');
      const terminal = r.calls.at(-1)!;
      expect(terminal.args).toEqual([]);
      expect(terminal.options.env).toEqual({ PATH: 'x' });
      expect([r.code, r.killed]).toEqual([7, killed]);
    }
  });

  it('acceptance 3: a server that dies during the session is said when the terminal ends, and no other pid is stopped', async () => {
    const r = await open({ during: (calls: Call[]) => calls[0].child.emit('exit', 1, null) });
    expect(r.lines).toEqual(['The local Codex server stopped during the session, so no wake message could be sent. Start again with ravenseat open-codex.']);
    expect(r.killed).toEqual([]);
  });

  it('an end from outside stops the server once: while it starts, and while Codex has the terminal', async () => {
    const { stopAtEnd } = (await import('../../../../plugin/scripts/orchestrator/cli/codexHost.mjs')) as any;
    /** The process of the command: exit runs its exit handlers, as the real one does. */
    const command = () => {
      const proc: any = new EventEmitter();
      proc.codes = [];
      proc.exit = (code: number) => {
        proc.codes.push(code);
        proc.emit('exit');
      };
      return proc;
    };
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
      const early = command();
      const starting = await open({ ...stopAtEnd(early), server: () => early.emit(signal), ready: async () => false });
      expect([signal, early.codes, starting.killed]).toEqual([signal, [code], [100]]);
      // With Codex in the terminal, Ctrl+C is Codex's.
      const late = command();
      let before: number[] = [];
      const running = await open({
        ...stopAtEnd(late),
        during: (calls: Call[]) => {
          late.emit(signal);
          before = calls.map((c) => c.child.kill.mock.calls.length);
        },
      });
      expect([signal, late.codes, before]).toEqual([signal, signal === 'SIGINT' ? [] : [code], [signal === 'SIGINT' ? 0 : 1, 0]]);
      expect(running.killed).toEqual([100]);
    }
  });

  it('the terminal is announced before it starts, and a server that has ended is not stopped', async () => {
    const seen: string[][] = [];
    let stop = () => {};
    const r = await open({
      onStop: (f: () => void) => (stop = f),
      onTerminal: (calls: Call[]) => seen.push(calls.map((c) => c.args[0])),
      during: (calls: Call[]) => calls[0].child.emit('exit', 1, null),
    });
    expect(seen).toEqual([['app-server']]);
    stop();
    expect(r.calls[0].child.kill).not.toHaveBeenCalled();
  });

  it('without a codex program nothing starts', async () => {
    const r = await open({ find: () => null });
    expect([r.code, r.calls]).toEqual([1, []]);
    expect(r.lines[0]).toContain('Codex is not installed');
  });
});

describe('the review packages a pulse of the wait looks at', () => {
  it('a reviewer Ravenseat runs on another client counts as started, though it has no time log row', async () => {
    const { reviewFacts } = (await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs')) as any;
    const folder = path.join(dir, 'rev-FAKE-WAKE-1');
    fs.mkdirSync(folder);
    const at = new Date().toISOString();
    const queue = { tasks: [{ id: 'FAKE-WAKE-1', status: 'review', review_package: folder, review_reviewers: ['reviewer'], review_at: at }] };
    expect(reviewFacts(queue)).toEqual([{ id: 'FAKE-WAKE-1', at, started: false }]);
    fs.writeFileSync(path.join(folder, 'reviewer-reviewer.run.json'), JSON.stringify({ schema: 'ravenseat.helper.v1', run: 'r1', client: 'codex' }));
    expect(reviewFacts(queue)).toEqual([{ id: 'FAKE-WAKE-1', at, started: true }]);
  });
});

describe('the end of a run started by hand', () => {
  it('is its finish file next to the report: of a running attempt without a launch, and no other', () => {
    const report = path.join(dir, 'A', 'track-result.md');
    fs.mkdirSync(path.dirname(report));
    fs.writeFileSync(report, 'x');
    const queue = (x: object) => ({ tasks: [{ id: 'A' }, { id: 'B', attempts: [{ id: 'B-1', state: 'running', artifacts: { report }, ...x }] }] });
    expect(handRunEnds(queue({}))).toEqual([]); // a report alone: the agent can still be at work
    const finish = path.join(dir, 'A', 'run-finish-B-1.json');
    fs.writeFileSync(finish, '{}');
    expect(handRunEnds(queue({}))).toEqual([finish]);
    expect(handRunEnds(queue({ launched: { heartbeat_file: 'x' } }))).toEqual([]);
    expect(handRunEnds(queue({ state: 'delivered' }))).toEqual([]);
    expect(handRunEnds(queue({ artifacts: null }))).toEqual([]);
    expect(handRunEnds(null)).toEqual([]);
  });
});
