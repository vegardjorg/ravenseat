/**
 * @vitest-environment jsdom
 */
// TIP-1: the board's tooltip engine (queue-board/board/tips.js) and its registry (board/helptexts.js).
//   - a hover tip shows after 400 ms, keyboard focus shows it at once, a focus right after a pointer press does not,
//   - the pointer moving from the trigger onto the tip keeps it (hoverable, 150 ms grace), leaving both hides it,
//   - Escape hides it, keeps focus where it is and the same trigger does not reopen until the pointer leaves it,
//   - aria-describedby="board-tip" is set while shown and the trigger's own value comes back after,
//   - the toggletip: aria-expanded, a non-modal dialog right after the button, Escape closes and returns focus, a click
//     outside closes,
//   - tipPlace() clamps into the viewport and flips when there is no room,
//   - the registry: every key used in the board's scripts exists, keys are <room>.<thing>, no tip over 200 characters.
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT, boardScripts, boardSource } from './boardClient';

type Place = { left: number; top: number; side: string; arrow: number };
type Tips = {
  HELP_TEXTS: Record<string, { tip: string; more?: { text?: string; settings?: string[] }; help?: string }>;
  tipAttrs: (v: string) => Record<string, string>;
  toggletip: (id: string, o?: { label?: string; extra?: Node[] }) => HTMLButtonElement;
  helpText: (id: string) => unknown;
  hideTips: () => void;
  tipPlace: (
    r: { top: number; bottom: number; left: number; width: number },
    s: { width: number; height: number },
    v: { width: number; height: number },
    prefer?: string,
  ) => Place;
};

let T: Tips;
const box = () => document.getElementById('board-tip') as HTMLElement | null;
const shown = () => !!box() && !box()!.hidden;

function fire(type: string, target: Element, related: Element | null = null) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: related }));
}

beforeAll(() => {
  // Only the timers tips.js uses: the shared setup's afterEach waits on a real setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const src = ['board/helptexts.js', 'board/tips.js'].map((f) => readFileSync(join(CLIENT, f), 'utf8')).join('\n');
  // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
  (0, eval)(`${src}\n;globalThis.__tips = { HELP_TEXTS, tipAttrs, toggletip, helpText, hideTips, tipPlace };`);
  T = (globalThis as any).__tips;
});
// The real timers back after the file (TEST-HYGIENE-BUGS-1, audit 18.12): fake ones left on reach whatever runs next in
// this worker.
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  document.body.innerHTML = '<button id="a" data-tip="Alpha tip">A</button><span id="b" data-tip-id="stat.window">B</span>'
    + '<button id="c" aria-describedby="own">C</button><button id="d">D</button>';
  document.getElementById('c')!.setAttribute('data-tip', 'Charlie tip');
});

afterEach(() => {
  T.hideTips();
  vi.advanceTimersByTime(2000); // past the warm window, so each test starts cold
});

describe('tip', () => {
  it('hover shows after 400 ms, not before, with the registry text for data-tip-id', () => {
    const b = document.getElementById('b')!;
    fire('pointerover', b);
    vi.advanceTimersByTime(399);
    expect(shown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shown()).toBe(true);
    expect(box()!.textContent).toBe(T.HELP_TEXTS['stat.window'].tip);
    expect(box()!.getAttribute('role')).toBe('tooltip');
    expect(b.getAttribute('aria-describedby')).toBe('board-tip');
  });

  it('leaving before the delay shows nothing', () => {
    const a = document.getElementById('a')!;
    fire('pointerover', a);
    vi.advanceTimersByTime(200);
    fire('pointerout', a, document.body);
    vi.advanceTimersByTime(1000);
    expect(shown()).toBe(false);
  });

  it('keyboard focus shows at once; focusout hides and gives aria-describedby back', () => {
    const c = document.getElementById('c')!;
    c.focus();
    expect(shown()).toBe(true);
    expect(box()!.textContent).toBe('Charlie tip');
    expect(c.getAttribute('aria-describedby')).toBe('own board-tip');
    document.getElementById('d')!.focus();
    expect(shown()).toBe(false);
    expect(c.getAttribute('aria-describedby')).toBe('own');
  });

  it('a focus right after a pointer press shows no tip', () => {
    const a = document.getElementById('a')!;
    fire('pointerdown', a);
    a.focus();
    expect(shown()).toBe(false);
  });

  it('the pointer moving onto the tip keeps it; leaving both hides it after 150 ms', () => {
    const a = document.getElementById('a')!;
    fire('pointerover', a);
    vi.advanceTimersByTime(400);
    expect(shown()).toBe(true);
    fire('pointerout', a, box());
    fire('pointerover', box()!, a);
    vi.advanceTimersByTime(1000);
    expect(shown()).toBe(true);
    fire('pointerout', box()!, document.body);
    vi.advanceTimersByTime(149);
    expect(shown()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shown()).toBe(false);
    expect(a.hasAttribute('aria-describedby')).toBe(false);
  });

  it('a second trigger right after shows at once (warm)', () => {
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    fire('pointerover', a);
    vi.advanceTimersByTime(400);
    fire('pointerout', a, b);
    fire('pointerover', b, a);
    expect(shown()).toBe(true);
    expect(box()!.textContent).toBe(T.HELP_TEXTS['stat.window'].tip);
    expect(a.hasAttribute('aria-describedby')).toBe(false);
  });

  it('Escape hides without moving focus and stops the board from also acting on it; no reopen until the pointer leaves', () => {
    const c = document.getElementById('c')!;
    c.focus();
    expect(shown()).toBe(true);
    const later = vi.fn();
    document.addEventListener('keydown', later);
    c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', later);
    expect(shown()).toBe(false);
    expect(document.activeElement).toBe(c);
    expect(later).not.toHaveBeenCalled();
    fire('pointerover', c);
    vi.advanceTimersByTime(1000);
    expect(shown()).toBe(false);
    fire('pointerout', c, document.body);
    vi.advanceTimersByTime(1000);
    fire('pointerover', c);
    vi.advanceTimersByTime(400);
    expect(shown()).toBe(true);
  });

  it('touch pointers are ignored', () => {
    const a = document.getElementById('a')!;
    const e = new MouseEvent('pointerover', { bubbles: true });
    Object.defineProperty(e, 'pointerType', { value: 'touch' });
    a.dispatchEvent(e);
    vi.advanceTimersByTime(1000);
    expect(shown()).toBe(false);
  });

  it('a redraw that removes the trigger hides the tip', async () => {
    const a = document.getElementById('a')!;
    fire('pointerover', a);
    vi.advanceTimersByTime(400);
    expect(shown()).toBe(true);
    a.remove();
    await Promise.resolve(); // MutationObserver callbacks are microtasks
    expect(shown()).toBe(false);
  });

  it('TIP-1 review L1: the aria-description the tip set follows a changed data-tip; an own one is left alone', () => {
    const c = document.getElementById('c')!;
    c.focus();
    expect(c.getAttribute('aria-description')).toBe('Charlie tip');
    document.getElementById('d')!.focus();
    c.setAttribute('data-tip', 'Charlie new');
    // A pointer focus shows no tip, but the description is current all the same.
    fire('pointerdown', c);
    c.focus();
    expect(shown()).toBe(false);
    expect(c.getAttribute('aria-description')).toBe('Charlie new');
    const own = document.getElementById('a')!;
    own.setAttribute('aria-description', 'author text');
    vi.advanceTimersByTime(1000);
    own.focus();
    expect(own.getAttribute('aria-description')).toBe('author text');
  });

  it('tipAttrs gives data-tip-id for a registry key and data-tip for text', () => {
    expect(T.tipAttrs('stat.window')).toEqual({ 'data-tip-id': 'stat.window' });
    expect(T.tipAttrs('12 Dec: $24.10')).toEqual({ 'data-tip': '12 Dec: $24.10' });
    expect(T.helpText('no.such')).toBeNull();
  });
});

describe('toggletip', () => {
  it('opens a non-modal dialog after the button, Escape closes it and returns focus', () => {
    const button = T.toggletip('stat.efficiency.window', { label: 'Efficiency' });
    document.body.append(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('? About Efficiency');
    button.focus();
    button.click();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const popup = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.getAttribute('aria-modal')).toBeNull();
    expect(button.nextElementSibling).toBe(popup);
    expect(popup.textContent).toContain(T.HELP_TEXTS['stat.efficiency.window'].tip);
    expect(document.activeElement).toBe(button);
    const extra = document.createElement('button');
    extra.textContent = 'x';
    popup.append(extra);
    extra.focus();
    extra.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popup.isConnected).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('TIP-1 review L2: opening reads the text once through the polite live region; closing empties it', () => {
    const button = T.toggletip('stat.window', { label: 'Statistics' });
    document.body.append(button);
    button.click();
    const live = document.getElementById('board-tip-live')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
    vi.advanceTimersByTime(50);
    expect(live.textContent).toContain(T.HELP_TEXTS['stat.window'].tip);
    button.click();
    expect(live.textContent).toBe('');
  });

  // cicd-RV76 (UX-3 review tests#1 M1): "More in the help" closes the toggletip with focus back on the "?" before the
  // help opens, so the help panel returns focus there when it closes.
  it('"More in the help" closes it, refocuses the "?" and only then opens the help at its section', () => {
    const key = Object.keys(T.HELP_TEXTS).find((k) => T.HELP_TEXTS[k].help)!;
    expect(key).toBeTruthy();
    const calls: { at: unknown; focused: Element | null; open: boolean }[] = [];
    const g = globalThis as any;
    const before = g.openHelp;
    g.openHelp = (o: { at: unknown }) => calls.push({ at: o.at, focused: document.activeElement, open: !!document.querySelector('.toggletip') });
    try {
      const button = T.toggletip(key, { label: 'Help' });
      document.body.append(button);
      button.click();
      const more = [...document.querySelectorAll('.toggletip-help')].find((b) => b.textContent === 'More in the help') as HTMLButtonElement;
      expect(more).toBeTruthy();
      more.focus();
      more.click();
      expect(calls).toEqual([{ at: T.HELP_TEXTS[key].help, focused: button, open: false }]);
      expect(button.getAttribute('aria-expanded')).toBe('false');
    } finally {
      g.openHelp = before;
    }
  });

  it('a second click and a click outside close it; extra nodes go into the popup', () => {
    const extra = document.createElement('button');
    extra.textContent = 'Open the setting';
    const button = T.toggletip('stat.window', { label: 'Statistics', extra: [extra] });
    document.body.append(button);
    button.click();
    expect(extra.isConnected).toBe(true);
    button.click();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    fire('pointerdown', document.getElementById('d')!);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(extra.isConnected).toBe(false);
  });
});

describe('tipPlace', () => {
  const view = { width: 1000, height: 800 };
  it('above and centred when there is room', () => {
    const p = T.tipPlace({ top: 200, bottom: 220, left: 400, width: 100 }, { width: 200, height: 40 }, view);
    expect(p).toEqual({ left: 350, top: 154, side: 'above', arrow: 100 });
  });
  it('flips below near the top, and clamps into the viewport at the edges', () => {
    const p = T.tipPlace({ top: 10, bottom: 30, left: 980, width: 20 }, { width: 200, height: 40 }, view);
    expect(p.side).toBe('below');
    expect(p.top).toBe(36);
    expect(p.left).toBe(1000 - 200 - 8);
    expect(p.arrow).toBe(192); // the trigger's centre (990) is past the box, so the arrow stays 8 px inside
    const q = T.tipPlace({ top: 300, bottom: 320, left: 0, width: 10 }, { width: 200, height: 40 }, view);
    expect(q.left).toBe(8);
  });
  it('a toggletip prefers below and flips above near the bottom', () => {
    expect(T.tipPlace({ top: 100, bottom: 120, left: 100, width: 20 }, { width: 100, height: 50 }, view, 'below').side).toBe('below');
    expect(T.tipPlace({ top: 760, bottom: 780, left: 100, width: 20 }, { width: 100, height: 50 }, view, 'below').side).toBe('above');
  });
});

describe('registry', () => {
  it('helptexts.js and tips.js load right after core.js', () => {
    expect(boardScripts().slice(0, 3)).toEqual(['board/core.js', 'board/helptexts.js', 'board/tips.js']);
  });

  it('keys are <room>.<thing>, every entry has a tip of at most 200 characters, plain text', () => {
    for (const [key, entry] of Object.entries(T.HELP_TEXTS)) {
      expect(key).toMatch(/^[a-z]+(\.[A-Za-z0-9]+)+$/);
      expect(typeof entry.tip, key).toBe('string');
      expect(entry.tip.length, key).toBeLessThanOrEqual(200);
      expect(entry.tip, key).not.toMatch(/<[a-z]/i);
    }
    expect(Object.isFrozen(T.HELP_TEXTS)).toBe(true);
  });

  it('every registry key the board scripts use exists in HELP_TEXTS', () => {
    const src = boardSource();
    const key = String.raw`([a-z]+(?:\.[A-Za-z0-9]+)+)`;
    const uses = [
      ...src.matchAll(new RegExp(String.raw`data-(?:toggle)?tip-id['"]?\s*[:=]\s*['"]${key}['"]`, 'g')),
      ...src.matchAll(new RegExp(String.raw`\b(?:toggletip|helpText)\(\s*['"]${key}['"]`, 'g')),
    ].map((m) => m[1]);
    for (const id of uses) expect(T.HELP_TEXTS, id).toHaveProperty([id]);
  });
});

// UX-3: one "?" toggletip from tips.js in the header of every board page, each with a HELP_TEXTS key that has text.
// Decisions draws its header in board/decide.js, owned by another task while this one ran: its line is a wiring line
// (track-result.md WIRE), so only its key is checked here until that line is applied.
describe('UX-3: a toggletip on every board page', () => {
  const PAGES: [page: string, file: string | null, key: string][] = [
    ['Board (flat and lanes)', 'board/draw.js', 'board.columns'],
    ['card', 'board/draw.js', 'board.card'],
    ['side panel', 'board/panel.js', 'panel.task'],
    ['Decisions', null, 'decide.page'],
    ['Plans', 'plans/plans.js', 'plans.page'],
    ['Checks', 'board/checks.js', 'checks.page'],
    ['Timeline', 'board/timeline.js', 'timeline.page'],
    ['Graph', 'graph.js', 'graph.page'],
    ['Statistics', 'board/statistics.js', 'stat.window'],
  ];
  const menus = readFileSync(join(CLIENT, 'board', 'menus.js'), 'utf8');
  const helpSections = new Set([...menus.matchAll(/^ {4}id: '([a-z]+)',/gm)].map((m) => m[1]).concat('legend'));

  it.each(PAGES)('%s has a toggletip with a key that has text', (_page, file, key) => {
    const entry = T.HELP_TEXTS[key];
    expect(entry, key).toBeTruthy();
    expect(entry.tip.trim().length, key).toBeGreaterThan(20);
    if (entry.help) expect(helpSections.has(entry.help), `${key} help ${entry.help}`).toBe(true);
    if (file) {
      const src = readFileSync(join(CLIENT, file), 'utf8');
      expect(src, file).toMatch(new RegExp(String.raw`\btoggletip\(\s*'${key.replace(/\./g, '\\.')}'`));
    }
  });

  it('the page help no longer uses the old "?" (roomHelp) where the toggletip took its place', () => {
    for (const file of ['board/checks.js', 'board/timeline.js', 'board/statistics.js', 'board/draw.js', 'plans/plans.js']) {
      const src = readFileSync(join(CLIENT, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(src, file).not.toMatch(/\broomHelp\(/);
    }
  });

  it('a page toggletip with a help section carries data-help, so focus finds it again after the help closes', () => {
    const button = T.toggletip('timeline.page', { label: 'Timeline' });
    expect(button.getAttribute('data-help')).toBe('timeline');
    expect(button.classList.contains('room-help')).toBe(true);
    expect(T.toggletip('graph.page', { label: 'Dependencies' }).hasAttribute('data-help')).toBe(false);
  });

  it('no help text describes a removed feature (the Blocked column, the Waiting on you button, a legend at the bottom)', () => {
    for (const [key, entry] of Object.entries(T.HELP_TEXTS)) {
      const text = `${entry.tip} ${entry.more?.text ?? ''}`;
      expect(text, key).not.toMatch(/Blocked column|Waiting on you button|legend at the bottom|at the bottom of Statistics/i);
    }
  });
});

// UXD-4: the Focus view (plan.js) and the Dependencies graph (graph.js) in jsdom, each drawn with a small hand-made
// context instead of the whole board. The pure parts (the sweep stripe's words, the stored default) are in the unit file
// queueBoardViewsUnit.test.ts; these cases need the DOM, so they live in this E2E file (the e2eFiles baseline).
describe('UXD-4: Focus and Dependencies without clutter', () => {
  const w = window as any;
  const load = (f: string) => (0, eval)(readFileSync(join(CLIENT, f), 'utf8'));
  /** The board's el (board/core.js), so the views build the same DOM. */
  function el(tag: string, attr: Record<string, any> | null, ...children: any[]): HTMLElement {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k.startsWith('--')) e.style.setProperty(k, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const b of children.flat()) if (b != null && b !== false) e.append(b);
    return e;
  }
  const click = (x: Element | null) => (x as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(() => {
    localStorage.clear();
    w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  });

  // ---- Focus ----
  const project = (pid: string) => ({
    pid, title: `Project ${pid}`, area: null, features: [], waiting: 1, readyOnes: 1, min_left: 30, activeOnes: 0, movable: true,
  });
  const focusData = () => ({
    focus: { now: ['project:p1', 'project:p2', 'project:p3'], next: [], now_count: 1, rest: 'wait', drag_with: true },
    plan: {
      areas: [{ oid: 'a1', title: 'Area one', in_register: true, projects: [] }],
      projects: [project('p1'), project('p2'), project('p3')],
      step_tasks: { 'project:p1': [{ id: 'T-1', title: 'First task', state: 'ready' }] },
      step_status: {},
      task_steps: {},
    },
    forecast: { text: 'Done by Friday (85 %)', enough: true, remaining: 3, runs: 1000, windowDays: 28 },
    columns: {},
  });
  function mountFocus(api: any = vi.fn()) {
    load('plan.js');
    const main = document.createElement('main');
    document.body.append(main);
    const ctx: any = {
      main, data: focusData(), el, icon: () => document.createElement('span'), api,
      message: vi.fn(), messageWithInfo: vi.fn(), update: vi.fn(async () => {}), status: vi.fn(), openPanel: vi.fn(),
    };
    ctx.drawOnNew = () => {
      main.replaceChildren();
      w.QueuePlan.draw(ctx);
    };
    ctx.drawOnNew();
    return ctx;
  }
  const steps = (main: HTMLElement) =>
    [...main.querySelectorAll('.plan-section-focus .plan-element')].map((x) => (x as HTMLElement).dataset.key);

  it('Focus: each step row has up, down and remove; they reorder the draft with no confirm dialog', () => {
    const ctx = mountFocus();
    const main = ctx.main as HTMLElement;
    expect(main.querySelectorAll('.plan-step-buttons')).toHaveLength(3);
    expect((main.querySelector('#plan-step-up-project\\:p1') as HTMLButtonElement).disabled).toBe(true);
    expect((main.querySelector('#plan-step-down-project\\:p3') as HTMLButtonElement).disabled).toBe(true);
    click(main.querySelector('#plan-step-down-project\\:p1'));
    expect(steps(main)).toEqual(['project:p2', 'project:p1', 'project:p3']);
    click(main.querySelector('#plan-step-up-project\\:p3'));
    expect(steps(main)).toEqual(['project:p2', 'project:p3', 'project:p1']);
    click(main.querySelector('#plan-step-remove-project\\:p2'));
    expect(steps(main)).toEqual(['project:p3', 'project:p1']);
    expect(main.querySelector('.plan-section-later [data-key="project:p2"]')).not.toBeNull();
    // No dialog opened and nothing was sent: the change is only in the draft, and Discard undoes it.
    expect(document.getElementById('plan-dialog-background')).toBeNull();
    expect(ctx.api).not.toHaveBeenCalled();
    expect(w.QueuePlan.hasDraft()).toBe(true);
    click([...main.querySelectorAll('button')].find((b) => b.textContent === 'Discard')!);
    expect(steps(main)).toEqual(['project:p1', 'project:p2', 'project:p3']);
  });

  it('Focus: a task in an open step opens the side panel', () => {
    const ctx = mountFocus();
    const main = ctx.main as HTMLElement;
    click(main.querySelector('#plan-tasks-toggle-1'));
    const task = main.querySelector('.plan-tasks-open') as HTMLButtonElement;
    expect(task.textContent).toBe('First task');
    click(task);
    expect(ctx.openPanel).toHaveBeenCalledWith('T-1');
  });

  it('Focus: Clear focus is in the toolbar while a focus is set, and the words are plain', () => {
    const ctx = mountFocus();
    const main = ctx.main as HTMLElement;
    const clear = main.querySelector('.plan-tool .plan-clear-focus') as HTMLButtonElement;
    expect(clear?.textContent).toBe('Clear focus');
    expect(main.querySelector('.plan-settings .plan-clear-focus')).toBeNull();
    const text = main.textContent ?? '';
    expect(text).toContain('Auto-include prerequisites');
    expect(text).toContain('Other tasks');
    for (const gone of ['Drag dependencies along', 'projectBonus', 'Monte Carlo', 'the rest waits']) expect(text).not.toContain(gone);
    expect(main.innerHTML).not.toContain('projectBonus');
    expect(main.innerHTML).not.toContain('rest waits');
    // The forecast method is a tooltip now.
    expect((main.querySelector('.plan-forecast-text') as HTMLElement).title).toContain('1000');
    click(clear);
    expect(steps(main)).toEqual([]);
    expect(main.querySelector('.plan-clear-focus')).toBeNull();
  });

  it('Focus: a keyboard change in the area menu alone saves nothing; Move saves after the dry run, with no confirm dialog', async () => {
    const api = vi.fn(async (_url: string, body: any) => (body.dry ? { can: true, changed: 'v7', lines: ['p1 to a1'] } : { message: 'Moved' }));
    const ctx = mountFocus(api);
    w.QueuePlan.openAreas(ctx);
    const select = document.querySelector('select[aria-label="Area for p1"]') as HTMLSelectElement;
    const move = select.nextElementSibling as HTMLButtonElement;
    expect(move.textContent).toBe('Move');
    expect(move.disabled).toBe(true);
    // Arrow keys on a closed select fire change per press: nothing is saved.
    select.value = 'a1';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(api).not.toHaveBeenCalled();
    expect(move.disabled).toBe(false);
    click(move);
    await settle();
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[0][1]).toMatchObject({ action: 'move', pid: 'p1', oid: 'a1', dry: true });
    expect(api.mock.calls[1][1]).toMatchObject({ action: 'move', pid: 'p1', oid: 'a1', expect: 'v7' });
    expect(document.getElementById('plan-dialog-title')?.textContent).toBe('Areas');
    document.getElementById('plan-dialog-background')?.remove();
  });

  // ---- Dependencies ----
  const graphData = (sweep: unknown[] | undefined = []) => ({
    columns: {
      queue: [
        { id: 'A', title: 'Alpha', status: 'waiting', depends_on: ['B'], estimate: 30 },
        { id: 'B', title: 'Beta', status: 'waiting', estimate: 30 },
      ],
    },
    inbox: { question: [{ sp: 'SP-1', text: 'Pick a colour?', direct: ['A'], count: 1 }] },
    projects: [],
    sweep,
  });
  function mountGraph(data: any = graphData()) {
    load('../lib/queueGraph.js');
    load('graph.js');
    const main = document.createElement('main');
    document.body.append(main);
    const ctx: any = {
      main, data, version: '1', filterKey: '', visible: () => true, el,
      openPanel: vi.fn(), openDecisions: vi.fn(), resetChain: vi.fn(), chainCauses: () => [],
    };
    ctx.drawOnNew = () => {
      main.replaceChildren();
      w.QueueGraphView.draw(ctx);
    };
    ctx.drawOnNew();
    return ctx;
  }

  it('Graph: the legend is behind a closed Legend button and the Show switches behind Display', () => {
    const { main } = mountGraph();
    const legend = main.querySelector('details.graph-legend') as HTMLDetailsElement;
    expect(legend.open).toBe(false);
    expect(legend.querySelector('summary')?.textContent).toBe('Legend');
    expect(legend.querySelector('ul.graph-draw')).not.toBeNull();
    const display = main.querySelector('details.graph-display') as HTMLDetailsElement;
    expect(display.open).toBe(false);
    expect(display.querySelectorAll('.graph-switch')).toHaveLength(3);
  });

  it('Graph: minus, plus and Fit change the zoom', () => {
    const { main } = mountGraph();
    const [minus, plus, fit] = [...(main.querySelector('.graph-zoom') as HTMLElement).querySelectorAll('button')];
    expect([minus.getAttribute('aria-label'), plus.getAttribute('aria-label'), fit.textContent]).toEqual(['Zoom out', 'Zoom in', 'Fit']);
    const scale = () => /scale\(([\d.]+)\)/.exec(main.querySelector('.graph-make')!.getAttribute('transform') ?? '')?.[1];
    expect(scale()).toBe('1');
    click(plus);
    expect(scale()).toBe('1.25');
    click(minus);
    expect(scale()).toBe('1');
    click(plus);
    click(fit);
    expect(scale()).toBe('1');
  });

  it('Graph: the chain pill is hidden until a chain is picked (no empty reserved row)', () => {
    const { main } = mountGraph();
    const pill = main.querySelector('.graph-chain-status') as HTMLElement;
    expect(pill.hidden).toBe(true);
    expect(main.querySelector('.graph-top .graph-chain-status')).toBeNull();
    w.QueueGraphView.mark('A', { before: ['B'], after: [] });
    expect(pill.hidden).toBe(false);
    w.QueueGraphView.mark(null, null);
    expect(pill.hidden).toBe(true);
  });

  it('Graph: a click on a question node shows the question in place, with a Decide link', () => {
    const ctx = mountGraph();
    const main = ctx.main as HTMLElement;
    click(main.querySelector('.node.sp'));
    const pop = main.querySelector('.graph-question') as HTMLElement;
    expect(pop.textContent).toContain('Pick a colour?');
    expect(ctx.openDecisions).not.toHaveBeenCalled();
    expect(main.querySelector('.graph-svg')).not.toBeNull();
    click([...pop.querySelectorAll('button')].find((b) => b.textContent === 'Decide')!);
    expect(ctx.openDecisions).toHaveBeenCalledWith('decide:SP-1');
    pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(main.querySelector('.graph-question')).toBeNull();
  });

  it('Graph: one warning stripe only when the sweep sends a dependency cycle or deadlock', () => {
    const cycle = { kind: 'dependency-cycle', ids: ['X', 'Y'], text: 'dependency cycle: X -> Y wait on each other, none can start', fix: 'f' };
    const dead = { kind: 'dead-dependency', ids: ['Z', 'Y'], text: 'Z depends on Y, which is cancelled', fix: 'g' };
    const busy = { kind: 'question-blocks', ids: ['SP-1', 'A'], text: 'owner question SP-1 holds 3 tasks', fix: 'h' };
    expect(mountGraph(graphData([])).main.querySelectorAll('.graph-sweep')).toHaveLength(0);
    expect(mountGraph(graphData([busy])).main.querySelectorAll('.graph-sweep')).toHaveLength(0);
    const locked = mountGraph(graphData([cycle, dead, busy])).main;
    expect(locked.querySelectorAll('.graph-sweep')).toHaveLength(1);
    // The layout's own cycle badge stays away while the sweep speaks.
    expect(locked.querySelector('.graph-lead .badge.old')).toBeNull();
  });

  // BOARD-DEPS-SPACE-1 (owner 19.12: too much text, too little room for the graph).
  it('Graph: the lock stripe is one line with the count and a Show link that lists the findings', () => {
    const cycle = { kind: 'dependency-cycle', ids: ['X', 'Y'], text: 'dependency cycle: X -> Y wait on each other, none can start', fix: 'f' };
    const dead = { kind: 'dead-dependency', ids: ['Z', 'Y'], text: 'Z depends on Y, which is cancelled', fix: 'g' };
    const main = mountGraph(graphData([cycle, dead])).main as HTMLElement;
    const stripe = main.querySelector('.graph-sweep') as HTMLElement;
    expect(stripe.querySelector('.graph-sweep-text')?.textContent).toBe(
      'Queue locked: 1 dependency cycle and 1 task that waits on work that never runs',
    );
    const list = stripe.querySelector('.graph-sweep-list') as HTMLElement;
    expect(list.hidden).toBe(true);
    const show = stripe.querySelector('button.graph-sweep-show') as HTMLButtonElement;
    expect(show.textContent).toBe('Show');
    click(show);
    expect(list.hidden).toBe(false);
    expect(show.getAttribute('aria-expanded')).toBe('true');
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'dependency cycle: X -> Y wait on each other, none can start Fix: f',
      'Z depends on Y, which is cancelled Fix: g',
    ]);
    click(show);
    expect(list.hidden).toBe(true);
    // No lock: no stripe and no empty element in its place.
    const calm = mountGraph(graphData([])).main as HTMLElement;
    expect(calm.querySelector('.graph-sweep')).toBeNull();
    expect((calm.querySelector('.graph-top') as HTMLElement).firstElementChild?.className).toBe('graph-lead');
  });

  it('Graph: the lead is one line (chain count, first and last id, counts) beside the options; titles in the tooltip', () => {
    const long = 'VERY-LONG-TASK-ID-THAT-GOES-ON-AND-ON-AND-ON-AND-ON-AND-ON-1';
    const data = graphData([]);
    data.columns.queue = [
      { id: 'A', title: 'Alpha', status: 'waiting', depends_on: ['B'], estimate: 30 },
      { id: 'B', title: 'Beta', status: 'waiting', depends_on: [long], estimate: 30 },
      { id: long, title: 'Gamma', status: 'waiting', estimate: 30 },
    ] as any;
    const main = mountGraph(data).main as HTMLElement;
    const lead = main.querySelector('.graph-top > .graph-lead') as HTMLElement;
    expect(lead.querySelector('.graph-lead-text')?.textContent).toBe(`Longest chain: 3 tasks, ${long} → A`);
    expect(lead.textContent).toContain('tasks in chains');
    // The titles are not on the line, only in the tooltip (with the long id in full).
    expect(lead.textContent).not.toContain('Beta');
    expect(lead.title).toContain('Beta (B)');
    expect(lead.title).toContain(`Gamma (${long})`);
    // The option row is the lead's sibling in the same top row, not a row below a full-width paragraph.
    expect(lead.nextElementSibling?.className).toBe('graph-option');
    // A very long line truncates with an ellipsis (board.css), the tooltip holds it all.
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    const rule = /\.graph-lead \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('text-overflow: ellipsis');
    expect(rule).toContain('white-space: nowrap');
    expect(rule).not.toContain('flex-basis: 100%');
  });

  it('Graph: Display and Legend centre their text like the other buttons (fixed height, matching line height)', () => {
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    const rule = /\.graph-fold > summary\.graph-fold-button \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('height: 36px');
    expect(rule).toContain('line-height: 34px');
    expect(rule).toContain('box-sizing: border-box');
  });
});

// =============================================================
// BOARD-SETTINGS-TIPS-1 (owner 19.12): the board pieces that show the setting tooltips and the Settings and Checks
// polish: choice lists as wide as their row, switches that keep their pill shape, the "?" of a base limit without
// badges, the weakened banner that folds to one line, and in Checks the tab lines, the level pills, the category
// colours and the badges that never break inside a word. The functions are cut out of their classic scripts and run
// against this file's jsdom document (no server, no process). The tips themselves (TIPS in lib/settingsRegistry.js)
// are checked in settingsRegistry.test.ts.
// =============================================================
describe('BOARD-SETTINGS-TIPS-1: the Settings and Checks pieces', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
  const QB = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
  const SR = require('../../../../plugin/scripts/orchestrator/lib/secretReads.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  // A checkout with CRLF line ends reads the same.
  const source = (f: string): string => readFileSync(join(CLIENT, 'board', f), 'utf8').replace(/\r\n/g, '\n');

  /** One top-level declaration of a classic script: a function to its closing brace, a const to its first `;`. */
  function decl(src: string, name: string): string {
    const m = new RegExp(`^(?:async )?function ${name}\\(|^const ${name} =`, 'm').exec(src);
    if (!m) throw new Error(`not found: ${name}`);
    const stop = m[0].startsWith('const') ? src.indexOf(';\n', m.index) : src.indexOf('\n}\n', m.index);
    if (stop < 0) throw new Error(`no end: ${name}`);
    return src.slice(m.index, stop + (m[0].startsWith('const') ? 1 : 2));
  }

  /** The named declarations of a board script (and el from core.js), with the given globals, on a clean body. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function pieces(file: string, names: string[], globals: Record<string, unknown> = {}): any {
    document.body.replaceChildren();
    const src = source(file);
    const code = [decl(source('core.js'), 'el'), ...names.map((n) => decl(src, n))].join('\n');
    const factory = new Function(...Object.keys(globals), `'use strict';\n${code}\n;return { ${names.join(', ')} };`);
    return factory(...Object.values(globals));
  }

  type Store = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; reads: number; data: Map<string, string> };
  function makeStore(): Store {
    const data = new Map<string, string>();
    const s: Store = {
      data,
      reads: 0,
      getItem: (k) => {
        s.reads++;
        return data.has(k) ? data.get(k)! : null;
      },
      setItem: (k, v) => void data.set(k, v),
    };
    return s;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const settingsPieces = (store: Store): any =>
    pieces(
      'settings.js',
      [
        'SETTING_TIP_MAX', 'tipOn', 'selectTipText', 'wideSelect', 'pillSwitch', 'mascotShape', 'settingsShape', 'registryControl',
        'WEAKENED_FOLD_KEY', 'weakenedSignature', 'weakenedFolded', 'rememberWeakenedFold', 'weakenedBanner',
      ],
      {
        store,
        $: (id: string) => document.getElementById(id),
        icon: () => document.createElement('span'),
        ownTarget: () => null,
        settingLink: (key: string, text: string) => {
          const a = document.createElement('a');
          a.textContent = text;
          a.dataset.key = key;
          return a;
        },
      },
    );

  describe('Settings: choice lists, switches and their tips (board/settings.js)', () => {
    it('a choice list takes the full width, and a long option text is whole in its tip', () => {
      const S = settingsPieces(makeStore());
      const long = 'Automatically when a batch is ready, after every gate, check and review has passed on the tip';
      const r = { key: 'push.mode', type: 'choice', title: 'Who pushes', options: ['owner', 'threshold'], optionLabels: ['Only when I say push', long], valueText: 'threshold', tip: R.TIPS['push.mode'] };
      const control = S.registryControl(r, 'reg-push-mode', () => {});
      const select = control.querySelector('select');
      expect(select.style.width).toBe('100%');
      expect(['0', '0px']).toContain(select.style.minWidth);
      const tip = select.getAttribute('data-tip');
      expect(tip).toContain(long);
      expect(tip.length).toBeLessThanOrEqual(200);
      // A change shows the new words.
      select.value = 'owner';
      select.dispatchEvent(new Event('change'));
      expect(select.getAttribute('data-tip')).toContain('Only when I say push');
    });

    it('an option text over the tip limit is still whole (the row tip gives way)', () => {
      const S = settingsPieces(makeStore());
      const select = document.createElement('select');
      const o = document.createElement('option');
      o.textContent = 'x'.repeat(190);
      select.append(o);
      S.wideSelect(select, 'A row tip of some length that does not fit with it.');
      expect(select.getAttribute('data-tip')).toBe(`Now: ${'x'.repeat(190)}.`);
    });

    it('a switch, a text field and a choice list of a row carry its tip; no tip, no attribute', () => {
      const S = settingsPieces(makeStore());
      const box = S.registryControl({ key: 'gates.failFast', type: 'onoff', title: 'Fail fast', value: false, tip: 'T1' }, 'a', () => {});
      expect(box.getAttribute('data-tip')).toBe('T1');
      const text = S.registryControl({ key: 'remote', type: 'text', title: 'Remote', value: 'origin', tip: 'T2' }, 'b', () => {});
      expect(text.querySelector('input').getAttribute('data-tip')).toBe('T2');
      const none = S.registryControl({ key: 'x', type: 'onoff', title: 'X', value: true }, 'c', () => {});
      expect(none.hasAttribute('data-tip')).toBe(false);
    });

    it('a switch keeps its pill shape inside a control row (it was a circle in Logo and mascot)', () => {
      const S = settingsPieces(makeStore());
      // The Logo and mascot row as mascotRow draws it: the switch in its label, then the speech choice.
      const section = document.createElement('section');
      section.id = 'setting-mascot';
      const row = document.createElement('div');
      row.className = 'setting-control';
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'switch';
      label.append(input);
      const select = document.createElement('select');
      select.id = 'mascot-speech';
      const opt = document.createElement('option');
      opt.textContent = 'Sometimes';
      select.append(opt);
      row.append(label, select);
      section.append(row);
      const other = document.createElement('input');
      other.type = 'checkbox';
      other.className = 'switch';
      document.body.append(section, other);
      S.settingsShape(document.body);
      for (const sw of [input, other])
        expect([sw.style.width, sw.style.height, sw.style.minHeight, sw.style.alignSelf]).toEqual(['44px', '24px', '24px', 'center']);
      expect(select.style.width).toBe('100%');
      expect(select.style.flex).toMatch(/^1 1 100%/);
      expect(row.style.flexWrap).toBe('wrap');
      expect(select.getAttribute('data-tip')).toContain('Now: Sometimes.');
    });
  });

  describe('Settings: a base limit without badges keeps its "?" help (board/settings.js settingField)', () => {
    // Audit 19.12: the field builder put the "?" only in the badges branch, so the four base limits on Run & Cost
    // (maxConcurrent, dailyBudget, nightRun, nightWindow) drew no toggle and their help and meta line never opened.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fieldPieces = (): any =>
      pieces(
        'settings.js',
        ['SETTING_TIP_MAX', 'tipOn', 'selectTipText', 'wideSelect', 'HELP_NOTE', 'HELP_OFF', 'splitHelp', 'helpToggle', 'limitHead', 'settingField'],
        { helpOpen: new Set(), saveLimit: () => {}, changedLine: () => null, usageTodayText: () => 'used today: 1', SHORT_MAX: 160 },
      );
    const tip = 'Local time, start-end in whole hours.';
    const nightWindow = { name: 'nightWindow', title: 'Night window', type: 'text', val: '23-06', standard: '23-06', explanation: 'When night is. More text here.' };

    it('a row with o.row and no badges has the toggle, its help region and the row tip', () => {
      const F = fieldPieces();
      const field = F.settingField(nightWindow, {}, { row: { key: 'limits.nightWindow', changed: false, tip }, rowId: 'reg-limits-nightWindow' });
      const button = field.querySelector('.registry-help-toggle');
      expect(button, 'a base limit without badges lost its "?"').not.toBeNull();
      expect(button.getAttribute('aria-controls')).toBe('g-nightWindow-more');
      expect(field.querySelector('#g-nightWindow-more .setting-meta')?.textContent).toContain('default: 23-06');
      expect(button.getAttribute('data-tip')).toBe(tip);
      expect(field.querySelector('label').getAttribute('data-tip')).toBe(tip);
      button.click();
      expect(field.querySelector('#g-nightWindow-more').hidden).toBe(false);
    });

    it('with badges it is the same head; an older server field (no o.row) keeps the plain label and its meta line', () => {
      const F = fieldPieces();
      const badges = F.settingField(nightWindow, {}, { row: { key: 'limits.nightWindow', tip }, badges: F.limitHead('x', 'X', null, null, null) });
      expect(badges.querySelector('.registry-head .registry-help-toggle')).not.toBeNull();
      const plain = F.settingField(nightWindow, {}, {});
      expect(plain.querySelector('.registry-help-toggle')).toBeNull();
      expect(plain.firstElementChild.tagName).toBe('LABEL');
      expect(plain.querySelector('.setting-meta')?.textContent).toContain('now: 23-06');
    });
  });

  describe('Settings: the weakened banner folds to one line (board/settings.js)', () => {
    const one = [{ key: 'baseGate.enabled', title: 'Base gate after merge', valueText: 'false' }];
    const two = [...one, { key: 'secretScan.enabled', title: 'Secret scan before push', valueText: 'off' }];

    it('open by default: the heading, the list and an x named Collapse in the head row', () => {
      const S = settingsPieces(makeStore());
      const b = S.weakenedBanner(one);
      expect(b.querySelector('#settings-weakened-title').textContent).toBe('One guard is weaker than the default');
      expect(b.querySelector('ul').hidden).toBe(false);
      const x = b.querySelector('.settings-weakened-close');
      expect(x.getAttribute('aria-label')).toBe('Collapse');
      expect(x.tagName).toBe('BUTTON');
      expect(x.parentElement.className).toBe('settings-weakened-head');
    });

    it('the x folds it to the heading line, remembered; the heading opens it again', () => {
      const S = settingsPieces(makeStore());
      document.body.append(S.weakenedBanner(one));
      document.querySelector<HTMLElement>('.settings-weakened-close')!.click();
      const folded = document.getElementById('settings-weakened')!;
      expect(folded.querySelector('ul')!.hidden).toBe(true);
      expect(folded.className).toBe('settings-weakened'); // the red tone stays
      const open = folded.querySelector<HTMLElement>('.settings-weakened-open')!;
      expect(open.textContent).toBe('One guard is weaker than the default');
      expect(open.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(open);
      expect(S.weakenedBanner(one).querySelector('ul').hidden).toBe(true); // a redraw keeps it folded
      open.click();
      expect(document.getElementById('settings-weakened')!.querySelector('ul')!.hidden).toBe(false);
      expect(S.weakenedFolded(one)).toBe(false);
    });

    it('content that changes while folded opens it again (a new weakened guard, or another value)', () => {
      const S = settingsPieces(makeStore());
      S.rememberWeakenedFold(one, true);
      expect(S.weakenedFolded(one)).toBe(true);
      expect(S.weakenedFolded(two)).toBe(false);
      expect(S.weakenedBanner(two).querySelector('ul').hidden).toBe(false);
      expect(S.weakenedFolded([{ ...one[0], valueText: 'auto' }])).toBe(false);
    });

    it('no banner: the stored state is not read', () => {
      const store = makeStore();
      const S = settingsPieces(store);
      store.data.set(S.WEAKENED_FOLD_KEY, '');
      expect(S.weakenedFolded([])).toBe(false);
      expect(S.weakenedFolded(undefined)).toBe(false);
      expect(store.reads).toBe(0);
    });
  });

  describe('Checks: tab lines, level pills, category colours, badges on one line (board/checks.js)', () => {
    const C = pieces('checks.js', [
      'CHECKS_LEVELS', 'CHECKS_PRIORITY', 'CHECKS_SUBS', 'CHECKS_BADGES', 'checksNoWrap', 'checksBadge', 'checksLevelPill',
      'CHECKS_CATEGORY_COLOR', 'checksCategoryName', 'checksTabAbout',
    ]);

    it('every tab has a plain line of at most 200 characters, shown in its panel and as its tooltip', () => {
      expect(source('checks.js')).toMatch(/'data-tip': x\.about/);
      const missing = C.CHECKS_SUBS.filter((x: { about?: string }) => !x.about?.trim()).map((x: { key: string }) => x.key);
      expect(missing, 'a Checks tab without its explanation').toEqual([]);
      for (const x of C.CHECKS_SUBS) {
        expect(x.about.length, x.key).toBeLessThanOrEqual(200);
        expect(C.checksTabAbout(x).textContent).toBe(x.about);
      }
    });

    it('a tab without its explanation is listed (the check is not empty)', () => {
      const subs = [...C.CHECKS_SUBS, { key: 'new-tab', label: 'New' }];
      expect(subs.filter((x: { about?: string }) => !x.about?.trim()).map((x: { key: string }) => x.key)).toEqual(['new-tab']);
    });

    it('Secret reads says what it counts, the 7 days and the default the code has (log)', () => {
      const about = C.CHECKS_SUBS.find((x: { key: string }) => x.key === 'secrets').about;
      expect(about).toMatch(/\.env/);
      expect(about).toMatch(/environment variables/);
      expect(about).toMatch(/last 7 days/);
      expect(SR.modeOf({})).toBe('log');
      expect(about).toMatch(/Logged by default/);
      expect(about).toMatch(/guards\.secretReads/);
    });

    it('the level is a pill in its tone with its word; an unknown or missing level is neutral, no crash', () => {
      for (const [level, word] of [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]) {
        const p = C.checksLevelPill(level);
        expect(p.className, level).toBe(`checks-pill checks-pill-${level} checks-priority`);
        expect(p.textContent).toBe(word);
        expect(p.style.whiteSpace).toBe('nowrap');
      }
      expect(C.checksLevelPill('urgent').className).toBe('checks-pill checks-pill-off checks-priority');
      expect(C.checksLevelPill('urgent').textContent).toBe('urgent');
      expect(C.checksLevelPill('toString').textContent).toBe('toString');
      expect(C.checksLevelPill(undefined).textContent).toBe('-');
    });

    it('the level tones are the board pills (board.css .checks-pill-high/medium/low: danger, caution, warn)', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
      expect(css).toMatch(/\.checks-pill-high \{\s*background: var\(--color-tone-danger\);/);
      expect(css).toMatch(/\.checks-pill-medium \{\s*background: var\(--color-tone-caution\);/);
      expect(css).toMatch(/\.checks-pill-low \{\s*background: var\(--color-tone-warn\);/);
    });

    /** WCAG contrast of two #rrggbb colours. */
    function contrast(a: string, b: string): number {
      const lum = (hex: string) => {
        const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    }

    it('each category name has its own colour token, bold, readable at 4.5:1 on the card in both modes', () => {
      const values = Object.values(C.CHECKS_CATEGORY_COLOR) as string[];
      const tokens = values.map((v) => /^var\(--color-(category-[a-z-]+)\)$/.exec(v)?.[1] ?? `not a category token: ${v}`);
      expect(new Set(tokens).size).toBe(tokens.length);
      const cats = JSON.parse(readFileSync(join(CLIENT, '..', 'checks-catalog', 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
      expect(cats.filter((k: string) => !(k in C.CHECKS_CATEGORY_COLOR)), 'a built-in category without its colour').toEqual([]);
      for (const mode of ['light', 'dark']) {
        const P = QB.PALETTE[mode];
        for (const t of tokens) {
          const fg = P[t];
          expect(fg, `${mode} ${t}`).toMatch(/^#[0-9a-f]{6}$/i);
          for (const bg of ['surface-container-lowest', 'surface']) expect(contrast(fg, P[bg]), `${mode} ${t} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const n = C.checksCategoryName('security', 'Security');
      expect(n.style.color).toBe('var(--color-category-plum)');
      expect(n.style.fontWeight).toBe('600');
      expect(n.textContent).toBe('Security');
    });

    it('an unknown category keeps the default text colour, still bold, no crash', () => {
      const n = C.checksCategoryName('made-up', 'Made up');
      expect(n.style.color).toBe('');
      expect(n.style.fontWeight).toBe('600');
      expect(C.checksCategoryName('constructor', undefined).style.color).toBe('');
      expect(C.checksCategoryName(undefined, undefined).textContent).toBe('-');
    });

    it('every badge word, the longest included, stays on one line (Active broke before its "e")', () => {
      const words = Object.keys(C.CHECKS_BADGES).map((k) => C.checksBadge(k));
      const longest = words.reduce((a: HTMLElement, b: HTMLElement) => (b.textContent!.length > a.textContent!.length ? b : a));
      expect(longest.textContent).toBe('Needs attention');
      for (const w of words) {
        expect(w.style.whiteSpace, w.textContent).toBe('nowrap');
        expect(w.style.overflowWrap, w.textContent).toBe('normal');
      }
    });
  });
});
