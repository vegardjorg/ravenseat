// =============================================================
// queueBoardCategoryCss.test.ts: every chart series class the Statistics page draws (an 's-<name>' in
// queue-board/board/statistics.js: a stacked bar, a line or a legend swatch) has its colour rule in board.css, a
// `--s: var(--color-...)` token (design language D-0001). Without the rule the bars and the legend swatch draw with no
// colour and no test noticed (cicd-RV114, review KS-S60 gap L2: the orchestrator part of the cost per day, cicd-RV75).
// Unit level: reads the two files as text, no DOM, no process.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const BOARD = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const css = fs.readFileSync(path.join(BOARD, 'board.css'), 'utf8');
const stats = fs.readFileSync(path.join(BOARD, 'board', 'statistics.js'), 'utf8');

/** The series classes with a colour rule: each `.s-<name>` selector (alone or last in a compound) whose block sets --s. */
function coloured(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/--s:\s*var\(--color-[a-z0-9-]+\)/.test(m[2])) continue;
    for (const sel of m[1].split(',')) {
      const c = /\.(s-[a-z0-9-]+)\s*$/.exec(sel.trim());
      if (c) out.add(c[1]);
    }
  }
  return out;
}

describe('chart series colours', () => {
  it('every s-<name> class statistics.js draws has a --s colour token in board.css', () => {
    const used = [...new Set([...stats.matchAll(/'(s-[a-z0-9-]+)'/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(10);
    const have = coloured(css);
    expect(used.filter((c) => !have.has(c))).toEqual([]);
  });

  it('the orchestrator part of the cost per day has its petrol rule and its legend swatch', () => {
    expect(coloured(css).has('s-orchestrator')).toBe(true);
    expect(/\.s-orchestrator\s*\{\s*--s:\s*var\(--color-category-petrol\)/.test(css)).toBe(true);
    expect(stats).toContain("['s-orchestrator', 'Orchestrator']");
    // The check itself: a rule dropped from the text is missed.
    expect(coloured(css.replace(/\.s-orchestrator\s*\{[^}]*\}/, '')).has('s-orchestrator')).toBe(false);
  });
});
