// =============================================================
// loadSlots.js: how many parallel track slots the machine can take right now (load-aware parallelism).
//
// Why: with many parallel tracks the machine, not the token quota, becomes the limit. Gates slow down and go red from
// timeouts and lack of memory, and the reruns cost more than the extra tracks gain. A heavy user's data showed the
// median gate time more than tripling from 1-2 running tracks to 3-4, and most gate runs at high parallelism being
// reruns. So instead of a fixed `maxConcurrent`, `fill`, `next`, `start` and `state` use an effective slot count that
// follows the load.
//
// The rule (simple on purpose, so it can be explained in one line):
//   - Memory: at or above `allSlotsFreeMemoryPct` free memory, all `maxConcurrent` slots are open. At or below the
//     hard limit (`minFreeMemoryPct`, the load guard), only `minSlots` (default 1). In between, linear, rounded down.
//   - CPU (optional, off by default): at or below `allSlotsCpuPct` busy, all slots; at or above `minSlotsCpuPct`,
//     only `minSlots`; linear in between.
//   - The effective count is the lower of the two, never below `minSlots` and never above `maxConcurrent`.
//   - A measurement that is unknown (null) never limits.
// New starts = effective slots minus the agents already running (they are part of the load that was measured).
//
// The floor (`minSlots` >= 1) means this rule alone never stops the queue while nothing runs. The hard load guard
// (queueLogic.loadGuard, exit 7, "THE MACHINE IS FULL") stays as the last line below `minFreeMemoryPct`: it is a
// separate, documented stop with its own exit code that loops depend on, so it is kept apart from this soft cap.
//
// Settings: `loadGuard` in queue.config.json (adaptive, minSlots, allSlotsFreeMemoryPct, allSlotsCpuPct,
// minSlotsCpuPct). QUEUE_LOAD_ADAPTIVE=off|on overrides `adaptive`. `fill --over-load` and `start --force` skip it.
// FL-10: when memory limits the slots, `whose` (loadAttribution) estimates whose load it is: the queue's tracks or
// other programs. QUEUE_LOAD="free=<pct>,cpu=<pct>,mem=<GB>" replaces the measurement (tests; vitest.config.mjs sets free=100).
// FEEDBACK #67: the LOAD line also names the top processes by memory (topProcesses; loadGuard.topProcesses, on).
// FR-22: a free-disk floor (loadGuard.minFreeDiskGb, default 5; 0 or empty = off) on the drive of the working folder.
// Under it no new track starts (0 new slots, a hard floor: also with adaptive off and with nothing running), and the
// LOAD line becomes THE DISK IS FULL with free GB and the tidy command (diskHold). An unreadable disk never holds (a
// network drive must not give a false stop). QUEUE_LOAD "disk=<GB>" replaces the reading; an override without it reads
// no disk, so tests never depend on the machine's real disk.
//
// loadSlots() is pure. measure() is the only I/O (os.freemem/os.totalmem, and os.cpus() twice for CPU).
// Tested in lib/__tests__/loadSlots.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Default settings (queueConfig STANDARD.loadGuard holds the same values; these are the fallback). */
const DEFAULTS = Object.freeze({
  adaptive: true,
  minSlots: 1,
  allSlotsFreeMemoryPct: 15, // LG-1: lib/limitHint.js DEFAULT_ALL_SLOTS_PCT
  allSlotsCpuPct: null,
  minSlotsCpuPct: null,
  labelOutside: true,
  minFreeDiskGb: 5, // FR-22: queueConfig STANDARD.loadGuard.minFreeDiskGb
});

/** A finite number, or null. */
const num = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const round1 = (x) => Math.round(x * 10) / 10;

/** Interprets on/off words (QUEUE_LOAD_ADAPTIVE). undefined when the word is not one of them. */
function onOff(s) {
  const v = String(s ?? '').trim().toLowerCase();
  if (['1', 'on', 'true', 'yes'].includes(v)) return true;
  if (['0', 'off', 'false', 'no'].includes(v)) return false;
  return undefined;
}

/**
 * The settings in effect, from `loadGuard` in the config (missing or invalid values give the defaults) and the
 * environment (QUEUE_LOAD_ADAPTIVE=off|on wins over `adaptive`).
 * @param {object} [lg] config().loadGuard
 * @param {object} [env] process.env
 */
function settingsFrom(lg = {}, env = process.env) {
  const g = lg ?? {};
  const envAdaptive = onOff(env?.QUEUE_LOAD_ADAPTIVE);
  const adaptive = envAdaptive ?? (g.adaptive === undefined ? DEFAULTS.adaptive : g.adaptive !== false);
  const min = num(g.minSlots);
  const pick = (k) => (Object.hasOwn(g, k) ? num(g[k]) : DEFAULTS[k]);
  return {
    adaptive,
    minSlots: min != null && min >= 1 ? Math.floor(min) : DEFAULTS.minSlots,
    allSlotsFreeMemoryPct: pick('allSlotsFreeMemoryPct'),
    allSlotsCpuPct: pick('allSlotsCpuPct'),
    minSlotsCpuPct: pick('minSlotsCpuPct'),
    // FL-10: say whose load it is under the LOAD line (loadAttribution). Off = the line of before exactly.
    labelOutside: g.labelOutside !== false,
    // FEEDBACK #67: name the top processes by memory under the LOAD line (topProcesses). Off = no list, no process call.
    topProcesses: g.topProcesses !== false,
    // FR-22: the free-disk floor in GB; 0, a negative number or null (empty) = off.
    minFreeDiskGb: pick('minFreeDiskGb') > 0 ? pick('minFreeDiskGb') : null,
  };
}

/**
 * FEEDBACK #67: the processes in a process listing as { name, pid, mb }. Windows: `tasklist /fo csv /nh` (the memory
 * field's thousands separator follows the locale, so only its digits count, in KB). POSIX: `ps -A -o pid=,rss=,comm=`
 * (rss in KB; comm can be a path, the name is its last part). Lines it cannot read are left out.
 * @param {string} text
 * @param {string} platform process.platform
 */
function parseProcessList(text, platform) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (platform === 'win32') {
      const f = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      if (f.length < 5) continue;
      const pid = Number(f[1]);
      const kb = Number(String(f[f.length - 1]).replace(/\D/g, ''));
      if (!f[0] || !Number.isInteger(pid) || !String(f[f.length - 1]).match(/\d/)) continue;
      out.push({ name: f[0], pid, mb: Math.round(kb / 1024) });
    } else {
      const m = /^(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!m) continue;
      const name = m[3].trim().split('/').filter(Boolean).pop() ?? m[3].trim();
      out.push({ name, pid: Number(m[1]), mb: Math.round(Number(m[2]) / 1024) });
    }
  }
  return out;
}

/** The real process listing: one child process with a short limit, no window. Throws on any failure. */
function runListing(cmd, args) {
  const r = require('node:child_process').spawnSync(cmd, args, { encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw r.error ?? new Error(`${cmd} exit ${r.status}`);
  return r.stdout;
}

/**
 * FEEDBACK #67: the top processes by memory now (at most `limit`, largest first), or null. The guard said memory was
 * low but not what used it (2026-12-03: two tsc.exe from another session, about 3.8 GB each); the owner could not tell
 * whether to wait or close something. One process call (tasklist on Windows, ps elsewhere), only when a LOAD line is
 * printed. Fail-open: any error, an empty listing or a faked measurement (QUEUE_LOAD, the tests) gives null, and the
 * line goes out without the list. It never stops or kills anything.
 * @param {{ platform?: string, run?: (cmd: string, args: string[]) => string, limit?: number, fake?: string }} [opt]
 */
function topProcesses({ platform = process.platform, run, limit = 5, fake = process.env.QUEUE_LOAD } = {}) {
  if (!run && fake) return null;
  try {
    const [cmd, args] = platform === 'win32' ? ['tasklist', ['/fo', 'csv', '/nh']] : ['ps', ['-A', '-o', 'pid=,rss=,comm=']];
    const list = parseProcessList((run ?? runListing)(cmd, args), platform);
    if (!list.length) return null;
    return list.sort((a, b) => b.mb - a.mb).slice(0, Math.max(1, limit));
  } catch {
    return null;
  }
}

/** The top processes as short lines ("Top memory now: tsc.exe 3723 MB (pid 4120), ..."), each within 106 characters. */
function topLines(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const parts = list.map((p) => `${p.name} ${p.mb} MB (pid ${p.pid})`);
  const lines = [];
  let cur = 'Top memory now:';
  for (const p of parts) {
    const next = `${cur}${cur.endsWith(':') ? ' ' : ', '}${p}`;
    if (next.length > 104 && !cur.endsWith(':')) {
      lines.push(`${cur},`);
      cur = `  ${p}`;
    } else cur = next;
  }
  lines.push(`${cur}.`);
  return lines;
}

/** Does the CPU part apply (both thresholds set, low below high)? Then measure() must sample the CPU. */
const cpuOn = (s) =>
  s.allSlotsCpuPct != null && s.minSlotsCpuPct != null && s.allSlotsCpuPct < s.minSlotsCpuPct;

/**
 * Linear ramp from `floor` slots at `bad` to `max` slots at `good`, rounded down (conservative). Works both ways:
 * memory (higher is better, bad < good) and CPU (lower is better, bad > good).
 */
function ramp(value, bad, good, floor, max) {
  const share = (value - bad) / (good - bad);
  if (share >= 1) return max;
  if (share <= 0) return floor;
  return Math.max(floor, Math.min(max, floor + Math.floor((max - floor) * share)));
}

/**
 * Whose load it is (FL-10): the queue's running tracks or other programs. Pure, an ESTIMATE from what the queue already
 * knows: running tracks times the per-track memory (machineAdvice TRACK_GB, the agent plus its quick check) against
 * the memory in use (total memory times the used share). No process listing: that is slow on Windows and costs a
 * process start per check.
 * WHY: when the load held a track back, the orchestrator could not tell whether the queue's tracks or other programs
 * used the memory, blamed the tracks for load from other programs, and the owner corrected it five times in 15 minutes.
 * The owner needs one line that says which it is: wait for a track, or close a program.
 * @param {{ running?: number, freeMemoryPct?: number|null, memGb?: number|null, trackGb?: number|null }} x
 * @returns {{ queueGb: number, usedGb: number, mostly: 'queue'|'outside', text: string, hint: string } | null}
 *   hint: one short clause that fits the cause (never a question): mostly outside, close other programs or wait;
 *   mostly the queue, wait for a track to finish.
 *   null when any figure is unknown (then the line stays as it was).
 */
function loadAttribution({ running = 0, freeMemoryPct = null, memGb = null, trackGb = null } = {}) {
  const total = num(memGb);
  const free = num(freeMemoryPct);
  const per = num(trackGb);
  if (total == null || total <= 0 || free == null || per == null || per <= 0) return null;
  const run = Math.max(0, Math.floor(num(running) ?? 0));
  const usedGb = round1((total * Math.max(0, 100 - free)) / 100);
  // The estimate can be above what is in use (a heavy check counted per track); never more than all of it.
  const queueGb = round1(Math.min(usedGb, run * per));
  const mostly = queueGb * 2 > usedGb ? 'queue' : 'outside';
  const text =
    run === 0
      ? `no queue track runs, so all ${usedGb} GB in use is outside the queue (estimate)`
      : `the queue's ${run} ${run === 1 ? 'track uses' : 'tracks use'} about ${queueGb} GB of ${usedGb} GB in use (estimate); ` +
        (mostly === 'queue' ? "most is the queue's" : 'most is outside the queue');
  const hint = mostly === 'queue' ? 'wait for a track to finish' : 'close other programs or wait';
  return { queueGb, usedGb, mostly, text, hint };
}

/**
 * The effective slot count now. Pure.
 * @param {{ maxSlots: number, running?: number, load?: { freeMemoryPct?: number|null, cpuPct?: number|null } | null,
 *   hardMinFreeMemoryPct?: number|null, settings?: object, trackGb?: number|null }} input
 *   maxSlots: maxConcurrent. running: agents that already hold a slot. hardMinFreeMemoryPct: the load guard's limit
 *   (null = off; then the memory ramp starts at 0 %). settings: settingsFrom(). trackGb: the per-track memory estimate
 *   (default machineAdvice TRACK_GB; null = unknown, no attribution).
 * @returns {{ active: boolean, slots: number, max: number, newSlots: number, limited: boolean,
 *   by: 'memory'|'cpu'|null, reason: string|null, detail?: string, text: string, whose?: string }}
 *   active: the adaptive rule applies (on, and a measurement given). limited: fewer than max. reason: why (only when
 *   limited), e.g. "2 of 5 slots: free memory 18 % (all slots from 40 %)". text: always a short line. whose: whose
 *   load it is (loadAttribution), only when limited by memory and the total memory (load.memGb) is known.
 */
function loadSlots({ maxSlots, running = 0, load = null, hardMinFreeMemoryPct = null, settings, trackGb } = {}) {
  const s = settings ?? settingsFrom({}, {});
  const max = Math.max(0, Math.floor(num(maxSlots) ?? 0));
  const run = Math.max(0, Math.floor(num(running) ?? 0));
  const all = (active) => ({
    active,
    slots: max,
    max,
    newSlots: Math.max(0, max - run),
    limited: false,
    by: null,
    reason: null,
    text: `${max} of ${max} slots`,
  });
  // FR-22: the free-disk floor first, a hard floor that the adaptive switch and minSlots do not lift.
  const disk = load ? diskHold({ freeDiskGb: load.freeDiskGb, minFreeDiskGb: s.minFreeDiskGb, root: load.diskRoot }) : null;
  if (disk) {
    const { reason, detail, line } = disk;
    return { active: true, slots: 0, max, newSlots: 0, limited: true, by: 'disk', reason, detail, text: reason, disk: line };
  }
  if (!s.adaptive || !load || max === 0) return all(false);
  // The floor: at least 1 (so this rule alone never stops the queue), never above max.
  const floor = Math.min(max, Math.max(1, Math.floor(num(s.minSlots) ?? DEFAULTS.minSlots)));

  // Memory: from the hard limit (or 0) up to allSlotsFreeMemoryPct.
  let mem = max;
  const free = num(load.freeMemoryPct);
  const hard = num(hardMinFreeMemoryPct);
  const bad = hard != null && hard > 0 ? hard : 0;
  const good = s.allSlotsFreeMemoryPct;
  if (free != null && good != null && good > bad) mem = ramp(free, bad, good, floor, max);

  // CPU (optional): from allSlotsCpuPct (all slots) up to minSlotsCpuPct (floor).
  let cpu = max;
  const busy = num(load.cpuPct);
  if (busy != null && cpuOn(s)) cpu = ramp(busy, s.minSlotsCpuPct, s.allSlotsCpuPct, floor, max);

  const slots = Math.min(mem, cpu);
  if (slots >= max) return all(true);
  const by = mem <= cpu ? 'memory' : 'cpu';
  const why =
    by === 'memory'
      ? `free memory ${round1(free)} % (all slots from ${good} %)`
      : `CPU ${round1(busy)} % busy (all slots at or below ${s.allSlotsCpuPct} %)`;
  const reason = `${slots} of ${max} slots: ${why}`;
  // The same facts as one phrase for a waiting task's marking (finding #40): "free memory 18 %, all slots from 40 %".
  const detail =
    by === 'memory'
      ? `free memory ${round1(free)} %, all slots from ${good} %`
      : `CPU ${round1(busy)} % busy, all slots at or below ${s.allSlotsCpuPct} %`;
  const per = trackGb === undefined ? require('./machineAdvice.js').TRACK_GB : trackGb;
  const who = by === 'memory' && s.labelOutside !== false ? loadAttribution({ running: run, freeMemoryPct: free, memGb: load.memGb, trackGb: per }) : null;
  return {
    ...(who ? { whose: who.text, whoseHint: who.hint } : {}),
    // FEEDBACK #67: loadLine names the top processes (only when memory limits and loadGuard.topProcesses is on).
    ...(by === 'memory' && s.topProcesses !== false ? { topProcesses: true } : {}),
    active: true,
    slots,
    max,
    newSlots: Math.max(0, slots - run),
    limited: true,
    by,
    reason,
    detail,
    text: reason,
  };
}

/**
 * The LOAD line for `show`, `next` and `fill` when the load limits the slots, or null. Two short lines under it say the
 * number is "now", not the capacity (finding #17, lib/machineAdvice.js), who uses the memory and the setting.
 * @param {ReturnType<typeof loadSlots>} ls
 * @param {number} [running] agents that hold a slot now
 */
function loadLine(ls, running = 0, { top } = {}) {
  if (!ls?.limited) return null;
  if (ls.by === 'disk') return ls.disk; // FR-22: the disk line has its own fix, not the memory advice
  const MA = require('./machineAdvice.js');
  const extra = ls.by === 'cpu' ? MA.nowLines('allSlotsCpuPct', running, 'CPU') : MA.nowLines('allSlotsFreeMemoryPct', running);
  // FL-10: whose load it is, on its own line so `show`'s 110-character cut keeps it whole.
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const whose = ls.whose ? [`Whose: ${ls.whose}.`, ...(ls.whoseHint ? [`${cap(ls.whoseHint)}.`] : [])] : [];
  // FEEDBACK #67: what uses the memory, from the real listing unless the caller gives one (null = none).
  const procs = ls.topProcesses ? topLines(top === undefined ? topProcesses() : top) : [];
  return [`LOAD: ${ls.reason}. Fewer tracks start until the load goes down.`, ...[...extra, 'Off: ravenseat settings set loadGuard.adaptive off; the floor is loadGuard.minSlots.', ...whose, ...procs].map((l) => `  ${l}`)].join('\n');
}

/**
 * FR-22: the free-disk hold, or null. Pure. The same line holds new starts (loadSlots, next/fill/start) and a full gate
 * run. Null when the floor is off or the free disk is unknown.
 * @param {{ freeDiskGb?: number|null, minFreeDiskGb?: number|null, root?: string|null }} x
 * @returns {{ stop: true, reason: string, detail: string, line: string } | null}
 */
function diskHold({ freeDiskGb = null, minFreeDiskGb = DEFAULTS.minFreeDiskGb, root = null } = {}) {
  const free = num(freeDiskGb);
  const min = num(minFreeDiskGb);
  if (free == null || min == null || min <= 0 || free >= min) return null;
  const shown = round1(free);
  const on = root ? ` on ${root}` : '';
  return {
    stop: true,
    reason: `free disk ${shown} GB${on} (below ${min} GB)`,
    detail: `free disk ${shown} GB, below ${min} GB`,
    // Short lines: `show` cuts each line at 110 characters.
    line: [
      `THE DISK IS FULL now: ${shown} GB free${on}, below ${min} GB. No new tracks start.`,
      '  Free space: ravenseat tidy --execute removes merged, clean worktrees.',
      '  The floor is loadGuard.minFreeDiskGb (0 = off); the owner can change it.',
    ].join('\n'),
  };
}

/**
 * FR-22: free disk on the drive that holds `dir` (fs.statfsSync, Node 18.15+), as { freeGb, root }, or null when it
 * cannot be read. The space this user may use (bavail), not the total free.
 * @param {string} [dir]
 * @param {{ statfs?: (p: string) => { bavail: number|bigint, bsize: number|bigint } }} [opt]
 */
function freeDisk(dir = process.cwd(), { statfs } = {}) {
  try {
    const st = (statfs ?? fs.statfsSync)(dir);
    const gb = (Number(st.bavail) * Number(st.bsize)) / 1024 ** 3;
    if (!Number.isFinite(gb) || gb < 0) return null;
    return { freeGb: round1(gb), root: path.parse(path.resolve(dir)).root || null };
  } catch {
    return null; // error-ignored: an unreadable disk never holds
  }
}

/** Sum of the CPU times over all cores: { idle, total } (ms). Same method as bench/lib/loadSampler.js. */
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Blocks the thread for `ms` without a busy loop (Atomics.wait works on the Node main thread). */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Parses QUEUE_LOAD ("free=<pct>,cpu=<pct>,mem=<GB>") into a measurement, or null when it is not set. Unknown keys are ignored.
 */
function parseOverride(env) {
  if (!env) return null;
  const out = { freeMemoryPct: null, cpuPct: null };
  for (const part of String(env).split(',')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    if (v === '' || !Number.isFinite(Number(v))) continue;
    if (k === 'free') out.freeMemoryPct = Number(v);
    if (k === 'cpu') out.cpuPct = Number(v);
    // The total memory in GB (FL-10, the attribution); only present when given, so older overrides read as before.
    if (k === 'mem') out.memGb = Number(v);
    // FR-22: free disk in GB; only present when given, so an override without it reads no disk.
    if (k === 'disk') out.freeDiskGb = Number(v);
  }
  return out;
}

/**
 * The load now: free memory in percent and, when `cpu` is true, CPU busy in percent over a short sample (os.cpus()
 * twice, `sampleMs` apart; os.loadavg() is always 0 on Windows, so the delta is the method that works everywhere).
 * An error gives null for that part, and null never limits or stops. QUEUE_LOAD replaces the measurement.
 * @param {{ cpu?: boolean, sampleMs?: number, env?: string }} [opt]
 * FR-22: also free disk in GB on the drive of `diskDir` (freeDisk); null when unreadable or under an override.
 * @returns {{ freeMemoryPct: number|null, cpuPct: number|null, memGb?: number|null, freeDiskGb?: number|null, diskRoot?: string|null }}
 */
function measure({ cpu = false, sampleMs = 200, env = process.env.QUEUE_LOAD, diskDir = process.cwd() } = {}) {
  const override = parseOverride(env);
  if (override) return override;
  let freeMemoryPct = null;
  let cpuPct = null;
  // The total memory in GB: the attribution (loadAttribution, FL-10) turns the used share into GB with it.
  let memGb = null;
  try {
    const total = os.totalmem();
    freeMemoryPct = total > 0 ? round1((os.freemem() / total) * 100) : null;
    memGb = total > 0 ? round1(total / 1024 ** 3) : null;
  } catch {
    freeMemoryPct = null;
  }
  if (cpu) {
    try {
      const a = cpuTimes();
      pause(sampleMs);
      const b = cpuTimes();
      const dt = b.total - a.total;
      cpuPct = dt > 0 ? round1((1 - (b.idle - a.idle) / dt) * 100) : null;
    } catch {
      cpuPct = null;
    }
  }
  const d = freeDisk(diskDir);
  return { freeMemoryPct, cpuPct, memGb, freeDiskGb: d?.freeGb ?? null, diskRoot: d?.root ?? null };
}

module.exports = { DEFAULTS, settingsFrom, cpuOn, ramp, loadAttribution, loadSlots, loadLine, diskHold, freeDisk, parseOverride, measure, cpuTimes, parseProcessList, topProcesses, topLines };
