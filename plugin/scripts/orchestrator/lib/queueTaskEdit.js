// =============================================================
// queueTaskEdit.js: cancel, decline and edit ONE task from the board (and `queue.mjs cancel`).
//
// The rules live here as pure functions; queue.mjs applies them under the lock (`cancel`, `edit`) and the board server
// calls queue.mjs, so the lock, the atomic write, the changelog and "Undo" are the same as for the bulk actions.
//   - Cancel and decline: only a task that is waiting (also on hold or in the batch queue) or proposed. A running,
//     picked or review task is never cancelled from the board (an agent or a person may be working on it); the board
//     shows the CLI command instead (cliCancelHint). Declining a proposal is cancelling it with the reason as a remark.
//   - Edit: the fields in EDIT_FIELDS (the description is the short human summary, lib/taskDescription.js), only for
//     waiting and proposed tasks. The result is checked with queueLogic.validate, the same check `queue.mjs add` and
//     `edit` run.
//   - runsWith: the open card's line about the model and effort the task will run with, and where each comes from.
// =============================================================
'use strict';

const L = require('./queueLogic.js');
const DESC = require('./taskDescription.js');
const MR = require('./modelRouting.js');
const { clientErrors, namedClient } = require('./taskFields.js');
const { isRepoDep } = require('./crossRepo.js');

/** The statuses a task can be cancelled (or declined) from on the board and with `queue.mjs cancel`. */
const CANCEL_STATUSES = new Set(['waiting', 'proposed']);
/** The statuses the board's "Edit" form is shown for. */
const EDIT_STATUSES = new Set(['waiting', 'proposed']);
/** The fields the "Edit" form sets. */
const EDIT_FIELDS = ['value', 'content_min', 'class', 'description', 'model', 'effort', 'client', 'type', 'title', 'owned_files', 'depends_on'];
/** The longest title a board form takes. */
const TITLE_MAX = 160;
/** The name of a task type from a board form: the types the forms offer (lib/taskTypes.js), and those a task still names. */
const TYPE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The task classes (the same list queueLogic.validate checks). */
const CLASSES = Object.keys(L.WEIGHT);
/** The largest content estimate the form takes (minutes). A track is far smaller; this only stops typing errors. */
const CONTENT_MIN_MAX = 1000;
/** The longest reason the board sends as a remark. */
const REASON_MAX = 300;

/** Text from the board: control characters removed, trimmed and cut. */
const cleanReason = (x) =>
  String(x ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, REASON_MAX);

/** One line of text: control characters out, trimmed, no leading "-" (it would read as a flag). */
const oneLine = (x) =>
  String(x ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .replace(/^-+\s*/, '');

/** A title from a board form. */
function formTitle(x) {
  const title = oneLine(x);
  return { title, error: !title ? ['Title is missing'] : title.length > TITLE_MAX ? [`Title is over ${TITLE_MAX} characters`] : [] };
}

/**
 * The owned files from a board form: a list, or text split on line breaks and commas (not a comma inside {a,b}).
 * Repo-relative paths only; `max` is the most the form takes.
 */
function formFiles(x, max = Infinity) {
  const raw = Array.isArray(x) ? x : String(x ?? '').split(/\n|,(?![^{}\n]*\})/);
  const files = [];
  const error = [];
  for (const f of raw.map((y) => String(y ?? '').trim()).filter(Boolean)) {
    const p = f.replace(/\\/g, '/');
    if (/[\u0000-\u001f\u007f]/.test(p) || p.startsWith('-') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..'))
      error.push(`files: ${f.slice(0, 80)} is not a path inside the project`);
    else if (!files.includes(p)) files.push(p);
  }
  if (files.length > max) error.push(`files: at most ${max}`);
  return { files, error };
}

/** The ids of a board form's "Waits on", each once. */
const formWaits = (x) => [...new Set((Array.isArray(x) ? x : []).map((id) => String(id ?? '').trim()).filter(Boolean))];

/**
 * One line for each id in "Waits on" that no task has, archived ones counted as tasks. `add` and `edit` take such an id,
 * and the task would then wait for ever, so the board forms ask here. `own` is the id of the task itself: waiting on that
 * one is a ring, which the queue refuses in its own words.
 */
function unknownWaits(ids, queue, own) {
  const known = new Set([own, ...(queue?.tasks ?? []).map((o) => o.id), ...Object.keys(queue?.archived ?? {})]);
  return ids.filter((id) => !known.has(id) && !isRepoDep(id)).map((id) => `waits on: no task in the queue has the id ${id.slice(0, 80)}`);
}

/**
 * What the task has now in the fields that are no longer as the Edit form was drawn with (`start`): the form sends whole
 * lists, so saving over a newer one would drop what someone else added.
 * @returns {object|null} { title?, owned_files?, depends_on? }, null when nothing moved
 */
function movedSince(o, start) {
  const now = { title: o?.title ?? '', owned_files: o?.owned_files ?? [], depends_on: o?.depends_on ?? [] };
  const moved = Object.entries(now).filter(([k, v]) => start?.[k] != null && !L.equalValue(v, start[k]));
  return moved.length ? Object.fromEntries(moved) : null;
}

/** The remark a cancel writes: "cancelled: <reason>", "declined: <reason>", or just the word without a reason. */
function cancelRemark(reason, { declined = false } = {}) {
  const word = declined ? 'declined' : 'cancelled';
  const g = cleanReason(reason);
  return g ? `${word}: ${g}` : word;
}

/**
 * Why the task cannot be cancelled now (null when it can). Used by `queue.mjs cancel` under the lock and by the
 * board server before it calls queue.mjs.
 * @returns {string|null}
 */
function cancelError(o) {
  if (!o) return 'unknown task';
  if (L.isExternalRow(o)) return `${o.id} is a record outside the queue (ravenseat external done "${o.external_name ?? o.id}")`;
  if (!CANCEL_STATUSES.has(o.status))
    return (
      `${o.id} is ${o.status}; only waiting and proposed tasks can be cancelled this way ` +
      `(an agent may be working on it: ${cliCancelCommand(o.id)})`
    );
  return null;
}

/**
 * Cancels the task in place: status cancelled (queueLogic.setStatus, as `queue.mjs set <id> cancelled`) and the remark
 * with a timestamp in the same form `set --remark` writes.
 * @returns {{ error: string|null }}
 */
function cancelTask(o, { remark = null, now = new Date().toISOString() } = {}) {
  const f = cancelError(o);
  if (f) return { error: f };
  const s = L.setStatus(o, 'cancelled', now);
  if (s.error) return { error: s.error };
  if (remark) o.remarks = [...(o.remarks ?? []), `${now} ${remark}`];
  return { error: null };
}

/** The CLI command that cancels a task the board will not cancel itself. */
const cliCancelCommand = (id) => `ravenseat set ${id} cancelled --remark "<why>"`;

/**
 * The one-line hint the detail panel shows for a running, picked or review task, or null for other statuses.
 * @returns {string|null}
 */
function cliCancelHint(o) {
  if (!o || !['running', 'picked', 'review'].includes(o.status)) return null;
  return (
    'An agent or a person may be working on this task, so it is not cancelled from the board. ' +
    `To cancel it: ${cliCancelCommand(o.id)}`
  );
}

/**
 * The value of --model or --effort on `add` and `edit`, trimmed. "" means no choice: an empty value, no value (PowerShell
 * 5 drops an empty argument, so `--model ""` arrives as a bare --model) or the next flag in its place. Not
 * missionText.js flagText(flags), which writes the mission flags as text.
 */
function flagText(value) {
  const s = String(value ?? '').trim();
  return s.startsWith('--') ? '' : s;
}

/**
 * The client a board form names (Add task and Edit), as stored: a known id, or null for the host's client (an empty
 * value or its own id), so a task for it looks as before. Claude Code named on another host is a real choice and is kept.
 * So is the host's own id while a client is chosen for tasks on the Routing tab: it keeps the task from that client.
 * @returns {{ error: string[], value: string|null }}
 */
function clientValue(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  const error = clientErrors({ client: id });
  return { error, value: error.length || !id ? null : shownClient(id) };
}

/** A task's own client as the board's forms show and store it: the host's own is null, unless clientRoutes chooses one for tasks. */
function shownClient(id, cfg = require('./queueConfig.js').config({ fresh: true })) {
  return id === require('./clients/index.js').currentHost() && !require('./clientRoutes.js').choosesTasks(cfg) ? null : id;
}

/**
 * Reads the "Edit" form (EDIT_FIELDS, strings or numbers; owned_files is text or a list, depends_on a list of ids) into
 * the fields to change. Only fields that are given are taken; an empty number field is left as it is, an empty
 * description, model, effort, client or list removes it, and an empty title is refused.
 * @returns {{ error: string[], field: object }}
 */
function editFields(form) {
  const error = [];
  const field = {};
  const f = form && typeof form === 'object' && !Array.isArray(form) ? form : {};
  const unknown = Object.keys(f).filter((k) => !EDIT_FIELDS.includes(k));
  if (unknown.length) error.push(`unknown field ${unknown.join(', ')} (the form only takes ${EDIT_FIELDS.join(', ')})`);
  const given = (k) => f[k] != null && String(f[k]).trim() !== '';
  const whole = (k) => {
    const s = String(f[k]).trim();
    return /^\d+$/.test(s) ? Number(s) : NaN;
  };
  if (given('value')) {
    const v = whole('value');
    if (!(v >= 1 && v <= 10)) error.push('value must be a whole number 1-10');
    else field.value = v;
  }
  if (given('content_min')) {
    const v = whole('content_min');
    if (!(v >= 1 && v <= CONTENT_MIN_MAX))
      error.push(`content minutes must be a whole number 1-${CONTENT_MIN_MAX}`);
    else field.content_min = v;
  }
  if (given('class')) {
    const k = String(f.class).trim();
    if (!CLASSES.includes(k)) error.push(`class must be one of ${CLASSES.join(', ')}`);
    else field.class = k;
  }
  if (Object.hasOwn(f, 'title')) {
    const x = formTitle(f.title);
    error.push(...x.error);
    field.title = x.title;
  }
  if (Object.hasOwn(f, 'owned_files')) {
    const x = formFiles(f.owned_files);
    error.push(...x.error);
    field.owned_files = x.files;
  }
  if (Object.hasOwn(f, 'depends_on')) field.depends_on = formWaits(f.depends_on);
  // The description is different from the numbers: an EMPTY one is a choice (remove it), so it is taken whenever the
  // form sends the key. The board sends it only when the owner changed it. Trimmed text, or null to remove it.
  if (Object.hasOwn(f, 'description')) {
    const d = DESC.descriptionValue(f.description);
    if (d.error) error.push(d.error);
    else field.description = d.value;
  }
  if (Object.hasOwn(f, 'client')) {
    const c = clientValue(f.client);
    if (c.error.length) error.push(...c.error);
    else field.client = c.value;
  }
  // The type as well: empty takes it away. The class it brings along is `ravenseat edit`'s to set.
  if (Object.hasOwn(f, 'type')) {
    const type = String(f.type ?? '').trim();
    if (type && !TYPE_NAME.test(type)) error.push('task type: the name of a type (Settings > Task types)');
    else field.type = type || null;
  }
  // Model and effort the same way: "Default" sends an empty value, which removes the task's own choice.
  const own = {};
  for (const k of ['model', 'effort']) if (Object.hasOwn(f, k)) own[k] = f[k];
  const refused = [...MR.modelErrors(own), ...MR.effortErrors(own)];
  if (refused.length) error.push(...refused);
  else {
    const taken = MR.normalizeModelAndEffort({ ...own });
    for (const k of Object.keys(own)) field[k] = taken[k] ?? null;
  }
  return { error, field };
}

/**
 * The open card's line: the model and effort the task will run with, and for each where it comes from: "task", "task
 * type" (the class: models.byClass, models.effortByClass), "your type <name>" (taskTypes) or "default". Resolved with resolveTaskRouting, as a start does; `start`
 * then says what the client's own start line gets for that (lib/modelPresets.js runner), so a name the client does not
 * take is said to be unused and models.<agent> shows as the default. Without `start` (a project with its own launch
 * command, tracks.launch) the values are passed on as they are.
 * @param {object} task
 * @param {object|null} models config.models
 * @param {((cls: string, route: object) => { agent: string|null, model: string|null })|null} [start]
 * @param {object|null} [chosen] for a task that follows clientRoutes or has a type: what it starts with (lib/routeTable.js modelFor)
 * @returns {string}
 */
function runsWith(task, models, start = null, chosen = null) {
  const own = MR.resolveTaskRouting(task);
  const route = chosen ?? MR.resolveTaskRouting(task, models);
  const from = (mine, any) => (mine ? 'task' : any ? 'task type' : 'default');
  const type = chosen?.ownType;
  const modelFrom = chosen ? chosen.from : from(own.model, route.model);
  const started = start ? start(task.class, route) : null;
  const says = Boolean(started && (started.agent || started.model));
  const unused = says && route.model && started.model !== route.model ? ` This client does not take ${route.model} (${modelFrom}).` : '';
  const model = says ? started.model : route.model;
  return (
    `${model ? `Model ${model}` : "Model: the agent's own"} (${unused ? 'default' : modelFrom}), ` +
    `effort ${route.effort} (${chosen?.effortFrom ?? from(own.explicitEffort, route.explicitEffort)}).${unused}` +
    (started && !says ? ' The start command of this client sets neither.' : '') +
    (type?.notes.length ? ` From your type ${type.type}: ${type.notes.join('; ')}.` : '')
  );
}

/**
 * The board's "Edit" for one task: the status must allow it, the form must be valid, and the task as it will be must
 * pass queueLogic.validate (the check `queue.mjs add` and `edit` run). Only the fields that actually change are returned,
 * so an unchanged form writes nothing. queue.mjs edit validates again under the lock.
 * @returns {{ error: string[], field?: object }}
 */
function editPlan(queue, id, form) {
  const o = (queue?.tasks ?? []).find((x) => x.id === id);
  if (!o || L.isExternalRow(o)) return { error: [`unknown task ${id}`] };
  if (!EDIT_STATUSES.has(o.status))
    return { error: [`${id} is ${o.status}; only waiting and proposed tasks can be edited on the board`] };
  const r = editFields(form);
  // An id the task already waits on is not asked about: an older task can name one that is gone.
  const waits = (r.field.depends_on ?? []).filter((x) => !(o.depends_on ?? []).includes(x));
  const error = [...r.error, ...unknownWaits(waits, queue, id)];
  if (error.length) return { error };
  const field = {};
  // The client is compared by what the task names (also with the old alias `runner`), as the form shows it.
  const now = { ...o, client: shownClient(namedClient(o)), owned_files: o.owned_files ?? [], depends_on: o.depends_on ?? [] };
  for (const [k, v] of Object.entries(r.field)) if (!L.equalValue(now[k], v)) field[k] = v;
  // With another type the class counts also when it is the one the task has: left out, the type would bring its own.
  if (field.type && r.field.class) field.class = r.field.class;
  if (!Object.keys(field).length) return { error: ['nothing changed'] };
  const fresh = { ...o, ...field };
  if ('client' in field) delete fresh.runner; // as `ravenseat edit`: an edit of the client replaces the alias too
  const f = L.validate(
    fresh,
    (queue.tasks ?? []).filter((x) => x.id !== id),
    queue.projects,
    { before: o }, // PARK-MERGE-1B: an edit that keeps the task's own auto park passes
  );
  if (f.length) return { error: f };
  return { error: [], field };
}

module.exports = {
  CANCEL_STATUSES,
  EDIT_STATUSES,
  EDIT_FIELDS,
  TYPE_NAME,
  formTitle,
  formFiles,
  formWaits,
  unknownWaits,
  movedSince,
  clientValue,
  shownClient,
  CLASSES,
  CONTENT_MIN_MAX,
  REASON_MAX,
  cleanReason,
  cancelRemark,
  cancelError,
  cancelTask,
  cliCancelCommand,
  cliCancelHint,
  flagText,
  editFields,
  editPlan,
  runsWith,
};
