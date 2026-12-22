// =============================================================
// lib/sleepGap.js: the machine slept (SLEEP-GAP-1). A stretch where nothing at all wrote is named as sleep, not as a
// stopped pulse or a stuck run, its time is left out of the no-progress and silent limits, and a laptop on battery with
// a sleep timer gets one warning per session.
//
// Why (22.12): a laptop on battery slept for 1 h 42 min. Two agents and every test worker stood still, and the queue
// looked for a lock that did not exist. Nothing can stop a closed lid, but the queue can say what happened.
//
// Two signs, and both need silence everywhere (a mark inside the stretch means the machine was awake):
//   - a late timer: a process that beats every 30 s (a gate slot, `ravenseat wait`) and finds its own last beat over
//     BEAT_GAP_MS ago stood still. It appends the stretch to the ledger, a file in the machine's gate queue folder (sleep
//     is the machine's, not a project's). watcher(), record(), ledger();
//   - a quiet stretch: no file in the data folder, time log row (runs and hooks) or transcript row for longer than
//     2 x stuck.pulseEveryMin, the same clock as PULSE STOPPED: not even the pulse ran. Not used when a live heartbeat
//     from before the stretch beats after it and noted no late timer, or when no task was active. quietGaps().
// check() admits a stretch once into stuck-sweep.json (sleep_gaps); the silent limit reads only admitted ones.
//
// The power reading only reads (powercfg /query, pmset -g, /sys, gsettings get). Nothing here changes a power setting.
// Every reader fails quiet: no reading, no warning; a clock that jumped backwards, no stretch.
//
// Used by: lib/stuckPiggyback.js, lib/gateQueue.js, cli/tracks.mjs, cli/wait.mjs, cli/run.mjs, the board's
// data/tracks.mjs. Tested in lib/__tests__/sleepGap.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIN = 60_000;
/** A 30 s timer this late stood still: ten beats in a row, so a busy machine is not read as sleep. */
const BEAT_GAP_MS = 5 * MIN;
/** The shortest stretch that gets a line, and the floor of the quiet stretch (a Bash call may be silent for 10 min). */
const SAY_MS = 15 * MIN;
/** A mark this close to an end of a stretch belongs to that end (the timers of one machine wake up seconds apart). */
const EDGE_MS = MIN;
/** How far back a ledger row is looked at, and how many admitted stretches are kept. */
const LOOK_BACK_MS = 24 * 60 * MIN;
const KEEP = 20;
const TAIL_BYTES = 256 * 1024;
/** One power command may take this long; a slower one gives no warning. */
const POWER_TIMEOUT_MS = 3000;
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

/**
 * The stretches of at least `minMs` between two marks (times in ms) in from..now. A mark after `now`, or `from` after
 * `now`, means the clock jumped backwards: none, since no length can be trusted.
 */
function quietGaps(marks, { from = null, now, minMs }) {
  const all = [...marks, ...(from == null ? [] : [from])].filter(Number.isFinite);
  if (all.some((t) => t > now + EDGE_MS)) return [];
  const times = [...all.filter((t) => t <= now && (from == null || t >= from)), now].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] >= minMs) out.push({ start: times[i - 1], end: times[i] });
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

/** The one line for a stretch: start, end, length. */
function sleepLine(gap) {
  const g = norm(gap);
  return (
    `SLEEP: nothing wrote from ${clock(g.start)} to ${clock(g.end)} (${lengthText(g.end - g.start)}): the machine was probably asleep, ` +
    'not stuck. That time does not count as silence. To keep it awake, see "keep a laptop awake" in plugin/docs/faq.md.'
  );
}

/**
 * Admits new stretches into the memory (stuck-sweep.json) and gives the line of the newest one not said yet.
 * @param {{ memory: object, now: number, marks: number[], more?: (from: number) => number[], late?: object[],
 *   beats?: { started: number, beat: number }[], quietMs?: number, idle?: boolean, say?: boolean }} o
 *   marks: when something wrote; more: dearer marks (transcripts), read only for a candidate; late: the ledger;
 *   beats: the live heartbeats; idle: no task was active, so silence is no sign; say false: admit, and say it later
 * @returns {{ memory: object, line: string|null }} a new memory object
 */
function check({ memory, now, marks, more = () => [], late = [], beats = [], quietMs = SAY_MS, idle = false, say = true }) {
  const seen = ms(memory?.sleep_seen_at);
  const known = (Array.isArray(memory?.sleep_gaps) ? memory.sleep_gaps : []).filter((g) => valid(norm(g)));
  const lateOnes = late.map(norm).filter((g) => valid(g) && g.end <= now + EDGE_MS && now - g.end < LOOK_BACK_MS);
  const isNew = (g) => overlapMs(known, g.start, g.end) === 0;
  const all = [...marks, ...beats.map((b) => b.beat)].filter(Number.isFinite);
  // A heartbeat from before the stretch that beats after it went on all the time, unless a late timer says otherwise.
  const beatWentOn = (g) => overlapMs(lateOnes, g.start, g.end) < (g.end - g.start) / 2 && beats.some((b) => b.started <= g.start && b.beat > g.start + EDGE_MS);
  // Only since the last check: older file times are written over, so they show silence where there was none.
  const quiet = idle || !Number.isFinite(seen) ? [] : quietGaps(all, { from: seen, now, minMs: quietMs }).filter((g) => !beatWentOn(g));
  const candidates = [...lateOnes, ...quiet].filter(isNew);
  const added = [];
  if (candidates.length) {
    const wrote = [...all, ...more(Math.min(...candidates.map((g) => g.start)))].filter(Number.isFinite);
    const silent = (g) => !wrote.some((t) => t > g.start + EDGE_MS && t < g.end - EDGE_MS);
    for (const g of candidates.sort((a, b) => b.end - b.start - (a.end - a.start)))
      if (silent(g) && overlapMs(added, g.start, g.end) === 0) added.push(g);
  }
  const gaps = [
    ...known,
    ...added.map((g) => ({ start: new Date(g.start).toISOString(), end: new Date(g.end).toISOString(), said: g.end - g.start < SAY_MS })),
  ]
    .sort((a, b) => ms(a.end) - ms(b.end))
    .slice(-KEEP);
  const open = say ? gaps.filter((g) => !g.said) : [];
  const kept = open.length ? gaps.map((g) => ({ ...g, said: true })) : gaps;
  return {
    memory: { ...memory, sleep_seen_at: new Date(now).toISOString(), ...(kept.length ? { sleep_gaps: kept } : {}) },
    line: open.length ? sleepLine(open.at(-1)) : null,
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

/** Appends one stretch to the ledger. Never throws. */
function record(gap, dir = machineDir()) {
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, LEDGER), `${JSON.stringify({ start: new Date(gap.start).toISOString(), end: new Date(gap.end).toISOString() })}\n`);
  } catch {
    // error-ignored: a stretch that is not noted is judged by the quiet stretch alone
  }
}

/** The ledger's stretches, [] when there is none. */
function ledger(dir = machineDir()) {
  if (!dir) return [];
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

const rowTimes = (text) => [...text.matchAll(/"(?:time|timestamp)":\s*"(\d{4}-\d\d-\d\dT[^"]+)"/g)].map((m) => ms(m[1]));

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

/** The rows of every transcript written after `from`. Read only when a stretch is about to be called sleep. */
function transcriptMarks(from) {
  try {
    const dir = require('./trackActivity.js').transcriptsRoot(require('./projectRoot.js').roots().main);
    const list = dir ? (require('./hostSession.js').hostPart('transcripts')?.listTranscripts?.(dir) ?? []) : [];
    return list.flatMap((t) => {
      const at = fs.statSync(t.file, { throwIfNoEntry: false })?.mtimeMs ?? NaN;
      return at > from ? [at, ...rowTimes(tail(t.file))] : [];
    });
  } catch {
    return []; // error-ignored: a host without transcripts; the other marks stand
  }
}

/** The live heartbeats: the background wait and the holders of the machine's gate slots. */
function liveBeats(folder, { cfg = {}, env = process.env } = {}) {
  const out = [];
  try {
    const h = require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, 'wait-heartbeat.json'), 'utf8'));
    out.push({ started: ms(h.startedAt), beat: ms(h.beatAt) });
  } catch {
    // error-ignored: nobody waits
  }
  if (machineDir(env)) {
    const GQ = require('./gateQueue.js');
    for (const lane of GQ.laneRoots(GQ.setupFrom(cfg, env)))
      for (let i = 0; i < lane.slots; i++) {
        const s = GQ.readSlot(path.join(lane.root, `slot-${i}`));
        if (Number(s.holder?.beatSec) > 0) out.push({ started: ms(s.holder.started), beat: s.mtimeMs });
      }
  }
  return out.filter((b) => Number.isFinite(b.started) && Number.isFinite(b.beat));
}

/** check() on the real files. `pulseEveryMin` from the stuck setup; `tasks` when the queue is known. */
function checkFiles({ folder, memory, now, cfg = {}, env = process.env, pulseEveryMin = 30, tasks = null, say = true }) {
  const timeLog = require('./queueConfig.js').timeLog(env, cfg) ?? undefined;
  return check({
    memory,
    now,
    say,
    marks: dataMarks(folder, { timeLog }),
    more: transcriptMarks,
    late: ledger(machineDir(env)),
    beats: liveBeats(folder, { cfg, env }),
    quietMs: Math.max(SAY_MS, 2 * pulseEveryMin * MIN),
    idle: Array.isArray(tasks) && !tasks.some((o) => ['running', 'review', 'picked'].includes(o?.status)),
  });
}

/** How long the machine slept in from..to, from the admitted stretches of the memory. */
const sleptIn = (memory, from, to) => overlapMs(memory?.sleep_gaps, from, to);

// ---- The battery warning -------------------------------------------------------------------------------------------

/** Reads with a time limit; throws on any failure. */
function execRead(file, args) {
  return require('node:child_process').execFileSync(file, args, { encoding: 'utf8', timeout: POWER_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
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
function powerWarning({ session, dir = machineDir(), read = readPower, platform = process.platform } = {}) {
  if (!dir) return null;
  try {
    const file = path.join(dir, POWER_MARK);
    // No known session: once a day. One row per session, so two projects on one machine do not ask again in turn.
    const key = String(session ?? `${os.hostname()} ${new Date().toISOString().slice(0, 10)}`);
    if (tail(file).split('\n').includes(key)) return null;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, `${key}\n`);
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

module.exports = {
  BEAT_GAP_MS,
  SAY_MS,
  overlapMs,
  quietGaps,
  sleepLine,
  check,
  checkFiles,
  sleptIn,
  machineDir,
  record,
  ledger,
  watcher,
  dataMarks,
  liveBeats,
  readPower,
  powerWarning,
};
