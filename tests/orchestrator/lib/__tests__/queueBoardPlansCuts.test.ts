/* e2e-ok: draws the real Plans room (plans/*.js) in jsdom to prove what the owner sees; no process is started */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardPlansCuts.test.ts: the Plans hub quick cuts (UXD-6, plans/ui-ux-dypdykk-clutter-og-manglende-funksjoner
// -2026-12-17.md section 1.5).
//
// What the tests prove, with the real board scripts (plans/*.js) drawn in jsdom on a payload from V.plansData:
//   - with plans.legal and plans.launch off, Plans shows no Legal tab (room or detail panel), no Legal resolution or
//     Before prod filter (Filter menu, quick filters, document shortcuts) and no legal or health-law text (art. 9,
//     DPIA, the legal points on the plan page); with them on, the Legal tab is back,
//   - Plans has no Decisions tab of its own (an old surface=decision link falls back), and the owner questions link to
//     the app's Decisions room,
//   - 1 to 4 on Plan entries never change a priority at once: they do what they do on the Roadmap (an Inbox
//     proposal's Accept, Edit, Decline, Merge) or nothing, and the shortcut help says so,
//   - a plan page has exactly one primary "Add to queue", and it opens the existing Add to queue dialog (read.js),
//   - the plain-word and clutter cuts: no per-row Copy, no permanent "Unregistered: none", Clean up plans and
//     Unregistered docs under Tools, the deadline band closed by default, "Spec / Docs", "Needs decision".
// =============================================================
import { afterAll, beforeAll, describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
const A11Y = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as any;
type Any = any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const CLIENT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const SCRIPTS = ['documents', 'map', 'structure', 'read', 'legal', 'overview', 'work', 'roadmap', 'filter', 'capture', 'triage', 'cleanup', 'issues', 'plans'].map(
  (n) => [n, fs.readFileSync(path.join(CLIENT, 'plans', `${n}.js`), 'utf8')] as const,
);

const REGISTER = {
  version: 1,
  entries: [
    {
      id: 'PL-HEALTH',
      title: 'Health export',
      priority: 'owner',
      maturity: 'ready',
      size: 'M',
      deadline: '2026-12-30',
      sources: [{ path: 'docs/health.md', role: 'plan' }],
      legal: {
        affects: ['patients'],
        privacy: { art9: true, dpia: 'needed' },
        points: [{ id: 'J-ART9', question: 'Is this an art. 9 surface?', status: 'open', blocks: 'prod' }],
      },
      created: '2026-11-01',
    },
    {
      id: 'PL-NOW',
      title: 'Release work',
      priority: 'now',
      now_category: ['for-prod'],
      maturity: 'ready',
      sources: [{ path: 'docs/now.md', role: 'plan' }],
      created: '2026-11-02',
    },
  ],
  archive: {},
  changelog: [],
};

const PAYLOAD = {
  ...V.plansData(REGISTER, { tasks: [], projects: {} }, { now: new Date('2026-12-17T10:00:00Z') }),
  exists: true,
};

let flags: Record<string, boolean> = {};
let posts: string[] = [];

// TEST-LEAKS-1: the board scripts add their listeners on window and document each time room() runs them, and the
// jsdom window lives for the whole file, so they piled up (108). Every listener added there is recorded, and room()
// takes the previous run's off before it draws again.
type Listener = [EventTarget, string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined];
const listeners: Listener[] = [];
for (const target of [window, document] as EventTarget[]) {
  const add = target.addEventListener.bind(target);
  target.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
    if (fn) listeners.push([target, type, fn, opts]);
    add(type, fn, opts);
  };
}
function dropListeners() {
  for (const [target, type, fn, opts] of listeners.splice(0)) target.removeEventListener(type, fn, opts);
}
// The same for timers: each run starts plans.js's listen() loop, which sets itself a new timeout forever, so the loops
// piled up and fired after the jsdom window was gone ("document is not defined"). Every pending timeout is recorded,
// and room() and the end of the file clear them.
const pending = new Set<ReturnType<typeof setTimeout>>();
const realSetTimeout = globalThis.setTimeout;
(globalThis as Any).setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = realSetTimeout((...a: unknown[]) => {
    pending.delete(id);
    fn(...a);
  }, ms, ...args);
  pending.add(id);
  return id;
};
function dropTimers() {
  for (const id of pending) clearTimeout(id);
  pending.clear();
}
afterAll(() => {
  dropListeners();
  dropTimers();
  (globalThis as Any).setTimeout = realSetTimeout;
});

/**
 * The board's own write for the Plans room: the real api() from board/api.js and the real window.QueueBoard from
 * board/start.js, on a board state `t` (stale = the board says changes are paused).
 */
function boardWrite(t: Any = { key: 'fake-key', stale: null }) {
  const read = (n: string) => fs.readFileSync(path.join(CLIENT, 'board', n), 'utf8').replace(/\r\n/g, '\n');
  const part = (s: string, from: string, to: string) => {
    expect(s.split(from).length, from).toBe(2);
    return s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));
  };
  const api = part(read('api.js'), 'const OWNER_ACTIONS', '/**\n * A write call with the guard rules');
  const start = part(read('start.js'), "/**\n * The Plans room's one write", '// ---- Start ----');
  const page: Any = { QueueA11y: A11Y };
  new Function('window', 't', 'showKeyBanner', `${api}\n${start}`)(page, t, () => undefined);
  return page.QueueBoard.write;
}

/** Loads the Plans room at `search`with the given module switches, and waits until the register is drawn. */
async function room(search: string, on: Record<string, boolean>, payload: Any = PAYLOAD) {
  flags = on;
  posts = [];
  dropListeners();
  dropTimers();
  document.body.replaceChildren();
  document.body.className = '';
  for (const id of ['room-option', 'room-plans', 'room-queue', 'show-decisions']) {
    const b = document.createElement(id === 'room-option' ? 'div' : 'button');
    b.id = id;
    document.body.append(b);
  }
  const top = document.createElement('h1');
  top.className = 'top title';
  document.body.append(top);
  const r = document.createElement('main');
  r.id = 'plans-room';
  document.body.append(r);
  history.replaceState(null, '', `/${search}`);
  sessionStorage.setItem('queue-board-key', 'fake-key');
  localStorage.clear();
  const w = window as Any;
  for (const k of Object.keys(w).filter((x) => /^QueuePlan/.test(x) && x !== 'QueuePlanView')) delete w[k];
  w.QueuePlanView = V;
  w.QueueFeatures = { on: (name: string) => flags[name] ?? true };
  w.QueueA11y = { tabMeasure: () => null };
  w.QueueBoard = { write: boardWrite() };
  (globalThis as Any).CSS ??= { escape: (x: string) => x };
  (globalThis as Any).fetch = vi.fn(async (url: string, init: Any) => {
    if (init?.method === 'POST') posts.push(url);
    if (String(url).startsWith('/api/plans'))
      return { ok: true, status: 200, json: async () => ({ data: payload, version: 'v1' }) };
    return { ok: true, status: 200, json: async () => ({ unregistered: [], groups: [] }) };
  });
  for (const [, src] of SCRIPTS) new Function('window', src)(w);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((ok) => setTimeout(ok, 0));
  return r;
}

const OFF = { 'plans.legal': false, 'plans.launch': false };
const buttons = (r: HTMLElement) => [...r.querySelectorAll('button, summary')].map((b) => (b.textContent ?? '').trim());

beforeEach(() => {
  vi.useRealTimers();
});

describe('1. plans.legal and plans.launch off: no legal or launch surface, filter or text', () => {
  it('Plan entries with a plan open: no Legal tab, no Decisions tab, no legal text', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-HEALTH&tab=legal', OFF);
    expect(r.querySelector('.plans-detail')).not.toBeNull();
    const roomTabs = [...r.querySelectorAll('.plans-surfaces [role="tab"]')].map((b) => b.textContent ?? '');
    expect(roomTabs.some((t) => /^Legal|^Launch|^Decisions/.test(t))).toBe(false);
    const detailTabs = [...r.querySelectorAll('.plans-tabs [role="tab"]')].map((b) => (b.textContent ?? '').replace(/\d+$/, ''));
    expect(detailTabs).toEqual(['Summary', 'Spec / Docs', 'Queue', 'History']);
    // tab=legal in an old link falls back to the summary
    expect(r.querySelector('.plans-tabs [aria-selected="true"]')?.id).toBe('plans-tab-summary');
    const text = r.textContent ?? '';
    for (const bad of [/art\. 9/i, /DPIA/, /legal point/i, /paying customer/i, /To lawyer/, /Legal resolution/, /Before prod/i])
      expect({ hit: text.match(new RegExp(`.{0,80}${bad.source}.{0,40}`, bad.flags))?.[0] }, String(bad)).toEqual({ hit: undefined });
  });

  it('the Filter menu has no Legal resolution and no Before prod (quick filter or Now category)', async () => {
    const r = await room('?room=plans&surface=entries', OFF);
    const filter = [...r.querySelectorAll('button')].find((b) => /^Filter/.test(b.textContent ?? '')) as HTMLButtonElement;
    expect(filter).toBeTruthy();
    filter.click();
    const menu = r.querySelector('.plans-filter-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('Waiting on');
    expect(menu.textContent).not.toMatch(/Legal resolution|Before prod|before prod/i);
    // the switch is the only difference: with the modules on, both are back
    const on = await room('?room=plans&surface=entries', { 'plans.legal': true, 'plans.launch': true });
    ([...on.querySelectorAll('button')].find((b) => /^Filter/.test(b.textContent ?? '')) as HTMLButtonElement).click();
    expect(on.querySelector('.plans-filter-menu')?.textContent).toMatch(/Legal resolution/);
    expect(on.querySelector('.plans-filter-menu')?.textContent).toMatch(/Before prod/);
  });

  it('the plan page has no legal points, and the document shortcuts drop To lawyer and Before prod', async () => {
    const page = await room('?room=plans&surface=roadmap&entry=PL-HEALTH', OFF);
    expect(page.querySelector('.plans-page')).not.toBeNull();
    expect({ hit: (page.textContent ?? '').match(/.{0,80}(art\. 9|DPIA|legal point|J-ART9).{0,40}/i)?.[0] }).toEqual({ hit: undefined });
    const W = window as Any;
    const featureOn = (n: string) => OFF[n as keyof typeof OFF] ?? true;
    expect(W.QueuePlanFilter.quickFilters(featureOn).map((q: Any) => q.id)).not.toContain('for-prod');
    expect(W.QueuePlanFilter.quickFilters(() => true).map((q: Any) => q.id)).toContain('for-prod');
    expect(W.QueuePlanFilter.optionShown('waiting', 'lawyer', featureOn)).toBe(false);
    expect(W.QueuePlanFilter.optionShown('cat', 'for-prod', featureOn)).toBe(false);
    expect(W.QueuePlanFilter.optionShown('waiting', 'owner', featureOn)).toBe(true);
    const docs = fs.readFileSync(path.join(CLIENT, 'plans', 'documents.js'), 'utf8');
    expect(docs).toMatch(/name: 'To lawyer'[^\n]*feature: 'plans\.legal'/);
    expect(docs).toMatch(/name: 'Before prod'[^\n]*feature: 'plans\.launch'/);
  });

  it('a visible Now plan with the before prod category: no "before prod" label anywhere with plans.launch off', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-NOW', OFF);
    const row = r.querySelector('.plans-middle .plans-entry[data-entry="PL-NOW"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.querySelector('.plans-pri > span:last-child')?.textContent).toBe('Now');
    expect({ hit: (r.textContent ?? '').match(/.{0,60}before prod.{0,30}/i)?.[0] }).toEqual({ hit: undefined });
    // the Spec / Docs tab has no second Add to queue (the one primary button sits above the tabs)
    (r.querySelector('#plans-tab-doc') as HTMLButtonElement).click();
    expect([...r.querySelectorAll('.plans-detail button')].filter((b) => b.textContent === 'Add to queue').length).toBe(1);
    // with plans.launch on the category is named again
    const on = await room('?room=plans&surface=entries&entry=PL-NOW', { 'plans.legal': true, 'plans.launch': true });
    expect(on.querySelector('.plans-middle .plans-entry[data-entry="PL-NOW"] .plans-pri > span:last-child')?.textContent).toBe('Now · before prod');
  });

  it('the Priority map has no "Now: before prod" column with plans.launch off; its plan sits under Now: important', async () => {
    const r = await room('?room=plans&surface=entries&show=map', OFF);
    const table = r.querySelector('table.map') as HTMLTableElement;
    expect(table).not.toBeNull();
    const heads = [...table.querySelectorAll('thead th')].map((x) => (x.textContent ?? '').replace(/\d+$/, ''));
    expect(heads.some((x) => /before prod/i.test(x))).toBe(false);
    expect(heads.some((x) => /Needs decision/.test(x))).toBe(true);
    expect(table.querySelector('[data-column="now-for-prod"]')).toBeNull();
    expect(table.querySelector('[data-column="now-important"]')?.textContent).toContain('PL-NOW');
    expect(table.textContent).not.toMatch(/before prod/i);
    const on = await room('?room=plans&surface=entries&show=map', { 'plans.legal': true, 'plans.launch': true });
    expect(on.querySelector('table.map thead')?.textContent).toMatch(/Now: before prod/);
  });

  it('with plans.legal on the Legal tab and the row mark are back', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-HEALTH&tab=legal', { 'plans.legal': true, 'plans.launch': true });
    const detailTabs = [...r.querySelectorAll('.plans-tabs [role="tab"]')].map((b) => (b.textContent ?? '').replace(/\d+$/, ''));
    expect(detailTabs).toContain('Legal');
    expect(detailTabs).not.toContain('Decisions');
    expect(r.querySelector('.plans-tabs [aria-selected="true"]')?.id).toBe('plans-tab-legal');
    expect(r.textContent).toMatch(/art\. 9 data/);
  });
});

describe('2. no Decisions tab of its own; 1 to 4 do the same kind of thing everywhere', () => {
  it('surface=decision falls back, and no Decisions tab even with every module on', async () => {
    const r = await room('?room=plans&surface=decision', { 'plans.legal': true, 'plans.launch': true });
    const roomTabs = [...r.querySelectorAll('.plans-surfaces [role="tab"]')].map((b) => b.textContent ?? '');
    expect(roomTabs.some((t) => /^Decisions/.test(t))).toBe(false);
    expect(roomTabs.some((t) => /^Legal/.test(t))).toBe(true);
    expect(r.querySelector('.jb-row, [aria-label*="Decisions" i].plans-surface')).toBeNull();
  });

  it('an old link with surface=decision, a question id and decision filters opens the overview, and drops those words', async () => {
    const on = { 'plans.legal': true, 'plans.launch': true };
    const old = '?room=plans&surface=decision&sp=SP-1&bst=answered&bty=owner-task&bfr=overdue,30&bbl=many&bmod=core&bq=export';
    const decisions = { ...(PAYLOAD.decisions ?? {}), openOnes: [{ id: 'SP-1', text: 'Which export?', entries: ['PL-HEALTH'] }] };
    const r = await room(old, on, { ...PAYLOAD, decisions });
    expect(r.querySelector('.plans-overview')).not.toBeNull();
    expect(r.querySelector('[data-focus="answer:owner:SP-1"]')).not.toBeNull();
    expect(r.querySelector('.jb-grid, .plans-detail')).toBeNull();
    expect(V.writeUrl(V.readUrl(old))).toBe('?room=plans&surface=decision');
  });

  it('Legal and Launch with every module on: the rows, filters, chips and details', async () => {
    const on = { 'plans.legal': true, 'plans.launch': true };
    const point = (id: string, status: string, blocks: string) => ({ id, question: `Question ${id}?`, status, blocks });
    const points = [point('J-OPEN', 'open', 'prod'), point('J-LAW', 'to-lawyer', 'nothing'), point('J-DONE', 'resolved', 'prod')];
    const [health, now] = REGISTER.entries as Any[];
    const register = { ...REGISTER, entries: [health, { ...now, legal: { ...health.legal, points } }] };
    const payload = { ...V.plansData(register, { tasks: [], projects: {} }, { now: new Date('2026-12-17T10:00:00Z') }), exists: true };
    const rows = (r: HTMLElement) => [...r.querySelectorAll('.jb-row .plans-entry-id')].map((x) => x.textContent);

    const all = await room('?room=plans&surface=jur&jur=J-LAW', on, payload);
    expect(rows(all)).toEqual(['J-ART9', 'J-OPEN', 'J-LAW']);
    expect([...all.querySelectorAll('.jb-group .plans-group-title')].map((x) => x.textContent)).toEqual(['Open', 'To lawyer']);
    expect([...all.querySelectorAll('.plans-facet-title')].map((x) => x.textContent)).toEqual(['Status (3)', 'Blocks (2)', 'Area (1)']);
    expect(all.querySelector('.plans-match')?.textContent).toBe('3 of 4 legal points');
    expect(all.querySelector('.plans-detail-title')?.textContent).toBe('Question J-LAW?');
    expect(all.querySelector('.jb-row.selected .plans-entry-id')?.textContent).toBe('J-LAW');
    expect(all.querySelector('.jb-package button')?.textContent).toBe('Preview lawyer package');

    const picked = await room('?room=plans&surface=jur&jst=resolved,open&jbl=prod&jq=j-', on, payload);
    expect(rows(picked)).toEqual(['J-ART9', 'J-OPEN', 'J-DONE']);
    expect([...picked.querySelectorAll('.plans-chip')].map((x) => x.firstChild?.textContent)).toEqual([
      'Status: Resolved',
      'Status: Open',
      'Blocks: Prod',
      'Search: j-',
    ]);
    (picked.querySelector('[data-focus="jur-reset"]') as HTMLButtonElement).click();
    expect(rows(picked)).toEqual(['J-ART9', 'J-OPEN', 'J-LAW']);
    expect(location.search).toBe('?room=plans&surface=jur');

    const launch = await room('?room=plans&surface=launch', on, payload);
    expect([...launch.querySelectorAll('.jb-launch-del h3')].map((x) => x.textContent)).toEqual([
      'Entries before prod (1)',
      'Legal points that block prod (2)',
      'Owner tasks (0)',
      'Owner questions on entries before prod (0)',
      'Documents before prod that need something done (0)',
    ]);
    expect(launch.querySelector('[data-focus="launch-legal:J-OPEN"]')?.textContent).toBe('J-OPEN Question J-OPEN?');
  });

  it('the open owner questions link to the Decisions room', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-HEALTH', OFF);
    // the payload has no open owner questions, so no link; the link opens the board's Decisions tab
    expect(r.querySelector('.plans-decisions-link')).toBeNull();
    const plans = fs.readFileSync(path.join(CLIENT, 'plans', 'plans.js'), 'utf8');
    expect(plans).toContain("$('show-decisions')?.click()");
    expect(plans).toContain("text: 'Answer in Decisions'");
  });

  it('2 on a Plan entries row changes no priority and posts nothing', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-HEALTH', OFF);
    // the open entry is the row the keys act on (work.js keyPress: the focused row, else the selected entry)
    expect(r.querySelector('.plans-detail')).not.toBeNull();
    for (const key of ['1', '2', '3', '4']) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await new Promise((ok) => setTimeout(ok, 0));
    expect(posts).toEqual([]);
    expect(r.querySelector('.plans-row-menu')).toBeNull();
  });

  it('1 to 4 on Plan entries never reach the Inbox triage (no proposal block is drawn there), and the help says so', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-NOW', OFF);
    const triage = (window as Any).QueuePlanTriage;
    const seen: string[] = [];
    const key = triage?.key;
    if (triage) triage.key = (...a: Any[]) => (seen.push(String(a[2])), false);
    for (const k of ['1', '2', '3', '4']) document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    if (triage) triage.key = key;
    expect(seen).toEqual([]);
    expect(posts).toEqual([]);
    expect(r.querySelector('.plans-row-menu, [role="dialog"]')).toBeNull();
    const work = fs.readFileSync(path.join(CLIENT, 'plans', 'work.js'), 'utf8');
    expect(work).not.toMatch(/priorityFromKey/);
    expect(work).toMatch(/1 to 4 answer an Inbox proposal \(Accept, Edit, Decline, Merge\) on the Roadmap; in Plan entries they do nothing/);
  });

  it('an owner question under Waiting on you opens the Decisions room, not a Plans tab', async () => {
    const decisions = { ...(PAYLOAD.decisions ?? {}), openOnes: [{ id: 'SP-1', text: 'Which export?', entries: ['PL-HEALTH'] }] };
    const r = await room('?room=plans&surface=overview', OFF, { ...PAYLOAD, decisions });
    let opened = 0;
    document.getElementById('show-decisions')!.addEventListener('click', () => (opened += 1));
    const answer = r.querySelector('[data-focus="answer:owner:SP-1"]') as HTMLButtonElement;
    expect(answer).not.toBeNull();
    // without board/decide.js the Decisions tab is clicked
    answer.click();
    expect(opened).toBe(1);
    // with it, the room opens on the question's card (decide.js card key decide:<id>)
    const again = await room('?room=plans&surface=overview', OFF, { ...PAYLOAD, decisions });
    const keys: unknown[] = [];
    (window as Any).openDecisions = (key: unknown) => keys.push(key);
    (again.querySelector('[data-focus="answer:owner:SP-1"]') as HTMLButtonElement).click();
    delete (window as Any).openDecisions;
    expect(keys).toEqual(['decide:SP-1']);
    expect(new URLSearchParams(location.search).get('surface')).not.toBe('decision');
    expect(fs.readFileSync(path.join(CLIENT, 'plans', 'overview.js'), 'utf8')).not.toMatch(/surface: 'decision'/);
  });
});

describe('3. one primary Add to queue on a plan page, opening the existing dialog', () => {
  it('the plan page has exactly one Add to queue, filled, and it opens the Add to queue dialog', async () => {
    const r = await room('?room=plans&surface=roadmap&entry=PL-NOW', OFF);
    const page = r.querySelector('.plans-page') as HTMLElement;
    expect(page).not.toBeNull();
    const adds = [...page.querySelectorAll('button')].filter((b) => b.textContent === 'Add to queue');
    expect(adds.length).toBe(1);
    expect(adds[0].className).toMatch(/button-filled/);
    expect(adds[0].getAttribute('aria-haspopup')).toBe('dialog');
    // no other filled button and no Turn into tasks on the page
    expect([...page.querySelectorAll('.button-filled')].length).toBe(1);
    expect(buttons(page)).not.toContain('Turn into tasks');
    adds[0].click();
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector('h2')?.textContent).toBe('Add to queue: PL-NOW');
    expect((dialog.querySelector('#plans-to-task-title') as HTMLInputElement).value).toBe('Release work');
  });

  it('the detail panel: Add to queue is the one primary action; the Claude prompt is under More', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-NOW', OFF);
    const actions = r.querySelector('.plans-actions') as HTMLElement;
    expect([...actions.querySelectorAll('.button-filled')].map((b) => b.textContent)).toEqual(['Add to queue']);
    const more = actions.querySelector('details') as HTMLDetailsElement;
    expect(more.querySelector('summary')?.textContent).toBe('More');
    expect(buttons(more)).toContain('Copy Claude prompt');
    expect(buttons(actions)).not.toContain('Copy start line');
    expect(buttons(actions)).not.toContain('Prepare for queue');
  });
});

describe('clutter and plain words', () => {
  it('no per-row Copy, no permanent Unregistered line, Tools holds the secondary tools', async () => {
    const r = await room('?room=plans&surface=entries', OFF);
    expect(r.querySelector('.plans-middle')).not.toBeNull();
    expect(r.querySelectorAll('.plans-middle .plans-copy').length).toBe(0);
    expect(r.textContent).not.toContain('Unregistered: none');
    expect(r.querySelector('.plans-toolbar .plans-cleanup-open')).toBeNull();
    const tools = r.querySelector('.plans-more-views') as HTMLDetailsElement;
    expect(tools.querySelector('summary')?.textContent).toBe('Tools');
    expect(buttons(tools)).toEqual(
      expect.arrayContaining(['Clean up plans', 'Unregistered docs', 'Priority map', 'Tree map', 'Dependencies']),
    );
  });

  it('Issues is under Tools while no source is on, and a tab with the new count while one is; Decisions can open it', async () => {
    const r = await room('?room=plans&surface=entries', OFF);
    const tabs = () => [...r.querySelectorAll('.plans-surfaces [role="tab"]')].map((b) => b.textContent);
    expect(tabs()).not.toContain('Issues');
    const item = { id: 'github:1', source: 'github', key: '1', title: '<b>Crash</b>', url: 'https://github.com/a/b/issues/1', state: 'new', check: null, assess: null };
    const source = { id: 'github', title: 'GitHub', every: '24h', from: 'default', choices: ['1h', '24h'], fetchedAt: null, fault: null };
    const page = { on: true, count: 1, waiting: 1, sources: [source], groups: [{ id: 'unchecked', title: 'Not checked yet', items: [item] }], hidden: [] };
    (globalThis as Any).fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, page }) }));
    const real = Date.now;
    Date.now = () => real() + 60_000; // the first read is older than the page accepts
    try {
      [...r.querySelectorAll('.plans-more-views button')].find((b) => b.textContent === 'Issues')!.dispatchEvent(new Event('click'));
      for (let i = 0; i < 4; i++) await new Promise((ok) => setTimeout(ok, 0));
    } finally {
      Date.now = real;
    }
    expect(location.search).toBe('?room=plans&surface=issues');
    expect(r.querySelector('[data-issue="github:1"] strong')?.textContent).toBe('<b>Crash</b>');
    expect((r.querySelector('.plans-issues-source select') as HTMLSelectElement).value).toBe('24h');
    expect(tabs()).toContain('Issues1');
    expect(buttons(r.querySelector('.plans-more-views') as HTMLElement)).not.toContain('Issues');
    (window as Any).QueuePlans.showQueue();
    (window as Any).QueuePlans.openIssues();
    expect(document.activeElement?.getAttribute('data-focus')).toBe('issues-heading');
  });

  it('Clean up plans: Select all and Unselect group keep the focus on their own button (WEEKEND-REVIEW-1)', async () => {
    const r = await room('?room=plans&surface=entries', OFF);
    const rows = ['PL-HEALTH', 'PL-NOW'].flatMap((id) => [{ id, title: id, verdict: 'stale', label: 'stale?', evidence: 'old' }]);
    const extra = ['PL-X', 'PL-Y'].map((id) => ({ id, title: id, verdict: 'dead-path', label: 'source missing', evidence: 'gone' }));
    (globalThis as Any).fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, rows: [...rows, ...extra] }) }));
    [...r.querySelectorAll('button')].find((b) => b.textContent === 'Clean up plans')!.click();
    for (let i = 0; i < 4; i++) await new Promise((ok) => setTimeout(ok, 0));
    const group = () => r.querySelector('[data-focus="cleanup-group:stale"]') as HTMLButtonElement;
    expect(group()?.textContent).toBe('Select all 2');
    group().click();
    expect(group().textContent).toBe('Unselect group');
    expect(document.activeElement).toBe(group());
    group().click();
    expect(group().textContent).toBe('Select all 2');
    expect(document.activeElement).toBe(group());
  });

  it('the deadline band is a closed pill by default', async () => {
    const r = await room('?room=plans&surface=entries', OFF);
    const band = r.querySelector('.deadlineBand') as HTMLDetailsElement;
    expect(band).not.toBeNull();
    expect(band.open).toBe(false);
  });

  it('Needs decision, Spec / Docs, Check before adding to the queue, Recently changed, Change n', async () => {
    const r = await room('?room=plans&surface=entries&entry=PL-HEALTH', OFF);
    expect(r.querySelector('.plans-detail .plans-pri')?.textContent).toContain('Needs decision');
    const all = SCRIPTS.map(([, src]) => src).join('\n');
    expect(all).not.toMatch(/Check before packing|Recent changed|'Depended on by'|`nr\. /);
    expect(fs.readFileSync(path.join(CLIENT, 'plans', 'documents.js'), 'utf8')).toMatch(/'Depends on',\s*h\.list\(\s*x\.depends_on_docs/);
  });
});

describe('the Inbox beside the Roadmap (WEEKEND-REVIEW-1)', () => {
  const plan = (id: string, title: string, extra: Any = {}) => ({
    id,
    title,
    priority: 'later',
    maturity: 'idea',
    sources: [],
    created: '2026-12-01',
    inbox: { by: 'owner', at: '2026-12-01T10:00:00Z' },
    ...extra,
  });
  const payloadOf = (entries: Any[]) => ({
    ...V.plansData({ version: 1, entries, archive: {}, changelog: [] }, { tasks: [], projects: {} }, { now: new Date('2026-12-17T10:00:00Z') }),
    exists: true,
  });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((ok) => setTimeout(ok, 0));
  };
  /** The next answers: a write succeeds, and the register then holds `entries`. */
  function answerWith(entries: Any[]) {
    const data = payloadOf(entries);
    (globalThis as Any).fetch = vi.fn(async (url: string, init: Any) => ({
      ok: true,
      status: 200,
      json: async () => (init?.method !== 'POST' && String(url).startsWith('/api/plans') ? { data, version: 'v2' } : { ok: true, message: 'Saved.' }),
    }));
  }
  const byText = (r: HTMLElement, text: RegExp) => [...r.querySelectorAll('button')].find((b) => text.test((b.textContent ?? '').trim()));
  const A = plan('PL-IN-A', 'Alpha export');
  const B = plan('PL-IN-B', 'Beta export');
  const C = plan('PL-IN-C', 'Gamma import');
  const drop = async (r: HTMLElement, id: string) => {
    (r.querySelector(`[data-inbox-entry="${id}"] [data-action="decline"]`) as HTMLButtonElement).click();
    byText(r, /^Drop it$/)!.click();
    await settle();
  };
  const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.focus;

  it('Drop on a row moves focus to the next title, on the last row to the one before, and on an emptied list to its heading', async () => {
    const r = await room('?room=plans&surface=inbox', OFF, payloadOf([A, B, C]));
    const ids = () => [...r.querySelectorAll('[data-inbox-entry]')].map((x) => x.getAttribute('data-inbox-entry'));
    expect(ids()).toEqual(['PL-IN-A', 'PL-IN-B', 'PL-IN-C']);
    answerWith([A, C]);
    await drop(r, 'PL-IN-B');
    expect(ids()).toEqual(['PL-IN-A', 'PL-IN-C']);
    expect(focused()).toBe('roadmap:PL-IN-C');
    answerWith([A]);
    await drop(r, 'PL-IN-C');
    expect(focused()).toBe('roadmap:PL-IN-A');
    answerWith([REGISTER.entries[1]]);
    await drop(r, 'PL-IN-A');
    expect(ids()).toEqual([]);
    expect(focused()).toBe('inbox-heading');
  });

  it('a bulk Drop moves focus to the first row left after the dropped ones', async () => {
    const r = await room('?room=plans&surface=inbox', OFF, payloadOf([A, B, C]));
    for (const id of ['PL-IN-A', 'PL-IN-B']) (r.querySelector(`[data-focus="inbox-check:${id}"]`) as HTMLInputElement).click();
    answerWith([C]);
    byText(r, /^Drop selected \(2\)$/)!.click();
    await settle();
    expect(focused()).toBe('roadmap:PL-IN-C');
  });

  it('the Roadmap says how many more are in the Inbox also when it has matches of its own, and opens exactly those', async () => {
    const own = { ...REGISTER.entries[1], title: 'Release export' };
    // found by its source path on the Roadmap, but the Inbox search does not read sources
    const bySource = plan('PL-IN-D', 'Delta', { sources: [{ path: 'docs/export.md', role: 'plan' }] });
    const r = await room('?room=plans&surface=roadmap&q=export', OFF, payloadOf([own, A, B, C, bySource]));
    expect(r.querySelector('.roadmap-body')?.textContent).toContain('Release export');
    const more = byText(r, /more in Inbox$/)!;
    expect(more?.textContent).toBe('2 more in Inbox');
    more.click();
    expect([...r.querySelectorAll('[data-inbox-entry]')].map((x) => x.getAttribute('data-inbox-entry'))).toEqual(['PL-IN-A', 'PL-IN-B']);
  });

  it('with only Inbox matches, Open Inbox counts what the Inbox lists, and is not offered for an empty list', async () => {
    const both = plan('PL-IN-D', 'Delta', { sources: [{ path: 'docs/export.md', role: 'plan' }] });
    const r = await room('?room=plans&surface=roadmap&q=export', OFF, payloadOf([REGISTER.entries[1], A, both]));
    const open = byText(r, /^Open Inbox/)!;
    expect(open.textContent).toBe('Open Inbox (1)');
    open.click();
    expect(r.querySelectorAll('[data-inbox-entry]').length).toBe(1);
    const none = await room('?room=plans&surface=roadmap&q=export', OFF, payloadOf([REGISTER.entries[1], both]));
    expect(byText(none, /^Open Inbox/)).toBeUndefined();
  });

  it('autonomi-RV17: a Roadmap section with no plans says "Nothing here."', async () => {
    const r = await room('?room=plans&surface=roadmap', OFF, payloadOf([REGISTER.entries[1]]));
    byText(r, /^Columns$/)!.click(); // only the column layout keeps the empty sections
    const empty = [...r.querySelectorAll('.roadmap-section-empty')].map((x) => x.textContent);
    expect(empty.length).toBeGreaterThan(0);
    expect(new Set(empty)).toEqual(new Set(['Nothing here.']));
  });

  it('Without project on the Roadmap opens the same rows in the Inbox', async () => {
    const other = plan('PL-IN-E', 'Echo', { project: 'app' });
    const r = await room('?room=plans&surface=roadmap&project=(without-project)', OFF, payloadOf([A, other]));
    const open = byText(r, /^Open Inbox/)!;
    expect(open.textContent).toBe('Open Inbox (1)');
    open.click();
    expect([...r.querySelectorAll('[data-inbox-entry]')].map((x) => x.getAttribute('data-inbox-entry'))).toEqual(['PL-IN-A']);
  });
});

describe('the jsdom window between runs (TEST-LEAKS-1)', () => {
  it('drawing the room again keeps the same number of window and document listeners, never a pile', async () => {
    // A warm-up run first: a late async draw from the test before (any order, --sequence.shuffle) may still add its
    // install() listeners during it.
    await room('?room=plans&surface=entries', OFF);
    await room('?room=plans&surface=entries', OFF);
    const once = listeners.length;
    expect(once).toBeGreaterThan(0);
    await room('?room=plans&surface=entries', OFF);
    await room('?room=plans&surface=entries', OFF);
    expect(listeners.length).toBe(once);
  });
});

// ---- The writes from the Plans room go through the board's api() (FAULT-BOARD-1) ----
describe('writes from the Plans room', () => {
  const roomFetch = globalThis.fetch;
  beforeAll(() => {
    dropListeners();
    dropTimers();
  });
  afterAll(() => {
    globalThis.fetch = roomFetch;
  });
  /** How each script sends a write (its own helper, taken out of the real file). */
  const SEND: Record<string, string> = {
    capture: 'post({}, path, body)',
    triage: 'post({}, path, body)',
    cleanup: 'post({}, path, body)',
    work: 'postJson(path, body)',
    read: 'postJson(path, body)',
    legal: 'postJson(path, body)',
    map: 'postJson(body)',
  };
  const PAUSED = { key: 'fake-key', stale: { kind: 'old' } };
  function sender(name: string, t?: Any): (path: string, body: Any) => Promise<Any> {
    const src = SCRIPTS.find(([n]) => n === name)![1];
    const end = src.lastIndexOf('})();');
    const w: Any = { QueuePlanView: V, QueueBoard: { write: boardWrite(t) }, addEventListener: () => undefined };
    new Function('window', `${src.slice(0, end)}\nwindow.send = (path, body) => ${SEND[name]};\n${src.slice(end)}`)(w);
    return w.send;
  }
  const answers = (status: number, body: Any) =>
    ((globalThis as Any).fetch = vi.fn(async () => ({
      ok: status < 400,
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError('no JSON');
        return body;
      },
    })));
  const errorOf = async (p: Promise<Any>) => p.then((v) => ({ value: v }) as Any, (e) => e);

  it.each(Object.keys(SEND))('%s: nothing is sent while changes are paused, and the error is the sentence of the board', async (name) => {
    const fetched = answers(200, { ok: true });
    const e = await errorOf(sender(name, PAUSED)('/api/plan-undo', { nr: [1] }));
    expect(fetched).not.toHaveBeenCalled();
    expect(e.message).toBe(A11Y.STALE_BLOCKED);
  });

  it.each(Object.keys(SEND))('%s: a write is sent with the key, and errors say what they said before', async (name) => {
    const send = sender(name);
    const sent = answers(200, { ok: true, message: 'Saved.' });
    const ok = await send('/api/plan-prioritize', { a: 1 });
    expect(name === 'legal' ? ok : { status: 200, answer: ok }).toEqual({ status: 200, answer: { ok: true, message: 'Saved.' } });
    expect(sent.mock.calls).toEqual([
      [
        '/api/plan-prioritize',
        { method: 'POST', headers: { 'X-Queue-Key': 'fake-key', 'Content-Type': 'application/json' }, body: '{"a":1}' },
      ],
    ]);

    // legal.js returns the status and the answer (409 asks first); the others throw.
    const conflict = { ok: false, outdated: true, confirm: true, message: 'The register has changed.', warnings: ['w'] };
    answers(409, conflict);
    const e = await errorOf(send('/api/x', { a: 1 }));
    if (name === 'legal') expect(e.value).toEqual({ status: 409, answer: conflict });
    else expect(e.message).toBe('The register has changed.');
    if (name === 'map' || name === 'read') expect(e.answer).toEqual(conflict);
    if (name === 'cleanup') expect(e.outdated).toBe(true);

    // No message from the server: the status, as before.
    answers(500, undefined);
    const e500 = await errorOf(send('/api/x', { a: 1 }));
    if (name === 'legal') expect(e500.value).toEqual({ status: 500, answer: { ok: false, message: 'HTTP 500' } });
    else expect(e500.message).toBe('HTTP 500');

    // No answer at all: the browser's own error, as before.
    (globalThis as Any).fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await errorOf(send('/api/x', { a: 1 }))).message).toBe('Failed to fetch');
  });

  it('no script of the room sends a write of its own', () => {
    for (const [name, src] of SCRIPTS) expect(src, name).not.toMatch(/method:\s*'POST'/);
  });

  it('New plan while changes are paused: the form stays open and says why, and nothing is sent', async () => {
    const r = await room('?room=plans&surface=inbox', OFF);
    (window as Any).QueueBoard.write = boardWrite(PAUSED);
    [...r.querySelectorAll('button')].find((b) => b.textContent === '+ New plan')!.click();
    const title = r.querySelector('#plans-capture-title') as HTMLInputElement;
    title.value = 'An idea';
    title.dispatchEvent(new Event('input'));
    r.querySelector('#plans-capture')!.dispatchEvent(new Event('submit', { cancelable: true }));
    for (let i = 0; i < 4; i++) await new Promise((ok) => setTimeout(ok, 0));
    expect(r.querySelector('#plans-capture-error')?.textContent).toBe(`Could not add it: ${A11Y.STALE_BLOCKED}`);
    expect((r.querySelector('#plans-capture-title') as HTMLInputElement).value).toBe('An idea');
    expect(posts).toEqual([]);
  });
});

// ---- "Add to queue" on a plan entry (PC-3); the CLI and the route are in queueBoardPlanToTask.test.ts ----
//   - the form (plans/read.js, window.QueuePlanToTask): prefilled from the entry, a dialog that needs a preview before
//     "Add to queue", an edit after the preview asks for a new one, the save sends `expect` from the preview, and
//     Escape closes it with focus back where it was; cleanup.js's "Add as task" opens it.
describe('Add to queue on a plan entry', () => {
  const PLANS = path.join(CLIENT, 'plans');
  const readJs = fs.readFileSync(path.join(PLANS, 'read.js'), 'utf8');
  const cleanupJs = fs.readFileSync(path.join(PLANS, 'cleanup.js'), 'utf8');
  const plansJs = fs.readFileSync(path.join(PLANS, 'plans.js'), 'utf8');
  // The last room's listeners and timers off before the form is drawn, and its fetch back after.
  const roomFetch = globalThis.fetch;
  beforeAll(() => {
    dropListeners();
    dropTimers();
  });
  afterAll(() => {
    globalThis.fetch = roomFetch;
  });

  function client() {
    document.body.replaceChildren();
    const w: Any = { QueuePlanView: V, QueueBoard: { write: boardWrite() } };
    new Function('window', readJs)(w);
    return w.QueuePlanToTask;
  }

  const ENTRY = {
    id: 'PL-FINDING-12',
    title: 'The gap in the cleanup',
    summary: 'Rows lose their selection.',
    project: 'board',
    sources: [{ path: 'docs/plan.md', anchor: '§ 2' }, { path: 'docs/other.md' }],
    finding: { files: ['src/a.js', 'src/b.js'] },
  };

  function answerOf(body: Any) {
    return { ok: true, status: 200, json: async () => body };
  }

  describe('the form (plans/read.js)', () => {
    it('is prefilled from the entry', () => {
      const T = client();
      const f = T.prefill(ENTRY);
      expect(f).toMatchObject({ id: 'FINDING-12', title: 'The gap in the cleanup', class: 'K', domain: 'board', files: 'src/a.js, src/b.js' });
      expect(f.mission).toContain('Rows lose their selection.');
      expect(f.mission).toContain('From plan entry PL-FINDING-12.');
      expect(f.mission).toContain('Read also: docs/plan.md#§ 2, docs/other.md');
      expect(T.prefill({ id: 'PL-X' })).toMatchObject({ id: 'X', domain: 'general', files: '' });
      expect(T.suggestId('PL-ÆØÅ-1')).toBe('1');
      expect(T.suggestId('')).toBe('TASK-1');
      expect(T.localErrors(f)).toEqual([]);
      expect(T.localErrors({ ...f, id: '', class: 'Z' }).length).toBe(2);
    });

    it('needs a preview before Add to queue, and the save sends expect from the preview', async () => {
      const T = client();
      const posts: [string, Any][] = [];
      const messages: string[] = [];
      let refreshed = 0;
      const done = vi.fn();
      const replies = [
        {
          ok: true,
          dry: true,
          changed: '2026-12-01T10:00:00.000Z',
          added: [{ id: 'FINDING-12', status: 'proposed' }],
          tasks: [{ id: 'FINDING-12', class: 'K', domain: 'board', owned_files: ['src/a.js'] }],
          warnings: ['a warning'],
          error: [],
          can: true,
        },
        { ok: true, id: 'FINDING-12', status: 'proposed', message: 'Added FINDING-12 as a proposed task.' },
      ];
      (globalThis as Any).fetch = vi.fn(async (url: string, init: Any) => {
        posts.push([url, JSON.parse(init.body)]);
        return answerOf(replies[posts.length - 1]);
      });
      T.attach({ message: (m: string) => messages.push(m), get: async () => (refreshed += 1), draw: () => undefined }, { entries: [ENTRY] });
      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      T.open('PL-FINDING-12', { done });
      const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      // every id once (the heading and the Title field once shared one, so the label pointed at the heading)
      const ids = [...dialog.querySelectorAll('[id]')].map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.tagName).toBe('H2');
      expect((dialog.querySelector('#plans-to-task-title') as HTMLInputElement).value).toBe('The gap in the cleanup');
      expect((dialog.querySelector('#plans-to-task-id') as HTMLInputElement).value).toBe('FINDING-12');
      const addButton = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Add to queue') as HTMLButtonElement;
      expect(addButton().disabled).toBe(true);
      await T.preview();
      expect(posts[0][0]).toBe('/api/plan-to-task');
      expect(posts[0][1]).toMatchObject({ plan: 'PL-FINDING-12', dry: true, form: { id: 'FINDING-12', class: 'K' } });
      expect(dialog.textContent).toContain('Preview, nothing is added yet: FINDING-12 for PL-FINDING-12, as proposed.');
      expect(dialog.textContent).toContain('Warning: a warning');
      expect(addButton().disabled).toBe(false);
      await T.save();
      expect(posts[1][1]).toMatchObject({ plan: 'PL-FINDING-12', expect: '2026-12-01T10:00:00.000Z' });
      expect(posts[1][1].dry).toBeUndefined();
      expect(messages).toEqual(['Added FINDING-12 as a proposed task.']);
      expect(done).toHaveBeenCalledTimes(1);
      expect(refreshed).toBe(1);
      expect((document.querySelector('.plans-to-task-background') as HTMLElement).hidden).toBe(true);
      expect(document.activeElement).toBe(opener);
    });

    it('an edit after the preview asks for a new one; a changed queue says so', async () => {
      const T = client();
      (globalThis as Any).fetch = vi.fn(async () =>
        answerOf({ ok: true, dry: true, changed: 'x', added: [], tasks: [], warnings: [], error: [], can: true }),
      );
      T.open('PL-X', { entry: { id: 'PL-X', title: 'X' } });
      const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
      const addButton = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Add to queue') as HTMLButtonElement;
      await T.preview();
      expect(addButton().disabled).toBe(false);
      const title = dialog.querySelector('#plans-to-task-title') as HTMLInputElement;
      title.value = 'X2';
      title.dispatchEvent(new Event('input'));
      expect(addButton().disabled).toBe(true);
      expect(document.activeElement?.id).toBe('plans-to-task-title');
      await T.preview();
      (globalThis as Any).fetch = vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ ok: false, outdated: true, message: 'The queue has changed since the preview. Preview again.' }),
      }));
      await T.save();
      expect(dialog.textContent).toContain('The queue has changed since the preview. Preview again.');
      expect(addButton().disabled).toBe(true);
    });

    it('a local error is shown without asking the server; Escape closes', async () => {
      const T = client();
      (globalThis as Any).fetch = vi.fn();
      T.open('PL-X', { entry: { id: 'PL-X', title: '' } });
      await T.preview();
      const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog.textContent).toContain('Title is missing.');
      expect((globalThis as Any).fetch).not.toHaveBeenCalled();
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect((document.querySelector('.plans-to-task-background') as HTMLElement).hidden).toBe(true);
    });

    it('the entry button names its plan, with the visible text first (WCAG 2.5.3)', () => {
      const T = client();
      const h = {
        el: (tag: string, attr: Any) => {
          const e = document.createElement(tag);
          for (const [k, v] of Object.entries(attr ?? {})) {
            if (k === 'text') e.textContent = String(v);
            else if (k === 'class') e.className = String(v);
            else if (!k.startsWith('on')) e.setAttribute(k, String(v));
          }
          return e;
        },
      };
      const b = T.addButton(h, { id: 'PL-X' });
      expect(b.textContent).toBe('Add to queue');
      expect(b.getAttribute('aria-label')?.startsWith('Add to queue')).toBe(true);
      expect(b.getAttribute('aria-haspopup')).toBe('dialog');
    });
  });

  describe('the wiring', () => {
    it('cleanup.js opens the form, and plans.js gives it to the cleanup panel', () => {
      expect(cleanupJs).toContain('window.QueuePlanToTask');
      expect(plansJs).toContain('window.QueuePlanToTask.open(id)');
    });

    it('cleanup.js "Add as task" opens the form with a reload when it is there', () => {
      const opened: [string, Any][] = [];
      const w: Any = { QueuePlanToTask: { open: (id: string, o: Any) => opened.push([id, o]) } };
      new Function('window', 'sessionStorage', cleanupJs)(w, { getItem: () => '' });
      const rows = [{ id: 'PL-C', verdict: 'add-task', label: 'Add as task?', evidence: 'ready, no tasks', action: 'add-task' }];
      let state: Any = { open: true, data: { rows }, selected: new Set(), busy: false, preview: null };
      const el = (tag: string, attr: Any, ...children: Any[]) => {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(attr ?? {})) {
          if (v == null || v === false) continue;
          if (k === 'text') e.textContent = String(v);
          else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
          else e.setAttribute(k, String(v));
        }
        for (const c of children.flat()) if (c != null) e.append(c);
        return e;
      };
      const h: Any = {
        el,
        featureOn: () => true,
        cleanup: () => state,
        setCleanup: (c: Any) => (state = { ...state, ...c }),
        selectEntry: () => undefined,
        message: () => undefined,
        addTask: null,
      };
      const panel = w.QueuePlanCleanup.panel(h) as HTMLElement;
      const act = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Add as task') as HTMLButtonElement;
      act.click();
      expect(opened.map((x) => x[0])).toEqual(['PL-C']);
      expect(typeof opened[0][1].done).toBe('function');
    });
  });
});
