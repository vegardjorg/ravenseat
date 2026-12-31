// =============================================================
// lib/pluginDecide.js: a plugin decides the task order or the number of tracks (PLUGIN-DECIDE-1), the model, effort and
// reviewers of a task, and how a track starts (PLUGIN-DECIDE-2).
//
// The user picks one plugin per point in queue.config.json: "pluginDecides": { "order": "<plugin>", "slots": "<plugin>" },
// and "model", "reviewers" and "launch" in the same way. For the first two `fill` asks it before the queue lock (cli/run.mjs), with a fixed limit of 10 seconds, and checks the shape of the answer.
// Anything else than a good answer gives Ravenseat's own order or limit, one row in hooks.log and one line in the output.
// Three time-outs in a row on one point pause the plugin, as the limit on commands does (lib/pluginActions.js): `plugins
// enable` lifts it.
//
// The answer is stored in queue.json (`plugin_decisions`), so everything that calls selectNext on the queue gives the same
// order: fill, next, start, the board and the forecast. It is only an order and a limit: selectNext still checks every
// task's blockers, files and limits, and the memory guard still opens fewer slots (lib/logic/select.js, guards.js). While
// a stored answer on the order counts, the soft file lock is a hard one: two tasks that change the same file never run together. An answer counts
// while the user picks that plugin for the point and it is on and not paused (standing).
//
// The points on a task (PLUGIN-DECIDE-2) store nothing in plugin_decisions, so they never harden the file lock:
//   model      asked by fill and start for the tasks that just started, outside the lock. The answer goes into task.model and
//              task.effort, which every round routes from, and plugin_model says who chose. What the user set stays. A client
//              it chose goes on the attempt that was just reserved (useClient), where a client from the Routing tab is kept too.
//   reviewers  asked by receive after the standard list (chooseReviewers). review_choice on the task says what changed, with
//              `none` when no reviewer the merge gate waits for is left (settleChoice): such a delivery never counts as
//              reviewed (queueHelpers.js agentReviewed).
//   launch     not asked: the plugin's own script is the tracks.launch command (launcherOf, read by trackLauncher.js).
//
// Used by: cli/run.mjs, cli/merge/receive.mjs and receiveRecord.mjs, lib/logic/select.js, guards.js, explain.js and
// monitor.js, lib/queueSchedule.js, trackLauncher.js and clientLaunch.js. The user's page: plugin/docs/queue/plugins.md.
// Tested in pluginDecide.test.ts and pluginDecidePoints.test.ts, and through the real commands in queueAttempt.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'ravenseat.decide.v1';
/** The points whose answer is stored for the whole queue. */
const QUEUE_POINTS = Object.freeze(['order', 'slots']);
const POINTS = Object.freeze([...QUEUE_POINTS, 'model', 'reviewers', 'launch']);
/** The word a plugin that can decide has in `needs` (lib/pluginManifest.js FEATURES). */
const FEATURE = 'decide';
const TIMEOUT_MS = 10_000;
const PAUSE_AFTER = 3;
/** The most tracks a plugin can ask for: a wrong number must not start a whole queue at once. */
const MAX_SLOTS = 20;
const TITLE_MAX = 200;
const WHAT = Object.freeze({ order: 'task order', slots: 'number of tracks', model: 'choice of model and effort', reviewers: 'choice of reviewers', launch: 'way to start tracks' });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The plugin the user picked for a point, or null. */
function pickOf(config, point) {
  const picks = config?.pluginDecides;
  const name = isObject(picks) && Object.hasOwn(picks, point) ? picks[point] : null;
  return name === null || name === '' ? null : String(name);
}

/** What the plugins that ship with Ravenseat decide: a plugin's file only says that it can decide something (FEATURE). */
const SHIPPED = Object.freeze({ 'fair-share': 'slots', team: 'order', machines: 'launch' });

/** The QUEUE_POINTS a plugin can be picked for when it is turned on. A plugin of the user's own may be for either. */
function pointsOf(plugin) {
  if (!plugin.needs.includes(FEATURE)) return [];
  return Object.hasOwn(SHIPPED, plugin.name) ? QUEUE_POINTS.filter((p) => p === SHIPPED[plugin.name]) : [...QUEUE_POINTS];
}

// ---- What is stored in the queue ---------------------------------------------------------------------------------------

/** How long one look at the plugins is reused: the forecast calls selectNext hundreds of times on one queue. */
const STANDING_TTL_MS = 2_000;
/** plugin_decisions object -> { at, order, slots }. A queue that is read again has a new object, so it is looked up again. */
const standings = new WeakMap();

/** For which points a stored answer counts now: its plugin is the one picked, on and not paused. No reading: none counts. */
function standing(decisions) {
  const seen = standings.get(decisions);
  if (seen && Math.abs(Date.now() - seen.at) < STANDING_TTL_MS) return seen;
  const now = { at: Date.now(), order: false, slots: false };
  try {
    const QC = require('./queueConfig.js');
    const config = QC.config({ fresh: true }); // the board runs for days
    const o = { config, root: config.root, folder: QC.dataFolder(), env: process.env };
    for (const p of QUEUE_POINTS) {
      const by = decisions[p]?.by;
      now[p] = Boolean(by) && by === pickOf(config, p) && Boolean(findPlugin(by, o).plugin);
    }
  } catch {
    // error-ignored: Ravenseat's own order and the user's limit apply
  }
  standings.set(decisions, now);
  return now;
}

const storedOf = (queue, point) => {
  const all = queue?.plugin_decisions;
  return isObject(all) && isObject(all[point]) && standing(all)[point] ? all[point] : null;
};

/** Whether an answer of a plugin on the ORDER counts now. The number of tracks does not harden the file lock. */
const decidesOrder = (queue) => storedOf(queue, 'order') !== null;

/**
 * Why selectNext holds a task while a plugin decides the order: one text per file an active task changes too ([] when nothing does).
 * The same rule for explain, start and fill --ids, so each names the file and not a limit that is not full.
 */
function sharedFileHolds(queue, task) {
  const GU = require('./logic/guards.js');
  if (!decidesOrder(queue) || GU.unblocks(task) || GU.isFixTask(task)) return [];
  return require('./logic/conflicts.js')
    .softLockOverlaps(task, queue.tasks ?? [])
    .map((s) => `waits for ${s.with}, which changes ${s.name} too: while a plugin decides the order, they never run at the same time`);
}

/** compareRanking, with the tasks a plugin named first, in its order. Without a stored order: compareRanking itself. */
function inOrder(queue, compareRanking) {
  const ids = storedOf(queue, 'order')?.ids;
  if (!Array.isArray(ids) || !ids.length) return compareRanking;
  const place = new Map(ids.map((id, i) => [id, i]));
  const at = (x) => place.get(x.o.id) ?? place.size;
  return (a, b) => at(a) - at(b) || compareRanking(a, b);
}

/**
 * The limits with the number of tracks a plugin gave. It counts only while the user's own maxConcurrent is the one it was
 * given for, so a limit the user changes applies at once. slots_by marks limits that have it already: a caller that spreads
 * them and sets its own maxConcurrent (the board's next tasks when all slots are taken) keeps that one.
 */
function withSlots(limits, queue) {
  const d = storedOf(queue, 'slots');
  if (!d || limits.slots_by || !Number.isInteger(d.n) || Number(limits.maxConcurrent) !== d.of) return limits;
  return { ...limits, maxConcurrent: d.n, slots_by: d.by };
}

/**
 * Stores the answers of one fill in the queue (under the lock) and takes out the ones before. A point without a good answer
 * has none, so Ravenseat's own applies everywhere.
 * @param {{ point: string, by: string, value: any, line: string|null, of?: number }[]|null} answers askAll()'s; null: nobody
 *   was asked, so the ones before stay. of (slots): the limit the plugin was told. One the user has changed since applies
 *   at once, as in withSlots.
 * @returns {string[]} the lines for the user
 */
function store(queue, answers, now = Date.now()) {
  if (answers === null) return [];
  delete queue.plugin_decisions;
  const lines = [];
  const kept = {};
  const at = new Date(now).toISOString();
  for (const { point, by, value, line, of: told } of answers) {
    if (line) lines.push(line);
    if (value === null) continue;
    if (point === 'slots') {
      const of = userLimit(queue);
      if (!(of > 0)) continue; // the user's own stop
      if (told !== undefined && told !== of) {
        lines.push(`The plugin ${by} gave ${value} tracks for your earlier limit of ${told}. Your limit is ${of} now, so that one is used.`);
        continue;
      }
      kept.slots = { by, at, n: value, of };
      lines.push(`Number of tracks from the plugin ${by}: ${value} (your limit is ${of}).`);
      continue;
    }
    const waits = new Set((queue.tasks ?? []).filter((o) => o.status === 'waiting').map((o) => o.id));
    const ids = value.filter((id) => waits.has(id));
    if (!ids.length) continue;
    kept.order = { by, at, ids };
    lines.push(`Task order from the plugin ${by}: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}.`);
  }
  if (Object.keys(kept).length) queue.plugin_decisions = kept;
  return lines;
}

// ---- What a plugin is told ---------------------------------------------------------------------------------------------

/** The user's own maxConcurrent, also while a plugin's number applies. */
const userLimit = (queue) => Number({ ...require('./logic/base.js').DEFAULT_LIMITS, ...(queue.limits ?? {}) }.maxConcurrent);

/** What every point says about a task. */
function taskFacts(o, queue) {
  const L = require('./queueLogic.js');
  return {
    id: o.id,
    title: require('./storeText.js').storeText(String(o.title ?? '')).slice(0, TITLE_MAX),
    class: o.class ?? null,
    domain: o.domain ?? null,
    project: L.projectFor(o, queue.projects ?? {}),
    value: o.value ?? null,
    minutes: L.estimate(o),
  };
}

/** The waiting tasks in Ravenseat's own order. ready: nothing it depends on or owns stops it now. */
function orderFacts(queue, now = Date.now()) {
  const L = require('./queueLogic.js');
  const tasks = queue.tasks ?? [];
  return L.withIndex(tasks, () => {
    const k = L.rankingContext(queue, now);
    const rows = tasks
      .filter((o) => o.status === 'waiting' && !L.isExternalRow(o))
      .map((o) => ({ o, r: L.ranking(o, queue, k) }))
      .filter((x) => !x.r.out)
      .sort(L.compareRanking);
    return {
      tasks: rows.map(({ o }) => ({
        ...taskFacts(o, queue),
        dependsOn: o.depends_on ?? [],
        added: o.added_at ?? null,
        ready: L.blockers(o, tasks, queue.resolved).length === 0,
      })),
      running: tasks.filter((o) => o.status === 'running').map((o) => o.id),
    };
  });
}

function slotFacts(queue, load = null) {
  const tasks = queue.tasks ?? [];
  const count = (status) => tasks.filter((o) => o.status === status).length;
  return {
    limit: userLimit(queue),
    max: MAX_SLOTS,
    running: count('running'),
    review: count('review'),
    waiting: count('waiting'),
    freeMemoryPct: load?.freeMemoryPct ?? null,
    cpuPct: load?.cpuPct ?? null,
  };
}

// ---- Asking ------------------------------------------------------------------------------------------------------------

/** A plugin's answer checked for its shape: { value } or { error }. Other fields are ignored. */
function checkAnswer(point, stdout) {
  let obj;
  try {
    obj = require('./clients/jsonAnswer.cjs').parseObject(String(stdout ?? '').trim(), { maxBytes: require('./userHooks.js').ANSWER_MAX_BYTES });
  } catch {
    return { error: 'its answer is not one JSON object' };
  }
  if (point === 'slots')
    return Number.isInteger(obj.slots) && obj.slots >= 1 && obj.slots <= MAX_SLOTS ? { value: obj.slots } : { error: `its answer needs "slots", a whole number from 1 to ${MAX_SLOTS}` };
  if (point === 'model')
    return isObject(obj.tasks) && Object.values(obj.tasks).every(isObject) ? { value: obj.tasks } : { error: 'its answer needs "tasks", an object with a model, an effort or a client per task id' };
  if (point === 'reviewers') {
    const { add, remove } = obj;
    const names = (l) => l === undefined || (Array.isArray(l) && l.every((t) => typeof t === 'string' && t));
    return (add ?? remove) !== undefined && names(add) && names(remove) ? { value: { add: add ?? [], remove: remove ?? [] } } : { error: 'its answer needs "add" or "remove", lists of reviewer names' };
  }
  return Array.isArray(obj.order) && obj.order.every((id) => typeof id === 'string' && id) ? { value: [...new Set(obj.order)] } : { error: 'its answer needs "order", a list of task ids' };
}

const countFile = (folder, name, point) => path.join(folder, require('./pluginPump.js').STATE_DIR, `${name}.${point}.timeouts`);

/**
 * Counts a time-out on a point, or starts the count again. Per point: a fast answer on the other one says nothing about this
 * one. Returns true when this one paused the plugin.
 */
function countTimeout(folder, name, point, timedOut, now) {
  const file = countFile(folder, name, point);
  if (!timedOut) {
    fs.rmSync(file, { force: true });
    return false;
  }
  if (require('./pluginPump.js').pausedBy(folder, name)) return false; // the other point's time-out did
  let before = 0;
  try {
    before = Number(fs.readFileSync(file, 'utf8')) || 0;
  } catch {
    // error-ignored: the first one
  }
  const { writeText } = require('./store/fileBackend.js');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before + 1 < PAUSE_AFTER) {
    writeText(file, `${before + 1}\n`);
    return false;
  }
  const pause = { at: new Date(now).toISOString(), reason: `no answer within ${TIMEOUT_MS / 1000} s, ${PAUSE_AFTER} times in a row` };
  writeText(path.join(path.dirname(file), `${name}.paused`), `${JSON.stringify(pause)}\n`); // read by pluginActions.js pauseOf
  for (const p of POINTS) fs.rmSync(countFile(folder, name, p), { force: true });
  return true;
}

/** Why an answer is not used, as a line for the user. */
const standardLine = (point, by, why, id = null) => `Ravenseat's own ${WHAT[point]} is used${id ? ` for ${id}` : ''}. The plugin ${require('./pluginManifest.js').clean(by)}: ${why}.`;

const pausedWhy = (name, reason) => `it is paused, ${reason} (ravenseat plugins enable ${name} starts it again)`;

/** The picked plugin when it can be asked: { plugin } or { why }. */
function findPlugin(name, { config, root, folder, env }) {
  const PM = require('./pluginManifest.js');
  const { plugins, problems } = require('./hookCatalog.js').installedPlugins({ root, hooks: config.hooks, records: config.plugins, env });
  const plugin = plugins.find((p) => p.source === 'folder' && p.name === name);
  if (!plugin) return { why: problems.some((p) => p.folder === name) ? 'its folder could not be read (ravenseat plugins says why)' : 'it is not installed' };
  if (!plugin.on.length) return { why: `it is off (ravenseat plugins enable ${name})` };
  if (!plugin.needs.includes(FEATURE) || plugin.unknownNeeds.length) return { why: `it does not say it can decide ("needs": ["${FEATURE}"] in its file)` };
  const paused = require('./pluginPump.js').pausedBy(folder, name);
  if (paused) return { why: pausedWhy(name, paused.reason) };
  const problem = PM.scriptProblem(root, name, plugin.script);
  return problem ? { why: problem } : { plugin };
}

/** The plugin's own command line: its script by its full path. */
function argvOf(plugin, root) {
  const [program, , ...own] = plugin.run;
  return [program, path.join(root, ...plugin.rel.split('/')), ...own];
}

/** What a script is started with to answer a point: { by, call } or { by, why }. */
function question(point, facts, by, { config, root, folder, env }) {
  // Its script can run a command that asks: without this one, that command would ask it again without end.
  if (env.RAVENSEAT_HOOK_EVENT === 'decide') return { by, why: 'this command runs inside an answer of a plugin, so nobody is asked' };
  const found = findPlugin(by, { config, root, folder, env });
  if (!found.plugin) return { by, why: found.why };
  // readerEnv takes the chain out; here it stays, so no plugin is later sent what it led to itself.
  const { CHAIN_ENV } = require('./pluginEvents.js');
  const from = { ...require('./pluginPump.js').readerEnv(env), ...(env[CHAIN_ENV] ? { [CHAIN_ENV]: env[CHAIN_ENV] } : {}) };
  return {
    by,
    call: {
      argv: argvOf(found.plugin, root),
      input: `${JSON.stringify({ schema: SCHEMA, point, ...facts })}\n`,
      cwd: root,
      env: { ...require('./userHooks.js').chainEnv({ plugin: by }, from, root), RAVENSEAT_HOOK_EVENT: 'decide' },
    },
  };
}

/** The result of the script as the answer: checked, logged and its time-outs counted. */
function answered(point, by, r, { folder, now }) {
  const UH = require('./userHooks.js');
  const standard = (why) => ({ point, by, value: null, line: standardLine(point, by, why) });
  const answer = !r.timedOut && !r.refused && r.exit === 0 ? checkAnswer(point, r.stdout) : null;
  UH.appendLog(folder, UH.logRow({ ...r, event: `decide.${point}`, hook: by, junk: Boolean(answer?.error) }, now()));
  const paused = countTimeout(folder, by, point, r.timedOut, now());
  if (r.timedOut) return standard(`no answer within ${TIMEOUT_MS / 1000} s${paused ? `, ${PAUSE_AFTER} times in a row, so it is paused (ravenseat plugins enable ${by} starts it again)` : ''}`);
  if (r.refused) return standard(r.refused);
  if (!answer) return standard(`it ended with exit ${r.exit ?? 'unknown'} (hooks.log has the row)`);
  return answer.error ? standard(answer.error) : { point, by, value: answer.value, line: null };
}

const notAsked = (point, by, e) => ({ point, by, value: null, line: standardLine(point, by, `it could not be asked (${String(e?.message ?? e).slice(0, 200)})`) });

/**
 * Asks the plugin the user picked for a point. Never throws and never waits longer than the limit. Call it before the queue
 * lock, never while it is held.
 * @param {'order'|'slots'} point the points on a task: decideNow
 * @param {object} facts orderFacts or slotFacts
 * @param {{ config: object, root: string, folder: string, env?: object, run?: Function, now?: () => number }} o root: the
 *   project's; folder: the data folder; run: pluginPump.runProgram (tests swap it)
 * @returns {Promise<{ point: string, by: string|null, value: any, line: string|null }>} value null: Ravenseat's own applies;
 *   line: why, when a plugin was picked
 */
async function decide(point, facts, { config, root, folder, env = process.env, run = null, now = Date.now }) {
  const by = pickOf(config, point);
  if (by === null) return { point, by, value: null, line: null };
  try {
    const q = question(point, facts, by, { config, root, folder, env });
    if (q.why) return { point, by, value: null, line: standardLine(point, by, q.why) };
    const r = await (run ?? require('./pluginPump.js').runProgram)({ ...q.call, timeoutMs: TIMEOUT_MS, keepOut: require('./userHooks.js').ANSWER_MAX_BYTES + 1 });
    return answered(point, by, r, { folder, now });
  } catch (e) {
    return notAsked(point, by, e);
  }
}

/** decide() for start and receive, which are synchronous: the same question, checks and limit. run: doneCheck.runDoneWhen. */
function decideNow(point, facts, { config, root, folder, env = process.env, run = null, now = Date.now }) {
  const by = pickOf(config, point);
  if (by === null) return { point, by, value: null, line: null };
  try {
    const q = question(point, facts, by, { config, root, folder, env });
    if (q.why) return { point, by, value: null, line: standardLine(point, by, q.why) };
    const r = (run ?? require('./doneCheck.js').runDoneWhen)({ ...q.call, timeoutSec: TIMEOUT_MS / 1000, tailLines: 20 });
    return answered(point, by, r, { folder, now });
  } catch (e) {
    return notAsked(point, by, e);
  }
}

/**
 * Asks for every point the user picked a plugin for, at the same time. Without one: [] at once, and nothing is read. null in
 * a command a plugin runs: a plugin whose script runs `fill` would be asked again inside its own answer, without end.
 */
async function askAll(queue, o) {
  if ((o.env ?? process.env)[require('./userHooks.js').ACTOR_ENV]) return null;
  const facts = { order: () => orderFacts(queue), slots: () => slotFacts(queue, o.load) };
  const points = QUEUE_POINTS.filter((p) => pickOf(o.config, p) !== null && (p !== 'slots' || userLimit(queue) > 0));
  const answers = await Promise.all(
    points.map(async (p) => {
      const told = facts[p]();
      const x = await decide(p, told, o);
      return p === 'slots' ? { ...x, of: told.limit } : x;
    }),
  );
  // The other point's time-out can have paused the plugin after this one answered: then this answer does not count either.
  return answers.map((x) => {
    const paused = x.value === null ? null : require('./pluginPump.js').pausedBy(o.folder, x.by);
    return paused ? { ...x, value: null, line: standardLine(x.point, x.by, pausedWhy(x.by, paused.reason)) } : x;
  });
}

// ---- The points on a task (PLUGIN-DECIDE-2) ------------------------------------------------------------------------------

const cleanName = (v) => require('./pluginManifest.js').clean(v);
const choiceText = (c) => [c.client && `client ${c.client}`, c.model, c.effort && `effort ${c.effort}`].filter(Boolean).join(', ');

/** The task without what a plugin chose at an earlier start. A value that was changed since is the user's own. */
function ownRouting(task) {
  const { plugin_model: chosen, ...own } = task;
  if (isObject(chosen)) for (const k of ['model', 'effort']) if (chosen[k] && own[k] === chosen[k]) delete own[k];
  return own;
}

/** Why a model or effort cannot be used, or null. names: the ones the task's client takes, null when any goes (another tool). */
function choiceError({ model, effort }, names) {
  const MR = require('./modelRouting.js');
  const shown = (v) => `"${cleanName(v).slice(0, 60)}"`;
  if (model != null) {
    if (names && !names.includes(model)) return `model ${shown(model)} is not one this client takes (${names.join(', ')})`;
    if (typeof model !== 'string' || !MR.MODEL_PATTERN.test(model) || /^none$/i.test(model)) return `model ${shown(model)} is not a model name`;
  }
  return effort != null && !MR.EFFORT_LEVELS.includes(effort) ? `effort ${shown(effort)} is not one of ${MR.EFFORT_LEVELS.join(', ')}` : null;
}

/** The client of a task is the user's own word: on the task, or in its own type. Then a plugin's is not used. */
const ownClient = (task, cfg) => {
  const choice = require('./taskFields.js').clientChoice(task, { cfg });
  return choice.by === 'task' || Boolean(choice.typed?.client);
};

/** Why the client a plugin named cannot have this task now, or null. away: the clients that cannot run now, with why (routeTable.js). */
function clientError(client, task, { config, away }) {
  const ids = require('./clients/index.js').clientIds();
  if (!ids.includes(client)) return `client "${cleanName(client).slice(0, 60)}" is not one of ${ids.join(', ')}`;
  if (task.machine) return `client ${client} is not used, since the task runs on ${cleanName(task.machine)}`;
  return typeof away?.[client] === 'string' ? `client ${client} cannot be used now: ${away[client]}` : require('./taskFields.js').cannotStart(task, client, { cfg: config });
}

/**
 * Asks for the model, effort and client of the tasks that just started, all in one question. Call it outside the queue lock
 * and store the result with storeModels. A task that has both model and effort from the user is not asked for.
 * @param {object} queue @param {string[]} ids
 * @param {object} o as for decideNow, and launched: the tracks start in another tool, which takes any model name; away: the
 *   clients that cannot run now, as for lib/taskFields.js clientChoice `out`
 * @returns {{ by: string|null, ids: string[], choices: Map<string, { model?: string, effort?: string, client?: string }>, lines: string[] }|null}
 *   null: nobody is picked and no earlier choice is on these tasks, so there is nothing to store
 */
function chooseModels(queue, ids, o) {
  const started = (queue.tasks ?? []).filter((t) => ids.includes(t.id));
  const open = started.map(ownRouting).filter((t) => !t.model || !t.effort);
  const asked = pickOf(o.config, 'model') !== null && open.length > 0;
  if (!asked && !started.some((t) => t.plugin_model)) return null;
  const got = { by: null, ids: started.map((t) => t.id), choices: new Map(), lines: [] };
  if (!asked) return got;
  const MR = require('./modelRouting.js');
  const CL = require('./clients/index.js');
  const clientOf = (t) => CL.worker(require('./taskFields.js').clientOf(t, { cfg: o.config })).id;
  // Only the first client has a list of names (as the board's model picker); the others get the name as it is.
  const namesOf = (t, client = clientOf(t)) => (!o.launched && client === CL.clientIds()[0] ? require('./logic/agents.js').AGENT_MODELS : null);
  const tasks = open.map((t) => {
    const { model, effort } = require('./routeTable.js').modelFor(t, { cfg: o.config });
    return { ...taskFacts(t, queue), client: clientOf(t), model, effort, models: namesOf(t) };
  });
  const r = decideNow('model', { tasks, efforts: MR.EFFORT_LEVELS, clients: CL.clientIds() }, o);
  got.by = r.by;
  if (r.line) got.lines.push(r.line);
  if (r.value === null) return got;
  const chosen = [];
  for (const t of open) {
    let answer = Object.hasOwn(r.value, t.id) ? r.value[t.id] : {};
    const client = answer.client == null || ownClient(t, o.config) ? null : answer.client;
    // The user's own client stays, and a model that was named for another client is not one for it.
    if (answer.client != null && client === null && answer.client !== clientOf(t)) answer = { ...answer, model: null };
    const error = (client === null ? null : clientError(client, t, o)) ?? choiceError(answer, namesOf(t, client ?? undefined));
    if (error) got.lines.push(standardLine('model', r.by, error, t.id));
    const choice = error ? {} : { ...(client ? { client } : {}), ...Object.fromEntries(['model', 'effort'].filter((k) => answer[k] != null && !t[k]).map((k) => [k, answer[k]])) };
    if (!Object.keys(choice).length) continue;
    got.choices.set(t.id, choice);
    chosen.push(`${t.id} ${choiceText(choice)}`);
  }
  if (chosen.length) got.lines.push(`Model and effort from the plugin ${cleanName(r.by)}: ${chosen.join('; ')}.`);
  return got;
}

/**
 * Gives the attempt that was just reserved to the client a plugin chose, with the model and effort it chose. Every later
 * round reads them there (`routed`, as for a client from the Routing tab), and the next start asks again. False: the attempt
 * is no longer only reserved, so nothing is changed.
 */
function useClient(task, { client, model, effort }) {
  const attempt = task.attempts?.at?.(-1);
  if (attempt?.state !== 'reserved' || attempt.prepared) return false;
  const { capabilities } = require('./clients/index.js').clientFor(client);
  // As the start would have reserved it for this client: its guard and where its report goes.
  const { guard, artifacts } = require('./logic/attempt.js').reserve(task.attempts.slice(0, -1), {
    client, capabilities, round: attempt.round, baseSha: attempt.base_sha, now: attempt.reserved, scratch: task.scratchpad ?? null, taskId: task.id,
  }).attempt;
  Object.assign(attempt, { client, guard, artifacts, routed: { model: model ?? null, ...(effort ? { effort } : {}) } });
  return true;
}

/** Stores chooseModels' result on the tasks (under the lock): an earlier start's choice goes, the new one is the task's own. */
function storeModels(queue, got, now = Date.now()) {
  for (const t of queue.tasks ?? []) {
    if (!got.ids.includes(t.id)) continue;
    const own = ownRouting(t);
    for (const k of ['model', 'effort', 'plugin_model']) if (!(k in own)) delete t[k];
    const choice = Object.fromEntries(Object.entries(got.choices.get(t.id) ?? {}).filter(([k]) => !t[k]));
    const { client, ...rest } = choice;
    // A model chosen together with a client is that client's, so it does not come without it.
    if (client && !useClient(t, choice)) continue;
    if (Object.keys(choice).length) Object.assign(t, rest, { plugin_model: { by: got.by, at: new Date(now).toISOString(), ...choice } });
  }
}

/**
 * Asks for the reviewers of a delivery, after Ravenseat's own list. An answer with one unknown name changes nothing, so a
 * wrong name never means less review.
 * @param {object} task @param {{ type: string }[]} list queueHelpers.reviewersForTask's
 * @param {object} o as for decideNow, and queue, files (the changed paths) and hashes (helperFiles.js verifiedSetup)
 * @returns {{ list: object[], choice: { by: string, at: string, added: string[], removed: string[] }|null, lines: string[] }}
 *   choice null: nothing was changed
 */
function chooseReviewers(task, list, { queue, files, hashes, ...o }) {
  const same = (...lines) => ({ list, choice: null, lines: lines.filter(Boolean) });
  if (pickOf(o.config, 'reviewers') === null) return same();
  const HELP = require('./queueHelpers.js');
  const known = HELP.reviewerNames(list, { config: o.config, queue, hashes });
  const r = decideNow('reviewers', { task: taskFacts(task, queue), reviewers: list.map((x) => x.type), known, files }, o);
  if (r.value === null) return same(r.line);
  const after = HELP.withPluginChoice(list, r.value, { by: cleanName(r.by), config: o.config, queue, hashes });
  if (after.error) return same(standardLine('reviewers', r.by, after.error));
  if (!after.added.length && !after.removed.length) return same();
  const choice = { by: r.by, at: new Date((o.now ?? Date.now)()).toISOString(), added: after.added, removed: after.removed };
  return { list: after.list, choice, lines: [`Reviewers from the plugin ${cleanName(r.by)}: ${changedText(choice)}.`] };
}

const changedText = (c) => [c.added.length && `added ${c.added.join(', ')}`, c.removed.length && `removed ${c.removed.join(', ')}`].filter(Boolean).join('; ');

/**
 * The choice as it ended, when the reviewers Ravenseat needs are back on the list. A removed reviewer that runs all the same is
 * not removed. `none`: the merge gate waits for none of the ones that run (reviewer-light alone is no review), with those in
 * `left`. Null when the plugin changed nothing in the end.
 * @param {object|null} choice chooseReviewers' @param {string[]} reviewers the ones that run
 */
function settleChoice(choice, reviewers) {
  if (!choice) return null;
  const removed = choice.removed.filter((t) => !reviewers.includes(t));
  if (!removed.length && !choice.added.length) return null;
  const none = !require('./queueHelpers.js').gateWaitsFor(reviewers).length;
  return { ...choice, removed, ...(none ? { none: true, ...(reviewers.length ? { left: [...reviewers] } : {}) } : {}) };
}

/** receive's line for the reviewers the plugin removed and Ravenseat put back, or null. */
function putBackLine(choice, reviewers) {
  const back = (choice?.removed ?? []).filter((t) => reviewers.includes(t));
  return back.length ? `Not removed: ${back.join(', ')}. Ravenseat needs it for the acceptance criteria, a file it granted by itself or a test that got worse, whatever the plugin ${cleanName(choice.by)} says.` : null;
}

/**
 * Records who chose the reviewers of a delivery (settleChoice's), or takes the last one's record out. A PARTIAL delivery
 * without a choice keeps the last record: it is no review, so it never makes a task look more reviewed.
 */
function recordReviewers(task, choice, { partial = false } = {}) {
  if (choice) task.review_choice = choice;
  else if (!partial) delete task.review_choice;
}

/** Why a delivery with `none` counts as not reviewed. */
const noneText = (c) => `the plugin ${cleanName(c.by)} ${c.left?.length ? `left only ${c.left.join(', ')}, which is not a full review` : `removed every reviewer: ${c.removed.join(', ')}`}`;

/**
 * receive's line for a delivery a plugin left without a review, or null. autonomy.js reads "Class X: no review (" as "there is
 * no reviewer to start", so a list with reviewer-light on it gets other words.
 */
function noReviewLine(task) {
  const c = task?.review_choice;
  return c?.none ? `Class ${task.class}: ${c.left?.length ? 'not reviewed' : 'no review'} (${noneText(c)}; the task is shown as not reviewed).` : null;
}

/** The time log's remark for a delivery whose reviewers a plugin changed. */
const choiceRemark = (c) => `plugin ${cleanName(c.by)}: ${changedText(c)}${c.none ? '; not reviewed' : ''}`;

/** Who chose, for `ravenseat info`. A model or effort the user changed since is the user's own, so it is left out. */
function choiceLines(task) {
  const [chosen, r] = [task?.plugin_model, task?.review_choice];
  const out = [];
  const m = isObject(chosen) ? { by: chosen.by, ...Object.fromEntries(['model', 'effort'].filter((k) => chosen[k] && chosen[k] === task[k]).map((k) => [k, chosen[k]])) } : {};
  // The client is on the attempt it started; a task the user has given to another client since says nothing of it.
  if (m.by && chosen.client && !task.client && task.attempts?.at?.(-1)?.client === chosen.client) m.client = chosen.client;
  if (m.model || m.effort || m.client) out.push(`${m.client ? 'client, model and effort' : 'model and effort'}: chosen by the plugin ${cleanName(m.by)} (${choiceText(m)})`);
  if (isObject(r)) out.push(r.none ? `NOT REVIEWED: ${noneText(r)}` : `reviewers: changed by the plugin ${cleanName(r.by)} (${changedText(r)})`);
  return out;
}

/**
 * The plugin that starts the tracks: null when none is picked, else its command line, or why tracks.launch or the agent line
 * is used instead. The caller runs it as it runs tracks.launch: with that time limit, and no pause after a time-out.
 * @returns {{ by: string, argv: string[]|null, line: string|null }|null}
 */
function launcherOf(config, { folder = null, env = process.env } = {}) {
  const by = pickOf(config, 'launch');
  if (by === null) return null;
  const { root } = config;
  try {
    const found = findPlugin(by, { config, root, folder: folder ?? require('./queueConfig.js').dataFolder(), env });
    return found.plugin ? { by, argv: argvOf(found.plugin, root), line: null } : { by, argv: null, line: standardLine('launch', by, found.why) };
  } catch (e) {
    return { by, argv: null, line: notAsked('launch', by, e).line };
  }
}

module.exports = {
  SCHEMA,
  POINTS,
  QUEUE_POINTS,
  WHAT,
  pointsOf,
  TIMEOUT_MS,
  PAUSE_AFTER,
  MAX_SLOTS,
  pickOf,
  decidesOrder,
  sharedFileHolds,
  userLimit,
  inOrder,
  withSlots,
  store,
  orderFacts,
  slotFacts,
  checkAnswer,
  decide,
  askAll,
  chooseModels,
  storeModels,
  chooseReviewers,
  settleChoice,
  putBackLine,
  recordReviewers,
  noReviewLine,
  choiceRemark,
  choiceLines,
  launcherOf,
};
