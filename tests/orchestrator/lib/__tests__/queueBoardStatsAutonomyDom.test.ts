/* e2e-ok: builds the Autonomy tables in jsdom (statistics.js, tips.js and core.js's el() evaluated together) */
/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardStatsAutonomyDom.test.ts: the Automatic steps and Agreement tables (ST-INSIGHT-AUTONOMY) rendered through
// the real metricsTableOf and el(), so the table's aria-labelledby is checked on the DOM and points at the h5 above it.
// The pure table content is in queueBoardStatsAutonomy.test.ts (a stub el, no DOM).
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

let autonomyTables: (a: unknown, days?: number) => Element[];

beforeAll(() => {
  const core = readFileSync(join(CLIENT, 'board', 'core.js'), 'utf8');
  const src = [
    readFileSync(join(CLIENT, 'board', 'helptexts.js'), 'utf8'),
    readFileSync(join(CLIENT, 'board', 'tips.js'), 'utf8'),
    /\r?\nfunction el\([\s\S]*?\r?\n}\r?\n/.exec(core)?.[0],
    'const store = { getItem: () => null, setItem: () => {} };',
    "const t = { view: 'statistics' };",
    readFileSync(join(CLIENT, 'board', 'statistics.js'), 'utf8'),
  ].join('\n');
  // A strict indirect eval keeps its top-level names to itself, so the trailer hands the one function out.
  (0, eval)(`${src}\n;globalThis.__autonomyDom = { autonomyTables };`);
  autonomyTables = (globalThis as any).__autonomyDom.autonomyTables;
});

describe('the autonomy tables in the DOM', () => {
  it('each table carries aria-labelledby, and the id names the h5 heading with the table title', () => {
    const box = document.createElement('div');
    document.body.append(box);
    box.append(
      ...autonomyTables(
        {
          steps: { state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] },
          agreement: { state: 'ok', min: 5, rows: [{ category: 'dependency', title: 'New libraries', answered: 5, followed: 4, pct: 80, median_answer_min: 30 }] },
        },
        14,
      ),
    );
    const tables = [...box.querySelectorAll('table')];
    expect(tables.map((t) => t.getAttribute('aria-labelledby'))).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
    const titles = ['Automatic steps', 'Agreement with recommendations'];
    tables.forEach((t, i) => {
      const h = document.getElementById(t.getAttribute('aria-labelledby')!);
      expect(h?.tagName).toBe('H5');
      expect(h!.textContent).toContain(titles[i]);
    });
    box.remove();
  });
});
