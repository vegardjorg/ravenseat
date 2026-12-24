// =============================================================
// logic/edit.js: bulk edit, the changelog, undo and block moves.
//
// editMany and parkedValue (`edit-many`, all or nothing), the changelog (logChange, bulkDiff, diffLines, cloneJson,
// equalValue), undo (lastUndoable, undoEntry, expectCheck) and rankBlock (moving a block of tasks on the board).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/focus.js.
// Tested in lib/__tests__/queueBulk.test.ts, queuePlan.test.ts and queueTaskEdit.test.ts (through queueLogic.js).
// =============================================================

const { isExternalRow, round2, ACTIVE } = require('./base.js');
const { projectFor, newRegister } = require('./projects.js');
const { validateNewField } = require('./validate.js');
const { FOCUS_MAX_TEXT, rankingContext, ranking, compareRanking, parseToDate, score } = require('./ranking.js');
const { batchedError } = require('./batch.js');

/** The fields `edit-many` can set per task. */
const EDIT_MANY_FIELD = new Set([
  'id',
  'project',
  'feature',
  'labels',
  'requires',
  'priority_bonus',
  // Put on hold / take off hold, and into / out of the batch queue, with the same rules as park and edit.
  'parked',
  'batched',
  // The link to the plan register (queue.mjs checks that the plan entry exists).
  'plan',
]);
/** The fields that are actually changed (everything except id). */
const EDIT_MANY_VALUES = [
  'project',
  'feature',
  'labels',
  'requires',
  'priority_bonus',
  'parked',
  'batched',
  'plan',
];
/**
 * Interprets `parked` in edit-many: null = take off hold; true = park (without reason and date); { reason?, to? } = park with
 * reason and/or date (YYYY-MM-DD = through that day, UTC). `by` and `at` are set by the tool (same shape as
 * queue.mjs park). Returns { val } (null = remove the field) or { error }.
 */
function parkedValue(raw, { by, now }) {
  if (raw === null) return { val: null };
  // PARK-MERGE-1A: the auto park labels are the queue's own (logic/focus.js reservedByError, the one rule park() uses).
  const reserved = require('./focus.js').reservedByError(by);
  if (reserved) return { error: `parked: ${reserved}` };
  const who = String(by ?? '').trim() || 'unknown';
  if (raw === true) return { val: { by: who, at: now } };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { error: 'parked must be true, null or { reason?, to? }' };
  const unknown = Object.keys(raw).filter((k) => !['reason', 'to'].includes(k));
  if (unknown.length)
    return { error: `parked: unknown field ${unknown.join(', ')} (allowed: reason, to)` };
  const g = raw.reason == null ? null : String(raw.reason).trim();
  if (g && g.length > FOCUS_MAX_TEXT)
    return { error: `parked: the reason can be at most ${FOCUS_MAX_TEXT} characters` };
  let to = null;
  if (raw.to != null && raw.to !== '') {
    to = parseToDate(raw.to);
    if (!to) return { error: `parked: invalid date ${raw.to} (use YYYY-MM-DD or ISO time)` };
    if (Date.parse(to) <= Date.parse(now))
      return { error: `parked: the date ${raw.to} has passed` };
  }
  return {
    // A plugin's reason says who wrote it, as `park` does it.
    val: { by: who, at: now, ...(g ? { reason: require('../pluginActions.js').signedText(who, g) } : {}), ...(to ? { to } : {}) },
  };
}
/**
 * Bulk edit (`queue.mjs edit-many --file`): a list [{ id, project?, feature?, labels?, requires?,
 * priority_bonus?, parked?, batched? }] or an object { projects?: {…}, tasks?: [...] }. ALL OR NOTHING:
 * everything is validated before anything is changed, and on one error nothing is changed (neither tasks nor register). `null` removes a field
 * (project then falls back to the prefix rule). A project must exist in the register after the file is applied.
 * `priority_bonus` ("Lift dependencies too") must be a number.
 * `parked` (see parkedValue; only waiting and proposed can be parked, like queue.mjs park), `batched` (same
 * rules as add/edit: queueLogic.batchedError against the queue as it will be), the register fields `area`, `fileRoot` and `features`,
 * and `dry` (computes everything on a copy and changes nothing). The answer always has `changes` (bulkDiff: only fields that
 * actually changed, for the preview and the changelog) and `warnings` (move to a paused project, parking of a
 * task the focus has pulled along, batch queue for a task that is parked).
 * @param {{ by?: string, now?: string, dry?: boolean }} [option]
 * @returns {{ error: string[], changed?: string[], projects?: string[], changes?: object[], warnings?: string[] }}
 */
function editMany(queue, input, { by = null, now = new Date().toISOString(), dry = false } = {}) {
  if (dry) return editMany(cloneJson(queue), input, { by, now });
  let changes;
  let projects;
  const error = [];
  if (Array.isArray(input)) changes = input;
  else if (input && typeof input === 'object') {
    const unknown = Object.keys(input).filter((k) => !['tasks', 'projects'].includes(k));
    if (unknown.length)
      error.push(`unknown top-level keys: ${unknown.join(', ')} (allowed: projects, tasks)`);
    changes = input.tasks ?? [];
    projects = input.projects;
  } else {
    return { error: ['the file must be a list of changes or { projects, tasks }'] };
  }
  if (!Array.isArray(changes)) return { error: [...error, 'tasks must be a list'] };
  const reg = newRegister(queue.projects, projects, queue.areas);
  error.push(...reg.error);
  const perId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  const set = new Set();
  const plan = [];
  const viaContinue = [];
  changes.forEach((e, i) => {
    const name = e?.id ?? `no. ${i + 1}`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      error.push(
        `no. ${i + 1}: must be an object { id, project?, feature?, labels?, priority_bonus?, parked?, batched? }`,
      );
      return;
    }
    const unknown = Object.keys(e).filter((k) => !EDIT_MANY_FIELD.has(k));
    if (unknown.length)
      error.push(
        `${name}: unknown field ${unknown.join(', ')} (edit-many only takes ${[...EDIT_MANY_FIELD].join(', ')})`,
      );
    if (
      'priority_bonus' in e &&
      e.priority_bonus !== null &&
      (typeof e.priority_bonus !== 'number' || !Number.isFinite(e.priority_bonus))
    )
      error.push(`${name}: priority_bonus must be a number`);
    const o = perId.get(e.id);
    if (!o || isExternalRow(o)) {
      error.push(`${name}: unknown task`);
      return;
    }
    if (set.has(e.id)) error.push(`${e.id}: appears more than once in the file`);
    set.add(e.id);
    // The values that are written (parked is normalized; batched false/null removes the field, like queue.mjs edit).
    const values = {};
    for (const k of EDIT_MANY_VALUES) if (k in e) values[k] = e[k];
    if ('parked' in e) {
      if (e.parked === true && o.parked) delete values.parked;
      else if (e.parked === null && o.parked && ACTIVE.has(o.status)) {
        // PARK-MERGE-1A: taking an active task (a held review task, an auto park) off hold goes through the continue
        // logic (logic/focus.js proceed): the claim check (a file another task holds now gives parked.reclaim, never two
        // owners), the re-entry marker, and the hand continue's auto_park_skip. Its actor rule is checked here, so the
        // file stays all or nothing.
        delete values.parked;
        viaContinue.push(o.id);
        const actor = o.status === 'review' ? require('./reviewHold.js').holdActorError(by, queue.tasks) : null;
        if (actor) error.push(`${e.id}: ${actor}`);
      } else {
        const p = parkedValue(e.parked, { by, now });
        if (p.error) error.push(`${e.id}: ${p.error}`);
        else {
          values.parked = p.val;
          if (p.val && o.status !== 'waiting' && o.status !== 'proposed')
            error.push(`${e.id}: status ${o.status} (only waiting and proposed can be parked)`);
        }
      }
    }
    if ('batched' in e) {
      if (e.batched != null && typeof e.batched !== 'boolean')
        error.push(`${e.id}: batched must be true, false or null`);
      else if (e.batched !== true) values.batched = null;
    }
    const fresh = { ...o };
    for (const [k, v] of Object.entries(values)) {
      if (v === null) delete fresh[k];
      else fresh[k] = v;
    }
    for (const f of validateNewField(fresh, reg.register, { stringProject: true }))
      error.push(`${e.id}: ${f}`);
    plan.push({ o, e, new: fresh, values });
  });
  // Batch queue: the rules against the queue as it will be after the WHOLE file (two tasks in the file can affect each other).
  const newPerId = new Map(plan.map((p) => [p.o.id, p.new]));
  const after = (queue.tasks ?? []).map((x) => newPerId.get(x.id) ?? x);
  for (const p of plan) {
    if (!('batched' in p.e)) continue;
    for (const f of batchedError(p.new, after, queue.resolved)) error.push(`${p.o.id}: ${f}`);
  }
  if (error.length) return { error };

  // Warnings (do not stop): computed against the queue BEFORE the change.
  const warnings = [];
  const k = rankingContext(queue, Date.parse(now));
  for (const p of plan) {
    const pidAfter = projectFor(p.new, reg.register);
    if (
      pidAfter !== projectFor(p.o, queue.projects ?? {}) &&
      reg.register?.[pidAfter]?.pause === true
    )
      warnings.push(
        `${p.o.id} is moved to ${pidAfter}, which is paused (not started until it continues)`,
      );
    if (p.values.parked && !p.o.parked) {
      const d = k.dragged.get(p.o.id);
      if (d && !newPerId.get(d.by)?.parked)
        warnings.push(
          `${p.o.id} is pulled along by ${d.by} in the focus (step ${d.stage + 1}); it waits until ${p.o.id} continues`,
        );
    }
    if (p.new.batched === true && p.new.parked)
      warnings.push(
        `${p.o.id} is both parked and in the batch queue; it is packed, but not started until it continues`,
      );
  }

  const forQueue = {
    tasks: plan.map((p) => cloneJson(p.o)),
    projects: cloneJson(queue.projects ?? {}),
  };
  if (projects != null) queue.projects = reg.register;
  for (const { o, values } of plan) {
    for (const [kk, v] of Object.entries(values)) {
      if (v === null) delete o[kk];
      else o[kk] = v;
    }
  }
  if (viaContinue.length) {
    const F = require('./focus.js');
    const r = F.proceed(queue, viaContinue, { by, now, byHand: true });
    // The actor rule was checked above, so an error here is not expected; it is named rather than lost.
    for (const x of r.error ?? []) warnings.push(`continue: ${x}`);
    warnings.push(...F.waitsLines(r.waits, { tasks: queue.tasks }));
  }
  return {
    error: [],
    changed: plan.map((p) => p.o.id),
    projects: Object.keys(projects ?? {}),
    changes: bulkDiff(forQueue, {
      tasks: plan.map((p) => p.o),
      projects: queue.projects ?? {},
    }),
    warnings,
  };
}

// ---- Bulk edit, changelog and undo, block moves, proposed projects ----------------------
//
// Used by queue.mjs
// (edit-many --dry/--expect-changed, ranger, undo, classify, the warnings in add and project) and by the board via
// queue.mjs. New, optional fields in queue.json:
//   changelog: [{ nr, at, by, action, changes: [{ id|pid, field, before, after }], undone? }]   the last 50
//                 writes from edit, edit-many, ranger, park, continue, project and classify. Only fields that
//                 actually changed (id, field and values; no personal data). `null` = the field did not exist.
//   projects.<pid>.fileRoot: [path]       folders/files that characterize the project (signal for classify).
//   projects.<pid>.features: [name]  known feature names (add warns about new ones).

/** At most this many entries in the changelog (the oldest go to changelog-archive.jsonl). PERF 11.12: 50 -> 20 (the
 * entries carry before and after values; 50 of them were 625 KB of queue.json). */
const CHANGELOG_MAX = 20;
/** How far past the neighbor a block lands at the top or bottom (in priority points; like queueBoard.STEP). */
const RANK_STEP = 10;
/** Fields that are owned by their own commands (set, start, pick …) and are never rolled back by undo. */
const UNDO_BLOCKED = new Set([
  'id',
  'status',
  'started',
  'done',
  'branch',
  'migr_block',
  'picked_by',
  'picked_at',
  'added_at',
  'external',
  'external_name',
  'done_outside_queue',
]);
/**
 * The one status change undo may roll back: a logged `queue.mjs cancel` (the board's "Cancel task" and "Decline") of a
 * task that was waiting or proposed. Other status changes belong to their own commands and stay blocked.
 */
const undoableCancel = (entry, e) =>
  entry?.action === 'cancel' &&
  e.field === 'status' &&
  e.after === 'cancelled' &&
  (e.before === 'waiting' || e.before === 'proposed');
/**
 * BATCH-AUTO-PACK-1: the status changes of a logged automatic pack (cli/batch.mjs autoPack) undo rolls back too: a part
 * back from cancelled to waiting, and the packed task, which the entry gives as before: cancelled, while it still waits.
 */
const undoablePack = (entry, e) =>
  entry?.action === 'batch pack' &&
  e.field === 'status' &&
  ((e.before === 'waiting' && e.after === 'cancelled') || (e.before === 'cancelled' && e.after === 'waiting'));

/** Deep copy of a JSON value; undefined becomes null. */
function cloneJson(x) {
  return x === undefined ? null : JSON.parse(JSON.stringify(x));
}

/** JSON with sorted keys, so two equal objects always compare equal. */
function stableJson(x) {
  if (Array.isArray(x)) return `[${x.map(stableJson).join(',')}]`;
  if (x && typeof x === 'object')
    return `{${Object.keys(x)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(x[k])}`)
      .join(',')}}`;
  return JSON.stringify(x === undefined ? null : x);
}

/** Are two field values equal? null and a missing field are the same. */
function equalValue(a, b) {
  return stableJson(a ?? null) === stableJson(b ?? null);
}

/**
 * The difference between two versions of the queue: tasks (per id, only those that exist in both) and the project register (per pid).
 * Only fields that actually changed. For the preview (`edit-many --dry`) and the changelog.
 * @returns {{ id?: string, pid?: string, field: string, before: unknown, after: unknown }[]}
 */
function bulkDiff(forQueue, afterQueue) {
  const out = [];
  const forPerId = new Map((forQueue?.tasks ?? []).map((o) => [o.id, o]));
  for (const o of afterQueue?.tasks ?? []) {
    const f = forPerId.get(o.id);
    if (!f) continue;
    for (const field of [...new Set([...Object.keys(f), ...Object.keys(o)])].sort()) {
      if (!equalValue(f[field], o[field]))
        out.push({
          id: o.id,
          field,
          before: cloneJson(f[field] ?? null),
          after: cloneJson(o[field] ?? null),
        });
    }
  }
  const forReg = forQueue?.projects ?? {};
  const afterReg = afterQueue?.projects ?? {};
  for (const pid of [...new Set([...Object.keys(forReg), ...Object.keys(afterReg)])]) {
    const f = forReg[pid] ?? {};
    const e = afterReg[pid] ?? {};
    for (const field of [...new Set([...Object.keys(f), ...Object.keys(e)])].sort()) {
      if (!equalValue(f[field], e[field]))
        out.push({ pid, field, before: cloneJson(f[field] ?? null), after: cloneJson(e[field] ?? null) });
    }
  }
  return out;
}

/** Short text for a value in the preview and error messages. */
function valueText(v, max = 60) {
  if (v == null) return '(none)';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** What a change concerns: the task id, "project <pid>" or "focus" (cleanFocus). */
function changeWho(e) {
  if (e?.id != null) return e.id;
  if (e?.pid != null) return `project ${e.pid}`;
  return e?.focus ? 'focus' : '?';
}

/** The lines in the preview: "A-1 project: alpha → beta". */
function diffLines(changes, { max = 200 } = {}) {
  const lines = (changes ?? [])
    .slice(0, max)
    .map((e) => `${changeWho(e)} ${e.field}: ${valueText(e.before)} → ${valueText(e.after)}`);
  if ((changes ?? []).length > max) lines.push(`… and ${changes.length - max} more`);
  return lines;
}

/** A changelog group id (lib/opsBatch.js newGroupId); any other value is not stored. */
const GROUP_ID = /^apply-[a-z0-9]{1,20}-[a-z0-9]{1,8}$/;
/**
 * The changelog group of this process (PERM-APPLY-1): `ravenseat apply` runs each operation as a queue.mjs child with
 * RAVENSEAT_CHANGE_GROUP set, so every entry the batch logs carries the same group. null outside a batch.
 */
function changeGroup() {
  const g = typeof process !== 'undefined' ? process.env?.RAVENSEAT_CHANGE_GROUP : null;
  return g && GROUP_ID.test(g) ? g : null;
}

/** The group files of apply batches (APPLY-UNDO-1): written while a batch runs, read by undo. */
const groupFiles = () => require('../changelogGroups.js');

/** The place of the next entry in `group`: after the last one in the changelog or in the batch's group file. */
function nextGroupSeq(log, group) {
  const inLog = log.reduce((m, p) => (p?.group === group ? Math.max(m, Number(p.groupSeq) || 0) : m), 0);
  return Math.max(inLog, groupFiles().countInGroup(group)) + 1;
}

/**
 * Adds an entry to the changelog (the last CHANGELOG_MAX are kept). No entry when nothing changed. An entry made inside
 * an apply batch carries its `group` (changeGroup) and its place in the group (`groupSeq`, 1, 2, ...), and is also
 * appended to the batch's group file (lib/changelogGroups.js), so undo still has the entries the trim takes out of
 * queue.json (APPLY-UNDO-1, LOG-3) and can tell a whole group from a cut one.
 * @returns {object|null} entry
 */
function logChange(queue, { by = null, action, changes, now = new Date().toISOString(), group = changeGroup() } = {}) {
  if (!Array.isArray(changes) || !changes.length) return null;
  const log = Array.isArray(queue.changelog) ? queue.changelog : [];
  const nr = log.reduce((m, p) => Math.max(m, Number(p?.nr) || 0), 0) + 1;
  const grouped = Boolean(group && GROUP_ID.test(group));
  const entry = {
    nr,
    at: now,
    by: String(by ?? '').trim() || 'unknown',
    action: String(action ?? 'unknown'),
    changes: cloneJson(changes),
    ...require('../approvalAsk.js').ownerSaidEntry(by),
    // PERM-APPLY-1: the entries of one `ravenseat apply` batch share a group, and undo rolls them back as one unit.
    ...(grouped ? { group, groupSeq: nextGroupSeq(log, group) } : {}),
  };
  if (grouped) groupFiles().appendToGroup(entry);
  log.push(entry);
  queue.changelog = log.slice(-CHANGELOG_MAX);
  // PERF (11.12): the entries that fall out are kept for later measurement: cli/context.mjs write appends them to
  // changelog-archive.jsonl. Not enumerable, so never written into queue.json.
  const dropped = log.slice(0, Math.max(0, log.length - CHANGELOG_MAX));
  if (dropped.length) {
    const prev = Array.isArray(queue.__changelogDropped) ? queue.__changelogDropped : [];
    Object.defineProperty(queue, '__changelogDropped', { value: [...prev, ...dropped], enumerable: false, configurable: true, writable: true });
  }
  return entry;
}

/**
 * The numbers of a group's entries that reached queue.json, for apply's summary (KS-S7-REST-1, APPLY-UNDO-1 review #3
 * L2): the not-undone ones in the changelog, plus the group file's entries the trim archived. A file entry numbered past
 * the changelog's newest, or whose number the changelog holds for another writer's entry, was logged by a child whose
 * queue write then failed: it never reached queue.json and is not counted. Pure.
 * @param {object[]} fromFile the group file's entries
 * @param {object[]} log queue.json's changelog
 * @param {string} group
 * @returns {number[]} ascending
 */
function groupLogged(fromFile, log, group) {
  const list = Array.isArray(log) ? log : [];
  const byNr = new Map(list.map((p) => [Number(p?.nr), p]));
  const newest = list.reduce((m, p) => Math.max(m, Number(p?.nr) || 0), 0);
  const out = new Set(list.filter((p) => p?.group === group && !p.undone).map((p) => Number(p.nr)));
  for (const p of Array.isArray(fromFile) ? fromFile : []) {
    const nr = Number(p?.nr);
    if (!Number.isFinite(nr) || nr > newest) continue;
    const there = byNr.get(nr);
    if (there && (there.group !== group || there.undone)) continue;
    out.add(nr);
  }
  return [...out].sort((x, y) => x - y);
}

/** The last entry that is not undone (the one `undo` rolls back), or null. */
function lastUndoable(queue) {
  const log = Array.isArray(queue?.changelog) ? queue.changelog : [];
  for (let i = log.length - 1; i >= 0; i -= 1) if (!log[i]?.undone) return log[i];
  return null;
}

/**
 * Rolls back the last entry in the changelog that is not undone (queue.mjs undo). Refuses (nothing is changed) when a
 * field no longer has the "after" value (someone has changed it since), when a task is gone, or when the result breaks
 * the rules (the project must exist, only waiting and proposed can be parked, the batch queue rules). The entry stays, marked
 * `undone`, so the log shows what happened; the next undo takes the entry before it. `show` checks without editing anything.
 * `lockError(task, { field: value })` (optional; queue.mjs passes doneCheck.doneLockError for the caller) refuses a
 * field the caller may not set, so undo cannot move a locked finish line back either.
 * @returns {{ error: string[], entry?: object, show?: boolean }}
 */
function undoEntry(queue, opts = {}) {
  const last = lastUndoable(queue);
  return last?.group ? undoGroup(queue, last.group, opts) : undoOne(queue, opts);
}

/**
 * PERM-APPLY-1: rolls back every entry of one apply batch (every not-undone entry in the changelog that shares `group`),
 * newest first, as ONE unit: each entry is rolled back on a copy with the same checks as a single undo, and the queue is
 * changed only when every entry could be. The answer's entry stands for the group: the newest entry's no., its `nrs`,
 * and all their changes (newest first).
 * APPLY-UNDO-1 (LOG-3, LOG-4): the entries the trim took out of queue.json come from the batch's group file
 * (groupEntries). Refused before anything changes when the group is not whole (no group file, a gap in groupSeq, or a
 * group from before groupSeq in a full changelog), or when another writer's entry inside the group changed a field the
 * group set before it (that change would be overwritten). Other writers' entries inside the group that touch other
 * fields stay as they are, and the answer names them.
 */
function undoGroup(queue, group, { by = null, now = new Date().toISOString(), show = false, lockError = null } = {}) {
  const log = Array.isArray(queue.changelog) ? queue.changelog : [];
  const g = groupEntries(log, group);
  if (g.error) return { error: [g.error], entry: groupEntry(g.open, group) };
  const open = g.open;
  const oldest = Math.min(...open.map((p) => Number(p.nr)));
  const others = log.filter((p) => p && !p.undone && p.group !== group && Number(p.nr) > oldest);
  const conflicts = othersConflicts(open, others);
  if (conflicts.length) return { error: conflicts, entry: groupEntry(open, group, others) };
  const copy = cloneJson(queue);
  const byNr = new Map((copy.changelog ?? []).map((p) => [p?.nr, p]));
  const entries = [];
  for (const p of open) {
    // An entry from the group file is rolled back from a copy of it (it is no longer in queue.json to be marked).
    const r = undoOne(copy, { by, now, show: false, lockError }, byNr.get(p.nr) ?? cloneJson(p));
    if (r.error.length) {
      const one = groupEntry(entries.concat(r.entry ?? []), group, others);
      return { error: r.error.map((x) => `no. ${p.nr} (${p.action}): ${x}`), entry: one };
    }
    entries.push(r.entry);
  }
  const entry = groupEntry(entries, group, others);
  if (show) return { error: [], entry, show: true };
  queue.tasks = copy.tasks;
  if ('projects' in copy) queue.projects = copy.projects;
  if ('focus' in copy) queue.focus = copy.focus;
  queue.changelog = copy.changelog;
  return { error: [], entry };
}

/**
 * Every not-undone entry of a group, newest first, or the reason it is not whole (APPLY-UNDO-1, LOG-3). The entries in
 * queue.json carry groupSeq; the ones the trim took out (groupSeq 1 up to the oldest in queue.json) come from the
 * batch's group file. A group from before groupSeq is refused when the changelog is full: the trim may have cut it
 * anywhere (other writers' entries can sit between its entries, so the oldest entry of the log says nothing).
 * @returns {{ open: object[], error: string|null }}
 */
function groupEntries(log, group) {
  const all = log.filter((p) => p?.group === group);
  const openOf = (list) => list.filter((p) => !p.undone).sort((x, y) => Number(y.nr) - Number(x.nr));
  const tail = 'so undo would roll back only part of the batch; nothing undone (roll it back by hand: ravenseat edit)';
  if (!all.some((p) => p.groupSeq != null)) {
    const error =
      log.length >= CHANGELOG_MAX
        ? `the group was logged before group files and the changelog is full, so its oldest entries may have been archived (changelog-archive.jsonl and its month files changelog-archive-YYYY-MM.jsonl); ${tail}`
        : null;
    return { open: openOf(all), error };
  }
  const bySeq = new Map();
  for (const p of all) {
    if (!Number.isInteger(p.groupSeq) || bySeq.has(p.groupSeq))
      return { open: openOf(all), error: `the group's entries in queue.json have a broken groupSeq (no. ${p.nr}); ${tail}` };
    bySeq.set(p.groupSeq, p);
  }
  const n = Math.max(...bySeq.keys());
  if (bySeq.size < n) {
    const file = `changelog-groups/${group}.jsonl`;
    const fromFile = groupFiles().readGroup(group);
    if (!fromFile)
      return { open: openOf(all), error: `${n - bySeq.size} of the group's ${n} entries are no longer in queue.json and its group file ${file} is missing; ${tail}` };
    for (const p of fromFile) if (Number.isInteger(p.groupSeq) && p.groupSeq < n && !bySeq.has(p.groupSeq)) bySeq.set(p.groupSeq, p);
    const missing = [];
    for (let s = 1; s <= n; s += 1) if (!bySeq.has(s)) missing.push(s);
    if (missing.length)
      return { open: openOf(all), error: `entries ${missing.join(', ')} of the group's ${n} are in neither queue.json nor ${file}; ${tail}` };
  }
  return { open: openOf([...bySeq.values()]), error: null };
}

/**
 * Other writers' entries inside a group that changed a field (the same task, project or focus) the group set BEFORE them:
 * undoing the group would overwrite that change, so each is named and nothing is undone (APPLY-UNDO-1, LOG-4).
 */
function othersConflicts(open, others) {
  const out = [];
  const seen = new Set();
  for (const f of others)
    for (const c of f.changes ?? []) {
      // open is newest first: the group's last entry before f that set the same field.
      const hit = open.find((g) => Number(g.nr) < Number(f.nr) && (g.changes ?? []).some((x) => changeWho(x) === changeWho(c) && x.field === c.field));
      const key = `${f.nr}|${changeWho(c)}|${c.field}`;
      if (!hit || seen.has(key)) continue;
      seen.add(key);
      out.push(
        `no. ${f.nr} (${f.action} by ${f.by}) changed ${changeWho(c)} ${c.field} after no. ${hit.nr} of the group; ` +
          'undoing the group would overwrite it, so nothing is undone (set the batch\'s fields back by hand: ravenseat edit)',
      );
    }
  return out;
}

/** The entry that stands for a group in undo's answer; `others` = other writers' entries inside it, left as they are. */
function groupEntry(entries, group, others = []) {
  const first = entries[0] ?? {};
  const left = others.length ? `; left as they are: no. ${others.map((p) => p.nr).join(', ')} of other writers` : '';
  return {
    ...first,
    action: `apply group ${group} (${entries.length} entries${left})`,
    group,
    nrs: entries.map((p) => p.nr),
    changes: entries.flatMap((p) => p.changes ?? []),
  };
}

/** Rolls back the single last entry (undoEntry without a group), or `target` (an entry of this queue's changelog). */
function undoOne(queue, { by = null, now = new Date().toISOString(), show = false, lockError = null } = {}, target = null) {
  const entry = target ?? lastUndoable(queue);
  if (!entry)
    return { error: ['nothing to undo (the changelog is empty, or everything in it is undone)'] };
  const tasks = cloneJson(queue.tasks ?? []);
  const register = cloneJson(queue.projects ?? {});
  const perId = new Map(tasks.map((o) => [o.id, o]));
  const error = [];
  const affected = new Set();
  const batchedAffected = new Set();
  const pids = new Set();
  // Changes to the focus itself (focus clean) have `focus: true` and are rolled back on a copy.
  const focus = cloneJson(queue.focus ?? {});
  let focusAffected = false;
  for (const e of entry.changes ?? []) {
    const who = changeWho(e);
    if (e.id != null && UNDO_BLOCKED.has(e.field) && !undoableCancel(entry, e) && !undoablePack(entry, e)) {
      error.push(`${who}: ${e.field} cannot be undone (use the command that owns the field)`);
      continue;
    }
    const lock = e.id != null && lockError && perId.has(e.id) ? lockError(perId.get(e.id), { [e.field]: e.before }) : null;
    if (lock) {
      error.push(`${who}: ${lock}`);
      continue;
    }
    let measure;
    if (e.id == null && e.pid == null && e.focus === true) {
      measure = focus;
      focusAffected = true;
    } else if (e.id != null) {
      measure = perId.get(e.id);
      if (!measure) {
        // An archived task (lib/queueArchive.js) is read-only: said as such, not as gone.
        error.push(
          queue?.archived?.[e.id] !== undefined
            ? `${e.id}: archived (${queue.archived[e.id]}, read-only), so this change cannot be undone`
            : `${e.id}: no longer exists in the queue`,
        );
        continue;
      }
    } else if (e.pid != null) {
      measure = register[e.pid] ?? {};
      register[e.pid] = measure;
      pids.add(e.pid);
    } else {
      error.push('the entry has a change without id or pid');
      continue;
    }
    if (!equalValue(measure[e.field], e.after)) {
      error.push(
        `${who} ${e.field} has changed since (now ${valueText(measure[e.field])}, the entry set ${valueText(e.after)})`,
      );
      continue;
    }
    if (e.before == null) delete measure[e.field];
    else measure[e.field] = cloneJson(e.before);
    if (e.id != null) {
      affected.add(e.id);
      if (e.field === 'batched') batchedAffected.add(e.id);
    }
  }
  // A project the entry created disappears again when all fields are rolled back.
  const removed = [...pids].filter((pid) => !Object.keys(register[pid]).length);
  for (const pid of removed) delete register[pid];
  if (!error.length) {
    for (const pid of pids) {
      if (removed.includes(pid)) continue;
      const r = newRegister({}, { [pid]: register[pid] }, queue.areas);
      error.push(...r.error);
    }
    for (const o of tasks) {
      if (removed.includes(o.project))
        error.push(`${o.id} uses the project ${o.project}, which undo would remove`);
    }
    for (const id of affected) {
      const o = perId.get(id);
      for (const f of validateNewField(o, register, { stringProject: true }))
        error.push(`${id}: ${f}`);
      if (o.parked && o.status !== 'waiting' && o.status !== 'proposed' && o.status !== 'review')
        error.push(`${id}: status ${o.status} (only waiting and proposed can be parked)`);
      if (batchedAffected.has(id))
        for (const f of batchedError(o, tasks, queue.resolved)) error.push(`${id}: ${f}`);
    }
    if (entry.action === 'batch pack')
      for (const id of affected) {
        const o = perId.get(id);
        // The next pulse would pack them again: they stay in the batch queue until someone packs them (logic/batch.js).
        if (o.batched && o.status === 'waiting') o.pack_undone = now;
        if (o.status !== 'cancelled') continue;
        const waits = tasks.filter((x) => (x.depends_on ?? []).includes(id) && x.status !== 'done' && x.status !== 'cancelled').map((x) => x.id);
        if (waits.length) error.push(`${id}: ${waits.join(', ')} depends on it now, so the pack cannot be undone`);
      }
  }
  if (error.length) return { error, entry };
  if (show) return { error: [], entry, show: true };
  queue.tasks = (queue.tasks ?? []).map((o) => (affected.has(o.id) ? perId.get(o.id) : o));
  if (pids.size) queue.projects = register;
  if (focusAffected) {
    if (!Array.isArray(focus.history) || !focus.history.length) delete focus.history;
    queue.focus = focus;
  }
  entry.undone = { at: now, by: String(by ?? '').trim() || 'unknown' };
  return { error: [], entry };
}

/**
 * Optimistic concurrency (`--expect-changed <iso>`): null when the queue has not changed after the time the board (or another
 * caller) previewed, otherwise the error text. Called under the lock.
 */
function expectCheck(queue, expectValue) {
  if (expectValue == null) return null;
  const f = Date.parse(String(expectValue));
  if (!Number.isFinite(f))
    return `invalid --expect-changed ${expectValue} (ISO time, e.g. the field changed in /api/state)`;
  const e = Date.parse(String(queue?.changed ?? ''));
  if (Number.isFinite(e) && e > f)
    return (
      `the queue was changed ${queue.changed}, after ${expectValue} which the preview was built on. ` +
      'Get the queue again and review the change again.'
    );
  return null;
}

/**
 * Block move (queue.mjs ranger): moves tasks together to the top (`top`), the bottom (`bottom`), right above (`over: id`)
 * or right below (`under: id`) another, WITHIN the focus stage, and keeps their mutual order. Computes
 * new `priority_bonus` (generalization of queueBoard.boostBonus): the block is spread evenly between the neighbors, or
 * RANK_STEP past the neighbor at the top/bottom. If the block is in several stages, each part is moved within its stage (top/bottom);
 * over/under requires that all are in the reference's stage. Only waiting and proposed.
 * @returns {{ error: string[], changes?: Record<string, number|null>, warnings?: string[] }}
 */
function rankBlock(queue, ids, space = {}, now = Date.now()) {
  const error = [];
  const list = [...new Set(ids ?? [])];
  if (!list.length) error.push('ranger <id> … --top|--bottom|--over <id>|--under <id>');
  const selected = ['top', 'bottom', 'over', 'under'].filter((k) => space?.[k]);
  if (selected.length !== 1) error.push('choose one of --top, --bottom, --over <id> and --under <id>');
  const tasks = queue.tasks ?? [];
  const register = queue.projects ?? {};
  const perId = new Map(tasks.map((o) => [o.id, o]));
  const canBeRanked = (o) => o.status === 'waiting' || o.status === 'proposed';
  for (const id of list) {
    const o = perId.get(id);
    if (!o || isExternalRow(o)) error.push(`unknown task ${id}`);
    else if (!canBeRanked(o))
      error.push(`${id}: status ${o.status} (only waiting and proposed can be ranked)`);
  }
  const ref = space?.over ?? space?.under ?? null;
  if (ref && selected.length === 1) {
    const r = perId.get(ref);
    if (!r || isExternalRow(r)) error.push(`unknown task ${ref}`);
    else if (list.includes(ref)) error.push(`${ref} is in the block itself`);
    else if (!canBeRanked(r)) error.push(`${ref}: status ${r.status} (is not ranked)`);
  }
  if (error.length) return { error };
  const k = rankingContext(queue, now);
  const rank = new Map();
  const ra = (o) => {
    if (!rank.has(o.id)) rank.set(o.id, ranking(o, queue, k));
    return rank.get(o.id);
  };
  const without = (o) => score({ ...o, priority_bonus: 0 }, tasks, now, register);
  const block = list
    .map((id) => perId.get(id))
    .map((o) => ({ o, r: ra(o) }))
    .sort(compareRanking);
  const perStep = new Map();
  for (const x of block) {
    if (!perStep.has(x.r.stage)) perStep.set(x.r.stage, []);
    perStep.get(x.r.stage).push(x);
  }
  if (ref) {
    const t = ra(perId.get(ref)).stage;
    const outside = block.filter((x) => x.r.stage !== t).map((x) => x.o.id);
    if (outside.length)
      return {
        error: [
          `${outside.join(', ')} is in another step than ${ref}; ranger only moves within the step (edit the focus to move between steps)`,
        ],
      };
  }
  const inBlock = new Set(list);
  const changes = {};
  const warnings = [];
  for (const [stage, parts] of perStep) {
    const others = tasks
      .filter(
        (o) => !inBlock.has(o.id) && !isExternalRow(o) && canBeRanked(o) && ra(o).stage === stage,
      )
      .map((o) => ({ o, r: ra(o) }))
      .sort(compareRanking);
    let high = null;
    let low = null;
    if (space.top) low = others.length ? others[0].r.score : null;
    else if (space.bottom) high = others.length ? others[others.length - 1].r.score : null;
    else {
      const i = others.findIndex((x) => x.o.id === ref);
      if (space.over) {
        low = others[i].r.score;
        high = i > 0 ? others[i - 1].r.score : null;
      } else {
        high = others[i].r.score;
        low = i < others.length - 1 ? others[i + 1].r.score : null;
      }
    }
    const n = parts.length;
    if (high != null && low != null && high - low < 0.02 * (n + 1))
      warnings.push(
        `too little room between the neighbors (${high} and ${low} score); the block may end up tied with a neighbor (id then decides)`,
      );
    parts.forEach((x, j) => {
      let measure;
      if (high == null && low == null) return; // no others in the stage: the order is already correct
      if (high == null) measure = low + RANK_STEP * (n - j);
      else if (low == null) measure = high - RANK_STEP * (j + 1);
      else measure = low + ((high - low) * (n - j)) / (n + 1);
      const t = round2(measure - without(x.o));
      changes[x.o.id] = Math.abs(t) < 0.005 ? null : t;
    });
  }
  return { error: [], changes, warnings };
}

module.exports = {
  parkedValue,
  editMany,
  CHANGELOG_MAX,
  UNDO_BLOCKED,
  RANK_STEP,
  cloneJson,
  equalValue,
  bulkDiff,
  diffLines,
  logChange,
  lastUndoable,
  undoEntry,
  groupLogged,
  expectCheck,
  rankBlock,
};
