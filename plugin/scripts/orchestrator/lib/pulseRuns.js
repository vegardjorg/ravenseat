// =============================================================
// lib/pulseRuns.js: the wait-mode runs and the gate queue as the pulse reads them, shared by `ravenseat pulse-check`
// (cli/pulseCheck.mjs) and the event pulse of `ravenseat wait --pulse` (cli/wait.mjs).
//
// Why (WAIT-PULSE review M1): the waiter's pulse must name a run exactly when pulse-check would, and both kept their own
// copy of the run reading. One module now holds it:
//   finishedRuns   finished or lost runs (lib/waitMode.js runState) whose output nobody has read and pulse-check has not
//                  said yet (FR-57, <dataFolder>/pulse-check-said.json), each with its RUN line. Pure apart from reads.
//   runItems       pulse-check's RUN items: finishedRuns, then marks them said and forgets runs whose files are gone
//                  (writes pulse-check-said.json only when it changed). The waiter never calls it: it must not mark.
//   runFacts       the running runs with how long each has been quiet (for lib/stuckSweep.js detect, stuckRun).
//   gateSnapshot   the gate queue's holders and waiters ({} when it is off or cannot be read; onError hears why), with
//                  `lock`: the project's evidence lock and its line (EVLOCK-FAIR-1, evidenceLockRoot).
//   runList        TOKEN-6: every run (running, finished, lost) with its age and whether its output is unread, for
//                  `ravenseat status --runs` (lib/statusView.js); reads output sizes only, never the text.
//   gateLanes      TOKEN-6: every lane of the machine queue and the evidence lock, for `ravenseat status --gates`.
//   runOutput      AUTONOMY-FINISH-1: a finished run's stdout and output sizes (the pulse lifts an auto receive's lines).
//   markShown      AUTONOMY-FINISH-1: marks that output read (<id>.shown.json), only after the pulse printed it.
//   handRunEnds    CDX-WAKE-1: the finish files of running attempts the queue has no launch of (the waiter's 2 s poll).
// The said memory is kept out of the runs folder, whose housekeeping (waitMode.sweep) reads every `<word>-<id>.json`
// there as a run.
//
// Used by: cli/wait.mjs (and cli/pulseCheck.mjs once its WIRE line is applied).
// Tested in: lib/__tests__/pulseWake.test.ts, __tests__/waitModeFlow.test.ts, __tests__/pulseCheckFlow.test.ts.
// =============================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { orNull } = require('./smallHelpers.js');

const SAID_FILE = 'pulse-check-said.json';
const RUN_FILE = /^([a-z]+-[a-z0-9]+)\.json$/;

/** The runs said once ({ <id>: <iso> }). No memory yet (or unreadable): every finished run is new. */
function readSaid(dataFolder) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataFolder, SAID_FILE), 'utf8'));
    return s && typeof s.runs === 'object' && s.runs ? { ...s.runs } : {};
  } catch {
    return {}; // no memory yet (or unreadable): every finished run is new
  }
}

/** Writes the said-runs memory. Never throws: a lost write means one line said twice. */
function writeSaid(dataFolder, runs) {
  try {
    const file = path.join(dataFolder, SAID_FILE);
    require('./store/fileBackend.js').writeText(file, `${JSON.stringify({ runs }, null, 2)}\n`, { mkdir: false });
  } catch {
    // error-ignored: the next tick says the run once more
  }
}

/** The file names in the runs folder, or null when there is none. */
function runNames(folder) {
  try {
    return fs.readdirSync(folder);
  } catch {
    return null;
  }
}

/**
 * Finished or lost runs whose output is unread and that `said` does not hold: { items, present }. Each item is
 * { id, line, command, what, lost, exit, timedOut }; `present` is every run id in the folder (said or not), null when
 * there is no runs folder (then the said memory is left as it is).
 */
function finishedRuns(dataFolder, { said = {}, cli = 'ravenseat' } = {}) {
  const W = require('./waitMode.js');
  const folder = W.runsFolder(dataFolder);
  const size = (p) => {
    try {
      return fs.statSync(p).size;
    } catch {
      return 0;
    }
  };
  const readJson = (p) => orNull(() => JSON.parse(fs.readFileSync(p, 'utf8'))); // node-safety-ok: a file with a BOM reads as null
  const names = runNames(folder);
  if (!names) return { items: [], present: null };
  const items = [];
  const present = new Set();
  for (const n of names.sort()) {
    const m = RUN_FILE.exec(n);
    if (!m) continue;
    const id = m[1];
    present.add(id);
    if (said[id]) continue; // said on an earlier tick: never again
    const s = W.runState(folder, id);
    if (!s.done && !s.lost) continue; // still running (or not a run): nothing to do yet
    if (s.stopped) continue; // AUD-B2-2 (11c): stopped on purpose (run stop, a superseded receive): nothing to wake for
    const shown = readJson(path.join(folder, `${id}.shown.json`));
    const unread =
      !shown ||
      Number(shown.out) < size(path.join(folder, `${id}.out`)) ||
      Number(shown.err) < size(path.join(folder, `${id}.err`));
    if (!unread) continue;
    const command = s.meta?.command ?? id.split('-')[0];
    const what = s.meta?.what ?? `${cli} ${command}`;
    const how = s.lost ? 'ended without a result' : `finished (exit ${s.exit}${s.timedOut ? ', timed out' : ''})`;
    items.push({
      id,
      line: `RUN ${id} ${how}: ${what}. Next: ${cli} ${command} --wait ${id}`,
      command,
      what,
      lost: Boolean(s.lost),
      exit: s.exit ?? null,
      timedOut: Boolean(s.timedOut),
    });
  }
  return { items, present };
}

/**
 * pulse-check's RUN items (FR-57): each finished run is said on one tick only; the memory forgets runs whose files are
 * gone. Returns the lines.
 */
function runItems(dataFolder, { cli = 'ravenseat', now = () => new Date().toISOString() } = {}) {
  const said = readSaid(dataFolder);
  const before = JSON.stringify(said);
  const { items, present } = finishedRuns(dataFolder, { said, cli });
  if (!present) return [];
  for (const x of items) said[x.id] = now();
  for (const id of Object.keys(said)) if (!present.has(id)) delete said[id];
  if (JSON.stringify(said) !== before) writeSaid(dataFolder, said);
  return items.map((x) => x.line);
}

/**
 * The running wait-mode runs, with how long each has been quiet (no new output; the newest of its files). The time the
 * machine slept (SLEEP-GAP-1, the proven stretches in stuck-sweep.json) is not quiet time.
 */
function runFacts(dataFolder, now) {
  const W = require('./waitMode.js');
  const folder = W.runsFolder(dataFolder);
  const mtime = (p) => {
    try {
      return fs.statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  };
  const names = runNames(folder);
  if (!names) return [];
  const out = [];
  let memory = null;
  for (const n of names) {
    const m = RUN_FILE.exec(n);
    if (!m) continue;
    const id = m[1];
    const s = W.runState(folder, id, { now });
    if (!s.running) continue;
    const last = Math.max(mtime(path.join(folder, n)), mtime(path.join(folder, `${id}.out`)), mtime(path.join(folder, `${id}.err`)));
    const started = Date.parse(s.meta?.startedAt ?? '');
    const track = (s.meta?.args ?? []).find((x) => /^[A-Z][A-Z0-9]*-[A-Za-z0-9-]+$/.test(String(x))) ?? null;
    memory ??= require('./stuckSweep.js').readMemory(dataFolder);
    // Whole milliseconds: a file time can have a fraction.
    const quietMs = Math.round(now - last - require('./sleepGap.js').sleptIn(memory, last, now));
    out.push({ id, running: true, quietMs, ageMs: Number.isFinite(started) ? now - started : null, command: s.meta?.command, what: s.meta?.what, track, args: Array.isArray(s.meta?.args) ? s.meta.args : [] });
  }
  return out;
}

/**
 * The gate queue's holders and waiters ({} when it is off or cannot be read). `onError(e)` hears a failed read (the
 * waiter says it on stderr; pulse-check stays quiet), so no track counts as waiting there then.
 */
function gateSnapshot({ onError = null } = {}) {
  try {
    const { config } = require('./queueConfig.js');
    const setup = require('./gateQueue.js').setupFrom(config());
    if (!setup.enabled) return {};
    const V = require('./gateQueueView.js');
    const snap = V.snapshot({ root: setup.root, slots: setup.slots, agingMin: setup.agingMin });
    // EVLOCK-FAIR-1: the project's evidence lock and its line, for the STUCK line of a run that waits for it.
    const lockRoot = evidenceLockRoot();
    if (lockRoot) snap.lock = V.snapshot({ root: lockRoot, slots: 1, agingMin: setup.agingMin });
    return snap;
  } catch (e) {
    try {
      onError?.(e);
    } catch {
      // error-ignored: a reporter that throws changes nothing
    }
    return {}; // error-ignored: no gate queue facts, so no track counts as waiting there
  }
}

/**
 * TOKEN-6: every wait-mode run in the runs folder (running, finished or lost) for `ravenseat status --runs`: { id,
 * command, what, track, state ('running'|'done'|'lost'), exit, timedOut, startedAt, ageSec, unread }. Reads the run's
 * own meta, done and pid files and only the SIZE of its output files (never their text). [] when there is no folder.
 */
function runList(dataFolder, { now = Date.now() } = {}) {
  const W = require('./waitMode.js');
  const folder = W.runsFolder(dataFolder);
  const names = runNames(folder);
  if (!names) return [];
  const size = (p) => {
    try {
      return fs.statSync(p).size;
    } catch {
      return 0;
    }
  };
  const out = [];
  for (const n of names.sort()) {
    const m = RUN_FILE.exec(n);
    if (!m) continue;
    const id = m[1];
    let s;
    try {
      s = W.runState(folder, id, { now });
    } catch {
      continue; // error-ignored: a run that cannot be read is left out
    }
    if (s.missing) continue;
    let shown = null;
    try {
      shown = JSON.parse(fs.readFileSync(path.join(folder, `${id}.shown.json`), 'utf8'));
    } catch {
      shown = null; // error-ignored: never shown
    }
    const unread =
      !shown || Number(shown.out) < size(path.join(folder, `${id}.out`)) || Number(shown.err) < size(path.join(folder, `${id}.err`));
    const args = Array.isArray(s.meta?.args) ? s.meta.args.map(String) : [];
    const started = Date.parse(s.meta?.startedAt ?? '');
    out.push({
      id,
      command: s.meta?.command ?? id.split('-')[0],
      what: s.meta?.what ?? null,
      track: args.find((x) => /^[A-Z][A-Z0-9]*-[A-Za-z0-9-]+$/.test(x)) ?? null,
      state: s.done ? 'done' : s.lost ? 'lost' : 'running',
      exit: s.done ? s.exit : null,
      timedOut: Boolean(s.timedOut),
      startedAt: s.meta?.startedAt ?? null,
      ageSec: Number.isFinite(started) ? Math.max(0, Math.round((now - started) / 1000)) : null,
      unread,
    });
  }
  return out;
}

/**
 * TOKEN-6: every lane of the machine queue (lib/gateQueue.js laneRoots: gate slots, receive lane, fast lane) with its
 * holders and waiters, and the project's evidence lock, for `ravenseat status --gates`: { enabled, lanes: [{ name,
 * slots, holders, waiters }], lock }. { enabled: false } when the queue is off; onError hears a failed read.
 */
function gateLanes({ onError = null, now = Date.now() } = {}) {
  try {
    const { config } = require('./queueConfig.js');
    const GQ = require('./gateQueue.js');
    // TEST-PROD-BUGS-1: read fresh, as the board server polls this: a gateQueue change reaches a running board.
    const setup = GQ.setupFrom(config({ fresh: true }));
    if (!setup.enabled) return { enabled: false, lanes: [], lock: null };
    const V = require('./gateQueueView.js');
    const lanes = GQ.laneRoots(setup).map((lane) => {
      let s = { holders: [], waiters: [] };
      try {
        s = V.snapshot({ root: lane.root, slots: lane.slots, agingMin: setup.agingMin, now });
      } catch {
        // error-ignored: a lane that cannot be read is an empty lane
      }
      return { name: lane.name, slots: lane.slots, holders: s.holders, waiters: s.waiters };
    });
    const lockRoot = evidenceLockRoot();
    let lock = null;
    try {
      if (lockRoot) lock = V.snapshot({ root: lockRoot, slots: 1, agingMin: setup.agingMin, now });
    } catch {
      lock = null; // error-ignored: no lock part
    }
    return { enabled: true, lanes, lock };
  } catch (e) {
    try {
      onError?.(e);
    } catch {
      // error-ignored: a reporter that throws changes nothing
    }
    return { enabled: false, lanes: [], lock: null, error: String(e?.message ?? e) };
  }
}

/** The largest stdout runOutput reads (a receive prints a few KB; more is read as "not read", fail closed). */
const OUTPUT_MAX = 1024 * 1024;

/**
 * AUTONOMY-FINISH-1: a finished run's stdout and the sizes of its output files, for the pulse that lifts an automatic
 * receive's reviewer lines: { text, out, err }. text is null when the file cannot be read or is over OUTPUT_MAX.
 */
function runOutput(dataFolder, id) {
  const folder = require('./waitMode.js').runsFolder(dataFolder);
  const size = (p) => {
    try {
      return fs.statSync(p).size;
    } catch {
      return 0;
    }
  };
  const out = size(path.join(folder, `${id}.out`));
  const err = size(path.join(folder, `${id}.err`));
  let text = null;
  try {
    if (out <= OUTPUT_MAX) text = fs.readFileSync(path.join(folder, `${id}.out`), 'utf8');
  } catch {
    text = null; // error-ignored: not read, so nothing is lifted (the RUN line stays)
  }
  // Read already (`receive --wait`, or the orchestrator's own receive attached to the run): its shown offsets cover both.
  let read = false;
  try {
    const shown = JSON.parse(fs.readFileSync(path.join(folder, `${id}.shown.json`), 'utf8'));
    read = Number(shown?.out) >= out && Number(shown?.err) >= err;
  } catch {
    read = false; // error-ignored: never shown
  }
  return { text, out, err, read };
}

/**
 * AUTONOMY-FINISH-1: marks a run's output read up to `out` and `err` bytes (<id>.shown.json, the offsets
 * `receive --wait` keeps; an offset already further is kept). Called only after the pulse printed what it lifted.
 * Never throws: a lost write means the RUN line once more.
 */
function markShown(dataFolder, id, { out = 0, err = 0 } = {}) {
  try {
    const file = path.join(require('./waitMode.js').runsFolder(dataFolder), `${id}.shown.json`);
    let before = {};
    try {
      before = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
    } catch {
      before = {}; // error-ignored: never shown before
    }
    const value = { out: Math.max(Number(out) || 0, Number(before.out) || 0), err: Math.max(Number(err) || 0, Number(before.err) || 0) };
    require('./store/fileBackend.js').writeText(file, JSON.stringify(value), { mkdir: false });
    return true;
  } catch {
    return false; // error-ignored: the next pulse says the RUN line once more
  }
}

/**
 * CDX-WAKE-1: the finish files (lib/clientRunner.js runFiles) of running attempts whose runner the queue has no launch of,
 * such as one the orchestrator ran by hand. lib/clientRunner.js builderRuns has the launched ones. Such a file says the run
 * has ended, so the waiter looks at once instead of at its next check. A report alone does not: an agent can still be at work
 * after it wrote one.
 */
function handRunEnds(queue) {
  const { runFiles } = require('./clientRunner.js');
  const out = [];
  for (const t of queue?.tasks ?? [])
    for (const x of t?.attempts ?? []) {
      if (x?.state !== 'running' || x.launched?.heartbeat_file) continue;
      const file = runFiles(x.artifacts?.report, x.id)?.finish;
      if (file && fs.existsSync(file)) out.push(file);
    }
  return out;
}

/**
 * EVLOCK-FAIR-1: the project's evidence-lock root (lib/gateEvidence.js lockRoot of the store in the data folder), the
 * one gates.mjs waits for; null when the data folder cannot be found.
 */
function evidenceLockRoot() {
  try {
    const GE = require('./gateEvidence.js');
    return GE.lockRoot(GE.storeFile(require('./queueConfig.js').dataFolder()));
  } catch {
    return null; // error-ignored: no data folder, no lock to show
  }
}

module.exports = { SAID_FILE, readSaid, writeSaid, finishedRuns, runItems, runFacts, gateSnapshot, evidenceLockRoot, runList, gateLanes, OUTPUT_MAX, runOutput, markShown, handRunEnds };
