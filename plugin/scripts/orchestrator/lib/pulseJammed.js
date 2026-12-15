'use strict';
// =============================================================
// lib/pulseJammed.js: the JAMMED items of `ravenseat pulse-check` (PULSE-IDLE-1, owner 15.12).
//
// Why: on 14.12-15.12 the queue stood idle for hours (0 running, 67 waiting, 0 startable) while pulse-check said SILENT
// every 13 minutes. Two tasks merged PARTIAL stayed in review with no agent and kept their owned_files, so nearly every
// waiting task was blocked by "file X is owned by SETTINGS-CUT-B". Nothing in the pulse looked at that.
//
// Two kinds of line, only when slots are free (after the start guards) and nothing can start:
//   JAMMED <id>: in review with no agent, holds <n> file(s) that block <m> waiting task(s) (<up to 5 ids>). Next: <cmd>
//     one per holder: a task in review (or picked) with no open attempt, no running receive or merge, not held, whose
//     claims block waiting, unparked tasks that have no other blocker. The blockers are the ones `show --full` prints
//     (queueLogic blockerParts, conflict parts from conflicts.js conflictPart): never a second rule.
//   JAMMED: <m> waiting task(s) wait only on dependencies ... root <id> ... Next: <cmd>
//     one line, when at least `minDepWaiting` (5) waiting tasks have only dependency blockers; names the root dependency
//     (followed through waiting tasks) that the most of them wait on.
// Pure: the queue and the facts in, lines out. Used by: cli/pulseCheck.mjs. Tested in: lib/__tests__/pulseJammed.test.ts.
// =============================================================

const L = require('./queueLogic.js');
const AT = require('./logic/attempt.js');
const B = require('./logic/base.js');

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

/** The next command for a holder, by its state. */
function nextFor(o, { resolved, unreceived, cli }) {
  if (o.status === 'picked') return `${cli} show ${o.id}, then ${cli} park ${o.id} (parking releases its claim)`;
  if (waitsOnOwner(o, resolved)) return `${cli} park ${o.id} (it waits on the owner; parking releases its claim)`;
  if (o.delivered_partial === true && (o.merge_commit || o.t_merge))
    return `${cli} resume ${o.id} --reason context, then start the agent line it prints`;
  if (unreceived.has(o.id)) return `${cli} receive ${o.id}`;
  return `${cli} merge ${o.id} (or ${cli} park ${o.id} when it must wait)`;
}

/** Can this active task be a holder: review or picked, no open attempt, no running receive or merge, not held? */
function idleHolder(o, { busy, heldIds }) {
  if (!o || (o.status !== 'review' && o.status !== 'picked')) return false;
  if (heldIds.has(o.id) || B.holdOf(o) || busy.has(o.id)) return false;
  return !AT.hasOpen(o.attempts);
}

/** The waiting tasks that count: waiting, not parked, not held. */
function waitingTasks(tasks, { heldIds, now }) {
  return tasks.filter((o) => o.status === 'waiting' && !L.parkedNow(o, now) && !B.holdOf(o) && !heldIds.has(o.id));
}

/** The holder lines: one per idle review/picked task whose files are all that blocks waiting tasks. */
function holderItems(tasks, waiting, opts) {
  const { resolved, cli } = opts;
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const held = new Map(); // holder id -> { files: Set, blocked: [] }
  for (const w of waiting) {
    const parts = L.blockerParts(w, tasks, [...resolved]);
    if (!parts.length) continue;
    if (!parts.every((p) => p.type === 'conflict' && idleHolder(byId.get(p.conflict?.with), opts))) continue;
    for (const p of parts) {
      const id = p.conflict.with;
      if (!held.has(id)) held.set(id, { files: new Set(), blocked: [] });
      const h = held.get(id);
      h.files.add(p.conflict.name);
      if (!h.blocked.includes(w.id)) h.blocked.push(w.id);
    }
  }
  const out = [];
  for (const [id, h] of held) {
    const o = byId.get(id);
    const where = o.status === 'picked' ? `picked by ${o.picked_by ?? '?'}` : 'in review';
    const named = h.blocked.slice(0, MAX_NAMED).join(', ') + (h.blocked.length > MAX_NAMED ? ', ...' : '');
    out.push({
      id,
      line:
        `JAMMED ${id}: ${where} with no agent, holds ${h.files.size} file(s) that block ${h.blocked.length} waiting task(s) (${named}). ` +
        `Next: ${nextFor(o, opts)}`,
    });
  }
  return out;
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
 * named, so the caller can leave out their REVIEW-PILE IDLE line.
 * @param {object} queue
 * @param {{ slotsFree: number, startable: number, heldIds?: Set<string>, busy?: Set<string>, unreceived?: Set<string>,
 *   now?: number, cli?: string, minDepWaiting?: number }} facts
 */
function jammedItems(queue, { slotsFree, startable, heldIds = new Set(), busy = new Set(), unreceived = new Set(), now = Date.now(), cli = 'ravenseat', minDepWaiting = 5 } = {}) {
  const none = { items: [], ids: new Set() };
  if (!(Number(slotsFree) > 0) || Number(startable) > 0) return none;
  const tasks = queue?.tasks ?? [];
  const resolved = new Set(queue?.resolved ?? []);
  const opts = { resolved, busy, heldIds, unreceived, now, cli, minDepWaiting };
  const waiting = waitingTasks(tasks, opts);
  if (!waiting.length) return none;
  const holders = holderItems(tasks, waiting, opts);
  const dep = dependencyItem(tasks, waiting, opts);
  return { items: [...holders.map((h) => h.line), ...(dep ? [dep] : [])], ids: new Set(holders.map((h) => h.id)) };
}

module.exports = { jammedItems, rootsOf };
