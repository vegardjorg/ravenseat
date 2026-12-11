/**
 * @vitest-environment jsdom
 */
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
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const categories = JSON.parse(readFileSync(join(__dirname, '..', '..', 'checks-catalog', 'categories.json'), 'utf8')) as {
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
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {
    (this as HTMLElement).dataset.scrolled = '1';
  };
  w.setInterval = () => 0;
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
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', 'board/'])
    (0, eval)(clientSource(f));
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
