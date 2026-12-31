// =============================================================
// taskTypes.js: the project's own task types (TYPE-DATA-1): a name on top of one of the four classes.
//
// The types are the setting `taskTypes`; queue.json `taskTypes` can turn one off or change its client, model and effort.
// A task names one in `type` and keeps its class, so code that reads the class is not touched. A fault never stops
// anything: a wrong value is left out, and a type that cannot be used leaves the task to its class. Each gives one line.
//
// Pure, except that a caller with only a task gets the override read from queue.json (savedQueue). What a start takes from
// a type: lib/taskFields.js clientChoice and lib/routeTable.js modelFor; its reviews: lib/queueHelpers.js reviewersForTask; its
// gates: lib/gateClass.js gatesForTask. Also used by cli/tasks.mjs, cli/taskEdit.mjs,
// cli/types.mjs, cli/view.mjs, cli/doctor.mjs, cli/ciWatch.mjs and lib/githubIssues.js. Tested in lib/__tests__/
// taskTypes.test.ts, taskTypeBuild.test.ts and taskTypeMatch.test.ts.
// =============================================================
'use strict';

const BASES = Object.freeze(['K', 'U', 'D', 'D+']);
/** The classes that change files, by how much they are checked. U hands in a report, so it is neither above nor below. */
const RANK = Object.freeze({ K: 1, D: 2, 'D+': 3 });
/** What a person writes for "no type, and choose none for me". */
const NONE = 'none';
/** A red CI run and a new issue are not here: their own settings name a type (push.ciFixType, issues.labelMap). */
const TRIGGERS = Object.freeze(['merge', 'schedule']);
/** What the override in queue.json can change; `off` comes on top. */
const OVERRIDES = Object.freeze(['client', 'model', 'effort']);
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A role is a reviewer's name, with the same limits as in lib/clientRoutes.js. */
const ROLE = /^[a-z0-9][a-z0-9-]{0,79}$/;
/**
 * A review step's name stands in the name of its report file (lib/reviewItems.js fileReportName) and first in the id of each
 * finding, which starts with a letter where a person or a commit names one (cli/reviewItem.mjs KEY).
 */
const STEP_NAME = /^(?=.{1,40}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const EVERY = /^[1-9]\d{0,3}[hd]$/;
/** A key that is a comment, as everywhere in the config; doctor reads the raw file, so it is skipped here too. */
const COMMENT = /^[$_]/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A value from the file as it is safe to print: quoted, on one line, cut. */
const quote = (v) => JSON.stringify(typeof v === 'string' ? v.slice(0, 40) : v)?.slice(0, 60) ?? String(v);
const oneLine = (s) => s.replace(/[\p{C}\s]+/gu, ' ').trim();
/** The four classes under the name a person may write them with, `d+` too. */
const shippedName = (name) => BASES.find((b) => b === String(name).trim().toUpperCase()) ?? null;

// ---- Reading one value: (value, where it stands, bad) gives the value to use, or undefined after bad(text, where) ----

const text = (max) => (v, at, bad) =>
  typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : bad(`${at} must be text of 1 to ${max} characters`, at);
const onOff = (v, at, bad) => (typeof v === 'boolean' ? v : bad(`${at} must be true or false`, at));
const oneOf = (list) => (v, at, bad) => (list.includes(v) ? v : bad(`${at} is ${quote(v)}, not one of ${list.join(', ')}`, at));
const pattern = (re, what) => (v, at, bad) => (typeof v === 'string' && re.test(v.trim()) ? v.trim() : bad(`${at} must be ${what}`, at));
const textList = (v, at, bad) =>
  Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.trim()) ? v.map((x) => x.trim()) : bad(`${at} must be a list of texts`, at);

function client(v, at, bad) {
  const known = require('./clients/index.js').clientIds();
  const id = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return known.includes(id) ? id : bad(`${at} names the unknown client ${quote(v)} (known: ${known.join(', ')})`, at);
}

/** Model and effort by the rules a task's own have (lib/modelRouting.js); their text starts with the field's name. */
const routed = (key) => (v, at, bad) => {
  const MR = require('./modelRouting.js');
  const [wrong] = MR[`${key}Errors`]({ [key]: v });
  if (wrong) return bad(`${at}${wrong.slice(key.length)}`, at);
  return MR.normalizeModelAndEffort({ [key]: v })[key];
};

/** An object with these fields, each read on its own. One without a field in `required` is left out as a whole. */
const fields = (spec, required = []) => (v, at, bad) => {
  if (!isObject(v)) return bad(`${at} must be an object`, at);
  const out = {};
  for (const [key, value] of Object.entries(v)) {
    if (COMMENT.test(key) || value === null) continue;
    const where = at ? `${at}.${key}` : key;
    if (!Object.hasOwn(spec, key)) {
      bad(`the field ${at ? `${at}.` : ''}${NAME.test(key.toLowerCase()) ? key : quote(key)} is unknown`, where);
      continue;
    }
    const read = spec[key](value, where, bad);
    if (read !== undefined) out[key] = read;
  }
  const missing = required.find((key) => !Object.hasOwn(out, key));
  if (!missing) return out;
  return isObject(v) && v[missing] != null ? undefined : bad(`${at} needs ${missing}`, `${at}.${missing}`);
};

/** A list of such objects. One that is wrong is left out; a list where all are wrong counts as not set. */
const listOf = (item) => (v, at, bad) => {
  if (!Array.isArray(v)) return bad(`${at} must be a list`, at);
  const read = v.map((x, i) => item(x, `${at}[${i}]`, bad)).filter((x) => x !== undefined);
  return read.length || !v.length ? read : undefined;
};

const run = { client, model: routed('model'), effort: routed('effort') };
const role = pattern(ROLE, 'a name of lower case letters, digits and dashes');
const stepName = pattern(STEP_NAME, '1 to 40 lower case letters and digits, a letter first, with single dashes between them');
const trigger = fields({ on: oneOf(TRIGGERS), paths: textList, every: pattern(EVERY, 'a time such as 12h or 7d'), title: text(200), mission: text(4000), start: onOff }, ['on']);

const readType = fields({
  label: text(60),
  base: oneOf(BASES),
  mission: text(4000),
  build: fields(run),
  reviews: listOf(fields({ role, name: stepName, ...run, labels: textList, paths: textList, mostlyPaths: textList, blocks: onOff }, ['role'])),
  gates: textList,
  match: fields({ labels: textList, paths: textList }),
  triggers: listOf((v, at, bad) => {
    const t = trigger(v, at, bad);
    return t?.on === 'schedule' && !t.every ? (v.every == null ? bad(`${at} needs every`, `${at}.every`) : undefined) : t;
  }),
});
const readOverride = fields({ off: onOff, ...run });

/** The shape of one type for the config file's JSON Schema (lib/configSchema.js); the readers above check the values. */
function schema() {
  const shape = (properties, required) => ({ type: 'object', properties, patternProperties: { '^[_$]': {} }, additionalProperties: false, ...(required ? { required } : {}) });
  const said = (type, description) => ({ type, description });
  const texts = (description) => ({ type: 'array', items: { type: 'string' }, description });
  const who = {
    client: said('string', 'The client that runs it, such as claude or codex. It gets the code.'),
    model: said('string', "The model, by the client's own name for it."),
    effort: { enum: [...require('./modelRouting.js').EFFORT_LEVELS] },
  };
  const review = {
    role: said('string', 'The reviewer: the name of its agent file.'),
    name: said('string', 'A name for the step, so one role can run twice.'),
    ...who,
    labels: texts('Only for a task with one of these labels.'),
    paths: texts('Only when a changed file matches.'),
    mostlyPaths: texts('Only when most changed files match.'),
    blocks: said('boolean', 'false: its findings do not stop the merge.'),
  };
  const start = {
    on: { enum: [...TRIGGERS] },
    paths: texts('Only when a changed file matches.'),
    every: said('string', 'How often, for a schedule: 12h or 7d. Only while Ravenseat runs.'),
    title: said('string', 'The title of the task.'),
    mission: said('string', 'What the task is to do.'),
    start: said('boolean', 'true: approved at once, but only when the type was saved on the board. Otherwise it is a proposal.'),
  };
  return shape({
    label: said('string', 'The name people see.'),
    base: { enum: [...BASES], description: 'The class it builds on.' },
    mission: said('string', 'Text added to the mission of each task.'),
    build: shape(who),
    reviews: { type: 'array', items: shape(review, ['role']), description: 'The reviewers, instead of those of the base.' },
    gates: texts('Commands that must pass, instead of the quick gates of its class.'),
    match: shape({ labels: texts('Labels that choose this type.'), paths: texts('Files that choose this type.') }),
    triggers: { type: 'array', items: shape(start, ['on']), description: 'When a task of this type is made by itself.' },
  }, ['base']);
}

/** Why a type cannot have this name, or null. */
function nameFault(name) {
  if (shippedName(name)) return 'the name is one of the built-in types';
  if (name.trim().toLowerCase() === NONE) return 'the name none means a task without a type';
  return NAME.test(name) ? null : 'the name must be 1 to 40 lower case letters, digits and dashes';
}

/** Why the type cannot be used without its base, or null. `base`: what was read of it. */
const baseFault = (raw, base) => (base ? null : raw.base == null ? 'it has no base (K, U, D or D+)' : `base is ${quote(raw.base)}, not one of ${BASES.join(', ')}`);

/**
 * Every fault in a type that a person is about to save, as { at, text }: `at` is the field (`name`, `build.model`,
 * `reviews[1].role`). A saved type with a fault is used without the wrong value (typesOf); here the person can put it right.
 * @param {{ cfg: object, queue?: object|null }} o where the names of the reviewers are, for the names of the steps
 */
function checkType(name, raw, { cfg, queue = null }) {
  const faults = [];
  const bad = (t, at) => void faults.push({ at, text: t });
  const wrongName = nameFault(String(name ?? ''));
  if (wrongName) bad(wrongName, 'name');
  if (!isObject(raw)) return [...faults, { at: 'base', text: 'it must be an object with a base' }];
  readType(raw, '', bad);
  if (raw.base == null) bad(baseFault(raw, null), 'base');
  const word = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const steps = (Array.isArray(raw.reviews) ? raw.reviews : []).map((s, i) => ({ role: word(s?.role), name: word(s?.name), i })).filter((s) => s.role);
  const say = (why, _then, { i }) => bad(`${why}: give this step another name`, `reviews[${i}].name`);
  const seen = new Map();
  for (const step of namedSteps(steps, { cfg, queue, say }) ?? []) {
    const first = seen.get(stepKey(step));
    if (first === undefined) seen.set(stepKey(step), step.i);
    else bad(`reviews[${step.i}].role is the same reviewer as step ${first + 1}: to run it twice, give this step a name`, `reviews[${step.i}].role`);
  }
  return faults;
}

/** A reviewer's name as a finding's short key has it, without `reviewer-` (lib/reviewItems.js namesOf): two may not share it. */
const shortName = (name) => name.replace(/^reviewer-/, '');

/**
 * The steps whose name can tell them apart: reports, findings and the merge go by it. One with a name an earlier step has,
 * or that is also a reviewer, is left out: `say` gets why, what then happens, and the step. A step named as its own role has no name.
 */
function namedSteps(steps, { cfg, queue, say }) {
  if (!steps?.some((s) => s.name)) return steps;
  const roles = new Set([...require('./queueHelpers.js').knownReviewers(cfg, queue), ...steps.map((s) => s.role)].map(shortName));
  const seen = new Set();
  const out = [];
  for (const step of steps) {
    const { name, ...unnamed } = step;
    if (!name || name === step.role) out.push(unnamed);
    else if (roles.has(shortName(name))) say(`the name ${name} is also a reviewer`, 'that step is left out', step);
    else if (seen.has(shortName(name))) say(`two steps have the name ${name}`, 'the later one is left out', step);
    else {
      seen.add(shortName(name));
      out.push(step);
    }
  }
  return out.length ? out : undefined;
}

/** Where a type is written, as `types` shows it. */
const sourceOf = (row) => (row.plugin ? `plugin ${row.plugin}` : 'queue.config.json');

/** Is there a type at all, the project's own or one a plugin that is on brings? */
const hasTypes = (cfg) => (isObject(cfg?.taskTypes) && Object.keys(cfg.taskTypes).length > 0) || require('./pluginManifest.js').pluginTypes(cfg).types.length > 0;

/**
 * The project's types, then those of the plugins that are on (lib/pluginManifest.js pluginTypes; their rows have `plugin`),
 * checked, with the override of queue.json on top. A name whose type cannot be used has `type`
 * null and says why in `broken`. `from` says where each of client, model and effort is from.
 * @param {{ cfg: object, queue?: object|null }} o
 * @returns {{ types: Map<string, { type: object|null, base: string|null, off: boolean, broken: string|null, from: object }>, problems: { name: string|null, text: string }[] }}
 */
function typesOf({ cfg, queue = null }) {
  const types = new Map();
  const problems = [];
  const own = cfg?.taskTypes;
  if (own != null && !isObject(own)) problems.push({ name: null, text: 'the setting taskTypes must be an object, so no type is read' });
  const brought = require('./pluginManifest.js').pluginTypes(cfg);
  problems.push(...brought.problems.map((t) => ({ name: null, text: t })));
  const mine = Object.entries(isObject(own) ? own : {}).map(([name, raw]) => ({ name, raw, plugin: null }));
  for (const { name, raw, plugin } of [...mine, ...brought.types]) {
    if (COMMENT.test(name)) continue;
    // The project's own type wins without a word, since the user wrote it. Between two plugins the first one wins.
    if (plugin && types.has(name)) {
      const first = types.get(name).plugin;
      if (first) problems.push({ name, text: `the plugins ${first} and ${plugin} both bring it, so the one from ${first} is used` });
      continue;
    }
    const at = problems.length;
    const bad = (t) => void problems.push({ name, text: `${t}, so it is left out` });
    const row = { type: null, base: null, off: false, broken: nameFault(name), from: {}, ...(plugin ? { plugin, setsReviews: raw.reviews != null } : {}) };
    if (!row.broken && !isObject(raw)) row.broken = 'it must be an object with a base';
    if (!row.broken) {
      const read = readType(raw, '', bad);
      if (read.reviews) read.reviews = namedSteps(read.reviews, { cfg, queue, say: (why, then) => void problems.push({ name, text: `reviews: ${why}, so ${then}` }) });
      if (!read.reviews) delete read.reviews;
      row.base = read.base ?? null;
      row.broken = baseFault(raw, row.base);
      if (row.base) row.type = { name, ...read };
    }
    // One line for a type that cannot be used: what else is wrong in it changes nothing.
    if (row.broken) problems.splice(at, Infinity, { name, text: `${row.broken}, so its tasks run as their class` });
    for (const key of OVERRIDES) if (row.type?.build && Object.hasOwn(row.type.build, key)) row.from[key] = sourceOf(row);
    types.set(name, row);
  }
  override(queue?.taskTypes, types, problems);
  return { types, problems };
}

/** Puts the override of queue.json on the types (changes `types` and `problems`). */
function override(own, types, problems) {
  if (own == null) return;
  if (!isObject(own)) return void problems.push({ name: null, text: 'taskTypes in queue.json must be an object, so no override is read' });
  for (const [name, raw] of Object.entries(own)) {
    if (COMMENT.test(name)) continue;
    const row = types.get(name);
    if (!row) {
      problems.push({ name, text: 'queue.json changes it, but it is not in taskTypes, so the change does nothing' });
      continue;
    }
    const { off = false, ...build } = readOverride(raw, 'queue.json', (t) => void problems.push({ name, text: `${t}, so it is left out` })) ?? {};
    row.off = off;
    if (!row.type || !Object.keys(build).length) continue;
    row.type = { ...row.type, build: { ...row.type.build, ...build } };
    for (const key of Object.keys(build)) row.from[key] = 'queue.json';
  }
}

/** The type a task names, or null: none, or a value that is no text. */
const typeName = (task) => (typeof task?.type === 'string' && task.type.trim() ? task.type.trim().toLowerCase() : null);

/**
 * The project's queue.json, for callers that have only the task: they must all see the same override. A config without a
 * root has no such file. One that cannot be read counts as no override; the command that reads the queue says it is broken.
 */
function savedQueue(cfg) {
  if (!cfg?.root) return null;
  const path = require('node:path');
  const folder = process.env.QUEUE_FOLDER ?? path.join(cfg.root, cfg.dataFolder ?? '');
  try {
    return require('./store/fileBackend.js').readJson(path.join(folder, 'queue.json'), { onCorrupt: 'empty', cache: true });
  } catch {
    return null; // error-ignored: said by every command that reads the queue
  }
}

/** The row of the type a task names (typesOf), or null for a task without one; nothing is read then. */
function rowOf(task, { cfg = require('./queueConfig.js').config(), queue } = {}) {
  const name = typeName(task);
  return name ? (typesOf({ cfg, queue: queue === undefined ? savedQueue(cfg) : queue }).types.get(name) ?? null) : null;
}

/**
 * The checked type of a task, or null: it names none, or one that is unknown, turned off or cannot be used. The class
 * then decides alone. Without `queue` the override is read from the project's queue.json.
 */
function typeOf(task, o) {
  const row = rowOf(task, o);
  return row?.type && !row.off ? row.type : null;
}

/** What a start takes from the type and saves on the attempt: its name, and the client, model and effort it gives. Null: no type. */
function buildOf(task, o) {
  const type = typeOf(task, o);
  return type && { type: type.name, ...type.build };
}

/** What tells two review steps of a type apart: the name, so one role can run twice, else the role. */
const stepKey = (step) => step.name ?? step.role;

/**
 * The review steps of a task's type for review round `round`: { type, steps }, or null when its type sets none that can be
 * read, so the class decides. A round that has started keeps the steps it started with (lib/reviewItems.js noteSteps), also
 * when the type was changed or turned off since. `lines` gets what was left out and what was kept, as text without a period.
 */
function reviewsOf(task, { cfg, queue, round = null, lines = [] }) {
  const name = typeName(task);
  const started = require('./reviewItems.js').stepsOf(task, round);
  if (!name && !started) return null;
  const { types, problems } = typesOf({ cfg, queue: queue === undefined ? savedQueue(cfg) : queue });
  const row = types.get(name);
  const type = row?.type && !row.off ? row.type : null;
  if (started) {
    if (JSON.stringify([type?.name, type?.reviews]) !== JSON.stringify([started.type, started.steps]))
      lines.push(`it changed after review round ${round} started, so this round keeps the reviews it had`);
    return { type: started.type, steps: started.steps };
  }
  if (!type) return null;
  lines.push(...problems.filter((p) => p.name === name && p.text.startsWith('reviews')).map((p) => p.text));
  return type.reviews ? { type: name, steps: type.reviews } : null;
}

/** Does the task's type decide the reviews of round `round`, also when none of them can be used (reviewsOf is then null)? */
function setsReviews(task, { cfg, queue, round = null }) {
  if (require('./reviewItems.js').stepsOf(task, round)) return true;
  const row = rowOf(task, { cfg, queue });
  return Boolean(row?.type) && !row.off && (row.plugin ? row.setsReviews : cfg?.taskTypes?.[row.type.name]?.reviews != null);
}

/**
 * The map lib/reviewerStart.js reads the client, model and effort of each reviewer from: the task's own `routes`
 * (client_routes) first, then the step of its type (`reviewers`: reviewersForTask's rows), then the setting. What a step
 * leaves out comes from the setting, or from the client that leads. The task's routes as they are when no step says anything.
 * The map is by role, so a step with a name is asked for alone (cli/merge/receiveRecord.mjs stepRoutes).
 */
function reviewRoutes(reviewers, { routes, cfg, hostId }) {
  const { routeFor } = require('./clientRoutes.js');
  const out = {};
  for (const { type, client: named, model, effort } of reviewers) {
    if ((!named && !model && !effort) || routeFor(type, { routes, cfg: {} })) continue;
    const set = routeFor(type, { cfg });
    const base = set?.client && (!named || named === set.client) ? set : { client: hostId };
    const [m, e] = [model ?? base.model, effort ?? base.effort];
    out[type] = { client: named ?? base.client, ...(m ? { model: m } : {}), ...(e ? { effort: e } : {}) };
  }
  return Object.keys(out).length ? { ...routes, ...out } : routes;
}

/** The line receive prints for the reviews a type gave a delivery: who runs with what, and which do not stop the merge. */
function reviewLine(type, reviewers) {
  const says = (x) => [x.name && x.type, x.client && `on ${x.client}`, x.model && `model ${x.model}`, x.effort && `effort ${x.effort}`, x.blocks === false && 'does not stop the merge'].filter(Boolean).join(', ');
  const steps = reviewers.filter((x) => x.step).map((x) => (says(x) ? `${x.name ?? x.type} (${says(x)})` : x.type));
  return steps.length ? `Reviews of task type ${type}: ${steps.join('; ')}.` : null;
}

/** The type's text for the mission, or null. A task that started with the type keeps the text when the type is turned off. */
function missionOf(task, o) {
  const row = rowOf(task, o);
  const kept = row?.off && task.attempts?.at?.(-1)?.typed?.type === row.type?.name;
  return (row?.off && !kept ? null : row?.type?.mission) ?? null;
}

/** Does a type in use name a client? Then a task that names the leading client says something (lib/clientRoutes.js choosesTasks). */
function namesClient(cfg) {
  if (!hasTypes(cfg)) return false;
  return [...typesOf({ cfg, queue: savedQueue(cfg) }).types.values()].some((row) => !row.off && row.type?.build?.client);
}

const nameText = (name) => (NAME.test(name) ? name : quote(name));
const problemLine = ({ name, text: t }) => `${name === null ? 'Task types' : `Task type ${nameText(name)}`}: ${t}.`;

/** Why the type a task names does not count, or null. */
function whyNot(row) {
  if (!row) return 'is not in taskTypes';
  if (row.broken) return `cannot be used (${row.broken})`;
  return row.off ? 'is turned off' : null;
}

/**
 * Makes `type` and `class` of a new or edited task agree (changes `task`): the name is stored trimmed in lower case, a
 * task without a class gets the base, and one of the four names is the class itself. A task whose type gives no base gets
 * D, the class with a review. `fallback` false leaves the class out instead (lite fills it in).
 * @returns {string|null} what was left out, in one line
 */
function settleType(task, { cfg, queue = null, fallback = true }) {
  if (!isObject(task) || !Object.hasOwn(task, 'type')) return null;
  const given = task.type;
  const name = typeName(task);
  if (!name || name === NONE) {
    delete task.type;
    return given == null || given === '' || typeof given === 'string' ? null : `type must be text, so it is left out`;
  }
  const shipped = shippedName(name);
  if (shipped) {
    delete task.type;
    if (task.class == null) task.class = shipped;
    return task.class === shipped ? null : `type ${shipped} is left out: the task has class ${task.class}`;
  }
  task.type = name;
  if (task.class == null) {
    const base = typesOf({ cfg, queue }).types.get(name)?.base ?? (fallback ? 'D' : null);
    if (base) task.class = base;
  }
  return null;
}

/**
 * The lines add and edit say about one task's type: why it does not count, else what is wrong inside it. No colon after
 * the type's name: `add` cuts a warning there when it folds several into one (lib/startChecks.js shortWarning).
 */
function taskLines(task, { cfg, queue = null }) {
  const name = typeName(task);
  if (!name) return [];
  const { types, problems } = typesOf({ cfg, queue });
  const why = whyNot(types.get(name));
  if (why) return [`WARNING: ${task.id}: type ${nameText(name)} ${why}, so it runs as class ${task.class}.`];
  return problems
    .filter((p) => p.name === name || p.name === null)
    .map((p) => `WARNING: ${task.id}: ${p.name === null ? p.text : `in type ${name}, ${p.text}`}.`);
}

const above = (base, cls) => RANK[base] > RANK[cls];

/** Why a match may not put this type on the task, or null: it never lowers the class, and never makes the add refused. */
function matchStop(task, { name, base }, cli) {
  if (task.batched === true && base === 'D+') return 'the task is in the batch queue, which takes no D+';
  if (task.class == null || task.class === base || above(base, task.class)) return null;
  return `it builds on ${base} and the task is class ${task.class}. To set it: ${cli} edit ${task.id} --type ${name}`;
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
const shown = (v) => oneLine(v).slice(0, 80);

/** Every type whose `match` fits the task, as { name, base, why }: those a label chose first, then those a file chose. */
function fitting(task, usable) {
  const { matchesAny } = require('./queueHelpers.js');
  const labels = new Set(strings(task.labels).map((x) => x.toLowerCase()));
  const files = strings(task.owned_files).map((x) => x.replace(/\s*\((?:new|ny)\)$/i, ''));
  const byLabel = [];
  const byFile = [];
  for (const { name, base, match } of usable) {
    const label = match.labels?.find((x) => labels.has(x.toLowerCase()));
    const file = label || !match.paths ? null : files.find((x) => matchesAny(x, match.paths));
    if (label) byLabel.push({ name, base, why: `label ${shown(label)}` });
    else if (file) byFile.push({ name, base, why: `file ${shown(file)}` });
  }
  return [...byLabel, ...byFile];
}

/**
 * Gives each new task the first type that fits, by label and then by file (sets `type` and `class`). `byHand[i]` true: the
 * person chose for task i, so it is not touched. Nothing without `taskTypes`. Call it on the expanded files, before the
 * class is read.
 * @returns {string[]} one line per task that a type fits or that has no files to go by, and one per fault in a `match`
 */
function matchNew(tasks, { cfg, queue = null, byHand = [], cli = 'ravenseat' }) {
  if (!hasTypes(cfg)) return [];
  const { types, problems } = typesOf({ cfg, queue });
  const usable = [...types.values()].filter((row) => row.type?.match && !row.off).map((row) => row.type);
  const lines = [];
  let looked = false;
  for (const [i, task] of tasks.entries()) {
    // A class that is none of the four is refused by validate; a type must not hide it.
    if (!isObject(task) || byHand[i] || (task.class != null && !BASES.includes(task.class))) continue;
    looked = true;
    const id = task.id ?? '(without id)';
    const [first, ...others] = fitting(task, usable);
    if (!first) {
      if (!strings(task.owned_files).length && usable.some((t) => t.match.paths)) lines.push(`${id}: no type chosen; it names no files to go by.`);
      continue;
    }
    const also = others.length ? ` Also fits: ${others.map((x) => x.name).join(', ')}.` : '';
    const stop = matchStop(task, first, cli);
    if (stop) {
      lines.push(`${id}: type ${first.name} fits (${first.why}) but is not set: ${stop}.${also}`);
      continue;
    }
    const raised = task.class != null && task.class !== first.base ? `, class ${first.base} instead of ${task.class}` : '';
    task.type = first.name;
    task.class = first.base;
    lines.push(`${id}: type ${first.name}, chosen by ${first.why}${raised}. Another: --type <name>, or none.${also}`);
  }
  // A type that a task got says all its faults through taskLines.
  const used = new Set(tasks.map(typeName));
  if (looked) lines.push(...problems.filter((p) => /^(?:the field )?match\b/.test(p.text) && !used.has(p.name)).map(problemLine));
  return lines;
}

/**
 * A type as another setting names it: { name, base }, where one of the four has no name of its own. { why } when it cannot
 * be used, and null when none is named.
 */
function namedType(value, { cfg, queue = null }) {
  if (value == null || value === '') return null;
  const name = typeName({ type: value });
  if (!name) return { why: 'is not the name of a type' };
  if (name === NONE) return null;
  if (shippedName(name)) return { name: null, base: shippedName(name) };
  const row = typesOf({ cfg, queue }).types.get(name);
  const why = whyNot(row);
  return why ? { why } : { name, base: row.base };
}

/**
 * What the fix task of a red CI run gets from `push.ciFixType`: { type, klass, problem }. Never below K, and K for a type
 * on U, since the task has to change files.
 */
function ciFixType({ cfg, queue = null }) {
  const t = namedType(cfg?.push?.ciFixType, { cfg, queue });
  const problem = t?.why ? `push.ciFixType is ${quote(cfg.push.ciFixType)}, which ${t.why}, so a CI fix task has no type and is class K.` : null;
  return { type: t?.name ?? null, klass: above(t?.base, 'K') ? t.base : 'K', problem };
}

/** The lines show and doctor say: every fault in the setting and the override, and the open tasks with an unknown type. */
function setupLines({ cfg, queue = null }) {
  const { types, problems } = typesOf({ cfg, queue });
  const ci = ciFixType({ cfg, queue }).problem;
  const unknown = new Map();
  for (const o of queue?.tasks ?? []) {
    const name = ['done', 'cancelled'].includes(o?.status) ? null : typeName(o);
    if (name && !types.has(name)) unknown.set(name, [...(unknown.get(name) ?? []), o.id]);
  }
  return [
    ...problems.map(problemLine),
    ...(ci ? [ci] : []),
    ...[...unknown].map(([name, ids]) => `${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}: type ${nameText(name)} ${whyNot()}, so the class decides.`),
  ];
}

/** The same lines for show, which has room for three. */
function showLines(o, cli = 'ravenseat') {
  const lines = setupLines(o);
  return lines.length > 3 ? [...lines.slice(0, 3), `${lines.length - 3} more about task types: ${cli} types`] : lines;
}

/** The type as `info` shows it, with what the task takes from it, or null for a task without one. */
function infoLine(task, { cfg, queue = null, hostId = null }) {
  const name = typeName(task);
  if (!name) return null;
  const row = typesOf({ cfg, queue }).types.get(name);
  const why = whyNot(row);
  const started = task.attempts?.at?.(-1)?.typed?.type === name;
  const head = why ? `type: ${nameText(name)} (${why}, ${started ? 'but this task started with it' : `so class ${task.class} decides`})` : `type: ${name} (base ${row.base})`;
  const { gives, notes } = require('./routeTable.js').typeUse(task, { cfg, hostId });
  return [head, ...(gives.length ? [`from it: ${gives.join(', ')}`] : []), ...notes].join('; ');
}

const valueText = (v) => oneLine(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 160);
const listed = (rows) => rows.map(([key, value, from]) => `    ${key}: ${value} (${from})`);

/** What one of the four uses with today's settings, as [what, value, where it is from]; it is not copied into taskTypes. */
function shippedValues(base, cfg, hostId) {
  const { STANDARD } = require('./queueConfig.js');
  const task = { class: base, status: 'waiting' };
  const choice = require('./taskFields.js').clientChoice(task, { cfg, hostId });
  const kind = base === 'U' ? 'investigate' : 'build';
  // The same function a start uses, so a model the client does not take is not shown.
  const { model, effort, explicitEffort, from: modelFrom, effortFrom } = require('./routeTable.js').modelFor(task, { cfg, hostId });
  const from = (set, key) => (set ? key : 'built in');
  const reviewers = Array.isArray(cfg?.reviewers?.[base]) ? cfg.reviewers[base] : [];
  const changed = JSON.stringify(reviewers) !== JSON.stringify(STANDARD.reviewers[base]);
  return [
    ['client', choice.client ?? 'the one that leads the queue', from(choice.client, `clientRoutes.${kind}`)],
    ['model', model ?? "the client's default", from(model, modelFrom === 'Routing' ? `clientRoutes.${kind}` : `models.byClass.${base}`)],
    ['effort', effort, from(explicitEffort, effortFrom ? `clientRoutes.${kind}` : 'models')],
    ['reviews', reviewers.map(valueText).join(', ') || 'none', from(changed, `reviewers.${base}`)],
  ];
}

/** What `ravenseat types` prints: the four, then the project's own, each value with where it comes from. `hostId`: who leads. */
function listLines({ cfg, queue = null, hostId = null }) {
  const { types } = typesOf({ cfg, queue });
  const out = ['Task types:', ...BASES.flatMap((b) => [`  ${b}: built in`, ...listed(shippedValues(b, cfg, hostId))])];
  for (const [name, row] of types) {
    if (!row.type) {
      out.push(`  ${nameText(name)}: not in use`);
      continue;
    }
    const { name: _name, base, build = {}, ...rest } = row.type;
    out.push(`  ${name}: on top of ${base}${row.off ? ', turned off (queue.json)' : ''}`);
    out.push(...listed(OVERRIDES.filter((k) => Object.hasOwn(build, k)).map((k) => [k, build[k], row.from[k]])));
    out.push(...listed(Object.entries(rest).map(([k, v]) => [k, valueText(v), sourceOf(row)])));
  }
  if (!types.size) out.push('No types of your own (taskTypes in queue.config.json).');
  return [...out, ...setupLines({ cfg, queue })];
}

/** The start of a long text, and how much of it is not shown. */
const startOf = (v, max) => (v.length > max ? `"${v.slice(0, max)}" and ${v.length - max} more characters` : `"${v}"`);

/**
 * What a type changes for its tasks, a line each, for the dialog where the user says yes to a plugin that brings it. Read as
 * the type is when it is used, so a value that is left out then is not here either.
 * @param {object} raw the type as in the file
 */
function changeLines(raw) {
  const type = readType(raw, '', () => undefined);
  if (!type?.base) return ['it has no valid base, so it cannot be used'];
  const { companyOf } = require('./routeTable.js');
  const runs = (x) => [x.client && `client ${x.client} (the code goes to ${companyOf(x.client, x.model)})`, x.model && `model ${x.model}`, x.effort && `effort ${x.effort}`];
  const fits = (x) => [x.labels && `the labels ${x.labels.join(', ')}`, x.paths && `the files ${x.paths.join(', ')}`, x.mostlyPaths && `mostly the files ${x.mostlyPaths.join(', ')}`].filter(Boolean).join(' or ');
  const step = (x) => {
    const says = [...runs(x), x.blocks === false && 'does not stop the merge', fits(x) && `only for ${fits(x)}`].filter(Boolean).join(', ');
    return says ? `${x.role} (${says})` : x.role;
  };
  const madeWhen = (x) => `${x.on === 'schedule' ? `every ${x.every}` : `after a merge${x.paths ? ` that changed ${x.paths.join(', ')}` : ''}`}${x.mission ? `, with the mission ${startOf(oneLine(x.mission), 200)}` : ''}`;
  const built = runs(type.build ?? {}).filter(Boolean).join(', ');
  return [
    built && `builds with ${built}`,
    type.reviews && (type.reviews.length ? `reviewers instead of those of the class: ${type.reviews.map(step).join('; ')}` : 'no reviewers: nobody reviews its tasks'),
    type.gates && `its own checks instead of the quick gates, run on this machine: ${type.gates.join('; ')}`,
    type.match && fits(type.match) && `chosen by itself for a new task with ${fits(type.match)}`,
    type.mission && `adds to the mission: ${startOf(oneLine(type.mission), 200)}`,
    type.triggers?.length && `makes a task by itself, as a proposal you accept: ${type.triggers.map(madeWhen).join('; ')}`,
  ].filter(Boolean).map(oneLine);
}

/**
 * Changes the override of one type in `queue` (the caller writes it under the lock): `off`, `on`, `reset`, or `set` with a
 * field and a value (`standard` takes the value away). A damaged override is replaced.
 * @returns {{ error: string }|{ text: string }}
 */
function changeOverride(queue, { cfg, action, name, field = null, value = null }) {
  const id = String(name ?? '').trim().toLowerCase();
  const all = isObject(queue.taskTypes) ? { ...queue.taskTypes } : {};
  if (shippedName(id)) return { error: `${shippedName(id)} is built in: its client, model and effort are on the Routing tab and in models` };
  // A leftover from a deleted type can always be taken away.
  if (!typesOf({ cfg }).types.has(id) && !(action === 'reset' && Object.hasOwn(all, id))) return { error: `there is no type ${nameText(id)} in taskTypes` };
  const now = isObject(all[id]) ? { ...all[id] } : {};
  if (action === 'reset') delete all[id];
  else if (action === 'off') all[id] = { ...now, off: true };
  else if (action === 'on') {
    delete now.off;
    all[id] = now;
  } else {
    if (!OVERRIDES.includes(field)) return { error: `the field is one of ${OVERRIDES.join(', ')}` };
    let wrong = null;
    const read = value === 'standard' ? null : run[field](value, field, (t) => void (wrong = t));
    if (wrong) return { error: wrong };
    if (read == null) delete now[field];
    else now[field] = read;
    all[id] = now;
  }
  if (isObject(all[id]) && !Object.keys(all[id]).length) delete all[id];
  if (Object.keys(all).length) queue.taskTypes = all;
  else delete queue.taskTypes;
  const said = { off: 'turned off; its tasks run as their class', on: 'on', reset: 'as queue.config.json has it' }[action];
  return { text: `${nameText(id)}: ${said ?? `${field} ${now[field] ?? 'as queue.config.json has it'}`}.` };
}

/** The types a task can be given now, for the forms of the board: { name, label, base }. Empty when only the four are there. */
const choices = (o) => [...typesOf(o).types].filter(([, row]) => row.type && !row.off).map(([name, { type }]) => ({ name, label: type.label ?? name, base: type.base }));

module.exports = { BASES, TRIGGERS, OVERRIDES, schema, checkType, choices, shippedValues, hasTypes, typesOf, typeOf, typeName, buildOf, reviewsOf, setsReviews, stepKey, reviewRoutes, reviewLine, missionOf, namesClient, settleType, taskLines, matchNew, namedType, ciFixType, setupLines, showLines, infoLine, listLines, changeLines, changeOverride };
