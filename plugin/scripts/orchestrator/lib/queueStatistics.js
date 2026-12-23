// =============================================================
// queueStatistics.js: the statistics on the kanban board for the work queue (scripts/orchestrator/queue-board.mjs).
//
// Pure functions without I/O. The server reads queue.json and the time log (via scripts/orchestrator/lib/timeCost.js) once,
// caches on mtime and calls `statistics`. No rules are copied here:
//   - the estimate is queueLogic.estimate (content_min × class weight),
//   - usage is timeCost.usageEvents (the same numbers as the budget guard and `log-time.mjs --cost`),
//   - the night window is queueLogic.parseNightWindow / inNightWindow (the same as the night guard),
//   - the dates are local dates (timeCost.dayFor).
// The median is the main number (tolerates outliers); the average sits next to it. Tasks without `started` (completed outside the queue)
// or with missing or impossible times are not counted in the times, and the number excluded is in the answer.
// Stretches with nothing logged and nothing running (lib/timeGaps.js) are taken out of the times; ageBounds keeps the
// plain clock, because the age of an open card it is compared with is plain clock time too.
// The day charts count calendar days with today's part day; the cost per merged change counts rolling 24 h windows.
// In versus out (added and finished per day), median time from question to answer (only with enough resolutions), and
// the age limits for aging work on the board (`ageBounds`: p85 per class).
// The batch queue is counted separately in the key figures (`batchQueue`).
// The main cost figure is USD per merged change (`costPerMerged`, lib/costEstimate.js): all measured cost in the window
// divided by the tasks that reached done in it.
// The cost per day carries the orchestrator's own cost as its own part (ST-DATA-1, orchestratorPerDay from
// lib/costMeasures.js orchestratorSplit); `usd` stays the subagents' usage events.
// Tested in tests/orchestrator/lib/__tests__/queueStatistics.test.ts.
// =============================================================

const L = require('./queueLogic.js');
const TK = require('./timeCost.js');
const CE = require('./costEstimate.js');
const TG = require('./timeGaps.js');

/** The charts show the last 14 days. */
const WINDOW_DAYS = 14;
/** ST-B: the windows the Statistics page offers (7d | 14d | 28d); anything else falls back to WINDOW_DAYS. */
const WINDOWS = Object.freeze([7, 14, 28]);
/** The window in days for a request value ("7", 28, null …): one of WINDOWS, else WINDOW_DAYS. */
const windowOf = (x) => (x != null && x !== '' && WINDOWS.includes(Number(x)) ? Number(x) : WINDOW_DAYS);
/** The context cap for a track when no Claude Code settings file sets autoCompactWindow (setup --settings writes 300k). */
const CONTEXT_CAP = 300_000;
/** The classes in fixed order (the charts are stacked in this order). */
const CLASSES = ['K', 'D', 'D+', 'U'];
/** The model field is read from this many of the last track agents. */
const MODEL_COUNT = 10;
/** Aging work: the percentile and the minimum number finished in the class before the limit applies. */
const AGE_PERCENTILE = 85;
const AGE_MIN_COUNT = 5;
/** "Median time from question to answer" is shown only when this many resolutions have a time. */
const RESPONSE_TIME_MIN_COUNT = 5;

const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;

/** Median of the numbers (null for an empty list). */
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Average of the numbers (null for an empty list). */
function average(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Percentile p (0–100) by nearest rank: at least p % of the numbers are less than or equal to the answer (null for an empty list). */
function percentile(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** Done tasks in the queue (not entries outside the queue) with a done date among `days` (local date). */
function doneInWindow(queue, days, tz = TK.TZ) {
  const inWindow = new Set(days);
  return (queue?.tasks ?? []).filter(
    (o) =>
      o.status === 'done' &&
      !L.isExternalRow(o) &&
      o.done &&
      inWindow.has(TK.dayFor(o.done, tz)),
  );
}

/**
 * The age limits for aging work on the board: per class p85 of the work time (start to delivered; for cards
 * in In progress) and of the whole cycle (start to done; for cards in Review), among those finished in the last 14 days. A class
 * with fewer than AGE_MIN_COUNT finished has no limit (null): then nothing is marked.
 * @returns {Record<string, { work: number|null, cycle: number|null, count: number }>} minutes
 */
function ageBounds(queue, { now = Date.now(), tz = TK.TZ } = {}) {
  const finished = doneInWindow(queue, daysBackward(now, WINDOW_DAYS, tz), tz);
  const out = {};
  for (const cls of CLASSES) {
    const i = finished.filter((o) => o.class === cls);
    const work = i.map((o) => minutesBetween(o.started, o.delivered)).filter((x) => x != null);
    const cycle = i.map((o) => minutesBetween(o.started, o.done)).filter((x) => x != null);
    out[cls] = {
      work: work.length >= AGE_MIN_COUNT ? round(percentile(work, AGE_PERCENTILE)) : null,
      cycle: cycle.length >= AGE_MIN_COUNT ? round(percentile(cycle, AGE_PERCENTILE)) : null,
      count: cycle.length,
    };
  }
  return out;
}

/**
 * The last `n` dates (YYYY-MM-DD, local date in the time zone), oldest first, with today last. Computed in calendar days from today's
 * date, so daylight saving time never skips or repeats a day.
 */
function daysBackward(now, n, tz = TK.TZ) {
  const [y, m, d] = TK.dayFor(new Date(now).toISOString(), tz).split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--)
    out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  return out;
}

/** Minutes between two ISO times, or null when one is missing, invalid or goes backward. */
function minutesBetween(from, to) {
  const a = Date.parse(from ?? '');
  const b = Date.parse(to ?? '');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / 60_000;
}

/** minutesBetween without the quiet stretches (lib/timeGaps.js findGaps) inside it. */
function workedMinutes(from, to, gaps) {
  const min = minutesBetween(from, to);
  return min == null ? null : min - TG.gapMinutes(Date.parse(from), Date.parse(to), gaps); // node-safety-ok: minutesBetween gave a number, so both times are readable
}

/**
 * The time from question to answer in minutes, one number per resolution with a time: from the question's own time
 * until the resolution. Only a question with no readable time starts at the first task waiting on it: a task is often
 * older than its question (TIME-HONEST-1). `days` (local dates) keeps the answers given on them; all without it.
 * Shared by statistics (the key figure, over the page's window) and lib/queueSchedule.js (all answers: the answer time
 * the schedule simulation gives an open owner question).
 */
function responseTimesOf(queue, { days = null, tz = TK.TZ } = {}) {
  const inWindow = days ? new Set(days) : null;
  const out = [];
  for (const [sp, x] of Object.entries(queue?.resolutions ?? {})) {
    const answeredAt = Date.parse(x?.time ?? '');
    if (!Number.isFinite(answeredAt)) continue;
    if (inWindow && !inWindow.has(TK.dayFor(x.time, tz))) continue;
    const asked = Date.parse(queue?.question?.[sp]?.added_at ?? '');
    const from = Number.isFinite(asked)
      ? [asked]
      : (queue?.tasks ?? [])
          .filter((o) => (o.waiting_on ?? []).includes(sp))
          .map((o) => Date.parse(o.added_at ?? ''))
          .filter(Number.isFinite);
    if (!from.length || answeredAt < Math.min(...from)) continue;
    out.push((answeredAt - Math.min(...from)) / 60_000);
  }
  return out;
}

/** The numbers for one selection: median and average in whole minutes. */
const middle = (xs) => ({
  median: xs.length ? round(median(xs)) : null,
  average: xs.length ? round(average(xs)) : null,
});

/** The batch queue in numbers: tasks, content minutes, groups and groups ready for packing. */
function batchQueueNumber(queue) {
  const g = L.batchGroups(queue ?? {});
  return {
    count: g.reduce((s, x) => s + x.count, 0),
    minutes: g.reduce((s, x) => s + x.sum, 0),
    groups: g.length,
    readyOnes: g.filter((x) => x.ready).length,
  };
}

/** The orchestrator part of the day chart is "too few data" with fewer days than this that carry it. */
const ORCH_MIN_DAYS = 2;

/**
 * ST-DATA-1: the orchestrator's own cost per day (lib/costMeasures.js orchestratorSplit over each day), from the session
 * rows. A day's window runs from its first session reading to the first reading of a later day, so the split's growth
 * per reading lands on the day of the reading without any time zone arithmetic here.
 * @returns {{ byDay: Map<string, number>, state: 'ok'|'empty'|'too-few'|'error', days: number, error?: string }}
 */
function orchestratorPerDay(sessionRows, days, tz = TK.TZ) {
  const byDay = new Map();
  try {
    const CM = require('./costMeasures.js');
    const first = new Map();
    for (const r of sessionRows ?? []) {
      if (r?.event !== 'session' || !r.session_id || r.own_usd == null) continue;
      const t = Date.parse(r.usage_at ?? r.time ?? '');
      if (!Number.isFinite(t)) continue;
      const day = TK.dayFor(new Date(t).toISOString(), tz);
      if (!first.has(day) || t < first.get(day)) first.set(day, t);
    }
    const starts = [...first.entries()].sort((a, b) => a[1] - b[1]);
    const wanted = new Set(days);
    let withData = 0;
    for (let i = 0; i < starts.length; i++) {
      const [day, from] = starts[i];
      if (!wanted.has(day)) continue;
      const to = i + 1 < starts.length ? starts[i + 1][1] : Infinity;
      const split = CM.orchestratorSplit({ rows: sessionRows, from, to });
      if (!split.sessions) continue;
      byDay.set(day, split.usd);
      withData += 1;
    }
    return { byDay, state: withData === 0 ? 'empty' : withData < ORCH_MIN_DAYS ? 'too-few' : 'ok', days: withData };
  } catch (e) {
    return { byDay: new Map(), state: 'error', days: 0, error: String(e?.message ?? e) };
  }
}

/** The day chart's line on the orchestrator part for a state other than ok (null when ok). */
function orchestratorNote(orch) {
  if (orch.state === 'empty') return 'Orchestrator: no session usage logged in the window, so the days show the subagents only.';
  if (orch.state === 'too-few')
    return `Orchestrator: measured on ${orch.days} day(s) only (${ORCH_MIN_DAYS} needed to compare days); the other days show the subagents only.`;
  if (orch.state === 'error') return 'Orchestrator: its part could not be computed, so the days show the subagents only.';
  return null;
}

/**
 * BOARD-COST-PER-MERGE-DAY-1: the cost per merged task per day, from the same day buckets as costPerDay and donePerDay.
 * `cost` is the day's whole bar (the subagents plus the orchestrator part), `merged` the tasks that reached done that
 * local date. A day with cost and no merge has no value and `noMerge` (never a divide by zero); a merge with no cost
 * record is $0 per task; a day with neither is empty.
 */
function costPerMergedDays(costPerDay, donePerDay) {
  const merged = new Map((donePerDay ?? []).map((r) => [r.day, Number(r.sum) || 0]));
  return (costPerDay ?? []).map((r) => {
    const cost = round((Number(r.usd) || 0) + (Number(r.orchestrator) || 0), 2);
    const n = merged.get(r.day) ?? 0;
    return { day: r.day, cost, merged: n, perTask: n > 0 ? round(cost / n, 2) : null, noMerge: n === 0 && cost > 0 };
  });
}

/**
 * The whole statistics for the board.
 * @param {object} queue the queue (queue.json)
 * @param {object[]} rows the time log (timeCost.readRows); the "done" rows are enough
 * @param {{ now?: number, tz?: string, cap?: number, sessionRows?: object[]|null, costQueue?: object|null }} [option]
 *   cap: the context cap (the compaction window, statisticsSections.compactWindow); CONTEXT_CAP without it.
 *   sessionRows: the time log's session rows, for the orchestrator part of costPerDay (ST-DATA-1; none = state empty).
 *   costQueue: the queue for the cost figure (lib/costMeasures.js measuredQueue: without the tasks of a client that
 *   reports no usage); `queue` without it
 *   activityRows: EVERY row of the time log (timeGaps.activityRow), for the quiet stretches taken out of the cycle,
 *   work and review times (`excluded.quiet` says how much). Without it nothing is taken out: `rows` holds only the
 *   "done" rows, and the missing ones would look like gaps.
 */
/** A quarter of an hour (ms): every time zone's offset and change of offset falls on one, so the hour is the same within it. */
const QUARTER_MS = 900_000;
/**
 * L.inNightWindow(window, t, tz) remembered per quarter hour (STATS-28D-SPEED-1: it formats a date in the time zone for
 * every usage row of the window, most of a 28-day build's cost figures). The same answer; a time that is no number is
 * asked as before.
 */
function nightTest(window, tz) {
  const seen = new Map();
  return (t) => {
    if (!Number.isFinite(t)) return L.inNightWindow(window, t, tz);
    const q = Math.floor(t / QUARTER_MS);
    let v = seen.get(q);
    if (v === undefined) {
      v = L.inNightWindow(window, q * QUARTER_MS, tz);
      seen.set(q, v);
    }
    return v;
  };
}

function statistics(queue, rows, { now = Date.now(), tz = TK.TZ, cap = CONTEXT_CAP, sessionRows = null, costQueue = null, activityRows = null, windowDays = WINDOW_DAYS } = {}) {
  const g ={ ...L.DEFAULT_LIMITS, ...(queue?.limits ?? {}) };
  const win = windowOf(windowDays);
  const days = daysBackward(now, win, tz);
  const inWindow = new Set(days);
  const today = days[days.length - 1];

  // ---- Tasks (queue.json): finished in the window, without entries outside the queue ----
  const finished = doneInWindow(queue, days, tz);
  const perDay = new Map(days.map((d) => [d, { day: d, K: 0, D: 0, 'D+': 0, U: 0, sum: 0 }]));
  for (const o of finished) {
    const row = perDay.get(TK.dayFor(o.done, tz));
    row.sum += 1;
    if (CLASSES.includes(o.class)) row[o.class] += 1;
  }

  // ---- In versus out: added and finished per day, without entries outside the queue ----
  const addedAt = new Map(days.map((d) => [d, 0]));
  for (const o of queue?.tasks ?? []) {
    if (L.isExternalRow(o) || !o.added_at) continue;
    const d = TK.dayFor(o.added_at, tz);
    if (addedAt.has(d)) addedAt.set(d, addedAt.get(d) + 1);
  }
  const inOutPerDay = days.map((d) => ({ day: d, in: addedAt.get(d), out: perDay.get(d).sum }));
  // ST-B: the average per day over the whole window the page picked (7, 14 or 28 days).
  const inSum = inOutPerDay.reduce((s, r) => s + r.in, 0);
  const outSum = inOutPerDay.reduce((s, r) => s + r.out, 0);
  const growing = growingTwoWeeks(queue, now, tz);

  // ---- Time from question to answer (responseTimes). Shown only with enough resolutions with a time. ----
  const responseTimes = responseTimesOf(queue, { days, tz });

  // ---- The quiet stretches (machine asleep, nothing running) are no work; quietHit holds those that touched a task. ----
  const gaps = TG.findGaps(activityRows);
  const quietHit = new Set();
  const cycles = [];
  const match = [];
  const perClass = new Map(CLASSES.map((k) => [k, { work: [], review: [], estimate: [] }]));
  let excludedCycle = 0;
  let excludedClass = 0;
  for (const o of finished) {
    const cycle = workedMinutes(o.started, o.done, gaps);
    if (cycle == null) {
      excludedCycle += 1;
      excludedClass += 1;
      continue;
    }
    for (const q of gaps) if (TG.gapMinutes(Date.parse(o.started), Date.parse(o.done), [q]) > 0) quietHit.add(q); // node-safety-ok: cycle is a number, so both times are readable
    cycles.push(cycle);
    const estimate = L.estimate(o);
    if (estimate > 0) match.push(cycle / estimate);
    // Work (started → delivered) and review/merge (delivered → done) require all three times and a known class.
    // `delivered` is the FIRST delivery (logic/pick.js never overwrites it), so fix rounds count as review and merge.
    const work = workedMinutes(o.started, o.delivered, gaps);
    const review = workedMinutes(o.delivered, o.done, gaps);
    const k = perClass.get(o.class);
    if (work == null || review == null || !k) {
      excludedClass += 1;
      continue;
    }
    k.work.push(work);
    k.review.push(review);
    k.estimate.push(estimate);
  }

  // ---- Usage (the time log): per day, with the night share ----
  const window = L.parseNightWindow(g.nightWindow) ?? L.parseNightWindow(L.DEFAULT_LIMITS.nightWindow);
  const cost = new Map(days.map((d) => [d, { day: d, usd: 0, night: 0 }]));
  const night = nightTest(window, tz);
  for (const h of TK.usageEvents(rows ?? [], tz)) {
    const row = cost.get(h.day);
    if (!row) continue;
    row.usd += h.usd;
    if (night(Date.parse(h.time))) row.night += h.usd; // node-safety-ok: nightTest passes a NaN on unchanged
  }
  // ST-DATA-1: the orchestrator's own cost per day beside the subagents' (usd above is the subagents only).
  const orch = orchestratorPerDay(sessionRows, days, tz);

  // ---- The context of the build agents (last row per agent; the rows are cumulative) ----
  // The build agents are `track` (K, U) AND `track-d` (D, D+); the role map lives in timeCost.isBuildAgent, so
  // D tracks do not fall out of the context and model statistics.
  const trackRows = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'done' || !TK.isBuildAgent(r.agent_type)) continue;
    trackRows.set(r.agent_id ?? `${r.track ?? '?'}|${r.time}`, r);
  }
  const trackLast = [...trackRows.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const inWindowTrack = trackLast.filter((r) => inWindow.has(TK.dayFor(r.time, tz)));
  const contexts = inWindowTrack
    .map((r) => Number(r.context?.end))
    .filter((x) => Number.isFinite(x) && x > 0);

  // ---- The model in the last tracks ----
  const models = new Map();
  for (const r of trackLast.filter((x) => x.model).slice(-MODEL_COUNT))
    models.set(r.model, (models.get(r.model) ?? 0) + 1);

  // ---- USD per merged change: all measured cost in the window / the tasks that reached done in it ----
  const costPerMerged = CE.perMergedChange({
    queue: costQueue ?? queue,
    events: TK.usageEvents(rows ?? [], tz),
    from: now - win * 86_400_000,
    to: now + 1,
  });

  const dailyBudget = Number(g.dailyBudget);
  const donePerDay = [...perDay.values()];
  const costPerDay = [...cost.values()].map((r) => ({
    day: r.day,
    usd: round(r.usd, 2),
    night: round(r.night, 2),
    // The orchestrator's own cost that day (null: no reading that day); usd stays the subagents only.
    orchestrator: orch.byDay.has(r.day) ? round(orch.byDay.get(r.day), 2) : null,
  }));
  return {
    windowDays: win,
    doneDays: win,
    nightWindow: g.nightWindow,
    keyFigures: {
      cycleMedian: cycles.length ? round(median(cycles)) : null,
      cycleCount: cycles.length,
      accuracy: match.length ? round(median(match), 2) : null,
      matchCount: match.length,
      usageToday: round(cost.get(today).usd, 2),
      // The main cost figure (the last WINDOW_DAYS days, rolling), see lib/costEstimate.js perMergedChange.
      costPerMerged,
      dailyBudget:
        g.dailyBudget != null && Number.isFinite(dailyBudget) && dailyBudget > 0
          ? dailyBudget
          : null,
      // Per day on average over the window; net > 0 means the queue is growing.
      inOut: {
        in: round(inSum / win, 1),
        out: round(outSum / win, 1),
        net: round((inSum - outSum) / win, 1),
      },
      // ST-B: more added than done in both of the last two weeks (always 14 days, whatever the window).
      growing,
      // The batch queue is counted separately (waiting to be packed, not to be started).
      batchQueue: batchQueueNumber(queue),
      responseTime:
        responseTimes.length >= RESPONSE_TIME_MIN_COUNT
          ? { median: round(median(responseTimes)), count: responseTimes.length }
          : null,
    },
    donePerDay,
    inOutPerDay,
    perClass: CLASSES.map((cls) => {
      const k = perClass.get(cls);
      return {
        class: cls,
        count: k.work.length,
        work: middle(k.work),
        review: middle(k.review),
        estimateAverage: k.estimate.length ? round(average(k.estimate)) : null,
      };
    }),
    costPerDay,
    // BOARD-COST-PER-MERGE-DAY-1: each day's whole cost / the tasks merged that day (the chart after Cost per day).
    costPerMergedDay: costPerMergedDays(costPerDay, donePerDay),
    // The state of the orchestrator part: ok, empty (no session usage logged), too-few (fewer than ORCH_MIN_DAYS days)
    // or error (the board says which).
    orchestratorDays: { state: orch.state, days: orch.days, min_days: ORCH_MIN_DAYS, error: orch.error ?? null, note: orchestratorNote(orch) },
    context: {
      count: contexts.length,
      median: contexts.length ? round(median(contexts)) : null,
      max: contexts.length ? Math.max(...contexts) : null,
      cap: Number(cap) > 0 ? Number(cap) : CONTEXT_CAP,
    },
    excluded: {
      cycle: excludedCycle,
      class: excludedClass,
      context: inWindowTrack.length - contexts.length,
      // The quiet stretches that touched at least one task's times, each counted once and with its whole length, also when
      // a task ran in a part of it only (its own times lose just that part).
      quiet: { gaps: quietHit.size, minutes: round([...quietHit].reduce((s, q) => s + TG.gapMinutes(q.from, q.to, [q]), 0)) },
    },
    models: [...models.entries()]
      .map(([model, count]) => ({ model, count }))
      .sort((a, b) => b.count - a.count),
    metrics: transcriptMetrics(rows, now, win),
  };
}

/**
 * ST-B: true when more tasks were added than finished in each of the last two weeks (days 14 to 8 back and the last 7),
 * entries outside the queue left out. Independent of the page's window, so a 7-day page still sees two weeks.
 */
function growingTwoWeeks(queue, now = Date.now(), tz = TK.TZ) {
  const days = daysBackward(now, 14, tz);
  const first = new Set(days.slice(0, 7));
  const second = new Set(days.slice(7));
  const net = [0, 0];
  for (const o of queue?.tasks ?? []) {
    if (!o || L.isExternalRow(o)) continue;
    if (o.added_at) {
      const d = TK.dayFor(o.added_at, tz);
      if (first.has(d)) net[0] += 1;
      else if (second.has(d)) net[1] += 1;
    }
  }
  for (const o of doneInWindow(queue, days, tz)) {
    const d = TK.dayFor(o.done, tz);
    if (first.has(d)) net[0] -= 1;
    else if (second.has(d)) net[1] -= 1;
  }
  return net[0] > 0 && net[1] > 0;
}

/** The number of tools the Statistics tab lists (top by calls). */
const METRICS_TOOLS = 10;
/**
 * The transcript metrics for the Statistics tab (lib/transcriptMetrics.js): cost per model, the top tools with their
 * error rate, the API errors, the active time and the killed agents, the last WINDOW_DAYS days. Kept apart from
 * `statistics` to keep merges simple.
 */
function transcriptMetrics(rows, now = Date.now(), windowDays = WINDOW_DAYS) {
  const m = require('./transcriptMetrics.js').metricsSummary(rows ?? [], {
    from: now - windowOf(windowDays) * 86_400_000,
    to: now + 1,
  });
  return { ...m, tools: m.tools.slice(0, METRICS_TOOLS) };
}

module.exports = {
  WINDOW_DAYS,
  WINDOWS,
  windowOf,
  growingTwoWeeks,
  CONTEXT_CAP,
  CLASSES,
  AGE_PERCENTILE,
  AGE_MIN_COUNT,
  RESPONSE_TIME_MIN_COUNT,
  median,
  average,
  percentile,
  daysBackward,
  minutesBetween,
  responseTimesOf,
  doneInWindow,
  ageBounds,
  statistics,
  transcriptMetrics,
  ORCH_MIN_DAYS,
  orchestratorPerDay,
  costPerMergedDays,
  nightTest,
};
