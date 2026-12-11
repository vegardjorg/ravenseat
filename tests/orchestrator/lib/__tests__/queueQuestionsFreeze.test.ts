// =============================================================
// queueQuestionsFreeze.test.ts: a resolved question keeps the text the owner answered (Q-FREEZE, PL-FINDING-17).
//
// PL-FINDING-17: setQuestion let any write replace the text of a question the owner had already answered, so the answer
// in `resolutions` (and the decision log) then stood under a question the owner never saw. Locks: (1) a resolved
// question (in `resolved`, or with a resolution) refuses a new text, all or nothing, and says what to do instead;
// (2) the same text (case and whitespace aside) and the other card fields still update; (3) an open question's text
// still changes as before.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js') as {
  setQuestion: (queue: Q, input: object, now?: string, o?: { strict?: boolean; track?: string | null }) => { set: string[]; error: string[] };
  resolve: (queue: Q, ids: string[], o?: { answer?: string | null; by?: string | null; now?: string }) => { resolved: string[]; error: string[] };
};
type Q = { tasks: object[]; question?: Record<string, Record<string, unknown>>; resolved?: string[]; resolutions?: Record<string, object> };

const NOW = '2026-12-11T10:00:00.000Z';
const fresh = (): Q => {
  const queue: Q = { tasks: [] };
  const s = Q.setQuestion(queue, { 'Q-1': { type: 'question', text: 'Ship the export as CSV?', recommendation: 'Yes' }, 'Q-2': { type: 'question', text: 'Other question?' } }, NOW);
  expect(s.error).toEqual([]);
  return queue;
};

describe('a resolved question keeps its text (Q-FREEZE)', () => {
  it('refuses a new text for a resolved question, and changes nothing (all or nothing)', () => {
    const queue = fresh();
    expect(Q.resolve(queue, ['Q-1'], { answer: 'yes', by: 'owner', now: NOW }).error).toEqual([]);
    const before = JSON.stringify(queue);
    const s = Q.setQuestion(queue, { 'Q-1': { text: 'Ship the export as XLSX?' }, 'Q-2': { text: 'Changed open question?' } });
    expect(s.set).toEqual([]);
    expect(s.error).toHaveLength(1);
    expect(s.error[0]).toMatch(/^Q-1: .*resolved.*text cannot change.*new question/);
    expect(JSON.stringify(queue)).toBe(before);
    expect(queue.question?.['Q-1'].text).toBe('Ship the export as CSV?');
  });
  it('a question with only a resolution (not in resolved) is frozen too', () => {
    const queue = fresh();
    queue.resolutions = { 'Q-1': { time: NOW, answer: 'yes', by: 'owner' } };
    expect(Q.setQuestion(queue, { 'Q-1': { text: 'Another text?' } }).error[0]).toMatch(/^Q-1: .*resolved/);
  });
  it('the same text (case and whitespace aside) and the other fields still update', () => {
    const queue = fresh();
    Q.resolve(queue, ['Q-1'], { answer: 'yes', now: NOW });
    const s = Q.setQuestion(queue, { 'Q-1': { text: '  ship the export   as CSV? ', recommendation: 'Yes, CSV first', source: 'plans/x.md' } });
    expect(s).toEqual({ set: ['Q-1'], error: [] });
    expect(queue.question?.['Q-1']).toMatchObject({ text: 'Ship the export as CSV?', recommendation: 'Yes, CSV first', source: 'plans/x.md' });
  });
  it('an open question still takes a new text, as before', () => {
    const queue = fresh();
    expect(Q.setQuestion(queue, { 'Q-2': { text: 'Changed open question?' } })).toEqual({ set: ['Q-2'], error: [] });
    expect(queue.question?.['Q-2'].text).toBe('Changed open question?');
  });
});
