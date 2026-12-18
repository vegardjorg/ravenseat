// =============================================================
// missionCommitStyle.test.ts: the commit-subject line in the shared protocol follows git.commitStyle (GITFLOW-2C).
// Pure logic, no process.
//
// Locks: (1) with git.commitStyle conventional the filled mission's Git block has the commit-subject line, for every
// class and on a fix round; (2) a default config (no git block, or another style) gets no extra text and no marker, so
// the protocol is byte-identical to the template without the section; (3) commitStyleSections keeps or drops a section.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  makeQueueCommon: (template: string, scratch: string, k?: object) => string;
  filterClass: (text: string, cls: string | null, flags?: object | null) => string;
  commitStyleSections: (text: string, on: boolean) => string;
  CLASSES: string[];
};

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
const BASE = { projectName: 'Example', baseBranch: 'main', gates: { quick: ['npm run lint'], full: ['npm test'] } };
const LINE = '- Commit subjects: `<type>(<area>): <summary>` (feat, fix or chore; lower-case start, no full stop).';

describe('GITFLOW-2C: commit-subject line under git.commitStyle conventional', () => {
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
