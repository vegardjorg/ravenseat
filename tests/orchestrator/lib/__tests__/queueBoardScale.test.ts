// =============================================================
// queueBoardScale.test.ts: the font and spacing scale in queueBoard and the pure rules for emptyState and stale data
// (scripts/orchestrator/queue-board/).
//
// Render tests do not work here, so the tests read board.css as text and prove that:
//   - the scale exists as tokens (--text-xs … --text-xl, --distance-xs … --distance-lg),
//   - the number of raw px values in font and spacing does not slide back (the threshold is the count after the cleanup;
//     lower it when more become tokens, never raise it),
//   - no font is below the floor of 12 px, and no weight is 700 (only 400 and 600 are used),
//   - reduced motion, forced colors and the touch targets on touch screens have their rules, and the chain dims
//     with the surface, not with opacity on the text.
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
  it('the tokens exist with the agreed values', () => {
    const expectValue: Record<string, string> = {
      '--text-xs': '12px',
      '--text-sm': '14px',
      '--text-md': '16px',
      '--text-lg': '20px',
      '--text-xl': '28px',
      '--distance-xs': '4px',
      '--distance-sm': '8px',
      '--distance-md': '16px',
      '--distance-lg': '24px',
    };
    for (const [name, val] of Object.entries(expectValue))
      expect(css).toMatch(new RegExp(`${name}:\\s*${val};`));
  });

  it('raw px in font and spacing does not slide back', () => {
    const n = rawPx();
    expect(n.font).toBeLessThanOrEqual(THRESHOLD.font);
    expect(n.distance).toBeLessThanOrEqual(THRESHOLD.distance);
  });

  it('no font below the floor of 12 px', () => {
    for (const { prop, val } of declarations())
      if (prop === 'font-size' && /^\d+px$/.test(val))
        expect(parseInt(val, 10)).toBeGreaterThanOrEqual(12);
  });

  it('only weight 400 and 600 (the two weights that are loaded)', () => {
    for (const { prop, val } of declarations())
      if (prop === 'font-weight') expect(['400', '600', 'inherit', 'normal']).toContain(val);
  });
});

/** The declarations of the first rule whose selector list is exactly `selector` (comments removed). */
function ruleFor(selector: string): Record<string, string> {
  const without = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = without.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const d of m[1].matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  return out;
}

describe('ground rules (headings, flex, the checkbox on the card)', () => {
  it('no misspelled flex-base (the browser ignores it; flex-basis is the property)', () => {
    expect(declarations().filter((d) => d.prop === 'flex-base')).toEqual([]);
  });

  it('the Decisions headings set weight 600 themselves (otherwise the browser default 700 applies)', () => {
    expect(ruleFor('.decide-heading')['font-weight']).toBe('600');
    expect(ruleFor('.decide-group-title')['font-weight']).toBe('600');
  });

  it('the hidden checkbox takes no space in the card header (the id starts at the card padding)', () => {
    const box = ruleFor('.mark-box');
    expect(box.position).toBe('absolute');
    expect(box.margin).toBeUndefined();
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

  it('the chain dims with the surface, not with opacity on the text', () => {
    const m = css.match(
      /\.board\.chain-active \.summary:not\(\.chain-selected\):not\(\.chain-for\):not\(\.chain-after\) \{([^}]*)\}/,
    );
    expect(m).not.toBeNull();
    expect(m![1]).not.toMatch(/opacity/);
    expect(m![1]).toMatch(/background: var\(--color-/);
  });
});

// ---- B3: buttons, tabs and radius ----
// The radius scale is 4 (badge, counter), 6 (button, input, tab group) and 8 (card, panel, dialog). Round
// (9999px or 50%) is only for shapes that are circles: dots, the switch track and its knob.
const plansCss = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'plans', 'plans.css'),
  'utf8',
);

/** Every selector list whose rule sets border-radius to 9999px, in one CSS text (comments removed). */
function pillSelectors(text: string): string[] {
  const without = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (const m of without.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (/border-radius:\s*9999px/.test(m[2])) out.push(m[1].trim().replace(/\s+/g, ' '));
  return out;
}

describe('B3: radius scale, button levels and underlined tabs', () => {
  it('the radius tokens are 4, 6 and 8 px (no 12 px step any more)', () => {
    expect(css).toMatch(/--radius:\s*4px;/);
    expect(css).toMatch(/--radius-md:\s*6px;/);
    expect(css).toMatch(/--radius-lg:\s*8px;/);
    expect(css).not.toMatch(/--radius-xl/);
    expect(plansCss).not.toMatch(/--radius-xl/);
  });

  it('9999px only on round shapes (dots and the switch), never on buttons, tabs, badges or counters', () => {
    const round = /(^|[\s,])(\.dot|\.inbox-listening-dot|input\.switch|\.toggles-button\.has-marker::after|\.doc-rev::before|\.graph-draw \.draw)(?=$|[\s,])/;
    for (const sel of [...pillSelectors(css), ...pillSelectors(plansCss)]) expect(sel).toMatch(round);
  });

  it('buttons are 36 px on a mouse, the controls use the 6 px radius', () => {
    expect(ruleFor('.button')['min-height']).toBe('36px');
    expect(ruleFor('.button')['border-radius']).toBe('var(--radius-md)');
    expect(ruleFor('.button-outline')['min-height']).toBeUndefined();
    expect(ruleFor('.button-icon')['border-radius']).toBe('var(--radius-md)');
    expect(ruleFor('.link-button')['border-radius']).toBe('var(--radius-md)');
    expect(ruleFor('.toggles')['border-radius']).toBe('var(--radius-md)');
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

  it('button levels: secondary is the card surface with an outline, quiet has no frame', () => {
    for (const sel of ['.button-outline', '.button-muted']) {
      const r = ruleFor(sel);
      expect(r.background).toBe('var(--color-surface-container-lowest)');
      expect(r['border-color']).toBe('var(--color-outline)');
      expect(r.color).toBe('var(--color-on-surface)');
    }
    const quiet = ruleFor('.link-button');
    expect(quiet.border).toBe('0');
    expect(quiet.color).toBe('var(--color-primary)');
    // Danger outside a confirmation is the secondary form with the danger text, not a filled surface.
    expect(ruleFor('.button-fare').color).toBe('var(--color-on-tone-danger)');
  });

  it('a tab list is underlined tabs: no frame, no dividers, the chosen tab has a 2 px primary line', () => {
    const list = ruleFor(".toggles[role='tablist']");
    expect(list.border).toBe('0');
    const chosen = ruleFor(".toggles[role='tablist'] .toggles-button[aria-selected='true']");
    expect(chosen['box-shadow']).toBe('inset 0 -2px 0 var(--color-primary)');
    // CHK-UI: the chosen tab carries the tone-info tint under its underline (one rule, no separate tint rule).
    expect(chosen['background-color']).toBe('var(--color-tone-info)');
    expect(chosen.background).toBeUndefined();
    expect(chosen['font-weight']).toBe('600');
    expect(ruleFor(".toggles[role='tablist'] .toggles-button + .toggles-button")['border-left']).toBe('0');
  });

  it('the 3 px room stripe under the top is gone, and the chosen room is not filled purple', () => {
    expect(plansCss).not.toMatch(/inset 0 -3px 0/);
    expect(plansCss).not.toMatch(/#room-plans\[aria-selected='true'\]\s*\{[^}]*tertiary/);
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

describe('the Filter menu stays on screen', () => {
  // The button sits at the right end of the top bar, so a 360 px menu anchored at the button's left edge stuck out
  // past the right of a wide screen (1440 px: the old Selection menu ended at 1547 px). Anchored at the right edge it
  // opens leftwards, inside the screen. Narrow screens keep their own full-width rule.
  it('the menu is anchored at the right edge of its button, not the left', () => {
    const r = ruleFor('.filter-menu');
    expect(r.right).toBe('0');
    expect(r.left).toBe('auto');
  });
});
