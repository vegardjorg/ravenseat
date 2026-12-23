// =============================================================
// lib/pluginDecide.js: a plugin decides the task order or the number of tracks (PLUGIN-DECIDE-1).
//
// The user picks one plugin per point in queue.config.json: "pluginDecides": { "order": "<plugin>", "slots": "<plugin>" }.
// `fill` asks it before the queue lock (cli/run.mjs), with a fixed limit of 10 seconds, and checks the shape of the answer.
// Anything else than a good answer gives Ravenseat's own order or limit, one row in hooks.log and one line in the output.
// Three time-outs in a row on one point pause the plugin, as the limit on commands does (lib/pluginActions.js): `plugins
// enable` lifts it.
//
// The answer is stored in queue.json (`plugin_decisions`), so everything that calls selectNext on the queue gives the same
// order: fill, next, start, the board and the forecast. It is only an order and a limit: selectNext still checks every
// task's blockers, files and limits, and the memory guard still opens fewer slots (lib/logic/select.js, guards.js). While
// a stored answer counts, the soft file lock is a hard one: two tasks that change the same file never run together. It counts
// while the user picks that plugin for the point and it is on and not paused (standing).
//
// Used by: cli/run.mjs, lib/logic/select.js, guards.js and explain.js, lib/queueSchedule.js. The user's page:
// plugin/docs/queue/plugins.md. Tested in pluginDecide.test.ts, and through the real fill in queueAttempt.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'ravenseat.decide.v1';
const POINTS = Object.freeze(['order', 'slots']);
/** The word a plugin that can decide has in `needs` (lib/pluginManifest.js FEATURES). */
const FEATURE = 'decide';
const TIMEOUT_MS = 10_000;
const PAUSE_AFTER = 3;
/** The most tracks a plugin can ask for: a wrong number must not start a whole queue at once. */
const MAX_SLOTS = 20;
const TITLE_MAX = 200;
const WHAT = Object.freeze({ order: 'task order', slots: 'number of tracks' });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The plugin the user picked for a point, or null. */
function pickOf(config, point) {
  const picks = config?.pluginDecides;
  const name = isObject(picks) && Object.hasOwn(picks, point) ? picks[point] : null;
  return name === null || name === '' ? null : String(name);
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
    for (const p of POINTS) {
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

/** Whether an answer of a plugin counts now, on any point. */
const decides = (queue) => POINTS.some((p) => storedOf(queue, p) !== null);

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
 * @param {{ point: string, by: string, value: any, line: string|null }[]|null} answers askAll()'s; null: nobody was asked, so
 *   the ones before stay
 * @returns {string[]} the lines for the user
 */
function store(queue, answers, now = Date.now()) {
  if (answers === null) return [];
  delete queue.plugin_decisions;
  const lines = [];
  const kept = {};
  const at = new Date(now).toISOString();
  for (const { point, by, value, line } of answers) {
    if (line) lines.push(line);
    if (value === null) continue;
    if (point === 'slots') {
      const of = userLimit(queue);
      if (!(of > 0)) continue; // the user's own stop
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

/** The waiting tasks in Ravenseat's own order. ready: nothing it depends on or owns stops it now. */
function orderFacts(queue, now = Date.now()) {
  const L = require('./queueLogic.js');
  const { storeText } = require('./storeText.js');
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
        id: o.id,
        title: storeText(String(o.title ?? '')).slice(0, TITLE_MAX),
        class: o.class ?? null,
        domain: o.domain ?? null,
        project: L.projectFor(o, queue.projects ?? {}),
        value: o.value ?? null,
        minutes: L.estimate(o),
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
const standardLine = (point, by, why) => `Ravenseat's own ${WHAT[point]} is used. The plugin ${require('./pluginManifest.js').clean(by)}: ${why}.`;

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

/**
 * Asks the plugin the user picked for a point. Never throws and never waits longer than the limit. Call it before the queue
 * lock, never while it is held.
 * @param {'order'|'slots'} point
 * @param {object} facts orderFacts or slotFacts
 * @param {{ config: object, root: string, folder: string, env?: object, run?: Function, now?: () => number }} o root: the
 *   project's; folder: the data folder; run: pluginPump.runProgram (tests swap it)
 * @returns {Promise<{ point: string, by: string|null, value: any, line: string|null }>} value null: Ravenseat's own applies;
 *   line: why, when a plugin was picked
 */
async function decide(point, facts, { config, root, folder, env = process.env, run = null, now = Date.now }) {
  const by = pickOf(config, point);
  if (by === null) return { point, by, value: null, line: null };
  const standard = (why) => ({ point, by, value: null, line: standardLine(point, by, why) });
  try {
    const PP = require('./pluginPump.js');
    const UH = require('./userHooks.js');
    const found = findPlugin(by, { config, root, folder, env });
    if (!found.plugin) return standard(found.why);
    const [program, , ...own] = found.plugin.run;
    // readerEnv takes the chain out; here it stays, so no plugin is later sent what it led to itself.
    const { CHAIN_ENV } = require('./pluginEvents.js');
    const from = { ...PP.readerEnv(env), ...(env[CHAIN_ENV] ? { [CHAIN_ENV]: env[CHAIN_ENV] } : {}) };
    const r = await (run ?? PP.runProgram)({
      argv: [program, path.join(root, ...found.plugin.rel.split('/')), ...own],
      input: `${JSON.stringify({ schema: SCHEMA, point, ...facts })}\n`,
      cwd: root,
      env: { ...UH.chainEnv({ plugin: by }, from, root), RAVENSEAT_HOOK_EVENT: 'decide' },
      timeoutMs: TIMEOUT_MS,
      keepOut: UH.ANSWER_MAX_BYTES + 1,
    });
    const answer = !r.timedOut && !r.refused && r.exit === 0 ? checkAnswer(point, r.stdout) : null;
    UH.appendLog(folder, UH.logRow({ ...r, event: `decide.${point}`, hook: by, junk: Boolean(answer?.error) }, now()));
    const paused = countTimeout(folder, by, point, r.timedOut, now());
    if (r.timedOut) return standard(`no answer within ${TIMEOUT_MS / 1000} s${paused ? `, ${PAUSE_AFTER} times in a row, so it is paused (ravenseat plugins enable ${by} starts it again)` : ''}`);
    if (r.refused) return standard(r.refused);
    if (!answer) return standard(`it ended with exit ${r.exit ?? 'unknown'} (hooks.log has the row)`);
    return answer.error ? standard(answer.error) : { point, by, value: answer.value, line: null };
  } catch (e) {
    return standard(`it could not be asked (${String(e?.message ?? e).slice(0, 200)})`);
  }
}

/**
 * Asks for every point the user picked a plugin for, at the same time. Without one: [] at once, and nothing is read. null in
 * a command a plugin runs: a plugin whose script runs `fill` would be asked again inside its own answer, without end.
 */
async function askAll(queue, o) {
  if ((o.env ?? process.env)[require('./userHooks.js').ACTOR_ENV]) return null;
  const facts = { order: () => orderFacts(queue), slots: () => slotFacts(queue, o.load) };
  const points = POINTS.filter((p) => pickOf(o.config, p) !== null && (p !== 'slots' || userLimit(queue) > 0));
  const answers = await Promise.all(points.map((p) => decide(p, facts[p](), o)));
  // The other point's time-out can have paused the plugin after this one answered: then this answer does not count either.
  return answers.map((x) => {
    const paused = x.value === null ? null : require('./pluginPump.js').pausedBy(o.folder, x.by);
    return paused ? { ...x, value: null, line: standardLine(x.point, x.by, pausedWhy(x.by, paused.reason)) } : x;
  });
}

module.exports = {
  SCHEMA,
  POINTS,
  TIMEOUT_MS,
  PAUSE_AFTER,
  MAX_SLOTS,
  pickOf,
  decides,
  inOrder,
  withSlots,
  store,
  orderFacts,
  slotFacts,
  checkAnswer,
  decide,
  askAll,
};
