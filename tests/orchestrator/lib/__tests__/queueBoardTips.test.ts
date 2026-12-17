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
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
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
