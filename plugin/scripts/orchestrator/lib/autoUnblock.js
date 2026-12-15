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
// AUTO-UNBLOCK-2 (owner 15.12 on GATE-AUTO-HOLD): only through parkGuard, the one guard both park paths share (this
// module and lib/autonomyHold.js rule 2): an owner wait over OWNER_WAIT_MIN (autonomyHold.js ownerWaits reads its start),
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
// Only a park this module made is lifted here: an owner's park (`ravenseat park`) stays until `ravenseat continue`.
// Mutates the queue it is given (call it inside the queue lock); no file, git or process of its own. Used by:
// cli/pulseCheck.mjs (each pulse, under the lock). Tested in tests/orchestrator/lib/__tests__/autoUnblock.test.ts.
// =============================================================
'use strict';

const C = require('./logic/conflicts.js');
const B = require('./logic/base.js');
const AS = require('./awayStops.js');
const AH = require('./autonomyHold.js');

/** The `parked.by` of a park this module made (only these are continued here). */
const AUTO_BY = C.AUTO_PARK_BY;
/** The time log events (times.jsonl). */
const PARK_EVENT = 'auto-parked';
const CONTINUE_EVENT = 'auto-continued';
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

/** The waiting tasks that count: waiting, not parked, not held, not in the batch queue. */
function waitingTasks(tasks, { now, heldIds }) {
  const ranking = require('./logic/ranking.js');
  return tasks.filter(
    (w) => w?.status === 'waiting' && !ranking.parkedNow(w, now) && !B.holdOf(w) && !heldIds.has(w.id) && !B.isBatched(w),
  );
}

/** A time field as ms (an ISO text or a number); NaN when missing. */
const msOf = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN);

/** Was the task resumed after its last delivery (a round at work that has not delivered yet)? */
function roundOpen(o) {
  const last = Array.isArray(o?.resumed) ? o.resumed.at(-1) : null;
  const at = msOf(last?.time);
  if (!Number.isFinite(at)) return false;
  const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
  return !(delivered > at);
}

/**
 * Can the task be parked by auto-unblock: review, no live agent, no round resumed since its last delivery, not parked
 * or released, not held or busy?
 */
function parkable(o, { now, heldIds, busy }) {
  if (!o || o.status !== 'review' || B.isExternalRow(o)) return false;
  if (o.parked || C.releasedNow(o, now)) return false;
  if (B.holdOf(o) || heldIds.has(o.id) || busy.has(o.id)) return false;
  return C.idleReview(o, now) && !roundOpen(o);
}

/**
 * AUTO-UNBLOCK-2: may a review task that waits on the owner be parked so the tasks it blocks get its files? The one
 * guard of both park paths (this module and lib/autonomyHold.js rule 2), so they cannot drift apart:
 *   1. an owner wait older than OWNER_WAIT_MIN, read by autonomyHold.js ownerWaits (the same wait start; a wait whose
 *      start is not recorded never counts, and when no start is recorded at all it fails closed);
 *   2. no unmerged change on the task's branch to a file a blocked task owns: `unmerged(o)` gives the files the branch
 *      changes that still differ from the base tip; not a function, not a list or a throw: fails closed.
 * `code` says which: 'ok', 'none' (no open owner wait), 'short', 'start-unknown', 'diff-unread', 'contested'.
 * Pure apart from `unmerged`.
 * @param {object} o the task
 * @param {object[]} blocked the waiting tasks its claim blocks (their owned_files are the contested files)
 * @param {{ now?: number, resolved?: Iterable<string>, question?: object, unmerged?: ((o: object) => string[]|null)|null,
 *   also?: string[] }} [facts] `also`: more open owner-card ids to time (the away stops, which ownerWaits does not read
 *   by itself); a card is timed by the `added_at` the registry stamps (logic/questions.js setQuestion), as any card
 * @returns {{ ok: boolean, code: string, reason: string, first?: { id: string, since: number }, waits: { id: string,
 *   since: number }[] }}
 */
function parkGuard(o, blocked, { now = Date.now(), resolved = [], question = {}, unmerged = null, also = [] } = {}) {
  const listed = new Set([...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? [])]);
  const extra = (also ?? []).filter((id) => !listed.has(id));
  const timed = extra.length ? { ...o, waiting_on: [...(o?.waiting_on ?? []), ...extra] } : o;
  const waits = AH.ownerWaits(timed, { resolved: new Set(resolved ?? []), question: question ?? {} });
  if (!waits.length) return { ok: false, code: 'none', reason: 'it does not wait on the owner', waits };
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
  const first = [...old].sort((p, q) => p.since - q.since)[0];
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
      first,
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
      reason: `its branch has unmerged changes to ${named(hit.map((h) => h.file))}, which ${named([...new Set(hit.map((h) => h.by))])} would own, so it keeps them while it waits on ${first.id}`,
      first,
      waits,
    };
  return { ok: true, code: 'ok', reason: `waits on ${first.id}`, first, waits };
}

/** The guard codes that give an AUTO-PARK HELD line (a short wait or no wait is quiet). */
const HELD_CODES = new Set(['start-unknown', 'diff-unread', 'contested']);

/**
 * The parks and the held parks now: { park: [{ id, why, ids, blocked, files, reason }], held: [{ id, code, reason }] },
 * in queue order. `blocked` the waiting tasks its claim blocks (conflictPart of the waiter against it), `files` the
 * files named in those conflicts; `held` the tasks parkGuard stopped with a line to give.
 */
function planParks(queue, { now = Date.now(), heldIds = [], busy = [], unmerged = null } = {}) {
  const tasks = queue?.tasks ?? [];
  const opts = { now, heldIds: asSet([...heldIds]), busy: asSet([...busy]) };
  const waiting = waitingTasks(tasks, opts);
  const held = [];
  if (!waiting.length) return { park: [], held };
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
    const wait = ownerWaitOf(o, parts);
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
    const g = parkGuard(o, blockedTasks, { now, ...parts, unmerged: diff, also });
    if (!g.ok) {
      if (HELD_CODES.has(g.code)) held.push({ id: o.id, code: g.code, reason: g.reason });
      continue;
    }
    const reason = cut(`waits on the owner (${wait.why.join('; ')}); its claim blocked ${named(blocked)}`, REASON_MAX);
    out.push({ id: o.id, why: wait.why, ids: wait.ids, blocked, files, reason });
  }
  return { park: out, held };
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
    o.parked = { by: AUTO_BY, at: now, reason: p.reason, wait_on: [...p.ids] };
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
  const mine = (queue?.tasks ?? []).filter((o) => o?.parked?.by === AUTO_BY);
  // Not in review any more (merged, cancelled, back to waiting) or taken up again (a resume, or a live attempt reserved
  // since the park: both checked the claim; conflicts.js autoParkResumed already counts its full claim): the park is
  // lifted, with nothing to claim here. An older attempt that turns live again never lifts it (fix round 2).
  const lifted = [];
  for (const o of mine)
    if (o.status !== 'review' || C.autoParkResumed(o, nowMs)) {
      delete o.parked;
      if (o.status === 'review') lifted.push(o.id);
    }
  const ready = mine
    .filter((o) => o.parked && !o.parked.reclaim && !ownerWaitOf(o, parts))
    .map((o) => o.id);
  if (!ready.length) return { continued: lifted, waits: [] };
  const r = require('./logic/focus.js').proceed(queue, ready, { by: 'orchestrator', now });
  if (r.error?.length) return { continued: lifted, waits: [] };
  const perId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  for (const w of r.waits ?? []) {
    const o = perId.get(w.id);
    if (o?.parked) o.parked = { ...o.parked, reason: cut(`answered; waits for ${w.with} to claim its files again (${w.text})`, REASON_MAX) };
  }
  return { continued: [...lifted, ...(r.still ?? [])], waits: r.waits ?? [] };
}

/** The pulse lines for a park and a continue (display; the park needs no action). */
function parkLine(p) {
  return (
    `AUTO-PARK ${p.id}: ${p.reason}. Its ${p.files.length} file(s) are released until the owner answers; ` +
    'the decide card stays.'
  );
}

function continueLines({ continued = [], waits = [] } = {}, { cli = 'ravenseat' } = {}) {
  return [
    ...continued.map((id) => `AUTO-CONTINUE ${id}: the owner's wait is over; it claims its files again. Next: ${cli} show ${id}`),
    ...waits.map(
      (w) =>
        `AUTO-CONTINUE WAITS ${w.id}: the owner's wait is over, but ${w.text}; it stays parked with its files released, ` +
        `and ${cli} fill claims them again when ${w.with} is done.`,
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
 * [{ id, attempt, sign }]. The current, not ended attempt of a review task named there gets `gone: { at, sign }`; a mark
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
      const mark = x === cur && x.state !== 'ended' && o.status === 'review' && !o.cloud && g && g.attempt === x.id;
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
function clearedLine(c, { cli = 'ravenseat' } = {}) {
  const until = c.parked?.by === AUTO_BY ? "the owner's answer" : `${cli} continue ${c.id}`;
  return `GONE MARK CLEARED ${c.id}: its agent is alive again; it stays parked (its files released) until ${until}.`;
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
 */
function step(
  queue,
  { now = Date.now(), heldIds = [], busy = [], cli = 'ravenseat', gone = null, gateWaiting = [], unknown = [], unmerged = null } = {},
) {
  const iso = new Date(now).toISOString();
  if (typeof busy === 'function') busy = busy();
  const gm = markGone(queue, gone, { now: iso, gateWaiting, unknown, detail: true });
  const marks = gm.changed;
  const cont = continuePlan(queue, { now: iso });
  const plan = planParks(queue, { now, heldIds, busy, unmerged });
  const parked = applyPark(queue, plan.park, { now: iso });
  const rows = [
    ...cont.continued.map((id) => ({ id, event: CONTINUE_EVENT, remark: 'owner wait over; claims its files again' })),
    ...cont.waits.map((w) => ({ id: w.id, event: CONTINUE_EVENT, remark: `owner wait over; stays parked: ${w.text}` })),
    ...parked.map((p) => ({ id: p.id, event: PARK_EVENT, remark: p.reason })),
  ];
  return {
    changed: rows.length > 0 || marks > 0,
    lines: [
      ...(gm.unread.length ? [unreadLine(gm.unread)] : []),
      ...gm.kept.map(keptLine),
      ...gm.cleared.map((c) => clearedLine(c, { cli })),
      ...continueLines(cont, { cli }),
      ...parked.map(parkLine),
      ...plan.held.map(heldLine),
    ],
    rows,
  };
}

module.exports = {
  AUTO_BY,
  PARK_EVENT,
  CONTINUE_EVENT,
  ownerWaitOf,
  parkGuard,
  parkPlan,
  heldLine,
  applyPark,
  continuePlan,
  continueLines,
  parkLine,
  markGone,
  keptLine,
  clearedLine,
  unreadLine,
  step,
};
