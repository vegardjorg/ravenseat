// =============================================================
// cli/merge/mergeSteps.mjs: the second step of `ravenseat merge`: the plan (lib/logic mergePlan), the merge state that
// records each step as it starts, the command per step, the base gate after the merge (settleBase, the skip rule, the
// owner stop on a changed git surface), the step runner with its checks right after the merge (the tip is in HEAD, and
// exactly that tip), and executeMerge with the migration push guard and the last check before done.
//
// Why a module: the merge flow in steps (SPLIT-1, see cli/merge.mjs). Moved as it was: same output, exit codes and files.
// mergeSteps is cmdMerge from the plan to the end of executeMerge, cut at those seams; it returns null where cmdMerge
// returned (a resume with nothing left), else the flow's result and the state for the after-merge part.
//
// Used by: cli/merge.mjs (cmdMerge).
// Tested in: __tests__/queueMergeResume.test.ts, __tests__/queueFaultInjection.test.ts, __tests__/queueBaseGate.test.ts,
//   __tests__/redteam/rt15-hanging-gate.test.ts, __tests__/redteam/rt07-interrupted.test.ts, __tests__/redteam/mergeTipLock.test.ts,
//   __tests__/redteam/lh7-bounded-children.test.ts (every step's child has a cap; a stop at it is resumable),
//   lib/__tests__/queueOrchestrator.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { a, BASE, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, HERE, L, MAIN_TREE, MIGR, read, require, TK, uncommittedPaths } from '../context.mjs';
import { logTime, namedScratch, reviewerFindingsLines, scratchpadFor, trackReport } from '../tracks.mjs';
import { unnamedFixes } from '../reviewItem.mjs';
import { logEvent } from '../events.mjs';
import { printFreeSlotsLast } from '../freeSlots.mjs';
import {
  BASE_SETUP, BH, flakyRecheck, gateRowsNow, HEALTH_FILE, recordVerdict, redLines, runCheckNow, treeOf, unverifiedLine, writeReport,
} from '../baseHealth.mjs';
import { cleanupWorktree } from '../../cleanup-worktree.mjs';
import { cappedLine, gateChildTimeoutMs, gatesTamperReason, pushTimeoutSec, spawnCapped, STEP_CAP_SEC, trackEvidenceQuery, trackGates } from './evidence.mjs';
import { releaseBeforeFill } from './afterMerge.mjs';
import { containsCommit, interruptedBy, ML } from './lock.mjs';
import { fastForward, gatesNotCompletedAfterMerge, notCompletedWhy } from './mergeChecks.mjs';

const GB = require('./lib/gitSurfaceBaseline.js');
const WI = require('./lib/wiringItems.js');
const RI = require('./lib/reviewItems.js');
const MH = require('./lib/mergeHooks.js');

/**
 * The staging copy of the repo (lib/gateClean.js, the gates.runner clean folder): one worktree with its dependencies
 * linked, checked out detached at a commit. The batch gate and its file runs use it, and so does a solo merge
 * (MERGE-ONCE-1: the merge and its one quick gate run happen there, before the base moves). `what` names the copy in the
 * error texts. at(sha) makes it the first time, then checks out and cleans; remove() takes it away (the doctor sweeps
 * one left behind).
 */
export function stagingCopy({ what = 'batch' } = {}) {
  const GC = require('./lib/gateClean.js');
  const base = path.join(FOLDER, GC.FOLDER);
  const noHooks = path.join(base, '.no-hooks');
  const short = (sha) => String(sha ?? '').slice(0, 12);
  let copy = null;
  const at = (sha) => {
    if (!copy) {
      const made = GC.make({ base, cwd: GIT_ROOT, sha, copy: 'worktree' });
      if (made.name) {
        copy = { name: made.name, folder: made.folder };
        // Review 13.12 P2: Ctrl-C or a kill (a step's child, or the lock's signal handler) ends with process.exit(130),
        // which skips the callers' finally; the 'exit' event still runs, so the copy goes then too.
        process.on('exit', remove);
      }
      if (!made.ok) throw new Error(`the ${what} copy could not be made: ${made.error}`);
      const links = require('./lib/orchestratorHelp.js').trackLinks(CONFIG.sharedLinks);
      const linked = GC.linkShared({ base, name: made.name, folder: made.folder, links, from: [GIT_ROOT, CONFIG.root].filter(Boolean) });
      if (!linked.ok) throw new Error(`the ${what} copy's dependencies could not be linked: ${linked.error}`);
      return copy.folder;
    }
    const r = spawnSync('git', ['-c', `core.hooksPath=${noHooks}`, '-C', copy.folder, 'checkout', '-q', '--force', '--detach', sha], {
      encoding: 'utf8', windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`the ${what} copy could not check out ${short(sha)}: ${(r.stderr ?? '').trim()}`);
    // HF-2 (BM-AUDIT-1 P0-2): a red step can leave untracked files that colour the next bisect step. Clean them; no -x,
    // so ignored paths (node_modules and the other shared-link junctions) are never touched, and the links are excluded
    // by name as well.
    const links = Array.isArray(CONFIG.sharedLinks) ? CONFIG.sharedLinks.filter((p) => typeof p === 'string' && p) : [];
    const keep = [...new Set([...links, 'node_modules'])].flatMap((p) => ['-e', p]);
    const c = spawnSync('git', ['-c', `core.hooksPath=${noHooks}`, '-C', copy.folder, 'clean', '-fdq', ...keep], {
      encoding: 'utf8', windowsHide: true,
    });
    if (c.status !== 0) throw new Error(`the ${what} copy could not be cleaned at ${short(sha)}: ${(c.stderr ?? '').trim()}`);
    return copy.folder;
  };
  function remove() {
    if (!copy) return;
    process.off('exit', remove);
    const r = GC.removeCopy({ base, name: copy.name, gitCwd: GIT_ROOT });
    // removeCopy answers { removed, reason } (lib/gateClean.js); `ok` never came, so a copy left behind was not said.
    if (r && r.removed === false) console.log(`The ${what} copy ${copy.folder} stays (${r.reason ?? 'not removed'}); the doctor sweeps it.`);
    copy = null;
  }
  return { at, remove };
}

/**
 * AUD-B6-4 (verify-B 2.5): the merge commit a merge hook's payload names. pre-gate runs before the merge, so there is
 * none: null, and lib/mergeHooks.js buildHookPayload takes the track tip as `sha` (range base..tip). HEAD there was the
 * base itself, which made the range base..base empty. After the merge, `known()` gives the merge commit.
 */
export function hookMergeCommit(step, known) {
  return step === 'pre-gate' ? null : known();
}

/** The plan, the state and the steps of `ravenseat merge`, after mergeChecks (everything it found is passed in). */
export async function mergeSteps({
  id, resume, allowGuard, lockCtl, o, branch, trackTip, state0, keepReview, restLine, withoutFill, scratch, resumeCommit,
  beforeMerge, wasRed, unverified = null, staged = false, tipGreen = false, deferred = null, resumedGate = null,
}) {
  // JAM-1: set by mergeChecks (the tip run) or by the staged merge's own run (MERGE-ONCE-1): merged unverified.
  let unverifiedNow = unverified;
  // GATE-COUNT-2: one time log row per reuse (reuseReceive or reuseTip), the gate layers that act with no gates.mjs run,
  // so `ravenseat gates --health` counts them (lib/gateHealth.js layerCounts). Written at the gates step only (a staged
  // merge's reuse reaches it too, through mergeOut), so one merge counts once. Measurement only: never changes the merge.
  const logReuse = (layer) => logEvent(require('./lib/timeLogRows.js').gateLayerRow({ layer, source: 'merge', track: id, sha: trackTip }));
  // Before the merge: the branch against base. When resuming: the track against the base before its merge commit.
  const against = resume ? (beforeMerge ?? BASE) : BASE;
  const name = git(['diff', '--name-only', `${against}...${trackTip}`]);
  // The branch's merge base and tip BEFORE the merge. After the merge HEAD = baseBranch and the gates' diff against base is empty;
  // with these gates.mjs can still see the track's own changes.
  const separator = git(['merge-base', against, trackTip]);
  const trackArgs = require('./lib/trackDiff.js').trackArgs({ separator, tip: trackTip });
  // The size in code lines (a stable size unit), measured BEFORE the merge against the wave base (HEAD at start;
  // without it: baseBranch). Three dots: only the branch's own changes.
  const diffLines = TK.diffLinesFromShortstat(
    git(['diff', '--shortstat', `${o.head_start ?? against}...${trackTip}`]),
  );
  const fullPlan = L.mergePlan({
    o,
    files: name == null ? null : name.split(/\r?\n/).filter(Boolean),
    withoutMigrPush: a.includes('--without-migr-push'),
    withoutFill,
    base: BASE,
    migrations: MIGR,
    baseGate: BASE_SETUP.enabled && !BASE_SETUP.sameAsQuick,
    keepReview,
    mergeHooks: {
      preGate: MH.hasHook(CONFIG, 'preGate'),
      postGate: MH.hasHook(CONFIG, 'postGate'),
    },
  });
  // The steps this call runs: all of them, or (resume) the ones after the merge that the state does not list as done.
  // A task already done (set by hand, or the done step ran) never gets `done` again.
  const doneBefore = resume ? [...(state0?.steps_done ?? []), 'pre-gate', 'merge', ...(o.status === 'done' ? ['done'] : [])] : [];
  const plan = resume ? { ...fullPlan, step: ML.remainingSteps(fullPlan.step, doneBefore) } : fullPlan;
  // The merge state (lib/mergeLock.js): written as each step starts and when the flow ends, so an interruption at any
  // point leaves a record of the steps that ran. A completed flow removes it.
  const mstate = {
    task: id,
    branch,
    base: BASE,
    track_tip: trackTip,
    plan: fullPlan.step,
    steps_done: fullPlan.step.filter((s) => doneBefore.includes(s)),
    current: null,
    merge_commit: resumeCommit,
    started: new Date().toISOString(),
    pid: process.pid,
    ...(resume ? { resumed: (state0?.resumed ?? 0) + 1 } : {}),
  };
  const saveState = () => ML.writeState(FOLDER, mstate);
  // Why the quick gates gave no verdict on this merge (the time budget, deferred), or null. In the merge state, so a
  // --resume after the gates step does not call the merge verified either (afterMerge.mjs).
  if (resume && state0?.gate_no_verdict) mstate.gate_no_verdict = state0.gate_no_verdict;
  const setNoVerdict = (why) => {
    mstate.gate_no_verdict = why;
    saveState();
  };
  const { notCleanWhy } = require('./lib/batchMerge.js');
  // Why the quick gates after the merge (or their rerun) are no green proof: they changed tracked files in the main
  // checkout. In the merge state too: every green recorded for the base after it, also by a --resume, is unverified
  // (settleBase), since it ran on those files. A red stays red.
  if (resume && state0?.gate_not_clean) mstate.gate_not_clean = state0.gate_not_clean;
  const markNotClean = (why) => {
    mstate.gate_not_clean = why;
    setNoVerdict('they changed tracked files, or the checkout had uncommitted ones');
  };
  const notCleanText = () => `the quick gates after the merge are no proof: ${mstate.gate_not_clean} See git status in ${GIT_ROOT}`;
  lockCtl.onSignal = (sig) => {
    mstate.interrupted = { step: mstate.current, by: sig, at: new Date().toISOString() };
    saveState();
    console.error(
      `\nINTERRUPTED (${sig}) in the step ${mstate.current ?? '(between steps)'} of ${CLI} merge ${id}. Steps done: ` +
        `${mstate.steps_done.join(', ') || 'none'}. Continue with ${CLI} merge ${id} --resume ` +
        '(it explains first when git still has a merge in progress).',
    );
  };
  if (resume) {
    if (!plan.step.length) {
      ML.clearState(FOLDER, id);
      console.log(`${id}: every step of the merge has run already; nothing to resume.`);
      return null;
    }
    console.log(
      `RESUME ${id}: ${branch} at ${String(trackTip).slice(0, 12)} is in ${BASE}` +
        `${resumeCommit ? ` (merge commit ${String(resumeCommit).slice(0, 12)})` : ''}; ` +
        `steps done: ${mstate.steps_done.join(', ') || 'merge'}.`,
    );
    if (resumeCommit && o.merge_commit !== resumeCommit)
      edit((queue) => {
        const x = queue.tasks.find((y) => y.id === id);
        if (x) x.merge_commit = resumeCommit;
        return null;
      });
  }
  saveState();
  const logFolder = scratch ?? FOLDER;
  fs.mkdirSync(logFolder, { recursive: true });
  const logFile = path.join(logFolder, `merge-${id}.log`);
  const logParts = [];
  const writeLog = (text) => {
    logParts.push(text);
    try {
      fs.writeFileSync(logFile, logParts.join('\n'));
    } catch {
      /* the log is an aid (Windows file lock); the steps go on */
    }
  };
  const queueMjs = path.join(HERE, 'queue.mjs');
  const gatesLog = path.join(logFolder, `merge-${id}-gates`);
  // MERGE-REUSE-1: the track's gate class (GL-6, the list receive ran, raised to D+ on a raise path). Passed to the
  // merge script (its evidence match) and to the gates step, so merge asks for the same commands as receive.
  const gateClass = (() => {
    try {
      const GC = require('./lib/gateClass.js');
      if (!GC.byClassOn(CONFIG.gates)) return null;
      const cls = trackGates(o, { tip: trackTip })?.cls;
      return GC.CLASSES.includes(cls) ? cls : null;
    } catch {
      return null;
    }
  })();
  const remark =`merged with ravenseat merge${plan.migrPush ? ' (migrations pushed)' : ''}`;
  /** The command for one step: [program, arguments, shell?]. The migration command is a shell line from the config. */
  const command = ({ step }) => {
    if (step === 'merge')
      return [
        process.execPath,
        [
          path.join(HERE, 'merge-track.mjs'),
          branch,
          // The tip the checks ran on (G2): merge-track merges this sha, and stops (exit 6) if the branch has moved.
          '--tip',
          trackTip,
          ...(o.head_start ? ['--wave-base', o.head_start] : []),
          ...(allowGuard ? ['--allow-guard'] : []),
          ...(gateClass ? ['--gate-class', gateClass] : []),
          // A partial merge: the rest is continued on the same branch, so the track's worktree stays (resume frees it).
          ...(keepReview ? ['--keep-worktree'] : []),
        ],
      ];
    if (step === 'migr-push') return [String(MIGR.pushCommand), [], true];
    if (step === 'gates')
      return [
        process.execPath,
        [
          path.join(HERE, 'gates.mjs'),
          '--quick',
          ...(gateClass ? ['--class', gateClass] : []),
          // Trusted evidence for the merge commit (lib/gateEvidence.js); the main checkout records it anyway.
          '--evidence',
          ...(/^GATE SCOPE base-delta (\S+) (\S+) /m.exec(mergeOut)?.slice(1, 3).flatMap((v, i) => [i ? '--track-tip' : '--track-base', v]) ?? trackArgs),
          // The task id for the gate row in the time log (gates.mjs): after the merge HEAD is the base branch.
          '--track',
          id,
          '--log',
          gatesLog,
          // Always the base gate's time budget, as receive does: a hanging gate must not hold the merge, also when the
          // base gate is off or has its own commands (red team RT-15, __tests__/redteam/rt15-hanging-gate.test.ts).
          '--timeout-sec',
          String(BASE_SETUP.timeoutSec),
          '--dynamic-budget',
          // EVLOCK-FAIR-1: first in the evidence lock's line (this merge holds the merge lock while it waits).
          '--merge',
        ],
      ];
    if (step === 'done')
      return [
        process.execPath,
        [
          queueMjs,
          'set',
          id,
          'done',
          '--remark',
          remark,
          // The reviewers' FINDINGS lines are entered into the task (`findings`); no line: no --findings.
          ...reviewerFindingsLines(o).flatMap((l) => ['--findings', l]),
        ],
      ];
    // Only a folder named on this merge: this task's saved one would be read as named, for every task fill starts.
    if (step === 'fill') return [process.execPath, [queueMjs, 'fill', ...(namedScratch() ? ['--scratchpad', scratch] : [])]];
    throw new Error(`unknown step ${step}`);
  };
  /**
   * LH-7: the cap of one step's child (ms). The gates: their budget (--timeout-sec above) plus the gate-queue wait cap
   * and a margin; the migration push: migrations.pushTimeoutSec (default 300 s); the rest (merge-track, set done, fill):
   * STEP_CAP_SEC.
   */
  const stepCapMs = (step) =>
    step === 'gates' ? gateChildTimeoutMs(require('./lib/gateBudget.js').capSec(CONFIG, BASE_SETUP.timeoutSec)) : step === 'migr-push' ? pushTimeoutSec(MIGR) * 1000 : STEP_CAP_SEC * 1000;
  // The tests inject the runner (QUEUE_MERGE_RUNNING = a module with default export run({ step, cmd, args }) ->
  // { code, out }), so there is never a real migrationPush, merge or gate run in a test.
  const injected = process.env.QUEUE_MERGE_RUNNING
    ? (await import(pathToFileURL(path.resolve(process.env.QUEUE_MERGE_RUNNING)).href)).default
    : null;
  // The exit code of merge-track.mjs: 4 = the merge guard stopped it before the merge (gets its own message below).
  let mergeCode = null;
  // The merge step's output, for the conflict count in the mergeConflict row ("Conflicts in N files.").
  // notAsChecked: the merge commit holds more than the checked tip (G2); then --resume is not offered.
  let notAsChecked = false;
  let mergeOut = '';
  // ---- The base gate after the merge (lib/baseHealth.js) ----
  // The verdict is recorded for the merge commit as soon as it is known: from the quick gates when they are the base
  // gate (or when they are red: a red quick gate on the new tip is a red base whatever the base gate commands are),
  // otherwise from the `base-gate` step. Before `done` and `fill`, so fill already sees the base fix task.
  // When resuming, the merge is in already: the base verdict goes to the base tip as it is now.
  let mergeCommit = resume && BASE_SETUP.enabled ? git(['rev-parse', '--verify', `refs/heads/${BASE}`]) : null;
  let baseSettled = false;
  const baseLines = [];
  const short = (sha) => String(sha ?? '').slice(0, 12);
  const settleBase = ({ ok, check = null, file = null, skipped = null, stayedInReview = false, unverified: timedOut = false, note = null, line = null }) => {
    if (baseSettled || !mergeCommit) return null;
    if (ok && mstate.gate_not_clean) {
      const run = {
        ok: false, failed: null, exit: 0, timedOut: false, unverified: true, notCompleted: mstate.gate_not_clean, durationSec: null, tail: [mstate.gate_not_clean],
      };
      const text = `BASE UNVERIFIED: ${BASE} at ${short(mergeCommit)}: ${notCleanText()}. Not red: no fix task, merges go on. The next gate run decides.`;
      return settleBase({ ok: false, check: run, unverified: true, stayedInReview, note: `unverified: ${notCleanText()}`, line: text });
    }
    baseSettled = true;
    const v = recordVerdict({ tip: mergeCommit, ok, run: check, file, causeId: id, wasRed, skipped, unverified: timedOut, note });
    // JAM-1: stopped only by the time budget: one line, nothing frozen (recordVerdict keeps a base already red, red, and
    // makes a second stop in a row on the same command red). `line`: the caller's own wording (a deferral).
    if (v.entry.status === 'unverified') {
      baseLines.push(line ?? unverifiedLine(v.entry));
      return v;
    }
    if (!ok) {
      baseLines.push(...redLines({ entry: v.entry, run: check, fix: v.fix, causeId: id, stayedInReview }));
      return v;
    }
    baseLines.push(`BASE GREEN: ${BASE} at ${short(mergeCommit)}${skipped ? ` (not run again: ${skipped})` : ''}.`);
    if (v.openFix) baseLines.push(v.openFix);
    return v;
  };
  // The skip rule: the merge commit has the tree of the track tip, and ravenseat's own gate run (receive) was green on that
  // tip. The rows are the trusted gate evidence (lib/gateEvidence.js), never the time log a track can append to.
  // A { cmd, paths } row needs the track's changed files, read from the merge base before the merge (after it the diff
  // against the base is empty). On a resume it is not known for sure, so a skipped row counts as not run: the check runs.
  const skipNow = () =>
    BH.skipEvidence({
      newTip: mergeCommit, trackTip, treeOf, rows: gateRowsNow(),
      ...trackEvidenceQuery({ rows: BASE_SETUP.rows }, trackTip, { base: resume ? null : separator }),
    });
  /** The base-gate step's result when its green was not recorded as green (settleBase, gate_not_clean), else null. */
  const greenNoProof = (v) => (!v || v.entry.status === 'green' ? null : { code: 0, out: `UNVERIFIED: ${notCleanText()}${v.entry.status === 'red' ? '; the base stays red' : ''}` });
  const skipped = (reason) => greenNoProof(settleBase({ ok: true, skipped: reason })) ?? { code: 0, out: `skipped, recorded green: ${reason}` };
  /**
   * A run after the merge changed what runs at the next git command: the owner's decision, not a base fix task for an
   * agent. No verdict is recorded (the next merge checks the base first) and no blocker opened; the merge state stays,
   * so --resume runs what is left once the owner has settled it.
   */
  const ownerStop = (step, what, reason) => {
    mstate.steps_done = ML.markBefore(plan.step, mstate.steps_done, step);
    mstate.current = null;
    mstate.stopped = { step, message: 'owner stop: git hooks, config or the evidence store changed', at: new Date().toISOString() };
    saveState();
    lockCtl.onSignal = null;
    die(GB.tamperedMessage({ what, reason, ravenseat: CLI, again: `${CLI} merge ${id} --resume` }));
  };
  /** The `base-gate` step: the base gate commands on the merge commit, in the main checkout (or the skip rule). */
  const baseGateStep = () => {
    if (!mergeCommit) return { code: 1, out: 'no merge commit to check' };
    const sk = skipNow();
    if (sk.skip) return skipped(sk.reason);
    const check = runCheckNow({ tip: mergeCommit, folder: logFolder, cause: { task: id, merge_commit: mergeCommit } });
    if (check.run.tampered) ownerStop('base-gate', 'the base check after the merge', check.run.tampered);
    const v = settleBase({ ok: check.run.ok, check: check.run, file: check.file, unverified: check.run.unverified === true });
    const noProof = check.run.ok ? greenNoProof(v) : null;
    if (noProof) return noProof;
    if (check.run.unverified && v?.entry.status === 'unverified')
      return { code: 0, out: `UNVERIFIED: \`${check.run.failed}\` stopped at the time budget with no failed test (${check.run.durationSec} s)` };
    return {
      code: check.run.ok ? 0 : 1,
      out: check.run.ok
        ? `GREEN (${check.run.durationSec} s)`
        : `\`${check.run.failed}\` ${check.run.timedOut ? 'over the time budget' : `exit ${check.run.exit ?? '?'}`}`,
    };
  };
  /**
   * JAM-1: were the quick gates after the merge red only because the time budget stopped them? Read from the run's own
   * gate evidence entry for the new HEAD (written by this step's gates.mjs --evidence, not before it started), whose
   * timed_out_gates name the stopped commands (lib/baseHealth.js timeoutOnly; the log only for a failed test). No entry
   * (an injected runner, or the store could not be written): never unverified.
   */
  const gatesTimeoutOnly = (r, since) => {
    let text = r.out;
    try {
      text = fs.readFileSync(gatesLog, 'utf8');
    } catch {
      /* no log file: the step's output */
    }
    const head = git(['rev-parse', '--verify', 'HEAD']);
    const rows = gateRowsNow();
    const entry = rows.filter((e) => e?.sha === head && e.kind === 'quick' && Date.parse(e.time) >= since - 1000).at(-1) ?? null;
    if (!entry) return { only: false, budgetSec: null, reason: 'no evidence entry', text };
    const t = BH.timeoutOnly({ entry, log: text });
    if (!t.only) return { ...t, text };
    // M1: never twice in a row. The base branch's run before (another sha, the main checkout) stopped on the same
    // command too: this second stop is red, so "unverified" is no lasting way past the gates after a merge.
    const prev = BH.previousEntry(rows, entry, (e) => e.sha !== entry.sha && e.branch === BASE && e.main_tree === true);
    const again = BH.repeatedTimeout({ commands: t.commands, previous: prev });
    if (again) return { only: false, repeated: again, budgetSec: null, reason: 'stopped on the same command before', commands: [], text };
    return { ...t, text };
  };
  /** A red quick gates run on the merge commit as a base verdict: the tail of the gates log (or of the output). */
  const gatesRed = (r) => {
    let text = r.out;
    try {
      text = fs.readFileSync(gatesLog, 'utf8');
    } catch {
      /* no log file (an injected runner): the step's output */
    }
    const check = {
      ok: false,
      failed: null,
      exit: r.code,
      timedOut: /time budget/.test(text),
      durationSec: null,
      tail: require('./lib/doneCheck.js').tailOf(text, BASE_SETUP.tailLines),
    };
    const file = writeReport({ folder: logFolder, tip: mergeCommit, run: check, cause: { task: id, merge_commit: mergeCommit } });
    settleBase({ ok: false, check, file, stayedInReview: true });
  };
  /** Ctrl-C or a kill reached a step's child: the state says where, the lock goes, exit 130 (as a shell does). */
  const stepInterrupted = (sig) => {
    lockCtl.onSignal?.(sig);
    lockCtl.release();
    process.exit(130);
  };
  // ---- MERGE-ONCE-1: the merge and its one quick gate run in a staging copy, the base moves only after green ----
  // What the staged merge's gate did: null (no staged merge), { kind: 'reused' } (merge-track's reuse line stands),
  // { kind: 'green', sha } or { kind: 'unverified', sha, budgetSec } (JAM-1). The gates step reads it.
  // FIXUSER-6 (FR-115): a resume that landed the tested merge commit after a failed fast-forward (mergeChecks
  // retryStagedFastForward) brings that green run, so the gates step does not run it again.
  let stagedGate = resumedGate;
  /** One child of the staged merge (merge-track.mjs or gates.mjs) in the staging copy; injected in tests. */
  const runIn = (step, cmd, args, cwd, capMs) => {
    if (injected) {
      const r = injected({ step, cmd, args, cwd });
      if (r && interruptedBy({ signal: r.signal ?? null, status: r.code })) stepInterrupted(interruptedBy({ signal: r.signal ?? null, status: r.code }));
      return { code: r?.code ?? 1, out: r?.out ?? '', timedOut: r?.timedOut === true };
    }
    const s = spawnCapped(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }, capMs);
    if (!s.timedOut && interruptedBy(s)) stepInterrupted(interruptedBy(s));
    return {
      code: s.timedOut ? 1 : s.status ?? 1,
      out: `${s.stdout ?? ''}${s.stderr ?? ''}${s.error ? `\n${s.error.message}` : ''}${s.timedOut ? `\n${cappedLine(`the step ${step}`, capMs)}` : ''}`,
      timedOut: s.timedOut === true,
    };
  };
  /**
   * The verdict of the one quick gate run on the merged tree: green, red, unverified (JAM-1: stopped only by the time
   * budget, with no failed test, and not on the same command as the run before), notrun (NOT COMPLETED, exit 3, the
   * child cap, or `notClean`: it was green or stopped at the budget, but changed tracked files; neither green nor red)
   * or tampered (the evidence store or the git surface changed during the run). A red run that changed files is red.
   */
  const stagedVerdict = (g, since, merged) => {
    if (g.timedOut) return { kind: 'notrun', why: 'the run reached its cap' };
    // This run's own trusted entry for the merge commit (as receiveGates reads it, evidence.mjs): written by THIS run,
    // with a second of slack for the clock's resolution.
    const ownEntry = () => gateRowsNow().filter((e) => e?.sha === merged && e.kind === 'quick' && Date.parse(e.time) >= since - 1000).at(-1) ?? null;
    const unclean = notCleanWhy(g.out, ownEntry());
    if (g.code === 0) {
      // MERGE-ONCE-1 r2 (M1): exit 0 alone is not green. gates.mjs exits 0 with "NOT recorded" when the store could not
      // be written; the base moves only on a green run that left its evidence for exactly this merge commit.
      if (ownEntry()?.ok === true) return unclean ? { kind: 'notrun', notClean: true, why: unclean } : { kind: 'green' };
      const tamperedGreen = gatesTamperReason({ id, since });
      if (tamperedGreen) return { kind: 'tampered', reason: tamperedGreen };
      return {
        kind: 'notrun',
        why: `the run exited green but left no evidence for ${short(merged)} (could the evidence store not be written?)`,
      };
    }
    const tampered = gatesTamperReason({ id, since });
    if (tampered) return { kind: 'tampered', reason: tampered };
    let text = g.out;
    try {
      text = `${fs.readFileSync(gatesLog, 'utf8')}\n${g.out}`;
    } catch {
      /* no log file: the step's output */
    }
    const notRun = notCompletedWhy(g.code, text);
    if (notRun) return { kind: 'notrun', why: notRun };
    const rows = gateRowsNow();
    const entry = ownEntry();
    const t = entry ? BH.timeoutOnly({ entry, log: text }) : null;
    if (t?.only) {
      // M1: never twice in a row on the same command (the track's or the base's run before this one).
      const prev = BH.previousEntry(rows, entry, (e) => e.sha !== entry.sha && (e.track === id || e.branch === BASE));
      // P1-3 (review 13.12): the stopped commands go on to base-health (timed_out_gates), so JAM-1 M1 can compare the next stop.
      if (!BH.repeatedTimeout({ commands: t.commands, previous: prev }))
        return unclean ? { kind: 'notrun', notClean: true, why: unclean } : { kind: 'unverified', budgetSec: t.budgetSec ?? BASE_SETUP.timeoutSec, commands: t.commands };
    }
    return { kind: 'red', text };
  };
  /**
   * In the copy: merge-track.mjs (--into the base, the track worktree kept until the base has moved), then the quick
   * gates once on the merge commit unless merge-track's reuse line stands (REUSED RECEIVE or TIP EVIDENCE: MRG-R1 and
   * MERGE-REUSE-1, nothing runs), then the fast-forward of the base to exactly that commit. Never past a red run.
   */
  const stagedIn = (folder, before, untouched) => {
    const [cmd, args] = command({ step: 'merge' });
    const margs = [...args, '--into', BASE, ...(args.includes('--keep-worktree') ? [] : ['--keep-worktree'])];
    const m = runIn('staged-merge', cmd, margs, folder, STEP_CAP_SEC * 1000);
    writeLog(`===== merge in the staging copy ${folder}: ${cmd} ${margs.join(' ')} (exit ${m.code}) =====\n${m.out}`);
    if (m.code !== 0 || m.timedOut)
      return { kind: 'fail', r: { code: m.code || 1, timedOut: m.timedOut, out: `${m.out}\nNOT MERGED: the merge ran in a staging copy, so ${untouched}.` } };
    const merged = git(['-C', folder, 'rev-parse', '--verify', 'HEAD']);
    // H2 (review 17.12 21:38): a squash commit (merge.strategy squash) has no second parent; its Queue-Tip names the tip.
    const inCopy = (a) => git(['-C', folder, ...a]);
    if (!merged || merged === before || !require('./lib/batchMerge.js').mergeOfTip(inCopy, merged, trackTip))
      return {
        kind: 'fail',
        r: { code: 1, out: `${m.out}\nNOT MERGED: the merge commit in the staging copy (${short(merged)}) does not have ${short(trackTip)} as its second parent and is no squash of it; ${untouched}.` },
      };
    // Review 13.12 P2: uncommitted changes in the main tree on a file the fast-forward changes would make it fail after
    // the gate (minutes to hours): said now, before the gate, as merge --batch does.
    // LOG-11: the one match merge --batch uses too (lib/mergeUserWork.js conflictingLocalPaths). git status names a wholly
    // untracked folder once, as "lib/": an incoming file under it is in the way only when it is really there.
    const ffFiles = (git(['diff', '--name-only', before, merged]) ?? '').split(/\r?\n/).filter(Boolean);
    const inWay = require('./lib/mergeUserWork.js')
      .conflictingLocalPaths({ dirty: uncommittedPaths() ?? [], incoming: ffFiles, exists: (p) => fs.existsSync(path.join(GIT_ROOT, p)) })
      .map((x) => x.path);
    if (inWay.length)
      return {
        kind: 'fail',
        r: {
          code: 1,
          out:
            `${m.out}\nNOT MERGED: the main tree has uncommitted changes in ${inWay.slice(0, 5).join(', ')}` +
            `${inWay.length > 5 ? ` and ${inWay.length - 5} more` : ''}, which the merge changes: the fast-forward would fail ` +
            `after the gate. Commit or move them first; ${untouched}.`,
        },
      };
    const reuse = /^REUSED (?:RECEIVE|TIP) EVIDENCE (\S+) \| /m.exec(m.out);
    let gate = { kind: 'reused' };
    let out = m.out;
    if (!(reuse && reuse[1] === trackTip)) {
      // The scope: with a green run on the tip only what the base added since the tip is new (base-delta); without one,
      // the track's changes and the base's together (from their merge base).
      const delta = /^GATE SCOPE base-delta /m.test(m.out) && tipGreen;
      const trackBase = delta ? trackTip : (git(['merge-base', before, trackTip]) ?? before);
      const gargs = [
        path.join(HERE, 'gates.mjs'), '--quick', ...(gateClass ? ['--class', gateClass] : []), '--evidence', '--cwd', folder,
        '--track-base', trackBase, '--track-tip', merged, '--track', id, '--log', gatesLog,
        '--timeout-sec', String(BASE_SETUP.timeoutSec), '--dynamic-budget',
        '--merge', // EVLOCK-FAIR-1: first in the evidence lock's line
      ];
      const since = Date.now();
      console.log(`GATES (merged tree) for ${id}: ${short(merged)} = ${short(before)} + ${short(trackTip)}, in a staging copy; ${BASE} moves only after green.`);
      const g = runIn('staged-gates', process.execPath, gargs, folder, stepCapMs('gates'));
      writeLog(`===== gates on the merged tree ${short(merged)} (exit ${g.code}) =====\n${g.out}`);
      gate = { ...stagedVerdict(g, since, merged), sha: merged };
      out = `${out}\nquick gates on the merged tree ${short(merged)}: ${gate.kind}`;
      if (!['green', 'unverified'].includes(gate.kind)) return { kind: gate.kind, gate, merged };
    }
    const now = git(['rev-parse', '--verify', `refs/heads/${BASE}`]);
    if (now !== before)
      return {
        kind: 'fail',
        r: { code: 1, out: `${out}\nNOT MERGED: ${BASE} moved during the merge (${short(before)} -> ${short(now)}); the tested merge commit is not on it. Run ${CLI} merge ${id} again.` },
      };
    // MERGE-ONCE-1 r2 (L2): the fast-forward in the main checkout has a time limit, so a hung git (a hook, a lock) never
    // holds the merge lock without end. A stopped one is a failed fast-forward, and the line says where the base is now.
    // FIXUSER-6 (FR-115): a lock or busy index is tried again (fastForward); when it still fails after a green run, the
    // run's evidence for this merge commit stays, and merge --resume lands it without a second gate run.
    const ff = fastForward(merged);
    if (!ff.ok) {
      const now2 = git(['rev-parse', '--verify', `refs/heads/${BASE}`]);
      const where = now2 === before ? untouched : `${BASE} is at ${short(now2)} now: check it before the next merge`;
      const next =
        now2 === before && gate.kind === 'green'
          ? ` Next: settle what is in the way, then ${CLI} merge ${id} --resume retries the fast-forward to the tested merge commit (no new gate run).`
          : ` Next: settle what is in the way, then ${CLI} merge ${id}.`;
      return {
        kind: 'fail',
        r: { code: 1, out: `${out}\nNOT MERGED: the fast-forward of ${BASE} to ${short(merged)} failed: ${ff.why}. ${where}.${next}` },
      };
    }
    return { kind: 'landed', gate, merged, out };
  };
  /**
   * The merge step with the staged gate (MERGE-ONCE-1). The merge lock is held throughout, as for every merge step; the
   * one gate run replaces the tip run before the merge and the run after it. A red run, a run that did not complete and
   * a tampered one stop here with the base untouched (nothing landed, the merge state cleared); every other stop is the
   * merge step's, with the base untouched too.
   */
  const stagedMerge = () => {
    const before = git(['rev-parse', '--verify', `refs/heads/${BASE}`]);
    if (!before) return { code: 1, out: `NOT MERGED: ${BASE} has no commit.` };
    const untouched = `${BASE} is untouched at ${short(before)}`;
    // The user's own work in the main checkout: merge-track runs in the clean staging copy and never sees it there, so
    // the same check as a merge in the main checkout, before the copy is made or anything is touched (lib/mergeUserWork.js;
    // red team flow 3 and RT-01: staged changes, or uncommitted work in a file the branch changes, stop with the old texts).
    const own = require('./lib/mergeUserWork.js').checkUserWork({ cwd: GIT_ROOT, tip: trackTip, branch });
    for (const f of own.cleaned) console.log(`  cleaned stale index for ${f} (equal to HEAD)`);
    if (own.stop) {
      writeLog(`===== merge: stopped before the staging copy (the user's own work in the main checkout) =====\n${own.stop}`);
      return { code: 1, out: own.stop };
    }
    const copy = stagingCopy({ what: 'merge' });
    let v;
    try {
      v = stagedIn(copy.at(before), before, untouched);
    } catch (e) {
      v = { kind: 'fail', r: { code: 1, out: `NOT MERGED: ${e?.message ?? e}. ${untouched}.` } };
    } finally {
      copy.remove();
    }
    if (v.kind === 'fail') return v.r;
    const stopHere = (message, code) => {
      ML.clearState(FOLDER, id);
      lockCtl.onSignal = null;
      die(message, code);
    };
    if (v.kind === 'tampered')
      stopHere(GB.tamperedMessage({ what: 'the quick gates on the merged tree', reason: v.gate.reason, ravenseat: CLI, again: `${CLI} merge ${id}` }), 1);
    if (v.kind === 'notrun' && v.gate.notClean)
      stopHere(
        `GATE NOT CLEAN: ${id} is not merged. Its quick gates on the merged tree were not red, but the run is no proof: ${v.gate.why} ` +
          `Nothing landed: ${untouched}. Let the gate command only check, or commit what it writes on ${branch} and run ` +
          `${CLI} receive ${id}, then ${CLI} merge ${id}. Log: ${gatesLog}`,
        3,
      );
    if (v.kind === 'notrun')
      stopHere(
        `GATE NOT RUN: ${id} is not merged. Its quick gates on the merged tree never completed: ${v.gate.why}. That is ` +
          `neither green nor red, so no fix round and nothing landed: ${untouched}. Run ${CLI} merge ${id} again when the gate slot is free.`,
        3,
      );
    if (v.kind === 'red') {
      const tail = require('./lib/doneCheck.js').tailOf(v.gate.text ?? '', BASE_SETUP.tailLines);
      edit((queue) => {
        const t = queue.tasks.find((x) => x.id === id);
        if (!t) return null;
        t.gate_check = {
          ok: false, kind: 'quick', tip: trackTip, merged_tree: v.merged, base: before, step: 'merge', ran: true,
          at: new Date().toISOString(), file: gatesLog, tail,
        };
        L.openBlock(t, 'gate-red', { note: `quick gates red on the merged tree ${short(v.merged)} (${short(trackTip)} onto ${BASE} at ${short(before)})` });
        return null;
      });
      logTime(id, 'merge-gate-red', `tip ${short(trackTip)}, merged tree ${short(v.merged)}, base ${short(before)}`);
      stopHere(
        `STOP: ${id} is not merged. The quick gates were red on the merged tree (${short(trackTip)} merged onto ${BASE} at ` +
          `${short(before)}, tested in a staging copy): ${untouched}. Fix it in a fix round: ${CLI} resume ${id} --reason fix ` +
          `(the base's changes since the track started may be the cause: the fix round merges ${BASE} in first). Log: ${gatesLog}`,
        1,
      );
    }
    stagedGate = v.gate;
    if (v.gate.kind === 'unverified') unverifiedNow = { budgetSec: v.gate.budgetSec };
    let wt = 'Worktree: kept (--keep-worktree).';
    if (!keepReview)
      try {
        const c = cleanupWorktree(branch, { against: BASE, main: GIT_ROOT });
        wt = `Worktree: ${c.status}: ${c.message}`;
      } catch (e) {
        wt = `Worktree: the cleanup failed, the merge stands: ${e?.message ?? e}`;
      }
    return {
      code: 0,
      out:
        `${v.out}\nMerged and committed: ${git(['log', '--oneline', '--no-decorate', '-1', v.merged]) ?? short(v.merged)} ` +
        `(merged${v.gate.kind === 'reused' ? '' : ' and tested'} in a staging copy; ${BASE} fast-forwarded from ${short(before)})\n${wt}`,
    };
  };
  const run = (x) => {
    // The steps before this one have succeeded (executeMerge stops at the first error): recorded before it starts.
    mstate.steps_done = ML.markBefore(plan.step, mstate.steps_done, x.step);
    mstate.current = x.step;
    if (x.step === 'gates') for (const k of ['gate_no_verdict', 'gate_not_clean']) delete mstate[k];
    saveState();
    // MERGE-LOCK-SHORT-1: nothing from fill on writes to the base, so other merges need not wait for it (afterMerge.mjs).
    if (x.step === 'fill') releaseBeforeFill({ lockCtl, mstate, saveState });
    if (x.step === 'base-gate') {
      const r = baseGateStep();
      writeLog(`===== base-gate (exit ${r.code}) =====\n${r.out}`);
      return r;
    }
    if (x.step === 'pre-gate' || x.step === 'post-gate') {
      const hookStep = MH.STEP_TO_HOOK[x.step];
      // A hold the owner has answered lets this step pass on the next run (never ask the same hook again in a loop).
      const holdId = MH.holdQuestionId(id, hookStep);
      if ((read().resolved ?? []).includes(holdId)) {
        const out = `skipped: the owner resolved ${holdId}`;
        logEvent(MH.mergeHookRow({ step: hookStep, task: id, tip: trackTip, outcome: 'resolved', code: 0, note: null }));
        writeLog(`===== ${x.step} (${out}) =====`);
        return { code: 0, out, stdout: out };
      }
      const payload = MH.buildHookPayload({
        step: hookStep,
        task: o,
        branch,
        baseBranch: BASE,
        trackTip,
        mergeCommit: hookMergeCommit(x.step, () => mstate.merge_commit ?? mergeCommit ?? git(['rev-parse', '-q', '--verify', 'HEAD'])),
        changedFiles: name == null ? [] : name.split(/\r?\n/).filter(Boolean),
        gateOk: x.step === 'post-gate' ? true : null,
        root: GIT_ROOT,
      });
      const r = injected
        ? injected({ ...x, cmd: hookStep, args: [], payload })
        : MH.runMergeHook(hookStep, payload, CONFIG, { root: GIT_ROOT });
      if (r && interruptedBy({ signal: r.signal ?? null, status: r.code }))
        stepInterrupted(interruptedBy({ signal: r.signal ?? null, status: r.code }));
      const outcome = r.outcome ?? (r.code === 0 ? 'pass' : r.code === 2 ? 'hold' : 'fail');
      logEvent(MH.mergeHookRow({ step: hookStep, task: id, tip: payload.sha, outcome, code: r.code ?? 1, note: outcome === 'hold' ? MH.holdQuestionText(r.stdout ?? r.out, { step: hookStep, taskId: id }) : null }));
      writeLog(`===== ${x.step} (${outcome}, exit ${r.code}) =====\n${r.out ?? ''}`);
      return { code: r.code ?? 1, out: r.out ?? '', stdout: r.stdout ?? r.out ?? '' };
    }
    // DEFER-MERGE-1: receive deferred the quick gate on this tip (mergeChecks mergeDeferred): not run here either. No
    // green for the base: base-health says unverified on the merge commit (base gate = quick gate), so push-check never
    // counts it green and the next base check or the pre-push gate runs it.
    if (x.step === 'gates' && deferred) {
      setNoVerdict(`they were deferred at receive (${deferred.reason ?? 'deferred'})`);
      const what = `the quick gate was deferred at receive (${deferred.reason ?? 'deferred'}) to the batch/pre-push gate; push-check / CI proof covers it`;
      writeLog(`===== gates: unverified, ${what} =====`);
      if (BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit) {
        // Review 13.12 P2: a deferral is no run, so no time-budget stop either: recorded as not completed (no timed_out),
        // which kept the next merge off the staged gate (mergeChecks timeOutFlow) and could count as a JAM-1 stop.
        const check = { ok: false, failed: null, exit: null, timedOut: false, unverified: true, notCompleted: true, durationSec: null, tail: [] };
        const line =
          `BASE UNVERIFIED: ${BASE} at ${short(mergeCommit)}: the quick gate was deferred at receive (${deferred.reason ?? 'deferred'}), ` +
          'so no gate verdict. Not red: no fix task, merges go on. The batch/pre-push gate or CI decides.';
        settleBase({ ok: false, check, unverified: true, stayedInReview: true, note: `unverified: ${what}`, line });
      }
      if (!BASE_SETUP.enabled || !mergeCommit || BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) !== 'red') return { code: 0, out: `unverified: ${what}` };
      return { code: 1, out: `unverified: ${what}; the base stays red` };
    }
    // MERGE-ONCE-1: the quick gates ran once on this merge commit, in the staging copy, before the base moved.
    if (x.step === 'gates' && stagedGate && stagedGate.kind !== 'reused') {
      const why = `the quick gates ran once on this merge commit ${short(stagedGate.sha)} in a staging copy before ${BASE} moved`;
      if (stagedGate.kind === 'green') {
        const r = BASE_SETUP.enabled && BASE_SETUP.sameAsQuick ? skipped(why) : { code: 0, out: `skipped: ${why}` };
        writeLog(`===== gates (${why}) =====\n${r.out}`);
        return r;
      }
      setNoVerdict(`they stopped at the time budget (${stagedGate.budgetSec} s)`);
      const what = `${why}, and stopped at the time budget (${stagedGate.budgetSec} s) with no failed test`;
      writeLog(`===== gates: unverified, ${what} =====`);
      if (BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit) {
        const stopped = Array.isArray(stagedGate.commands) ? stagedGate.commands : [];
        const check = {
          ok: false, failed: stopped.join(' ; ') || null, timedOutGates: stopped, exit: 1, timedOut: true, unverified: true, durationSec: null, tail: [],
        };
        settleBase({ ok: false, check, unverified: true, stayedInReview: true });
      }
      if (!BASE_SETUP.enabled || !mergeCommit || BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) !== 'red') return { code: 0, out: `unverified: ${what}` };
      return { code: 1, out: `unverified: ${what}; the base stays red` };
    }
    if (x.step === 'gates' && BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit) {
      const sk = skipNow();
      if (sk.skip) {
        const r = skipped(sk.reason);
        writeLog(`===== gates (skipped by the base gate's skip rule) =====\n${r.out}`);
        return r;
      }
    }
    // MRG-R1: the merge script says when receive's green quick gate run on this tip can stand for the merge commit.
    if (x.step === 'gates') {
      const reuse = /^REUSED RECEIVE EVIDENCE (\S+) \| (.*)$/m.exec(mergeOut);
      if (reuse && reuse[1] === trackTip) {
        const why = `reused receive evidence ${short(reuse[1])}: ${reuse[2]}`;
        logReuse('reuseReceive');
        const r = BASE_SETUP.enabled && BASE_SETUP.sameAsQuick ? skipped(why) : { code: 0, out: `skipped: ${why}` };
        writeLog(`===== gates (${why}) =====\n${r.out}`);
        return r;
      }
      // MERGE-REUSE-1: a clean merge with no overlap reuses the tip's green run. The merge commit's own tree was not
      // tested, so no green is recorded for the base gate; the full gate before push covers it.
      // AUD-B6-4 (verify-B 2.7): recorded as unverified and not completed, as DEFER-MERGE-1 does above, so the base is
      // never left unknown (which made the next merge run a synchronous base check first) and never counted green.
      const tipReuse = /^REUSED TIP EVIDENCE (\S+) \| (.*)$/m.exec(mergeOut);
      if (tipReuse && tipReuse[1] === trackTip) {
        const why = `reused the tip's green gate ${short(tipReuse[1])}: ${tipReuse[2]}`;
        logReuse('reuseTip');
        writeLog(`===== gates (${why}) =====`);
        if (BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit) {
          const check = { ok: false, failed: null, exit: null, timedOut: false, unverified: true, notCompleted: true, durationSec: null, tail: [] };
          const line =
            `BASE UNVERIFIED: ${BASE} at ${short(mergeCommit)}: the merge reused the tip's green gate (${short(tipReuse[1])}), ` +
            'so the merge commit itself has no gate verdict. Not red: no fix task, merges go on. The batch/pre-push gate or CI decides.';
          // The step result stays as it was (no new stop): a base already red stays red in its record either way.
          settleBase({ ok: false, check, unverified: true, stayedInReview: true, note: `unverified: ${why}`, line });
        }
        return { code: 0, out: `skipped: ${why}` };
      }
    }
    const stepStarted = Date.now();
    let r;
    if (x.step === 'merge' && staged) r = stagedMerge();
    else r = runStep(x);
    // A step stopped at its cap: the flow stops here, with the merge state kept for --resume (afterMerge.mjs). No base
    // verdict and no red gate from it: nothing was decided (the next merge checks the base first).
    if (r.timedOut) {
      console.log(cappedLine(`the step ${x.step}`, stepCapMs(x.step)));
      return { code: 1, out: r.out };
    }
    return afterStep(x, r, stepStarted);
  };
  /** One step's child as before MERGE-ONCE-1 (injected in tests): { code, out, timedOut }. */
  const runStep = (x) => {
    const [cmd, args, shell = false] = command(x);
    let r;
    if (injected) {
      r = injected({ ...x, cmd, args });
      // A test runner can answer as an interrupted child would ({ signal: 'SIGINT' }).
      if (r && interruptedBy({ signal: r.signal ?? null, status: r.code })) stepInterrupted(interruptedBy({ signal: r.signal ?? null, status: r.code }));
    } else {
      // LH-7: every step has an end (cli/merge/evidence.mjs Bounded children). The shell line (the migration push) runs
      // through lib/treeRun.js runBounded, which ends its whole tree at the cap: a timeout of the shell alone left the
      // real command running on Windows.
      const capMs = stepCapMs(x.step);
      const s = shell
        ? require('./lib/treeRun.js').runBounded(cmd, { cwd: GIT_ROOT, timeoutMs: capMs })
        : spawnCapped(cmd, args, { cwd: GIT_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }, capMs);
      if (!s.timedOut && interruptedBy(s)) stepInterrupted(interruptedBy(s));
      r = {
        code: s.timedOut ? 1 : s.status ?? 1,
        out: `${s.stdout ?? ''}${s.stderr ?? ''}${s.error ? `\n${s.error.message}` : ''}${s.timedOut ? `\n${cappedLine(`the step ${x.step}`, capMs)}` : ''}`,
        timedOut: s.timedOut === true,
      };
    }
    writeLog(`===== ${x.step}: ${cmd} ${args.join(' ')} (exit ${r.code}) =====\n${r.out}`);
    return r;
  };
  /** What follows a step's child: the checks right after the merge, the gates' verdicts. Returns the step result. */
  const afterStep = (x, r0, stepStarted) => {
    let r = r0;
    if (x.step === 'merge') {
      if (r.code === 0) {
        // The invariant right after the merge (M6): HEAD holds the track's tip. A merge step that says "merged" while
        // the tip is not in HEAD (it committed another, unfinished merge, or nothing) is a stop, never a done task.
        const head = git(['rev-parse', '--verify', 'HEAD']);
        // And exactly that tip (G2): the merge commit's second parent is the checked commit. A merge of a branch that
        // moved after the checks also contains the tip, with commits that had no receive and no review on top.
        const second = git(['rev-parse', '-q', '--verify', `${head}^2`]);
        // Asked once: both are commit shas here, so the answer cannot change between the two branches below.
        const tipInHead = containsCommit(trackTip, head);
        if (tipInHead && second !== trackTip && !(second == null && require('./lib/batchMerge.js').squashCommitTip(git, head) === trackTip)) {
          notAsChecked = true;
          r = {
            code: 1,
            out:
              `${r.out}\nNOT MERGED AS CHECKED: the merge commit ${short(head)} on ${BASE} has ` +
              `${second ? short(second) : 'no second parent'} as its second parent, not ${short(trackTip)}, the tip of ` +
              `${branch} that the checks ran on. Commits that had no receive and no review may be in ${BASE} now. Check ` +
              `git log -3 ${BASE}, undo the merge (git revert -m 1 ${short(head)}, or git reset --keep HEAD~1 when nothing ` +
              `came after it and it is not pushed), then ${CLI} receive ${id} and merge again. ${id} is not marked done.`,
          };
        } else if (!tipInHead) {
          r = {
            code: 1,
            out:
              `${r.out}\nNOT MERGED: the merge step exited 0, but ${BASE} at ${short(head)} does not contain ${branch} at ` +
              `${short(trackTip)} (git merge-base --is-ancestor). It may have committed an earlier, unfinished merge. ` +
              `Check git log -3 ${BASE}; nothing after the merge was done.`,
          };
        } else {
          mstate.merge_commit = head;
          saveState();
          // The merge commit on the task (merge_commit): doctor and later checks can see that it is still in base.
          edit((queue) => {
            const t = queue.tasks.find((y) => y.id === id);
            if (t) t.merge_commit = head;
            return null;
          });
          if (BASE_SETUP.enabled) mergeCommit = head;
          // JAM-1: the quick gates before the merge stopped only at the time budget (mergeChecks mergeGateRun): merged
          // unverified, said once and logged as a time log row. No owner ask.
          if (unverifiedNow) {
            console.log(
              `UNVERIFIED: ${id} merged at ${short(head)}; the quick gate stopped at the time budget ` +
                `(${unverifiedNow.budgetSec} s) with no failed test. The next full run or CI decides.`,
            );
            logTime(id, 'merged-unverified', `tip ${short(trackTip)}, merge ${short(head)}, budget ${unverifiedNow.budgetSec} s`);
          }
        }
      }
      mergeCode = r.code;
      mergeOut = r.out;
      // Said now and not at the end: a later step can stop the merge, and the warning is about what is already in.
      if (r.code === 0) for (const note of require('./lib/mergeGuard.js').ownerNotes(r.out)) console.log(note);
    }
    if (x.step === 'gates') {
      const head = git(['rev-parse', '--verify', 'HEAD']);
      const own = gateRowsNow().filter((e) => {
        const at = Date.parse(e?.time);
        // A row with an unreadable time counts as this run's, so its clean false is heard.
        return e?.sha === head && e.kind === 'quick' && (!Number.isFinite(at) || at >= stepStarted - 1000);
      }).at(-1);
      const unclean = notCleanWhy(r.out, own);
      if (unclean) markNotClean(unclean);
    }
    if (x.step === 'gates' && r.code !== 0) {
      const tampered = gatesTamperReason({ id, since: stepStarted });
      if (tampered) ownerStop('gates', 'the quick gates after the merge', tampered);
      {
        const notRun = gatesNotCompletedAfterMerge({ r, gatesLog, mergeCommit, settleBase, writeLog });
        if (notRun) {
          setNoVerdict('they did not complete');
          return notRun;
        }
      }
      // JAM-1: stopped only by the time budget, with no failed test: unverified, not red. No flaky rerun (it would only
      // stop again), no base fix task, and the merge flow goes on to done and fill. The base gate on (sameAsQuick): the
      // verdict for the merge commit is unverified; with its own commands the base-gate step decides.
      const t = gatesTimeoutOnly(r, stepStarted);
      if (t.only) {
        const budget = t.budgetSec ?? BASE_SETUP.timeoutSec;
        setNoVerdict(`they stopped at the time budget (${budget} s)`);
        const what = `the quick gates after the merge stopped at the time budget (${budget} s) with no failed test (${t.reason})`;
        writeLog(`===== gates: unverified, ${what} =====`);
        if (BASE_SETUP.enabled && BASE_SETUP.sameAsQuick && mergeCommit) {
          const check = {
            ok: false, failed: t.commands.join(' ; ') || null, timedOutGates: t.commands, exit: r.code, timedOut: true, unverified: true, durationSec: null,
            tail: require('./lib/doneCheck.js').tailOf(t.text, BASE_SETUP.tailLines),
          };
          const file = writeReport({ folder: logFolder, tip: mergeCommit, run: check, cause: { task: id, merge_commit: mergeCommit } });
          settleBase({ ok: false, check, file, unverified: true, stayedInReview: true });
        } else console.log(`UNVERIFIED: ${what}. The next full run or CI decides.`);
        // A base already red that this merge does not fix stays red (recordVerdict): then the flow stops as before.
        if (!BASE_SETUP.enabled || !mergeCommit || BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) !== 'red')
          return { code: 0, out: `${r.out}\nunverified: ${what}` };
        return r;
      }
      // M1: the second stop in a row on the same command is red as any red, without the flaky rerun (a time-out is
      // never rerun: it would only stop again).
      if (t.repeated) {
        const line =
          `The quick gates after the merge stopped at the time budget on \`${t.repeated}\` twice in a row (the run on ` +
          `${BASE} before this merge stopped on it too): red, not unverified.`;
        console.log(line);
        writeLog(`===== gates: ${line} =====`);
        if (BASE_SETUP.enabled && mergeCommit) gatesRed(r);
        return r;
      }
    }
    if (x.step === 'gates' && BASE_SETUP.enabled && mergeCommit) {
      // The flaky check (lib/baseHealth.js): the failed quick gates once more on the same sha before the base freezes.
      // Never after a red run that changed tracked files: the rerun would test those files (a fixer that writes and exits
      // 1 is green the second time), so its red stands.
      const tracked = () => git(['status', '--porcelain', '--untracked-files=no']);
      const before = tracked();
      const flaky = r.code !== 0 && !notCleanWhy(r.out) ? flakyRecheck({ tip: mergeCommit, causeId: id }) : null;
      if (flaky?.tampered) ownerStop('gates', 'the rerun of the quick gates after the merge', flaky.tampered);
      if (flaky) {
        const after = tracked();
        if (after == null || after !== before) markNotClean('NOT CLEAN: tracked files changed while the red quick gates ran once more.');
        const list = flaky.run.flaky.join(' ; ');
        r = { code: 0, out: `${r.out}\nflaky: green on a rerun of ${list}` };
        writeLog(`===== gates: flaky, green on a rerun of ${list} =====`);
        if (BASE_SETUP.sameAsQuick) settleBase({ ok: true, check: flaky.run });
      } else if (r.code !== 0) gatesRed(r);
      else if (BASE_SETUP.sameAsQuick) settleBase({ ok: true });
    }
    if (x.step === 'gates' && r.code === 0 && mstate.gate_not_clean) {
      // The merge is in, so it goes on; settleBase recorded the base unverified, or the base-gate step still decides:
      // its red is red, its green is unverified.
      const what = notCleanText();
      writeLog(`===== gates: unverified, ${what} =====`);
      if (!baseSettled) console.log(`UNVERIFIED: ${what}.`);
      const red = BASE_SETUP.enabled && mergeCommit && BH.verdict(BH.readState(HEALTH_FILE), mergeCommit) === 'red';
      return { code: red ? 1 : 0, out: `${r.out}\nunverified: ${what}${red ? '; the base stays red' : ''}` };
    }
    return r;
  };
  const PRIVACY = require('./lib/pushGuard.js');
  // The environment file is often gitignored and only in the main tree; so the git root is tried first and then the main tree.
  const readEnvironment = () => PRIVACY.readEnvironment([GIT_ROOT, MAIN_TREE], MIGR.environmentFile ?? null);
  console.log(`MERGE ${id} (${branch}): ${plan.step.join(' → ')}`);
  const res = L.executeMerge({
    o,
    plan,
    branch,
    currentBranch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    run,
    readEnvironment,
    // The push guard (hook-push-guard.mjs) does not see commands inside this script; so it is asked here too.
    guard: (environment) =>
      PRIVACY.assess(String(MIGR.pushCommand ?? ''), {
        branch: BASE,
        environment,
        baseBranch: BASE,
        migrations: MIGR,
      }),
    base: BASE,
    migrations: MIGR,
    // The last check before the task is marked done (M6): the track's tip is in base.
    beforeDone: () => {
      if (!containsCommit(trackTip, `refs/heads/${BASE}`))
        return (
          `NOT DONE: ${branch} at ${short(trackTip)} is not in ${BASE} (git merge-base --is-ancestor failed), so ${id} ` +
          'is not marked done and stays in review. Check git log on the base (was it reset or moved?) and merge again.'
        );
      require('./lib/wiringApply.js').autoWireStep({ id, trackTip, root: GIT_ROOT, base: BASE, config: CONFIG, folder: FOLDER, copy: () => stagingCopy({ what: 'wiring' }), read, edit, report: (t) => { const x = t ?? o; const f = trackReport(x, [scratchpadFor(x.scratchpad ?? null), x.scratchpad ?? null]).report?.path; return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; }, log: (l) => { console.log(l); writeLog(l); } });
      // The wiring spec (lib/wiringItems.js): the merge is in, and the orchestrator applies the open items on the base
      // now. Read fresh: receive recorded them, and a `ravenseat wiring` call may have closed some since.
      const now = read().tasks.find((x) => x.id === id) ?? o;
      const refusals = [];
      if (!WI.doneStopOn(CONFIG)) {
        const off = WI.offLine(now, CLI);
        if (off) console.log(off);
      } else refusals.push(...(WI.refusalLines(now, { cli: CLI, base: BASE }) ?? []));
      // The review items (lib/reviewItems.js): each finding is fixed, placed or rejected before done.
      if (!RI.stopOn(CONFIG) || require('./lib/mergeGuard.js').reviewItemsSoft(now, CONFIG)) {
        const off = RI.offLine(now, CLI);
        if (off) console.log(off);
      } else refusals.push(...(RI.refusalLines(now, { cli: CLI, elsewhere: unnamedFixes(now) }) ?? []));
      // IN-10 #41: the open list goes into merge-<id>.log too, not only to the terminal.
      if (refusals.length) writeLog(`===== done: open items =====\n${refusals.join('\n')}`);
      return refusals.length
        ? `${refusals.join('\n')}\n(${CLI} merge ${id} --resume runs done and fill once they are closed.)`
        : null;
    },
  });
  if (withoutFill && res.ok) printFreeSlotsLast(); // PARALLEL-FREE-1: no fill step ran, so the merge's last line says what can start
  return {
    id, o, branch, trackTip, resume, keepReview, restLine, lockCtl, plan, mstate, saveState, res, mergeCode, mergeOut,
    notAsChecked, mergeCommit, baseSettled, baseLines, logFile, short, name, diffLines,
  };
}
