// =============================================================
// lib/batchSlots.js: small batches (BM-SMALL): merge.maxTracks N closes a batch once it holds N tracks with a green
// receive gate, and the pulse's auto batch run (lib/batchMerge.js, cli/pulseCheck.mjs autoBatchStep) merges exactly
// that batch: its plan, at most one gate run, a fast-forward of the base. The next batch starts from the new base head.
//
// WHY: the auto batch (merge.autoBatch N) waits for MORE than N ready tasks and then takes every ready task (up to
// mergeBatch.maxSize), so one red full gate holds the whole pile (hms-compare-2026-12-10.md section 1: batches of up to
// 13, p50 start to merge 366 min, against 73 min merging one at a time). maxTracks keeps batches small and steady:
//   * The ready tasks (batchMerge.js mergeReady: received, the quick gate green on the tip, no open block), oldest
//     delivery first, fill batch 1, then batch 2, ... each up to N. Batch 1 closes once it is full.
//   * maxTracks 1: every ready task is a batch of one; a class K task whose green receive gate ran on a branch that
//     already contains the base head is marked as counting alone (the gate already ran on what the merge will be).
//     Above 1, class K tasks fill batch slots like any other task (the mission: "may count alone (batch.maxTracks 1)").
//   * 0 (the default) is off: the decision is batchMerge.js autoBatchDecision unchanged, so nothing changes.
//   * Above mergeBatch.maxSize it is cut to it (merge --batch would move the rest to NEXT BATCH anyway).
// Extends the auto batch (owner 10.12: no second batch flow): the run, its lock and its once-memory are the auto
// batch's own; only which tasks the run takes and when it starts is decided here.
//
// Pure apart from the git reader handed to slotsOf (git(args) -> stdout or null, as lib/queueGit.js makeGit).
// Used by: cli/merge/batchSlotLine.mjs (the pulse and receive). Tested in: lib/__tests__/batchSlots.test.ts.
// =============================================================
'use strict';

const BM = require('./batchMerge.js');
const { openBlockOf } = require('./logic/base.js');

const short = (sha) => String(sha ?? '').slice(0, 7);

/** merge.maxTracks as a whole number from 0 (off) to mergeBatch.maxSize; anything else is 0 (off). Pure. */
function maxTracksOf(cfg = {}) {
  const v = cfg?.merge?.maxTracks;
  if (!Number.isInteger(v) || v <= 0) return 0;
  return Math.min(v, BM.setupOf(cfg).maxSize);
}

/**
 * The batches the ready tasks fall into. Pure.
 * @param {{ maxTracks: number, ready?: string[], alone?: string[] }} x ready in delivery order; alone: the ids that
 *   count alone (class K, green on a branch that contains the base head); used only at maxTracks 1, ignored above
 * @returns {{ on: boolean, maxTracks: number, batches: { n: number, ids: string[], size: number, alone: boolean,
 *   full: boolean, slotsLeft: number }[], close: object|null }} close: the first full batch, the one a run merges
 */
function slotPlan({ maxTracks, ready = [], alone = [] }) {
  if (!(maxTracks > 0)) return { on: false, maxTracks: 0, batches: [], close: null };
  const solo = new Set(maxTracks === 1 ? alone : []);
  const raw = [];
  let open = null;
  for (const id of ready) {
    if (solo.has(id)) {
      raw.push({ ids: [id], size: 1, alone: true });
      continue;
    }
    if (!open) {
      open = { ids: [], size: maxTracks, alone: false };
      raw.push(open);
    }
    open.ids.push(id);
    if (open.ids.length >= maxTracks) open = null;
  }
  const batches = raw.map((b, i) => ({
    n: i + 1,
    ids: b.ids,
    size: b.size,
    alone: b.alone,
    full: b.ids.length >= b.size,
    slotsLeft: Math.max(0, b.size - b.ids.length),
  }));
  return { on: true, maxTracks, batches, close: batches.find((b) => b.full) ?? null };
}

/** The batch a task is in, or null. Pure. */
const batchOf = (plan, id) => (plan?.batches ?? []).find((b) => b.ids.includes(id)) ?? null;

/**
 * Whether the pulse starts a run now, and with which tasks. maxTracks 0: batchMerge.js autoBatchDecision as it is (ids:
 * every ready task, as the pulse ran it before). Otherwise a run starts for the first full batch not run once already on
 * this base head (memory.key and memory.tried, HF2-GATE B2f), under the same lock and once-memory (the key is that
 * batch's ids on this base head). BATCH-CLOG-1 (batchMerge.js batchHold): after a time limit or a stop no batch starts on
 * this head ('single'), and a task from a run that did not land there fills no slot. Pure.
 * @returns {{ start: boolean, key: string|null, state: 'off'|'below'|'running'|'single'|'once'|'start', why: string,
 *   ids: string[], plan: object|null }}
 */
function decide({ maxTracks = 0, threshold = 0, ready = [], alone = [], lock = null, memory = null, base = null }) {
  if (!(maxTracks > 0)) {
    const d = BM.autoBatchDecision({ threshold, ready, lock, memory, base });
    return { ...d, ids: d.ids ?? [...ready], plan: null };
  }
  const hold = BM.batchHold(memory, base, ready);
  const held = ready.filter((id) => hold.out.has(id));
  const plan = slotPlan({ maxTracks, ready: ready.filter((id) => !hold.out.has(id)), alone });
  if (!lock && ready.length && (hold.all || (held.length && !plan.close)))
    return { start: false, key: null, state: 'single', why: hold.all ?? BM.heldOutWhy(held), ids: hold.all ? [...ready] : held, plan };
  // HF2-GATE (B2f): a full batch that was run once on this base head (the memory's key, or one it tried before) and did
  // not land is passed over for the next full one, so one batch that stays red never holds batch 2 and on. When every
  // full batch was run once, the first is named as before ('once').
  const tried = new Set([memory?.key, ...(Array.isArray(memory?.tried) ? memory.tried : [])].filter(Boolean));
  const c = plan.batches.find((b) => b.full && !tried.has(BM.autoKey(b.ids, base))) ?? plan.close;
  if (c && c !== plan.close) plan.close = c;
  if (!c) {
    const open = plan.batches[0];
    const why = open
      ? `batch 1 holds ${open.ids.length} of ${open.size} (merge.maxTracks ${maxTracks}), ${open.slotsLeft} slot(s) left`
      : `no task is ready to merge (merge.maxTracks ${maxTracks})`;
    return { start: false, key: null, state: 'below', why, ids: [], plan };
  }
  const key = BM.autoKey(c.ids, base);
  const what = c.alone
    ? `${c.ids[0]} counts alone (class K, its green receive gate ran on a branch that contains the base head)`
    : `batch ${c.n} is full: ${c.ids.length} of merge.maxTracks ${maxTracks}`;
  if (lock) return { start: false, key, state: 'running', why: `a run is going (pid ${lock.pid ?? '?'} since ${lock.at ?? '?'})`, ids: [...c.ids], plan };
  if (tried.has(key))
    return { start: false, key, state: 'once', why: 'a run was started once already for this batch on this base head', ids: [...c.ids], plan };
  return { start: true, key, state: 'start', why: what, ids: [...c.ids], plan };
}

/** One batch as text: `batch 2 C (1 of 2, 1 slot left)`. Pure. */
function batchText(b) {
  const list = b.ids.join(' ');
  if (b.alone) return `batch ${b.n} ${list} (alone: class K, green on a branch that contains the base head)`;
  return `batch ${b.n} ${list} (${b.ids.length} of ${b.size}, ${b.full ? 'full, closes now' : `${b.slotsLeft} slot(s) left`})`;
}

/** The pulse's line: every batch and its free slots, or null when the setting is off or nothing is ready. Pure. */
function pulseLine(plan, { base = null } = {}) {
  if (!plan?.on || !plan.batches.length) return null;
  return `BATCHES (merge.maxTracks ${plan.maxTracks}${base ? `, on ${short(base)}` : ''}): ${plan.batches.map(batchText).join(' · ')}`;
}

/**
 * Receive's line for one task: which batch it is in and how many slots are left, or why it is in none yet; null when
 * the setting is off. Pure.
 * @param {object} plan slotPlan's answer
 * @param {string} id the task
 * @param {{ reason?: string|null, base?: string|null }} x reason: why the task is not ready to merge (mergeReady)
 */
function receiveLine(plan, id, { reason = null, base = null } = {}) {
  if (!plan?.on) return null;
  const on = base ? ` on ${short(base)}` : '';
  const b = batchOf(plan, id);
  if (!b) return `BATCH SLOT: ${id} is in no batch yet${reason ? ` (${reason})` : ''}; it takes a slot once its quick gate is green on its tip (merge.maxTracks ${plan.maxTracks}).`;
  if (b.alone) return `BATCH SLOT: ${id} counts alone${on} (class K, its green receive gate ran on a branch that contains the base head): the next pulse merges it.`;
  const left = b.full ? 'full: the next pulse closes it (the quick gate it needs or none, then a fast-forward of the base)' : `${b.slotsLeft} slot(s) left`;
  return `BATCH SLOT: ${id} is in batch ${b.n}${on} with ${b.ids.join(' ')} (${b.ids.length} of ${b.size}; ${left}; merge.maxTracks ${plan.maxTracks}).`;
}

/**
 * The ready tasks, the ones that count alone, and the plan, read from the queue and git. ready: in review and
 * mergeReady (oldest delivery first); alone (maxTracks 1 only, else empty, no git read): class K whose green gate tip
 * contains the base head.
 * @param {{ tasks: object[], cfg: object, git: (args: string[]) => string|null, base: string|null, prefix?: string,
 *   unreceived?: Map<string, string> }} x
 * @returns {{ maxTracks: number, ready: string[], alone: string[], plan: object, reasons: Map<string, string> }}
 */
function slotsOf({ tasks = [], cfg = {}, git, base = null, prefix = 'queue/', unreceived = new Map() }) {
  const maxTracks = maxTracksOf(cfg);
  const ready = [];
  const alone = [];
  const reasons = new Map();
  if (maxTracks > 0) {
    const tipOf = (o) => String(git(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? `${prefix}${o.id}`}`]) ?? '').trim() || null;
    const review = tasks
      .filter((o) => o && o.status === 'review')
      .sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
    for (const o of review) {
      const tip = tipOf(o);
      const r = BM.mergeReady(o, { tip, unreceived: unreceived.get(o.id) ?? null, blockCode: openBlockOf(o)?.code ?? null });
      if (!r.ok) {
        reasons.set(o.id, r.reason);
        continue;
      }
      ready.push(o.id);
      if (maxTracks === 1 && o.class === 'K' && base && tip && git(['merge-base', '--is-ancestor', base, tip]) != null) alone.push(o.id);
    }
  }
  return { maxTracks, ready, alone, plan: slotPlan({ maxTracks, ready, alone }), reasons };
}

module.exports = { maxTracksOf, slotPlan, batchOf, decide, batchText, pulseLine, receiveLine, slotsOf };
