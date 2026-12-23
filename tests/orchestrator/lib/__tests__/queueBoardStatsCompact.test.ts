// =============================================================
// queueBoardStatsCompact.test.ts (BOARD-STATS-COMPACT-1): the top of the Statistics page takes little height.
//   - Needs attention: no item -> no row at all; else one chip per item with its link (the whole lines are in
//     boardStatsPhone.test.ts),
//   - the five key figures are one line each (name and value; a long name wraps), the lines under them in the tooltip and
//     read in place,
//   - the Statistics sub-tabs and the Settings tabs share one sticky class (.sticky-tabs) with a background, flush at the
//     top of their scroll box (never under the board's top bar, which sits outside that box).
// A unit file: statistics.js runs with a stub `el` (a plain tree), no DOM and no process. The CSS is read as text (tracks
// start no browser): the checks name the rules the layout rests on.
// =============================================================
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

let S: Record<string, any>;
const opened: string[] = [];

/** statistics.js on its own, with the given `el`; each call has its own module state. */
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
    `${source}\nreturn { attentionStrip, topRow, statTabList };`,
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
const chipsOf = (strip: Node) => all(strip, (x) => x.tag === 'li');

describe('Needs attention: one chip per item', () => {
  it('no item fires: no row and no empty space (nothing is drawn)', () => {
    expect(S.attentionStrip(quiet())).toBeNull();
  });

  it('each chip shows its whole line and keeps its link', () => {
    const chips = chipsOf(S.attentionStrip(data()));
    expect(chips.map((c) => text(byClass(c, 'stat-attention-label')[0]))).toEqual([
      'Quota pace 130 %: at this rate the weekly quota runs out before it resets.',
      'More tasks added than done two weeks running: the queue grows.',
      'An owner question has waited 2.1 d (the warning is at 24.0 h).',
      'The orchestrator is 40 % of all measured cost (the warning is at 35 %).',
    ]);
    // The link keeps its accessible name ("Open Decisions" is what the board QA flow presses).
    const open = all(chips[2], (x) => x.tag === 'button')[0];
    expect(open.attr['aria-label']).toBe('Open Decisions');
    expect(open.attr['data-tip']).toBe('Open Decisions');
    open.attr.onclick();
    expect(opened).toContain('decisions');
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
    // A long name wraps between words; the value drops under it only when the longest word does not fit beside it.
    expect(rule('.tile-name')).toMatch(/flex:\s*1 1 min-content/);
    expect(tile).toMatch(/flex-wrap:\s*wrap/);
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
