// =============================================================
// pidIdentity.test.ts: a lock or run whose holder is dead never reads as held, also when its pid was handed to another
// process (lock-hang audit 07.12, LH-4, LH-5, LH-6; task LH-T1).
//
// Proven where it is enforced:
//   - holderAlive (lib/pidIdentity.js): false for a gone pid, for a holder that started before the last boot, and for a
//     live pid whose own start time is later than the recorded one; true for a live holder that started after boot,
//     and for a holder without a readable start time (the old pid-only rule).
//   - heartbeatStale: a holder's own old beat, or no beat from a holder older than the limit, is stale.
//   - R1 (LH-4): a wait-mode run 30 days old with hardSec 60 and a live (reused) pid is lost, and startOrAttach starts a
//     new run instead of attaching to it.
//   - R4 (LH-6): the queue lock and the merge lock take over a token that started before the last boot, even when its
//     pid is alive; a live token from after the boot is still never taken over.
//   - The `ravenseat wait` lock (LH-5): a token with a live foreign pid whose heartbeat is 5 min old is taken over; with a
//     fresh heartbeat the second waiter still says ALREADY WAITING.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const PI = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js');
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
const ML = require('../../../../plugin/scripts/orchestrator/lib/mergeLock.js');
const WM = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** The last boot, as this machine reports it. */
const bootMs = () => Date.now() - os.uptime() * 1000;

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('holderAlive: one pid identity check', () => {
  const NOW = Date.parse('2026-12-07T12:00:00.000Z');
  const UP = 3600; // booted 11:00
  const alive = () => true;
  const o = (x: object = {}) => ({ isAlive: alive, now: NOW, uptime: UP, startTimeOf: () => NaN, ...x });

  it('a gone pid is dead, whatever its start', () => {
    expect(PI.holderAlive({ pid: 42, started: new Date(NOW - MIN).toISOString() }, o({ isAlive: () => false }))).toBe(false);
  });

  it('a live pid that started after the boot is alive; one that started before the boot is a reused pid', () => {
    expect(PI.holderAlive({ pid: 42, started: '2026-12-07T11:30:00.000Z' }, o())).toBe(true);
    expect(PI.holderAlive({ pid: 42, started: '2026-12-07T10:58:00.000Z' }, o())).toBe(false);
    // Within the slack for clock steps: still alive.
    expect(PI.holderAlive({ pid: 42, started: '2026-12-07T10:59:30.000Z' }, o())).toBe(true);
  });

  it('a live pid whose own start is later than the recorded start belongs to a newer process', () => {
    const started = '2026-12-07T11:10:00.000Z';
    expect(PI.holderAlive({ pid: 42, started }, o({ startTimeOf: () => Date.parse('2026-12-07T11:40:00.000Z') }))).toBe(false);
    expect(PI.holderAlive({ pid: 42, started }, o({ startTimeOf: () => Date.parse('2026-12-07T11:09:59.000Z') }))).toBe(true);
  });

  it('no readable start: the pid is the only test (the safe side)', () => {
    expect(PI.holderAlive({ pid: 42 }, o())).toBe(true);
    expect(PI.holderAlive({ pid: 42, started: 'then' }, o())).toBe(true);
  });

  it('the real checks: this process is alive with its start, and its own start time (where known) is before now', () => {
    expect(PI.holderAlive({ pid: process.pid, started: new Date().toISOString() })).toBe(true);
    expect(PI.holderAlive({ pid: process.pid, started: new Date(bootMs() - 5 * MIN).toISOString() })).toBe(false);
    const own = PI.processStartMs(process.pid);
    if (Number.isFinite(own)) expect(own).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('osStartMs reads a WMI time with its own UTC offset and a ps elapsed time; anything else is unknown', () => {
    // Central Europe, 25 Oct 2026: 02:30 summer time (+120) comes before 02:30 winter time (+060).
    expect(PI.dmtfMs('20261025023000.000000+120')).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(PI.dmtfMs('20261025023000.000000+060')).toBe(Date.UTC(2026, 9, 25, 1, 30));
    expect(PI.dmtfMs('20261025023000.500000-300')).toBe(Date.UTC(2026, 9, 25, 7, 30, 0, 500));
    expect(PI.dmtfMs('')).toBeNaN();
    expect(PI.dmtfMs('2026-10-25')).toBeNaN();
    expect(PI.etimeMs('1-01:01:01')).toBe(90_061_000);
    expect(PI.etimeMs('00:05')).toBe(5000);
    expect(PI.etimeMs('bad')).toBeNaN();
  });

  it('heartbeatStale: the holder\'s own old beat, or no beat from a holder older than the limit', () => {
    const now = NOW;
    const maxAgeMs = 90_000;
    const started = new Date(now - 10 * MIN).toISOString();
    expect(PI.heartbeatStale({ pid: 7, started, beat: { pid: 7, beatAt: new Date(now - 5 * MIN).toISOString() }, now, maxAgeMs })).toBe(true);
    expect(PI.heartbeatStale({ pid: 7, started, beat: { pid: 7, beatAt: new Date(now - 30_000).toISOString() }, now, maxAgeMs })).toBe(false);
    // A beat from another (earlier) waiter says nothing about this one: its own age decides.
    expect(PI.heartbeatStale({ pid: 7, started, beat: { pid: 8, beatAt: new Date(now).toISOString() }, now, maxAgeMs })).toBe(true);
    expect(PI.heartbeatStale({ pid: 7, started: new Date(now - 5_000).toISOString(), beat: null, now, maxAgeMs })).toBe(false);
  });
});

describe('R1 (LH-4): a wait-mode run never reads as running past its cap or across a boot', () => {
  const plant = (folder: string, id: string, meta: object) => {
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, what: 'gates', ...meta }));
    fs.writeFileSync(path.join(folder, `${id}.pid`), String(process.pid)); // a live pid: the reused one
  };

  it('30 days old, hardSec 60, live reused pid: lost', () => {
    const folder = temp('lh-r1-');
    plant(folder, 'gates-old1', { startedAt: new Date(Date.now() - 30 * DAY).toISOString(), hardSec: 60 });
    expect(WM.runState(folder, 'gates-old1')).toMatchObject({ lost: true });
  });

  it('past startedAt + hardSec + 10 min: lost; before it: running', () => {
    const folder = temp('lh-r1b-');
    // The live pid is this process, so the run starts when it did: an earlier start reads as a reused pid (holderAlive),
    // and a CI runner may have booted only minutes ago.
    const started = Date.now() - process.uptime() * 1000;
    plant(folder, 'gates-cap1', { startedAt: new Date(started).toISOString(), hardSec: 60 });
    expect(WM.runState(folder, 'gates-cap1')).toMatchObject({ running: true });
    expect(WM.runState(folder, 'gates-cap1', { now: started + 60_000 + 10 * MIN - 1000 })).toMatchObject({ running: true });
    expect(WM.runState(folder, 'gates-cap1', { now: started + 60_000 + 10 * MIN + 1000 })).toMatchObject({ lost: true });
  });

  it('started before the last boot with a generous cap: lost', () => {
    const folder = temp('lh-r1c-');
    plant(folder, 'gates-boot1', { startedAt: new Date(bootMs() - 5 * MIN).toISOString(), hardSec: 10 * 365 * 24 * 3600 });
    expect(WM.runState(folder, 'gates-boot1')).toMatchObject({ lost: true });
  });

  it('startOrAttach starts a new run instead of attaching to the lost one', async () => {
    const folder = temp('lh-r1d-');
    const key = 'k1';
    plant(folder, 'gates-old2', { startedAt: new Date(Date.now() - 30 * DAY).toISOString(), hardSec: 60, key });
    fs.writeFileSync(path.join(folder, `key-${key}.run`), 'gates-old2');
    const r = WM.startOrAttach({ folder, command: 'gates', args: [], key, what: 'gates', childArgv: ['-e', '0'], cwd: os.tmpdir(), hardSec: 60 });
    expect(r.attached).toBe(false);
    expect(r.id).not.toBe('gates-old2');
    expect(fs.readFileSync(path.join(folder, `key-${key}.run`), 'utf8')).toBe(r.id);
    // The new runner holds its output files open until it ends (Windows cannot remove the folder before that).
    const deadline = Date.now() + 30_000;
    while (!WM.runState(folder, r.id).done && !WM.runState(folder, r.id).lost && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 100));
    expect(WM.runState(folder, r.id)).toMatchObject({ done: true });
  }, 40_000);
});

describe('R4 (LH-6): the queue lock and the merge lock take over a token from before the last boot', () => {
  const token = (dir: string, started: number, pid: number) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'owner-1.json'),
      JSON.stringify({ generation: 1, pid, nonce: 'x', hostname: os.hostname(), started: new Date(started).toISOString(), task: 'OLD', command: 'merge' }),
    );
  };
  const livePid = () => process.ppid || process.pid;

  it('queue lock: a live pid whose token started before the boot is taken over', () => {
    const dir = path.join(temp('lh-r4-'), '.lock');
    token(dir, bootMs() - MIN - PI.BOOT_SLACK_MS, livePid());
    const got = QL.acquire(dir, { waitMs: 0 });
    expect(got.ok).toBe(true);
    QL.release(dir, got.me);
  });

  it('queue lock: a live pid whose token started after the boot is still never taken over', () => {
    const dir = path.join(temp('lh-r4b-'), '.lock');
    token(dir, Date.now() - 30_000, livePid()); // after the live pid's own start (Linux checks that)
    expect(QL.acquire(dir, { waitMs: 0 }).ok).toBe(false);
  });

  it('assessLock: the token reaches isAlive, so the boot rule decides', () => {
    const owner = { pid: livePid(), nonce: 'n', hostname: 'here', started: new Date(bootMs() - 10 * MIN).toISOString() };
    const isAlive = (pid: number, o: { started?: string }) => PI.holderAlive({ pid, started: o?.started });
    expect(QL.assessLock({ owner, ageMs: 1000, hostname: 'here', isAlive }).action).toBe('take_over');
  });

  it('merge lock: the same rule with its default alive check', () => {
    const folder = temp('lh-r4c-');
    token(path.join(folder, '.mergeLock'), bootMs() - MIN - PI.BOOT_SLACK_MS, livePid());
    const got = ML.acquire(folder, { task: 'NEW' });
    expect(got.ok).toBe(true);
    expect(got.tookOver?.reason).toMatch(/gone|boot/);
    const held = path.join(temp('lh-r4d-'));
    token(path.join(held, '.mergeLock'), Date.now() - 30_000, livePid());
    expect(ML.acquire(held, { task: 'NEW' }).ok).toBe(false);
    expect(ML.staleReason({ pid: livePid(), host: os.hostname(), started: new Date(bootMs() - 10 * MIN).toISOString() })).toMatch(/no longer running/);
  });
});

describe('LH-5: the ravenseat wait lock is taken over when its holder stopped beating', () => {
  const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const setup = () => {
    const root = temp('lh-wait-');
    const folder = path.join(root, 'q');
    fs.mkdirSync(folder);
    seedQueue(folder, { extra: { changelog: [] } });
    // Hermetic (HE-1): the child never sees this run's GIT_* or RAVENSEAT_* variables.
    const parent = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|RAVENSEAT_)/.test(k)));
    const env = {
      ...parent,
      QUEUE_ROOT: root,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(root, 'no-config.json'),
      QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      QUEUE_GIT: root,
      DISABLE_UPDATES: '1',
    };
    return { root, folder, env };
  };
  /**
   * A waiter lock held by a live foreign pid (this test process), beating `beatMin` ago. Started 30 s ago: after this
   * process's own start, which Linux checks, and too young to be judged by its age alone.
   */
  const plantWaiter = (folder: string, beatMin: number) => {
    const lock = path.join(folder, '.waitLock');
    fs.mkdirSync(lock);
    const started = new Date(Date.now() - 30_000).toISOString();
    fs.writeFileSync(path.join(lock, 'owner-1.json'), JSON.stringify({ generation: 1, pid: process.pid, nonce: 'n', hostname: os.hostname(), started, startedAt: started }));
    fs.writeFileSync(path.join(folder, 'wait-heartbeat.json'), JSON.stringify({ pid: process.pid, startedAt: started, beatAt: new Date(Date.now() - beatMin * MIN).toISOString() }));
  };
  const run = (root: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const p = spawn(process.execPath, [QUEUE_MJS, ...args], { cwd: root, env });
      let out = '';
      p.stdout!.on('data', (d) => (out += String(d)));
      p.stderr!.on('data', (d) => (out += String(d)));
      p.on('error', reject);
      p.on('close', (code) => resolve({ code, out }));
    });

  it('a live foreign pid with a heartbeat 5 min old: taken over (the new waiter runs)', async () => {
    const { root, folder, env } = setup();
    plantWaiter(folder, 5);
    const r = await run(root, env, 'wait', '--debounce', '0', '--timeout', String(1 / 3600), '--check-min', '0');
    expect(r.out).not.toContain('ALREADY WAITING');
    expect(r.out).toContain('Waiting for the owner');
  }, 60_000);

  it('a live foreign pid with a fresh heartbeat: ALREADY WAITING', async () => {
    const { root, folder, env } = setup();
    plantWaiter(folder, 0);
    const r = await run(root, env, 'wait', '--timeout', String(1 / 3600), '--check-min', '0');
    expect(r.out.trim()).toBe(`ALREADY WAITING (pid ${process.pid})`);
  }, 60_000);
});
