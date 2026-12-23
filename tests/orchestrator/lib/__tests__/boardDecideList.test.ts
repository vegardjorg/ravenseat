// =============================================================
// boardDecideList.test.ts (BOARD-DECIDE-LIST-1): the rules of Decisions below 1200 px (queue-board/board/decide.js):
// which card is open, or the list (narrowOpen), the order Next follows (listOrder), and the groups of Since last seen.
//
// A unit test: the real functions are cut from the file and run with the few names they take from the page. The same in
// the whole board (clicks, keys, focus, redraws, the width) is in queueBoardDecideRefresh.test.ts.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8').replaceAll('\r\n', '\n');
const src = read('board/decide.js');
const cut = (name: string) => {
  const hit = new RegExp(`\\n(?:function ${name}\\([\\s\\S]*?\\n}|const ${name} = [\\s\\S]*?;)(?=\\n)`).exec(src);
  if (!hit) throw new Error(`${name} is not in decide.js`);
  return hit[0];
};
const NAMES = ['inboxDay', 'inboxGroups', 'inboxTabOf', 'inboxRows', 'listOrder', 'narrowOpen', 'SINCE_GROUPS', 'sinceGroups'];

type Item = { key: string; verb: string; at?: string };
const NOW = Date.parse('2026-12-20T12:00:00Z');
const item = (key: string, min = 0): Item => ({ key, verb: key.split(':')[0], at: new Date(NOW - min * 60_000).toISOString() });
/** The functions over a fresh room state. */
const page = (own: object = {}) => {
  const decide: any = {
    openKey: null, drawnKey: null, openedAt: 0, listShown: false, notice: null, form: null, inboxTab: 'all',
    hidden: new Set(), draft: new Map(), formOf: new Map(), ...own,
  };
  // eslint-disable-next-line no-new-func
  const f = new Function('t', 'inboxFacts', 'boardNow', `${NAMES.map(cut).join('\n')}\nreturn { ${NAMES.join(', ')} };`)(
    { decide }, (x: Item) => ({ at: x.at ?? null }), () => NOW,
  ) as { listOrder: (items: Item[], key?: string | null) => string[]; narrowOpen: (items: Item[]) => string | null; sinceGroups: (events: object[]) => any[] };
  return { decide, ...f };
};

describe('narrowOpen: one card, or the list', () => {
  const two = [item('decide:Q-1'), item('decide:Q-2')];

  it('the list comes first with more than one question; the card that was opened stays through a redraw', () => {
    const p = page();
    expect(p.narrowOpen(two)).toBeNull();
    p.decide.openKey = 'decide:Q-2';
    expect([p.narrowOpen(two), p.narrowOpen([...two, item('decide:Q-3')])]).toEqual(['decide:Q-2', 'decide:Q-2']);
  });

  it('one question only opens at once; no questions is no card', () => {
    expect(page().narrowOpen([two[0]])).toBe('decide:Q-1');
    expect(page().narrowOpen([])).toBeNull();
  });

  it('one that is left in a list on screen does not open by itself', () => {
    const p = page();
    p.narrowOpen(two);
    expect(p.narrowOpen([two[1]])).toBeNull();
  });

  it('answered elsewhere: the list with a line and the unsent text, and no other card in its place', () => {
    const p = page({ openKey: 'decide:Q-1', form: { key: 'decide:Q-1', option: 'free' }, draft: new Map([['decide:Q-1', ' half ']]) });
    expect(p.narrowOpen([two[1]])).toBeNull();
    expect(p.decide.notice).toEqual({ id: 'Q-1', draft: 'half' });
    expect(p.decide.form).toBeNull();
    // The line goes when a card is opened.
    p.decide.openKey = 'decide:Q-2';
    p.narrowOpen([two[1]]);
    expect(p.decide.notice).toBeNull();
  });

  it("taken away by the owner's own answer: no line", () => {
    const p = page({ openKey: 'decide:Q-1', hidden: new Set(['decide:Q-1']) });
    p.narrowOpen([two[1]]);
    expect(p.decide.notice).toBeNull();
  });

  it('what was written comes back with its card, for the option it was written for', () => {
    const p = page({ openKey: 'decide:Q-1', form: { key: 'decide:Q-2', option: 'free' }, draft: new Map([['decide:Q-1', 'half']]), formOf: new Map([['decide:Q-1', 1]]) });
    p.narrowOpen(two);
    expect(p.decide.form).toEqual({ key: 'decide:Q-1', option: 1 });
  });
});

describe('listOrder: what Next follows', () => {
  const items = [item('decide:Q-1', 30), item('approve:T-1', 10), item('decide:Q-2', 20)];

  it('newest first, as the list, and only what its filter shows', () => {
    expect(page().listOrder(items)).toEqual(['approve:T-1', 'decide:Q-2', 'decide:Q-1']);
    expect(page({ inboxTab: 'decide' }).listOrder(items)).toEqual(['decide:Q-2', 'decide:Q-1']);
  });

  it('all of them for a card outside the filter, or when the filter has nothing left', () => {
    expect(page({ inboxTab: 'decide' }).listOrder(items, 'approve:T-1')).toHaveLength(3);
    expect(page({ inboxTab: 'check' }).listOrder(items)).toHaveLength(3);
  });
});

describe('sinceGroups: the events by kind', () => {
  const event = (kind: string, fail = false) => ({ kind, fail });

  it('every event is in one group, in the order given; Other starts closed', () => {
    const events = [event('merged'), event('push'), event('blocked', true), event('ci-red', true), event('question'), event('fix-round'), event('new-kind')];
    const groups = page().sinceGroups(events);
    expect(groups.map((g) => [g.label, g.rows.length, g.open])).toEqual([
      ['Waiting or blocked', 2, true], ['Failed', 1, true], ['Merged', 1, true], ['Fix rounds', 1, true], ['Other', 2, false],
    ]);
    expect(groups.flatMap((g) => g.rows)).toHaveLength(events.length);
  });

  it('Other is open when it is all there is', () => {
    expect(page().sinceGroups([event('push')])[0].open).toBe(true);
  });
});

describe('board.css', () => {
  it('Decisions has no empty second row in the top, and the list is not hidden below 1200 px', () => {
    const css = read('board.css');
    expect(css).toMatch(/body:has\(\.top-row2\[hidden\]\) \.top[^{]*\{\s*grid-template: 'mascot row1' 40px/);
    expect(css).not.toMatch(/\.decide-inbox,\s*\.wide-only/);
  });
});
