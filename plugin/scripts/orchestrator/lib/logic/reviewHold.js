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

const { utcText } = require('./base.js');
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

module.exports = {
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
