// =============================================================
// logic/focus.js: writing the focus period, evaluating done focus stages, and areas and parking.
//
// setFocus, removeFocus, saveFocusPlan and focusStatus; focusProgress (planned, done, left, added after the start and
// removed since the focus was set); evaluateFocusStep, focusWithoutDone, cleanFocus and the rest
// texts (done stages are evaluated and taken out); focusEnd, syncFocusEnd and focusEndLine (what happens when the focus
// has ended: the record finished_at and the owner question, see "When the focus has ended" in ranking.js); setArea, areaOverview, park and proceed (`continue`; a task in review is held,
// the rule in logic/reviewHold.js). How the focus
// changes the order lives in logic/ranking.js.
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/select.js.
// Tested in lib/__tests__/queueFocus.test.ts and queueBoardPlan.test.ts (through queueLogic.js).
// =============================================================

const { PID_PATTERN, estimate, utcText, isExternalRow, isBatched, openTask, openQuestion } = require('./base.js');
const { projectFor, projectPaused, projectOverview, withIndex } = require('./projects.js');
const { blockerParts, blockers, claimConflict, claimConflictParts, locksMode, isAutoPark } = require('./conflicts.js');
const {
  WITHOUT_AREA, OLD_WITHOUT_AREA, FOCUS_REST, FOCUS_MAX_TEXT, areaFor, parseStep, stepMatch, ownStep, parkedNow, rankingContext,
  focusSpace, parseToDate, stepTitle, focusText, focusApplies, focusRanEmpty, focusContinues, focusEndQuestionId,
  FOCUS_END_CHOICES, focusRestDefault,
} = require('./ranking.js');
const { cloneJson, equalValue, logChange } = require('./edit.js');
const { setQuestion } = require('./questions.js');
const RH = require('./reviewHold.js');

/**
 * The one focus step limit (QA-1c Q12): `focus set` (setFocus), `focus add` (addFocusStep) and the board's plan save
 * (saveFocusPlan, also the board's previews, which run the same functions on a copy) all refuse a focus with more steps
 * than this, with the same message. It is a sanity cap against a runaway script or a pasted list, not a setting: an
 * owner who runs hundreds of task steps is far below it, and a larger group belongs in one broader step. Before, only
 * the board's save refused more than 50 steps, so a focus built with `focus add` past 50 could no longer be saved from
 * the board.
 */
const FOCUS_STEPS_MAX = 500;
const FOCUS_STEPS_ERROR =
  `a focus can have at most ${FOCUS_STEPS_MAX} steps; ` +
  'put a large group in one broader step (area:<oid>, project:<pid> or feature:<pid>/<name>)';

// ---- What the focus held when it was set (FLOW-BOARD-1) -------------------------------------------------------------
//
// Information only: nothing here changes what starts, and nothing asks. Three fields in queue.focus:
//   planned     the ids of the approved, open tasks in the steps when the focus was set (setFocus writes it once). A focus
//               from before this field has none, and then there are no figures at all, never a guess.
//   grown       the ids of the tasks added after that which are done. Written before a step leaves the focus and when it is
//               cleaned, since a done task in a step that is gone (or an archived one) can no longer be matched to a step.
//   step_from   { <step>: ISO time } for a step added later (focus add), so work finished in it before then is not counted.
// `grown` and `step_from` are stamps like finished_at, not changelog changes: an undo of a step change stays possible.
// A task dragged along as a dependency is not counted: it comes and goes with the task that waits on it.

/** Is the task approved, open work in one of the focus steps? */
const inFocusNow = (o, queue) =>
  openTask(o) && o.status !== 'proposed' && !isExternalRow(o) && ownStep(o, queue) != null;

/** The ids added after the start that are done: those in `grown`, and those the steps show now. Pure. */
function grownDone(queue) {
  const f = queue.focus;
  const planned = new Set(f.planned);
  const out = new Set((Array.isArray(f.grown) ? f.grown : []).filter((id) => !planned.has(id)));
  /** Was the task done after this time? False for a time that is missing or cannot be read. */
  const doneAfter = (o, from) => {
    const [at, start] = [o.done, from].map((x) => Date.parse(x ?? '')); // node-safety-ok: both are checked on the next line
    return Number.isFinite(at) && Number.isFinite(start) && at > start;
  };
  for (const o of queue.tasks ?? []) {
    if (!o || o.status !== 'done' || isExternalRow(o) || planned.has(o.id) || !doneAfter(o, f.from)) continue;
    const step = ownStep(o, queue);
    if (step != null && doneAfter(o, f.step_from?.[f.order[step]] ?? f.from)) out.add(o.id);
  }
  return [...out];
}

/** { grown } for a focus with a start and done tasks added after it, or {} (the field is never written empty). Pure. */
function grownField(queue) {
  if (!Array.isArray(queue?.focus?.planned)) return {};
  const grown = grownDone(queue);
  return grown.length ? { grown } : {};
}

/**
 * How the focus moved since it was set: planned = done + left + removed, and `added` is what came after the start (open or
 * done). An archived task counts by its end state (queue.archived). Removed: cancelled, gone from the queue, or no longer
 * in any step. Null for a focus without a start (set before FLOW-BOARD-1). Pure.
 * @returns {{ planned: number, done: number, left: number, added: number, removed: number, text: string } | null}
 */
function focusProgress(queue) {
  const f = queue?.focus;
  if (!Array.isArray(f?.planned)) return null;
  const perId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  const statusOf = (id) => perId.get(id)?.status ?? queue.archived?.[id] ?? null;
  const planned = new Set(f.planned);
  let done = 0;
  let left = 0;
  for (const id of planned) {
    if (statusOf(id) === 'done') done += 1;
    else if (perId.has(id) && inFocusNow(perId.get(id), queue)) left += 1;
  }
  const added = new Set(grownDone(queue).filter((id) => statusOf(id) === 'done'));
  for (const o of perId.values()) if (!planned.has(o.id) && inFocusNow(o, queue)) added.add(o.id);
  const out = { planned: planned.size, done, left, added: added.size, removed: planned.size - done - left };
  return {
    ...out,
    text: `planned ${out.planned}, done ${done}, left ${left}, added after the start ${out.added}, removed ${out.removed}`,
  };
}

/**
 * Sets the focus (queue.mjs focus set). input: { order: [stage], rest?, to?, name?, drag_with_dependencies?, set_by?,
 * continue_when_empty? } (continue_when_empty: true/false for this focus; left out = the default, off; rest left out =
 * fill, B22). An open owner question about the previous focus having ended is dropped.
 * Everything is validated before anything is changed. Warnings (not errors): stages without open tasks, paused projects in a stage, and
 * a focus that gives zero ready tasks now. Changes `queue` only when the error list is empty.
 * @returns {{ error: string[], warnings: string[], focus?: object }}
 */
function setFocus(queue, input, now = new Date().toISOString()) {
  const error = [];
  const warnings = [];
  const nowMs = Date.parse(now);
  const raw = Array.isArray(input?.order) ? input.order : [];
  if (!raw.length)
    error.push(
      'focus needs at least one step (area:<oid>, project:<pid>, feature:<pid>/<name> or task:<id>)',
    );
  const order = [];
  // The shared step limit is checked on the raw list first, so a runaway list is not parsed step by step.
  if (raw.length > FOCUS_STEPS_MAX) return { error: [FOCUS_STEPS_ERROR], warnings };
  for (const t of raw) {
    const r = parseStep(t, queue);
    if ('error' in r) error.push(r.error);
    else if (order.includes(r.stage)) error.push(`${r.stage} appears more than once`);
    else order.push(r.stage);
  }
  // B22: a rest left out is fill (focusRestDefault); an explicit rest wins.
  const rest = input?.rest ?? focusRestDefault();
  if (!FOCUS_REST.includes(rest)) error.push(`rest must be ${FOCUS_REST.join(' or ')}`);
  let to = null;
  if (input?.to != null && input.to !== '') {
    to = parseToDate(input.to);
    if (!to) error.push(`invalid date ${input.to} (use YYYY-MM-DD or ISO time)`);
    else if (Date.parse(to) <= nowMs) error.push(`end date ${input.to} has passed`);
  }
  const name = input?.name == null ? null : String(input.name).trim();
  if (name != null && name.length > FOCUS_MAX_TEXT)
    error.push(`name can be at most ${FOCUS_MAX_TEXT} characters`);
  if (input?.drag_with_dependencies != null && typeof input.drag_with_dependencies !== 'boolean')
    error.push('drag_with_dependencies must be true/false');
  const continueWhenEmpty = input?.continue_when_empty;
  if (continueWhenEmpty != null && typeof continueWhenEmpty !== 'boolean')
    error.push('continue_when_empty must be true/false (or left out: the default, off)');
  // How many of the stages the plan view shows in "Now" (the rest of the stages sit in "Next"). View only;
  // the order is the same. If the field is missing, "Now" is the first stage.
  const nowCount = input?.now_count == null ? null : Number(input.now_count);
  if (
    nowCount != null &&
    (!Number.isInteger(nowCount) || nowCount < 1 || nowCount > Math.max(order.length, 1))
  )
    error.push(`now_count must be an integer from 1 to ${Math.max(order.length, 1)}`);
  if (error.length) return { error, warnings };

  const focus = {
    ...(name ? { name } : {}),
    from: now,
    to,
    order,
    ...(nowCount != null ? { now_count: nowCount } : {}),
    rest,
    drag_with_dependencies: input?.drag_with_dependencies !== false,
    ...(typeof continueWhenEmpty === 'boolean' ? { continue_when_empty: continueWhenEmpty } : {}),
    ...(input?.set_by ? { set_by: String(input.set_by).slice(0, FOCUS_MAX_TEXT) } : {}),
    // The history of stages taken out (cleanFocus) is carried over when the focus is set again.
    ...(Array.isArray(queue.focus?.history) && queue.focus.history.length
      ? { history: queue.focus.history }
      : {}),
  };
  // The warnings are computed on a copy with the new focus, so the queue is not changed before everything is ready.
  const trial = { ...queue, focus };
  focus.planned = (queue.tasks ?? []).filter((o) => inFocusNow(o, trial)).map((o) => o.id);
  const register = queue.projects ?? {};
  const opened = (queue.tasks ?? []).filter(
    (o) => openTask(o) && o.status !== 'proposed' && !isExternalRow(o),
  );
  order.forEach((t, i) => {
    const match = opened.filter((o) => stepMatch(o, t, trial) > 0);
    if (!match.length) warnings.push(`step ${i + 1} (${t}) has no open tasks`);
    const pausedOnes = [
      ...new Set(
        match.filter((o) => projectPaused(o, register)).map((o) => projectFor(o, register)),
      ),
    ];
    for (const pid of pausedOnes)
      warnings.push(`the project ${pid} in step ${i + 1} is paused (pause takes precedence over focus)`);
  });
  const status = focusStatus(trial, { now: nowMs });
  if (status.active && status.readyOnes === 0)
    warnings.push('the focus gives no ready tasks now (see ravenseat focus)');
  queue.focus = focus;
  dropFocusEndQuestions(queue);
  return { error: [], warnings, focus };
}

/** Removes the focus (queue.mjs focus off). Returns the old one, or null. Drops an open "focus ended" question. */
function removeFocus(queue) {
  const oldOne = queue.focus ?? null;
  delete queue.focus;
  dropFocusEndQuestions(queue);
  return oldOne;
}

// ---- Adding or taking out one step (B20) ----------------------------------------------------------------------------
//
// `queue.mjs focus add <step|id> [--at <n>]` and `focus remove <step|id>` change the list in place, so the owner never
// writes the whole list again to add or drop one step. Each change is ONE changelog entry with `focus: true` changes
// (order, now_count, history), the same form cleanFocus writes, so queue.mjs undo takes it back. The rest of the focus
// (name, rest, to, from) is kept as it is.

/**
 * Writes a new order (and now_count) into the focus, with one focus.history row and one changelog entry. Then the
 * "focus ended" record and question are brought in step (syncFocusEnd): a new step can give an ended focus work again,
 * and taking out the last open step can end it.
 * @returns {object|null} the changelog entry
 */
function changeFocusSteps(queue, after, { by, now, action, rows }) {
  const who = String(by ?? '').trim() || 'unknown';
  const f = queue.focus;
  const next = {
    ...after,
    // One history row per step added or taken out (B21: several steps can go in with one change).
    history: [
      ...(Array.isArray(f.history) ? f.history : []),
      ...rows.map((row) => ({ at: now, by: who, ...row })),
    ].slice(-FOCUS_HISTORY_MAX),
  };
  const changes = [];
  for (const field of ['order', 'now_count', 'history'])
    if (Object.hasOwn(next, field) && !equalValue(f[field], next[field]))
      changes.push({
        focus: true,
        field,
        before: cloneJson(f[field] ?? null),
        after: cloneJson(next[field]),
      });
  // The stamps of what was added after the start (not in the changelog, see focusProgress).
  const added = Array.isArray(f.planned) ? rows.filter((row) => row.action === 'added') : [];
  queue.focus = {
    ...f,
    ...next,
    ...grownField(queue),
    ...(added.length ? { step_from: { ...f.step_from, ...Object.fromEntries(added.map((row) => [row.stage, now])) } } : {}),
  };
  const entry = logChange(queue, { by: who, action, changes, now });
  syncFocusEnd(queue, { now });
  return entry;
}

/**
 * Adds one step, or several (B21: the board's Selection), to the focus (queue.mjs focus add). `raw` is any form
 * parseStep reads, so a bare task id is `task:<id>`, or a list of them. Several steps go in together at one place, in
 * the given order, as ONE changelog entry (one undo takes all of them back). `at` is the 1-based place in the list
 * (default: last). A step already in the list is skipped and named in `skipped`; when every step is already there the
 * add is a no-op with a message. Refused, with nothing changed: no focus set (focus set starts one), an unknown step or
 * task id (one is enough), and `at` outside 1 to n+1. Warns (not an error) for a step with no open tasks.
 * @returns {{ error: string[], warnings: string[], stage?: string, stages?: string[], skipped?: string[],
 *   index?: number, noop?: boolean, message?: string, entry?: object|null }}
 */
function addFocusStep(queue, raw, { at = null, by = null, now = new Date().toISOString() } = {}) {
  if (!queue?.focus?.order?.length)
    return {
      error: ['no focus set: start one with ravenseat focus set <step> [<step> ...]'],
      warnings: [],
    };
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length) return { error: ['focus add needs a step'], warnings: [] };
  const order = queue.focus.order;
  // More new steps than the limit can never fit: refused before they are parsed (the exact count is checked below).
  if (list.length > FOCUS_STEPS_MAX) return { error: [FOCUS_STEPS_ERROR], warnings: [] };
  const error = [];
  const stages = [];
  const skipped = [];
  for (const one of list) {
    const r = parseStep(one, queue);
    if ('error' in r) error.push(r.error);
    else if (order.includes(r.stage)) {
      if (!skipped.includes(r.stage)) skipped.push(r.stage);
    } else if (!stages.includes(r.stage)) stages.push(r.stage);
  }
  if (error.length) return { error, warnings: [] };
  if (!stages.length) {
    const there = order.indexOf(skipped[0]);
    return {
      error: [],
      warnings: [],
      stage: skipped[0],
      stages: [],
      skipped,
      index: there,
      noop: true,
      message:
        skipped.length === 1
          ? `${skipped[0]} is already step ${there + 1} in the focus: nothing changed`
          : `${skipped.join(', ')} are already in the focus: nothing changed`,
      entry: null,
    };
  }
  // The shared step limit on the focus as it would be (the steps already there are skipped, so they do not count twice).
  if (order.length + stages.length > FOCUS_STEPS_MAX) return { error: [FOCUS_STEPS_ERROR], warnings: [] };
  let index = order.length;
  if (at != null) {
    const n = Number(at);
    if (String(at).trim() === '' || !Number.isInteger(n) || n < 1 || n > order.length + 1)
      return {
        error: [`--at must be a whole number from 1 to ${order.length + 1} (got ${at})`],
        warnings: [],
      };
    index = n - 1;
  }
  const after = { order: [...order.slice(0, index), ...stages, ...order.slice(index)] };
  // now_count keeps the same steps in "Now": steps put in front of the limit move it down by as many.
  const nowCount = queue.focus.now_count;
  if (nowCount != null && index < nowCount) after.now_count = nowCount + stages.length;
  const warnings = [];
  const opened = (queue.tasks ?? []).filter((o) => openTask(o) && o.status !== 'proposed' && !isExternalRow(o));
  stages.forEach((stage, i) => {
    if (!opened.some((o) => stepMatch(o, stage, queue) > 0))
      warnings.push(`step ${index + i + 1} (${stage}) has no open tasks`);
  });
  const entry = changeFocusSteps(queue, after, {
    by,
    now,
    action: 'focus add',
    rows: stages.map((stage) => ({ action: 'added', stage, title: stepTitle(stage, queue) })),
  });
  return { error: [], warnings, stage: stages[0], stages, skipped, index, entry };
}

/**
 * Takes one step out of the focus (queue.mjs focus remove). `raw` is the saved form (so a step whose project or task
 * is gone can still be removed), a bare task id (`task:<id>` when that step is in the list), or any form parseStep
 * reads. Refused, with nothing changed: no focus, a step that is not in the list, and the last step (a focus without
 * steps means no focus, and that is `focus off`, as cleanFocus never takes out the last step either).
 * @returns {{ error: string[], stage?: string, index?: number, entry?: object|null }}
 */
function removeFocusStep(queue, raw, { by = null, now = new Date().toISOString() } = {}) {
  if (!queue?.focus?.order?.length) return { error: ['no focus set: there is no step to remove'] };
  const order = queue.focus.order;
  const s = String(raw ?? '').trim();
  let stage = order.includes(s) ? s : null;
  if (!stage && s && !s.includes(':') && order.includes(`task:${s}`)) stage = `task:${s}`;
  if (!stage) {
    const r = parseStep(s, queue);
    if (!('error' in r) && order.includes(r.stage)) stage = r.stage;
    else
      return {
        error: [
          `${'error' in r ? s || '(empty)' : r.stage} is not in the focus (the steps: ${order.join(', ')})`,
        ],
      };
  }
  if (order.length === 1)
    return {
      error: [
        `${stage} is the last step: a focus needs at least one step (ravenseat focus off removes the focus)`,
      ],
    };
  const index = order.indexOf(stage);
  const after = { order: order.filter((x) => x !== stage) };
  const nowCount = queue.focus.now_count;
  if (nowCount != null && index < nowCount)
    after.now_count = Math.min(Math.max(nowCount - 1, 1), after.order.length);
  const title = stepTitle(stage, queue);
  const entry = changeFocusSteps(queue, after, {
    by,
    now,
    action: 'focus remove',
    rows: [{ action: 'removed', stage, title }],
  });
  return { error: [], stage, index, entry };
}

/**
 * The old name of the step limit in one plan from the board, kept so callers that read it keep working. It is now the
 * shared limit (FOCUS_STEPS_MAX above), the same for set, add and the plan save.
 */
const FOCUS_PLAN_MAX = FOCUS_STEPS_MAX;
/**
 * At most this many pause changes (pause plus continue) in one plan from the board. A pause change names a project,
 * and every one must be in the register, so this stays a small cap of its own, apart from the step limit.
 */
const FOCUS_PAUSE_MAX = 50;

/**
 * Saves the plan view from the board (queue.mjs focus save) in ONE change, all or nothing:
 *   - focus: { order, now_count?, rest?, to?, name?, drag_with_dependencies?, set_by? } like setFocus;
 *     empty order = the focus is removed (like focus off); rest left out keeps the stored focus's rest (B22);
 *   - the "Waiting" column in the plan: `pause` (projects that are paused) and `continue` (taken off pause).
 * The pause changes are made before the focus is checked, so the warnings (paused projects in a stage, no ready ones) apply to the queue
 * as it will be. Changes `queue` only when the error list is empty.
 * @returns {{ error: string[], warnings: string[], focus?: object|null, removed?: boolean, paused?: string[],
 *   still?: string[] }}
 */
function saveFocusPlan(queue, input, now = new Date().toISOString()) {
  const error = [];
  const order = Array.isArray(input?.order) ? input.order : null;
  if (!order) error.push('order must be a list (empty = no focus)');
  const pause = Array.isArray(input?.pause) ? [...new Set(input.pause.map(String))] : [];
  const proceed = Array.isArray(input?.continue) ? [...new Set(input.continue.map(String))] : [];
  // The shared step limit (the same message as focus set and focus add), and the pause changes' own cap.
  if ((order?.length ?? 0) > FOCUS_STEPS_MAX) error.push(FOCUS_STEPS_ERROR);
  if (pause.length + proceed.length > FOCUS_PAUSE_MAX)
    error.push(`at most ${FOCUS_PAUSE_MAX} pause changes (pause and continue together) in one save`);
  const register = { ...(queue.projects ?? {}) };
  for (const pid of [...pause, ...proceed])
    if (!Object.hasOwn(register, pid))
      error.push(`unknown project ${pid} (only projects in the register can be paused)`);
  const both = pause.filter((pid) => proceed.includes(pid));
  if (both.length) error.push(`${both.join(', ')} appears in both pause and continue`);
  if (error.length) return { error, warnings: [] };

  const paused = [];
  const still = [];
  for (const pid of pause) {
    if (register[pid].pause === true) continue;
    register[pid] = { ...register[pid], pause: true };
    paused.push(pid);
  }
  for (const pid of proceed) {
    if (register[pid].pause !== true) continue;
    const p = { ...register[pid] };
    delete p.pause;
    register[pid] = p;
    still.push(pid);
  }
  // The trial: the same queue with the new register, so the warnings are computed on the queue as it will be.
  const trial = { ...queue, projects: register };
  let focus = null;
  let warnings = [];
  if (order.length) {
    // B22: a save without a rest edits the focus it replaces, so that focus keeps its stored rest; only when there is
    // none (a new focus) does setFocus take the default rest, fill. The board sends its choice explicitly.
    const keep = input?.rest == null && FOCUS_REST.includes(queue.focus?.rest) ? { rest: queue.focus.rest } : {};
    const s = setFocus(trial, { ...input, ...keep }, now);
    if (s.error.length) return { error: s.error, warnings: s.warnings };
    focus = s.focus;
    warnings = s.warnings;
  }
  const removed = !order.length && !!queue.focus;
  if (paused.length || still.length) queue.projects = register;
  if (focus) queue.focus = focus;
  else delete queue.focus;
  // setFocus ran on the trial copy, so the open "focus ended" question of the old focus is dropped here.
  dropFocusEndQuestions(queue);
  return { error: [], warnings, focus, removed, paused, still };
}

/**
 * Focus status for `focus`, `state` and `show`: what is in focus, what is ready, how many are pulled along,
 * and the warning when the period is over or the focus has nothing ready (with notice).
 * null when no focus is set.
 * @param {{ now?: number, canStart?: string[], context?: object }} [option]
 */
function focusStatus(queue, { now = Date.now(), canStart = null, context = null } = {}) {
  if (!queue?.focus) return null;
  const k = context ?? rankingContext(queue, now);
  const f = queue.focus;
  const name = f.name ? ` "${f.name}"` : '';
  const tasks = (queue.tasks ?? []).filter((o) => !isExternalRow(o));
  const out = {
    name: f.name ?? null,
    text: focusText(queue),
    order: f.order ?? [],
    rest: f.rest === 'fill' ? 'fill' : 'wait',
    to: f.to ?? null,
    active: k.applies,
    expired: k.expired,
    not_started: k.notStarted,
    in_focus: 0,
    readyOnes: 0,
    inProgress: 0,
    can_start: 0,
    dragged_with: k.dragged.size,
    per_step: (f.order ?? []).map((t) => ({ stage: t, waiting: 0, readyOnes: 0, min_left: 0 })),
    ownerQuestion: [],
    notice: null,
    // When the focus has ended (every stage done, or the period over): whether the queue continues, and why.
    finished: k.finished === true,
    halted: k.halted === true,
    continue_when_empty: focusContinueInfo(queue),
    finished_at: f.finished_at ?? null,
    // FLOW-BOARD-1: planned, done, left, added after the start and removed; null for a focus set before it was kept.
    progress: focusProgress(queue),
  };
  if (k.expired) {
    out.notice = k.halted
      ? `Focus period${name} is over (until ${utcText(f.to)}): queue paused, nothing starts. ${focusEndHow(queue)}`
      : `Focus period${name} is over (until ${utcText(f.to)}). The queue is ranked as without focus ` +
        `(continue when empty: on, ${out.continue_when_empty.from}): ravenseat focus set … or ravenseat focus off.`;
    return out;
  }
  if (!k.applies) return out;
  if (k.finished) {
    out.notice = k.halted
      ? `Focus${name} is done: nothing left in the steps. Queue paused, nothing starts. ${focusEndHow(queue)}`
      : `Focus${name} is done: nothing left in the steps. Continuing the regular queue ` +
        `(continue when empty: on, ${out.continue_when_empty.from}).`;
    return out;
  }
  const can = new Set(canStart ?? []);
  const sp = new Map();
  for (const o of tasks) {
    const p = focusSpace(o, k);
    if (p.step == null) continue;
    if (['running', 'review', 'picked'].includes(o.status)) {
      out.inProgress += 1;
      continue;
    }
    if (o.status !== 'waiting' || isBatched(o) || p.parked || p.paused) continue;
    const row = out.per_step[p.step];
    out.in_focus += 1;
    row.waiting += 1;
    row.min_left += estimate(o);
    if (blockers(o, queue.tasks ?? [], queue.resolved).length === 0) {
      out.readyOnes += 1;
      row.readyOnes += 1;
    }
    if (can.has(o.id)) out.can_start += 1;
    for (const s of openQuestion(o, queue.resolved)) sp.set(s, (sp.get(s) ?? 0) + 1);
  }
  out.ownerQuestion = [...sp.entries()]
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    .map(([s, n]) => ({ sp: s, tasks: n }));
  if (out.readyOnes === 0) {
    const first = out.ownerQuestion[0];
    const answer = first
      ? ` Answering ${first.sp} unlocks ${first.tasks} task(s) in focus.`
      : '';
    const rest =
      out.rest === 'wait'
        ? ' The rest waits, so free slots stay empty until the focus has ready work or is changed (ravenseat focus).'
        : ' The rest fills free slots (rest: fill).';
    out.notice =
      out.in_focus === 0 && out.inProgress === 0
        ? `Focus${name} is empty: nothing left in the steps.${rest}`
        : `Nothing ready in focus${name}${out.inProgress ? ` (${out.inProgress} in progress)` : ''}.${answer}${rest}`;
  }
  return out;
}

// ---- Done focus stages are evaluated and taken out ------------------------------------------------------------------
//
// The focus should only show stages that still have tasks in them. A stage is evaluated (evaluateFocusStep) to:
//   active           open tasks: waiting (also parked and paused ones), running, picked, review;
//   done-with-rests  0 open, but rests: batch queue tasks, proposals, tasks that ONLY wait on owner questions, and
//                    done tasks with QA still waiting on the owner. Each rest gets a suggestion, and the stage stays
//                    until they are settled;
//   done             0 open and 0 rests (also a stage that never had anything).
// cleanFocus takes out the stages with status done, records it in focus.history and in the changelog (changes with
// `focus: true`, undone with queue.mjs undo). The last stage is never taken out by itself: a focus without stages
// means "no focus" (everything in the queue can start), and that choice belongs to the owner (focus set … or focus off).
// Runs from queue.mjs focus clean, and automatically in receive, set <id> done|cancelled and fill. The board shows
// the queue as if the cleaning was done (focusWithoutDone), so done stages are never shown.

/** At most this many entries in focus.history (the oldest fall out). */
const FOCUS_HISTORY_MAX = 50;
/** The statuses that are open work in a stage (waiting is counted separately, see evaluateFocusStep). */
const FOCUS_OPEN_ACTIVE = new Set(['running', 'picked', 'review']);

/** The suggestion for what to do with a rest. */
function restSuggestion(type, o, sp = []) {
  if (type === 'batched')
    return `pack the batch queue (ravenseat batch pack ${o.id} … --id <new-id>, or ravenseat batch pack --auto)`;
  if (type === 'proposed')
    return `ask the owner for a yes on the proposal (ravenseat approve ${o.id}), otherwise cancel it`;
  if (type === 'question') return `owner question ${sp.join(', ')} unlocks it`;
  return 'QA with the owner (ravenseat qa)';
}

/**
 * Evaluates each focus stage. A task belongs to the stage it is dragged into, otherwise its own (the most specific,
 * ownStep). Pure function; changes nothing.
 * @returns {{ index: number, stage: string, title: string, open: number, ready: number, min_left: number,
 *   rests: { type: 'batched'|'proposed'|'question'|'qa', id: string, title: string|null, sp?: string[],
 *   suggestion: string }[], status: 'active'|'done-with-rests'|'done' }[]}
 */
function evaluateFocusStep(queue, now = Date.now()) {
  const order = queue?.focus?.order ?? [];
  const out = order.map((t, i) => ({
    index: i,
    stage: t,
    title: stepTitle(t, queue),
    open: 0,
    ready: 0,
    min_left: 0,
    rests: [],
    status: 'done',
  }));
  if (!out.length) return out;
  const tasks = queue.tasks ?? [];
  const k = rankingContext(queue, now);
  return withIndex(tasks, () => {
    for (const o of tasks) {
      if (!o || isExternalRow(o) || o.status === 'cancelled') continue;
      if (o.status === 'done' && o.qa_status !== 'waiting') continue;
      const step = k.dragged.get(o.id)?.stage ?? ownStep(o, queue);
      if (step == null) continue;
      const row = out[step];
      const rest = (type, sp) =>
        row.rests.push({
          type,
          id: o.id,
          title: o.title ?? null,
          ...(sp ? { sp } : {}),
          suggestion: restSuggestion(type, o, sp ?? []),
        });
      if (o.status === 'done') rest('qa');
      else if (o.status === 'proposed') rest('proposed');
      else if (o.status === 'waiting' && isBatched(o)) rest('batched');
      else if (o.status === 'waiting') {
        const h = blockerParts(o, tasks, queue.resolved);
        if (h.length && h.every((x) => x.type === 'question'))
          rest(
            'question',
            h.map((x) => x.sp),
          );
        else {
          row.open += 1;
          row.min_left += estimate(o);
          if (!h.length) row.ready += 1;
        }
      } else if (FOCUS_OPEN_ACTIVE.has(o.status)) row.open += 1;
    }
    for (const row of out)
      row.status = row.open ? 'active' : row.rests.length ? 'done-with-rests' : 'done';
    return out;
  });
}

/**
 * The focus without the stages with status done (pure; does not change `queue`). The first stage is kept when all
 * are done (see the top of the section). `now_count` (the plan view's "Now") is lowered by the stages taken out in
 * front of the limit.
 * @returns {{ evaluation: object[], focus: object|null, taken_out: object[], kept: object|null }} focus = null when
 *   nothing is taken out
 */
function focusWithoutDone(queue, now = Date.now()) {
  const evaluation = evaluateFocusStep(queue, now);
  const done = evaluation.filter((t) => t.status === 'done');
  let kept = null;
  let out = done;
  if (done.length && done.length === evaluation.length) {
    kept = done[0];
    out = done.slice(1);
  }
  if (!out.length) return { evaluation, focus: null, taken_out: [], kept };
  const gone = new Set(out.map((t) => t.index));
  const f = queue.focus;
  // grownField: the board draws this focus without writing it, so the done tasks of the steps taken out go with it.
  const focus = { ...f, ...grownField(queue), order: f.order.filter((_, i) => !gone.has(i)) };
  if (f.now_count != null) {
    const before = out.filter((t) => t.index < f.now_count).length;
    focus.now_count = Math.min(Math.max(f.now_count - before, 1), focus.order.length);
  }
  return { evaluation, focus, taken_out: out, kept };
}

/**
 * Takes out the done focus stages (queue.mjs focus clean, and automatically in receive, set and fill). Each removal
 * is recorded in focus.history ({ at, by, action: 'taken out', stage, title }) and as one entry in the changelog, so
 * queue.mjs undo works. `dry` computes without changing anything.
 * @returns {{ evaluation: object[], taken_out: { stage: string, title: string }[], with_rests: object[],
 *   kept: object|null, changes: object[], entry: object|null }}
 */
function cleanFocus(queue, { by = null, now = new Date().toISOString(), dry = false } = {}) {
  const empty = {
    evaluation: [],
    taken_out: [],
    with_rests: [],
    kept: null,
    changes: [],
    entry: null,
    end: null,
  };
  if (!queue?.focus?.order?.length) {
    // No focus: an open "focus ended" question about an old focus is dropped (not in a dry run).
    empty.end = dry ? focusEnd(queue, Date.parse(now)) : syncFocusEnd(queue, { now });
    empty.end_line = focusEndLine(queue, empty.end);
    return empty;
  }
  const r = focusWithoutDone(queue, Date.parse(now));
  const answer = {
    evaluation: r.evaluation,
    taken_out: r.taken_out.map((t) => ({ stage: t.stage, title: t.title })),
    with_rests: r.evaluation.filter((t) => t.status === 'done-with-rests'),
    kept: r.kept,
    changes: [],
    entry: null,
    end: null,
  };
  // What happens when the focus has ended (the record and the owner question). Dry: computed on a copy.
  const endAfter = (cleaned) => {
    if (!dry) return syncFocusEnd(queue, { now });
    const trial = cloneJson(queue);
    if (cleaned) trial.focus = cleaned;
    return focusEnd(trial, Date.parse(now));
  };
  if (!r.focus) {
    // Every done task is stamped while its step is still here, so one that is archived later stays counted.
    if (!dry) Object.assign(queue.focus, grownField(queue));
    answer.end = endAfter(null);
    answer.end_line = focusEndLine(queue, answer.end);
    return answer;
  }
  const who = String(by ?? '').trim() || 'unknown';
  const history = [
    ...(Array.isArray(queue.focus.history) ? queue.focus.history : []),
    ...answer.taken_out.map((t) => ({ at: now, by: who, action: 'taken out', ...t })),
  ].slice(-FOCUS_HISTORY_MAX);
  const after = { ...r.focus, history };
  for (const field of ['order', 'now_count', 'history'])
    if (!equalValue(queue.focus[field], after[field]))
      answer.changes.push({
        focus: true,
        field,
        before: cloneJson(queue.focus[field] ?? null),
        after: cloneJson(after[field] ?? null),
      });
  if (dry) {
    answer.end = endAfter(after);
    answer.end_line = focusEndLine({ ...queue, focus: after }, answer.end);
    return answer;
  }
  queue.focus = after;
  answer.entry = logChange(queue, { by: who, action: 'focus clean', changes: answer.changes, now });
  answer.end = endAfter(after);
  answer.end_line = focusEndLine(queue, answer.end);
  return answer;
}

// ---- When the focus has ended --------------------------------------------------------------------------------------
//
// The rule is in ranking.js ("When the focus has ended"). Here: the state for the commands (focusEnd), the record and
// the owner question, kept in step with the state (syncFocusEnd, run by cleanFocus, so in fill, receive, set and focus
// clean), and the one line fill and the others print (focusEndLine).
//   focus.finished_at   the time the queue first saw the focus ended (cleared when the focus gets work again). A
//                       status stamp like triage_asked: not in the changelog. A focus that was never set has no focus.
//   question            ONE owner question per focus, id focusEndQuestionId (from focus.from), with FOCUS_END_CHOICES,
//                       only while the queue is paused. It shows in "Waiting on you". Repeated fills never add a
//                       second one; an unanswered one is dropped when the pause is over (new focus, focus off, new
//                       work in a stage, or the setting turned on). An answered one stays (the decision is kept).

/** Where the setting comes from, in words: "this focus", "default" or "owner answer". */
function focusContinueInfo(queue) {
  const c = focusContinues(queue);
  const from =
    c.source === 'focus'
      ? 'this focus'
      : c.source === 'answer'
        ? `owner answer ${focusEndQuestionId(queue?.focus)}`
        : 'default';
  return {
    on: c.on,
    setting: c.setting,
    source: c.source,
    from,
    setting_from: c.settingSource === 'focus' ? 'this focus' : 'default',
  };
}

/** How to continue while the queue is paused after the focus ended. */
function focusEndHow(queue) {
  const id = focusEndQuestionId(queue?.focus);
  return (
    'Continue: ravenseat focus set … (a new focus), ravenseat focus off, answer the owner question ' +
    `${id} (ravenseat resolve ${id} --choice 2 continues the regular queue), or set the next focus with ` +
    '--continue-when-empty on.'
  );
}

/**
 * The state when the focus has ended (pure; changes nothing).
 *   none        no focus;
 *   active      the focus has work (or has not started yet);
 *   paused      it ended and the queue does not continue (nothing starts);
 *   continuing  it ended and the queue continues (the setting is on, or the owner answered "Continue").
 * @returns {{ state: 'none'|'active'|'paused'|'continuing', reason: 'done'|'expired'|null, question: string|null,
 *   created: boolean, source: 'focus'|'config'|'answer'|null }}
 */
function focusEnd(queue, now = Date.now()) {
  const f = queue?.focus;
  if (!f?.order?.length) return { state: 'none', reason: null, question: null, created: false, source: null };
  const g = focusApplies(queue, now);
  const reason = g.expired ? 'expired' : g.applies && focusRanEmpty(queue) ? 'done' : null;
  const question = focusEndQuestionId(f);
  if (!reason) return { state: 'active', reason: null, question, created: false, source: null };
  const c = focusContinues(queue);
  const state = c.on ? 'continuing' : 'paused';
  const created = state === 'paused' && !queue.question?.[question];
  return { state, reason, question, created, source: c.source };
}

/**
 * Drops the open (unanswered) "focus ended" questions, except `keep`. An answered one stays: it is a decision.
 * @returns {string[]} the ids that were dropped
 */
function dropFocusEndQuestions(queue, keep = null) {
  const resolved = new Set(queue?.resolved ?? []);
  const drop = Object.keys(queue?.question ?? {}).filter(
    (id) => id.startsWith('focus-done-') && id !== keep && !resolved.has(id),
  );
  if (!drop.length) return [];
  const question = { ...queue.question };
  for (const id of drop) delete question[id];
  queue.question = question;
  return drop;
}

/**
 * Keeps the record and the owner question in step with focusEnd (changes `queue`; under the caller's lock): stamps
 * focus.finished_at when the focus has ended (clears it when it has work again), registers the ONE owner question while
 * the queue is paused (never a second one: the id is per focus), and drops an unanswered one when the pause is over.
 * @returns the focusEnd state, with `created` = the question was registered by this call
 */
function syncFocusEnd(queue, { now = new Date().toISOString() } = {}) {
  const e = focusEnd(queue, Date.parse(now));
  const f = queue?.focus;
  if (f) {
    if (e.reason && !f.finished_at) f.finished_at = now;
    else if (!e.reason && f.finished_at) delete f.finished_at;
  }
  dropFocusEndQuestions(queue, e.state === 'paused' ? e.question : null);
  if (e.created) {
    const name = f.name ? `"${f.name}"` : `(${(f.order ?? []).map((t) => stepTitle(t, queue)).join(', ')})`;
    const what = e.reason === 'expired' ? 'period is over' : 'is done';
    // The card (audit gap 4): the context says what ended and how much is ready outside the focus, and the
    // recommendation follows from it: continue when there is ready work, otherwise a new focus (nothing would start).
    const ready = (queue.tasks ?? []).filter(
      (o) =>
        o.status === 'waiting' &&
        !isExternalRow(o) &&
        !isBatched(o) &&
        !parkedNow(o, Date.parse(now)) &&
        blockers(o, queue.tasks ?? [], queue.resolved).length === 0,
    ).length;
    const readyText = ready ? `${ready} ${ready === 1 ? 'task is' : 'tasks are'} ready` : 'no task is ready';
    const [newFocus, goOn] = FOCUS_END_CHOICES;
    const s = setQuestion(
      queue,
      {
        [e.question]: {
          type: 'question',
          text:
            `Focus ${name} ${what}: set a new focus or continue the regular queue? The queue is paused until you ` +
            'choose. "Set a new focus": tell the orchestrator which areas, projects or features come next ' +
            '(ravenseat focus set ...). "Continue the regular queue": the rest of the queue starts by priority (a focus ' +
            'set with --continue-when-empty on continues by itself).',
          source: 'ravenseat focus (the focus ended)',
          choices: FOCUS_END_CHOICES,
          recommendation: ready ? goOn : newFocus,
          category: 'product',
          context:
            `The focus ${String(name).slice(0, 120)} ${e.reason === 'expired' ? 'ran out of time' : 'has no open work left'}, ` +
            `so the whole queue is paused: no task starts until you choose. Right now ${readyText} outside the focus.`,
          if_yes: ready
            ? `The rest of the queue starts by priority now (${ready} ready). A new focus can still be set later.`
            : 'You name the areas, projects or features that come next (ravenseat focus set ...); the queue starts on them.',
          if_no: ready
            ? 'Set a new focus: the queue stays paused until you name what comes next (ravenseat focus set ...).'
            : 'Continue the regular queue: nothing is ready outside the focus, so nothing starts until new work is added.',
        },
      },
      now,
    );
    if (s.error.length) return { ...e, created: false, error: s.error };
  }
  return e;
}

/** The one line about the end of the focus (fill, receive, set, focus clean), or null when the focus has not ended. */
function focusEndLine(queue, end) {
  if (!end || (end.state !== 'paused' && end.state !== 'continuing')) return null;
  const name = queue?.focus?.name ? ` "${queue.focus.name}"` : '';
  const what = end.reason === 'expired' ? 'period is over' : 'is done';
  if (end.state === 'continuing')
    return `Focus${name} ${what}: continuing the regular queue (continue when empty: on, ${focusContinueInfo(queue).from}).`;
  return (
    `Focus${name} ${what}: queue paused, fill starts nothing. ${focusEndHow(queue)}` +
    (end.created ? ` (Owner question ${end.question} registered: Waiting on you.)` : '')
  );
}

/** One rest in plain text: "SEC-1 proposed → ask the owner for a yes …". */
function restText(r) {
  return `${r.id} ${r.type}${r.sp ? ` (${r.sp.join(', ')})` : ''} → ${r.suggestion}`;
}

/** The suggestion per rest type in the short line (the one per rest is in focus evaluate). */
const REST_GROUP_SUGGESTION = {
  batched: 'pack the batch queue (ravenseat batch pack --auto)',
  proposed: 'ask the owner for a yes (ravenseat approve <id>) or cancel',
  question: 'the answer unlocks it',
  qa: 'QA with the owner (ravenseat qa)',
};

/** The rests grouped per type, short: "proposed 2 (SEC-1, SEC-2) → ask …; qa 1 (SK-2) → QA with the owner". */
function restGroupText(rests, maxId = 4) {
  const groups = new Map();
  for (const r of rests ?? []) {
    if (!groups.has(r.type)) groups.set(r.type, []);
    groups.get(r.type).push(r.sp ? `${r.id}: ${r.sp.join(', ')}` : r.id);
  }
  return [...groups]
    .map(([type, ids]) => {
      const show = ids.slice(0, maxId).join(', ');
      const more = ids.length > maxId ? `, +${ids.length - maxId}` : '';
      return `${type} ${ids.length} (${show}${more}) → ${REST_GROUP_SUGGESTION[type] ?? '?'}`;
    })
    .join('; ');
}

/**
 * The lines after a cleaning (queue.mjs focus clean and the automatic one in receive, set and fill): one per stage
 * taken out, one per stage that is done with rests (the rests and suggestions; the orchestrator puts them to the owner
 * at the end of the round), and one when the last stage is done and stays.
 */
function focusCleanLines(r) {
  const lines = [];
  const tnr = new Map((r?.evaluation ?? []).map((t) => [t.stage, t.index + 1]));
  for (const t of r?.taken_out ?? [])
    lines.push(
      `Focus step T${tnr.get(t.stage) ?? '?'} ${t.title} (${t.stage}) done and taken out (undo: ravenseat undo)`,
    );
  for (const t of r?.with_rests ?? [])
    lines.push(
      `Focus step T${t.index + 1} ${t.title} done with rests (${t.rests.length}): ` +
        `${restGroupText(t.rests)}. Details: ravenseat focus evaluate`,
    );
  if (r?.end_line) lines.push(r.end_line);
  else if (r?.kept)
    lines.push(
      `Focus step T${r.kept.index + 1} ${r.kept.title} is done, and all steps are done: set a new focus ` +
        '(ravenseat focus set …) or ravenseat focus off.',
    );
  return lines;
}

/**
 * Creates, changes or deletes an area (queue.mjs area). field: { title?, description?, projects?: [pid],
 * remove?: [pid], delete?: true }. `projects` sets the projects' `area` (a project belongs to one area, so it
 * is moved from another). Deletion is refused when a project or the focus uses the area. All or nothing.
 * @returns {{ error: string[], new?: boolean, deleted?: boolean, area?: object, moved?: string[], removed?: string[] }}
 */
function setArea(queue, oid, field = {}) {
  const error = [];
  if (!PID_PATTERN.test(String(oid ?? '')) || oid === WITHOUT_AREA)
    return { error: [`area id ${oid} must be short kebab-case (and not ${WITHOUT_AREA})`] };
  const areas = { ...(queue.areas ?? {}) };
  const register = { ...(queue.projects ?? {}) };
  const exists = Object.hasOwn(areas, oid);
  if (field.delete) {
    if (!exists) return { error: [`unknown area ${oid}`] };
    const users = Object.entries(register)
      .filter(([, p]) => p?.area === oid)
      .map(([pid]) => pid);
    if (users.length)
      error.push(
        `${oid} is used by ${users.join(', ')} (move them first: ravenseat area ${oid} --remove …)`,
      );
    if ((queue.focus?.order ?? []).includes(`area:${oid}`))
      error.push(`${oid} is in the focus (edit the focus first: ravenseat focus set … or focus off)`);
    if (error.length) return { error };
    delete areas[oid];
    queue.areas = areas;
    return { error: [], deleted: true };
  }
  const o = { ...(areas[oid] ?? {}) };
  if (field.title != null) o.title = String(field.title).trim();
  if (field.description === null) delete o.description;
  else if (field.description != null) o.description = String(field.description).trim();
  if (typeof o.title !== 'string' || !o.title) error.push(`${oid}: title missing (--title "…")`);
  else if (o.title.length > FOCUS_MAX_TEXT) error.push(`${oid}: the title is too long`);
  const moved = [];
  for (const pid of field.projects ?? []) {
    if (!Object.hasOwn(register, pid)) {
      error.push(`unknown project ${pid}`);
      continue;
    }
    register[pid] = { ...register[pid], area: oid };
    moved.push(pid);
  }
  const removed = [];
  for (const pid of field.remove ?? []) {
    if (register[pid]?.area !== oid) {
      error.push(`${pid} does not belong to ${oid}`);
      continue;
    }
    const p = { ...register[pid] };
    delete p.area;
    register[pid] = p;
    removed.push(pid);
  }
  if (error.length) return { error };
  areas[oid] = o;
  queue.areas = areas;
  if (moved.length || removed.length) queue.projects = register;
  return { error: [], new: !exists, area: o, moved, removed };
}

/**
 * Overview per area for `queue.mjs areas`: projects, pending, ready ones (no blockers now, not parked), minutes
 * left, active ones and parked. The register's order, unknown areas (a project points to an area that does not exist)
 * alphabetically, `without-area` last.
 */
function areaOverview(queue, now = Date.now()) {
  const areas = queue.areas ?? {};
  const tasks = (queue.tasks ?? []).filter((o) => !isExternalRow(o));
  const rows = new Map();
  const row = (oid) => {
    if (!rows.has(oid))
      rows.set(oid, {
        oid,
        title: areas[oid]?.title ?? null,
        description: areas[oid]?.description ?? null,
        in_register: Object.hasOwn(areas, oid),
        projects: [],
        waiting: 0,
        readyOnes: 0,
        parked: 0,
        activeOnes: 0,
        min_left: 0,
      });
    return rows.get(oid);
  };
  // The old `without-module` area is the `without-area` group (areaFor): no row of its own, so `areas` lists one entry.
  const inRegister = Object.keys(areas).filter((oid) => oid !== OLD_WITHOUT_AREA);
  for (const oid of inRegister) row(oid);
  for (const p of projectOverview(queue)) {
    const oid = areaFor({ project: p.pid }, queue);
    row(oid).projects.push(p.pid);
  }
  for (const o of tasks) {
    if (!openTask(o) || o.status === 'proposed') continue;
    const r = row(areaFor(o, queue));
    r.min_left += estimate(o);
    if (o.status === 'running' || o.status === 'review' || o.status === 'picked') r.activeOnes += 1;
    if (o.status !== 'waiting' || isBatched(o)) continue;
    r.waiting += 1;
    if (parkedNow(o, now)) r.parked += 1;
    else if (blockers(o, queue.tasks ?? [], queue.resolved).length === 0) r.readyOnes += 1;
  }
  const unknown = [...rows.keys()]
    .filter((x) => !inRegister.includes(x) && x !== WITHOUT_AREA)
    .sort((x, y) => x.localeCompare(y, 'en'));
  return [...inRegister, ...unknown, ...(rows.has(WITHOUT_AREA) ? [WITHOUT_AREA] : [])].map((oid) =>
    rows.get(oid),
  );
}

/**
 * PARK-MERGE-1A: the `parked.by` names only the queue's own engines write (lib/autoUnblock.js 'auto-unblock', and the
 * legacy 'autonomy' of lib/autonomyHold.js). A park with one of these labels is an auto park (conflicts.js isAutoPark):
 * merge, resume and the pulse take it back with no hand step, so no hand path may write one. Compared without case,
 * spaces, '-' and '_', so "Auto Unblock" or " AUTONOMY " is refused too.
 */
const RESERVED_PARK_BY = Object.freeze(['auto-unblock', 'autonomy']);
const squash = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');
const RESERVED_SQUASHED = new Set(RESERVED_PARK_BY.map(squash));

/** The refusal for a reserved `by` on a hand park (park, edit-many, the board, resolve), or null. */
function reservedByError(by) {
  if (!RESERVED_SQUASHED.has(squash(by))) return null;
  return (
    `--by ${String(by).trim()} is reserved for the queue's own auto park (${RESERVED_PARK_BY.join(', ')}); ` +
    'park by hand with your own name, such as --by owner or --by orchestrator'
  );
}

/**
 * Parks tasks ("put on hold", queue.mjs park). `waiting` and `proposed` can be parked; a task in `review` is held
 * (REVIEW-HOLD-1, logic/reviewHold.js): the same parked field, the status stays review, nothing else on the task
 * changes, and only the owner or the orchestrator may do it (an agent `by` is refused). `to` (YYYY-MM-DD or
 * ISO) must be in the future. Warns when a task is pulled along by something in the focus (then the focus task waits too). All or
 * nothing; a parked task can be parked again (reason and date are updated).
 * @returns {{ error: string[], parked?: string[], held?: string[], warnings?: string[] }}
 */
function park(queue, ids, { by, reason = null, to = null, now = new Date().toISOString() } = {}) {
  const error = [];
  const nowMs = Date.parse(now);
  const list = [...new Set(ids ?? [])];
  if (!list.length) error.push('park <id> …');
  const reserved = reservedByError(by);
  if (reserved) error.push(reserved);
  const who = String(by ?? '').trim() || 'unknown';
  const g = reason == null ? null : String(reason).trim();
  if (g && g.length > FOCUS_MAX_TEXT)
    error.push(`the reason can be at most ${FOCUS_MAX_TEXT} characters`);
  let toIso = null;
  if (to != null && to !== '') {
    toIso = parseToDate(to);
    if (!toIso) error.push(`invalid date ${to} (use YYYY-MM-DD or ISO time)`);
    else if (Date.parse(toIso) <= nowMs) error.push(`the date ${to} has passed`);
  }
  const perId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  const selected = [];
  for (const id of list) {
    const o = perId.get(id);
    if (!o || isExternalRow(o)) error.push(`unknown task ${id}`);
    else if (o.status !== 'waiting' && o.status !== 'proposed' && o.status !== RH.HOLD_STATUS)
      error.push(`${id}: status ${o.status} (only waiting and proposed can be parked, and review held)`);
    else selected.push(o);
  }
  // A task in review is held only by the owner or the orchestrator (REVIEW-HOLD-1).
  const actor = selected.some((o) => o.status === RH.HOLD_STATUS) ? RH.holdActorError(by, queue.tasks) : null;
  if (actor) error.push(actor);
  if (error.length) return { error };
  const warnings = [];
  const k = rankingContext(queue, nowMs);
  for (const o of selected) {
    const d = k.dragged.get(o.id);
    if (d && !list.includes(d.by))
      warnings.push(
        `${o.id} is pulled along by ${d.by} in the focus (step ${d.stage + 1}); it waits until ${o.id} continues`,
      );
  }
  for (const o of selected) {
    o.parked = {
      by: who,
      at: now,
      ...(g ? { reason: g } : {}),
      ...(toIso ? { to: toIso } : {}),
    };
    // PARK-MERGE-1B: a new park by hand ends the skip of an auto park taken off earlier, as applyPark does.
    delete o.auto_park_skip;
  }
  return {
    error: [],
    parked: selected.map((o) => o.id),
    held: selected.filter((o) => o.status === RH.HOLD_STATUS).map((o) => o.id),
    warnings,
  };
}

/**
 * PARK-REENTRY-1: lifts a park. A task with a branch (running or review) gets the re-entry marker, so its next resume
 * (or fill's reclaim) checks the branch against the base first (lib/parkReentry.js). Mutates the task.
 */
function liftPark(o, now, by) {
  delete o.parked;
  if (o.branch || o.status === 'running' || o.status === 'review') {
    const at = typeof now === 'number' ? new Date(now).toISOString() : String(now);
    require('../parkReentry.js').markReentry(o, { at, by });
  }
}

/**
 * Takes tasks off hold (queue.mjs continue). Unknown ids are errors (nothing is changed); one that was not parked is reported.
 * A task held in review is continued only by the owner or the orchestrator (`by`; an agent is refused, all or nothing).
 * PARK-MERGE-1A: `byHand` (cmdContinue, edit-many and the board's continue; never the engines' own continue) stamps
 * `auto_park_skip` on an auto park it takes off (lib/autoUnblock.js skipStamp), so the next pulse does not park it again
 * while the same wait is open (up to 24 h, or until a resume or delivery).
 * @returns {{ error: string[], still?: string[], notParked?: string[], waits?: { id: string, with: string, text: string, soft?: boolean }[] }} (`waits` only when a file is taken; `soft`: AUTO-PARK-2, under locks.mode soft a held review task is continued anyway and is in `still` too)
 */
function proceed(queue, ids, { by = null, now = new Date().toISOString(), byHand = false } = {}) {
  const list = [...new Set(ids ?? [])];
  if (!list.length) return { error: ['continue <id> …'] };
  const tasks = queue.tasks ?? [];
  const perId = new Map(tasks.map((o) => [o.id, o]));
  const error = list.filter((id) => !perId.has(id)).map((id) => `unknown task ${id}`);
  if (error.length) return { error };
  const heldOnes = list.filter((id) => perId.get(id).parked && perId.get(id).status === RH.HOLD_STATUS);
  const actor = heldOnes.length ? RH.holdActorError(by, queue.tasks) : null;
  if (actor) return { error: [actor] };
  const still = [];
  const notParked = [];
  // PARK-RELEASE-1: a parked task released its file claims. `continue` claims them again when they are free; when an
  // active task owns one now, it waits with the blocker named and never steals.
  const waits = [];
  for (const id of list) {
    const o = perId.get(id);
    if (!o.parked) {
      notParked.push(id);
      continue;
    }
    if (byHand && isAutoPark(o)) o.auto_park_skip = require('../autoUnblock.js').skipStamp(o, queue, now);
    if (o.status === RH.HOLD_STATUS) {
      // A held review task: it stays released (parked, so merges skip it) with the claim asked for; fill claims it
      // again by itself once the owner is done (reclaimReady).
      // AUTO-PARK-2 item 4: under locks.mode soft the continue unparks it on a soft overlap; it comes back with `soft`, so
      // the CLI prints a SOFT LOCK line (waitsLines) and the merge order decides. PARK-UNBLOCK-3 item 5: a hard conflict
      // (conflicts.js claimConflictParts) keeps the wait in either mode.
      const split = locksMode() === 'soft' ? claimConflictParts(o, tasks) : null;
      const k = split ? split.hard : claimConflict(o, tasks);
      if (!k && split?.soft.length) {
        const s = split.soft[0];
        liftPark(o, now, 'continue');
        still.push(id);
        waits.push({ id, with: s.with, text: s.text, soft: true });
        continue;
      }
      if (k) {
        o.parked = { ...o.parked, reclaim: { at: now, with: k.with, text: k.text } };
        waits.push({ id, with: k.with, text: k.text });
        continue;
      }
      liftPark(o, now, 'continue');
      still.push(id);
      continue;
    }
    // A waiting or proposed task: an ordinary waiting task again; its blockers name an owner that holds a file.
    liftPark(o, now, 'continue');
    still.push(id);
    const k = claimConflict(o, tasks);
    if (k) waits.push({ id, with: k.with, text: k.text });
  }
  return { error: [], still, notParked, ...(waits.length ? { waits } : {}) };
}

/**
 * The lines for the tasks `continue` left waiting (proceed `waits`): "WAITS <id>: <conflict>; …".
 * @param {{ id: string, text: string }[]} waits
 */
function waitsLines(waits, { cli = 'ravenseat', tasks = [] } = {}) {
  const perId = new Map((tasks ?? []).map((o) => [o.id, o]));
  return (waits ?? []).map((w) =>
    w.soft
      ? `SOFT LOCK ${w.id}: ${w.text}; continued anyway (locks.mode soft): it claims its files again next to that task, ` +
        'and the merge order decides'
      : perId.get(w.id)?.status === RH.HOLD_STATUS
      ? `WAITS ${w.id}: ${w.text}; its files stay released (held, nothing stolen), and ${cli} fill claims them again ` +
        'when that task is done'
      : `WAITS ${w.id}: ${w.text}; it waits as an ordinary waiting task until that task is done`,
  );
}

/**
 * PARK-RELEASE-1: claims again for the held tasks `continue` left waiting (parked.reclaim) whose files are free now:
 * takes them off hold (as proceed does) and returns the ids. Called by fill under the lock. Mutates the queue.
 * AUD-B6-2: `sink.changed` (optional) gets the other tasks it changed: an expired park lifted, or one turned into a
 * reclaim wait, so the pulse step (lib/autoUnblock.js) counts them and writes the queue.
 * @param {object} queue
 * @param {number|string} [now]
 * @param {{ changed?: { id: string, kind: 'expired'|'reclaim-wait' }[] }} [sink]
 * @returns {string[]}
 */
function reclaimReady(queue, now = Date.now(), sink = null) {
  const note = (id, kind) => Array.isArray(sink?.changed) && sink.changed.push({ id, kind });
  const tasks = queue?.tasks ?? [];
  const out = [];
  for (const o of tasks) {
    // HF-FLOW-B: a park whose `to` has passed already claims again (conflicts.js parkedRelease), but it stayed on the
    // task with no re-entry marker, so the branch was never checked against the base. Lift it the same way (marker
    // set, fill's sync runs on it); not in the returned list, which names the tasks whose files came free.
    if (o.parked && typeof o.parked === 'object' && o.parked.to && !parkedNow(o, now)) {
      // PARK-MERGE-1B (the holdEnd check of lib/autoUnblock.js, here too since fill runs this with no pulse before it): a
      // review task whose file another active task holds now waits via parked.reclaim instead of taking it (never two
      // tasks on one file). Also for a held or busy task, which holdEnd leaves alone. A kept gone mark already keeps the
      // contested files out (autoUnblock.js markGone round 3), so that park ends as before.
      const kept = (o.attempts ?? []).some((a) => Array.isArray(a?.gone?.kept));
      const k =
        o.status === RH.HOLD_STATUS && !kept ? (locksMode() === 'soft' ? claimConflictParts(o, tasks).hard : claimConflict(o, tasks)) : null;
      if (k) {
        const { to: was, ...rest } = o.parked;
        const at = typeof now === 'number' ? new Date(now).toISOString() : String(now);
        o.parked = { ...rest, to_was: was, reclaim: { at, with: k.with, text: k.text } };
        note(o.id, 'reclaim-wait');
        continue;
      }
      liftPark(o, now, 'expired');
      note(o.id, 'expired');
      continue;
    }
    if (o.status !== RH.HOLD_STATUS || !o.parked?.reclaim || !parkedNow(o, now)) continue;
    // PARK-UNBLOCK-3 item 5: the same split as proceed: under soft locks only a hard conflict keeps it waiting.
    if (locksMode() === 'soft' ? claimConflictParts(o, tasks).hard : claimConflict(o, tasks)) continue;
    liftPark(o, now, 'reclaim');
    out.push(o.id);
  }
  return out;
}

module.exports = {
  setFocus,
  removeFocus,
  addFocusStep,
  removeFocusStep,
  FOCUS_PLAN_MAX,
  FOCUS_STEPS_MAX,
  FOCUS_STEPS_ERROR,
  saveFocusPlan,
  focusStatus,
  focusProgress,
  evaluateFocusStep,
  focusWithoutDone,
  cleanFocus,
  restText,
  focusCleanLines,
  focusEnd,
  syncFocusEnd,
  dropFocusEndQuestions,
  focusEndLine,
  setArea,
  areaOverview,
  RESERVED_PARK_BY,
  reservedByError,
  park,
  proceed,
  waitsLines,
  reclaimReady,
};
