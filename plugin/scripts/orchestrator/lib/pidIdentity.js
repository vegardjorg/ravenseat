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
//   osStartMs(pid)   the start time on every platform, with that spawned call on Windows: only for merge --batch-stop
//     (cli/merge.mjs) and a stopped run (lib/waitMode.js stopRun), which must know a process before they stop it.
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

/**
 * A WMI time text (DMTF, `yyyymmddHHMMSS.ffffff+UUU`: local time and its offset from UTC in minutes) as epoch ms, or NaN.
 * With its own offset, so the autumn fall-back hour is never an hour off. Pure.
 */
function dmtfMs(text) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  const local = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Math.floor(Number(m[7]) / 1000));
  return local - (m[8] === '-' ? -1 : 1) * Number(m[9]) * 60_000;
}

/** `ps` etime ([[dd-]hh:]mm:ss) in ms, or NaN. Pure. */
function etimeMs(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  return (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000;
}

/**
 * A process's start time from the OS on every platform (epoch ms), NaN when it cannot be read. On Windows and macOS this
 * starts a process (1-3 s on Windows): only for a rare, deliberate step (merge --batch-stop, run stop), never for a lock check.
 */
function osStartMs(pid, { platform = process.platform } = {}) {
  if (platform === 'linux') return processStartMs(pid);
  const { execFileSync } = require('node:child_process');
  const o = { encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    if (platform !== 'win32') return Date.now() - etimeMs(execFileSync('ps', ['-o', 'etime=', '-p', String(Number(pid))], o));
    const query = `Get-WmiObject Win32_Process -Filter 'ProcessId=${Number(pid)}' -Property CreationDate | ForEach-Object { [string]$_.CreationDate }`;
    return dmtfMs(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], o));
  } catch {
    return NaN; // error-ignored: unknown, and the caller stops nothing it cannot identify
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

module.exports = { BOOT_SLACK_MS, pidAlive, bootTimeMs, processStartMs, dmtfMs, etimeMs, osStartMs, isZombie, holderAlive, heartbeatStale };
