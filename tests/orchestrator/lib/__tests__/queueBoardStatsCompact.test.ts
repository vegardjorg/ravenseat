/* e2e-ok: builds the Statistics top (tiles, Needs attention, sub-tabs) in jsdom (statistics.js with core.js's el()) */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardStatsCompact.test.ts (BOARD-STATS-COMPACT-1): the top of the Statistics page takes little height.
//   - Needs attention is ONE row of chips: a short label to the eye, the full line in a tooltip (data-tip, keyboard
//     focusable) and to a screen reader in place; past three chips the rest wait behind "+N more" (its tooltip names
//     them, a press shows them); no item -> no row at all; a very long item is cut with an ellipsis (CSS) and whole
//     in the tooltip,
//   - the five key figures are one line each (name and value), the lines under them in the tooltip and read in place,
//   - the Statistics sub-tabs and the Settings tabs share one sticky class (.sticky-tabs) with a background, flush at the
//     top of their scroll box (never under the board's top bar, which sits outside that box).
// The CSS is read as text (tracks start no browser): the checks name the rules the layout rests on.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

const statSource = readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8');
const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
const elSource = /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0];
const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');

/** The declarations of the first rule whose selector is exactly `sel` (no nesting in board.css). */
function rule(sel: string): string {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[1] : '';
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let S: Record<string, any>;
const opened: string[] = [];

beforeAll(() => {
  (globalThis as any).__compactOpened = opened;
  const src = [
    elSource,
    'const store = { getItem: () => null, setItem: () => {} };',
    "const t = { view: 'statistics', stat: { data: null, version: 'v1', error: null } };",
    "const main = document.createElement('main');",
    "const openDecisions = () => globalThis.__compactOpened.push('decisions');",
    statSource,
  ].join('\n');
  (0, eval)(`${src}\n;globalThis.__compact = { attentionStrip, attentionLabel, topRow, statTabList, ATTENTION_SHOWN };`);
  S = (globalThis as any).__compact;
});

const top = {
  costAllIn: { merged: 10, usd: 11.82, total_usd: 118.2, direct_median: 7.5, share_pct: 40, warn: true, warn_pct: 35, previous: 13 },
  waiting: { open: 2, oldest_min: 3000, median: 30, answered: 6, warn: false, oldest_warn: true, oldest_warn_min: 1440 },
  quota: { used_pct: 30, elapsed_pct: 40, pace_pct: 130, warn: true },
  fiveHour: { state: 'ok', used_pct: 42 },
  growing: true,
};
const data = (over: Record<string, any> = {}) => ({
  windowDays: 14,
  keyFigures: { inOut: { in: 1.5, out: 2, net: -0.5 } },
  flow: { rightFirstTime: { rate_pct: 80, right: 8, merged: 10 } },
  sections: { top: { ...top, ...over } },
});
const quiet = () => data({ costAllIn: { ...top.costAllIn, warn: false }, waiting: { ...top.waiting, oldest_warn: false }, quota: { ...top.quota, warn: false }, growing: false });

describe('Needs attention: one row of chips (BOARD-STATS-COMPACT-1)', () => {
  it('no item fires: no row and no empty space (nothing is drawn)', () => {
    expect(S.attentionStrip(quiet())).toBeNull();
  });

  it('each chip shows a short label, keeps the full line in its tooltip and for a screen reader, and is focusable', () => {
    const strip = S.attentionStrip(data()) as HTMLElement;
    const chips = [...strip.querySelectorAll('.stat-attention-chip:not(.stat-attention-rest)')];
    expect(chips).toHaveLength(4);
    const label = chips[0].querySelector('.stat-attention-label')!;
    expect(label.getAttribute('tabindex')).toBe('0');
    expect(label.getAttribute('data-tip')).toBe('Quota pace 130 %: at this rate the weekly quota runs out before it resets.');
    expect(label.querySelector('[aria-hidden="true"]')!.textContent).toBe('Quota pace 130 %');
    expect(label.querySelector('.hidden-for-eye')!.textContent).toBe(label.getAttribute('data-tip'));
    expect(chips.map((c) => c.querySelector('[aria-hidden="true"]')!.textContent)).toEqual([
      'Quota pace 130 %',
      'Queue grows 2 weeks',
      'Question waits 2.1 d',
      'Orchestrator 40 % of cost',
    ]);
    // The link keeps its accessible name ("Open Decisions" is what the board QA flow presses).
    const open = chips[2].querySelector('button')!;
    expect(open.getAttribute('aria-label')).toBe('Open Decisions');
    open.click();
    expect(opened).toContain('decisions');
  });

  it('past three chips the rest fold into "+N more": its tooltip names them, a press shows them and the row wraps', () => {
    const strip = S.attentionStrip(data()) as HTMLElement;
    document.body.append(strip);
    const chips = [...strip.querySelectorAll<HTMLElement>('.stat-attention-chip:not(.stat-attention-rest)')];
    expect(S.ATTENTION_SHOWN).toBe(3);
    expect(chips.map((c) => c.hidden)).toEqual([false, false, false, true]);
    const more = strip.querySelector<HTMLButtonElement>('.stat-attention-more')!;
    expect(more.textContent).toBe('+1 more');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('data-tip')).toBe('Also: Orchestrator 40 % of cost');
    more.click();
    expect(chips[3].hidden).toBe(false);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(strip.classList.contains('is-all')).toBe(true);
    // A redraw keeps it open; a second press folds it again.
    const again = S.attentionStrip(data()) as HTMLElement;
    expect(again.classList.contains('is-all')).toBe(true);
    more.click();
    expect(chips[3].hidden).toBe(true);
    expect(S.attentionStrip(data()).classList.contains('is-all')).toBe(false);
    strip.remove();
  });

  it('a very long item: the label is cut by an ellipsis on one line, the whole text stays in the tooltip', () => {
    const long = { text: `${'word '.repeat(60)}end`, tab: 'cost' };
    expect(S.attentionLabel(long)).toBe(long.text);
    expect(S.attentionLabel({ text: 'A thing 12 %: why it matters.', tab: 'cost' })).toBe('A thing 12 %');
    expect(rule('.stat-attention-label')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.stat-attention-label')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.stat-attention-chip')).toMatch(/max-width:/);
    expect(rule('.stat-attention-chip')).toMatch(/min-width:\s*0/);
    // One row: the list does not wrap until "+N more" opens it.
    expect(rule('.stat-attention-list')).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule('.stat-attention.is-all .stat-attention-list')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.stat-attention-chip[hidden]')).toMatch(/display:\s*none/);
  });
});

describe('the five key figures: one compact line each', () => {
  it('name and value to the eye; the lines under them in the tooltip (focusable) and read in place', () => {
    const tiles = [...(S.topRow(data()) as HTMLElement).querySelectorAll<HTMLElement>('.tile')];
    expect(tiles).toHaveLength(5);
    for (const t of tiles) {
      expect(t.getAttribute('tabindex')).toBe('0');
      const tip = t.getAttribute('data-tip')!;
      expect(tip.startsWith(t.querySelector('.tile-name')!.textContent!)).toBe(true);
      for (const u of t.querySelectorAll('.tile-under')) {
        expect(u.classList.contains('hidden-for-eye')).toBe(true);
        expect(tip).toContain(u.textContent!);
      }
    }
    expect(tiles[0].getAttribute('data-tip')).toBe('Cost per merged task: all in · direct median $7.50 · orchestrator 40 % · ↓ $13.00 the 14 days before');
  });

  it('the CSS holds a tile to one 20 px line with 4 px padding (about 30 px, a quarter of the old tile)', () => {
    const tile = rule('.tile');
    expect(tile).toMatch(/display:\s*flex/);
    expect(tile).toMatch(/padding:\s*var\(--distance-xs\)/);
    expect(rule('.tile-value')).toMatch(/line-height:\s*20px/);
    expect(rule('.tile-value')).toMatch(/font-size:\s*var\(--text-sm\)/);
    expect(rule('.tile-name')).toMatch(/line-height:\s*20px/);
    expect(rule('.tile-name')).toMatch(/text-overflow:\s*ellipsis/);
    expect(css).not.toMatch(/\.tile-value\s*\{[^}]*--text-(lg|xl)/);
  });
});

describe('the sticky tab rows (Statistics sub-tabs, Settings tabs)', () => {
  it('the Statistics sub-tabs carry the shared class', () => {
    const list = S.statTabList('cost') as HTMLElement;
    expect(list.classList.contains('sticky-tabs')).toBe(true);
    expect(list.classList.contains('stat-tabs')).toBe(true);
  });

  it('one sticky rule: flush at the top of its scroll box, with a background, set for the Statistics page and the panel', () => {
    const r = rule('.sticky-tabs');
    expect(r).toMatch(/position:\s*sticky/);
    expect(r).toMatch(/top:\s*calc\(-1 \* var\(--sticky-pad, 0px\)\)/);
    expect(r).toMatch(/background:\s*var\(--sticky-bg/);
    expect(r).toMatch(/z-index:/);
    // The scroll boxes: the Statistics page (.board, below the top bar) and the side panel, each with its own padding.
    expect(rule('.board.statistics')).toMatch(/padding:\s*var\(--distance-lg\)/);
    expect(css).toMatch(/\.board\.statistics\s*\{\s*--sticky-pad:\s*var\(--distance-lg\);\s*--sticky-bg:\s*var\(--color-surface-container-low\);/);
    expect(css).toMatch(/\.panel\s*\{\s*--sticky-pad:\s*var\(--distance-lg\);\s*--sticky-bg:\s*var\(--color-surface\);/);
    // The board is its own scroll box, so a sticky row inside it never goes under the top bar above it.
    expect(rule('.board')).toMatch(/overflow:\s*auto/);
  });
});
