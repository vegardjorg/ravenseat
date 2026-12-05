/**
 * @vitest-environment jsdom
 */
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
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

const CLIENT = join(__dirname, '..', '..', 'queue-board');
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
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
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
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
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
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/queuePlanView.js', 'board/'])
    (0, eval)(clientSource(f));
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
