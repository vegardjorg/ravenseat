'use strict';
// =============================================================
// lib/pulseJammed.js: the JAMMED items of `ravenseat pulse-check` (PULSE-IDLE-1, owner 15.12).
//
// Why: on 14.12-15.12 the queue stood idle for hours (0 running, 67 waiting, 0 startable) while pulse-check said SILENT
// every 13 minutes. Two tasks merged PARTIAL stayed in review with no agent and kept their owned_files, so nearly every
// waiting task was blocked by "file X is owned by SETTINGS-CUT-B". Nothing in the pulse looked at that.
//
// Two kinds of line, only when slots are free (after the start guards):
//   JAMMED <id>: in review with no agent, holds <n> file(s) that block <m> waiting task(s) (<up to 5 ids>). Next: <cmd>
//     one per holder: a task in review (or picked) with no open attempt, no running receive or merge, not held (nor held
//     in review by a park), no live round and no running reviewer (JAM-FALSE-1), whose
//     claims (or that as a dependency, PULSE-JAMMED-2) block waiting, unparked tasks that have no other blocker. The
//     blockers are the ones `show --full` prints (queueLogic blockerParts, conflict parts from conflicts.js
//     conflictPart): never a second rule. Also a partial jam (PULSE-JAMMED-2): more free slots than startable tasks; the
//     line then adds "<s> slot(s) free but only <k> task(s) can start."
//   JAMMED: <m> waiting task(s) wait only on dependencies ... root <id> ... Next: <cmd>
//     one line, only when nothing can start and at least `minDepWaiting` (5) waiting tasks (not named under a holder)
//     have only dependency blockers; names the root dependency (followed through waiting tasks) that most wait on.
// Pure: the queue and the facts in, lines out. Used by: cli/pulseCheck.mjs. Tested in: lib/__tests__/pulseJammed.test.ts.
// =============================================================

const L = require('./queueLogic.js');
const AT = require('./logic/attempt.js');
const B = require('./logic/base.js');
const RH = require('./logic/reviewHold.js');
const { holdSentence } = require('./reviewIdle.js');

const OWNER_CODES = new Set(['track-question', 'owner-question']);
const MAX_NAMED = 5;

/** Does the task wait on the owner (an open owner-question block, or an unresolved question on it)? */
function waitsOnOwner(o, resolved) {
  const block = L.openBlockOf(o);
  if (block && OWNER_CODES.has(block.code)) {
    const reg = Array.isArray(block.registered) ? block.registered : [];
    if (Number(block.unfilled) > 0 || !reg.length || reg.some((id) => !resolved.has(id))) return true;
  }
  const waits = [...(Array.isArray(o.waiting_on) ? o.waiting_on : []), ...(Array.isArray(o.merge_waiting_on) ? o.merge_waiting_on : [])];
  return waits.some((q) => !resolved.has(q));
}

/**
 * HF-FLOW-A: an unmerged PARTIAL that merge would stop on (lib/autoAgreed.js partialMode 'stop': merge.autoAgreed off,
 * or it waits on the owner) is finished by a context round, never merged. A partialMode that throws counts as 'stop'.
 */
function partialStops(o, config) {
  if (o.delivered_partial !== true) return false;
  try {
    return require('./autoAgreed.js').partialMode(config, o) === 'stop';
  } catch {
    return true; // error-ignored: the safe next step is the round, not a merge that stops
  }
}

/** The next command for a holder, by its state; `merge: true` when that command is a merge. */
function nextStep(o, { resolved, unreceived, cli, config }) {
  if (o.status === 'picked') return { text: `${cli} show ${o.id}, then ${cli} park ${o.id} (parking releases its claim)` };
  if (waitsOnOwner(o, resolved)) return { text: `${cli} park ${o.id} (it waits on the owner; parking releases its claim)` };
  if (o.delivered_partial === true && (o.merge_commit || o.t_merge))
    return { text: `${cli} resume ${o.id} --reason context, then start the agent line it prints` };
  if (unreceived.has(o.id)) return { text: `${cli} receive ${o.id}` };
  if (o.merge_conflict?.source === 'reentry') return { text: `${cli} resume ${o.id} --reason fix (back from a park with a conflict)` };
  if (partialStops(o, config)) return { text: `${cli} resume ${o.id} --reason context, then start the agent line it prints` };
  return { text: `${cli} merge ${o.id} (or ${cli} park ${o.id} when it must wait)`, merge: true };
}

/**
 * Can this active task be a holder: review or picked, no open attempt, no running receive or merge, not held?
 * JAM-FALSE-1 (FR-125): "held" also means held in review by a park (`ravenseat park`, logic/reviewHold.js mergeHeld; a
 * park the queue made itself keeps its line, as in lib/reviewIdle.js), and a review task that is worked on is no holder
 * either: the same rule that keeps its run slot (reviewHold.js reviewWaitReason null: a live round, also a continue-mode
 * fix round that opens no attempt, or a started reviewer of the current round that has not answered).
 */
function idleHolder(o, { busy, heldIds, now = Date.now(), spinMin, reviewRows = null, resolved = new Set() }) {
  if (!o || (o.status !== 'review' && o.status !== 'picked')) return false;
  if (heldIds.has(o.id) || B.holdOf(o) || busy.has(o.id)) return false;
  if (AT.hasOpen(o.attempts)) return false;
  if (o.status !== 'review' || o.picked_by) return true;
  if (RH.mergeHeld(o, now)) return false;
  // reviewWaitReason gives null for any park too; a park the queue made itself is left (no merge hold) and only the
  // work on the task counts here, so the park is read off a copy.
  const unparked = o.parked ? { ...o, parked: null } : o;
  return RH.reviewWaitReason(unparked, { now, resolved, spinMin, reviewRows }) !== null;
}

/** The time-log rows: an array, or a function that reads them (cli/pulseCheck.mjs log.rows); null when unreadable. */
function rowsOf(rows) {
  try {
    const r = typeof rows === 'function' ? rows() : rows;
    return Array.isArray(r) ? r : null;
  } catch {
    return null; // error-ignored: no reviewer known to run; a live attempt or round still keeps the task
  }
}

/** The waiting tasks that count: waiting, not parked, not held. */
function waitingTasks(tasks, { heldIds, now }) {
  return tasks.filter((o) => o.status === 'waiting' && !L.parkedNow(o, now) && !B.holdOf(o) && !heldIds.has(o.id));
}

/**
 * The idle holder a blocker part points at, or null: a conflict with it (its claimed file) or a depends_on on it
 * (PULSE-JAMMED-2: a review task with no agent, such as a merged partial or one waiting on the owner, never gets done
 * by itself, so the waiter is just as stuck as on its file). A cross-repo dependency (`<repo>:<id>`) never matches.
 */
function holderOfPart(p, byId, opts) {
  const id = p?.type === 'conflict' ? p.conflict?.with : p?.type === 'depends_on' && !p.repo ? p.id : null;
  if (id == null) return null;
  return idleHolder(byId.get(id), opts) ? id : null;
}

/**
 * The holder lines: one per idle review/picked task that alone blocks waiting tasks (every blocker part of the waiter
 * is a file conflict with, or a dependency on, an idle holder). `partial` ({ slotsFree, startable }) when some task can
 * start: the line then says how many free slots stay empty. Returns { items, counted }: `counted` the waiter ids named.
 */
function holderItems(tasks, waiting, opts, partial = null) {
  const { resolved } = opts;
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const held = new Map(); // holder id -> { files: Set, deps: number, blocked: [] }
  const counted = new Set();
  for (const w of waiting) {
    const parts = L.blockerParts(w, tasks, [...resolved]);
    if (!parts.length) continue;
    const ids = parts.map((p) => holderOfPart(p, byId, opts));
    if (ids.some((id) => id == null)) continue;
    counted.add(w.id);
    parts.forEach((p, i) => {
      const id = ids[i];
      if (!held.has(id)) held.set(id, { files: new Set(), deps: 0, blocked: [] });
      const h = held.get(id);
      if (p.type === 'conflict') h.files.add(p.conflict.name);
      else h.deps += 1;
      if (!h.blocked.includes(w.id)) h.blocked.push(w.id);
    });
  }
  const out = [];
  for (const [id, h] of held) {
    const o = byId.get(id);
    const where = o.status === 'picked' ? `picked by ${o.picked_by ?? '?'}` : 'in review';
    const named = h.blocked.slice(0, MAX_NAMED).join(', ') + (h.blocked.length > MAX_NAMED ? ', ...' : '');
    const what = h.deps ? ` and is a dependency of ${h.deps} task(s),` : '';
    const slots = partial ? ` ${partial.slotsFree} slot(s) free but only ${partial.startable} task(s) can start.` : '';
    const next = nextStep(o, opts);
    const hold = next.merge ? opts.holdOf(o) : null;
    out.push({
      id,
      merge: !!next.merge,
      hold,
      line:
        `JAMMED ${id}: ${where} with no agent, holds ${h.files.size} file(s)${what} that block ${h.blocked.length} waiting task(s) (${named}).${slots} ` +
        (hold ? holdSentence(hold) : `Next: ${next.text}`),
    });
  }
  return { items: out, counted };
}

/** The roots of a dependency: followed through waiting tasks that themselves wait on open dependencies. */
function rootsOf(id, byId, seen = new Set()) {
  if (seen.has(id)) return [];
  seen.add(id);
  const d = byId.get(id);
  if (!d || d.status !== 'waiting') return [id];
  const open = (d.depends_on ?? []).filter((x) => byId.get(x)?.status !== 'done');
  if (!open.length) return [id];
  const out = [];
  for (const x of open) for (const r of rootsOf(x, byId, seen)) if (!out.includes(r)) out.push(r);
  return out.length ? out : [id];
}

/** The one dependency line, or null. */
function dependencyItem(tasks, waiting, { resolved, heldIds, cli, minDepWaiting }) {
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const only = waiting.filter((w) => {
    const parts = L.blockerParts(w, tasks, [...resolved]);
    return parts.length > 0 && parts.every((p) => p.type === 'depends_on');
  });
  if (only.length < minDepWaiting) return null;
  const count = new Map();
  for (const w of only) {
    const roots = new Set();
    for (const dep of w.depends_on ?? []) if (byId.get(dep)?.status !== 'done') for (const r of rootsOf(dep, byId)) roots.add(r);
    for (const r of roots) count.set(r, (count.get(r) ?? 0) + 1);
  }
  const ranked = [...count].filter(([r]) => !heldIds.has(r) && !B.holdOf(byId.get(r))).sort((x, y) => y[1] - x[1] || String(x[0]).localeCompare(String(y[0])));
  if (!ranked.length) return null;
  const [root, k] = ranked[0];
  const status = byId.get(root)?.status ?? 'unknown';
  return (
    `JAMMED: ${only.length} waiting task(s) wait only on dependencies while slots are free and nothing can start; ` +
    `the top root dependency is ${root} (${status}), under ${k} of them. Next: ${cli} explain ${root}`
  );
}

/**
 * The JAMMED lines. `slotsFree`: free agent slots after the start guards (0 while a guard stops starts);
 * `startable`: how many tasks can start now (selectNext, plus a due triage). Returns { items, ids }: `ids` the holders
 * named, so the caller can leave out their REVIEW-PILE IDLE line. HF-FLOW-A: with `mergeHeld` (MERGE-HOLD-1 on) a holder
 * whose next step is a merge is no item (that merge would exit 15): its line goes to `display`, with the hold named.
 * MERGE-HOLD-TASK-1: `holdOf` (cli/projects.mjs taskMergeHold) gives why one task is held back from merge, or null: such a
 * holder goes to `display` too, with that reason and no merge command.
 * `config` (the queue config) decides whether an unmerged PARTIAL would stop the merge (lib/autoAgreed.js partialMode).
 * @param {object} queue
 * @param {{ slotsFree: number, startable: number, heldIds?: Set<string>, busy?: Set<string>, unreceived?: Set<string>,
 *   now?: number, cli?: string, minDepWaiting?: number, mergeHeld?: boolean, holdOf?: (o: object) => string|null, config?: object|null,
 *   reviewRows?: object[]|(() => object[])|null }} facts  reviewRows: the time-log rows (JAM-FALSE-1: a started reviewer
 *   that has not answered keeps its task from being a holder); null = not read, no reviewer known to run.
 */
function jammedItems(queue, { slotsFree, startable, heldIds = new Set(), busy = new Set(), unreceived = new Set(), now = Date.now(), cli = 'ravenseat', minDepWaiting = 5, mergeHeld = false, holdOf = () => null, config = null, reviewRows = null } = {}) {
  const none = { items: [], ids: new Set(), display: [] };
  const free = Number(slotsFree);
  const canStart = Math.max(0, Number(startable) || 0);
  // PULSE-JAMMED-2: a partial jam counts too, when some slots stay empty because the rest of the waiting work is
  // blocked by an idle holder (15.12 night: one low-priority task startable, slots empty for hours).
  if (!(free > 0) || !(free > canStart)) return none;
  const tasks = queue?.tasks ?? [];
  const resolved = new Set(queue?.resolved ?? []);
  const spinMin = queue?.limits?.spinMin;
  const opts = { resolved, busy, heldIds, unreceived, now, cli, minDepWaiting, holdOf, config, spinMin, reviewRows: rowsOf(reviewRows) };
  const waiting = waitingTasks(tasks, opts);
  if (!waiting.length) return none;
  const holders = holderItems(tasks, waiting, opts, canStart > 0 ? { slotsFree: free, startable: canStart } : null);
  // The dependency line stays for a full jam only; a waiter already named under a holder is not counted twice.
  const dep = canStart > 0 ? null : dependencyItem(tasks, waiting.filter((w) => !holders.counted.has(w.id)), opts);
  const wait = (h) => !!h.hold || (mergeHeld && h.merge);
  return {
    items: [...holders.items.filter((h) => !wait(h)).map((h) => h.line), ...(dep ? [dep] : [])],
    ids: new Set(holders.items.map((h) => h.id)),
    display: holders.items.filter(wait).map((h) => (h.hold ? h.line : `${h.line} (merges are held: it waits for the hold to end)`)),
  };
}

/**
 * HF-FLOW-A: one display line per held task (PULSE-HOLD-1, `pulse-check --hold`) whose claims or dependency block
 * waiting tasks: `HELD <id> blocks <n> waiting task(s) (<files>); <cli> pulse-check --unhold <id>`. The holder rules of
 * jammedItems are left out (a held task is never a JAMMED holder), and no slot condition: the line names the cost of the
 * hold even on an otherwise SILENT pulse. Display only; the caller says it once per state (lib/pulseSaid.js).
 * @param {object} queue
 * @param {{ heldIds?: Set<string>, now?: number, cli?: string }} [facts]
 * @returns {string[]}
 */
function heldBlockLines(queue, { heldIds = new Set(), now = Date.now(), cli = 'ravenseat' } = {}) {
  const tasks = queue?.tasks ?? [];
  const resolved = [...new Set(queue?.resolved ?? [])];
  const isHeld = (o) => !!o && (heldIds.has(o.id) || !!B.holdOf(o));
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const held = new Map(); // id -> { files: Set, blocked: Set }
  for (const w of waitingTasks(tasks, { heldIds, now })) {
    for (const p of L.blockerParts(w, tasks, resolved)) {
      const id = p?.type === 'conflict' ? p.conflict?.with : p?.type === 'depends_on' && !p.repo ? p.id : null;
      if (id == null || !isHeld(byId.get(id))) continue;
      if (!held.has(id)) held.set(id, { files: new Set(), blocked: new Set() });
      const h = held.get(id);
      if (p.type === 'conflict' && p.conflict?.name) h.files.add(p.conflict.name);
      h.blocked.add(w.id);
    }
  }
  const out = [];
  for (const [id, h] of held) {
    const files = [...h.files];
    const what = files.length ? files.slice(0, MAX_NAMED).join(', ') + (files.length > MAX_NAMED ? ', ...' : '') : 'as a dependency';
    out.push(`HELD ${id} blocks ${h.blocked.size} waiting task(s) (${what}); ${cli} pulse-check --unhold ${id}`);
  }
  return out;
}

module.exports = { jammedItems, heldBlockLines, rootsOf };
