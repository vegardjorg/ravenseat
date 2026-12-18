// FIXBRIEF-EMPTY-1 (FR-145): a reviewer-tests finding ("no test for X") counts as fixed by a commit that adds or changes a
// test file of X (cli/reviewItem.mjs testForFinding, which checkCommit asks when the file rule refuses). Pure: no git.
import { describe, expect, it } from 'vitest';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');

const finding = (over: Record<string, unknown> = {}) => ({
  key: 'reviewer-tests#1:M2',
  reviewer: 'reviewer-tests',
  file: 'plugin/scripts/orchestrator/lib/questionActions.js',
  ...over,
});

describe('testForFinding (FR-145)', () => {
  it('names the touched test file of the named file: x.test.ts, x.spec.mjs, __tests__/x.ts, a mirrored folder, any case', async () => {
    const R = await load();
    for (const t of [
      'tests/orchestrator/lib/__tests__/questionActions.test.ts',
      'plugin/scripts/orchestrator/lib/questionActions.spec.mjs',
      'plugin/scripts/orchestrator/lib/__tests__/questionActions.ts',
      'Tests\\QuestionActions.test.js',
    ])
      expect(R.testForFinding(finding(), ['README.md', t]), t).toBe(t);
  });

  it('a key that starts with reviewer-tests# counts without the reviewer field', async () => {
    const R = await load();
    const t = 'tests/questionActions.test.ts';
    expect(R.testForFinding(finding({ reviewer: undefined }), [t])).toBe(t);
  });

  it('null: another reviewer, no file, a parse error, a test of another file, a code file of the same name, a test finding on a test', async () => {
    const R = await load();
    const t = 'tests/questionActions.test.ts';
    expect(R.testForFinding(finding({ reviewer: 'reviewer', key: 'reviewer#1:M2' }), [t])).toBeNull();
    expect(R.testForFinding(finding({ file: null }), [t])).toBeNull();
    expect(R.testForFinding(finding({ invalid: 'no file' }), [t])).toBeNull();
    expect(R.testForFinding(finding(), ['tests/questionActionsMore.test.ts', 'tests/owner.test.ts'])).toBeNull();
    expect(R.testForFinding(finding(), ['other/questionActions.js'])).toBeNull();
    expect(R.testForFinding(finding({ file: 'tests/a.test.ts' }), ['tests/a.test.ts'])).toBeNull();
    expect(R.testForFinding(finding(), [])).toBeNull();
    expect(R.testForFinding(finding(), undefined)).toBeNull();
  });

  // KS-S61 review (tests#2:L3): the same stem in an unrelated folder is another file's test.
  it('null: a same-stem test in a folder the named file is not in', async () => {
    const R = await load();
    expect(R.testForFinding(finding({ file: 'lib/a/index.js' }), ['tests/b/index.test.ts'])).toBeNull();
    expect(R.testForFinding(finding(), ['tests/guards/questionActions.spec.mjs'])).toBeNull();
    expect(R.testForFinding(finding({ file: 'lib/a/index.js' }), ['lib/a/__tests__/index.test.ts'])).toBe('lib/a/__tests__/index.test.ts');
    expect(R.testForFinding(finding({ file: 'lib/a/index.js' }), ['tests/lib/a/index.test.ts'])).toBe('tests/lib/a/index.test.ts');
  });
});
