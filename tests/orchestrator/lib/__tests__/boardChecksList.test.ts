// =============================================================
// boardChecksList.test.ts: Checks > Guards and failures (queue-board/board/checks.js) as two short lists (board/longlist.js):
// 10 rows each, what needs work first, the failures with a built guard folded, a search, and one explanation.
//
// The real client files run on a small stand-in page (class El) and are drawn through drawChecks. It has no layout, so a
// cut text is a height set on its element, and what only CSS does is read as text.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Listener = (e: { type: string; target: El }) => unknown;

/** One element of the stand-in page: what these client files and tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  value = '';
  scrollHeight = 0;
  clientHeight = 0;
  style = { setProperty: () => undefined };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
    set: (_, k, v) => (this.attrs.set(`data-${String(k)}`, String(v)), true),
  });
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => this.classList.toggle(c, true),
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
  set title(v: string) {
    this.attrs.set('title', v);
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
    this.replaceChildren(v);
  }
  get children() {
    return this.childNodes.filter((c): c is El => c instanceof El);
  }
  get nextElementSibling(): El | null {
    const all = this.parentElement?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get isConnected(): boolean {
    return this === main || (this.parentElement?.isConnected ?? false);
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
  remove() {
    if (this.parentElement) this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
    this.parentElement = null;
  }
  replaceChildren(...nodes: unknown[]) {
    for (const c of this.children) c.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  dispatchEvent(e: { type: string }) {
    for (let n: El | null = this; n; n = n.parentElement) for (const [on, fn] of [...n.listeners]) if (on === e.type) fn({ type: e.type, target: this });
  }
  click() {
    this.dispatchEvent({ type: 'click' });
  }
  focus() {
    page.activeElement = this;
  }
  /** A tag, .class, [attr] or [attr="value"], and :not([attr]), with commas between. */
  matches(selector: string): boolean {
    return selector.split(',').some((one) =>
      [...one.trim().matchAll(/^[a-z]\w*|\.[\w-]+|(:not\()?\[([\w-]+)(?:="([^"]*)")?\]\)?/g)].every(([s, not, name, value]) => {
        if (name) return (value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value) !== !!not;
        return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tagName === s.toUpperCase();
      }),
    );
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

const main = new El('main');
const page = {
  activeElement: null as El | null,
  body: new El('body'),
  addEventListener: () => undefined,
  createElement: (tag: string) => new El(tag),
};
const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');
const EL = /^function el\([\s\S]*?^\}/m.exec(read('board/core.js'))?.[0] ?? '';

/** A fresh board: its state `t` and a draw of the whole Checks view with this report, as a redraw does it. */
function board() {
  const t: any = { view: 'checks' };
  const given: Record<string, unknown> = {
    document: page,
    main,
    t,
    $: () => null,
    CSS: { escape: (s: string) => s },
    ResizeObserver: undefined,
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    tabLabel: (text: string) => Object.assign(new El('span'), { textContent: text }),
    toggletip: (id: string) => {
      const b = new El('button');
      b.setAttribute('data-toggletip-id', id);
      return b;
    },
  };
  const drawChecks = new Function(...Object.keys(given), `${EL}\n${read('board/longlist.js')}\n${read('board/checks.js')}\nreturn drawChecks;`)(...Object.values(given));
  return (over: object = {}) => {
    t.checks.report = { suggestions: [], scannedAt: null, ...over };
    t.checks.sub = 'guards';
    main.replaceChildren();
    drawChecks();
    return main.querySelector('[id="checks-panel-guards"]') as El;
  };
}

const guard = (i: number, over: object = {}) => ({
  id: `G-${i}`,
  title: `Guard number ${i}`,
  explain: `Explains ${i}`,
  kind: 'gate',
  command: `node --test g${i}.mjs`,
  built: '2026-12-11',
  status: 'active',
  against: { lesson: `Lesson ${i}` },
  measures: { runs: 9, caughtSince: 3 },
  ...over,
});
const failure = (i: number, over: object = {}) => ({
  id: `S-${i}`,
  name: `Failure number ${i}`,
  excerpt: `AssertionError ${i}`,
  count: 4,
  incidents: 2,
  sources: ['ci'],
  lastSeen: '2026-12-20T10:00:00Z',
  status: 'due',
  ...over,
});
const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i + 1));
const report = (guards: object[], entries: object[]) => ({
  guards: { file: '.ravenseat/guards.json', guards },
  inspection: { mode: 'on', minRepeats: 2, windowDays: 30, entries },
});
const list = (panel: El, key: string) => panel.querySelector(`[data-list="${key}"]`) as El;
const GUARDS = 'checks:guards';
const FAILURES = 'checks:failures';
const rows = (root: El) => root.querySelectorAll('[data-row]').map((r) => r.dataset.row);
const button = (root: El, text: string) => root.querySelectorAll('button').find((b) => !b.hidden && b.textContent.startsWith(text)) as El;
const row = (root: El, id: string) => root.querySelector(`[data-row="${id}"]`) as El;
const search = (root: El, text: string) => {
  const field = root.querySelector('.ll-search') as El;
  field.value = text;
  field.dispatchEvent({ type: 'input' });
  return field;
};
const later = () => new Promise((r) => setTimeout(r, 0));

let draw: ReturnType<typeof board>;
beforeEach(() => {
  page.activeElement = null;
  draw = board();
});

describe('Checks > Guards and failures: two short lists', () => {
  it('100 guards and 36 failures: 10 of each at first, and every one can be reached', () => {
    const panel = draw(report(many(100, guard), many(36, failure)));
    for (const [key, total] of [[GUARDS, 100], [FAILURES, 36]] as const) {
      const box = list(panel, key);
      expect(rows(box), key).toHaveLength(10);
      button(box, 'Show 10 more').click();
      expect(rows(box), key).toHaveLength(20);
      button(box, `Show all ${total}`).click();
      expect(new Set(rows(box)).size, key).toBe(total);
    }
  });

  it('failures without a built guard stand first, in no fold; the ones with a built guard are folded', () => {
    const panel = draw(
      report([], [
        failure(1, { status: 'built', proposal: 'INSP-1' }),
        failure(2, { status: 'snoozed', snoozedUntil: '2026-12-30' }),
        failure(3, { status: 'rejected' }),
        failure(4, { status: 'approved', proposal: 'INSP-4' }),
        failure(5, { status: 'built', proposal: 'INSP-5', unregistered: true }),
        failure(6, { status: 'proposed', proposal: 'INSP-6' }),
        failure(7),
      ]),
    );
    const box = list(panel, FAILURES);
    // S-5 still needs its registry entry, so it is not folded either.
    expect(rows(box)).toEqual(['S-7', 'S-6', 'S-5', 'S-4', 'S-2', 'S-3']);
    const fold = button(box, 'Guard built (1)');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    const head = box.querySelector('.ll-head') as El;
    expect(head.textContent).toMatch(/^Without a built guard.*\(6\)$/);
    expect(head.querySelector('[aria-expanded="false"]')?.hidden).toBe(true); // only its "Show more", for a cut heading
    expect(button(box, 'Without a built guard')).toBeUndefined();
    fold.click();
    expect(rows(box)).toContain('S-1');
  });

  it('a finished proposal that ended with no guard, or whose guard is retired, is not folded as "Guard built"', () => {
    const built = (i: number) => failure(i, { status: 'built', proposal: `INSP-${i}` });
    const guards = [guard(1, { task: 'INSP-1', kind: 'none' }), guard(2, { task: 'INSP-2', status: 'retired' }), guard(3, { task: 'INSP-3' })];
    const panel = draw(report(guards, [built(1), built(2), built(3), failure(4)]));
    const box = list(panel, FAILURES);
    expect(rows(box)).toEqual(['S-4', 'S-1', 'S-2']);
    expect(row(box, 'S-1').textContent).toContain('OffBuilt, no guard, 4 red runs');
    expect(row(box, 'S-2').textContent).toContain('OffBuilt, guard retired, 4 red runs');
    expect(button(box, 'Guard built (1)')).toBeDefined();
    expect(row(panel, 'G-1').textContent).toContain('OffNo guard');
  });

  it('a guard that caught nothing on sabotage comes first, a retired one last', () => {
    const panel = draw(report([guard(1, { status: 'retired' }), guard(2), guard(3, { measures: { proof: { result: 'BLIND' } } })], []));
    expect(rows(list(panel, GUARDS))).toEqual(['G-3', 'G-2', 'G-1']);
  });

  it('search finds a guard by its name, and a failure by its log text', () => {
    const panel = draw(report(many(100, guard), many(36, failure)));
    search(list(panel, GUARDS), 'guard NUMBER 87');
    expect(rows(list(panel, GUARDS))).toEqual(['G-87']);
    search(list(panel, FAILURES), 'assertionerror 31');
    expect(rows(list(panel, FAILURES))).toEqual(['S-31']);
  });

  it('a search with no hit: one plain line and a button that clears it and gives the field the focus', () => {
    const panel = draw(report(many(100, guard), []));
    const box = list(panel, GUARDS);
    const field = search(box, 'nothing has this name');
    expect(box.querySelector('.empty')?.textContent).toBe('No match.');
    button(box, 'Clear search').click();
    expect(field.value).toBe('');
    expect(rows(box)).toHaveLength(10);
    expect(page.activeElement).toBe(field);
    expect(button(box, 'Clear search')).toBeUndefined();
    // The search holds through a redraw, and so does the way out of it.
    search(box, 'nothing has this name');
    const again = list(draw(report(many(100, guard), [])), GUARDS);
    expect(button(again, 'Clear search')).toBeDefined();
  });

  it('a closed row shows name, state and count; open it for the log, the command and the explanation, also after a redraw', () => {
    const data = report([guard(1)], [failure(1, { status: 'built', proposal: 'INSP-1', unregistered: true })]);
    const panel = draw(data);
    const g = row(panel, 'G-1');
    expect(g.textContent).toBe('Guard number 1ActiveGate, caught 3 times');
    const f = row(panel, 'S-1');
    expect(f.textContent).toBe('Failure number 1Needs attentionBuilt, not in the guard registry, 4 red runs');
    button(g, 'Guard number 1').click();
    for (const text of ['Explains 1', 'Lesson 1', 'node --test g1.mjs', '9 runs', '2026-12-11']) expect(g.textContent).toContain(text);
    button(f, 'Failure number 1').click();
    for (const text of ['AssertionError 1', '2 incidents (CI)', '2026-12-20', 'INSP-1', 'ravenseat guards add --from-task INSP-1 --kind <kind>']) expect(f.textContent).toContain(text);
    expect(row(draw(data), 'G-1').textContent).toContain('Explains 1');
  });

  it('a guard with no description: its name, and no empty line where the description would be', () => {
    const panel = draw(report([guard(1, { explain: undefined, against: undefined, command: undefined, measures: undefined, kind: 'review' })], []));
    const g = row(panel, 'G-1');
    expect(g.textContent).toBe('Guard number 1ActiveReview point');
    button(g, 'Guard number 1').click();
    expect(g.querySelectorAll('p').map((p) => p.textContent)).toEqual(['G-1, built 2026-12-11']);
    expect(g.textContent).not.toMatch(/undefined|null/);
  });

  it('a very long log line is cut with Show more, and neither it nor a long name can widen the page', async () => {
    const long = 'x'.repeat(5000);
    const panel = draw(report([], [failure(1, { excerpt: long, name: long })]));
    const f = row(panel, 'S-1');
    (f.querySelector('button') as El).click();
    const log = f.querySelector('.ll-text') as El;
    log.scrollHeight = 900;
    log.clientHeight = 54;
    await later();
    expect(log.textContent).toBe(long);
    const more = button(f, 'Show more');
    more.click();
    expect(more.textContent).toBe('Show less');
    expect(log.classList.contains('open')).toBe(true);
    expect(/\.ll-text \{[^}]*\}/.exec(read('board/longlist.css'))?.[0]).toMatch(/line-clamp: 2;[\s\S]*overflow-wrap: anywhere/);
    expect((f.querySelector('button') as El).classList.contains('checks-text')).toBe(true);
    expect(/\.checks-text \{[^}]*\}/.exec(read('board.css'))?.[0]).toContain('overflow-wrap: anywhere');
  });

  it('nothing to show: one plain line for each list', () => {
    const panel = draw(report([], [failure(1, { status: 'watching' })]));
    expect(panel.textContent).toContain('Nothing has gone red the same way more than once.');
    expect(panel.textContent).toContain('No guards in the registry yet.');
    expect(rows(panel)).toEqual([]);
  });
});

describe('Checks: said once, and no badge at zero', () => {
  it('no guards and no failures: no "Active" badge beside the zeros; with one guard it is there', () => {
    const line = (panel: El) => panel.querySelector('.checks-group-line') as El;
    const none = line(draw(report([], [])));
    expect(none.textContent).toContain('0 active guards, 0 active failures.');
    expect(none.querySelector('.checks-pill')).toBeNull();
    expect(line(draw(report([guard(1)], []))).querySelector('.checks-pill')?.textContent).toBe('Active');
    // A mistake in the registry counts nothing either, and must still be seen.
    const broken = line(draw({ ...report([], []), guards: { file: 'g.json', guards: [], error: 'bad' } }));
    expect(broken.querySelector('.checks-pill')?.textContent).toBe('Broken');
  });

  it('the tab line stands once, with no tooltip that repeats it; the page introduction is behind the "?"', () => {
    const panel = draw(report([], []));
    const about = panel.querySelector('.checks-tab-about')?.textContent ?? '';
    expect(about).toMatch(/^Gate failures that keep repeating/);
    expect(main.querySelectorAll('[data-tip]')).toHaveLength(0);
    const head = main.querySelector('.checks-head') as El;
    expect(head.querySelectorAll('p')).toHaveLength(0);
    expect(head.querySelector('[data-toggletip-id="checks.page"]')).not.toBeNull();
    const help = new Function(`${read('board/helptexts.js')}\nreturn HELP_TEXTS;`)()['checks.page'];
    expect(`${help.tip} ${help.more.text}`).toMatch(/Nothing here was run[\s\S]*Suggestions become tasks made for your stack/);
  });
});
