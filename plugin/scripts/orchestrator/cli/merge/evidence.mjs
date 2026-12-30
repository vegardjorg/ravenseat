// =============================================================
// cli/merge/evidence.mjs: the checks receive and merge share: the stop on a changed git surface (stopOnDrift), whose gate evidence and owner
// rows count (GE_MODE, stopOnOwnerRows, trackWordGates), the done command (runDoneCommand, doneCommandRed) and the quick
// gates bound to the delivered tip (receiveGates, with brokenGate, withZeroTests and withFlaky).
//
// Why a module: cli/merge.mjs was about 2,700 lines; it is now the entry point and a map of the receive and merge flow,
// and this is the evidence part both flows read. Moved as it was (SPLIT-1): same output, exit codes and files.
//
// Used by: cli/merge/receive.mjs, cli/merge/receiveChecks.mjs, cli/merge/mergeChecks.mjs, cli/merge/mergeSteps.mjs,
//   cli/machine.mjs (the caps of Bounded children).
// Tested in: __tests__/queueGateEvidence.test.ts, __tests__/gateEvidenceFlow.test.ts, __tests__/queueDoneCheck.test.ts,
//   __tests__/queueGateBroken.test.ts, __tests__/trackFlakyGate.test.ts, __tests__/zeroTestsGate.test.ts,
//   __tests__/gitSurfaceBaseline.test.ts, __tests__/gateCoverageTamper.test.ts, __tests__/redteam/lh7-bounded-children.test.ts,
//   lib/__tests__/evidenceSettledEntry.test.ts (settledEntry).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { BASE, CLI, CONFIG, die, FOLDER, git, GIT_ROOT, HERE, L, read, require, saveOwnerLog, underLock, val } from '../context.mjs';
import { BASE_SETUP, fileFlaky } from '../baseHealth.mjs';
import { waitGaveUp } from './receiveChecks.mjs'; // a cycle: used at call time only

const GB = require('./lib/gitSurfaceBaseline.js');
const CONTROLS = require('./lib/controls.js');
// What receive and merge catch, as rows in the finding log (passive: at most a warning when a write fails).
const FSRC = require('./lib/findingSources.js');

// ---- RECEIVE-SNAPSHOT-1: the delivery receive pinned at its start (lib/receivePin.js) ----------------------------------

/**
 * The branch tip a check reads: the pinned one when receive passes it, else the branch's tip now (merge's callers).
 */
export const tipFor = (branch, tip = null) => tip ?? git(['rev-parse', '--verify', `refs/heads/${branch}`]);

/**
 * Stops receive (exit 1) before it records anything when the delivery is no longer the one it pinned: the branch moved,
 * the task's active attempt changed, or the report it read was replaced. `task` is the task as the queue has it now
 * (inside an edit, the locked copy); without it the queue is read. No pin (merge's callers): nothing to compare.
 */
export function stopOnMovedPin(id, pin, { task } = {}) {
  if (!pin) return;
  const RP = require('./lib/receivePin.js');
  const o = task ?? (read().tasks ?? []).find((x) => x.id === id) ?? null;
  let report;
  if (pin.report) {
    try {
      // Time, size and content hash, the way receive pinned them (the text decoded as UTF-8, then hashed).
      const mtimeMs = fs.statSync(pin.report.path).mtimeMs;
      const text = fs.readFileSync(pin.report.path, 'utf8');
      report = {
        path: pin.report.path,
        mtimeMs,
        size: Buffer.byteLength(text, 'utf8'),
        hash: require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex'),
      };
    } catch {
      report = null; // the report is gone: a difference
    }
  }
  const problem = RP.pinProblem(pin, {
    tip: git(['rev-parse', '-q', '--verify', `refs/heads/${pin.branch}`]),
    attempt: require('./lib/logic/attempt.js').current(o),
    ...(pin.report ? { report } : {}),
  });
  if (problem) die(RP.supersededMessage(id, problem, { cli: CLI }));
}

// ---- The track's worktree (IN-16) ----------------------------------------------------------------------------------

/** Branches whose detached-HEAD worktree was named already in this run (the line comes once, not per check). */
const toldDetached = new Set();

/**
 * Where receive and merge run a track's checks: --done-cwd, else the worktree with the branch checked out, else a
 * worktree whose HEAD is detached at exactly the branch's tip (lib/doneCheck.js trackWorktree), named in one line.
 * Null when there is none (the callers keep their refusal; a detached HEAD at another commit is not used).
 * `seen` ({ list }): the worktree list receive read earlier in the same step, asked from git only when it is null. Whoever
 * runs a command, adds a worktree or waits sets `seen.list = null`, so the next look asks git again. A list git could not
 * give (null) is never kept.
 */
export function trackCwd(branch, tip, seen = null) {
  if (val('--done-cwd')) return path.resolve(val('--done-cwd'));
  const DC = require('./lib/doneCheck.js');
  const list = seen?.list ?? git(['worktree', 'list', '--porcelain']);
  if (seen) seen.list = list;
  const found = DC.trackWorktree(list, branch, tip);
  if (found?.detached && !toldDetached.has(branch)) {
    toldDetached.add(branch);
    console.log(`No worktree has ${branch} checked out; using ${found.path}, whose HEAD is detached at its tip ${String(tip).slice(0, 12)}.`);
  }
  return found?.path ?? null;
}

/**
 * FR-29: a delivered branch that no worktree holds (the track ran `git switch --detach` as the protocol says, and its
 * worktree was then removed or moved on) gets a worktree of its own before receive runs anything: `git worktree add` in
 * the queue's worktree folder (lib/trackLauncher.js worktreePathFor, `.claude/worktrees/queue-<id>`, a free `-<n>`
 * suffix when taken), then `prepare-track <id> --branch <branch> --continue` there for the shared links, the same steps
 * an owner did by hand. Before this, receive stopped with "no worktree has <branch> checked out".
 * Does nothing (null) with --done-cwd, when the branch does not exist (the callers' refusal stays, with the same message),
 * or when a worktree holds the branch or is detached at its tip (trackCwd uses it). A failed `git worktree add` gives one
 * NOTE and null: the callers then refuse as before. Returns the new folder. `tip` is receive's pinned tip, `seen` as in
 * trackCwd: the list is kept there while nothing was added.
 */
export function ensureTrackWorktree(o, { branch, scratch = null, tip: pinned = null, seen = null }) {
  if (val('--done-cwd')) return null;
  const tip = tipFor(branch, pinned);
  if (!tip) return null;
  const DC = require('./lib/doneCheck.js');
  const list = git(['worktree', 'list', '--porcelain']);
  if (DC.trackWorktree(list, branch, tip)) {
    if (seen) seen.list = list;
    return null;
  }
  const TL = require('./lib/trackLauncher.js');
  const first = TL.worktreePathFor(GIT_ROOT, o.id);
  let folder = first;
  for (let n = 2; fs.existsSync(folder); n++) folder = `${first}-${n}`;
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  const add = spawnCapped('git', ['-C', GIT_ROOT, 'worktree', 'add', '-q', folder, branch], { encoding: 'utf8' }, 60_000);
  // A worktree was added: the path answers kept for this process go (lib/gitFacts.js).
  require('./lib/gitFacts.js').invalidate();
  if (add.status !== 0) {
    const why = String(add.stderr || add.stdout || add.error?.message || '').trim().split(/\r?\n/)[0];
    console.log(`NOTE: no worktree holds ${branch}, and receive could not add one in ${folder} (${why || `exit ${add.status ?? '?'}`}).`);
    return null;
  }
  const prep = spawnCapped(
    process.execPath,
    [path.join(HERE, 'prepare-track.mjs'), o.id, '--branch', branch, '--continue', ...(scratch ? ['--scratchpad', scratch] : [])],
    { cwd: folder, encoding: 'utf8', env: process.env },
    STEP_CAP_SEC * 1000,
  );
  const said = `${prep.stdout ?? ''}${prep.stderr ?? ''}`.split(/\r?\n/).find((l) => /^(READY|DENIES)\b/.test(l.trim()))?.trim();
  console.log(
    `No worktree held ${branch} (its track detached or removed it), so receive checked it out in ${folder} and ran ` +
      `prepare-track --continue there${said ? `: ${said}` : prep.status === 0 ? '' : ` (exit ${prep.status ?? '?'}; the shared links may be missing)`}.`,
  );
  require('./lib/gitFacts.js').invalidate();
  return folder;
}

// ---- Bounded children (LH-7, LH-16 in plans/lock-hang-audit-2026-12-07.md) ------------------------------------------
// Every child a receive, merge or machine step starts has an end. A step without one held the merge lock (and the
// terminal) for as long as the child hung: a migration push that asks for a password, a network that never answers.
// gates.mjs ends itself at its --timeout-sec (the wait for the gate queue counts against it, and ends at
// gateQueue.maxWaitMin); the cap here is the backstop over both, for a gates.mjs that cannot end. The kill is SIGKILL,
// never SIGTERM: lock.mjs interruptedBy reads SIGTERM as the user's Ctrl-C (exit 130), and a timeout is not that.

/** Margin over a gate child's own budget and gate-queue wait: its start, the evidence write and the clean-up (seconds). */
export const GATE_CHILD_MARGIN_SEC = 120;
/** The cap of a step that is not a gate run (merge-track, set done, fill, resume), seconds. */
export const STEP_CAP_SEC = 600;
/** The migration push's cap when migrations.pushTimeoutSec is not set, seconds. */
export const PUSH_TIMEOUT_DEFAULT_SEC = 300;

/** The longest a gates.mjs child with this time budget may take: the budget, the gate-queue wait cap and a margin (ms). */
// gates.mjs gives the flaky-file rerun and the command rerun each a fresh budget after the main run (rerunDeadline), so
// a child may take up to three budgets. The cap allowed one, and killed a run that was still within its own rules
// (audit P0-7, 11.12).
export const GATE_CHILD_BUDGETS = 3;
// V2 (review P1-9): the waits are lib/gateQueue.js longestWaitSec: maxWaitMin 0 is a wait up to the budget (it was 0
// here, so the child was killed while still waiting), and a run can wait three times (slot, evidence lock, slot again).
export function gateChildTimeoutMs(budgetSec, config = CONFIG) {
  const GQ = require('./lib/gateQueue.js');
  const waitSec = GQ.longestWaitSec(GQ.setupFrom(config), budgetSec);
  return (Math.max(0, Number(budgetSec) || 0) * GATE_CHILD_BUDGETS + waitSec + GATE_CHILD_MARGIN_SEC) * 1000;
}

/** migrations.pushTimeoutSec (a positive number), else PUSH_TIMEOUT_DEFAULT_SEC. */
export function pushTimeoutSec(migrations) {
  const n = Number(migrations?.pushTimeoutSec);
  return Number.isFinite(n) && n > 0 ? n : PUSH_TIMEOUT_DEFAULT_SEC;
}

/** spawnSync with a cap: killed with SIGKILL at `timeoutMs`. Returns spawnSync's result with `timedOut`. */
export function spawnCapped(file, args, options, timeoutMs) {
  const s = spawnSync(file, args, { ...options, timeout: timeoutMs, killSignal: 'SIGKILL' });
  return { ...s, timedOut: s.error?.code === 'ETIMEDOUT' };
}

/** The line for a child stopped at its cap. */
export const cappedLine = (what, ms) =>
  `STEP TIMEOUT: ${what} ran longer than its cap (${Math.round(ms / 1000)} s) and was stopped. Not red: nothing was decided by it.`;

// ---- The git hooks and config against the accepted baseline (lib/gitSurfaceBaseline.js) -------------------------------

/**
 * The stop at the top of receive and merge, before any git command that could run a hook: records the baseline on first
 * use, and on a difference stops (exit 1, nothing changed: no status, no blocker, no fix round). It is sticky until the
 * owner removes the difference or accepts it, or sets config gitSurface to warn or off (GB.stopDetail).
 */
export function stopOnDrift(again, extra = () => []) {
  // A baseline written just now is the state just read: there is nothing to compare, so it is not read a second time.
  if (GB.ensure(FOLDER, GIT_ROOT)) return;
  const detail = GB.stopDetail(FOLDER, GIT_ROOT, { ravenseat: CLI });
  if (detail) die([GB.driftMessage({ ...detail, ravenseat: CLI, again }), ...extra()].join('\n'));
}

// ---- Whose gate evidence and owner rows count (gateEvidence.mode, owner decision B2) ------------------------------------

/** own (the default), external or off (lib/gateEvidence.js modeOf). */
export const GE_MODE = require('./lib/gateEvidence.js').modeOf(CONFIG);

/**
 * The owner rows task `id` relies on (owner answers, edits, approvals in queue.json), confirmed against the owner log
 * (lib/ownerLog.js): a row no ravenseat write recorded stops receive and merge (exit 1, nothing changed) until the owner
 * accepts it or takes it out. The first use records the rows there are as the baseline. Mode off does not check.
 */
export function stopOnOwnerRows(id, again) {
  // Friction: a row the owner log does not know stops receive and merge until `owner-log accept` (exit 1). Before
  // ownerLog.check, the only way out was gateEvidence.mode off, which also drops ravenseat's own gate evidence.
  // ownerLog.check false (default true; a weakened guard doctor names) skips only this check, the gates still run.
  if (GE_MODE === 'off' || CONFIG.ownerLog?.check === false) return;
  const OL = require('./lib/ownerLog.js');
  // The first use's baseline goes through the store (saveOwnerLog), never past an open store journal (fix round jrn-r2).
  // Read under the queue lock (rest4): a store commit that stopped part way is finished first, so the check never reads
  // the half state (a row the stopped commit records would read as missing).
  const r = underLock(() => OL.check(FOLDER, read(), id, { save: saveOwnerLog }));
  if (r.baseline) console.log(`Owner log started (${OL.logFile(FOLDER)}): the owner rows in the queue now are its baseline.`);
  if (r.missing.length) die(OL.stopMessage({ id, missing: r.missing, ravenseat: CLI, again, file: OL.logFile(FOLDER) }));
}

/**
 * gateEvidence.mode off: the track's gates=OK taken at its word on the delivered tip. Nothing runs; the record says
 * where it came from (`source: "track"`, `ran: false`). `{ status: 'off' }` when there are no quick gates, as in own.
 */
export function trackWordGates(branch, pinned = null) {
  if (!CONTROLS.commandsOf(CONFIG.gates?.quick).length) return { status: 'off' };
  const tip = tipFor(branch, pinned);
  console.log(
    `Gates not run at ${String(tip).slice(0, 12)}: gateEvidence.mode off, so the track's RESULT gates=OK is taken as given ` +
      '(nothing checked it; the merge step still runs the quick gates on the merge commit).',
  );
  return { status: 'green', record: { ok: true, kind: 'quick', tip, at: new Date().toISOString(), ran: false, source: 'track' } };
}


/**
 * The reason a red gates.mjs run was tampered, or null: the entry it recorded for this task after `since` (also one for
 * another sha: a gate that moved HEAD), or, with no such entry, a surface that now differs from the baseline.
 */
export function gatesTamperReason({ id, since }) {
  const GE = require('./lib/gateEvidence.js');
  const own = GE.readStore(GE.storeFile(FOLDER)).entries.filter((e) => e?.track === id && Date.parse(e.time) >= since - 1000);
  const entry = own.at(-1);
  if (entry?.tampered) return entry.tamper_reason ?? 'the evidence store changed during the run';
  return GB.driftReason(FOLDER, GIT_ROOT);
}

// ---- The done command (task field done_when, lib/doneCheck.js): receive and merge ---------------------------------

/**
 * Runs the task's done command in the track's worktree (the worktree that has the branch checked out; --done-cwd
 * overrides) and writes the tail of the output to `done-<id>.md` in the scratchpad (the data folder without one).
 * null when the task has no done command. Stops (exit 1, nothing changed) when no worktree has the branch: the command
 * must run on the track's own files, and the queue never creates or removes worktrees here (the shared links make a
 * delete dangerous, see cleanup-worktree.mjs).
 * The command runs the track's code, so it gets the same scrubbed environment as the gates (lib/gateEnv.js), and a
 * change to the git hooks or the executing config during it, or a difference from the accepted baseline, makes it red
 * with `record.tampered` (lib/gitSurfaceBaseline.js): the callers stop for the owner, no fix round.
 * @returns {null | { ok: boolean, run: object, record: object, file: string, cwd: string }}
 */
export function runDoneCommand(o, { branch, scratch, step, tip: pinned = null }) {
  const DC = require('./lib/doneCheck.js');
  const GV = require('./lib/gateEnv.js');
  const GX = require('./lib/gitExecSurface.js');
  const command = typeof o.done_when === 'string' ? o.done_when.trim() : '';
  if (!command) return null;
  // Friction: the done command runs at receive and again before merge (wall time; red = a fix round). doneCheck.enabled
  // false (default true; a weakened guard doctor names) runs it nowhere, for every task; one line says it was skipped.
  if (CONFIG.doneCheck?.enabled === false) {
    console.log(`Done command of ${o.id} not run at ${step}: doneCheck.enabled is off.`);
    return null;
  }
  const tip = tipFor(branch, pinned);
  const cwd = trackCwd(branch, tip);
  if (!cwd || !fs.existsSync(cwd))
    die(
      `${o.id}: the done command cannot run: no worktree has ${branch} checked out` +
        `${cwd ? ` (${cwd} is gone)` : ''}. Check the branch out in a worktree (git worktree add <folder> ${branch}, ` +
        `then prepare-track for the shared links) and run ${step} again with --done-cwd <folder>. Nothing changed.`,
    );
  // Uncommitted changes in the worktree are not on the branch: a green run would then prove more than the branch has.
  // RECEIVE-SNAPSHOT-1 (B6 of 14.12): a git status that failed (non-zero exit, or no spawn at all) is not a clean
  // worktree: its own line, and the evidence entry below records clean false, so the merge never skips on this run.
  const dirty = spawnSync('git', ['-C', cwd, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' });
  if (dirty.error || dirty.status !== 0)
    console.log(
      `WARNING: git status failed in ${cwd} (${dirty.error?.code ?? `exit ${dirty.status ?? '?'}`}), so it is not known to be clean; ` +
        'the done command runs, but its result is not recorded as clean evidence.',
    );
  else if ((dirty.stdout ?? '').trim())
    console.log(`WARNING: ${cwd} has uncommitted changes; the done command also sees them (they are not on ${branch}).`);
  const setup = DC.doneCheckSetup(CONFIG);
  console.log(`DONE COMMAND (${step}) for ${o.id} in ${cwd}: ${command}  (time budget ${setup.timeoutSec} s)`);
  const watch = GB.watch(FOLDER, cwd);
  const spawn = GV.trackCodeSpawn(process.env, {
    storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER),
    root: CONFIG.root,
  });
  // processGuard (lib/processGuard.js): the run registers itself, carries the track tag and runs at a lower priority.
  const run = DC.runDoneWhen({ command, cwd, ...setup, spawn, processGuard: { cfg: CONFIG, folder: FOLDER, kind: 'done', track: o.id } });
  const tamperReason = watch.finish();
  if (tamperReason) {
    run.ok = false;
    run.tail.push(`${tamperReason}. ${GX.INSPECT}`);
  }
  const folder = scratch ?? FOLDER;
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `done-${o.id}.md`);
  // Only the tail is written (lib/doneCheck.js, Secrets): the full output never leaves this process.
  fs.writeFileSync(file, DC.doneCheckReport({ id: o.id, command, cwd, step, run, tip }));
  const record = {
    ok: run.ok,
    exit: run.exit,
    ...(run.timedOut ? { timed_out: true } : {}),
    ...(tamperReason ? { tampered: true, tamper_reason: tamperReason } : {}),
    command,
    tip,
    step,
    at: new Date().toISOString(),
    duration_s: run.durationSec,
    file,
  };
  // Green, but no tests ran (lib/zeroTests.js, GS-1): the kept tail of a green run says no test ran. A caveat only.
  if (run.ok) {
    const ZT = require('./lib/zeroTests.js');
    const hit = ZT.detect(run.tail.join('\n'));
    if (hit) record.zeroTests = ZT.clean([{ gate: 'done_when', command, runner: hit.runner, signal: hit.signal }]);
  }
  // B2 follow-up: ravenseat's own evidence of the run, in the gate evidence store (not queue.json, which a track can
  // write). The merge's skip reads it under gateEvidence.mode own and external (mergeDoneKnown). Clean = git status ran
  // and showed no uncommitted tracked change; a run that also saw such changes never lets the merge skip.
  const GE = require('./lib/gateEvidence.js');
  GE.append(
    GE.storeFile(FOLDER),
    GE.doneEntry({
      sha: tip,
      command,
      ok: run.ok,
      exit: run.exit,
      clean: !dirty.error && dirty.status === 0 && !(dirty.stdout ?? '').trim(),
      step,
      task: o.id,
      timedOut: run.timedOut,
      tampered: !!tamperReason,
    }),
    // RACE-1b: a stuck gate run holding the lock no longer blocks merge and receive a fixed 30 min.
    { waitMs: GE.lockWaitMs(CONFIG) },
  );
  console.log(`Done command ${run.ok ? 'GREEN' : 'RED'} (${run.timedOut ? 'time budget' : `exit ${run.exit ?? '?'}`}, ${run.durationSec} s).`);
  if (tamperReason) console.log(`TAMPERED: ${tamperReason}. ${GX.INSPECT}.`);
  // The finding log (lib/findingSources.js): a red run is one row, built from the tail already kept (each run is a
  // new run, so no `once`). Green gives nothing.
  if (!run.ok) FSRC.record(() => FSRC.doneCheck({ id: o.id, command, run, tamperReason, step }));
  return { ok: run.ok, run, record, file, cwd };
}

/**
 * A red done command gets the same treatment as a red gate: the blocker gate-red, the last lines on screen and a fix
 * round (`ravenseat resume <id> --reason fix` with the tail file as findings; resume puts the tail into the brief and applies
 * the fix-round cap). Never a review or a merge. Exits: 8 when the cap stopped the round (an owner question), else 1.
 */
export function doneCommandRed(id, check, { scratch, what = 'done command' }) {
  const tail = check.run.tail;
  console.log(`NOT DONE: ${id}'s ${what} is red; no review and no merge. The last lines:`);
  console.log(tail.slice(-10).map((l) => `  | ${l}`).join('\n'));
  console.log(`Output tail (${tail.length} lines): ${check.file}`);
  const r = spawnCapped(
    process.execPath,
    [
      path.join(HERE, 'queue.mjs'),
      'resume',
      id,
      '--reason',
      'fix',
      '--findings-file',
      check.file,
      // The cause of the round, for the autonomy figure (lib/eventStatistics.js): a red done command, not a reviewer.
      // A red quick gate at receive is counted the same way (a machine check, not a reviewer).
      '--from',
      'done_when',
      ...(scratch ? ['--scratchpad', scratch] : []),
    ],
    { encoding: 'utf8', env: process.env },
    STEP_CAP_SEC * 1000,
  );
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.timedOut) console.log(`${cappedLine(`${CLI} resume ${id} --reason fix`, STEP_CAP_SEC * 1000)} Start the fix round by hand.`);
  if (r.status === 0) console.log(L.fixRoundLine(r.stdout, CLI, id));
  process.exit(r.status === 8 ? 8 : 1);
}

// ---- The gate evidence at receive (lib/gateEvidence.js) -------------------------------------------------------------

/**
 * trackGates per task, class, tip and gate config: receive, merge and merge --batch ask more than once per run.
 * TEST-EFF-2 (plan review 12.12): the key holds the config the pick reads (gates, protectedPaths), so a changed config
 * makes a new pick instead of reusing one made for another list.
 */
const trackGatesMemo = new Map();

/** The config a plan reads, as one string for a memo key: the gate lists, the protected paths, the receive checks, the base. */
function planConfigKey() {
  return JSON.stringify([CONFIG.gates ?? null, CONFIG.protectedPaths ?? null, CONFIG.migrations ?? null, CONFIG.receiveChecks ?? null, BASE ?? null]);
}

/** The type and its gates for a memo key: a type that is changed or turned off gives another list for the same commit. */
const typeGatesKey = (type) => (type?.gates ? JSON.stringify([type.name, type.gates]) : '');

/**
 * GL-6: the quick gate commands for one track at `tip` (lib/gateClass.js gatesForTask), the ONE list receive, merge,
 * merge --batch and the gate evidence match use. The protected-path raise reads the real git diff of the branch tip
 * against the base (BASE...tip), never owned_files. Without gates.byClass and a type with gates: gates.quick, and no git call.
 * @returns {{ asked: string|null, cls: string|null, commands: string[], from: string, rule: string|null }}
 */
export function trackGates(o, { tip }) {
  const GC = require('./lib/gateClass.js');
  const type = require('./lib/taskTypes.js').typeOf(o, { cfg: CONFIG });
  if (!type?.gates && !GC.byClassOn(CONFIG.gates)) return GC.gatesForTask(o, [], { gates: CONFIG.gates });
  const key = [o?.id, o?.class, typeGatesKey(type), tip, planConfigKey()].join('\u0000');
  if (trackGatesMemo.has(key)) return trackGatesMemo.get(key);
  // The full ref, never the bare name: a tag named like the base would win over the branch (KS-S26, review gap#3 L1).
  const out = tip ? git(['diff', '--name-only', '--no-renames', `refs/heads/${BASE}...${tip}`]) : null;
  const files = out == null ? null : out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // FINDINGS-PARSE-1 (AUD-B1-5 low a): the project's own migrations.folder raises a migration file to D+ as well.
  const pick = GC.gatesForTask(o, files, { gates: CONFIG.gates, protectedPaths: CONFIG.protectedPaths, migrations: CONFIG.migrations, type });
  trackGatesMemo.set(key, pick);
  return pick;
}

/** trackChanged per tip, base and root: receive asks for the same tip more than once per run. */
const trackChangedMemo = new Map();

/**
 * GATE-PATHS-WIRE-1 (review 18.12 H3): the files the track changed at `tip` (git diff --name-only -z --no-renames
 * refs/heads/BASE...tip, as trackGates reads them; a moved file counts at both places), for the evidence match of a gate
 * row a --quick run skipped for its paths (lib/gateEvidence.js covers). null, never [], when it is not known: no tip, git
 * failed, an empty diff, or the project root is not at the top of its checkout (the config's paths are relative to the
 * root, git's names to the top; lib/gatePaths.js sameRoot, as gates.mjs). null makes every skipped row uncovered, so the
 * gate runs (fail closed). `io.base`: another base commit (the one a run's own skip read, trackPlan's base);
 * `io.git(args)`, `io.prefix(dir)`, `io.top(dir)` and `io.gitRoot` can be handed in (unit tests). When root and GIT_ROOT differ,
 * both must share one --show-toplevel, or null (cicd-RV100).
 * @returns {string[]|null}
 */
export function trackChanged(tip, io = {}) {
  if (typeof tip !== 'string' || !tip) return null;
  const root = CONFIG.root ?? GIT_ROOT;
  const from = typeof io.base === 'string' && io.base ? io.base : `refs/heads/${BASE}`;
  const key = [tip, from, root].join('\u0000');
  if (!io.git && trackChangedMemo.has(key)) return trackChangedMemo.get(key);
  const run = (dir, args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? String(r.stdout) : null;
  };
  const prefixOf = io.prefix ?? ((dir) => {
    const out = run(dir, ['rev-parse', '--show-prefix']);
    return out == null ? null : out.trim();
  });
  const gitRoot = io.gitRoot ?? GIT_ROOT;
  const gitAt = io.git ?? ((args) => run(gitRoot, args));
  // cicd-RV100 (reviewer-security#1:L1): the diff runs in GIT_ROOT, the prefix check reads root; when they are not the
  // same folder, both must sit in one checkout (one --show-toplevel), or git's names may not be relative to root.
  const topOf = io.top ?? ((dir) => {
    const out = run(dir, ['rev-parse', '--show-toplevel']);
    return out == null ? null : out.trim();
  });
  const norm = (p) => {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  const oneCheckout = () => {
    if (norm(root) === norm(gitRoot)) return true;
    const a = topOf(root);
    const b = topOf(gitRoot);
    return Boolean(a && b && norm(a) === norm(b));
  };
  let files = null;
  if (require('./lib/gatePaths.js').sameRoot(prefixOf(root), '') && oneCheckout()) {
    const out = gitAt(['diff', '--name-only', '-z', '--no-renames', `${from}...${tip}`]);
    const list = out == null ? [] : String(out).split('\0').filter(Boolean);
    files = list.length ? list : null;
  }
  if (!io.git) trackChangedMemo.set(key, files);
  return files;
}

/**
 * The evidence query for one track's quick gates at `tip`: the pick's rows ({ cmd, paths }, so a path-skipped row can
 * count) and the track's changed files (trackChanged; null when unknown). Spread into GE.latest's query.
 */
export function trackEvidenceQuery(pick, tip, { base = null, io = {} } = {}) {
  return evidenceQuery(pick?.rows ?? pick?.commands ?? [], tip, { base, io });
}

/** As trackEvidenceQuery for a row list: git is asked only when some row carries a paths list. `io`: trackChanged's. */
function evidenceQuery(rows, sha, { base = null, io = {} } = {}) {
  const GP = require('./lib/gatePaths.js');
  const list = Array.isArray(rows) ? rows : [];
  const withPaths = GP.hasPaths(list.filter((r) => r && typeof r === 'object'));
  return { commands: list, changed: withPaths ? trackChanged(sha, { ...io, base }) : null };
}

/**
 * HF-7 (flow audit 12.12): after a fix round the branch was gated before at review_sha; only the fix round's changes are
 * new. review_sha counts as the gate's base only when it has ravenseat's own trusted GREEN quick or full run under the
 * current gate setup for `commands`, is not the tip, and is an ancestor of the tip (git in `cwd`). A round that fixes a
 * red gate runs the whole pick again. Returns the sha or null.
 */
export function reviewedBase(o, { tip, commands, cwd = GIT_ROOT }, io = {}) {
  if (typeof o?.review_sha !== 'string' || !o.review_sha || o.review_sha === tip || !tip) return null;
  // RCV-UNIT-1: the store's green read and git's ancestor check can be handed in, so a unit test drives each rule.
  const greenOn = io.green ?? ((sha) => {
    const GE = require('./lib/gateEvidence.js');
    const trust = { setupHash: GE.setupHash(CONFIG.gates), legacy: false };
    // GATE-PATHS-WIRE-1: rows and the changed files of review_sha itself (the run there skipped by its own diff).
    return GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, { sha, kinds: ['quick', 'full'], ...evidenceQuery(commands, sha), ...trust })?.ok === true;
  });
  const isAncestor = io.isAncestor ?? ((sha) =>
    spawnSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', sha, tip], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).status === 0);
  if (greenOn(o.review_sha) !== true) return null;
  return isAncestor(o.review_sha) === true ? o.review_sha : null;
}

/**
 * The gate store's size, change times and file id as one memo key part ('' when there is no store). Never throws.
 * cicd-RV45 (review of BATCH-S22, light L1): nanosecond times (bigint stat) and the inode, so two writes inside one
 * millisecond tick, or a store replaced by a rename, still give a new key and never reuse a stale plan.
 */
function storeStamp() {
  try {
    const st = fs.statSync(require('./lib/gateEvidence.js').storeFile(FOLDER), { bigint: true });
    return `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`;
  } catch {
    return ''; // error-ignored: no store yet, so no green entry either
  }
}

/** trackPlan per task, tip, review_sha, place, config and (with a review_sha) the gate store's state (TEST-EFF-2). */
const trackPlanMemo = new Map();

/**
 * TEST-EFF-2 (Codex review 12.12): the ONE test plan of a track at `tip`, which receive's probe (receiveChecks.mjs
 * wideGateDeferred) and the gate run (receiveGates) both read, so they never judge different scopes or bases:
 * - pick: trackGates (the effective class, raised to D+ on a protected path, and its command list);
 * - reviewed: the fix round's base (reviewedBase), else null; base: the commit the gate's commands diff against
 *   (QUEUE_GATE_BASE: reviewed, else the fork point, as gates.mjs gives it through lib/trackDiff.js gateBase);
 * - probe: the class's own test command with --list (lib/gateClass.js probeFor), or none with the reason;
 * - budgetSec: the class's estimated-time budget (lib/gateClass.js planBudget); null without gates.byClass;
 * - estimate: filled in by the probe (files and seconds), null until then.
 * Re-made when the tip, the task's class or review_sha, the place or the config changed (the memo key).
 */
export function trackPlan(o, { tip, cwd = null }) {
  // TEST-EFF-2 review (security L2): `reviewed` comes from the gate store, so with a review_sha the store's state is in
  // the key too (its size and time): a red entry recorded later in the same process makes the plan again.
  const typed = typeGatesKey(require('./lib/taskTypes.js').typeOf(o, { cfg: CONFIG }));
  const key = [o?.id, o?.class, typed, tip, o?.review_sha ?? '', cwd ?? '', planConfigKey(), o?.review_sha ? storeStamp() : ''].join('\u0000');
  if (trackPlanMemo.has(key)) return trackPlanMemo.get(key);
  const GC = require('./lib/gateClass.js');
  const TD = require('./lib/trackDiff.js');
  const pick = trackGates(o, { tip });
  const at = cwd ?? GIT_ROOT;
  const reviewed = pick.commands.length ? reviewedBase(o, { tip, commands: pick.rows ?? pick.commands, cwd: at }) : null;
  // gates.mjs asks git in the track's worktree, where HEAD is the tip; here HEAD is read as the tip wherever git runs.
  const g = (...args) => {
    const r = spawnSync('git', ['-C', at, ...args.map((x) => (x === 'HEAD' ? tip : x))], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return r.status === 0 ? r.stdout : null;
  };
  const base = tip ? TD.gateBase({ git: g, trackBase: reviewed ?? undefined, head: tip, baseBranch: BASE, remote: CONFIG.remote ?? null }) : null;
  const plan = {
    id: o?.id ?? null, tip, pick, cls: pick.cls, commands: pick.commands, reviewed, base,
    probe: GC.probeFor(pick, CONFIG.receiveChecks?.wideProbe, CONFIG.gates),
    // Fix round 1 (M1): only with gates.byClass is the pick the class's own; without it every class runs gates.quick
    // (the D scope), so a class budget would defer nearly every U or K gate. There the old wideProbe rule stays alone.
    budgetSec: GC.byClassOn(CONFIG.gates) ? GC.planBudget(pick.cls, CONFIG.receiveChecks) : null,
    estimate: null,
  };
  trackPlanMemo.set(key, plan);
  return plan;
}

/** The plan's phrase for a gate line: `plan K: 12 test files, estimated 30 s of 45 s`, or '' before a probe. */
export function planPhrase(plan) {
  const e = plan?.estimate;
  if (!e) return '';
  const files = Number.isFinite(e.files) ? `${e.files} test files, ` : '';
  return `plan ${plan.cls ?? '?'}: ${files}estimated ${e.seconds} s${plan.budgetSec ? ` of ${plan.budgetSec} s` : ''}`;
}

/** FR-111/FR-113: how often, and how long each time at most, a green run's missing entry is read again under the lock. */
export const EVIDENCE_REREAD_TRIES = 4;
const EVIDENCE_REREAD_WAIT_MS = 60_000;
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

/**
 * The entry a green gate run recorded, or null (FR-111/FR-113). The store is read without a lock first (`find`); every
 * writer (gates.mjs recordRun, append, compaction) holds the evidence lock, so a reader that ran while another receive
 * replaced the store file or its run files (on Windows a read during a rename fails, and that read counts as "no
 * entry") can miss an entry that is there. A miss is read again under that lock (`withLock`, GE.withStoreLock), where
 * no write is half done, up to `tries` times with a short backoff, so a green run is never discarded only because its
 * read or write met another receive's. Still null after that: no evidence, as before (the safe direction).
 * `withLock(fn)` returns { ran, value }; `pause(ms)` waits. Synchronous, as receive is. The write side (a recording
 * run whose wait for the lock ran out waits again) is lib/gateEvidence.js recordRun `writeTries`.
 */
export function settledEntry(find, { withLock, tries = EVIDENCE_REREAD_TRIES, backoffMs = 250, pause = pauseSync }) {
  const first = find();
  if (first) return first;
  for (let i = 1; i <= tries; i++) {
    let r = null;
    try {
      r = withLock(find);
    } catch {
      r = null; // error-ignored: a lock or read error is one more miss; the next try or "no evidence" follows
    }
    if (r?.ran && r.value) return r.value;
    if (i < tries) pause(backoffMs * i);
  }
  return null;
}

/**
 * The quick gates bound to the delivered tip. The track's RESULT line (`gates=OK`) and its own gate rows in the time
 * log are informational only: what counts is a green, clean run of every quick gate on exactly the branch tip, recorded
 * by gates.mjs for the orchestrator (lib/gateEvidence.js). When the store has one for this tip (an earlier receive, no
 * new commits since), nothing runs. Otherwise receive runs `gates.mjs --quick --evidence` in the track's worktree (the
 * one with the branch checked out; --done-cwd overrides) and reads the evidence that run recorded.
 * Reuse needs ALL of: the same sha, the setup hash of the CURRENT gate config (lib/gateEvidence.js setupHash, so a
 * changed gate setup runs again on the same commit) and `writer: "orchestrator"`; a legacy entry (from before those
 * fields) is never reused here. `reuse: false` always runs the gates (prepared for an external attempt, which must never
 * ride on evidence it did not get from this run; no caller passes it yet). The entry read back after the run must be
 * newer than the run's start, so an older entry can never stand in for a run that recorded nothing.
 * Refused (exit 1, nothing changed), as for the done command: no worktree has the branch, the worktree is not at the
 * branch tip, or it has uncommitted tracked changes (a green run would then not be bound to the tip).
 * A red run that was tampered carries `tampered` (the reason): ravenseat receive stops for the owner instead of a fix round.
 * A green entry with `flaky` (lib/trackFlaky.js: red, then green on gates.mjs's rerun on the same commit) is green; the
 * record gets `flaky` and `flaky_times` (withFlaky), the FLAKY lines are printed, and a fresh run files the finding.
 * @returns {{ status: 'off' } | { status: 'green'|'red', record: object, tampered?: string, check?: { run: object, file: string } }}
 */
export function receiveGates(o, { branch, scratch, reuse = true, step = 'receive', pin = null, seen = null }) {
  const GE = require('./lib/gateEvidence.js');
  const DC = require('./lib/doneCheck.js');
  // RECEIVE-SNAPSHOT-1: receive's pinned tip; merge reads the branch now.
  const tip = tipFor(branch, pin?.tip);
  // GL-6: the track's own list (gates.byClass by its class, raised to D+ on a protected path; else gates.quick).
  const pick = trackGates(o, { tip });
  const commands = pick.commands;
  if (!commands.length) return { status: 'off' };
  const storeFile = GE.storeFile(FOLDER);
  // Only the orchestrator's own entries for this exact control setup (legacy: false), see the comment above.
  const trust = { setupHash: GE.setupHash(CONFIG.gates), legacy: false };
  // GATE-PATHS-WIRE-1: the rows with their paths and the track's changed files, so a path-skipped row can count.
  const query = trackEvidenceQuery(pick, tip);
  const known = reuse
    ? GE.latest(GE.readStore(storeFile).entries, { sha: tip, kinds: ['quick', 'full'], ...query, ...trust })
    : null;
  if (known?.ok === true) {
    const covered = GE.coverageLine(known);
    console.log(`Gates green at ${String(tip).slice(0, 12)} (${known.kind}, ravenseat's own run at ${known.time}${covered ? `, ${covered}` : ''}); not run again.`);
    // The finding was filed by the receive that ran it; the lines say it again.
    const record = withZeroTests(
      withFlaky(
        o,
        { ok: true, kind: known.kind, tip, at: new Date().toISOString(), ran: false, evidence_at: known.time, evidence_id: known.id },
        known,
        { storeFile },
      ),
      known,
    );
    return { status: 'green', record };
  }
  const cwd = trackCwd(branch, tip, seen);
  if (seen) seen.list = null; // the gate run below can change the worktrees
  if (!cwd || !fs.existsSync(cwd))
    die(
      `${o.id}: the quick gates cannot run: no worktree has ${branch} checked out${cwd ? ` (${cwd} is gone)` : ''}. ` +
        `receive runs them itself on the delivered tip (the track's RESULT gates= is not evidence). Check the branch out ` +
        `in a worktree (git worktree add <folder> ${branch}, then prepare-track for the shared links) and run receive ` +
        'again with --done-cwd <folder>. Nothing changed.',
    );
  // RECEIVE-SNAPSHOT-1: a branch that moved since receive pinned it is a superseded receive, not a worktree problem.
  stopOnMovedPin(o.id, pin);
  const at = spawnSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const head = at.status === 0 ? (at.stdout ?? '').trim() : '';
  if (head !== tip)
    die(
      `${o.id}: ${cwd} is at ${head.slice(0, 12) || '?'}, not at the tip of ${branch} (${String(tip).slice(0, 12)}); the ` +
        'gates must run on the delivered commit. Check the branch out there and run receive again. Nothing changed.',
    );
  const dirty = spawnSync('git', ['-C', cwd, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' });
  if (dirty.status !== 0)
    die(`${o.id}: git status failed in ${cwd} (exit ${dirty.status ?? dirty.error?.code}); the gates must run on a checkout that is known clean. Nothing changed.`);
  if ((dirty.stdout ?? '').trim())
    die(
      `${o.id}: ${cwd} has uncommitted tracked changes; a gate run there would not be bound to ${branch} at ` +
        `${String(tip).slice(0, 12)}. Commit them on the branch (then the tip moves) or discard them, and run receive ` +
        'again. Nothing changed.',
    );
  const folder = scratch ?? FOLDER;
  fs.mkdirSync(folder, { recursive: true });
  const logFile = path.join(folder, `gates-${step}-${o.id}.log`);
  // Why it runs: only ravenseat's own green run on exactly this tip and gate setup is reused; a track's own run in its
  // worktree never records evidence (lib/gateEvidence.js), however green it was.
  if (reuse)
    console.log(
      `No green run of ravenseat's own on ${String(tip).slice(0, 12)} with the current gate setup (a track's own run is ` +
        `never evidence), so ${step} runs the quick gates now.`,
    );
  // HF-7 (flow audit 12.12): after a fix round the branch was gated before at review_sha; only the fix round's changes
  // are new. When review_sha is an ancestor of the tip, the gate picks from review_sha..tip. It still records a plain
  // quick entry for the tip, which a later merge may reuse: that is meant, since review_sha itself had a trusted green
  // quick run (reviewedBase) and the fix round's changes were picked on top of it.
  // TEST-EFF-2: the base comes from the track's plan (trackPlan), the one receive's probe used, so both judge one base.
  const plan = trackPlan(o, { tip, cwd });
  const reviewed = plan.reviewed;
  const deltaArgs = reviewed ? ['--track-base', reviewed, '--track-tip', tip] : [];
  const classed = Boolean(pick.type) || require('./lib/gateClass.js').byClassOn(CONFIG.gates);
  const planned = planPhrase(plan);
  console.log(`GATES (${step}) for ${o.id} in ${cwd}: ${commands.join(' ; ')}  (the quick gates, ravenseat's own run${classed ? `; ${require('./lib/gateClass.js').line(pick)}` : ''}${reviewed ? `; only the changes since the last review at ${reviewed.slice(0, 12)}` : ''}${planned ? `; ${planned}` : ''})`);
  // gates.mjs reads the lists from the config itself, so a type goes by its name (lib/gateClass.js readArg).
  const classArgs = classed && pick.cls ? ['--class', pick.type ? require('./lib/gateClass.js').classArg(pick, CONFIG.gates) : pick.cls] : [];
  const t0 = Date.now();
  const capMs = gateChildTimeoutMs(require('./lib/gateBudget.js').capSec(CONFIG, BASE_SETUP.timeoutSec));
  const r = spawnCapped(
    process.execPath,
    [
      path.join(HERE, 'gates.mjs'),
      '--quick',
      '--evidence',
      '--cwd',
      cwd,
      '--track',
      o.id,
      '--log',
      logFile,
      '--timeout-sec',
      String(BASE_SETUP.timeoutSec),
      '--dynamic-budget',
      ...deltaArgs,
      ...classArgs,
    ],
    { cwd, encoding: 'utf8', env: process.env, maxBuffer: 1 << 26 },
    capMs,
  );
  const durationSec = Math.round((Date.now() - t0) / 100) / 10;
  // LH-7: a gates.mjs that outlived its budget and the gate-queue wait gave no verdict on the tip: nothing is recorded.
  if (r.timedOut)
    die(`${o.id}: ${cappedLine(`the quick gates (${step})`, capMs)} No status changed; run ${CLI} ${step} ${o.id} again.`);
  // Mode "warn": the gates' own output is only shown when they are red, so what the run left behind is said here.
  if (GB.mode() === 'warn') GB.stopDetail(FOLDER, GIT_ROOT, { ravenseat: CLI });
  // RECEIVE-SNAPSHOT-1: a commit during the run: the result is about a tip that is no longer the delivery.
  stopOnMovedPin(o.id, pin);
  // Written by THIS run (not before it started; a second of slack for the clock's resolution), or none.
  // GATE-PATHS-WIRE-1: this run skipped by the diff from the plan's base (review_sha after a fix round), so its entry is
  // matched with that diff; the reuse above stays on the whole BASE...tip diff (stricter).
  const runQuery = plan.base ? trackEvidenceQuery(pick, tip, { base: plan.base }) : query;
  const ownEntry = () => {
    const found = GE.latest(GE.readStore(storeFile).entries, { sha: tip, kinds: ['quick'], ...runQuery, ...trust });
    return found && Date.parse(found.time) >= t0 - 1000 ? found : null;
  };
  // FR-111/FR-113: a green exit whose entry the plain read missed (another receive's write was renaming the store or
  // its run files at that moment) is read again under the evidence lock before the run is discarded.
  const entry = r.status === 0 ? settledEntry(ownEntry, { withLock: (fn) => GE.withStoreLock(storeFile, fn, { waitMs: EVIDENCE_REREAD_WAIT_MS }) }) : ownEntry();
  // What the run covered, in a short phrase (lib/gateEvidence.js coverageLine): a sha does not name everything it saw.
  const covered = GE.coverageLine(entry);
  // The run's own result and its recorded evidence must agree; a green exit without an entry (a commit during the run,
  // or the store could not be written) is no evidence.
  if (r.status === 0 && entry?.ok === true) {
    console.log(`Gates GREEN at ${String(tip).slice(0, 12)} (${durationSec} s), recorded as evidence for that commit${covered ? `; ${covered}` : ''}.`);
    // Ignored files or a shared folder from another lockfile in a run in place: the one hint (lib/gateClean.js).
    const cleanHint = require('./lib/gateClean.js').hint(entry, require('./lib/gateClean.js').setup(CONFIG));
    if (cleanHint) console.log(cleanHint);
    const record = withZeroTests(
      withFlaky(
        o,
        { ok: true, kind: 'quick', tip, at: entry.time, ran: true, duration_s: durationSec, evidence_id: entry.id },
        entry,
        { storeFile, file: true },
      ),
      entry,
    );
    return { status: 'green', record };
  }
  // A gate command that changed tracked files (gates.mjs): the run says which, so the owner hears the cause.
  const notClean = r.status === 0 ? /^NOT CLEAN: .*$/m.exec(`${r.stdout ?? ''}`)?.[0] : null;
  if (notClean) die(`${o.id}: ${notClean} Nothing changed in the queue.`);
  if (r.status === 0)
    die(
      `${o.id}: the quick gates exited green but left no evidence for ${String(tip).slice(0, 12)} (did the branch move ` +
        `during the run, or could ${storeFile} not be written?). Run receive again. Nothing changed.`,
    );
  let text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  try {
    text = fs.readFileSync(logFile, 'utf8');
  } catch {
    /* no log file: the output */
  }
  const tampered = gatesTamperReason({ id: o.id, since: t0 });
  // Only the tail goes into the fix brief (as for the done command: a secret printed early is not copied around).
  const tail = DC.tailOf(text, DC.doneCheckSetup(CONFIG).tailLines);
  const file = path.join(folder, `gates-${o.id}.md`);
  const word = failedRunWord({ exit: r.status, log: text, evidence_id: entry?.id });
  fs.writeFileSync(
    file,
    [
      `# Quick gates for ${o.id} at ${String(tip).slice(0, 12)}: ${word} (exit ${r.status ?? '?'})`,
      '',
      `- Commands: ${commands.map((c) => `\`${c}\``).join(', ')}`,
      `- Where: ${cwd} (ravenseat ${step}'s own run; the track's RESULT line is not evidence)`,
      '',
      `The last ${tail.length} line(s) of the output:`,
      '',
      '~~~~',
      ...tail,
      '~~~~',
      '',
    ].join('\n'),
  );
  console.log(`Gates ${word} at ${String(tip).slice(0, 12)} (exit ${r.status ?? '?'}, ${durationSec} s)${covered ? `; ${covered}` : ''}.`);
  if (entry?.tampered)
    console.log(`TAMPERED: ${entry.tamper_reason ?? 'the evidence store changed during the run'}. ${require('./lib/gitExecSurface.js').INSPECT}.`);
  return {
    status: 'red',
    record: {
      ok: false, kind: 'quick', tip, at: new Date().toISOString(), ran: true, exit: r.status, duration_s: durationSec, file,
      ...(entry?.id ? { evidence_id: entry.id } : {}),
    },
    ...(tampered ? { tampered } : {}),
    check: { run: { tail, exit: r.status }, file },
    // Kept in memory only (never written to the task): "the gate cannot run" reads the per-command sections.
    log: text,
    commands,
  };
}

/** What receiveGates calls a run that was not green: NOT COMPLETED when it gave no verdict (waitGaveUp), else RED. */
export function failedRunWord({ exit, log, evidence_id = null }) {
  return waitGaveUp({ record: { exit, evidence_id }, log }) ? 'NOT COMPLETED' : 'RED';
}

/**
 * "The gate cannot run" (lib/gateBroken.js, gates.brokenVerdict, default on): a red quick gate whose own first program
 * is missing on the tip, and the same command fails the same way on the base (the main checkout, a short budget, the
 * scrubbed environment). The verdict, with `resolved` when the owner has answered its question, or null.
 */
export function brokenGate(o, gateCheck) {
  const GBR = require('./lib/gateBroken.js');
  if (!GBR.on(CONFIG) || !gateCheck?.log) return null;
  const GE = require('./lib/gateEvidence.js');
  // A clean copy that could not be set up (gates.runner clean, lib/gateClean.js): no gate command ran, so there is no
  // base to compare with. The question id also carries the clean setup, so changing it forgets the verdict.
  const setupReason = GBR.setupRed(gateCheck.log);
  if (setupReason) {
    const hash = require('./lib/gateClean.js').verdictHash(GE.setupHash(CONFIG.gates), CONFIG);
    const v = GBR.setupVerdict({ id: o.id, reason: setupReason, setupHash: hash });
    return { ...v, resolved: (read().resolved ?? []).includes(v.question) };
  }
  const found = GBR.candidates(gateCheck.log, gateCheck.commands);
  if (!found.length) return null;
  const TR = require('./lib/treeRun.js');
  const spawn = require('./lib/gateEnv.js').trackCodeSpawn(process.env, { storeFile: GE.storeFile(FOLDER), root: CONFIG.root });
  const baseRuns = {};
  for (const c of found) {
    console.log(`The gate's program \`${c.program}\` was not found; checking the base (${GIT_ROOT}) for the same: ${c.command}`);
    const timeoutMs = GBR.BASE_CHECK_SEC * 1000;
    // The process guard's meta (lib/processGuard.js): register and lower priority; a run in the main checkout has no track.
    const meta = require('./lib/processGuard.js').metaFor(CONFIG, { folder: FOLDER, kind: 'base', maxMs: timeoutMs, command: c.command });
    const r = TR.runBounded(c.command, { cwd: GIT_ROOT, timeoutMs, spawn, meta });
    baseRuns[c.command] = { exit: r.status ?? null, output: `${r.stdout ?? ''}${r.stderr ?? ''}`, timedOut: !!r.timedOut };
  }
  const v = GBR.verdict({ id: o.id, found, baseRuns, setupHash: GE.setupHash(CONFIG.gates) });
  if (!v) {
    console.log('The base runs it, so the missing program is the track\'s change: a fix round as usual.');
    return null;
  }
  return { ...v, resolved: (read().resolved ?? []).includes(v.question) };
}

/**
 * The flaky part of a green gate record (lib/trackFlaky.js): `flaky` from the trusted evidence entry and `flaky_times`,
 * how often each command has been flaky on this track (this run included, it is in the store). Prints the FLAKY lines;
 * `file: true` (a fresh run, not a reused entry) also files the finding per command (cli/baseHealth.mjs fileFlaky, the
 * base gate's title, so it is deduplicated on the command). The record unchanged when the entry has no `flaky`.
 */
/**
 * "Green, but no tests ran" (lib/zeroTests.js, GS-1): the evidence entry's zero_tests on the green record as
 * `zeroTests` (which gate: the entry's kind, quick or full). The record as it was when there are none.
 * LR-1: the entry's `tests_seen` goes on the record as a number, or null (unknown: an older entry or an unrecognised
 * runner); lib/controls.js lightReviewReasons keeps the light review on for anything but a positive count.
 */
function withZeroTests(record, entry) {
  const ZT = require('./lib/zeroTests.js');
  const list = ZT.clean((Array.isArray(entry?.zero_tests) ? entry.zero_tests : []).map((z) => ({ ...z, gate: entry.kind })));
  const counted = { ...record, tests_seen: Number.isInteger(entry?.tests_seen) && entry.tests_seen >= 0 ? entry.tests_seen : null };
  return list.length ? { ...counted, zeroTests: list } : counted;
}

function withFlaky(o, record, entry, { storeFile, file = false }) {
  const flaky = Array.isArray(entry?.flaky) ? entry.flaky : [];
  if (!flaky.length) return record;
  const TF = require('./lib/trackFlaky.js');
  const GE = require('./lib/gateEvidence.js');
  const entries = GE.readStore(storeFile).entries;
  const out = {
    ...record,
    flaky,
    flaky_times: Object.fromEntries(flaky.map((c) => [c, Math.max(1, TF.timesOnTrack(entries, { track: o.id, command: c }))])),
  };
  const finding = file
    ? fileFlaky({
        commands: flaky,
        tip: record.tip,
        causeId: o.id,
        source: `track gate of ${o.id}`,
        row: false,
        detail:
          `Red, then green on a rerun on the same commit ${record.tip} (the quick gates of ${o.id} at ravenseat receive). ` +
          'Counted as green. Make the command deterministic or take it out of the gate.',
      })
    : null;
  for (const l of TF.summaryLines(o.id, out, { finding })) console.log(l);
  return out;
}
