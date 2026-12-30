// =============================================================
// cli/merge/afterMerge.mjs: the last step of `ravenseat merge`: the merge state after the flow, the stop reports
// (the merge guard, a conflict with its context for the fix round, a moved branch, what --resume can still do), and on
// success the bookkeeping on the task (verification, times, size, changed files, blockers closed, the partial remark),
// the cleanup after the merge (tidyAfterMerge, deleteCloudBranch) and the closing lines and exit code.
//
// Why a module: the merge flow in steps (SPLIT-1, see cli/merge.mjs). Moved as it was: same output, exit codes and files;
// afterMerge is the end of cmdMerge, cut at its seam.
//
// Used by: cli/merge.mjs (cmdMerge, finishBatch), cli/merge/mergeChecks.mjs (tidyAfterMerge on a resume of a done task, stillFinishing),
//   cli/merge/mergeSteps.mjs (releaseBeforeFill).
// Tested in: lib/__tests__/mergeLockShort.test.ts, lib/__tests__/queueOrchestrator.test.ts,
// __tests__/queueMergeResume.test.ts, __tests__/eventRowsCli.test.ts,
//   lib/__tests__/conflictPredict.test.ts, lib/__tests__/tidy.test.ts, lib/__tests__/queueCloudTracks.test.ts,
//   lib/__tests__/mergeGuard.test.ts, __tests__/queueBaseGate.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import path from 'node:path';

import fs from 'node:fs';
import os from 'node:os';

import { a, BASE, branchFor, CLI, CONFIG, edit, FOLDER, G, git, GIT_ROOT, HERE, L, moveLongMission, read, require, TK } from '../context.mjs';

/** The cloud branch delete talks to the remote: a time limit, so a remote that does not answer ends (the merge lock is back by then). */
const DELETE_TIMEOUT_MS = 60_000;
/** `set <id> done` after a split (PARTIAL-SPLIT-1): the same child the done step runs, with an end. */
const SPLIT_DONE_TIMEOUT_MS = 300_000;
import { logTime, mergeBlock, readTimeLog, reviewerFindingsLines, reviewReportsFor, trackReport } from '../tracks.mjs';
import { BASE_SETUP, BH, fileAwayStop, HEALTH_FILE, heldPushLine, treeOf } from '../baseHealth.mjs';
import { logEvent } from '../events.mjs';
import { cleanupDetachedOf, cleanupWorktree } from '../../cleanup-worktree.mjs';
import { tidyOptions } from '../tidy.mjs';
import { containsCommit, gitPathOf, ML } from './lock.mjs';
import { triggerAutoPush } from '../autoPush.mjs';
import { STEP_CAP_SEC } from './evidence.mjs';

const ER = require('./lib/eventRows.js');
const CP = require('./lib/conflictPredict.js');
const CONTROLS = require('./lib/controls.js');
const GUIDANCE = require('./lib/guidance.js');
const AA = require('./lib/autoAgreed.js');
const PS = require('./lib/partialSplit.js');

// ---- MERGE-LOCK-SHORT-1: where the merge lock goes back ------------------------------------------------------------
//
// Under the lock (they move the base, or decide on where it is): merge, the migration push, the gates and the base
// verdict, and done with its automatic wiring (it commits on the base). After it, none writes to the base:
//   fill           starts tracks; the pulse runs it without the merge lock too.
//   the record     (done record, partial split, its `set done`): queue.json, under the queue lock.
//   the cleanup    this task's merged branch, worktrees and cloud branch; the background sweep never had the lock.
// So the lock goes back before fill (releaseBeforeFill), or before the cleanup when there is no fill. Until the record is
// written the merge state stays: undo and the automatic sync refuse on it (a sync by hand reads only the merge lock and
// the batch locks), a crash is finished by --resume, and a second merge of the same task is refused while the first one
// lives (stillFinishing). A batch does the same before its cleanup, with its own
// state (cli/merge.mjs finishBatch).

/** The longest a merge can live between the release and the end of its record: fill, the split's set done, a margin. */
const FINISH_MAX_MS = STEP_CAP_SEC * 1000 + SPLIT_DONE_TIMEOUT_MS + 60_000;

/**
 * Gives the merge lock back before fill, with the release noted in the merge state first. A state that cannot be written
 * keeps the lock (false): without it nobody could see that this merge still runs.
 */
export function releaseBeforeFill({ lockCtl, mstate, saveState }) {
  mstate.lock_released = { pid: process.pid, host: os.hostname(), at: new Date().toISOString() };
  if (!saveState()) {
    delete mstate.lock_released;
    return false;
  }
  lockCtl.release?.();
  return true;
}

/**
 * The live merge that gave its lock back and has not finished ({ pid, host, at }), or null. A dead pid is a cut-off merge
 * for --resume. So is one past FINISH_MAX_MS: its pid may belong to another process by now. A pid on another host cannot
 * be checked, so only the time decides there.
 */
export function stillFinishing(state, { host = os.hostname(), alive = require('./lib/pidIdentity.js').holderAlive, now = Date.now() } = {}) {
  const r = state?.lock_released;
  const at = Date.parse(r?.at ?? '');
  if (!r || !Number.isFinite(at) || now - at > FINISH_MAX_MS) return null;
  return r.host !== host || alive({ pid: r.pid, started: r.at }) ? r : null;
}

/**
 * One queue edit that needs the task's first reviewer start: the time log (several MB, and its monthly archives) is read
 * BEFORE the queue lock is taken, as merge --batch does. A task that has t_review already reads no log.
 */
export function editWithReviewStart(id, o, write, { editQueue = edit, readLog = readTimeLog } = {}) {
  const from = o.t_receive ?? null;
  const reviewStart = o.t_review ? null : TK.firstReviewStart(readLog({ from }), id, { types: L.REVIEWER_TYPES, from });
  return editQueue((queue) => write(queue, reviewStart));
}

/**
 * PARTIAL-SPLIT-1: what the split of a merged partial needs, read before the queue lock: the open points of the newest
 * report (PS.openPoints), the rest task's mission (moved to a file when long, as add does) and owned files, and a first
 * rest id (applySplit takes the next free one if it was taken meanwhile). `rest` null: the report has no open point, so
 * there is no rest task (MERGE-NEWEST-RESULT-1). Null when it cannot be read (it says why) or merge.partialSplit is off
 * and the newest delivery is not a finished DONE: the merge then keeps today's behaviour (the task stays in review).
 */
function splitPlan({ id, o, name, sha, trackTip }) {
  try {
    let found = {};
    try {
      found = trackReport(o) ?? {};
    } catch {
      /* no scratchpad known: the rest names no report */
    }
    const textOf = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
    const reportPath = found.report?.path ?? null;
    const report = textOf(reportPath);
    // A handover from another round's folder, older than the report, was that round's: the newest report decides.
    const h = found.handover;
    const stale = h && reportPath && h.mtimeMs < found.report.mtimeMs && path.dirname(h.path) !== path.dirname(reportPath);
    // The commit the report delivered must be part of what merged (a report line without a head is taken as it is).
    const head = L.parseResult(report)?.head ?? null;
    const landed = !head || (/^[0-9a-f]{7,40}$/.test(head) && git(['merge-base', '--is-ancestor', head, trackTip]) !== null);
    // The queue as it is now: the owner may have answered since this merge started.
    const q = read();
    const t = q.tasks.find((x) => x.id === id) ?? o;
    const owner = PS.ownerPoints(t, q, reportPath ? found.report.mtimeMs : null);
    const bonus = (Array.isArray(t.bonus) ? t.bonus : []).map((b) => b?.text);
    const { open, text, unmet, status, questions, named } = PS.openPoints({
      report, handover: stale ? '' : textOf(h?.path), acceptance: o.acceptance ?? null, bonus, landed, owner,
    });
    // merge.partialSplit off keeps a partial in review, but a finished newest delivery is no partial: it closes too.
    if (!PS.on(CONFIG) && !(open === false && status === 'DONE')) return null;
    if (open === false) return { rest: null, text, sha };
    const merged = String(name ?? '').split(/\r?\n/).filter(Boolean);
    const rest = PS.restId(id, [...q.tasks.map((x) => x.id), ...Object.keys(q.archived ?? {})]);
    const stored = { id: rest, mission: PS.restMission({ task: o, rest: text, known: open === true, sha, reportPath, cli: CLI }) };
    moveLongMission(stored);
    // An owner answer can touch a merged file again, so only a rest the report names drops the merged files.
    return { rest, text, unmet, questions, mission: stored.mission, owned_files: PS.restOwned(o.owned_files ?? [], merged, named ? text : ''), sha };
  } catch (e) {
    console.log(`SPLIT ${id}: not split (${e?.message ?? e}); ${id} stays in review as with merge.partialSplit off.`);
    return null;
  }
}

/** `set <id> done` as the done step runs it (the same done gate: open review and WIRE items refuse it). */
function setDoneAfterSplit(id, o, rest) {
  const r = spawnSync(
    process.execPath,
    [path.join(HERE, 'queue.mjs'), 'set', id, 'done', '--remark', `merged with ravenseat merge (partial; ${rest ? `the rest is ${rest}` : 'no open point left'})`,
      ...reviewerFindingsLines(o).flatMap((l) => ['--findings', l])],
    { cwd: GIT_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: SPLIT_DONE_TIMEOUT_MS, windowsHide: true },
  );
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/** What is left of `ravenseat merge` after executeMerge (mergeSteps' result): the reports, the record and the cleanup. */
export function afterMerge({
  id, o, branch, trackTip, resume, keepReview, restLine, lockCtl, plan, mstate, saveState, res, mergeCode, mergeOut,
  notAsChecked, mergeCommit, baseSettled, baseLines, logFile, short, name, diffLines,
}) {
  for (const l of res.lines) console.log(l);
  // The flow is over: a late signal (Ctrl-C that the child survived) no longer rewrites the state.
  lockCtl.onSignal = null;
  // fill is the last step and nothing of the merge waits on it, so a failed one never skips the record, the rest task or
  // the cleanup below: it is said at the end, with exit 1. A crash on the way leaves the state on disk, for --resume.
  const fillFailed = !res.ok && res.stop.step === 'fill' && !notAsChecked;
  // The merge state after the flow: removed when everything ran, kept with the stop otherwise (for --resume).
  if (res.ok || fillFailed) {
    mstate.steps_done = ML.markBefore(plan.step, mstate.steps_done, null);
    mstate.current = null;
  } else {
    mstate.steps_done = ML.markBefore(plan.step, mstate.steps_done, res.stop.step);
    mstate.current = null;
    mstate.stopped = { step: res.stop.step, message: res.stop.message, at: new Date().toISOString() };
    if (res.stop.step === 'merge' && mergeCode !== 0 && !containsCommit(trackTip, `refs/heads/${BASE}`) && !ML.gitInProgress(gitPathOf).length)
      ML.clearState(FOLDER, id); // nothing was merged and nothing is in progress: nothing to resume
    else saveState();
  }
  // A flow that stopped after the merge but before any verdict (the migration push): the tip is unknown, so the next
  // merge checks it first. Said here; the red or green verdict lines come last, where they are read.
  // IN-10b #53: a resume whose first run settled the base green (the same tip, or the same tree) reads that record, as
  // the first run did, instead of calling the tip unchecked. Friction: none (one file read, no stop, no tokens).
  const recorded = BASE_SETUP.enabled && mergeCommit && !baseSettled ? BH.recordedGreen(BH.readState(HEALTH_FILE), mergeCommit, treeOf) : null;
  if (recorded)
    baseLines.push(
      `BASE GREEN: ${BASE} at ${short(mergeCommit)} (recorded at ${recorded.at ?? '?'}${recorded.tip !== mergeCommit ? ` on ${short(recorded.tip)}, the same tree` : ''}${recorded.skipped ? `; ${recorded.skipped}` : ''}).`,
    );
  else if (BASE_SETUP.enabled && mergeCommit && !baseSettled)
    console.log(`BASE: ${BASE} at ${short(mergeCommit)} is not checked yet (the flow stopped first); the next ${CLI} merge checks it first.`);
  const printBase = () => {
    for (const l of baseLines) console.log(l);
  };
  { const UHS = require('./lib/lifecycle.js').mergeHookStop({ ok: res.ok, step: res.stop?.step, code: mergeCode, out: mergeOut, excerpt: res.stop?.excerpt, branch }); if (UHS) { for (const l of UHS.lines) console.log(l); ML.clearState(FOLDER, id); mergeBlock(id, 'user-hook', UHS.note); console.log('Full log: ' + logFile); process.exit(4); } }
  if (!res.ok && res.stop.step === 'merge' && mergeCode === 4) {
    // The merge guard: nothing was merged. Say what to do instead of a raw exit code. Two causes share exit 4: protected
    // paths the task does not own, and files another active task owns (OWNERSHIP in the excerpt).
    const seen = (re) => re.test(mergeOut ?? '') || res.stop.excerpt.some((l) => re.test(l));
    const foreign = seen(/OWNERSHIP:|\(owned by /);
    const hotspot = !foreign && seen(/HOTSPOT:/);
    const stopLine =
      foreign
        ? `STOP: the merge guard stopped ${branch} before the merge. The branch changes files that another active task ` +
            `owns (running, in review or picked), so it would change them under that task. Nothing was merged.`
        : hotspot
        ? `STOP: the merge guard stopped ${branch} before the merge. The branch changes shared config (hotspots in ` +
            `queue.config.json) that ${id} has not agreed in its hotspot_patch. Nothing was merged.`
        : `STOP: the merge guard stopped ${branch} before the merge. The branch changes protected paths ` +
            `(protectedPaths in queue.config.json: hooks, settings, agents, orchestrator scripts, the queue config, ` +
            `package.json) that ${id} does not own. Nothing was merged.`;
    console.log(stopLine);
    if (res.stop.excerpt.length) console.log(res.stop.excerpt.map((l) => `  | ${l}`).join('\n'));
    // WIRE-MAIN-1: orchestrator commits on the track branch (applied WIRE lines) are what the guard stopped: say where they go.
    const WA = require('./lib/wiringApply.js');
    const guardLog = () => git(['log', `--format=${WA.GUARD_LOG_FORMAT}`, `${BASE}..${branch}`]);
    for (const l of WA.guardStopLines({ foreign, hotspot, readLog: guardLog, branch, base: BASE, id, cli: CLI })) console.log(l);
    console.log(
      `Read the diff first: git diff ${BASE}...${branch} -- <path>. A change you did not ask for may come from text ` +
        'the track read (prompt injection): then do not merge, and start a fix round.\n' +
        `If the change is intended: ${require('./lib/ownedFilesAdd.js').guardStopAsk(id, { out: mergeOut, excerpt: res.stop.excerpt, cli: CLI })}`,
    );
    ML.clearState(FOLDER, id);
    mergeBlock(id, 'merge-guard', foreign ? 'files another active task owns' : hotspot ? 'shared config not agreed (hotspot)' : 'protected paths the task does not own', { tip: trackTip });
    logEvent(ER.mergeConflictRow({ task: id, branch, files: ER.conflictFiles(mergeOut), guard: true }));
    // JAM-7B: in away mode the guard stop is filed as the morning decide item (FILED stop-<id>-guard).
    fileAwayStop({ id, text: `${stopLine}\n\`${CLI} merge ${id} --allow-guard\` (logged as "guard-overridden").`, exitCode: 4 });
    console.log(`Full log: ${logFile}`);
    process.exit(4);
  }
  if (!res.ok && res.stop?.hold) {
    const MH = require('./lib/mergeHooks.js');
    const hookStep = MH.STEP_TO_HOOK[res.stop.step] ?? res.stop.step;
    const qId = MH.holdQuestionId(id, hookStep);
    // A hold before the merge commit (preGate) leaves the base untouched: the next run is a plain merge, not a resume.
    const beforeMerge = res.stop.step === 'pre-gate';
    const qText = MH.holdQuestionText(res.stop.stdout ?? '', { step: res.stop.step, taskId: id });
    mergeBlock(id, 'merge-hold', qText);
    edit((q) => {
      q.question = q.question ?? {};
      q.question[qId] = {
        type: 'question',
        text: qText,
        category: 'merge-hold',
        context: `Merge hook ${res.stop.step} held ${id} (exit 2). Answer to continue with ${CLI} merge ${id}${beforeMerge ? '' : ' --resume'}.`,
      };
      const t = q.tasks.find((x) => x.id === id);
      if (t) t.merge_waiting_on = [...new Set([...(t.merge_waiting_on ?? []), qId])];
    });
    console.log(`HOLD in the step ${res.stop.step}: ${qText}`);
    console.log(`Owner question opened: ${qId} (visible in ${CLI} decide and on the board).`);
    console.log(`Answer: ${CLI} resolve ${qId} --answer "<answer>"`);
    if (beforeMerge) {
      ML.clearState(FOLDER, id);
      console.log(`Nothing was merged. After resolving ${qId}, run ${CLI} merge ${id} (the answered hold then passes).`);
    } else {
      const left = ML.remainingSteps(plan.step, mstate.steps_done);
      if (left.length)
        console.log(`RESUME: after resolving ${qId}, run ${CLI} merge ${id} --resume (${left.join(', ')}).`);
    }
    console.log(`Full log: ${logFile}`);
    printBase();
    process.exit(2);
  }
  if (!res.ok && !fillFailed) {
    // A stop in the merge or the gates step opens a blocker reason (ravenseat blockers); the next successful merge closes it.
    // Only a real conflict counts as one (files named by git, or a merge left in progress): an identity guard or a
    // validation stop is merge-stopped, so the statistics do not call it a conflict.
    const realConflict =
      res.stop.step === 'merge' && (ER.conflictFiles(mergeOut) > 0 || ML.gitInProgress(gitPathOf).some((x) => x.kind === 'merge'));
    const code = { merge: realConflict ? 'merge-conflict' : 'merge-stopped', gates: 'gate-red' }[res.stop.step];
    if (code) mergeBlock(id, code, res.stop.message);
    // The mergeConflict row (lib/eventRows.js): only for a real conflict that merge-track itself reported. Fail open.
    if (code === 'merge-conflict' && mergeCode != null && mergeCode !== 0)
      logEvent({ ...ER.mergeConflictRow({ task: id, branch, files: ER.conflictFiles(mergeOut) }), paths: require('./lib/hotFiles.js').conflictPaths(mergeOut) });
    console.log(`STOP in the step ${res.stop.step}: ${res.stop.message}`);
    if (res.stop.excerpt.length) console.log(res.stop.excerpt.map((l) => `  | ${l}`).join('\n'));
    if (res.stop.step === 'merge' && mergeCode === 6)
      console.log(
        `${branch} moved after the checks of this merge, so nothing was merged. The new commits need receive again: ` +
          `${CLI} receive ${id}, then ${CLI} merge ${id}.`,
      );
    // After the merge, the rest can be continued once the cause is fixed (the environment, a flaky gate, a base reset).
    if (notAsChecked) {
      // Never resume on top of commits nobody checked: the merge is undone first, and receive runs again.
      ML.clearState(FOLDER, id);
    } else if (containsCommit(trackTip, `refs/heads/${BASE}`)) {
      const left = ML.remainingSteps(plan.step, mstate.steps_done);
      if (left.length)
        console.log(`RESUME: when the cause is fixed, ${CLI} merge ${id} --resume runs the steps that are left (${left.join(', ')}).`);
    } else if (ML.gitInProgress(gitPathOf).some((x) => x.kind === 'merge'))
      console.log(
        `RESUME, doing it yourself: resolve the files, git add them and git commit --no-edit, then ${CLI} merge ${id} --resume runs the rest ` +
          '(or undo with git merge --abort).',
      );
    // A real conflict: the files and the other tasks that touched them go on the task (merge_conflict), so the fix
    // round brief names them (lib/conflictPredict.js, logic/resume.js). Fail open.
    if (code === 'merge-conflict' && mergeCode != null && mergeCode !== 0) {
      try {
        const mc = CP.mergeConflictContext({
          out: mergeOut, task: o, tasks: read().tasks, run: CP.makeRunner(GIT_ROOT), base: BASE, branch,
          prefix: CONFIG.branchPrefix ?? 'queue/',
        });
        if (mc.files.length) {
          edit((q) => {
            const x = q.tasks.find((y) => y.id === id);
            if (x) x.merge_conflict = mc;
          });
          for (const l of CP.mergeStopLines(mc, {
            id,
            ravenseat: CLI,
            open: ML.gitInProgress(gitPathOf).some((x) => x.kind === 'merge'),
          })) console.log(l);
        }
      } catch {
        /* the context helps the fix round; it is never a reason to fail the stop */
      }
    }
    console.log(`Full log: ${logFile}`);
    printBase();
    process.exit(1);
  }
  require('./lib/lifecycle.js').emit('after.merge', { task: { id, title: o.title, class: o.class, branch, mergeSha: mergeCommit ?? mstate.merge_commit ?? null, files: o.owned_files ?? [] } }); // HOOKS-1, detached, fail-open
  // The timestamps and the size. t_review is the first reviewer start after t_receive (hook-time writes
  // the start row with the task id from the path rev-<id>); the tests run with an injected runner, without a real merge.
  // What the merge was checked by (lib/controls.js): res.ok means that nothing which exists was red;
  // gate_no_verdict (mergeSteps) says why the quick gates gave no verdict at all.
  const verified = CONTROLS.verification({
    noVerdict: mstate.gate_no_verdict ?? null,
    quickGates: CONTROLS.commandsOf(CONFIG.gates?.quick).length > 0,
    doneCommand: !!o.done_when,
    reviewed: require('./lib/queueHelpers.js').agentReviewed(o, reviewerFindingsLines(o), { tip: trackTip, reports: () => reviewReportsFor(o) }),
  });
  // PARTIAL-SPLIT-1 (lib/partialSplit.js, merge.partialSplit on by default): a green partial merge closes the task and
  // splits the unfinished rest into <id>-REST. Off, or when the split cannot be read: today's behaviour below.
  const how = keepReview ? AA.partialHow(AA.partialMode(CONFIG, o, { flag: a.includes('--allow-partial') })) : '';
  const plan0 = keepReview ? splitPlan({ id, o, name, sha: mstate.merge_commit ?? trackTip, trackTip }) : null;
  let split = null;
  editWithReviewStart(id, o, (queue, reviewStart) => {
    const ox = queue.tasks.find((x) => x.id === id);
    if (!ox) return null;
    require('./lib/batchMerge.js').writeDoneRecord(ox, { verified, commit: mstate.merge_commit ?? null, resume, diffLines, name, reviewStart });
    if (plan0) {
      split = PS.applySplit(queue, { id, rest: plan0.rest, mission: plan0.mission, owned_files: plan0.owned_files, unmet: plan0.unmet, questions: plan0.questions, text: plan0.text, sha: plan0.sha, how });
      if (split) return ox;
    }
    // A partial merge: the task stays in review, and the remark says why (delivered_partial is left as it is).
    if (keepReview)
      ox.remarks = [
        ...(ox.remarks ?? []),
        `${new Date().toISOString()} merged ${how} at ${short(mstate.merge_commit ?? trackTip)}; the rest of the task remains, so it stays in review until a finished delivery (${CLI} resume ${id} --reason context)`,
      ];
    return ox;
  });
  // The split's done: the same `set <id> done` the done step runs, so open review and WIRE items still hold the merged
  // part (the done gate is not weakened). Refused: <id> stays in review for those items only; the rest moved anyway.
  let splitDone = null;
  if (split) {
    logTime(id, PS.SPLIT_EVENT, `rest ${split.rest ?? 'none (no open point)'}${split.moved.length ? `; depends_on moved: ${split.moved.join(', ')}` : ''}`);
    splitDone = setDoneAfterSplit(id, o, split.rest);
    if (!splitDone.ok && splitDone.out) console.log(splitDone.out.split('\n').map((l) => `  | ${l}`).join('\n'));
    // cicd-RV23 (PARTIAL-SPLIT-1 review L2): <id> stays in review for its open items only. A bonus on its mission says
    // so, so a later resume or delivery of <id> does not build what the rest task now owns.
    if (!splitDone.ok && split.rest)
      edit((q) => {
        const x = q.tasks.find((y) => y.id === id);
        if (x) L.addToBonus(x, `The unfinished rest of ${id} moved to ${split.rest} at the partial merge; do not build it here. ${id} stays in review only for its open review and WIRE items: close them, then ${CLI} merge ${id} --resume.`, new Date().toISOString());
      });
  }
  // HF2-GATE (B1e): a refused (or failed) done after the split keeps the merge state with only `done` left, so
  // `merge <id> --resume` runs the done step (the auto wiring and the open items first, as on any merge) and nothing
  // else; the task is no longer partial (applySplit cleared delivered_partial), so the resumed plan has the done step.
  const splitStuck = !!split && !splitDone?.ok;
  if (splitStuck) {
    const steps = mstate.plan ?? plan.step;
    mstate.plan = steps.includes('done') ? steps : [...steps.filter((s) => s !== 'fill'), 'done', ...(steps.includes('fill') ? ['fill'] : [])];
    mstate.steps_done = (mstate.steps_done ?? []).filter((s) => s !== 'done');
    mstate.stopped = { step: 'done', message: `set ${id} done after the split ${splitDone?.out ? 'was refused' : 'failed'}`, at: new Date().toISOString() };
    delete mstate.lock_released; // only the cleanup is left here: --resume may go on
    saveState();
  } else ML.clearState(FOLDER, id);
  // The record is written: the lock goes back before the cleanup (before fill already, when there was one).
  lockCtl.release?.();
  // A split that ended done: the track is finished, so its branch and worktree go as after any merge (merge-track kept
  // the worktree for the partial, so it is cleaned up here as on a resume). Otherwise the track stays for the rest or
  // for the open items (an applied WIRE commit lands on the track branch).
  const keepTrack = keepReview && !splitDone?.ok;
  tidyAfterMerge(branch, { resume: resume || (keepReview && !keepTrack), start: o.head_start, keepTrack });
  console.log(`Full log: ${logFile}`);
  printBase();
  console.log(CONTROLS.verificationLine(verified, { quiet: GUIDANCE.isQuiet(read()), cli: CLI }));
  if (split) {
    console.log(PS.splitLine(id, split.rest, { done: splitDone?.ok === true }));
    if (split.moved.length) console.log(`SPLIT ${id}: depends_on moved to ${split.rest} (the report names the rest as needed): ${split.moved.join(', ')}.`);
    if (splitStuck)
      console.log(`RESUME: close the open items above, then ${CLI} merge ${id} --resume runs the done step (the merge state is kept).`);
  } else if (keepReview)
    console.log(
      `PARTIAL: ${id} is merged, but ${id} stays in review, not done: the track delivered it PARTIAL, so the rest remains. ` +
        `Tasks that wait on it stay waiting. Next: ${restLine}.`,
    );
  // IN-20 FL-4: the held-push line in push mode owner (once per new tip, never a question). A partial merge too.
  const held = heldPushLine();
  if (held) console.log(held);
  // PPM-2: the merge is recorded and its lock is back, so push mode per-merge starts the background push (modes owner
  // and threshold: nothing). The push never holds this merge: a failure is a line in push-check and the pulse.
  const push = triggerAutoPush({ cfg: CONFIG, folder: FOLDER, root: GIT_ROOT });
  if (push.line) console.log(push.line);
  qaAfterMergeStep();
  // When fill started tracks, the very last line says so (a background merge read with tail still shows it).
  const reminder = L.startReminderLine(res.filled);
  if (reminder) console.log(reminder);
  if (fillFailed) {
    // The message's second sentence says where the task was before the split above, so only the first one is used.
    console.log(`STOP in the step fill: ${res.stop.message.split('. ')[0]}.`);
    if (res.stop.excerpt.length) console.log(res.stop.excerpt.map((l) => `  | ${l}`).join('\n'));
    console.log(`${id} is merged and recorded; only fill did not start new tracks. Next: ${CLI} fill, when its cause is fixed.`);
  }
  // The merge went through, but the base gate made the base red: exit 9 (as a refused merge), so a script that chains
  // merges stops here instead of reading a 0.
  if (baseSettled && BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) === 'red') process.exit(BH.EXIT_RED_BASE);
  // HF2-GATE (B1e): merged with the done step left, as any merge whose done step is refused (WAIT-EXIT-1): exit 19.
  if (splitStuck) process.exit(require('./lib/mergedExit.js').MERGED_ACTION_EXIT);
  if (fillFailed) process.exit(1);
}

/**
 * QA-OFFER-1: qa.auto after a merge, called once the merge lock is back (solo merge here, batch in cli/merge.mjs).
 * offer: the one offer line, nothing runs; auto: `qa auto --run` (one entry at a time, it skips unverified ones); off:
 * nothing. A failure here never fails the merge. The run starts from the project root and has an end: each entry's own
 * budget (cli/owner.mjs `qa auto`) and a minute, so a run that hangs never holds the merge.
 * @param {{ queue?: object, qa?: object, spawn?: typeof spawnSync }} [x] handed in by a unit test
 */
export function qaAfterMergeStep({ queue = null, qa, spawn = spawnSync } = {}) {
  try {
    const QAE = require('./lib/logic/evidence.js');
    const q = queue ?? read();
    const next = QAE.qaAfterMerge(q, { qa, cli: CLI });
    if (next.line) console.log(next.line);
    if (!next.run) return;
    const entrySec = Number(CONFIG.gates?.timeoutSec) || Number(CONFIG.baseGate?.timeoutSec) || 900;
    const timeout = (QAE.qaRunnable(q, qa).length * entrySec + 60) * 1000;
    const s = spawn(process.execPath, [path.join(HERE, 'queue.mjs'), 'qa', 'auto', '--run'], { cwd: GIT_ROOT, stdio: 'inherit', windowsHide: true, timeout });
    if (s?.error) console.log(`QA auto: stopped after the merge: ${s.error.code === 'ETIMEDOUT' ? `no end within ${timeout / 1000} s` : s.error.message}. The entries left wait: ${CLI} qa auto --run`);
  } catch (e) {
    console.log(`QA auto: skipped after the merge: ${e?.message ?? e}`);
  }
}

/** A cloud track's branch on the remote: a session cannot delete it, and an old one would get in the way of a new attempt. cloud.deleteBranch false keeps it. */
function deleteCloudBranch(branch) {
  try {
    const id = branch.slice((CONFIG.branchPrefix ?? 'queue/').length);
    const remoteBranch = read().tasks.find((o) => o.id === id)?.cloud?.branch;
    if (!remoteBranch || CONFIG.cloud?.deleteBranch === false) return;
    const remote = CONFIG.remote ?? 'origin';
    // A time limit and no password prompt (ARK-1 T3): the merge stands either way, so a slow remote only leaves the branch.
    const r = spawnSync('git', ['push', '-q', remote, '--delete', remoteBranch], {
      cwd: GIT_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      // FIX-GCM-PROMPT-1: no Git Credential Manager window either (GCM_INTERACTIVE=never).
      env: require('./lib/gitSync.js').quietGitEnv(process.env),
      timeout: DELETE_TIMEOUT_MS,
      windowsHide: true,
    });
    console.log(
      r.status !== 0
        ? `Cloud branch: ${remoteBranch} is still on ${remote}${r.error?.code === 'ETIMEDOUT' ? ` (no answer within ${DELETE_TIMEOUT_MS / 1000} s)` : ''}; git push ${remote} --delete ${remoteBranch}`
        : `Cloud branch: ${remoteBranch} removed from ${remote}.`,
    );
  } catch (e) {
    console.log(`Cloud branch: could not remove it, the merge stands: ${e?.message ?? e}`);
  }
}

/**
 * Best effort after a whole merge; it never changes the merge's result. A resume never ran merge-track's worktree
 * cleanup, so it runs here. The queue's own branch goes with `git branch -d`, which refuses anything not merged (a
 * squash-merged one with -D, lib/tidy.js deleteMergedBranch); a
 * branch the owner named (a picked task's own) stays. `keepTrack` (a partial merge): the track's branch, its worktrees and
 * its cloud branch stay, since the rest of the task is continued on them; only other merged agent branches go.
 */
export function tidyAfterMerge(branch, { resume, start, keepTrack = false }) {
  if (keepTrack) {
    const gone = G.mergedAgentBranches(git, BASE).filter((b) => git(['branch', '-d', b]) != null);
    if (gone.length) console.log(`Agent branches: ${gone.length} merged one(s) deleted.`);
    console.log(`Branch: ${branch} kept (the rest of the task is continued on it).`);
    return;
  }
  // A pull request merged on GitHub is the proof, not ancestry: a squash or a rebase leaves the branch's commits outside
  // the base. What GitHub merged is the head it names, so a branch anywhere else may hold work the merge lacks.
  const pr = read().tasks.find((o) => (o.branch || branchFor(o.id)) === branch)?.pr;
  const mergedHead = pr?.state === 'merged' ? pr.head : null;
  const tip = mergedHead ? git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) : null;
  if (tip && tip !== mergedHead) {
    const n = git(['rev-list', '--count', tip, `^${mergedHead}`]);
    console.log(
      `Branch: ${branch} and its worktree kept: ` +
        (n === '0' // GitHub's "Update branch" put a commit on top of it
          ? 'its tip is older than the commit that was merged, and all its commits are in it, so the branch is safe to delete. ' +
            'The worktree may hold files that were never committed: ravenseat tidy --worktree <path> looks before it removes one.'
          : `${n === null ? 'its tip is not the commit that was merged' : `it has ${n} commit(s) that are not in the pull request`}. ` +
            `Look before you delete it: git log ${BASE}..${branch}`),
    );
    return;
  }
  const against = mergedHead && tip ? mergedHead : BASE;
  try {
    for (const r of cleanupDetachedOf(branch, { start, against, main: GIT_ROOT, squashConfig: CONFIG }))console.log(`Worktree: ${r.status}: ${r.message}`);
  } catch (e) {
    console.log(`Worktree: the cleanup failed, the merge stands: ${e?.message ?? e}`);
  }
  if (resume) {
    try {
      const r = cleanupWorktree(branch, { against, main: GIT_ROOT, squashConfig: CONFIG });
      console.log(`Worktree: ${r.status}: ${r.message}`);
    } catch (e) {
      console.log(`Worktree: the cleanup failed, the merge stands: ${e?.message ?? e}`);
    }
  }
  // tidy.afterMerge (off by default: a delete cannot be undone): the branch's worktrees anywhere on disk, by the tidy
  // rules (lib/tidy.js: merged, clean, unlocked, links first, never git worktree remove). No minimum age: the merge just
  // proved the work is in the base. The branch itself goes below with git branch -d, as before.
  // TIDY-LOCK-1: with the setting off, the merged task's OWN worktree held only by Claude Code's agent lock still goes
  // (merge-track's cleanup refuses a locked one): unlocked when merged, clean and no active task uses it, removed by
  // removeFolderSafely (links first), pruned; locked again with the original reason when the removal fails. The
  // transcript age rule is 0 here: the task is merged, so its agent is done.
  try {
    const own = tidyOptions({ minAgeHours: 0, agentMinAgeHours: 0, unlockAgentLocked: true, onlyAgentLocked: CONFIG.tidy?.afterMerge !== true });
    for (const line of require('./lib/tidy.js').tidyBranch(branch, own)) console.log(line);
  } catch (e) {
    console.log(`Tidy: the cleanup failed, the merge stands: ${e?.message ?? e}`);
  }
  // TIDY-LOCK-1: the sweep over every stale merged worktree runs as a detached child at most every 6 h
  // (<dataFolder>/tidy-auto.json), so the merge never waits for it. Fail-open: startAutoSweep never throws.
  const sweep = require('./lib/tidy.js').startAutoSweep({ dataFolder: FOLDER, script: path.join(HERE, 'queue.mjs'), cwd: GIT_ROOT });
  if (sweep.started) console.log(`Tidy sweep: started in the background (pid ${sweep.pid ?? '?'}); at most every 6 h.`);
  // Claude Code leaves a worktree-agent-* branch per agent; once merged with no worktree, nothing is on it that the base lacks.
  const gone = G.mergedAgentBranches(git, BASE).filter((b) => git(['branch', '-d', b]) != null);
  if (gone.length) console.log(`Agent branches: ${gone.length} merged one(s) deleted.`);
  // The remote's branch of a pull request is the Git host's to delete (its own setting).
  if (!mergedHead) deleteCloudBranch(branch);
  if (!branch.startsWith(CONFIG.branchPrefix ?? 'queue/') || (mergedHead && !tip)) return;
  // The worktree's cleanup can take the branch along, and one that is still checked out somewhere is kept.
  if (mergedHead && git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) === null) return;
  const held = mergedHead && require('./lib/queueGit.js').readWorktrees(git).find((w) => w.branch === branch);
  if (held) return void console.log(`Branch: ${branch} kept (checked out in ${held.path}).`);
  // GITFLOW-2B: a squash-merged branch (merge.strategy squash, Queue-Tip on the base) goes with -D (lib/tidy.js).
  const d = require('./lib/tidy.js').deleteMergedBranch(git, branch, { base: BASE, cfg: CONFIG, mergedHead });
  console.log(d.deleted ? `Branch: ${branch} deleted (${d.squash ? 'squash-merged' : 'merged'}).` : `Branch: ${branch} kept (git ${mergedHead ? 'update-ref' : 'branch'} -d refused).`);
}
