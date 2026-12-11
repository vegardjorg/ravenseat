// =============================================================
// reviewIndex.test.ts: the review diff split per file with an index (lib/reviewIndex.js, REVIEW-INDEX).
//
// Why: reviewers read the whole diff.patch, often several times. The package gets diffs/<nnn>-<name>.patch per file and
// diff-index.md (file, lines changed, risk hint), so a reviewer reads the index and opens only what it needs.
//
// Locks: (1) the split gives back the input byte for byte; (2) added and removed lines are counted inside hunks only,
// so a content line starting with "+++" or "---" counts and the headers do not; (3) new, deleted, renamed, binary and
// paths with spaces are read right; (4) risk hints put the review signals first, then new/deleted/binary/large/test/
// config; (5) diff file names are numbered and safe on Windows; (6) writeReviewIndex writes one file per changed file
// and the index, and a throwing riskOf only drops that file's signal words.
// =============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const RI = require('../reviewIndex.js');

const MODIFIED = [
  'diff --git a/src/app.js b/src/app.js',
  'index 1111111..2222222 100644',
  '--- a/src/app.js',
  '+++ b/src/app.js',
  '@@ -1,3 +1,4 @@',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  '+++counter;',
  '---counter;',
  '',
].join('\n');
const ADDED = [
  'diff --git a/src/__tests__/app.test.ts b/src/__tests__/app.test.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/__tests__/app.test.ts',
  '@@ -0,0 +1,2 @@',
  "+import { it } from 'vitest';",
  '+it("works", () => {});',
  '',
].join('\n');
const DELETED = [
  'diff --git a/old notes.md b/old notes.md',
  'deleted file mode 100644',
  'index 4444444..0000000',
  '--- a/old notes.md',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-gone',
  '',
].join('\n');
const RENAMED = ['diff --git a/a/x.js b/b/y.js', 'similarity index 100%', 'rename from a/x.js', 'rename to b/y.js', ''].join('\n');
const BINARY = ['diff --git a/img/logo.png b/img/logo.png', 'index 5555555..6666666 100644', 'Binary files a/img/logo.png and b/img/logo.png differ', ''].join('\n');
const ALL = MODIFIED + ADDED + DELETED + RENAMED + BINARY;

describe('splitDiff', () => {
  it('gives back the input byte for byte, with or without a final newline', () => {
    expect(RI.splitDiff(ALL).map((e: any) => e.text).join('')).toBe(ALL);
    const noNl = ALL.slice(0, -1);
    expect(RI.splitDiff(noNl).map((e: any) => e.text).join('')).toBe(noNl);
    expect(RI.splitDiff('')).toEqual([]);
    expect(RI.splitDiff(null)).toEqual([]);
  });

  it('counts lines inside hunks only, including content lines that start with +++ or ---', () => {
    const [m] = RI.splitDiff(MODIFIED);
    expect(m).toMatchObject({ file: 'src/app.js', status: 'modified', added: 2, removed: 2, binary: false });
  });

  it('reads new, deleted, renamed, binary and paths with spaces', () => {
    const [m, a, d, r, b] = RI.splitDiff(ALL);
    expect(m.file).toBe('src/app.js');
    expect(a).toMatchObject({ file: 'src/__tests__/app.test.ts', status: 'added', added: 2, removed: 0 });
    expect(d).toMatchObject({ file: 'old notes.md', status: 'deleted', added: 0, removed: 1 });
    expect(r).toMatchObject({ file: 'b/y.js', oldFile: 'a/x.js', status: 'renamed', added: 0, removed: 0 });
    expect(b).toMatchObject({ file: 'img/logo.png', binary: true });
  });

  it('drops text before the first file header', () => {
    const e = RI.splitDiff('warning: CRLF\n' + MODIFIED);
    expect(e).toHaveLength(1);
    expect(e[0].text).toBe(MODIFIED);
  });
});

describe('riskHints and diffFileName', () => {
  it('puts the review signals first, then what the diff shows', () => {
    const [m, a, d, r, b] = RI.splitDiff(ALL);
    expect(RI.riskHints(m, ['raw-sql', 'raw-sql', ''])).toEqual(['raw-sql']);
    expect(RI.riskHints(a)).toEqual(['new', 'test']);
    expect(RI.riskHints(d)).toEqual(['deleted']);
    expect(RI.riskHints(r)).toEqual(['renamed']);
    expect(RI.riskHints(b)).toEqual(['binary']);
    expect(RI.riskHints({ file: 'package.json', status: 'modified', added: 1, removed: 0, binary: false })).toEqual(['config']);
    expect(RI.riskHints({ file: 'x.js', status: 'modified', added: RI.LARGE, removed: 0, binary: false })).toEqual(['large']);
  });

  it('numbers the diff files and keeps the names safe on Windows', () => {
    expect(RI.diffFileName(0, 'src/a b:c*.js')).toBe('001-a_b_c_.js.patch');
    expect(RI.diffFileName(11, 'x\\y.md')).toBe('012-y.md.patch');
    expect(RI.diffFileName(1, 'other/y.md')).toBe('002-y.md.patch');
    expect(RI.diffFileName(0, 'p/'.repeat(80) + 'e'.repeat(200) + '.js').length).toBeLessThanOrEqual(4 + 80 + 6);
    expect(RI.diffFileName(2, '')).toBe('003-file.patch');
  });
});

describe('writeReviewIndex', () => {
  it('writes one diff file per changed file and an index with lines and risk hints', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-index-'));
    try {
      const { entries, indexFile } = RI.writeReviewIndex({
        folder,
        diff: ALL,
        riskOf: (e: any) => {
          if (e.file === 'img/logo.png') throw new Error('boom');
          return e.file === 'src/app.js' ? ['access-rule'] : [];
        },
      });
      const files = fs.readdirSync(path.join(folder, RI.DIFFS_DIR)).sort();
      expect(files).toEqual(entries.map((e: any) => e.diffFile).sort());
      expect(files).toHaveLength(5);
      expect(fs.readFileSync(path.join(folder, RI.DIFFS_DIR, entries[0].diffFile), 'utf8')).toBe(MODIFIED);
      expect(entries[4].hints).toEqual(['binary']);
      const index = fs.readFileSync(indexFile, 'utf8');
      expect(path.basename(indexFile)).toBe(RI.INDEX_FILE);
      expect(index).toContain('5 file(s), +4 -3');
      expect(index).toContain('Read this index first');
      expect(index).toContain('| src/app.js | +2 | -2 | access-rule | diffs/001-app.js.patch |');
      expect(index).toContain('| a/x.js -> b/y.js | +0 | -0 | renamed |');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('writes an empty index for an empty diff', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-index-'));
    try {
      const { entries, indexFile } = RI.writeReviewIndex({ folder, diff: '' });
      expect(entries).toEqual([]);
      expect(fs.readFileSync(indexFile, 'utf8')).toContain('0 file(s), +0 -0');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

// (7) The wiring: receive writes the index from the same diff it writes to diff.patch (after a fix round that is the
// delta, so index and diff.patch never disagree), and every reviewer agent reads diff-index.md first.
describe('reviewIndex wiring (receive and the reviewer agents)', () => {
  const ORCH = path.resolve(__dirname, '..', '..');
  const AGENTS = path.resolve(ORCH, '..', '..', 'agents');

  it('receive writes diff-index.md from the package diff, next to diff.patch', () => {
    const src = fs.readFileSync(path.join(ORCH, 'cli', 'merge', 'receive.mjs'), 'utf8');
    expect(src).toMatch(/writeFileSync\(path\.join\(folder, 'diff\.patch'\), packageDiff\)/);
    expect(src).toMatch(/writeReviewIndex\(\{[\s\S]{0,80}diff: packageDiff/);
  });

  it.each([
    'reviewer.md',
    'reviewer-security.md',
    'reviewer-tests.md',
    'reviewer-design.md',
    'reviewer-docs.md',
    'reviewer-gap.md',
    'reviewer-challenger.md',
    'reviewer-light.md',
  ])('%s tells the reviewer to read diff-index.md first', (name) => {
    const text = fs.readFileSync(path.join(AGENTS, name), 'utf8');
    expect(text).toMatch(/Read `(00-package\.md` and `)?diff-index\.md` first/);
    expect(text).not.toMatch(/Read `00-package\.md` and `diff\.patch` first/);
  });
});
