/* e2e-ok: draws the real Plans room (plans/*.js) in jsdom to prove what the owner sees; no process is started */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardPlanEntries.test.ts: Plan entries opens on entries, and the list stays where it is (BOARD-ENTRIES-1; findings
// IP-09 and IP-10 in plans/board-uiux-info-pages-2026-12-23.md).
//
// What the tests prove, with the real plans/*.js and board/longlist.js drawn in jsdom:
//   - one area: no area row, and the first project is open; several areas: the area rows stay,
//   - a project shows its entries in the shared long list (10 rows, then Show more), and a selected entry is always drawn,
//   - a search finds an entry in a group the viewer closed,
//   - nothing above the list changes when the document check answers or fails, and a failed check says so.
// jsdom has no layout, so "does not move" is: everything drawn before the list is the same, and the band comes after it.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
type Any = any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const SCRIPTS = ['documents', 'map', 'structure', 'read', 'legal', 'overview', 'work', 'roadmap', 'filter', 'capture', 'triage', 'cleanup', 'plans'].map(
  (n) => clientSource(`plans/${n}.js`),
);
const LONG_LIST = `${clientSource('board/core.js')}\n${clientSource('board/longlist.js')}\nwindow.longList = longList;`;

const g = globalThis as Any;
// plans.js starts a loop of timeouts and listens on the page: each room takes the previous one's away.
const listeners: [EventTarget, string, Any, Any][] = [];
for (const target of [window, document] as EventTarget[]) {
  const add = target.addEventListener.bind(target);
  target.addEventListener = (type: string, fn: Any, opts?: Any) => {
    listeners.push([target, type, fn, opts]);
    add(type, fn, opts);
  };
}
const pending = new Set<unknown>();
const realTimeout = g.setTimeout;
const realInterval = g.setInterval;
g.setTimeout = (fn: Any, ms?: number, ...args: unknown[]) => {
  const id = realTimeout(fn, ms, ...args);
  pending.add(id);
  return id;
};
g.setInterval = () => 0;
function leave() {
  for (const [target, type, fn, opts] of listeners.splice(0)) target.removeEventListener(type, fn, opts);
  for (const id of pending) clearTimeout(id as number);
  pending.clear();
}
afterAll(() => {
  leave();
  g.setTimeout = realTimeout;
  g.setInterval = realInterval;
});
const settle = (ms = 0) => new Promise((ok) => realTimeout(ok, ms));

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

type Check = (answer: Any) => void;

/** Draws Plan entries for these entries. The document check waits until `check` is called with its answer. */
async function open(entries: Any[], { search = '', stored = {} as Record<string, unknown>, projects = PROJECTS as Any } = {}) {
  leave();
  document.body.replaceChildren();
  document.body.className = '';
  for (const [tag, id] of [
    ['div', 'room-option'],
    ['button', 'room-plans'],
    ['button', 'room-queue'],
    ['main', 'plans-room'],
  ]) {
    const e = document.createElement(tag);
    e.id = id;
    document.body.append(e);
  }
  history.replaceState(null, '', `/?room=plans&surface=entries${search}`);
  sessionStorage.setItem('queue-board-key', 'fake-key');
  localStorage.clear();
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, JSON.stringify(v));
  for (const k of Object.keys(g).filter((x) => /^QueuePlan/.test(x))) delete g[k];
  g.QueuePlanView = V;
  g.QueueFeatures = { on: () => true };
  g.QueueA11y = { tabMeasure: () => null };
  g.CSS ??= {};
  g.CSS.escape ??= (x: string) => x;
  Element.prototype.scrollIntoView ??= () => {};
  const register = { version: 1, entries, archive: {}, changelog: [] };
  const data = { ...V.plansData(register, { tasks: [], projects }, { now: new Date('2026-12-23T10:00:00Z') }), exists: true };
  let check: Check = () => {};
  const checked = new Promise<Any>((ok) => {
    check = ok;
  });
  g.fetch = async (url: string) => {
    if (url.startsWith('/api/plans')) return url.includes('wait=1') ? new Promise(() => {}) : { ok: true, status: 200, json: async () => ({ data, version: 'v1' }) };
    if (url.startsWith('/api/plan-check')) return checked;
    return { ok: true, status: 200, json: async () => ({ hits: [] }) };
  };
  new Function('window', LONG_LIST)(window);
  for (const src of SCRIPTS) new Function('window', src)(window);
  await settle();
  const room = document.getElementById('plans-room') as HTMLElement;
  const one = (q: string) => room.querySelector(q) as HTMLElement | null;
  return {
    room,
    one,
    ids: () => [...room.querySelectorAll<HTMLElement>('.plans-middle .plans-entry')].map((e) => e.dataset.entry),
    fold: (key: string) => one(`[data-focus="g:${key}"]`),
    button: (text: string) => [...room.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text)),
    async answer(a: Any) {
      check(a);
      await settle();
    },
    async type(text: string) {
      const field = one('[data-focus="search"]') as HTMLInputElement;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      await settle(260);
    },
  };
}
const found = (n: number) => {
  const paths = Array.from({ length: n }, (_, i) => `docs/x${i}.md`);
  return { ok: true, status: 200, json: async () => ({ ok: true, unregistered: paths, groups: n ? [{ text: 'docs', paths }] : [] }) };
};
const FAILED = { ok: false, status: 500, json: async () => ({ message: 'plan check broke' }) };

const AREA = '(without-module)';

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
    const stored = JSON.parse(localStorage.getItem('queue-board-plans-open') ?? '[]');
    const again = await open([...ALPHA, ...BETA], { stored: { 'queue-board-plans-open': stored } });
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
    expect(p.one('.plans-middle .empty')).not.toBeNull();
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
});

describe('the document check', () => {
  /** What is drawn before the list, as text the eye would see move. */
  const above = (room: HTMLElement) => {
    const out: string[] = [];
    for (const e of [...room.children]) {
      if (e.classList.contains('plans-grid')) return out;
      out.push(e.outerHTML);
    }
    throw new Error('no list');
  };
  const band = (room: HTMLElement) => room.querySelector('.unregistered');

  for (const [name, answer, says] of [
    ['finds documents', found(360), 'Unregistered: 360 documents without a plan entry'],
    ['finds none', found(0), null],
    ['fails', FAILED, 'Unregistered: could not check'],
  ] as const)
    it(`the list does not move when the document check answers: it ${name}`, async () => {
      // The box was left open last time: its documents come with the answer too.
      const p = await open(ALPHA, { stored: { 'queue-board-plans-unregistered-open': 1 } });
      const before = above(p.room);
      expect(band(p.room)?.textContent).toContain('Unregistered: checking');
      await p.answer(answer);
      expect(above(p.room)).toEqual(before);
      if (says) {
        expect(band(p.room)?.textContent).toContain(says);
        expect(p.one('.plans-grid')!.compareDocumentPosition(band(p.room)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      } else expect(band(p.room)).toBeNull();
    });

  it('a failed check says why when it is opened', async () => {
    const p = await open(ALPHA);
    await p.answer(FAILED);
    (p.one('.unregistered-toggle') as HTMLButtonElement).click();
    expect(p.one('.unregistered [role="alert"]')?.textContent).toBe('plan check broke');
  });
});
