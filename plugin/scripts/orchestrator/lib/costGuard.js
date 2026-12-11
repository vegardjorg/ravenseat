// =============================================================
// costGuard.js: the threshold logic for the cost guard. See docs/orchestration.md.
//
// When the usage of a running track passes FACTOR (3) x the average cost for its class (finished tasks with measured cost
// over the last 7 days, the same numbers as `queue.mjs cost --since 7d`), the orchestrator is notified, and the track gets
// a short message to wrap up or deliver PARTIAL. No automatic stop.
// While a class has fewer than MIN_N (3) such tasks, the baseline is the task's own calibrated cost estimate
// (lib/costEstimate.js calibratedCost, the class default without measured data), at the same FACTOR, so the first
// runaway track of a class is named too. Every notice says which baseline it used.
//
// The measurement is the same as `queue.mjs set <id> done` and `cost measure`: usage from the agent transcripts, priced
// with timeCost.costUsd and summed with queueLogic.sumCost. The difference is that agents still running do not have
// any "done" row in the time log yet (the start row has the agent id as track label), so `liveAgents` includes the
// start rows as candidates; the caller (hook-context.mjs) keeps an uncertain candidate only when the mission in
// the transcript mentions the task id (queueLogic.mentionsTask), as in queue.mjs.
//
// Settings (COST-OPT, owner 10.12; `settings` below): costGuard.mode 'notify' (default) or 'off' (no measurement, no
// notice, no log row), costGuard.factor (default FACTOR). A track that has delivered never gets a notice.
//
// Pure logic (no file I/O), tested in lib/__tests__/costGuard.test.ts.
// =============================================================
const TK = require('./timeCost.js');

// The factor is 3, not 2: with 2x many tracks are wrapped up with little work left; the goal is to catch a runaway session.
// Each notice is logged in <dataFolder>/cost-guard-log.jsonl (cost-guard-statistics.mjs), so the threshold can be
// calibrated on data.
const FACTOR = 3;
/** Minimum number of finished tasks in the class before the average is used as threshold (one outcome is not an average). */
const MIN_N = 3;
/** How often the hook measures (reading transcripts is expensive); COST_GUARD_INTERVAL_MIN overrides. */
const INTERVAL_MS = 10 * 60_000;
const SINCE_MS = 7 * 86_400_000;
const CLASSES = ['K', 'D', 'D+', 'U'];
/** The agent types that work on a task: track, track-d, the fixed reviewers and the helper agents (lib/queueHelpers.js). */
const taskAgentTypes = () => require('./queueLogic.js').TASK_AGENT_TYPES;

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * The cost guard's settings from the config (COST-OPT, owner 10.12): costGuard.mode 'notify' (default, the notice as
 * before) or 'off' (no measurement, no notice, no log row), and costGuard.factor (default FACTOR). An unknown mode keeps
 * the notice and an unusable factor (not a number above 0) keeps FACTOR, so a typo never silently turns the guard off.
 * @returns {{ mode: 'notify'|'off', factor: number }}
 */
function settings(cfg) {
  const c = cfg?.costGuard ?? {};
  const f = c.factor == null || c.factor === '' ? Number.NaN : Number(c.factor);
  return { mode: c.mode === 'off' ? 'off' : 'notify', factor: Number.isFinite(f) && f > 0 ? f : FACTOR };
}

/** Has the track delivered? Status review or done, or `delivered` (the queue has seen its delivery while it still runs). */
const delivered = (m) => m?.delivered === true || m?.status === 'review' || m?.status === 'done';

/**
 * The class from the mission file: the table row "| Class | K (weight 1.0) ..." (the make-mission format), otherwise
 * "class D+" in the title line ("TRACK X (...; class K, estimate 60 min)"). null when none is recognized.
 */
function classFromMission(text) {
  const s = String(text ?? '');
  const table = s.match(/^\|\s*Class\s*\|\s*(D\+|[KDU])(?![A-Za-z0-9+])/m);
  if (table) return table[1];
  const free = s.match(/\bclass\s+(D\+|[KDU])(?![A-Za-z0-9+])/i);
  return free ? free[1].toUpperCase() : null;
}

/**
 * Average cost per class from queueLogic.costStatistics (perClass has n and sum usd).
 * @returns {Record<string, { average: number, n: number }>}
 */
function averagePerClass(stat) {
  const out = {};
  for (const k of stat?.perClass ?? []) {
    if (!k.n) continue;
    out[k.class] = { average: round2(Number(k.usd) / k.n), n: k.n };
  }
  return out;
}

/**
 * The agents that may belong to a running task, from the time log. `safe`: a row has the task's track label
 * (or a fix round, timeCost.taskIdFor). Otherwise a candidate when the type is a task agent, the label is unknown
 * (the agent id) and the agent started after `from`. `row` is the last "done" row with tokens (backup when
 * the transcript is missing), or null.
 * @returns {{ agent: string, type: string, safe: boolean, row: object|null }[]}
 */
function liveAgents(rows, id, { from = null } = {}) {
  const info = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id) continue;
    const t = Date.parse(r.time);
    const a = info.get(r.agent_id) ?? { first: t, type: null, track: new Set(), row: null };
    if (t < a.first) a.first = t;
    if (r.agent_type) a.type = require('./projectRoot.js').bareAgentType(r.agent_type);
    if (r.track) a.track.add(r.track);
    if (r.event === 'done' && r.tokens && (!a.row || t >= Date.parse(a.row.time))) a.row = r;
    info.set(r.agent_id, a);
  }
  const isId = (s) => s === id;
  const out = [];
  for (const [agent, a] of info) {
    const type = a.type ?? 'unknown';
    const labels = [...a.track];
    if (labels.some((s) => TK.taskIdFor(s, isId) === id)) {
      out.push({ agent, type, safe: true, row: a.row });
      continue;
    }
    // Another recognized label (not the agent id) means another task.
    if (labels.some((s) => !agent.startsWith(s))) continue;
    if (!taskAgentTypes().includes(type)) continue;
    if (from && a.first < Date.parse(from)) continue;
    out.push({ agent, type, safe: false, row: a.row });
  }
  return out;
}

/** Should the hook measure now? First time, or when the interval has passed since the previous measurement. */
function shouldMeasure(state, now, intervalMs = INTERVAL_MS) {
  const latest = Date.parse(state?.last_measured ?? '');
  return Number.isNaN(latest) || now - latest >= intervalMs;
}

/**
 * The baseline a running task is measured against, or null when there is none:
 *   1. the class average (baseline 'average') when the class has at least minN finished tasks with a cost above 0,
 *   2. otherwise the task's own estimate (baseline 'estimate'): the calibrated estimate from lib/costEstimate.js
 *      (calibratedCost, which falls back to the class default of the static model). This catches the first runaway
 *      track of a class, before the class has any history (red team scenario 18).
 * @returns {{ baseline: 'average'|'estimate', usd: number, n: number, basis: string|null }|null}
 */
function baselineFor(m, average, minN) {
  const s = average?.[m.class];
  if (s && s.n >= minN && s.average > 0) return { baseline: 'average', usd: s.average, n: s.n, basis: null };
  const e = m.estimate;
  if (e && Number(e.usd) > 0) return { baseline: 'estimate', usd: round2(Number(e.usd)), n: s?.n ?? 0, basis: e.basis ?? null };
  return null;
}

/**
 * The threshold logic. `measurements`: [{ id, class, usd, estimate? }] for running tasks, where `estimate` is the
 * task's calibrated cost estimate ({ usd, basis }, costEstimate.calibratedCost). `average`: averagePerClass. A track is
 * notified once (saved in `notified`) when usd > factor x its baseline (baselineFor: the class average when the class
 * has at least minN finished tasks, otherwise the task's own estimate). Tasks no longer running are removed from
 * `notified`, so a new run (fix round) can be notified again.
 * @returns {{ notices: { id: string, class: string, usd: number, baseline: 'average'|'estimate', average: number|null,
 *   estimate?: number, basis?: string|null, limit: number, n: number }[], notified: Record<string, { usd: number, time: string }> }}
 *   average is the class average (null on an estimate notice); n is the class's finished tasks in the window.
 */
function assess({
  measurements,
  average,
  notified = {},
  factor = FACTOR,
  minN = MIN_N,
  now = Date.now(),
}) {
  const activeOnes = new Set((measurements ?? []).map((m) => m.id));
  const newNotified = Object.fromEntries(
    Object.entries(notified ?? {}).filter(([id]) => activeOnes.has(id)),
  );
  const notices = [];
  for (const m of measurements ?? []) {
    // A track that has delivered is past the point a "wrap up" helps (COST-OPT: OF-1 was notified after delivery, 10.12).
    if (delivered(m)) continue;
    const b = baselineFor(m, average, minN);
    if (!b) continue;
    const limit = round2(factor * b.usd);
    if (!(Number(m.usd) > limit) || newNotified[m.id]) continue;
    const base = { id: m.id, class: m.class, usd: round2(Number(m.usd)), baseline: b.baseline };
    notices.push(
      b.baseline === 'average'
        ? { ...base, average: b.usd, limit, n: b.n }
        : { ...base, average: null, estimate: b.usd, basis: b.basis, limit, n: b.n },
    );
    newNotified[m.id] = { usd: round2(Number(m.usd)), time: new Date(now).toISOString() };
  }
  return { notices, notified: newNotified };
}

/** Where an estimate comes from, in words (costEstimate.calibratedCost basis). */
const BASIS_TEXT = { 'class+size': 'calibrated on the class and size', class: 'calibrated on the class', model: 'the class default' };

/** What the notice was measured against, in words: "the average for class K ($10)" or "its own estimate ($1.3, ...)". */
function baselineText(v) {
  if (v.baseline !== 'estimate') return `the average for class ${v.class} ($${v.average})`;
  const from = BASIS_TEXT[v.basis] ?? 'the estimate';
  return `its own estimate ($${v.estimate}, ${from}; class ${v.class ?? '?'} has fewer than ${MIN_N} finished tasks in 7 days)`;
}

/** The short message the orchestrator forwards to the track (SendMessage). `factor`: the one assess used (costGuard.factor). */
function trackMessage(v, factor = FACTOR) {
  return (
    `COST_GUARD ${v.id}: usage is $${v.usd}, over ${factor}x ${baselineText(v)}. ` +
    'Wrap up: finish what you are doing, commit, and deliver. If the task is not done, deliver PARTIAL with ' +
    'what remains in the report. Do not start new parts.'
  );
}

/** Hook output (systemMessage to the owner, additionalContext to the orchestrator), or null without notices. */
function hookText(notices, { factor = FACTOR } = {}) {
  if (!notices?.length) return null;
  const lines = notices.map((v) =>
    v.baseline === 'estimate'
      ? `${v.id} (${v.class ?? '?'}) $${v.usd} > ${factor}x its estimate $${v.estimate} (limit $${v.limit}; baseline: the task's estimate, ${BASIS_TEXT[v.basis] ?? 'the estimate'}, since the class has n=${v.n} finished last 7d, fewer than ${MIN_N})`
      : `${v.id} (${v.class}) $${v.usd} > ${factor}x average $${v.average} (limit $${v.limit}; baseline: the class average, n=${v.n} last 7d)`,
  );
  return {
    ...require('./clients/index.js').clientFor().hooks.message(`Cost guard: ${lines.join('; ')}.`),
    additionalContext:
      `[costGuard] ${notices.length} track(s) have passed ${factor}x their baseline (the average cost for their class, or the task's own estimate while the class has too little history): ${lines.join('; ')}. ` +
      'No automatic stop. Send each track this message with SendMessage (agent id from start/the time log): ' +
      notices.map((v) => `"${trackMessage(v, factor)}"`).join(' ') +
      ' Judge for yourself whether the track should be stopped or split.',
  };
}

module.exports = {
  FACTOR,
  MIN_N,
  INTERVAL_MS,
  SINCE_MS,
  CLASSES,
  settings,
  classFromMission,
  averagePerClass,
  liveAgents,
  shouldMeasure,
  baselineFor,
  assess,
  trackMessage,
  hookText,
};
