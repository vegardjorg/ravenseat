// =============================================================
// pluginPoll.test.ts: a plugin with `poll` in its file is run on a timer, also when the queue is quiet (lib/pluginPump.js,
// PLUGIN-POLL-1).
//
// Locks: (1) an answer after 20 quiet minutes is picked up; (2) without `poll` the reader ends after 15 quiet minutes and the
// state is as before; (3) the cursor is kept over a restart and no answer is used twice; (4) a failing look pauses nobody, waits
// at most 5 minutes and gives one log line down and one back; (5) off ends it at the next look, and there is one reader; (6) sleep,
// a hung look and a damaged state file; (7) what the board says; (8) each new line of a look is logged once.
// Unit level: temp folders, the test's own clock and a stub for the plugin's run; no process.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PP = require(`${LIB}/pluginPump.js`);
const IB = require(`${LIB}/pluginInbox.js`);
const UH = require(`${LIB}/userHooks.js`);
const BOARD = require('../../../../plugin/scripts/orchestrator/queue-board/board/hooks.js');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-24T10:00:00.000Z');
const MIN = 60_000;
const OK = { exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null, stdout: '' };
const DOWN = { ...OK, exit: 1, tail: ['Error: no answer from the server'] };
const says = (answer: Any) => ({ ...OK, stdout: JSON.stringify(answer) });

/** A project with plugin folders (name -> its `poll` and `may`), a clock, and a stub that records each run. */
function project(plugins: Record<string, { poll?: number; may?: string[] }>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-poll-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const log = path.join(folder, 'times.jsonl');
  fs.writeFileSync(log, '');
  const list = Object.entries(plugins).map(([name, { poll, may }]) => {
    const dir = path.join(root, '.ravenseat', 'hooks', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name, version: '1.0.0', title: name, run: ['node', 'index.mjs'], events: ['gate.*'], needs: ['poll'], ...(poll ? { poll } : {}) }));
    return { plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`], timeoutSec: 5, required: false, ...(may ? { may } : {}) };
  });
  const configFile = path.join(root, 'queue.config.json');
  const p: Any = { root, folder, log, configFile, hooks: { 'gate.*': list }, now: START, runs: [], started: [], answer: () => OK };
  fs.writeFileSync(configFile, JSON.stringify({ hooks: p.hooks }));
  p.pump = (more: Any = {}) =>
    PP.makePump({
      root, folder, log,
      hooks: () => p.hooks,
      now: () => p.now,
      start: (job: Any) => p.started.push(job.actions),
      runOne: async (w: Any, batch: Any) => {
        p.runs.push({ to: w.name, at: p.now, n: batch.events.length, batch });
        return p.answer(w, batch);
      },
      ...more,
    });
  /** Looks every 2 seconds for `ms`, as the reader does; the first reason to end stops it. */
  p.look = async (pump: Any, ms: number) => {
    for (const end = p.now + ms; p.now < end; ) {
      p.now += PP.LOOK_MS;
      const why = pump.tick();
      await pump.settle();
      if (why !== null) return why;
    }
    return null;
  };
  p.gate = () => fs.appendFileSync(log, `${JSON.stringify({ time: new Date(p.now).toISOString(), event: 'gate', n: p.now })}\n`);
  p.of = (name: string) => p.runs.filter((r: Any) => r.to === name);
  p.gaps = (name: string) => p.of(name).slice(1).map((r: Any, i: number) => r.at - p.of(name)[i].at);
  p.state = (name: string) => path.join(folder, PP.STATE_DIR, `${name}.json`);
  p.rows = () => (fs.existsSync(path.join(folder, UH.LOG_FILE)) ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  /** A service with a list of answers: the plugin gives those after its cursor; without one it starts at the end. */
  p.service = (answers: string[]) => (w: Any, batch: Any) => {
    const from = batch.poll.cursor ?? answers.length;
    const fresh = answers.slice(from);
    return says({ cursor: answers.length, ...(fresh.length ? { actions: fresh.map((a) => ['resolve', a]) } : {}) });
  };
  return p;
}

describe('acceptance 1: an answer that comes after 20 quiet minutes is picked up', () => {
  it('the reader goes on, and the plugin is run on its timer with its cursor', async () => {
    const p = project({ chat: { poll: 10, may: ['queue'] } });
    const answers = ['Q-0'];
    p.answer = p.service(answers);
    const pump = p.pump();
    expect(await p.look(pump, 20 * MIN)).toBeNull();
    expect(p.started).toEqual([]); // Q-0 is from before it was turned on
    expect(new Set(p.gaps('chat'))).toEqual(new Set([10_000]));
    expect(p.runs[0].batch).toMatchObject({ schema: 'ravenseat.events.v1', plugin: 'chat', events: [], poll: { cursor: null } });
    answers.push('Q-1');
    expect(await p.look(pump, 30_000)).toBeNull();
    expect(p.started).toEqual([[['resolve', 'Q-1']]]);
  });

  it('a steady stream of events does not take the place of the looks, nor the looks that of the events', async () => {
    const p = project({ chat: { poll: 5 } });
    const pump = p.pump();
    await p.look(pump, 4_000);
    p.runs.length = 0;
    for (let i = 0; i < 60; i += 1) {
      p.gate();
      await p.look(pump, PP.LOOK_MS);
    }
    expect(p.runs.filter((r: Any) => r.n === 0).length).toBeGreaterThanOrEqual(15);
    expect(p.runs.reduce((n: number, r: Any) => n + r.n, 0)).toBeGreaterThanOrEqual(55);
  });

  it.each([4_500, 6_000, 25_000])('looks that take %i ms at poll 5 (long polling) and a steady stream of events take turns', async (takes) => {
    const p = project({ chat: { poll: 5 } });
    let going: { until: number; end: (r: Any) => void } | null = null;
    // A look ends when the clock has moved on by `takes`; a batch with events ends at once.
    const pump = p.pump({
      runOne: (_w: Any, batch: Any) => {
        p.runs.push({ to: 'chat', at: p.now, n: batch.events.length });
        return batch.events.length ? Promise.resolve(OK) : new Promise((end) => (going = { until: p.now + takes, end }));
      },
    });
    const written: number[] = [];
    for (let i = 0; i < 150; i += 1) {
      p.now += PP.LOOK_MS;
      if (i > 0) written.push((p.gate(), p.now));
      if (going && p.now >= going.until) going.end(OK);
      await new Promise((r) => setImmediate(r));
      pump.tick();
      await new Promise((r) => setImmediate(r));
    }
    const given = p.runs.flatMap((r: Any) => Array(r.n).fill(r.at));
    const waits = given.map((at: number, i: number) => at - written[i]);
    expect(given.length).toBeGreaterThan(100);
    expect(Math.max(...waits), 'an event waits for one look, not for the next ones').toBeLessThanOrEqual(takes + PP.BATCH_MS + 2 * PP.LOOK_MS);
    const kinds = p.runs.map((r: Any) => (r.n ? 'events' : 'look'));
    expect(kinds.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => (i % 2 ? 'events' : 'look')));
  });
});

describe('acceptance 2: a plugin without poll behaves as today', () => {
  it('it is not run, its state is as before, and the reader ends after 15 quiet minutes', async () => {
    const p = project({ plain: {} });
    const pump = p.pump();
    expect(await p.look(pump, 20 * MIN)).toBe('quiet');
    expect(p.now - START).toBeGreaterThanOrEqual(PP.QUIET_MS);
    expect(p.now - START).toBeLessThan(PP.QUIET_MS + 10_000);
    expect(p.runs).toEqual([]);
    expect(Object.keys(JSON.parse(fs.readFileSync(p.state('plain'), 'utf8')))).toEqual(['from', 'pos', 'fails', 'skipped', 'paused']);
  });

  it('its batch has no poll, and a cursor it prints is left alone', async () => {
    const p = project({ plain: {} });
    p.answer = () => says({ cursor: 3 });
    const pump = p.pump();
    await p.look(pump, 4_000);
    p.gate();
    await p.look(pump, 10_000);
    expect(p.runs).toHaveLength(1);
    expect(p.runs[0].batch).not.toHaveProperty('poll');
    expect(JSON.parse(fs.readFileSync(p.state('plain'), 'utf8'))).not.toHaveProperty('poll');
  });
});

describe('acceptance 3: after a restart it goes on from its saved place', () => {
  it('what came between two readers is used, and nothing is used twice', async () => {
    const p = project({ chat: { poll: 5, may: ['queue'] } });
    const answers: string[] = [];
    p.answer = p.service(answers);
    await p.look(p.pump(), 10_000);
    answers.push('Q-1');
    await p.look(p.pump(), 10_000); // no close(): the one before was killed
    answers.push('Q-2');
    p.runs.length = 0;
    await p.look(p.pump(), 30_000);
    expect(p.runs[0].batch.poll).toEqual({ cursor: 1 });
    expect(p.started).toEqual([[['resolve', 'Q-1']], [['resolve', 'Q-2']]]);
  });

  it('an answer whose cursor cannot be saved is not used, and is used once when it can', async () => {
    const p = project({ chat: { poll: 5, may: ['queue'] } });
    const answers: string[] = [];
    p.answer = p.service(answers);
    const pump = p.pump();
    await p.look(pump, 10_000);
    const dir = path.dirname(p.state('chat'));
    fs.renameSync(dir, `${dir}-away`);
    fs.writeFileSync(dir, ''); // a file where the folder was: every save fails
    answers.push('Q-1');
    await p.look(pump, 10_000);
    expect(p.started).toEqual([]);
    expect(p.rows().at(-1).reason).toMatch(/could not be saved/);
    fs.rmSync(dir);
    fs.renameSync(`${dir}-away`, dir);
    await p.look(pump, MIN);
    expect(p.started).toEqual([[['resolve', 'Q-1']]]);
  });

  it('with owner-answer the cursor stays with the pairing, and the state has none', async () => {
    const p = project({ chat: { poll: 5, may: ['owner-answer'] } });
    p.answer = () => says({ inbox: [], cursor: 7 });
    await p.look(p.pump(), 10_000);
    p.runs.length = 0;
    await p.look(p.pump(), 4_000);
    expect(p.runs[0].batch).toMatchObject({ inbox: { paired: false, cursor: 7 } });
    expect(p.runs[0].batch).not.toHaveProperty('poll');
    expect(JSON.parse(fs.readFileSync(p.state('chat'), 'utf8')).poll.cursor).toBeNull();
  });
});

describe('acceptance 4: a failing look', () => {
  it('pauses nobody, waits at most 5 minutes, and gives one line down and one back', async () => {
    const p = project({ bad: { poll: 5 }, good: { poll: 5 } });
    let answer: Any = DOWN;
    p.answer = (w: Any) => (w.name === 'bad' ? answer : OK);
    let pump = p.pump();
    expect(await p.look(pump, 60 * MIN)).toBeNull();
    const gaps = p.gaps('bad');
    expect(gaps.slice(0, 5)).toEqual([10_000, 20_000, 40_000, 80_000, 160_000]);
    expect(Math.max(...gaps)).toBe(5 * MIN);
    expect(new Set(p.gaps('good'))).toEqual(new Set([6_000]));
    expect([PP.pausedBy(p.folder, 'bad'), PP.pausedBy(p.folder, 'good')]).toEqual([null, null]);
    pump.close();
    pump = p.pump(); // another reader takes over while it is down: no second line
    await p.look(pump, 10 * MIN);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ event: 'events', hook: 'bad', result: 'crashed', stderr: 'Error: no answer from the server' });
    answer = OK;
    await p.look(pump, 10 * MIN);
    expect(p.rows()).toHaveLength(2);
    expect(p.rows()[1]).toMatchObject({ hook: 'bad', result: 'ok', note: expect.stringMatching(/answers again/) });
    expect(p.gaps('bad').at(-1)).toBe(6_000);
  });

  it('a look less often than every 5 minutes is tried again after 5 when it fails', async () => {
    const p = project({ slow: { poll: 3600 } });
    p.answer = () => DOWN;
    await p.look(p.pump(), 20 * MIN);
    expect(new Set(p.gaps('slow'))).toEqual(new Set([5 * MIN]));
  });

  it('an answer that is broken, or a cursor that is wrong, counts as one; events that get through do not end it', async () => {
    for (const stdout of ['{"cursor":', '{"cursor":{"a":1}}', JSON.stringify({ cursor: 'x'.repeat(600) })]) {
      const p = project({ chat: { poll: 5 } });
      p.answer = (_w: Any, batch: Any) => (batch.events.length ? OK : { ...OK, stdout });
      const pump = p.pump();
      await p.look(pump, 5 * MIN);
      p.gate();
      await p.look(pump, 5 * MIN);
      expect(p.runs.some((r: Any) => r.n === 1)).toBe(true);
      expect(p.rows(), stdout.slice(0, 20)).toHaveLength(1);
      expect(p.runs.length).toBeLessThan(12);
    }
  });
});

describe('which lines of a failing look are logged', () => {
  const failing = (...tail: string[]) => ({ ...OK, exit: 1, tail });
  /** What the log says after these answers, one look each. */
  const logged = async (answers: Any[], may?: string[]) => {
    const p = project({ chat: { poll: 300, ...(may ? { may } : {}) } });
    const pump = p.pump();
    for (const a of answers) {
      p.answer = () => a;
      p.now += 5 * MIN;
      pump.tick();
      await pump.settle();
    }
    expect(p.runs).toHaveLength(answers.length);
    return p.rows().map((r: Any) => r.stderr ?? r.note ?? r.result);
  };

  it('each line of the plugin that the look before did not have, once', async () => {
    const [a, b, c] = ['chat: a', 'chat: b', 'chat: c'];
    expect(await logged([failing(a, b, b), failing(b, c), failing(c), failing(c)])).toEqual([a, b, c]);
  });

  it('after a look that worked the same line is logged again', async () => {
    expect(await logged([failing('chat: a'), OK, failing('chat: a')])).toEqual(['chat: a', '"the service answers again"', 'chat: a']);
  });

  it('a look that worked: each line that starts with the name of the plugin, and not again while the looks after it have it too', async () => {
    const said = (...tail: string[]) => ({ ...OK, tail });
    expect(await logged([said('chat: a', 'chat: a', '(node:12) Warning: old'), said('chat: a', 'chat: b'), OK, said('chat: a')])).toEqual(['"chat: a"', '"chat: b"', '"chat: a"']);
    expect(await logged([failing('chat: a'), said('chat: b')])).toEqual(['chat: a', '"the service answers again"', '"chat: b"']);
    expect(await logged([said('chat: a')], ['owner-answer'])).toEqual([]);
  });

  it('a stack gives its first line only, and a warning of Node gives none beside the lines of the plugin', async () => {
    expect(await logged([failing('Error: boom', '    at x (y.mjs:1:1)', 'Node.js v22')])).toEqual(['Error: boom']);
    expect(await logged([failing('(node:12) Warning: old', 'chat: a', 'TypeError: boom', '    at x')])).toEqual(['chat: a', 'TypeError: boom']);
  });

  it('another cause gives a row, also a time limit; the same cause with another time in it gives none', async () => {
    const hung = { ...OK, exit: null, timedOut: true };
    expect(await logged([DOWN, hung, hung, failing('Error: refused')])).toEqual([DOWN.tail[0], 'timeout', 'Error: refused']);
    expect(await logged([failing('chat: wait to 2026-12-24T10:00:00.000Z'), failing('chat: wait to 2026-12-24T10:05:00.000Z')])).toHaveLength(1);
  });

  it('a plugin that takes messages from a chat is logged as before: the first failure of a row only', async () => {
    expect(await logged([failing('chat: a'), failing('chat: b'), failing('chat: a')], ['owner-answer'])).toEqual(['chat: a']);
  });

  it('a secret in a line is taken out before the line is cut', async () => {
    const key = ['sk', 'ant', 'api03', 'f4K3'.repeat(24)].join('-');
    const [line] = await logged([failing(`chat: ${'x '.repeat(140)}${key}`)]);
    expect(line.length).toBeLessThanOrEqual(UH.NOTE_MAX);
    expect(line).not.toContain('sk-ant');
  });
});

describe('acceptance 5: turned off, and one reader', () => {
  it('the looks end at the next look, and the others go on', async () => {
    const p = project({ chat: { poll: 5 }, other: { poll: 5 } });
    const pump = p.pump();
    await p.look(pump, 10_000);
    p.hooks = { 'gate.*': p.hooks['gate.*'].filter((e: Any) => e.plugin === 'other') };
    p.runs.length = 0;
    expect(await p.look(pump, MIN)).toBeNull();
    expect(p.of('chat')).toEqual([]);
    expect(p.of('other').length).toBeGreaterThan(5);
    expect(fs.existsSync(p.state('chat'))).toBe(false);
    p.hooks = {};
    p.runs.length = 0;
    p.now += PP.LOOK_MS;
    expect(pump.tick()).toBe('no plugin watches');
    expect(p.runs).toEqual([]);
  });

  /** One reader that is old at its second look. */
  const reader = (p: Any, spawned: Any[]) => {
    const began = Date.now();
    let asked = 0;
    const spawn = (_cmd: string, args: string[]) => (spawned.push({ args, free: !PP.readerRuns(p.folder) }), { on() {}, unref() {} });
    return PP.readerMain({ root: p.root, folder: p.folder, log: p.log, configFile: p.configFile }, { runOne: async () => OK, lookMs: 5, now: () => (asked++ ? began + PP.LIFE_MS : began), spawn });
  };

  it('of three readers one works, and at its age limit it alone starts one after it, once its lock is free', async () => {
    const p = project({ chat: { poll: 5 } });
    const spawned: Any[] = [];
    const why = await Promise.all([reader(p, spawned), reader(p, spawned), reader(p, spawned)]);
    expect(why.sort()).toEqual(['another reader runs', 'another reader runs', 'old']);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].free).toBe(true);
  });

  it('while a reader runs, no command starts another', () => {
    const p = project({ chat: { poll: 5 } });
    const QL = require(`${LIB}/queueLock.js`);
    const lock = path.join(p.folder, PP.LOCK_NAME);
    const got = QL.acquire(lock, { waitMs: 0, meta: { command: 'plugin events' } });
    const spawn = () => {
      throw new Error('a second reader');
    };
    expect(PP.ensureReader({ ...p, env: {}, spawn })).toBe('running');
    QL.release(lock, got.me);
  });
});

describe('the failure paths', () => {
  it('after a sleep it looks once, not once for each missed turn', async () => {
    const p = project({ chat: { poll: 5 } });
    const pump = p.pump();
    await p.look(pump, 10_000);
    p.runs.length = 0;
    p.now += 3 * 60 * MIN;
    pump.tick();
    await pump.settle();
    pump.tick();
    await pump.settle();
    expect(p.runs).toHaveLength(1);
  });

  it('after a sleep past its age limit the old reader does not look; the next one does', async () => {
    const p = project({ chat: { poll: 5 } });
    const pump = p.pump();
    await p.look(pump, 10_000);
    p.runs.length = 0;
    p.now += 8 * 60 * MIN;
    expect([pump.tick(), pump.heard()]).toEqual(['old', true]);
    expect(p.runs).toEqual([]);
    await p.look(p.pump(), PP.LOOK_MS);
    expect(p.runs).toHaveLength(1);
  });

  it('a look that hangs is ended at its time limit, and the others go on', async () => {
    const p = project({ hung: { poll: 5 }, good: { poll: 5 } });
    const killed: number[] = [];
    const child: Any = new EventEmitter();
    const pipe = () => Object.assign(new EventEmitter(), { end() {}, destroy() {} });
    Object.assign(child, { pid: 4242, stdin: pipe(), stdout: pipe(), stderr: pipe() });
    const kill = (pid: number) => (killed.push(pid), child.emit('close', null));
    const program = (o: Any) => (expect(o.timeoutMs).toBe(5_000), PP.runProgram({ ...o, timeoutMs: 1_500, spawn: () => child, kill })); // real time: longer than the six looks take on a busy machine
    const pump = p.pump({
      runOne: (w: Any, batch: Any, via: string, onStop: Any) => {
        p.runs.push({ to: w.name, at: p.now });
        return w.name === 'hung' ? PP.runBatch(w, batch, via, { root: p.root, env: {}, run: program, onStop }) : Promise.resolve(OK);
      },
    });
    for (let i = 0; i < 6; i += 1) {
      p.now += 6_000;
      pump.tick();
      await new Promise((r) => setImmediate(r));
    }
    expect([p.of('hung').length, p.of('good').length]).toEqual([1, 6]);
    await pump.settle();
    expect(killed).toEqual([4242]);
    expect(p.rows()).toMatchObject([{ hook: 'hung', result: 'timeout' }]);
    expect(PP.pausedBy(p.folder, 'hung')).toBeNull();
  });

  it.each([
    ['the whole file', () => '{"from":1,"pos'],
    ['only the cursor', (text: string) => JSON.stringify({ ...JSON.parse(text), poll: { cursor: { x: 1 } } })],
    ['only the part of the timer', (text: string) => JSON.stringify({ ...JSON.parse(text), poll: 'x' })],
  ])('a damaged state file, %s: it starts from now, with one log line, and no old answer is used', async (_what, damage) => {
    const p = project({ chat: { poll: 5, may: ['queue'] } });
    const answers: string[] = [];
    p.answer = p.service(answers);
    await p.look(p.pump(), 10_000);
    fs.writeFileSync(p.state('chat'), damage(fs.readFileSync(p.state('chat'), 'utf8')));
    answers.push('Q-old');
    p.runs.length = 0;
    const pump = p.pump();
    await p.look(pump, MIN);
    expect(p.runs[0].batch.poll).toEqual({ cursor: null });
    expect(p.started).toEqual([]);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ event: 'poll', hook: 'chat', result: 'place-lost' });
    answers.push('Q-new');
    await p.look(pump, 10_000);
    expect(p.started).toEqual([[['resolve', 'Q-new']]]);
  });

  it('a damaged pairing file: it is not run, one log line says so, and it goes on after the next pair', async () => {
    const p = project({ chat: { poll: 5, may: ['owner-answer'] } });
    fs.writeFileSync(path.join(p.folder, 'plugin-inbox.json'), '{');
    const pump = p.pump();
    await p.look(pump, 20 * MIN);
    expect(p.runs).toEqual([]);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0].reason).toMatch(/plugins pair chat/);
    expect(IB.pair(p.folder, 'chat', { now: p.now }).ok).toBe(true);
    await p.look(pump, 6 * MIN);
    expect(p.runs[0].batch.inbox).toEqual({ paired: false, cursor: null, replies: [] });
  });

  it('a manifest that cannot be read for a moment does not end the looks', async () => {
    const p = project({ chat: { poll: 5 } });
    const file = path.join(p.root, '.ravenseat', 'hooks', 'chat', 'ravenseat-plugin.json');
    const text = fs.readFileSync(file, 'utf8');
    const pump = p.pump();
    await p.look(pump, 10_000);
    fs.writeFileSync(file, '{');
    expect(await p.look(pump, 20 * MIN)).toBeNull();
    fs.writeFileSync(file, text.replace('"poll":5', '"x":5'));
    expect(await p.look(pump, 20 * MIN)).toBe('quiet'); // the new version has no timer
  });

  it('a folder that was deleted by hand ends the timer, but not when it is gone at one reading only (an update)', async () => {
    const p = project({ chat: { poll: 5 } });
    const dir = path.join(p.root, '.ravenseat', 'hooks', 'chat');
    const pump = p.pump();
    await p.look(pump, 10_000);
    fs.renameSync(dir, `${dir}-away`);
    await p.look(pump, 32_000);
    fs.renameSync(`${dir}-away`, dir);
    p.runs.length = 0;
    expect(await p.look(pump, 20 * MIN)).toBeNull();
    expect(new Set(p.gaps('chat'))).toEqual(new Set([6_000]));
    fs.rmSync(dir, { recursive: true });
    expect(await p.look(pump, 20 * MIN)).toBe('quiet');
  });
});

describe('what the board says', () => {
  const time = (ms: number) => new Date(ms).toISOString();
  const listed = (p: Any) => pluginsList({ root: p.root, configFile: p.configFile, folder: p.folder, env: {} }).installed as Any[];

  it('when a plugin on a timer last looked, and since when its service does not answer', async () => {
    const p = project({ chat: { poll: 10 }, plain: {} });
    const row = () => listed(p).find((x) => x.name === 'chat');
    expect(row().polling).toEqual({ at: null, downSince: null });
    const pump = p.pump();
    await p.look(pump, MIN);
    pump.close();
    expect(row()).toMatchObject({ poll: 10, polling: { at: time(p.runs.at(-1).at), downSince: null } });
    p.answer = () => DOWN;
    const from = p.runs.length;
    await p.look(pump, 5 * MIN);
    pump.close();
    expect(row().polling).toEqual({ at: time(p.runs.at(-1).at), downSince: time(p.runs[from].at) });
    expect(listed(p).find((x) => x.name === 'plain').polling).toBeNull();
    fs.writeFileSync(p.configFile, '{}');
    expect(row().polling).toBeNull(); // off
  });

  it('a damaged time in the state file counts as none, and the list still opens', () => {
    const p = project({ chat: { poll: 10 } });
    fs.mkdirSync(path.dirname(p.state('chat')), { recursive: true });
    const pos = { head: null, offset: 0, len: 0, sha: null, at: START };
    fs.writeFileSync(p.state('chat'), JSON.stringify({ from: START, pos, fails: 0, skipped: 0, paused: null, poll: { cursor: 4, at: 1e20, downAt: -1e20, fails: 0 } }));
    expect(PP.readState(p.folder, 'chat').poll).toEqual({ cursor: 4, at: null, downAt: null, fails: 0 });
    expect(listed(p)[0].polling).toEqual({ at: null, downSince: null });
  });

  it('in words', () => {
    const show = (iso: string) => iso.slice(11, 16);
    const [at, downSince] = [time(START), time(START - MIN)];
    expect(BOARD.pollText(null, show)).toBeNull();
    expect(BOARD.pollText({ at: null, downSince: null }, show)).toBe('Timer: it has not looked yet.');
    expect(BOARD.pollText({ at, downSince: null }, show)).toBe('Timer: last looked at 10:00. The service answers.');
    expect(BOARD.pollText({ at, downSince }, show)).toBe('Timer: last looked at 10:00. The service has not answered since 09:59. It is tried again, at most 5 minutes apart.');
  });
});
