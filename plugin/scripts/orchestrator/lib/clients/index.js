// =============================================================
// clients/index.js: the registry of client adapters (Claude Code, the default and the orchestrator; Codex, run by hand
// with a printed command; Antigravity is planned).
//
// adapters, clientIds, clientFor, sameTurnLines and runsAsAgent (only the default client's tasks start as agents).
//
// Why one file: adding a client is a new folder lib/clients/<client>/ (index.js, its facts with source and date, and
// fixtures/descriptor.json) plus ONE line in ADAPTERS below. The core asks an adapter for its format and its
// capabilities, never for the client name (the gate in lib/__tests__/clientNameGate.test.ts).
//
// Every adapter exports { id, capabilities: { sandbox, resume, usage, hooks, cloud, structuredOutput } (booleans),
// dispatch(descriptor), fillEntry(descriptor), agentLabel(descriptor), startLine(descriptor),
// resumeLine(descriptor), sameTurnBlock(agents), missionAddendum(ctx) }, and optionally continueLine({ agent, message })
// when a fix round can continue the agent that delivered (lib/fixRound.js). lib/__tests__/clientContract.test.ts checks each one.
// The default client also exports transcripts (lib/clients/claude/transcript.js): where its transcripts live and how
// the core finds and reads them; the core asks clientFor().transcripts instead of building a Claude path itself.
// It also exports hooks (lib/clients/claude/hookInput.js), the hook and status line payloads, and entries
// (lib/clients/claude/entries.js), one transcript row as a normalized event; the core reads rows through entries.
// Used by cli/run.mjs and lib/logic/merge.js (concurrentBlock).
// =============================================================
'use strict';

/**
 * An adapter that is loaded the first time anything but its id is asked for. The hooks ask the registry for the default
 * client on every tool call and must not pay for the other clients (lib/__tests__/hookWeight.test.ts); clientFor and
 * clientIds only read the id.
 */
function lazyAdapter(id, load) {
  let mod = null;
  return new Proxy({ id }, { get: (target, key) => (key === 'id' ? id : (mod ??= load())[key]) });
}

/** The adapters. The FIRST one is the default (a task or call without a client). */
const ADAPTERS = Object.freeze([
  require('./claude/index.js'),
  // CX-0b (owner 06.12): Codex runs tracks by hand, read-only first; never an agent of the orchestrator (runsAsAgent).
  lazyAdapter('codex', () => require('./codex/index.js')),
]);

/** The registered client ids, in registry order. */
function clientIds() {
  return ADAPTERS.map((x) => x.id);
}

/**
 * The adapter for a client id. A missing id (null, undefined, '') is the default client, so old tasks and calls keep
 * today's flow. An unknown id throws, so a typo in a task never starts a track in the wrong format.
 * @param {string|null|undefined} [id]
 */
function clientFor(id) {
  if (id == null || id === '') return ADAPTERS[0];
  const found = ADAPTERS.find((x) => x.id === String(id).trim().toLowerCase());
  if (!found)
    throw new Error(`Unknown client "${id}" (known: ${clientIds().join(', ')}). Fix the task's client field or leave it out.`);
  return found;
}

/**
 * The same-turn lines for a set of tracks plus helper agents: each track's adapter dispatches it, and the helpers
 * (reviewers, triage, which run on the default client) join the default client's group. One block per client in the
 * order the clients first appear; with one client that is today's single block.
 * @param {object[]} descriptors mission descriptors (lib/logic/missionDescriptor.js)
 * @param {object[]} [helpers] helper agents in the default client's own format
 */
function sameTurnLines(descriptors = [], helpers = []) {
  const groups = new Map();
  const add = (adapter, x) => {
    if (!groups.has(adapter)) groups.set(adapter, []);
    groups.get(adapter).push(x);
  };
  for (const d of descriptors) {
    const adapter = clientFor(d.client);
    add(adapter, adapter.dispatch(d));
  }
  for (const h of helpers) add(clientFor(), h);
  return [...groups].flatMap(([adapter, list]) => adapter.sameTurnBlock(list));
}

/**
 * Does the orchestrator start a task for this client as one of its own agents? Only for the default client: the
 * orchestrator is a session of the default client (owner 06.12: Ravenseat stays a Claude Code plugin, and other clients
 * only run tracks or reviews by hand). A missing id is the default; an unknown one is false, so a typo never starts.
 * @param {string|null|undefined} [id]
 */
function runsAsAgent(id) {
  try {
    return clientFor(id) === ADAPTERS[0];
  } catch {
    return false;
  }
}

/**
 * Does this client only run read-only here (no file changes, no commits)? An adapter says so with `readOnlyOnly: true`
 * (Codex: CX-0b prints the read-only form only). A missing id is the default; an unknown one is false (its error comes
 * from validate). Used for the add/edit warning on writing work (fix round 1, L4).
 * @param {string|null|undefined} [id]
 */
function readOnlyOnly(id) {
  try {
    return clientFor(id).readOnlyOnly === true;
  } catch {
    return false;
  }
}

/**
 * The make-queue-common.mjs arguments for a task's client: none for the default (the protocol as before), else
 * `--client <id>` so the common protocol has that client's wording. pick and resume (fix round 1, L2) use it. An
 * unknown id gives none: such a task is never picked or started (clientWait), and validate names the error.
 * @param {string|null|undefined} [id]
 */
function commonArgs(id) {
  try {
    const a = clientFor(id);
    return a === ADAPTERS[0] ? [] : ['--client', a.id];
  } catch {
    return [];
  }
}

/**
 * The file name of the common protocol a fix round (resume) writes for a task's client: queue-common-<client>.md. WHY
 * (cx0 follow-up): the protocol now depends on the client (commonArgs), and one shared queue-common.md in a scratchpad
 * let a Codex round and a Claude round overwrite each other's file. A missing or unknown id is the default client, as
 * in commonArgs. Friction: none; one more small file in the scratchpad, no setting.
 * @param {string|null|undefined} [id]
 */
function commonFileName(id) {
  let a = ADAPTERS[0];
  try {
    a = clientFor(id);
  } catch {
    a = ADAPTERS[0];
  }
  return `queue-common-${a.id}.md`;
}

/**
 * Routes an external track launch through the task's client adapter (HL-0 & SEAM-5).
 * Lazy-loads lib/trackLauncher.js so hot hooks importing lib/clients/index.js pay zero startup cost.
 */
function launchThroughClient(payload, cfg, opts = {}) {
  const adapter = clientFor(payload?.client);
  if (typeof adapter.launch === 'function') return adapter.launch(payload, cfg, opts);
  return require('../trackLauncher.js').launchTrack({ ...payload, client: adapter.id }, cfg, opts);
}

/**
 * Routes an external capacity/quota provider call through the client abstraction (HL-0 & SEAM-5).
 * Lazy-loads lib/capacityProvider.js so hot hooks pay zero startup cost.
 */
function capacityThroughClient(cfg, opts = {}) {
  const adapter = clientFor(opts.client);
  if (typeof adapter.readCapacity === 'function') return adapter.readCapacity(cfg, opts);
  return require('../capacityProvider.js').readCapacityProvider(cfg, { ...opts, client: adapter.id });
}

module.exports = {
  adapters: ADAPTERS,
  clientIds,
  clientFor,
  sameTurnLines,
  runsAsAgent,
  readOnlyOnly,
  commonArgs,
  commonFileName,
  launchThroughClient,
  capacityThroughClient,
};
