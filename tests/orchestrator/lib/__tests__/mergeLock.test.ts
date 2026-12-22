// =============================================================
// mergeLock.test.ts: the rules of lib/mergeLock.js without a repo: when a merge lock is stale, taking and releasing
// it, the in-progress detection from the git markers, and which steps are left for --resume.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ML = require('../../../../plugin/scripts/orchestrator/lib/mergeLock.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-mergelock-'));
  temporary.push(d);
  return d;
};

const NOW = Date.parse('2026-11-02T12:00:00.000Z');

describe('staleReason', () => {
  const lock = (x: Record<string, unknown> = {}) => ({ pid: 42, host: 'here', started: new Date(NOW - 60_000).toISOString(), ...x });
  it('held: same host and the pid runs, younger than the age cap', () => {
    expect(ML.staleReason(lock(), { now: NOW, host: 'here', alive: () => true })).toBeNull();
  });
  it('stale: same host and the pid is gone', () => {
    expect(ML.staleReason(lock(), { now: NOW, host: 'here', alive: () => false })).toMatch(/process 42 on here is no longer running/);
  });
  it('another host: the pid cannot be checked, only the age decides', () => {
    expect(ML.staleReason(lock(), { now: NOW, host: 'there', alive: () => false })).toBeNull();
    const old = lock({ started: new Date(NOW - ML.MAX_AGE_MS - 1).toISOString() });
    expect(ML.staleReason(old, { now: NOW, host: 'there', alive: () => true })).toMatch(/older than 360 min/);
  });
  it('a reused pid does not hold a lock forever: too old is stale on this host too', () => {
    const old = lock({ started: new Date(NOW - ML.MAX_AGE_MS - 1).toISOString() });
    expect(ML.staleReason(old, { now: NOW, host: 'here', alive: () => true })).toMatch(/older than/);
  });
  it('an unreadable lock: stale only when the file is older than a minute (it may be being written)', () => {
    expect(ML.staleReason(null, { now: NOW, mtimeMs: NOW - 1000 })).toBeNull();
    expect(ML.staleReason(null, { now: NOW, mtimeMs: NOW - 120_000 })).toMatch(/cannot be read/);
  });
});

describe('acquire and release', () => {
  it('the first takes it, the second is refused with the holder, release only removes its own lock', () => {
    const d = tmp();
    const a = ML.acquire(d, { task: 'A', now: NOW, pid: 100, host: 'h', alive: () => true });
    expect(a.ok).toBe(true);
    const b = ML.acquire(d, { task: 'B', now: NOW, pid: 200, host: 'h', alive: () => true });
    expect(b).toMatchObject({ ok: false, holder: { task: 'A', pid: 100, host: 'h' } });
    // A foreign lock object (another nonce: the lock is a lib/queueLock.js token) is not released.
    expect(ML.release(d, { ...a.lock, nonce: 'someone-else' })).toBe(false);
    expect(fs.existsSync(ML.lockFile(d))).toBe(true);
    expect(ML.release(d, a.lock)).toBe(true);
    expect(fs.existsSync(ML.lockFile(d))).toBe(false);
  });
  it('a stale lock is taken over and the old holder is reported', () => {
    const d = tmp();
    ML.acquire(d, { task: 'A', now: NOW, pid: 100, host: 'h', alive: () => true });
    const b = ML.acquire(d, { task: 'B', now: NOW, pid: 200, host: 'h', alive: (pid: number) => pid !== 100 });
    expect(b.ok).toBe(true);
    expect(b.tookOver).toMatchObject({ holder: { task: 'A', pid: 100 } });
    // The folder holds B's token only.
    const tokens = fs.readdirSync(ML.lockFile(d));
    expect(tokens).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(ML.lockFile(d), tokens[0]), 'utf8'))).toMatchObject({ task: 'B', pid: 200, command: 'merge' });
    expect(fs.readdirSync(d).filter((f) => f.includes('stale'))).toEqual([]);
  });
  it('the message names the holder and the lock file', () => {
    const t = ML.heldMessage({ file: '/d/merge.lock', holder: { task: 'A', pid: 1, host: 'h', started: 'x', command: 'merge' }, ravenseat: 'ravenseat', id: 'B' });
    expect(t).toContain('merge A (pid 1 on h, started x)');
    expect(t).toContain('/d/merge.lock');
    expect(t).toContain('ravenseat merge B again');
  });
});

describe('heldBy (BATCH-LOCK-1: the auto batch waits for a held merge lock)', () => {
  /** Every file under the lock folder with its bytes, to show heldBy writes nothing. */
  const snapshot = (d: string) => {
    const dir = ML.lockFile(d);
    return fs.readdirSync(dir).map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]);
  };
  it('a live holder: its task, command, pid and start; the lock is left byte-identical', () => {
    const d = tmp();
    const a = ML.acquire(d, { task: 'A', command: 'merge', now: NOW, pid: 100, host: 'h', alive: () => true });
    expect(a.ok).toBe(true);
    const before = snapshot(d);
    const held = ML.heldBy(d, { now: NOW, host: 'h', alive: () => true });
    expect(held).toMatchObject({ task: 'A', command: 'merge', pid: 100, host: 'h', started: new Date(NOW).toISOString() });
    expect(snapshot(d)).toEqual(before);
  });
  it('no lock: null, and no lock folder is made', () => {
    const d = tmp();
    expect(ML.heldBy(d, { now: NOW, host: 'h', alive: () => true })).toBeNull();
    expect(fs.existsSync(ML.lockFile(d))).toBe(false);
  });
  it('a stale lock (a dead pid on this host): null, and the lock is not removed', () => {
    const d = tmp();
    ML.acquire(d, { task: 'A', now: NOW, pid: 100, host: 'h', alive: () => true });
    const before = snapshot(d);
    expect(ML.heldBy(d, { now: NOW, host: 'h', alive: () => false })).toBeNull();
    expect(snapshot(d)).toEqual(before);
  });
  it('the real alive check: this process holds it, a pid that is not running does not', () => {
    const d = tmp();
    ML.acquire(d, { task: 'A', pid: process.pid, host: os.hostname() });
    expect(ML.heldBy(d)).toMatchObject({ task: 'A', pid: process.pid });
    const e = tmp();
    ML.acquire(e, { task: 'B', now: NOW, pid: 2 ** 30, host: os.hostname(), alive: () => true });
    expect(ML.heldBy(e)).toBeNull();
  });
  it('a live legacy merge.lock file is a holder too', () => {
    const d = tmp();
    fs.writeFileSync(ML.legacyFile(d), JSON.stringify({ task: 'OLD', pid: 7, host: 'h', started: new Date(NOW).toISOString() }));
    expect(ML.heldBy(d, { now: NOW, host: 'h', alive: () => true })).toMatchObject({ task: 'OLD', command: 'merge', pid: 7 });
  });

  /** heldBy's answer and how many errors it reported. */
  const heard = (d: string, alive = true) => {
    const errors: Error[] = [];
    const held = ML.heldBy(d, { now: NOW, host: 'h', alive: () => alive, onError: (e: Error) => errors.push(e) });
    return { held, errors: errors.length };
  };
  it.each([
    ['a token being written', 'owner-1.json', ''],
    ['a broken token', 'owner-1.json', '{"pid": 1'],
    ['a token without a holder', 'owner-1.json', '{}'],
    ['a folder with something else in it', 'other.txt', 'x'],
  ])('%s: still null, and onError hears it (REVIEW-GUARDS-FIX-1)', (_what, name, text) => {
    const d = tmp();
    fs.mkdirSync(ML.lockFile(d));
    fs.writeFileSync(path.join(ML.lockFile(d), name), text);
    expect(heard(d)).toEqual({ held: null, errors: 1 });
    expect(ML.heldBy(d, { now: NOW, host: 'h', alive: () => true })).toBeNull();
  });
  it('an empty lock folder and a broken legacy file: null, and onError hears it (REVIEW-GUARDS-FIX-1)', () => {
    const d = tmp();
    fs.mkdirSync(ML.lockFile(d));
    expect(heard(d)).toEqual({ held: null, errors: 1 });
    const e = tmp();
    fs.writeFileSync(ML.legacyFile(e), '{"task"');
    expect(heard(e)).toEqual({ held: null, errors: 1 });
  });
  it('a stale holder below a token being written: null, and onError hears it (REVIEW-GUARDS-FIX-1)', () => {
    const d = tmp();
    ML.acquire(d, { task: 'A', now: NOW, pid: 100, host: 'h', alive: () => true });
    fs.writeFileSync(path.join(ML.lockFile(d), 'owner-2.json'), '');
    expect(heard(d, false)).toEqual({ held: null, errors: 1 });
  });
  it('no lock, a live holder and a stale readable one: onError hears nothing (REVIEW-GUARDS-FIX-1)', () => {
    const d = tmp();
    expect(heard(d)).toEqual({ held: null, errors: 0 });
    ML.acquire(d, { task: 'A', now: NOW, pid: 100, host: 'h', alive: () => true });
    expect(heard(d)).toMatchObject({ held: { task: 'A' }, errors: 0 });
    expect(heard(d, false)).toEqual({ held: null, errors: 0 });
  });
});

describe('gitInProgress', () => {
  it('finds MERGE_HEAD with its sha, and the rebase folder', () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'MERGE_HEAD'), 'abc123\n');
    fs.mkdirSync(path.join(d, 'rebase-merge'));
    const found = ML.gitInProgress((name: string) => path.join(d, name));
    expect(found.map((x: { kind: string }) => x.kind)).toEqual(['merge', 'rebase']);
    expect(found[0].sha).toBe('abc123');
    const text = ML.inProgressMessage(found, { root: '/repo', id: 'B', ravenseat: 'ravenseat', branch: 'queue/B', branchTip: 'fff', branchOf: () => 'queue/A', taskOf: () => 'A' });
    expect(text).toContain('the tip of queue/A');
    expect(text).toContain('ravenseat merge A --resume');
    expect(text).toContain('git merge --abort');
    expect(text).toContain('git rebase --abort');
    expect(text).toContain('Then run ravenseat merge B again. Nothing was done.');
  });
  it('nothing in progress: an empty list', () => {
    const d = tmp();
    expect(ML.gitInProgress((name: string) => path.join(d, name))).toEqual([]);
  });
});

describe('the merge state', () => {
  it('remainingSteps never gives merge, and skips the done ones', () => {
    expect(ML.remainingSteps(['merge', 'migr-push', 'gates', 'done', 'fill'], ['merge', 'migr-push'])).toEqual(['gates', 'done', 'fill']);
    expect(ML.remainingSteps(['merge', 'gates', 'done'], [])).toEqual(['gates', 'done']);
  });
  it('markBefore adds the steps before the current one and keeps the earlier ones', () => {
    expect(ML.markBefore(['gates', 'done', 'fill'], ['merge'], 'done')).toEqual(['merge', 'gates']);
    expect(ML.markBefore(['gates', 'done'], ['merge'], null)).toEqual(['merge', 'gates', 'done']);
  });
  it('write, read and clear; another task id is not read', () => {
    const d = tmp();
    expect(ML.writeState(d, { task: 'A/1', steps_done: ['merge'] })).toBe(true);
    expect(path.basename(ML.stateFile(d, 'A/1'))).toBe('merge-state-A_1.json');
    expect(ML.readState(d, 'A/1')).toMatchObject({ task: 'A/1', steps_done: ['merge'] });
    expect(ML.readState(d, 'A_1')).toBeNull();
    ML.clearState(d, 'A/1');
    expect(ML.readState(d, 'A/1')).toBeNull();
  });
});

describe('readLock retries on transient EBUSY/EPERM (RESILIENCE-CLEANUP-1)', () => {
  it('retries EBUSY and succeeds once readable; returns missing immediately on ENOENT', () => {
    let fails = 2;
    const waits: number[] = [];
    const busyErr = Object.assign(new Error('busy'), { code: 'EBUSY' });
    const fsMod = {
      readFileSync: () => {
        if (fails > 0) {
          fails--;
          throw busyErr;
        }
        return JSON.stringify({ task: 'T1', pid: 42, host: 'h', started: '2026-12-20T00:00:00Z' });
      },
      statSync: () => ({ mtimeMs: 1000 }),
    };
    const r = ML.readLock('/fake/merge.lock', { fsMod, sleep: (ms: number) => void waits.push(ms) });
    expect(r.holder).toMatchObject({ task: 'T1', pid: 42 });
    expect(waits).toEqual([25, 50]);

    const missing = ML.readLock('/fake/missing.lock', {
      fsMod: {
        readFileSync: () => {
          throw Object.assign(new Error('enoent'), { code: 'ENOENT' });
        },
        statSync: () => ({ mtimeMs: 0 }),
      },
      sleep: () => {
        throw new Error('should not sleep on ENOENT');
      },
    });
    expect(missing).toEqual({ missing: true });
  });
});
