// =============================================================
// flowBoard.test.ts (FLOW-BOARD-1): two figures for information only.
//   - the board's flow line: building, waiting for tests, ready to merge, needs you, ready to start
//   - how a focus moved since it was set: planned, done, left, added after the start, removed
// Pure: the real board() and focus functions on a queue in memory, and the client's own functions on a small stand-in.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
const F = require('../../../../plugin/scripts/orchestrator/lib/logic/focus.js') as any;
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;

const START = '2026-12-01T10:00:00.000Z';
const LATER = '2026-12-02T10:00:00.000Z';
const NOW = Date.parse('2026-12-03T10:00:00.000Z');

const task = (id: string, own: object = {}): any => ({
  id,
  title: `Task ${id}`,
  domain: `d${id}`,
  class: 'K',
  value: 5,
  content_min: 30,
  status: 'waiting',
  depends_on: [],
  waiting_on: [],
  owned_files: [`file/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  added_by: 'test',
  added_at: START,
  ...own,
});
const queueOf = (tasks: any[], own: object = {}): any => ({
  created: START,
  limits: { maxConcurrent: 9, maxDPlus: 9, maxPerDomain: 9, maxDb: 9 },
  tasks,
  projects: {
    ex: { title: 'Example', prefixes: ['EX-'] },
    ot: { title: 'Other', prefixes: ['OT-'] },
  },
  areas: {},
  question: {},
  resolved: [],
  changelog: [],
  ...own,
});
const running = { status: 'running', started: LATER };
const review = { status: 'review', started: START, delivered: LATER };
const green = { gate_check: { ok: true, tip: 'a'.repeat(40) } };
const done = { status: 'done', done: LATER };

describe('the flow line', () => {
  const lanes = {
    lanes: [{ holders: [{ track: 'EX-2', kind: 'quick', ageSec: 5 }], waiters: [{ track: 'EX-3', kind: 'full', waitSec: 5 }] }],
  };
  const tasks = () => [
    task('EX-1', running),
    task('EX-2', running),
    task('EX-3', { ...review, ...green }), // green, but a gate is in line for it
    task('EX-4', { ...review, ...green }),
    task('EX-5', review), // no green gate yet
    task('EX-6', { ...review, ...green, delivery_state: 'awaiting_receive' }),
    task('EX-7', running), // stands on a permission prompt
    task('EX-8', { waiting_on: ['Q1'] }), // only an answer is missing
    task('EX-9', { waiting_on: ['Q1'], depends_on: ['EX-1'] }), // waits for another task too
    task('EX-10'),
    task('EX-11', { depends_on: ['EX-1'] }),
    task('EX-12', { status: 'proposed' }),
    task('EX-13', done),
    task('EX-14', { status: 'external', started: LATER }),
  ];
  const question = { Q1: { text: 'Which one?', recommendation: 'A' } };
  const option = { now: NOW, gateLanes: lanes, approval: [{ id: 'EX-7', tool: 'Bash', since: LATER }] };

  it('counts each active or ready task once, in one group', () => {
    const d = B.board(queueOf(tasks(), { question }), option);
    const { text, ...n } = d.flow;
    expect(n).toEqual({ building: 1, tests: 2, merge: 1, review: 2, you: 2, start: 1 });
    // Every task at work, in review or ready, and the one that only waits for an answer (EX-8): once each.
    const active = [...d.columns.inProgress, ...d.columns.review].filter((k: any) => k.status !== 'external').length;
    const ready = d.columns.queue.filter((k: any) => k.ready).length;
    expect(Object.values<number>(n).reduce((a, b) => a + b, 0)).toBe(active + ready + 1);
    expect(text).toBe('1 building, 2 waiting for tests, 2 in review, 1 ready to merge, 2 need you, 1 ready to start');
  });

  it('a task that both runs a gate and stands on the owner is counted only as needs you', () => {
    const d = B.board(queueOf([task('EX-2', running)]), { ...option, approval: [{ id: 'EX-2', tool: 'Bash', since: LATER }] });
    expect(d.flow.text).toBe('0 building, 0 waiting for tests, 0 ready to merge, 1 needs you, 0 ready to start');
  });

  it('a delivery is not ready to merge with an open HIGH, a reviewer missing, an open block or a PARTIAL delivery', () => {
    const of = (own: object, more: object = {}) => {
      const f = B.board(queueOf([task('EX-4', { ...review, ...green, ...own })]), { now: NOW, ...more }).flow;
      return [f.merge, f.review, f.you];
    };
    const reviews = (own: object) => ({ reviews: [{ id: 'EX-4', done: 2, total: 2, missing: [], high: 0, ...own }] });
    expect(of({}, reviews({}))).toEqual([1, 0, 0]);
    expect(of({}, reviews({ high: 1 }))).toEqual([0, 1, 0]);
    expect(of({}, reviews({ done: 1, missing: ['core'] }))).toEqual([0, 1, 0]);
    expect(of({ delivered_partial: true })).toEqual([0, 1, 0]);
    expect(of({ blocks: [{ code: 'merge-conflict', from: LATER }] })).toEqual([0, 1, 0]);
    expect(of({ blocks: [{ code: 'merge-guard', from: LATER }] })).toEqual([0, 0, 1]);
  });

  it('a delivery that stands still on an owner question needs you, by its open block or by the question alone', () => {
    const of = (own: object, more: object = {}) => {
      const f = B.board(queueOf([task('EX-4', { ...review, ...green, ...own })], { question, ...more }), { now: NOW }).flow;
      return [f.merge, f.review, f.you];
    };
    const block = { blocks: [{ code: 'owner-question', from: LATER, note: 'fix-round cap 3/3 (Q1)', registered: ['Q1'] }] };
    expect(of({ ...block, waiting_on: ['Q1'] })).toEqual([0, 0, 1]);
    expect(of(block)).toEqual([0, 0, 1]);
    expect(of({ waiting_on: ['Q1'] })).toEqual([0, 0, 1]);
    expect(of({ merge_waiting_on: ['Q1'] })).toEqual([0, 0, 1]);
    // Answered: the question holds nothing any more.
    expect(of({ waiting_on: ['Q1'] }, { resolved: ['Q1'] })).toEqual([1, 0, 0]);
  });

  it('a running task with an open question is still being built, and a waiting one blocked on the owner needs you', () => {
    const block = { blocks: [{ code: 'owner-question', from: LATER, by_hand: true }] };
    const tasks = [task('EX-1', { ...running, waiting_on: ['Q1'] }), task('EX-2', block), task('EX-3', { ...block, depends_on: ['EX-1'] })];
    const { building, you, start } = B.board(queueOf(tasks, { question }), { now: NOW }).flow;
    expect([building, you, start]).toEqual([1, 1, 0]);
  });
});

describe('how a focus moved since it was set', () => {
  const setUp = (tasks: any[], order = ['project:ex']) => {
    const queue = queueOf(tasks);
    expect(F.setFocus(queue, { order, set_by: 'test' }, START).error ?? []).toEqual([]);
    return queue;
  };
  const figures = (queue: any) => {
    const p = F.focusStatus(queue, { now: NOW }).progress;
    return p && [p.planned, p.done, p.left, p.added, p.removed];
  };
  const byId = (queue: any, id: string) => queue.tasks.find((o: any) => o.id === id);

  it('a task added to a focus area after the focus was set is counted as added after the start', () => {
    const queue = setUp([task('EX-1'), task('EX-2'), task('OT-1'), task('EX-3', { status: 'proposed' })]);
    expect(figures(queue)).toEqual([2, 0, 2, 0, 0]);
    queue.tasks.push(task('EX-4', { added_at: LATER }), task('OT-2', { added_at: LATER }));
    expect(figures(queue)).toEqual([2, 0, 2, 1, 0]);
    Object.assign(byId(queue, 'EX-1'), done);
    Object.assign(byId(queue, 'EX-4'), done);
    byId(queue, 'EX-2').status = 'cancelled';
    expect(figures(queue)).toEqual([2, 1, 0, 1, 1]);
    expect(F.focusStatus(queue, { now: NOW }).progress.text).toBe('planned 2, done 1, left 0, added after the start 1, removed 1');
  });

  it('a focus set before this change shows no such figure', () => {
    const queue = setUp([task('EX-1')]);
    delete queue.focus.planned;
    queue.tasks.push(task('EX-2', { added_at: LATER }));
    expect(figures(queue)).toBeNull();
    F.addFocusStep(queue, 'project:ot', { by: 'test', now: LATER });
    F.cleanFocus(queue, { now: LATER });
    expect(figures(queue)).toBeNull();
    expect(queue.focus).not.toHaveProperty('grown');
    expect(queue.focus).not.toHaveProperty('step_from');
  });

  it('an archived task counts by its own end state, and one that is gone counts as removed', () => {
    const queue = setUp([task('EX-1'), task('EX-2'), task('EX-3'), task('EX-4')]);
    queue.tasks = [byId(queue, 'EX-4')];
    queue.archived = { 'EX-1': 'done', 'EX-2': 'cancelled' };
    expect(figures(queue)).toEqual([4, 1, 1, 0, 2]);
  });

  it('focus clean keeps the figures, also when the finished tasks are archived after it', () => {
    const queue = setUp([task('EX-1'), task('OT-1')], ['project:ex', 'project:ot']);
    queue.tasks.push(task('EX-2', { added_at: LATER }));
    Object.assign(byId(queue, 'EX-1'), done);
    Object.assign(byId(queue, 'EX-2'), done);
    expect(figures(queue)).toEqual([2, 1, 1, 1, 0]);
    F.cleanFocus(queue, { by: 'test', now: LATER });
    expect(queue.focus.order).toEqual(['project:ot']);
    expect(figures(queue)).toEqual([2, 1, 1, 1, 0]);
    queue.tasks = [byId(queue, 'OT-1')];
    queue.archived = { 'EX-1': 'done', 'EX-2': 'done' };
    expect(figures(queue)).toEqual([2, 1, 1, 1, 0]);
  });

  it('the tasks of a step added later came after the start, without what was finished in it before', () => {
    const queue = setUp([task('EX-1'), task('OT-1'), task('OT-2', { status: 'done', done: '2026-12-01T12:00:00.000Z' })]);
    F.addFocusStep(queue, 'project:ot', { by: 'test', now: LATER });
    expect(queue.focus.order).toEqual(['project:ex', 'project:ot']);
    expect(figures(queue)).toEqual([1, 0, 1, 1, 0]);
  });

  it('an undo of focus add and of focus clean still works, and the figures follow', () => {
    const queue = setUp([task('EX-1'), task('OT-1')]);
    F.addFocusStep(queue, 'project:ot', { by: 'test', now: LATER });
    expect(figures(queue)).toEqual([1, 0, 1, 1, 0]);
    expect(L.undoEntry(queue, { by: 'test' }).error).toEqual([]);
    expect(queue.focus.order).toEqual(['project:ex']);
    expect(figures(queue)).toEqual([1, 0, 1, 0, 0]);
    F.addFocusStep(queue, 'project:ot', { by: 'test', now: LATER });
    queue.tasks.push(task('EX-2', { ...done, added_at: LATER }));
    Object.assign(byId(queue, 'EX-1'), done);
    F.cleanFocus(queue, { by: 'test', now: LATER });
    expect(queue.focus.order).toEqual(['project:ot']);
    expect(L.undoEntry(queue, { by: 'test' }).error).toEqual([]);
    expect(queue.focus.order).toEqual(['project:ex', 'project:ot']);
    expect(figures(queue)).toEqual([1, 1, 0, 2, 0]);
  });

  it('no task is held back and no question is asked because of the figures', () => {
    const queue = setUp([task('EX-1'), task('OT-1')]);
    queue.tasks.push(task('EX-2', { added_at: LATER }), task('EX-3', { ...running, added_at: LATER }));
    const plain = structuredClone(queue);
    delete plain.focus.planned;
    expect(figures(queue)).toEqual([1, 0, 1, 2, 0]);
    expect(figures(plain)).toBeNull();
    const seen = (q: any) => {
      const d = B.board(q, { now: NOW });
      return {
        next: L.selectNext(q, NOW).map((v: any) => v.id),
        ready: d.columns.queue.map((k: any) => [k.id, k.ready, k.blockers]),
        inbox: d.inbox,
        flow: d.flow,
        questions: q.question,
      };
    };
    expect(seen(queue).next).toContain('EX-2');
    expect(seen(queue)).toEqual(seen(plain));
    expect(queue.question).toEqual({});
  });
});

describe('what the board draws', () => {
  const views = readFileSync(join(CLIENT, 'board/views.js'), 'utf8');
  const fn = (name: string) => {
    const src = new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(views)?.[0];
    if (!src) throw new Error(`views.js has no function ${name}`);
    return src;
  };
  const el = (_: string, a: any) => ({ textContent: '', hidden: false, ...a });

  it('the focus line shows the figures, and an old focus nothing about them', () => {
    // eslint-disable-next-line no-new-func
    const focusCounts = new Function('el', 'focusEndBadges', `${fn('focusCounts')}\nreturn focusCounts;`)(el, () => []);
    const queue = queueOf([task('EX-1')]);
    F.setFocus(queue, { order: ['project:ex'], set_by: 'test' }, START);
    const texts = () => focusCounts(B.board(queue, { now: NOW }).focus).map((x: any) => x.text);
    expect(texts()).toContain('planned 1, done 0, left 1, added after the start 0, removed 0');
    queue.focus.to = '2026-12-31T00:00:00.000Z';
    expect(texts()).toContain('until 2026-12-31');
    delete queue.focus.planned;
    expect(texts().join()).not.toMatch(/planned|added after/);
  });

  it('the flow line is the text from the server, and hidden where the overview numbers are', () => {
    const t: any = { data: B.board(queueOf([task('EX-1')]), { now: NOW }) };
    const overviewRow = { hidden: false };
    const put: any[] = [];
    // eslint-disable-next-line no-new-func
    const draw = new Function('t', 'el', 'overviewRow', `let flowLine = null; const FLOW_TITLE = ''; ${fn('drawFlowLine')}\nreturn drawFlowLine;`)(t, el, overviewRow);
    const line = { before: (x: any) => put.push(x) };
    draw(line);
    draw(line);
    expect(put).toHaveLength(1);
    expect(put[0]).toMatchObject({ hidden: false, textContent: t.data.flow.text });
    overviewRow.hidden = true;
    draw(line);
    expect(put[0].hidden).toBe(true);
  });
});
