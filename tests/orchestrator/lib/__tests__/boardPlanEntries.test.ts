// =============================================================
// boardPlanEntries.test.ts: Plan entries opens on entries, and the list stays where it is (BOARD-ENTRIES-1; findings
// IP-09 and IP-10 in plans/board-uiux-info-pages-2026-12-23.md).
//
// What the tests prove, with the real plans.js, read.js, work.js and board/longlist.js:
//   - one area: no area row, and the first project is open; several areas: the area rows stay,
//   - a project shows its entries in the shared long list (10 rows, then Show all), and a selected entry is always drawn,
//   - a search finds an entry in a group the viewer closed,
//   - nothing above the list changes when the document check answers or fails, and a failed check says so.
//
// The files run on a small stand-in page (class El, as in boardLongList.test.ts) with every browser name passed in, so
// nothing global is touched. It has no layout: "does not move" is that everything drawn before the list is the same, and
// that the band comes after it. The whole room in a real DOM is drawn by queueBoardPlansCuts.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
type Any = any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

/** One element of the stand-in page: what the plans scripts and these tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, (e: Any) => unknown][] = [];
  scrollTop = 0;
  scrollLeft = 0;
  selectionStart = 0;
  value = '';
  style = { setProperty: (k: string, v: unknown) => void this.attrs.set(`style ${k}`, String(v)) };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k)}`),
    set: (_, k, v) => (this.attrs.set(`data-${String(k)}`, String(v)), true),
  });
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => this.classList.toggle(c, true),
    remove: (...cs: string[]) => cs.forEach((c) => this.classList.toggle(c, false)),
    toggle: (c: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
  };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get id() {
    return this.attrs.get('id') ?? '';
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
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
  }
  get children() {
    return this.childNodes.filter((c): c is El => c instanceof El);
  }
  get isConnected(): boolean {
    return this.tagName === 'BODY' || (this.parentElement?.isConnected ?? false);
  }
  /** The element as text, to compare what is drawn. */
  get drawn(): string {
    const attrs = [...this.attrs].map(([k, v]) => ` ${k}="${v}"`).join('');
    return `<${this.tagName}${attrs}>${this.childNodes.map((c) => (typeof c === 'string' ? c : c.drawn)).join('')}`;
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof El) n.parentElement = this;
      this.childNodes.push(n instanceof El ? n : String(n));
    }
  }
  after(n: El) {
    this.parentElement!.append(n);
  }
  replaceChildren(...nodes: unknown[]) {
    for (const c of this.children) c.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: (e: Any) => unknown) {
    this.listeners.push([type, fn]);
  }
  fire(type: string) {
    for (let n: El | null = this; n; n = n.parentElement)
      for (const [on, fn] of [...n.listeners]) if (on === type) fn({ type, target: this, currentTarget: n, preventDefault() {}, stopPropagation() {} });
  }
  click() {
    if (!this.attrs.has('disabled')) this.fire('click');
  }
  focus() {}
  scrollIntoView() {}
  setSelectionRange() {}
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
  querySelectorAll(selector: string): El[] {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** Web storage as the scripts use it. */
class Store {
  kept: Map<string, string>;
  constructor(kept: Record<string, string> = {}) {
    this.kept = new Map(Object.entries(kept));
  }
  getItem(k: string) {
    return this.kept.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.kept.set(k, String(v));
  }
  removeItem(k: string) {
    this.kept.delete(k);
  }
}

const EL = /^function el\([\s\S]*?^\}/m.exec(clientSource('board/core.js'))?.[0] ?? '';
const SOURCES = [
  `${EL}\n${clientSource('board/longlist.js')}\nwindow.longList = longList;`,
  ...['read', 'work', 'plans'].map((n) => clientSource(`plans/${n}.js`)),
];

const entry = (id: string, project: string, extra: Any = {}) => ({
  id,
  title: `Title of ${id}`,
  project,
  priority: 'later',
  maturity: 'ready',
  sources: [],
  created: '2026-11-01',
  ...extra,
});
const PROJECTS = { alpha: { title: 'Alpha', summary: 'Alpha' }, beta: { title: 'Beta', summary: 'Beta' } };
const ALPHA = Array.from({ length: 14 }, (_, i) => entry(`PL-A${i + 1}`, 'alpha'));
const BETA = [entry('PL-B1', 'beta', { title: 'The hidden needle' }), entry('PL-B2', 'beta')];
const AREA = '(without-module)';
const OPEN = 'queue-board-plans-open';
const BOX_OPEN = 'queue-board-plans-unregistered-open';

/** Lets the answered fetches and the drawing after them run. */
const settle = () => new Promise((ok) => setImmediate(ok));

/** Draws Plan entries for these entries. The document check waits until `answer` is called with its answer. */
async function open(entries: Any[], { search = '', stored = {} as Record<string, string>, projects = PROJECTS as Any } = {}) {
  const body = new El('body');
  for (const [tag, id] of [
    ['div', 'room-option'],
    ['button', 'room-plans'],
    ['button', 'room-queue'],
    ['main', 'plans-room'],
  ]) {
    const e = new El(tag);
    e.setAttribute('id', id);
    body.append(e);
  }
  const document = {
    body,
    title: '',
    hidden: false,
    activeElement: body,
    addEventListener() {},
    createElement: (tag: string) => new El(tag),
    createTextNode: (t: string) => t,
    getElementById: (id: string) => body.querySelector(`[id="${id}"]`),
    querySelector: (q: string) => body.querySelector(q),
    contains: (e: El) => body.contains(e),
  };
  const localStorage = new Store(stored);
  const location = { pathname: '/', search: `?room=plans&surface=entries${search}` };
  const go = (_: unknown, __: string, url: string) => {
    location.search = url.slice(1);
  };
  // The search field waits before it searches; the test runs that wait itself. The live update's loop never runs.
  let waiting: { fn: () => void; ms: number }[] = [];
  const onFocus: (() => void)[] = [];
  let data = {
    ...V.plansData({ version: 1, entries, archive: {}, changelog: [] }, { tasks: [], projects }, { now: new Date('2026-12-23T10:00:00Z') }),
    exists: true,
  };
  let check: (a: Any) => void = () => {};
  const newCheck = () =>
    new Promise<Any>((ok) => {
      check = ok;
    });
  let checked = newCheck();
  const page: Record<string, unknown> = {
    document,
    localStorage,
    location,
    window: {
      addEventListener: (type: string, fn: () => void) => void (type === 'focus' && onFocus.push(fn)),
      innerWidth: 1440,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      QueuePlanView: V,
      QueueFeatures: { on: () => true },
      QueueA11y: { tabMeasure: () => null },
    },
    sessionStorage: new Store({ 'queue-board-key': 'fake-key' }),
    history: { pushState: go, replaceState: go },
    navigator: {},
    CSS: { escape: (x: string) => x },
    ResizeObserver: undefined,
    requestAnimationFrame: () => 0,
    setInterval: () => 0,
    setTimeout: (fn: () => void, ms: number) => waiting.push({ fn, ms }),
    clearTimeout() {},
    fetch: async (url: string) => {
      if (url.startsWith('/api/plan-check')) return checked;
      return { ok: true, status: 200, json: async () => (url.startsWith('/api/plans') ? { data, version: 'v1' } : { hits: [] }) };
    },
  };
  for (const src of SOURCES) new Function(...Object.keys(page), src)(...Object.values(page));
  await settle();
  const room = document.getElementById('plans-room') as El;
  const one = (q: string) => room.querySelector(q);
  return {
    room,
    one,
    kept: () => ({ [OPEN]: localStorage.getItem(OPEN) ?? '[]' }),
    ids: () => room.querySelectorAll('.plans-middle .plans-entry').map((e) => e.dataset.entry),
    fold: (key: string) => one(`[data-focus="g:${key}"]`),
    button: (text: string) => room.querySelectorAll('button').find((b) => b.textContent.startsWith(text)),
    async answer(a: Any) {
      check(a);
      await settle();
    },
    /** The register changed on disk, and the viewer comes back to the page: it is read again, and so are the documents. */
    async change() {
      data = { ...data, changed: '2026-12-23T11:00:00Z' };
      checked = newCheck();
      for (const fn of onFocus) fn();
      await settle();
    },
    async type(text: string) {
      const field = one('[data-focus="search"]')!;
      field.value = text;
      field.fire('input');
      const now = waiting.filter((x) => x.ms === 200);
      waiting = waiting.filter((x) => x.ms !== 200);
      for (const x of now) x.fn();
      await settle();
    },
  };
}

const found = (n: number) => {
  const paths = Array.from({ length: n }, (_, i) => `docs/x${i}.md`);
  return { ok: true, status: 200, json: async () => ({ ok: true, unregistered: paths, groups: n ? [{ text: 'docs', paths }] : [] }) };
};
const FAILED = { ok: false, status: 500, json: async () => ({ message: 'plan check broke' }) };

describe('Plan entries opens on entries', () => {
  it('with one area, entries of the first project show at once, without an area row', async () => {
    const p = await open([...BETA, ...ALPHA]);
    expect(p.ids()).toHaveLength(10);
    expect(p.ids().every((id) => id?.startsWith('PL-A'))).toBe(true);
    expect(p.one('.plans-row-module')).toBeNull();
    expect(p.fold(`p:${AREA}/alpha`)?.getAttribute('aria-expanded')).toBe('true');
    expect(p.fold(`p:${AREA}/beta`)?.getAttribute('aria-expanded')).toBe('false');
  });

  it('the first project can be closed, and stays closed on the next visit', async () => {
    const p = await open([...ALPHA, ...BETA]);
    p.fold(`p:${AREA}/alpha`)!.click();
    expect(p.ids()).toEqual([]);
    const again = await open([...ALPHA, ...BETA], { stored: p.kept() });
    expect(again.ids()).toEqual([]);
    again.fold(`p:${AREA}/alpha`)!.click();
    expect(again.ids()).toHaveLength(10);
  });

  it('several areas: the area level stays, with the first one open on its first project', async () => {
    // An entry's area is its project's.
    const projects = { alpha: { ...PROJECTS.alpha, area: 'one' }, beta: { ...PROJECTS.beta, area: 'two' } };
    const p = await open([...ALPHA, ...BETA], { projects });
    expect(p.room.querySelectorAll('.plans-row-module')).toHaveLength(2);
    expect(p.fold('m:one')?.getAttribute('aria-expanded')).toBe('true');
    expect(p.fold('m:two')?.getAttribute('aria-expanded')).toBe('false');
    expect(p.ids()).toHaveLength(10);
    // A search that leaves one of them still says which area it is.
    await p.type('needle');
    expect(p.ids()).toEqual(['PL-B1']);
    expect(p.fold('m:two')).not.toBeNull();
  });

  it('a project shows 10 entries and the rest on Show all, through a redraw', async () => {
    const p = await open([...ALPHA, ...BETA]);
    p.button('Show all 14')!.click();
    expect(p.ids()).toHaveLength(14);
    await p.answer(found(3));
    expect(p.ids()).toHaveLength(14);
  });

  it('a selected entry past the first 10 is drawn', async () => {
    const all = await open(ALPHA);
    all.button('Show all 14')!.click();
    const hidden = all.ids().at(-1)!;
    const p = await open(ALPHA, { search: `&entry=${hidden}` });
    expect(p.one('.plans-entry.selected')?.dataset.entry).toBe(hidden);
  });

  it('no entries: the empty state, and no list', async () => {
    const p = await open([]);
    expect(p.one('.plans-tree')).toBeNull();
    expect(p.one('.plans-middle .empty')?.textContent).toBe('No entries in the register.');
  });
});

describe('a search and closed groups', () => {
  it('a search finds an entry in a closed group', async () => {
    const p = await open([...ALPHA, ...BETA]);
    expect(p.fold(`p:${AREA}/beta`)?.getAttribute('aria-expanded')).toBe('false');
    await p.type('needle');
    expect(p.ids()).toEqual(['PL-B1']);
  });

  it('also in the first project after the viewer closed it', async () => {
    const p = await open([...ALPHA, ...BETA]);
    p.fold(`p:${AREA}/alpha`)!.click();
    await p.type('Title of PL-A13');
    expect(p.ids()).toEqual(['PL-A13']);
  });

  it('more than 10 matches: all are shown, and the list is short again without the search', async () => {
    const p = await open([...ALPHA, ...BETA]);
    await p.type('Title of PL-A');
    expect(p.ids()).toHaveLength(14);
    await p.type('');
    expect(p.ids()).toHaveLength(10);
  });

  const MANY = [...ALPHA, ...Array.from({ length: 11 }, (_, i) => entry(`PL-A${i + 15}`, 'alpha'))];

  it('all matches are shown also after "Show 10 more", and the list has its 20 again afterwards', async () => {
    const p = await open(MANY);
    p.button('Show 10 more')!.click();
    expect(p.ids()).toHaveLength(20);
    await p.type('Title of PL-A');
    expect(p.ids()).toHaveLength(25);
    await p.type('');
    expect(p.ids()).toHaveLength(20);
  });

  it('all matches are shown also when the 13th entry is selected', async () => {
    const all = await open(ALPHA);
    all.button('Show all 14')!.click();
    const p = await open(ALPHA, { search: `&entry=${all.ids()[12]}` });
    expect(p.ids()).toHaveLength(13);
    await p.type('Title of PL-A');
    expect(p.ids()).toHaveLength(14);
  });
});

describe('the document check', () => {
  const at = (room: El, c: string) => room.children.findIndex((e) => e.classList.contains(c));
  /** Everything drawn before the list. */
  const above = (room: El) => {
    const list = at(room, 'plans-grid');
    expect(list).toBeGreaterThan(0);
    return room.children.slice(0, list).map((e) => e.drawn);
  };

  for (const [name, answer, says] of [
    ['finds documents', found(360), 'Unregistered: 360 documents without a plan entry'],
    ['finds none', found(0), null],
    ['fails', FAILED, 'Unregistered: could not check'],
  ] as const)
    it(`the list does not move when the document check answers: it ${name}`, async () => {
      // The box was left open last time: its documents come with the answer too.
      const p = await open(ALPHA, { stored: { [BOX_OPEN]: '1' } });
      const before = above(p.room);
      expect(p.one('.unregistered-toggle')?.textContent).toBe('Unregistered: checking …');
      await p.answer(answer);
      expect(above(p.room)).toEqual(before);
      expect(p.one('.unregistered-toggle')?.textContent ?? null).toBe(says);
      if (says) expect(at(p.room, 'unregistered')).toBeGreaterThan(at(p.room, 'plans-grid'));
    });

  it.each([[3, ', 3 last time'], [0, '']])('a check that fails after one that found %i says so', async (n, last) => {
    const p = await open(ALPHA);
    await p.answer(found(n));
    await p.change();
    await p.answer(FAILED);
    expect(p.one('.unregistered-toggle')?.textContent).toBe(`Unregistered: could not check${last}`);
  });

  it('a failed check says why when it is opened', async () => {
    const p = await open(ALPHA);
    await p.answer(FAILED);
    p.one('.unregistered-toggle')!.click();
    expect(p.one('.unregistered [role="alert"]')?.textContent).toBe('plan check broke');
  });
});
