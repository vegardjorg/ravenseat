/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiQa.test.ts: board UI tests in one jsdom window: the owner QA rounds 1a, 1b, 1d and 1e and the graph labels.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardQa1a', () => {
  // =============================================================
  // queueBoardQa1a.test.ts: three fixes from the owner's QA of the board (QA-1a).
  //
  // What the tests prove:
  //   Q1. The settings gear toggles: a click while Settings is open closes the panel (as the X does), a click while it
  //       is closed opens it, a click while another panel (a card) is open opens Settings, and the gear carries
  //       aria-expanded that follows the panel. A second click during the loading state also closes.
  //   Q2. Checks severity is visible (CHK-UI: the strip's Suggestions row replaced the tally; the rest below is history):
  //       a tally of the open suggestions per level (High, Medium, Low) stands at the top of
  //       the view, with one screen-reader sentence and zero counts shown muted; each card's level word is a pill whose
  //       class names its level (checks-pill-high, -medium, -low), and the tally uses the same pill classes. The CSS
  //       gives each pill its tone pair (danger, caution, warn) and uses tokens only.
  //   Q3. Focus shows a drop bar while a step is dragged: it sits exactly where releaseIndex will drop the step (the
  //       same midpoint rule), moves on dragover, is gone on dragleave, drop and dragend, and is not shown when the drop
  //       would not move the step. The drop itself lands where the bar was.
  // The whole board runs in jsdom with a small synthetic queue (no network), as in queueFocusB19.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function task(id: string, project: string, feature: string) {
    return {
      id,
      title: `Task ${id}`,
      project,
      feature,
      domain: project,
      class: 'K',
      value: 5,
      content_min: 60,
      status: 'waiting',
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
    };
  }

  /** Three focus steps (Theme, Today, billing), so a drag in "In focus" has rows to land between. */
  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('UI-1', 'ui', 'Theme'), task('UI-3', 'ui', 'Today'), task('BILL-1', 'billing', 'Plans')],
      projects: {
        ui: { title: 'Habit screens', prefixes: ['UI-'] },
        billing: { title: 'Subscriptions', prefixes: ['BILL-'] },
      },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      focus: { order: ['feature:ui/Theme', 'feature:ui/Today', 'project:billing'], rest: 'wait', from: iso, now_count: 2 },
    };
  }

  const card = (key: string, priority: string, extra: object = {}) => ({
    key,
    title: `Card ${key}`,
    category: 'tests',
    priority,
    state: 'open',
    applies: true,
    why: `Why ${key}`,
    investigate: 'Look at it.',
    plan: 'Plan it.',
    contentMin: 60,
    ...extra,
  });
  // Open: 2 high, 1 medium, 0 low. Not counted: a set-aside high, a queued medium, a set-aside low and a high that
  // does not apply now.
  const suggestions = [
    card('h1', 'high'),
    card('h2', 'high'),
    card('h-aside', 'high', { state: 'dismissed' }),
    card('h-na', 'high', { applies: false }),
    card('m1', 'medium'),
    card('m-queued', 'medium', { state: 'queued', taskId: 'KS-PLAN-M' }),
    card('l-aside', 'low', { state: 'dismissed' }),
  ];
  const categories = [{ key: 'tests', title: 'Tests', text: 'Tests.' }];
  const report = { found: { kinds: [], ci: [] }, suggestions, categories, knownBugs: {} };

  const state = {
    version: 'v1',
    data: { ...T.board(makeQueue()), gitError: null, logo: false, checksPanel: true },
  };
  /** While true, /api/settings never answers (the loading state stays). */
  let hold = false;

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const panel = () => $('panel');
  const gear = () => $('settings') as HTMLButtonElement;
  /** Settings is what the panel shows (its heading says so; the help and a card have other headings). */
  const settingsOpen = () => !panel().hidden && /Settings/.test(panel().querySelector('h2')?.textContent ?? '');

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/settings') && hold) return new Promise(() => {});
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { report };
              if (filePath.startsWith('/api/settings')) return { error: 'not in this test' };
              return { ok: true };
            },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  // ---------------------------------------------------------------------------------------------------------------------
  describe('Q1: the settings gear toggles', () => {
    it('starts closed with aria-expanded false and aria-controls on the panel', () => {
      expect(panel().hidden).toBe(true);
      expect(gear().getAttribute('aria-expanded')).toBe('false');
      expect(gear().getAttribute('aria-controls')).toBe('panel');
    });

    it('a click opens Settings, a second click closes the panel as the X does, a third opens it again', async () => {
      gear().click();
      await flush();
      expect(panel().hidden).toBe(false);
      expect(settingsOpen()).toBe(true);
      expect(gear().getAttribute('aria-expanded')).toBe('true');

      gear().click();
      await flush();
      expect(panel().hidden).toBe(true);
      expect(panel().childElementCount).toBe(0);
      expect(gear().getAttribute('aria-expanded')).toBe('false');

      gear().click();
      await flush();
      expect(panel().hidden).toBe(false);
      expect(gear().getAttribute('aria-expanded')).toBe('true');
      // The X still closes it, and the gear follows.
      (panel().querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement).click();
      await flush();
      expect(panel().hidden).toBe(true);
      expect(gear().getAttribute('aria-expanded')).toBe('false');
    });

    it('a second click while Settings is still loading closes it (it does not redraw the loading state)', async () => {
      hold = true;
      gear().click();
      await flush();
      expect(panel().hidden).toBe(false);
      gear().click();
      await flush();
      expect(panel().hidden).toBe(true);
      expect(gear().getAttribute('aria-expanded')).toBe('false');
      hold = false;
    });

    it('with another panel open (the help), the gear opens Settings instead of closing', async () => {
      // The Checks room has its own "?" that opens the help in the same panel.
      $('show-checks').click();
      await flush();
      (document.querySelector('.room-help[data-help="checks"]') as HTMLElement).click();
      await flush();
      expect(panel().hidden).toBe(false);
      expect(gear().getAttribute('aria-expanded')).toBe('false');
      gear().click();
      await flush();
      expect(panel().hidden).toBe(false);
      expect(gear().getAttribute('aria-expanded')).toBe('true');
      gear().click();
      await flush();
      expect(panel().hidden).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('Q2: Checks severity is visible', () => {
    beforeAll(async () => {
      $('show-checks').click();
      await flush();
    });

    // CHK-UI: the tally pills moved into the status strip's Suggestions row, above the sub-tabs and the cards.
    it('the strip names the open suggestions per level, before the sub-tabs and the first suggestion row', () => {
      const view = document.querySelector('.checks-view') as HTMLElement;
      const row = view.querySelector('.checks-strip tr[data-group="suggestions"]') as HTMLElement;
      expect(row).not.toBeNull();
      const firstCard = view.querySelector('.checks-suggestion') as HTMLElement;
      expect(row.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(view.querySelector('.checks-tally')).toBeNull();
    });

    it('counts only open suggestions that apply: 2 high, 1 medium, 0 low', () => {
      const row = document.querySelector('.checks-strip tr[data-group="suggestions"]') as HTMLElement;
      expect(row.textContent).toContain('2 high, 1 medium, 0 low open.');
      // An open high suggestion: the row says Needs you, in the danger pill.
      const pill = row.querySelector('.checks-pill') as HTMLElement;
      expect(pill.textContent).toBe('Needs you');
      expect(pill.classList.contains('checks-pill-high')).toBe(true);
    });

    it('the level word on each suggestion row (CHK-UI-B: rows, not cards) is a pill with its level class', () => {
      for (const [key, level, word] of [
        ['h1', 'high', 'High'],
        ['m1', 'medium', 'Medium'],
        ['m-queued', 'medium', 'Medium'],
      ]) {
        const c = document.getElementById(`checks-card-${key}`);
        const pill = c?.querySelector('.checks-priority') as HTMLElement;
        expect(pill, key).not.toBeNull();
        expect(pill.classList.contains('checks-pill'), key).toBe(true);
        expect(pill.classList.contains(`checks-pill-${level}`), key).toBe(true);
        expect(pill.textContent).toBe(word);
      }
    });

    it('the CSS gives each pill its tone pair (danger, caution, warn, ok, neutral) with tokens only', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const rule = (sel: string) => {
        const m = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((x) => x[1].split(',').map((s) => s.trim()).includes(sel));
        return m?.[2] ?? '';
      };
      expect(rule('.checks-pill-high')).toMatch(/background:\s*var\(--color-tone-danger\)/);
      expect(rule('.checks-pill-high')).toMatch(/color:\s*var\(--color-on-tone-danger\)/);
      expect(rule('.checks-pill-medium')).toMatch(/background:\s*var\(--color-tone-caution\)/);
      expect(rule('.checks-pill-medium')).toMatch(/color:\s*var\(--color-on-tone-caution\)/);
      expect(rule('.checks-pill-low')).toMatch(/background:\s*var\(--color-tone-warn\)/);
      expect(rule('.checks-pill-low')).toMatch(/color:\s*var\(--color-on-tone-warn\)/);
      expect(rule('.checks-pill-ok')).toMatch(/background:\s*var\(--color-tone-ok\)/);
      expect(rule('.checks-pill-ok')).toMatch(/color:\s*var\(--color-on-tone-ok\)/);
      expect(rule('.checks-pill-off')).toMatch(/var\(--color-tone-neutral\)/);
      for (const sel of ['.checks-pill', '.checks-pill-high', '.checks-pill-medium', '.checks-pill-low', '.checks-pill-ok', '.checks-pill-off'])
        expect(rule(sel), sel).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('Q3: the drop bar in Focus', () => {
    // Row rectangles in "In focus": Theme 0-80, Today 100-180, billing 200-280 (midpoints 40, 140, 240). The list
    // itself starts at 0. jsdom has no layout, so the rectangles are set by hand.
    const RECTS: Record<string, [number, number]> = {
      'feature:ui/Theme': [0, 80],
      'feature:ui/Today': [100, 180],
      'project:billing': [200, 280],
    };
    const list = () => document.querySelector('.plan-list[data-col="focus"]') as HTMLElement;
    const row = (key: string) => document.querySelector(`.plan-list > .plan-element[data-key="${key}"]`) as HTMLElement;
    const focusKeys = () =>
      [...document.querySelectorAll('.plan-list[data-col="focus"] > .plan-element')].map((x) => (x as HTMLElement).dataset.key);
    const bar = () => list().querySelector('.plan-drop-bar') as HTMLElement | null;
    /** A drag event with the parts the board reads (dataTransfer, clientY, relatedTarget). */
    function drag(type: string, target: Element, y = 0, related: Element | null = null) {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { setData() {}, effectAllowed: '', dropEffect: '' } });
      Object.defineProperty(e, 'clientY', { value: y });
      Object.defineProperty(e, 'relatedTarget', { value: related });
      target.dispatchEvent(e);
    }

    beforeAll(async () => {
      $('show-plan').click();
      await flush();
      const real = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const key = (this as HTMLElement).dataset?.key;
        const r = key && this.parentElement?.matches('.plan-list') ? RECTS[key] : null;
        if (r) return { top: r[0], bottom: r[1], height: r[1] - r[0], left: 0, right: 300, width: 300, x: 0, y: r[0] } as DOMRect;
        if ((this as HTMLElement).matches?.('.plan-list[data-col="focus"]'))
          return { top: 0, bottom: 300, height: 300, left: 0, right: 300, width: 300, x: 0, y: 0 } as DOMRect;
        return real.call(this);
      };
    });

    it('shows the bar between the rows where releaseIndex will drop the step, for several heights', () => {
      expect(focusKeys()).toEqual(['feature:ui/Theme', 'feature:ui/Today', 'project:billing']);
      drag('dragstart', row('project:billing'));
      // Above the middle of Theme: index 0, the bar above Theme.
      drag('dragover', list(), 10);
      expect(bar()?.dataset.index).toBe('0');
      expect(parseFloat(bar()!.style.top)).toBeLessThanOrEqual(0);
      // Between the middles of Theme and Today: index 1, the bar in the gap between Theme (ends 80) and Today (starts 100).
      drag('dragover', list(), 120);
      expect(bar()?.dataset.index).toBe('1');
      const top = parseFloat(bar()!.style.top);
      expect(top).toBeGreaterThanOrEqual(80 - 3);
      expect(top).toBeLessThanOrEqual(100);
      // Only one bar, and it is decoration for the eye (the live status names the move).
      expect(list().querySelectorAll('.plan-drop-bar').length).toBe(1);
      expect(bar()?.getAttribute('aria-hidden')).toBe('true');
    });

    it('shows no bar where the drop would not move the step', () => {
      // Below the middle of Today, billing would land at index 2, where it already is.
      drag('dragover', list(), 190);
      expect(bar()).toBeNull();
      drag('dragover', list(), 290);
      expect(bar()).toBeNull();
      // Back up: the bar comes back.
      drag('dragover', list(), 10);
      expect(bar()?.dataset.index).toBe('0');
    });

    it('dragleave out of the list removes the bar; dragend removes it too', () => {
      drag('dragleave', list(), 10, document.body);
      expect(bar()).toBeNull();
      drag('dragover', list(), 120);
      expect(bar()).not.toBeNull();
      // A leave into a child of the list (the pointer moved onto a row) keeps it.
      drag('dragleave', list(), 120, row('feature:ui/Theme'));
      expect(bar()).not.toBeNull();
      drag('dragend', row('project:billing'));
      expect(document.querySelector('.plan-drop-bar')).toBeNull();
    });

    it('the drop lands where the bar was, and the bar is gone afterwards', async () => {
      drag('dragstart', row('project:billing'));
      drag('dragover', list(), 120);
      const shown = bar()?.dataset.index;
      expect(shown).toBe('1');
      drag('drop', list(), 120);
      await flush();
      expect(document.querySelector('.plan-drop-bar')).toBeNull();
      expect(focusKeys().indexOf('project:billing')).toBe(Number(shown));
    });

    it('the bar uses a theme token, never hex, and has round ends', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const m = css.match(/\.plan-drop-bar\s*\{([^}]*)\}/);
      expect(m).not.toBeNull();
      expect(m![1]).toMatch(/background:\s*var\(--color-drop-indicator\)/);
      expect(m![1]).toMatch(/height:\s*3px/);
      expect(m![1]).toMatch(/border-radius/);
      expect(m![1]).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    });
  });
});

describe('queueBoardQa1b', () => {
  // =============================================================
  // queueBoardQa1b.test.ts: Focus at the size the owner runs it (QA-1b, Q4): 50 steps in focus, a step with more tasks
  // than fit on a screen, and many open cards to pick from.
  //
  // What the tests prove:
  //   1. The "Add to focus …" picker has a searchable What: a combobox (role, aria-controls, aria-activedescendant) over a
  //      listbox, filtered by id and title (every word must match), with the count of matches in a polite live region.
  //      The arrow keys move the choice, Esc inside the field clears the search first (the dialog stays open) and only an
  //      Esc on an empty field closes the dialog. With a handful of tasks every one is listed, as before.
  //   2. Position is First / After a step / Last (Last stays the default). "After a step" opens a searchable list of the
  //      steps by label (T<n>, task id and title, or the step's name). In the draft picker the step lands at that index;
  //      from a card, the detail panel and the Selection, "Add to focus at …" opens the same picker with the card(s)
  //      chosen, and each position gives the right change payload for POST /api/focus (First at 1, after step k at k+1,
  //      Last without `at`, as the one-click "Add to focus").
  //   3. A step's open task list above 12 tasks is capped with its own scroll area: focusable, labelled with the count
  //      and a visible hint; 12 or fewer stay as they were. In focus with more than 12 steps draws compact rows, every
  //      step has a small menu with Move to top and Move to bottom (and Home/End do the same for a lifted step), and the
  //      QA-1a drop bar still sits exactly where the drop lands.
  // The whole board runs in jsdom with a synthetic queue (no network), as in queueFocusB21.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function task(id: string, project: string, feature: string | null = null) {
    return {
      id,
      title: `Task ${id}`,
      project,
      ...(feature ? { feature } : {}),
      domain: `${project}-${id}`,
      class: 'K',
      value: 5,
      content_min: 60,
      status: 'waiting',
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
    };
  }

  // Step 1 is the feature big/Lots with 15 tasks (more than the 12-row cap); steps 2 to 50 are one task each
  // (task:S-1 to task:S-49). MISC-1 and MISC-2 are outside the focus.
  const BIG = Array.from({ length: 15 }, (_, i) => `BIG-${i + 1}`);
  const STEPS = Array.from({ length: 49 }, (_, i) => `S-${i + 1}`);
  const ORDER = ['feature:big/Lots', ...STEPS.map((id) => `task:${id}`)];

  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        ...BIG.map((id) => task(id, 'big', 'Lots')),
        ...STEPS.map((id) => task(id, 'steps')),
        task('MISC-1', 'misc'),
        task('MISC-2', 'misc'),
      ],
      projects: {
        big: { title: 'Big feature', prefixes: ['BIG-'] },
        steps: { title: 'One task per step', prefixes: ['S-'] },
        misc: { title: 'Odds and ends', prefixes: ['MISC-'] },
      },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      focus: { from: iso, rest: 'wait', order: ORDER, drag_with_dependencies: true },
    };
  }

  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
  const posted: any[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const dialog = () => $('plan-dialog');
  const dialogOpen = () => !$('plan-dialog-background')?.hidden;
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement;
  const key = (target: Element, k: string) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const type = async (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
  };
  const focusList = () => document.querySelector('.plan-list[data-col="focus"]') as HTMLElement;
  const focusKeys = () =>
    [...document.querySelectorAll('.plan-list[data-col="focus"] > .plan-element')].map((x) => (x as HTMLElement).dataset.key);
  const row = (k: string) => document.querySelector(`.plan-list > .plan-element[data-key="${k}"]`) as HTMLElement;
  /** The options a combobox's listbox shows now, as their values. */
  const optionValues = (input: HTMLInputElement) =>
    [...$(input.getAttribute('aria-controls')!).querySelectorAll('[role="option"]')].map(
      (o) => (o as HTMLElement).dataset.value,
    );
  const chosen = (input: HTMLInputElement) =>
    ($(input.getAttribute('aria-controls')!).querySelector('[aria-selected="true"]') as HTMLElement | null)?.dataset.value;
  const dialogButton = (text: string) =>
    [...dialog().querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === text) as HTMLButtonElement;
  const closeDialog = async () => {
    if (!dialogOpen()) return;
    dialogButton('Cancel')?.click();
    await flush();
  };
  const openToolbarPicker = async () => {
    const open = [...document.querySelectorAll('.plan-tool button')].find(
      (b) => (b.textContent ?? '').trim() === 'Add to focus …',
    ) as HTMLButtonElement;
    open.click();
    await flush();
  };
  const position = (value: string) =>
    dialog().querySelector(`input[type="radio"][name="plan-pick-where"][value="${value}"]`) as HTMLInputElement;
  const choosePosition = async (value: string) => {
    const r = position(value);
    r.checked = true;
    r.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string, init?: { body?: string }) => {
          if (filePath.startsWith('/api/focus')) posted.push(JSON.parse(init?.body ?? '{}'));
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/focus')
                  ? { ok: true, can: true, before_text: 'before', after_text: 'after', lines: ['a line'], changed: 'c1' }
                  : filePath.startsWith('/api/task')
                    ? { ok: true, mission: { text: '', path: null }, branch: null }
                    : {},
          };
        };
      },
    });
    await flush();
  }, 60_000);

  beforeEach(() => {
    posted.length = 0;
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('1. the picker: What is searchable', () => {
    beforeAll(async () => {
      $('show-plan').click();
      await flush();
    });

    const what = () => dialog().querySelector('#plan-pick-what') as HTMLInputElement;
    const count = () => $('plan-pick-what-count');

    it('What is a combobox over a listbox, labelled, with every open task not yet a step and the count', async () => {
      await openToolbarPicker();
      const input = what();
      expect(input.getAttribute('role')).toBe('combobox');
      expect(input.getAttribute('aria-autocomplete')).toBe('list');
      expect(dialog().querySelector('label[for="plan-pick-what"]')?.textContent).toBe('What');
      const list = $(input.getAttribute('aria-controls')!);
      expect(list.getAttribute('role')).toBe('listbox');
      // 15 BIG cards (a feature step covers them, but none is its own step) and the two MISC ones; S-1 to S-49 are steps.
      const values = optionValues(input);
      expect(values).toHaveLength(17);
      expect(values).toContain('task:MISC-1');
      expect(values).not.toContain('task:S-1');
      expect(count().getAttribute('aria-live')).toBe('polite');
      expect(count().textContent).toBe('17 tasks');
      // One option is chosen from the start (the first), and the field points at it.
      expect(chosen(input)).toBe(values[0]);
      // The parts the draft picker leaves out are not drawn as the text "null".
      expect(dialog().textContent).not.toMatch(/null/);
      expect(input.getAttribute('aria-activedescendant')).toBe(list.querySelector('[aria-selected="true"]')!.id);
    });

    it('filters by id and by title, every word must match, and says how many match', async () => {
      const input = what();
      await type(input, 'misc');
      expect(optionValues(input)).toEqual(['task:MISC-1', 'task:MISC-2']);
      expect(count().textContent).toBe('2 of 17 match');
      await type(input, 'BIG-1');
      expect(optionValues(input)).toEqual(['task:BIG-1', 'task:BIG-10', 'task:BIG-11', 'task:BIG-12', 'task:BIG-13', 'task:BIG-14', 'task:BIG-15']);
      // A title word and an id word together.
      await type(input, 'task misc-2');
      expect(optionValues(input)).toEqual(['task:MISC-2']);
      expect(count().textContent).toBe('1 of 17 match');
      // The choice follows the filter: the only match is chosen.
      expect(chosen(input)).toBe('task:MISC-2');
      await type(input, 'nothing like this');
      expect(optionValues(input)).toEqual([]);
      expect(count().textContent).toBe('No matches');
      expect(dialogButton('Add').disabled).toBe(true);
      await type(input, '');
      expect(optionValues(input)).toHaveLength(17);
      expect(dialogButton('Add').disabled).toBe(false);
    });

    it('the arrow keys move the choice, and aria-activedescendant follows', async () => {
      const input = what();
      await type(input, 'misc');
      expect(chosen(input)).toBe('task:MISC-1');
      key(input, 'ArrowDown');
      expect(chosen(input)).toBe('task:MISC-2');
      expect(input.getAttribute('aria-activedescendant')).toBe(
        $(input.getAttribute('aria-controls')!).querySelector('[aria-selected="true"]')!.id,
      );
      // The last stays the last (no wrap, so the count of presses is predictable); up goes back.
      key(input, 'ArrowDown');
      expect(chosen(input)).toBe('task:MISC-2');
      key(input, 'ArrowUp');
      expect(chosen(input)).toBe('task:MISC-1');
      // A click on an option chooses it too.
      ($(input.getAttribute('aria-controls')!).querySelectorAll('[role="option"]')[1] as HTMLElement).click();
      expect(chosen(input)).toBe('task:MISC-2');
    });

    it('Esc with text clears the search and keeps the dialog open; Esc on an empty field closes it', async () => {
      const input = what();
      await type(input, 'misc');
      key(input, 'Escape');
      await flush();
      expect(dialogOpen()).toBe(true);
      expect(input.value).toBe('');
      expect(optionValues(input)).toHaveLength(17);
      key(input, 'Escape');
      await flush();
      expect(dialogOpen()).toBe(false);
    });

    it('a change of Kind refills the list and clears the search', async () => {
      await openToolbarPicker();
      await type(what(), 'misc');
      const kind = dialog().querySelector('#plan-pick-kind') as HTMLSelectElement;
      kind.value = 'project';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      expect(what().value).toBe('');
      // big and steps are covered by steps of their own? No: only feature:big/Lots and task steps are steps, so every
      // project is offered.
      expect(optionValues(what())).toEqual(expect.arrayContaining(['project:big', 'project:steps', 'project:misc']));
      expect(count().textContent).toMatch(/^\d+ projects$/);
      await closeDialog();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('2. position: First, After a step, Last', () => {
    const after = () => dialog().querySelector('#plan-pick-after') as HTMLInputElement;

    it('the position control is a labelled group of three choices, Last by default, and the step list is hidden', async () => {
      await openToolbarPicker();
      const group = dialog().querySelector('fieldset.plan-pick-where') as HTMLFieldSetElement;
      expect(group.querySelector('legend')?.textContent).toBe('Position');
      expect([...group.querySelectorAll('input[type="radio"]')].map((r) => (r as HTMLInputElement).value)).toEqual([
        'first',
        'after',
        'last',
      ]);
      expect(position('last').checked).toBe(true);
      expect((after().closest('.plan-pick-after') as HTMLElement).hidden).toBe(true);
      // No 51-item select any more.
      expect(dialog().querySelector('select[aria-label="Position"]')).toBeNull();
    });

    it('"After a step" shows a searchable list of the steps by label, the last step chosen', async () => {
      await choosePosition('after');
      expect((after().closest('.plan-pick-after') as HTMLElement).hidden).toBe(false);
      expect(after().getAttribute('role')).toBe('combobox');
      const labels = [...$(after().getAttribute('aria-controls')!).querySelectorAll('[role="option"]')].map((o) =>
        (o.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      expect(labels).toHaveLength(50);
      expect(labels[0]).toBe('T1 Lots big');
      expect(labels[1]).toBe('T2 S-1 Task S-1');
      expect(chosen(after())).toBe('task:S-49');
      expect($('plan-pick-after-count').textContent).toBe('50 steps');
      await type(after(), 's-3');
      expect($('plan-pick-after-count').textContent).toBe('11 of 50 match');
    });

    it('the draft picker: after step 3 puts the task at step 4 in the draft, nothing is posted', async () => {
      await type(after(), 'S-2 Task');
      // S-2 is step 3.
      expect(chosen(after())).toBe('task:S-2');
      const what = dialog().querySelector('#plan-pick-what') as HTMLInputElement;
      await type(what, 'MISC-1');
      dialogButton('Add').click();
      await flush();
      expect(focusKeys()[3]).toBe('task:MISC-1');
      expect(posted).toEqual([]);
      // First puts the next one at the top.
      await openToolbarPicker();
      await type(dialog().querySelector('#plan-pick-what') as HTMLInputElement, 'MISC-2');
      await choosePosition('first');
      dialogButton('Add').click();
      await flush();
      expect(focusKeys()[0]).toBe('task:MISC-2');
      // Forget the draft for the next tests.
      ([...document.querySelectorAll('.plan-tool button')].find((b) => b.textContent === 'Discard') as HTMLButtonElement).click();
      await flush();
      expect(focusKeys()).toEqual(ORDER);
    });

    it('with a handful of steps or none, it works as before (Last is step n+1)', async () => {
      await openToolbarPicker();
      await type(dialog().querySelector('#plan-pick-what') as HTMLInputElement, 'MISC-1');
      dialogButton('Add').click();
      await flush();
      expect(focusKeys().at(-1)).toBe('task:MISC-1');
      ([...document.querySelectorAll('.plan-tool button')].find((b) => b.textContent === 'Discard') as HTMLButtonElement).click();
      await flush();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('2b. "Add to focus at …" from a card, the panel and the Selection', () => {
    beforeAll(async () => {
      $('show-flat')?.click();
      await flush();
    });

    it('the card keeps the one-click "Add to focus" and has an "at …" button beside it', async () => {
      const footer = card('MISC-1').querySelector('.summary-footer') as HTMLElement;
      expect((footer.querySelector('button.focus-add') as HTMLElement).textContent).toBe('Add to focus');
      const at = footer.querySelector('button.focus-add-at') as HTMLButtonElement;
      expect(at).not.toBeNull();
      // The visible text is part of the accessible name (WCAG 2.5.3).
      expect(at.getAttribute('aria-label')!.toLowerCase()).toContain((at.textContent ?? '').toLowerCase().trim());
      // The one click still adds last: no `at`.
      (footer.querySelector('button.focus-add') as HTMLButtonElement).click();
      await flush();
      expect(posted[0]).toEqual({ change: { action: 'add', steps: ['task:MISC-1'] }, dry: true });
      await closeDialog();
    });

    it('"at …" opens the picker with the card chosen, and each position gives the right change payload', async () => {
      const open = async () => {
        (card('MISC-1').querySelector('button.focus-add-at') as HTMLButtonElement).click();
        await flush();
      };
      await open();
      expect(dialog().querySelector('#plan-dialog-title')?.textContent).toBe('Add to focus at …');
      // The card is chosen; there is no Kind or What to pick.
      expect(dialog().querySelector('#plan-pick-kind')).toBeNull();
      expect(dialog().querySelector('#plan-pick-what')).toBeNull();
      expect(dialog().querySelector('.plan-pick-chosen')?.textContent).toMatch(/MISC-1/);
      // The detail panel did not open.
      expect($('panel').hidden).toBe(true);

      // Last (the default): no `at`, the same change as the one click.
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1'] }, dry: true });
      await closeDialog();

      // First: at 1.
      await open();
      await choosePosition('first');
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1'], at: 1 }, dry: true });
      expect(dialog().textContent).toMatch(/at step 1/);
      // Confirm saves with the same change.
      (dialog().querySelector('.button-filled') as HTMLButtonElement).click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1'], at: 1 }, expect: 'c1' });

      // After step 3 (S-2): at 4.
      await open();
      await choosePosition('after');
      await type(dialog().querySelector('#plan-pick-after') as HTMLInputElement, 'S-2 Task');
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1'], at: 4 }, dry: true });
      await closeDialog();

      // After the last step is the same as Last: no `at`.
      await open();
      await choosePosition('after');
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1'] }, dry: true });
      await closeDialog();
    });

    it('the detail panel has "Add to focus at …" beside "Add to focus"', async () => {
      (card('MISC-2').querySelector('.summary-button') as HTMLButtonElement).click();
      await flush();
      const texts = [...$('panel').querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());
      expect(texts).toContain('Add to focus');
      const at = [...$('panel').querySelectorAll('button')].find((b) => b.textContent === 'Add to focus at …') as HTMLButtonElement;
      expect(at).toBeDefined();
      at.click();
      await flush();
      expect(dialog().querySelector('.plan-pick-chosen')?.textContent).toMatch(/MISC-2/);
      await choosePosition('first');
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-2'], at: 1 }, dry: true });
      await closeDialog();
      ($('panel').querySelector('.button-icon') as HTMLButtonElement | null)?.click();
      await flush();
    });

    it('the Selection has "Add to focus at …" that opens the picker with every selected outside task chosen', async () => {
      for (const id of ['MISC-1', 'MISC-2', 'S-1']) {
        (card(id).querySelector('.mark-box input') as HTMLInputElement).click();
        await flush();
      }
      const actions = [...$('optionLine').querySelectorAll('[data-action]')] as HTMLElement[];
      expect(actions.map((b) => b.dataset.action)).toContain('focus-add');
      const at = actions.find((b) => b.dataset.action === 'focus-add-at') as HTMLButtonElement;
      expect(at?.textContent).toBe('Add to focus at …');
      at.click();
      await flush();
      const listed = dialog().querySelector('.plan-pick-chosen')?.textContent ?? '';
      expect(listed).toMatch(/MISC-1/);
      expect(listed).toMatch(/MISC-2/);
      // S-1 is a step already, so it is not added (as the one-click bulk add).
      expect(listed).not.toMatch(/S-1\b/);
      await choosePosition('first');
      dialogButton('Preview').click();
      await flush();
      expect(posted.at(-1)).toEqual({ change: { action: 'add', steps: ['task:MISC-1', 'task:MISC-2'], at: 1 }, dry: true });
      await closeDialog();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------
  describe('3. a long task list, 50 steps, Move to top and bottom', () => {
    beforeAll(async () => {
      $('show-plan').click();
      await flush();
    });

    it('a step with 15 tasks: the open list is capped with a focusable, labelled scroll area and a visible hint', async () => {
      const toggle = row('feature:big/Lots').querySelector('.plan-tasks-toggle') as HTMLButtonElement;
      expect(toggle.textContent).toMatch(/Tasks \(15\)/);
      toggle.click();
      await flush();
      const list = row('feature:big/Lots').querySelector('.plan-tasks-list') as HTMLElement;
      expect(list.classList.contains('is-capped')).toBe(true);
      expect(list.getAttribute('tabindex')).toBe('0');
      expect(list.getAttribute('aria-label')).toMatch(/15 tasks/);
      expect(list.querySelectorAll('li')).toHaveLength(15);
      const hint = row('feature:big/Lots').querySelector('.plan-tasks-hint') as HTMLElement;
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toMatch(/15/);
      expect(hint.textContent).toMatch(/scroll/i);
      // A long title stays one line with the full text in the title.
      expect((list.querySelector('.plan-tasks-title') as HTMLElement).getAttribute('title')).toBe('Task BIG-1');
    });

    it('a step with 12 tasks or fewer is not capped (no scroll area, no hint)', async () => {
      const toggle = row('task:S-1').querySelector('.plan-tasks-toggle') as HTMLButtonElement;
      toggle.click();
      await flush();
      const list = row('task:S-1').querySelector('.plan-tasks-list') as HTMLElement;
      expect(list.classList.contains('is-capped')).toBe(false);
      expect(list.hasAttribute('tabindex')).toBe(false);
      expect(row('task:S-1').querySelector('.plan-tasks-hint')).toBeNull();
    });

    it('the CSS caps the list at 12 rows with its own scroll and a focus ring, with tokens only', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const capped = css.match(/\.plan-tasks-list\.is-capped\s*\{([^}]*)\}/);
      expect(capped).not.toBeNull();
      expect(capped![1]).toMatch(/max-height:\s*calc\(12\s*\*\s*var\(--plan-task-row\)/);
      expect(capped![1]).toMatch(/overflow-y:\s*auto/);
      expect(css).toMatch(/\.plan-tasks-list\.is-capped:focus-visible\s*\{[^}]*outline/);
      // Tokens only. The one raw color allowed is the board's black menu shadow (the same in both modes).
      for (const block of css.match(/\.plan-(tasks|list-compact|step-menu|pick)[^{]*\{[^}]*\}/g) ?? [])
        expect(block.replace(/rgb\(0 0 0 \/ [\d.]+\)/g, '')).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    });

    it('In focus with more than 12 steps draws compact rows; the steps keep their order and labels', () => {
      expect(focusKeys()).toHaveLength(50);
      expect(focusList().classList.contains('plan-list-compact')).toBe(true);
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
      expect(css).toMatch(/\.plan-list-compact\s*>\s*\.plan-element\s*\{/);
    });

    it('every step has a menu with Move to top and Move to bottom; they move the step in the draft', async () => {
      const menuButton = (k: string) => row(k).querySelector('.plan-step-menu-button') as HTMLButtonElement;
      const b = menuButton('task:S-30');
      expect(b.getAttribute('aria-haspopup')).toBe('menu');
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(b.getAttribute('aria-label')).toMatch(/S-30/);
      b.click();
      await flush();
      expect(menuButton('task:S-30').getAttribute('aria-expanded')).toBe('true');
      const menu = row('task:S-30').querySelector('[role="menu"]') as HTMLElement;
      const items = [...menu.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
      expect(items.map((x) => x.textContent)).toEqual(['Move to top', 'Move to bottom']);
      // The first item has focus, the arrows move between them, Esc closes and gives the focus back.
      expect(document.activeElement).toBe(items[0]);
      key(items[0], 'ArrowDown');
      expect(document.activeElement).toBe(items[1]);
      key(items[1], 'Escape');
      await flush();
      expect(row('task:S-30').querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(menuButton('task:S-30'));

      menuButton('task:S-30').click();
      await flush();
      (row('task:S-30').querySelector('[role="menuitem"]') as HTMLButtonElement).click();
      await flush();
      expect(focusKeys()[0]).toBe('task:S-30');
      expect(document.querySelector('.plan-draft')?.textContent).toMatch(/Draft, not saved/);
      // The focus stays on the moved step's menu button.
      expect(document.activeElement).toBe(menuButton('task:S-30'));

      menuButton('task:S-30').click();
      await flush();
      const top = [...row('task:S-30').querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
      // Already first: Move to top is disabled.
      expect(top[0].disabled).toBe(true);
      top[1].click();
      await flush();
      expect(focusKeys().at(-1)).toBe('task:S-30');
      expect(posted).toEqual([]);
    });

    it('a lifted step: Home moves it to the top and End to the bottom', async () => {
      const r = () => row('task:S-10');
      r().focus();
      key(r(), ' ');
      await flush();
      key(r(), 'Home');
      await flush();
      expect(focusKeys()[0]).toBe('task:S-10');
      key(r(), 'End');
      await flush();
      expect(focusKeys().at(-1)).toBe('task:S-10');
      key(r(), 'Escape');
      await flush();
      // Esc put back the draft from before the lift (S-30 at the bottom from the test above).
      expect(focusKeys().at(-1)).toBe('task:S-30');
      ([...document.querySelectorAll('.plan-tool button')].find((b) => b.textContent === 'Discard') as HTMLButtonElement).click();
      await flush();
      expect(focusKeys()).toEqual(ORDER);
    });

    describe('the drop bar with 50 compact rows', () => {
      // Rows 30 px tall with a 4 px gap: row i spans 34*i to 34*i+30 (midpoint 34*i+15). jsdom has no layout.
      let real: typeof Element.prototype.getBoundingClientRect;
      beforeAll(() => {
        real = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function (this: Element) {
          const el = this as HTMLElement;
          if (el.matches?.('.plan-list[data-col="focus"]'))
            return { top: 0, bottom: 1700, height: 1700, left: 0, right: 300, width: 300, x: 0, y: 0 } as DOMRect;
          if (el.matches?.('.plan-list[data-col="focus"] > .plan-element')) {
            const i = [...el.parentElement!.querySelectorAll(':scope > .plan-element')].indexOf(el);
            return { top: 34 * i, bottom: 34 * i + 30, height: 30, left: 0, right: 300, width: 300, x: 0, y: 34 * i } as DOMRect;
          }
          return real.call(this);
        };
      });
      afterAll(() => {
        Element.prototype.getBoundingClientRect = real;
      });
      function drag(kind: string, target: Element, y = 0) {
        const e = new Event(kind, { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'dataTransfer', { value: { setData() {}, effectAllowed: '', dropEffect: '' } });
        Object.defineProperty(e, 'clientY', { value: y });
        Object.defineProperty(e, 'relatedTarget', { value: null });
        target.dispatchEvent(e);
      }

      it('the bar sits where releaseIndex drops the step, and the drop lands there', async () => {
        // Drag the last step (S-49, row 49). y 150 is above the middle of row 4 (151): index 4 among the other rows.
        drag('dragstart', row('task:S-49'));
        drag('dragover', focusList(), 150);
        const bar = focusList().querySelector('.plan-drop-bar') as HTMLElement;
        expect(bar.dataset.index).toBe('4');
        // Between row 3 (ends 132) and row 4 (starts 136).
        const top = parseFloat(bar.style.top);
        expect(top).toBeGreaterThanOrEqual(132 - 3);
        expect(top).toBeLessThanOrEqual(136);
        drag('drop', focusList(), 150);
        await flush();
        expect(document.querySelector('.plan-drop-bar')).toBeNull();
        expect(focusKeys().indexOf('task:S-49')).toBe(4);
        ([...document.querySelectorAll('.plan-tool button')].find((b) => b.textContent === 'Discard') as HTMLButtonElement).click();
        await flush();
      });
    });
  });
});

describe('queueBoardQa1d', () => {
  // =============================================================
  // queueBoardQa1d.test.ts: the top bar and the focus line keep a fixed size (QA-1d: Q9, Q10 and Q11).
  //
  // What the tests prove:
  //   - Q9: "Select all matches" is out of the top bar. The same action is the first row of the Filter menu
  //     ("Select all N matches", disabled as "All N matches selected" once they are), and Ctrl/Cmd+A still selects
  //     every match. Row 2 of the top bar holds the same elements with and without a search or filter, and the Filter
  //     button has a fixed width, so the bar keeps its width.
  //   - Q10: the Selection button is gone. The Filter menu has Quick filters (the built-ins, each with its explanation),
  //     then Saved (your own, with "Save current as…" and Delete), then the old filter sections. A saved filter from the
  //     old storage key loads and restores search, filter and grouping; a quick filter resets search and filter. The
  //     Filter button says what is active ("Filter · 2", "Filter · Ready in focus"), cut with an ellipsis, with a tooltip
  //     and a matching aria-label. "Show all" is at the top of the menu when anything is active. The word "selection"
  //     means ticked cards only.
  //   - Q11: the focus line is one line. A pure function (QueueA11y.focusFit) says how many steps fit; what does not fit
  //     goes into "+N more", a popover with every step (arrow keys, Esc, focus back on the button, aria-expanded). The
  //     current step is always shown, and "Edit focus" stays last in the row, outside the step list.
  // Render tests do not work in jsdom, so layout rules are read from board.css and the widths the fit uses are stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const A = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as {
    focusFit: (a: { widths: number[]; available: number; more: number; gap?: number }) => number;
    emptyReason: (a: Record<string, unknown>) => { text: string; action: string | null; label: string | null };
    chainHidden: (c: Array<Record<string, unknown>>) => Array<{ text: string }>;
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const DOCS = join(__dirname, '..', '..', '..', '..', 'plugin', 'docs');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  // ---- A small CSS reader (top-level rules only) ----------------------------------------------------------------------
  function base(selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const selectors = m[1].split(',').map((s) => s.trim());
      if (!selectors.includes(selector)) continue;
      for (const d of m[2].split(';')) {
        const colon = d.indexOf(':');
        if (colon > 0) out[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
      }
    }
    return out;
  }

  // ---- The board in jsdom: 20 tasks, one feature each, and a focus with 20 long-named steps ---------------------------
  const LONG = (i: number) => `A long feature name for step ${i} that never fits on a narrow line`;
  function makeQueue() {
    const tasks = Array.from({ length: 20 }, (_, n) => ({
      id: `EX-${n + 1}`,
      title: `Task ${n + 1}`,
      feature: LONG(n + 1),
      domain: 'ui',
      class: 'K',
      value: 5,
      content_min: 30,
      status: 'waiting',
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/EX-${n + 1}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/EX-${n + 1}.md`,
      added_by: 'test',
      added_at: iso,
    }));
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks,
      projects: { ex: { title: 'Example', prefixes: ['EX-'] }, other: { title: 'Other', prefixes: ['OT-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      focus: {
        order: tasks.map((k) => `feature:ex/${k.feature}`),
        rest: 'wait',
        from: iso,
        now_count: 1,
      },
    };
  }
  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const key = (target: Element, k: string, extra: object = {}) =>
    target.dispatchEvent(new (window as any).KeyboardEvent('keydown', { key: k, bubbles: true, ...extra }));

  /** A saved filter as the old Selection menu wrote it (same storage key, same shape). */
  const OLD_SAVED = [
    {
      // Long, but within the 60 characters ownViews() accepts.
      name: 'Mine, with a long name the Filter button cuts short',
      view: 'flat',
      search: 'ex-2',
      filter: { projects: ['ex'] },
      grouping: 'feature',
      special: null,
    },
  ];

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        localStorage.setItem('queue-board-views', JSON.stringify(OLD_SAVED));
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
    $('show-flat').click();
    await flush();
  }, 60_000);

  const menu = () => $('filter-menu');
  function openFilter() {
    if (menu().hidden) $('filter-button').click();
    return menu();
  }
  function closeFilter() {
    if (!menu().hidden) $('filter-button').click();
  }
  async function search(text: string) {
    const s = $('search') as HTMLInputElement;
    s.value = text;
    s.dispatchEvent(new Event('input'));
    await wait(200);
    await flush();
  }
  /** Everything shown in row 2 of the top bar, as a signature (id or class, and whether it is hidden). */
  function row2Signature() {
    const row = document.querySelector('.top-row2') as HTMLElement;
    return [...row.querySelectorAll('*')]
      .filter((e) => !(e as HTMLElement).closest('[hidden]') && !(e as HTMLElement).closest('#filter-menu'))
      .map((e) => `${e.tagName}#${e.id}.${(e as HTMLElement).className}`);
  }
  const markedCount = () => document.querySelectorAll('.summary.marked').length;

  // ---- Q9 ---------------------------------------------------------------------------------------------------------------

  describe('Q9: "Select all matches" left the top bar', () => {
    it('there is no #mark-match in the page, and the search group holds only the search and Filter', () => {
      expect($('mark-match')).toBeNull();
      expect(html).not.toMatch(/id="mark-match"/);
      // J6: the structured search's suggestions float under the box (position absolute) and its live region is for a
      // screen reader only (hidden-for-eye), so neither takes room in the row; the row's own controls stay these two.
      const kids = [...$('search-filter').children].map((e) => e.id || e.className);
      expect(kids).toEqual(['search', 'search-help', 'search-hint-live', 'filter']);
      expect($('search-help').hidden).toBe(true);
      expect($('search-hint-live').className).toBe('hidden-for-eye');
    });

    it('the top bar keeps the same elements, and the Filter button its fixed width, with a search and a filter', async () => {
      const before = row2Signature();
      await search('ex-1');
      const m = openFilter();
      (m.querySelector('#f-projects-ex') as HTMLInputElement).click();
      await flush();
      closeFilter();
      expect($('filter-button').textContent).toMatch(/^Filter · /);
      // The only change is the Filter button's "active" class, which changes its colors and nothing that has a size
      // (an outline, from the forced-colors rule, takes no layout space either).
      const plain = (sig: string[]) => sig.map((s) => s.replace(/ active\b/, ''));
      expect(plain(row2Signature())).toEqual(plain(before));
      for (const prop of Object.keys(base('.filter-button.active')))
        expect(prop).toMatch(/^(background|color|border-color|outline)$/);
      // The width does not follow the label: a fixed width that never grows or shrinks in the flex row.
      const b = base('.filter-fixed');
      expect(b.width).toMatch(/^\d+px$/);
      expect(b.flex).toBe('none');
      const label = base('.filter-label');
      expect(label['text-overflow']).toBe('ellipsis');
      expect(label['white-space']).toBe('nowrap');
      expect(label.overflow).toBe('hidden');
    });

    it('the Filter menu starts with "Select all N matches", which selects them and then reads as done', async () => {
      const m = openFilter();
      const first = m.firstElementChild as HTMLElement;
      const button = first.querySelector('[data-focus="mark-match"]') as HTMLButtonElement;
      expect(button).not.toBeNull();
      // ex-1 matches EX-1 and EX-10 to EX-19: 11 cards.
      expect(button.textContent).toBe('Select all 11 matches');
      expect(button.disabled).toBe(false);
      button.click();
      await flush();
      expect(markedCount()).toBe(11);
      // The menu closes with focus on Filter, so the next step (the selection menu) is one Tab away.
      expect(menu().hidden).toBe(true);
      const again = openFilter().querySelector('[data-focus="mark-match"]') as HTMLButtonElement;
      expect(again.textContent).toBe('All 11 matches selected');
      expect(again.disabled).toBe(true);
      key(menu(), 'Escape');
      key(document.body, 'Escape');
      await flush();
      expect(markedCount()).toBe(0);
    });

    it('Ctrl/Cmd+A still selects every match', async () => {
      (document.activeElement as HTMLElement)?.blur?.();
      key(document.body, 'a', { ctrlKey: true });
      await flush();
      expect(markedCount()).toBe(11);
      key(document.body, 'Escape');
      await flush();
      expect(markedCount()).toBe(0);
    });

    it('without search or filter the row is not in the menu', async () => {
      await search('');
      const m = openFilter();
      (m.querySelector('[data-focus="show-all"]') as HTMLButtonElement)?.click();
      await flush();
      expect(openFilter().querySelector('[data-focus="mark-match"]')).toBeNull();
      closeFilter();
    });
  });

  // ---- Q10 --------------------------------------------------------------------------------------------------------------

  describe('Q10: the Selection button is folded into the Filter menu', () => {
    it('no Selection button or menu in the top bar', () => {
      expect($('views')).toBeNull();
      expect($('views-menu')).toBeNull();
      expect(html).not.toMatch(/>\s*Selection\s*</);
    });

    it('the menu has Quick filters, then Saved, then the filter sections', () => {
      const m = openFilter();
      const titles = [...m.querySelectorAll('.filter-section h3')].map((h) => h.textContent);
      expect(titles.slice(0, 2)).toEqual(['Quick filters', 'Saved']);
      expect(titles).toContain('Show');
      expect(titles).toContain('Projects');
      expect(titles.indexOf('Show')).toBeGreaterThan(1);
      const quick = [...m.querySelectorAll('.filter-section')][0];
      const rows = [...quick.querySelectorAll('.view-option')] as HTMLElement[];
      expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
        'Focus now',
        'Ready in focus',
        'Outside focus, ready',
        'On hold',
        'Sort',
        'New since last visit',
      ]);
      for (const r of rows) {
        const explain = r.querySelector('.view-explain') as HTMLElement;
        expect(explain.textContent?.length).toBeGreaterThan(10);
        expect(r.getAttribute('aria-describedby')).toBe(explain.id);
      }
      closeFilter();
    });

    it('a saved filter from the old storage key loads and restores search, filter and grouping', async () => {
      const m = openFilter();
      const saved = [...m.querySelectorAll('.filter-section')][1];
      const row = saved.querySelector('.view-option') as HTMLButtonElement;
      expect(row.getAttribute('aria-label')).toBe(OLD_SAVED[0].name);
      expect(saved.querySelector('.pause-button')?.textContent).toBe('Delete');
      row.click();
      await flush();
      expect(($('search') as HTMLInputElement).value).toBe('ex-2');
      expect(($('grouping') as HTMLSelectElement).value).toBe('feature');
      const f = openFilter();
      expect((f.querySelector('#f-projects-ex') as HTMLInputElement).checked).toBe(true);
      closeFilter();
    });

    it('the Filter button names the active saved filter, cut short, with the full name in the tooltip', () => {
      const b = $('filter-button');
      const label = b.querySelector('.filter-label') as HTMLElement;
      expect(label.textContent).toBe(`Filter · ${OLD_SAVED[0].name}`);
      expect(b.title).toContain(OLD_SAVED[0].name);
      expect(b.getAttribute('aria-label')).toBe(`Filter, ${OLD_SAVED[0].name} in use, 1 active`);
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(b.classList.contains('active')).toBe(true);
    });

    it('a quick filter resets search and filter, and the button names it', async () => {
      const m = openFilter();
      (m.querySelector('[aria-label="On hold"]') as HTMLButtonElement).click();
      await flush();
      expect(($('search') as HTMLInputElement).value).toBe('');
      expect($('filter-button').querySelector('.filter-label')?.textContent).toBe('Filter · On hold');
      expect($('filter-button').getAttribute('aria-label')).toBe('Filter, On hold in use');
      const f = openFilter();
      expect((f.querySelector('#f-projects-ex') as HTMLInputElement).checked).toBe(false);
    });

    it('"Show all" sits at the top when anything is active, and clears it', async () => {
      const m = openFilter();
      const top = m.firstElementChild as HTMLElement;
      const all = top.querySelector('[data-focus="show-all"]') as HTMLButtonElement;
      expect(all?.textContent).toBe('Show all');
      all.click();
      await flush();
      expect($('filter-button').querySelector('.filter-label')?.textContent).toBe('Filter');
      expect($('filter-button').getAttribute('aria-label')).toBe('Filter');
      expect(openFilter().querySelector('[data-focus="show-all"]')).toBeNull();
    });

    it('with only checked filters the button shows the count', async () => {
      const m = openFilter();
      (m.querySelector('#f-projects-ex') as HTMLInputElement).click();
      await flush();
      expect($('filter-button').querySelector('.filter-label')?.textContent).toBe('Filter · 1');
      expect($('filter-button').getAttribute('aria-label')).toBe('Filter, 1 active');
    });

    it('"Save current as…" saves under the same key, and Delete removes it', async () => {
      const m = openFilter();
      const save = m.querySelector('[data-focus="save-as"]') as HTMLButtonElement;
      expect(save.textContent).toBe('Save current as…');
      save.click();
      const field = menu().querySelector('#view-name') as HTMLInputElement;
      expect(field).not.toBeNull();
      expect(document.activeElement).toBe(field);
      field.value = 'Only ex';
      key(field, 'Enter');
      await flush();
      const stored = JSON.parse(localStorage.getItem('queue-board-views') ?? '[]');
      expect(stored.map((v: any) => v.name)).toEqual([OLD_SAVED[0].name, 'Only ex']);
      expect(stored[1].filter.projects).toEqual(['ex']);
      const saved = [...menu().querySelectorAll('.filter-section')][1];
      const del = [...saved.querySelectorAll('.pause-button')].find((b) =>
        (b.getAttribute('title') ?? '').includes('Only ex'),
      ) as HTMLButtonElement;
      del.click();
      await flush();
      expect(JSON.parse(localStorage.getItem('queue-board-views') ?? '[]')).toHaveLength(1);
    });

    it('the arrow keys move through quick filters, saved filters and checkboxes; Esc closes with focus on Filter', () => {
      closeFilter();
      const m = openFilter();
      const rows = [...m.querySelectorAll('.view-option, input[type="checkbox"]')] as HTMLElement[];
      expect(document.activeElement).toBe(rows[0]);
      for (let i = 0; i < 7; i++) key(document.activeElement as Element, 'ArrowDown');
      // Six quick filters, one saved filter, then the first checkbox.
      expect(document.activeElement).toBe(rows[7]);
      expect((rows[7] as HTMLInputElement).type).toBe('checkbox');
      key(document.activeElement as Element, 'ArrowUp');
      expect(document.activeElement).toBe(rows[6]);
      key(document.activeElement as Element, 'Escape');
      expect(m.hidden).toBe(true);
      expect(document.activeElement).toBe($('filter-button'));
      expect($('filter-button').getAttribute('aria-expanded')).toBe('false');
    });

    it('"selection" means ticked cards only: the help, the empty state and the chain line say filter', () => {
      const board = clientSource('board/');
      expect(board).not.toMatch(/'"Selection" has built-in/);
      expect(board).toMatch(/Quick filters/);
      expect(A.emptyReason({ text: 'Nothing here.', selection: 'On hold' }).text).toBe(
        'Nothing here. Filter "On hold" is in use.',
      );
      expect(A.chainHidden([{ cause: 'selection', n: 1, name: 'On hold' }])[0].text).toBe(
        '1 outside the filter "On hold"',
      );
      const doc = readFileSync(join(DOCS, 'board.md'), 'utf8');
      expect(doc).toMatch(/Quick filters/);
      expect(doc).not.toMatch(/\*\*Selection\*\* is a/);
    });
  });

  // ---- Q11 --------------------------------------------------------------------------------------------------------------

  describe('Q11: the pure fit function', () => {
    it('everything fits: every step is shown and there is no "+N more"', () => {
      expect(A.focusFit({ widths: [100, 100, 100], available: 1000, more: 60, gap: 4 })).toBe(3);
      // Exactly fits without the more button: 3 * 100 + 2 * 4.
      expect(A.focusFit({ widths: [100, 100, 100], available: 308, more: 60, gap: 4 })).toBe(3);
    });

    it('when not everything fits, room is kept for "+N more"', () => {
      // 100 + 4 + 100 + 4 + 60 = 268.
      expect(A.focusFit({ widths: [100, 100, 100], available: 268, more: 60, gap: 4 })).toBe(2);
      expect(A.focusFit({ widths: [100, 100, 100], available: 267, more: 60, gap: 4 })).toBe(1);
    });

    it('the current (first) step is always shown, and no steps give 0', () => {
      expect(A.focusFit({ widths: [400, 100], available: 50, more: 60, gap: 4 })).toBe(1);
      expect(A.focusFit({ widths: [], available: 500, more: 60, gap: 4 })).toBe(0);
      // Bad numbers count as 0 width.
      expect(A.focusFit({ widths: [NaN, 10], available: 100, more: 10 })).toBe(2);
    });
  });

  describe('Q11: the focus line is one line', () => {
    const restore: Array<() => void> = [];
    /** Stubs a layout: every step 120 px, the "+N more" button 60 px, the step list `list` px wide. */
    function stubLayout(list: number) {
      const proto = (window as any).HTMLElement.prototype;
      for (const prop of ['offsetWidth', 'clientWidth']) {
        const had = Object.getOwnPropertyDescriptor(proto, prop);
        Object.defineProperty(proto, prop, {
          configurable: true,
          get(this: HTMLElement) {
            if (this.classList.contains('focus-step-list')) return list;
            if (this.classList.contains('focus-item')) return 120;
            if (this.classList.contains('focus-more-button')) return 60;
            return 0;
          },
        });
        restore.push(() => (had ? Object.defineProperty(proto, prop, had) : delete proto[prop]));
      }
    }
    afterAll(() => restore.forEach((r) => r()));

    it('the row never wraps, the steps are cut with an ellipsis and Edit focus never shrinks', () => {
      expect(base('.focus-row')['flex-wrap']).toBe('nowrap');
      expect(base('.focus-row').overflow).toBe('hidden');
      const list = base('.focus-step-list');
      expect(list['flex-wrap']).toBe('nowrap');
      expect(list['min-width']).toBe('0');
      expect(list.overflow).toBe('hidden');
      const step = base('.focus-step');
      expect(step['text-overflow']).toBe('ellipsis');
      expect(step.overflow).toBe('hidden');
      expect(step['max-width']).toMatch(/^\d+px$/);
      const edit = base('.focus-edit');
      expect(edit.flex).toBe('none');
      expect(edit['margin-left']).toBe('auto');
      expect(base('.focus-more-button').flex).toBe('none');
    });

    it('every step is drawn with its full name in the tooltip', () => {
      const steps = [...document.querySelectorAll('.focusLine .focus-step')] as HTMLElement[];
      expect(steps).toHaveLength(20);
      expect(steps[4].title).toContain(LONG(5));
    });

    it('what does not fit goes into "+N more", and the first step stays visible', async () => {
      stubLayout(500);
      window.dispatchEvent(new Event('resize'));
      await flush();
      const items = [...document.querySelectorAll('.focusLine .focus-item')] as HTMLElement[];
      // 3 * 120 + 60 <= 500 < 4 * 120 + 60.
      expect(items.filter((i) => !i.hidden)).toHaveLength(3);
      expect(items[0].hidden).toBe(false);
      const more = document.querySelector('.focus-more-button') as HTMLButtonElement;
      expect(more.hidden).toBe(false);
      expect(more.textContent).toBe('+17 more');
      expect(more.getAttribute('aria-expanded')).toBe('false');
      expect(more.getAttribute('aria-controls')).toBe('focus-more');
      restore.splice(0).forEach((r) => r());
      stubLayout(50);
      window.dispatchEvent(new Event('resize'));
      await flush();
      const narrow = [...document.querySelectorAll('.focusLine .focus-item')] as HTMLElement[];
      expect(narrow.filter((i) => !i.hidden)).toHaveLength(1);
      expect(narrow[0].hidden).toBe(false);
      restore.splice(0).forEach((r) => r());
      stubLayout(500);
      window.dispatchEvent(new Event('resize'));
      await flush();
    });

    it('"+N more" opens every step in a popover: arrow keys, Esc and focus back on the button', async () => {
      const more = document.querySelector('.focus-more-button') as HTMLButtonElement;
      more.click();
      await flush();
      const pop = $('focus-more');
      expect(pop.hidden).toBe(false);
      expect(more.getAttribute('aria-expanded')).toBe('true');
      const rows = [...pop.querySelectorAll('.focus-more-row')] as HTMLElement[];
      expect(rows).toHaveLength(20);
      expect(rows[19].textContent).toContain(LONG(20));
      // The counts stay reachable: in the popover too.
      expect(pop.textContent).toMatch(/rest waits/);
      expect(document.activeElement).toBe(rows[0]);
      key(rows[0], 'ArrowDown');
      expect(document.activeElement).toBe(rows[1]);
      key(rows[1], 'End');
      expect(document.activeElement).toBe(rows[19]);
      key(rows[19], 'Home');
      expect(document.activeElement).toBe(rows[0]);
      key(rows[0], 'Escape');
      expect(pop.hidden).toBe(true);
      expect(more.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(more);
    });

    it('a click outside closes the popover', async () => {
      const more = document.querySelector('.focus-more-button') as HTMLButtonElement;
      more.click();
      await flush();
      expect($('focus-more').hidden).toBe(false);
      document.body.click();
      expect($('focus-more').hidden).toBe(true);
    });

    it('"Edit focus" stays last in the row, outside the step list, also with the popover open', async () => {
      const row = document.querySelector('.focusLine .focus-row') as HTMLElement;
      const last = row.lastElementChild as HTMLElement;
      expect(last.textContent).toBe('Edit focus');
      expect(last.classList.contains('focus-edit')).toBe(true);
      expect(row.querySelector('.focus-step-list')!.contains(last)).toBe(false);
      (document.querySelector('.focus-more-button') as HTMLButtonElement).click();
      await flush();
      expect(row.lastElementChild).toBe(last);
      key($('focus-more'), 'Escape');
    });
  });
});

describe('queueBoardQa1e', () => {
  // =============================================================
  // queueBoardQa1e.test.ts: why things are grayed in Dependencies, and the project name on lane cards (QA-1e: Q6, Q8).
  //
  // What the tests prove:
  //   - Q6: selecting a task in Dependencies shows a status line in the graph's top area ("Showing the chain of <title>
  //     (<id>): 1 task before it, 1 after it · Clear selection", title first since deps M5). The line is a polite live region that is always in the layout with a fixed
  //     height, so it never pushes the graph down. "Clear selection" and Esc both clear it. The card views say the
  //     same in the strip above the columns (plus "the rest is faded"); in Dependencies the strip leaves it to the graph
  //     line, so the chain is never explained twice.
  //   - Q6: the legend explains the dimmed states, and only the ones that apply right now: "faded: outside the selected
  //     chain" (while a chain is selected; its slot is kept so nothing moves), "small gray: hidden by your filter or
  //     search" (when neighbor nodes are drawn) and "pale: done" (when done predecessors are drawn).
  //   - Q6: a neighbor node is named "<title>: hidden by the filter or search, <id>" and still opens on a click; a done
  //     node says "done".
  //   - Q8: cards keep the project short name and color dot in Project lanes and in Flat grouped by area or feature,
  //     and the card cache key no longer depends on the view or grouping (the same node is reused when they change).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  /** The declarations of every top-level rule that lists exactly this selector. */
  function base(selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const selectors = m[1].split(',').map((s) => s.trim());
      if (!selectors.includes(selector)) continue;
      for (const d of m[2].split(';')) {
        const colon = d.indexOf(':');
        if (colon > 0) out[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
      }
    }
    return out;
  }

  // ---- A queue with one chain across two projects and a done predecessor ----------------------------------------------
  //   EX-0 (done) -> EX-1 -> EX-2 -> EX-3, and EX-1 -> OT-1 (another project, so a project filter makes it a neighbor).
  function makeQueue() {
    const task = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      title: `Title ${id}`,
      feature: id.startsWith('EX') ? 'Feature A' : 'Feature B',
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
      tasks: [
        task('EX-0', { status: 'done', done: iso }),
        task('EX-1', { depends_on: ['EX-0'] }),
        task('EX-2', { depends_on: ['EX-1'] }),
        task('EX-3', { depends_on: ['EX-2'] }),
        task('OT-1', { depends_on: ['EX-1'] }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] }, ot: { title: 'Other', prefixes: ['OT-'] } },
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
  const key = (target: Element, k: string) =>
    target.dispatchEvent(new (window as any).KeyboardEvent('keydown', { key: k, bubbles: true }));

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        // The graph's options: done predecessors shown, neighbors on (the default).
        localStorage.setItem('queue-board-graph', JSON.stringify({ finished: true }));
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

  const node = (id: string) => document.querySelector(`.graph-svg .node[data-id="${id}"]`) as SVGGElement | null;
  const status = () => document.querySelector('.graph-top .graph-chain-status') as HTMLElement;
  const legendItem = (k: string) => document.querySelector(`.graph-draw li[data-legend="${k}"]`) as HTMLElement | null;
  const closePanel = async () => {
    if (!$('panel').hidden) key(document.body, 'Escape');
    await flush();
  };
  async function setProjectFilter(pid: string, on: boolean) {
    if ($('filter-menu').hidden) $('filter-button').click();
    const box = $('filter-menu').querySelector(`#f-projects-${pid}`) as HTMLInputElement;
    if (box.checked !== on) box.click();
    await flush();
    if (!$('filter-menu').hidden) $('filter-button').click();
    await flush();
  }

  // ---- Q6: the chain status line ---------------------------------------------------------------------------------------

  describe('Q6: the chain status line in Dependencies', () => {
    it('is in the graph top from the first draw: empty, polite and with a fixed height', async () => {
      $('show-graph').click();
      await flush();
      const s = status();
      expect(s).not.toBeNull();
      expect(s.getAttribute('role')).toBe('status');
      expect(s.getAttribute('aria-live')).toBe('polite');
      expect(s.textContent).toBe('');
      // A fixed height (and a full row), so the text appearing never moves the graph.
      expect(base('.graph-chain-status').height).toMatch(/^\d+px$/);
      expect(base('.graph-chain-status')['flex-basis']).toBe('100%');
    });

    it('selecting a task shows "Showing the chain of <title> (<id>): ... · Clear selection" (title first, deps M5)', async () => {
      const before = status();
      node('EX-2')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      // The same element is updated (a live region is only announced when it was already in the page).
      expect(status()).toBe(before);
      // EX-2's chain (the server's, open tasks only): EX-1 before it and EX-3 after it.
      const lead = status().querySelector('.graph-chain-text') as HTMLElement;
      expect(lead.textContent).toBe('Showing the chain of Title EX-2 (EX-2): 1 task before it, 1 after it');
      const clear = status().querySelector('button') as HTMLButtonElement;
      expect(clear.textContent).toBe('Clear selection');
      expect(status().textContent).toMatch(/^Showing the chain of Title EX-2 \(EX-2\): .* · .*Clear selection$/);
      // The strip above the graph does not say it a second time.
      expect($('stripe').querySelector('.chain-line')).toBeNull();
    });

    it('"Clear selection" clears the line and the dimming', async () => {
      await closePanel();
      (status().querySelector('button') as HTMLButtonElement).click();
      await flush();
      expect(status().textContent).toBe('');
      expect(document.querySelector('.graph-svg')!.classList.contains('chain-active')).toBe(false);
    });

    it('Esc clears it too (the first Esc closes the panel, the next clears the chain)', async () => {
      node('EX-3')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      expect(status().textContent).toContain('Showing the chain of Title EX-3 (EX-3)');
      await closePanel();
      expect(status().textContent).toContain('Showing the chain of Title EX-3 (EX-3)');
      key(document.body, 'Escape');
      await flush();
      expect(status().textContent).toBe('');
    });
  });

  // ---- Q6: the legend --------------------------------------------------------------------------------------------------

  describe('Q6: the legend explains the dimmed states that apply', () => {
    it('"faded" keeps its slot but is shown only while a chain is selected', async () => {
      const faded = legendItem('faded')!;
      expect(faded.textContent).toBe('faded: outside the selected chain');
      expect(faded.classList.contains('legend-idle')).toBe(true);
      expect(faded.getAttribute('aria-hidden')).toBe('true');
      expect(base('.graph-draw .legend-idle').visibility).toBe('hidden');
      node('EX-2')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      expect(legendItem('faded')!.classList.contains('legend-idle')).toBe(false);
      expect(legendItem('faded')!.getAttribute('aria-hidden')).toBeNull();
      await closePanel();
      key(document.body, 'Escape');
      await flush();
      expect(legendItem('faded')!.classList.contains('legend-idle')).toBe(true);
    });

    it('"pale: done" is there when done predecessors are drawn', () => {
      expect(node('EX-0')).not.toBeNull();
      expect(legendItem('done')?.textContent).toBe('pale: done');
    });

    it('"small gray" is there only when a filter or search hides neighbors', async () => {
      expect(legendItem('neighbor')).toBeNull();
      await setProjectFilter('ex', true);
      expect(node('OT-1')!.classList.contains('role-neighbor')).toBe(true);
      expect(legendItem('neighbor')?.textContent).toBe('small gray: hidden by your filter or search');
    });
  });

  // ---- Q6: names -------------------------------------------------------------------------------------------------------

  describe('Q6: neighbor and done nodes say why they look dimmed', () => {
    // deps H1: the title first, the id after it (it was "<id> <title>: ...").
    it('a neighbor is named "<title>: hidden by the filter or search, <id>", in the tooltip too', () => {
      const g = node('OT-1')!;
      expect(g.getAttribute('aria-label')).toMatch(/^Title OT-1: hidden by the filter or search, OT-1, /);
      expect(g.querySelector('title')!.textContent).toMatch(/^Title OT-1: hidden by the filter or search\nOT-1\n/);
    });

    it('a click on a neighbor still opens it', async () => {
      node('OT-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      expect($('panel').hidden).toBe(false);
      expect($('panel').textContent).toContain('OT-1');
      await closePanel();
      key(document.body, 'Escape');
      await flush();
    });

    it('a done node says "done"', () => {
      const g = node('EX-0')!;
      expect(g.classList.contains('role-done')).toBe(true);
      expect(g.getAttribute('aria-label')).toMatch(/\bdone\b/);
      expect(g.querySelector('title')!.textContent).toMatch(/\ndone(\n|$)/);
    });
  });

  // ---- Q6: the card views say the same in the strip ----------------------------------------------------------------------

  describe('Q6: the card views explain the faded cards', () => {
    it('the strip says which chain is shown and that the rest is faded, with Clear selection', async () => {
      await setProjectFilter('ex', false);
      $('show-flat').click();
      await flush();
      (document.querySelector('.summary[data-id="EX-2"] .summary-button') as HTMLButtonElement).click();
      await flush();
      const line = $('stripe').querySelector('.chain-line') as HTMLElement;
      expect(line.getAttribute('role')).toBe('status');
      expect(line.textContent).toContain('Showing the chain of EX-2 (3 tasks)');
      expect(line.textContent).toContain('the rest is faded');
      const clear = [...line.querySelectorAll('button')].find((b) => b.textContent === 'Clear selection');
      expect(clear).toBeTruthy();
      await closePanel();
      clear!.click();
      await flush();
      expect($('stripe').querySelector('.chain-line')).toBeNull();
    });
  });

  // ---- Q8: the project name on cards everywhere -------------------------------------------------------------------------

  describe('Q8: cards keep the project name and dot', () => {
    const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement;

    it('in Project lanes', async () => {
      $('show-lanes').click();
      await flush();
      const c = card('EX-1');
      expect(c).not.toBeNull();
      const p = c.querySelector('.summary-project') as HTMLElement;
      expect(p?.textContent).toBe('ex');
      expect(p.title).toBe('Example');
      // The dot is .summary-project::before in the card's project color (--p on the card).
      expect(c.style.getPropertyValue('--p')).toMatch(/^var\(--color-/);
      expect(css).toMatch(/\.summary-project::before\s*\{[^}]*background:\s*var\(--p/);
    });

    it('in Flat grouped by area or feature, with the same card node reused (the cache key ignores the grouping)', async () => {
      $('show-flat').click();
      await flush();
      const g = $('grouping') as HTMLSelectElement;
      g.value = 'none';
      g.dispatchEvent(new Event('change'));
      await flush();
      const first = card('EX-2');
      expect(first.querySelector('.summary-project')?.textContent).toBe('ex');
      for (const v of ['feature', 'area', 'none']) {
        g.value = v;
        g.dispatchEvent(new Event('change'));
        await flush();
        expect(card('EX-2').querySelector('.summary-project')?.textContent, v).toBe('ex');
        // Unchanged DOM, unchanged key: the buffer hands back the same node.
        expect(card('EX-2'), v).toBe(first);
      }
    });

    it('the card source has no view rule for the project name any more', () => {
      expect(clientSource('board/')).not.toMatch(/showProjectName/);
    });
  });
});

describe('queueBoardGraphLabels', () => {
  // =============================================================
  // queueBoardGraphLabels.test.ts: the labels and the legend of the Dependencies graph (board step B33, finding G1).
  //
  // What the tests prove:
  //   - a task's id sits below its status ring, never inside it: the label's top (hanging baseline) is below the
  //     ring's outer edge with the thickest ring stroke the CSS draws (selected, focus, in progress), at every circle
  //     size the graph uses; a question's id sits above its square and "unlocks N" below it, both clear of the edge,
  //   - the label font has a cap: on screen it stays between 12 and 14 px (--text-xs to --text-sm) at every zoom, because
  //     the view sets the zoom as a CSS variable and the font size divides by it,
  //   - every legend sample has a visible edge that holds 3:1 against the surfaces behind it, light and dark, and the
  //     sample for each state uses the same edge color as the ring it explains,
  //   - the nodes keep their keyboard and screen reader behaviour (tab stop, role, name, Enter opens).
  // The graph is the repo's own graph.js with the real queueGraph.js in jsdom (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const G = require('../../../../plugin/scripts/orchestrator/lib/queueGraph.js') as { MEASURE: { rMin: number; rMax: number; rSmall: number } };
  const { PALETTE } = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    PALETTE: { light: Record<string, string>; dark: Record<string, string> };
  };
  const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as { contrast: (a: string, b: string) => number };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const graphJs = readFileSync(join(CLIENT, 'graph.js'), 'utf8');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of one CSS rule with exactly this selector (one selector of a list also matches). */
  function rule(selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of css.matchAll(/()([^{}]+)\{([^}]*)\}/g)) {
      const sels = m[2].split(',').map((x) => x.trim().replace(/\s+/g, ' '));
      if (!sels.includes(selector)) continue;
      for (const d of m[3].split(';')) {
        const i = d.indexOf(':');
        if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
      }
    }
    return out;
  }
  const token = (v: string | undefined) => v?.match(/var\(--color-([a-z0-9-]+)\)/)?.[1];

  /** The thickest stroke any rule in board.css gives the ring of a task node (selected, focus, active, chain). */
  function thickestRingStroke(): number {
    let max = 0;
    for (const m of css.matchAll(/()([^{}]+)\{([^}]*)\}/g)) {
      if (!/\.ring\b/.test(m[2])) continue;
      const w = m[3].match(/stroke-width:\s*([\d.]+)/);
      if (w) max = Math.max(max, Number(w[1]));
    }
    return max;
  }

  /** A small queue in the shape queueBoard.board gives: chains of every state and size, and an owner question. */
  function data() {
    const card = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      project: 'a',
      title: `Title ${id}`,
      status: 'waiting',
      ready: true,
      depends_on: [],
      ...extra,
    });
    return {
      columns: {
        queue: [
          card('S-1', { estimate: 5 }),
          card('S-2', { estimate: 5, depends_on: ['S-1'], ready: false }),
          card('L-1', { estimate: 600 }),
          card('L-2', { estimate: 600, depends_on: ['L-1'], ready: false }),
          card('Q-W', { estimate: 40, ready: false }),
        ],
        proposed: [],
        inProgress: [card('A-1', { estimate: 120, status: 'active' }), card('A-2', { estimate: 40, depends_on: ['A-1'], status: 'waiting', ready: false })],
        review: [],
        built: [],
      },
      inbox: { question: [{ type: 'question', sp: 'Q-1', text: 'Is Q-W wanted?', direct: ['Q-W'], count: 1 }] },
      projects: [{ pid: 'a', title: 'Project a', color: 'category-teal' }],
    };
  }

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'checked') (e as HTMLInputElement).checked = !!v;
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  let main: HTMLElement;
  const opened: string[] = [];
  beforeAll(() => {
    const w = window as unknown as Record<string, unknown>;
    w.QueueGraph = require('../../../../plugin/scripts/orchestrator/lib/queueGraph.js');
    if (!(globalThis as { CSS?: unknown }).CSS) (globalThis as { CSS?: unknown }).CSS = { escape: (x: string) => x };
    new Function(graphJs)();
    main = document.createElement('main');
    document.body.append(main);
    (w.QueueGraphView as { draw: (c: unknown) => void }).draw({
      el,
      main,
      version: 1,
      filterKey: '',
      data: data(),
      visible: () => true,
      drawOnNew: () => {},
      openPanel: (id: string) => opened.push(id),
      openDecisions: (id: string) => opened.push(id),
    });
  });

  const nodes = () => [...main.querySelectorAll('.graph-svg .node')] as SVGGElement[];

  describe('labels sit outside the status ring', () => {
    it('the graph draws circles of several sizes, so the check covers the range', () => {
      const radii = new Set(
        nodes()
          .filter((g) => g.classList.contains('task'))
          .map((g) => Number(g.querySelector('circle.fill')?.getAttribute('r'))),
      );
      expect(radii.size).toBeGreaterThan(1);
    });

    it('every task label hangs below the ring outer edge with the thickest ring stroke, plus a gap', () => {
      const stroke = thickestRingStroke();
      expect(stroke).toBeGreaterThanOrEqual(3);
      const lbl = rule('.graph-svg .node .label');
      expect(lbl['dominant-baseline']).toBe('hanging');
      for (const g of nodes().filter((x) => x.classList.contains('task'))) {
        const r = Number(g.querySelector('circle.fill')?.getAttribute('r'));
        const ring = g.querySelector('circle.ring');
        const outer = (ring ? Number(ring.getAttribute('r')) : r) + stroke / 2;
        const y = Number(g.querySelector('text.label')?.getAttribute('y'));
        expect(y, g.dataset.id).toBeGreaterThanOrEqual(outer + 2);
      }
    });

    it('the label offset holds for the smallest and the largest circle the layout gives', () => {
      const V = (window as unknown as { QueueGraphView: { labelY: (r: number) => number } }).QueueGraphView;
      const stroke = thickestRingStroke();
      for (const r of [G.MEASURE.rSmall, G.MEASURE.rMin, G.MEASURE.rMax])
        expect(V.labelY(r)).toBeGreaterThanOrEqual(r + 3 + stroke / 2 + 2);
    });

    it('a question label (its text, then the id and "unlocks N") hangs below its square, clear of the edge', () => {
      const q = nodes().find((g) => g.classList.contains('sp')) as SVGGElement;
      const h = Number(q.querySelector('rect.sp-box')?.getAttribute('width')) / 2;
      const label = Number(q.querySelector('text.label')?.getAttribute('y'));
      expect(label).toBeGreaterThanOrEqual(h + 3);
      const locks = q.querySelector('text.label .graph-locks');
      expect(locks?.textContent).toBe('unlocks 1');
      expect(rule('.graph-svg .node .label')['dominant-baseline']).toBe('hanging');
    });
  });

  describe('the title is what you read first (deps H1)', () => {
    const lines = (g: Element) => [...g.querySelectorAll('text.label > tspan')].map((t) => t.textContent);

    it('every core task shows its title, then a muted line with the id', () => {
      for (const g of nodes().filter((x) => x.classList.contains('role-core'))) {
        const id = g.dataset.id as string;
        const l = lines(g);
        expect(l[0], id).toBe(`Title ${id}`);
        expect(l[l.length - 1], id).toMatch(new RegExp(`^${id}\\b`));
        expect(g.querySelector('tspan.label-meta')?.textContent, id).toMatch(new RegExp(`^${id}\\b`));
        expect(g.querySelector('text.label')?.classList.contains('titled'), id).toBe(true);
      }
    });

    it('small nodes are labelled too: the titled label is shown without hover or zoom', () => {
      expect(rule('.graph-svg .node .label.titled').display).toBe('inline');
      const small = nodes().find((g) => g.dataset.id === 'S-1') as SVGGElement;
      expect(small.classList.contains('large')).toBe(false);
      expect(lines(small)[0]).toBe('Title S-1');
    });

    it('a question shows its text first, its id muted after', () => {
      const q = nodes().find((g) => g.classList.contains('sp')) as SVGGElement;
      expect(lines(q)[0]).toBe('Is Q-W wanted?');
      expect(q.querySelector('tspan.label-meta')?.textContent).toMatch(/^Q-1\b/);
    });

    it('the muted line uses the muted text token', () => {
      expect(token(rule('.graph-svg .node .label .label-meta').fill)).toBe('on-surface-variant');
    });

    it('the accessible name and the tooltip start with the title, not the id', () => {
      const t = nodes().find((g) => g.dataset.id === 'L-2') as SVGGElement;
      expect(t.getAttribute('aria-label')).toMatch(/^Title L-2, L-2, /);
      expect(t.querySelector('title')?.textContent).toMatch(/^Title L-2\n/);
    });

    it('the title font is fixed in graph units and capped at 14 px on screen when zoomed in', () => {
      expect(rule('.graph-svg .node .label.titled')['font-size']).toBe(
        'min(var(--text-xs), calc(var(--text-sm) / var(--graph-scale, 1)))',
      );
    });
  });

  describe('a font-size cap', () => {
    // The tokens the clamp may use and their px (board.css): the floor is --text-xs (the board's 12 px floor).
    const PX: Record<string, number> = { 'text-xs': 12, 'text-sm': 14, 'text-md': 16 };
    const sizes = (decl: string) => {
      const m = decl.match(
        /^clamp\(\s*calc\(\s*var\(--(text-[a-z]+)\)\s*\/\s*var\(--graph-scale,\s*1\)\s*\)\s*,\s*var\(--text-xs\)\s*,\s*calc\(\s*var\(--(text-[a-z]+)\)\s*\/\s*var\(--graph-scale,\s*1\)\s*\)\s*\)$/,
      );
      return m ? { min: PX[m[1]], max: PX[m[2]] } : null;
    };

    it('labels and "unlocks N" are clamped on screen between a readable minimum and a maximum', () => {
      for (const sel of ['.graph-svg .node .label', '.graph-svg .node .graph-locks']) {
        const s = sizes(rule(sel)['font-size'] ?? '');
        expect(s, sel).toBeTruthy();
        expect(s!.min).toBeGreaterThanOrEqual(12);
        expect(s!.max).toBeLessThanOrEqual(14);
        expect(s!.max).toBeGreaterThan(s!.min);
      }
    });

    it('the view writes the zoom to --graph-scale, also after a wheel zoom', () => {
      const svg = main.querySelector('.graph-svg') as SVGSVGElement;
      expect(svg.style.getPropertyValue('--graph-scale')).toBe('1');
      const surface = main.querySelector('.graph-surface') as HTMLElement;
      surface.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true, cancelable: true }));
      expect(Number(svg.style.getPropertyValue('--graph-scale'))).toBeGreaterThan(1);
    });
  });

  describe('legend samples with a visible edge', () => {
    const SAMPLES: [string, string][] = [
      ['t-ready', '.task .ring'],
      ['t-blocked', '.task.t-blocked .ring'],
      ['t-active', '.task.t-active .ring'],
      ['t-review', '.task.t-review .ring'],
      ['t-batch', '.task.t-batch .ring'],
      ['t-sp', '.sp .sp-box'],
    ];
    const edgeOf = (cls: string) => {
      const base = rule('.graph-draw .draw');
      const own = rule(`.graph-draw .${cls}`);
      const border = own['border-color'] ?? own.border ?? base['border-color'] ?? base.border;
      return token(border);
    };

    it('every sample has an edge token (never transparent) of at least 1.5 px', () => {
      for (const [cls] of SAMPLES) {
        expect(edgeOf(cls), cls).toBeTruthy();
        const own = rule(`.graph-draw .${cls}`);
        expect(Object.values(own).join(' '), cls).not.toMatch(/transparent/);
      }
      expect(rule('.graph-draw .draw').border).toMatch(/^1\.5px solid/);
    });

    it('each sample edge is the same color as the ring or box it explains', () => {
      for (const [cls, node] of SAMPLES) expect(edgeOf(cls), cls).toBe(token(rule(node).stroke));
    });

    it('every sample edge holds 3:1 against the surfaces behind the legend, light and dark', () => {
      for (const mode of ['light', 'dark'] as const) {
        const p = PALETTE[mode];
        for (const [cls] of SAMPLES)
          for (const behind of ['surface-container-low', 'surface-container-lowest', 'surface'])
            expect(U.contrast(p[edgeOf(cls)!], p[behind]), `${mode} ${cls} on ${behind}`).toBeGreaterThanOrEqual(3);
      }
    });
  });

  describe('keyboard and screen reader behaviour stay', () => {
    it('every node is a named button tab stop, and Enter opens it', () => {
      for (const g of nodes()) {
        expect(g.getAttribute('tabindex')).toBe('0');
        expect(g.getAttribute('role')).toBe('button');
        expect(g.getAttribute('aria-label')).toBeTruthy();
      }
      const t = nodes().find((g) => g.dataset.id === 'A-1') as SVGGElement;
      t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(opened).toContain('A-1');
    });
  });

  describe('the view answers in words (deps H3 step 1, M2)', () => {
    it('the lead names the question and the longest chain; the counts follow, muted', () => {
      const lead = main.querySelector('.graph-top .graph-lead') as HTMLElement;
      expect(lead.querySelector('.graph-lead-text')?.textContent).toBe(
        'Answering "Is Q-W wanted?" unlocks 1 task. Longest chain: Title L-1 and Title L-2.',
      );
      expect(lead.querySelector('.graph-lead-counts')?.textContent).toMatch(/tasks in chains/);
      expect(token(rule('.graph-lead-counts').color)).toBe('on-surface-variant');
      // The old count line is gone: the top no longer leads with a number.
      expect(main.querySelector('.graph-tall')).toBeNull();
      expect(lead.textContent).not.toMatch(/^\d/);
    });

    it('the longest chain is drawn a little stronger', () => {
      const edge = main.querySelector('.edge[data-from="L-1"][data-to="L-2"]') as SVGPathElement;
      expect(edge.classList.contains('critical')).toBe(true);
      expect(main.querySelector('.edge[data-from="S-1"]')?.classList.contains('critical')).toBe(false);
      expect(Number(rule('.edge.critical')['stroke-width'])).toBeGreaterThan(Number(rule('.edge')['stroke-width']));
    });

    it('each node says what it waits on and what it unlocks', () => {
      const s2 = nodes().find((g) => g.dataset.id === 'S-2') as SVGGElement;
      expect(s2.getAttribute('aria-label')).toBe('Title S-2, S-2, blocked, waits on Title S-1');
      const s1 = nodes().find((g) => g.dataset.id === 'S-1') as SVGGElement;
      expect(s1.getAttribute('aria-label')).toBe('Title S-1, S-1, ready now, unlocks Title S-2');
      expect(s1.querySelector('title')?.textContent).toBe('Title S-1\nS-1\nready now\nUnlocks Title S-2');
    });

    it('a question is named by its text first, with no double period (deps L3)', () => {
      const q = nodes().find((g) => g.dataset.sp === 'Q-1') as SVGGElement;
      expect(q.getAttribute('aria-label')).toBe('Is Q-W wanted?, Q-1, owner question, unlocks Title Q-W');
      expect(q.querySelector('title')?.textContent).toBe('Is Q-W wanted?\nQ-1\nowner question\nUnlocks Title Q-W');
    });
  });

  describe('the legend explains every sign, and a dash means one thing (deps M3)', () => {
    const item = (k: string) => main.querySelector(`.graph-draw li[data-legend="${k}"]`) as HTMLElement | null;

    it('says the fill colour is the project', () => {
      expect(item('project')?.textContent).toBe('fill colour: the project');
    });

    it('says which way the arrows point', () => {
      expect(item('arrow')?.textContent).toBe('arrows point from what must finish first to what waits');
    });

    it('names the line from a question and the longest chain in words', () => {
      expect(item('question-line')?.textContent).toBe('line from a ? square: waits on that question');
      expect(item('critical')?.textContent).toBe('thick line: the longest chain');
    });

    it('dashed means blocked only: the question lines are solid', () => {
      expect(rule('.task.t-blocked .ring')['stroke-dasharray']).toBeTruthy();
      expect(rule('.edge.sp')['stroke-dasharray']).toBeUndefined();
    });

    it('the before and after rings of a selected chain look the same (the status line says it in words)', () => {
      expect(rule('.node.before .ring').stroke).toBeTruthy();
      expect(rule('.node.before .ring').stroke).toBe(rule('.node.after .ring').stroke);
    });

    it('the legend samples for lines are hidden from screen readers; the text carries the meaning', () => {
      for (const k of ['project', 'arrow', 'question-line', 'critical'])
        expect(item(k)?.querySelector('.draw')?.getAttribute('aria-hidden'), k).toBe('true');
    });
  });

  describe('the empty state is one plain sentence (deps M2)', () => {
    it('no lead, no legend and no Fit; only the switch that could change the result', () => {
      const w = window as unknown as { QueueGraphView: { draw: (c: unknown) => void } };
      const empty = document.createElement('main');
      document.body.append(empty);
      w.QueueGraphView.draw({
        el,
        main: empty,
        version: 1,
        filterKey: 'nothing',
        data: data(),
        visible: () => false,
        drawOnNew: () => {},
        openPanel: () => {},
        openDecisions: () => {},
      });
      expect(empty.querySelector('.graph-lead')).toBeNull();
      expect(empty.querySelector('.graph-draw')).toBeNull();
      expect([...empty.querySelectorAll('button')].some((b) => b.textContent === 'Fit')).toBe(false);
      expect(empty.querySelector('.empty')?.textContent).toBe('No task here waits on another task or on a question.');
      const switches = [...empty.querySelectorAll('.graph-switch')].map((l) => l.textContent);
      expect(switches).toEqual(['Show standalone']);
      empty.remove();
    });
  });

  describe('Review shows as review, not "in progress" (deps M4)', () => {
    it('a task in review has its own state, ring, words and legend entry', () => {
      const w = window as unknown as { QueueGraphView: { draw: (c: unknown) => void } };
      const host = document.createElement('main');
      document.body.append(host);
      const d = data();
      // R-1 waits in review; R-2 waits on it, so R-1 is part of a chain and drawn.
      (d.columns as Record<string, unknown[]>).review = [
        { id: 'R-1', title: 'Title R-1', project: 'a', status: 'review', estimate: 30, ready: false, depends_on: [] },
      ];
      d.columns.queue.push({ id: 'R-2', title: 'Title R-2', project: 'a', status: 'waiting', estimate: 30, ready: false, depends_on: ['R-1'] } as never);
      w.QueueGraphView.draw({
        el,
        main: host,
        version: 2,
        filterKey: 'review',
        data: d,
        visible: () => true,
        drawOnNew: () => {},
        openPanel: () => {},
        openDecisions: () => {},
      });
      const r1 = host.querySelector('.graph-svg .node[data-id="R-1"]') as SVGGElement;
      expect(r1.classList.contains('t-review')).toBe(true);
      expect(r1.classList.contains('t-active')).toBe(false);
      expect(r1.getAttribute('aria-label')).toMatch(/^Title R-1, R-1, in review, /);
      expect(r1.querySelector('.label-meta')?.textContent).toBe('R-1 · in review');
      // The review ring is drawn, and differs from the in-progress ring (text says it too, colour is not alone).
      expect(token(rule('.task.t-review .ring').stroke)).toBeTruthy();
      expect(rule('.task.t-review .ring').stroke).not.toBe(rule('.task.t-active .ring').stroke);
      const legend = [...host.querySelectorAll('.graph-draw li')].map((l) => l.textContent);
      expect(legend).toContain('in review');
      expect(legend).toContain('in progress');
      host.remove();
    });
  });
});
