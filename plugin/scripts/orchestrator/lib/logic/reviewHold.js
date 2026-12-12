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
// Who: the owner or the orchestrator. An agent never holds or continues a review task (holdActorError; the push guard
// also denies park and continue to queue agents, and the CLI refuses them from a track worktree).
//
// Used by logic/focus.js (park, proceed) and, through the wiring, by guards.js, select.js, agents.js, batchMerge.js,
// supervisor.js, queueBoard.js and the merge, conflicts, runOnce and pulseCheck commands.
// Tested in lib/__tests__/reviewHold.test.ts.
// =============================================================

const { utcText, openBlockOf } = require('./base.js');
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
  return (tasks ?? []).filter((o) => heldInReview(o, now)).map((o) => skipLine(o, { cli, what }));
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
    if (heldInReview(o, now)) {
      held.push(o.id);
      lines.push(skipLine(o, { cli, what }));
    } else keep.push(o);
  }
  return { keep, held, lines };
}

/** The line a direct `merge <id>` refuses with while the task is held, or null when it is not held. */
function mergeRefusal(o, { cli = 'ravenseat', now = Date.now() } = {}) {
  if (!heldInReview(o, now)) return null;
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
  const held = r.order.filter((id) => heldInReview(perId.get(id), now));
  if (!held.length) return r;
  return {
    ...r,
    order: r.order.filter((id) => !held.includes(id)),
    heldOrder: held.map((id) => skipLine(perId.get(id), { cli, what: 'the suggested merge order' })),
  };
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

/** Open block codes that mean the task waits on the owner (monitor.js BLOCK_CODES). */
const OWNER_WAIT_CODES = Object.freeze(['owner-question', 'track-question', 'merge-hold', 'merge-guard']);
/** Open block codes that mean the task waits on a conflict with the base. */
const BASE_WAIT_CODES = Object.freeze(['merge-conflict']);
/** Used when the queue gives no spinMin (lib/trackSpin.js SPIN_DEFAULT_MIN). */
const SPIN_FALLBACK_MIN = 15;
/**
 * Fix round 3, M2: right after receive the reviewers run (receive wrote the review package; no review item is recorded
 * yet). The task keeps its slot for up to this many minutes after review_at.
 */
const REVIEWERS_RUN_MIN = 30;
/** Round 5: the longest a resumed round without a newer report keeps its slot (minutes after the resume). */
const ROUND_CEILING_MIN = 120;

const msOf = (t) => (typeof t === 'number' ? t : Date.parse(t ?? ''));

/**
 * Is a round of the task being worked on now (fix round 3, H1)? The last attempt is open (running, or a reservation
 * not past its bound), or the last `resumed` entry (a fix round or continuation, also one that continues the same
 * agent and so opens no attempt) is within spinMin. Then the task keeps its slot whatever block it has.
 */
function roundLive(o, { now, spinMin }) {
  const AT = require('./attempt.js');
  const x = AT.current(o);
  if (x && (x.state === 'running' || (x.state === 'reserved' && !AT.isExpired(x, { now })))) return true;
  // Round 5 L4: a bad date counts as expired; a time in the future is clamped to now (it never keeps the slot longer).
  const raw = lastResumeMs(o);
  if (!Number.isFinite(raw)) return false;
  const t = Math.min(raw, now);
  const min = Number(spinMin) > 0 ? Number(spinMin) : SPIN_FALLBACK_MIN;
  if (now - t <= min * 60_000) return true;
  // Round 5 (challenger M1): a continue-mode round opens no attempt, so the agent may work past spinMin. The slot stays
  // until a report newer than the resume arrives, at most ROUND_CEILING_MIN after the resume.
  const report = Math.max(msOf(o.report_seen) || 0, msOf(o.report_received) || 0);
  return report <= t && now - t <= ROUND_CEILING_MIN * 60_000;
}

/** The time of the last `resumed` entry (a fix round or continuation) in ms, or NaN. */
function lastResumeMs(o) {
  const r = Array.isArray(o?.resumed) ? o.resumed[o.resumed.length - 1] : null;
  return msOf(r?.time);
}

/** Fix round 3, M2: the reviewers of the last receive still run (a review package, no review item, review_at < 30 min). */
function reviewersRun(o, now) {
  if (!o.review_package || (Array.isArray(o.review_items) && o.review_items.length)) return false;
  const t = msOf(o.review_at);
  // Round 5 L4: a bad date is expired; a future time is clamped to now.
  return Number.isFinite(t) && now - Math.min(t, now) <= REVIEWERS_RUN_MIN * 60_000;
}

function resolvedSetOf(resolved) {
  if (resolved instanceof Set) return resolved;
  if (Array.isArray(resolved)) return new Set(resolved);
  return resolved && typeof resolved === 'object' ? new Set(Object.keys(resolved)) : new Set();
}

/**
 * Why a review task waits now (so it takes no run slot), or null when it is worked on, is held (park; counted apart)
 * or is not a review task. In order: `busy` (the ids being received or merged now, gates running), a live round
 * (roundLive) and running reviewers (reviewersRun) keep the slot; then ANY open block sets it aside (the owner and base
 * lists only pick the wording); an unanswered owner card (merge_waiting_on or waiting_on not in resolved); no activity for more than spinMin
 * minutes (reviewIdle.js lastTouch; spinMin 0 = off; a task with no known time is not called idle). Pure.
 * @param {object} o the task
 * @param {{ now?: number, resolved?: string[]|Set<string>|object, spinMin?: number, busy?: Set<string>|null }} [opt]
 * @returns {string|null}
 */
function reviewWaitReason(o, { now = Date.now(), resolved = [], spinMin = SPIN_FALLBACK_MIN, busy = null } = {}) {
  if (!o || !reviewHolder(o) || heldInReview(o, now)) return null;
  if (busy?.has?.(o.id)) return null;
  // A live round (fix round 3, H1) or reviewers still running after receive (M2): worked on, so the slot stays.
  if (roundLive(o, { now, spinMin }) || reviewersRun(o, now)) return null;
  // The shared open-block reader (base.js openBlockOf; a task has at most one open block, monitor.js openBlock).
  const b = openBlockOf(o);
  // Loaded here: reviewIdle.js requires this file (its lastTouch is reused, not copied).
  const RI = require('../reviewIdle.js');
  // Fix round 3 addendum (owner's external review): ANY open block sets the task aside (gate-red, gate-broken,
  // merge-stopped and every future code), unless an exception above kept the slot. The two lists only pick the wording.
  if (b && OWNER_WAIT_CODES.includes(b.code)) return `waits on the owner (open block ${b.code})`;
  if (b && BASE_WAIT_CODES.includes(b.code)) return `waits on a conflict with the base (open block ${b.code})`;
  if (b) return `waits on an open block (${b.code ?? '?'})`;
  const rs = resolvedSetOf(resolved);
  const cards = [...new Set([...(o.merge_waiting_on ?? []), ...(o.waiting_on ?? [])])].filter((id) => !rs.has(id));
  if (cards.length) return `waits on an owner card (${cards.join(', ')})`;
  const min = Number(spinMin);
  if (Number.isFinite(min) && min > 0) {
    // Round 5 (L1): reviewIdle.js lastTouch reads the `resumed` array as one date (NaN), so the last resume's time is
    // added here (reviewIdle.js is protected for this track).
    const resumedAt = lastResumeMs(o);
    const last = Math.max(RI.lastTouch(o), Number.isFinite(resumedAt) ? resumedAt : 0);
    if (last > 0 && now - last > min * 60_000)
      return `no activity for ${Math.round((now - last) / 60_000)} min (over spinMin ${min})`;
  }
  return null;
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
  OWNER_WAIT_CODES,
  BASE_WAIT_CODES,
  REVIEWERS_RUN_MIN,
  reviewWaitReason,
  setAsideList,
  setAsideLines,
  HOLD_STATUS,
  heldInReview,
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
