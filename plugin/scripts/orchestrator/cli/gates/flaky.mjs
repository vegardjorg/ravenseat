// =============================================================
// cli/gates/flaky.mjs: the reruns of a red gate run (lib/trackFlaky.js): the file rerun (rf1, only the red test files,
// gates.flakyRerunFiles), the command rerun of a track's gate (gates.flakyRerun), the finding per flaky test file, and
// the test run log note of a red --quick command (QUICK-FAIL, FR-26).
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output, exit codes and rows. The rerun functions print and give back what
// changed; gates.mjs applies it to the run's state (failed commands, time-outs, flaky names).
//
// Used by: gates.mjs.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';


const require = createRequire(import.meta.url);
const { firstErrorLine, gateType, resultLine } = require('../../lib/orchestratorHelp.js');
const TF = require('../../lib/trackFlaky.js');
const GQ = require('../../lib/gateQueue.js');

/**
 * GL-1b: GL-1 meant to stop only the blind rerun of a HEAVY quick command (the 276-file test-changed run, 9-30 min), but
 * it stopped every one, also the flaky rerun of a cheap command (a linter, a small script). A red --quick command whose
 * failing files are not known is rerun whole once again when its first run took under this many seconds: a second run
 * then costs at most a minute, while the heavy commands this guards against take several. QUEUE_GATE_QUICK_RERUN_MAX_SEC
 * sets it in the tests only (0: every command counts as heavy).
 */
export function quickRerunMaxSec(env = process.env) {
  const t = Number(env.QUEUE_GATE_QUICK_RERUN_MAX_SEC);
  return env.QUEUE_GATE_QUICK_RERUN_MAX_SEC != null && Number.isFinite(t) && t >= 0 ? t : 60;
}

/** QUICK-FAIL review M1: a rerun's result line names its failing test files when the output is vitest's (never a passing line). */
export function rerunFirst(command, out, runCwd) {
  const DC = require('../../lib/deltaClass.js');
  return DC.vitestOutput(out) ? DC.quickFirstText(DC.failingTestFiles(out)) : firstErrorLine(gateType(command), out, runCwd);
}

/** QUICK-FAIL: a new file name for a --quick command's test run log note (scripts/test-runs.mjs gateRowNote). */
let rowOutCount = 0;
export function newRowOut() {
  return path.join(os.tmpdir(), `ravenseat-gate-row-${process.pid}-${Date.now()}-${++rowOutCount}.jsonl`);
}

/**
 * QUICK-FAIL (FR-26): adds a red --quick command's failing test files (failed_files, the first 50, and failed_file_count)
 * to the test run log row the command wrote (scripts/test-runs.mjs), then removes the note. The note is written by the
 * command, so only a file named test-runs.jsonl (or the RAVENSEAT_TEST_RUNS_LOG the command got, `namedLog()`) is
 * touched, only a row written since the command started, and only by adding fields (lib/deltaClass.js addRunRowFields).
 * Fail open: never a changed result.
 */
export function addFilesToRunRow(rowOut, files, since, { namedLog }) {
  if (!rowOut) return;
  try {
    let notes = '';
    try {
      notes = fs.readFileSync(rowOut, 'utf8');
    } catch {
      return; // the command logged no row
    }
    if (!Array.isArray(files) || !files.length) return;
    const DC = require('../../lib/deltaClass.js');
    const logName = namedLog();
    const named = logName ? path.resolve(logName) : null;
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

/** One line on the console and in the --log file. */
function say(logFile, text) {
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, `\n${text}\n`);
}

/**
 * The file rerun of a red run (rf1, lib/trackFlaky.js filePlan): only the failing test files, once, on the same commit,
 * with a fresh budget. `plan`: FILE_PLAN with runs. `run`: the run's own parts and state (gates.mjs; its logFileRerun and
 * logCommandRerun write a rerun's output into the --log file, quoted, and stay in gates.mjs, where a guard test reads
 * every such write). Prints the result
 * lines and the verdict; gives back { ok, flakyGates, flakyFiles, stopped, red } for gates.mjs to apply.
 */
export async function runFileRerun(plan, run) {
  const { start, startSha, budgetSec, budgetSource, runShell, progressMs, stallMs, width, writeGateLog, logFile, logFileRerun, runCwd, rerunState, changedFiles, skippedTail, addRerunSec } = run;
  console.log(
    `FLAKY CHECK: running only the ${plan.files.length} red test file(s) once more on the same commit ` +
      `${String(startSha).slice(0, 12)}: ${TF.filesText(plan.files)}`,
  );
  const firstSec = (Date.now() - start) / 1000;
  const t1 = Date.now();
  // A fresh budget for the rerun, as the command rerun gets.
  const rerunDeadline = GQ.budgetDeadline(t1, budgetSec);
  const results = [];
  for (const one of plan.runs) {
    const t0 = Date.now();
    // stallMs as on the main run: a hung rerun ends as STALLED instead of holding the slot for its whole budget (audit P0-7).
    const r = await runShell(one.rerun, { timeoutMs: rerunDeadline ? Math.max(1000, rerunDeadline - t0) : null, progressMs, stallMs });
    const sec = (Date.now() - t0) / 1000;
    addRerunSec(one.command, sec);
    results.push(r);
    const out = `${r.out}${r.timedOut ? `\n(stopped after the time budget of ${budgetSec} s: ${budgetSource})` : ''}`;
    const green = TF.runGreen(r); // AUD-B2-3: a stalled or overflowed rerun is never green
    console.log(
      resultLine(
        { name: `${one.rerun} (rerun)`, status: green ? 'GREEN' : r.timedOut ? 'TIMEOUT' : 'RED', sec, first: green ? '' : rerunFirst(one.command, out, runCwd()) },
        width,
      ),
    );
    // The file rerun's log is its own; the command's first-run log stays the one the row and the red line name.
    writeGateLog(one.rerun, `rerun of ${one.command}, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s`, out);
    logFileRerun(`${one.rerun} (rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s)`, out);
  }
  const result = TF.fileOutcome({
    runs: plan.runs,
    results,
    startSha,
    after: rerunState(),
    firstSec,
    rerunSec: (Date.now() - t1) / 1000,
  });
  const at = String(startSha).slice(0, 12);
  const trackChanged = changedFiles().files ?? null; // FLK-2: the track's diff against its base, null when unknown
  if (result.ok) {
    // REV-L2: `flaky` keeps its meaning (the commands that were red, then green: the gate health view, flakyObserved
    // and receive read it as commands); the files go in `flaky_files`.
    const flakyGates = [...new Set(plan.runs.map((r) => r.command))];
    const flakyFiles = result.flaky;
    for (const f of flakyFiles) console.log(TF.fileFlakyLine(f, { at, changed: trackChanged }));
    return { ok: true, flakyGates, flakyFiles, stopped: false, red: null };
  }
  // SEC-M2: a partial rerun (some files green, some red again) still names the green ones as flaky; the run stays red.
  const flakyFiles = result.passed ?? [];
  for (const f of flakyFiles) console.log(TF.fileFlakyLine(f, { at, partial: true, changed: trackChanged }));
  // FAILFAST-RERUN-1 (A2): the red stands, and the commands fail-fast skipped are not started.
  say(logFile, `Not flaky: ${result.reason}. The run stays red.${skippedTail()}`);
  return { ok: false, flakyGates: null, flakyFiles, stopped: result.stopped.length > 0, red: result.accounted && result.red.length ? result.red : null };
}

/**
 * The flaky check on a track's gate (lib/trackFlaky.js rerunPlan, gates.flakyRerun): the red commands, once, on the same
 * commit, with a fresh budget. `commands`: RERUN.commands. `noteFailing` and `noteZeroTests`: gates.mjs's notes per
 * command. Prints the result lines and the verdict; gives back { ok, flaky, rerunTimedOut } for gates.mjs to apply.
 */
export async function runCommandRerun(commands, run) {
  const { start, startSha, failedGates, budgetSec, budgetSource, runShell, progressMs, stallMs, width, writeGateLog, logFile, logCommandRerun, runCwd, rerunState, addRerunSec, noteFailing, noteZeroTests } = run;
  console.log(
    `FLAKY CHECK: running the ${commands.length} red gate(s) once more on the same commit ` +
      `${String(startSha).slice(0, 12)}: ${commands.join(' ; ')}`,
  );
  const firstSec = (Date.now() - start) / 1000;
  const t1 = Date.now();
  // A fresh budget for the rerun, as the base gate's rerun gets (lib/baseHealth.js runBaseGate).
  const rerunDeadline = GQ.budgetDeadline(t1, budgetSec);
  const stillRed = [];
  const stoppedOnRerun = [];
  let rerunTimedOut = false;
  for (const command of commands) {
    const t0 = Date.now();
    const r = await runShell(command, { timeoutMs: rerunDeadline ? Math.max(1000, rerunDeadline - t0) : null, progressMs, stallMs });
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
    } else noteZeroTests(command, r.out);
    console.log(
      resultLine(
        { name: `${command} (rerun)`, status: green ? 'GREEN' : r.timedOut ? 'TIMEOUT' : 'RED', sec, first: green ? '' : rerunFirst(command, out, runCwd()) },
        width,
      ),
    );
    // The rerun's log becomes the command's latest (a command still red is red on this run); the first run's file stays.
    writeGateLog(command, `rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s`, out);
    logCommandRerun(`${command} (rerun, exit ${r.status ?? 'unknown'}, ${Math.round(sec)} s)`, out);
  }
  const result = TF.outcome({
    first: { failed: failedGates, durationSec: firstSec },
    rerun: { failed: stillRed, timedOut: stoppedOnRerun, durationSec: (Date.now() - t1) / 1000 },
    startSha,
    after: rerunState(),
  });
  if (result.ok) {
    for (const c of result.flaky)
      console.log(`FLAKY: \`${c}\` was red, then green on a rerun on the same commit ${String(startSha).slice(0, 12)}; counted as green.`);
    return { ok: true, flaky: result.flaky, rerunTimedOut };
  }
  // A time-out on the rerun is still a time-out in the row and the evidence entry (timed_out), as on the first run.
  say(logFile, `Not flaky: ${result.reason}. The run stays red.`);
  return { ok: false, flaky: null, rerunTimedOut };
}

/**
 * A finding per flaky test file (rf1), only in a run that records evidence (the main checkout, --evidence): a track's
 * own run is a trial. Through `ravenseat finding`, so it is deduplicated on the title (the file) and its count goes up
 * when the file is flaky again. Fail open: a finding that cannot be filed is one NOTE, never a changed result.
 */
export function fileFlakyFindings(files, { green, want, startSha, mode, cwd }) {
  if (!want.wanted || !files.length) return;
  let projects = [];
  try {
    const q = JSON.parse(fs.readFileSync(path.join(require('../../lib/queueConfig.js').dataFolder(), 'queue.json'), 'utf8'));
    projects = Object.keys(q?.projects ?? {});
  } catch {
    projects = [];
  }
  // As the base gate's flaky finding (cli/baseHealth.mjs fileFlaky): the only registered project, or the track's; none
  // registered is a NOTE, never a new project made for a finding.
  if (!projects.length) {
    console.log(`NOTE: no registered project to file the flaky finding under (${require('../../lib/projectRoot.js').cliCommand()} project <pid>); the time log has the row.`);
    return;
  }
  const at = String(startSha).slice(0, 12);
  for (const f of files) {
    const r = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../queue.mjs', import.meta.url)),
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
