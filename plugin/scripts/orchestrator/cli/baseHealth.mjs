// =============================================================
// cli/baseHealth.mjs: the I/O of the base gate (lib/baseHealth.js): the state file, the check in the main checkout,
// the guard before `ravenseat merge`, the verdict after it (with the base fix task) and the one line for show and the pulse.
//
// Why a module of its own: cli/merge.mjs is the merge flow; the base gate adds a guard before it and a record after it,
// and show/pulse need the line without importing the merge command. The rules (when to check, when to refuse, the
// skip rule, the fix task) are pure functions in lib/baseHealth.js; here is only the git, file and queue I/O.
//
// Used by: cli/merge.mjs (cmdMerge), cli/view.mjs (show), cli/orchestrator.mjs (pulse).
// Tested in: __tests__/queueBaseGate.test.ts (ravenseat merge against temporary repos), lib/__tests__/baseHealth.test.ts.
// =============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import {
  BASE, CONFIG, CLI, die, edit, FOLDER, git, GIT_ROOT, HERE, L, P, readPlans, readQueueForPlan, require, TIME_LOG, withLock,
  writePlans,
} from './context.mjs';

// Loaded on first use (SPD-7): BH is exported (cli/undo.mjs, cli/merge/afterMerge.mjs), so it stays an object whose
// properties read lib/baseHealth.js when first touched, and a command that never asks for base health does not load it.
const BH = new Proxy({}, { get: (_, key) => require('./lib/baseHealth.js')[key] });
const FI = () => require('./lib/queueFindings.js');
const TL = () => require('./lib/timeLogRows.js');
const ER = () => require('./lib/eventRows.js');
const FSRC = () => require('./lib/findingSources.js');
const GE = () => require('./lib/gateEvidence.js');
const GV = () => require('./lib/gateEnv.js');
const GX = () => require('./lib/gitExecSurface.js');
const GB = () => require('./lib/gitSurfaceBaseline.js');
const GQ = () => require('./lib/gateQueue.js');
const TF = () => require('./lib/trackFlaky.js');

/** The base gate commands run the merged tracks' code: the same scrubbed environment as the gates (lib/gateEnv.js). */
const trackCodeSpawn = () => GV().trackCodeSpawn(process.env, { storeFile: GE().storeFile(FOLDER), root: CONFIG.root });
/**
 * JAM-5: the same scrubbed environment plus QUEUE_GATE_BASE = `gateBase` (the newest green base tip, BH.greenBase), so
 * a targeted gate (scripts/test-changed.mjs --gate) diffs from it instead of picking the whole suite. BASE-SLOT: `mark`
 * (the gate queue's child mark, GQ.childMark) while the check holds a slot, so a gates.mjs among the commands never waits
 * for the slot its parent holds. Without either: trackCodeSpawn as before.
 */
function gateBaseSpawn(gateBase, mark = null) {
  if (!gateBase && !mark) return trackCodeSpawn();
  const env = {
    ...GV().trackCodeEnv(process.env, { storeFile: GE().storeFile(FOLDER), root: CONFIG.root }).env,
    ...(gateBase ? { QUEUE_GATE_BASE: gateBase } : {}),
    ...(mark ? { [GQ().PARENT_ENV]: mark } : {}),
  };
  return (command, argsOrOptions, maybeOptions) =>
    Array.isArray(argsOrOptions)
      ? spawnSync(command, argsOrOptions, { ...maybeOptions, env })
      : spawnSync(command, { ...argsOrOptions, env });
}
/**
 * JAM-5: gates.mjs itself (the delta proof) is the orchestrator's own script, not track code: it gets the caller's
 * environment (its data folder and evidence store, as cli/machine.mjs runs it) and scrubs its own commands' environment.
 * BASE-SLOT: plus the child mark while the check holds a slot (gateBaseSpawn).
 */
const ownSpawn = (mark = null) => {
  const env = mark ? { ...process.env, [GQ().PARENT_ENV]: mark } : process.env;
  return (command, argsOrOptions, maybeOptions) =>
    Array.isArray(argsOrOptions)
      ? spawnSync(command, argsOrOptions, { ...maybeOptions, env })
      : spawnSync(command, { ...argsOrOptions, env });
};

/**
 * AUD-B2-1 (audit claim 2): BH.runBaseGate with every `{base}` in the commands filled as gates.mjs fills it (baseCommand ->
 * lib/deltaClass.js fillBase, the same helper): `base` (40 hex) goes in; without one the `<flag> {base}` pair is dropped
 * (the whole suite); a `{base}` outside a flag value is red with fillBase's error, never run (the commands before it still
 * run first). Before, the shell got `--changed {base}` literally and the base went false RED whenever kickstart wrote that
 * form. The result names the configured command (`failed`), as gates.mjs and the evidence do, so afterFailed, the flaky
 * rerun and the report still match it. `opts` is runBaseGate's.
 */
export function runBaseGateFilled(opts, base = null) {
  const fill = require('./lib/deltaClass.js').fillBase;
  const back = new Map();
  const run = [];
  let error = null;
  for (const configured of opts.commands ?? []) {
    const f = fill(configured, base);
    if (f.command == null) {
      error = { command: configured, line: `\`${configured}\`: ${f.error}` };
      break;
    }
    if (!back.has(f.command)) back.set(f.command, configured);
    run.push(f.command);
  }
  const r = run.length ? BH.runBaseGate({ ...opts, commands: run }) : { ok: true, failed: null, exit: 0, timedOut: false, durationSec: 0, tail: [] };
  if (!r.ok) return { ...r, failed: back.get(r.failed) ?? r.failed };
  if (error) return { ...r, ok: false, failed: error.command, exit: 1, timedOut: false, tail: [error.line] };
  return r;
}

// ---- BASE-SLOT: the base check in the machine's gate queue (lib/gateQueue.js) ----
//
// Why (load review 10.12): the base check ran a near-full test pick in the main checkout outside the gate queue, so 2 to
// 3 hidden heavy runs a day went beside receive gates and the one slot. Now its commands run only while it holds BOTH
// the receive lane (cli/merge/receiveChecks.mjs takeReceiveLane: no receive gate beside it, light or heavy) and a slot of
// the machine queue (class base: it shows on the GATE QUEUE line of doctor and pulse-check, waits in line before the
// receive and track runs, and beats). The order is the receive's own (lane first, then a slot inside gates.mjs), so no
// wait cycle can form. Its commands get the child mark, so a nested gates.mjs never waits for this slot (as gates.mjs
// does for its own commands). Every wait ends at gateQueue.maxWaitMin: then no command ran and the check is NOT
// COMPLETED, recorded unverified, never red and never a fix task (FR-73). Fail open as the queue: a queue that cannot be
// used runs the check without it. gateQueue.enabled false (or QUEUE_GATE_QUEUE=off): as before, no wait.
//
// The process is synchronous (spawnSync runs the commands), so it cannot beat on a timer itself: the wait runs in a
// child (GQ.acquireWait with this pid as the holder, so its line, ticket and confirm rules are the queue's own) and a
// second child beats the held slot (GQ.startBeat) until this process gives it back or is gone.

/** The receive lane's folder in the gate queue root (cli/merge/receiveChecks.mjs RECEIVE_LANE). */
const RECEIVE_LANE = 'receive';
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
const GQ_FILE = path.join(HERE, 'lib', 'gateQueue.js');
/** The wait for a slot (child): argv [gateQueue.js, options JSON]; the result goes to options.out, the lines to stdout. */
const ACQUIRE_JS = [
  'const fs = require("fs"); const GQ = require(process.argv[1]); const o = JSON.parse(process.argv[2]);',
  'let slots = () => o.slots;',
  'try { if (o.configFile) slots = GQ.slotsReader(o.configFile, o.slots); } catch { /* the count at the start stays */ }',
  'GQ.acquireWait({ root: o.root, slots, who: o.who, pid: o.pid, deadline: o.deadline, order: o.order,',
  '  onWait: (h, info) => console.log(GQ.waitLine(h, { slots: slots(), ...info, prio: o.order.prio, afterWait: o.afterWait })) })',
  '  .then((r) => fs.writeFileSync(o.out, JSON.stringify(r)), (e) => fs.writeFileSync(o.out, JSON.stringify({ error: String((e && e.message) || e) })));',
].join('\n');
/** The heartbeat (child): argv [gateQueue.js, options JSON]; ends when the slot is lost or the holder process is gone. */
const BEAT_JS = [
  'const GQ = require(process.argv[1]); const o = JSON.parse(process.argv[2]);',
  'const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === "EPERM"; } };',
  'const beat = GQ.startBeat(o.slot, { everyMs: o.everyMs, onLost: () => process.exit(0) });',
  'beat.tick();',
  'setInterval(() => { if (!alive(o.parent)) { beat.stop(); process.exit(0); } }, 2000);',
].join('\n');
const QUEUE_ON = /^(1|on|true|yes)$/i;
const mtimeOf = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** Holds the receive lane (sync, as receive does), or gives up at `deadline`: { slot } | { gaveUp, holders } | { slot: null }. */
function takeLaneSync({ setup, who, deadline, slotsNow }) {
  const root = path.join(setup.root, RECEIVE_LANE);
  const t0 = Date.now();
  let said = -Infinity;
  let holders = [];
  for (;;) {
    const r = GQ().tryAcquire({ root, slots: slotsNow(), who });
    if (r.ok) return { slot: r.slot, waitSec: (Date.now() - t0) / 1000 };
    if (r.failed && !r.holders.length) {
      console.log(`NOTE: the receive lane ${root} cannot be used, so the base check runs without it.`);
      return { slot: null, waitSec: (Date.now() - t0) / 1000 };
    }
    if (r.holders.length) holders = r.holders;
    const now = Date.now();
    if (now >= deadline) return { gaveUp: true, holders, waitSec: (now - t0) / 1000 };
    if (now - said >= 60_000) {
      const held = holders.map((h) => `${h.track ?? '?'} of ${h.project ?? '?'}, pid ${h.pid ?? '?'}`).join('; ') || 'a receive that is starting';
      console.log(`GATE QUEUE: the base check waits for the receive lane (${held}): no base check beside a receive gate.`);
      said = now;
    }
    sleepSync(Math.min(GQ().POLL_MS, deadline - now));
  }
}

/**
 * The slot under `root` whose holder is `pid` and started at or after `sinceMs` (BASE-WAITBOUNDS-1211-RV1): what an
 * acquire child took for this process before it was killed. The holder file is gateQueue.js's holder.json; null when
 * there is none. Never throws.
 * @param {string} root @param {number} slots @param {{ pid?: number, sinceMs?: number }} [o]
 * @returns {{ dir: string, holder: Record<string, unknown> }|null}
 */
export function leftoverSlot(root, slots, { pid = process.pid, sinceMs = 0 } = {}) {
  for (let i = 0; i < slots; i++) {
    const dir = path.join(root, `slot-${i}`);
    try {
      const holder = JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8'));
      const started = Date.parse(holder?.started);
      if (holder?.pid === pid && Number.isFinite(started) && started >= sinceMs) return { dir, holder };
    } catch {
      // error-ignored: no slot (or no readable holder) here
    }
  }
  return null;
}

/**
 * BASE-SLOT: waits for the receive lane and a gate queue slot, and holds both with a heartbeat. Returns
 * { release, mark } (mark: the child mark for the commands, null without a slot), or { notCompleted, release } when a
 * wait ran out (nothing may run). Never throws: a part that fails opens (the check runs without it).
 */
export function takeGateSlot(cause = null) {
  const none = { release: () => {}, mark: null };
  let setup;
  try {
    setup = GQ().setupFrom(CONFIG);
  } catch {
    return none;
  }
  if (!setup.enabled) return none;
  // Inside a gate run already (a base check started by a gate command): never wait for an ancestor's slot.
  if (GQ().parentMark(process.env) && !QUEUE_ON.test(String(process.env.QUEUE_GATE_QUEUE ?? '').trim())) {
    console.log('NESTED: the base check runs inside a gate run, so it does not wait for the gate queue.');
    return none;
  }
  const t0 = Date.now();
  const waitMin = setup.maxWaitMin > 0 ? setup.maxWaitMin : GQ().DEFAULTS.maxWaitMin;
  const deadline = t0 + waitMin * 60_000;
  let configFile = null;
  let slotsNow = () => setup.slots;
  try {
    configFile = require('./lib/queueConfig.js').configFile();
    slotsNow = GQ().slotsReader(configFile, setup.slots);
  } catch {
    // error-ignored: no config file to read again; the count at the start stays
  }
  const who = {
    project: CONFIG.projectName ?? path.basename(GIT_ROOT),
    kind: 'base',
    track: cause?.task ? `base check after ${cause.task}` : 'base check',
  };
  let lane = null;
  let slot = null;
  let beater = null;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      beater?.kill();
    } catch {
      /* gone already */
    }
    if (slot) GQ().release(slot);
    if (lane) GQ().release(lane);
  };
  process.on('exit', release);
  const giveUp = (holders, what) => {
    release();
    const line = GQ().giveUpLine({ what, holders, waitSec: (Date.now() - t0) / 1000, because: `the wait reached gateQueue.maxWaitMin (${waitMin} min)` });
    console.log(line);
    return { notCompleted: line, release, mark: null };
  };
  // 1. The receive lane: no receive gate runs beside the base check, light or heavy.
  const l = takeLaneSync({ setup, who, deadline, slotsNow });
  if (l.gaveUp) return giveUp(l.holders, 'the receive lane');
  lane = l.slot;
  // 2. A slot of the machine queue, in line as a base run, waited for in a child (acquireWait) with this pid as holder.
  const out = path.join(os.tmpdir(), `ravenseat-base-slot-${process.pid}-${t0}.json`);
  let got = null;
  try {
    const options = {
      root: setup.root,
      slots: setup.slots,
      configFile,
      who: { ...who, ...GQ().beatFields({ ...setup, stuckMin: 0 }) },
      pid: process.pid,
      deadline,
      order: { cls: 'base', agingMs: setup.agingMin * 60_000, prio: setup.priority },
      afterWait: GQ().budgetAfterWait(setup),
      out,
    };
    // The child gives up at `deadline` itself; the timeout is the outer cap (deadline plus a grace minute), so a hung child
    // cannot hold the base check forever. Killed: no out file, so the check runs without a slot (fail open, as above),
    // unless the child took a slot first: that one is adopted below.
    const timeout = Math.max(0, deadline - Date.now()) + 60_000;
    spawnSync(process.execPath, ['-e', ACQUIRE_JS, GQ_FILE, JSON.stringify(options)], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, timeout });
    got = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {
    got = null;
  } finally {
    fs.rmSync(out, { force: true });
  }
  if (!got) {
    // BASE-WAITBOUNDS-1211-RV1: a child killed after it took a slot but before it wrote the out file left a slot held
    // under this pid, which the pid rule keeps until this process ends. Adopt it: held now, and released by release().
    let count = setup.slots;
    try {
      count = Math.max(count, slotsNow());
    } catch {
      // error-ignored: the count at the start stays
    }
    const mine = leftoverSlot(setup.root, count, { sinceMs: t0 });
    if (mine) got = { slot: mine, waitSec: (Date.now() - t0) / 1000 };
  }
  if (got?.gaveUp) return giveUp(got.holders ?? [], 'a gate queue slot');
  if (!got?.slot) {
    console.log(`GATE QUEUE: ${setup.root} cannot be used${got?.error ? ` (${got.error})` : ''}, so the base check runs without a slot.`);
    return { release, mark: null };
  }
  slot = got.slot;
  if (got.waitSec >= 1) console.log(`GATE QUEUE: the base check has a slot after ${Math.round(got.waitSec)} s; its commands start now.`);
  // 3. The heartbeat, in a child (this process blocks in spawnSync while the commands run). Its first beat is awaited
  // briefly, so a holder that declared a heartbeat has one; when it does not come, the slot is still held (fail open).
  const holderFile = path.join(slot.dir, 'holder.json');
  if (setup.staleMin > 0) {
    const before = mtimeOf(holderFile);
    try {
      beater = spawn(process.execPath, ['-e', BEAT_JS, GQ_FILE, JSON.stringify({ slot, parent: process.pid })], { stdio: 'ignore', windowsHide: true });
      beater.on('error', () => {});
      beater.unref();
      const until = Date.now() + 5000;
      while (Date.now() < until && mtimeOf(holderFile) === before) sleepSync(50);
    } catch {
      console.log('NOTE: the heartbeat of the base check slot could not start; the slot is held under the pid rule.');
    }
  }
  return { release, mark: GQ().childMark(process.env) };
}

/**
 * BASE-SLOT: a gate command that ended NOT COMPLETED (gates.mjs exit 3: its own wait ran out, or it lost its hold), not
 * red. Never when a failed test shows in its output (a run that lost its hold after a test failed stays red), as
 * receiveChecks waitGaveUp.
 */
const notCompletedLine = (run) => {
  if (!run || run.ok || run.exit !== 3 || run.timedOut) return null;
  const tail = run.tail ?? [];
  if (BH.failedTestSeen(tail)) return null;
  return tail.find((l) => /^\s*NOT COMPLETED:/.test(String(l))) ?? null;
};
/** The delta proof as one shell command, in the main checkout, with the base gate's time budget. */
const deltaCommand = () =>
  `"${process.execPath}" "${path.join(HERE, 'gates.mjs')}" --delta --cwd "${GIT_ROOT}" --timeout-sec ${BASE_SETUP.timeoutSec}`;

/**
 * git in the main checkout: stdout, or null on a non-zero exit (for lib/deltaClass.js and lib/gateEvidence.js).
 * EX-S10 (JAM-5 review): the shared helper of lib/gitExecSurface.js, not a third copy.
 */
const gitOut = (args) => require('./lib/gitExecSurface.js').gitOut(GIT_ROOT, args);

/**
 * JAM-5: how the check on `tip` runs (BH.checkPlan): the newest green ancestor in the history as QUEUE_GATE_BASE, and
 * the delta proof when only tests and docs changed since it, the base gate commands are the quick gates (the delta proof
 * runs those) and gates.mjs --delta would accept the tip (lib/gateEvidence.js deltaPlan: a full run on an ancestor).
 */
export function checkPlanNow(tip) {
  const isAncestor = (a, b) => spawnSync('git', ['-C', GIT_ROOT, 'merge-base', '--is-ancestor', a, b]).status === 0;
  const green = BH.greenBase(readHealth(), tip, isAncestor);
  if (!green) return mergeParentPlan(tip) ?? BH.checkPlan({ green: null, tip, branch: BASE });
  const DCL = require('./lib/deltaClass.js');
  let cls = null;
  try {
    cls = DCL.readDelta({ git: gitOut, base: green.tip, tip });
  } catch {
    cls = null; // never fatal: the targeted run
  }
  let delta = null;
  if (cls?.kind === 'delta') {
    if (!BASE_SETUP.sameAsQuick) delta = { ok: false, why: 'the base gate commands are not the quick gates the delta proof runs' };
    else if (!GE().deltaProofOn(CONFIG)) delta = { ok: false, why: 'gates.deltaProof is off' };
    else {
      try {
        const plan = GE().deltaPlan(GE().readStore(GE().storeFile(FOLDER)).entries, { sha: tip, cfg: CONFIG, git: gitOut });
        delta = plan.ok ? { ok: true } : { ok: false, why: plan.why };
      } catch {
        delta = { ok: false, why: 'the gate evidence store cannot be read' };
      }
    }
  }
  return BH.checkPlan({ green, tip, branch: BASE, cls, delta });
}
/** The newest base health record for `sha` (the current one first, then the history, newest last) is green. */
function parentGreen(state, sha) {
  if (state?.current?.tip === sha) return state.current.status === 'green';
  const history = Array.isArray(state?.history) ? state.history : [];
  const last = history.filter((e) => e && e.tip === sha).at(-1);
  return last?.status === 'green';
}
/**
 * BASE-SLOT (measured 10.12: six base checks on main ran the whole suite, "no gate base (QUEUE_GATE_BASE)"): with no
 * green tip in the history, a merge commit is checked against its first parent (the base before the merge), as receive
 * checks a track against the base, so a targeted gate runs the reach of the merge, not the whole suite. What counts as
 * green or red does not change; only the pick of a targeted command does. Null for a commit that is not a merge, and
 * when the first parent has no green verdict (review fix round 2: a targeted run against an unverified or red parent
 * would record green for a base it never proved; then the full run as before).
 */
function mergeParentPlan(tip) {
  const second = gitOut(['rev-parse', '--verify', '-q', `${tip}^2`]);
  const parent = second ? gitOut(['rev-parse', '--verify', '-q', `${tip}^1`])?.trim() : null;
  if (!parent) return null;
  if (!parentGreen(readHealth(), parent)) return null;
  return {
    mode: 'merge-parent',
    base: parent,
    line:
      `BASE GATE base: the first parent ${short(parent)} of the merge commit ${short(tip)} (no green tip in the base ` +
      `health history is an ancestor), so the commands get QUEUE_GATE_BASE=${short(parent)} and run the reach of the merge.`,
  };
}

/** The process guard for the base gate's commands (lib/processGuard.js): registered, lower priority, no track. */
const PROCESS_GUARD = { cfg: CONFIG, folder: FOLDER, kind: 'base', track: null };
/**
 * The database guard for the base gate (lib/dbGuard.js, opt-in: dbGuard.localOnly): a function that gives the refusal
 * line for a probe gate command whose database is not local, or null when the guard is off.
 */
function dbGuard() {
  if (CONFIG.dbGuard?.localOnly !== true) return null;
  const DG = require('./lib/dbGuard.js');
  let scripts = {};
  try {
    scripts = JSON.parse(fs.readFileSync(path.join(GIT_ROOT, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    scripts = {};
  }
  return (command) => DG.refusal(command, { env: process.env, scripts, cli: CLI });
}

/** The resolved setup (config().baseGate with the defaults; off without commands or with enabled: false). */
// Resolved on first use too (example-RV20): computed at import it went through BH and loaded lib/baseHealth.js with every
// importer, so the lazy BH saved nothing. A read-only view of the setup, worked out once when a field is first read.
let setup = null;
const resolvedSetup = () => (setup ??= Object.freeze(BH.baseGateSetup(CONFIG)));
export const BASE_SETUP = new Proxy(
  {},
  {
    get: (_, key) => resolvedSetup()[key],
    has: (_, key) => key in resolvedSetup(),
    ownKeys: () => Reflect.ownKeys(resolvedSetup()),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Reflect.getOwnPropertyDescriptor(resolvedSetup(), key);
      return d && { ...d, configurable: true };
    },
    set: () => false,
    deleteProperty: () => false,
    defineProperty: () => false,
  },
);
/** The state file: the verdict per base tip (lib/baseHealth.js, "The state file"). */
export const HEALTH_FILE = path.join(FOLDER, 'base-health.json');

const short = (sha) => String(sha ?? '').slice(0, 12);

/** The base branch's tip (the ref, not HEAD: the main checkout may be elsewhere), or null. */
export function baseTip() {
  return git(['rev-parse', '--verify', '-q', `refs/heads/${BASE}`]);
}

/** The recorded state (an empty one when the file is missing or broken). */
export function readHealth() {
  return BH.readState(HEALTH_FILE);
}

/** The health line only when the base is red (for `ravenseat decide`); null otherwise. Never throws. */
export function baseRedLine() {
  if (!BASE_SETUP.enabled) return null;
  try {
    const state = readHealth();
    const tip = baseTip();
    return BH.verdict(state, tip) === 'red' ? BH.healthLine({ state, tip, setup: BASE_SETUP, branch: BASE, ravenseat: CLI }) : null;
  } catch {
    return null;
  }
}

/** The one line for show and the pulse; null when the feature is off. Never throws (a status line must not stop show). */
export function baseHealthLine() {
  if (!BASE_SETUP.enabled) return null;
  try {
    return BH.healthLine({ state: BH.withFullGate(readHealth(), { folder: FOLDER, cfg: CONFIG }), tip: baseTip(), setup: BASE_SETUP, branch: BASE, ravenseat: CLI });
  } catch {
    return null;
  }
}

/** The tip the held-push line was last said for (IN-20 FL-4): the line comes once per new tip, not every round. */
const HELD_FILE = path.join(FOLDER, 'held-line.json');

/**
 * The held batch and its line ({ line, batch }), every time it is asked (no once-per-tip rule), or null: nothing held,
 * mode threshold, push.heldLine false or no remote branch. Used by heldPushLine and by `ravenseat since` (FL-3, the
 * "Before release" group). Throws on a git error; the callers catch.
 */
export function heldBatch() {
  const PB = require('./lib/pushBatch.js');
  if (!PB.heldLine({ commits: 1, base: BASE, cfg: CONFIG })) return null; // off: no git call at all
  const batch = PB.readBatch(git, { from: `${CONFIG.remote}/${BASE}`, to: BASE, prefix: CONFIG.branchPrefix });
  const line = batch ? PB.heldLine({ commits: batch.commits, base: BASE, cfg: CONFIG }) : null;
  return line ? { line, batch } : null;
}

/**
 * The held-push line for the merge and the pulse (pushBatch.heldLine), counted the way push-check counts
 * (pushBatch.readBatch on <remote>/<base>..<base>), or null: nothing held, mode threshold, push.heldLine false, no
 * remote branch yet, or already said for this tip. Never throws.
 */
export function heldPushLine() {
  try {
    const held = heldBatch();
    if (!held) return null;
    const { line, batch } = held;
    let said = null;
    try {
      said = JSON.parse(fs.readFileSync(HELD_FILE, 'utf8'))?.tip ?? null;
    } catch {
      /* never said */
    }
    if (said === batch.tip) return null;
    // Atomic (U2, audit P0-5.5): a torn file read as "never said" and gave the line again.
    require('./lib/store/fileBackend.js').writeText(HELD_FILE, JSON.stringify({ tip: batch.tip, at: new Date().toISOString() }));
    return line;
  } catch {
    return null;
  }
}

/**
 * The tracked changes in the main checkout (`git status` without untracked files), as text. A git status that fails
 * reads as changed (fails closed): the callers warn or stop instead of taking an unread checkout for a clean one.
 */
function trackedChanges() {
  const r = spawnSync('git', ['-C', GIT_ROOT, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return `(git status failed: ${r.error?.code ?? `exit ${r.status}`})`;
  return (r.stdout ?? '').trim();
}

/**
 * Runs the base gate commands in the main checkout now and writes the report (the tail only) to
 * `<folder>/base-health-<sha>.md`. Warns when the checkout had or got tracked changes: the commands then saw files that
 * are not on the tip, and the checkout is left as it is (the queue never cleans up someone's changes). A change to the
 * git hooks or the executing config during the check, or a difference from the accepted baseline, makes it red with
 * `run.tampered` naming it (lib/gitSurfaceBaseline.js): the caller stops for the owner and records no verdict.
 * @returns {{ run: object, file: string }}
 */
export function runCheckNow({ tip, folder, cause = null }) {
  const watch = GB().watch(FOLDER, GIT_ROOT);
  const before = trackedChanges();
  if (before)
    console.log(`WARNING: the main checkout ${GIT_ROOT} has uncommitted changes; the base gate also sees them (they are not on ${BASE}).`);
  console.log(
    `BASE GATE on ${BASE} at ${short(tip)} in ${GIT_ROOT}: ${BASE_SETUP.commands.join(' ; ')}  ` +
      `(time budget ${BASE_SETUP.timeoutSec} s)`,
  );
  // JAM-5: diff from the newest green base tip (and the delta proof for a tests-and-docs-only change), said in one line.
  const plan = checkPlanNow(tip);
  console.log(plan.line);
  // BASE-SLOT: the commands run only in the receive lane and a gate queue slot (takeGateSlot); a wait that ran out is NOT
  // COMPLETED: nothing ran, unverified, never a fix task (FR-73).
  const t0 = Date.now();
  const slotHold = takeGateSlot(cause);
  let run = null;
  try {
    if (slotHold.notCompleted)
      run = {
        ok: false, failed: null, exit: null, timedOut: false, durationSec: Math.round((Date.now() - t0) / 100) / 10,
        tail: [slotHold.notCompleted], unverified: true, notCompleted: slotHold.notCompleted,
      };
    else run = runInSlot({ tip, plan, cause, mark: slotHold.mark });
  } finally {
    slotHold.release();
  }
  const tamperReason = watch.finish();
  if (tamperReason) {
    console.log(`TAMPERED: ${tamperReason}. ${GX().INSPECT}.`);
    run = {
      ...run,
      ok: false,
      unverified: false,
      tampered: tamperReason,
      failed: run.failed ?? 'git hooks or config changed',
      tail: [...run.tail, `${tamperReason}. ${GX().INSPECT}`],
    };
  }
  const after = trackedChanges();
  if (after !== before)
    console.log(
      `WARNING: the base gate changed tracked files in the main checkout (${GIT_ROOT}); they are left as they are. ` +
        'See git status there; a gate should not write tracked files.',
    );
  console.log(
    run.notCompleted
      ? `Base gate NOT COMPLETED (${run.durationSec} s): its wait ran out, so it is neither green nor red: unverified, no fix task.`
      : run.unverified
      ? `Base gate stopped by the time budget (${BASE_SETUP.timeoutSec} s, ${run.durationSec} s) with no failed test: unverified, not red.`
      : run.repeatedTimeout
        ? `Base gate RED: \`${run.repeatedTimeout}\` stopped at the time budget (${BASE_SETUP.timeoutSec} s) again; the ` +
          `verdict before was already unverified on it, so a second stop is red (${run.durationSec} s).`
        : `Base gate ${run.ok ? 'GREEN' : 'RED'} (${run.timedOut ? 'time budget' : `exit ${run.exit ?? '?'}`}, ${run.durationSec} s).`,
  );
  const file = writeReport({ folder, tip, run, cause });
  return { run, file };
}

/** The check's commands (or the delta proof) while the slot is held: the run, with the time-out and flaky rules. */
function runInSlot({ tip, plan, cause, mark }) {
  const spawn = gateBaseSpawn(plan.base, mark);
  let run = null;
  if (plan.mode === 'delta') {
    const proof = BH.runBaseGate({
      commands: [deltaCommand()],
      cwd: GIT_ROOT,
      timeoutSec: BASE_SETUP.timeoutSec,
      tailLines: BASE_SETUP.tailLines,
      spawn: ownSpawn(mark),
      processGuard: PROCESS_GUARD,
    });
    if (proof.ok) {
      console.log(`Delta proof GREEN on ${short(tip)} (${proof.durationSec} s).`);
      run = { ...proof, gateBase: plan.base, gateMode: 'delta' };
    } else
      console.log(
        `Delta proof not green (${proof.timedOut ? 'time budget' : `exit ${proof.exit ?? '?'}`}, ${proof.durationSec} s): ` +
          `running the base gate commands against ${short(plan.base)} instead.`,
      );
  }
  if (!run)
    run = {
      ...runBaseGateFilled(
        {
          commands: BASE_SETUP.commands,
          cwd: GIT_ROOT,
          timeoutSec: BASE_SETUP.timeoutSec,
          tailLines: BASE_SETUP.tailLines,
          spawn,
          guard: dbGuard(),
          processGuard: PROCESS_GUARD,
        },
        plan.base,
      ),
      ...(plan.base ? { gateBase: plan.base, gateMode: plan.mode === 'merge-parent' ? 'merge-parent' : 'targeted' } : {}),
    };
  // FR-73: a gate command that ended NOT COMPLETED (gates.mjs exit 3: its own wait for a slot or the evidence lock ran
  // out) ran no gate: unverified, never red, never rerun and never a fix task.
  const nc = notCompletedLine(run);
  if (nc) return { ...run, unverified: true, notCompleted: nc };
  // JAM-1: stopped only by the time budget (no failed test in the tail): unverified, and never rerun (as gates.mjs never
  // reruns a time-out: a second full budget usually stops again, and the check would hold the merge twice as long).
  // M1: never twice in a row. When the base verdict before is already unverified on the same command by another merge,
  // this second stop is red (repeatedOnBase), so "unverified" is no lasting way past the base gate; still not rerun.
  if (BH.runTimeoutOnly(run)) {
    const again = repeatedOnBase([run.failed], readHealth().current, cause?.task ?? null);
    run = again ? { ...run, repeatedTimeout: again } : { ...run, unverified: true, timedOutGates: [run.failed] };
  }
  // The flaky check: the red command (and the ones after it, which never ran) once more on the same sha; a declared
  // vitest run (or wrapper, QUICK-FAIL-2) only for its red files (fileRerun).
  if (!run.ok && !run.unverified && !run.repeatedTimeout) {
    const rest = BH.afterFailed(BASE_SETUP.commands, run.failed);
    const files = fileRerun({ tip, command: run.failed, tail: run.tail });
    const commands = files ? [files, ...rest.slice(1)] : rest;
    const again = rerunFailed({ tip, commands, spawn, base: plan.base });
    if (again) {
      // The rerun of the red files stands for the red command: the verdict names the configured command.
      const rerun = files && again.failed === files ? { ...again, failed: run.failed } : again;
      const used = { gateBase: run.gateBase, gateMode: run.gateMode };
      run = { ...BH.flakyResult({ first: run, rerun, firstFailed: [run.failed] }), ...(used.gateBase ? used : {}) };
      flakyLines({ tip, run, causeId: cause?.task ?? null, source: 'base gate' });
    }
  }
  return run;
}

/**
 * The flaky rerun of only the red files of `command` (QUICK-FAIL-2 trackFlaky.fileRerunCommand: a plain vitest run, or a
 * wrapper whose committed script declares its file flag), or null: gates.flakyRerunFiles off, the output does not
 * account for every failure (deltaClass.failingTestFiles), more red files than gates.flakyRerunMaxFiles, or no file
 * rerun form. Null keeps the rerun of the whole command, as before.
 */
function fileRerun({ tip, command, tail }) {
  try {
    const setup = TF().fileSetup(CONFIG);
    if (!setup.enabled || !command) return null;
    const files = require('./lib/deltaClass.js').failingTestFiles((tail ?? []).join('\n'));
    if (!Array.isArray(files) || !files.length || files.length > setup.maxFiles) return null;
    let scripts = null;
    try {
      scripts = JSON.parse(gitOut(['show', `${tip}:package.json`]) ?? 'null')?.scripts ?? null;
    } catch {
      scripts = null;
    }
    return TF().fileRerunCommand(command, files, scripts, (rel) => gitOut(['show', `${tip}:${rel}`]));
  } catch {
    return null; // never fatal: the whole command is rerun
  }
}

/**
 * The flaky check's rerun: `commands` once more in the main checkout, only when baseGate.flakyRerun is on and the
 * checkout is still on exactly `tip` (a rerun on another commit would prove nothing). null when it does not run.
 */
function rerunFailed({ tip, commands, spawn = null, base = null }) {
  if (!BASE_SETUP.flakyRerun || !commands.length) return null;
  if (git(['rev-parse', 'HEAD']) !== tip) return null;
  console.log(`Base gate red: running the failed command(s) once more on the same sha (${short(tip)}): ${commands.join(' ; ')}`);
  return runBaseGateFilled(
    { commands, cwd: GIT_ROOT, timeoutSec: BASE_SETUP.timeoutSec, tailLines: BASE_SETUP.tailLines, spawn: spawn ?? gateBaseSpawn(base), guard: dbGuard(), processGuard: PROCESS_GUARD },
    base,
  );
}

/**
 * AUD-B2-1 (audit claim 12c): the gate base of the flaky recheck after a merge, the one the base check on `tip` would use
 * (checkPlanNow: the newest green ancestor, else the merge commit's green first parent), so a targeted command reruns the
 * reach of the change, not the whole suite. Null (the whole suite, as before) when there is none or the plan cannot be read.
 */
export function recheckBase(tip, plan = checkPlanNow) {
  try {
    const b = plan(tip)?.base;
    return typeof b === 'string' && b ? b : null;
  } catch {
    return null; // never fatal: the rerun without a base runs the whole command
  }
}

/**
 * The gate base of the flaky recheck: the recorded red run's own (`entry`), so the rerun tests the same change and its
 * green covers that red (PUSH-HOLDS-CUT-2). None when it had none: it ran everything, and a rerun with a base would leave
 * the red run open for push-check (gateEvidence.js reaches). recheckBase only without a recorded run.
 */
export function rerunBase(entry, tip, plan = checkPlanNow) {
  return entry ? (entry.base ?? null) : recheckBase(tip, plan);
}

/** The lines after a flaky check, and on green the finding and the flakyGate row (fileFlaky). */
function flakyLines({ tip, run, causeId, source }) {
  if (!run.ok) {
    console.log(`Base gate red again on a rerun of \`${run.failed ?? '?'}\` on the same sha (${short(tip)}): not flaky, the base is frozen.`);
    return;
  }
  const finding = fileFlaky({ commands: run.flaky, tip, causeId, source });
  for (const c of run.flaky)
    console.log(
      `FLAKY: \`${c}\` was red, then green on a rerun on the same sha (${short(tip)}); the base is not frozen.` +
        (finding ? ` Finding ${finding} (${CLI} finding list).` : ''),
    );
}

/**
 * Records a flaky command: one `flakyGate` row in the time log (measurement; ravenseat cost Flow counts them) and a finding
 * in the plan register per command (deduplicated on the title, so a command that is flaky again counts on the same
 * entry). The project: the merged task's, else the only registered one; without one only the row is written.
 * Also the track gate's (cli/merge.mjs receiveGates, lib/trackFlaky.js): `row: false` there, since gates.mjs wrote the
 * row itself, and `detail` says where it happened. Never throws (a flaky record must not stop the merge flow).
 * @returns {string|null} the finding id (the first command's), or null
 */
export function fileFlaky({ commands, tip, causeId = null, source, row = true, detail = null }) {
  if (row) {
    let flakyRow = null;
    try {
      flakyRow = ER().flakyGateRow({ tip, commands, source, task: causeId });
      TL().appendRows(TIME_LOG, flakyRow);
    } catch {
      // error-ignored: measurement only
    }
    // The finding log (lib/findingSources.js), next to the row: with `row: false` gates.mjs wrote both itself.
    if (flakyRow) FSRC().record(() => FSRC().fromTimeRow(flakyRow));
  }
  try {
    return withLock(() => {
      const queue = readQueueForPlan();
      const projects = queue.projects ?? {};
      const task = causeId ? (queue.tasks ?? []).find((t) => t.id === causeId) : null;
      const own = task ? L.projectFor(task, projects) : null;
      const names = Object.keys(projects);
      const project = own && Object.hasOwn(projects, own) ? own : names.length === 1 ? names[0] : null;
      if (!project) {
        console.log(`NOTE: no registered project to file the flaky finding under (${CLI} project <pid>); the time log has the row.`);
        return null;
      }
      const reg = readPlans();
      const before = JSON.parse(JSON.stringify({ entries: reg.entries, archive: reg.archive, documents: reg.documents }));
      let first = null;
      for (const c of commands) {
        const r = FI().recordFinding(
          reg,
          {
            title: `Flaky gate command: ${c}`.slice(0, 200),
            detail:
              detail ??
              `Red, then green on a rerun on the same commit ${tip} (${source}, ${BASE}). Not frozen. ` +
                'Make the command deterministic or take it out of the gate.',
            task: null,
            files: [],
            project,
          },
          { projects, question: queue.question ?? {}, tasks: queue.tasks ?? [] },
        );
        if (!r.error?.length) first ??= r.entry?.id ?? r.duplicate ?? null;
      }
      const entry = P.logChange(reg, { by: source, action: 'finding', changes: P.planDiff(before, reg) });
      if (entry) writePlans(reg);
      return first;
    });
  } catch {
    return null; // error-ignored: the row above is the measurement; the finding is a convenience
  }
}

/**
 * The flaky check for the merge step's red quick gates (cli/merge.mjs): the failed commands from the gate evidence the
 * run recorded for `tip` (gates.mjs --evidence; all the quick gates when none is found) once more on the same sha.
 * Green: the lines and the record, and the green run for the verdict ({ run }). Red again or off: null (the caller
 * freezes as before). A tampered run is never flaky: its commands may all be green, and a rerun would turn the red that
 * says so into green. The rerun itself changing the git hooks or config: { tampered: reason } (the caller stops for the owner).
 */
export function flakyRecheck({ tip, causeId = null }) {
  if (!BASE_SETUP.enabled || !BASE_SETUP.flakyRerun || !tip) return null;
  const quick = (CONFIG.gates?.quick ?? []).filter((g) => typeof g === 'string' && g.trim());
  const entry = gateRowsNow().filter((e) => e?.sha === tip && e.kind === 'quick').at(-1);
  if (entry?.tampered) return null;
  const failed = entry?.failed?.length ? entry.failed : quick;
  const watch = GB().watch(FOLDER, GIT_ROOT);
  // BASE-SLOT: the rerun in a gate queue slot too; a wait that ran out reruns nothing (null: as a rerun that is off).
  const slotHold = takeGateSlot({ task: causeId });
  let again = null;
  let base = null;
  try {
    if (!slotHold.notCompleted) {
      base = rerunBase(entry, tip);
      again = rerunFailed({ tip, commands: failed, spawn: gateBaseSpawn(base, slotHold.mark ?? null), base });
    }
  } finally {
    slotHold.release();
  }
  if (!again) return null;
  const tamperReason = watch.finish();
  if (tamperReason) {
    console.log(`TAMPERED: ${tamperReason}. ${GX().INSPECT}.`);
    return { tampered: tamperReason };
  }
  const run = { ...BH.flakyResult({ first: { durationSec: null }, rerun: again, firstFailed: failed }), ...(base ? { gateBase: base } : {}) };
  flakyLines({ tip, run, causeId, source: 'quick gates after a merge' });
  return run.ok ? { run } : null;
}

/** Writes the report for a check and returns its path. */
export function writeReport({ folder, tip, run, cause = null }) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `base-health-${short(tip)}.md`);
  fs.writeFileSync(
    file,
    BH.baseReport({ branch: BASE, tip, run, commands: BASE_SETUP.commands, cause, cwd: GIT_ROOT }),
  );
  return file;
}

/**
 * M1 (JAM-1): the command of a base stop at the budget that repeats an unverified verdict another merge left
 * (`previous.unverified_by`, not `causeId`), or null. The check before a merge (no cause) leaves no unverified_by, so a
 * stop there and the same merge's own check after it count once; the next merge that stops again is red.
 */
function repeatedOnBase(commands, previous, causeId) {
  if (!previous?.unverified_by || previous.unverified_by === causeId) return null;
  return BH.repeatedTimeout({ commands, previous });
}

/**
 * Records the verdict for `tip`. Green: the current record, the red state is cleared. Red: the base fix task is added,
 * or the open one is reused (the task that is being merged is never reused: it is set done right after), and the record
 * names the merge that made it red. When the base was already red before this merge (`wasRed`: a forced merge or the
 * fix task itself), the record keeps the merge that first made it red.
 * `fixTask`: a fix task the caller already added (the CI watch, CI-<sha7>) is the record's fix task and no base fix
 * task is added. A green `run` with `flaky` (the flaky check) records `flaky` and a note.
 * Green also settles the open fix task (settleFixTask): `openFix` is the line to show when it could not be closed.
 * `unverified` (JAM-1, with ok false): the run was stopped only by its time budget (lib/baseHealth.js timeoutOnly,
 * runTimeoutOnly). Recorded as status "unverified" with timed_out: no fix task, nothing frozen, the fix task of an
 * earlier red left as it is. Except on a base already known red that this merge does not fix (`wasRed` and the merge is
 * not its fix task: a forced merge): a run that proves nothing keeps it red, as before. And never twice in a row (M1):
 * when the verdict before (state.current) is unverified on one of the same stopped commands (`run.timedOutGates`, else
 * `run.failed`) after another merge, this one is red with a fix task (repeatedOnBase). The entry records the stopped
 * commands as `timed_out_gates` and the merge as `unverified_by`, so the next run can compare.
 * @returns {{ entry: object, previous: object|null, fix: { id: string, reused: boolean } | null, openFix: string|null }}
 */
export function recordVerdict({
  tip, ok, run = null, file = null, causeId = null, wasRed = null, skipped = null, note = null, fixTask = null, unverified = false,
}) {
  const state = readHealth();
  const previous = state.current;
  const at = new Date().toISOString();
  // JAM-5: the green tip the check diffed from and how (targeted or delta), when it had one.
  const from = run?.gateBase ? { gate_base: run.gateBase, gate_mode: run.gateMode ?? 'targeted' } : {};
  // BASE-SLOT (FR-73): a check that never completed (its wait for the gate queue ran out) stopped at no command.
  const notCompleted = !ok && !!run?.notCompleted;
  const stopped = notCompleted ? [] : Array.isArray(run?.timedOutGates) && run.timedOutGates.length ? run.timedOutGates : run?.failed ? [run.failed] : [];
  const repeated = !ok && unverified && !notCompleted ? repeatedOnBase(stopped, previous, causeId) : null;
  if (repeated) {
    note = `stopped at the time budget on \`${repeated}\` again; the verdict before was already unverified on it, so red`;
    console.log(`The base check stopped at the time budget on \`${repeated}\` twice in a row: red, not unverified.`);
  }
  // FR-73: on a base already red that this merge does not fix, a check that did not complete proves nothing either way:
  // the red record stays as it was (its cause and fix task), and no fix task is added or touched. Not when that fix task
  // is already done (U2, audit P0-4.3): kept, the red would point at a task nobody can merge, so the red path below adds one.
  if (notCompleted && !fixTask && wasRed && wasRed.fix_task !== causeId && !['done', 'cancelled'].includes(staleFixOf(wasRed))) {
    const entry = {
      tip, branch: BASE, status: 'red', at, commands: BASE_SETUP.commands,
      ...(wasRed.made_red_by ? { made_red_by: wasRed.made_red_by } : {}),
      ...(wasRed.fix_task ? { fix_task: wasRed.fix_task } : {}),
      ...(file ? { tail_file: file } : {}),
      note: note ?? 'not completed (the wait for the gate queue ran out): still red as before',
    };
    BH.writeState(HEALTH_FILE, BH.record(state, entry));
    logBaseGate({ entry, run });
    return { entry, previous, fix: wasRed.fix_task ? { id: wasRed.fix_task, reused: true } : null, openFix: null };
  }
  // Audit P0-8 (11.12): the red base's own fix task merged, but its check stopped at the time budget or never completed.
  // That proves nothing, so the base stays red (with its cause and fix task) instead of turning unverified, which let
  // merges through on a base that may still be broken. Only a complete green run turns it green.
  if (!ok && (unverified || notCompleted) && !fixTask && wasRed && wasRed.fix_task && wasRed.fix_task === causeId) {
    const entry = {
      tip, branch: BASE, status: 'red', at, commands: BASE_SETUP.commands,
      ...(wasRed.made_red_by ? { made_red_by: wasRed.made_red_by } : {}),
      fix_task: wasRed.fix_task,
      ...(notCompleted ? { not_completed: true } : { timed_out: true }),
      ...(stopped.length ? { timed_out_gates: stopped } : {}),
      ...(file ? { tail_file: file } : {}),
      note: note ?? `the fix task ${causeId} merged, but its base check did not complete: still red until a complete green run`,
    };
    BH.writeState(HEALTH_FILE, BH.record(state, entry));
    logBaseGate({ entry, run });
    return { entry, previous, fix: { id: wasRed.fix_task, reused: true }, openFix: null };
  }
  // V2 (review P0-4): a not-completed check never turns a known red unverified. The two branches above keep every such
  // red except one whose fix task is done or cancelled (the stale recheck before a merge); that one goes on to the red
  // path below (a new fix task), never here, where BH.mergeAllowed would let merges onto the still-red base.
  if (!ok && unverified && !repeated && !fixTask && (notCompleted ? !wasRed : !(wasRed && wasRed.fix_task !== causeId))) {
    const entry = {
      tip,
      branch: BASE,
      status: 'unverified',
      at,
      commands: BASE_SETUP.commands,
      ...(notCompleted ? { not_completed: true } : { timed_out: true }),
      ...(stopped.length ? { timed_out_gates: stopped } : {}),
      ...(causeId ? { unverified_by: causeId } : {}),
      ...(file ? { tail_file: file } : {}),
      ...(run?.failed ? { failed: run.failed } : {}),
      note: note ?? (notCompleted ? 'unverified: not completed (a wait for the gate queue ran out), no gate verdict' : 'unverified: stopped by the time budget with no failed test'),
      ...from,
    };
    BH.writeState(HEALTH_FILE, BH.record(state, entry));
    logBaseGate({ entry, run });
    return { entry, previous, fix: null, openFix: null };
  }
  const base = { tip, branch: BASE, status: ok ? 'green' : 'red', at, commands: BASE_SETUP.commands };
  if (ok) {
    const flaky = run?.flaky?.length ? { flaky: run.flaky, note: note ?? `flaky: green on a rerun of ${run.flaky.join(', ')}` } : {};
    const entry = { ...base, ...(skipped ? { skipped } : {}), ...(note ? { note } : {}), ...flaky, ...from };
    BH.writeState(HEALTH_FILE, BH.record(state, entry));
    logBaseGate({ entry, run });
    const candidate = wasRed?.fix_task ?? (previous?.status === 'red' ? previous.fix_task : null);
    return { entry, previous, fix: null, openFix: settleFixTask({ candidate, causeId, tip, at }) };
  }
  // Already red before this merge: this merge did not make it red, so the earlier cause (possibly none) is kept.
  const madeRedBy = wasRed ? (wasRed.made_red_by ?? null) : causeId ? { task: causeId, merge_commit: tip } : null;
  // A fix task the caller already added (the CI watch: CI-<sha7>) is the fix task; no base fix task is added then.
  const fix = fixTask ? { id: fixTask, reused: true } : edit((queue) => {
    const tasks = queue.tasks ?? (queue.tasks = []);
    const candidate = wasRed?.fix_task ?? (previous?.status === 'red' ? previous.fix_task : null);
    const open = candidate ? tasks.find((t) => t.id === candidate) : null;
    if (open && !['done', 'cancelled'].includes(open.status) && open.id !== causeId) {
      open.remarks = [...(open.remarks ?? []), `${at} base gate still red at ${short(tip)} (report ${file})`];
      return { id: open.id, reused: true };
    }
    // The task to blame (and to number the fix task from): the one whose merge made it red, never a merge that only
    // went on despite red (forced, or the fix task that did not fix it: its successor numbers on, A-BASE1 -> A-BASE2).
    const blameId = madeRedBy?.task ?? null;
    const causeTask = blameId ? (tasks.find((t) => t.id === blameId) ?? { id: blameId }) : null;
    const pid = causeTask ? L.projectFor(causeTask, queue.projects ?? {}) : null;
    const task = BH.fixTask({
      tasks,
      causeTask,
      tip,
      branch: BASE,
      commands: BASE_SETUP.commands,
      tailFile: file,
      failed: run?.failed ?? null,
      project: causeTask?.project ?? (pid && pid !== L.WITHOUT_PROJECT ? pid : null),
    });
    // As qaDeviation: no register check here (the project is inherited from the merged task).
    const errors = L.validate(task, tasks);
    if (errors.length) {
      console.log(`WARNING: the base fix task ${task.id} could not be added: ${errors.join('; ')}. Add one by hand.`);
      return null;
    }
    task.status = L.statusAtAdd(task, tasks);
    task.added_at = at;
    // V2 (review P1-5): the same red had a fix task already (merged or done, and still red): this one follows it and
    // keeps the normal start limits (guards.js fixesRedBase), so the chain gets one pass past budget and night, not many.
    if (candidate) task.base_fix_follows = candidate;
    tasks.push(task);
    return { id: task.id, reused: false };
  });
  const entry = {
    ...base,
    ...(madeRedBy ? { made_red_by: madeRedBy } : {}),
    ...(fix ? { fix_task: fix.id } : {}),
    ...(file ? { tail_file: file } : {}),
    ...(run?.failed ? { failed: run.failed } : {}),
    ...(run && run.exit != null ? { exit: run.exit } : {}),
    ...(run?.timedOut ? { timed_out: true } : {}),
    ...(note ? { note } : {}),
    ...from,
  };
  BH.writeState(HEALTH_FILE, BH.record(state, entry));
  logBaseGate({ entry, run });
  // The finding log (lib/findingSources.js): a new base fix task is one finding. A reused fix task is the same red
  // still open, and the CI watch's own task (fixTask) is already logged by the CI watch, so neither adds a row.
  if (fix && !fix.reused && !fixTask) FSRC().record(() => FSRC().baseFix({ run, causeId, madeRedBy }));
  return { entry, previous, fix, openFix: null };
}

/**
 * The base is green, so the fix task that was added for the red has nothing left to do. Left waiting, the next fill would
 * start an agent on it. Cancelled only when the base gate itself added it and no agent has started on it: a CI fix task
 * (CI-<sha>) answers a red CI, which a green base gate does not settle, and a started task may hold work.
 * @returns {string|null} the line to show when the fix task stays open, otherwise null.
 */
function settleFixTask({ candidate, causeId, tip, at }) {
  if (!candidate || candidate === causeId) return null;
  const r = edit((queue) => {
    const t = (queue.tasks ?? []).find((x) => x.id === candidate);
    if (!t || ['done', 'cancelled'].includes(t.status)) return { state: 'gone' };
    if (t.added_by !== 'base gate' || t.started || !['waiting', 'proposed'].includes(t.status)) return { state: 'open' };
    const s = L.setStatus(t, 'cancelled', at);
    if (s.error) return { state: 'open' };
    t.remarks = [...(t.remarks ?? []), `${at} the base is green again at ${short(tip)}: nothing left to fix`];
    return { state: 'cancelled' };
  });
  if (r.state === 'cancelled') console.log(`${candidate}: cancelled, ${BASE} is green again at ${short(tip)} and it has nothing left to fix.`);
  return r.state === 'open'
    ? `${BASE} is green again, but the base fix task ${candidate} is still open: cancel it if it is obsolete (${CLI} set ${candidate} cancelled).`
    : null;
}

/** The baseGate row for a recorded verdict (lib/eventRows.js). Fail open: never stops the merge flow. */
function logBaseGate({ entry, run }) {
  try {
    TL().appendRows(
      TIME_LOG,
      ER().baseGateRow({
        time: entry.at,
        tip: entry.tip,
        ok: entry.status === 'green',
        skipped: entry.skipped ?? null,
        run,
        madeRedBy: entry.made_red_by ?? null,
        fixTask: entry.fix_task ?? null,
        note: entry.note ?? null,
      }),
    );
  } catch {
    // error-ignored: measurement only
  }
}

/** The one line after an unverified verdict (JAM-1): nothing frozen, no fix task, what decides instead. */
export function unverifiedLine(entry) {
  if (entry.not_completed)
    return (
      `BASE UNVERIFIED: ${BASE} at ${short(entry.tip)}: the check did not complete (a wait for the gate queue ran out, so ` +
      'no gate verdict). Not red: no fix task, merges go on. The next check or CI decides.' +
      `${entry.tail_file ? ` Output tail: ${entry.tail_file}` : ''}`
    );
  return (
    `BASE UNVERIFIED: ${BASE} at ${short(entry.tip)}: ${entry.failed ? `\`${entry.failed}\` ` : 'the check '}stopped at the ` +
    `time budget (${BASE_SETUP.timeoutSec} s) with no failed test. Not red: no fix task, merges go on. The next green run ` +
    `or CI decides.${entry.tail_file ? ` Output tail: ${entry.tail_file}` : ''}`
  );
}

/** The orchestrator instruction after a red verdict (printed last, where it is read). */
export function redLines({ entry, run, fix, causeId = null, stayedInReview = false, undo = false }) {
  const tail = run?.tail ?? [];
  const by = entry.made_red_by;
  // undo: the call came from `ravenseat undo` (cli/undo.mjs). Its revert commit is the cause only when the base was green
  // before it; when it was red already, made_red_by stays the earlier merge and the merge wording is right.
  undo = undo && !!by && by.merge_commit === entry.tip;
  const what = undo ? 'undo' : 'merge';
  const lines = [
    `BASE RED: ${BASE} is red at ${short(entry.tip)}` +
      (by ? ` after the ${what} of ${by.task} (${undo ? 'revert' : 'merge'} commit ${short(by.merge_commit)})` : '') +
      (run?.failed ? `: \`${run.failed}\` ${run.timedOut ? 'went over the time budget' : `exit ${run.exit ?? '?'}`}` : '') +
      '.',
    ...BH.excerpt(tail).map((l) => `  | ${l}`),
    ...(entry.tail_file ? [`Output tail: ${entry.tail_file}`] : []),
    `${by ? `The ${what} of ${by.task} stays` : 'What is on the base stays'} (no automatic revert). ${CLI} merge refuses every other track until ${BASE} is green again (exit ${BH.EXIT_RED_BASE}).`,
  ];
  if (fix)
    lines.push(
      fix.reused
        ? `Fix task: ${fix.id} is still open; it fixes this too. Merge it with ${CLI} merge ${fix.id} (allowed while the base is red).`
        : `Fix task: ${fix.id} (value 10${causeId ? `, fixes ${causeId}` : ''}, done command = the base gate) was added. ` +
            `Start it now (${CLI} fill), then merge it with ${CLI} merge ${fix.id} (allowed while the base is red).`,
    );
  if (stayedInReview && causeId)
    lines.push(
      `${causeId} stays in review (the gates step stopped the merge flow): when ${fix?.id ?? 'the fix'} is merged and the ` +
        `base is green, run ${CLI} set ${causeId} done.`,
    );
  if (by?.merge_commit && undo)
    lines.push(
      `Take the undo back instead: git -C "${GIT_ROOT}" revert ${by.merge_commit}; the next ${CLI} merge checks the base ` +
        `again${fix && !fix.reused ? ` (then cancel ${fix.id})` : ''}.`,
    );
  else if (by?.merge_commit)
    lines.push(
      `Undo instead (never done automatically): ${CLI} undo ${by.task} (a new revert commit after a y/N; by hand: ` +
        `git -C "${GIT_ROOT}" revert -m 1 ${by.merge_commit}); the next ` +
        `${CLI} merge checks the base again${fix && !fix.reused ? ` (then cancel ${fix.id})` : ''}.`,
    );
  lines.push(`One merge on a red base anyway (logged as "base-red-overridden"): ${CLI} merge <id> --force-red-base`);
  return lines;
}

/**
 * The guard before `ravenseat merge <id>`: the verdict for the base tip, the check first when it is unknown, and the refusal
 * (exit 9) while it is red, except for the open base fix task or with --force-red-base (logged in the time log).
 * @returns {object|null} the red record the merge goes on despite (forced, or the fix task), else null
 */
/**
 * EX-S10 (JAM-1 review L1): the recorded red entry `c` (an older tip) while its fix task is still open in the queue,
 * else null. A red with no fix task, or one whose fix task is done, cancelled or gone, is not kept. Fail open to null:
 * an unreadable queue never invents a red.
 */
function openRedOf(c) {
  if (c?.status !== 'red' || !c.fix_task) return null;
  try {
    const t = (readQueueForPlan().tasks ?? []).find((x) => x.id === c.fix_task);
    return t && !['done', 'cancelled'].includes(t.status) ? c : null;
  } catch {
    return null; // error-ignored: no queue to read, so no open fix task known
  }
}

/**
 * U2 (audit P0-4.3): the recorded red's fix task is no longer open (done, cancelled or gone), so nothing can be merged
 * to clear it: its state ('done', 'cancelled' or 'gone'), else null. A red with no fix task at all, or an unreadable
 * queue, is null (as before: the owner fixes the base).
 */
function staleFixOf(c) {
  if (c?.status !== 'red' || !c.fix_task) return null;
  try {
    const t = (readQueueForPlan().tasks ?? []).find((x) => x.id === c.fix_task);
    if (!t) return 'gone';
    return ['done', 'cancelled'].includes(t.status) ? t.status : null;
  } catch {
    return null; // error-ignored: no queue to read, so the red stays as recorded
  }
}

/**
 * JAM-7B (lib/awayStops.js fileStop): while the owner is away (lib/awayMode.js awayFor), an owner-only merge stop is
 * registered as its decide item `stop-<task>-<kind>` and merge prints `FILED <id>`, so the loop moves on. The same stop
 * again files nothing. Called right before the stop exits; it never throws, never exits and never changes the stop
 * itself, so the caller still exits with the stop's own code. EX-S19 (JAM-7B review L1): the queue edit goes through
 * withLock, whose busy lock (and a write that finds an open store journal or a lost lock) calls die, which exits 1; that
 * exit is turned into a thrown error for the length of the edit (noExit), so a busy lock is only a WARNING here.
 * @param {{ id: string, text: string, exitCode?: number|null }} o text = the stop as printed
 * @param {{ awayOn?: () => boolean, readQueue?: () => any, editQueue?: (fn: (q: any) => any) => any, log?: (s: string) => void }} [io]
 *   the outside world, for the tests (default: away mode from the config, the queue file, edit under the lock, console)
 */
export function fileAwayStop({ id, text, exitCode = null }, io = {}) {
  const {
    awayOn = () => require('./lib/awayMode.js').awayFor(CONFIG, FOLDER).on,
    readQueue = readQueueForPlan,
    editQueue = edit,
    log = console.log,
  } = io;
  try {
    if (!awayOn()) return [];
    const AS = require('./lib/awayStops.js');
    const fileOn = (queue) => AS.fileStop(queue, { away: true, text, exitCode, task: id, setQuestion: L.setQuestion });
    // A cheap look first, so a stop already filed takes no lock and writes nothing. Only a task's own stop is filed (the
    // batch merge's red-base guard runs as id "batch", which no override command can name).
    const now = readQueue();
    if (!(now.tasks ?? []).some((t) => t.id === id)) return [];
    if (!Object.keys(AS.questionFile([AS.parseStop({ text, exitCode, task: id })], now.question ?? {})).length) return [];
    const r = noExit(() => editQueue(fileOn));
    for (const q of r.filed) log(`FILED ${q} (away mode: the owner decides it in the morning; ${CLI} decide)`);
    if (r.error.length) log(`WARNING: the away stop item could not be registered: ${r.error.join('; ')}`);
    return r.filed;
  } catch (e) {
    log(`WARNING: the away stop item could not be registered (${e?.message ?? e}).`);
    return [];
  }
}

/**
 * Runs fn with process.exit turned into a thrown error, and puts process.exit back after. For a side step (fileAwayStop)
 * that must never end the command: die releases the lock before it exits, and withLock's finally releases a held one.
 */
function noExit(fn) {
  const exit = process.exit;
  process.exit = (code) => {
    throw new Error(`the queue step stopped (exit ${code ?? 0}); see the line above`);
  };
  try {
    return fn();
  } finally {
    process.exit = exit;
  }
}

export function guardBeforeMerge({ id, force, folder }) {
  if (!BASE_SETUP.enabled) return null;
  const tip = baseTip();
  if (!tip) return null; // no base branch: the merge itself says so
  let state = readHealth();
  // U2 (audit P0-4.3): red at this tip with a fix task that is already done (its own check did not complete) refused
  // every merge for good, since the done fix task cannot be merged again. The base is checked again instead: green lets
  // the merge go on, still red adds a new fix task (recordVerdict), so there is always something to merge.
  const stale = !force && BH.verdict(state, tip) === 'red' ? staleFixOf(state.current) : null;
  if (BH.verdict(state, tip) === 'unknown' || stale) {
    // HEAD's sha and branch in one git call (two lines); both null when git cannot say (no commit fails both).
    const [shaLine, branchLine] = (git(['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD']) ?? '').split(/\r?\n/).map((l) => l.trim());
    const head = branchLine || null;
    const headSha = shaLine || null;
    if (head !== BASE || headSha !== tip)
      die(
        `The base gate cannot check ${BASE}: the main checkout ${GIT_ROOT} is on ${head ?? 'an unknown branch'}` +
          `${head === BASE ? ` at ${short(headSha)}, not ${short(tip)}` : ''}. Check ${BASE} out there first. Nothing was done.`,
      );
    const c = state.current;
    console.log(
      stale
        ? `${BASE} is red at ${short(tip)}, but its fix task ${c.fix_task} is already ${stale}: checking it again before the ` +
            `merge of ${id} (still red adds a new fix task).`
        : `Base health of ${BASE} at ${short(tip)} is unknown (${c ? `the last check was at ${short(c.tip)}` : 'never checked'}): ` +
            'checking it before the merge.',
    );
    const check = runCheckNow({ tip, folder });
    // Never a red verdict with a base fix task for an agent: the owner decides. The verdict stays unknown, so the next
    // merge checks again.
    if (check.run.tampered)
      die(GB().tamperedMessage({ what: 'the base check', reason: check.run.tampered, ravenseat: CLI, again: `${CLI} merge ${id}` }));
    // EX-S10 (JAM-1 review L1): an older tip recorded red with its fix task still open stays red here: a check on the new
    // tip that stopped at its budget (unverified) or never completed proves nothing, so it never replaces that red.
    const wasRed = stale ? c : openRedOf(c);
    const v = recordVerdict({
      tip, ok: check.run.ok, run: check.run, file: check.file, wasRed, note: `checked before merging ${id}`, unverified: check.run.unverified === true,
    });
    if (v.entry.status === 'unverified') console.log(unverifiedLine(v.entry));
    else if (!check.run.ok) for (const l of redLines({ entry: v.entry, run: check.run, fix: v.fix })) console.log(l);
    if (v.openFix) console.log(v.openFix);
    state = readHealth();
  } else if (BH.verdict(state, tip) === 'unverified')
    // JAM-1: not checked again: it would only stop at the budget again and hold this merge for as long.
    console.log(
      `${BASE} at ${short(tip)} is unverified (${state.current.not_completed ? BH.unverifiedWhy(state.current).text : 'its last check stopped at the time budget with no failed test'}): not ` +
        `checked again, the merge of ${id} goes on.`,
    );
  const m = BH.mergeAllowed({ state, tip, id, force });
  const current = state.current;
  if (!m.allow) {
    const by = current.made_red_by ? ` (made red by the merge of ${current.made_red_by.task})` : '';
    const text =
      `STOP: ${BASE} is red at ${short(tip)}${by}; ${id} is not merged on a red base.` +
      (m.fixTask ? ` Merge the fix task first: ${CLI} merge ${m.fixTask}.` : ' Fix the base first.') +
      `${current.tail_file ? ` Output tail: ${current.tail_file}.` : ''}\n` +
      `On the owner's word only: ${CLI} merge ${id} --force-red-base (logged as "base-red-overridden"). Nothing was done.`;
    console.log(text);
    fileAwayStop({ id, text, exitCode: BH.EXIT_RED_BASE });
    process.exit(BH.EXIT_RED_BASE);
  }
  if (BH.verdict(state, tip) !== 'red') return null;
  if (m.forced) {
    TL().appendRows(TIME_LOG, {
      time: new Date().toISOString(),
      event: 'base-red-overridden',
      track: id,
      branch: BASE,
      tip,
      fix_task: m.fixTask,
    });
    console.log(`WARNING: --force-red-base: merging ${id} on a red ${BASE} (${short(tip)}); logged as "base-red-overridden".`);
  } else console.log(`${BASE} is red at ${short(tip)}; merging the base fix task ${id}.`);
  return current;
}

/**
 * `ravenseat base --recheck` (JAM-5; FR-28 found no such command): the base check on the current base tip on demand,
 * the same as before a merge (runCheckNow: the green base, the delta proof, the flaky rerun, the tamper check), so a red
 * or unverified verdict at an unchanged tip can be settled without a forced merge. It only records what the gates say,
 * so no owner ask. Refused, nothing done: the base gate off, no base branch, the main checkout not on the base tip,
 * uncommitted tracked changes there, or a merge or undo running (the merge lock, lib/mergeLock.js, held for the check).
 * A tip that moved during the check records nothing. Exit 0 green or unverified, 9 red.
 */
export function cmdBase() {
  const args = process.argv.slice(3);
  if (!args.includes('--recheck'))
    die(`Use: ${CLI} base --recheck   (runs the base check on the current ${BASE} tip now and records its verdict)`, args.length ? 1 : 0);
  if (!BASE_SETUP.enabled) {
    console.log(`The base gate is ${BASE_SETUP.reason}; nothing to check.`);
    return;
  }
  const tip = baseTip();
  if (!tip) die(`There is no ${BASE} branch: nothing to check.`);
  const [shaLine, branchLine] = (git(['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD']) ?? '').split(/\r?\n/).map((l) => l.trim());
  if ((branchLine || null) !== BASE || (shaLine || null) !== tip)
    die(`${CLI} base --recheck: the main checkout ${GIT_ROOT} is not on ${BASE} at ${short(tip)}. Check ${BASE} out there first. Nothing was done.`);
  if (trackedChanges())
    die(`${CLI} base --recheck: the main checkout ${GIT_ROOT} has uncommitted tracked changes; the check would see files that are not on ${BASE}. Nothing was done.`);
  const ML = require('./lib/mergeLock.js');
  const got = ML.acquire(FOLDER, { task: null, command: 'base-recheck' });
  if (!got.ok) {
    const h = got.holder;
    die(
      `${CLI} base --recheck: ${h ? `${h.command ?? 'merge'} ${h.task ?? ''} is running (pid ${h.pid ?? '?'})` : 'another merge is running'}; ` +
        `run it again when that is done. Nothing was done.`,
    );
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      ML.release(FOLDER, got.lock);
    } catch {
      /* a lock that cannot be removed is taken over as stale by the next merge (the pid is gone) */
    }
  };
  process.on('exit', release);
  const before = readHealth();
  const was = BH.verdict(before, tip);
  console.log(`Rechecking ${BASE} at ${short(tip)} (recorded: ${was}).`);
  const check = runCheckNow({ tip, folder: FOLDER });
  if (check.run.tampered)
    die(GB().tamperedMessage({ what: 'the base recheck', reason: check.run.tampered, ravenseat: CLI, again: `${CLI} base --recheck` }));
  if (baseTip() !== tip) die(`${BASE} moved during the check (it was ${short(tip)}); nothing was recorded. Run ${CLI} base --recheck again.`);
  const wasRed = was === 'red' ? before.current : null;
  const v = recordVerdict({
    tip, ok: check.run.ok, run: check.run, file: check.file, wasRed, note: `${CLI} base --recheck`, unverified: check.run.unverified === true,
  });
  if (v.entry.status === 'unverified') console.log(unverifiedLine(v.entry));
  else if (!check.run.ok) for (const l of redLines({ entry: v.entry, run: check.run, fix: v.fix })) console.log(l);
  if (v.openFix) console.log(v.openFix);
  console.log(`${BASE} at ${short(tip)}: ${v.entry.status} (was ${was}).`);
  release();
  if (v.entry.status === 'red') process.exit(BH.EXIT_RED_BASE);
}

/**
 * The trusted gate runs for the skip rule and the flaky check, both decisions: the gate evidence store
 * (lib/gateEvidence.js), written by gates.mjs only for the orchestrator's own runs (ravenseat receive, ravenseat merge, the main
 * checkout), filtered with GE.trusted for the CURRENT gate setup and without legacy entries (as ravenseat receive): a run under
 * another setup, another writer's entry or an entry from before the fields existed decides nothing here, so the check
 * runs. NOT the time log: every agent can append a `gate` row there, so a row in it proves nothing. An empty list when
 * the store is missing or broken (the check runs). No history view reads through this; one that wants every row reads
 * GE.readStore itself.
 */
export function gateRowsNow() {
  const trust = { setupHash: GE().setupHash(CONFIG.gates), legacy: false };
  return GE().readStore(GE().storeFile(FOLDER)).entries.filter((e) => GE().trusted(e, trust));
}

/** The tree of a commit (for the skip rule), or null. */
export function treeOf(sha) {
  return git(['rev-parse', `${sha}^{tree}`]);
}

// Re-exported so cli/merge.mjs needs only this module for the base gate.
export { BH };
