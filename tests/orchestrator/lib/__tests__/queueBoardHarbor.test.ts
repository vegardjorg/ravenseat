// =============================================================
// queueBoardHarbor.test.ts (BOARD-UI-HARBOR-1): the pure parts of the wide board's additions, with no DOM and no process.
//   - views.js overviewNumbers: a number the board has no data for is null ("not measured"), never 0
//   - decide.js inboxDay, inboxGroups, inboxFacts, inboxRow: the day group, the time of each kind, and the New dot
//   - cards.js progressOf: reviews and wiring as done of total
//   - timelineLayout.js: rows by status with the count in the title, and an axis that fills the chosen range
//   - queueBoard.js: the question's added_at and the card's wiring_total reach the board
// The drawn parts run in tools/board-qa/flows/tabs.mjs.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import { CLIENT } from './boardClient';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib/';
const TL = require(`${LIB}timelineLayout.js`);
const search = require(`${LIB}boardSearch.js`);
const { board } = require(`${LIB}queueBoard.js`);

const cutWith = (globals: Record<string, unknown>, file: string, ...names: string[]) => {
  const src = readFileSync(join(CLIENT, file), 'utf8');
  const parts = names.map((n) => new RegExp(`\\r?\\nfunction ${n}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0] ?? '');
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(globals), `const QUICK_DAY_MS = 86400000;\n${parts.join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(globals));
};
const cut = (file: string, ...names: string[]) => cutWith({}, file, ...names);
const { overviewNumbers } = cut('board/views.js', 'overviewNumbers');
const { inboxDay, inboxGroups } = cut('board/decide.js', 'inboxDay', 'inboxGroups');
const { progressOf } = cut('board/cards.js', 'progressOf');

const now = new Date(2026, 11, 22, 12, 0).getTime();
const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();

describe('overviewNumbers', () => {
  it('counts running, blocked, waiting and done in the last 7 days', () => {
    const columns = {
      queue: [{ status: 'waiting', ready: false }, { status: 'waiting', ready: true }],
      batch: [{ status: 'waiting', ready: false }], // waits to be packed, not blocked
      inProgress: [{ status: 'running' }, { status: 'picked' }],
      built: [{ status: 'done', done: ago(24) }, { status: 'done', done: ago(24 * 8) }],
    };
    expect(overviewNumbers({ columns, inbox: {} }, 3, search, now)).toEqual({ running: 1, waiting: 3, done7: 1, blocked: 1 });
  });
  it('no data is null, never 0; done tasks that are only older than 7 days are a real 0', () => {
    expect(overviewNumbers({}, 0, search, now)).toEqual({ running: null, waiting: null, done7: null, blocked: null });
    expect(overviewNumbers({ columns: { built: [{ status: 'done' }] } }, 0, search, now).done7).toBeNull();
    expect(overviewNumbers({ columns: { built: [{ done: ago(24 * 9) }] } }, 0, search, now).done7).toBe(0);
  });
});

describe('the Decisions list by day', () => {
  it('today, yesterday and older by the calendar day; no or a broken time is older', () => {
    expect([ago(1), ago(13), ago(48), null, 'soon'].map((at) => inboxDay(at, now))).toEqual(['today', 'yesterday', 'older', 'older', 'older']);
  });
  it('newest first in each group, the one without a time last, empty groups left out', () => {
    const groups = inboxGroups([{ id: 'x', at: null }, { id: 'a', at: ago(3) }, { id: 'b', at: ago(1) }, { id: 'c', at: ago(90) }], now);
    expect(groups.map((g: any) => [g.title, g.rows.map((r: any) => r.id)])).toEqual([['Today', ['b', 'a']], ['Older', ['c', 'x']]]);
  });

  // The row drawn into plain objects: is the New dot on it?
  const isNew = (at: string | null, visit: number | null) => {
    const el = (tag: string, attrs: any, ...children: any[]) => ({ tag, class: attrs?.class ?? '', children: children.flat(Infinity) });
    const { inboxRow } = cutWith({ el, lastVisitCut: () => visit, age: () => '1 h' }, 'board/decide.js', 'inboxRow');
    const all = (n: any): any[] => [n, ...(n?.children ?? []).flatMap(all)];
    const dot = all(inboxRow({ item: { key: 'decide:Q', id: 'Q', title: 'Ship?' }, at, project: null }, null)).find((n) => n?.class?.startsWith('decide-inbox-dot'));
    return dot.class.split(' ').includes('new');
  };
  it('New: only what came after the last visit', () => {
    expect([ago(1), ago(5), null, 'soon'].map((at) => isNew(at, now - 2 * 3_600_000))).toEqual([true, false, false, false]);
  });
  it('without a last visit nothing is New, as in the preset view', () => {
    expect(isNew(ago(1), null)).toBe(false);
  });

  it('each kind takes its time from its own source, and the project with it', () => {
    const card = (k: object) => ({ k: { project: 'ui', added_at: 'added', start: 'started', ...k } });
    const t = {
      data: { inbox: { question: [{ sp: 'Q-1', added_at: 'asked', projects: ['auth', 'ui'] }, { sp: 'Q-2' }], stuck: [{ id: 'S-1', stop: { from: 'stopped' } }, { id: 'S-2' }] } },
      perId: new Map([['T-1', card({ done: 'done', delivered: 'delivered' })], ['S-1', card({ delivered: 'delivered' })], ['S-2', card({ delivered: 'delivered' })], ['S-3', card({})]]),
    };
    const { inboxFacts } = cutWith({ t }, 'board/decide.js', 'inboxFacts');
    const at = (verb: string, id: string) => inboxFacts({ verb, id });
    expect(at('decide', 'Q-1')).toEqual({ at: 'asked', project: 'auth' });
    expect(at('approve', 'T-1')).toEqual({ at: 'added', project: 'ui' });
    expect(at('check', 'T-1')).toEqual({ at: 'done', project: 'ui' });
    expect(at('unstick', 'S-1').at).toBe('stopped'); // the stop first,
    expect(at('unstick', 'S-2').at).toBe('delivered'); // then the delivery,
    expect(at('unstick', 'S-3').at).toBe('started'); // then the start
    expect(at('decide', 'Q-2')).toEqual({ at: null, project: null });
    expect(at('check', 'gone')).toEqual({ at: null, project: null });
  });
});

describe('progressOf', () => {
  it('reviews in Review and wiring anywhere, as done of total; nothing without data', () => {
    const k = { reviews: { done: 1, total: 3 }, wiring_open: ['w'], wiring_total: 2 };
    expect(progressOf(k, 'review')).toEqual([{ label: 'reviews', done: 1, total: 3 }, { label: 'wiring', done: 1, total: 2 }]);
    expect(progressOf(k, 'inProgress')).toEqual([{ label: 'wiring', done: 1, total: 2 }]);
    expect(progressOf({ reviews: null }, 'review')).toEqual([]);
  });
  it('an older state without wiring_total counts the open items; done stops at total; no reviewers is no bar', () => {
    expect(progressOf({ wiring_open: ['a', 'b'] }, 'review')).toEqual([{ label: 'wiring', done: 0, total: 2 }]);
    expect(progressOf({ reviews: { done: 4, total: 3 } }, 'review')).toEqual([{ label: 'reviews', done: 3, total: 3 }]);
    expect(progressOf({ reviews: { done: 0, total: 0 } }, 'review')).toEqual([]);
  });
});

describe('the Timeline by status and range', () => {
  const at = (h: number) => new Date(now + h * 3_600_000).toISOString();
  const d = {
    ran: [{ id: 'D', start: at(-5), end: at(-3) }],
    schedule: {
      now: at(0),
      tasks: [
        { id: 'R', running: true, status: 'running', start: at(-1), end: at(1) },
        { id: 'W', start: at(4), end: at(5), waits_on_you: true },
        { id: 'P', start: at(1), end: at(2) },
        { id: 'Q', start: at(200), end: at(201) },
      ],
    },
  };
  it('one row per status with its count; a task after the range is counted, not drawn', () => {
    const rows = TL.buildRows(d, { by: 'status', horizonDays: 3 });
    expect(rows.map((r: any) => r.title)).toEqual(['Done, last day (1)', 'Running (1)', 'Waiting on you (1)', 'Planned (2)']);
    expect(rows[3].items.map((x: any) => x.id)).toEqual(['P']);
    expect(rows[3].later).toBe(1);
  });
  it('a task whose agent stopped is in In review or On hold only, not in Done or Running', () => {
    const task = (id: string, status: string) => ({ id, running: true, status, start: at(-4), end: at(1) });
    const stopped = {
      ran: d.ran,
      stops: {
        V: { parked: null, ended: at(-1), delivered: at(-1), open: false },
        H: { parked: { at: at(-2), to: null, reason: 'waits' }, ended: at(-2), delivered: null, open: false },
        R: { parked: null, ended: null, delivered: null, open: true },
      },
      schedule: { now: at(0), tasks: [task('V', 'review'), task('H', 'running'), task('R', 'running')] },
    };
    const rows = TL.buildRows(stopped, { by: 'status', horizonDays: 3 });
    expect(rows.map((r: any) => [r.title, r.items.map((x: any) => x.id)])).toEqual([
      ['Done, last day (1)', ['D']],
      ['Running (1)', ['R']],
      ['In review (1)', ['V']],
      ['On hold (1)', ['H']],
    ]);
  });
  it('fill: the axis spans the whole range even when the plan is short', () => {
    const span = (o: object) => { const w = TL.windowOf({ schedule: { now: at(0), tasks: [] } }, o); return (w.to - w.now) / 86_400_000; };
    expect(span({ horizonDays: 31, fill: true })).toBe(31);
    expect(span({ horizonDays: 31 })).toBeLessThan(1);
  });
});

describe('the state carries what the lists read', () => {
  it('added_at on a question, wiring_total on a card with open wiring', () => {
    const q = {
      tasks: [{ id: 'A-1', status: 'review', class: 'K', wiring: [{ id: 'w1', status: 'open', text: 'x' }, { id: 'w2', status: 'done', text: 'y' }] }],
      question: { 'Q-1': { type: 'question', text: 'Ship?', added_at: ago(2) } },
    };
    const b = board(q, { now });
    expect(b.inbox.question[0].added_at).toBe(ago(2));
    expect(b.columns.review[0].wiring_total).toBe(2);
  });
});
