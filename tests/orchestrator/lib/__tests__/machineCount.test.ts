// =============================================================
// machineCount.test.ts: MACH-COUNT-1, a task that runs on another machine takes no slot and no memory here, and the queue
// names `machines sync` (never resume) when its follower is lost or its work is not home. No process and no network: the
// run files are written in a temp folder, and the pid check and the proven sleep are passed in.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const AT = require(`${LIB}/logic/attempt.js`) as any;
const CR = require(`${LIB}/clientRunner.js`) as any;
const GU = require(`${LIB}/logic/guards.js`) as any;
const PR = require(`${LIB}/logic/projects.js`) as any;
const SEL = require(`${LIB}/logic/select.js`) as any;
const SW = require(`${LIB}/stuckSweep.js`) as any;
const TA = require(`${LIB}/trackActivity.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

type Row = Record<string, unknown>;
const MIN = 60_000;
const AT_MS = Date.parse('2026-12-24T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const SYNC = 'ravenseat machines sync T1';

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const task = (id: string, extra: Row = {}): Row => ({
  id, title: `Task ${id}`, domain: `dom-${id}`, class: 'K', status: 'waiting', mission: `The mission for ${id}.`, value: 5, owned_files: [`src/${id}.js`], ...extra,
});
const away = (id: string, extra: Row = {}) => task(id, { status: 'running', started: iso(AT_MS), machine: 'mac-mini', ...extra });
const here = (id: string, extra: Row = {}) => task(id, { status: 'running', started: iso(AT_MS), ...extra });
const queueOf = (tasks: Row[], limits: Row = {}) => ({
  tasks, limits: { maxConcurrent: 1, maxDPlus: 1, maxPerDomain: 7, maxDb: 6, maxReview: 18, minFreeMemoryPct: 10, allSlotsFreeMemoryPct: 40, ...limits }, resolved: [] as string[],
});
const next = (tasks: Row[], limits: Row = {}, load: Row | null = null) => SEL.selectNext(queueOf(tasks, limits), AT_MS, { load }).map((v: Row) => v.id);

describe('a task that runs on another machine takes no slot here', () => {
  it('acceptance 1: with maxConcurrent 1 and one task running elsewhere, one local task can start', () => {
    expect(next([away('A'), task('B'), task('C')])).toEqual(['B']);
    expect(next([here('A'), task('B')])).toEqual([]);
  });

  it('acceptance 2: the memory rule counts zero running tracks when the only one runs elsewhere', () => {
    const low = { freeMemoryPct: 7, cpuPct: null };
    expect(GU.loadGuard(queueOf([away('A')]), low)).toMatchObject({ stop: false, note: expect.stringContaining('no track is running') });
    expect(GU.loadGuard(queueOf([here('A')]), low).stop).toBe(true);
    const enough = { freeMemoryPct: 90, cpuPct: null };
    expect(GU.loadSlotsFor(queueOf([away('A')]), enough).newSlots).toBe(1);
    expect(GU.loadSlotsFor(queueOf([here('A')]), enough).newSlots).toBe(0);
  });

  it('acceptance 3: two tasks that own the same file are kept apart when one of them runs elsewhere', () => {
    const own = { owned_files: ['package.json'] };
    const sent = { ...own, machine: 'mac-mini' };
    const slots = { maxConcurrent: 4 };
    expect(next([away('A', own), task('B', own), task('C')], slots)).toEqual(['C']);
    expect(next([here('A', own), task('B', sent), task('C')], slots)).toEqual(['C']);
    expect(next([task('A', sent), task('B', own), task('C')], slots)).toEqual(['A', 'C']);
  });

  it('a file with a soft lock (LOCK-SOFT-1) has the same rule as here: the task without the overlap goes first', () => {
    const own = { owned_files: ['src/same.js'] };
    const picked = (a: Row) => next([a, task('B', own), task('C')], { maxConcurrent: 4 });
    expect(picked(away('A', own))).toEqual(['C', 'B']);
    expect(picked(here('A', own))).toEqual(['C', 'B']);
  });

  it('it takes no room in its domain (MACH-MANY-3), and still counts toward maxDb', () => {
    const core = { domain: 'core' };
    expect(next([away('A', core), task('B', core), task('C', core)], { maxPerDomain: 1, maxConcurrent: 4 })).toEqual(['B']);
    expect(next([here('A', core), task('B', core), task('C')], { maxPerDomain: 1, maxConcurrent: 4 })).toEqual(['C']);
    const db = { migr_tens: 1, class: 'D' };
    expect(next([away('A', db), task('B', db), task('C')], { maxDb: 1 })).toEqual(['C']);
  });

  it('once delivered it counts like any other review task', () => {
    const o = away('A', { report_seen: AT_MS + MIN });
    expect([PR.runsElsewhere(o), PR.counterAsAgent(o), PR.reviewHolder(o)]).toEqual([false, false, true]);
    expect(GU.spaceUse(queueOf([o]), { busy: null }).review).toBe(1);
    expect(GU.spaceUse(queueOf([away('A', { status: 'review', review_at: iso(AT_MS) })]), { busy: new Set(['A']) }).available).toBe(0);
  });
});

describe('a waiting task with a machine', () => {
  const sent = (extra: Row = {}) => task('M', { machine: 'mac-mini', value: 9, ...extra });

  it('starts with no free slot and no free memory, and takes no slot from the tasks after it', () => {
    expect(next([here('A'), sent()])).toEqual(['M']);
    expect(next([here('A'), sent()], { maxConcurrent: 4 }, { freeMemoryPct: 3, cpuPct: null })).toEqual(['M']);
    expect(next([sent(), task('B'), task('C')])).toEqual(['M', 'B']);
    expect(next([sent({ class: 'D+' }), task('B', { class: 'D+' })])).toEqual(['M', 'B']);
  });

  it('is still held by the free-disk floor, a full review column and maxDb, and not by maxPerDomain', () => {
    expect(next([sent()], {}, { freeMemoryPct: 90, cpuPct: null, freeDiskGb: 1 })).toEqual([]);
    expect(next([task('R', { status: 'review', review_at: iso(AT_MS) }), sent()], { maxReview: 1 })).toEqual([]);
    expect(next([here('A', { domain: 'core' }), sent({ domain: 'core' })], { maxPerDomain: 1 })).toEqual(['M']);
    expect(next([here('A', { migr_tens: 1, class: 'D' }), sent({ migr_tens: 1, class: 'D' })], { maxDb: 1 })).toEqual([]);
  });
});

describe('markLaunched', () => {
  it('stores the machine when it is given, and nothing otherwise', () => {
    const list = [{ id: 'a1', state: 'reserved' }];
    expect(AT.markLaunched(list, { now: iso(AT_MS), machine: 'mac-mini' })[0].launched).toEqual({ at: iso(AT_MS), mode: 'local', role: 'track', machine: 'mac-mini' });
    expect(AT.markLaunched(list, { now: iso(AT_MS) })[0].launched).toEqual({ at: iso(AT_MS), mode: 'local', role: 'track' });
  });
});

describe('the next step when a run elsewhere ends', () => {
  /** A task whose follower wrote the runner's own files: its last beat, and a finish file or a report when given. */
  function run({ machine = 'mac-mini' as string | null, beatMs = AT_MS, finish = null as Row | null, report = null as string | null } = {}) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-machine-')));
    temps.push(dir);
    const reportFile = path.join(dir, 'T1', 'a1', 'track-result.md');
    const files = CR.runFiles(reportFile, 'a1');
    fs.mkdirSync(path.dirname(files.beat), { recursive: true });
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(files.beat, JSON.stringify({ pid: 99, beatAt: iso(beatMs) }));
    if (finish) fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a1', done: false, finished_at: iso(beatMs), ...finish }));
    if (report) fs.writeFileSync(reportFile, report);
    const launched = AT.markLaunched([{ id: 'a1', state: 'reserved' }], { now: iso(AT_MS), pid: 99, heartbeatFile: files.beat, reportFile, ...(machine ? { machine } : {}) });
    return { id: 'T1', status: 'running', class: 'K', started: iso(AT_MS), attempts: launched, ...(machine ? { machine } : {}) };
  }
  const LATER = AT_MS + 60 * MIN;
  const facts = { now: LATER, isAlive: () => false, sleeps: () => [] as object[] };
  const runs = (o: Row, more: Row = {}) => CR.builderRuns({ tasks: [o], ...more }, facts);
  const waitLine = (o: Row, more: Row = {}) => CR.builderItems(runs(o, more), { cli: 'ravenseat', scratch: '/s' })[0].line as string;
  const gone = (o: Row, sleeps: () => object[] = () => []) =>
    TA.goneAttempts({ tasks: [o], rows: [], find: () => null, transcriptsOf: () => null, now: LATER, quietMin: 20, alive: () => false, sleeps });
  const goneText = (o: Row) => gone(o).map((x: Row) => AT.goneLine(x.id, x, 'ravenseat', () => '1 h'))[0] as string;
  const RESULT = 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n';

  it.each<[string, Parameters<typeof run>[0]]>([
    ['the follower is gone and there is no finish file', {}],
    ['the follower is gone after it wrote the report', { report: RESULT }],
    ['the work is not home', { finish: { outcome: 'not-home' } }],
    ['the work is not home and a report is there', { finish: { outcome: 'not-home', report_status: 'DONE' }, report: RESULT }],
  ])('acceptance 4: %s: wait and the pulse name machines sync, never resume or receive', (_name, o) => {
    const t = run(o);
    for (const line of [waitLine(t), waitLine(t, { limits: { silentMin: 0 } }), goneText(t)]) {
      expect(line).toContain(`Next: ${SYNC} `);
      expect(line).not.toMatch(/resume|receive|attempt close/);
    }
    // Its report, if any, is not offered to receive before the sync.
    expect(CR.endedWithoutDelivery(t, facts)).toBe(true);
  });

  it('a gone sign from the pid alone names machines sync too', () => {
    const attempt = { id: 'a1', state: 'running', launched: { at: iso(AT_MS), pid: 99, machine: 'mac-mini' } };
    const x = AT.goneAgent({ attempt, transcript: null, now: LATER, quietMin: 20, launch: { pid: 99, pidDead: true, atMs: AT_MS } });
    expect(AT.goneLine('T1', { ...x, attempt: 'a1' }, 'ravenseat', () => '1 h')).toContain(`Next: ${SYNC} `);
  });

  it('the sweep never resumes such a task by itself, as gone or as silent', () => {
    const t = run();
    const swept = (o: Row, list: Row[]) => SW.detect({ now: LATER, tasks: [o], scratch: '/s', gone: list, silent: [{ id: 'T1', silent_ms: 60 * MIN }] }).filter((f: Row) => f.task === 'T1');
    expect(swept(t, gone(t))).toEqual([]);
    const local = run({ machine: null });
    expect(swept(local, gone(local))).toMatchObject([{ action: { args: ['resume', 'T1', '--reason', 'context', '--scratchpad', '/s'] } }]);
  });

  it.each(['refused-work', 'crashed', 'stopped'])('every other end (%s) has the lines as before', (outcome) => {
    const t = run({ finish: { outcome } });
    expect(waitLine(t)).toBe(
      `BUILDER NOT DONE T1: ${CR.OUTCOMES[outcome]}. Next: ravenseat resume T1 --reason context --scratchpad /s (it ends the attempt, saves uncommitted work as one WIP commit and goes on)`,
    );
    expect(goneText(t)).toContain('Next: ravenseat resume T1 --reason context (');
    expect(CR.endedWithoutDelivery(t, facts)).toBe(false);
  });

  it('a done run goes to receive', () => {
    const t = run({ finish: { outcome: 'done', done: true, report_status: 'DONE' }, report: RESULT });
    expect(waitLine(t)).toMatch(/^BUILDER DONE T1: .+ Next: ravenseat receive T1 --scratchpad \/s$/);
    expect(gone(t)).toEqual([]);
  });

  it('main slept for hours: the run is not called gone', () => {
    const slept = () => [{ start: AT_MS + 1000, end: LATER - 1000 }];
    const t = run();
    expect(CR.builderRuns({ tasks: [t] }, { ...facts, sleeps: slept })).toMatchObject([{ state: 'live', fresh: true }]);
    expect(gone(t, slept)).toEqual([]);
  });

  it('a fresh beat means alive, with no rule of its own for another machine', () => {
    expect(runs(run({ beatMs: LATER - 1000 }))).toMatchObject([{ state: 'live', fresh: true, outcome: null }]);
  });

  it('a finish file with an unknown outcome is still unreadable and never done', () => {
    const t = run({ finish: { outcome: 'came-home-fine', done: true } });
    expect(runs(t)).toMatchObject([{ state: 'finished', done: false, outcome: 'unreadable' }]);
    expect(waitLine(t)).toMatch(/^BUILDER NOT DONE T1: its finish file cannot be used\. Next: ravenseat resume T1 /);
  });

  it('acceptance 5: an attempt with no launched.machine reads and counts as before', () => {
    const t = run({ machine: null });
    expect(runs(t)[0]).not.toHaveProperty('machine');
    expect(waitLine(t)).toBe(
      'BUILDER NOT DONE T1: its runner died without a finish file, so look whether the client still runs. Next: ravenseat resume T1 --reason context --scratchpad /s (it ends the attempt, saves uncommitted work as one WIP commit and goes on)',
    );
    expect(waitLine(t, { limits: { silentMin: 0 } })).toContain('attempt close T1 --outcome interrupted');
    expect(goneText(t)).toBe(
      "GONE T1: attempt a1's builder has ended: its runner died without a finish file, so look whether the client still runs. Next: ravenseat resume T1 --reason context (ends the attempt and saves uncommitted work as one WIP commit)",
    );
    expect(Object.keys(gone(t)[0]).sort()).toEqual(['agent', 'attempt', 'id', 'quietMs', 'sign', 'why']);
    expect(PR.counterAsAgent(t)).toBe(true);
    expect(CR.endedWithoutDelivery(t, facts)).toBe(false);
  });
});

describe('acceptance 5: without a task with a machine, selectNext answers as before', () => {
  it.each<[string, Row[], Row, Row | null, string[]]>([
    ['the free slots', [here('A'), task('B'), task('C'), task('D')], { maxConcurrent: 3 }, null, ['B', 'C']],
    ['no free slot', [here('A'), task('B')], {}, null, []],
    ['maxDPlus', [here('A', { class: 'D+' }), task('B', { class: 'D+' }), task('C')], { maxConcurrent: 4 }, null, ['C']],
    ['the free-disk floor', [task('B')], {}, { freeMemoryPct: 90, cpuPct: null, freeDiskGb: 1 }, []],
    ['an empty machine field', [here('A', { machine: '' }), task('B', { machine: null })], {}, null, []],
  ])('%s', (_name, tasks, limits, load, ids) => {
    expect(next(tasks, limits, load)).toEqual(ids);
  });
});
