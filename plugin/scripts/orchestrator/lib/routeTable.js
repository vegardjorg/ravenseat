// =============================================================
// routeTable.js: who does what, one row per kind of work (ROUTE-BOARD-1). The Routing tab and `ravenseat route` both show
// these rows and both save through changeText, so they cannot differ.
//
// It has no setting of its own. A row reads and writes what already decides:
//   review, security, plan   clientRoutes.review, .reviewer-security and .triage (lib/clientRoutes.js, ROUTE-HELPERS-1)
//   build, investigate       clientRoutes.build and .investigate, for tasks that name no client (lib/taskFields.js clientChoice,
//                            ROUTE-BUILD-CLIENT-1), and models.byClass.<class>: the model of the client that leads. An
//                            effort for that client stands in the choice, as { client, effort }
//   spare                    clientRoutes.spare (startLook, SPARE-CLIENT-1); the only row that is empty without a choice
//   adversarial              adversarialReview.agents (lib/advReview.js): one or two agents. One with a model or an effort is
//                            clientRoutes.adversarial, which comes before that list: a change writes one and takes the other away
//   findings                 clientRoutes.findings (lib/advVerify.js, ADV-VERIFY-1)
//   issues                   clientRoutes.issues (lib/issueCheck.js); without it a proven reader and its model, whoever leads
//
// A choice sends code to a company, so each row names the company, and a client that is not installed, not signed in or not
// ready is shown with the reason and cannot be chosen. One that is in the file already stays there and is marked.
//
// Pure, except clientLooks, which looks for the programs and asks them if they are signed in, and startLook, which also reads quotas.
// Used by: cli/route.mjs, queue-board/data/routing.mjs, and cli/run.mjs and lib/pluginDecide.js at a start (modelFor, startLook). Tested in lib/__tests__/routeCommand.test.ts.
// =============================================================
'use strict';

const CR = require('./clientRoutes.js');
const MR = require('./modelRouting.js');
const { CLIENTS } = require('./clients/table.js');

/** The word that takes a choice away again. */
const STANDARD = 'standard';

/** The rows, in the order of the work. `classes`: the task classes whose model it is; `role`: the name in clientRoutes. */
const KINDS = Object.freeze([
  { kind: 'build', title: 'Build', what: 'Writes the code and the tests for a task.', classes: ['K', 'D', 'D+'] },
  { kind: 'investigate', title: 'Investigate', what: 'Looks into a question and writes a report. It changes no code.', classes: ['U'] },
  { kind: 'spare', title: 'Spare', what: 'Takes new tasks when the client that would take them has used 90 % of its quota. There is none until you name one.', role: 'spare' },
  { kind: 'review', title: 'Review', what: 'Reads each finished change before it is merged.', role: 'review' },
  { kind: 'security', title: 'Security review', what: 'Reads changes that touch sign-in, access or secrets.', role: 'reviewer-security' },
  { kind: 'plan', title: 'Plan check', what: 'Reads a plan before work starts. The same helper sorts new tasks, so both follow this choice.', role: 'triage' },
  { kind: 'adversarial', title: 'External review', what: 'Reads what was merged lately with fresh eyes. One or two agents can do it.', agents: true },
  { kind: 'findings', title: 'Check of findings', what: 'Decides if a finding is real before it becomes work.', role: 'findings' },
  { kind: 'issues', title: 'Issue check', what: 'Reads a fetched issue against the code. Only a client that is proven to be held to reading can do it.', role: 'issues' },
]);

/** The clients that may check an issue (`reader` of the adapter, lib/issueCheck.js). */
const issueReaders = (clients) => clients.clientIds().filter((id) => clients.clientFor(id).reader?.proven === true);

/** The name of a row in clientRoutes: its role, or the kind itself. */
const routeName = (k) => k.role ?? k.kind;

const nameOf = (id) => CLIENTS[id]?.name ?? id;

/** The provider in a "provider/model" of a client that runs models of many companies, else null. */
const providerIn = (id, model) => (CLIENTS[id]?.providerModels ? (/^([^/]+)\/./.exec(String(model ?? ''))?.[1].trim() ?? null) : null);

/**
 * The company whose models this client runs, for the rule on another provider than the builder (lib/advReview.js). Null when it
 * cannot be told: the model is not known, or its provider is no company in clients/table.js and may serve anybody's models.
 */
function providerOf(id, model = null) {
  const c = CLIENTS[id];
  if (!c?.providerModels) return c?.company ?? null;
  const provider = providerIn(id, model)?.toLowerCase();
  return Object.values(CLIENTS).find((x) => !x.providerModels && x.company.toLowerCase() === provider)?.company ?? null;
}

/** Who gets the code, in words. With the model it is that model's provider, for a client that runs models of many. */
function companyOf(id, model = null) {
  const provider = providerIn(id, model);
  if (provider) return providerOf(id, model) ?? `the provider ${provider}`;
  return CLIENTS[id]?.company ?? `the company behind ${id}`;
}
const both = (list) => list.join(' and ');

const registry = () => require('./clients/index.js');

/** The model names a client is known to take; empty: any name can be typed. */
const modelsOf = (client) => [...(CLIENTS[client]?.models?.() ?? [])];

/** Model names that are one client's alone: no other client is given one, except as "provider/model" (`providerModels` in clients/table.js). */
const ONLY_FOR = { claude: /(?:^|[/.:-])(?:claude|opus|sonnet|haiku|fable)/i };

/**
 * Does this client know the model? `meant`: the name was written for this client, so only another's own name is refused; any other
 * name was not, and must be in the client's own list, or in no other client's when it has none.
 */
function takesModel(client, model, meant, clients) {
  const byProvider = meant && CLIENTS[client]?.providerModels && model.includes('/');
  if (!byProvider && Object.entries(ONLY_FOR).some(([id, own]) => id !== client && own.test(model))) return false;
  if (meant) return true;
  const name = model.toLowerCase();
  if (modelsOf(client).length) return modelsOf(client).includes(name);
  return !clients.clientIds().some((id) => modelsOf(id).includes(name));
}

/** Clients that get an effort only when the choice on the Routing tab or the task's own type has one: a task's or a class's never reached them. */
const EFFORT_BY_CHOICE = ['antigravity'];

/** The kind of a task in the setting, as lib/taskFields.js kindOf. */
const kindOfTask = (task) => (KINDS.find((k) => k.classes?.includes(task?.class)) ?? KINDS[0]).kind;

/**
 * The effort of the choice this task follows, or null. A task that has started reads it from its attempt (routedOf), so a
 * changed setting changes no round of it.
 */
function effortOfChoice(task, choice, { cfg, clients = registry() }) {
  if (choice.by === 'start') return task.attempts?.at?.(-1)?.routed?.effort ?? null;
  if (choice.by !== 'route') return null;
  // With `low` the spare took it. A client from elsewhere (a task type) gets the effort only when the setting names the same one.
  const at = [choice.low ? spareOf(cfg, clients) : null, CR.routeFor(null, { kind: kindOfTask(task), cfg, clients })].find((x) => x?.client === choice.client);
  return at?.effort ?? null;
}

/** What the attempt keeps of the choice (`routed`): its model, and its effort when it has one. @param {object} choice clientChoice's answer */
function routedOf(task, choice, o) {
  const effort = effortOfChoice(task, choice, o);
  return { model: choice.model, ...(effort ? { effort } : {}) };
}

/** Clients whose agents take only the names in their own list. */
const LISTED_ONLY = ['claude'];

/** How a type of the project's own is named beside "task type", which is the class (K, U, D, D+). */
const typeText = (type) => `your type ${type}`;

/**
 * What the task's own type gives this start, of what it says (`choice.typed`): only what the task does not set itself (a
 * model the client does not take counts as not set) and the client takes. `notes` has one text for each value that is left out. Nothing is said of a model written for a client that did
 * not get the task when the start has a line about that already (standInLine, spareLine).
 */
function fromType(task, choice, { cfg, clients, host }) {
  const { typed } = choice;
  if (!typed) return null;
  const client = choice.client ?? host;
  const own = MR.resolveTaskRouting(task);
  const its = !typed.client || typed.client === client;
  const use = { type: typed.type, client: choice.by !== 'task' && typed.client === client ? client : null, notes: [] };
  if (choice.problem && typed.client) use.notes.push(`its client is not used: ${choice.problem}`);
  // A launch command of the project's own (tracks.launch) gets any name, as it does without a type.
  const anyName = () => client === host && its && require('./trackLauncher.js').isEnabled(cfg);
  const takes = (model) => anyName() || (LISTED_ONLY.includes(client) ? modelsOf(client).includes(model) : takesModel(client, model, typed.client ? its : client === host, clients));
  // A model of the task that this client is never given (modelFor) does not stand in the way of the type's.
  const dropped = own.model && client !== host && !takesModel(client, own.model, choice.by === 'task', clients);
  if (typed.model && (!own.model || dropped)) {
    if (takes(typed.model)) use.model = typed.model;
    else if (its || choice.by === 'task') use.notes.push(`${nameOf(client)} does not take its model ${typed.model}, so that is not used`);
  }
  if (dropped && (use.client || use.model)) use.notes.push(`${nameOf(client)} does not take the task's own model ${own.model}, so that is not used`);
  if (typed.effort && !own.explicitEffort) use.effort = typed.effort;
  return use;
}

/**
 * The model and effort a task starts with (ROUTE-BUILD-CLIENT-1): resolveTaskRouting for the client that builds it
 * (lib/taskFields.js clientChoice). The task's own model comes first, then its own type's, then the choice's, then the task
 * class's; one that the client does not know is left out, and with none it uses its own default (null). The client that leads
 * gets all as before. The effort has the same order.
 * @param {object} task
 * @param {{ cfg: object, clients?: object, hostId?: string|null }} o
 * @returns {{ model: string|null, effort: string, explicitEffort: string|null, from: string, effortFrom?: string, ownType?: object }}
 *   from: where the model comes from. effortFrom: the same for the effort, only when the type or the choice has one. ownType: what
 *   the task's own type gives (fromType), only for a task with one
 */
function modelFor(task, { cfg, clients = registry(), hostId = null }) {
  const choice = require('./taskFields.js').clientChoice(task, { cfg, clients, hostId });
  const host = hostId || clients.currentHost();
  const client = choice.client ?? host;
  const ownType = fromType(task, choice, { cfg, clients, host });
  const names = [
    [MR.resolveTaskRouting({ model: task?.model }).model, choice.by === 'task', 'task'],
    [ownType?.model, true, typeText(ownType?.type)],
    [choice.model, true, 'Routing'],
    [MR.resolveClassModel(task?.class, cfg?.models), false, 'task type'],
  ];
  const [model, , from] = names.find(([name, meant]) => name && (client === host || takesModel(client, name, meant, clients))) ?? [null, null, 'default'];
  const routing = { ...MR.resolveTaskRouting(task, cfg?.models), model, from, ...(ownType ? { ownType } : {}) };
  const ofType = choice.typed?.effort;
  const chosen = ofType ?? effortOfChoice(task, choice, { cfg, clients });
  if (!chosen) return { ...routing, ...(EFFORT_BY_CHOICE.includes(client) ? { explicitEffort: null } : {}) };
  const own = MR.resolveTaskRouting(task).explicitEffort;
  return { ...routing, effort: own ?? chosen, explicitEffort: own ?? chosen, effortFrom: own ? 'task' : ofType ? typeText(choice.typed.type) : 'Routing' };
}

/**
 * The model this attempt of a task was started with, by the order of modelFor, or null for the client's own default. For who built
 * the code (lib/advReview.js buildersOf). A task or class model that was changed after the start is read as it is now.
 */
function modelOfAttempt(task, attempt, { cfg, clients = registry() }) {
  const then = { ...task, status: 'running', picked_by: null, runner: null, client: attempt.routed ? null : attempt.client, attempts: [attempt] };
  return modelFor(then, { cfg, clients }).model;
}

/** What a task takes from its own type, in words: { type, gives, notes }, the lists empty for a task without one. */
function typeUse(task, { cfg, clients = registry(), hostId = null }) {
  const { ownType: t } = modelFor(task, { cfg, clients, hostId });
  const text = require('./taskTypes.js').missionOf(task, { cfg });
  return {
    type: t?.type ?? task.type,
    gives: [t?.client && `client ${nameOf(t.client)}`, t?.model && `model ${t.model}`, t?.effort && `effort ${t.effort}`, text && 'text in the mission'].filter(Boolean),
    notes: t?.notes ?? [],
  };
}

/** The line of a start for what a task takes from its own type, and what is left out of it; null when there is neither. */
function typeLine(task, o) {
  const { type, gives, notes } = typeUse(task, o);
  if (!gives.length && !notes.length) return null;
  return `${task.id}: from ${typeText(type)}: ${[gives.join(', '), ...notes].filter(Boolean).join('; ')}.`;
}

// ---- Can a client be used now --------------------------------------------------------------------------------------------

const SIGNED_OUT = /not (?:logged|signed) in|"loggedIn"\s*:\s*false/i;
/** ROUTE-RESTART-1: said of a client that is installed, but not as a program this process can start. It can be chosen. */
const RESTART = 'it can start only after Claude Code, its terminal and the board are restarted';
const restartLine = (id) => `${nameOf(id)} is saved, but ${RESTART}.`;

/**
 * Asked with the client's own command (`signIn` in clients/table.js), which exits with 0 when it is signed in. True, false, or null
 * when it cannot be told: a sign-in is only called missing when the client says so itself, and with a key in a variable only the
 * no of an `exit` client is unsure. Nothing else of its answer leaves this function: it can hold an email address.
 */
function askSignedIn(client, program, { env = process.env, runFile = require('node:child_process').execFile } = {}) {
  const ask = CLIENTS[client]?.signIn;
  const key = ask?.keys.some((k) => env[k]);
  if (!ask || !program || (key && !ask.exit)) return Promise.resolve(null);
  return new Promise((resolve) => {
    runFile(program.command, [...program.pre, ...ask.args], { encoding: 'utf8', timeout: ask.timeout ?? 8000, windowsHide: true, env }, (e, out, err) => {
      if (ask.exit) resolve(e ? (e.code === 1 && !e.killed && !key ? false : null) : true);
      else if (SIGNED_OUT.test(`${out ?? ''}\n${err ?? ''}`)) resolve(false);
      else resolve(e ? null : true);
    });
  });
}

/**
 * Per client: { name, company, why, out, found, restart, models }. `why`: the reason it cannot be chosen now, or null. `restart`: it can
 * be chosen, but not started before a restart (RESTART). `out`: it is sure not to run
 * (not installed, not signed in), so a helper that is set to it falls back (lib/reviewerStart.js). Every other reason only
 * keeps it from being chosen: set in the file, it may still start and get the code. `found`: this process finds its program. The
 * client that leads is running, so it is not asked. `ids`: only these clients. The other `deps` are for tests.
 */
async function clientLooks({
  clients = registry(),
  ids = clients.clientIds(),
  host = clients.currentHost(),
  states = () => require('./clientPresence.js').presenceStates(),
  find = (bin, o) => require('./advReview.js').findProgram(bin, o),
  signedIn = askSignedIn,
} = {}) {
  let seen = {};
  try {
    seen = await states();
  } catch {
    seen = null; // error-ignored: the reason below says that it could not be seen
  }
  const lookAt = async (id) => {
    if (id === host) return { why: null, out: false, found: true, restart: false };
    const h = clients.clientFor(id).helper;
    // The look above has read the saved PATH without blocking, so its folder is given here. Antigravity's h.program can still read it: at most once in 30 seconds.
    const program = h ? find(h.program, { script: h.script, ...(seen?.[id] ? { savedPath: () => seen[id].dir ?? null } : {}) }) : null;
    // A client without a row of its own (Claude, under another leader) is looked for on PATH.
    const state = seen === null ? 'unknown' : (seen[id]?.state ?? (program ? 'installed' : 'missing'));
    // The runner starts what `find` finds, so a program that is found is not out, whatever the look above said.
    const found = Boolean(program);
    const restart = state === 'restart' && !found;
    if (!['installed', 'restart'].includes(state)) return { why: state === 'missing' ? 'it is not installed' : 'Ravenseat could not see if it is installed', out: state === 'missing' && !program, found, restart };
    const signedOut = (await signedIn(id, program)) === false;
    return { why: signedOut ? 'it is not signed in' : null, out: signedOut, found, restart };
  };
  const rows = await Promise.all(ids.map(async (id) => [id, { name: nameOf(id), company: companyOf(id), ...(await lookAt(id)), models: modelsOf(id) }]));
  return Object.fromEntries(rows);
}

/** The clients that are sure not to run now (`out` in clientLooks), by id. */
const outOf = (looks) => Object.keys(looks).filter((id) => looks[id].out);

/**
 * The clients the choice for Build or Investigate sends these waiting tasks to, each once: the ones awayNow must ask before a
 * start. Not the client that leads, and not one with a launcher of the user's own, which may start it on another machine.
 */
function chosenFor(tasks, { cfg, clients = registry(), host = clients.currentHost() }) {
  const { clientChoice } = require('./taskFields.js');
  const CLN = require('./clientLaunch.js');
  const ids = tasks.flatMap((task) => {
    const { by, client } = clientChoice(task, { cfg, clients, hostId: host });
    if (by !== 'route' || client === host) return [];
    const can = CLN.launchable(task, cfg, { clients, hostId: host });
    return can.ok && CLN.ownLauncher(can.cfg) ? [client] : [];
  });
  return [...new Set(ids)];
}

/** Of these clients the ones that cannot run now, each with the reason: the `out` of clientChoice. Asked before the queue lock. */
async function awayNow(ids, deps = {}) {
  if (!ids.length) return {};
  const looks = await clientLooks({ ...deps, ids });
  return Object.fromEntries(ids.filter((id) => looks[id].out || !looks[id].found).map((id) => [id, looks[id].why ?? (looks[id].restart ? RESTART : 'its program was not found')]));
}

/** The spare client the owner named (clientRoutes.spare), as routeFor gives it, or null: none, which is the default. */
const spareOf = (cfg, clients = registry()) => CR.routeFor(null, { kind: 'spare', cfg, clients });

/**
 * What a start must know before it takes the queue lock: the clients that should get none of these tasks now (`away`: the `out`
 * of clientChoice), and with a spare set also which client is almost out of quota (SPARE-CLIENT-1). Without a spare no quota is
 * read. It can take 15 seconds (lib/clientQuota.js). A quota that cannot be read is never low, and never stops the start.
 * @param {object[]} tasks the tasks that may start
 * @param {{ cfg: object, folder?: string, clients?: object, host?: string, quotaOf?: (id: string) => Promise<object>, now?: number, tz?: string }} o
 *   folder: the data folder; what is left goes to clientLooks (tests)
 * @returns {Promise<{ away: object, spare: { client: string|null, why: string|null, state: string|null, percent: string|null, low: { id: string, percent: string, text: string }[] }|null }>}
 *   spare: for spareLine; null when none is set or nothing is low. why: the reason it cannot be used. state: of its own quota
 */
async function startLook(tasks, { cfg, folder, clients = registry(), host = clients.currentHost(), quotaOf = (id) => require('./clientQuota.js').quotaOf(id, { folder, clients }), now = Date.now(), tz, ...deps }) {
  const { clientChoice, cannotStart, followsRoutes } = require('./taskFields.js');
  const { lowText } = require('./clientQuota.js');
  const CLN = require('./clientLaunch.js');
  const cannotRun = (ids) => awayNow(ids, { ...deps, clients, host });
  const away = await cannotRun(chosenFor(tasks, { cfg, clients, host }));
  const at = spareOf(cfg, clients);
  if (!at) return { away, spare: null };

  const read = async (id) => {
    try {
      return await quotaOf(id);
    } catch {
      return { state: 'unknown', windows: [] }; // error-ignored: not known, so nothing moves away from it
    }
  };
  const free = tasks.filter(followsRoutes);
  const ids = [...new Set(free.map((t) => clientChoice(t, { cfg, clients, hostId: host, out: away }).client ?? host))].filter((id) => id !== at.client);
  const quotas = await Promise.all(ids.map(async (id) => [id, await read(id)]));
  const low = quotas.filter(([, q]) => q.state === 'low').map(([id, q]) => ({ id, ...lowText(q, { now, tz }) }));
  if (!low.length) return { away, spare: null };

  const whyNot = async () => {
    if (at.problem) return at.problem;
    const able = free.find((t) => !cannotStart(t, at.client, { cfg, clients, hostId: host }));
    if (!able) return cannotStart(free[0], at.client, { cfg, clients, hostId: host });
    if (at.client === host) return null;
    // A launcher of the user's own may start it on another machine, so this one is not looked at (as in chosenFor).
    const can = CLN.launchable({ ...able, client: at.client }, cfg, { clients, hostId: host, asked: true });
    if (can.ok && !CLN.ownLauncher(can.cfg)) return null;
    return away[at.client] ?? (await cannotRun([at.client]))[at.client] ?? null;
  };
  const why = await whyNot();
  const quota = why ? null : await read(at.client);
  const spare = why || quota.state === 'low' ? null : { client: at.client, model: at.model };
  return {
    away: { ...away, ...Object.fromEntries(low.map(({ id }) => [id, { spare }])) },
    spare: { client: at.client, why, state: quota?.state ?? null, percent: quota?.state === 'low' ? lowText(quota, { now, tz }).percent : null, low, ...(at.effortProblem ? { effortProblem: at.effortProblem } : {}) },
  };
}

/** Did this task go to the spare? `choice`: clientChoice's answer. */
const wentToSpare = (choice, spare) => Boolean(spare?.client && choice.low && choice.client === spare.client);

/**
 * Is this task outside the forecast cap of the client that leads (withinCaps' onSpare)? Only when it went to a spare that is
 * another client: the one that leads can be the spare of a build choice, and those tasks use its own quota.
 */
const pastLeaderCap = (choice, spare, host) => spare?.client !== host && wentToSpare(choice, spare);

/**
 * The one line of a start for the tasks whose client is almost out of quota, or null when there are none.
 * @param {object|null} spare startLook's @param {object[]} choices clientChoice's answer for each new task @param {string} host
 */
function spareLine(spare, choices, host) {
  const hit = choices.filter((c) => c.low);
  if (!spare || !hit.length) return null;
  const moved = hit.filter((c) => wentToSpare(c, spare));
  const from = spare.low.filter((x) => hit.some((c) => c.low === x.id));
  const name = spare.client && nameOf(spare.client);
  const doers = (list) => both([...new Set(list.map((c) => nameOf(c.client ?? host)))]);
  if (moved.length) {
    const unread = spare.state === 'unknown' ? ` How much quota ${name} has left cannot be read.` : '';
    const left = hit.filter((c) => !wentToSpare(c, spare));
    const stays = left.length ? ` ${left.length} ${left.length === 1 ? 'stays' : 'stay'} with ${doers(left)}: ${both([...new Set(left.map((c) => c.stays))])}.` : '';
    return `${both(from.map((x) => `${nameOf(x.id)} has used ${x.text}`))}: ${moved.length === 1 ? '1 new task goes' : `${moved.length} new tasks go`} to ${name}, your spare.${unread}${stays}${spare.effortProblem ? ` ${wrongEffort(name, spare.effortProblem)}` : ''}`;
  }
  const lows = both(from.map((x) => `${nameOf(x.id)} is low (${x.percent})`));
  const stay = `ew tasks start with ${doers(hit)} as before.`;
  if (spare.percent) return `${lows} and so is your spare ${name} (${spare.percent}): n${stay}`;
  if (!name) return `${lows}, and the spare on the Routing tab is wrong: ${spare.why}. N${stay}`;
  return `${lows}, and your spare ${name} cannot take new tasks: ${spare.why ?? 'it cannot do this kind of work'}. N${stay}`;
}

/**
 * The tasks fill may start of the ones it selected, in their order: at most `max`, and at most `leaderMax` that do not go to the
 * spare. That second limit comes from the quota forecast of the client that leads, which says nothing about the spare.
 */
function withinCaps(selected, { max, leaderMax, onSpare }) {
  const go = [];
  let own = 0;
  for (const x of selected) {
    if (go.length >= max) break;
    if (!onSpare(x) && (own += 1) > leaderMax) continue;
    go.push(x);
  }
  return go;
}

/** Said of a choice whose effort is no effort: its client keeps the work. */
const wrongEffort = (name, problem) => `The effort chosen for ${name} is wrong, so it uses its usual one: ${problem}.`;

/** The line for a task that does not start with the client or the effort chosen for it, or null. `choice`: clientChoice's answer. */
function standInLine(id, choice, host) {
  const doer = nameOf(choice.client ?? host);
  if (!choice.problem) return choice.effortProblem ? `${id}: ${wrongEffort(doer, choice.effortProblem)}` : null;
  // The choice was the type's own client, not the Routing tab's.
  const type = choice.typed?.client ? typeText(choice.typed.type) : null;
  if (choice.away) return `${id}: ${nameOf(choice.away)}${type ? `, the client of ${type},` : ''} cannot do this now: ${choice.problem}. ${doer} does it.`;
  if (type) return `${id}: the client of ${type} cannot be used, so ${doer} does it: ${choice.problem}.`;
  return `${id}: the choice on the Routing tab is wrong, so ${doer} does it: ${choice.problem}.`;
}

/** Why this client can never do this kind of work here, whatever is installed; null: it can. */
function neverWhy(k, client, { host, clients = registry() }) {
  const name = nameOf(client);
  if (k.classes) {
    const { deliveryOf } = require('./taskFields.js');
    return client === host || clients.canDeliver(client, deliveryOf({ class: k.classes[0] })) ? null : `${name} only writes reports here, so it cannot build`;
  }
  if (k.kind === 'spare') return null; // it takes tasks and reviews nothing; one it cannot do stays where it was (clientChoice)
  if (k.kind === 'issues') return issueReaders(clients).includes(client) ? null : `it is not proven that ${name} can be held to reading only`;
  if (k.agents) return require('./advReview.js').chooseAgents([client]).refused?.[0]?.reason ?? null;
  if (!k.role) return client === host ? null : `${nameOf(host)} runs the queue and checks the findings itself, and no setting changes that`;
  const adapter = clients.clientFor(client);
  if (client === host) return null;
  if (!adapter.helper) return `${name} has no reviewer that Ravenseat can start`;
  const ready = adapter.reviewReady?.();
  return ready && !ready.ok ? ready.reason : null;
}

/** Per kind and client: why it cannot be chosen now, only those with a reason. `looks`: what clientLooks said. */
function refusalsOf(looks, { host, clients = registry() }) {
  return Object.fromEntries(
    KINDS.map((k) => [
      k.kind,
      Object.fromEntries(
        clients
          .clientIds()
          .map((id) => [id, neverWhy(k, id, { host, clients }) ?? looks[id]?.why ?? null])
          .filter(([, why]) => why),
      ),
    ]),
  );
}

// ---- The rows --------------------------------------------------------------------------------------------------------------

/** A task class in the words of the Models card in Settings. */
const typeName = (cls) => require('./modelPresets.js').CLASS_ROWS.find((r) => r.cls === cls)?.label ?? cls;

/** What the setting says of the effort of one row: { effort, effortProblem }, both left out for a row on its standard. */
function effortSet(k, { cfg, clients }) {
  const at = CR.routeFor(k.role ?? null, { kind: k.classes || k.agents ? k.kind : roleKind(k), cfg, clients });
  return { effort: at?.effort ?? null, effortProblem: at?.effortProblem ?? null };
}

/** The `kind` of routeFor for a row with a role. */
const roleKind = (k) => (['triage', 'findings', 'spare', 'issues'].includes(k.role) ? k.role : 'review');

/** The rows whose effort cannot be chosen, and what the tab says there. */
const NO_EFFORT_CHOICE = { issues: 'Always medium.' };
/** Two agents for the external review: a model and an effort belong to one client, so there is no choice of them. */
const isPair = (k, clients) => Boolean(k.agents) && clients.length > 1;

/** The client and model that do one kind now, and what the settings say of it (`set`: null, or the choice that stands there). */
function nowOf(k, { cfg, host, clients }) {
  const leader = { clients: [host], model: null, set: null, problem: null };
  if (k.classes) {
    // What a task of each class would start with now (lib/taskFields.js clientChoice), so the row cannot say anything else.
    const choice = require('./taskFields.js').clientChoice({ class: k.classes[0] }, { cfg, clients, hostId: host });
    if (choice.problem) return { ...leader, problem: choice.problem, set: { client: null, model: null } };
    const client = choice.client ?? host;
    const models = k.classes.map((c) => modelFor({ class: c }, { cfg, clients, hostId: host }).model);
    if (!choice.client && models.every((m) => m === null)) return leader;
    const same = models.every((m) => m === models[0]);
    return {
      ...leader,
      clients: [client],
      model: same ? models[0] : null,
      set: { client, model: same ? models[0] : null },
      mixed: same ? null : k.classes.map((c, i) => `${typeName(c)}: ${models[i] ?? 'its usual model'}`).join(', '),
    };
  }
  if (k.agents) {
    const AR = require('./advReview.js');
    const { agents, chosen, model } = AR.settingsOf(cfg);
    if (!chosen) return { ...leader, clients: [] };
    return agents.length ? { ...leader, clients: agents, model, set: { client: agents.join(','), model } } : leader;
  }
  if (!k.role) return leader;
  const at = CR.routeFor(k.role, { kind: roleKind(k), cfg, clients });
  if (!at && k.kind === 'issues') return { ...leader, clients: issueReaders(clients).slice(0, 1), model: require('./issueCheck.js').MODEL };
  if (!at) return k.kind === 'spare' ? { ...leader, clients: [] } : leader;
  const map = cfg.clientRoutes;
  const own = Object.hasOwn(map, k.role);
  if (at.problem) return { ...leader, problem: at.problem, set: own ? { client: null, model: null } : null };
  return { clients: [at.client], model: at.model, set: own ? { client: at.client, model: at.model } : null, problem: null };
}

/** The adversarial review with no agent chosen (lib/advReview.js readerFor). Which client that is stands in Settings and `xreview status`. */
const OTHER_PROVIDER = 'another provider than the builder';
const SHOWN_COMPANY = 'The company that was named when the review was turned on (ravenseat xreview status)';

/** What a row does without a choice of its own. */
function standardOf(k, { cfg, host, clients }) {
  if (k.kind === 'spare') return 'None';
  if (k.kind === 'issues') return `Standard (${issueReaders(clients).slice(0, 1).map(nameOf).join('') || 'none'}, ${require('./issueCheck.js').MODEL})`;
  if (k.agents) return `Standard (${OTHER_PROVIDER})`;
  if (k.kind === 'security') {
    const r = CR.routeFor('review', { cfg, clients });
    if (r?.client) return `Same as Review (${nameOf(r.client)})`;
  }
  return `Standard (${nameOf(host)})`;
}

/** What a choice for tasks starts, in the words of the switch clients.<id>.autoLaunch (lib/settings/project.js). */
const RUNS_ALONE = 'A client chosen for Build, Investigate or Spare runs by itself, with full access to this machine.';
/** ROUTE-NOTE-1: `ravenseat route` prints it once; the Routing tab has the same words in its first note (board/routing.js). */
const ONE_CLIENT = 'One client is enough. Mix them any way you like.';

/**
 * What a reviewer of these clients can read besides the code (`reviewNote` of the adapter), one line per client that has a note.
 * All clients by default, with what a choice for tasks starts: both are shown once, before one is chosen. One that this session
 * starts as its own agent has none: the code stays with the session's provider.
 */
function notesOf(ids = null, clients = registry()) {
  const notes = (ids ?? clients.clientIds()).flatMap((id) => {
    const note = clients.runsAsAgent?.(id) ? null : clients.clientFor(id).reviewNote;
    return note ? [CLIENTS[id]?.reviewerNote ?? `When ${nameOf(id)} reviews, ${note}`] : [];
  });
  return ids ? notes : [...notes, RUNS_ALONE];
}

/** The notes for the one row that was just changed. Tasks of the client that leads start as they always did, so they have none. */
function rowNotes(row, host) {
  if (!row.takesClient || !row.clients.length) return [];
  if (!row.ofTasks && row.kind !== 'spare') return notesOf(row.clients);
  return row.clients[0] === host ? [] : [RUNS_ALONE];
}

/**
 * The rows as both show them: { kind, title, what, clients, model, mixed, set, standard, problem, goesTo, takesModel, takesClient, ofTasks, models },
 * and of the effort { effort, efforts, effortNote, effortWarn }: the chosen one, the levels to choose from (none: it cannot be
 * chosen), what is said about the choice, and why the one in the setting is not used.
 * @param {{ cfg: object, host?: string, clients?: object }} o
 */
function rowsOf({ cfg, clients = registry(), host = clients.currentHost() }) {
  return KINDS.map((k) => {
    const now = nowOf(k, { cfg, host, clients });
    const { effort, effortProblem } = now.problem ? {} : effortSet(k, { cfg, clients });
    const pair = isPair(k, now.clients);
    const fixed = pair ? 'Its usual effort. Choose one agent to set a model and an effort.' : NO_EFFORT_CHOICE[k.kind];
    const who = both(now.clients.map(nameOf));
    return {
      effort: fixed ? null : (effort ?? null),
      efforts: fixed ? [] : [...MR.EFFORT_LEVELS],
      effortNote: fixed ?? now.clients.map((id) => clients.clientFor(id).effortNote).find(Boolean) ?? null,
      effortWarn: fixed && (effort || effortProblem) ? 'The effort in the setting is not used here.' : effortProblem ? wrongEffort(who, effortProblem) : null,
      kind: k.kind,
      title: k.title,
      what: k.what,
      clients: now.clients,
      who: who || (k.agents ? OTHER_PROVIDER : 'none'),
      model: now.model,
      mixed: now.mixed ?? null,
      set: now.set,
      standard: standardOf(k, { cfg, host, clients }),
      problem: now.problem,
      goesTo: both([...new Set(now.clients.map((id) => companyOf(id, k.agents ? now.model : null)))]) || (k.agents ? SHOWN_COMPANY : 'No other company'),
      takesClient: Boolean(k.role || k.agents || k.classes),
      takesModel: Boolean(k.role || k.classes || k.agents) && !pair,
      // Tasks, not a helper: the client that leads takes a model here too, with no client chosen (models.byClass).
      ofTasks: Boolean(k.classes),
      models: k.classes ? modelsOf(now.clients[0]) : null,
    };
  });
}

/**
 * The roles in clientRoutes that have no row, as { role, who, model }, and effort when it has one: a hand-written choice is never
 * hidden. A wrong one for the external review is here too, since its row has no words for it.
 */
function othersOf({ cfg, clients = registry() }) {
  const wrong = CR.routeFor(null, { kind: 'adversarial', cfg, clients })?.problem;
  const own = new Set(KINDS.filter((k) => !(k.agents && wrong)).map(routeName));
  const map = cfg?.clientRoutes;
  if (map === null || typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.keys(map)
    .filter((role) => !own.has(role))
    .map((role) => {
      const at = CR.routeFor(role, { cfg, clients });
      return { role: role.replace(/[^\w-]/g, '?').slice(0, 80), who: at?.client ? nameOf(at.client) : null, model: at?.model ?? null, ...(at?.effort ? { effort: at.effort } : {}) };
    });
}

/**
 * What is wrong with a row's own clients now, or null. Only one that is `out` (outOf) is sure not to run: a reviewer then falls
 * back to the leader, an adversarial agent does not. Any other refused one may still get the code, and the line says so.
 * The tab has the same words (routingRow in board/routing.js).
 */
function waitingWhy(row, refusals, host, out = []) {
  const refused = row.clients.filter((c) => refusals[row.kind]?.[c]);
  if (!refused.length) return null;
  const lines = refused.map((c) => {
    const why = refusals[row.kind][c];
    if (!out.includes(c)) return `${nameOf(c)} cannot be chosen now: ${why}. It is still set, so the code can still go to ${companyOf(c)}.`;
    return `${nameOf(c)} cannot do this now: ${why}.${row.kind === 'adversarial' ? '' : ` ${nameOf(host)} does it until then.`}`;
  });
  return lines.join(' ');
}

// ---- The change -------------------------------------------------------------------------------------------------------------

/**
 * The text without clientRoutes.adversarial. The review reads that client before its list of agents (lib/advReview.js
 * settingsOf), so every save of the list takes it away: changeText here, and `settings set` (cli/settings.mjs).
 */
const withoutAdvRoute = (text) => require('./settingsView.js').removeJsonText(text, ['clientRoutes', 'adversarial']);

/**
 * What `route <kind> <client> [model] [--effort <level>]` makes of the text of queue.config.json: { text } or { error }. Nothing is
 * written here. The new choice replaces the whole old one, so a model or an effort that is left out goes.
 * @param {string|null} text the file as it is
 * @param {{ kind: string, client: string, model?: string|null, effort?: string|null }} want client: a name, two with a comma (adversarial), or
 *   standard. model: `standard` is none; for tasks of the client that leads it also takes the models of the task classes away
 * @param {{ cfg: object, host: string, refusals: object, clients?: object }} o
 */
function changeText(text, want, { cfg, host, refusals, clients = registry() }) {
  const SV = require('./settingsView.js');
  const k = KINDS.find((x) => x.kind === want.kind);
  if (!k) return { error: `unknown kind of work "${String(want.kind).slice(0, 40)}"; choose from ${KINDS.map((x) => x.kind).join(', ')}` };
  const usual = String(want.model ?? '').trim().toLowerCase() === STANDARD;
  const model = want.model == null || want.model === '' || (usual && want.client !== STANDARD) ? null : String(want.model).trim();
  const effort = want.effort == null || want.effort === '' ? null : String(want.effort).trim().toLowerCase();
  const names = String(want.client ?? '').toLowerCase().split(',').map((x) => x.trim());
  if (!k.role && !k.agents && !k.classes) return { error: `${k.title} cannot be moved: ${nameOf(host)} runs the queue and checks the findings itself, and no setting changes that` };
  const [bad] = [...MR.modelErrors({ model }), ...MR.effortErrors({ effort })];
  if (bad) return { error: bad };
  // setJsonText with null keeps an effort that stands beside a class's model.
  const classModel = (from, value) => (k.classes ?? []).reduce((t, c) => SV.setJsonText(t, ['models', 'byClass', c], value), from);
  const back = () => {
    if (k.agents) return { text: withoutAdvRoute(SV.removeJsonText(text, ['adversarialReview', 'agents'])) };
    const own = SV.removeJsonText(text, ['clientRoutes', routeName(k)]);
    // With a client chosen for tasks only that goes: the models of the task classes were set for the client that leads.
    return { text: Object.hasOwn(cfg.clientRoutes ?? {}, k.kind) ? own : classModel(own, null) };
  };
  if (effort && NO_EFFORT_CHOICE[k.kind]) return { error: `the effort of ${k.title} cannot be chosen` };
  if (names.length === 1 && names[0] === STANDARD) return model || effort ? { error: `${STANDARD} takes no ${model ? 'model' : 'effort'}` } : back();
  const known = clients.clientIds();
  const unknown = names.find((n) => !known.includes(n));
  if (unknown !== undefined) return { error: `unknown client "${unknown.slice(0, 40)}"; choose from ${[STANDARD, ...known].join(', ')}` };
  if (names.length > (k.agents ? 2 : 1) || new Set(names).size !== names.length) return { error: k.agents ? 'choose one or two different agents' : 'choose one client' };
  const has = nowOf(k, { cfg, host, clients }).clients;
  // An agent that stands there already may stay while another one is added; a new choice must be one that can run.
  const out = names.find((n) => refusals[k.kind]?.[n] && !(k.agents && names.length > 1 && has.includes(n)));
  if (out) return { error: `${nameOf(out)} cannot be chosen for ${k.title}: ${refusals[k.kind][out]}` };
  if (isPair(k, names) && (model || effort)) return { error: 'two agents take no model or effort, each uses its own; name one agent to choose them' };
  if (k.agents && !model && !effort) return { text: withoutAdvRoute(SV.setJsonText(text, ['adversarialReview', 'agents'], names)) };
  if (model && modelsOf(names[0]).length && !modelsOf(names[0]).includes(model.toLowerCase())) return { error: `${nameOf(names[0])} does not take the model "${model}"; choose from ${modelsOf(names[0]).join(', ')}` };
  // A name that is another client's alone is never sent on (modelFor), so it is not saved either.
  if (model && !takesModel(names[0], model, true, clients)) return { error: `${nameOf(names[0])} does not take the model "${model}": it belongs to another client` };
  const named = model && modelsOf(names[0]).length ? model.toLowerCase() : model;
  const store = (from, value) => SV.setJsonText(from, ['clientRoutes', routeName(k)], value);
  // The client that leads needs no choice for tasks: only the model of the task classes is stored, as before. An effort has no such
  // place, so it stands in the choice; without a model the ones of the classes stay, since one row can hold several.
  if (k.classes && names[0] === host && effort) return { text: store(named || usual ? classModel(text, named) : text, { client: host, effort }) };
  if (k.classes && names[0] === host && !named) return back();
  if (k.classes && names[0] === host) return { text: classModel(SV.removeJsonText(text, ['clientRoutes', k.kind]), named) };
  return { text: store(k.agents ? SV.removeJsonText(text, ['adversarialReview', 'agents']) : text, named || effort ? { client: names[0], ...(named ? { model: named } : {}), ...(effort ? { effort } : {}) } : names[0]) };
}

/** Everything back: the whole clientRoutes map (also a role without a row), the model of each task class and the agents. */
function resetText(text) {
  const SV = require('./settingsView.js');
  const classes = KINDS.flatMap((k) => k.classes ?? []);
  const models = classes.reduce((t, c) => SV.setJsonText(t, ['models', 'byClass', c], null), text);
  return [['clientRoutes'], ['adversarialReview', 'agents']].reduce((t, segs) => SV.removeJsonText(t, segs), models);
}

/**
 * One row in words, for the terminal and the answer after a change: the row, then what is wrong with it on a line of its own. The
 * code goes to the client that is set, and to another one only when that one is `out` (the tab: routingNowOf in board/routing.js).
 * `looks`: what clientLooks said, for a line about a client that waits for a restart.
 */
function rowLines(row, refusals, host, out = [], looks = {}) {
  if (!row.clients.length && row.kind === 'adversarial') return [`${row.title} (${row.kind}): ${row.who} [standard]. Code goes to: ${row.goesTo}.`];
  if (!row.clients.length) return [`${row.title} (${row.kind}): none [standard]. New tasks stay where they are when a client is almost out of quota.`];
  const model = row.mixed ? ` (${row.mixed})` : row.model ? `, model ${row.model}` : row.takesModel ? ', its usual model' : '';
  const able = row.clients.filter((c) => !out.includes(c));
  const now = able.length || row.kind === 'adversarial' ? able : [host];
  const moved = able.length < row.clients.length;
  const goesTo = !moved ? row.goesTo : now.length ? `${both([...new Set(now.map((id) => companyOf(id)))])}: ${both(now.map(nameOf))} does it now` : 'no company: nobody does it now';
  const wrong = row.problem ? `The setting is wrong, so ${nameOf(host)} does it: ${row.problem}.` : waitingWhy(row, refusals, host, out);
  const effort = row.effort ? `, effort ${row.effort}` : '';
  const ofEffort = [row.effortWarn, row.effort && row.effortNote].filter(Boolean).map((x) => `  ${x}`);
  return [`${row.title} (${row.kind}): ${row.who}${model}${effort}${row.set ? '' : ' [standard]'}. Code goes to ${goesTo}.`, ...(wrong ? [`  ${wrong}`] : []), ...ofEffort, ...row.clients.filter((c) => looks[c]?.restart).map((c) => `  ${restartLine(c)}`)];
}

/** Every client with the company its work is sent to: { id, name, company }. */
const companies = (clients = registry()) => clients.clientIds().map((id) => ({ id, name: nameOf(id), company: companyOf(id) }));

module.exports = { KINDS, STANDARD, ONE_CLIENT, OTHER_PROVIDER, companies, modelFor, modelOfAttempt, routedOf, typeUse, typeLine, askSignedIn, clientLooks, chosenFor, awayNow, spareOf, startLook, pastLeaderCap, spareLine, withinCaps, standInLine, outOf, refusalsOf, notesOf, rowNotes, rowsOf, othersOf, waitingWhy, withoutAdvRoute, changeText, resetText, rowLines, restartLine, nameOf, companyOf, providerOf };