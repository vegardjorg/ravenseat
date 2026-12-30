// =============================================================
// cli/pulse/collect.mjs: what the pulse reads (SPLIT-PULSE-1): the deliveries, silent, gone, ended and startable
// tracks, the gate queue, the runs, the stuck sweep's facts, the tasks ready to merge, the track worktree check and the
// time log. Nothing here changes the queue or a state file; the one thing it keeps is a read cache (the time log's
// offset sidecar <time log>.pulse.idx, timeLogRowsFrom), so the next pulse reads less.
//
// Why a module: cli/pulseCheck.mjs mixed reading state, changing it (autonomy) and printing; its parts live in
// cli/pulse/*.mjs (collect: reads, with the one read cache above; act: every write of queue or state; format: text),
// as cli/merge/ and cli/gates/ did. Moved as it
// was: same lines, same order of checks.
//
// Used by: cli/pulseCheck.mjs, cli/pulse/act.mjs.
// =============================================================

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { autoAcceptIn, BASE, branchFor, CLI, CONFIG, FOLDER, G, gitRead, HERE, L, PREFIX, readCursor, require, TIME_LOG, TK, uncommittedPaths } from '../context.mjs';
import { batchPulseItem, evidenceGate, evidenceReader } from '../merge.mjs';
import { taskMergeHold } from '../projects.mjs';
import { receiveRunningStop } from '../merge/mergeChecks.mjs';
import { roundQuestions } from '../merge/receive.mjs';
import { trackBranchHere } from '../taskEdit.mjs';
import { activeFrom, dailyUsageFor, findDeliveries, findGone, findSilent, findSpinning, findTranscript, findWithoutAgent, measureLoad, readTimeLog, timeLogOnce, trackReport, trackRoots } from '../tracks.mjs';
import { triageState } from '../triage.mjs';
import { goneLines, notDeliveryNext, notDeliveryText } from './format.mjs';

const SW = require('./lib/stuckSweep.js');
const AT = require('./lib/logic/attempt.js');
const PR = require('./lib/pulseRuns.js');
const BM = require('./lib/batchMerge.js');
const MLK = require('./lib/mergeLock.js');
const AU = require('./lib/autonomy.js');
const { deliveryOf } = require('./lib/taskFields.js');
const { isSent } = require('./lib/pullRequest.js');

// ---- WINHIDE-2: one git read of the branch heads per pulse round -------------------------------------------------
// The pulse read each task's tip (rev-parse) and commits ahead (rev-list --count) with one git spawn per task and site,
// about 3-4 x T spawns per pulse. Inside a round (cli/pulseCheck.mjs opens one per pulse) one `git for-each-ref` with
// the ahead count against the base gives every head; every per-task site reads that map. The read is lazy (a pulse
// that asks no branch fact spawns nothing) and refreshed after a step that may have moved refs (refreshPulseRound).
// Outside a round (merge --auto-batch-run, receive, the board) every call reads git as before, so a long-running caller
// never sees a stale head. A failed batched read (no git, an old git without %(ahead-behind), no base branch) falls
// back to the per-branch reads, so the answers never change, only the spawn count.

let round = null; // { git, refs: undefined (not read yet) | null (read failed) | Map, status: the same for git status }

/** Opens the pulse round (a fresh lazy snapshot). `git` is the runner (default gitRead; a test passes a counter). */
export function beginPulseRound({ git = gitRead } = {}) {
  round = { git, refs: undefined };
}

/** The next branch or status read in this round reads git again (after a step that may have moved a ref). */
export function refreshPulseRound() {
  if (round) round.refs = round.status = undefined;
}

/** Closes the round: every read after it goes to git per call, as before. */
export function endPulseRound() {
  round = null;
}

/**
 * Parses `git for-each-ref --format=%(refname) %(objectname) %(ahead-behind:<base>)`: refname -> { tip, ahead }
 * (ahead null when the field is missing). null for a failed read (null output).
 */
export function parseRefRows(out) {
  if (out == null) return null;
  const map = new Map();
  for (const row of String(out).split(/\r?\n/)) {
    const [ref, sha, ahead] = row.trim().split(' ');
    if (!ref || !/^[0-9a-f]{40,64}$/i.test(sha ?? '')) continue;
    map.set(ref, { tip: sha, ahead: /^\d+$/.test(ahead ?? '') ? Number(ahead) : null });
  }
  return map;
}

/** The round's map, read once (null outside a round or when the batched read failed). */
function roundRefs() {
  if (!round) return null;
  if (round.refs === undefined) {
    round.refs = parseRefRows(round.git(['for-each-ref', `--format=%(refname) %(objectname) %(ahead-behind:refs/heads/${BASE})`, 'refs/heads/']));
    // Without the base branch every ahead count is unknown (the per-call read gave null too), but the tips hold.
    if (round.refs && !round.refs.has(`refs/heads/${BASE}`)) round.refs = null;
  }
  return round.refs;
}

/** The branch's head sha, or null when git has no such branch. One map lookup inside a round. */
export function branchTip(branch) {
  const refs = roundRefs();
  if (refs) return refs.get(`refs/heads/${branch}`)?.tip ?? null;
  return String((round?.git ?? gitRead)(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) ?? '').trim() || null;
}

/** A task's head (its branch, or `<branchPrefix><id>`): the `tip` the autonomy steps take as a dependency. */
export const taskTip = (o) => branchTip(o.branch ?? `${PREFIX}${o.id}`);

/** Commits the branch has over the base branch, or null when git cannot say (no such branch). */
export function branchAhead(branch) {
  const refs = roundRefs();
  if (refs) {
    const hit = refs.get(`refs/heads/${branch}`);
    return hit ? hit.ahead : null;
  }
  const n = String((round?.git ?? gitRead)(['rev-list', '--count', `refs/heads/${BASE}..refs/heads/${branch}`]) ?? '').trim();
  return /^\d+$/.test(n) ? Number(n) : null;
}

/**
 * The round's ahead count for lib/stuckSweep.js noAgentFacts: a number, null (unknown), or undefined when no snapshot
 * is open (outside a round or a failed read: the caller asks git per branch). The snapshot holds the base branch, so a
 * branch it lacks has no commits over the base (0), as noAgentFacts' own missingBranch read says.
 */
export function roundAhead(branch) {
  const refs = roundRefs();
  if (!refs) return undefined;
  const hit = refs.get(`refs/heads/${branch}`);
  return hit ? hit.ahead : 0;
}

/** The main checkout's `git status` rows (lib/queueGit.js readUncommitted), read once per round; null: git gave none. */
function roundStatus() {
  if (!round) return G.readUncommitted(gitRead);
  if (round.status === undefined) round.status = G.readUncommitted(round.git);
  return round.status;
}

/**
 * FLOW-SHOW-1: the files staged in the main checkout while a task waits to merge. They stop every merge
 * (lib/mergeUserWork.js), which was said only when a merge failed. A task waits when it is in review or in `found` (a
 * delivery handed in), nothing holds it and its branch has commits the base lacks. A staged file whose content is
 * HEAD's is left out: the merge resets such an entry itself. Display only.
 * @returns {{ files: string[], line: string|null }|null} no files: nothing is staged; null: no task waits, or git could not say.
 */
export function stagedFiles(queue, { found = [], heldIds = new Set() } = {}) {
  const handedIn = new Set(found.map((d) => d.id));
  const waits = (queue?.tasks ?? []).filter(
    (o) => (o.status === 'review' || handedIn.has(o.id)) && !heldIds.has(o.id) && !L.openBlockOf(o) && !taskMergeHold(queue, o) && branchAhead(o.branch ?? `${PREFIX}${o.id}`) > 0,
  );
  const rows = waits.length ? roundStatus() : null;
  if (!rows) return null;
  let files = rows.filter((u) => !' ?!'.includes(u.xy[0])).map((u) => u.path);
  if (files.length) {
    const changed = (round?.git ?? gitRead)(['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
    if (changed == null) return null;
    const differs = new Set(changed.split('\0'));
    files = files.filter((f) => differs.has(f)).sort();
  }
  if (!files.length) return { files, line: null };
  const some = (list, max) => `${list.slice(0, max).join(', ')}${list.length > max ? ` (+${list.length - max} more)` : ''}`;
  const line =
    `STAGED FILES: ${some(files, 5)} staged in the main checkout, not committed. ${waits.length} task(s) wait to merge ` +
    `(${some(waits.map((o) => o.id), 5)}), and merges wait until they are committed or unstaged ` +
    '("git restore --staged <file>" keeps the change in the file). Running tasks go on.';
  return { files, line: line.replace(/\p{Cc}/gu, '?') };
}

/** The scratchpad to name in the commands: --scratchpad, QUEUE_SCRATCHPAD, or a placeholder. */
export function scratchText(given) {
  const s = given ?? process.env.QUEUE_SCRATCHPAD;
  return s ? path.resolve(s) : '<scratchpad>';
}

/** The deliveries not received yet (a track-result.md, or a hand-in with `ravenseat deliver`), as action lines. */
export function deliveryItems(queue, scratch, found = findDeliveries(queue)) {
  const now = Date.now();
  return found.map(
    (d) =>
      `RECEIVE ${d.id}: ${d.status === 'handed in' ? `handed in with ${CLI} deliver` : `track-result.md ${d.status}, written`} ${L.ageText(now - d.mtimeMs)} ago. ` +
      `Next: ${CLI} receive ${d.id}${scratch === '<scratchpad>' ? '' : ` --scratchpad ${scratch}`}`,
  );
}

/**
 * HF2-PULSE (B1b): the tasks among `ids` whose track-result.md since the start is not a delivery (lib/logic/monitor.js
 * reportNotDelivery: a heading first, status=BLOCKED, a draft), as a Map id -> { path, first, status }. Such a report
 * gets no RECEIVE line, so the SILENT and ENDED lines name it instead. Never throws.
 */
export function notDeliveredReports(queue, ids) {
  const out = new Map();
  for (const id of ids ?? []) {
    try {
      const o = (queue.tasks ?? []).find((t) => t.id === id);
      const r = o ? require('./lib/logic/monitor.js').reportNotDelivery(o, trackReport(o).report) : null;
      if (r) out.set(id, r);
    } catch {
      // error-ignored: that task keeps its plain line
    }
  }
  return out;
}

/**
 * CLIENT-SIGNIN-1: the quiet tracks among `ids` whose agent stands on a permission prompt now, as a Map id -> { tool, since },
 * by the board's own rule (lib/approvalWait.js waitingTasks; queue-board/data/tracks.mjs approvalNow): a wait the agent's
 * transcript has moved past, or whose agent has ended, is none. SWEEP-APPROVAL-1: nor is one older than the start of
 * another agent on the task (lib/approvalWait.js withoutReplaced). The SILENT lines (also of `orchestrator pulse`), the
 * stuck sweep (stuckFacts) and the event pulse (cli/wait.mjs) all ask here. Never throws: an error leaves the lines as they are.
 */
export function approvalWaits(queue, ids, rows = null) {
  try {
    const AW = require('./lib/approvalWait.js');
    const waits = ids.length ? AW.read(FOLDER) : {};
    if (!Object.keys(waits).length) return new Map();
    const log = rows ? rows() : readTimeLog({ from: activeFrom(queue.tasks.filter((o) => ids.includes(o.id))) });
    const agentTask = new Map();
    for (const [id, x] of require('./lib/trackActivity.js').agentsByTask(log, ids)) for (const a of x.agents) agentTask.set(a, id);
    const endedAt = new Map();
    for (const r of log) {
      const t = r?.event === 'done' && r.agent_id ? Date.parse(r.time ?? '') : NaN;
      if (Number.isFinite(t) && t > (endedAt.get(r.agent_id) ?? -Infinity)) endedAt.set(r.agent_id, t);
    }
    const clients = require('./lib/clients/index.js').clientsByAgent(log);
    const transcriptOf = (agentId) => findTranscript(agentId, clients.get(agentId));
    // The log's start row can lack the task: then the mission at the start of the transcript names it.
    const taskOf = (agentId) => {
      if (!agentTask.has(agentId)) {
        const file = transcriptOf(agentId);
        agentTask.set(agentId, file ? AW.missionTask(AW.readHead(file), ids, TK) : null);
      }
      return agentTask.get(agentId);
    };
    const list = AW.waitingTasks(AW.withoutReplaced(waits, { rows: log, agentTask, taskOf }), {
      agentTask,
      endedAt,
      taskOf,
      mtimeOf: (agentId) => {
        const file = transcriptOf(agentId);
        return file ? (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null) : null;
      },
    });
    return new Map(list.map((x) => [x.id, x]));
  } catch {
    return new Map(); // error-ignored: the SILENT line is then the one without a wait
  }
}

/** Tracks no agent took and silent tracks, with the next command each. */
export function hungItems(queue, scratch, { silentAll = findSilent(queue), goneList = findGone(queue), drop = new Set(), waiting = new Set(), rows = null, badReports = new Map() } = {}) {
  const none = findWithoutAgent(queue).map((x) =>
    x.prepared
      ? `NO AGENT ${x.id}: round ${x.round} prepared ${L.ageText(x.age_ms)} ago, no agent started it. ` +
        `Next: ${CLI} fill --only-rounds --scratchpad ${scratch}, then start the agent lines it prints ` +
        `(a round without a prompt file: ${CLI} resume ${x.id} --reason ${x.reason})`
      : `NO AGENT ${x.id}: marked running for ${L.ageText(x.age_ms)}, no agent started. ` +
        `Next: ${CLI} set ${x.id} waiting, then ${CLI} fill --ids ${x.id} --scratchpad ${scratch}`,
  );
  const limit = L.silentMinFor(queue);
  // GONE (IN-16, lib/logic/attempt.js goneAgent): a running attempt quiet for the SILENT limit whose session is over.
  // More precise than SILENT, so it replaces that task's SILENT and SPINNING lines. Read only, never a stop.
  // FR-58: a track whose agent waits in the gate queue (a live ticket, or a slot it holds) is alive whatever its session
  // says: its WAITING line (gateWaiting) replaces GONE, SILENT and SPINNING, so nobody starts a second agent on its branch.
  const goneIds = new Set(goneList.map((x) => x.id));
  const gone = goneLines(goneList, { waiting, drop, badReports });
  const silentList = silentAll.filter((x) => !goneIds.has(x.id));
  // JAM-9: a silent track the sweep resumed, or that waits in the gate queue (1e), has its own line instead.
  const quiet = silentList.filter((x) => !drop.has(x.id) && !waiting.has(x.id));
  const approvals = approvalWaits(queue, quiet.map((x) => x.id), rows);
  const silent = quiet.map(
    (x) =>
      `SILENT ${x.id}: no sign of life for ${L.ageText(x.silent_ms)} (limit ${limit} min)` +
      (approvals.has(x.id)
        ? require('./lib/pulseWake.js').approvalText(approvals.get(x.id))
        : (x.unanswered ? `; ${require('./lib/logic/monitor.js').unansweredText(x)}` : '') +
          (badReports.has(x.id)
            ? `, and ${notDeliveryText(badReports.get(x.id))}. Next: ${notDeliveryNext(x.id, badReports.get(x.id))}`
            : `. Next: ${CLI} explain ${x.id}, then ${CLI} resume ${x.id} --reason context (or ${CLI} set ${x.id} waiting)`)) +
      (x.snapshot ? `. Evidence: ${x.snapshot}` : ''),
  );
  // SPINNING (lib/trackSpin.js): busy without real work for limits.spinMin minutes. A line to look at, never a stop.
  const spinning = findSpinning(queue, { silent: silentList, rows }).filter((x) => !goneIds.has(x.id) && !waiting.has(x.id)).map(
    (x) =>
      `SPINNING ${x.id}: no real work for ${L.ageText(x.spinning_ms)} (${x.empty_calls} calls of bookkeeping, waiting or repeated reads). ` +
      `Next: ${CLI} explain ${x.id}; if it is stuck, ${CLI} resume ${x.id} --reason context`,
  );
  return [...none, ...gone, ...silent, ...spinning];
}

/**
 * TRACK-ENDQ-1: running tasks whose attempts have all ended while their branch has no commits ahead of the base, so
 * `receive` would refuse them ("nothing to receive") and the board would show them running for ever (PERM-12 and
 * SETTINGS-CUT-C, 14.12). One ENDED line each with the command that moves it. A task whose track asked the owner only in
 * free text already waits on the owner in decide (an open track-question block), so it gets no line. One git rev-list
 * per candidate only; a branch git cannot read gets no line.
 * @returns {{ id: string, line: string }[]}
 */
export function endedItems(queue) {
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (o.status !== 'running' || L.isExternalRow(o)) continue;
    const attempts = Array.isArray(o.attempts) ? o.attempts : [];
    if (!attempts.length || AT.hasOpen(attempts)) continue;
    const block = L.openBlockOf(o);
    const asked = block?.code === 'track-question';
    const all = asked && Array.isArray(block.registered) ? block.registered : [];
    // Fix round 2 (M1): only this round's questions count (merge/receive.mjs roundQuestions, shared with receive). An
    // earlier round's answered question beside a new free-text one is free text: decide already lists it, no line.
    const { mine: registered, open } = roundQuestions(queue, o, all);
    const total = all.length + (Number(block?.unfilled) || 0);
    // Fix round 1 (M1): every registered question answered while the block stayed open (the 14.12 order) is a line too.
    const answered = asked && registered.length > 0 && !open.length;
    if (asked && (registered.length < total || !registered.length)) continue;
    const branch = o.branch ?? branchFor(o.id);
    const count = branchAhead(branch); // WINHIDE-2: the round's one for-each-ref
    if (count == null) continue;
    const outcome = AT.current(o)?.outcome ?? 'ended';
    const reads = deliveryOf(o) === 'report'; // CLW-2, DELIVERY-KIND-1: its delivery is the report, not commits
    if (Number(count) > 0) {
      // HF2-PULSE (B1b): commits, but a report that is not a delivery: no RECEIVE line comes, so this one names it.
      const bad = notDeliveredReports(queue, [o.id]).get(o.id);
      if (bad)
        out.push({
          id: o.id,
          line: `ENDED ${o.id}: running, but every attempt has ended (${outcome}) and ${notDeliveryText(bad)}. Next: ${notDeliveryNext(o.id, bad)}`,
        });
      continue;
    }
    out.push({
      id: o.id,
      line: `ENDED ${o.id}: running, but every attempt has ended (${outcome}) and ${branch} has no commits ahead of ${BASE}, so ${reads ? `receive takes only a finished report (${o.delivery ? 'delivery report' : `class ${o.class}`}: track-result.md with RESULT status=DONE)` : 'receive refuses it'}. ` +
        (answered
          ? `The owner has answered its question(s) (${registered.join(', ')}). Next: ${CLI} receive ${o.id} (closes the question and puts it back in the queue for fill)`
          : open.length
          ? `Its track asked the owner (${open.join(', ')}). Next: ${CLI} receive ${o.id} (moves it to waiting on you)`
          : `Next: ${CLI} receive ${o.id} (a registered owner question moves it to waiting on you), else ${CLI} resume ${o.id} --reason context or ${CLI} set ${o.id} waiting`),
    });
  }
  return out;
}

/**
 * Free slots with tasks that can start, as at most one line. Nothing while a start guard stops new starts.
 * PULSE-IDLE-1: `state` (when given) gets { slotsFree, startable }: the free agent slots after the start guards (0 while
 * a guard stops starts) and how many can start, for the JAMMED items (lib/pulseJammed.js).
 */
export function startItems(queue, scratch, state = {}) {
  state.slotsFree = 0;
  state.startable = 0;
  state.startIds = [];
  const load = measureLoad();
  const usage = dailyUsageFor(queue);
  const guard = L.startGuard(queue, usage, { cursor: readCursor(), load });
  const uncommitted = roundStatus()?.map((u) => u.path) ?? uncommittedPaths(); // a failed read is said there
  // U2 (audit P0-4.4): a soft stop (budget, night, wind-down) still starts a red base's fix task.
  if (guard) {
    const pass = L.baseFixPass(queue, usage, guard, { cursor: readCursor(), load, uncommitted });
    return pass ? [`START ${pass.line} Next: ${CLI} fill --scratchpad ${scratch}`] : [];
  }
  const now = Date.now();
  // AUD-B1-5 (13c): the slots first. With none free (read, not unknown) nothing can start, so the triage state and its
  // git spawns (rev-list per candidate) are skipped; selectNext would give no task anyway, except a fix or unblock task
  // (it may start past full slots, lib/logic/select.js take), so one waiting keeps the full path.
  let slotsRead = false;
  try {
    const available = L.spaceUse(queue, { now }).available;
    state.slotsFree = Math.max(0, load ? Math.min(available, L.loadSlotsFor(queue, load).newSlots) : available);
    slotsRead = true;
  } catch {
    state.slotsFree = 0; // error-ignored: no slot reading, no JAMMED item
  }
  if (slotsRead && state.slotsFree === 0) {
    const G = require('./lib/logic/guards.js');
    if (!queue.tasks.some((o) => o.status === 'waiting' && (G.unblocks(o) || G.isFixTask(o)))) return [];
  }
  const triage = triageState(queue, { uncommitted });
  const startable = L.selectNext(queue, now, { uncommitted, load, skip: triage.skip }).map((v) => v.id);
  // A task waiting on a triage verdict: fill prints its step, unless the step was given recently (an agent may run).
  const slotted = new Set(L.selectNext(queue, now, { uncommitted, load }).map((v) => v.id));
  const triageDue = triage.list.filter((x) => !x.asked && slotted.has(x.id)).map((x) => x.id);
  state.startable = startable.length + triageDue.length;
  state.startIds = [...startable, ...triageDue]; // STALL-WAKE-1: the waiting tasks that could start, for the fingerprint
  if (!startable.length && !triageDue.length) return [];
  const parts = [];
  if (startable.length) parts.push(`${startable.length} task(s) can start (${startable.join(', ')})`);
  if (triageDue.length) parts.push(`${triageDue.length} need an intake triage first (${triageDue.join(', ')})`);
  return [`START ${parts.join(', ')}. Next: ${CLI} fill --scratchpad ${scratch}`];
}

/**
 * PULSE-IDLE-1 (lib/pulseJammed.js): with free slots and nothing to start, a JAMMED line per review or picked task with
 * no agent whose files block the waiting tasks (and one when many wait only on dependencies). `busy`: the tasks a
 * receive or merge run works on now (a running wait-mode run, a live receive claim), which are never named.
 * Returns { items, ids }. Never throws: an error gives no JAMMED line.
 */
/** The tasks a receive or merge run works on now (a running wait-mode run, a live receive claim). May throw. */
export function busyIds() {
  return require('./lib/pulseWake.js').busyFrom(runFacts(Date.now()), SW.receiveClaimIds(FOLDER));
}

/** Throws when `fn`, which reports a failed read through onError and goes on, could not read something. */
function strictly(fn) {
  const failed = [];
  const out = fn((e) => failed.push(e));
  if (failed.length) throw new Error(`state cannot be read: ${failed[0]?.message ?? failed[0]}`);
  return out;
}

/** trackReport that throws when a report (or its folder) is there and cannot be read, instead of saying "no report". */
export function reportStrict(o, fsx = fs) {
  return strictly((onError) => {
    const heard = (name) => (...a) => {
      try {
        return fsx[name](...a);
      } catch (e) {
        if (!['ENOENT', 'ENOTDIR'].includes(e?.code)) onError(e);
        throw e;
      }
    };
    const seen = { readdirSync: heard('readdirSync'), statSync: heard('statSync'), readFileSync: heard('readFileSync') };
    return L.findTrackReport(o.id, trackRoots(o), seen, path, AT.current(o)).report;
  });
}

/** busyIds that throws when the runs folder or a receive claim is there and cannot be read. */
function busyStrict() {
  const folder = require('./lib/waitMode.js').runsFolder(FOLDER);
  if (fs.existsSync(folder)) fs.readdirSync(folder);
  return require('./lib/pulseWake.js').busyFrom(runFacts(Date.now()), strictly((onError) => SW.receiveClaimIds(FOLDER, { onError })));
}

/** The live holder of the merge lock, or null; throws when a lock is there and cannot be read. */
export const mergeLockStrict = (folder = FOLDER) => strictly((onError) => MLK.heldBy(folder, { onError }));

/**
 * WEEKEND-REVIEW-1: the GONE tracks the sweep may resume by itself, with findSilent's filters: watched, on a branch in a
 * worktree, not picked by a person, not a cloud track, no report since the start; and not a delivery of this pulse, not
 * being received or merged. A batch merge's lock names no task, so it holds every one back until the next pulse. State
 * that cannot be read resumes nothing. The readers are for the tests; with an empty list none runs.
 */
export function resumableGone(queue, goneList, {
  found = [],
  branches = () => G.readWorktrees(gitRead).map((w) => w.branch).filter(Boolean),
  busy = busyStrict,
  mergeLock = mergeLockStrict,
  reportOf = reportStrict,
  heldBack = (o) => require('./lib/clientRunner.js').endedWithoutDelivery(o, { limits: queue.limits }),
  sleptMs = (from, to) => require('./lib/sleepGap.js').sleptIn(SW.readMemory(FOLDER), from, to),
} = {}) {
  if (!goneList.length) return [];
  try {
    const watched = new Map(L.silentCandidates(queue, new Set(branches())).map((o) => [o.id, o]));
    const taken = new Set([...busy(), ...(found ?? []).map((d) => d.id)]);
    const lock = mergeLock();
    if (lock && !(queue.tasks ?? []).some((o) => o.id === lock.task)) return [];
    if (lock) taken.add(lock.task);
    const M = require('./lib/logic/monitor.js');
    // BUILDER-CRASH-1: a builder that ended is named at once, but resumed by itself only after the quiet time, as before:
    // one that fails at every start (not signed in) would else start again at every pulse. The time the machine slept is
    // no quiet time (SLEEP-GAP-1), as for a launched track (sleepGap.js goneAwake).
    const quietMs = L.silentMinFor(queue) * 60_000;
    const now = Date.now();
    const awakeMs = (g) => g.quietMs - sleptMs(now - g.quietMs, now);
    return goneList.filter((g) => {
      const o = watched.get(g.id);
      if (!o || taken.has(g.id) || (g.sign === 'builder-ended' && !(awakeMs(g) >= quietMs))) return false;
      try {
        const report = reportOf(o);
        // A report findDeliveries holds back (a crash with uncommitted work) is no delivery here either: receive never gets it.
        return (!M.reportSinceStart(o, report) || heldBack(o)) && !M.reportNotDelivery(o, report);
      } catch {
        return false; // error-ignored: its report cannot be read, so its GONE line stays and nothing is resumed
      }
    });
  } catch {
    return []; // error-ignored: the GONE lines stay; the next pulse reads again
  }
}

/** AUTO-PARK-3: the tasks a running merge run works on now (busyFrom on the merge runs only, no receive claims). */
export function mergingIds() {
  const runs = runFacts(Date.now());
  return require('./lib/pulseWake.js').busyFrom((Array.isArray(runs) ? runs : []).filter((r) => r?.command === 'merge'), []);
}

/** AUTO-PARK-3: the START GRANT items (lib/autoUnblock.js grantStartLines); never throws. */
export function grantStartItems(queue, scratch) {
  try {
    return require('./lib/autoUnblock.js').grantStartLines(queue, { cli: CLI, scratch: scratch === '<scratchpad>' ? null : scratch });
  } catch {
    return []; // error-ignored: the rest of the pulse
  }
}

export function jammedFor(queue, state, { heldIds, found, reviewRows = null }) {
  try {
    const busy = busyIds();
    return require('./lib/pulseJammed.js').jammedItems(queue, {
      slotsFree: state.slotsFree,
      startable: state.startable,
      heldIds,
      busy,
      unreceived: new Set((found ?? []).map((d) => d.id)), reviewRows,
      cli: CLI,
      // HF-FLOW-A: a holder whose next step is a merge is a display line while merges are held (no wake for an exit 15).
      mergeHeld: !!L.mergeHoldOf(queue),
      holdOf: (o) => taskMergeHold(queue, o),
      config: CONFIG,
    });
  } catch {
    return { items: [], ids: new Set(), display: [] }; // error-ignored: the rest of the pulse
  }
}

/** Open wiring items on tasks whose merge ran: one line per task with the commands that close them. */
export function wiringItems(queue) {
  const WI = require('./lib/wiringItems.js');
  const ML = require('./lib/mergeLock.js');
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (o.status === 'cancelled') continue;
    const open = WI.openItems(o);
    if (!open.length) continue;
    const merged = o.status === 'done' || (ML.readState(FOLDER, o.id)?.steps_done ?? []).includes('merge');
    if (!merged) continue;
    const list = open.map((x) => `${x.id} ${x.file ?? '(no file)'}`).join(', ');
    const close = WI.closeCommands(o.id, open[0], CLI).join(' or ');
    out.push(
      `WIRING ${o.id}: ${open.length} open item(s) (${list}). Apply each on the base branch and commit it. ` +
        `Next: ${close}` +
        (o.status === 'done' ? '' : `, then ${CLI} merge ${o.id} --resume`),
    );
  }
  return out;
}

/**
 * FR-176: is the fix round for the task's open findings already running, delivered or under review? A FIX ROUTE line then
 * starts a second agent on the same branch. The checks are read in order, the ones that read files last (only a task that
 * would get the line comes here). A check that cannot be read (a broken attempt record) says no, so the line is given.
 * @param {object} o a review task
 * @param {{ now?: number, deliveries?: Function, busy?: Function, rows?: Function }} [facts] the file reads (a test passes its own)
 */
function fixRoundOnItsWay(o, { now = Date.now(), deliveries = findDeliveries, busy = busyIds, rows = (from) => timeLogRowsFrom(TIME_LOG, from) } = {}) {
  const says = (check) => {
    try {
      return Boolean(check());
    } catch {
      return false; // error-ignored: unknown is not running, the line is given as before
    }
  };
  return (
    // Reserved or running, or a warm agent that goes on with no report since (lib/reviewIdle.js reads the same two).
    says(() => AT.hasOpen(o.attempts.filter((x) => x?.state))) ||
    says(() => require('./lib/reviewIdle.js').openContinueRound(o)) ||
    says(() => require('./lib/errorRoute.js').answeredByRound(o, { cfg: CONFIG, cli: CLI })) ||
    says(() => deliveries({ tasks: [o] }).length) ||
    says(() => busy().has(o.id)) ||
    says(() => {
      const RH = require('./lib/logic/reviewHold.js');
      const from = Date.parse(o.review_at ?? o.t_receive ?? '');
      return RH.hasReviewers(o) && Number.isFinite(from) && RH.reviewerRuns(o, rows(from), { now }).running.length;
    })
  );
}

/**
 * ERR-ROUTE-1 (lib/errorRoute.js deliveryRoute): a review task with no open blocker whose open fix-round findings are
 * all code or CI kinds gets the ready `resume <id> --reason fix` line (no owner question); an architecture,
 * or security-design finding gets one OWNER CALL line with a recommendation. An error never hides the rest.
 * FR-176: no FIX ROUTE while that round runs, is delivered or is under review (fixRoundOnItsWay).
 */
export function fixRouteItems(queue, facts = {}) {
  const out = [];
  try {
    const ER = require('./lib/errorRoute.js');
    for (const o of queue.tasks ?? []) {
      if (o.status !== 'review' || L.openBlockOf(o)) continue;
      const r = ER.deliveryRoute(o, { cfg: CONFIG, cli: CLI });
      if (!r) continue;
      if (r.route === 'fix-round' && fixRoundOnItsWay(o, facts)) continue;
      out.push(
        r.route === 'fix-round'
          ? `FIX ROUTE ${o.id}: the open findings are ${r.classes.join(', ')} (errorRoute auto): a fix round, no owner question. Next: ${r.action}`
          : `OWNER CALL ${o.id}: an open finding needs the owner's call (${r.classes.join(', ')}). Recommend: read it and answer; ` +
              `${CLI} resume ${o.id} --reason fix registers the owner question and starts no round, unless the owner has answered the finding: then it starts the round.`,
      );
    }
  } catch {
    return out; // error-ignored: the rest of the pulse
  }
  return out;
}

/** The words of a question. */
const wordsOf = (said) => said.split(/[\s,;()[\]"'`]+/).map((w) => w.replace(/[.:?!]+$/, ''));

/**
 * The wiring items a question asks about, lower case: "<id> of <task>", also a list ("W1 and W2 of T"). An item's own
 * text, quoted as lib/wiringApply.js guardAsk does (one line, at most 300 characters), is left out: it may name another item.
 * So are its anchor and its line in backticks, cut at 60 characters, as applyEdit's reason in that question quotes them.
 */
function wiringAskedIn(said, { id: taskId, wiring }) {
  const { parseEdit } = require('./lib/wiringApply.js');
  const items = Array.isArray(wiring) ? wiring : [];
  const inReason = items.flatMap((x) => {
    const e = parseEdit(x?.full ?? x?.text);
    return e.error ? [] : [e.anchor, e.line.trim()].map((t) => `\`${t.length > 60 ? `${t.slice(0, 59)}…` : t}\``);
  });
  const quoted = [...items.flatMap((x) => [x?.full, x?.text]), ...inReason].map((t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 300));
  const longestFirst = quoted.filter(Boolean).sort((a, b) => b.length - a.length);
  const tokens = wordsOf(longestFirst.reduce((s, t) => s.replaceAll(t, ' | '), said.replace(/\s+/g, ' ')));
  const ids = new Set();
  tokens.forEach((t, i) => {
    if (t.toLowerCase() !== 'of' || tokens[i + 1] !== taskId) return;
    for (let j = i - 1; j >= 0 && /^(?:w\d+|and)$/i.test(tokens[j]); j -= 1) ids.add(tokens[j].toLowerCase());
  });
  return ids;
}

/**
 * The open, registered owner questions of a task (what it waits on, and what its track registered):
 * { id, text, words, wiring }. `words` is what a question names: the findings its last sentence lists (doneCheck.js
 * askedAbout; a finding quoted before it may mention another key), else its whole text and context. `wiring` is
 * wiringAskedIn of the whole text and context.
 */
function openQuestionsOf(o, queue, wait) {
  const { askedAbout } = require('./lib/doneCheck.js');
  const done = new Set(queue.resolved ?? []);
  const own = Object.entries(queue.question ?? {}).filter(([, q]) => q?.track === o.id).map(([id]) => id);
  return [...new Set([...(wait?.ids ?? []), ...own])]
    .filter((id) => queue.question?.[id] && !done.has(id))
    .map((id) => {
      const q = queue.question[id];
      const text = String(q.text ?? '');
      const said = `${text} ${q.context ?? ''}`;
      const names = askedAbout(q);
      return { id, text, words: new Set(names.length ? names : wordsOf(said)), wiring: wiringAskedIn(said, o) };
    });
}

/**
 * WAKE-ONCE-1: the lines that only wait on the owner, for lib/pulseSaid.js (`once`): said once, and again when the item
 * changes. Only when an open owner question for the item is registered. Without one nobody has asked the owner, so the
 * line is the session's own next step and is said on every pulse:
 *   OWNER CALL  the questions name every open finding that needs the owner (lib/errorRoute.js ownerCalls), by its key
 *   WIRING      the questions name every open item as "<id> of <this task>" (lib/wiringApply.js guardAsk writes it so); a
 *               file or a bare id is not enough: two items can share a file, and every task has a W1
 *   JAMMED      everything the holder waits on the owner for is a registered question
 * The signature is the item itself, not the line: how many tasks a holder blocks changes without news for the owner.
 * `label` (the task and its question ids) is what the Unchanged line names.
 * @returns {Map<string, { key: string, sig: string, kind: 'owner', label: string }>}
 */
export function ownerOnlyLines(queue, lines) {
  const out = new Map();
  try {
    const ER = require('./lib/errorRoute.js');
    const WI = require('./lib/wiringItems.js');
    const waitOf = require('./lib/autoUnblock.js').ownerWaitOf;
    const byId = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
    for (const line of lines ?? []) {
      const m = /^(WIRING|JAMMED|OWNER CALL) (\S+): /.exec(String(line));
      const o = m ? byId.get(m[2]) : null;
      if (!o) continue;
      const wait = waitOf(o, queue);
      const open = openQuestionsOf(o, queue, wait);
      let asked = [];
      let item;
      if (m[1] === 'JAMMED') {
        // A wait with no question id (a block nothing is registered on, or a track question left out) is not asked yet.
        const unasked = !wait || wait.why.some((w) => /^(?:owner|track) question$/.test(w)) || Number(L.openBlockOf(o)?.unfilled) > 0;
        const waits = open.filter((q) => wait?.ids.includes(q.id));
        if (!unasked && waits.length === wait.ids.length) asked = waits;
        item = [o.status, wait?.why];
      } else {
        const call = m[1] === 'OWNER CALL';
        const names = call ? ER.ownerCalls(o).map((x) => x.key ?? x.code) : WI.openItems(o).map((x) => String(x.id ?? '').toLowerCase());
        const namedBy = (q) => names.filter((n) => n && (call ? q.words : q.wiring).has(String(n)));
        if (names.length && names.every((n) => open.some((q) => namedBy(q).includes(n)))) asked = open.filter((q) => namedBy(q).length);
        item = call
          ? (o.review_items ?? []).filter((x) => x?.status === 'open').map((x) => [x.key, x.sha, x.severity, x.class, x.text])
          : [WI.openItems(o).map((x) => [x.id, x.file, x.text]), o.status];
      }
      if (!asked.length) continue;
      const sig = JSON.stringify([item, asked.map((q) => [q.id, q.text])]);
      out.set(line, { key: `owner ${m[1]} ${o.id}`, sig, kind: 'owner', label: `${o.id}: ${asked.map((q) => q.id).join(' ')}` });
    }
  } catch {
    return new Map(); // error-ignored: unknown is not the owner's, so every line is said
  }
  return out;
}

/** Proposals the pulse's auto-accept would take now, tried on a copy so nothing is accepted here. */
export function autoAcceptItems(queue) {
  // PERF (11.12): the copy of a 5 MB queue took about 57 ms on every pulse; without a proposal there is nothing to try.
  if (!(queue.tasks ?? []).some((t) => t.status === 'proposed')) return [];
  try {
    const took = autoAcceptIn(structuredClone(queue));
    return took.length
      ? [`AUTO-ACCEPT ${took.length} proposal(s) fit the owner's rules (${took.map((x) => x.id).join(', ')}). Next: ${CLI} orchestrator pulse`]
      : [];
  } catch {
    return [];
  }
}

/**
 * MB-1: review tasks that pay to merge as one batch (cli/merge.mjs batchPulseItem, lib/batchMerge.js batchTrigger):
 * one MERGE BATCH item while the rule holds, with the read-only plan as the next command. Nothing is merged here.
 */
export function batchItems(queue, { entries = null } = {}) {
  if (L.mergeHoldOf(queue)) return []; // MERGE-HOLD-1: no merge to point at while merges are held
  // MERGE-HOLD-TASK-1: a task held back by itself is not in the batch the item names.
  const free = queue.merge_hold == null ? queue : { ...queue, tasks: (queue.tasks ?? []).filter((o) => !taskMergeHold(queue, o)) };
  const b = batchPulseItem(free, { entries });
  return b ? [b.line] : [];
}

/**
 * QUOTA-LABEL-1: the weekly quota line, `QUOTA: 42 % (measured, 12 min old; 5-hour window 30 %)`, with the forecast's
 * pctLabel so a measured percent reads apart from an estimate (lib/queueMascot.js quotaText, the board's {pq} wording).
 * Only with a calibrated quota or Claude's own reading, as on the board. Display only, never an item; null on any error.
 */
export function quotaLine(queue) {
  try {
    const CH = require('./lib/queueCapacity.js');
    const M = require('./lib/queueMascot.js');
    // LOG-USAGE-IDX-1: the usage sidecar (times.jsonl.usage.idx) reads only the bytes appended since the last call.
    const events = require('./lib/store/logBackend.js').usageEventsOf(TIME_LOG);
    const calibrated = queue.capacity?.usd_per_100 != null || !!queue.capacity?.calibrations?.length;
    const q = M.quotaFromForecast(CH.forecast({ queue, events, observed: CH.readObserved(FOLDER) }), { calibrated });
    const text = M.quotaText({ pct: q.quotaPct, label: q.quotaLabel, fiveHour: q.fiveHourPct });
    return text ? `QUOTA: ${text}` : null;
  } catch {
    return null; // error-ignored: a display line; the pulse goes on without it
  }
}

/** The machine queue's one line (lib/gateQueueView.js), or null. Never throws: display only. */
export function gateQueueLine() {
  try {
    const { config } = require('./lib/queueConfig.js');
    const GQ = require('./lib/gateQueue.js');
    const setup = GQ.setupFrom(config());
    if (!setup.enabled) return null;
    const V = require('./lib/gateQueueView.js');
    // GATE-FASTLANE-1 item 3: every lane (gate slots, receive lane, fast lane), so a receive waiting for the receive
    // lane is counted; the gate slots alone said "0 waiting" while two receives waited.
    return V.pulseLine(GQ.machineSnapshot(setup, V.snapshot, { evidenceLock: PR.evidenceLockRoot() }), { slots: setup.slots });
  } catch {
    return null; // error-ignored: a line that cannot be read is no line
  }
}

/**
 * CI-SCHEDULED-1: the notices of red scheduled CI runs on the base branch not told yet, as { items, mark }; mark() once they
 * are printed. Asks GitHub at most every few hours (lib/ciWatch.js SCHEDULED_EVERY_MS), in its own process with a time
 * limit. Nothing with push.ciWatch off, and nothing on a run --once tick, which nobody reads. Never throws.
 */
export function scheduledCi() {
  try {
    const CW = require('./lib/ciWatch.js');
    if (process.env.QUEUE_TICK === 'run-once' || !CW.ciWatchSetup(CONFIG).enabled) return { items: [], mark: () => {} };
    const store = CW.scheduledStore(FOLDER);
    if (CW.scheduledDue(store.load(), Date.now()))
      spawnSync(process.execPath, [path.join(HERE, 'cli', 'ciWatch.mjs'), '--scheduled'], { stdio: 'ignore', timeout: 90_000, windowsHide: true });
    const { items, mark } = CW.scheduledNews({ ...store, base: BASE });
    return {
      items,
      mark: () => {
        try {
          mark();
        } catch {
          // error-ignored: not marked, so it is told again
        }
      },
    };
  } catch {
    return { items: [], mark: () => {} }; // error-ignored: the rest of the pulse; the next read tries again
  }
}

// ---- The stuck sweep (JAM-9) ----------------------------------------------------------------------------------

/** The gate queue's holders and waiters ({} when it is off or cannot be read). */
export function gateSnapshot() {
  return PR.gateSnapshot();
}

/**
 * FR-58: the tracks (of `ids`) whose agent waits in the gate queue or holds a slot there (JAM-9's
 * stuckSweep.waitingForGate on the snapshot), as { ids, lines }: one WAITING line each. Read only, never throws.
 */
export function gateWaiting(ids, gate) {
  const out = { ids: new Set(), lines: [] };
  for (const id of new Set(ids)) {
    try {
      const g = SW.waitingForGate(id, gate);
      if (!g) continue;
      out.ids.add(id);
      out.lines.push(SW.gateWaitText(id, g));
    } catch {
      // error-ignored: no gate fact for this track, its own line stays
    }
  }
  return out;
}

/** The running wait-mode runs, with how long each has been quiet (no new output; the newest of its files). */
export function runFacts(now) {
  return PR.runFacts(FOLDER, now);
}

/** The background waiter's heartbeat (cli/wait.mjs; removed on a clean exit): alive false = killed. Null when none. */
export function waiterFact(now) {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(FOLDER, 'wait-heartbeat.json'), 'utf8'));
    const beat = Date.parse(h?.beatAt ?? '');
    if (Number.isFinite(beat) && now - beat < 5 * 60_000) return { pid: h.pid ?? null, alive: true };
    const alive = h?.pid ? require('./lib/pidIdentity.js').holderAlive({ pid: Number(h.pid), started: h.startedAt }) : false;
    return { pid: h?.pid ?? null, startedAt: h?.startedAt ?? null, beatAt: h?.beatAt ?? null, alive };
  } catch {
    return null; // no waiter file: nobody waited, or it ended cleanly
  }
}

/** The base health entry (cli/baseHealth.mjs HEALTH_FILE) as show reads it (a later green full gate counts), or null. */
export function baseFact() {
  try {
    const BH = require('./lib/baseHealth.js');
    return BH.withFullGate(BH.readState(path.join(FOLDER, 'base-health.json')), { folder: FOLDER, cfg: CONFIG }).current;
  } catch {
    return null;
  }
}

/**
 * What the sweep looks at (lib/stuckSweep.js detect). `silent` and `gone` only from the full pulse (it reads git).
 * SWEEP-APPROVAL-1: a silent track that waits for the owner's approval is left out, so it is not resumed (a second agent
 * beside the waiting one) and keeps its SILENT line.
 * `rows`: the caller's time log rows (cli/tracks.mjs timeLogOnce), else one read here for all of the NO AGENT check.
 */
export function stuckFacts(queue, { scratch = null, found = null, silent = [], gone = [], gate = {}, now = Date.now(), rows = timeLogOnce(queue).rows } = {}) {
  const approvals = approvalWaits(queue, silent.map((x) => x.id));
  const deliveries = [];
  const reports = {};
  for (const d of found ?? findDeliveries(queue)) {
    // JAM-9d: commits the branch has over the base (0: the work is already on main, so no receive). null: not known.
    const t = queue.tasks.find((o) => o.id === d.id);
    const ahead = branchAhead(t?.branch ?? `${PREFIX}${d.id}`); // WINHIDE-2: the round's one for-each-ref
    deliveries.push({ id: d.id, status: d.status, mtimeMs: d.mtimeMs, ahead });
    if (d.status !== 'PARTIAL') continue;
    try {
      reports[d.id] = trackReport(queue.tasks.find((o) => o.id === d.id)).report?.text ?? '';
    } catch {
      reports[d.id] = '';
    }
  }
  let ciWatchOn = false;
  try {
    ciWatchOn = require('./lib/ciWatch.js').ciWatchSetup(CONFIG).enabled === true;
  } catch {
    ciWatchOn = false;
  }
  return {
    now,
    scratch,
    tasks: queue.tasks ?? [],
    deliveries,
    reports,
    base: baseFact(),
    ciWatchOn,
    // The CI file's own red (ci-health.json): with push.ciRedBlocksMerge off the base file never says it (audit 11.12).
    ciRed: (() => {
      try {
        const BH = require('./lib/baseHealth.js');
        return BH.ciRedOpen(BH.readCiState(FOLDER));
      } catch {
        return null;
      }
    })(),
    // HF-FLOW-B: the noAgent row's facts (commits ahead, the holding worktree and its dirt) for the NO AGENT list.
    noAgent: (() => {
      try {
        return SW.noAgentFacts(findWithoutAgent(queue, { rows }), { base: BASE, git: round?.git ?? gitRead, ahead: roundAhead });
      } catch {
        return []; // error-ignored: the rest of the sweep
      }
    })(),
    silent: silent.filter((x) => !approvals.has(x.id)),
    gone,
    gate,
    runs: runFacts(now),
    receiveClaims: SW.receiveClaimIds(FOLDER),
    waiter: waiterFact(now),
  };
}

/**
 * HF2-PULSE (B2a): the track tips a receive or merge run gates, read as lib/waitMode.js trackTipsOf reads them (each
 * positional word of keyArgs that can be a task id, `<branchPrefix><id>`, null when git has no such branch). [] for
 * any other command, so its key stays as it was.
 */
export function runTips(command, args) {
  if (command !== 'receive' && command !== 'merge') return [];
  return require('./lib/waitMode.js')
    .keyArgs(command, args)
    .filter((w) => typeof w === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(w))
    .map((id) => branchTip(`${PREFIX}${id}`)); // WINHIDE-2: the round's one for-each-ref (a branch head is a commit)
}

/**
 * BATCH-LOCK-1 (FR-105): the line when a merge holds the merge lock, or null when none does. Every merge of an auto
 * batch would exit 1 on a held lock ("another merge is running"), so the batch waits for the next pulse instead.
 */
export function mergeLockWait(ids) {
  const h = MLK.heldBy(FOLDER);
  if (!h) return null;
  return `AUTO BATCH waits for ${h.command ?? 'merge'} ${h.task ?? '?'} (pid ${h.pid ?? '?'}): the merge lock is held; ${ids.length} task(s) ready to merge (${ids.join(' ')}).`;
}

export const baseHead = () => branchTip(BASE);

/**
 * The tasks ready to merge (lib/batchMerge.js mergeReady), oldest delivery first. Read only. BM-AUDIT-2 (P1-4.1): a
 * task ready on receive's record is checked against the evidence store too (cli/merge.mjs evidenceGate; `entries` is
 * the pulse's one reader), so a red entry on its tip keeps it out of the count.
 */
export function autoReady(queue, found, x = {}) {
  return autoReadyFacts(queue, found, x).filter((c) => !c.receiving).map((c) => c.id);
}

/**
 * autoReady's tasks with the facts read for them ({ id, task, tip, gate, blockCode, receiving }), oldest delivery first: the
 * auto merge of one (AUTO-MERGE-ONE-1, lib/batchMerge.js autoOneDecision) checks its guards on them with no second git read.
 * BATCH-SAFE-PACK-1: `receiving` is why a task whose receive still runs may not merge yet, else null (receiveRunningStop,
 * as merge --batch asks it); lib/batchMerge.js autoReviewed keeps such a task out of the count and the run, with the reason.
 */
export function autoReadyFacts(queue, found, { entries = evidenceReader(), receiving = receiveRunningStop } = {}) {
  const pending = new Map((found ?? []).map((d) => [d.id, d.status ?? 'a report']));
  const out = [];
  const review = (queue.tasks ?? [])
    .filter((o) => o.status === 'review')
    .sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
  for (const o of review) {
    const tip = taskTip(o); // WINHIDE-2: the round's one for-each-ref
    if (isSent(o, tip)) continue; // this very commit waits in its pull request, for the team
    const f = { tip, unreceived: pending.get(o.id) ?? null, blockCode: L.openBlockOf(o)?.code ?? null };
    if (!BM.mergeReady(o, f).ok) continue;
    const gate = evidenceGate(o, tip, entries);
    if (!BM.mergeReady(o, { ...f, gate }).ok) continue;
    out.push({ id: o.id, task: o, tip, gate, blockCode: f.blockCode, receiving: receiving(o.id) });
  }
  return out;
}

/**
 * Whether this pulse-check runs from a track worktree (its cwd is on `<branchPrefix><id>`). The autonomy steps that
 * write the queue through a spawned command (cwd MAIN_TREE: the command's own track check never sees the caller) do
 * nothing then (cicd-RV30). cicd-RV38: a detached HEAD in a linked worktree counts too (a track agent detaches its
 * branch at handover, and then no branch name says "track"); AU.trackWorktreeVerdict holds the rule. Asked once per
 * pulse. Never throws: a cwd git cannot read is no track worktree.
 */
let trackWorktreeCache;
export function fromTrackWorktree() {
  if (trackWorktreeCache !== undefined) return trackWorktreeCache;
  try {
    const trackBranch = trackBranchHere();
    const git = (args) => {
      if (trackBranch) return '';
      const r = spawnSync('git', ['-C', process.cwd(), ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
      return r.status === 0 ? String(r.stdout ?? '').trim() : '';
    };
    const head = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const dirs = head === 'HEAD' ? git(['rev-parse', '--git-dir', '--git-common-dir']).split(/\r?\n/) : [];
    trackWorktreeCache = AU.trackWorktreeVerdict({ trackBranch, head, gitDir: dirs[0], commonDir: dirs[1], cwd: process.cwd() });
  } catch {
    trackWorktreeCache = false; // error-ignored: not a git tree, so not a track worktree
  }
  return trackWorktreeCache;
}

/**
 * The red command's own output from the red receive's gates.mjs log (gates-receive-<id>.log beside gates-<id>.md, the
 * file receive wrote), or null: no log, a log from another run (its time outside the red run's window), or no section
 * for the command. The brief's 40-line tail is never used: it rarely holds vitest's whole failure list.
 */
export function redOutput(o, command) {
  const g = o.gate_check ?? {};
  if (!g.file || !command) return null;
  try {
    const file = path.join(path.dirname(g.file), `gates-receive-${o.id}.log`);
    if (!AU.logInWindow(fs.statSync(file).mtimeMs, g)) return null; // a log from another run
    return AU.commandSection(fs.readFileSync(file, 'utf8'), command);
  } catch {
    return null; // error-ignored: no output, so the failing files are not known (no automatic round)
  }
}

export const SAFE_BRANCH = /^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]+$/;

/**
 * The files the task's branch changes since its merge base that still differ from the base tip (autoUnblock.js
 * parkGuard's "unmerged changes"):`git diff --name-only <base>...<branch>` less the files equal on both tips. null when git cannot tell.
 */
export function unmergedFiles(o) {
  const branch = String(o?.branch ?? `${PREFIX}${o?.id}`);
  if (!SAFE_BRANCH.test(branch) || !SAFE_BRANCH.test(BASE)) return null;
  const list = (args) => {
    const out = gitRead(args);
    return out == null ? null : String(out).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  };
  const ours = list(['diff', '--name-only', `${BASE}...${branch}`, '--']);
  if (ours == null) return null;
  const differ = list(['diff', '--name-only', BASE, branch, '--']);
  if (differ == null) return null;
  const set = new Set(differ);
  return ours.filter((f) => set.has(f));
}

/** The free run slots now, as startItems reads them (0 while a start guard stops starts or on any error). */
export function slotsNow(queue) {
  try {
    const load = measureLoad();
    if (L.startGuard(queue, dailyUsageFor(queue), { cursor: readCursor(), load })) return 0;
    const available = L.spaceUse(queue, { now: Date.now() }).available;
    return Math.max(0, load ? Math.min(available, L.loadSlotsFor(queue, load).newSlots) : available);
  } catch {
    return 0; // error-ignored: no slot reading, no automatic resume
  }
}

// ---- The time log, parsed once per pulse (PULSE-PARSE; plans/token-and-load-review-2026-12-10.md section 6.1) ----
// findSilent, findSpinning and findGone (through attemptRows) each read and parsed the time log on every pulse (2.1 MB,
// about 1,100 rows a day), and attemptRows' label lookup read whole transcripts. pulseLog reads the log once, lazily,
// from the earliest window any of them needs, and hands the same rows to each (`rows` is a function, so a pulse with
// no active task reads nothing). The current file is read from a saved byte offset: the sidecar <time log>.pulse.idx
// (family 'log-index', lib/store/families.js) holds { version, headLen, head, offset, before }: every row in bytes
// [0, offset) is older than `before` (ms). It is trusted only while the log still starts with the hashed head (no
// rotation or rewrite), is at least `offset` long and the window starts at or after `before`; anything else reads the
// whole current file, as before. A window that reaches into a monthly archive (the 7-day margin of
// lib/timeLogArchive.js readText) reads through readTimeLog, as before. The sidecar is written only when it moves.
// Friction: rows older than the window are no longer handed out; every caller windows by time already. A row without a
// time before the offset is skipped (only a torn or foreign line has none).

export const PULSE_IDX_VERSION = 1;
/** How much of the log's start the sidecar's head hash covers. */
export const PULSE_IDX_HEAD = 512;
/** How far before the window the next offset is put, so rows written a little out of order stay on the safe side. */
export const PULSE_IDX_SLACK_MS = 15 * 60_000;
/** lib/timeLogArchive.js MARGIN_MS: an archive that ended less than this before the window is still read. */
export const ARCHIVE_MARGIN_MS = 7 * 86_400_000;
/** How much of a transcript the label lookup reads: the label is in the first user message, the mission. */
export const LABEL_HEAD_BYTES = 64 * 1024;

export const hashHead = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);

/** Bytes [from, to) of a file (fewer when it is shorter). Throws as openSync does. */
export function readBytes(file, from, to) {
  const len = Math.max(0, to - from);
  if (!len) return Buffer.alloc(0);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    return buf.subarray(0, fs.readSync(fd, buf, 0, len, from));
  } finally {
    fs.closeSync(fd);
  }
}

/** The rows of a buffer of JSON lines with the byte where each line starts; bad lines skipped (as TK.readRows). */
export function rowsWithStarts(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    const line = buf.toString('utf8', pos, end).trim();
    if (line) {
      try {
        // end: the byte after the row's newline (null for a last line with no newline yet, which may still grow).
        out.push({ row: JSON.parse(line), start: pos, end: nl < 0 ? null : nl + 1 });
      } catch {
        /* half line from a concurrent writer */
      }
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return out;
}

/**
 * The time log rows a window starting at `fromMs` needs, read from the saved offset (see above). `fallback(from)` is the
 * old full read (readTimeLog), used for no window, a window that reaches into an archive, and any read error.
 * @returns {object[]}
 */
export function timeLogRowsFrom(log, fromMs, { fallback = (from) => readTimeLog({ from }), archives = (f) => require('./lib/timeLogArchive.js').archives(f) } = {}) {
  if (!Number.isFinite(fromMs)) return fallback(null);
  try {
    if (archives(log).some((x) => x.endMs + ARCHIVE_MARGIN_MS >= fromMs)) return fallback(fromMs);
    const size = fs.statSync(log).size;
    const idx = `${log}.pulse.idx`;
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(idx, 'utf8'));
    } catch {
      saved = null; // no sidecar yet, or a broken one: read the whole file
    }
    const trusted =
      saved?.version === PULSE_IDX_VERSION &&
      Number.isInteger(saved.offset) &&
      Number.isInteger(saved.headLen) &&
      Number.isFinite(saved.before) &&
      saved.offset >= 0 &&
      saved.offset <= size &&
      // The head hash covers the log's first bytes as the writer saw them; an empty head proves nothing about a file
      // the offset points into (review L1).
      saved.headLen === Math.min(PULSE_IDX_HEAD, size) &&
      (saved.offset === 0 || saved.headLen > 0) &&
      fromMs >= saved.before &&
      hashHead(readBytes(log, 0, saved.headLen)) === saved.head;
    const start = trusted ? saved.offset : 0;
    const list = rowsWithStarts(readBytes(log, start, size));
    // The next offset: the first row at or after the window (less the slack); every row before it is older than `before`.
    let before = trusted ? saved.before : 0;
    let offset = start;
    const cut = fromMs - PULSE_IDX_SLACK_MS;
    let hit = false;
    let pastOld = null; // the end of the last complete row read so far, when no row in the window came yet
    for (const x of list) {
      const t = Date.parse(x.row?.time ?? '');
      if (Number.isFinite(t) && t >= cut) {
        offset = start + x.start;
        hit = true;
        break;
      }
      if (Number.isFinite(t)) before = Math.max(before, t + 1);
      if (x.end != null) pastOld = x.end;
    }
    // Every row older than the window: the offset moves past them, or the same chunk was read again each pulse (audit
    // 11.12). A last line without a newline is left for the next read.
    if (!hit && pastOld != null) offset = start + pastOld;
    if (!trusted || offset !== start) {
      const headLen = Math.min(PULSE_IDX_HEAD, size);
      try {
        const text = `${JSON.stringify({ version: PULSE_IDX_VERSION, headLen, head: hashHead(readBytes(log, 0, headLen)), offset, before })}\n`;
        require('./lib/store/fileBackend.js').writeText(idx, text, { json: true });
      } catch {
        // error-ignored: the sidecar is a shortcut; the next pulse reads the whole file
      }
    }
    return list.map((x) => x.row);
  } catch {
    return fallback(fromMs);
  }
}

/**
 * The track label an agent's mission gives it, from the first LABEL_HEAD_BYTES of its transcript (the mission is the
 * first user message; a whole transcript can be tens of MB). null when there is no transcript, no mission in the head,
 * or no label in it, as attemptRows' lookup gives.
 */
export function labelFromHead(file, bytes = LABEL_HEAD_BYTES) {
  if (!file) return null;
  let buf;
  try {
    buf = readBytes(file, 0, bytes);
  } catch {
    return null;
  }
  // Only complete lines, unless the whole file fit: a cut JSON line would not parse.
  const text = (buf.length < bytes ? buf : buf.subarray(0, buf.lastIndexOf(0x0a) + 1)).toString('utf8');
  const first = text ? L.firstUserMessage(text) : null;
  return first ? TK.trackFromText(first) : null;
}

/**
 * The pulse's time log: `rows()` reads it once (timeLogRowsFrom, from the earliest window of the active tasks and the
 * open attempts) and keeps the rows; `goneRows()` gives findGone what attemptRows would (labels from the transcript
 * heads), or null when no attempt is open or the GONE check is off, so findGone reads nothing either.
 * Exported for __tests__/fixtures/pulseParseMeasure.mjs (the before/after timing).
 */
export function pulseLog(queue) {
  const tasks = queue?.tasks ?? [];
  // As findGone and attemptRows: running or reviewed tasks with an open attempt, from the oldest open reservation.
  const open = tasks.filter((o) => ['running', 'review'].includes(o?.status) && AT.hasOpen(o.attempts));
  const attemptFrom = open.length
    ? Math.min(...open.flatMap((o) => o.attempts.filter((x) => x.state !== 'ended').map((x) => Date.parse(x.reserved))))
    : null;
  // activeFrom is null both for no active task and for one without a start time (then: read everything).
  const anyActive = tasks.some((o) => ['running', 'review', 'picked'].includes(o?.status));
  const active = anyActive ? (activeFrom(tasks) ?? Number.NaN) : null;
  const windows = [active, attemptFrom].filter((x) => x != null);
  const from = windows.length && windows.every((x) => Number.isFinite(x)) ? Math.min(...windows) : Number.NaN;
  let cache = null;
  const rows = () => (cache ??= timeLogRowsFrom(TIME_LOG, from));
  const goneRows = () => {
    if (!open.length || !(L.silentMinFor(queue) > 0)) return null;
    const clients = require('./lib/clients/index.js').clientsByAgent(rows());
    const label = (agentId) => labelFromHead(findTranscript(agentId, clients.get(agentId)));
    return AT.relabelRows(rows(), label, { from: attemptFrom });
  };
  return { rows, goneRows };
}
