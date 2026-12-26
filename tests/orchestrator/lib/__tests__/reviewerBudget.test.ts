// =============================================================
// reviewerBudget.test.ts: the reviewer's answer budget follows the review's content, and a delta review's prompt
// names the functions the round changed (lib/logic/results.js reviewerBudget, reviewPoints, changedFunctions,
// reviewerPrompt). REVIEW-BUDGET-1.
//
// Locks: (1) the budget is a floor plus a step per criterion and checklist point, rounded to 100, under a cap; (2) the
// prompt carries that budget; (3) the changed functions come from the diff hunks; (4) a delta prompt names them and
// asks for new or unfixed findings only. Pure logic: no process, no file I/O.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js') as any;

const PATCH = [
  'diff --git a/lib/a.js b/lib/a.js',
  'index 111..222 100644',
  '--- a/lib/a.js',
  '+++ b/lib/a.js',
  '@@ -40,6 +40,7 @@ function parseThing(text) {',
  '   const a = 1;',
  '+  const b = 2;',
  '   return a;',
  '@@ -90,3 +91,8 @@ module.exports = { parseThing };',
  '+',
  '+function addedHelper(x) {',
  '+  return x;',
  '+}',
  'diff --git a/lib/b.js b/lib/b.js',
  '--- a/lib/b.js',
  '+++ b/lib/b.js',
  '@@ -10,2 +10,3 @@ class Store {',
  '   get() {}',
  '+  const sizeOf = (s) => s.length;',
  'diff --git a/lib/gone.js b/lib/gone.js',
  'deleted file mode 100644',
  '--- a/lib/gone.js',
  '+++ /dev/null',
  '@@ -1,3 +0,0 @@ function gone() {',
  '-x',
].join('\n');

describe('reviewerBudget', () => {
  it('is the floor for 0 points, grows in the middle and stops at the cap', () => {
    expect(R.reviewerBudget(0)).toBe(1500);
    expect(R.reviewerBudget(3)).toBe(2000); // 1,500 + 3 x 150 = 1,950, rounded to 100
    expect(R.reviewerBudget(20)).toBe(3000);
    expect(R.reviewerBudget(5)).toBeGreaterThan(R.reviewerBudget(3));
  });

  it('takes a floor of its own and never drops under it, also for bad input', () => {
    expect(R.reviewerBudget(0, { floor: 800 })).toBe(800);
    expect(R.reviewerBudget(-4)).toBe(1500);
    expect(R.reviewerBudget(Number.NaN)).toBe(1500);
    expect(R.reviewerBudget(0, { floor: 3000 })).toBe(3000);
  });
});

describe('reviewPoints', () => {
  const o = { id: 'A', class: 'K', acceptance: ['one', 'two', ' '], done_when: 'npm test' };
  const mission = ['## Checklist', '- [ ] first', '- [x] second', '  * [ ] third', '- not a point'].join('\n');

  it('counts the criteria and done command for reviewer-gap, and the checklist for every reviewer', () => {
    expect(R.reviewPoints({ o, type: 'reviewer-gap', missionText: mission })).toEqual({ criteria: 3, checks: 3 });
    expect(R.reviewPoints({ o, type: 'reviewer', missionText: mission })).toEqual({ criteria: 0, checks: 3 });
    expect(R.reviewPoints({ o: { id: 'B' }, type: 'reviewer-gap' })).toEqual({ criteria: 0, checks: 0 });
  });

  it('without a reviewer list, counts the criteria for the main reviewer on D and D+ only, and for no other reviewer', () => {
    const points = (cls: string, type: string) => R.reviewPoints({ o: { ...o, class: cls }, type, missionText: mission }).criteria;
    for (const cls of ['D', 'D+']) {
      expect(points(cls, 'reviewer')).toBe(3);
      expect(points(cls, 'reviewer-security')).toBe(0);
    }
    for (const cls of ['K', 'U']) expect(points(cls, 'reviewer')).toBe(0);
  });

  it('with the list of a delivery, counts them for the main reviewer on every class', () => {
    for (const cls of ['K', 'U', 'D', 'D+']) expect(R.reviewPoints({ o: { ...o, class: cls }, type: 'reviewer', reviewers: ['reviewer'] }).criteria).toBe(3);
    expect(R.reviewPoints({ o, type: 'reviewer-docs', reviewers: ['reviewer', 'reviewer-docs'] }).criteria).toBe(0);
  });

  it("leaves out the template's own delivery checklist", () => {
    const text = [mission, '## Before you deliver (checklist)', '- [ ] Changed only your owned files', '- [ ] Precheck green'].join('\n');
    expect(R.reviewPoints({ o, type: 'reviewer', missionText: text }).checks).toBe(3);
  });

  it('counts the open folded parts for reviewer-gap', () => {
    const queue = {
      tasks: [
        { id: 'A', acceptance: ['one'] },
        { id: 'P2', status: 'cancelled', folded_into: 'A', fold: { part: 'A.2' }, acceptance: ['x', 'y'], done_when: 'npm t' },
        { id: 'P3', status: 'done', folded_into: 'A', fold: { part: 'A.3' }, acceptance: ['z'] },
      ],
    };
    // A's one criterion, plus the open part's two and its done command; the done part is not asked about.
    expect(R.reviewPoints({ o: queue.tasks[0], type: 'reviewer-gap', queue }).criteria).toBe(4);
  });
});

describe('reviewerPrompt budget', () => {
  it('says the budget for the content, the floor with nothing to count', () => {
    const plain = R.reviewerPrompt({ o: { id: 'A', class: 'K' }, type: 'reviewer', folder: '/x', classes: ['other'] });
    expect(plain).toContain('Your answer is at most approx. 1,500 characters');
    const gap = R.reviewerPrompt({
      o: { id: 'A', class: 'K', acceptance: ['a', 'b', 'c'] },
      type: 'reviewer-gap',
      folder: '/x',
      classes: ['other'],
    });
    expect(gap).toContain('Your answer is at most approx. 2,000 characters');
    const many = R.reviewerPrompt({
      o: { id: 'A', class: 'K' },
      type: 'reviewer',
      folder: '/x',
      classes: ['other'],
      missionText: Array.from({ length: 20 }, (_, i) => `- [ ] point ${i}`).join('\n'),
    });
    expect(many).toContain('Your answer is at most approx. 3,000 characters');
  });
});

describe('reviewerPrompt worktree line (FR-185)', () => {
  const TYPES = ['reviewer', 'reviewer-light', 'reviewer-gap', 'reviewer-security', 'reviewer-custom-x'];
  const NEVER = 'Never run git checkout or git switch in the main folder';
  const prompt = (type: string, more: object = {}) => R.reviewerPrompt({ o: { id: 'A', class: 'K' }, type, folder: '/x', classes: ['other'], ...more }) as string;

  it("every reviewer prompt names the track's worktree and says never to check out a branch in the main folder", () => {
    for (const type of TYPES) {
      const line = prompt(type, { worktree: '/repo/wt-a' }).split('\n').filter((l) => l.includes(NEVER));
      expect(line).toEqual([expect.stringContaining("The track's worktree: /repo/wt-a")]);
    }
  });

  it('with the worktree gone the line has no path and still says never', () => {
    for (const type of TYPES) {
      const line = prompt(type).split('\n').filter((l) => l.includes(NEVER));
      expect(line).toEqual([expect.stringContaining("The track's worktree is gone")]);
      expect(line[0]).not.toMatch(/null|undefined/);
    }
  });

  it('receive finds the worktree: gone from disk, the main folder or no git answer give none', async () => {
    const { reviewerWorktree } = (await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs')) as any;
    const tip = 'c'.repeat(40);
    const list = (at: string) => `worktree /repo\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n\nworktree ${at}\nHEAD ${tip}\nbranch refs/heads/queue/A\n`;
    const ask = (porcelain: string | null, exists = true) => reviewerWorktree('queue/A', tip, { list: () => porcelain, exists: () => exists, main: '/repo' });
    expect(ask(list('/repo/wt-a'))).toBe('/repo/wt-a');
    expect(ask(list('/repo/wt-a'), false)).toBeNull();
    expect(ask(list('/repo'))).toBeNull();
    expect(ask(null)).toBeNull();
    const broken = () => {
      throw new Error('fake-git');
    };
    expect(reviewerWorktree('queue/A', tip, { list: broken, main: '/repo' })).toBeNull();
  });
});

describe('changedFunctions', () => {
  it('names the functions the hunks touch and the ones the round added, with file and line', () => {
    const list = R.changedFunctions(PATCH);
    expect(list).toEqual([
      { file: 'lib/a.js', line: 40, name: 'parseThing' },
      { file: 'lib/a.js', line: 92, name: 'addedHelper' },
      { file: 'lib/b.js', line: 10, name: 'Store' },
      { file: 'lib/b.js', line: 11, name: 'sizeOf' },
    ]);
  });

  it('gives [] for no diff and caps the list', () => {
    expect(R.changedFunctions('')).toEqual([]);
    expect(R.changedFunctions(null)).toEqual([]);
    const big = Array.from({ length: 50 }, (_, i) => `@@ -${i},1 +${i},1 @@ function f${i}() {`).join('\n');
    expect(R.changedFunctions(`+++ b/x.js\n${big}`, { max: 5 })).toHaveLength(5);
  });
});

describe('reviewerPrompt on a delta round', () => {
  const o = { id: 'A', class: 'K' };
  const delta = { from: 'a', to: 'c', round: 2 };

  it('names the changed functions and asks for new or unfixed findings only', () => {
    const p = R.reviewerPrompt({ o, type: 'reviewer', folder: '/x', classes: ['other'], delta, diff: PATCH });
    expect(p).toContain('`parseThing` (lib/a.js:40)');
    expect(p).toContain('`addedHelper` (lib/a.js:92)');
    expect(p).toMatch(/start there/i);
    expect(p).toMatch(/only new or unfixed findings/i);
  });

  it('leaves the line out without a delta, and without a diff', () => {
    expect(R.reviewerPrompt({ o, type: 'reviewer', folder: '/x', classes: ['other'], diff: PATCH })).not.toContain('parseThing');
    expect(R.reviewerPrompt({ o, type: 'reviewer', folder: '/x', classes: ['other'], delta })).not.toMatch(/start there/i);
  });
});
