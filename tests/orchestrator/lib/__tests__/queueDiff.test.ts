// =============================================================
// queueDiff.test.ts: what changed in the queue, as events for plugins (lib/queueDiff.js, PLUGIN-EVENTS-2), and the
// background reader that gives them on (lib/pluginPump.js).
//
// Locks: (1) each kind of change gives one event with the task or question id; (2) a question event has the text and the
// choices; (3) a task that is archived gives no event and is not new when it comes back; (4) the failure paths: a half
// written or missing queue file, no last copy, a reader that is killed, a plugin that is turned off; (5) the queue file
// and its lock are never touched.
// Unit level: temp folders, the test's own clock and a stub for the plugin's run; no process.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const QD = require(`${LIB}/queueDiff.js`);
const PE = require(`${LIB}/pluginEvents.js`);
const PP = require(`${LIB}/pluginPump.js`);
const QA = require(`${LIB}/queueArchive.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const tempDir = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-queue-diff-')));
  temps.push(d);
  return d;
};

const T0 = '2026-12-23T10:00:00.000Z';
const T1 = '2026-12-23T10:05:00.000Z';
const task = (id: string, more: Any = {}) => ({ id, title: `Title ${id}`, status: 'waiting', class: 'D', value: 5, added_at: T0, ...more });
const item = (key: string, more: Any = {}) => ({ key, severity: 'M', text: 'A finding', status: 'open', ...more });
const ask = (more: Any = {}) => ({ type: 'question', text: 'Which one?', choices: ['A', 'B'], recommendation: 'A', context: 'Why now', track: 'A-1', added_at: T0, ...more });
const queueOf = (more: Any = {}) => ({ changed: T0, tasks: [task('A-1'), task('A-2')], question: {}, resolved: [], resolutions: {}, archived: {}, ...more });
const planOf = (...entries: Any[]) => ({ version: 1, changed: T1, entries, archive: {} });

let marks = 0;
/** What read() gives for a queue that was just written. */
const seen = (queue: Any, plans: Any = planOf()) => ({ queue, plans, whole: plans !== null, mark: `m${++marks}` });
/** The events between two versions of the queue. */
const between = (before: Any, after: Any, plans: Any[] = [planOf(), planOf()]) => {
  const { copy } = QD.diff(null, seen(before, plans[0]));
  // As the reader does after a restart: the copy comes from its file.
  return QD.diff(JSON.parse(JSON.stringify(copy)), seen({ ...after, changed: T1 }, plans[1]));
};
const short = (events: Any[]) => events.map((e) => [e.name, e.task]);
const oneTask = (from: Any, to: Any) => between(queueOf({ tasks: [task('A-1', from), task('A-2')] }), queueOf({ tasks: [task('A-1', to), task('A-2')] })).events;

describe('acceptance 1: each kind of change gives one event with the task or question id', () => {
  it('a new task', () => {
    const { events } = between(queueOf(), queueOf({ tasks: [task('A-1'), task('A-2'), task('A-3', { status: 'proposed', added_by: 'A-1' })] }));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ id: expect.stringMatching(/^m\d+-[0-9a-f]{16}$/), time: T1, name: 'task.created', task: 'A-3', source: 'queue', via: [], data: { title: 'Title A-3', status: 'proposed', class: 'D', project: null, added_by: 'A-1' } });
    expect(Object.keys(events[0]).map((k) => `events.${k}`).sort()).toEqual(Object.keys(PE.V1_FIELDS).filter((k) => k.startsWith('events.')).sort());
  });

  it.each([
    ['task.status-changed', { status: 'waiting' }, { status: 'running' }, { from: 'waiting', to: 'running' }],
    ['task.merged', {}, { merge_commit: 'c1', branch: 'queue/A-1' }, { commit: 'c1', branch: 'queue/A-1' }],
    ['task.on-hold', {}, { hold: { reason: 'wait for the owner', from: T1 } }, { kind: 'hold', reason: 'wait for the owner' }],
    ['task.released', { hold: { reason: 'x', from: T0 } }, {}, { kind: 'hold' }],
    ['task.on-hold', {}, { parked: { by: 'owner', at: T1, reason: 'later' } }, { kind: 'parked', reason: 'later' }],
    ['task.released', { parked: { reason: 'later' } }, {}, { kind: 'parked' }],
    ['task.priority-changed', { value: 5 }, { value: 8 }, { from: { value: 5, priority_bonus: 0 }, to: { value: 8, priority_bonus: 0 } }],
    ['task.priority-changed', {}, { priority_bonus: 20 }, { from: { value: 5, priority_bonus: 0 }, to: { value: 5, priority_bonus: 20 } }],
    ['review.finding-opened', {}, { review_items: [item('rev-core#1:M1')] }, { finding: 'rev-core#1:M1', item: { severity: 'M' } }],
    ['review.finding-closed', { review_items: [item('rev-core#1:M1')] }, { review_items: [item('rev-core#1:M1', { status: 'closed', disposition: { kind: 'fixed', ref: 'c2' } })] }, { finding: 'rev-core#1:M1', item: { disposition: { kind: 'fixed' } } }],
  ])('%s: %j to %j', (name, from, to, data) => {
    const events = oneTask(from, to);
    expect(short(events)).toEqual([[name, 'A-1']]);
    expect(events[0]).toMatchObject({ time: T1, source: 'queue', data });
  });

  it('a merge that also ends the task: the merge and the status, and an ended task is not called released', () => {
    const events = oneTask({ status: 'review', parked: { reason: 'x' } }, { status: 'done', parked: { reason: 'x' }, merge_commit: 'c1' });
    expect(short(events)).toEqual([['task.status-changed', 'A-1'], ['task.merged', 'A-1']]);
  });

  it('a question that is answered', () => {
    const answer = { resolved: ['Q-1'], resolutions: { 'Q-1': { time: T1, answer: 'B', by: 'owner' } } };
    const { events } = between(queueOf({ question: { 'Q-1': ask() } }), queueOf({ question: { 'Q-1': ask() }, ...answer }));
    expect(short(events)).toEqual([['question.answered', 'A-1']]);
    expect(events[0].data).toMatchObject({ question: 'Q-1', text: 'Which one?', choices: ['A', 'B'], answer: 'B', by: 'owner' });
  });

  it('a plan that is added, changed, merged into another one or removed', () => {
    const [a, b, c, d] = ['PL-A', 'PL-B', 'PL-C', 'PL-D'].map((id) => ({ id, title: `Plan ${id}` }));
    const after = { ...planOf(a, { ...b, priority: 'now' }, { id: 'PL-E', title: 'New' }), archive: { 'PL-C': { ...c, merged_to: 'PL-A' } } };
    const { events } = between(queueOf(), queueOf(), [planOf(a, b, c, d), after]);
    expect(events.map((e: Any) => [e.name, e.task, e.data.plan, e.data.change])).toEqual([
      ['plan.changed', null, 'PL-B', 'changed'],
      ['plan.changed', null, 'PL-E', 'added'],
      ['plan.changed', null, 'PL-C', 'merged'],
      ['plan.changed', null, 'PL-D', 'removed'],
    ]);
  });

  it('nothing that is compared changed: no event', () => {
    expect(between(queueOf(), queueOf({ tasks: [task('A-1', { title: 'New title', remarks: ['x'] }), task('A-2')], limits: {} })).events).toEqual([]);
  });

  it('every event has its own id, the same when the same change is found again', () => {
    const { copy } = QD.diff(null, seen(queueOf()));
    const next = queueOf({ tasks: [task('A-1', { status: 'running', value: 9 }), task('A-2', { status: 'running' }), task('A-3')] });
    const ids = (s: Any) => QD.diff(copy, s).events.map((e: Any) => e.id);
    const first = ids(seen(next));
    expect(new Set(first).size).toBe(4);
    expect(ids(seen(next))).toEqual(first);
    // The same step later, from another copy, is another event.
    const later = QD.diff(null, seen(queueOf())).copy;
    expect(QD.diff(later, seen(next)).events[0].id).not.toBe(first[0]);
  });
});

describe('acceptance 2: a question event has the text and the choices', () => {
  it('when it opens', () => {
    const { events } = between(queueOf(), queueOf({ question: { 'Q-1': ask() } }));
    expect(short(events)).toEqual([['question.opened', 'A-1']]);
    expect(events[0].data).toEqual({ question: 'Q-1', type: 'question', text: 'Which one?', choices: ['A', 'B'], recommendation: 'A', context: 'Why now' });
  });

  it('a question that waits for a task opens when that task is done; one without choices has an empty list', () => {
    const q = { 'Q-1': ask({ after: ['A-2'], choices: undefined, track: undefined }) };
    const hidden = queueOf({ question: q });
    expect(between(queueOf(), hidden).events).toEqual([]);
    const { events } = between(hidden, queueOf({ question: q, tasks: [task('A-1'), task('A-2', { status: 'done' })] }));
    expect(short(events)).toEqual([['task.status-changed', 'A-2'], ['question.opened', null]]);
    expect(events[1].data).toMatchObject({ question: 'Q-1', choices: [] });
  });
});

it('texts in the data are redacted as in the time log: titles, reasons, questions, answers, findings and plans', () => {
  const value = `fake-${'a1'.repeat(10)}`;
  const leak = `see api_key=${value}`;
  const commit = 'c0ffee12'.repeat(5);
  const q = ask({ text: leak, choices: [leak, 'B'], recommendation: leak, context: leak });
  const finding = item('rev-core#1:M1', { text: leak, disposition: { kind: 'fixed', note: leak } });
  const { events } = between(
    queueOf({ question: { 'Q-1': q } }),
    queueOf({
      tasks: [task('A-1', { title: leak, status: 'review', merge_commit: commit, hold: { reason: leak }, review_items: [finding] }), task('A-2'), task('A-3', { title: leak })],
      question: { 'Q-1': q, 'Q-2': q },
      resolved: ['Q-1'],
      resolutions: { 'Q-1': { answer: leak, by: 'owner' } },
    }),
    [planOf(), planOf({ id: 'PL-A', title: leak })],
  );
  expect(new Set(events.map((e: Any) => e.name)).size).toBe(8);
  expect(JSON.stringify(events)).not.toContain(value);
  const of = (name: string) => events.find((e: Any) => e.name === name).data;
  const masked = 'see api_key=[REDACTED:generic-secret]';
  expect(of('task.created').title).toBe(masked);
  expect(of('task.on-hold').reason).toBe(masked);
  expect(of('question.opened')).toMatchObject({ question: 'Q-2', text: masked, choices: [masked, 'B'], recommendation: masked, context: masked });
  expect(of('question.answered')).toMatchObject({ answer: masked, by: 'owner' });
  expect(of('review.finding-opened')).toMatchObject({ finding: 'rev-core#1:M1', item: { text: masked, disposition: { kind: 'fixed', note: masked } } });
  expect(of('plan.changed').title).toBe(masked);
  expect(of('task.merged').commit).toBe(commit);
});

it('ids and the queue\'s own words are sent as they are, also when a value in .env is the same word', () => {
  const SL = require(`${LIB}/secretLiterals.js`);
  const root = tempDir();
  fs.writeFileSync(path.join(root, '.env'), 'MODE=review\nNAME=queue/A-1\nASK=Q-1-first\nCLASS=class-x\nTYPE=question\nPROJECT=project-x\nKEY=rev-core#1:M1\nSTATE=closed\n');
  SL.reset({ mainTree: root });
  try {
    const { events } = between(queueOf({ tasks: [task('A-1', { review_items: [item('rev-core#1:M1')] }), task('A-2')] }), queueOf({
      tasks: [
        task('A-1', { status: 'review', title: 'In review', merge_commit: 'c1', branch: 'queue/A-1', review_items: [item('rev-core#1:M1', { status: 'closed', text: 'It is closed' })] }),
        task('A-2'),
        task('A-3', { title: 'For project-x', class: 'class-x', project: 'project-x' }),
      ],
      question: { 'Q-1-first': ask({ text: 'A question?' }) },
    }));
    expect(events.map((e: Any) => e.data)).toMatchObject([
      { title: 'In [REDACTED:env-value]', from: 'waiting', to: 'review' },
      { commit: 'c1', branch: 'queue/A-1' },
      { finding: 'rev-core#1:M1', item: { key: 'rev-core#1:M1', status: 'closed', text: 'It is [REDACTED:env-value]' } },
      { title: 'For [REDACTED:env-value]', class: 'class-x', project: 'project-x' },
      { question: 'Q-1-first', type: 'question', text: 'A [REDACTED:env-value]?' },
    ]);
  } finally {
    SL.reset();
  }
});

it('a task first seen on hold, parked or with an open finding gives those events next to task.created', () => {
  const { events } = between(queueOf(), queueOf({
    tasks: [task('A-1'), task('A-2'), task('A-3', { hold: { reason: 'x' }, parked: { reason: 'y' }, review_items: [item('rev-core#1:M1'), item('rev-core#1:M2', { status: 'closed' })] })],
  }));
  expect(events.map((e: Any) => [e.name, e.task, e.data.kind ?? e.data.finding ?? null])).toEqual([
    ['task.created', 'A-3', null],
    ['task.on-hold', 'A-3', 'hold'],
    ['task.on-hold', 'A-3', 'parked'],
    ['review.finding-opened', 'A-3', 'rev-core#1:M1'],
  ]);
});

it.each([undefined, null, 'not a time'])('a file whose "changed" is %j: the event has the time of the look', (changed) => {
  const { copy } = QD.diff(null, seen(queueOf(), planOf({ id: 'PL-A' })));
  const next = seen({ ...queueOf({ tasks: [task('A-1', { status: 'running' }), task('A-2')] }), changed }, { ...planOf({ id: 'PL-A', title: 'New' }), changed });
  expect(QD.diff(copy, next, Date.parse(T1)).events.map((e: Any) => [e.name, e.time])).toEqual([['task.status-changed', T1], ['plan.changed', T1]]);
});

describe('acceptance 3: archiving a task gives no deleted event', () => {
  const OLD = '2026-01-01T10:00:00.000Z';
  const ended = queueOf({
    tasks: [task('A-1', { status: 'done', done: OLD, added_at: OLD, merge_commit: 'c1' }), task('A-2')],
    terminal_since: { 'A-1': OLD },
    question: { 'Q-1': ask({ added_at: OLD }) },
    resolved: ['Q-1'],
    resolutions: { 'Q-1': { time: OLD, answer: 'A', by: 'owner', logged: true } },
  });

  it('the queue\'s own archive pass moves a task and a question: no event, and none when they come back', () => {
    const folder = tempDir();
    const after = JSON.parse(JSON.stringify(ended));
    const moved = QA.archiveDone(after, { folder, days: 30, now: Date.parse(T1) });
    expect(moved).toMatchObject({ moved: ['A-1'], questions: ['Q-1'] });
    const r = between(ended, after);
    expect(r.events).toEqual([]);
    const back = JSON.parse(JSON.stringify(after));
    QA.restore(back, folder, ['A-1']);
    expect(back.tasks.map((o: Any) => o.id)).toContain('A-1');
    expect(QD.diff(r.copy, seen(back)).events).toEqual([]);
  });

  it('archived before its last status was seen: the status, never a deletion', () => {
    const { events } = between(queueOf(), queueOf({ tasks: [task('A-2')], archived: { 'A-1': 'done' } }));
    expect(short(events)).toEqual([['task.status-changed', 'A-1']]);
    expect(events[0].data).toMatchObject({ from: 'waiting', to: 'done' });
  });

  it('gone without the archive and back again: no event, not new; another task with that id is new', () => {
    const gone = between(queueOf(), queueOf({ tasks: [] }));
    expect(gone.events).toEqual([]);
    expect(QD.diff(gone.copy, seen(queueOf())).events).toEqual([]);
    expect(short(QD.diff(gone.copy, seen(queueOf({ tasks: [task('A-1', { added_at: T1 })] }))).events)).toEqual([['task.created', 'A-1']]);
  });
});

// ---- The files and the reader -------------------------------------------------------------------------------------------

const START = Date.parse(T0);
const OK = { exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null };
const FAIL = { ...OK, exit: 1 };

/** A project with a queue and plugins that watch (name -> events), a clock, and a stub that records each batch. */
function project(watch: Record<string, string[]>, queue: Any = queueOf()) {
  const root = tempDir();
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const p: Any = { root, folder, log: path.join(folder, 'times.jsonl'), file: path.join(folder, 'queue.json'), now: START, n: 0, sent: [], answer: () => OK };
  p.setHooks = (w: Record<string, string[]>) => {
    p.hooks = {};
    for (const [name, events] of Object.entries(w))
      for (const e of events) (p.hooks[e] ??= []).push({ plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`], timeoutSec: 5, required: false });
  };
  p.setHooks(watch);
  p.write = (q: Any) => {
    const at = new Date(p.now + ++p.n);
    fs.writeFileSync(p.file, JSON.stringify({ ...q, changed: at.toISOString() }));
    // The test's clock: two real writes can fall in one tick of the disk's clock, and look like one file.
    fs.utimesSync(p.file, at, at);
  };
  p.write(queue);
  p.pump = () => PP.makePump({ root, folder, log: p.log, hooks: () => p.hooks, now: () => p.now, runOne: async (w: Any, batch: Any) => (p.sent.push({ to: w.name, batch }), p.answer(w, batch)) });
  p.look = async (pump: Any, times = 1) => {
    let why = null;
    for (let i = 0; i < times; i++) {
      p.now += 10_000;
      why = pump.tick();
      await pump.settle();
    }
    return why;
  };
  p.events = (name: string) => p.sent.filter((s: Any) => s.to === name).flatMap((s: Any) => s.batch.events);
  p.got = (name: string) => short(p.events(name));
  return p;
}
const status = (s: string, more: Any = {}) => queueOf({ tasks: [task('A-1', { status: s, ...more }), task('A-2')] });
const RUNNING = [['task.status-changed', 'A-1']];

describe('failure paths: the queue file', () => {
  it('read gives null for a missing, half written or wrong file, and keeps a broken plan register apart', () => {
    const p = project({});
    const whole = fs.readFileSync(p.file, 'utf8');
    expect(QD.read(p.folder)).toMatchObject({ whole: true, plans: { entries: [] } });
    for (const bad of [whole.slice(0, 40), '', '{}', '[]', 'null', '{"tasks":{}}']) {
      fs.writeFileSync(p.file, bad);
      expect(QD.read(p.folder), bad).toBeNull();
    }
    fs.rmSync(p.file);
    expect(QD.read(p.folder)).toBeNull();
    fs.writeFileSync(p.file, `﻿${whole}`);
    fs.writeFileSync(path.join(p.folder, 'plans.json'), '{"entries":[');
    expect(QD.read(p.folder)).toMatchObject({ whole: false, plans: null });
    const locked = { ...fs, readFileSync: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); } };
    expect(QD.read(p.folder, locked)).toBeNull();
  });

  it('half written: no event at that look, and the change comes at the next one', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.write(status('running'));
    const whole = fs.readFileSync(p.file, 'utf8');
    fs.writeFileSync(p.file, whole.slice(0, whole.length / 2));
    await p.look(pump, 2);
    fs.rmSync(p.file);
    await p.look(pump);
    expect(p.sent).toEqual([]);
    fs.writeFileSync(p.file, whole);
    await p.look(pump, 2);
    expect(p.got('all')).toEqual(RUNNING);
  });

  it('a plan register that cannot be read, or is suddenly empty, gives no plan event and does not hold the tasks back', async () => {
    const p = project({ all: ['*'] });
    const plans = path.join(p.folder, 'plans.json');
    const put = (...entries: Any[]) => fs.writeFileSync(plans, JSON.stringify(planOf(...entries)));
    put({ id: 'PL-A' }, { id: 'PL-B' });
    const pump = p.pump();
    await p.look(pump);
    fs.writeFileSync(plans, '{"entries":[');
    p.write(status('running'));
    await p.look(pump);
    fs.rmSync(plans);
    await p.look(pump);
    expect(p.got('all')).toEqual(RUNNING);
    put({ id: 'PL-A' }, { id: 'PL-B', priority: 'now' });
    await p.look(pump);
    expect(p.events('all').slice(1).map((e: Any) => [e.name, e.data.plan])).toEqual([['plan.changed', 'PL-B']]);
  });

  it('no last copy, or a broken one: it starts from now, without the tasks that are there already', async () => {
    const p = project({ all: ['*'] });
    await p.look(p.pump(), 2);
    expect(p.sent).toEqual([]);
    const copy = path.join(p.folder, 'plugin-events', 'all.queue');
    expect(fs.existsSync(copy)).toBe(true);
    fs.writeFileSync(copy, '{"from":');
    p.write(status('running'));
    const pump = p.pump();
    await p.look(pump, 2);
    expect(p.sent).toEqual([]);
    p.write(status('review'));
    await p.look(pump);
    expect(p.events('all').map((e: Any) => e.data.from)).toEqual(['running']);
  });

  it('isCopy takes what diff gives, also after its file, and nothing of another version or shape', () => {
    const { copy } = QD.diff(null, seen(queueOf({ question: { 'Q-1': ask() } }), planOf({ id: 'PL-A' })));
    expect(QD.isCopy(copy)).toBe(true);
    expect(QD.isCopy(JSON.parse(JSON.stringify(copy)))).toBe(true);
    expect(QD.isCopy({ ...copy, plans: null })).toBe(true); // the plan register was never read
    const { findings: _, ...noFindings } = copy.tasks['A-1'];
    const bad: Any[] = [
      null, undefined, [], 'x', {},
      { ...copy, v: copy.v + 1 }, { ...copy, v: undefined }, { ...copy, mark: null },
      { ...copy, tasks: [] }, { ...copy, tasks: { 'A-1': null } }, { ...copy, tasks: { ...copy.tasks, 'A-1': noFindings } },
      { ...copy, archived: null }, { ...copy, open: {} }, { ...copy, resolved: undefined }, { ...copy, plans: [] }, { ...copy, plans: undefined },
    ];
    for (const c of bad) expect(QD.isCopy(c), JSON.stringify(c)).toBe(false);
  });

  it.each<[string, (saved: Any) => Any]>([
    ['another version', (s) => ({ ...s, copy: { ...s.copy, v: s.copy.v + 1 } })],
    ['another start', (s) => ({ ...s, from: s.from - 1 })],
    ['a task without its findings', (s) => ({ ...s, copy: { ...s.copy, tasks: { ...s.copy.tasks, 'A-1': { status: 'waiting' } } } })],
  ])('a last copy that is whole JSON but has %s: it starts from now and sends no event', async (_name, change) => {
    const p = project({ all: ['*'] });
    await p.look(p.pump());
    const file = path.join(p.folder, 'plugin-events', 'all.queue');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify(change(saved)));
    p.write(status('running'));
    const pump = p.pump();
    await p.look(pump, 2);
    expect(p.sent).toEqual([]);
    // The bad copy is replaced by the queue as it is now.
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ from: saved.from, copy: { v: saved.copy.v, tasks: { 'A-1': { status: 'running', findings: [] } } } });
    p.write(status('review'));
    await p.look(pump);
    expect(p.events('all').map((e: Any) => e.data.from)).toEqual(['running']);
  });
});

describe('the reader gives queue events', () => {
  it('to the plugins that watch them, once, next to the log rows, and never writes the queue file or takes its lock', async () => {
    const p = project({ all: ['*'], merges: ['task.merged'], asks: ['question.*'], gates: ['gate.*'] });
    const pump = p.pump();
    await p.look(pump);
    fs.appendFileSync(p.log, `${JSON.stringify({ time: T0, event: 'gate', track: 'A-1' })}\n`);
    p.write({ ...status('done', { merge_commit: 'c1' }), question: { 'Q-1': ask() } });
    const before = [fs.readFileSync(p.file, 'utf8'), fs.statSync(p.file).mtimeMs];
    await p.look(pump, 3);
    expect(p.got('all')).toEqual([['gate.finished', 'A-1'], ['task.status-changed', 'A-1'], ['task.merged', 'A-1'], ['question.opened', 'A-1']]);
    expect(p.got('merges')).toEqual([['task.merged', 'A-1']]);
    expect(p.got('asks')).toEqual([['question.opened', 'A-1']]);
    expect(p.got('gates')).toEqual([['gate.finished', 'A-1']]);
    expect([fs.readFileSync(p.file, 'utf8'), fs.statSync(p.file).mtimeMs]).toEqual(before);
    expect(fs.readdirSync(p.folder).sort()).toEqual(['plugin-events', 'queue.json', 'times.jsonl']);
    // Only the plugins that watch the queue have a copy.
    expect(fs.readdirSync(path.join(p.folder, 'plugin-events')).filter((f) => f.endsWith('.queue')).sort()).toEqual(['all.queue', 'asks.queue', 'merges.queue']);
  });

  it('a change while no reader ran comes when the next one starts', async () => {
    const p = project({ all: ['*'] });
    const first = p.pump();
    await p.look(first);
    first.close();
    p.write(status('running'));
    await p.look(p.pump());
    expect(p.got('all')).toEqual(RUNNING);
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual(RUNNING);
  });

  it('a reader that is killed before the plugin took the batch: the next one sends the same events with the same ids', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.write(status('running', { value: 9 }));
    p.answer = () => new Promise(() => {}); // the kill: no answer ever comes
    p.now += 10_000;
    pump.tick();
    await new Promise((r) => setImmediate(r));
    p.answer = () => OK;
    await p.look(p.pump());
    const [a, b] = p.sent.map((s: Any) => s.batch.events);
    expect(short(a)).toEqual([['task.priority-changed', 'A-1'], ['task.status-changed', 'A-1']]);
    expect(b).toEqual(a);
  });

  it('killed between the two batches of one look: the events of that look come again, none is lost', async () => {
    const many = (s: string) => queueOf({ tasks: Array.from({ length: 250 }, (_, i) => task(`B-${i}`, { status: s })) });
    const p = project({ all: ['*'] }, many('waiting'));
    const pump = p.pump();
    await p.look(pump);
    p.write(many('running'));
    await p.look(pump);
    expect(p.sent.map((s: Any) => s.batch.events.length)).toEqual([200]);
    p.sent = [];
    await p.look(p.pump(), 2);
    expect(p.sent.map((s: Any) => s.batch.events.length)).toEqual([200, 50]);
  });

  /** The queue with these tasks running, and one look after `ms`. */
  const step = async (p: Any, pump: Any, ms: number, ...running: string[]) => {
    p.now += ms;
    p.write(queueOf({ tasks: ['A-1', 'A-2', 'A-3'].map((id) => task(id, running.includes(id) ? { status: 'running' } : {})) }));
    pump.tick();
    await new Promise((r) => setImmediate(r));
  };

  it('killed during a batch while changes from two looks waited: what was sent comes again with the same ids', async () => {
    const p = project({ all: ['*'] }, queueOf({ tasks: [task('A-1'), task('A-2'), task('A-3')] }));
    const pump = p.pump();
    await p.look(pump);
    await step(p, pump, 2_000, 'A-1'); // sent at once; the next batch waits 5 seconds
    p.answer = () => new Promise(() => {}); // the kill: no answer ever comes
    await step(p, pump, 2_000, 'A-1', 'A-2');
    await step(p, pump, 4_000, 'A-1', 'A-2', 'A-3');
    const killed = p.sent.at(-1).batch.events;
    expect(p.sent).toHaveLength(2);
    p.sent = [];
    p.answer = () => OK;
    await p.look(p.pump(), 3);
    expect(p.got('all')).toEqual([['task.status-changed', 'A-2'], ['task.status-changed', 'A-3']]);
    const again = p.events('all').map((e: Any) => e.id);
    for (const e of killed) expect(again, e.task).toContain(e.id);
    expect(short(killed)).toEqual([['task.status-changed', 'A-2']]);
  });

  it('a batch that ended where the look changed is followed by the next one at the next look, so changes do not pile up', async () => {
    const p = project({ all: ['*'] }, queueOf({ tasks: [task('A-1'), task('A-2'), task('A-3')] }));
    const pump = p.pump();
    await p.look(pump);
    await step(p, pump, 2_000, 'A-1');
    await step(p, pump, 2_000, 'A-1', 'A-2');
    await step(p, pump, 4_000, 'A-1', 'A-2', 'A-3');
    p.now += 2_000;
    pump.tick();
    await pump.settle();
    expect(p.sent.map((s: Any) => short(s.batch.events))).toEqual(['A-1', 'A-2', 'A-3'].map((id) => [['task.status-changed', id]]));
  });

  describe('the copy a batch was compared from is on disk while the batch is sent', () => {
    const three = (more: Any = {}) => ['A-1', 'A-2', 'A-3'].map((id) => task(id, more));
    /** A look at a queue that was written, but where nothing a plugin hears about changed. */
    const quietStep = async (p: Any, pump: Any, ms: number, ...running: string[]) => {
      p.now += ms;
      p.write(queueOf({ tasks: three().map((o) => ({ ...o, title: 'New title', ...(running.includes(o.id) ? { status: 'running' } : {}) })) }));
      pump.tick();
      await new Promise((r) => setImmediate(r));
    };
    /** The reader was killed during its last batch: does the next one send that batch again as it was? */
    const sameAgain = async (p: Any, id: string) => {
      const killed = p.sent.at(-1).batch.events;
      expect(short(killed)).toEqual([['task.status-changed', id]]);
      p.sent = [];
      p.answer = () => OK;
      await p.look(p.pump(), 2);
      expect(p.events('all').map((e: Any) => e.id)).toEqual(killed.map((e: Any) => e.id));
    };
    const hang = () => new Promise(() => {}); // the kill: no answer ever comes

    it('a write without events before the change, then a kill', async () => {
      const p = project({ all: ['*'] }, queueOf({ tasks: three() }));
      const pump = p.pump();
      await p.look(pump);
      await quietStep(p, pump, 2_000);
      p.answer = hang;
      await step(p, pump, 2_000, 'A-1');
      await sameAgain(p, 'A-1');
    });

    it('a look without events between two looks that wait, then a kill after the first batch', async () => {
      const p = project({ all: ['*'] }, queueOf({ tasks: three() }));
      const pump = p.pump();
      await p.look(pump);
      await step(p, pump, 2_000, 'A-1'); // sent at once; the next batch waits 5 seconds
      await step(p, pump, 1_000, 'A-1', 'A-2');
      await quietStep(p, pump, 1_000, 'A-1', 'A-2');
      await step(p, pump, 1_000, 'A-1', 'A-2', 'A-3');
      p.now += 2_000;
      pump.tick();
      await pump.settle();
      expect(p.got('all')).toEqual([['task.status-changed', 'A-1'], ['task.status-changed', 'A-2']]);
      p.answer = hang;
      p.now += 2_000;
      pump.tick();
      await new Promise((r) => setImmediate(r));
      await sameAgain(p, 'A-3');
    });

    it('when the copy cannot be saved the batch waits, and goes at the first look where it can', async () => {
      const p = project({ all: ['*'] }, queueOf({ tasks: three() }));
      const pump = p.pump();
      await p.look(pump);
      const dir = path.join(p.folder, 'plugin-events');
      fs.renameSync(dir, `${dir}-away`);
      fs.writeFileSync(dir, 'in the way');
      await quietStep(p, pump, 2_000);
      p.answer = hang;
      await step(p, pump, 2_000, 'A-1');
      for (let i = 0; i < 2; i++) {
        p.now += 10_000;
        expect(pump.tick()).toBeNull();
        await new Promise((r) => setImmediate(r));
      }
      expect(p.sent).toEqual([]);
      fs.rmSync(dir);
      fs.renameSync(`${dir}-away`, dir);
      p.now += 2_000;
      pump.tick();
      await new Promise((r) => setImmediate(r));
      expect(p.sent).toHaveLength(1);
      await sameAgain(p, 'A-1');
    });

    it('a plugin that stops watching the queue and takes it up again during a run, then a kill', async () => {
      const p = project({ all: ['*'] }, queueOf({ tasks: three() }));
      const pump = p.pump();
      await p.look(pump);
      p.answer = hang;
      await step(p, pump, 2_000, 'A-1');
      for (const events of [['gate.*'], ['*']]) {
        p.setHooks({ all: events });
        p.now += 2_000;
        pump.tick();
      }
      await sameAgain(p, 'A-1');
    });

    it('a run that ends after the plugin was turned off and on again does not write over the new start', async () => {
      const p = project({ all: ['*'] }, queueOf({ tasks: three() }));
      const pump = p.pump();
      await p.look(pump);
      let end: (r: Any) => void = () => {};
      p.answer = () => new Promise((r) => (end = r));
      await step(p, pump, 2_000, 'A-1');
      PP.dropState(p.folder, 'all');
      const { from } = PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now + 1 });
      end(OK);
      await pump.settle();
      expect(PP.readState(p.folder, 'all').from).toBe(from);
      expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'plugin-events', 'all.queue'), 'utf8')).from).toBe(from);
      p.answer = () => OK;
      p.sent = [];
      await step(p, pump, 6_000, 'A-1', 'A-2');
      expect(p.got('all')).toEqual([['task.status-changed', 'A-2']]);
    });
  });

  it('a batch that keeps failing is left out, and the next change still comes', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.write(status('running'));
    p.answer = () => FAIL;
    await p.look(pump, 4);
    p.answer = () => OK;
    p.write(status('review'));
    await p.look(pump, 2);
    expect(p.sent.at(-1).batch).toMatchObject({ dropped: 1, events: [{ data: { from: 'running', to: 'review' } }] });
  });

  it('enable starts from the queue as it is then, and turned off means forgotten', async () => {
    const p = project({ all: ['*'] });
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now });
    p.write(status('running')); // before the first reader
    await p.look(p.pump());
    expect(p.got('all')).toEqual(RUNNING);
    PP.dropState(p.folder, 'all');
    expect(fs.readdirSync(path.join(p.folder, 'plugin-events'))).toEqual([]);
    p.write(status('review'));
    await p.look(p.pump(), 2);
    expect(p.got('all')).toEqual(RUNNING);
  });

  it('enable starts a paused plugin again also when its copy of the queue cannot be written', async () => {
    const p = project({ all: ['*'] });
    await p.look(p.pump());
    const dir = path.join(p.folder, 'plugin-events');
    const state = path.join(dir, 'all.json');
    fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), paused: { reason: 'x' } }));
    fs.rmSync(path.join(dir, 'all.queue'));
    fs.mkdirSync(path.join(dir, 'all.queue', 'in the way'), { recursive: true });
    p.now += 1;
    PP.startFromNow({ folder: p.folder, log: p.log, name: 'all', now: p.now });
    expect(PP.readState(p.folder, 'all')).toMatchObject({ from: p.now, paused: null });
    fs.rmSync(path.join(dir, 'all.queue'), { recursive: true });
    const pump = p.pump();
    await p.look(pump);
    p.write(status('running'));
    await p.look(pump);
    expect(p.got('all')).toEqual(RUNNING);
  });

  it('a change that is no event for the plugin moves its copy: it is saved, and a later reader does not see it again', async () => {
    const p = project({ merges: ['task.merged'] });
    const pump = p.pump();
    await p.look(pump);
    p.write(status('review'));
    await p.look(pump, 4);
    expect(p.sent).toEqual([]);
    const saved = JSON.parse(fs.readFileSync(path.join(p.folder, 'plugin-events', 'merges.queue'), 'utf8'));
    expect(saved.copy.tasks['A-1'].status).toBe('review');
    p.setHooks({ merges: ['task.*'] });
    const next = p.pump();
    await p.look(next, 2);
    expect(p.sent).toEqual([]);
    p.write(status('done', { merge_commit: 'c1' }));
    await p.look(next);
    expect(p.events('merges').map((e: Any) => [e.name, e.data.from ?? null])).toEqual([['task.status-changed', 'review'], ['task.merged', null]]);
  });

  it('a plugin that stops watching the queue and takes it up again gets nothing from between', async () => {
    const p = project({ all: ['task.*'] });
    const pump = p.pump();
    await p.look(pump);
    p.setHooks({ all: ['gate.*'] });
    p.write(status('running'));
    await p.look(pump, 5);
    expect(fs.existsSync(path.join(p.folder, 'plugin-events', 'all.queue'))).toBe(false);
    p.setHooks({ all: ['task.*'] });
    await p.look(pump, 2);
    expect(p.sent).toEqual([]);
    p.write(status('review'));
    await p.look(pump);
    expect(p.events('all').map((e: Any) => e.data.from)).toEqual(['running']);
  });

  it('a change in the queue keeps the reader going, 15 quiet minutes end it', async () => {
    const p = project({ all: ['*'] });
    const pump = p.pump();
    await p.look(pump);
    p.now += PP.QUIET_MS - 20_000;
    p.write(status('running'));
    await p.look(pump);
    p.now += PP.QUIET_MS - 20_000;
    expect(await p.look(pump)).toBeNull();
    p.now += PP.QUIET_MS;
    expect(await p.look(pump)).toBe('quiet');
  });
});
