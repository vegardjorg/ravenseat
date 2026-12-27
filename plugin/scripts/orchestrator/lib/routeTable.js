// =============================================================
// routeTable.js: who does what, one row per kind of work (ROUTE-BOARD-1). The Routing tab and `ravenseat route` both show
// these rows and both save through changeText, so they cannot differ.
//
// It has no setting of its own. A row reads and writes what already decides:
//   review, security, plan   clientRoutes.review, .reviewer-security and .triage (lib/clientRoutes.js, ROUTE-HELPERS-1)
//   build, investigate       models.byClass.<class>: only the model. No setting names a standard client for tasks.
//   adversarial              adversarialReview.agents (lib/advReview.js): one or two agents, and no model.
//                            clientRoutes.adversarial, written by hand, comes before it, so a change takes it away
//   findings                 nothing: the client that leads does it itself
//
// A choice sends code to a company, so each row names the company, and a client that is not installed, not signed in or not
// ready is shown with the reason and cannot be chosen. One that is in the file already stays there and is marked.
//
// Pure, except clientLooks: it looks for the programs and asks them if they are signed in.
// Used by: cli/route.mjs, queue-board/data/routing.mjs. Tested in lib/__tests__/routeCommand.test.ts.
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
  { kind: 'findings', title: 'Check of findings', what: 'Decides if a finding is real before it becomes work.' },
]);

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
 * Per client: { name, company, why, out, models }. `why`: the reason it cannot be used now, or null. `out`: it is sure not to run
 * (not installed, not signed in), so a helper that is set to it falls back (lib/reviewerStart.js). Every other reason only
 * keeps it from being chosen: set in the file, it may still start and get the code. The client that leads is running, so it is
 * not asked. `deps` are for tests.
 */
async function clientLooks({
  clients = registry(),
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
    if (id === host) return { why: null, out: false };
    const h = clients.clientFor(id).helper;
    const program = h ? find(h.program, { script: h.script }) : null;
    // A client without a row of its own (Claude, under another leader) is looked for on PATH.
    const state = seen === null ? 'unknown' : (seen[id]?.state ?? (program ? 'installed' : 'missing'));
    // The runner starts what `find` finds, so a program that is found is not out, whatever the look above said.
    if (state !== 'installed') return { why: ABSENT[state] ?? 'Ravenseat could not see if it is installed', out: state === 'missing' && !program };
    const signedOut = (await signedIn(id, program)) === false;
    return { why: signedOut ? 'it is not signed in' : null, out: signedOut };
  };
  const rows = await Promise.all(clients.clientIds().map(async (id) => [id, { name: nameOf(id), company: companyOf(id), ...(await lookAt(id)), models: modelsOf(id) }]));
  return Object.fromEntries(rows);
}

/** The clients that are sure not to run now (`out` in clientLooks), by id. */
const outOf = (looks) => Object.keys(looks).filter((id) => looks[id].out);

/** Why this client can never do this kind of work here, whatever is installed; null: it can. */
function neverWhy(k, client, { host, clients = registry() }) {
  const name = nameOf(client);
  if (k.classes) {
    if (client === host) return null;
    const { canDeliver } = clients;
    const { deliveryOf } = require('./taskFields.js');
    if (!canDeliver(client, deliveryOf({ class: k.classes[0] }))) return `${name} only writes reports here, so it cannot build`;
    return 'no setting names a standard client for tasks; give the task itself a client';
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
    const models = k.classes.map((c) => MR.resolveClassModel(c, cfg?.models));
    if (models.every((m) => m === null)) return leader;
    const same = models.every((m) => m === models[0]);
    return {
      ...leader,
      model: same ? models[0] : null,
      set: { client: host, model: same ? models[0] : null },
      mixed: same ? null : k.classes.map((c, i) => `${typeName(c)}: ${models[i] ?? 'its usual model'}`).join(', '),
    };
  }
  if (k.agents) {
    const { agents } = require('./advReview.js').settingsOf(cfg);
    const standard = agents.join(',') === require('./queueConfig.js').STANDARD.adversarialReview.agents.join(',');
    return agents.length ? { ...leader, clients: agents, set: standard ? null : { client: agents.join(','), model: null } } : leader;
  }
  if (!k.role) return leader;
  const at = CR.routeFor(k.role, { kind: k.role === 'triage' ? 'triage' : 'review', cfg, clients });
  if (!at) return leader;
  const map = cfg.clientRoutes;
  const own = Object.hasOwn(map, k.role);
  if (at.problem) return { ...leader, problem: at.problem, set: own ? { client: null, model: null } : null };
  return { clients: [at.client], model: at.model, set: own ? { client: at.client, model: at.model } : null, problem: null };
}

/** What a row does without a choice of its own. */
function standardOf(k, { cfg, host, clients }) {
  if (k.agents) return `Standard (${both(require('./queueConfig.js').STANDARD.adversarialReview.agents.map(nameOf))})`;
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

/**
 * What a reviewer of these clients can read besides the code (`reviewNote` of the adapter), one line per client that has a note.
 * All clients by default: it is shown once, before one is chosen.
 */
function notesOf(ids = null, clients = registry()) {
  return (ids ?? clients.clientIds()).flatMap((id) => {
    const note = clients.clientFor(id).reviewNote;
    return note ? [PLAIN_NOTES[id] ?? `When ${nameOf(id)} reviews, ${note}`] : [];
  });
}

/**
 * The rows as both show them: { kind, title, what, clients, model, mixed, set, standard, problem, goesTo, takesModel, takesClient }.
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
      takesClient: Boolean(k.role || k.agents),
      takesModel: Boolean(k.role || k.classes),
      models: k.classes ? modelsOf(host) : null,
    };
  });
}

/** The roles in clientRoutes that have no row, as { role, client, model }: a hand-written choice is never hidden. */
function othersOf({ cfg, clients = registry() }) {
  const own = new Set(KINDS.map((k) => k.role).filter(Boolean));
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
 * What `route <kind> <client> [model]` makes of the text of queue.config.json: { text } or { error }. Nothing is written here.
 * @param {string|null} text the file as it is
 * @param {{ kind: string, client: string, model?: string|null }} want client: a name, two with a comma (adversarial), or standard
 * @param {{ cfg: object, host: string, refusals: object, clients?: object }} o
 */
function changeText(text, want, { cfg, host, refusals, clients = registry() }) {
  const SV = require('./settingsView.js');
  // The review reads clientRoutes.adversarial (written by hand) before its list (lib/advReview.js settingsOf): left there, it would win.
  const withoutRoute = (t) => SV.removeJsonText(t, ['clientRoutes', 'adversarial']);
  const k = KINDS.find((x) => x.kind === want.kind);
  if (!k) return { error: `unknown kind of work "${String(want.kind).slice(0, 40)}"; choose from ${KINDS.map((x) => x.kind).join(', ')}` };
  const model = want.model == null || want.model === '' ? null : String(want.model).trim();
  const names = String(want.client ?? '').toLowerCase().split(',').map((x) => x.trim());
  if (!k.role && !k.agents && !k.classes) return { error: `${k.title} cannot be moved: ${nameOf(host)} runs the queue and checks the findings itself, and no setting changes that` };
  const [bad] = MR.modelErrors({ model });
  if (bad) return { error: bad };
  if (names.length === 1 && names[0] === STANDARD) {
    if (model) return { error: `${STANDARD} takes no model` };
    const keys = k.classes ? k.classes.map((c) => ['models', 'byClass', c]) : [k.agents ? ['adversarialReview', 'agents'] : ['clientRoutes', k.role]];
    // setJsonText with null keeps an effort that stands beside a class's model.
    const back = keys.reduce((t, segs) => (k.classes ? SV.setJsonText(t, segs, null) : SV.removeJsonText(t, segs)), text);
    return { text: k.agents ? withoutRoute(back) : back };
  }
  const known = clients.clientIds();
  const unknown = names.find((n) => !known.includes(n));
  if (unknown !== undefined) return { error: `unknown client "${unknown.slice(0, 40)}"; choose from ${[STANDARD, ...known].join(', ')}` };
  if (names.length > (k.agents ? 2 : 1) || new Set(names).size !== names.length) return { error: k.agents ? 'choose one or two different agents' : 'choose one client' };
  const has = nowOf(k, { cfg, host, clients }).clients;
  // An agent that stands there already may stay while another one is added; a new choice must be one that can run.
  const out = names.find((n) => refusals[k.kind]?.[n] && !(k.agents && names.length > 1 && has.includes(n)));
  if (out) return { error: `${nameOf(out)} cannot be chosen for ${k.title}: ${refusals[k.kind][out]}` };
  if (k.agents) return model ? { error: 'the adversarial review has no setting for a model' } : { text: withoutRoute(SV.setJsonText(text, ['adversarialReview', 'agents'], names)) };
  if (model && modelsOf(names[0]).length && !modelsOf(names[0]).includes(model.toLowerCase())) return { error: `${nameOf(names[0])} does not take the model "${model}"; choose from ${modelsOf(names[0]).join(', ')}` };
  const named = model && modelsOf(names[0]).length ? model.toLowerCase() : model;
  if (k.classes) return { text: k.classes.reduce((t, c) => SV.setJsonText(t, ['models', 'byClass', c], named), text) };
  return { text: SV.setJsonText(text, ['clientRoutes', k.role], named ? { client: names[0], model: named } : names[0]) };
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

module.exports = { KINDS, STANDARD, companies, askSignedIn, clientLooks, outOf, refusalsOf, notesOf, rowsOf, othersOf, waitingWhy, changeText, resetText, rowLines, nameOf };
