// =============================================================
// timeLogRows.js: the measurement rows ravenseat appends to the time log (config().timeLog, the file hook-time.mjs writes;
// QUEUE_TIME_LOG overrides) besides the agents' start and done rows.
//
// Why: a benchmark (bench/ in this repo) needs to count gate runs and reruns per task and compactions per session and
// per track. The rows are built here, in pure functions with tests, so gates.mjs and the hooks only do the thin I/O:
//   gate run      { time, event: "gate", track, branch, kind, gates, failed, duration_s, ok, exit, attempt, timed_out? }
//                 One row per gates.mjs run (kind quick, full or precheck). `track` is the task id when it is known (the
//                 --track argument, or the branch <branchPrefix><id>), else null. `gates` are the commands (quick/full)
//                 or check names (precheck) that ran, `failed` the red or timed-out ones. `attempt` counts the runs of the
//                 same kind for the same track (or the same branch when the track is unknown): 1 is the first run, so
//                 attempt > 1 is a rerun. `timed_out: true` only when a check went over its time budget. `sha` (the
//                 HEAD commit when the run started) and `clean` (no uncommitted tracked changes then), when known.
//                 `evidence: true` for the orchestrator's own run (receive, merge, the main checkout), so the claim
//                 check at receive (lib/receiveClaims.js) can tell it from the track's runs.
//                 `wait_sec` (seconds in the gate queue, lib/gateQueue.js; only for a run that needed a slot; `duration_s`
//                 does not include it), `min_free_memory_pct` (the lowest free memory during the run, lib/gateLoad.js)
//                 and `start_free_memory_pct` (the free memory when the run started, the sampler's first sample).
//                 GATE-COUNT-1: `lock_wait_sec` (seconds waiting for the project's evidence lock, apart from `wait_sec`
//                 and `duration_s`; only for a run that took the lock) and `layers` (the ids of LAYER_IDS that acted on
//                 this run, in that order; an empty list is a run where none acted, a row without it predates the field),
//                 so the gate layer retirement (GATE-LAYERS-1, R1-R8) has counts. Recording only: no decision reads them.
//                 `durations` { <command>: seconds } per command, for the gate health view (lib/gateHealth.js).
//                 `errors` { <command>: excerpt } for the red commands only: a short, redacted first error line
//                 (lib/failureSignature.js), so the inspection queue (lib/inspection.js) can group repeated failures.
//                 MEASUREMENT ONLY: the time log is a file every agent appends to, so a gate row proves nothing. What
//                 ravenseat receive, ravenseat merge and the push check rely on is the gate evidence store (lib/gateEvidence.js).
//   gate layer    { time, event: "gateLayer", layer, source, track, sha?, reason? }   GATE-COUNT-2: a layer of LAYER_IDS
//                 that acted where no gates.mjs run happens (receive's deferral, merge's reuse, the push check's CI
//                 proof); counted next to the gate rows' `layers` by lib/gateHealth.js layerCounts. Measurement only:
//                 any agent can append to the time log, so a forged row can raise the acts counts in `gates --health`.
//                 No gate decision may ever read these rows (GATE-COUNT-2 security review L2); a decision reads the store.
//   compaction    { time, event: "compact", scope: "session", session_id, orchestrator }   a main session (SessionStart
//                 compact; orchestrator = the session is the bound orchestrator, contextGuard.afterCompactBound)
//                 { time, event: "compact", scope: "track", agent_id, agent_type, track, compactions }   one row per new
//                 compaction of a track agent (hook-track-context.mjs); `compactions` is the count after it (1, 2, ...)
//   killed agent  { time, wave, track, event: "done", killed: true, cumulative: true, agent_id, agent_type, ...the
//                 analysis }   a done row ravenseat writes itself (cli/tracks.mjs recordKilledAgents) for an agent that has a
//                 start row and no done row (stopped, crashed or killed without SubagentStop), from what its transcript
//                 holds, so its cost is counted. It is cumulative like the hook's rows: when a real done row arrives later,
//                 the readers take only the growth per agent_id (timeCost.usageEvents), so nothing is counted twice.
//
// Writing a row never changes what the caller does: appendRows swallows every error (fail open).
// Tested in lib/__tests__/timeLogRows.test.ts.
// =============================================================
'use strict';


/** Stable integer schema version on every row written to times.jsonl (SEAM-3, plugin/docs/events.md). */
const EVENT_SCHEMA_VERSION = 1;

/**
 * GATE-COUNT-1: the gate layers a gate row can name in `layers`, in the order the row and the health view keep. An id
 * outside this list is dropped, so a typo never becomes a layer of its own in the counts.
 */
const LAYER_IDS = Object.freeze(['fastLane', 'deferral', 'reuseTip', 'reuseReceive', 'flakyRerunFiles', 'quarantine', 'dynamicBudget', 'delta', 'ciProof']);

/** The gate kinds gates.mjs runs. */
const GATE_KINDS = new Set(['quick', 'full', 'precheck']);

/** The task id in a queue branch (<prefix><id>), or null for any other branch. */
function trackFromBranch(branch, prefix = 'queue/') {
  const b = String(branch ?? '');
  const p = String(prefix ?? '');
  if (!p || !b.startsWith(p) || b.length === p.length) return null;
  return b.slice(p.length);
}

/**
 * The attempt number for a new gate run: 1 + the earlier gate rows in the log text with the same kind and the same
 * track (or, when the track is unknown, the same branch). Lines that are not gate rows, or are broken, are skipped.
 * @param {string|null} text the time log's content (null = no log yet)
 * @param {{ kind: string, track?: string|null, branch?: string|null }} key
 */
function gateAttempt(text, { kind, track = null, branch = null }) {
  let n = 0;
  for (const line of String(text ?? '').split('\n')) {
    // Cheap filter first: the time log is mostly agent rows.
    if (!line.includes('"gate"')) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r?.event !== 'gate' || r.kind !== kind) continue;
    if (track != null ? r.track === track : r.track == null && r.branch === branch) n++;
  }
  return n + 1;
}

/**
 * One gate run row (see the header).
 * @param {{ time?: string, track?: string|null, branch?: string|null, kind: string, gates?: string[],
 *   failed?: string[], durationSec: number, exit: number, timedOut?: boolean, attempt?: number, sha?: string,
 *   clean?: boolean, tree?: string|null, setupHash?: string|null, toolchain?: string|null, waitSec?: number|null,
 *   minFreeMemoryPct?: number|null, flaky?: string[], flakyFiles?: string[], lockWaitSec?: number|null,
 *   layers?: string[] }} r
 */
function gateRow(r) {
  const row = {
    schema_v: EVENT_SCHEMA_VERSION,
    time: r.time ?? new Date().toISOString(),
    event: 'gate',
    track: r.track ?? null,
    branch: r.branch ?? null,
    kind: r.kind,
    gates: Array.isArray(r.gates) ? r.gates : [],
    failed: Array.isArray(r.failed) ? r.failed : [],
    duration_s: Math.round(Number(r.durationSec) * 10) / 10 || 0,
    ok: r.exit === 0,
    exit: r.exit,
    attempt: Number.isInteger(r.attempt) && r.attempt > 0 ? r.attempt : 1,
  };
  if (r.timedOut) row.timed_out = true;
  // A short, redacted excerpt per FAILED command (lib/failureSignature.js gateExcerpt), for the inspection queue
  // (lib/inspection.js). Only the red ones and at most 200 characters each, so the time log never holds whole outputs.
  if (r.errors && typeof r.errors === 'object' && row.failed.length) {
    const e = {};
    for (const cmd of row.failed) if (typeof r.errors[cmd] === 'string') e[cmd] = r.errors[cmd].slice(0, 200);
    if (Object.keys(e).length) row.errors = e;
  }
  // Commands that ran nothing on purpose in a track's own run (GT-1 item 4, gates.mjs NOT RUN): not in `gates`, so the
  // gate health view never counts them as a green run.
  if (Array.isArray(r.notRun) && r.notRun.length) row.not_run = [...r.notRun];
  // Red, then green on a rerun on the same commit (lib/trackFlaky.js).
  if (Array.isArray(r.flaky) && r.flaky.length) row.flaky = [...r.flaky];
  // rf1: the test files a full run's file rerun found flaky (lib/trackFlaky.js fileOutcome), apart from the commands.
  if (Array.isArray(r.flakyFiles) && r.flakyFiles.length) row.flaky_files = r.flakyFiles.slice(0, 200);
  // Seconds per command, so the gate health view (lib/gateHealth.js) can give each command its own p50/p95 and not
  // only the run's total. Left out when not measured (older rows, a caller that does not pass it).
  if (r.durations && typeof r.durations === 'object') {
    const d = {};
    for (const [k, v] of Object.entries(r.durations)) if (Number.isFinite(Number(v))) d[k] = Math.round(Number(v) * 10) / 10;
    if (Object.keys(d).length) row.durations = d;
  }
  // GL-1: the seconds of a flaky rerun (file or command) per command, kept apart from `durations` (the first run's), so
  // duration_s is accounted for (EX-S10 12.12: 4,042 s against 2,347 s in durations). Left out without a rerun.
  // In milliseconds' precision (the clock's): a file rerun of one small file can take under 0.05 s, and a tenth of a
  // second rounded a rerun that did run to 0 (CI 13.12, quickFailGate GL-1 on a fast runner).
  if (r.rerunDurations && typeof r.rerunDurations === 'object') {
    const d = {};
    for (const [k, v] of Object.entries(r.rerunDurations)) if (Number.isFinite(Number(v))) d[k] = Math.round(Number(v) * 1000) / 1000;
    if (Object.keys(d).length) row.rerun_durations = d;
  }
  // The commit the run checked and whether the tree had uncommitted tracked changes (for measurement: reruns per
  // commit). No decision reads them; the trusted copy is the gate evidence store (lib/gateEvidence.js).
  if (typeof r.sha === 'string' && r.sha) row.sha = r.sha;
  if (typeof r.clean === 'boolean') row.clean = r.clean;
  // GF-6 measurement (lib/gateReuse.js): git's tree id at the start of the run, the gate setup's hash (the evidence
  // entry's lib/gateEvidence.js setupHash) and the toolchain (lockfile and node version). With them a reuse rule can be
  // computed afterwards offline. No decision reads them; each is left out when it could not be read.
  if (typeof r.tree === 'string' && r.tree) row.tree = r.tree;
  if (typeof r.setupHash === 'string' && r.setupHash) row.setup_hash = r.setupHash;
  if (typeof r.toolchain === 'string' && r.toolchain) row.toolchain = r.toolchain;
  // The orchestrator's own run (--evidence from receive and merge, or the main checkout): the claim check at receive
  // (lib/receiveClaims.js) leaves it out, so receive's own gate run never stands behind the track's gates=OK.
  if (r.evidence === true) row.evidence = true;
  if (Number.isFinite(r.waitSec)) row.wait_sec = r.waitSec;
  // GATE-COUNT-1: the evidence lock wait apart from the slot wait (receive's GATE TIME line reads wait_sec as the slot's).
  if (Number.isFinite(r.lockWaitSec)) row.lock_wait_sec = r.lockWaitSec;
  if (Array.isArray(r.layers)) row.layers = LAYER_IDS.filter((id) => r.layers.includes(id));
  if (Number.isFinite(r.minFreeMemoryPct)) row.min_free_memory_pct = r.minFreeMemoryPct;
  if (Number.isFinite(r.startFreeMemoryPct)) row.start_free_memory_pct = r.startFreeMemoryPct;
  return row;
}

/**
 * GATE-COUNT-2: one row per act of a gate layer that happens where no gates.mjs run does, so the layer's count in
 * `ravenseat gates --health` (lib/gateHealth.js layerCounts) is not stuck at 0: receive's deferral of a wide or
 * over-budget quick gate (deferral), merge's reuse of receive's green run (reuseReceive) or of the tip's (reuseTip),
 * and the push check's CI proof (ciProof). Its own event (`gateLayer`, not a `gate` row), so no reader of gate runs
 * (attempts, reuse, the claim check, the per-command health) ever takes it for a run. Recording only. Null for a
 * layer outside LAYER_IDS (appendRows skips it).
 * @param {{ time?: string, layer: string, source: string, track?: string|null, sha?: string|null, reason?: string|null }} r
 */
function gateLayerRow(r) {
  if (!LAYER_IDS.includes(r?.layer)) return null;
  const row = {
    schema_v: EVENT_SCHEMA_VERSION,
    time: r.time ?? new Date().toISOString(),
    event: 'gateLayer',
    layer: r.layer,
    source: String(r.source ?? 'unknown'),
    track: r.track ?? null,
  };
  if (typeof r.sha === 'string' && r.sha) row.sha = r.sha;
  if (typeof r.reason === 'string' && r.reason) row.reason = r.reason.slice(0, 200);
  return row;
}

/** GATE-COUNT-2: appends one gateLayerRow to the time log `file`. Never throws (appendRows); false when nothing was written. */
function logLayer(file, r) {
  try {
    return appendRows(file, [gateLayerRow(r)]);
  } catch {
    return false; // error-ignored: the time log is for measurement only
  }
}

/** A main session's compaction row (SessionStart with source compact). */
function sessionCompactRow({ time, sessionId, orchestrator }) {
  return {
    schema_v: EVENT_SCHEMA_VERSION,
    time: time ?? new Date().toISOString(),
    event: 'compact',
    scope: 'session',
    session_id: sessionId ?? null,
    orchestrator: orchestrator === true,
  };
}

/**
 * The rows for a track agent's NEW compactions: one per compaction between `before` (the count already logged) and
 * `after` (the count now), so a hook call that sees two new compactions at once still gives two rows. Empty when the
 * count did not rise (or went down: a new transcript with the same name starts over).
 */
function trackCompactRows({ time, agentId, agentType, track = null, before, after }) {
  const from = Number.isInteger(before) && before >= 0 ? before : 0;
  const to = Number.isInteger(after) ? after : 0;
  const rows = [];
  for (let n = from + 1; n <= to; n++)
    rows.push({
      schema_v: EVENT_SCHEMA_VERSION,
      time: time ?? new Date().toISOString(),
      event: 'compact',
      scope: 'track',
      agent_id: agentId ?? null,
      agent_type: agentType ?? null,
      track,
      compactions: n,
    });
  return rows;
}

/** Appends rows as JSONL. Never throws: returns false when the log could not be written. */
function appendRows(file, rows) {
  try {
    const list = [].concat(rows ?? []).filter(Boolean);
    if (!file || !list.length) return false;
    // Through the rotation (lib/timeLogArchive.js, history.rotateTimeLog): the first write of a new month moves the old
    // file to its monthly archive before the rows are appended.
    require('./timeLogArchive.js').appendText(file, list.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return true;
  } catch {
    return false; // error-ignored: the time log is for measurement only
  }
}

// ---- Killed agents (transcript metrics): kept apart from the rows above to keep merges simple ----

/**
 * The agents with a start row and no done row: the earliest start row per agent_id, only starts at or after `from`
 * (an ISO time; null = all). A done row of any kind (hook or killed) for the agent leaves it out.
 * @param {object[]} rows the time log rows
 * @param {{ from?: string|null }} [option]
 * @returns {object[]} start rows
 */
function agentsWithoutDone(rows, { from = null } = {}) {
  const done = new Set();
  const start = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id) continue;
    if (r.event === 'done') done.add(r.agent_id);
    else if (r.event === 'start') {
      const earlier = start.get(r.agent_id);
      if (!earlier || Date.parse(r.time) < Date.parse(earlier.time)) start.set(r.agent_id, r);
    }
  }
  const limit = from ? Date.parse(from) : NaN;
  return [...start.values()].filter(
    (r) => !done.has(r.agent_id) && (Number.isNaN(limit) || !(Date.parse(r.time) < limit)),
  );
}

/**
 * The done row for a killed agent: the start row's wave, id and type, and the analysis of its transcript
 * (timeCost.analyzeTranscript), marked killed and cumulative. The track is the mission's (the analysis), else the
 * start row's label.
 * @param {{ start: object, stat: object, time?: string }} a
 */
function killedDoneRow({ start, stat, time }) {
  const { track, ...counts } = stat ?? {};
  const row = {
    schema_v: EVENT_SCHEMA_VERSION,
    time: time ?? new Date().toISOString(),
    wave: start?.wave ?? 'unknown',
    track: track ?? start?.track ?? String(start?.agent_id ?? '').slice(0, 12),
    event: 'done',
    agent_id: start?.agent_id ?? null,
    agent_type: start?.agent_type ?? null,
    killed: true,
    cumulative: true,
    ...counts,
  };
  row.remark =
    `killed (no SubagentStop): ${counts.toolCall ?? 0} calls, ${counts.modelTurns ?? 0} turns, ` +
    `about $${counts.cost_usd ?? 0} (cumulative)`;
  return row;
}

module.exports = {
  EVENT_SCHEMA_VERSION,
  LAYER_IDS,
  GATE_KINDS,
  trackFromBranch,
  gateAttempt,
  gateRow,
  gateLayerRow,
  logLayer,
  sessionCompactRow,
  trackCompactRows,
  appendRows,
  agentsWithoutDone,
  killedDoneRow,
};
