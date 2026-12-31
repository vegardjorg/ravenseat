// =============================================================
// taskFields.js: the task fields the queue knows, and the warning for one it does not.
//
// Why: a task file with a misspelled field (`owns` for `owned_files`) was added without a word. The queue never reads
// the unknown field, so the task ran without what the author meant (here: no owned files, so no ownership guard), and
// nothing said so until a NOTE at merge. `ravenseat add` already warned for a few known wrong names (`minutes` for
// content_min, test round 4) and keeps the task, so an unknown field is warned about the same way: the task is added, and
// one WARNING line per field names it and the nearest known field.
//
// KNOWN holds every field a task can carry: the ones an author sets (docs/queue.md, A task) and the ones the queue
// writes itself (status, attempts, gate_check, wiring, ...). A field the queue starts to write or read is added here in
// the same change; lib/__tests__/taskFields.test.ts keeps the fields of docs/queue.md in the list.
//
// QUEUE_OWNED (ADD-QUEUE-FIELDS-1) is the one list of the fields only the queue sets: add drops them from a new task and
// names them in one line, edit leaves them out or refuses them from a track.
//
// The client field (`client`, alias `runner`): clientOf, clientErrors (validate) and normalizeClient (add, edit).
// The delivery field (what the task hands in): deliveryOf (the field, else the class) and deliveryErrors (validate).
//
// Pure, no I/O. Used by cli/tasks.mjs (cmdAdd), cli/taskEdit.mjs (edit), lib/logic/validate.js and select.js. Tested in
// lib/__tests__/taskFields.test.ts, clientTask.test.ts and __tests__/queueAddFields.test.ts.
// =============================================================
'use strict';

const { editDistance } = require('./cliHelp.js');

/** The fields an author sets in a task file (docs/queue.md, A task, and the optional fields after it). */
const AUTHOR = [
  'id', 'title', 'domain', 'class', 'mission', 'value', 'content_min', 'depends_on', 'waiting_on', 'merge_waiting_on', 'owned_files',
  'owner_db', 'shared_patch', 'hotspot_patch', 'reads', 'project', 'feature', 'source', 'sources', 'batched',
  'done_when', 'acceptance', 'max_fix_rounds', 'fixes', 'plan', 'labels', 'requires', 'evidence', 'qa_status',
  'status', 'description', 'roadmap', 'priority_reason', 'priority_set_by', 'priority_bonus', 'bonus', 'deadline',
  'external', 'external_name', 'parallel', 'critical', 'migr_block', 'migr_tens', 'remarks', 'triage', 'own_track',
  'issue', 'risk_first', 'shaped', 'no_criteria_reason', 'client', 'runner', 'model', 'effort', 'new_files', 'invariant',
  'delivery', 'client_routes', 'type',
];

/** The fields the queue writes on a task itself (start, delivery, review, merge, QA, cloud, proposals, archive). */
const WRITTEN = [
  'added_at', 'added_by', 'approved', 'approved_by', 'proposal', 'started', 'branch', 'scratchpad', 'picked_at',
  'picked_by', 'attempts', 'resumed', 'fix_rounds', 'blocks', 'delivered', 'delivered_partial', 'delivered_sha',
  'report_seen', 'report_received', 'result', 'done', 'done_check', 'done_outside_queue', 'gate_check', 'gate_broken', 'wiring',
  'review_package', 'review_sha', 'review_base', 'review_at', 'review_reviewers', 'review_items', 'review_rounds', 'review_steps', 'verification', 'merge_commit',
  'merge_sha', 'merge_conflict', 'merged_from', 'red_on_base', 'findings', 'qa_note', 'qa_ok', 'qa_ok_by',
  'qa_original', 'parked', 'snoozed', 'cloud', 'agent', 'agent_boost', 'head_start', 'silent', 'snapshots', 'cost',
  'claude_fp', 'triage_asked', 'triage_log', 'now_category', 'wind', 'drop_reason', 'undone', 'closed', 'track',
  'focus', 't_receive', 't_merge', 'diff_lines', 'changed_files', 'archived_at', 'recipe', 'plan_review', 'rules',
  'folded_into', 'fold', 'base_fix_follows', 'delivery_state', 'received_commits',
  // GRANT-TIER-1: the protected files the mission names that add recorded instead of an owner question.
  'named_protected',
  // PARTIAL-SPLIT-1: the task a rest task was split from (lib/partialSplit.js).
  'split_from',
  // PARK-MERGE-1A: a hand continue of an auto park keeps the next auto park off while the same wait is open
  // (lib/autoUnblock.js skipStamp, skipActive).
  'auto_park_skip',
  // BATCH-AUTO-PACK-1: when undo took an automatic pack of it back (lib/logic/edit.js); the queue packs it no more by itself.
  'pack_undone',
  // HOOKS-2: the quoted notes of the project's task.added hooks (lib/lifecycle.js taskAdded); shown to the owner only.
  'hook_notes',
  'briefs',
  // ADD-QUEUE-FIELDS-1 review L1, from a scan of every write to a task and of the stored tasks. Receive: the secret scan,
  // the door and blast radius, the review and decision signals, the catalog rules. Merge: the batch, the first review
  // and the size. Start, park and pulse: the control file prints, the approved grant, the way back and the hold.
  'secret_found', 'merge_danger', 'review_signals', 'decision_signals', 'catalog_checks', 'merge_batch', 't_review',
  'lines_per_content_min', 'control_fp', 'grant_resume', 'reentry', 'hold', 'qa_auto', 'xreview', 'edited_at',
  // The mark of an archived task in memory (a task that has it leaves the queue at the next write), and the time of
  // the last change to an outside-queue row.
  'archived', 'updated',
  // PLUGIN-DECIDE-2: which plugin chose the model and effort at the start, and the reviewers of the last delivery.
  'plugin_model', 'review_choice',
  // The same task: a launcher ran for it and no launched attempt says so (lib/trackLauncher.js markStarted).
  'launcher_started',
  // MACH-START-1: the other machine this start runs on (start --machine); taken off when the start fails and by resume.
  'machine',
  // FIXCAP-EARLY-1: the ids of the round questions taken away unanswered (lib/doneCheck.js withdrawRoundQuestions).
  'withdrawn_questions',
  // FLOW-OWNWORK-1: the paths and the end time of an area a developer keeps, on a record outside the queue (lib/ownArea.js).
  'area',
  // PR-FLOW-1: the pull request the task was delivered as (lib/pullRequest.js prRecord).
  'pr',
  // The new test lines of the last delivery and the room for them (lib/testRoom.js record); absent = unknown.
  'test_room',
];

/**
 * ADD-QUEUE-FIELDS-1: the fields only the queue sets, each with what `edit` does with it: 'command' = left out of every
 * edit (the field has its own command), 'track' = refused from a track's worktree, 'add' = no rule in edit. `add` drops
 * all of them but ADD_SETS, whoever adds. A field added to WRITTEN is in here by itself; the ones listed next to it are
 * in AUTHOR too, but the queue reads them as its own record: remarks holds the file grants, also the owner's
 * (ownedFilesAdd.js), and qa_status and evidence decide what QA asks the owner.
 */
const QUEUE_OWNED = Object.freeze({
  ...Object.fromEntries(
    [...WRITTEN, 'triage', 'merge_waiting_on', 'auto_accepted', 'remarks', 'qa_status', 'evidence'].map((f) => [f, 'add']),
  ),
  ...Object.fromEntries(
    [
      'id', 'status', 'added_at', 'started', 'done', 'branch', 'migr_block', 'picked_by', 'picked_at',
      // A registration outside the queue never becomes a task, and vice versa.
      'external', 'external_name', 'done_outside_queue',
      // The queue's own record of what ran (lib/logic/attempt.js); only `attempt close` changes one by hand.
      'attempts',
      // The plan review (lib/planReview.js) is only recorded by triage --plan; edit stamps edited_at itself.
      'plan_review', 'edited_at',
      // The approval record is written only by `approve` (cli/owner.mjs cmdApprove): lib/grantDecision.js ownerApproved
      // reads it, so a task must not approve itself (GRANT-FILTER-1 review M1).
      'approved', 'approved_by',
      // The mission prints it as binding text from the orchestrator (logic/base.js bonusBlock); only `edit --bonus` adds it.
      'bonus',
      // The merge reads review_choice: a delivery whose reviewers a plugin removed is not a reviewed one (PLUGIN-DECIDE-2).
      'plugin_model', 'review_choice',
      // It holds the task out of the automatic merges (lib/trackLauncher.js launcherHold), so no edit takes it off.
      'launcher_started',
      // It takes the task past the load guard and the slot limit (logic/projects.js hasMachine): only start --machine sets it.
      'machine',
      // Only `pick --area` and `release` write it (FLOW-OWNWORK-1).
      'area',
      // It takes the task out of the review limit and the automatic merges, so only the delivery writes it (PR-FLOW-1).
      'pr',
      // A measurement of the delivery: only receive writes it. The limit reads its `stops`, which can only lower the room.
      'test_room',
    ].map((f) => [f, 'command']),
  ),
  // AUD-B4-3: the owner stamp, the rounds with their owner answers, the review items and the reviews they come from, the
  // wiring, the blockers and the park state are the queue's and the owner's, never the track's (a track could clear its own guards).
  // client_routes and type choose who reviews the track and which company gets the code; an author sets them, never the track itself.
  // review_steps says which reviewers do not block (lib/reviewItems.js noteSteps), so only receive writes it.
  ...Object.fromEntries(['added_by', 'resumed', 'review_items', 'review_rounds', 'review_steps','wiring', 'blocks', 'parked', 'auto_park_skip', 'withdrawn_questions', 'client_routes', 'type'].map((f) => [f, 'track'])),
});
/**
 * What a new task may bring of them: its id, who added it (add sets it itself for a track), a status, which add computes,
 * the clients of its reviews (client_routes), its type, and the recipe: the plugin's own gate proposals (lib/findingRepeats.js
 * proposalTask, buildTask) are stored through `add --file`, and lib/recipePrecision.js counts them by it. No other
 * builder that goes through add sets a dropped field.
 */
const ADD_SETS = new Set(['id', 'status', 'added_by', 'recipe', 'client_routes', 'type']);

/** The queue-owned fields with this rule in edit ('command' or 'track'). */
const queueOwned = (rule) => Object.keys(QUEUE_OWNED).filter((f) => QUEUE_OWNED[f] === rule);

/** Removes the queue-owned fields from a new task (changes `task`) and returns their names. */
function dropQueueOwned(task) {
  if (!task || typeof task !== 'object') return [];
  const dropped = Object.keys(task).filter((f) => Object.hasOwn(QUEUE_OWNED, f) && !ADD_SETS.has(f));
  for (const f of dropped) delete task[f];
  return dropped;
}

/** The one line add prints for a task it dropped fields from. */
const droppedWarning = (id, fields) => `WARNING: ${id}: added without ${fields.join(', ')}: only the queue sets ${fields.length > 1 ? 'these fields' : 'this field'}.`;

const KNOWN = Object.freeze([...new Set([...AUTHOR, ...WRITTEN])]);
const KNOWN_SET = new Set(KNOWN);

/**
 * Slips that are close in meaning, not in spelling, so the edit distance would point elsewhere (`owns` is nearer to
 * `own_track` than to `owned_files` by letters).
 */
const ALIAS = Object.freeze({
  owns: 'owned_files',
  owned: 'owned_files',
  own_files: 'owned_files',
  owner_files: 'owned_files',
  ownedfiles: 'owned_files',
  deps: 'depends_on',
  dependencies: 'depends_on',
  depends_upon: 'depends_on',
  waits_on: 'waiting_on',
  merge_waits_on: 'merge_waiting_on',
  done_command: 'done_when',
});

/**
 * The known field closest to `name`, or null when none is close. An ALIAS first; otherwise an edit distance of at most
 * a third of the longer word (at least 2), measured against the whole field and against its first part before `_`, so
 * `dependson` finds `depends_on` and `titel` finds `title`.
 */
function nearest(name, known = KNOWN) {
  const w = String(name ?? '').toLowerCase();
  if (!w) return null;
  if (Object.hasOwn(ALIAS, w) && known.includes(ALIAS[w])) return ALIAS[w];
  let best = null;
  const limit = (other) => Math.max(2, Math.floor(Math.max(w.length, other.length) / 3));
  for (const k of known) {
    const whole = editDistance(w, k);
    const first = k.split('_')[0];
    const head = k.includes('_') ? editDistance(w, first) : Infinity;
    // A match on the first part ranks half a step behind the same distance on the whole field.
    const score = Math.min(whole <= limit(k) ? whole : Infinity, head <= limit(first) ? head + 0.5 : Infinity);
    if (score !== Infinity && (!best || score < best.score || (score === best.score && k < best.k))) best = { k, score };
  }
  return best ? best.k : null;
}

/**
 * The fields of `task` that no task has, each with its nearest known field: [{ field, near }] (near null when none is
 * close). `skip` names fields the caller warns about itself. Empty for a valid task or a value that is not an object.
 */
function unknownFields(task, skip = []) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return [];
  const skipped = new Set(skip);
  return Object.keys(task)
    .filter((k) => !KNOWN_SET.has(k) && !skipped.has(k))
    .map((field) => ({ field, near: nearest(field) }));
}

/** The warning line for one unknown field of task `id`. */
function unknownFieldWarning(id, { field, near }) {
  return `WARNING: ${id}: unknown field "${field}"; the queue does not read it${near ? ` (did you mean ${near}?)` : ''}.`;
}

// ---- The client field (CX-0a, owner 06.12) ----------------------------------------------------------------------
// `client` names the coding client that runs the task (an adapter id in lib/clients/index.js); `runner` is accepted as
// an alias, because the owner says runner too. Missing is the default client, so every older task is unchanged. A
// value no adapter has is refused at add and edit (validate), with the known list, so a typo never sends a task to
// the wrong client. The filter that keeps such a task out of the orchestrator's agent slots is lib/logic/select.js
// clientWait.

// ROUTE-BUILD-CLIENT-1: which client builds a task is one answer, clientChoice (clientOf is its client): the task's own
// field, else the client of its own type (lib/taskTypes.js), else the choice for its kind of work (`clientRoutes.build` or
// `.investigate`, lib/clientRoutes.js), else the client that leads the queue (null). The choice is read when the task starts and is
// never written in its `client`; from then on the attempt says it (`routed`, and `typed` for what the type gave:
// cli/tracks.mjs reserveAttempt), so a changed setting never moves a task that runs. What the
// author wrote is namedClient: only for storing, checking and editing that field.
// SPARE-CLIENT-1: when the client that answer gives is almost out of quota at a start, the spare the owner named
// (`clientRoutes.spare`) takes the task, as a routed one. Only a start knows that (`out`), so every other caller sees the answer above.

/** The client a task names (client first, then the alias runner), trimmed and lowercase; null when it names none. */
function namedClient(task) {
  for (const k of ['client', 'runner']) {
    const v = task?.[k];
    if (v == null) continue;
    const s = String(v).trim().toLowerCase();
    if (s) return s;
  }
  return null;
}

/** The kind of work a task is, as `clientRoutes` names it: a class that only reads is an investigation. */
const kindOf = (task) => (READING_CLASSES.includes(task?.class) ? 'investigate' : 'build');

/**
 * A task no client has worked on: the choice in the settings still counts for it. One that waits again after a park or a hold
 * keeps `started` and its attempt, so it goes on with the client it had; a failed launch takes `started` away.
 */
const notStarted = (task) => [undefined, null, 'waiting', 'proposed'].includes(task?.status) && !(task?.started && task.attempts?.length);

/**
 * Which client builds this task, and why.
 * @param {object} task a queue task
 * @param {{ cfg?: object, clients?: object, hostId?: string|null, out?: Record<string, string|{ spare: { client: string, model: string|null }|null }> }} [o]
 *   out: the clients that should get no new task now: the reason one cannot run, or for one that is almost out of quota the
 *   spare that takes its tasks (null: none can). Asked once at a start (lib/routeTable.js startLook), never here
 * @returns {{ client: string|null, by: 'task'|'start'|'route'|null, model: string|null, problem: string|null, away: string|null, typed?: { type: string, client?: string, model?: string, effort?: string }, effortProblem?: string, low?: string, stays?: string }}
 *   client: null is the client that leads the queue. model: the choice's own. problem: why the choice is not followed.
 *   away: the chosen client, when that problem is only that it cannot run now. low: the client that would take the task and is
 *   almost out of quota; the spare is then in `client`, when it can do this task. stays: why it cannot. typed: all the task's own
 *   type gives, only with such a type; its client is a `route` as the setting's is, and a task that has started has it from the attempt.
 *   effortProblem: why the effort of the choice is not used; its client still is. The effort itself: lib/routeTable.js modelFor
 */
function clientChoice(task, { cfg, clients = require('./clients/index.js'), hostId = null, out = {} } = {}) {
  const free = notStarted(task);
  const typed = free ? require('./taskTypes.js').buildOf(task, { cfg }) : (task.attempts?.at?.(-1)?.typed ?? null);
  const none = { client: null, by: null, model: null, problem: null, away: null, ...(typed ? { typed } : {}) };
  const named = namedClient(task);
  if (named) return { ...none, client: named, by: 'task' };
  if (!free) {
    // A task a person picked is theirs, whatever an earlier attempt was.
    const last = task.status === 'picked' || task.picked_by ? null : task.attempts?.at?.(-1);
    return last?.routed ? { ...none, client: last.client, by: 'start', model: last.routed.model ?? null } : none;
  }
  const o = { cfg: cfg ?? require('./queueConfig.js').config(), clients, hostId };
  const choice = routeChoice(task, none, out, o);
  if (!Object.keys(out).length) return choice;
  const low = choice.client ?? (hostId || clients.currentHost());
  if (!out[low] || typeof out[low] === 'string') return choice;
  const { spare } = out[low];
  if (!spare) return { ...choice, low };
  const stays = cannotStart(task, spare.client, o);
  if (stays) return { ...choice, low, stays };
  const { effortProblem: _notTheSpares, ...rest } = choice;
  return { ...rest, client: spare.client, by: 'route', model: spare.model, low };
}

/** clientChoice for a task that follows the settings, without the spare. */
function routeChoice(task, none, out, { cfg, clients, hostId }) {
  const route = require('./clientRoutes.js').routeFor(null, { kind: kindOf(task), cfg, clients });
  const own = none.typed?.client;
  // The model of the choice in the settings was written for that client, so it only follows when the type names the same one.
  const at = own && route?.client !== own ? { client: own, model: null, problem: null } : route;
  if (!at) return none;
  const problem = at.problem ?? cannotStart(task, at.client, { cfg, clients, hostId });
  if (problem) return { ...none, problem };
  if (typeof out[at.client] === 'string') return { ...none, problem: out[at.client], away: at.client };
  // Only said when it would have counted: an effort on the task or in its type comes before it.
  const wrong = task.effort || none.typed?.effort ? null : at.effortProblem;
  return { ...none, client: at.client, by: 'route', model: at.model, ...(wrong ? { effortProblem: wrong } : {}) };
}

/** Why this client cannot start this task as the settings are, or null. The one that leads the queue always can. */
function cannotStart(task, client, { cfg, clients = require('./clients/index.js'), hostId = null }) {
  if (client === (hostId || clients.currentHost())) return null;
  if (!clients.canDeliver(client, deliveryOf(task))) return `${client} only writes reports here, so it cannot build`;
  const can = require('./clientLaunch.js').launchable({ ...task, client }, cfg, { clients, hostId, asked: true });
  return can.ok || can.agent ? null : `${client} cannot be started here: ${can.why}`;
}

/** Does the next start of this task follow the settings? It names no client, and no client has worked on it. */
const followsRoutes = (task) => !namedClient(task) && notStarted(task);

/** The client that builds a task (clientChoice), or null: the one that leads the queue. */
const clientOf = (task, o) => clientChoice(task, o).client;

/** The errors for the client field: a value that is not text, an unknown id, client and runner that disagree; and those of client_routes. */
function clientErrors(task) {
  if (!task || typeof task !== 'object') return [];
  const ids = require('./clients/index.js').clientIds();
  const known = `(known: ${ids.join(', ')})`;
  const error = [];
  for (const k of ['client', 'runner']) {
    const v = task[k];
    if (v == null || v === '') continue;
    if (typeof v !== 'string') error.push(`${k} must be a text ${known}`);
    else if (!ids.includes(v.trim().toLowerCase())) error.push(`unknown client "${v.trim()}" ${known}`);
  }
  const both = ['client', 'runner'].map((k) => task[k]).filter((v) => typeof v === 'string' && v.trim());
  if (both.length === 2 && both[0].trim().toLowerCase() !== both[1].trim().toLowerCase())
    error.push(`client and runner disagree (${both[0].trim()}, ${both[1].trim()}); set one`);
  error.push(...require('./clientRoutes.js').routeProblems(task.client_routes, 'client_routes'));
  return [...new Set(error)];
}

/** The stored form: the alias becomes `client` (trimmed, lowercase); an empty one is removed. Changes `task`. */
function normalizeClient(task) {
  if (!task || typeof task !== 'object') return task;
  const id = namedClient(task);
  delete task.runner;
  if (id) task.client = id;
  else delete task.client;
  return task;
}

/** The classes that only read (the rest change files and commit): without a delivery field, their report is the delivery. */
const READING_CLASSES = ['U'];

// ---- The delivery field (DELIVERY-KIND-1, owner 22.12) ----------------------------------------------------------
// `delivery` says what the task hands in: code (commits and a merge), report (track-result.md, no commit, no merge;
// reviews and investigations too) or code-and-report (both). Missing: the class decides, so older tasks are unchanged.

const DELIVERIES = Object.freeze(['code', 'report', 'code-and-report']);

/** What the task (or a mission descriptor) hands in: its delivery field, else report for a class that only reads and code for the rest. */
function deliveryOf(task) {
  if (DELIVERIES.includes(task?.delivery)) return task.delivery;
  return READING_CLASSES.includes(task?.class) ? 'report' : 'code';
}

/** The errors for the delivery field (validate, so add and edit): any value but the three names. */
function deliveryErrors(task) {
  const v = task?.delivery;
  return v == null || DELIVERIES.includes(v) ? [] : [`unknown delivery ${JSON.stringify(v)} (known: ${DELIVERIES.join(', ')})`];
}

/**
 * Fix round 1 (L4): one WARNING line when a client that only runs read-only here gets work that hands in code, else
 * null. It stops nothing: the task is stored as given, since the owner may want it read first or a later client
 * version may write. Friction: one line at add/edit, no stop and no tokens, so no setting.
 */
function clientWarning(task) {
  const id = namedClient(task);
  if (!id) return null;
  const delivery = deliveryOf(task);
  if (require('./clients/index.js').canDeliver(id, delivery)) return null;
  const why = task.delivery ? `its delivery is ${delivery}, which` : `class ${task.class}`;
  return `WARNING: ${task.id}: client ${id} only runs read-only here, and ${why} is writing work; it can investigate but changes no file and makes no commit. Set delivery to report, or use the default client for the change.`;
}

module.exports = { KNOWN, queueOwned, dropQueueOwned, droppedWarning, nearest, unknownFields, unknownFieldWarning, namedClient, clientChoice, cannotStart, followsRoutes, clientOf, clientErrors, normalizeClient, clientWarning, READING_CLASSES, DELIVERIES, deliveryOf, deliveryErrors };
