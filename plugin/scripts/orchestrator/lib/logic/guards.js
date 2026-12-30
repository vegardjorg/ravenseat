// =============================================================
// logic/guards.js: the guards that decide whether the queue may start more now, and the limits.
//
// spaceUse (the slots in use), budgetGuard, nightGuard (night window), startGuard, loadGuard and loadSlotsFor (the
// load-aware slots from lib/loadSlots.js), windDownGuard, and the limit texts and parsing (limitText, parseLimit).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/select.js, agents.js.
// Tested in lib/__tests__/queueNight.test.ts, queueLoadLimit.test.ts, queueSaverMode.test.ts and contextGuard.test.ts
// (through queueLogic.js).
// =============================================================

const { cfg, DEFAULT_LIMITS, NIGHT_TZ, ACTIVE, hasMigr, isExternalRow } = require('./base.js');
const { counterAsAgent, reviewHolder, hasLabel } = require('./projects.js');
const RH = require('./reviewHold.js');
const { orchestratorStatus } = require('./commits.js');
/** Load-aware slots (pure rule + measurement; no dependency back on this file). */
const LS = require('../loadSlots.js');
/** The pause at the subscription's usage limit (the file the StopFailure hook writes). */
const UL = require('../usageLimit.js');
const { dataFolder } = require('../queueConfig.js');
const { withSlots } = require('../pluginDecide.js');
const { isOpen } = require('../pullRequest.js');

/**
 * The review WIP limit in effect (JAM-3): `limits.maxReview` when the queue sets it ("off" is stored as null: no limit),
 * otherwise maxConcurrent. Set with `ravenseat limit maxReview <n>`.
 * WHY (owner 07.12, "one stopped task must not stop the rest"): a delivery no longer holds a run slot, so something else
 * must keep deliveries from piling up faster than they are received and merged. Kanban practice: a WIP limit per column,
 * so a full review column stops new starts on purpose and says so, instead of hiding inside the run slots.
 * @returns {number|null} null = no limit
 */
function maxReviewFor(g) {
  if (g && Object.hasOwn(g, 'maxReview')) {
    const v = g.maxReview;
    return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  }
  return Number(g?.maxConcurrent ?? DEFAULT_LIMITS.maxConcurrent);
}

/** How long one reading of liveBusyIds is reused (one fill or next calls spaceUse many times). */
const BUSY_TTL_MS = 2_000;
let busyCache = null;

/**
 * A word from a receive or merge command line that can be a task id (no option, path separator or space). Dots are
 * allowed, as in the ids lib/waitMode.js keys on (fix round 3, external review 4).
 */
const idWord = (w) => typeof w === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(w);

/**
 * Hotfix 13.12 (P1-8a): the key `merge --batch` locks and keys its state with (cli/merge.mjs BATCH_KEY, never a task id),
 * and the marker liveBusyIds puts in its set for a live batch that holds a run slot on no task (no task id in its
 * arguments, none in review, or a batch holding the lock with no run file). spaceUse counts the marker as one slot.
 */
const BATCH_RUN = '--batch';

/** A read error that means "nothing there" (no folder or file yet), not a failed reading. */
const absent = (e) => e?.code === 'ENOENT' || e?.code === 'ENOTDIR';

/**
 * Fix round 3, L1: the one line for the read errors of the last liveBusyIds reading, or null. A failed reading counts
 * nobody as busy, so a task under merge there may be set aside; the line says so (SLOT-FREE-3: a receive holds no slot).
 */
function busyErrorLine() {
  const e = busyCache?.errors ?? [];
  if (!e.length) return null;
  return `BUSY CHECK: could not read ${e.join('; ')}; a task being merged there may be shown as set aside.`;
}

/** SLOT-FREE-2 A4: the margin over a gate run's own budget before its slot counts as hung. */
const RUN_BUDGET_MARGIN_MIN = 15;

/**
 * SLOT-FREE-2 A4 (fix round 1, M1): the budget of ONE gate run that holds a gate slot, in ms, counted from the moment it
 * got the slot (the holder's `started`), so a wait for the merge lock or a gate slot never counts. One `gates` call is
 * one run with one budget for all its lists (gates.mjs --timeout-sec); a run in the main checkout gets baseGate.timeoutSec
 * x 2. So: twice the largest gate budget of the setup (gates, base gate, done check; lib/waitMode.js setupFrom's list,
 * with its 900 s when none is set) plus RUN_BUDGET_MARGIN_MIN. A receive or merge runs its gates one after another, each
 * with a new slot, so each gets a fresh budget. Pure.
 * @param {object|null} c the configuration
 */
function gateBudgetMs(c) {
  const secs = [c?.gates?.timeoutSec, c?.baseGate?.timeoutSec, c?.doneCheck?.timeoutSec, 900]
    .map(Number)
    .filter((v) => Number.isFinite(v) && v > 0);
  return (2 * Math.max(...secs) + RUN_BUDGET_MARGIN_MIN * 60) * 1000;
}

/**
 * SLOT-FREE-2 A4: is this running receive or merge run a hang? Either a gate slot held for one of its ids for longer
 * than gateBudgetMs (measured from the slot, not the run's start), or the whole run past its own hard cap (meta.hardSec,
 * lib/waitMode.js setupFrom: the sum of the lists and the queue wait, where lib/waitRunner.js ends it). Waiting in a line
 * is never a hang. Returns { ageMin, budgetMin, what } or null. Pure.
 * @param {{ startedAt?: string, hardSec?: number }} meta
 * @param {string[]} words the run's id words
 * @param {{ track?: string, started?: string }[]} holders the gate slot holders of this project
 * @param {{ c?: object|null, now?: number }} opt
 */
function runHang(meta, words, holders, { c = null, now = Date.now() } = {}) {
  const gate = gateBudgetMs(c);
  for (const h of holders ?? []) {
    if (!words.includes(h?.track)) continue;
    const age = now - Date.parse(h.started ?? '');
    if (Number.isFinite(age) && age > gate) return { ageMin: Math.round(age / 60_000), budgetMin: Math.round(gate / 60_000), what: 'gate' };
  }
  const hard = Number(meta?.hardSec) * 1000;
  const age = now - Date.parse(meta?.startedAt ?? '');
  if (Number.isFinite(hard) && hard > 0 && Number.isFinite(age) && age > hard)
    return { ageMin: Math.round(age / 60_000), budgetMin: Math.round(hard / 60_000), what: 'run' };
  return null;
}

/**
 * Fix round 1, L1: the task id a run's slot is counted on: the first argument that is a known task id (`known`), so a
 * flag's value (`merge --batch --max 3 A B` gives "3") never takes it. Without `known` (a caller with no queue): the
 * first id word with a letter, so a number-only value is skipped. Null when none.
 * @param {string[]} args
 * @param {Set<string>|null} known
 */
function slotId(args, known = null) {
  const list = Array.isArray(args) ? args.map(String) : [];
  if (known?.size) return list.find((w) => known.has(w)) ?? null;
  return list.find((w) => idWord(w) && /[A-Za-z]/.test(w)) ?? null;
}

/**
 * SLOT-FREE-1 (review fix M1), SLOT-FREE-2: the ids of the tasks with a receive or merge run or a gate RUNNING right
 * now, so they keep their run slot. Read from (each part fails open to "none"): the live receive and merge runs of the
 * wait mode (<dataFolder>/runs, lib/waitMode.js runState running; the id words of their command line), the merge lock
 * (<dataFolder>/.mergeLock, a live token's `task`), and the machine's gate queue (lib/gateQueue.js: the slot holders
 * of this project with a `track`). Reused for BUSY_TTL_MS per data folder.
 * SLOT-FREE-2: what only waits takes no slot: a merge run whose task does not hold the merge lock while another task's
 * live token holds it (it waits for the lock), and a ticket that waits in the gate queue line (no gate runs for it).
 * A4: a receive or merge run that hangs (runHang) is not busy (so the task is set aside and never holds the queue), and
 * the run is listed in hungRuns. A5: a run is counted once, on slotId (the first known task id of its arguments).
 * SLOT-FREE-3 (owner 13.12): only the merge part of the reading keeps a run slot (liveMergeIds); the whole set still
 * says what is live (a receive's run and gate run in the gate queue, under that queue's own slot limit).
 * @param {{ folder?: string, now?: number, fresh?: boolean, known?: Iterable<string>|null,
 *   gate?: { holders?: object[], line?: object[] }|null }} [opt] known: the queue's task ids (slotId); gate: the gate
 *   queue's slot holders and line as read (tests); left out, the machine's gate queue is read
 * @returns {Set<string>}
 */
function liveBusyIds({ folder, now = Date.now(), fresh = false, known = null, gate = null } = {}) {
  let dir = folder;
  const knownSet = known ? new Set(known) : null;
  const key = knownSet ? [...knownSet].sort().join(' ') : '';
  if (!dir) {
    try {
      dir = dataFolder();
    } catch (e) {
      // No data folder: nothing to read. Hotfix 13.12 (review L1): recorded, so the pulse never closes HUNG blocks on it.
      const errors = absent(e) ? [] : [`the data folder (${typeof e?.code === 'string' ? e.code : 'read error'})`];
      busyCache = { dir: null, key, at: now, ids: new Set(), merging: new Set(), errors, hung: [] };
      return busyCache.ids;
    }
  }
  if (!fresh && !gate && busyCache && busyCache.dir === dir && busyCache.key === key && Math.abs(now - busyCache.at) < BUSY_TTL_MS)
    return busyCache.ids;
  const ids = new Set();
  /** SLOT-FREE-3: the part of `ids` that is a merge (a merge run or the merge lock): only these keep a run slot. */
  const merging = new Set();
  const errors = [];
  const hung = [];
  /** Every id word of the receive and merge runs counted (A5: the run holds one slot, on its first id). */
  const runWords = new Set();
  // Round 5 L2: the error code or a fixed word, never e.message (it can carry paths).
  const failed = (what, e) => {
    if (!absent(e)) errors.push(`${what} (${typeof e?.code === 'string' ? e.code : 'read error'})`);
  };
  const fs = require('node:fs');
  const path = require('node:path');
  let c = null;
  try {
    c = cfg();
  } catch (e) {
    c = null; // no config: no gate queue to read, the fallback budget
    failed('the configuration', e); // hotfix 13.12 (review L1): a config that cannot be read is a failed reading
  }
  // A config file that does not parse falls back to the defaults (queueConfig.js configError): also a failed reading.
  if (c?.configError) errors.push('the configuration (parse error)');
  // The merge lock first (SLOT-FREE-2): a merge run of another task waits for it.
  const lockHolders = new Set();
  try {
    const QL = require('../queueLock.js');
    const st = QL.readState(require('../mergeLock.js').lockFile(dir));
    for (const t of st?.tokens ?? []) {
      const o = t.owner;
      // Hotfix 13.12 (P1-8a): a batch merge's token names BATCH_RUN, not a task: the lock is held all the same.
      if (!o || !(idWord(o.task) || o.task === BATCH_RUN)) continue;
      const here = o.hostname === require('node:os').hostname();
      if (!here || QL.tokenAlive(o.pid, o)) lockHolders.add(o.task);
    }
  } catch (e) {
    failed('the merge lock', e);
  }
  // The gate slot holders of this project (a gate RUNS for them); the line only waits (SLOT-FREE-2) and is not read.
  let holders = [];
  if (gate) holders = Array.isArray(gate.holders) ? gate.holders : [];
  else if (c) {
    try {
      const GQ = require('../gateQueue.js');
      const setup = GQ.setupFrom(c);
      const project = c.projectName ?? (c.root ? path.basename(c.root) : null);
      holders = GQ.heldBy(setup.root, setup.slots).filter((h) => !project || !h?.project || h.project === project);
    } catch (e) {
      failed('the gate queue', e);
    }
  }
  holders = holders.filter((h) => idWord(h?.track));
  try {
    const WM = require('../waitMode.js');
    const runs = WM.runsFolder(dir);
    for (const n of fs.readdirSync(runs)) {
      const m = /^((?:receive|merge)-[a-z0-9]+)\.json$/.exec(n);
      if (!m) continue;
      const s = WM.runState(runs, m[1], { now });
      if (s.missing) {
        // Round 5 (security M1): listed but not readable (EBUSY, EPERM, half written). Never fail open: the BUSY CHECK
        // line says so, and the id words the partial text still shows count as busy.
        let text = '';
        try {
          text = fs.readFileSync(path.join(runs, n), 'utf8');
        } catch (e) {
          // Hotfix 13.12 (P1-8c): swept between the listing and the read (ENOENT): the run is gone, no read error.
          if (absent(e)) continue;
          text = ''; // not readable at all: the line alone
        }
        failed(`run ${m[1]}`, { code: 'unreadable' });
        const args = /"args"\s*:\s*\[([^\]]*)/.exec(text)?.[1] ?? '';
        const merge = m[1].startsWith('merge-');
        for (const w of args.match(/"([^"\\]*)"/g) ?? []) {
          if (!idWord(w.slice(1, -1))) continue;
          ids.add(w.slice(1, -1));
          if (merge) merging.add(w.slice(1, -1));
        }
        continue;
      }
      if (!s.running || !['receive', 'merge'].includes(s.meta?.command)) continue;
      const args = Array.isArray(s.meta.args) ? s.meta.args : [];
      const words = args.filter(idWord);
      const batch = s.meta.command === 'merge' && args.includes(BATCH_RUN);
      // A4: a hang (its gate slot past the gate budget, or the run past its hard cap) is not work: listed, no slot.
      const hang = runHang(s.meta, words, holders, { c, now });
      if (hang) {
        // Hotfix 13.12 (review L2): only task ids are named, never a flag value (`--max 3`).
        const named = words.filter((w) => (knownSet ? knownSet.has(w) : /[A-Za-z]/.test(w)));
        hung.push({ run: m[1], command: s.meta.command, ids: named, ageMin: hang.ageMin, budgetMin: hang.budgetMin, what: hang.what });
        if (batch) runWords.add(BATCH_RUN); // its batch lock token is the same hang: no slot
        continue;
      }
      // SLOT-FREE-2: a merge run waits while another task holds the merge lock (its own ids are not holders). Hotfix
      // 13.12 (P1-8a): a batch run holds a batch lock (BATCH_RUN) itself; a solo merge waits behind it.
      const ownLock = words.some((w) => lockHolders.has(w)) || (batch && lockHolders.has(BATCH_RUN));
      const waitsForLock = s.meta.command === 'merge' && lockHolders.size > 0 && !ownLock;
      // A5 (orchestrator addendum 13.12): one process takes at most ONE run slot, counted on its first task id, so a
      // `merge --batch A B C` holds 1 slot, not 3. Its other ids are set aside (they wait in the batch); the lock token
      // and gate slot of the same run (any of its ids) add nothing. Hotfix 13.12 (P1-8a): a batch with no known task id
      // (`merge --batch` picks its own, or its first ids are done) still holds its one slot, as BATCH_RUN.
      for (const w of words) runWords.add(w);
      if (batch) runWords.add(BATCH_RUN);
      const first = slotId(words, knownSet);
      if (!waitsForLock && (first || batch)) {
        ids.add(first ?? BATCH_RUN);
        if (s.meta.command === 'merge') merging.add(first ?? BATCH_RUN);
      }
    }
  } catch (e) {
    failed('the wait-mode runs', e); // no runs folder yet is no error
  }
  // A lock held by a process with no run file (a merge from a terminal) holds its one slot here (a batch: BATCH_RUN).
  for (const t of lockHolders) {
    if (runWords.has(t)) continue;
    ids.add(t);
    merging.add(t);
  }
  // SLOT-FREE-2: only the gate slot holders (a gate runs for them), and not again for a run counted above. SLOT-FREE-3:
  // a gate with no merge run or lock is a receive's (from a terminal): live, but no run slot.
  for (const h of holders) if (!runWords.has(h.track)) ids.add(h.track);
  // A4: a hung run's ids are never busy, whatever else names them (its lock token or gate slot is the same hang).
  for (const h of hung)
    for (const w of h.ids) {
      ids.delete(w);
      merging.delete(w);
    }
  busyCache = { dir, key, at: now, ids, merging, errors, hung };
  return ids;
}

/**
 * SLOT-FREE-3 (owner 13.12, "work that waits never holds a slot"): the ids being merged right now (a merge run that
 * does not wait for the lock, the merge lock's holder; BATCH_RUN for a batch counted on no task), read as liveBusyIds
 * does (same options, same cache). Only these keep a review task's run slot: a receive (its run and its gate) and a
 * running reviewer do not, since the track's agent has delivered and the gate queue's own slot limit brakes the load.
 * @param {Parameters<typeof liveBusyIds>[0]} [opt]
 * @returns {Set<string>}
 */
function liveMergeIds(opt = {}) {
  liveBusyIds(opt);
  return busyCache?.merging ?? new Set();
}

/**
 * SLOT-FREE-2 A4: the receive and merge runs past their budget at the last liveBusyIds reading (read now when `fresh`
 * or when nothing was read): [{ run, command, ids, ageMin, budgetMin }].
 * @param {{ folder?: string, now?: number, fresh?: boolean }} [opt]
 */
function hungRuns(opt = {}) {
  if (opt.fresh || !busyCache) liveBusyIds({ ...opt, fresh: true });
  return busyCache?.hung ?? [];
}

/** SLOT-FREE-2 A4: the note of the block a hung run opens (openHungBlocks); its head finds it again to close it. */
const HUNG_NOTE = 'hung run';
/** The whole note openHungBlocks writes, with the run's name (a wait-mode run file name) as group 1. */
const HUNG_NOTE_RE = /^hung run ((?:receive|merge)-[a-z0-9]+) \((?:receive|merge), \d+ min, budget \d+ min\)$/;

/** Hotfix 13.12 (review L2): the read errors of the last liveBusyIds reading (a copy), for openHungBlocks' `errors`. */
function busyErrors() {
  return [...(busyCache?.errors ?? [])];
}

/**
 * Hotfix 13.12 (review L1): does a task carry an open block openHungBlocks wrote? Then the pulse calls openHungBlocks
 * even with no hung run now, so the block is closed once the run no longer hangs.
 * @param {object} queue
 */
function hasOpenHungBlock(queue) {
  const { openBlockOf } = require('./base.js');
  return (queue?.tasks ?? []).some((o) => {
    const b = openBlockOf(o);
    return b?.code === 'other' && HUNG_NOTE_RE.test(String(b.note ?? ''));
  });
}

/** The line for one hung run: "HUNG <ids>: <command> run <run> has run <n> min, past its budget of <b> min; ...". */
function hungLine(h, { cli = 'ravenseat' } = {}) {
  const who = h.ids.length ? h.ids.join(', ') : '-';
  return (
    `HUNG ${who}: ${h.command} run ${h.run} ` +
    `${h.what === 'gate' ? `has held a gate slot ${h.ageMin} min, past the gate budget` : `has run ${h.ageMin} min, past its budget`} ` +
    `of ${h.budgetMin} min; ` +
    `set aside, takes no run slot. Look: ${cli} ${h.command} --wait ${h.run}`
  );
}

/**
 * SLOT-FREE-2 A4, for the pulse (one queue write when hungRuns is not empty): every task a hung run names that is in
 * review or delivered gets an open block `other` with the note "hung run <run> (<command>, <n> min, budget <b> min)",
 * unless it already has an open block (it is set aside by that one). A block this function opened (the note is exactly
 * "hung run <receive|merge>-<id> (" ...) whose run no longer hangs is closed again, but only when the reading had no
 * error (fix round 1, security L1: a failed reading of the runs folder lists no hang, and must not close every block).
 * Mutates `queue`; returns one HUNG line per hung run (empty when none).
 * @param {object} queue
 * @param {{ now?: number, cli?: string, hung?: object[]|null, errors?: string[]|null }} [opt] hung and errors: the
 *   reading (default: hungRuns read fresh, and that reading's errors)
 * @returns {string[]}
 */
function openHungBlocks(queue, { now = Date.now(), cli = 'ravenseat', hung = null, errors = null } = {}) {
  const list = Array.isArray(hung) ? hung : hungRuns({ now, fresh: true });
  const readErrors = Array.isArray(errors) ? errors : Array.isArray(hung) ? [] : (busyCache?.errors ?? []);
  const M = require('./monitor.js');
  const { openBlockOf } = require('./base.js');
  const byId = new Map(list.flatMap((h) => h.ids.map((id) => [id, h])));
  const hungNames = new Set(list.map((h) => h.run));
  for (const o of queue?.tasks ?? []) {
    const b = openBlockOf(o);
    const h = byId.get(o.id);
    if (!h) {
      const run = b?.code === 'other' ? HUNG_NOTE_RE.exec(String(b.note ?? ''))?.[1] : null;
      if (run && !readErrors.length && !hungNames.has(run)) M.closeBlock(o, { now });
      continue;
    }
    if (b || !reviewHolder(o)) continue;
    M.openBlock(o, 'other', { now, note: `${HUNG_NOTE} ${h.run} (${h.command}, ${h.ageMin} min, budget ${h.budgetMin} min)` });
  }
  return list.map((h) => hungLine(h, { cli }));
}

/** How long one reading of the time-log tail for running reviewers is reused (as BUSY_TTL_MS). */
let reviewRowsCache = null;
/** SLOT-FREE-2: the most of the time log's end read for running reviewers (bytes); a reviewer runs at most 30 min. */
const REVIEW_TAIL_BYTES = 2 * 1024 * 1024;

/**
 * SLOT-FREE-2: the time-log rows of the last RH.REVIEWERS_RUN_MIN (and a margin), for reviewHold.js reviewerRuns. Read
 * from the end of the current log (REVIEW_TAIL_BYTES), reused for BUSY_TTL_MS. Fails open to [] (no reviewer is known to
 * run, so the task is set aside; the slot is taken back by the next reading that sees it).
 * @param {{ now?: number, file?: string }} [opt]
 * @returns {object[]}
 */
function reviewRowsNow({ now = Date.now(), file = null } = {}) {
  let log = file;
  if (!log) {
    try {
      log = require('../queueConfig.js').timeLog();
    } catch {
      return [];
    }
  }
  if (reviewRowsCache && reviewRowsCache.log === log && Math.abs(now - reviewRowsCache.at) < BUSY_TTL_MS) return reviewRowsCache.rows;
  const fs = require('node:fs');
  let text = '';
  let fd;
  try {
    fd = fs.openSync(log, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, REVIEW_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    text = buf.toString('utf8');
  } catch {
    text = ''; // no log yet, or not readable: no reviewer known to run
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const from = now - (RH.REVIEWERS_RUN_MIN + 5) * 60_000;
  const rows = [];
  for (const l of text.split('\n')) {
    if (!l.includes('"agent_id"')) continue;
    try {
      const r = JSON.parse(l);
      const at = Date.parse(r?.time ?? '');
      if (Number.isFinite(at) && at >= from) rows.push(r); // a row with no readable time is left out
    } catch {
      /* a half line at the cut or from a concurrent writer */
    }
  }
  reviewRowsCache = { log, at: now, rows };
  return rows;
}

/**
 * The slots in use now, with the same rules as selectNext: agents (running with no delivery seen, without picked_by;
 * counterAsAgent) toward maxConcurrent and maxDPlus; all that own something (active ones, not records outside the queue)
 * toward maxDb; those that take a run slot (slotHolderIds) and the picked ones toward maxPerDomain; review and delivered
 * ones (reviewHolder) toward maxReview. `reviewLine` is the one line
 * fill and next print when the review column is full, otherwise null.
 * SLOT-FREE-1 (owner 12.12): a review task that waits (reviewHold.js reviewWaitReason: an open owner or base-conflict
 * block, an unanswered owner card; SLOT-FREE-2: also ready, waiting for merge) is set aside: no run or domain slot, only maxReview. `setAside` lists
 * them with the reason, `setAsideLines` is one line each for fill and next. `busy` (option): the ids being merged now;
 * they keep their slot whatever else they wait on. Left out, spaceUse reads them itself (liveMergeIds: the live merge
 * runs, the merge lock), but only when some task would be set aside, so every caller (fill, next, selectNext, state,
 * the board) gets the same answer without passing it.
 * SLOT-FREE-2 (owner 13.12): a review task keeps its slot only while work runs for it (a live round or `busy`);
 * everything else is set aside at once. SLOT-FREE-3 (owner 13.12): a receive (its run and gate) and a running reviewer
 * no longer keep it: the track's agent has delivered, and the gate queue's own slot limit brakes the machine.
 * The conflict check (conflicts.js) and maxReview (reviewFull below) count set-aside tasks as before. A hung receive or
 * merge run (hungRuns) adds one HUNG line to setAsideLines.
 * @param {object} queue
 * @param {{ now?: number, busy?: Set<string>|null }} [opt] busy null: none is busy (no reading)
 * @returns {{ limits: object, agents: number, available: number, dPlus: number, db: number, perDomain: Map<string, number>,
 *   review: number, maxReview: number|null, reviewIds: string[], reviewFull: boolean, reviewLine: string|null,
 *   reviewSlots: number, usedSlots: number, countUnsure: boolean, setAside: { id: string, why: string }[], setAsideLines: string[] }}
 */
function spaceUse(queue, { now = Date.now(), busy } = {}) {
  const tasks = queue.tasks ?? [];
  // PLUGIN-DECIDE-1: the number of tracks a plugin gave stands in for maxConcurrent, here and so everywhere. Not for the
  // review limit (maxReview below), which falls back to the maxConcurrent the user set.
  const own = { ...DEFAULT_LIMITS, ...(queue.limits ?? {}) };
  const g = withSlots(own, queue);
  // Records outside the queue own files (blockers), but take no slot within the limits.
  const owners = tasks.filter((o) => ACTIVE.has(o.status) && !isExternalRow(o));
  const agents = tasks.filter(counterAsAgent);
  // PARK-UNBLOCK-3 item 3: a task held in review (parked) or one that released its files (conflicts.js releasedNow: a
  // park, an idle merged partial) frees its per-domain and DB slot, as it frees its review slot (inReview below).
  const { releasedNow } = require('./conflicts.js');
  const slotOwners = owners.filter((o) => !RH.heldInReview(o, now) && !releasedNow(o, now));
  // A task with an open pull request waits for the team, for days maybe: it takes no review slot.
  const inReview = tasks.filter((o) => reviewHolder(o) && !RH.heldInReview(o) && !isOpen(o)).map((o) => o.id);
  const maxReview = maxReviewFor(own);
  const reviewFull = maxReview != null && inReview.length >= maxReview;
  const takesSlot = g.reviewTakesSlot !== false;
  const asideOpt = { now, queue, resolved: queue.resolved, spinMin: require('../trackSpin.js').spinMinFor(queue) };
  let setAside = takesSlot ? RH.setAsideList(tasks, { ...asideOpt, busy: busy ?? null }) : [];
  // Review fix M1: a task under merge keeps its slot. Read only when something would be set aside; the same reading
  // names the hung runs (SLOT-FREE-2 A4). SLOT-FREE-3 (owner 13.12): a receive (its run and its gate) and a running
  // reviewer no longer keep it: the track's agent has delivered, and the gate queue's own slot limit brakes the machine.
  let busyNote = null;
  let hungNotes = [];
  let reading = busy ?? null;
  if (setAside.length && busy === undefined) {
    // Hotfix 13.12 (P1-8a): a run's slot is counted on its first task id in review, so a done first id of a batch
    // never takes it (the batch would then hold no slot).
    const merging = liveMergeIds({ now, known: tasks.filter(reviewHolder).map((o) => o.id) });
    reading = merging;
    busyNote = busyErrorLine();
    hungNotes = (busyCache?.hung ?? []).map((h) => hungLine(h));
    // Being merged comes first in reviewWaitReason, so this equals setAsideList with busy: merging.
    if (merging.size) setAside = setAside.filter((x) => !merging.has(x.id));
  }
  const asideIds = new Set(setAside.map((x) => x.id));
  // Hotfix 13.12 (P1-8a): a live batch counted on no task (BATCH_RUN) holds its one slot here.
  const batchSlot = takesSlot && reading?.has?.(BATCH_RUN) ? 1 : 0;
  const reviewSlots = takesSlot ? inReview.filter((id) => !asideIds.has(id)).length + batchSlot : 0;
  const usedSlots = agents.length + reviewSlots;
  // The tasks that take a run slot now (fix round 3, external review 3): agents, and review work not set aside.
  const slotHolderIds = [...agents.map((o) => o.id), ...(takesSlot ? inReview.filter((id) => !asideIds.has(id)) : [])];
  // DOMAIN-CAP-REVIEW-1 (FR-248): maxPerDomain is tracks at once in one domain, so it counts the tasks maxConcurrent
  // counts, and the picked ones: a task set aside holds no domain slot. maxDb (db below) still counts every slotOwner.
  // MACH-MANY-3 (owner 28.12): a task that runs or waits on another machine takes no room here, in its domain neither.
  const holders = new Set(slotHolderIds);
  const perDomain = new Map();
  for (const o of slotOwners)
    if (holders.has(o.id) || o.picked_by || o.status === 'picked') perDomain.set(o.domain, (perDomain.get(o.domain) ?? 0) + 1);
  return {
    limits: g,
    agents: agents.length,
    // REVIEW-PILE (owner 11.12, as HMS): a task in review that is being worked on takes its slot until it is merged, so
    // a moving pile in review stops new starts and review is emptied first. limits.reviewTakesSlot false gives the JAM-3
    // split back. A task held in review (park) was set aside on purpose and takes no slot (audit P0-2, 11.12); one that
    // waits is set aside by itself (SLOT-FREE-1, owner 12.12: something that waits must never hold a slot).
    available: g.maxConcurrent - agents.length - reviewSlots,
    reviewSlots,
    // SLOT-COUNT-1: the count used above (agents and merges), and true when what runs could not be read (BUSY CHECK).
    usedSlots,
    countUnsure: busyNote != null,
    slotHolderIds,
    // Fix round 3, M1: the one line when live work is over maxConcurrent (a resume or a receive of a set-aside task when
    // the slots were full). Only said, never a stop.
    overLine:
      usedSlots > g.maxConcurrent ? `Over the slot limit: ${usedSlots} of ${g.maxConcurrent} slots in use (limit maxConcurrent).` : null,
    setAside,
    setAsideLines: [...RH.setAsideLines(setAside), ...hungNotes, ...(busyNote ? [busyNote] : [])],
    dPlus: agents.filter((o) => o.class === 'D+').length,
    db: slotOwners.filter(hasMigr).length,
    perDomain,
    review: inReview.length,
    maxReview,
    reviewIds: inReview,
    reviewFull,
    reviewHeld: RH.reviewHeldList(tasks),
    reviewLine: reviewFull
      ? `REVIEW FULL (${inReview.length} of ${maxReview}): receive or merge first: ${inReview.join(', ') || '-'}`
      : null,
  };
}

/**
 * Does the task go ahead of the run slots, the load ramp and the review WIP limit? A fix task for a red base (added by
 * the base gate or the CI watch) or a task with the label `unblock` (JAM-3: GT-1, the owner's fix for the gate budget,
 * waited all night behind slots held by stopped work). The hard stops (startGuard: the machine is full below
 * minFreeMemoryPct, budget, night, wind-down, drain) still apply, except that a red base's own fix task goes past the
 * budget, the night and the wind-down (fixesRedBase, U2).
 */
function unblocks(o) {
  return o?.added_by === 'base gate' || o?.added_by === 'ci watch' || hasLabel(o, 'unblock');
}

/**
 * U2 (audit P0-4.4): a fix task for a red base (added by the base gate or the CI watch). While the base is red every
 * merge waits on it, so the day budget, the night pause and the wind-down (BASE_FIX_PASSES) do not hold it back; the
 * drain (the owner's word), the usage limit (an agent cannot run then) and the load (the machine) still do. The label
 * `unblock` alone is not enough: it only goes ahead of the slots.
 * V2 (review P1-5): one pass per red base. A fix task the base gate added after an earlier fix task of the same red
 * (`base_fix_follows`: that one merged and the base stayed red, or it was done without a complete check) keeps the
 * normal limits, so a chain A-BASE1, A-BASE2, ... never runs past the budget and the night on its own.
 */
function fixesRedBase(o) {
  return (o?.added_by === 'base gate' || o?.added_by === 'ci watch') && !o?.base_fix_follows;
}

/** The startGuard stops a red base's fix task goes past (fixesRedBase). */
const BASE_FIX_PASSES = Object.freeze(['dailyBudget', 'nightPause', 'windDown']);

/** A fix task (`fixes` names the task it fixes): it still starts when the review column is full, since it empties it. */
function isFixTask(o) {
  return Array.isArray(o?.fixes) && o.fixes.length > 0;
}

// ---- Budget guard -----------------------------------------------------------------------------------------

/**
 * Is today's usage over the daily budget? `limits.dailyBudget` in the queue file is USD API equivalent per local day; not
 * set, null, 0 or negative = off. The usage is measured by the caller (queue.mjs reads the time log via timeCost.js).
 * The usage of agents that are still running is counted only when they stop (hook-time writes the row then), so the guard
 * kicks in a little after the limit has actually been passed: set the limit with a margin.
 * @param {object} queue the queue
 * @param {number|undefined} dailyUsage USD used today
 * @returns {{ active: boolean, stop: boolean, limit?: number, usage?: number, message?: string }}
 */
function budgetGuard(queue, dailyUsage) {
  const limit = Number(queue?.limits?.dailyBudget);
  if (queue?.limits?.dailyBudget == null || !Number.isFinite(limit) || limit <= 0) {
    return { active: false, stop: false };
  }
  const usage = Math.round(Number(dailyUsage ?? 0) * 100) / 100;
  const stop = usage >= limit;
  const counts = `${usage.toFixed(2)} of ${limit.toFixed(2)} USD (API equivalent, local day)`;
  return {
    active: true,
    stop,
    limit,
    usage,
    message: stop
      ? `DAILY BUDGET USED UP: ${counts}. No new tasks are started today. Running tasks finish ` +
        'as usual. The owner can raise the limit (ravenseat limit dailyBudget <usd>) or start one task with start <id> --force.'
      : `Daily budget: ${counts} used.`,
  };
}

// ---- Night guard ---------------------------------------------------------------------------------------

/** "23-06" → { from: 23, to: 6 }. Two digits on each side (00–23), and from and to cannot be equal. Otherwise null. */
function parseNightWindow(s) {
  const m = /^([01]\d|2[0-3])-([01]\d|2[0-3])$/.exec(String(s ?? '').trim());
  if (!m || m[1] === m[2]) return null;
  return { from: Number(m[1]), to: Number(m[2]) };
}

/** The hour (0–23) a point in time has in the time zone `tz` (local time by default, daylight saving time accounted for). */
function hourIn(now, tz = NIGHT_TZ) {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' })
    .format(new Date(now))
    .replace(/\D/g, '');
  return Number(t) % 24;
}

/** Is the point in time inside the night window? A window across midnight ("23-06") applies from 23:00 to 06:00. */
function inNightWindow(window, now = Date.now(), tz = NIGHT_TZ) {
  if (!window) return false;
  const t = hourIn(now, tz);
  return window.from < window.to ? t >= window.from && t < window.to : t >= window.from || t < window.to;
}

const clockTime = (t) => `${String(t).padStart(2, '0')}:00`;

/**
 * Night pause: with `limits.nightRun` = false no new tasks are started inside the night window (local time). Running
 * tasks finish, and delivered tracks are received and merged as usual; only new starts stop. The default (on) gives
 * unchanged behavior. `queue.mjs next` then gives exit 5 and `start` refuses without --force (startGuard).
 * @returns {{ active: boolean, stop: boolean, to?: string, summary?: string, message?: string }}
 */
function nightGuard(queue, now = Date.now(), tz = NIGHT_TZ) {
  const g = { ...DEFAULT_LIMITS, ...(queue?.limits ?? {}) };
  if (g.nightRun !== false) return { active: false, stop: false };
  const v = parseNightWindow(g.nightWindow) ?? parseNightWindow(DEFAULT_LIMITS.nightWindow);
  const stop = inNightWindow(v, now, tz);
  const from = clockTime(v.from);
  const to = clockTime(v.to);
  const summary = `nightPause until ${to}`;
  return {
    active: true,
    stop,
    to,
    summary,
    message: stop
      ? `Night pause until ${to}: nightRun is off, so no new tasks are started between ${from} and ${to} (local time). ` +
        'Running tasks finish, and delivered tracks are received and merged as usual. The owner can turn nightRun on ' +
        '(ravenseat limit nightRun on) or start one task with start <id> --force.'
      : `Night run is off: no new tasks are started between ${from} and ${to} (local time).`,
  };
}

/**
 * Does a guard stop new starts now? The usage limit first (exit 12; `usageLimit` is the record, read from the data
 * folder when not given), then the budget (exit 4), the night (exit 5) and the load (exit 7; requires `load`, the
 * measurement). The wind-down no longer stops (PHONE-PATH-WINDDOWN-1): `cursor` is kept for the callers, which print
 * windDownGuard's message as a note. `force` (owner's word, `start --force`) overrides all of them. Used by `next`,
 * `start`, `fill`, `show` and `state`.
 * @returns {{ code: 4|5|7|12, stop: 'usageLimit'|'dailyBudget'|'nightPause'|'load', summary?: string, message: string } | null}
 */
function startGuard(
  queue,
  dailyUsage,
  { now = Date.now(), force = false, cursor: _cursor = null, load = null, usageLimit, observed = null, baseFix = false } = {},
) {
  if (force) return null;
  // The owner's drain (IN-18) first: it is their explicit word, so it is the reason given when several stops apply.
  const dr = drainGuard(queue);
  if (dr) return dr;
  const ul = usageLimitGuard(now, usageLimit, observed);
  if (ul) return ul;
  // baseFix (U2, audit P0-4.4): the start is a red base's fix task, so the soft stops below (BASE_FIX_PASSES) let it
  // through; the drain, the usage limit and the load still apply.
  if (!baseFix) {
    const b = budgetGuard(queue, dailyUsage);
    if (b.stop) return { code: 4, stop: 'dailyBudget', message: b.message };
    const n = nightGuard(queue, now);
    if (n.stop) return { code: 5, stop: 'nightPause', summary: n.summary, message: n.message };
  }
  // PHONE-PATH-WINDDOWN-1: the wind-down (windDownGuard) is no stop here any more; next, start and fill print its
  // message as a NOTE line and go on. Only the hard context stop (STOP_ORCHESTRATOR in hook-context.mjs) refuses.
  // The machine is full (exit 7). Only with a measurement (`load`); without it the guard is off.
  const lg = loadGuard(queue, load);
  if (lg.stop) return { code: 7, stop: 'load', summary: lg.summary, message: lg.message, wait: lg.wait };
  return null;
}

// ---- Drain (IN-18) ---------------------------------------------------------------------------------------------
//
// `ravenseat pause --drain [--reason "..."]` stores { since, reason } as queue.drain (the queue file, the same store as
// the project pause in queue.projects); `ravenseat resume` (no id) removes it. While it is set, fill, next and start
// start nothing new (exit 15); receive, review, merge, fix rounds and continuations of running tracks go on.
// Friction: draining stops nothing that runs, and it is off until the owner asks for it (a command, not a setting).

/** The exit code while the queue is drained (0-7, 10-14, 16 and 75 are taken). */
const EXIT_DRAIN = 15;

/** The drain record, or null when the queue is not drained. */
function drainOf(queue) {
  const d = queue?.drain;
  return d && typeof d === 'object' && d.since ? d : null;
}

/**
 * The one line that says the queue is drained, or null: "Queue drained since <time> (<reason>); `ravenseat resume` to
 * start new tracks." The time is UTC to the minute; the parentheses are left out without a reason.
 */
function drainLine(queue, cli = 'ravenseat') {
  const d = drainOf(queue);
  if (!d) return null;
  const at = String(d.since).slice(0, 16).replace('T', ' ');
  const why = d.reason ? ` (${d.reason})` : '';
  return `Queue drained since ${at} UTC${why}; \`${cli} resume\` to start new tracks.`;
}

/** The start guard's stop while drained (exit 15), or null. --force passes it in startGuard, as for the project pause. */
function drainGuard(queue, cli = 'ravenseat') {
  const line = drainLine(queue, cli);
  if (!line) return null;
  return {
    code: EXIT_DRAIN,
    stop: 'drain',
    summary: `the queue is drained (${cli} resume)`,
    message: `${line} Nothing new starts (start <id> --force on the owner's word).`,
  };
}

// ---- Merge hold (MERGE-HOLD-1) -----------------------------------------------------------------------------------
//
// `ravenseat pause --merges [--reason "..."]` stores { since, until, reason, by } as queue.merge_hold. While it is set,
// only merges wait (merge, merge --batch, the pulse's auto batch, run --once --auto-merge): the tip a push is being
// proven on stays the tip, so a red proof is fixed on main with no rebase. fill, start, receive, reviews, resume and
// continue go on, and a merge already running finishes (merge --resume and the read-only --plan pass). It ends by itself
// at `until` (MERGE_HOLD_MS after it was set), so a forgotten hold never stops merges for good;
// `ravenseat pause --merges --off` lifts it at once. Exit code while held: EXIT_DRAIN (15), the owner's held step.

/** How long a merge hold lasts before it ends by itself (2 hours). */
const MERGE_HOLD_MS = 2 * 3600_000;

/** The merge hold record while it holds at `now`, or null (none, unreadable, or past its `until`). */
function mergeHoldOf(queue, now = Date.now()) {
  const h = queue?.merge_hold;
  if (!h || typeof h !== 'object' || !h.since) return null;
  const until = Date.parse(h.until ?? '');
  const end = Number.isFinite(until) ? until : Date.parse(h.since) + MERGE_HOLD_MS;
  if (!Number.isFinite(end) || now >= end) return null;
  return { ...h, until: new Date(end).toISOString() };
}

/**
 * The one MERGE HOLD line, or null: "MERGE HOLD: merges wait while the push is tested (<reason>, since <time>);
 * `ravenseat pause --merges --off` lifts it, or it ends by itself at <time> UTC." Times are UTC to the minute.
 */
function mergeHoldLine(queue, cli = 'ravenseat', now = Date.now()) {
  const h = mergeHoldOf(queue, now);
  if (!h) return null;
  const t = (iso) => String(iso).slice(0, 16).replace('T', ' ');
  const why = h.reason ? `${h.reason}, ` : '';
  return (
    `MERGE HOLD: merges wait while the push is tested (${why}since ${t(h.since)} UTC); ` +
    `${cli} pause --merges --off lifts it, or it ends by itself at ${t(h.until)} UTC.`
  );
}

/**
 * The stop for a merge while the hold is on, or null: { code: 15, stop: 'mergeHold', message }. Not a failure: the
 * merge waits for the push proof. --force does not pass it (the owner lifts the hold instead).
 */
function mergeHoldGuard(queue, cli = 'ravenseat', now = Date.now()) {
  const line = mergeHoldLine(queue, cli, now);
  return line ? { code: EXIT_DRAIN, stop: 'mergeHold', message: line } : null;
}

/**
 * The stop while the usage limit pause is on (lib/usageLimit.js), or null. Without a project config, or with
 * usageLimit.pause false in it, it is off.
 * @param {number} [now]
 * @param {object|null} [given] the record; read from the data folder when left out
 * @param {object|null} [observed] with `given`: the status line reading that may lift it (UL.liftedBy)
 */
function usageLimitGuard(now = Date.now(), given, observed = null) {
  // usageLimit.scope (UL-2): "queue" pauses on any saved limit, "account" only on the queue-wide one (UL.effective).
  let scope = 'queue';
  try {
    scope = UL.scopeOf(cfg());
  } catch {
    scope = 'queue'; // no config: the default
  }
  if (given !== undefined) return UL.guard(UL.effective(given, scope, now, observed), now);
  try {
    if (cfg().usageLimit?.pause === false) return null;
    const folder = dataFolder();
    const rec = UL.read(folder);
    return UL.guard(UL.effective(rec, scope, now, UL.observedFor(folder, rec, now)), now);
  } catch {
    return null; // no config: off
  }
}

// ---- Load guard ---------------------------------------------------------------------------------------------------

/**
 * The load limit in effect: `limits.minFreeMemoryPct` in the queue file when it is set there (also "off", which is
 * stored as null), otherwise `loadGuard.minFreeMemoryPct` in queue.config.json. null or 0 = off (default).
 */
function minFreeMemoryFor(queue) {
  if (queue?.limits && Object.hasOwn(queue.limits, 'minFreeMemoryPct'))
    return queue.limits.minFreeMemoryPct;
  try {
    return cfg().loadGuard?.minFreeMemoryPct ?? null;
  } catch {
    return null; // no config: off
  }
}

/**
 * The free memory at which all slots open (lib/loadSlots.js): `limits.allSlotsFreeMemoryPct` in the queue file when it
 * is set there ("off" is stored as null: no ramp, all slots), otherwise loadGuard.allSlotsFreeMemoryPct in
 * queue.config.json, otherwise the default. WHY (finding #40): the owner could see and set the hard limit with
 * `ravenseat limit`, but not this line, which on a machine at about 15 % free memory gave 1 of 3 slots. Friction:
 * none; the default (40, off on macOS) is unchanged, so the queue starts as many tracks as before unless set.
 * Returns undefined when the queue does not set it (then the config and the default apply).
 */
function allSlotsFreeMemoryFor(queue) {
  if (queue?.limits && Object.hasOwn(queue.limits, 'allSlotsFreeMemoryPct')) return queue.limits.allSlotsFreeMemoryPct;
  return undefined;
}

/**
 * The idle floor (IN-14, finding #51): with no track running, the load guard still lets one track start unless free
 * memory is below this percent. `loadGuard.idleFloorFreeMemoryPct` in queue.config.json; null or 0 = no exception (the
 * guard stops at minFreeMemoryPct also with nothing running, as before IN-14).
 * WHY: on an ordinary Windows machine with only the owner's own programs open, free memory sat at 8-9 %, below the
 * default limit of 10 %, and the queue could start nothing at all, though no track of its own used the memory. The
 * guard exists to keep parallel tracks from starving each other's gates; with none running there is nothing to protect
 * but the machine itself. Default 5: about 1.6 GB on a 32 GB machine and 0.8 GB on a 16 GB one, near the least one
 * track's gate run needs without heavy paging; below it the machine is in real trouble and one track would only add
 * red gates from timeouts. Friction: none added; it only lets one track through where the guard stopped everything.
 */
function idleFloorFor() {
  try {
    const v = cfg().loadGuard?.idleFloorFreeMemoryPct;
    return v == null || !Number.isFinite(Number(v)) || Number(v) <= 0 ? null : Number(v);
  } catch {
    return 5; // no config: the default
  }
}

/**
 * Is the machine too full to start another track? When many tracks run at once, gates can go red from timeouts and
 * lack of memory, not from code errors. With a limit set (minFreeMemoryFor: percent free memory, os.freemem /
 * os.totalmem), no new start happens while free memory is below the limit. A measurement that is null (unknown)
 * never stops. Running tracks finish; only new starts wait. `start --force` and `fill --over-load` override.
 * With no track running, one may start down to the idle floor (idleFloorFor, IN-14); `note` then says so.
 * @param {object} queue the queue
 * @param {{ freeMemoryPct: number|null } | null} load the measurement (queue.mjs measureLoad)
 * @returns {{ active: boolean, stop: boolean, reasons?: string[], summary?: string, message?: string, note?: string }}
 */
function loadGuard(queue, load) {
  const raw = minFreeMemoryFor(queue);
  const min = Number(raw);
  const on = raw != null && Number.isFinite(min) && min > 0;
  if (!load || !on) return { active: on, stop: false };
  const free = load.freeMemoryPct == null ? NaN : Number(load.freeMemoryPct);
  if (!(Number.isFinite(free) && free < min)) return { active: true, stop: false };
  const shown = Math.round(free * 10) / 10;
  const floor = idleFloorFor();
  if (floor != null && free >= floor && spaceUse(queue).agents === 0)
    return {
      active: true,
      stop: false,
      note:
        `LOAD: free memory ${shown} % is below the minimum ${min} %, but no track is running, so one may start ` +
        `(it stops below ${floor} %, loadGuard.idleFloorFreeMemoryPct).`,
    };
  const reasons = [`free memory ${shown} % (below ${min} %)`];
  // Finding #17: the message says its number is "now" (free memory at this moment), not the machine's capacity, and
  // who uses the memory (lib/machineAdvice.js memoryNote).
  const MA = require('../machineAdvice.js');
  // FL-10: whose load it is (lib/loadSlots.js loadAttribution), when the total memory is known. Always on since
  // SETTINGS-CUT-B (loadGuard.labelOutside is retired).
  const who = LS.loadAttribution({ running: spaceUse(queue).agents, freeMemoryPct: free, memGb: load.memGb, trackGb: MA.TRACK_GB });
  return {
    active: true,
    stop: true,
    reasons,
    summary: `the machine is full: ${reasons.join(', ')}`,
    // The marking of a ready task that waits only on this guard (finding #40, state() blockers, show).
    wait: `ready, waiting on the load guard (free memory ${shown} %, below the minimum ${min} %: the machine is full)`,
    // Short lines: `show` cuts each line at 110 characters, and the reason must survive that.
    message: [
      `THE MACHINE IS FULL now: ${reasons.join(' and ')}. No new tracks start until the load goes down.`,
      ...MA.nowLines('minFreeMemoryPct', spaceUse(queue).agents).map((l) => `  ${l}`),
      ...(who ? [`  Whose: ${who.text}.`, `  ${who.hint.charAt(0).toUpperCase()}${who.hint.slice(1)}.`] : []),
      '  Running tracks finish, and delivered tracks are received and merged as usual. The owner can change the limit.',
      // IN-14 (#52): the one command that starts a task past the guard AND writes its prompt and agent line.
      '  Or start one task: ravenseat start <id> --force --scratchpad <dir> (writes the prompt and agent line).',
    ].join('\n'),
  };
}

/**
 * The load-aware slot count for the queue (lib/loadSlots.js): maxConcurrent from the queue's limits, the agents that
 * already hold a slot, the hard limit (minFreeMemoryFor) as the bottom of the memory ramp, and the settings from
 * queue.config.json (loadGuard) and QUEUE_LOAD_ADAPTIVE.
 * @param {object} queue
 * @param {{ freeMemoryPct?: number|null, cpuPct?: number|null } | null} load
 */
function loadSlotsFor(queue, load) {
  const use = spaceUse(queue);
  let lg = {};
  try {
    lg = cfg().loadGuard ?? {};
  } catch {
    lg = {}; // no config: the defaults
  }
  // The queue's own all-slots line (`ravenseat limit allSlotsFreeMemoryPct`) wins over the config's.
  const own = allSlotsFreeMemoryFor(queue);
  return LS.loadSlots({
    maxSlots: use.limits.maxConcurrent,
    running: use.agents,
    load,
    hardMinFreeMemoryPct: minFreeMemoryFor(queue),
    settings: LS.settingsFrom(own === undefined ? lg : { ...lg, allSlotsFreeMemoryPct: own }),
  });
}

/**
 * The marking for a ready task (no blockers of its own) that is not started only because of the load (finding #40):
 * "ready, waiting on the load guard (free memory X %, all slots from Y %)", or the hard guard's own wording. null when
 * the load is not what holds it back.
 * @param {object|null} guard startGuard's answer
 * @param {ReturnType<typeof loadSlotsFor>|null} ls the slots now
 * @param {number} canStart how many tasks start now
 */
function loadWaitText(guard, ls, canStart) {
  if (guard?.stop === 'load') return guard.wait ?? null;
  if (guard || !ls?.limited) return null;
  // Every slot the load leaves open is taken: the rest would start with more memory.
  return canStart >= ls.newSlots ? `ready, waiting on the load guard (${ls.detail})` : null;
}

/** Interprets the load limit: integer 1-100 (percent free memory), "off"/0 = null. */
function parseLoadLimit(name, s) {
  if (['off', 'no', 'null', 'none', '0'].includes(s.toLowerCase())) return { val: null };
  if (!/^\d+$/.test(s)) return { error: `${name} must be an integer or "off"` };
  const v = Number(s);
  if (v > 100) return { error: `${name} must be between 1 and 100 (percent) or "off"` };
  return { val: v };
}

// ---- Wind-down guard -----------------------------------------------------------------------------

/** The handover file in the data folder (handover.json: owner rules and notes, lib/queueHandover.js). */
function handoverFile() {
  let folder = 'scripts/.queue';
  try {
    folder = String(cfg().dataFolder || folder);
  } catch {
    // no config: the default folder
  }
  return `${folder.replace(/\\/g, '/').replace(/\/+$/, '')}/handover.json`;
}

/**
 * Is the orchestrator in wind-down? hook-context.mjs sets `windDown` in the orchestrator cursor when the active
 * orchestrator session passes approx. 350k context (contextGuard.js). `stop` here means "in wind-down": since
 * PHONE-PATH-WINDDOWN-1 `next`, `start` and `fill` print the message as a NOTE line and go on (no exit 6); only the hard
 * context stop (STOP_ORCHESTRATOR, hook-context.mjs) refuses. `orchestrator pulse` and the takeover show it too.
 * Applies only as long as the cursor is active (not expired). The normal way out is compaction:
 * hook-after-compact.mjs lifts the wind-down. Also reset when a new session takes the cursor (emergency rotation:
 * `orchestrator pulse --session "<new name>"`, or the hook binds the cursor to another session) and with `orchestrator stop`.
 * contextGuard.windDownK 0 switches it off (windDownOff): a wind-down set earlier no longer refuses; a valid
 * CONTEXT_WIND_DOWN wins over the setting, as in contextGuard.limits.
 * Friction: a note only, no refusal. On by default at 350k.
 * @returns {{ active: boolean, stop: boolean, summary?: string, message?: string }}
 */
function windDownGuard(cursor, now = Date.now(), { off = windDownOff() } = {}) {
  if (off || !cursor?.windDown || !orchestratorStatus(cursor, now).active)
    return { active: false, stop: false };
  const from = cursor.windDown.from ?? '?';
  const context = cursor.windDown.context
    ? ` at approx. ${Math.round(cursor.windDown.context / 1000)}k tokens`
    : '';
  return {
    active: true,
    stop: true,
    summary: 'windDown (compact the session)',
    message:
      `WIND_DOWN: the orchestrator session "${cursor.session ?? '?'}" went into wind-down ${from}${context}. New starts ` +
      'still go on (a note, not a stop), but compact soon: finish receiving, review, fix rounds and merge, save new owner rules and notes with ' +
      `ravenseat handover rule|note (${handoverFile()}) and ask the owner to compact now (the hook message has ` +
      'a ready /compact line); the wind-down is lifted by itself after the compaction. A new session only as ' +
      'a last resort (the session has hung): `ravenseat orchestrator pulse --session "<new name>"` resets the wind-down. ' +
      'Only the hard context stop (STOP_ORCHESTRATOR) refuses.',
  };
}

/** Is the wind-down switched off (contextGuard.windDownK 0, no valid CONTEXT_WIND_DOWN)? Never throws. */
function windDownOff(env = process.env) {
  const n = Number(env.CONTEXT_WIND_DOWN);
  if (Number.isFinite(n) && n > 0) return false;
  try {
    return cfg().contextGuard?.windDownK === 0;
  } catch {
    return false; // no config: the default, on
  }
}

/** The limits that can be set with `queue.mjs limit <name> <val>`. */
const LIMIT_NAME = [
  'maxConcurrent',
  'maxDPlus',
  'maxPerDomain',
  'maxDb',
  'dailyBudget',
  'nightRun',
  'nightWindow',
  'autocompact',
];

/**
 * Limits that `queue.mjs limit` also sets, but that are not slot limits (not in LIMIT_NAME, so
 * the settings panel on the board, queueBoard.SETTINGS, is unchanged). parallelThreshold: the share of maxConcurrent below
 * which fill, receive and pulse write a quick queue diagnosis (queueDiagnose.js); default 0.7, 0 = off. silentMin: the
 * minutes without a sign of life before a running track is SILENT (silentTracks); default 20, 0 = off. noAgentMin: the
 * minutes before a track marked running with no agent is NO AGENT (startedWithoutAgent); default 15, 0 = off. spinMin:
 * the minutes without real work before a busy track is SPINNING (lib/trackSpin.js); default 15, 0 = off.
 */
const LIMIT_EXTRA = [
  'parallelThreshold',
  'minFreeMemoryPct',
  'allSlotsFreeMemoryPct',
  'silentMin',
  'noAgentMin',
  'spinMin',
  'maxReview',
  'reviewTakesSlot',
];

/** The review WIP limit's name (JAM-3, `ravenseat limit maxReview <n>`); parsed by parseLimit, read by maxReviewFor. */
const LIMIT_REVIEW = 'maxReview';

/**
 * Whether a review task that is being worked on takes a run slot (REVIEW-PILE; default on, "off" = the JAM-3 split).
 * SLOT-FREE-1: settable with `ravenseat limit reviewTakesSlot on|off`; in LIMIT_EXTRA, with its row limits.reviewTakesSlot
 * in settings/project.js.
 */
const LIMIT_REVIEW_SLOT = 'reviewTakesSlot';

/** A limit value as text: null = "off", true/false = "on"/"off". reviewTakesSlot not set = "on" (its default). */
function limitText(name, v) {
  if (v == null) return name === LIMIT_REVIEW_SLOT ? 'on' : 'off';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return String(v);
}

/**
 * Interprets a new limit value. max*: integer ≥ 0 (maxConcurrent 0 stops the queue). dailyBudget: number > 0 (USD), or
 * "off" for no limit. nightRun: "on" or "off". nightWindow: "HH-HH" in local time, e.g. 23-06. autocompact:
 * "on"/"auto" or "off"/"manual".
 * With `current` (the limits as they are now) maxDPlus cannot become larger than maxConcurrent. maxDb can:
 * picked tasks count in maxDb, but not in maxConcurrent, so 6 tracks with migrations and 5 agents makes sense.
 * @returns {{ val: number|boolean|string|null } | { error: string }}
 */
function parseLimit(name, raw, current) {
  // The review WIP limit (JAM-3): an integer ≥ 0, or "off" (stored as null: no limit). Not set: maxConcurrent
  // (maxReviewFor). In LIMIT_EXTRA since its settings row limits.maxReview (JAM-3b).
  if (name === LIMIT_REVIEW) {
    const s = String(raw ?? '').trim();
    if (['off', 'none', 'null'].includes(s.toLowerCase())) return { val: null };
    if (!/^\d+$/.test(s)) return { error: `${name} must be an integer ≥ 0 or "off"` };
    return { val: Number(s) };
  }
  if (!LIMIT_NAME.includes(name) && !LIMIT_EXTRA.includes(name))
    return { error: `unknown limit ${name} (${[...LIMIT_NAME, ...LIMIT_EXTRA].join(', ')})` };
  if (name === LIMIT_REVIEW_SLOT) {
    const x = String(raw ?? '').trim().toLowerCase();
    if (['on', 'yes', 'true'].includes(x)) return { val: true };
    if (['off', 'no', 'false'].includes(x)) return { val: false };
    return { error: `${name} must be "on" (review work being merged or in a fix round holds a run slot) or "off"` };
  }
  // Interpreted in queueDiagnose (loaded here, not at the top, because queueDiagnose itself uses this file).
  if (name === 'parallelThreshold') return require('../queueDiagnose.js').parseThreshold(raw);
  const s = String(raw ?? '').trim();
  if (name === 'minFreeMemoryPct' || name === 'allSlotsFreeMemoryPct') return parseLoadLimit(name, s);
  if (name === 'dailyBudget') {
    if (['off', 'none', 'null'].includes(s.toLowerCase())) return { val: null };
    const v = Number(s.replace(',', '.'));
    if (!s || !Number.isFinite(v) || v <= 0)
      return { error: 'dailyBudget must be a number > 0 (USD) or "off"' };
    return { val: Math.round(v * 100) / 100 };
  }
  if (name === 'nightRun') {
    const x = s.toLowerCase();
    if (['on', 'yes'].includes(x)) return { val: true };
    if (['off', 'no'].includes(x)) return { val: false };
    return { error: 'nightRun must be "on" or "off"' };
  }
  if (name === 'autocompact') {
    const x = s.toLowerCase();
    if (['on', 'yes', 'auto'].includes(x)) return { val: true };
    if (['off', 'no', 'manual'].includes(x)) return { val: false };
    return { error: 'autocompact must be "on" (auto) or "off" (manual)' };
  }
  if (name === 'nightWindow') {
    const v = parseNightWindow(s);
    if (!v)
      return {
        error: 'nightWindow must have the form HH-HH in local time (two digits, 00–23), e.g. 23-06, and from and to cannot be equal',
      };
    return { val: `${String(v.from).padStart(2, '0')}-${String(v.to).padStart(2, '0')}` };
  }
  if (!/^\d+$/.test(s)) return { error: `${name} must be an integer ≥ 0` };
  const v = Number(s);
  if (name === 'maxDPlus' && current) {
    const max = Number(current.maxConcurrent);
    if (Number.isFinite(max) && v > max)
      return { error: `${name} cannot be larger than maxConcurrent (${max})` };
  }
  return { val: v };
}

module.exports = {
  EXIT_DRAIN,
  drainOf,
  drainLine,
  drainGuard,
  MERGE_HOLD_MS,
  mergeHoldOf,
  mergeHoldLine,
  mergeHoldGuard,
  spaceUse,
  liveBusyIds,
  liveMergeIds,
  busyErrorLine,
  gateBudgetMs,
  runHang,
  slotId,
  hungRuns,
  busyErrors,
  hasOpenHungBlock,
  hungLine,
  openHungBlocks,
  HUNG_NOTE,
  reviewRowsNow,
  maxReviewFor,
  unblocks,
  fixesRedBase,
  BASE_FIX_PASSES,
  isFixTask,
  LIMIT_REVIEW,
  LIMIT_REVIEW_SLOT,
  budgetGuard,
  parseNightWindow,
  inNightWindow,
  nightGuard,
  startGuard,
  minFreeMemoryFor,
  idleFloorFor,
  allSlotsFreeMemoryFor,
  loadGuard,
  loadSlotsFor,
  loadWaitText,
  windDownGuard,
  usageLimitGuard,
  LIMIT_NAME,
  LIMIT_EXTRA,
  limitText,
  parseLimit,
};
