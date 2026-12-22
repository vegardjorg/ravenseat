// =============================================================
// lib/queueSweep.js: the queue sweep (QUEUE-SWEEP-1, owner 17.12): a code check for dependency locks and stuck slots.
//
// sweepFindings(queue, facts) is pure and read-only: it changes nothing and returns findings { kind, ids, text, fix },
// one per problem, with the fix as a ravenseat command. The kinds:
//   dead-dependency   a waiting task depends on a task that is parked, cancelled or run by hand (picked, external or a
//                     non-Claude client), so it can never start by itself (17.12: B8-4/B8-5, CXW-2/3)
//   dependency-cycle  waiting tasks that depend on each other in a ring (each waits forever)
//   read-overlap      a waiting task held only by read overlaps (no other blocker), so `start --force` would pass it
//   no-agent          a running task with no agent on it (the pulse's NO AGENT facts, or a gone mark on its attempt)
//   delivered-slot    a running task whose delivery is in but not received: it holds a slot until receive
//   question-blocks   one open owner question holds 3 or more tasks (17.12: AUD-B3-5.fixcap3)
// sweepDue({ lastAt, now, slotsFree, starting }) decides when pulse-check runs it: at most every 30 minutes, or at once
// when a slot is free and nothing starts. cli/sweep.mjs reads the facts and prints the lines.
// Tested in tests/orchestrator/lib/__tests__/queueSweep.test.ts.
// =============================================================

const C = require('./logic/conflicts.js');
const AT = require('./logic/attempt.js');

/** pulse-check runs the sweep at most this often (owner 17.12: "once in a while is ok, every action is unnecessary bloat"). */
const SWEEP_EVERY_MS = 30 * 60_000;
/** A free slot with nothing starting sweeps sooner, but not more often than this. */
const FREE_SLOT_FLOOR_MS = 5 * 60_000;
/** One open owner question that holds this many tasks or more is a finding. */
const QUESTION_HOLDS_MIN = 3;

const OPEN = new Set(['waiting', 'proposed']);

function parkedNow(o, now) {
  const p = o?.parked;
  if (!p || typeof p !== 'object') return false;
  const to = p.to ? Date.parse(p.to) : NaN;
  return !(Number.isFinite(to) && to <= now);
}

/**
 * A task the queue never runs by itself: picked by a person, an external record, or a client the host does not start as
 * its own agent (lib/clients/index.js runsAsAgent: Codex runs by hand, CX-0b). The host is the running one,
 * currentHost() (HN-1), so a sweep under another host judges by that host's agentOf.
 */
function handRun(o) {
  if (!o) return false;
  if (o.status === 'picked' || o.status === 'external' || o.external === true) return true;
  const CL = require('./clients/index.js');
  return !CL.runsAsAgent(o.client, CL.currentHost());
}

/** Status of an archived task (`queue.archived`: id -> status or { status }), or null. */
function archivedStatus(queue, id) {
  const v = queue?.archived?.[id];
  if (v == null) return null;
  return typeof v === 'string' ? v : (v.status ?? null);
}

/** Why a dependency can never finish by itself, or null. */
function deadReason(dep, now) {
  if (dep.status === 'cancelled') return 'cancelled';
  if (dep.status === 'done') return null;
  if (parkedNow(dep, now)) return `parked${dep.parked?.reason ? ` (${String(dep.parked.reason).split('\n')[0].slice(0, 60)})` : ''}`;
  if (handRun(dep)) return dep.status === 'picked' ? `run by hand (picked by ${dep.picked_by ?? '?'})` : `run by hand (${dep.status === 'external' || dep.external === true ? 'external' : 'its client is not started as an agent'})`;
  return null;
}

const json = (v) => JSON.stringify(v);

function deadDependencies(queue, tasks, perId, now, cli) {
  const out = [];
  for (const o of tasks) {
    if (!OPEN.has(o.status)) continue;
    const deps = (o.depends_on ?? []).filter((d) => typeof d === 'string' && !d.includes(':'));
    for (const d of deps) {
      const dep = perId.get(d);
      const why = dep ? deadReason(dep, now) : archivedStatus(queue, d) === 'cancelled' ? 'cancelled' : null;
      if (!why) continue;
      const rest = deps.filter((x) => x !== d);
      out.push({
        kind: 'dead-dependency',
        ids: [o.id, d],
        text: `${o.id} depends on ${d}, which is ${why}: it can never start by itself`,
        fix: `${cli} edit ${o.id} --json '${json({ depends_on: rest })}'`,
      });
    }
  }
  return out;
}

/** Each dependency ring among the open tasks once (Tarjan's strongly connected components; a self-dependency too). */
function dependencyCycles(tasks, perId, cli) {
  const open = tasks.filter((o) => o.status !== 'done' && o.status !== 'cancelled');
  const openIds = new Set(open.map((o) => o.id));
  const edges = (id) => (perId.get(id)?.depends_on ?? []).filter((d) => openIds.has(d));
  let next = 0;
  const index = new Map();
  const low = new Map();
  const stack = [];
  const on = new Set();
  const rings = [];
  const visit = (v) => {
    // Iterative, so a long dependency chain never overflows the call stack.
    const work = [[v, 0]];
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    on.add(v);
    while (work.length) {
      const top = work[work.length - 1];
      const [node, i] = top;
      const es = edges(node);
      if (i < es.length) {
        top[1] = i + 1;
        const w = es[i];
        if (!index.has(w)) {
          index.set(w, next);
          low.set(w, next++);
          stack.push(w);
          on.add(w);
          work.push([w, 0]);
        } else if (on.has(w)) low.set(node, Math.min(low.get(node), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(node)));
      }
      if (low.get(node) === index.get(node)) {
        const ring = [];
        let w;
        do {
          w = stack.pop();
          on.delete(w);
          ring.push(w);
        } while (w !== node);
        if (ring.length > 1 || edges(node).includes(node)) rings.push(ring.sort());
      }
    }
  };
  for (const o of open) if (!index.has(o.id)) visit(o.id);
  return rings.map((ring) => {
    const first = ring[0];
    const keep = (perId.get(first)?.depends_on ?? []).filter((d) => !ring.includes(d));
    return {
      kind: 'dependency-cycle',
      ids: ring,
      text: `dependency cycle: ${ring.join(' -> ')} wait on each other, none can start`,
      fix: `${cli} edit ${first} --json '${json({ depends_on: keep })}'`,
    };
  });
}

function readOverlaps(queue, tasks, blockerParts, cli) {
  const out = [];
  for (const o of tasks) {
    if (o.status !== 'waiting') continue;
    let parts;
    try {
      parts = blockerParts(o, tasks, queue.resolved ?? []);
    } catch {
      continue; // error-ignored: one task's blockers unreadable; the rest of the sweep goes on
    }
    if (!parts.length || !parts.every((p) => p.type === 'conflict' && p.conflict?.type === 'reads')) continue;
    const holders = [...new Set(parts.map((p) => p.conflict.with))];
    out.push({
      kind: 'read-overlap',
      ids: [o.id, ...holders],
      text: `${o.id} is held only by a read overlap with ${holders.join(', ')} (${parts.map((p) => p.text).join('; ')})`,
      fix: `${cli} start ${o.id} --force`,
    });
  }
  return out;
}

function stuckSlots(tasks, { noAgent = [], delivered = [] }, cli) {
  const out = [];
  const deliveredSet = new Set(delivered);
  const noAgentSet = new Set(noAgent);
  for (const o of tasks) {
    if (o.status !== 'running') continue;
    if (deliveredSet.has(o.id)) {
      out.push({
        kind: 'delivered-slot',
        ids: [o.id],
        text: `${o.id} has delivered but is not received: it holds a slot until receive`,
        fix: `${cli} receive ${o.id} --scratchpad "<scratchpad>"`,
      });
      continue;
    }
    if (noAgentSet.has(o.id) || C.staleRunning(AT.current(o))) {
      out.push({
        kind: 'no-agent',
        ids: [o.id],
        text: `${o.id} is marked running, but no agent works on it`,
        fix: `${cli} resume ${o.id}`,
      });
    }
  }
  return out;
}

function questionHolds(queue, tasks, cli) {
  const resolved = new Set(Array.isArray(queue.resolved) ? queue.resolved : Object.keys(queue.resolved ?? {}));
  const held = new Map();
  for (const o of tasks) {
    if (o.status === 'done' || o.status === 'cancelled') continue;
    for (const sp of new Set([...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])])) {
      if (resolved.has(sp)) continue;
      if (!held.has(sp)) held.set(sp, []);
      held.get(sp).push(o.id);
    }
  }
  const out = [];
  for (const [sp, ids] of held) {
    if (ids.length < QUESTION_HOLDS_MIN) continue;
    out.push({
      kind: 'question-blocks',
      ids: [sp, ...ids],
      text: `owner question ${sp} holds ${ids.length} tasks (${ids.join(', ')})`,
      fix: `${cli} resolve ${sp} --choice <n>`,
    });
  }
  return out;
}

/**
 * The sweep's findings. Pure and read-only.
 * @param {object} queue the queue (tasks, resolved, archived)
 * @param {{ now?: number, noAgent?: string[], delivered?: string[], cli?: string, blockerParts?: Function }} [facts]
 *   noAgent: running tasks the pulse found with no agent; delivered: tasks whose delivery is in and not received;
 *   blockerParts: the blocker rule (default logic/conflicts.js blockerParts, the one the queue starts by)
 * @returns {{ kind: string, ids: string[], text: string, fix: string }[]}
 */
function sweepFindings(queue, facts = {}) {
  const { now = Date.now(), cli = 'ravenseat', blockerParts = C.blockerParts } = facts;
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const perId = new Map(tasks.map((o) => [o.id, o]));
  return [
    ...deadDependencies(queue, tasks, perId, now, cli),
    ...dependencyCycles(tasks, perId, cli),
    ...readOverlaps(queue, tasks, blockerParts, cli),
    ...stuckSlots(tasks, facts, cli),
    ...questionHolds(queue, tasks, cli),
  ];
}

/** One printed line per finding: `<kind> <text>; fix: <command>`. */
function findingLine(f) {
  return `${f.kind}: ${f.text}; fix: ${f.fix}`;
}

/**
 * Should pulse-check run the sweep now? At most every SWEEP_EVERY_MS since the last run (lastAt in ms; none, unreadable
 * or in the future = due), or when a slot is free and nothing starts this pulse (that jam is what the sweep explains;
 * at most every FREE_SLOT_FLOOR_MS, so a long idle stretch does not sweep on every pulse).
 */
function sweepDue({ lastAt = null, now = Date.now(), slotsFree = 0, starting = 0 } = {}) {
  if (!Number.isFinite(lastAt) || lastAt > now) return true;
  const since = now - lastAt;
  if (slotsFree > 0 && starting === 0 && since >= FREE_SLOT_FLOOR_MS) return true;
  return since >= SWEEP_EVERY_MS;
}

module.exports = { sweepFindings, findingLine, sweepDue, handRun, SWEEP_EVERY_MS, FREE_SLOT_FLOOR_MS, QUESTION_HOLDS_MIN };
