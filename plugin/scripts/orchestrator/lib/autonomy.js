// =============================================================
// autonomy.js: the deterministic steps pulse-check may take by itself (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2).
//
// Why: the orchestrator spent a turn (the whole context) on every delivery only to run `ravenseat receive`, a step whose
// every check is code already. The design is plans/deterministisk-mellomlag-arkitektur-2026-12-14.md (sections 3 and 5,
// transition #1): one coarse switch, the branch tip bound in the RESULT line (`head=<sha>`), and an idempotent answer for
// the two wake-ups one delivery gives (the agent's hand-back and Claude Code's task notice).
//
//   autonomy.transitions  off (default) | safe | full   (any other value reads as off; safe and full act the same today)
//
// decide(queue, facts) -> actions[] is pure (no I/O): for each delivery pulse-check found, one action
//   { kind: 'receive', taskId, headSha, key }     start the same receive the RECEIVE line names
//   { kind: 'noop', taskId, headSha, key, entry, live }   that key was handled already (live: its receive still runs)
//   { kind: 'skip', taskId, reason }              never automatic (fail closed); the RECEIVE line stays as today
// A delivery is received by itself only when ALL hold: the task is running or in review; the RESULT line parses with
// status=DONE (and the delivery check read DONE too), gates TARGETED or OK, ownerQuestions=0 exactly, branch= (when
// given) the task's branch, head= a hex sha that the branch tip (refs/heads/<branch>, read by the caller) starts with;
// no receive runs or is claimed for it; and it is the first such delivery of this pulse (receive gates run one at a
// time on the machine). PARTIAL, RED, owner questions, a head mismatch, an old line without head= or anything not read
// is a skip.
//
// The key is (taskId, headSha, kind): `receive:<id>:<full tip sha>`. The state file <dataFolder>/auto-transitions.json
// ({ schema: 'ravenseat.transition.v1', entries: [...] }, the last KEEP entries) holds one entry per key; it is written
// before the start, so a key gets at most one automatic attempt, and a failed start is not tried again (the RECEIVE line
// stays, the orchestrator's turn as before). A state file that exists but does not parse stops every automatic step
// (readState gives null). With the switch off pulse-check calls nothing here and no file is written.
//
// Used by cli/pulseCheck.mjs (autoReceiveStep, the executor). Tested in tests/orchestrator/lib/__tests__/autonomy.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseResult } = require('./logic/results.js');

const MODES = Object.freeze(['off', 'safe', 'full']);
const SCHEMA = 'ravenseat.transition.v1';
const STATE_FILE = 'auto-transitions.json';
const LOCK_FILE = 'auto-transitions.lock';
/** How many entries the state file keeps (the newest). */
const KEEP = 50;
/** A lock older than this is left by a pulse that died: taken over. */
const LOCK_STALE_MS = 60_000;
const GATES_OK = new Set(['TARGETED', 'OK']);
const SHORT_SHA = /^[0-9a-f]{7,64}$/;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** autonomy.transitions from the resolved config: off unless it is exactly one of MODES. */
function modeOf(config) {
  const v = config?.autonomy?.transitions;
  return MODES.includes(v) ? v : 'off';
}

/** The idempotency key of one transition. */
function keyOf(taskId, headSha, kind) {
  return `${kind}:${taskId}:${headSha}`;
}

/** The task ids a receive runs or is claimed for: wait-mode runs (lib/pulseRuns.js runFacts) and receive claims. */
function receivingIds(runs = [], claims = []) {
  const out = new Set();
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r?.running || r.command !== 'receive') continue;
    if (r.track) out.add(String(r.track));
    for (const x of Array.isArray(r.args) ? r.args : []) out.add(String(x));
  }
  for (const id of Array.isArray(claims) ? claims : []) out.add(String(id));
  return out;
}

/**
 * Why this delivery may not be received by itself, or null when it may. `d` is a delivery from findDeliveries with the
 * caller's `tip` (the full sha of refs/heads/<branch>, or null) and `branch`.
 */
function receiveDoubt(task, d) {
  if (!task) return 'the task is not in the queue';
  if (!['running', 'review'].includes(task.status)) return `the task is ${task.status ?? 'without a status'}`;
  const r = parseResult(d?.line);
  if (!r) return 'no RESULT line could be read';
  if (r.status !== 'DONE') return `status=${r.status ?? 'missing'}`;
  if (String(d?.status ?? '').toUpperCase() !== 'DONE') return `the delivery check read ${d?.status ?? 'nothing'}`;
  const gates = String(r.gates ?? '').toUpperCase();
  if (!GATES_OK.has(gates)) return `gates=${r.gates ?? 'missing'}`;
  if (r.ownerQuestions !== 0) return r.ownerQuestions == null ? 'ownerQuestions is missing or not a number' : `ownerQuestions=${r.ownerQuestions}`;
  if (r.branch != null && d?.branch != null && r.branch !== d.branch) return `branch=${r.branch} is not ${d.branch}`;
  if (!r.head) return 'no head= on the RESULT line (an old line: receive it by hand)';
  if (!SHORT_SHA.test(r.head)) return `head=${r.head} is no commit sha`;
  const tip = String(d?.tip ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(tip)) return 'the branch tip could not be read';
  if (!tip.startsWith(r.head)) return `head=${r.head} is not the branch tip ${tip.slice(0, 12)} (the branch moved after the report)`;
  return null;
}

/**
 * The actions for this pulse (see the header). Pure.
 * @param {{ tasks?: object[] }} queue
 * @param {{ mode?: string, deliveries?: object[], memory?: object[], receiving?: Iterable<string>, maxStarts?: number }} facts
 * @returns {object[]}
 */
function decide(queue, facts = {}) {
  const mode = MODES.includes(facts.mode) ? facts.mode : 'off';
  if (mode === 'off') return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const done = new Map((Array.isArray(facts.memory) ? facts.memory : []).filter((e) => e?.idempotency_key).map((e) => [e.idempotency_key, e]));
  const receiving = new Set(facts.receiving ?? []);
  const maxStarts = Number.isInteger(facts.maxStarts) && facts.maxStarts >= 0 ? facts.maxStarts : 1;
  const actions = [];
  let starts = 0;
  for (const d of Array.isArray(facts.deliveries) ? facts.deliveries : []) {
    const taskId = String(d?.id ?? '');
    const doubt = receiveDoubt(tasks.find((o) => o.id === taskId), d);
    if (doubt) {
      actions.push({ kind: 'skip', taskId, reason: doubt });
      continue;
    }
    const headSha = String(d.tip).trim().toLowerCase();
    const key = keyOf(taskId, headSha, 'receive');
    const entry = done.get(key);
    if (entry) {
      actions.push({ kind: 'noop', taskId, headSha, key, entry, live: receiving.has(taskId) });
      continue;
    }
    if (receiving.has(taskId)) {
      actions.push({ kind: 'skip', taskId, reason: 'a receive runs or is claimed for it already' });
      continue;
    }
    if (starts >= maxStarts) {
      actions.push({ kind: 'skip', taskId, reason: 'one automatic receive per pulse; the next pulse takes it' });
      continue;
    }
    starts += 1;
    actions.push({ kind: 'receive', taskId, headSha, key });
  }
  return actions;
}

/** A new state entry for an action that starts (status 'started'; the executor adds the run or the error). */
function entryFor(action, { now = Date.now(), base = null } = {}) {
  return {
    schema: SCHEMA,
    idempotency_key: action.key,
    kind: 'auto-receive',
    task_id: action.taskId,
    head_sha: action.headSha,
    base_sha: base,
    status: 'started',
    started_at: new Date(now).toISOString(),
    run: null,
  };
}

/** The entries with `entry` put in (replacing one with the same key), the newest KEEP. Pure. */
function withEntry(entries, entry) {
  const rest = (Array.isArray(entries) ? entries : []).filter((e) => e?.idempotency_key !== entry.idempotency_key);
  return [...rest, entry].slice(-KEEP);
}

// ---- The state file and its short lock (I/O; decide above never calls these) ----------------------------------

const stateFile = (folder) => path.join(folder, STATE_FILE);

/** The entries in <folder>/auto-transitions.json: [] when there is no file, null when it exists but does not parse. */
function readState(folder) {
  let text;
  try {
    text = fs.readFileSync(stateFile(folder), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? [] : null;
  }
  try {
    const j = JSON.parse(text);
    return j && j.schema === SCHEMA && Array.isArray(j.entries) ? j.entries : null;
  } catch {
    return null;
  }
}

/** Writes the entries whole (a temp file, then a rename), so a reader sees the old file or the new one. */
function writeState(folder, entries) {
  fs.mkdirSync(folder, { recursive: true });
  const file = stateFile(folder);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, entries: entries.slice(-KEEP) }, null, 2)}\n`);
    require('./stateFile.js').renameWithRetry(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Takes <folder>/auto-transitions.lock (an exclusive create), so two wake-ups at the same moment cannot both claim one
 * key. A lock older than LOCK_STALE_MS is taken over. Returns true when this process holds it.
 */
function takeLock(folder, { now = Date.now() } = {}) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, LOCK_FILE);
  for (let i = 0; i < 2; i += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      let age = 0;
      try {
        age = now - fs.statSync(file).mtimeMs;
      } catch {
        continue; // removed meanwhile: try again
      }
      if (age < LOCK_STALE_MS) return false;
      fs.rmSync(file, { force: true });
    }
  }
  return false;
}

/** Gives the lock back. */
function releaseLock(folder) {
  fs.rmSync(path.join(folder, LOCK_FILE), { force: true });
}

module.exports = {
  MODES,
  SCHEMA,
  STATE_FILE,
  KEEP,
  modeOf,
  keyOf,
  receivingIds,
  receiveDoubt,
  decide,
  entryFor,
  withEntry,
  readState,
  writeState,
  takeLock,
  releaseLock,
};
