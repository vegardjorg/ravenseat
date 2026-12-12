/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardDialogNights.test.ts: "How long do dialogs wait at night?" on the Statistics tab (AUTO-3b).
//
// What the tests prove, from a seeded time log (a temp file, never the real one):
//   - the server's time log reader (queue-board/data/statistics.mjs timeLogRows) keeps the dialog-wait rows apart and
//     drops the other events, so lib/dialogNights.js gets exactly them,
//   - the board draws one bar per night with the minutes, a tip with waits and alerts, and the totals in words,
//   - no waits gives an empty line in words, and a figure the server left out (null) gives no card.
// The whole board runs in jsdom with a mock server (no network), as in queueBoardEfficiency.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
const DN = require('../../../../plugin/scripts/orchestrator/lib/dialogNights.js');
const DA = require('../../../../plugin/scripts/orchestrator/lib/dialogAlert.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const MIN = 60_000;
// A fixed clock and zone for the aggregation, so the nights are known; the board only draws what it gets.
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const OPTION = { nightWindow: '23-06', now: NOW, tz: 'UTC' };
const wait = (startIso: string, minutes: number, alerted = false) => {
  const start = Date.parse(startIso);
  return DA.endRow({ start, kind: 'permission_prompt', who: 'main' }, start + minutes * MIN, { alerted, capped: false });
};
const seeded = [
  { event: 'gate', time: '2026-12-09T20:00:00.000Z', kind: 'quick', ok: true },
  wait('2026-12-09T23:30:00.000Z', 20, true),
  wait('2026-12-10T02:00:00.000Z', 10),
  wait('2026-12-08T01:00:00.000Z', 15),
  wait('2026-12-09T12:00:00.000Z', 30), // daytime: no minutes at night
  { event: 'done', time: '2026-12-09T21:00:00.000Z', agent_id: 'a1', agent_type: 'track', track: 'A' },
];

const queue = { limits: { nightWindow: '23-06' }, projects: {}, areas: {}, question: {}, resolved: [], changelog: [], tasks: [] };
const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
const stat = S.statistics(queue, []);
let dialogRows: any[] = [];
let dn: any = null;
let folder = '';

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeAll(async () => {
  // The seeded time log, read by the server's own reader.
  folder = mkdtempSync(join(tmpdir(), 'dialog-nights-'));
  const timeLog = join(folder, 'times.jsonl');
  writeFileSync(timeLog, seeded.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const mod = await import(pathToFileURL(join(CLIENT, 'data', 'statistics.mjs')).href);
  const data = mod.statisticsData({ ROOT: folder, REAL: { FOLDER: folder }, TIME_LOG: timeLog });
  dialogRows = data.timeLogRows().dialogs;
  dn = DN.dialogNights(dialogRows, OPTION);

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
      return { ok: true, status: 200, json: async () => ({ version: 's1', data: { ...stat, sections: null, guards: null, timeLogError: null, dialogNights: dn } }) };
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
  (0, eval)(`${clientSource('board/')}\nwindow.__dialogNightsGraph = dialogNightsGraph;`);
  await flush();
  (document.getElementById('show-statistics') as HTMLButtonElement).click();
  await flush();
}, 60_000);

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

const card = () => document.querySelector('figure[data-figure="dialog-nights"]') as HTMLElement | null;

describe('dialog minutes per night on the Statistics tab', () => {
  it('the server reader keeps only the dialog-wait rows of the time log', () => {
    expect(dialogRows).toHaveLength(4);
    expect(dialogRows.every((r) => r.event === DN.EVENT)).toBe(true);
    expect(dn).toMatchObject({ nightWindow: '23-06', minutes: 45, waits: 3, alerted: 1, skipped: 0 });
  });

  it('draws one bar per night with the totals in words', () => {
    const c = card();
    expect(c).toBeTruthy();
    expect(c?.closest('#stat-section-flow')).toBeTruthy();
    expect(c?.querySelector('figcaption')?.textContent).toBe('How long do dialogs wait at night?');
    expect(c?.querySelectorAll('svg rect.s-night').length).toBe(dn.perNight.filter((p: any) => p.minutes > 0).length);
    const tips = [...(c?.querySelectorAll('svg title') ?? [])].map((t) => t.textContent);
    expect(tips).toContain('Night of 09.12: 30 min waiting, 2 wait(s), 1 with an alert');
    expect(c?.querySelector('.graph-remark')?.textContent).toBe('45 min over 3 wait(s); 1 got an alert.');
    expect(c?.textContent).toContain('notify.afterMin');
  });

  it('says so in words with no waits, and leaves the card out without the figure', () => {
    const w = window as any;
    const empty = w.__dialogNightsGraph(DN.dialogNights([], OPTION));
    expect(empty.querySelector('p.empty')?.textContent).toBe('No dialog waited inside the night window 23-06 in the last 14 nights.');
    expect(w.__dialogNightsGraph(null)).toBeNull();
  });
});
