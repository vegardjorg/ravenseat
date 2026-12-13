// =============================================================
// opsBatch.test.ts: lib/opsBatch.js, the checks and the dialog summary of `ravenseat apply --file <ops.json> --by owner`
// (PERM-APPLY-1): every entry is checked before anything runs, each becomes its single command with --by owner, and
// the summary shows ids and operations, never a text.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');

const KNOWN = { taskIds: ['A-1', 'B-2', 'C-3', 'D-5'], questionIds: ['Q-4'] };

describe('opsPlan', () => {
  it('turns each operation into its single command with --by owner, in order', () => {
    const { plan, errors } = OB.opsPlan(
      [
        { op: 'set', id: 'A-1', status: 'waiting', remark: 'back' },
        { op: 'edit', id: 'B-2', json: { priority_bonus: 50 }, files: ['a.js', 'b.js'], accept: ['x', 'y'], bonus: 'more' },
        { op: 'cancel', id: 'C-3', remark: 'declined: no', keep: true },
        { op: 'resolve', id: 'Q-4', choice: 2, answer: 'note' },
        { op: 'review-item', id: 'D-5', item: 'reviewer-gap#1:M1', commit: 'abc1234' },
        { op: 'review-item', id: 'D-5', item: 'reviewer-gap#1:M2', reject: 'wont-fix', note: 'why' },
        { op: 'review-item', id: 'D-5', item: 'reviewer-gap#1:L3', batch: true },
      ],
      KNOWN,
    );
    expect(errors).toEqual([]);
    expect(plan.map((p: { args: string[] }) => p.args)).toEqual([
      ['set', 'A-1', 'waiting', '--remark', 'back', '--by', 'owner'],
      ['edit', 'B-2', '--json', '{"priority_bonus":50}', '--files', 'a.js,b.js', '--accept', 'x', '--accept', 'y', '--bonus', 'more', '--by', 'owner'],
      ['cancel', 'C-3', '--remark', 'declined: no', '--keep', '--by', 'owner'],
      ['resolve', 'Q-4', '--choice', '2', '--answer', 'note', '--by', 'owner'],
      ['review-item', 'D-5', 'reviewer-gap#1:M1', '--commit', 'abc1234', '--by', 'owner'],
      ['review-item', 'D-5', 'reviewer-gap#1:M2', '--reject', 'wont-fix', '--note', 'why', '--by', 'owner'],
      ['review-item', 'D-5', 'reviewer-gap#1:L3', '--batch', '--by', 'owner'],
    ]);
    expect(plan.map((p: { at: number }) => p.at)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('validates all first: one bad entry refuses the whole batch, and every bad entry is named by place and id', () => {
    const { plan, errors } = OB.opsPlan(
      [
        { op: 'set', id: 'A-1', status: 'waiting' },
        { op: 'set', id: 'A-1', status: 'finished' },
        { op: 'merge', id: 'A-1' },
        { op: 'edit', id: 'Z-9', json: { value: 1 } },
        { op: 'edit', id: 'B-2' },
        { op: 'cancel', id: 'C-3', reason: 'typo key' },
        { op: 'resolve', id: 'A-1', answer: 'yes' },
        { op: 'review-item', id: 'D-5', item: 'reviewer-gap#1:M1', commit: 'abc1234', batch: true },
        { op: 'review-item', id: 'D-5', item: 'reviewer-gap#1:M1', reject: 'wont-fix' },
        'not an object',
      ],
      KNOWN,
    );
    expect(plan).toEqual([]);
    expect(errors.map((e: { at: number }) => e.at)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const why = errors.map((e: { why: string }) => e.why).join('\n');
    expect(why).toContain('status must be one of');
    expect(why).toContain('op must be one of set, edit, cancel, resolve, review-item');
    expect(why).toContain('Z-9 is not a task in the queue');
    expect(why).toContain('edit needs json, files, accept or bonus');
    expect(why).toContain('cancel does not take reason');
    expect(why).toContain('A-1 is not an open owner question');
    expect(why).toContain('exactly one of commit, task, batch and reject');
    expect(why).toContain('reject needs a note');
    expect(errors[2]).toMatchObject({ at: 4, id: 'Z-9' });
  });

  it('refuses a file that is not a non-empty list, and a batch over the cap', () => {
    expect(OB.opsPlan({ op: 'set' }, KNOWN).errors[0].why).toContain('not a JSON list');
    expect(OB.opsPlan([], KNOWN).errors[0].why).toContain('empty');
    const many = Array.from({ length: OB.MAX_OPS + 1 }, () => ({ op: 'set', id: 'A-1', status: 'waiting' }));
    expect(OB.opsPlan(many, KNOWN).errors[0].why).toContain(`at most ${OB.MAX_OPS}`);
  });
});

describe('opsSummary', () => {
  it('lists ids and operations, names texts without showing them, and cuts a long batch', () => {
    const s = OB.opsSummary([
      { op: 'set', id: 'A-1', status: 'done', remark: 'fake-secret' },
      { op: 'edit', id: 'B-2', json: { priority: 3 }, files: ['x'] },
      { op: 'nope', id: '$(rm -rf /)' },
    ]);
    expect(s).toBe('3 operations: set A-1 done (+ remark); edit B-2 (--json priority, --files); ? ?');
    expect(s).not.toContain('fake-secret');
    const long = OB.opsSummary(Array.from({ length: 25 }, (_, i) => ({ op: 'cancel', id: `T-${i}` })));
    expect(long).toContain('; and 5 more');
    expect(OB.opsSummary({})).toBe('not a list of operations');
  });
});

describe('newGroupId', () => {
  it('is an apply-<time>-<random> id the changelog accepts', () => {
    expect(OB.newGroupId(0, () => 0)).toBe('apply-0-0000');
    expect(OB.newGroupId(Date.UTC(2026, 11, 13), () => 0.5)).toMatch(/^apply-[a-z0-9]+-[a-z0-9]{4}$/);
  });
});
