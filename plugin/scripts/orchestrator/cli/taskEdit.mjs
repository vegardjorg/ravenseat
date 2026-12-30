// =============================================================
// cli/taskEdit.mjs: the commands that change tasks: set, cancel, edit, edit-many and undo.
//
// set moves a task to a status (with the measurement and the focus clean-up), cancel and edit change one task through
// editLogged (so undo can take it back), edit-many changes many at once (with --expect-changed), and undo reverts the
// last logged change.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueTaskEdit.test.ts, queueBulk.test.ts, queueAnswer.test.ts, queueFocus.test.ts, queuePlan.test.ts.
// =============================================================

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  a, autoAcceptContext, autoCleanFocus, BASE, FOLDER, GIT_ROOT, branchFor, branchInfo, byName, checkExpect, die, edit, editLogged, focusCleanOut, FX, hasLock, L, lastEntry, LOCK, P,
  missionMovedJson, missionMovedLine, moveLongMission, PREFIX, pulseCursor, read, readCursor, readMission, readPlans, require, undoHint, val, values, CONFIG, CLI, G, git,
  restoreArchived, PLUGIN_BY, SF, ROOT, MAIN_TREE,
} from './context.mjs';
import { attemptRows, findGone, logTime, measurementLine, measureTask, minutes, readTimeLog, reviewReportsFor, saveMeasurement, turnWarningLines } from './tracks.mjs';
import { registerReviewItems, registerRunning, unnamedFixes } from './reviewItem.mjs';
import { linkProblems, linkProblemsJson, printLinkWarning } from './taskLinksCheck.mjs';
import { keepAsNotBuilding, keepRefused, remarkReason } from './notBuilding.mjs';
import { issueArg } from './issues.mjs';
import { expandOwnedGlobs } from './add.mjs';
import { readDoc } from './planShared.mjs';
import { logEvent } from './events.mjs';
import { printFreeSlots } from './freeSlots.mjs';
import { settleOwnerSpend } from './decide.mjs';

// The lock on the finish line and the ownership (done_when, acceptance, owned_files, shared_patch, owner_db, migr_block;
// lib/doneCheck.js LOCKED_FIELDS and doneLockError): edit and undo refuse a change after the start unless --by is owner
// or theBoard, and always from inside a track worktree. One exception: takesUnchangedFiles (FR-252).
const D = require('./lib/doneCheck.js');
// The wiring spec's open items stop `set <id> done` (lib/wiringItems.js; wiring.stop false turns it off).
const WI = require('./lib/wiringItems.js');
// The reviewers' findings stop it the same way (lib/reviewItems.js; reviewItems.stop false or lite mode turns it off).
const RI = require('./lib/reviewItems.js');
// A new `fixes` link is a defect after merge: a row in the finding log (lib/findingSources.js).
const FSRC = require('./lib/findingSources.js');
// The task's short human summary (`description`): its stored form and the soft-limit WARNING (lib/taskDescription.js).
const DESC = require('./lib/taskDescription.js');
// The task's client field (`client`, alias `runner`, CX-0a): read, and stored as `client`.
const TF = require('./lib/taskFields.js');
// The --by values that mean the owner (the board calls the CLI with --by theBoard): only they stamp edited_at.
const { OWNER_BY } = require('./lib/ownerLog.js');
/** Free text for the task (a remark, a bonus), with the plugin's name when a plugin writes it. */
const pluginText = (text) => require('./lib/pluginActions.js').signedText(PLUGIN_BY, text);
/**
 * Why a task's mission is refused at add and edit, or null: a one-line mission that is an existing file the shared rule
 * (lib/missionPath.js) does not let the queue read. Without this the path itself silently became the whole mission.
 * Other text is never touched, also text that only looks like a path.
 */
export function missionFileRefused(mission) {
  if (typeof mission !== 'string') return null;
  const found = require('./lib/missionPath.js').resolveMissionPath(mission, { roots: [ROOT, MAIN_TREE], dataFolder: FOLDER });
  if (!found?.refused) return null;
  const named = mission.trim();
  const isFile = [ROOT, MAIN_TREE, FOLDER].some((r) => {
    try {
      return fs.statSync(path.resolve(r, named)).isFile();
    } catch (e) {
      return e?.code === 'EACCES' || e?.code === 'EPERM'; // it is there but may not be looked at: refused, not taken as text
    }
  });
  return isFile
    ? `the mission is the file ${named}, and the queue may not read it (${found.refused}), so the agent would get only the path. Give the text itself as the mission, or a .md file inside the project`
    : null;
}
let trackBranchCache;
/**
 * The track branch the cwd is on (`<branchPrefix><id>`), or null. A track agent runs ravenseat from its worktree, so this is
 * what tells a track's edit apart from the owner's, whatever --by says. Asked only when a locked field is touched.
 */
export function trackBranchHere() {
  if (trackBranchCache !== undefined) return trackBranchCache;
  let branch = '';
  try {
    branch = execFileSync('git', ['-C', process.cwd(), 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    // Not a git tree: not a track worktree either.
  }
  trackBranchCache = branch.startsWith(PREFIX) && branch.length > PREFIX.length ? branch : null;
  return trackBranchCache;
}
/** doneLockError for this caller: --by and, only when a locked field is in `changes`, the cwd's track branch. */
const lockError = (o, changes) => {
  const locked = D.LOCKED_FIELDS.some((f) => Object.hasOwn(changes, f));
  return D.doneLockError(locked ? withAgentStart(o) : o, changes, {
    by: byName(),
    inTrack: locked ? trackBranchHere() : null,
  });
};
/**
 * FR-252: does this locked edit only take files away from a started task that the task has not changed? Then the
 * orchestrator may do it without the owner: nothing the track has built loses its owner. Not from a track worktree, not
 * with another locked field or an added file, and not for a finished task. The files the task has changed are the ones in
 * its branch's diff and the uncommitted ones in its worktree.
 * @returns {{ ok: boolean, changed: string[] } | null} changed: the entries that stay because of a change; null when this
 *   is no such edit, or git cannot answer (the lock holds as before)
 */
function takesUnchangedFiles(o, field, queue) {
  if (trackBranchHere() || ['done', 'cancelled'].includes(o.status)) return null;
  const { owned_files: next, ...rest } = field;
  if (!Array.isArray(next) || !Array.isArray(o.owned_files) || lockError(o, rest)) return null;
  const norm = (p) => String(p).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '').toLowerCase();
  const written = (p) => String(p).trim().replace(/\\/g, '/');
  const had = new Set(o.owned_files.map(written));
  const keep = new Set(next.map(norm));
  const gone = o.owned_files.filter((p) => !keep.has(norm(p)));
  // What stays must be an entry it had, as it was written: another spelling is a new entry.
  if (!gone.length || next.some((p) => !had.has(written(p))) ||gone.some((p) => !norm(p) || /[*?]/.test(p))) return null;
  const branch = o.branch ?? branchFor(o.id);
  const diff = git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', `refs/heads/${BASE}...refs/heads/${branch}`, '--']);
  const open = diff == null ? null : D.uncommittedFiles(branch, git, queue.tasks);
  if (diff == null || open == null) return null;
  const files = [...diff.split('\0').filter(Boolean), ...open].map(norm);
  const changed = gone.filter((p) => files.some((f) => f === norm(p) || f.startsWith(`${norm(p)}/`)));
  return { ok: !changed.length, changed };
}
/**
 * The task with its attempts brought up to date with the time log (IN-10c #6): the lock starts with the agent's start
 * row, which reaches the attempt only at the next fill or start. Read only when a locked field is changed; never written
 * here. A failed read keeps the attempts as they are.
 */
function withAgentStart(o) {
  if (!Array.isArray(o?.attempts) || !o.attempts.some((x) => x?.state !== 'ended')) return o;
  try {
    const AT = require('./lib/logic/attempt.js');
    return { ...o, attempts: AT.deriveRunning(o.attempts, attemptRows([o]), { taskId: o.id }).attempts };
  } catch {
    return o; // error-ignored: the attempts on the task still decide
  }
}

/**
 * MACH-FRESH-1: one line when the task was sent to another machine and its run there is not over here (as cli/run.mjs
 * sentAway asks), else null. Nothing changes over there by itself, so the line names the command. `then`: what comes after the stop.
 */
function stillThere(o, then = '') {
  const x = require('./lib/logic/attempt.js').current(o);
  if (!x?.launched?.machine || x.state === 'ended') return null;
  const CR = require('./lib/clientRunner.js');
  const run = CR.builderRuns({ tasks: [o] }).find((r) => r.attempt === x.id);
  if (run?.state === 'finished' && !CR.awaitsSync(run)) return null;
  return `${o.id}: ${require('./lib/machineHold.js').machineOf(o)} still has the task as it was sent. Next: ${CLI} machines stop ${o.id}${then}`;
}

/**
 * The success question for the plan of task `id` (PG-6), or null: no plan, no decision section with a success
 * measure, or anything unreadable. Read-only; fail open, since it must never stop a done.
 * @returns {null | { entry: object, id: string, question: object }}
 */
function postCheckFor(id) {
  try {
    const PC = require('./lib/planPostCheck.js');
    const o = read().tasks.find((x) => x.id === id);
    if (!o?.plan) return null;
    const reg = readPlans();
    // A task may point at an entry that was merged into another: the surviving entry owns it.
    const entry = (reg.entries ?? []).find((p) => p.id === o.plan || (p.merged_from ?? []).includes(o.plan));
    if (!entry) return null;
    const q = PC.postCheckQuestion(entry, PC.decisionMeasure(entry, readDoc));
    return q ? { entry, ...q } : null;
  } catch {
    return null; // error-ignored: the follow-up only asks; the done goes through without it
  }
}

/**
 * AUD-B1-3 (1): the gone entry (cli/tracks.mjs findGone) for task `id`'s running attempt, or null. A task already set
 * back to waiting is checked as running, since its attempt is what blocks. Read only; null on any error (nothing closes).
 */
function goneOf(id) {
  try {
    const queue = read();
    const o = queue.tasks.find((x) => x.id === id);
    if (!o || !Array.isArray(o.attempts) || !o.attempts.some((x) => x?.state !== 'ended')) return null;
    return findGone(queue, [{ ...o, status: 'running' }], null, { failed: [] }).find((x) => x.id === id) ?? null;
  } catch {
    return null; // error-ignored: without proof the agent is gone, its attempt stays open
  }
}

/**
 * REVIEW-GATE-HOLES-1 (audit 18.12 #5): the review a hand `set <id> done` must pass, read before the lock. A report
 * delivery (class U, no commits) ends with set done, not merge, so set done registers the reviewers' findings as items
 * (as merge does) and runs the merge's review gate (RI.doneGate, inside the lock). null when there is no review to check:
 * no task, already done, an outside row, or no review recorded by receive. `overridden`: merge passed this review with
 * the owner's --allow-unreviewed (an unreviewed-overridden row since the review), so merge's own done step goes through.
 * `unnamed`: the open items no later commit names (unnamedFixes), for the refusal text.
 * @returns {null | { reports: object[], overridden: boolean, unnamed: Set<string> }}
 */
function reviewForDone(id) {
  const o = read().tasks.find((x) => x.id === id);
  if (!o || o.status === 'done' || L.isExternalRow(o) || !RI.requireOn(CONFIG)) return null;
  if (!o.review_at && !(Array.isArray(o.review_reviewers) && o.review_reviewers.length)) return null;
  let reports;
  try {
    reports = reviewReportsFor(o);
  } catch (e) {
    die(`STOP: ${id} is not set done: its review reports could not be read (${e?.message ?? e}). Nothing was done.`);
  }
  try {
    registerReviewItems(id, reports);
  } catch (e) {
    // The gate below still reads the reports; an H with no item stays a stop (highsClosed wants items), so this fails closed.
    console.log(`WARNING: the review findings of ${id} could not be recorded as items (${e?.message ?? e}).`);
  }
  const since = Date.parse(o.review_at ?? o.t_receive ?? '');
  const overridden =
    Number.isFinite(since) &&
    readTimeLog().some((r) => {
      const t = Date.parse(r?.time ?? '');
      return r?.track === id && r?.event === 'unreviewed-overridden' && Number.isFinite(t) && t >= since;
    });
  // REVIEW-COUNT-1: no step after done reads a first answer whose second run still goes, so when the gate below lets it through.
  const gate = RI.doneGate(o, { reports });
  if (overridden || require('./lib/mergeGuard.js').reviewGateSoft(gate, CONFIG) || !RI.gateLines(id, gate, { step: 'done' })) registerRunning(id, reports);
  return { reports, overridden, unnamed: unnamedFixes(read().tasks.find((x) => x.id === id)) }; // git, so before the lock
}

/** The note when --by owner was not needed (PERM-APPLY-1): the change needs no owner, so the owner dialog was spare. */
export const OWNER_NOT_NEEDED =
  'Note: --by owner was not needed here. Priority, depends_on, a bonus on a task not started and every field that is not ' +
  'locked after the start need no owner; --by owner only marks the change as yours (edited_at). Leave it out next time ' +
  'to skip the owner dialog.';

/** `ravenseat set` (the usage is at the top of queue.mjs). */
export function cmdSet() {
  const [, id, status] = a;
  if (!id || !status) die('set <id> <status>');
  let qa = false;
  // The orchestrator cursor is updated when the queue's own tasks are moved; not for a picked task (whoever
  // picked it can set it done themselves) or a registration outside the queue.
  let orchestratorStep = false;
  // On `done` the cost is measured (the agents' usage from the transcripts) and the findings from the reviewers'
  // FINDINGS line (or --findings "FINDINGS H=... M=... L=...", repeatable), and the RESULT line is fetched when `receive` did not take it.
  // The reading happens before the lock; if it fails, the task is set done anyway (the measurement never stops the queue).
  let measurement = null;
  if (status === 'done' && !a.includes('--without-cost')) {
    try {
      const o = read().tasks.find((x) => x.id === id);
      if (o && !L.isExternalRow(o)) measurement = measureTask(o);
    } catch (e) {
      console.error(
        `WARNING: could not measure the cost for ${id} (${e?.message ?? e}); set done without it.`,
      );
    }
  }
  // PG-6 (lib/planPostCheck.js): the plan's success question, read before the lock (the register and the decision
  // section); registered under the lock below once this done makes the plan built.
  const postCheck = status === 'done' ? postCheckFor(id) : null;
  let postCheckAdded = null;
  // Done by hand without proof (red team, plans/redteam-plan.md finding 9): allowed, since a picked or outside task is done
  // that way, but said out loud, with the tasks it frees. Never a stop.
  let unproven = null;
  // The line when wiring.stop is off and the task goes done with open wiring items.
  let wiringOff = null;
  // The same when reviewItems.stop is off (or lite mode) and the task goes done with open review items.
  let reviewOff = null;
  // The plan tolerance lines (TOL-1), said after the write.
  let tolLines = [];
  // The reason of the owner's hold this set cleared (PULSE-HOLD-2), or null.
  let holdCleared = null;
  // AUD-B1-3 (1): a running attempt whose agent the queue can show is gone (findGone: quiet and its session over), read
  // before the lock. Set waiting/done/cancelled ends that attempt, so it no longer blocks every later fill. An attempt
  // whose agent may be alive stays open: no second agent can start beside it.
  const gone = ['waiting', 'done', 'cancelled'].includes(status) ? goneOf(id) : null;
  let goneClosed = null;
  const RQ = require('./lib/doneCheck.js');
  let roundsClosed = [];
  // WT-RELEASE-1: the status before this set (a running task with no attempt on record may still have an agent).
  let statusBefore = null;
  // The line for a task another machine still has, or null.
  let there = null;
  // REVIEW-GATE-HOLES-1: the reviewers' findings registered and their reports read, before the lock (reviewForDone).
  const review = status === 'done' ? reviewForDone(id) : null;
  const r = edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    // --expect-status (U2, audit P0-5.1): the board's requeue card showed a running task; when it is no longer in that
    // status (delivered or merged since), nothing is changed (exit 6, as --expect-changed).
    const expectStatus = val('--expect-status');
    if (expectStatus && o.status !== expectStatus)
      die(`${id} is ${o.status}, not ${expectStatus}: it changed since; nothing was changed.`, 6);
    statusBefore = o.status;
    if (['done', 'cancelled'].includes(status)) there = stillThere(o); // before a gone attempt is ended below
    orchestratorStep = !o.picked_by && !L.isExternalRow(o);
    // The wiring spec (lib/wiringItems.js): done waits until each item is closed by a commit or rejected with a reason.
    if (status === 'done' && o.status !== 'done') {
      if (WI.doneStopOn(CONFIG)) {
        const refusal = WI.refusalLines(o, { cli: CLI, base: CONFIG.baseBranch });
        if (refusal) die(refusal.join('\n'));
      } else wiringOff = WI.offLine(o, CLI);
      // REVIEW-GATE-HOLES-1: the merge's review gate (a missing reviewer is a warning unless review.missingStop; a HIGH
      // with open items, or a report bound to another commit or round, stops), on the task as it is under the lock.
      if (review && !review.overridden) {
        const MG = require('./lib/mergeGuard.js');
        const gate = RI.doneGate(o, { reports: review.reports });
        const soft = MG.reviewGateSoft(gate, CONFIG);
        if (soft) console.log(soft);
        const lines = soft ? null : RI.gateLines(id, gate, { cli: CLI, step: 'done' });
        if (lines) die(lines.join('\n'));
      }
      if (RI.stopOn(CONFIG) && !require('./lib/mergeGuard.js').reviewItemsSoft(o, CONFIG)) {
        const refusal = RI.refusalLines(o, { cli: CLI, elsewhere: review?.unnamed });
        if (refusal) die(refusal.join('\n'));
      } else reviewOff = RI.offLine(o, CLI);
    }
    if (status === 'done' && o.status !== 'done' && !L.isExternalRow(o)) {
      const freed = queue.tasks
        .filter((x) => (x.depends_on ?? []).includes(id) && !['done', 'cancelled'].includes(x.status))
        .map((x) => x.id);
      unproven = { started: !!o.started || !!o.picked_by, branch: o.branch ?? branchFor(id), freed };
    }
    const now = new Date().toISOString();
    // setStatus: delivered/done time, qa_status "waiting" for a visual task that becomes done, and the pick fields
    // are removed when a picked task is set back to waiting.
    const s = L.setStatus(o, status, now);
    if (s.error) die(s.error);
    qa = s.qa;
    // FIXCAP-ANSWERED-1: "another fix round?" closes with its task (merge sets done here too), and opens again with it.
    roundsClosed = RQ.closeRoundQuestions(queue, o, { now });
    RQ.reopenRoundQuestions(queue, o);
    if (gone) {
      const closed = require('./lib/logic/attempt.js').closeGone(o.attempts, gone, { now });
      if (closed !== o.attempts) {
        o.attempts = closed;
        goneClosed = gone;
      }
    }
    // PULSE-HOLD-2: a status set by hand is the owner taking the task in hand, so it clears the hold (said below,
    // unless the task closes: a done or cancelled task holds nothing anyway).
    if (o.hold) {
      if (status !== 'done' && status !== 'cancelled') holdCleared = o.hold.reason ?? '';
      delete o.hold;
    }
    if (val('--remark')) o.remarks = [...(o.remarks ?? []), `${now} ${pluginText(val('--remark'))}`];
    if (measurement) saveMeasurement(o, measurement);
    if (status === 'done' || status === 'cancelled') require('./lib/logic/foldParts.js').hostClosed(queue, o, { now });
    if (status === 'done' || status === 'cancelled') autoCleanFocus(queue, `set ${id} ${status}`);
    if (postCheck && require('./lib/planPostCheck.js').due(queue, postCheck.entry)) {
      const s = L.setQuestion(queue, { [postCheck.id]: postCheck.question }, now);
      // A question the queue refuses is left out: the follow-up never stops a done.
      if (!s.error?.length) postCheckAdded = postCheck;
    }
    // TOL-1 (lib/planTolerance.js): a done task can take its plan past its tolerance (cost included); printed below.
    if (status === 'done' && o.plan) tolLines = require('./lib/planTolerance.js').applyForTasks(queue, [id], { cfg: CONFIG, entries: readPlans().entries ?? [], events: require('./lib/timeCost.js').usageEvents(readTimeLog()), history: require('./lib/queueArchive.js').withArchive(queue, FOLDER) }).lines;
    return o;
  });
  if (measurement) {
    console.log(measurementLine(r));
    // Output or thinking per turn over 2x the agent type's 14-day median (lib/costMeasures.js): said, never a stop.
    for (const l of turnWarningLines(r)) console.log(l);
  }
  if (status === 'review' && r.started)
    logTime(id, 'delivered', `${minutes(r.started, r.delivered)} min to delivery`);
  if (status === 'done' && r.started) {
    logTime(
      id,
      'done',
      `${minutes(r.started, r.done)} min total${r.delivered ? `, ${minutes(r.delivered, r.done)} min review/merge` : ''}; ${pluginText(val('--remark') ?? '')}`,
    );
  }
  console.log(
    `${id}: ${status}${qa ? ' · label visual: now in the owner QA list (ravenseat qa)' : ''}`,
  );
  if (there) console.log(there);
  for (const l of tolLines) console.log(l);
  if (roundsClosed.length) console.log(RQ.closedRoundLine(roundsClosed, status));
  if (goneClosed)
    console.log(`${id}: attempt ${goneClosed.attempt}'s agent is gone (${require('./lib/logic/attempt.js').goneWhy(goneClosed)}): ended it (interrupted).`);
  // WT-RELEASE-1: a clean worktree that still holds the branch would refuse the next start (lib/orchestratorHelp.js). It is
  // left alone while an attempt is open: its agent may be between two commits.
  if (status === 'waiting') {
    const OH = require('./lib/orchestratorHelp.js');
    const branch = r.branch ?? branchFor(id);
    const holders = OH.freeBranchHolders({ list: git(['worktree', 'list', '--porcelain']), git, branch, busy: OH.agentMayRun(r, statusBefore) });
    for (const l of OH.holderLines(holders, branch)) console.log(l);
  }
  if (holdCleared != null)
    console.log(`${id}: the owner's hold is cleared (${holdCleared}); pulse-check reports it and fill can start it again.`);
  if (postCheckAdded)
    console.log(
      `${postCheckAdded.entry.id} is built: owner question ${postCheckAdded.id} asks whether its success measure was met ` +
        `(no task waits on it; ${CLI} plan postcheck shows the estimate record).`,
    );
  if (wiringOff) console.error(wiringOff);
  if (reviewOff) console.error(reviewOff);
  // Merged on GitHub is proof enough: a squash or a local base that is behind would read as "nothing of it was merged".
  if (unproven && r.pr?.state !== 'merged') {
    const info = branchInfo(unproven.branch);
    const uncounted = info.exists && info.commits === null; // git could not count: the branch may hold work
    const why = uncounted
      ? `commits not counted on branch ${unproven.branch} (git could not count them), so some may not be in ${CONFIG.baseBranch}`
      : info.exists && info.commits
        ? `branch ${unproven.branch} has ${info.commits} commit(s) that are not in ${CONFIG.baseBranch}: nothing of it was merged`
        : !unproven.started
          ? 'the queue never started it and no branch holds work for it'
          : null;
    if (why) {
      const freed = unproven.freed.length ? ` ${unproven.freed.join(', ')} wait(s) on it and can start now.` : '';
      console.error(
        `WARNING: ${id} is set done by hand, but ${why}.${freed} ` +
          `If the work is not really done: ${CLI} set ${id} ${uncounted || (info.exists && info.commits) ? 'review, then ' + CLI + ' merge ' + id : 'waiting'}.`,
      );
    }
  }
  if (status === 'cancelled') {
    const stillOpen = require('./lib/pullRequest.js').cancelLine(r);
    if (stillOpen) console.log(stillOpen);
    // Nothing is deleted on its own, since the work may be wanted. Said here, so it does not stay unnoticed.
    const branch = r.branch ?? branchFor(id);
    // TIDY-CANCEL-SAFE-1: a branch outside the prefix, a protected one or one another open task names is kept, in one line.
    const drop = require('./lib/tidy.js').dropCancelledBranch({
      branch,
      base: CONFIG.baseBranch,
      run: git,
      log: (l) => console.log(l),
      prefix: PREFIX,
      production: CONFIG.productionBranch ?? null,
      exclude: CONFIG.excludeBranches ?? [],
      tasks: read().tasks ?? [],
      selfId: id,
    });
    const info = drop.dropped || drop.kept ? { exists: false } : branchInfo(branch);
    if (info.exists) {
      const worktrees = G.readWorktrees(git);
      const holders = G.worktreesOfBranch(worktrees, (x, y) => git(['merge-base', '--is-ancestor', x, y]) != null, branch, CONFIG.baseBranch);
      const holder = holders.length ? holders.map((w) => w.path).join(', ') : null;
      const uncounted = info.commits === null; // git could not count: said, never read as no commits
      const has = uncounted ? ', commits not counted (some may not be merged)' : info.commits ? ` with ${info.commits} commit(s) that are not merged` : '';
      const goes = uncounted ? ' (any commits on it go with it)' : info.commits ? ' (the commits go with it)' : '';
      console.log(
        `Left behind: branch ${branch}${has}${holder ? `, worktree ${holder}` : ''}. ` +
          `To drop it: ${holder ? `${CLI} cleanup-worktree ${branch} --abandon --execute (the branch stays), then ` : ''}git branch -D ${branch}${goes}.`,
      );
    }
  }
  focusCleanOut();
  if (status === 'waiting') printFreeSlots(); // PARALLEL-LOCK-1
  // Only a live cursor: an expired one belongs to a session long gone, and this would make it look alive under its name.
  if (orchestratorStep && L.orchestratorStatus(readCursor()).active) pulseCursor(`set ${id} ${status}`);
}

/** `ravenseat cancel` (the usage is at the top of queue.mjs). */
export function cmdCancel() {
  // Cancel (or decline) one waiting or proposed task, logged so `undo` can put it back (lib/queueTaskEdit.js).
  const TE = require('./lib/queueTaskEdit.js');
  const [, id] = a;
  if (!id || id.startsWith('--')) die('cancel <id> [--remark "..."] [--keep] [--by "..."] [--expect-changed <iso>] [--json]');
  // One task a call: a second id was dropped without a word. Read before the first option and after one without a value,
  // so the value of an option is never taken for an id.
  const rest = a.slice(2);
  const firstOption = rest.findIndex((x) => x.startsWith('--'));
  const more = rest.filter((x, i) => !x.startsWith('--') && (firstOption < 0 || i < firstOption || ['--keep', '--json'].includes(rest[i - 1])));
  if (more.length) die(`Nothing was cancelled: cancel takes one task a call, and this names ${[id, ...more].join(', ')}. Run it once for each.`);
  const json = a.includes('--json');
  const remark = val('--remark') ?? null;
  // --keep (roadmap 0f): the no also becomes a proposed "Not building" entry in the catalog, the remark's reason as its
  // text. Refused before anything is cancelled when catalog.captureAnswers is off or from a track worktree.
  const keep = a.includes('--keep');
  if (keep) keepRefused('cancel');
  let title = null;
  let stillOpen = null;
  const RQ = require('./lib/doneCheck.js');
  let roundsClosed = [];
  // A proposal before the cancel: a decline is the owner's answer to an Approve card, so it gets a decision row.
  let proposal = null;
  editLogged('cancel', (queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (o?.status === 'proposed') proposal = { id: o.id, added_at: o.added_at ?? null };
    const now = new Date().toISOString();
    const r = TE.cancelTask(o, { remark: pluginText(remark), now });
    if (r.error) {
      if (!json) die(`Not cancelled: ${o ? r.error : `unknown task ${id}`}`);
      console.log(JSON.stringify({ ok: false, error: [o ? r.error : `unknown task ${id}`] }));
      if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
      process.exit(1);
    }
    title = o.title ?? id;
    stillOpen = require('./lib/pullRequest.js').cancelLine(o);
    roundsClosed = RQ.closeRoundQuestions(queue, o, { now });
    // As set does: the parts folded into a cancelled host unfold back (lib/logic/foldParts.js hostClosed).
    require('./lib/logic/foldParts.js').hostClosed(queue, o, { now });
    autoCleanFocus(queue, `cancel ${id}`);
  });
  const declined = /^\s*declined\b/i.test(String(remark ?? ''));
  // The decision row (section 7.1 of plans/autonomi-nivaa-utredning.md): a declined proposal. The reason stays out
  // (`note` says there was one). Fails open, as every time log row does.
  if (declined && proposal) {
    try {
      const DROWS = require('./lib/decisionRows.js');
      const note = !!remarkReason(remark);
      logEvent([DROWS.taskRow({ verb: 'approve', task: proposal, chosen: 'Decline', note, by: val('--by') ?? null, surface: DROWS.surfaceOf(process.env) })]);
    } catch {
      /* error-ignored: measurement only */
    }
  }
  const kept = keep
    ? keepAsNotBuilding({ title, why: pluginText(remarkReason(remark)), source: `${declined ? 'declined proposal' : 'cancelled task'} ${id}` })
    : null;
  if (json) console.log(JSON.stringify({ ok: true, id, log: lastEntry?.nr ?? null, ...(kept ? { keep: kept } : {}) }));
  else {
    console.log(`${id}: cancelled`);
    if (stillOpen) console.log(stillOpen);
    if (roundsClosed.length) console.log(RQ.closedRoundLine(roundsClosed, 'cancelled'));
    if (kept) console.log(kept.line);
    focusCleanOut();
    if (undoHint()) console.log(undoHint());
  }
}

/** EDIT-FILE-1: what `edit <id> --file <json>` holds, read as add and edit-many read theirs. Refused in one line. */
function fieldsFromFile(id) {
  // The guard does not read the file, so an owner answer never comes from one. ownerFlagOf is the guard's own reading of --by.
  if (require('./lib/approval/calls.js').ownerFlagOf(a))
    die(`Nothing changed: edit ${id} --file does not go together with --by owner. Use --json for an owner answer.`);
  if (a.includes('--json')) die(`Nothing changed: edit ${id} takes --file or --json, not both.`);
  const file = val('--file');
  if (!file || file.startsWith('--')) die(`Nothing changed: edit ${id} --file needs the path of a JSON file.`);
  try {
    return SF.parseJson(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    // The parser quotes the text around the error, line breaks too.
    return die(`Nothing changed: edit ${id} could not read ${file}: ${e.message.replace(/\s+/g, ' ')}`);
  }
}

/**
 * An edit of a task's type (changes `field`): another type brings its class along, unless the edit names a class. A type
 * without a usable base leaves the class as it is, and so does taking the type away. Returns settleType's note.
 */
function editType(o, field, queue) {
  const TT = require('./lib/taskTypes.js');
  const same = TT.typeName(field) === TT.typeName(o);
  const next = { type: field.type, class: field.class ?? (same ? o.class : null) };
  const note = TT.settleType(next, { cfg: CONFIG, queue, fallback: false });
  field.type = next.type ?? null;
  if (next.class != null && next.class !== o.class) field.class = next.class;
  return note;
}

/** `ravenseat edit` (the usage is at the top of queue.mjs). */
export function cmdEdit() {
  const [, id] = a;
  // --add-files a,b (OF-1): adds to owned_files, never removes; the one ownership change a track may make after start.
  if (a.includes('--add-files')) return addFilesEdit(id);
  // CMD-HINTS-1: there is no --remove-files (removing is replacing the list); say the exact --files command instead.
  if (a.includes('--remove-files')) die(removeFilesHint(id, read().tasks.find((x) => x.id === id), val('--remove-files')));
  const fromFile = a.includes('--file');
  const field = fromFile ? fieldsFromFile(id) : JSON.parse(val('--json') ?? '{}');
  // AUD-B4-3: --json is a set of fields; null, an array, a string or a number is refused (Object.assign would skip it or
  // spread an array's indexes into the task).
  if (field === null || typeof field !== 'object' || Array.isArray(field))
    die(`edit ${id}: ${fromFile ? '--file' : '--json'} must be an object of fields, like '{"priority_bonus":2}'.`);
  // --accept "<criterion>" (repeatable) replaces the acceptance criteria (null in --json removes them).
  const accepts = values('--accept');
  if (accepts.length) field.acceptance = accepts;
  // --files a,b replaces the files the task owns (--files "" empties the list). Locked after the start like --json.
  // EDIT-FILES-MULTI-1 (FR-60): the space form `--files a b c` takes every argument up to the next flag; it kept only a.
  if (a.includes('--files'))
    field.owned_files = values('--files').join(',').split(',').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean);
  // --description "<text>" sets or replaces the short human summary; --description "" removes it (as null or "" in
  // --json does). Stored trimmed (lib/taskDescription.js); a value that is not text is refused by validate below.
  if (a.includes('--description')) field.description = val('--description') ?? '';
  if (Object.hasOwn(field, 'description')) {
    const d = DESC.descriptionValue(field.description);
    if (!d.error) field.description = d.value;
  }
  // --issue 12 | owner/name#12 | none links the task to a GitHub issue (GH-2, lib/issueLink.js); the repo of a bare
  // number is the origin remote's. none (or "") removes the link.
  if (a.includes('--issue')) field.issue = issueArg();
  // PULSE-HOLD-2: --unhold (or "hold": null in --json) clears the owner's hold; a hold is only set by
  // pulse-check --hold <id> --reason, which stamps its time.
  if (a.includes('--unhold')) field.hold = null;
  if ('hold' in field && field.hold != null)
    die(`edit ${id}: a hold is set with ${CLI} pulse-check --hold ${id} --reason "<why>"; edit only clears it (--unhold).`);
  // --risk-first "<assumption>" sets the riskiest assumption (lib/riskFirst.js, DR-2); --risk-first "" removes it.
  // Locked after the start like --accept (lib/doneCheck.js LOCKED_FIELDS): only --by owner changes it then.
  if (a.includes('--risk-first')) field.risk_first = String(val('--risk-first') ?? '').trim() || null;
  // --no-criteria-reason "<why>" says why the task has no acceptance and no done_when (PS-7, lib/startChecks.js);
  // "" removes it, and the missing-criteria warning comes back.
  if (a.includes('--no-criteria-reason'))
    field.no_criteria_reason = String(val('--no-criteria-reason') ?? '').trim() || null;
  // --model <name>, --effort <level> and --type <name> set what the task runs with (lib/modelRouting.js, checked by
  // validate below, and lib/taskTypes.js); "" removes the choice, so the setting or the default applies again (flagText
  // says what counts as empty).
  for (const k of ['model', 'effort', 'type'])
    if (a.includes(`--${k}`)) field[k] = require('./lib/queueTaskEdit.js').flagText(val(`--${k}`)) || null;
  // --bonus "<text>" adds text to the mission (the track block) and the remarks, with a timestamp.
  const bonus = a.includes('--bonus') ? (val('--bonus') ?? '') : null;
  if (bonus != null && !String(bonus).trim())
    die('edit <id> --bonus "<text>": the addition is empty.');
  // Status fields, the pick fields and bonus (--bonus above) are only changed with their own commands and flags.
  // The list, with the reasons, is lib/taskFields.js QUEUE_OWNED, which add reads too.
  for (const f of TF.queueOwned('command')) delete field[f];
  // AUD-B4-3: from a track worktree, the owner stamp, the fix-round record, the review items, the wiring, the blockers and
  // the park state are the queue's and the owner's, never the track's (a track could clear its own guards). The main
  // session and the owner keep every field. Asked only when one of them is in the edit.
  const denied = TF.queueOwned('track').filter((f) => Object.hasOwn(field, f));
  if (denied.length && trackBranchHere())
    die(`Not changed: edit ${id} from a track worktree (${trackBranchHere()}) cannot set ${denied.join(', ')}; the orchestrator or the owner sets them.`);
  // PLUGIN-ACT-1: who added a task is recorded once, by add.
  if (PLUGIN_BY && Object.hasOwn(field, 'added_by')) die(`Not changed: ${PLUGIN_BY} cannot set added_by of ${id}: it says who added the task.`);
  // An edit with nothing to write (a mistyped flag, or only fields with their own commands) must not look like it worked.
  const unknownFlags = a.filter(
    (x) => x.startsWith('--') && !['--json', '--file', '--files', '--accept', '--bonus', '--description', '--issue', '--risk-first', '--no-criteria-reason', '--model', '--effort', '--type', '--unhold', '--by', '--reason'].includes(x),
  );
  if (!Object.keys(field).length && bonus == null && !read().tasks.some((x) => x.id === id)) die(`Unknown task ${id}`);
  if (!Object.keys(field).length && bonus == null)
    die(`Nothing changed: ${unknownFlags.length ? `edit does not know ${unknownFlags.join(', ')}. ` : ''}edit ${id} needs --json '{...}', --file <json>, --files a,b, --accept "<criterion>", --description "<text>" or --bonus "<text>". Status: ${CLI} set ${id} <status>.`);
  // OWN-3: a glob in owned_files (--files or --json) becomes the exact tracked paths; no match refuses the edit.
  const ownedGlobs = expandOwnedGlobs([field], { label: id });
  if (ownedGlobs.errors.length) die(`Invalid change: ${ownedGlobs.errors.join('; ')}`);
  // The ids a `fixes` edit adds (not the ones already there): each is a new defect after merge for the finding log.
  let newFixes = [];
  // The mission this edit moved out of queue.json (moveLongMission), for the NOTE line and --answer-json.
  const missionMoved = [];
  let ownerNotNeeded = false;
  // FRICTION-SMALL-1: the WARNING lines for a new dependency on a parked task (the change is saved either way).
  let parkWarnings = [];
  let typeNote = null;
  editLogged('edit', (queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    // For the owner-edit stamp at the end: the task as it was, to tell a real change from a no-op.
    const taskBefore = JSON.stringify(o);
    const fixesBefore = FX.fixesList(o.fixes) ?? [];
    if ('type' in field) typeNote = editType(o, field, queue);
    // The finish line is fixed once the task has started (only the owner moves it, never a track).
    const locked = lockError(o, field);
    const taken = locked ? takesUnchangedFiles(o, field, queue) : null;
    if (locked && !taken?.ok) die(`Not changed: ${locked}${taken?.changed.length ? `. Files changed by the task: ${taken.changed.join(', ')}` : ''}`);
    // PERM-APPLY-1 (bonus 08.12 part 2): --by owner on an edit that needs none (no field locked after the start, and a
    // bonus only on a task not started) is said, not accepted silently: the owner dialog was not needed for it.
    if (OWNER_BY.has(String(byName()).trim()) && !D.doneLockError(o, field, { by: null }) && (bonus == null || ['proposed', 'waiting'].includes(o.status)))
      ownerNotNeeded = true;
    // CX-0a: `client` (alias `runner`) is set as one field: an edit of either replaces both. It is fixed once the task
    // has started or been picked, since an agent or a person already runs it in that client.
    const clientEdit = 'client' in field || 'runner' in field;
    if (clientEdit && ['running', 'picked', 'review'].includes(o.status) && TF.clientOf({ ...o, ...field }) !== TF.clientOf(o))
      die(`Not changed: ${id} is ${o.status}, so its client is fixed (release or cancel it first).`);
    // A plugin's parked field gets its author and mark before the checks below, so they see what is stored.
    if (PLUGIN_BY && 'parked' in field) {
      const p = require('./lib/pluginActions.js').pluginParked(PLUGIN_BY, field.parked, { had: o.parked, now: new Date().toISOString() });
      if (p.error) die(`Invalid change: ${p.error}`);
      field.parked = p.val;
    }
    const fresh = { ...o, ...field };
    if (clientEdit && !('runner' in field)) delete fresh.runner;
    if (clientEdit && !('client' in field)) delete fresh.client;
    // As add: an archived task the edit now depends on or fixes comes back first, so the checks below see it (audit 11.12).
    if ('fixes' in field || 'depends_on' in field)
      restoreArchived(queue, [fresh.depends_on, fresh.fixes].flat().filter((x) => x != null));
    const f = L.validate(
      fresh,
      queue.tasks.filter((x) => x.id !== id),
      queue.projects,
      { before: o }, // PARK-MERGE-1B: an edit that keeps the task's own auto park passes; a new reserved label does not
    );
    // Only a new mission: a path stored before this check never blocks an edit that sends the old text along.
    const refusedFile = 'mission' in field && field.mission !== o.mission ? missionFileRefused(field.mission) : null;
    if (refusedFile) f.push(refusedFile);
    // Batched (into or out of the batch queue) and depends_on against a task in the batch queue.
    f.push(
      ...L.batchedError(
        fresh,
        queue.tasks.map((x) => (x.id === id ? fresh : x)),
        queue.resolved,
      ),
    );
    // A new waiting_on or merge_waiting_on id must be a registered question (queue.mjs question <id> --text ... first).
    f.push(...L.waitingOnError(fresh, queue, { earlier: o.waiting_on ?? [], earlierMerge: o.merge_waiting_on ?? [] }));
    // No task owns a hotspot (lib/hotspots.js). Checked only when the edit touches the ownership, so a task from before
    // the hotspot was listed never blocks an unrelated edit.
    if ('owned_files' in field || 'hotspot_patch' in field) {
      const H = require('./lib/hotspots.js');
      f.push(...H.ownershipErrors(fresh, H.hotspotsOf(CONFIG)));
    }
    // The ownership prose check that refuses an add ("refuse"), also on an edit that changes the mission or the
    // ownership lists; edit went around it (audit 11.12). A track's own edit is left out, as its add is.
    if (!trackBranchHere() && ['mission', 'owned_files', 'shared_patch'].some((k) => k in field)) {
      const LM = require('./lib/liteMode.js');
      f.push(
        ...require('./lib/startChecks.js').ownershipProseErrors(
          { ...fresh, mission: fresh.mission == null ? '' : (readMission(fresh).text ?? '') },
          { config: CONFIG, lite: LM.isLite(CONFIG), ravenseat: CLI },
        ),
      );
    }
    // A depends_on that closes a cycle leaves every task in it waiting forever. Checked only when the edit touches
    // depends_on or status, so a cycle made before this check existed never blocks an unrelated edit (doctor reports it).
    if ('depends_on' in field || 'status' in field)
      f.push(...L.cycleError(fresh, queue.tasks.map((x) => (x.id === id ? fresh : x))));
    // PARK-DEP-CHECK-1, FRICTION-SMALL-1: a new depends_on on a parked task (or a chain to one) cannot start until it is
    // continued: a WARNING line, never a refusal; the entries the task already had are left alone. --reason "<why>"
    // marks the wait as deliberate: no warning, and the reason goes into the remarks below.
    const parkReason = String(val('--reason') ?? '').trim() || null;
    let parkedDepsAllowed = false;
    parkWarnings = [];
    if ('depends_on' in field) {
      const pd = require('./lib/logic/validate.js').parkedDependencyWarnings(fresh, queue.tasks.map((x) => (x.id === id ? fresh : x)), {
        earlier: o.depends_on ?? [],
        cli: CLI,
      });
      if (pd.length && parkReason) parkedDepsAllowed = true;
      else parkWarnings = pd;
    }
    // `fixes` must name tasks in the queue, never the task itself (lib/fixLinks.js; validate has checked the shape).
    if ('fixes' in field && !FX.fixesShapeError(fresh).length)
      f.push(...FX.fixesError(fresh, queue.tasks.map((x) => x.id)));
    if (f.length) die(`Invalid change: ${f.join('; ')}`);
    if (PLUGIN_BY && Array.isArray(field.remarks)) {
      const had = new Set(o.remarks ?? []);
      field.remarks = field.remarks.map((r) => (had.has(r) ? r : pluginText(r)));
    }
    Object.assign(o, field);
    if (parkedDepsAllowed)
      o.remarks = [
        ...(Array.isArray(o.remarks) ? o.remarks : []),
        `${new Date().toISOString()} waits on a parked task on purpose (--reason): ${pluginText(parkReason)}`,
      ];
    // Stored as a list; null or [] removes the link.
    if ('fixes' in field) {
      const list = FX.fixesList(field.fixes);
      if (list.length) o.fixes = list;
      else delete o.fixes;
      newFixes = list.filter((x) => !fixesBefore.includes(x));
    }
    // `batched: false` takes the task out of the batch queue; the field is removed so the queue file looks as before.
    if (o.batched === false) delete o.batched;
    // null removes the done command, the criteria and the task's own fix-round cap (the config cap applies again).
    // And null (--risk-first "") removes the riskiest assumption, null (--no-criteria-reason "") the PS-7 reason.
    for (const k of ['done_when', 'acceptance', 'max_fix_rounds', 'risk_first', 'no_criteria_reason', 'model', 'effort', 'type', 'hold'])
      if (k in field && field[k] == null) delete o[k];
    if ('model' in field || 'effort' in field) require('./lib/modelRouting.js').normalizeModelAndEffort(o);
    if ('merge_waiting_on' in field && !(Array.isArray(field.merge_waiting_on) && field.merge_waiting_on.length)) delete o.merge_waiting_on;
    // `sources` is replaced as a whole; null or [] removes it (the task then reads its plan entry's sources again).
    if ('sources' in field && !(Array.isArray(field.sources) && field.sources.length)) delete o.sources;
    // An empty description (null, "" or blank, made null above) removes the field, so the queue file looks as before.
    if ('description' in field && field.description == null) delete o.description;
    // null (--issue none) removes the issue link.
    if ('issue' in field && field.issue == null) delete o.issue;
    // The client as validated (`fresh`), stored as `client`; null or "" removes it (the default client again).
    if (clientEdit) {
      delete o.client;
      delete o.runner;
      Object.assign(o, TF.normalizeClient({ client: fresh.client, runner: fresh.runner }));
    }
    if (bonus != null) {
      const t = L.addToBonus(o, pluginText(bonus), new Date().toISOString());
      if (t) die(`Invalid bonus: ${t}`);
    }
    // A new mission longer than queue.missionInlineMax goes to <dataFolder>/mission/<id>.md (cli/context.mjs
    // moveLongMission), last, so a refused edit writes no file. Only when this edit sets the mission: an old long
    // inline mission is left alone by an edit of another field. The changelog (editLogged) then holds the path.
    if ('mission' in field) {
      const m = moveLongMission(o);
      if (m) missionMoved.push(m);
    }
    // J14 follow-up: an owner edit (--by owner, or the board's Edit with --by theBoard) that changed the task stamps
    // edited_at, so "Changed 24 h" and History see it. Never from inside a track worktree, whatever --by says, and
    // never for an agent's or the machine's edit (any other --by), so the stamp means "you changed this".
    if (OWNER_BY.has(String(byName()).trim()) && JSON.stringify(o) !== taskBefore && !trackBranchHere())
      o.edited_at = new Date().toISOString();
  });
  // The finding log (lib/findingSources.js), after the write: one row per newly fixed task, at most a warning.
  if (newFixes.length) FSRC.record(() => FSRC.fixLinks({ id, fixes: newFixes }));
  const changedField = [...Object.keys(field), ...(bonus != null ? ['bonus', 'remarks'] : [])];
  // The task links (V1, cli/taskLinksCheck.mjs), only when this edit wrote one (plan, sources or source): an old
  // broken link is doctor's row, not a surprise on an unrelated edit. The change is saved either way.
  const touchesLinks = ['plan', 'sources', 'source'].some((k) => k in field);
  const links = touchesLinks ? linkProblems(read().tasks.filter((x) => x.id === id)) : [];
  // A description this edit set over the soft limit (lib/taskDescription.js): one WARNING line; it is saved anyway.
  const descriptionLine = 'description' in field ? DESC.descriptionWarning(id, field.description) : null;
  // TASKQ-HINTS-1 (5): an edit of the mission or a --bonus gets add's light check lines, warnings only (the report's 28
  // gaps that came in through an edit after add). Never from a track worktree, as add skips a track's proposal.
  const editChecks = 'mission' in field || bonus != null ? editCheckWarnings(id, bonus) : [];
  const there = stillThere(read().tasks.find((x) => x.id === id), ', then start it again to send the new one');
  // --answer-json (the board): one JSON line with the changelog no., so "Undo" rolls back exactly this edit.
  if (a.includes('--answer-json'))
    console.log(
      JSON.stringify({
        ok: true,
        id,
        changed: changedField,
        log: lastEntry?.nr ?? null,
        linkProblems: linkProblemsJson(links),
        // Only when the mission moved, so the answer is as before otherwise.
        ...(missionMoved.length ? { missionMoved: missionMovedJson(missionMoved) } : {}),
        // Only when the description is over the soft limit, for the same reason (a list, as in add).
        ...(descriptionLine ? { descriptionWarning: [descriptionLine] } : {}),
        ...(ownedGlobs.notes.length ? { ownedGlobs: ownedGlobs.notes } : {}),
        ...(ownerNotNeeded ? { ownerNotNeeded: true } : {}),
        ...(parkWarnings.length ? { parkedDependency: parkWarnings } : {}),
        ...(editChecks.length ? { addChecks: editChecks } : {}),
        ...(there ? { stillThere: there } : {}),
      }),
    );
  else {
    console.log(`${id} changed: ${changedField.join(', ')}`);
    if (there) console.log(there);
    // OUTPUT-REPEAT-1: of the advice warnings, only the ones the last edit of this task did not say already.
    const warned = {};
    if ('mission' in field || bonus != null) warned.checks = editChecks;
    if ('done_when' in field) warned.done_when = [require('./lib/doneCheck.js').doneWhenWarning(id, field.done_when, { root: GIT_ROOT })];
    if ('description' in field) warned.description = [descriptionLine];
    // CX-0a fix round 1 (L4): an edit that set the client or the class warns when a read-only client gets writing work.
    if (['client', 'runner', 'class'].some((k) => k in field)) warned.client = [TF.clientWarning(read().tasks.find((x) => x.id === id))];
    if (typeNote) console.log(`WARNING: ${id}: ${typeNote}.`);
    if ('type' in field) {
      const queue = read();
      for (const x of require('./lib/taskTypes.js').taskLines(queue.tasks.find((t) => t.id === id), { cfg: CONFIG, queue })) console.log(x);
    }
    const news = rememberWarnings(id, warned);
    for (const x of news.show.checks ?? []) console.log(x);
    for (const x of parkWarnings) console.log(x);
    if (ownerNotNeeded) console.log(OWNER_NOT_NEEDED);
    for (const x of ownedGlobs.notes) console.log(`Note: ${x}`);
    for (const m of missionMoved) console.log(missionMovedLine(m));
    printLinkWarning(links, 'changed');
    for (const kind of ['done_when', 'description', 'client']) for (const x of news.show[kind] ?? []) console.log(x);
    if (news.same) console.log(`(${news.same} warning(s) as at the last edit of ${id}, not repeated)`);
    // FEEDBACK #77: an edit that set the mission gets the same one WARNING line as add when it has hidden bidi or
    // control characters (code points only, lib/helperScan.js). Read after the write, so a moved or file mission counts.
    if ('mission' in field) {
      const t = read().tasks.find((x) => x.id === id);
      const hidden = t?.mission == null ? null : require('./lib/helperScan.js').hiddenCharWarning(id, readMission(t).text, 'mission');
      if (hidden) console.log(hidden);
      // TRIAL-IN-TRACK-1: and the same line as add when the new mission asks the track to run a queue itself.
      const queueRun = t?.mission == null ? null : require('./missionText.js').queueRunWarning(id, readMission(t).text);
      if (queueRun) console.log(queueRun);
    }
    if (bonus != null)
      console.log(
        'The addition is in the track block from now on (ravenseat trackFile / fill --ids). If the track is already running: ' +
          `send it with ${require('./lib/clients/index.js').relayWord()}.`,
      );
    if (undoHint()) console.log(undoHint());
  }
}

/** OUTPUT-REPEAT-1: what `edit` last warned about, per task: { "<id>": { "<kind>": ["<line>"] } }, newest last. */
const EDIT_WARNED_FILE = 'edit-warned.json';
const EDIT_WARNED_TASKS = 200;
/** The shared-owner line (lib/startChecks.js sharedOwnerLine): its head, and the tasks with their files. */
const SHARED_FILES = /^(WARNING: \S+ shares owned files with )(.+?)( and no depends_on path joins them)/;

/**
 * OUTPUT-REPEAT-1: which of this edit's warnings to show, against what the last edit of the task warned about. A line
 * said then is only counted (`same`); a new or changed one is shown whole, except the shared files line: once it has been
 * shown in full, a changed one is the number of files and the task ids. `keep` is the new record: the kinds this edit
 * checked replaced, the others as they were. Pure.
 * @param {Record<string, (string|null)[]>} warned the lines per kind this edit checked
 * @param {Record<string, unknown>} before the record from the last edit ({} = none)
 * @returns {{ show: Record<string, string[]>, same: number, keep: Record<string, string[]> }}
 */
export function newWarnings(warned, before) {
  const show = {};
  const keep = { ...before };
  let same = 0;
  for (const [kind, all] of Object.entries(warned)) {
    const lines = all.filter(Boolean);
    const old = Array.isArray(before[kind]) ? before[kind] : [];
    const sharedBefore = old.some((l) => SHARED_FILES.test(String(l)));
    show[kind] = [];
    for (const line of lines) {
      if (old.includes(line)) same += 1;
      else show[kind].push(sharedBefore ? shortShared(line) : line);
    }
    keep[kind] = lines;
  }
  return { show, same, keep };
}

/** The shared files line with the files as a count: "WARNING: A shares 3 owned file(s) with B, C ...". Other lines as they are. */
function shortShared(line) {
  const m = SHARED_FILES.exec(line);
  if (!m) return line;
  const groups = [...m[2].matchAll(/(\S+) \([a-z]+: (.*?)\)(?=, \S+ \([a-z]+: |$)/g)];
  if (!groups.length) return line;
  const files = new Set(groups.flatMap((g) => g[2].split(', ')));
  return `${m[1].replace('shares owned files', `shares ${files.size} owned file(s)`)}${groups.map((g) => g[1]).join(', ')}${m[3]} (changed since the last edit).`;
}

/** newWarnings against <data folder>/edit-warned.json, which then holds this edit. No or unreadable record: all shown. */
function rememberWarnings(id, warned) {
  const all = readWarned();
  const before = Object.hasOwn(all, id) && all[id] && typeof all[id] === 'object' ? all[id] : {};
  const r = newWarnings(warned, before);
  if (Object.keys(warned).length) writeWarned(all, { [id]: r.keep });
  return r;
}

/** The whole record in <data folder>/edit-warned.json; {} when there is none or it cannot be read. */
function readWarned() {
  try {
    const j = require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(FOLDER, EDIT_WARNED_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {}; // error-ignored: no memory, so every warning is shown
  }
}

/** Writes the record with these tasks' entries replaced and put last (the newest EDIT_WARNED_TASKS are kept). */
function writeWarned(all, entries) {
  try {
    const old = Object.entries(all).filter(([id]) => !Object.hasOwn(entries, id));
    const next = Object.fromEntries([...old, ...Object.entries(entries)].slice(-EDIT_WARNED_TASKS));
    require('./lib/store/fileBackend.js').writeText(path.join(FOLDER, EDIT_WARNED_FILE), `${JSON.stringify(next)}\n`);
  } catch {
    // error-ignored: the warnings are shown again at the next edit or fill
  }
}

/**
 * ADD-ONE-LINE-1: what `add` said about its tasks, in the same record: `add` holds the full text of the warnings it said
 * on one line (add --warnings <id>), `start` the task as it was then (startKey) and `startLines` the start checks' lines
 * for it, so fill does not say those again.
 * @param {object[]} tasks the tasks as stored
 * @param {Record<string, string[]>} full lib/startChecks.js foldWarnings
 * @param {{ startLines: (t: object) => string[] | null }} o startLines: the start checks' lines for the task, or null when
 *   the orchestrator did not read them at the add
 */
export function rememberAdd(tasks, full, { startLines }) {
  const entries = {};
  for (const t of tasks) {
    const said = startLines(t);
    const entry = { ...(full[t.id] ? { add: full[t.id] } : {}), ...(said ? { start: startKey(t), startLines: said } : {}) };
    if (Object.keys(entry).length) entries[t.id] = entry;
  }
  if (Object.keys(entries).length) writeWarned(readWarned(), entries);
}

/** The full text of the warnings `add` said on one line for the task. */
export function warningsAtAdd(id) {
  const all = readWarned();
  const lines = Object.hasOwn(all, id) ? all[id]?.add : null;
  return Array.isArray(lines) ? lines.map(String) : [];
}

/**
 * The start checks' lines for the task that `add` has not said: all of them when the task changed since or is unknown, and
 * only the new ones when it did not (a folder the mission names may have come to the disk after the add).
 * @param {object} task
 * @param {string[]} lines cli/context.mjs startCheckLines
 * @returns {string[]}
 */
export function newStartLines(task, lines) {
  if (!lines.length) return lines;
  const all = readWarned();
  const r = Object.hasOwn(all, task.id) ? all[task.id] : null;
  if (!Array.isArray(r?.startLines) || r.start !== startKey(task)) return lines;
  return lines.filter((l) => !r.startLines.includes(l));
}

/** lib/startChecks.js startKey, with the mission read from its file when it is one. */
function startKey(t) {
  const m = t.mission == null ? {} : readMission(t);
  return require('./lib/startChecks.js').startKey(t, m.text ?? m.error);
}

/**
 * TASKQ-HINTS-1 (5): the add-check WARNING lines for a task after `edit` set its mission or added a bonus (the bonus text
 * joins the mission for the check): lib/startChecks.js editCheckLines, missionText.js mustNeverWarning and the failure
 * paths check. Warnings only; a failure costs the lines, never the edit (it is already saved). None from a track
 * worktree or in lite mode.
 * @param {string} id
 * @param {string | null} bonus
 * @returns {string[]}
 */
function editCheckWarnings(id, bonus) {
  try {
    if (trackBranchHere()) return [];
    const LM = require('./lib/liteMode.js');
    if (LM.isLite(CONFIG)) return [];
    const queue = read();
    const t = (queue.tasks ?? []).find((x) => x.id === id);
    if (!t) return [];
    const text = [t.mission == null ? '' : (readMission(t).text ?? ''), bonus ?? ''].filter(Boolean).join('\n\n');
    const task = { ...t, mission: text };
    const MT = require('./missionText.js');
    const SC = require('./lib/startChecks.js');
    const fp = SC.failurePathsWanted(task) ? MT.failurePathsCheck(task, text) : { errors: [], lines: [] };
    const mn = MT.mustNeverWarning(task, { gates: CONFIG.gates, protectedPaths: autoAcceptContext(queue).protectedPaths });
    // TIDY-CANCEL-SAFE-1 (review 18.12 #2 H4): the base file list, so the owned-path and test-file hints speak (as add).
    const listed = BASE && GIT_ROOT ? baseGit(['ls-tree', '-r', '--name-only', `refs/heads/${BASE}`]) : null;
    const baseFiles = typeof listed === 'string' && listed ? listed.split(/\r?\n/).filter(Boolean) : null;
    const lines = SC.editCheckLines(task, { config: CONFIG, baseFiles, tasks: queue.tasks ?? [], ravenseat: CLI });
    // The test files that import an owned source file, as add prints them (cli/tasks.mjs).
    const importers = require('./lib/ownershipHints.js').testImporterHints([task], { root: GIT_ROOT, ravenseat: CLI });
    const out = [...lines, ...importers, ...fp.lines, ...fp.errors.map((e) => `WARNING: ${id}: ${e}`)];
    if (mn && !out.some((l) => l.startsWith(`WARNING: ${id}: a guard task (`))) out.push(mn);
    return [...new Set(out)];
  } catch {
    return []; // error-ignored: advice lines; the edit is already saved
  }
}

/**
 * The refusal for `edit <id> --remove-files a,b` (CMD-HINTS-1): the flag does not exist, because --files replaces the
 * whole list (and is locked after the start like --json). Names the exact --files command that keeps the rest, and
 * the files given that the task does not own. Changes nothing.
 * @param {string} id
 * @param {{ owned_files?: string[], status?: string } | undefined} task
 * @param {string | undefined} list the --remove-files value, comma separated
 * @returns {string}
 */
export function removeFilesHint(id, task, list) {
  if (!task) return `Unknown task ${id}`;
  const norm = (s) => String(s).trim().replace(/\\/g, '/');
  const drop = String(list ?? '').split(',').map(norm).filter(Boolean);
  const owned = (task.owned_files ?? []).map(norm);
  if (!drop.length) return `Nothing changed: --remove-files needs a list. ${id} owns: ${owned.join(',') || '(none)'}.`;
  const gone = new Set(drop.map((f) => f.toLowerCase()));
  const keep = owned.filter((f) => !gone.has(f.toLowerCase()));
  const notOwned = drop.filter((f) => !owned.some((o) => o.toLowerCase() === f.toLowerCase()));
  return [
    `Nothing changed: edit has no --remove-files; --files replaces the whole list. Run:`,
    `  ${CLI} edit ${id} --files "${keep.join(',')}"`,
    ...(notOwned.length ? [`(${id} does not own ${notOwned.join(', ')}.)`] : []),
  ].join('\n');
}

/**
 * `ravenseat edit <id> --add-files a,b [--by owner]` (OF-1, FR-40; the rules are lib/ownedFilesAdd.js addFilesPlan).
 * Adds entries to owned_files and never removes one, so it is not the locked replace (doneCheck LOCKED_FIELDS) that
 * `--files` is: a track adds FREE files to its own task after the start (from its worktree, only its own task), and the
 * owner (--by owner or theBoard, outside a track) adds guard and config files too. A file another active task owns, a
 * hotspot or a path that is not repo-relative is refused for everyone. Logged in the changelog (undo takes it back),
 * the time log (files-added) and as a remark that receive reads ("files added during the track").
 */
function addFilesEdit(id) {
  const OFA = require('./lib/ownedFilesAdd.js');
  // FR-217: whatever exit this takes, a grant that added nothing (another active task holds the file) gives the yes back.
  let added = false;
  process.once('exit', () => settleOwnerSpend(added, 'edit'));
  const other = a.filter((x) => x.startsWith('--') && !['--add-files', '--by', '--answer-json'].includes(x));
  if (other.length) die(`Not changed: --add-files goes alone (not with ${other.join(', ')}). ${CLI} edit ${id} --add-files a,b`);
  // EDIT-FILES-MULTI-1: every argument up to the next flag (`--add-files a b` or `a,b`); a track's guard shape stays a,b.
  const files = OFA.splitFiles(values('--add-files').join(','));
  // Audit P0-12 (11.12): a new file in a new folder whose name is common (index.ts) was refused even for the owner.
  // The owner's --add-files is taken as written.
  const ownerAdds = OWNER_BY.has(String(byName() ?? '').trim()) && !trackBranchHere();
  const misplaced = ownerAdds ? [] : misplacedPaths(files);
  if (misplaced.length)
    die(`Not changed: ${misplaced.length} path(s) look misplaced (paths are from the repo root):\n${misplaced.map((x) => `  ${x.path}: ${x.reason}`).join('\n')}`);
  const inTrack = trackBranchHere();
  const by = String(byName() ?? '').trim();
  const owner = OWNER_BY.has(by) && !inTrack;
  const H = require('./lib/hotspots.js');
  const hotspots = H.hotspotsOf(CONFIG);
  const existsAtBase = codeFilesAtBase();
  const who = owner ? 'owner' : inTrack ? 'track' : by || 'orchestrator';
  let plan = null;
  editLogged('edit', (queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    // A track adds files to every task on its branch (the branch id, and each active task whose `branch` is this one):
    // the same rule as the push guard (lib/pushGuard.js trackAddFilesReason; OF-1c).
    if (inTrack && !OFA.ownTaskIds(inTrack, queue.tasks, PREFIX).includes(id))
      die(`Not changed: a track adds files only to its own task (this worktree is ${inTrack}). Put what ${id} needs in your report.`);
    plan = plannedAdd(queue, o, files, { owner, existsAtBase });
    if (plan.error) die(`Not changed: ${plan.error}`);
    if (!plan.add.length) die(addFilesRefusal(id, plan, OFA));
    o.owned_files = [...(o.owned_files ?? []), ...plan.add];
    const f = H.ownershipErrors(o, hotspots);
    if (f.length) die(`Invalid change: ${f.join('; ')}`);
    const remark = OFA.addedRemark(plan.add, { by: who });
    o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${new Date().toISOString()} ${remark}`];
    if (plan.granted.length) o.remarks.push(`${new Date().toISOString()} ${OFA.grantedRemark(plan.granted, { by: 'auto-grant' })}`);
    if (owner) o.edited_at = new Date().toISOString();
  });
  added = true;
  logTime(id, 'files-added', OFA.addedRemark(plan.add, { by: who }));
  // AUTO-MERGE-1: what merge.autoAgreed granted, with the reason, in its own time log row (lib/autoAgreed.js).
  const grantedText = plan.granted.map((g) => `${g.path} (${g.reason})`).join(', ');
  if (plan.granted.length) logTime(id, require('./lib/autoAgreed.js').FILES_GRANTED_EVENT, `merge.autoAgreed: ${grantedText}`);
  if (a.includes('--answer-json')) {
    console.log(JSON.stringify({ ok: true, id, added: plan.add, already: plan.already, granted: plan.granted, refused: plan.refused, log: lastEntry?.nr ?? null }));
    return;
  }
  console.log(`${id} owned_files: added ${plan.add.join(', ')}${plan.already.length ? ` (already owned: ${plan.already.join(', ')})` : ''}.`);
  if (plan.granted.length) console.log(`AUTO-GRANT (merge.autoAgreed, logged as "files-auto-granted"): ${grantedText}.`);
  for (const l of addFilesRefusalLines(id, plan, OFA)) console.log(l);
  if (undoHint()) console.log(undoHint());
}

/**
 * REVIEW-PILE 11.12: the paths that look like a typo (PERM-1B got queue-board/... for
 * plugin/scripts/orchestrator/queue-board/...), which only the merge guard caught, hours later: the folder is not in the
 * repo while a tracked file of the same name is (the likely meaning). A new file, also in a new folder, with a new name
 * is fine, and so is a path the track's own worktree (cwd) already has.
 * @param {string[]} files @returns {{ path: string, reason: string }[]}
 */
function misplacedPaths(files) {
  const out = [];
  for (const p of files) {
    const rel = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
    if (!rel || /[*?[\]]/.test(rel) || !GIT_ROOT || !rel.includes('/')) continue;
    if (fs.existsSync(path.join(GIT_ROOT, rel)) || fs.existsSync(path.join(GIT_ROOT, rel.slice(0, rel.lastIndexOf('/'))))) continue;
    if (fs.existsSync(path.resolve(rel))) continue;
    const name = rel.split('/').pop();
    const hits = (baseGit(['ls-files', '--', `*/${name}`, name]) ?? '').split('\n').filter(Boolean).slice(0, 3);
    if (hits.length) out.push({ path: p, reason: `its folder is not in the repo; did you mean ${hits.join(' or ')}?` });
  }
  return out;
}

/**
 * Is a file under a protected code folder on the base branch? It is a track's only when it is NEW: an existing module
 * can carry a rule (OF-1 fix round 1, H2). Fix round 2: the full ref refs/heads/<base> (a tag named like the base never
 * decides, H1), one file list compared without case (M1), and any git error means every file exists (L1).
 */
function codeFilesAtBase() {
  const OFA = require('./lib/ownedFilesAdd.js');
  const head = BASE ? `refs/heads/${BASE}` : null;
  const known = !!head && baseGit(['rev-parse', '--verify', '-q', `${head}^{commit}`]) != null;
  return OFA.baseLookup(known ? baseGit(['ls-tree', '-r', '--name-only', head, '--', ...OFA.CODE_FOLDERS]) : null);
}

/** addFilesPlan with this project's settings: merge.autoAgreed grants what lib/autoAgreed.js grantFor allows (AUTO-MERGE-1). */
function plannedAdd(queue, o, files, { owner = false, existsAtBase }) {
  const H = require('./lib/hotspots.js');
  const hotspots = H.hotspotsOf(CONFIG);
  const protectedPaths = autoAcceptContext(queue).protectedPaths;
  return require('./lib/ownedFilesAdd.js').addFilesPlan(o, files, {
    tasks: queue.tasks,
    protectedPaths,
    isHotspot: (p) => H.isHotspot(p, hotspots),
    owner,
    existsAtBase,
    autoGrant: require('./lib/autoAgreed.js').grantFor(o, { config: CONFIG, protectedPaths }),
  });
}

/**
 * GRANT-AUTO-3: what a track's `edit <id> --add-files` says about these files, for its file question (cli/owner.mjs):
 * the same plan and the same misplaced check, so the question never gives a file the edit refuses. A misplaced path is
 * refused by itself; the edit refuses the whole call.
 */
export function trackFilesPlan(queue, o, files) {
  const misplaced = misplacedPaths(files);
  const rest = files.filter((p) => !misplaced.some((x) => x.path === p));
  const plan = rest.length ? plannedAdd(queue, o, rest, { existsAtBase: codeFilesAtBase() }) : { error: null, add: [], already: [], granted: [], refused: [] };
  return { ...plan, misplaced };
}

/**
 * git for the --add-files base check (OF-1 fix round 3, H1): in the queue's repo (GIT_ROOT), with the caller's GIT_*
 * repo variables removed (a GIT_DIR prefix must not point it at a fake repo; as gates.mjs startState) and with
 * --no-replace-objects (a refs/replace object must not rewrite the base tree). The output trimmed, or null on any error.
 */
function baseGit(args) {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_REPLACE_REF_BASE', 'GIT_NAMESPACE'])
    delete env[k];
  try {
    return execFileSync('git', ['--no-replace-objects', '-c', 'core.quotepath=off', '-C', GIT_ROOT, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    }).trim();
  } catch {
    return null; // error-ignored: null makes every file count as existing (fail closed, baseLookup)
  }
}

/** The NOT ADDED lines and, for guard and config files, the one ready owner command. */
function addFilesRefusalLines(id, plan, OFA) {
  const out = plan.refused.map((r) => `NOT ADDED: ${r.path} (${r.reason})`);
  const forOwner = plan.refused.filter((r) => r.owner).map((r) => r.path);
  if (forOwner.length) out.push(`For the owner (ravenseat question, or the report): ${OFA.ownerAddCommand(id, forOwner, { cli: CLI })}`);
  return out;
}

/** The refusal when nothing could be added: every reason, and the owner command when there is one. */
function addFilesRefusal(id, plan, OFA) {
  const lines = addFilesRefusalLines(id, plan, OFA);
  if (!lines.length) return `Not changed: ${id} already owns ${plan.already.join(', ')}.`;
  return `Not changed: nothing to add.\n${lines.join('\n')}`;
}

/** `ravenseat edit-many` (the usage is at the top of queue.mjs). */
export function cmdEditMany() {
  const file = val('--file');
  if (!file) die('edit-many --file <json>');
  const json = a.includes('--json');
  const now = new Date().toISOString();
  // With --json: the errors as JSON on stdout (the board shows them); the lock is released as in die().
  const errorOut = (s, code = 1) => {
    if (!json) die(`Nothing changed (${s.length} error(s)):\n  ${s.join('\n  ')}`, code);
    console.log(JSON.stringify({ ok: false, error: s }));
    if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
    process.exit(code);
  };
  let input;
  try {
    input = SF.parseJson(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errorOut([`could not read ${file}: ${e.message}`]);
  }
  // `plan` must point to a plan entry that exists (null removes the link).
  const planErrorList = (reg) =>
    (Array.isArray(input) ? input : (input?.tasks ?? []))
      .filter((e) => e && typeof e === 'object' && e.plan != null)
      .map((e) => {
        const fe = P.planLinkError(reg, e.plan);
        return fe ? `${e.id ?? '?'}: ${fe}` : null;
      })
      .filter(Boolean);
  if (a.includes('--dry')) {
    // Preview. Computes everything on a copy and writes nothing; `changed` is the version the board sends
    // back as --expect-changed when the owner confirms.
    const queue = read();
    checkExpect(queue);
    const s = L.editMany(queue, input, { by: byName(), now, dry: true });
    if (s.error.length) errorOut(s.error);
    const pf = planErrorList(readPlans());
    if (pf.length) errorOut(pf);
    if (json)
      console.log(
        JSON.stringify({
          ok: true,
          dry: true,
          changed: queue.changed ?? null,
          changes: s.changes,
          warnings: s.warnings,
        }),
      );
    else {
      const ids = new Set(s.changes.filter((e) => e.id).map((e) => e.id));
      console.log(
        `Dry run (nothing written): ${s.changes.length} field(s) in ${ids.size} task(s)` +
          `${s.projects.length ? ` and ${s.projects.length} project(s)` : ''}; ` +
          `${s.changed.length - ids.size} of ${s.changed.length} task(s) are already like that. The queue's version: ${queue.changed ?? '(none)'}`,
      );
      for (const l of L.diffLines(s.changes)) console.log(`  ${l}`);
      for (const x of s.warnings) console.log(`WARNING: ${x}`);
    }
  } else {
    // All or nothing: editMany validates everything before anything changes, and die()/errorOut release the lock without writing the file.
    const r = editLogged('edit-many', (queue) => {
      const pf = planErrorList(readPlans());
      if (pf.length) errorOut(pf);
      const s = L.editMany(queue, input, { by: byName(), now });
      if (s.error.length) errorOut(s.error);
      // Owner 22.11: edit-many by the owner (--by owner, or the board's --by theBoard) stamps edited_at on each task it
      // really changed (s.changes holds only fields that differ), the same rule as one owner edit in cmdEdit: never
      // from a track worktree and never for any other --by.
      if (OWNER_BY.has(String(byName()).trim()) && !trackBranchHere()) {
        const touched = new Set(s.changes.filter((c) => c.id != null).map((c) => c.id));
        for (const o of queue.tasks) if (touched.has(o.id)) o.edited_at = now;
      }
      // New or changed prefixes: the same warnings as queue.mjs project (one char, overlap).
      const pre = s.projects
        .filter((p) => input?.projects?.[p]?.prefixes)
        .flatMap((pid) => L.prefixWarnings(queue.projects, { pid }));
      return { ...s, warnings: [...s.warnings, ...new Set(pre)] };
    });
    if (json)
      console.log(
        JSON.stringify({
          ok: true,
          changed: r.changed,
          changes: r.changes,
          warnings: r.warnings,
          log: lastEntry?.nr ?? null,
        }),
      );
    else {
      console.log(
        `Changed ${r.changed.length} task(s)${r.projects.length ? ` and ${r.projects.length} project(s) in the register (${r.projects.join(', ')})` : ''}.`,
      );
      for (const x of r.warnings) console.log(`WARNING: ${x}`);
      if (undoHint()) console.log(undoHint());
    }
  }
}

/** `ravenseat undo` (the usage is at the top of queue.mjs). */
export function cmdUndo() {
  // ---- Undo the last change ----
  // Rolls back the last changelog entry that is not undone, when the fields still have the values the entry set.
  const json = a.includes('--json');
  // An apply batch (PERM-APPLY-1, lib/logic/edit.js undoGroup) is one unit: its entry names every no. in it.
  const entryText = (p) =>
    `no. ${p.nrs?.length > 1 ? p.nrs.join(', ') : p.nr} ${p.action} by ${p.by} ${p.at} (${p.changes.length} field(s))`;
  // --nr <n> = undo only when the last undoable entry is no. n (the board's "Undo" after a bulk action;
  // if someone else has written a logged change since, theirs is not undone instead).
  const nrError = (queue) => {
    if (val('--nr') == null) return null;
    const last = L.lastUndoable(queue);
    return last && String(last.nr) === String(val('--nr'))
      ? null
      : `the last change that can be undone is ${last ? `no. ${last.nr} (${last.action} by ${last.by})` : 'none'}, not no. ${val('--nr')}; nothing undone`;
  };
  if (a.includes('--show')) {
    const queue0 = read();
    const nf = nrError(queue0);
    const s = nf ? { error: [nf], entry: L.lastUndoable(queue0) } : L.undoEntry(queue0, { show: true, lockError });
    if (json)
      console.log(JSON.stringify({ ok: !s.error.length, error: s.error, entry: s.entry ?? null }));
    else if (!s.entry) console.log(s.error.join('\n'));
    else {
      console.log(`Last undoable: ${entryText(s.entry)}`);
      for (const l of L.diffLines(s.entry.changes)) console.log(`  ${l}`);
      console.log(
        s.error.length
          ? `Can NOT be undone now:\n  ${s.error.join('\n  ')}`
          : 'Can be undone (ravenseat undo).',
      );
    }
  } else {
    const now = new Date().toISOString();
    const r = edit((queue) => {
      checkExpect(queue);
      const nf = nrError(queue);
      const s = nf ? { error: [nf], entry: null } : L.undoEntry(queue, { by: byName(), now, lockError });
      if (s.error.length) {
        if (json) {
          console.log(JSON.stringify({ ok: false, error: s.error, entry: s.entry ?? null }));
          if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
          process.exit(1);
        }
        die(`Nothing undone${s.entry ? ` (${entryText(s.entry)})` : ''}:\n  ${s.error.join('\n  ')}`);
      }
      return s;
    });
    if (json) console.log(JSON.stringify({ ok: true, entry: r.entry }));
    else {
      console.log(`Undone ${entryText(r.entry)}:`);
      for (const l of L.diffLines(
        r.entry.changes.map((e) => ({ ...e, before: e.after, after: e.before })),
      ))
        console.log(`  ${l}`);
    }
  }
}
