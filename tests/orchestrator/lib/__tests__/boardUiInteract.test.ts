/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiInteract.test.ts: board UI tests in one jsdom window: interaction: the selection menu, search, the palette,
// menus, features, folds and hover and empty states.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardSelectionMenu', () => {
  // =============================================================
  // queueBoardSelectionMenu.test.ts: the selection menu for bulk actions (board step B23).
  //
  // What the tests prove:
  //   - on a wide screen with a mouse the selection is a narrow vertical menu (role=menu) anchored next to the
  //     checkbox that was checked last, with the count on top, the actions as menu rows in the same order and under the
  //     same conditions as the old bottom bar, a separator and "Clear selection" last,
  //   - the menu flips left near the right edge and up near the bottom, is clamped inside the viewport, never covers
  //     the checkbox it came from, follows the next checked box and moves with scrolling,
  //   - the keyboard: arrows, Home and End move between the rows, Esc closes the menu and puts focus back on the
  //     checkbox, a second Esc clears the selection as before, and Shift+F10 on a card opens the menu again,
  //   - the checkbox is visible by default on markable cards (no opacity 0) and the header makes room for it,
  //   - narrow screens and touch keep the bottom bar (role=toolbar, the room under the board) with the same actions.
  // The whole board runs in jsdom with a small synthetic queue; the geometry is stubbed (jsdom has no layout).
  // =============================================================
  beforeAll(() => {
    resetBoardWindow();
    placeRects();
  });

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  const NOW = Date.now();
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const ahead = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);

  const task = (id: string, own: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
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
    added_at: ago(600),
    ...own,
  });

  /** EX-1 and EX-2 ready, EX-3 on hold, EX-5 and EX-6 in the batch queue. */
  function makeQueue() {
    return {
      created: ago(1000),
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', { value: 9 }),
        task('EX-2', { value: 7 }),
        task('EX-3', { parked: { reason: 'vendor', to: ahead(5), by: 'owner' } }),
        task('EX-5', { batched: true, content_min: 10 }),
        task('EX-6', { batched: true, content_min: 10 }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  const w = window as any;
  /** The media query answer: `narrow` makes the bar layout's query match. */
  let narrow = false;

  beforeAll(async () => {
    const state = {
      version: 'v1',
      data: {
        ...T.board(makeQueue(), { blockedColumn: true }),
        boardSwitches: { blockedColumn: true },
        gitError: null,
        logo: false,
      },
    };
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = (q: string) => ({
          matches: narrow && /max-width|hover: none/.test(q),
          media: q,
          addEventListener() {},
          removeEventListener() {},
        });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : { ok: true, changes: [], version: 'v1' },
        });
      },
    });
    await flush();
    for (const d of document.querySelectorAll('details')) {
      (d as HTMLDetailsElement).open = true;
      d.dispatchEvent(new Event('toggle'));
    }
    await flush();
  }, 60_000);

  const line = () => document.getElementById('optionLine') as HTMLElement;
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"][data-markable]`) as HTMLElement;
  const box = (id: string) => card(id).querySelector('.mark-box') as HTMLElement;
  const input = (id: string) => box(id).querySelector('input') as HTMLInputElement;
  const labels = () =>
    [...line().querySelectorAll('[role="menuitem"], [role="toolbar"] button')].map((b) => b.textContent?.trim());

  /** A DOMRect-like box at (left, top) with the size. */
  const rect = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {},
  });

  /**
   * Places the checkbox of `id` on screen (jsdom has no layout). Keyed on the card id, not the node: a card can be
   * rebuilt when it is marked (the batch group), and the new node has the same place, as in a browser.
   */
  const boxAt = new Map<string, ReturnType<typeof rect>>();
  function placeBox(id: string, left: number, top: number) {
    boxAt.set(id, rect(left, top, 24, 36));
  }
  const plainRect = w.HTMLElement.prototype.getBoundingClientRect;
  // Set after resetBoardWindow() (which puts the prototypes back) and before the mount, as at import in the old file.
  const placeRects = () => {
    w.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList.contains('mark-box')) {
        const r = boxAt.get((this.closest('.summary') as HTMLElement)?.dataset.id ?? '');
        if (r) return r;
      }
      return plainRect.call(this);
    };
  };

  const MENU_W = 240;
  const MENU_H = 300;
  function viewport(width: number, height: number) {
    w.innerWidth = width;
    w.innerHeight = height;
  }

  /** Checks the box like a click would (the change event the board listens to). */
  function check(id: string, on = true) {
    const i = input(id);
    if (i.checked !== on) i.click();
  }

  const px = (v: string) => parseFloat(v);

  function clearAll() {
    document.body.focus();
    for (const id of ['EX-1', 'EX-2', 'EX-3', 'EX-5', 'EX-6']) if (card(id) && input(id).checked) input(id).click();
  }

  beforeEach(() => {
    narrow = false;
    viewport(1440, 900);
    clearAll();
    (line() as any).getBoundingClientRect = () => rect(0, 0, MENU_W, MENU_H);
    for (const [i, id] of ['EX-1', 'EX-2', 'EX-3', 'EX-5', 'EX-6'].entries()) placeBox(id, 40, 120 + i * 100);
  });

  describe('B23: the selection menu on a wide screen', () => {
    it('is a vertical menu with the count on top, the actions in order, a separator and Clear selection last', () => {
      check('EX-1');
      const l = line();
      expect(l.hidden).toBe(false);
      expect(l.classList.contains('as-menu')).toBe(true);
      const menu = l.querySelector('[role="menu"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.getAttribute('aria-orientation')).not.toBe('horizontal');
      expect(l.querySelector('.option-tall')?.textContent).toMatch(/^1 selected · /);
      expect(labels()).toEqual([
        'Move to project',
        'Feature',
        'Put on hold',
        'Move as block',
        'Add to batch queue',
        'Label',
        'Clear selection',
      ]);
      // The separator sits right before "Clear selection".
      const kids = [...menu.children];
      const clear = kids.findIndex((k) => k.textContent === 'Clear selection');
      expect(kids[clear - 1].getAttribute('role')).toBe('separator');
      // The menu layout needs no room under the board (that is for the bar).
      expect(document.body.classList.contains('with-option-line')).toBe(false);
    });

    it('opens to the right of the box that was checked last, with its top at the box top', () => {
      placeBox('EX-1', 40, 200);
      check('EX-1');
      expect(px(line().style.left)).toBe(40 + 24 + 4);
      expect(px(line().style.top)).toBe(200);
    });

    it('follows the next checked box, also in another column', () => {
      check('EX-1');
      placeBox('EX-5', 700, 300);
      check('EX-5');
      expect(px(line().style.left)).toBe(700 + 24 + 4);
      expect(px(line().style.top)).toBe(300);
    });

    it('flips left near the right edge and never covers the box', () => {
      placeBox('EX-2', 1300, 200);
      check('EX-2');
      const left = px(line().style.left);
      expect(left).toBe(1300 - 4 - MENU_W);
      expect(left + MENU_W).toBeLessThanOrEqual(1300);
    });

    it('flips up near the bottom', () => {
      placeBox('EX-1', 40, 800);
      check('EX-1');
      expect(px(line().style.top)).toBe(800 + 36 - MENU_H);
    });

    it('is clamped inside a small viewport', () => {
      viewport(800, 400);
      placeBox('EX-1', 40, 100);
      check('EX-1');
      const top = px(line().style.top);
      const left = px(line().style.left);
      expect(top).toBeGreaterThanOrEqual(8);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + MENU_W).toBeLessThanOrEqual(800 - 8);
      // Taller than the viewport: it starts at the top edge and scrolls inside (max-height in board.css).
      expect(top).toBe(8);
    });

    it('moves with scrolling and resizing', () => {
      placeBox('EX-1', 40, 200);
      check('EX-1');
      placeBox('EX-1', 40, 150);
      document.dispatchEvent(new Event('scroll'));
      expect(px(line().style.top)).toBe(150);
      placeBox('EX-1', 60, 150);
      window.dispatchEvent(new Event('resize'));
      expect(px(line().style.left)).toBe(60 + 24 + 4);
    });

    it('shows the same actions under the same conditions as before', () => {
      check('EX-3'); // on hold: "Take off hold" after "Put on hold"
      expect(labels()).toEqual([
        'Move to project',
        'Feature',
        'Put on hold',
        'Take off hold',
        'Move as block',
        'Add to batch queue',
        'Label',
        'Clear selection',
      ]);
      clearAll();
      check('EX-5');
      check('EX-6'); // all in the batch queue, two or more: take out and pack, not add
      expect(labels()).toEqual([
        'Move to project',
        'Feature',
        'Put on hold',
        'Move as block',
        'Take out of batch queue',
        'Pack into track',
        'Label',
        'Clear selection',
      ]);
      clearAll();
      check('EX-1');
      check('EX-5'); // mixed: add and take out
      expect(labels()).toContain('Add to batch queue');
      expect(labels()).toContain('Take out of batch queue');
      expect(labels()).not.toContain('Pack into track');
    });

    it('a menu row opens the bulk dialog as before', () => {
      check('EX-1');
      const row = [...line().querySelectorAll('[role="menuitem"]')].find(
        (b) => b.textContent === 'Label',
      ) as HTMLButtonElement;
      row.click();
      expect(document.getElementById('bulk-background')?.hidden).toBe(false);
      // Close the dialog again (its own Esc).
      document.getElementById('bulk')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
  });

  describe('B23: the keyboard in the menu', () => {
    const key = (target: Element, k: string, extra: KeyboardEventInit = {}) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));

    it('arrows, Home and End move between the rows, with one tab stop', () => {
      check('EX-1');
      const rows = [...line().querySelectorAll('[role="menuitem"]')] as HTMLElement[];
      expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1);
      rows[0].focus();
      key(rows[0], 'ArrowDown');
      expect(document.activeElement).toBe(rows[1]);
      key(rows[1], 'ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      key(rows[0], 'ArrowUp'); // wraps to the last
      expect(document.activeElement).toBe(rows[rows.length - 1]);
      key(rows[rows.length - 1], 'Home');
      expect(document.activeElement).toBe(rows[0]);
      key(rows[0], 'End');
      expect(document.activeElement).toBe(rows[rows.length - 1]);
    });

    it('Esc closes the menu and puts focus back on the checkbox; a second Esc clears the selection', () => {
      check('EX-1');
      check('EX-2');
      const first = line().querySelector('[role="menuitem"]') as HTMLElement;
      first.focus();
      key(first, 'Escape');
      expect(line().hidden).toBe(true);
      expect(document.activeElement).toBe(input('EX-2'));
      expect(card('EX-1').classList.contains('marked')).toBe(true);
      key(input('EX-2'), 'Escape');
      expect(card('EX-1').classList.contains('marked')).toBe(false);
      expect(card('EX-2').classList.contains('marked')).toBe(false);
    });

    it('Shift+F10 on a card opens the closed menu again and focuses the first row', () => {
      check('EX-1');
      const first = line().querySelector('[role="menuitem"]') as HTMLElement;
      first.focus();
      key(first, 'Escape');
      expect(line().hidden).toBe(true);
      const title = card('EX-1').querySelector('.summary-button') as HTMLElement;
      title.focus();
      key(title, 'F10', { shiftKey: true });
      expect(line().hidden).toBe(false);
      expect(document.activeElement).toBe(line().querySelector('[role="menuitem"]'));
    });

    it('Clear selection empties the selection and focus goes back to the checkbox', () => {
      check('EX-1');
      const clear = [...line().querySelectorAll('[role="menuitem"]')].pop() as HTMLButtonElement;
      clear.focus();
      clear.click();
      expect(card('EX-1').classList.contains('marked')).toBe(false);
      expect(line().hidden).toBe(true);
      expect(document.activeElement).toBe(input('EX-1'));
    });
  });

  describe('B23: narrow screens and touch keep the bottom bar', () => {
    it('below 600 px the selection is the bottom bar with the same actions', () => {
      check('EX-1');
      narrow = true;
      window.dispatchEvent(new Event('resize'));
      const l = line();
      expect(l.classList.contains('as-menu')).toBe(false);
      expect(l.querySelector('[role="menu"]')).toBeNull();
      expect(l.querySelector('[role="toolbar"]')).not.toBeNull();
      expect(l.style.left).toBe('');
      expect(l.style.top).toBe('');
      expect(document.body.classList.contains('with-option-line')).toBe(true);
      expect(labels()).toEqual([
        'Move to project',
        'Feature',
        'Put on hold',
        'Move as block',
        'Add to batch queue',
        'Label',
        'Clear selection',
      ]);
      // Back to wide: the menu again, and the room under the board goes.
      narrow = false;
      window.dispatchEvent(new Event('resize'));
      expect(line().classList.contains('as-menu')).toBe(true);
      expect(document.body.classList.contains('with-option-line')).toBe(false);
    });
  });

  describe('B23: the checkbox is visible by default', () => {
    /** Every top-level and nested rule as selector and body. */
    const rules = () => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

    it('no rule hides the box on markable cards (no opacity 0 on .mark-box)', () => {
      const hiding = rules().filter((r) => /\.mark-box/.test(r.sel) && /opacity:\s*0\s*;/.test(r.body));
      expect(hiding).toEqual([]);
    });

    it('the box has room from the card edge, and the header makes room for it outside select mode too', () => {
      const base = rules().find((r) => r.sel === '.mark-box')!;
      expect(base.body).toMatch(/left:\s*var\(--distance-xs\)/);
      const header = rules().find((r) => r.sel === '.summary[data-markable] .summary-header');
      expect(header).toBeDefined();
      // From the spacing tokens (a calc of two since B7 gave the card 12 px padding).
      expect(header!.body).toMatch(/padding-left:\s*(calc\()?var\(--distance-/);
    });

    it('the target stays 24 x 36 on a mouse and 44 on touch', () => {
      const base = rules().find((r) => r.sel === '.mark-box')!;
      expect(base.body).toMatch(/width:\s*var\(--distance-lg\)/);
      expect(base.body).toMatch(/height:\s*calc\(var\(--distance-lg\) \+ var\(--distance-sm\) \+ var\(--distance-xs\)\)/);
      const touch = css.match(/@media \(hover: none\) \{\s*\.mark-box \{([^}]*)\}/);
      expect(touch).not.toBeNull();
      expect(touch![1]).toMatch(/width:\s*44px/);
      expect(touch![1]).toMatch(/height:\s*44px/);
    });

    it('the menu rows are 36 px on a mouse and 44 px on touch, on surface tokens', () => {
      const item = rules().find((r) => r.sel === '.option-item')!;
      expect(item).toBeDefined();
      expect(item.body).toMatch(/min-height:\s*36px/);
      expect(css).toMatch(/@media \(pointer: coarse\) \{[^@]*\.option-item[^{]*\{[^}]*min-height:\s*44px/);
      const menu = rules().find((r) => r.sel === '.optionLine.as-menu')!;
      expect(menu.body).toMatch(/background:\s*var\(--color-surface-container-lowest\)/);
      expect(menu.body).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });
});

describe('queueBoardSearch', () => {
  // =============================================================
  // queueBoardSearch.test.ts: the structured search in the board's search box (roadmap 0ø J6, board.structuredSearch).
  //
  // Locks: class:D and status:blocked filter the built cards (the card carries open_block and cost_usd, so block: and
  // cost> work on the real board data); plain words search as before; the box is a combobox with a listbox of
  // suggestions (aria-expanded, aria-activedescendant), Arrow Down marks and Enter takes a suggestion; Esc closes the list
  // and keeps the text; an unknown field shows a hint (also in a live region) and empties nothing; board.structuredSearch
  // off: no roles, no list, and class:d is plain text again.
  // The whole board runs in jsdom with a small synthetic queue.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    board: (queue: unknown, option?: unknown) => any;
  };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id,
    title,
    domain: `d-${id}`,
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
    added_at: old,
    ...extra,
  });
  const queue = {
    created: old,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-1', 'Streak counter', { class: 'D' }),
      task('EX-2', 'Offline sync', { cost: { usd: 2.5 } }),
      task('EX-3', 'Billing page', { class: 'D+' }),
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const press = (key: string, target: Element) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  let state: any;
  const display: Record<string, boolean> = {
    titleCount: true,
    shortcuts: true,
    quickFilters: true,
    palette: true,
    structuredSearch: true,
  };

  beforeAll(async () => {
    const data = {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      boardDisplay: display,
    };
    state = { version: 'v1', data };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/boardSearch.js', 'board/'],
      skip: ['key'],
      before() {
        sessionStorage.clear();
        history.replaceState(null, '', `${location.pathname}#key=testKey&view=flat`);
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : { ok: true, message: 'ok', info: [] },
        });
      },
    });
    await flush();
  }, 60_000);

  const box = () => $('search') as HTMLInputElement;
  /** Types into the search box and waits for the board's 150 ms search delay. */
  const type = async (text: string) => {
    box().focus();
    box().value = text;
    box().setSelectionRange(text.length, text.length);
    box().dispatchEvent(new Event('input', { bubbles: true }));
    await wait(200);
  };
  /** The ids of the built cards the search does not hide. */
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>('.summary[data-id]')]
      .filter((e) => !e.closest('[hidden]'))
      .map((e) => e.dataset.id)
      .sort();

  afterEach(async () => {
    display.structuredSearch = true;
    await type('');
    box().blur();
  });

  describe('J6 structured search on the board', () => {
    it('the card carries the fields the search needs', () => {
      const all = Object.values(state.data.columns).flat() as any[];
      expect(all.find((k) => k.id === 'EX-2').cost_usd).toBe(2.5);
      expect(all.find((k) => k.id === 'EX-1')).toHaveProperty('open_block', null);
    });

    it('class:d filters exactly, cost>1 takes the measured cost, plain words as before', async () => {
      expect(shown()).toEqual(['EX-1', 'EX-2', 'EX-3']);
      await type('class:d');
      expect(shown()).toEqual(['EX-1']);
      await type('cost>1');
      expect(shown()).toEqual(['EX-2']);
      await type('billing');
      expect(shown()).toEqual(['EX-3']);
    });

    it('the box is a combobox: suggestions in a listbox, Arrow Down marks, Enter takes it', async () => {
      await type('cla');
      expect(box().getAttribute('role')).toBe('combobox');
      expect(box().getAttribute('aria-controls')).toBe('search-suggest');
      expect(box().getAttribute('aria-expanded')).toBe('true');
      const options = [...$('search-suggest').querySelectorAll('[role="option"]')].map((o) => o.textContent);
      expect(options).toEqual(['class:']);
      press('ArrowDown', box());
      expect(box().getAttribute('aria-activedescendant')).toBe('search-option-0');
      expect($('search-option-0').getAttribute('aria-selected')).toBe('true');
      press('Enter', box());
      expect(box().value).toBe('class:');
      // Now the values: the classes on the board.
      const values = [...$('search-suggest').querySelectorAll('[role="option"]')].map((o) => o.textContent);
      expect(values).toEqual(['class:K', 'class:D', 'class:D+']);
    });

    it('Esc closes the list and keeps the text', async () => {
      await type('stat');
      expect($('search-help').hidden).toBe(false);
      press('Escape', box());
      expect($('search-help').hidden).toBe(true);
      expect(box().getAttribute('aria-expanded')).toBe('false');
      expect(box().value).toBe('stat');
    });

    it('an unknown field shows a hint, also for a screen reader, and empties nothing', async () => {
      await type('colour:red');
      expect($('search-hint').textContent).toContain('colour');
      expect($('search-hint-live').textContent).toContain('colour');
      expect(shown()).toEqual(['EX-1', 'EX-2', 'EX-3']);
    });

    it('board.structuredSearch off: no roles, no list, class:d is plain text', async () => {
      display.structuredSearch = false;
      await type('class:d');
      expect(box().hasAttribute('role')).toBe(false);
      expect($('search-help').hidden).toBe(true);
      expect(shown()).toEqual([]);
    });
  });
});

describe('queueBoardPalette', () => {
  // =============================================================
  // queueBoardPalette.test.ts: the command palette, Ctrl+K (roadmap 0ø J7, plans/jira-vurdering-2026-11-18.md proposal 7,
  // owner answer 4: navigate, open and copy the command only).
  //
  // Locks: Ctrl+K opens a modal dialog with a combobox and a listbox (aria roles, aria-activedescendant), focus in the
  // field; Esc closes and focus goes back; Tab stays inside (focus trap); typing filters views, tasks (id and title) and
  // settings (from the registry, with the explanation); the arrows move the active option; Enter on a view opens it,
  // Enter on a task opens its card through the J2 deep link (#view=…&task=…), Enter on a setting opens Settings on it;
  // Shift+Enter and the Copy button copy the ravenseat command and change nothing (no write call); Ctrl+K never fires in
  // a text field, and board.shortcuts off or board.palette off turns it off.
  // The whole board runs in jsdom with a small synthetic queue.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const task = (id: string, title: string) => ({
    id,
    title,
    domain: `d-${id}`,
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
    added_at: old,
  });
  const queue = {
    created: old,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('EX-1', 'Streak counter'), task('EX-2', 'Offline sync'), task('EX-3', 'Billing page')],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const press = (key: string, target: Element = document.activeElement ?? document.body, extra: object = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  const ctrlK = (target: Element = document.activeElement ?? document.body) => press('k', target, { ctrlKey: true });

  let state: any;
  const display: Record<string, boolean> = { titleCount: true, shortcuts: true, quickFilters: true, palette: true, structuredSearch: true };
  const posts: string[] = [];
  const copied: string[] = [];
  let settingsFetches = 0;

  beforeAll(async () => {
    const data = { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), boardSwitches: KK.boardSwitches(KK.STANDARD, null), boardDisplay: display };
    state = { version: 'v1', data };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      skip: ['key'],
      before() {
        sessionStorage.clear();
        history.replaceState(null, '', `${location.pathname}#key=testKey&view=flat`);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => void copied.push(s) }, configurable: true });
        w.fetch = async (filePath: string, init?: { method?: string }) => {
          if (init?.method === 'POST') posts.push(filePath);
          if (filePath.startsWith('/api/settings')) settingsFetches++;
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/settings')
                  ? {
                      ok: true,
                      registry: {
                        categories: [
                          {
                            id: 'board',
                            title: 'Board and advice',
                            rows: [
                              { key: 'board.titleCount', category: 'board', type: 'onoff', title: 'Count in the tab title', explanation: 'The browser tab title starts with the number of decisions.', valueText: 'on', standardText: 'on' },
                            ],
                          },
                        ],
                      },
                    }
                  : { ok: true, message: 'ok', info: [] },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  const box = () => $('palette');
  const isOpen = () => !$('palette-background').hidden;
  const field = () => box().querySelector('input[role="combobox"]') as HTMLInputElement;
  const options = () => [...box().querySelectorAll('[role="option"]')] as HTMLElement[];
  async function type(text: string) {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
  }
  async function closeIfOpen() {
    if (isOpen()) press('Escape', field());
    await flush();
  }

  beforeEach(async () => {
    display.shortcuts = true;
    display.palette = true;
    await closeIfOpen();
    (document.activeElement as HTMLElement | null)?.blur?.();
  });

  describe('opening and closing', () => {
    it('Ctrl+K opens a modal dialog with a combobox and a listbox; focus is in the field', async () => {
      const from = $('show-flat');
      from.focus();
      ctrlK(from);
      await flush();
      expect(isOpen()).toBe(true);
      expect(box().getAttribute('role')).toBe('dialog');
      expect(box().getAttribute('aria-modal')).toBe('true');
      expect(document.activeElement).toBe(field());
      const list = box().querySelector('[role="listbox"]') as HTMLElement;
      expect(field().getAttribute('aria-controls')).toBe(list.id);
      expect(field().getAttribute('aria-expanded')).toBe('true');
      expect(options().length).toBeGreaterThan(0);
      expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
    });

    it('Esc closes it and focus goes back to where it was', async () => {
      const from = $('show-flat');
      from.focus();
      ctrlK(from);
      await flush();
      press('Escape', field());
      await flush();
      expect(isOpen()).toBe(false);
      expect(document.activeElement).toBe(from);
    });

    it('Tab stays inside the dialog', async () => {
      ctrlK(document.body);
      await flush();
      const last = [...box().querySelectorAll('button')].pop() as HTMLButtonElement;
      last.focus();
      press('Tab', last);
      expect(box().contains(document.activeElement)).toBe(true);
    });

    it('never fires inside a text field, and is off with board.shortcuts or board.palette off', async () => {
      const search = $('search') as HTMLInputElement;
      search.focus();
      ctrlK(search);
      await flush();
      expect(isOpen()).toBe(false);
      display.shortcuts = false;
      ctrlK(document.body);
      await flush();
      expect(isOpen()).toBe(false);
      display.shortcuts = true;
      display.palette = false;
      ctrlK(document.body);
      await flush();
      expect(isOpen()).toBe(false);
    });
  });

  describe('finding and going', () => {
    it('finds a task by id and by a word of its title, and a view by name', async () => {
      ctrlK(document.body);
      await flush();
      await type('ex-2');
      expect(options()[0].textContent).toContain('EX-2');
      await type('billing');
      expect(options()[0].textContent).toContain('EX-3');
      await type('statistics');
      expect(options()[0].textContent).toContain('Statistics');
    });

    it('finds a setting by its explanation and shows the command behind each item', async () => {
      ctrlK(document.body);
      await flush();
      await type('tab title');
      const o = options().find((x) => x.textContent!.includes('Count in the tab title'));
      expect(o).toBeTruthy();
      expect(o!.textContent).toContain('ravenseat settings board.titleCount');
      expect(settingsFetches).toBeGreaterThan(0);
    });

    it('the arrows move the active option', async () => {
      ctrlK(document.body);
      await flush();
      await type('');
      const first = options()[0].id;
      press('ArrowDown', field());
      expect(field().getAttribute('aria-activedescendant')).toBe(options()[1].id);
      expect(options()[1].getAttribute('aria-selected')).toBe('true');
      press('ArrowUp', field());
      expect(field().getAttribute('aria-activedescendant')).toBe(first);
    });

    it('Enter on a task opens its card through the deep link', async () => {
      ctrlK(document.body);
      await flush();
      await type('EX-3');
      press('Enter', field());
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await flush();
      expect(isOpen()).toBe(false);
      expect(location.hash).toContain('task=EX-3');
      expect($('panel').hidden).toBe(false);
      expect($('panel').textContent).toContain('EX-3');
      press('Escape', document.body);
      await flush();
    });

    it('Enter on a view opens it', async () => {
      ctrlK(document.body);
      await flush();
      await type('project lanes');
      press('Enter', field());
      await flush();
      expect($('show-lanes').getAttribute('aria-selected')).toBe('true');
      $('show-flat').click();
      await flush();
    });

    it('Shift+Enter and the Copy button copy the command and write nothing', async () => {
      posts.length = 0;
      copied.length = 0;
      ctrlK(document.body);
      await flush();
      await type('EX-1');
      press('Enter', field(), { shiftKey: true });
      await flush();
      expect(copied).toEqual(['ravenseat info EX-1']);
      expect(isOpen()).toBe(true);
      const copy = [...box().querySelectorAll('button')].find((b) => b.textContent === 'Copy command') as HTMLButtonElement;
      copy.click();
      await flush();
      expect(copied).toEqual(['ravenseat info EX-1', 'ravenseat info EX-1']);
      expect(posts).toEqual([]);
    });

    it('says so when nothing matches', async () => {
      ctrlK(document.body);
      await flush();
      await type('zzzz nothing');
      expect(options()).toHaveLength(0);
      expect(box().textContent).toContain('Nothing matches');
    });
  });

  describe('one palette per room (the Plans command line in plans/work.js also takes Ctrl+K)', () => {
    // The real plans/work.js, installed with a small stand-in for the helpers plans.js hands it; `inPlans` is the room.
    let inPlans = false;
    const plansOpen = () =>
      [...document.querySelectorAll('input')].some((i) => /Jump to an area/.test(i.placeholder) && !i.closest('[hidden]'));
    beforeAll(() => {
      (0, eval)(clientSource('../lib/queuePlanView.js'));
      (0, eval)(clientSource('plans/work.js'));
      const room = document.createElement('div');
      document.body.append(room);
      (window as any).QueuePlans = { ...(window as any).QueuePlans, isPlans: () => inPlans };
      (window as any).QueuePlanWork.install({
        // The same contract as board/core.js el (the board's own stays inside its strict eval).
        el: (tag: string, attr: Record<string, any> = {}, ...kids: any[]) => {
          const e = document.createElement(tag);
          for (const [k, v] of Object.entries(attr ?? {})) {
            if (v == null || v === false) continue;
            if (k === 'class') e.className = v;
            else if (k === 'text') e.textContent = v;
            else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
            else e.setAttribute(k, v === true ? '' : v);
          }
          for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
          return e;
        },
        isPlans: () => inPlans,
        data: () => null,
        get() {},
        room,
        state: () => ({}),
        filterMenuOpen: () => false,
      });
    });
    const escape = () => document.activeElement && press('Escape', document.activeElement);

    it('in the queue rooms only the board palette opens', async () => {
      inPlans = false;
      ctrlK(document.body);
      await flush();
      expect(isOpen()).toBe(true);
      expect(plansOpen()).toBe(false);
      escape();
      await flush();
      expect(isOpen()).toBe(false);
    });

    it('in the Plans room only the Plans command line opens', async () => {
      inPlans = true;
      document.body.focus();
      ctrlK(document.body);
      await flush();
      expect(isOpen()).toBe(false);
      expect(plansOpen()).toBe(true);
      escape();
      await flush();
      inPlans = false;
    });
  });

  describe('the shortcut overview', () => {
    it('lists Ctrl K', async () => {
      (window as any).QueueKeys.open();
      await flush();
      expect($('keys').textContent).toContain('Command palette');
      (window as any).QueueKeys.close();
    });
  });
});

describe('queueBoardMenusOneJob', () => {
  // =============================================================
  // queueBoardMenusOneJob.test.ts: menus with one job (board step B28, UX review M1, M2, M3, C2 and X3).
  //
  // What the tests prove:
  //   - M1 / X3: the Filter menu holds only filters. "Pause" (a command that changes the queue for everyone) is gone from
  //     it and lives in the project's lane header, with the same write as before ({ type: 'pause', pid } to
  //     /api/action). The Filter menu points to the lane header with a view switch, never a command.
  //   - M2: a Filter section with nothing to choose (Plan entry with no plan entries) is not drawn, so no lone
  //     "Select all"; it comes back once there is something under it.
  //   - M3: every quick filter (a built-in row, in the Filter menu since QA-1d; before that in the Selection menu) has a
  //     short visible explanation as a second line (not only a tooltip), tied to the row with aria-describedby; the rows
  //     are 36 px on a mouse and 44 px on touch, in the on-surface text color like the B23 selection menu. The heading
  //     of your own saved filters is "Saved" and the empty line has the menu's side padding.
  //   - X3: "Waiting on me" is not a quick filter (the "Waiting on you" button at the top opens Decisions).
  //   - C2: the Checks header has one action ("Read again"); "Turn this tab off" is gone from it. A quiet line at the end
  //     of the view opens Settings on the existing Checks switch, which is where the tab is turned off.
  //   - The arrow keys move between the quick filter rows, and Esc closes the menu with focus back on Filter.
  // CSS rules are read from board.css (render tests do not work in jsdom); the behaviour runs the whole board in jsdom.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  // ---- A small CSS reader: top-level rules and rules inside one level of @media ---------------------------------------

  type Rule = { media: string | null; selectors: string[]; decl: Record<string, string> };

  function readRules(text: string): Rule[] {
    const rules: Rule[] = [];
    const surface = (content: string, media: string | null) => {
      let k = 0;
      while (k < content.length) {
        const start = content.indexOf('{', k);
        if (start < 0) break;
        const header = content.slice(k, start).trim();
        let depth = 0;
        let end = start;
        for (; end < content.length; end++) {
          if (content[end] === '{') depth++;
          else if (content[end] === '}' && --depth === 0) break;
        }
        const body = content.slice(start + 1, end);
        if (header.startsWith('@media')) surface(body, header);
        else if (!header.startsWith('@')) {
          const decl: Record<string, string> = {};
          for (const d of body.split(';')) {
            const colon = d.indexOf(':');
            if (colon > 0) decl[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
          }
          rules.push({ media, selectors: header.split(',').map((s) => s.trim()), decl });
        }
        k = end + 1;
      }
    };
    surface(text, null);
    return rules;
  }
  const rules = readRules(css);
  const base = (selector: string) =>
    Object.assign({}, ...rules.filter((r) => r.media === null && r.selectors.includes(selector)).map((r) => r.decl)) as Record<
      string,
      string
    >;
  const inMedia = (media: RegExp, selector: string) =>
    Object.assign(
      {},
      ...rules.filter((r) => r.media && media.test(r.media) && r.selectors.includes(selector)).map((r) => r.decl),
    ) as Record<string, string>;

  // ---- The board in jsdom ---------------------------------------------------------------------------------------------

  function makeQueue(withPlan = false) {
    const task = (id: string, extra: object = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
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
      ...extra,
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', withPlan ? { plan: 'PL-1' } : {}), task('EX-2')],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }
  function makeState(version: string, withPlan = false) {
    const data = { ...T.board(makeQueue(withPlan)), gitError: null, logo: false, checksPanel: true };
    // The project is in the register, so it can be paused (as a registered project on a real board).
    data.projects = data.projects.map((p: any) => (p.pid === 'ex' ? { ...p, movable: true } : p));
    return { version, data };
  }
  let state = makeState('v1');
  const posts: { url: string; body: any }[] = [];
  const report = { found: { kinds: [], ci: [] }, suggestions: [], categories: [] };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  /** Switches the queue view with its tab, as the owner does. */
  async function show(view: 'flat' | 'lanes') {
    $(`show-${view}`).click();
    await flush();
  }
  const closeFilter = () => {
    if (!$('filter-menu').hidden) $('filter-button').click();
  };
  const key = (target: Element, k: string) =>
    target.dispatchEvent(new (window as any).KeyboardEvent('keydown', { key: k, bubbles: true }));

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string, init?: any) => {
          if (init?.method === 'POST') posts.push({ url: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { report };
              if (filePath.startsWith('/api/settings')) return { error: 'not in this test' };
              if (filePath.startsWith('/api/task')) return { ok: true, mission: { text: '', path: null }, branch: null };
              return { ok: true };
            },
          };
        };
      },
    });
    await flush();
    // The board lands in the queue view for these tests (the data has no owner questions).
    await show('flat');
  }, 60_000);

  function openFilter() {
    if ($('filter-menu').hidden) $('filter-button').click();
    return $('filter-menu');
  }
  /** QA-1d: the quick filters and saved filters are the first two sections of the Filter menu (no Selection menu). */
  function openSelection() {
    return openFilter();
  }
  /** The Quick filters section (the old Selection menu's built-in rows). */
  const quickSection = (menu: HTMLElement) => menu.querySelectorAll('.filter-section')[0] as HTMLElement;

  describe('M2: a Filter section with nothing under it is not drawn', () => {
    it('no plan entries: no "Plan entry" section and no lone "Select all"', () => {
      const menu = openFilter();
      const titles = [...menu.querySelectorAll('.filter-section h3')].map((h) => h.textContent);
      expect(titles).toContain('Show');
      expect(titles).toContain('Projects');
      expect(titles).not.toContain('Plan entry');
      expect(menu.querySelector('[data-focus="all:plan"]')).toBeNull();
      // QA-1d: the first two sections are Quick filters and Saved (rows, not checkboxes); the filter sections follow.
      const filterSections = [...menu.querySelectorAll('.filter-section')].slice(2);
      expect(filterSections.length).toBeGreaterThan(0);
      for (const s of filterSections) expect(s.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThan(0);
      closeFilter();
    });
  });

  describe('M1 / X3: Pause is a command, so it lives in the lane header, not in the Filter menu', () => {
    it('the Filter menu has no Pause or Continue button', () => {
      const menu = openFilter();
      expect(menu.querySelector('[data-focus^="pause:"]')).toBeNull();
      const texts = [...menu.querySelectorAll('button')].map((b) => b.textContent?.trim());
      expect(texts).not.toContain('Pause');
      expect(texts).not.toContain('Continue');
      closeFilter();
    });

    it('the Filter menu points to the lane header with a view switch, which writes nothing', async () => {
      const menu = openFilter();
      const hint = menu.querySelector('.filter-hint') as HTMLElement;
      expect(hint).not.toBeNull();
      expect(hint.textContent).toMatch(/Pause/);
      const before = posts.length;
      (hint.querySelector('button') as HTMLButtonElement).click();
      await flush();
      expect($('show-lanes').getAttribute('aria-selected') ?? $('show-lanes').getAttribute('aria-pressed')).toBe('true');
      expect(posts.length).toBe(before);
      expect($('filter-menu').hidden).toBe(true);
    });

    it('the lane header keeps Pause, with the same write as before', async () => {
      await show('lanes');
      // The write below fetches the state again: this version has a plan entry, for the M2 test after it.
      state = makeState('v2', true);
      const button = document.querySelector('.lane-header [data-focus="pause:ex"]') as HTMLButtonElement;
      expect(button).not.toBeNull();
      expect(button.getAttribute('aria-label')).toBe('Pause the project ex');
      const before = posts.length;
      button.click();
      await flush();
      const write = posts.slice(before).find((p) => p.url.startsWith('/api/action'));
      expect(write?.body).toMatchObject({ type: 'pause', pid: 'ex' });
      await show('flat');
    });
  });

  describe('M2: the hidden section comes back', () => {
    it('the section comes back once a task has a plan entry (the state after the Pause write)', async () => {
      const menu = openFilter();
      const titles = [...menu.querySelectorAll('.filter-section h3')].map((h) => h.textContent);
      expect(titles).toContain('Plan entry');
      closeFilter();
    });
  });

  describe('M3 / X3: the quick filters say what each row does, in the B23 menu style', () => {
    it('every built-in row has a visible explanation line tied to it', () => {
      const menu = openSelection();
      const rows = [...quickSection(menu).querySelectorAll('.view-option')] as HTMLElement[];
      const byName = new Map(rows.map((r) => [r.querySelector('.view-name')?.textContent, r]));
      for (const name of ['Sort', 'Outside focus, ready', 'On hold']) {
        const row = byName.get(name);
        expect(row, name).toBeTruthy();
        const explain = row!.querySelector('.view-explain') as HTMLElement;
        expect(explain?.textContent?.length, name).toBeGreaterThan(10);
        expect(row!.getAttribute('aria-describedby')).toBe(explain.id);
        expect(row!.getAttribute('aria-label')).toBe(name);
      }
      for (const r of rows) expect(r.querySelector('.view-explain')?.textContent?.trim()).toBeTruthy();
    });

    it('"Waiting on me" is out of the menu, the own heading is "Saved" and the empty line is padded', () => {
      const menu = openSelection();
      expect(menu.textContent).not.toMatch(/Waiting on me/);
      const titles = [...menu.querySelectorAll('.filter-section h3')].map((h) => h.textContent);
      expect(titles.slice(0, 2)).toEqual(['Quick filters', 'Saved']);
      expect(menu.querySelector('.empty')?.textContent).toBe('No saved filters yet.');
      const empty = base('.filter-menu .empty');
      expect(empty.padding ?? empty['padding-left']).toMatch(/var\(--distance-md\)/);
    });

    it('the rows are 36 px on a mouse and 44 px on touch, in the on-surface text color, in the Filter menu', () => {
      expect(html).not.toMatch(/id="views-menu"/);
      const row = base('.view-option');
      expect(row['min-height']).toBe('36px');
      expect(row.color).toBe('var(--color-on-surface)');
      expect(inMedia(/pointer: coarse/, '.view-option')['min-height']).toBe('44px');
      expect(base('.view-explain').color).toBe('var(--color-on-surface-variant)');
    });

    it('the arrow keys move between the rows and Esc closes with focus back on Filter', () => {
      const menu = openSelection();
      const rows = [...quickSection(menu).querySelectorAll('.view-option')] as HTMLElement[];
      rows[0].focus();
      key(rows[0], 'ArrowDown');
      expect(document.activeElement).toBe(rows[1]);
      key(rows[1], 'ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      key(rows[0], 'Escape');
      expect(menu.hidden).toBe(true);
      expect(document.activeElement).toBe($('filter-button'));
    });

    it('Esc in the Filter menu still closes it with focus back on Filter', () => {
      const menu = openFilter();
      key(menu.querySelector('input') as Element, 'Escape');
      expect(menu.hidden).toBe(true);
      expect(document.activeElement).toBe($('filter-button'));
    });
  });

  describe('C2: "Turn this tab off" is out of the Checks header', () => {
    it('the header has one action, Read again', async () => {
      $('show-checks').click();
      await flush();
      const head = document.querySelector('.checks-view .checks-head') as HTMLElement;
      // The room's "?" (B30) opens the help; it is no action on the room, so it does not count here.
      const buttons = [...head.querySelectorAll('button:not(.room-help)')].map((b) => b.textContent?.trim());
      expect(buttons).toEqual(['Read again']);
      expect(head.querySelectorAll('.room-help')).toHaveLength(1);
      expect(document.querySelector('.checks-view')?.textContent).not.toMatch(/Turn this tab off/);
    });

    it('a quiet line at the end opens Settings on the Checks switch, and writes nothing itself', async () => {
      const view = document.querySelector('.checks-view') as HTMLElement;
      const line = view.querySelector('.checks-off-hint') as HTMLElement;
      expect(line).not.toBeNull();
      expect(view.lastElementChild).toBe(line);
      const before = posts.length;
      (line.querySelector('button') as HTMLButtonElement).click();
      await flush();
      expect(posts.length).toBe(before);
      expect(document.getElementById('panel-title')?.textContent).toBe('Settings');
    });
  });
});

describe('queueBoardFeatures', () => {
  // =============================================================
  // queueBoardFeatures.test.ts: the module switches and the first-run card on the board.
  //   - With the default features (cloud off) the Cloud tab is hidden, the "Suitable for cloud" filter is gone, and the
  //     gear's "Modules" section lists each module as On or Off with the config key.
  //   - With focus and statistics off their tabs are hidden too, and Plans off hides the Plans button.
  //   - A queue with nothing open shows the onboarding card (three steps and a link to the help) instead of empty columns.
  // The whole board runs in jsdom with a small synthetic queue (no real data); the state is swapped and fetched again
  // through the window's focus event, as in the browser.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as {
    STANDARD: Record<string, unknown>;
    merge: (a: unknown, b: unknown) => Record<string, unknown>;
    features: (cfg?: unknown) => Record<string, boolean>;
    boardSwitches: (cfg?: unknown, queue?: unknown) => Record<string, boolean>;
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function makeQueue(statuses: string[]) {
    const task = (id: string, status: string) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value: 5,
      content_min: 90,
      status,
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
      ...(status === 'done' ? { done: iso } : {}),
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: statuses.map((s, i) => task(`EX-${i + 1}`, s)),
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  /** The state the server sends: the board data plus the resolved features (as queue-board.mjs does). */
  const stateFor = (version: string, statuses: string[], own: object = {}) => ({
    version,
    data: {
      ...T.board(makeQueue(statuses)),
      gitError: null,
      logo: false,
      features: KK.features(KK.merge(KK.STANDARD, own)),
      // The board's own switches (queue-board.mjs: KK.boardSwitches(CONFIG, queue)); here only from the config.
      boardSwitches: KK.boardSwitches(KK.merge(KK.STANDARD, own), null),
      cloudSettings: [
        { key: 'maxSessions', label: 'Sessions at once', kind: 'number', value: 3, help: 'x' },
        { key: 'collect', label: 'When a session has finished', kind: 'choice', choices: ['off', 'ask', 'auto'], value: 'ask', help: 'x' },
        { key: 'deleteBranch', label: 'Remove the branch', kind: 'switch', value: true, help: 'x' },
      ],
    },
  });

  let state = stateFor('v1', ['waiting', 'waiting']);

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  /** A new state from the "server": the board fetches again on the window's focus event. */
  async function serve(next: typeof state) {
    state = next;
    window.dispatchEvent(new Event('focus'));
    await flush();
  }

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/settings')
                ? { ok: false, message: 'not in this test' }
                : {},
        });
      },
    });
    await flush();
  }, 60_000);

  const $ = (id: string) => document.getElementById(id) as HTMLElement;

  describe('the module switches on the board', () => {
    it('hides the Cloud tab by default and keeps Focus, Statistics and the Plans button', () => {
      expect($('show-cloud').hidden).toBe(true);
      expect($('show-plan').hidden).toBe(false);
      expect($('show-statistics').hidden).toBe(false);
      expect($('room-plans').hidden).toBe(false);
      expect((window as any).QueueFeatures.on('cloud')).toBe(false);
    });

    it('has no "Suitable for cloud" filter while cloud is off', () => {
      $('filter-button').click();
      expect(document.body.textContent).not.toContain('Suitable for cloud');
      expect(document.body.textContent).toContain('Only ready now');
      $('filter-button').click();
    });

    it('the gear has one Cloud switch: off shows only it, on shows the settings, and a change goes through the command', async () => {
      const posts: unknown[] = [];
      const w = window as any;
      const before = w.fetch;
      w.fetch = async (file: string, init?: { body?: string }) => {
        if (file === '/api/action') posts.push(JSON.parse(init?.body ?? '{}'));
        if (file.startsWith('/api/settings'))
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              field: [],
              usageToday: 0,
              night: { active: false },
              setup: { rules: [], rulesSource: 'x' },
              helpers: [],
              autoAccept: { enabled: false, allowedClasses: ['K', 'U'], log: [] },
            }),
          };
        return before(file, init);
      };
      await serve(stateFor('gear-off', ['waiting'], { features: { cloud: false } }));
      $('settings').click();
      await flush();
      const main = document.getElementById('cloud-module') as HTMLInputElement;
      expect(main.checked).toBe(false);
      expect(document.getElementById('cloud-setting-maxSessions')).toBeNull();
      expect(document.getElementById('board-show-cloud')).toBeNull();
      // The list of read-only modules does not repeat it.
      expect(document.querySelector('[aria-labelledby="setting-modules"]')?.textContent).not.toContain('features.cloud');

      await serve(stateFor('gear-on', ['waiting'], { features: { cloud: true } }));
      // The gear toggles (QA-1a): the first click closes the open Settings, the second opens them on the new state.
      $('settings').click();
      await flush();
      $('settings').click();
      await flush();
      const select = document.getElementById('cloud-setting-collect') as HTMLSelectElement;
      expect(select.value).toBe('ask');
      expect((document.getElementById('cloud-setting-maxSessions') as HTMLInputElement).value).toBe('3');
      expect((document.getElementById('cloud-setting-deleteBranch') as HTMLInputElement).checked).toBe(true);
      expect(document.querySelector('label[for="cloud-setting-collect"]')?.textContent).toBe('When a session has finished');
      select.value = 'auto';
      select.dispatchEvent(new Event('change'));
      await flush();
      expect(posts).toContainEqual({ type: 'cloud-setting', key: 'collect', value: 'auto' });
      w.fetch = before;
    });

    it('hides the Cloud tab when board.showCloud is off, even with features.cloud on', async () => {
      await serve(stateFor('v1c', ['waiting'], { features: { cloud: true }, board: { showCloud: false } }));
      expect($('show-cloud').hidden).toBe(true);
    });

    it('shows the Cloud tab when features.cloud and board.showCloud are on, and hides Focus, Statistics and Plans when they are off', async () => {
      await serve(stateFor('v2', ['waiting'], { features: { cloud: true }, board: { showCloud: true } }));
      expect($('show-cloud').hidden).toBe(false);
      await serve(stateFor('v3', ['waiting'], { features: { focus: false, statistics: false, plans: false } }));
      expect($('show-cloud').hidden).toBe(true);
      expect($('show-plan').hidden).toBe(true);
      expect($('show-statistics').hidden).toBe(true);
      expect($('room-plans').hidden).toBe(true);
    });

    it('shows the cards (not the onboarding card) while tasks are open', async () => {
      await serve(stateFor('v4', ['waiting', 'done']));
      expect(document.querySelector('.onboarding')).toBeNull();
      expect(document.querySelector('.summary[data-id="EX-1"]')).not.toBeNull();
    });

    it('shows the onboarding card when nothing is open (only done and cancelled tasks)', async () => {
      await serve(stateFor('v5', ['done', 'cancelled']));
      const card = document.querySelector('.onboarding') as HTMLElement;
      expect(card).not.toBeNull();
      expect(card.querySelectorAll('ol.onboarding-steps > li')).toHaveLength(3);
      expect(card.textContent).toContain('add to the queue');
      expect(card.textContent).toContain('ravenseat add --file');
      expect(card.textContent).toContain('/ravenseat:queue');
      expect(card.textContent).toContain('Waiting on you');
      expect(document.querySelectorAll('section.column')).toHaveLength(0);
      // The link opens the help in the panel.
      const help = [...card.querySelectorAll('button')].find((b) => /How to use the board/.test(b.textContent ?? ''));
      expect(help).toBeDefined();
      help!.click();
      await flush();
      expect($('panel').hidden).toBe(false);
      expect($('panel-title').textContent).toBe('How to use the board');
    });
  });

  describe('the Blocked column (board.blockedColumn, off by default)', () => {
    /** EX-1 is stuck on an owner question, EX-2 waits on it (depends_on), EX-3 is parked, EX-4 is in review with a merge conflict. */
    const blockedState = (version: string, on: boolean) => {
      const q = makeQueue(['waiting', 'waiting', 'waiting', 'review']);
      const from = new Date(Date.now() - 200 * 60_000).toISOString();
      Object.assign(q.tasks[0], { blocks: [{ code: 'owner-question', from: new Date(Date.now() - 30 * 60_000).toISOString() }] });
      Object.assign(q.tasks[1], { depends_on: ['EX-1'] });
      Object.assign(q.tasks[2], { parked: { reason: 'later', by: 'owner' } });
      Object.assign(q.tasks[3], { started: from, delivered: from, blocks: [{ code: 'merge-conflict', from }] });
      const cfg = KK.merge(KK.STANDARD, { board: { blockedColumn: on } });
      return {
        version,
        data: {
          ...T.board(q, { blockedColumn: on }),
          gitError: null,
          logo: false,
          features: KK.features(cfg),
          boardSwitches: KK.boardSwitches(cfg, null),
          cloudSettings: [],
        },
      };
    };
    const columnKeys = () => [...document.querySelectorAll('section.column')].map((s) => (s as HTMLElement).dataset.col);
    const colOf = (id: string) =>
      [...document.querySelectorAll(`.summary[data-id="${id}"]`)].map((e) => (e as HTMLElement).dataset.col);

    it('is not there while the switch is off', async () => {
      $('show-flat').click();
      await serve(blockedState('b-off', false));
      expect(columnKeys()).toEqual(['queue', 'inProgress', 'review', 'built']);
      // EX-1 stays in In queue, but its open blocker means it cannot start: it is in the folded Blocked part, not under
      // Ready now (and so not in "Next up" either).
      const ready = document.querySelector('section.column[data-col="queue"] h3.section-title')?.textContent;
      expect(ready).toBe('Ready now (0)');
      const fold = document.querySelector('section.column[data-col="queue"] [data-section="blocked"] .fold-button');
      expect(fold?.textContent).toMatch(/^Blocked \(3\)$/);
      expect(colOf('EX-4')).toEqual(['review']);
    });

    it('stands right after In queue when the switch is on, with the stuck tasks and their code and age', async () => {
      await serve(blockedState('b-on', true));
      expect(columnKeys()).toEqual(['queue', 'blocked', 'inProgress', 'review', 'built']);
      const col = document.querySelector('section.column[data-col="blocked"]') as HTMLElement;
      expect(col.querySelector('h2')?.textContent).toBe('Blocked');
      expect(col.querySelector('.counter')?.textContent).toBe('2');
      // Sorted: nothing is held back by EX-4, EX-1 holds back EX-2, so EX-1 first.
      expect([...col.querySelectorAll('.summary')].map((e) => (e as HTMLElement).dataset.id)).toEqual(['EX-1', 'EX-4']);
      const footer = col.querySelector('.summary[data-id="EX-4"] .summary-footer')?.textContent ?? '';
      expect(footer).toContain('merge-conflict');
      expect(footer).toContain('3 h 20 min');
      expect(footer).toContain('in review');
    });

    it('never shows a task in two columns; depends_on and parking stay in In queue, muted with the reason', async () => {
      await serve(blockedState('b-on2', true));
      // The In queue fold for what only waits (here called Waiting) is open from the start with 20 cards or fewer.
      const fold = document.querySelector('section.column[data-col="queue"] [data-section="blocked"] .fold-button') as HTMLButtonElement;
      expect(fold.textContent).toMatch(/^Waiting \(\d+\)$/);
      expect(fold.getAttribute('aria-expanded')).toBe('true');
      await flush();
      for (const id of ['EX-1', 'EX-2', 'EX-3', 'EX-4']) expect(colOf(id), id).toHaveLength(1);
      expect(colOf('EX-1')).toEqual(['blocked']);
      expect(colOf('EX-4')).toEqual(['blocked']);
      for (const id of ['EX-2', 'EX-3']) {
        expect(colOf(id), id).toEqual(['queue']);
        const card = document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement;
        expect(card.classList.contains('blocked'), id).toBe(true);
      }
    });

    it('works in the project lanes too: a Blocked header and cell, and each card once', async () => {
      $('show-lanes').click();
      await serve(blockedState('b-lanes', true));
      expect([...document.querySelectorAll('.lane-headers h2')].map((h) => h.textContent)).toEqual([
        'In queue',
        'Blocked',
        'In progress',
        'Review',
        'Built',
      ]);
      const cell = document.querySelector('.lane-cell[data-col="blocked"]') as HTMLElement;
      expect([...cell.querySelectorAll('.summary')].map((e) => (e as HTMLElement).dataset.id)).toEqual(['EX-1', 'EX-4']);
      for (const id of ['EX-1', 'EX-2', 'EX-3', 'EX-4']) expect(colOf(id), id).toHaveLength(1);
      await serve(blockedState('b-lanes-off', false));
      expect(document.querySelector('.lane-cell[data-col="blocked"]')).toBeNull();
      $('show-flat').click();
    });

    it('the gear has the switch in the Board tab (B8), and a change goes through board-switch blockedColumn', async () => {
      const posts: unknown[] = [];
      const w = window as any;
      const before = w.fetch;
      w.fetch = async (file: string, init?: { body?: string }) => {
        if (file === '/api/action') posts.push(JSON.parse(init?.body ?? '{}'));
        if (file.startsWith('/api/settings'))
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              field: [],
              usageToday: 0,
              night: { active: false },
              setup: { rules: [], rulesSource: 'x' },
              helpers: [],
              autoAccept: { enabled: false, allowedClasses: ['K', 'U'], log: [] },
            }),
          };
        return before(file, init);
      };
      await serve(blockedState('b-gear', false));
      $('settings').click();
      await flush();
      const box = document.getElementById('board-blocked-column') as HTMLInputElement;
      expect(box).not.toBeNull();
      expect(box.checked).toBe(false);
      expect(box.closest('#settings-panel-board')).not.toBeNull();
      expect(document.querySelector('label[for="board-blocked-column"]')?.textContent).toBe('Blocked as its own column');
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await flush();
      expect(posts).toContainEqual({ type: 'board-switch', name: 'blockedColumn', on: true });
      w.fetch = before;
    });
  });
});

describe('queueBoardFolds', () => {
  // =============================================================
  // queueBoardFolds.test.ts: headings without all caps (board step B5) and folds that look like folds (B25, UX review
  // findings K1, K2, X5 and PL6).
  //
  // What the tests prove:
  //   - no heading, label or counter on the board or in Plans is set in all caps (no text-transform: uppercase), and the
  //     section headings use weight 600 and a token size,
  //   - the column header keeps "In progress" on one line next to the agents badge (the heading does not wrap, the badge
  //     gives way with an ellipsis), and the flat columns have a maximum width,
  //   - Blocked, Proposed and the batch queue are disclosure buttons in a heading (button semantics, aria-expanded,
  //     aria-controls, a chevron), with the same look as the Plans folds,
  //   - Blocked is open from the start when it has 20 cards or fewer and closed above that; Proposed is closed; the
  //     viewer's own open or close choice holds across a redraw,
  //   - the chain line names the real cause of a hidden card (closed fold, search, filter, selection, older in Built),
  //     with an action that reveals it where there is one ("Show" opens the fold),
  //   - the Plans and Focus folds use the same chevron instead of small text arrows.
  // The whole board runs in jsdom with a small synthetic queue (no real data); the state is swapped and fetched again
  // through the window's focus event, as in the browser.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const A = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as {
    chainHidden: (causes: Array<Record<string, unknown>>) => Array<{ text: string; action: string | null; label: string | null; aria: string | null }>;
  };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const plansCss = strip(readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8'));
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  /** The declarations of the first rule whose selector list is exactly `selector`. */
  function rule(source: string, selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`).exec(source);
    return m ? m[1] : '';
  }

  /**
   * A queue with EX-1 ready, `blocked` tasks that wait on it (depends_on, so they are in the Blocked fold) and `proposed`
   * proposals.
   */
  function makeQueue(blocked: number, proposed = 0) {
    const task = (id: string, extra: object = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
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
      ...extra,
    });
    const tasks = [task('EX-1')];
    for (let i = 0; i < blocked; i++) tasks.push(task(`EX-${i + 2}`, { depends_on: ['EX-1'] }));
    for (let i = 0; i < proposed; i++) tasks.push(task(`PR-${i + 1}`, { status: 'proposed' }));
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks,
      projects: { ex: { title: 'Example', prefixes: ['EX-', 'PR-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const stateFor = (version: string, blocked: number, proposed = 0) => ({
    version,
    data: { ...T.board(makeQueue(blocked, proposed)), gitError: null, logo: false },
  });
  let state = stateFor('v1', 3, 2);

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  /**
   * Types into the board search and waits until the board has applied it. The board debounces the search input by
   * 150 ms (board/start.js, searchTime), and flush() only waits a few zero-delay ticks, so a test that reads the board
   * right after flush() raced the debounce: it passed only when the run happened to be slower than 150 ms. Waiting a
   * real 200 ms (past the debounce) and then flushing makes the order fixed.
   */
  async function typeSearch(value: string) {
    const search = document.getElementById('search') as HTMLInputElement;
    search.value = value;
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    await flush();
  }
  /** A new state from the "server": the board fetches again on the window's focus event. */
  async function serve(next: typeof state) {
    state = next;
    window.dispatchEvent(new Event('focus'));
    await flush();
  }

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            if (filePath.startsWith('/api/task')) return { ok: true, mission: { text: '', path: null }, branch: null };
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const fold = (name: string) =>
    document.querySelector(`section.column[data-col="queue"] [data-section="${name}"]`) as HTMLElement | null;
  const foldButton = (name: string) => fold(name)?.querySelector('.fold-button') as HTMLButtonElement | null;
  const chainText = () => $('stripe').querySelector('.chain-line')?.textContent ?? '';
  async function openCard(id: string) {
    const b = document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
    expect(b, id).not.toBeNull();
    b.click();
    await flush();
  }
  function closePanel() {
    if (!$('panel').hidden) ($('panel').querySelector('.button-icon') as HTMLButtonElement).click();
  }

  describe('B5: headings in sentence case', () => {
    it('no selector on the board or in Plans sets text in all caps', () => {
      expect(css).not.toMatch(/text-transform:\s*uppercase/);
      expect(plansCss).not.toMatch(/text-transform:\s*uppercase/);
    });

    it('the section headings use weight 600 and a token size, without letter spacing', () => {
      const r = rule(css, '.section-title');
      expect(r).toMatch(/font-weight:\s*600/);
      expect(r).toMatch(/font-size:\s*var\(--text-[a-z]+\)/);
      expect(r).not.toMatch(/letter-spacing/);
    });

    it('the column header keeps the heading on one line; the agents badge gives way with an ellipsis', () => {
      expect(rule(css, '.col-header h2')).toMatch(/white-space:\s*nowrap/);
      const wip = rule(css, '.wip');
      expect(wip).toMatch(/min-width:\s*0/);
      expect(wip).toMatch(/overflow:\s*hidden/);
      expect(wip).toMatch(/text-overflow:\s*ellipsis/);
      // The counter and the heading never shrink below their text.
      expect(rule(css, '.counter')).toMatch(/flex:\s*none/);
    });

    it('the flat columns have a maximum width', () => {
      expect(rule(css, '.board.flat')).toMatch(/min\(280px,[^;]*\),\s*\d+px\)\s*\)/);
    });

    it('the ready heading and the column counter read as text, the full badge text stays in the title', async () => {
      await serve(stateFor('h1', 3, 2));
      const ready = document.querySelector('section.column[data-col="queue"] h3.section-title') as HTMLElement;
      expect(ready.textContent).toBe('Ready now (1)');
      const wip = document.querySelector('.col-header .wip') as HTMLElement;
      expect(wip.title.startsWith(wip.textContent ?? '')).toBe(true);
    });
  });

  describe('B25: folds that look like folds', () => {
    it('Blocked, Proposed: a button in a heading with aria-expanded, aria-controls and a chevron', async () => {
      await serve(stateFor('f1', 3, 2));
      for (const name of ['blocked', 'proposed']) {
        const b = foldButton(name);
        expect(b, name).not.toBeNull();
        expect(b!.tagName).toBe('BUTTON');
        expect(b!.type).toBe('button');
        expect(b!.closest('h3')).not.toBeNull();
        expect(b!.querySelector('.fold-chevron[aria-hidden="true"]')).not.toBeNull();
        const body = document.getElementById(b!.getAttribute('aria-controls') ?? '');
        expect(body, name).not.toBeNull();
        expect(['true', 'false']).toContain(b!.getAttribute('aria-expanded'));
        expect(body!.hidden).toBe(b!.getAttribute('aria-expanded') === 'false');
      }
      // No <details> left for these sections (the summary had no arrow and no button semantics).
      expect(document.querySelector('details.section')).toBeNull();
      expect(foldButton('blocked')!.textContent).toBe('Blocked (3)');
      expect(foldButton('proposed')!.textContent).toBe('Proposed (2)');
    });

    it('Blocked is open from the start with 20 cards or fewer, Proposed is closed', async () => {
      await serve(stateFor('f2', 20, 2));
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('true');
      expect(fold('blocked')!.querySelectorAll('.summary')).toHaveLength(20);
      expect(foldButton('proposed')!.getAttribute('aria-expanded')).toBe('false');
      expect(fold('proposed')!.querySelectorAll('.summary')).toHaveLength(0);
    });

    it('Blocked is closed from the start above 20 cards, and its cards are not built until it opens', async () => {
      await serve(stateFor('f3', 21, 0));
      const b = foldButton('blocked')!;
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(fold('blocked')!.querySelectorAll('.summary')).toHaveLength(0);
      b.click();
      await flush();
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('true');
      expect(fold('blocked')!.querySelectorAll('.summary')).toHaveLength(21);
    });

    it("the viewer's own choice holds across a redraw (closed stays closed under 20)", async () => {
      // The viewer opened Blocked above: it stays open even though the count is above the limit.
      await serve(stateFor('f4', 25, 0));
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('true');
      foldButton('blocked')!.click();
      await flush();
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('false');
      await serve(stateFor('f5', 3, 0));
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('false');
      expect(fold('blocked')!.querySelector('.fold-body')!.hasAttribute('hidden')).toBe(true);
    });

    it('the fold button has the shared disclosure style: hover surface, 32 px target and a turning chevron', () => {
      expect(rule(css, '.fold-button')).toMatch(/min-height:\s*32px/);
      // The shared hover layer since B7 (queueBoardHoverEmpty.test.ts).
      expect(css).toMatch(/\.fold-button:hover\s*\{[^}]*background-image:\s*linear-gradient\(var\(--state-hover\)/);
      expect(rule(css, '.fold-chevron')).toMatch(/width:\s*16px/);
      expect(css).toMatch(/\[aria-expanded='true'\]\s*>\s*\.fold-chevron/);
      // The Plans folds get the same chevron and hover.
      expect(css).toMatch(/\.plans-fold:hover/);
      expect(css).toMatch(/\.unregistered-toggle(:not\(:disabled\))?:hover/);
    });

    it('the Unregistered box in Plans gets its own padding (PL6: the rules named .unreg, the box is .unregistered)', () => {
      const src = readFileSync(join(CLIENT, 'plans', 'read.js'), 'utf8');
      expect(src).toContain("class: `unregistered${count ? ' has-unregistered' : ''}`");
      expect(rule(plansCss, '.unregistered')).toMatch(/padding:\s*var\(--distance-xs\) var\(--distance-lg\)/);
      expect(plansCss).not.toMatch(/\.unreg[\s.{,:]/);
    });

    it('the Plans and Focus folds draw the shared chevron instead of a text arrow', () => {
      for (const f of ['plans/plans.js', 'plans/read.js', 'plans/documents.js', 'plans/legal.js', 'plan.js']) {
        const src = readFileSync(join(CLIENT, f), 'utf8');
        expect(src, f).toContain('fold-chevron');
        expect(src, f).not.toMatch(/open \? '▾ ?' : '▸ ?'/);
      }
    });
  });

  describe('B25: the chain line names the real cause', () => {
    it('a closed fold: "in the closed Blocked group" with Show, which opens it', async () => {
      await serve(stateFor('c1', 3, 0));
      // Blocked is closed (the choice from the test above holds).
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('false');
      await openCard('EX-1');
      expect(chainText()).toContain('3 in the closed Blocked group');
      expect(chainText()).not.toContain('filter');
      const show = [...$('stripe').querySelectorAll('.chain-line button')].find((b) => b.textContent === 'Show') as HTMLButtonElement;
      expect(show).toBeDefined();
      expect(show.getAttribute('aria-label')).toBe('Show the Blocked group');
      closePanel();
      show.click();
      await flush();
      expect(foldButton('blocked')!.getAttribute('aria-expanded')).toBe('true');
      expect(chainText()).not.toMatch(/closed|hidden/);
    });

    it('the search: "hidden by the search" with Clear search', async () => {
      await typeSearch('EX-1');
      await openCard('EX-1');
      expect(chainText()).toContain('3 hidden by the search');
      expect([...$('stripe').querySelectorAll('.chain-line button')].map((b) => b.textContent)).toContain('Clear search');
      closePanel();
      await typeSearch('');
    });

    it('the text for every cause, with the action that reveals it', () => {
      const parts = A.chainHidden([
        { cause: 'fold', n: 2, name: 'Blocked', key: 'blocked' },
        { cause: 'filter', n: 1 },
        { cause: 'search', n: 3 },
        { cause: 'selection', n: 1, name: 'On hold' },
        { cause: 'older', n: 2 },
        { cause: 'elsewhere', n: 1 },
      ]);
      expect(parts.map((p) => p.text)).toEqual([
        '2 in the closed Blocked group',
        '1 hidden by the filter',
        '3 hidden by the search',
        '1 outside the filter "On hold"',
        '2 older than 7 days in Built',
        '1 not shown in this view',
      ]);
      expect(parts.map((p) => p.action)).toEqual(['fold:blocked', 'filter', 'search', 'selection', 'older', null]);
      expect(parts.map((p) => p.label)).toEqual(['Show', 'Remove filter', 'Clear search', 'Show all', 'Show more', null]);
      expect(parts[0].aria).toBe('Show the Blocked group');
      // Nothing hidden: no parts; zero counts are left out.
      expect(A.chainHidden([])).toEqual([]);
      expect(A.chainHidden([{ cause: 'filter', n: 0 }])).toEqual([]);
    });
  });
});

describe('queueBoardHoverEmpty', () => {
  // =============================================================
  // queueBoardHoverEmpty.test.ts: hover and press, empty columns, the selected card and the empty search (board step B7,
  // UX review K3 and K4).
  //
  // What the tests prove:
  //   - B7 hover and press: one hover tone and one press tone for buttons, tabs, fold headers and cards, both made from
  //     the on-surface token as a thin layer over whatever surface the control has (so the same rule works on the card,
  //     the canvas, the top and the panel); a filled button gets the same kind of layer in its own text color. No
  //     brightness filter (it did almost nothing in dark mode). The tones are computed from the palette: visible against
  //     the surface in light AND dark mode, press stronger than hover, and the text on them keeps 4.5:1. The card has
  //     12 px padding.
  //   - B7 empty states: an empty column says what goes there in one calm line, in the shared .empty-state style.
  //   - K3: "selected" on the chosen card is screen reader text out of the flow, so the id row does not get longer and
  //     the card keeps its shape; the ring stays.
  //   - K4: a search that matches nothing shows ONE message above the columns with "Clear search"; the columns show 0 and
  //     no repeated message, and "Next up" never shows a card that the search hides.
  // CSS rules are read from board.css (render tests do not work in jsdom); the behaviour runs the whole board in jsdom.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    board: (queue: unknown, option?: unknown) => any;
    PALETTE: Record<'light' | 'dark', Record<string, string>>;
  };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  // ---- A small CSS reader: top-level rules (and rules inside one level of @media) --------------------------------------

  type Rule = { media: string | null; selectors: string[]; decl: Record<string, string> };

  function readRules(text: string): Rule[] {
    const rules: Rule[] = [];
    const surface = (content: string, media: string | null) => {
      let k = 0;
      while (k < content.length) {
        const start = content.indexOf('{', k);
        if (start < 0) break;
        const header = content.slice(k, start).trim();
        let depth = 0;
        let end = start;
        for (; end < content.length; end++) {
          if (content[end] === '{') depth++;
          else if (content[end] === '}' && --depth === 0) break;
        }
        const body = content.slice(start + 1, end);
        if (header.startsWith('@media')) surface(body, header);
        else if (!header.startsWith('@')) {
          const decl: Record<string, string> = {};
          for (const d of body.split(';')) {
            const colon = d.indexOf(':');
            if (colon > 0) decl[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
          }
          rules.push({ media, selectors: header.split(',').map((s) => s.trim()), decl });
        }
        k = end + 1;
      }
    };
    surface(text, null);
    return rules;
  }

  const rules = readRules(css);
  /** The declarations of all top-level rules that list this exact selector, merged in source order. */
  const base = (selector: string) =>
    Object.assign({}, ...rules.filter((r) => r.media === null && r.selectors.includes(selector)).map((r) => r.decl)) as Record<
      string,
      string
    >;

  // ---- Colors: WCAG contrast and the color-mix the browser computes (in srgb, gamma-encoded channels) -------------------

  const lum = (hex: string) => {
    const c = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  /** `share` of `top` laid over `under` (a translucent layer of `top` at that alpha, which is what color-mix with transparent gives). */
  const over = (top: string, share: number, under: string) =>
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(top.slice(i, i + 2), 16) * share + parseInt(under.slice(i, i + 2), 16) * (1 - share))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('');

  /** The share of `token` in a state tone: `color-mix(in srgb, var(--color-<token>) N%, transparent)`. */
  function stateShare(name: string, token = 'on-surface'): number {
    const v = base(':root')[name] ?? '';
    const m = new RegExp(`^color-mix\\(in srgb, var\\(--color-${token}\\) (\\d+)%, transparent\\)$`).exec(v);
    expect(m, `${name}: ${v}`).not.toBeNull();
    return Number(m![1]) / 100;
  }

  // ---- The controls that share the hover and press tones ---------------------------------------------------------------

  const layer = (token: string) => `linear-gradient(var(${token}), var(${token}))`;
  const CONTROLS: { name: string; hover: string; press: string; filled?: boolean }[] = [
    { name: 'button', hover: '.button:not(:disabled):hover', press: '.button:not(:disabled):active' },
    {
      name: 'filled button',
      hover: '.button-filled:not(:disabled):hover',
      press: '.button-filled:not(:disabled):active',
      filled: true,
    },
    { name: 'toggle', hover: '.toggles-button:hover', press: '.toggles-button:active' },
    {
      name: 'tab',
      hover: ".toggles[role='tablist'] .toggles-button:hover",
      press: ".toggles[role='tablist'] .toggles-button:active",
    },
    { name: 'fold header', hover: '.fold-button:hover', press: '.fold-button:active' },
    { name: 'link button', hover: '.link-button:hover', press: '.link-button:active' },
    { name: 'icon button', hover: '.button-icon:hover', press: '.button-icon:active' },
    { name: 'card', hover: '.summary:hover', press: '.summary:active' },
    { name: 'next up', hover: '.next-summary:hover', press: '.next-summary:active' },
  ];

  describe('B7: one hover tone and one press tone', () => {
    it('the state tones are layers of the text color, press stronger than hover', () => {
      expect(stateShare('--state-press')).toBeGreaterThan(stateShare('--state-hover'));
      expect(stateShare('--state-press-filled', 'on-primary')).toBeGreaterThan(
        stateShare('--state-hover-filled', 'on-primary'),
      );
    });

    for (const c of CONTROLS)
      it(`${c.name}: hover lays the hover tone and press the press tone over its own surface`, () => {
        const suffix = c.filled ? '-filled' : '';
        expect(base(c.hover)['background-image'], c.hover).toBe(layer(`--state-hover${suffix}`));
        expect(base(c.press)['background-image'], c.press).toBe(layer(`--state-press${suffix}`));
      });

    it('the filled layer comes after the shared one, so it wins on a filled button', () => {
      const at = (sel: string) => rules.findIndex((r) => r.media === null && r.selectors.includes(sel));
      expect(at('.button-filled:not(:disabled):hover')).toBeGreaterThan(at('.button:not(:disabled):hover'));
      expect(at('.button-filled:not(:disabled):active')).toBeGreaterThan(at('.button:not(:disabled):active'));
    });

    it('no brightness filter for hover or press (it barely shows on a dark surface)', () => {
      expect(css).not.toMatch(/filter:\s*brightness/);
    });

    it('the press still moves a button a little, except with reduced motion', () => {
      expect(base('.button:not(:disabled):active').transform).toBe('scale(0.97)');
      const reduced = rules.filter(
        (r) => r.media?.includes('prefers-reduced-motion') && r.selectors.includes('.button:not(:disabled):active'),
      );
      expect(reduced.map((r) => r.decl.transform)).toContain('none');
    });

    it('forced colors drop the layers (the system colors carry hover there)', () => {
      const forced = rules.filter((r) => r.media?.includes('forced-colors') && r.selectors.includes(':root'));
      const decl = Object.assign({}, ...forced.map((r) => r.decl));
      for (const name of ['--state-hover', '--state-press', '--state-hover-filled', '--state-press-filled'])
        expect(decl[name], name).toBe('transparent');
    });

    for (const mode of ['light', 'dark'] as const)
      it(`${mode}: hover is visible on every surface a control sits on, and the text keeps 4.5:1`, () => {
        const p = T.PALETTE[mode];
        const hover = stateShare('--state-hover');
        const press = stateShare('--state-press');
        // The card and the top (lowest), the canvas (low), the panel (surface): every kind of control sits there, so
        // the text on a pressed control is checked for all of them (tabs and folds switch to on-surface, link buttons stay
        // primary, the danger button keeps its tone text). The chosen toggle (high) carries on-surface only.
        const surfaces: [string, string[]][] = [
          ['surface-container-lowest', ['on-surface', 'primary', 'on-tone-danger']],
          ['surface-container-low', ['on-surface', 'primary', 'on-tone-danger']],
          ['surface', ['on-surface', 'primary', 'on-tone-danger']],
          ['surface-container-high', ['on-surface']],
        ];
        for (const [surface, texts] of surfaces) {
          const h = over(p['on-surface'], hover, p[surface]);
          const a = over(p['on-surface'], press, p[surface]);
          // Visible: at least 1.15:1 against the surface (the old card-to-hover step in dark mode was 1.146).
          expect(contrast(h, p[surface]), `${mode} hover on ${surface}`).toBeGreaterThanOrEqual(1.15);
          expect(contrast(a, p[surface]), `${mode} press on ${surface}`).toBeGreaterThan(contrast(h, p[surface]));
          for (const text of texts)
            expect(contrast(p[text], a), `${mode} ${text} on press over ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        // A filled button: its own layer over primary keeps the on-primary text readable and still shows.
        for (const name of ['--state-hover-filled', '--state-press-filled']) {
          const f = over(p['on-primary'], stateShare(name, 'on-primary'), p.primary);
          expect(contrast(p['on-primary'], f), `${mode} on-primary with ${name}`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(f, p.primary), `${mode} filled with ${name}`).toBeGreaterThanOrEqual(1.15);
        }
      });

    it('tabs and folds switch to on-surface text on hover (their resting text is the muted tone)', () => {
      expect(base(".toggles[role='tablist'] .toggles-button:hover").color).toBe('var(--color-on-surface)');
      expect(base('.fold-button:hover').color).toBe('var(--color-on-surface)');
    });

    it('the card has the 12 px padding from the B4 spacing and keeps its hover edge', () => {
      expect(base(':root')['--distance-card']).toBe('calc(var(--distance-sm) + var(--distance-xs))');
      expect(base('.summary').padding).toBe('var(--distance-card)');
      expect(base('.summary:hover')['border-color']).toBe('var(--color-outline)');
    });
  });

  // ---- K3: the selected card keeps its shape ---------------------------------------------------------------------------

  describe('K3: "selected" does not lengthen the id row', () => {
    it('the word is screen reader text out of the flow, and the ring stays', () => {
      const after = base('.summary.chain-selected .summary-id::after');
      expect(after.content).toMatch(/selected/);
      expect(after.position).toBe('absolute');
      expect(after.width).toBe('1px');
      expect(after.height).toBe('1px');
      expect(after.overflow).toBe('hidden');
      expect(after['clip-path']).toBe('inset(50%)');
      expect(after['white-space']).toBe('nowrap');
      expect(base('.summary.chain-selected')['box-shadow']).toBe('0 0 0 3px var(--color-primary)');
    });
  });

  // ---- The board in jsdom: empty columns, the empty search and "Next up" ------------------------------------------------

  function makeQueue() {
    const task = (id: string, extra: object = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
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
      ...extra,
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      // Only waiting tasks: In progress, Review and Built are empty.
      tasks: [
        task('EX-1', { title: 'Alpha login' }),
        task('EX-2', { depends_on: ['EX-1'] }),
        task('EX-3', { title: 'Beta sync' }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }
  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  /** Types into the search and waits out its 150 ms debounce. */
  async function search(text: string) {
    const s = $('search') as HTMLInputElement;
    s.value = text;
    s.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    await flush();
  }
  const shown = (e: Element) => !e.closest('[hidden]');
  const column = (key: string) => document.querySelector(`.column[data-col="${key}"]`) as HTMLElement;

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            if (filePath.startsWith('/api/task')) return { ok: true, mission: { text: '', path: null }, branch: null };
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  describe('B7: an empty column says what goes there', () => {
    const lines: Record<string, RegExp> = {
      inProgress: /^Nothing in progress\. Running and picked tasks show here\.$/,
      review: /^Nothing to review\. Delivered tasks wait here for review and merge\.$/,
      built: /^Nothing built yet\. Merged tasks show here\.$/,
    };
    for (const [key, text] of Object.entries(lines))
      it(`${key}: one calm line in the shared empty state, no action button`, () => {
        const empty = [...column(key).querySelectorAll('.empty-state')].filter(shown);
        expect(empty).toHaveLength(1);
        expect(empty[0].classList.contains('empty')).toBe(true);
        expect(empty[0].textContent).toMatch(text);
        expect(empty[0].querySelector('button')).toBeNull();
      });
  });

  describe('K4: an empty search is one message above the columns', () => {
    it('before the search: no search message, and "Next up" shows the ready ones', () => {
      expect([...document.querySelectorAll('.search-empty')].filter(shown)).toHaveLength(0);
      const ids = [...$('stripe').querySelectorAll('.next-id')].map((e) => e.textContent);
      expect(ids).toEqual(expect.arrayContaining(['EX-1', 'EX-3']));
    });

    it('a search that matches nothing: one message with Clear search, the columns show 0 and no repeat', async () => {
      await search('zzqq');
      const messages = [...$('board').querySelectorAll('*')].filter(
        (e) => shown(e) && e.children.length === 0 && /Nothing matches/.test(e.textContent ?? ''),
      );
      expect(messages).toHaveLength(1);
      const box = messages[0].closest('.search-empty') as HTMLElement;
      expect(box).not.toBeNull();
      expect(box.classList.contains('empty-state')).toBe(true);
      expect($('board').classList.contains('search-none')).toBe(true);
      // Above the columns: before the first column in the board.
      const first = $('board').querySelector('.column') as HTMLElement;
      expect(box.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(box.querySelector('button')?.textContent).toBe('Clear search');
      for (const c of document.querySelectorAll('.column .counter')) expect(c.textContent).toBe('0');
    });

    it('"Next up" shows no card the search hides, and says so', () => {
      expect($('stripe').querySelectorAll('.next-summary')).toHaveLength(0);
      expect($('stripe').textContent).toMatch(/hidden by the search/);
    });

    it('a search that matches one card: "Next up" shows only that card, the message is gone', async () => {
      await search('beta');
      const ids = [...$('stripe').querySelectorAll('.next-id')].map((e) => e.textContent);
      expect(ids).toEqual(['EX-3']);
      expect([...document.querySelectorAll('.search-empty')].filter(shown)).toHaveLength(0);
      expect($('board').classList.contains('search-none')).toBe(false);
      // A column the search empties shows its counter at 0 and a quiet line, not the "Nothing matches" action.
      for (const e of [...document.querySelectorAll('.column .empty-state')].filter(shown))
        expect(e.textContent).not.toMatch(/Nothing matches/);
    });

    it('Clear search empties the search, puts the focus there and brings the cards back', async () => {
      await search('zzqq');
      const button = [...document.querySelectorAll('.search-empty button')].find(shown) as HTMLButtonElement;
      button.click();
      await new Promise((r) => setTimeout(r, 200));
      await flush();
      expect(($('search') as HTMLInputElement).value).toBe('');
      expect(document.activeElement).toBe($('search'));
      expect([...document.querySelectorAll('.search-empty')].filter(shown)).toHaveLength(0);
      expect(column('queue').querySelector('.counter')?.textContent).toBe('3');
    });
  });
});
