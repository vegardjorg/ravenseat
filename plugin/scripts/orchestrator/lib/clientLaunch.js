// =============================================================
// clientLaunch.js: per-client launch (CLIENT-LAUNCH-1, owner 18.12, level 2 of the Codex/Antigravity integration).
//
// What it does: decides which filled tasks for another client (Codex, Antigravity) the orchestrator launches itself
// in the background through the client adapter, next to Claude's own agents in the same fill. tracks.launch
// (lib/trackLauncher.js) launches ALL tracks; this launches one client's tasks only, so a Claude task keeps its built-in
// Agent line while a Codex task in the same fill is launched.
//
// When a task is launched (launchable, fail closed at every step):
//   1. its client is known and is not an agent of the running host (a Claude task always keeps the Agent path);
//   2. clients.<id>.autoLaunch is exactly true (default false, lib/queueConfig.js);
//   3. the client is ready for the task's delivery (readyFor), asked only of a client without a `builder`: a read-only one
//      (adapter readOnlyOnly; no client is today) only takes delivery report (the default of class U); one that does not
//      say what it can do is not ready (unknown readiness never launches a write class);
//   4. there is a launcher: the adapter's own launch(), else clients.<id>.launch (an argv list, only for this client's
//      tasks), else tracks.launch. No adapter has launch() today, so lib/clients/index.js launchThroughClient falls
//      back to trackLauncher.launchTrack and the launch file carries the client.
// HOST-WORK-1, SELF-CORE-1: a client with a `builder` is launched for all classes, tracks only (buildHost), so step 3 falls
// away for it, unless it is a read-only one. A launcher of the user's own (step 4) comes first, else Ravenseat's own,
// client-runner.mjs (lib/clientRunner.js).
// Step 2 (buildsHere): the host's own client needs no setting and no setting stops it, since it is who the queue runs on.
// Another client on a host without agents of its own needs none either (the task would wait for ever), but autoLaunch false
// turns it off. A host with agents of its own (Claude Code) keeps step 2 for every other client, and step 1 for its own.
// A task that names no client belongs to the host, or to the client the owner chose for its kind of work (clientRoutes.build and
// .investigate, ROUTE-BUILD-CLIENT-1). That choice is the yes of step 2. A task says it itself (lib/taskFields.js clientChoice);
// a mission descriptor names its client, so cli/run.mjs marks it `routed`, which no task field can set.
// A failed launch rolls the task back to waiting and closes the attempt as launch-failed (applyLaunchFailed), as for
// tracks.launch (cli/run.mjs launchDescriptors, HL-0 / C1).
//
// AGY-FOREGROUND-1: a host whose adapter says `runsEndWithCommand` ends all a command started when that command ends, so
// a builder fill started would die with fill. There plan marks the entry `inCommand` (Ravenseat's own launcher only; a
// user's may start its track elsewhere), and launchDescriptors starts nothing: it stores the descriptor on the attempt
// (markPrepared) and prints one `ravenseat start <id> --run <attempt>` per builder (commandLines). That command takes the
// attempt once (takePrepared), launches it as fill does and stays until the runner has ended (clientRunner.js followRun).
//
// MACH-START-1: a descriptor with `machine` (start --machine) goes to the shipped plugin `machines` and nowhere else
// (machineCfg): not to the host's own agent, not to a launcher of the user's own. Off or missing, the launch fails.
//
// Used by cli/run.mjs launchDescriptors (plan, applyLaunchFailed) and by the fill sites only through fillWait (select.js
// selectNext and its blocked reasons, run.mjs clientWaitLines and refuseOtherClient). select.js clientWait itself stays
// as it is, so cloud routing (logic/cloud.js, cloudAutoSend.js), pick and resume never treat a launchable task as an
// agent task (review fix round 1, M1). The wiring is in the track's WIRE lines. Pure apart from the lazy requires; no
// process is started here.
//
// CLIENT-EVENTS-1 (level 2): a launched client run leaves two things the queue reads later. withOutputFile adds
// `output_file` to the launch file (<report folder>/client-output-<attempt>.jsonl, only for a client whose adapter has
// readOutput): the launcher writes the run's event stream there (`codex exec --json`, `agy --output-format
// stream-json`). launchFacts gives markLaunched the launched pid's own start time (lib/pidIdentity.js processStartMs;
// null where it is not cheap to read), the output file and the report file, so lib/trackActivity.js can tell a dead or
// reused pid from a live one and a delivered run from a gone one. foldEvents runs an output file through a client's
// events.js (the adapters' readOutput); receive reads it through lib/trackActivity.js outputResult.
// Tested in tests/orchestrator/lib/__tests__/clientLaunch.test.ts and clientEvents.test.ts.
// =============================================================
'use strict';

/** The registry, loaded on first use (select.js calls launchable on a hot path). */
const registry = () => require('./clients/index.js');

/** The clients.<id> block of the config, or an empty object. */
function clientSetting(cfg, id) {
  const all = cfg?.clients;
  const own = all && typeof all === 'object' && !Array.isArray(all) ? all[id] : null;
  return own && typeof own === 'object' && !Array.isArray(own) ? own : {};
}

/** clients.<id>.autoLaunch is on: only an explicit true (a string "true" or 1 stays off). */
function autoLaunchOn(cfg, id) {
  return clientSetting(cfg, id).autoLaunch === true;
}

/**
 * Is the client ready for a task of this class and delivery? A read-only adapter (readOnlyOnly: true) takes a task that
 * hands in a report only (lib/taskFields.js deliveryOf: the delivery field, else class U); any other adapter has no
 * known readiness here and is refused (fail closed).
 * @returns {{ ok: boolean, why: string|null }}
 */
function readyFor(adapter, cls, delivery = null) {
  const id = adapter?.id ?? 'unknown';
  if (!adapter || typeof adapter !== 'object') return { ok: false, why: 'unknown client' };
  if (adapter.readOnlyOnly === true) {
    const hands = require('./taskFields.js').deliveryOf({ class: cls, delivery });
    return hands === 'report'
      ? { ok: true, why: null }
      : { ok: false, why: `${id} runs read-only here and class ${cls ?? '(none)'} with delivery ${hands} writes (only delivery report, the default of class U)` };
  }
  return { ok: false, why: `${id}: its readiness for class ${cls ?? '(none)'} is not known, so it is not launched` };
}

/**
 * The config a client's launch uses: clients.<id>.launch (argv only) as tracks.launch for this client's tasks, else
 * the config as it is (tracks.launch). A shell string or a bad list is an error, never a launch.
 * @returns {{ cfg: object, error: string|null }}
 */
function launcherCfg(cfg, id) {
  const own = clientSetting(cfg, id).launch;
  if (own == null) return { cfg, error: null };
  const p = require('./outsideEnv.js').parseArgvCommand(own, `clients.${id}.launch`);
  if (!p.ok) return { cfg, error: p.error };
  // The client's own launcher runs this client's tasks, which are tracks: the role list tracks.launch has for the
  // whole queue (launchRoles, maybe reviewers only) does not narrow it (CLIENT-LAUNCH-FIX-2).
  // PLUGIN-DECIDE-2: so does a plugin that starts the tracks: this client's own launcher comes first.
  return { cfg: { ...(cfg ?? {}), ...(cfg?.pluginDecides ? { pluginDecides: { ...cfg.pluginDecides, launch: null } } : {}), tracks: { ...(cfg?.tracks ?? {}), launch: p.argv, launchRoles: ['track'] } }, error: null };
}

/**
 * The host Ravenseat starts this client for as a builder itself, or null: only a client with a `builder`, and only for a host
 * that can host the orchestrator. The caller has ruled out that the host runs it as its own agent.
 */
function buildHost(adapter, clients, hostId) {
  if (!adapter.builder || typeof clients.host !== 'function') return null;
  try {
    return clients.host(hostId || clients.currentHost());
  } catch {
    return null; // error-ignored: no usable host, so nothing is launched as a builder
  }
}

/** May this client be launched for this host as the settings are? Step 2 of the header; `host` is buildHost's answer. */
function buildsHere(cfg, id, host, clients) {
  if (host?.id === id) return true;
  if (!host || clients.runsAsAgent(host.id, host.id)) return autoLaunchOn(cfg, id);
  return clientSetting(cfg, id).autoLaunch !== false;
}

/**
 * The config with Ravenseat's own launcher, client-runner.mjs, for tracks. The time limit is fixed: a launcher ended while
 * it starts its runner would leave a runner behind for a task that goes back to waiting.
 */
function runnerCfg(cfg, builder) {
  const t = cfg?.tracks ?? {};
  const envPass = [...(Array.isArray(t.launchEnvPass) ? t.launchEnvPass : []), ...(builder.envPass ?? [])];
  return { ...(cfg ?? {}), tracks: { ...t, launch: [process.execPath, require('./clientRunner.js').RUNNER], launchTimeoutSec: require('./trackLauncher.js').DEFAULT_TIMEOUT_SEC, launchRoles: ['track'], launchEnvPass: envPass } };
}

/**
 * Does fill launch this task (or mission descriptor) through its client adapter? See the header for the four steps.
 * `agent` is true for a task the host starts as its own agent (not this module's business).
 * @param {{ client?: string|null, runner?: string|null, class?: string }} o a task or a mission descriptor
 * @param {object} cfg the queue config
 * @param {{ clients?: object, hostId?: string|null, asked?: boolean, out?: object }} [deps] the registry (tests inject one) and
 *   the host id; asked: clientRoutes chose this client; out: as for lib/taskFields.js clientChoice
 * @returns {{ ok: boolean, why: string|null, agent?: boolean, client?: string, cfg?: object }}
 */
function launchable(o, cfg, { clients = registry(), hostId = null, asked = false, out } = {}) {
  let adapter;
  let chosen = asked;
  try {
    const choice = require('./taskFields.js').clientChoice(o, { cfg, clients, hostId, out });
    chosen ||= choice.by === 'route' || choice.by === 'start';
    adapter = clients.clientFor(choice.client ?? (hostId || clients.currentHost?.()));
  } catch {
    return { ok: false, why: 'unknown client' };
  }
  const id = adapter.id;
  if (clients.runsAsAgent(id, hostId)) return { ok: false, agent: true, why: `${id} runs as an agent here` };
  const builds = buildHost(adapter, clients, hostId);
  if (!chosen && !buildsHere(cfg, id, builds, clients)) return { ok: false, why: `clients.${id}.autoLaunch is off` };
  if (builds) {
    if ((o?.role ?? 'track') !== 'track') return { ok: false, why: `${id} is started as a builder only here` };
  }
  if (!builds || adapter.readOnlyOnly === true) {
    const ready = readyFor(adapter, o?.class, o?.delivery);
    if (!ready.ok) return { ok: false, why: ready.why };
  }
  const own = launcherCfg(cfg, id);
  if (own.error) return { ok: false, why: own.error };
  if (builds && !require('./trackLauncher.js').isEnabled(own.cfg, 'track')) {
    // A launcher that is set but cannot be used is said, never replaced without a word.
    const bad = require('./trackLauncher.js').launchConfig(own.cfg).error;
    return bad ? { ok: false, why: bad } : { ok: true, why: null, client: id, cfg: runnerCfg(own.cfg, adapter.builder) };
  }
  // CLIENT-LAUNCH-FIX-2: the launcher must be on for tracks (isEnabled 'track'), not merely set: a tracks.launch for
  // reviewers only (launchRoles) launches no task.
  if (typeof adapter.launch !== 'function' && !require('./trackLauncher.js').isEnabled(own.cfg, 'track'))
    return { ok: false, why: `no launcher for ${id} tasks (set clients.${id}.launch, or tracks.launch with the track role)` };
  return { ok: true, why: null, client: id, cfg: own.cfg };
}

/**
 * The client wait reason at the fill sites only: null when fill launches the task through its client (launchable),
 * else clientWait's own reason. clientWait is passed in (lib/logic/select.js clientWait) so this module never loads
 * select.js; cloud routing, pick and resume call clientWait directly and keep a launchable task out of their paths.
 * @param {object} o the task
 * @param {object} cfg the queue config
 * @param {(o: object) => string|null} clientWait the plain reason (select.js clientWait)
 * @param {{ clients?: object, hostId?: string|null }} [deps] as for launchable
 * @returns {string|null}
 */
function fillWait(o, cfg, clientWait, deps) {
  const why = clientWait(o);
  if (why == null) return null;
  return launchable(o, cfg, deps).ok ? null : why;
}

/** The config a start on another machine is launched with: the shipped plugin `machines`, whatever else starts tracks here. */
const machineCfg = (cfg) => ({
  ...(cfg ?? {}),
  pluginDecides: { ...(cfg?.pluginDecides ?? {}), launch: 'machines' },
  tracks: { ...(cfg?.tracks ?? {}), launch: null, launchRoles: ['track'], launchPrepareWorktree: true },
});

/**
 * The attempts with the other machine's name on this one before its launcher runs: a launcher that times out may have
 * started the run there, and the merge then still asks about work built on another machine. Without `machine`: taken off.
 * @param {object[]} attempts @param {{ attemptId: string, machine?: string|null, now?: string }} o
 */
const markMachine = (attempts, { attemptId, machine = null, now }) =>
  (attempts ?? []).map((x) => {
    if (x.id !== attemptId) return x;
    const { launched, ...rest } = x;
    return machine ? { ...x, launched: { at: now, mode: 'local', role: 'track', machine } } : rest;
  });

/**
 * Splits a fill's mission descriptors: `launch` gets each one launched now with the config its launch uses, `agent`
 * the rest, for the same-turn Agent lines. A launchable client task is launched with its own config; with tracks.launch
 * on, every descriptor the host runs as its own agent is launched as before (the whole-queue launcher), never another
 * client's task launchable refused; --no-launch launches nothing.
 * @param {object[]} descriptors mission descriptors (lib/logic/missionDescriptor.js)
 * @param {object} cfg the queue config
 * @param {{ noLaunch?: boolean, clients?: object, hostId?: string|null }} [opts]
 * CLIENT-LAUNCH-FIX-2: with --no-launch a client task fill took a slot for (launchable) goes to `held`, never to
 * `agent` (the host cannot run it as its own agent); the caller puts it back to waiting (releaseHeld).
 * @returns {{ launch: { d: object, cfg: object, client: string|null, inCommand?: true }[], agent: object[], held: object[] }}
 *   inCommand: the host cannot leave this run behind, so it runs in a command of its own (runsInCommand)
 */
function plan(descriptors, cfg, { noLaunch = false, clients, hostId = null } = {}) {
  const list = Array.isArray(descriptors) ? descriptors : [];
  if (noLaunch) {
    const held = [];
    const agent = [];
    for (const d of list) (d?.machine || launchable(d, cfg, { ...(clients ? { clients } : {}), hostId, asked: d?.routed === true }).ok ? held : agent).push(d);
    return { launch: [], agent, held };
  }
  const all = require('./trackLauncher.js').isEnabled(cfg, 'track');
  const launch = [];
  const agent = [];
  for (const d of list) {
    if (d?.machine) {
      launch.push({ d, cfg: machineCfg(cfg), client: d.client ?? null });
      continue;
    }
    const c = launchable(d, cfg, { ...(clients ? { clients } : {}), hostId, asked: d?.routed === true });
    if (c.ok) launch.push({ d, cfg: c.cfg, client: c.client, ...(runsInCommand(c.cfg, clients ?? registry(), hostId) ? { inCommand: true } : {}) });
    // CLIENT-AUDIT-FIX-1: only a task the host runs as its own agent. One launchable refused (autoLaunch off, a writing
    // class on a read-only client, a bad launcher) stays refused, also when resume or fill --only-rounds brings it.
    else if (all && c.agent) launch.push({ d, cfg, client: d?.client ?? null });
    else agent.push(d);
  }
  return { launch, agent, held: [] };
}

/** Must this launch stay in a command of its own: does the host end all a command started, and is the launcher Ravenseat's own? */
const runsInCommand = (cfg, clients, hostId) => hostEndsRuns(clients, hostId) && ownLauncher(cfg);

/** Does the host end all a command started when that command ends (its adapter's `runsEndWithCommand`)? */
function hostEndsRuns(clients = registry(), hostId = null) {
  try {
    return typeof clients.host === 'function' && clients.host(hostId || clients.currentHost())?.runsEndWithCommand === true;
  } catch {
    return false; // error-ignored: no usable host, so the launch goes as it always did
  }
}

/** Is the launcher of this config (launchable().cfg) Ravenseat's own, client-runner.mjs? A user's may start its track elsewhere. */
function ownLauncher(cfg) {
  const argv = require('./trackLauncher.js').launchConfig(cfg).argv ?? [];
  const own = require('node:path').resolve(require('./clientRunner.js').RUNNER);
  return argv.some((x) => require('node:path').resolve(x) === own);
}

/**
 * The attempts with this descriptor's run prepared: its command is printed and nothing runs yet, so it stays `reserved`.
 * logic/monitor.js reservedWithoutAgent names one that is never started. Prepared again (fill --only-rounds) before its
 * command was run, it gets the new descriptor. One a command has taken stays taken, also while it is still `reserved`: a
 * second command would start a second builder. When nothing came of it within the launch limit, resume (a round) or fill (a
 * first start) ends it and reserves a new attempt (logic/attempt.js reserve).
 * @param {object[]} attempts
 * @param {{ d: object, now: string, reason: string, rollback: boolean }} o d: the mission descriptor, with its attempt_id
 */
const markPrepared = (attempts, { d, now, reason, rollback }) =>
  (attempts ?? []).map((x) => (x.id === d.attempt_id && x.state === 'reserved' && !x.prepared?.taken ? { ...x, prepared: { at: now, d, reason, rollback } } : x));

/**
 * The run of an attempt that waits for a person, when its client is one that only Ravenseat can start (the adapter's
 * `startsByCommand`), else null. The person typed the command, so it needs no switch: that is the choice (`routed`).
 * @returns {{ d: object, reason: string, rollback: boolean }|{ error: string }|null}
 */
function handPrepared(t, x, { cfg = require('./queueConfig.js').config(), clients = registry(), hostId = null } = {}) {
  const client = require('./taskFields.js').clientOf(t);
  // The attempt knows its own scratchpad: resume does not save another one on the task.
  const scratch = x.work_root ?? t.scratchpad;
  if (!client || clients.source(client)?.startsByCommand !== true || !scratch) return null;
  const { round } = x; // 0: the first start
  const trackId = round ? `${t.id}-r${round}` : t.id;
  const [folder] = require('./scratchRoots.js').promptRoots(scratch, t.scratchpad, { folder: require('./queueConfig.js').dataFolder() });
  const promptFile = require('node:path').join(folder, `prompt-${trackId}.md`);
  const name = `${t.id} ${x.id}`;
  if (!require('node:fs').existsSync(promptFile)) return { error: `${name} cannot be started: its mission file ${promptFile} is not there` };
  const { model, effort, explicitEffort } = require('./routeTable.js').modelFor(t, { cfg });
  const d = {
    ...require('./logic/missionDescriptor.js').missionDescriptor(t, {
      client, trackId, promptFile, baseSha: x.base_sha ?? null, attemptId: x.id, reportFile: x.artifacts?.report ?? null, model, effort, explicitEffort, isNew: !round,
    }),
    routed: true,
  };
  const can = launchable(d, cfg, { clients, hostId, asked: true });
  return can.ok ? { d, reason: 'start', rollback: !round } : { error: `${name} cannot be started: ${can.why}` };
}

/**
 * Takes a prepared run for the command that will run it (under the queue lock): only the first command gets it.
 * One that pick or resume reserved for a client no person can run by hand (`startsByCommand`) is prepared here (handPrepared).
 * @param {object} t the queue task (changed in place)
 * @param {{ now: string, cfg?: object, clients?: object, hostId?: string|null }} o all but now: tests
 * @returns {{ prepared: { d: object, reason: string, rollback: boolean } } | { said: string } | { error: string }} said: one
 *   line why nothing starts, which is no error
 */
function takePrepared(t, attemptId, { now, ...deps }) {
  const x = (t.attempts ?? []).find((y) => y.id === attemptId);
  if (!x) return { error: `${t.id} has no attempt ${attemptId}` };
  const name = `${t.id} ${attemptId}`;
  if (x.state === 'ended') return { said: `${name} has ended${x.outcome ? ` (${x.outcome})` : ''}. Nothing new was started.` };
  const taken = x.launched?.at ?? x.prepared?.taken;
  if (taken) return { said: `${name} was started before (${taken}). Nothing new was started.` };
  const byHand = !x.prepared && x.state === 'reserved' && ['picked', 'running', 'review'].includes(t.status) ? handPrepared(t, x, deps) : null;
  if (byHand?.error) return byHand;
  if (byHand) {
    if (t.status === 'picked') Object.assign(t, { status: 'running', started: now });
    // From here it is a run of the queue's: with picked_by left on, the pulse and the slot count would skip it.
    delete t.picked_by;
    delete t.picked_at;
    x.prepared = { at: now, ...byHand };
  }
  if (!x.prepared?.d || x.state !== 'reserved') return { error: `${name} is not prepared to run in a command: fill, start and resume print the command when it is` };
  if (!['running', 'review'].includes(t.status)) return { said: `${t.id} is ${t.status}, so ${attemptId} is not started.` };
  const { d, reason, rollback } = x.prepared;
  x.prepared = { at: x.prepared.at, taken: now };
  return { prepared: { d, reason, rollback } };
}

/**
 * Right before its launch the command takes the attempt again (under the queue lock), so the launch limit counts from here and
 * not from before the worktree was made. False: resume or fill gave the attempt up meanwhile, and nothing may start.
 * @param {object} t the queue task (changed in place)
 */
function keepTaken(t, attemptId, { now }) {
  const x = (t.attempts ?? []).find((y) => y.id === attemptId);
  if (x?.state !== 'reserved' || !x.prepared?.taken) return false;
  x.prepared.taken = now;
  return true;
}

/** What the host does with the commands below it (fill, resume, receive, triage), in the words of merge's own reminder. */
const IN_COMMANDS = 'Start every line below in the SAME turn, each as its own background command, then end your turn. Its end wakes you: run';

/** The commands of prepared builders, each on its own line. */
const commandLines = (list, { cli }) => [
  `PREPARED ${list.length} builder${list.length === 1 ? '' : 's'}; none runs yet. ${IN_COMMANDS} ${cli} pulse-check then.`,
  ...list.map((d) => `  ${cli} start ${d.task_id} --run ${d.attempt_id}`),
];

/**
 * The held descriptors of a --no-launch plan back to waiting (CLIENT-LAUNCH-FIX-2): each attempt is closed as
 * launch-failed and a task this fill started goes back to waiting, so no task is left running without an agent.
 * @param {object[]} held plan().held
 * @param {(fn: (queue: object) => object|null) => unknown} edit the queue edit under the lock (cli/run.mjs edit)
 * @param {{ now?: string, log?: (line: string) => void }} [o]
 * @returns {number} how many were put back
 */
function releaseHeld(held, edit, { now = new Date().toISOString(), log = console.error } = {}) {
  const list = Array.isArray(held) ? held : [];
  for (const d of list) {
    const next = d.new === false ? `Start the round with ravenseat resume ${d.task_id} without --no-launch.` : 'It waits for the next fill.';
    log(
      d.machine
        ? `NOT LAUNCHED ${d.task_id}: --no-launch, so it was not sent to ${d.machine}. It waits.`
        : `NOT LAUNCHED ${d.task_id}: --no-launch, and its client ${d.client ?? '(unknown)'} does not run as an agent here. ${next}`,
    );
    edit((queue) => {
      const t = (queue?.tasks ?? []).find((x) => x.id === d.task_id);
      if (!t) return null;
      return applyLaunchFailed(t, { attemptId: d.attempt_id ?? null, now, rollback: d.new !== false });
    });
  }
  return list.length;
}

/**
 * A failed launch on the task (under the queue lock): the attempt is closed as launch-failed, and with `rollback` a
 * running task goes back to waiting without its start time, so no task is left running without an agent.
 * @param {object} t the queue task (changed in place)
 * @param {{ attemptId?: string|null, now: string, rollback?: boolean, ran?: boolean }} o ran: the launcher's process ran
 *   before it failed (launchTrack), so the task gets the mark that holds it out of the automatic merges
 * @returns {object} the task
 */
function applyLaunchFailed(t, { attemptId = null, now, rollback = true, ran = false } = {}) {
  const AT = require('./logic/attempt.js');
  const x = attemptId ? (t.attempts ?? []).find((y) => y.id === attemptId) : null;
  if (x?.state === 'ended' && AT.current(t) !== x) return t; // given up (reserve): the task is a newer attempt's
  t.attempts = AT.markLaunchFailed(t.attempts, { attemptId, now });
  if (ran) require('./trackLauncher.js').markStarted(t, { now, mode: 'local' });
  if (rollback && t.status === 'running') {
    t.status = 'waiting';
    delete t.started;
  }
  if (rollback) delete t.machine; // the next start is a local one, unless it names a machine itself
  return t;
}

/**
 * Whether a failed launch puts its running task back to waiting (applyLaunchFailed). With a plugin picked as the launcher
 * always, in a later round too (PLUGIN-DECIDE-2): fill then continues the branch. Otherwise only a new start, as before. A
 * fix round's task has status review and stays there: `ravenseat resume` starts the round again.
 * @param {object} cfg the config the launch ran with @param {{ isNew: boolean, wanted: boolean }} o
 */
const rollsBack = (cfg, { isNew, wanted }) => require('./pluginDecide.js').pickOf(cfg, 'launch') !== null || (wanted && isNew);

/**
 * Config problems for doctor: clients.<id>.autoLaunch must be a boolean, clients.<id>.launch an argv list.
 * @param {object} clientsCfg the clients block
 * @returns {string[]}
 */
function setupProblems(clientsCfg) {
  if (clientsCfg == null) return [];
  if (typeof clientsCfg !== 'object' || Array.isArray(clientsCfg)) return ['clients must be an object'];
  const problems = [];
  for (const [id, s] of Object.entries(clientsCfg)) {
    // hostSetup is no client: a setting that is no longer used (queueConfig.js RETIRED_SETTINGS), ignored with any value.
    if (s == null || id === 'hostSetup') continue;
    if (typeof s !== 'object' || Array.isArray(s)) {
      problems.push(`clients.${id} must be an object`);
      continue;
    }
    if (s.autoLaunch !== undefined && typeof s.autoLaunch !== 'boolean') problems.push(`clients.${id}.autoLaunch must be true or false`);
    if (s.launch !== undefined) {
      const p = require('./outsideEnv.js').parseArgvCommand(s.launch, `clients.${id}.launch`);
      if (!p.ok) problems.push(p.error);
    }
  }
  return problems;
}

/** An attempt id that may go into a file name (as reserve writes them: a<N>). */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * CLIENT-EVENTS-1: where a launched run's event stream goes: next to its report, one file per attempt, so an earlier
 * attempt's stream is never read as this one's. Null for a client without readOutput (Claude: its transcript is the
 * record) or a launch without a report file.
 * @param {{ client?: string|null, report_file?: string|null, attempt_id?: string|null }} payload the launch payload
 * @param {{ clients?: object }} [deps]
 * @returns {string|null}
 */
function outputFileFor(payload, { clients = registry() } = {}) {
  let adapter;
  try {
    adapter = clients.clientFor(payload?.client ?? null);
  } catch {
    return null; // error-ignored: an unknown client has no events reader, so it gets no output file
  }
  if (typeof adapter?.readOutput !== 'function') return null;
  const report = typeof payload?.report_file === 'string' && payload.report_file ? payload.report_file : null;
  if (!report) return null;
  const attempt = typeof payload.attempt_id === 'string' && PLAIN_ID.test(payload.attempt_id) ? `-${payload.attempt_id}` : '';
  return require('node:path').join(require('node:path').dirname(report), `client-output${attempt}.jsonl`);
}

/** The launch payload with its output_file (outputFileFor), or as it was when the client has none. */
function withOutputFile(payload, deps) {
  const file = outputFileFor(payload, deps);
  return file ? { ...payload, output_file: file } : payload;
}

/**
 * CLIENT-EVENTS-1: what markLaunched stores besides the launcher's answer: the launched pid's own start time (ISO; null
 * when it cannot be read cheaply, on Windows and macOS, or for a cloud launch whose pid is not on this machine), the
 * output file and the report file. Never throws.
 * @param {{ mode?: string, output_file?: string|null, report_file?: string|null }} payload
 * @param {{ pid?: unknown }} res the launcher's answer (trackLauncher.launchTrack)
 * @param {{ startTimeOf?: (pid: number) => number }} [o]
 * @returns {{ pidStarted: string|null, outputFile: string|null, reportFile: string|null, machine: string|null }} machine: the
 *   other machine it runs on
 */
function launchFacts(payload, res, { startTimeOf = (pid) => require('./pidIdentity.js').processStartMs(pid) } = {}) {
  const pid = Number.isInteger(res?.pid) && res.pid > 0 && payload?.mode !== 'cloud' ? res.pid : null;
  let ms = NaN;
  try {
    ms = pid ? Number(startTimeOf(pid)) : NaN;
  } catch {
    ms = NaN; // error-ignored: no start time; liveness then uses the launch time, as before
  }
  const str = (v) => (typeof v === 'string' && v ? v : null);
  return {
    pidStarted: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null,
    outputFile: str(payload?.output_file),
    reportFile: str(payload?.report_file),
    ...(str(payload?.machine) ? { machine: payload.machine } : {}),
  };
}

/**
 * CLIENT-EVENTS-1: one output file through a client's events.js (initial, then parse and reduce per line). The exit code
 * of a launched run is not known to the queue, so finish() is not called: the caller reads the state as the stream left
 * it. A line that does not parse, or that the reducer refuses (a late event after a terminal state), is counted and
 * skipped, so a later soft denial is still seen.
 * @param {{ initial: Function, parse: Function, reduce: Function }} events
 * @param {string} text
 * @param {string} attemptId
 * @returns {{ state: object, lines: number, bad: number, firstError: string|null }}
 */
function foldEvents(events, text, attemptId) {
  let state = events.initial(attemptId);
  let lines = 0;
  let bad = 0;
  let firstError = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    lines += 1;
    try {
      state = events.reduce(state, events.parse(line));
    } catch (e) {
      bad += 1;
      firstError ??= String(e?.message ?? e).slice(0, 200);
    }
  }
  return { state, lines, bad, firstError };
}

module.exports = {
  clientSetting,
  autoLaunchOn,
  readyFor,
  launcherCfg,
  launchable,
  ownLauncher,
  fillWait,
  plan,
  markMachine,
  hostEndsRuns,
  markPrepared,
  takePrepared,
  keepTaken,
  IN_COMMANDS,
  commandLines,
  releaseHeld,
  applyLaunchFailed,
  rollsBack,
  setupProblems,
  // CLIENT-EVENTS-1
  outputFileFor,
  withOutputFile,
  launchFacts,
  foldEvents,
};
