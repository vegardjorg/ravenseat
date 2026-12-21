// =============================================================
// logic/packedHost.js: resolves the host task when a cancelled proposal or task was batch-packed into another task.
//
// Shared by lib/inspection.js, lib/knownBugGate.js and lib/recipePrecision.js (SEC-LOGIC-ROUND3-1).
// Pure, no I/O, O(N) indexed so callers scanning many tasks never degrade to O(E * N).
// =============================================================
'use strict';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Matches task IDs written in batch-packing remarks ("Merged into BATCH-1", "Packed into Auth-S1", "Packed into KS_S42",
 * "Merged into BATCH.S1", "Merged into cicd-RV115") while rejecting lowercase prose such as "merged into phase-2".
 */
const PACKED_REMARK_RE =
  /\b(?:[Mm]erged|[Pp]acked) into ([A-Z][A-Za-z0-9_.-]*[-_.][A-Za-z]*\d+[A-Za-z0-9_.-]*|[a-z][a-z0-9_.-]*-[A-Z]+\d+[A-Za-z0-9_.-]*)/;

/** Remarks written by stuckSweep about dependency chains, never about batch-packing. */
const STUCK_DEP_REMARK = /\bstuck sweep:\s*dependency\b/i;

/** Maximum chain hops when a batch host was itself cancelled and packed into another host. */
const MAX_CHAIN = 4;

/**
 * Builds an O(N) lookup index over active and archived tasks (`archived` may be an array or an `{ [id]: task }` map).
 * @param {object[]} [tasks]
 * @param {object[]|Record<string, object>|null} [archived]
 * @returns {{ byId: Map<string, object>, byMergedFrom: Map<string, object> }}
 */
function buildPackedIndex(tasks = [], archived = null) {
  const byId = new Map();
  const byMergedFrom = new Map();
  const add = (t) => {
    if (!isObject(t) || typeof t.id !== 'string' || !t.id) return;
    if (!byId.has(t.id)) byId.set(t.id, t);
    if (Array.isArray(t.merged_from)) {
      for (const childId of t.merged_from) {
        if (typeof childId === 'string' && childId && !byMergedFrom.has(childId)) byMergedFrom.set(childId, t);
      }
    }
  };
  for (const t of Array.isArray(tasks) ? tasks : []) add(t);
  if (Array.isArray(archived)) {
    for (const t of archived) add(t);
  } else if (isObject(archived)) {
    for (const t of Object.values(archived)) add(t);
  }
  return { byId, byMergedFrom };
}

/** Extracts remark lines in newest-first order from either a string or an array of strings/objects. */
function remarkLinesNewestFirst(remarks) {
  const raw = [];
  if (Array.isArray(remarks)) {
    for (const item of remarks) {
      const s = typeof item === 'string' ? item : typeof item?.text === 'string' ? item.text : '';
      if (s) raw.push(...s.split(/\r?\n/));
    }
  } else if (typeof remarks === 'string' && remarks) {
    raw.push(...remarks.split(/\r?\n/));
  }
  return raw.reverse();
}

/** One resolution step from a cancelled task to its immediate packing host, or null. */
function directHost(task, idx) {
  if (!task || task.status !== 'cancelled') return null;
  const byMerged = idx.byMergedFrom.get(task.id);
  if (byMerged) return byMerged;
  for (const line of remarkLinesNewestFirst(task.remarks)) {
    if (!line || STUCK_DEP_REMARK.test(line)) continue;
    const m = PACKED_REMARK_RE.exec(line);
    if (!m) continue;
    const hostId = m[1].replace(/[.,;:]+$/, '');
    if (!hostId || hostId === task.id) continue;
    const host = idx.byId.get(hostId);
    if (host) {
      // Refuse a resolved batch host whose merged_from list explicitly omits this task.
      if (Array.isArray(host.merged_from) && !host.merged_from.includes(task.id)) continue;
      return host;
    }
    return { id: hostId, status: 'done' };
  }
  return null;
}

/**
 * Resolves the final host task for a cancelled task that was packed into a batch (following up to MAX_CHAIN hops,
 * cycle-safe). Returns null when the task is not cancelled or was not packed.
 * @param {object|null} task
 * @param {object[]} [tasks]
 * @param {object[]|Record<string, object>|null} [archived]
 * @param {{ byId: Map<string, object>, byMergedFrom: Map<string, object> }|null} [index]
 */
function packedHost(task, tasks = [], archived = null, index = null) {
  if (!task || task.status !== 'cancelled') return null;
  const idx = index ?? buildPackedIndex(tasks, archived);
  const seen = new Set([task.id]);
  let cur = task;
  let last = null;
  for (let hop = 0; hop < MAX_CHAIN; hop++) {
    const next = directHost(cur, idx);
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    last = next;
    if (next.status !== 'cancelled') break;
    cur = next;
  }
  return last;
}

module.exports = { buildPackedIndex, packedHost, PACKED_REMARK_RE };
