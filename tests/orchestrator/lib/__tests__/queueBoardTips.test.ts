/**
 * @vitest-environment jsdom
 */
// queueBoardTips.test.ts: board pieces drawn alone in jsdom: the tips and the views and settings pieces around them, then
// the Statistics chart cards; last, the whole board on a phone (BOARD-PHONE-1) and with the Learn coach (LRN-1). Each block resets the window first.
//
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
import { existsSync, readFileSync, readdirSync } from 'fs';
import { createRequire } from 'module';
import { join } from 'path';
import { BOARD_SCRIPTS, CLIENT, boardScripts, boardSource, mountBoard, resetBoardWindow } from './boardClient';

// The window as it was before the first block, so no listener, timer or global of the last one is left.
afterAll(() => resetBoardWindow());

describe('Tips and the pieces around them', () => {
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
    resetBoardWindow();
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

    it('BOARD-BUILT-1: the one "?" of the board shows and reads both texts: the board, and how to read a card', () => {
      const button = T.toggletip('board.columns', { label: 'the board and its cards' });
      document.body.append(button);
      button.click();
      vi.advanceTimersByTime(50);
      const popup = document.getElementById(button.getAttribute('aria-controls')!)!;
      for (const text of [popup.textContent, document.getElementById('board-tip-live')!.textContent]) {
        expect(text).toContain('Cards move left to right');
        expect(text).toContain('A card is one task. Its letter is the risk class');
        expect(text).toContain('The badges on a card say what it waits on');
      }
      button.click();
    });

    it('WHY-HINT-1: the "?" of the task panel names the ask command as plain text, and only once it is pressed', () => {
      const ASK = 'To ask how a finished task was done, write /ravenseat:ask <task id> <question> in the chat. It answers from what was stored, and says unknown when that is not enough.';
      const head = document.createElement('div');
      head.append(T.toggletip('panel.task', { label: 'the task panel' }));
      document.body.append(head);
      expect(document.body.innerHTML).not.toContain('ravenseat:ask');
      (head.firstElementChild as HTMLButtonElement).click();
      const popup = head.querySelector('.toggletip')!;
      expect([...popup.querySelectorAll('p')].map((p) => p.textContent)).toEqual([T.HELP_TEXTS['panel.task'].tip, ASK]);
      // "<task id>" is text, not a tag; the help button is still the only one.
      expect(popup.querySelector('task, question')).toBeNull();
      expect(popup.innerHTML).toContain('&lt;task id&gt;');
      expect(popup.querySelectorAll('button')).toHaveLength(typeof (globalThis as any).openHelp === 'function' ? 1 : 0);
      (head.firstElementChild as HTMLButtonElement).click();
      // The skill the text names ships with the plugin.
      expect(existsSync(join(CLIENT, '..', '..', '..', 'skills', 'ask', 'SKILL.md'))).toBe(true);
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

      it('every tab has a plain line of at most 200 characters, shown in its panel and not again as a tooltip', () => {
        expect(source('checks.js')).not.toMatch(/'data-tip'/);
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
});

// ---- The Statistics chart cards (ST-A, queue-board/board/statistics.js graph() and the builders) ----
//   - every chart card has one "?" toggletip next to its title, keyed in HELP_TEXTS with the "what to do" text,
//   - the advice line shows only when the card's own threshold is crossed, never on an empty card (the thresholds
//     themselves, chartCrossed, are pure: queueBoardStatsAxis.test.ts),
//   - a chart with no value above zero draws its empty line instead of axes, and the card hides legend and figure,
//   - chart values are a data-tip (tips.js), never a native SVG <title>,
//   - the money axes say "$".
// helptexts.js, tips.js, core.js's el() and statistics.js run alone here.
describe('The Statistics chart cards', () => {
  const statSource = readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8');
  const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
  const elSource = /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0];

  type Stats = {
    HELP_TEXTS: Record<string, { tip: string; more?: { text?: string; settings?: string[] } }>;
    graph: (title: string, content: Element, explanation: unknown[], o?: Record<string, unknown>) => HTMLElement;
    barGraph: (o: Record<string, unknown>) => Element;
    lineGraph: (o: Record<string, unknown>) => Element;
    horizontalGraph: (o: Record<string, unknown>) => Element;
    axisMoney: (v: number) => string;
    // ST-DATA-1: the cost section and the key figures, for the orchestrator part and the 5-hour line.
    costSectionOf: (d: unknown) => HTMLElement;
    topRow: (d: unknown) => HTMLElement;
    attentionStrip: (d: unknown) => HTMLElement;
    // UX-3: the Open in Settings links.
    SETTING_NAMES: Record<string, string>;
    settingButton: (key: string) => HTMLButtonElement | null;
  };
  let S: Stats;

  beforeAll(() => {
    resetBoardWindow();
    // jsdom has no CSS.escape (the same stand-in as boardClient.ts).
    (window as any).CSS = { escape: (s: unknown) => String(s).replace(/["\\]/g, '\\$&') };
    const src = [
      readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
      readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
      elSource,
      // core.js's store, as the board has it (no saved folds): statSection reads it.
      'const store = { getItem: () => null, setItem: () => {} };',
      // core.js's board state: the document toggle listener reads its view (ST-C's folds fire toggle events here).
      "const t = { view: 'board' };",
      statSource,
    ].join('\n');
    // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
    (0, eval)(
      `${src}\n;globalThis.__stats = { HELP_TEXTS, graph, barGraph, lineGraph, horizontalGraph, axisMoney, costSectionOf, topRow, attentionStrip, SETTING_NAMES, settingButton };`,
    );
    S = (globalThis as any).__stats;
  });

  const days = (values: number[]) =>
    values.map((v, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: v }));
  const costBars = (values: number[]) =>
    S.barGraph({
      rows: days(values),
      series: [{ key: 'usd', css: 's-day' }],
      format: S.axisMoney,
      tipsFor: (r: { day: string; usd: number }) => `${r.day}: ${r.usd}`,
      summary: 'Cost per day',
      empty: 'No cost logged in the last 14 days.',
    });

  // One page of "Earlier decisions" with core.js's own el(); the room around it is in queueBoardDecideRefresh.test.ts. It is
  // here because queueBoardDecideTidy.test.ts is a unit file (no DOM).
  describe('earlierBody (board/decide.js): the rows and the pager', () => {
    const decide = readFileSync(join(CLIENT, 'board', 'decide.js'), 'utf8');
    const fnOf = (src: string, name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0];
    type Row = { id: string; at: string | null; question: string | null; answer: string | null; by: string | null; said: string | null };
    // eslint-disable-next-line no-new-func
    const earlierBody = new Function(
      'document',
      [
        elSource,
        fnOf(statSource, 'guardPageOf'),
        fnOf(decide, 'earlierMatch'),
        /\r?\nconst earlierDate = .*/.exec(decide)![0],
        fnOf(decide, 'earlierBody'),
        'return earlierBody;',
      ].join('\n'),
    )(document) as (rows: Row[], query: string, page: number, go: (p: number) => void) => { page: number; nodes: HTMLElement[] };
    const row = (over: Partial<Row> = {}): Row => ({ id: 'Q-1', at: '2026-12-01T10:00:00Z', question: 'Which vendor?', answer: 'B', by: 'owner', said: null, ...over });
    const draw = (rows: Row[], page = 1, go: (p: number) => void = () => {}) => {
      const box = document.createElement('div');
      box.append(...earlierBody(rows, '', page, go).nodes);
      return box;
    };

    it('the hover text is the owner line, else who answered, else nothing', () => {
      const title = (over: Partial<Row>) => draw([row(over)]).querySelector('li')!.getAttribute('title');
      expect(title({ said: 'yes, B' })).toBe('Owner: yes, B');
      expect(title({})).toBe('By owner');
      expect(title({ by: null })).toBeNull();
    });

    it('an archived question and a row without a date say so', () => {
      const words = [...draw([row({ question: null, at: null })]).querySelectorAll('li span')].map((x) => x.textContent);
      expect(words).toEqual(['?', 'Q-1', '(question archived)', 'Answer: B']);
    });

    it('Previous is off on the first page and turns one page back on the second; one page has no pager', () => {
      const rows = Array.from({ length: 11 }, (_, i) => row({ id: `Q-${i}` }));
      const turned: number[] = [];
      const button = (box: HTMLElement, name: string) => box.querySelector<HTMLButtonElement>(`[data-focus="earlier-${name}"]`)!;
      const first = draw(rows);
      expect([button(first, 'prev').disabled, button(first, 'next').disabled]).toEqual([true, false]);
      const second = draw(rows, 2, (p) => turned.push(p));
      expect([button(second, 'prev').disabled, button(second, 'next').disabled]).toEqual([false, true]);
      button(second, 'prev').click();
      expect(turned).toEqual([1]);
      expect(button(draw(rows.slice(0, 10)), 'prev')).toBeNull();
    });
  });

  describe('graph(): one "?" per card, advice only when crossed', () => {
    it('the title carries one toggletip for the card, and the registry holds its advice', () => {
      const card = S.graph('What do the days cost?', costBars([1, 2]), [['s-day', 'Day']], { help: 'stat.chart.costDays' });
      const buttons = card.querySelectorAll('figcaption button[data-toggletip-id]');
      expect(buttons).toHaveLength(1);
      expect(buttons[0].getAttribute('data-toggletip-id')).toBe('stat.chart.costDays');
      expect(buttons[0].getAttribute('aria-label')).toBe('? About What do the days cost?');
      expect(card.querySelector('figcaption .graph-title')!.textContent).toBe('What do the days cost?');
    });

    it('no advice line while the threshold is not crossed; the reason, the advice and its settings when it is', () => {
      const quiet = S.graph('Cost', costBars([1, 2]), [['s-day', 'Day']], { help: 'stat.chart.costDays', crossed: null });
      expect(quiet.querySelector('.graph-advice')).toBeNull();
      expect(quiet.textContent).not.toContain('Does this look bad?');
      const loud = S.graph('Cost', costBars([1, 9]), [['s-day', 'Day']], {
        help: 'stat.chart.costDays',
        crossed: '1 day over the daily quota.',
      });
      const advice = loud.querySelector('.graph-advice')!;
      expect(advice.textContent).toContain('1 day over the daily quota.');
      expect(advice.textContent).toContain(S.HELP_TEXTS['stat.chart.costDays'].more!.text);
      // UX-3: the buttons carry the name Settings shows, never the raw key.
      expect([...advice.querySelectorAll('.graph-setting')].map((b) => b.textContent)).toEqual([
        'Daily quota (USD)',
        'Night run',
      ]);
    });

    it('an empty chart: its line under the title, no axes, legend, figure or advice', () => {
      const content = costBars([0, 0, 0]);
      expect(content.tagName).toBe('P');
      expect(content.textContent).toBe('No cost logged in the last 14 days.');
      const card = S.graph('Cost', content, [['s-day', 'Day']], {
        help: 'stat.chart.costDays',
        inline: '0 % at night.',
        crossed: 'anything',
      });
      expect(card.querySelector('svg')).toBeNull();
      expect(card.querySelector('.explanation')).toBeNull();
      expect(card.querySelector('.graph-remark')).toBeNull();
      expect(card.querySelector('.graph-advice')).toBeNull();
      expect(card.querySelector('figcaption button[data-toggletip-id]')).not.toBeNull();
    });

    it('the line chart and the horizontal bars are empty without a value above zero too', () => {
      const line = S.lineGraph({
        rows: days([0, 0]).map((r) => ({ ...r, p50: 0, p95: 0 })),
        series: [{ key: 'p50', css: 's-p50' }],
        format: (v: number) => `${v} s`,
        tipsFor: () => '',
        summary: '',
        empty: 'No wait.',
      });
      expect(line.textContent).toBe('No wait.');
      const bars = S.horizontalGraph({
        groups: [{ rows: [{ label: '1 track', parts: [{ val: 0, css: 's-gate' }], text: 'no runs', tips: '' }] }],
        max: 1,
        format: (v: number) => `${v} s`,
        summary: '',
      });
      expect(bars.classList.contains('empty')).toBe(true);
    });

    it('chart values are data-tip, never a native <title>', () => {
      const svg = costBars([1, 2]);
      expect(svg.querySelector('title')).toBeNull();
      expect([...svg.querySelectorAll('g[data-tip]')].map((g) => g.getAttribute('data-tip'))).toEqual([
        '2026-12-01: 1',
        '2026-12-02: 2',
      ]);
      expect(statSource).not.toMatch(/s\('title'/);
    });

    it('the money axis says "$"', () => {
      const labels = [...costBars([1, 20]).querySelectorAll('text')].map((t) => t.textContent);
      expect(labels).toEqual(expect.arrayContaining(['$0', '$10', '$20']));
    });
  });

  describe('the registry holds every chart card', () => {
    it('every help key in statistics.js exists, with a tip and a "what to do" text', () => {
      const keys = [...statSource.matchAll(/help: '(stat\.[A-Za-z.]+)'/g)].map((m) => m[1]);
      // The whole list, so a chart that drops out unnoticed is red here; a new or removed chart changes it on purpose.
      expect([...new Set(keys)].filter((k) => k.startsWith('stat.chart.')).sort()).toEqual(
        ['concurrency', 'context', 'costDays', 'costPerMergedDay', 'costPhases', 'dialogNights', 'gateWait', 'machine', 'queue', 'taskTime', 'tokens'].map((k) => `stat.chart.${k}`),
      );
      for (const key of keys) {
        expect(S.HELP_TEXTS, key).toHaveProperty([key]);
        expect(S.HELP_TEXTS[key].more?.text, key).toBeTruthy();
      }
    });
  });

  // UX-3: every "Open in Settings" link in Statistics (the help texts' more.settings and the advice lines' keys) names a
  // setting the gear really shows: a public registry row (lib/settingsRegistry.js CORE) or one an own section of
  // board/settings.js covers (OWN_PARTS covers). The button says the row's title, never the raw key; a hidden setting has
  // no button at all.
  describe('UX-3: the Open in Settings links lead somewhere', () => {
    const R = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    const settingsSource = readFileSync(join(CLIENT, 'board', 'settings.js'), 'utf8');
    // The own sections' exact keys (covers: (k) => k === '<key>'), the ones a Statistics link may name besides CORE.
    const ownKeys = new Set([...settingsSource.matchAll(/covers: \(k\) => k === '([^']+)'/g)].map((m) => m[1]));
    const shown = (key: string) => R.isPublic(key) || ownKeys.has(key);
    const linked = () => {
      const fromHelp = Object.values(S.HELP_TEXTS).flatMap((e) => e.more?.settings ?? []);
      const fromAdvice = [...statSource.matchAll(/adviceLine\('(?:[^'\\]|\\.)*',\s*\[([^\]]*)\]\)/g)].flatMap((m) =>
        [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]),
      );
      return [...new Set([...fromHelp, ...fromAdvice])];
    };

    it('the own sections were found (the regex still reads settings.js)', () => {
      expect(ownKeys.has('helpers')).toBe(true);
    });

    it('every linked key is a setting Settings shows, with a name, and the name is the row title', () => {
      const keys = linked();
      expect(keys.length).toBeGreaterThanOrEqual(6);
      expect(keys).toEqual(expect.arrayContaining(['helpers', 'gates.quick', 'gates.full']));
      for (const key of keys) {
        expect(shown(key), `${key} is not shown in Settings`).toBe(true);
        expect(S.SETTING_NAMES, key).toHaveProperty([key]);
        expect(S.SETTING_NAMES[key], key).toBe(R.rowFor(key)?.title);
      }
    });

    it('every named setting is shown in Settings, and no name is a raw key', () => {
      for (const [key, name] of Object.entries(S.SETTING_NAMES)) {
        expect(shown(key), key).toBe(true);
        expect(name, key).not.toMatch(/^[A-Za-z]+(\.[A-Za-z0-9]+)+$/);
        expect(name, key).not.toBe(key);
      }
    });

    it('a button shows the name; a hidden setting such as loadGuard.allSlotsFreeMemoryPct gets no button', () => {
      const b = S.settingButton('limits.maxConcurrent')!;
      expect(b.textContent).toBe('Concurrent tracks');
      expect(b.getAttribute('aria-label')).toBe('Open Concurrent tracks in Settings');
      for (const hidden of ['loadGuard.allSlotsFreeMemoryPct', 'maxFixRounds', 'gates.flakyRerun', 'notify.afterMin', 'reviewers']) {
        expect(R.isPublic(hidden), hidden).toBe(false);
        expect(S.settingButton(hidden), hidden).toBeNull();
      }
    });

    it('the toggletip of a chart lists only shown settings, by name', () => {
      const button = S.graph('Machine', costBars([1, 2]), [], { help: 'stat.chart.machine' }).querySelector('button[data-toggletip-id]') as HTMLButtonElement;
      document.body.append(button);
      button.click();
      const popup = document.getElementById(button.getAttribute('aria-controls')!)!;
      expect([...popup.querySelectorAll('.graph-setting')].map((x) => x.textContent)).toEqual(['Concurrent tracks']);
      button.click();
      button.remove();
    });
  });

  // ST-DATA-1: the cost per day chart stacks the orchestrator's own part (s-orchestrator) with its legend entry, left out
  // without bars; the orchestrator note is visible text; "days over the daily quota" counts the bars' total; the 5-hour
  // window line shows in the quota tile and the "no reading" tile, and not without a reading.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const costData = (orchestrator: (number | null)[], orchestratorDays: Record<string, unknown>, dailyBudget: number | null = null) => ({
    windowDays: 14,
    nightWindow: '23-06',
    keyFigures: { dailyBudget },
    costPerDay: orchestrator.map((o, i) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, usd: 3, night: 1, orchestrator: o })),
    orchestratorDays,
  });
  const costCard = (d: any) => S.costSectionOf(d).querySelector('figure.graph') as HTMLElement;
  const legend = (card: HTMLElement) => [...card.querySelectorAll('.explanation li')].map((li) => li.textContent);

  describe('ST-DATA-1: the cost per day chart with the orchestrator part', () => {
    it('a day with orchestrator 2 stacks an s-orchestrator bar, with the "Orchestrator" legend entry', () => {
      const card = costCard(costData([2, null], { state: 'ok', days: 2, note: null }));
      expect(card.querySelectorAll('svg rect.s-orchestrator')).toHaveLength(1);
      // cicd-RV75 (design#2 L2): not the moss of "Review" in the phase chart of the same tab.
      expect(card.querySelector('svg rect.s-review')).toBeNull();
      expect(legend(card)).toContain('Orchestrator');
      expect(card.querySelector('svg')!.getAttribute('aria-label')).toContain('orchestrator $2.00');
    });

    it('no orchestrator reading (empty): no series and no legend entry; the note is visible text', () => {
      const note = 'Orchestrator cost: no session usage logged yet.';
      const card = costCard(costData([null, null], { state: 'empty', days: 0, note }));
      expect(card.querySelector('svg rect.s-orchestrator')).toBeNull();
      expect(legend(card)).not.toContain('Orchestrator');
      expect(card.querySelector('.graph-remark')!.textContent).toBe(`33 % at night. ${note}`);
      expect(card.querySelector('svg')!.getAttribute('aria-label')).toContain(note);
    });

    // cicd-RV75 (design#3 L1, tests#3 L2): a reading that failed draws no orchestrator bars, so no legend entry either;
    // the note says why.
    it('a failed orchestrator reading (error): no bars, no legend entry, the note is visible', () => {
      const note = 'Orchestrator cost: the session log could not be read.';
      const card = costCard(costData([null, null], { state: 'error', days: 0, note }));
      expect(card.querySelector('svg rect.s-orchestrator')).toBeNull();
      expect(legend(card)).not.toContain('Orchestrator');
      expect(card.querySelector('.graph-remark')!.textContent).toContain(note);
    });

    // cicd-RV75 (design#2 L1, gap#2 L1): tasks of a client that reports no token use are left out of the cost figures,
    // and the card says so in one visible line.
    it('the not-measured line shows under the cost per day chart, and nothing without one', () => {
      const line = 'Not measured: 2 task(s) ran in a client that reports no token use (codex 2).';
      const withLine = costCard({ ...costData([2, null], { state: 'ok', days: 2, note: null }), notMeasured: { count: 2, line } });
      expect(withLine.querySelector('.graph-remark')!.textContent).toContain(line);
      expect(withLine.querySelector('svg')!.getAttribute('aria-label')).toContain(line);
      const without = costCard({ ...costData([2, null], { state: 'ok', days: 2, note: null }), notMeasured: { count: 0, line: null } });
      expect(without.querySelector('.graph-remark')!.textContent).toBe('33 % at night.');
    });

    it('too few days: the note shows next to the night share, not only in the aria-label', () => {
      const note = 'Orchestrator cost: measured on 1 day(s) only.';
      const card = costCard(costData([2, null], { state: 'too-few', days: 1, note }));
      expect(card.querySelector('.graph-remark')!.textContent).toContain(note);
      expect(legend(card)).toContain('Orchestrator');
    });

    it('"days over the daily quota" counts the bars: subagents 3 + orchestrator 2 is over a quota of 4', () => {
      const card = costCard(costData([2, null], { state: 'ok', days: 2, note: null }, 4));
      expect(card.querySelector('.graph-advice')!.textContent).toContain('1 day over the daily quota.');
    });

    // example-RV37: the chart of cost per merged task per day (BOARD-COST-PER-MERGE-DAY-1), drawn.
    it('cost per merged task per day comes right after it: a bar on a merge day, "no merge" on a day with only cost', () => {
      const d = {
        ...costData([null, null, null], { state: 'ok', days: 2, note: null }),
        costPerMergedDay: [
          { day: '2026-12-01', cost: 6, merged: 2, perTask: 3, noMerge: false },
          { day: '2026-12-02', cost: 4, merged: 0, perTask: null, noMerge: true },
          { day: '2026-12-03', cost: 0, merged: 0, perTask: null, noMerge: false },
        ],
      };
      const figures = [...S.costSectionOf(d).querySelectorAll('figure.graph')] as HTMLElement[];
      expect(figures.slice(0, 2).map((f) => f.getAttribute('data-help'))).toEqual(['stat.chart.costDays', 'stat.chart.costPerMergedDay']);
      const card = figures[1];
      expect(card.querySelectorAll('svg rect.s-day')).toHaveLength(1);
      expect([...card.querySelectorAll('svg text')].filter((x) => x.textContent === 'no merge')).toHaveLength(1);
      const tips = [...card.querySelectorAll('[data-tip]')].map((x) => x.getAttribute('data-tip')!);
      expect(tips.some((x) => x.endsWith('$3.00 per merged task (cost $6.00, 2 merged)'))).toBe(true);
      expect(tips.some((x) => x.endsWith(': no merge (cost $4.00)'))).toBe(true);
      expect(tips.some((x) => x.endsWith(': no cost, no merge'))).toBe(true);
      expect(card.querySelector('.graph-remark')!.textContent).toBe('1 day with cost and no merge.');
    });
  });

  // ST-B: the tile is "Quota" (5h % and 7d % with the pace); with no reading at all it becomes "Focus done by".
  describe('ST-DATA-1 / ST-B: the 5-hour window in the quota tile', () => {
    const tiles = (top: Record<string, unknown>, keyFigures: Record<string, unknown> = {}) =>
      [...S.topRow({ keyFigures, windowDays: 14, sections: { top } }).querySelectorAll('.tile')].map((t) => t.textContent ?? '');
    const quotaTile = (all: string[]) => all[4];
    const five = { state: 'ok', used_pct: 42, line: '5-hour window 42 %' };

    it('shows next to the weekly quota, with the pace', () => {
      const t = quotaTile(tiles({ quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false }, fiveHour: five }));
      expect(t.startsWith('Quota')).toBe(true);
      expect(t).toContain('42 % 5h · 30 % 7d');
      expect(t).toContain('pace 75 %');
    });

    it('shows alone when there is no 7-day reading', () => {
      const t = quotaTile(tiles({ quota: null, fiveHour: five }));
      expect(t).toContain('42 % 5h');
      expect(t).toContain('no 7-day reading yet');
    });

    it('no reading at all: the tile becomes Focus done by, without a 5h figure', () => {
      const t = quotaTile(tiles({ quota: null, fiveHour: { state: 'empty', line: null } }));
      expect(t).toContain('done by');
      expect(t).not.toContain('5h');
    });

    // cicd-RV75 (ST-DATA-1 tests#3 L1): the old "Usage today" branch with withFive(null) is now quotaTile; a 7-day reading
    // with no 5-hour reading (null, or a failed one) shows the 7-day figure alone, with no 5h part.
    it('a 7-day reading with fiveHour null or failed: the weekly figure alone, no 5h part', () => {
      const quota = { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false };
      // A failed reading that still carries a number (review KS-S53 tests#3 L1): only state 'ok' shows the 5h part.
      for (const fiveHour of [null, { state: 'error', used_pct: null, line: null }, { state: 'error', used_pct: 42, line: null }]) {
        const t = quotaTile(tiles({ quota, fiveHour }));
        expect(t.startsWith('Quota')).toBe(true);
        expect(t).toContain('30 % 7d');
        expect(t).not.toContain('5h');
      }
    });
  });

  // =============================================================
  // ST-C: the Statistics tab's layers 2 and 3 in the DOM (here, not in a file of its own, so the E2E file count holds;
  // the pure parts are in the unit file queueBoardStatsUnit.test.ts):
  //   - below the tiles four sub-tabs form a keyboard-usable tablist, Cost and tokens first; the chosen tab survives a
  //     redraw (it is kept in the store), and a Needs attention link opens its tab,
  //   - every deep-dive block is a closed fold, and no figure name shows twice on the page,
  //   - a zero-denominator row is hidden and a rate over fewer than 5 says too few,
  //   - the empty and error states.
  // Its own evaluation: a store that keeps values, the board state t, and a11y.js as window.QueueA11y.
  // =============================================================
  describe('ST-C: the four sub-tabs, their folds and figures', () => {
    const saved = new Map<string, string>();
    let T: Record<string, any>;

    beforeAll(() => {
      (window as any).QueueA11y = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/queue-board/a11y.js');
      (globalThis as any).__stcStore = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) };
      const src = [
        readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
        readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
        elSource,
        'const store = globalThis.__stcStore;',
        "const t = { view: 'statistics', stat: { data: null, version: 'v1', error: null } };",
        // core.js's main (STATS-INSTANT-1: drawStatistics draws into it).
        "const main = document.createElement('main');",
        statSource,
      ].join('\n');
      (0, eval)(
        `${src}\n;globalThis.__stcTabs = { HELP_TEXTS, statTabList, topRow, openStatTab, chooseStatTab, refocusTab, qualitySectionOf, machineSectionOf, efficiencySectionOf, waitsBlock, deliveryCard, stepsTable, stopsCard, drawStatistics, attentionStrip, statFocusLine, costSectionOf, flowSectionOf, autonomyCard, canRunCell, fixesLinked, stageName, reviewerChart, t, main };`,
      );
      T =(globalThis as any).__stcTabs;
    });

    beforeEach(() => {
      saved.clear();
      document.body.innerHTML = '';
    });

    const items = ['costAllIn', 'costDirect', 'firstPass', 'rightFirstTime', 'leadTime', 'overhead', 'interventions', 'reviewerHit', 'split', 'unlinked'];
    const LABELS: Record<string, string> = {
      costAllIn: 'Cost per accepted task, all in',
      costDirect: 'Cost per accepted task, direct (median)',
      firstPass: 'First-pass acceptance',
      rightFirstTime: 'Right first time',
      leadTime: 'Lead time',
      overhead: 'Orchestration overhead',
      interventions: 'Owner interventions per task',
      reviewerHit: 'Reviewer hit rate',
      split: 'Build / review / fix',
      unlinked: 'Unlinked cost',
    };

    /** A full data set: every tab has its cards and every fold has something in it. */
    const data = (over: Record<string, any> = {}): any => ({
      windowDays: 14,
      nightWindow: '23-06',
      keyFigures: {
        dailyBudget: null,
        inOut: { in: 1.5, out: 2, net: -0.5 },
        cycleMedian: 17,
        cycleCount: 12,
        accuracy: 0.92,
        costPerMerged: { source: 'time-log', parts: { merged: 10, cancelled: 1, open: 2, unattributed: 3 } },
      },
      costPerDay: [
        { day: '2026-12-01', usd: 3, night: 1, orchestrator: 1 },
        { day: '2026-12-02', usd: 2, night: 0, orchestrator: null },
      ],
      orchestratorDays: { state: 'ok', days: 2, note: null },
      donePerDay: [
        { day: '2026-12-01', K: 1, D: 0, 'D+': 0, U: 0, sum: 1 },
        { day: '2026-12-02', K: 0, D: 1, 'D+': 0, U: 0, sum: 1 },
      ],
      inOutPerDay: [{ in: 1 }, { in: 2 }],
      perClass: [{ class: 'K', count: 3, work: { median: 10 }, review: { median: 5 }, estimateAverage: 20 }],
      excluded: { class: 0 },
      blockers: [{ code: 'WAIT', count: 2, open: 1, ms: 600_000 }],
      guards: { byTrack: [{ track: 'A', deny: 1, ask: 0, rules: ['r1'] }], overrides: [] },
      prompts: { days: 14, prompts: 0, work_hours: 3 },
      dialogNights: { perNight: [{ night: '2026-12-01', minutes: 0, waits: 0, alerted: 0 }], waits: 0, minutes: 0, alerted: 0, nightWindow: '23-06' },
      metrics: {
        agents: 3,
        perModel: [{ model: 'claude-new', family: 'opus-5-5', known: false, usd: 4, turns: 10, share: 100 }],
        tools: [{ name: 'Bash', calls: 10, errors: 2, errorRate: 20 }],
        apiErrors: { rate_limit: 1, overloaded: 0, other: 0 },
        killed: 1,
        time: { rowsWithActive: 0 },
      },
      stuckWeeks: { '2026-W49': { delivered: 2 } },
      flow: {
        rightFirstTime: { rate_pct: 80, right: 8, merged: 10, defects_per_10: 1, defects: 1, interventions_per_10: 2, interventions: 2, interventions_known: 10, reasons: { fix_round: 2 }, byClass: [{ class: 'K', merged: 10, right: 8, fix_rounds: 3 }] },
        firstPass: { rate_pct: 70, first_pass: 7, merged: 10 },
        fixRounds: { per_task: 0.3, started: 3, continuations: 0 },
        mergeConflicts: { per_week: 1, count: 1, files: 2 },
        baseGate: { red: 1, verdicts: 6, red_tips: 1 },
        triage: {},
        pushes: { per_week: 1, count: 2, tasks_per_push: 5 },
        autonomy: {
          verified: 8,
          verified_per_intervention: 4,
          longest_stretch_h: 6,
          corrected: { without_owner: 3, total: 4, fix_rounds: { without_owner: 2, total: 3 }, done_when: { without_owner: 1, total: 1 }, base_fix: { without_owner: 0, total: 0 } },
        },
        reviewers: { rows: [{ type: 'security', runs: 6, with_findings: 2, fixes: 1, dismissed: 0 }, { type: 'idle', runs: 0, with_findings: 0, fixes: 0, dismissed: 0 }], attributed: 1, fix_rounds: 3, hints: [] },
        gatesTwice: { merges: 4, ran_again: 1, text: 'One merge ran its gates again.', meaning: '' },
      },
      forecast: null,
      sections: {
        top: {
          costAllIn: { merged: 10, usd: 11.82, total_usd: 118.2, direct_median: 7.5, share_pct: 20, warn: false, warn_pct: 35, previous: 13 },
          waiting: { open: 2, oldest_min: 90, median: 30, warn: false, oldest_warn: false, oldest_warn_min: 1440 },
          quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 75, warn: false },
          fiveHour: { state: 'ok', used_pct: 42 },
          growing: false,
        },
        cost: {
          phases: [{ class: 'K', tasks: 2, build: 1, review: 0.5, fix: 0.2 }],
          fixShare: 12,
          tokenMix: [{ day: '2026-12-01', input: 1, output: 1, cache_read: 0.2, cache_write: 0.3 }],
          cacheWriteShare: 12,
          cacheExpiry: [{ day: '2026-12-01', count: 2, usd: 0.5 }],
          context: { points: [{ track: 'A', end: 100_000 }], cap: 300_000, near: 0, source: 'default', compactions: 1 },
          expensive: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((id, i) => ({ id, class: 'K', usd: 10 - i, fix_rounds: 0, context_max: 0 })),
        },
        quality: {
          findings: { sources: [{ source: 'review', H: 1, M: 0, L: 2 }], deferred: 2, deferredFixed: 1 },
          gates: {
            runs: 9,
            commands: [
              { command: 'npm test', runs: 6, red: 1, flaky: 0, p50: 10, p95: 20 },
              { command: 'npm run lint', runs: 3, red: 0, flaky: 0, p50: 4, p95: 5 },
              { command: 'npm run never', runs: 0, red: 0, flaky: 0, p50: null, p95: null },
            ],
            neverRed: [],
            minRuns: 10,
          },
        },
        machine: {
          load: [{ day: '2026-12-01', rows: 2, limited: 1, stopped: 0, min_free: 30 }],
          gateWait: [{ day: '2026-12-01', p50: 1, p95: 3, n: 4 }],
          waitAll: { p50: 1, p95: 3, n: 4 },
          gateAll: { p50: 30 },
          byConcurrency: [
            { tracks: '1', n: 3, p50: 20 },
            { tracks: '2', n: 6, p50: 30 },
          ],
          lowestGateFree: 25,
        },
        settings: {},
        efficiency: { days: 28, items: items.map((k) => ({ key: k, label: LABELS[k], text: `p50 ${k}`, help: 'how' })) },
        plans: {
          rows: [{ id: 'P1', size: 'M', estimate_tasks: 2, tasks: 2, fix_rounds: 0, estimate_min: 60, measured_min: 50, usd: 3, question: false }],
          accuracy: [],
          total: 1,
        },
      },
      ...over,
    });

    /** The four tab panels, in tab order. */
    const lowerPanels = (d: unknown) => [T.costSectionOf(d), T.flowSectionOf(d), T.qualitySectionOf(d), T.machineSectionOf(d)].filter(Boolean);
    /** The page as drawStatistics puts it together: tiles, the tablist, the four panels. */
    const page = (d = data()) => {
      const root = document.createElement('main');
      root.append(T.topRow(d), T.statTabList(), ...lowerPanels(d));
      document.body.append(root);
      return root;
    };
    const tabs = (root: Element) => [...root.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    const panels = (root: Element) => [...root.querySelectorAll('[role="tabpanel"]')] as HTMLElement[];
    const shown = (root: Element) => panels(root).filter((p) => !p.hidden).map((p) => p.getAttribute('data-tab'));
    const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

    describe('the tablist below the tiles', () => {
      it('right after the tiles, Cost and tokens first and chosen, each tab controlling its panel', () => {
        const root = page();
        const list = root.querySelector('[role="tablist"]')!;
        expect(list.previousElementSibling!.classList.contains('keyFigures')).toBe(true);
        expect(tabs(root).map((b) => b.textContent)).toEqual(['Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health']);
        expect(tabs(root).map((b) => b.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
        expect(tabs(root).map((b) => b.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
        for (const b of tabs(root)) {
          const p = document.getElementById(b.getAttribute('aria-controls')!)!;
          expect(p.getAttribute('role')).toBe('tabpanel');
          expect(p.getAttribute('aria-labelledby')).toBe(b.id);
        }
        expect(shown(root)).toEqual(['cost']);
      });

      it('Left/Right (wrapping), Home and End move the focus; they do not select', () => {
        const root = page();
        const [cost, flow, quality, machine] = tabs(root);
        cost.focus();
        key(cost, 'ArrowRight');
        expect(document.activeElement).toBe(flow);
        key(flow, 'End');
        expect(document.activeElement).toBe(machine);
        key(machine, 'ArrowRight');
        expect(document.activeElement).toBe(cost);
        key(cost, 'ArrowLeft');
        expect(document.activeElement).toBe(machine);
        key(machine, 'Home');
        expect(document.activeElement).toBe(cost);
        key(cost, 'ArrowRight');
        key(flow, 'ArrowRight');
        expect(document.activeElement).toBe(quality);
        expect(shown(root)).toEqual(['cost']);
      });

      it('Enter or Space (the button click) selects: the panel shows, the tab is selected and focused, the choice is saved', () => {
        const root = page();
        tabs(root)[2].click();
        expect(shown(root)).toEqual(['quality']);
        expect(tabs(root).map((b) => b.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false']);
        expect(tabs(root).map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '0', '-1']);
        expect(document.activeElement).toBe(tabs(root)[2]);
        expect(saved.get('queue-board-stat-tab')).toBe('quality');
      });

      it('the chosen tab survives a refresh (the page is built again); a bad saved value falls back to Cost and tokens', () => {
        page();
        T.chooseStatTab('machine', document.querySelector('.stat-tabs'));
        document.body.innerHTML = '';
        const again = page();
        expect(shown(again)).toEqual(['machine']);
        expect(tabs(again)[3].getAttribute('aria-selected')).toBe('true');
        saved.set('queue-board-stat-tab', 'efficiency');
        document.body.innerHTML = '';
        expect(shown(page())).toEqual(['cost']);
      });
    });

    describe('closed deep-dive folds, no figure twice', () => {
      it('each tab ends in its closed folds; every fold on the page is closed when it loads', () => {
        const root = page();
        const folds = (tab: string) =>
          [...root.querySelectorAll(`[data-tab="${tab}"].stat-panel > details.stat-deep`)].map((f) => f.querySelector('summary')!.textContent);
        expect(folds('cost')).toEqual(['Most expensive tasks', 'Context cap and compactions', 'Cost detail 28d']);
        expect(folds('flow')).toEqual(['Did the plans hold?']);
        expect(folds('quality')).toEqual([]);
        expect(folds('machine')).toEqual(['Tool errors, API errors and the per-turn watchdog', 'Stuck sweep fixes per week, last 8 weeks']);
        const all = [...root.querySelectorAll('details')] as HTMLDetailsElement[];
        expect(all.length).toBeGreaterThan(6);
        expect(all.filter((f) => f.open)).toEqual([]);
        // The top 5 only.
        expect(root.querySelectorAll('#stat-section-expensive tbody tr')).toHaveLength(5);
      });

      it('no card, fold, tile or figure name shows twice across the four tabs', () => {
        const root = page();
        const first = (n: Element) => (n.firstChild?.textContent ?? '').trim();
        const names = [
          ...[...root.querySelectorAll('.tile-name, .graph-title')].map((n) => n.textContent!.trim()),
          ...[...root.querySelectorAll('.stat-card-title, details.stat-deep > summary')].map(first),
          ...[...root.querySelectorAll('.eff-row th')].map(first),
        ].filter(Boolean);
        expect(names.length).toBeGreaterThan(25);
        expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
        const text = root.textContent ?? '';
        // A tile's figure is never a row lower down; the build/review/fix split, your edits and the reviewer hit rate are
        // cards, so Cost detail keeps lead time, overhead and the unlinked cost only.
        for (const gone of ['First pass', 'First-pass acceptance', 'Cost per accepted task', 'Owner interventions per task', 'Reviewer hit rate', 'Build / review / fix', 'Inflow', 'batch queue'])
          expect(text, gone).not.toContain(gone);
        // The tile, and the column header of the per-class table (STATS-QA-UI-1), which is no figure for all classes.
        expect(text.split('Right first time')).toHaveLength(3);
        // Unlinked cost: one figure row (Cost detail); its advice line names it once more, which is no figure.
        expect(text.split('Unlinked cost')).toHaveLength(3);
        expect(root.querySelectorAll('.eff-unlinked')).toHaveLength(1);
        // The page window (14 days here) titles the card, never a fixed 7 days (ST-C-WINDOW-1).
        expect(text.split('Guard decisions last 14 days')).toHaveLength(2);
        expect(text).not.toContain('Guard decisions last 7 days');
        expect(text.split('2 cache expiries')).toHaveLength(2);
        expect([...root.querySelectorAll('.eff-row')].map((r) => r.getAttribute('data-key'))).toEqual(['leadTime', 'overhead', 'unlinked']);
      });

      it('ST-C-WINDOW-1: a 28-day page titles Blockers and Guard decisions in the Flow tab with 28 days', () => {
        const flow = page(data({ windowDays: 28 })).querySelector('[data-tab="flow"].stat-panel')!.textContent ?? '';
        expect(flow).toContain('Blockers last 28 days');
        expect(flow).toContain('Guard decisions last 28 days');
        expect(flow).not.toContain('Blockers last 14 days');
        expect(flow).not.toContain('Guard decisions last 14 days');
      });

      it('plain words: no "(s)", no p50 or p95 in the tables and lines, the model is priced as the data says', () => {
        const text = page().textContent ?? '';
        expect(text).not.toMatch(/\(s\)|\(es\)/);
        expect(text).not.toMatch(/\bp(50|95)\b/);
        expect(text).toContain('Median 17 min over 12 tasks · 8 % under estimate');
        expect(text).toContain('claude-new (priced as opus-5-5)');
        expect(text).toContain('The per-turn watchdog stopped 1 agent.');
      });
    });

    describe('zero rows hidden, too few under 5', () => {
      it('no check on main says no checks, never 0; a rate over fewer than 5 says too few', () => {
        const f = data().flow;
        const card = T.deliveryCard({ ...f, firstPass: { ...f.firstPass, merged: 3 }, baseGate: { red: 0, verdicts: 0, red_tips: 0 } });
        const rows = [...card.querySelectorAll('.tile')].map((r: Element) => [...r.children].map((c) => c.textContent));
        expect(rows.find((r) => r[0] === 'Main red after merge')![1]).toBe('no checks');
        expect(rows.find((r) => r[0] === 'Fix rounds per task')![1]).toBe('too few');
        expect(rows.find((r) => r[0] === 'Fix rounds per task')![2]).toBe('3 so far, a rate needs 5');
      });

      it('a check command under 5 runs, a reviewer and a command with no run, and a track count under 5 runs', () => {
        const root = page();
        const gate = [...root.querySelectorAll('[aria-labelledby="gates-stat-title"] tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
        expect(gate).toEqual([
          ['npm test', '6', '1', '0', '10 s', '20 s', '-', ''],
          ['npm run lint', '3', '0', '0', 'too few', 'too few', '-', ''],
        ]);
        expect(root.querySelector('[aria-labelledby="findings-stat-title"]')!.textContent).not.toContain('idle');
        expect(root.querySelector('[data-help="stat.chart.concurrency"]')!.textContent).toContain('too few');
      });
    });

    describe('empty and error states', () => {
      it('both waits zero: one green line; a prompt or a night wait: its card', () => {
        expect(T.waitsBlock(data()).textContent).toBe('No permission prompts in the main session and no dialog waits at night in the last 14 days.');
        const busy = T.waitsBlock(data({ prompts: { days: 14, prompts: 4, work_hours: 2, per_hour: 2 } }));
        expect(busy.querySelector('.prompt-stat')).not.toBeNull();
        expect(busy.querySelector('.stat-ok')!.textContent).toContain('No dialog waited');
      });

      it('no figures: the quality and machine tabs say so; the cost detail says why it is missing', () => {
        const bare = { windowDays: 14 };
        expect(T.qualitySectionOf(bare).textContent).toContain('No flow figures, findings or gate runs yet.');
        expect(T.machineSectionOf(bare).textContent).toContain('No machine readings in the window yet.');
        // Still loading: a status without aria-busy, which can silence a screen reader (as lazyPending).
        const loading = T.efficiencySectionOf(null);
        expect(loading.querySelector('[role="status"]')!.textContent).toBe('Fetching the cost detail …');
        expect(loading.outerHTML).not.toContain('aria-busy');
        expect(T.efficiencySectionOf(null, 'boom').textContent).toContain('Could not build the cost detail: boom');
        expect(T.efficiencySectionOf({ sections: { efficiency: { error: 'x' } } }).textContent).toContain('Could not build the cost detail: x');
        expect(T.efficiencySectionOf({ sections: { efficiency: { empty: true, days: 28 } } }).textContent).toContain('No task accepted');
      });

      it('every card "?" names a help text that exists', () => {
        const keys = [...statSource.matchAll(/'(stat\.(?:card|qa)\.[A-Za-z]+)'/g)].map((m) => m[1]);
        // Both ways: a key without a text, and a text no card uses any more.
        const texts = Object.keys(T.HELP_TEXTS).filter((k) => /^stat\.(card|qa)\./.test(k));
        expect([...new Set(keys)].sort()).toEqual(texts.sort());
      });
    });

    // ST-INSIGHT-AUTONOMY: the two tables through the real metricsTableOf and el() (queueBoardStatsUnit.test.ts
    // checks the content with a stub el), so aria-labelledby is read on the DOM and names the h5 above the table.
    describe('autonomy tables', () => {
      it('each table carries aria-labelledby, and the id names the heading with the table title', () => {
        const box = document.createElement('div');
        document.body.append(box);
        box.append(
          ...T.stepsTable({ state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] }),
          T.stopsCard({ state: 'ok', min: 5, rows: [{ category: 'dependency', title: 'New libraries', answered: 10, followed: 9, pct: 90, median_answer_min: 30 }] }, 14),
        );
        const tables = [...box.querySelectorAll('table')];
        expect(tables.map((x) => x.getAttribute('aria-labelledby'))).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
        const titles = ['Automatic steps', 'Where does it stop on you?'];
        tables.forEach((x, i) => {
          const h = document.getElementById(x.getAttribute('aria-labelledby')!);
          expect(h?.tagName).toMatch(/^H[45]$/);
          expect(h!.textContent).toContain(titles[i]);
        });
        // STATS-QA-UI-1: a header with a help text is a term that takes focus, so the tip is there for the keyboard too.
        const term = [...box.querySelectorAll('th .stat-term')].find((x) => x.textContent === 'Can run without you')!;
        expect(term.getAttribute('tabindex')).toBe('0');
        expect(T.HELP_TEXTS).toHaveProperty([term.getAttribute('data-tip-id')!]);
        expect(tables[1].querySelector('tbody tr')!.lastElementChild!.textContent).toBe('yes');
      });
    });

    // example-RV37: the small cases of the "runs without you" and fault views.
    describe('the edges of the QA views', () => {
      const KEPT = { text: 'kept manual', tipId: 'stat.qa.keptManual' };
      it('a category that is hard to undo is kept manual, and each one is a key of the question catalog', () => {
        const keys = JSON.parse(readFileSync(join(CLIENT, '..', 'ask-catalog', 'categories.json'), 'utf8')).map((c: { key: string }) => c.key);
        const all = { answered: 10, followed: 10 };
        const kept = keys.filter((category: string) => typeof T.canRunCell({ ...all, category }) === 'object');
        expect(kept.sort()).toEqual(['database', 'delete', 'legal', 'security']);
        for (const k of kept) expect(T.canRunCell({ ...all, category: k })).toEqual(KEPT);
        // No category at all may be any of them.
        expect(T.canRunCell(all)).toEqual(KEPT);
        expect(T.canRunCell({ ...all, category: null })).toEqual(KEPT);
      });

      it('nothing fixed yet (a new project): no "Fixed without you" row', () => {
        const names = (total: number) => {
          const part = { without_owner: total, total };
          const card = T.autonomyCard({ autonomy: { longest_stretch_h: 2, corrected: { ...part, fix_rounds: part, done_when: part, base_fix: part } } });
          return card.textContent.includes('Fixed without you');
        };
        expect(names(3)).toBe(true);
        expect(names(0)).toBe(false);
      });

      it('a reviewer is stamped "no fix" from exactly 10 runs', () => {
        const words = (runs: number) => T.reviewerChart([{ type: 'reviewer-gap', runs, with_findings: 0, fixes: 0, dismissed: 0 }]).textContent;
        expect(words(10)).toContain('10 runs (no fix in 10 runs)');
        expect(words(9)).not.toContain('no fix in');
      });

      it('a stage it does not know keeps its own name, a name every object has too', () => {
        expect(T.stageName('ci').label).toBe('CI');
        for (const s of ['new-stage', 'constructor']) expect(T.stageName(s)).toEqual({ label: s, tip: null });
      });

      it('without the flow figures the linked fix rounds are read from the findings', () => {
        const q = { catches: { numbers: { attribution: { fix_rounds: 8, attributed: 2 } } } };
        expect(T.fixesLinked(q, null)).toEqual({ n: 2, of: 8, ok: true });
        expect(T.fixesLinked(q, { reviewers: { review_rounds: 9, attributed: 2 } })).toEqual({ n: 2, of: 9, ok: false });
        expect(T.fixesLinked(null, null)).toEqual({ n: 0, of: 0, ok: false });
      });
    });

    // Review fix round 1 (M1, M2): the state that lives through the poll redraw (the page is built again every refresh).
    describe('through a redraw', () => {
      it('a focused tab gets the focus back after the rebuild (refocusTab)', () => {
        const root = page();
        tabs(root)[1].focus();
        expect(document.activeElement).toBe(tabs(root)[1]);
        document.body.innerHTML = '';
        expect(document.activeElement).toBe(document.body);
        const again = page();
        T.refocusTab(again);
        expect(document.activeElement).toBe(tabs(again)[1]);
      });

      it('a name with a quote, a bracket or a backslash is still found (WEEKEND-LOW-2)', () => {
        const name = 'a"]b\\c';
        const root = document.createElement('div');
        root.innerHTML = '<div class="stat-tabs"><button type="button">x</button></div>';
        const button = root.querySelector('button')!;
        button.setAttribute('data-tab', name);
        document.body.append(root);
        const fn = /\r?\nfunction refocusTab\([\s\S]*?\r?\n}\r?\n/.exec(statSource)![0];
        // eslint-disable-next-line no-new-func
        new Function('statFocusTab', `${fn}\nreturn refocusTab;`)(name)(root);
        expect(document.activeElement).toBe(button);
      });

      // The other CSS.escape sites a name reaches through a variable. guardTable and rolesModelsCard only look up the
      // fixed words in their own source (prev, next, role, model, effort), so no other name can get there.
      it('choosing a tab and refocusing the window picker also find a name with a quote, a bracket or a backslash', () => {
        const name = 'a"]b\\c';
        const fnText = (fn: string) => new RegExp(`\\r?\\nfunction ${fn}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(statSource)![0];
        const root = document.createElement('div');
        root.innerHTML =
          '<div class="stat-tabs"><button type="button" role="tab">x</button></div><div class="stat-panel" hidden></div><div class="stat-window"><button type="button">7d</button></div>';
        const [tab, days] = [...root.querySelectorAll('button')];
        const panel = root.querySelector('.stat-panel') as HTMLElement;
        tab.setAttribute('data-tab', name);
        panel.setAttribute('data-tab', name);
        days.setAttribute('data-days', name);
        document.body.append(root);

        const fitted: unknown[] = [];
        // eslint-disable-next-line no-new-func
        new Function('STAT_TABS', 'STAT_TAB_KEY', 'keptInStore', 'fitCharts', 'statTabMem', `${fnText('chooseStatTab')}\nreturn chooseStatTab;`)(
          [{ key: name }], 'k', () => true, (p: unknown) => fitted.push(p), null,
        )(name, tab);
        expect(document.activeElement).toBe(tab);
        expect(fitted).toEqual([panel]);
        expect(panel.hidden).toBe(false);

        tab.blur();
        // eslint-disable-next-line no-new-func
        new Function('STAT_TABS', 'statFocusDays', `${fnText('refocusWindow')}\nreturn refocusWindow;`)([], name)(root);
        expect(document.activeElement).toBe(days);
      });

      it('focus moved on to something else (a blur with a relatedTarget) is not pulled back to the tab', () => {
        const root = page();
        const other = document.createElement('button');
        document.body.append(other);
        tabs(root)[2].focus();
        other.focus();
        expect(document.activeElement).toBe(other);
        document.body.innerHTML = '';
        const again = page();
        T.refocusTab(again);
        expect(document.activeElement).toBe(document.body);
      });

      it('a fold opened by hand stays open over a redraw; closed again, it is closed after the next one', () => {
        const fold = () => document.getElementById('stat-section-context') as HTMLDetailsElement;
        page();
        expect(fold().open).toBe(false);
        fold().open = true;
        fold().dispatchEvent(new Event('toggle'));
        document.body.innerHTML = '';
        page();
        expect(fold().open).toBe(true);
        fold().open = false;
        fold().dispatchEvent(new Event('toggle'));
        document.body.innerHTML = '';
        page();
        expect(fold().open).toBe(false);
      });
    });

    // STATS-INSTANT-1: the frame before any data, each part filled as it arrives, and a panel from its part the same as
    // from the whole answer (the parts are cut by data/statistics.mjs statPart).
    describe('STATS-INSTANT-1: the frame first, then the parts', () => {
      let statPart: (data: unknown, name: string) => any;
      beforeAll(async () => {
        ({ statPart } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs'));
      });
      const draw = (stat: Record<string, unknown>) => {
        T.t.stat = { data: null, version: null, error: null, ...stat };
        T.main.textContent = '';
        T.drawStatistics();
        return T.main as HTMLElement;
      };
      const panel = (root: Element, tab: string) => root.querySelector(`[role="tabpanel"][data-tab="${tab}"]`) as HTMLElement;
      const part = (name: string, d = data()) => ({ days: 14, version: `${name}-v`, data: statPart(d, name), updating: false });

      it('before the first answer: the header, the window choice, the tabs, five tile frames and a skeleton per panel', () => {
        const root = draw({});
        expect(root.querySelector('h2')!.textContent).toBe('Statistics');
        expect(root.querySelectorAll('.stat-window button')).toHaveLength(3);
        expect(tabs(root).map((b) => b.textContent)).toEqual(['Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health']);
        expect(panels(root)).toHaveLength(4);
        for (const p of panels(root)) {
          expect(p.getAttribute('aria-busy')).toBe('true');
          expect(p.querySelector('.checks-skeleton')).not.toBeNull();
          expect(p.querySelector('[role="status"]')!.textContent).toContain('Fetching');
        }
        expect(shown(root)).toEqual(['cost']);
        const tiles = root.querySelector('.keyFigures')!;
        expect(tiles.getAttribute('aria-busy')).toBe('true');
        expect([...tiles.querySelectorAll('.tile-name')].map((x) => x.textContent)).toEqual([
          'Cost per merged task',
          'Done vs added per day',
          'Right first time',
          'Open questions',
          'Quota',
        ]);
        // STATS-THINKING-BOX-1: one loading indicator, right after the header with the window buttons.
        const loading = root.querySelectorAll('.stat-loading');
        expect(loading).toHaveLength(1);
        expect(loading[0].previousElementSibling?.classList.contains('stat-head')).toBe(true);
        expect(loading[0].textContent).toBe('Fetching the 14-day figures …');
        expect(root.textContent).not.toContain('Fetching the statistics …');
        expect(root.textContent).not.toContain('Could not');
      });

      it('each panel fills as its part arrives; the others keep their skeleton and never take its data', () => {
        let root = draw({ parts: { machine: part('machine') } });
        expect(panel(root, 'machine').getAttribute('aria-busy')).toBeNull();
        expect(panel(root, 'machine').querySelector('.checks-skeleton')).toBeNull();
        for (const tab of ['cost', 'flow', 'quality']) expect(panel(root, tab).getAttribute('aria-busy')).toBe('true');
        expect(root.querySelector('.keyFigures')!.getAttribute('aria-busy')).toBe('true');
        // The summary arrives: the tiles are drawn, the tabs without a part still wait.
        root = draw({ parts: { machine: part('machine'), summary: part('summary') }, data: statPart(data(), 'summary'), version: 'summary-v' });
        expect(root.querySelector('.keyFigures')!.getAttribute('aria-busy')).toBeNull();
        expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
        expect(panel(root, 'cost').getAttribute('aria-busy')).toBe('true');
      });

      it('never: a figure goes missing; each panel and the summary show from their part what they show from the whole answer', () => {
        const d = data();
        d.sections.top.quota.warn = true;
        const whole = lowerPanels(d);
        for (const [i, tab] of ['cost', 'flow', 'quality', 'machine'].entries()) {
          const fromPart = draw({ parts: { [tab]: part(tab, d) } });
          expect(panel(fromPart, tab).textContent, tab).toBe(whole[i].textContent);
          expect(panel(fromPart, tab).querySelectorAll('svg, table, .stat-card').length, tab).toBe(whole[i].querySelectorAll('svg, table, .stat-card').length);
        }
        const s = statPart(d, 'summary');
        expect(T.topRow(s).textContent).toBe(T.topRow(d).textContent);
        expect(T.attentionStrip(s)!.textContent).toBe(T.attentionStrip(d)!.textContent);
        expect(T.statFocusLine(s)?.textContent).toBe(T.statFocusLine(d)?.textContent);
      });

      it('figures for the chosen window that are being rebuilt: no loading bar and no "Updating" line over them', () => {
        const p = { ...part('summary'), updating: true };
        const root = draw({ parts: { summary: p, cost: { ...part('cost'), updating: true } }, data: p.data, version: p.version });
        expect(root.querySelector('.stat-loading')).toBeNull();
        expect(root.textContent).not.toContain('Updating');
        expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
      });

      it('an archive that could not be read: the figures and one line that says old tasks are missing; else no line', () => {
        const at = (d: any) => draw({ parts: { summary: part('summary', d), cost: part('cost', d) }, data: statPart(d, 'summary'), version: 'v' });
        const root = at({ ...data(), archiveUnread: true });
        expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
        expect(root.textContent!.split('The archive could not be read').length - 1).toBe(1);
        expect(root.textContent).toContain('old tasks are missing');
        expect(at(data()).textContent).not.toContain('archive could not be read');
      });

      // STATS-THINKING-BOX-1: a tab still on its way is the one bar under the window buttons (a status), no second line.
      it('the chosen tab is still missing: the one loading bar (a status, not an alert) over the last figures', () => {
        const p = { ...part('summary'), updating: true };
        const root = draw({ parts: { summary: p }, data: p.data, version: p.version });
        const lines = root.querySelectorAll('.stat-loading');
        expect(lines).toHaveLength(1);
        expect(lines[0].getAttribute('role')).toBe('status');
        expect(root.textContent).not.toContain('Updating');
        expect(root.querySelectorAll('.keyFigures .tile')).toHaveLength(5);
      });

      it('the part for the chosen window arrives: the bar is gone in the same render, and no panel carries its own bar', () => {
        const root = draw({ parts: { summary: part('summary'), cost: part('cost') }, data: statPart(data(), 'summary'), version: 'summary-v' });
        expect(root.querySelector('.stat-loading')).toBeNull();
        expect(root.querySelector('.lazy-pending')).toBeNull();
      });

      it('the page order: header, strip, tiles, tabs, panels; the strip links only to a target that is there', () => {
        const d = data();
        d.sections.top.quota.warn = true;
        d.sections.top.waiting.oldest_warn = true;
        const opens = (root: Element) => [...root.querySelectorAll('.stat-attention-open')].map((b) => b.getAttribute('aria-label'));
        const root = draw({ data: d, version: 'v' });
        expect([...root.children].map((x) => x.className.split(' ')[0])).toEqual(['stat-head', 'stat-attention', 'keyFigures', 'toggles', ...Array(4).fill('stat-section')]);
        // No Decisions opener on this page: its chip stays, without a link.
        expect(root.querySelectorAll('.stat-attention-label')).toHaveLength(2);
        expect(opens(root)).toEqual(['Open Cost and tokens']);
        (globalThis as any).openDecisions = () => {};
        try {
          expect(opens(draw({ data: d, version: 'v' }))).toEqual(['Open Cost and tokens', 'Open Decisions']);
        } finally {
          delete (globalThis as any).openDecisions;
        }
      });

      it('a panel is a Tab stop only while nothing in it takes focus (a skeleton, an error line)', () => {
        const root = draw({ parts: { cost: part('cost') }, partErrors: { flow: { days: 14, error: 'down' } } });
        const focusable = (p: Element) => p.querySelectorAll('button, summary, [tabindex="0"]').length > 0;
        expect(panels(root).map((p) => [p.getAttribute('data-tab'), p.getAttribute('tabindex'), focusable(p)])).toEqual([
          ['cost', null, true],
          ['flow', '0', false],
          ['quality', '0', false],
          ['machine', '0', false],
        ]);
        for (const p of panels(draw({ data: data(), version: 'v' }))) expect([p.getAttribute('tabindex'), focusable(p)]).toEqual([null, true]);
      });

      it('a failure before any part arrived: the header and one alert line, no skeletons that never fill', () => {
        const root = draw({ error: 'HTTP 503' });
        expect(root.querySelector('h2')!.textContent).toBe('Statistics');
        expect(root.querySelector('[role="alert"]')!.textContent).toBe('Could not build the statistics: HTTP 503');
        expect(root.querySelector('.checks-skeleton')).toBeNull();
      });
    });

    // Last: a fold opened stays open for the rest of the session (on purpose), so this runs after the closed-fold checks.
    describe('a Needs attention link', () => {
      it('opens its tab; a fold id opens the fold in its tab, and it stays open over a redraw', () => {
        const root = page();
        T.openStatTab('flow');
        expect(shown(root)).toEqual(['flow']);
        expect(document.activeElement).toBe(tabs(root)[1]);
        T.openStatTab('efficiency');
        expect(shown(root)).toEqual(['cost']);
        expect((document.getElementById('stat-section-efficiency') as HTMLDetailsElement).open).toBe(true);
        document.body.innerHTML = '';
        page();
        expect((document.getElementById('stat-section-efficiency') as HTMLDetailsElement).open).toBe(true);
      });
    });
  });

  // =============================================================
  // FIX-STATS-INSIGHTS-2 (external review 18.12, plans/ext-review-1812-verify.md H1, M12, M13):
  //   - the 1 h cache verdict counts only subagent roles that wrote at 1 h, never the orchestrator row,
  //   - a role's fix rate says too few from its finished tasks, not its agents,
  //   - a window where every CI run timed out (none judged) shows the CI row as its own state, not no row.
  // =============================================================
  describe('FIX-STATS-INSIGHTS-2: the 1 h cache verdict, the fix rate basis and the all-timeout CI row', () => {
    let B: Record<string, any>;
    let D: Record<string, any>;
    const DAY = 86_400_000;
    const now = Date.now();
    const ago = (d: number) => new Date(now - d * DAY).toISOString();

    beforeAll(async () => {
      const src = [
        readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
        readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
        elSource,
        'const store = { getItem: () => null, setItem: () => {} };',
        "const t = { view: 'board' };",
        statSource,
      ].join('\n');
      (0, eval)(`${src}\n;globalThis.__insights2 = { ciPassRow, deliveryCard, rolesModelsCard, rolesRowCells, cache1hAttention };`);
      B = (globalThis as any).__insights2;
      D = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
    });

    // Six track agents over three finished tasks; each agent wrote 300k at 1 h and read half its cache after 5 min.
    const events = [1, 2, 3, 4, 5, 6].map((i) => ({
      time: ago(1),
      type: 'track',
      agent: `a${i}`,
      usd: 2,
      tokens: { output: 1000, cache_read: 10_000, cache_written_1h: 300_000 },
      cache_read_after_5m: 5_000,
    }));
    // The main session: a large cache read, none after 5 min (it is never governed by subagentPromptCacheTtl).
    const orchestrator = {
      state: 'ok',
      sessions: 3,
      usd: 4,
      by_kind: { input: 1, cache_read: 1, cache_write: 1, cache_expiry: 0, output: 1 },
      tokens: { input: 1, output: 1, cache_read: 50_000_000, cache_written_5m: 0, cache_written_1h: 2_000_000, cache_read_after_5m: 0 },
    };
    const task = (id: string) => ({
      id,
      status: 'done',
      class: 'K',
      started: ago(1),
      cost: { usd: 3, agents: [{ agent: `${id}-a`, type: 'track', usd: 3 }], phases: { fix_rounds: 1 } },
    });
    const input = () => ({
      events,
      rows: [],
      queue: { tasks: [task('A'), task('B'), task('C')] },
      orchestrator,
      from: now - 14 * DAY,
      to: now + 1,
      isReviewer: () => false,
    });

    it('H1: an orchestrator row with no read after 5 min never turns the subagents\' 1 h verdict into a 5m advice', () => {
      const { roles } = D.rolesAndModels(input());
      expect(roles.cache1h).toMatchObject({ written: 1_800_000, read_after_5m_pct: 50, verdict: '1h', attention: false });
      expect(B.cache1hAttention(roles.cache1h)).toBeNull();
      // A role that wrote nothing at 1 h ran with the 5 min cache: its reads do not count either.
      const five = { name: 'security', tokens: { cache_written_1h: 0, cache_read: 1_000_000, cache_read_after_5m: 0 } };
      const sub = { name: 'track', tokens: { cache_written_1h: 2e6, cache_read: 1000, cache_read_after_5m: 500 } };
      expect(D.cache1hLine([sub, five])).toMatchObject({ read_after_5m_pct: 50, verdict: '1h', attention: false });
      // The subagents themselves under 10 % still give the advice.
      const low = { name: 'track', tokens: { cache_written_1h: 2e6, cache_read: 1000, cache_read_after_5m: 50 } };
      expect(D.cache1hLine([low, { name: 'orchestrator', tokens: orchestrator.tokens }])).toMatchObject({ written: 2e6, verdict: '5m', attention: true });
    });

    it('M13: the role row carries its finished tasks, and too few is read from them, not from the agents', () => {
      const { roles } = D.rolesAndModels(input());
      const track = roles.rows.find((r: any) => r.name === 'track');
      expect(track).toMatchObject({ runs: 6, tasks: 3, fix_rate: 1 });
      expect(roles.rows.find((r: any) => r.name === 'orchestrator').tasks).toBeNull();
      // Six agents, three tasks: too few, never a percent from three tasks.
      expect(B.rolesRowCells(track)).toEqual(['track', '6', '$12.00', 'too few']);
      expect(B.rolesRowCells({ name: 'x', runs: 2, tasks: 5, usd: 1, fix_rate: 0.2 })[3]).toBe('20 %');
      // A Model or Effort row (no tasks field: its runs are tasks) keeps its runs as the basis.
      expect(B.rolesRowCells({ name: 'opus', runs: 5, usd: 1, fix_rate: 0.2 })[3]).toBe('20 %');
      const card = B.rolesModelsCard({ roles }, 14, 'role');
      expect(card.textContent).toContain('Under 5 finished tasks: too few for a fix rate.');
      // Never: a figure goes missing; the Agents column still shows the agents.
      const cells = [...card.querySelectorAll('tbody tr')].map((r: Element) => [...r.children].map((c) => c.textContent));
      expect(cells.find((r) => r[0] === 'track')).toEqual(['track', '6', '$12.00', 'too few']);
      expect(cells.find((r) => r[0] === 'Orchestrator')![1]).toBe('3');
    });

    it('M12: a window where every CI run timed out shows the CI row as none judged, not as no row', () => {
      const allOut = D.ciPassRate(
        ['timeout', 'timeout', 'timeout', 'infra'].map((verdict) => ({ time: ago(1), event: 'ciWatch', verdict })),
        { from: now - 14 * DAY, to: now + 1 },
      );
      expect(allOut).toMatchObject({ state: 'ok', judged: 0, timeout: 3, infra: 1, rate_pct: null });
      expect(B.ciPassRow(allOut)).toMatchObject({ value: 'none judged', detail: 'no run ended green or red; 3 timed out, 1 infrastructure', of: null });
      const flow = { fixRounds: { per_task: null, started: 0 }, firstPass: { merged: 0 }, baseGate: { verdicts: 0 }, mergeConflicts: { per_week: 0, count: 0, files: 0 } };
      const rows = [...B.deliveryCard(flow, allOut).querySelectorAll('.tile')].map((r: Element) => [...r.children].map((c) => c.textContent).slice(0, 3));
      expect(rows.find((r) => r[0] === 'CI green after push')).toEqual(['CI green after push', 'none judged', 'no run ended green or red; 3 timed out, 1 infrastructure']);
      // A window with judged pushes keeps its rate; one with nothing at all keeps no row.
      expect(B.ciPassRow({ state: 'ok', green: 4, red: 1, timeout: 2, judged: 5, rate_pct: 80 })).toMatchObject({ value: '80 %', of: 5 });
      expect(B.ciPassRow({ state: 'empty', green: 0, red: 0, none: 0, timeout: 0, infra: 0, judged: 0, rate_pct: null }).of).toBe(0);
    });
  });

  // STATS-PRINT-1 (board/statsPrint.js): the report's document and the button. The loader, the page style and the empty
  // window rule need no DOM: queueBoardStatsPrint.test.ts.
  describe('STATS-PRINT-1: Print report', () => {
    let P: Record<string, any>;
    const env = { api: vi.fn(), message: vi.fn(), draw: vi.fn() };

    beforeAll(() => {
      (globalThis as any).__printEnv = env;
      const src = [
        readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
        readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
        elSource,
        'const store = { getItem: () => null, setItem: () => {} };',
        "const t = { view: 'statistics', stat: { data: null, version: 'v1', error: null } };",
        "const main = document.createElement('main');",
        'const api = (...a) => globalThis.__printEnv.api(...a);',
        'const message = (...a) => globalThis.__printEnv.message(...a);',
        'const draw = () => globalThis.__printEnv.draw();',
        readFileSync(join(CLIENT, 'board', 'lazyParts.js'), 'utf8'),
        statSource,
        readFileSync(join(CLIENT, 'board', 'statsPrint.js'), 'utf8'),
      ].join('\n');
      (0, eval)(
        `${src}\n;globalThis.__print = { printReportHtml, statHead, statPrintLoading, page: () => ({ GW, guardPage }), setGuardPage: (n) => { guardPage = n; } };`,
      );
      P = (globalThis as any).__print;
    });

    const NAMES = ['summary', 'cost', 'flow', 'quality', 'machine'];
    const LABELS = ['Key figures', 'Cost and tokens', 'Flow and speed', 'Quality and autonomy', 'Machine and health'];
    /** The whole answer: each part's builder reads only its own keys. */
    const data = (): any => ({
      windowDays: 14,
      nightWindow: '23-06',
      keyFigures: { dailyBudget: 5, cycleMedian: 17, cycleCount: 12, accuracy: 0.92, costPerMerged: null },
      costPerDay: [
        { day: '2026-12-01', usd: 3, night: 1, orchestrator: 1 },
        { day: '2026-12-02', usd: 2, night: 0, orchestrator: null },
      ],
      costPerMergedDay: [{ day: '2026-12-01', cost: 4, merged: 2, perTask: 2, noMerge: false }],
      donePerDay: [{ day: '2026-12-01', K: 1, D: 1, 'D+': 0, U: 0, sum: 2 }],
      inOutPerDay: [{ in: 1 }],
      perClass: [{ class: 'K', count: 3, work: { median: 10 }, review: { median: 5 }, estimateAverage: 20 }],
      blockers: [{ code: 'WAIT', count: 2, open: 1, ms: 600_000 }],
      guards: { byTrack: Array.from({ length: 23 }, (_, i) => ({ track: `TRACK-${i + 1}`, deny: 1, ask: 0, rules: ['r1'] })), overrides: [] },
      forecast: null,
      sections: {
        top: {},
        cost: {
          phases: [{ class: 'K', tasks: 2, build: 1, review: 0.5, fix: 0.2 }],
          fixShare: 12,
          tokenMix: [{ day: '2026-12-01', input: 1, output: 1, cache_read: 0.2, cache_write: 0.3 }],
          cacheWriteShare: 12,
          roles: { state: 'ok', rows: [{ name: 'track', runs: 7, tasks: 7, usd: 4, fix_rate: 0.2, thinking_pct: 62, model: 'claude-opus-4-1' }] },
          models: { state: 'ok', model: [{ name: 'opus-row', tasks: 6, usd: 3, fix_rate: 0.1 }], effort: [{ name: 'high-row', tasks: 6, usd: 3, fix_rate: 0.1 }] },
          context: { points: [{ track: 'A', end: 100_000 }, { track: 'B', end: 280_000 }], cap: 300_000, near: 1, source: 'default' },
          expensive: [{ id: 'T1', class: 'K', usd: 9, fix_rounds: 0, context_max: 0 }],
        },
        quality: { gates: { runs: 6, commands: [{ command: 'npm test', runs: 6, red: 1, flaky: 0, p50: 10, p95: 20 }], neverRed: [], minRuns: 10 } },
        machine: {
          load: [{ day: '2026-12-01', rows: 2, limited: 1, stopped: 0, min_free: 30 }],
          gateWait: [{ day: '2026-12-01', p50: 1, p95: 3, n: 4 }],
          waitAll: { p50: 1, p95: 3, n: 4 },
          gateAll: { p50: 30 },
          byConcurrency: [{ tracks: '2', n: 6, p50: 30 }],
        },
        settings: {},
        efficiency: { days: 28, items: [{ key: 'leadTime', label: 'Lead time', text: '3 h', help: 'how' }] },
      },
    });
    const partsOf = (over: Record<string, any> = {}): any => ({ ...Object.fromEntries(NAMES.map((n) => [n, { data: data() }])), ...over });
    const parse = (text: string) => new DOMParser().parseFromString(text, 'text/html');
    const report = (parts = partsOf()) => parse(P.printReportHtml({ project: 'Shop <b>', days: 14, made: new Date(2026, 11, 22, 9, 30), parts }));
    const heads = (doc: Document) => [...doc.querySelectorAll('h2')].map((h) => h.textContent);

    describe('printReportHtml: the whole report as one document', () => {
      it('has every section in order, with the project, the window and the time on top', () => {
        const doc = report();
        expect(heads(doc)).toEqual(LABELS);
        expect(doc.title).toBe('Shop <b>: Statistics, last 14 days');
        expect(doc.querySelector('h1')!.textContent).toBe(doc.title);
        expect(doc.body.textContent).toContain('Made 22 Dec 2026, 09:30');
        expect(doc.body.textContent).not.toContain('not available');
        const titles = [...doc.querySelectorAll('figcaption, h3, h4')].map((x) => x.textContent!.trim());
        const order = ['Cost per day', 'Cost per merged task per day', 'Tokens and cache efficiency', 'Thinking share of output', 'Roles and models, by role', 'Done and added per day', 'Are the checks worth their time?', 'Wait for a check slot'];
        expect(titles.filter((x) => order.includes(x))).toEqual(order);
      });

      it('opens every fold and prints every role view and the first 20 guard rows, with how many are left out', () => {
        const doc = report();
        expect(doc.querySelector('details, summary, [hidden]')).toBeNull();
        const text = doc.body.textContent!;
        for (const want of ['Values per day', 'Most expensive tasks', 'Tracks near the context cap', 'Lead time', 'opus-row', 'high-row', 'TRACK-1', 'TRACK-20', '3 more tasks not printed']) expect(text, want).toContain(want);
        expect(text).not.toContain('TRACK-23');
      });

      it('has no control, script, inline style or repeated id, and leaves the page as it was', () => {
        P.setGuardPage(2);
        const before = P.page();
        const doc = report();
        expect(P.page()).toEqual(before);
        expect(doc.querySelector('button, input, script, style, [style], [data-tip], [tabindex]')).toBeNull();
        expect([...doc.querySelectorAll('[id]')].map((x) => x.id)).toEqual(['print-diagonal', 'print-dots', 'print-bars']);
      });

      it('tells the series apart without colour, and the legend has the same marks', () => {
        const doc = report();
        const figure = (title: string) => [...doc.querySelectorAll('figure')].find((f) => f.querySelector('figcaption')!.textContent!.trim() === title)!;
        const tokens = figure('Tokens and cache efficiency');
        const fills = [...tokens.querySelectorAll('.explanation rect')].map((r) => r.getAttribute('fill'));
        expect(new Set(fills).size).toBe(4);
        expect([...tokens.querySelectorAll('.graph-svg rect:not(.match)')].map((r) => r.getAttribute('fill'))).toEqual(fills);
        expect([...figure('Wait for a check slot').querySelectorAll('polyline')].map((p) => p.getAttribute('stroke-dasharray'))).toEqual([null, '6 3']);
        expect([...figure('Tracks near the context cap').querySelectorAll('.graph-svg circle')].map((c) => c.getAttribute('fill'))).toEqual(['white', 'black']);
      });

      it('a part that failed says why in its section, one that cannot be built too, and the rest prints', () => {
        const doc = report(partsOf({ flow: { data: null, error: 'boom <i>' }, machine: { data: { sections: { machine: {} } } } }));
        expect(heads(doc)).toEqual(LABELS);
        expect(doc.body.textContent).toContain('Flow and speed not available: boom <i>');
        expect(doc.body.textContent).toContain('Machine and health not available: ');
        expect(doc.body.textContent).toContain('Are the checks worth their time?');
      });

      it('OUTSIDE-FIX-1: without roles and models (an older server) the older card prints, and a short time is under 1 min', () => {
        const old = data();
        delete old.sections.cost.roles;
        delete old.sections.cost.models;
        old.metrics = { agents: 2, perModel: [{ model: 'claude-opus-5-6', known: true, turns: 4, usd: 3, share: 100 }] };
        old.blockers = [{ code: 'WAIT', count: 1, open: 0, ms: 12_000 }];
        const doc = report(partsOf({ cost: { data: old }, flow: { data: old } }));
        const text = doc.body.textContent!;
        expect(text).not.toContain('not available');
        expect(text.split('Roles and models')).toHaveLength(2);
        expect(text).toContain('claude-opus-5-6');
        expect([...doc.querySelector('.blocker-stat')!.querySelectorAll('td')].map((x) => x.textContent)).toEqual(['1', 'under 1 min']);
      });

      it('says when a section shows the last figures', () => {
        const text = report(partsOf({ cost: { data: data(), stale: { error: 'EBUSY' } }, flow: { data: data(), updating: true } })).body.textContent;
        expect(text).toContain('Could not refresh (EBUSY): these are the last figures.');
        expect(text).toContain('A newer count was still being built');
      });

      it('an empty window is one line and no section', () => {
        const none = { windowDays: 14, keyFigures: {}, costPerDay: [{ day: '2026-12-01', usd: 0, night: 0 }], donePerDay: [], sections: {} };
        const doc = report(Object.fromEntries(NAMES.map((n) => [n, { data: none }])));
        expect(doc.body.textContent).toContain('No data in the last 14 days');
        expect(heads(doc)).toEqual([]);
      });
    });

    describe('the button', () => {
      /** jsdom has no print: the frame gets a stand-in window, and its load event is sent when it is put on the page. */
      let frameWin: any;
      let loading: HTMLElement;
      const windowOf = (print?: () => void) => {
        const win: any = {
          document: document.implementation.createHTMLDocument(''),
          print,
          focus: () => {},
          heard: {} as Record<string, () => void>,
          CSSStyleSheet: class {
            text = '';
            replaceSync(css: string) {
              this.text = css;
            }
          },
          addEventListener: (type: string, fn: () => void) => (win.heard[type] = fn),
        };
        return win;
      };
      const press = async () => {
        (P.statHead().querySelector('.stat-print') as HTMLButtonElement).click();
        loading = P.statPrintLoading();
        await vi.waitFor(() => expect(P.statPrintLoading()).toBeNull());
      };

      beforeEach(() => {
        document.body.innerHTML = '<h1 class="title">Shop</h1>';
        for (const f of Object.values(env)) f.mockReset();
        env.api.mockImplementation(async () => ({ version: 'v', data: data() }));
        vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(() => frameWin);
        const append = document.body.append.bind(document.body);
        vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
          append(...nodes);
          for (const n of nodes) if (n instanceof HTMLIFrameElement) queueMicrotask(() => n.dispatchEvent(new Event('load')));
        });
      });
      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('prints every section of the chosen window from a hidden iframe, once, with the bar while it loads', async () => {
        let printed = '';
        const print = vi.fn(() => void (printed = document.querySelector('iframe')!.srcdoc));
        frameWin = windowOf(print);
        await press();
        expect(loading.textContent).toContain('Preparing the report');
        expect(print).toHaveBeenCalledTimes(1);
        expect(heads(parse(printed))).toEqual(LABELS);
        expect(parse(printed).title).toBe('Shop: Statistics, last 14 days');
        expect(env.api.mock.calls.every(([url]) => url.startsWith('/api/statistics?days=14&part='))).toBe(true);
        expect(frameWin.document.adoptedStyleSheets[0].text).toContain('A4 portrait');
        expect(env.message).not.toHaveBeenCalled();
        frameWin.heard.afterprint();
        expect(document.querySelector('iframe')).toBeNull();
      });

      it('without a print in the iframe the report opens in a new tab with the Ctrl+P note', async () => {
        frameWin = windowOf(undefined);
        const tab = windowOf();
        vi.spyOn(window, 'open').mockReturnValue(tab);
        await press();
        expect(tab.document.querySelector('.print-note').textContent).toContain('Press Ctrl+P');
        expect(heads(tab.document)).toEqual(LABELS);
        expect(document.querySelector('iframe')).toBeNull();
        expect(env.message.mock.calls[0][0]).toContain('new tab');
      });

      it('says so when the browser blocks the new tab too', async () => {
        frameWin = windowOf(undefined);
        vi.spyOn(window, 'open').mockReturnValue(null);
        await press();
        expect(env.message).toHaveBeenCalledWith(expect.stringContaining('Allow pop-ups'), true);
      });

      it('prints nothing and says why when no part could be loaded', async () => {
        const print = vi.fn();
        frameWin = windowOf(print);
        env.api.mockRejectedValue(new Error('the server is down'));
        await press();
        expect(print).not.toHaveBeenCalled();
        expect(env.message).toHaveBeenCalledWith('Could not build the report: the server is down', true);
      });
    });
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

// BOARD-PHONE-1: the whole board client at 390 px with a small synthetic queue. The CSS rules and the selection bar's
// states without a DOM are in boardPhone.test.ts.
describe('The board on a phone', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
  const require = createRequire(import.meta.url);
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const LONG = 'EX-A-VERY-LONG-TASK-ID-THAT-GOES-ON-AND-ON-FOR-MORE-THAN-A-PHONE-1';
  const task = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `Task ${id}`,
    domain: `d${id}`,
    class: 'K',
    value: 5,
    content_min: 90,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: iso,
    ...over,
  });
  const queue = {
    created: iso,
    limits: { maxConcurrent: 1, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-0', { status: 'running', started: iso }),
      task('EX-1'),
      task(LONG, { depends_on: ['EX-1'] }),
      task('EX-3', { depends_on: [LONG] }),
      task('EX-4'),
      task('EX-5'),
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const data = B.board(queue);
  const state = { version: 'v1', data: { ...data, gitError: null, logo: false, features: KK.features(KK.STANDARD) } };
  let width = 390;
  const w = window as any;
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const click = async (e: Element | null) => {
    (e as HTMLElement).click();
    await flush();
  };
  const view = (name: string) => click($(`show-${name}`));
  const mark = async (id: string) => {
    const box = document.querySelector(`.summary[data-id="${id}"] .mark-box input`) as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
  };
  const resize = async (to: number) => {
    width = to;
    window.dispatchEvent(new Event('resize'));
    await flush();
  };
  const escape = async (from: Element = document.body) => {
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
  };
  const bar = () => $('optionLine');
  const inBar = (action: string) => bar().querySelector<HTMLElement>(`[data-action="${action}"]`);
  const moreBox = () => bar().querySelector<HTMLElement>('.option-more')!;
  const actionsInBar = () => [...bar().querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action).sort();
  const noBar = () => {
    expect(bar().hidden).toBe(true);
    expect(bar().childElementCount).toBe(0);
    expect(document.body.classList.contains('with-option-line')).toBe(false);
    expect(document.body.style.getPropertyValue('--option-line-height')).toBe('');
  };

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.matchMedia = (query: string) => ({
          get matches() {
            const max = /max-width: (\d+)px/.exec(query);
            return !!max && width <= Number(max[1]);
          },
          addEventListener() {},
          removeEventListener() {},
        });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes('version=v1')
                ? { version: 'v1', unchanged: true }
                : state
              : { ok: false, message: 'not in this test' },
        });
      },
    });
    await flush();
  }, 60_000);

  it('nothing selected: no bar and no extra space', () => {
    expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    noBar();
  });

  it('the selection bar shows only in views with tick boxes; a view change keeps the selection and the bar comes back', async () => {
    await mark('EX-1');
    expect(bar().hidden).toBe(false);
    expect(document.body.style.getPropertyValue('--option-line-height')).toMatch(/^\d+px$/);
    for (const name of ['graph', 'plan', 'statistics', 'decisions']) {
      await view(name);
      noBar();
    }
    // Esc in a view that does not show the selection leaves it alone.
    await view('graph');
    await escape();
    await view('lanes');
    expect(bar().hidden).toBe(false);
    await view('flat');
    expect(bar().hidden).toBe(false);
    expect(document.querySelector<HTMLInputElement>('.summary[data-id="EX-1"] .mark-box input')!.checked).toBe(true);
  });

  it('on a phone the bar is one row, and every action of the wide bar can still be reached', async () => {
    const row = [...bar().querySelectorAll<HTMLElement>('.option-buttons > button')];
    expect(row.map((b) => b.dataset.action)).toEqual(['project', 'park', 'more', 'clear']);
    expect(row.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Move to project',
      'Put on hold',
      'More',
      'Clear selection',
    ]);
    const phone = actionsInBar().filter((a) => a !== 'more');
    await resize(1440);
    expect(inBar('more')).toBeNull();
    expect(phone).toEqual(actionsInBar());
    expect(phone).toContain('batch-in');
    await resize(390);
  });

  it('More opens above the bar, stays open over a redraw, and Esc closes it but keeps the selection', async () => {
    expect(moreBox().hidden).toBe(true);
    inBar('more')!.focus();
    await click(inBar('more'));
    expect(inBar('more')!.getAttribute('aria-expanded')).toBe('true');
    expect(moreBox().hidden).toBe(false);
    await resize(389);
    expect(moreBox().hidden).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.action).toBe('more');
    await escape(inBar('more')!);
    expect(moreBox().hidden).toBe(true);
    expect(bar().hidden).toBe(false);
  });

  it('an action under More opens its dialog and closes More; a press outside closes it too', async () => {
    await click(inBar('more'));
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(moreBox().hidden).toBe(true);
    await click(inBar('more'));
    await click(inBar('label'));
    expect(document.getElementById('bulk-label')).not.toBeNull();
    expect(moreBox().hidden).toBe(true);
    await escape($('bulk-label'));
  });

  it('Clear selection empties the selection and takes the bar and its space away', async () => {
    await click(inBar('clear'));
    noBar();
    expect(document.querySelector('.summary.marked')).toBeNull();
  });

  it('a chosen chain says the id and the counts in short, with a Clear button', async () => {
    // Pressing a card opens its panel and chooses its chain.
    await click(document.querySelector(`.summary[data-id="${LONG}"] .summary-button`));
    const line = document.querySelector('.chain-line')!;
    expect(line.querySelector('.stripe-name')!.textContent).toBe(`Chain of ${LONG}: 1 before, 1 after`);
    expect(line.textContent).not.toMatch(/faded|Esc/);
    await click(line.querySelector('[aria-label="Clear chain"]'));
    expect(document.querySelector('.chain-line')).toBeNull();
  });

  it('When a slot frees up shows the first task whole and the rest behind "+N more"', async () => {
    const waiting = data.next.whenAvailable.length as number;
    expect(waiting).toBeGreaterThan(1);
    const shown = () => document.querySelectorAll('.stripe-next .next-summary').length;
    const more = () => document.querySelector('.next-more')!;
    expect(shown()).toBe(1);
    expect(more().textContent).toBe(`+${waiting - 1} more`);
    await click(more());
    expect(shown()).toBe(waiting);
    expect(more().getAttribute('aria-expanded')).toBe('true');
    await click(more());
    expect(shown()).toBe(1);
  });

  it('"How focus works" is a fold button with a chevron', async () => {
    await view('plan');
    const toggle = $('focus-how-toggle');
    expect(toggle.className).toBe('fold-button');
    expect(toggle.firstElementChild!.className).toBe('fold-chevron');
  });
  /* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
});

// LRN-1: the Learn coach (queue-board/board/learn.js) on the whole board, with fetch as a stand-in.
//   - #view=learn opens the lesson list and #view=learn&lesson=<id> a lesson, and a link to another view closes them,
//   - Back, Next, the arrow keys and Esc; the mark on the step's element, also after a redraw,
//   - a step whose element is missing (or whose selector is none) shows its text and throws nothing,
//   - lesson and step after the reload into the demo board; broken stored progress is ignored.
describe('The Learn coach', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
  const DONE = 'ravenseat-learn:v1';
  const AT = 'ravenseat-learn-at:v1';
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const card = () => $('learn');
  const text = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const by = (name: string) => card().querySelector(`[data-learn="${name}"]`) as HTMLButtonElement;
  const step = () => text(card().querySelector('.learn-count'));
  const marked = () => [...document.querySelectorAll('.learn-target')];
  const settle = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };
  const press = async (key: string, on: Element = document.activeElement ?? document.body, more: object = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
    on.dispatchEvent(e);
    await settle();
    return e;
  };
  const go = async (hash: string) => {
    location.hash = hash;
    window.dispatchEvent(new Event('hashchange'));
    await settle();
  };

  const task = { id: 'EX-1', title: 'A task', project: 'ex', class: 'K', status: 'queued', priority: 100, deps: [], owned_files: [], created_at: '2026-12-20T08:00:00Z' };
  let version = 0;
  let demo = false;
  let demoAnswer: { status: number; body: object };
  let sent: { path: string; body: any }[] = [];
  const EXAMPLE = { settings: { projects: [{ id: 'ex', name: 'Example' }] }, tasks: [task] };
  let queue: object = EXAMPLE;
  let offer = false;
  /** The window's width for the media queries, or null: every one of them answers no, as in the other blocks. */
  let width: number | null = null;
  const state = () => ({
    version: `v${version}`,
    data: { ...B.board(queue), gitError: null, logo: false, checksPanel: false, demo: { on: demo, offer } },
  });
  /** Two lessons that show every part of the coach, in place of the real course (which has its own tests below). */
  const examples = () => [
    {
      id: 'example-board',
      title: 'Example: find your way on the board',
      minutes: 1,
      demo: false,
      steps: [
        { text: 'This card stays here while you use the board.' },
        { text: 'New tasks start in the column <strong>In queue</strong>.', view: 'flat', target: '.column[data-col="queue"]' },
        { text: 'What waits on you is under <strong>Decisions</strong>.', view: 'decisions', target: '#show-decisions' },
      ],
    },
    {
      id: 'example-demo',
      title: 'Example: a lesson on the demo board',
      minutes: 1,
      demo: true,
      steps: [
        { text: 'This lesson uses a made-up project.', target: '#demo-banner' },
        { text: 'Tasks an agent works on now are in the column <strong>In progress</strong>.', view: 'flat', target: '.column[data-col="inProgress"]' },
      ],
    },
  ];
  let realLessons = false;
  /** A test's own stubs, set in the clean window before the scripts run; resetBoardWindow takes them away. */
  let stubs: (() => void) | null = null;

  /** Mounts the board on an address, with what the browser has stored. */
  async function board(hash = '', stored: Record<string, string> = {}) {
    resetBoardWindow();
    version += 1;
    history.replaceState(null, '', `/${hash}`);
    let swapped = false;
    mountBoard({
      scripts: ['../lib/demoOffer.js', '../lib/queueDecisions.js', ...BOARD_SCRIPTS],
      before: () => {
        // The lessons are read when the address is applied, right after learn.js has set window.QueueLearn.
        let coach: any;
        if (!realLessons)
          Object.defineProperty(window, 'QueueLearn', {
            configurable: true,
            get: () => coach,
            set: (v) => {
              coach = v;
              v.LEARN.lessons = examples();
              swapped = true;
            },
          });
        for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, v);
        stubs?.();
        if (width != null) {
          const w = width;
          (window as any).matchMedia = (query: string) => ({
            matches: /width/.test(query) && [...query.matchAll(/(min|max)-width: ([\d.]+)px/g)].every(([, side, px]) => (side === 'min' ? w >= Number(px) : w <= Number(px))),
            addEventListener() {},
            removeEventListener() {},
          });
          // jsdom has neither the styles nor checkVisibility: what board.css hides below 1200 px, and .css-hidden here.
          (window as any).Element.prototype.checkVisibility = function (this: Element) {
            return !this.closest(w < 1200 ? '[hidden], .css-hidden, .overview, .wide-only' : '[hidden], .css-hidden');
          };
        }
        (window as any).fetch = async (path: string, init?: { body?: string }) => {
          if (init?.body) sent.push({ path, body: JSON.parse(init.body) });
          const { status, body } = path.startsWith('/api/state') ? { status: 200, body: state() } : path === '/api/demo' ? demoAnswer : { status: 200, body: { ok: true } };
          return { ok: status < 400, status, json: async () => body };
        };
      },
    });
    // Without this the tests would run on the real course and fail far from the cause.
    if (!realLessons && !swapped) throw new Error('learn.js did not set window.QueueLearn while it loaded, so the example lessons are not in place');
    await settle();
  }
  /** The page again with the address and the storage it has now, as location.reload() gives it. */
  const reload = () => board(location.hash, Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)!])));
  /** Puts a lesson of the test's own in the course. */
  const addLesson = (steps: object[]) => (window as any).QueueLearn.LEARN.lessons.push({ id: 'mine', title: 'Mine', minutes: 1, demo: false, steps });

  beforeEach(() => {
    demo = false;
    demoAnswer = { status: 200, body: { ok: true } };
    sent = [];
    queue = EXAMPLE;
    offer = false;
    width = null;
    realLessons = false;
    stubs = null;
  });

  it('#view=learn opens the lesson list, beside the view the board has', async () => {
    await board('#view=learn');
    expect(card().hidden).toBe(false);
    expect(text($('learn-title'))).toBe('Learn Ravenseat');
    expect(card().querySelectorAll('.learn-lesson')).toHaveLength(2);
    expect(text($('learn-progress-text'))).toBe('0 of 2 lessons done');
    expect(location.hash).toBe('#view=learn');
    expect($('board').querySelector('.column')).not.toBeNull();
    expect(document.activeElement).toBe(by('lesson:example-board'));
  });

  it('#view=learn&lesson=<id> opens the lesson, and a lesson picked in the list gets its address', async () => {
    await board('#view=learn&lesson=example-board');
    expect(step()).toBe('Step 1 of 3');
    expect(location.hash).toBe('#view=learn&lesson=example-board');
    by('list').click();
    expect(location.hash).toBe('#view=learn');
    by('lesson:example-demo').click();
    expect(location.hash).toBe('#view=learn&lesson=example-demo');
    expect(step()).toBe('Step 1 of 2');
  });

  it('without view=learn the coach is closed, and a link to another view closes it', async () => {
    await board();
    expect(card().hidden).toBe(true);
    await go('#view=learn&lesson=example-board');
    expect(step()).toBe('Step 1 of 3');
    await go('#view=statistics');
    expect(card().hidden).toBe(true);
    expect(location.hash).toBe('#view=statistics');
    expect($('show-statistics').getAttribute('aria-selected')).toBe('true');
  });

  it('an unknown lesson opens the list, and says so', async () => {
    for (const id of ['__proto__', '..%2Fx', 'nope']) {
      await board(`#view=learn&lesson=${id}`);
      expect(text($('learn-title')), id).toBe('Learn Ravenseat');
      expect(location.hash, id).toBe('#view=learn');
    }
    expect(text(card())).toContain('That lesson does not exist.');
  });

  it('Next and Back move one step, focus stays in the card and the step is read out', async () => {
    await board('#view=learn&lesson=example-board');
    expect(by('back').disabled).toBe(true);
    expect(document.activeElement).toBe(by('next'));
    by('next').click();
    expect(step()).toBe('Step 2 of 3');
    expect(document.activeElement).toBe(by('next'));
    expect(text($('learn-live'))).toBe('Step 2 of 3. New tasks start in the column In queue.');
    by('back').click();
    expect(step()).toBe('Step 1 of 3');
    expect(card().contains(document.activeElement)).toBe(true);
  });

  it('the arrow keys move too, stop at both ends, and leave the browser its Alt+Left', async () => {
    await board('#view=learn&lesson=example-board');
    await press('ArrowLeft');
    expect(step()).toBe('Step 1 of 3');
    for (let i = 0; i < 3; i++) await press('ArrowRight');
    expect(step()).toBe('Step 3 of 3');
    expect((await press('ArrowLeft', undefined, { altKey: true })).defaultPrevented).toBe(false);
    expect(step()).toBe('Step 3 of 3');
    // Also with focus on nothing, but not from a field on the board.
    (document.activeElement as HTMLElement).blur();
    await press('ArrowLeft', document.body);
    expect(step()).toBe('Step 2 of 3');
    $('search').focus();
    await press('ArrowLeft');
    expect(step()).toBe('Step 2 of 3');
  });

  it('Esc closes: the mark goes, focus goes back and the address is the board again', async () => {
    await board();
    $('settings').focus();
    await go('#view=learn&lesson=example-board');
    by('next').click();
    expect(marked()).toHaveLength(1);
    await press('Escape');
    expect(card().hidden).toBe(true);
    expect(marked()).toEqual([]);
    expect(document.activeElement).toBe($('settings'));
    expect(location.hash).toBe('#view=flat');
  });

  it('a step opens its view and marks its element, and the mark is back after a redraw', async () => {
    await board('#view=learn&lesson=example-board');
    by('next').click();
    expect(marked().map((e) => e.getAttribute('data-col'))).toEqual(['queue']);
    const before = marked()[0];
    version += 1;
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(before.isConnected).toBe(false);
    expect(marked().map((e) => e.getAttribute('data-col'))).toEqual(['queue']);
    by('next').click();
    expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
    expect(marked()).toEqual([$('show-decisions')]);
    expect(location.hash).toBe('#view=learn&lesson=example-board');
  });

  it('an element behind the card is scrolled to above it; one that is in sight stays', async () => {
    await board();
    // jsdom has no layout: the card, a column in an outer box and the element in it get their places and ranges here.
    card().getBoundingClientRect = () => new DOMRect(576, 604, 360, 172);
    const make = (parent: Element) => parent.appendChild(document.createElement('div'));
    const outer = make(document.body);
    const column = make(outer);
    const spot = make(column);
    spot.id = 'spot';
    const range = new Map<Element, number>();
    const at = new Map<Element, number>();
    for (const box of [outer, column]) {
      box.style.overflowY = 'auto';
      Object.defineProperty(box, 'scrollTop', {
        get: () => at.get(box) ?? 0,
        set: (v: number) => void at.set(box, Math.max(0, Math.min(v, range.get(box)!))),
      });
    }
    outer.getBoundingClientRect = () => new DOMRect(0, 100, 960, 700);
    column.getBoundingClientRect = () => new DOMRect(700, 200 - outer.scrollTop, 212, 600);
    addLesson([{ text: 'Here.', target: '#spot' }]);
    /** How far the column and the outer box are scrolled for an element at this place, when they can go this far. */
    const scrolls = (place: [number, number, number, number], columnRange: number, outerRange: number) => {
      at.clear();
      range.set(column, columnRange).set(outer, outerRange);
      const [x, y, w, h] = place;
      spot.getBoundingClientRect = () => new DOMRect(x, y - column.scrollTop - outer.scrollTop, w, h);
      (window as any).QueueLearn.close();
      (window as any).QueueLearn.open('mine');
      return [column.scrollTop, outer.scrollTop];
    };
    // 750 (the element's end) to 604 (the card's top) is 146, and 16 of air.
    expect(scrolls([700, 650, 200, 100], 900, 900), 'the column takes it all').toEqual([162, 0]);
    expect(scrolls([700, 650, 200, 100], 40, 900), 'the outer box takes only the rest').toEqual([40, 122]);
    expect(scrolls([700, 650, 200, 100], 0, 0), 'no room to scroll').toEqual([0, 0]);
    expect(scrolls([736, 293, 212, 490], 900, 900), 'a tall column that ends behind the card').toEqual([0, 0]);
    expect(scrolls([20, 650, 200, 100], 900, 900), 'low on the left').toEqual([0, 0]);
    // A button with only its edge, or only its ring, behind the card: LRN-FIX-1.
    expect(scrolls([700, 570, 146, 36], 900, 900), 'a button the card touches').toEqual([18, 0]);
    expect(scrolls([700, 560, 146, 36], 900, 900), 'a button clear of the card').toEqual([0, 0]);
    outer.remove();
  });

  it('a step whose element is missing shows its text and where to look, and throws nothing', async () => {
    await board();
    const errors: unknown[] = [];
    window.addEventListener('error', (e) => errors.push(e.error));
    addLesson([
      { text: 'Not there.', target: '.no-such-thing' },
      { text: 'Bad selector.', target: '..[' },
      { text: 'In a view.', view: 'flat', target: '.column' },
    ]);
    await go('#view=learn&lesson=mine');
    expect(text(card())).toContain('Not there.');
    expect(text($('learn-hint'))).toBe('This is not on the board right now.');
    by('next').click();
    expect(text(card())).toContain('Bad selector.');
    expect($('learn-hint').hidden).toBe(false);
    by('next').click();
    expect($('learn-hint').hidden).toBe(true);
    // The user goes elsewhere: the line says where the step's element is, and goes away on the way back.
    $('show-statistics').click();
    await settle();
    expect(text($('learn-hint'))).toBe('Open Flat to see this.');
    expect(marked()).toEqual([]);
    $('show-flat').click();
    await settle();
    expect($('learn-hint').hidden).toBe(true);
    expect(marked()).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('only code, strong and term become elements; other markup stays text', async () => {
    await board();
    addLesson([{ text: 'Run <code>ravenseat show</code>, <strong>now</strong>, a <term tip="stat.window">window</term> and <img src=x>.', doc: 'https://example.com/guide' }]);
    await go('#view=learn&lesson=mine');
    const p = card().querySelector('.learn-text')!;
    expect(p.textContent).toBe('Run ravenseat show, now, a window and <img src=x>.');
    expect([...p.children].map((e) => e.tagName)).toEqual(['CODE', 'STRONG', 'SPAN']);
    expect(p.querySelector('.learn-term')!.getAttribute('data-tip-id')).toBe('stat.window');
    expect(card().querySelector('.learn-doc')!.getAttribute('href')).toBe('https://example.com/guide');
    // Both links that leave the board say so: the step's and the one under the list.
    expect(text(card().querySelector('.learn-doc'))).toBe('Read more (opens in a new tab)');
    by('list').click();
    expect(text(card().querySelector('.learn-doc'))).toBe('Install, common problems and bug reports (opens in a new tab)');
  });

  it('lesson and step survive the reload into the demo board, and the way back ends the lesson', async () => {
    await board('#view=learn&lesson=example-demo');
    expect(text($('learn-hint'))).toBe('Open the demo board to see this.');
    by('next').click();
    by('demo').click();
    await settle();
    expect(sent).toContainEqual({ path: '/api/demo', body: { action: 'enter' } });

    demo = true;
    await reload();
    expect(text($('learn-title'))).toBe('Example: a lesson on the demo board');
    expect(step()).toBe('Step 2 of 2');
    expect(by('demo')).toBeNull();

    by('leave').click();
    await settle();
    expect(sent.at(-1)).toEqual({ path: '/api/demo', body: { action: 'leave' } });
    demo = false;
    await reload();
    expect(text($('learn-progress-text'))).toBe('1 of 2 lessons done');
  });

  it('a refused demo switch says why, and the lesson goes on', async () => {
    demoAnswer = { status: 409, body: { ok: false, message: 'The demo could not be made' } };
    await board('#view=learn&lesson=example-demo');
    by('demo').click();
    await settle();
    expect(text($('message'))).toBe('The demo could not be made');
    expect(by('demo').disabled).toBe(false);
    expect(step()).toBe('Step 1 of 2');
  });

  it('Finish marks the lesson done, and it starts from the first step next time', async () => {
    await board('#view=learn&lesson=example-board');
    by('next').click();
    by('next').click();
    expect(text(by('next'))).toBe('Finish');
    by('next').click();
    expect(text(by('lesson:example-board'))).toContain('Done');
    await reload();
    expect(text($('learn-progress-text'))).toBe('1 of 2 lessons done');
    by('lesson:example-board').click();
    expect(step()).toBe('Step 1 of 3');
  });

  it('broken saved progress is ignored', async () => {
    const id = 'example-board';
    for (const v of ['', '{', 'null', '7', '[]', '"x"', `{"${id}":null}`, `{"${id}":{"done":"yes","t":1}}`, `{"${id}":{"done":true}}`]) {
      await board('#view=learn', { [DONE]: v });
      expect(text($('learn-progress-text')), v).toBe('0 of 2 lessons done');
    }
    const places = ['{', 'null', '[]', `{"lesson":"${id}"}`, ...['-1', '1.5', '"1"', 'null'].map((n) => `{"lesson":"${id}","step":${n}}`), '{"lesson":"example-demo","step":1}'];
    for (const v of places) {
      await board(`#view=learn&lesson=${id}`, { [AT]: v });
      expect(step(), v).toBe('Step 1 of 3');
    }
    await board(`#view=learn&lesson=${id}`, { [AT]: `{"lesson":"${id}","step":1}` });
    expect(step()).toBe('Step 2 of 3');
    // Past the end: the lesson was longer when it was saved.
    await board(`#view=learn&lesson=${id}`, { [AT]: `{"lesson":"${id}","step":99}` });
    expect(step()).toBe('Step 3 of 3');
  });

  it('an element the styles hide gets no mark: the next one that is shown does, else the step says so', async () => {
    width = 1440;
    await board();
    const make = (cls: string) => Object.assign(document.body.appendChild(document.createElement('div')), { className: cls });
    const spots = [make('spot css-hidden'), make('spot')];
    addLesson([{ text: 'Here.', target: '.spot' }]);
    await go('#view=learn&lesson=mine');
    expect(marked()).toEqual([spots[1]]);
    spots[1].remove();
    await settle();
    expect(marked()).toEqual([]);
    expect(text(card())).toContain('Here.');
    expect(text($('learn-hint'))).toBe('This is not on the board right now.');
    spots[0].remove();
  });

  it('the panel and the coach start below the demo banner, as high as it is now', async () => {
    demo = true;
    let sized = () => {};
    let height = 82;
    // jsdom has no layout: the banner's height is given here, and its change comes through the observer.
    stubs = () => {
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        return this.id === 'demo-banner' ? new DOMRect(0, 0, 960, height) : rect.call(this);
      };
      (window as any).ResizeObserver = class {
        constructor(cb: () => void) {
          sized = cb;
        }
        observe() {}
        disconnect() {}
      };
    };
    await board();
    const at = () => document.documentElement.style.getPropertyValue('--demo-height');
    expect(at()).toBe('82px');
    height = 62;
    sized();
    expect(at()).toBe('62px');
    demo = false;
    version += 1;
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect($('demo-banner').hidden).toBe(true);
    expect(at()).toBe('');
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\r\n/g, '\n');
    const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];
    expect(rule('.panel')).toMatch(/\n\s*top: var\(--demo-height, 0px\);/);
    expect(rule('  body.panel-float .panel')).toMatch(/\n\s*top: calc\(var\(--top-height\) \+ var\(--demo-height, 0px\)\);/);
    expect(rule('.learn')).toMatch(/max-height: calc\([^;]*var\(--demo-height, 0px\)/);
  });

  it('the open card leaves room below the decisions, and the ring on a filled button stands outside it', () => {
    // jsdom has no layout, so the rules are read as text; the selector is tried on the page's own HTML.
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\r\n/g, '\n');
    const at = (selector: string) => css.indexOf(`\n${selector} {`);
    const rule = (selector: string) => (at(selector) < 0 ? '' : css.slice(at(selector)).split('}')[0]);
    const room = 'body:has(> .learn:not([hidden])) .board.decisions';
    expect(rule(room)).toMatch(/\n\s*padding-bottom: var\(--learn-space\);/);
    expect(css).toMatch(/\n\s*--learn-space: calc\(var\(--learn-width\) \+ var\(--distance-lg\)\);/);
    const page = new DOMParser().parseFromString(readFileSync(join(CLIENT, 'index.html'), 'utf8'), 'text/html');
    page.getElementById('board')!.classList.add('decisions');
    expect(page.querySelectorAll(room)).toHaveLength(0);
    page.getElementById('learn')!.removeAttribute('hidden');
    expect([...page.querySelectorAll(room)]).toEqual([page.getElementById('board')]);
    // The general ring is drawn inward; the filled button's rule comes after it and turns it outward.
    expect(rule('.learn-target')).toMatch(/\n\s*outline-offset: -3px;/);
    expect(rule('.button-filled.learn-target')).toMatch(/\n\s*outline-offset: 2px;/);
    expect(at('.button-filled.learn-target')).toBeGreaterThan(at('.learn-target'));
  });

  // LRN-2: the real lessons and the three ways in.
  type Step = { text: string; target?: string; view?: string; card?: boolean; doc?: string };
  type Lesson = { id: string; title: string; minutes: number; demo: boolean; steps: Step[] };
  const course = () => (window as any).QueueLearn.LEARN.lessons as Lesson[];
  const LINK = 'Learn Ravenseat in short lessons';
  const buttonIn = (root: Element, words: string) => [...root.querySelectorAll('button')].find((b) => text(b) === words) as HTMLButtonElement;

  it('the course: unique ids that work as an address, real views, and no question in any lesson', async () => {
    realLessons = true;
    await board();
    expect(course().map((l) => l.id)).toEqual(['first-task', 'board-decisions', 'questions', 'review-push']);
    for (const l of course()) {
      expect((window as any).QueueRoute.readRoute(`#view=learn&lesson=${l.id}`).lesson, l.id).toBe(l.id);
      expect(l.title && l.minutes > 0 && l.steps.length > 1, l.id).toBe(true);
      for (const [i, s] of l.steps.entries()) {
        const at = `${l.id}, step ${i + 1}`;
        expect(s.text, at).toBeTruthy();
        expect(Object.keys(s).filter((k) => !['text', 'target', 'view', 'card', 'doc'].includes(k)), at).toEqual([]);
        // The last step was the question; "Not sure, or want to add something?" is only an opening.
        if (i === l.steps.length - 1) expect(s.text, at).not.toContain('?');
        if (s.view) expect($(`show-${s.view}`), `${at}: ${s.view}`).not.toBeNull();
      }
    }
    // Two steps in a row never point at the same thing.
    for (const l of course()) l.steps.slice(1).forEach((s, i) => expect(s.target ?? 'none', `${l.id}, step ${i + 2}`).not.toBe(l.steps[i].target));
  });

  it('what only the questions told is in the steps', async () => {
    realLessons = true;
    await board();
    const say = (id: string, n: number) => course().find((l) => l.id === id)!.steps[n - 1].text.replace(/<[^>]*>/g, '');
    expect(say('first-task', 1)).toContain('it starts when the queue runs and a slot is free');
    expect(say('board-decisions', 1)).toMatch(/how many things wait on you, and it goes down as you answer\. Work in progress is under Queue\./);
    expect(say('questions', 4)).toContain('there is no hurry: an open question holds only that task and the ones that depend on it, and the rest of the queue goes on.');
    expect(say('review-push', 4)).toContain('unless you turn on automatic push in the settings, nothing leaves your machine before you say so');
  });

  it.each([960, 1440])('on the demo board at %i px every step marks an element that is shown, in the view it names', async (w) => {
    width = w;
    const D = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;
    realLessons = true;
    demo = true;
    queue = D.fromRelative(D.snapshot().data['queue.json'], Date.now());
    await board('#view=learn');
    for (const l of course()) {
      (window as any).QueueLearn.open(l.id);
      for (const [i, s] of l.steps.entries()) {
        await settle();
        const at = `${l.id}, step ${i + 1}`;
        expect(step(), at).toBe(`Step ${i + 1} of ${l.steps.length}`);
        expect($('learn-hint').hidden, at).toBe(true);
        expect(marked().length, at).toBe(s.target ? 1 : 0);
        for (const e of marked()) expect((e as any).checkVisibility(), at).toBe(true);
        expect(document.activeElement, at).toBe(by('next'));
        if (s.view) expect($(`show-${s.view}`).getAttribute('aria-selected'), at).toBe('true');
        if (l.id === 'board-decisions' && i === 2) expect(text(marked()[0])).toContain('As recommended');
        by('next').click();
      }
    }
    expect(text($('learn-progress-text'))).toBe('4 of 4 lessons done');
  });

  it('below 1200 px a step into a question opens its card, and one the user has open is left alone', async () => {
    const D = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;
    realLessons = true;
    demo = true;
    width = 960;
    queue = D.fromRelative(D.snapshot().data['queue.json'], Date.now());
    const cards = () => [...$('board').querySelectorAll<HTMLElement>('.decide-card')].map((c) => c.dataset.key);
    await board('#view=learn&lesson=board-decisions', { [AT]: '{"lesson":"board-decisions","step":1}' });
    expect(cards()).toEqual([]);
    expect(marked()).toEqual([$('board').querySelector('.decide-inbox')]);
    by('next').click();
    expect(cards()).toHaveLength(1);
    expect(marked()[0].closest('.decide-card')).not.toBeNull();
    const first = cards();
    $('board').querySelector<HTMLElement>('[data-focus="decide-next"]')!.click();
    const own = cards();
    expect(own).not.toEqual(first);
    (window as any).QueueLearn.open('questions');
    expect(cards()).toEqual(own);
  });

  it('without a question to open the step still shows its text, and points at nothing', async () => {
    realLessons = true;
    demo = true;
    width = 960;
    await board('#view=learn&lesson=questions');
    for (const s of course().find((l) => l.id === 'questions')!.steps.slice(0, 3)) {
      expect(text(card().querySelector('.learn-text'))).toBe(s.text.replace(/<[^>]*>/g, ''));
      expect(marked()).toEqual([]);
      expect(text($('learn-hint'))).toBe('This is not on the board right now.');
      by('next').click();
    }
  });

  it('a place saved on the question a lesson used to end with opens its last step', async () => {
    realLessons = true;
    for (const [id, old] of [['first-task', 5], ['board-decisions', 4], ['questions', 4], ['review-push', 4]] as const) {
      await board(`#view=learn&lesson=${id}`, { [AT]: `{"lesson":"${id}","step":${old}}`, [DONE]: `{"${id}":{"done":true,"t":1}}` });
      expect(step(), id).toBe(`Step ${old} of ${old}`);
      expect(text(by('next')), id).toBe('Finish');
      by('list').click();
      expect(text(by(`lesson:${id}`)), id).toContain('Done');
    }
  });

  it('only Show me and Not now look like buttons in the demo offer', async () => {
    queue = { ...EXAMPLE, tasks: [] };
    offer = true;
    await board();
    const T = (window as any).QueueDemo.TEXTS;
    const row = [...$('board').querySelectorAll('.demo-offer-buttons button')];
    expect(row.filter((b) => b.classList.contains('button')).map(text)).toEqual([T.show, T.notNow]);
    expect(row.filter((b) => b.classList.contains('link-button')).map(text)).toEqual([LINK, T.never]);
  });

  it('the help, the card on an empty queue and the demo offer all open the lesson list', async () => {
    const closed = () => expect(card().hidden).toBe(true);
    const opened = () => {
      expect(text($('learn-title'))).toBe('Learn Ravenseat');
      expect(location.hash).toBe('#view=learn');
      expect(card().contains(document.activeElement)).toBe(true);
    };
    queue = { ...EXAMPLE, tasks: [] };
    offer = true;
    await board();
    buttonIn($('board'), 'How to use the board').click();
    closed();
    buttonIn($('panel'), LINK).click();
    expect($('panel').hidden).toBe(true);
    opened();
    for (const at of ['.onboarding', '.demo-offer']) {
      await board();
      closed();
      buttonIn($('board').querySelector(at)!, LINK).click();
      opened();
      expect(sent, 'nothing switches by itself').toEqual([]);
    }
  });
  /* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
});

describe('The Other projects list (PROJECTS-GLANCE-1)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const NOW = Date.parse('2026-12-23T12:00:00Z');
  const HOUR = 3_600_000;
  const ago = (ms: number) => new Date(NOW - ms).toISOString();

  // The page's own script on a small page: el() from core.js, and what it uses of the other scripts.
  const source = (f: string) => readFileSync(join(CLIENT, 'board', f), 'utf8');
  function page(rows: unknown) {
    document.body.innerHTML = '<div id="panel"></div>';
    const panel = document.getElementById('panel') as HTMLElement;
    const copied: string[] = [];
    const t: any = { data: { otherProjects: rows } };
    const given: Record<string, unknown> = {
      t, panel, copied,
      showPanel: () => undefined, closePanel: () => undefined, openSettings: async () => undefined,
      icon: () => document.createElement('i'),
      age: (iso: string) => `${(NOW - Date.parse(iso)) / HOUR} h`,
      checksCopy: (command: string) => Object.assign(document.createElement('button'), { textContent: 'Copy', onclick: () => copied.push(command) }),
      // A page that asks a server fails the test.
      api: () => { throw new Error('the list asked the server'); },
      fetch: () => { throw new Error('the list asked the server'); },
    };
    const code = [/^function el\([\s\S]*?^\}/m.exec(source('core.js'))![0], source('projectsGlance.js'), 'return { otherProjectsLink, openOtherProjects };'].join('\n');
    return { panel, copied, ...(new Function(...Object.keys(given), code)(...Object.values(given)) as { otherProjectsLink: () => HTMLElement | null; openOtherProjects: () => void }) };
  }
  const rowOf = (name: string, over: object = {}) => ({
    name, folder: `C:\\work\\${name}`, waiting: 2, since: ago(3 * HOUR), running: 1, stopped: false, port: null, written: ago(HOUR), active: true, gone: false, command: 'ravenseat board open', ...over,
  });

  it('the entry is hidden when there are no other projects, and is in Settings when there are', () => {
    for (const rows of [undefined, [], null]) expect(page(rows).otherProjectsLink()).toBeNull();
    expect(page([rowOf('beta'), rowOf('gamma', { waiting: 0, since: null })]).otherProjectsLink()?.textContent).toBe('Other projects: 1 waiting on you');
    expect(page([rowOf('beta', { waiting: 0, since: null })]).otherProjectsLink()?.textContent).toBe('Other projects');
    expect(source('settings.js')).toMatch(/function settingsLinks\(\)[\s\S]{0,300}otherProjectsLink\(\)/);
    expect(boardScripts()).toContain('board/projectsGlance.js');
    expect(readFileSync(join(CLIENT, '..', 'queue-board.mjs'), 'utf8')).toContain("'projectsGlance.js',");
  });

  it('the list shows each project in the order given, with text only as text', () => {
    const p = page([rowOf('beta', { stopped: true }), rowOf('<img src=x>', { waiting: 0, since: null, active: false }), rowOf('gone', { active: false, gone: true })]);
    p.openOtherProjects();
    const rows = [...p.panel.querySelectorAll('li')].map((x) => x.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe('beta2 waiting for 3 hLast seen 1 h ago · 1 running · stoppedC:\\work\\betaravenseat board open Copy');
    expect(rows[1]).toContain('<img src=x>Nothing waitingNot active');
    expect(rows[2]).toContain('Not active: the folder is gone');
    expect(p.panel.querySelector('img')).toBeNull();
  });

  it('has no action that changes another project: Copy is the only control on a row, and nothing is asked or sent', () => {
    const p = page([rowOf('beta')]);
    p.openOtherProjects();
    const controls = [...p.panel.querySelectorAll('li button, li a, li input, li select, li form')] as HTMLElement[];
    expect(controls.map((c) => c.textContent)).toEqual(['Copy']);
    controls[0].click();
    expect(p.copied).toEqual(['ravenseat board open']);
    // The rest of the page: back and close.
    expect(p.panel.querySelectorAll('button')).toHaveLength(3);
    // The server has no route for it either: the list is only in the state.
    const api = join(CLIENT, 'api');
    for (const f of readdirSync(api)) expect(readFileSync(join(api, f), 'utf8'), f).not.toMatch(/projectsGlance|otherProjects/);
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});
