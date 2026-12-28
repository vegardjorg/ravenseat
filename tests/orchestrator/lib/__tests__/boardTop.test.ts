// =============================================================
// boardTop.test.ts (BOARD-TOP-1): the top of the Queue view.
//   - work on hold is counted by itself in a neutral tile, never in the red Blocked number, and each number leads to
//     exactly the cards it counts
//   - "Without project (N)" is one more quick filter: it filters the cards and opens the list with the proposals
//   - every control the top had is still there, and the search in the board says "Filter cards"
//
// The real code of board/views.js (the quick filters and the overview numbers) and board/decide.js (the Sort list) draws
// on a small stand-in page (class El, as in boardInboxRead.test.ts). draw() below does what the board's draw() does with
// them: the filter row first, then the cards that pass it and the search.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
const search = require('../../../../plugin/scripts/orchestrator/lib/boardSearch.js') as any;

type Listener = (e: any) => unknown;
/** One element of the stand-in page: what the client code and these tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  scrollTop = 0;
  value = '';
  dataset = new Proxy({} as Record<string, string | undefined>, { get: (_, k) => this.attrs.get(`data-${String(k)}`) });
  classList = { contains: (c: string) => this.className.split(' ').includes(c) };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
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
  get checked() {
    return this.attrs.has('checked');
  }
  get open() {
    return this.attrs.has('open');
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
  }
  get isConnected(): boolean {
    return this === body || (this.parentElement?.isConnected ?? false);
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
  }
  append(...nodes: (El | string)[]) {
    for (const n of nodes) {
      if (n instanceof El) n.parentElement = this;
      this.childNodes.push(n);
    }
  }
  before(node: El) {
    node.parentElement = this.parentElement;
    this.parentElement!.childNodes.splice(this.parentElement!.childNodes.indexOf(this), 0, node);
  }
  replaceChildren(...nodes: (El | string)[]) {
    for (const c of this.childNodes) if (c instanceof El) c.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  click() {
    const fire = (type: string) => {
      for (const [on, fn] of this.listeners) if (on === type) fn({ type, target: this, preventDefault: () => undefined });
    };
    const box = this.attrs.get('type') === 'checkbox';
    if (box && !this.attrs.delete('checked')) this.attrs.set('checked', '');
    fire('click');
    if (box) fire('change');
  }
  focus() {
    if (this.isConnected && /^(BUTTON|INPUT|SUMMARY)$/.test(this.tagName)) page.focused = this;
  }
  /** One selector step: a tag, .class, [attr] and [attr="value"]. */
  is(step: string): boolean {
    const parts = [...step.matchAll(/^[a-z]+|\.[\w-]+|\[([\w-]+)(?:="([^"]*)")?\]/g)];
    if (parts.map((m) => m[0]).join('') !== step) throw new Error(`the stand-in page does not know the selector ${step}`);
    return parts.every(([s, name, value]) => {
      if (name) return value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value;
      return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tagName === s.toUpperCase();
    });
  }
  closest(step: string): El | null {
    return this.is(step) ? this : (this.parentElement?.closest(step) ?? null);
  }
  all(): El[] {
    return this.childNodes.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
  }
  /** `a > b` or one step. */
  querySelectorAll(selector: string): El[] {
    const [last, parent] = selector.split(' > ').reverse();
    return this.all().filter((n) => n.is(last) && (!parent || !!n.parentElement?.is(parent)));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const body = new El('body');
const page = {
  focused: null as El | null,
  get activeElement(): El {
    return this.focused?.isConnected ? this.focused : body;
  },
  createElement: (tag: string) => new El(tag),
};

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');
const html = read('index.html');
/** The source from the line that starts with `from` up to the one that starts with `to`. */
const slice = (file: string, from: string, to: string) => {
  const src = read(file);
  const [a, b] = [src.indexOf(`\n${from}`), src.indexOf(`\n${to}`)];
  if (a < 0 || b < a) throw new Error(`${file} has no part from "${from}" to "${to}"`);
  return src.slice(a, b);
};
const fn = (file: string, name: string) => {
  const src = new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(read(file))?.[0];
  if (!src) throw new Error(`${file} has no function ${name}`);
  return src;
};
const CODE = [
  fn('board/core.js', 'el'),
  slice('board/views.js', 'const QUICK_STORAGE', 'function ownViews()'),
  fn('board/views.js', 'useView'),
  fn('board/views.js', 'clearAll'),
  slice('board/decide.js', 'function strongSortIds', '// ---- "Since you left"'),
  'return { drawQuickFilters, quickMatch };',
].join('\n');

const store = new Map<string, string>();
let t: any;
let quick: { drawQuickFilters: () => void; quickMatch: (k: any) => boolean };
let shown: string[] = [];
let bulk: unknown[] = [];

/** What the board's draw() does with the parts under test, in its order. */
function draw() {
  quick.drawQuickFilters();
  const all = Object.values<any[]>(t.data.columns).flat();
  shown = all
    .filter((k) => quick.quickMatch(k) && search.matches(k, search.parse(t.filter.search)))
    .map((k) => k.id)
    .sort();
}

/** The page opened anew, with what the browser remembers (`store`). */
function openPage() {
  const ids: Record<string, El> = {};
  for (const id of ['search', 'status-line', 'quick-filters']) ids[id] = new El(id === 'search' ? 'input' : 'div');
  body.replaceChildren(...Object.values(ids));
  page.focused = null;
  t = { data: null, view: 'flat', filter: { search: '', selected: {} }, selectedSort: new Set(), decide: {}, special: null, viewName: null };
  bulk = [];
  const none = () => undefined;
  const given: Record<string, unknown> = {
    t,
    draw,
    document: page,
    window: { QueueSearch: search },
    CSS: { escape: (s: string) => s },
    $: (id: string) => ids[id] ?? null,
    store: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    saveLocally: (k: string, v: unknown) => void store.set(k, JSON.stringify(v)),
    boardNow: () => Date.now(),
    waitingCount: () => 0,
    countFilters: () => 0,
    openDecisions: none,
    openPanel: none,
    openBulk: (action: string, chosen: string[]) => void bulk.push([action, chosen]),
    markable: () => true,
    closeFilter: none,
    saveFilter: none,
    drawFilter: none,
    filterButton: new El('button'),
    setView: (v: string) => (t.view = v),
    SPECIAL: {},
    VIEWS: ['flat', 'lanes', 'graph'],
    GROUPINGS: {},
  };
  // eslint-disable-next-line no-new-func
  quick = new Function(...Object.keys(given), CODE)(...Object.values(given));
}

const iso = new Date(Date.now() - 86_400_000 / 2).toISOString();
const task = (id: string, own: object = {}) => ({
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
  mission: `scripts/.queue/mission/${id}.md`,
  added_by: 'test',
  added_at: iso,
  ...own,
});
const parked = { parked: { reason: 'later', by: 'owner' } };
const uncertain = (id: string, proposed: string | null = null) => ({ id, title: `Task ${id}`, type: 'sort', now: 'without-project', proposed });

/** The board gets this queue. The Sort rows are set directly, so the test does not depend on the classifier. */
function show(tasks: object[], sort: object[] = []) {
  const data = B.board({
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks,
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  });
  t.data = { ...data, inbox: { ...data.inbox, sort } };
  draw();
}
const q = (selector: string) => body.querySelector(selector);
const click = (selector: string) => {
  const node = q(selector);
  expect(node, selector).not.toBeNull();
  node!.focus();
  node!.click();
};
const tile = (key: string) => q(`[data-overview="${key}"]`);
const number = (key: string) => tile(key)?.querySelector('.overview-number')?.textContent ?? null;
const CHIP = '[data-quick="noProject"]';

beforeEach(() => {
  store.clear();
  openPage();
});

describe('On hold is counted by itself', () => {
  const tasks = [
    task('EX-1'), // ready
    task('EX-2', { depends_on: ['EX-1'] }), // stuck without a choice
    task('EX-3', parked),
    task('EX-4', { ...parked, depends_on: ['EX-1'] }), // on hold and waiting for another task
    task('EX-5', { hold: { reason: 'not before the launch', from: iso } }), // the owner's hold
  ];

  it('work on hold is never in the red Blocked number, and On hold is neutral', () => {
    show(tasks);
    expect(number('blocked')).toBe('1');
    expect(number('onHold')).toBe('3');
    expect(tile('blocked')!.classList.contains('attention')).toBe(true);
    expect(tile('onHold')!.classList.contains('attention')).toBe(false);
  });

  it('a task both on hold and waiting for another task is counted once, as on hold', () => {
    show([task('EX-1'), task('EX-4', { ...parked, depends_on: ['EX-1'] })]);
    expect(number('blocked')).toBe('0');
    expect(number('onHold')).toBe('1');
    expect(tile('blocked')!.classList.contains('attention')).toBe(false);
  });

  it('nothing on hold: no On hold count', () => {
    show([task('EX-1'), task('EX-2', { depends_on: ['EX-1'] })]);
    expect(number('blocked')).toBe('1');
    expect(tile('onHold')).toBeNull();
  });

  it('a press shows exactly the cards the number counts, as a pressed filter that can be taken off', () => {
    show(tasks);
    click('[data-overview="blocked"]');
    expect(shown).toEqual(['EX-2']);
    click('[data-overview="onHold"]');
    expect(shown).toEqual(['EX-3', 'EX-4', 'EX-5']);
    expect(page.activeElement).toBe(tile('onHold'));
    expect(q('[data-quick="onHold"]')!.attrs.get('aria-pressed')).toBe('true');
    click('[data-quick="onHold"]');
    expect(shown).toEqual(['EX-1', 'EX-2', 'EX-3', 'EX-4', 'EX-5']);
    expect(q('[data-quick="onHold"]')).toBeNull();
    expect(page.activeElement).toBe(q('[data-quick]')); // the button is gone, the focus is not lost
  });

  it('the filter a number set is not remembered: the page opens with every card', () => {
    show(tasks);
    click('[data-overview="onHold"]');
    click('[data-quick="changed24"]');
    openPage();
    show(tasks);
    expect([...t.quick]).toEqual(['changed24']);
  });
});

describe('Without project is a quick filter beside the others', () => {
  const tasks = [task('EX-1'), task('EX-2'), task('EX-3')];
  const two = [uncertain('EX-2', 'ex'), uncertain('EX-3', 'ex')];

  it('it stands right after the other quick filters, with their look and its count', () => {
    show(tasks, two);
    const filters = body.querySelectorAll('.quick-filter');
    expect(filters.map((f) => f.textContent)).toEqual(['Changed 24 h', 'Older than usual', 'Red gate', 'Without project (2)']);
    expect(q(CHIP)!.className).toBe(filters[0].className);
  });

  it('a press shows only its cards and opens the proposals; Clear all and a second press take it off', () => {
    show(tasks, two);
    expect(shown).toEqual(['EX-1', 'EX-2', 'EX-3']);
    click(CHIP);
    expect(shown).toEqual(['EX-2', 'EX-3']);
    expect(q(CHIP)!.classList.contains('active')).toBe(true);
    expect(page.activeElement).toBe(q(CHIP));
    expect(q('.decide-sort')!.open).toBe(true);
    expect(body.querySelectorAll('.decide-sort-row')).toHaveLength(2);
    click('.quick-clear');
    expect(shown).toEqual(['EX-1', 'EX-2', 'EX-3']);
    expect(q('.decide-sort')!.open).toBe(false);
    click(CHIP);
    click(CHIP);
    expect(shown).toEqual(['EX-1', 'EX-2', 'EX-3']);
  });

  it('a tick in the open list keeps the scroll and the focus', () => {
    show(tasks, two);
    click(CHIP);
    q('.decide-sort > .decide-list')!.scrollTop = 40;
    click('[data-focus="sort:EX-3"]');
    expect(q('[data-focus="sort:EX-3"]')!.checked).toBe(true);
    expect(page.activeElement).toBe(q('[data-focus="sort:EX-3"]'));
    expect(q('.decide-sort > .decide-list')!.scrollTop).toBe(40);
    click('[data-focus="sort-accept"]');
    expect(bulk).toEqual([['accept-suggestion', ['EX-3']]]);
  });

  it('it combines with another quick filter', () => {
    show(tasks, two);
    for (const k of t.data.columns.queue) k.changed_at = new Date(Date.now() - (k.id === 'EX-2' ? 9 : 0) * 86_400_000).toISOString();
    click('[data-quick="changed24"]');
    expect(shown).toEqual(['EX-1', 'EX-3']);
    click(CHIP);
    expect(shown).toEqual(['EX-3']);
  });

  it('no tasks without a project: no such filter, also when it was on as the last one got its project', () => {
    show(tasks);
    expect(q(CHIP)).toBeNull();
    show(tasks, [uncertain('EX-2')]);
    click(CHIP);
    expect(shown).toEqual(['EX-2']);
    show(tasks);
    expect(q(CHIP)).toBeNull();
    expect(shown).toEqual(['EX-1', 'EX-2', 'EX-3']);
    expect(q('.quick-clear')).toBeNull();
    expect(store.get('queue-board-quick')).toBe('[]');
  });
});

describe('CLIENT-RESTS-1: the hint on the empty queue card', () => {
  it('names the ravenseat command before the slash command of Claude Code', () => {
    const code = [fn('board/core.js', 'el'), fn('board/top.js', 'onboardingCard'), 'return onboardingCard();'].join('\n');
    const given = { t: { data: { checks: { next: {} } } }, document: page, LEARN_LINK: 'Learn', openHelp: () => undefined, window: {} };
    // eslint-disable-next-line no-new-func
    const card = new Function(...Object.keys(given), code)(...Object.values(given)) as El;
    expect(card.textContent).toContain('When you are ready: ravenseat kickstart adds automatic checks one step at a time (in Claude Code: /ravenseat:kickstart). It is optional.');
  });
});

describe('the controls in the top', () => {
  it('every control that was in the top is still there', () => {
    const top = html.slice(html.indexOf('<header class="top">'), html.indexOf('</header>'));
    const rooms = ['room-plans', 'room-queue', 'show-decisions', 'show-checks', 'show-plugins', 'palette-open', 'settings'];
    const tabs = ['show-flat', 'show-lanes', 'show-plan', 'show-graph', 'show-timeline', 'show-cloud', 'show-statistics'];
    for (const id of [...rooms, ...tabs, 'search', 'filter-button', 'grouping']) expect(top).toContain(`id="${id}"`);
    show([task('EX-1'), task('EX-2')], [uncertain('EX-2', 'ex')]);
    for (const key of ['running', 'waiting', 'done7', 'blocked']) expect(tile(key), key).not.toBeNull();
    for (const id of ['changed24', 'aging', 'gateRed']) expect(q(`[data-quick="${id}"]`), id).not.toBeNull();
    // The list behind "Without project" keeps its own buttons.
    click(CHIP);
    expect(q('.decide-sort')!.querySelectorAll('button').map((b) => b.textContent)).toEqual([
      'EX-2',
      'Accept proposal',
      'Select all with proposal',
      'Accept all proposals for selected (0)',
    ]);
  });

  it('the search in the board says Filter cards, the other one Search / Go to', () => {
    const box = /<input\s+id="search"[\s\S]*?\/>/.exec(html)![0];
    expect(box).toContain('placeholder="Filter cards"');
    expect(box).toContain('aria-label="Filter cards"');
    expect(box).toMatch(/title="Filter the cards by id, title or feature\./);
    expect(html).toContain('Search / Go to <kbd>');
  });
});
