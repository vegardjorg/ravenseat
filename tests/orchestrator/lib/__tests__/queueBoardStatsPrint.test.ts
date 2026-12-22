// =============================================================
// queueBoardStatsPrint.test.ts: the rules of the Statistics report that need no page (STATS-PRINT-1, board/statsPrint.js).
//   - loadPrintParts: every part of the chosen window through lazyParts, asked again while a newer count is built,
//   - printIsEmpty: a window with nothing in it, never one with a failed part,
//   - printCss: A4 portrait, the title on every page, and a title that cannot end its CSS string.
// The document and the button (the print call and its fallbacks) need the DOM: queueBoardStatsS1.test.ts.
// A unit file: lazyParts.js and statsPrint.js run alone, no DOM and no process.
// =============================================================
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

const file = (f: string) => readFileSync(join(CLIENT, 'board', f), 'utf8');
// eslint-disable-next-line no-new-func
const P = new Function(`${file('lazyParts.js')}\n${file('statsPrint.js')}\nreturn { printCss, printIsEmpty, loadPrintParts, PRINT_TRIES };`)() as Record<string, any>;
const NAMES = ['summary', 'cost', 'flow', 'quality', 'machine'];

describe('loadPrintParts: every part of the chosen window', () => {
  it('asks all five parts of the window, and keeps the reason of the one that failed', async () => {
    const urls: string[] = [];
    const api = async (url: string) => {
      urls.push(url);
      if (url.includes('part=flow')) throw new Error('down');
      return { version: 'v', data: { url } };
    };
    const parts = await P.loadPrintParts(28, { api });
    expect(urls).toEqual(NAMES.map((n) => `/api/statistics?days=28&part=${n}`));
    expect(parts.flow).toMatchObject({ data: null, error: 'down' });
    expect(parts.machine.data.url).toContain('part=machine');
  });

  it('asks again while a newer count is built, and stops at the limit', async () => {
    let round = 0;
    const wait = vi.fn(async () => void round++);
    const api = async () => ({ version: `v${round}`, data: { round }, updating: round < 2 });
    expect((await P.loadPrintParts(14, { api, wait })).cost).toMatchObject({ data: { round: 2 }, updating: false });
    wait.mockClear();
    const parts = await P.loadPrintParts(14, { api: async () => ({ version: 'v', data: {}, updating: true }), wait });
    expect(wait).toHaveBeenCalledTimes(P.PRINT_TRIES);
    expect(parts.cost.updating).toBe(true);
  });
});

describe('printIsEmpty: nothing at all in the window', () => {
  const parts = (over: Record<string, unknown> = {}) => ({
    ...Object.fromEntries(NAMES.map((n) => [n, { data: { costPerDay: [{ usd: 0 }], donePerDay: [{ sum: 0 }], inOutPerDay: [{ in: 0 }], sections: {} } }])),
    ...over,
  });
  it('is true without cost, tasks and checks; a figure in any part or a failed part makes it false', () => {
    expect(P.printIsEmpty(parts())).toBe(true);
    expect(P.printIsEmpty(parts({ cost: { data: { costPerDay: [{ usd: 0, orchestrator: 2 }] } } }))).toBe(false);
    expect(P.printIsEmpty(parts({ flow: { data: { inOutPerDay: [{ in: 1 }] } } }))).toBe(false);
    expect(P.printIsEmpty(parts({ quality: { data: { sections: { quality: { gates: { runs: 3 } } } } } }))).toBe(false);
    expect(P.printIsEmpty(parts({ machine: { data: { sections: { machine: { gateWait: [{ n: 1 }] } } } } }))).toBe(false);
    expect(P.printIsEmpty(parts({ cost: { data: null, error: 'x' } }))).toBe(false);
  });
});

describe('printCss: the page', () => {
  it('is A4 portrait with unbroken cards, and the title cannot end its CSS string', () => {
    const css = P.printCss('a"; } body { x: "\\');
    expect(css).toContain('size: A4 portrait');
    expect(css).toContain('break-inside: avoid');
    expect(css).toContain('content: "a\\22 ; } body { x: \\22 \\5c "; }');
  });
});
