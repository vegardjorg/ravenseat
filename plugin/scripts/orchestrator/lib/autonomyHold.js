// =============================================================
// lib/autonomyHold.js: what waits never locks the queue, decided in the middle layer (GATE-AUTO-HOLD, PL-AUTONOMY-1
// step 7; the decide() pattern of lib/autonomy.js).
//
// Why (owner 14.12): SETTINGS-CUT-B (an idle merged partial, 81 owned files) and CTX-START-1 held their file claims for
// hours while SETTINGS-CUT-B2, TOKEN-2, LOCAL-RISK-1 and more waited, and the orchestrator parked them by hand. Hotfix
// PARTIAL-RELEASE-1 lets an idle merged partial release its claims (conflicts.js idlePartial); this rule makes the rest
// deterministic, so a waiting task needs no model round. Only with autonomy.transitions safe or full (off: nothing).
//
// decideHold(queue, facts) -> actions[] is pure (the git reads come in as facts), at most once per key (lib/autonomy.js
// keyOf; the state file auto-transitions.json holds the keys). One rule:
//   resume-partial (taskId, merge_commit): an idle merged partial (conflicts.js idlePartial) gets
//   `resume <id> --reason context` when a run slot is free and claimConflict is null. A conflict: a `wait` action (no
//   state entry, so it is tried again once the file is free); its claims stay released, the line names the holder. Never
//   one that waits on the owner, is held, busy, external, parked, or worked on (a live attempt or round, a running
//   reviewer: logic/reviewHold.js reviewWaitReason).
// PARK-MERGE-1B (owner 16.12): the park, continue, lift and expire rules (2 to 4) and their proof key are gone. One
// engine parks, continues and ends parks: lib/autoUnblock.js (always on; its holdEnd is the old rule 4's claim guard,
// as parked.reclaim). A legacy keyed `parked.by: 'autonomy'` park is an auto park there (conflicts.js isAutoPark). This
// module keeps ownerWaits and OWNER_WAIT_MIN, which autoUnblock.js parkGuard reads.
// Used by cli/pulseCheck.mjs autoHoldStep (the resume run is the caller's). Tested in
// tests/orchestrator/lib/__tests__/autonomyHold.test.ts.
// =============================================================
'use strict';

const C = require('./logic/conflicts.js');
const B = require('./logic/base.js');
const RH = require('./logic/reviewHold.js');
const { keyOf, MODES } = require('./autonomy.js');

/** The legacy `parked.by` of a park the old rule 2 made (conflicts.js isAutoPark reads it with its key). */
const AUTONOMY_BY = 'autonomy';
/** How long the owner wait must be before autoUnblock.js parks the task (a constant, not a setting). */
const OWNER_WAIT_MIN = 30;
/** Open block codes that mean the review task waits on the owner (ownerWaits). */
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
 * Is the task worked on now (a live attempt, a live round, a reviewer that has not answered)? reviewHold.js
 * reviewWaitReason is null exactly then for a review task that is not parked (roundLive, reviewersRun), so it is read
 * through that export (the two helpers are not exported).
 */
function workedOn(o, { now, spinMin, reviewRows }) {
  if (C.liveAttempt(o, now)) return true;
  return RH.reviewWaitReason(o, { now, spinMin, reviewRows }) == null;
}

/**
 * The actions for this pulse (see the header): resume, wait, skip and noop only. Pure.
 * @param {{ tasks?: object[], resolved?: string[], question?: object }} queue
 * @param {{ mode?: string, now?: number, memory?: object[], heldIds?: Iterable<string>, busy?: Iterable<string>,
 *   slotsFree?: number, spinMin?: number, reviewRows?: object[]|null }} facts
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
  return actions;
}

/** The pulse line for one decided action (display). */
function holdLine(act, { cli = 'ravenseat' } = {}) {
  switch (act.kind) {
    case 'resume':
      return `AUTO RESUME ${act.taskId}: an idle merged partial with a free slot and free files; ${cli} resume ${act.taskId} --reason context`;
    case 'wait':
      return `AUTO RESUME WAITS ${act.taskId}: an idle merged partial, but ${act.reason}.`;
    case 'noop':
      return `NOOP AUTO ${String(act.rule ?? '').toUpperCase()} ${act.taskId}: already handled (${act.entry?.status ?? 'started'}).`;
    default:
      return null;
  }
}

module.exports = {
  AUTONOMY_BY,
  OWNER_WAIT_MIN,
  ownerWaits,
  decideHold,
  holdLine,
};
