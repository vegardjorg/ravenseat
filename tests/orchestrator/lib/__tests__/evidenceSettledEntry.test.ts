// =============================================================
// evidenceSettledEntry.test.ts: FR-111/FR-113 (FLAKE-FR-1), a green gate run is never discarded only because reading
// or writing its evidence met another receive's write (cli/merge/evidence.mjs settledEntry).
//
// Seen 16.12: receive ran the quick gates green, then said "left no evidence" for the tip while other receives held
// gate-evidence.json; the whole gate wait was lost. Locks: a miss of the plain read is read again under the evidence
// lock (the real GE.withStoreLock on a temporary store) and the green entry is found; a read that loses the lock wait
// is tried again after a backoff; an entry that is really not there still gives null after a bounded number of tries.
// Pure logic plus a temporary store file: no process, no CLI, never the real store.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence';
import * as GQ from '../../../../plugin/scripts/orchestrator/lib/gateQueue';

const dirs: string[] = [];
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-settled-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

type Settle = (find: () => unknown, o: { withLock: (fn: () => unknown) => { ran: boolean; value?: unknown }; tries?: number; backoffMs?: number; pause?: (ms: number) => void }) => unknown;
let settledEntry: Settle;
let TRIES: number;
beforeAll(async () => {
  // context.mjs (imported by evidence.mjs) fixes its queue folder at import, and this file runs on the shared unit thread
  // (isolate: false), where that module stays cached for the files after it. So no folder of this file's own: one set
  // here and removed in afterAll left every later file with a deleted folder (TEST-HYGIENE-BUGS-1, audit 18.12 1.3).
  // The run's own default applies: the empty temporary QUEUE_ROOT vitest.config.mjs sets, never the real queue.
  const C = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  if (!path.resolve(String(C.FOLDER)).toLowerCase().startsWith(tmp)) throw new Error(`the queue folder is not a temporary one: ${C.FOLDER}`);
  const E = await import('../../../../plugin/scripts/orchestrator/cli/merge/evidence.mjs');
  settledEntry = E.settledEntry as Settle;
  TRIES = E.EVIDENCE_REREAD_TRIES as number;
});

const SHA = 'c'.repeat(40);
const green = () => GE.entry({ kind: 'quick', sha: SHA, clean: true, exit: 0, gates: ['npm test'], time: new Date().toISOString() } as never);
const findIn = (file: string) => () => GE.latest(GE.readStore(file).entries, { sha: SHA, kinds: ['quick'] } as never) ?? null;

describe('FR-111/FR-113: a green run whose entry the plain read missed is read again under the evidence lock', () => {
  it('acceptance: the plain read misses (a write of another receive was renaming the store), the locked read finds the green entry', () => {
    const file = GE.storeFile(tempDir());
    expect(GE.append(file, green(), { env: {} })).toBe(true);
    const real = findIn(file);
    let plain = 0;
    // The first read is the unlocked one; it fails as a read during another writer's rename does (no entry).
    const find = () => (plain++ === 0 ? null : real());
    const pauses: number[] = [];
    const got = settledEntry(find, { withLock: (fn) => GE.withStoreLock(file, fn, { env: {}, waitMs: 1_000 }), pause: (ms) => pauses.push(ms) }) as { ok?: boolean; sha?: string } | null;
    expect(got).toMatchObject({ ok: true, sha: SHA });
    expect(pauses).toEqual([]);
    // The lock is free again afterwards (another receive can record).
    expect(GE.withStoreLock(file, () => 1, { env: {}, waitMs: 1_000 })).toMatchObject({ ran: true, value: 1 });
  });

  it('a locked read that lost the lock wait is tried again after a backoff, and then finds the entry', () => {
    const entry = { ok: true, sha: SHA };
    let calls = 0;
    const pauses: number[] = [];
    const got = settledEntry(() => (calls > 0 ? entry : null), {
      withLock: (fn) => (++calls === 1 ? { ran: false } : { ran: true, value: fn() }),
      backoffMs: 10,
      pause: (ms) => pauses.push(ms),
    });
    expect(got).toBe(entry);
    expect(pauses).toEqual([10]);
  });

  it('an entry that is really not there gives null after a bounded number of locked reads (no evidence, as before)', () => {
    let locked = 0;
    const pauses: number[] = [];
    const got = settledEntry(() => null, {
      withLock: (fn) => {
        locked++;
        return { ran: true, value: fn() };
      },
      backoffMs: 10,
      pause: (ms) => pauses.push(ms),
    });
    expect(got).toBeNull();
    expect(locked).toBe(TRIES);
    expect(pauses).toEqual(Array.from({ length: TRIES - 1 }, (_, i) => 10 * (i + 1)));
  });

  it('a lock or read error counts as one more miss, never as a throw', () => {
    let n = 0;
    const got = settledEntry(() => null, {
      withLock: () => {
        n++;
        throw new Error('EPERM');
      },
      pause: () => {},
    });
    expect(got).toBeNull();
    expect(n).toBe(TRIES);
  });

  it('a hit on the plain read takes no lock', () => {
    const entry = { ok: true };
    const got = settledEntry(() => entry, {
      withLock: () => {
        throw new Error('no lock expected');
      },
    });
    expect(got).toBe(entry);
  });
});

describe('FR-111/FR-113: a green run whose evidence write lost the lock wait waits again and is recorded (gateEvidence recordRun)', () => {
  it('acceptance: the first write gives up while another receive holds the lock; the retry records the green entry', () => {
    const file = GE.storeFile(tempDir());
    const o = GE.openWindow(file, { env: {}, prune: false });
    expect(o.opened).toBe(true);
    // Another receive holds the evidence lock: a slot of a live process that is not this one (the parent).
    const held = GQ.tryAcquire({ root: GE.lockRoot(file), slots: 1, who: { kind: 'test-holder' }, pid: process.ppid });
    expect(held.ok).toBe(true);
    let waits = 0;
    // onWait is told once per wait for the lock: the holder lets go when the second wait starts (the retry).
    const onWait = () => {
      if (++waits === 2) GQ.release(held.slot);
    };
    const r = GE.recordRun({ file, before: o.window, entry: green(), env: {}, waitMs: 100, pollMs: 20, onWait, ackWaitMs: 50, tableSync: () => [] });
    expect(waits).toBe(2);
    expect(r).toMatchObject({ recorded: true, tampered: false });
    expect(findIn(file)()).toMatchObject({ ok: true, sha: SHA });
  });

  it('a lock that stays held: every try gives up, nothing is recorded and the lock is not taken over', () => {
    const file = GE.storeFile(tempDir());
    const o = GE.openWindow(file, { env: {}, prune: false });
    const held = GQ.tryAcquire({ root: GE.lockRoot(file), slots: 1, who: { kind: 'test-holder' }, pid: process.ppid });
    let waits = 0;
    try {
      const r = GE.recordRun({ file, before: o.window, entry: green(), env: {}, waitMs: 60, pollMs: 20, onWait: () => waits++, writeTries: 2, tableSync: () => [] });
      expect(r).toMatchObject({ recorded: false, gaveUp: true });
      expect(waits).toBe(2);
      expect(findIn(file)()).toBeNull();
    } finally {
      GQ.release(held.slot);
    }
  });
});
