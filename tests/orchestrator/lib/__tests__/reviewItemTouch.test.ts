// REVIEW-ITEM-TOUCH-1 (FR-148): a changed file alone closes only a reviewer-tests finding about a missing test; every
// other finding needs its key in the commit message, a docs change for a docs finding, or --fixed-elsewhere
// (cli/reviewItem.mjs closeEvidence). FR-149: a --reject refusal names every missing part at once (rejectMissing).
// Pure: the git facts are given as values and functions, no git and no process.
import { describe, expect, it } from 'vitest';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');

const item = (over: Record<string, unknown> = {}) => ({
  key: 'reviewer-gap#1:M1',
  reviewer: 'reviewer-gap',
  file: 'plugin/scripts/orchestrator/queue-board/board/statistics.js',
  text: 'a 2.7 s main-thread block in statistics.js',
  ...over,
});
const FILE = { evidence: 'file' };
const NAMED = { evidence: 'named-file' };

describe('closeEvidence (FR-148)', () => {
  it('a non-tests finding whose file the commit touches, its key not in the message: stays open, says why', async () => {
    const R = await load();
    for (const c of [FILE, NAMED]) {
      const r = R.closeEvidence(item(), c, { message: 'STATS-INSTANT-1: fix round', commit: '441f4afc0000' });
      expect(r.error, c.evidence).toMatch(/^not named in the commit message: 441f4afc0000 changes .*statistics\.js/);
      expect(r.error).toContain('--fixed-elsewhere');
    }
  });

  it('the key (any case) or a joined key in the message still closes, with the evidence commitCheck gave', async () => {
    const R = await load();
    expect(R.closeEvidence(item(), FILE, { message: 'fix REVIEWER-GAP#1:m1 block' })).toEqual(FILE);
    expect(R.closeEvidence(item({ also: ['reviewer#2:M3'] }), NAMED, { message: 'closes reviewer#2:M3' })).toEqual(NAMED);
    // commitCheck's own message evidence stands when the message names the whole key
    expect(R.closeEvidence(item(), { evidence: 'message' }, { message: 'fix: reviewer-gap#1:M1' })).toEqual({ evidence: 'message' });
  });

  it('--fixed-elsewhere and a docs change for a docs finding still close', async () => {
    const R = await load();
    expect(R.closeEvidence(item(), FILE, { elsewhere: 'moved to STATS-INSTANT-2 code' })).toEqual({ evidence: 'elsewhere' });
    expect(R.closeEvidence(item(), FILE, { docs: () => true })).toEqual({ evidence: 'docs' });
    expect(R.closeEvidence(item(), { evidence: 'docs' })).toEqual({ evidence: 'docs' });
  });

  it("a reviewer-tests 'no test for X' finding still closes when the commit adds a test file of X (FR-145)", async () => {
    const R = await load();
    const t = 'tests/orchestrator/lib/__tests__/statistics.test.ts';
    const tests = item({ key: 'reviewer-tests#1:M2', reviewer: 'reviewer-tests' });
    // the commit changes X and its test: the test closes it, not the touch
    expect(R.closeEvidence(tests, FILE, { test: () => t })).toEqual({ evidence: 'test', test: t });
    // the commit changes only the test (commitCheck refused it): the FR-145 rule closes it
    expect(R.closeEvidence(tests, { error: 'does not change' }, { test: () => t })).toEqual({ evidence: 'test', test: t });
    // a reviewer-tests finding on a test file the commit changes
    const onTest = item({ key: 'reviewer-tests#1:L1', reviewer: 'reviewer-tests', file: t });
    expect(R.closeEvidence(onTest, FILE, { isTest: (p: string) => p === t })).toEqual(FILE);
  });

  it('never: closed as fixed with no key in the message, no FR-145 test match and no --fixed-elsewhere', async () => {
    const R = await load();
    const none = { message: 'fix round 1', test: () => null, isTest: () => false, docs: () => false };
    for (const x of [
      item(),
      item({ file: null }),
      item({ key: 'reviewer-tests#1:M2', reviewer: 'reviewer-tests' }),
      item({ key: 'reviewer-tests#1:M3', reviewer: 'reviewer-tests', file: null }),
      item({ key: 'reviewer-security#1:L2', reviewer: 'reviewer-security' }),
    ])
      for (const c of [FILE, NAMED]) expect(R.closeEvidence(x, c, none).error, `${x.key} ${x.file} ${c.evidence}`).toMatch(/^not named/);
    // a refused commit stays refused without a test match
    const refused = { error: 'commit abc is not in main' };
    expect(R.closeEvidence(item(), refused, none)).toBe(refused);
    // a no-file item says so without a path
    expect(R.closeEvidence(item({ file: null }), FILE, { commit: 'abc' }).error).toContain('abc is there');
  });
});

describe('rejectMissing (FR-149)', () => {
  it('names the reason word and the note in one phrase when both are missing', async () => {
    const R = await load();
    const m = R.rejectMissing(undefined, undefined);
    expect(m).toMatch(/a reason word \(false-positive, .*\) and one sentence why \(--note "<why>"\)/);
    expect(R.rejectMissing('nonsense', '--by')).toMatch(/not "nonsense".* and one sentence why/);
  });

  it('names only what is missing, null when the reject is whole', async () => {
    const R = await load();
    expect(R.rejectMissing('false-positive', '')).toBe('one sentence why (--note "<why>")');
    expect(R.rejectMissing('typo', 'it is fine')).toMatch(/^a reason word .*not "typo"\)$/);
    expect(R.rejectMissing('wont-fix', 'out of scope')).toBeNull();
  });
});

// KS-S65 fix round (L1): a key is named only as a whole key; commitCheck's substring 'message' evidence is checked again.
describe('keyNamed: the whole key, never a longer one', () => {
  it("'reviewer#1:M10' does not name 'reviewer#1:M1'; the key itself, in any case and in brackets, does", async () => {
    const R = await load();
    expect(R.keyNamed('fix: reviewer#1:M10', 'reviewer#1:M1')).toBe(false);
    for (const m of ['xreviewer#1:M1', 'api-reviewer#1:M1', 'api_reviewer#1:M1']) expect(R.keyNamed(`fix: ${m}`, 'reviewer#1:M1'), m).toBe(false);
    // A short key right after a hyphen or underscore is the tail of another word, never the key.
    for (const m of ['KS-S5', 'x_S5', '-S5']) expect(R.keyNamed(`fix: ${m}`, 'S5'), m).toBe(false);
    expect(R.keyNamed('fix: S5', 'S5')).toBe(true);
    expect(R.keyNamed('fix: REVIEWER#1:m1, more', 'reviewer#1:M1')).toBe(true);
    expect(R.keyNamed('fix (reviewer#1:M1)', 'reviewer#1:M1')).toBe(true);
    expect(R.keyNamed('fix', '')).toBe(false);
  });

  it("commitCheck's 'message' evidence from a longer key stays open; the whole key closes", async () => {
    const R = await load();
    const x = item({ key: 'reviewer#1:M1' });
    const MSG = { evidence: 'message' };
    expect(R.closeEvidence(x, MSG, { message: 'fix: reviewer#1:M10', commit: 'abc' })).toHaveProperty('error');
    expect(R.closeEvidence(x, MSG, { message: 'fix: reviewer#1:M10', elsewhere: 'fixed by the batch' })).toEqual({ evidence: 'elsewhere' });
    expect(R.closeEvidence(x, MSG, { message: 'fix: reviewer#1:M1' })).toEqual(MSG);
    expect(R.closeEvidence(x, FILE, { message: 'fix: reviewer#1:M10' })).toHaveProperty('error');
  });
});

// FR-150: a deferred item goes only into a rest task still waiting or proposed.
describe('restTaskRefusal (FR-150 defer guard)', () => {
  it('a packed (cancelled), started or done rest task is refused with its status; a gone one too', async () => {
    const R = await load();
    for (const status of ['cancelled', 'running', 'review', 'done']) {
      expect(R.restTaskRefusal({ status })).toBe(`it is ${status} now; run the step again for a new rest task`);
    }
    expect(R.restTaskRefusal(null)).toBe('gone');
  });

  it('a waiting or proposed rest task takes the items', async () => {
    const R = await load();
    expect(R.restTaskRefusal({ status: 'waiting' })).toBeNull();
    expect(R.restTaskRefusal({ status: 'proposed' })).toBeNull();
  });
});

// Owner 18.12: repoFiles returned the index alone when the commit's tree read failed; joinRepoFiles gives null then.
describe('joinRepoFiles: null when a needed git read failed', () => {
  it('a failed tree read for a named commit gives null, never the index alone', async () => {
    const R = await load();
    expect(R.joinRepoFiles('a.ts\0b.ts\0', null, true)).toBeNull();
    expect(R.joinRepoFiles(undefined, 'a.ts\0', true)).toBeNull();
    expect(R.joinRepoFiles(null, null, false)).toBeNull();
  });

  it('joins both lists without doubles; no commit named needs the index only', async () => {
    const R = await load();
    expect(R.joinRepoFiles('a.ts\0b.ts\0', 'b.ts\0c.test.ts\0', true)).toEqual(['a.ts', 'b.ts', 'c.test.ts']);
    expect(R.joinRepoFiles('a.ts\0', null, false)).toEqual(['a.ts']);
    expect(R.joinRepoFiles('a.ts\0', '', true)).toEqual(['a.ts']);
  });
});
