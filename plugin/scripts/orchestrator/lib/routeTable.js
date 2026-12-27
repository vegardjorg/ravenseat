// =============================================================
// routeTable.js: who does what, one row per kind of work (ROUTE-BOARD-1). The Routing tab and `ravenseat route` both show
// these rows and both save through changeText, so they cannot differ.
//
// It has no setting of its own. A row reads and writes what already decides:
//   review, security, plan   clientRoutes.review, .reviewer-security and .triage (lib/clientRoutes.js, ROUTE-HELPERS-1)
//   build, investigate       clientRoutes.build and .investigate, for tasks that name no client (lib/taskFields.js clientChoice,
//                            ROUTE-BUILD-CLIENT-1), and models.byClass.<class>: the model of the client that leads
//   adversarial              adversarialReview.agents (lib/advReview.js): one or two agents, and no model.
//                            clientRoutes.adversarial, written by hand, comes before it, so a change takes it away
//   findings                 clientRoutes.findings (lib/advVerify.js, ADV-VERIFY-1)
//
// A choice sends code to a company, so each row names the company, and a client that is not installed, not signed in or not
// ready is shown with the reason and cannot be chosen. One that is in the file already stays there and is marked.
//
// Pure, except clientLooks: it looks for the programs and asks them if they are signed in.
// Used by: cli/route.mjs, queue-board/data/routing.mjs, and cli/run.mjs and lib/pluginDecide.js at a start (modelFor, chosenFor, awayNow). Tested in lib/__tests__/routeCommand.test.ts.
// =============================================================
'use strict';

const CR = require('./clientRoutes.js');
const MR = require('./modelRouting.js');

/** The word that takes a choice away again. */
const STANDARD = 'standard';

/** The rows, in the order of the work. `classes`: the task classes whose model it is; `role`: the name in clientRoutes. */
const KINDS = Object.freeze([
  { kind: 'build', title: 'Build', what: 'Writes the code and the tests for a task.', classes: ['K', 'D', 'D+'] },
  { kind: 'investigate', title: 'Investigate', what: 'Looks into a question and writes a report. It changes no code.', classes: ['U'] },
  { kind: 'review', title: 'Review', what: 'Reads each finished change before it is merged.', role: 'review' },
  { kind: 'security', title: 'Security review', what: 'Reads changes that touch sign-in, access or secrets.', role: 'reviewer-security' },
  { kind: 'plan', title: 'Plan check', what: 'Reads a plan before work starts. The same helper sorts new tasks, so both follow this choice.', role: 'triage' },
  { kind: 'adversarial', title: 'Adversarial review', what: 'Tries to break what was merged lately. One or two agents can do it.', agents: true },
  { kind: 'findings', title: 'Check of findings', what: 'Decides if a finding is real before it becomes work.', role: 'findings' },
]);

/** The name of a row in clientRoutes: its role, or for tasks the kind itself; undefined for a row that is not in that map. */
const routeName = (k) => k.role ?? (k.classes ? k.kind : undefined);

const COMPANIES = { claude: ['Claude', 'Anthropic'], codex: ['Codex', 'OpenAI'], antigravity: ['Antigravity', 'Google'] };
const nameOf = (id) => COMPANIES[id]?.[0] ?? id;
const companyOf = (id) => COMPANIES[id]?.[1] ?? `the company behind ${id}`;
const both = (list) => list.join(' and ');

const registry = () => require('./clients/index.js');

// The adapters have no field for the models they take, so the lists they keep are named here.
const MODELS = {
  claude: () => require('./clients/claude/dispatch.js').AGENT_MODELS,
  antigravity: () => require('./clients/antigravity/facts.js').MODELS.filter((m) => m !== 'inherit'),
};

/** The model names a client is known to take; empty: any name can be typed. */
const modelsOf = (client) => [...(MODELS[client]?.() ?? [])];

/** Model names that are one client's alone, whatever stands around them: no other client is ever given one. */
const ONLY_FOR = { claude: /(?:^|[/.:-])(?:claude|opus|sonnet|haiku|fable)/i };

/**
 * Does this client know the model? `meant`: the name was written for this client, so only another's own name is refused; any other
 * name was not, and must be in the client's own list, or in no other client's when it has none.
 */
function takesModel(client, model, meant, clients) {
  if (Object.entries(ONLY_FOR).some(([id, own]) => id !== client && own.test(model))) return false;
  if (meant) return true;
  const name = model.toLowerCase();
  if (modelsOf(client).length) return modelsOf(client).includes(name);
  return !clients.clientIds().some((id) => modelsOf(id).includes(name));
}

/**
 * The model and effort a task starts with (ROUTE-BUILD-CLIENT-1): resolveTaskRouting for the client that builds it
 * (lib/taskFields.js clientChoice). The task's own model comes first, then the choice's, then the task class's; one that the
 * client does not know is left out, and with none it uses its own default (null). The client that leads gets all as before.
 * @param {object} task
 * @param {{ cfg: object, clients?: object, hostId?: string|null }} o
 * @returns {{ model: string|null, effort: string, explicitEffort: string|null, from: string }} from: where the model comes from
 */
function modelFor(task, { cfg, clients = registry(), hostId = null }) {
  const choice = require('./taskFields.js').clientChoice(task, { cfg, clients, hostId });
  const host = hostId || clients.currentHost();
  const client = choice.client ?? host;
  const names = [
    [MR.resolveTaskRouting({ model: task?.model }).model, choice.by === 'task', 'task'],
    [choice.model, true, 'Routing'],
    [MR.resolveClassModel(task?.class, cfg?.models), false, 'task type'],
  ];
  const [model, , from] = names.find(([name, meant]) => name && (client === host || takesModel(client, name, meant, clients))) ?? [null, null, 'default'];
  return { ...MR.resolveTaskRouting(task, cfg?.models), model, from };
}

// ---- Can a client be used now --------------------------------------------------------------------------------------------

/** The client's own command that says if it is signed in (it exits with 0 when it is), and the variables that sign it in without. */
const SIGN_IN = {
  claude: { args: ['auth', 'status'], keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] },
  codex: { args: ['login', 'status'], keys: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
};
const SIGNED_OUT = /not (?:logged|signed) in|"loggedIn"\s*:\s*false/i;
const ABSENT = { missing: 'it is not installed', restart: 'it is installed, but Claude Code, its terminal and the board must be restarted first' };

/** true, false, or null when it cannot be told: a sign-in is only called missing when the client says so itself. */
function askSignedIn(client, program, { env = process.env, runFile = require('node:child_process').execFile } = {}) {
  const ask = SIGN_IN[client];
  if (!ask || !program || ask.keys.some((k) => env[k])) return Promise.resolve(null);
  return new Promise((resolve) => {
    runFile(program.command, [...program.pre, ...ask.args], { encoding: 'utf8', timeout: 8000, windowsHide: true, env }, (e, out, err) => {
      if (SIGNED_OUT.test(`${out ?? ''}\n${err ?? ''}`)) resolve(false);
      else resolve(e ? null : true);
    });
  });
}

/**
 * Per client: { name, company, why, out, found, models }. `why`: the reason it cannot be used now, or null. `out`: it is sure not to run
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
    if (id === host) return { why: null, out: false, found: true };
    const h = clients.clientFor(id).helper;
    const program = h ? find(h.program, { script: h.script }) : null;
    // A client without a row of its own (Claude, under another leader) is looked for on PATH.
    const state = seen === null ? 'unknown' : (seen[id]?.state ?? (program ? 'installed' : 'missing'));
    // The runner starts what `find` finds, so a program that is found is not out, whatever the look above said.
    const found = Boolean(program);
    if (state !== 'installed') return { why: ABSENT[state] ?? 'Ravenseat could not see if it is installed', out: state === 'missing' && !program, found };
    const signedOut = (await signedIn(id, program)) === false;
    return { why: signedOut ? 'it is not signed in' : null, out: signedOut, found };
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
  return Object.fromEntries(ids.filter((id) => looks[id].out || !looks[id].found).map((id) => [id, looks[id].why ?? 'its program was not found']));
}

/** The line for a task that starts with the client that leads although another one is chosen, or null. `choice`: clientChoice's answer. */
function standInLine(id, choice, host) {
  if (!choice.problem) return null;
  if (choice.away) return `${id}: ${nameOf(choice.away)} cannot do this now: ${choice.problem}. ${nameOf(host)} does it.`;
  return `${id}: the choice on the Routing tab is wrong, so ${nameOf(host)} does it: ${choice.problem}.`;
}

/** Why this client can never do this kind of work here, whatever is installed; null: it can. */
function neverWhy(k, client, { host, clients = registry() }) {
  const name = nameOf(client);
  if (k.classes) {
    const { deliveryOf } = require('./taskFields.js');
    return client === host || clients.canDeliver(client, deliveryOf({ class: k.classes[0] })) ? null : `${name} only writes reports here, so it cannot build`;
  }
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
    const { agents } = AR.settingsOf(cfg, { host });
    const standard = agents.join(',') === AR.reviewAgentsOf({}, { host }).join(',');
    return agents.length ? { ...leader, clients: agents, set: standard ? null : { client: agents.join(','), model: null } } : leader;
  }
  if (!k.role) return leader;
  const at = CR.routeFor(k.role, { kind: ['triage', 'findings'].includes(k.role) ? k.role : 'review', cfg, clients });
  if (!at) return leader;
  const map = cfg.clientRoutes;
  const own = Object.hasOwn(map, k.role);
  if (at.problem) return { ...leader, problem: at.problem, set: own ? { client: null, model: null } : null };
  return { clients: [at.client], model: at.model, set: own ? { client: at.client, model: at.model } : null, problem: null };
}

/** What a row does without a choice of its own. */
function standardOf(k, { cfg, host, clients }) {
  if (k.agents) return `Standard (${both(require('./advReview.js').reviewAgentsOf({}, { host }).map(nameOf))})`;
  if (k.kind === 'security') {
    const r = CR.routeFor('review', { cfg, clients });
    if (r?.client) return `Same as Review (${nameOf(r.client)})`;
  }
  return `Standard (${nameOf(host)})`;
}

/** An adapter's `reviewNote` in plain words. A client with a note and no words here shows the note itself. */
const PLAIN_NOTES = {
  codex: 'A Codex reviewer can read more than this project. It can also open other files on this machine, such as .env files with passwords and keys, and files you have marked as private. What it reads is sent to OpenAI.',
};

/** What a choice for Build or Investigate starts, in the words of the switch clients.<id>.autoLaunch (lib/settings/project.js). */
const RUNS_ALONE = 'A client chosen for Build or Investigate runs by itself, with full access to this machine.';
const UNTRIED = { antigravity: 'With Antigravity that is not tried in a real queue run yet.' };
const runsNote = (ids) => [RUNS_ALONE, ...ids.flatMap((id) => UNTRIED[id] ?? [])].join(' ');

/**
 * What a reviewer of these clients can read besides the code (`reviewNote` of the adapter), one line per client that has a note.
 * All clients by default, with what a choice for tasks starts: both are shown once, before one is chosen.
 */
function notesOf(ids = null, clients = registry()) {
  const notes = (ids ?? clients.clientIds()).flatMap((id) => {
    const note = clients.clientFor(id).reviewNote;
    return note ? [PLAIN_NOTES[id] ?? `When ${nameOf(id)} reviews, ${note}`] : [];
  });
  return ids ? notes : [...notes, runsNote(clients.clientIds())];
}

/** The notes for the one row that was just changed. Tasks of the client that leads start as they always did, so they have none. */
function rowNotes(row, host) {
  if (!row.takesClient) return [];
  if (!row.ofTasks) return notesOf(row.clients);
  return row.clients[0] === host ? [] : [runsNote(row.clients)];
}

/**
 * The rows as both show them: { kind, title, what, clients, model, mixed, set, standard, problem, goesTo, takesModel, takesClient, ofTasks, models }.
 * @param {{ cfg: object, host?: string, clients?: object }} o
 */
function rowsOf({ cfg, clients = registry(), host = clients.currentHost() }) {
  return KINDS.map((k) => {
    const now = nowOf(k, { cfg, host, clients });
    return {
      kind: k.kind,
      title: k.title,
      what: k.what,
      clients: now.clients,
      who: both(now.clients.map(nameOf)),
      model: now.model,
      mixed: now.mixed ?? null,
      set: now.set,
      standard: standardOf(k, { cfg, host, clients }),
      problem: now.problem,
      goesTo: both([...new Set(now.clients.map(companyOf))]),
      takesClient: Boolean(k.role || k.agents || k.classes),
      takesModel: Boolean(k.role || k.classes),
      // Tasks, not a helper: the client that leads takes a model here too, with no client chosen (models.byClass).
      ofTasks: Boolean(k.classes),
      models: k.classes ? modelsOf(now.clients[0]) : null,
    };
  });
}

/** The roles in clientRoutes that have no row, as { role, client, model }: a hand-written choice is never hidden. */
function othersOf({ cfg, clients = registry() }) {
  const own = new Set(KINDS.map(routeName).filter(Boolean));
  const map = cfg?.clientRoutes;
  if (map === null || typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.keys(map)
    .filter((role) => !own.has(role))
    .map((role) => {
      const at = CR.routeFor(role, { cfg, clients });
      return { role: role.replace(/[^\w-]/g, '?').slice(0, 80), who: at?.client ? nameOf(at.client) : null, model: at?.model ?? null };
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
 * The text without clientRoutes.adversarial. The review reads that client, written by hand, before its list of agents
 * (lib/advReview.js settingsOf), so every save of the list takes it away: changeText here, and `settings set` (cli/settings.mjs).
 */
const withoutAdvRoute = (text) => require('./settingsView.js').removeJsonText(text, ['clientRoutes', 'adversarial']);

/**
 * What `route <kind> <client> [model]` makes of the text of queue.config.json: { text } or { error }. Nothing is written here.
 * @param {string|null} text the file as it is
 * @param {{ kind: string, client: string, model?: string|null }} want client: a name, two with a comma (adversarial), or standard
 * @param {{ cfg: object, host: string, refusals: object, clients?: object }} o
 */
function changeText(text, want, { cfg, host, refusals, clients = registry() }) {
  const SV = require('./settingsView.js');
  const k = KINDS.find((x) => x.kind === want.kind);
  if (!k) return { error: `unknown kind of work "${String(want.kind).slice(0, 40)}"; choose from ${KINDS.map((x) => x.kind).join(', ')}` };
  const model = want.model == null || want.model === '' ? null : String(want.model).trim();
  const names = String(want.client ?? '').toLowerCase().split(',').map((x) => x.trim());
  if (!k.role && !k.agents && !k.classes) return { error: `${k.title} cannot be moved: ${nameOf(host)} runs the queue and checks the findings itself, and no setting changes that` };
  const [bad] = MR.modelErrors({ model });
  if (bad) return { error: bad };
  // setJsonText with null keeps an effort that stands beside a class's model.
  const classModel = (from, value) => (k.classes ?? []).reduce((t, c) => SV.setJsonText(t, ['models', 'byClass', c], value), from);
  const back = () => {
    if (k.agents) return { text: withoutAdvRoute(SV.removeJsonText(text, ['adversarialReview', 'agents'])) };
    const own = SV.removeJsonText(text, ['clientRoutes', routeName(k)]);
    // With a client chosen for tasks only that goes: the models of the task classes were set for the client that leads.
    return { text: Object.hasOwn(cfg.clientRoutes ?? {}, k.kind) ? own : classModel(own, null) };
  };
  if (names.length === 1 && names[0] === STANDARD) return model ? { error: `${STANDARD} takes no model` } : back();
  const known = clients.clientIds();
  const unknown = names.find((n) => !known.includes(n));
  if (unknown !== undefined) return { error: `unknown client "${unknown.slice(0, 40)}"; choose from ${[STANDARD, ...known].join(', ')}` };
  if (names.length > (k.agents ? 2 : 1) || new Set(names).size !== names.length) return { error: k.agents ? 'choose one or two different agents' : 'choose one client' };
  const has = nowOf(k, { cfg, host, clients }).clients;
  // An agent that stands there already may stay while another one is added; a new choice must be one that can run.
  const out = names.find((n) => refusals[k.kind]?.[n] && !(k.agents && names.length > 1 && has.includes(n)));
  if (out) return { error: `${nameOf(out)} cannot be chosen for ${k.title}: ${refusals[k.kind][out]}` };
  if (k.agents) return model ? { error: 'the adversarial review has no setting for a model' } : { text: withoutAdvRoute(SV.setJsonText(text, ['adversarialReview', 'agents'], names)) };
  if (model && modelsOf(names[0]).length && !modelsOf(names[0]).includes(model.toLowerCase())) return { error: `${nameOf(names[0])} does not take the model "${model}"; choose from ${modelsOf(names[0]).join(', ')}` };
  // A name that is another client's alone is never sent on (modelFor), so it is not saved either.
  if (model && !takesModel(names[0], model, true, clients)) return { error: `${nameOf(names[0])} does not take the model "${model}": it belongs to another client` };
  const named = model && modelsOf(names[0]).length ? model.toLowerCase() : model;
  // The client that leads needs no choice for tasks: only the model of the task classes is stored, as before.
  if (k.classes && names[0] === host && !named) return back();
  if (k.classes && names[0] === host) return { text: classModel(SV.removeJsonText(text, ['clientRoutes', k.kind]), named) };
  return { text: SV.setJsonText(text, ['clientRoutes', routeName(k)], named ? { client: names[0], model: named } : names[0]) };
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
 */
function rowLines(row, refusals, host, out = []) {
  const model = row.mixed ? ` (${row.mixed})` : row.model ? `, model ${row.model}` : row.takesModel ? ', its usual model' : '';
  const able = row.clients.filter((c) => !out.includes(c));
  const now = able.length || row.kind === 'adversarial' ? able : [host];
  const moved = able.length < row.clients.length;
  const goesTo = !moved ? row.goesTo : now.length ? `${both([...new Set(now.map(companyOf))])}: ${both(now.map(nameOf))} does it now` : 'no company: nobody does it now';
  const wrong = row.problem ? `The setting is wrong, so ${nameOf(host)} does it: ${row.problem}.` : waitingWhy(row, refusals, host, out);
  return [`${row.title} (${row.kind}): ${row.who}${model}${row.set ? '' : ' [standard]'}. Code goes to ${goesTo}.`, ...(wrong ? [`  ${wrong}`] : [])];
}

/** Every client with the company its work is sent to: { id, name, company }. */
const companies = (clients = registry()) => clients.clientIds().map((id) => ({ id, name: nameOf(id), company: companyOf(id) }));

module.exports = { KINDS, STANDARD, companies, modelFor, askSignedIn, clientLooks, chosenFor, awayNow, standInLine, outOf, refusalsOf, notesOf, rowNotes, rowsOf, othersOf, waitingWhy, withoutAdvRoute, changeText, resetText, rowLines, nameOf, companyOf };
