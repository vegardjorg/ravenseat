// =============================================================
// queueBoardStatsCompact.test.ts (BOARD-STATS-COMPACT-1): the top of the Statistics page takes little height.
//   - Needs attention is ONE row of chips: a short label to the eye, the full line in a tooltip (data-tip, keyboard
//     focusable) and to a screen reader in place; past three chips the rest wait behind "+N more" (its tooltip names
//     them, a press shows them); no item -> no row at all; a very long item is cut with an ellipsis (CSS) and whole
//     in the tooltip,
//   - the five key figures are one line each (name and value), the lines under them in the tooltip and read in place,
//   - the Statistics sub-tabs and the Settings tabs share one sticky class (.sticky-tabs) with a background, flush at the
//     top of their scroll box (never under the board's top bar, which sits outside that box).
// A unit file: statistics.js runs with a stub `el` (a plain tree), only the "+N more" press in jsdom, and no process. The
// CSS is read as text (tracks start no browser): the checks name the rules the layout rests on.
// =============================================================
// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const css = readFileSync(join(root, 'board.css'), 'utf8');

/** The stylesheet's top-level rules as [selectors, declarations] (no comments, no @media or other at-rule blocks). */
function topRules(sheet: string): [string[], string][] {
  const out: [string[], string][] = [];
  let depth = 0;
  let from = 0;
  let head = '';
  const s = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{' && depth++ === 0) {
      head = s.slice(from, i).split(';').pop()!.trim();
      from = i + 1;
    } else if (s[i] === '}' && --depth === 0) {
      if (!head.startsWith('@')) out.push([head.split(',').map((x) => x.trim().replace(/\s+/g, ' ')), s.slice(from, i)]);
      from = i + 1;
    }
  }
  return out;
}
/**
 * What the stylesheet says for exactly the selector `sel`: every top-level rule that lists it, the last declaration of a
 * property winning as in the cascade, so a later rule that overrides one of the checked values is seen.
 */
function rule(sel: string, sheet = css): string {
  const props = new Map<string, string>();
  for (const [selectors, body] of topRules(sheet)) {
    if (!selectors.includes(sel)) continue;
    for (const d of body.split(';')) {
      const i = d.indexOf(':');
      if (i > 0) props.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
  }
  return [...props].map(([k, v]) => `${k}: ${v};`).join(' ');
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Node = { tag: string; attr: Record<string, any>; children: (Node | string)[]; hidden?: boolean; append: (...c: unknown[]) => void };
const flat = (children: unknown[]) => (children.flat(Infinity) as (Node | string)[]).filter((c) => c != null && (c as unknown) !== false);
const el = (tag: string, attr: Record<string, any> | null, ...children: unknown[]): Node => {
  const n: Node = { tag, attr: attr ?? {}, children: flat(children), append: (...c: unknown[]) => n.children.push(...flat(c)) };
  return n;
};
const all = (n: Node | string, ok: (x: Node) => boolean): Node[] =>
  typeof n === 'string' ? [] : [...(ok(n) ? [n] : []), ...n.children.flatMap((c) => all(c, ok))];
const cls = (n: Node, c: string) => String(n.attr.class ?? '').split(' ').includes(c);
const byClass = (n: Node, c: string) => all(n, (x) => cls(x, c));
const text = (n: Node | string): string => (typeof n === 'string' ? n : String(n.attr.text ?? '') + n.children.map(text).join(''));
const isHidden = (n: Node) => (n.hidden ?? n.attr.hidden) === true;

let S: Record<string, any>;
const opened: string[] = [];

/** statistics.js on its own, with the given `el`; each call has its own module state ("+N more" pressed or not). */
const load = (elOf: unknown): Record<string, any> =>
  // eslint-disable-next-line no-new-func
  new Function(
    'el',
    'toggletip',
    'store',
    't',
    'openDecisions',
    'getStatistics',
    'window',
    'document',
    `${source}\nreturn { attentionStrip, attentionLabel, topRow, statTabList, ATTENTION_SHOWN };`,
  )(
    elOf,
    (id: string) => el('button', { class: 'room-help', 'data-toggletip-id': id }),
    { getItem: () => null, setItem: () => {} },
    { stat: { data: null, version: 'v1', error: null } },
    () => opened.push('decisions'),
    () => {},
    { addEventListener: () => {} },
    { addEventListener: () => {}, getElementById: () => null },
  ) as Record<string, any>;
beforeEach(() => {
  S = load(el);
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
const quiet = () =>
  data({ costAllIn: { ...top.costAllIn, warn: false }, waiting: { ...top.waiting, oldest_warn: false }, quota: { ...top.quota, warn: false }, growing: false });
const chipsOf = (strip: Node) => all(strip, (x) => x.tag === 'li' && !cls(x, 'stat-attention-rest'));
const visibleLabel = (chip: Node) => text(all(chip, (x) => x.attr['aria-hidden'] === 'true')[0]);

describe('Needs attention: one row of chips (BOARD-STATS-COMPACT-1)', () => {
  it('no item fires: no row and no empty space (nothing is drawn)', () => {
    expect(S.attentionStrip(quiet())).toBeNull();
  });

  it('each chip shows a short label, keeps the full line in its tooltip and for a screen reader, and is focusable', () => {
    const chips = chipsOf(S.attentionStrip(data()));
    expect(chips).toHaveLength(4);
    const label = byClass(chips[0], 'stat-attention-label')[0];
    expect(label.attr.tabindex).toBe('0');
    expect(label.attr['data-tip']).toBe('Quota pace 130 %: at this rate the weekly quota runs out before it resets.');
    expect(text(byClass(label, 'hidden-for-eye')[0])).toBe(label.attr['data-tip']);
    expect(chips.map(visibleLabel)).toEqual(['Quota pace 130 %', 'Queue grows 2 weeks', 'Question waits 2.1 d', 'Orchestrator 40 % of cost']);
    // The link keeps its accessible name ("Open Decisions" is what the board QA flow presses).
    const open = all(chips[2], (x) => x.tag === 'button')[0];
    expect(open.attr['aria-label']).toBe('Open Decisions');
    expect(open.attr['data-tip']).toBe('Open Decisions');
    open.attr.onclick();
    expect(opened).toContain('decisions');
  });

  it('past three chips the rest fold into "+N more": its tooltip names them, a press shows them and a redraw keeps it', () => {
    const strip = S.attentionStrip(data());
    const chips = chipsOf(strip);
    expect(S.ATTENTION_SHOWN).toBe(3);
    expect(chips.map(isHidden)).toEqual([false, false, false, true]);
    const more = byClass(strip, 'stat-attention-more')[0];
    expect(text(more)).toBe('+1 more');
    expect(more.attr['aria-expanded']).toBe('false');
    expect(more.attr['data-tip']).toBe('Also: Orchestrator 40 % of cost');
  });

  it('a press on the real button shows the rest, a redraw keeps it, a second press folds it again (jsdom)', () => {
    const core = readFileSync(join(root, 'board', 'core.js'), 'utf8');
    // eslint-disable-next-line no-new-func
    const realEl = new Function('document', `${/\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)![0]}\nreturn el;`)(document);
    const D = load(realEl);
    const draw = () => D.attentionStrip(data()) as HTMLElement;
    const seen = (strip: HTMLElement) => [...strip.querySelectorAll<HTMLElement>('li:not(.stat-attention-rest)')].map((c) => !c.hidden);
    const strip = draw();
    const more = strip.querySelector<HTMLButtonElement>('.stat-attention-more')!;
    expect(seen(strip)).toEqual([true, true, true, false]);
    more.click();
    expect(seen(strip)).toEqual([true, true, true, true]);
    expect([more.getAttribute('aria-expanded'), more.textContent, strip.classList.contains('is-all')]).toEqual(['true', 'Show less', true]);
    // The row of the next poll is open too (it wraps: .is-all).
    expect(seen(draw())).toEqual([true, true, true, true]);
    expect(draw().classList.contains('is-all')).toBe(true);
    more.click();
    expect(seen(strip)).toEqual([true, true, true, false]);
    expect([more.getAttribute('aria-expanded'), more.textContent, strip.classList.contains('is-all')]).toEqual(['false', '+1 more', false]);
    expect(seen(draw())).toEqual([true, true, true, false]);
  });

  it('three or fewer items: no "+N more"', () => {
    const strip = S.attentionStrip(data({ costAllIn: { ...top.costAllIn, warn: false } }));
    expect(chipsOf(strip)).toHaveLength(3);
    expect(byClass(strip, 'stat-attention-more')).toEqual([]);
  });

  it('a very long item: the label is cut by an ellipsis on one line, the whole text stays in the tooltip', () => {
    const long = { text: `${'word '.repeat(60)}end`, tab: 'cost' };
    expect(S.attentionLabel(long)).toBe(long.text);
    expect(S.attentionLabel({ text: 'A thing 12 %: why it matters.', tab: 'cost' })).toBe('A thing 12 %');
    expect(S.attentionLabel({ text: 'A thing waited 2 d (the warning is at 1 d).', tab: 'cost' })).toBe('A thing waited 2 d');
    expect(rule('.stat-attention-label')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.stat-attention-label')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.stat-attention-chip')).toMatch(/max-width:/);
    expect(rule('.stat-attention-chip')).toMatch(/min-width:\s*0/);
    // One row: the title and the list side by side, and the list does not wrap until "+N more" opens it.
    expect(rule('.stat-attention')).toMatch(/display:\s*flex/);
    expect(rule('.stat-attention-list')).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule('.stat-attention.is-all .stat-attention-list')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.stat-attention-chip[hidden]')).toMatch(/display:\s*none/);
  });
});

describe('the five key figures: one compact line each', () => {
  it('name and value to the eye; the lines under them in the tooltip (focusable) and read in place', () => {
    const tiles = byClass(S.topRow(data()), 'tile');
    expect(tiles).toHaveLength(5);
    for (const t of tiles) {
      expect(t.attr.tabindex).toBe('0');
      const tip = String(t.attr['data-tip']);
      expect(tip.startsWith(text(byClass(t, 'tile-name')[0]))).toBe(true);
      for (const u of byClass(t, 'tile-under')) {
        expect(cls(u, 'hidden-for-eye')).toBe(true);
        expect(tip).toContain(text(u));
      }
    }
    expect(tiles[0].attr['data-tip']).toBe('Cost per merged task: all in · direct median $7.50 · orchestrator 40 % · ↓ $13.00 the 14 days before');
    // The Open questions tile's link keeps its name for a screen reader and in its tooltip.
    const link = byClass(tiles[3], 'tile-link')[0];
    expect(link.attr['aria-label']).toBe('Open Decisions');
  });

  it('a figure past its limit keeps the warn tone, and its tooltip says so in words; a quiet one has neither', () => {
    const warned = byClass(S.topRow(data({ waiting: { ...top.waiting, warn: true } })), 'tile-warn');
    expect(warned.map((x) => String(x.attr['data-tip']))).toEqual([
      expect.stringMatching(/^Done vs added per day: .*More added than done two weeks running\.$/),
      expect.stringMatching(/^Open questions: oldest waits 2\.1 d/),
      expect.stringMatching(/^Quota: .*At this pace the quota runs out before it resets\.$/),
    ]);
    expect(byClass(S.topRow(quiet()), 'tile-warn')).toEqual([]);
  });

  it('the CSS check sees a later rule that overrides a value, and leaves @media blocks out', () => {
    const sheet = '.a, .b { top: 0; left: 1px }\n@media print { .a { top: 9px; } }\n/* .a { top: 8px } */\n.a { top: 5px; }';
    expect(rule('.a', sheet)).toBe('top: 5px; left: 1px;');
    expect(rule('.b', sheet)).toBe('top: 0; left: 1px;');
    expect(rule('.c', sheet)).toBe('');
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
    const list = S.statTabList('cost');
    expect(cls(list, 'sticky-tabs')).toBe(true);
    expect(cls(list, 'stat-tabs')).toBe(true);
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
