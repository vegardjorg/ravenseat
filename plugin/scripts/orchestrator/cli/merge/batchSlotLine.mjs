// =============================================================
// cli/merge/batchSlotLine.mjs: small batches (BM-SMALL, lib/batchSlots.js) bound to this queue: the batches of the
// ready tasks on the current base head, receive's BATCH SLOT line and the pulse's BATCHES line and run decision.
// merge.maxTracks 0 (the default): every function here answers as before (no line; the auto batch decides alone).
// Display and decision only: it never merges; the run is the pulse's auto batch (cli/pulseCheck.mjs).
// Used by: cli/pulseCheck.mjs (autoBatchStep, runAutoBatch), cli/merge/receiveRecord.mjs (the closing lines).
// Tested in: lib/__tests__/batchSlots.test.ts (the rules); the binding is thin.
// =============================================================

import { BASE, CONFIG, gitRead, PREFIX, read, require } from '../context.mjs';

const BS = require('./lib/batchSlots.js');
const BM = require('./lib/batchMerge.js');

const baseHead = () => String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]) ?? '').trim() || null;

/**
 * The batches on the current base head. found: the pulse's pending deliveries ({ id, status }), so a task with a newer
 * delivery is not counted. Never throws (an error gives the plan of an empty queue).
 */
export function batchSlots(queue = read(), found = []) {
  const base = baseHead();
  try {
    const unreceived = new Map((found ?? []).map((d) => [d.id, d.status ?? 'a report']));
    return { base, ...BS.slotsOf({ tasks: queue?.tasks ?? [], cfg: CONFIG, git: gitRead, base, prefix: PREFIX, unreceived }) };
  } catch {
    return { base, maxTracks: 0, ready: [], alone: [], plan: BS.slotPlan({ maxTracks: 0 }), reasons: new Map() };
  }
}

/** Receive's BATCH SLOT line for a task, or null (merge.maxTracks 0, or any error: display only). */
export function batchSlotLine(id) {
  try {
    if (!BS.maxTracksOf(CONFIG)) return null;
    const s = batchSlots(read());
    return BS.receiveLine(s.plan, id, { reason: s.reasons.get(id) ?? null, base: s.base });
  } catch {
    return null;
  }
}

/** The threshold that turns the pulse's auto batch on: merge.autoBatch, else merge.maxTracks (0 = both off). */
export const autoThreshold = () => BM.autoBatchOf(CONFIG) || BS.maxTracksOf(CONFIG);

/**
 * The pulse's decision (lib/batchSlots.js decide): with merge.maxTracks 0 it is autoBatchDecision on every ready task,
 * as before; otherwise the first full batch. Returns the decision, the ids the run takes and the BATCHES line (or null).
 */
export function batchDecision({ queue, ready, lock, memory, base }) {
  const maxTracks = BS.maxTracksOf(CONFIG);
  const alone = maxTracks > 0 ? batchSlots(queue).alone.filter((id) => ready.includes(id)) : [];
  const d = BS.decide({ maxTracks, threshold: BM.autoBatchOf(CONFIG), ready, alone, lock, memory, base });
  return { ...d, line: BS.pulseLine(d.plan, { base }) };
}
