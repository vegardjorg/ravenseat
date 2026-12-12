/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiPanel.test.ts: board UI tests in one jsdom window: the cards and the detail panel (layout, float, description,
// history, cross-review, edit, issue link, forecast).
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardCards', () => {
  // =============================================================
  // queueBoardCards.test.ts: the card anatomy and the badges (board step B4).
  //
  // What the tests prove:
  //   - the screen reader text on the card (the metadata and the footer that aria-describedby points to, including the
  //     hidden text) is word for word what it was before the visual change,
  //   - the class is plain text on the card (only D+ keeps a badge, with the heavy tone), the estimate is plain text,
  //   - "visual" is an eye icon with hidden text, not a purple badge, and "unlocks N" carries an arrow icon,
  //   - the project color is a dot in front of the project name, and the color stripe is only on cards in the Blocked
  //     column (the ones that need action),
  //   - every badge rule in board.css takes its surface and text from the tone tokens (tone-* / on-tone-*).
  // The whole board runs in jsdom with a small synthetic queue (no real data); board.css is read as text.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  const NOW = Date.now();
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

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

  /**
   * EX-1: ready, visual, unlocks EX-3. EX-2: ready D+. EX-3: waits on EX-1 (blocked in the queue).
   * EX-4: an open owner question, so it stands in the Blocked column.
   */
  function makeQueue() {
    return {
      created: ago(1000),
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', { labels: ['visual'], value: 9 }),
        task('EX-2', { class: 'D+', value: 7 }),
        task('EX-3', { depends_on: ['EX-1'] }),
        task('EX-4', { blocks: [{ code: 'owner-question', from: ago(30) }] }),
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
    const w = window as any;
    mountBoard({ state: () => state });
    await flush();
    // Blocked sections start closed and are built when they open.
    for (const d of document.querySelectorAll('details')) {
      (d as HTMLDetailsElement).open = true;
      d.dispatchEvent(new Event('toggle'));
    }
    await flush();
  }, 60_000);

  const card = (id: string, col: string) =>
    document.querySelector(`.summary[data-id="${id}"][data-col="${col}"]`) as HTMLElement;

  /** The text aria-describedby points to (the metadata and the footer), with the spaces folded. */
  function described(li: HTMLElement): string {
    const button = li.querySelector('.summary-button') as HTMLElement;
    return (button.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => (document.getElementById(id)?.textContent ?? '').trim())
      .join(' | ');
  }

  describe('the screen reader text on the card is unchanged', () => {
    it('metadata and footer read the same words as before B4', () => {
      expect(card('EX-1', 'queue')).not.toBeNull();
      expect(card('EX-4', 'blocked')).not.toBeNull();
      // Recorded from the board before the visual change; a change here changes what a screen reader says.
      expect(described(card('EX-1', 'queue'))).toBe(
        'EX-1exK30 minvisualunlocks 1Unlocks 1 task (30 min estimated) via the chain | Ready now',
      );
      // D+ carries the class factor in its estimate (30 min of content is 54 min of agent work).
      expect(described(card('EX-2', 'queue'))).toBe('EX-2exD+54 min | Ready now');
      expect(described(card('EX-3', 'queue'))).toBe('EX-3exK30 min | waiting on EX-1 (waiting)');
      expect(described(card('EX-4', 'blocked'))).toBe(
        'EX-4exK30 minBlocked by owner-question for 30 min. ravenseat unblock EX-4 closes it. | owner-question · 30 minin queue',
      );
    });

    it('the class keeps its spoken label, and the title is still the button', () => {
      const li = card('EX-2', 'queue');
      const cls = li.querySelector('[aria-label^="class"], [aria-label*="D+"]') as HTMLElement;
      expect(cls).not.toBeNull();
      expect(li.querySelector('button.summary-button')?.textContent).toBe('Task EX-2');
    });
  });

  describe('B4: the card anatomy', () => {
    it('the class is plain text, only D+ is a badge (the heavy tone)', () => {
      const k = card('EX-1', 'queue').querySelector('.summary-class') as HTMLElement;
      expect(k).not.toBeNull();
      expect(k.textContent).toBe('K');
      expect(k.classList.contains('badge')).toBe(false);
      const dplus = card('EX-2', 'queue').querySelector('.summary-class') as HTMLElement;
      expect(dplus.classList.contains('badge')).toBe(true);
      expect(dplus.classList.contains('class-dplus')).toBe(true);
    });

    it('the estimate is plain text, not a badge', () => {
      const e = card('EX-1', 'queue').querySelector('.summary-estimate') as HTMLElement;
      expect(e).not.toBeNull();
      expect(e.textContent).toBe('30 min');
      expect(e.classList.contains('badge')).toBe(false);
    });

    it('"visual" is an eye icon with hidden text, not a badge', () => {
      const li = card('EX-1', 'queue');
      expect(li.querySelector('.badge.visual')).toBeNull();
      const v = li.querySelector('.summary-visual') as HTMLElement;
      expect(v).not.toBeNull();
      expect(v.querySelector('svg.icon.eye[aria-hidden="true"]')).not.toBeNull();
      expect(v.querySelector('.hidden-for-eye')?.textContent).toBe('visual');
      expect(v.getAttribute('title')).toMatch(/visual check/);
    });

    it('"unlocks N" carries an arrow icon that the screen reader skips', () => {
      const b = card('EX-1', 'queue').querySelector('.badge.locks') as HTMLElement;
      expect(b.querySelector('svg.icon.unlocks[aria-hidden="true"]')).not.toBeNull();
      expect(b.textContent).toBe('unlocks 1');
    });

    it('the project color is a dot before the project name, the stripe only on cards in Blocked', () => {
      expect(css).toMatch(/\.summary-project::before\s*\{[^}]*background:\s*var\(--p/);
      // No stripe on the plain card: the ::before on .summary exists only for .summary.stuck.
      const stripes = [...css.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter((s) => /\.summary::before/.test(s));
      expect(stripes).toEqual([]);
      expect(css).toMatch(/\.summary\.stuck::before\s*\{[^}]*content:/);
      // The ready card has no primary frame any more; the badge says it.
      expect(css).not.toMatch(/(^|\n)\.summary\.ready\s*\{[^}]*border-color:\s*var\(--color-primary\)/);
    });
  });

  describe('B4: badges use the tone tokens', () => {
    /** Every top-level rule whose selector is about a badge, with its background and color. */
    function badgeRules() {
      const out: { sel: string; body: string }[] = [];
      for (const m of css.matchAll(/(^|\n)([^@{}\n][^{}]*)\{([^}]*)\}/g)) {
        const sel = m[2].trim();
        if (/\.badge\b/.test(sel) && !/\.summary\.marked/.test(sel)) out.push({ sel, body: m[3] });
      }
      return out;
    }

    it('every badge surface is a tone-* token and every badge text an on-tone-* token', () => {
      const rules = badgeRules();
      expect(rules.length).toBeGreaterThan(5);
      for (const { sel, body } of rules) {
        const bg = body.match(/(?:^|;|\s)background:\s*([^;]+);/);
        const color = body.match(/(?:^|;|\s)color:\s*([^;]+);/);
        if (bg) expect(`${sel}: ${bg[1].trim()}`).toMatch(/: var\(--color-tone-[a-z]+\)$/);
        if (color) expect(`${sel}: ${color[1].trim()}`).toMatch(/: var\(--color-on-tone-[a-z]+\)$/);
      }
    });

    it('the base badge is neutral and has no visible frame', () => {
      const base = badgeRules().find((r) => r.sel === '.badge')!;
      expect(base.body).toMatch(/background:\s*var\(--color-tone-neutral\)/);
      expect(base.body).toMatch(/border:\s*1px solid transparent/);
    });

    it('purple means only D+: no badge uses the tertiary or module-purple colors', () => {
      for (const { sel, body } of badgeRules()) expect(`${sel}{${body}}`).not.toMatch(/tertiary|module-purple/);
    });
  });
});

describe('queueBoardPanel', () => {
  // =============================================================
  // queueBoardPanel.test.ts: the detail panel for a ready card in "In queue" shows "Placement" and "Score" as
  // real dt/dd pairs, not "[object HTMLElement]" (placementFacts once gave a list of lists, and el() flattens one level).
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  /** Two ready tasks in one project, so both get a place ("space") in the queue. */
  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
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
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 8), task('EX-2', 3)],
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

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    const w = window as any;
    mountBoard({ state: () => state });
    await flush();
  }, 60_000);

  describe('the detail panel for a ready card', () => {
    it('shows Placement and Score as dt/dd pairs, with no "[object HTMLElement]"', async () => {
      const card = document.querySelector('.summary[data-id="EX-1"]') as HTMLElement;
      expect(card).not.toBeNull();
      (card.querySelector('.summary-button') as HTMLButtonElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      expect(panel.hidden).toBe(false);
      expect(panel.textContent).not.toContain('[object');
      const dl = panel.querySelector('dl.facts') as HTMLElement;
      const labels = [...dl.querySelectorAll(':scope > dt')].map((d) => d.textContent);
      expect(labels).toContain('Placement');
      expect(labels).toContain('Score');
      // Every dt is followed by its own dd, so the labels stay by their values.
      for (const dt of dl.querySelectorAll(':scope > dt'))
        expect(dt.nextElementSibling?.tagName).toBe('DD');
      const score = [...dl.querySelectorAll(':scope > dt')].find((d) => d.textContent === 'Score');
      expect(score?.nextElementSibling?.textContent).toMatch(/= value 8/);
    });
  });
});

describe('queueBoardPanelDescription', () => {
  // =============================================================
  // queueBoardPanelDescription.test.ts: the task's own description and sources in the detail panel (roadmap 2c4, and
  // the 0p2 B5 gap "the panel shows only the plan chip and source").
  //
  // What the tests prove:
  //   - a task with a `description` (from /api/task) shows it at the top, in the place of the derived mission summary,
  //     above the actions and the mission; without one the derived summary is shown as before;
  //   - the description is text, never markup: HTML and markdown in it are shown as written;
  //   - the task's own sources are listed in Details (path, anchor and role), between the plan entry and the source;
  //   - the Edit form has a description field that starts from the task's description, sends it only when changed,
  //     and sends "" to remove it.
  // The whole board runs in jsdom with a small synthetic queue (no real data); /api/task is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  /** What /api/task gives per task id, besides the mission. */
  const DETAILS: Record<string, { description: string | null; sources: object[] }> = {
    'EX-1': { description: 'Users see how long they kept a habit going.', sources: [] },
    'EX-2': { description: null, sources: [] },
    'EX-3': { description: '<img src=x onerror="window.hacked=1"> **not bold** `code`', sources: [] },
    'EX-4': {
      description: null,
      sources: [
        { path: 'docs/auth.md', anchor: '§ 2', role: 'spec' },
        { path: 'docs/notes.md', anchor: null, role: null },
      ],
    },
  };
  const MISSION = '## What and why\n\nThe derived summary from the mission.\n\n## Steps\n\n1. Do it.';

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number, extra: Record<string, unknown> = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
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
        task('EX-1', 9),
        task('EX-2', 8),
        task('EX-3', 7),
        task('EX-4', 6, { plan: 'PL-AUTH', source: 'review of EX-0, finding M1' }),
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
  const posts: { path: string; body: any }[] = [];
  const w = window as any;

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    mountBoard({
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath === '/api/task-edit') return { ok: true, log: 7 };
              const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
              if (task) {
                const id = decodeURIComponent(task[1]);
                return {
                  ok: true,
                  mission: { text: MISSION, path: null },
                  branch: { name: `queue/${id}`, exists: false },
                  ...DETAILS[id],
                };
              }
              return { ok: true };
            },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  async function open(id: string) {
    if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
    const b = document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
    expect(b, id).not.toBeNull();
    b.click();
    await flush();
    expect(panel().hidden).toBe(false);
  }
  /** The Details fact with this label: its dd, or null. */
  const fact = (label: string) => {
    const dt = [...panel().querySelectorAll('dl.facts > dt')].find((d) => d.textContent === label);
    return (dt?.nextElementSibling as HTMLElement | null) ?? null;
  };

  describe('the description in the panel', () => {
    it('is shown at the top, in the place of the derived summary, above the actions and the mission', async () => {
      await open('EX-1');
      const kids = [...panel().children];
      const top = panel().querySelector('.panel-summary') as HTMLElement;
      expect(top.textContent).toBe('Users see how long they kept a habit going.');
      expect(top.classList.contains('panel-description')).toBe(true);
      expect(panel().querySelectorAll('.panel-summary').length).toBe(1);
      expect(kids.indexOf(top)).toBeLessThan(kids.indexOf(panel().querySelector('.actions') as Element));
      expect(kids.indexOf(top)).toBeLessThan(kids.indexOf(panel().querySelector('section.mission') as Element));
      // The derived summary is not shown as well (it is still in the mission itself).
      expect(top.textContent).not.toContain('derived summary');
    });

    it('falls back to the derived mission summary without a description', async () => {
      await open('EX-2');
      const top = panel().querySelector('.panel-summary') as HTMLElement;
      expect(top.textContent).toBe('The derived summary from the mission.');
      expect(top.classList.contains('panel-description')).toBe(false);
    });

    it('is text, never markup: HTML and markdown are shown as written', async () => {
      w.hacked = 0;
      await open('EX-3');
      const top = panel().querySelector('.panel-summary') as HTMLElement;
      expect(top.textContent).toBe('<img src=x onerror="window.hacked=1"> **not bold** `code`');
      expect(top.querySelector('img, strong, code')).toBeNull();
      expect(w.hacked).toBe(0);
    });
  });

  describe('the task own sources in Details', () => {
    it('lists each source with its anchor and role, between the plan entry and the source', async () => {
      await open('EX-4');
      const dd = fact('Sources');
      expect(dd).not.toBeNull();
      const items = [...(dd as HTMLElement).querySelectorAll('li')].map((li) => li.textContent);
      expect(items).toEqual(['docs/auth.md§ 2spec', 'docs/notes.md']);
      expect((dd as HTMLElement).querySelector('code')?.textContent).toBe('docs/auth.md');
      const labels = [...panel().querySelectorAll('dl.facts > dt')].map((d) => d.textContent);
      expect(labels.indexOf('Plan entry')).toBeLessThan(labels.indexOf('Sources'));
      expect(labels.indexOf('Sources')).toBeLessThan(labels.indexOf('Source'));
      expect(fact('Source')?.textContent).toContain('review of EX-0, finding M1');
    });

    it('no Sources fact for a task without its own sources', async () => {
      await open('EX-1');
      expect(fact('Sources')).toBeNull();
    });
  });

  describe('the description in the Edit form', () => {
    const editButton = () =>
      [...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Edit') as HTMLButtonElement;
    const save = () => (panel().querySelector('.task-edit button[type="submit"]') as HTMLButtonElement).click();
    const edits = () => posts.filter((p) => p.path === '/api/task-edit').map((p) => p.body);

    it('starts from the description, is labelled, and is not sent when unchanged', async () => {
      posts.length = 0;
      await open('EX-1');
      editButton().click();
      await flush();
      const field = panel().querySelector('#edit-description') as HTMLTextAreaElement;
      expect(field).not.toBeNull();
      expect(field.value).toBe('Users see how long they kept a habit going.');
      expect(panel().querySelector('label[for="edit-description"]')?.textContent).toMatch(/Description/);
      save();
      await flush();
      expect(edits()).toEqual([{ type: 'edit', id: 'EX-1', form: { value: '9', content_min: '30', class: 'K' } }]);
    });

    it('sends a changed description, and "" to remove it', async () => {
      posts.length = 0;
      await open('EX-2');
      editButton().click();
      await flush();
      const field = panel().querySelector('#edit-description') as HTMLTextAreaElement;
      expect(field.value).toBe('');
      field.value = 'A new summary.';
      field.dispatchEvent(new Event('input'));
      save();
      await flush();
      await open('EX-1');
      editButton().click();
      await flush();
      const again = panel().querySelector('#edit-description') as HTMLTextAreaElement;
      again.value = '';
      again.dispatchEvent(new Event('input'));
      save();
      await flush();
      expect(edits()).toEqual([
        { type: 'edit', id: 'EX-2', form: { value: '8', content_min: '30', class: 'K', description: 'A new summary.' } },
        { type: 'edit', id: 'EX-1', form: { value: '9', content_min: '30', class: 'K', description: '' } },
      ]);
    });
  });
});

describe('queueBoardPanelFloat', () => {
  // =============================================================
  // queueBoardPanelFloat.test.ts: the side panel floats over the board instead of pushing it (QA-1c Q5).
  //
  // Before, from 1200 px the panel docked: the body got padding-right for it, so opening a task, Settings or the help
  // narrowed the work area and rewrapped it (the focus line pushed "Edit focus" to a new row, the dependency view's top
  // row rewrapped). Now board.panelMode picks how it sits on a wide screen: "float" (the default) lays it over the board
  // as an overlay and changes nothing in the work area's layout, "beside" keeps the docked panel for those who want it.
  //
  // What the tests prove:
  //   - float at 1440 px: body.panel-float, no body.panel-beside, no body padding, and the work area (the focus line, the
  //     board, the top) keeps its classes and styles, so nothing reflows; the CSS for float only places the panel itself
  //     and the messages, never the body, the top or the board; not modal (no aria-modal, no scrim, no inert, no trap),
  //   - float at 900 px: the modal sheet as before (scrim, aria-modal, inert board) and still no body padding,
  //   - a pointer click outside closes it, focus is not pulled away from what the click focused; a press that starts in
  //     the panel, a drag (the graph's pan), a keyboard activation and a click in a menu or dialog do not close it,
  //   - an edit form with unsaved changes, or a new-task form, keeps it open with a short hint; an unchanged one does not,
  //   - a click on another card swaps the content, Esc and X close it and focus goes back to the card,
  //   - beside restores the docked behavior (body.panel-beside, no outside-click close), and a change of the setting on
  //     the next poll applies to an open panel at once,
  //   - Settings, the help and the Dependencies view's task panel float and close the same way.
  // The whole board runs in jsdom with a small synthetic queue (no real data); the media query is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  function task(id: string, value: number) {
    return {
      id,
      title: `Task ${id}`,
      project: 'ex',
      domain: `ui-${id}`,
      class: 'K',
      value,
      content_min: 30,
      status: 'waiting',
      depends_on: id === 'EX-2' ? ['EX-1'] : [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
    };
  }
  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: ['EX-1', 'EX-2', 'EX-3'].map((id, i) => task(id, 9 - i)),
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
      // A focus, so the focus line (#focusLine) is drawn with its row and "Edit focus".
      focus: { from: iso, rest: 'fill', order: ['task:EX-1', 'task:EX-2'], drag_with_dependencies: true },
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  const w = window as any;
  /** The media query answer: `wide` makes the side panel's (min-width: 1200px) match. */
  let wide = true;
  const mediaListeners: Array<() => void> = [];
  /** The state the stubbed server answers with; a test changes panelMode and the version to send a new one. */
  let state: { version: string; data: any };
  /** The version counter for setMode. */
  let versionNr = 1;
  /**
   * Sends a new state with board.panelMode set to `mode`, as the server does on the next poll after the gear changed the
   * config, and lets the board fetch it (a window focus fetches at once, start.js).
   */
  async function setMode(mode: string) {
    if (state.data.panelMode === mode) return;
    versionNr += 1;
    state = { version: `v${versionNr}`, data: { ...state.data, panelMode: mode } };
    window.dispatchEvent(new Event('focus'));
    await flush();
  }

  beforeAll(async () => {
    state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false, panelMode: 'float' } };
    mountBoard({
      skip: ['matchMedia'],
      before() {
        // The flat view, so the first state lands on the cards (not Decisions).
        localStorage.setItem('queue-board-view', 'flat');
        w.matchMedia = (q: string) => ({
          get matches() {
            return wide && /min-width:\s*1200px/.test(q);
          },
          media: q,
          addEventListener(_: string, f: () => void) {
            mediaListeners.push(f);
          },
          removeEventListener() {},
          addListener(f: () => void) {
            mediaListeners.push(f);
          },
        });
        w.fetch = async (filePath: string) => ({
          // Settings answers with a server error, so the gear's panel draws its short error state (this file tests where the
          // panel sits, not the settings themselves; queueBoardSettingsTabs.test.ts has the full answer).
          ok: !filePath.startsWith('/api/settings'),
          status: filePath.startsWith('/api/settings') ? 500 : 200,
          json: async () => {
            if (filePath.startsWith('/api/settings')) return { ok: false, message: 'not in this test' };
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            const t = /^\/api\/task\?id=([^&]+)/.exec(filePath);
            if (t) {
              const id = decodeURIComponent(t[1]);
              return { ok: true, mission: { text: `Mission of ${id}.`, path: null }, description: '', branch: { name: `queue/${id}`, exists: false } };
            }
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  const backdrop = () => document.getElementById('panel-background') as HTMLElement;
  const title = () => document.getElementById('panel-title')?.textContent ?? null;
  const cardButton = (id: string) =>
    document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;

  /** A real pointer click: the press (pointerdown and mousedown) and the click, at one spot unless `to` moves it. */
  function pointerClick(target: Element, o: { at?: [number, number]; to?: [number, number]; pressOn?: Element } = {}) {
    const [x, y] = o.at ?? [10, 10];
    const [x2, y2] = o.to ?? [x, y];
    const press = o.pressOn ?? target;
    for (const type of ['pointerdown', 'mousedown'])
      press.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    for (const type of ['pointerup', 'mouseup'])
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x2, clientY: y2, button: 0 }));
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x2, clientY: y2, detail: 1, button: 0 }));
  }
  /** Opens a card as a mouse does (the button gets focus, then the press and the click). */
  async function openCard(id: string) {
    const b = cardButton(id);
    expect(b, id).not.toBeNull();
    b.focus();
    pointerClick(b);
    await flush();
  }
  function esc() {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }
  function closeIfOpen() {
    if (!panel().hidden) (panel().querySelector('.panel-header .button-icon') as HTMLButtonElement)?.click();
    if (!panel().hidden) esc();
  }
  /** A spot on the board outside every card: the board element itself. */
  const boardArea = () => document.getElementById('board') as HTMLElement;
  /**
   * The class list and inline style of the work area, to prove that opening the panel changes nothing there that could
   * move it. Left out: the body's own panel-* class (the one thing that places the panel) and chain-active on the board
   * (the highlight of the opened card's chain, colors only, as before).
   */
  const workArea = () =>
    ['#focusLine', '#board', 'header.top', 'body'].map((sel) => {
      const e = document.querySelector(sel) as HTMLElement;
      const classes = [...e.classList].filter((c) => !/^panel-/.test(c) && c !== 'chain-active').join(' ');
      return `${sel}|${classes}|${e.getAttribute('style') ?? ''}`;
    });

  beforeEach(async () => {
    closeIfOpen();
    wide = true;
    await setMode('float');
    if (document.getElementById('show-flat')?.getAttribute('aria-selected') !== 'true') {
      (document.getElementById('show-flat') as HTMLElement).click();
      await flush();
    }
  });

  describe('float at 1440 px: over the board, nothing in the work area changes', () => {
    it('sets body.panel-float, no panel-beside and no body padding; not modal', async () => {
      w.innerWidth = 1440;
      expect(document.getElementById('focusLine')?.querySelector('.focus-row')).not.toBeNull();
      const before = workArea();
      await openCard('EX-1');
      expect(panel().hidden).toBe(false);
      expect(document.body.classList.contains('panel-float')).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
      expect(document.body.style.paddingRight).toBe('');
      // The focus line, the board, the top and the body keep their classes and styles: nothing for a reflow.
      expect(workArea()).toEqual(before);
      expect(panel().hasAttribute('aria-modal')).toBe(false);
      expect(backdrop().hidden).toBe(true);
      for (const sel of ['#board', 'header.top', '#focusLine'])
        expect(document.querySelector(sel)?.hasAttribute('inert'), sel).toBe(false);
      // Focus went into the panel and stayed there through the redraw when the task's details arrived.
      expect(panel().contains(document.activeElement)).toBe(true);
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      (panel().querySelector('.button-icon') as HTMLElement).dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(false);
    });

    it('the float CSS places only the panel and the messages, never the body, the top or the board', () => {
      const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /panel-float/.test(m[1]));
      expect(rules.length).toBeGreaterThan(0);
      for (const [, sel, body] of rules) {
        for (const s of sel.split(',').map((x) => x.trim()).filter((x) => /panel-float/.test(x)))
          expect(s, s).toMatch(/^body\.panel-float \.(panel|toaster)$/);
        expect(body, sel).not.toMatch(/padding|margin/);
      }
      // The floating panel sits below the top, with the overlay elevation from the theme tokens.
      const p = /body\.panel-float \.panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(p).toMatch(/top:\s*var\(--top-height\)/);
      expect(p).toMatch(/width:\s*var\(--panel-side\)/);
      expect(p).toMatch(/box-shadow:\s*var\(--elevation-overlay\)/);
      expect(css).toMatch(/--elevation-overlay:/);
    });
  });

  describe('float at 900 px: the modal sheet as before', () => {
    it('is modal with the scrim and an inert board, and the body gets no padding', async () => {
      wide = false;
      w.innerWidth = 900;
      await openCard('EX-1');
      expect(panel().getAttribute('aria-modal')).toBe('true');
      expect(backdrop().hidden).toBe(false);
      expect(document.getElementById('board')?.hasAttribute('inert')).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(false);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
      expect(document.body.style.paddingRight).toBe('');
      // A click on the scrim closes it, as before.
      pointerClick(backdrop());
      expect(panel().hidden).toBe(true);
    });
  });

  describe('a click outside closes the floating panel', () => {
    it('closes on a pointer click on the board, and does not pull focus away from what the click focused', async () => {
      await openCard('EX-1');
      const search = document.querySelector('header.top button, header.top input') as HTMLElement;
      search.focus();
      pointerClick(boardArea());
      expect(panel().hidden).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(false);
      expect(document.activeElement).toBe(search);
    });

    it('puts focus back on the card when the click left focus nowhere', async () => {
      await openCard('EX-2');
      (document.activeElement as HTMLElement)?.blur();
      pointerClick(boardArea());
      expect(panel().hidden).toBe(true);
      expect(document.activeElement).toBe(cardButton('EX-2'));
    });

    it('stays open for a press that starts in the panel, a drag, and a keyboard activation outside', async () => {
      await openCard('EX-1');
      // A text selection that starts in the panel and ends outside it.
      pointerClick(boardArea(), { pressOn: panel().querySelector('h2') as Element });
      expect(panel().hidden).toBe(false);
      // A drag (the graph's pan, a lane drag): the pointer moved between the press and the click.
      pointerClick(boardArea(), { at: [10, 10], to: [80, 10] });
      expect(panel().hidden).toBe(false);
      // Enter or Space on a control outside fires a click without a press: the keyboard keeps the panel (Esc closes it).
      boardArea().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
      expect(panel().hidden).toBe(false);
    });

    it('does not count a click in a menu or a dialog opened from the panel, or on a control that went away', async () => {
      await openCard('EX-1');
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = document.createElement('button');
      item.setAttribute('role', 'menuitem');
      menu.append(item);
      document.body.append(menu);
      pointerClick(item);
      expect(panel().hidden).toBe(false);
      menu.remove();
      // A dialog over the board (the guard's confirm, the focus picker): role dialog or alertdialog.
      const guard = document.getElementById('guard-background') as HTMLElement;
      guard.hidden = false;
      pointerClick(document.getElementById('guard') as HTMLElement);
      expect(panel().hidden).toBe(false);
      guard.hidden = true;
      // A menu item that removes itself on click (the menu closes before the click reaches the document).
      const gone = document.createElement('button');
      gone.addEventListener('click', () => gone.remove());
      document.body.append(gone);
      pointerClick(gone);
      expect(panel().hidden).toBe(false);
    });

    it('a click on another card swaps the content instead of closing; the same card keeps it open', async () => {
      await openCard('EX-1');
      await openCard('EX-2');
      expect(panel().hidden).toBe(false);
      expect(title()).toBe('Task EX-2');
      await openCard('EX-2');
      expect(panel().hidden).toBe(false);
      expect(title()).toBe('Task EX-2');
    });
  });

  describe('unsaved forms keep the panel open', () => {
    it('an Edit form with a changed field stays open with a short hint; an unchanged one closes', async () => {
      await openCard('EX-1');
      const edit = [...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Edit') as HTMLElement;
      edit.click();
      await flush();
      // Unchanged: an outside click closes it like any panel.
      pointerClick(boardArea());
      expect(panel().hidden).toBe(true);
      await openCard('EX-1');
      ([...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Edit') as HTMLElement).click();
      await flush();
      const value = panel().querySelector('#edit-value') as HTMLInputElement;
      value.value = '3';
      value.dispatchEvent(new Event('input', { bubbles: true }));
      pointerClick(boardArea());
      expect(panel().hidden).toBe(false);
      expect(document.getElementById('message')?.textContent).toMatch(/unsaved/i);
      // X still closes it (the owner's explicit choice), and so does Esc once the form is closed.
      (panel().querySelector('.panel-header .button-icon') as HTMLButtonElement).click();
      expect(panel().hidden).toBe(true);
    });

    it('a typed reason in the Cancel form keeps it open too', async () => {
      await openCard('EX-3');
      ([...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Cancel task') as HTMLElement).click();
      await flush();
      const reason = panel().querySelector('#cancel-reason') as HTMLInputElement;
      reason.value = 'not needed';
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      pointerClick(boardArea());
      expect(panel().hidden).toBe(false);
    });

    it('a new-task form (form[data-new-task]) keeps it open whatever it holds, also on the narrow scrim', async () => {
      await openCard('EX-1');
      const form = document.createElement('form');
      form.setAttribute('data-new-task', '');
      panel().append(form);
      pointerClick(boardArea());
      expect(panel().hidden).toBe(false);
      wide = false;
      for (const f of mediaListeners) f();
      expect(backdrop().hidden).toBe(false);
      pointerClick(backdrop());
      expect(panel().hidden).toBe(false);
      form.remove();
      pointerClick(backdrop());
      expect(panel().hidden).toBe(true);
    });
  });

  describe('Esc and X', () => {
    it('Esc closes the floating panel and focus goes back to the card', async () => {
      await openCard('EX-2');
      esc();
      expect(panel().hidden).toBe(true);
      expect(document.activeElement).toBe(cardButton('EX-2'));
    });

    it('X closes it and focus goes back to the card', async () => {
      await openCard('EX-1');
      (panel().querySelector('.panel-header .button-icon') as HTMLButtonElement).click();
      expect(panel().hidden).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(false);
      expect(document.activeElement).toBe(cardButton('EX-1'));
    });
  });

  describe('beside: the docked panel from before', () => {
    it('makes room (body.panel-beside), is not modal, and an outside click does not close it', async () => {
      await setMode('beside');
      await openCard('EX-1');
      expect(document.body.classList.contains('panel-beside')).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(false);
      expect(panel().hasAttribute('aria-modal')).toBe(false);
      expect(backdrop().hidden).toBe(true);
      pointerClick(boardArea());
      expect(panel().hidden).toBe(false);
      esc();
      expect(panel().hidden).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
    });

    it('keeps the docked CSS: the body padding and the full-width top', () => {
      expect(/body\.panel-beside\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/padding-right:\s*var\(--panel-side\)/);
      expect(/body\.panel-beside \.top\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/margin-right/);
    });

    it('a new setting on the next poll applies to the open panel at once', async () => {
      await openCard('EX-1');
      expect(document.body.classList.contains('panel-float')).toBe(true);
      await setMode('beside');
      expect(panel().hidden).toBe(false);
      expect(document.body.classList.contains('panel-beside')).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(false);
      await setMode('float');
      expect(document.body.classList.contains('panel-float')).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
    });

    it('an unknown value falls back to float', async () => {
      await setMode('sideways');
      await openCard('EX-1');
      expect(document.body.classList.contains('panel-float')).toBe(true);
    });
  });

  describe('Settings, the help and the Dependencies view float and close the same way', () => {
    it('Settings floats, closes on an outside click, and the gear still toggles it', async () => {
      const gear = document.getElementById('settings') as HTMLElement;
      pointerClick(gear);
      await flush();
      expect(panel().hidden).toBe(false);
      expect(gear.getAttribute('aria-expanded')).toBe('true');
      expect(document.body.classList.contains('panel-float')).toBe(true);
      expect(document.body.style.paddingRight).toBe('');
      pointerClick(boardArea());
      expect(panel().hidden).toBe(true);
      // The gear: open, and a second click closes (no double handling by the outside click).
      pointerClick(gear);
      await flush();
      expect(panel().hidden).toBe(false);
      pointerClick(gear);
      await flush();
      expect(panel().hidden).toBe(true);
    });

    it('the help floats and closes on an outside click', async () => {
      // A room's "?" opens the help at its section (menus.js roomHelp).
      const help = document.querySelector('.room-help') as HTMLElement;
      expect(help).not.toBeNull();
      help.focus();
      pointerClick(help);
      await flush();
      expect(panel().hidden).toBe(false);
      expect(title()).toBe('How to use the board');
      expect(document.body.classList.contains('panel-float')).toBe(true);
      expect(document.body.classList.contains('panel-float')).toBe(true);
      pointerClick(boardArea());
      expect(panel().hidden).toBe(true);
    });

    it('a task opened from the Dependencies view floats, swaps on another node and closes on an outside click', async () => {
      (document.getElementById('show-graph') as HTMLElement).click();
      await flush();
      const node = (id: string) => document.querySelector(`.graph-svg .node[data-id="${id}"]`) as Element;
      expect(node('EX-1')).not.toBeNull();
      pointerClick(node('EX-1'));
      await flush();
      expect(title()).toBe('Task EX-1');
      expect(document.body.classList.contains('panel-float')).toBe(true);
      pointerClick(node('EX-2'));
      await flush();
      expect(title()).toBe('Task EX-2');
      pointerClick(document.querySelector('.graph-surface') as Element);
      expect(panel().hidden).toBe(true);
    });
  });
});

describe('queueBoardPanelHistory', () => {
  // =============================================================
  // queueBoardPanelHistory.test.ts: the card's History in the detail panel (roadmap 0ø J5, board/panel.js).
  //
  // Locks: a collapsed "History" section after Details, with the step count in its summary; open, an ordered list with
  // one item per step (a <time> with the ISO time, the text, the gap since the step before), a failure marked in words
  // for a screen reader and by a class (never by colour alone); the text is text, never markup; a history that could
  // not be built and an empty one each say so; the open state is remembered like Details.
  // The whole board runs in jsdom with a small synthetic queue (no real data); /api/task is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const H = 3_600_000;
  const T0 = Date.parse('2026-11-21T20:00:00.000Z');
  const iso = (h: number) => new Date(T0 + h * H).toISOString();

  /** What /api/task gives as `history` per task id. */
  const HISTORY: Record<string, unknown> = {
    'EX-1': {
      id: 'EX-1',
      open: true,
      span_ms: 3 * H,
      steps: [
        { time: iso(0), kind: 'added', text: 'Added by you', fail: false, gap_ms: null },
        { time: iso(1), kind: 'gate-red', text: 'Track gate red: <b>npm test</b>', fail: true, gap_ms: 1 * H },
        { time: iso(3), kind: 'gate-green', text: 'Track gate green', fail: false, gap_ms: 2 * H },
      ],
    },
    'EX-2': null,
    'EX-3': { id: 'EX-3', open: true, span_ms: null, steps: [] },
  };

  function makeQueue() {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
      content_min: 30,
      status: 'waiting',
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: at,
    });
    return {
      created: at,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 9), task('EX-2', 8), task('EX-3', 7)],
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

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    mountBoard({
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
            if (task) {
              const id = decodeURIComponent(task[1]);
              return { ok: true, mission: { text: '', path: null }, branch: null, description: null, sources: [], history: HISTORY[id] };
            }
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  async function open(id: string) {
    if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
    const b = document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
    expect(b, id).not.toBeNull();
    b.click();
    await flush();
    expect(panel().hidden).toBe(false);
  }
  const history = () => panel().querySelector('details.panel-history') as HTMLDetailsElement | null;

  describe('the History section in the panel', () => {
    it('is a collapsed section after Details, with the step count in its summary', async () => {
      await open('EX-1');
      const h = history();
      expect(h).not.toBeNull();
      expect(h!.open).toBe(false);
      expect(h!.querySelector('summary')?.textContent).toContain('History');
      expect(h!.querySelector('summary')?.textContent).toContain('3 steps');
      const kids = [...panel().children];
      expect(kids.indexOf(h!)).toBeGreaterThan(kids.indexOf(panel().querySelector('details.panel-details:not(.panel-history)') as Element));
    });

    it('lists the steps in order with the time, the text and the gap, a failure marked in words', async () => {
      await open('EX-1');
      const items = [...history()!.querySelectorAll('ol > li')];
      expect(items).toHaveLength(3);
      expect(items[0].querySelector('time')?.getAttribute('datetime')).toBe(iso(0));
      expect(items[1].classList.contains('history-fail')).toBe(true);
      expect(items[1].textContent).toContain('Failed');
      expect(items[1].textContent).toContain('+1 h');
      expect(items[2].textContent).toContain('+2 h');
      expect(items[0].classList.contains('history-fail')).toBe(false);
    });

    it('shows the text as text, never markup', async () => {
      await open('EX-1');
      const li = history()!.querySelectorAll('ol > li')[1];
      expect(li.querySelector('b')).toBeNull();
      expect(li.textContent).toContain('<b>npm test</b>');
    });

    it('says so when the history could not be built, and when nothing is recorded yet', async () => {
      await open('EX-2');
      expect(history()!.textContent).toContain('could not be read');
      await open('EX-3');
      expect(history()!.textContent).toContain('Nothing recorded yet');
    });

    it('remembers the open state like Details', async () => {
      await open('EX-1');
      const h = history()!;
      h.open = true;
      h.dispatchEvent(new Event('toggle'));
      await open('EX-3');
      expect(history()!.open).toBe(true);
      history()!.open = false;
      history()!.dispatchEvent(new Event('toggle'));
    });
  });
});

describe('queueBoardPanelLayout', () => {
  // =============================================================
  // queueBoardPanelLayout.test.ts: the task panel reads top down (board step B14) and is not modal on a wide screen
  // (UX review finding P1).
  //
  // What the tests prove:
  //   - B14 order: title, a short "what the task is about", the actions, the full mission, and the technical facts last
  //     in a collapsible "Details" that is closed by default and remembered per viewer (and works without storage),
  //   - the summary rule: the first paragraph of a "What and why" (or Why, Goal, Purpose, Background, Summary, and the
  //     Norwegian "Hva og hvorfor") section, else the first prose paragraph that is not generated boilerplate (the
  //     =====ID===== marker, TITLE: and BRANCH: lines, headings, "**Ownership in the queue:**" blocks, code and tables),
  //     else the first list item; clipped at a word boundary,
  //   - the screen reader names stay: the dialog is labelled by the title, Close, Actions and The mission,
  //   - from 1200 px the panel is not modal (no aria-modal, no backdrop, no focus trap, the board is not inert and stays
  //     clickable, a click on another card swaps the content); below 1200 px it is modal as before; Esc closes it in
  //     both and focus goes back to the card,
  //   - the selection menu (B23) does not open under the side panel.
  // The whole board runs in jsdom with a small synthetic queue (no real data); the media query is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The mission texts, per task id. */
  const LONG = 'word '.repeat(200).trim();
  const MISSIONS: Record<string, string> = {
    // With a "What and why" heading: the paragraph under it, not the ownership block or the title line before it.
    'EX-1': [
      '## TRACK EX-1 (Streak calendar) class K, estimate 90 min',
      '',
      '**Ownership in the queue:** files src/ui/streak/*; DB none. Do not touch what other tasks own.',
      '',
      '## What and why',
      '',
      'Users cannot see how long they kept a habit going.',
      'Add a month calendar under the habit card.',
      '',
      'A second paragraph that is not the summary.',
      '',
      '## Steps',
      '',
      '1. Add a `StreakCalendar` component.',
      '2. Mark done days.',
    ].join('\n'),
    // No headings: the first paragraph.
    'EX-2': 'Customers must be able to upgrade from the app.\n\nThe server creates the checkout session.',
    // A generated mission from another project: marker, metadata lines, headings and a bold block before the prose.
    'EX-3': [
      '=====EX-3=====',
      'TITLE: TRACK EX-3 (same weekly limit)',
      'BLOCK: 3480-3489',
      'BRANCH: queue/EX-3',
      '',
      '## TRACK EX-3 (same weekly limit; class D, estimate 26 min)',
      '',
      '**Ownership in the queue:** files none; DB min_percent. Do not touch what other tasks own.',
      '',
      "**The owner's answer to what the task waited on** (binding):",
      '- Q-1: yes.',
      '',
      '# EX-3: the minimum uses the same weekly limit as the classification (D, about 25 min)',
      '',
      'Found in the review of EX-2. The minimum uses the weekly limit without the regime.',
    ].join('\n'),
    // A bold label that names the summary.
    'EX-4': '**Goal:** Lock the account after ten failed sign-ins.\n\n**Ownership in the queue:** files none.',
    // Only a list: its first item.
    'EX-5': '- Compress the sync payloads with gzip.\n- Measure the size before and after.',
    // Nothing: no summary.
    'EX-6': '',
    // A very long first paragraph: clipped at a word boundary.
    'EX-7': LONG,
    // The Norwegian heading.
    'EX-8': '# Tittel\n\n**Eierskap i køen:** filer ingen.\n\n## Hva og hvorfor\n\nBrukerne ser ikke rekken sin.',
  };

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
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
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: Object.keys(MISSIONS).map((id, i) => task(id, 9 - i)),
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
  /** The media query answer: `wide` makes the side panel's (min-width: 1200px) match. */
  let wide = false;
  const mediaListeners: Array<() => void> = [];
  /** When true, every localStorage call throws (blocked storage). */
  let storageBlocked = false;

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    mountBoard({
      skip: ['matchMedia'],
      before() {
        // Blocked storage throws on every call, as in a strict private window.
        const ls = Storage.prototype;
        for (const m of ['getItem', 'setItem', 'removeItem'] as const) {
          const plain = ls[m];
          (ls as any)[m] = function (this: Storage, ...a: unknown[]) {
            if (storageBlocked && this === localStorage) throw new Error('blocked');
            return (plain as any).apply(this, a);
          };
        }
        w.matchMedia = (q: string) => ({
          get matches() {
            return wide && /min-width:\s*1200px/.test(q);
          },
          media: q,
          addEventListener(_: string, f: () => void) {
            mediaListeners.push(f);
          },
          removeEventListener() {},
          addListener(f: () => void) {
            mediaListeners.push(f);
          },
        });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
            if (task) {
              const id = decodeURIComponent(task[1]);
              return { ok: true, mission: { text: MISSIONS[id] ?? '', path: null }, branch: { name: `queue/${id}`, exists: false } };
            }
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  const backdrop = () => document.getElementById('panel-background') as HTMLElement;
  const cardButton = (id: string) =>
    document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
  const details = () => panel().querySelector('details.panel-details') as HTMLDetailsElement;
  const summaryText = () => panel().querySelector('.panel-summary')?.textContent ?? null;

  /** Clicks a card's title as a mouse does (the button gets focus first). */
  async function openCard(id: string) {
    const b = cardButton(id);
    expect(b).not.toBeNull();
    b.focus();
    b.click();
    await flush();
  }
  function esc() {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }
  function closeIfOpen() {
    if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
  }

  beforeEach(() => {
    closeIfOpen();
    wide = false;
    storageBlocked = false;
    localStorage.removeItem('queue-board-panel-details');
  });

  describe('B14: the panel reads top down', () => {
    it('shows the title, the summary, the actions, the mission and the Details last', async () => {
      await openCard('EX-1');
      const kids = [...panel().children];
      const at = (sel: string) => kids.findIndex((k) => k.matches(sel));
      const order = ['.panel-header', '.panel-summary', '.actions', 'section.mission', 'details.panel-details'].map(at);
      expect(order.every((i) => i >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      // Details comes last but for History (J5), and the facts (Status, Branch, Owner files ...) live inside it, not above
      // the actions.
      expect(kids[kids.length - 2]).toBe(details());
      expect(kids[kids.length - 1].matches('details.panel-history')).toBe(true);
      const dl = details().querySelector('dl.facts') as HTMLElement;
      const labels = [...dl.querySelectorAll(':scope > dt')].map((d) => d.textContent);
      expect(labels).toEqual(expect.arrayContaining(['Status', 'Project', 'Class', 'Owner files', 'Branch']));
      expect(panel().querySelectorAll('dl.facts').length).toBe(1);
      expect(details().querySelector('summary')?.textContent).toMatch(/^Details/);
    });

    it('keeps the screen reader names: the title labels the dialog, Close, Actions and The mission', async () => {
      await openCard('EX-1');
      expect(panel().getAttribute('role')).toBe('dialog');
      expect(panel().getAttribute('aria-labelledby')).toBe('panel-title');
      expect(document.getElementById('panel-title')?.textContent).toBe('Task EX-1');
      expect(panel().querySelector('.button-icon')?.getAttribute('aria-label')).toBe('Close');
      expect(panel().querySelector('.actions')?.getAttribute('aria-label')).toBe('Actions');
      expect(panel().querySelector('section.mission')?.getAttribute('aria-label')).toBe('The mission');
    });
  });

  describe('B14: the summary rule', () => {
    it('takes the first paragraph of the "What and why" section', async () => {
      await openCard('EX-1');
      expect(summaryText()).toBe('Users cannot see how long they kept a habit going. Add a month calendar under the habit card.');
    });

    it('takes the first paragraph of a mission without headings', async () => {
      await openCard('EX-2');
      expect(summaryText()).toBe('Customers must be able to upgrade from the app.');
    });

    it('skips the generated marker, metadata lines, headings and bold blocks', async () => {
      await openCard('EX-3');
      expect(summaryText()).toBe('Found in the review of EX-2. The minimum uses the weekly limit without the regime.');
    });

    it('takes the text of a bold Goal label', async () => {
      await openCard('EX-4');
      expect(summaryText()).toBe('Lock the account after ten failed sign-ins.');
    });

    it('falls back to the first list item', async () => {
      await openCard('EX-5');
      expect(summaryText()).toBe('Compress the sync payloads with gzip.');
    });

    it('shows no summary for an empty mission', async () => {
      await openCard('EX-6');
      expect(panel().querySelector('.panel-summary')).toBeNull();
    });

    it('clips a long paragraph at a word boundary', async () => {
      await openCard('EX-7');
      const s = summaryText() as string;
      expect(s.length).toBeLessThanOrEqual(321);
      expect(s.endsWith('…')).toBe(true);
      expect(s.slice(0, -1)).toMatch(/(^| )word$/);
    });

    it('knows the Norwegian heading', async () => {
      await openCard('EX-8');
      expect(summaryText()).toBe('Brukerne ser ikke rekken sin.');
    });
  });

  describe('B14: Details', () => {
    it('is closed by default, and the choice is remembered per viewer', async () => {
      await openCard('EX-1');
      expect(details().open).toBe(false);
      details().open = true;
      details().dispatchEvent(new Event('toggle'));
      expect(localStorage.getItem('queue-board-panel-details')).toBe('open');
      closeIfOpen();
      await openCard('EX-2');
      expect(details().open).toBe(true);
      details().open = false;
      details().dispatchEvent(new Event('toggle'));
      expect(localStorage.getItem('queue-board-panel-details')).toBe('closed');
      closeIfOpen();
      await openCard('EX-1');
      expect(details().open).toBe(false);
    });

    it('works when storage is blocked: closed by default, and the choice holds for the visit', async () => {
      storageBlocked = true;
      await openCard('EX-1');
      expect(details()).not.toBeNull();
      details().open = true;
      expect(() => details().dispatchEvent(new Event('toggle'))).not.toThrow();
      closeIfOpen();
      await openCard('EX-2');
      expect(details().open).toBe(true);
      details().open = false;
      details().dispatchEvent(new Event('toggle'));
    });

    it('has a quiet style on the summary row, with tokens only', () => {
      const rule = /\.panel-details\s*>\s*summary\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(rule).toMatch(/cursor:\s*pointer/);
      expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });

  describe('P1: modal below 1200 px', () => {
    it('is a modal dialog with a backdrop, an inert board and a focus trap', async () => {
      await openCard('EX-1');
      expect(panel().getAttribute('aria-modal')).toBe('true');
      expect(backdrop().hidden).toBe(false);
      expect(document.getElementById('board')?.hasAttribute('inert')).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      (panel().querySelector('.button-icon') as HTMLElement).dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(true);
    });

    it('closes on Esc and puts focus back on the card', async () => {
      await openCard('EX-2');
      esc();
      expect(panel().hidden).toBe(true);
      expect(document.activeElement).toBe(cardButton('EX-2'));
    });
  });

  describe('P1: beside the board from 1200 px', () => {
    // QA-1c Q5: from 1200 px the panel now floats over the board by default (board.panelMode float, body.panel-float);
    // the docked panel (body.panel-beside) is the beside mode, tested in queueBoardPanelFloat.test.ts. Not modal in both.
    it('is not modal: no aria-modal, no backdrop, no inert board, no focus trap', async () => {
      wide = true;
      await openCard('EX-1');
      expect(panel().hidden).toBe(false);
      expect(panel().hasAttribute('aria-modal')).toBe(false);
      expect(backdrop().hidden).toBe(true);
      for (const sel of ['#board', 'header.top']) expect(document.querySelector(sel)?.hasAttribute('inert')).toBe(false);
      expect(document.body.classList.contains('panel-float')).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
      // Focus went to the panel.
      expect(panel().contains(document.activeElement)).toBe(true);
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      (panel().querySelector('.button-icon') as HTMLElement).dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(false);
    });

    it('swaps the content on a click on another card, and Esc puts focus back on that card', async () => {
      wide = true;
      await openCard('EX-1');
      await openCard('EX-2');
      expect(panel().hidden).toBe(false);
      expect(document.getElementById('panel-title')?.textContent).toBe('Task EX-2');
      expect(panel().contains(document.activeElement)).toBe(true);
      esc();
      expect(panel().hidden).toBe(true);
      expect(document.body.classList.contains('panel-beside')).toBe(false);
      expect(document.activeElement).toBe(cardButton('EX-2'));
    });

    it('follows the width: crossing 1200 px while open switches between modal and beside', async () => {
      wide = true;
      await openCard('EX-1');
      wide = false;
      for (const f of mediaListeners) f();
      expect(panel().getAttribute('aria-modal')).toBe('true');
      expect(backdrop().hidden).toBe(false);
      expect(document.getElementById('board')?.hasAttribute('inert')).toBe(true);
      wide = true;
      for (const f of mediaListeners) f();
      expect(panel().hasAttribute('aria-modal')).toBe(false);
      expect(backdrop().hidden).toBe(true);
      expect(document.getElementById('board')?.hasAttribute('inert')).toBe(false);
    });

    it('makes room: the board gets the panel width as padding, and the panel has no scrim', () => {
      const rule = /body\.panel-beside\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(rule).toMatch(/padding-right:\s*var\(--panel-side\)/);
      expect(css).toMatch(/@media\s*\(min-width:\s*1200px\)/);
    });

    it('keeps the selection menu out from under the side panel', async () => {
      wide = true;
      await openCard('EX-1');
      w.innerWidth = 1440;
      w.innerHeight = 900;
      const rect = (left: number, top: number, width: number, height: number) => ({
        left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {},
      });
      (panel() as any).getBoundingClientRect = () => rect(900, 0, 540, 900);
      const line = document.getElementById('optionLine') as HTMLElement;
      (line as any).getBoundingClientRect = () => rect(0, 0, 240, 300);
      const card = document.querySelector('.summary[data-id="EX-2"][data-markable]') as HTMLElement;
      const box = card.querySelector('.mark-box') as HTMLElement;
      (box as any).getBoundingClientRect = () => rect(800, 200, 24, 36);
      const input = box.querySelector('input') as HTMLInputElement;
      input.click();
      await flush();
      expect(line.classList.contains('as-menu')).toBe(true);
      const left = parseFloat(line.style.left);
      // Right of the box would end at 1068, under the panel (starts at 900): it flips to the left of the box.
      expect(left + 240).toBeLessThanOrEqual(800);
      input.click();
      await flush();
    });
  });
});

describe('queueBoardPanelXreview', () => {
  // =============================================================
  // queueBoardPanelXreview.test.ts: "Reviews run by hand" in the detail panel (XR-1 board view, board/panel.js).
  //
  // Locks: a read-only block, shown only when /api/task gives the task's xreview runs (packs or imports); the packs with
  // date and short sha, the imports with source, date and the H/M/L count, the verdict per finding ("open" without one),
  // and the judge command as text to copy. No button in the block writes anything. Text is text, never markup.
  // The whole board runs in jsdom with a small synthetic queue (no real data); /api/task is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

  /** What /api/task gives as `xreview` per task id (lib/xreview.js runs, one task). */
  const XREVIEW: Record<string, unknown> = {
    'EX-1': {
      task: 'EX-1',
      packs: [{ time: '2026-11-30T10:00:00.000Z', sha: SHA, file: 'x.md' }],
      imports: [
        { time: '2026-11-30T12:00:00.000Z', sha: SHA, source: 'second-look', count: 2, severity: { H: 1, M: 0, L: 1 }, ids: ['F-0007', 'F-0008'] },
      ],
      findings: [
        { id: 'F-0007', severity: 'H', file: 'src/a.ts', line: 4, excerpt: 'The <b>lock</b> is never released.', verdict: 'accepted' },
        { id: 'F-0008', severity: 'L', file: 'src/b.ts', line: null, excerpt: 'A name could be clearer.', verdict: null },
      ],
    },
    'EX-2': null,
  };

  function makeQueue() {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
      content_min: 30,
      status: 'waiting',
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: at,
    });
    return {
      created: at,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 9), task('EX-2', 8)],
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

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    mountBoard({
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
            if (task) {
              const id = decodeURIComponent(task[1]);
              return { ok: true, mission: { text: '', path: null }, branch: null, description: null, sources: [], history: null, xreview: XREVIEW[id] };
            }
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  async function open(id: string) {
    if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
    const b = document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
    expect(b, id).not.toBeNull();
    b.click();
    await flush();
    expect(panel().hidden).toBe(false);
  }
  const block = () => panel().querySelector('.panel-xreview') as HTMLElement | null;

  describe('Reviews run by hand in the panel', () => {
    it('shows the packs with date and short sha, and the imports with source, date and H/M/L', async () => {
      await open('EX-1');
      const b = block();
      expect(b).not.toBeNull();
      expect(b!.textContent).toContain('Reviews run by hand');
      const text = b!.textContent ?? '';
      expect(text).toContain(SHA.slice(0, 12));
      expect(text).not.toContain(SHA);
      expect(text).toContain('second-look');
      expect(text).toContain('H 1, M 0, L 1');
      expect(b!.querySelectorAll('time').length).toBeGreaterThanOrEqual(2);
    });

    it('gives the verdict per finding, open without one, and the text as text', async () => {
      await open('EX-1');
      const items = [...block()!.querySelectorAll('.xreview-finding')];
      expect(items).toHaveLength(2);
      expect(items[0].textContent).toContain('F-0007');
      expect(items[0].textContent).toContain('accepted');
      expect(items[0].textContent).toContain('src/a.ts:4');
      expect(items[0].querySelector('b')).toBeNull();
      expect(items[0].textContent).toContain('<b>lock</b>');
      expect(items[1].textContent).toContain('open');
    });

    it('has the judge command to copy and no write button', async () => {
      await open('EX-1');
      const code = [...block()!.querySelectorAll('code')].map((c) => c.textContent);
      expect(code.some((c) => /xreview judge <F-id> accepted\|false-positive\|duplicate/.test(c ?? ''))).toBe(true);
      expect(block()!.querySelectorAll('button')).toHaveLength(0);
    });

    it('is hidden when the task has no runs', async () => {
      await open('EX-2');
      expect(block()).toBeNull();
    });
  });
});

describe('queueBoardTaskEdit', () => {
  // =============================================================
  // queueBoardTaskEdit.test.ts: the detail panel shows "Edit" and "Cancel task" for a waiting task, "Edit" and
  // "Decline" for a proposal, and for a running or review task no cancel button but the CLI command (instead of
  // "No actions for this status"). The confirm step sends POST /api/task-edit only after "Yes". The whole board runs in
  // jsdom with a small synthetic queue (no real data); the server side is tested in queueTaskEdit.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value: 6,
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
      ...extra,
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', 'waiting'),
        task('EX-2', 'proposed', { added_by: 'EX-9' }),
        task('EX-3', 'running', { branch: 'queue/EX-3', started: iso }),
        task('EX-4', 'review', { branch: 'queue/EX-4', started: iso, delivered: iso }),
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
  const posts: { path: string; body: any }[] = [];

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    const w = window as any;
    mountBoard({
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath === '/api/task-edit'
                  ? { ok: true, log: 7 }
                  : {},
          };
        };
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  async function open(id: string) {
    // "Proposed" is a closed fold by default: open it (its cards are built when it opens).
    for (const b of document.querySelectorAll('.section .fold-button[aria-expanded="false"]') as NodeListOf<HTMLButtonElement>)
      b.click();
    await flush();
    const card = document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement;
    expect(card, id).not.toBeNull();
    (card.querySelector('.summary-button') as HTMLButtonElement).click();
    await flush();
    expect(panel().hidden).toBe(false);
  }
  const buttons = () =>
    [...panel().querySelectorAll('.actions button')].map((b) => (b.textContent ?? '').trim());

  describe('cancel, decline and edit in the detail panel', () => {
    it('a waiting task has Edit and Cancel task; a proposal has Edit and Decline', async () => {
      await open('EX-1');
      expect(buttons()).toEqual(expect.arrayContaining(['Edit', 'Cancel task']));
      expect(buttons()).not.toContain('Decline');
      await open('EX-2');
      expect(buttons()).toEqual(expect.arrayContaining(['Edit', 'Decline']));
      expect(buttons()).not.toContain('Cancel task');
    });

    it('running and review tasks get the CLI hint, no cancel or edit, and never "No actions for this status"', async () => {
      for (const id of ['EX-3', 'EX-4']) {
        await open(id);
        const actions = panel().querySelector('.actions') as HTMLElement;
        expect(actions.textContent).toContain(`ravenseat set ${id} cancelled --remark`);
        expect(actions.textContent).not.toContain('No actions for this status');
        expect(buttons()).not.toContain('Cancel task');
        expect(buttons()).not.toContain('Edit');
      }
    });

    it('Cancel task asks first; only "Yes" sends POST /api/task-edit with the reason', async () => {
      await open('EX-1');
      const cancel = [...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Cancel task') as HTMLButtonElement;
      cancel.click();
      await flush();
      expect(posts.filter((p) => p.path === '/api/task-edit')).toHaveLength(0);
      const reason = panel().querySelector('#cancel-reason') as HTMLInputElement;
      expect(reason).not.toBeNull();
      expect(panel().querySelector('label[for="cancel-reason"]')?.textContent).toMatch(/Reason/);
      reason.value = 'not needed';
      (panel().querySelector('.task-edit button[type="submit"]') as HTMLButtonElement).click();
      await flush();
      expect(posts.filter((p) => p.path === '/api/task-edit')).toEqual([
        { path: '/api/task-edit', body: { type: 'cancel', id: 'EX-1', reason: 'not needed' } },
      ]);
      // "Undo" is offered for exactly that change.
      expect(document.getElementById('undo-message')?.hidden).toBe(false);
    });

    it('Edit opens a labelled form with the task as it is, and Save sends the fields', async () => {
      posts.length = 0;
      await open('EX-2');
      const edit = [...panel().querySelectorAll('.actions button')].find((b) => b.textContent === 'Edit') as HTMLButtonElement;
      edit.click();
      await flush();
      const value = panel().querySelector('#edit-value') as HTMLInputElement;
      const content = panel().querySelector('#edit-content') as HTMLInputElement;
      const klass = panel().querySelector('#edit-class') as HTMLSelectElement;
      expect([value.value, content.value, klass.value]).toEqual(['6', '90', 'K']);
      for (const id of ['edit-value', 'edit-content', 'edit-class'])
        expect(panel().querySelector(`label[for="${id}"]`)).not.toBeNull();
      value.value = '9';
      klass.value = 'D';
      (panel().querySelector('.task-edit button[type="submit"]') as HTMLButtonElement).click();
      await flush();
      expect(posts.filter((p) => p.path === '/api/task-edit')).toEqual([
        {
          path: '/api/task-edit',
          body: { type: 'edit', id: 'EX-2', form: { value: '9', content_min: '90', class: 'D' } },
        },
      ]);
    });
  });
});

describe('queueBoardIssueLink', () => {
  // =============================================================
  // queueBoardIssueLink.test.ts: the GitHub issue link on the board (GH-2): the card badge and the Issue fact in the
  // detail panel.
  //
  // What the tests prove:
  //   - the server gives the card { label: 'Issue #12', url } built from the stored repo and number, and null for a
  //     link whose repo is not a plain owner/name (so a hand-edited queue.json cannot inject a URL);
  //   - the card shows "Issue #12" as a link to github.com, rel noopener noreferrer, a new tab, not a tab stop of its
  //     own (roving tabindex), and a click on it does not open the panel;
  //   - the panel has an Issue fact with a real, focusable link; a task without a link has neither.
  // The whole board runs in jsdom with a small synthetic queue (no real data); /api/task is stubbed.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, value: number, extra: Record<string, unknown> = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value,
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
        task('EX-1', 9, { issue: { repo: 'acme/tool', number: 12 } }),
        task('EX-2', 8),
        task('EX-3', 7, { issue: { repo: 'evil.example/x" onmouseover="alert(1)', number: 3 } }),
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
  let data: any;

  beforeAll(async () => {
    data = T.board(makeQueue());
    const state = { version: 'v1', data: { ...data, gitError: null, logo: false } };
    mountBoard({
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () => {
            if (filePath.startsWith('/api/state'))
              return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
            const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
            if (task) {
              const id = decodeURIComponent(task[1]);
              return { ok: true, mission: { text: '## What\n\nX.', path: null }, branch: { name: `queue/${id}`, exists: false }, description: null, sources: [] };
            }
            return { ok: true };
          },
        });
      },
    });
    await flush();
  }, 60_000);

  const panel = () => document.getElementById('panel') as HTMLElement;
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement;
  async function open(id: string) {
    if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
    (card(id).querySelector('.summary-button') as HTMLButtonElement).click();
    await flush();
    expect(panel().hidden).toBe(false);
  }
  const fact = (label: string) => {
    const dt = [...panel().querySelectorAll('dl.facts > dt')].find((d) => d.textContent === label);
    return (dt?.nextElementSibling as HTMLElement | null) ?? null;
  };
  const allCards = () => Object.values(data.columns as Record<string, any[]>).flat();

  describe('the issue link from the server', () => {
    it('is built from the stored repo and number, and null for a repo that is not owner/name', () => {
      const by = (id: string) => allCards().find((k) => k.id === id);
      expect(by('EX-1').issue).toEqual({ repo: 'acme/tool', number: 12, label: 'Issue #12', url: 'https://github.com/acme/tool/issues/12' });
      expect(by('EX-2').issue).toBeNull();
      expect(by('EX-3').issue).toBeNull();
    });
  });

  describe('the issue badge on the card', () => {
    it('is a link to github.com in a new tab, rel noopener, not a tab stop of its own', () => {
      const a = card('EX-1').querySelector('a.issue-badge') as HTMLAnchorElement;
      expect(a).not.toBeNull();
      expect(a.textContent).toBe('Issue #12');
      expect(a.getAttribute('href')).toBe('https://github.com/acme/tool/issues/12');
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toMatch(/\bnoopener\b/);
      expect(a.getAttribute('tabindex')).toBe('-1');
      expect(card('EX-2').querySelector('.issue-badge')).toBeNull();
      expect(card('EX-3').querySelector('.issue-badge')).toBeNull();
    });

    it('a click on it does not open the panel', async () => {
      if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
      const a = card('EX-1').querySelector('a.issue-badge') as HTMLAnchorElement;
      a.addEventListener('click', (e) => e.preventDefault()); // jsdom: no navigation
      a.click();
      await flush();
      expect(panel().hidden).toBe(true);
    });
  });

  describe('the Issue fact in the panel', () => {
    it('is a focusable link for a linked task, and absent without a link', async () => {
      await open('EX-1');
      const a = fact('Issue')?.querySelector('a') as HTMLAnchorElement;
      expect(a).not.toBeNull();
      expect(a.textContent).toBe('Issue #12 on GitHub');
      expect(a.getAttribute('href')).toBe('https://github.com/acme/tool/issues/12');
      expect(a.getAttribute('rel')).toMatch(/\bnoopener\b/);
      expect(a.hasAttribute('tabindex')).toBe(false);
      await open('EX-2');
      expect(fact('Issue')).toBeNull();
    });
  });
});

describe('queueBoardForecast', () => {
  // =============================================================
  // queueBoardForecast.test.ts: the forecast box in the Focus view, the forecast line in Statistics, and the
  // "Auto-accept proposals" section in the gear (board.js, plan.js). The server computes the numbers
  // (queueForecast.boardForecast, queueProposals.boardData); the board only shows them and posts the rules to
  // /api/proposals and an undo to /api/proposals-undo. The whole board runs in jsdom with a mock server (no network).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const FC = require('../../../../plugin/scripts/orchestrator/lib/queueForecast.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const DAY = 86_400_000;

  function makeQueue() {
    const now = Date.now();
    return {
      created: new Date(now - 30 * DAY).toISOString(),
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      projects: { p1: { title: 'Project one' } },
      areas: {},
      focus: { order: ['project:p1'], name: 'Launch', rest: 'wait' },
      tasks: [
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `D-${i}`,
          title: 'done',
          class: 'K',
          status: 'done',
          project: 'p1',
          started: new Date(now - i * DAY - 3600_000).toISOString(),
          done: new Date(now - i * DAY).toISOString(),
          cost: { usd: 3 },
        })),
        ...Array.from({ length: 4 }, (_, i) => ({ id: `W-${i}`, title: 'open', class: 'K', status: 'waiting', project: 'p1', feature: 'f' })),
        { id: 'A-1', title: 'Accepted one', class: 'K', status: 'waiting', project: 'p1', feature: 'f' },
      ],
      question: {},
      resolutions: {},
      changelog: [],
      proposals: { autoAccept: { enabled: true, classes: ['K'], maxEstimateMin: 60, maxValue: null } },
      auto_accepted: [{ id: 'A-1', at: new Date(now - 3600_000).toISOString(), reason: 'class K, estimate 30 min <= 60' }],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  const queue = makeQueue();
  const forecast = FC.boardForecast(queue);
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null, forecast } };
  const posts: { path: string; body: any }[] = [];

  function settingsAnswer() {
    return {
      ok: true,
      field: [],
      usageToday: 0,
      night: { active: false },
      setup: { rules: [], rulesSource: 'docs/orchestration.md' },
      helpers: [],
      autoAccept: PR.boardData(KK.STANDARD.proposals.autoAccept, queue),
    };
  }

  const panel = () => document.getElementById('panel') as HTMLElement;

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') {
            const body = JSON.parse(init.body ?? '{}');
            posts.push({ path: filePath, body });
            return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
          }
          if (filePath.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => settingsAnswer() };
          if (filePath.startsWith('/api/statistics'))
            return {
              ok: true,
              status: 200,
              json: async () => ({ version: 's1', data: { ...S.statistics(queue, []), timeLogError: null, forecast } }),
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

  describe('the forecast on the board', () => {
    it('the server data: 5 open in the focus "Launch" (A-1 too), 12 done in the window, cost 5 x 3 USD', () => {
      expect(forecast.remaining).toBe(5);
      expect(forecast.sample).toBe(12);
      expect(forecast.expectedCost).toBe(15);
      expect(forecast.text).toMatch(/^Focus "Launch": 5 tasks left\. 50 %: by /);
    });

    it('the Focus view has a labelled box with the paragraph', async () => {
      (document.getElementById('show-plan') as HTMLButtonElement).click();
      await flush();
      const box = document.querySelector('.plan-forecast') as HTMLElement;
      expect(box).not.toBeNull();
      expect(box.getAttribute('aria-labelledby')).toBe('plan-forecast-title');
      expect(document.getElementById('plan-forecast-title')?.textContent).toBe('Forecast');
      expect(box.querySelector('.plan-forecast-text')?.textContent).toBe(forecast.text);
      expect(box.querySelector('.plan-forecast-how')?.textContent).toMatch(/Monte Carlo: 2000 runs/);
    });

    it('Statistics has the same paragraph as a line', async () => {
      (document.getElementById('show-statistics') as HTMLButtonElement).click();
      await flush();
      expect(document.querySelector('.stat-forecast')?.textContent).toBe(`Forecast: ${forecast.text}`);
    });

    it('the first key figure is Cost per merged change (12 merged at 3 USD, no time log: task cost only)', () => {
      const first = document.querySelector('.keyFigures .tile') as HTMLElement;
      expect(first.querySelector('.tile-name')?.textContent).toBe('Cost per merged change');
      expect(first.querySelector('.tile-value')?.textContent).toBe('3.00 USD');
      expect(first.querySelector('.tile-under')?.textContent).toBe(
        '36.00 USD all measured cost / 12 merged, last 14 days (task cost only, no usage in the time log)',
      );
      expect(first.querySelector('.tile-detail')?.textContent).toMatch(/^Estimate-based, secondary: .+ per content minute\.$/);
    });
  });

  describe('Auto-accept proposals in the gear', () => {
    it('has the labelled switch, the class boxes, the number fields and the log with Undo', async () => {
      (document.getElementById('settings') as HTMLButtonElement).click();
      await flush();
      const section = panel().querySelector('.auto-accept') as HTMLElement;
      expect(section.querySelector('h3')?.textContent).toBe('Auto-accept proposals');
      const sw = document.getElementById('aa-enabled') as HTMLInputElement;
      expect(sw.getAttribute('role')).toBe('switch');
      expect(sw.checked).toBe(true);
      expect(panel().querySelector('label[for="aa-enabled"]')?.textContent).toBe('Auto-accept proposals');
      expect((document.getElementById('aa-class-K') as HTMLInputElement).checked).toBe(true);
      expect((document.getElementById('aa-class-U') as HTMLInputElement).checked).toBe(false);
      expect(document.getElementById('aa-class-D')).toBeNull(); // D and D+ are never a choice
      expect((document.getElementById('aa-max-estimate') as HTMLInputElement).value).toBe('60');
      expect((document.getElementById('aa-max-value') as HTMLInputElement).value).toBe('');
      expect(panel().querySelector('label[for="aa-max-value"]')).not.toBeNull();
      const rows = [...section.querySelectorAll('.aa-row')] as HTMLElement[];
      expect(rows.map((r) => r.dataset.id)).toEqual(['A-1']);
      expect(rows[0].textContent).toContain('A-1 Accepted one: class K, estimate 30 min <= 60');
    });

    it('Save posts the whole rule set to /api/proposals (empty = no cap)', async () => {
      (document.getElementById('aa-class-U') as HTMLInputElement).checked = true;
      (document.getElementById('aa-max-estimate') as HTMLInputElement).value = '90';
      (document.getElementById('aa-enabled') as HTMLInputElement).checked = false;
      (document.getElementById('aa-save') as HTMLButtonElement).click();
      await flush();
      expect(posts.at(-1)).toEqual({
        path: '/api/proposals',
        body: { enabled: false, classes: ['K', 'U'], maxEstimateMin: 90, maxValue: null },
      });
    });

    it('Undo posts the id to /api/proposals-undo', async () => {
      const undo = panel().querySelector('.aa-row button') as HTMLButtonElement;
      expect(undo.getAttribute('aria-label')).toBe('Undo the auto-accept of A-1');
      undo.click();
      await flush();
      expect(posts.at(-1)).toEqual({ path: '/api/proposals-undo', body: { id: 'A-1' } });
    });
  });
});
