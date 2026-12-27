// =============================================================
// lib/autoUnblock.js: a review task that waits on the owner never holds files other tasks need (AUTO-UNBLOCK-1).
//
// Why (owner 12.12 "waiting never holds a slot", and 15.12): on the night of 15.12 KS-S9 sat on a track question from
// 23:36 to 03:39 and kept its files, and an away-mode merge stop (JAM-7, lib/awayStops.js) filed a morning card but kept
// the task's claim, so overlapping tracks waited all night. Invariant: no owner question, merge stop or partial delivery
// may stop other independent tracks.
//
// THE PARK (parkPlan, applyPark): a task in review with no live agent (conflicts.js idleReview: no running attempt
// unless stale, no live reservation), not parked, not held, not busy in a receive or merge run, that waits on the owner
// (ownerWaitOf: an open owner or track question block, an unresolved waiting_on or merge_waiting_on question such as a
// merge hold, or an open away stop `stop-<id>-<kind>`), and whose current claim (conflicts.js conflictPart, which reads
// claimOf / effectiveClaims of CLAIM-SSOT-1) blocks at least one waiting task, is parked by the queue itself:
// `parked: { by: 'auto-unblock', at, reason, wait_on }`. PARK-RELEASE-1 then releases its claims (conflicts.js
// releasedNow). The decide card stays for the owner: nothing about the question changes.
// AUTO-UNBLOCK-2 (owner 15.12 on GATE-AUTO-HOLD): only through parkGuard, the one park guard: an owner wait over OWNER_WAIT_MIN (autonomyHold.js ownerWaits reads its start),
// and no unmerged change on the task's branch to a file a blocked task owns (`facts.unmerged(o)`, the branch diff against
// the base tip). A start that is not recorded or a diff that cannot be read parks nothing (fail closed) and gives one
// AUTO-PARK HELD line naming why; a short wait is quiet.
//
// THE CONTINUE (continuePlan): a task parked by auto-unblock whose owner wait is over (every question answered, every
// stop resolved, the block closed) is continued with the `continue` logic (logic/focus.js proceed): it claims its files
// again with the conflict check, and when another task holds one now it stays parked with `parked.reclaim` and one WAITS
// line naming the holder (fill claims it again once that task is done, focus.js reclaimReady). Never silently.
//
// THE GONE MARK (markGone, item 4): a review task's running attempt whose agent the GONE rule (lib/trackActivity.js
// goneAttempts, limits.silentMin) calls gone gets `gone: { at, sign }`, so conflicts.js liveAttempt stops counting it
// and the task holds only its branch diff; the mark goes once the agent shows life, through the claim check (it stays
// with a GONE MARK KEPT line while another task holds one of its files). No clock of its own.
//
// AUTO-PARK-2 (owner 16.12: "park and re introduce to queue when they are blocking slots"): one park rule for every
// wait with no agent, not only the owner's. waitKindOf names the kind (parked.wait_kind; parked.wait_on the question ids,
// or the kind itself): owner (OWNER_WAIT_MIN still applies, but a FILE GRANT card for the task parks at once),
// fix-cap, gate-red, partial-rest, receive-pending, merge-ready (no minimum wait). Under locks.mode soft parkGuard no
// longer refuses a park whose branch diff touches a blocked task's file (also a protected or hard path): the started
// track gets a NOTE (conflicts.js parkedDiffNotes) and the merge order decides; mode hard keeps the old guard. Only an
// owner wait is continued here when it is over; the other kinds come back by `merge` (reviewHold.js mergeHeld lets a park
// the queue made through, and the park goes when the task leaves review) or `resume` (conflicts.js autoParkResumed, and
// resumeClaimRefusal goes ahead under soft locks).
//
// PARK-MERGE-1A: the continue covers every auto park (conflicts.js isAutoPark, so also a legacy keyed autonomy park)
// and a fix-cap wait once answered. A hand continue of an auto park stamps auto_park_skip (skipStamp): planParks leaves
// that task alone while the same wait is open, for at most SKIP_MAX_H hours or until a resume or delivery, with one
// AUTO-PARK SKIPPED line. The labels themselves cannot be written by hand (logic/focus.js reservedByError).
//
// PARK-MERGE-1B: this is the one park engine. lib/autonomyHold.js keeps only rule 1 (resume an idle merged partial);
// its park, continue, lift and expire rules are gone. Their parts live here: THE PARK END (holdEnd, always on, owner
// 16.12) turns a park that ends while another task holds one of its files into parked.reclaim (no PARK END line means
// it ended as today), and a running reviewer of the round keeps the task from the park (reviewerRunning, the time-log
// rows the pulse passes as reviewRows). Order in step: markGone, holdEnd, reclaimReady, continuePlan, planParks.
//
// Only a park this module made is lifted here: an owner's park (`ravenseat park`) stays until `ravenseat continue`.
// Mutates the queue it is given (call it inside the queue lock); no file, git or process of its own. Used by:
// cli/pulseCheck.mjs (each pulse, under the lock). Tested in tests/orchestrator/lib/__tests__/autoUnblock.test.ts.
// =============================================================
'use strict';

const C = require('./logic/conflicts.js');
const B = require('./logic/base.js');
const AS = require('./awayStops.js');
const AH = require('./autonomyHold.js');
const { holdSentence } = require('./reviewIdle.js');

/** The `parked.by` of a park this module made (only these are continued here). */
const AUTO_BY = C.AUTO_PARK_BY;
/** The time log events (times.jsonl). */
const PARK_EVENT = 'auto-parked';
const CONTINUE_EVENT = 'auto-continued';
/** PARK-MERGE-1B: a park whose end waits for its files (holdEnd). */
const END_WAIT_EVENT = 'park-end-waits';
/** PARK-MERGE-1B: a late-started agent whose files another task took meanwhile (continuePlan, the ACTION line). */
const LATE_WAIT_EVENT = 'late-start-waits';
/** The open block codes that mean the task waits on the owner (as lib/pulseJammed.js). */
const OWNER_CODES = new Set(['track-question', 'owner-question']);
/** At most this many blocked ids are named in a reason or line; parked.reason is capped like focus.js park. */
const MAX_NAMED = 5;
const REASON_MAX = 200;

const asSet = (x) => (x instanceof Set ? x : new Set(Array.isArray(x) ? x : []));
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 3).trimEnd()}...`);
const named = (ids) => ids.slice(0, MAX_NAMED).join(', ') + (ids.length > MAX_NAMED ? ', ...' : '');

/**
 * Why the task waits on the owner now, or null when it does not: { why: string[], ids: string[] } (ids: the open
 * question and stop ids, for the record on the park).
 * @param {object} o the task
 * @param {{ resolved?: Iterable<string>|Set<string>, question?: Record<string, object> }} queueParts
 */
function ownerWaitOf(o, { resolved = [], question = {} } = {}) {
  const done = asSet(resolved instanceof Set ? resolved : [...(resolved ?? [])]);
  const why = [];
  const ids = [];
  const add = (text, id) => {
    if (!why.includes(text)) why.push(text);
    if (id && !ids.includes(id)) ids.push(id);
  };
  const block = B.openBlockOf(o);
  if (block && OWNER_CODES.has(block.code)) {
    const reg = Array.isArray(block.registered) ? block.registered : [];
    const open = reg.filter((id) => !done.has(id));
    if (Number(block.unfilled) > 0 || !reg.length || open.length) {
      const kind = block.code === 'track-question' ? 'track question' : 'owner question';
      if (open.length) for (const id of open) add(`${kind} ${id}`, id);
      else add(kind, null);
    }
  }
  for (const id of Array.isArray(o?.waiting_on) ? o.waiting_on : []) if (!done.has(id)) add(`owner question ${id}`, id);
  for (const id of Array.isArray(o?.merge_waiting_on) ? o.merge_waiting_on : []) if (!done.has(id)) add(`merge hold ${id}`, id);
  for (const s of AS.openStops(o?.id, question, done)) add(`away-mode stop ${s.kind} (${s.id})`, s.id);
  return why.length ? { why, ids } : null;
}

/** AUTO-PARK-2: the wait kinds (parked.wait_kind). Only OWNER_KIND waits OWNER_WAIT_MIN and is continued when over. */
const OWNER_KIND = 'owner';
const WAIT_KINDS = Object.freeze([
  OWNER_KIND,
  'merge-ready',
  'gate-red',
  'fix-cap',
  'partial-rest',
  'receive-pending',
  // PARK-UNBLOCK-3 item 2: another open block (merge-conflict, merge-stopped, merge-guard, merge-hold, a hung run,
  // other) and open review items (deferred LOWs left out) wait with no agent too.
  'blocked',
  'review-items',
]);
/** PARK-MERGE-1A: the wait kinds continuePlan continues once the owner's wait is over. */
const CONTINUE_KINDS = new Set([OWNER_KIND, 'fix-cap']);
/** The open block codes of a red gate that waits for a fix round. */
const GATE_RED_CODES = new Set(['gate-red', 'gate-broken']);
/** A fix-round cap question id (doneCheck.js capQuestionId: `<id>.fixcap<used>`). */
const FIXCAP_ID = /\.fixcap\d+(?:\.\d+)?$/;
const KIND_TEXT = {
  'merge-ready': 'ready, waits for merge',
  'gate-red': 'its gate is red, waits for a fix round',
  'fix-cap': 'at its fix-round cap, waits for the owner and a gate rerun',
  'partial-rest': 'delivered in part, waits for the rest',
  'receive-pending': 'delivered, waits for receive',
  blocked: 'blocked, waits for the orchestrator',
  'review-items': 'has open review items, waits for a fix round',
};

/**
 * AUTO-PARK-2 item 1: what a review task with no agent waits on now: { kind, why: string[], ids: string[] }. In order: an owner wait (ownerWaitOf; 'fix-cap' when every open id is a fix-cap question),
 * a red gate block, any other open block ('blocked', PARK-UNBLOCK-3), open review items that hold the files
 * ('review-items', a deferred LOW left out), a partial delivery not merged
 * ('partial-rest'), a delivery newer than its review ('receive-pending'), else 'merge-ready'. Pure.
 * @param {object} o  @param {{ resolved?: Iterable<string>, question?: object }} parts
 */
function waitKindOf(o, parts = {}) {
  const owner = ownerWaitOf(o, parts);
  if (owner) {
    const kind = owner.ids.length && owner.ids.every((id) => FIXCAP_ID.test(id)) ? 'fix-cap' : OWNER_KIND;
    return { kind, ...owner };
  }
  const block = B.openBlockOf(o);
  if (block && GATE_RED_CODES.has(block.code)) return { kind: 'gate-red', why: [`${KIND_TEXT['gate-red']} (open block ${block.code})`], ids: [] };
  // PARK-UNBLOCK-3 item 2: any other open block and open review items are waits with no agent too (before, null: such a
  // task kept its files however long it sat). A deferred LOW (conflicts.js holdsReviewItem) holds nothing.
  if (block) return { kind: 'blocked', why: [`${KIND_TEXT.blocked} (open block ${block.code})`], ids: [] };
  const items = (Array.isArray(o?.review_items) ? o.review_items : []).filter(C.holdsReviewItem);
  if (items.length) return { kind: 'review-items', why: [`${KIND_TEXT['review-items']} (${items.length} open)`], ids: [] };
  const pick = (kind) => ({ kind, why: [KIND_TEXT[kind]], ids: [] });
  if (o?.delivered_partial === true && !o.merge_commit) return pick('partial-rest');
  const delivered = Math.max(...[msOf(o?.delivered), msOf(o?.report_received)].filter(Number.isFinite), -Infinity);
  const reviewed = msOf(o?.review_at ?? o?.t_receive);
  if (Number.isFinite(delivered) && Number.isFinite(reviewed) && delivered > reviewed) return pick('receive-pending');
  return pick('merge-ready');
}

/**
 * AUTO-PARK-2 (owner 16.12 on a file grant): is the card a FILE GRANT for the task (an `actions` entry, lib/questionActions.js,
 * that adds files to it)? Such an owner wait parks at once, with no OWNER_WAIT_MIN.
 * ASK-LESS-1: never a fix-round question (lib/doneCheck.js registerCapQuestion): it asks what a guard should do, and the
 * files only follow one choice. "Keep the guard" is no declined grant, so the task goes on after it as before.
 */
function grantCard(card, id) {
  const acts = card?.actions;
  if (/^fix-round cap \(/.test(String(card?.source ?? ''))) return false;
  if (!acts || typeof acts !== 'object') return false;
  return Object.values(acts).some((a) => a?.task === id && Array.isArray(a.addFiles) && a.addFiles.length > 0);
}

/**
 * The waiting tasks a park can help: { waiting, free }. AUDIT-QUEUE-1: the criteria are the ordinary start's own
 * (logic/select.js selectNext): not held, not out of the ranking (ranking.js focusSpace: parked, a paused project, outside
 * a focus that keeps the rest out) and no blocker (conflicts.js blockerParts: a dependency, an open question, a block, the
 * batch queue) but conflicts. A conflict is what the park removes, so `waiting` keeps those tasks, however many hold their
 * files; `free` are the ones with no blocker at all, which wait only for a limit.
 */
function waitingTasks(queue, { now, heldIds }) {
  const tasks = queue?.tasks ?? [];
  const waiting = [];
  const free = [];
  const all = tasks.filter((w) => w?.status === 'waiting' && !B.holdOf(w) && !heldIds.has(w.id));
  if (!all.length) return { waiting, free };
  const ranking = require('./logic/ranking.js');
  const k = ranking.rankingContext(queue, now);
  for (const w of all) {
    if (ranking.focusSpace(w, k).out) continue;
    const parts = C.blockerParts(w, tasks, queue.resolved ?? []);
    if (parts.some((p) => p.type !== 'conflict')) continue;
    waiting.push(w);
    if (!parts.length) free.push(w);
  }
  return { waiting, free };
}

/** A time field as ms (an ISO text or a number); NaN when missing. */
const msOf = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN);

/**
 * Was the task resumed after its last delivery (a round at work that has not delivered yet)? HF2-PARK (A4): only a
 * `continue` round (the agent goes on, no attempt of its own) counts by itself; a new round (a fix round receive
 * prepared, a resume with a fresh agent) is at work only through its attempt, which conflicts.js idleReview reads
 * (liveAttempt), so a round that never got an agent no longer blocks the park forever. A reservation made for that
 * round that has not ended keeps it open even past its TTL: its agent may still start late, and a park would release
 * the files under it (conflicts.js autoParkResumed lifts such a park on the late start too).
 * PARK-MERGE-1B (review H): the reservation counts only within its TTL (attempt.js isExpired with reservationTtlMin, the
 * bound liveAttempt uses), since a receive-prepared round that never started is never marked gone and the task never
 * parked. Safe now because a late start takes no file back by itself: conflicts.js lateStart, and continuePlan lifts
 * the park only when no other active task holds one of its files (else parked.reclaim). A continue round stays open with
 * no ceiling: it has no attempt, so a continued agent that still works gives no start to check, and conflicts.js
 * idleReview keeps its full claim (CLAIM-SSOT-1); a park would release files under a live agent with no check after.
 */
function roundOpen(o, now = Date.now()) {
  const last = Array.isArray(o?.resumed) ? o.resumed.at(-1) : null;
  const at = msOf(last?.time);
  if (!Number.isFinite(at)) return false;
  const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
  if (delivered > at) return false;
  if (last.mode === 'continue') return true;
  const AT = require('./logic/attempt.js');
  const cur = AT.current(o);
  return (
    cur?.state === 'reserved' &&
    !C.staleRunning(cur) &&
    msOf(cur.reserved) >= at &&
    !AT.isExpired(cur, { now, ttlMin: AT.reservationTtlMin(B.cfg()) })
  );
}

/**
 * Can the task be parked by auto-unblock: review, no live agent, no round resumed since its last delivery, not parked
 * or released, not held or busy?
 */
function parkable(o, { now, heldIds, busy, merging = null, reviewRows = null }) {
  if (!o || o.status !== 'review' || B.isExternalRow(o)) return false;
  if (o.parked || C.releasedNow(o, now)) return false;
  // AUTO-PARK-3 (AUTO-PARK-2 review L2): only a merge run keeps an idle task from the park when the caller reads the
  // merge runs apart (`merging`); a receive or gate run on it does not (a live agent is idleReview's). Without
  // `merging`, every busy run keeps it, as before.
  const running = merging ?? busy;
  if (B.holdOf(o) || heldIds.has(o.id) || running.has(o.id)) return false;
  // PARK-MERGE-1B: a reviewer of its round that has not answered works on it (the parity autonomyHold.js rule 2 had).
  if (reviewerRunning(o, now, reviewRows)) return false;
  return (C.idleReview(o, now) || deliveredRunning(o, now)) && !roundOpen(o, now);
}

/**
 * PARK-MERGE-1B: does a started reviewer of the task's current round still run (logic/reviewHold.js reviewerRuns on the
 * time-log rows)? Rows not read (null): none known to run. Only the reviewer half of reviewWaitReason: its live-round
 * half (roundLive) would also count a delivered task's stale running attempt, which deliveredRunning parks on purpose.
 */
function reviewerRunning(o, now, rows) {
  if (!Array.isArray(rows)) return false;
  const RH = require('./logic/reviewHold.js');
  return RH.hasReviewers(o) && RH.reviewerRuns(o, rows, { now }).running.length > 0;
}

/**
 * PARK-UNBLOCK-3 item 2: is the task's current attempt still marked `running` although its track delivered after the
 * attempt began (delivered or report_received, the track-result.md time, newer than the attempt's start)? The agent
 * hands back on delivery, so the stored state lags and no agent works on it: idle for the park (a stale attempt, the
 * gone mark, is idle already through conflicts.js idleReview). A kept gone mark (the agent showed life) is never idle.
 * cicd-RV49 (PARK-UNBLOCK-3 review L1): only DELIVERED_GRACE_MS after the delivery, so an agent still winding down
 * (its hand-back, a last commit) is not parked under its feet.
 */
function deliveredRunning(o, now = Date.now()) {
  const cur = require('./logic/attempt.js').current(o);
  if (cur?.state !== 'running' || cur.gone?.kept) return false;
  const began = msOf(cur.started ?? cur.reserved);
  const delivered = Math.max(...[msOf(o?.delivered), msOf(o?.report_received)].filter(Number.isFinite), -Infinity);
  return Number.isFinite(began) && delivered > began && now - delivered >= DELIVERED_GRACE_MS;
}

/** cicd-RV49: how long a delivered task's attempt still marked running is left alone before it counts as idle. */
const DELIVERED_GRACE_MS = 2 * 60_000;

/**
 * AUTO-UNBLOCK-2: may a review task that waits on the owner be parked so the tasks it blocks get its files? The one
 * park guard (PARK-MERGE-1B: autonomyHold.js rule 2, the second park path, is gone):
 *   1. an owner wait older than OWNER_WAIT_MIN, read by autonomyHold.js ownerWaits (the same wait start; a wait whose
 *      start is not recorded never counts, and when no start is recorded at all it fails closed);
 *   2. no unmerged change on the task's branch to a file a blocked task owns: `unmerged(o)` gives the files the branch
 *      changes that still differ from the base tip; not a function, not a list or a throw: fails closed. The one reader
 *      is cli/pulseCheck.mjs unmergedFiles, which the pulse passes to planParks (KS-S30, autonomi-RV1 gap L1).
 * `code` says which: 'ok', 'none' (no open owner wait), 'short', 'start-unknown', 'diff-unread', 'contested'.
 * AUTO-PARK-2: `kind` (waitKindOf) other than 'owner' skips step 1 (no minimum wait); an owner wait on a FILE GRANT card
 * for the task skips the minimum too; under locks.mode soft step 2 is skipped (the merge order decides). Pure apart
 * from `unmerged` and the lock mode (config).
 * @param {object} o the task
 * @param {object[]} blocked the waiting tasks its claim blocks (their owned_files are the contested files)
 * @param {{ now?: number, resolved?: Iterable<string>, question?: object, unmerged?: ((o: object) => string[]|null)|null,
 *   also?: string[] }} [facts] `also`: more open owner-card ids to time (the away stops, which ownerWaits does not read
 *   by itself); a card is timed by the `added_at` the registry stamps (logic/questions.js setQuestion), as any card
 * @returns {{ ok: boolean, code: string, reason: string, first?: { id: string, since: number }, waits: { id: string,
 *   since: number }[] }}
 */
function parkGuard(o, blocked, { now = Date.now(), resolved = [], question = {}, unmerged = null, also = [], kind = OWNER_KIND } = {}) {
  let waits = [];
  let first = null;
  if (kind === OWNER_KIND) {
    const listed = new Set([...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? [])]);
    const extra = (also ?? []).filter((id) => !listed.has(id));
    const timed = extra.length ? { ...o, waiting_on: [...(o?.waiting_on ?? []), ...extra] } : o;
    waits = AH.ownerWaits(timed, { resolved: new Set(resolved ?? []), question: question ?? {} });
    if (!waits.length) return { ok: false, code: 'none', reason: 'it does not wait on the owner', waits };
    // AUTO-PARK-2 (owner 16.12): a FILE GRANT card for the task parks at once (no OWNER_WAIT_MIN, no start needed).
    first = waits.find((w) => grantCard(Object.hasOwn(question ?? {}, w.id) ? question[w.id] : null, o?.id)) ?? null;
    if (!first) {
      const known = waits.filter((w) => Number.isFinite(w.since));
      if (!known.length)
        return {
          ok: false,
          code: 'start-unknown',
          reason: `the start of its owner wait (${named(waits.map((w) => w.id))}) is not recorded, so it is not parked (fail closed)`,
          waits,
        };
      const old = known.filter((w) => now - w.since > AH.OWNER_WAIT_MIN * 60_000);
      if (!old.length) return { ok: false, code: 'short', reason: `it has waited on the owner under ${AH.OWNER_WAIT_MIN} min`, waits };
      first = [...old].sort((p, q) => p.since - q.since)[0];
    }
  } else if (!WAIT_KINDS.includes(kind)) return { ok: false, code: 'none', reason: `unknown wait kind ${kind}`, waits };
  const on = first ? first.id : kind;
  const pass = { ok: true, code: 'ok', reason: first ? `waits on ${first.id}` : `waits: ${kind}`, ...(first ? { first } : {}), waits };
  // AUTO-PARK-2 item 2: under locks.mode soft an overlap with a blocked task's files never refuses the park (also on a
  // protected or hard path): the started track gets a note (conflicts.js parkedDiffNotes), the merge order decides.
  if (C.locksMode() === 'soft') return pass;
  let changed = null;
  try {
    changed = typeof unmerged === 'function' ? unmerged(o) : null;
  } catch {
    changed = null; // error-ignored: an unreadable diff fails closed below
  }
  if (!Array.isArray(changed))
    return {
      ok: false,
      code: 'diff-unread',
      reason: 'its branch diff against the base could not be read, so it is not parked (fail closed)',
      ...(first ? { first } : {}),
      waits,
    };
  const hit = [];
  for (const w of blocked ?? [])
    for (const f of changed)
      if ((w?.owned_files ?? []).some((g) => C.fileOverlap(f, g)) && !hit.some((h) => h.file === f)) hit.push({ file: f, by: w.id });
  if (hit.length)
    return {
      ok: false,
      code: 'contested',
      reason: `its branch has unmerged changes to ${named(hit.map((h) => h.file))}, which ${named([...new Set(hit.map((h) => h.by))])} would own, so it keeps them while it waits on ${on}`,
      ...(first ? { first } : {}),
      waits,
    };
  return pass;
}

/** PARK-MERGE-1A: how long a hand continue keeps the auto park off while the same wait is open. */
const SKIP_MAX_H = 24;
/** A skip stamped further ahead than this is not trusted (fail toward the park). */
const SKIP_CLOCK_SLACK_MS = 5 * 60_000;

/**
 * PARK-MERGE-1A: the `auto_park_skip` a hand continue of an auto park stamps (logic/focus.js proceed byHand): the wait
 * it was continued through, { at, kind, ids } (waitKindOf now, ids sorted). Pure.
 */
function skipStamp(o, queue, now = new Date().toISOString()) {
  const wait = waitKindOf(o, { resolved: new Set(queue?.resolved ?? []), question: queue?.question ?? {} });
  const at = typeof now === 'number' ? new Date(now).toISOString() : String(now);
  return { at, kind: wait.kind, ids: [...wait.ids].map(String).sort() };
}

/**
 * PARK-MERGE-1A: does the task's auto_park_skip still keep the auto park off for `wait` (waitKindOf now)? Only while the
 * wait is the same one (kind and sorted ids), no resume or delivery came after the continue, and under SKIP_MAX_H hours
 * passed. It suppresses only the park: the decide card and the waiter's blocker line stay. Pure.
 */
function skipActive(o, wait, nowMs) {
  const s = o?.auto_park_skip;
  if (!s || typeof s !== 'object' || !wait) return false;
  const at = msOf(s.at);
  if (!Number.isFinite(at) || at > nowMs + SKIP_CLOCK_SLACK_MS || nowMs - at >= SKIP_MAX_H * 3_600_000) return false;
  const resumedAt = msOf((Array.isArray(o.resumed) ? o.resumed.at(-1) : null)?.time);
  if (Number.isFinite(resumedAt) && resumedAt > at) return false;
  const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
  if (delivered > at) return false;
  if (s.kind !== wait.kind) return false;
  const was = Array.isArray(s.ids) ? s.ids.map(String) : [];
  const now = [...wait.ids].map(String).sort();
  return was.length === now.length && was.every((id, i) => id === now[i]);
}

/** PARK-MERGE-1A: the pulse line for a park the hand continue's skip kept off (display). */
function skippedLine(s, { cli = 'ravenseat' } = {}) {
  return (
    `AUTO-PARK SKIPPED ${s.id}: continued by hand while it still waits (${s.kind}); it keeps ` +
    `${s.files.length ? named(s.files) : 'its slot (a full limit)'}, which ` +
    `${named(s.blocked)} need. It is parked again when the wait changes, after a resume or delivery, or ${SKIP_MAX_H} h ` +
    `after the continue (${cli} park ${s.id} parks it now).`
  );
}

/** The guard codes that give an AUTO-PARK HELD line (a short wait or no wait is quiet). */
const HELD_CODES = new Set(['start-unknown', 'diff-unread', 'contested']);

/**
 * The parks and the held parks now: { park: [{ id, why, ids, blocked, files, reason }], held: [{ id, code, reason }] },
 * in queue order. `blocked` the waiting tasks its claim blocks (conflictPart of the waiter against it), `files` the
 * files named in those conflicts; `held` the tasks parkGuard stopped with a line to give.
 */
function planParks(queue, { now = Date.now(), heldIds = [], busy = [], merging = null, unmerged = null, reviewRows = null } = {}) {
  const tasks = queue?.tasks ?? [];
  const opts = { now, heldIds: asSet([...heldIds]), busy: asSet([...busy]), merging: merging == null ? null : asSet([...merging]), reviewRows };
  const { waiting, free } = waitingTasks(queue, opts);
  const held = [];
  const skipped = [];
  if (!waiting.length) return { park: [], held, skipped };
  const parts = { resolved: new Set(queue?.resolved ?? []), question: queue?.question ?? {} };
  const cache = new Map();
  const diff = typeof unmerged === 'function'
    ? (o) => {
        if (!cache.has(o.id)) cache.set(o.id, unmerged(o));
        return cache.get(o.id);
      }
    : null;
  const out = [];
  for (const o of tasks) {
    if (!parkable(o, opts)) continue;
    const wait = waitKindOf(o, parts);
    if (!wait) continue;
    const blocked = [];
    const files = [];
    for (const w of waiting) {
      if (w.id === o.id) continue;
      const k = C.conflictPart(w, o);
      if (!k) continue;
      blocked.push(w.id);
      if (!files.includes(k.name)) files.push(k.name);
    }
    if (!blocked.length) continue;
    const blockedTasks = waiting.filter((w) => blocked.includes(w.id));
    const also = wait.ids.filter((id) => id.startsWith(AS.PREFIX));
    const g = parkGuard(o, blockedTasks, { now, ...parts, unmerged: diff, also, kind: wait.kind });
    if (!g.ok) {
      if (HELD_CODES.has(g.code)) held.push({ id: o.id, code: g.code, reason: g.reason });
      continue;
    }
    // PARK-MERGE-1A: a hand continue of this wait keeps the park off (skipActive), with one line naming the files.
    if (skipActive(o, wait, now)) {
      skipped.push({ id: o.id, kind: wait.kind, blocked, files });
      continue;
    }
    const what = wait.kind === OWNER_KIND ? `waits on the owner (${wait.why.join('; ')})` : `${wait.why.join('; ')} (no agent)`;
    const reason = cut(`${what}; its claim blocked ${named(blocked)}`, REASON_MAX);
    out.push({ id: o.id, kind: wait.kind, why: wait.why, ids: wait.ids, blocked, files, reason });
  }
  out.push(...capacityParks(queue, { tasks, free, planned: out, opts, parts, diff, now, skipped }));
  return { park: out, held, skipped };
}

/** The wait kinds a capacity park leaves out: the task still needs work, so it parks only on a file overlap. */
const CAPACITY_SKIP = new Set(['blocked', 'review-items']);

/**
 * PARK-UNBLOCK-3 item 1: the parks that free a full limit with no file overlap. When maxReview is full (select.js stops
 * every new start but fix and unblock tasks), or maxPerDomain of a domain, or maxDb, is full, and a waiting task with no
 * blocker (it could start but for that limit) waits, the oldest idle review tasks that count toward that limit are
 * parked, as many as free one slot, through parkGuard like any park. Nothing is parked when the idle ones cannot free
 * the slot (a park that frees nothing only hides work). A held guard is quiet here (the file parks name theirs).
 * maxPerDomain: only an idle task that still holds a slot; one that is set aside does not count there (guards.js spaceUse).
 * Pure apart from the limits (guards.js spaceUse with the busy ids given, so no run reading).
 * Fix round 1 (M1): the wait kinds in CAPACITY_SKIP are never capacity parked.
 * @returns {{ id, kind, why, ids, blocked, files, reason }[]}
 */
function capacityParks(queue, { tasks, free, planned, opts, parts, diff, now, skipped = [] }) {
  const G = require('./logic/guards.js');
  // The merge runs when the caller reads them apart (parkable), as fill counts: a receive run holds no slot.
  const use = G.spaceUse(queue, { now, busy: opts.merging ?? opts.busy });
  const g = use.limits;
  const taken = new Set(planned.map((p) => p.id));
  // `free`: the waiting tasks that could start but for a limit (waitingTasks).
  if (!free.length) return [];
  const delivered = (o) => {
    const t = [msOf(o.delivered), msOf(o.report_received), msOf(o.review_at)].filter(Number.isFinite);
    return t.length ? Math.min(...t) : Infinity;
  };
  // The idle review tasks that may be parked, oldest delivery first (queue order breaks a tie).
  const idle = tasks
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => !taken.has(o.id) && parkable(o, opts))
    .sort((p, q) => delivered(p.o) - delivered(q.o) || p.i - q.i)
    .map(({ o }) => o);
  const out = [];
  const tryPark = (pool, need, limitText, forIds) => {
    if (need <= 0) return;
    const picks = [];
    for (const o of pool) {
      if (picks.length >= need) break;
      if (taken.has(o.id)) continue;
      const wait = waitKindOf(o, parts);
      // Fix round 1 (M1): a task that still needs work (an open block, open review items) only parks on a file overlap;
      // a capacity park of it would never come back by itself (those kinds return only by merge or resume).
      if (!wait || CAPACITY_SKIP.has(wait.kind)) continue;
      // PARK-MERGE-1A: a hand continue of this wait keeps the capacity park off too. PARK-MERGE-1B: with the same
      // AUTO-PARK SKIPPED line as a file park (once per task).
      if (skipActive(o, wait, now)) {
        if (!skipped.some((s) => s.id === o.id)) skipped.push({ id: o.id, kind: wait.kind, blocked: [...forIds], files: [] });
        continue;
      }
      const also = wait.ids.filter((id) => id.startsWith(AS.PREFIX));
      const gd = parkGuard(o, [], { now, ...parts, unmerged: diff, also, kind: wait.kind });
      if (!gd.ok) continue;
      picks.push({ o, wait });
    }
    // Only when the parks free the slot.
    if (picks.length < need) return;
    for (const { o, wait } of picks) {
      taken.add(o.id);
      const what = wait.kind === OWNER_KIND ? `waits on the owner (${wait.why.join('; ')})` : `${wait.why.join('; ')} (no agent)`;
      const reason = cut(`${what}; ${limitText} is full, so ${named(forIds)} can start`, REASON_MAX);
      out.push({ id: o.id, kind: wait.kind, why: wait.why, ids: wait.ids, blocked: [...forIds], files: [], reason });
    }
  };
  const inReview = new Set(use.reviewIds);
  if (use.reviewFull) {
    const need = use.review - use.maxReview + 1 - planned.filter((p) => inReview.has(p.id)).length;
    tryPark(idle.filter((o) => inReview.has(o.id)), need, `the review column (maxReview ${use.maxReview})`, free.map((w) => w.id));
  }
  // A park made above frees its domain and DB slot too (guards.js spaceUse leaves parked tasks out).
  const freed = (pred) => [...planned, ...out].filter((p) => pred(tasks.find((o) => o.id === p.id))).length;
  // DOMAIN-CAP-REVIEW-1: a task set aside holds no domain slot, so parking it frees none. Left are the idle ones that
  // still hold one: delivered, with an attempt or round that still counts as live (reviewHold.js roundLive).
  const holds = new Set(use.slotHolderIds);
  for (const [domain, count] of use.perDomain) {
    if (count < g.maxPerDomain) continue;
    const forIds = free.filter((w) => w.domain === domain).map((w) => w.id);
    if (!forIds.length) continue;
    const inDomain = (o) => o?.domain === domain && holds.has(o.id);
    tryPark(idle.filter(inDomain), count - g.maxPerDomain + 1 - freed(inDomain), `domain ${domain} (maxPerDomain ${g.maxPerDomain})`, forIds);
  }
  if (use.db >= g.maxDb) {
    const forIds = free.filter((w) => B.hasMigr(w)).map((w) => w.id);
    const need = use.db - g.maxDb + 1 - freed((o) => !!o && B.hasMigr(o));
    if (forIds.length) tryPark(idle.filter((o) => B.hasMigr(o)), need, `the DB slots (maxDb ${g.maxDb})`, forIds);
  }
  return out;
}

/**
 * The tasks to park now: [{ id, why, ids, blocked, files, reason }], in queue order (planParks without the held list).
 * @param {object} queue
 * @param {{ now?: number, heldIds?: Iterable<string>, busy?: Iterable<string>,
 *   unmerged?: ((o: object) => string[]|null)|null }} [facts] `unmerged` missing: nothing is parked (fail closed)
 */
function parkPlan(queue, facts = {}) {
  return planParks(queue, facts).park;
}

/** AUTO-UNBLOCK-2: the pulse line for a park the guard stopped (display). */
function heldLine(h) {
  return `AUTO-PARK HELD ${h.id}: not parked: ${h.reason}.`;
}

/**
 * Parks the planned tasks (mutates the queue): `parked: { by: 'auto-unblock', at, reason, wait_on }`. A task that
 * changed under the lock (parked meanwhile, gone, not review) is skipped. Returns the plan entries applied.
 * @param {object} queue
 * @param {ReturnType<typeof parkPlan>} plan
 * @param {{ now?: string }} [opts]
 */
function applyPark(queue, plan, { now = new Date().toISOString() } = {}) {
  const perId = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  const done = [];
  for (const p of plan ?? []) {
    const o = perId.get(p.id);
    if (!o || o.status !== 'review' || o.parked) continue;
    // AUTO-PARK-2: the wait kind is recorded; a wait with no question ids names its kind in wait_on.
    const kind = p.kind ?? OWNER_KIND;
    o.parked = { by: AUTO_BY, at: now, reason: p.reason, wait_on: p.ids?.length ? [...p.ids] : [kind], wait_kind: kind };
    // PARK-MERGE-1A: a skip that no longer applied (the plan checked it) goes with the new park.
    delete o.auto_park_skip;
    done.push(p);
  }
  return done;
}

/**
 * Continues the tasks auto-unblock parked whose owner wait is over (mutates the queue), with the `continue` logic
 * (logic/focus.js proceed, by the orchestrator): claims again, or stays parked with parked.reclaim when another task
 * holds a file now. A task already waiting to reclaim is left to fill (focus.js reclaimReady).
 * @returns {{ continued: string[], waits: { id: string, with: string, text: string }[] }}
 */
function continuePlan(queue, { now = new Date().toISOString() } = {}) {
  const parts = { resolved: new Set(queue?.resolved ?? []), question: queue?.question ?? {} };
  const nowMs = Date.parse(now);
  // PARK-MERGE-1A: every auto park (conflicts.js isAutoPark), also a legacy keyed `by: 'autonomy'` park whose proof key
  // fell out of auto-transitions.json: no hand path can write either label any more (logic/focus.js reservedByError).
  const mine = (queue?.tasks ?? []).filter((o) => C.isAutoPark(o));
  // Not in review any more (merged, cancelled, back to waiting) or taken up again (a resume, or a live attempt reserved
  // since the park: both checked the claim; conflicts.js autoParkResumed already counts its full claim): the park is
  // lifted, with nothing to claim here. An older attempt that turns live again never lifts it (fix round 2).
  const lifted = [];
  const dropped = [];
  const late = { lifted: [], waits: [] };
  for (const o of mine) {
    if (o.status !== 'review' || C.autoParkResumed(o, nowMs)) {
      delete o.parked;
      // AUD-B6-2: a dropped park on a task that left review is a change too (step's `changed` writes the queue).
      (o.status === 'review' ? lifted : dropped).push(o.id);
      continue;
    }
    // PARK-MERGE-1B: a late start (conflicts.js lateStart) passed no claim check: it takes its files back only when no
    // other active task holds one; otherwise it waits via parked.reclaim (never two tasks on one file).
    if (o.parked.reclaim || !C.lateStart(o, nowMs)) continue;
    const k = C.locksMode() === 'soft' ? C.claimConflictParts(o, queue.tasks).hard : C.claimConflict(o, queue.tasks);
    if (!k) {
      delete o.parked;
      late.lifted.push(o.id);
      continue;
    }
    // The agent works on while its files stay released: the orchestrator decides (stop it, or let it finish and resume
    // once the holder is done). One ACTION line, once: the reclaim mark keeps the next pulse from asking again.
    const cur = require('./logic/attempt.js').current(o);
    o.parked = { ...o.parked, reclaim: { at: now, with: k.with, text: k.text } };
    late.waits.push({ id: o.id, with: k.with, text: k.text, attempt: cur?.id ?? null, started: cur?.started ?? null });
  }
  // AUTO-PARK-2: only an owner wait (or a park from before wait_kind) is continued when it is over; the other kinds come
  // back by merge (the task leaves review) or resume (autoParkResumed), never by themselves here. PARK-MERGE-1A (A4): a
  // fix-cap wait is the owner's too and is continued once answered. A legacy autonomy park also needs every question id
  // it recorded resolved (an id with '@' names a block, which ownerWaitOf reads).
  const legacyOpen = (o) =>
    o.parked.by !== AUTO_BY &&
    (Array.isArray(o.parked.wait_on) ? o.parked.wait_on : [])
      .map(String)
      .some((id) => !id.includes('@') && !WAIT_KINDS.includes(id) && !parts.resolved.has(id));
  const ready = mine
    .filter(
      (o) =>
        o.parked &&
        !o.parked.reclaim &&
        // AUTO-PARK-3: an answered FILE GRANT is never continued here: approved, its next round (resume) lifts the
        // park; declined, it stays parked with the reason.
        !o.parked.grant &&
        CONTINUE_KINDS.has(o.parked.wait_kind ?? OWNER_KIND) &&
        !ownerWaitOf(o, parts) &&
        !legacyOpen(o),
    )
    .map((o) => o.id);
  if (!ready.length) return { continued: lifted, waits: [], late, dropped };
  const r = require('./logic/focus.js').proceed(queue, ready, { by: 'orchestrator', now });
  if (r.error?.length) return { continued: lifted, waits: [], late, dropped };
  const perId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  // A soft wait (locks.mode soft) continued anyway: it is in `still`, and its SOFT LOCK line stays in `soft`.
  const waits = (r.waits ?? []).filter((w) => !w.soft);
  for (const w of waits) {
    const o = perId.get(w.id);
    if (o?.parked) o.parked = { ...o.parked, reason: cut(`answered; waits for ${w.with} to claim its files again (${w.text})`, REASON_MAX) };
  }
  return { continued: [...lifted, ...(r.still ?? [])], waits, soft: (r.waits ?? []).filter((w) => w.soft), late, dropped };
}

/**
 * AUTO-PARK-3 (owner 16.12 bonus b): the owner's answer to a FILE GRANT card (grantCard) for a task the queue parked
 * while it waited on that card. Called by resolve under the same lock as the answer, before continuePlan. Mutates the
 * queue:
 *   - approve (the picked option's action adds files to the task and was applied, `applied`): `parked.grant` and
 *     `grant_resume` { sp, at, files } are recorded; the park stays until the next round (resume --reason context, which
 *     lifts it, cli/run.mjs liftParkOnResume), and grantStartLines lists the START line until its agent starts;
 *   - decline (a picked option with no action for the task): `parked.grant` with the choice, and the park's reason says
 *     why; continuePlan never continues it (a hand continue or resume does).
 * A free answer (no choice) changes nothing here. AUD-B3-5 (B11): the task's own grant picked but not applied (every
 * file refused, not the owner's answer) keeps it parked (`grant.answer` 'not-applied'); `granted` (the files the action
 * added or the task already owned) is what an approval lists.
 * @param {object} queue  @param {string} sp the question id
 * @param {{ picked?: string|null, applied?: boolean, granted?: string[]|null, now?: string }} [o]
 * @returns {{ id: string, sp: string, approved: boolean, files: string[], choice: string|null }[]}
 */
function grantAnswer(queue, sp, { picked = null, applied = false, granted = null, now = new Date().toISOString() } = {}) {
  const card = queue?.question?.[sp];
  const acts = card?.actions && typeof card.actions === 'object' ? card.actions : null;
  if (!acts || picked == null) return [];
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (!grantCard(card, o?.id) || o.status !== 'review' || !C.isAutoPark(o) || o.parked.reclaim) continue;
    const on = Array.isArray(o.parked.wait_on) ? o.parked.wait_on.map(String) : [];
    if (!on.includes(sp)) continue;
    const act = Object.hasOwn(acts, picked) ? acts[picked] : null;
    const mine = act?.task === o.id && Array.isArray(act.addFiles) && act.addFiles.length > 0;
    // AUD-B3-5 (B11): the owner picked this task's grant but nothing was applied (every file refused, not --by owner,
    // an error): it stays parked with the reason, never continued as if the grant were in.
    // A task that already owns every file of the grant (granted by hand before this answer) has it: approved below.
    const owns = mine && act.addFiles.every((f) => (o.owned_files ?? []).includes(f));
    if (mine && !applied && !owns) {
      o.parked = {
        ...o.parked,
        grant: { sp, answer: 'not-applied', choice: picked, at: now },
        reason: cut(`file grant ${sp} (${picked}) was answered but no file was granted; it stays parked until a hand continue or resume`, REASON_MAX),
      };
      out.push({ id: o.id, sp, approved: false, files: [], choice: picked, notApplied: true });
      continue;
    }
    if (mine) {
      // AUD-B3-5 (B11): a partial grant lists only the files it gave; the refused ones are not the task's.
      const files = Array.isArray(granted) && granted.length ? [...granted] : [...act.addFiles];
      o.parked = { ...o.parked, grant: { sp, answer: 'approved', at: now, files } };
      o.grant_resume = { sp, at: now, files };
      out.push({ id: o.id, sp, approved: true, files, choice: picked });
      continue;
    }
    o.parked = {
      ...o.parked,
      grant: { sp, answer: 'declined', choice: picked, at: now },
      reason: cut(`the owner declined file grant ${sp} (${picked}); it stays parked until a hand continue or resume`, REASON_MAX),
    };
    out.push({ id: o.id, sp, approved: false, files: [], choice: picked });
  }
  return out;
}

/**
 * AUD-B3-5 (B11, review M3): what a FILE GRANT action result (lib/questionActions.js applyAction) granted, for resolve:
 * the files added or already owned; applied only when that is at least one file and the action had no error (a full
 * refusal applies nothing). Pure.
 * @returns {{ granted: string[], applied: boolean }}
 */
function grantResultOf(result) {
  const ok = result && typeof result === 'object' && !result.error;
  const granted = ok ? [...(Array.isArray(result.add) ? result.add : []), ...(Array.isArray(result.already) ? result.already : [])] : [];
  return { granted, applied: granted.length > 0 };
}

/** AUD-B3-5 (B11): an answer --by owner or theBoard in any case (--by Owner is the owner, as awayMode isOwnerBy reads it). */
function isOwnerAnswerBy(by) {
  const v = String(by ?? '').trim().toLowerCase();
  return [...require('./ownerLog.js').OWNER_BY].some((w) => w.toLowerCase() === v);
}

/** AUTO-PARK-3: resolve's line for a grant answer (display). */
function grantAnswerLine(g, { cli = 'ravenseat' } = {}) {
  if (g.notApplied)
    return `GRANT NOT APPLIED ${g.id}: ${g.sp} (${g.choice}) granted no file (see the ACTION line); it stays parked. ${cli} continue ${g.id} or ${cli} resume ${g.id} takes it back.`;
  if (!g.approved)
    return `GRANT DECLINED ${g.id}: the owner declined ${g.sp} (${g.choice}); it stays parked with its files released. ${cli} continue ${g.id} or ${cli} resume ${g.id} takes it back.`;
  return `GRANT APPROVED ${g.id}: ${g.sp} adds ${named(g.files)}; its next round (${cli} resume ${g.id} --reason context) lifts the park.`;
}

/**
 * AUTO-PARK-3: the pulse START lines for tasks whose FILE GRANT the owner approved (grant_resume) and whose agent has not
 * started since: no round prepared yet (the resume did not run or failed): the resume command; a round prepared and
 * only reserved: start its agent. Nothing once an attempt started or a delivery came after the approval. Pure.
 */
function grantStartLines(queue, { cli = 'ravenseat', scratch = null } = {}) {
  const AT = require('./logic/attempt.js');
  const out = [];
  for (const o of queue?.tasks ?? []) {
    const g = o?.grant_resume;
    if (!g || typeof g !== 'object' || !['review', 'running'].includes(o.status)) continue;
    const at = msOf(g.at);
    if (!Number.isFinite(at)) continue;
    const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
    if (delivered >= at) continue;
    const cur = AT.current(o);
    if (Number.isFinite(msOf(cur?.started)) && msOf(cur.started) >= at) continue;
    const last = Array.isArray(o.resumed) ? o.resumed.at(-1) : null;
    const files = named(Array.isArray(g.files) ? g.files : []);
    if (Number.isFinite(msOf(last?.time)) && msOf(last.time) >= at) {
      out.push(`START GRANT ${o.id}: the owner approved file grant ${g.sp} (${files}); round ${last.round ?? '?'} is prepared (resume --reason context). Next: start its agent with that round's prompt.`);
      continue;
    }
    const sc = scratch ? ` --scratchpad ${scratch}` : '';
    out.push(`START GRANT ${o.id}: the owner approved file grant ${g.sp} (${files}); its next round is not prepared yet. Next: ${cli} resume ${o.id} --reason context${sc}`);
  }
  return out;
}

/** The pulse lines for a park and a continue (display; the park needs no action). `hold`: why the task is held back from merge, or null. */
function parkLine(p, { cli = 'ravenseat', hold = null } = {}) {
  if ((p.kind ?? OWNER_KIND) !== OWNER_KIND)
    return (
      `AUTO-PARK ${p.id}: ${p.reason}. Its ${p.files.length} file(s) are released` +
      `${hold ? `. ${holdSentence(hold)}. ` : `; ${cli} merge ${p.id} or `}${cli} resume ${p.id} takes it back with no continue.`
    );
  return (
    `AUTO-PARK ${p.id}: ${p.reason}. Its ${p.files.length} file(s) are released until the owner answers; ` +
    'the decide card stays.'
  );
}

function continueLines({ continued = [], waits = [], soft = [], late = undefined } = {}, { cli = 'ravenseat', lateWaits = true } = {}) {
  return [
    // PARK-MERGE-1B: a late start has its own lines (also on resolve, cli/owner.mjs), never "the owner's wait is over".
    // The pulse passes lateWaits false: its ACTION LATE START lines are items (step().items), so wait --pulse wakes.
    ...lateStartLines(lateWaits ? late : { lifted: late?.lifted ?? [] }, { cli }),
    ...continued.map((id) => `AUTO-CONTINUE ${id}: the owner's wait is over; it claims its files again. Next: ${cli} show ${id}`),
    ...soft.map((w) => `SOFT LOCK ${w.id}: ${w.text}; continued anyway (locks.mode soft), the merge order decides.`),
    ...waits.map(
      (w) =>
        `AUTO-CONTINUE WAITS ${w.id}: the owner's wait is over, but ${w.text}; it stays parked with its files released, ` +
        `and ${cli} fill claims them again when ${w.with} is done.`,
    ),
  ];
}

/** PARK-MERGE-1B: the pulse lines for a late start (conflicts.js lateStart) after the claim check (display). */
function lateStartLines({ lifted = [], waits = [] } = {}, { cli = 'ravenseat' } = {}) {
  return [
    ...lifted.map((id) => `LATE START ${id}: an agent started after its auto park and its files are free; the park is lifted and it claims them again.`),
    ...waits.map(
      (w) =>
        `ACTION LATE START ${w.id}: its agent (attempt ${w.attempt ?? '?'}, started ${w.started ?? '?'}) started after the auto ` +
        `park and works now, but ${w.text}. It stays parked with its files released, so two tasks never own one file. ` +
        `Decide: stop that agent, or let it finish; ${cli} fill or the pulse claims its files again when ${w.with} is done.`,
    ),
  ];
}

/**
 * The owned files of the task that another active task holds now: [{ file, with, text }] (conflicts.js claimConflict per
 * file, the same check as resume and continue).
 */
function heldElsewhere(o, tasks) {
  const out = [];
  for (const f of o.owned_files ?? []) {
    const k = C.claimConflict({ ...o, owned_files: [f], shared_patch: [] }, tasks);
    if (k) out.push({ file: k.name, with: k.with, text: k.text });
  }
  return out;
}

/**
 * Fix rounds 2 and 3: may the gone mark on the task's current attempt come off? Taken off on a trial: when its attempt
 * is live again and another active task holds one of its owned files now (heldElsewhere), the mark goes back with
 * `kept: [files]` and the conflicts are returned; else null (the mark is off). Also while the task is released (parked):
 * a park can end (an owner park's `to`, a continue), and then the live attempt would claim the full list again.
 * With `kept`, conflicts.js claimOf gives the task every owned file but the kept ones (round 3, owner 15.12 "never lose
 * files a task still needs"), so fill and start cannot hand its other files away. Never two tasks on one file.
 * @returns {{ files: string[], with: string[], text: string }|null}
 */
function keptMark(o, x, tasks, nowMs) {
  const saved = x.gone;
  delete x.gone;
  if (!B.ACTIVE.has(o.status) || !C.liveAttempt(o, nowMs)) return null;
  const held = heldElsewhere(o, tasks);
  if (!held.length) return null;
  const files = held.map((h) => h.file);
  x.gone = { ...saved, kept: files };
  const same = Array.isArray(saved.kept) && saved.kept.length === files.length && saved.kept.every((f, i) => f === files[i]);
  return { files, with: [...new Set(held.map((h) => h.with))], text: held.map((h) => h.text).join('; '), changed: !same };
}

/**
 * AUTO-UNBLOCK-1 item 4: the gone marks (conflicts.js staleRunning). `gone` is the GONE rule's answer for this pulse
 * (tracks.mjs findGone: lib/trackActivity.js goneAttempts, quiet for limits.silentMin, 0 = off, cloud tasks skipped):
 * [{ id, attempt, sign }]. The current, not ended attempt of a review or running task named there gets `gone: { at, sign }`; a mark
 * on an attempt the list no longer names (the agent showed life, the limit is off) is taken off, so the full claim is
 * back, but only through the claim check (keptMark): while another task holds one of its files the mark stays with
 * `kept` (those files) and the result names the conflict. Fix round 2: `gone` null (the facts could not be read)
 * changes no mark, and a task in `unknown` (left out of the facts, such as one the owner holds) keeps its marks. A task
 * in `gateWaiting` (waiting for or running its gate) and a cloud task are never marked. Mutates the queue; returns how
 * many marks changed, or with `detail` { changed, kept: [{ id, files, with, text }], cleared: [{ id, parked }],
 * unread: string[] } (round 3: the display lines; `unread` the marked tasks when the facts could not be read).
 */
function markGone(queue, gone = [], { now = new Date().toISOString(), gateWaiting = [], unknown = [], detail = false } = {}) {
  const AT = require('./logic/attempt.js');
  const kept = [];
  const cleared = [];
  const out = (changed, unread = []) => (detail ? { changed, kept, cleared, unread } : changed);
  if (gone == null)
    return out(
      0,
      (queue?.tasks ?? []).filter((o) => C.staleRunning(AT.current(o))).map((o) => o.id),
    );
  const skip = asSet([...gateWaiting]);
  const keep = asSet([...unknown]);
  const want = new Map();
  for (const g of gone) if (g?.id && g.attempt && !skip.has(g.id)) want.set(g.id, g);
  const tasks = queue?.tasks ?? [];
  const nowMs = Date.parse(now);
  let changed = 0;
  for (const o of tasks) {
    if (keep.has(o?.id)) continue;
    const cur = AT.current(o);
    for (const x of Array.isArray(o?.attempts) ? o.attempts : []) {
      const g = want.get(o.id);
      // HF2-PARK (B1d): a running task's dead agent is marked too (findGone reads running and review tasks), so its run
      // slot frees (logic/projects.js counterAsAgent). Its claim stays its full list (conflicts.js claimOf shrinks only
      // a review task), so no file is handed away under it.
      const mark =
        x === cur && x.state !== 'ended' && (o.status === 'review' || o.status === 'running') && !o.cloud && g && g.attempt === x.id;
      if (mark && !x.gone) {
        x.gone = { at: now, sign: String(g.sign ?? 'gone') };
        changed++;
      } else if (mark && x.gone?.kept) {
        // Gone again: back to its branch diff alone.
        delete x.gone.kept;
        changed++;
      } else if (!mark && x.gone) {
        const k = x === cur ? keptMark(o, x, tasks, nowMs) : (delete x.gone, null);
        if (k) {
          kept.push({ id: o.id, files: k.files, with: k.with, text: k.text });
          if (k.changed) changed++;
        } else {
          changed++;
          // Round 4: "stays parked" only while the park releases (not an owner park past its `to`).
          if (x === cur && C.parkedRelease(o, nowMs)) cleared.push({ id: o.id, parked: o.parked });
        }
      }
    }
  }
  return out(changed);
}

/** The pulse line for a gone mark kept on a conflict (display). */
function keptLine(k) {
  const files = k.files.join(', ');
  return (
    `GONE MARK KEPT ${k.id}: its agent shows life again, but ${k.text}; it holds its other owned files, and ${files} ` +
    `stay released until ${k.with.join(', ')} is done (never two tasks on one file).`
  );
}

/** Round 3: the pulse line for a parked task whose agent came back (display). */
function clearedLine(c, { cli = 'ravenseat', hold = null } = {}) {
  const auto = C.isAutoPark({ parked: c.parked });
  const until = !auto
    ? `${cli} continue ${c.id}`
    : CONTINUE_KINDS.has(c.parked.wait_kind ?? OWNER_KIND)
      ? "the owner's answer"
      : hold
        ? `${cli} resume ${c.id}. ${holdSentence(hold)}`
        : `${cli} merge ${c.id} or ${cli} resume ${c.id}`;
  return `GONE MARK CLEARED ${c.id}: its agent is alive again; it stays parked (its files released) until ${until}.`;
}

/** PARK-UNBLOCK-3 item 4: the pulse line for a parked task that took its files back (display). */
function reclaimLine(id, { cli = 'ravenseat' } = {}) {
  return `RECLAIMED ${id}: the task that held its files is done; it claims them again and is no longer parked. Next: ${cli} show ${id}`;
}

/** PARK-MERGE-1B: a park's `to` this close is handled already, so the pulse gap never lets the park end first. */
const END_LOOKAHEAD_MS = 10 * 60_000;

/**
 * PARK-MERGE-1B (the claim half of autonomyHold.js rule 4, always on; owner 16.12 "as recommended"): a park whose `to`
 * has passed or comes within END_LOOKAHEAD_MS while another active task holds one of its files would end at `to` and
 * claim that file too (focus.js reclaimReady lifts an ended park). It turns into `parked.reclaim` instead: `to` goes
 * (kept as `to_was`), so the park stays and releases its files, and reclaimReady takes them back the moment the holder
 * is done. Under locks.mode soft only a hard conflict waits (as proceed and reclaimReady). A held, busy or external task
 * is left alone, and so is one with a kept gone mark (markGone round 3 keeps the contested files out). Never two tasks
 * on one file. Mutates the queue; returns [{ id, with, text, to }].
 */
function holdEnd(queue, { now = Date.now(), heldIds = [], busy = [] } = {}) {
  const tasks = queue?.tasks ?? [];
  const held = asSet([...heldIds]);
  const running = asSet([...busy]);
  const out = [];
  for (const o of tasks) {
    const p = o?.parked;
    // Only a review task claims files while parked and is reclaimed (reclaimReady); a waiting task claims nothing.
    if (!p || typeof p !== 'object' || !p.to || p.reclaim || o.status !== 'review') continue;
    if (B.holdOf(o) || held.has(o.id) || running.has(o.id) || B.isExternalRow(o)) continue;
    // A kept gone mark (round 3) already keeps the contested files out when the park ends, and the task keeps the rest.
    if ((o.attempts ?? []).some((a) => Array.isArray(a?.gone?.kept))) continue;
    const to = msOf(p.to);
    if (!Number.isFinite(to) || to > now + END_LOOKAHEAD_MS) continue;
    const k = C.locksMode() === 'soft' ? C.claimConflictParts(o, tasks).hard : C.claimConflict(o, tasks);
    if (!k) continue; // its files are free: the park ends at `to` as today
    const at = new Date(now).toISOString();
    const { to: was, ...rest } = p;
    o.parked = { ...rest, to_was: was, reclaim: { at, with: k.with, text: k.text } };
    out.push({ id: o.id, with: k.with, text: k.text, to: was });
  }
  return out;
}

/** PARK-MERGE-1B: the pulse line for a park whose end waits for its files (display). */
function endWaitLine(e, { cli = 'ravenseat' } = {}) {
  return (
    `PARK END WAITS ${e.id}: its park ended at ${e.to}, but ${e.text}; it stays parked with its files released, and ` +
    `${cli} fill or the pulse claims them again when ${e.with} is done (never two tasks on one file).`
  );
}

/** Round 3: the pulse line when the GONE facts could not be read and marks stay frozen (display). */
function unreadLine(ids) {
  return `GONE FACTS UNREADABLE: the GONE check could not be read this pulse; the gone marks stay as they are: ${named(ids)}.`;
}

/**
 * One pulse step under the queue lock: the gone marks first, then continue what is answered (so its files are claimed
 * before a new park is planned), then park what blocks others. `busy` may be a function, read here (under the caller's
 * lock), so a receive or merge that started after the pulse read its facts is never parked. Returns the lines and the
 * time log rows for the caller to write after the lock: [{ id, event, remark }].
 * @param {object} queue
 * @param {{ now?: number, heldIds?: Iterable<string>, busy?: Iterable<string>|(() => Iterable<string>), cli?: string,
 *   gone?: { id: string, attempt: string, sign?: string }[]|null, gateWaiting?: Iterable<string>,
 *   unknown?: Iterable<string>, unmerged?: ((o: object) => string[]|null)|null }} [facts] `gone` null: the GONE facts
 *   could not be read (no mark changes); `unknown`: the tasks the facts left out (the owner holds them), whose marks
 *   stay; `unmerged`: the branch diff reader of parkGuard (missing: nothing is parked, an AUTO-PARK HELD line says why).
 *   `mergeHoldOf(queue, task)` (cli/projects.mjs taskMergeHold): why a task is held back from merge, given in place of the merge command.
 */
function step(
  queue,
  {
    now = Date.now(),
    heldIds = [],
    busy = [],
    cli = 'ravenseat',
    gone = null,
    gateWaiting = [],
    unknown = [],
    unmerged = null,
    reviewRows = null,
    merging = null,
    mergeHoldOf = () => null,
  } = {},
) {
  const iso = new Date(now).toISOString();
  const holdFor = ({ id }) => mergeHoldOf(queue, queue.tasks.find((o) => o.id === id));
  if (typeof busy === 'function') busy = busy();
  if (typeof merging === 'function') merging = merging();
  const gm = markGone(queue, gone, { now: iso, gateWaiting, unknown, detail: true });
  const marks = gm.changed;
  // PARK-MERGE-1B: a park about to end whose file is held elsewhere waits via reclaim, before reclaimReady ends it.
  const ended = holdEnd(queue, { now, heldIds, busy });
  // PARK-UNBLOCK-3 item 4: every pulse (not only fill) a parked task waiting to reclaim (parked.reclaim) whose holder
  // is done takes its files back first, before a continue or a new park is planned (KS-S26 sat parked about 7 h behind
  // a long done BATCH-S20 while no fill ran).
  // AUD-B6-2: the expired lifts and reclaim waits it makes count as changes too (`quiet`), so the state is written.
  const quiet = { changed: [] };
  const reclaimed = require('./logic/focus.js').reclaimReady(queue, now, quiet);
  const cont = continuePlan(queue, { now: iso });
  const plan = planParks(queue, { now, heldIds, busy, merging, unmerged, reviewRows });
  const parked = applyPark(queue, plan.park, { now: iso });
  const rows = [
    ...ended.map((e) => ({ id: e.id, event: END_WAIT_EVENT, remark: cut(`park end waits: ${e.text}`, REASON_MAX) })),
    ...reclaimed.map((id) => ({ id, event: CONTINUE_EVENT, remark: 'its files are free again; reclaimed' })),
    ...cont.continued.map((id) => ({ id, event: CONTINUE_EVENT, remark: 'owner wait over; claims its files again' })),
    ...cont.waits.map((w) => ({ id: w.id, event: CONTINUE_EVENT, remark: `owner wait over; stays parked: ${w.text}` })),
    ...cont.late.lifted.map((id) => ({ id, event: CONTINUE_EVENT, remark: 'late start after the park; its files are free, claims them again' })),
    ...cont.late.waits.map((w) => ({ id: w.id, event: LATE_WAIT_EVENT, remark: cut(`late start after the park; stays parked: ${w.text}`, REASON_MAX) })),
    ...parked.map((p) => ({ id: p.id, event: PARK_EVENT, remark: p.reason })),
  ];
  return {
    changed: rows.length > 0 || marks > 0 || quiet.changed.length > 0 || (cont.dropped?.length ?? 0) > 0,
    lines: [
      ...(gm.unread.length ? [unreadLine(gm.unread)] : []),
      ...gm.kept.map(keptLine),
      ...gm.cleared.map((c) => clearedLine(c, { cli, hold: holdFor(c) })),
      ...ended.map((e) => endWaitLine(e, { cli })),
      ...reclaimed.map((id) => reclaimLine(id, { cli })),
      ...continueLines(cont, { cli, lateWaits: false }),
      ...parked.map((p) => parkLine(p, { cli, hold: holdFor(p) })),
      ...plan.held.map(heldLine),
      ...plan.skipped.map((s) => skippedLine(s, { cli })),
    ],
    // PARK-MERGE-1B: what the orchestrator must act on (pulse items: ACTION count and exit code). Said once: the reclaim
    // mark keeps the next pulse from asking again, so it must never be a display line only.
    items: lateStartLines({ waits: cont.late.waits }, { cli }),
    rows,
  };
}

/** A park with a `to` that has passed (focus.js reclaimReady lifts it). */
function parkEnded(o, now) {
  const to = msOf(o?.parked?.to);
  return Number.isFinite(to) && to <= now;
}

/**
 * PERF-SMALL-1: true when `step` can change nothing and say nothing: no task in review, none parked, no gone mark on
 * any attempt, and GONE facts that were read (`gone` an array) and name nothing. Every part of `step` (markGone,
 * holdEnd, reclaimReady, continuePlan, planParks) acts only on such tasks, so the pulse skips its copy of the queue.
 * @param {object} queue
 * @param {unknown} gone the pulse's GONE facts (null: unread)
 */
function idle(queue, gone, now = Date.now()) {
  if (!Array.isArray(gone) || gone.length) return false;
  for (const o of queue?.tasks ?? []) {
    if (Array.isArray(o?.attempts) && o.attempts.some((x) => x?.gone)) return false;
    // AUD-B6-2: an owner park left on a done or cancelled task (a cancel keeps it) changes nothing in step, so it no
    // longer costs a queue copy every pulse. An auto park (continuePlan drops it) or a park past its `to` (reclaimReady
    // lifts it) still runs step once.
    if ((o?.status === 'done' || o?.status === 'cancelled') && !C.isAutoPark(o) && !parkEnded(o, now)) continue;
    if (o?.status === 'review' || o?.parked) return false;
  }
  return true;
}

/**
 * PERF-SMALL-1: the pulse's dry run: `step` on a copy (`clone`, the caller's deep copy), skipped with no copy when the
 * queue is idle (see idle). Returns step's result shape ({ lines, items, changed, rows }).
 * @param {object} queue
 * @param {Parameters<typeof step>[1]} facts
 * @param {{ clone: (q: object) => object }} opts
 */
function dryStep(queue, facts, { clone }) {
  if (idle(queue, facts?.gone, facts?.now ?? Date.now())) return { changed: false, lines: [], items: [], rows: [] };
  return step(clone(queue), facts);
}

module.exports = {
  AUTO_BY,
  idle,
  dryStep,
  PARK_EVENT,
  CONTINUE_EVENT,
  WAIT_KINDS,
  ownerWaitOf,
  waitKindOf,
  parkGuard,
  parkPlan,
  heldLine,
  applyPark,
  continuePlan,
  continueLines,
  grantAnswer,
  grantAnswerLine,
  grantResultOf,
  isOwnerAnswerBy,
  grantStartLines,
  parkLine,
  SKIP_MAX_H,
  skipStamp,
  skipActive,
  skippedLine,
  END_LOOKAHEAD_MS,
  holdEnd,
  endWaitLine,
  lateStartLines,
  LATE_WAIT_EVENT,
  markGone,
  keptLine,
  clearedLine,
  unreadLine,
  step,
};
