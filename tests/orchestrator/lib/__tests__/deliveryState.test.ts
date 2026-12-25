// =============================================================
// deliveryState.test.ts: DELIVERY-STATE-1 (LOG-5 of the logic review 13.12), the pure part.
//
// `deliver` puts a picked task in review before any receive: it writes delivery_state 'awaiting_receive', a receive that
// records the delivery turns it into 'received' (markReceived), and merge (receiveFirstStop), the batch's eligibility
// (merge --batch and the pulse) and mergeReady stop on a task that waits for receive. A task without the field (delivered before it, or received straight from
// running, with or without reviewers) is never held by it. Pure: no process, no git.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

describe('findDeliveries (cli/tracks.mjs): a task handed in with ravenseat deliver', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
  const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
  const ID = 'HANDED-IN-T1'; // no such track folder in the default scratchpad
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'handed-in-'));
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
  let find: (queue: unknown) => any[];
  beforeAll(async () => {
    ({ findDeliveries: find } = (await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs')) as any);
  });

  const handedIn = (more: object = {}) => {
    const queue = { tasks: [{ id: ID, status: 'picked', picked_by: 'Kim', picked_at: ISO, scratchpad: scratch, ...more }] as T[] };
    expect(P.deliver(queue, ID, ISO).error).toBeUndefined();
    return queue;
  };
  /** Writes the task's report with a RESULT line, `min` minutes from the delivery. */
  const report = (min: number) => {
    const file = path.join(scratch, ID, 'track-result.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `RESULT status=DONE branch=queue/${ID} head=880cc399 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n`);
    const at = Date.parse(ISO) / 1000 + min * 60;
    fs.utimesSync(file, at, at);
    return file;
  };

  it('is listed exactly once, with the receive command: no report, one from before the hand-in, one from after it', () => {
    const queue = handedIn();
    expect(find(queue)).toMatchObject([{ id: ID, taskStatus: 'review', status: 'handed in', path: 'no track-result.md', new: true }]);
    expect(L.deliveryLines(find(queue)).join('\n')).toMatch(new RegExp(`^NEW DELIVERY .*: ${ID} handed in, .* receive ${ID}$`));
    const before = report(-5);
    expect(find(queue)).toMatchObject([{ id: ID, status: 'handed in', path: before }]);
    report(5);
    expect(find(queue)).toMatchObject([{ id: ID, status: 'DONE', line: expect.stringMatching(/^RESULT status=DONE/) }]);
    fs.rmSync(path.join(scratch, ID), { recursive: true });
  });

  it('its RECEIVE line in the pulse names the hand-in, and names track-result.md only for a delivery with a RESULT line', async () => {
    const { deliveryItems } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as any;
    const queue = handedIn();
    const [line] = deliveryItems(queue, '<scratchpad>', find(queue));
    expect(line).toMatch(new RegExp(`^RECEIVE ${ID}: handed in with \\S+ deliver .+ ago\\. Next: \\S+ receive ${ID}$`));
    const done = [{ id: ID, status: 'DONE', mtimeMs: Date.now() }];
    expect(deliveryItems(queue, '<scratchpad>', done)[0]).toMatch(new RegExp(`^RECEIVE ${ID}: track-result\\.md DONE, written .+ ago\\. Next: `));
  });

  it('is new until a pulse has reported it, is gone after receive, and a picked task is not listed', () => {
    const queue = handedIn();
    const [first] = find(queue);
    queue.tasks[0].report_seen = first.mtimeMs;
    expect(find(queue)).toMatchObject([{ id: ID, new: false }]);
    P.markReceived(queue.tasks[0]);
    expect(find(queue)).toEqual([]);
    expect(find({ tasks: [{ id: ID, status: 'picked', picked_by: 'Kim', scratchpad: scratch }] })).toEqual([]);
  });

  it('a fix round (resume clears picked_by) is not a hand-in: only its own report counts', () => {
    const queue = handedIn();
    delete queue.tasks[0].picked_by;
    expect(find(queue)).toEqual([]);
  });

  it('is never received by itself on a report it does not have, and its RECEIVE line is not hidden as already received', () => {
    const queue = handedIn();
    const reason = AU.receiveDoubt(queue.tasks[0], { ...find(queue)[0], branch: `queue/${ID}`, tip: TIP });
    expect(reason).toBe('no RESULT line could be read');
  });
});
