// RACE-2: `ravenseat run --once` steps are bounded by a limit derived from the gate budget and end their WHOLE tree at
// it; the tick lock decides one winner on a stale lock and never releases another tick's lock.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SUP = require('../../../../plugin/scripts/orchestrator/lib/supervisor.js');
const { pidAlive: alive, osStartMs } = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js') as { pidAlive: (pid: number) => boolean; osStartMs: (pid: number) => number };

const temps: string[] = [];
/** Each with the time its pid was written: it lived then. */
const strays: { pid: number; lived: number }[] = [];

function tempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls until `pid` is gone or `ms` passed; true when it is gone. */
function goneWithin(pid: number, ms: number): boolean {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    sleep(100);
  }
  return !alive(pid);
}

afterEach(() => {
  // The rule of helpers/endKept.ts (importing that moves this file to the E2E pool): Windows gives the pid of a process that
  // ended to a new one, so it is ended only when its start time says that it is still the stray (never on NaN, not readable).
  for (const { pid, lived } of strays.splice(0)) {
    try {
      if (alive(pid) && osStartMs(pid) <= lived + 2000) process.kill(pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  for (const dir of temps.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* Windows: a just-killed process can hold the folder a moment longer; the temp cleaner takes it */
    }
  }
});

/**
 * A fake queue.mjs step: starts a child that runs forever, writes its pid, and runs forever itself. On Windows the child
 * starts detached (outside the step's job object), as gates.mjs starts its gate commands under a detached guard: that is
 * the child spawnSync's own timeout left running. On POSIX it stays in the step's process group, which spawnSync's
 * SIGKILL to the step alone never reaches.
 */
function fakeHangingStep(dir: string): { script: string; pidFile: string } {
  const pidFile = path.join(dir, 'grandchild.pid');
  const script = path.join(dir, 'step.cjs');
  fs.writeFileSync(
    script,
    [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: process.platform === 'win32' });",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`,
      "process.stdout.write('started\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );
  return { script, pidFile };
}

describe('run --once steps (RACE-2)', () => {
  it('a step over its limit is ended with its whole tree: no orphan child is left', () => {
    const dir = tempDir('rs-race2-tree-');
    const { script, pidFile } = fakeHangingStep(dir);
    const r = SUP.runStepBounded({ script, args: ['receive', 'X'], cwd: dir, timeoutMs: 2500 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    strays.push({ pid, lived: fs.statSync(pidFile).mtimeMs });
    expect(goneWithin(pid, 5000)).toBe(true);
  }, 60_000);

  it('a step under its limit gives its own exit code, output and environment', () => {
    const dir = tempDir('rs-race2-ok-');
    const script = path.join(dir, 'ok.cjs');
    fs.writeFileSync(script, "process.stdout.write('arg=' + process.argv[2] + ' wait=' + process.env.QUEUE_WAIT); process.exit(7);");
    const r = SUP.runStepBounded({ script, args: ['a b'], cwd: dir, timeoutMs: 20_000, env: { ...process.env, QUEUE_WAIT: 'off' } });
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe(7);
    expect(r.out).toContain('arg=a b');
    expect(r.out).toContain('wait=off');
  }, 60_000);

  it('the step limits follow the gate budget, slot wait and done budget, never a fixed 300 s below the gate', () => {
    const t = SUP.stepTimeoutsMs({ baseGate: { timeoutSec: 3600 }, gateQueue: { maxWaitMin: 30 }, doneCheck: { timeoutSec: 600 } }, { env: {} });
    expect(t.receive).toBe((3600 + 30 * 60 + 600 + SUP.STEP_MARGIN_SEC) * 1000);
    expect(t.receive).toBeGreaterThan(3600 * 1000);
    expect(t.merge).toBeGreaterThan(t.receive);
    // Short values via options: the limit moves with the budget.
    const short = SUP.stepTimeoutsMs({ baseGate: { timeoutSec: 2 }, gateQueue: { maxWaitMin: 0 }, doneCheck: { timeoutSec: 1 } }, { marginSec: 0, env: {} });
    expect(short.receive).toBe(3000);
    expect(short.merge).toBe(5000);
    // The defaults (baseGate 900 s, a 30 min slot wait) are above the old fixed 300 s.
    expect(SUP.stepTimeoutsMs({}, { env: {} }).receive).toBeGreaterThan(300_000);
  });

  it('an argument cmd.exe cannot carry safely is refused, not passed', () => {
    expect(() => SUP.shellArg('a"b', 'win32')).toThrow();
    expect(() => SUP.shellArg('%PATH%', 'win32')).toThrow();
    expect(SUP.shellArg("it's", 'linux')).toBe(`'it'\\''s'`);
  });
});

describe('run --once tick lock (RACE-2)', () => {
  it('two ticks on a stale lock: only one wins, also when the other takes it between the first one\'s check and takeover', () => {
    const dir = tempDir('rs-race2-lock-');
    const dead = SUP.acquireTickLock(dir, { pid: 999_991 });
    expect(dead.ok).toBe(true);
    // Tick A judges the holder dead; while it does, tick B judges it dead too and takes the lock over.
    let b: { ok: boolean; release: () => boolean } | null = null;
    const a = SUP.acquireTickLock(dir, {
      pid: 999_992,
      isAlive: (pid: number) => {
        if (!b) b = SUP.acquireTickLock(dir, { pid: 999_993, isAlive: (p: number) => p === 999_993 });
        return pid === 999_993;
      },
    });
    expect(b?.ok).toBe(true);
    expect(a.ok).toBe(false);
    expect(b!.release()).toBe(true);
    expect(fs.existsSync(path.join(dir, SUP.LOCK_FILE))).toBe(false);
  });

  it('a tick that lost its lock never removes the new holder\'s lock on release', () => {
    const dir = tempDir('rs-race2-rel-');
    const first = SUP.acquireTickLock(dir, { pid: 999_994 });
    expect(first.ok).toBe(true);
    const second = SUP.acquireTickLock(dir, { pid: 999_995, isAlive: (p: number) => p === 999_995 });
    expect(second.ok).toBe(true);
    expect(first.release()).toBe(false);
    const third = SUP.acquireTickLock(dir, { pid: 999_996, isAlive: (p: number) => p === 999_995 });
    expect(third.ok).toBe(false);
    expect(third.reason).toContain('another ravenseat run --once is active');
    expect(second.release()).toBe(true);
  });

  it('a lock file from an older tick: a live holder refuses, a dead one is replaced', () => {
    const dir = tempDir('rs-race2-legacy-');
    const file = path.join(dir, SUP.LOCK_FILE);
    fs.writeFileSync(file, `${JSON.stringify({ pid: 999_997, hostname: os.hostname(), started: new Date().toISOString() })}\n`);
    expect(SUP.acquireTickLock(dir, { isAlive: () => true }).ok).toBe(false);
    const t = SUP.acquireTickLock(dir, { isAlive: (p: number) => p === process.pid });
    expect(t.ok).toBe(true);
    expect(fs.statSync(file).isDirectory()).toBe(true);
    t.release();
  });
});
