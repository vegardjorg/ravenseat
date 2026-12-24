//=============================================================
// boardLongList.test.ts: the board's one long list and long text (board/longlist.js) and the Timeline that uses them
// first (board/timeline.js: Cannot start, the table, the words around the chart).
//
// The real client files run on a small stand-in page (class El), with the few names they take from the other board
// scripts passed in. It has no layout, so a cut text is a height set on its element, and what only CSS does (the header
// that stays) is read as text. It refuses HTML: a script that puts a text in as HTML throws.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { boardScripts, CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TL = require('../../../../plugin/scripts/orchestrator/lib/timelineLayout.js') as any;

type Listener = (e: { type: string; target: El }) => unknown;
const noHtml = (): never => {
  throw new Error('a text was put into the page as HTML');
};

/** One element of the stand-in page: what the client files and these tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  value = '';
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  selectionStart = 0;
  selectionEnd = 0;
  style = { setProperty: (k: string, v: unknown) => void this.attrs.set(`style ${k}`, String(v)) };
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
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  set innerHTML(_: string) {
    noHtml();
  }
  set outerHTML(_: string) {
    noHtml();
  }
  insertAdjacentHTML() {
    noHtml();
  }
  get id() {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get type() {
    return this.attrs.get('type') ?? 'submit';
  }
  get hidden() {
    return this.attrs.has('hidden');
  }
  set hidden(on: boolean) {
    if (on) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  set tabIndex(n: number) {
    this.attrs.set('tabindex', String(n));
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
  }
  get children() {
    return this.childNodes.filter((c): c is El => c instanceof El);
  }
  get nextElementSibling(): El | null {
    const all = this.parentElement?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get isConnected(): boolean {
    return this === body || (this.parentElement?.isConnected ?? false);
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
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
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  /** An event that goes up through the page, as click, input, focusin and pointerdown do. */
  fire(type: string) {
    const e = { type, target: this as El };
    const up: { listeners: [string, Listener][] }[] = [];
    for (let n: El | null = this; n; n = n.parentElement) up.push(n);
    if (this.isConnected) up.push(document);
    for (const n of up) for (const [on, fn] of [...n.listeners]) if (on === type) fn(e);
  }
  click() {
    if (!this.attrs.has('disabled')) this.fire('click');
  }
  /** Only a control, or an element with a tabindex, on the page can take the focus. */
  focus() {
    const can = this.attrs.has('tabindex') || (/^(BUTTON|INPUT|SELECT)$/.test(this.tagName) && !this.attrs.has('disabled'));
    if (!can || !this.isConnected) return;
    document.focused = this;
    this.fire('focusin');
  }
  setSelectionRange(from: number, to: number) {
    this.selectionStart = from;
    this.selectionEnd = to;
  }
  /** One selector step: a tag, .class, [attr], [attr="value"] and :not([attr]). Anything else throws. */
  is(step: string): boolean {
    const parts = [...step.matchAll(/^[a-z]\w*|\.[\w-]+|(:not\()?\[([\w-]+)(?:="([^"]*)")?\]\)?/g)];
    if (parts.map((m) => m[0]).join('') !== step) throw new Error(`the stand-in page does not know the selector ${step}`);
    return parts.every(([s, not, name, value]) => {
      if (name) return (value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value) !== !!not;
      return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tagName === s.toUpperCase();
    });
  }
  /** `a b`, with commas between. */
  matches(selector: string): boolean {
    const hit = (n: El | null, steps: string[]): boolean => {
      if (!n?.is(steps.at(-1)!)) return false;
      if (steps.length === 1) return true;
      for (let p = n.parentElement; p; p = p.parentElement) if (hit(p, steps.slice(0, -1))) return true;
      return false;
    };
    const lists = selector.match(/(?:[^,"]|"[^"]*")+/g) ?? [];
    return lists.some((l) => hit(this, l.match(/(?:[^\s"]|"[^"]*")+/g) ?? ['']));
  }
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(selector: string): El[] {
    return this.all().filter((n) => n.matches(selector));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const body = new El('body');
const document = {
  body,
  focused: null as El | null,
  listeners: [] as [string, Listener][],
  /** The body when nothing has the focus, also after the element that had it left the page. */
  get activeElement(): El {
    return this.focused?.isConnected ? this.focused : body;
  },
  addEventListener: (type: string, fn: Listener) => void document.listeners.push([type, fn]),
  createElement: (tag: string) => new El(tag),
  createElementNS: (_: string, tag: string) => new El(tag),
};
const board = () => body.children[0];
/** What the client files take from the browser. */
const PAGE = {
  document,
  window: { QueueTimelineLayout: TL, addEventListener: () => undefined },
  CSS: { escape: (s: string) => s },
  ResizeObserver: undefined,
};

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');
const EL = /^function el\([\s\S]*?^\}/m.exec(read('board/core.js'))?.[0] ?? '';
const NAMES = ['longList', 'longText', 'longFold', 'reasonInWords', 'reasonGroups'];
const long = () =>
  new Function(...Object.keys(PAGE), `${EL}\n${read('board/longlist.js')}\nreturn { el, ${NAMES.join(', ')} };`)(...Object.values(PAGE)) as any;

const NOW = Date.UTC(2026, 11, 23, 12, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const buttons = (root: El = body) => [...root.querySelectorAll('button')].filter((b) => !b.hidden);
const byText = (text: string, root: El = body) => buttons(root).find((b) => b.textContent === text) as El;
const rowIds = (root: El = body) => [...root.querySelectorAll('[data-row]')].map((r) => (r as El).dataset.row);
const items = (n: number, p = 'A') => Array.from({ length: n }, (_, i) => ({ id: `${p}-${i + 1}`, title: `Task ${i + 1}` }));
const later = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.focused = null;
  document.listeners = [];
  body.replaceChildren(new El('main'));
});

describe('longList', () => {
  /** Draws the list as a page redraw does: the old one is thrown away, then the new one is built and put in. */
  const mount = (L: any, over: any = {}) => {
    const main = board();
    main.replaceChildren();
    main.append(
      L.longList({
        key: 'k',
        label: 'Tasks',
        rows: items(17),
        rowKey: (r: any) => r.id,
        row: (r: any) => L.el('button', { type: 'button', text: r.id, 'data-focus': `row:${r.id}` }),
        text: (r: any) => `${r.id} ${r.title}`,
        ...over,
      }),
    );
    return main;
  };

  it('17 rows: 10 and Show all 17; every row can be reached, and Show fewer goes back', () => {
    const main = mount(long());
    expect(rowIds(main)).toEqual(items(10).map((r) => r.id));
    // Fewer than 10 are left, so one button is enough.
    expect(byText('Show 10 more')).toBeUndefined();
    byText('Show all 17').click();
    expect(rowIds(main)).toEqual(items(17).map((r) => r.id));
    byText('Show fewer').click();
    expect(rowIds(main)).toHaveLength(10);
    expect(document.activeElement).toBe(byText('Show all 17'));
  });

  it('Show 10 more is a real button: focus on the first new row, the count said in a status, the state on Show all', () => {
    const main = mount(long(), { rows: items(35) });
    const more = byText('Show 10 more');
    expect(more.tagName).toBe('BUTTON');
    expect(more.type).toBe('button');
    expect(byText('Show all 35').getAttribute('aria-expanded')).toBe('false');
    const status = main.querySelector('[role="status"]') as El;
    more.click();
    expect(rowIds(main)).toHaveLength(20);
    expect(document.activeElement?.textContent).toBe('A-11');
    // The same element as before the click, or a screen reader says nothing.
    expect(main.querySelector('[role="status"]')).toBe(status);
    expect(status.textContent).toBe('Showing 20 of 35');
    byText('Show all 35').click();
    expect(document.activeElement?.textContent).toBe('A-21');
    expect(byText('Show fewer').getAttribute('aria-expanded')).toBe('true');
  });

  it('a row without a control takes the focus itself', () => {
    const L = long();
    mount(L, { row: (r: any) => L.el('span', { text: r.id }) });
    byText('Show all 17').click();
    expect((document.activeElement as El).dataset.row).toBe('A-11');
  });

  it('10 rows or fewer: no button; an empty list: the empty state and no fold', () => {
    const L = long();
    mount(L, { rows: items(10) });
    expect(buttons().map((b) => b.textContent)).toEqual(items(10).map((r) => r.id));
    const main = mount(L, { rows: undefined, groups: [{ key: 'g', label: 'Finished', fold: true, rows: [] }], empty: 'No tasks.' });
    expect(main.textContent).toBe('No tasks.');
    expect(main.querySelector('button')).toBeNull();
  });

  it('a closed group draws its count and no row; open it and every row can be reached', () => {
    const L = long();
    const groups = [
      { key: 'a', label: 'Running', fold: true, rows: items(2) },
      { key: 'b', label: 'Finished', fold: true, open: false, rows: items(12, 'B') },
    ];
    const main = mount(L, { rows: undefined, groups, per: 'group' });
    expect(rowIds(main)).toEqual(['A-1', 'A-2']);
    const fold = byText('Finished (12)');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fold.click();
    expect(byText('Finished (12)').getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(byText('Finished (12)'));
    expect(rowIds(main)).toHaveLength(12);
    byText('Show all 12 in Finished').click();
    expect(rowIds(main)).toHaveLength(14);
  });

  it('a redraw while the list is open: it stays open and the same row keeps the focus', async () => {
    const L = long();
    mount(L);
    byText('Show all 17').click();
    byText('A-15').focus();
    const main = mount(L);
    expect(document.activeElement).toBe(document.body);
    await later();
    expect(rowIds(main)).toHaveLength(17);
    expect(document.activeElement).toBe(byText('A-15'));
  });

  it('a ticked box keeps the focus through a redraw, and its selection, which it has none of, is not set', async () => {
    const L = long();
    const set: unknown[] = [];
    const rowOf = (selectionStart: number | null) => (r: any) =>
      Object.assign(L.el('input', { type: selectionStart === null ? 'checkbox' : 'text', 'data-focus': `box:${r.id}` }), {
        selectionStart, selectionEnd: selectionStart, setSelectionRange: (...a: unknown[]) => set.push(a),
      });
    const boxes = (root: El) => [...root.querySelectorAll('input')] as El[];
    for (const [at, want] of [[null, []], [3, [[3, 3]]]] as const) {
      boxes(mount(L, { rows: items(2), row: rowOf(at) }))[1].focus();
      const main = mount(L, { rows: items(2), row: rowOf(at) });
      await later();
      expect(document.activeElement).toBe(boxes(main)[1]);
      expect(set).toEqual(want);
    }
  });

  it('a redraw takes no focus from another place, and none after a click outside the list', async () => {
    const L = long();
    mount(L);
    byText('A-2').focus();
    const other = new El('input');
    body.append(other);
    other.focus();
    mount(L);
    await later();
    expect(document.activeElement).toBe(other);

    byText('A-2').focus();
    body.fire('pointerdown');
    mount(L);
    await later();
    expect(document.activeElement).toBe(document.body);
  });

  it('a focused row that moved past the first 10 is still drawn', async () => {
    const L = long();
    mount(L);
    byText('A-1').focus();
    const main = mount(L, { rows: [...items(17).slice(1), items(1)[0]] });
    await later();
    expect(rowIds(main)).toContain('A-1');
    expect(document.activeElement?.textContent).toBe('A-1');
  });

  it('a row the page asks for (keep, the Timeline: a task just moved) is drawn too, and Show fewer still works', () => {
    const main = mount(long(), { keep: 'A-12' });
    expect(rowIds(main)).toEqual(items(12).map((r) => r.id));
    byText('Show all 17').click();
    byText('Show fewer').click();
    expect(rowIds(main)).toHaveLength(10);
  });

  it('the search field comes above 20 rows, finds rows in a closed group, and stays while a search is set', () => {
    const L = long();
    const groups = (n: number) => [
      { key: 'a', label: 'Running', fold: true, rows: items(n) },
      { key: 'b', label: 'Finished', fold: true, open: false, rows: items(3, 'B') },
    ];
    expect(mount(L, { rows: undefined, groups: groups(17), search: 'Find' }).querySelector('input')).toBeNull();
    let main = mount(L, { rows: undefined, groups: groups(18), search: 'Find' });
    const input = main.querySelector('input') as El;
    expect(input.getAttribute('aria-label')).toBe('Find');
    input.value = 'b-2';
    input.fire('input');
    expect(rowIds(main)).toEqual(['B-2']);
    expect(main.querySelector('input')).toBe(input);
    // Fewer rows now, but the search still hides some: the field must be there to clear it.
    main = mount(L, { rows: undefined, groups: groups(5), search: 'Find' });
    expect((main.querySelector('input') as El).value).toBe('b-2');
    const again = main.querySelector('input') as El;
    again.value = 'nothing';
    again.fire('input');
    expect(main.textContent).toContain('No match.');
  });
});

describe('longText', () => {
  /** A text whose element has this much content in this much room. */
  const mount = (L: any, scroll: number, room: number) => {
    const main = board();
    const box = L.longText({ key: 'r', text: 'A long reason' });
    const p = box.querySelector('.ll-text') as El;
    p.scrollHeight = scroll;
    p.clientHeight = room;
    main.replaceChildren(box);
    return { p, button: box.querySelector('button') as El };
  };

  it('a cut text gets a real Show more button with aria-expanded; the choice holds through a redraw', async () => {
    const L = long();
    const { p, button } = mount(L, 90, 40);
    await later();
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe('Show more');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-controls')).toBe(p.id);
    button.click();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe('Show less');
    expect(p.classList.contains('open')).toBe(true);
    const next = mount(L, 90, 90);
    await later();
    expect(next.p.classList.contains('open')).toBe(true);
    expect(next.button.hidden).toBe(false);
  });

  it('a text that fits has no button, and nothing hides behind a title', async () => {
    const { p, button } = mount(long(), 40, 40);
    await later();
    expect(button.hidden).toBe(true);
    expect(p.hasAttribute('title')).toBe(false);
  });
});

describe('reasonInWords and reasonGroups', () => {
  it.each([
    ['parked by unknown: Scope freeze 14.12 (ravenseat continue ART-1)', 'On hold: Scope freeze 14.12'],
    ['parked by ? (ravenseat continue ART-1)', 'On hold, no reason given'],
    ['parked by owner: Wait (see the plan) (ravenseat continue ART-1)', 'On hold by owner: Wait (see the plan)'],
    ['parked until 2026-12-24 10:00 UTC by unknown: Later (ravenseat continue A-1)', 'On hold until 2026-12-24 10:00 UTC: Later'],
    ['HELD by the owner: not now (clear: ravenseat pulse-check --unhold A-1 or ravenseat edit A-1 --unhold)', 'On hold by the owner: not now'],
    ['outside focus "Speed" (rest waiting; ravenseat focus)', 'Outside focus "Speed" (rest waiting)'],
    ['proposed (approve it first: ravenseat approve A-1)', 'Proposed (approve it first)'],
    ['blocked: gate since 2026-12-20 (red); ravenseat unblock A-1', 'Blocked: gate since 2026-12-20 (red)'],
    ['focus is done: queue paused (ravenseat focus set ... for a new focus, ravenseat focus off, or --continue-when-empty on)', 'Focus is done: queue paused'],
    ['picked by unknown', 'Picked'],
    ['waiting on A-1 (review)', 'Waiting on A-1 (review)'],
    // The owner's own words stay, also when they look a little like ours.
    ['parked by owner: caused by unknown errors (waiting for ravenseat 0.32)', 'On hold by owner: caused by unknown errors (waiting for ravenseat 0.32)'],
    // A bracket with no start is no command.
    ['parked by owner: ravenseat 0.32 first :)', 'On hold by owner: ravenseat 0.32 first :)'],
    ['', 'No reason given'],
    [null, 'No reason given'],
    ['  ', 'No reason given'],
  ])('%s', (raw, words) => {
    expect(long().reasonInWords(raw)).toBe(words);
  });

  it('one group per reason in words, the biggest first, and no row is lost', () => {
    const rows = [
      { id: 'A', reason: undefined },
      { id: 'B', reason: 'parked by unknown: Freeze (ravenseat continue B)' },
      { id: 'C', reason: 'parked by unknown: Freeze (ravenseat continue C)' },
    ];
    const g = long().reasonGroups(rows, (r: any) => r.reason);
    expect(g.map((x: any) => [x.label, x.rows.map((r: any) => r.id)])).toEqual([
      ['On hold: Freeze', ['B', 'C']],
      ['No reason given', ['A']],
    ]);
  });
});

describe('the Timeline', () => {
  const HOLD = 'parked by unknown: Scope freeze 14.12';
  const MARKUP = '<img src=x onerror=alert(1)>';
  /** A payload: running R-1, planned P-1 to P-12, finished F-1 to F-3, and what cannot start. */
  const payload = (unscheduled: any[], over: any = {}) => {
    const titles: Record<string, string> = {};
    const add = (id: string) => ((titles[id] = `Title of ${id}`), id);
    const at = (m: number) => iso(NOW + m * 60_000);
    const planned = Array.from({ length: 12 }, (_, i) => ({
      id: add(`P-${i + 1}`), title: titles[`P-${i + 1}`], start: at(60 + i * 10), end: at(120 + i * 10), minutes: 60, step: null,
    }));
    return {
      schedule: {
        now: iso(NOW),
        slots: { slots: 2 },
        steps: [{ step: null, stage: null, title: 'the whole queue', unscheduled: unscheduled.length }],
        tasks: [{ id: add('R-1'), title: titles['R-1'], running: true, start: at(-30), end: at(30), minutes: 60 }, ...planned],
        unscheduled,
        precision: 'The precision note.',
        proposed: 2,
        ...over,
      },
      ran: ['F-1', 'F-2', 'F-3'].map((id, i) => ({ id: add(id), title: titles[id], start: at(-120 - i), delivered: null, end: at(-60 - i) })),
      projects: {},
      projectTitles: {},
      titles: { ...titles, ...Object.fromEntries(unscheduled.filter((u) => u.title != null).map((u) => [u.id, u.title])) },
    };
  };
  const seventeen = () =>
    Array.from({ length: 17 }, (_, i) => ({
      id: `H-${i + 1}`,
      title: `Held ${i + 1}`,
      reason: i < 12 ? `${HOLD} (ravenseat continue H-${i + 1})` : i < 16 ? `waiting on P-${i} (waiting)` : '',
    }));

  /**
   * The Timeline tab with the real files; draw() throws the old one away and draws it again. `order` is the step's order
   * (board/timelinemove.js tlSetRows fills tlPlace from it on each draw) and `moved` what the Move buttons asked for.
   */
  const tab = (
    display: 'chart' | 'table',
    data: any,
    { width = 1000, later: laterPart = {} as any, order = [] as string[], drag = order.length > 0 } = {},
  ) => {
    const main = board();
    main.clientWidth = width;
    const opened: string[] = [];
    const moved: [string, number][] = [];
    const tlPlace = new Map<string, unknown>();
    const globals: Record<string, unknown> = {
      ...PAGE,
      t: { data: { boardTimeline: { on: true } }, view: 'timeline', marked: new Set(), timeline: { data, later: laterPart } },
      main,
      store: { getItem: () => JSON.stringify({ display }), setItem: () => undefined },
      openPanel: (id: string) => opened.push(id),
      toggletip: () => null,
      lazyPending: (text: string) => Object.assign(document.createElement('p'), { textContent: text }),
      tlPlace,
      tlSetRows: () => {
        tlPlace.clear();
        for (const id of order) tlPlace.set(id, { rowKey: 'plan', order: [...order], stepText: 'the plan' });
      },
      tlTableMove: (id: string, delta: number) => moved.push([id, delta]),
      tlDragOn: () => drag,
      tlMovable: () => false,
      tlBarTitle: () => '',
      tlSetChart: () => undefined,
      draw: () => undefined,
    };
    const src = `let tlChart = null; const tlSteps = [];\n${EL}\n${read('board/longlist.js')}\n${read('board/timeline.js').replace("'use strict';", '')}\nreturn drawTimeline;`;
    const drawTimeline = new Function(...Object.keys(globals), src)(...Object.values(globals)) as () => void;
    const draw = () => {
      main.replaceChildren();
      drawTimeline();
      return main;
    };
    return { draw, opened, moved };
  };
  const cannot = (main: El) => main.querySelector('.tl-cannot') as El;

  it('Cannot start: one group per reason with its count, id and title per task, and no terminal command', () => {
    const { draw, opened } = tab('chart', payload(seventeen()));
    const box = cannot(draw());
    expect(box.querySelector('h3')?.textContent).toBe('Cannot start (17)');
    expect(rowIds(box)).toHaveLength(10);
    byText('Show all 17', box).click();
    expect(rowIds(box)).toEqual(seventeen().map((u) => u.id));
    const heads = [...box.querySelectorAll('.ll-group')].map((g) => [g.querySelector('.ll-text')?.textContent, g.querySelector('.section-count')?.textContent]);
    expect(heads).toEqual([
      ['On hold: Scope freeze 14.12', '(12)'],
      ['Waiting on P-12 (waiting)', '(1)'],
      ['Waiting on P-13 (waiting)', '(1)'],
      ['Waiting on P-14 (waiting)', '(1)'],
      ['Waiting on P-15 (waiting)', '(1)'],
      ['No reason given', '(1)'],
    ]);
    expect(box.textContent?.match(/Scope freeze/g)).toHaveLength(1);
    expect(box.textContent).not.toMatch(/ravenseat|unknown|parked/);
    const row = box.querySelector('[data-row="H-3"] button') as El;
    expect(row.textContent).toBe('H-3 Held 3');
    row.click();
    expect(opened).toEqual(['H-3']);
  });

  it('a task with no title shows its id; markup in a title or a reason stays text', () => {
    const list = [
      { id: 'N-1', reason: '' },
      { id: 'X-1', title: MARKUP, reason: `parked by owner: ${MARKUP}` },
    ];
    for (const display of ['chart', 'table'] as const)
      for (const width of [390, 1440]) {
        const main = tab(display, payload(list), { width }).draw();
        expect(main.querySelector('[data-row="N-1"] button')?.textContent, `${display} ${width}`).toBe('N-1');
        expect(main.querySelector('img'), `${display} ${width}`).toBeNull();
        expect(main.textContent?.split(MARKUP).length, `${display} ${width}`).toBe(3);
      }
  });

  it('nothing that cannot start: no Cannot start list', () => {
    expect(cannot(tab('chart', payload([])).draw())).toBeNull();
  });

  it('the table folds by Running, Planned, Cannot start and Finished; Finished is closed at first and its header stays', () => {
    const main = tab('table', payload(seventeen())).draw();
    const table = main.querySelector('.ll-table table') as El;
    const folds = () => [...table.querySelectorAll('.fold-button')].map((b) => [b.textContent, b.getAttribute('aria-expanded')]);
    expect(folds()).toEqual([
      ['Running (1)', 'true'],
      ['Planned (12)', 'true'],
      ['Cannot start (17)', 'true'],
      ['Finished (3)', 'false'],
    ]);
    expect(rowIds(table)).not.toContain('F-1');
    byText('Finished (3)').click();
    expect(rowIds(main)).toEqual(expect.arrayContaining(['F-1', 'F-2', 'F-3']));
    byText('Show all 12 in Planned').click();
    expect(rowIds(main)).toContain('P-12');
    expect(main.textContent).not.toMatch(/ravenseat|Ran and running/);

    // One header for every group, and the rule that keeps it in view; a box that scrolls by itself would undo it.
    expect(main.querySelectorAll('.ll-table thead')).toHaveLength(1);
    const css = read('board/longlist.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string) => new RegExp(`(?:^|\\})\\s*${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule('.ll-table thead th')).toMatch(/position: sticky;[\s\S]*top:/);
    expect(rule('.ll-table thead th')).toMatch(/background:/);
    expect(rule('.ll-table')).not.toMatch(/overflow/);
  });

  it('a task in a state the four groups do not name is still in the table', () => {
    const d = payload([]) as any;
    d.stops = { 'R-1': { parked: { at: iso(NOW - 60_000), to: null, reason: 'Wait' }, ended: iso(NOW - 120_000), delivered: null, open: false } };
    const main = tab('table', d).draw();
    expect(rowIds(main)).toContain('R-1');
    expect(main.querySelector('[data-row="R-1"]')?.textContent).toMatch(/On hold/);
    expect(main.querySelector('[data-row="R-1"]')?.textContent).not.toMatch(/parked/i);
  });

  it('on a phone the table is two-line rows in the same folds, not a wide table', () => {
    const main = tab('table', payload(seventeen()), { width: 390 }).draw();
    expect(main.querySelector('table')).toBeNull();
    expect(buttons(main).filter((b) => b.className === 'fold-button').map((b) => b.textContent)).toEqual([
      'Running (1)', 'Planned (12)', 'Cannot start (17)', 'Finished (3)', 'Notes',
    ]);
    const row = main.querySelector('[data-row="P-1"]') as El;
    expect(row.querySelector('button')?.textContent).toBe('P-1 Title of P-1');
    expect(row.querySelector('.ll-meta')?.textContent).toMatch(/^in about 1 h/);
  });

  it('the switch from two-line rows to a table is at 900 px', () => {
    expect(tab('table', payload([]), { width: 899 }).draw().querySelector('.ll-table')).toBeNull();
    expect(tab('table', payload([]), { width: 900 }).draw().querySelector('.ll-table')).not.toBeNull();
  });

  describe.each([
    ['wide', 1440, ['Move up', 'Move down']],
    ['narrow', 390, ['Up', 'Down']],
  ] as const)('the Move buttons, %s', (_, width, words) => {
    const button = (id: string, dir: string) => board().querySelector(`[data-focus="tl:mv:${id}:${dir}"]`) as El;
    const planned = () => Array.from({ length: 12 }, (_x, i) => `P-${i + 1}`);
    /** A tab with the drag on, and move(): press the button, confirm in a dialog outside the list, draw the new order. */
    const moving = () => {
      const data = payload([]);
      const order = planned();
      const { draw, moved } = tab('table', data, { width, order });
      draw();
      const move = async (id: string, dir: 'up' | 'down') => {
        button(id, dir).focus();
        button(id, dir).click();
        const save = new El('button');
        body.append(save);
        save.focus();
        body.replaceChildren(board());
        const i = order.indexOf(id);
        const j = i + (dir === 'up' ? -1 : 1);
        const [a, b] = [order[i], order[j]].map((x) => data.schedule.tasks.find((task) => task.id === x)!);
        [a.start, b.start, a.end, b.end] = [b.start, a.start, b.end, a.end];
        [order[i], order[j]] = [order[j], order[i]];
        draw();
        await later();
      };
      return { move, moved };
    };
    const inPlan = () => rowIds().filter((id) => id?.startsWith('P-'));

    it('only a task with a place has them, with a full name; the first cannot go up; without the drag there are none', () => {
      const main = tab('table', payload([]), { width, order: planned() }).draw();
      expect([button('P-1', 'up'), button('P-1', 'down')].map((b) => b.textContent)).toEqual(words);
      expect(button('P-2', 'up').getAttribute('aria-label')).toBe('Move P-2 up');
      expect([button('P-1', 'up'), button('P-1', 'down'), button('P-2', 'up')].map((b) => b.hasAttribute('disabled'))).toEqual([true, false, false]);
      expect(button('R-1', 'up')).toBeNull();
      expect(main.querySelectorAll('thead th').some((h) => h.textContent === 'Order')).toBe(width === 1440);

      const off = tab('table', payload([]), { width }).draw();
      expect(off.querySelector('[data-focus="tl:mv:P-2:up"]')).toBeNull();
      expect(off.textContent).not.toContain('Order');
    });

    it('a task moved past row 10 keeps its row and the focus on its button', async () => {
      const { move, moved } = moving();
      expect(inPlan()).toHaveLength(10);
      await move('P-10', 'down');
      expect(moved).toEqual([['P-10', 1]]);
      expect(inPlan().slice(8)).toEqual(['P-9', 'P-11', 'P-10']);
      expect(document.activeElement).toBe(button('P-10', 'down'));
    });

    it('a task moved to the last or the first place keeps the focus, on the button that still works', async () => {
      const { move } = moving();
      await move('P-10', 'down');
      await move('P-10', 'down');
      expect(inPlan().at(-1)).toBe('P-10');
      expect(button('P-10', 'down').hasAttribute('disabled')).toBe(true);
      expect(document.activeElement.dataset.focus).toBe('tl:mv:P-10:up');
      await move('P-2', 'up');
      expect(inPlan()[0]).toBe('P-2');
      expect(document.activeElement.dataset.focus).toBe('tl:mv:P-2:down');
    });

    it('a task left alone in its step has no Move button that works, so the focus goes to the task itself', async () => {
      const order = ['P-1', 'P-2'];
      const { draw } = tab('table', payload([]), { width, order });
      draw();
      button('P-1', 'down').focus();
      order.pop();
      draw();
      await later();
      expect(['up', 'down'].map((dir) => button('P-1', dir).hasAttribute('disabled'))).toEqual([true, true]);
      expect(document.activeElement.dataset.focus).toBe('tl:row:P-1');
    });
  });

  it('the notes say how to drag only when the drag is on', () => {
    const order = ['P-1', 'P-2'];
    const said = (drag: boolean) => {
      const main = tab('chart', payload([]), { order, drag }).draw();
      const fold = byText('Legend and notes');
      expect(main.textContent).not.toContain('Drag a bar');
      fold.click();
      return main.textContent;
    };
    expect(said(true)).toContain('Drag a bar up or down to change its place in the step');
    expect(said(false)).not.toContain('Drag a bar');
  });

  it('a redraw of the Timeline keeps an open fold and the focus in it', async () => {
    const { draw } = tab('table', payload([]));
    draw();
    byText('Finished (3)').click();
    byText('F-2 Title of F-2').focus();
    const main = draw();
    await later();
    expect(rowIds(main)).toContain('F-2');
    expect(document.activeElement?.textContent).toBe('F-2 Title of F-2');
  });

  it('one line of intro; the legend and the notes sit in one closed fold', () => {
    const main = tab('chart', payload([])).draw();
    expect(main.querySelector('.tl-legend')).toBeNull();
    expect(main.textContent).not.toContain('The precision note.');
    const fold = byText('Legend and notes');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fold.click();
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(main.querySelectorAll('.tl-legend')).toHaveLength(1);
    expect(main.textContent).toContain('The precision note.');
    expect(main.textContent).toContain('2 proposed tasks are not in the plan until approved.');
  });

  it('no rows: the empty line and no notes, but what cannot start is still listed, also in the table', () => {
    const empty = (unscheduled: any[]) => ({ ...payload(unscheduled, { tasks: [], steps: [] }), ran: [] });
    const main = tab('chart', empty([]), { later: { pending: true } }).draw();
    expect(main.textContent).toContain('nothing is planned.');
    expect(byText('Legend and notes')).toBeUndefined();
    expect(main.textContent).not.toMatch(/precision note|Working out/);
    for (const display of ['chart', 'table'] as const) expect(rowIds(tab(display, empty(seventeen())).draw()), display).toContain('H-1');
  });

  it('a failed part is said outside the fold', () => {
    const main = tab('chart', payload([]), { later: { error: 'play failed' } }).draw();
    expect(main.textContent).toContain('Could not work out the likely range per step: play failed');
  });
});

describe('the page', () => {
  it('index.html loads the list before the views that use it, and its styles after board.css', () => {
    const scripts = boardScripts();
    expect(scripts.indexOf('board/longlist.js')).toBeGreaterThan(scripts.indexOf('board/core.js'));
    expect(scripts.indexOf('board/longlist.js')).toBeLessThan(scripts.indexOf('board/cards.js'));
    const html = read('index.html');
    expect(html.indexOf('href="/board/longlist.css"')).toBeGreaterThan(html.indexOf('href="/board.css"'));
  });

  it('the styles take colours, type and spacing from the tokens', () => {
    const css = read('board/longlist.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    for (const m of css.matchAll(/font-size: ([^;]+);/g)) expect(m[1]).toMatch(/^(var\(--text-.*|inherit)$/);
    for (const m of css.matchAll(/font-weight: ([^;]+);/g)) expect(m[1]).toMatch(/^(400|600|inherit)$/);
    for (const m of css.matchAll(/(?:padding|margin|gap)[a-z-]*: ([^;]+);/g)) expect(m[1]).not.toMatch(/\d+px/);
  });
});
