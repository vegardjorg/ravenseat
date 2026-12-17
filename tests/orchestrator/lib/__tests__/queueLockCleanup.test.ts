// =============================================================
// queueLockCleanup.test.ts: the queue lock (lib/queueLock.js) and the merge lock (lib/mergeLock.js) when Windows refuses
// a delete for a moment (a reader, a virus scanner holds the file), and the merge lock on a lock folder without a
// readable holder (RACE-3).
//   * A won takeover whose cleanup of the old token throws still holds the lock: the cleanup is best effort, and what
//     it left is taken out again at release.
//   * A back-out whose delete of its own token fails leaves a token with this process's live pid. The next round
//     recognises it as its own (pid and nonce) and never waits on itself.
//   * The merge lock retries for a short window when no live holder is seen (an empty folder, a token that cannot be
//     read) and fails at once when one is; the message says what it saw.
// The faults go in through the io seam (QL.lockOn({ fs })), on a real temp folder.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
const ML = require('../../../../plugin/scripts/orchestrator/lib/mergeLock.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-lockcleanup-'));
  temporary.push(d);
  return d;
};

const ME = 4242;
const DEAD = 999_991;
const HOST = os.hostname();

/** Real fs with some functions replaced. */
const faultyFs = (hooks: Record<string, unknown>) => new Proxy(fs, { get: (t, k) => (k in hooks ? hooks[k as string] : Reflect.get(t, k)) });

const eperm = (p: string) => Object.assign(new Error(`EPERM: operation not permitted, unlink '${p}'`), { code: 'EPERM' });

/** A clock the sleep moves, so a wait costs no real time. */
const fakeTime = () => {
  let t = Date.now();
  return { now: () => t, sleep: (ms: number) => void (t += ms) };
};

const token = (lock: string, generation: number, pid: number) => {
  fs.mkdirSync(lock, { recursive: true });
  const owner = QL.newOwner({ generation, pid, hostname: HOST });
  fs.writeFileSync(path.join(lock, QL.tokenName(generation)), `${JSON.stringify(owner)}\n`);
  return owner;
};

describe('queueLock: a delete that Windows refuses', () => {
  it('a won takeover whose cleanup of the old token throws still holds the lock, and release takes the rest out', () => {
    const lock = path.join(tmp(), '.lockState');
    token(lock, 1, DEAD);
    const old = path.join(lock, 'owner-1.json');
    let failing = true;
    const rmSync = (p: string, o?: object) => {
      if (failing && path.resolve(p) === path.resolve(old)) throw eperm(p);
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const t = fakeTime();
    const L = QL.lockOn({ fs: faultyFs({ rmSync }), pid: ME, pidAlive: (pid: number) => pid === ME, ...t });
    const got = L.acquire(lock, { waitMs: 2000 });
    expect(got.ok).toBe(true);
    expect(got.me.generation).toBe(2);
    expect(got.tookOver).toMatch(/gone/);
    expect(L.isHeld(lock, got.me)).toBe(true);
    // The old token is still there (the delete was refused); release takes it out once the file is free again.
    expect(fs.existsSync(old)).toBe(true);
    failing = false;
    expect(L.release(lock, got.me)).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('a back-out whose delete keeps failing leaves a token this process recognises as its own: it never waits on itself', () => {
    const lock = path.join(tmp(), '.lockState');
    const own = path.join(lock, 'owner-1.json');
    let failing = true;
    let intruded = false;
    // Right after the first token is written, a token of a dead process turns up (it was released and taken again in
    // between), so the first round backs out; the delete of its own token is refused.
    const writeFileSync = (p: string, data: string, o?: fs.WriteFileOptions) => {
      fs.writeFileSync(p, data, o);
      if (!intruded && path.resolve(p) === path.resolve(own)) {
        intruded = true;
        token(lock, 2, DEAD);
      }
    };
    const rmSync = (p: string, o?: object) => {
      if (failing && path.resolve(p) === path.resolve(own)) throw eperm(p);
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const t = fakeTime();
    const L = QL.lockOn({ fs: faultyFs({ rmSync, writeFileSync }), pid: ME, pidAlive: (pid: number) => pid === ME, ...t });
    // The refused back-out delete is tried by removeWithRetry for 25 + 50 + ... + 1600 = 3175 ms (fake time) before it
    // is kept as a leftover; 6000 covers that plus the takeover round.
    const got = L.acquire(lock, { waitMs: 6000 });
    expect(intruded).toBe(true);
    expect(got.ok).toBe(true);
    expect(got.me.generation).toBe(3);
    // Taken over from the dead holder, not from its own leftover.
    expect(got.tookOver).toMatch(/999991/);
    failing = false;
    expect(L.release(lock, got.me)).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('the back-out retries a delete that fails for a moment', () => {
    const lock = path.join(tmp(), '.lockState');
    const own = path.join(lock, 'owner-1.json');
    let refusals = 2;
    let tries = 0;
    let intruded = false;
    const writeFileSync = (p: string, data: string, o?: fs.WriteFileOptions) => {
      fs.writeFileSync(p, data, o);
      if (!intruded && path.resolve(p) === path.resolve(own)) {
        intruded = true;
        token(lock, 2, ME + 1); // a live holder this time: the lock is not ours to take
      }
    };
    const rmSync = (p: string, o?: object) => {
      if (path.resolve(p) === path.resolve(own)) {
        tries++;
        if (refusals-- > 0) throw eperm(p);
      }
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const t = fakeTime();
    const L = QL.lockOn({ fs: faultyFs({ rmSync, writeFileSync }), pid: ME, pidAlive: (pid: number) => pid === ME || pid === ME + 1, ...t });
    const got = L.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(false);
    expect(tries).toBe(3);
    expect(fs.existsSync(own)).toBe(false);
    expect(fs.readdirSync(lock)).toEqual(['owner-2.json']);
  });

  it('release retries a delete of its own token that fails for a moment', () => {
    const lock = path.join(tmp(), '.lockState');
    const t = fakeTime();
    let refusals = 0;
    let tries = 0;
    const rmSync = (p: string, o?: object) => {
      if (path.basename(p) === 'owner-1.json') {
        tries++;
        if (refusals-- > 0) throw eperm(p);
      }
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const L = QL.lockOn({ fs: faultyFs({ rmSync }), pid: ME, pidAlive: (pid: number) => pid === ME, ...t });
    const got = L.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(true);
    refusals = 2;
    expect(L.release(lock, got.me)).toBe(true);
    expect(tries).toBe(3);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('a release that cannot delete its own token leaves a leftover: the next acquire in this process takes it over, never waits on itself', () => {
    const lock = path.join(tmp(), '.lockState');
    const t = fakeTime();
    let failing = false;
    const rmSync = (p: string, o?: object) => {
      if (failing && path.basename(p) === 'owner-1.json') throw eperm(p);
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const L = QL.lockOn({ fs: faultyFs({ rmSync }), pid: ME, pidAlive: (pid: number) => pid === ME, ...t });
    const first = L.acquire(lock, { waitMs: 0 });
    expect(first.ok).toBe(true);
    failing = true;
    expect(L.release(lock, first.me)).toBe(false);
    expect(fs.readdirSync(lock)).toEqual(['owner-1.json']);
    // Still refused: only my own leftover is in the folder (onlyMine), so it is taken, with no takeover to report.
    const again = L.acquire(lock, { waitMs: 0 });
    expect(again.ok).toBe(true);
    expect(again.me.generation).toBe(2);
    expect(again.tookOver).toBeNull();
    expect(again.previous).toBeNull();
    failing = false;
    expect(L.release(lock, again.me)).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('giving up clears a leftover of this round, so the others are not held up by it until this process ends', () => {
    const lock = path.join(tmp(), '.lockState');
    const own = path.join(lock, 'owner-1.json');
    // RETRY_TRIES in queueLock.js (8): the back-out's delete fails every try, the give-up's succeeds.
    let refusals = 8;
    let leftoverBeforeGiveUp: boolean | null = null;
    let intruded = false;
    const writeFileSync = (p: string, data: string, o?: fs.WriteFileOptions) => {
      fs.writeFileSync(p, data, o);
      if (!intruded && path.resolve(p) === path.resolve(own)) {
        intruded = true;
        token(lock, 2, ME + 1); // a live holder: the lock is not ours to take
      }
    };
    const rmSync = (p: string, o?: object) => {
      if (path.resolve(p) === path.resolve(own)) {
        if (refusals-- > 0) throw eperm(p);
        // The first delete after the back-out gave up: the give-up's. The back-out's token must still be there.
        if (leftoverBeforeGiveUp === null) leftoverBeforeGiveUp = fs.existsSync(own);
      }
      return fs.rmSync(p, o as fs.RmOptions);
    };
    const t = fakeTime();
    const L = QL.lockOn({ fs: faultyFs({ rmSync, writeFileSync }), pid: ME, pidAlive: (pid: number) => pid === ME || pid === ME + 1, ...t });
    const got = L.acquire(lock, { waitMs: 0 });
    expect(got.ok).toBe(false);
    expect(refusals).toBeLessThan(0);
    expect(leftoverBeforeGiveUp).toBe(true);
    expect(fs.existsSync(own)).toBe(false);
    expect(fs.readdirSync(lock)).toEqual(['owner-2.json']);
  });
});

describe('mergeLock: a lock folder without a readable holder', () => {
  it('an empty .mergeLock folder younger than the empty-folder age is taken after a short retry, not refused at once', () => {
    const d = tmp();
    const lock = ML.lockFile(d);
    fs.mkdirSync(lock);
    const back = (Date.now() - 1700) / 1000;
    fs.utimesSync(lock, back, back);
    const got = ML.acquire(d, { task: 'B' });
    expect(got.ok).toBe(true);
    expect(got.tookOver?.reason).toMatch(/empty/);
    expect(ML.release(d, got.lock)).toBe(true);
  });

  it('an empty folder that stays fails after the retry window, and the message says an empty folder was seen', () => {
    const d = tmp();
    fs.mkdirSync(ML.lockFile(d));
    const started = Date.now();
    const got = ML.acquire(d, { task: 'B', retryMs: 300 });
    expect(got.ok).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    const text = ML.heldMessage({ ...got, ravenseat: 'ravenseat', id: 'B' });
    expect(text).toMatch(/empty lock folder/);
    expect(text).not.toMatch(/lock file cannot be read/);
  });

  it('a token that cannot be read is named as such after the retry', () => {
    const d = tmp();
    const lock = ML.lockFile(d);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner-1.json'), '{"pid": 12');
    const got = ML.acquire(d, { task: 'B', retryMs: 200 });
    expect(got.ok).toBe(false);
    expect(got.holder).toBeNull();
    expect(ML.heldMessage({ ...got, id: 'B' })).toMatch(/owner-1\.json.*cannot be read/);
  });

  it('the message without what was seen (an older caller) is still true for the lock folder', () => {
    const text = ML.heldMessage({ file: '/d/.mergeLock', holder: null, id: 'B' });
    expect(text).not.toMatch(/lock file cannot be read/);
    expect(text).toMatch(/no running merge/);
  });

  it('a live holder is refused at once, without a retry', () => {
    const d = tmp();
    const a = ML.acquire(d, { task: 'A', pid: 100, host: 'h', alive: () => true });
    expect(a.ok).toBe(true);
    let slept = 0;
    const b = ML.acquire(d, { task: 'B', pid: 200, host: 'h', alive: () => true, sleep: () => void slept++ });
    expect(b).toMatchObject({ ok: false, holder: { task: 'A', pid: 100 } });
    expect(slept).toBe(0);
    expect(ML.heldMessage({ ...b, id: 'B' })).toMatch(/merge A \(pid 100/);
  });

  it('a live holder below a newer token that cannot be read is named as the holder, not "no running merge"', () => {
    const d = tmp();
    const lock = ML.lockFile(d);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner-1.json'), `${JSON.stringify(QL.newOwner({ generation: 1, pid: 100, hostname: 'h', meta: { task: 'A', command: 'merge' } }))}\n`);
    fs.writeFileSync(path.join(lock, 'owner-2.json'), '{"pid": 12');
    const b = ML.acquire(d, { task: 'B', pid: 200, host: 'h', alive: () => true, retryMs: 0 });
    expect(b).toMatchObject({ ok: false, holder: { task: 'A', pid: 100 } });
    const text = ML.heldMessage({ ...b, id: 'B' });
    expect(text).not.toMatch(/no running merge/);
    expect(text).toMatch(/merge A \(pid 100/);
  });

  it('a holder on another host is refused at once too (it is a real holder, judged by age)', () => {
    const d = tmp();
    fs.mkdirSync(ML.lockFile(d));
    fs.writeFileSync(path.join(ML.lockFile(d), 'owner-1.json'), `${JSON.stringify(QL.newOwner({ generation: 1, pid: 77, hostname: 'elsewhere' }))}\n`);
    let slept = 0;
    const b = ML.acquire(d, { task: 'B', sleep: () => void slept++ });
    expect(b.ok).toBe(false);
    expect(slept).toBe(0);
    expect(b.holder).toMatchObject({ pid: 77, host: 'elsewhere' });
  });
});
