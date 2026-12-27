// =============================================================
// changelogFragCurate.test.ts: CHANGELOG-FRAG-2 (owner 14.12), pure. The fold strips task ids from a fragment's lines
// and names a fragment that looks internal (own tests, CI, red team, refactors) so merge leaves it for the release step.
// No process, no repo: lib/changelogFrag.js stripIds, looksInternal, curate, flaggedLine.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CF = require('../../../../plugin/scripts/orchestrator/lib/changelogFrag.js');

describe("ownChangelog: the project's own changelog instead of a fragment", () => {
  /** git's answer per question: the files of the last commit that touched a changelog, and the last one in changelog.d. */
  const git = (last: string | null, fragment: string | null = '') => (...args: string[]) => (args.at(-1) === 'changelog.d' ? fragment : last);
  const pick = (files: string[], folders: string[] = [], ask = git('')) => CF.ownChangelog({ files, folders, git: ask });

  it.each(['CHANGES.rst', 'CHANGES.md', 'CHANGELOG.md', 'Changelog.txt', 'CHANGES'])('%s is named', (name) => {
    expect(pick(['README.md', name])).toEqual({ name });
  });
  it('.changeset is named, before the CHANGELOG.md its release writes in the same commit', () => {
    expect(pick(['CHANGELOG.md'], ['.changeset'], git('CHANGELOG.md\n.changeset/a.md\n'))).toEqual({ name: '.changeset' });
  });
  it('several: the one git changed last, else the first', () => {
    expect(pick(['CHANGELOG.md', 'CHANGES.rst'], [], git('CHANGES.rst\n'))).toEqual({ name: 'CHANGES.rst' });
    expect(pick(['CHANGES.rst', 'CHANGELOG.md'])).toEqual({ name: 'CHANGELOG.md' });
  });
  it('fragments as before: no changelog, a changelog.d folder, or one that merge emptied into CHANGELOG.md', () => {
    expect(pick(['README.md', 'changes.js'])).toEqual({ name: null });
    expect(pick(['CHANGES.rst'], ['changelog.d'])).toEqual({ name: null });
    expect(pick(['CHANGELOG.md'], [], git('', 'abc123\n'))).toEqual({ name: null });
    // Merge folds into CHANGELOG.md only, so an old fragment says nothing about another file.
    expect(pick(['CHANGES.rst'], [], git('', 'abc123\n'))).toEqual({ name: 'CHANGES.rst' });
  });
  it('git failed: the text stays as it is, and the answer says so', () => {
    expect(pick(['CHANGELOG.md', 'CHANGES.rst'], [], git(null))).toEqual({ name: null, failed: true });
    expect(pick(['CHANGELOG.md'], [], git('', null))).toEqual({ name: null, failed: true });
  });
  it('the mission rule names the file in the long and the short form, and leaves the lines around it', () => {
    const text = '- Before.\n- Changelog: only `changelog.d/<ID>.md`.\n<!-- /when -->\n- Changelog: write `changelog.d/<ID>.md`;\n  CHANGELOG.md: merge folds it in.\n- After.\n';
    const own = CF.missionRule(text, 'CHANGES.rst');
    expect(own).not.toMatch(/changelog\.d|CHANGELOG\.md/);
    expect(own.match(/^- Changelog: .*`CHANGES\.rst`/gm)).toHaveLength(2);
    expect(own).toMatch(/^- Before\.\n[^]*\n<!-- \/when -->\n[^]*\n- After\.\n$/);
    expect(CF.missionRule(text, '.changeset')).toMatch(/new file in `\.changeset\/`/);
    expect(CF.missionRule(text, null)).toBe(text);
  });
});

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
    expect(line).toContain('ravenseat changelog flagged');
  });
});

describe('CHANGELOG-CURATE-1: the release step curates the flagged fragments', () => {
  type Review = { file: string; flagged: boolean; errors: string[]; internal: string[]; entries: { kind: string; text: string }[] };

  it('fragmentPath takes a bare name, name.md or changelog.d/name.md, and refuses paths, .. and README', () => {
    expect(CF.fragmentPath('X-1')).toBe('changelog.d/X-1.md');
    expect(CF.fragmentPath('X-1.md')).toBe('changelog.d/X-1.md');
    expect(CF.fragmentPath('changelog.d\\X-1.md')).toBe('changelog.d/X-1.md');
    expect(CF.fragmentPath('./changelog.d/X-1.md')).toBe('changelog.d/X-1.md');
    for (const bad of ['', '../X-1', 'src/X-1.md', 'changelog.d/sub/X-1.md', 'a..b', 'README', '-x', 'X 1']) {
      expect(CF.fragmentPath(bad), bad).toBeNull();
    }
  });

  it('reviewFragment flags an internal line, a line in the wrong form and an empty file; a user line is not flagged', () => {
    const user: Review = CF.reviewFragment('changelog.d/A.md', 'Fixed: merge shows the cost (A-1).\n');
    expect(user).toMatchObject({ flagged: false, errors: [], internal: [], entries: [{ kind: 'Fixed', text: 'Merge shows the cost.' }] });
    const internal: Review = CF.reviewFragment('changelog.d/B.md', 'Changed: CI runs on every push.');
    expect(internal.flagged).toBe(true);
    expect(internal.internal).toEqual(['"CI runs on every push.": CI']);
    expect(CF.reviewFragment('changelog.d/C.md', 'just words').errors[0]).toMatch(/is not "<Added/);
    expect(CF.reviewFragment('changelog.d/D.md', '# only a comment\n')).toMatchObject({ flagged: true, errors: ['no entries'] });
  });

  it('curateReport lists only the flagged ones with their lines and reasons, then the next commands; none: one line', () => {
    const list = [
      CF.reviewFragment('changelog.d/A.md', 'Fixed: merge shows the cost.'),
      CF.reviewFragment('changelog.d/B.md', 'Changed: the test suite runs faster.'),
    ];
    const out: string[] = CF.curateReport(list);
    expect(out[0]).toBe('CHANGELOG FLAGGED: 1 of 2 fragment(s) in changelog.d/ wait for the release step.');
    expect(out).toContain('  changelog.d/B.md');
    expect(out).toContain('    Changed: The test suite runs faster.');
    expect(out).toContain('    why: "The test suite runs faster.": own tests');
    expect(out.join('\n')).not.toContain('changelog.d/A.md');
    expect(out[out.length - 1]).toMatch(/ravenseat changelog fold <name> \[--as .*ravenseat changelog drop <name>/);
    expect(CF.curateReport(list, { all: true }).join('\n')).toContain('changelog.d/A.md  (not flagged)');
    expect(CF.curateReport([list[0]])).toEqual(['CHANGELOG: no flagged fragment in changelog.d/ (1 fragment(s) there).']);
  });

  it('foldReviewed folds a flagged fragment as it is or as the owner\'s --as line, ids stripped; a bad line changes nothing', () => {
    const log = '# Changelog\n\n## Unreleased\n\n### Fixed\n- Old.\n\n## 1.0.0\n';
    const as = CF.foldReviewed(log, 'Changed: the test suite runs faster (X-1).', 'Changed: Gates finish sooner, so a merge waits less (X-1).');
    expect(as.entries).toEqual([{ kind: 'Changed', text: 'Gates finish sooner, so a merge waits less.' }]);
    expect(as.text).toContain('### Changed\n- Gates finish sooner, so a merge waits less.');
    expect(as.text.indexOf('### Changed')).toBeLessThan(as.text.indexOf('## 1.0.0'));
    const plain = CF.foldReviewed(log, 'Fixed: CI watch names the run (X-1).');
    expect(plain.text).toContain('### Fixed\n- Old.\n- CI watch names the run.');
    expect(CF.foldReviewed(log, 'Fixed: ok', 'not a line')).toEqual({ error: '"not a line" is not "<Added|Changed|Fixed|Hardened>: <text>"' });
    expect(CF.foldReviewed(log, '# nothing')).toEqual({ error: 'the fragment has no entry to fold' });
    expect(CF.foldReviewed(log, 'Fixed: ok', '')).toEqual({ error: '--as has no entry to fold' });
    expect(CF.foldReviewed(log, 'Fixed: $& $1 stays')).toMatchObject({ entries: [{ text: '$& $1 stays' }] });
  });
});
