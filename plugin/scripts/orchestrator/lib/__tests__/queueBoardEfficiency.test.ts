/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardEfficiency.test.ts: the Efficiency block in Statistics (EFF-0b, lib/statisticsSections.js efficiencyBlock,
// board/statistics.js efficiencySectionOf).
//
// What the tests prove:
//   - the board draws one row per figure from the server's block, with the same texts, the unlinked share as its own
//     row, row and column headers for screen readers, and "(estimate)" on the estimated figures,
//   - each figure's "?" is a real button (aria-expanded, aria-controls) that opens and closes its one-line help,
//   - the loading, error and empty states each say so in words (role status), and a failed block alone is an error.
// The whole board runs in jsdom with a mock server (no network), as in queueBoardPlanPostCheck.test.ts.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const S = require('../queueStatistics.js');
const SX = require('../statisticsSections.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const now = Date.now();
const iso = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
const queue = {
  limits: {},
  projects: {},
  areas: {},
  question: {},
  resolved: [],
  changelog: [],
  tasks: [
    { id: 'A', project: 'a', title: 'A', class: 'K', status: 'done', content_min: 60, added_at: iso(50), started: iso(40), delivered: iso(30), done: iso(24), cost: { usd: 1, phases: { build: 0.8, review: 0.2, fix: 0 } } },
  ],
};
const rows = [
  { event: 'done', time: iso(30), agent_id: 'a1', agent_type: 'track', track: 'A', model: 'claude-sonnet-4-5', tokens: { input: 50_000, output: 5_000, cache_read: 0, cache_written: 0 } },
  { event: 'done', time: iso(20), agent_id: 'x1', agent_type: 'general-purpose', track: 'x1', model: 'claude-sonnet-4-5', tokens: { input: 10_000, output: 1_000, cache_read: 0, cache_written: 0 } },
];
const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
const stat = S.statistics(queue, rows);
const sx = SX.sections({ queue, rows, statistics: stat });

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeAll(async () => {
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  w.fetch = async (filePath: string) => {
    if (filePath.startsWith('/api/statistics'))
      return { ok: true, status: 200, json: async () => ({ version: 's1', data: { ...stat, sections: sx, guards: null, timeLogError: null } }) };
    if (filePath.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => ({ error: 'not in this test' }) };
    if (filePath.startsWith('/api/state'))
      return {
        ok: true,
        status: 200,
        json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
      };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js'])
    (0, eval)(clientSource(f));
  // The board scripts run in strict mode: expose the block's drawing function for the state tests.
  (0, eval)(`${clientSource('board/')}\nwindow.__efficiencySectionOf = efficiencySectionOf;`);
  await flush();
  (document.getElementById('show-statistics') as HTMLButtonElement).click();
  await flush();
}, 60_000);

const section = () => document.getElementById('stat-section-efficiency') as HTMLElement | null;

describe('the Efficiency block on the board', () => {
  it('is its own section with one row per figure and the same texts as the server block', () => {
    const s = section();
    expect(s).toBeTruthy();
    expect(s?.querySelector('h3')?.textContent).toBe('Efficiency');
    const table = s?.querySelector('table') as HTMLTableElement;
    const shown = [...table.querySelectorAll('tbody tr.eff-row')];
    expect(shown.map((tr) => tr.getAttribute('data-key'))).toEqual(sx.efficiency.items.map((x: any) => x.key));
    for (const [i, tr] of shown.entries()) expect(tr.children[1].textContent).toBe(sx.efficiency.items[i].text);
    // The unlinked share is its own row, with its tokens.
    const un = table.querySelector('tr.eff-unlinked') as HTMLElement;
    expect(un.children[1].textContent).toMatch(/^\d+(\.\d)? % \(\$\d+\.\d\d of \$\d+\.\d\d at list price\)$/);
    expect(un.children[2].textContent).toContain('tokens');
    // Screen readers: row and column headers; the estimates say so in words.
    expect(table.querySelectorAll('thead th[scope="col"]').length).toBe(3);
    expect(table.querySelector('tr[data-key="costAllIn"] th[scope="row"]')?.textContent).toContain('(estimate)');
    expect(table.querySelector('tr[data-key="firstPass"] th[scope="row"]')?.textContent).not.toContain('(estimate)');
    expect(s?.textContent).toContain('$ is list price from the tokens, not the invoice.');
  });

  it('each "?" is a button that opens and closes its one-line help', () => {
    const toggle = section()?.querySelector('tr[data-key="leadTime"] button.eff-help-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const help = document.getElementById(toggle.getAttribute('aria-controls') as string) as HTMLElement;
    expect(help.hidden).toBe(true);
    expect(toggle.getAttribute('aria-label')).toBe('How Lead time is computed');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(help.hidden).toBe(false);
    expect(help.textContent).toMatch(/added to done.*Exact\./);
    toggle.click();
    expect(help.hidden).toBe(true);
  });

  it('says loading, error and empty in words', () => {
    const w = window as any;
    const text = (e: HTMLElement) => (e.querySelector('[role="status"]') as HTMLElement).textContent;
    const loading = w.__efficiencySectionOf(null, null);
    expect(text(loading)).toBe('Fetching the efficiency figures …');
    expect(loading.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(text(w.__efficiencySectionOf(null, 'HTTP 500'))).toBe('Could not build the efficiency figures: HTTP 500');
    expect(text(w.__efficiencySectionOf({ sections: { efficiency: { error: 'boom' } } }))).toBe('Could not build the efficiency figures: boom.');
    expect(text(w.__efficiencySectionOf({ sections: null }))).toBe('Could not build the efficiency figures (see the board server log).');
    const empty = SX.sections({ queue: { ...queue, tasks: [] }, rows: [], statistics: stat }).efficiency;
    expect(text(w.__efficiencySectionOf({ sections: { efficiency: empty } }))).toBe('No task accepted and no cost measured in the last 28 days yet.');
  });
});
