// REVIEW-PILE (owner 11.12): an answered question closes its block at resolve, and pulse-check lists review tasks
// nobody has touched (RESUME, STUCK, IDLE) instead of staying SILENT for days.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { reviewIdleItems } = require('../../../../plugin/scripts/orchestrator/lib/reviewIdle.js');
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');

const NOW = Date.parse('2026-12-11T15:00:00Z');
const OLD = '2026-12-11T10:00:00Z';
const task = (id: string, extra: object = {}) => ({ id, status: 'review', review_at: OLD, ...extra });
const qBlock = (ids: string[]) => ({ code: 'track-question', from: OLD, registered: ids });

describe('reviewIdleItems', () => {
  it('RESUME when every registered question is resolved', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1'])] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^RESUME A \(untouched 5 h\).*resume A --reason context/)]);
  });

  it('nothing for a task whose round is reserved or running: a RESUME or IDLE would start a second agent (audit P0-1)', () => {
    const reserved = { id: 'a2', state: 'reserved', round: 2, reserved: OLD };
    const running = { id: 'a2', state: 'running', round: 2, reserved: OLD, started: OLD };
    for (const x of [reserved, running]) {
      const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1'])], attempts: [x] }), task('B', { attempts: [x] })] };
      expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
    }
    const ended = { id: 'a2', state: 'ended', round: 2, reserved: OLD, started: OLD, ended: OLD };
    expect(reviewIdleItems({ tasks: [task('B', { attempts: [ended] })] }, { now: NOW })).toEqual([expect.stringMatching(/^IDLE B /)]);
  });

  it('RESUME at once after the answer, also inside idleMin', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { review_at: '2026-12-11T14:55:00Z', blocks: [qBlock(['A-1'])] })] };
    expect(reviewIdleItems(q, { now: NOW, idleMin: 60 })).toEqual([expect.stringMatching(/^RESUME A /)]);
  });

  it('nothing while a question on waiting_on is open, even without a block', () => {
    const q = { resolved: [], tasks: [task('A', { waiting_on: ['A-9'] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
    q.resolved = ['A-9'];
    expect(reviewIdleItems(q, { now: NOW })).toEqual([expect.stringMatching(/^IDLE A /)]);
  });

  it('a string remark counts as a touch by its leading ISO time', () => {
    const q = { tasks: [task('A', { remarks: ['2026-12-11T14:50:00.000Z merged with conflicts resolved'] })] };
    expect(reviewIdleItems(q, { now: NOW, idleMin: 60 })).toEqual([]);
  });

  it('nothing while a registered question is still open (the owner\'s, never ACTION)', () => {
    const q = { resolved: ['A-1'], tasks: [task('A', { blocks: [qBlock(['A-1', 'A-2'])] })] };
    expect(reviewIdleItems(q, { now: NOW })).toEqual([]);
  });

  it('STUCK on another open block, IDLE without one', () => {
    const q = { tasks: [task('A', { blocks: [{ code: 'gate-red', from: OLD }] }), task('B')] };
    const out = reviewIdleItems(q, { now: NOW });
    expect(out[0]).toMatch(/^STUCK A .*block gate-red/);
    expect(out[1]).toMatch(/^IDLE B .*merge B/);
  });

  it('nothing within idleMin, for a picked task or outside review', () => {
    const fresh = task('A', { review_at: '2026-12-11T14:30:00Z' });
    const picked = task('B', { picked_by: 'me' });
    const running = { ...task('C'), status: 'running' };
    expect(reviewIdleItems({ tasks: [fresh, picked, running] }, { now: NOW, idleMin: 60 })).toEqual([]);
  });

  it('a closed block counts as no block', () => {
    const q = { tasks: [task('A', { blocks: [{ code: 'gate-red', from: OLD, to: OLD }] })] };
    expect(reviewIdleItems(q, { now: NOW })[0]).toMatch(/^IDLE A/);
  });
});

describe('resolve closes answered question blocks', () => {
  const queue = () => ({
    question: { 'A-1': { q: 'x' }, 'A-2': { q: 'y' } },
    resolved: [] as string[],
    tasks: [
      task('A', { blocks: [qBlock(['A-1', 'A-2'])] }),
      task('B', { blocks: [{ code: 'gate-red', from: OLD }] }),
      { ...task('C', { blocks: [qBlock(['A-1'])] }), status: 'done' },
    ],
  });

  it('keeps the block open until every registered question is answered, then closes it', () => {
    const q: any = queue();
    expect(Q.resolve(q, ['A-1'], { answer: 'yes', now: OLD }).unblocked).toEqual([]);
    expect(q.tasks[0].blocks[0].to).toBeUndefined();
    const r = Q.resolve(q, ['A-2'], { answer: 'no', now: '2026-12-11T11:00:00Z' });
    expect(r.unblocked).toEqual(['A']);
    expect(q.tasks[0].blocks[0].to).toBe('2026-12-11T11:00:00.000Z');
  });

  it('leaves other blocks and finished tasks alone', () => {
    const q: any = queue();
    Q.resolve(q, ['A-1', 'A-2'], { answer: 'ok', now: OLD });
    expect(q.tasks[1].blocks[0].to).toBeUndefined();
    expect(q.tasks[2].blocks[0].to).toBeUndefined();
  });
});
