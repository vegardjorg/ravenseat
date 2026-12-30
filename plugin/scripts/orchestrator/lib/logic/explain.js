// =============================================================
// explain.js: why one task stands where it stands (`ravenseat explain <ID>`).
//
// The answer is built from the SAME rules the queue starts by, never an own copy: neverStarts (the owner's hold, another
// client's task), the triage skip, blockersWithPause (dependencies,
// owner questions, file and DB conflicts, parking, paused project, focus), uncommittedCollision, startGuard (usage
// limit, daily quota, night pause, wind-down, load), selectNext (what fill would start now) and the limits in
// spaceUse (slots, D+, DB, per domain, the review WIP limit maxReview). For a running task: when it started, the round, an open block, and the last
// sign of life with its source (measured by the caller, lib/trackActivity.js), against the SILENT limit.
// limitWaitLine: the same limit texts as one line for fill, when a slot is free and only a limit stops a ready task.
// No I/O here: the callers (cli/view.mjs explain, cli/events.mjs roundHintLines) read git and the transcripts.
// =============================================================

const { hasMigr } = require('./base.js');
const { blockersWithPause } = require('./ranking.js');
const { uncommittedCollision } = require('./commits.js');

/** "45 min", "2 h 5 min", "3 d 4 h". */
function ageText(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/**
 * Why the task stands where it stands.
 * @param {object} queue
 * @param {string} id
 * @param {{ L: object, now?: number, uncommitted?: string[], dailyUsage?: number, activity?: { ms: number|null,
 *   source: string|null } | null, skip?: Set<string>|null }} io  L = queueLogic (passed in, so this file has no cycle
 *   with it); skip: tasks that wait on an intake triage verdict (cli/triage.mjs triageState)
 * @returns {{ id: string, status: string|null, verdict: string, lines: string[] } | null} null for an unknown task
 */
function explainTask(queue, id, { L, now = Date.now(), uncommitted = [], dailyUsage, activity = null, skip = null }) {
  const tasks = queue.tasks ?? [];
  const o = tasks.find((x) => x.id === id);
  if (!o) return null;
  const lines = [];
  const head = (verdict) => ({ id, status: o.status ?? null, verdict, lines });
  const since = (iso) => {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) ? `${iso} (${ageText(now - t)} ago)` : null;
  };

  if (o.status === 'done' || o.status === 'cancelled') {
    const at = since(o.done ?? o.cancelled ?? o.changed);
    if (at) lines.push(`${o.status === 'done' ? 'Done' : 'Cancelled'} ${at}.`);
    if (o.remark) lines.push(`Remark: ${o.remark}`);
    return head(o.status === 'done' ? 'finished' : 'cancelled');
  }

  if (o.status === 'running' || o.status === 'review') {
    const at = since(o.started);
    if (at) lines.push(`Started ${at}.`);
    const rounds = (o.attempts ?? []).length;
    if (rounds > 1) lines.push(`Round ${rounds} (${rounds - 1} earlier).`);
    const b = L.openBlockOf(o);
    if (b) lines.push(`Open block: ${b.code}${b.note ? ` (${b.note})` : ''}.`);
    if (activity?.ms != null) {
      const limit = L.silentMinFor(queue);
      const quiet = now - activity.ms;
      lines.push(`Last sign of life: ${activity.source ?? '?'} ${ageText(quiet)} ago.`);
      if (o.status === 'running' && limit > 0 && quiet >= limit * 60_000)
        lines.push(`SILENT: nothing for ${ageText(quiet)}, over the ${limit} min limit (limit silentMin).`);
    } else if (o.status === 'running') lines.push('No sign of life found (no commit, track file, time log row or transcript).');
    if (o.status === 'review') return head(b ? `in review, stopped on ${b.code}` : 'in review: waits for receive, review and merge');
    if (b?.code === 'track-question') return head('running, but the track asked you and left');
    return head('running');
  }

  if (o.status !== 'waiting') {
    lines.push(`Status ${o.status}: only a waiting task can be started.`);
    if (o.status === 'proposed') lines.push(`It needs the owner's approval first: ravenseat approve ${id}.`);
    return head(o.status);
  }

  // Waiting: the same checks selectNext makes. First what never starts by itself: a hold, another client, a triage verdict.
  const own = require('./select.js').neverStarts(o);
  const why = [
    ...(own ? [own.replace(/\.$/, '')] : []),
    ...(skip?.has(id) ? ['it waits for a triage verdict (ravenseat triage)'] : []),
    ...blockersWithPause(o, queue),
  ];
  for (const w of why) lines.push(`Blocked: ${w}.`);
  const hit = uncommittedCollision(o, uncommitted);
  if (hit) lines.push(`Blocked: ${hit.path} is uncommitted in the main tree and the task owns ${hit.file}.`);
  // Read ownership in "warn" mode is no blocker, but the overlap is named (in "wait" mode it is a blocker above).
  const RC = require('./conflicts.js');
  if (RC.readsMode() === 'warn')
    for (const r of RC.readsOverlaps(o, tasks)) lines.push(`Reads: ${r.text} (reads.mode warn: it starts anyway).`);
  if (why.length || hit) return head('blocked');

  const guard = L.startGuard(queue, dailyUsage, { now });
  if (guard) lines.push(`The queue starts nothing now: ${guard.summary ?? guard.message ?? guard.stop}.`);

  const next = L.selectNext(queue, now, { uncommitted, skip });
  if (next.some((x) => x.id === id)) {
    lines.push(guard ? 'Without that stop it is among the ones fill starts now.' : 'It is among the ones fill starts now.');
    return head(guard ? `ready, held by ${guard.stop}` : 'ready: starts at the next fill');
  }
  // PLUGIN-DECIDE-1: while a plugin decides the order, selectNext holds a task that changes a file of an active one (select.js).
  const GU = require('./guards.js');
  const shared = require('../pluginDecide.js').sharedFileHolds(queue, o);
  for (const s of shared) lines.push(`W${s.slice(1)}.`);
  if (shared.length) return head(guard ? `waiting, and held by ${guard.stop}` : 'waiting: a task that changes the same file runs');
  // Not selected: the limits, and the place among the ones that wait for a slot.
  const use = L.spaceUse(queue);
  const g = use.limits;
  // The review WIP limit (JAM-3): a full review column stops every new start but fix and unblock tasks.
  const heldByReview = use.reviewFull && !GU.unblocks(o) && !GU.isFixTask(o);
  if (heldByReview)
    lines.push(
      `${use.reviewLine} (limit maxReview ${use.maxReview}; a fix task or the label unblock still starts).`,
    );
  if (use.available <= 0) lines.push(`All ${g.maxConcurrent} slots are taken (limit maxConcurrent).`);
  if (use.available <= 0) lines.push(...require('../limitHint.js').ceilingLines('maxConcurrent'));
  const full = fullLimits(o, use);
  for (const t of full) lines.push(`${t}.`);
  // Its place: what selectNext would start with every slot free and no review WIP limit.
  const wide = L.selectNext({ ...queue, limits: { ...g, maxConcurrent: tasks.length + 1, maxReview: null } }, now, { uncommitted, skip });
  const place = wide.findIndex((x) => x.id === id);
  if (place >= 0) lines.push(`Place ${place + 1} of ${wide.length} among the tasks that could start (by focus step, then score).`);
  else if (!full.length) {
    // No limit is full before the round: a task ahead of it fills one, or conflicts with it.
    const byLimit = L.selectNext({ ...queue, limits: noLimits(queue) }, now, { uncommitted, skip }).some((x) => x.id === id);
    lines.push(`A task picked ahead of it in the same round ${byLimit ? 'fills a limit it needs (maxDPlus, maxDb or maxPerDomain)' : 'conflicts with it (files or DB objects)'}.`);
  }
  const soft = softLockWaits(queue, o, { L, now, uncommitted, skip, chosen: next.map((x) => x.id) });
  for (const s of soft) lines.push(`It ${s}: the ready tasks that share no file start before it, whatever its score.`);
  if (guard) return head(`waiting, and held by ${guard.stop}`);
  if (heldByReview) return head('waiting: the review column is full (maxReview)');
  return head(soft.length ? 'waiting for a slot, after the tasks that share no file' : 'waiting for a slot');
}

/** The limits with none of them full, so selectNext answers with every task that nothing else holds. */
const noLimits = (queue) => ({ ...queue.limits, maxConcurrent: (queue.tasks ?? []).length + 1, maxDPlus: Infinity, maxDb: Infinity, maxPerDomain: Infinity, maxReview: null });

/**
 * FR-275: what puts a ready task behind the others although no limit names it: selectNext tries a task with a soft-locked
 * file after every task without one (select.js `deferred`). One text per task it shares a file with, from the same checks
 * (softLockOverlaps for the active ones, softLockParts for the ones chosen in this round), for explain, start and fill
 * --ids. [] when no file is shared, or when something else holds the task (then the file is not what it waits for): also a
 * full limit or the load, which would hold it without its shared files too.
 * @param {object} queue
 * @param {object} o a waiting task selectNext did not choose
 * @param {{ L: object, now?: number, uncommitted?: string[], skip?: Set<string>|null, load?: object|null, chosen?: string[] }} io
 *   chosen: the ids selectNext chose; load: the measurement it chose with
 * @returns {string[]}
 */
function softLockWaits(queue, o, { L, now = Date.now(), uncommitted = [], skip = null, load = null, chosen = [] }) {
  const RC = require('./conflicts.js');
  const tasks = queue.tasks ?? [];
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const files = new Map();
  const add = (s, state) => {
    const key = `${s.with} (${state})`;
    files.set(key, [...(files.get(key) ?? []), s.name]);
  };
  for (const s of RC.softLockOverlaps(o, tasks)) add(s, byId.get(s.with)?.status ?? 'active');
  for (const id of chosen) if (id !== o.id && byId.has(id)) for (const s of RC.softLockParts(o, byId.get(id))) add(s, 'starts first');
  if (!files.size) return [];
  if (!L.selectNext({ ...queue, limits: noLimits(queue) }, now, { uncommitted, skip }).some((x) => x.id === o.id)) return [];
  const shared = new Set([...files.values()].flat());
  const alone = { ...o, owned_files: o.owned_files.filter((f) => !shared.has(RC.norm(f))) };
  if (!L.selectNext({ ...queue, tasks: tasks.map((x) => (x.id === o.id ? alone : x)) }, now, { uncommitted, skip, load }).some((x) => x.id === o.id)) return [];
  return [...files].map(([who, names]) => `shares ${names.join(', ')} with ${who}`);
}

/**
 * The full limits besides the slots and the review column that stop this task, in the order selectNext checks them, each
 * with its number ("3 task(s) in the domain core run already (limit maxPerDomain 3)"). `use`: guards.js spaceUse.
 */
function fullLimits(o, use) {
  const g = use.limits;
  const n = use.perDomain.get(o.domain) ?? 0;
  const out = [];
  if (o.class === 'D+' && use.dPlus >= g.maxDPlus) out.push(`${use.dPlus} D+ task(s) run already (limit maxDPlus ${g.maxDPlus})`);
  if (hasMigr(o) && use.db >= g.maxDb) out.push(`${use.db} task(s) with migrations run already (limit maxDb ${g.maxDb})`);
  if (n >= g.maxPerDomain) out.push(`${n} task(s) in the domain ${o.domain} run already (limit maxPerDomain ${g.maxPerDomain})`);
  return out;
}

/**
 * DOMAIN-CAP-REVIEW-1 (FR-248): the one line fill prints when a slot is free and only a limit stops a ready task: the
 * first such task in the ranking, each full limit with its number, and how many more wait the same way. null when no slot
 * is free (the load counts), a start guard stops the queue, or no ready task is held by a limit. "Ready" is selectNext's
 * own answer with those limits lifted, never an own copy of its checks.
 * @param {object} queue
 * @param {{ L: object, now?: number, load?: object|null, usage?: number, cursor?: object|null, uncommitted?: string[],
 *   skip?: Set<string>|null }} io skip: tasks that wait on an intake triage verdict
 * @returns {string|null}
 */
function limitWaitLine(queue, { L, now = Date.now(), load = null, usage, cursor = null, uncommitted = [], skip = null }) {
  if (L.startGuard(queue, usage, { now, cursor, load })) return null;
  const use = L.spaceUse(queue);
  const free = load ? Math.min(use.available, L.loadSlotsFor(queue, load).newSlots) : use.available;
  if (!(free > 0)) return null;
  const GU = require('./guards.js');
  const tasks = queue.tasks ?? [];
  const held = [];
  for (const v of L.selectNext({ ...queue, limits: noLimits(queue) },now, { uncommitted, skip })) {
    const o = tasks.find((x) => x.id === v.id);
    const why = fullLimits(o, use);
    if (use.reviewFull && !GU.unblocks(o) && !GU.isFixTask(o)) why.unshift(`${use.review} task(s) are in review (limit maxReview ${use.maxReview})`);
    if (why.length) held.push({ id: o.id, why });
  }
  if (!held.length) return null;
  const more = held.length - 1;
  return `HELD BY A LIMIT ${held[0].id}: a slot is free, but ${held[0].why.join(' and ')}.${more ? ` ${more} more ready task(s) wait on a limit too.` : ''}`;
}

module.exports = { explainTask, limitWaitLine, softLockWaits };
