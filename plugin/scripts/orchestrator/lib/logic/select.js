// =============================================================
// logic/select.js: selecting the next tasks, the taken migration blocks, and the queue state.
//
// selectNext (ranked order within the limits, checked against each other), the migration blocks (assignMigrBlock,
// migrTens, blockInterval, takenBlocks, assignStartBlock, parseMoveBlock, moveBlockInText) and state (what can start
// now and why not, for show, the board and the loops). clientWait: a task for another client never takes an agent slot.
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/pick.js, agents.js, monitor.js.
// Tested in lib/__tests__/queueMigrBlock.test.ts, queueFocus.test.ts, loadSlots.test.ts and queueExternal.test.ts
// (through queueLogic.js).
// =============================================================

const { cfg, estimate, hasMigr, isBatched, inBatchQueue, holdOf } = require('./base.js');
const { projectFor, hasMachine } = require('./projects.js');
const { conflict, blockers, softLockOverlaps, softLockParts } = require('./conflicts.js');
const { blockersWithPause, parkedNow, rankingContext, ranking, compareRanking } = require('./ranking.js');
const RH = require('./reviewHold.js');
const { migrBlockText, questionHidden } = require('./questions.js');
const { uncommittedCollision } = require('./commits.js');
const { spaceUse, startGuard, loadSlotsFor, loadWaitText, unblocks, isFixTask, fixesRedBase, BASE_FIX_PASSES } = require('./guards.js');
const { focusStatus } = require('./focus.js');
const { clientOf } = require('../taskFields.js');
const { inOrder, decidesOrder } = require('../pluginDecide.js');
const CL = require('../clients/index.js');

/**
 * Why a task for another client does not start here, or null when the orchestrator starts it as one of its agents
 * (CX-0a, owner 06.12: a Claude orchestrator only starts the default client's tasks; another client runs a track by hand
 * through pick and deliver, with the command `pick` prints). An unknown client is named as such (fail closed: add and
 * edit refuse one, but a hand-edited queue file can still hold it). Whether a client starts as an agent of the host is
 * the worker's explicit execution facts (lib/clients/index.js runsAsAgent, B1), never its place in the registry, checked
 * against the running host: CL.currentHost() (HN-1: RAVENSEAT_HOST, else the host the takeover recorded, else the default).
 * Friction: such a task never starts by itself and holds no agent slot. No setting turns this off: the author gave the
 * task to that client, and an agent of the orchestrator would run it in the wrong client.
 * A host that cannot host (a wrong RAVENSEAT_HOST, a hand-edited cursor) stops every task, so that is the reason given.
 * @returns {string|null}
 */
function clientWait(o, host = CL.currentHost(), config = undefined) {
  const id = clientOf(o, { cfg: config, hostId: host });
  if (CL.runsAsAgent(id, host)) return null;
  if (id != null && !CL.clientIds().includes(id)) return `unknown client "${id}": never started (fix it with ravenseat edit ${o.id})`;
  try {
    CL.host(host || CL.currentHost());
  } catch (e) {
    return `no task starts: ${e.message} The host comes from ${CL.HOST_ENV}, else from "host" in orchestrator.json. To change it, clear the variable or run "ravenseat orchestrator stop", which removes a recorded host.`;
  }
  return `waiting for ${id ?? (host || CL.currentHost())}: not started as an agent here; the owner picks and runs it by hand (ravenseat pick ${o.id} --by "<who>" prints the command)`;
}

/** The blocker line of a held task (PULSE-HOLD-2): the owner's reason and the two ways to clear it. */
function heldText(id, hold) {
  return `HELD by the owner: ${hold.reason} (clear: ravenseat pulse-check --unhold ${id} or ravenseat edit ${id} --unhold)`;
}

/**
 * What keeps a waiting task out of every round whatever the limits say: the owner's hold, else the wait for another
 * client. The two checks selectNext makes, in the words `state` uses. null when neither does.
 */
function neverStarts(o) {
  const hold = holdOf(o);
  if (hold) return heldText(o.id, hold);
  const host = CL.currentHost();
  const config = cfg();
  return require('../clientLaunch.js').fillWait(o, config, (x) => clientWait(x, host, config), { hostId: host });
}

/**
 * Selects tasks that can be started now, in ranked order, within the limits.
 * The candidates are also checked against each other: two chosen tasks cannot own the same thing.
 * Projects with `pause` are skipped, and the project's `priority_bonus` is added to the task's priority.
 * A picked task (person/session) owns its files and counts toward maxDb and maxPerDomain (it is tested and merged
 * like a track), but not toward maxConcurrent/maxDPlus, which apply to the queue's agents. A review task that is set aside
 * takes no slot in maxConcurrent or maxPerDomain (guards.js spaceUse).
 * `uncommitted`: the paths `git status` shows in the main tree. A task that owns one of them is skipped (another
 * session is working in the file); `uncommittedSkipped` says which and why.
 * `skip`: ids that must not be chosen now (the tasks waiting on an intake triage verdict, lib/queueTriage.js); the
 * next ones in the order take their slots, so the parallelism is kept.
 */
function selectNext(queue, now = Date.now(), { uncommitted = [], load = null, skip = null, host = null, config = null } = {}) {
  // The unblock lane (guards.js unblocks): the fix task for a red base (added by the base gate or the CI watch) and a task
  // with the label `unblock` are the way out of a stop, so waiting for a free slot could wait for ever. They go ahead of
  // the slot count, the load-aware slots and the review WIP limit. The hard stops (the machine is full, budget,
  // wind-down) still apply in startGuard; the free-disk floor applies here (diskFull below).
  const tasks = queue.tasks ?? [];
  const register = queue.projects ?? {};
  const use = spaceUse(queue);
  const g = use.limits;
  let { available, dPlus, db } = use;
  // Load-aware slots (lib/loadSlots.js): with a measurement, fewer slots open under load. Without one (most callers),
  // exactly maxConcurrent as before.
  const slots = load ? loadSlotsFor(queue, load) : null;
  if (slots) available = Math.min(available, slots.newSlots);
  // AUD-B1-3 (3): the free-disk floor holds every start, fix and unblock tasks too (startGuard checks memory only, so
  // the slot bypass below would let them through on a full disk).
  const diskFull = slots?.by === 'disk';
  const perDomain = use.perDomain;

  // Common ranking (parked, paused and outside focus are out; then focusStep, score, id). Without focus and
  // without parked this is exactly the old filter (pause) and the old sorting (score, id).
  const k = rankingContext(queue, now);
  // BOARD-TIMELINE-SLIM-1: hoist currentHost() and config out of the per-task filter (avoids 650k+ orchestrator.json reads in Timeline).
  const resolvedHost = host ?? CL.currentHost();
  const clientLaunch = require('../clientLaunch.js');
  const resolvedConfig = config ?? cfg();
  const waitForClient = (o) => clientWait(o, resolvedHost, resolvedConfig);
  const candidates = tasks
    .filter(
      (o) =>
        o.status === 'waiting' &&
        !skip?.has?.(o.id) &&
        // PULSE-HOLD-2: a task the owner holds (pulse-check --hold) never starts; the next task gets the slot.
        !holdOf(o) &&
        // A task for another client never takes an agent slot (clientWait); the next task gets the slot.
        clientLaunch.fillWait(o, resolvedConfig, waitForClient, { hostId: resolvedHost }) == null && // CLIENT-LAUNCH-1: a launchable client task takes a fill slot; clientWait itself is unchanged
        blockers(o, tasks, queue.resolved).length === 0 &&
        !uncommittedCollision(o, uncommitted),
    )
    .map((o) => ({ o, r: ranking(o, queue, k) }))
    .filter((x) => !x.r.out)
    .sort(inOrder(queue, compareRanking)) // PLUGIN-DECIDE-1: a plugin's stored order first; every check below still holds
    .map(({ o, r }) => ({ o, s: r.score, r }));

  const selected = [];
  // LOCK-SOFT-1: a task with a soft-locked file (also owned by an active or an already selected task) may start, but a
  // startable task without one goes first: the soft ones are tried after the rest, in their ranking order.
  const deferred = [];
  const take = (c, softOk) => {
    const { o, s, r } = c;
    if (diskFull) return;
    // The review column is full (maxReview, JAM-3): nothing new starts but fix and unblock tasks, which empty it.
    if (use.reviewFull && !unblocks(o) && !isFixTask(o)) return;
    // A fix task empties review, which now holds its slots (reviewTakesSlot): it may not wait on those slots itself.
    // MACH-COUNT-1: a task for another machine runs no agent here, so it needs and takes no slot (maxConcurrent, maxDPlus,
    // the memory slots, and since MACH-MANY-3 maxPerDomain). Every other check holds for it too.
    const elsewhere = hasMachine(o);
    if (!elsewhere && available <= 0 && !unblocks(o) && !isFixTask(o)) return;
    if (!elsewhere && o.class === 'D+' && dPlus >= g.maxDPlus) return;
    if (hasMigr(o) && db >= g.maxDb) return;
    if (!elsewhere && (perDomain.get(o.domain) ?? 0) >= g.maxPerDomain) return;
    // conflict is symmetric (conflicts.js conflictPart: file, shared_patch, db, patch, hotspot and reads both ways), so
    // one call per pair (audit 11.12). sameRound: the chosen task still has the status waiting, but its reads count.
    if (selected.some((v) => conflict(o, v.o, { sameRound: true }))) return;
    if (!softOk && (softLockOverlaps(o, tasks).length || selected.some((v) => softLockParts(o, v.o).length))) {
      deferred.push(c);
      return;
    }
    selected.push({ o, s, r });
    if (!elsewhere) available -= 1;
    if (!elsewhere && o.class === 'D+') dPlus += 1;
    if (hasMigr(o)) db += 1;
    if (!elsewhere) perDomain.set(o.domain, (perDomain.get(o.domain) ?? 0) + 1);
  };
  for (const c of candidates) take(c, false);
  // PLUGIN-DECIDE-1: while a plugin decides the order, no two tasks that change the same file run together, soft lock or not. A fix
  // or unblock task still does: it is the way out of a stop.
  const hard = deferred.length > 0 && decidesOrder(queue);
  for (const c of deferred) if (!hard || unblocks(c.o) || isFixTask(c.o)) take(c, true);
  return selected.map(({ o, s, r }) => ({
    id: o.id,
    score: s,
    estimate: estimate(o),
    class: o.class,
    domain: o.domain,
    project: projectFor(o, register),
    // Only when the focus applies (otherwise the same row as before): the stage (0-based, null = rest with `fill`) and pulled along.
    ...(k.applies ? { step: r.step, dragged_by: r.dragged_by } : {}),
  }));
}

/**
 * Assigns the next free migration block. A task with `migr_tens` > 0 gets that many blocks of `size` numbers
 * (config().migrations.blockSize, default 10), and the block starts on a whole multiple of the size.
 * Blocks in `taken` (takenBlocks: a migration file, the block of a task that is not finished, or a block named in an
 * active prompt file, e.g. after a move by hand) are skipped, and `skipped` lists them. Without `taken` the answer is
 * the same as before.
 * Returns { from, to, nextAvailable, skipped? }.
 */
function assignMigrBlock(nextAvailable, tens, size = 10, taken = []) {
  if (!tens || tens <= 0) return { from: null, to: null, nextAvailable };
  const s = Number(size) > 0 ? Math.floor(Number(size)) : 10;
  let from = Math.ceil(nextAvailable / s) * s;
  const skipped = [];
  for (;;) {
    const to = from + tens * s - 1;
    const hit = taken.filter((t) => t.from <= to && t.to >= from);
    if (!hit.length) return { from, to, nextAvailable: to + 1, ...(taken.length ? { skipped } : {}) };
    skipped.push(...hit);
    from = Math.ceil((Math.max(...hit.map((t) => t.to)) + 1) / s) * s;
  }
}

/**
 * How many migration blocks the task should have: `migr_tens`, but 0 when the project has no migration flow
 * (config().migrations.folder is null). Then no task gets a block, and nothing is blocked by migrations.
 */
function migrTens(o, migrations = cfg().migrations) {
  if (!migrations?.folder) return 0;
  const t = Number(o?.migr_tens ?? 0);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

// ---- Taken migration blocks ----------------------------------------------------------------------------------
// `fill` could hand out a block that a running track already had: the orchestrator moved the block by hand in the
// prompt file, but the queue (migr_block) and next_migr did not know, so the next fill got the same block. Free now
// means: not a migration file in migrations.folder, not the block of a task that is not finished, and not named in an
// active prompt file in the scratchpad.

/** Statuses in which a task no longer holds its block. */
const MIGR_FREE_STATUS = new Set(['done', 'cancelled']);

/** A block in text: "3450–3459" or "3450-3459" (en dash or hyphen, spaces allowed). The end can be short ("3450–59"). */
const BLOCK_PATTERN = /(?<!\d)(\d+)\s*[–-]\s*(\d+)(?!\d)/;

/**
 * "3450–3459" (en dash or hyphen, possibly with text around it) → { from: 3450, to: 3459 }, otherwise null. A short
 * end number ("2340–49") is filled in from the start.
 */
function blockInterval(text) {
  const m = BLOCK_PATTERN.exec(String(text ?? ''));
  if (!m) return null;
  const from = Number(m[1]);
  let to = Number(m[2]);
  if (to < from) {
    const s = String(from);
    to = Number(s.slice(0, Math.max(0, s.length - m[2].length)) + m[2]);
  }
  return to >= from ? { from, to } : null;
}

/**
 * All blocks named in a text (a prompt file), as intervals. Only lines that say "migration block" count, so line
 * ranges and dates elsewhere in the mission are never read as a block.
 */
function blocksInText(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!/migration block/i.test(line)) continue;
    for (const m of line.matchAll(new RegExp(BLOCK_PATTERN.source, 'g'))) {
      const b = blockInterval(m[0]);
      if (b) out.push(b);
    }
  }
  return out;
}

/** The last part of a path (/ or \). */
const fileName = (p) =>
  String(p ?? '')
    .split(/[\\/]/)
    .pop();

/** The task id a prompt file belongs to: "prompt-A-4.md" and "prompt-A-4-r2.md" → "A-4". */
function promptTask(name, tasks = []) {
  const m = /^prompt-(.+)\.md$/.exec(fileName(name));
  if (!m) return null;
  const ids = new Set(tasks.map((o) => o.id));
  if (ids.has(m[1])) return m[1];
  const without = m[1].replace(/-r\d+$/, '');
  return ids.has(without) ? without : m[1];
}

/**
 * The blocks that are taken, as { from, to, source }. `fileNrs`: the numbers of the migration files in the main tree
 * (the first group in migrations.filePattern). `prompts`: [{ name, text }] from the scratchpad; a prompt file counts
 * when its task is not done or cancelled (an unknown id counts too: rather one block too many than a collision).
 * `except`: the task itself (for move and start).
 */
function takenBlocks({ tasks = [], fileNrs = [], prompts = [], except = null } = {}) {
  const taken = [];
  for (const n of fileNrs) {
    const v = Number(n);
    if (Number.isFinite(v) && v > 0) taken.push({ from: v, to: v, source: 'migration file' });
  }
  for (const o of tasks) {
    if (o.id === except || MIGR_FREE_STATUS.has(o.status)) continue;
    const b = blockInterval(o.migr_block);
    if (b) taken.push({ ...b, source: `task ${o.id}` });
  }
  const status = new Map(tasks.map((o) => [o.id, o.status]));
  for (const p of prompts) {
    const id = promptTask(p.name, tasks);
    if (!id || id === except || MIGR_FREE_STATUS.has(status.get(id))) continue;
    for (const b of blocksInText(p.text)) taken.push({ ...b, source: fileName(p.name) });
  }
  return taken;
}

/**
 * Assigns the block for a start (common for `start`, `fill` and `pick`): the next free one from `queue.next_migr`
 * past `taken`, and moves `next_migr` past it (never backward). The new block is added to `taken`, so several starts in
 * the same call get different blocks.
 * @returns {{ block: string|null, skipped: object[] }}
 */
function assignStartBlock(queue, o, taken = [], migrations = cfg().migrations) {
  const b = assignMigrBlock(
    Number(queue.next_migr),
    migrTens(o, migrations),
    migrations?.blockSize,
    taken,
  );
  if (b.from == null) return { block: null, skipped: [] };
  queue.next_migr = Math.max(Number(queue.next_migr) || 0, b.nextAvailable);
  taken.push({ from: b.from, to: b.to, source: `task ${o.id}` });
  return { block: migrBlockText(b), skipped: b.skipped ?? [] };
}

/**
 * `queue.mjs migr move <id> <block>`: "3470" or "3470-3479" → { from, to }. With only the start given the block gets
 * as many blocks of `size` as the task has (`tens`, at least 1). Error: { error }.
 */
function parseMoveBlock(text, tens = 1, size = 10) {
  const s = String(text ?? '').trim();
  const z = Number(size) > 0 ? Math.floor(Number(size)) : 10;
  const m = /^(\d+)(?:\s*[–-]\s*(\d+))?$/.exec(s);
  if (!m) return { error: `invalid block "${s}" (e.g. 3470 or 3470-3479)` };
  const from = Number(m[1]);
  const b =
    m[2] != null ? blockInterval(s) : { from, to: from + Math.max(1, Number(tens) || 1) * z - 1 };
  if (!b || b.from % z !== 0 || (b.to + 1) % z !== 0)
    return {
      error: `the block ${b ? `${b.from}–${b.to}` : s} must cover whole blocks of ${z} (start on a multiple of ${z}, end just before one)`,
    };
  return b;
}

/**
 * Swaps the block in a prompt file: the "Migration block:" line and every mention of the old block (en dash or
 * hyphen, any spacing). The old block is both the queue's and the one the file itself names (an earlier move by hand
 * only stands in the file). No String.replace with a replacement string ("$'" duplicates text): callbacks only.
 */
function moveBlockInText(text, old, fresh) {
  const freshText = migrBlockText(fresh);
  let t = String(text ?? '');
  const inFile = blockInterval((/^Migration block:.*$/m.exec(t) ?? [''])[0]);
  t = t.replace(/^Migration block:.*$/m, () => `Migration block: ${freshText}`);
  const olds = [old, inFile].filter((g) => g && !(g.from === fresh.from && g.to === fresh.to));
  if (!olds.length) return t;
  return t.replace(new RegExp(BLOCK_PATTERN.source, 'g'), (hit) => {
    const b = blockInterval(hit);
    return b && olds.some((g) => g.from === b.from && g.to === b.to) ? freshText : hit;
  });
}

/**
 * U2 (audit P0-4.4): `guard` (startGuard's answer) stops new starts with a soft stop (BASE_FIX_PASSES: budget, night,
 * wind-down), but a red base's fix task is ready: it may start anyway, since every merge waits on it. Its startable
 * entries (selectNext's, only the fix tasks) and the one line that says so; null when the guard is not soft, a hard
 * stop (drain, usage limit, load) applies too, or no such fix task is ready.
 * @returns {{ ids: Set<string>, startable: object[], line: string } | null}
 */
function baseFixPass(queue, dailyUsage, guard, { now = Date.now(), cursor = null, load = null, uncommitted = [], skip } = {}) {
  if (!guard || !BASE_FIX_PASSES.includes(guard.stop)) return null;
  if (!(queue?.tasks ?? []).some((o) => o.status === 'waiting' && fixesRedBase(o))) return null;
  if (startGuard(queue, dailyUsage, { now, cursor, load, baseFix: true })) return null;
  // V2 (review P1-5): only the fix tasks are candidates, so a normal task that will not start under the stop never takes
  // the domain, D+ or db limit from the fix task or pushes it out with a conflict (it was filtered after selectNext).
  const others = (queue.tasks ?? []).filter((o) => o.status === 'waiting' && !fixesRedBase(o)).map((o) => o.id);
  const onlyFixes = new Set([...(skip ?? []), ...others]);
  const startable = selectNext(queue, now, { uncommitted, load, skip: onlyFixes });
  if (!startable.length) return null;
  const ids = new Set(startable.map((v) => v.id));
  return {
    ids,
    startable,
    line: `${guard.stop} stops new starts, but the red base's fix task ${[...ids].join(', ')} starts anyway (every merge waits on it).`,
  };
}

/**
 * Is the queue out of work? Empty = nothing running and nothing can be started. Also returns what is blocked.
 * With `dailyUsage` (USD today, from timeCost.js) and a daily budget that is used up, nothing can
 * be started (stop: 'dailyBudget'), so the loop stops when the running ones are done.
 * `uncommitted`: as in selectNext; a task that is only stopped by an uncommitted file gets that as its blocker.
 * Night pause: with nightRun off and `now` inside the night window, nothing can be started either
 * (stop: 'nightPause', night: the message), the same way as the budget guard.
 */
function state(
  queue,
  dailyUsage,
  { uncommitted = [], now = Date.now(), cursor = null, load = null } = {},
) {
  const tasks = queue.tasks ?? [];
  // Active = what the orchestrator waits on (running or to be merged). A picked task does not keep the loop going:
  // the person or session that picked it delivers (review) or merges it itself.
  const activeOnes = tasks.filter((o) => o.status === 'running' || o.status === 'review');
  const picked = tasks.filter((o) => o.status === 'picked');
  // The batch queue is counted separately (it waits to be packed, not to be started).
  const waiting = tasks.filter((o) => o.status === 'waiting' && !isBatched(o));
  const batched = tasks.filter(inBatchQueue);
  const guard = startGuard(queue, dailyUsage, { now, cursor, load });
  // U2 (audit P0-4.4): a soft stop still lets a red base's fix task start (baseFixPass).
  const pass = guard ? baseFixPass(queue, dailyUsage, guard, { now, cursor, load, uncommitted }) : null;
  const canStart = pass ? pass.startable : guard ? [] : selectNext(queue, now, { uncommitted, load });
  const canStartIds = new Set(canStart.map((k) => k.id));
  // Load-aware slots: why fewer slots are open (only when a measurement was given and the adaptive rule applies).
  const ls = load && !guard ? loadSlotsFor(queue, load) : null;
  // A ready task held back only by the load says so (finding #40: show --full gave no reason at the waiting task).
  const loadWait = loadWaitText(guard, ls, canStart.length);
  const guardBlocker = guard?.stop === 'dailyBudget' ? 'the daily budget is used up' : (loadWait ?? guard?.summary);
  // The review WIP limit (JAM-3): the reason for a ready task that is not a fix or unblock task.
  const reviewLine = spaceUse(queue).reviewLine;
  const rk = rankingContext(queue, now);
  const host = CL.currentHost();
  const clientLaunch = require('../clientLaunch.js');
  const config = cfg();
  const waitForClient = (o) => clientWait(o, host, config);
  const blocked = waiting
    .filter((o) => !canStartIds.has(o.id))
    .map((o) => {
      const h = blockersWithPause(o, queue, rk);
      // PULSE-HOLD-2: the owner's hold comes first, since nothing else starts the task while it is held.
      const hold = holdOf(o);
      if (hold) h.unshift(heldText(o.id, hold));
      const u = h.length ? null : uncommittedCollision(o, uncommitted);
      if (u) h.push(`file ${u.path} is uncommitted in the main tree`);
      // A task for another client (CX-0a): its own reason, before a start guard's, since no guard would start it.
      const cw = h.length ? null : clientLaunch.fillWait(o, config, waitForClient, { hostId: host });
      if (cw) h.push(cw);
      const own = guard
        ? guardBlocker
        : reviewLine && !unblocks(o) && !isFixTask(o)
          ? reviewLine
          : loadWait;
      return {
        id: o.id,
        blockers: own && !h.length ? [own] : h,
      };
    });
  const parked = waiting.filter((o) => parkedNow(o, now)).length;
  const heldList = RH.reviewHeldList(tasks, now);
  // The owner question that unlocks the most tasks first. A checkpoint whose stage is not done (PG-4) is not asked yet.
  const question = new Map();
  const resolvedSet = new Set(queue.resolved ?? []);
  for (const o of waiting) {
    for (const sp of o.waiting_on ?? []) {
      if (!resolvedSet.has(sp) && !questionHidden(queue, sp))
        question.set(sp, (question.get(sp) ?? 0) + 1);
    }
  }
  return {
    activeOnes: activeOnes.length,
    picked: picked.length,
    waiting: waiting.length,
    // Every proposal waits on the owner, also one in the batch queue (which is then in `batched` too).
    proposed: tasks.filter((o) => o.status === 'proposed').length,
    batched: batched.length,
    qa: tasks.filter((o) => o.status === 'done' && o.qa_status === 'waiting').length,
    external: tasks.filter((o) => o.status === 'external').length,
    canStart: canStart.length,
    empty: activeOnes.length === 0 && canStart.length === 0,
    ...(guard?.stop === 'dailyBudget' ? { stop: 'dailyBudget', budget: guard.message } : {}),
    ...(guard?.stop === 'nightPause' ? { stop: 'nightPause', night: guard.message } : {}),
    ...(guard?.stop === 'windDown' ? { stop: 'windDown', windDown: guard.message } : {}),
    ...(guard?.stop === 'load' ? { stop: 'load', load: guard.message } : {}),
    // Only when the review column is full (otherwise the same answer as before).
    ...(reviewLine ? { reviewFull: reviewLine } : {}),
    ...(heldList.length ? { reviewHeld: heldList } : {}),
    // The effective slot count from the load (lib/loadSlots.js), e.g. "2 of 5 slots: free memory 18 % (...)".
    ...(ls?.active
      ? {
          loadSlots: {
            slots: ls.slots,
            max: ls.max,
            newSlots: ls.newSlots,
            limited: ls.limited,
            by: ls.by,
            text: ls.text,
          },
        }
      : {}),
    blocked,
    ownerQuestion: [...question.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([sp, n]) => ({ sp, tasks: n })),
    // Only when something is parked or a focus is set (otherwise the same answer as before).
    ...(parked ? { parked } : {}),
    ...(queue.focus
      ? {
          focus: focusStatus(queue, {
            now,
            canStart: canStart.map((x) => x.id),
            context: rk,
          }),
        }
      : {}),
  };
}

/**
 * AUD-B1-3 (7h): the task ids `fill --ids` names, from each value split on commas, trimmed and without repeats (`--ids
 * A,A` started A twice), in the order given.
 * @param {string[]} values
 */
function fillIds(values) {
  return [...new Set((values ?? []).flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean))];
}

module.exports = {
  fillIds,
  selectNext,
  assignMigrBlock,
  migrTens,
  MIGR_FREE_STATUS,
  blockInterval,
  blocksInText,
  promptTask,
  takenBlocks,
  assignStartBlock,
  parseMoveBlock,
  moveBlockInText,
  state,
  clientWait,
  neverStarts,
  baseFixPass,
};
