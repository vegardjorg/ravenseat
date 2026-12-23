// =============================================================
// boardInboxRead.test.ts: the Inbox and the plan page can be read (BOARD-INBOX-1).
//
// The real client files (plans/triage.js, roadmap.js, read.js and board/longlist.js) draw on a small stand-in page (class
// El, as in boardLongList.test.ts) with a stand-in for plans.js: it holds the Inbox state and redraws, as plans.js does.
// The page has no layout, so a cut text is a height set on its element, and what only CSS does (the columns from
// 1200 px) is read as text.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;

type Listener = (e: any) => unknown;
/** One element of the stand-in page: what the client files and these tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  style = { setProperty: (k: string, v: unknown) => void this.attrs.set(`style ${k}`, String(v)) };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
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
  /** The reader scrolls to a block with this; the last one asked for is kept. */
  get offsetTop() {
    if (this.dataset.block) document.scrolledTo = this;
    return 0;
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
  }
  remove() {
    const from = this.parentElement;
    if (from) from.childNodes = from.childNodes.filter((c) => c !== this);
    this.parentElement = null;
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof El) {
        n.remove();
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
  fire(type: string) {
    const e = { type, target: this as El, currentTarget: this as El, preventDefault: () => undefined, stopPropagation: () => undefined };
    const up: { listeners: [string, Listener][] }[] = [];
    for (let n: El | null = this; n; n = n.parentElement) up.push(n);
    if (this.isConnected) up.push(document);
    for (const n of up) for (const [on, fn] of [...n.listeners]) if (on === type) fn(e);
  }
  click() {
    if (this.attrs.has('disabled')) return;
    const box = this.attrs.get('type') === 'checkbox';
    if (box && !this.attrs.delete('checked')) this.attrs.set('checked', '');
    this.fire('click');
    if (box) this.fire('change');
  }
  /** Only a control, or an element with a tabindex, on the page can take the focus. */
  focus() {
    const can = this.attrs.has('tabindex') || (/^(BUTTON|INPUT|SELECT)$/.test(this.tagName) && !this.attrs.has('disabled'));
    if (!can || !this.isConnected) return;
    document.focused = this;
    this.fire('focusin');
  }
  /** One selector step: a tag, .class, [attr] and [attr="value"]. Anything else throws. */
  is(step: string): boolean {
    const parts = [...step.matchAll(/^[a-z]\w*|\.[\w-]+|\[([\w-]+)(?:="([^"]*)")?\]/g)];
    if (parts.map((m) => m[0]).join('') !== step) throw new Error(`the stand-in page does not know the selector ${step}`);
    return parts.every(([s, name, value]) => {
      if (name) return value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value;
      return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tagName === s.toUpperCase();
    });
  }
  /** `a b`: the last step is this element, the others are around it. */
  matches(selector: string): boolean {
    const hit = (n: El, steps: string[]): boolean => {
      if (!n.is(steps.at(-1)!)) return false;
      if (steps.length === 1) return true;
      for (let p = n.parentElement; p; p = p.parentElement) if (hit(p, steps.slice(0, -1))) return true;
      return false;
    };
    return hit(this, selector.match(/(?:[^\s"]|"[^"]*")+/g) ?? ['']);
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
  scrolledTo: null as El | null,
  listeners: [] as [string, Listener][],
  get activeElement(): El {
    return this.focused?.isConnected ? this.focused : body;
  },
  addEventListener: (type: string, fn: Listener) => void document.listeners.push([type, fn]),
  createElement: (tag: string) => new El(tag),
  createTextNode: (text: string) => text,
  querySelector: (s: string) => body.querySelector(s),
  querySelectorAll: (s: string) => body.querySelectorAll(s),
};
const w: any = {};
let doc = '';
/** What the client files take from the browser. */
const PAGE = {
  document,
  window: w,
  sessionStorage: { getItem: () => 'fake-key' },
  localStorage: { getItem: () => null },
  fetch: async () => ({ ok: true, status: 200, json: async () => ({ text: doc, changed: '2026-12-20' }) }),
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  ResizeObserver: undefined,
};
const run = (js: string) => new Function(...Object.keys(PAGE), js)(...Object.values(PAGE));

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');
const EL = /^function el\([\s\S]*?^\}/m.exec(read('board/core.js'))?.[0] ?? '';
const plansCss = read('plans/plans.css').replace(/\/\*[\s\S]*?\*\//g, '');
const later = () => new Promise((ok) => setTimeout(ok, 0));

w.QueuePlanView = V;
// The browser shares the top-level names of the board's classic scripts on window; here they are put there.
w.el = run(`${EL}\n${read('board/longlist.js')}\nObject.assign(window, { longText, longFold, longFoldButton });\nreturn el;`);
const LONG = 'A summary that goes on well past the two hundred characters the Roadmap sentence is cut at. '.repeat(5).trim();
const TITLE = 'A title of a track finding that is far too long for one line in the list and says the important thing at its very end';

/** Draws `build(h)` in the page and draws it again on each change, as plans.js draw() does. */
function mount(entries: any[], build: (h: any, d: any) => El, inbox: any = {}) {
  const posts: any[] = [];
  const st = { query: '', origin: 'all', project: '', selected: new Set<string>(), limit: 50, bulkBusy: false, bulkError: null, ...inbox };
  const triage = { busy: null, edit: null, decline: null, error: null };
  const d = { exists: true, entries, projects: {}, modules: [], changed: 'rev-1' };
  const change = (to: any) => (patch: any, o: any = {}) => {
    Object.assign(to, patch);
    if (o.redraw !== false) h.draw(o);
  };
  const h: any = {
    el: w.el,
    data: () => d,
    featureOn: () => true,
    triage: () => triage,
    setTriage: change(triage),
    inbox: () => st,
    setInbox: change(st),
    post: async (url: string, body: any) => (posts.push({ url, body }), { message: 'Dropped', log: [1] }),
    refresh: async () => undefined,
    undoToast: () => undefined,
    message: () => undefined,
    draw: ({ focus = null }: any = {}) => {
      document.body.replaceChildren(build(h, d));
      if (focus) at(focus)?.focus();
    },
    // roadmap.js and read.js
    state: () => ({ surface: 'roadmap', filter: V.emptyFilter(), search: '' }),
    use: () => undefined,
    prefs: () => ({}),
    width: () => 1440,
    isExpanded: () => false,
    activeFilters: () => null,
    detailsOpen: () => false,
    tabContent: () => null,
    cliChip: () => null,
    copyButton: () => null,
    date: (x: string) => x,
    planDocument: (p: any) => w.QueuePlanRead.planDocument(h, p),
  };
  h.draw();
  return { h, st, posts };
}
const at = (focus: string) => document.querySelectorAll('[data-focus]').find((x) => x.dataset.focus === focus);
const button = (text: string) => document.querySelectorAll('button').find((b) => !b.hidden && b.textContent === text) as El;
const rows = () => document.querySelectorAll('[data-inbox-entry]').map((x) => x.dataset.inboxEntry);
const item = (id: string, extra: any = {}) => ({
  id,
  title: `Plan ${id}`,
  project: 'alpha',
  priority: 'later',
  sources: [],
  inbox: { by: 'track', at: '2026-12-20T00:00:00Z' },
  ...extra,
});

beforeEach(() => {
  body.replaceChildren();
  document.focused = null;
  document.scrolledTo = null;
  // A fresh reader each time: it keeps the documents it has fetched.
  for (const f of ['read', 'roadmap', 'triage']) run(read(`plans/${f}.js`));
});

describe('the Inbox can be read without hovering', () => {
  const inbox = (entries: any[], state?: any) => mount(entries, (h, d) => w.QueuePlanTriage.surface(h, d), state);

  it('the full title and the full summary are in the page, with Show more for a summary that is cut', async () => {
    inbox([item('P1', { title: TITLE, summary: LONG })]);
    const main = document.querySelector('.plans-inbox-main') as El;
    const title = main.querySelector('.plans-inbox-title') as El;
    expect(title.textContent).toBe(TITLE);
    const text = main.querySelector('.ll-text') as El;
    expect(text.textContent).toBe(LONG);
    // No text that only a mouse can reach.
    expect(main.querySelector('[title]')).toBeNull();
    text.scrollHeight = 90;
    await later();
    button('Show more').click();
    expect(text.className).toContain('open');
    // The title wraps, it is never cut.
    const rule = /\.plans-inbox-title \{([^}]*)\}/.exec(plansCss)?.[1] ?? '';
    expect(rule).toContain('overflow-wrap: anywhere');
    expect(rule).not.toMatch(/nowrap|ellipsis|line-clamp|overflow: hidden/);
  });

  it('the lead of the plan document is there in full when there is no summary', () => {
    inbox([item('P1', { lead: { text: LONG } })]);
    expect(document.querySelector('.plans-inbox-main .ll-text')?.textContent).toBe(LONG);
  });

  it('project, origin and age are one line in a narrow window, and the banner is one short line', () => {
    inbox([item('P1')]);
    const meta = document.querySelector('.plans-inbox-meta') as El;
    expect([...meta.children].map((x) => x.className.split(' ')[0])).toEqual(['plans-inbox-proj', 'plans-inbox-origin', 'plans-inbox-age']);
    expect(document.querySelector('.plans-inbox-banner-text')?.textContent).toBe('1 unsorted item. For suggestions, run /plans inbox in Claude Code.');
  });
});

describe('the Inbox grouped by project', () => {
  const inbox = (entries: any[], state: any = {}) =>
    mount(entries, (h, d) => w.QueuePlanTriage.surface(h, d), { byProject: true, ...state });
  const heads = () => [...document.querySelectorAll('.plans-inbox-group-head')].map((x) => x.textContent);
  const mixed = () => [item('N1', { project: null }), item('A1'), item('B1', { project: 'beta' }), item('A2'), item('N2', { project: undefined })];

  it('the button turns it on: the biggest project first, and items with no project last in Without project', () => {
    const { st } = inbox([...mixed(), item('N3', { project: '' })], { byProject: false });
    expect(heads()).toEqual([]);
    expect(rows()).toEqual(['N1', 'A1', 'B1', 'A2', 'N2', 'N3']);
    button('Group by project').click();
    expect(st.byProject).toBe(true);
    expect(at('inbox-group')?.getAttribute('aria-pressed')).toBe('true');
    expect(heads()).toEqual(['alpha (2)', 'beta (1)', 'Without project (3)']);
    expect(rows()).toEqual(['A1', 'A2', 'B1', 'N1', 'N2', 'N3']);
  });

  it('a bulk Drop takes the ticked items only, never the rest of their group', async () => {
    const { posts } = inbox(mixed());
    for (const id of ['A1', 'N2']) at(`inbox-check:${id}`)!.click();
    button('Drop selected (2)').click();
    await later();
    expect(posts).toHaveLength(1);
    expect([...posts[0].body.ids].sort()).toEqual(['A1', 'N2']);
  });

  it('a ticked item in a group that is closed does not count, and comes back unticked', async () => {
    const { posts, st } = inbox(mixed());
    for (const id of ['A1', 'B1']) at(`inbox-check:${id}`)!.click();
    at('inbox-group:alpha')!.click();
    expect(rows()).toEqual(['B1', 'N1', 'N2']);
    expect(document.activeElement).toBe(at('inbox-group:alpha'));
    expect([...st.selected]).toEqual(['B1']);
    expect(button('Select visible (3)')).toBeDefined();
    button('Drop selected (1)').click();
    await later();
    expect(posts[0].body.ids).toEqual(['B1']);
    at('inbox-group:alpha')!.click();
    expect(at('inbox-check:A1')!.checked).toBe(false);
  });

  it('a selection that names an item in a closed group is still not dropped', async () => {
    const { posts } = inbox(mixed(), { closed: new Set(['alpha']), selected: new Set(['A1', 'B1']) });
    button('Drop selected (1)').click();
    await later();
    expect(posts[0].body.ids).toEqual(['B1']);
  });

  it('the page of 50 goes over the groups, and rows past it are not selected', () => {
    const many = [...Array.from({ length: 60 }, (_, i) => item(`A${i}`)), item('B1', { project: 'beta' })];
    inbox(many, { selected: new Set(['A1', 'A55', 'B1']) });
    expect(rows()).toHaveLength(50);
    expect(heads()).toEqual(['alpha (60)']);
    expect(document.querySelector('.roadmap-count')?.textContent).toBe('50 of 61 shown');
    expect(button('Drop selected (1)')).toBeDefined();
    button('Show 11 more (11 left)').click();
    expect(heads()).toEqual(['alpha (60)', 'beta (1)']);
    // Closing the big group leaves the small one, and nothing more to show.
    at('inbox-group:alpha')!.click();
    expect(rows()).toEqual(['B1']);
    expect(document.querySelector('.plans-inbox-pager')).toBeNull();
  });

  it('with every group closed there is nothing to select, and the groups can be opened again', () => {
    inbox(mixed(), { closed: new Set(['alpha', 'beta', 'none']) });
    expect(rows()).toEqual([]);
    expect(heads()).toHaveLength(3);
    expect(document.querySelector('[data-focus="inbox-select-visible"]')).toBeNull();
    at('inbox-group:beta')!.click();
    expect(rows()).toEqual(['B1']);
  });

  it('after a bulk Drop the focus goes to the next row in the order on the page', async () => {
    inbox(mixed());
    at('inbox-check:A2')!.click();
    button('Drop selected (1)').click();
    await later();
    expect(document.activeElement).toBe(at('roadmap:B1'));
  });
});

describe('a Roadmap card', () => {
  it('shows its whole text in place with Show more (IP-22)', () => {
    mount([item('P1', { inbox: null, title: TITLE, summary: LONG })], (h, d) => w.QueuePlanRoadmap.cells(h, d, d.entries));
    const card = document.querySelector('[data-roadmap-entry="P1"]') as El;
    expect(card.querySelector('.roadmap-card-sentence .ll-text')?.textContent).toBe(LONG);
    expect(card.querySelector('.ll-more')).not.toBeNull();
    expect(plansCss).not.toMatch(/\.roadmap-columns \.roadmap-card-(link|sentence) \{[^}]*line-clamp/);
  });
});

describe('the plan page', () => {
  const plan = (extra: any = {}) =>
    item('P1', { inbox: null, sources: [{ path: 'docs/a.md', role: 'plan' }], queue: [{ id: 'T-1', title: 'One task', status: 'approved' }], ...extra });
  const page = async (text: string, extra?: any) => {
    doc = text;
    const m = mount([plan(extra)], (h, d) => w.QueuePlanRoadmap.page(h, d, d.entries[0]));
    await later();
    return m;
  };
  const part = (n: number, body = 'Words about this part. '.repeat(40)) => `## Part ${n}\n\n${body}`;
  const longDoc = ['# The plan', ...Array.from({ length: 12 }, (_, i) => part(i + 1))].join('\n\n');
  const shownText = () => document.querySelector('.read-text')?.textContent ?? '';

  it('the tasks come before the document below 1200 px, and beside it from 1200 px', async () => {
    await page('Short.');
    const parts = body.all().filter((x) => x.is('.plans-page-tasks') || x.is('.plans-page-doc'));
    expect(parts.map((x) => x.is('.plans-page-tasks'))).toEqual([true, false]);
    // One column in that order below 1200 px: no rule moves a part, and the grid starts at 1200 px.
    const wide = plansCss.indexOf('@media (min-width: 1200px) {\n  .plans-page {'.replace(/\n/g, plansCss.includes('\r\n') ? '\r\n' : '\n'));
    expect(wide).toBeGreaterThan(0);
    const narrow = plansCss.slice(0, wide);
    expect(narrow).not.toMatch(/\.plans-page(-main|-side|-doc|-tasks)?\s*\{[^}]*([\s;]order:|display: (grid|flex))/);
    expect(plansCss.slice(wide)).toMatch(/\.plans-page-side \{[^}]*grid-column: 2/);
  });

  it('a long document shows its first part and Read the whole document', async () => {
    await page(longDoc);
    expect(shownText()).toContain('Part 1');
    expect(shownText()).not.toContain('Part 12');
    const open = button('Read the whole document');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    open.click();
    expect(shownText()).toContain('Part 12');
    expect(document.activeElement).toBe(at('read:page:P1'));
    button('Show only the first part').click();
    expect(shownText()).not.toContain('Part 12');
    expect(document.activeElement).toBe(button('Read the whole document'));
  });

  it('the contents list has the headings, and one opens the document there, also with two of the same name', async () => {
    const text = `${longDoc}\n\n## Again\n\nfirst\n\n## Again\n\nsecond`;
    await page(text);
    button('Contents (15)').click();
    const links = document.querySelectorAll('.read-contents .link-button');
    expect(links.map((x) => x.textContent).slice(0, 3)).toEqual(['The plan', 'Part 1', 'Part 2']);
    links.at(-1)!.click();
    await later();
    // The second "Again" is the last heading: the block after it is the last one of the document.
    const blocks = document.querySelector('.read-text')!.children;
    expect(document.scrolledTo).toBe(blocks.at(-2));
    expect(blocks.slice(-2).map((x) => x.textContent)).toEqual(['Again', 'second']);
    expect(document.activeElement).toBe(at('read:page:P1'));
  });

  it('a long document without headings has no contents list', async () => {
    await page(Array.from({ length: 12 }, () => 'Only words here. '.repeat(40)).join('\n\n'));
    expect(button('Read the whole document')).toBeDefined();
    expect(document.querySelector('.read-contents')).toBeNull();
  });

  it('a short document is shown whole, with no button and no contents list', async () => {
    await page('# One\n\nshort\n\n## Two\n\nthe end');
    expect(shownText()).toBe('OneshortTwothe end');
    expect(button('Read the whole document')).toBeUndefined();
    expect(document.querySelector('.read-contents')).toBeNull();
  });

  it('a plan whose source points far into a long document shows that part first', async () => {
    await page(longDoc, { sources: [{ path: 'docs/a.md', role: 'plan', anchor: 'Part 9' }] });
    expect(shownText()).toMatch(/^Part 9/);
    expect(shownText()).not.toContain('Part 12');
    button('Read the whole document').click();
    expect(shownText()).toMatch(/^The plan/);
    expect(shownText()).toContain('Part 12');
  });

  it('a link inside the document to a part that is not drawn opens the whole document', async () => {
    await page(longDoc.replace('Words about', '[See the end](#part-12) about'));
    button('See the end').click();
    expect(shownText()).toContain('Part 12');
  });
});
