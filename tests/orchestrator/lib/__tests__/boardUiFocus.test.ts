/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiFocus.test.ts: board UI tests in one jsdom window: the focus line and its steps, the next-step bar, deep links
// and the stable top, and the flow chart.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueFocusB17', () => {
  // =============================================================
  // queueFocusB17.test.ts: fixes and small bugs in the Focus feature (board step B17, the focus review of 2026-11-18).
  //
  // What the tests prove:
  //   - H4: a focus step that points to a feature with no pending tasks (all done, or only rests such as QA) is still in
  //     the plan basis and on the Focus tab, marked "done", never "does not exist". A feature no task has ever had
  //     still says "does not exist",
  //   - the "Set focus" / "Edit focus" button in the focus line is hidden on the Focus tab itself (where the focus is
  //     edited) and shown on the other tabs,
  //   - the Now column has no fixed tone of its own: no rule for .plan-now sets a background or a text color, so Now
  //     looks like the other columns and never like an active drop zone,
  //   - one word for a focus step on the board: "step", never "stage", in the Focus UI texts, the server texts the board
  //     shows (preview, notices, warnings), the settings and the docs,
  //   - a project step in the focus line shows the project id like the cards do (the title in the tooltip), and a
  //     feature step shows "pid › name".
  // The whole board runs in jsdom with a small synthetic queue (no network), as in queueBoardFeatures.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    board: (queue: unknown, option?: unknown) => any;
    planBasis: (queue: unknown, option?: unknown) => any;
    focusPreview: (queue: unknown, input: unknown, option?: unknown) => any;
  };
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
    setFocus: (queue: unknown, input: unknown, now?: string) => { error: string[]; warnings: string[] };
    focusStatus: (queue: unknown, option?: unknown) => any;
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const CLIENT = join(ORCH, 'queue-board');
  const DOCS = join(ORCH, '..', '..', 'docs');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function task(id: string, project: string, feature: string, status: string, extra: object = {}) {
    return {
      id,
      title: `Task ${id}`,
      project,
      feature,
      domain: project,
      class: 'K',
      value: 5,
      content_min: 60,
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
      ...extra,
    };
  }

  /** Theme is done with QA still waiting (done with rests), Polish is done outright, Ghost never had a task. */
  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('UI-1', 'ui', 'Theme', 'done', { qa_status: 'waiting' }),
        task('UI-2', 'ui', 'Polish', 'done'),
        task('UI-3', 'ui', 'Today', 'waiting'),
        task('BILL-1', 'billing', 'Plans', 'waiting'),
      ],
      projects: {
        ui: { title: 'Habit screens', prefixes: ['UI-'] },
        billing: { title: 'Subscriptions', prefixes: ['BILL-'] },
      },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      focus: {
        order: ['feature:ui/Theme', 'feature:ui/Polish', 'feature:ui/Ghost', 'feature:ui/Today', 'project:billing'],
        rest: 'wait',
        from: iso,
        now_count: 1,
      },
    };
  }

  const queue = makeQueue();
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false } };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const focusLineButtons = () =>
    [...document.querySelectorAll('.focusLine button')].map((b) => (b.textContent ?? '').trim());

  beforeAll(async () => {
    const w = window as any;
    mountBoard({ state: () => state });
    await flush();
    $('show-flat').click();
    await flush();
  }, 60_000);

  describe('H4: a done feature step is "done", not "does not exist"', () => {
    it('planBasis lists a feature from a focus step even with no pending tasks, with the step status', () => {
      const p = T.planBasis(queue);
      const ui = p.projects.find((x: any) => x.pid === 'ui');
      const names = ui.features.map((f: any) => f.name);
      expect(names).toEqual(expect.arrayContaining(['Theme', 'Polish', 'Today']));
      // A feature no task has ever had is not invented.
      expect(names).not.toContain('Ghost');
      const theme = ui.features.find((f: any) => f.name === 'Theme');
      expect(theme).toMatchObject({ stage: 'feature:ui/Theme', waiting: 0, readyOnes: 0 });
      expect(p.step_status['feature:ui/Theme']).toBe('done-with-rests');
      expect(p.step_status['feature:ui/Polish']).toBe('done');
      expect(p.step_status['feature:ui/Today']).toBe('active');
      expect(p.step_status['project:billing']).toBe('active');
    });

    it('without a focus there is no step status and no extra feature', () => {
      const q = { ...makeQueue(), focus: undefined };
      const p = T.planBasis(q);
      expect(p.step_status).toEqual({});
      expect(p.projects.find((x: any) => x.pid === 'ui').features.map((f: any) => f.name)).toEqual(['Today']);
    });

    it('the Focus tab marks the done steps "done" and keeps "does not exist" for the missing one', async () => {
      $('show-plan').click();
      await flush();
      const el = (key: string) => document.querySelector(`.plan-element[data-key="${key}"]`) as HTMLElement;
      for (const key of ['feature:ui/Theme', 'feature:ui/Polish']) {
        expect(el(key), key).toBeTruthy();
        const badges = [...el(key).querySelectorAll('.plan-header .badge')].map((b) => b.textContent);
        expect(badges, key).toContain('done');
        expect(badges, key).not.toContain('does not exist');
      }
      const ghost = [...el('feature:ui/Ghost').querySelectorAll('.plan-header .badge')].map((b) => b.textContent);
      expect(ghost).toContain('does not exist');
      const today = [...el('feature:ui/Today').querySelectorAll('.plan-header .badge')].map((b) => b.textContent);
      expect(today).not.toContain('done');
      $('show-flat').click();
      await flush();
    });
  });

  describe('the focus line button is hidden on the Focus tab', () => {
    it('shows "Edit focus" on Flat and hides it on the Focus tab', async () => {
      expect(focusLineButtons()).toContain('Edit focus');
      $('show-plan').click();
      await flush();
      expect(focusLineButtons()).not.toContain('Edit focus');
      expect(focusLineButtons()).not.toContain('Set focus');
      $('show-lanes').click();
      await flush();
      expect(focusLineButtons()).toContain('Edit focus');
      $('show-flat').click();
      await flush();
    });
  });

  describe('the Now column has no fixed tone', () => {
    it('no rule for .plan-now sets a background or a text color', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
      const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.plan-now\b/.test(m[1]));
      for (const m of rules) expect(m[2], m[1].trim()).not.toMatch(/(^|;|\s)(background|color)\s*:/);
    });
  });

  describe('a project step in the focus line reads like the cards', () => {
    it('shows the project id (title in the tooltip) and "pid › name" for a feature', () => {
      const steps = [...document.querySelectorAll('.focusLine .focus-step')] as HTMLElement[];
      const billing = steps.find((s) => /billing/.test(s.textContent ?? ''));
      expect(billing).toBeTruthy();
      expect(billing!.textContent).toMatch(/^\d+ billing$/);
      expect(billing!.title).toContain('Subscriptions');
      const today = steps.find((s) => /Today/.test(s.textContent ?? ''));
      expect(today!.textContent).toMatch(/^\d+ ui › Today$/);
      // The cards show the same id.
      const chip = document.querySelector('.summary[data-id="BILL-1"] .summary-project') as HTMLElement;
      expect(chip.textContent).toBe('billing');
      expect(chip.title).toBe('Subscriptions');
    });
  });

  describe('one word on the board: step, never stage', () => {
    // A quoted text (single, double or backtick) with the word stage or stages in it, outside comments. What sits in
    // ${...} is code (the data field `stage` keeps its name), and the grouping key 'stage' alone is data (a value in
    // GROUPINGS), not a text the owner reads.
    const QUOTED = /(['"`])(?:(?!\1)[^\n\\]|\\.)*\1/g;
    const texts = (file: string) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .flatMap((l) => [...l.matchAll(QUOTED)].map((m) => m[0]))
        .filter((s) => !/^['"`]stage['"`]$/.test(s))
        .filter((s) => /(?<![.\w$?])stages?\b(?!\s*:)/i.test(s.replace(/\$\{[^}]*\}/g, '')));

    it('the Focus UI, its help and the server texts the board shows say "step"', () => {
      const files = [
        join(CLIENT, 'plan.js'),
        join(CLIENT, 'board', 'views.js'),
        join(CLIENT, 'board', 'panel.js'),
        join(CLIENT, 'board', 'decide.js'),
        join(CLIENT, 'board', 'menus.js'),
        join(ORCH, 'lib', 'queueBoard.js'),
        join(ORCH, 'lib', 'queueDecisions.js'),
        join(ORCH, 'lib', 'queuePlanView.js'),
        join(ORCH, 'lib', 'settingsRegistry.js'),
        // SPLIT-1: the registry's rows live in one file per settings area.
        ...readdirSync(join(ORCH, 'lib', 'settings'))
          .filter((f) => f.endsWith('.js'))
          .map((f) => join(ORCH, 'lib', 'settings', f)),
        join(ORCH, 'lib', 'logic', 'focus.js'),
        join(ORCH, 'lib', 'logic', 'ranking.js'),
        join(ORCH, 'lib', 'logic', 'edit.js'),
        join(ORCH, 'lib', 'logic', 'explain.js'),
        join(ORCH, 'cli', 'projects.mjs'),
        join(ORCH, 'queue-board.mjs'),
      ];
      const found = files.flatMap((f) => texts(f).map((s) => `${f.slice(ORCH.length)}: ${s.slice(0, 90)}`));
      expect(found).toEqual([]);
    });

    it('the preview and the warnings say "step"', () => {
      const q = makeQueue();
      const f = T.focusPreview(q, { order: ['feature:ui/Today', 'project:billing'], now_count: 1 });
      expect(f.error).toEqual([]);
      expect(f.lines.join('\n')).toMatch(/^Now, step 1: /m);
      expect(f.lines.join('\n')).not.toMatch(/\bstages?\b/i);
      const w = L.setFocus(makeQueue(), { order: ['feature:ui/Ghost'] }, new Date().toISOString());
      expect(w.warnings.join(' ')).toMatch(/step 1 \(feature:ui\/Ghost\) has no open tasks/);
    });

    it('the docs say "step" for a focus step', () => {
      for (const f of ['board.md', 'queue.md', 'full-mode.md']) {
        const text = readFileSync(join(DOCS, f), 'utf8');
        // A finding's `stage` (where in the flow it was caught, GF-1) is another concept; those lines name the finding log.
        const hits = text.split('\n').filter((l) => /\bstages?\b/i.test(l) && !/\bfinding\b/i.test(l));
        expect(hits, f).toEqual([]);
      }
    });
  });
});

describe('queueFocusB19', () => {
  // =============================================================
  // queueFocusB19.test.ts: the new layout of the Focus tab (board step B19, the focus review of 2026-11-18, owner
  // question 1: Now and Next become one list, now_count stays in the data but is not drawn).
  //
  // What the tests prove:
  //   - one ordered "In focus" list holds every step in step order (T1, T2, ...), and there is no Now or Next column,
  //   - each step row folds open with a real button (aria-expanded, aria-controls) to a region that lists the step's
  //     tasks with a status per task; the server builds that list (planBasis step_tasks, the same assignment as the
  //     step evaluation), and a done step keeps its "done" badge,
  //   - "Not in focus" and "On pause" are sections of their own with real headings, after the list,
  //   - the focus settings (name, rest, until, drag along, when done, Clear focus, Areas) sit in a fold below the lists,
  //     closed by default, opened by a real button,
  //   - the DOM order is the mobile order (what happens now, In focus, Not in focus, On pause, settings fold), and below
  //     600 px the sections stack in one column,
  //   - the keyboard moves a step within the list (up and down) and between the sections (left and right), and saving
  //     sends the saved now_count unchanged,
  //   - the new CSS uses tokens only, the fold buttons are at least 36 px, and the docs describe the new layout.
  // The whole board runs in jsdom with a small synthetic queue (no network), as in queueFocusB17.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    board: (queue: unknown, option?: unknown) => any;
    planBasis: (queue: unknown, option?: unknown) => any;
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const CLIENT = join(ORCH, 'queue-board');
  const DOCS = join(ORCH, '..', '..', 'docs');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function task(id: string, project: string, feature: string, status: string, extra: object = {}) {
    return {
      id,
      title: `Task ${id}`,
      project,
      feature,
      domain: project,
      class: 'K',
      value: 5,
      content_min: 60,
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
      ...extra,
    };
  }

  /** Theme is done with QA waiting, Today has a ready and a blocked task, billing is a project step, docs is outside. */
  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('UI-1', 'ui', 'Theme', 'done', { qa_status: 'waiting' }),
        task('UI-2', 'ui', 'Polish', 'done'),
        task('UI-3', 'ui', 'Today', 'waiting'),
        task('UI-4', 'ui', 'Today', 'waiting', { depends_on: ['BILL-1'] }),
        task('BILL-1', 'billing', 'Plans', 'waiting'),
        task('DOC-1', 'docs', 'Guide', 'waiting'),
      ],
      projects: {
        ui: { title: 'Habit screens', prefixes: ['UI-'] },
        billing: { title: 'Subscriptions', prefixes: ['BILL-'] },
        docs: { title: 'Docs', prefixes: ['DOC-'] },
      },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      focus: {
        order: ['feature:ui/Theme', 'feature:ui/Today', 'project:billing'],
        rest: 'wait',
        from: iso,
        now_count: 2,
        drag_with_dependencies: false,
      },
    };
  }

  const queue = makeQueue();
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false } };
  const posted: any[] = [];

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const view = () => document.querySelector('.plan-view') as HTMLElement;
  const focusKeys = () =>
    [...document.querySelectorAll('.plan-list[data-col="focus"] > .plan-element')].map(
      (x) => (x as HTMLElement).dataset.key,
    );
  const row = (key: string) =>
    document.querySelector(`.plan-list > .plan-element[data-key="${key}"]`) as HTMLElement;
  const press = (target: HTMLElement, key: string) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      before() {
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
                  ? { can: true, before_text: 'before', after_text: 'after', lines: [], changed: 'c1' }
                  : {},
          };
        };
      },
    });
    await flush();
    $('show-plan').click();
    await flush();
  }, 60_000);

  describe('planBasis lists the tasks of each saved step', () => {
    it('gives step_tasks per step key with a status per task, from the same assignment as the step evaluation', () => {
      const p = T.planBasis(queue);
      expect(p.step_tasks['feature:ui/Theme']).toEqual([{ id: 'UI-1', title: 'Task UI-1', state: 'qa' }]);
      expect(p.step_tasks['feature:ui/Today']).toEqual([
        { id: 'UI-3', title: 'Task UI-3', state: 'ready' },
        { id: 'UI-4', title: 'Task UI-4', state: 'blocked' },
      ]);
      expect(p.step_tasks['project:billing']).toEqual([{ id: 'BILL-1', title: 'Task BILL-1', state: 'ready' }]);
      // A task outside every step is in no list, and a done task without a rest is left out.
      const all = Object.values(p.step_tasks).flat() as { id: string }[];
      expect(all.map((x) => x.id)).not.toContain('DOC-1');
      expect(all.map((x) => x.id)).not.toContain('UI-2');
    });

    it('without a focus step_tasks is empty', () => {
      expect(T.planBasis({ ...makeQueue(), focus: undefined }).step_tasks).toEqual({});
    });
  });

  describe('one ordered "In focus" list', () => {
    it('holds every step in step order and draws no Now or Next column', () => {
      expect(focusKeys()).toEqual(['feature:ui/Theme', 'feature:ui/Today', 'project:billing']);
      const steps = [...document.querySelectorAll('.plan-list[data-col="focus"] > .plan-element .plan-step')].map(
        (x) => x.textContent,
      );
      expect(steps).toEqual(['T1', 'T2', 'T3']);
      expect(document.querySelector('[data-col="now"], [data-col="next"], .plan-now, .plan-next')).toBeNull();
      const headings = [...view().querySelectorAll('h2')].map((h) => (h.textContent ?? '').trim());
      expect(headings).not.toContain('Now');
      expect(headings).not.toContain('Next');
    });

    it('"In focus", "Not in focus" and "On pause" are real headings that name their sections', () => {
      for (const [col, name] of [
        ['focus', 'In focus'],
        ['later', 'Not in focus'],
        ['waiting', 'On pause'],
      ]) {
        const list = document.querySelector(`.plan-list[data-col="${col}"]`) as HTMLElement;
        const section = list.closest('section') as HTMLElement;
        const h = $(section.getAttribute('aria-labelledby') ?? '');
        expect(h?.tagName, col).toBe('H2');
        expect(h.textContent, col).toContain(name);
      }
      expect(row('project:docs')?.closest('.plan-list')?.getAttribute('data-col')).toBe('later');
    });
  });

  describe('a step folds open to show its tasks', () => {
    it('has a button with aria-expanded and aria-controls, and a hidden region named by it', async () => {
      const today = row('feature:ui/Today');
      const button = today.querySelector('button.plan-tasks-toggle') as HTMLButtonElement;
      expect(button).toBeTruthy();
      expect(button.getAttribute('aria-expanded')).toBe('false');
      const region = $(button.getAttribute('aria-controls') ?? '');
      expect(region.getAttribute('role')).toBe('region');
      expect(region.getAttribute('aria-labelledby')).toBe(button.id);
      expect(region.hidden).toBe(true);
      button.click();
      await flush();
      const open = row('feature:ui/Today').querySelector('button.plan-tasks-toggle') as HTMLButtonElement;
      expect(open.getAttribute('aria-expanded')).toBe('true');
      const shown = $(open.getAttribute('aria-controls') ?? '');
      expect(shown.hidden).toBe(false);
      const items = [...shown.querySelectorAll('li')].map((li) => (li.textContent ?? '').replace(/\s+/g, ' ').trim());
      expect(items).toEqual(['UI-3 Task UI-3 ready', 'UI-4 Task UI-4 blocked']);
      // The opened fold keeps keyboard focus on its button after the redraw.
      expect(document.activeElement).toBe(open);
    });

    it('a done step keeps its "done" badge and its fold shows the rest that holds it', async () => {
      const theme = row('feature:ui/Theme');
      const badges = [...theme.querySelectorAll('.plan-header .badge')].map((b) => b.textContent);
      expect(badges).toContain('done');
      (theme.querySelector('button.plan-tasks-toggle') as HTMLButtonElement).click();
      await flush();
      const region = $(
        (row('feature:ui/Theme').querySelector('button.plan-tasks-toggle') as HTMLElement).getAttribute(
          'aria-controls',
        ) ?? '',
      );
      expect(region.textContent).toMatch(/UI-1.*QA/);
    });
  });

  describe('the focus settings sit in a fold below the lists', () => {
    it('is closed by default and holds name, rest, until, drag along, when done, Clear focus and Areas', async () => {
      const toggle = $('plan-settings-toggle') as HTMLButtonElement;
      expect(toggle.tagName).toBe('BUTTON');
      expect(toggle.closest('h2')).toBeTruthy();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.getAttribute('aria-controls')).toBe('plan-settings-body');
      const body = $('plan-settings-body');
      expect(body.getAttribute('role')).toBe('region');
      expect(body.hidden).toBe(true);
      for (const label of [
        'Name of the focus period',
        'Rest of the queue',
        'Focus applies up to and including',
        'When the focus is done',
      ])
        expect(body.querySelector(`[aria-label="${label}"]`), label).toBeTruthy();
      expect(body.querySelector('input[type="checkbox"]')).toBeTruthy();
      const texts = [...body.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());
      expect(texts).toEqual(expect.arrayContaining(['Clear focus', 'Areas …']));
      // Nothing of it outside the fold.
      const outside = [...view().querySelectorAll('select, input')].filter((x) => !body.contains(x));
      expect(outside).toEqual([]);
      toggle.click();
      await flush();
      expect($('plan-settings-toggle').getAttribute('aria-expanded')).toBe('true');
      expect($('plan-settings-body').hidden).toBe(false);
      ($('plan-settings-toggle') as HTMLButtonElement).click();
      await flush();
      expect($('plan-settings-body').hidden).toBe(true);
    });

    it('keeps the draft state, Discard and Save focus with the list, outside the fold', () => {
      const tool = document.querySelector('.plan-tool') as HTMLElement;
      expect(tool.closest('#plan-settings-body')).toBeNull();
      const texts = [...tool.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());
      expect(texts).toEqual(expect.arrayContaining(['Discard', 'Save focus']));
    });
  });

  describe('the order is the mobile order', () => {
    it('what happens now, In focus, Not in focus, On pause, then the settings fold', () => {
      const order = [
        view().querySelector('.focus-now'),
        document.querySelector('.plan-list[data-col="focus"]'),
        document.querySelector('.plan-list[data-col="later"]'),
        document.querySelector('.plan-list[data-col="waiting"]'),
        $('plan-settings-toggle'),
      ] as HTMLElement[];
      for (const x of order) expect(x).toBeTruthy();
      for (let i = 1; i < order.length; i++)
        expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING, `${i}`).toBeTruthy();
      // "How focus works" stays on top, before the line.
      const how = view().querySelector('.focus-how') as HTMLElement;
      expect(how.compareDocumentPosition(order[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('below 600 px the sections stack in one column, and no rule reorders them', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
      const media = css.slice(css.indexOf('@media (max-width: 599px)'));
      expect(media.length).toBeGreaterThan(0);
      const block = media.slice(0, media.indexOf('\n}\n'));
      expect(block).toMatch(/\.plan-rest\s*\{[^}]*grid-template-columns:\s*1fr/);
      const planRules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.plan-/.test(m[1]));
      for (const m of planRules) expect(m[2], m[1].trim()).not.toMatch(/(^|;|\s)order\s*:/);
    });
  });

  describe('keyboard and saving', () => {
    it('moves a step up in the list and out to Not in focus, and saving sends the saved now_count', async () => {
      let el = row('project:billing');
      el.focus();
      press(el, ' ');
      await flush();
      press(row('project:billing'), 'ArrowUp');
      await flush();
      expect(focusKeys()).toEqual(['feature:ui/Theme', 'project:billing', 'feature:ui/Today']);
      press(row('project:billing'), ' ');
      await flush();
      el = row('project:billing');
      el.focus();
      press(el, ' ');
      await flush();
      press(row('project:billing'), 'ArrowRight');
      await flush();
      expect(row('project:billing').closest('.plan-list')?.getAttribute('data-col')).toBe('later');
      press(row('project:billing'), 'ArrowRight');
      await flush();
      expect(row('project:billing').closest('.plan-list')?.getAttribute('data-col')).toBe('waiting');
      press(row('project:billing'), 'Escape');
      await flush();
      expect(focusKeys()).toEqual(['feature:ui/Theme', 'project:billing', 'feature:ui/Today']);
      const save = [...document.querySelectorAll('.plan-tool button')].find(
        (b) => (b.textContent ?? '').trim() === 'Save focus',
      ) as HTMLButtonElement;
      expect(save.disabled).toBe(false);
      save.click();
      await flush();
      const last = posted[posted.length - 1];
      expect(last.dry).toBe(true);
      expect(last.plan.order).toEqual(['feature:ui/Theme', 'project:billing', 'feature:ui/Today']);
      expect(last.plan.now_count).toBe(2);
      const cancel = [...document.querySelectorAll('#plan-dialog button')].find(
        (b) => (b.textContent ?? '').trim() === 'Cancel',
      ) as HTMLButtonElement;
      cancel.click();
      await flush();
    });
  });

  describe('tokens, targets and docs', () => {
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    const rules = (re: RegExp) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => re.test(m[1]));

    it('the new Focus layout rules use tokens only (no hex, no rgb color)', () => {
      const mine = rules(/\.plan-(focus|rest|section|settings|tasks)/);
      expect(mine.length).toBeGreaterThan(0);
      for (const m of mine) expect(m[2], m[1].trim()).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
    });

    it('the fold buttons are at least 36 px on a mouse', () => {
      for (const sel of ['.plan-expand', '.plan-tasks-toggle']) {
        const m = rules(new RegExp(`(^|,)\\s*\\${sel}\\s*(,|$)`)).find((x) => /min-height/.test(x[2]));
        expect(m, sel).toBeTruthy();
        expect(Number(/min-height:\s*(\d+)px/.exec(m![2])?.[1]), sel).toBeGreaterThanOrEqual(36);
      }
    });

    it('the docs describe one In focus list, Not in focus, On pause and the settings fold', () => {
      for (const f of ['board.md', 'full-mode.md']) {
        const text = readFileSync(join(DOCS, f), 'utf8');
        expect(text, f).not.toMatch(/Now, Next, Later and Waiting/);
        expect(text, f).toMatch(/In focus/);
        expect(text, f).toMatch(/Not in focus/);
        expect(text, f).toMatch(/On pause/);
      }
      const board = readFileSync(join(DOCS, 'board.md'), 'utf8');
      expect(board).toMatch(/Focus settings/);
    });

    it('the board help and the focus line advice name the new sections, not Now and Next', () => {
      for (const f of ['board/menus.js', 'board/views.js', 'index.html']) {
        const src = readFileSync(join(CLIENT, f), 'utf8');
        expect(src, f).not.toMatch(/(into|to|between) Now(,| and) Next/);
        expect(src, f).not.toMatch(/four columns/);
      }
    });
  });
});

describe('queueBoardNextStep', () => {
  // =============================================================
  // queueBoardNextStep.test.ts: the board's "Next step" bar (GitHub #3, board/decide.js drawNextStep).
  //
  // What the tests prove:
  //   - The pick order 1 > 2 > 3: a decision that waits on the owner wins over the queue's next task, and the queue's
  //     next task wins over the tab hint.
  //   - Step 1 says "A decision waits on you: <title>" with the recommendation and no count, takes the top item in the
  //     Decisions room's own order, and "Open in Decisions" opens the room with focus on that card.
  //   - Step 2: "Next: <id> <title>", "Next when an agent is free: ..." when no slot is free, the stop text when the queue
  //     is stopped; "Open task" opens the task.
  //   - Step 3 is absent with board.nextStepHints off and present with it on (Checks: the most important open
  //     suggestion; Plans: the first "now" plan with a next step; other tabs: nothing).
  //   - Hidden on Decisions, and no empty bar when nothing applies.
  //   - The bar updates when the board state changes, keeps its button when nothing changed, and nothing in it posts.
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const task = (id: string, title: string, status: string, own: object = {}) => ({
    id,
    title,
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
    ...own,
  });
  const queueOf = (tasks: object[], maxConcurrent = 5) => ({
    created: iso,
    limits: { maxConcurrent, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks,
    projects: { ex: { title: 'Example', prefixes: ['EX-', 'PR-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  });
  const stateOf = (version: string, queue: object, hints = false) => ({
    version,
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      checksPanel: true,
      boardDisplay: { titleCount: true, shortcuts: true, quickFilters: true, palette: true, structuredSearch: true, nextStepHints: hints },
    },
  });

  const exportTask = task('EX-1', 'Build the export', 'waiting');
  let state: any = stateOf(
    'v1',
    queueOf([task('PR-A', 'Add the login page', 'proposed'), task('PR-B', 'Write the help text', 'proposed'), exportTask]),
  );
  const suggestion = (key: string, priority: string, extra: object = {}) => ({
    key,
    title: `Card ${key}`,
    category: 'tests',
    priority,
    state: 'open',
    applies: true,
    why: 'Why',
    investigate: 'Look at it.',
    plan: 'Plan it.',
    contentMin: 60,
    ...extra,
  });
  const report = {
    found: { kinds: [], ci: [] },
    categories: [{ key: 'tests', title: 'Tests', text: 'Tests.' }],
    knownBugs: {},
    suggestions: [
      suggestion('set-aside', 'high', { state: 'dismissed' }),
      suggestion('lint', 'medium'),
      suggestion('first-test', 'high'),
    ],
  };

  const posts: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const bar = () => document.getElementById('next-step') as HTMLElement;
  const barText = () => bar().querySelector('.next-step-text')?.textContent ?? '';
  const barButton = () => bar().querySelector('button') as HTMLButtonElement | null;
  async function serve(next: any) {
    state = next;
    window.dispatchEvent(new Event('focus'));
    await flush();
  }

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/queuePlanView.js', 'board/'],
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.body || (init?.method && init.method !== 'GET')) posts.push({ path: filePath, body: init?.body ? JSON.parse(init.body) : null });
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { report };
              if (filePath.startsWith('/api/settings')) return { ok: false, message: 'not in this test' };
              if (filePath.startsWith('/api/task')) return { ok: true, mission: { text: '', path: null }, branch: null };
              return { ok: true, message: 'ok', info: [] };
            },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('step 1: a decision waits on the owner', () => {
    it('is hidden on Decisions (the board lands there on a first visit)', () => {
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect(bar()).not.toBeNull();
      expect(bar().hidden).toBe(true);
    });

    it('sits right under the top bar, as a named region that is not a live region', () => {
      expect(bar().previousElementSibling?.matches('header.top')).toBe(true);
      expect(bar().getAttribute('role')).toBe('region');
      expect(bar().getAttribute('aria-label')).toBe('Next step');
      expect(bar().getAttribute('aria-live')).toBeNull();
    });

    it('on a queue view: the top decision with its recommendation, no count, and it wins over the next task', async () => {
      $('room-queue').click();
      await flush();
      expect(bar().hidden).toBe(false);
      expect(barText()).toMatch(/^A decision waits on you: (Add the login page|Write the help text)$/);
      expect(bar().textContent).toContain('Recommended: Approve');
      // No count anywhere in the bar: "Waiting on you" keeps the board's only counter.
      expect(bar().textContent).not.toMatch(/\d/);
      expect(bar().textContent).not.toContain('Build the export');
      expect(barButton()?.textContent).toBe('Open in Decisions');
      expect(barButton()?.type).toBe('button');
      // Fix round 1 (M): the full words on hover, and the recommendation is its own span that never shrinks.
      const line = bar().querySelector('.next-step-line') as HTMLElement;
      expect(line.title).toBe(`${barText()} · Recommended: Approve`);
      expect(bar().querySelector('.next-step-note')?.textContent).toBe('Recommended: Approve');
    });

    it('"Open in Decisions" opens the room with focus on that card, the first in the room\'s order', async () => {
      const title = barText().replace('A decision waits on you: ', '');
      barButton()!.click();
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect(bar().hidden).toBe(true);
      const cards = [...document.querySelectorAll('.decide-card')] as HTMLElement[];
      expect(cards[0].textContent).toContain(title);
      expect(document.activeElement).toBe(cards[0]);
      expect(posts).toHaveLength(0);
    });
  });

  describe('step 2: the queue\'s next step', () => {
    it('"Next: <id> <title>" when nothing waits on the owner, updated with the new state', async () => {
      await serve(stateOf('v2', queueOf([exportTask])));
      $('room-queue').click();
      await flush();
      expect(bar().hidden).toBe(false);
      expect(barText()).toBe('Next: EX-1 Build the export');
      expect(barButton()?.textContent).toBe('Open task');
    });

    it('keeps the same button when a new state says the same, so a poll never takes the focus away', async () => {
      const before = barButton();
      before!.focus();
      await serve(stateOf('v2b', queueOf([exportTask])));
      expect(barButton()).toBe(before);
      expect(document.activeElement).toBe(before);
    });

    it('"Open task" opens the task, and nothing is posted', async () => {
      barButton()!.click();
      await flush();
      expect($('panel').hidden).toBe(false);
      expect($('panel').textContent).toContain('EX-1');
      expect(posts).toHaveLength(0);
      $('panel').querySelector<HTMLButtonElement>('.button-icon')?.click();
      await flush();
    });

    it('"When a slot frees up" (the strip\'s words) when no slot is free; a rebuild keeps the focus on the bar\'s button', async () => {
      barButton()!.focus();
      const running = task('EX-9', 'Running one', 'running', { started: new Date().toISOString(), branch: 'ex-9' });
      await serve(stateOf('v3', queueOf([exportTask, running], 1)));
      expect(barText()).toBe('When a slot frees up: EX-1 Build the export');
      expect(barButton()?.textContent).toBe('Open task');
      expect(document.activeElement).toBe(barButton());
    });

    it('the stop text and how to resume when the queue is stopped, without a button', async () => {
      await serve(stateOf('v4', queueOf([exportTask], 0)));
      expect(barText()).toBe('Concurrent tracks are set to 0: the queue starts nothing.');
      expect(bar().querySelector('.next-step-note')?.textContent).toMatch(/^Set concurrent tracks above 0/);
      expect(barButton()).toBeNull();
    });

    it('the bar gets the same 16 px side padding as the strip on a narrow screen', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css).toMatch(/@media \(max-width: 720px\)\s*\{[^@]*\.stripe,\s*\.next-step\s*\{\s*padding-left: var\(--distance-md\)/);
      expect(css).toMatch(/\.next-step-note\s*\{\s*flex: none;/);
    });

    it('wins over the tab hint, also with the hints on', async () => {
      await serve(stateOf('v5', queueOf([exportTask]), true));
      $('show-checks').click();
      await flush();
      expect(barText()).toBe('Next: EX-1 Build the export');
    });
  });

  describe('step 3: a hint for the tab on screen (board.nextStepHints)', () => {
    it('off by default: nothing to show on Checks, so no bar at all', async () => {
      await serve(stateOf('v6', queueOf([])));
      expect($('show-checks').getAttribute('aria-selected')).toBe('true');
      expect(bar().hidden).toBe(true);
      expect(bar().childElementCount).toBe(0);
    });

    it('on: Checks shows the most important open suggestion with "Show suggestion", which goes to its card', async () => {
      await serve(stateOf('v7', queueOf([]), true));
      expect(bar().hidden).toBe(false);
      expect(barText()).toBe('Suggestion: Card first-test');
      expect(barButton()?.textContent).toBe('Show suggestion');
      barButton()!.click();
      await flush();
      expect(document.activeElement?.id).toBe('checks-card-first-test');
      expect(posts).toHaveLength(0);
    });

    it('on: other tabs (Statistics) have no hint, so no bar', async () => {
      $('room-queue').click();
      await flush();
      $('show-statistics').click();
      await flush();
      expect(bar().hidden).toBe(true);
    });

    it('on: Plans shows the first "now" plan with a next step, with "Open plan"', async () => {
      const opened: string[] = [];
      const w = window as any;
      w.QueuePlans = {
        isPlans: () => true,
        showQueue() {},
        openEntry: (id: string) => opened.push(id),
        entries: () => [
          { id: 'PL-LATER', title: 'Later plan', priority: 'later', maturity: 'idea' },
          { id: 'PL-BUILT', title: 'Built plan', priority: 'now', maturity: 'verified' },
          { id: 'PL-NOW', title: 'Billing', priority: 'now', maturity: 'idea' },
        ],
      };
      document.body.classList.add('room-plans');
      w.QueueBoard.nextStep();
      expect(bar().hidden).toBe(false);
      expect(barText()).toMatch(/^Plan: Billing, /);
      expect(barButton()?.textContent).toBe('Open plan');
      barButton()!.click();
      expect(opened).toEqual(['PL-NOW']);
      expect(posts).toHaveLength(0);
    });

    it('off: Plans shows nothing', async () => {
      await serve(stateOf('v8', queueOf([])));
      (window as any).QueueBoard.nextStep();
      expect(bar().hidden).toBe(true);
      document.body.classList.remove('room-plans');
    });
  });
});

describe('queueBoardJ14', () => {
  // =============================================================
  // queueBoardJ14.test.ts: the tab title count, deep links, keyboard shortcuts and quick filter buttons (roadmap 0ø J1
  // to J4, plans/jira-vurdering-2026-11-18.md, owner answers 18.11 as recommended).
  //
  // Locks: (J1) the tab title starts with "(n) " for what waits on the owner and drops it with board.titleCount off;
  // (J2) #view=…&task=… opens that view and card, wins over the landing in Decisions, follows the panel and the tab, and
  // the board key is taken out of the address and never written back; (J3) ? opens the shortcut overview (Esc closes it
  // and focus goes back), / goes to the search, g and a letter opens a tab, j and k move between cards, nothing fires in
  // a text field, and board.shortcuts off turns them off; (J4) the quick filter buttons filter the cards (several
  // combine), and board.quickFilters off hides the row. The whole board runs in jsdom with a small synthetic queue.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const task = (id: string, status: string) => ({
    id,
    title: `Task ${id}`,
    domain: `d-${id}`,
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
    added_at: old,
  });
  const queue = {
    created: old,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('EX-1', 'waiting'), task('EX-2', 'proposed'), task('EX-3', 'waiting'), task('EX-4', 'waiting')],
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
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement | null;
  const shown = (id: string) => !!card(id) && !card(id)!.closest('[hidden]');

  let state: any;
  const display = { titleCount: true, shortcuts: true, quickFilters: true };

  beforeAll(async () => {
    const data = { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), boardSwitches: KK.boardSwitches(KK.STANDARD, null), boardDisplay: display };
    // EX-3 changed an hour ago with a red gate; EX-4 is older than usual and changed long ago.
    const recent = new Date(Date.now() - 3600_000).toISOString();
    for (const list of Object.values(data.columns) as any[][])
      for (const k of list) {
        k.changed_at = k.id === 'EX-3' ? recent : old;
        k.gate_red = k.id === 'EX-3';
        if (k.id === 'EX-4') k.aging = { measure: 'work', limit: 60, age: 600 };
      }
    state = { version: 'v1', data };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      skip: ['key'],
      before() {
        document.title = 'Queue board';
        sessionStorage.clear();
        // The deep link as the orchestrator would write it, with the key from a first open (it must leave the address).
        history.replaceState(null, '', `${location.pathname}#key=testKey&view=flat&task=EX-1`);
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
                : { ok: true, message: 'ok', info: [] },
        });
      },
    });
    await flush();
  }, 60_000);

  describe('J2 deep links', () => {
    it('the key leaves the address at once and is kept for the tab; the link opens the view and the card', () => {
      expect(sessionStorage.getItem('queue-board-key')).toBe('testKey');
      expect(location.hash).not.toContain('key=');
      // The link wins over the landing in Decisions (a decision waits and was never seen).
      expect($('show-flat').getAttribute('aria-selected')).toBe('true');
      expect($('panel').hidden).toBe(false);
      expect($('panel').textContent).toContain('EX-1');
      expect(location.hash).toContain('task=EX-1');
    });

    it('closing the panel takes the task out of the address; the view stays', async () => {
      press('Escape', document.body);
      await flush();
      expect($('panel').hidden).toBe(true);
      expect(location.hash).not.toContain('task=');
      expect(location.hash).toContain('view=flat');
    });

    it('a new hash (back, forward or a pasted link) opens that card; the key is never written back', async () => {
      location.hash = '#view=flat&task=EX-3';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await flush();
      expect($('panel').textContent).toContain('EX-3');
      expect(location.hash).not.toContain('key');
      press('Escape', document.body);
      await flush();
    });

    it('an unknown task says so and opens nothing', async () => {
      location.hash = '#view=flat&task=NOPE-9';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await flush();
      expect($('panel').hidden).toBe(true);
      expect(document.body.textContent).toContain('NOPE-9 is not on the board');
    });
  });

  describe('J1 the count in the tab title', () => {
    it('starts with what waits on the owner', () => {
      expect(document.title).toBe('(1) Queue board');
    });
  });

  describe('J3 keyboard shortcuts', () => {
    it('? opens the overview as a dialog with the keys; Esc closes it and focus goes back', async () => {
      const from = $('search');
      from.focus();
      from.blur();
      document.body.focus();
      press('?', document.body, { shiftKey: true });
      await flush();
      const box = $('keys-background');
      expect(box.hidden).toBe(false);
      const dialog = $('keys');
      expect(dialog.getAttribute('role')).toBe('dialog');
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(dialog.contains(document.activeElement)).toBe(true);
      for (const k of ['?', '/', 'g d', 'g q', 'g c', 'g p', 'j', 'k', 'Enter', 'Esc', 'u']) expect(dialog.textContent, k).toContain(k);
      press('Escape', document.activeElement!);
      await flush();
      expect(box.hidden).toBe(true);
    });

    it('/ goes to the search, and keys typed there stay text', async () => {
      document.body.focus();
      press('/', document.body);
      expect(document.activeElement).toBe($('search'));
      press('j', $('search'));
      press('?', $('search'), { shiftKey: true });
      await flush();
      expect(document.activeElement).toBe($('search'));
      expect($('keys-background').hidden).toBe(true);
      $('search').blur();
    });

    it('j and k move between the cards', () => {
      document.body.focus();
      press('j', document.body);
      const first = document.activeElement as HTMLElement;
      expect(first.classList.contains('summary-button')).toBe(true);
      press('j', first);
      const second = document.activeElement as HTMLElement;
      expect(second).not.toBe(first);
      expect(second.classList.contains('summary-button')).toBe(true);
      press('k', second);
      expect(document.activeElement).toBe(first);
    });

    it('g and a letter opens a tab: d Decisions, q back to the queue view', async () => {
      document.body.focus();
      press('g', document.body);
      press('d', document.body);
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect(location.hash).toContain('view=decisions');
      document.body.focus();
      press('g', document.body);
      press('q', document.body);
      await flush();
      expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    });

    it('a key with Ctrl, Alt or Cmd is left to the browser', () => {
      document.body.focus();
      const e = new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true, cancelable: true });
      document.body.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
      expect(document.activeElement).not.toBe($('search'));
    });
  });

  describe('J4 quick filter buttons', () => {
    const button = (name: string) =>
      [...$('quick-filters').querySelectorAll('button')].find((b) => b.textContent?.includes(name)) as HTMLButtonElement;

    it('the row shows three toggle buttons, none pressed', () => {
      expect($('quick-filters').hidden).toBe(false);
      for (const n of ['Changed 24 h', 'Older than usual', 'Red gate']) expect(button(n)?.getAttribute('aria-pressed'), n).toBe('false');
    });

    it('a button filters the cards, several combine, and a second click lifts it', async () => {
      expect(shown('EX-1')).toBe(true);
      button('Red gate').click();
      await flush();
      expect(button('Red gate').getAttribute('aria-pressed')).toBe('true');
      expect(shown('EX-3')).toBe(true);
      expect(shown('EX-1')).toBe(false);
      expect(shown('EX-4')).toBe(false);
      button('Changed 24 h').click();
      await flush();
      expect(shown('EX-3')).toBe(true);
      button('Red gate').click();
      button('Changed 24 h').click();
      button('Older than usual').click();
      await flush();
      expect(shown('EX-4')).toBe(true);
      expect(shown('EX-3')).toBe(false);
      button('Older than usual').click();
      await flush();
      expect(shown('EX-1')).toBe(true);
    });
  });

  describe('the three settings off', () => {
    beforeAll(async () => {
      state = { version: 'v2', data: { ...state.data, boardDisplay: { titleCount: false, shortcuts: false, quickFilters: false } } };
      window.dispatchEvent(new Event('focus'));
      await flush();
    });

    it('board.titleCount off: the plain title', () => {
      expect(document.title).toBe('Queue board');
    });

    it('board.shortcuts off: ? and / do nothing', async () => {
      document.body.focus();
      press('?', document.body, { shiftKey: true });
      press('/', document.body);
      await flush();
      expect($('keys-background').hidden).toBe(true);
      expect(document.activeElement).not.toBe($('search'));
    });

    it('board.quickFilters off: no row, and no hidden filter stays on', () => {
      expect($('quick-filters').hidden).toBe(true);
      expect(shown('EX-1')).toBe(true);
    });
  });
});

describe('queueBoardTopStable', () => {
  // =============================================================
  // queueBoardTopStable.test.ts: the top bar and a stable layout (board steps B6, B16, B26 and B27).
  //
  // What the tests prove:
  //   - B16: the top has one height in every room. Its two rows are fixed tracks (not auto), so hiding row 2 in Plans
  //     leaves the height and the y of row 1 unchanged; the rows never wrap from 721 px up; the page itself never
  //     scrolls (an absolutely positioned screen-reader text inside the board stays inside it), so no page scrollbar
  //     shifts the right side of the top; with the panel beside the board the top keeps its full width.
  //   - B6: no accent line under the top, the title is not in the accent color, the counter on "Waiting on you" is the
  //     warning tone, Decisions shows one filled button (on the current card), the Plans pulse stops, and the room tabs
  //     carry an icon while keeping their text, roles and keyboard order.
  //   - B26: a compact top below 1200 px (narrower search, tabs that scroll instead of wrapping, no room icons), and
  //     columns that fit at 1000 and 1100 px.
  //   - B27: "Waiting on you" has a fixed place right after the room tabs and the status text comes last before the gear,
  //     clipped with an ellipsis; the focus line keeps its height from the first paint; the chain line shares the row
  //     with "Next up", so opening a card does not push the board down; the Plans breadcrumb has one height.
  // The browser measurements behind these rules are in the 0u2 B6 report; render tests do not work in jsdom, so the
  // layout rules are read from the CSS and the behaviour runs the whole board in jsdom with a small synthetic queue.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const plansCss = strip(readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  // ---- A small CSS reader: top-level rules and rules inside one level of @media --------------------------------------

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
  const plansRules = readRules(plansCss);

  /** Does a media query apply at this width (width queries only; hover, motion and the rest never count)? */
  function appliesAt(media: string | null, width: number): boolean {
    if (media === null) return true;
    const max = /max-width:\s*(\d+)px/.exec(media);
    const min = /min-width:\s*(\d+)px/.exec(media);
    if (!max && !min) return false;
    if (max && width > Number(max[1])) return false;
    if (min && width < Number(min[1])) return false;
    return true;
  }

  /** The last value of a property for an exact selector at a width (source order, last wins). */
  function valueAt(selector: string, property: string, width: number, from = rules): string | null {
    let val: string | null = null;
    for (const r of from)
      if (appliesAt(r.media, width) && r.selectors.includes(selector) && r.decl[property] !== undefined)
        val = r.decl[property];
    return val;
  }

  const base = (selector: string, from = rules) =>
    Object.assign({}, ...from.filter((r) => r.media === null && r.selectors.includes(selector)).map((r) => r.decl)) as Record<
      string,
      string
    >;

  // ---- The board in jsdom (same harness as queueBoardFolds.test.ts) ---------------------------------------------------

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
      tasks: [task('EX-1'), task('EX-2', { depends_on: ['EX-1'] }), task('EX-3')],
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

  let focusLineHiddenBeforeData: boolean | null = null;

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        // Before any script runs: the focus line is in the layout from the first paint.
        focusLineHiddenBeforeData = $('focusLine').hidden;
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

  // ---- B16 --------------------------------------------------------------------------------------------------------------

  describe('B16: one top height in every room', () => {
    it('the two rows of the top are fixed tracks of the same height; the logo fills row 1 and the mascot spans both', () => {
      const template = base('.top')['grid-template'] ?? '';
      const m = /'mascot row1'\s+(\d+)px\s+'row2 row2'\s+(\d+)px/.exec(template);
      expect(m, template).not.toBeNull();
      const [row1, row2] = [Number(m![1]), Number(m![2])];
      expect(row1).toBe(row2);
      // The logo (the default) is exactly row 1 high, so it never stretches a row.
      expect(base('.mascot').height).toBe(`${row1}px`);
      // Row gap 2 px: in mascot mode the zone is the two rows and the gap, so it never stretches a row either.
      expect(base('.top')['row-gap']).toBe('2px');
      expect(base('.top.figure-mascot .mascot').height).toBe(`${row1 + 2 + row2}px`);
      // Each row is that height and never wraps on a mouse-wide screen.
      expect(base('.top-row').height).toBe(`${row1}px`);
      expect(base('.top-row')['flex-wrap']).toBe('nowrap');
    });

    it('only the phone rule (720 px and below) lets the rows of the top grow and wrap', () => {
      const loose = rules.filter(
        (r) =>
          r.selectors.some((s) => /^\.top(-row\d?)?$/.test(s)) &&
          (r.decl['flex-wrap'] === 'wrap' ||
            /row\d'\s+auto\b/.test(r.decl['grid-template'] ?? '') ||
            r.decl['grid-template-rows'] !== undefined ||
            r.decl['min-height'] !== undefined),
      );
      expect(loose.length).toBeGreaterThan(0);
      for (const r of loose) expect(r.media ?? 'no media', r.selectors.join(',')).toMatch(/max-width:\s*720px/);
    });

    it('Plans changes nothing in the top but hide row 2 (the track keeps its height)', () => {
      for (const r of plansRules)
        for (const s of r.selectors.filter((x) => /(^|[\s>+~])(\.top(-row\d?)?|header)(?![\w-])/.test(x))) {
          expect(s).toMatch(/\.top-row2$/);
          expect(Object.keys(r.decl)).toEqual(['display']);
        }
    });

    it('the page never scrolls: the board and the Plans room contain their absolutely positioned screen-reader text', () => {
      // A .hidden-for-eye span (position: absolute) without a positioned ancestor extended the document in Statistics,
      // the page got a scrollbar and the gear moved 15 px left.
      expect(base('.board').position).toBe('relative');
      expect(base('.plans-room', plansRules).position).toBe('relative');
    });

    it('with the panel beside the board the top keeps its full width and the panel starts below it', () => {
      const top = rules.find((r) => r.selectors.includes('body.panel-beside .top'));
      expect(top?.decl['margin-right']).toBe('calc(-1 * var(--panel-side))');
      const panel = rules.find((r) => r.selectors.includes('body.panel-beside .panel'));
      expect(panel?.decl.top).toBe('var(--top-height)');
      // --top-height is the fixed top: padding 4 + two rows + gap 2 + padding 4 + the 1 px border.
      const row = Number(/'mascot row1'\s+(\d+)px/.exec(base('.top')['grid-template'])![1]);
      expect(base('.top').padding).toBe('4px var(--distance-lg)');
      const root = base(':root')['--top-height'];
      expect(root).toBe(`${4 + row + 2 + row + 4 + 1}px`);
    });
  });

  // ---- B6 ---------------------------------------------------------------------------------------------------------------

  describe('B6: the top and the accent', () => {
    it('no accent line under the top: a neutral hairline and no shadow, in both files', () => {
      expect(base('.top')['border-bottom']).toBe('1px solid var(--color-outline-variant)');
      for (const r of [...rules, ...plansRules])
        if (r.selectors.some((s) => /^(body[.\w-]*\s+)?\.top(-row\d?)?$|^body\.room-/.test(s)))
          expect(r.decl['box-shadow'] ?? '', r.selectors.join(',')).not.toMatch(/primary|tertiary/);
    });

    it('the title is plain text, not the accent color', () => {
      expect(base('.title').color).toBe('var(--color-on-surface)');
    });

    it('the counter on "Waiting on you" is the warning tone, and the button has no accent frame', () => {
      expect(base('.inbox-count').background).toBe('var(--color-tone-warn)');
      expect(base('.inbox-count').color).toBe('var(--color-on-tone-warn)');
      expect(base('.inbox-button.active')['border-color'] ?? '').not.toMatch(/primary/);
    });

    it('Decisions: the recommendation is filled on every card (owner 10.12); any other filled button looks secondary off focus', () => {
      const r = base('.decide-card:not(.current) .button-filled:not(.decide-recommended)');
      expect(r.background).toBe('var(--color-surface-container-lowest)');
      expect(r['border-color']).toBe('var(--color-outline)');
      expect(r.color).toBe('var(--color-on-surface)');
    });

    it('the "working now" pulse in Plans runs three times and stops', () => {
      expect(plansCss).toMatch(/animation:\s*plans-pulse\s+[\d.]+s\s+ease-in-out\s+3\s*;/);
      expect(plansCss).not.toMatch(/plans-pulse[^;]*infinite/);
    });

    it('the room tabs carry an icon and keep their text, role, aria and keyboard order', async () => {
      const tabs = [...$('room-option').querySelectorAll('[role="tab"]')] as HTMLElement[];
      expect(tabs.map((b) => b.id)).toEqual(['room-plans', 'room-queue', 'show-decisions', 'show-checks']);
      expect($('room-option').getAttribute('role')).toBe('tablist');
      expect($('room-option').getAttribute('aria-label')).toBe('Workspace');
      for (const b of tabs) {
        const svg = b.querySelector('svg.icon');
        expect(svg, b.id).not.toBeNull();
        expect(svg!.getAttribute('aria-hidden')).toBe('true');
        expect(b.getAttribute('aria-selected')).toMatch(/true|false/);
      }
      expect(tabs.map((b) => b.textContent?.trim())).toEqual(['Plans', 'Queue', 'Decisions', 'Checks']);
      // One tab stop in the list (roving tabindex), unchanged.
      expect(tabs.filter((b) => b.tabIndex === 0)).toHaveLength(1);
      // A redraw of the Decisions tab keeps its icon.
      $('show-decisions').click();
      await flush();
      expect($('show-decisions').querySelector('svg.icon')).not.toBeNull();
      $('room-queue').click();
      $('show-flat').click();
      await flush();
    });
  });

  // ---- B26 --------------------------------------------------------------------------------------------------------------

  describe('B26: medium width (1000 to 1199 px)', () => {
    it('a compact top below 1200 px: narrower search, tabs that scroll in their row, no room icons', () => {
      const compact = (sel: string, prop: string) => valueAt(sel, prop, 1000);
      expect(rules.some((r) => r.media && /max-width:\s*1199px/.test(r.media))).toBe(true);
      expect(parseInt(compact('.top .search', 'flex-basis') ?? '999', 10)).toBeLessThanOrEqual(180);
      expect(compact('.top-row2 .toggles', 'overflow-x')).toBe('auto');
      expect(compact('.top-row2 .toggles', 'min-width')).toBe('0');
      expect(compact('.room-option .icon', 'display')).toBe('none');
      // Not on a wide screen.
      expect(valueAt('.room-option .icon', 'display', 1440)).not.toBe('none');
    });

    it('the search gives way before anything wraps: it can shrink to a floor on every width', () => {
      expect(base('.search')['min-width']).toMatch(/^\d+px$/);
      expect(parseInt(base('.search')['min-width'], 10)).toBeLessThanOrEqual(120);
      expect(base('.search-filter')['min-width']).toBe('0');
    });

    for (const width of [1000, 1100])
      it(`four flat columns and four lane columns fit at ${width} px`, () => {
        const fits = (template: string | null) => {
          const min = Number(/minmax\((\d+)px/.exec(template ?? '')?.[1]);
          // 4 columns, 3 gaps of 16 px and 24 px padding on each side.
          return 4 * min + 3 * 16 + 2 * 24;
        };
        expect(fits(valueAt('.board.flat', 'grid-template-columns', width))).toBeLessThanOrEqual(width);
        expect(fits(valueAt('.lane-headers', 'grid-template-columns', width))).toBeLessThanOrEqual(width);
        expect(fits(valueAt('.lane-row', 'grid-template-columns', width))).toBeLessThanOrEqual(width);
      });

    it('on a wide screen the columns keep the B5 width', () => {
      // 280 px each when there is room, at most 480 px (the fit below lets them give way only when there is not).
      expect(oneLine(valueAt('.board.flat', 'grid-template-columns', 1440))).toMatch(/min\(280px,.*\), 480px\)\)$/);
    });
  });

  /** A multi-line CSS value on one line: single spaces, none just inside the parentheses. */
  const oneLine = (v: string | null) =>
    (v ?? '').replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();

  // ---- fx0: the columns fit from 1200 to 1440 px, with and without the side panel ---------------------------------------

  describe('fx0: no sideways scroll for the columns from 1200 to 1440 px', () => {
    // A column's minimum is max(<floor>, min(<B5 width>, its fair share of the board)): the fair share is the board's
    // content width less the gaps, divided by the number of columns, so the columns always fit unless the share falls
    // below the floor (then the board scrolls sideways rather than crushing the cards).
    const minTrack = (template: string | null, content: number, n: number) => {
      const m = /^repeat\(var\(--columns, 4\), minmax\(max\((\d+)px, min\((\d+)px, calc\(\(100% - \(var\(--columns, 4\) - 1\) \* var\(--distance-md\)\) \/ var\(--columns, 4\)\)\)\), (?:480px|1fr)\)\)$/.exec(
        oneLine(template),
      );
      if (!m) return Infinity; // not the fitting form: counts as not fitting
      const [floor, cap] = [Number(m[1]), Number(m[2])];
      return Math.max(floor, Math.min(cap, (content - (n - 1) * 16) / n));
    };
    // The side panel beside the board takes clamp(420px, 36vw, 560px); floating, it leaves the board its full width.
    const panelSide = (w: number) => Math.min(560, Math.max(420, 0.36 * w));
    for (const w of [1200, 1280, 1366, 1440])
      for (const n of [4, 5])
        for (const beside of [false, true])
          it(`${n} columns at ${w} px${beside ? ' with the panel beside the board' : ''}`, () => {
            const board = w - (beside ? panelSide(w) : 0);
            const content = board - 2 * 24; // the board's side padding (flat and lanes)
            for (const sel of ['.board.flat', '.lane-headers', '.lane-row']) {
              const min = minTrack(valueAt(sel, 'grid-template-columns', w), content, n);
              expect(n * min + (n - 1) * 16, `${sel} at ${w}`).toBeLessThanOrEqual(content + 0.01); // float rounding
              // and the cards keep a usable width
              expect(min, `${sel} at ${w}`).toBeGreaterThanOrEqual(120);
            }
          });
    it('below 1200 px the columns keep their fixed 220 px minimum (the phone and half-screen layouts are unchanged)', () => {
      expect(valueAt('.board.flat', 'grid-template-columns', 1000)).toMatch(/minmax\(220px,\s*480px\)/);
      expect(valueAt('.lane-row', 'grid-template-columns', 390)).toMatch(/minmax\(220px,\s*1fr\)/);
    });
  });

  // ---- B27 --------------------------------------------------------------------------------------------------------------

  describe('B27: a stable layout', () => {
    it('row 1: the room tabs, "Waiting on you" right after them, the title, then the status last before the gear', () => {
      const row1 = [...$('mascot').parentElement!.querySelector('.top-row1')!.children].map(
        (e) => e.id || e.className,
      );
      expect(row1).toEqual(['room-option', 'inbox', 'title', 'top-fill', 'status', 'settings']);
    });

    it('the status text is clipped with an ellipsis and never pushes the gear', () => {
      const s = base('.status');
      expect(s['white-space']).toBe('nowrap');
      expect(s.overflow).toBe('hidden');
      expect(s['text-overflow']).toBe('ellipsis');
      expect(s['min-width']).toBe('0');
      expect(s['max-width']).toMatch(/^\d+px$/);
      expect(base('.title')['min-width']).toBe('0');
      expect(base('.title')['text-overflow']).toBe('ellipsis');
      for (const sel of ['#room-option', '.room-option', '.inbox-button', '#settings', '.button-icon'])
        if (base(sel).flex !== undefined) expect(base(sel).flex, sel).toBe('none');
      expect(base('.room-option').flex).toBe('none');
      expect(base('.inbox-button').flex).toBe('none');
    });

    it('choosing a room never widens its tab: the label keeps its bold width, the Checks dot is out of the flow', async () => {
      // Measured before: "Waiting on you" moved 1 px in Decisions because the chosen tab turned bold.
      // The view tabs turn bold when chosen too (owner QA 19.11: they moved a few pixels), so they keep the same label.
      for (const id of ['room-plans', 'room-queue', 'show-decisions', 'show-checks', 'show-flat', 'show-lanes', 'show-plan', 'show-graph', 'show-cloud', 'show-statistics']) {
        const label = $(id).querySelector('.tab-label') as HTMLElement | null;
        expect(label, id).not.toBeNull();
        expect(label!.dataset.label).toBe(label!.textContent);
      }
      const after = base('.tab-label::after');
      expect(after.content).toBe('attr(data-label)');
      expect(after['font-weight']).toBe('600');
      expect(after.height).toBe('0');
      expect(after.visibility).toBe('hidden');
      expect(base('.tab-label')['flex-direction']).toBe('column');
      expect(base('.room-option .toggles-button.has-marker::after').position).toBe('absolute');
      $('show-decisions').click();
      await flush();
      expect($('show-decisions').querySelector('.tab-label')?.textContent).toBe('Decisions');
      $('room-queue').click();
      $('show-flat').click();
      await flush();
    });

    it('the full status text is in its tooltip, also when it is clipped', async () => {
      $('status').textContent = 'Could not read the queue (a long reason). Showing the state from 12:00.';
      await flush();
      expect($('status').title).toBe($('status').textContent);
    });

    it('the focus line is in the layout from the first paint and keeps a one-row height', () => {
      expect(focusLineHiddenBeforeData).toBe(false);
      expect(html).not.toMatch(/id="focusLine"[^>]*\bhidden\b/);
      expect(base('.focusLine')['min-height']).toBe('45px');
      expect($('focusLine').hidden).toBe(false);
    });

    it('opening a card puts the chain into the "Next up" row: still one row, so the board does not move', async () => {
      expect($('stripe').querySelectorAll('.stripe-row')).toHaveLength(1);
      const b = document.querySelector('.summary[data-id="EX-2"] .summary-button') as HTMLButtonElement;
      expect(b).not.toBeNull();
      b.click();
      await flush();
      const rows = $('stripe').querySelectorAll('.stripe-row');
      expect(rows).toHaveLength(1);
      expect(rows[0].querySelector('.chain-line')).not.toBeNull();
      expect(rows[0].querySelector('.chain-line')!.getAttribute('role')).toBe('status');
      const row = base('.stripe-row');
      expect(row['flex-wrap']).toBe('nowrap');
      expect(row.height).toBe('36px');
      // The legend is short line pieces in the chain colors, not boxes that look like checkboxes.
      expect(base('.draw-chain').height).toBe('0');
      (($('panel').querySelector('.button-icon') as HTMLButtonElement) ?? { click() {} }).click();
      await flush();
    });

    it('the Plans breadcrumb has one height on every surface', () => {
      expect(base('.plans-path', plansRules).height).toMatch(/^\d+px$/);
    });
  });
});

describe('queueBoardFlow', () => {
  // =============================================================
  // queueBoardFlow.test.ts: the "Flow last 14 days" box in the Statistics tab (statistics.js flowTable) with the quality
  // figures: right first time, post-merge defects, owner interventions, inflow by source, the reviewer hit rate table
  // and the hints. The server computes the numbers (lib/eventStatistics.js flowStatistics, the same as `ravenseat cost`); the
  // board only shows them. The whole board runs in jsdom with a mock server (no network).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const now = Date.now();
  const iso = (h: number) => new Date(now - h * 3_600_000).toISOString();

  // Two merged tasks (one with a fix round attributed to reviewer), ten reviewer-docs runs without a fix.
  const docs = Array.from({ length: 10 }, (_, n) => ({
    id: `D${n}`,
    status: 'done',
    done: iso(5),
    started: iso(6),
    added_at: iso(30),
    added_by: 'owner',
    resumed: n === 0 ? [{ reason: 'fix', from: ['reviewer'] }] : [],
    cost: { agents: [{ type: 'reviewer-docs', findings: { H: 0, M: 0, L: 1 } }, { type: 'reviewer', findings: { H: 1, M: 0, L: 0 } }] },
  }));
  const queue = { limits: {}, projects: {}, areas: {}, tasks: docs, question: {}, resolutions: {}, changelog: [] };
  // CI-1: two merges after which the base gate checked the merge commit, one reused by the skip rule, one run again,
  // and one gate run that waited for a slot. The gate row reaches flowStatistics in the board's slim form (sha kept).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
  const ciRows = [
    { time: iso(4), event: 'baseGate', tip: 'm1', ok: true, skipped: 'same tree', duration_s: null },
    { time: iso(3), event: 'baseGate', tip: 'm2', ok: true, skipped: null, duration_s: 40 },
    SX.slimGateRow({ time: iso(3), event: 'gate', kind: 'quick', track: 'D1', sha: 'x1', duration_s: 50, ok: true, wait_sec: 30 }),
  ];
  const flow = ES.flowStatistics(queue, ciRows, { from: now - 14 * 86_400_000, to: now });
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/statistics'))
            return {
              ok: true,
              status: 200,
              json: async () => ({ version: 's1', data: { ...S.statistics(queue, []), timeLogError: null, flow } }),
            };
          if (filePath.startsWith('/api/state'))
            return {
              ok: true,
              status: 200,
              json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
            };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('Statistics: the quality figures in the Flow box', () => {
    it('shows the new rows, the reviewer table and the hint next to the old first-pass row', async () => {
      (document.getElementById('show-statistics') as HTMLButtonElement).click();
      await flush();
      const section = document.querySelector('[aria-labelledby="flow-stat-title"]') as HTMLElement;
      expect(section).not.toBeNull();
      const tables = [...section.querySelectorAll('table')];
      expect(tables).toHaveLength(2);
      const rows = [...tables[0].querySelectorAll('tbody tr')].map((r) => r.textContent ?? '');
      expect(rows.some((r) => r.startsWith('First pass90 %'))).toBe(true);
      expect(rows.some((r) => r.startsWith('Right first time90 %9 of 10 merged'))).toBe(true);
      expect(rows.some((r) => r.startsWith('Post-merge defects per 10 merged0'))).toBe(true);
      expect(rows.some((r) => /^Inflow10owner 10; added\/done last 3 weeks 0\/0, 0\/0, 10\/10$/.test(r))).toBe(true);
      // CI-1: "Gates run twice", the merges that ran the gates again, with the sentence of what it means.
      const twice = rows.find((r) => r.startsWith('Gates run twice'));
      expect(twice).toBe(
        'Gates run twice1 of 2' +
          "1 of 2 merges ran the gates again on the merge commit (40 s in all); the skip rule reused the track's green run for 1. " +
          'Gate queue: 1 of 1 run waited for a slot, 30 s in all, longest 30 s. ' +
          flow.gatesTwice.meaning,
      );
      expect(SX.slimGateRow({ event: 'gate', sha: 'abc' }).sha).toBe('abc');
      // Since S2 the autonomy rows are their own card ("How much runs without you?"): no owner edit while the tasks
      // ran, one hour of work, D0's fix round corrected alone.
      const autonomy = document.querySelector('[aria-labelledby="autonomy-stat-title"]') as HTMLElement;
      const own = [...autonomy.querySelectorAll('tbody tr')].map((r) => r.textContent ?? '');
      expect(own.some((r) => r.startsWith('Owner interventions per 10 merged0'))).toBe(true);
      expect(own.some((r) => r.startsWith('Verified tasks per owner intervention' + 'no interventions10 merged'))).toBe(true);
      expect(own.some((r) => r.startsWith('Longest stretch without the owner1 h'))).toBe(true);
      expect(own.some((r) => r.startsWith('Corrected without the owner1 of 1fix rounds 1/1'))).toBe(true);
      // The reviewer table: a caption, column headers, one row per type.
      expect(tables[1].querySelector('caption')?.textContent).toBe('Reviewer hit rate: fix rounds attributed 1 of 1');
      expect([...tables[1].querySelectorAll('thead th')].map((t) => t.textContent)).toEqual([
        'Reviewer',
        'Runs',
        'With findings',
        'Led to a fix',
        'Dismissed',
      ]);
      const cells = [...tables[1].querySelectorAll('tbody tr')].map((r) =>
        [...r.children].map((c) => c.textContent),
      );
      expect(cells).toEqual([
        ['reviewer-docs', '10', '10', '0', '10'],
        ['reviewer', '10', '10', '1', '9'],
      ]);
      expect(section.textContent).toContain('Hint: reviewer-docs: 0 fixes in 10 runs.');
    });
  });
});
