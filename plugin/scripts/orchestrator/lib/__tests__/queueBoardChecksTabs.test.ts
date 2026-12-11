/**
 * @vitest-environment jsdom
 */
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
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any; PALETTE: any };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const U = require('../../queue-board/a11y.js') as { contrast: (a: string, b: string) => number };

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const categories = JSON.parse(readFileSync(join(__dirname, '..', '..', 'checks-catalog', 'categories.json'), 'utf8'));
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
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  // A link straight to the Guards sub-tab (criterion 4).
  history.replaceState(null, '', '/#view=checks&sub=guards');
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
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
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', 'board/'])
    (0, eval)(clientSource(f));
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
