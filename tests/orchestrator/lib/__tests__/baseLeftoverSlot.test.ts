// baseLeftoverSlot.test.ts: cli/baseHealth.mjs leftoverSlot finds the gate queue slot an acquire child took for this
// process before it was killed (no out file), so the base check adopts it instead of leaving it held under its own pid
// (BASE-WAITBOUNDS-1211-RV1). Slots are made with lib/gateQueue.js tryAcquire in a temporary folder; no process starts.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js');
const load = async () => (await import('../../../../plugin/scripts/orchestrator/cli/baseHealth.mjs')).leftoverSlot;

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-leftover-'));
  made.push(d);
  return d;
};

describe('leftoverSlot', () => {
  it('finds the slot held under this pid since the wait began; release() of it frees the slot', async () => {
    const leftoverSlot = await load();
    const r = root();
    const t0 = Date.now();
    const other = GQ.tryAcquire({ root: r, slots: 2, who: { kind: 'gate' }, pid: 999_999_991, alive: () => true });
    const mine = GQ.tryAcquire({ root: r, slots: 2, who: { kind: 'base' }, alive: () => true });
    expect(other.ok && mine.ok).toBe(true);
    const found = leftoverSlot(r, 2, { sinceMs: t0 });
    expect(found?.dir).toBe(mine.slot.dir);
    expect(GQ.release(found)).toBe(true);
    expect(fs.existsSync(mine.slot.dir)).toBe(false);
    expect(fs.existsSync(other.slot.dir)).toBe(true);
  });

  it('a slot of another pid, one older than the wait, or no slot at all gives null', async () => {
    const leftoverSlot = await load();
    const r = root();
    expect(leftoverSlot(r, 2, { sinceMs: 0 })).toBeNull();
    const t0 = Date.now();
    GQ.tryAcquire({ root: r, slots: 2, who: {}, pid: 999_999_992, alive: () => true });
    expect(leftoverSlot(r, 2, { sinceMs: t0 })).toBeNull();
    GQ.tryAcquire({ root: r, slots: 2, who: {}, now: t0 - 60_000, alive: () => true });
    expect(leftoverSlot(r, 2, { sinceMs: t0 })).toBeNull();
    expect(leftoverSlot(path.join(r, 'missing'), 2)).toBeNull();
  });
});
