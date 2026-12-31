// =============================================================
// queueBoardScale.test.ts: the font and spacing scale in queueBoard and the pure rules for emptyState and stale data
// (scripts/orchestrator/queue-board/).
//
// Render tests do not work here, so the tests read board.css as text and prove that:
//   - the number of raw px values in font and spacing does not slide back (the threshold is the count after the cleanup;
//     lower it when more become tokens, never raise it),
//   - no font is below the floor of 12 px, and no weight is 700 (only 400 and 600 are used),
//   - reduced motion, forced colors and the touch targets on touch screens have their rules.
// a11y.js is tested directly: emptyReason and stale/staleText.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const css = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board.css'),
  'utf8',
);

// eslint-disable-next-line @typescript-eslint/no-require-imports
const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as {
  emptyReason: (a: {
    text: string;
    searchHides?: boolean;
    search?: string;
    filters?: number;
    selection?: string | null;
  }) => { text: string; action: 'search' | 'filter' | 'selection' | null; label: string | null };
  STALE_MS: number;
  stale: (fetchedMs: number, nowMs: number, limit?: number) => boolean;
  staleText: (fetched: Date) => string;
};

/** The declarations in the file (property and val), without comments. */
function declarations(): { prop: string; val: string }[] {
  const without = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { prop: string; val: string }[] = [];
  for (const m of without.matchAll(/(?:^|[{;\s])([a-z-]+)\s*:\s*([^;{}]+);/g))
    out.push({ prop: m[1], val: m[2].trim() });
  return out;
}

/** Raw px in font (font-size) and in spacing (padding, margin, gap). */
function rawPx() {
  let font = 0;
  let distance = 0;
  for (const { prop, val } of declarations()) {
    const px = (val.match(/\b\d+px\b/g) ?? []).length;
    if (prop === 'font-size') font += px;
    if (/^(padding|margin|gap|row-gap|column-gap)/.test(prop)) distance += px;
  }
  return { font, distance };
}

// After: one raw font (the speech bubble at the top, the mascot owns it) and 18 raw spacings
// (hairlines of 1 and 2 px, top grid and mascot, and the space under the selection line). The negative margin on
// .mark-box is gone: the checkbox is absolutely positioned now.
// Before: 80 raw font values and 140 raw spacings.
const THRESHOLD = { font: 1, distance: 18 };

describe('scale', () => {
  it('raw px in font and spacing does not slide back', () => {
    const n = rawPx();
    expect(n.font).toBeLessThanOrEqual(THRESHOLD.font);
    expect(n.distance).toBeLessThanOrEqual(THRESHOLD.distance);
  });

  it('no font below the floor of 12 px', () => {
    for (const { prop, val } of declarations())
      if (prop === 'font-size' && /^\d+px$/.test(val))
        expect(parseInt(val, 10)).toBeGreaterThanOrEqual(12);
    // The size tokens too: nearly every font-size is one of them.
    const tokens = [...css.matchAll(/--text-[a-z]+:\s*(\d+)px;/g)].map((m) => Number(m[1]));
    expect(tokens.length).toBeGreaterThanOrEqual(5);
    expect(Math.min(...tokens)).toBeGreaterThanOrEqual(12);
  });

  it('no misspelled flex-base (the browser ignores it; flex-basis is the property)', () => {
    expect(declarations().filter((d) => d.prop === 'flex-base')).toEqual([]);
  });

  it('only weight 400 and 600 (the two weights that are loaded)', () => {
    for (const { prop, val } of declarations())
      if (prop === 'font-weight') expect(['400', '600', 'inherit', 'normal']).toContain(val);
  });
});

describe('motion, forced colors and touch targets', () => {
  it('reduced motion turns off smooth scrolling, transitions and animations', () => {
    const block = css.match(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{([^}]*)\}/,
    );
    expect(block).not.toBeNull();
    expect(block![1]).toMatch(/scroll-behavior: auto !important/);
    expect(block![1]).toMatch(/transition: none !important/);
    expect(block![1]).toMatch(/animation: none !important/);
  });

  it('forced colors give marked, selected and the active tab a visible outline', () => {
    const i = css.indexOf('@media (forced-colors: active)');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, css.indexOf('@media (pointer: coarse)', i));
    for (const sel of ['.summary.marked', '.summary.chain-selected', ".toggles-button[aria-selected='true']"])
      expect(block).toContain(sel);
    expect(block).toMatch(/outline: \d+px solid Highlight/);
  });

  it('touch screen: fold buttons, toggles, search and clickable badges are at least 44 px', () => {
    const i = css.indexOf('@media (pointer: coarse)');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, css.indexOf('}', css.indexOf('min-height', i)) + 1);
    // The section folds (Blocked, Proposed, Batch queue) are buttons since board step B25 (were details > summary).
    for (const sel of ['.fold-button', '.toggles-button', '.search', 'button.badge'])
      expect(block).toContain(sel);
    expect(block).toContain('min-height: 44px');
  });


  it('touch screen: every .button and the icon button keep a 44 px target', () => {
    const i = css.indexOf('@media (pointer: coarse)');
    // The whole media block: it ends at the first closing brace at the start of a line.
    const block = css.slice(i, css.slice(i).search(/\r?\n\}/) + i);
    expect(block).toMatch(/(^|[\s,])\.button(?=[\s,])/);
    expect(block).toContain('min-height: 44px');
    const icon = block.match(/\.button-icon \{([^}]*)\}/);
    expect(icon).not.toBeNull();
    expect(icon![1]).toMatch(/width: 44px;/);
    expect(icon![1]).toMatch(/height: 44px;/);
  });

});

describe('emptyState', () => {
  it('a search that hides everything: the reason is the search, the action clears it', () => {
    expect(
      U.emptyReason({ text: 'Nothing here.', searchHides: true, search: 'rls', filters: 2 }),
    ).toEqual({
      text: 'Nothing matches "rls".',
      action: 'search',
      label: 'Clear search',
    });
  });

  it('the filter is on: "Remove filter", with the count', () => {
    const g = U.emptyReason({ text: 'Nothing here.', filters: 3, selection: 'Mine' });
    expect(g.action).toBe('filter');
    expect(g.label).toBe('Remove filter');
    expect(g.text).toBe('Nothing here. The filter is on (3 selected).');
  });

  it('only a quick or saved filter: "Show all" (QA-1d: called a filter, "selection" means ticked cards)', () => {
    const g = U.emptyReason({ text: 'Nothing here.', selection: 'Ready D' });
    expect(g).toEqual({
      text: 'Nothing here. Filter "Ready D" is in use.',
      action: 'selection',
      label: 'Show all',
    });
  });

  it('nothing hides the cards: only the base text, no action', () => {
    expect(U.emptyReason({ text: 'Nothing is ready now.' })).toEqual({
      text: 'Nothing is ready now.',
      action: null,
      label: null,
    });
    // The search does not count when the list was already empty (the search hides nothing).
    expect(U.emptyReason({ text: 'Nothing here.', search: 'x' }).action).toBeNull();
  });
});

describe('stale data', () => {
  const t0 = Date.UTC(2026, 9, 15, 12, 0, 0);
  it('over one minute since the last fetch is stale, exactly one minute is not', () => {
    expect(U.STALE_MS).toBe(60_000);
    expect(U.stale(t0, t0 + 60_000)).toBe(false);
    expect(U.stale(t0, t0 + 60_001)).toBe(true);
  });
  it('without a fetch nothing is stale', () => {
    expect(U.stale(NaN, t0)).toBe(false);
  });
  it('the text is "Not updated since HH:MM" in local time', () => {
    expect(U.staleText(new Date(2026, 9, 15, 9, 5, 30))).toBe('Not updated since 09:05');
  });
});
