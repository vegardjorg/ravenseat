// =============================================================
// pluginDecide.test.ts: a plugin decides the task order or the number of tracks (lib/pluginDecide.js, PLUGIN-DECIDE-1).
//
// Locks: (1) the stored order is the one selectNext, the board's next tasks and the forecast give; (2) without a plugin
// nothing is asked and the choice is as before; (3) blockers, file conflicts and the memory guard hold whatever a plugin
// answers; (4) the failure paths: slow, crashed, wrong shape, three time-outs in a row, unknown and missing tasks, two
// plugins on one point; (5) the review limit is the user's own; (6) an answer counts only while its plugin is picked, on and
// not paused. Unit level: temp folders and a stubbed run, no child process. The real fill: queueAttempt.test.ts.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const PD = require(path.join(LIB, 'pluginDecide.js'));
const PA = require(path.join(LIB, 'pluginActions.js'));
const L = require(path.join(LIB, 'queueLogic.js'));
const { explainTask } = require(path.join(LIB, 'logic', 'explain.js'));
const QB = require(path.join(LIB, 'queueBoard.js'));
const { schedule } = require(path.join(LIB, 'queueSchedule.js'));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const task = (id: string, over: Any = {}) => ({ id, title: `Task ${id}`, domain: `d-${id}`, class: 'K', status: 'waiting', value: 5, content_min: 30, depends_on: [], owned_files: [`src/${id}.ts`], ...over });
/** Ravenseat's own order is A, B, C, D: by value. */
const queue = (over: Any = {}) => ({
  tasks: [task('A', { value: 9 }), task('B', { value: 7 }), task('C', { value: 5 }), task('D', { value: 3 })],
  limits: { maxConcurrent: 2, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
  resolved: [],
  ...over,
});
const answer = (point: string, value: Any, by = 'mine') => ({ point, by, value, line: null });
const decided = (q: Any, ...answers: Any[]) => (PD.store(q, answers, NOW), q);
const chosen = (q: Any, o: Any = {}) => L.selectNext(q, NOW, o).map((v: Any) => v.id);

/** A project with plugin folders, each turned on for one event. */
function project(names = ['mine'], { config = {}, manifest = {} }: Any = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-decide-')));
  temps.push(root);
  for (const name of names) {
    const dir = path.join(root, '.ravenseat', 'hooks', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name, version: '1.0.0', title: name, run: ['node', 'index.mjs', '--own'], events: ['after.merge'], needs: ['decide'], ...manifest }));
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
  }
  const folder = path.join(root, 'q');
  const hooks = { 'after.merge': names.map((n) => ({ cmd: ['node', `.ravenseat/hooks/${n}/index.mjs`] })) };
  const runs: Any[] = [];
  const ask = (point: string, result: Any, more: Any = {}, env: Any = {}) =>
    PD.decide(point, { tasks: [] }, {
      config: { hooks, pluginDecides: { order: 'mine', slots: 'mine' }, ...config, ...more },
      root,
      folder,
      env: { KEPT: 'yes', QUEUE_TRACK: 'T-1', ...env },
      now: () => NOW,
      run: (o: Any) => (runs.push(o), Promise.resolve({ exit: 0, timedOut: false, durationSec: 1, tail: [], refused: null, stdout: '', stderr: '', ...result })),
    });
  const log = () => (fs.existsSync(path.join(folder, 'hooks.log')) ? fs.readFileSync(path.join(folder, 'hooks.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { root, folder, hooks, runs, ask, log };
}
const says = (o: Any) => ({ stdout: JSON.stringify(o) });

// The project the stored answers are checked against: the plugin mine is on, and picked for both points.
const ENV = ['QUEUE_ROOT', 'QUEUE_CONFIG', 'QUEUE_FOLDER'];
const envBefore = ENV.map((k) => [k, process.env[k]] as const);
const PICKED = { order: 'mine', slots: 'mine' };
let home: Any;
/** The memory guard is off by default on macOS. In every config here, since the guard keeps the first one it reads. */
const loadGuard = { minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 15 };
const configure = (over: Any = {}) => fs.writeFileSync(path.join(home.root, 'queue.config.json'), JSON.stringify({ hooks: home.hooks, pluginDecides: PICKED, loadGuard, ...over }));
beforeAll(() => {
  home = project();
  Object.assign(process.env, { QUEUE_ROOT: home.root, QUEUE_CONFIG: path.join(home.root, 'queue.config.json'), QUEUE_FOLDER: home.folder });
});
beforeEach(() => configure());
afterAll(() => {
  for (const [k, v] of envBefore) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
/** What starts first: in selectNext, on the board and in the forecast. */
const everywhere = (q: Any) => [
  chosen(q),
  QB.nextUp(q, { now: NOW }).startable.map((v: Any) => v.id),
  schedule(q, { now: NOW, tz: 'UTC' }).tasks.filter((r: Any) => Date.parse(r.start) === NOW).map((r: Any) => r.id).sort(),
];
const SLOW = { exit: null, timedOut: true };

describe('the order a plugin gave', () => {
  it('is what selectNext, the board and the forecast show', () => {
    const q = decided(queue(), answer('order', ['D', 'C', 'B', 'A']));
    expect(chosen(q)).toEqual(['D', 'C']);
    expect(QB.nextUp(q, { now: NOW }).startable.map((v: Any) => v.id)).toEqual(['D', 'C']);
    const f = schedule({ ...q, limits: { ...q.limits, maxConcurrent: 1 } }, { now: NOW, tz: 'UTC' });
    const starts = [...f.tasks].sort((a: Any, b: Any) => Date.parse(a.start) - Date.parse(b.start)).map((r: Any) => r.id);
    expect(starts).toEqual(['D', 'C', 'B', 'A']);
  });

  it('with unknown and missing tasks: the known ones first, the rest as today', () => {
    const q = decided(queue(), answer('order', ['NOPE', 'C', '__proto__']));
    expect(q.plugin_decisions.order.ids).toEqual(['C']);
    expect(chosen({ ...q, limits: { ...q.limits, maxConcurrent: 4 } })).toEqual(['C', 'A', 'B', 'D']);
    expect(decided(queue(), answer('order', ['NOPE'])).plugin_decisions).toBeUndefined();
  });

  it('never starts two tasks that change the same file, and never one that waits on another', () => {
    const q = queue({ tasks: [task('A', { value: 9 }), task('B', { owned_files: ['src/same.ts'] }), task('C', { owned_files: ['src/same.ts'] }), task('D', { depends_on: ['A'] })], limits: { maxConcurrent: 4, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 } });
    // Without a plugin the soft file lock lets both B and C start, as before.
    expect(chosen(q)).toEqual(['A', 'B', 'C']);
    expect(chosen(decided(q, answer('order', ['D', 'C', 'B', 'A'])))).toEqual(['C', 'A']);
    // B runs already: C waits for it, but a fix task does not.
    q.tasks[1].status = 'running';
    expect(chosen(q)).toEqual(['A']);
    q.tasks[2].labels = ['unblock'];
    expect(chosen(q)).toEqual(['A', 'C']);
  });

  it('a plugin that only gives the number of tracks leaves the soft file lock soft', () => {
    const same = { owned_files: ['src/same.ts'] };
    const q = decided(queue({ tasks: [task('A', { value: 9 }), task('B', same), task('C', same)] }), answer('slots', 5));
    expect(chosen(q)).toEqual(['A', 'B', 'C']);
    q.tasks[1].status = 'running';
    expect(chosen(q)).toEqual(['A', 'C']);
    expect(PD.sharedFileHolds(q, q.tasks[2])).toEqual([]);
    expect(explainTask(q, 'C', { L, now: NOW }).verdict).toBe('ready: starts at the next fill');
  });
});

describe('sharedFileHolds', () => {
  const same = { owned_files: ['src/same.ts'] };
  const holds = (over: Any = {}, plugin = true) => {
    const q = queue({ tasks: [task('B', { status: 'running', ...same }), task('C', { ...same, ...over })] });
    return PD.sharedFileHolds(plugin ? decided(q, answer('order', ['C'])) : q, q.tasks[1]);
  };

  it('names the running task and the file while a plugin decides', () => {
    expect(holds()).toEqual(['waits for B, which changes src/same.ts too: while a plugin decides the order, they never run at the same time']);
    expect(holds({ owned_files: ['src/other.ts'] })).toEqual([]);
  });

  it('holds nothing without a plugin\'s answer, and never a task that unblocks others or a fix task', () => {
    expect(holds({}, false)).toEqual([]);
    expect(holds({ labels: ['unblock'] })).toEqual([]);
    expect(holds({ fixes: ['B'] })).toEqual([]);
  });
});

describe('ravenseat explain', () => {
  it('names the running task and the file that hold a task while a plugin decides', () => {
    const q = queue({ tasks: [task('B', { status: 'running', owned_files: ['src/same.ts'] }), task('C', { owned_files: ['src/same.ts'] })] });
    const say = () => explainTask(q, 'C', { L, now: NOW });
    expect(say().verdict).toBe('ready: starts at the next fill');
    decided(q, answer('order', ['C']));
    expect(say()).toMatchObject({ verdict: 'waiting: a task that changes the same file runs', lines: ['Waits for B, which changes src/same.ts too: while a plugin decides the order, they never run at the same time.'] });
  });
});

describe('the number of tracks a plugin gave', () => {
  it('raises and lowers the limit, also for the board', () => {
    expect(chosen(decided(queue(), answer('slots', 3)))).toEqual(['A', 'B', 'C']);
    expect(chosen(decided(queue(), answer('slots', 1)))).toEqual(['A']);
    expect(QB.nextUp(decided(queue(), answer('slots', 3)), { now: NOW }).available).toBe(3);
    expect(queue().limits.maxConcurrent).toBe(2);
  });

  it('is what the forecast counts with', () => {
    const at = (n: number) => schedule(decided(queue(), answer('slots', n)), { now: NOW, tz: 'UTC' }).tasks.filter((r: Any) => Date.parse(r.start) === NOW).length;
    expect([at(1), at(4)]).toEqual([1, 4]);
  });

  it('never passes the memory guard', () => {    const q = decided(queue(), answer('slots', 4));
    expect(chosen(q, { load: { freeMemoryPct: 100, cpuPct: null } })).toHaveLength(4);
    expect(chosen(q, { load: { freeMemoryPct: 11, cpuPct: null } })).toHaveLength(1);
  });

  it('gives way at once to a limit the user changes, and never starts a queue the user set to 0', () => {
    const q = decided(queue(), answer('slots', 4));
    q.limits.maxConcurrent = 1;
    expect(chosen(q)).toEqual(['A']);
    const off = decided(queue({ limits: { maxConcurrent: 0 } }), answer('slots', 4));
    expect(off.plugin_decisions).toBeUndefined();
    expect(chosen(off)).toEqual([]);
  });

  it('is dropped when the user changes the limit while the plugin answers', async () => {
    const p = project();
    const q = queue();
    const answers = await PD.askAll(q, { config: { hooks: p.hooks, pluginDecides: { slots: 'mine' } }, root: p.root, folder: p.folder, env: {}, run: () => Promise.resolve({ exit: 0, timedOut: false, durationSec: 1, tail: [], refused: null, stdout: '{"slots":4}', stderr: '' }) });
    q.limits.maxConcurrent = 1;
    expect(PD.store(q, answers, NOW)).toEqual(["The plugin mine gave 4 tracks for your earlier limit of 2. Your limit is 1 now, so that one is used."]);
    expect(q).not.toHaveProperty('plugin_decisions');
    expect(chosen(q)).toEqual(['A']);
    q.limits.maxConcurrent = 2;
    expect(PD.store(q, answers, NOW)).toEqual(['Number of tracks from the plugin mine: 4 (your limit is 2).']);
    expect(chosen(q)).toHaveLength(4);
    // doctor's advice is about the limit the user set, not the plugin's number.
    expect(PD.userLimit(q)).toBe(2);
  });

  it('never moves the review limit: with maxReview unset it is the limit the user set, also in the forecast', () => {
    const review = (id: string) => task(id, { status: 'review', started: '2026-12-23T11:59:00.000Z' });
    // Deliveries take no slot here, so only the review limit can hold a start.
    const limits = { ...queue().limits, reviewTakesSlot: false };
    const two = decided(queue({ tasks: [review('R'), review('S'), ...queue().tasks], limits }), answer('slots', 20));
    expect(L.spaceUse(two)).toMatchObject({ maxReview: 2, reviewFull: true });
    expect(everywhere(two)).toEqual([[], [], []]);
    const one = decided(queue({ tasks: [review('R'), ...queue().tasks], limits }), answer('slots', 1));
    expect(L.spaceUse(one)).toMatchObject({ maxReview: 2, reviewFull: false });
    expect(everywhere(one)).toEqual([['A'], ['A'], ['A']]);
  });

  it('is the maximum the board shows', () => {
    expect(QB.wip(decided(queue(), answer('slots', 5))).max).toBe(5);
    expect(QB.wip(queue()).max).toBe(2);
  });

  it('leaves the next tasks on the board when all tracks are taken', () => {
    // The board asks with a limit of its own (running + 3), here the same number as the user's.
    const q = decided(queue({ tasks: [task('R', { status: 'running' }), ...queue().tasks], limits: { ...queue().limits, maxConcurrent: 4 } }), answer('slots', 1));
    expect(QB.nextUp(q, { now: NOW }).whenAvailable.map((v: Any) => v.id)).toEqual(['A', 'B', 'C']);
  });
});

describe('without a plugin on a point', () => {
  it('nothing is asked and the choice is the same as before', async () => {
    const q = queue();
    const before = JSON.stringify(q);
    const run = () => {
      throw new Error('asked');
    };
    expect(await PD.askAll(q, { config: { hooks: {}, plugins: {} }, root: '/none', folder: '/none', run })).toEqual([]);
    expect(PD.store(q, [], NOW)).toEqual([]);
    expect(JSON.stringify(q)).toBe(before);
    expect(chosen(q)).toEqual(['A', 'B']);
    expect(PD.inOrder(q, L.compareRanking)).toBe(L.compareRanking);
    expect(PD.withSlots(q.limits, q)).toBe(q.limits);
  });

  it('an answer counts only while its plugin is picked, on and not paused: for the choice, the board and the forecast', () => {
    const stored = () => decided(queue(), answer('order', ['D', 'C', 'B', 'A']), answer('slots', 1));
    const [mine, own] = [[['D'], ['D'], ['D']], [['A', 'B'], ['A', 'B'], ['A', 'B']]];
    expect(everywhere(stored())).toEqual(mine);
    configure({ pluginDecides: { order: 'mine' } });
    expect(everywhere(stored())).toEqual([['D', 'C'], ['D', 'C'], ['C', 'D']]);
    configure({ pluginDecides: { order: 'other', slots: 'other' } });
    expect(everywhere(stored())).toEqual(own);
    configure({ hooks: {} });
    expect(everywhere(stored())).toEqual(own);
    configure();
    const paused = path.join(home.folder, 'plugin-events', 'mine.paused');
    fs.mkdirSync(path.dirname(paused), { recursive: true });
    fs.writeFileSync(paused, JSON.stringify({ at: new Date(NOW).toISOString(), reason: 'fake' }));
    expect(everywhere(stored())).toEqual(own);
    PA.clearPause(home.folder, 'mine');
    expect(everywhere(stored())).toEqual(mine);
  });
});

describe('asking the plugin', () => {
  it('gives it the point and the facts on stdin, 10 seconds and its own script', async () => {
    const p = project();
    expect(await p.ask('order', says({ order: ['B', 'A', 'B'] }))).toEqual({ point: 'order', by: 'mine', value: ['B', 'A'], line: null });
    const [r] = p.runs;
    expect(r.argv).toEqual(['node', path.join(p.root, '.ravenseat', 'hooks', 'mine', 'index.mjs'), '--own']);
    expect(JSON.parse(r.input)).toEqual({ schema: 'ravenseat.decide.v1', point: 'order', tasks: [] });
    expect(r.timeoutMs).toBe(10_000);
    expect(r.env).toMatchObject({ KEPT: 'yes', RAVENSEAT_HOOK_EVENT: 'decide', RAVENSEAT_PLUGIN: 'mine' });
    expect(p.log()).toMatchObject([{ event: 'decide.order', hook: 'mine', result: 'ok' }]);
  });

  it('two plugins on one point: only the one the user picked is asked', async () => {
    const p = project(['mine', 'other']);
    const r = await p.ask('slots', says({ slots: 3 }), { pluginDecides: { slots: 'other' } });
    expect(r).toMatchObject({ by: 'other', value: 3 });
    expect(p.runs.map((x) => path.basename(path.dirname(x.argv[1])))).toEqual(['other']);
  });

  it.each([
    ['slow', 'order', SLOW, /no answer within 10 s/, 'timeout'],
    ['crashed', 'order', { exit: 1, stdout: '{"order":["A"]}', tail: ['Error: fake'] }, /ended with exit 1/, 'crashed'],
    ['not JSON', 'order', { stdout: 'A, B' }, /not one JSON object/, 'junk-output'],
    ['no list', 'order', says({ order: 'A' }), /needs "order"/, 'junk-output'],
    ['an id that is no text', 'order', says({ order: ['A', 1] }), /needs "order"/, 'junk-output'],
    ['no tracks', 'slots', says({ slots: 0 }), /whole number from 1 to 20/, 'junk-output'],
    ['too many tracks', 'slots', says({ slots: 21 }), /whole number from 1 to 20/, 'junk-output'],
    ['half a track', 'slots', says({ slots: 1.5 }), /whole number from 1 to 20/, 'junk-output'],
  ])('%s: the standard answer, one line and one log row', async (_what, point, result, line, logged) => {
    const p = project();
    const r = await p.ask(point as string, result);
    expect(r.value).toBeNull();
    expect(r.line).toMatch(/^Ravenseat's own (task order|number of tracks) is used\. The plugin mine: /);
    expect(r.line).toMatch(line as RegExp);
    expect(p.log().map((x) => x.result)).toEqual([logged]);
    expect(decided(queue(), r)).toEqual(queue());
  });

  it('three time-outs in a row pause the plugin, and a good answer in between starts the count again', async () => {
    const p = project();
    await p.ask('order', SLOW);
    await p.ask('order', SLOW);
    await p.ask('order', says({ order: [] }));
    await p.ask('order', SLOW);
    await p.ask('order', SLOW);
    expect(PA.pauseOf(p.folder, 'mine')).toBeNull();
    expect((await p.ask('order', SLOW)).line).toMatch(/3 times in a row, so it is paused/);
    expect(PA.pauseOf(p.folder, 'mine').reason).toBe('no answer within 10 s, 3 times in a row');
    const asked = p.runs.length;
    expect((await p.ask('slots', says({ slots: 3 }))).line).toMatch(/it is paused, no answer within 10 s/);
    expect(p.runs).toHaveLength(asked);
    // `plugins enable` lifts it (hookCatalog.js liftPause).
    PA.clearPause(p.folder, 'mine');
    expect((await p.ask('slots', says({ slots: 3 }))).value).toBe(3);
  });

  it('one hanging point pauses the plugin although the other point answers fast', async () => {
    const p = project();
    const run = (o: Any) => Promise.resolve({ exit: 0, timedOut: false, durationSec: 1, tail: [], refused: null, stdout: '{"slots":3}', stderr: '', ...(JSON.parse(o.input).point === 'order' ? SLOW : {}) });
    const fill = () => PD.askAll(queue(), { config: { hooks: p.hooks, pluginDecides: PICKED }, root: p.root, folder: p.folder, env: {}, run });
    expect((await fill()).map((r: Any) => r.value)).toEqual([null, 3]);
    await fill();
    expect(PA.pauseOf(p.folder, 'mine')).toBeNull();
    const third = await fill();
    expect(PA.pauseOf(p.folder, 'mine')).not.toBeNull();
    expect(third.map((r: Any) => r.value)).toEqual([null, null]);
    expect(third[1].line).toMatch(/^Ravenseat's own number of tracks is used\. The plugin mine: it is paused/);
  });

  it('a fill the plugin runs itself does not ask again, keeps the stored answer, and knows the plugins that led to it', async () => {
    const p = project();
    await p.ask('order', says({ order: ['D'] }), {}, { RAVENSEAT_PLUGIN_CHAIN: 'first' });
    const { env } = p.runs[0];
    expect(env.RAVENSEAT_PLUGIN_CHAIN).toBe('first,mine');
    const again = await PD.askAll(queue(), { config: { hooks: p.hooks, pluginDecides: PICKED }, root: p.root, folder: p.folder, env, run: () => Promise.reject(new Error('asked')) });
    expect(again).toBeNull();
    const q = decided(queue(), answer('order', ['D']));
    expect(PD.store(q, again, NOW)).toEqual([]);
    expect(chosen(q)).toEqual(['D', 'A']);
  });

  it('a plugin that is missing, off or cannot decide is never run', async () => {
    const p = project();
    expect((await p.ask('order', {}, { pluginDecides: { order: '../mine' } })).line).toMatch(/it is not installed/);
    expect((await p.ask('order', {}, { hooks: {} })).line).toMatch(/it is off \(ravenseat plugins enable mine\)/);
    const old = project(['mine'], { manifest: { needs: [] } });
    expect((await old.ask('order', {})).line).toMatch(/does not say it can decide/);
    expect([...p.runs, ...old.runs]).toEqual([]);
  });

  it('the facts: the waiting tasks in the standard order, and the limit the user set', () => {
    const q = decided(queue({ tasks: [...queue().tasks, task('R', { status: 'running' }), task('W', { value: 1, depends_on: ['A'] })] }), answer('order', ['D']), answer('slots', 4));
    const f = PD.orderFacts(q, NOW);
    expect(f.tasks.map((t: Any) => [t.id, t.ready])).toEqual([['A', true], ['B', true], ['C', true], ['D', true], ['W', false]]);
    expect(f.running).toEqual(['R']);
    expect(PD.slotFacts(q, { freeMemoryPct: 50, cpuPct: null })).toEqual({ limit: 2, max: 20, running: 1, review: 0, waiting: 5, freeMemoryPct: 50, cpuPct: null });
  });
});
