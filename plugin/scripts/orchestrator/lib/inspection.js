// =============================================================
// inspection.js: the inspection queue. Failures that repeat are counted and shown (the Checks tab, `ravenseat inspection`).
//
// Why: a red gate or a red CI run is handled once, alone, and the next one of the same kind is handled once again. Nobody
// sees that it is the same failure (13 of 22 red CI runs from one secret scan at one large user). The time log already
// has every gate run (lib/timeLogRows.js gateRow, with a short normalized excerpt per red command) and every CI watch
// verdict (lib/eventRows.js ciWatchRow, with its failures); lib/failureSignature.js turns each red one into a signature.
//
// INSP-REMOVE-1 (owner 28.12): it proposes nothing. Until then each repeat became a task INSP-<n>; 99 of 126 were about a
// failure a local gate had already stopped. A failure CI catches twice is named in the CI fix task (lib/ciWatch.js).
//
// The entries: one per signature, with
//   count       red runs in the window
//   incidents   distinct things that went red in the window: a task (its reruns are one), a branch on a day (no task),
//               or a pushed commit (CI). The threshold counts incidents, so one track's red-fix-red loop is not a pattern.
//   firstSeen, lastSeen, sources (gate, ci), tasks (the latest example task ids), status, proposal (an old INSP task).
// The statuses: watching (under inspection.minRepeats (2) incidents within inspection.windowDays (30)), due (at or over it:
// shown as "repeats"), and for an entry with an old INSP task: proposed (it waits for the owner), approved (in the queue or
// the batch queue), built (done), rejected (cancelled), snoozed (cancelled by the old snooze). Those follow the task and
// change for no other reason.
// The state lives in <dataFolder>/inspection.json (not queue.json: the scan must not take the queue lock). It is
// recomputed from the rows on each scan, so it can always be deleted; only the links to old INSP tasks would be lost.
//
// Pure functions without I/O; cli/inspection.mjs reads the time log and writes the state. Tested in
// lib/__tests__/inspection.test.ts; the commands in lib/__tests__/queueArchive.test.ts.
// =============================================================
'use strict';

/** The settings' defaults (lib/queueConfig.js STANDARD.inspection holds the same values). */
const DEFAULTS = Object.freeze({ mode: 'on', minRepeats: 2, windowDays: 30 });
const MODES = ['on', 'off'];
/** Example task ids kept per entry. */
const MAX_TASKS = 5;
const DAY_MS = 86_400_000;
const OPEN = new Set(['waiting', 'running', 'picked', 'review']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const whole = (v, standard) => (Number.isInteger(v) && v >= 1 ? v : standard);

/** The inspection setup from config().inspection. */
function setupOf(cfg = {}) {
  const own = isObject(cfg?.inspection) ? cfg.inspection : {};
  const mode = MODES.includes(own.mode) ? own.mode : DEFAULTS.mode;
  return {
    mode,
    enabled: mode === 'on',
    minRepeats: whole(own.minRepeats, DEFAULTS.minRepeats),
    windowDays: whole(own.windowDays, DEFAULTS.windowDays),
  };
}

/** The problems in config().inspection, for doctor (texts, empty when valid). */
function setupProblems(own) {
  if (own === undefined) return [];
  if (!isObject(own)) return ['inspection must be an object'];
  const out = [];
  if (own.mode !== undefined && !MODES.includes(own.mode)) out.push(`inspection.mode is "${own.mode}", expected on or off`);
  for (const k of ['minRepeats', 'windowDays'])
    if (own[k] !== undefined && !(Number.isInteger(own[k]) && own[k] >= 1)) out.push(`inspection.${k} must be a whole number of 1 or more`);
  return out;
}

const ms = (t) => {
  const v = Date.parse(t ?? '');
  return Number.isFinite(v) ? v : null;
};

const GREEN_PASS_LINE = /^\s*[✓✔]\s/;
/** A CI failure named by its workflow, job and step (lib/failureSignature.js): the name alone says which failure it is. */
const CI_STEP_NAME = /^ci: .+ \/ .+ \/ .+/;
/**
 * Whether an occurrence says which failure it is. CHECKS-ENGINE-STATE-1 (K9): never an empty excerpt or a green pass line,
 * so unrelated failures never collide. WEEKEND-REVIEW-1 (G3): a CI step without a readable excerpt does, by its name.
 */
function namesFailure(o) {
  const ex = String(o?.excerpt ?? '').trim();
  return ex ? !GREEN_PASS_LINE.test(ex) : CI_STEP_NAME.test(String(o?.name ?? ''));
}

/** The entries in the window, from the occurrences (lib/failureSignature.js occurrences). */
function entriesFrom(occurrences, { now, windowDays }) {
  const from = now - windowDays * DAY_MS;
  const per = new Map();
  for (const o of occurrences ?? []) {
    const t = ms(o?.time);
    if (t == null || t < from || t > now + DAY_MS) continue;
    if (!namesFailure(o)) continue;
    if (!per.has(o.id)) per.set(o.id, { id: o.id, name: o.name, excerpt: o.excerpt, list: [] });
    per.get(o.id).list.push({ ...o, t });
  }
  const out = new Map();
  for (const e of per.values()) {
    const list = e.list.sort((a, b) => b.t - a.t);
    const tasks = [...new Set(list.map((x) => x.task).filter(Boolean))].slice(0, MAX_TASKS);
    out.set(e.id, {
      id: e.id,
      name: e.name,
      excerpt: e.excerpt,
      count: list.length,
      incidents: new Set(list.map((x) => x.incident)).size,
      firstSeen: list[list.length - 1].time,
      lastSeen: list[0].time,
      sources: [...new Set(list.map((x) => x.source))].sort(),
      tasks,
    });
  }
  return out;
}

/** The task with this id, also from the archive (queue-archive.json rows keyed by id). */
const taskOf = (id, tasks, archived) => (tasks ?? []).find((o) => o?.id === id) ?? (isObject(archived) ? archived[id] : null) ?? null;

/** CHECKS-ENGINE-STATE-1 (K1) + SEC-LOGIC-ROUND3-1: shared O(N)-indexed packedHost resolver. */
const { buildPackedIndex, packedHost } = require('./logic/packedHost.js');

/** The status an entry gets from its proposal task, or null when the task says nothing new. */
function fromTask(e, task, tasks = [], archived = null, packedIdx = null) {
  if (!task) return null;
  if (task.status === 'proposed') return 'proposed';
  if (OPEN.has(task.status)) return 'approved';
  if (task.status === 'done') return 'built';
  if (task.status === 'cancelled') {
    const host = packedHost(task, tasks, archived, packedIdx);
    if (host) {
      if (host.status === 'done') return 'built';
      if (OPEN.has(host.status)) return 'approved';
      if (host.status === 'proposed') return 'proposed';
    }
    return e.snoozedUntil ? 'snoozed' : 'rejected';
  }
  return null;
}

/**
 * One scan: the entries from the occurrences, and the status of an entry with an old INSP task from that task.
 * @param {object|null} state the last <dataFolder>/inspection.json (null = none)
 * @param {{ occurrences: object[], tasks?: object[], archived?: object, now?: number, setup: object }} x
 * @returns {{ state: object }} the new state (a new object)
 */
function scan(state, { occurrences, tasks = [], archived = null, now = Date.now(), setup }) {
  const s = setup ?? setupOf({});
  const old = isObject(state?.entries) ? state.entries : {};
  const fresh = entriesFrom(occurrences, { now, windowDays: s.windowDays });
  const packedIdx = buildPackedIndex(tasks, archived);
  const entries = {};
  for (const id of new Set([...Object.keys(old), ...fresh.keys()])) {
    const before = isObject(old[id]) ? old[id] : {};
    const seen = fresh.get(id);
    // Nothing in the window and nothing decided: the entry goes.
    if (!seen && (!before.status || before.status === 'watching' || before.status === 'due')) continue;
    const e = { ...before, ...(seen ?? { count: 0, incidents: 0 }) };
    if (before.firstSeen && seen && ms(before.firstSeen) < ms(seen.firstSeen)) e.firstSeen = before.firstSeen;
    if (!seen) for (const k of ['id', 'name', 'excerpt', 'firstSeen', 'lastSeen', 'sources', 'tasks']) if (before[k] !== undefined) e[k] = before[k];
    e.id = id;
    // Only a change of the task's status moves the entry.
    const task = e.proposal ? (packedIdx.byId.get(e.proposal) ?? taskOf(e.proposal, tasks, archived)) : null;
    const host = task && task.status === 'cancelled' ? packedHost(task, tasks, archived, packedIdx) : null;
    const effStatus = task ? (host ? `packed:${host.status}` : task.status) : null;
    const next = task && effStatus !== e.taskStatus ? fromTask(e, task, tasks, archived, packedIdx) : null;
    if (task) e.taskStatus = effStatus;
    if (next) e.status = next;
    if (!e.status || e.status === 'watching' || e.status === 'due') e.status = e.incidents >= s.minRepeats ? 'due' : 'watching';
    entries[id] = e;
  }
  return { state: { version: 1, scannedAt: new Date(now).toISOString(), entries } };
}

/** Built entries whose task has no entry in the guard registry yet. */
const unregistered = (e, registry) =>
  e.status === 'built' && !!e.proposal && !(registry?.guards ?? []).some((g) => g?.task === e.proposal);

const STATUS_TEXT = {
  watching: 'watching',
  due: 'repeats',
  proposed: 'proposed',
  approved: 'approved',
  built: 'built',
  rejected: 'rejected',
  snoozed: 'snoozed',
};

/** The entries the CLI and the board show: all but watching ones under one incident, most incidents first. */
function shown(state) {
  return Object.values(isObject(state?.entries) ? state.entries : {}).sort(
    (a, b) => b.incidents - a.incidents || (ms(b.lastSeen) ?? 0) - (ms(a.lastSeen) ?? 0) || a.id.localeCompare(b.id),
  );
}

/** The lines for `ravenseat inspection`. */
function lines(state, { setup, registry = null, cli = 'ravenseat' }) {
  if (!setup.enabled) return [`Inspection queue: off (inspection.mode off). Turn on: ${cli} settings set inspection.mode on`];
  const list = shown(state);
  const out = [
    `Inspection queue: failures that went red ${setup.minRepeats} or more times (separate tasks or commits) within ` +
      `${setup.windowDays} days. Counted only, no task is added.`,
  ];
  if (!list.length) return [...out, '  Nothing has gone red more than once in the window.'];
  for (const e of list) {
    const what = e.status === 'built' || e.status === 'approved' || e.status === 'proposed' ? `${STATUS_TEXT[e.status]} by ${e.proposal}` : STATUS_TEXT[e.status];
    const extra = e.status === 'snoozed' ? ` until ${String(e.snoozedUntil).slice(0, 10)}` : '';
    out.push(
      `  ${e.id}  ${e.name}: ${e.count} red run(s), ${e.incidents} incident(s), last ${String(e.lastSeen ?? '?').slice(0, 10)} ` +
        `[${what}${extra}]${e.excerpt ? `\n      ${e.excerpt}` : ''}`,
    );
    if (unregistered(e, registry))
      out.push(`      not in the guard registry yet: ${cli} guards add --from-task ${e.proposal} --kind <gate|instruction|review|none> ...`);
  }
  if (list.some((e) => e.status === 'proposed'))
    out.push(`Approve a proposal with ${cli} approve <id>, reject it with ${cli} cancel <id>.`);
  return out;
}

/** The board's part (the Checks tab): the entries with their numbers, status and whether a registry entry is missing. */
function boardData(state, { registry = null } = {}) {
  return {
    entries: shown(state).map((e) => ({
      id: e.id,
      name: e.name,
      excerpt: e.excerpt ?? '',
      count: e.count,
      incidents: e.incidents,
      firstSeen: e.firstSeen ?? null,
      lastSeen: e.lastSeen ?? null,
      sources: e.sources ?? [],
      status: e.status,
      proposal: e.proposal ?? null,
      snoozedUntil: e.snoozedUntil ?? null,
      unregistered: unregistered(e, registry),
    })),
  };
}

module.exports = {
  DEFAULTS,
  MODES,
  setupOf,
  setupProblems,
  entriesFrom,
  namesFailure,
  scan,
  lines,
  boardData,
};
