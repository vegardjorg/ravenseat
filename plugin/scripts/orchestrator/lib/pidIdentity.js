'use strict';
// =============================================================
// pidIdentity.js: is the process that holds a lock or runs a run still that process? One answer for every holder.
//
// A pid alone is not an identity: after a reboot, an OS reaper kill or a crash, the pid of a dead holder is handed to
// another process, and `process.kill(pid, 0)` then says "alive" for ever. Every lock and run state that stores a pid
// also stores when its holder started, so the check is:
//
//   holderAlive({ pid, started })   false when
//     - the pid is gone (process.kill(pid, 0): ESRCH), or
//     - `started` is before the last boot (now - os.uptime()), minus BOOT_SLACK_MS for clock steps: nothing that started
//       before the boot can still run after it, so a live pid is somebody else, or
//     - the live pid's own start time is known (cheap only on Linux: /proc) and later than `started` + BOOT_SLACK_MS:
//       the pid was given to a newer process.
//   On Windows a process's start time needs a spawned PowerShell or WMI call (hundreds of ms), too dear for a lock that
//   is checked in every queue command, so there only the boot rule and the pid count. A `started` that cannot be read
//   leaves the pid as the only test (the old rule, the safe side: not taken over).
//
//   heartbeatStale({ pid, started, beat, now, maxAgeMs })   for holders that write a heartbeat ({ pid, beatAt }):
//     true when the holder's own beat is older than maxAgeMs, or, when there is no beat from this holder, the holder
//     itself is older than maxAgeMs (a holder that has held that long has beaten, if it lives).
//
// os.uptime() counts time asleep and hibernated (libuv: GetTickCount64 on Windows, CLOCK_BOOTTIME on Linux,
// kern.boottime on macOS), so a laptop that slept does not move the boot time forward and never makes a live holder read
// as dead. A Windows "fast startup" shutdown does not reset the uptime: then the boot rule says nothing (the safe side).
//
// Used by: lib/queueLock.js (the token rule, so the queue, store, wait-mode key and merge locks), lib/mergeLock.js,
// lib/waitMode.js (runState), cli/wait.mjs (the waiter lock). Tested in: lib/__tests__/pidIdentity.test.ts.
// =============================================================

const fs = require('node:fs');
const os = require('node:os');

/** Slack for clock steps (NTP) between the holder's clock reading and the boot time computed now. */
const BOOT_SLACK_MS = 60_000;

/**
 * True when the pid runs on this machine. `process.kill(pid, 0)` sends no signal. ESRCH = dead; EPERM = alive (another
 * user's process); any other error also counts as alive (not taking over is the safe side). Not a positive integer: dead.
 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e?.code !== 'ESRCH';
  }
}

function uptimeSec() {
  try {
    return os.uptime();
  } catch {
    return NaN;
  }
}

/** The last boot as epoch ms (NaN when the uptime cannot be read). */
function bootTimeMs({ now = Date.now(), uptime = uptimeSec() } = {}) {
  return Number.isFinite(uptime) && uptime >= 0 ? now - uptime * 1000 : NaN;
}

/** A time as epoch ms: a number as is, a string parsed; NaN otherwise. */
function toMs(t) {
  if (typeof t === 'number') return t;
  if (typeof t === 'string' && t !== '') return Date.parse(t);
  return NaN;
}

let linuxBoot = null;
/**
 * The start time (epoch ms) of a live pid where that is cheap: Linux /proc (field 22 of /proc/<pid>/stat, in clock
 * ticks since boot; USER_HZ is 100 on every mainstream Linux). Elsewhere, or on any read error: NaN (unknown).
 */
function processStartMs(pid) {
  if (process.platform !== 'linux') return NaN;
  try {
    if (linuxBoot == null) {
      const m = /^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'));
      linuxBoot = m ? Number(m[1]) * 1000 : NaN;
    }
    if (!Number.isFinite(linuxBoot)) return NaN;
    const stat = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    // The command name (field 2) is in parentheses and may hold spaces: count the fields after the last ')'.
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ticks = Number(rest[19]); // field 22; rest[0] is field 3
    return Number.isFinite(ticks) ? linuxBoot + ticks * 10 : NaN;
  } catch {
    return NaN;
  }
}

/** Linux only: the pid is a zombie (state Z in /proc/<pid>/stat, field 3). Elsewhere or on a read error: false. */
function isZombie(pid) {
  if (process.platform !== 'linux') return false;
  try {
    const stat = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z';
  } catch {
    return false;
  }
}

/**
 * Is the holder that wrote { pid, started } still that process? See the header for the rule.
 * @param {{ pid: unknown, started?: string|number|null }} holder
 * @param {{ isAlive?: (pid: number) => boolean, now?: number, uptime?: number, startTimeOf?: (pid: number) => number,
 *   slackMs?: number }} [o]  injected for tests; the real ones when left out.
 * @returns {boolean}
 */
function holderAlive({ pid, started } = {}, { isAlive = pidAlive, now = Date.now(), uptime = uptimeSec(), startTimeOf = processStartMs, zombie = isZombie, slackMs = BOOT_SLACK_MS } = {}) {
  if (!isAlive(pid)) return false;
  // A killed child its parent has not reaped yet still answers kill(pid, 0) on Linux; it runs nothing (CI red at ae5b9bc:
  // run stop read a SIGKILLed runner as surviving while the test that spawned it was blocked in spawnSync).
  if (zombie && zombie(Number(pid))) return false;
  const t = toMs(started);
  if (!Number.isFinite(t)) return true; // no start time: the pid is the only test
  const boot = bootTimeMs({ now, uptime });
  if (Number.isFinite(boot) && t < boot - slackMs) return false; // started before the last boot: the pid is reused
  const own = startTimeOf ? startTimeOf(Number(pid)) : NaN;
  if (Number.isFinite(own) && own > t + slackMs) return false; // the live pid belongs to a newer process
  return true;
}

/**
 * Has a beating holder stopped beating? `beat` is its heartbeat file ({ pid, beatAt }) or null.
 * @param {{ pid: unknown, started?: string|number|null, beat?: { pid?: unknown, beatAt?: string }|null, now?: number,
 *   maxAgeMs: number }} x
 * @returns {boolean}
 */
function heartbeatStale({ pid, started, beat = null, now = Date.now(), maxAgeMs }) {
  if (beat && Number(beat.pid) === Number(pid)) {
    const at = toMs(beat.beatAt);
    return Number.isFinite(at) ? now - at > maxAgeMs : false;
  }
  // No beat from this holder: it has had maxAgeMs to write one.
  const t = toMs(started);
  return Number.isFinite(t) ? now - t > maxAgeMs : false;
}

module.exports = { BOOT_SLACK_MS, pidAlive, bootTimeMs, processStartMs, isZombie, holderAlive, heartbeatStale };
