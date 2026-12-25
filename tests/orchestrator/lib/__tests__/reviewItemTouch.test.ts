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
    // The room, park and hold rules of the pick (lib/reviewItems.js restClosed) are asked again, for the findings that come.
    const mission = Array.from({ length: 14 }, (_, i) => `- reviewer#1:L${i + 1} x.ts:1 item`).join('\n');
    expect(R.restTaskRefusal({ status: 'waiting', mission }, 1)).toBeNull();
    expect(R.restTaskRefusal({ status: 'waiting', mission }, 2)).toBe('it holds 14 of at most 15 findings');
    expect(R.restTaskRefusal({ status: 'waiting', hold: { from: '2026-12-01T00:00:00.000Z', reason: 'leave it' } }, 1)).toBe('it is held (leave it)');
  });
});

describe('closePicks: several items in one call, all or none', () => {
  const low = (code: string, over: Record<string, unknown> = {}) => ({
    key: `reviewer#1:${code}`, code, severity: code[0], mark: 'defer', class: 'other', file: 'a.ts', line: 1, text: 'x', status: 'open', disposition: null, ...over,
  });
  const task = () => ({ id: 'A', review_items: [low('L1'), low('L2'), low('L3', { status: 'closed', disposition: { kind: 'batch', ref: 'A-RV1' } }), low('M1', { mark: 'mechanical' })] });

  it('takes every key, by key or code, one item named twice once, and changes nothing itself', async () => {
    const R = await load();
    const o = task();
    const r = R.closePicks(o, ['reviewer#1:L1', 'L2', 'l1'], { kind: 'batch' });
    expect(r.errors).toEqual([]);
    expect(r.items.map((x: { key: string }) => x.key)).toEqual(['reviewer#1:L1', 'reviewer#1:L2']);
    expect(o).toEqual(task());
  });

  it('names every unknown, closed and not allowed key among good ones', async () => {
    const R = await load();
    const r = R.closePicks(task(), ['L1', 'L9', 'L3', 'M1'], { kind: 'task', ref: 'T' });
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toMatch(/A has no review item L9/);
    expect(r.errors[1]).toMatch(/reviewer#1:L3 is already closed \(batch A-RV1\)/);
    expect(r.errors[2]).toMatch(/reviewer#1:M1 is mechanical.*--note/);
    expect(R.closePicks(task(), ['L1', 'M1'], { kind: 'task', ref: 'T', note: 'it can wait' }).errors).toEqual([]);
  });

  it('a rejection takes every open item, whatever its mark, and names each unknown, closed or note-less one', async () => {
    const R = await load();
    const way = { kind: 'rejected', ref: 'wont-fix', note: 'out of scope' };
    const ok = R.closePicks(task(), ['L1', 'M1'], way);
    expect(ok.errors).toEqual([]);
    expect(ok.items.map((x: { code: string }) => x.code)).toEqual(['L1', 'M1']);
    const bad = R.closePicks(task(), ['L1', 'L9', 'L3'], way).errors;
    expect(bad).toHaveLength(2);
    expect(bad[0]).toMatch(/no review item L9/);
    expect(bad[1]).toMatch(/reviewer#1:L3 is already closed/);
    expect(R.closePicks(task(), ['L1', 'L2'], { ...way, note: null }).errors).toHaveLength(2);
  });

  it('--batch refuses all when one of several is mechanical', async () => {
    const R = await load();
    const r = R.closePicks(task(), ['L1', 'M1', 'L2'], { kind: 'batch' });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/reviewer#1:M1 is mechanical/);
  });
});

describe('namedHeld: what --defer-all-L prints', () => {
  const low = (n: number) => ({ key: `reviewer#1:L${n}`, file: null, line: null, class: 'other' });
  const holder = { id: 'T', status: 'waiting', mission: 'T.md' };
  const run = async (tasks: object[], missionOf: (t: { id: string }) => object) => {
    const lines: string[] = [];
    const held = (await load()).namedHeld('A', [low(1), low(2)], { tasks, missionOf, say: (l: string) => lines.push(l) });
    return { held: [...held], lines };
  };

  it('every free item held: all are left out, one line each with the holder', async () => {
    const { held, lines } = await run([holder], () => ({ text: 'From A:\n- reviewer#1:L1 a\n- reviewer#1:L2 b' }));
    expect(held).toEqual(['reviewer#1:L1', 'reviewer#1:L2']);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^A: left out reviewer#1:L2: T already holds it.*review-item A reviewer#1:L2 --reject duplicate/);
  });

  it('a mission that gives an error or throws holds nothing and is named once in a WARNING', async () => {
    const { held, lines } = await run([holder, { ...holder, id: 'U' }, { id: 'V', status: 'waiting' }], (t) => {
      if (t.id === 'U') throw new Error('EACCES');
      return { error: 'gone' };
    });
    expect(held).toEqual([]);
    expect(lines).toEqual(['WARNING: the mission of T, U could not be read, so a finding it already holds may be placed twice.']);
  });
});

describe('heldElsewhere: --defer-all-L leaves out what another task already holds', () => {
  const x = { key: 'reviewer#1:L1', file: 'lib/a.ts', line: 3, class: 'other' };
  const placed = (ref: string, over: Record<string, unknown> = {}) => ({ ...x, key: 'reviewer-gap#2:L4', status: 'closed', disposition: { kind: 'batch', ref }, ...over });

  it('the same place and class, placed in an unfinished task from any task, also when that one was packed', async () => {
    const R = await load();
    const from = (ref: string, over = {}) => ({ id: 'B', status: 'done', review_items: [placed(ref, over)] });
    expect(R.heldElsewhere(x, 'A', [from('RV1'), { id: 'RV1', status: 'waiting' }])).toBe('RV1');
    const pack = { id: 'P1', status: 'running', merged_from: ['RV1', 'Z'] };
    expect(R.heldElsewhere(x, 'A', [from('RV1'), { id: 'RV1', status: 'cancelled' }, pack])).toBe('P1');
    // The holder is finished or cancelled, or it is the task itself: nothing holds it.
    for (const status of ['done', 'cancelled']) expect(R.heldElsewhere(x, 'A', [from('RV1'), { id: 'RV1', status }]), status).toBeNull();
    expect(R.heldElsewhere(x, 'A', [from('A'), { id: 'A', status: 'review' }])).toBeNull();
    // Another line, another class, or a close that placed it nowhere.
    for (const over of [{ line: 4 }, { class: 'injection' }, { disposition: { kind: 'fixed', ref: 'RV1' } }])
      expect(R.heldElsewhere(x, 'A', [from('RV1', over), { id: 'RV1', status: 'waiting' }])).toBeNull();
    // Open on two tasks: neither waits for the other.
    expect(R.heldElsewhere(x, 'A', [{ id: 'B', status: 'review', review_items: [{ ...x, status: 'open' }] }])).toBeNull();
  });

  it("the key in a rest task's mission or a bonus line, only as a finding of this task", async () => {
    const R = await load();
    const { batchTask, addRestSource, bonusText } = (await import('../../../../plugin/scripts/orchestrator/lib/reviewItems.js')).default;
    const item1 = { ...x, text: 'a low' };
    const rest = { ...batchTask({ source: { id: 'B' }, items: [item1], id: 'RV1', lite: false }), status: 'waiting' };
    expect(R.heldElsewhere(x, 'A', [rest])).toBeNull();
    addRestSource(rest, 'A', [{ ...item1, key: 'reviewer#1:L10' }]);
    expect(R.heldElsewhere(x, 'A', [rest])).toBeNull();
    addRestSource(rest, 'A', [item1]);
    expect(R.heldElsewhere(x, 'A', [rest])).toBe('RV1');
    expect(R.heldElsewhere(x, 'A', [{ ...rest, status: 'done' }])).toBeNull();
    expect(R.heldElsewhere(x, 'A', [{ id: 'T', status: 'proposed', mission: 'm', bonus: [{ text: bonusText('A', [item1]) }] }])).toBe('T');
    // A mission in a file is read by the caller; one written by hand names the task and the key on one line.
    const byHand = { id: 'H', status: 'waiting', mission: 'mission/H.md' };
    expect(R.heldElsewhere(x, 'A-1', [byHand], { textOf: () => 'Fix reviewer#1:L1 from the review (A-1).' })).toBe('H');
    expect(R.heldElsewhere(x, 'A-1', [byHand], { textOf: () => 'Fix reviewer#1:L1 of A-12.' })).toBeNull();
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
