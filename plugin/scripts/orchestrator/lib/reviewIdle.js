'use strict';
// REVIEW-PILE (owner 11.12): pulse-check was blind to the review column. A task delivered, got its answer or its
// reviews, and then sat in review for hours with nothing listing it (stuckSweep's staleReview waits 3 days and is no
// ACTION). These are the ACTION lines for a review task nobody has touched for `idleMin` minutes:
//   RESUME   every question it asked is answered, but no round runs (the answer is in its mission)
//   STUCK    an open block that is not the owner's (gate-red, merge-guard, merge-stopped, ...)
//   IDLE     no block: close its review items and merge it, or start the fix round its findings need
// A task that waits on an unanswered owner question is the owner's, never an ACTION (pulse-check rule). Pure: the
// queue in, lines out.

const OWNER_CODES = new Set(['track-question', 'owner-question']);
const RH = require('./logic/reviewHold.js');
const AT = require('./logic/attempt.js');
const C = require('./logic/conflicts.js');

function lastTouch(o) {
  const times = [o.review_at, o.report_received, o.started];
  // AUD-B6-2: `resumed` is a list of rounds; each entry's time counts (the list itself parsed as NaN).
  for (const r of Array.isArray(o.resumed) ? o.resumed : []) times.push(r?.time);
  for (const b of Array.isArray(o.blocks) ? o.blocks : []) times.push(b.from, b.to);
  // A remark is a string that starts with its ISO time ("2026-12-11T12:52:52.935Z merged ..."); an object keeps .time.
  for (const r of Array.isArray(o.remarks) ? o.remarks.slice(-3) : [])
    times.push(typeof r === 'string' ? r.split(' ', 1)[0] : r?.time);
  for (const x of Array.isArray(o.attempts) ? o.attempts.slice(-1) : []) times.push(x?.reserved, x?.started, x?.ended);
  let best = 0;
  for (const t of times) {
    const ms = typeof t === 'number' ? t : Date.parse(t ?? '');
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best;
}

function openBlock(o) {
  const list = Array.isArray(o.blocks) ? o.blocks : [];
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] && !list[i].to) return list[i];
  return null;
}

/**
 * The questions an owner block waits on. An owner-question block opened before U2 carried `registered` names its
 * question only on waiting_on; as in questions.js closeAnsweredBlocks, those registered questions stand in (V2, review
 * P1-6), so its answer gets a RESUME too.
 */
function registeredOf(b, o, queue) {
  if (Array.isArray(b?.registered)) return b.registered;
  if (b?.code !== 'owner-question') return [];
  return (Array.isArray(o.waiting_on) ? o.waiting_on : []).filter((id) => queue?.question?.[id]);
}

/** The newest time a step was taken on the task after review: a receive (review_at, gate_check) or a round. */
function stepSince(o, closed) {
  const times = [o.review_at, o.gate_check?.at, o.gate_check?.time];
  for (const x of Array.isArray(o.attempts) ? o.attempts : []) times.push(x?.started);
  for (const r of Array.isArray(o.resumed) ? o.resumed : []) times.push(r?.time);
  if (!Number.isFinite(closed)) return false;
  return times.some((t) => {
    const ms = Date.parse(t ?? '');
    return Number.isFinite(ms) && ms > closed;
  });
}

/**
 * The newest block when it is a closed owner block whose registered questions are all answered and no step has been
 * taken since it closed. `resolve` closes such a block at once (questions.js closeAnsweredBlocks), so an open-block
 * check alone never saw an answered question (audit P0-1, 11.12). A step is a round that started, or a receive (V2,
 * review P1-6: after a green receive on an answered gate-broken question, RESUME was said on every pulse until merge).
 */
function answeredClosedBlock(o, resolved, queue) {
  const list = Array.isArray(o.blocks) ? o.blocks : [];
  const b = list[list.length - 1];
  if (!b || !b.to || !OWNER_CODES.has(b.code)) return null;
  const reg = registeredOf(b, o, queue);
  if (!reg.length || !reg.every((id) => resolved.has(id))) return null;
  return stepSince(o, Date.parse(b.to)) ? null : b;
}

/**
 * The hold reason (cli/projects.mjs taskMergeHold) as a sentence with no full stop: "It is held back from automatic merge ...", or
 * for a hold that cannot be read "Its merge hold cannot be read ...". Every line that gives the reason instead of a merge uses it.
 */
const holdSentence = (hold) => (/^its /.test(hold) ? `I${hold.slice(1)}` : `It is ${hold}`);

/**
 * HF-FLOW-A: with `mergeHeld` (MERGE-HOLD-1 on) an IDLE line, whose next step is a merge that would exit 15, is no
 * item: it goes to the `display` array when one is given (a display line, no exit 13 wake). A task back from a park
 * with a re-entry conflict gets its REENTRY CONFLICT item (reentryConflictItems) instead of these lines.
 * MERGE-HOLD-TASK-1: `holdOf` (cli/projects.mjs taskMergeHold) gives why one task is held back from merge, or null; its
 * IDLE line goes to `display` too, with that reason and no merge command, and its STUCK line gives the reason, not a merge.
 * @param {object} queue
 * @param {{ now?: number, idleMin?: number, cli?: string, mergeHeld?: boolean, holdOf?: (o: object) => string|null, display?: string[]|null }} [opts]
 * @returns {string[]} one ACTION line per idle review task
 */
function reviewIdleItems(queue, { now = Date.now(), idleMin = 60, cli = 'ravenseat', mergeHeld = false, holdOf = () => null, display = null } = {}) {
  // stuck.reviewIdleMin 0 (or less) turns the lines off.
  if (!(Number(idleMin) > 0)) return [];
  const resolved = new Set(queue?.resolved ?? []);
  const out = [];
  for (const o of queue?.tasks ?? []) {
    if (o.status !== 'review' || o.picked_by) continue;
    // Held in review (park): set aside on purpose until its time ends or someone continues it. HF2-PARK (A4): only a
    // merge hold (an owner's or orchestrator's park); a park the queue made itself (AUTO-PARK-2: gate-red, fix-cap,
    // blocked, review-items, merge-ready, ...) comes back only by merge or resume, so it keeps its lines here.
    if (RH.mergeHeld(o, now)) continue;
    // A round that is reserved or running is not idle: RESUME or IDLE for it would start a second agent on the same
    // task (recent-commits audit P0-1, 12.12).
    if (AT.hasOpen(o.attempts)) continue;
    // HF-FLOW-A: a re-entry conflict has its own item (REENTRY CONFLICT): its next step is the fix round, never a merge.
    if (reentryConflict(o)) continue;
    const open = openBlock(o);
    const block = open ?? answeredClosedBlock(o, resolved, queue);
    const reg = block ? registeredOf(block, o, queue) : [];
    // Free text beside the registered questions (unfilled, U2 audit P0-4.2) still waits on the owner's track answer.
    const freeText = block?.code === 'track-question' && !block.to && Number(block.unfilled) > 0;
    const answered = !!block && OWNER_CODES.has(block.code) && !freeText && reg.length > 0 && reg.every((id) => resolved.has(id));
    if (open && OWNER_CODES.has(open.code) && !answered) continue;
    // A question registered on the task without a block (waiting_on, merge_waiting_on) waits on the owner as well.
    const waits = [...(Array.isArray(o.waiting_on) ? o.waiting_on : []), ...(Array.isArray(o.merge_waiting_on) ? o.merge_waiting_on : [])];
    if (!answered && waits.some((q) => !resolved.has(q))) continue;
    const touched = lastTouch(o);
    const idle = touched ? Math.round((now - touched) / 60_000) : null;
    // AUD-B6-2: a continue round (the warm agent goes on, no attempt) with no delivery since is open, not idle.
    const round = openContinueRound(o);
    const roundText = round ? `continue round r${round.round ?? '?'} open since ${round.time}, no delivery yet` : '';
    // An answered question is reported at once: the round is ready and waits on nobody but the orchestrator.
    if (!answered && idle != null && idle < idleMin) {
      if (round && !open && Array.isArray(display)) display.push(`OPEN ${o.id}: ${roundText}.`);
      continue;
    }
    // HOLD-ANSWER-1: an answer that holds the merge ("Change it") gives its own next step in place of the merge. A fix
    // round, or an answer to read, is the orchestrator's step, so its line stays an item; the owner's word is not.
    const holds = C.mergeWaits(o, queue);
    const fixFirst = holds.some((w) => w.why === 'change' || w.why === 'read');
    const heldText = holds.map((w) => C.mergeWaitText(w, o, queue, { cli })).join('; ');
    const since = idle == null ? '' : ` (untouched ${idle >= 120 ? `${Math.round(idle / 60)} h` : `${idle} min`})`;
    // An owner-question block (fix-round cap or plateau, a gate that could not run) asked before the next fix round or
    // receive, not about the mission: the step its question named comes next (U2, audit P0-4.1).
    if (answered && block.code === 'owner-question')
      out.push(`RESUME ${o.id}${since}: the owner answered ${reg.join(', ')}. Next: the step the question named (${cli} resume ${o.id} --reason fix, or ${cli} receive ${o.id} for a gate that could not run).`);
    else if (answered)
      out.push(`RESUME ${o.id}${since}: every question it asked is answered (${reg.join(', ')}). Next: ${cli} resume ${o.id} --reason ${fixFirst ? 'fix' : 'context'}, and start the agent line it prints.`);
    else if (open)
      out.push(`STUCK ${o.id}${since}: in review with block ${block.code}${block.note ? ` (${String(block.note).slice(0, 80)})` : ''}. Next: ${cli} show ${o.id}, then a fix round (${cli} resume ${o.id} --reason fix)${holdOf(o) ? `. ${holdSentence(holdOf(o))}` : heldText ? `. It is held from merging: ${heldText}` : ` or ${cli} unblock ${o.id} and merge`}.`);
    else if (round)
      out.push(`STALE ROUND ${o.id}${since}: ${roundText}. Next: check that its agent still works; if it is gone, ${cli} resume ${o.id} --reason fix --new-agent.`);
    else if (heldText) {
      const line = `IDLE ${o.id}${since}: in review, held from merging: ${heldText}.`;
      if (fixFirst) out.push(line);
      else if (Array.isArray(display)) display.push(line);
    } else if (holdOf(o)) {
      if (Array.isArray(display)) display.push(`IDLE ${o.id}${since}: in review, nothing open on it; ${holdOf(o)}. ${cli} review-item ${o.id} meanwhile.`);
    } else if (mergeHeld) {
      if (Array.isArray(display))
        display.push(`IDLE ${o.id}${since}: in review, nothing open on it; merges are held, so ${cli} merge ${o.id} waits for the hold to end (${cli} review-item ${o.id} meanwhile).`);
    } else
      out.push(`IDLE ${o.id}${since}: in review, nothing open on it. Next: ${cli} review-item ${o.id} (close or map the findings), then ${cli} merge ${o.id}; or a fix round when a finding needs one.`);
  }
  return out;
}

// Deliberately local (AUD-B6-2 review): the same one-line reader lives in several modules (reviewHold, autoUnblock,
// conflicts ...); none exports it, and a shared time module is a refactor of its own, not this module's job.
const msOf = (t) => (typeof t === 'number' ? t : Date.parse(t ?? ''));

/**
 * AUD-B6-2: the last `resumed` entry when it is a continue round (reviewHold.js continueRound) and no report newer than
 * it has come (report_seen, report_received), so the warm agent still works on it; else null.
 */
function openContinueRound(o) {
  const r = Array.isArray(o?.resumed) ? o.resumed[o.resumed.length - 1] : null;
  // The same rule as the slot hold (reviewHold.js continueRound): a mode-less entry with no attempt of its round counts.
  if (!r || !RH.continueRound(o)) return null;
  const t = msOf(r.time);
  if (!Number.isFinite(t)) return null;
  const report = Math.max(msOf(o.report_seen) || 0, msOf(o.report_received) || 0);
  return report > t ? null : r;
}

/** The re-entry conflict record (lib/parkReentry.js conflictRecord, source 'reentry') with files, or null. */
function reentryConflict(o) {
  const mc = o?.merge_conflict;
  return mc && mc.source === 'reentry' && Array.isArray(mc.files) && mc.files.length ? mc : null;
}

/**
 * HF-FLOW-A: one ACTION item per review task back from a park whose trial merge with the base conflicted (merge_conflict
 * with source 'reentry') and that no agent works on: `REENTRY CONFLICT <id>: <files>; Next: <cli> resume <id> --reason fix`.
 * The caller says it once per state (lib/pulseSaid.js). Merge-held (an owner's park) and busy tasks are left out. Pure.
 * @param {object} queue
 * @param {{ now?: number, cli?: string, busy?: Set<string> }} [opts]
 * @returns {string[]}
 */
function reentryConflictItems(queue, { now = Date.now(), cli = 'ravenseat', busy = new Set() } = {}) {
  const out = [];
  for (const o of queue?.tasks ?? []) {
    if (o.status !== 'review' || o.picked_by || busy.has(o.id)) continue;
    if (RH.mergeHeld(o, now) || AT.hasOpen(o.attempts)) continue; // HF2-PARK: an auto park still gets its item
    const mc = reentryConflict(o);
    if (!mc) continue;
    const files = mc.files.map((f) => f?.file).filter(Boolean);
    const shown = files.slice(0, 5).join(', ') + (files.length > 5 ? ` (+${files.length - 5})` : '');
    out.push(`REENTRY CONFLICT ${o.id}: ${shown}; Next: ${cli} resume ${o.id} --reason fix`);
  }
  return out;
}

module.exports = { holdSentence, reviewIdleItems, reentryConflictItems, lastTouch, openContinueRound };
