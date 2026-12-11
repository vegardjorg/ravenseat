// =============================================================
// redteam/receiveLane-cli.test.ts: the receive lane follows gateQueue.slots, and a lane wait that runs out is
// NOT RECEIVED with a non-zero exit (RCV-LOCK; FR-66 and FR-81 in plans/friction-log.md).
//
// Why: on 10.12 the owner raised gateQueue.slots to 2, yet two receives still could not run their gates side by side,
// because the receive lane had a one-at-a-time lock of its own. OWN-1's receive waited 30 min behind RP-1's and then
// ended in a way that read as success. Now the lane has gateQueue.slots places (cli/merge/receiveChecks.mjs
// takeReceiveLane), its wait line names that count, and a wait that runs out exits 1 with one NOT RECEIVED line and
// leaves the delivery unreceived, so the pulse lists it again.
// The one-slot wait and the run once the lane is free: __tests__/redteam/fixPlateau-cli.test.ts (RCV-1).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './project';

/** A green quick gate that leaves one line in `ran` for every run, so a test can say whether it started. */
function countingGate() {
  const dir = tmp('rcvlock-gate-');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    "require('fs').appendFileSync(require('path').join(__dirname, 'ran'), 'run\\n'); console.log('all green');\n",
  );
  const runs = () => (fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').split('\n').filter(Boolean).length : 0);
  return { command: `node "${file}"`, runs };
}

/** A project with task A delivered, the gate queue on in its own folder, and `slots` places in the receive lane. */
function setup(slots: number) {
  const g = countingGate();
  const p = project({ gates: [g.command], config: { gateQueue: { slots, maxWaitMin: 0.05 } }, tasks: [task('A')] });
  const scratch = p.localDelivers('A');
  // The report is written just before the task's start time is set: move it after the start, as a real delivery is.
  const later = Date.now() / 1000 + 60;
  fs.utimesSync(path.join(scratch, 'A', 'track-result.md'), later, later);
  const root = tmp('rcvlock-queue-');
  Object.assign(p.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: root });
  /** Another receive holds place `n` of the lane: a live process (this test's own) with a fresh start time. */
  const hold = (n: number, track: string) => {
    const slot = path.join(root, 'receive', `slot-${n}`);
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(
      path.join(slot, 'holder.json'),
      `${JSON.stringify({ project: 'other', kind: 'receive', track, pid: process.pid, started: new Date().toISOString() })}\n`,
    );
    return slot;
  };
  const A = () => p.taskOf('A') as { status: string; report_received?: number };
  return { p, g, A, hold };
}

describe('RCV-LOCK: the receive lane has gateQueue.slots places', () => {
  it('gateQueue.slots 2: a receive runs its gates while another receive holds one place', () => {
    const { p, g, A, hold } = setup(2);
    const other = hold(0, 'B');
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/RECEIVE GATE QUEUE: A waits/);
    expect(r.out).not.toMatch(/NOT RECEIVED/);
    expect(g.runs()).toBe(1);
    expect(A().status).toBe('review');
    // The other receive's place is left alone; A's own place is given back when receive ends.
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(other), 'slot-1'))).toBe(false);
  }, 240_000);

  it('gateQueue.slots 2 with both places held: the wait line names the count, not "one at a time"', () => {
    const { p, g, hold } = setup(2);
    hold(0, 'B');
    hold(1, 'C');
    const r = p.run('receive', 'A');
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/RECEIVE GATE QUEUE: A waits; another receive runs its gates now \(B of other, pid \d+; C of other, pid \d+\)/);
    expect(r.out).toMatch(/2 receive gates at a time on this machine \(gateQueue\.slots\)/);
    expect(r.out).not.toMatch(/One receive gate at a time/);
    expect(g.runs()).toBe(0);
  }, 240_000);
});

describe('RCV-LOCK: a receive lane wait that runs out is not received', () => {
  it('exits 1 with one NOT RECEIVED line; nothing ran, no status changed, and the delivery is still pending', () => {
    const { p, g, A, hold } = setup(1);
    hold(0, 'B');
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(1);
    const lines = r.out.split(/\r?\n/).filter((l) => /NOT RECEIVED/.test(l));
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatch(/^NOT RECEIVED: A waited \d+ min for the receive lane \(held by B of other, pid \d+\); its gates did not run and nothing was received\. No status changed/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('running');
    expect(A().report_received).toBeUndefined();
    // The pulse reads the delivery as not received: it is still listed, so the next tick offers the receive again.
    const d = p.run('deliveries');
    expect(d.code, d.out).toBe(0);
    expect(d.out).toMatch(/^A \(running\) +RESULT status=DONE[\s\S]*→ ravenseat receive A/m);
  }, 240_000);
});
