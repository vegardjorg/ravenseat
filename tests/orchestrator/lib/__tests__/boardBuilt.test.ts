// =============================================================
// boardBuilt.test.ts: Built by day (board/draw.js), what a combined track's card says (board/cards.js) and the reasons
// in the task panel, each said once and without a terminal command (board/panel.js).
//
// The real client functions run on a small stand-in page (class El, no layout, no jsdom), so this stays a unit test. The
// parts of the board they only call into (the strip, the tab stops) are stand-ins that draw nothing.
// =============================================================
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-explicit-any */
const require = createRequire(import.meta.url);

/** One element of the stand-in page: what the client functions and these tests use of a real one, no more. */
class El {
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  clicks: ((e: any) => unknown)[] = [];
  focused = false;
  checked = false;
  style = { setProperty: () => undefined };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k)}`),
    set: (_, k, v) => (this.attrs.set(`data-${String(k)}`, String(v)), true),
  });
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    toggle: (c: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
  };
  constructor(public tag: string) {}
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get hidden() {
    return this.attrs.has('hidden');
  }
  set hidden(on: boolean) {
    if (on) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  get children() {
    return this.childNodes.filter((c): c is El => c instanceof El);
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof El) {
        const from = n.parentElement;
        if (from) from.childNodes = from.childNodes.filter((c) => c !== n);
        n.parentElement = this;
      }
      this.childNodes.push(n instanceof El ? n : String(n));
    }
  }
  replaceChildren(...nodes: unknown[]) {
    for (const c of this.children) c.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: (e: any) => unknown) {
    if (type === 'click') this.clicks.push(fn);
  }
  click() {
    for (const fn of this.clicks) fn({ target: this, stopPropagation: () => undefined });
  }
  focus() {
    this.focused = true;
  }
  is(step: string): boolean {
    const parts = [...step.matchAll(/^[a-z]\w*|\.[\w-]+|\[([\w-]+)(?:="([^"]*)")?\]/g)];
    if (parts.map((m) => m[0]).join('') !== step) throw new Error(`the stand-in page does not know the selector ${step}`);
    return parts.every(([s, name, value]) => {
      if (name) return value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value;
      return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tag === s;
    });
  }
  /** `a b > c`, one selector. */
  matches(selector: string): boolean {
    const steps = selector.match(/(?:[^\s"]|"[^"]*")+/g) ?? [];
    const hit = (n: El | null, i: number): boolean => {
      if (!n?.is(steps[i])) return false;
      if (i === 0) return true;
      if (steps[i - 1] === '>') return hit(n.parentElement, i - 2);
      for (let p = n.parentElement; p; p = p.parentElement) if (hit(p, i - 1)) return true;
      return false;
    };
    return hit(this, steps.length - 1);
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(selector: string): El[] {
    // afterSearch looks for the lanes of a whole Project lanes page: there are none here.
    return selector.startsWith(':scope') ? [] : this.all().filter((n) => n.matches(selector));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  /** On the page and neither hidden nor inside something hidden. */
  get shown(): boolean {
    return !this.hidden && (this.parentElement?.shown ?? true);
  }
}

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8').replace(/\r\n/g, '\n').replace("'use strict';", '');
/** One top-level function of a board script, as it stands there. */
const fn = (text: string, name: string) => {
  const at = text.search(new RegExp(`^function ${name}\\(`, 'm'));
  if (at < 0) throw new Error(`no function ${name}`);
  return text.slice(at, text.indexOf('\n}\n', at) + 3);
};
const [core, cards, draw, panel, views] = ['core', 'cards', 'draw', 'panel', 'views'].map((n) => read(`board/${n}.js`));

/** The board's names these functions use, on a new page. */
function page(over: any = {}) {
  const main = new El('main');
  const tips: any[] = [];
  const t: any = {
    data: { projects: [], wip: {}, columns: {}, focus: null },
    filter: { selected: {}, search: '' },
    view: 'flat', grouping: 'none', showMore: false, special: null, quick: new Set(), chain: null,
    folds: new Map(), perId: new Map(), details: new Map(), marked: new Set(), cloudSelected: new Set(), searchDep: [],
    ...over,
  };
  const given: Record<string, unknown> = {
    t, main,
    document: { createElement: (tag: string) => new El(tag), addEventListener: () => undefined, activeElement: null },
    window: {
      QueuePerformance: require('../../../../plugin/scripts/orchestrator/queue-board/performance.js'),
      QueueA11y: require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js'),
    },
    CSS: { escape: (s: string) => s },
    MARKABLE_COLUMNS: new Set(['queue', 'proposed', 'batch']), FILTER_SECTIONS: [], SPECIAL: {},
    countFilters: () => Object.values(t.filter.selected).reduce((n: number, s: any) => n + s.size, 0),
    quickMatch: () => true, featureOn: () => false, age: () => '2 h', duration: (m: number) => `${m} min`,
    markBox: () => null, rovingSetup: () => undefined, drawStripe: () => undefined, openDecisions: () => undefined, action: () => undefined,
    shownColumns: () => [{ key: 'queue', name: 'In queue' }, { key: 'built', name: 'Built' }],
    toggletip: (id: string, o: any) => (tips.push([id, o]), new El('button')),
  };
  const api = new Function(
    ...Object.keys(given),
    `${fn(core, 'el')}
    ${read('board/longlist.js')}
    ${cards}
    ${draw.slice(draw.indexOf('// ---- Empty state ----'), draw.indexOf('// ---- Card motion'))}
    ${['markChain', 'chainCauses', 'closedFoldFor'].map((n) => fn(draw, n)).join('\n')}
    ${['groupedList', 'onHold'].map((n) => fn(views, n)).join('\n')}
    ${/^const list2 = [\s\S]*?\n {2}\);\n/m.exec(panel)?.[0]}
    ${['facts', 'placementFacts', 'waitingOnLinks', 'reviewFacts', 'saidElsewhere', 'parkedFact', 'blockersSection', 'holdBlockActions'].map((n) => fn(panel, n)).join('\n')}
    return { columnContent, columnHeader, useSearch, summaryEl, openFold, chainCauses, blockersSection, holdBlockActions, placementFacts };`,
  )(...Object.values(given));
  /** Draws one Built column, or one lane's Built cell. */
  const built = (list: any[], lane = false) => {
    for (const k of list) t.perId.set(k.id, { k, col: 'built' });
    t.searchDep = [];
    const cell = new El('div');
    cell.append(...api.columnContent('built', list, null, null, !lane));
    main.replaceChildren(cell);
    return main;
  };
  const search = (text: string) => {
    t.filter.search = text;
    api.useSearch();
  };
  return { t, main, tips, built, search, ...api };
}

const now = new Date();
/** `days` ago on this machine's own calendar, at the given hour and minute. */
const at = (days: number, h = 0, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, h, m).toISOString();
const card = (id: string, done: string | null, over: any = {}) => ({
  id, done, title: `Work ${id}`, status: 'done', project: 'app', class: 'K', estimate: 30, recent: true, blockers: [], ...over,
});
const many = (n: number, p: string, done: string) => Array.from({ length: n }, (_, i) => card(`${p}-${i + 1}`, done));
const folds = (root: El) => root.querySelectorAll('.fold-button').filter((b) => b.shown);
const heads = (root: El) => folds(root).map((b) => `${b.textContent} ${b.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed'}`);
const ids = (root: El) => root.querySelectorAll('.summary[data-id]').filter((c) => c.shown).map((c) => c.dataset.id);
const dayAll = (root: El) => root.querySelectorAll('.day-all').find((b) => b.shown);

let p: ReturnType<typeof page>;
beforeEach(() => {
  p = page();
});

describe('Built by day', () => {
  it('groups by the local day: Today is open, the other days are closed with their count', () => {
    // Half an hour on each side of the local midnight, which is one and the same UTC day in most time zones.
    const main = p.built([card('A-1', at(0, 0, 30)), card('B-1', at(1, 23, 30)), card('B-2', at(1, 9)), card('C-1', at(3, 12))]);
    expect(heads(main)).toEqual(['Today (1) open', 'Yesterday (2) closed', expect.stringMatching(/^\w{3},? \d+ \w+.* \(1\) closed$/)]);
    expect(ids(main)).toEqual(['A-1']);
    // A closed day draws no card until it is opened.
    expect(main.querySelectorAll('.summary')).toHaveLength(1);
    folds(main)[1].click();
    expect(ids(main)).toEqual(['A-1', 'B-1', 'B-2']);
  });

  it('a day the viewer opened or closed stays so over a redraw', () => {
    const list = [card('A-1', at(0)), card('B-1', at(1))];
    const main = p.built(list);
    for (const b of folds(main)) b.click();
    p.built(list);
    expect(heads(main)).toEqual(['Today (1) closed', 'Yesterday (1) open']);
  });

  it('a search opens the day with a hit, also one the viewer closed, and gives the days back afterwards', () => {
    const main = p.built([card('A-1', at(0)), card('B-1', at(1)), card('C-1', at(2))]);
    folds(main)[1].click();
    folds(main)[1].click();
    p.search('b-1');
    expect(heads(main)).toEqual(['Yesterday (1) open']);
    expect(ids(main)).toEqual(['B-1']);
    // A day without a hit is not built for nothing.
    expect(main.querySelectorAll('.summary').map((c) => c.dataset.id)).toEqual(['A-1', 'B-1']);
    p.search('');
    expect(heads(main).map((h) => h.split(' ').at(-1))).toEqual(['open', 'closed', 'closed']);
    expect(ids(main)).toEqual(['A-1']);
  });

  it('a board drawn while the search is on shows the hit too; a day closed under the search stays closed', () => {
    const list = [card('A-1', at(0)), card('B-1', at(1))];
    p.t.filter.search = 'b-1';
    const main = p.built(list);
    expect(ids(main)).toEqual(['B-1']);
    folds(main)[0].click();
    p.built(list);
    expect(heads(main)).toEqual(['Yesterday (1) closed']);
    p.search('work b');
    expect(ids(main)).toEqual(['B-1']);
  });

  it('a filter opens the days with the cards it keeps', () => {
    p.t.quick.add('red');
    expect(ids(p.built([card('B-1', at(1))]))).toEqual(['B-1']);
  });

  it('a done task with no readable date is in a group named No date, after the days', () => {
    const main = p.built([card('A-1', at(0)), card('X-1', 'soon'), card('X-2', null)]);
    expect(heads(main)).toEqual(['Today (1) open', 'No date (2) closed']);
    folds(main)[1].click();
    expect(ids(main)).toEqual(['A-1', 'X-1', 'X-2']);
  });

  it('no done tasks: the empty state and no day', () => {
    const main = p.built([]);
    expect(heads(main)).toEqual([]);
    expect(main.textContent).toBe('Nothing built yet. Merged tasks show here.');
    expect(p.built([], true).textContent).toBe('Nothing here.');
  });

  it('a lane shows five cards of a day and Show all; the column shows them all', () => {
    const list = many(8, 'A', at(0));
    expect(ids(p.built(list))).toHaveLength(8);
    const main = p.built(list, true);
    expect(ids(main)).toEqual(['A-1', 'A-2', 'A-3', 'A-4', 'A-5']);
    expect(dayAll(main)?.textContent).toBe('Show all 8');
    dayAll(main)?.click();
    expect(ids(main)).toHaveLength(8);
    // The keyboard goes on at the first new card.
    expect(main.querySelector('.summary[data-id="A-6"] .summary-button')?.focused).toBe(true);
    // Kept over a redraw, and back again.
    p.built(list, true);
    expect(dayAll(main)?.textContent).toBe('Show fewer');
    dayAll(main)?.click();
    expect(ids(main)).toHaveLength(5);
    expect(dayAll(p.built(many(5, 'B', at(0)), true))).toBeUndefined();
  });

  it('a search finds a card past the five of a lane', () => {
    const main = p.built(many(8, 'A', at(0)), true);
    p.search('a-7');
    expect(ids(main)).toEqual(['A-7']);
    expect(dayAll(main)).toBeUndefined();
    p.search('');
    expect(ids(main)).toHaveLength(5);
  });

  it('a chain member in a closed day is named with the day, and Show opens it', () => {
    const main = p.built([card('A-1', at(0)), card('B-1', at(1))]);
    const [cause] = p.chainCauses(['B-1']);
    expect(cause).toMatchObject({ cause: 'fold', name: 'Yesterday', n: 1 });
    p.openFold(cause.key);
    expect(ids(main)).toEqual(['A-1', 'B-1']);
    // Older than the 7 days shown: that is the reason, not the closed day beside it.
    const old = card('B-9', at(1), { recent: false });
    p.t.perId.set('B-9', { k: old, col: 'built' });
    expect(p.chainCauses(['B-9'])).toMatchObject([{ cause: 'older' }]);
  });
});

describe('the card of a combined track', () => {
  const titleOf = (title: string) => {
    const e = p.summaryEl(card('T-1', at(0), { title }), 'built') as El;
    return [e.querySelector('.summary-button')?.textContent, e.querySelector('.summary-tasks')?.textContent, e.querySelector('.summary-tasks')?.getAttribute('title')];
  };

  it('shows the content first and the number of tasks as a tag', () => {
    expect(titleOf('Combined track (3, +5 bonus finding(s)): A report from X + Two + Three')).toEqual([
      'A report from X + Two + Three', '3 tasks', 'One track with 3 tasks and 5 bonus findings',
    ]);
    expect(titleOf('Combined track (2): One + Two')).toEqual(['One + Two', '2 tasks', 'One track with 2 tasks']);
  });

  it('the title the queue writes is one the card reads', () => {
    // logic/batch.js writes it: a new form there must come here too.
    const batch = readFileSync(join(CLIENT, '..', 'lib', 'logic', 'batch.js'), 'utf8');
    expect(batch).toContain("`Combined track (${parts.length}${bonus.findings ? `, +${bonus.findings} bonus finding(s)` : ''}): ${");
  });

  it.each(['Combined track of A-1, A-2', 'Combined track (3) A report', 'Combined track (3): ', 'A combined track (3): x', 'Plain title'])(
    'a title in another form is shown as it is: %s',
    (title) => expect(titleOf(title)).toEqual([title, undefined, undefined]),
  );
});

describe('a reason stands once, without a terminal command', () => {
  const waiting = (over: any) => ({ id: 'W-1', title: 'W', status: 'waiting', project: 'app', class: 'K', blockers: [], ...over });
  /** The blockers part of the panel as its rows, with what is beside the buttons. */
  const panelOf = (k: any, questions: [string, string][] = []) =>
    (p.blockersSection(k, 'queue', new Map(questions), p.holdBlockActions(k) ?? []) as El | null)?.textContent ?? '';
  const times = (text: string, part: string) => text.split(part).length - 1;

  it('put on hold: the reason is under On hold only', () => {
    const text = panelOf(waiting({
      parked: { reason: 'Scope freeze 14.12', to: null, by: null },
      blockers: ['parked by ?: Scope freeze 14.12 (ravenseat continue W-1)', 'waiting on A-1 (running)'],
    }));
    expect(text).toBe('BlockersWaiting on A-1 (running)On holdScope freeze 14.12');
  });

  it.each([
    [{ to: '2027-01-02T10:00:00Z', by: 'owner', reason: 'Later' }, 'On holdUntil 2027-01-02 by owner: Later'],
    [{ to: null, by: null, reason: null }, 'On holdNo reason given'],
  ])('the hold in words: %j', (parked, words) => {
    expect(panelOf(waiting({ parked }))).toBe(words);
  });

  it('held by the owner and blocked: each reason once, beside its button', () => {
    const text = panelOf(waiting({
      held: { reason: 'not now' },
      open_block: 'red-gate',
      block: { code: 'red-gate', age: '2 h', note: 'lint is red' },
      blockers: [
        'HELD by the owner: not now (clear: ravenseat pulse-check --unhold W-1 or ravenseat edit W-1 --unhold)',
        'blocked: red-gate since 2026-12-20 (lint is red); ravenseat unblock W-1',
      ],
    }));
    expect([times(text, 'not now'), times(text, 'lint is red')]).toEqual([1, 1]);
    expect(text).not.toMatch(/ravenseat|HELD/);
  });

  it('a question stands once, with its text; one the panel has no row for stays under Blockers', () => {
    const text = panelOf(
      waiting({ waiting_on: [{ sp: 'SP-1', resolved: false }], blockers: ['waiting on answer: SP-1', 'waiting on answer: SP-2'] }),
      [['SP-1', 'Which one?']],
    );
    expect(text).toBe('Waiting onSP-1: Which one?BlockersWaiting on answer: SP-2');
  });

  it('a block without a button here keeps its line under Blockers', () => {
    const text = panelOf(waiting({ open_block: 'secret-found', blockers: ['blocked: secret-found since 2026-12-20; ravenseat unblock W-1'] }));
    expect(text).toBe('BlockersBlocked: secret-found since 2026-12-20');
  });

  it('the card and Placement say the reason in the same words', () => {
    const k = waiting({
      ready: false,
      blockers: ['the project app is paused', 'outside focus "Speed" (rest waiting; ravenseat focus)'],
      space: { step: null, out: true, reason: 'outside focus "Speed" (rest waiting; ravenseat focus)' },
    });
    const e = p.summaryEl(k, 'queue') as El;
    expect(e.querySelector('.blocker')?.textContent).toBe('The project app is paused (+1)');
    expect(e.querySelector('.blocker')?.getAttribute('title')).toBe('The project app is paused\nOutside focus "Speed" (rest waiting)');
    expect(e.textContent).not.toMatch(/ravenseat/);
    p.t.data.focus = { active: true, stage: [] };
    expect(p.placementFacts(k, () => null)[1].textContent).toBe('Outside focus "Speed" (rest waiting)');
    const held = p.summaryEl(waiting({ parked: { by: null, to: null, reason: 'Freeze' } }), 'queue') as El;
    expect(held.querySelector('.wait-badge')?.getAttribute('title')).toBe('On hold: Freeze');
  });

  it('the badge of a card in Blocked says why, without the command', () => {
    const k = waiting({ status: 'active', block: { code: 'red-gate', age: '2 h', note: 'lint is red' } });
    const badge = (p.summaryEl(k, 'blocked') as El).querySelector('.block-badge');
    expect(badge?.getAttribute('title')).toBe('Blocked by red-gate for 2 h: lint is red');
  });

  it.each(['lint is red; ravenseat gates says why', 'lint is red (see ravenseat gates)'])('the note of a block is the person\'s own, so all of it is there: %s', (note) => {
    const k = waiting({ status: 'active', block: { code: 'red-gate', age: '2 h', note } });
    const badge = (p.summaryEl(k, 'blocked') as El).querySelector('.block-badge');
    expect(badge?.getAttribute('title')).toBe(`Blocked by red-gate for 2 h: ${note}`);
  });

  it('the Blocked fold in In queue says when its count has tasks on hold, as the overview leaves those out', () => {
    const fold = (...list: any[]) => {
      p.t.searchDep = [];
      p.main.replaceChildren(...p.columnContent('queue', list, [], []));
      return heads(p.main);
    };
    const blocked = waiting({ ready: false, blockers: ['waiting on A-1 (running)'] });
    expect(fold(blocked)).toEqual(['Blocked (1) open']);
    expect(fold(blocked, { ...blocked, id: 'W-2', parked: { reason: 'Later' } })).toEqual(['Blocked or on hold (2) open']);
  });
});

describe('the In queue header', () => {
  // What its text says about the board and the cards: queueBoardTips.test.ts.
  it('has one "?", about the board and its cards', () => {
    p.columnHeader('queue', []);
    expect(p.tips.map(([id, o]) => [id, o.label])).toEqual([['board.columns', 'the board and its cards']]);
  });
});
