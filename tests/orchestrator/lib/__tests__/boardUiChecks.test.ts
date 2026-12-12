/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiChecks.test.ts: board UI tests in one jsdom window: the Checks room (groups, tabs, Build as gate), the project
// catalog and zones, zero-test cards and review progress.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardChecksGroups', () => {
  // =============================================================
  // queueBoardChecksGroups.test.ts: the Checks room's rows (CHK-UI-B, checks-review.md section 4, which replaced the
  // category groups of B10), and board steps B28 and B34 (UX review C1 and C3).
  //
  // What the tests prove (the numbers are CHK-UI-B's acceptance criteria):
  //   1. No card and no card grid: every panel is rows in a table.
  //   2. Every task id in the report (suggestion taskId, ledger proposal, inspection proposal, guard task, secret-read
  //      track) is a link to #view=flat&task=<id>; a click on a task the board knows opens it with openPanel.
  //   3. Every command shown has a copy button named "Copy <command>"; a refused clipboard shows the fallback message.
  //   4. Each suggestion row has one primary action, "Set aside" is a link-style button in the same cell, and Bring back
  //      works from the "Set aside" row group.
  //   5. A name with help has aria-describedby to the help text (and the same text as its title).
  //   6. A row that expands has a real button with aria-expanded and aria-controls, and stays expanded after a redraw.
  //   7. An empty report shows the empty line of each panel.
  //   Also: sorted by level with Category as a column (no category groups or filter); a quiet low suggestion waits in
  //   the closed "More ideas" group; checksGoTo (the strip's and the Next step bar's "Show suggestion") still scrolls to
  //   a row and puts focus on it, choosing the Suggestions sub-tab first; B34 placeholders while the first read runs;
  //   B28 the header keeps one action; How it works, the Important box and the category select stay gone.
  // CSS rules are read from board.css (render tests do not work in jsdom); the behaviour runs the whole board in jsdom.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const categories = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'checks-catalog', 'categories.json'), 'utf8')) as {
    key: string;
    title: string;
    text: string;
  }[];
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const HOW_KEY = 'queue-board-checks-how';

  /** One task the board knows (EX-1, the secret-read track), so its link opens the panel. */
  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        {
          id: 'EX-1',
          title: 'Task EX-1',
          project: 'ex',
          feature: 'Export',
          domain: 'ex',
          class: 'K',
          value: 5,
          content_min: 60,
          status: 'waiting',
          depends_on: [],
          waiting_on: [],
          owned_files: ['file/EX-1.ts'],
          owner_db: [],
          shared_patch: [],
          mission: 'scripts/.queue/mission/EX-1.md',
          added_by: 'test',
          added_at: iso,
        },
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const card = (key: string, category: string, priority: string, extra: object = {}) => ({
    key,
    title: `Card ${key}`,
    category,
    priority,
    state: 'open',
    applies: true,
    why: `Why ${key}`,
    investigate: 'Look at it.',
    plan: 'Plan it.',
    contentMin: 60,
    ...extra,
  });
  const ledgerItem = (key: string, proposal: { state: string; task: string | null }) => ({
    key,
    title: 'unchecked error or result',
    area: 'src/api',
    scope: 'area',
    incidents: 2,
    files: ['src/api/save.ts'],
    stacks: ['typescript'],
    proposal,
    recipe: { id: 'r1', title: 'A lint rule', text: 'Turn on the rule.', cards: [] },
  });
  // The server sorts by priority; the table keeps that order inside a level.
  const suggestions = [
    card('use-gates', 'setup', 'high', { action: 'gates' }),
    card('first-test', 'tests', 'high'),
    card('lint', 'quality', 'medium'),
    card('dep-audit', 'dependencies', 'medium', { state: 'queued', taskId: 'KS-PLAN-DEP-AUDIT' }),
    card('plan-done', 'setup', 'medium', { state: 'planned', taskId: 'KS-PLAN-DONE' }),
    card('ledger-recipes', 'tests', 'medium', {
      action: 'ask',
      ask: 'Ask Claude about the ledger.',
      ledger: { items: [ledgerItem('unchecked-error@src/api', { state: 'add', task: null }), ledgerItem('race@src/jobs', { state: 'extend', task: 'GATE-4' })], more: 0, capFull: false },
    }),
    card('quick-gate-add', 'tests', 'medium', {
      action: 'quick-gate',
      quickGate: [{ guard: 'G-1', title: 'Lint for unchecked results', command: 'npm run lint:api', task: 'GATE-1', inFull: false }],
    }),
    card('dep-pin', 'dependencies', 'low'),
    card('secret-scan-receive', 'security', 'low', { action: 'setting', setting: 'secretScan.atReceive' }),
    card('formatter', 'quality', 'low', { quiet: true }),
    card('old-one', 'tests', 'low', { state: 'dismissed' }),
  ];
  const fullReport = {
    scannedAt: iso,
    found: {
      ci: [{ host: 'GitHub Actions', file: '.github/workflows/ci.yml', triggers: ['push'], jobs: ['test'] }],
      kinds: [
        {
          key: 'test',
          title: 'Tests',
          places: [
            { where: 'ci', command: 'npm test', file: '.github/workflows/ci.yml', job: 'test' },
            { where: 'gate', command: 'npm run test:unit', file: 'queue.config.json', notRunnable: 'npm is missing' },
          ],
        },
      ],
    },
    suggestions,
    categories,
    knownBugs: { open: 2, proposed: 1, done: 1 },
    guards: {
      file: '.ravenseat/guards.json',
      error: null,
      guards: [
        {
          id: 'G-1',
          title: 'Lint for unchecked results',
          explain: 'Stops a result that is used without a check.',
          kind: 'gate',
          status: 'active',
          built: '2026-11-01',
          task: 'GATE-1',
          command: 'npm run lint:api',
          against: { lesson: 'unchecked result' },
          measures: { runs: 4, caughtSince: 1 },
        },
      ],
    },
    inspection: {
      mode: 'on',
      minRepeats: 2,
      windowDays: 30,
      entries: [{ id: 'sig1', name: 'npm test red', excerpt: 'Error: value missing', count: 3, incidents: 2, sources: ['ci'], lastSeen: iso, status: 'proposed', proposal: 'INSP-2', unregistered: true }],
    },
    secretReads: { days: 7, mode: 'log', byTrack: [{ track: 'EX-1', count: 2, blocked: 0, rules: ['env-dump'] }] },
    recipePrecision: {
      on: true,
      floor: 30,
      min: 5,
      minDb: 10,
      recipes: [{ id: 'r-type', title: 'Type check', db: false, proposals: 5, accepted: 1, pending: 0, rate: 20, damped: true, by: 'auto' }],
    },
  };
  const emptyReport = {
    scannedAt: iso,
    found: { kinds: [], ci: [] },
    suggestions: [],
    categories,
    knownBugs: {},
    guards: { file: '.ravenseat/guards.json', error: null, guards: [] },
    inspection: { mode: 'on', minRepeats: 2, windowDays: 30, entries: [] },
    secretReads: { days: 7, mode: 'log', byTrack: [] },
  };
  let report: object = fullReport;
  const posts: unknown[] = [];

  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false, checksPanel: true } };
  let releaseChecks: () => void = () => {};
  const checksGate = new Promise<void>((r) => (releaseChecks = r));

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const view = () => document.querySelector('.checks-view') as HTMLElement;
  const panelOf = (sub: string) => $(`checks-panel-${sub}`);
  const row = (key: string) => $(`checks-card-${key}`);

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia', 'scrollIntoView'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.HTMLElement.prototype.scrollIntoView = function () {
          (this as HTMLElement).dataset.scrolled = '1';
        };
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ file: filePath, body: JSON.parse(init.body ?? '{}') });
          // The first read of the checks waits until the test lets it go, so the loading state can be looked at.
          if (filePath.startsWith('/api/checks')) await checksGate;
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { ok: true, report };
              if (filePath.startsWith('/api/settings')) return { error: 'not in this test' };
              return { ok: true };
            },
          };
        };
      },
    });
    await flush();
    $('show-checks').click();
    await flush();
  }, 60_000);

  describe('B34 (C3): placeholders while the checks are read', () => {
    it('shows placeholder rows (4 strip rows, 5 table rows) and one status line, not an empty view', () => {
      const v = view();
      expect(v.getAttribute('aria-busy')).toBe('true');
      const skeleton = v.querySelector('.checks-skeleton') as HTMLElement;
      expect(skeleton).not.toBeNull();
      expect(skeleton.getAttribute('aria-hidden')).toBe('true');
      expect(skeleton.querySelectorAll('.checks-skeleton-strip .checks-skeleton-row')).toHaveLength(4);
      expect(skeleton.querySelectorAll('.checks-skeleton-table .checks-skeleton-row')).toHaveLength(5);
      const status = v.querySelector('[role="status"]') as HTMLElement;
      expect(status?.textContent).toMatch(/Reading the project/);
      expect(v.querySelector('.checks-how')).toBeNull();
    });

    it('the placeholders take the space without animating for someone who asked for less motion', () => {
      expect(css).toMatch(/\.checks-skeleton-bar\s*\{[^}]*min-height/);
      expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{[^@]*\.checks-skeleton/);
    });

    it('they go when the report comes', async () => {
      releaseChecks();
      await flush();
      expect(view().querySelector('.checks-skeleton')).toBeNull();
      expect(view().getAttribute('aria-busy')).toBeNull();
    });
  });

  describe('B28: the header keeps one action', () => {
    it('only "Read again" next to the room "?"', () => {
      const head = view().querySelector('.checks-head') as HTMLElement;
      const buttons = [...head.querySelectorAll('button:not(.room-help)')].map((b) => b.textContent?.trim());
      expect(buttons).toEqual(['Read again']);
    });
  });

  describe('1. rows, not cards', () => {
    it('no card and no card grid in any panel; every panel with content has a table', () => {
      expect(view().querySelectorAll('.checks-card, .checks-grid, .checks-group, .checks-groups')).toHaveLength(0);
      for (const sub of ['suggestions', 'inplace', 'guards', 'secrets']) expect(panelOf(sub).querySelector('table.checks-table'), sub).not.toBeNull();
      // The card rules are gone from the CSS too.
      for (const sel of ['.checks-grid', '.checks-card', '.checks-group', '.checks-groups', '.checks-how']) expect(css, sel).not.toMatch(new RegExp(`\\${sel}\\s*\\{`));
    });

    it('suggestions are sorted by level, with Category as a column instead of groups', () => {
      const keys = [...panelOf('suggestions').querySelectorAll<HTMLElement>('tr[id^="checks-card-"]')]
        .filter((r) => !r.closest('.checks-fold'))
        .map((r) => r.id.replace('checks-card-', ''));
      expect(keys).toEqual(['use-gates', 'first-test', 'lint', 'dep-audit', 'plan-done', 'ledger-recipes', 'quick-gate-add', 'dep-pin', 'secret-scan-receive']);
      const heads = [...panelOf('suggestions').querySelectorAll('thead th')].slice(0, 6).map((h) => h.querySelector('.checks-name')?.textContent ?? h.textContent);
      expect(heads).toEqual(['Level', 'Suggestion', 'Category', 'State', 'Effort', 'Action']);
      expect(row('lint').children[2].textContent).toBe(categories.find((c) => c.key === 'quality')?.title);
    });

    it('a quiet low suggestion waits in the closed "More ideas" group, not in the main rows', () => {
      const more = view().querySelector('.checks-more') as HTMLElement;
      expect(more.hidden).toBe(true);
      expect(more.textContent).toMatch(/Card formatter/);
      const toggle = [...panelOf('suggestions').querySelectorAll<HTMLButtonElement>('.checks-expand')].find((b) => b.textContent === 'More ideas (1)')!;
      expect(toggle.getAttribute('aria-controls')).toBe(more.id);
    });
  });

  describe('2. every task id is a link to its task', () => {
    it('suggestion, ledger proposal, inspection proposal, guard task and secret-read track', () => {
      const links = [...view().querySelectorAll<HTMLAnchorElement>('a.checks-task-link')];
      for (const id of ['KS-PLAN-DEP-AUDIT', 'KS-PLAN-DONE', 'GATE-4', 'INSP-2', 'GATE-1', 'EX-1']) {
        const a = links.find((l) => l.textContent === id);
        expect(a, id).toBeDefined();
        expect(a!.getAttribute('href'), id).toBe(`#view=flat&task=${id}`);
      }
      expect(row('dep-audit').textContent).toContain('In the queue: KS-PLAN-DEP-AUDIT');
      expect(row('plan-done').textContent).toContain('Plan delivered: KS-PLAN-DONE');
    });

    it('a click on a task the board knows opens its panel (openPanel) on top of Checks', async () => {
      const a = [...panelOf('secrets').querySelectorAll<HTMLAnchorElement>('a.checks-task-link')].find((l) => l.textContent === 'EX-1')!;
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(click);
      await flush();
      expect(click.defaultPrevented).toBe(true);
      expect($('panel').hidden).toBe(false);
      expect($('panel').textContent).toContain('EX-1');
      expect($('show-checks').getAttribute('aria-selected')).toBe('true');
      ($('panel').querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement).click();
      await flush();
      expect($('panel').hidden).toBe(true);
    });
  });

  describe('3. every command shown has a copy button', () => {
    it('each code in a command has "Copy <command>" beside it', () => {
      const shown = [...view().querySelectorAll('.checks-command')];
      const commands = shown.map((c) => c.querySelector('code')?.textContent);
      for (const cmd of ['npm test', 'npm run test:unit', 'npm run lint:api', 'ravenseat doctor', 'ravenseat checks recipe r-type show'])
        expect(commands, cmd).toContain(cmd);
      // Fix round 1 (L2): the guards add line needs the owner's kind, so it names the kinds and has no Copy (nothing
      // with a literal "..." is copied).
      const guardsAdd = [...panelOf('guards').querySelectorAll('code')].find((c) => c.textContent?.startsWith('ravenseat guards add')) as HTMLElement;
      expect(guardsAdd.textContent).toBe('ravenseat guards add --from-task INSP-2 --kind <kind>');
      expect(guardsAdd.closest('.checks-command')).toBeNull();
      expect(guardsAdd.closest('td')?.textContent).toContain('Kind: gate, instruction, review or none.');
      expect(view().querySelector('button[aria-label*="--kind"]')).toBeNull();
      for (const c of shown) {
        const cmd = c.querySelector('code')?.textContent;
        const b = c.querySelector('button') as HTMLButtonElement;
        expect(b.getAttribute('aria-label')).toBe(`Copy ${cmd}`);
        // the visible word is part of the name (WCAG 2.5.3)
        expect(b.getAttribute('aria-label')).toContain(b.textContent);
      }
    });

    it('a refused clipboard shows the fallback message', async () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
      const b = panelOf('inplace').querySelector<HTMLButtonElement>('button[aria-label="Copy ravenseat doctor"]')!;
      b.click();
      await flush();
      expect($('message').textContent).toBe('Could not copy automatically: type ravenseat doctor yourself.');
      expect($('message').getAttribute('role')).toBe('alert');
    });
  });

  describe('4. one primary action per row, Set aside beside it, Bring back from the group', () => {
    it('one filled button per open row; Set aside is a link-style button in the same cell', () => {
      for (const key of ['use-gates', 'first-test', 'lint', 'ledger-recipes', 'secret-scan-receive']) {
        const r = row(key);
        expect(r.querySelectorAll('.button-filled'), key).toHaveLength(1);
        const aside = [...r.querySelectorAll('button')].find((b) => b.textContent === 'Set aside') as HTMLButtonElement;
        expect(aside.classList.contains('link-button'), key).toBe(true);
        expect(aside.closest('td')).toBe(r.querySelector('.button-filled')!.closest('td'));
      }
      // In the queue or planned: no action, the link says where it is.
      expect([...row('dep-audit').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Details']);
    });

    it('Bring back works from the "Set aside" row group', async () => {
      const toggle = [...panelOf('suggestions').querySelectorAll<HTMLButtonElement>('.checks-expand')].find((b) => b.textContent === 'Set aside (1)')!;
      toggle.click();
      expect($('checks-aside-rows').hidden).toBe(false);
      const back = [...$('checks-aside-rows').querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Bring back')!;
      back.click();
      await flush();
      expect(posts).toContainEqual({ file: '/api/checks', body: { action: 'restore', key: 'old-one' } });
    });
  });

  describe('5. long help is reachable without a mouse', () => {
    it('each name with help has aria-describedby to an existing help text, and keeps a title for the mouse', () => {
      const named = [...view().querySelectorAll<HTMLElement>('.checks-panel [aria-describedby]')];
      expect(named.length).toBeGreaterThanOrEqual(6);
      for (const n of named) {
        const help = $(n.getAttribute('aria-describedby') as string);
        expect(help, n.textContent ?? '').not.toBeNull();
        expect(help.textContent?.length, n.textContent ?? '').toBeGreaterThan(0);
        expect(n.title.length, n.textContent ?? '').toBeGreaterThan(0);
      }
    });

    // Fix round 1 (review M1): a row's long text is on the page for everyone, not only in a title and a hidden span.
    it('a row name is described by visible text: the suggestion details, the guard explanation, the failure excerpt', () => {
      const rowNames = [...view().querySelectorAll<HTMLElement>('.checks-panel tbody .checks-name[aria-describedby]')];
      for (const n of rowNames) expect($(n.getAttribute('aria-describedby')!).classList.contains('hidden-for-eye'), n.textContent ?? '').toBe(false);
      const name = row('first-test').querySelector('.checks-name') as HTMLElement;
      const help = $(name.getAttribute('aria-describedby')!);
      expect(help.textContent).toMatch(/^Why first-test[\s\S]*Investigate: Look at it\.[\s\S]*Plan and build: Plan it\./);
      // It sits in the row's details, which a real button opens.
      const details = row('first-test').querySelector('.checks-expand') as HTMLButtonElement;
      expect($(details.getAttribute('aria-controls')!).contains(help)).toBe(true);
      expect(panelOf('guards').textContent).toContain('Stops a result that is used without a check.');
      expect(panelOf('guards').querySelector('code.checks-line')?.textContent).toBe('Error: value missing');
    });

    it('the panel tables have no fixed width, so the Action column stays in a narrow window', () => {
      expect(css).toMatch(/\.checks-panel \.checks-table\s*\{\s*min-width:\s*0;?\s*\}/);
    });
  });

  describe('6. expanding rows', () => {
    it('a real button with aria-expanded and aria-controls, and the state survives a redraw', async () => {
      const details = () => row('quick-gate-add').querySelector('.checks-expand') as HTMLButtonElement;
      expect(details().tagName).toBe('BUTTON');
      expect(details().getAttribute('aria-expanded')).toBe('false');
      const target = () => $(details().getAttribute('aria-controls') as string);
      expect(target().hidden).toBe(true);
      expect(target().textContent).toContain('npm run lint:api');
      details().click();
      expect(details().getAttribute('aria-expanded')).toBe('true');
      expect(target().hidden).toBe(false);
      // A redraw (choosing the sub-tab again draws the whole view) keeps it open.
      $('checks-tab-suggestions').click();
      await flush();
      expect(details().getAttribute('aria-expanded')).toBe('true');
      expect(target().hidden).toBe(false);
    });
  });

  describe('CHK-UI: the old boxes are gone', () => {
    it('no How it works, Important box, tally or category select, and none of their texts', () => {
      const v = view();
      for (const sel of ['.checks-how', '.checks-summary', '.checks-tally', '#checks-category'])
        expect(v.querySelector(sel), sel).toBeNull();
      const text = v.textContent ?? '';
      for (const words of ['How it works', 'Recommendations for your project', 'Go to suggestions', 'Important:', 'All categories'])
        expect(text, words).not.toContain(words);
      expect(localStorage.getItem(HOW_KEY)).toBeNull();
    });
  });

  describe('checksGoTo: a way to one suggestion', () => {
    it('chooses the Suggestions sub-tab first, then scrolls to the row and puts focus on it', async () => {
      $('checks-tab-inplace').click();
      await flush();
      expect(panelOf('suggestions').hidden).toBe(true);
      // The strip's "Show suggestion" (as the Next step bar's button) goes to the top open suggestion.
      const show = [...view().querySelectorAll<HTMLButtonElement>('.checks-strip tr[data-group="suggestions"] button')].find((b) => b.textContent === 'Show suggestion');
      show!.click();
      const target = row('use-gates');
      expect(panelOf('suggestions').hidden).toBe(false);
      expect(target.dataset.scrolled).toBe('1');
      expect(document.activeElement).toBe(target);
    });
  });

  describe('7. the empty line of each panel', () => {
    it('an empty report shows one line per panel', async () => {
      report = emptyReport;
      (view().querySelector('.checks-head [data-focus="checks:read"]') as HTMLButtonElement).click();
      await flush();
      expect(panelOf('suggestions').textContent).toContain('Nothing needs you.');
      expect(panelOf('inplace').textContent).toContain('No checks and no CI found yet. That is a normal place to start.');
      expect(panelOf('guards').textContent).toContain('No guards in the registry yet. A built inspection proposal adds one.');
      expect(panelOf('guards').textContent).toContain('Nothing has gone red the same way more than once.');
      expect(panelOf('secrets').textContent).toContain('No agent printed a secret in the last 7 days.');
      expect(view().querySelectorAll('.checks-panel table')).toHaveLength(0);
    });
  });
});

describe('queueBoardChecksTabs', () => {
  // =============================================================
  // queueBoardChecksTabs.test.ts: the Checks shell of CHK-UI (part A of the 10.12 review, checks-review.md) and the menu
  // markers on Decisions and Checks (owner 10.12).
  //
  // What the tests prove (the numbers are the review's acceptance criteria):
  //   1. The chosen tab of every tab list has the tone-info tint on top of the inset primary underline; the pairs hold
  //      in both themes (text and underline on the tint, the count on the error red).
  //   2. A status strip with one row per group, worst first: a gate that cannot run (Broken) comes before an open high
  //      suggestion (Needs you).
  //   3. The sub-tabs are a real tab list: a name, aria-controls to an existing panel, one selected tab that is the only
  //      tab stop; the arrow keys, Home and End move and select, and the focused tab keeps focus after a draw().
  //   4. #view=checks&sub=guards opens Guards; choosing a tab writes the address with replaceState (the history does not
  //      grow); readRoute ignores a sub outside the list.
  //   5. A failed refetch with a report on screen shows an inline alert with "Try again"; the header says "Read N ago".
  //   6. How it works, the tally, the Important box and the category select are gone (also queueBoardChecksGroups).
  //   7. After a row button is pressed from the keyboard, focus is on the same control again after both draws.
  //   Markers: Checks counts what needs the owner (3 here) with the number in its accessible name; no marker at 0; the
  //   view tabs are muted on Checks; the old button at the top is gone (CHK-UI-C).
  // The whole board runs in jsdom; CSS rules are read from board.css.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any; PALETTE: any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as { contrast: (a: string, b: string) => number };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const categories = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'checks-catalog', 'categories.json'), 'utf8'));
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const card = (key: string, priority: string, extra: object = {}) => ({
    key,
    title: `Card ${key}`,
    category: 'setup',
    priority,
    state: 'open',
    applies: true,
    why: `Why ${key}`,
    investigate: 'Look at it.',
    plan: 'Plan it.',
    contentMin: 60,
    ...extra,
  });
  const report = {
    scannedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    found: {
      ci: [],
      kinds: [{ key: 'test', title: 'Tests', places: [{ where: 'gate', command: 'npm test', file: 'queue.config.json', notRunnable: 'npm is missing' }] }],
    },
    suggestions: [card('first-test', 'high'), card('lint', 'medium')],
    categories,
    knownBugs: {},
    guards: { file: '.ravenseat/guards.json', error: null, guards: [] },
    inspection: { mode: 'on', minRepeats: 2, windowDays: 30, entries: [{ key: 'e1', name: 'npm test red', status: 'due', count: 3, incidents: 2, sources: ['ci'], lastSeen: iso }] },
    secretReads: { days: 7, mode: 'log', byTrack: [{ track: 'EX-1', count: 2, blocked: 0, rules: ['env-dump'] }] },
  };
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, checksPanel: true, checksMarker: true } };
  let checksFail = false;
  const posts: unknown[] = [];

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const view = () => document.querySelector('.checks-view') as HTMLElement;
  /** A new state from the server (window focus fetches it): the board runs draw() again. */
  let versions = 1;
  const redraw = async (data?: object) => {
    if (data) state.data = { ...state.data, ...data };
    state.version = `v${++versions}`;
    window.dispatchEvent(new Event('focus'));
    await flush();
  };
  const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('.checks-tabs [role="tab"]')];
  const press = (node: HTMLElement, key: string) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      skip: ['matchMedia'],
      before() {
        // A link straight to the Guards sub-tab (criterion 4).
        history.replaceState(null, '', '/#view=checks&sub=guards');
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ file: filePath, body: JSON.parse(init.body ?? '{}') });
          const fail = filePath.startsWith('/api/checks') && checksFail && init?.method !== 'POST';
          return {
            ok: !fail,
            status: fail ? 500 : 200,
            json: async () => {
              if (fail) return { error: 'the server stopped' };
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { ok: true, report };
              return {};
            },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('4. the sub-tab in the address', () => {
    it('#view=checks&sub=guards opens Checks on Guards and failures', () => {
      expect($('show-checks').getAttribute('aria-selected')).toBe('true');
      expect($('checks-tab-guards').getAttribute('aria-selected')).toBe('true');
      expect($('checks-panel-guards').hidden).toBe(false);
      expect(location.hash).toBe('#view=checks&sub=guards');
    });

    it('choosing a tab writes the address with replaceState: the history does not grow', async () => {
      const before = history.length;
      $('checks-tab-secrets').click();
      await flush();
      expect(location.hash).toBe('#view=checks&sub=secrets');
      expect(history.length).toBe(before);
    });

    it('readRoute takes only the listed sub-tabs, and only with view=checks', () => {
      const R = (window as any).QueueRoute;
      expect(R.readRoute('#view=checks&sub=inplace').sub).toBe('inplace');
      expect(R.readRoute('#view=checks&sub=evil').sub).toBeNull();
      expect(R.readRoute('#view=flat&sub=guards').sub).toBeNull();
      expect(R.routeHash({ view: 'checks', sub: 'nope' })).toBe('#view=checks');
      expect(R.routeHash({ view: 'flat', sub: 'guards' })).toBe('#view=flat');
    });

    it('an unknown sub in a link changes nothing', async () => {
      location.hash = '#view=checks&sub=nope';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await flush();
      expect($('checks-tab-secrets').getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('2. the status strip, worst first', () => {
    it('one row per group: the gate that cannot run first, then the open high suggestion', () => {
      const rows = [...view().querySelectorAll<HTMLElement>('.checks-strip tbody tr')];
      expect(rows.map((r) => r.dataset.group)).toEqual(['inplace', 'suggestions', 'guards', 'secrets']);
      expect(rows.map((r) => r.dataset.status)).toEqual(['broken', 'needs', 'needs', 'warning']);
      expect(rows[0].textContent).toContain('Broken');
      expect(rows[0].textContent).toContain('not runnable: Tests (npm is missing)');
      expect(rows[0].querySelector('button')?.getAttribute('aria-label') ?? '').toBe('');
      const copy = [...rows[0].querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Copy ravenseat doctor');
      expect(copy).toBeDefined();
      expect(view().querySelector('.checks-strip caption')?.textContent).toBe('Status per group');
    });

    it('the Group cell chooses that sub-tab and moves focus to it', async () => {
      const go = view().querySelector('.checks-strip tr[data-group="suggestions"] th button') as HTMLButtonElement;
      go.click();
      await flush();
      expect($('checks-tab-suggestions').getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe($('checks-tab-suggestions'));
    });
  });

  describe('3. the sub-tabs are a real tab list', () => {
    it('a name, a panel per tab, one selected tab and one tab stop', () => {
      const list = view().querySelector('[role="tablist"].checks-tabs') as HTMLElement;
      expect(list.getAttribute('aria-label')).toBe('Checks sections');
      expect(tabs().map((b) => b.id)).toEqual(['checks-tab-suggestions', 'checks-tab-inplace', 'checks-tab-guards', 'checks-tab-secrets']);
      for (const b of tabs()) {
        const panel = $(b.getAttribute('aria-controls') as string);
        expect(panel?.getAttribute('role'), b.id).toBe('tabpanel');
        expect(panel.getAttribute('aria-labelledby')).toBe(b.id);
      }
      expect(tabs().filter((b) => b.getAttribute('aria-selected') === 'true')).toHaveLength(1);
      expect(tabs().filter((b) => b.tabIndex === 0)).toHaveLength(1);
      // The label carries the count; a Needs you group has the dot and says so in its name.
      expect($('checks-tab-suggestions').textContent).toContain('Suggestions (2)');
      expect($('checks-tab-suggestions').classList.contains('has-marker')).toBe(true);
      expect($('checks-tab-suggestions').textContent).toContain(', needs you');
    });

    it('ArrowRight, ArrowLeft, Home and End move and select, and focus stays on the tab', async () => {
      $('checks-tab-suggestions').focus();
      press($('checks-tab-suggestions'), 'ArrowRight');
      await flush();
      expect(document.activeElement).toBe($('checks-tab-inplace'));
      expect($('checks-tab-inplace').getAttribute('aria-selected')).toBe('true');
      press($('checks-tab-inplace'), 'End');
      await flush();
      expect(document.activeElement).toBe($('checks-tab-secrets'));
      press($('checks-tab-secrets'), 'Home');
      await flush();
      expect(document.activeElement).toBe($('checks-tab-suggestions'));
      press($('checks-tab-suggestions'), 'ArrowLeft');
      await flush();
      expect(document.activeElement).toBe($('checks-tab-secrets'));
      expect($('checks-panel-secrets').hidden).toBe(false);
    });

    it('the focused tab keeps focus after a draw()', async () => {
      const before = $('checks-tab-secrets');
      await redraw();
      expect($('checks-tab-secrets')).not.toBe(before);
      expect(document.activeElement).toBe($('checks-tab-secrets'));
    });
  });

  describe('7. focus stays on the row control after a write', () => {
    it('"Add investigation to queue" pressed by keyboard: focus is on it again after both draws', async () => {
      $('checks-tab-suggestions').click();
      await flush();
      const button = () => view().querySelector('[data-focus="checks:act:first-test"]') as HTMLButtonElement;
      button().focus();
      button().click();
      await flush();
      expect(posts).toContainEqual({ file: '/api/checks', body: { action: 'plan', key: 'first-test' } });
      expect(document.activeElement).toBe(button());
    });
  });

  describe('5. a failed refetch keeps the result and says so', () => {
    it('the header says when the files were read', () => {
      const stamp = view().querySelector('.checks-head .checks-stamp') as HTMLElement;
      expect(stamp.textContent).toBe('Read 3 min ago');
      expect(stamp.getAttribute('aria-describedby')).toBe('checks-stamp-help');
      expect($('checks-stamp-help').textContent).toMatch(/did not run any of it/);
    });

    it('shows an inline alert with Try again, and the old result stays', async () => {
      checksFail = true;
      (view().querySelector('.checks-head [data-focus="checks:read"]') as HTMLButtonElement).click();
      await flush();
      const alert = view().querySelector('.checks-alert[role="alert"]') as HTMLElement;
      expect(alert.textContent).toMatch(/^Could not read the checks again\. Showing the result from \d\d:\d\d\./);
      expect(view().querySelector('.checks-strip')).not.toBeNull();
      checksFail = false;
      ([...alert.querySelectorAll('button')].find((b) => b.textContent === 'Try again') as HTMLButtonElement).click();
      await flush();
      expect(view().querySelector('.checks-alert')).toBeNull();
    });
  });

  describe('6. the old boxes are gone', () => {
    it('no How it works, tally, Important box or category select', () => {
      for (const sel of ['.checks-how', '.checks-tally', '.checks-summary', '#checks-category']) expect(view().querySelector(sel), sel).toBeNull();
    });
  });

  describe('menu markers on Decisions and Checks (owner 10.12)', () => {
    it('Checks counts what needs the owner, with the number in its name', () => {
      // 1 gate that cannot run + 1 open high suggestion + 1 repeated failure due.
      expect($('show-checks').dataset.count).toBe('3');
      expect($('show-checks').classList.contains('has-marker')).toBe(true);
      expect($('show-checks').getAttribute('aria-label')).toBe('Checks, 3 need attention');
    });

    it('Decisions has no marker at 0, and the same marker with the decide list count otherwise', async () => {
      expect($('show-decisions').classList.contains('has-marker')).toBe(false);
      expect($('show-decisions').getAttribute('aria-label')).toBe('Decisions');
      const inbox = state.data.inbox;
      await redraw({ inbox: { ...inbox, question: [{ sp: 'Q-1', type: 'question', text: 'Pick one?' }], count: 1 } });
      expect($('show-decisions').classList.contains('has-marker')).toBe(true);
      expect($('show-decisions').dataset.count).toBe('1');
      expect($('show-decisions').getAttribute('aria-label')).toBe('Decisions, 1 waiting');
      await redraw({ inbox });
      expect($('show-decisions').dataset.count).toBeUndefined();
      expect($('show-decisions').getAttribute('aria-label')).toBe('Decisions');
    });

    it('both markers are one rule: the count in the corner, out of the flow, colors from the palette', () => {
      const m = /\.room-option \.toggles-button\.has-marker\[data-count\]::after\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(m).toMatch(/content:\s*attr\(data-count\)/);
      expect(m).toMatch(/color:\s*var\(--color-surface\)/);
      expect(m).toMatch(/font-size:\s*var\(--text-xs\)/);
      expect(m).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
      for (const mode of ['light', 'dark']) expect(U.contrast(T.PALETTE[mode].surface, T.PALETTE[mode].error), mode).toBeGreaterThanOrEqual(4.5);
    });

    it('the old button at the top is gone, and the view tabs are muted on Checks', () => {
      expect(document.getElementById('inbox')).toBeNull();
      expect(css).not.toMatch(/\.inbox-button\b/);
      expect($('tabs').classList.contains('is-muted')).toBe(true);
      expect(css).toMatch(/\.toggles\.is-muted \.toggles-button\s*\{[^}]*color:\s*var\(--color-on-surface-variant\)/);
    });
  });

  describe('1. the chosen tab has a tint in every tab list', () => {
    it('tone-info under the inset primary underline and the 600 text', () => {
      const base = /\.toggles\[role='tablist'\] \.toggles-button\[aria-selected='true'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      expect(base).toMatch(/box-shadow:\s*inset 0 -2px 0 var\(--color-primary\)/);
      expect(base).toMatch(/font-weight:\s*600/);
      // The tint is in the same rule (CHK-UI-C folded the separate tint rule into it).
      expect(base).toMatch(/background-color:\s*var\(--color-tone-info\)/);
      expect(base).not.toMatch(/background:\s*transparent/);
      // The Checks sub-tabs are such a tab list.
      expect(view().querySelector('.checks-tabs')?.classList.contains('toggles')).toBe(true);
    });

    it('the pairs hold in both themes: text 4.5:1 and the underline 3:1 on the tint', () => {
      for (const mode of ['light', 'dark']) {
        const p = T.PALETTE[mode];
        expect(U.contrast(p['on-surface'], p['tone-info']), mode).toBeGreaterThanOrEqual(4.5);
        expect(U.contrast(p.primary, p['tone-info']), mode).toBeGreaterThanOrEqual(3);
      }
    });
  });
});

describe('queueBoardBuildGate', () => {
  // =============================================================
  // queueBoardBuildGate.test.ts: the "Build as gate" button on the Checks tab's card ledger-recipes (0i step 7,
  // plans/feillogg-til-gater-2026-11-15.md section 3.7 point 3).
  //   - A due class and area with nothing proposed yet (proposal state add) has the button; a click posts
  //     { action: 'build-gate', item: '<class>@<area>' } to /api/checks, the same keyed write as the other buttons.
  //   - The cap full (state full) shows that it waits, with no button; an open proposal (extend) names its task.
  //   - The card quick-gate-add (0i step 9b) lists each guard's exact command with an "Add to gates.quick" button that posts
  //     { action: 'quick-add', item: <guard id> } (never the command), and the card has no button of its own.
  // The whole board runs in jsdom with a small synthetic queue and report (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as { STANDARD: Record<string, unknown>; features: (cfg?: unknown) => Record<string, boolean>; boardSwitches: (cfg?: unknown, queue?: unknown) => Record<string, boolean> };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      checksPanel: true,
    },
  };

  const item = (key: string, area: string, proposal: { state: string; task: string | null }) => ({
    key,
    class: key.split('@')[0],
    title: 'unchecked error or result',
    area,
    scope: 'area',
    incidents: 2,
    severity: 'M',
    tasks: ['A-1', 'B-2'],
    files: [`${area}/save.ts`],
    stacks: ['typescript'],
    proposal,
    recipe: { id: 'r1', title: 'A lint rule', text: 'Turn on the rule.', cards: [] },
  });

  const report = {
    stacks: [],
    found: { kinds: [], ci: [] },
    categories: [{ key: 'tests', title: 'Tests', text: '' }],
    catalogErrors: [],
    knownBugs: null,
    recipePrecision: {
      on: true,
      floor: 30,
      min: 5,
      minDb: 10,
      recipes: [
        { id: 'contract-drift-type-check', title: 'Type check', class: 'contract-drift', db: false, proposals: 5, accepted: 1, declined: 4, pending: 0, rate: 20, damped: true, by: 'auto', override: null },
        { id: 'access-control-supabase', title: 'Probes', class: 'access-control', db: true, proposals: 1, accepted: 0, declined: 0, pending: 1, rate: null, damped: false, by: null, override: null },
      ],
      classes: [],
      damped: ['contract-drift-type-check'],
    },
    suggestions: [
      {
        key: 'ledger-recipes',
        title: 'A kind of failure keeps coming back: what would guard it',
        category: 'tests',
        priority: 'medium',
        why: 'The finding log shows it.',
        contentMin: 15,
        action: 'ask',
        ask: 'Ask Claude.',
        applies: true,
        state: 'open',
        taskId: null,
        ledger: {
          items: [
            item('unchecked-error@src/api', 'src/api', { state: 'add', task: null }),
            item('null-undefined@src/ui', 'src/ui', { state: 'full', task: null }),
            item('race-condition@src/jobs', 'src/jobs', { state: 'extend', task: 'GATE-4' }),
            // A class whose only recipe is damped by its precision (0i step 9): named, not offered.
            { ...item('contract-drift@src/lib', 'src/lib', { state: 'extend', task: 'GATE-5' }), recipe: null, damped: [{ id: 'contract-drift-type-check', title: 'Type check' }] },
          ],
          more: 0,
          capFull: false,
        },
      },
      {
        key: 'quick-gate-add',
        title: 'Run a built gate guard on every merge',
        category: 'tests',
        priority: 'medium',
        why: 'Its command is not in gates.quick.',
        contentMin: 5,
        action: 'quick-gate',
        applies: true,
        state: 'open',
        taskId: null,
        detail: 'Not in gates.quick: G-1.',
        quickGate: [{ guard: 'G-1', title: 'Lint for unchecked results', command: 'npm run lint:api', task: 'GATE-1', inFull: false }],
      },
    ],
  };

  const posts: { file: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
          if (init?.method === 'POST') posts.push({ file: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/checks')
                  ? { ok: true, report, message: 'GATE-1 proposed' }
                  : {},
          };
        };
      },
    });
    await flush();
  }, 60_000);

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.checks-places button')].filter((b) => b.textContent === 'Build as gate');

  describe('the Build as gate button', () => {
    it('shows on a class and area with nothing proposed, and posts its key to /api/checks', async () => {
      $('show-checks').click();
      await flush();
      expect(buttons()).toHaveLength(1);
      buttons()[0].click();
      await flush();
      expect(posts).toContainEqual({ file: '/api/checks', body: { action: 'build-gate', item: 'unchecked-error@src/api' } });
    });

    it('the cap full says it waits, with no button; an open proposal names its task', () => {
      const text = document.querySelector('.checks-places')?.textContent ?? '';
      expect(text).toMatch(/waits for a free slot/i);
      expect(text).toContain('Proposed as GATE-4');
      expect(buttons()).toHaveLength(1);
    });
  });

  describe('recipe precision on the Checks tab (0i step 9)', () => {
    it('lists each measured recipe with its proposals, the accepted share and whether it is damped', () => {
      const text = document.querySelector('.checks-precision')?.textContent ?? '';
      expect(text).toContain('Type check: 5 proposals, 1 accepted (20%), damped.');
      expect(text).toContain('Probes (database): 1 proposals, none decided yet, 1 waiting, shown.');
    });

    it('a damped recipe is named on the card, not offered as its recipe', () => {
      const card = [...document.querySelectorAll('.checks-places')].find((u) => !u.classList.contains('checks-precision'))?.textContent ?? '';
      expect(card).toContain('Damped recipe, listed under Recipe precision and not offered here: contract-drift-type-check.');
      expect(card).not.toMatch(/Contract drift[^.]*No recipe yet/);
    });
  });

  describe('the card "Run a built gate guard on every merge" (0i step 9b)', () => {
    const card = () => [...document.querySelectorAll('.checks-suggestion')].find((c) => c.textContent?.includes('Run a built gate guard')) as HTMLElement;

    it('shows the exact command and posts only the guard id', async () => {
      expect(card().textContent).toContain('npm run lint:api');
      const add = [...card().querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === 'Add to gates.quick');
      expect(add).toHaveLength(1);
      expect(add[0].title).toContain('Nothing runs now');
      add[0].click();
      await flush();
      expect(posts).toContainEqual({ file: '/api/checks', body: { action: 'quick-add', item: 'G-1' } });
      expect(JSON.stringify(posts)).not.toContain('npm run lint:api');
    });

    it('has no card-wide button (no investigation, no turn on)', () => {
      const texts = [...card().querySelectorAll('button')].map((b) => b.textContent);
      expect(texts).not.toContain('Add investigation to queue');
      expect(texts).not.toContain('Turn on');
    });
  });
});

describe('queueBoardCatalogStack', () => {
  // =============================================================
  // queueBoardCatalogStack.test.ts: the stack card in the board's "Project catalog" (board/decide.js catalogItem with
  // lib/catalog.js boardGroups, roadmap 0å KD-3, plans/katalog-design-stack-avhengigheter-2026-11-18.md § 7).
  //   - A stack entry's card says the tool for the job ("Uses: zod for validation") and what it was chosen over.
  //   - A design or decision card has neither line.
  // The whole board runs in jsdom with a small synthetic queue and catalog (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const entry = (own: object) => ({ title: '', status: 'accepted', invariant: null, paths: ['src/**'], except: [], source: null, uses: null, alternatives: [], file: null, ...own });
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      catalogGroups: [
        { kind: 'stack', title: 'Stack', entries: [entry({ id: 'D-0002', title: 'Validation with zod', uses: { job: 'validation', tool: 'zod' }, alternatives: ['yup', 'joi'] })] },
        {
          kind: 'decision',
          title: 'Design choices',
          entries: [
            entry({ id: 'D-0003', title: 'Paths are normalized' }),
            // KD-6: applies in plain words (lib/catalog.js appliesWords), alone and next to paths.
            entry({ id: 'D-0004', title: 'Visual tasks use tokens', paths: [], applies: 'D tasks, visual' }),
            entry({ id: 'D-0005', title: 'Both', applies: 'K tasks' }),
          ],
        },
      ],
    },
  };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const item = (id: string) =>
    [...document.querySelectorAll('.decide-nb-item')].find((li) => li.querySelector('.sp-id')?.textContent === id) as HTMLElement;
  const metas = (id: string) => [...item(id).querySelectorAll('.decide-nb-meta')].map((p) => p.textContent);

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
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
                : { ok: true, message: 'ok', info: [] },
        });
      },
    });
    await flush();
    (document.getElementById('show-decisions') as HTMLElement).click();
    await flush();
  }, 60_000);

  describe('the stack card in the project catalog', () => {
    it('says the tool for the job and what it was chosen over', () => {
      expect(item('D-0002')).toBeTruthy();
      expect(metas('D-0002')).toContain('Uses: zod for validation');
      expect(metas('D-0002')).toContain('Chosen over: yup, joi');
    });

    it('a decision card has neither line', () => {
      expect(metas('D-0003').some((m) => /^Uses:|^Chosen over:/.test(m ?? ''))).toBe(false);
    });
  });

  describe('the task categories on a card (roadmap 0å KD-6)', () => {
    it('says which tasks an entry reaches in plain words, alone or after its paths, and a paths-only card as before', () => {
      expect(metas('D-0003')).toContain('Applies to: src/**');
      expect(metas('D-0004')).toContain('Applies to: D tasks, visual');
      expect(metas('D-0005')).toContain('Applies to: src/**; and to K tasks');
    });
  });
});

describe('queueBoardZeroTests', () => {
  // =============================================================
  // queueBoardZeroTests.test.ts: "green, but no tests ran" on the board (GS-1, lib/zeroTests.js).
  //
  // What the tests prove:
  //   - the server side (lib/queueBoard.js board) gives a card `zero_tests` only when a green gate or done command said
  //     no test ran, never for a red record and never for a normal card,
  //   - the card in Review and in Built shows a small neutral badge "no tests ran" with the gate and signal as tooltip,
  //   - the detail panel has a "Tests" fact with the same words.
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const NOW = Date.now();
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const ZERO = [{ gate: 'quick', command: 'npx vitest run -t nothing', runner: 'vitest', signal: 'No test files found' }];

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

  /** ZT-1: in review, green with no tests. ZT-2: in review, normal. ZT-3: done, green with no tests. ZT-4: red record. */
  function makeQueue() {
    return {
      created: ago(1000),
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('ZT-1', { status: 'review', delivered: ago(30), gate_check: { ok: true, zeroTests: ZERO } }),
        task('ZT-2', { status: 'review', delivered: ago(30), gate_check: { ok: true } }),
        task('ZT-3', { status: 'done', done: ago(20), done_check: { ok: true, zeroTests: [{ ...ZERO[0], gate: 'done_when' }] } }),
        task('ZT-4', { status: 'review', delivered: ago(30), gate_check: { ok: false, zeroTests: ZERO } }),
      ],
      projects: { zt: { title: 'Example', prefixes: ['ZT-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  let data: any;
  beforeAll(async () => {
    data = T.board(makeQueue());
    const state = { version: 'v1', data: { ...data, gitError: null, logo: false } };
    const w = window as any;
    mountBoard({ state: () => state });
    await flush();
  }, 60_000);

  const summaryOf = (id: string) =>
    Object.values(data.columns as Record<string, any[]>)
      .flat()
      .find((k: any) => k.id === id);
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement | null;

  describe('green, but no tests ran on the board', () => {
    it('the server gives zero_tests only for a green record that said so', () => {
      expect(summaryOf('ZT-1').zero_tests).toEqual({
        badge: 'no tests ran',
        title: 'Green, but no tests ran: quick gate: No test files found',
        fact: 'Green, but no tests ran (quick gate: No test files found)',
      });
      expect(summaryOf('ZT-2')).not.toHaveProperty('zero_tests');
      expect(summaryOf('ZT-3').zero_tests.title).toContain('done command: No test files found');
      expect(summaryOf('ZT-4')).not.toHaveProperty('zero_tests');
    });

    it('the card in Review and in Built has the small neutral badge with the tooltip', () => {
      const b1 = card('ZT-1')?.querySelector('.zero-tests-badge') as HTMLElement;
      expect(b1?.textContent).toBe('no tests ran');
      expect(b1.getAttribute('title')).toContain('quick gate: No test files found');
      // Calm: no warning tone.
      expect(b1.className).not.toMatch(/tone-/);
      expect(card('ZT-2')?.querySelector('.zero-tests-badge')).toBeNull();
      expect(card('ZT-4')?.querySelector('.zero-tests-badge')).toBeNull();
    });

    it('the detail panel says it as a Tests fact', async () => {
      (card('ZT-1')?.querySelector('.summary-button') as HTMLElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      expect(panel.textContent).toContain('Green, but no tests ran (quick gate: No test files found)');
    });
  });
});

describe('zoneBoard', () => {
  // =============================================================
  // zoneBoard.test.ts: sensitive zones on the board and at add (PG-5, lib/catalogZones.js, board/cards.js, panel.js,
  // decide.js; plans/plan-gate-vurdering-2026-11-21.md section 6).
  //
  // What the tests prove:
  //   - zones.detect is on by default and off only for false; off gives no zones at all (zonesOnDisk),
  //   - the NOTE line says "is in" for a file or category hit and "may touch" for keywords alone,
  //   - the server gives a card `zone` only when the caller passed zonesFor and there is a hit, never for a done task,
  //   - the card shows the "Sensitive zone" or "May touch a zone" badge with a tooltip, and the panel a fact,
  //   - a zone entry in the Decisions catalog shows its reason and keywords, and no "Applies to" line without paths.
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const Z = require('../../../../plugin/scripts/orchestrator/lib/catalogZones.js') as any;
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const C = require('../../../../plugin/scripts/orchestrator/lib/catalog.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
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
    mission: 'Do the thing.',
    added_by: 'test',
    added_at: ago(600),
    ...own,
  });

  const FILE_HIT = { id: 'D-0001', title: 'Sign-in', reason: 'Hard to undo.', why: 'files', detail: 'src/auth/a.ts' };
  const WORD_HIT = { id: 'D-0002', title: 'Keys', reason: '', why: 'keyword', detail: 'encrypt' };

  /** ZN-1 owns a zone file, ZN-2 only names a keyword, ZN-3 meets nothing, ZN-4 is done (no badge even with a hit). */
  const hitsFor = (o: any) => (o.id === 'ZN-1' || o.id === 'ZN-4' ? [FILE_HIT] : o.id === 'ZN-2' ? [WORD_HIT] : []);
  const queue = {
    created: ago(1000),
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('ZN-1'), task('ZN-2'), task('ZN-3'), task('ZN-4', { status: 'done', done: ago(10) })],
    projects: { zn: { title: 'Example', prefixes: ['ZN-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const summaryOf = (data: any, id: string) =>
    Object.values(data.columns as Record<string, any[]>)
      .flat()
      .find((k: any) => k.id === id);
  const card = (id: string) => document.querySelector(`.summary[data-id="${id}"]`) as HTMLElement | null;

  let data: any;
  beforeAll(async () => {
    data = T.board(queue, { zonesFor: hitsFor });
    const state = {
      version: 'v1',
      data: {
        ...data,
        gitError: null,
        logo: false,
        features: KK.features(KK.STANDARD),
        boardSwitches: KK.boardSwitches(KK.STANDARD, null),
        catalogGroups: [
          {
            kind: 'zone',
            title: 'Sensitive zones',
            entries: [
              { id: 'D-0009', title: 'Encryption and keys', status: 'proposed', invariant: null, reason: 'A lost key loses data.', keywords: ['encrypt', 'kms'], paths: [], except: [], source: null, uses: null, alternatives: [], file: null },
            ],
          },
        ],
      },
    };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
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
                : { ok: true, message: 'ok', info: [] },
        });
      },
    });
    await flush();
  }, 60_000);

  describe('the zones.detect switch', () => {
    it('is on by default and off only for false', () => {
      expect(KK.STANDARD.zones).toEqual({ detect: true });
      expect(Z.zonesSetup({}).detect).toBe(true);
      expect(Z.zonesSetup({ zones: { detect: false } }).detect).toBe(false);
      expect(Z.zonesSetup({ zones: 'odd' }).detect).toBe(true);
    });

    it('off gives no zones even with an accepted zone on disk', () => {
      const root = mkdtempSync(join(tmpdir(), 'zones-'));
      const dir = join(root, 'docs', 'queue', 'catalog', 'decisions');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'D-0001-sign-in.md'),
        '---\nid: D-0001\ntitle: Sign-in\nkind: zone\nstatus: accepted\npaths: ["src/auth/**"]\nreason: Hard to undo.\n---\n',
      );
      // The owner's accept lives in the data folder's record, not in the frontmatter (lib/catalog.js recordAccept).
      const cat = C.readCatalog(join(root, 'docs', 'queue', 'catalog'));
      let ledger = C.emptyLedger();
      for (const x of cat.decisions) ledger = C.recordAccept(ledger, x.decision, { by: 'owner' });
      writeFileSync(join(root, C.LEDGER_FILE), JSON.stringify(ledger));
      const t = task('X-1', { owned_files: ['src/auth/a.ts'] });
      const on = Z.zonesOnDisk({ root, dataFolder: root, cfg: { zones: { detect: true } } });
      const off = Z.zonesOnDisk({ root, dataFolder: root, cfg: { zones: { detect: false } } });
      expect(off.empty).toBe(true);
      expect(off(t)).toEqual([]);
      // The control: the same tree with the switch on does find it (so off is what removed it).
      expect(on(t).map((h: any) => h.id)).toEqual(['D-0001']);
    });
  });

  describe('the NOTE line at add', () => {
    it('says "is in" for a file hit and "may touch" for a keyword alone, and nothing without a hit', () => {
      expect(Z.noteLine('ZN-1', [FILE_HIT])).toBe(
        'NOTE: ZN-1 is in sensitive zone D-0001 Sign-in (files: src/auth/a.ts): Hard to undo. A change here is expensive ' +
          'to undo: the plan review and the riskiest assumption cover it before the start (zones.detect).',
      );
      expect(Z.noteLine('ZN-2', [WORD_HIT])).toMatch(/^NOTE: ZN-2 may touch sensitive zone D-0002 Keys \(keyword: encrypt\)\./);
      expect(Z.noteLine('ZN-1', [FILE_HIT, WORD_HIT])).toMatch(/is in sensitive zones D-0001/);
      expect(Z.noteLine('ZN-3', [])).toBeNull();
    });
  });

  describe('the zone on the board', () => {
    it('the server gives zone only with zonesFor and a hit, never for a done task', () => {
      expect(summaryOf(data, 'ZN-1').zone).toEqual({
        badge: 'Sensitive zone',
        title: 'In a sensitive zone: D-0001 Sign-in (files: src/auth/a.ts): Hard to undo.',
        fact: 'D-0001 Sign-in (files: src/auth/a.ts): Hard to undo.',
        ids: ['D-0001'],
      });
      expect(summaryOf(data, 'ZN-2').zone.badge).toBe('May touch a zone');
      expect(summaryOf(data, 'ZN-3')).not.toHaveProperty('zone');
      expect(summaryOf(data, 'ZN-4')).not.toHaveProperty('zone');
      // No zonesFor (no catalog, or zones.detect off): no card has a zone.
      const plain = T.board(queue);
      expect(summaryOf(plain, 'ZN-1')).not.toHaveProperty('zone');
    });

    it('the card has the badge with the tooltip, and only where there is a hit', () => {
      const b = card('ZN-1')?.querySelector('.zone-badge') as HTMLElement;
      expect(b?.textContent).toBe('Sensitive zone');
      expect(b.getAttribute('title')).toContain('D-0001 Sign-in');
      expect((card('ZN-2')?.querySelector('.zone-badge') as HTMLElement)?.textContent).toBe('May touch a zone');
      expect(card('ZN-3')?.querySelector('.zone-badge')).toBeNull();
    });

    it('the detail panel has a Sensitive zone fact', async () => {
      (card('ZN-1')?.querySelector('.summary-button') as HTMLElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      expect(panel.textContent).toContain('Sensitive zone');
      expect(panel.textContent).toContain('D-0001 Sign-in (files: src/auth/a.ts): Hard to undo.');
    });

    it('a zone entry in the Decisions catalog shows its reason and keywords, and no Applies to line', async () => {
      (document.getElementById('show-decisions') as HTMLElement).click();
      await flush();
      const li = [...document.querySelectorAll('.decide-nb-item')].find(
        (x) => x.querySelector('.sp-id')?.textContent === 'D-0009',
      ) as HTMLElement;
      expect(li).toBeTruthy();
      expect(document.body.textContent).toContain('Sensitive zones (1)');
      expect(li.textContent).toContain('A lost key loses data.');
      const metas = [...li.querySelectorAll('.decide-nb-meta')].map((p) => p.textContent);
      expect(metas).toContain('Keywords: encrypt, kms');
      expect(metas.some((m) => /^Applies to/.test(m ?? ''))).toBe(false);
      expect(metas).toContain('Accept it with: ravenseat catalog accept D-0009 --by owner');
    });
  });
});

describe('reviewProgress', () => {
  // =============================================================
  // reviewProgress.test.ts: the "reviews k/n" badge on a card in Review (0l bolk 4). The merge gate (lib/reviewItems.js
  // reviewGate) stops a merge when a reviewer that receive chose has not reported, or reports H>0; the board shows the
  // same verdict before anyone runs merge. Here: the progress from the gate, the reports from the agents (the same
  // mapping the CLI uses), and the card field from queueBoard.board.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
  const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
  const AG = require('../../../../plugin/scripts/orchestrator/lib/logic/agents.js');
  // The members reportsOf reads on its logic, from their own lib/logic modules.
  const LM = { REVIEWER_TYPES: AG.reviewerTypes(), reportFindings: RES.reportFindings, lastAnswer: RES.lastAnswer };
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const AT = '2026-11-18T09:00:00.000Z';
  const report = (t: string) => RES.reportFindings(t);

  describe('progress', () => {
    it('counts the chosen reviewers that reported after receive; light is never counted', () => {
      const p = R.progress({
        required: ['reviewer', 'reviewer-security', 'reviewer-light'],
        since: AT,
        reports: [{ type: 'reviewer', time: '2026-11-18T09:10:00.000Z', report: report('FINDINGS H=0 M=0 L=1') }],
      });
      expect(p).toEqual({ done: 1, total: 2, missing: ['reviewer-security'], high: [] });
    });

    it('a HIGH in the newest report counts as reported, and is named', () => {
      const p = R.progress({
        required: ['reviewer'],
        since: AT,
        reports: [{ type: 'reviewer', time: '2026-11-18T09:10:00.000Z', report: report('FINDINGS H=2 M=0 L=0') }],
      });
      expect(p).toEqual({ done: 1, total: 1, missing: [], high: [{ type: 'reviewer', H: 2 }] });
    });

    it('no chosen reviewer (or only the light one) gives null: there is nothing to show', () => {
      expect(R.progress({ required: [], since: AT, reports: [] })).toBeNull();
      expect(R.progress({ required: ['reviewer-light'], since: AT, reports: [] })).toBeNull();
    });
  });

  describe('reportsOf', () => {
    it('one report per reviewer agent with text; other agents and empty transcripts are left out', () => {
      const answer = (t: string) =>
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
      const agents = [
        { type: 'reviewer', row: { time: '2026-11-18T09:10:00.000Z' }, text: answer('FINDINGS H=0 M=1 L=0') },
        { type: 'track', row: { time: '2026-11-18T08:00:00.000Z' }, text: answer('FINDINGS H=9 M=0 L=0') },
        { type: 'reviewer-security', row: { time: '2026-11-18T09:12:00.000Z' }, text: null },
        { type: 'my-helper', row: { time: '2026-11-18T09:13:00.000Z' }, text: answer('FINDINGS H=0 M=0 L=0') },
      ];
      const out = R.reportsOf(agents, ['reviewer', 'my-helper'], LM);
      expect(out.map((x: { type: string }) => x.type)).toEqual(['reviewer', 'my-helper']);
      expect(out[0].time).toBe('2026-11-18T09:10:00.000Z');
      expect(out[0].report.counts.M).toBe(1);
    });
  });

  describe('the card in Review', () => {
    const queue = {
      created: AT,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        { id: 'EX-1', title: 'A', class: 'D', value: 5, content_min: 40, depends_on: [], status: 'review', branch: 'queue/EX-1', delivered: AT, added_at: AT },
        { id: 'EX-2', title: 'B', class: 'K', value: 5, content_min: 40, depends_on: [], status: 'review', branch: 'queue/EX-2', delivered: AT, added_at: AT },
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };

    it('gets reviews from the server list; a card without one gets null', () => {
      const reviews = [{ id: 'EX-1', done: 1, total: 2, missing: ['reviewer-security'], high: [] }];
      const b = T.board(queue, { reviews });
      const cards = b.columns.review as { id: string; reviews: unknown }[];
      expect(cards.find((k) => k.id === 'EX-1')?.reviews).toEqual({ done: 1, total: 2, missing: ['reviewer-security'], high: [] });
      expect(cards.find((k) => k.id === 'EX-2')?.reviews).toBeNull();
    });
  });

  describe('the badge in jsdom', () => {
    it('reviews k/n on the card in Review, warning while merge would stop, reviewer names in the title', async () => {
      const { readFileSync } = await import('fs');
      const { join } = await import('path');
      const { clientSource } = await import('./boardClient');
      const queue = {
        created: AT,
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
        tasks: [
          { id: 'EX-1', title: 'A', class: 'D', value: 5, content_min: 40, depends_on: [], status: 'review', branch: 'queue/EX-1', delivered: AT, added_at: AT },
          { id: 'EX-2', title: 'B', class: 'D', value: 5, content_min: 40, depends_on: [], status: 'review', branch: 'queue/EX-2', delivered: AT, added_at: AT },
        ],
        projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
        areas: {},
        question: [],
        resolutions: [],
        changelog: [],
      };
      const reviews = [
        { id: 'EX-1', done: 1, total: 2, missing: ['reviewer-security'], high: [] },
        { id: 'EX-2', done: 1, total: 1, missing: [], high: [] },
      ];
      const state = { version: 'v1', data: { ...T.board(queue, { reviews }), gitError: null, logo: false } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      mountBoard({
        before() {
          w.fetch = async (filePath: string) => ({
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state') ? (filePath.includes('version=v1') ? { version: 'v1', unchanged: true } : state) : {},
          });
        },
      });
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      const one = document.querySelector('.summary[data-id="EX-1"] .reviews-badge') as HTMLElement;
      const two = document.querySelector('.summary[data-id="EX-2"] .reviews-badge') as HTMLElement;
      expect(one?.textContent).toBe('reviews 1/2');
      expect(one.className).toContain('tone-warn');
      expect(one.getAttribute('title')).toContain('waiting for reviewer-security');
      expect(two?.textContent).toBe('reviews 1/1');
      expect(two.className).not.toContain('tone-warn');
    }, 60_000);
  });
});
