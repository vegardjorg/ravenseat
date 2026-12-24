// =============================================================
// lib/sleepGap.js: the machine slept (SLEEP-GAP-1). A stretch the machine slept through is named as sleep, not as a
// stopped pulse or a stuck run, its time is left out of the no-progress and silent limits, and a laptop on battery with
// a sleep timer gets one warning per session.
//
// Why (22.12): a laptop on battery slept for 1 h 42 min. Two agents and every test worker stood still, and the queue
// looked for a lock that did not exist. Nothing can stop a closed lid, but the queue can say what happened.
//
// The rule: time is taken off a limit only with PROOF of sleep, never from silence alone (a hung track on a machine that
// is awake is silent too). In this order:
//   1. The operating system's record of sleep and wake (osSleeps), read once when the data folder and the time log have
//      been quiet for SAY_MS or a late timer was noted. When it can be read it alone decides.
//   2. No record to read: a late timer. A process that beats every 30 s (a gate slot, `ravenseat wait`) and finds its own
//      last beat over BEAT_GAP_MS ago stood still. It appends the stretch and its pid to the ledger, a file in the
//      machine's gate queue folder (sleep is the machine's, not a project's). watcher(), record(), ledger().
// Anything another process wrote inside the stretch means the machine was awake: then none of it counts (ranIn). With no
// proof a quiet stretch gets at most one line as information, and nothing is taken off. check() puts a proven stretch
// once into stuck-sweep.json (sleep_gaps); the limits read only those.
//
// Every command only reads (powercfg /query, Get-CimInstance, wevtutil qe, pmset -g, gsettings get). Nothing here changes
// a power setting. Every reader fails quiet: no reading, no warning and no proof; a clock that jumped backwards, no stretch.
//
// Used by: lib/stuckPiggyback.js, lib/pulseRuns.js, lib/gateQueue.js, cli/tracks.mjs, cli/wait.mjs, cli/run.mjs, the
// board's data/tracks.mjs. Tested in lib/__tests__/sleepGap.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIN = 60_000;
/** A 30 s timer this late stood still: ten beats in a row, so a busy machine is not read as sleep. */
const BEAT_GAP_MS = 5 * MIN;
/** The shortest stretch that gets a line, and the shortest quiet stretch the system is asked about. */
const SAY_MS = 15 * MIN;
/** A mark this close to an end of a stretch belongs to that end (the timers of one machine wake up seconds apart). */
const EDGE_MS = MIN;
/** Windows notes the start of standby up to this long before the processes stop: a write after it means they ran on. */
const ENTER_MS = 5 * MIN;
/** How far back the system record is read, and how many proven stretches are kept. */
const LOOK_BACK_MS = 24 * 60 * MIN;
const KEEP = 20;
const TAIL_BYTES = 256 * 1024;
/** One system command may take this long; a slower one gives no reading. */
const READ_TIMEOUT_MS = 3000;
/** The ledger (one JSON row per stretch) and the sessions whose power was read, both in the gate queue folder, never the data folder. */
const LEDGER = 'sleep-gaps';
const POWER_MARK = 'sleep-power-sessions';

const ms = (v) => (typeof v === 'number' ? v : Date.parse(v ?? '')); // node-safety-ok: NaN is dropped by valid() and the isFinite filters
const norm = (g) => ({ start: ms(g?.start), end: ms(g?.end) });
const valid = (g) => Number.isFinite(g.start) && Number.isFinite(g.end) && g.end > g.start;

// ---- Pure ----------------------------------------------------------------------------------------------------------

/** The part of from..to that lies inside the stretches, in ms (stretches that overlap count once). */
function overlapMs(gaps, from, to) {
  let total = 0;
  let at = from;
  const list = (Array.isArray(gaps) ? gaps : []).map(norm).filter(valid).sort((a, b) => a.start - b.start);
  for (const g of list) {
    const start = Math.max(at, g.start);
    const end = Math.min(to, g.end);
    if (end > start) {
      total += end - start;
      at = end;
    }
  }
  return total;
}

/** The stretches of at least SAY_MS between two marks (times in ms) in from..now. */
function quietGaps(marks, from, now) {
  const times = [...marks.filter((t) => t <= now && t >= from), now].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] >= SAY_MS) out.push({ start: times[i - 1], end: times[i] });
  return out;
}

const two = (n) => String(n).padStart(2, '0');
function clock(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
function lengthText(t) {
  const m = Math.round(t / MIN);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const span = (g) => `${clock(g.start)} to ${clock(g.end)} (${lengthText(g.end - g.start)})`;

/** The one line for a proven stretch: start, end, length. */
const sleepLine = (g) =>
  `SLEEP: nothing wrote from ${span(g)}: the machine was probably asleep, not stuck. That time does not count as silence. ` +
  'To keep it awake, see "keep a laptop awake" in plugin/docs/faq.md.';

/**
 * The line for check()'s `quiet` stretch (no proof and no record to read): information only. null when it is not longer
 * than the pulse interval or no task is active, since silence is normal then.
 */
function quietLine(g, { tasks, everyMin }) {
  if (!g || g.end - g.start <= everyMin * MIN) return null;
  if (!(tasks ?? []).some((o) => ['running', 'review', 'picked'].includes(o?.status))) return null;
  return `QUIET: the queue wrote nothing from ${span(g)}: the machine may have slept. No record of sleep could be read, so that time still counts as silence.`;
}

/**
 * The stretches that are proven to be sleep since `seen`, by the order in the header.
 * @returns {{ proven: object[], quiet: object|null, wait?: boolean }} quiet: the newest quiet stretch when there was no
 *   record to read and nothing proven; wait: a standby is not over in the log yet, so judge at the next check
 */
function proof({ seen, now, marks, late, beats, recorded }) {
  const none = { proven: [], quiet: null };
  // `seen` is a mark too: the last check ran then. A mark after now: the clock jumped backwards, no length can be trusted.
  const all = [...marks, ...beats.map((b) => b.beat), seen].filter(Number.isFinite);
  if (!Number.isFinite(seen) || all.some((t) => t > now + EDGE_MS)) return none;
  const rows = late.map((r) => ({ ...norm(r), pid: r?.pid })).filter((r) => valid(r) && Number.isInteger(r.pid));
  // Did the machine run in g, from `slack` after its start? A write inside it, or a heartbeat (only its last beat is
  // known) that lived in it and beats after it, unless that process noted a late timer of its own.
  const wasLate = (pid, g) => rows.some((r) => r.pid === pid && overlapMs([r], g.start, g.end) >= (g.end - g.start) / 2);
  const ranIn = (g, slack) =>
    all.some((t) => t > g.start + slack && t < g.end - EDGE_MS) ||
    beats.some((b) => b.started < g.end - EDGE_MS && b.beat > g.start + slack && !wasLate(b.pid, g));
  const isNew = (g) => g.end > seen && g.end <= now + EDGE_MS;
  const fresh = rows.filter(isNew);
  const gaps = quietGaps(all, seen, now);
  if (!fresh.length && !gaps.length) return none;
  const slept = recorded(seen);
  if (!slept) {
    const proven = fresh.filter((g) => !ranIn(g, EDGE_MS));
    return { proven, quiet: proven.length ? null : (gaps.filter((g) => !ranIn(g, EDGE_MS)).at(-1) ?? null) };
  }
  if (slept.some((s) => s.open && !ranIn({ start: s.start, end: now }, ENTER_MS))) return { ...none, wait: true };
  const proven = slept
    .map((s) => ({ ...norm(s), maxMs: s.maxMs ?? Infinity }))
    .filter((s) => valid(s) && isNew(s) && !ranIn(s, ENTER_MS))
    .map((s) => {
      const start = Math.max(s.start, ...all.filter((t) => t <= s.start + ENTER_MS));
      return { start, end: Math.min(s.end, start + s.maxMs) };
    });
  return { proven: proven.filter(valid), quiet: null };
}

/**
 * Puts new proven stretches into the memory (stuck-sweep.json) and gives the line of the newest one not said yet.
 * sleep_seen_at is also the memory of what was judged: a stretch that ended before it, proven or not, is not looked at
 * again, and the first check only sets it (older file times are written over, so they show silence where there was none).
 * @param {{ memory: object, now: number, marks: number[], late?: object[], beats?: { pid: number, started: number, beat: number }[],
 *   recorded?: (from: number) => object[]|null, say?: boolean }} o
 *   marks: when something wrote; late: the ledger; beats: the live heartbeats; recorded: the system's sleeps since
 *   `from` (osSleeps), called at most once; say false: note it, and say it later
 * @returns {{ memory: object, line: string|null, quiet: object|null }} a new memory object; quiet: see quietLine
 */
function check({ memory, now, marks, late = [], beats = [], recorded = () => null, say = true }) {
  const { proven, quiet, wait } = proof({ seen: ms(memory?.sleep_seen_at), now, marks, late, beats, recorded });
  if (wait) return { memory, line: null, quiet };
  const gaps = (Array.isArray(memory?.sleep_gaps) ? memory.sleep_gaps : []).filter((g) => valid(norm(g)));
  for (const g of proven.sort((a, b) => b.end - b.start - (a.end - a.start)))
    if (overlapMs(gaps, g.start, g.end) === 0)
      gaps.push({ start: new Date(g.start).toISOString(), end: new Date(g.end).toISOString(), said: g.end - g.start < SAY_MS });
  gaps.sort((a, b) => ms(a.end) - ms(b.end)).splice(0, gaps.length - KEEP);
  const open = say ? gaps.filter((g) => !g.said) : [];
  const kept = open.length ? gaps.map((g) => ({ ...g, said: true })) : gaps;
  return {
    memory: { ...memory, sleep_seen_at: new Date(now).toISOString(), ...(kept.length ? { sleep_gaps: kept } : {}) },
    line: open.length ? sleepLine(norm(open.at(-1))) : null,
    quiet,
  };
}

// ---- The late timer ------------------------------------------------------------------------------------------------

/**
 * The machine's gate queue folder: QUEUE_GATE_QUEUE_DIR, else gateQueue.defaultRoot. null when the environment turned the
 * queue off and names no folder (the tests), so nothing on the real machine is read or written.
 */
function machineDir(env = process.env) {
  if (!env.QUEUE_GATE_QUEUE_DIR && ['0', 'off', 'false', 'no'].includes(String(env.QUEUE_GATE_QUEUE ?? '').trim().toLowerCase())) return null;
  return require('./gateQueue.js').defaultRoot(env);
}

/** Appends one row, and cuts the file to its newest half when it grows past what a read takes (tail). */
function appendRow(file, row) {
  fs.appendFileSync(file, `${row}\n`);
  if (fs.statSync(file).size <= TAIL_BYTES) return;
  const kept = tail(file, TAIL_BYTES / 2);
  fs.writeFileSync(file, kept.slice(kept.indexOf('\n') + 1)); // the first row in it may be cut
}

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

/**
 * Is the machine folder this user's own (gateQueue.js runDirSafe, as lib/projectsGlance.js asks)? On POSIX another user can
 * have made it, or a link with its name, first. make: it is made first, for this user only. Windows (uid null): always true.
 */
function ownDir(dir, { fsImpl = fs, uid = myUid(), make = false } = {}) {
  if (make) fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return uid == null || !require('./gateQueue.js').runDirSafe(dir, { fs: fsImpl, uid });
}

/** Appends one stretch to the ledger. Never throws. */
function record(gap, dir = machineDir(), { fsImpl, uid } = {}) {
  if (!dir) return;
  try {
    if (!ownDir(dir, { fsImpl, uid, make: true })) return;
    appendRow(path.join(dir, LEDGER), JSON.stringify({ start: new Date(gap.start).toISOString(), end: new Date(gap.end).toISOString(), pid: process.pid }));
  } catch {
    // error-ignored: a stretch that is not noted is left to the system's record
  }
}

/** The ledger's stretches, [] when there is none or the folder is another user's. */
function ledger(dir = machineDir(), { fsImpl, uid } = {}) {
  if (!dir || !ownDir(dir, { fsImpl, uid })) return [];
  const out = [];
  for (const l of tail(path.join(dir, LEDGER)).split('\n')) {
    try {
      if (l) out.push(JSON.parse(l));
    } catch {
      // error-ignored: a cut row
    }
  }
  return out;
}

/**
 * For a process that beats: call it at every beat. When the last call is over BEAT_GAP_MS ago the process stood still:
 * onGap({ start, end }) and the stretch as the answer, else null. A clock that jumped backwards starts over.
 */
function watcher({ now = Date.now, everyMs = 30_000, onGap = record } = {}) {
  let last = now();
  return () => {
    const start = last;
    last = now();
    if (last - start < Math.max(BEAT_GAP_MS, 10 * everyMs)) return null;
    const gap = { start, end: last };
    onGap(gap);
    return gap;
  };
}

/**
 * The looks at the system's record after a late beat: `look` at once and on each later call, until three looks at least
 * about a beat apart are done. The system can log the wake a moment later, and after a long sleep the beat and the pulse
 * come back to back: those count as one look.
 */
function lookAfter({ watch, look, everyMs = 30_000, now = Date.now }) {
  let left = 0;
  let counted = -Infinity;
  return () => {
    if (watch()) {
      left = 3;
      counted = -Infinity;
    }
    if (!left) return;
    if (now() - counted >= everyMs * 0.8) {
      left--;
      counted = now();
    }
    look();
  };
}

// ---- The marks -----------------------------------------------------------------------------------------------------

function tail(file, bytes = TAIL_BYTES) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, bytes));
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, size - buf.length)).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

const rowTimes = (text) => [...text.matchAll(/"time":\s*"(\d{4}-\d\d-\d\dT[^"]+)"/g)].map((m) => ms(m[1]));

function mtimes(dir) {
  try {
    return fs.readdirSync(dir).map((n) => {
      try {
        return fs.statSync(path.join(dir, n)).mtimeMs;
      } catch {
        return NaN; // error-ignored: a file that went away
      }
    });
  } catch {
    return [];
  }
}

/** When something wrote in the data folder: file times (runs and gate logs too) and the last time log rows. */
function dataMarks(folder, { timeLog = path.join(folder, 'times.jsonl') } = {}) {
  return [...['', 'runs', 'gate-logs'].flatMap((d) => mtimes(path.join(folder, d))), ...rowTimes(tail(timeLog))];
}

/** The live heartbeats: the background wait and the holders of the machine's gate slots. */
function liveBeats(folder, { cfg = {}, env = process.env } = {}) {
  const out = [];
  try {
    const h = require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, 'wait-heartbeat.json'), 'utf8'));
    out.push({ pid: h.pid, started: ms(h.startedAt), beat: ms(h.beatAt) });
  } catch {
    // error-ignored: nobody waits
  }
  if (machineDir(env)) {
    const GQ = require('./gateQueue.js');
    for (const lane of GQ.laneRoots(GQ.setupFrom(cfg, env)))
      for (let i = 0; i < lane.slots; i++) {
        const s = GQ.readSlot(path.join(lane.root, `slot-${i}`));
        if (Number(s.holder?.beatSec) > 0) out.push({ pid: s.holder.pid, started: ms(s.holder.started), beat: s.mtimeMs });
      }
  }
  return out.filter((b) => Number.isFinite(b.started) && Number.isFinite(b.beat));
}

/** check() on the real files. With no machine folder (the tests) the system is not asked either. */
function checkFiles({ folder, memory, now, cfg = {}, env = process.env, say = true, recorded = (from) => osSleeps({ from }) }) {
  const timeLog = require('./queueConfig.js').timeLog(env, cfg) ?? undefined;
  const dir = machineDir(env);
  return check({
    memory,
    now,
    say,
    marks: dataMarks(folder, { timeLog }),
    late: ledger(dir),
    beats: liveBeats(folder, { cfg, env }),
    recorded: dir ? recorded : () => [],
  });
}

/** How long the machine slept in from..to, from the proven stretches of the memory. */
const sleptIn = (memory, from, to) => overlapMs(memory?.sleep_gaps, from, to);

/** The proven stretches of this project's data folder, for a reader that knows no folder (gateQueue.stuckReason). */
function provenSleeps() {
  try {
    return require('./stuckSweep.js').readMemory(require('./queueConfig.js').dataFolder()).sleep_gaps ?? [];
  } catch {
    return []; // error-ignored: no data folder, so nothing is taken off
  }
}

/**
 * Is a gone attempt (lib/trackActivity.js goneAttempts) still gone with the slept time off its quiet time? Only for a
 * launched one (launched-dead): a session that ended or was replaced is gone however long the machine slept.
 */
const goneAwake = (g, { sleptMs, now, quietMs }) => g.sign !== 'launched-dead' || g.quietMs - sleptMs(now - g.quietMs, now) >= quietMs;

// ---- The system's readings -----------------------------------------------------------------------------------------

/** Reads with a time limit; throws on any failure. */
function execRead(file, args) {
  return require('node:child_process').execFileSync(file, args, {
    encoding: 'utf8',
    timeout: READ_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024, // the log of pmset can be several MB
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** The stretches from each enter to the exit after it. An enter before another enter (a crash) proves nothing. */
function pairs(rows) {
  const out = [];
  let start = null;
  for (const r of rows.filter((x) => Number.isFinite(x.at)).sort((a, b) => a.at - b.at)) {
    if (!r.enter && start != null && r.slept !== false) out.push({ start, end: r.at, maxMs: r.maxMs });
    start = r.enter ? r.at : null;
  }
  if (start != null) out.push({ start, open: true });
  return out;
}

const SLEEPS = {
  win32({ exec, from }) {
    // Modern standby: Kernel-Power 506 (enter) and 507 (exit). The screen can be off with the machine awake, so only an
    // exit with SleepEntered=true counts, and never more than its SleepDurationInUs when that is there.
    // Classic sleep: Power-Troubleshooter 1 holds both times.
    const query =
      "*[System[((Provider[@Name='Microsoft-Windows-Kernel-Power'] and (EventID=506 or EventID=507)) or " +
      "(Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1)) and " +
      `TimeCreated[@SystemTime>='${new Date(from).toISOString()}']]]`;
    const standby = [];
    const classic = [];
    for (const e of exec('wevtutil', ['qe', 'System', `/q:${query}`, '/f:xml', '/rd:true', '/c:500']).split('</Event>')) {
      const id = /<EventID[^>]*>(\d+)</.exec(e)?.[1];
      const field = (name) => new RegExp(`Name=["']${name}["']>([^<]*)<`).exec(e)?.[1];
      if (id === '1') classic.push({ start: ms(field('SleepTime')), end: ms(field('WakeTime')) });
      else if (id) {
        const us = field('SleepDurationInUs');
        standby.push({
          enter: id === '506',
          at: ms(/SystemTime=["']([^"']+)/.exec(e)?.[1]),
          slept: field('SleepEntered') === 'true',
          maxMs: us === undefined ? undefined : Number(us) / 1000, // unreadable: NaN or 0, no proof
        });
      }
    }
    return [...pairs(standby), ...classic];
  },
  darwin({ exec }) {
    // The word stands alone in its column: "Wake Requests" is another row. No such row at all: a form that is not known.
    const rows = [...exec('pmset', ['-g', 'log']).matchAll(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d) (Sleep|Wake|DarkWake)(?: {2}|\t)/gm)];
    if (!rows.length) return null;
    return pairs(rows.map((m) => ({ enter: m[5] === 'Sleep', at: ms(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) })));
  },
};

/**
 * The system's own record of sleep, [{ start, end, maxMs? }], from a day before `from` (so a sleep that began earlier is
 * whole). maxMs: how much of it was sleep; { start, open: true }: the newest one has no end in the log yet. null when it is unknown: a system with no reader here, or a command that failed or was too slow. Never throws.
 */
function osSleeps({ from, platform = process.platform, exec = execRead }) {
  try {
    return SLEEPS[platform]?.({ exec, from: from - LOOK_BACK_MS })?.filter((s) => s.open || valid(s)) ?? null;
  } catch {
    return null; // error-ignored: unknown is no proof, so nothing is taken off
  }
}

const POWER = {
  win32({ exec }) {
    // The labels follow the system language, the numbers do not: the last two are the mains and the battery value.
    const hex = [...exec('powercfg', ['/query', 'SCHEME_CURRENT', 'SUB_SLEEP', 'STANDBYIDLE']).matchAll(/0x([0-9a-f]{8})\s*$/gim)];
    const sleepMin = hex.length >= 2 ? parseInt(hex.at(-1)[1], 16) / 60 : null;
    if (!(sleepMin > 0)) return { onBattery: null, sleepMin }; // no timer: the slower battery reading is not needed
    const ps = '(Get-CimInstance Win32_Battery).BatteryStatus';
    // 1 discharging, 4 low, 5 critical; no battery gives no number.
    return { sleepMin, onBattery: /^\s*[145]\s*$/m.test(exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps])) };
  },
  darwin({ exec }) {
    const custom = /Battery Power:([\s\S]*?)(?:AC Power:|$)/.exec(exec('pmset', ['-g', 'custom']));
    const m = /^\s*sleep\s+(\d+)/m.exec(custom?.[1] ?? '');
    return { sleepMin: m ? Number(m[1]) : null, onBattery: /'Battery Power'/.test(exec('pmset', ['-g', 'batt'])) };
  },
  linux({ exec, readDir = fs.readdirSync, readFile = (f) => fs.readFileSync(f, 'utf8') }) {
    const root = '/sys/class/power_supply';
    const onBattery = readDir(root).some((n) => {
      try {
        return readFile(`${root}/${n}/type`).trim() === 'Battery' && readFile(`${root}/${n}/status`).trim() === 'Discharging';
      } catch {
        return false; // error-ignored: a supply without a status
      }
    });
    if (!onBattery) return { onBattery, sleepMin: null };
    const get = (key) => exec('gsettings', ['get', 'org.gnome.settings-daemon.plugins.power', key]);
    if (/nothing/.test(get('sleep-inactive-battery-type'))) return { onBattery, sleepMin: 0 };
    return { onBattery, sleepMin: Number(/(\d+)\s*$/.exec(get('sleep-inactive-battery-timeout'))?.[1] ?? NaN) / 60 };
  },
};

/** { onBattery, sleepMin }, null for what is not known. Never throws. */
function readPower({ platform = process.platform, exec = execRead, ...io } = {}) {
  try {
    return POWER[platform]?.({ exec, ...io }) ?? { onBattery: null, sleepMin: null };
  } catch {
    return { onBattery: null, sleepMin: null }; // error-ignored: a reading that fails or times out gives no warning
  }
}

const KEEP_AWAKE = {
  win32: 'or turn on PowerToys Awake while the queue runs',
  darwin: 'or run caffeinate -i while the queue runs',
  linux: 'or run systemd-inhibit --what=idle:sleep sleep infinity while the queue runs',
};

/**
 * The warning before it happens (`ravenseat fill`): on battery with a sleep timer set. The power is read at most once per
 * session: the session is noted first, and when it cannot be noted nothing is read. null: no warning.
 */
function powerWarning({ session, dir = machineDir(), read = readPower, platform = process.platform, fsImpl, uid } = {}) {
  if (!dir) return null;
  try {
    if (!ownDir(dir, { fsImpl, uid, make: true })) return null;
    const file = path.join(dir, POWER_MARK);
    // No known session: once a day. One row per session, so two projects on one machine do not ask again in turn.
    const key = String(session ?? `${os.hostname()} ${new Date().toISOString().slice(0, 10)}`);
    if (tail(file).split('\n').includes(key)) return null;
    appendRow(file, key);
    const p = read();
    if (p?.onBattery !== true || !(p.sleepMin > 0)) return null;
    return (
      `WARNING: this laptop is on battery and goes to sleep after ${Math.round(p.sleepMin * 10) / 10} min without use; every track stops while it sleeps. ` +
      `Plug it in, ${KEEP_AWAKE[platform] ?? 'or turn the sleep timer off'} (plugin/docs/faq.md, "keep a laptop awake").`
    );
  } catch {
    return null; // error-ignored: a warning that cannot be made never stops fill
  }
}

module.exports = { overlapMs, quietLine, check, checkFiles, sleptIn, provenSleeps, goneAwake, machineDir, record, ledger, watcher, lookAfter, osSleeps, readPower, powerWarning };
