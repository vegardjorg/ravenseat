// =============================================================
// gateQueueLane.test.ts: GATE-FASTLANE-1, small receive gates take the fast lane (lib/gateQueue.js receiveLane, setupFrom
// with QUEUE_GATE_LANE=fast, gates.mjs's lane cap), receive's gate time apart from its waits (gateTimeLine), and the
// pulse's GATE QUEUE line counting every lane (machineSnapshot).
//
// Measured 13.12: two class K receive gates ran 5.9 s and 5.7 s, yet receive reported 741 s and 608 s: 12 min each in
// the gate queue behind a merge's full run, while pulse-check said "0 waiting". Locks: (A1) with a live run holding gate
// slot 1, a small plan takes the fast lane; (A2) a plan over the limit keeps the normal lane; (A3) the gate time line
// names the run time and the waits apart; (A4) a receive waiting in the receive lane is counted. The same with the real
// gates.mjs (A1/A2 and the lane cap) in __tests__/gateQueueLaneFlow.test.ts.
// Temporary folders only: never the real queue or the machine's real gate queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as GQ from '../../../../plugin/scripts/orchestrator/lib/gateQueue';
import * as V from '../../../../plugin/scripts/orchestrator/lib/gateQueueView';

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* left for the OS */
    }
  }
});

function tempDir(prefix = 'queue-fastlane-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
}

const setup = (over: Record<string, unknown> = {}, env: Record<string, string> = {}) => GQ.setupFrom({ gateQueue: over }, { QUEUE_GATE_QUEUE_DIR: path.join(os.tmpdir(), 'x-gq'), ...env });

describe('GATE-FASTLANE-1: receiveLane, the decision from the plan', () => {
  it('A1: a small plan takes the fast lane (few files, estimate under fastMaxMin), and says so in one line', () => {
    const r = GQ.receiveLane({ estimate: { seconds: 5, files: 8 }, setup: setup(), id: 'MODEL-AB-1', env: {} });
    expect(r.fast).toBe(true);
    expect(r.line).toMatch(/^FAST LANE: MODEL-AB-1's quick gate plan is small \(8 test files, estimated 5 s\)/);
    expect(r.line).toMatch(/gateQueue\.fastMaxMin/);
    // Hotfix 13.12 (P0-2): the lane has gate slots of its own, not an evidence lock of its own, so the line never
    // promises that it skips a merge's full run of the same project; a run that reaches the cap runs again in the
    // normal lane (it does not stop).
    expect(r.line).not.toMatch(/never behind a merge/);
    expect(r.line).toMatch(/still waits for this project's evidence lock while another run of this project records evidence/);
    expect(r.line).toMatch(/runs again in the normal lane/);
    // Unit tests only counts as small whatever the file count, while the estimate is under the cap and the picker's
    // makeup says no e2e and no heavy file (OPT-3).
    expect(GQ.receiveLane({ estimate: { seconds: 40, files: 300, unit: 300, e2e: 0, heavy: 0 }, unitOnly: true, setup: setup(), env: {} }).fast).toBe(true);
  });

  it('OPT-3: an unknown file count is not few files, and --unit-only is light only when the makeup has no e2e or heavy file', () => {
    // null and a missing count were Number(null) = 0 = "few files" before.
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: null }, setup: setup(), env: {} })).toMatchObject({ fast: false, why: expect.stringMatching(/does not say how many test files/) });
    expect(GQ.receiveLane({ estimate: { seconds: 5 }, setup: setup(), env: {} }).fast).toBe(false);
    // unitOnlyPick keeps a changed e2e file too: --unit-only alone is not light.
    expect(GQ.receiveLane({ estimate: { seconds: 40, files: 300 }, unitOnly: true, setup: setup(), env: {} })).toMatchObject({ fast: false, why: expect.stringMatching(/does not say what it is made of/) });
    expect(GQ.receiveLane({ estimate: { seconds: 40, files: 300, unit: 298, e2e: 2, heavy: 0 }, unitOnly: true, setup: setup(), env: {} })).toMatchObject({ fast: false, why: expect.stringMatching(/2 e2e and 0 heavy/) });
    expect(GQ.receiveLane({ estimate: { seconds: 40, files: 300, unit: 299, e2e: 0, heavy: 1 }, unitOnly: true, setup: setup(), env: {} }).fast).toBe(false);
    // A few-file plan still takes the fast lane on its count (its estimate, heavy files included, is under the cap).
    expect(GQ.receiveLane({ estimate: { seconds: 60, files: 3, unit: 2, e2e: 1, heavy: 1 }, setup: setup(), env: {} }).fast).toBe(true);
  });

  it('A2: a plan over the limit, without an estimate, or with the lane off keeps the normal lane', () => {
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: 11 }, setup: setup(), env: {} })).toMatchObject({ fast: false, why: expect.stringMatching(/11 test files, over gateQueue\.fastReceiveMaxFiles \(10\)/) });
    expect(GQ.receiveLane({ estimate: { seconds: 300, files: 2 }, setup: setup(), env: {} })).toMatchObject({ fast: false, why: expect.stringMatching(/not under gateQueue\.fastMaxMin/) });
    expect(GQ.receiveLane({ estimate: { seconds: 300, files: 2 }, unitOnly: true, setup: setup(), env: {} }).fast).toBe(false);
    expect(GQ.receiveLane({ estimate: null, setup: setup(), env: {} }).fast).toBe(false);
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: 2 }, setup: setup({ fastSlots: 0 }), env: {} }).fast).toBe(false);
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: 2 }, setup: setup(), env: { QUEUE_FAST_LANE: 'off' } }).fast).toBe(false);
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: 2 }, setup: setup({}, { QUEUE_GATE_QUEUE: 'off' }), env: {} }).fast).toBe(false);
    // The setting moves the limit.
    expect(GQ.receiveLane({ estimate: { seconds: 5, files: 11 }, setup: setup({ fastReceiveMaxFiles: 12 }), env: {} }).fast).toBe(true);
  });

  it('setupFrom: QUEUE_GATE_LANE=fast gives the fast lane root and fastSlots; without it the machine slots', () => {
    const normal = setup({ slots: 2, fastSlots: 3 });
    expect(normal).toMatchObject({ lane: 'normal', slots: 2, root: path.join(os.tmpdir(), 'x-gq') });
    const fast = setup({ slots: 2, fastSlots: 3 }, { QUEUE_GATE_LANE: 'fast' });
    expect(fast).toMatchObject({ lane: 'fast', slots: 3, root: path.join(os.tmpdir(), 'x-gq', 'fast') });
    expect(setup({ fastSlots: 0 }, { QUEUE_GATE_LANE: 'fast' }).lane).toBe('normal');
  });
});

describe('GATE-FASTLANE-1 (A3): the gate time apart from the waits', () => {
  it('names the run time, then the waits per lane', () => {
    expect(GQ.gateTimeLine({ id: 'K-1', ranSec: 5.9, slotWaitSec: 660, laneWaitSec: 0 })).toBe(
      'GATE TIME (K-1): ran 5.9 s after 11 min in the gate queue (receive lane 0 s, gate slot 11 min).',
    );
    expect(GQ.gateTimeLine({ id: 'K-1', ranSec: 5.7, fast: true })).toBe('GATE TIME (K-1): ran 5.7 s in the fast lane, no wait for the gate queue.');
  });

  it('P0-2: time outside the gate queue (the evidence lock a same-project run holds, set-up) is named, never hidden', () => {
    // A fast-lane run that waited 30 min for the evidence lock: "no wait for the gate queue" alone hid that.
    expect(GQ.gateTimeLine({ id: 'K-1', ranSec: 5.7, fast: true, wallSec: 1805.7 })).toBe(
      "GATE TIME (K-1): ran 5.7 s in the fast lane, no wait for the gate queue; 30 min more went to set-up and other waits (such as this project's evidence lock, held while another run of it records evidence).",
    );
    expect(GQ.gateTimeLine({ id: 'K-1', ranSec: 5.9, slotWaitSec: 660, wallSec: 1265.9 })).toBe(
      "GATE TIME (K-1): ran 5.9 s after 11 min in the gate queue (receive lane 0 s, gate slot 11 min); 10 min more went to set-up and other waits (such as this project's evidence lock, held while another run of it records evidence).",
    );
    // Under a minute of set-up is noise: the line stays short.
    expect(GQ.gateTimeLine({ id: 'K-1', ranSec: 5.7, fast: true, wallSec: 30 })).toBe('GATE TIME (K-1): ran 5.7 s in the fast lane, no wait for the gate queue.');
  });
});

describe('GATE-FASTLANE-1 (A4): the GATE QUEUE line counts a receive that waits for the receive lane', () => {
  it('a ticket in the receive lane is counted; the gate slots alone missed it', () => {
    const root = tempDir();
    const s = GQ.setupFrom({}, { QUEUE_GATE_QUEUE_DIR: root });
    // A receive holds the lane, a second one waits for it (takeReceiveLane's ticket).
    const laneRoot = path.join(root, GQ.RECEIVE_DIR);
    const held = GQ.tryAcquire({ root: laneRoot, slots: 1, who: { project: 'p', kind: 'receive', track: 'A' } });
    expect(held.ok).toBe(true);
    const ticket = GQ.receiveTicket(laneRoot, { project: 'p', track: 'B' });
    expect(ticket).toBeTruthy();
    // Before: only the gate slots were read.
    expect(V.pulseLine(V.snapshot({ root: s.root, slots: s.slots }), { slots: s.slots })).toBeNull();
    const line = V.pulseLine(GQ.machineSnapshot(s, V.snapshot), { slots: s.slots });
    expect(line).toMatch(/GATE QUEUE: slot 1: receive \(receive lane\) gates of p \(A\)/);
    expect(line).toMatch(/; 1 waiting \(1\. receive receive \(receive lane\) gates of p \(B\)/);
    GQ.leaveLine(ticket);
    GQ.release((held as { slot: unknown }).slot as never);
  });
});
