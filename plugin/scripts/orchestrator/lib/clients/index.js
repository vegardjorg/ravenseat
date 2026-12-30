// =============================================================
// clients/index.js: the registry of client adapters (Claude Code, the default; Codex and Antigravity, whose builders
// Ravenseat starts as a command (lib/clientLaunch.js) or pick prints for a run by hand). All three take every class of
// task, with full access as a builder: no client is read-only here (readOnlyOnly) since CODEX-WRITE-1 and SELF-AGY-1.
//
// adapters, clientIds, clientFor, sameTurnLines and runsAsAgent; currentHost() is the running orchestrator's client
// (RAVENSEAT_HOST, else the host the takeover recorded in orchestrator.json, else the default; HN-1). B1 (build plans of 2026-12-07) names the three roles
// apart: host() drives the orchestrator, worker(id) runs a track or reviewer, source(row) is the client a stored row or
// attempt belongs to (rows without a client stay Claude). runsAsAgent reads the explicit execution facts, not the
// registry position.
//
// Why one file: adding a client is a new folder lib/clients/<client>/ (index.js, its facts with source and date, and
// a sample descriptor in tests/fixtures/clients/<client>/descriptor.json) plus ONE line in ENTRIES below (the adapter and its execution facts) and one entry in
// ./table.js (its names, company, program, sign-in and settings folders, which the hooks may load). An agent a user adds in
// queue.config.json needs neither (ownAdapters). The core asks an adapter for its format and its capabilities, never for the client name (the gate in lib/__tests__/clientNameGate.test.ts).
//
// Every adapter exports { id, capabilities: { sandbox, resume, usage, hooks, cloud, structuredOutput } (booleans),
// dispatch(descriptor), fillEntry(descriptor), agentLabel(descriptor), startLine(descriptor),
// resumeLine(descriptor), sameTurnBlock(agents), missionAddendum(ctx) }, and optionally continueLine({ agent, message })
// when a fix round can continue the agent that delivered (lib/fixRound.js), events (its events.js, for lib/trackActivity.js launchedRows),
// hooksSetUp({ env, home, projectRoot, platform }) and sandboxFault(o) (lib/clientPresence.js), notFound(o) (why its program cannot be
// started) and startsByCommand (its hand run is `ravenseat start <id> --run <attempt>`). lib/__tests__/clientContract.test.ts checks each one.
// The default client also exports transcripts (lib/clients/claude/transcript.js): where its transcripts live and how
// the core finds and reads them; the core asks clientFor().transcripts instead of building a Claude path itself, and
// transcriptsOf(rowOrAttempt) (HN-2) for a stored row or attempt, null when that client keeps no transcript.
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

/**
 * One registry line: the adapter plus its execution facts (B1 in plans/codex- and antigravity-orchestrator-build-plan).
 * The facts live here, next to the line, and not in the adapter module, so reading them never loads a lazy adapter
 * (the hooks only pay for the default client).
 *   host          true: a session of this client can drive the orchestrator (host())
 *   agentOf       the host client ids whose orchestrator starts this client's tasks as its own agents (runsAsAgent);
 *                 empty: the owner runs them by hand (pick prints the command)
 *   legacySource  true for exactly one client: a log row or attempt without a client field belongs to it (source()).
 *                 Old rows were all written before the client field existed, so this never follows the default.
 * @param {object} adapter
 * @param {{ host: boolean, agentOf: string[], legacySource: boolean }} execution
 */
function entry(adapter, execution) {
  return Object.freeze({
    adapter,
    execution: Object.freeze({ ...execution, agentOf: Object.freeze([...execution.agentOf]) }),
  });
}

/** The registry. The FIRST adapter is the default (a call without a client; a task without one: worker); never reorder (old data). */
const ENTRIES = Object.freeze([
  entry(require('./claude/index.js'), { host: true, agentOf: ['claude'], legacySource: true }),
  // CX-0b (owner 06.12): Codex is never an agent of the orchestrator (agentOf empty): its tracks run as a command. A host since its live round
  // (SELF-LIVE-CODEX, codex-cli 0.179.0): takeover to merge and a restart, with no other client on the PATH.
  entry(lazyAdapter('codex', () => require('./codex/index.js')), { host: true, agentOf: [], legacySource: false }),
  // AG-INT-1: Antigravity adapter, like Codex never an agent of the orchestrator (agentOf empty). A host since its live round
  // (SELF-LIVE-AGY, agy 1.6.4): takeover to merge and a restart, with no other client on the machine's PATH.
  entry(lazyAdapter('antigravity', () => require('./antigravity/index.js')), { host: true, agentOf: [], legacySource: false }),
  // Agents that speak ACP, each made from a description (./acp/adapter.js). They cannot lead a queue.
  entry(lazyAdapter('opencode', () => require('./opencode/index.js')), { host: false, agentOf: [], legacySource: false }),
  entry(lazyAdapter('grok', () => require('./grok/index.js')), { host: false, agentOf: [], legacySource: false }),
]);

/** The adapters, in registry order. */
const ADAPTERS = Object.freeze(ENTRIES.map((x) => x.adapter));

/** An agent the user added cannot lead a queue, and is no agent of a host, as OpenCode above. */
const OWN_EXECUTION = Object.freeze({ host: false, agentOf: Object.freeze([]), legacySource: false });
const made = new WeakMap(); // an entry of ./table.js ownClients -> its adapter

/** The adapters of the agents the user added in queue.config.json (./acp/own.js), as the config is now. */
function ownAdapters() {
  return Object.values(require('./table.js').ownClients?.() ?? {}).map((c) => {
    if (!made.has(c)) made.set(c, require('./acp/adapter.js').acpClient({ ...c.acp, about: c }));
    return made.get(c);
  });
}

/** Every adapter: the registry, then the user's own. */
const allAdapters = () => [...ADAPTERS, ...ownAdapters()];
/** The adapter with this id, or undefined. The user's own are only looked for when the registry has none. */
const adapterWith = (id) => ADAPTERS.find((x) => x.id === id) ?? ownAdapters().find((x) => x.id === id);

/** The registered client ids, in registry order, then the user's own. */
function clientIds() {
  return allAdapters().map((x) => x.id);
}

/**
 * The adapter for a client id. A missing id (null, undefined, '') is the default client; for a task ask worker(). An unknown id throws, so a typo in a task never starts a track in the wrong format.
 * @param {string|null|undefined} [id]
 */
function clientFor(id) {
  if (id == null || id === '') return ADAPTERS[0];
  const found = adapterWith(String(id).trim().toLowerCase());
  if (!found)
    throw new Error(`Unknown client "${id}" (known: ${clientIds().join(', ')}). Fix the task's client field or leave it out.`);
  return found;
}

/**
 * The same-turn lines for a set of tracks plus helper agents: each track's adapter dispatches it, and the helpers
 * (reviewers, triage, which the orchestrator starts) join the group of the running host, host(currentHost()) (HN-1).
 * One block per client in the order the clients first appear; with one client that is today's single block.
 * @param {object[]} descriptors mission descriptors (lib/logic/missionDescriptor.js)
 * @param {object[]} [helpers] helper agents as neutral descriptors ({ role, prompt, message?, bare?, model? }; HN-4),
 *   which the host adapter's sameTurnBlock turns into its own lines (the older `subagent_type` name is taken too)
 * @param {{ hostAdapter?: object }} [opts] hostAdapter: the host's adapter (default host(currentHost()); tests)
 */
function sameTurnLines(descriptors = [], helpers = [], { hostAdapter = null } = {}) {
  const groups = new Map();
  const add = (adapter, x) => {
    if (!groups.has(adapter)) groups.set(adapter, []);
    groups.get(adapter).push(x);
  };
  for (const d of descriptors) {
    const adapter = worker(d.client);
    add(adapter, adapter.dispatch(d));
  }
  if (helpers.length) {
    const h0 = hostAdapter ?? host(currentHost());
    for (const h of helpers) add(h0, h);
  }
  return [...groups].flatMap(([adapter, list]) => adapter.sameTurnBlock(list));
}

/**
 * The execution facts of a client (see entry above). A missing id is the default client; an unknown one throws, as in
 * clientFor.
 * @param {string|null|undefined} [id]
 * @returns {{ host: boolean, agentOf: readonly string[], legacySource: boolean }}
 */
function execution(id) {
  const a = clientFor(id);
  return ENTRIES.find((x) => x.adapter === a)?.execution ?? OWN_EXECUTION;
}

/**
 * The client that drives the orchestrator (B1). Without an id it is the default client; with one it is that client.
 * Either way it must declare `host: true` (ENTRIES), else this throws. An unknown id throws the clientFor error.
 * @param {string|null|undefined} [id]
 */
function host(id) {
  const a = clientFor(id);
  if (!execution(a.id).host)
    throw new Error(
      `Client "${a.id}" cannot host the orchestrator here (hosts: ${hostIds().join(', ')}). Run the orchestrator in a host client.`,
    );
  return a;
}

/** The client ids that can host the orchestrator, in registry order. */
function hostIds() {
  return ENTRIES.filter((x) => x.execution.host).map((x) => x.adapter.id);
}

/** The environment variable that overrides the recorded host (tests and headless runs; HN-1, owner 18.12). */
const HOST_ENV = 'RAVENSEAT_HOST';
const hostIdOf = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/** The `host` field of <folder>/orchestrator.json ('' when missing, unreadable or not a string). Never throws. */
function recordedHost(folder) {
  try {
    const dir = folder ?? require('../queueConfig.js').dataFolder();
    const cursor = JSON.parse(require('node:fs').readFileSync(require('node:path').join(dir, 'orchestrator.json'), 'utf8'));
    return hostIdOf(cursor?.host);
  } catch {
    return ''; // error-ignored: no cursor (or a broken one) reads as the default host
  }
}

/**
 * The client id of the running orchestrator (HN-1, owner 18.12; plans/host-neutral-2026-12.md section 4): RAVENSEAT_HOST
 * when set, else the `host` the takeover recorded in the orchestrator cursor (<dataFolder>/orchestrator.json, written by
 * cli/context.mjs pulseCursor), else the default client. WHY a stored answer: the CLI, the board and the hooks run in
 * separate processes and must agree on one host. It returns only the id: host(currentHost()) still refuses a client
 * without `host: true` or an unknown one, so a hand-edited cursor or a wrong variable never makes a non-host the host.
 * HOST-ID-1: the variable set to the default client never overrides another recorded host (the caller's own word).
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts] env (default process.env); cursor: the
 *   parsed cursor (default: read from folder, default the data folder)
 * @returns {string}
 */
function currentHost({ env = process.env, cursor, folder } = {}) {
  const fromEnv = hostIdOf(env?.[HOST_ENV]);
  if (fromEnv && fromEnv !== ADAPTERS[0].id) return fromEnv;
  const recorded = cursor !== undefined ? hostIdOf(cursor?.host) : recordedHost(folder);
  return recorded || ADAPTERS[0].id;
}

/**
 * Why a claim to be the default client is refused, or null (HOST-ID-1, owner decision om-901cafd0f9ea). Another client
 * anywhere above the command refuses it, also with the default client's own program nearer. An unclear chain (cut, or
 * not readable) refuses it only while another client is the recorded host; else it is accepted, as before the check. That
 * refusal names the way on, so a terminal hostProcess.js does not know never locks the owner out. With no host recorded, as
 * after "orchestrator stop", an unclear chain is refused while the marker of the last one is there (HOST-OWNER-2).
 * @param {{ clients: string[], complete: boolean }} above lib/hostProcess.js programsAbove
 * @param {string} recorded the recorded host id ('' for none)
 * @param {() => { why: string, file?: string }|null} marker otherHostMarker, asked only for an unclear chain with no recorded host
 */
function claimRefusal(above, recorded, marker) {
  const claim = ADAPTERS[0].id;
  const from = `Run it from ${claim} or from your own terminal.`;
  const other = above.clients.find((x) => x !== claim);
  if (other) return `This command runs under "${other}", so it cannot make "${claim}" the orchestrator's host. ${from}`;
  if (recorded && recorded !== claim && !above.complete)
    return `The recorded host is "${recorded}", and the programs above this command do not show who started it, so the host does not change to "${claim}". ${from} If this is your own terminal and you have no other, run "ravenseat orchestrator stop" first, then the same command again: it names the file that only the owner deletes, never an agent.`;
  const last = recorded || above.complete ? null : marker();
  if (last)
    return (
      `${last.why[0].toUpperCase()}${last.why.slice(1)}, and the programs above this command do not show who started it, so the host does not change to "${claim}". ` +
      `Run it from ${claim} or an ordinary terminal window. ${last.file ? `Only the owner deletes ${last.file}, never an agent.` : 'Check that "git status" works in this folder.'}`
    );
  return null;
}

/**
 * Was another client the last host this queue recorded (HOST-OWNER-2)? Null when it was not. "orchestrator stop" removes the
 * cursor, but not the marker in the git folder (agentPushBlock.js syncHost: one line per queue that records another client,
 * the queue's cursor; a queue's line goes when Claude Code or the owner's own terminal takes over there). So Claude Code as
 * the last host leaves no line. A marker that cannot be read, or names no queue, counts. Without a git repo none was written;
 * any other failure of git counts, since then nobody knows. Git's own variables are left out, so they cannot point it at
 * another repo. QUEUE_GIT is the caller's word too, so the marker of the project's own main checkout is asked beside it.
 *
 * Limit: another queue of the repo that writes the marker after the stop drops the stopped queue's line.
 * @param {{ cwd?: string|string[], folder?: string, git?: typeof import('node:child_process').spawnSync }} [o] cwd: the
 *   checkouts to ask (default: QUEUE_GIT and the main checkout); folder: the queue's data folder; git: runs git (tests)
 * @returns {{ why: string, file?: string }|null} why: words for the refusal; file: the marker
 */
function otherHostMarker({ cwd = [process.env.QUEUE_GIT, require('../projectRoot.js').roots().main], folder = require('../queueConfig.js').dataFolder(), git = require('node:child_process').spawnSync } = {}) {
  for (const tree of new Set([cwd].flat().filter(Boolean))) {
    const found = markerIn(tree, folder, git);
    if (found) return found;
  }
  return null;
}

/** otherHostMarker for one checkout. */
function markerIn(cwd, folder, git) {
  const path = require('node:path');
  const { GIT_ENV } = require('../gitHead.js');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !GIT_ENV.includes(k.toUpperCase())));
  const r = git('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, env: { ...env, LC_ALL: 'C' } });
  // "(or any ...": git looked and found none. "not a git repository: <path>" is a worktree whose repo is gone.
  if (r.status !== 0) return !r.error && /not a git repository \(or any/.test(r.stderr ?? '') ? null : { why: 'git cannot say who the last recorded host was' };
  const file = path.join(r.stdout.trim(), require('../agentPushBlock.js').HOST_MARKER);
  const marked = { why: 'the last recorded host was another client', file };
  try {
    const cursors = require('node:fs').readFileSync(file, 'utf8').split(/\r?\n/).slice(1).filter(Boolean);
    // By folder, since the stop removed the cursor itself: a junction or a short Windows path is still the same folder.
    const { samePath } = require('../projectRoot.js');
    return !cursors.length || cursors.some((cursor) => samePath(path.dirname(cursor), folder)) ? marked : null;
  } catch (e) {
    return e?.code === 'ENOENT' ? null : marked;
  }
}

/**
 * The host id a cursor write records (the takeover, HN-1): the --host flag, else RAVENSEAT_HOST, else the previous
 * cursor's host while the same session keeps the cursor, else the default client. A new session without a flag or
 * variable is the default again, so an old host never sticks to a later takeover. Throws host()'s error for a client
 * without `host: true` or an unknown one, so the cursor never names a client that cannot host.
 *
 * HOST-ID-1: the default client is a claim whichever way it comes (flag, variable or fallback), and a claim the programs
 * above the command do not support throws (claimRefusal). They are not looked up while the same live session keeps the
 * same host. An expired cursor is nobody's session, so its old name is checked like a new one.
 * RAVENSEAT_HOST naming the default is ignored while another client is recorded.
 *
 * CDX-NEWPC-1: with neither the flag nor the variable nobody claims anything, so the host is the client nearest above the
 * command (an expired marker under Codex records codex). It never takes the marker from another session that is still active.
 * @param {{ flag?: string|null, env?: object, previous?: object|null, sameSession?: boolean, live?: boolean,
 *   above?: () => { clients: string[], complete: boolean }, marker?: typeof otherHostMarker }} [opts] sameSession: the previous
 *   cursor has not expired and has the session name about to be recorded; live: it has not expired, whatever its name; above: the
 *   lookup (default: this machine's process list; tests); marker: the marker of another client as the last host (default otherHostMarker; tests)
 * @returns {string}
 */
function cursorHost({ flag = null, env = process.env, previous = null, sameSession = false, live = sameSession, above = null, marker = otherHostMarker } = {}) {
  const claim = ADAPTERS[0].id;
  const recorded = hostIdOf(previous?.host);
  let fromEnv = hostIdOf(env?.[HOST_ENV]);
  if (fromEnv === claim && recorded && recorded !== claim) fromEnv = '';
  const id = host(hostIdOf(flag) || fromEnv || (sameSession ? recorded : '') || claim).id;
  if (id !== claim || (sameSession && recorded === claim)) return id;
  const HP = require('../hostProcess.js');
  const programs = above ? above() : HP.programsAbove(HP.readProcesses());
  const here = programs.clients[0];
  if (here && here !== claim && !hostIdOf(flag) && !hostIdOf(env?.[HOST_ENV])) {
    if (!live || sameSession || recorded === here) return host(here).id;
    throw new Error(
      `This command runs under "${here}", and another session is recorded as the orchestrator and still active (host ${recorded || 'not recorded'}). ` +
        `Only when the owner wants this session to take over from it: ravenseat orchestrator pulse --host ${here}.`,
    );
  }
  const why = claimRefusal(programs, recorded, () => marker());
  if (why) throw new Error(why);
  return id;
}

/**
 * The client that runs a track or a reviewer (B1): the task's client field (lib/taskFields.js clientOf). A task that names
 * none belongs to the host (SELF-CORE-1), so with a Claude Code host every older task keeps today's flow; an unknown one
 * throws, so a typo never runs a track in the wrong format. Whether the host starts it as an agent is runsAsAgent.
 * @param {string|null|undefined} [id]
 * @param {string|null|undefined} [hostId] the orchestrator's client (default currentHost())
 */
function worker(id, hostId) {
  return clientFor(id == null || id === '' ? hostId || currentHost() : id);
}

/**
 * The adapter whose own start line this is (HN-4: each adapter's isDispatchLine), in registry order, or null. `helper:
 * true` asks for a helper start line only (what autonomy lifts after receive). Every adapter is asked, so a line is
 * known whichever client printed it; an adapter that cannot be loaded or has no recognizer is skipped. Never throws.
 * @param {string} line
 * @param {{ helper?: boolean }} [o]
 * @returns {object|null}
 */
function dispatchAdapterOf(line, { helper = false } = {}) {
  for (const a of ADAPTERS) {
    try {
      if (typeof a.isDispatchLine === 'function' && a.isDispatchLine(line, { helper })) return a;
    } catch {
      // error-ignored: an adapter that cannot be loaded recognizes nothing
    }
  }
  return null;
}

/**
 * The words the printed advice uses for "send it to the running agent with ..." (HN-4): the host adapter's relayWord()
 * (Claude: SendMessage). A host that cannot be resolved (a wrong RAVENSEAT_HOST) is the default client here: this is
 * advice text after the work is recorded, never a start line. A host without relayWord gets neutral words.
 * @param {{ hostAdapter?: object|null }} [opts] hostAdapter: the host's adapter (default host(currentHost()); tests)
 * @returns {string}
 */
function relayWord({ hostAdapter = null } = {}) {
  let a = hostAdapter;
  if (!a)
    try {
      a = host(currentHost());
    } catch {
      a = ADAPTERS[0]; // error-ignored: advice only, the default client's words
    }
  return typeof a.relayWord === 'function' ? a.relayWord() : "your client's message to the running agent";
}

/**
 * The client a log row, an attempt or another stored record belongs to (B1), so mixed history is read with the right
 * adapter. Takes the record (its `client` field) or the id itself. A record without a client was written before the
 * field existed and belongs to the client marked `legacySource`, whatever the default or the host is now. An id no
 * adapter has gives null: the caller skips that row instead of reading it in another client's format.
 * @param {string|null|undefined|{ client?: string|null }} rowOrId
 * @returns {object|null} the adapter, or null for an unknown client
 */
function source(rowOrId) {
  const raw = rowOrId != null && typeof rowOrId === 'object' ? rowOrId.client : rowOrId;
  const id = raw == null ? '' : String(raw).trim().toLowerCase();
  if (!id) return ENTRIES.find((x) => x.execution.legacySource).adapter;
  return adapterWith(id) ?? null;
}

/**
 * The transcript reader of the client a row or attempt belongs to (HN-2): source(rowOrAttempt)'s `transcripts` surface
 * (lib/clients/claude/transcript.js for Claude). WHY: the SILENT and gone readers read an attempt's own client, never a
 * Claude transcript by assumption. The capability is the surface itself (no adapter has a `capabilities.transcripts` flag
 * yet; one set to false also counts as absent). Null when the client is unknown, keeps no transcript the core can read
 * (Codex and Antigravity today), or its surface lacks transcriptsDir/findAgentTranscript: the caller then says
 * "unknown", never "gone". Never throws.
 * @param {string|null|undefined|{ client?: string|null }} rowOrAttempt
 * @param {{ sourceOf?: (rowOrId: unknown) => object|null }} [opts] sourceOf: the adapter lookup (default source; tests)
 * @returns {object|null}
 */
function transcriptsOf(rowOrAttempt, { sourceOf = source } = {}) {
  try {
    const a = sourceOf(rowOrAttempt);
    if (!a || a.capabilities?.transcripts === false) return null;
    const tr = a.transcripts;
    return tr && typeof tr.transcriptsDir === 'function' && typeof tr.findAgentTranscript === 'function' ? tr : null;
  } catch {
    return null; // error-ignored: an adapter that cannot be loaded has no transcript the core can read
  }
}

/**
 * Per agent id, the client its time log rows name, as a row-like record for source() and transcriptsOf()
 * (HOST-AUDIT-FIX-2): a reader that has only the agent id opens its transcript through this, never through the host. The
 * newest row that names a client wins; { client: null } when none does (a legacy row).
 * @param {{ agent_id?: string, client?: string|null }[]|null} rows
 * @returns {Map<string, { client: string|null }>}
 */
function clientsByAgent(rows) {
  const out = new Map();
  for (const r of rows ?? []) if (r?.agent_id && (r.client || !out.has(r.agent_id))) out.set(r.agent_id, { client: r.client ?? null });
  return out;
}

/**
 * Does the host start a task for this client as one of its own agents? Read from the worker's explicit `agentOf`
 * (never from the registry position): Claude Code tasks start as agents of a Claude Code host; Codex runs by hand
 * (CX-0b, owner 06.12). A missing task id is the host's client; a missing host id is currentHost() (HN-1). An unknown
 * client, or a host that cannot host, is false, so a typo never starts.
 * @param {string|null|undefined} [id] the task's client
 * @param {string|null|undefined} [hostId] the orchestrator's client
 */
function runsAsAgent(id, hostId) {
  try {
    const h = host(hostId == null || hostId === '' ? currentHost() : hostId);
    const w = worker(id, h.id);
    return execution(w.id).agentOf.includes(h.id);
  } catch {
    return false;
  }
}

/**
 * Does this client only run read-only here (no file changes, no commits)? An adapter says so with `readOnlyOnly: true`;
 * none does today, so this is for a new client that cannot write yet. A missing id is the default; an unknown one is
 * false (its error comes from validate). canDeliver below reads it for the add/edit warning on writing work (fix round 1, L4).
 * @param {string|null|undefined} [id]
 */
function readOnlyOnly(id) {
  try {
    return clientFor(id).readOnlyOnly === true;
  } catch {
    return false;
  }
}

/** Can this client hand in the delivery (lib/taskFields.js deliveryOf)? A read-only one hands in a report, never code. */
function canDeliver(id, delivery) {
  return delivery === 'report' || !readOnlyOnly(id);
}

/**
 * The make-queue-common.mjs arguments for a task's client (worker): none for the default (the protocol as before), else
 * `--client <id>` so the common protocol has that client's wording. pick and resume (fix round 1, L2) use it. An
 * unknown id gives none: such a task is never picked or started (clientWait), and validate names the error.
 * @param {string|null|undefined} [id]
 */
function commonArgs(id) {
  try {
    const a = worker(id);
    return a === ADAPTERS[0] ? [] : ['--client', a.id];
  } catch {
    return [];
  }
}

/**
 * The file name of the common protocol a fix round (resume) writes for a task's client: queue-common-<client>.md. WHY
 * (cx0 follow-up): the protocol now depends on the client (commonArgs), and one shared queue-common.md in a scratchpad
 * let a Codex round and a Claude round overwrite each other's file. A missing id is the host's client, an unknown one the
 * default, as in commonArgs. Friction: none; one more small file in the scratchpad, no setting.
 * @param {string|null|undefined} [id]
 */
function commonFileName(id) {
  let a = ADAPTERS[0];
  try {
    a = worker(id);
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
  const adapter = worker(payload?.client);
  if (typeof adapter.launch === 'function') return adapter.launch(payload, cfg, opts);
  return require('../trackLauncher.js').launchTrack({ ...payload, client: adapter.id }, cfg, opts);
}

/**
 * Routes an external capacity/quota provider call through the client abstraction (HL-0 & SEAM-5).
 * Lazy-loads lib/capacityProvider.js so hot hooks pay zero startup cost.
 */
function capacityThroughClient(cfg, opts = {}) {
  const adapter = clientFor(opts.client ?? currentHost());
  if (typeof adapter.readCapacity === 'function') return adapter.readCapacity(cfg, opts);
  return require('../capacityProvider.js').readCapacityProvider(cfg, { ...opts, client: adapter.id });
}

module.exports = {
  get adapters() {
    return allAdapters();
  },
  clientIds,
  clientFor,
  execution,
  host,
  hostIds,
  currentHost,
  cursorHost,
  otherHostMarker,
  recordedHost,
  HOST_ENV,
  worker,
  source,
  transcriptsOf,
  clientsByAgent,
  sameTurnLines,
  dispatchAdapterOf,
  relayWord,
  runsAsAgent,
  readOnlyOnly,
  canDeliver,
  commonArgs,
  commonFileName,
  launchThroughClient,
  capacityThroughClient,
};
