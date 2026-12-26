// =============================================================
// foldGap.test.ts: the reviewer-gap prompt lists each folded part's own acceptance (FOLD-2b, lib/doneCheck.js
// gapCriteriaBlock with the queue). A host with two parts gets P<part>.n lines for both, a part's done command as
// P<part>.D, and the rule that a part's NOT MET is a finding tagged with the part id. Without a queue, or for a task
// without parts, the block is the one from before. On D and D+ the main reviewer gets the same block, and the finding log
// row of a gap finding says whether only the gap reviewer had it (gap_only, lib/reviewItems.js logInput). Pure: an
// in-memory queue, no files.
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
    // On K and U the main reviewer gets no criteria when the caller gives no reviewer list: the gap reviewer has them.
    for (const cls of ['K', 'U'])
      expect(R.reviewerPrompt({ ...args, o: { ...q.tasks[0], class: cls }, type: 'reviewer', queue: q })).not.toMatch(/PH\.2\.1|A1:/);
  });

  it('on K and U a main reviewer on the delivery\'s list gets every criterion, folded parts too, and the room to answer them', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    const q = queue();
    for (const cls of ['K', 'U']) {
      const args = { o: { ...q.tasks[0], class: cls }, folder: '/tmp/pkg', classes: [], queue: q };
      const text = R.reviewerPrompt({ ...args, type: 'reviewer', reviewers: ['reviewer', 'reviewer-security'] }) as string;
      expect(text).toContain('answer each listed ID (A1, PH.2.1, PH.2.2, PH.3.1, PH.3.D) on its own line');
      expect(text).toContain('Start the sentence of a NOT MET finding with its ID in brackets');
      // 1,500 and 5 points of 150, rounded.
      expect(text).toContain('at most approx. 2,300 characters');
      expect(R.reviewerPrompt({ ...args, type: 'reviewer-security', reviewers: ['reviewer', 'reviewer-security'] })).not.toContain('A1:');
      // Both run (a plan started the gap reviewer): both name the ID, for the finding log.
      expect(R.reviewerPrompt({ ...args, type: 'reviewer-gap', reviewers: ['reviewer', 'reviewer-gap'] })).toContain('with its ID in brackets');
    }
    // On D the list decides too: without the main reviewer on it, only the gap reviewer has the criteria.
    expect(R.mainChecksCriteria({ class: 'D' }, ['reviewer-gap'])).toBe(false);
  });

  it('on D and D+ the main reviewer prompt lists every criterion, folded parts too, and asks for a MET line each', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    const q = queue();
    for (const cls of ['D', 'D+']) {
      const args = { o: { ...q.tasks[0], class: cls, done_when: 'npm test' }, folder: '/tmp/pkg', classes: [], queue: q };
      const text = R.reviewerPrompt({ ...args, type: 'reviewer' }) as string;
      expect(text).toContain('- A1: host criterion one');
      expect(text).toContain('- D: the done command `npm test`');
      for (const l of ['- PH.2.1: I renders the list', '- PH.2.2: I keeps the order', '- PH.3.1: M logs the error', '- PH.3.D:']) expect(text).toContain(l);
      expect(text).toContain('answer each listed ID (A1, D, PH.2.1, PH.2.2, PH.3.1, PH.3.D) on its own line: `<ID> MET|NOT MET|UNCLEAR <evidence>`');
      // Both reviewers name the ID in the finding, so the finding log can match the two (gap_only).
      expect(text).toContain('Start the sentence of a NOT MET finding with its ID in brackets');
      expect(R.reviewerPrompt({ ...args, type: 'reviewer-gap' })).toContain('Start the sentence of a NOT MET finding with its ID in brackets');
      expect(R.reviewerPrompt({ ...args, type: 'reviewer-security' })).not.toContain('A1:');
    }
    // Nothing to check: no block and no line about IDs.
    expect(R.reviewerPrompt({ o: { id: 'Z', class: 'D' }, type: 'reviewer', folder: '/x', classes: [] })).not.toMatch(/NOT MET/);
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

describe('gap_only: the HIGH and MEDIUM faults only the gap reviewer had, per round (an estimate)', () => {
  const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
  const FLOG = require('../../../../plugin/scripts/orchestrator/lib/findingLog.js');
  type Finding = Record<string, unknown>;
  const f = (code: string, extra: Finding = {}): Finding => ({ code, severity: code[0], mark: 'fix-round', class: 'other', file: 'src/a.ts', line: 40, text: `text ${code}`, ...extra });
  const from = (reviewer: string, round: number, ...items: Finding[]) => RI.itemsFromReport({ counts: {}, items }, { reviewer, round });
  /** The gap reviewer's row for its first finding, with the other reports registered in the order given. */
  const row = (...reports: Finding[][]) => {
    const { items } = RI.mergeItems([], reports.flat(), { now: '2026-12-26T10:00:00Z' });
    const gap = items.find((x: { reviewer: string }) => x.reviewer === 'reviewer-gap');
    return FLOG.makeRow(RI.logInput({ id: 'T', review_items: items }, { ...gap, disposition: { kind: 'fixed', ref: 'abcdef1' } }));
  };

  it('is true when no other reviewer of the round has the fault', () => {
    expect(row(from('reviewer-gap', 1, f('H1')))).toMatchObject({ caught_by: 'review:reviewer-gap', round: 1, gap_only: true });
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 1, f('M1', { file: 'src/b.ts' }))).gap_only).toBe(true);
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 1, f('M1', { line: 51 }))).gap_only).toBe(true);
    // The same place in another round, and the gap reviewer's own second finding there, are no other reviewer's find.
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 2, f('M1', { class: 'contract-drift' }))).gap_only).toBe(true);
    expect(row(from('reviewer-gap', 1, f('M1'), f('M2', { class: 'contract-drift' }))).gap_only).toBe(true);
    // The gap reviewer's own repeat in a later round joins its item as `also`.
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer-gap', 2, f('M1'))).gap_only).toBe(true);
  });

  it('is false when another reviewer has it: the same file within 10 lines, also as a LOW, or joined to the item', () => {
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 1, f('M1', { line: 50, class: 'contract-drift' }))).gap_only).toBe(false);
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer-security', 1, f('L1', { file: 'SRC\\a.ts', line: 31 }))).gap_only).toBe(false);
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 1, f('M4'))).gap_only).toBe(false);
  });

  it('is false for a NOT MET both reviewers raise, wherever they point', () => {
    const none = { file: null, line: null };
    const both = (gapText: string, mainText: string) =>
      row(from('reviewer-gap', 1, f('H1', { ...none, text: gapText })), from('reviewer', 1, f('H1', { file: 'src/z.ts', text: mainText }))).gap_only;
    expect(both('[A2] the order is lost', '[A2] rows come unsorted')).toBe(false);
    expect(both('[A2] the order is lost', 'A2 NOT MET: rows come unsorted')).toBe(false);
    expect(both('[A2] the order is lost', 'A2 is NOT MET: rows come unsorted')).toBe(false);
    expect(both('[A2] the order is lost', '[a2] rows come unsorted')).toBe(false);
    expect(both('[PHOST-1.2.1] [part HOST-1.2] no list', '[PHOST-1.2.1] missing list')).toBe(false);
    expect(both('[A2] the order is lost', '[A1] the list is missing')).toBe(true);
    expect(both('[PH.2.1] no list', '[PH.3.1] no log')).toBe(true);
    expect(both('no criterion named', 'none here either')).toBe(true);
  });

  it('is left out for a LOW, another reviewer, no round, and a round with a finding that could not be read', () => {
    expect(row(from('reviewer-gap', 1, f('L1')))).not.toHaveProperty('gap_only');
    expect(row(from('reviewer-gap', 1, f('M1')), from('reviewer', 1, f('S1', { severity: null, file: null, line: null, invalid: 'no lines' })))).not.toHaveProperty('gap_only');
    const other = RI.logInput({ id: 'T', review_items: [] }, { ...from('reviewer', 1, f('M1'))[0], disposition: null });
    expect(FLOG.makeRow(other)).not.toHaveProperty('gap_only');
    const noRound = RI.logInput({ id: 'T', review_items: [] }, { ...from('reviewer-gap', 1, f('M1'))[0], round: null, disposition: null });
    expect(FLOG.makeRow(noRound)).not.toHaveProperty('gap_only');
  });

  it('the row refuses a gap_only that is not true or false, or from another source', () => {
    const input = { class: '-', severity: 'M', excerpt: 'x' };
    expect(() => FLOG.makeRow({ ...input, caught_by: 'review:reviewer-gap', gap_only: 'yes' })).toThrow(/gap_only/);
    expect(() => FLOG.makeRow({ ...input, caught_by: 'review:reviewer', gap_only: true })).toThrow(/gap_only/);
    expect(FLOG.makeRow({ ...input, caught_by: 'review:reviewer-gap', gap_only: false }).gap_only).toBe(false);
  });
});
