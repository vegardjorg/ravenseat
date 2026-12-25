// =============================================================
// pluginPump.test.ts: the background reader that gives time log rows to the plugins that watch them (lib/pluginPump.js,
// PLUGIN-EVENTS-1).
//
// Locks: (1) a plugin with the star gets every logged row once, in order; (2) a plugin never gets an event it caused, also
// through a second plugin; (3) no watching plugin: no reader; (4) the failure paths: five failed batches in a row pause only
// that plugin, a killed reader's position is taken up, an archived or cut log gives no event twice, one reader per project,
// a hung plugin is ended with what it started; (5) the log is never changed; (6) a push a plugin asked for is part of its
// run, and a reader that stops ends the wait for it.
// Unit level: temp folders, the test's own clock and a stub for the plugin's run; no process. The same with real
// processes (a queue command, the reader twice at once, a hung plugin with a child): __tests__/statusCli.test.ts.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PP = require(`${LIB}/pluginPump.js`);
const TLA = require(`${LIB}/timeLogArchive.js`);
const QL = require(`${LIB}/queueLock.js`);
const UH = require(`${LIB}/userHooks.js`);
const HC = require(`${LIB}/hookCatalog.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-23T10:00:00.000Z');
const OK = { exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null };
const FAIL = { exit: 1, timedOut: false, durationSec: 0, tail: ['Error: no answer from the server'], refused: null };
const entry = (name: string) => ({ plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`], timeoutSec: 5, required: false });

/** A project with plugins that watch (name -> events), a clock, and a stub that records each batch. */
function project(watch: Record<string, string[]>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pump-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const log = path.join(folder, 'times.jsonl');
  const hooks: Any = {};
  for (const [name, events] of Object.entries(watch)) for (const e of events) (hooks[e] ??= []).push(entry(name));
  const p: Any = { root, folder, log, hooks, now: START, n: 0, sent: [], answer: () => OK };
  p.row = (more: Any = {}) => ({ time: new Date(p.now + ++p.n).toISOString(), event: 'gate', n: p.n, ...more });
  p.add = (...rows: Any[]) => fs.appendFileSync(log, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  p.pump = () =>
    PP.makePump({
      root,
      folder,
      log,
      hooks: () => p.hooks,
      now: () => p.now,
      start: p.start,
      direct: p.direct,
      runOne: async (w: Any, batch: Any, via: string) => {
        p.sent.push({ to: w.name, batch, via });
        return p.answer(w, batch);
      },
    });
  /** Looks `times` times with ten seconds between, and lets each run end. */
  p.look = async (pump: Any, times = 1) => {
    let why = null;
    for (let i = 0; i < times; i++) {
      p.now += 10_000;
      why = pump.tick();
      await pump.settle();
    }
    return why;
  };
  p.got = (name: string) => p.sent.filter((s: Any) => s.to === name).flatMap((s: Any) => s.batch.events.map((e: Any) => e.data.n));
  p.state = (name: string) => PP.readState(folder, name);
  return p;
}
const upTo = (n: number, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => i + from);

describe('acceptance 1: a plugin with the star gets every logged row once, in order', () => {
  it('across batches, half written rows and broken lines, from the moment it was turned on', async () => {
    const p = project({ all: ['*'] });
    p.add(p.row(), p.row());
    const pump = p.pump();
    await p.look(pump);
    expect(p.sent).toEqual([]);
    p.add(...upTo(450).map((i) => p.row({ event: i % 2 ? 'gate' : 'cloud-start' })));
    fs.appendFileSync(p.log, 'not json\n');
    const half = JSON.stringify(p.row());
    fs.appendFileSync(p.log, half.slice(0, 20));
    const before = fs.readFileSync(p.log, 'utf8');
    await p.look(pump, 4);
    expect(p.got('all')).toEqual(upTo(452, 3));
    fs.appendFileSync(p.log, `${half.slice(20)}\n`);
    await p.look(pump, 2);
    expect(p.got('all')).toEqual(upTo(453, 3));
    expect(p.sent.map((s: Any) => s.batch.events.length)).toEqual([200, 200, 50, 1]);
    expect(new Set(p.sent.flatMap((s: Any) => s.batch.events.map((e: Any) => e.id))).size).toBe(451);
    expect(p.sent[0].batch).toMatchObject({ schema: 'ravenseat.events.v1', plugin: 'all', dropped: 0 });
    // The reader never changes the log.
    expect(fs.readFileSync(p.log, 'utf8')).toBe(`${before}${half.slice(20)}\n`);
  });

  it('a group and a single name get only their rows; a plugin with overlapping names gets each row once', async () => {
    const p = project({ gates: ['gate.*', 'gate.finished'], pushes: ['push.finished'] });
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row(), p.row({ event: 'push' }), p.row({ event: 'baseGate' }), p.row({ event: 'load' }));
    await p.look(pump, 2);
    expect(p.got('gates')).toEqual([1, 3]);
    expect(p.got('pushes')).toEqual([2]);
  });

  it('with more than 5,000 waiting the oldest are left out, and the batch says how many', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.add(...upTo(5_010).map(() => p.row()));
    await p.look(pump, 2);
    expect(p.sent[0].batch.dropped).toBe(10);
    expect(p.sent[0].batch.events[0].data.n).toBe(11);
    expect(p.sent[1].batch.dropped).toBe(0);
    expect(p.sent[1].batch.events[0].data.n).toBe(211);
  });

  it('one run at a time per plugin, and a slow one does not hold the others', async () => {
    const p = project({ slow: ['*'], quick: ['*'] });
    let release: Any;
    p.answer = (w: Any) => (w.name === 'slow' ? new Promise((r) => (release = () => r(OK))) : OK);
    const pump = p.pump();
    p.now += 10_000;
    pump.tick();
    for (let i = 0; i < 3; i++) {
      p.add(p.row());
      p.now += 10_000;
      pump.tick();
      await new Promise((r) => setImmediate(r));
    }
    expect(p.got('slow')).toEqual([1]);
    expect(p.got('quick')).toEqual([1, 2, 3]);
    release();
    await pump.settle();
    p.answer = () => OK;
    await p.look(pump);
    expect(p.got('slow')).toEqual([1, 2, 3]);
  });
});

describe('acceptance 2: a plugin never gets an event it caused, also through a second plugin', () => {
  /** What a plugin's child command writes: through appendText, with the env of the run. */
  const childWrites = (p: Any, chain: string) => TLA.appendText(p.log, `${JSON.stringify(p.row())}\n`, { mode: 'off', env: { RAVENSEAT_PLUGIN_CHAIN: chain } });

  it('one logs, two answers with a row of its own, and neither gets it back', async () => {
    const p = project({ one: ['*'], two: ['*'] });
    const PE = require(`${LIB}/pluginEvents.js`);
    const chains: string[] = [];
    let writes = 6; // a loop would use them all
    p.answer = (w: Any, batch: Any) => {
      const chain = PE.nextChain(p.sent.at(-1).via, w.name);
      if (writes-- > 0) {
        chains.push(chain);
        childWrites(p, chain);
      }
      void batch;
      return OK;
    };
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row());
    await p.look(pump, 10);
    // Row 1 reaches both. Row 2 (one) and 3 (two) reach the other plugin; rows 4 and 5 were caused by both and reach none.
    expect(p.got('one')).toEqual([1, 3]);
    expect(p.got('two')).toEqual([1, 2]);
    expect(chains.sort()).toEqual(['one', 'one,two', 'two', 'two,one']);
  });

  it('rows with another via are never in one batch, so a plugin is not kept from a row that only came along', async () => {
    const p = project({ two: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row(), p.row({ via: ['one'] }), p.row({ via: ['one'] }), p.row());
    await p.look(pump, 4);
    expect(p.sent.map((s: Any) => [s.via, s.batch.events.map((e: Any) => e.data.n)])).toEqual([['', [1]], ['one', [2, 3]], ['', [4]]]);
  });

  it('the run gets the chain, a direct event of a plugin too, and the reader itself has none', () => {
    const p = project({ one: ['*'] });
    fs.mkdirSync(path.join(p.root, '.ravenseat', 'hooks', 'one'), { recursive: true });
    fs.writeFileSync(path.join(p.root, '.ravenseat', 'hooks', 'one', 'index.mjs'), '');
    const { watchers } = UH.readWatchers({ hooks: p.hooks });
    const seen: Any[] = [];
    PP.runBatch(watchers[0], { x: 1 }, 'two', { root: p.root, env: { A: '1' }, run: (o: Any) => seen.push(o) });
    expect(seen[0]).toMatchObject({ argv: entry('one').cmd, cwd: p.root, timeoutMs: 5000, env: { A: '1', RAVENSEAT_PLUGIN_CHAIN: 'two,one', RAVENSEAT_HOOK_EVENT: 'events' } });

    const { hooks } = UH.readHooks({ hooks: { 'after.merge': [entry('one')] } });
    UH.runHook('after.merge', {}, { entry: hooks['after.merge'][0], root: p.root, env: { RAVENSEAT_PLUGIN_CHAIN: 'two' }, run: (o: Any) => (seen.push(o), { ok: true, exit: 0, stdout: '' }) });
    expect(seen[1].env.RAVENSEAT_PLUGIN_CHAIN).toBe('two,one');

    const env = PP.readerEnv({ PATH: 'p', MY_KEY: 'k', RAVENSEAT_TRACK: 'A-1', RAVENSEAT_PLUGIN_CHAIN: 'one', QUEUE_MERGE_RUNNING: '1', QUEUE_FOLDER: 'f' });
    expect(env).toEqual({ PATH: 'p', MY_KEY: 'k', QUEUE_FOLDER: 'f' });
  });
});

describe('acceptance 4: without a watching plugin no reader is started', () => {
  const start = (p: Any, more: Any = {}) => {
    const calls: Any[] = [];
    const r = PP.ensureReader({ ...p, configFile: path.join(p.root, 'queue.config.json'), env: {}, spawn: (...a: Any[]) => (calls.push(a), { on() {}, unref() {} }), ...more });
    return { r, calls };
  };

  it('no hooks, only a direct event, or only a paused plugin: nothing starts; one that watches: one detached start', () => {
    const p = project({ all: ['*'] });
    expect(start(p, { hooks: {} })).toEqual({ r: 'none', calls: [] });
    expect(start(p, { hooks: { 'after.merge': [entry('all')] } })).toEqual({ r: 'none', calls: [] });
    const on = start(p);
    expect(on.r).toBe('started');
    expect(on.calls).toHaveLength(1);
    expect(on.calls[0][2]).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true, cwd: p.root });
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all' });
    const file = path.join(p.folder, 'plugin-events', 'all.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), paused: { reason: 'x' } }));
    expect(start(p)).toEqual({ r: 'none', calls: [] });
  });

  it('a queue command run by a Claude Code hook starts none, a running reader is left alone, and a failed start never throws', () => {
    const p = project({ all: ['*'] });
    expect(start(p, { env: { QUEUE_HOOK: '1' } })).toEqual({ r: 'hook', calls: [] });
    const lock = path.join(p.folder, PP.LOCK_NAME);
    const got = QL.acquire(lock, { waitMs: 0 });
    expect(start(p)).toEqual({ r: 'running', calls: [] });
    QL.release(lock, got.me);
    expect(
      start(p, {
        spawn: () => {
          throw new Error('no process');
        },
      }).r,
    ).toBe('failed');
  });

  it('ends when no plugin watches any more, and when the log has been quiet for 15 minutes', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    expect(await p.look(pump)).toBeNull();
    p.now += PP.QUIET_MS - 20_000;
    p.add(p.row());
    expect(await p.look(pump, 2)).toBeNull();
    p.now += PP.QUIET_MS;
    expect(await p.look(pump)).toBe('quiet');
    p.hooks = {};
    expect(await p.look(pump)).toBe('no plugin watches');
  });
});

describe('a plugin gets no rows from while it was off (review L1, M2)', () => {
  const configFile = (p: Any, text: string) => {
    const file = path.join(p.root, 'queue.config.json');
    fs.writeFileSync(file, text);
    return file;
  };
  const noStart = () => {
    throw new Error('no process in this test');
  };

  it('taken out of the config while the reader runs, and put back', async () => {
    const p = project({ all: ['*'], other: ['*'] });
    const on = p.hooks;
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row());
    await p.look(pump);
    p.hooks = { '*': on['*'].filter((e: Any) => e.plugin !== 'all') };
    await p.look(pump);
    expect(p.state('all')).toBeNull();
    p.add(p.row(), p.row());
    await p.look(pump);
    p.hooks = on;
    await p.look(pump);
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual([1, 4]);
    expect(p.got('other')).toEqual([1, 2, 3, 4]);
  });

  it('taken out during a run: the run ends without saving its position again', async () => {
    const p = project({ all: ['*'], other: ['*'] });
    let release: Any = null;
    p.answer = (w: Any) => (w.name === 'all' && !release ? new Promise((r) => (release = () => r(OK))) : OK);
    const pump = p.pump();
    p.now += 10_000;
    pump.tick();
    p.add(p.row());
    p.now += 10_000;
    pump.tick();
    await new Promise((r) => setImmediate(r));
    const on = p.hooks;
    p.hooks = { '*': on['*'].slice(1) };
    p.now += 10_000;
    pump.tick();
    release();
    await pump.settle();
    expect(p.state('all')).toBeNull();
    p.add(p.row());
    await p.look(pump);
    p.hooks = on;
    await p.look(pump);
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual([1, 3]);
  });

  it('turned off and on between two looks: the reader takes the new start', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row());
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now + 1 });
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual([2]);
  });

  it('no reader runs: the next queue command forgets the position, but never because of a config it cannot read', () => {
    const p = project({ all: ['*'] });
    const start = (hooks: Any, file: string) => PP.ensureReader({ ...p, hooks, configFile: file, env: {}, spawn: noStart });
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all' });
    start({}, configFile(p, '{ broken'));
    expect(p.state('all')).not.toBeNull();
    start({}, configFile(p, JSON.stringify({ hooks: p.hooks })));
    expect(p.state('all')).not.toBeNull();
    expect(start({}, configFile(p, '{}'))).toBe('none');
    expect(p.state('all')).toBeNull();
  });
});

describe('when the reader ends', () => {
  it('after six hours with no run going, and what moved without a batch is saved every 30 seconds and at the end', async () => {
    const p = project({ gates: ['gate.*'] });
    const pump = p.pump();
    await p.look(pump);
    const offset = () => p.state('gates').pos.offset;
    const size = () => fs.statSync(p.log).size;
    p.add(p.row({ event: 'push' }));
    await p.look(pump);
    expect(offset()).toBe(0);
    await p.look(pump, 3);
    expect(offset()).toBe(size());
    p.add(p.row({ event: 'push' }));
    p.now = START + PP.LIFE_MS;
    expect(await p.look(pump)).toBe('old');
    p.add(p.row({ event: 'push' }));
    expect(await p.look(pump)).toBe('old');
    pump.close();
    expect(offset()).toBe(size());
  });

  /** The reader's own process code with a plugin that hangs until it is stopped. */
  const reader = async (p: Any, during: () => void) => {
    const configFile = path.join(p.root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ hooks: p.hooks }));
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all' });
    p.add(p.row());
    const order: string[] = [];
    const runOne = (_w: Any, _b: Any, _via: string, onStop: Any) =>
      new Promise((r) => {
        onStop(() => {
          order.push('run stopped');
          r({ ...OK, exit: null });
        });
        setImmediate(during);
      });
    const why = await PP.readerMain({ root: p.root, folder: p.folder, log: p.log, configFile }, { runOne, lookMs: 5 });
    order.push('reader ended');
    return { why, order };
  };

  it('it lost its lock: the run is stopped first, and its batch is not counted as given or failed', async () => {
    const p = project({ all: ['*'] });
    const r = await reader(p, () => fs.rmSync(path.join(p.folder, PP.LOCK_NAME), { recursive: true, force: true }));
    expect(r).toEqual({ why: 'lost the lock', order: ['run stopped', 'reader ended'] });
    expect(p.state('all')).toMatchObject({ pos: { offset: 0 }, fails: 0 });
  });

  it('the log cannot be read: the run is stopped before the lock is given back', async () => {
    const p = project({ all: ['*'] });
    const r = await reader(p, () => {
      fs.rmSync(p.log, { force: true });
      fs.mkdirSync(p.log, { recursive: true });
    });
    expect(r.why).toMatch(/^stopped: /);
    expect(r.order).toEqual(['run stopped', 'reader ended']);
    expect(PP.readerRuns(p.folder)).toBe(false);
  });

  it('runProgram keeps all of 90 long lines on stderr, as many as a plugin can have at one look', async () => {
    const child: Any = Object.assign(new EventEmitter(), { pid: 4244, stderr: Object.assign(new EventEmitter(), { destroy() {} }), stdin: Object.assign(new EventEmitter(), { end() {} }) });
    const run = PP.runProgram({ argv: ['node', 'x.mjs'], input: '{}', cwd: '.', env: {}, timeoutMs: 60_000, spawn: () => child, kill: () => {} });
    const lines = Array.from({ length: 90 }, (_, i) => `x: ${i} ${'y'.repeat(300)}`);
    child.stderr.emit('data', Buffer.from(`${lines.join('\n')}\n`));
    child.emit('close', 1);
    expect((await run).tail).toEqual(lines);
  });

  it('runProgram ends the whole process tree when it is told to stop, and never after the program ended', async () => {
    const child: Any = Object.assign(new EventEmitter(), { pid: 4243, stderr: Object.assign(new EventEmitter(), { destroy() {} }), stdin: Object.assign(new EventEmitter(), { end() {} }) });
    const killed: number[] = [];
    let stop: Any;
    const run = PP.runProgram({
      argv: ['node', 'x.mjs'],
      input: '{}',
      cwd: '.',
      env: {},
      timeoutMs: 60_000,
      onStop: (fn: Any) => (stop = fn),
      spawn: () => child,
      kill: (pid: number) => {
        killed.push(pid);
        child.emit('close', null);
      },
    });
    stop();
    expect(await run).toMatchObject({ exit: null, timedOut: false });
    stop();
    expect(killed).toEqual([4243]);
  });
});

// PLUGIN-ASK-1. The push itself: pluginPush.test.ts; with the real git: autoPushRun.test.ts.
describe('a push a plugin asked for is part of its run', () => {
  /** A plugin with push-override whose batch asks for a push, looked at until the batch is on its way. The git is a stub. */
  const pushing = async (direct: Any = {}, before: (folder: string) => void = () => {}) => {
    const p = project({ bot: ['*'] });
    before(p.folder);
    p.hooks['*'][0].may = ['push-override'];
    fs.mkdirSync(path.join(p.root, '.git'));
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', remote: 'origin', dataFolder: 'q', hooks: p.hooks }));
    p.answer = () => ({ ...OK, stdout: JSON.stringify({ 'push-override': { branch: 'main' } }) });
    const ok = { ...OK, stdout: '', stderr: '' };
    p.pushRuns = new Promise((begun: Any) => {
      const run = ({ argv }: Any) => (argv[1] === 'push' ? new Promise((r) => ((p.endPush = () => r(ok)), begun())) : Promise.resolve(ok));
      p.direct = { cwd: p.root, env: {}, run, ...direct };
    });
    p.results = () => fs.readFileSync(path.join(p.folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).result);
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row());
    p.now += 10_000;
    pump.tick();
    return { p, pump };
  };

  it('settle() waits for it, and the reader does not end before it is done', async () => {
    const { p, pump } = await pushing();
    let settled = false;
    const wait = pump.settle().then(() => (settled = true));
    await p.pushRuns;
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    p.now += PP.QUIET_MS;
    expect(pump.tick()).toBeNull();
    p.endPush();
    await wait;
    expect(p.results()).toEqual(['power']);
    expect(pump.tick()).toBe('quiet');
  });

  it('the reader stops while it runs: settle() returns when the push has ended, and its row is written', async () => {
    const { p, pump } = await pushing();
    await p.pushRuns;
    const stopped = pump.stop();
    p.endPush();
    await Promise.all([stopped, pump.settle()]);
    expect(p.results()).toEqual(['power']);
  });

  it('the reader stops while it waits for another push: settle() returns, and nothing is pushed', async () => {
    let waits: Any;
    const waiting = new Promise((r) => (waits = r));
    let goOn: Any;
    const { p, pump } = await pushing({ sleep: () => new Promise((r) => ((goOn = r), waits())) }, (folder) => QL.acquire(path.join(folder, '.pushLock'), { waitMs: 0 }));
    await waiting;
    const stopped = pump.stop();
    goOn();
    await Promise.all([stopped, pump.settle()]);
    expect(p.results()).toEqual(['power-failed']);
  });
});

describe('a refusal at each look of a plugin on a timer (JIRA-LINES-REST-1)', () => {
  /** The lines in hooks.log after one failed look for each of these lines. */
  const logged = async (lines: string[]) => {
    const p = project({ jira: ['gate.*'] });
    const dir = path.join(p.root, '.ravenseat', 'hooks', 'jira');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'jira', version: '1.0.0', title: 'jira', run: ['node', 'index.mjs'], events: ['gate.*'], needs: ['poll'], poll: 300 }));
    fs.writeFileSync(p.log, '');
    const pump = p.pump();
    for (const line of lines) {
      p.answer = () => ({ ...FAIL, tail: [`jira: ${line}`] });
      p.now += 5 * 60_000;
      pump.tick();
      await pump.settle();
    }
    expect(p.sent).toHaveLength(lines.length);
    return fs.readFileSync(path.join(p.folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).stderr.replace(/^jira: /, ''));
  };
  /** The real refusal of a held lock. */
  const held = (pid: number, ageMs: number, waitedMs: number) =>
    QL.heldMessage({ folder: '/q', waitedMs, verdict: { holderAlive: true }, state: { ageMs, tokens: [{ owner: { pid, hostname: 'box', started: new Date(START + ageMs).toISOString(), nonce: 'n' } }] } });

  it('one that differs only in a wait time or a process number is logged once', async () => {
    const locks = [held(4242, 12_000, 10_000), held(4242, 312_000, 11_000), held(977, 5_000, 10_000)];
    expect(locks[0]).toMatch(/tried for 10 s.*pid 4242 on box.*for 12 s now/);
    // Longer than hooks.log keeps (300), and as a plugin quotes it (200): the numbers move the end of the line.
    expect(Math.min(...locks.map((l) => l.length))).toBeGreaterThan(300);
    expect(await logged(locks)).toHaveLength(1);
    expect(await logged(locks.map((l) => `ENG-1 failed: ${l.slice(0, 200)}`))).toHaveLength(1);
    const waits = ['30 s', '5 seconds', '1.5 min', '2 minutes', '250ms', '1 hour'].map((t) => `it asks to wait ${t}, then again`);
    expect(await logged(waits)).toEqual([waits[0]]);
  });

  it('one with another issue key, status code or count is logged as new', async () => {
    const lines = ['ENG-1 was refused: HTTP 500', 'ENG-2 was refused: HTTP 500', 'ENG-2 was refused: HTTP 503', '3 issues wait', '4 issues wait', 'ENG-3 s was refused', 'ENG-4 s was refused'];
    expect(await logged(lines)).toEqual(lines);
    const lock = held(4242, 12_000, 10_000);
    expect(await logged([`ENG-1: ${lock}`, `ENG-2: ${lock}`, `ENG-2: HTTP 500 ${lock}`, `ENG-2: HTTP 503 ${lock}`])).toHaveLength(4);
    const long = 'x '.repeat(110); // without a part that changes a long line counts whole
    expect(await logged([`${long}HTTP 500`, `${long}HTTP 503`])).toHaveLength(2);
  });
});

describe('failure paths', () => {
  it('five failed batches in a row pause only that plugin, with the reason in the list', async () => {
    const p = project({ bad: ['*'], good: ['*'] });
    p.answer = (w: Any) => (w.name === 'bad' ? FAIL : OK);
    const pump = p.pump();
    await p.look(pump);
    for (let i = 1; i <= 5; i++) {
      expect(p.state('bad').paused, `before batch ${i}`).toBeNull();
      p.add(p.row());
      await p.look(pump, 4);
    }
    expect(p.state('bad').paused.reason).toBe('5 batches in a row failed, the last one: exit 1, Error: no answer from the server');
    // Three tries each, with the same event, and what it did not get is counted.
    expect(p.got('bad')).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5]);
    expect(p.sent.filter((s: Any) => s.to === 'bad').at(-1).batch.dropped).toBe(4);
    const rows = fs.readFileSync(path.join(p.folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ event: 'events', hook: 'bad', result: 'crashed', exit: 1, skipped: 1 });
    p.add(p.row());
    await p.look(pump, 3);
    expect(p.got('bad')).toHaveLength(15);
    expect(p.got('good')).toEqual(upTo(6));
    expect(p.state('good').paused).toBeNull();
    const notice = HC.noticeLines({ name: 'bad', unknownNeeds: [], laterEvents: [], wants: [], missingEnv: [], events: ['*'], paused: p.state('bad').paused.reason });
    expect(notice).toEqual(['Paused, gets no events: 5 batches in a row failed, the last one: exit 1, Error: no answer from the server. Start it again with: ravenseat plugins enable bad']);
    // Turned on again: from now, in the reader that already runs.
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'bad', now: p.now });
    p.answer = () => OK;
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('bad').slice(15)).toEqual([7]);
  });

  it('the commands a plugin returns are started once, after a good batch, with the power queue only (PLUGIN-ACT-1)', async () => {
    const p = project({ one: ['*'], two: ['gate.*'] });
    p.hooks['*'][0].may = ['queue'];
    const started: Any[] = [];
    p.start = (job: Any, o: Any) => (started.push({ ...job, via: o.env.RAVENSEAT_PLUGIN_CHAIN }), true);
    const pump = p.pump();
    await p.look(pump);
    p.answer = (w: Any) => ({ ...OK, stdout: JSON.stringify({ actions: [['approve', w.name]] }) });
    p.add(p.row({ via: ['three'] }));
    await p.look(pump, 2);
    expect(started).toEqual([{ name: 'one', event: 'events', actions: [['approve', 'one']], root: p.root, folder: p.folder, via: 'three' }]);
    // Neither a failed batch nor one of a plugin that was turned off during its run.
    p.add(p.row());
    p.answer = (w: Any) => ({ ...FAIL, stdout: JSON.stringify({ actions: [['approve', w.name]] }) });
    await p.look(pump, 6);
    p.answer = (w: Any) => ((p.hooks = {}), PP.dropState(p.folder, w.name), PP.startFromNow({ folder: p.folder, log: p.log, name: w.name, now: p.now + 1 }), { ...OK, stdout: '{"actions":[["show"]]}' });
    p.add(p.row());
    await p.look(pump, 1);
    expect(started).toHaveLength(1);
    const rows = fs.readFileSync(path.join(p.folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.filter((r) => r.result === 'power-refused')).toMatchObject([{ hook: 'two', power: 'queue' }]);
  });

  it('an answer that is broken, or cut because it is too large, starts nothing and is named in hooks.log', async () => {
    const p = project({ one: ['*'] });
    p.hooks['*'][0].may = ['queue'];
    const started: Any[] = [];
    p.start = (job: Any) => (started.push(job), true);
    const pump = p.pump();
    await p.look(pump);
    // The run keeps one byte more than an answer may have, so a whole answer that is too large is seen as one.
    let keep = 0;
    await PP.runBatch({ name: 'one', cmd: ['node'], timeoutSec: 5 }, {}, '', { root: p.root, env: {}, run: async (o: Any) => ((keep = o.keepOut), OK) });
    expect(keep).toBe(UH.ANSWER_MAX_BYTES + 1);
    const large = JSON.stringify({ actions: [['approve', 'A-1']], note: 'x'.repeat(UH.ANSWER_MAX_BYTES) });
    const answers = ['{"actions":[["approve","A-1"]]', large.slice(0, keep), 'done, 3 sent\n'];
    for (const stdout of answers) {
      p.answer = () => ({ ...OK, stdout });
      p.add(p.row());
      await p.look(pump, 2);
    }
    expect(started).toEqual([]);
    const rows = fs.readFileSync(path.join(p.folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toEqual([1, 2].map(() => expect.objectContaining({ event: 'events', hook: 'one', result: 'junk-output' }))); // plain text is no answer
  });

  it('a plugin that the limit on commands paused gets no events, alone starts no reader, and starts from now when it is turned on', async () => {
    const p = project({ all: ['*'], other: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    fs.writeFileSync(path.join(p.folder, 'plugin-events', 'all.paused'), JSON.stringify({ at: null, reason: 'more than 60 commands in a minute' }));
    p.add(p.row());
    await p.look(pump, 2);
    expect([p.got('all'), p.got('other')]).toEqual([[], [1]]);
    expect(PP.ensureReader({ root: p.root, folder: p.folder, log: p.log, configFile: 'none', hooks: { '*': [entry('all')] }, env: {}, spawn: () => expect.unreachable() })).toBe('none');
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now });
    fs.rmSync(path.join(p.folder, 'plugin-events', 'all.paused'));
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual([2]);
  });

  it('a batch that works in between starts the count again', async () => {
    const p = project({ bad: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    for (let i = 1; i <= 9; i++) {
      p.answer = () => (i === 5 ? OK : FAIL);
      p.add(p.row());
      await p.look(pump, 4);
    }
    expect(p.state('bad')).toMatchObject({ paused: null, fails: 4 });
  });

  it('a killed reader: the next one goes on from the saved position', async () => {
    const p = project({ all: ['*'] });
    const first = p.pump();
    await p.look(first);
    p.add(...upTo(250).map(() => p.row()));
    // Killed while the second batch runs: nothing is saved for it.
    await p.look(first);
    p.answer = () => new Promise(() => {});
    p.now += 10_000;
    first.tick();
    await new Promise((r) => setImmediate(r));
    expect(p.got('all')).toEqual(upTo(250));
    p.sent = [];
    p.answer = () => OK;
    p.add(p.row());
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual(upTo(251, 201));
  });

  it('the log is archived, twice for one month: every row once', async () => {
    const p = project({ all: ['*'] });
    p.add(p.row());
    const pump = p.pump();
    await p.look(pump);
    p.add(p.row(), p.row());
    fs.renameSync(p.log, TLA.archiveName(p.log, '2026-12'));
    p.add(p.row());
    fs.renameSync(p.log, TLA.archiveName(p.log, '2026-12', 2));
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual([2, 3, 4, 5]);
    // Also for a reader that starts after the move.
    p.add(p.row());
    fs.renameSync(p.log, TLA.archiveName(p.log, '2026-12', 3));
    p.add(p.row());
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('the log is cut at the front, emptied or cut at the end: no row twice, and the new ones come', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.add(...upTo(6).map(() => p.row()));
    await p.look(pump);
    const lines = () => fs.readFileSync(p.log, 'utf8').split('\n').filter(Boolean);
    const put = (l: string[]) => fs.writeFileSync(p.log, l.map((x) => `${x}\n`).join(''));
    p.add(p.row());
    put(lines().slice(3)); // cut at the front with a new row at the end
    await p.look(pump, 2);
    expect(p.got('all')).toEqual(upTo(7));
    put(lines().slice(0, 2)); // the last rows are gone
    p.add(p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual(upTo(8));
    put([]);
    await p.look(pump);
    p.add(p.row(), p.row());
    await p.look(pump, 2);
    expect(p.got('all')).toEqual(upTo(10));
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual(upTo(10));
  });

  it('a project without a log yet: everything written after the plugin was turned on is sent', async () => {
    const p = project({ all: ['*'] });
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now });
    p.add(p.row(), p.row());
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual([1, 2]);
  });

  it('a script that is not a file in the project is refused and never run', async () => {
    const p = project({ all: ['*'] });
    const { watchers } = UH.readWatchers({ hooks: p.hooks });
    const r = await PP.runBatch(watchers[0], {}, '', { root: p.root, run: () => { throw new Error('ran'); } });
    expect(r.refused).toMatch(/is not a file inside the project root/);
  });

  it('two commands start the reader at once: the second gets no lock, sends nothing and leaves the first one its lock', async () => {
    const p = project({ all: ['*'] });
    const lock = path.join(p.folder, PP.LOCK_NAME);
    const first = QL.acquire(lock, { waitMs: 0 });
    expect(await PP.readerMain({ root: p.root, folder: p.folder, log: p.log, configFile: path.join(p.root, 'none.json') })).toBe('another reader runs');
    expect(QL.isHeld(lock, first.me)).toBe(true);
    expect(p.state('all')).toBeNull();
    QL.release(lock, first.me);
  });

  it('a plugin that hangs is ended with its whole process tree at the time limit', async () => {
    const child: Any = Object.assign(new EventEmitter(), { pid: 4242, stderr: Object.assign(new EventEmitter(), { destroy() {} }), stdin: Object.assign(new EventEmitter(), { end() {} }) });
    const killed: number[] = [];
    const kill = (pid: number) => {
      killed.push(pid);
      child.emit('close', null);
    };
    const r = await PP.runProgram({ argv: ['node', 'x.mjs'], input: '{}', cwd: '.', env: {}, timeoutMs: 20, spawn: () => child, kill });
    expect(r).toMatchObject({ exit: null, timedOut: true, refused: null });
    expect(killed).toEqual([4242]);
  });
});

