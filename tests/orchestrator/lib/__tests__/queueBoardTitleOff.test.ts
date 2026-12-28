// =============================================================
// queueBoardTitleOff.test.ts (BOARD-TITLE-OFF-1): the top bar shows no heading text, but the page keeps one h1 that a
// screen reader can read.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const html = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'index.html'), 'utf8');

describe('the top bar heading', () => {
  it('the page keeps one h1, hidden for the eye only', () => {
    const h1s = html.match(/<h1\b[^>]*>/g) ?? [];
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toContain('hidden-for-eye');
    // Not hidden from assistive tech: no hidden attribute, no aria-hidden.
    expect(h1s[0]).not.toMatch(/\shidden[\s>=]|aria-hidden/);
  });
});
