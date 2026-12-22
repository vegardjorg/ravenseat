// =============================================================
// scripts/orchestrator/lib/gateBudget.js: the dynamic time budget of a quick gate command, from the size of its pick and
// the measured history in the test run log (GT-1).
//
// WHY: one fixed budget (baseGate.timeoutSec, 900 s) fits a targeted run (p90 about 480 s) but not a pick of most of
// the suite, and never a full-suite fallback (p90 about 68 min): such a run was stopped by time with no failed test,
// then read as red (FR-26, FR-30, FR-31). The budget now follows what the command will run.
//
// HOW: `node scripts/test-changed.mjs --gate` prints its pick before the tests start (only lines with exactly the
// `test:changed: ` prefix count, GT-1b):
// `test:changed: <n> of <total> test files (...)` or `test:changed: FULL: <why> (...)`. gates.mjs reads the first such
// line (pickFromLine) and sets the command's budget (budgetFor):
//   - a pick of n files: n x the p90 seconds per picked file of the targeted runs in the last 14 days of
//     <dataFolder>/gate-budget-runs.jsonl, the rows gates.mjs measured itself (BUDGET_LOG, ownRow, ownRows; never
//     test-runs.jsonl, which the gated command writes) (default 77 s with fewer than 10 rows) x a load factor (1.5 on a
//     busy machine, else 1);
//   - the full suite: the p90 of the full runs x 1.25 (default 75 min with fewer than 5 rows), said before it starts;
// both clamped between the run's own budget (the floor: baseGate.timeoutSec, --timeout-sec or gates.timeoutSec) and
// gates.budgetCeilingSec (default 5400). One line says the budget and why. A budget only grows: never under the floor.
// It applies (applies) when gates.dynamicBudget is on (default), the run has a budget, the budget is not the owner's
// fixed gates.timeoutSec, and the caller either passed no --timeout-sec or passed --dynamic-budget too (its own cap on
// the child then has to allow the ceiling: capSec).
//
// Pure: no file or process access; gates.mjs reads the log and the load.
// Used by: gates.mjs. Tested in: lib/__tests__/gateBudget.test.ts.
// =============================================================

const DEFAULTS = Object.freeze({
  perFileSec: 77,
  fullSec: 75 * 60,
  ceilingSec: 5400,
  floorSec: 900,
  days: 14,
  minRows: 10,
  minFullRows: 5,
  fullFactor: 1.25,
  busyFactor: 1.5,
});

/** The rows of a test-runs.jsonl text; lines that are not JSON objects are skipped. */
function parseRuns(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === 'object' && !Array.isArray(r)) rows.push(r);
    } catch {
      // error-ignored: a broken line is one row less, never a failed gate
    }
  }
  return rows;
}

/** The 90th percentile by nearest rank, or null for an empty list. */
function p90(values) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)];
}

const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;

/**
 * What the history says: { perFile: { sec, n, measured }, full: { sec, n, measured } } from the rows of the last `days`
 * days. perFile: p90 of run_s / picked over targeted runs (mode some, not --list). full: p90 of run_s over full runs (not
 * --list) x fullFactor. Too few rows: the default, with measured false.
 */
function history(rows, { now = Date.now(), days = DEFAULTS.days, minRows = DEFAULTS.minRows, minFullRows = DEFAULTS.minFullRows } = {}) {
  const since = now - days * 86_400_000;
  const recent = (rows ?? []).filter((r) => {
    const t = Date.parse(r?.time);
    return Number.isFinite(t) && t >= since && t <= now + 60_000 && !r.list && positive(r.run_s);
  });
  const perFiles = recent.filter((r) => r.mode === 'some' && positive(r.picked)).map((r) => Number(r.run_s) / Number(r.picked));
  const fulls = recent.filter((r) => r.mode === 'full').map((r) => Number(r.run_s));
  const pf = perFiles.length >= minRows ? p90(perFiles) : null;
  const fl = fulls.length >= minFullRows ? p90(fulls) : null;
  return {
    perFile: pf != null ? { sec: round1(pf), n: perFiles.length, measured: true } : { sec: DEFAULTS.perFileSec, n: perFiles.length, measured: false },
    full:
      fl != null
        ? { sec: Math.round(fl * DEFAULTS.fullFactor), n: fulls.length, measured: true, p90: round1(fl) }
        : { sec: DEFAULTS.fullSec, n: fulls.length, measured: false },
  };
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The pick lines scripts/test-changed.mjs prints, and only those: the exact `test:changed: ` prefix (GT-1b, review L1).
 * Any other `name:` prefix (a test's own output, `vitest: FULL ...`) is no pick, so it cannot raise a budget.
 * `test:changed: FULL: <why> (<n> s)`.
 */
const FULL_LINE = /^test:changed:[ \t]+FULL:[ \t]*(.*)$/;
/** `test:changed: <n> of <total> test files ...`. */
const PICK_LINE = /^test:changed:[ \t]+(\d+) of (\d+) test files\b/;

/** The pick a line announces: { full: true, reason } or { full: false, picked, total }, or null. */
function pickFromLine(line) {
  const l = String(line ?? '').trim();
  const f = FULL_LINE.exec(l);
  if (f) return { full: true, reason: f[1].replace(/\s*\(\d+(?:\.\d+)? s\)\s*$/, '').trim() || 'the whole suite' };
  const p = PICK_LINE.exec(l);
  if (p) return { full: false, picked: Number(p[1]), total: Number(p[2]) };
  return null;
}

/** The load factor: busyFactor when free memory is under 20 % or the CPU at 70 % or more (as test-load.mjs), else 1. */
function loadFactor(load) {
  const free = Number(load?.freeMemoryPct);
  const cpu = Number(load?.cpuPct);
  const busy = (load?.freeMemoryPct != null && Number.isFinite(free) && free < 20) || (load?.cpuPct != null && Number.isFinite(cpu) && cpu >= 70);
  return busy ? DEFAULTS.busyFactor : 1;
}

/**
 * The budget of a gate run without --timeout-sec outside the main checkout, and the setting it comes from:
 * gates.timeoutSec, else baseGate.timeoutSec (0: no budget). gates.mjs runs with it, and a batch plans with it
 * (lib/batchMerge.js gateLimit), so the two cannot differ.
 */
function ownBudgetOf(config) {
  const own = config?.gates?.timeoutSec;
  return { sec: Number(own ?? config?.baseGate?.timeoutSec) || 0, source: own != null ? 'gates.timeoutSec' : 'baseGate.timeoutSec' };
}

/** The settings: { dynamic, ceilingSec } from the config (gates.dynamicBudget, gates.budgetCeilingSec). */
function setupFrom(config) {
  const g = config?.gates ?? {};
  return { dynamic: g.dynamicBudget !== false, ceilingSec: positive(g.budgetCeilingSec) ? Number(g.budgetCeilingSec) : DEFAULTS.ceilingSec };
}

/**
 * Whether the dynamic budget applies to a run: on, a budget at all (floorSec > 0), not the owner's fixed
 * gates.timeoutSec, and either no --timeout-sec or --dynamic-budget beside it.
 */
function applies({ setup, floorSec, source, timeoutOption, dynamicFlag }) {
  if (!setup?.dynamic || !positive(floorSec)) return false;
  if (source === 'gates.timeoutSec') return false;
  return timeoutOption == null || dynamicFlag === true;
}

/** The longest budget a run can get (seconds): the ceiling, never under the floor. A caller sizes its cap with it. */
function capSec(config, floorSec) {
  const s = setupFrom(config);
  const floor = Math.max(0, Number(floorSec) || 0);
  return s.dynamic ? Math.max(floor, s.ceilingSec) : floor;
}

const minutes = (sec) => (sec < 120 ? `${sec} s` : `${Math.round(sec / 60)} min`);

/**
 * The budget of one command (seconds) and why: { sec, raw, full, clamped, why }. `floorSec` is the run's own budget,
 * `ceilingSec` the ceiling (raised to the floor when under it), `factor` the load factor.
 */
function budgetFor({ pick, hist, floorSec, ceilingSec = DEFAULTS.ceilingSec, factor = 1 }) {
  const floor = Math.max(1, Number(floorSec) || DEFAULTS.floorSec);
  const ceiling = Math.max(floor, Number(ceilingSec) || DEFAULTS.ceilingSec);
  const h = hist ?? history([]);
  let raw;
  let basis;
  if (pick.full) {
    raw = h.full.sec;
    basis = h.full.measured
      ? `the full-suite budget: p90 ${minutes(Math.round(h.full.p90))} of ${h.full.n} full runs x ${DEFAULTS.fullFactor}`
      : `the full-suite budget: default ${minutes(DEFAULTS.fullSec)} (${h.full.n} full runs measured, fewer than ${DEFAULTS.minFullRows})`;
  } else {
    raw = Math.round(pick.picked * h.perFile.sec * factor);
    const per = h.perFile.measured
      ? `${h.perFile.sec} s per file (p90 of ${h.perFile.n} targeted runs)`
      : `${h.perFile.sec} s per file (default: ${h.perFile.n} targeted runs, fewer than ${DEFAULTS.minRows})`;
    basis = `${pick.picked} of ${pick.total} files x ${per}${factor !== 1 ? ` x load ${factor}` : ''} = ${raw} s`;
  }
  const sec = Math.min(ceiling, Math.max(floor, Math.round(raw)));
  const clamped = sec === floor && raw < floor ? 'floor' : sec === ceiling && raw > ceiling ? 'ceiling' : null;
  const bound = clamped === 'floor' ? `; the floor ${floor} s` : clamped === 'ceiling' ? `; capped at gates.budgetCeilingSec ${ceiling} s` : '';
  const why = `${basis}${bound}`;
  return { sec, raw: Math.round(raw), full: !!pick.full, clamped, why };
}

/** The one line gates.mjs prints when a command's pick is known, before its tests run. */
function budgetLine(b, pick) {
  if (b.full)
    return `GATE BUDGET: the pick is the full suite (${pick.reason}), so this command gets ${b.sec} s (${minutes(b.sec)}): ${b.why}.`;
  return `GATE BUDGET: ${b.sec} s (${minutes(b.sec)}) for this command: ${b.why}.`;
}

/**
 * The age ceiling (seconds) an evidence lock holder declares for a granted budget (LH-T2c, GT-1b review L3): the first
 * run and the two reruns, each with that budget, plus 10 minutes; 0 for a run without a budget (never taken by age).
 * From the budget granted so far, never the ceiling a pick could reach: a pick raises it (gates.mjs raiseLease).
 */
function leaseCeilingSec(grantedSec) {
  const s = Number(grantedSec);
  return Number.isFinite(s) && s > 0 ? Math.round(3 * s + 600) : 0;
}

/**
 * The holder text with a raised ceilingSec, or null when nothing changes or the text is not this holder's: `mine` is the
 * holder as acquired ({ pid, started }); the ceiling only grows. Pure: gates.mjs reads and writes the file.
 */
function raisedHolderText(text, mine, ceilingSec) {
  let h;
  try {
    h = JSON.parse(String(text ?? ''));
  } catch {
    return null;
  }
  if (!h || typeof h !== 'object' || h.pid !== mine?.pid || h.started !== mine?.started) return null;
  const now = Number(h.ceilingSec);
  const next = Math.round(Number(ceilingSec));
  if (!(next > 0) || h.ceilingSec == null || now === 0 || now >= next) return null;
  return `${JSON.stringify({ ...h, ceilingSec: next })}\n`;
}

/**
 * GT-1b (review L2): the budget history file in the data folder. Only gates.mjs writes it (never a gate command: the
 * command is never told where it is), one row per command that announced its pick and ran to its end.
 */
const BUDGET_LOG = 'gate-budget-runs.jsonl';
const OWN_SOURCE = 'gates.mjs';

/** The row gates.mjs appends: the shape history() reads (time, mode, picked, run_s), marked as its own. */
function ownRow({ pick, runSec, now = Date.now() }) {
  const row = { time: new Date(now).toISOString(), source: OWN_SOURCE, mode: pick?.full ? 'full' : 'some', run_s: round1(Math.max(0, Number(runSec) || 0)) };
  if (!pick?.full) Object.assign(row, { picked: Number(pick?.picked) || 0, total: Number(pick?.total) || 0 });
  return row;
}

/** Only the rows gates.mjs wrote itself (source gates.mjs); a test run log row or a hand-written line without it is no row. */
function ownRows(rows) {
  return (rows ?? []).filter((r) => r?.source === OWN_SOURCE);
}

/**
 * BATCH-S5 fix round 2 (review M1): the budget history is a trusted input (forged rows would raise a track's budget to
 * the ceiling and, through raiseLease, hold the evidence slot for hours), so a queue agent may not touch it. The hooks
 * call these two under the same conditions as the state file rules (hook-write-guard.mjs decideWrite, hook-push-guard.mjs
 * decideShell). The shell rule is name based, like the code index's: any line that names the file, reads too.
 */
const BUDGET_WORD = BUDGET_LOG.replace(/\.jsonl$/, '');
const BUDGET_DENIAL = `the gate budget history (${BUDGET_LOG}) is written only by gates.mjs (ravenseat gates); a queue agent may not touch it`;

/** The denial for a queue agent's shell line that names the budget history, or null (read as gateEvidence.js shellForms). */
function budgetLogShellReason(command) {
  const t = String(command ?? '').toLowerCase().replace(/["'`]/g, '');
  return [t.replace(/\\/g, ''), t.replace(/\\/g, '/')].some((f) => f.includes(BUDGET_WORD)) ? BUDGET_DENIAL : null;
}

/** The denial for a queue agent's file tool write to the budget history (or a temp file of it) in the data folder, or null. */
function budgetLogWriteReason({ filePath, folder, platform = process.platform }) {
  if (!filePath || !folder) return null;
  const path = require('node:path');
  const PK = require('./pathKey.js');
  const dataKey = PK.key(folder, { platform });
  const re = new RegExp(`^${BUDGET_WORD}\\.jsonl(?:\\..*)?$`, 'i');
  for (const k of PK.keys(filePath, { platform }))
    if (path.posix.dirname(k) === dataKey && re.test(path.posix.basename(k))) return `Write guard: ${BUDGET_DENIAL}.`;
  return null;
}

module.exports = {
  DEFAULTS,
  BUDGET_LOG,
  budgetLogShellReason,
  budgetLogWriteReason,
  parseRuns,
  p90,
  history,
  pickFromLine,
  loadFactor,
  ownBudgetOf,
  setupFrom,
  applies,
  capSec,
  budgetFor,
  budgetLine,
  leaseCeilingSec,
  raisedHolderText,
  ownRow,
  ownRows,
};
