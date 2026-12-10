/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardPrompts.test.ts (PERM-1B): the "Permission prompts in the main session" card in the Statistics tab. The server
// (queue-board/data/statistics.mjs boardPrompts) counts the permission-prompt rows per hour of main-session work over the
// Statistics window (lib/eventStatistics.js promptStatistics, the same as `ravenseat stats prompts`); the board only shows
// them. Two prompt rows and one session row in the same clock hour read as 2 per hour.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const S = require('../queueStatistics.js');

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const HOUR = 3_600_000;
const now = Date.now();
// The start of a clock hour two hours back, so the three rows share one hour and lie inside the window.
const hourStart = Math.floor(now / HOUR) * HOUR - 2 * HOUR;
const at = (min: number) => new Date(hourStart + min * 60_000).toISOString();
const rows = [
  { time: at(5), event: 'session', session: 'fake-session', cost_usd: 1 },
  { time: at(10), event: 'permission-prompt', tool: 'Bash', first: 'git push', mode: 'default' },
  { time: at(40), event: 'permission-prompt', tool: 'Bash', first: 'git push', mode: 'acceptEdits' },
  { time: new Date(now - 30 * 86_400_000).toISOString(), event: 'permission-prompt', tool: 'Bash', first: 'rm', mode: 'default' }, // outside
  { time: at(20), event: 'load', command: 'fill' }, // another event: not work, not a prompt
];

const queue = { limits: {}, projects: {}, areas: {}, tasks: [], question: {}, resolutions: {}, changelog: [] };
const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
let prompts: any = null;

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeAll(async () => {
  const data = await import('../../queue-board/data/statistics.mjs');
  prompts = data.boardPrompts(rows, { now });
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
      return { ok: true, status: 200, json: async () => ({ version: 's1', data: { ...S.statistics(queue, []), timeLogError: null, prompts } }) };
    if (filePath.startsWith('/api/state'))
      return {
        ok: true,
        status: 200,
        json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
      };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'])
    (0, eval)(clientSource(f));
  await flush();
}, 60_000);

describe('Statistics: permission prompts in the main session (PERM-1B)', () => {
  it('the server counts two prompt rows and a session row in one hour as 2 per hour, over the Statistics window', () => {
    expect(prompts).toMatchObject({
      prompts: 2,
      work_hours: 1,
      per_hour: 2,
      by_tool: [{ tool: 'Bash', n: 2 }],
      by_first: [{ first: 'git push', n: 2 }],
      by_mode: { default: 1, acceptEdits: 1 },
      days: S.WINDOW_DAYS,
    });
  });

  it('the Statistics tab shows the card with 2 per hour and the breakdown', async () => {
    (document.getElementById('show-statistics') as HTMLButtonElement).click();
    await flush();
    const card = document.querySelector('[aria-labelledby="prompt-stat-title"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.querySelector('h4')?.textContent).toBe(`Permission prompts in the main session, last ${S.WINDOW_DAYS} days`);
    expect(card.querySelector('.prompt-per-hour')?.textContent).toBe('2 per hour: 2 prompts in 1 hour of main-session work.');
    const cells = [...card.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
    expect(cells).toEqual([
      ['Tool', 'Bash', '2'],
      ['First word', 'git push', '2'],
      ['Mode', 'acceptEdits', '1'],
      ['Mode', 'default', '1'],
    ]);
  });
});
