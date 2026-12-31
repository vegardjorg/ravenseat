// =============================================================
// autoReceiveStart.js: starts the automatic receive of a delivery when its builder ends (RECEIVE-STOP-1).
//
// Why: a track's end wakes the orchestrator before the next pulse, so it ran `ravenseat receive` by hand (a main-session
// turn per delivery). Two places know that a builder has ended, and both ask here, with one rule:
//   - Claude Code's SubagentStop hook (hook-time.mjs), for a track that is an agent of the session: autoReceiveFromStop;
//   - the runner of a builder Ravenseat started itself (client-runner.mjs), after its finish file is written:
//     autoReceiveFromRun (CDX-AUTO-RECEIVE-1). Without it a builder on another host held its slot until someone ran receive.
//
// When track-result.md has a RESULT line with status=DONE or PARTIAL and autonomy.transitions is safe or full, one detached
// child (`node hook-time.mjs --auto-receive <id>`) runs the pulse's own auto-receive step (cli/pulse/act.mjs autoReceiveStep:
// its auto-transitions.lock, its once-memory in auto-transitions.json, its receiveDoubt checks and its wait-mode receive
// run), never inline: the caller returns at once. A held receive lock (a pulse in its auto steps), a receive that runs or is
// claimed for the task (a hand receive), a held task, a RED report, a head that is not the branch tip, a non-track agent or
// autonomy off start nothing. Nor does anything on a host that ends a run with its command (lib/waitMode.js endsWithCommand).
// The child logs its decision as autonomy step `receive` with session `subagent-stop` for both callers.
//
// A start that is skipped for a queue track with autonomy on leaves its reason in <runs>/stop-receive-<id>-<ms>.log, where
// a start keeps its output (noteSkip); hook-context.mjs gives it to the session with the track's report.
//
// The queue is the one of the main checkout the process stands in. The runner has no QUEUE_ variable (lib/outsideEnv.js), so
// it finds a data folder elsewhere through dataFolder in the project's config; one named only by QUEUE_FOLDER it does not
// find, and then it starts nothing.
//
// Tested in tests/orchestrator/lib/__tests__/hookTimeAutoReceive.test.ts and tests/orchestrator/__tests__/clientRunner.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The script the detached child runs. */
const HOOK_TIME = path.join(__dirname, '..', 'hook-time.mjs');
/** lib/autonomy.js LOCK_FILE (not exported there): the lock autoReceiveStep takes. */
const AUTO_LOCK_FILE = 'auto-transitions.lock';
const dataFolder = () => require('./queueConfig.js').dataFolder();

/**
 * Whether a builder's end may start the detached auto-receive. Pure.
 * @param {{ agentType?: string|null, trackId?: string|null, task?: object|null, reportText?: string|null,
 *   mode?: string|null, lockHeld?: boolean, receiving?: Iterable<string>, held?: boolean, branch?: string,
 *   tip?: string|null, mtimeMs?: number }} f tip: the head of `branch`, null when git did not give it
 * @returns {{ start: boolean, reason: string|null }}
 */
function stopReceiveDecision(f = {}) {
  const no = (reason) => ({ start: false, reason });
  const types = require('./contextGuard.js').TRACK_AGENT_TYPES;
  if (!f.agentType || !types.has(f.agentType)) return no('not a track agent');
  if (f.mode !== 'safe' && f.mode !== 'full') return no(`autonomy.transitions ${f.mode || 'off'}`);
  if (!f.trackId || !f.task || f.task.id !== f.trackId) return no('no queue task for this agent');
  if (!['running', 'review'].includes(f.task.status)) return no(`the task is ${f.task.status ?? 'without a status'}`);
  if (f.held) return no('the task is held');
  const r = require('./logic/results.js').parseResult(f.reportText ?? '');
  if (!r) return no('no RESULT line in track-result.md');
  if (!['DONE', 'PARTIAL'].includes(r.status)) return no(`status=${r.status ?? 'missing'}`);
  // A RED report (or no gate word) is never received by itself: the same set as lib/autonomy.js GATES_OK.
  if (!['TARGETED', 'OK'].includes(String(r.gates ?? '').toUpperCase())) return no(`gates=${r.gates ?? 'missing'}`);
  if (f.lockHeld) return no('the receive lock is held (a pulse runs its automatic steps)');
  const AU = require('./autonomy.js');
  if (new Set(f.receiving ?? []).has(f.trackId)) return no(AU.RECEIVE_CLAIMED);
  // The child asks the same with the queue read again. Asked here too when the tip is known, since only a refusal made
  // before the session gets the report can be told with it.
  const doubt = f.tip ? AU.receiveDoubt(f.task, { status: r.status, line: f.reportText, branch: f.branch, tip: f.tip, mtimeMs: f.mtimeMs }) : null;
  return doubt ? no(doubt) : { start: true, reason: null };
}

/** The line that says why a start did not happen, as lib/pulseWake.js receiveNote reads it from the start's log. Pure. */
const skipLine = (id, reason) => `auto-receive ${id}: did not start: ${String(reason).split('\n')[0]}`;

/** Leaves the reason of a skipped start where a start leaves its log. */
function noteSkip({ id, reason }, { runs, now = Date.now() }) {
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, `stop-receive-${id}-${now}.log`), `${skipLine(id, reason)}\n`);
}

/**
 * Why the child started no receive, or null when it did: from its `receive` decision (cli/pulse/act.mjs DECISIONS), else
 * from the line autoReceiveStep gave instead of deciding (a held lock, a state file that does not parse). Pure.
 */
function childSkipReason({ decision = null, lines = [] } = {}) {
  if (decision?.kind === 'receive' && decision.outcome === 'started') return null;
  const own = String(lines[0] ?? '').replace(/^\(auto receive: /, '').replace(/; the RECEIVE lines stay\)$/, '');
  return decision?.reason ?? decision?.outcome ?? (own || 'no new report was found');
}

/** True while <folder>/auto-transitions.lock exists and is younger than lib/autonomy.js LOCK_STALE_MS. */
function receiveLockHeld(folder, { now = Date.now(), staleMs = require('./autonomy.js').LOCK_STALE_MS } = {}) {
  try {
    return now - fs.statSync(path.join(folder, AUTO_LOCK_FILE)).mtimeMs < staleMs;
  } catch (e) {
    return e?.code !== 'ENOENT'; // fail closed: a lock that cannot be read counts as held
  }
}

/**
 * The detached child's arguments after node (cicd-RV95 L3): hook-time.mjs, --auto-receive <id> and, when known,
 * --scratchpad <root>. Pure; autoReceiveIdOf reads them back.
 */
function autoReceiveArgs({ id, scratchpad = null, script = HOOK_TIME } = {}) {
  return [script, '--auto-receive', String(id), ...(scratchpad ? ['--scratchpad', scratchpad] : [])];
}

/** The task id the child runs for (the word after --auto-receive), or null when the argument is absent. Pure. */
function autoReceiveIdOf(argv = process.argv) {
  const i = argv.indexOf('--auto-receive');
  if (i < 0) return null;
  const id = argv[i + 1];
  return typeof id === 'string' && id && !id.startsWith('--') ? id : '';
}

/**
 * Starts the detached `--auto-receive <id>` child (AUTORECEIVE-CWD-1). Its output and any start error go to one log
 * file in the runs folder. A spawn error (thrown at once or emitted later as 'error') is one line in that log, never a
 * throw into the caller. Returns the log path. `spawnFn` is a test double's seam.
 * @param {{ id: string, scratchpad?: string|null, cwd: string }} what
 * @param {{ runs: string, spawnFn?: Function, now?: number }} o
 */
function startAutoReceive({ id, scratchpad = null, cwd }, o) {
  return startChild({ name: `auto-receive ${id}`, file: `stop-receive-${id}`, args: autoReceiveArgs({ id, scratchpad }), cwd }, o);
}

/** The one detached start of hook-time.mjs's children: `name` leads an error line, `file` the log's name in the runs folder. */
function startChild({ name, file, args, cwd }, { runs, spawnFn = require('node:child_process').spawn, now = Date.now() }) {
  fs.mkdirSync(runs, { recursive: true });
  const logPath = path.join(runs, `${file}-${now}.log`);
  const note = (e) => {
    try {
      fs.appendFileSync(logPath, `${name}: spawn error in ${cwd}: ${String(e?.message ?? e).split('\n')[0]}\n`);
    } catch {
      // error-ignored: the log line is the only report; a hook must never stop on it
    }
  };
  const log = fs.openSync(logPath, 'a');
  try {
    const HW = require('./hideWindows.cjs');
    const child = spawnFn(process.execPath, args, HW.hiddenStart({ cwd, detached: true, stdio: ['ignore', log, log], env: process.env, windowsHide: true }));
    child?.on?.('error', note);
    child?.unref?.();
  } catch (e) {
    note(e);
  } finally {
    fs.closeSync(log);
  }
  return logPath;
}

/** The real facts and the detached start; a test passes its own. Exported for the test of `report`. */
function stopReceiveDeps() {
  return {
    // AUTORECEIVE-CWD-1: the child runs in the main checkout. From a track worktree the pulse's receive step returns
    // early (act.mjs fromTrackWorktree), so a SubagentStop whose cwd is a worktree would receive nothing.
    main: () => require('./projectRoot.js').roots().main,
    mode: () => require('./autonomy.js').modeOf(require('./queueConfig.js').config()),
    queue: () => require('./hookQueueRead.js').queueOf(dataFolder()),
    // SCRATCH-OUT-TEMP: a task in the default scratchpad has its result in the temp work root until it is copied.
    report: (task) => {
      const SCR = require('./scratchRoots.js');
      const at = { folder: dataFolder(), gitRoot: process.env.QUEUE_GIT ?? require('./queueConfig.js').config().root };
      const roots = SCR.withWorkRoot([task.scratchpad, process.env.QUEUE_SCRATCHPAD], at);
      // A run Ravenseat launches has an attempt that names its report (<id>/<attempt>/track-result.md): only that one counts.
      const attempt = require('./logic/attempt.js').current(task);
      const { report } = require('./logic/resume.js').findTrackReport(task.id, roots, undefined, undefined, attempt);
      // The receive gets the scratchpad itself (--scratchpad is the folder's parent), never the work root.
      const work = SCR.tempRunFolder({ ...at, make: false });
      return report && { ...report, folder: SCR.moved(report.folder, work, SCR.defaultScratch(at.folder)) ?? report.folder };
    },
    lockHeld: () => receiveLockHeld(dataFolder()),
    receiving: () => require('./stuckSweep.js').receiveClaimIds(dataFolder()),
    held: (task) => Boolean(require('./logic/base.js').holdOf(task)),
    runsEnd: () => require('./waitMode.js').endsWithCommand(dataFolder()),
    // One git call with a short limit: the hook must not hold the agent. No answer is null, and then the child asks.
    tip: (branch) => {
      const r = require('node:child_process').spawnSync('git', ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], {
        cwd: process.env.QUEUE_GIT ?? require('./queueConfig.js').config().root, encoding: 'utf8', timeout: 5000, windowsHide: true,
      });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    skip: (what) => noteSkip(what, { runs: require('./waitMode.js').runsFolder(dataFolder()) }),
    start(what) {
      startAutoReceive(what, { runs: require('./waitMode.js').runsFolder(dataFolder()) });
    },
  };
}

/** The scratchpad a report's folder is in: the folder above `<id>` or `<id>-r<N>`, also for an attempt's own folder in it. Pure. */
function scratchpadOf(folder, id) {
  if (!folder) return null;
  const round = require('./logic/resume.js').trackFolderRound;
  const own = [folder, path.dirname(folder)].find((f) => round(path.basename(f), id) != null);
  return path.dirname(own ?? folder);
}

/**
 * The step at a track's end: decides from cheap reads and, when it may, starts ONE detached child (`--auto-receive <id>`)
 * that runs autoReceiveStep. A skipped start of a task in the queue leaves its reason (`skip`). Returns the decision (with
 * `started`). Never throws.
 * @param {{ agent: { type?: string|null }, cwd?: string|null }} input the hook payload (core names)
 * @param {{ trackId?: string|null, deps?: object }} o
 */
function autoReceiveFromStop(input, { trackId = null, deps = null } = {}) {
  let d = null;
  let known = null; // the task's id, once the queue has it
  const skipped = (reason) => {
    try {
      if (known) d.skip?.({ id: known, reason });
    } catch {
      // error-ignored: the note is advice; the pulse still names the delivery
    }
    return { start: false, reason, started: false };
  };
  try {
    d = deps ?? stopReceiveDeps();
    const agentType = require('./projectRoot.js').bareAgentType(input?.agent?.type) ?? null;
    const base = { agentType, trackId, mode: d.mode() };
    // The cheap refusals first (agent type, autonomy, a track id): no queue or report read for a reviewer or with
    // autonomy off. The placeholder task and report only let those three checks speak.
    const first = stopReceiveDecision({ ...base, task: { id: trackId, status: 'running' }, reportText: 'RESULT status=DONE gates=OK' });
    if (!first.start) return { ...first, started: false };
    // rounds: a fix round's transcript names "X-r2"; the task is X.
    const task = require('./hookQueueRead.js').taskOf(d.queue(), trackId, { rounds: true });
    const id = task?.id ?? trackId;
    known = task?.id ?? null;
    // AGY-WAIT-FOREGROUND-1: a detached receive would end with the caller there; the pulse's RECEIVE line names the command.
    if (d.runsEnd?.()) return skipped(`${require('./waitMode.js').NOT_DETACHED}, so the orchestrator runs receive`);
    const report = task ? d.report(task) : null;
    const branch = task?.branch ?? require('./logic/base.js').queueBranch(id);
    const verdict = stopReceiveDecision({
      ...base,
      trackId: id,
      task,
      reportText: report?.text ?? null,
      held: task ? d.held(task) : false,
      lockHeld: d.lockHeld(),
      receiving: d.receiving(),
      branch,
      tip: report ? (d.tip?.(branch) ?? null) : null,
      mtimeMs: report?.mtimeMs,
    });
    if (!verdict.start) return skipped(verdict.reason);
    // The main checkout, never the hook's cwd (a track worktree there makes the child's receive step a no-op).
    let main = null;
    try {
      main = d.main?.() || null;
    } catch {
      main = null; // error-ignored: no main tree resolved; the hook's cwd is the last resort
    }
    d.start({ id, scratchpad: scratchpadOf(report?.folder, id), cwd: main || input?.cwd || process.cwd() });
    return { ...verdict, started: true };
  } catch (e) {
    return skipped(`error: ${String(e?.message ?? e).split('\n')[0]}`);
  }
}

/**
 * The same step at the end of a builder Ravenseat runs itself: `record` is what its finish file says (lib/clientRunner.js
 * runBuilder). Only a run that is done, or that ended with a report not DONE (`partial`: the report's own line then
 * decides), starts one; no other does, also with a report that says DONE. Never throws, so a receive that cannot start
 * leaves the run as it is, and `wait` and the pulse name it.
 * @param {{ done?: boolean, outcome?: string, task_id?: string }|null} record
 * @param {{ deps?: object }} [o]
 */
function autoReceiveFromRun(record, { deps = null } = {}) {
  if (record?.done !== true && record?.outcome !== 'partial') return { start: false, reason: `the run is not done (${record?.outcome ?? 'no record'})`, started: false };
  return autoReceiveFromStop({ agent: { type: 'track' } }, { trackId: record.task_id, deps });
}

module.exports = {
  stopReceiveDecision,
  skipLine,
  noteSkip,
  childSkipReason,
  receiveLockHeld,
  autoReceiveArgs,
  autoReceiveIdOf,
  startAutoReceive,
  startChild,
  stopReceiveDeps,
  autoReceiveFromStop,
  autoReceiveFromRun,
};
