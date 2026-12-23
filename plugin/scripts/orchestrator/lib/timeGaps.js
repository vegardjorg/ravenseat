// =============================================================
// timeGaps.js: the quiet stretches of the time log, when the machine slept or nothing was going on (TIME-HONEST-1).
//
// Pure functions without I/O. A gap is more than GAP_MIN minutes with no row of ANY kind and nothing running:
//   - an agent runs from its start row to its done row, however quiet it is in between,
//   - a test run (or any other row with duration_s) runs for its length up to its row.
// So a quiet but working machine is never counted as asleep. A sleep with an agent still open looks the same in the log,
// so it needs a sleep row (lib/sleepSignal.js): that stretch is a gap whatever ran in it. Without the row it stays in.
// The caller must pass every row of the log (activityRow keeps them small): from a filtered list the missing rows would
// look like gaps. lib/queueStatistics.js takes the gaps out of the cycle, work and review times.
// Tested in tests/orchestrator/lib/__tests__/timeGaps.test.ts.
// =============================================================

const MINUTE_MS = 60_000;
/** A stretch must be longer than this to be a gap. */
const GAP_MIN = 20;
/** An agent with no done row (killed, or still running) counts as running for this long after its last row. */
const OPEN_RUN_MAX_MIN = 12 * 60;

/** The fields of a time log row findGaps reads. */
function activityRow(r) {
  const out = { time: r?.time, event: r?.event };
  if (r?.agent_id) out.agent_id = r.agent_id;
  if (r?.duration_s) out.duration_s = r.duration_s;
  if (r?.event === 'sleep') Object.assign(out, { from: r.from, to: r.to });
  return out;
}

/** The stretches of the sleep rows; a row that cannot be read gives none. */
function sleepSpans(rows) {
  const out = [];
  for (const r of rows ?? []) {
    if (r?.event !== 'sleep') continue;
    const [from, to] = [r.from, r.to].map((v) => Date.parse(v ?? '')).filter((t) => Number.isFinite(t));
    if (to > from) out.push({ from, to }); // false when one of them is missing
  }
  return out;
}

/** The row's own length in ms. A session row's duration_s is the whole life of the session, not a run. */
function lengthOf(r) {
  const s = r.event === 'session' ? 0 : Number(r.duration_s);
  return s > 0 && Number.isFinite(s) ? s * 1000 : 0;
}

/** The stretches the log shows activity in, as [from, to] in ms, sorted by start. */
function busySpans(rows) {
  const spans = [];
  const open = new Map(); // agent_id -> { from, last } of the run that has no done row yet
  const ended = new Map(); // agent_id -> the time of its last done row
  // A sleep row says when the machine slept, not that something ran when it was written.
  const timed = (rows ?? []).filter((r) => r?.event !== 'sleep').map((r) => ({ r, t: Date.parse(r?.time ?? '') })).filter((x) => Number.isFinite(x.t));
  for (const { r, t } of timed.sort((a, b) => a.t - b.t)) {
    const id = r.agent_id;
    if (!id) {
      spans.push([t - lengthOf(r), t]);
      continue;
    }
    const run = open.get(id);
    if (r.event === 'done') {
      // No start row since its last end: it went on from there. Never seen before: its length says when it began.
      spans.push([run?.from ?? ended.get(id) ?? t - lengthOf(r), t]);
      open.delete(id);
      ended.set(id, t);
    } else if (run) run.last = t;
    else open.set(id, { from: r.event === 'start' ? t : (ended.get(id) ?? t), last: t });
  }
  for (const run of open.values()) spans.push([run.from, run.last + OPEN_RUN_MAX_MIN * MINUTE_MS]);
  return spans.sort((a, b) => a[0] - b[0]);
}

/**
 * The gaps in the log and the sleep rows, oldest first; stretches that overlap are one. Before the first row and after the last one there is no gap: nothing is known there.
 * @param {object[]|null|undefined} rows every row of the time log, in any order
 * @returns {{ from: number, to: number }[]} in ms
 */
function findGaps(rows) {
  const gaps = sleepSpans(rows);
  let end = null;
  for (const [from, to] of busySpans(rows)) {
    if (end != null && from - end > GAP_MIN * MINUTE_MS) gaps.push({ from: end, to: from });
    end = end == null ? to : Math.max(end, to);
  }
  const out = [];
  for (const g of gaps.sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && g.from <= last.to) last.to = Math.max(last.to, g.to);
    else out.push(g);
  }
  return out;
}

/** The minutes of the gaps inside [from, to] (ms); 0 when `to` is before `from`. */
function gapMinutes(from, to, gaps) {
  let ms = 0;
  for (const g of gaps ?? []) ms += Math.max(0, Math.min(to, g.to) - Math.max(from, g.from));
  return ms / MINUTE_MS;
}

module.exports = { GAP_MIN, OPEN_RUN_MAX_MIN, activityRow, findGaps, gapMinutes };
