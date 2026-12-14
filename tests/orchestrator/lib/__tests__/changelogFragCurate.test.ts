// =============================================================
// changelogFragCurate.test.ts: CHANGELOG-FRAG-2 (owner 14.12), pure. The fold strips task ids from a fragment's lines
// and names a fragment that looks internal (own tests, CI, red team, refactors) so merge leaves it for the release step.
// No process, no repo: lib/changelogFrag.js stripIds, looksInternal, curate, flaggedLine.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CF = require('../../../../plugin/scripts/orchestrator/lib/changelogFrag.js');

describe('CHANGELOG-FRAG-2: curate a fragment before the fold', () => {
  it('stripIds takes out a leading id, a bracketed id or id list, and keeps the sentence', () => {
    expect(CF.stripIds('CHANGELOG-FRAG-1: merge folds the changelog line.')).toBe('Merge folds the changelog line.');
    expect(CF.stripIds('GATE-STATE-1 - batch reads waivers.')).toBe('Batch reads waivers.');
    expect(CF.stripIds('Cost shows as not measured (CLW-4).')).toBe('Cost shows as not measured.');
    expect(CF.stripIds('Cost shows as not measured [CLW-4, IN-10b].')).toBe('Cost shows as not measured.');
    expect(CF.stripIds('(P1-4) a repeat merge folds once')).toBe('A repeat merge folds once');
  });

  it('stripIds leaves words of the id shape and a $ as they are', () => {
    expect(CF.stripIds('Reads files as UTF-8 (ISO-8601 dates) for $5.')).toBe('Reads files as UTF-8 (ISO-8601 dates) for $5.');
    expect(CF.stripIds('Fixes CVE-2024-1234 in the guard.')).toBe('Fixes CVE-2024-1234 in the guard.');
  });

  it('looksInternal names own tests, CI, red team, refactors and an id left in the sentence; a user change is null', () => {
    expect(CF.looksInternal('The test suite runs in phases.')).toBe('own tests');
    expect(CF.looksInternal('CI watches every push.')).toBe('CI');
    expect(CF.looksInternal('Red team probes for the guard.')).toBe('red team');
    expect(CF.looksInternal('Refactored the merge step.')).toBe('refactor');
    expect(CF.looksInternal('Fixed the bug MERGE-REUSE-1 found.')).toBe('names task id MERGE-REUSE-1');
    expect(CF.looksInternal('ravenseat merge shows the cost of each task.')).toBeNull();
    expect(CF.looksInternal('Reads files as UTF-8.')).toBeNull();
  });

  it('curate strips ids from every entry and lists the internal ones; flaggedLine names the file and the release step', () => {
    const user = CF.curate([{ kind: 'Fixed', text: 'A task with no token use shows its cost as not measured (CLW-4).' }]);
    expect(user).toEqual({ entries: [{ kind: 'Fixed', text: 'A task with no token use shows its cost as not measured.' }], internal: [] });
    const mixed = CF.curate([
      { kind: 'Added', text: 'X-1: merge shows the cost.' },
      { kind: 'Changed', text: 'X-1: the test suite runs faster.' },
    ]);
    expect(mixed.entries.map((e: { text: string }) => e.text)).toEqual(['Merge shows the cost.', 'The test suite runs faster.']);
    expect(mixed.internal).toEqual(['"The test suite runs faster.": own tests']);
    expect(CF.curate([{ kind: 'Added', text: '(X-1)' }]).internal).toEqual(['"": empty without its task id']);
    const line = CF.flaggedLine('changelog.d/X.md', mixed.internal);
    expect(line).toMatch(/^CHANGELOG FLAGGED: changelog\.d\/X\.md looks internal/);
    expect(line).toContain('release step');
  });
});
