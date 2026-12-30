// =============================================================
// logic/reviewHold.js: a task held in review ("set aside"), as pure functions.
//
// WHY (owner 10.12): 14 tasks sat in review against maxReview 13, none was batch-ready, and low-value ones occupied the
// review limit while other work waited. `ravenseat park` only took waiting and proposed tasks, so a review task could
// not be set aside. A hold reuses the parked field and its wording (task.parked { by, at, reason?, to }, set with
// `ravenseat park`, taken off with `ravenseat continue`, ended by itself at `to`); the status stays review, and the
// branch, worktree, evidence and review items are untouched.
//
// What a hold does (and only this; it never weakens a guard, it only delays):
//   - it does not count against the review WIP limit maxReview (countsAgainstReview; guards.js spaceUse);
//   - merge --batch (plan and run), auto-merge, auto-batch and the suggested merge order skip it, with one line naming
//     the hold (heldLines, skipLine, splitHeld, withHeldOrder);
//   - a direct `ravenseat merge <id>` refuses with the reason until the task is continued (mergeRefusal).
// AUTO-PARK-2: a park the queue made itself (conflicts.js isAutoPark) is not a merge hold (mergeHeld): the merge paths
// take it, auto-parked tasks go first in the suggested order (mergeLaneOrder), and it still does not count against
// maxReview. An owner's park keeps every rule above.
// Who: the owner or the orchestrator. An agent never holds or continues a review task (holdActorError; the push guard
// also denies park and continue to queue agents, and the CLI refuses them from a track worktree).
//
// Used by logic/focus.js (park, proceed) and, through the wiring, by guards.js, select.js, agents.js, batchMerge.js,
// supervisor.js, queueBoard.js and the merge, conflicts, runOnce and pulseCheck commands.
// Tested in lib/__tests__/reviewHold.test.ts.
// =============================================================

const { utcText, openBlockOf, cfg } = require('./base.js');
const { reviewHolder } = require('./projects.js');
const { parkedNow } = require('./ranking.js');
const { isAgentSource } = require('./questions.js');

/** The status a hold applies to. A waiting or proposed task is parked (the older rule); review is held. */
const HOLD_STATUS = 'review';

/** Is the task held in review now? Status review and a parking that has not ended (parkedNow: `to` not passed). */
function heldInReview(o, now = Date.now()) {
  return o?.status === HOLD_STATUS && parkedNow(o, now);
}

/**
 * AUTO-PARK-2 item 3: is the task held from merging now? Held in review (heldInReview), but not by a park the queue made
 * itself (conflicts.js isAutoPark: auto-unblock, or autonomy with its proof key): such a park only released the claim of
 * a task that waits with no agent, so `merge <id>`, merge --batch and the suggested order take it as it is. An owner's
 * park still holds the merge until `ravenseat continue`. A held auto park still does not count against maxReview.
 */
function mergeHeld(o, now = Date.now()) {
  return heldInReview(o, now) && !require('./conflicts.js').isAutoPark(o);
}

/**
 * Does the task count against maxReview? As before (projects.js reviewHolder: in review or delivered, not picked),
 * except a task held in review.
 */
function countsAgainstReview(o, now = Date.now()) {
  return reviewHolder(o) && !heldInReview(o, now);
}

/** The hold's facts for show, state and the board: { id, by, at, reason, to }. */
function holdFacts(o) {
  const p = o?.parked ?? {};
  return { id: o?.id ?? null, by: p.by ?? null, at: p.at ?? null, reason: p.reason ?? null, to: p.to ?? null };
}

/** The tasks held in review now, in queue order, as holdFacts. */
function reviewHeldList(tasks, now = Date.now()) {
  return (tasks ?? []).filter((o) => heldInReview(o, now)).map(holdFacts);
}

/**
 * The review WIP count with holds (what guards.js spaceUse uses): `counted` = the ids that count against maxReview,
 * `held` = the held ones (holdFacts), `full` = counted reached maxReview (null = no limit).
 * @returns {{ counted: string[], held: object[], full: boolean }}
 */
function reviewWip(tasks, maxReview = null, now = Date.now()) {
  const list = tasks ?? [];
  const counted = list.filter((o) => countsAgainstReview(o, now)).map((o) => o.id);
  const held = reviewHeldList(list, now);
  return { counted, held, full: maxReview != null && counted.length >= maxReview };
}

/** "held in review by owner since 2026-12-11 07:20 UTC until 2026-12-20 00:00 UTC: low value" (the parked wording). */
function holdText(o) {
  const p = o?.parked ?? {};
  return (
    `held in review by ${p.by ?? '?'}${p.at ? ` since ${utcText(p.at)}` : ''}` +
    `${p.to ? ` until ${utcText(p.to)}` : ''}${p.reason ? `: ${p.reason}` : ''}`
  );
}

/** The one line for a held task that a merge path skips. `what` names the path ("merge --batch", "auto-merge"). */
function skipLine(o, { cli = 'ravenseat', what = null } = {}) {
  return `HELD ${o.id}: ${holdText(o)}; skipped${what ? ` by ${what}` : ''} until ${cli} continue ${o.id}`;
}

/** One skipLine per task held in review now (empty when none is held). */
function heldLines(tasks, { cli = 'ravenseat', what = null, now = Date.now() } = {}) {
  return (tasks ?? []).filter((o) => mergeHeld(o, now)).map((o) => skipLine(o, { cli, what }));
}

/**
 * Splits a list of tasks (for example the review tasks merge --batch would take) into the ones to go on with and the
 * held ones, with a skipLine each.
 * @returns {{ keep: object[], held: string[], lines: string[] }}
 */
function splitHeld(list, { cli = 'ravenseat', what = null, now = Date.now() } = {}) {
  const keep = [];
  const held = [];
  const lines = [];
  for (const o of list ?? []) {
    if (mergeHeld(o, now)) {
      held.push(o.id);
      lines.push(skipLine(o, { cli, what }));
    } else keep.push(o);
  }
  return { keep, held, lines };
}

/**
 * The line a direct `merge <id>` refuses with while the task is held, or null when it is not held. AUTO-PARK-2: a park
 * the queue made (mergeHeld) never refuses; the merge takes the task out of review, and the pulse drops the park.
 */
function mergeRefusal(o, { cli = 'ravenseat', now = Date.now() } = {}) {
  if (!mergeHeld(o, now)) return null;
  return (
    `${o.id} is ${holdText(o)}. A held task does not merge: ${cli} continue ${o.id} first, then ${cli} merge ${o.id}. ` +
    'Nothing was done.'
  );
}

/**
 * The conflict prediction (lib/conflictPredict.js predict) with the held tasks taken out of the suggested order:
 * `order` without them, `heldOrder` the line per held task that was in it. The prediction itself (pairs, base
 * conflicts) is unchanged, so its cache is not touched.
 */
function withHeldOrder(r, tasks, { cli = 'ravenseat', now = Date.now() } = {}) {
  if (!r || r.error || !Array.isArray(r.order)) return r;
  const perId = new Map((tasks ?? []).map((o) => [o.id, o]));
  const held = r.order.filter((id) => mergeHeld(perId.get(id), now));
  const kept = r.order.filter((id) => !held.includes(id));
  const order = mergeLaneOrder(kept, tasks, now);
  const moved = order.some((id, i) => id !== kept[i]);
  if (!held.length && !moved) return r;
  return {
    ...r,
    order,
    ...(held.length ? { heldOrder: held.map((id) => skipLine(perId.get(id), { cli, what: 'the suggested merge order' })) } : {}),
  };
}

/**
 * AUTO-PARK-2 item 5: the merge lane order. The tasks the queue parked itself (conflicts.js isAutoPark, parked now) go
 * first, oldest park first (parked.at), since each one's work is done and waits on its branch while its claim is
 * released; the rest keep their order. Ids not in `tasks` keep their place among the rest. Pure.
 * @param {string[]} ids  @param {object[]} tasks
 * @returns {string[]}
 */
function mergeLaneOrder(ids, tasks, now = Date.now()) {
  const C = require('./conflicts.js');
  const perId = new Map((tasks ?? []).map((o) => [o.id, o]));
  const at = (id) => {
    const t = Date.parse(perId.get(id)?.parked?.at ?? '');
    return Number.isFinite(t) ? t : Infinity;
  };
  const first = [];
  const rest = [];
  for (const id of ids ?? []) {
    const o = perId.get(id);
    if (o && C.isAutoPark(o) && heldInReview(o, now)) first.push(id);
    else rest.push(id);
  }
  first.sort((a, b) => at(a) - at(b));
  return [...first, ...rest];
}

/** The held lines to print under the suggested merge order (only when the order line is printed: something conflicts). */
function heldOrderLines(r) {
  if (!r?.heldOrder?.length) return [];
  return r.pairs?.length || r.baseConflicts?.length ? r.heldOrder : [];
}

/** The one line for show and state: how many are held in review, and why. Null when none. */
function reviewHeldLine(held, { cli = 'ravenseat' } = {}) {
  if (!held?.length) return null;
  const each = held.map((h) => `${h.id}${h.reason ? ` (${h.reason})` : ''}`).join(', ');
  return `${held.length} held in review, not counted against maxReview: ${each} (${cli} continue <id>)`;
}

/**
 * Who may hold or continue a review task: the owner or the orchestrator, never an agent (a track id, a fix round,
 * a reviewer or an "… agent …" label; questions.js isAgentSource). Null when allowed, else the reason.
 */
function holdActorError(by, tasks = []) {
  if (!isAgentSource(by, tasks)) return null;
  return `${String(by).trim()} is an agent: only the owner or the orchestrator holds or continues a task in review`;
}

// ---- Set aside: a review task that waits takes no run slot (SLOT-FREE-1) ----------------------------------------------
//
// WHY (owner 12.12, "Noe som venter kan absolutt ikke holde på en plass"): REVIEW-PILE (11.12) let every review task
// hold its run slot until merged. On 12.12 all 4 slots were held by review tasks that waited on the owner or on a base
// conflict (OWN-2 18 h, GUARD-MSG-1 34 h) while 0 tracks ran. A review task that WAITS is now set aside by itself: it
// takes no run slot and counts only against maxReview. One that is being worked on (received, merged, gates running,
// or touched within spinMin) still holds its slot, so a review pile that is moving still stops new starts.
// Unlike a hold (park) nothing is stored: the reason is read from the task each time, and it ends by itself when the
// block closes, the question is answered or the task is touched again.
//
// SLOT-FREE-2 (owner 13.12, "the queue must keep working when something waits or hangs"): a run slot is an agent or a
// gate that runs NOW. SLOT-FREE-1 kept a review task's slot for spinMin after every touch and for a fixed 30 min after
// receive, so a task that was ready and only waited for the merge lock or a batch held a slot (TEST-CONSOL-1, 13.12).
// Now a review task keeps its slot only while: a round is live (roundLive), a started reviewer of the current round has
// not answered (reviewerRuns, read from the time log, 30 min only as the upper bound for one that never answers), or a
// merge runs for it (`busy`, guards.js liveMergeIds; SLOT-FREE-3, owner 13.12: a receive run or gate and a running
// reviewer no longer count when spaceUse reads them, since the track's agent has delivered and the gate queue has its
// own slot limit). Anything else is set aside at once, with
// no spinMin wait: 'ready, waits for merge', 'waits for review items to be closed', or the open block or card it waits
// on. Safety is unchanged: a set-aside task keeps its owned files in the conflict check (conflicts.js reads status,
// never the slot) and counts against maxReview (guards.js spaceUse reviewFull).
// Kept on purpose (KS-S30, SLOT-FREE-1 review L2, L3): a started reviewer keeps the slot before the any-block rule, so an
// owner question opened while it runs frees the slot only when it answers, at most REVIEWERS_RUN_MIN later (bounded).
// An attempt left 'running' by an agent that crashed without a stop row keeps the slot (the safe direction: never two
// agents on one slot); a time bound there would free the slot of a long live round too. HF2-PARK (B1d): once the pulse
// marks it gone (the GONE rule, autoUnblock.js markGone) it frees the slot, as it frees the claim (conflicts.js liveAttempt).

/** Open block codes that mean the task waits on the owner (monitor.js BLOCK_CODES). */
const OWNER_WAIT_CODES = Object.freeze(['owner-question', 'track-question', 'merge-hold', 'merge-guard']);
/** Open block codes that mean the task waits on a conflict with the base. */
const BASE_WAIT_CODES = Object.freeze(['merge-conflict']);
/** Used when the queue gives no spinMin (lib/trackSpin.js SPIN_DEFAULT_MIN). */
const SPIN_FALLBACK_MIN = 15;
/**
 * SLOT-FREE-2: the upper bound for a started reviewer that never answers (minutes after its start). A reviewer that
 * answered (a `done` row) frees the slot at once; before SLOT-FREE-2 this was a fixed window after review_at.
 */
const REVIEWERS_RUN_MIN = 30;
/** Round 5: the longest a resumed round without a newer report keeps its slot (minutes after the resume). */
const ROUND_CEILING_MIN = 120;

const msOf = (t) => (typeof t === 'number' ? t : Date.parse(t ?? ''));

/**
 * Is a round of the task being worked on now (fix round 3, H1)? The last attempt is open (running, or a reservation
 * not past its bound), or the last `resumed` entry (a fix round or continuation) is live: a continue round (the same
 * agent, no attempt) until a report newer than the resume, at most ROUND_CEILING_MIN; any other within spinMin. Then the
 * task keeps its slot whatever block it has.
 */
function roundLive(o, { now, spinMin, ttlMin }) {
  const AT = require('./attempt.js');
  const C = require('./conflicts.js');
  const x = AT.current(o);
  // HF2-PARK (B1d): a running attempt the pulse marked gone (conflicts.js staleRunning, autoUnblock.js markGone) has no
  // agent, so it frees the slot as the claim does (liveAttempt). A kept mark (the agent shows life again) still holds it.
  const goneRun = x?.state === 'running' && C.staleRunning(x) && !(Array.isArray(x.gone?.kept) && x.gone.kept.length);
  // AUD-B6-2: the reservation bound is the config's (attempts.reservationTtlMin), not the default; opts may pass it.
  const ttl = Number(ttlMin) > 0 ? Number(ttlMin) : AT.reservationTtlMin(cfg());
  if (x && ((x.state === 'running' && !goneRun) || (x.state === 'reserved' && !AT.isExpired(x, { now, ttlMin: ttl })))) return true;
  // Round 5 L4: a bad date counts as expired; a time in the future is clamped to now (it never keeps the slot longer).
  const raw = lastResumeMs(o);
  if (!Number.isFinite(raw)) return false;
  const t = Math.min(raw, now);
  const min = Number(spinMin) > 0 ? Number(spinMin) : SPIN_FALLBACK_MIN;
  // AUD-B6-2: a new-mode round opens an attempt, so past spinMin the reservation bound above frees an abandoned round's slot.
  if (!continueRound(o)) return now - t <= min * 60_000;
  // Round 5 (challenger M1): a continue-mode round opens no attempt, so the agent may work past spinMin. The slot stays
  // until a report newer than the resume arrives, at most ROUND_CEILING_MIN after the resume (or spinMin, when longer).
  // PARALLEL-FREE-1: that report ends the round at once, also within spinMin: the agent has delivered and nothing runs.
  const report = Math.max(msOf(o.report_seen) || 0, msOf(o.report_received) || 0);
  return report <= t && now - t <= Math.max(min, ROUND_CEILING_MIN) * 60_000;
}

/** The time of the last `resumed` entry (a fix round or continuation) in ms, or NaN. */
function lastResumeMs(o) {
  const r = Array.isArray(o?.resumed) ? o.resumed[o.resumed.length - 1] : null;
  return msOf(r?.time);
}

/**
 * AUD-B6-2: is the last `resumed` entry a continue round (the warm agent goes on, no attempt)? Mode continue, yes; mode
 * new, no. An entry with no mode (a context round, or one from before the field) counts as continue only when no attempt
 * was opened for its round: a new agent always opens one.
 */
function continueRound(o) {
  const r = Array.isArray(o?.resumed) ? o.resumed[o.resumed.length - 1] : null;
  if (!r) return false;
  if (r.mode === 'continue') return true;
  if (r.mode) return false;
  return !(Array.isArray(o.attempts) && o.attempts.some((x) => x?.round != null && x.round === r.round));
}

/** Does the task's last receive have chosen reviewers (a review package and review_reviewers)? Only then can one run. */
function hasReviewers(o) {
  return Boolean(o?.review_package) && Array.isArray(o.review_reviewers) && o.review_reviewers.length > 0;
}

/**
 * SLOT-FREE-2: the reviewers of the current round, from the time-log rows (hook-time.mjs writes a `start` row per agent,
 * labelled with the agent id until its transcript names the track, and a `done` row with the track when it answers).
 * An agent counts for this task when it is of a chosen type (review_reviewers), or of the role of a named step, and started at or after review_at; it is
 * this task's when one of its rows carries the task's label (or a fix round of it, timeCost.taskIdFor), and another
 * task's when a row carries another label. `answered`: the chosen types with an answer of this task after review_at.
 * `running`: the agents with a start and no `done` row yet, not labelled for another task, started within
 * REVIEWERS_RUN_MIN (the upper bound for one that never answers). An unlabelled running reviewer of a chosen type counts
 * for every task that chose that type (it errs on keeping a slot, for at most REVIEWERS_RUN_MIN). Pure.
 * @param {object} o the task
 * @param {object[]} rows time-log rows (timeCost.readRows)
 * @param {{ now?: number }} [opt]
 * @returns {{ chosen: string[], answered: string[], running: { agent: string, type: string, start: string }[] }}
 */
function reviewerRuns(o, rows, { now = Date.now() } = {}) {
  const chosen = hasReviewers(o) ? o.review_reviewers.map(String) : [];
  const out = { chosen, answered: [], running: [] };
  const from = msOf(o?.review_at ?? o?.t_receive);
  if (!chosen.length || !Number.isFinite(from)) return out;
  const TK = require('../timeCost.js');
  const roles = require('../reviewItems.js').stepRoles(o); // a row has the agent's role, never the name of its step
  const bare = (t) => require('../projectRoot.js').bareAgentType(t);
  const isId = (s) => s === o.id;
  const agents = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r?.agent_id) continue;
    const t = msOf(r.time);
    if (!Number.isFinite(t)) continue;
    let a = agents.get(r.agent_id);
    if (!a) agents.set(r.agent_id, (a = { type: null, start: t, done: null, mine: false, other: false }));
    if (r.agent_type) a.type = bare(r.agent_type);
    if (t < a.start) a.start = t;
    if (r.event === 'done' && (a.done == null || t > a.done)) a.done = t;
    const track = typeof r.track === 'string' ? r.track : '';
    // A start row carries the agent id's head as its label (no track known yet): neither this task's nor another's.
    if (!track || String(r.agent_id).startsWith(track)) continue;
    if (TK.taskIdFor(track, isId) === o.id) a.mine = true;
    else a.other = true;
  }
  const answered = new Set();
  for (const [agent, a] of agents) {
    if (!(chosen.includes(a.type) || roles.has(a.type)) || a.start < from) continue;
    if (a.done != null) {
      if (a.mine && a.done >= from) answered.add(a.type);
      continue;
    }
    // Round 5 L4 (kept): a start in the future is clamped to now; past the upper bound it no longer runs.
    if (!a.other && now - Math.min(a.start, now) <= REVIEWERS_RUN_MIN * 60_000)
      out.running.push({ agent, type: a.type, start: new Date(a.start).toISOString() });
  }
  out.answered = chosen.filter((t) => answered.has(t));
  return out;
}

/**
 * SLOT-FREE-2: does a started reviewer of the current round still run? Read from the time-log rows (reviewerRuns), never
 * a fixed window. No rows given (null: not read): no reviewer is known to run.
 */
function reviewersRun(o, now, rows) {
  if (!Array.isArray(rows) || !hasReviewers(o)) return false;
  return reviewerRuns(o, rows, { now }).running.length > 0;
}

function resolvedSetOf(resolved) {
  if (resolved instanceof Set) return resolved;
  if (Array.isArray(resolved)) return new Set(resolved);
  return resolved && typeof resolved === 'object' ? new Set(Object.keys(resolved)) : new Set();
}

/** SLOT-FREE-2: the reason for a review task that only waits for the merge (no round, reviewer or gate runs for it). */
const READY_REASON = 'ready, waits for merge';
/** SLOT-FREE-2: the reason for one whose recorded review items are still open (review-item closes them). */
const ITEMS_REASON = 'waits for review items to be closed';
/** SLOT-FREE-2: the reason for a delivered track that waits for receive (no receive run for it yet). */
const RECEIVE_REASON = 'delivered, waits for receive';

/**
 * Why a review task waits now (so it takes no run slot), or null when it is worked on, is held (park; counted apart)
 * or is not a review task. SLOT-FREE-2: a run slot is work that runs now, so only these keep it: `busy` (the ids being
 * merged now, guards.js liveMergeIds since SLOT-FREE-3), a live round (roundLive) and a started reviewer that has not
 * answered (reviewersRun on `reviewRows`, the time-log rows; null = not read, no reviewer known to run; spaceUse no
 * longer passes them since SLOT-FREE-3).
 * Everything else is set aside at once, with the reason: ANY open block (the owner and base lists only pick the
 * wording); an unanswered owner card (merge_waiting_on or waiting_on not in resolved); open review items; a delivery
 * not yet received; otherwise 'ready, waits for merge'. spinMin only bounds a live round now (roundLive). Pure.
 * @param {object} o the task
 * @param {{ now?: number, resolved?: string[]|Set<string>|object, spinMin?: number, busy?: Set<string>|null,
 *   reviewRows?: object[]|null, queue?: object|null }} [opt] queue: to name an answer that still holds the merge too
 *   (conflicts.js mergeWaits); without it only the unanswered cards are named
 * @returns {string|null}
 */
function reviewWaitReason(o, { now = Date.now(), resolved = [], spinMin = SPIN_FALLBACK_MIN, busy = null, reviewRows = null, ttlMin, queue = null } = {}) {
  if (!o || !reviewHolder(o) || heldInReview(o, now)) return null;
  if (busy?.has?.(o.id)) return null;
  // A live round (fix round 3, H1) or a started reviewer that has not answered (SLOT-FREE-2): worked on, the slot stays.
  if (roundLive(o, { now, spinMin, ttlMin }) || reviewersRun(o, now, reviewRows)) return null;
  // The shared open-block reader (base.js openBlockOf; a task has at most one open block, monitor.js openBlock).
  const b = openBlockOf(o);
  // Fix round 3 addendum (owner's external review): ANY open block sets the task aside (gate-red, gate-broken,
  // merge-stopped and every future code), unless an exception above kept the slot. The two lists only pick the wording.
  if (b && OWNER_WAIT_CODES.includes(b.code)) return `waits on the owner (open block ${b.code})`;
  if (b && BASE_WAIT_CODES.includes(b.code)) return `waits on a conflict with the base (open block ${b.code})`;
  if (b) return `waits on an open block (${b.code ?? '?'}${b.note ? `: ${String(b.note).slice(0, 80)}` : ''})`;
  const rs = resolvedSetOf(resolved);
  const C = require('./conflicts.js');
  const answered = queue ? C.mergeWaits(o, queue).filter((w) => w.why !== 'open').map(C.mergeWaitName) : [];
  const cards = [...new Set([...(o.merge_waiting_on ?? []), ...(o.waiting_on ?? [])])].filter((id) => !rs.has(id)).concat(answered);
  if (cards.length) return `waits on an owner card (${cards.join(', ')})`;
  const items = Array.isArray(o.review_items) ? o.review_items.filter((x) => x?.status === 'open') : [];
  if (items.length) return `${ITEMS_REASON} (${items.length} open)`;
  return o.status === HOLD_STATUS ? READY_REASON : RECEIVE_REASON;
}

/**
 * The review tasks set aside now, in queue order: [{ id, why }] (reviewWaitReason).
 * @param {object[]} tasks
 * @param {Parameters<typeof reviewWaitReason>[1]} [opt]
 */
function setAsideList(tasks, opt = {}) {
  const out = [];
  for (const o of tasks ?? []) {
    const why = reviewWaitReason(o, opt);
    if (why) out.push({ id: o.id, why });
  }
  return out;
}

/** One line per task set aside, for fill and next: "SET ASIDE <id>: <why>; takes no run slot (counts against maxReview)". */
function setAsideLines(list) {
  return (list ?? []).map((x) => `SET ASIDE ${x.id}: ${x.why}; takes no run slot (counts only against maxReview)`);
}

module.exports = {
  continueRound,
  OWNER_WAIT_CODES,
  BASE_WAIT_CODES,
  REVIEWERS_RUN_MIN,
  READY_REASON,
  ITEMS_REASON,
  RECEIVE_REASON,
  hasReviewers,
  reviewerRuns,
  reviewWaitReason,
  setAsideList,
  setAsideLines,
  HOLD_STATUS,
  heldInReview,
  mergeHeld,
  mergeLaneOrder,
  countsAgainstReview,
  holdFacts,
  reviewHeldList,
  reviewWip,
  holdText,
  skipLine,
  heldLines,
  splitHeld,
  mergeRefusal,
  withHeldOrder,
  heldOrderLines,
  reviewHeldLine,
  holdActorError,
};
