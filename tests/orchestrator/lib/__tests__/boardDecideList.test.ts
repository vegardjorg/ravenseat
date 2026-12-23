/* e2e-ok: the list, the open card, the focus and the drafts are followed through real redraws of the whole board */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardDecideList.test.ts (BOARD-DECIDE-LIST-1): Decisions in a PC window below 1200 px (queue-board/board/decide.js).
//   - The list with its filters comes first; a click opens one card, with Next and Back to the list.
//   - Opening a card never answers it, also not with a double click, Enter or a number key in the list.
//   - A half-written answer is kept through the list, a redraw and a change of width.
//   - The failure paths: the open question answered elsewhere, one question only, no questions.
//   - Since last seen by kind and the Decided lists: 10 rows, then Show all (board/longlist.js).
// The whole board runs in jsdom with a small synthetic queue; the width is what matchMedia answers.
// =============================================================
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { CLIENT, mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const base = () => ({
  ...T.board({ created: ago(0), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] }),
  gitError: null,
  logo: false,
  features: KK.features(KK.STANDARD),
});
/** A question; `min` minutes old, so the list (newest first) has them in the order given. */
const ask = (sp: string, min: number) => ({
  sp,
  type: 'question',
  text: `Text of ${sp}?`,
  recommendation: 'A',
  choices: [{ label: 'A', recommended: true }, { label: 'B' }],
  direct: [],
  count: 0,
  minutes: 0,
  focus: null,
  added_at: ago(min),
});
const room = (ids: string[], extra: object = {}) => {
  const data = base();
  return { ...data, ...extra, inbox: { ...data.inbox, question: ids.map((id, i) => ask(id, i + 1)), count: ids.length } };
};
const proposals = (ids: string[]) => {
  const task = (id: string) => ({ id, title: `Task ${id}`, domain: 'ui', class: 'K', status: 'proposed', depends_on: [], waiting_on: [], owned_files: [], added_at: ago(60) });
  return { ...base(), ...T.board({ created: ago(0), limits: {}, tasks: ids.map(task), projects: {}, areas: {}, question: [], resolutions: [], changelog: [] }) };
};

const state = { version: 'v0', data: room([]) as any };
let sinceAnswer: any = { on: false };
const posts: { path: string; body: any }[] = [];
let width = 960;
const media: { query: string; fns: (() => void)[] }[] = [];
const matches = (query: string) => {
  const min = /min-width:\s*([\d.]+)px/.exec(query);
  const max = /max-width:\s*([\d.]+)px/.exec(query);
  return (!!min || !!max) && (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
};
const resize = async (to: number) => {
  const before = media.map((m) => matches(m.query));
  width = to;
  media.forEach((m, i) => before[i] !== matches(m.query) && m.fns.forEach((f) => f()));
  await flush();
};

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const q = (s: string) => document.querySelector(s) as HTMLElement | null;
const all = (s: string) => [...document.querySelectorAll(s)] as HTMLElement[];
const cards = () => all('.decide-card').map((c) => c.dataset.key);
const rows = () => all('.decide-inbox-row').map((r) => r.dataset.row);
const row = (id: string) => q(`.decide-inbox-row[data-row="decide:${id}"]`)!;
const field = () => document.getElementById('decide-text') as HTMLTextAreaElement | null;
const press = async (s: string) => {
  q(s)!.click();
  await flush();
};
const BACK = '[data-focus="decide-back"]';
const NEXT = '[data-focus="decide-next"]';
const key = async (k: string) => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  await flush();
};
let versions = 0;
const poll = async (data: any) => {
  state.version = `v${++versions}`;
  state.data = data;
  window.dispatchEvent(new Event('focus'));
  await flush();
};
/** Opens the room anew with this data at this width. */
const enter = async (data: any, at = 960) => {
  await press('#room-queue');
  await resize(at);
  await poll(data);
  posts.length = 0;
  await press('#show-decisions');
};
const write = (text: string) => {
  field()!.value = text;
  field()!.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeAll(async () => {
  resetBoardWindow();
  mountBoard({
    scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
    before() {
      const w = window as any;
      w.matchMedia = (query: string) => {
        const m = { query, fns: [] as (() => void)[] };
        media.push(m);
        return {
          get matches() {
            return matches(query);
          },
          addEventListener: (_: string, f: () => void) => m.fns.push(f),
          removeEventListener() {},
        };
      };
      w.fetch = async (path: string, init: any = {}) => {
        if (init.method === 'POST') posts.push({ path, body: JSON.parse(init.body ?? 'null') });
        const answer = path.startsWith('/api/state')
          ? path.includes(`version=${state.version}`)
            ? { version: state.version, unchanged: true }
            : state
          : path.startsWith('/api/since')
            ? sinceAnswer
            : { ok: true, message: 'ok', info: [] };
        return { ok: true, status: 200, json: async () => answer };
      };
    },
  });
  await flush();
}, 60_000);
afterAll(() => resetBoardWindow());

describe('Below 1200 px: the list first, one card at a time', () => {
  it('shows the list with its filters and no card; a click opens that one card', async () => {
    await enter(room(['A-1', 'A-2', 'A-3']));
    expect(rows()).toEqual(['decide:A-1', 'decide:A-2', 'decide:A-3']);
    expect(all('.decide-inbox-tabs button').map((b) => b.textContent)).toEqual(['All 3', 'Decide 3']);
    expect(cards()).toEqual([]);
    // The list stands right after the head, before everything else in the room.
    expect(q('.decide-head')!.nextElementSibling).toBe(q('.decide-inbox'));
    await press('[data-row="decide:A-2"]');
    expect(cards()).toEqual(['decide:A-2']);
    expect(rows()).toEqual([]);
    expect((document.activeElement as HTMLElement).dataset.key).toBe('decide:A-2');
  });

  it('Next goes on in the order of the list and stops at the last; Back returns to the row', async () => {
    await enter(room(['B-1', 'B-2', 'B-3']));
    await press('[data-row="decide:B-2"]');
    expect(q('.decide-one')!.textContent).toContain('2 of 3');
    await press(NEXT);
    expect(cards()).toEqual(['decide:B-3']);
    expect((q(NEXT) as HTMLButtonElement).disabled).toBe(true);
    await press(BACK);
    expect(cards()).toEqual([]);
    expect(document.activeElement).toBe(row('B-3'));
  });

  it('j and k move in the list, and from card to card when one is open', async () => {
    await enter(room(['C-1', 'C-2']));
    row('C-1').focus();
    await key('j');
    expect(document.activeElement).toBe(row('C-2'));
    await press('[data-row="decide:C-2"]');
    await key('k');
    expect(cards()).toEqual(['decide:C-1']);
  });

  it('from 1200 px the list stands beside all the cards, as before', async () => {
    await enter(room(['D-1', 'D-2']), 1440);
    expect(rows()).toHaveLength(2);
    expect(cards()).toHaveLength(2);
    expect(q(BACK)).toBeNull();
    expect(q('.decide')!.contains(q('.decide-inbox'))).toBe(false);
  });

  it('a link to one question, from a task that waits on it, opens that question', async () => {
    const task = { id: 'W-1', title: 'Waits', domain: 'ui', class: 'K', status: 'waiting', depends_on: [], waiting_on: ['E-2'], owned_files: [], added_at: ago(60) };
    const board = T.board({ created: ago(0), limits: {}, tasks: [task], projects: {}, areas: {}, question: { 'E-2': { text: 'Text of E-2?' } }, resolutions: {}, changelog: [] });
    await enter({ ...room([]), ...board, inbox: room(['E-1', 'E-2']).inbox });
    await press('#room-queue');
    all('.summary-button').find((b) => b.textContent!.includes('Waits'))!.click();
    await flush();
    all('#panel .link-button').find((b) => b.title === 'Open the question in Decisions')!.click();
    await flush();
    expect(cards()).toEqual(['decide:E-2']);
    expect((document.activeElement as HTMLElement).dataset.key).toBe('decide:E-2');
    // The tab again: the open card stays.
    await press('#show-decisions');
    expect(cards()).toEqual(['decide:E-2']);
  });

  it('many can still be approved at once, from the list', async () => {
    await enter(proposals(['EX-1', 'EX-2', 'EX-3']));
    expect(cards()).toEqual([]);
    await press('.decide-inbox [data-focus="select:approve:EX-2"]');
    expect(cards()).toEqual([]);
    expect(q('[data-focus="bulk:approve"]')!.textContent).toBe('Approve selected (1)');
    await press('[data-focus="bulk:approve"]');
    expect(posts.map((p) => p.body)).toContainEqual({ type: 'approve', ids: ['EX-2'] });
  });
});

describe('Opening a card never answers it', () => {
  const answered = () => posts.length > 0 || !document.getElementById('undo-message')!.hidden;

  it('a click, a double click and Next send nothing', async () => {
    await enter(room(['F-1', 'F-2', 'F-3']));
    await press('[data-row="decide:F-1"]');
    // The second click of a double click lands on what the card has put under the pointer: an answer button.
    q('.decide-options button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
    await flush();
    expect(cards()).toEqual(['decide:F-1']);
    await press(NEXT);
    expect(cards()).toEqual(['decide:F-2']);
    expect(answered()).toBe(false);
  });

  it('a number key or Enter in the list answers nothing, also with the focus on the page', async () => {
    await enter(room(['G-1', 'G-2']));
    row('G-1').focus();
    await key('1');
    (document.activeElement as HTMLElement).blur();
    await key('1');
    await key('Enter');
    expect(rows()).toHaveLength(2);
    expect(answered()).toBe(false);
  });

  it('an answer on the open card works as before: it leaves the list, the next one opens, u takes it back', async () => {
    await enter(room(['H-1', 'H-2', 'H-3']));
    await press('[data-row="decide:H-1"]');
    await key('1');
    expect(cards()).toEqual(['decide:H-2']);
    expect(q('.decide-notice')).toBeNull();
    await key('u');
    expect(cards()).toEqual(['decide:H-1']);
    expect(posts).toEqual([]);
  });
});

describe('A half-written answer is kept', () => {
  it('to the list and back, also after another card was open', async () => {
    await enter(room(['I-1', 'I-2']));
    await press('[data-row="decide:I-1"]');
    await press('.decide-other');
    write('half a sent');
    await press(BACK);
    await press('[data-row="decide:I-2"]');
    await press('.decide-other');
    expect(field()!.value).toBe('');
    write('other text');
    await press(BACK);
    await press('[data-row="decide:I-1"]');
    expect(field()!.value).toBe('half a sent');
    await press(NEXT);
    expect(field()!.value).toBe('other text');
  });

  it('through a redraw, in the card and from the list', async () => {
    await enter(room(['J-1', 'J-2']));
    await press('[data-row="decide:J-1"]');
    await press('.decide-other');
    write('keep me');
    await poll(room(['J-1', 'J-2', 'J-3']));
    expect(field()!.value).toBe('keep me');
    field()!.blur();
    await poll(room(['J-1', 'J-2']));
    expect(field()!.value).toBe('keep me');
    await press(BACK);
    await poll(room(['J-1', 'J-2', 'J-3']));
    expect(cards()).toEqual([]);
    await press('[data-row="decide:J-1"]');
    expect(field()!.value).toBe('keep me');
  });

  it('through a change of width, with the same card open', async () => {
    await enter(room(['K-1', 'K-2']));
    await press('[data-row="decide:K-2"]');
    await press('.decide-other');
    write('wide and narrow');
    await resize(1440);
    expect(cards()).toHaveLength(2);
    expect(field()!.value).toBe('wide and narrow');
    await resize(960);
    expect(cards()).toEqual(['decide:K-2']);
    expect(field()!.value).toBe('wide and narrow');
  });
});

describe('Failure paths', () => {
  it('the open question is answered elsewhere: back to the list with one line, and no other card opens', async () => {
    await enter(room(['L-1', 'L-2']));
    await press('[data-row="decide:L-1"]');
    await press('.decide-other');
    write('my unsent words');
    expect(document.activeElement).toBe(field());
    await poll(room(['L-2']));
    expect(cards()).toEqual([]);
    expect(rows()).toEqual(['decide:L-2']);
    expect(all('.decide-notice')).toHaveLength(1);
    expect(q('.decide-notice')!.textContent).toContain('L-1 was answered or closed elsewhere');
    expect(q('.decide-notice')!.textContent).toContain('my unsent words');
    await press('[data-row="decide:L-2"]');
    expect(q('.decide-notice')).toBeNull();
  });

  it('one question only opens at once; one that is left in a list on screen does not', async () => {
    await enter(room(['M-1']));
    expect(cards()).toEqual(['decide:M-1']);
    expect(q(BACK)).toBeNull();
    await enter(room(['M-2', 'M-3']));
    await poll(room(['M-3']));
    expect(rows()).toEqual(['decide:M-3']);
    expect(cards()).toEqual([]);
  });

  it('no questions: the empty state', async () => {
    await enter(room([]));
    expect(q('.inbox-empty')!.textContent).toContain('Nothing waiting on you');
    expect([cards(), rows()]).toEqual([[], []]);
  });
});

describe('The long lists', () => {
  const event = (kind: string, i: number, fail = false) => ({ kind, time: ago(i), task: `${kind}-${i}`, text: `${kind}-${i} ${kind}`, fail });
  const decided = Array.from({ length: 14 }, (_, i) => ({ at: ago(i), verb: 'decide', id: `DONE-${i}`, what: `Answer ${i}` }));
  const forYou = Array.from({ length: 12 }, (_, i) => ({ at: ago(i), id: `FOR-${i}`, what: `What ${i}`, category: 'Auto', who: 'The pulse', why: 'a rule', undo: `ravenseat undo FOR-${i}` }));
  const texts = (s: string) => all(s).map((b) => b.textContent);

  beforeAll(async () => {
    const events = [
      ...Array.from({ length: 24 }, (_, i) => event('merged', i)),
      event('question', 30),
      event('gate-red', 31, true),
      event('started', 32),
    ];
    sinceAnswer = {
      on: true,
      default_choice: 'last-seen',
      window: { used: 'last-seen', from: Date.now() - 3_600_000, text: 'since 10:00' },
      summary: { empty: false, counts: { merged: 24, recovered: 0, blocked: 0, waiting: 0, spend_usd: null }, events, total_events: events.length, more: 0 },
      decided,
      decided_for_you: forYou,
    };
    await enter(room(['N-1', 'N-2']), 1440);
    await flush();
    await press('.since-expand');
  });

  it('Since last seen is grouped by kind, 10 first, and Show all brings every event', async () => {
    expect(texts('.since .ll-head .fold-button')).toEqual(['Waiting or blocked (1)', 'Failed (1)', 'Merged (24)', 'Other (1)']);
    expect(all('.since .since-event')).toHaveLength(12);
    all('.since .ll-more').find((b) => b.textContent!.startsWith('Show all 24'))!.click();
    all('.since .ll-head .fold-button').at(-1)!.click();
    await flush();
    expect(all('.since .since-event')).toHaveLength(27);
    // A redraw keeps what is open.
    await poll(room(['N-1', 'N-2']));
    expect(all('.since .since-event')).toHaveLength(27);
  });

  it('the Decided lists show 10 first, then all; a poll leaves the focus in the list', async () => {
    expect(all('.decide-done .decide-done-row')).toHaveLength(10);
    expect(all('.decide-for .decide-for-item')).toHaveLength(10);
    (q('.decide-for') as HTMLDetailsElement).open = true;
    all('.decide-for .ll-more').find((b) => b.textContent!.startsWith('Show all 12'))!.click();
    expect(all('.decide-for .decide-for-item')).toHaveLength(12);
    const at = () => (document.activeElement as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
    const was = at();
    expect(was).toContain('FOR-10');
    await poll(room(['N-1', 'N-2']));
    expect(at()).toBe(was);
  });
});

describe('board.css', () => {
  it('Decisions has no empty second row in the top, and the list is not hidden below 1200 px', () => {
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    expect(css).toMatch(/body:has\(\.top-row2\[hidden\]\) \.top[^{]*\{\s*grid-template: 'mascot row1' 40px/);
    expect(css).not.toMatch(/\.decide-inbox,\s*\.wide-only/);
  });
});
