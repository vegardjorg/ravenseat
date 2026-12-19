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
//   3. the client is ready for the task's class (readyFor): a read-only client (adapter readOnlyOnly, Codex until
//      CODEX-WRITE-1, Antigravity until build plan B6) only takes class U; a client that does not say what it can do
//      is not ready (unknown readiness never launches a write class);
//   4. there is a launcher: the adapter's own launch(), else clients.<id>.launch (an argv list, only for this client's
//      tasks), else tracks.launch. No adapter has launch() today, so lib/clients/index.js launchThroughClient falls
//      back to trackLauncher.launchTrack and the launch file carries the client.
// A failed launch rolls the task back to waiting and closes the attempt as launch-failed (applyLaunchFailed), as for
// tracks.launch (cli/run.mjs launchDescriptors, HL-0 / C1).
//
// Used by cli/run.mjs launchDescriptors (plan, applyLaunchFailed) and by the fill sites only through fillWait (select.js
// selectNext and its blocked reasons, run.mjs clientWaitLines and refuseOtherClient). select.js clientWait itself stays
// as it is, so cloud routing (logic/cloud.js, cloudAutoSend.js), pick and resume never treat a launchable task as an
// agent task (review fix round 1, M1). The wiring is in the track's WIRE lines. Pure apart from the lazy requires; no
// process is started here.
// Tested in tests/orchestrator/lib/__tests__/clientLaunch.test.ts.
// =============================================================
'use strict';

/** The classes a read-only client may take: investigations and reviews (no file changes, no commits). */
const READ_ONLY_CLASSES = Object.freeze(['U']);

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
 * Is the client ready for a task of this class? A read-only adapter (readOnlyOnly: true) takes READ_ONLY_CLASSES
 * only; any other adapter has no known readiness here and is refused (fail closed).
 * @returns {{ ok: boolean, why: string|null }}
 */
function readyFor(adapter, cls) {
  const id = adapter?.id ?? 'unknown';
  if (!adapter || typeof adapter !== 'object') return { ok: false, why: 'unknown client' };
  if (adapter.readOnlyOnly === true) {
    return READ_ONLY_CLASSES.includes(cls)
      ? { ok: true, why: null }
      : { ok: false, why: `${id} runs read-only here and class ${cls ?? '(none)'} writes (only ${READ_ONLY_CLASSES.join(', ')})` };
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
  return { cfg: { ...(cfg ?? {}), tracks: { ...(cfg?.tracks ?? {}), launch: p.argv, launchRoles: ['track'] } }, error: null };
}

/**
 * Does fill launch this task (or mission descriptor) through its client adapter? See the header for the four steps.
 * `agent` is true for a task the host starts as its own agent (not this module's business).
 * @param {{ client?: string|null, runner?: string|null, class?: string }} o a task or a mission descriptor
 * @param {object} cfg the queue config
 * @param {{ clients?: object, hostId?: string|null }} [deps] the registry (tests inject one) and the host id
 * @returns {{ ok: boolean, why: string|null, agent?: boolean, client?: string, cfg?: object }}
 */
function launchable(o, cfg, { clients = registry(), hostId = null } = {}) {
  let adapter;
  try {
    adapter = clients.clientFor(require('./taskFields.js').clientOf(o));
  } catch {
    return { ok: false, why: 'unknown client' };
  }
  const id = adapter.id;
  if (clients.runsAsAgent(id, hostId)) return { ok: false, agent: true, why: `${id} runs as an agent here` };
  if (!autoLaunchOn(cfg, id)) return { ok: false, why: `clients.${id}.autoLaunch is off` };
  const ready = readyFor(adapter, o?.class);
  if (!ready.ok) return { ok: false, why: ready.why };
  const own = launcherCfg(cfg, id);
  if (own.error) return { ok: false, why: own.error };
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

/**
 * Splits a fill's mission descriptors: `launch` gets each one launched now with the config its launch uses, `agent`
 * the rest, for the same-turn Agent lines. A launchable client task is launched with its own config; with tracks.launch
 * on, every other descriptor is launched as before (the whole-queue launcher); --no-launch launches nothing.
 * @param {object[]} descriptors mission descriptors (lib/logic/missionDescriptor.js)
 * @param {object} cfg the queue config
 * @param {{ noLaunch?: boolean, clients?: object, hostId?: string|null }} [opts]
 * CLIENT-LAUNCH-FIX-2: with --no-launch a client task fill took a slot for (launchable) goes to `held`, never to
 * `agent` (the host cannot run it as its own agent); the caller puts it back to waiting (releaseHeld).
 * @returns {{ launch: { d: object, cfg: object, client: string|null }[], agent: object[], held: object[] }}
 */
function plan(descriptors, cfg, { noLaunch = false, clients, hostId = null } = {}) {
  const list = Array.isArray(descriptors) ? descriptors : [];
  if (noLaunch) {
    const held = [];
    const agent = [];
    for (const d of list) (launchable(d, cfg, { ...(clients ? { clients } : {}), hostId }).ok ? held : agent).push(d);
    return { launch: [], agent, held };
  }
  const all = require('./trackLauncher.js').isEnabled(cfg, 'track');
  const launch = [];
  const agent = [];
  for (const d of list) {
    const c = launchable(d, cfg, { ...(clients ? { clients } : {}), hostId });
    if (c.ok) launch.push({ d, cfg: c.cfg, client: c.client });
    else if (all) launch.push({ d, cfg, client: d?.client ?? null });
    else agent.push(d);
  }
  return { launch, agent, held: [] };
}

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
    log(`NOT LAUNCHED ${d.task_id}: --no-launch, and its client ${d.client ?? '(unknown)'} does not run as an agent here. It waits for the next fill.`);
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
 * @param {{ attemptId?: string|null, now: string, rollback?: boolean }} o
 * @returns {object} the task
 */
function applyLaunchFailed(t, { attemptId = null, now, rollback = true } = {}) {
  t.attempts = require('./logic/attempt.js').markLaunchFailed(t.attempts, { attemptId, now });
  if (rollback && t.status === 'running') {
    t.status = 'waiting';
    delete t.started;
  }
  return t;
}

/**
 * Config problems for doctor: clients.<id>.autoLaunch must be a boolean and clients.<id>.launch an argv list.
 * @param {object} clientsCfg the clients block
 * @returns {string[]}
 */
function setupProblems(clientsCfg) {
  if (clientsCfg == null) return [];
  if (typeof clientsCfg !== 'object' || Array.isArray(clientsCfg)) return ['clients must be an object'];
  const problems = [];
  for (const [id, s] of Object.entries(clientsCfg)) {
    if (s == null) continue;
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

module.exports = {
  READ_ONLY_CLASSES,
  clientSetting,
  autoLaunchOn,
  readyFor,
  launcherCfg,
  launchable,
  fillWait,
  plan,
  releaseHeld,
  applyLaunchFailed,
  setupProblems,
};
