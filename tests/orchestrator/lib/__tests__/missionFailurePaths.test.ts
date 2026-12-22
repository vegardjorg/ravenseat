// =============================================================
// missionFailurePaths.test.ts: TASKQ-MISSION-1. A K, D or D+ mission needs a "Failure paths" section in which every
// line names its test; add warns (or, in refuse mode, errors) when it is missing or a line names no test. A U task is
// never flagged. The track prompt's end checklist carries the recurring failure classes (TASKQ-REVIEW-1 report) for
// K, D and D+. Pure: no process, no file.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MT = require(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'missionText.js'));

const GOOD = [
  '## What and why',
  'Something.',
  '',
  '## Content',
  '1. Do it.',
  '',
  '## Failure paths',
  '- git exits 1 -> the command refuses (test: tests/x/__tests__/a.test.ts)',
  '- an unwritable state file -> red, never empty (test)',
  '  continued on the next line',
  '',
  '## Tests (red first)',
  '- a test',
].join('\n');

const NO_SECTION = ['## What and why', 'Something.', '', '## Content', '1. Do it.', '', '## Tests', '- one'].join('\n');

const task = (cls: string | undefined, mission = 'inline') => ({ id: 'T-1', title: 'A task', class: cls, mission });

// autonomi-RV15: the findings behind the add line, and the classes that need the section.
describe('failurePathsFindings and FAILURE_PATHS_CLASSES', () => {
  const rules = (t: unknown, text?: string) => MT.failurePathsFindings(t, text).map((f: { rule: string }) => f.rule);

  it('K, D and D+ (and no class, read as K) need the section; U does not', () => {
    expect(MT.FAILURE_PATHS_CLASSES).toEqual(['K', 'D', 'D+']);
    for (const cls of [...MT.FAILURE_PATHS_CLASSES, undefined, ' d+ ']) expect(rules(task(cls), NO_SECTION), String(cls)).toEqual(['FP1']);
    expect(rules(task('U'), NO_SECTION)).toEqual([]);
  });

  it('FP2 for an empty section or a line without a test, with its number; nothing for a good section', () => {
    expect(rules(task('K'), GOOD)).toEqual([]);
    expect(rules(task('K'), '## Failure paths\n\n## Tests\n- one')).toEqual(['FP2']);
    expect(MT.failurePathsFindings(task('K'), '## Failure paths\n- a -> b (test)\n- c -> d')).toEqual([
      { rule: 'FP2', detail: '"Failure paths" line 2 names no test' },
    ]);
  });

  it('no task or no mission text gives nothing; without text the inline mission is read', () => {
    expect(rules(null, NO_SECTION)).toEqual([]);
    expect(rules(task('K', '  '))).toEqual([]);
    expect(rules(task('K', NO_SECTION))).toEqual(['FP1']);
  });
});

describe('failurePaths: reading the section', () => {
  it('finds the section and one line per item, continuation lines joined', () => {
    const fp = MT.failurePaths(GOOD);
    expect(fp.found).toBe(true);
    expect(fp.lines).toHaveLength(2);
    expect(fp.lines[1].text).toContain('continued on the next line');
    expect(fp.lines.every((l: { test: boolean }) => l.test)).toBe(true);
  });

  it('ends the section at the next heading', () => {
    const fp = MT.failurePaths(GOOD);
    expect(fp.lines.some((l: { text: string }) => l.text.includes('a test'))).toBe(false);
  });

  it('reads a bold label form and its same-line text', () => {
    const fp = MT.failurePaths('**Failure paths:** none (pure text change)\n\n**Next:** x');
    expect(fp.found).toBe(true);
    expect(fp.lines).toHaveLength(1);
    expect(fp.none).toBe(true);
  });

  it('no section: found false', () => {
    expect(MT.failurePaths(NO_SECTION).found).toBe(false);
    expect(MT.failurePaths(null).found).toBe(false);
  });

  it('a test file path names a test without the bracket form', () => {
    const fp = MT.failurePaths('## Failure paths\n- 0 reviewers -> refused, see tests/a/__tests__/b.test.ts');
    expect(fp.lines[0].test).toBe(true);
  });
});

describe('failurePathsCheck at add (acceptance 1 to 3)', () => {
  it.each(['K', 'D', 'D+'])('a %s mission without the section is flagged (acceptance 1)', (cls) => {
    const r = MT.failurePathsCheck(task(cls), NO_SECTION);
    expect(r.errors).toEqual([]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^WARNING: T-1: .*no "Failure paths" section/);
  });

  it('a task with no class counts as K (add defaults to K)', () => {
    expect(MT.failurePathsCheck(task(undefined), NO_SECTION).lines).toHaveLength(1);
  });

  it('a line that names no test is flagged, with its number (acceptance 2)', () => {
    const text = '## Failure paths\n- git exits 1 -> refused (test)\n- the file is locked -> waits\n';
    const r = MT.failurePathsCheck(task('K'), text);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain('line 2 names no test');
    expect(r.lines[0]).not.toContain('line 1');
  });

  it('an empty section is flagged as naming no test', () => {
    const r = MT.failurePathsCheck(task('D'), '## Failure paths\n\n## Tests\n- x');
    expect(r.lines[0]).toContain('names no failure path');
  });

  it('"none" next to real lines is no escape: the other lines still need a test', () => {
    const r = MT.failurePathsCheck(task('K'), '## Failure paths\n- none (why)\n- a crash -> red');
    expect(r.lines).toHaveLength(1);
  });

  it.each(['U', 'u'])('a %s task is never flagged, with or without the section (acceptance 3)', (cls) => {
    expect(MT.failurePathsCheck(task(cls), NO_SECTION)).toEqual({ errors: [], lines: [] });
    expect(MT.failurePathsCheck(task(cls), '## Failure paths\n- no test here')).toEqual({ errors: [], lines: [] });
  });

  it('a section with a test per line, or "none (<why>)", passes', () => {
    expect(MT.failurePathsCheck(task('K'), GOOD).lines).toEqual([]);
    expect(MT.failurePathsCheck(task('D+'), '## Failure paths\n- none (docs only, no branch)').lines).toEqual([]);
  });

  it('"none" without a reason is flagged', () => {
    expect(MT.failurePathsCheck(task('K'), '## Failure paths\n- none').lines).toHaveLength(1);
  });

  it('refuse mode gives the same finding as an error and no line', () => {
    const r = MT.failurePathsCheck(task('K'), NO_SECTION, { mode: 'refuse' });
    expect(r.lines).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('Failure paths');
  });

  it('unreadable mission text falls back to the inline mission; no text at all is not flagged', () => {
    expect(MT.failurePathsCheck(task('K', NO_SECTION), null).lines).toHaveLength(1);
    expect(MT.failurePathsCheck(task('K', GOOD), null).lines).toEqual([]);
    expect(MT.failurePathsCheck({ id: 'T-2', class: 'K' }, null)).toEqual({ errors: [], lines: [] });
    expect(MT.failurePathsCheck(null, NO_SECTION)).toEqual({ errors: [], lines: [] });
  });
});

describe('the recurring-failure checklist in the track prompt', () => {
  const T = { owned_files: ['src/a.js'], acceptance: ['a (test)'] };
  it.each(['K', 'D', 'D+'])('a %s track gets it, at most 15 lines', (cls) => {
    const text: string = MT.missionChecklist(T, { cls });
    expect(text).toContain(MT.FAILURE_CHECK_HEADING);
    const block = text.slice(text.indexOf(MT.FAILURE_CHECK_HEADING)).split('\n');
    expect(block.length).toBeLessThanOrEqual(15);
    expect(text).toMatch(/fail closed|never reads as empty/);
  });

  it('a U track, an unknown class and the lint test level get none', () => {
    expect(MT.missionChecklist(T, { cls: 'U' })).not.toContain(MT.FAILURE_CHECK_HEADING);
    expect(MT.missionChecklist(T, { cls: null })).not.toContain(MT.FAILURE_CHECK_HEADING);
    expect(MT.missionChecklist(T, { cls: 'K', testLevel: 'lint' })).not.toContain(MT.FAILURE_CHECK_HEADING);
  });
});

// TEST-CONSOLIDATE-2 (merged in): the commit-subject line in the shared protocol follows
// git.commitStyle (GITFLOW-2C). Locks: (1) with git.commitStyle conventional the filled mission's Git block has the
// commit-subject line, for every class and on a fix round; (2) a default config (no git block, or another style) gets no
// extra text and no marker, so the protocol is byte-identical to the template without the section;
// (3) commitStyleSections keeps or drops a section.
describe('GITFLOW-2C: commit-subject line under git.commitStyle conventional', () => {
  const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
  const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
  const BASE = { projectName: 'Example', baseBranch: 'main', gates: { quick: ['npm run lint'], full: ['npm test'] } };
  const LINE = '- Commit subjects: `<type>(<area>): <summary>` (feat, fix or chore; lower-case start, no full stop).';

  it('a conventional config puts the line in the Git block for every class, also on a fix round', () => {
    const common = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', { ...BASE, git: { commitStyle: 'conventional' } });
    expect(common).not.toMatch(/when:\s*conventional/);
    for (const cls of MT.CLASSES) {
      for (const fix of [false, true]) {
        const text = MT.filterClass(common, cls, { fix });
        expect(text, `${cls} fix=${fix}`).toContain(LINE);
        const git = text.indexOf('**Git:**');
        expect(git).toBeGreaterThanOrEqual(0);
        expect(text.indexOf(LINE)).toBeGreaterThan(git);
        expect(text.indexOf(LINE)).toBeLessThan(text.indexOf('**Ownership:**'));
      }
    }
  });

  it('a default config gets no extra text and no left-in marker', () => {
    const plain = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', BASE);
    const other = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', { ...BASE, git: { commitStyle: 'free' } });
    for (const common of [plain, other]) {
      expect(common).not.toContain('Commit subjects:');
      expect(common).not.toMatch(/when:\s*conventional/);
      for (const cls of MT.CLASSES) expect(MT.filterClass(common, cls)).not.toContain('Commit subjects:');
    }
    // Byte-identical to the template with the section cut out by hand: the instruction budget is unchanged.
    const cut = TEMPLATE.replace(/<!-- when: conventional -->\n[^\n]*\n<!-- \/when -->\n/, '');
    expect(cut).not.toBe(TEMPLATE);
    expect(plain).toBe(MT.makeQueueCommon(cut, 'C:\\scratch', BASE));
  });

  it('commitStyleSections keeps the inner lines when on and drops the section when off', () => {
    const text = 'a\n<!-- when: conventional -->\n- x\n- y\n<!-- /when -->\nb\n';
    expect(MT.commitStyleSections(text, true)).toBe('a\n- x\n- y\nb\n');
    expect(MT.commitStyleSections(text, false)).toBe('a\nb\n');
    // Other when sections are left for the per-track filter.
    const fix = 'a\n<!-- when: fix -->\n- f\n<!-- /when -->\n';
    expect(MT.commitStyleSections(fix, false)).toBe(fix);
  });
});
