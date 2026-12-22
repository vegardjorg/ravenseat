// =============================================================
// queueBoardHarbor.test.ts (BOARD-UI-HARBOR-1): the pure parts of the wide board's additions, with no DOM and no process.
//   - views.js overviewNumbers: a number the board has no data for is null ("not measured"), never 0
//   - decide.js inboxDay, inboxGroups: a decision without a time goes under Older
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

const cut = (file: string, ...names: string[]) => {
  const src = readFileSync(join(CLIENT, file), 'utf8');
  const parts = names.map((n) => new RegExp(`\\r?\\nfunction ${n}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0] ?? '');
  // eslint-disable-next-line no-new-func
  return new Function(`const QUICK_DAY_MS = 86400000;\n${parts.join('\n')}\nreturn { ${names.join(', ')} };`)();
};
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
});

describe('progressOf', () => {
  it('reviews in Review and wiring anywhere, as done of total; nothing without data', () => {
    const k = { reviews: { done: 1, total: 3 }, wiring_open: ['w'], wiring_total: 2 };
    expect(progressOf(k, 'review')).toEqual([{ label: 'reviews', done: 1, total: 3 }, { label: 'wiring', done: 1, total: 2 }]);
    expect(progressOf(k, 'inProgress')).toEqual([{ label: 'wiring', done: 1, total: 2 }]);
    expect(progressOf({ reviews: null }, 'review')).toEqual([]);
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
