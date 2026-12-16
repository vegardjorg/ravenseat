// =============================================================
// opsBatch.js: `ravenseat apply --file <ops.json> --by owner` (PERM-APPLY-1), the orchestrator's batch of owner
// operations in one call, so the permission dialog (approvalAsk rule override-by-owner) comes once per batch, not once
// per `--by owner` command.
//
// The file is JSON the orchestrator writes with Write: a list of operations, each the single command it stands for:
//   { "op": "set",         "id": "A-1", "status": "waiting", "remark": "..." }
//   { "op": "edit",        "id": "A-1", "json": { "priority_bonus": 50 }, "files": ["a.js"], "accept": ["..."], "bonus": "..." }
//   { "op": "cancel",      "id": "A-1", "remark": "declined: ...", "keep": true }
//   { "op": "resolve",     "id": "Q-1", "choice": 2, "answer": "note" }
//   { "op": "review-item", "id": "A-1", "item": "reviewer-gap#1:M1", "commit": "<sha>" | "task": "B-2" | "batch": true
//                          | "reject": "wont-fix", "note": "<one sentence>" }
// opsPlan checks every entry before anything runs (one bad entry stops the whole batch, named by its place and id) and
// turns each into the argument list of its single command, with --by owner. cli/decide.mjs cmdApply runs them in order
// as queue.mjs children with one changelog group (RAVENSEAT_CHANGE_GROUP, lib/logic/edit.js logChange), so `ravenseat
// undo` rolls the batch back as a unit. opsSummary is the dialog's reason: the ids and the operations (flag names, a
// status, json keys), never a text (a remark, an answer, a note, a bonus). undoKind, beforeRunLines and afterRunLines
// (APPLY-UNDO-1) say what undo covers per operation, before the run and in the summary after it.
//
// Pure. Tested in tests/orchestrator/lib/__tests__/opsBatch.test.ts.
// =============================================================
'use strict';

/** The operations a batch may hold, each the queue command of the same name. */
const OPS = Object.freeze(['set', 'edit', 'cancel', 'resolve', 'review-item']);
/** The statuses `set` takes (usage/set.txt). */
const STATUSES = Object.freeze(['proposed', 'waiting', 'running', 'review', 'done', 'cancelled']);
/** The reasons `review-item --reject` takes (usage/review-item.txt). */
const REJECTS = Object.freeze(['false-positive', 'pre-existing', 'duplicate', 'wont-fix']);
/** The keys each operation may have besides op and id; anything else is refused (a mistyped key never does nothing). */
const KEYS = Object.freeze({
  set: ['status', 'remark'],
  edit: ['json', 'files', 'accept', 'bonus'],
  cancel: ['remark', 'keep'],
  resolve: ['answer', 'choice'],
  'review-item': ['item', 'commit', 'task', 'batch', 'reject', 'note'],
});
/** At most this many operations in one batch (one dialog should still be readable). */
const MAX_OPS = 100;
/** A task or question id as the queue writes them. */
const ID = /^[A-Za-z0-9][\w.:-]{0,59}$/;
/** A review item key (<reviewer>#<round>:<code>). */
const ITEM = /^[\w.-]{1,40}#\d{1,3}:[\w.-]{1,20}$/;
/** A git commit (abbreviated or full). */
const SHA = /^[0-9a-f]{7,40}$/i;
/** A json key shown in the dialog. */
const KEY = /^[A-Za-z_]\w{0,39}$/;

const isText = (v) => typeof v === 'string' && v.trim() !== '';
// A local copy like the other lib modules' (no lib module exports one yet; a shared helper is its own refactor).
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/**
 * The plan for a batch: every entry checked first, then each turned into its single command's arguments.
 * @param {unknown} entries the parsed file
 * @param {{ taskIds?: Iterable<string>, questionIds?: Iterable<string> }} [known] ids in the queue (unknown ones are refused)
 * @returns {{ plan: Array<{ at: number, id: string, op: string, args: string[] }>, errors: Array<{ at: number|null, id: string|null, why: string }> }}
 */
function opsPlan(entries, known = {}) {
  const errors = [];
  const plan = [];
  if (!Array.isArray(entries)) return { plan, errors: [{ at: null, id: null, why: 'the file is not a JSON list of operations' }] };
  if (!entries.length) return { plan, errors: [{ at: null, id: null, why: 'the list is empty' }] };
  if (entries.length > MAX_OPS) return { plan, errors: [{ at: null, id: null, why: `${entries.length} operations, at most ${MAX_OPS} in one batch` }] };
  const tasks = known.taskIds ? new Set(known.taskIds) : null;
  const questions = known.questionIds ? new Set(known.questionIds) : null;
  entries.forEach((e, i) => {
    const at = i + 1;
    const id = isObject(e) && typeof e.id === 'string' ? e.id.trim() : null;
    const why = entryError(e, id, { tasks, questions });
    if (why) errors.push({ at, id: id && ID.test(id) ? id : null, why });
    else plan.push({ at, id, op: e.op, args: argsOf(e, id) });
  });
  return errors.length ? { plan: [], errors } : { plan, errors };
}

/** Why one entry is refused, or null. */
function entryError(e, id, { tasks, questions }) {
  if (!isObject(e)) return 'not an object';
  if (!OPS.includes(e.op)) return `op must be one of ${OPS.join(', ')}`;
  if (!id || !ID.test(id)) return 'id is missing or not a task or question id';
  const extra = Object.keys(e).filter((k) => k !== 'op' && k !== 'id' && !KEYS[e.op].includes(k));
  if (extra.length) return `${e.op} does not take ${extra.join(', ')}`;
  if (e.op === 'resolve') {
    if (questions && !questions.has(id)) return `${id} is not an open owner question`;
  } else if (tasks && !tasks.has(id)) return `${id} is not a task in the queue`;
  for (const k of ['remark', 'answer', 'bonus', 'note'])
    if (k in e && typeof e[k] !== 'string') return `${k} must be text`;
  switch (e.op) {
    case 'set':
      return STATUSES.includes(e.status) ? null : `status must be one of ${STATUSES.join(', ')}`;
    case 'edit': {
      if (!['json', 'files', 'accept', 'bonus'].some((k) => k in e)) return 'edit needs json, files, accept or bonus';
      if ('json' in e && (!isObject(e.json) || !Object.keys(e.json).length || !Object.keys(e.json).every((k) => KEY.test(k))))
        return 'json must be an object with plain keys';
      if ('files' in e && !(Array.isArray(e.files) && e.files.every((f) => typeof f === 'string'))) return 'files must be a list of paths';
      if ('accept' in e && !(Array.isArray(e.accept) && e.accept.length && e.accept.every(isText))) return 'accept must be a list of criteria';
      if ('bonus' in e && !isText(e.bonus)) return 'bonus is empty';
      return null;
    }
    case 'cancel':
      return 'keep' in e && typeof e.keep !== 'boolean' ? 'keep must be true or false' : null;
    case 'resolve': {
      if (!('choice' in e) && !isText(e.answer)) return 'resolve needs choice or answer';
      if ('choice' in e && !(Number.isInteger(e.choice) && e.choice > 0) && !isText(e.choice)) return 'choice must be a number or text';
      return null;
    }
    case 'review-item': {
      if (typeof e.item !== 'string' || !ITEM.test(e.item)) return 'item must be a review item key (<reviewer>#<round>:<code>)';
      const ways = ['commit', 'task', 'batch', 'reject'].filter((k) => k in e);
      if (ways.length !== 1) return 'review-item needs exactly one of commit, task, batch and reject';
      if ('commit' in e && !(typeof e.commit === 'string' && SHA.test(e.commit))) return 'commit must be a commit sha';
      if ('task' in e && !(typeof e.task === 'string' && ID.test(e.task))) return 'task must be a task id';
      if ('batch' in e && e.batch !== true) return 'batch must be true';
      if ('reject' in e && !REJECTS.includes(e.reject)) return `reject must be one of ${REJECTS.join(', ')}`;
      if ('reject' in e && !isText(e.note)) return 'reject needs a note (one sentence)';
      return null;
    }
    default:
      return null;
  }
}

/** The single command's arguments for a checked entry, with --by owner last. */
function argsOf(e, id) {
  const out = [e.op, id];
  switch (e.op) {
    case 'set':
      out.push(e.status);
      if ('remark' in e) out.push('--remark', e.remark);
      break;
    case 'edit':
      if ('json' in e) out.push('--json', JSON.stringify(e.json));
      if ('files' in e) out.push('--files', e.files.join(','));
      for (const c of e.accept ?? []) out.push('--accept', c);
      if ('bonus' in e) out.push('--bonus', e.bonus);
      break;
    case 'cancel':
      if ('remark' in e) out.push('--remark', e.remark);
      if (e.keep) out.push('--keep');
      break;
    case 'resolve':
      if ('choice' in e) out.push('--choice', String(e.choice));
      if (isText(e.answer)) out.push('--answer', e.answer);
      break;
    case 'review-item':
      out.push(e.item);
      if ('commit' in e) out.push('--commit', e.commit);
      if ('task' in e) out.push('--task', e.task);
      if (e.batch) out.push('--batch');
      if ('reject' in e) out.push('--reject', e.reject, '--note', e.note);
      break;
    default:
      break;
  }
  out.push('--by', 'owner');
  return out;
}

/** One operation as the dialog shows it: the op, the id and what it touches, never a text. */
function opText(e) {
  if (!isObject(e)) return '? (not an object)';
  const op = OPS.includes(e.op) ? e.op : '?';
  const id = typeof e.id === 'string' && ID.test(e.id.trim()) ? e.id.trim() : '?';
  const parts = [];
  if (op === 'set') parts.push(STATUSES.includes(e.status) ? e.status : '?');
  if (op === 'review-item') parts.push(typeof e.item === 'string' && ITEM.test(e.item) ? e.item : '?');
  const flags = [];
  if (op === 'edit' && isObject(e.json)) {
    const keys = Object.keys(e.json).filter((k) => KEY.test(k));
    flags.push(`--json ${keys.length ? keys.join(',') : '?'}`);
  }
  if (op === 'edit') for (const k of ['files', 'accept', 'bonus']) if (k in e) flags.push(`--${k}`);
  if (op === 'resolve' && 'choice' in e) flags.push(Number.isInteger(e.choice) ? `--choice ${e.choice}` : '--choice');
  if (op === 'review-item') for (const k of ['commit', 'task', 'batch']) if (k in e) flags.push(`--${k}`);
  if (op === 'review-item' && REJECTS.includes(e.reject)) flags.push(`--reject ${e.reject}`);
  if (op === 'cancel' && e.keep === true) flags.push('--keep');
  for (const k of ['remark', 'answer', 'note']) if (k in e) flags.push(`+ ${k}`);
  return [op, id, ...parts].join(' ') + (flags.length ? ` (${flags.join(', ')})` : '');
}

/**
 * The dialog's reason for a batch file (approvalAsk callText): "3 operations: set A-1 waiting; edit B-2 (--json
 * priority_bonus); cancel C-3 (+ remark)". Ids and operations only: a remark, answer, note or bonus is named, never shown.
 */
function opsSummary(entries, { max = 20 } = {}) {
  if (!Array.isArray(entries)) return 'not a list of operations';
  const parts = entries.slice(0, max).map(opText);
  const more = entries.length > max ? `; and ${entries.length - max} more` : '';
  return `${entries.length} ${entries.length === 1 ? 'operation' : 'operations'}: ${parts.join('; ')}${more}`;
}

/** A changelog group id for one batch (the value of RAVENSEAT_CHANGE_GROUP); `rand` is for tests. */
function newGroupId(now = Date.now(), rand = Math.random) {
  return `apply-${Number(now).toString(36)}-${Math.floor(rand() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

// ---- What `ravenseat undo` covers (APPLY-UNDO-1, LOG-4) ----------------------------------------------------------------
// undo rolls back the changelog (lib/logic/edit.js), which holds only task and project fields. Per operation:
//   edit         undo; a json key of lib/logic/edit.js UNDO_BLOCKED is named (edit ignores it; it needs its own command)
//   cancel       undo (a logged cancel of a waiting or proposed task); with keep, the catalog entry stays: partly
//   set          manual: a status change is not in the changelog
//   resolve      manual: the answer, the mission bonus, the closed blocks and the checkpoint or triage choice are not in
//                it (only an option's added files are, cli/owner.mjs applyChoiceAction)
//   review-item  partly: the item's fields on the task are in it; a review-rest task it made is not

/**
 * How `ravenseat undo` covers one checked operation. `blocked` = the fields undo never rolls back (edit.js UNDO_BLOCKED).
 * @returns {{ kind: 'undo'|'partly'|'manual', why: string }}
 */
function undoKind(e, { blocked = [] } = {}) {
  const id = isObject(e) && typeof e.id === 'string' ? e.id.trim() : '?';
  switch (e?.op) {
    case 'edit': {
      const keys = isObject(e.json) ? Object.keys(e.json).filter((k) => blocked.includes(k)) : [];
      // edit drops these keys before it writes (cli/taskEdit.mjs): they change nothing, so there is nothing to undo.
      return keys.length
        ? { kind: 'manual', why: `${keys.join(', ')} ignored by edit (set them with their own commands); the other keys undo rolls back` }
        : { kind: 'undo', why: 'the changed fields are in the changelog' };
    }
    case 'cancel':
      return e.keep === true
        ? { kind: 'partly', why: `undo puts the task back; the catalog's "Not building" entry (keep) stays` }
        : { kind: 'undo', why: 'a logged cancel of a waiting or proposed task' };
    case 'set':
      return { kind: 'manual', why: `a status change is not in the changelog; set it back with ravenseat set ${id} <status>` };
    case 'resolve':
      return {
        kind: 'manual',
        why: 'the answer, the mission bonus, the closed blocks and a checkpoint or triage choice are not in the changelog',
      };
    case 'review-item':
      return { kind: 'partly', why: 'undo reopens the item on the task; a review-rest task it made stays' };
    default:
      return { kind: 'manual', why: 'not a known operation' };
  }
}

/** "3. A-1 edit" for a plan item. */
const planName = (p) => `${p.at}. ${p.id} ${p.op}`;

/** The plan items undo does not fully cover, each with its kind and why. */
function manualOf(items, entries, opts) {
  return items
    .map((p) => ({ p, u: undoKind(entries[p.at - 1], opts) }))
    .filter((x) => x.u.kind !== 'undo')
    .map((x) => `${planName(x.p)} (${x.u.kind === 'partly' ? 'partly: ' : ''}${x.u.why})`);
}

/**
 * The lines `ravenseat apply` prints before it runs anything: how many operations undo rolls back, and each one it does
 * not fully cover, so the owner knows before the batch writes.
 */
function beforeRunLines(plan, entries, opts = {}) {
  const manual = manualOf(plan, entries, opts);
  const n = plan.length;
  const word = n === 1 ? 'operation' : 'operations';
  if (!manual.length) return [`Undo: all ${n} ${word} can be rolled back by undo as one unit.`];
  return [
    `Undo: ${n - manual.length} of ${n} ${word} can be rolled back by undo; the rest need manual reversal.`,
    `Manual reversal (${manual.length}): ${manual.join('; ')}`,
  ];
}

/**
 * The summary `ravenseat apply` prints after the run (APPLY-UNDO-1): Applied / Failed / Not run, then Undo available and
 * Manual reversal for the operations that ran. `results` = one boolean per operation that ran, in order (the run stops at
 * the first false). A batch that stopped part-way is said not to be one unit.
 */
function afterRunLines(plan, entries, results, opts = {}) {
  const ran = plan.slice(0, results.length);
  const applied = ran.filter((_, i) => results[i]);
  const failed = ran.filter((_, i) => !results[i]);
  const notRun = plan.slice(results.length);
  const out = [`Applied ${applied.length}, Failed ${failed.length}, Not run ${notRun.length}.`];
  if (failed.length) out.push(`Failed: ${failed.map(planName).join(', ')}`);
  if (notRun.length) out.push(`Not run: ${notRun.map(planName).join(', ')}`);
  const manual = manualOf(applied, entries, opts);
  const undo = applied.filter((p) => undoKind(entries[p.at - 1], opts).kind === 'undo');
  out.push(`Undo available: ${undo.length}${undo.length ? ` (${undo.map(planName).join(', ')})` : ''}`);
  if (manual.length) out.push(`Manual reversal: ${manual.length} (${manual.join('; ')})`);
  if (failed.length || notRun.length) {
    const at = failed[0]?.at ?? notRun[0]?.at;
    out.push(
      `The batch stopped at operation ${at}: it is not one unit. What ran before it stays; undo rolls back only what those operations logged.`,
    );
  }
  return out;
}

// ---- Binding the run to the content the dialog showed (APPLY-DIGEST-1) -------------------------------------------------
// The owner dialog (lib/approvalAsk.js) reads the file when it asks and the command reads it again when it runs. The dialog
// shows a short sha256 of the file's bytes; `apply --file <f> --digest <hex>` and `decide --apply <f> --digest <hex>` read
// the bytes once, refuse before anything runs when they no longer match, and parse those same bytes.

/** The hex characters the dialog shows (and the fewest a --digest may give). */
const DIGEST_SHOWN = 12;
const DIGEST = /^[0-9a-f]{12,64}$/;

/** The full sha256 (hex) of a file's bytes (a Buffer or a string). */
function fileDigest(bytes) {
  return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
}

/** The short digest the dialog shows. */
const shortDigest = (bytes) => fileDigest(bytes).slice(0, DIGEST_SHOWN);

/**
 * Why the bytes do not match a given --digest, or null when they do. `given` = the flag's value (12 to 64 hex
 * characters, any case: a prefix of the file's sha256). A missing or malformed value is refused, never ignored.
 */
function digestError(given, bytes) {
  const g = typeof given === 'string' ? given.trim().toLowerCase() : '';
  if (!DIGEST.test(g)) return `--digest must be ${DIGEST_SHOWN} to 64 hex characters (the sha256 the dialog showed)`;
  const now = fileDigest(bytes);
  return now.startsWith(g)
    ? null
    : `the file changed after the dialog showed it (--digest ${g.slice(0, DIGEST_SHOWN)}, the file is now ${now.slice(0, DIGEST_SHOWN)})`;
}

/**
 * The --digest value in an argument list, `--digest <hex>` or `--digest=<hex>` (the last one wins): undefined when the
 * flag is absent, '' when it is there without a value (refused by digestError, never read as absent).
 */
function digestArg(args) {
  let out;
  (args ?? []).forEach((x, i) => {
    if (x === '--digest') out = typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--') ? args[i + 1] : '';
    else if (typeof x === 'string' && x.startsWith('--digest=')) out = x.slice('--digest='.length);
  });
  return out;
}

/**
 * The entries of a batch or answer file from its bytes, checked against --digest first (`digest` = digestArg's value;
 * undefined = no flag, the run is not bound). Returns { error } (nothing may run) or { entries, digest, bound }, where
 * `digest` is the short sha256 of the same bytes.
 */
function boundEntries(bytes, digest) {
  if (digest !== undefined) {
    const why = digestError(digest, bytes);
    if (why) return { error: why };
  }
  try {
    const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
    // A byte order mark (a PowerShell write) is dropped before parsing.
    const entries = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return { entries, digest: shortDigest(bytes), bound: digest !== undefined };
  } catch (e) {
    return { error: `not readable JSON (${e.message})` };
  }
}

module.exports = {
  digestArg,
  boundEntries,
  OPS,
  STATUSES,
  MAX_OPS,
  opsPlan,
  opsSummary,
  newGroupId,
  undoKind,
  beforeRunLines,
  afterRunLines,
  DIGEST_SHOWN,
  fileDigest,
  shortDigest,
  digestError,
};
