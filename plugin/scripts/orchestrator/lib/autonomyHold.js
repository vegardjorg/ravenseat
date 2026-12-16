// =============================================================
// lib/autonomyHold.js: what waits never locks the queue, decided in the middle layer (GATE-AUTO-HOLD, PL-AUTONOMY-1
// step 7; the decide() pattern of lib/autonomy.js).
//
// Why (owner 14.12): SETTINGS-CUT-B (an idle merged partial, 81 owned files) and CTX-START-1 held their file claims for
// hours while SETTINGS-CUT-B2, TOKEN-2, LOCAL-RISK-1 and more waited, and the orchestrator parked them by hand. Hotfix
// PARTIAL-RELEASE-1 lets an idle merged partial release its claims (conflicts.js idlePartial); these rules make the rest
// deterministic, so a waiting task needs no model round. Only with autonomy.transitions safe or full (off: nothing).
//
// decideHold(queue, facts) -> actions[] is pure (the git reads come in as facts). One rule per kind, each at most once
// per key (lib/autonomy.js keyOf; the state file auto-transitions.json holds the keys):
//   1. resume-partial (taskId, merge_commit): an idle merged partial (conflicts.js idlePartial) gets
//      `resume <id> --reason context` when a run slot is free and claimConflict is null. A conflict: a `wait` action
//      (no state entry, so it is tried again once the file is free); its claims stay released, the line names the holder.
//   2. park (taskId, block or card id): a review task with no live agent that waits on the owner (an open owner-question,
//      track-question or merge-hold block, or an unanswered waiting_on / merge_waiting_on card) for over OWNER_WAIT_MIN
//      (a constant, not a setting), while at least one waiting task is blocked only by this task's files, is parked with
//      `parked: { by: 'autonomy', at, reason: 'waits on <id>', wait_on }` (PARK-RELEASE-1 releases its claims). Never when
//      the task's branch has unmerged changes to a file a blocked task would own (`facts.unmerged(o)`, the branch diff
//      against the base tip; not readable: held too, fail closed): a `hold` action whose line says why. Both checks are
//      lib/autoUnblock.js parkGuard (AUTO-UNBLOCK-2), the one guard auto-unblock uses too, so the two cannot drift.
//      AUTO-PARK-2: under locks.mode soft the branch diff check is skipped (the merge order decides), and a FILE GRANT
//      card for the task parks at once; merge and resume take such a park back with no continue (conflicts.js isAutoPark).
//   3. continue (taskId, the waited-on ids): a task parked by rule 2 whose every waited-on question is resolved (and
//      whose owner block closed) is continued with focus.js proceed (claims again, or waits via parked.reclaim, which fill
//      takes up with reclaimReady). Only `parked.by === 'autonomy'` AND proven: `parked.key` names an auto-park entry
//      for the task in the state file (the label alone can be written by `park --by autonomy`; an unproven one gets an
//      `unproven` line, continue it by hand). A park by the owner or the orchestrator is never continued here. One taken
//      up again (a resume after the park) has its park lifted (`lift`), as autoUnblock does.
//   Rules 3 and 4 skip a held, busy or external task, as rules 1 and 2 do.
//   4. expire (taskId, parked.to): a hold whose `to` passes (or comes within EXPIRE_LOOKAHEAD_MS) while another active
//      task holds one of its owned files is extended by EXPIRE_EXTEND_MS (so its files stay released and two tasks never
//      own one file); otherwise it ends as today.
//   5. Never: merge, close review items, answer a question, park a running task, a task with a live round or a running
//      reviewer (logic/reviewHold.js roundLive / reviewersRun), a held or busy one, or steal a claim.
//
// applyHold(queue, actions, { now }) mutates the queue for park, continue, lift and expire (the caller holds the queue
// lock and writes the changelog, so `ravenseat undo` takes it back); resume is the caller's (a `ravenseat resume` run).
// Used by cli/pulseCheck.mjs autoHoldStep. Tested in tests/orchestrator/lib/__tests__/autonomyHold.test.ts.
// =============================================================
'use strict';

const C = require('./logic/conflicts.js');
const B = require('./logic/base.js');
const RH = require('./logic/reviewHold.js');
const { keyOf, MODES } = require('./autonomy.js');

/** The `parked.by` of a park rule 2 made (only these are continued by rule 3). */
const AUTONOMY_BY = 'autonomy';
/** Rule 2: how long the owner wait must be before the task is parked (a constant, not a setting). */
const OWNER_WAIT_MIN = 30;
/** Rule 4: a `to` this close is handled already, so the pulse gap never lets the hold end first. */
const EXPIRE_LOOKAHEAD_MS = 10 * 60_000;
/** Rule 4: how far an expiring hold is moved while its file is held elsewhere. */
const EXPIRE_EXTEND_MS = 30 * 60_000;
/** Open block codes that mean the review task waits on the owner (rule 2). */
const WAIT_BLOCKS = new Set(['owner-question', 'track-question', 'merge-hold']);
const MAX_NAMED = 5;

const msOf = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN);
const named = (ids) => ids.slice(0, MAX_NAMED).join(', ') + (ids.length > MAX_NAMED ? ', ...' : '');
const asSet = (x) => (x instanceof Set ? x : new Set(Array.isArray(x) ? x : []));

/**
 * The time a question card was made, when the card records one. AUTO-UNBLOCK-2: `added_at` is the stamp the registry
 * writes on every card (logic/questions.js setQuestion, so also an away stop's card through `ravenseat question --file`).
 */
function cardTime(card) {
  for (const k of ['added_at', 'time', 'at', 'created', 'created_at', 'asked']) {
    const t = msOf(card?.[k]);
    if (Number.isFinite(t)) return t;
  }
  return NaN;
}

/**
 * What the task waits on the owner for now: [{ id, since }] (since in ms, NaN when not recorded). An open owner block
 * gives its registered question ids that are not resolved (or `<code>@<from>` when it names none), since the block's
 * `from`; an unresolved waiting_on or merge_waiting_on card gives its id, since the card's own time or else the open
 * owner block's `from`. Pure.
 */
function ownerWaits(o, { resolved = new Set(), question = {} } = {}) {
  const done = asSet(resolved);
  const out = [];
  const add = (id, since) => {
    const had = out.find((w) => w.id === id);
    if (!had) out.push({ id, since });
    else if (!Number.isFinite(had.since) && Number.isFinite(since)) had.since = since;
  };
  const block = B.openBlockOf(o);
  const blockSince = block && WAIT_BLOCKS.has(block.code) ? msOf(block.from) : NaN;
  if (block && WAIT_BLOCKS.has(block.code)) {
    const reg = (Array.isArray(block.registered) ? block.registered : []).filter((id) => !done.has(id));
    if (reg.length) for (const id of reg) add(String(id), blockSince);
    else if (!(Array.isArray(block.registered) && block.registered.length) || Number(block.unfilled) > 0)
      add(`${block.code}@${block.from ?? '?'}`, blockSince);
  }
  for (const id of [...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? [])]) {
    if (done.has(id)) continue;
    const t = cardTime(Object.hasOwn(question ?? {}, id) ? question[id] : null);
    add(String(id), Number.isFinite(t) ? t : blockSince);
  }
  return out;
}

/**
 * Rule 5: is the task worked on now (a live attempt, a live round, a reviewer that has not answered)? reviewHold.js
 * reviewWaitReason is null exactly then for a review task that is not parked (roundLive, reviewersRun), so it is read
 * through that export (the two helpers are not exported).
 */
function workedOn(o, { now, spinMin, reviewRows }) {
  if (C.liveAttempt(o, now)) return true;
  return RH.reviewWaitReason(o, { now, spinMin, reviewRows }) == null;
}

/**
 * The waiting tasks that count (waiting, not parked, not held) with the ids of what blocks each, when every blocker is
 * a file conflict: Map(waiterId -> { w, by: Set<activeId>, files: string[] }); a waiter with any other blocker is left
 * out (it is not blocked "only by owned files").
 */
function fileOnlyWaiters(tasks, { now, heldIds, resolved }) {
  const ranking = require('./logic/ranking.js');
  const out = new Map();
  for (const w of tasks) {
    if (w?.status !== 'waiting' || ranking.parkedNow(w, now) || B.holdOf(w) || heldIds.has(w.id) || B.isBatched(w)) continue;
    const parts = C.blockerParts(w, tasks, [...resolved]);
    if (!parts.length || !parts.every((p) => p.type === 'conflict' && p.conflict?.type === 'file')) continue;
    out.set(w.id, { w, by: new Set(parts.map((p) => p.conflict.with)), files: parts.map((p) => p.conflict.name) });
  }
  return out;
}

/**
 * The actions for this pulse (see the header). Pure.
 * @param {{ tasks?: object[], resolved?: string[], question?: object }} queue
 * @param {{ mode?: string, now?: number, memory?: object[], heldIds?: Iterable<string>, busy?: Iterable<string>,
 *   slotsFree?: number, spinMin?: number, reviewRows?: object[]|null, unmerged?: (o: object) => string[]|null }} facts
 * @returns {object[]}
 */
function decideHold(queue, facts = {}) {
  const mode = MODES.includes(facts.mode) ? facts.mode : 'off';
  if (mode === 'off') return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const now = Number.isFinite(facts.now) ? facts.now : Date.now();
  const done = new Map((Array.isArray(facts.memory) ? facts.memory : []).filter((e) => e?.idempotency_key).map((e) => [e.idempotency_key, e]));
  const heldIds = asSet([...(facts.heldIds ?? [])]);
  const busy = asSet([...(facts.busy ?? [])]);
  const resolved = new Set(queue?.resolved ?? []);
  const question = queue?.question ?? {};
  const live = { now, spinMin: facts.spinMin, reviewRows: facts.reviewRows ?? null };
  const untouchable = (o) => B.holdOf(o) || heldIds.has(o.id) || busy.has(o.id) || B.isExternalRow(o);
  const actions = [];
  let slots = Number.isInteger(facts.slotsFree) && facts.slotsFree > 0 ? facts.slotsFree : 0;

  // cicd-RV31 (security L1): `parked.by` is a label anyone can write (`park --by autonomy`), so rules 3 and the lift only
  // act on a park this layer made: its `parked.key` names an auto-park entry for the task in the state file, which only
  // the executor writes. A park without that proof (by hand, from before, or rolled out of the last KEEP entries) is
  // never continued by itself: an `unproven` line says to continue it by hand.
  const parkProven = (o) => {
    const e = done.get(String(o?.parked?.key ?? ''));
    return Boolean(e) && e.kind === 'auto-park' && e.task_id === o.id;
  };

  // Rule 4 first: a hold that is about to end gives its files back only when they are free.
  for (const o of tasks) {
    const p = o?.parked;
    if (!p || typeof p !== 'object' || !p.to || !B.ACTIVE.has(o.status)) continue;
    if (untouchable(o)) continue; // cicd-RV31 (security L2): a held or busy task (a receive or merge runs) is never touched
    const to = msOf(p.to);
    if (!Number.isFinite(to) || to > now + EXPIRE_LOOKAHEAD_MS) continue;
    const k = C.claimConflict(o, tasks);
    if (!k) continue; // its files are free: the hold ends as today
    const key = keyOf(o.id, String(p.to), 'expire');
    const entry = done.get(key);
    if (entry) {
      actions.push({ kind: 'noop', rule: 'expire', taskId: o.id, key, entry });
      continue;
    }
    actions.push({ kind: 'expire', taskId: o.id, key, headSha: String(p.to), to: new Date(now + EXPIRE_EXTEND_MS).toISOString(), with: k.with, text: k.text });
  }

  // Rule 3: continue (or lift) what rule 2 parked.
  for (const o of tasks) {
    if (o?.parked?.by !== AUTONOMY_BY) continue;
    if (o.status !== 'review') continue; // merged, cancelled, back to waiting: nothing to claim (fill and set own it)
    if (untouchable(o)) continue; // cicd-RV31 (security L2): held, busy or external: left alone this pulse
    const proven = parkProven(o);
    const at = msOf(o.parked.at);
    const resumedAt = msOf((Array.isArray(o.resumed) ? o.resumed.at(-1) : null)?.time);
    if (Number.isFinite(at) && Number.isFinite(resumedAt) && resumedAt >= at) {
      if (proven) actions.push({ kind: 'lift', taskId: o.id, reason: 'it was resumed after the park (resume checked the claim)' });
      continue;
    }
    if (o.parked.reclaim) continue; // continued already, waits for its files: fill takes it up (focus.js reclaimReady)
    const waitOn = (Array.isArray(o.parked.wait_on) ? o.parked.wait_on : []).map(String);
    const open = ownerWaits(o, { resolved, question });
    if (open.length || waitOn.some((id) => !resolved.has(id) && !id.includes('@'))) continue; // still waits on the owner
    if (!proven) {
      actions.push({ kind: 'unproven', taskId: o.id, reason: `parked.by ${AUTONOMY_BY}, but auto-transitions.json holds no auto-park entry for its parked.key` });
      continue;
    }
    const key = keyOf(o.id, waitOn.join(',') || 'wait', 'continue');
    const entry = done.get(key);
    if (entry) {
      actions.push({ kind: 'noop', rule: 'continue', taskId: o.id, key, entry });
      continue;
    }
    actions.push({ kind: 'continue', taskId: o.id, key, headSha: waitOn.join(',') || 'wait' });
  }

  // Rule 1: resume an idle merged partial.
  for (const o of tasks) {
    if (!C.idlePartial(o, now) || o.parked || untouchable(o) || workedOn(o, live)) continue;
    const key = keyOf(o.id, String(o.merge_commit), 'resume-partial');
    const entry = done.get(key);
    if (entry) {
      actions.push({ kind: 'noop', rule: 'resume-partial', taskId: o.id, key, entry });
      continue;
    }
    const asked = ownerWaits(o, { resolved, question });
    if (asked.length) {
      actions.push({ kind: 'skip', taskId: o.id, reason: `it waits on the owner (${named(asked.map((w) => w.id))}); the answer resumes it` });
      continue;
    }
    const k = C.claimConflict(o, tasks);
    if (k) {
      actions.push({ kind: 'wait', taskId: o.id, with: k.with, reason: `${k.text}; its claims stay released until ${k.with} is done` });
      continue;
    }
    if (slots < 1) {
      actions.push({ kind: 'skip', taskId: o.id, reason: 'no run slot is free' });
      continue;
    }
    slots -= 1;
    actions.push({ kind: 'resume', taskId: o.id, key, headSha: String(o.merge_commit) });
  }

  // Rule 2: park a review task that waits on the owner and blocks waiting work by its files only.
  const waiters = fileOnlyWaiters(tasks, { now, heldIds, resolved });
  if (waiters.size) {
    for (const o of tasks) {
      if (o?.status !== 'review' || o.parked || C.releasedNow(o, now) || untouchable(o)) continue;
      if (workedOn(o, live)) continue;
      const blocked = [...waiters.values()].filter((x) => x.w.id !== o.id && x.by.size === 1 && x.by.has(o.id));
      if (!blocked.length) continue;
      // AUTO-UNBLOCK-2: the one park guard both park paths share (lib/autoUnblock.js parkGuard): the 30 min wait first
      // (a short wait or an unrecorded start: no action, fail closed), then the idempotency key, then the branch diff.
      const guard = (unmerged) => require('./autoUnblock.js').parkGuard(o, blocked.map((x) => x.w), { now, resolved, question, unmerged });
      const aged = guard(() => []);
      if (!aged.first) continue; // no wait, a short wait, or one whose start is not recorded (fail closed)
      const first = aged.first;
      const waits = aged.waits;
      const key = keyOf(o.id, first.id, 'park');
      const entry = done.get(key);
      if (entry) {
        actions.push({ kind: 'noop', rule: 'park', taskId: o.id, key, entry });
        continue;
      }
      const g = guard(typeof facts.unmerged === 'function' ? facts.unmerged : null);
      if (!g.ok) {
        actions.push({ kind: 'hold', taskId: o.id, reason: g.reason });
        continue;
      }
      const ids = blocked.map((x) => x.w.id);
      actions.push({
        kind: 'park',
        taskId: o.id,
        key,
        headSha: first.id,
        waitOn: waits.map((w) => w.id),
        blocked: ids,
        files: [...new Set(blocked.flatMap((x) => x.files))],
        reason: `waits on ${first.id}`,
      });
    }
  }
  return actions;
}

/**
 * Applies park, continue, lift and expire to the queue (mutates it; the caller holds the lock). A task that changed
 * since the decision (parked meanwhile, not in review, a park that is not this layer's) is skipped. Continue goes
 * through logic/focus.js proceed. Returns { done: action[], waits: { id, with, text }[] }.
 */
function applyHold(queue, actions, { now = new Date().toISOString() } = {}) {
  const perId = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  const done = [];
  const cont = [];
  for (const act of actions ?? []) {
    const o = perId.get(act.taskId);
    if (!o) continue;
    if (act.kind === 'park') {
      if (o.status !== 'review' || o.parked) continue;
      // `key` is the proof rule 3 reads back (the executor writes its auto-park state entry with the same key).
      o.parked = { by: AUTONOMY_BY, at: now, reason: act.reason, wait_on: [...act.waitOn], key: act.key };
      done.push(act);
    } else if (act.kind === 'lift') {
      if (o.parked?.by !== AUTONOMY_BY) continue;
      delete o.parked;
      done.push(act);
    } else if (act.kind === 'expire') {
      if (!o.parked || String(o.parked.to) !== act.headSha) continue;
      o.parked = { ...o.parked, to: act.to };
      done.push(act);
    } else if (act.kind === 'continue') {
      if (o.parked?.by !== AUTONOMY_BY || o.status !== 'review') continue;
      cont.push(act);
    }
  }
  let waits = [];
  if (cont.length) {
    const r = require('./logic/focus.js').proceed(queue, cont.map((x) => x.taskId), { by: 'orchestrator', now });
    if (!r.error?.length) {
      done.push(...cont);
      waits = r.waits ?? [];
    }
  }
  return { done, waits };
}

/** The pulse line for one applied or decided action (display). */
function holdLine(act, { cli = 'ravenseat', waits = [] } = {}) {
  switch (act.kind) {
    case 'resume':
      return `AUTO RESUME ${act.taskId}: an idle merged partial with a free slot and free files; ${cli} resume ${act.taskId} --reason context`;
    case 'wait':
      return `AUTO RESUME WAITS ${act.taskId}: an idle merged partial, but ${act.reason}.`;
    case 'park':
      return `AUTO PARK ${act.taskId}: ${act.reason} for over ${OWNER_WAIT_MIN} min and blocks ${named(act.blocked)} by its files only; parked by autonomy (its files released until the answer). Undo: ${cli} undo`;
    case 'hold':
      return `AUTO HOLD ${act.taskId}: not parked: ${act.reason}.`;
    case 'continue': {
      // AUTO-PARK-2: a soft wait (locks.mode soft) was continued anyway, so only a hard one keeps it parked.
      const w = waits.find((x) => x.id === act.taskId && !x.soft);
      const s = waits.find((x) => x.id === act.taskId && x.soft);
      if (s)
        return `AUTO CONTINUE ${act.taskId}: answered (${act.headSha}); continued, it claims its files again. SOFT LOCK: ${s.text}; the merge order decides.`;
      return w
        ? `AUTO CONTINUE WAITS ${act.taskId}: answered, but ${w.text}; it stays parked with its files released, and ${cli} fill claims them again when ${w.with} is done.`
        : `AUTO CONTINUE ${act.taskId}: answered (${act.headSha}); continued, it claims its files again. Next: ${cli} show ${act.taskId}`;
    }
    case 'unproven':
      return `AUTO CONTINUE ${act.taskId}: answered, but not continued by itself: ${act.reason} (a park by hand, or one older than the state file). Continue it by hand: ${cli} show ${act.taskId}`;
    case 'lift':
      return `AUTO PARK LIFTED ${act.taskId}: ${act.reason}.`;
    case 'expire':
      return `AUTO HOLD EXTENDED ${act.taskId}: its hold ended at ${act.headSha}, but ${act.text}; extended to ${act.to} so two tasks never own one file.`;
    case 'noop':
      return `NOOP AUTO ${String(act.rule ?? '').toUpperCase()} ${act.taskId}: already handled (${act.entry?.status ?? 'started'}).`;
    default:
      return null;
  }
}

module.exports = {
  AUTONOMY_BY,
  OWNER_WAIT_MIN,
  EXPIRE_LOOKAHEAD_MS,
  EXPIRE_EXTEND_MS,
  ownerWaits,
  decideHold,
  applyHold,
  holdLine,
};
