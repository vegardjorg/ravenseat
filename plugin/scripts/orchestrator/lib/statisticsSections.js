// =============================================================
// statisticsSections.js: the figures for the reworked Statistics tab (plans/stats-vurdering-2026-11-18.md, S2 to S5 and
// S9): the top row and the sections Cost and tokens, Machine and Quality. Everything here is data the queue already
// records (the time log's done, gate, compact and load rows, queue.json, the finding log, rate-limits.json); nothing is
// a new registration.
//
// Kept apart from queueStatistics.js (which keeps the charts it had) so the two merge simply. The board server
// (queue-board.mjs) reads the files and calls `sections`; the board (board/statistics.js) only draws.
//
//   - top: the trend of the cost per merged change (this week against the week before), "waiting on you" (median
//     answer time, open owner questions now and the oldest wait), the quota (the 7-day percentage against the time gone
//     of the quota week, else the daily quota, with the 5-hour window beside it), and whether the queue grew in both of
//     the last two weeks;
//   - cost: the token mix per day as USD per kind (input, output, cache read, cache write), the cost per phase (build,
//     review, fix round) per class from the tasks' measured cost.phases, the cache expiries per day (and their USD when
//     the rows carry cache_expiry_usd), the five most expensive tasks, one context point per track against the cap,
//     and the orchestrator's own cost (costMeasures.orchestratorSplit; the token mix and expiries are subagents only);
//   - machine: per day the fills and starts the load guard limited or stopped, the lowest free memory, the gate queue
//     wait p50/p95, and the gate time p50 against how many tracks ran at the same time (1, 2, 3, 4+);
//   - quality: the gate health (lib/gateHealth.js) and the finding log per source and severity, with how many deferred
//     findings were fixed, and the top lines of the catch report (GF-2, lib/findingStats.js: per stage, only review,
//     slipped past, silent gates; `ravenseat finding stats` has the whole report), and the same as numbers (catchNumbers);
//   - plans (PG-6, only when the server passes the register): the built plans' estimate against the outcome and the
//     accuracy record per size (lib/planPostCheck.js section);
//   - efficiency (EFF-0b): the Efficiency block over the last 28 days, the same numbers as the Efficiency lines of
//     `ravenseat cost` (costFigures and efficiencyBlock below are the one source for both);
//   - the cost leaks (STATS-INSIGHTS-2): cost by fix round, how build agents start, effort inside each class, thinking in
//     USD per role, file adds against automatic grants per day, and the top guard rules;
//   - briefs (BR-3): fix rounds per accepted task by the brief set stamped at start, the same 28 days (briefSetSection).
// The context cap is the compaction window from Claude Code's settings files (`compactWindow`), 300k when none sets it.
// Pure functions without I/O, except sessionRowsHere (it reads the main transcripts). Tested in
// lib/__tests__/statisticsSections.test.ts and costSame.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const TW = require('./transcriptWindow.js');
const TT = require('./turnTools.js');
const TK = require('./timeCost.js');
const CE = require('./costEstimate.js');
const GH = require('./gateHealth.js');
const FST = require('./findingStats.js');
const S = require('./queueStatistics.js');
const L = require('./queueLogic.js');
const CM = require('./costMeasures.js');
const ES = require('./eventStatistics.js');

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** The context points over this share of the cap are "near the cap". */
const NEAR_CAP = 0.8;
/** "Waiting on you" turns warn from this median (minutes) or this oldest wait (minutes). */
const WAIT_WARN_MEDIAN_MIN = 4 * 60;
const WAIT_WARN_OLDEST_MIN = 24 * 60;
/** The quota pace says nothing in the first hours of a quota week (a few % gone makes any use look fast). */
const QUOTA_MIN_ELAPSED_PCT = 5;
/** The cost per merged task is compared with the window before only with this many merged tasks in both. */
const TREND_MIN_MERGED = 5;
/** The most expensive tasks shown. */
const EXPENSIVE = 5;
/** The lines of the catch report the tab shows (the command prints them all). */
const CATCH_LINES = 4;
/** The classes and slipped findings sent with the catch report's numbers. */
const CATCH_TOP = 5;
/** The gate commands shown in the gate health table (slowest p95 first). */
const GATE_ROWS = 8;

const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const num = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);

/**
 * The compaction window (the context cap) from Claude Code's settings objects in precedence order (local project,
 * project, user): the first with a positive whole `autoCompactWindow` wins. 300k (what ravenseat setup --settings
 * writes) when none sets it, with source 'default'.
 * @param {{ name: string, settings: object|null }[]} list
 */
function compactWindow(list) {
  for (const { name, settings } of list ?? []) {
    const v = num(settings?.autoCompactWindow);
    if (v != null && v > 0) return { cap: Math.round(v), source: name };
  }
  return { cap: S.CONTEXT_CAP, source: 'default' };
}

/** The open owner questions now: ids in an open task's waiting_on or registered in `question`, not resolved, with the time they exist since. */
function openQuestions(queue) {
  const resolved = new Set([...(queue?.resolved ?? []), ...Object.keys(queue?.resolutions ?? {})]);
  const since = new Map();
  const note = (sp, t) => {
    const ms = Date.parse(t ?? '');
    if (!since.has(sp) || (Number.isFinite(ms) && (since.get(sp) == null || ms < since.get(sp))))
      since.set(sp, Number.isFinite(ms) ? ms : (since.get(sp) ?? null));
  };
  for (const o of queue?.tasks ?? []) {
    if (!o || o.status === 'done' || o.status === 'cancelled') continue;
    for (const sp of o.waiting_on ?? []) if (!resolved.has(sp)) note(sp, o.added_at);
  }
  for (const [sp, q] of Object.entries(queue?.question ?? {})) if (!resolved.has(sp)) note(sp, q?.added_at);
  // A checkpoint whose stage is not done yet (PG-4) is not waiting on the owner yet.
  return [...since.entries()].filter(([id]) => !L.questionHidden(queue, id)).map(([id, ms]) => ({ id, since: ms }));
}

/**
 * The quota figure: the 7-day percentage from rate-limits.json against the share of the quota week gone (when the
 * reading has a reset time in the future), else null. `pace` is the percentage the week ends at at this rate; warn when
 * it passes 100 once at least QUOTA_MIN_ELAPSED_PCT of the week is gone.
 */
function weekQuota(observed, now = Date.now()) {
  const w = observed?.seven_day;
  const used = num(w?.used_percentage);
  const resets = num(w?.resets_at);
  if (used == null || resets == null || resets * 1000 <= now) return null;
  const elapsed = Math.min(100, Math.max(0, ((now - (resets * 1000 - WEEK_MS)) / WEEK_MS) * 100));
  const pace = elapsed > 0 ? (used / elapsed) * 100 : null;
  return {
    used_pct: round(used, 1),
    elapsed_pct: round(elapsed, 1),
    pace_pct: pace == null ? null : round(pace),
    resets_at: new Date(resets * 1000).toISOString(),
    reading_at: observed.time ?? null,
    warn: pace != null && elapsed >= QUOTA_MIN_ELAPSED_PCT && pace > 100,
    // ST-DATA-1: the 5-hour window next to the 7-day one.
    five_hour: fiveHourQuota(observed, now),
  };
}

/**
 * ST-DATA-1: the 5-hour window from rate-limits.json (lib/rateLimits.js observedWindow, the same age and reset rules
 * as the 7-day calibration). state: 'ok' (used_pct, resets_at, age_min), 'empty' (no reading: `line` null, the board
 * shows no line), 'too-few' (the reading is too old or from a window that has reset) or 'error' (the reading cannot
 * be read: no percentage or no valid time). `line` is the text the quota tile shows.
 */
function fiveHourQuota(observed, now = Date.now()) {
  const w = observed?.five_hour;
  if (!w || typeof w !== 'object') return { state: 'empty', line: null };
  if (num(w.used_percentage) == null || !Number.isFinite(Date.parse(observed.time ?? ''))) {
    return { state: 'error', line: '5-hour window: the saved reading cannot be read (no percentage or no valid time).' };
  }
  const r = require('./rateLimits.js').observedWindow(observed, 'five_hour', { now });
  if (r.error) return { state: 'too-few', line: `5-hour window: no fresh reading (${r.error}).` };
  const used = round(Number(r.percent), 1);
  return {
    state: 'ok',
    used_pct: used,
    resets_at: r.resets_at != null ? new Date(r.resets_at * 1000).toISOString() : null,
    age_min: r.age_min,
    line: `5-hour window ${used} %`,
  };
}

/**
 * ST-B: the cost per merged task all in for [from, to): the measured subagent cost (costEstimate.perMergedChange) plus the
 * orchestrator's own session cost (costMeasures.orchestratorSplit), over the tasks merged in it. `usd` is null without a
 * merged task; `share_pct`, `warn` and `warn_pct` are the orchestrator share and its warning (null without a session).
 */
function allInCost({ queue, events, rows, from, to }) {
  const pm = CE.perMergedChange({ queue, events, from, to });
  let orch = null;
  try {
    orch = CM.orchestratorSplit({ rows: rows ?? [], events, from, to, merged: pm.merged });
  } catch {
    orch = null; // error-ignored: the tile then shows the subagents' cost only
  }
  const orchUsd = orch?.sessions ? Number(orch.usd) || 0 : 0;
  const total = (Number(pm.total_usd) || 0) + orchUsd;
  // A merged cloud task brought no measured cost along, so it does not divide either (as perMergedChange counts).
  const divisor = (pm.merged ?? 0) - (pm.merged_cloud ?? 0);
  return {
    merged: pm.merged ?? 0,
    total_usd: round(total, 2),
    usd: divisor > 0 && total > 0 ? round(total / divisor, 2) : null,
    orchestrator_usd: orch?.sessions ? round(orchUsd, 2) : null,
    share_pct: orch?.sessions ? (orch.share_pct ?? null) : null,
    warn: Boolean(orch?.sessions && orch.warn),
    warn_pct: orch?.warn_pct ?? null,
  };
}

/**
 * ST-B: the median of the merged root tasks' own cost in [from, to) (costEstimate.taskTotals), null without one, and how
 * many of them are (partly) at the price of their day, since the log has no tokens to price again (COST-SAME-1).
 */
function directMedian({ queue, events, from, to }) {
  const tasks = (queue?.tasks ?? []).filter((o) => o && !L.isExternalRow(o));
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const inWin = (t) => Number.isFinite(t) && t >= from && t < to;
  const accepted = tasks.filter((o) => o.status === 'done' && inWin(Date.parse(o.done ?? '')) && CE.rootOf(o, byId) === o);
  const totals = new Map(CE.taskTotals({ queue, events }).map((r) => [r.id, r]));
  const own = accepted.map((o) => totals.get(o.id)).filter((r) => r && r.usd > 0);
  const m = S.median(own.map((r) => r.usd));
  return { direct_median: m == null ? null : round(m, 2), direct_day_priced: own.filter((r) => r.priced !== 'today').length };
}

/** The top row's own figures (the rest come from queueStatistics and the flow figures). */
function topFigures({ queue, costQueue = null, events, rows = [], inOutPerDay, responseTime, observed, now, windowDays = S.WINDOW_DAYS, growing = null }) {
  const per = (from, to) => CE.perMergedChange({ queue: costQueue ?? queue, events, from, to });
  const win = S.windowOf(windowDays) * DAY_MS;
  const cq = costQueue ?? queue;
  const allIn = allInCost({ queue: cq, events, rows, from: now - win, to: now + 1 });
  const before = allInCost({ queue: cq, events, rows, from: now - 2 * win, to: now - win });
  const thisWeek = per(now - WEEK_MS, now + 1);
  const lastWeek = per(now - 2 * WEEK_MS, now - WEEK_MS);
  const open = openQuestions(queue);
  const oldest = open.map((q) => q.since).filter((x) => x != null);
  const oldestMin = oldest.length ? round((now - Math.min(...oldest)) / 60_000) : null;
  const net = (list) => list.reduce((s, r) => s + r.in - r.out, 0);
  const days = inOutPerDay ?? [];
  return {
    // ST-B: the first top tile, all in over the page's window, with the direct median and the previous window.
    costAllIn: {
      ...allIn,
      ...directMedian({ queue: cq, events, from: now - win, to: now + 1 }),
      // STATS-BOARD-NOISE-1: null (the board draws no trend) when either window has too few merged tasks to compare.
      previous: Math.min(allIn.merged, before.merged) >= TREND_MIN_MERGED ? before.usd : null,
    },
    costTrend: {
      this: thisWeek.usd_per_merged == null ? null : round(thisWeek.usd_per_merged, 2),
      last: lastWeek.usd_per_merged == null ? null : round(lastWeek.usd_per_merged, 2),
    },
    waiting: {
      median: responseTime?.median ?? null,
      answered: responseTime?.count ?? 0,
      open: open.length,
      oldest_min: oldestMin,
      warn: (responseTime?.median ?? 0) > WAIT_WARN_MEDIAN_MIN || (oldestMin ?? 0) > WAIT_WARN_OLDEST_MIN,
      // ST-B: an open question older than the warning (the Needs attention strip names it).
      oldest_warn: (oldestMin ?? 0) > WAIT_WARN_OLDEST_MIN,
      oldest_warn_min: WAIT_WARN_OLDEST_MIN,
    },
    quota: weekQuota(observed, now),
    // ST-DATA-1: the 5-hour window on its own too, so the tile shows it when there is no 7-day reading.
    fiveHour: fiveHourQuota(observed, now),
    // The queue grew in both of the last two weeks (the in-versus-out tile turns warn only then).
    // ST-B: queueStatistics' two-week figure when given (a 7-day window has too few days for the fallback).
    growing: typeof growing === 'boolean' ? growing : days.length >= 14 && net(days.slice(-14, -7)) > 0 && net(days.slice(-7)) > 0,
  };
}

/**
 * USD per token kind for one usage event, priced as costOf prices the row (PC-1): each model's growth at its own price
 * when the event has byModel, else the tokens at the event's model; cache writes at the 5 min or 1 h price by their
 * split (writes without a split count as 5 min). Before PC-1 every write was priced at 5 min and the whole event at one
 * model, so with 1 h writes the bars did not add up to the measured cost.
 */
function kindCost(h) {
  const by = h.byModel && typeof h.byModel === 'object' ? Object.entries(h.byModel) : [];
  const parts = by.length ? by.map(([m, v]) => TK.costByKind(v?.tokens, m)) : [TK.costByKind(h.tokens, h.model ?? undefined)];
  const out = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const p of parts) for (const k of Object.keys(out)) out[k] += p[k];
  return out;
}

/** Section A: cost and tokens. */
function costSection({ queue, rows, events, days, cap, tz, now }) {
  const inWindow = new Set(days);
  const mix = new Map(days.map((d) => [d, { day: d, input: 0, output: 0, cache_read: 0, cache_write: 0 }]));
  const expiry = new Map(days.map((d) => [d, { day: d, count: 0, usd: 0 }]));
  for (const h of events) {
    const m = mix.get(h.day);
    if (!m) continue;
    const c = kindCost(h);
    for (const k of Object.keys(c)) m[k] += c[k];
    const e = expiry.get(h.day);
    e.count += h.cache_expiry ?? 0;
    e.usd += h.cache_expiry_usd ?? 0;
  }
  const mixTotal = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const m of mix.values()) for (const k of Object.keys(mixTotal)) mixTotal[k] += m[k];
  const mixSum = Object.values(mixTotal).reduce((a, b) => a + b, 0);

  // The cost per phase per class: the tasks done in the window with a measured cost.phases (ravenseat set <id> done).
  const from = now - days.length * DAY_MS;
  const phases = Object.fromEntries(S.CLASSES.map((k) => [k, { class: k, build: 0, review: 0, fix: 0, tasks: 0 }]));
  for (const o of queue?.tasks ?? []) {
    const ph = o?.cost?.phases;
    if (o?.status !== 'done' || !ph || !(Date.parse(o.done ?? '') >= from) || !phases[o.class]) continue;
    const p = phases[o.class];
    p.build += num(ph.build) ?? 0;
    p.review += num(ph.review) ?? 0;
    p.fix += num(ph.fix) ?? 0;
    p.tasks += 1;
  }
  const phaseList = Object.values(phases)
    .filter((p) => p.tasks)
    .map((p) => ({ ...p, build: round(p.build, 2), review: round(p.review, 2), fix: round(p.fix, 2) }));
  const phaseSum = phaseList.reduce((s, p) => s + p.build + p.review + p.fix, 0);
  const fixSum = phaseList.reduce((s, p) => s + p.fix, 0);

  // One context point per build agent (its last row; the rows are cumulative), and the highest per task.
  const last = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'done' || !TK.isBuildAgent(r.agent_type)) continue;
    last.set(r.agent_id ?? `${r.track ?? '?'}|${r.time}`, r);
  }
  const points = [...last.values()]
    .filter((r) => inWindow.has(TK.dayFor(r.time, tz)) && num(r.context?.end) > 0)
    .map((r) => ({ track: r.track ?? null, end: Number(r.context.end) }))
    .sort((a, b) => a.end - b.end);
  const byTask = new Map(queue?.tasks?.map((o) => [o.id, o]) ?? []);
  const contextOf = new Map();
  for (const p of points) {
    const id = p.track ? TK.taskIdFor(p.track, (x) => byTask.has(x)) : null;
    if (id) contextOf.set(id, Math.max(contextOf.get(id) ?? 0, p.end));
  }

  const expensive = CE.taskTotals({ queue, events, since: from })
    .filter((x) => x.usd > 0)
    .slice(0, EXPENSIVE)
    .map((x) => ({
      id: x.id,
      class: x.class,
      usd: round(x.usd, 2),
      fix_rounds: byTask.get(x.id)?.cost?.phases?.fix_rounds ?? ES.fixRounds(byTask.get(x.id)),
      context_max: contextOf.get(x.id) ?? null,
    }));

  return {
    tokenMix: [...mix.values()].map((m) => ({
      day: m.day,
      input: round(m.input, 2),
      output: round(m.output, 2),
      cache_read: round(m.cache_read, 2),
      cache_write: round(m.cache_write, 2),
    })),
    cacheWriteShare: mixSum > 0 ? round((mixTotal.cache_write / mixSum) * 100) : null,
    phases: phaseList,
    fixShare: phaseSum > 0 ? round((fixSum / phaseSum) * 100) : null,
    cacheExpiry: [...expiry.values()].map((e) => ({ day: e.day, count: e.count, usd: round(e.usd, 2) })),
    expensive,
    context: {
      cap,
      points,
      near: points.filter((p) => p.end > cap * NEAR_CAP).length,
    },
  };
}

/** How many tasks were running (started, not yet delivered or done) at `t`. */
function runningAt(tasks, t, now) {
  let n = 0;
  for (const o of tasks) {
    const a = Date.parse(o.started ?? '');
    if (!Number.isFinite(a) || a > t) continue;
    const end = Date.parse(o.delivered ?? '') || Date.parse(o.done ?? '') || (L.ACTIVE?.has?.(o.status) ? now : NaN);
    if (Number.isFinite(end) && end > t) n += 1;
  }
  return n;
}

/**
 * runningAt for many points in time over the same tasks (STATS-28D-SPEED-1): each task's start and end parsed once,
 * not once per gate row (seconds for a 28-day window on a long queue). `count(t)` gives what runningAt(tasks, t, now) gives.
 */
function runningCounter(tasks, now) {
  const spans = [];
  for (const o of tasks) {
    const a = Date.parse(o.started ?? '');
    if (!Number.isFinite(a)) continue;
    const end = Date.parse(o.delivered ?? '') || Date.parse(o.done ?? '') || (L.ACTIVE?.has?.(o.status) ? now : NaN);
    if (Number.isFinite(end)) spans.push(a, end);
  }
  return (t) => {
    let n = 0;
    for (let i = 0; i < spans.length; i += 2) if (spans[i] <= t && spans[i + 1] > t) n += 1;
    return n;
  };
}

/** p50 and p95 (nearest rank) of a list, or nulls. */
const spread = (xs) => ({ p50: S.percentile(xs, 50), p95: S.percentile(xs, 95), n: xs.length });

/** Section D: the machine (load rows, gate queue wait, gate time against concurrent tracks). */
function machineSection({ queue, gateRows, loadRows, days, tz, now }) {
  const inWindow = new Set(days);
  const load = new Map(days.map((d) => [d, { day: d, rows: 0, limited: 0, stopped: 0, min_free: null, samples: 0 }]));
  for (const r of loadRows ?? []) {
    const x = load.get(TK.dayFor(r.time, tz));
    if (!x) continue;
    const free = num(r.free_memory_pct);
    if (free != null) x.min_free = x.min_free == null ? free : Math.min(x.min_free, free);
    if (r.command === 'sample' || r.command === 'pulse') { // LG-1: a pulse round is a reading, not a start
      x.samples += 1;
      continue;
    }
    x.rows += 1;
    if (r.limited_by) x.limited += 1;
    if (r.stopped) x.stopped += 1;
  }
  const waits = new Map(days.map((d) => [d, []]));
  const buckets = { 1: [], 2: [], 3: [], '4+': [] };
  const durations = [];
  const running = runningCounter((queue?.tasks ?? []).filter((o) => o && !L.isExternalRow(o)), now);
  let lowestGateFree = null;
  for (const r of gateRows ?? []) {
    if (r?.event !== 'gate') continue;
    const day = TK.dayFor(r.time, tz);
    if (!inWindow.has(day)) continue;
    const w = num(r.wait_sec);
    if (w != null) waits.get(day).push(w);
    const free = num(r.min_free_memory_pct);
    if (free != null) lowestGateFree = lowestGateFree == null ? free : Math.min(lowestGateFree, free);
    const d = num(r.duration_s);
    if (!(d > 0) || r.timed_out) continue;
    durations.push(d);
    // The run started duration_s before its row; count the tracks running then (a base gate counts as 1).
    const at = Date.parse(r.time) - d * 1000;
    const n = Math.max(1, running(at));
    buckets[n >= 4 ? '4+' : String(n)].push(d);
  }
  const waitAll = [...waits.values()].flat();
  return {
    load: [...load.values()],
    lowestGateFree,
    gateWait: days.map((d) => ({ day: d, ...spread(waits.get(d)) })),
    waitAll: spread(waitAll),
    gateAll: spread(durations),
    byConcurrency: Object.entries(buckets).map(([tracks, xs]) => ({ tracks, ...spread(xs) })),
  };
}

/** Section C: gate health and the finding log. */
function qualitySection({ gateRows, findings, from, tasks = [], now = Date.now() }) {
  // ST-DATA-1: the gate rows of the window only (it read every row ever logged before).
  const h = GH.gateHealth(
    (gateRows ?? []).filter((r) => {
      const t = Date.parse(r?.time ?? '');
      return Number.isFinite(t) && t >= from;
    }),
  );
  const sources = new Map();
  let deferred = 0;
  let deferredFixed = 0;
  for (const f of findings ?? []) {
    if (!(Date.parse(f?.time ?? '') >= from)) continue;
    const src = String(f.caught_by ?? '?');
    const s = sources.get(src) ?? { source: src, H: 0, M: 0, L: 0 };
    if (s[f.severity] != null) s[f.severity] += 1;
    sources.set(src, s);
    if (f.disposition?.kind === 'task' || f.disposition?.kind === 'batch') {
      deferred += 1;
      if (f.fixed_by) deferredFixed += 1;
    }
  }
  const days = Math.round((now - from) / DAY_MS);
  const report = FST.stats({ findings, gateRows, tasks, now, days });
  return {
    gates: {
      runs: h.runs,
      minRuns: h.minRuns,
      commands: h.commands.slice(0, GATE_ROWS).map((c) => ({
        command: c.command,
        runs: c.runs,
        red: c.red,
        flaky: c.flaky,
        p50: c.p50,
        p95: c.p95,
      })),
      neverRed: h.neverRed.map((c) => c.command),
      flaky: h.commands.filter((c) => c.flaky > 0).length,
      // The files named flaky without a flaky command, and the gate layer counts (runs and acts outside a run).
      flakyFiles: h.flakyFiles,
      layers: h.layers,
    },
    findings: {
      sources: [...sources.values()].sort((a, b) => b.H + b.M + b.L - (a.H + a.M + a.L) || a.source.localeCompare(b.source)),
      deferred,
      deferredFixed,
    },
    // GF-2: the catch report over the tab's window; read only, 0 tokens (lib/findingStats.js has the friction note).
    catches: {
      days,
      lines: FST.lines(report, { top: CATCH_LINES }),
      numbers: catchNumbers({ report, health: h, findings, tasks, from, now, days }),
    },
  };
}

/**
 * STATS-QA-DATA-1: the catch report as numbers. H and M count apart from L everywhere (`low`), so many small findings
 * never hide the real ones.
 *   - stages: [{ stage, hm, low }] in pipeline order, "unknown" last;
 *   - onlyReview: the H and M rows and the CATCH_TOP largest classes ({ class, H, M, tasks: how many });
 *   - slipped: the H and M rows, the L rows apart, and CATCH_TOP items, H before M;
 *   - gates: silent = never red and never flaky over at least minRuns runs (gateHealth's MIN_RUNS) that really ran (a
 *     reused run says nothing); commands = the rows of the gate table with their catches and seconds per catch, null
 *     without a catch or without a measured time;
 *   - attribution: how many fix rounds name a reviewer, and the share of the rounds a reviewer may have caused
 *     (review_rounds; null without one: a red gate's round names no reviewer), so the view can say "not measured" instead of blaming a reviewer when the share is low.
 */
function catchNumbers({ report, health, findings, tasks, from, now, days }) {
  const stagesOf = (levels) =>
    new Map(FST.stats({ findings: (findings ?? []).filter((f) => levels.includes(f?.severity)), now, days }).stages.map((s) => [s.stage, s.n]));
  const hm = stagesOf(['H', 'M']);
  const low = stagesOf(['L']);
  const slipped = report.slipped.items.filter((x) => x.severity === 'H' || x.severity === 'M');
  const ran = new Map(report.gates.commands.map((c) => [c.command, c]));
  const rv = ES.reviewerStatistics({ tasks }, { from, to: now + 1 });
  return {
    stages: report.stages
      .map(({ stage }) => ({ stage, hm: hm.get(stage) ?? 0, low: low.get(stage) ?? 0 }))
      .filter((s) => s.hm + s.low > 0),
    onlyReview: {
      rows: report.onlyReview.rows,
      classes: report.onlyReview.classes.slice(0, CATCH_TOP).map((c) => ({ class: c.class, H: c.H, M: c.M, tasks: c.tasks.length })),
    },
    slipped: {
      rows: slipped.length,
      low: report.slipped.items.filter((x) => x.severity === 'L').length,
      items: [...slipped.filter((x) => x.severity === 'H'), ...slipped.filter((x) => x.severity === 'M')].slice(0, CATCH_TOP),
    },
    gates: {
      minRuns: health.minRuns,
      silent: health.neverRed.map((c) => c.command).filter((c) => (ran.get(c)?.runs ?? 0) >= health.minRuns),
      commands: health.commands.slice(0, GATE_ROWS).map(({ command }) => {
        const c = ran.get(command);
        return { command, runs: c?.runs ?? 0, catches: c?.catches ?? 0, secondsPerCatch: c?.seconds > 0 ? c.secondsPerCatch : null };
      }),
    },
    // Not rounded, so a view compares its limit with the exact share.
    attribution: { attributed: rv.attributed, fix_rounds: rv.fix_rounds, review_rounds: rv.review_rounds, share: rv.review_rounds ? rv.attributed / rv.review_rounds : null },
  };
}

/**
 * A gate or flakyGate row in the slim form the board server keeps (S3): the numbers and command names only, never the
 * error excerpts, so the server's memory stays low though gate rows are most of the time log.
 */
function slimGateRow(r) {
  if (r?.event === 'flakyGate') return { time: r.time, event: r.event, source: r.source ?? null, commands: r.commands ?? [] };
  // ST-DATA-1: a gate layer's act outside a run (lib/timeLogRows.js gateLayerRow), for gateHealth's layer counts.
  if (r?.event === 'gateLayer') return { time: r.time, event: r.event, layer: r.layer ?? null, source: r.source ?? null };
  const out = { time: r.time, event: 'gate', gates: r.gates ?? [], failed: r.failed ?? [], duration_s: r.duration_s };
  // sha: the commit the run checked, so "Gates run twice" (CI-1) finds the merge step's quick gates on a merge commit.
  // reused: a gate result reuse mark, so the catch report (lib/findingStats.js) counts those runs apart.
  // flaky_files, layers, clean (ST-DATA-1): gateHealth's flaky files, layer counts and red-then-green pairing read them;
  // kind: gateReuse (lib/gateReuse.js) counts per kind and skips a row without one.
  for (const k of ['durations', 'wait_sec', 'min_free_memory_pct', 'start_free_memory_pct', 'flaky', 'timed_out', 'sha', 'reused', 'flaky_files', 'layers', 'clean', 'kind'])
    if (r[k] != null) out[k] = r[k];
  return out;
}

// ---- Efficiency (EFF-0b, plans/efficiency-metrics-2026-12-06.md phase 0) ------------------------------------------
// One source for `ravenseat cost` (cli/cost.mjs) and the board's Statistics tab, so the two never disagree:
//   costFigures: the cost report's base figures for one window [from, to): USD per merged change
//     (costEstimate.perMergedChange), the orchestration overhead (eventStatistics.orchestrationOverhead), where the cost
//     went (costMeasures.breakdown with the unknown sources) and the flow figures (eventStatistics.flowStatistics). This
//     was inline in cli/cost.mjs.
//   efficiencyBlock: cost per accepted task (all in, and the direct median), first-pass acceptance, right first time,
//     lead time, orchestration overhead, owner interventions per task, reviewer hit rate, the build/review/fix split and
//     the UNLINKED share as its own line (never spread over the others). Each item has its number, the text to show,
//     tokens next to the $ where the time log has them, a one-line help (how it is computed and when it is an
//     estimate) and `estimate`. $ is list price from the tokens, not the invoice (owner question 4 of the plan).
//   efficiencyLines: the block as text lines for `ravenseat cost`.
// The window is EFFICIENCY_DAYS (28, the same as `ravenseat cost`, costEstimate.WINDOW_DAYS).

/** The Efficiency window (days): the same as `ravenseat cost`. */
const EFFICIENCY_DAYS = CE.WINDOW_DAYS;
const $ = (x) => `$${Number(x).toFixed(2)}`;
/** The four raw token kinds of a usage event's growth (timeCost.usageEvents), summed. */
const eventTokens = (h) => ['input', 'output', 'cache_read', 'cache_written'].reduce((s, k) => s + (Number(h?.tokens?.[k] ?? 0) || 0), 0);
/** Tokens as a short text: 950, 12.3k, 4.5M. */
function tokenText(n) {
  const x = Number(n) || 0;
  if (x >= 1e6) return `${round(x / 1e6, 1)}M tokens`;
  if (x >= 1e3) return `${round(x / 1e3, 1)}k tokens`;
  return `${Math.round(x)} tokens`;
}
/** Minutes as a short text: 45 min, 3.5 h, 2.1 d. */
function minutesText(min) {
  if (min == null) return '-';
  if (min < 60) return `${Math.round(min)} min`;
  if (min < 48 * 60) return `${round(min / 60, 1)} h`;
  return `${round(min / 1440, 1)} d`;
}
const pct = (x) => (x == null ? '-' : `${x} %`);

/**
 * The cost report's base figures over [from, to) (see the header). `rows` are the time log rows the flow and session
 * figures read; `sessionRows` (default rows) the rows for the orchestration overhead (the CLI leaves out the sessions
 * that worked in another repo); `events` = timeCost.usageEvents. `agentsBySession` is a Map session id -> Set of
 * agent ids, or a function (session ids) -> that Map, called once with the window's sessions. `baseGateOn`: is the base
 * gate on now (null = not known), for the flow figures.
 */
function costFigures({ queue, rows = [], sessionRows = null, events = [], from, to, plans = null, reviewerTypes = null, revertedCommits = new Set(), agentsBySession = new Map(), baseGateOn = null }) {
  const sRows = sessionRows ?? rows;
  const merged = CE.perMergedChange({ queue, events, from, to });
  const bySession =
    typeof agentsBySession === 'function'
      ? agentsBySession([...new Set(ES.sessionCosts(sRows, { from, to }).map((x) => x.session_id))])
      : agentsBySession;
  const orchestration = ES.orchestrationOverhead({
    rows: sRows,
    events,
    from,
    to,
    merged: merged.merged,
    trackUsd: merged.total_usd,
    agentsBySession: bySession ?? new Map(),
  });
  // Where the cost went (lib/costMeasures.js): the orchestrator as its own line, the unknown share by its source, and
  // the cost priced at the default model's price. The same window and events as the headline.
  const byId = new Set((queue?.tasks ?? []).map((o) => o.id));
  const inWindow = (events ?? []).filter((h) => {
    const t = Date.parse(h.time ?? '');
    return t >= from && t < to;
  });
  const breakdown = CM.breakdown({
    merged,
    orchestration,
    unknown: CM.unknownSources(inWindow, { exists: (id) => byId.has(id) }),
    assumedUsd: inWindow.filter((h) => h.assumed).reduce((x, h) => x + (Number(h.usd) || 0), 0),
  });
  const flow = ES.flowStatistics(queue, rows, { from, to, plans, reviewerTypes, revertedCommits, baseGateOn });
  return { merged, orchestration, breakdown, flow, bySession: bySession ?? new Map() };
}

// ---- COST-SAME-1: the main sessions that worked in another repo ----------------------------------------------------
/**
 * The bytes read per main transcript (its last ones) and per call. A fixed part, not the window: the verdict is then the
 * same for every window and for both readers, and a transcript of several hundred MB does not use up the whole budget.
 */
const REPO_READ_FILE = 32 * 1024 ** 2;
const REPO_READ_BUDGET = 256 * 1024 ** 2;
/** A verdict holds until the transcript has grown by this share (or got smaller). */
const REPO_REREAD_GROWTH = 0.1;

/**
 * The time log rows without the session rows of main sessions that worked in another repo (turnTools.otherRepoCheck):
 * the one filter behind the board's and `ravenseat cost`'s main session figures. A session whose transcript is gone,
 * unreadable or over the budget is kept and named in `unknown`. The one function here that reads files.
 * @param {{ rows: object[], from?: number, to?: number, reader: object, folder: string, roots: () => string[],
 *   neutral?: string[], cache?: Map<string, object> }} x  reader = eventStatistics.hostTranscripts; roots = the paths
 *   inside the project, asked only when a transcript is read; cache = the verdicts per file, kept by the caller
 * @returns {{ rows: object[], other: { session: string, root: string|null, outside: number, considered: number }[],
 *   unknown: string[], here: string[] }}
 */
function sessionRowsHere({ rows, from = -Infinity, to = Infinity, reader, folder, roots, neutral = [], cache = new Map() }) {
  const inWin = inWindowOf(from, to);
  const ids = new Set((rows ?? []).filter((r) => r?.event === 'session' && r.session_id && inWin(r.time)).map((r) => r.session_id));
  const verdicts = new Map();
  const files = [];
  for (const f of ids.size ? reader.listTranscripts(folder) : []) {
    if (!f.main || !ids.has(f.session)) continue;
    try {
      const st = fs.statSync(f.file);
      const kept = cache.get(f.file);
      if (kept && st.size >= kept.size && st.size <= kept.size * (1 + REPO_REREAD_GROWTH)) verdicts.set(f.session, kept.check);
      else files.push({ ...f, size: st.size, mtime: st.mtimeMs });
    } catch {
      // error-ignored: a transcript that vanished leaves its session in `unknown`
    }
  }
  if (files.length) {
    files.sort((a, b) => b.mtime - a.mtime);
    const inside = roots();
    const analyze = (f, start) => TT.otherRepoCheck(TK.analyzeTranscript(reader.readLines(f.file, { strict: true, start }), { detail: true }).detail, { roots: inside, neutral });
    const scan = { files: 0, bytes: 0, skipped: 0 };
    for (const { f, out } of TW.readEach(files, { from: -Infinity, maxFile: REPO_READ_FILE, budget: REPO_READ_BUDGET, scan, analyze })) {
      cache.set(f.file, { size: f.size, check: out });
      verdicts.set(f.session, out);
    }
  }
  const other = [...verdicts]
    .filter(([, v]) => v.other)
    .map(([session, v]) => ({ session, root: v.root, outside: v.outside, considered: v.considered }))
    .sort((a, b) => a.session.localeCompare(b.session));
  const away = new Set(other.map((o) => o.session));
  return {
    rows: away.size ? rows.filter((r) => !(r?.event === 'session' && away.has(r.session_id))) : (rows ?? []),
    other,
    unknown: [...ids].filter((id) => !verdicts.has(id)).sort(),
    here: [...verdicts.keys()].filter((id) => !away.has(id)),
  };
}

/** The paths inside the project: the main tree and its git worktrees (`git` = a runner that gives null on an error). */
function projectRoots(mainTree, git) {
  const roots = [mainTree];
  for (const l of String(git(['worktree', 'list', '--porcelain']) ?? '').split('\n')) if (l.startsWith('worktree ')) roots.push(l.slice(9).trim());
  return [...new Set(roots.filter(Boolean))];
}
/** The folders that say nothing about the repo: the temp folder and Claude's own. */
const neutralFolders = () => [require('node:os').tmpdir(), ...require('./clients/claude/folder.js').claudeDirs()];

/** One item of the block. */
const item = (key, label, value, text, help, { tokens = null, estimate = false, detail = null } = {}) => ({
  key,
  label,
  value,
  text,
  tokens,
  detail,
  help,
  estimate,
});

/**
 * The Efficiency block over [from, to) from costFigures' answer (see the header).
 * @returns {{ from: string, to: string, days: number, empty: boolean, items: object[] }}
 */
function efficiencyBlock({ queue, events = [], from, to, figures }) {
  const { merged: pm, orchestration: oh, breakdown: bd, flow } = figures;
  const tasks = (queue?.tasks ?? []).filter((o) => o && !L.isExternalRow(o));
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const inWin = (t) => Number.isFinite(t) && t >= from && t < to;
  const evIn = (events ?? []).filter((h) => inWin(Date.parse(h.time ?? '')));
  // The accepted tasks: the root tasks done in the window (a done fix task counts with the task it fixes), as
  // costEstimate.perMergedChange counts them.
  const accepted = tasks.filter((o) => o.status === 'done' && inWin(Date.parse(o.done ?? '')) && CE.rootOf(o, byId) === o);
  const measured = accepted.filter((o) => !o.cloud).length;
  const items = [];

  // 1a. Cost per accepted task, all in: all measured agent cost + the orchestrator's own session cost (own_usd when its rows carry it, so no subagent
  // is counted twice; eventStatistics.orchestrationOverhead) / accepted.
  const allUsd = (Number(pm.total_usd) || 0) + (Number(oh.usd) || 0);
  const allTokens = evIn.reduce((s, h) => s + eventTokens(h), 0);
  items.push(
    item(
      'costAllIn',
      'Cost per accepted task, all in',
      measured && allUsd > 0 ? round(allUsd / measured, 2) : null,
      !measured ? `no accepted task (${$(allUsd)} measured)` : allUsd > 0 ? `${$(allUsd / measured)} at list price` : 'not measured',
      'All measured cost in the window (agents, the orchestrator session\'s own cost without its subagents, unlinked work) / root tasks done in it; a fix task counts with the task it fixes. Estimate: $ is list price from the tokens, not the invoice.',
      {
        tokens: measured && allUsd > 0 ? `${tokenText(allTokens / measured)} (agents only)` : null,
        estimate: true,
        detail: allUsd > 0 ? `${$(allUsd)} / ${measured} accepted` : `${measured} accepted`,
      },
    ),
  );
  // 1b. Direct: the median of the accepted tasks' own total (all runs and fix tasks, costEstimate.taskTotals).
  const totals = new Map(CE.taskTotals({ queue, events }).map((r) => [r.id, r]));
  const own = accepted.map((o) => totals.get(o.id)).filter((r) => r && r.usd > 0);
  const medUsd = S.median(own.map((r) => r.usd));
  const medTok = S.median(own.map((r) => r.tokens ?? 0));
  const dayPriced = own.filter((r) => r.priced !== 'today').length;
  items.push(
    item(
      'costDirect',
      'Cost per accepted task, direct (median)',
      medUsd == null ? null : round(medUsd, 2),
      medUsd == null ? 'no accepted task with a measured cost' : `${$(medUsd)} at list price`,
      "The median of each accepted task's own cost: its track, fix rounds, continuations, reviewers and fix tasks, without the orchestrator or unlinked work. Estimate: list price from the tokens.",
      { tokens: medUsd == null || !(medTok > 0) ? null : tokenText(medTok), estimate: true, detail: `${own.length} task(s) measured` + (dayPriced ? `, ${dayPriced} at the price of its day` : '') },
    ),
  );
  // 2. First-pass acceptance and right first time (eventStatistics.flowStatistics).
  const fp = flow.firstPass;
  items.push(
    item(
      'firstPass',
      'First-pass acceptance',
      fp.rate_pct,
      fp.merged ? `${pct(fp.rate_pct)} (${fp.first_pass} of ${fp.merged})` : 'no merged task',
      'Merged tasks in the window with 0 fix rounds / all merged tasks (fix tasks not counted). Exact.',
    ),
  );
  const rft = flow.rightFirstTime;
  items.push(
    item(
      'rightFirstTime',
      'Right first time',
      rft.rate_pct,
      rft.merged ? `${pct(rft.rate_pct)} (${rft.right} of ${rft.merged})` : 'no merged task',
      'Merged tasks with no fix round, QA deviation, reopen or post-merge defect (revert, fix task or finding that names it) / merged tasks. Exact for the defects someone linked.',
    ),
  );
  // 3. Lead time: added to done, p50 and p85 (queueStatistics percentile, nearest rank).
  const leads = accepted.map((o) => S.minutesBetween(o.added_at, o.done)).filter((x) => x != null);
  const p50 = S.percentile(leads, 50);
  const p85 = S.percentile(leads, 85);
  items.push(
    item(
      'leadTime',
      'Lead time',
      p50,
      leads.length ? `p50 ${minutesText(p50)}, p85 ${minutesText(p85)}` : 'no accepted task with an added time',
      'From added to done for the accepted tasks: the median (p50) and p85 by nearest rank. Exact.',
      { detail: `${leads.length} task(s)` },
    ),
  );
  // 4. Orchestration overhead (the status line's session rows, net of the subagents the session started).
  items.push(
    item(
      'overhead',
      'Orchestration overhead',
      oh.sessions ? oh.usd : null,
      oh.sessions
        ? `${$(oh.usd)} at list price` + (oh.share_pct != null ? `, ${oh.share_pct} % of track cost + overhead` : '') +
            (oh.usd_per_merged != null ? `, ${$(oh.usd_per_merged)} per merged change` : '')
        : 'no session rows yet',
      'The orchestrator sessions\' cost from the status line, minus the subagents they started, as a share of track cost + overhead. Estimate: the subtraction is not verified against the source. No session rows: the status line is not set up (ravenseat setup --settings).',
      { estimate: true, detail: oh.sessions ? `${oh.sessions} session(s)` : null },
    ),
  );
  // 5. Owner interventions per task (rightFirstTime: the owner's logged edits while the task ran).
  const perTask = rft.interventions_known ? round(rft.interventions / rft.interventions_known, 2) : null;
  items.push(
    item(
      'interventions',
      'Owner interventions per task',
      perTask,
      perTask == null ? 'unknown (no task with a known start and done)' : `${perTask} (${rft.interventions} in ${rft.interventions_known} task(s))`,
      "The owner's or the board's changelog entries that changed a merged task between its start and done / those tasks. Exact while the changelog still has the entries.",
    ),
  );
  // 6. Reviewer hit rate (eventStatistics.reviewerStatistics, part of the flow figures).
  const rv = flow.reviewers?.rows ?? [];
  const runs = rv.reduce((s, r) => s + r.runs, 0);
  const hits = rv.reduce((s, r) => s + r.with_findings, 0);
  const fixes = rv.reduce((s, r) => s + r.fixes, 0);
  const hitPct = runs ? round((hits / runs) * 100, 1) : null;
  items.push(
    item(
      'reviewerHit',
      'Reviewer hit rate',
      hitPct,
      runs ? `${pct(hitPct)} (${hits} of ${runs} runs found something, ${fixes} led to a fix round)` : 'no reviewer run measured',
      'Reviewer runs on tasks done in the window whose FINDINGS line had H+M+L above 0 / all reviewer runs; fix rounds are those the orchestrator attributed (resume --from). Exact.',
    ),
  );
  // 7. Build, review and fix round (the tasks' measured cost.phases, costMeasures.costPhases).
  const split = { build: 0, review: 0, fix: 0, tasks: 0 };
  for (const o of tasks) {
    const ph = o?.cost?.phases;
    if (o.status !== 'done' || !ph || !inWin(Date.parse(o.done ?? ''))) continue;
    split.build += num(ph.build) ?? 0;
    split.review += num(ph.review) ?? 0;
    split.fix += num(ph.fix) ?? 0;
    split.tasks += 1;
  }
  const splitSum = split.build + split.review + split.fix;
  const fixPct = splitSum > 0 ? round((split.fix / splitSum) * 100) : null;
  items.push(
    item(
      'split',
      'Build / review / fix',
      fixPct,
      split.tasks
        ? `${$(split.build)} / ${$(split.review)} / ${$(split.fix)} at list price (fix ${pct(fixPct)})`
        : 'no done task with a measured split',
      'The measured cost.phases of the tasks done in the window: reviewers are review, -r<N> rounds and SendMessage continuations after receive are fix, the rest build. Estimate: the SendMessage split and list price.',
      { estimate: true, detail: `${split.tasks} task(s)` },
    ),
  );
  // 8. The unlinked share, its own line: agent cost with no task id, against all measured cost.
  const all = (Number(bd.total_usd) || 0) + (Number(bd.orchestrator?.usd) || 0) + (Number(bd.other_sessions?.usd) || 0);
  const unlinked = Number(bd.parts?.unattributed) || 0;
  const share = all > 0 ? round((unlinked / all) * 100, 1) : null;
  const exists = (id) => byId.has(id) || (queue?.tasks ?? []).some((o) => o?.id === id);
  const unTokens = evIn.filter((h) => !(h.track && TK.taskIdFor(h.track, exists))).reduce((s, h) => s + eventTokens(h), 0);
  const top = bd.unknown?.reasons?.[0];
  items.push(
    item(
      'unlinked',
      'Unlinked cost',
      share,
      all > 0 ? `${pct(share)} (${$(unlinked)} of ${$(all)} at list price)` : 'no cost measured',
      'Agent cost whose label names no queue task / all measured cost (agents and main sessions). Kept on its own line, never spread over the tasks. Estimate: list price.',
      { tokens: all > 0 ? tokenText(unTokens) : null, estimate: true, detail: top ? `most: ${top.reason}, ${top.agents} agent(s)` : null },
    ),
  );

  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    days: Math.round((to - from) / 86_400_000),
    empty: !accepted.length && !evIn.length && !oh.sessions,
    items,
  };
}

/** The Efficiency block as text lines for `ravenseat cost` (the same texts as the board). */
function efficiencyLines(b, label) {
  if (b.empty) return [`Efficiency (${label}): no task accepted and no cost measured in the window.`];
  return [
    `Efficiency (${label}; $ at list price):`,
    ...b.items.map(
      (x) => `  ${x.label}: ${x.text}` + (x.tokens ? ` · ${x.tokens}` : '') + (x.detail ? ` (${x.detail})` : ''),
    ),
  ];
}

/**
 * The Efficiency block for the board over the last EFFICIENCY_DAYS days, the same window and inputs as `ravenseat cost`.
 * An error leaves only this block out ({ error }), so the other sections still show.
 */
function efficiencySection({ queue, eventRows, sessionRows = null, events, now, efficiency = {} }) {
  try {
    const from = now - EFFICIENCY_DAYS * DAY_MS;
    const to = now + 1;
    const figures = costFigures({
      queue,
      rows: eventRows ?? [],
      sessionRows,
      events,
      from,
      to,
      plans: efficiency.plans ?? null,
      reviewerTypes: efficiency.reviewerTypes ?? L.REVIEWER_TYPES,
      revertedCommits: efficiency.revertedCommits ?? new Set(),
      agentsBySession: efficiency.agentsBySession ?? new Map(),
    });
    return efficiencyBlock({ queue, events, from, to, figures });
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}

/**
 * BR-3: fix rounds per accepted task by brief set over the last EFFICIENCY_DAYS days (the "before" data is the same
 * window). Accepted as in efficiencyBlock (root tasks done in the window; a fix task counts with the task it fixes);
 * fix rounds as the flow figures count them (eventStatistics.fixRounds). The set is the task's `briefs` stamp
 * (lib/briefs.js stamp, written at start) without the versions: "before briefs" when the task has no stamp, "no brief"
 * when it was stamped with none. One row (key fixRoundsByBriefs) for the board's Brief effectiveness fold; no rows
 * without an accepted task, so the fold stays hidden. Small numbers: a signal, not proof.
 * @returns {{ groups: { set: string, tasks: number, rounds: number, per_task: number }[], rows: object[] }}
 */
function briefSetSection({ queue, now = Date.now() }) {
  const from = now - EFFICIENCY_DAYS * DAY_MS;
  const tasks = (queue?.tasks ?? []).filter((o) => o && !L.isExternalRow(o));
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const BEFORE = 'before briefs';
  const by = new Map();
  for (const o of tasks) {
    const t = Date.parse(o.done ?? '');
    if (o.status !== 'done' || !(t >= from && t <= now) || CE.rootOf(o, byId) !== o) continue;
    const set = !Array.isArray(o.briefs)
      ? BEFORE
      : [...new Set(o.briefs.map((b) => String(b).split('@')[0]))].sort().join('+') || 'no brief';
    const g = by.get(set) ?? { set, tasks: 0, rounds: 0 };
    g.tasks += 1;
    g.rounds += ES.fixRounds(o);
    by.set(set, g);
  }
  const groups = [...by.values()]
    .map((g) => ({ ...g, per_task: round(g.rounds / g.tasks, 2) }))
    .sort((a, b) => (b.set === BEFORE) - (a.set === BEFORE) || b.tasks - a.tasks || (a.set < b.set ? -1 : a.set > b.set ? 1 : 0));
  if (!groups.length) return { groups, rows: [] };
  const text = groups.map((g) => `${g.set} ${g.per_task} (${g.tasks} task${g.tasks === 1 ? '' : 's'})`).join(' · ');
  return {
    groups,
    rows: [
      {
        key: 'fixRoundsByBriefs',
        label: 'Fix rounds per task by brief set',
        text,
        help: `Fix rounds per accepted task over the last ${EFFICIENCY_DAYS} days, by the briefs the mission had (stamped at start). "before briefs": started before the stamp. Fewer than about 15 tasks in a set is a signal, not proof.`,
      },
    ],
  };
}

/**
 * ST-DATA-1: the orchestrator's own cost over the tab's window: the whole lib/costMeasures.js orchestratorSplit answer
 * (by kind, pulse turns and USD, share, per merged task) with a `state`: 'ok', 'empty' (no orchestrator session with
 * usage columns in the window) or 'error' ({ state, error } only). The board names the token and waiting charts
 * "subagents only" next to it.
 */
function orchestratorCost({ queue, rows, events, from, to }) {
  try {
    const merged = CE.perMergedChange({ queue, events, from, to }).merged;
    const split = CM.orchestratorSplit({ rows: rows ?? [], events, from, to, merged });
    return { ...split, state: split.sessions ? 'ok' : 'empty' };
  } catch (e) {
    return { state: 'error', error: String(e?.message ?? e) };
  }
}

// ---- STATS-INSIGHTS-2: the cost leaks the queue already logs -------------------------------------------------------
/** A mean, a rate or a percentile over fewer rows than this is null ("too few" on the board). */
const MIN_ROWS = 5;
/** The fix causes and the guard rules shown. */
const TOP_CAUSES = 3;
const TOP_RULES = 10;
const inWindowOf = (from, to) => (time) => {
  const t = Date.parse(time ?? '');
  return Number.isFinite(t) && t >= from && t < to;
};

/**
 * The measured cost of the tasks done in [from, to) by their number of fix rounds (0, 1, 2+): the tasks, their USD, the
 * mean (null under MIN_ROWS) and the share of the total; and the top causes of those fix rounds (lib/roundCause.js,
 * reason "fix" only: a continuation is no fix). A task counts with its own cost, not with its fix tasks.
 */
function fixBuckets({ queue, from, to }) {
  const inWin = inWindowOf(from, to);
  const tasks = (queue?.tasks ?? []).filter((o) => o?.status === 'done' && !o.cloud && !L.isExternalRow(o) && inWin(o.done) && CE.isMeasured(o.cost));
  const per = new Map(['0', '1', '2+'].map((b) => [b, { bucket: b, tasks: 0, usd: 0 }]));
  for (const o of tasks) {
    const n = ES.fixRounds(o) || num(o.cost.phases?.fix_rounds) || 0;
    const b = per.get(n >= 2 ? '2+' : String(n));
    b.tasks += 1;
    b.usd += num(o.cost.usd);
  }
  const total = [...per.values()].reduce((s, b) => s + b.usd, 0);
  const causes = require('./roundCause.js')
    .causeSummary(tasks.map((o) => ({ id: o.id, resumed: (o.resumed ?? []).filter((r) => r?.reason === 'fix') })))
    .sort((a, b) => b.rounds - a.rounds)
    .slice(0, TOP_CAUSES)
    .map((c) => ({ cause: c.cause, rounds: c.rounds, tasks: c.tasks }));
  return {
    tasks: tasks.length,
    rows: [...per.values()].map((b) => ({
      bucket: b.bucket,
      tasks: b.tasks,
      usd: round(b.usd, 2),
      mean_usd: b.tasks >= MIN_ROWS ? round(b.usd / b.tasks, 2) : null,
      share_pct: total > 0 ? round((b.usd / total) * 100) : null,
    })),
    causes,
  };
}

/**
 * How a build agent starts, per role, the earlier half of [from, to) against the later half: the tool calls before its
 * first file change (p50, p90) and the context it starts with (median tokens). One reading per agent, its last row (the
 * rows are cumulative). A figure over fewer than MIN_ROWS agents is null; `agents` counts all of the half's agents.
 */
function buildStart({ rows, from, to }) {
  const inWin = inWindowOf(from, to);
  const last = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'done' || !TK.isBuildAgent(r.agent_type) || !inWin(r.time)) continue;
    const k = r.agent_id ?? `${r.track ?? '?'}|${r.time}`;
    const at = new Date(r.time).getTime(); // a valid time: inWin took it
    if (!last.has(k) || at >= last.get(k).at) last.set(k, { at, r });
  }
  const mid = from + (to - from) / 2;
  const figures = (list) => {
    const calls = list.map(({ r }) => num(r.call_for_first_change)).filter((x) => x != null);
    const starts = list.map(({ r }) => num(r.context?.start)).filter((x) => x > 0);
    const enough = calls.length >= MIN_ROWS;
    return {
      agents: list.length,
      calls_p50: enough ? S.percentile(calls, 50) : null,
      calls_p90: enough ? S.percentile(calls, 90) : null,
      context_start: starts.length >= MIN_ROWS ? Math.round(S.median(starts)) : null,
    };
  };
  const roles = new Map();
  for (const x of last.values()) roles.set(x.r.agent_type, [...(roles.get(x.r.agent_type) ?? []), x]);
  return [...roles.entries()]
    .map(([role, list]) => ({
      role,
      agents: list.length,
      earlier: figures(list.filter((x) => x.at < mid)),
      later: figures(list.filter((x) => x.at >= mid)),
    }))
    .sort((a, b) => b.agents - a.agents || a.role.localeCompare(b.role));
}

/**
 * The file adds during a track (time log "files-added") against the automatic grants ("files-auto-granted") per day, as
 * logged rows: one add of three files is one. Only the days with either, the newest first.
 */
function filesAddedPerDay({ fileRows, days, tz }) {
  const per = new Map(days.map((d) => [d, { day: d, added: 0, granted: 0 }]));
  for (const r of fileRows ?? []) {
    const x = per.get(TK.dayFor(r?.time, tz));
    if (!x) continue;
    if (r.event === 'files-added') x.added += 1;
    else if (r.event === 'files-auto-granted') x.granted += 1;
  }
  const rows = [...per.values()].filter((x) => x.added + x.granted > 0).reverse();
  return { rows, added: rows.reduce((s, r) => s + r.added, 0), granted: rows.reduce((s, r) => s + r.granted, 0) };
}

/** The guard decisions per rule from `from` (ms) on, the TOP_RULES most frequent first ({ rule, deny, ask }); [] without any. */
function guardRules(rows, { from = null } = {}) {
  const { EVENTS } = require('./guardLog.js');
  const inWin = inWindowOf(from ?? -Infinity, Infinity);
  const per = new Map();
  for (const r of rows ?? []) {
    const kind = r?.event === EVENTS.deny ? 'deny' : r?.event === EVENTS.ask ? 'ask' : null;
    if (!kind || !inWin(r.time)) continue;
    const rule = String(r.rule || 'no rule logged');
    const x = per.get(rule) ?? { rule, deny: 0, ask: 0 };
    x[kind] += 1;
    per.set(rule, x);
  }
  return [...per.values()].sort((a, b) => b.deny + b.ask - (a.deny + a.ask) || a.rule.localeCompare(b.rule)).slice(0, TOP_RULES);
}

/**
 * The effort levels inside each task class (costMeasures.splitBy by effort), never across classes: high effort runs the
 * hard classes, so a sum over them compares the tasks, not the effort. `rows`: class, effort, tasks, USD per task and
 * fix rounds per task (null under MIN_ROWS). `not_comparable`: the classes without two known levels of MIN_ROWS tasks.
 */
function effortByClass({ queue, rows, from }) {
  try {
    const split = CM.splitBy({ queue, rows: rows ?? [], isReviewer: (t) => L.REVIEWER_TYPES.includes(t), key: 'effort', from });
    const order = (c) => (S.CLASSES.includes(c) ? S.CLASSES.indexOf(c) : S.CLASSES.length);
    const list = split.groups
      .map((g) => ({
        class: g.class,
        effort: g.value,
        tasks: g.tasks,
        usd_per_task: g.tasks >= MIN_ROWS ? round(g.usd / g.tasks, 2) : null,
        fix_rate: g.tasks >= MIN_ROWS ? round(g.fix_rounds / g.tasks, 2) : null,
      }))
      .sort((a, b) => order(a.class) - order(b.class) || a.class.localeCompare(b.class) || b.tasks - a.tasks || a.effort.localeCompare(b.effort));
    const known = (c) => list.filter((r) => r.class === c && r.effort !== 'unrecorded' && r.tasks >= MIN_ROWS).length;
    return {
      state: list.length ? 'ok' : 'empty',
      rows: list,
      not_comparable: [...new Set(list.map((r) => r.class))].filter((c) => known(c) < 2),
    };
  } catch (e) {
    return { state: 'error', error: String(e?.message ?? e), rows: [], not_comparable: [] };
  }
}

/**
 * What thinking costs per agent type in [from, to): { type: { usd, pct } }, `pct` of the type's own whole cost. Only the
 * events that record the output split count, in both numbers, as the thinking share of output does. Each event's output
 * USD is split by its thinking tokens. `types`: the type of an event without one (costMeasures.agentTypesFromQueue).
 */
function thinkingCost(events, { from, to, types = null }) {
  const inWin = inWindowOf(from, to);
  const per = new Map();
  for (const h of events ?? []) {
    if (!h?.output_split || !inWin(h.time)) continue;
    const type = (h.type && h.type !== 'unknown' ? h.type : types?.get(h.agent)) ?? 'unknown';
    const p = per.get(type) ?? { usd: 0, all: 0 };
    const out = num(h.tokens?.output) ?? 0;
    if (out > 0) p.usd += kindCost(h).output * Math.min(1, (num(h.output_split.thinking) ?? 0) / out);
    p.all += num(h.usd) ?? 0;
    per.set(type, p);
  }
  return Object.fromEntries([...per].map(([type, p]) => [type, { usd: round(p.usd, 2), pct: p.all > 0 ? round((p.usd / p.all) * 100) : null }]));
}

/**
 * All sections for the board.
 * @param {{ queue: object, rows: object[], eventRows?: object[], gateRows?: object[], loadRows?: object[],
 *   findings?: object[], observed?: object|null, cap?: number, statistics: object, now?: number, tz?: string,
 *   efficiency?: { plans?: object|null, reviewerTypes?: string[], revertedCommits?: Set<string>,
 *   agentsBySession?: Map<string, Set<string>>|((ids: string[]) => Map<string, Set<string>>) } }} input
 *   `statistics` is queueStatistics.statistics' answer (inOutPerDay and responseTime are read from it); `eventRows`
 *   are the time log's flow and session rows for the Efficiency block (default `rows`); `efficiency` its other inputs
 *   (the plan register for the findings' causes, the reviewer types, the reverted merge commits, the subagents per session).
 *   `costQueue` (ST-DATA-1): the queue for the cost figures (lib/costMeasures.js measuredQueue), default `queue`;
 *   `cost.orchestrator` is orchestratorCost over the session rows in `eventRows`
 *   `fileRows` (STATS-INSIGHTS-2): the time log's files-added and files-auto-granted rows, for `filesAdded`
 *   `sessionRows` (COST-SAME-1): the rows for the main sessions' cost, without the sessions that worked in another repo
 *   (sessionRowsHere), default `eventRows`; every saved task cost is taken at today's prices (costEstimate.repricedQueue)
 */
function sections({ queue, costQueue = null, rows, eventRows = null, sessionRows = null, gateRows = [], loadRows = [], fileRows = [], findings = [], observed = null, cap = S.CONTEXT_CAP, statistics, plans = null, efficiency = {}, now = Date.now(), tz = TK.TZ, windowDays = S.WINDOW_DAYS }) {
  // ST-B: the page's window (7, 14 or 28 days); Efficiency keeps its own EFFICIENCY_DAYS (ravenseat cost parity).
  const win = S.windowOf(windowDays);
  const days = S.daysBackward(now, win, tz);
  const events = TK.usageEvents(rows ?? [], tz);
  // ST-DATA-1: the cost figures read the measured queue (lib/costMeasures.js measuredQueue), the rest the whole queue.
  const cq = CE.repricedQueue(costQueue ?? queue, events);
  const sRows = sessionRows ?? eventRows ?? rows;
  return {
    windowDays: win,
    efficiency: efficiencySection({ queue: cq, eventRows: eventRows ?? rows, sessionRows: sRows, events, now, efficiency }),
    top: topFigures({
      queue,
      costQueue: cq,
      events,
      rows: sRows,
      inOutPerDay: statistics?.inOutPerDay,
      responseTime: statistics?.keyFigures?.responseTime,
      observed,
      now,
      windowDays: win,
      growing: statistics?.keyFigures?.growing ?? null,
    }),
    cost: {
      ...costSection({ queue: cq, rows, events, days, cap, tz, now }),
      orchestrator: orchestratorCost({ queue: cq, rows: sRows, events, from: now - win * DAY_MS, to: now + 1 }),
      // STATS-INSIGHTS-2: what fix rounds cost, how build agents start, and effort inside each class.
      fixBuckets: fixBuckets({ queue: cq, from: now - win * DAY_MS, to: now + 1 }),
      buildStart: buildStart({ rows, from: now - win * DAY_MS, to: now + 1 }),
      effortByClass: effortByClass({ queue: cq, rows, from: now - win * DAY_MS }),
    },
    filesAdded: filesAddedPerDay({ fileRows, days, tz }),
    machine: machineSection({ queue, gateRows, loadRows, days, tz, now }),
    quality: qualitySection({ gateRows, findings, from: now - win * DAY_MS, tasks: queue?.tasks ?? [], now }),
    // BR-3: the Brief effectiveness fold (board/statistics.js briefFold); EFFICIENCY_DAYS like the Efficiency block.
    briefs: briefSetSection({ queue, now }),
    // PG-6 (lib/planPostCheck.js): the built plans against their estimates. Only when the caller passes the register
    // ({ entries, measureFor }) with plans.postCheck on; all time, not the window, since a plan spans weeks.
    ...(plans ? { plans: require('./planPostCheck.js').section({ entries: plans.entries ?? [], queue, events, measureFor: plans.measureFor }) } : {}),
  };
}

module.exports = {
  NEAR_CAP,
  WAIT_WARN_MEDIAN_MIN,
  WAIT_WARN_OLDEST_MIN,
  compactWindow,
  openQuestions,
  weekQuota,
  fiveHourQuota,
  orchestratorCost,
  briefSetSection,
  fixBuckets,
  buildStart,
  filesAddedPerDay,
  guardRules,
  effortByClass,
  thinkingCost,
  runningAt,
  runningCounter,
  slimGateRow,
  sections,
  EFFICIENCY_DAYS,
  costFigures,
  sessionRowsHere,
  projectRoots,
  neutralFolders,
  efficiencyBlock,
  efficiencyLines,
  tokenText,
  minutesText,
};
