// =============================================================
// reviewContextPack.test.ts: REVIEW-CONTEXTPACK-1 snapshot-safe external callers for changed functions.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const RS = require('../../../../plugin/scripts/orchestrator/lib/reviewSignals');
const DR = require('../../../../plugin/scripts/orchestrator/lib/deltaReview');
const { reviewPackageIndex } = require('../../../../plugin/scripts/orchestrator/lib/logic/results');

const SAMPLE_DIFF = [
  'diff --git a/src/auth/verifyToken.js b/src/auth/verifyToken.js',
  '--- a/src/auth/verifyToken.js',
  '+++ b/src/auth/verifyToken.js',
  '@@ -10,4 +10,5 @@ function verifySessionToken(raw) {',
  '   if (!raw) return null;',
  '+  if (raw.length > 4096) return null;',
  '   return decode(raw);',
  ' }',
  '@@ -30,2 +31,4 @@ function run() {',
  '+  return 1;',
  ' }',
].join('\n');

describe('REVIEW-CONTEXTPACK-1 externalCallersOf', () => {
  it('finds snapshot-safe callers at tip, skips generic names and diff files, orders product code first', () => {
    const calls: string[][] = [];
    const git = (args: string[]) => {
      calls.push(args);
      if (args.includes('verifySessionToken')) {
        return [
          'abc123456789:src/auth/verifyToken.js:10:function verifySessionToken(raw) {',
          'abc123456789:tests/auth/verifyToken.test.ts:14:expect(verifySessionToken("x")).toBeNull();',
          'abc123456789:src/api/middleware.js:42:const session = verifySessionToken(hdr);',
          'abc123456789:src/api/routes.js:18:return verifySessionToken(req.token);',
        ].join('\n');
      }
      return '';
    };
    const pack = RS.externalCallersOf({ diff: SAMPLE_DIFF, git, tip: 'abc123456789' });
    // Generic name `run` must not be grepped.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(['grep', '-n', '-I', '-w', '-F', '-e', 'verifySessionToken', 'abc123456789', '--']);
    expect(pack.total).toBe(3);
    expect(pack.entries).toHaveLength(1);
    // Product callers come before test callers, and the changed file itself is excluded.
    expect(pack.entries[0].callers.map((c: { file: string }) => c.file)).toEqual([
      'src/api/middleware.js',
      'src/api/routes.js',
      'tests/auth/verifyToken.test.ts',
    ]);
    expect(pack.summaryLines.join('\n')).toContain('## Callers outside the diff');
    expect(pack.summaryLines.join('\n')).toContain('src/api/middleware.js:42');
    expect(pack.markdown).toContain('# Callers outside the diff (abc123456789)');
    expect(pack.markdown).toContain('tests/auth/verifyToken.test.ts:14 (test)');
  });

  it('registers callers.md as a package file so reviewerOutputFiles ignores it and reviewPackageIndex renders it', () => {
    expect(DR.PACKAGE_FILES).toContain('callers.md');
    expect(DR.reviewerOutputFiles(['00-package.md', 'callers.md', 'reviewer-gap.md', 'my-review.md'])).toEqual(['my-review.md']);
    const md = reviewPackageIndex({
      o: { id: 'T-1', class: 'D', title: 'Demo' },
      branch: 'queue/T-1',
      stat: '1 file changed',
      files: { callers: true },
      externalCallers: ['', '## Callers outside the diff', '', '- `verifySessionToken` (src/auth/verifyToken.js:10): src/api/middleware.js:42'],
    });
    expect(md).toContain('`callers.md`');
    expect(md).toContain('## Callers outside the diff');
  });

  it('fails open and returns empty when git is absent or throws', () => {
    expect(RS.externalCallersOf({ diff: SAMPLE_DIFF, git: null, tip: 'abc' })).toEqual({
      entries: [],
      total: 0,
      summaryLines: [],
      markdown: null,
    });
    expect(
      RS.externalCallersOf({
        diff: SAMPLE_DIFF,
        git: () => {
          throw new Error('git unavailable');
        },
        tip: 'abc',
      }).total,
    ).toBe(0);
  });
});
