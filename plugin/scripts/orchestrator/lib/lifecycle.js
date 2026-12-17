// =============================================================
// lifecycle.js: the single call point for the queue's lifecycle events (HOOKS-1, owner 17.12 "As recommend": emit is
// the one place a side effect at an event hangs off; user hooks subscribe through it). New side effects go through emit;
// moving the existing ones (notify, ciWatch, tidy) here is a later step.
//
//   emit(event, data)        after.merge, after.push, owner.needed, queue.idle (lib/userHooks.js ASYNC_EVENTS): the
//                            user hooks of the event start detached and the call returns at once; it never throws
//   pushed(sha, branch)      after.push once per sha (the CI watch can start twice for one push)
//   pulse(live, startState)  owner.needed and queue.idle from one pulse's facts (userHooks.pulseDecide)
//
// Cost when no hook is set: one look at config().hooks and nothing else (no file read, no write, no process).
// State: <dataFolder>/hooks-state.json { questions, ownerAt, idle, pushed } (only written when a hook is set).
// The call sites are WIRE lines in cli/merge/afterMerge.mjs, cli/ciWatch.mjs and cli/pulseCheck.mjs (HOOKS-1).
// Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (with an injected config, folder and spawn).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const UH = require('./userHooks.js');

/** The state file, and how many pushed shas it remembers. */
const STATE_FILE = 'hooks-state.json';
const PUSHED_KEEP = 20;

/** The config, root and data folder: injected in tests, else lib/queueConfig.js. */
function env(deps = {}) {
  const K = deps.cfg && deps.root && deps.folder ? null : require('./queueConfig.js');
  const cfg = deps.cfg ?? K.config();
  return { cfg, root: deps.root ?? K.findRoot(), folder: deps.folder ?? K.dataFolder() };
}

/** The hooks set for any of the events, or null when none is (the cheap first look). */
function hooksFor(cfg, events) {
  if (!cfg?.hooks || typeof cfg.hooks !== 'object') return null;
  const { hooks } = UH.readHooks(cfg);
  return events.some((e) => (hooks[e] ?? []).length) ? hooks : null;
}

function readState(folder) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeState(folder, state) {
  try {
    fs.mkdirSync(folder, { recursive: true });
    require('./store/fileBackend.js').writeText(path.join(folder, STATE_FILE), `${JSON.stringify(state)}\n`, { json: true });
  } catch {
    // error-ignored: at worst an event fires once more
  }
}

/**
 * One lifecycle event. Async events start their user hooks detached (userHooks.fireAndForget). Never throws.
 * @param {string} event
 * @param {{ task?: object, push?: object, counts?: object }} [data]
 * @param {{ cfg?: object, root?: string, folder?: string, spawn?: Function }} [deps]
 * @returns {boolean} true when a hook run was started
 */
function emit(event, data = {}, deps = {}) {
  try {
    if (!UH.ASYNC_EVENTS.includes(event)) return false;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    const hooks = hooksFor(pre, [event]);
    if (!hooks) return false;
    const { cfg, root, folder } = env({ ...deps, cfg: pre });
    const payload = UH.buildPayload(event, { projectRoot: root, baseBranch: cfg.baseBranch, ...data });
    return UH.fireAndForget(event, payload, { hooks, folder, root, spawn: deps.spawn ?? null });
  } catch {
    return false; // error-ignored: a hook never stops the merge, the push or the pulse
  }
}

/** after.push, once per sha. Never throws. */
function pushed(sha, branch, deps = {}) {
  try {
    if (typeof sha !== 'string' || !sha) return false;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['after.push'])) return false;
    const { folder } = env({ ...deps, cfg: pre });
    const state = readState(folder);
    const seen = Array.isArray(state.pushed) ? state.pushed : [];
    if (seen.includes(sha)) return false;
    writeState(folder, { ...state, pushed: [...seen, sha].slice(-PUSHED_KEEP) });
    return emit('after.push', { push: { sha, branch } }, { ...deps, cfg: pre });
  } catch {
    return false;
  }
}

/**
 * The pulse's events from its facts: the open owner questions (question ids not resolved), the active tasks (running,
 * review, picked) and the startable count (cli/pulse/collect.mjs startItems state). Never throws.
 * @returns {{ ownerNeeded: boolean, idle: boolean }}
 */
function pulse(live, startState = {}, deps = {}) {
  const none = { ownerNeeded: false, idle: false };
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['owner.needed', 'queue.idle'])) return none;
    const { folder } = env({ ...deps, cfg: pre });
    const resolved = new Set(live?.resolved ?? []);
    const questions = Object.keys(live?.question ?? {}).filter((id) => !resolved.has(id));
    const active = (live?.tasks ?? []).filter((o) => ['running', 'review', 'picked'].includes(o?.status)).length;
    const startable = Number(startState?.startable) || 0;
    const now = deps.now ?? Date.now();
    const d = UH.pulseDecide(readState(folder), { questions, active, startable }, now);
    if (d.changed) writeState(folder, d.state);
    const counts = { waitingOnOwner: questions.length, active, startable };
    if (d.ownerNeeded) emit('owner.needed', { counts }, { ...deps, cfg: pre });
    if (d.idle) emit('queue.idle', { counts }, { ...deps, cfg: pre });
    return { ownerNeeded: d.ownerNeeded, idle: d.idle };
  } catch {
    return none;
  }
}

module.exports = { STATE_FILE, PUSHED_KEEP, emit, pushed, pulse };
