// =============================================================
// contextStartRound.test.ts: the start block's caps and a fix round's references (CTX-START-1 review rest, cicd-RV6).
// Pure logic, no process.
//
// Locks: (1) roundRefText adds the round prompt and the findings file it names, and gives '' without a prompt;
// (2) readyStartBlock keeps the first Moved lines when the character cap cuts, and never prints more than 15 lines.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CP = require('../../../../plugin/scripts/orchestrator/lib/contextPack.js');

describe('roundRefText', () => {
  it('joins the prompt and the findings file it names', () => {
    const files: Record<string, string> = { 'C:/s/findings.md': 'L1 src/a.js:29 doIt: wrong' };
    const read = (p: string) => files[p] ?? null;
    const text = CP.roundRefText('5. The findings to fix: C:/s/findings.md\nmore', read);
    expect(text).toContain('The findings to fix');
    expect(text).toContain('src/a.js:29 doIt');
  });

  it('gives the prompt alone when the findings file is missing or the read throws, and "" without a prompt', () => {
    expect(CP.roundRefText('The findings to fix: x.md', () => null)).toBe('The findings to fix: x.md');
    expect(
      CP.roundRefText('The findings to fix: x.md', () => {
        throw new Error('locked');
      }),
    ).toBe('The findings to fix: x.md');
    expect(CP.roundRefText(null, () => 'x')).toBe('');
  });
});

describe('readyStartBlock caps', () => {
  const body = Array.from({ length: 12 }, (_, i) => `export function f${i}() {}`).join('\n');
  const files: Record<string, string> = { 'src/a.js': `${body}\n`, 'tests/a.test.ts': "it('f0 works', () => {});\n" };
  const read = (p: string) => files[p] ?? null;
  const pack = CP.buildPack({ track: 'T', owned: ['src/a.js'], read, files: Object.keys(files), grep: () => Object.keys(files), log: () => '' });

  it('keeps the first two Moved lines when the character cap cuts', () => {
    const mission = `f0 f1 f2 src/a.js:90 f3 src/a.js:91 f4 src/a.js:92 f5`;
    const lines: string[] = CP.readyStartBlock({ facts: pack.facts, read, mission, mainOnly: ['q'.repeat(700)], runFiles: 'run {files}', packPath: 'map' });
    const text = lines.join('\n');
    expect(text).toMatch(/more lines not shown/);
    expect(text).toContain('Moved src/a.js:90 f3 -> :4');
    expect(text).toContain('Moved src/a.js:91 f4 -> :5');
    expect(text.endsWith('Map   map')).toBe(true);
  });

  it('never prints more than 15 lines', () => {
    const refs = Array.from({ length: 12 }, (_, i) => `src/a.js:${100 + i} f${i}`).join(' ');
    const lines: string[] = CP.readyStartBlock({ facts: pack.facts, read, mission: refs, packPath: 'map' });
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(lines.join('\n')).toMatch(/more lines not shown/);
    expect(lines[lines.length - 1]).toBe('Map   map');
  });
});
