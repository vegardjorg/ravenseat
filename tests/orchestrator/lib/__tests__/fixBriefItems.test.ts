// FIXBRIEF-EMPTY-1 (FR-144): resume --reason fix lists every open review item in the fix brief (cli/run.mjs openFixItems,
// fixItemLines) and refuses a round with nothing to fix with one line (emptyBriefRefusal). Pure: no process, no queue.
import { describe, expect, it } from 'vitest';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/run.mjs');

const item = (key: string, severity: string, status = 'open', over: Record<string, unknown> = {}) => ({
  key,
  status,
  severity,
  mark: severity === 'H' ? 'fix-round' : 'mechanical',
  file: 'lib/A.ts',
  line: 1,
  text: `text of ${key}`,
  round: 1,
  ...over,
});

describe('openFixItems and fixItemLines (FR-144)', () => {
  it('lists every open item, HIGH first and LOW last, in their order within a severity; closed ones stay out', async () => {
    const R = await load();
    const o = {
      review_items: [
        item('r#1:L1', 'L', 'open', { mark: 'fix-round' }),
        item('t#1:M2', 'M'),
        item('r#1:M1', 'M', 'closed'),
        item('r#1:H1', 'H'),
        item('r#1:L2', 'L', 'open', { mark: 'defer' }),
        item('r#1:X1', '?', 'open', { invalid: 'no severity' }),
      ],
    };
    expect(R.openFixItems(o).map((x: { key: string }) => x.key)).toEqual(['r#1:H1', 't#1:M2', 'r#1:L1', 'r#1:L2', 'r#1:X1']);
    expect(R.openFixItems({})).toEqual([]);
    expect(R.openFixItems(null)).toEqual([]);
  });

  it('the brief block names the count and each item with its mark, a fix-round LOW included', async () => {
    const R = await load();
    const lines = R.fixItemLines(R.openFixItems({ review_items: [item('t#1:M2', 'M'), item('t#1:L1', 'L', 'open', { mark: 'fix-round' })] }));
    expect(lines[0]).toMatch(/^Open review items on the task \(2, HIGH first, LOW last\)/);
    expect(lines[0]).toContain('in the message of the commit that fixes it'); // REVIEW-CLOSE-FORM-1: then review-item --commit closes it
    expect(lines.slice(1)).toEqual(['- t#1:M2 M mechanical lib/A.ts:1: text of t#1:M2', '- t#1:L1 L fix-round lib/A.ts:1: text of t#1:L1']);
    expect(R.fixItemLines([])).toEqual([]);
  });
});

describe('emptyBriefRefusal (FR-144)', () => {
  const nothing = { id: 'A', reviewed: true, cli: 'ravenseat' };

  it('a reviewed task with nothing to fix is refused with one line that names the ways on', async () => {
    const R = await load();
    const line = R.emptyBriefRefusal(nothing);
    expect(line).toMatch(/^NO FIX ROUND: A has no open review item/);
    expect(line).toContain('ravenseat resume A --reason fix --findings-file <file>');
    expect(line).toContain('Nothing changed');
    expect(line.split('\n')).toHaveLength(1);
  });

  it('anything to fix lets the round go on: an item, a findings file, a red check, an answer, a reviewer report, a conflict', async () => {
    const R = await load();
    for (const more of [
      { items: [item('r#1:L1', 'L')] },
      { findingsFile: 'C:/s/findings-A-r2.md' },
      { doneCheck: { ok: false } },
      { gateCheck: { exit: 1 } },
      { answer: 'fix the docs row' },
      { reviewFiles: ['reviewer-tests.md'] },
      { conflict: { paths: ['lib/A.ts'] } },
    ])
      expect(R.emptyBriefRefusal({ ...nothing, ...more }), JSON.stringify(more)).toBeNull();
  });

  it('a restart of a round and a task with no review record are never refused here', async () => {
    const R = await load();
    expect(R.emptyBriefRefusal({ ...nothing, restart: true })).toBeNull();
    expect(R.emptyBriefRefusal({ ...nothing, reviewed: false })).toBeNull();
    expect(R.emptyBriefRefusal({ id: 'A' })).toBeNull();
  });

  // KS-S61 review (reviewer-tests#2:M1): the re-entry check runs later in resume and may find the round's conflict.
  it('a task back from a park or a release (reentry) is never refused, even with every item closed', async () => {
    const R = await load();
    expect(R.emptyBriefRefusal({ ...nothing, reentry: true })).toBeNull();
    expect(R.emptyBriefRefusal({ ...nothing, reentry: false })).toMatch(/^NO FIX ROUND/);
  });
});

describe('lowOnlyWhy (KS-S61 review, tests#2:L1)', () => {
  it('names the LOW-only items instead of "no findings with a severity"', async () => {
    const R = await load();
    expect(R.lowOnlyWhy([item('r#1:L1', 'L'), item('r#1:L2', 'L')])).toBe('2 open LOW review item(s) only: r#1:L1, r#1:L2');
    expect(R.lowOnlyWhy([item('r#1:L1', 'L'), item('r#1:X1', '?')])).toBe('2 open review item(s), none HIGH or MEDIUM: r#1:L1, r#1:X1');
  });
});
