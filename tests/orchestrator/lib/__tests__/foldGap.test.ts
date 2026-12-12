// =============================================================
// foldGap.test.ts: the reviewer-gap prompt lists each folded part's own acceptance (FOLD-2b, lib/doneCheck.js
// gapCriteriaBlock with the queue). A host with two parts gets P<part>.n lines for both, a part's done command as
// P<part>.D, and the rule that a part's NOT MET is a finding tagged with the part id. Without a queue, or for a task
// without parts, the block is the one from before. Pure: an in-memory queue, no files.
// =============================================================
import { describe, it, expect } from 'vitest';

const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');

const part = (id: string, n: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `title ${id}`,
  status: 'cancelled',
  class: 'K',
  folded_into: 'H',
  fold: { part: `H.${n}`, origin: id },
  ...extra,
});

function queue() {
  return {
    tasks: [
      { id: 'H', status: 'review', class: 'K', acceptance: ['host criterion one'] },
      part('I', 2, { acceptance: ['I renders the list', 'I keeps the order'] }),
      part('M', 3, { acceptance: ['M logs the error'], done_when: 'npx vitest run m.test.ts' }),
      // Another host's part and a part done with its host are never listed.
      { ...part('X', 2, { acceptance: ['not mine'] }), folded_into: 'OTHER', fold: { part: 'OTHER.2' } },
      part('D', 4, { status: 'done', acceptance: ['already done'] }),
    ],
  };
}

describe('gapCriteriaBlock lists the folded parts', () => {
  it('a host with two parts: the prompt lists both parts\' criteria as P<part>.n, and the host\'s own as A<n>', () => {
    const q = queue();
    const text = DC.gapCriteriaBlock(q.tasks[0], q) as string;
    expect(text).toContain('- A1: host criterion one');
    expect(text).toContain('Folded part H.2 (origin I)');
    expect(text).toContain('- PH.2.1: I renders the list');
    expect(text).toContain('- PH.2.2: I keeps the order');
    expect(text).toContain('Folded part H.3 (origin M)');
    expect(text).toContain('- PH.3.1: M logs the error');
    expect(text).toContain('- PH.3.D: the part\'s done command `npx vitest run m.test.ts`');
    expect(text).toMatch(/NOT MET is a HIGH finding tagged with its part id/);
    expect(text).not.toContain('not mine');
    expect(text).not.toContain('already done');
    // Part order follows the part number.
    expect(text.indexOf('PH.2.1')).toBeLessThan(text.indexOf('PH.3.1'));
  });

  it('a host without criteria of its own still gets a block from its parts', () => {
    const q = queue();
    delete (q.tasks[0] as Record<string, unknown>).acceptance;
    const text = DC.gapCriteriaBlock(q.tasks[0], q) as string;
    expect(text).not.toContain('- A1:');
    expect(text).toContain('- PH.2.1: I renders the list');
  });

  it('through reviewerPrompt: the reviewer-gap prompt lists the parts only when the caller passes the queue', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    const q = queue();
    const args = { o: q.tasks[0], type: 'reviewer-gap', folder: '/tmp/pkg', classes: [] };
    const withQueue = R.reviewerPrompt({ ...args, queue: q }) as string;
    expect(withQueue).toContain('- PH.2.1: I renders the list');
    expect(withQueue).toContain('- PH.3.1: M logs the error');
    const without = R.reviewerPrompt(args) as string;
    expect(without).toContain('- A1: host criterion one');
    expect(without).not.toContain('PH.2.1');
    // Another reviewer type never gets the gap block.
    expect(R.reviewerPrompt({ ...args, type: 'reviewer', queue: q })).not.toContain('PH.2.1');
  });

  it('without a queue, or a task without parts, the block is unchanged (no part lines)', () => {
    const q = queue();
    const before = DC.gapCriteriaBlock(q.tasks[0]);
    expect(before).toContain('- A1: host criterion one');
    expect(before).not.toContain('Folded part');
    expect(DC.gapCriteriaBlock(q.tasks[0], { tasks: [q.tasks[0]] })).toBe(before);
    expect(DC.gapCriteriaBlock({ id: 'Z', status: 'review' }, q)).toBeNull();
  });
});
