// =============================================================
// autonomyLog.js: the decision log of the automatic steps (AUTONOMY-LOG-1, owner 16.12).
//
// Why: an automatic step that acted printed one pulse line and kept a key in auto-transitions.json (the last 50, see
// lib/autonomy.js KEEP); a step that declined (kind 'skip', a reason from the *Doubt functions) printed nothing, and
// the pulse output lived only in the orchestrator's session log. Nobody could see quickly why a step did or did not act.
//
// The log: <dataFolder>/auto-transitions.log.jsonl, one JSON line per decision of every automatic step (receive, defer,
// wire, fix, hold, unblock), act, noop and skip alike:
//   { schema, time, session, mode, step, task, head, kind, reason?, run?, outcome? }
// Append-only. Before an append that would pass MAX_BYTES the file is renamed to .1 (the one older file kept), so the
// newest lines always stay. A decline (skip, noop, wait, hold, unproven) is written once per (step, task, head, kind,
// reason): the same decline on the next pulse is the same fact, so it adds no line and prints nothing. An act is always
// written. Writing never stops a pulse: recordDecisions catches every error and gives one line back.
//
// AUTONOMY-FINISH-1: an automatic receive's end is a row too (kind completed, failed or lost, once per entry), and
// `ravenseat autonomy` counts per step: eligible, automatically started, automatically completed, manual before
// automatic, skipped by reason and failed (usageCounters).
//
// The pulse prints `AUTO SKIP <id> (<step>): <reason>` for a new skip only (once per task, head, step and reason).
//
// Read by cli/autonomy.mjs (`ravenseat autonomy`). Written by cli/pulseCheck.mjs (the executors note their decisions).
// Tested in tests/orchestrator/lib/__tests__/autonomyLog.test.ts.
// =============================================================
'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');

const LOG_FILE = 'auto-transitions.log.jsonl';
const LOG_SCHEMA = 'ravenseat.autonomy-log.v1';
/** The size at which the log is rotated to .1 (the older file is replaced). */
const MAX_BYTES = 2 * 1024 * 1024;
/** The kinds that decline or repeat a fact: written once per key, never on every pulse. */
const DECLINES = new Set(['skip', 'noop', 'wait', 'hold', 'unproven']);

const logFile = (folder) => path.join(folder, LOG_FILE);

const oneLine = (v, max = 300) => (v == null ? null : String(v).split(/\r?\n/)[0].slice(0, max));

/** The log row for one decision. Pure. */
function buildRow(d, { now = Date.now(), session = null, mode = null } = {}) {
  const row = {
    schema: LOG_SCHEMA,
    time: new Date(now).toISOString(),
    session: session ?? null,
    mode: mode ?? null,
    step: String(d?.step ?? 'unknown'),
    task: String(d?.task ?? ''),
    head: d?.head ? String(d.head).toLowerCase() : null,
    kind: String(d?.kind ?? 'unknown'),
  };
  if (d?.reason != null) row.reason = oneLine(d.reason);
  if (d?.run != null) row.run = String(d.run);
  if (d?.outcome != null) row.outcome = oneLine(d.outcome);
  return row;
}

/** The once-key of a decline (step, task, head, kind, reason). Pure. */
function declineKey(r) {
  return [r?.step ?? '', r?.task ?? '', r?.head ?? '', r?.kind ?? '', r?.reason ?? ''].join('|');
}

/** The rows of a JSON lines text; a torn or foreign line is skipped. Pure. */
function parseRows(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (j && typeof j === 'object' && j.schema === LOG_SCHEMA) out.push(j);
    } catch {
      // error-ignored: a torn line (a write cut off) is left out
    }
  }
  return out;
}

/** Every row in the log, oldest first (.1, then the current file). Missing files give []. Throws on other read errors. */
function readRows(folder, { io = nodeFs } = {}) {
  const read = (f) => {
    try {
      return io.readFileSync(f, 'utf8');
    } catch (e) {
      if (e?.code === 'ENOENT') return '';
      throw e;
    }
  };
  const file = logFile(folder);
  return [...parseRows(read(`${file}.1`)), ...parseRows(read(file))];
}

/** Tail window (bytes) scanned by recordDecisions for decline deduplication so pulses never re-parse megabytes. */
const TAIL_SCAN_BYTES = 128 * 1024;

/** Reads at most the last `maxBytes` of one file, dropping any partial leading line when truncated. */
function tailFileRows(file, maxBytes, io) {
  if (maxBytes <= 0) return [];
  let st = null;
  try {
    st = io.statSync(file);
  } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw e;
  }
  if (!st || st.size <= 0) return [];
  if (st.size <= maxBytes) return parseRows(io.readFileSync(file, 'utf8'));
  let fd = null;
  try {
    const start = st.size - maxBytes;
    const buf = Buffer.allocUnsafe(maxBytes);
    fd = io.openSync(file, 'r');
    let got = 0;
    while (got < maxBytes) {
      const n = io.readSync(fd, buf, got, maxBytes - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    const raw = buf.subarray(0, got).toString('utf8');
    const nl = raw.indexOf('\n');
    return parseRows(nl >= 0 ? raw.slice(nl + 1) : raw);
  } finally {
    if (fd !== null && typeof io.closeSync === 'function') {
      try {
        io.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Reads only the last `maxBytes` across `.1` and the active log file (falling back to readRows when io lacks openSync),
 * so pulses right after rotation never re-parse a full 2 MB `.1` archive.
 */
function readTailRows(folder, { maxBytes = TAIL_SCAN_BYTES, io = nodeFs } = {}) {
  if (typeof io.openSync !== 'function' || typeof io.readSync !== 'function') {
    return readRows(folder, { io });
  }
  const file = logFile(folder);
  let curSize = 0;
  try {
    curSize = io.statSync(file).size;
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  if (curSize >= maxBytes) return tailFileRows(file, maxBytes, io);
  const prevBudget = maxBytes - curSize;
  const prevRows = tailFileRows(`${file}.1`, prevBudget, io);
  const curRows = curSize > 0 ? tailFileRows(file, curSize, io) : [];
  return [...prevRows, ...curRows];
}

/** Appends rows, rotating first when the file would pass maxBytes. Throws on a write error (recordDecisions catches). */
function appendRows(folder, rows, { io = nodeFs, maxBytes = MAX_BYTES } = {}) {
  if (!rows.length) return;
  const text = rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  io.mkdirSync(folder, { recursive: true });
  const file = logFile(folder);
  let size = 0;
  try {
    size = io.statSync(file).size;
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  if (size > 0 && size + Buffer.byteLength(text) > maxBytes) require('./stateFile.js').renameWithRetry(file, `${file}.1`, { fs: io });
  io.appendFileSync(file, text);
}

/** The pulse line for a new skip. Pure. */
function skipLine(r) {
  return `AUTO SKIP ${r.task} (${r.step}): ${r.reason ?? 'no reason given'}`;
}

/**
 * Writes this pulse's decisions and returns the lines to print: one AUTO SKIP line per new skip, and one line when the
 * log could not be read or written. A decline already in the log (same key) is neither written nor printed. Never
 * throws: the pulse step that made the decisions has acted (or not) already, and goes on either way.
 * @param {string} folder the data folder
 * @param {object[]} decisions { step, task, head, kind, reason?, run?, outcome? }
 * @returns {{ lines: string[], written: object[], error: string|null }}
 */
function recordDecisions(folder, decisions, { now = Date.now(), session = null, mode = null, io = nodeFs, maxBytes = MAX_BYTES } = {}) {
  const lines = [];
  const written = [];
  let error = null;
  try {
    const list = Array.isArray(decisions) ? decisions : [];
    if (!list.length) return { lines, written, error };
    let seen = new Set();
    const keysOf = (rows) => new Set(rows.filter((r) => DECLINES.has(r.kind)).map(declineKey));
    try {
      seen = keysOf(readTailRows(folder, { io }));
      // A decline the tail does not hold is new or older than the tail: only then is the whole log read.
      if ([...keysOf(list.map((d) => buildRow(d)))].some((k) => !seen.has(k))) seen = keysOf(readRows(folder, { io }));
    } catch (e) {
      // The log cannot be read: write anyway (an extra line beats a lost one), print the skips this pulse.
      error = oneLine(e?.message ?? e);
    }
    for (const d of list) {
      const row = buildRow(d, { now, session, mode });
      if (DECLINES.has(row.kind)) {
        const k = declineKey(row);
        if (seen.has(k)) continue;
        seen.add(k);
      }
      written.push(row);
      if (row.kind === 'skip') lines.push(skipLine(row));
    }
    try {
      appendRows(folder, written, { io, maxBytes });
    } catch (e) {
      error = oneLine(e?.message ?? e);
    }
  } catch (e) {
    error = oneLine(e?.message ?? e); // error-ignored beyond this line: the log never stops a pulse
  }
  if (error) lines.push(`(autonomy log: ${LOG_FILE} not read or written (${error}); the pulse goes on)`);
  return { lines, written, error };
}

/** --since: `<n>m|h|d` before now, or an ISO time. Returns ms, or null when it does not read. Pure. */
function parseSince(text, now = Date.now()) {
  const s = String(text ?? '').trim();
  const m = /^(\d+)\s*([mhd])$/i.exec(s);
  if (m) return now - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2].toLowerCase()];
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** The rows the command shows: filtered by task, time and skips-only, newest first. Pure. */
function selectRows(rows, { task = null, since = null, skips = false } = {}) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => (task == null || r.task === task) && (!skips || r.kind === 'skip'))
    .filter((r) => {
      if (since == null) return true;
      const t = Date.parse(r.time);
      return Number.isFinite(t) && t >= since; // a row without a readable time is outside any window
    })
    .map((r, i) => ({ r, i }))
    .sort((p, q) => Date.parse(q.r.time) - Date.parse(p.r.time) || q.i - p.i)
    .map((x) => x.r);
}

/** One display line for a row. Pure. */
function formatRow(r) {
  const head = r.head ? ` @${String(r.head).slice(0, 12)}` : '';
  const what = r.reason ?? [r.run ? `run ${r.run}` : null, r.outcome].filter(Boolean).join(', ');
  return `${r.time} ${r.step} ${String(r.kind).toUpperCase()} ${r.task || '-'}${head}${what ? `: ${what}` : ''}${r.session ? ` [${r.session}]` : ''}`;
}

/** The kinds that end an automatic attempt (AUTONOMY-FINISH-1: an auto-receive run's final state). */
const ENDS = new Set(['completed', 'failed', 'lost']);

/** A skip reason with its shas and numbers taken out, so the same reason on other tasks counts as one. Pure. */
function reasonClass(reason) {
  return String(reason ?? 'no reason given')
    .replace(/\b[0-9a-f]{7,64}\b/g, '<sha>')
    .replace(/\b\d+\b/g, '<n>');
}

/**
 * AUTONOMY-FINISH-1: the usage counters per step, from the log rows (one task and head counted once):
 *   eligible           passed every check: acted on, a NOOP on a handled key, or skipped only because a receive already
 *                      ran or was claimed for it, or one per pulse had started
 *   started            an act (the step's own kind) that did not fail at the start
 *   completed          an ended run (kind completed), or an act whose outcome is done (defer) or sent (fix)
 *   manualFirst        skipped because a receive was already running or claimed, with no act of its own on that head
 *   failed             an act that failed at the start, or an ended run that failed or was lost
 *   skipped            { <reason class>: n } per declined task and head
 * Pure. Rows without a step or task are left out.
 */
function usageCounters(rows) {
  const AU = require('./autonomy.js');
  const eligibleSkip = new Set([AU.RECEIVE_CLAIMED, AU.ONE_PER_PULSE]);
  const steps = {};
  const at = (r) => `${r.task}|${r.head ?? ''}`;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r?.step || !r.task) continue;
    const s = (steps[r.step] ??= { eligible: new Set(), started: 0, completed: 0, manual: new Set(), acted: new Set(), failed: 0, skipped: {} });
    const outcome = String(r.outcome ?? '');
    if (r.kind === 'skip') {
      if (eligibleSkip.has(r.reason)) s.eligible.add(at(r));
      if (r.reason === AU.RECEIVE_CLAIMED) s.manual.add(at(r));
      const c = reasonClass(r.reason);
      s.skipped[c] = (s.skipped[c] ?? 0) + 1;
    } else if (r.kind === 'noop') s.eligible.add(at(r));
    else if (ENDS.has(r.kind)) {
      if (r.kind === 'completed') s.completed += 1;
      else s.failed += 1;
    } else if (!DECLINES.has(r.kind)) {
      s.eligible.add(at(r));
      s.acted.add(at(r));
      if (/^failed/.test(outcome)) s.failed += 1;
      else {
        s.started += 1;
        if (/^(done|round 1 sent)/.test(outcome)) s.completed += 1;
      }
    }
  }
  const out = {};
  for (const [step, s] of Object.entries(steps))
    out[step] = {
      eligible: s.eligible.size,
      started: s.started,
      completed: s.completed,
      manualFirst: [...s.manual].filter((k) => !s.acted.has(k)).length,
      failed: s.failed,
      skipped: s.skipped,
    };
  return out;
}

/** The text lines of the counters (usageCounters). Pure. */
function counterLines(counters) {
  const out = [];
  for (const [step, c] of Object.entries(counters ?? {})) {
    out.push(
      `Usage ${step}: eligible ${c.eligible}, automatically started ${c.started}, automatically completed ${c.completed}, manual before automatic ${c.manualFirst}, failed ${c.failed}`,
    );
    const why = Object.entries(c.skipped ?? {}).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1));
    for (const [reason, n] of why) out.push(`Usage ${step} skipped ${n}: ${reason}`);
  }
  return out;
}

const USE = 'Use: ravenseat autonomy [--task <id>] [--since <30m|2h|1d|ISO>] [--skips] [--json] [--max <n>]';

/** The arguments of `ravenseat autonomy` (after the command word), or { error }. Pure. */
function parseAutonomyArgs(args, now = Date.now()) {
  const out = { task: null, since: null, skips: false, json: false, max: 50 };
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i += 1) {
    const x = list[i];
    if (x === '--skips') out.skips = true;
    else if (x === '--json') out.json = true;
    else if (x === '--task' || x === '--since' || x === '--max') {
      const v = list[i + 1];
      if (v == null || v.startsWith('--')) return { error: `${x} needs a value` };
      i += 1;
      if (x === '--task') out.task = v;
      else if (x === '--since') {
        out.since = parseSince(v, now);
        if (out.since == null) return { error: '--since is 30m, 2h, 1d or an ISO time (2026-12-16T08:00)' };
      } else {
        if (!/^\d+$/.test(v)) return { error: '--max is a whole number (0 = all)' };
        out.max = Number(v) || Infinity;
      }
    } else return { error: x.startsWith('-') ? `unknown flag ${x}` : `unexpected argument "${x}"` };
  }
  return out;
}

/**
 * The report of `ravenseat autonomy`: { text } or { json } from what the CLI read. Pure.
 * @param {{ rows: object[], mode: string, state: { file: string, parses: boolean, entries: number|null }, lock: object|null, opts: object, logError?: string|null }} facts
 */
function autonomyReport({ rows = [], mode = 'off', state = {}, lock = null, opts = {}, logError = null } = {}) {
  const all = selectRows(rows, opts);
  const shown = Number.isFinite(opts.max) ? all.slice(0, opts.max) : all;
  // AUTONOMY-FINISH-1: the counters read the same task and time window, never only the skips.
  const counters = usageCounters(selectRows(rows, { ...opts, skips: false }));
  if (opts.json) {
    return { json: { mode, state, lock, log_error: logError, total: all.length, counters, decisions: shown } };
  }
  const out = [`autonomy.transitions ${mode}`];
  out.push(
    state.parses === false
      ? `State: ${state.file ?? 'auto-transitions.json'} does NOT parse: every automatic step stops (fail closed) until it is fixed or removed.`
      : `State: ${state.file ?? 'auto-transitions.json'} parses (${state.entries ?? 0} entries).`,
  );
  out.push(lock ? `Lock: held by pid ${lock.pid ?? '?'} since ${lock.at ?? '?'}${lock.stale ? ' (stale: the next pulse takes it over)' : ''}.` : 'Lock: free.');
  if (logError) out.push(`Log: ${LOG_FILE} could not be read (${logError}).`);
  const usage = counterLines(counters);
  out.push(...usage);
  const what = [opts.task ? `task ${opts.task}` : null, opts.skips ? 'skips only' : null].filter(Boolean).join(', ');
  out.push(`Decisions${what ? ` (${what})` : ''}: ${all.length}${shown.length < all.length ? `, newest ${shown.length} shown (--max 0 shows all)` : ''}.`);
  for (const r of shown) out.push(`  ${formatRow(r)}`);
  return { text: out.join('\n') };
}

module.exports = {
  USE,
  parseAutonomyArgs,
  autonomyReport,
  LOG_FILE,
  LOG_SCHEMA,
  MAX_BYTES,
  DECLINES,
  logFile,
  buildRow,
  declineKey,
  parseRows,
  readRows,
  readTailRows,
  TAIL_SCAN_BYTES,
  appendRows,
  skipLine,
  recordDecisions,
  parseSince,
  selectRows,
  formatRow,
  ENDS,
  reasonClass,
  usageCounters,
  counterLines,
};
