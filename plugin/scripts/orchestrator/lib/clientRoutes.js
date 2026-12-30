// =============================================================
// clientRoutes.js: which client, model and effort runs a reviewer, or the triage helper, for one task (ROUTE-HELPERS-1).
//
// Order: the task's `client_routes`, then the setting `clientRoutes`, then the client that leads the queue (null here). Both
// are one map from a role to a client, or to { client, model, effort } where the last two can be left out:
//   { "review": "codex", "reviewer-docs": { "client": "claude", "model": "sonnet", "effort": "low" }, "triage": "codex" }
// A role is a reviewer type, `review` for every reviewer without a line of its own, `triage`, or `adversarial`
// (ADV-TRIGGERS-1: the adversarial review, lib/advReview.js; only from the setting, before adversarialReview.agents), or
// `findings` (ADV-VERIFY-1: the helper that checks its findings, lib/advVerify.js; only from the setting), or
// `build` and `investigate` (ROUTE-BUILD-CLIENT-1: a task that names no client, lib/taskFields.js clientChoice; only from the setting), or
// `spare` (SPARE-CLIENT-1: takes such a task when the client that would is almost out of quota; only from the setting).
//
// Why a map a person writes: a route sends code to the company behind that client. So nothing here ever chooses a client
// that is not named, a wrong name is refused when it is written, and one that is in the file anyway sends nothing: the
// host runs the helper. lib/reviewerStart.js does the same when the named client cannot run.
//
// Clients are only known through the registry (lib/clients/index.js), so a new one can be named without a change here.
//
// Pure. Used by lib/reviewerStart.js, lib/advReview.js, lib/taskFields.js (add and edit refuse a wrong field), cli/doctor.mjs (names a
// wrong setting) and cli/owner.mjs (proposals and approve show a task's choice). Tested in lib/__tests__/clientRoutes.test.ts.
// =============================================================
'use strict';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The names a report file can carry (lib/reviewerStart.js reviewFile), so also what a role can be. */
const ROLE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** The names that decide which client builds a task, in the setting only: one task names its own in `client`. */
const TASK_KINDS = ['build', 'investigate', 'spare'];

/** Is a client chosen for Build, Investigate or Spare, or by a task type? Then a task that names the leading client says something, and that name is kept. */
const choosesTasks = (cfg) => (isObject(cfg?.clientRoutes) && TASK_KINDS.some((k) => Object.hasOwn(cfg.clientRoutes, k))) || require('./taskTypes.js').namesClient(cfg);

/**
 * One value of a map: { client, model, problem }, with `effort` when it names one. With a problem there is no client. A wrong
 * effort is no such problem: the client stays, uses its own effort, and `effortProblem` says why. `at`: where it stands, for the text.
 */
function readTarget(value, at, clients) {
  const bad = (problem) => ({ client: null, model: null, problem });
  const v = typeof value === 'string' ? { client: value } : value;
  if (!isObject(v) || typeof v.client !== 'string' || !v.client.trim()) return bad(`${at} needs a client: its name, or { "client": "<name>", "model": "<model>" }`);
  if (Object.keys(v).some((k) => !['client', 'model', 'effort'].includes(k))) return bad(`${at} takes only client, model and effort`);
  const client = v.client.trim().toLowerCase();
  const known = clients.clientIds();
  if (!known.includes(client)) return bad(`${at} names the unknown client "${v.client.replace(/\s+/g, ' ').trim().slice(0, 40)}" (known: ${known.join(', ')})`);
  const { modelErrors, effortErrors } = require('./modelRouting.js');
  const [wrong] = modelErrors({ model: v.model });
  if (wrong) return bad(`${at}: ${wrong}`);
  const [level] = effortErrors({ effort: v.effort });
  const effort = level ? { effortProblem: `${at}: ${level}` } : v.effort?.trim() ? { effort: v.effort.trim().toLowerCase() } : {};
  return { client, model: v.model?.trim() || null, problem: null, ...effort };
}

/**
 * The client, model and effort for one helper, or null when nothing names one: the host runs it.
 * @param {string} role the reviewer type (not read for the other kinds)
 * @param {{ kind?: 'review'|'triage'|'adversarial'|'findings'|'build'|'investigate'|'spare', routes?: object|null, cfg?: object, clients?: object }} o routes: the task's client_routes
 * @returns {{ client: string|null, model: string|null, problem: string|null, effort?: string, effortProblem?: string }|null} problem: why it names no client
 */
function routeFor(role, { kind = 'review', routes = null, cfg = {}, clients = require('./clients/index.js') } = {}) {
  // `review` sends a task's code; it is no yes to sending the base branch and the plans there too.
  const names = kind === 'review' ? [role, 'review'] : [kind];
  for (const [label, map] of [['client_routes', routes], ['clientRoutes', cfg?.clientRoutes]])
    for (const name of names) if (isObject(map) && Object.hasOwn(map, name)) return readTarget(map[name], `${label}.${name}`, clients);
  return null;
}

/** What is wrong with a map, in plain lines; none for a map that is left out. */
function routeProblems(map, label, clients = require('./clients/index.js')) {
  if (map == null) return [];
  if (!isObject(map)) return [`${label} must be an object, such as { "review": "<client>" }`];
  return Object.entries(map).flatMap(([name, value]) => {
    if (!ROLE.test(name)) return [`${label}: ${JSON.stringify(name.slice(0, 40))} is no reviewer type, review, triage, adversarial, findings, build, investigate or spare (lower case letters, digits and dashes)`];
    if (label === 'client_routes' && TASK_KINDS.includes(name)) return [`${label}.${name} is read by nothing: name the client that builds this task in its field client`];
    const at = readTarget(value, `${label}.${name}`, clients);
    return at.problem ?? at.effortProblem ?? [];
  });
}

/**
 * What a task's client_routes say, in one line for the person who approves it (`proposals`, `approve`), or null for a task
 * without them. Only names that passed the check are printed; a wrong value sends nothing, and the line says why. With only a wrong
 * effort the client still gets the code, so it is named before the reason.
 */
function routesLine(id, routes, clients = require('./clients/index.js')) {
  if (routes == null || (isObject(routes) && !Object.keys(routes).length)) return null;
  const wrong = routeProblems(routes, 'client_routes', clients);
  const parts = isObject(routes) ? Object.entries(routes).map(([name, value]) => [name, readTarget(value, name, clients)]) : [];
  if (wrong.length > parts.filter(([, t]) => t.effortProblem).length) return `${id} client_routes: ${wrong.join('; ')}.`;
  const says = (t) => [t.model && `model ${t.model}`, t.effort && `effort ${t.effort}`].filter(Boolean).join(', ');
  return `${id} client_routes: ${[...parts.map(([name, t]) => `${name} runs on ${t.client}${says(t) ? ` (${says(t)})` : ''}`), ...wrong].join('; ')}.`;
}

/** The problems of the setting, for doctor. */
const setupProblems = (own) => routeProblems(own, 'clientRoutes');

module.exports = { choosesTasks, routeFor, routeProblems, routesLine, setupProblems };
