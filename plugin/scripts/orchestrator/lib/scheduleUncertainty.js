// =============================================================
// scheduleUncertainty.js: how sure the Timeline's plan is (roadmap TIDSLINJE T-C; plans: gantt investigation
// 2026-11-18, bolk C, section 6 and owner question 6). Pure but for withHistory and archiveNote (no clock of its
// own); never changes the queue.
//
// THE BAND (uncertainty): a Monte Carlo over the measured actual/estimate ratios. One run plays the queue forward with
// the real simulation (queueSchedule.schedule, so the order, the slots, the limits, depends_on and the night window are
// the queue's own), but each task's length is estimateWall x a ratio DRAWN from the measured ones instead of the median:
//   - the pool follows queueSchedule.durationFor: the class + size bucket with MIN_SAMPLE or more, else the class, else
//     all measured ratios together (a class without data still gets the spread the queue has shown);
//   - a running task draws only among the lengths longer than what it has already run (it is known to take at least
//     that); none longer: it ends now, as in the plan.
// After the runs, each focus step's end (its last task's end) gives P50 and P85 by the nearest rank (the percentile of
// queueStatistics, which queueForecast uses too). A band per STEP only: per task the spread is a factor 2 to 3, so a
// task keeps its one rough bar (owner question 6).
//   Too few measured tasks (fewer than MIN_SAMPLE in the 28-day window of costEstimate.js): no band, one line why.
//   Cost: one run is one schedule() (about 2 to 3 ms on the demo queue with 12 open tasks). runsFor caps the runs by
//   WORK_CAP / open tasks, between MIN_RUNS and RUNS. The ratio pools are worked out once per band (and once per day
//   played), and a finished task nothing open names is left out of the runs (playQueue), so the whole history costs
//   little more than the live queue. It can still take seconds: the board builds it in a worker thread, never on the
//   server's own (queue-board/data/statistics.mjs).
//   The pools are sorted, so the draws depend on the measured ratios only, never on where a task is stored (a task that
//   moves to the archive changes no date).
//
// AGREEMENT with queueForecast.js (investigation section 5: "no competitor"): both use the same 28-day window, the same
// floor of 5, the same seeded generator and seed and the same percentile. They still answer in two ways (tasks per
// day versus the order played forward), so the result carries the forecast's P85 date for the same tasks and `agree`:
// ok when the whole focus's P85 day is within a day of it, otherwise a sentence with both and why they differ.
//
// THE BACKTEST: replays past days from what queue.json records. For each of the last `days` days, at 12:00 UTC, the
// queue is rebuilt as it was (added before then; done before then is done; started before then is running; otherwise
// waiting; cancelled and proposed tasks and owner questions are left out, the focus too, since their history is not
// kept), the band is played with the ratios known then and the limits of TODAY (the old ones are not kept; the line says
// so), and the tasks open at that moment are the "step": its real finish is their last done time. A day counts when it
// had at least minTasks such tasks and enough measured tasks before it. byEnd = finished at or before the band's end
// (P85); late = after it. A step with a task that is STILL open is never byEnd: it is late when the tasks that did
// finish were late on their own, or when one open task is past both their band's end and its own P85 end; else the day is
// left out and the line says how many were (leftOut). No open task is judged with another one, so a task that never
// finishes can only lower the rate (dayVerdict). A still open task the play never starts (on hold, say) has no end and
// is not in the step. That gives the precision line "about N of 10 steps were done by the end of their band". Pure
// reading.
//
// THE HISTORY (withHistory): both need the finished tasks, and most of them are in the archive, so every caller joins it
// first. Only it and archiveNote read a file here.
//
// Used by lib/queueTimeline.js (GET /api/schedule) and cli/schedule.mjs (`ravenseat schedule`). Shown by
// queue-board/board/timeline.js. Tested in lib/__tests__/scheduleUncertainty.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const QARCH = require('./queueArchive.js');
const SC = require('./queueSchedule.js');
const F = require('./queueForecast.js');
const S = require('./queueStatistics.js');
const CE = require('./costEstimate.js');
const TK = require('./timeCost.js');
const L = require('./queueLogic.js');
const CL = require('./clients/index.js');
const { cfg } = require('./logic/base.js');

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** The calibration window and sample floor: costEstimate.js's (the same as queueForecast's WINDOW_DAYS and MIN_DONE). */
const WINDOW_DAYS = CE.WINDOW_DAYS;
const MIN_SAMPLE = CE.MIN_SAMPLE;
/** The seed: the board's forecast seed, so the same queue always gives the same band (and the payload version holds). */
const SEED = F.BOARD_SEED;
/** At most this many runs, at least MIN_RUNS, and at most WORK_CAP runs x open tasks (runsFor). */
const RUNS = 200;
const MIN_RUNS = 40;
const WORK_CAP = 6000;
/**
 * The backtest: days back, runs per day, the least tasks that make a step, the least checked days for a number. A day
 * with many tasks costs most (each run grows with the square of them), and the end of many tasks spreads less, so its
 * runs are cut to workCap / the tasks finished since, never below minRuns (backtestRuns).
 */
const BACKTEST = Object.freeze({ days: 14, runs: 40, minTasks: 3, minDays: 5, minRuns: 12, workCap: 1000 });
/** The statuses that are open (as in queueSchedule). */
const OPEN = new Set(['waiting', 'running', 'review', 'picked']);
const RUNNING = new Set(['running', 'review', 'picked']);

const percentile = S.percentile;
const iso = (ms) => new Date(ms).toISOString();
const msOf = (v) => {
  const x = Date.parse(v ?? '');
  return Number.isFinite(x) ? x : null;
};

/** The runs for a queue with `open` open tasks: RUNS, cut by WORK_CAP, never below MIN_RUNS. */
function runsFor(open) {
  const n = Math.max(1, Math.floor(Number(open) || 0));
  return Math.max(MIN_RUNS, Math.min(RUNS, Math.floor(WORK_CAP / n)));
}

/** The runs for one past day with `n` tasks to play (BACKTEST). */
const backtestRuns = (n) => Math.max(BACKTEST.minRuns, Math.min(BACKTEST.runs, Math.floor(BACKTEST.workCap / Math.max(1, n))));

/**
 * The line to show when the archive could not be read, else null (a missing one is no error: nothing archived yet).
 * `joined` is what queueArchive.withArchive made of `queue`: the live queue itself when nothing was joined, and only then
 * the archive is read again for the reason. The board shows the line, so a file in it is named from the data folder on
 * (queue-archive.json, or a month file in queue-archive), never by its full path.
 */
function archiveNote(queue, joined, folder) {
  const error = joined === queue && folder ? QARCH.load(folder).error : null;
  if (!error) return null;
  return (
    'The archive of finished tasks could not be read, so the dates and the likely range build only on the tasks still ' +
    `in the queue (${error.replaceAll(path.join(folder, path.sep), '')}).`
  );
}

/**
 * The queue with its archived tasks (queueArchive.withArchive), for the ratios and the past days, and archiveNote. An
 * archive that cannot be read gives the live queue.
 * @returns {{ queue: object, note: string|null }}
 */
function withHistory(queue, folder) {
  const joined = QARCH.withArchive(queue, folder);
  return { queue: joined, note: archiveNote(queue, joined, folder) };
}

/**
 * The pools to draw from: the ratio lists per bucket and class (queueSchedule.ratioSamples) and all of them together,
 * each sorted (the same draws whatever order the tasks are stored in).
 */
function poolsOf(queue, { now, windowDays = WINDOW_DAYS }) {
  const { perClass, perBucket } = SC.ratioSamples(queue, { now, windowDays });
  const all = [...perClass.values()].flat();
  for (const xs of [all, ...perClass.values(), ...perBucket.values()]) xs.sort((a, b) => a - b);
  return { perClass, perBucket, all };
}

/** The words of a text a task id can be (the whole text too), into `out`. */
function idWordsOf(v, out) {
  if (typeof v === 'string') {
    out.add(v);
    for (const w of v.split(/[^\w.+-]+/)) out.add(w);
  } else if (v && typeof v === 'object') for (const x of Object.values(v)) idWordsOf(x, out);
}

/**
 * The queue one run plays: a finished task stays only when something open, the focus or a project names it (a
 * dependency, a focus step) or it waits for a QA. The rest cannot change an end, and each run walked all of them for
 * every event (about 1,000 on a queue with its archive).
 */
function playQueue(queue) {
  const tasks = queue?.tasks ?? [];
  const closed = (o) => o?.status === 'done' || o?.status === 'cancelled';
  const named = new Set();
  idWordsOf([queue?.focus, queue?.projects], named);
  for (const o of tasks) {
    if (!o || closed(o)) continue;
    for (const [k, v] of Object.entries(o)) if (!HEAVY_TASK_KEYS.has(k)) idWordsOf(v, named);
  }
  return { ...queue, tasks: tasks.filter((o) => o && (!closed(o) || o.qa_status === 'waiting' || named.has(String(o.id)))) };
}

/**
 * The ratios one task's length is drawn from (`pick`, times `wall` minutes): the pool as durationFor picks its basis
 * (class + size, class, else all), a running task only among the lengths longer than it has run.
 */
function lengthsFor(pools, minSample, o, d, elapsed = 0) {
  const bucket = pools.perBucket.get(`${o?.class}/${CE.sizeBucket(o)}`) ?? [];
  const cls = pools.perClass.get(o?.class) ?? [];
  const pool = bucket.length >= minSample ? bucket : cls.length >= minSample ? cls : pools.all;
  const wall = d.wall > 0 ? d.wall : d.minutes;
  return { wall, pick: elapsed > 0 ? pool.filter((r) => wall * r > elapsed) : pool };
}

/** The drawn length of one task for queueSchedule's minutesOf (lengthsFor). */
function drawer(pools, minSample, rng) {
  return (o, d, elapsed = 0) => {
    const { wall, pick } = lengthsFor(pools, minSample, o, d, elapsed);
    if (!pick.length) return elapsed;
    const r = pick[Math.min(pick.length - 1, Math.floor(rng() * pick.length))];
    return Math.max(1, Math.round(wall * r));
  };
}

/** The key of a step (its index, or the title for the rest and the whole queue). */
const stepKey = (st) => (st.step != null ? `step:${st.step}` : `none:${st.title}`);

/** No measured ratio: every length in a play is drawn (drawer), so the medians are not worked out for it. */
const NO_MODEL = Object.freeze({ classes: {}, buckets: {} });

/**
 * The band played `runs` times with the ratios in `pools` (poolsOf): per step the drawn ends of its scheduled tasks (the
 * last one), and of the scored set. `started`: the scored ids that got an end in a run.
 * @returns {{ ends: Map<string, number[]>, steps: object[], whole: number[], scored: number[], started: Set<string> }}
 */
function play(queue, { now, tz, runs, seed, pools, quotaSlots = null, loadSlots = null, scoredIds = null, minSample = MIN_SAMPLE, host = null, config = null, responseTimes = null }) {
  const played = playQueue(queue);
  const rng = F.seededRandom(seed);
  const minutesOf = drawer(pools, minSample, rng);
  const resolvedHost = host ?? CL.currentHost();
  const resolvedConfig = config ?? cfg();
  const resolvedResponseTimes = Array.isArray(responseTimes) ? responseTimes : S.responseTimesOf(queue);
  const ends = new Map();
  const whole = [];
  const scored = [];
  const started = new Set();
  let steps = [];
  for (let i = 0; i < runs; i += 1) {
    const s = SC.schedule(played, {
      now,
      tz,
      model: NO_MODEL,
      quotaSlots,
      loadSlots,
      minutesOf,
      host: resolvedHost,
      config: resolvedConfig,
      responseTimes: resolvedResponseTimes,
    });
    if (i === 0) steps = s.steps;
    const byId = new Map(s.tasks.map((r) => [r.id, msOf(r.end)]));
    let wholeEnd = null;
    for (const st of s.steps) {
      const mine = s.tasks.filter((r) => (r.step ?? null) === (st.step ?? null)).map((r) => msOf(r.end));
      if (!mine.length) continue;
      const end = Math.max(...mine);
      const k = stepKey(st);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(end);
      // The whole focus: the focus steps (not the rest) when a focus applies, else the whole queue.
      if (st.step != null || st.title === 'the whole queue') wholeEnd = Math.max(wholeEnd ?? end, end);
    }
    if (wholeEnd != null) whole.push(wholeEnd);
    if (scoredIds) {
      let last = null;
      for (const id of scoredIds) {
        const end = byId.get(id);
        if (end == null) continue;
        started.add(id);
        last = Math.max(last ?? end, end);
      }
      if (last != null) scored.push(last);
    }
  }
  return { ends, steps, whole, scored, started };
}

/** "Tue 4 Nov" (queueForecast.dayText) for a moment, by its day in `tz`. */
const dayOf = (ms, tz) => TK.dayFor(iso(ms), tz);

/**
 * The band per focus step.
 * @param {object} queue the queue (not changed)
 * @param {{ now?: number, tz?: string, runs?: number, seed?: number, quotaSlots?: number|null, loadSlots?: number|null }} [option]
 * @returns {{ enough: boolean, reason: string|null, runs: number, sample: number, windowDays: number, minSample: number,
 *   steps: { step: number|null, stage: string|null, title: string, p50_end: string, p85_end: string }[],
 *   whole: { p50_end: string, p85_end: string }|null, forecast: object|null, agree: { ok: boolean, text: string|null } }}
 */
function uncertainty(queue, option = {}) {
  const now = option.now ?? Date.now();
  const tz = option.tz ?? TK.TZ;
  const pools = poolsOf(queue, { now });
  const base = { windowDays: WINDOW_DAYS, minSample: MIN_SAMPLE, sample: pools.all.length };
  if (pools.all.length < MIN_SAMPLE)
    return {
      ...base,
      enough: false,
      reason:
        `No band yet: ${pools.all.length} finished task${pools.all.length === 1 ? '' : 's'} with a measured time in the ` +
        `last ${WINDOW_DAYS} days, needs at least ${MIN_SAMPLE}.`,
      runs: 0,
      steps: [],
      whole: null,
      forecast: null,
      agree: { ok: true, text: null },
    };
  const open = (queue?.tasks ?? []).filter((o) => !L.isExternalRow(o) && OPEN.has(o.status)).length;
  const runs = Math.max(1, Math.floor(Number(option.runs) || runsFor(open)));
  const p = play(queue, {
    now,
    tz,
    runs,
    seed: option.seed ?? SEED,
    pools,
    quotaSlots: option.quotaSlots ?? null,
    loadSlots: option.loadSlots ?? null,
  });
  const steps = [];
  for (const st of p.steps) {
    const xs = p.ends.get(stepKey(st));
    if (!xs?.length) continue;
    steps.push({
      step: st.step ?? null,
      stage: st.stage ?? null,
      title: st.title,
      p50_end: iso(percentile(xs, 50)),
      p85_end: iso(percentile(xs, 85)),
    });
  }
  const whole = p.whole.length ? { p50_end: iso(percentile(p.whole, 50)), p85_end: iso(percentile(p.whole, 85)) } : null;
  // The throughput forecast for the same tasks (queueForecast with the board's seed), and whether the two agree.
  let forecast = null;
  let agree = { ok: true, text: null };
  try {
    const f = F.queueForecast(queue, { rng: F.seededRandom(F.BOARD_SEED), now, tz });
    forecast = { enough: f.enough, p50: f.p50?.date ?? null, p85: f.p85?.date ?? null, reason: f.reason ?? null };
    if (f.enough && f.p85 && whole) {
      const bandDay = dayOf(Date.parse(whole.p85_end), tz);
      const diff = (Date.parse(`${f.p85.date}T00:00:00Z`) - Date.parse(`${bandDay}T00:00:00Z`)) / DAY;
      if (Math.abs(diff) > 1)
        agree = {
          ok: false,
          text:
            `The Focus forecast (finished tasks per day) says 85 %: by ${F.dayText(f.p85.date)}; playing the order ` +
            `says by ${F.dayText(bandDay)}. The forecast counts quiet days; the band plays the queue as it is now. ` +
            'Neither counts new work.',
        };
    }
  } catch {
    forecast = null;
  }
  return { ...base, enough: true, reason: null, runs, steps, whole, forecast, agree };
}

/** The fields a play never reads, left out of its copies. */
const HEAVY_TASK_KEYS = new Set(['mission', 'attempts', 'review_items', 'changelog', 'cost']);

/**
 * The queue as it was at `t`, from what queue.json records: added before t; done before t stays done; started before
 * t is running; otherwise waiting. Cancelled, proposed and external tasks, owner questions and the focus are left out
 * (their history is not kept). Returns the copy, the tasks open at t that have been done since (scored) and the ids of
 * those that are still open (stillOpen); together they are the step to score.
 */
function slimTaskCopy(o0) {
  const o = {};
  for (const [k, v] of Object.entries(o0)) {
    if (!HEAVY_TASK_KEYS.has(k)) o[k] = v;
  }
  return o;
}

function asOf(queue, t) {
  const tasks = [];
  const scored = [];
  const stillOpen = [];
  for (const o0 of queue?.tasks ?? []) {
    if (!o0 || L.isExternalRow(o0)) continue;
    const added = msOf(o0.added_at) ?? msOf(o0.started);
    if (added == null || added > t) continue;
    const done = o0.status === 'done' ? msOf(o0.done) : null;
    if (o0.status === 'done' && done == null) continue;
    if (!(o0.status === 'done' || OPEN.has(o0.status))) continue;
    if (done != null && done <= t) {
      // Done before `t`: keep only the fields ratioModel/poolsOf/depends_on read (avoids deep-cloning blobs).
      tasks.push({
        id: o0.id,
        status: 'done',
        class: o0.class,
        content_min: o0.content_min,
        cloud: o0.cloud,
        estimate: o0.estimate,
        size: o0.size,
        added_at: o0.added_at,
        started: o0.started,
        done: o0.done,
        waiting_on: [],
      });
      continue;
    }
    const o = slimTaskCopy(o0);
    o.waiting_on = [];
    const started = msOf(o0.started);
    delete o.done;
    delete o.delivered;
    if (started != null && started <= t && (done != null || RUNNING.has(o0.status))) o.status = 'running';
    else {
      o.status = 'waiting';
      delete o.started;
      delete o.picked_at;
    }
    tasks.push(o);
    if (done != null) scored.push({ id: o.id, done });
    else stillOpen.push(o.id);
  }
  const src = queue ?? {};
  const copy = {
    projects: src.projects ?? {},
    question: src.question,
    night: src.night,
    limits: { ...(src.limits ?? {}) },
    resolved: Array.isArray(src.resolved) ? [...src.resolved] : [],
    tasks,
  };
  return { copy, scored, stillOpen };
}

/** The queue of a past day without the tasks that are still open today (a dependency on one of them goes too). */
function withoutOpen(copy, stillOpen) {
  if (!stillOpen.length) return copy;
  const gone = new Set(stillOpen);
  const tasks = copy.tasks
    .filter((o) => !gone.has(o.id))
    .map((o) => (Array.isArray(o.depends_on) ? { ...o, depends_on: o.depends_on.filter((id) => !gone.has(id)) } : o));
  return { ...copy, tasks };
}

/** The P85 end of one task that starts at `t` with nothing in its way (a running one: from its own start). */
function ownEnd(o, t, pools) {
  const started = o.status === 'running' ? msOf(o.started) : null;
  const elapsed = started == null ? 0 : (t - started) / MIN;
  const { wall, pick } = lengthsFor(pools, MIN_SAMPLE, o, SC.durationFor(o, NO_MODEL), elapsed);
  return pick.length ? (started ?? t) + wall * percentile(pick, 85) * MIN : t;
}

/**
 * One past day's verdict: 'byEnd', 'late', 'leftOut' (a task is still open and still has time), 'skipped' (nothing in
 * the step could start in the play) or null (fewer than minTasks in the step).
 *
 * Each part is judged on its own, so a stuck task can only make a day late, never take a late one out of the count or
 * put one in as on time: the finished tasks against the band played without the open ones, and each open task against
 * the later of that band's end and its own P85 end. In doubt that says late: the wait behind other open tasks is not
 * counted.
 * @param {{ now: number, t: number, pools: object, playFrom: (queue: object, ids: string[], runs?: number) =>
 *   { scored: number[], started: Set<string> } }} o playFrom plays a copy from that day
 */
function dayVerdict({ copy, scored, stillOpen }, { now, t, pools, playFrom }) {
  // One run says which open tasks can start at all; a blocked one has no end and is not in the step.
  const can = stillOpen.length ? playFrom(copy, stillOpen, 1).started : new Set();
  const open = copy.tasks.filter((o) => can.has(o.id));
  if (scored.length + open.length < BACKTEST.minTasks) return null;
  let end = t;
  if (scored.length) {
    const ends = playFrom(withoutOpen(copy, stillOpen), scored.map((x) => x.id)).scored;
    if (ends.length) {
      end = percentile(ends, 85);
      if (Math.max(...scored.map((x) => x.done)) > end) return 'late';
    } else if (!open.length) return 'skipped';
  }
  if (!open.length) return 'byEnd';
  return open.some((o) => now > Math.max(end, ownEnd(o, t, pools))) ? 'late' : 'leftOut';
}

/**
 * The backtest: how often the real finish of the tasks open at a past moment was inside the band or earlier.
 * @param {{ now?: number, tz?: string, days?: number, runs?: number, seed?: number }} [option]
 * @returns {{ enough: boolean, days: number, checked: number, byEnd: number, late: number, skipped: number,
 *   leftOut: number, rate: number|null, tenths: number|null, text: string }}
 */
function backtest(queue, option = {}) {
  const now = option.now ?? Date.now();
  const tz = option.tz ?? TK.TZ;
  const days = Math.max(1, Math.floor(Number(option.days) || BACKTEST.days));
  const fixedRuns = Math.floor(Number(option.runs) || 0);
  let checked = 0;
  let byEnd = 0;
  let skipped = 0;
  let leftOut = 0;
  const anchor = Math.floor(now / DAY) * DAY + 12 * 60 * MIN;
  const host = CL.currentHost();
  const config = cfg();
  for (let k = 1; k <= days; k += 1) {
    const t = anchor - k * DAY;
    if (t >= now) continue;
    const day = asOf(queue, t);
    if (day.scored.length + day.stillOpen.length < BACKTEST.minTasks) continue;
    // By the finished tasks only: a stuck one must not change the runs, and so the band, of a day.
    const dayRuns = fixedRuns > 0 ? fixedRuns : backtestRuns(day.scored.length);
    // Once per day played: the pools are the same for every run and for both plays of the day.
    const pools = poolsOf(day.copy, { now: t });
    if (pools.all.length < MIN_SAMPLE) {
      skipped += 1;
      continue;
    }
    const playFrom = (copy, scoredIds, runs = dayRuns) => play(copy, { now: t, tz, runs, seed: option.seed ?? SEED, pools, scoredIds, host, config });
    const verdict = dayVerdict(day, { now, t, pools, playFrom });
    if (verdict == null) continue;
    if (verdict === 'skipped') skipped += 1;
    else if (verdict === 'leftOut') leftOut += 1;
    else {
      checked += 1;
      if (verdict === 'byEnd') byEnd += 1;
    }
  }
  const open =
    leftOut > 0 ? `${leftOut} day${leftOut === 1 ? '' : 's'} left out: a task is still open and still has time` : null;
  const enough = checked >= BACKTEST.minDays;
  const rate = checked ? byEnd / checked : null;
  const tenths = enough ? Math.round(rate * 10) : null;
  return {
    enough,
    days,
    checked,
    byEnd,
    late: checked - byEnd,
    skipped,
    leftOut,
    rate: rate == null ? null : Math.round(rate * 100) / 100,
    tenths,
    text: enough
      ? `Backtest: about ${tenths} of 10 steps were done by the end of their band (${checked} past days checked, ` +
        `played with today's limits${open ? `; ${open}` : ''}).`
      : `No backtest yet: ${checked} past days could be checked, needs at least ${BACKTEST.minDays}${open ? ` (${open})` : ''}.`,
  };
}

module.exports = {
  WINDOW_DAYS,
  MIN_SAMPLE,
  SEED,
  RUNS,
  MIN_RUNS,
  WORK_CAP,
  BACKTEST,
  percentile,
  runsFor,
  backtestRuns,
  archiveNote,
  withHistory,
  playQueue,
  uncertainty,
  asOf,
  backtest,
};
