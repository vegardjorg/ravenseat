#!/usr/bin/env node
// =============================================================
// gates.mjs: runs the project's gates (config().gates.quick or .full from queue.config.json) in order.
//
// WHY: tracks and the orchestrator must check the work the same way whatever the project. Which commands are
// gates (type check, lint, tests, custom checks) is the project's business and lives in queue.config.json, not here.
//   --quick  what tracks run before delivery (quick checks).
//   --full  what the orchestrator runs after merge and before a batch push (everything). Its level (lib/fullLevel.js,
//           LOCAL-RISK-1): standard, or thorough (RAVENSEAT_FULL_E2E=1 for the commands) on a LARGE push batch or with
//           --thorough; one FULL LEVEL line says which and why.
//   --delta  (DP-1, gates.deltaProof, default on) the push proof for a tip T where only tests and docs changed since the
//            newest first-parent ancestor A with a full run, when that run is green (lib/gateEvidence.js deltaPlan; a red
//            newer run is never stepped over, dp1 r1 #11): the classification of A..T
//            comes from git (lib/deltaClass.js readDelta; anything but tests and docs refuses with the reasons, run
//            --full then), then the QUICK gate commands run with QUEUE_GATE_BASE=A (scripts/test-changed.mjs --gate
//            runs the changed tests and the doc readers; a project whose quick gate runs the whole suite runs it), and
//            a `delta` evidence entry is recorded on T with base A, the commands, tests_seen and clean_after (git status,
//            untracked included, and HEAD unchanged by the run). Green needs more than 0 tests and a clean tree after.
//            Only where evidence is recorded (the main checkout or --evidence); a track's own run refuses. Never a
//            clean copy and never the gate queue (a small run). The push check reads it through pushProof.
//   {base}   (base1, gates.targeted, default on) a gate command may hold `<flag> {base}`, e.g. `npx vitest run --changed
//            {base} --passWithNoTests`: in a --quick or --delta run with QUEUE_GATE_BASE set it is that sha (40 hex
//            only), otherwise (and always in --full) the command runs without that part, the whole suite (baseCommand).
//
// Progress (DP-4, always on since SETTINGS-CUT-B; owner 05.12: a 36-minute full run showed nothing until the end): a --full
// run first prints the median time of the last green full runs in the time log (when there are any), and a gate
// command that runs longer than a minute prints one "still running, N min: <command>" line per minute in the main
// checkout on a terminal, per 5 minutes in a track's worktree or when stdout is not a terminal (those lines go into an
// agent's context). Nothing else changes, and
// the lines are not written to the --log file. QUEUE_GATE_MINUTE_MS shortens the minute for the tests only.
//
// Runs in process.cwd() when it is the project root or a worktree of the project (a track checks its own
// worktree), otherwise in the project root. Each gate is a shell command; it is green when the exit code is 0.
//
// Output: one line per gate (GREEN/RED + duration, and the first error line for red ones) and a final line.
// Exit 0 when all are green (or no gates are set up), 1 otherwise, and 4 (NOT RUN) for a track's own --quick/--full run
// where a command ran nothing on purpose and nothing was red (GT-1 item 4, see "NOT RUN" at the run loop), and 3 (NOT
// COMPLETED) when the no-progress watchdog stopped a command (STALLED: no output and no child CPU for
// gates.noProgressMin) and nothing else was red (RV-GWD, see STALL_EXIT).
//   --log <file>  writes the whole output of each gate to the file (for debugging without filling the context).
//   --timeout-sec <n>  (--quick/--full) one time budget for the whole list; a gate over it is red (ravenseat merge passes the
//                 base gate's budget when the quick gates are the base gate, lib/baseHealth.js). GQ-1: the budget starts
//                 when the run is asked for, so a wait for the gate queue or the evidence lock counts against it. Every
//                 wait also ends at gateQueue.maxWaitMin; a wait that gives up ends the run NOT COMPLETED (exit 3: no
//                 gate command ran, no evidence, never red), naming who held it.
//                 Without it, a run in a track's worktree gets gates.timeoutSec (null = baseGate.timeoutSec, 0 = none);
//                 the main checkout has no budget unless one is passed.
//   --dynamic-budget  (GT-1, --quick) the budget above is the floor: a command that prints its pick (scripts/test-changed.mjs
//                 --gate: `<n> of <total> test files` or `FULL: <why>`) gets the pick x the p90 seconds per file of the
//                 test run log, or the full-suite budget for FULL, up to gates.budgetCeilingSec (lib/gateBudget.js); one
//                 GATE BUDGET line says it before the tests start. Without --timeout-sec it applies anyway; never with the
//                 owner's gates.timeoutSec, and gates.dynamicBudget false turns it off. A caller passing it sizes its own cap
//                 on the child with lib/gateBudget.js capSec.
//
// The gate queue (lib/gateQueue.js, config().gateQueue): a --quick/--full run whose last run of the same kind took at least
// heavyAfterSec waits for a slot shared by the whole machine. One line says who it waits for; the wait goes into the gate
// row as `wait_sec`. Everything a run binds itself to (the HEAD commit, the evidence store's text, the git surface) is read
// after the wait, so a commit or another run's evidence during the wait is not a change during the run. The gate commands
// get QUEUE_GATE_QUEUE=off: one that runs gates.mjs again must not wait for the slot its own parent holds. GQ-1: they also
// get RAVENSEAT_GATE_PARENT (lib/gateQueue.js childMark; not a QUEUE_* name, so it survives a script that drops those):
// a nested gates.mjs never waits for the gate queue, and on a store an ancestor holds it records no evidence (NESTED line).
//
// Free memory (lib/gateLoad.js): sampled at the start, every 30 s and at the end; the lowest value goes into the gate row as
// `min_free_memory_pct`. A red run or a timeout below the load guard's limit prints one line saying it is probably load and
// not the code. It stays red. The gate commands run with an async spawn: a spawnSync would block the sampling timer, the
// signal handlers and so the release of the slot.
//
//   --precheck  the fail-fast precheck a track runs BEFORE the class's full gate: the cheapest checks first, in a fixed
//               order, only on the files changed against baseBranch (`gates.precheck`, with `{changed}`/`{file}`;
//               standard checks when it is not set), and it STOPS at the first red one. One line per check with time
//               and GREEN/RED/SKIP; under a red one the first error lines. Exit 0 green, 1 red, 3 over a check's time
//               budget (gates.precheckBudgetSec), 2 setup error. --json gives the summary as JSON instead of lines;
//               --base <ref> compares against another ref. The logic lives in lib/gatePrecheck.js.
//
// Time log: every run (quick, full or precheck) appends one `gate` row to the time log (config().timeLog; QUEUE_TIME_LOG
// overrides): the kind, the gates that ran and the red ones, the duration, the exit code and `attempt` (the how-many-th
// run of this kind for the task), so reruns can be counted. The task is --track <id> (ravenseat merge passes it) or the branch
// <branchPrefix><id>, otherwise null. The row also has the HEAD commit (`sha`) and `clean` (no uncommitted tracked
// changes) from the start of the run. The row format lives in lib/timeLogRows.js. Writing it never changes the result
// or the exit code (fail open). The time log row is MEASUREMENT ONLY: every agent can append to that file.
//
// Gate evidence (lib/gateEvidence.js): what ravenseat receive, ravenseat merge (the base gate's skip rule) and the push check rely on.
// A --quick/--full run records one entry in <dataFolder>/gate-evidence.json (sha, clean, the commands, green or red) only
// when the orchestrator's side runs it: with --evidence (ravenseat receive and ravenseat merge pass it) or in the MAIN checkout (not a
// linked worktree; the full gate before a batch push). A track's own run in its worktree is never evidence.
// Who writes it: THIS process, the orchestrator's side, and only after every gate command has exited. The gate commands
// load the track's code, so they run as child processes that only report an exit code; they get a scrubbed environment
// (lib/gateEnv.js: no tokens or cloud keys, no variable that points to the data folder or the store) and never the
// store's path on their command line. The entry carries `writer: "orchestrator"` and the `setup_hash` of the configured
// gates. The store's text is read before the first command and compared after the last one; a change during the run
// (a gate command wrote to it) is dropped and the run is recorded RED with `tampered: true` (lib/gateEvidence.js
// recordRun), printed on stderr, and the exit code is 1. This is no OS isolation: see the limits in lib/gateEnv.js.
// What the entry covers (lib/gateCoverage.js, read before the first command): `runner`, the shared links and how many
// untracked and ignored paths the commands could see; a line before the final line says so when evidence was recorded.
//
// Git hooks and config (lib/gitExecSurface.js): a gate command can write the shared .git, and what it plants there runs at
// the orchestrator's next git command with the tokens the gate was scrubbed of. Every --quick/--full run reads the
// effective hooks folder and the config values that run a program before the first command and compares them after the
// last one. A change makes the run red (`tampered: true`, `tamper_reason` naming it, exit 1); nothing is restored, the
// message says what to inspect. This is detection against accidents and simple cheating, not prevention.
// A run that records evidence is also red when they differ from the accepted baseline (lib/gitSurfaceBaseline.js), so an
// evidence entry is never green over a drifted surface and a rerun after a planted hook stays red. A track's own run keeps
// the comparison during the run only: an owner's new hook must not make every track red. The baseline file itself is
// watched in both: a change to it during the run is undone and makes the run red.
// The flaky check (lib/trackFlaky.js, config().gates.flakyRerun, default true): a red --quick/--full run in a track's
// worktree runs ONLY its red commands once more on the same commit. Green then is green with `flaky` in the gate row and
// the evidence entry, a FLAKY line per command and a `flakyGate` row with the track's id; red again, or HEAD moved or the
// tree dirty after the rerun, is red as before. No rerun in the main checkout (the base gate has its own flaky check,
// baseGate.flakyRerun) and none on a tree with uncommitted tracked changes. One rerun at most, never a loop; the tamper
// checks below run after it, so they cover the rerun too.
// The file rerun (rf1, lib/trackFlaky.js filePlan, gates.flakyRerunFiles, default true): in a red --full run, also in the
// main checkout, only the failing test files run once more (the gate command plus the files), in place of the command
// rerun. Green then is green with `flaky` = the commands and `flaky_files` = the files (a FLAKY line per file,
// push-check's FLAKY line, a finding per file in an evidence run, filed after the tamper checks); red again names every
// red file and the command for only them, and the files that did pass this time are still flaky_files. Unknown files,
// a time-out, a dirty tree or more files than gates.flakyRerunMaxFiles (10): no rerun, one line why, the full red stands.
// QUICK-FAIL (FR-26, load review 10.12): a red --quick run gets the same file rerun; where it cannot run, the red stands
// (GL-1: a --quick run gets the command rerun above only when every red command's first run took under 60 s, GL-1b). The
// seconds of any rerun go in the gate row as `rerun_durations`, apart from the first run's `durations` (GL-1). Its summary names every red test file it knows ("Red test files (n): ...", ten, then
// "+N more" and the log) or says "not known", and the result line never shows a line of a red test run's output; the
// command's row in the test run log (scripts/test-runs.mjs) gets failed_files and failed_file_count. Its evidence entry
// stays without failing files.
//
// The database guard (lib/dbGuard.js, opt-in: dbGuard.localOnly): with it on, a probe gate command (pg_prove, supabase
// test db, sqlx test, also through a package.json script) whose database URL or host is not local is not run. It is red
// with one REFUSED line (the host, never the URL), so a probe that writes never reaches a shared database.
//
//   --evidence  record evidence also outside the main checkout (the push guard denies it to queue agents).
//   --merge  (EVLOCK-FAIR-1) this is a merge's gate run (ravenseat merge passes it): first in the evidence lock's line
//            (a merge holds the merge lock, so every other merge waits behind it), then the others by arrival; while it
//            waits it prints an EVIDENCE LOCK heartbeat once a minute, also into its merge's wait-mode output.
//   --cwd <folder>  run in that folder (ravenseat receive: the track's worktree).
//   --in <task-id>  (PERM-2) run in that task's worktree, found as receive finds it (cli/testRun.mjs trackFolder), from any
//            folder of the project, so no `cd` first. Unknown id or no worktree: exit 1 with the reason; with --cwd: exit 2.
//   --clean  (--quick/--full) run the gate commands in a clean copy of the HEAD commit this once, whatever gates.runner
//            says (`ravenseat gates --full --clean`: try clean before switching it on).
//
// The clean copy (lib/gateClean.js, gates.runner clean, off by default): the runs gates.clean.kinds lists (default the
// full gate before merge, ravenseat receive's run on the delivered tip) run their commands in a fresh copy of exactly the
// commit under <dataFolder>/clean-gate, with sharedLinks linked (or installed from the lockfile), and none of the
// worktree's untracked or ignored files except gates.clean.include. A track's own run never uses it. The copy is made
// after the wait in the gate queue and removed when the run ends (links first, never through a link); a red run keeps it
// with gates.clean.keepOnRed. A copy that cannot be set up runs no command: one CLEAN COPY SETUP RED line, exit 1, and
// receive asks the owner through the "gate cannot run" path (lib/gateBroken.js). The evidence line says which runner ran;
// a worktree run that saw ignored files or a shared folder from another lockfile gets one hint about gates.runner clean.
//
//   --class <U|K|D|D+>  (GL-6, --quick only) run gates.byClass's list for that class (lib/gateClass.js), else gates.quick.
// Use: node scripts/orchestrator/gates.mjs --quick|--full [--track <id>] [--log <file>] [--timeout-sec <n> [--dynamic-budget]] [--evidence] [--cwd <folder> | --in <task-id>] [--clean]
//      node scripts/orchestrator/gates.mjs --precheck [--json] [--base <ref>] [--track <id>] [--log <file>] [--in <task-id>]
//      node scripts/orchestrator/gates.mjs --health [--json]
//
//   --health  read-only: per gate command the runs, red, flaky, p50/p95 seconds and the commands never red over 50 or
//             more runs, from the time log's gate and flakyGate rows across all monthly archives (lib/gateHealth.js).
//             Runs no gate and exits 0. Per-command seconds come from the gate row's `durations` (newer rows).
//             The load factor per command: the latest green time against the best one, now and on a calm machine.
// See docs/orchestration.md.
// =============================================================

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { config } = require('./lib/queueConfig.js');
const { firstErrorLine, gateType, resultLine } = require('./lib/orchestratorHelp.js');
const TL = require('./lib/timeLogRows.js');
const TR = require('./lib/treeRun.js');
// The per-process memo for git path questions (git() and commonGitDir below).
const GF = require('./lib/gitFacts.js');
const { hiddenWindowsEnv } = require('./lib/hideWindows.cjs');
const { timeLog } = require('./lib/queueConfig.js');

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const full = args.includes('--full');
// EVLOCK-FAIR-1: a merge's own gate run (cli/merge/mergeSteps.mjs passes --merge). Only with --evidence or in the main
// checkout does it change anything: it goes first in the evidence lock's line.
const MERGE_RUN = args.includes('--merge');
const precheck = args.includes('--precheck');
const delta = args.includes('--delta');
/** A --delta run's base and class (set before the first command): { base, back, cls }. */
let DELTA = null;
/** The inspection queue's last state, read-only (no scan, no proposal): `ravenseat inspection` scans. Never stops --health. */
function inspectionLines() {
  try {
    const KC = config();
    const I = require('./lib/inspection.js');
    const GR = require('./lib/guardRegistry.js');
    const read = (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    };
    const state = JSON.parse(read(path.join(require('./lib/queueConfig.js').dataFolder(), 'inspection.json')) ?? 'null');
    const registry = GR.parse(read(path.join(KC.root, KC.inspection?.registryFile || GR.DEFAULT_FILE))).registry;
    console.log('');
    for (const l of I.lines(state, { setup: I.setupOf(KC), registry, cli: require('./lib/projectRoot.js').cliCommand() })) console.log(l);
  } catch {
    // error-ignored: the summary is extra; the gate health above is the answer
  }
}
// --health: read-only, runs no gate (lib/gateHealth.js). Before the mode check and the gate queue: it needs no slot.
if (args.includes('--health')) {
  const GH = require('./lib/gateHealth.js');
  let text = '';
  try {
    // All the monthly archives (lib/timeLogArchive.js): "never red over 50 runs" needs the whole history.
    text = require('./lib/timeLogArchive.js').readText(timeLog(), { from: null });
  } catch {
    text = ''; // no log yet
  }
  // A run counts as calm from the load guard's "all slots open" level (null on macOS by default: the default level).
  let calm = null;
  try {
    calm = Number(config().loadGuard?.allSlotsFreeMemoryPct);
  } catch {
    calm = null; // no readable config: the default level
  }
  const h = GH.gateHealth(GH.rowsFromText(text), { calmFreePct: calm > 0 ? calm : GH.CALM_FREE_PCT });
  if (args.includes('--json')) console.log(JSON.stringify(h, null, 2));
  else {
    for (const l of GH.healthLines(h)) console.log(l);
    inspectionLines();
  }
  process.exit(0);
}
if ([quick, full, precheck, delta].filter(Boolean).length !== 1) {
  // TOKEN-7: the right form in one line first (lib/cliHelp.js gatesUsageHint), then the full usage block.
  console.error(require('./lib/cliHelp.js').gatesUsageHint(args, require('./lib/projectRoot.js').cliCommand()));
  console.error(
    'use: gates.mjs --quick|--full [--thorough] [--track <id>] [--log <file>] [--timeout-sec <n> [--dynamic-budget]] [--evidence] [--cwd <folder> | --in <task-id>] [--clean]\n' +
      '     gates.mjs --delta [--log <file>] [--timeout-sec <n>] [--evidence] [--cwd <folder>]   (tests/docs only since a green full run)\n' +
      '     gates.mjs --precheck [--json] [--base <ref>] [--track-base <sha> --track-tip <sha>] [--track <id>] [--log <file>] [--in <task-id>]\n' +
      '     gates.mjs --health [--json]',
  );
  process.exit(2);
}
const li = args.indexOf('--log');
const logFile = li >= 0 && args[li + 1] ? path.resolve(args[li + 1]) : null;
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};

const K = config();
// GQ-1: when this run was asked for. Its time budget runs from here, so a wait for a slot or a lock counts against it.
const RUN_T0 = Date.now();

// ---- FIXUSER-4 (FR-41): a recording run for a track outlives its caller and runs once per tip --------------------------
// `timeout 120 ravenseat receive <id>` (or a closed session) stopped receive, and the gate run went with it: an hour of
// gate time lost. A recording --quick run for a track (lib/gateQueue.js detachWanted) now runs in a detached worker (its
// own process group, no window, unref'd), and this process only follows it: the worker's output is passed on, and its
// exit code is this run's. Stopped early, the worker still ends its run and records its evidence, which the next receive
// on the same tip reuses. A second call for the same project, task and tip while the worker runs follows that worker
// instead of starting another run (never two runs for one tip). QUEUE_GATE_DETACH=off runs in this process as before.
{
  const GQD = require('./lib/gateQueue.js');
  const workerMark = process.env[GQD.WORKER_ENV];
  if (workerMark) {
    // The worker: its end goes into its own mark (the pid must match), on every exit path, signals included.
    process.on('exit', (code) => GQD.finishRun(workerMark, { exit: code }));
  } else if (GQD.detachWanted({ args, env: process.env, nested: !!GQD.parentMark(process.env) })) {
    await runDetached(GQD);
  }
}

/** The tip of the run's checkout (--cwd, else here), or null. */
function detachSha() {
  const where = option('--cwd') ? path.resolve(option('--cwd')) : process.cwd();
  const r = spawnSync('git', ['-C', where, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  const sha = r.status === 0 ? String(r.stdout ?? '').trim() : '';
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/**
 * Starts the detached worker (or finds the one already running for this tip), follows it to its end and exits with its
 * code. Any error before the worker started: back to the caller, which runs in this process as before (fail open).
 */
async function runDetached(GQD) {
  const sha = detachSha();
  if (!sha) return;
  const track = option('--track');
  // The run's scope is part of its key: a caller with another --cwd, --class or track range never follows this run.
  const scope = [option('--cwd') ? path.resolve(option('--cwd')) : '', option('--class') ?? '', option('--track-base') ?? '', option('--track-tip') ?? ''];
  const files = GQD.runFiles(GQD.defaultRoot(process.env), { project: K.root, track, sha, scope: scope.some(Boolean) ? scope.join('\u0000') : '' });
  GQD.pruneRuns(GQD.defaultRoot(process.env));
  let mark = GQD.liveRun(files.mark);
  if (mark) {
    console.log(
      `FOLLOWING: a gate run for ${track} on ${sha.slice(0, 12)} is already running (pid ${mark.pid}, since ${mark.started ?? '?'}); ` +
        'this call follows it instead of running the gates a second time.',
    );
  } else {
    let child;
    try {
      fs.mkdirSync(path.dirname(files.mark), { recursive: true });
      const out = GQD.openRunOutput(files.out);
      const err = GQD.openRunOutput(files.err);
      try {
        child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
          cwd: process.cwd(),
          env: { ...process.env, [GQD.WORKER_ENV]: files.mark },
          detached: true,
          windowsHide: true,
          stdio: ['ignore', out, err],
        });
      } finally {
        fs.closeSync(out);
        fs.closeSync(err);
      }
    } catch {
      return; // error-ignored: no worker, so the run goes on in this process as before
    }
    if (!Number.isInteger(child?.pid)) return;
    mark = { pid: child.pid, track, sha, started: new Date().toISOString(), status: 'running', caller: process.pid };
    GQD.writeRun(files.mark, mark);
    child.unref();
    console.log(
      `DETACHED: the gates for ${track} on ${sha.slice(0, 12)} run in pid ${child.pid}, which goes on if this caller is ` +
        'stopped; its evidence is then reused by the next receive on this tip.',
    );
  }
  const offsets = { out: 0, err: 0 };
  const pass = (file, key, stream) => {
    try {
      const size = fs.statSync(file).size;
      if (size <= offsets[key]) return;
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(size - offsets[key]);
        const n = fs.readSync(fd, buf, 0, buf.length, offsets[key]);
        offsets[key] += n;
        stream.write(buf.subarray(0, n));
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // error-ignored: the next look reads it again
    }
  };
  for (;;) {
    const now = GQD.readRun(files.mark);
    // The mark is this worker's while its pid matches; a newer run's mark (after this one was lost) is not ours to read.
    const end = GQD.runEnd(now?.pid === mark.pid ? now : mark, { file: files.mark });
    pass(files.out, 'out', process.stdout);
    pass(files.err, 'err', process.stderr);
    if (end) {
      if (end.lost)
        console.log(`NOT COMPLETED: the detached gate run (pid ${mark.pid}) ended without a verdict; nothing was decided by it (exit 3). Run it again.`);
      // Exit once stdout has drained (a pipe write may still be pending).
      process.stdout.write('', () => process.exit(end.exit));
      await new Promise(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// ---- Gate logs (DEVTEST-LOG-1): each command's full output, by default ------------------------------------------------
// Owner 12.12: a full gate went red with 0 failed tests and its output was lost, as only --log kept it. Now every run
// writes each command's full output (first runs, reruns, precheck checks) to <dataFolder>/gate-logs/<run id>-<n>.log,
// --log or not; the time log row (`log_files`, the commands still red) and the red closing line name the files.
// Keep rule: the last 20 runs, none older than 7 days (lib/gateLogKeep.js; pruneGateLogs runs it at a run's first log,
// and the shared cleanup, cli/cleanupSweep.mjs, sweeps gate-logs/ with the same rule). The output is redacted before it is written. Fail open: a log that
// cannot be written is no log.
const GATE_LOG_RUN = `${new Date(RUN_T0).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${process.pid}`;
const gateLogFiles = new Map(); // command -> the file of its latest run
let gateLogCount = 0;
// The gate log files of the precheck commands that were not green, for the row and the red line (--precheck).
const precheckRedLogs = [];
let gateLogDir; // undefined: not asked yet; null: no gate logs in this run
/**
 * The gate log folder, or null when it would put a file into the tree this run checks: a data folder inside that tree
 * that git does not ignore (a project whose dataFolder is tracked, a test project). An untracked file there would make
 * the run's own tree unclean and show up as a changed file of the precheck. Asked once.
 */
function gateLogFolder() {
  if (gateLogDir !== undefined) return gateLogDir;
  gateLogDir = null;
  try {
    const dir = path.join(require('./lib/queueConfig.js').dataFolder(), 'gate-logs');
    const inside = (tree) => {
      const rel = path.relative(tree, dir);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    for (const tree of new Set([cwd, runCwd])) {
      if (!inside(tree)) continue;
      // exit 0: ignored. 1: not ignored, 128: not a repo or an error; both leave the logs out.
      const r = spawnSync('git', ['-C', tree, 'check-ignore', '-q', '--no-index', path.join(dir, 'x.log')], { encoding: 'utf8', timeout: 10000, windowsHide: true });
      if (r.status !== 0) return gateLogDir;
    }
    gateLogDir = dir;
  } catch {
    gateLogDir = null; // error-ignored: no gate logs, the run is not affected
  }
  return gateLogDir;
}
/**
 * Review M1 (light): before a run's first gate log, the keep rule of lib/gateLogKeep.js (the one cli/cleanupSweep.mjs
 * sweeps with too): files older than 7 days go, and of the rest only the newest runs stay. This run's own files are not
 * written yet, so it keeps one run fewer (reserve 1). Fail open.
 */
function pruneGateLogs(dir, now = Date.now()) {
  try {
    const GK = require('./lib/gateLogKeep.js');
    for (const v of GK.verdicts(GK.listGateLogs(dir), { now, reserve: 1 }))
      if (!v.keep) {
        try {
          fs.rmSync(v.file.full, { force: true });
        } catch {
          // error-ignored: removed by the next run
        }
      }
  } catch {
    // error-ignored: housekeeping never changes the run
  }
}
/** Writes one command run's full output to its own gate log file and gives the path, or null when it cannot. */
function writeGateLog(command, what, text) {
  try {
    const dir = gateLogFolder();
    if (!dir) return null;
    fs.mkdirSync(dir, { recursive: true });
    if (gateLogCount === 0) pruneGateLogs(dir);
    const file = path.join(dir, `${GATE_LOG_RUN}-${++gateLogCount}.log`);
    // Review M1 (security): redacted before it is written (lib/askBundle.js redact, which also takes the project's own
    // secret literals, lib/secretLiterals.js), as the gate excerpt is (lib/failureSignature.js gateExcerpt): a token a
    // command printed never lands in clear text in gate-logs/. The command line itself is redacted too.
    const { redact } = require('./lib/askBundle.js');
    const body = `gates ${process.argv.slice(2).join(' ')}\nin ${runCwd}\n===== ${command} (${what}) =====\n${logQuoted(text)}`;
    fs.writeFileSync(file, redact(body).text);
    gateLogFiles.set(command, file);
    return file;
  } catch {
    return null; // error-ignored: the gate's result never depends on its log
  }
}
/** The gate log files of these commands (the latest run of each), for the time log row and the red closing line. */
function gateLogsOf(commands) {
  return [...new Set(commands.map((c) => gateLogFiles.get(c)).filter(Boolean))];
}
// queue.config.json exists but does not parse: stop (H3); empty default gates would report a green run.
require('./lib/queueConfig.js').stopIfConfigUnreadable(K);

/** The repo's shared git folder as seen from `dir` (the same for the main checkout and all its worktrees), or null. */
function commonGitDir(dir) {
  return GF.run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], (list) => {
    const r = spawnSync('git', ['-C', dir, ...list], { encoding: 'utf8', windowsHide: true });
    return r.status === 0 && r.stdout.trim() ? path.resolve(r.stdout.trim()).toLowerCase() : null;
  });
}
/**
 * Is `path` the project root, a folder under it (<root>/.claude/worktrees/<name>/...), or a linked worktree of the same
 * repo somewhere else? A worktree outside the root once fell back to the root, so a track's gate checked the main
 * checkout's commit and said green (R5, 2026-11-08).
 */
function inProject(filePath) {
  const rel = path.relative(K.root, filePath);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  const mine = commonGitDir(filePath);
  return mine !== null && mine === commonGitDir(K.root);
}
/**
 * PERM-2: --in <task-id>: the task's worktree, found the way receive finds it (cli/testRun.mjs trackFolder), so the
 * orchestrator checks a track from any folder of the project without `cd`. An unknown id or a task without a worktree
 * ends the run with exit 1 and the reason before anything runs; --in without an id, or with --cwd, is a usage error (2).
 */
async function inFolder() {
  if (!args.includes('--in')) return null;
  const id = option('--in');
  if (!id || option('--cwd')) {
    console.error(id ? 'gates: --in <task-id> and --cwd <folder> name the folder twice; give one.' : 'gates: --in needs a task id: --in <task-id>.');
    process.exit(2);
  }
  const where = (await import('./cli/testRun.mjs')).trackFolder(id, K);
  if (where.error) {
    console.error(`gates: ${where.error}`);
    process.exit(1);
  }
  console.log(`gates --in ${id}: ${where.folder}${where.detached ? ' (detached at the branch tip)' : ''}`);
  return where.folder;
}
const IN_FOLDER = await inFolder();
// --cwd <folder>: run there (ravenseat receive runs the quick gate in the track's worktree, which need not be under the root).
// DRIVE-CASE-1: vitest on Windows fails every file ("failed to find the runner") from a lower-case drive letter.
const upperDriveLetter = (p) => (process.platform === 'win32' && /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p);
const cwd = upperDriveLetter(IN_FOLDER ?? (option('--cwd') ? path.resolve(option('--cwd')) : inProject(process.cwd()) ? process.cwd() : K.root));
// Where the gate commands run: `cwd`, or the clean copy of the commit (lib/gateClean.js). git questions still go to `cwd`.
let runCwd = cwd;
// The clean copy while it exists ({ base, name, folder }), for the removal at the end, on exit and on a signal.
let cleanCopy = null;
let keepCopy = false;
// How this run's clean copy was made ({ copy, dependencies }), for the evidence entry; null for a run in place.
let cleanRun = null;

/**
 * Appends this run's `gate` row to the time log (lib/timeLogRows.js). Fail open: every error is swallowed, so the log
 * can never change the gate's result or exit code.
 */
/**
 * GATE-COUNT-1: the gate layers (lib/timeLogRows.js LAYER_IDS) that acted on this run, for the row's `layers`. Only
 * recorded: nothing reads it back in this run. The layers that act outside a gates.mjs run (receive's deferral and
 * reuse, merge's tip reuse, the push check's ciProof) are not seen here.
 */
const LAYERS = new Set();
/** The evidence lock wait in seconds (null: this run did not take the lock), apart from the slot wait `waitSec`. */
let lockWaitSec = null;

/**
 * The time log's text, or null when there is none yet. AUD-B2-3 (claim 14g): read once per run (the monthly archives
 * took 145-215 ms a read, and a run read them up to three times); logRun adds the rows this run appended since
 * (timeLogOwnRows), so its attempt counter still sees them.
 */
let timeLogCache;
let timeLogOwnRows = '';
function timeLogText() {
  if (timeLogCache !== undefined) return timeLogCache;
  try {
    timeLogCache = require('./lib/timeLogArchive.js').readText(timeLog()); // across the monthly archives
  } catch {
    timeLogCache = null; // no log yet: this is the first run
  }
  return timeLogCache;
}
/** Appends rows to the time log and keeps them for this run's own later reads (timeLogText). */
function appendTimeRows(file, rows) {
  if (TL.appendRows(file, rows)) timeLogOwnRows += [].concat(rows).filter(Boolean).map((r) => `${JSON.stringify(r)}\n`).join('');
}

function logRun({ kind, ran, notRun = [], failed, durationSec, exit, timedOut = false, waitSec = null, minFreeMemoryPct = null, startFreeMemoryPct = null, flaky = [], flakyFiles = [], durations = null, rerunDurations = null, errors = null, logFiles = null }) {
  try {
    const head = headNow();
    const branch = head.branch;
    const track = option('--track') ?? TL.trackFromBranch(branch, K.branchPrefix);
    const file = timeLog();
    // Across the monthly archives (lib/timeLogArchive.js): a track's earlier runs count wherever they are. The text this
    // run read once (timeLogText), plus the rows it appended itself since.
    const attempt = TL.gateAttempt(`${timeLogText() ?? ''}${timeLogOwnRows}`, { kind, track, branch });
    // A commit made during the run means the run checked neither commit exactly: no sha then.
    const sha = START.sha && head.sha === START.sha ? START.sha : null;
    const evidence = evidenceWanted().wanted;
    const row = TL.gateRow({ track, branch, kind, gates: ran, notRun, failed, durationSec, exit, timedOut, attempt, sha, clean: START.clean, tree: sha ? START.tree : null, ...reuseKeys(), waitSec, lockWaitSec, layers: [...LAYERS], minFreeMemoryPct, startFreeMemoryPct, flaky, flakyFiles, durations, rerunDurations, errors, evidence });
    // DEVTEST-LOG-1: the gate log files of the commands still red (their full output), so a red row with a short or
    // empty error excerpt still says where the output is. Only on a row that is not green.
    const logs = exit !== 0 ? (logFiles ?? gateLogsOf(row.failed ?? failed ?? [])) : [];
    if (logs.length) row.log_files = logs;
    appendTimeRows(file, row);
    // The finding log (lib/findingSources.js): one row per red command, from the row just built (no extra run). A
    // failed write is one warning on stderr, so the gate's own output and exit code stay as they are. The precheck is
    // left out: it is a quick local check before the gate, the gate itself catches the same failure, and its run must
    // not leave a file in the tree it checks (the data folder may sit inside it).
    // Only the orchestrator's evidence runs write there (--evidence from receive and merge, or the main checkout): a
    // track's own runs in its worktree are trials while it works, red on purpose before a fix, and logging each of them
    // drowned the one red the delivery actually had (owner decision 16.11, as recommended; reversible). The time log
    // row above stays for every run: cost and gate health count those.
    const FSRC = require('./lib/findingSources.js');
    const warn = (l) => console.error(l);
    const logFindings = kind !== 'precheck' && evidenceWanted().wanted;
    // The stage (GF-1): this run knows where it ran (a track's worktree, or the main checkout's quick gates at merge).
    const stage = FSRC.gateStage({ mainTree: inMainTree(), kind });
    if (row.failed.length && logFindings) FSRC.record(() => FSRC.fromTimeRow(row, { stage }), { warn });
    // A green run after a flaky rerun (lib/trackFlaky.js): the flakyGate row ravenseat cost Flow counts, with the track.
    if (exit === 0 && flaky.length && sha) {
      const flakyRow = require('./lib/eventRows.js').flakyGateRow({ tip: sha, commands: flaky, source: `track gate (${kind})`, task: track });
      appendTimeRows(file, flakyRow);
      if (logFindings) FSRC.record(() => FSRC.fromTimeRow(flakyRow, { stage }), { warn });
    }
  } catch {
    // error-ignored: the time log is for measurement; the gate's result is what matters
  }
}

/**
 * The commit and the cleanliness when the run starts (for the gate row: the base gate's skip rule, lib/baseHealth.js,
 * trusts only a green run on exactly one commit with no uncommitted tracked changes). Untracked files are not counted:
 * build output and logs are usually untracked, and a new file a gate depended on would be in the track's commit anyway.
 */
function startState(at = cwd) {
  const run =
    at === cwd
      ? git
      : (...a) => {
          // fu1 review L1: read the copy, not a tree the parent's GIT_* variables name (that would fail open).
          const env = { ...process.env };
          for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete env[k];
          const r = spawnSync('git', ['-C', at, '-c', 'core.fsmonitor=false', ...a], { encoding: 'utf8', maxBuffer: 64 << 20, env, windowsHide: true });
          return r.status === 0 ? r.stdout : null;
        };
  // The tree id comes in the same call (GF-6 measurement, lib/gateReuse.js): no extra process start.
  const [sha, tree] = (run('rev-parse', 'HEAD', 'HEAD^{tree}') || '').split(/\r?\n/).map((l) => l.trim());
  const status = run('status', '--porcelain', '--untracked-files=no');
  return { sha: sha || null, tree: tree || null, clean: status == null ? undefined : status.trim() === '' };
}

/**
 * HEAD and the cleanliness after a rerun, read where the commands ran (rf1-L1). In place: the gate folder. In a clean
 * worktree copy: the copy itself, so a test that writes a tracked file or commits inside it is seen (the main checkout
 * never shows it). A clean archive copy has no git to read, so the rerun is unbound: it proves no flaky file and every
 * first-run file stays failing (lib/trackFlaky.js fileOutcome). Friction note: an archive copy never turns red into
 * flaky-green; gates.clean.copy worktree (the default) does. Fail safe: the rerun can only keep a run red.
 */
function rerunState() {
  if (!cleanRun) return startState();
  if (cleanRun.copy === 'worktree') return startState(runCwd);
  return { sha: null, tree: null, clean: undefined, unbound: 'an archive clean copy has no git, so the rerun cannot be bound to the commit' };
}

/**
 * The gate setup and toolchain for the gate row (GF-6 measurement): the evidence entry's setup hash, and a short hash
 * of the lockfile's content (lib/gateCoverage.js lockHash; "none" without one) with the node version. Null when either
 * cannot be read; the row then leaves it out.
 */
function reuseKeys() {
  const out = { setupHash: null, toolchain: null };
  try {
    out.setupHash = require('./lib/gateEvidence.js').setupHash(K.gates);
  } catch {
    // error-ignored: measurement only, the row leaves it out
  }
  try {
    const lock = require('./lib/gateCoverage.js').lockHash(cwd) ?? 'none';
    out.toolchain = createHash('sha256').update(`${lock}\n${process.version}`).digest('hex').slice(0, 12);
  } catch {
    // error-ignored: measurement only, the row leaves it out
  }
  return out;
}
// Read again after a wait in the gate queue: the run checks the commit that is there when its commands start.
let START = startState();
// The gate command running now, for the signal handlers. Up here because --precheck runs before the code further down.
let runningChild = null;
/** A gate command that prints more than this is stopped and red (the limit spawnSync's maxBuffer used to give). */
const MAX_OUTPUT = 256 << 20;

/**
 * Is the gate folder the MAIN checkout (not a linked worktree)? git-dir and git-common-dir are the same folder there.
 * A run in the main checkout is the orchestrator's (before a batch push, after a merge) and records gate evidence by
 * default; a track runs in its own worktree. null when git cannot tell.
 */
function inMainTree() {
  const out = git('rev-parse', '--git-dir', '--git-common-dir');
  if (out == null) return null;
  const [dir, common] = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!dir || !common) return null;
  const norm = (p) => {
    const abs = path.resolve(cwd, p);
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  };
  return norm(dir) === norm(common);
}

/** The evidence store file (lib/gateEvidence.js) in the data folder, or null when the data folder cannot be found. */
function evidenceFile() {
  try {
    const { dataFolder } = require('./lib/queueConfig.js');
    return require('./lib/gateEvidence.js').storeFile(dataFolder());
  } catch {
    return null;
  }
}

/**
 * The environment for the gate commands (lib/gateEnv.js): this process's environment without tokens, cloud keys and
 * every variable that points to the data folder or the evidence store. Computed once; the gate commands never get the
 * unscrubbed one.
 */
function childEnvironment() {
  // QUEUE_GATE_QUEUE=off: a gate command that runs gates.mjs again must not wait for the slot its parent holds.
  // QUEUE_EVIDENCE_LOCK: nor for the evidence lock (below) its parent holds. Per store (lib/gateEvidence.js lockToken,
  // GN-1): a nested run on another project's store still takes that store's lock. Without a store, the caller's value goes.
  const store = evidenceFile();
  const env = { ...require('./lib/gateEnv.js').trackCodeEnv(process.env, { storeFile: store, root: K.root }).env, QUEUE_GATE_QUEUE: 'off' };
  delete env.QUEUE_EVIDENCE_LOCK;
  // GQ-1 item 2: the mark of this run and its ancestors, with every store lock they hold (lib/gateQueue.js childMark). It
  // is not a QUEUE_* name, so a test or a user's script that drops the queue variables still passes it on.
  const GQm = require('./lib/gateQueue.js');
  const holdsLock = store && evidenceWanted().wanted ? require('./lib/gateEvidence.js').lockToken(store) : null;
  // AUD-B2-3 (claim 6a): the token only from a run that records (holds the store's lock) or runs nested in one that does.
  // A track's own run holds no lock, and a child with the token took the lockless path in lib/gateEvidence.js.
  if (store && (holdsLock || nestedInStore())) env.QUEUE_EVIDENCE_LOCK = require('./lib/gateEvidence.js').lockToken(store);
  env[GQm.PARENT_ENV] = GQm.childMark(process.env, { lock: holdsLock });
  // MERGE-REUSE-1: only this run's own gate-queue waits are credited to its wait-mode run (lib/gateQueue.js creditWait);
  // a project's tests that wait on a gate queue of their own never move that run's hard cap.
  delete env[GQm.WAIT_CREDIT_ENV];
  return env;
}
const CHILD_ENV = childEnvironment();

/**
 * The gate commands' own temp folder (lib/gateTemp.js): made at the first command, so a run waiting in the gate queue holds
 * none, and removed when this process ends. Only the commands get it: this process keeps the real temp folder, where the
 * gate queue's slots live. What a project's tests leave behind goes with the folder.
 */
let gateTempDir = null;
let gateEnvNow = null;
function gateCommandEnv() {
  if (gateEnvNow) return gateEnvNow;
  const GT = require('./lib/gateTemp.js');
  gateTempDir = K.gateTemp?.enabled === false ? null : GT.create();
  gateEnvNow = { ...GT.withTemp(CHILD_ENV, gateTempDir) };
  // QUEUE_GATE_BASE (lib/trackDiff.js gateBase): the commit a --quick/--full command can diff against, so a gate such as
  // `node scripts/test-changed.mjs --gate` runs only what the change can reach. Never the caller's value: set here or not at all.
  delete gateEnvNow.QUEUE_GATE_BASE;
  // QUEUE_GATE_RUN (lib/trackDiff.js gateRunKind, GT-1 item 4): 'own' for a track's own run, 'evidence' otherwise, so
  // a command may skip a whole-suite run only where nothing records it. Never the caller's value either.
  delete gateEnvNow[require('./lib/trackDiff.js').GATE_RUN_ENV];
  if (quick || full || delta) {
    const TDK = require('./lib/trackDiff.js');
    gateEnvNow[TDK.GATE_RUN_ENV] = TDK.gateRunKind(evidenceWanted());
    // --delta (DP-1): the base is the proven full commit, so the changed tests since it run.
    const gb = delta
      ? DELTA?.base
      : require('./lib/trackDiff.js').gateBase({ git, trackBase: option('--track-base'), head: START.sha, baseBranch: K.baseBranch, remote: K.remote });
    if (gb) gateEnvNow.QUEUE_GATE_BASE = gb;
  }
  // LOCAL-RISK-1 (owner 14.12): a --full run's level (lib/fullLevel.js): thorough on a LARGE push batch or with
  // --thorough (RAVENSEAT_FULL_E2E=1 for the commands: every E2E file runs locally), otherwise standard. One line.
  if (full) {
    const FL = require('./lib/fullLevel.js');
    const lvl = FL.fullLevelFor({ git: (list) => git(...list), cfg: K, thorough: args.includes('--thorough'), env: process.env });
    if (lvl.level === 'thorough') gateEnvNow[FL.FULL_E2E_ENV] = '1';
    console.log(FL.levelLine(lvl));
  }
  return gateEnvNow;
}
/** Housekeeping: it never changes the result of the run, and a folder it leaves is swept by a later run. */
function removeGateTemp() {
  if (!gateTempDir) return;
  const dir = gateTempDir;
  gateTempDir = null;
  if (require('./lib/gateTemp.js').remove(dir).link) console.log(`TEMP: ${dir} was left in place: it holds a link, and removing through one can delete what it points at.`);
}

/**
 * Does this run record evidence? Only when the orchestrator's side runs it: --evidence (ravenseat receive, ravenseat merge) or a run
 * in the main checkout. A track's own run in its worktree never does. Decided BEFORE the gate commands run.
 */
function evidenceWanted() {
  const mainTree = inMainTree() === true;
  // GQ-1 item 2: a run nested in a gate run that holds this store's lock never waits for that lock and records nothing
  // (a write during its parent's run would also read as tampering there). Said once, before the commands.
  if (nestedInStore()) return { wanted: false, mainTree, nested: true };
  return { wanted: args.includes('--evidence') || mainTree, mainTree };
}

/**
 * Is an ancestor gate run holding this run's evidence store lock (QUEUE_EVIDENCE_LOCK or the run mark)? Asked once; the
 * answer is kept on the function (CHILD_ENV asks before the module's later bindings exist).
 */
function nestedInStore() {
  if (typeof nestedInStore.answer === 'boolean') return nestedInStore.answer;
  const file = evidenceFile();
  let held = false;
  if (file) {
    const GE = require('./lib/gateEvidence.js');
    const mark = require('./lib/gateQueue.js').parentMark(process.env);
    held = GE.lockHeldByParent(process.env, file) || !!mark?.locks.includes(GE.lockToken(file));
  }
  nestedInStore.answer = held;
  return held;
}

/**
 * This run's window on the evidence store (EVIDENCE-LOCK-1, lib/gateEvidence.js openWindow: the snapshot the tamper check
 * in recordRun compares), or undefined when this run records no evidence or its window could not be opened.
 */
function evidenceBefore(want) {
  if (!want.wanted || !evidenceFile()) return undefined;
  return evidenceWindow ?? undefined;
}

/**
 * Records this run as trusted gate evidence (lib/gateEvidence.js), in this process after every gate command has exited,
 * when the orchestrator's side ran it (evidenceWanted). The entry needs the sha (HEAD did not move during the run) and
 * the cleanliness at the start; it carries the setup hash of the configured gates and `writer: "orchestrator"`.
 * `before` is the store's text from before the run; a change during the run makes the entry red (tampered), and so does
 * `tamperReason` (git hooks or config changed). `coverage` is what the run could see beyond the commit.
 * Fail open: a write error only means no evidence, so the caller runs the gate again or asks.
 * @returns {{ recorded: boolean, tampered: boolean, reason?: string, covered?: string }}
 */
function recordEvidence({ kind, ran, failed, exit, timedOut = false, want, before, coverage = null, tamperReason = null, flaky = [], flakyFiles = [], quarantined = [], zeroTests = [], testsSeen = null, failingFiles = null, deltaFields = null }) {
  try {
    if (!want?.wanted) return { recorded: false, tampered: false };
    const GE = require('./lib/gateEvidence.js');
    const file = evidenceFile();
    // EVIDENCE-LOCK-1: no window, no evidence (never a compare against a store this run never saw).
    if (!file || !before) return { recorded: false, tampered: false };
    const head = headNow();
    const sha = START.sha && head.sha === START.sha ? START.sha : null;
    const branch = head.branch;
    const track = option('--track') ?? TL.trackFromBranch(branch, K.branchPrefix);
    const entry = GE.entry({
      kind,
      sha,
      setupHash: GE.setupHash(K.gates),
      // A clean copy holds exactly the commit, whatever the worktree had uncommitted (lib/gateClean.js).
      clean: cleanRun ? true : START.clean,
      ...(cleanRun ? { runner: 'clean', cleanCopy: cleanRun } : {}),
      exit,
      gates: ran,
      failed,
      timedOut,
      // RV-GWD: a stalled command is not completed either, so it is named with the time-outs (lib/baseHealth.js
      // timeoutOnly: unverified, never red, unless a command was red before). The ones not started after it are not
      // (r1 L1: they never ran, so a later budget stop on one of them is a first stop, not a second: repeatedTimeout).
      // r2: they stay in `failed` (cli/baseHealth.mjs flakyRecheck reruns entry.failed after a merge, so none is ever
      // taken for green unrun) and are named apart in notStarted (not_started, which timeoutOnly does not count as red).
      // lib/gateEvidence.js entry writes not_started only once wired (WIRE in RV-GWD's track result); until then a stall
      // with commands after it reads red there (fail closed).
      timedOutGates: [...new Set([...timedOutGates, ...stalledGates])],
      notStarted: [...skippedAfterStall, ...skippedAfterRed],
      flaky,
      flakyFiles,
      quarantined,
      zeroTests,
      testsSeen,
      failingFiles,
      track,
      branch,
      mainTree: want.mainTree,
      coverage,
      // --delta (DP-1): { base, cleanAfter, changed }.
      ...(deltaFields ?? {}),
    });
    // The lock only for the compare and the write (EVIDENCE-LOCK-1); the gate slot is already back (LH-1).
    // Review r2 F-H2: the window's watch keeps answering while this waits for the lock; recordRun stops it there.
    const result = GE.recordRun({ file, before, entry, tamperReason, waitMs: GE.lockWaitMs(K) });
    evidenceWindow = null; // recordRun closed it
    return { ...result, covered: result.recorded ? GE.coverageLine(entry) : '', entry: result.recorded ? entry : null };
  } catch {
    // error-ignored: no evidence is the safe direction (receive runs the gate again, the push check asks)
    return { recorded: false, tampered: false };
  }
}

/**
 * What this run could see beyond the commit, for the evidence entry (lib/gateCoverage.js). Read before the first gate
 * command and only when this run records evidence. core.fsmonitor is off for these git calls: they must not start a
 * program someone planted. null when git cannot tell where the worktree's root is.
 */
function coverageNow(want) {
  if (!want.wanted) return null;
  try {
    const top = (git('rev-parse', '--show-toplevel') || '').trim();
    if (!top) return null;
    return require('./lib/gateCoverage.js').readCoverage({
      top: path.resolve(top),
      links: require('./lib/orchestratorHelp.js').trackLinks(K.sharedLinks),
      git: (...a) => git('-C', top, '-c', 'core.fsmonitor=false', ...a),
    });
  } catch {
    return null; // error-ignored: the entry is then without the counts, which reads as unknown
  }
}

// Before --precheck too: its commands run in their own process group on POSIX, so Ctrl-C reaches them only through here.
const GQ = require('./lib/gateQueue.js');
// HF2-GATE (B2f): merge and receive capture their gate run's stdout until the run ends (spawnSync), so a `--wait` run's
// output file did not grow for the whole slot wait and gate run, and a gate over wait.stallSec (30 min) read as STALLED
// (exit 75) while it worked. A line every 5 min into that file only (the captured output is unchanged); unref'd, so it
// never holds the process open. Only under a wait-mode run: waitRunOutFile is null outside one.
const RUN_BEAT_MS = 5 * 60_000;
{
  const beatFile = GQ.waitRunOutFile(process.env);
  if (beatFile) {
    const t0 = Date.now();
    const beat = setInterval(() => {
      try {
        fs.appendFileSync(beatFile, `GATES: the gate run (pid ${process.pid}) still works after ${Math.round((Date.now() - t0) / 60_000)} min.\n`);
      } catch {
        // error-ignored: the wait then counts this stretch as quiet, as before
      }
    }, RUN_BEAT_MS);
    beat.unref?.();
  }
}
let slot = null;
// The heartbeat on the held slot (lib/gateQueue.js startBeat, roadmap 0s V11): stopped before the slot is given back.
let slotBeat = null;
// The holder's progress note for STUCK (lib/gateQueue.js startProgress, GQ-1 item 3): only while this run holds a slot.
let slotProgress = null;
const releaseSlot = () => {
  slotBeat?.stop();
  slotBeat = null;
  slotProgress?.stop();
  slotProgress = null;
  if (slot) GQ.release(slot);
  slot = null;
};
process.on('exit', releaseSlot);
process.on('exit', removeGateTemp);
process.on('exit', removeCleanCopy);

/**
 * Removes the clean copy (lib/gateClean.js removeCopy: links first, never through a link), or keeps it when a red run
 * asked for that (gates.clean.keepOnRed). Housekeeping: one line when something stays, never a change of the verdict.
 */
function removeCleanCopy() {
  if (!cleanCopy) return;
  const c = cleanCopy;
  cleanCopy = null;
  try {
    const GC = require('./lib/gateClean.js');
    if (keepCopy) {
      console.log(`CLEAN COPY: ${c.folder} kept for inspection (a red run); the next clean run removes it, or with gates.clean.keepOnRed a clean run or the doctor after ${GC.setup(K).sweepAfterHours} h.`);
      return;
    }
    const r = GC.removeCopy({ base: c.base, name: c.name, gitCwd: cwd });
    if (!r.removed) console.log(`CLEAN COPY: ${r.reason}.`);
  } catch {
    // error-ignored: housekeeping; the sweep takes what is left
  }
}
/**
 * Ends the running gate command and gives the slot back, then ends as the signal asks, so a caller (ravenseat merge) still
 * sees an interrupted child and never a red gate: on POSIX by the signal itself, on Windows with the Ctrl-C exit status.
 */
function onSignal(sig) {
  if (runningChild) killTree(runningChild);
  releaseSlot();
  // Ending by the signal below fires no 'exit' on POSIX, so the evidence lock is given back here (audit P0-7). Before
  // its variables exist (a signal during start-up) there is nothing to give back.
  try {
    releaseEvidenceLock();
    closeEvidenceWindow();
  } catch {
    /* error-ignored: no lock taken and no window opened yet */
  }
  removeGateTemp(); // ending by the signal below fires no 'exit' on POSIX
  removeCleanCopy(); // after the tree is killed, so no process holds its files
  if (process.platform === 'win32') process.exit(3221225786);
  process.removeAllListeners(sig);
  process.kill(process.pid, sig);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  try {
    process.on(sig, () => onSignal(sig));
  } catch {
    /* a signal this platform does not have */
  }
}

if (precheck) process.exit(await precheckMode());

// ---- --precheck: the cheapest checks first, stop at the first red one (lib/gatePrecheck.js) ----------------------------

/**
 * git in the gate folder; stdout, or null when the command failed. A path question (rev-parse --git-dir, --show-toplevel)
 * is asked once per run (lib/gitFacts.js): inMainTree() is asked before the commands, at the evidence lock and after.
 */
function git(...a) {
  return GF.run(cwd, a, (list) => {
    // core.quotepath=off: the precheck's path lists (diff --name-only, ls-files) print a non-ASCII name plainly, not
    // C-quoted, so it matches the file on disk (GATE-23). Added here, not in `a`, so GF's cache keys stay the same.
    const r = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...list], {
      encoding: 'utf8',
      maxBuffer: 64 << 20,
      windowsHide: true,
    });
    return r.status === 0 ? r.stdout : null;
  });
}

/**
 * HEAD's sha and branch in ONE git call (`git rev-parse HEAD --abbrev-ref HEAD`: two lines). Both null when git failed
 * (no commit yet fails both, as the two single calls did). The branch is "HEAD" on a detached HEAD, as before.
 */
function headNow() {
  const [sha, branch] = (git('rev-parse', 'HEAD', '--abbrev-ref', 'HEAD') ?? '').split(/\r?\n/).map((l) => l.trim());
  return { sha: sha || null, branch: branch || null };
}

/** Lines of git output (paths with "/"), or [] for null. */
function lines(s) {
  if (s == null) return [];
  return s
    .split(/\r?\n/)
    .map((l) => l.trim().split('\\').join('/'))
    .filter(Boolean);
}

/**
 * The changed files against the base branch, relative to the gate folder: committed since the fork point (merge-base
 * of HEAD and the base), staged, unstaged and untracked (not ignored). Deleted files are left out (nothing to check).
 * --track-base/--track-tip (the merge step's arguments, lib/trackDiff.js) give a merged track's own diff instead.
 * Returns { base, files } or { error }.
 */
function changedFiles() {
  const wanted = option('--base') || K.baseBranch;
  const candidates = [wanted, `${K.remote}/${wanted}`];
  const ref = candidates.find((c) => git('rev-parse', '--verify', '--quiet', `${c}^{commit}`) != null);
  if (!ref) return { error: `the base branch ${wanted} was not found (also not ${K.remote}/${wanted}); use --base <ref>` };
  const fork = (git('merge-base', 'HEAD', ref) || '').trim();
  if (!fork) return { error: `no merge base between HEAD and ${ref}` };
  const tracked = git('diff', '--name-only', '--relative', '--diff-filter=d', fork);
  const untracked = git('ls-files', '--others', '--exclude-standard');
  if (tracked == null || untracked == null) return { error: 'git diff failed in the gate folder' };
  let files = [...new Set([...lines(tracked), ...lines(untracked)])];
  const trackBase = option('--track-base');
  if (trackBase) {
    const own = require('./lib/trackDiff.js').trackChangedFiles({
      git: (...a) => git(...a),
      trackBase,
      trackTip: option('--track-tip'),
      changed: files,
    });
    if (own == null) return { error: `git diff ${trackBase}... failed` };
    files = lines(own.join('\n'));
  }
  return { base: ref, files: files.filter((f) => fs.existsSync(path.join(cwd, f))).sort() };
}

/**
 * Ends a gate command and everything it started: its guard (lib/treeRun.js) and the command share one process group on
 * POSIX, and on Windows taskkill /T takes the tree.
 * AUD-B2-3 (claim 8a): once the guard has exited (exitCode or signalCode set; 'close' can come much later while a
 * grandchild holds the pipes), its pid may already belong to another process. Windows: no kill at all (taskkill /T /F on
 * a reused pid would end a stranger's tree; what is left of ours gets its pipes destroyed by the caller's grace timer).
 * POSIX: only the group signal, never the bare-pid fallback: a group id is not reused while a member of the group lives.
 */
function killTree(child) {
  if (child.exitCode != null || child.signalCode != null) {
    if (process.platform === 'win32') return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // error-ignored: the group is gone too
    }
    return;
  }
  TR.killTree(child.pid);
}

/** The track this gate run is for (RAVENSEAT_TRACK, --track, or the branch), found once. */
let guardTrackNow;
/**
 * The gate command's environment with the process guard's meta (lib/processGuard.js, roadmap 0s): the register in the
 * data folder, the track tag and the lower priority, as processGuard.* says. Any error: the environment as it was.
 */
function guardEnv(env, command, timeoutMs) {
  try {
    const PG = require('./lib/processGuard.js');
    if (guardTrackNow === undefined)
      guardTrackNow = process.env[PG.TRACK_ENV] || option('--track') || TL.trackFromBranch(headNow().branch, K.branchPrefix) || null;
    const meta = PG.metaFor(K, { folder: require('./lib/queueConfig.js').dataFolder(), kind: 'gate', track: guardTrackNow, maxMs: timeoutMs, command });
    return PG.withMeta(env, meta);
  } catch {
    return env; // error-ignored: the guard shows, it never stops a gate
  }
}

/**
 * base1 (DP-3 rest, OQ-dp3-1 = yes, owner 06.12): the `{base}` placeholder, so a user's quick gate can run only the tests
 * a change can reach (`npx vitest run --changed {base} --passWithNoTests`), the same in cmd and sh, where an env var in
 * the command line is not. Filled with QUEUE_GATE_BASE of this run (gateCommandEnv: the proven base of --delta, the fork
 * point or --track-base of --quick), validated as 40 hex in lib/deltaClass.js fillBase; nothing else goes into the text.
 * Never in a --full run: the full gate is the push proof and must run everything, so there (and with no base, and with
 * gates.targeted false) the fallback runs, the command without its `<flag> {base}` part: the whole suite.
 * Friction: none; a command without {base} is untouched, and the user (or kickstart gates --apply) writes the form.
 * `filledGates` holds the configured commands that ran targeted, for the delta verdict's reason.
 */
const filledGates = new Set();
const fallbackSaid = new Set();
function baseCommand(command) {
  const base = full || K.gates?.targeted === false ? null : gateCommandEnv().QUEUE_GATE_BASE;
  const r = require('./lib/deltaClass.js').fillBase(command, base);
  if (r.filled) filledGates.add(command);
  if (r.fallback && !fallbackSaid.has(command)) {
    fallbackSaid.add(command);
    const why = full ? 'a full run runs everything' : K.gates?.targeted === false ? 'gates.targeted is false' : 'this run has no base commit to diff against';
    console.log(`{base}: ${why}, so \`${r.command}\` runs (the whole suite).`);
  }
  return r;
}

/** GT-1: how much of a command's first output is read for its pick line (a pick line comes before any test runs). */
const PICK_SCAN_CHARS = 64 * 1024;
/**
 * Runs one shell command, with a time limit when `timeoutMs` is given. Resolves to { status, out, timedOut }.
 * Async, so the event loop stays free for the memory sampling and the signal handlers. GT-1: `onPick(pick)` is called
 * once, at the command's first pick line, and gives the new time left in ms (or null to keep the limit).
 */
function runShell(command, { timeoutMs = null, progressMs = null, stallMs = null, rowOut = null, onPick = null } = {}) {
  const filled = baseCommand(command);
  if (filled.command == null) return Promise.resolve({ status: 1, out: `GATE SETUP: ${filled.error}.`, timedOut: false, stalled: false, lastTestFile: null });
  const shellCommand = filled.command;
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let full = false;
    let grace = null;
    let timer = null;
    let settled = false;
    // GATE-WD: the no-progress watchdog (gates.noProgressMin). Every chunk of output re-arms it; a command silent for
    // stallMs is stopped as STALLED (not completed, never red), so a hung run frees the gate slot long before its budget.
    // RV-GWD: rising child CPU is progress too (a silent step that computes is not hung). At half the limit of silence
    // the CPU of the command's process tree is sampled (lib/gateQueue.js treeCpuMs), at the limit once more; a tree that
    // used at least STALL_CPU_SHARE of one core in between re-arms the watchdog as output does. No reading (the tree is
    // gone, the listing failed) is no progress: the stall stands.
    let stalled = false;
    let watchdog = null;
    let probe = null;
    let armed = 0; // bumped by every re-arm, so a sample or a check from before newer progress is dropped
    let baseline = null; // Promise of the sample at half the limit ({ ms, at } or null), for the current `armed`
    let lastTestFile = null;
    // DP-4: one "still running" line every progressMs while the command runs (null: none, as for --precheck).
    // The minutes come from the tick count, not from Date.now(): a timer can fire a few ms early, and floor() of the
    // elapsed time then said "4 min" on the 5-minute tick (CI-bfc0945).
    const minute = progressMinuteMs();
    let ticks = 0;
    const ticker = progressMs
      ? setInterval(() => console.log(`  still running, ${Math.round((++ticks * progressMs) / minute)} min: ${command}`), progressMs)
      : null;
    // Under a guard (lib/treeRun.js): it runs the command through the shell in its own process group and ends that whole
    // tree when this process dies without warning (a crash, SIGKILL, a closed terminal), since this budget dies with it.
    // Detached: its own group on POSIX (so killTree ends the guard and the command together), and outside this process's
    // job object on Windows (which would end the guard with this process, but never what the shell started).
    const child = spawn(process.execPath, TR.guardShellArgs(shellCommand), {
      cwd: runCwd, // the gate folder, or the clean copy (lib/gateClean.js)
      detached: true,
      // Hidden windows passed on to the gate command and its children (lib/hideWindows.cjs: windowsHide here does not reach what the run starts).
      // The process guard's meta (lib/processGuard.js): the guard registers itself, lowers its priority and tags the track.
      // QUICK-FAIL (FR-26): rowOut, where scripts/test-runs.mjs notes the test run log row a --quick command wrote.
      env: hiddenWindowsEnv(guardEnv(rowOut ? { ...gateCommandEnv(), RAVENSEAT_GATE_ROW_OUT: rowOut } : gateCommandEnv(), command, onPick ? Math.max(timeoutMs ?? 0, MAX_BUDGET_SEC * 1000) : timeoutMs)), // scrubbed (lib/gateEnv.js): the check runs the track's code. With its own temp folder (lib/gateTemp.js)
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], // no stdin: a command that reads it gets end of file instead of hanging
    });
    runningChild = child;
    // GQ-1 item 3: the command and its process tree, so a silent one is judged by its child CPU too.
    slotProgress?.command(command, child.pid);
    const finish = (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      clearTimeout(watchdog);
      clearTimeout(probe);
      if (ticker) clearInterval(ticker);
      runningChild = null;
      resolve({ status, out, timedOut, stalled, overflow: full, lastTestFile });
    };
    const stop = () => {
      killTree(child);
      // A process outside the tree can keep the pipes open: the run must still end.
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      }, 5000);
    };
    const sampleCpu = async () => {
      const ms = await GQ.treeCpuMs(child.pid);
      return Number.isFinite(ms) ? { ms, at: Date.now() } : null;
    };
    const arm = () => {
      if (stallMs == null || settled || timedOut || stalled) return;
      const mine = ++armed;
      baseline = null;
      clearTimeout(watchdog);
      clearTimeout(probe);
      probe = setTimeout(() => {
        if (mine === armed && !settled) baseline = sampleCpu();
      }, Math.max(1, Math.floor(stallMs / 2)));
      watchdog = setTimeout(() => void judge(mine), Math.max(1, stallMs));
    };
    // The limit of silence is reached: busy (CPU rose since the half-way sample) re-arms, otherwise STALLED.
    const judge = async (mine) => {
      const moved = () => mine !== armed || settled || timedOut || stalled;
      if (moved()) return;
      const before = baseline ? await baseline : null;
      if (moved()) return;
      const after = before ? await sampleCpu() : null;
      if (moved()) return;
      if (cpuProgress(before, after)) return arm();
      stalled = true;
      stop();
    };
    // GT-1: the first pick line of the command's output (lib/gateBudget.js pickFromLine), read only in its first
    // PICK_SCAN_CHARS; onPick gives the new time left (ms) or null, and the time-out timer is set again to it.
    let pickText = onPick ? '' : null;
    const scanPick = (d) => {
      pickText += d;
      const lines = pickText.split(/\r?\n/);
      const whole = pickText.length > PICK_SCAN_CHARS ? lines : lines.slice(0, -1);
      for (const line of whole) {
        const pick = GBUD.pickFromLine(line);
        if (!pick) continue;
        pickText = null;
        const left = onPick(pick);
        if (left != null && timer && !timedOut && !stalled && !settled) {
          clearTimeout(timer);
          timer = setTimeout(onTime, Math.max(1, left));
        }
        return;
      }
      if (pickText.length > PICK_SCAN_CHARS) pickText = null;
      else pickText = lines[lines.length - 1];
    };
    const add = (d) => {
      slotProgress?.output();
      arm();
      if (pickText != null) scanPick(d);
      const seen = lastTestFileIn(d);
      if (seen) lastTestFile = seen;
      if (full) return;
      out += d;
      if (out.length <= MAX_OUTPUT) return;
      full = true;
      out += `\n(stopped: more than ${MAX_OUTPUT >> 20} MB of output)`;
      killTree(child);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    function onTime() {
      if (stalled) return;
      timedOut = true;
      clearTimeout(watchdog);
      clearTimeout(probe);
      stop();
    }
    if (timeoutMs != null) timer = setTimeout(onTime, Math.max(1, timeoutMs));
    arm();
    child.on('error', (e) => add(`\n${e.message}`));
    child.on('close', (status) => finish(status));
  });
}

/** The last test file a chunk of runner output names (vitest or jest per-file lines, FAIL lines), or null. */
function lastTestFileIn(text) {
  const all = String(text).match(/[\w./\\@-]+\.(?:test|spec)\.[cm]?[jt]sx?/g);
  return all ? all[all.length - 1] : null;
}

/**
 * GATE-WD: the no-progress limit in ms (gates.noProgressMin, default 10 minutes; 0 = off), or null when off. The minute
 * is progressMinuteMs, so a test shortens it with QUEUE_GATE_MINUTE_MS.
 */
function noProgressMs() {
  const raw = K.gates?.noProgressMin;
  const min = raw == null ? 10 : Number(raw);
  return Number.isFinite(min) && min > 0 ? min * progressMinuteMs() : null;
}

/**
 * RV-GWD: the CPU share of one core that counts as progress for the watchdog (5 %, as lib/gateQueue.js MIN_CPU_SHARE for
 * STUCK): a hung test that only waits stays far under it, a step that computes goes far over.
 */
const STALL_CPU_SHARE = 0.05;

/**
 * RV-GWD: did the process tree use at least STALL_CPU_SHARE of one core between two samples ({ ms, at } from
 * lib/gateQueue.js treeCpuMs)? A missing sample is no progress. Pure.
 */
function cpuProgress(before, after) {
  if (!before || !after || !(after.at > before.at)) return false;
  return after.ms - before.ms >= STALL_CPU_SHARE * (after.at - before.at);
}

/**
 * RV-GWD r1: a gate command's output as it goes into the --log file, with every line that would read as gates.mjs's own
 * NOT COMPLETED verdict quoted ("> NOT COMPLETED:"). A stall exits 3 too, and the readers of an exit 3 look for that
 * line in the log (cli/merge/mergeChecks.mjs notCompletedWhy, receiveChecks waitGaveUp): a test that printed one and then
 * hung must not pass for a wait that gave up (no repeatedTimeout there). `^` with the m flag also matches after \r and
 * U+2028, as those readers' /^NOT COMPLETED:/m does; leading blanks (not \n) are kept before the quote mark. Pure.
 */
function logQuoted(text) {
  return String(text ?? '').replace(/^([^\S\n]*)(NOT COMPLETED:)/gm, '$1> $2');
}

/**
 * OUT-TRIM-2: the short digest of a red command's output, appended to the --log file after the raw output. The readers
 * of a red run (receive's gates-<id>.md, merge's base report, the fix brief) take only the log's TAIL (lib/doneCheck.js
 * tailOf, 40 lines by default), where a long vitest run's raw output leaves a summary and the last FAIL block's stack;
 * the digest puts every FAIL name (packed several to a line when there are many) and the first unique error lines
 * there, trimmed by lib/outputTrim.js trim (ANSI stripped, pass lines dropped), and names the full log by path. Never
 * hides a failure: the raw output stays above it in the same log, and a red command whose output shows neither a FAIL
 * name nor an error line gets no digest (its raw tail is the whole story, as before). Pure; [] for no digest.
 */
const DIGEST_ERRORS = 8;
const DIGEST_NAMES_ONE_PER_LINE = 10;
const DIGEST_LINE_CHARS = 360;
function redDigestLines(command, output, logPath, stillRedFiles = null) {
  let res;
  try {
    res = require('./lib/outputTrim.js').trim(String(output ?? ''), { logPath });
  } catch {
    return []; // error-ignored: the raw output is in the log already, the digest is only a shortcut
  }
  let names = [...new Set(res.failNames)];
  if (!names.length && !res.errors.length) return [];
  // After a file rerun that accounted for every file (stillRedFiles), a file green on it is left out of the names; when
  // none of the names matches a still-red file (another path form), all stay: a name is never lost to a guess.
  let leftOut = 0;
  if (Array.isArray(stillRedFiles) && stillRedFiles.length) {
    const slash = (s) => String(s).replace(/\\/g, '/');
    const red = stillRedFiles.map(slash);
    const kept = names.filter((n) => {
      const file = slash(n.split(' > ')[0]);
      return red.some((f) => file === f || file.endsWith(`/${f}`));
    });
    if (kept.length) {
      leftOut = names.length - kept.length;
      names = kept;
    }
  }
  const lines = [`===== red gate digest: ${command} (lib/outputTrim.js; the full output is above in this log) =====`];
  // LOG-FULL-1: the kind line first (format in lib/outputTrim.js kindLine; GATE-RPC-1 and FAILFAST-RERUN-1 read it), then
  // the test file of each unhandled error vitest named, one per line as the FAIL names, so a file rerun can pick it.
  if (res.kindLine) lines.push(res.kindLine);
  for (const f of res.kind?.unhandledFiles ?? []) lines.push(`UNHANDLED ${f}`);
  if (leftOut) lines.push(`(${leftOut} FAIL name(s) of files green on the file rerun left out)`);
  if (names.length <= DIGEST_NAMES_ONE_PER_LINE) for (const n of names) lines.push(`FAIL ${n}`);
  else {
    // Many: every name still, packed to lines that fit the tail reader's line cut (lib/doneCheck.js LINE_MAX 400).
    let cur = '';
    for (const n of names) {
      const next = cur ? `${cur} ; ${n}` : `FAIL ${n}`;
      if (cur && next.length > DIGEST_LINE_CHARS) {
        lines.push(cur);
        cur = `FAIL ${n}`;
      } else cur = next;
    }
    if (cur) lines.push(cur);
  }
  if (res.errors.length) {
    const total = res.errors.reduce((n, e) => n + e.count, 0);
    lines.push(`Errors (${res.errors.length} unique of ${total}):`);
    for (const e of res.errors.slice(0, DIGEST_ERRORS)) lines.push(`  ${e.count > 1 ? `${e.count}x ` : ''}${e.line}`);
    if (res.errors.length > DIGEST_ERRORS) lines.push(`  +${res.errors.length - DIGEST_ERRORS} more unique error line(s) in the full log`);
  }
  lines.push(
    `Digest: ${names.length} FAIL name(s), ${res.errors.length} unique error line(s); ${res.dropped} passing or noise line(s) left out` +
      `${logPath ? `; full log: ${logPath}` : ''}`,
  );
  return lines;
}

/** The length of a minute for the progress lines (DP-4): 60 s, or QUEUE_GATE_MINUTE_MS in the tests. */
function progressMinuteMs() {
  const t = Number(process.env.QUEUE_GATE_MINUTE_MS);
  return Number.isFinite(t) && t > 0 ? t : 60_000;
}

/**
 * The median seconds of the last `n` green full runs in the time log text (gate rows of kind full, exit 0, not NOT
 * RUN), with how many there were; null when there are none (DP-4).
 */
function medianFullSec(text, n = 5) {
  const rows = require('./lib/gateHealth.js')
    .rowsFromText(text)
    .filter((r) => r.event === 'gate' && r.kind === 'full' && r.exit === 0 && Number.isFinite(r.duration_s) && !(Array.isArray(r.not_run) && r.not_run.length))
    .slice(-n);
  if (!rows.length) return null;
  const s = rows.map((r) => r.duration_s).sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { sec: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, runs: s.length };
}

/** One precheck command: runShell, and the output in its gate log file and the --log file. */
async function runCommand(command, { timeoutMs }) {
  const r = await runShell(command, { timeoutMs });
  const own = writeGateLog(command, `exit ${r.status ?? 'unknown'}${r.timedOut ? ', timeout' : ''}`, r.out);
  if (own && (r.status !== 0 || r.timedOut)) precheckRedLogs.push(own);
  if (logFile) fs.appendFileSync(logFile, `\n===== ${command} (exit ${r.status ?? 'unknown'}${r.timedOut ? ', timeout' : ''}) =====\n${logQuoted(r.out)}`);
  return r;
}

/** --precheck. Exit 0 green (or nothing to check), 1 red, 3 a check over its time budget, 2 setup error. */
async function precheckMode() {
  const P = require('./lib/gatePrecheck.js');
  const json = args.includes('--json');
  const exists = (rel) => fs.existsSync(path.join(cwd, rel)) || fs.existsSync(path.join(K.root, rel));
  const checks = P.checksFrom(K.gates, exists);
  const ch = changedFiles();
  if (ch.error) {
    if (json) console.log(JSON.stringify({ ok: false, status: 'ERROR', error: ch.error }));
    else console.error(`precheck: ${ch.error}`);
    return 2;
  }
  if (logFile) fs.writeFileSync(logFile, `gates --precheck in ${cwd} against ${ch.base}\n${ch.files.join('\n')}\n`);
  const t0 = Date.now();
  const r = await P.runPrecheck({ checks, changed: ch.files, run: runCommand, root: cwd });
  const totalSec = (Date.now() - t0) / 1000;
  const exit = r.ok ? 0 : r.status === 'TIMEOUT' ? 3 : 1;
  const ran = r.results.filter((x) => ['GREEN', 'RED', 'TIMEOUT'].includes(x.status));
  logRun({
    kind: 'precheck',
    ran: ran.map((x) => x.name),
    failed: ran.filter((x) => x.status !== 'GREEN').map((x) => x.name),
    durationSec: totalSec,
    exit,
    timedOut: r.status === 'TIMEOUT',
    durations: Object.fromEntries(ran.map((x) => [x.name, x.sec])),
    errors: P.rowErrors(r.results),
    logFiles: precheckRedLogs,
  });
  if (json)
    console.log(
      JSON.stringify(
        { ok: r.ok, status: r.status, stoppedAt: r.stoppedAt, base: ch.base, changed: ch.files, totalSec, checks: r.results },
        null,
        2,
      ),
    );
  else {
    for (const l of P.precheckLines(r, { changedCount: ch.files.length, base: ch.base, totalSec })) console.log(l);
    if (!r.ok && logFile) console.log(`full log: ${logFile}`);
    if (!r.ok && precheckRedLogs.length) console.log(`full output: ${precheckRedLogs.join(' ; ')}`);
  }
  return exit;
}

// ---- --quick / --full ---------------------------------------------------------------------------------------------------
const mode = quick ? 'quick' : full ? 'full' : 'delta';
// --delta runs the quick gate commands (against the proven base, see DELTA below).
const gateList = mode === 'delta' ? 'quick' : mode;
// GL-6: --class <U|K|D|D+> (a --quick run that receive or merge starts for one track): gates.byClass's list for that
// class (lib/gateClass.js; the caller already raised it to D+ on a protected path), else gates.quick.
const GATE_CLASS = option('--class');
if (GATE_CLASS != null && (mode !== 'quick' || !require('./lib/gateClass.js').CLASSES.includes(GATE_CLASS))) {
  console.error(`gates: --class needs --quick and one of ${require('./lib/gateClass.js').CLASSES.join(', ')}.`);
  process.exit(2);
}
const gates = GATE_CLASS
  ? require('./lib/gateClass.js').classList(K.gates, GATE_CLASS).commands
  : (Array.isArray(K.gates?.[gateList]) ? K.gates[gateList] : []).filter((g) => typeof g === 'string' && g.trim());
if (gates.length === 0 && mode === 'delta') {
  console.log('DELTA: no quick gates are set up in queue.config.json, so a delta run has nothing to run; use --full.');
  process.exit(2);
}
if (gates.length === 0) {
  console.log('no gates set up in queue.config.json');
  process.exit(0);
}
// FR-22: a full gate run does not start under the free-disk floor (loadGuard.minFreeDiskGb). Exit 7, as the load
// guard's "machine is full" stop elsewhere; an unreadable disk never holds.
if (mode === 'full') {
  const DL = require('./lib/loadSlots.js');
  const dm = DL.measure();
  const dh = DL.diskHold({ freeDiskGb: dm.freeDiskGb, minFreeDiskGb: DL.settingsFrom(K.loadGuard ?? {}, {}).minFreeDiskGb, root: dm.diskRoot });
  if (dh) {
    console.log(dh.line.replace('No new tracks start.', 'This full gate run does not start.'));
    process.exit(7);
  }
}
// --delta records a push proof, so it runs only where evidence is recorded, and only while gates.deltaProof is on.
if (mode === 'delta' && !require('./lib/gateEvidence.js').deltaProofOn(K)) {
  console.log('DELTA: gates.deltaProof is off, so the push check accepts only a full run on the tip; use --full.');
  process.exit(2);
}
if (mode === 'delta' && !evidenceWanted().wanted) {
  console.log(
    "DELTA: a delta run records the push proof, so it runs in the main checkout (or with --evidence); a track's own " +
      'run proves nothing here. Use --quick in your worktree.',
  );
  process.exit(2);
}

// ---- gateEvidence.mode external (owner decision B2): a green CI run on exactly this commit as the full gate ----
// Only for --full, only when this run records evidence (the orchestrator's side: --evidence or the main checkout, never
// a track's own run), only on a clean tree. gh lists the runs for HEAD's sha; every name in gateEvidence.external must
// have its newest run completed green on exactly that sha (lib/gateEvidence.js externalCheck). Then an external-ci entry
// is recorded and nothing runs here. Otherwise the reason is printed and the full gate runs here as in own. An empty list
// counts nothing, and says so. QUEUE_CI_GH: a module whose default export (args) => { code, out } replaces gh (the
// tests, as for ravenseat push-check --watch-ci; never set it otherwise).
if (mode === 'full' && require('./lib/gateEvidence.js').modeOf(K) === 'external' && evidenceWanted().wanted) {
  const GE = require('./lib/gateEvidence.js');
  const names = GE.externalNames(K);
  let reason = null;
  if (!names.length) reason = GE.externalCheck([], { sha: START.sha, names }).reason;
  else if (START.clean !== true) reason = 'the tree has uncommitted tracked changes, so a CI run on the commit does not cover it';
  else if (!START.sha) reason = 'no commit to ask about';
  else {
    const out = await ghRunList(START.sha);
    if (out.error) reason = out.error;
    else {
      const c = GE.externalCheck(out.runs, { sha: START.sha, names });
      if (c.ok) {
        const file = evidenceFile();
        const entry = GE.externalEntry({
          sha: START.sha,
          setupHash: GE.setupHash(K.gates),
          gates,
          checks: c.checks,
          branch: (git('rev-parse', '--abbrev-ref', 'HEAD') || '').trim() || null,
        });
        if (file && GE.append(file, entry, { waitMs: GE.lockWaitMs(K) })) {
          console.log(`EXTERNAL CI GREEN: ${c.reason}; recorded as the full gate for that commit (gateEvidence.mode external). Nothing ran here.`);
          process.exit(0);
        }
        reason = 'the evidence store could not be written';
      } else reason = c.reason;
    }
  }
  console.log(`EXTERNAL CI: ${reason}. The full gate runs here.`);
}

// FULL-HINT (FR-50): when only tests and docs changed since the newest full run on the first-parent line (the same plan
// --delta and the push check read, lib/gateEvidence.js deltaPlan), a --delta run proves this tip in about a minute.
// One line, then the full run goes on (no stop). Only where --delta could run: evidence recorded, deltaProof on, a
// clean committed tip. Any error reading the store or git just leaves the line out.
if (mode === 'full' && START.sha && START.clean === true && evidenceWanted().wanted) {
  try {
    const GE = require('./lib/gateEvidence.js');
    const file = evidenceFile();
    if (file && GE.deltaProofOn(K)) {
      const plan = GE.deltaPlan(GE.readStore(file).entries, { sha: START.sha, cfg: K, git: (a) => git(...a) });
      if (plan.ok) {
        // Review L2 (fix round 2): a red base is worded apart: --delta proves the tip only when that run's failing files
        // pass in it, so the line says "can prove" and names the rerun.
        const since = `only tests and docs changed since the ${plan.red ? 'red' : 'green'} full run at ${plan.base.slice(0, 12)}, ${plan.back} commit(s) back`;
        const hint = plan.red
          ? `FULL: delta can prove this: ravenseat gates --delta (${since}; it proves the tip only if that run's failing files pass now). The full run goes on.`
          : `FULL: delta proves this: ravenseat gates --delta (${since}). The full run goes on.`;
        console.log(hint);
        if (logFile) fs.appendFileSync(logFile, `${hint}\n`);
      }
    }
  } catch {
    /* error-ignored: the hint is advice only; the full run goes on without it */
  }
}

/** gh run list for a sha: { runs } or { error }. The real gh, or the QUEUE_CI_GH test module. Never throws. */
async function ghRunList(sha) {
  const args = ['run', 'list', '--commit', sha, '--json', 'databaseId,name,workflowName,status,conclusion,headSha', '--limit', '100'];
  try {
    let r;
    if (process.env.QUEUE_CI_GH) {
      const { pathToFileURL } = await import('node:url');
      const mod = await import(pathToFileURL(path.resolve(process.env.QUEUE_CI_GH)).href);
      r = await mod.default(args);
    } else {
      // Through cli/ghRun.mjs: a 20 s limit, so a gh that does not answer cannot hold the gate run (ARK-1 T3).
      const { ghSpawn } = await import('./cli/ghRun.mjs');
      const x = ghSpawn(args, { cwd });
      if (x.missing) return { error: 'gh (the GitHub CLI) was not found' };
      if (x.timedOut) return { error: 'gh run list did not answer within 20 s' };
      r = { code: x.code ?? 1, out: x.out };
    }
    if (r?.code !== 0) return { error: `gh run list failed (exit ${r?.code ?? '?'})` };
    const runs = JSON.parse(String(r.out ?? ''));
    return Array.isArray(runs) ? { runs } : { error: 'gh run list gave no list' };
  } catch (e) {
    return { error: `gh run list could not be read (${e?.message ?? e})` };
  }
}

// ---- The gate queue and the memory sampling (lib/gateQueue.js, lib/gateLoad.js) ----
const GL = require('./lib/gateLoad.js');
const LS = require('./lib/loadSlots.js');

/** The load guard's limit in effect (the queue's own value wins, as for fill), or null when off or unknown. */
function loadLimit() {
  try {
    const { dataFolder } = require('./lib/queueConfig.js');
    let queue = null;
    try {
      queue = JSON.parse(fs.readFileSync(path.join(dataFolder(), 'queue.json'), 'utf8'));
    } catch {
      queue = null; // no queue yet: the config's value
    }
    return require('./lib/logic/guards.js').minFreeMemoryFor(queue);
  } catch {
    return null;
  }
}

// --timeout-sec <n>: one time budget for the whole run (ravenseat receive and merge always pass config().baseGate.timeoutSec,
// so a hanging gate cannot hold them forever). GQ-1: it runs from when the run was asked for (RUN_T0), so a wait for the
// gate queue or the evidence lock counts against it; each gate gets what is left; a gate over it is red. As for the done
// command, on Windows a child the shell started can live on until it ends by itself.
// Without --timeout-sec, a run outside the main checkout (a track's own `ravenseat gates --quick`) gets gates.timeoutSec
// (null = baseGate.timeoutSec, 0 = no budget), so a hanging test cannot hold a track until its agent is stopped. The
// main checkout gets baseGate.timeoutSec x 2 unless one is passed (its waits still end at gateQueue.maxWaitMin).
const budgetOption = option('--timeout-sec');
const ownBudget = K.gates?.timeoutSec ?? K.baseGate?.timeoutSec ?? 0;
// GT-1: `let`, as a --quick command's dynamic budget (below) can raise both once its pick is known.
let budgetSec = budgetOption != null ? Number(budgetOption) : evidenceWanted().mainTree === true ? (Number(K.baseGate?.timeoutSec) || 900) * 2 : Number(ownBudget) || 0;
let budgetSource = budgetOption != null ? '--timeout-sec' : K.gates?.timeoutSec != null ? 'gates.timeoutSec' : 'baseGate.timeoutSec';
// GT-1: the dynamic budget (lib/gateBudget.js) of a --quick command that prints its pick (scripts/test-changed.mjs
// --gate): the pick x the p90 seconds per file, or the full-suite budget for a FULL pick, clamped between budgetSec (the
// floor) and gates.budgetCeilingSec. Only where the caller's own cap allows it: no --timeout-sec, or --dynamic-budget
// beside it (receive and merge size their cap with lib/gateBudget.js capSec). The owner's gates.timeoutSec stays fixed.
const GBUD = require('./lib/gateBudget.js');
const BUDGET_SETUP = GBUD.setupFrom(K);
const DYNAMIC_BUDGET =
  mode === 'quick' &&
  GBUD.applies({ setup: BUDGET_SETUP, floorSec: budgetSec, source: budgetSource, timeoutOption: budgetOption, dynamicFlag: args.includes('--dynamic-budget') });

// Waiting comes first: everything below binds this run to the state when its commands start, not when it was asked for.
// GATE-FASTLANE-1: the fast lane (QUEUE_GATE_LANE) is for a --quick run only; any other mode reads it as unset.
const LANE_ENV_NOW = mode === 'quick' ? process.env : { ...process.env, [GQ.LANE_ENV]: '' };
const QUEUE_SETUP = GQ.setupFrom(K, LANE_ENV_NOW);
// GATE-FASTLANE-1: receive put this run in the fast lane (QUEUE_GATE_LANE=fast, lib/gateQueue.js receiveLane): its slot
// is one of the fast lane's (setupFrom), and its budget is capped at gateQueue.fastMaxMin; a run that reaches the cap is
// no verdict and runs again in the normal lane (after the gate commands, below). Only a --quick run; the full gate and
// `ravenseat heavy` keep their lanes. The lane has gate slots of its own, not an evidence lock of its own; since
// EVIDENCE-LOCK-1 a run holds that lock only to open its window and to record (milliseconds), so a fast-lane run next
// to a merge's full run no longer waits for the whole full run.
const LANE_CAP_SEC = QUEUE_SETUP.lane === 'fast' && mode === 'quick' ? Math.round(QUEUE_SETUP.fastMaxMin * 60) : null;
const UNCAPPED_BUDGET_SEC = budgetSec;
// Hotfix 13.12 (P1-7): true once the lane's cap is what bounds this run's budget (its own budget was longer, or none, or
// a pick asked for more). A caller's --timeout-sec under the cap is the run's own budget: a gate that reaches it is a
// timeout verdict, never the no-verdict rerun in the normal lane.
let laneCapBinds = false;
if (LANE_CAP_SEC && (!(budgetSec > 0) || budgetSec > LANE_CAP_SEC)) {
  budgetSec = LANE_CAP_SEC;
  budgetSource = 'gateQueue.fastMaxMin, the fast lane';
  laneCapBinds = true;
}
if (LANE_CAP_SEC) console.log(`FAST LANE: this quick gate runs in the fast lane; its budget is at most ${LANE_CAP_SEC} s (gateQueue.fastMaxMin).`);
if (LANE_CAP_SEC) LAYERS.add('fastLane'); // GATE-COUNT-1
if (mode === 'delta') LAYERS.add('delta'); // GATE-COUNT-1
// The longest budget this run can get: what a holder's age ceiling must allow. Hotfix 13.12 (P1-7): after the lane cap,
// so a fast-lane run's lease never reaches a full-suite budget it can never get (a pick raises it to the cap at most).
const MAX_BUDGET_SEC = !DYNAMIC_BUDGET ? budgetSec : LANE_CAP_SEC ? LANE_CAP_SEC : GBUD.capSec(K, UNCAPPED_BUDGET_SEC);
// The floor of every command's dynamic budget: the run's own budget (after the lane cap), before any pick raised it.
const BUDGET_FLOOR_SEC = budgetSec;
// GQ-1 item 2: a run inside another gate run (the mark its parent put in the environment) never waits for the slot an
// ancestor holds: it runs at once, and says so. Only an explicit QUEUE_GATE_QUEUE=on (a caller with its own queue folder,
// such as a test of the queue) still queues; that wait ends too (waitDeadline).
const PARENT = GQ.parentMark(process.env);
const SKIP_QUEUE = !!PARENT && !/^(1|on|true|yes)$/i.test(String(process.env.QUEUE_GATE_QUEUE ?? '').trim());
if (PARENT && (mode === 'quick' || mode === 'full' || mode === 'delta') && (SKIP_QUEUE || nestedInStore()))
  console.log(
    `NESTED: this run is inside gate run pid ${PARENT.pids.at(-1)}, so it does not wait for ` +
      `${[SKIP_QUEUE ? 'the gate queue' : null, nestedInStore() ? 'the evidence lock its parent holds, and it records no evidence' : null].filter(Boolean).join(' or for ')}.`,
  );

/**
 * When a wait gives up (GQ-1 item 1): the run's budget or gateQueue.maxWaitMin from the wait's start, the earlier.
 * Null when neither applies.
 */
function waitDeadline() {
  return GQ.waitEnd({ runT0: RUN_T0, budgetSec, maxWaitMin: QUEUE_SETUP.maxWaitMin, afterWait: GQ.budgetAfterWait(QUEUE_SETUP) }).end;
}

/** A wait that gave up: one line (in the log too), no gate command, no evidence, exit 3 (not completed, never red). */
function notCompleted(what, got, end) {
  const afterWait = GQ.budgetAfterWait(QUEUE_SETUP);
  // With afterWait (every priority since U2) only maxWaitMin 0 lets the budget, counted from the wait's start, end the
  // wait (GQ.waitEnd); name that budget then, not "maxWaitMin (0 min)".
  const because =
    budgetSec > 0 && !afterWait && end >= GQ.budgetDeadline(RUN_T0, budgetSec)
      ? `the time budget of this run (${budgetSec} s, ${budgetSource}) counts the wait and ran out`
      : budgetSec > 0 && afterWait && !(QUEUE_SETUP.maxWaitMin > 0)
        ? `the time budget of this run (${budgetSec} s, ${budgetSource}) ran out while it waited (gateQueue.maxWaitMin 0: the budget ends the wait)`
        : `the wait reached gateQueue.maxWaitMin (${QUEUE_SETUP.maxWaitMin} min)`;
  const text = GQ.giveUpLine({ what, holders: got.holders ?? [], waitSec: got.waitSec, because });
  console.log(text);
  if (logFile) fs.writeFileSync(logFile, `gates --${mode} in ${cwd}\n${text}\n`);
  process.exit(3);
}

/**
 * LH-15: this run lost the slot or evidence lock it held (taken over while it ran: a sleep or a clock jump made it look
 * silent). One line (in the log too), the running command's tree ended, no evidence, exit 3: not completed, never red.
 */
function lostHold(what, why) {
  const text = GQ.lostLine(what, why);
  console.log(text);
  try {
    if (logFile) fs.appendFileSync(logFile, `${text}\n`);
  } catch {
    // error-ignored: the line is on stdout already
  }
  if (runningChild) killTree(runningChild);
  process.exit(3);
}

// The evidence lock (red team RT-03, __tests__/redteam/rt03-two-sessions.test.ts). EVIDENCE-LOCK-1: a recording run
// holds it only to open its window (lib/gateEvidence.js openWindow: the snapshot the tamper check compares, kept in this
// process) and, after its commands, to record (recordRun); the gate commands of two runs of one project run side by
// side, and a write another run made under the lock during the window is no tampering, while a write outside it still is
// (measured 13.12 before: one merge's full run held it 1,605 s and receives waited 20-30 min). The slot mechanism of the
// gate queue (a dead holder is taken over). A nested run (a gate command that runs gates.mjs) never waits for the lock: it
// records no evidence (evidenceWanted, GQ-1). Every wait ends (waitDeadline); fail open as the gate queue: a lock folder
// that cannot be used means the old behaviour, never a stuck gate.
// LH-T2 (lock and hang audit 07.12). LH-1: a run never holds a machine gate slot while it waits for its project's lock.
// The slot comes first (its place in line stays as it was); then ONE try at the lock. When another run holds the lock,
// the slot is given back at once, the run waits for the lock without it, and then takes its turn in the slot line again
// (holding the lock while it waits for a slot is the safe order: a slot holder never waits for a lock). So one slow
// project can never block every gate on the machine. LH-2: the lock holder beats like a slot holder and declares no age
// ceiling, so a live, beating run is never taken over (a waiter ends NOT COMPLETED at its deadline instead). LH-15: both
// holders check at each beat that what they hold is still their own, and end NOT COMPLETED when it is not (lostHold).
let waitSec = null;
const NEEDS_SLOT = !SKIP_QUEUE && GQ.needsSlot({ setup: QUEUE_SETUP, kind: mode, lastSec: GQ.lastDurationSec(timeLogText(), mode) });

/** Waits for a gate queue slot (the run's place in line), and holds it with a heartbeat and a progress note. */
async function takeSlot() {
  const branchNow = (git('rev-parse', '--abbrev-ref', 'HEAD') || '').trim() || null;
  // The place in line (lib/gateQueue.js): base runs (the main checkout: after a merge, before a push, machine --measure)
  // go before receive runs on a track's worktree, and those before a track's own runs; then first come, first served.
  const cls = GQ.priorityClass({ mainTree: inMainTree(), evidence: args.includes('--evidence') });
  // GQ-1 item 4: the slot count is read again on every poll, so raising gateQueue.slots reaches this wait.
  let slotsNow = () => QUEUE_SETUP.slots;
  try {
    slotsNow = GQ.slotsReader(require('./lib/queueConfig.js').configFile(), QUEUE_SETUP.slots, { env: LANE_ENV_NOW });
  } catch {
    // error-ignored: no config file to read again; the count at the start stays
  }
  const end = waitDeadline();
  const got = await GQ.acquireWait({
    root: QUEUE_SETUP.root,
    slots: slotsNow,
    deadline: end,
    who: {
      project: K.projectName ?? path.basename(K.root),
      // Two clones with one name: the receive supersedes only its own clone's waiter (supersedeTrackWaiters).
      root_key: require('node:crypto').createHash('sha256').update(path.resolve(K.root)).digest('hex').slice(0, 12),
      kind: mode,
      track: option('--track') ?? TL.trackFromBranch(branchNow, K.branchPrefix),
      ...GQ.beatFields(QUEUE_SETUP),
    },
    order: { cls, agingMs: QUEUE_SETUP.agingMin * 60_000, prio: QUEUE_SETUP.priority },
    onWait: (holders, info) => console.log(GQ.waitLine(holders, { slots: slotsNow(), ...info, prio: QUEUE_SETUP.priority, afterWait: GQ.budgetAfterWait(QUEUE_SETUP) })),
  });
  // FIXUSER-4 (FR-72): ravenseat receive of this task runs the gates on the delivered tip itself; this queued run stops.
  if (got.superseded) {
    const text = GQ.supersededLine(got.superseded, option('--track') ?? TL.trackFromBranch(branchNow, K.branchPrefix));
    console.log(text);
    try {
      if (logFile) fs.appendFileSync(logFile, `${text}\n`);
    } catch {
      // error-ignored: the line is on stdout already
    }
    process.exit(3);
  }
  if (got.gaveUp) notCompleted('a gate queue slot', got, end);
  slot = got.slot;
  if (slot && QUEUE_SETUP.staleMin > 0) slotBeat = GQ.startBeat(slot, { onLost: (why) => lostHold('its gate queue slot', why) });
  if (slot && QUEUE_SETUP.stuckMin > 0) slotProgress = GQ.startProgress(slot);
  waitSec = (waitSec ?? 0) + got.waitSec;
  if (got.failedOpen) console.log(`GATE QUEUE: ${QUEUE_SETUP.root} cannot be used, so this run goes without the queue.`);
  if (got.waitSec >= 1) START = startState();
}

if (NEEDS_SLOT) await takeSlot();

let evidenceSlot = null;
let evidenceBeat = null;
/** HF2-GATE (B2b): the extra tries at the evidence lock while the slot is held, 100 ms apart (2 s at most). */
const FIRST_LOCK_TRIES = 20;
/**
 * Gives the evidence lock back (beat first, then the folder). EVIDENCE-LOCK-1: called right after this run's window is
 * open, so the lock is never held while the gate commands run; again at exit, where it does nothing when it is back.
 */
function releaseEvidenceLock() {
  evidenceBeat?.stop();
  evidenceBeat = null;
  if (evidenceSlot) GQ.release(evidenceSlot);
  evidenceSlot = null;
}
process.on('exit', releaseEvidenceLock);
/**
 * AUD-B2-3 (claim 10a): a run that waited in the evidence lock's line leaves the line's folder (<store>.lock/waiting,
 * lib/gateQueue.js joinLine) behind once its ticket is gone. At exit it goes when it is empty; rmdir never removes a folder
 * with another waiter's ticket in it, and a waiter whose folder went writes its ticket again at its next look.
 */
let waitedForEvidenceLock = false;
process.on('exit', () => {
  if (!waitedForEvidenceLock) return;
  try {
    fs.rmdirSync(path.join(require('./lib/gateEvidence.js').lockRoot(evidenceFile()), 'waiting'));
  } catch {
    // error-ignored: not empty (another run waits), or not there
  }
});
// EVIDENCE-LOCK-1: this run's window on the store (lib/gateEvidence.js openWindow): its snapshot for the tamper check,
// kept in this process only. recordRun closes it; any other end of the run closes it here.
let evidenceWindow = null;
// Review r1: the OS check of other writers' sealed run files while this run's commands run (lib/gateEvidence.js
// watchWindow, review r2: in a worker thread, so the clean copy's setup or the lock wait here never stops it). It hangs
// on the window (window.watch): recordRun stops it under the lock, after this run's own check.
/** `handOver`: the fast lane's cap (this run reruns itself in the normal lane, lib/gateEvidence.js closeWindow). */
function closeEvidenceWindow({ handOver = false } = {}) {
  if (evidenceWindow) require('./lib/gateEvidence.js').closeWindow(evidenceWindow, { handOver });
  evidenceWindow = null;
}
process.on('exit', () => closeEvidenceWindow());
/** Opens this run's window while it holds the lock (or failed open without it), then gives the lock back at once. */
function openEvidenceWindow() {
  const GE = require('./lib/gateEvidence.js');
  // Review r2 F-L1: the OS queries (own start time, gone windows) ran before the lock (prepareWindow below).
  const o = GE.openWindow(evidenceFile(), { lockHeld: true, ceilingSec: leaseStartSec(), prune: false });
  releaseEvidenceLock();
  evidenceWindow = o.opened ? o.window : null;
  if (evidenceWindow) GE.watchWindow(evidenceWindow);
  if (!o.opened) console.log('EVIDENCE: this run could not open its window on the evidence store, so it records no evidence.');
}
if (evidenceWanted().wanted && evidenceFile()) {
  const branchNow = (git('rev-parse', '--abbrev-ref', 'HEAD') || '').trim() || null;
  const GE = require('./lib/gateEvidence.js');
  GE.prepareWindow(evidenceFile());
  const lockRoot = GE.lockRoot(evidenceFile()); // RACE-1b: the one lock root lib/gateEvidence.js uses
  const who = {
    project: K.projectName ?? path.basename(K.root),
    kind: mode,
    track: option('--track') ?? TL.trackFromBranch(branchNow, K.branchPrefix),
    // LH-T2c (review L2): a ceiling from the budget, so a holder that beats but hangs is taken over once this run must
    // have ended: the first run and the two reruns (command and file), each with a fresh budget, plus 10 minutes.
    // Only a run without a budget keeps ceilingSec 0 (never taken by age while it lives and beats). GT-1b (review L3):
    // from the budget granted now, not the ceiling a pick could reach; a pick that raises the budget raises it
    // (raiseLease, from dynamicBudgetFor). GT-LEASE-1: never under one long full run (leaseStartSec).
    // FAILFAST-RERUN-1: the pass over the commands a fail-fast run skipped (after a green file rerun, a fresh budget)
    // takes the command rerun's place: a run with that pass never gets a command rerun (ranAfterFileRerun in RERUN), so
    // it still fits in the three budgets (first run, file rerun, skipped commands).
    ...GQ.beatFields(QUEUE_SETUP, { liveKept: true, ceilingSec: leaseStartSec() }),
    // EVLOCK-FAIR-1: a merge's gate run (merge passes --merge) is first in the lock's line, and its holder and ticket say so.
    ...(MERGE_RUN ? { merge: true } : {}),
  };
  // One try while the slot is held (never taking a holder that only looks silent: that needs a waiter's second look).
  // EVLOCK-FAIR-1: only when nobody waits in the lock's line, so a run that arrives as the lock comes free never takes it
  // ahead of a waiter (readLine drops a dead waiter's ticket).
  const lineEmpty = GQ.readLine(lockRoot).length === 0;
  const tryLock = () => GQ.tryAcquire({ root: lockRoot, slots: 1, who, confirm: GQ.takesGoneOnly });
  let first = slot && lineEmpty ? tryLock() : null;
  // HF2-GATE (B2b): since EVIDENCE-LOCK-1 a holder keeps the lock for milliseconds (open a window, record), so a held
  // lock at the first try is given a short, bounded second look (FIRST_LOCK_TRIES x 100 ms, still nobody in the lock's
  // line) before the slot goes back and the run goes to the end of the slot line.
  for (let i = 0; first && !first.ok && !first.failed && first.holders?.length && i < FIRST_LOCK_TRIES; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (GQ.readLine(lockRoot).length) break;
    first = tryLock();
  }
  // The lock holder beats from the moment it holds the lock, also while it waits for its slot again.
  const holdLock = (s) => {
    evidenceSlot = s;
    if (s && QUEUE_SETUP.staleMin > 0) evidenceBeat = GQ.startBeat(s, { onLost: (why) => lostHold('the evidence lock of this project', why) });
  };
  if (first?.ok) {
    lockWaitSec = 0; // GATE-COUNT-1: the lock at once
    holdLock(first.slot);
    openEvidenceWindow();
  } else {
    // Only when another run holds the lock: a lock folder with a file error fails open in acquireWait, slot kept.
    // EVLOCK-FAIR-1: no try at all (first null) means others wait in the lock's line: the slot goes back as well.
    const gaveBack = !!slot && (!first || first.holders.length > 0);
    if (gaveBack) {
      releaseSlot();
      console.log('GATE QUEUE: the evidence lock of this project is held by another run, so this run gives its slot back while it waits for the lock, then takes its turn in line again.');
    }
    const end = waitDeadline();
    // EVLOCK-FAIR-1 item 3: a heartbeat line while it waits (once a minute), also into the output of the wait-mode run
    // this run is part of (merge captures its gate run's stdout until it ends), so `merge --wait` shows the wait.
    const lockT0 = Date.now();
    const beatOut = MERGE_RUN ? GQ.waitRunOutFile(process.env) : null;
    const lockHeartbeat = setInterval(() => {
      const ahead = GQ.orderWaiters(GQ.readLine(lockRoot, { prune: false }), { agingMs: GQ.evidenceLockOrder({ agingMin: QUEUE_SETUP.agingMin }).agingMs });
      const mine = ahead.findIndex((t) => t.pid === process.pid);
      const line = GQ.lockBeatLine({
        waitedMs: Date.now() - lockT0,
        holders: GQ.heldBy(lockRoot, 1).filter((h) => h.pid != null),
        merge: MERGE_RUN,
        position: mine >= 0 ? mine + 1 : null,
        ahead: mine >= 0 ? mine : 0,
      });
      console.log(line);
      try {
        if (beatOut) fs.appendFileSync(beatOut, `${line}\n`);
      } catch {
        // error-ignored: the line is on stdout already
      }
    }, 60_000);
    // EVLOCK-FAIR-1 review L1: the timer never holds the process open, and a throw in the wait still clears it.
    lockHeartbeat.unref?.();
    let got;
    waitedForEvidenceLock = true;
    try {
      got = await GQ.acquireWait({
      root: lockRoot,
      slots: 1,
      pollMs: 250,
      deadline: end,
      who,
      // EVLOCK-FAIR-1: a line of tickets, merge first, then by arrival (before: whoever polled first after a release).
      order: GQ.evidenceLockOrder({ merge: MERGE_RUN, agingMin: QUEUE_SETUP.agingMin }),
      onWait: (holders) =>
        console.log(
          `EVIDENCE: another gate run of this project is recording evidence (${holders.map((h) => `${h.track ?? h.kind ?? '?'}, pid ${h.pid ?? '?'}`).join('; ')}); ` +
            'this run waits for it, so neither reads the other as tampering. ' +
            (GQ.budgetAfterWait(QUEUE_SETUP)
              ? 'The wait does not count against the time budget of this run and ends at gateQueue.maxWaitMin.'
              : 'The wait counts against the time budget of this run and ends at gateQueue.maxWaitMin.') +
            (LANE_CAP_SEC ? ' The fast lane has gate slots of its own, not an evidence lock of its own, so it does not skip that run.' : ''),
        ),
      });
    } finally {
      clearInterval(lockHeartbeat);
    }
    if (got.gaveUp) notCompleted('the evidence lock of this project', got, end);
    // GATE-COUNT-1: recorded as lock_wait_sec; the slot wait after it goes into waitSec (takeSlot) as before.
    if (Number.isFinite(got.waitSec)) lockWaitSec = got.waitSec;
    holdLock(got.slot);
    if (got.waitSec >= 1) START = startState();
    // EVIDENCE-LOCK-1: the window opens and the lock goes back before the wait for the slot again.
    openEvidenceWindow();
    if (gaveBack) {
      // The window's ceiling counts from its opening, so a long wait for the slot again could pass it and let another
      // run compact the store under this run (audit 11.12, then for the lock): the ceiling is raised by that wait
      // (leaseCeilingSec is 3 x budget + 10 min, so a third of the wait on the budget adds the whole wait).
      // HF2-GATE (B2b): raised BEFORE the wait as well, by the longest the wait can take (its deadline): a window whose
      // `until` passed during the wait is no longer live, so another run compacted the store or pruned this window under
      // it and this run's own record read that as tampering. A wait with no end takes the most a window gets (24 h); a
      // run without a budget has that already (leaseStartSec 0).
      const slotEnd = waitDeadline();
      const maxWaitSec = Number.isFinite(slotEnd) ? Math.max(0, (slotEnd - Date.now()) / 1000) : 24 * 3600;
      if (budgetSec > 0) raiseLease(budgetSec + maxWaitSec / 3);
      const t = Date.now();
      await takeSlot();
      const waitedSec = Math.round((Date.now() - t) / 1000);
      if (waitedSec > 0 && budgetSec > 0) raiseLease(budgetSec + waitedSec / 3);
    }
  }
}

if (logFile) fs.writeFileSync(logFile, `gates --${mode} in ${cwd}\n`);

// ---- The clean copy (lib/gateClean.js, gates.runner clean, GOS-1) ----
// After the waits above, so a run waiting for a slot holds no copy. Everything is set up before the first command; a
// failure runs none of them and says so in one line, which receive reads (lib/gateBroken.js setupRed).
const GC = require('./lib/gateClean.js');
const CLEAN_SETUP = GC.setup(K);
const CLEAN = GC.decide({
  setup: CLEAN_SETUP,
  // --delta never: its clean-tree check after the run looks at the worktree the commands ran in.
  kind: mode === 'delta' ? null : GC.runKind({ mode, mainTree: inMainTree(), evidence: args.includes('--evidence') }),
  forced: args.includes('--clean') && mode !== 'delta',
});
if (CLEAN.clean) await setUpCleanCopy();

/** Makes the clean copy and points the gate commands at it, or ends the run red with the one setup line. */
async function setUpCleanCopy() {
  const setupRed = (reason) => {
    const text = `${GC.SETUP_RED} ${reason}`;
    console.log(text);
    console.log(
      'No gate command ran. Fix the setup, list an ignored file the tests need in gates.clean.include, or set gates.runner ' +
        'worktree (the run in place).',
    );
    if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
    removeCleanCopy();
    process.exit(1);
  };
  const { dataFolder } = require('./lib/queueConfig.js');
  const base = path.join(dataFolder(), GC.FOLDER);
  // Old copies first (a killed run's, a kept red one past its time): our names only, the process gone, links first.
  const swept = GC.sweep({ base, gitCwd: cwd, afterHours: GC.runSweepHours(CLEAN_SETUP) });
  if (swept.removed) console.log(`CLEAN COPY: swept ${swept.removed} old cop${swept.removed === 1 ? 'y' : 'ies'} from earlier runs.`);
  for (const k of swept.kept) console.log(`CLEAN COPY: an old copy stays: ${k.reason}.`);
  if (!START.sha) setupRed('no commit to copy (git rev-parse HEAD failed)');
  if (START.clean === false)
    console.log(`NOTE: ${cwd} has uncommitted tracked changes; the clean copy checks the commit ${START.sha.slice(0, 12)} only.`);
  const made = GC.make({ base, cwd, sha: START.sha, copy: CLEAN_SETUP.copy });
  if (made.name) cleanCopy = { base, name: made.name, folder: made.folder };
  if (!made.ok) setupRed(made.error);
  const folder = made.folder;
  const inc = GC.copyIncluded({ folder, from: cwd, include: CLEAN_SETUP.include });
  if (!inc.ok) setupRed(inc.error);
  if (inc.absent.length) console.log(`CLEAN COPY: gates.clean.include lists ${inc.absent.join(', ')}, which is not in ${cwd}; the copy goes without it.`);
  // Dependencies: linked to the folder the worktree uses (link), installed from the copy's lockfile (install), or
  // installed only when that lockfile differs from the one beside the linked folder (auto).
  const GCOV = require('./lib/gateCoverage.js');
  const links = require('./lib/orchestratorHelp.js').trackLinks(K.sharedLinks);
  const from = [cwd, K.root];
  const isModules = (rel) => rel.split('/').pop() === 'node_modules';
  let linkedLock = null;
  for (const root of from) {
    try {
      linkedLock = GCOV.lockHash(path.dirname(fs.realpathSync(path.join(root, 'node_modules'))));
      break;
    } catch {
      // not here
    }
  }
  const install = GC.wantsInstall({ dependencies: CLEAN_SETUP.dependencies, copyLock: GCOV.lockHash(folder), linkedLock });
  const linked = GC.linkShared({ base, name: made.name, folder, links, from, skip: (rel) => install && isModules(rel) });
  if (!linked.ok) setupRed(linked.error);
  runCwd = folder;
  if (install) {
    const command = GC.installCommand(folder);
    if (!command) setupRed('the dependencies are to be installed, but the commit has no lockfile (package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock)');
    console.log(`CLEAN COPY: installing the dependencies from the commit's lockfile: ${command}`);
    // The track's code (its postinstall scripts) runs here: the scrubbed environment, as for every gate command.
    const r = await runShell(command, { timeoutMs: (Number(K.baseGate?.timeoutSec) || 900) * 1000 });
    if (logFile) fs.appendFileSync(logFile, `\n===== clean copy install: ${command} (exit ${r.status ?? 'unknown'}) =====\n${logQuoted(r.out)}`);
    if (r.status !== 0 || r.timedOut) {
      const program = require('./lib/gateBroken.js').cannotRun({ command, exit: r.status ?? 1, output: r.out, timedOut: false });
      setupRed(
        program
          ? `the program ${program} is not found, so the dependencies cannot be installed`
          : `the install failed (${command}, ${r.timedOut ? 'over its time budget' : `exit ${r.status ?? 'unknown'}`})`,
      );
    }
  }
  cleanRun = { copy: CLEAN_SETUP.copy, dependencies: install ? 'install' : 'link' };
  console.log(
    `CLEAN COPY: ${START.sha.slice(0, 12)} in ${folder} (${CLEAN_SETUP.copy === 'worktree' ? 'git worktree' : 'git archive'}, ` +
      `dependencies ${install ? 'installed' : 'linked'}${CLEAN.source === '--clean' ? ', --clean for this run' : ''}); the gate commands run there.`,
  );
}

/** What the clean copy could see beyond the commit (lib/gateCoverage.js), when this run records evidence. */
function cleanCoverageNow(want) {
  if (!want.wanted || !cleanRun) return null;
  try {
    const GCOV = require('./lib/gateCoverage.js');
    const links = require('./lib/orchestratorHelp.js').trackLinks(K.sharedLinks);
    if (CLEAN_SETUP.copy !== 'worktree') return { sharedLinks: GCOV.sharedLinksIn(runCwd, links), untracked: null, ignoredPresent: null };
    return GCOV.readCoverage({
      top: runCwd,
      links,
      git: (...a) => {
        const r = spawnSync('git', ['-C', runCwd, '-c', 'core.fsmonitor=false', ...a], { encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true });
        return r.status === 0 ? r.stdout : null;
      },
    });
  } catch {
    return null; // error-ignored: the entry is then without the counts, which reads as unknown
  }
}

// ---- --delta (DP-1): the proven base and the class of the change, from the store and git, after every wait ----
if (mode === 'delta') {
  const GE = require('./lib/gateEvidence.js');
  const stop = (code, text) => {
    console.log(text);
    if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
    process.exit(code);
  };
  if (!START.sha) stop(1, 'DELTA: git cannot read HEAD here.');
  if (START.clean !== true) stop(1, 'DELTA: the tree has uncommitted tracked changes; commit them first (the proof is for a commit).');
  const entries = GE.readStore(evidenceFile()).entries;
  // The same plan the push check reads (lib/gateEvidence.js deltaPlan): the newest full run on the first-parent line,
  // never an older green one past a red (dp1 r1 #11), and git's class of the change since.
  const plan = GE.deltaPlan(entries, { sha: START.sha, cfg: K, git: (a) => git(...a) });
  if (plan.onTip === 'green') stop(0, `DELTA: the full gate is already green on ${START.sha.slice(0, 12)}; nothing to prove.`);
  if (plan.onTip === 'red') stop(1, `DELTA NOT POSSIBLE: the full gate is red on ${START.sha.slice(0, 12)} itself; fix it and run --full.`);
  if (!plan.ok) stop(1, `DELTA NOT POSSIBLE: ${plan.why}.`);
  const counted = String(git('rev-list', '--count', `${plan.base}..${START.sha}`) ?? '').trim();
  const back = /^\d+$/.test(counted) ? Number(counted) : plan.back;
  DELTA = { base: plan.base, back, cls: plan.cls, red: plan.red };
  const said = plan.red
    ? `a red full gate run (${back} commit(s) back) whose ${plan.red.length} failing test file(s) all changed since`
    : `a green full gate run (${back} commit(s) back)`;
  const intro = `DELTA: base ${plan.base.slice(0, 12)} has ${said}; since then ${require('./lib/deltaClass.js').summary(plan.cls)}. The quick gates run against that base.`;
  console.log(intro);
  if (logFile) fs.appendFileSync(logFile, `${intro}\n`);
}
/** The tree as git status shows it (untracked included), for --delta's clean-tree check after the run. */
const treeStatus = () => git('status', '--porcelain', '--untracked-files=normal');
const STATUS_BEFORE = mode === 'delta' ? treeStatus() : null;

// Before the first gate command: does this run record evidence, and the store's text for the tamper check.
const WANT = evidenceWanted();
const BEFORE = evidenceBefore(WANT);
const COVERAGE = cleanRun ? cleanCoverageNow(WANT) : coverageNow(WANT);
// The hooks and the executing config, also for a track's own run: what is planted in the shared .git reaches every run.
const GX = require('./lib/gitExecSurface.js');
const GB = require('./lib/gitSurfaceBaseline.js');
const SURFACE_FOLDER = evidenceFile() ? path.dirname(evidenceFile()) : null;
const SURFACE = GB.watch(SURFACE_FOLDER, cwd);
const width = Math.min(60, Math.max(...gates.map((g) => g.length)) + 2);
const start = Date.now();
let failedCount = 0;
const failedGates = [];
// The commands the time budget stopped (GT-1): still in failedGates (not green, so every reader that means "not green"
// stays as it is), but their result line says TIMEOUT and the closing line counts them apart from a real failure.
const timedOutGates = new Set();
// GATE-WD: the commands the no-progress watchdog stopped (STALLED), and the ones not started after a stall. Both are
// "not completed": in failedGates (not green) and kept apart from a real failure, like a time-out; never rerun.
// RV-GWD: the evidence names them in timed_out_gates (recordEvidence), and a run whose only failures are these ends
// with STALL_EXIT, never 1 (stallOnly).
const stalledGates = new Set();
const skippedAfterStall = [];
/**
 * HF-3: QUEUE_GATE_FAIL_FAST=1 (the batch gate), or gates.failFast true on a --full run (TC-0, lib/gateRun.js): no
 * command starts after a red one; those land here.
 */
const FAIL_FAST = process.env.QUEUE_GATE_FAIL_FAST === '1' || require('./lib/gateRun.js').failFastOn(K.gates, mode);
const skippedAfterRed = [];
const STALL_MS = noProgressMs();
// RV-GWD: the exit code of a run that only stalled: 3, gates.mjs's NOT COMPLETED (as a wait that gave up, notCompleted):
// merge --batch reads it as no verdict, lib/draftResult.js as TIMEOUT; receive and merge read the evidence (timeoutOnly).
const STALL_EXIT = 3;
/** RV-GWD: did this run stall, with nothing else keeping it from green (every failed command stalled or not started)? */
const stallOnly = () =>
  stalledGates.size > 0 && failedCount === failedGates.length && failedGates.every((c) => stalledGates.has(c) || skippedAfterStall.includes(c));
// NOT RUN (GT-1 item 4): in a track's own run (QUEUE_GATE_RUN=own) a command that exits with lib/trackDiff.js
// NOT_RUN_EXIT ran nothing on purpose (scripts/test-changed.mjs --gate with a FULL pick: a median 52 min against the
// 900 s budget, so it could only time out). Neither green nor red: not in failedGates (no rerun, no fix brief), and
// the run ends NOT RUN with exit 4 when nothing else was red. In any run that records evidence the same exit code is a
// plain red, so it can never stand in for a green run there. Friction: none added; it only replaces a sure time-out.
const NOT_RUN_EXIT = require('./lib/trackDiff.js').NOT_RUN_EXIT;
const OWN_RUN = require('./lib/trackDiff.js').gateRunKind(WANT) === 'own';
const notRunGates = [];

// The time budget (budgetSec, above the waits): with budgetAfterWait (every gateQueue.priority since U2, audit P1-4) its
// deadline counts from now, after the waits; otherwise from RUN_T0, so the waits came out of it (GQ-1).
// `let`: a --quick command's dynamic budget (GT-1, dynamicBudgetFor) can move it later, never earlier.
let deadline = GQ.budgetDeadline(GQ.budgetAfterWait(QUEUE_SETUP) ? Date.now() : RUN_T0, budgetSec);
let timedOutAny = false;

// The lowest free memory during the run, with the load guard's own measure and macOS exception (lib/gateLoad.js).
const LOAD_LIMIT = loadLimit();
const sampler = GL.samplingOn({ limit: LOAD_LIMIT, overridden: !!process.env.QUEUE_LOAD }) ? GL.startSampler({ measure: () => LS.measure() }) : null;

const durations = {};
// A short, redacted first error line per red command, for the inspection queue (lib/failureSignature.js, lib/inspection.js).
const errors = {};
/** The refusal line of the database guard for a command (lib/dbGuard.js), or null. Off (the default): always null. */
const DB_GUARD = K.dbGuard?.localOnly === true;
let PACKAGE_SCRIPTS = null;
function dbRefusal(command) {
  if (!DB_GUARD) return null;
  if (PACKAGE_SCRIPTS == null) {
    try {
      PACKAGE_SCRIPTS = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts ?? {};
    } catch {
      PACKAGE_SCRIPTS = {};
    }
  }
  return require('./lib/dbGuard.js').refusal(command, { env: gateCommandEnv(), scripts: PACKAGE_SCRIPTS, cli: require('./lib/projectRoot.js').cliCommand() });
}

// "Green, but no tests ran" (lib/zeroTests.js, GS-1): a green command whose output tail says no test ran. A caveat on
// screen and in the evidence entry (zero_tests), never a stop: receive shows it, the board puts it on the card.
const ZT = require('./lib/zeroTests.js');
const zeroTests = [];
// LR-1: the tests each green command showed (lib/zeroTests.js testsSeen: a number, or null for an unrecognised runner).
// The run's `tests_seen` is their sum, or null when no command showed a count; the light review reads it at receive.
// A no-op command (lib/kickstart.js noOpCommands, judged with the package.json of the tree the gate ran in) never
// counts, whatever it prints (lr1 fix round 1 #1: an `echo Tests 5 passed` beside a linter).
// lr2 #2: read from runCwd, where the commands ran (the clean copy of the commit in a clean run), not from cwd, whose
// package.json can be uncommitted. The copy is removed only after the evidence is recorded (removeCleanCopy below).
const testsByCommand = new Map();
// dp1 r1 #8: the failing test files of each red command of a --full run (lib/deltaClass.js failingTestFiles; null when
// its output does not account for every failure). The entry gets them only when every red command's do and nothing
// stopped at the time budget, so a later --delta can show that exactly those files were fixed.
// QUICK-FAIL (FR-26): a --quick run records them the same way (the same plain vitest and no-bail rule), for its file
// rerun and its summary; its evidence entry never gets them (failingFilesOfRun stays --full only).
const failingByCommand = new Map();
const outputByCommand = new Map(); // FLAKY-Q: the last red output per command, for lib/quarantine.js's load note
// QUICK-FAIL (FR-26): what a red --quick run's summary names, per red command whose output holds a vitest run
// (lib/deltaClass.js vitestOutput): the recorded files, else for a wrapper around one vitest run (this repo's
// `node scripts/test-changed.mjs --gate`, which bareVitest does not follow) what its output alone accounts for
// (failingTestFiles: the summary last, nothing cut short, the counts adding up), else null ("not known"). Shown only:
// never a rerun or evidence.
const shownByCommand = new Map();
// QUICK-FAIL review M1: a rerun's result line names its failing test files when the output is vitest's (never a passing line).
function rerunFirst(command, out, runCwd) {
  const DC = require('./lib/deltaClass.js');
  return DC.vitestOutput(out) ? DC.quickFirstText(DC.failingTestFiles(out)) : firstErrorLine(gateType(command), out, runCwd);
}
function noteFailing(command, output, cacheBefore = null) {
  outputByCommand.set(command, output);
  if (mode !== 'full' && mode !== 'quick') return;
  // dp1 r2 #2 and #6: only a single plain vitest run (through package.json scripts too) whose config sets no bail;
  // anything else may fail in ways its FAIL lines do not show. Read from runCwd, where the command ran.
  // FAILFAST-RERUN-2: last, a test-phases run's own verdict, KIND and FAIL lines (lib/outputTrim.js phaseFailFiles), so
  // a red full run with N named files gets its file rerun when a line after vitest's summary hides them from the above.
  const DC = require('./lib/deltaClass.js');
  const bails = DC.CONFIG_NAMES.some((n) => DC.configBails(readRunFile(n)));
  const files = (DC.bareVitest(command, runScripts()) || require('./lib/trackFlaky.js').declaredWrapper(command, readRunFile)) && !bails ? (DC.failingTestFiles(output) ?? DC.cacheFailingFiles({ before: cacheBefore, after: cacheBefore ? DC.readVitestResults(runCwd) : null, output }) ?? require('./lib/outputTrim.js').phaseFailFiles(output)) : null;
  failingByCommand.set(command, files);
  if (mode !== 'quick') return;
  if (DC.vitestOutput(output)) shownByCommand.set(command, files ?? (bails ? null : DC.failingTestFiles(output)));
  else shownByCommand.delete(command);
}
/** QUICK-FAIL: a new file name for a --quick command's test run log note (scripts/test-runs.mjs gateRowNote). */
let rowOutCount = 0;
function newRowOut() {
  return path.join(require('node:os').tmpdir(), `ravenseat-gate-row-${process.pid}-${Date.now()}-${++rowOutCount}.jsonl`);
}
/**
 * QUICK-FAIL (FR-26): adds a red --quick command's failing test files (failed_files, the first 50, and failed_file_count)
 * to the test run log row the command wrote (scripts/test-runs.mjs), then removes the note. The note is written by the
 * command, so only a file named test-runs.jsonl (or the RAVENSEAT_TEST_RUNS_LOG the command got) is touched, only a row
 * written since the command started, and only by adding fields (lib/deltaClass.js addRunRowFields). Fail open: never a
 * changed result.
 */
function addFilesToRunRow(rowOut, files, since) {
  if (!rowOut) return;
  try {
    let notes = '';
    try {
      notes = fs.readFileSync(rowOut, 'utf8');
    } catch {
      return; // the command logged no row
    }
    if (!Array.isArray(files) || !files.length) return;
    const DC = require('./lib/deltaClass.js');
    const namedLog = gateCommandEnv().RAVENSEAT_TEST_RUNS_LOG;
    const named = namedLog ? path.resolve(namedLog) : null;
    for (const raw of notes.split('\n')) {
      let note = null;
      try {
        note = JSON.parse(raw);
      } catch {
        continue;
      }
      const file = typeof note?.file === 'string' ? path.resolve(note.file) : null;
      if (!file || typeof note.line !== 'string' || (path.basename(file) !== 'test-runs.jsonl' && file !== named)) continue;
      const before = fs.readFileSync(file, 'utf8');
      const after = DC.addRunRowFields(before, note.line, { failed_file_count: files.length, failed_files: files.slice(0, 50) }, { since: since - 1000 });
      // Written only when no other run appended in between (everyone else only appends to the log).
      if (after != null && fs.statSync(file).size === Buffer.byteLength(before)) fs.writeFileSync(file, after);
    }
  } catch {
    // error-ignored: the log is a convenience; the gate's result never depends on it
  } finally {
    try {
      fs.rmSync(rowOut, { force: true });
    } catch {
      // error-ignored: a temp file
    }
  }
}
/** A file of the folder the commands ran in (runCwd), or null. */
function readRunFile(name) {
  try {
    return fs.readFileSync(path.join(runCwd, name), 'utf8');
  } catch {
    return null;
  }
}
/** package.json `scripts` where the commands ran, or null (unreadable: no npm script is followed). */
function runScripts() {
  try {
    return JSON.parse(readRunFile('package.json') ?? 'null')?.scripts ?? null;
  } catch {
    return null;
  }
}
function failingFilesOfRun() {
  if (mode !== 'full' || !failedGates.length || timedOutAny) return null;
  const all = [];
  for (const c of failedGates) {
    const files = failingByCommand.get(c);
    if (!files) return null;
    for (const f of files) if (!all.includes(f)) all.push(f);
  }
  return all;
}
const testsSeenOfRun = () => {
  let pkg = null;
  try {
    pkg = fs.readFileSync(path.join(runCwd, 'package.json'), 'utf8');
  } catch {
    // no package.json: a script command is then not judged a no-op here
  }
  return ZT.runTestsSeen(testsByCommand, require('./lib/kickstart.js').noOpCommands([...testsByCommand.keys()], pkg));
};
// dp1 r2 #3: the test files each green command of a --delta run showed as passed (lib/deltaClass.js ranTestFiles).
const ranByCommand = new Map();
const ranFilesOfRun = () => [...new Set([...ranByCommand.values()].flatMap((f) => f ?? []))];
function noteZeroTests(command, output) {
  if (mode === 'delta') ranByCommand.set(command, require('./lib/deltaClass.js').ranTestFiles(output));
  testsByCommand.set(command, ZT.testsSeen(output));
  const hit = ZT.detect(output);
  if (!hit || zeroTests.some((z) => z.command === command)) return;
  zeroTests.push({ command, runner: hit.runner, signal: hit.signal });
  const text = `NOTE: green, but no tests ran in \`${command}\` (${hit.runner}: "${hit.signal}"). A caveat, not a stop.`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}

// ---- Progress (DP-4, always on): the median of the last full runs, then a line a minute while a command runs ----
// Every minute in the main checkout on a terminal; every 5 in a track's worktree and whenever stdout is not a terminal
// (dp1 r1 #14: the output then goes into an agent's transcript, where each line costs context).
const PROGRESS_MS = progressMinuteMs() * (WANT.mainTree === true && process.stdout.isTTY === true ? 1 : 5);
if (mode === 'full') {
  const m = medianFullSec(timeLogText());
  if (m) {
    const took = m.sec < 90 ? `${Math.round(m.sec)} s` : `${Math.round(m.sec / 60)} min`;
    console.log(`Last full runs: median ${took} (the last ${m.runs} green full run(s) in the time log).`);
  }
}

/**
 * GT-1b (review L2): the budget history is gates.mjs's own rows, <dataFolder>/gate-budget-runs.jsonl (lib/gateBudget.js
 * BUDGET_LOG), never test-runs.jsonl: the gated command writes that one itself (scripts/test-runs.mjs, and the note in
 * RAVENSEAT_GATE_ROW_OUT), so its rows could raise its own budget to the ceiling. A row here is written by this process
 * after a command that announced its pick ran to its end, with the time measured here (appendBudgetRow); only rows
 * that say so count (ownRows). Read once; [] when none (the defaults: 77 s per file, 75 min for the full suite).
 */
let budgetRows = null;
let commandPick = null;
function budgetLogFile() {
  return path.join(require('./lib/queueConfig.js').dataFolder(), GBUD.BUDGET_LOG);
}
function testRunRows() {
  if (budgetRows) return budgetRows;
  try {
    budgetRows = GBUD.ownRows(GBUD.parseRuns(fs.readFileSync(budgetLogFile(), 'utf8')));
  } catch {
    budgetRows = []; // error-ignored: no own rows yet: the defaults
  }
  return budgetRows;
}
/** Appends this run's row for a command that ran its pick to the end. Fail open: never a changed result. */
function appendBudgetRow(pick, sec) {
  try {
    fs.appendFileSync(budgetLogFile(), `${JSON.stringify(GBUD.ownRow({ pick, runSec: sec }))}\n`);
  } catch {
    // error-ignored: one row less in the history
  }
}

/**
 * GT-1: the onPick of a --quick command started at `t0` when the dynamic budget applies (DYNAMIC_BUDGET), else null.
 * At the pick line it prints the budget and why (before the tests start), moves the run's deadline to t0 + the budget
 * when that is later, and gives runShell the time left. budgetSec and budgetSource follow, so a TIMEOUT line names it.
 */
function dynamicBudgetFor(t0) {
  if (!DYNAMIC_BUDGET) return null;
  const floorSec = BUDGET_FLOOR_SEC;
  return (pick) => {
    // Review L3 (fix round 2): the pick is the command's own output, so a command can claim `test:changed: FULL:` and
    // get the full-suite budget and a full row. Bounded by gates.budgetCeilingSec, not closed (docs/orchestration.md).
    // GT-LEASE-1 (BATCH-S5 review L1): the row is this process's own (appendBudgetRow, the time measured here), so a
    // gated command that prints such a line itself and then runs long adds a trusted full row. Repeated, that slowly
    // raises the history's full budget (p90 x 1.25), but never past the ceiling: budgetFor clamps every budget at
    // gates.budgetCeilingSec (default 5,400 s), so the lease follows at most to 3 x that + 10 min (leaseCeilingSec).
    // A known, bounded gap: the pick line is the only signal of what the command runs.
    commandPick = pick;
    let factor = 1;
    try {
      // EX-S10 (GT-1 review gap L2): the CPU is sampled too (one 200 ms sample, once per run at the pick line), so the
      // load factor reads the CPU as the load guard does, not free memory alone.
      factor = GBUD.loadFactor(LS.measure({ diskDir: cwd, cpu: true }));
    } catch {
      // error-ignored: no load reading: factor 1
    }
    const b = GBUD.budgetFor({ pick, hist: GBUD.history(testRunRows()), floorSec, ceilingSec: BUDGET_SETUP.ceilingSec, factor });
    const line = GBUD.budgetLine(b, pick);
    console.log(line);
    if (logFile) fs.appendFileSync(logFile, `${line}\n`);
    // GATE-FASTLANE-1: a fast-lane run never gets past its cap (gateQueue.fastMaxMin).
    const sec = LANE_CAP_SEC ? Math.min(b.sec, LANE_CAP_SEC) : b.sec;
    if (LANE_CAP_SEC && b.sec > LANE_CAP_SEC) laneCapBinds = true; // the pick asked for more than the lane allows
    const end = t0 + sec * 1000;
    if (end <= deadline) return null;
    deadline = end;
    budgetSec = sec;
    budgetSource = 'gates.dynamicBudget';
    LAYERS.add('dynamicBudget'); // GATE-COUNT-1: acted only when it moved the deadline
    raiseLease(budgetSec);
    return Math.max(1000, deadline - Date.now());
  };
}

/**
 * GT-LEASE-1 (BATCH-S5 review L2): the lease ceiling a run starts with. GT-1b made it 3 x the floor budget + 10 min (it
 * was 3 x the most a pick could reach + 10 min), and only raiseLease lifts it when a pick raises the budget. With the
 * default floor (900 s: 3,300 s) a --quick command whose pick is the full suite (75 min by default, the measured p90 x
 * 1.25 once there are enough full runs) outlives that ceiling whenever the raise fails (a rename over holder.json that
 * still fails after its retries), and a waiter could take the slot of a live run. So a dynamic-budget run starts at
 * least at one full-suite budget (capped at this run's most, MAX_BUDGET_SEC) plus 10 minutes: a long full run is
 * covered even without the raise; its reruns still need it. A run without the dynamic budget keeps 3 x its own budget +
 * 10 min (its commands stop at that budget), and a run without a budget keeps 0 (never taken by age while it beats).
 * Read from the budget history file directly (testRunRows' cache is not set up yet when the lock is taken).
 */
function leaseStartSec() {
  const own = GBUD.leaseCeilingSec(budgetSec);
  if (!DYNAMIC_BUDGET || !(budgetSec > 0)) return own;
  let rows = [];
  try {
    rows = GBUD.ownRows(GBUD.parseRuns(fs.readFileSync(budgetLogFile(), 'utf8')));
  } catch {
    rows = []; // error-ignored: no history yet: the default full-suite budget
  }
  const fullSec = Math.min(MAX_BUDGET_SEC, GBUD.history(rows).full.sec);
  return Math.max(own, Math.round(fullSec + 600));
}

/**
 * GT-1b (review L3): the evidence lock holder's age ceiling follows the granted budget, so a pick that raises the
 * budget raises the ceiling in holder.json (lib/gateBudget.js raisedHolderText: only this holder's own file, only up).
 * Written to a temp file in the slot folder and renamed over, so a waiter never reads half a file; a waiter that judged
 * the old text sees a changed text and does not take the slot. Any error leaves the ceiling as it was.
 */
function raiseLease(grantedSec) {
  // EVIDENCE-LOCK-1: the lock is back once the window is open, so the window's ceiling is what a pick raises.
  if (evidenceWindow) require('./lib/gateEvidence.js').extendWindow(evidenceWindow, GBUD.leaseCeilingSec(grantedSec));
  const s = evidenceSlot;
  if (!s?.dir || !s.holder) return;
  try {
    const file = path.join(s.dir, 'holder.json');
    const ceiling = GBUD.leaseCeilingSec(grantedSec);
    const text = GBUD.raisedHolderText(fs.readFileSync(file, 'utf8'), s.holder, ceiling);
    if (!text) return;
    const tmp = path.join(s.dir, `holder.json.${process.pid}.tmp`);
    fs.writeFileSync(tmp, text);
    // Review L1 (fix round 2): the holder is checked again right before the rename, so a waiter that took the slot
    // while the temp file was written is not overwritten. This narrows the window to the rename itself (no
    // compare-and-swap on every platform); a waiter only takes a slot it judged stale, and this holder is alive.
    if (!GBUD.raisedHolderText(fs.readFileSync(file, 'utf8'), s.holder, ceiling)) {
      fs.rmSync(tmp, { force: true });
      return;
    }
    // GT-LEASE-1: on Windows a rename over holder.json fails while a waiter has it open; retried a few times
    // (stateFile.js), and a failure that remains is one line on stderr instead of silence.
    try {
      require('./lib/stateFile.js').renameWithRetry(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    s.holder.ceilingSec = JSON.parse(text).ceilingSec;
  } catch (e) {
    // The lease keeps its first ceiling; the run itself is not affected.
    process.stderr.write(`(gate slot: could not raise the lease ceiling: ${String(e?.message ?? e).split('\n')[0]})\n`);
  }
}

/**
 * One gate command of the run (FAILFAST-RERUN-1: a function, so the commands a fail-fast run skipped can run the same
 * way after a green file rerun). Not started after a red one (fail-fast) or after a stall, as in the main loop.
 */
async function gateStep(command) {
  if (FAIL_FAST && failedGates.length && !stalledGates.size) {
    // HF-3: a fail-fast run (the batch gate sets QUEUE_GATE_FAIL_FAST=1) starts nothing after the first red command:
    // the verdict is red already, and the culprit search runs only the red command per step. TC-0: gates.failFast too.
    skippedAfterRed.push(command);
    const skipped = require('./lib/gateRun.js').skippedLine(command, failedGates[0]);
    console.log(skipped);
    if (logFile) fs.appendFileSync(logFile, `\n${skipped}\n`);
    return;
  }
  if (stalledGates.size) {
    // After a stall the rest is not started, so the slot is not held by more hung commands.
    skippedAfterStall.push(command);
    failedCount++;
    failedGates.push(command);
    return;
  }
  const t0 = Date.now();
  const refused = dbRefusal(command);
  const vitestCacheBefore = (mode === 'full' || mode === 'quick') && !refused ? require('./lib/deltaClass.js').readVitestResults(runCwd) : null;
  const rowOut = mode === 'quick' && !refused ? newRowOut() : null;
  commandPick = null;
  const r = refused
    ? { status: 1, out: refused, timedOut: false }
    : await runShell(command, { timeoutMs: deadline ? Math.max(1000, deadline - t0) : null, progressMs: PROGRESS_MS, stallMs: STALL_MS, rowOut, onPick: dynamicBudgetFor(t0) });
  const sec = (Date.now() - t0) / 1000;
  if (r.stalled) {
    if (rowOut) addFilesToRunRow(rowOut, null, t0);
    durations[command] = sec;
    timedOutAny = true; // not completed: the evidence entry and the time log say timed_out, never a plain red
    stalledGates.add(command);
    failedCount++;
    failedGates.push(command);
    const limitMin = Math.round((STALL_MS / progressMinuteMs()) * 100) / 100;
    const line =
      `${command.padEnd(width)} STALLED ${Math.round(sec)} s: no output and no child CPU for ${limitMin} min (gates.noProgressMin), stopped; ` +
      `not completed, not red; last test file seen: ${r.lastTestFile ?? 'none'}`;
    console.log(line);
    writeGateLog(command, `stalled, ${Math.round(sec)} s`, `${r.out}\n${line}\n`);
    if (logFile) fs.appendFileSync(logFile, `\n===== ${command} (stalled, ${Math.round(sec)} s) =====\n${logQuoted(r.out)}\n${line}\n`);
    // The slot goes back at once: nothing else of this run needs it (no further command, no rerun after a stall).
    releaseSlot();
    return;
  }
  // The first run's time per command (a flaky rerun's time is not added: the health view compares like with like).
  durations[command] = sec;
  const timedOut = r.timedOut;
  if (timedOut) {
    timedOutAny = true;
    timedOutGates.add(command);
  }
  const out = `${r.out}${timedOut ? `\n(stopped after the time budget of ${budgetSec} s: ${budgetSource})` : ''}`;
  const green = r.status === 0 && !timedOut && !r.overflow;
  const notRun = !green && !timedOut && OWN_RUN && r.status === NOT_RUN_EXIT;
  if (notRun) notRunGates.push(command);
  // GT-1b (review L2): a command that announced its pick and ran to its end (green or red, not stopped) is one row of
  // the budget history, measured here.
  if (commandPick && !timedOut && !notRun && !refused) appendBudgetRow(commandPick, sec);
  if (!green && !notRun) {
    failedCount++;
    failedGates.push(command);
    noteFailing(command, r.out, vitestCacheBefore);
    try {
      errors[command] = require('./lib/failureSignature.js').gateExcerpt({ command, output: r.out, timedOut, roots: [...new Set([runCwd, cwd, K.root])] });
    } catch {
      // error-ignored: the excerpt is for measurement only
    }
  }
  console.log(
    resultLine(
      {
        name: command,
        status: green ? 'GREEN' : timedOut ? 'TIMEOUT' : notRun ? 'NOT RUN' : 'RED',
        sec,
        // QUICK-FAIL (FR-26): a red --quick test run names its failing files or says "not known", never a line of its
        // output (the last line of a red run can be a passing test's).
        first: green || notRun ? '' : shownByCommand.has(command) ? require('./lib/deltaClass.js').quickFirstText(shownByCommand.get(command)) : firstErrorLine(gateType(command), out, runCwd),
      },
      width,
    ),
  );
  writeGateLog(command, `exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s`, out);
  if (logFile)
    fs.appendFileSync(logFile, `\n===== ${command} (exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s) =====\n${logQuoted(out)}`);
  // QUICK-FAIL: the failing files into the command's test run log row (a green or NOT RUN one: the note is only removed).
  if (rowOut) addFilesToRunRow(rowOut, green || notRun ? null : shownByCommand.get(command), t0);
  // Green, but did any test run (lib/zeroTests.js, GS-1)? Only the tail of this command's own output is read.
  if (green) noteZeroTests(command, r.out);
}
for (const command of gates) await gateStep(command);

// GATE-FASTLANE-1 r2 (review L3): the fast lane's cap is the lane's rule, not this gate's budget, so a fast-lane run that
// reaches it gives no verdict: nothing is logged or recorded for it, its slot and the evidence lock go back (the rerun
// takes both itself, and would otherwise wait for this process), and the same run starts again in the normal lane (its
// own slots and budget), whose verdict and exit code stand. Hotfix 13.12 (P1-7): only when the cap is what bounded the
// run (laneCapBinds); a caller's own shorter --timeout-sec is a timeout verdict. What this run made goes first (its load
// sampler, its clean copy, its gate temp folder), so the rerun never runs beside a second copy of the same commit.
if (LANE_CAP_SEC && laneCapBinds && timedOutGates.size) {
  sampler?.stop();
  releaseSlot();
  releaseEvidenceLock();
  // Review r2 F-H3: handed over, so the other windows do not count this process above the rerun it starts.
  closeEvidenceWindow({ handOver: true });
  removeCleanCopy();
  removeGateTemp();
  console.log(
    `FAST LANE: ${[...timedOutGates].join(' ; ')} reached the fast lane's cap of ${LANE_CAP_SEC} s (gateQueue.fastMaxMin); ` +
      'that is no verdict, so this gate runs again in the normal lane.',
  );
  const again = spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...args], {
    cwd: process.cwd(),
    env: { ...process.env, [GQ.LANE_ENV]: '' },
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exit(again.status ?? 1);
}

const TF = require('./lib/trackFlaky.js');
let flakyGates = [];
// GL-1: the seconds of each rerun (file or command), kept apart from `durations` (the first run's, which the health view
// compares like with like) and written to the gate row as `rerun_durations`, so the row's duration_s adds up.
const rerunDurations = {};
const addRerunSec = (name, sec) => {
  rerunDurations[name] = (rerunDurations[name] ?? 0) + sec;
};

// GL-1b: GL-1 meant to stop only the blind rerun of a HEAVY quick command (the 276-file test-changed run, 9-30 min), but
// it stopped every one, also the flaky rerun of a cheap command (a linter, a small script). A red --quick command whose
// failing files are not known is rerun whole once again when its first run took under this many seconds: a second run
// then costs at most a minute, while the heavy commands this guards against take several. QUEUE_GATE_QUICK_RERUN_MAX_SEC
// sets it in the tests only (0: every command counts as heavy).
const QUICK_COMMAND_RERUN_MAX_SEC = (() => {
  const t = Number(process.env.QUEUE_GATE_QUICK_RERUN_MAX_SEC);
  return process.env.QUEUE_GATE_QUICK_RERUN_MAX_SEC != null && Number.isFinite(t) && t >= 0 ? t : 60;
})();
// The red quick commands too heavy for a whole rerun (their first run took the threshold or longer, or has no time).
const quickHeavy = mode === 'quick' ? failedGates.filter((c) => !(durations[c] < QUICK_COMMAND_RERUN_MAX_SEC)) : [];
const quickHeavyText = () => quickHeavy.map((c) => `${c} (${Math.round(durations[c] ?? 0)} s)`).join(' ; ');

// ---- The file rerun of a red full run (rf1, lib/trackFlaky.js filePlan, gates.flakyRerunFiles) ----
// Only the failing test files, once, on the same commit, also in the main checkout; in a --full run it replaces the
// command rerun below (which would rerun the whole suite). Before the tamper checks, so they cover it too.
// QUICK-FAIL (load review 10.12): a red --quick run too, so a flaky file no longer reruns the whole quick command. Where
// its file rerun cannot run (the failing files not known, a wrapper with no command for only them, a red linter), a
// --full run's red stands; a --quick run gets the command rerun below only when every red command was cheap (GL-1b).
const FILE_SETUP = TF.fileSetup(K);
/** FAILFAST-RERUN-1: the tail of a line where the red stands, naming the commands a fail-fast run left unstarted. */
const skippedTail = () =>
  skippedAfterRed.length ? ` The ${skippedAfterRed.length} command(s) not started after the first red one stay not started (fail-fast: ${skippedAfterRed.join(' ; ')}).` : '';
// TC-0 / FAILFAST-RERUN-1: a fail-fast run that left commands unstarted (npm run redteam after the suite) still gets the
// file rerun, but a green rerun alone never ends the run green: the skipped commands then run in order on the same
// commit (below), and the run is green only when the rerun and every one of them are green. A red rerun: the red
// stands and they stay unstarted.
const FILE_PLAN =
  (mode === 'full' || (mode === 'quick' && failedGates.every((c) => shownByCommand.has(c)))) && FILE_SETUP.enabled && failedGates.length && !stalledGates.size
    ? TF.filePlan({
        ...FILE_SETUP,
        failed: failedGates,
        filesOf: (c) => failingByCommand.get(c) ?? null,
        commandFor: (c, files) => TF.fileRerunCommand(c, files, runScripts(), readRunFile),
        startSha: START.sha,
        // A clean copy holds exactly the commit (lib/gateClean.js), as the evidence entry says.
        startClean: cleanRun ? true : START.clean,
        timedOut: [...timedOutGates],
        refused: failedGates.some((c) => dbRefusal(c)),
      })
    : null;
// The files still red after the rerun, when it accounted for each of them (fileOutcome `accounted`): the evidence then
// records only those as failing, so a file that was green on the rerun never blocks a later delta proof.
let fileRerunRed = null;
// The test files that were red, then green on the file rerun (all of them on a green run, some on a partial one): the
// evidence entry's and the gate row's `flaky_files`, push-check's FLAKY line and a finding each (after the tamper checks).
let flakyFiles = [];
// FAILFAST-RERUN-1: the file rerun was green (every red file green alone), so the skipped commands may run.
let fileRerunGreen = false;
if (FILE_PLAN?.reason) {
  const heavyTail = quickHeavy.length ? ` The red stands (a --quick run never reruns a whole command that took ${QUICK_COMMAND_RERUN_MAX_SEC} s or more: ${quickHeavyText()}).` : '';
  const text = `No file rerun: ${FILE_PLAN.reason}.${mode === 'full' ? ' The full red stands.' : mode === 'quick' ? heavyTail : ''}${skippedTail()}`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
} else if (!FILE_PLAN && skippedAfterRed.length && failedGates.length && !stalledGates.size) {
  // TC-0: no file rerun possible here (off, or the red files of a --quick command not known): the red stands.
  const text = `No file rerun: ${skippedAfterRed.length} command(s) were not started after the first red one (fail-fast: ${skippedAfterRed.join(' ; ')}). The red stands.`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}
// GL-1 (EX-S10 12.12: a red quick gate whose files were not known reran the whole command with a fresh budget, 4,042 s in
// all): a --quick run reruns only its red test files, at most gates.flakyRerunMaxFiles of them, never a heavy whole
// command (GL-1b: one under QUICK_COMMAND_RERUN_MAX_SEC still gets the command rerun below).
if (mode === 'quick' && !FILE_PLAN && quickHeavy.length && failedGates.length && !stalledGates.size && !skippedAfterRed.length && TF.setup(K).enabled && WANT.mainTree !== true) {
  const text = `No flaky rerun: a --quick run reruns only its red test files (at most gates.flakyRerunMaxFiles), never a whole command that took ${QUICK_COMMAND_RERUN_MAX_SEC} s or more (${quickHeavyText()}), and the failing test files of ${failedGates.filter((c) => !shownByCommand.has(c)).join(' ; ')} are not known. The red stands.`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}
if (FILE_PLAN?.runs.length) {
  LAYERS.add('flakyRerunFiles'); // GATE-COUNT-1
  console.log(
    `FLAKY CHECK: running only the ${FILE_PLAN.files.length} red test file(s) once more on the same commit ` +
      `${String(START.sha).slice(0, 12)}: ${TF.filesText(FILE_PLAN.files)}`,
  );
  const firstSec = (Date.now() - start) / 1000;
  const t1 = Date.now();
  // A fresh budget for the rerun, as the command rerun gets.
  const rerunDeadline = GQ.budgetDeadline(t1, budgetSec);
  const results = [];
  for (const run of FILE_PLAN.runs) {
    const t0 = Date.now();
    // stallMs as on the main run: a hung rerun ends as STALLED instead of holding the slot for its whole budget (audit P0-7).
    const r = await runShell(run.rerun, { timeoutMs: rerunDeadline ? Math.max(1000, rerunDeadline - t0) : null, progressMs: PROGRESS_MS, stallMs: STALL_MS });
    const sec = (Date.now() - t0) / 1000;
    addRerunSec(run.command, sec);
    results.push(r);
    const out = `${r.out}${r.timedOut ? `\n(stopped after the time budget of ${budgetSec} s: ${budgetSource})` : ''}`;
    const green = TF.runGreen(r); // AUD-B2-3: a stalled or overflowed rerun is never green
    console.log(
      resultLine(
        { name: `${run.rerun} (rerun)`, status: green ? 'GREEN' : r.timedOut ? 'TIMEOUT' : 'RED', sec, first: green ? '' : rerunFirst(run.command, out, runCwd) },
        width,
      ),
    );
    // The file rerun's log is its own; the command's first-run log stays the one the row and the red line name.
    writeGateLog(run.rerun, `rerun of ${run.command}, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s`, out);
    if (logFile) fs.appendFileSync(logFile, `\n===== ${run.rerun} (rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s) =====\n${logQuoted(out)}`);
  }
  const result = TF.fileOutcome({
    runs: FILE_PLAN.runs,
    results,
    startSha: START.sha,
    after: rerunState(),
    firstSec,
    rerunSec: (Date.now() - t1) / 1000,
  });
  const at = String(START.sha).slice(0, 12);
  const trackChanged = changedFiles().files ?? null; // FLK-2: the track's diff against its base, null when unknown
  if (result.ok) {
    // REV-L2: `flaky` keeps its meaning (the commands that were red, then green: the gate health view, flakyObserved
    // and receive read it as commands); the files go in `flaky_files`.
    flakyGates = [...new Set(FILE_PLAN.runs.map((r) => r.command))];
    flakyFiles = result.flaky;
    failedGates.length = 0;
    failedCount = 0;
    for (const f of flakyFiles) console.log(TF.fileFlakyLine(f, { at, changed: trackChanged }));
    fileRerunGreen = true;
  } else {
    if (result.stopped.length) timedOutAny = true;
    if (result.accounted && result.red.length) fileRerunRed = result.red;
    // SEC-M2: a partial rerun (some files green, some red again) still names the green ones as flaky; the run stays red.
    flakyFiles = result.passed ?? [];
    for (const f of flakyFiles) console.log(TF.fileFlakyLine(f, { at, partial: true, changed: trackChanged }));
    // FAILFAST-RERUN-1 (A2): the red stands, and the commands fail-fast skipped are not started.
    const text = `Not flaky: ${result.reason}. The run stays red.${skippedTail()}`;
    console.log(text);
    if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
  }
}

// ---- FAILFAST-RERUN-1: the commands a fail-fast run skipped, after a green file rerun ----
// Owner 13.12 (merge-mxlxdyuv0bdcf8: one file timed out under load, the red stood, and merge --batch bisected with new
// 28-min full runs for over an hour): a green file rerun no longer leaves the red standing because commands were not
// started (TC-0), nor turns the run green without them (redteam never ran on the commit). They run now, in order, on
// the same commit with a fresh budget, through the same step as the main loop (fail-fast and stall rules included): the
// first red one makes the run red and names it, and the ones after it stay not started. The evidence entry's `gates`
// lists them, `flaky`/`flaky_files` the file rerun; the gate row has their seconds in `durations` (a first run) and the
// file rerun's in `rerun_durations`.
const ranAfterFileRerun = [];
if (fileRerunGreen && skippedAfterRed.length) {
  const toRun = skippedAfterRed.splice(0);
  console.log(
    `AFTER THE FILE RERUN: running the ${toRun.length} command(s) the fail-fast run did not start, in order, on the same commit ` +
      `${String(START.sha).slice(0, 12)}: ${toRun.join(' ; ')}`,
  );
  if (logFile) fs.appendFileSync(logFile, `\nAFTER THE FILE RERUN: ${toRun.join(' ; ')}\n`);
  // A fresh budget, as the file rerun gets: the first run's budget went to the red suite.
  deadline = GQ.budgetDeadline(Date.now(), budgetSec);
  for (const command of toRun) {
    const before = skippedAfterRed.length + skippedAfterStall.length;
    await gateStep(command);
    if (skippedAfterRed.length + skippedAfterStall.length === before) ranAfterFileRerun.push(command);
  }
  const red = ranAfterFileRerun.filter((c) => failedGates.includes(c));
  const text = red.length
    ? `Red after the file rerun: ${red.join(' ; ')} (a command the fail-fast run had skipped). The run stays red.${skippedTail()}`
    : `After the file rerun: ${ranAfterFileRerun.length} skipped command(s) ran green on the same commit: ${ranAfterFileRerun.join(' ; ')}.`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}

/**
 * A finding per flaky test file (rf1), only in a run that records evidence (the main checkout, --evidence): a track's
 * own run is a trial. Through `ravenseat finding`, so it is deduplicated on the title (the file) and its count goes up
 * when the file is flaky again. Fail open: a finding that cannot be filed is one NOTE, never a changed result.
 */
function fileFlakyFindings(files, { green }) {
  if (!WANT.wanted || !files.length) return;
  let projects = [];
  try {
    const q = JSON.parse(fs.readFileSync(path.join(require('./lib/queueConfig.js').dataFolder(), 'queue.json'), 'utf8'));
    projects = Object.keys(q?.projects ?? {});
  } catch {
    projects = [];
  }
  // As the base gate's flaky finding (cli/baseHealth.mjs fileFlaky): the only registered project, or the track's; none
  // registered is a NOTE, never a new project made for a finding.
  if (!projects.length) {
    console.log(`NOTE: no registered project to file the flaky finding under (${require('./lib/projectRoot.js').cliCommand()} project <pid>); the time log has the row.`);
    return;
  }
  const at = String(START.sha).slice(0, 12);
  for (const f of files) {
    const r = spawnSync(
      process.execPath,
      [
        require('node:url').fileURLToPath(new URL('./queue.mjs', import.meta.url)),
        'finding',
        `Flaky test file: ${f}`.slice(0, 200),
        '--detail',
        `Red in a --${mode} gate run, then green on a rerun of only the red test files on the same commit ${at}. ` +
          `${green ? 'Counted as green' : 'The run stayed red for other files'}. Make the test deterministic.`,
        ...(projects.length === 1 ? ['--project', projects[0]] : []),
      ],
      { cwd, encoding: 'utf8', env: { ...process.env, QUEUE_LOCK_WAIT_MS: '5000' }, windowsHide: true, timeout: 60_000 },
    );
    if (r.status !== 0) console.log(`NOTE: the flaky finding for ${f} could not be filed; the time log has the row.`);
  }
}

// ---- The flaky check on a track's gate (lib/trackFlaky.js, gates.flakyRerun) ----
// Only the red commands, once, on the same commit; never in the main checkout (the base gate's own flaky check covers
// that), never on a dirty tree. Before the tamper checks below, so they cover the rerun too. No loop: one rerun at most.
const RERUN = TF.rerunPlan({
  enabled: TF.setup(K).enabled,
  mainTree: WANT.mainTree,
  // A command the database guard refused is not flaky: it would be refused again. Such a run is not rerun at all, so
  // a green rerun of the other red commands can never turn the refused one green.
  // rf1: a --full run whose file rerun decided (FILE_PLAN) gets no command rerun: that would rerun the whole suite.
  // GATE-WD: a stalled run is never rerun (its slot is already given back).
  // GL-1: a --quick run whose file rerun ran gets no command rerun, nor one with a red command too heavy for a whole
  // rerun (QUICK-FAIL's fallback reran it with a fresh budget when its red files were not known). GL-1b: when every red
  // command took under QUICK_COMMAND_RERUN_MAX_SEC, the cheap whole rerun stays (a flaky linter or small script).
  // TC-0: a fail-fast run that left commands unstarted is never rerun either (the red stands, see the file rerun).
  failed: (mode === 'quick' && (quickHeavy.length || FILE_PLAN?.runs.length)) || (FILE_PLAN && mode === 'full') || stalledGates.size || skippedAfterRed.length || ranAfterFileRerun.length || failedGates.some((c) => dbRefusal(c)) ? [] : failedGates,
  startSha: START.sha,
  startClean: START.clean,
  // A time-out is not rerun (lib/trackFlaky.js rerunPlan says why): a second full budget usually stops again.
  timedOut: [...timedOutGates],
});
// Said only where a rerun was possible but not allowed: off and the main checkout are quiet (the base gate speaks there).
if (RERUN.reason && TF.setup(K).enabled && WANT.mainTree !== true) console.log(`No flaky rerun: ${RERUN.reason}.`);
if (RERUN.commands.length) {
  console.log(
    `FLAKY CHECK: running the ${RERUN.commands.length} red gate(s) once more on the same commit ` +
      `${String(START.sha).slice(0, 12)}: ${RERUN.commands.join(' ; ')}`,
  );
  const firstSec = (Date.now() - start) / 1000;
  const t1 = Date.now();
  // A fresh budget for the rerun, as the base gate's rerun gets (lib/baseHealth.js runBaseGate).
  const rerunDeadline = GQ.budgetDeadline(t1, budgetSec);
  const stillRed = [];
  const stoppedOnRerun = [];
  let rerunTimedOut = false;
  for (const command of RERUN.commands) {
    const t0 = Date.now();
    const r = await runShell(command, { timeoutMs: rerunDeadline ? Math.max(1000, rerunDeadline - t0) : null, progressMs: PROGRESS_MS, stallMs: STALL_MS });
    const sec = (Date.now() - t0) / 1000;
    addRerunSec(command, sec);
    // A rerun only follows a real red (a time-out is never rerun), so a stop here leaves the command red: the first run
    // failed. Only the verdict line names the stop; timedOutGates (the closing line's TIMEOUT count) stays first-run only.
    if (r.timedOut) {
      rerunTimedOut = true;
      stoppedOnRerun.push(command);
    }
    const out = `${r.out}${r.timedOut ? `\n(stopped after the time budget of ${budgetSec} s: ${budgetSource})` : ''}`;
    const green = TF.runGreen(r); // AUD-B2-3: a stalled or overflowed rerun is never green
    if (!green) {
      stillRed.push(command);
      noteFailing(command, r.out);
    }
    else noteZeroTests(command, r.out);
    console.log(
      resultLine(
        { name: `${command} (rerun)`, status: green ? 'GREEN' : r.timedOut ? 'TIMEOUT' : 'RED', sec, first: green ? '' : rerunFirst(command, out, runCwd) },
        width,
      ),
    );
    // The rerun's log becomes the command's latest (a command still red is red on this run); the first run's file stays.
    writeGateLog(command, `rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s`, out);
    if (logFile)
      fs.appendFileSync(logFile, `\n===== ${command} (rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s) =====\n${logQuoted(out)}`);
  }
  const result = TF.outcome({
    first: { failed: failedGates, durationSec: firstSec },
    rerun: { failed: stillRed, timedOut: stoppedOnRerun, durationSec: (Date.now() - t1) / 1000 },
    startSha: START.sha,
    after: rerunState(),
  });
  if (result.ok) {
    flakyGates = result.flaky;
    failedGates.length = 0;
    failedCount = 0;
    timedOutAny = rerunTimedOut;
    for (const c of flakyGates)
      console.log(`FLAKY: \`${c}\` was red, then green on a rerun on the same commit ${String(START.sha).slice(0, 12)}; counted as green.`);
  } else {
    // A time-out on the rerun is still a time-out in the row and the evidence entry (timed_out), as on the first run.
    if (rerunTimedOut) timedOutAny = true;
    const text = `Not flaky: ${result.reason}. The run stays red.`;
    console.log(text);
    if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
  }
}

const QUAR = require('./lib/quarantine.js').applyToRun({ config: K, folder: require('./lib/queueConfig.js').dataFolder(), failed: failedGates, filesOf: (c) => { const f = failingByCommand.get(c); if (!Array.isArray(f)) return null; const still = f.filter((x) => !fileRerunRed || fileRerunRed.includes(x)); return still.length ? still : null; }, outputOf: (c) => outputByCommand.get(c) ?? null, notEligible: (c) => timedOutGates.has(c) || stalledGates.has(c) || skippedAfterStall.includes(c) || Boolean(dbRefusal(c)), timedOut: timedOutAny }); for (const t of QUAR.lines) { console.log(t); if (logFile) fs.appendFileSync(logFile, `\n${t}\n`); } if (QUAR.green) { failedGates.length = 0; failedCount = 0; fileRerunRed = null; LAYERS.add('quarantine'); }
// FAILFAST-RERUN-1 (A4), fail closed: a run never ends green while a command its fail-fast skipped never ran (a
// quarantine that greened the red command, or any path that cleared the red without the skipped commands running).
if (!failedGates.length && skippedAfterRed.length) {
  failedGates.push(...skippedAfterRed);
  failedCount += skippedAfterRed.length;
  const text = `Not green: ${skippedAfterRed.join(' ; ')} never ran on this commit (fail-fast skipped). The run stays red.`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}
const total = Math.round((Date.now() - start) / 1000);
const minFreeMemoryPct = sampler ? sampler.stop() : null;
// The free memory when the commands started (the sampler's first sample): the gate health view's calm or busy run.
const startFreeMemoryPct = sampler ? sampler.first() : null;
// The commands are done: the next heavy run can start while this process does its bookkeeping.
releaseSlot();
// Every gate command has exited: did one of them change what runs at the next git command (lib/gitExecSurface.js)?
const surfaceChange = SURFACE.finish({ drift: WANT.wanted });
const TESTS_SEEN = testsSeenOfRun();
// --delta (DP-1): green only with more than 0 tests and the tree (untracked included) and HEAD as before the run, and
// (dp1 r2 #3) with every changed test, so every failing file of a red base, among the files the run showed as passed.
// dp1 item 15: only plain docs since a green full run: no test to run, so 0 tests is no problem (the quick gates, lint,
// still ran green); the push proof reuses the full run without this run too (lib/gateEvidence.js deltaCheck).
const DELTA_DOCS_ONLY = Boolean(DELTA && !DELTA.red && !DELTA.cls.tests.length && DELTA.cls.docs.length);
const unseenTests = () => {
  const ran = ranFilesOfRun();
  return DELTA ? [...new Set([...DELTA.cls.tests, ...(DELTA.red ?? [])])].filter((t) => !ran.includes(t)) : [];
};
const cleanAfter = mode === 'delta' ? STATUS_BEFORE != null && treeStatus() === STATUS_BEFORE && headNow().sha === START.sha : null;
const deltaProblem =
  mode !== 'delta' || failedCount
    ? null
    : !cleanAfter
      ? 'the run changed the working tree (a test wrote into the repo) or moved HEAD, so the tests did not run on exactly this commit'
      : !DELTA_DOCS_ONLY && !(Number.isInteger(TESTS_SEEN) && TESTS_SEEN > 0)
        ? filledGates.size
          ? // base1: a targeted gate (`--changed {base}`) that found nothing for a change with tests in it: with
            // --passWithNoTests that exits 0, but it never ran the changed tests, so it proves nothing about them.
            `no tests ran (the targeted quick gate found no test related to the change since ${DELTA?.base?.slice(0, 7)}; --passWithNoTests lets that exit 0, but a run of 0 tests proves nothing about the changed tests)`
          : 'no tests ran (a delta proof needs at least one; the change has no test the quick gate picks)'
        : unseenTests().length
          ? `the quick gate did not show that it ran ${unseenTests().slice(0, 3).join(', ')} (a delta proof needs vitest's per-file lines for every changed test)`
          : null;
// Only now does this process (the orchestrator's side) record the evidence.
const recorded = recordEvidence({
  kind: mode,
  ran: gates,
  // RV-GWD r2: a command not started after a stall stays in failed (see recordEvidence: timedOutGates, notStarted).
  failed: failedGates,
  exit: failedCount === 0 && !deltaProblem ? 0 : stallOnly() && !deltaProblem ? STALL_EXIT : 1,
  timedOut: timedOutAny,
  want: WANT,
  before: BEFORE,
  coverage: COVERAGE,
  tamperReason: surfaceChange,
  flaky: flakyGates,
  flakyFiles,
  quarantined: [...QUAR.files, ...QUAR.loadNotes],
  zeroTests,
  testsSeen: TESTS_SEEN,
  // A --full entry only (QUICK-FAIL: a --quick file rerun's red files never reach the evidence).
  failingFiles: mode === 'full' ? (fileRerunRed ?? failingFilesOfRun()) : null,
  deltaFields: DELTA
    ? { base: DELTA.base, cleanAfter: cleanAfter === true, changed: [...DELTA.cls.tests, ...DELTA.cls.docs], ranFiles: ranFilesOfRun() }
    : null,
});
// LH-T2b: the evidence is recorded, so the lock goes back now, before the flaky findings and the clean copy's removal.
releaseEvidenceLock();
// The store or the git surface changed while the gate commands ran: the run is red whatever the gates said.
// Nothing red but a command that ran nothing (NOT RUN): 4, never 0. RV-GWD: nothing red but a stall: STALL_EXIT (3).
const untouched = !deltaProblem && !recorded.tampered && !surfaceChange;
const exitCode = failedCount === 0 && untouched ? (notRunGates.length ? 4 : 0) : stallOnly() && untouched ? STALL_EXIT : 1;
logRun({
  kind: mode,
  // A NOT RUN command is left out of `gates` (and named in not_run), so the health view never counts it as a run.
  // HF-3b: commands a fail-fast run never started are not runs either.
  ran: gates.filter((c) => !notRunGates.includes(c) && !skippedAfterRed.includes(c)),
  notRun: [...notRunGates, ...skippedAfterRed.filter((c) => !notRunGates.includes(c))],
  failed: failedGates,
  durationSec: (Date.now() - start) / 1000,
  exit: exitCode,
  timedOut: timedOutAny,
  waitSec,
  minFreeMemoryPct,
  startFreeMemoryPct,
  flaky: flakyGates,
  flakyFiles,
  durations,
  rerunDurations,
  // Only the commands still red are kept (TL.gateRow): a flaky rerun that turned green leaves none.
  errors,
});
// REV-L3: a finding per flaky test file only now, after the tamper and git surface checks: a tampered run files none.
if (!recorded.tampered && !surfaceChange) fileFlakyFindings(flakyFiles, { green: failedCount === 0 });
// Probably load, not the code. Only a remark: the exit code above is already decided and stays as it is.
const loadRemark = GL.loadLine({ red: failedCount > 0 || timedOutAny, minFreePct: minFreeMemoryPct, limitPct: LOAD_LIMIT });
if (loadRemark) {
  console.log(loadRemark);
  // In the log too: ravenseat receive and ravenseat merge take the fix brief and the base report from the log's tail.
  if (logFile) fs.appendFileSync(logFile, `\n${loadRemark}\n`);
}
if (recorded.covered) console.log(`Evidence for ${String(START.sha).slice(0, 12)}: ${recorded.covered}.`);
// Review r2 F-H1, F-M1: an unchecked write of another run means no evidence (never red), and a note is only a warning.
if (recorded.unverified)
  console.log(`EVIDENCE NOT RECORDED: ${recorded.reason}. Next: ${require('./lib/projectRoot.js').cliCommand()} gates --${mode} (the gates themselves were not judged).`);
if (recorded.warning && !recorded.tampered) console.log(`EVIDENCE WARNING: ${recorded.warning} (this run's own check found nothing; its result stands).`);
// A run in place that saw ignored files or a shared folder from another lockfile: the one hint (lib/gateClean.js).
const cleanHint = recorded.entry ? GC.hint(recorded.entry, CLEAN_SETUP) : null;
if (cleanHint) console.log(cleanHint);
// The commands are done and the evidence is recorded: the clean copy goes now (kept for a red run with keepOnRed).
keepCopy = GC.afterRun({ exitCode }) === 'keep';
removeCleanCopy();
// A run in a linked worktree without --evidence (a track's own run) records nothing, by design (lib/gateEvidence.js):
// said here, so a green result is not taken for one that receive or merge will reuse.
if (!WANT.wanted && WANT.mainTree === false)
  console.log(
    "This run is not gate evidence: a track's own run in its worktree is informational (any run in a linked worktree " +
      `without --evidence), so ${require('./lib/projectRoot.js').cliCommand()} receive runs the quick gates itself on the delivered tip.`,
  );
if (surfaceChange) {
  // Nothing happened during the run: the plain message for someone who may simply have installed a hook tool.
  const detail = GB.isDriftOnly(surfaceChange) ? GB.driftDetail(SURFACE_FOLDER, cwd) : null;
  const text = detail
    ? `RED (${total} s). ${GB.driftMessage({ ...detail, afterRun: true, ravenseat: require('./lib/projectRoot.js').cliCommand() })}`
    : `RED: ${recorded.reason ?? surfaceChange}. ${GX.INSPECT} (${total} s)`;
  // In the log too: ravenseat receive and ravenseat merge take the fix brief and the base report from the log's tail.
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
  console.log(`${text}${logFile ? `, full log: ${logFile}` : ''}`);
} else if (recorded.tampered)
  console.log(
    `RED: the gate evidence store changed while the gate commands ran (${recorded.reason ?? 'a gate wrote to it'}); the change was dropped and ` +
      `the run recorded as red (tampered). Next: run the gate again (${require('./lib/projectRoot.js').cliCommand()} gates --${mode}) (${total} s)${logFile ? `, full log: ${logFile}` : ''}`,
  );
else if (deltaProblem) console.log(`DELTA NOT PROVEN: ${deltaProblem} (${total} s)${logFile ? `, full log: ${logFile}` : ''}`);
else if (mode === 'delta' && failedCount === 0 && DELTA)
  console.log(
    DELTA_DOCS_ONLY
      ? `DELTA GREEN: ${require('./lib/gateEvidence.js').docsOnlyText(DELTA.base)}; ${gates.length} quick gate(s) in ${total} s${recorded.recorded ? ', recorded for the push check' : ', NOT recorded (the store could not be written)'}`
      : `DELTA GREEN: ${DELTA.red ? `full RED at ${DELTA.base.slice(0, 7)} only in ${DELTA.red.length} test file(s) changed since` : `full GREEN at ${DELTA.base.slice(0, 7)}`}, only tests/docs since (delta GREEN at ${String(START.sha).slice(0, 7)}, ` +
      `${TESTS_SEEN} tests); ${gates.length} quick gate(s) in ${total} s${recorded.recorded ? ', recorded for the push check' : ', NOT recorded (the store could not be written)'}`,
  );
else
  console.log(
    failedCount === 0 && notRunGates.length
      ? `NOT RUN: ${notRunGates.length} of ${gates.length} gate(s) --${mode} ran no tests (${notRunGates.join(' ; ')}): the change ` +
        `reaches most of the suite, so the full run is left to ${require('./lib/projectRoot.js').cliCommand()} receive and ` +
        `the full suite before push. Not green and not red (${total} s)`
      : failedCount === 0
      ? `ALL GREEN: ${gates.length} gate(s) --${mode} in ${total} s${flakyFiles.length ? ` (flaky: green on a rerun of only ${TF.filesText(flakyFiles)})` : flakyGates.length ? ` (flaky: green on a rerun of ${flakyGates.join(' ; ')})` : ''}${QUAR.green ? ` (quarantined: ${[...QUAR.files, ...QUAR.loadNotes.map((c) => `load note on ${c}`)].join(', ')})` : ''}`
      : closingLine(),
  );
// OUT-TRIM-2: a digest per command still red (redDigestLines), in the log only: its readers take the log's tail, and
// the console already has one result line per command. Before the red file lines below, so those stay last.
if (logFile && failedCount)
  for (const c of failedGates) {
    if (!outputByCommand.has(c)) continue;
    const d = redDigestLines(c, outputByCommand.get(c), logFile, fileRerunRed);
    if (d.length) fs.appendFileSync(logFile, `\n${d.join('\n')}\n`);
  }
// rf1 (FR-23): a red full run names every red test file it knows (not only the first), and the command that runs only
// them, the narrow next step after a fix (never the whole suite again for a few files).
const RED_FILES = mode === 'full' && failedCount && !surfaceChange && !recorded.tampered ? (fileRerunRed ?? failingFilesOfRun()) : null;
if (RED_FILES?.length) {
  const only = failedGates
    .map((c) => [c, (failingByCommand.get(c) ?? []).filter((f) => RED_FILES.includes(f))])
    .filter(([, mine]) => mine.length)
    .map(([c, mine]) => TF.fileRerunCommand(c, mine, runScripts(), readRunFile));
  const text = `Red test files (${RED_FILES.length}): ${TF.filesText(RED_FILES)}.${only.every(Boolean) ? ` Run only them: ${only.join(' ; ')}` : ''}`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}
// HF-3 (BM-AUDIT-1 P0-3): a fail-fast batch gate red only in commands that name no test file (a linter) names those
// commands as its "files" and as the run-only line, so the batch culprit search runs just them per step (seconds),
// not the whole full gate per step.
const RED_COMMANDS_ONLY =
  process.env.QUEUE_GATE_FAIL_FAST === '1' && !RED_FILES?.length && mode === 'full' && failedCount && !timedOutAny && !surfaceChange && !recorded.tampered &&
  failedGates.every((c) => !failingByCommand.get(c)?.length && gateType(c) !== 'test');
// HF-3b: a test command that died without a summary (no failing file read) is not "run only it": that would be the whole
// suite per step of the culprit search, without the full gate's own care; the normal red path names it.
if (RED_COMMANDS_ONLY) {
  const text = `Red test files (${failedGates.length}): ${failedGates.join(', ')}. Run only them: ${failedGates.join(' ; ')}`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}
if (!RED_COMMANDS_ONLY && !RED_FILES?.length && mode === 'full' && failedCount && !surfaceChange && !recorded.tampered) { const t = require('./lib/deltaClass.js').unknownFilesText(logFile); console.log(t); if (logFile) fs.appendFileSync(logFile, `\n${t}\n`); }
// QUICK-FAIL (FR-26): a red --quick run names every red test file it knows (ten, then "+N more" and the log), per red
// command that ran tests, or says "not known" and where the output is; a red linter gets no such line. After a file
// rerun that accounted for every file, only the files still red.
if (mode === 'quick' && failedCount && !surfaceChange && !recorded.tampered) {
  const DC = require('./lib/deltaClass.js');
  const testRed = failedGates.filter((c) => shownByCommand.has(c) && !timedOutGates.has(c) && !stalledGates.has(c));
  const byCommand = fileRerunRed ? [['', fileRerunRed]] : testRed.map((c) => [c, shownByCommand.get(c)]);
  const lines = DC.quickFilesLines(byCommand, logFile);
  // The command for only them, when each red test command has one (a plain vitest run; lib/trackFlaky.js fileRerunCommand).
  const only = testRed.map((c) => {
    const mine = (failingByCommand.get(c) ?? []).filter((f) => !fileRerunRed || fileRerunRed.includes(f));
    return mine.length ? TF.fileRerunCommand(c, mine, runScripts(), readRunFile) : null;
  });
  if (lines.length && lines[0].startsWith('Red test files (') && only.length && only.every(Boolean)) lines[0] += ` Run only them: ${only.join(' ; ')}`;
  for (const t of lines) {
    console.log(t);
    if (logFile) fs.appendFileSync(logFile, `\n${t}\n`);
  }
}
process.exit(exitCode);

/**
 * The closing line of a run that is not green (GT-1): a time-out is said as one. `TIMEOUT: n of m gate(s) --quick
 * stopped at the time budget (900 s)` when only time-outs kept it from green; `RED: x of m gate(s) --quick failed and
 * y stopped at the time budget (900 s)` beside a real failure. Only the words change: the exit code and the recorded
 * fields stay "not green" (a time-out says nothing about the code, but nothing proved it green either).
 */
function closingLine() {
  // DEVTEST-LOG-1: the gate log files of the commands still red, with or without --log (that file stays named first).
  const own = gateLogsOf(failedGates);
  const log = `${logFile ? `, full log: ${logFile}` : ''}${own.length ? `, full output: ${own.join(' ; ')}` : ''}`;
  if (stalledGates.size) {
    // GATE-WD: a stall is said as one, apart from a real failure (not green; exit STALL_EXIT when nothing else failed, see stallOnly).
    // The words "stalled (no output for gates.noProgressMin)" stay as they are: lib/batchMerge.js STALL_LINE matches them.
    const notDone = failedGates.filter((c) => timedOutGates.has(c) || stalledGates.has(c) || skippedAfterStall.includes(c)).length;
    const redOnes = failedCount - notDone;
    const skipped = skippedAfterStall.length ? `, ${skippedAfterStall.length} not started after it` : '';
    const head = redOnes ? `RED: ${redOnes} of ${gates.length} gate(s) --${mode} failed and ` : 'STALLED: ';
    return `${head}${[...stalledGates].join(' ; ')} stalled (no output for gates.noProgressMin)${skipped}; not completed, the slot was freed (${total} s)${log}`;
  }
  const stopped = failedGates.filter((c) => timedOutGates.has(c)).length;
  const red = failedCount - stopped;
  const budget = `the time budget (${budgetSec} s, ${budgetSource})`;
  if (!stopped) return `RED: ${failedCount} of ${gates.length} gate(s) --${mode} failed (${total} s)${log}`;
  if (!red)
    return `TIMEOUT: ${stopped} of ${gates.length} gate(s) --${mode} stopped at ${budget}; not green, but nothing failed before the stop (${total} s)${log}`;
  return `RED: ${red} of ${gates.length} gate(s) --${mode} failed and ${stopped} stopped at ${budget} (${total} s)${log}`;
}

