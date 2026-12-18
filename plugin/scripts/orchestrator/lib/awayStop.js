// =============================================================
// awayStop.js (DX-3): an away run that stops on a count or a spend. `pulse-check --until <time> --max-merged <n>`
// and `--max-spend <usd>` set the existing drain (pause --drain, IN-18) once the loop has merged n tasks or spent that
// much since it started: nothing new starts, running work (receive, review, merge, fix rounds) finishes.
//
// Why: an away loop could stop on a time (--until, --max-ticks) and the day budget stops new starts, but a user could
// not say "do five tasks and stop" or "spend at most 15 USD this run".
//
// What counts, from the loop's start (`started` in <dataFolder>/away-loop.json, lib/ownerWait.js awayLoopTick):
//   merged  tasks done (status done) at or after the start, as lib/awaySummary.js counts merges; external ones not.
//   spent   the measured usage events (lib/timeCost.js usageEvents, the numbers the day budget guard sums) at or after
//           the start. As for the day budget, an agent's usage counts when it stops, so set the limit with a margin.
// Once: the drain is set once per loop (away-loop.json `limit_drained`); a `resume` in the same loop is not undone. A
// queue the owner already drained keeps its own reason. Flags only, no setting; without them nothing is read.
// A read that fails changes nothing (fail open: the loop's time limit still ends it).
//
// Used by: cli/pulseCheck.mjs (parseArgs: limitArgs; cmdPulseCheck: args.awayStop = pulseStep(...) after the away-loop
// end; pulseRound pushes args.awayStop.line, the AWAY RUN LIMIT display line, after the drain line, on the tick that
// set it: a display line, never an item or the exit code).
// =============================================================
'use strict';

const BY = 'away-run';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * The two flags of a parsed pulse-check (`out.maxMerged`, `out.maxSpend` as given, `out.until` parsed): {} when neither
 * is given, { maxMerged, maxSpend } as numbers (null when not given), or { error } for a usage error.
 */
function limitArgs(out) {
  const merged = out?.maxMerged ?? null;
  const spend = out?.maxSpend ?? null;
  if (merged == null && spend == null) return {};
  if (out?.until == null) return { error: '--max-merged and --max-spend need --until' };
  if (merged != null && !/^[1-9]\d*$/.test(String(merged))) return { error: '--max-merged is a whole number from 1' };
  if (spend != null && !(/^\d+(?:\.\d+)?$/.test(String(spend)) && Number(spend) > 0)) return { error: '--max-spend is a USD amount over 0 (e.g. 15 or 7.5)' };
  return { maxMerged: merged == null ? null : Number(merged), maxSpend: spend == null ? null : Number(spend) };
}

/** Tasks merged (done, not external) at or after `startedAt` (ms). */
function mergedSince(queue, startedAt) {
  let n = 0;
  for (const o of Array.isArray(queue?.tasks) ? queue.tasks : []) {
    if (!o || o.status !== 'done' || o.external === true) continue;
    const t = Date.parse(o.done ?? o.t_merge ?? '');
    if (Number.isFinite(t) && t >= startedAt) n += 1;
  }
  return n;
}

/** The USD of the usage events (timeCost.usageEvents) at or after `startedAt` (ms). */
function spentSince(events, startedAt) {
  let usd = 0;
  for (const h of Array.isArray(events) ? events : []) {
    const t = Date.parse(h?.time ?? '');
    const v = Number(h?.usd);
    if (Number.isFinite(t) && t >= startedAt && Number.isFinite(v)) usd += v;
  }
  return usd;
}

/**
 * Is a limit reached? The merge count first, then the spend. Pure.
 * @param {{ startedAt: number, mergedSince: number, spentSince: number, maxMerged?: number|null, maxSpend?: number|null }} o
 * @returns {{ stop: boolean, reason: string|null }}
 */
function reached({ startedAt, mergedSince: merged, spentSince: spent, maxMerged = null, maxSpend = null }) {
  if (!isNum(startedAt)) return { stop: false, reason: null };
  if (isNum(maxMerged) && maxMerged > 0 && isNum(merged) && merged >= maxMerged) return { stop: true, reason: `away run limit: ${merged} merged` };
  const cents = isNum(spent) ? Math.round(spent * 100) / 100 : 0;
  if (isNum(maxSpend) && maxSpend > 0 && cents >= maxSpend)
    return { stop: true, reason: `away run limit: ${cents.toFixed(2)} USD spent (limit ${maxSpend.toFixed(2)})` };
  return { stop: false, reason: null };
}

/**
 * The drain as `pause --drain --reason` sets it (cli/projects.mjs cmdPause), for edit() under the queue lock. A queue
 * already drained keeps its own `since` and reason. True when it set the drain.
 */
function drainFor(queue, reason, now = Date.now()) {
  const d = queue?.drain;
  if (d && typeof d === 'object' && d.since) return false;
  queue.drain = { since: new Date(now).toISOString(), reason, by: BY };
  return true;
}

/**
 * The pulse's step (after the away-loop end, which has just counted this tick): when --max-merged or --max-spend is
 * reached in the running loop, set the drain once and return { reason, line }; else null. `deps`: { folder, read,
 * edit, rows ({ from }) => time log rows, now?, readLoop?, writeLoop?, usageEvents? } (the last three default to
 * lib/ownerWait.js and lib/timeCost.js). Never throws.
 */
function pulseStep(args, deps) {
  if (args?.until == null || (args.maxMerged == null && args.maxSpend == null)) return null;
  try {
    const OW = deps.readLoop && deps.writeLoop ? null : require('./ownerWait.js');
    const readLoop = deps.readLoop ?? OW.readAwayLoop;
    const writeLoop = deps.writeLoop ?? OW.writeAwayLoop;
    const loop = readLoop(deps.folder);
    if (!loop || typeof loop !== 'object' || loop.ended || loop.limit_drained) return null;
    const startedAt = Date.parse(loop.started ?? '');
    if (!Number.isFinite(startedAt)) return null;
    const merged = args.maxMerged != null ? mergedSince(deps.read(), startedAt) : 0;
    let spent = 0;
    if (args.maxSpend != null) {
      const usageEvents = deps.usageEvents ?? require('./timeCost.js').usageEvents;
      spent = spentSince(usageEvents(deps.rows({ from: startedAt })), startedAt);
    }
    const r = reached({ startedAt, mergedSince: merged, spentSince: spent, maxMerged: args.maxMerged, maxSpend: args.maxSpend });
    if (!r.stop) return null;
    const now = deps.now ?? Date.now();
    deps.edit((q) => drainFor(q, r.reason, now));
    writeLoop(deps.folder, { ...loop, limit_drained: { at: new Date(now).toISOString(), reason: r.reason } });
    return { reason: r.reason, line: `AWAY RUN LIMIT: ${r.reason}. The queue is drained: nothing new starts, running work finishes.` };
  } catch {
    return null; // error-ignored: no limit read this tick; the loop's time limit still ends it
  }
}

module.exports = { BY, limitArgs, mergedSince, spentSince, reached, drainFor, pulseStep };
