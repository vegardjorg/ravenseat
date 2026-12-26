// =============================================================
// planTolerance.js: plan tolerance, one owner question when a plan in flight passes its size or cost (TOL-1, owner
// decision 2026-12-07, recommendation 1 of plans/se-pm-frameworks-research-2026-12-07.md section 3.2). Source practice:
// PRINCE2 stage tolerance with an exception report, and the Shape Up circuit breaker.
//
// WHY: a plan grew past its size one "small" task at a time, and the overrun showed only after the plan was done
// (lib/planPostCheck.js). Now, while a plan has open tasks, its tasks plus fix rounds are measured against
// the factor (1.5) x its size in tracks (queuePlan.SIZE_TRACK), and its cost against the same factor x the median cost of
// the done plans of that size (only with at least MIN_PEERS such plans). The first time either passes, ONE owner question
// TOL-<plan> is registered: "Plan X has used 11 of 7 tracks. Continue (raise size), cut scope, or stop?". The plan's
// tasks that have not started wait on it (and so does a task added to the plan while it is open); running tasks finish.
//
// The question is the checkpoint's (lib/checkpoint.js toleranceQuestion), and so is the answer (checkpoint.ownerChoice,
// called by `ravenseat resolve`): Continue lets the held tasks start, Cut scope parks them for a rewrite, Stop parks them.
//
// Raising the size: the question's first choice names the size Continue raises to ("Continue (raise to XL)"), the
// smallest size (or, past XL, the number of tracks) whose tolerance the plan's use is under. Once the owner answers
// Continue, the plan is measured against that size; a later overrun past it asks again as TOL-<plan>.2, .3 and so on.
// Any other answer (Cut scope, Stop, an unclear or missing one) is no consent: the size stays as it was. The same overrun
// is still not asked about again: the plan first has to grow by one more tolerance margin ((factor - 1) x its size) past
// the use the question named (askedLimits). Nothing is written to the plan register: the raised size lives in the answered
// question, and a stored plan size is never changed behind the owner's back.
//
// The archive (FAULT-PLAN-2): finished tasks and answered questions leave queue.json (lib/queueArchive.js), so the callers
// pass `history`, the queue with its archive, and every read uses it: the plan's use and cost, the peers, the earlier
// answers and the ids used. Without an archive the queue alone is measured.
//
// The factor is fixed at 1.5 since SETTINGS-CUT-B2 (plans.tolerance retired).
//
// The parts:
//   toleranceSetup()               { factor: 1.5 }.
//   questionIds(queue, plan)       the TOL ids registered for a plan, in order.
//   baseline(entry, queue)         the size in tracks the plan is measured against now (raised by each Continue).
//   check(entry, queue, o)         the overrun, or null: { id, used, tracks, cost, costLimit, why, question }.
//   apply(queue, entry, o)         registers the question when check fires and holds the plan's unstarted tasks on an
//                                  open TOL question. Mutates the queue (the caller holds the lock).
//   applyForTasks(queue, ids, o)   the same for the plans of the given tasks; never throws (fail open).
//
// Pure apart from apply and applyForTasks, which change the queue they are given. Tested in
// lib/__tests__/planTolerance.test.ts.
// =============================================================
'use strict';

const P = require('./queuePlan.js');
const CP = require('./checkpoint.js');

const STANDARD = Object.freeze({ factor: 1.5 });
/** The fewest done plans of the same size before the cost test counts. */
const MIN_PEERS = 3;
/** The longest question id the queue takes (logic/questions.js QUESTION_ID_PATTERN). */
const ID_MAX = 40;
/** At most this many open tasks makes Continue the recommendation (the plan is close to done). */
const NEAR_DONE = 2;

const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The factor, fixed at 1.5 since SETTINGS-CUT-B2: plans.tolerance is retired (lib/queueConfig.js RETIRED_SETTINGS), so
 * a leftover value in queue.config.json changes nothing.
 */
function toleranceSetup() {
  return { factor: STANDARD.factor };
}

/** The question id of the n-th tolerance question of a plan: TOL-<plan>, then TOL-<plan>.2 and so on. */
function questionId(plan, n = 1) {
  if (typeof plan !== 'string' || !plan) return null;
  const id = `${CP.TOL_PREFIX}${plan}${n > 1 ? `.${n}` : ''}`;
  return id.length <= ID_MAX ? id : null;
}

/** The TOL ids registered for a plan, first to last. */
function questionIds(queue, plan) {
  if (typeof plan !== 'string' || !plan) return [];
  const re = new RegExp(`^${escape(CP.TOL_PREFIX + plan)}(?:\\.(\\d+))?$`);
  return Object.keys(queue?.question ?? {})
    .map((id) => {
      const m = id.match(re);
      return m ? { id, n: m[1] ? Number(m[1]) : 1 } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.n - b.n)
    .map((x) => x.id);
}

const answered = (queue, id) => (queue?.resolved ?? []).includes(id);

/** The answered TOL ids of a plan whose question text is not here: archived, and the archive is missing or unreadable. */
function unreadAnswers(queue, plan) {
  const ids = Object.fromEntries((queue?.resolved ?? []).map((id) => [id, true]));
  return questionIds({ question: ids }, plan).filter((id) => !Object.hasOwn(queue?.question ?? {}, id));
}

/** The id of the plan's next question: one past the highest number used, answered and archived ones included. */
function nextId(queue, plan) {
  const last = [...questionIds(queue, plan), ...unreadAnswers(queue, plan)].map((id) => Number(id.slice(questionId(plan).length + 1)) || 1);
  return questionId(plan, Math.max(0, ...last) + 1);
}

/** The tracks of a raise label ("XL" or "30 tracks"), or null. */
function labelTracks(label) {
  const s = String(label ?? '').trim();
  if (Object.hasOwn(P.SIZE_TRACK, s)) return P.SIZE_TRACK[s];
  const m = s.match(/^(\d+) tracks?$/);
  return m ? Number(m[1]) : null;
}

/** The smallest size (or, past XL, number of tracks) whose tolerance `used` is under: { label, tracks }. */
function raiseTo(used, factor) {
  for (const s of P.SIZES) if (used < factor * P.SIZE_TRACK[s]) return { label: s, tracks: P.SIZE_TRACK[s] };
  const tracks = Math.floor(used / factor) + 1;
  return { label: `${tracks} tracks`, tracks };
}

/**
 * Did the owner answer this question with Continue? Read with the rule that acts on the answer (checkpoint.ownerChoice);
 * the queue it gets has no tasks, so nothing is parked.
 */
function continued(queue, id) {
  return CP.ownerChoice({ question: queue.question }, id, queue?.resolutions?.[id]?.answer)?.action === 'continue';
}

/** The size in tracks a question's Continue choice names; a choice that was edited away: one step up from `tracks`. */
function offeredTracks(q, tracks) {
  const m = String(q?.choices?.[0] ?? '').match(/\(raise to ([^)]+)\)/);
  const t = m ? labelTracks(m[1]) : null;
  return t ?? (P.SIZES.map((s) => P.SIZE_TRACK[s]).find((x) => x > tracks) ?? tracks * 2);
}

/**
 * The size in tracks the plan is measured against now: its size (SIZE_TRACK), raised to the size the Continue choice
 * named by each question the owner answered with Continue. null for a plan without a size.
 */
function baseline(entry, queue) {
  const base = P.SIZE_TRACK[entry?.size];
  if (!base) return null;
  let tracks = base;
  for (const id of questionIds(queue, entry.id)) {
    if (!answered(queue, id) || !continued(queue, id)) continue;
    tracks = Math.max(tracks, offeredTracks(queue.question[id], tracks));
  }
  return tracks;
}

/**
 * Where the overruns the owner answered without Continue end: { tracks, cost }, 0 when there is none. Under it the overrun
 * is the one already asked about (running tasks still finish and cost); at it the plan has grown by one more tolerance
 * margin, which is a new overrun. The question's context says whether it asked about the tracks, the cost or both, and only
 * those limits move; a context that was edited away moves both. The use and cost are read from the text and the context;
 * one that was edited away: the tolerance of the size Continue offered. The margin is of the size the plan had when the
 * question was asked: a later Continue raises the baseline, not the limits of the answers before it. A Continue moves the
 * cost limit only when the cost it was asked about is past the limit of the raised size, or it would be asked again at once.
 * @param {{ base: number, factor: number, costFor: (tracks: number) => number }} o base: the plan's own size in tracks;
 *   costFor: the median cost in USD for a size in tracks (0 without a cost test)
 */
function askedLimits(queue, plan, { base, factor, costFor }) {
  const out = { tracks: 0, cost: 0 };
  let tracks = base; // raised by each Continue on the way, as in baseline
  for (const id of questionIds(queue, plan)) {
    if (!answered(queue, id)) continue;
    const q = queue.question[id];
    const usd = String(q?.context ?? '').match(/the cost USD (\d+(?:\.\d+)?) reaches/);
    if (continued(queue, id)) {
      tracks = Math.max(tracks, offeredTracks(q, tracks));
      // The size offered comes from the tracks, so the cost asked about can be past its limit already.
      if (usd && Number(usd[1]) >= factor * costFor(tracks)) out.cost = Math.max(out.cost, Number(usd[1]) + (factor - 1) * costFor(tracks));
      continue;
    }
    const used = String(q?.text ?? '').match(/ has used (\d+) of \d+ tracks/);
    const aboutTracks = / tracks \(tasks plus fix rounds\) reach /.test(String(q?.context ?? ''));
    const offered = offeredTracks(q, tracks);
    if (aboutTracks || !usd) out.tracks = Math.max(out.tracks, used ? Number(used[1]) + (factor - 1) * tracks : factor * offered);
    if (usd) out.cost = Math.max(out.cost, Number(usd[1]) + (factor - 1) * costFor(tracks));
    else if (!aboutTracks) out.cost = Math.max(out.cost, factor * costFor(offered));
  }
  return out;
}

/** The tasks plus fix rounds of a plan's queue tasks (as planPostCheck.planRow counts them). */
function usedTracks(list) {
  const { fixRounds } = require('./planPostCheck.js');
  return list.reduce((s, o) => s + 1 + fixRounds(o), 0);
}

/** The plan's cost in USD from a per-task map (planPostCheck.usdPerTask), or null without one. */
function planCost(list, usd) {
  if (!(usd instanceof Map)) return null;
  return list.reduce((s, o) => s + (Number(usd.get(o.id)) || 0), 0);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** The median cost of the done (built or verified) plans of a size, or null with fewer than MIN_PEERS of them. */
function peerMedian(entries, size, queue, usd) {
  if (!(usd instanceof Map)) return null;
  const tasks = queue?.tasks ?? [];
  const costs = [];
  for (const e of entries ?? []) {
    if (!e?.id || e.size !== size) continue;
    const m = P.derivedMaturity(e, tasks).maturity;
    if (m !== 'built' && m !== 'verified') continue;
    const c = planCost(P.queueTasksFor(e, tasks), usd);
    if (c > 0) costs.push(c);
  }
  return costs.length >= MIN_PEERS ? median(costs) : null;
}

/** The open TOL question of a plan (registered, not answered), or null. */
function openQuestion(queue, plan) {
  return questionIds(queue, plan).find((id) => !answered(queue, id)) ?? null;
}

/**
 * The overrun of a plan in flight, or null (off, no size, no open task, a question already open, under tolerance, the
 * overrun the owner already answered, or an id that would be too long).
 * @param {object} entry the plan entry
 * @param {object} queue the queue
 * @param {{ factor?: number, usd?: Map<string, number>|null, entries?: object[] }} [o] factor: 1.5 (toleranceSetup); usd: the
 *   cost per task id (planPostCheck.usdPerTask), null skips the cost test; entries: the plan register, for the median
 */
function check(entry, queue, { factor = STANDARD.factor, usd = null, entries = [] } = {}) {
  if (!(factor > 0) || !entry?.id) return null;
  const base = P.SIZE_TRACK[entry.size];
  if (!base) return null;
  const list = P.queueTasksFor(entry, queue?.tasks ?? []);
  const open = list.filter((o) => o.status !== 'done').length;
  if (!open) return null;
  if (openQuestion(queue, entry.id)) return null;
  const tracks = baseline(entry, queue);
  const used = usedTracks(list);
  const cost = planCost(list, usd);
  const med = peerMedian(entries, entry.size, queue, usd);
  const costLimit = med == null ? null : round(factor * med * (tracks / base), 2);
  const asked = askedLimits(queue, entry.id, { base, factor, costFor: (n) => (med ?? 0) * (n / base) });
  const overTracks = used >= Math.max(factor * tracks, asked.tracks);
  const overCost = costLimit != null && cost != null && cost >= Math.max(costLimit, asked.cost);
  if (!overTracks && !overCost) return null;
  const id = questionId(entry.id) && nextId(queue, entry.id);
  if (!id) return null;
  const why = [
    overTracks ? `${used} tracks (tasks plus fix rounds) reach ${factor}x the ${tracks} the plan is sized for` : null,
    overCost ? `the cost USD ${round(cost, 2)} reaches ${factor}x the median of done ${entry.size} plans (limit USD ${costLimit})` : null,
  ]
    .filter(Boolean)
    .join('; and ');
  // Over on cost alone, the use may fit the size: Continue then raises one step (the cost limit grows with it).
  let raise = raiseTo(used, factor);
  if (raise.tracks <= tracks) {
    const next = P.SIZES.find((s) => P.SIZE_TRACK[s] > tracks);
    raise = next ? { label: next, tracks: P.SIZE_TRACK[next] } : { label: `${tracks * 2} tracks`, tracks: tracks * 2 };
  }
  const q = CP.toleranceQuestion({
    id,
    plan: entry.id,
    used,
    tracks,
    why: `Plan tolerance (factor ${factor}): ${why}`,
    raise: raise.label,
    recommend: open <= NEAR_DONE ? 'continue' : 'cut',
    open,
  });
  return { id, used, tracks, cost: cost == null ? null : round(cost, 2), costLimit, why, question: q.question };
}

/**
 * Register the question when the plan passes its tolerance, and hold the plan's unstarted waiting tasks on the open TOL
 * question (a new task of the plan too). Idempotent. Mutates the queue. `history` is what is measured: the queue with its
 * archive (queueArchive.withArchive, taken after the caller's own change), default the queue. Only the queue is written.
 * An overrun of a plan with an answer that cannot be read (`unread`) is not asked about: it may be the one answered.
 * @returns {{ id: string|null, fired: boolean, held: string[], error: string[], unread?: string[] }}
 */
function apply(queue, entry, { factor = STANDARD.factor, usd = null, entries = [], now = new Date().toISOString(), history = queue } = {}) {
  const none = { id: null, fired: false, held: [], error: [] };
  if (!(factor > 0) || !entry?.id) return none;
  let id = openQuestion(history, entry.id);
  let fired = false;
  if (!id) {
    const c = check(entry, history, { factor, usd, entries });
    if (!c) return none;
    const unread = unreadAnswers(history, entry.id);
    if (unread.length) return { ...none, unread };
    const L = require('./queueLogic.js');
    const s = L.setQuestion(queue, { [c.id]: c.question }, now, { strict: true });
    if (s.error?.length) return { ...none, error: s.error };
    id = c.id;
    fired = true;
  }
  const held = [];
  for (const o of P.queueTasksFor(entry, queue.tasks ?? [])) {
    if (o.status !== 'waiting' || o.started || o.picked_by) continue;
    if ((o.waiting_on ?? []).includes(id)) continue;
    o.waiting_on = [...(o.waiting_on ?? []), id];
    held.push(o.id);
  }
  return { id, fired, held, error: [] };
}

/** The plan entry a task's plan id points at (an id merged into another entry: the surviving entry). */
function entryFor(entries, plan) {
  if (typeof plan !== 'string' || !plan) return null;
  return (entries ?? []).find((p) => p?.id === plan) ?? (entries ?? []).find((p) => (p?.merged_from ?? []).includes(plan)) ?? null;
}

/**
 * apply for the plans of the given tasks, for the CLI (add, set done, resume) under its lock. Never throws: the
 * tolerance only asks, it never stops the command it rides on.
 * @param {object} queue the queue
 * @param {string[]} ids the task ids just added or changed
 * @param {{ entries?: object[], events?: object[]|null, now?: string }} [o] events: the time log's usage
 *   events (timeCost.usageEvents), null skips the cost test (a `cfg` a caller still passes is not read);
 *   history: the queue with its archive, see apply
 * @returns {{ results: object[], lines: string[] }}
 */
function applyForTasks(queue, ids, { entries = [], events = null, now = new Date().toISOString(), history = queue } = {}) {
  const out = { results: [], lines: [] };
  try {
    const { factor } = toleranceSetup();
    const want = new Set(ids ?? []);
    const plans = new Set((queue?.tasks ?? []).filter((o) => want.has(o.id) && o.plan).map((o) => o.plan));
    if (!plans.size) return out;
    const usd = Array.isArray(events) && events.length ? require('./planPostCheck.js').usdPerTask(history, events) : null;
    const seen = new Set();
    for (const plan of plans) {
      const entry = entryFor(entries, plan);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const r = apply(queue, entry, { factor, usd, entries, now, history });
      if (r.unread)
        out.lines.push(
          `WARNING: plan ${entry.id} passed its tolerance, but the answer to ${r.unread.join(', ')} cannot be read ` +
            `(queue-archive.json or a month file in queue-archive/ is missing or broken), so no new question was asked.`,
        );
      if (!r.id && !r.error.length) continue;
      out.results.push({ plan: entry.id, ...r });
      if (r.error.length) out.lines.push(`WARNING: plan tolerance question for ${entry.id} not registered: ${r.error.join('; ')}`);
      else if (r.fired)
        out.lines.push(
          `Plan ${entry.id} passed its tolerance (factor ${factor}): owner question ${r.id}. ` +
            `${r.held.length ? `${r.held.join(', ')} wait${r.held.length === 1 ? 's' : ''} on it` : 'No task waits on it yet'}; running tasks finish.`,
        );
      else if (r.held.length) out.lines.push(`${r.held.join(', ')} wait${r.held.length === 1 ? 's' : ''} on the open plan tolerance question ${r.id}.`);
    }
  } catch (e) {
    out.lines.push(`WARNING: the plan tolerance check was skipped (${e?.message ?? e}).`); // error-ignored: fail open
  }
  return out;
}

module.exports = {
  STANDARD,
  MIN_PEERS,
  toleranceSetup,
  questionId,
  questionIds,
  baseline,
  raiseTo,
  openQuestion,
  check,
  apply,
  entryFor,
  applyForTasks,
};
