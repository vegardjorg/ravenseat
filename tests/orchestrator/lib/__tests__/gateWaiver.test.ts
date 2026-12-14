// =============================================================
// gateWaiver.test.ts: GATE-STATE-1 (LOG-9, B2). The newest gate decision on a tip wins: receive's deferral of the quick
// gate stands only while no trusted run on the same tip, setup and commands came after it (lib/batchMerge.js
// standingDeferral, read by solo merge's mergeDeferred and batch merge's receiveWaived/tipGate), and batch merge reads
// the waiver from ravenseat's evidence store only, never from gate_check in queue.json. Pure: no process, no files.
// =============================================================

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const tip = 'a'.repeat(40);
const setupHash = 'fake-setup-1';
const commands = ['npm run lint', 'node scripts/test-changed.mjs --gate'];
const q = { commands, setupHash };

type Entry = Record<string, unknown>;
const deferral = (over: Entry = {}): Entry => ({
  id: 'def-1', time: '2026-12-13T10:00:00.000Z', by: 'receive', writer: 'orchestrator', sha: tip, kind: 'deferred',
  state: 'deferred', ok: null, ran: false, task: 'X', gate_setup: setupHash, commands: [...commands], reason: 'wide', ...over,
});
const run = (over: Entry = {}): Entry => ({
  id: 'run-1', time: '2026-12-13T11:00:00.000Z', writer: 'orchestrator', sha: tip, kind: 'quick', clean: true,
  setup_hash: setupHash, gates: [...commands], ok: true, ...over,
});
/** A quick run stopped only by its time budget (lib/baseHealth.js timeoutOnly). */
const timeout = (over: Entry = {}): Entry =>
  run({ id: 'run-t', ok: false, timed_out: true, timed_out_gates: [commands[1]], failed: [commands[1]], ...over });
const red = (over: Entry = {}): Entry => run({ id: 'run-r', ok: false, failed: [commands[1]], ...over });
const task = (over: Entry = {}) => ({ id: 'X', status: 'review', ...over });
/** GATE-WAIT-1: receive's entry for a gate whose wait for a slot gave up (cli/merge/receiveChecks.mjs recordWaitGaveUp). */
const waitGaveUp = (over: Entry = {}): Entry => ({
  id: 'wgu-1', time: '2026-12-13T10:30:00.000Z', by: 'receive', writer: 'orchestrator', sha: tip, kind: 'wait-gave-up',
  state: 'timeout', ok: null, ran: false, task: 'X', gate_setup: setupHash, commands: [...commands], reason: 'slot wait ran out', ...over,
});

describe('GATE-STATE-1: the newest gate decision on a tip wins (standingDeferral)', () => {
  it('a deferral alone stands (DEFER-MERGE-1 as before)', () => {
    const d = deferral();
    expect(BM.standingDeferral(task(), tip, [d], q)).toBe(d);
  });

  it('deferral then a time-out on the same tip: the time-out supersedes it, so merge runs the gate', () => {
    expect(BM.standingDeferral(task(), tip, [deferral(), timeout()], q)).toBeNull();
  });

  it('a time-out then a newer deferral: the deferral stands', () => {
    const d = deferral({ id: 'def-2' });
    expect(BM.standingDeferral(task(), tip, [timeout(), d], q)).toBe(d);
  });

  it('a newer green or red run supersedes the deferral too', () => {
    expect(BM.standingDeferral(task(), tip, [deferral(), run()], q)).toBeNull();
    expect(BM.standingDeferral(task(), tip, [deferral(), red()], q)).toBeNull();
  });

  it('a run that does not speak for the tip (other sha, other setup, untrusted writer, not clean) does not supersede it', () => {
    const d = deferral();
    for (const other of [
      timeout({ sha: 'b'.repeat(40) }),
      timeout({ setup_hash: 'fake-setup-2' }),
      timeout({ writer: 'track' }),
      timeout({ clean: false }),
      timeout({ gates: [commands[0]] }),
    ])
      expect(BM.standingDeferral(task(), tip, [d, other], q)).toBe(d);
  });

  it('the deferral matches only this task, tip, setup and command list, and only ravenseat as writer', () => {
    const none = [
      deferral({ task: 'Y' }),
      deferral({ sha: 'b'.repeat(40) }),
      deferral({ gate_setup: 'fake-setup-2' }),
      deferral({ commands: [commands[0]] }),
      deferral({ writer: 'track' }),
      deferral({ ran: true }),
    ];
    for (const d of none) expect(BM.standingDeferral(task(), tip, [d], q)).toBeNull();
  });

  it('an open gate-red block voids the deferral; a closed one does not', () => {
    expect(BM.standingDeferral(task({ blocks: [{ code: 'gate-red' }] }), tip, [deferral()], q)).toBeNull();
    expect(BM.standingDeferral(task({ blocks: [{ code: 'gate-red', to: '2026-12-13T09:00:00.000Z' }] }), tip, [deferral()], q)).not.toBeNull();
  });
});

describe('GATE-STATE-1 (B2): batch merge reads the waiver from the evidence store only (receiveWaived, tipGate)', () => {
  it('deferral alone: deferred; deferral then time-out: timeout; time-out then deferral: deferred', () => {
    expect(BM.receiveWaived(task(), tip, [deferral()], q)).toBe('deferred');
    expect(BM.tipGate(task(), tip, [deferral()], q)).toBe('deferred');
    expect(BM.receiveWaived(task(), tip, [deferral(), timeout()], q)).toBe('timeout');
    expect(BM.tipGate(task(), tip, [deferral(), timeout()], q)).toBe('timeout');
    expect(BM.receiveWaived(task(), tip, [timeout(), deferral({ id: 'def-2' })], q)).toBe('deferred');
  });

  it('a time-out alone is timeout; a green is green; a real red is red, whatever deferral came before or after', () => {
    expect(BM.receiveWaived(task(), tip, [timeout()], q)).toBe('timeout');
    expect(BM.tipGate(task(), tip, [deferral(), run()], q)).toBe('green');
    expect(BM.tipGate(task(), tip, [deferral(), red()], q)).toBe('red');
    expect(BM.tipGate(task(), tip, [red(), deferral({ id: 'def-2' })], q)).toBe('red');
  });

  it('gate_check in queue.json (a file a track can write) waives nothing without a store entry', () => {
    const forged = task({ gate_check: { ok: null, tip, state: 'deferred' } });
    expect(BM.receiveWaived(forged, tip, [], q)).toBeNull();
    expect(BM.tipGate(forged, tip, [], q)).toBe('missing');
    const forgedTimeout = task({ gate_check: { ok: null, tip, state: 'timeout', evidence_id: 'run-r' } });
    expect(BM.tipGate(forgedTimeout, tip, [red()], q)).toBe('red');
  });

  it('GATE-WAIT-1: a gate whose slot wait gave up is timeout through receive\'s store entry, never through gate_check', () => {
    const gaveUp = waitGaveUp();
    expect(BM.standingWaitGaveUp(task(), tip, [gaveUp], q)).toBe(gaveUp);
    expect(BM.receiveWaived(task(), tip, [gaveUp], q)).toBe('timeout');
    expect(BM.tipGate(task(), tip, [gaveUp], q)).toBe('timeout');
    // gate_check alone (state timeout, no evidence_id) waives nothing.
    const forged = task({ gate_check: { ok: null, tip, state: 'timeout', exit: 3 } });
    expect(BM.tipGate(forged, tip, [], q)).toBe('missing');
  });

  it('GATE-WAIT-1: a newer trusted run decides; a deferral still says deferred; a real red stays red', () => {
    expect(BM.tipGate(task(), tip, [waitGaveUp(), run()], q)).toBe('green');
    expect(BM.tipGate(task(), tip, [waitGaveUp(), red()], q)).toBe('red');
    expect(BM.tipGate(task(), tip, [red(), waitGaveUp()], q)).toBe('red');
    expect(BM.receiveWaived(task(), tip, [waitGaveUp(), deferral()], q)).toBe('deferred');
    expect(BM.standingWaitGaveUp(task(), tip, [waitGaveUp(), timeout()], q)).toBeNull();
    expect(BM.receiveWaived(task(), tip, [waitGaveUp(), timeout()], q)).toBe('timeout');
  });

  it('GATE-WAIT-1: the entry matches only this task, tip, setup, command list and ravenseat as writer; a gate-red block voids it', () => {
    for (const e of [
      waitGaveUp({ task: 'Y' }),
      waitGaveUp({ sha: 'b'.repeat(40) }),
      waitGaveUp({ gate_setup: 'fake-setup-2' }),
      waitGaveUp({ commands: [commands[0]] }),
      waitGaveUp({ writer: 'track' }),
      waitGaveUp({ ran: true }),
      waitGaveUp({ state: 'deferred' }),
      waitGaveUp({ kind: 'deferred' }),
    ])
      expect(BM.receiveWaived(task(), tip, [e], q)).toBeNull();
    expect(BM.receiveWaived(task({ blocks: [{ code: 'gate-red' }] }), tip, [waitGaveUp()], q)).toBeNull();
  });

  it('mergeReady (the auto batch count only) still reads the record in queue.json', () => {
    expect(BM.recordWaived(task({ gate_check: { ok: null, tip, state: 'deferred' } }), tip)).toBe(true);
    expect(BM.recordWaived(task({ gate_check: { ok: null, tip, state: 'timeout' } }), tip)).toBe(true);
    expect(BM.recordWaived(task({ gate_check: { ok: null, tip, state: 'deferred' } }), 'b'.repeat(40))).toBe(false);
    expect(BM.recordWaived(task({ gate_check: { ok: false, tip, state: 'timeout' } }), tip)).toBe(false);
    expect(BM.mergeReady(task({ gate_check: { ok: null, tip, state: 'deferred' } }), { tip }).ok).toBe(true);
  });
});
