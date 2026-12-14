// =============================================================
// deliveryState.test.ts: DELIVERY-STATE-1 (LOG-5 of the logic review 13.12), the pure part.
//
// `deliver` puts a picked task in review before any receive: it writes delivery_state 'awaiting_receive', a receive that
// records the delivery turns it into 'received' (markReceived), and merge (receiveFirstStop), the batch's eligibility
// (merge --batch and the pulse) and mergeReady stop on a task that waits for receive. A task without the field (delivered before it, or received straight from
// running, with or without reviewers) is never held by it. Pure: no process, no git.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../../../../plugin/scripts/orchestrator/lib/logic/pick.js');
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const ISO = '2026-12-14T10:00:00.000Z';
const TIP = 'e'.repeat(40);

type T = Record<string, unknown> & { id: string; status: string };
const picked = (): { tasks: T[] } => ({
  tasks: [{ id: 'A', status: 'picked', picked_by: 'Kim', picked_at: ISO, branch: 'queue/A' }],
});

describe('DELIVERY-STATE-1: delivered is not received', () => {
  it('deliver marks the delivery awaiting_receive, and merge refuses it with "receive first"', () => {
    const queue = picked();
    const r = P.deliver(queue, 'A', ISO);
    expect(r.task).toMatchObject({ status: 'review', delivered: ISO, delivery_state: 'awaiting_receive', picked_by: 'Kim' });
    expect(P.awaitingReceive(r.task)).toBe(true);
    const stop = P.receiveFirstStop(r.task, { cli: 'ravenseat' });
    expect(stop).toMatch(/^STOP: A was delivered \(ravenseat deliver\) but never received/);
    expect(stop).toContain('Receive first: ravenseat receive A, then ravenseat merge A. Nothing was done.');
  });

  it('receive turns it into received: no stop, also with no reviewers chosen', () => {
    const queue = picked();
    const o = P.deliver(queue, 'A', ISO).task;
    P.markReceived(o);
    expect(o.delivery_state).toBe('received');
    expect(P.awaitingReceive(o)).toBe(false);
    expect(P.receiveFirstStop(o)).toBeNull();
    // An empty reviewer list after receive is "none needed": nothing here stops it.
    expect(P.receiveFirstStop({ ...o, review_reviewers: [] })).toBeNull();
  });

  it('a task without the field is never held, and markReceived does not add it', () => {
    const old: T = { id: 'OLD', status: 'review', review_package: 'x' };
    expect(P.awaitingReceive(old)).toBe(false);
    expect(P.receiveFirstStop(old)).toBeNull();
    P.markReceived(old);
    expect('delivery_state' in old).toBe(false);
    expect(P.markReceived(null)).toBeNull();
  });

  it('only a task in review waits: the field on another status does not stop anything', () => {
    expect(P.awaitingReceive({ id: 'A', status: 'done', delivery_state: 'awaiting_receive' })).toBe(false);
    expect(P.awaitingReceive({ id: 'A', status: 'running', delivery_state: 'awaiting_receive' })).toBe(false);
  });

  it('the batch mergeReady refuses an unreceived delivery even with a green gate on its tip', () => {
    const o = { id: 'A', status: 'review', gate_check: { ok: true, tip: TIP } };
    expect(BM.mergeReady({ ...o, delivery_state: 'awaiting_receive' }, { tip: TIP })).toEqual({
      ok: false,
      reason: 'delivered but not received yet (ravenseat receive A first)',
    });
    expect(BM.mergeReady({ ...o, delivery_state: 'received' }, { tip: TIP })).toEqual({ ok: true, reason: null });
    expect(BM.mergeReady(o, { tip: TIP })).toEqual({ ok: true, reason: null });
  });

  it('merge --batch (eligibility) refuses an unreceived delivery whatever its gate says (off, green or stale)', () => {
    const o = { id: 'A', status: 'review', class: 'K' };
    const facts = { tip: TIP, ahead: 1, done: 'off' };
    for (const gate of ['off', 'green', 'stale'])
      expect(BM.eligibility({ ...o, delivery_state: 'awaiting_receive' }, { ...facts, gate })).toEqual({
        ok: false,
        reason: 'delivered but not received yet (ravenseat receive A first)',
      });
    expect(BM.eligibility({ ...o, delivery_state: 'received' }, { ...facts, gate: 'green' })).toEqual({ ok: true, reason: null });
    expect(BM.eligibility(o, { ...facts, gate: 'green' })).toEqual({ ok: true, reason: null });
  });
});
