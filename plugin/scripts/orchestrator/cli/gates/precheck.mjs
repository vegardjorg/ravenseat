// =============================================================
// cli/gates/precheck.mjs: `gates --precheck`: the cheapest checks on the changed files first, stop at the first red one
// (lib/gatePrecheck.js), and the changed files against the base branch that it (and a file rerun's FLK-2 line) reads.
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output and exit codes.
//
// Used by: gates.mjs.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { lines } from './output.mjs';

const require = createRequire(import.meta.url);

/**
 * The changed files against the base branch, relative to the gate folder: committed since the fork point (merge-base
 * of HEAD and the base), staged, unstaged and untracked (not ignored). Deleted files are left out of `files` (nothing to
 * check) and kept in `touched` (the guard test trigger).
 * --track-base/--track-tip (the merge step's arguments, lib/trackDiff.js) give a merged track's own diff instead.
 * `git(...a)`: git in the gate folder `cwd` (stdout or null); `option(name)`: a command line option's value.
 * Returns { base, files } or { error }.
 */
export function changedFiles({ git, cwd, K, option }) {
  const wanted = option('--base') || K.baseBranch;
  const candidates = [wanted, `${K.remote}/${wanted}`];
  const ref = candidates.find((c) => git('rev-parse', '--verify', '--quiet', `${c}^{commit}`) != null);
  if (!ref) return { error: `the base branch ${wanted} was not found (also not ${K.remote}/${wanted}); use --base <ref>` };
  const fork = (git('merge-base', 'HEAD', ref) || '').trim();
  if (!fork) return { error: `no merge base between HEAD and ${ref}` };
  const tracked = git('diff', '--name-only', '--relative', '--diff-filter=d', fork);
  const untracked = git('ls-files', '--others', '--exclude-standard');
  // autonomi-RV12 (PRECHECK-GUARDS-2 sec L3): the deleted files too, renames split (--no-renames), so a branch that only
  // deletes or renames away a guard file still runs the guard tests (`touched`); they are never checked themselves.
  const deleted = git('diff', '--name-only', '--relative', '--no-renames', '--diff-filter=D', fork);
  if (tracked == null || untracked == null || deleted == null) return { error: 'git diff failed in the gate folder' };
  let files = [...new Set([...lines(tracked), ...lines(untracked), ...lines(deleted)])];
  const trackBase = option('--track-base');
  // LINT-NODE-1: the lines the branch added, per file (a new, untracked file: 'all'); null when git diff fails.
  const range = trackBase ? `${trackBase}...${option('--track-tip') || 'HEAD'}` : fork;
  const fresh = new Set(trackBase ? [] : lines(untracked));
  const addedLines = (want) => {
    // cicd-RV98: pinned prefixes, so a user's diff.mnemonicPrefix or diff.noprefix cannot change the "+++ b/" header.
    const diff = git('diff', '-U0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--relative', range, '--', ...want);
    if (diff == null) return null;
    const map = require('../../lib/nodeSafetyLint.js').parseAddedLines(diff);
    for (const f of want) if (fresh.has(f)) map.set(f, 'all');
    return map;
  };
  // The branch's own diff for the test size (lib/testRoom.js); null for the merge step, which never checks it.
  const ownDiff = () => {
    if (trackBase) return null;
    const text = git('diff', ...require('../../lib/testRoom.js').DIFF_ARGS, fork);
    return { text, fresh: lines(untracked), branch: (git('rev-parse', '--abbrev-ref', 'HEAD') ?? '').trim() };
  };
  if (trackBase) {
    const own = require('../../lib/trackDiff.js').trackChangedFiles({
      git: (...a) => git(...a),
      trackBase,
      trackTip: option('--track-tip'),
      changed: files,
    });
    if (own == null) return { error: `git diff ${trackBase}... failed` };
    files = lines(own.join('\n'));
  }
  return {
    base: ref,
    files: files.filter((f) => fs.existsSync(path.join(cwd, f))).sort(),
    touched: files.slice().sort(),
    addedLines,
    ownDiff,
  };
}

/** The name (and the command line shown) of the built-in test size check. */
export const TEST_ROOM_CHECK = 'test size (new test lines, built in)';

/** The queue task a branch belongs to, null when there is none; throws when the queue cannot be read. */
function taskOnBranch(branch, K) {
  const { parseJson } = require('../../lib/stateFile.js');
  const queue = parseJson(fs.readFileSync(path.join(require('../../lib/queueConfig.js').dataFolder(), 'queue.json'), 'utf8'));
  return queue.tasks.find((t) => (t?.branch ? t.branch === branch : `${K.branchPrefix}${t?.id}` === branch)) ?? null;
}

/**
 * The test size of the branch's task (lib/testRoom.js), or null when there is nothing to say: the setting is off, the
 * branch has no task, or the tests fit. `stop` makes the precheck red; `lines` is what the track reads. A diff or a queue
 * that cannot be read gives one line and no stop: receive checks again.
 * @returns {{ stop: boolean, lines: string[] } | null}
 */
export function testRoomCheck(ch, { cwd, K, readTask = taskOnBranch }) {
  const TR = require('../../lib/testRoom.js');
  const mode = TR.modeOf(K.testWeakening);
  const own = mode === 'off' ? null : ch.ownDiff?.();
  if (!own) return null;
  let task;
  try {
    task = readTask(own.branch, K);
  } catch {
    return { stop: false, lines: [TR.NOT_CHECKED] };
  }
  if (!task) return null;
  const fresh = own.fresh.flatMap((p) => {
    try {
      return [{ path: p, text: fs.readFileSync(path.join(cwd, p), 'utf8') }];
    } catch {
      return []; // error-ignored: a new file that is gone or no plain file has no lines; receive counts what is committed
    }
  });
  const r = TR.fromDiff(own.text, {
    fresh,
    fixRounds: TR.roundsOf(task),
    testPaths: K.testWeakening?.testPaths,
  });
  if (!r) return { stop: false, lines: [TR.NOT_CHECKED] };
  return r.over ? { stop: mode === 'stop', lines: TR.message(r, { stop: mode === 'stop' }) } : null;
}

/** LINT-NODE-1: the name (and the command line shown) of the built-in node safety check; it runs in-process. */
export const NODE_SAFETY_CHECK = 'node safety (added lines, built in)';

/**
 * LINT-NODE-1: the built-in check of the unsafe Node patterns (lib/nodeSafetyLint.js) on the lines the branch added to
 * the changed .js/.mjs/.cjs files under plugin/scripts (in the Ravenseat repo itself also scripts/ and tests/guards/,
 * NS.filesFor; never in a user project), or null (no such file, or `changed` has no addedLines).
 * `run()` gives { status, out } as a shell run does: 1 with the findings, 0 without (also when git diff fails: a check
 * that cannot read the diff stays out of the way, a miss is better than a false red).
 * @param {{ files: string[], addedLines?: (files: string[]) => Map<string, Set<number>|'all'>|null }} ch
 * @param {{ cwd: string }} o
 */
export function nodeSafetyCheck(ch, { cwd }) {
  if (typeof ch?.addedLines !== 'function') return null;
  const NS = require('../../lib/nodeSafetyLint.js');
  const { matchesAny } = require('../../lib/queueHelpers.js');
  const globs = NS.filesFor(cwd, (rel) => fs.existsSync(path.join(cwd, rel)));
  const relevant = (ch.files ?? []).filter((f) => matchesAny(f, globs));
  if (!relevant.length) return null;
  const readText = (f) => {
    try {
      return fs.readFileSync(path.join(cwd, f), 'utf8');
    } catch {
      return null; // error-ignored: a file that cannot be read has no lines to check
    }
  };
  return {
    name: NODE_SAFETY_CHECK,
    command: NODE_SAFETY_CHECK,
    files: globs,
    budgetSec: 60,
    run() {
      const added = ch.addedLines(relevant);
      if (!added) return { status: 0, out: 'node safety: git diff failed, nothing checked' };
      const findings = NS.lintFiles({ files: relevant, added, readText });
      if (!findings.length) return { status: 0, out: `node safety: ${relevant.length} file(s), no findings on added lines` };
      return { status: 1, out: NS.formatFindings(findings).join('\n') };
    },
  };
}

/** PRECHECK-GUARDS-2: the package.json script that runs the guard tests (the quick gate's `npm run test:guards`). */
export const GUARD_TEST_SCRIPT = 'test:guards';

/**
 * Does the command line run the guard tests so that its exit 0 proves them green? Only commands joined with && count
 * (exit 0 then means each of them ran and passed); any ||, ;, |, & or line break can hide a red run. autonomi-RV18
 * (sec L1): before the guard run only plain `npm run <script>` commands count; other text there can end the line with
 * exit 0, change the folder or hold the guard run inside quotes (exit 0, cd other, echo "a). Pure.
 */
function runsGuardTests(command) {
  const parts = command.split('&&').map((s) => s.trim());
  if (parts.some((s) => /[;|&\r\n#]/.test(s))) return false;
  const at = parts.findIndex((s) => /^npm\s+run\s+test:guards$/.test(s));
  return at !== -1 && parts.slice(0, at).every((s) => /^npm\s+run\s+\w[\w:.-]*$/.test(s));
}

/**
 * PRECHECK-GUARDS-2 (INSP-61): the guard test check a precheck adds when the branch changed a guard file, else null.
 * A guard file is one the gate class raises on (lib/gateClass.js raiseList: gates.raisePaths, else the core floor; the
 * same list that puts a track on the D+ gate, so no second list). The guard tests are the project's own
 * `npm run test:guards` (package.json `scripts`), the same files the quick gate runs at receive; a project without that
 * script gets nothing, and so does one whose gates.precheck already runs it. Pure.
 * @param {{ files: string[], gates?: object, protectedPaths?: string[], scripts?: object|null, checks?: { command: string }[] }} o
 * @returns {{ name: string, command: string, hit: { path: string, entry: string } } | null}
 */
export function guardTestCheck({ files, gates, protectedPaths, scripts, checks = [] }) {
  if (!scripts || typeof scripts[GUARD_TEST_SCRIPT] !== 'string' || !scripts[GUARD_TEST_SCRIPT].trim()) return null;
  const command = `npm run ${GUARD_TEST_SCRIPT}`;
  // autonomi-RV12 (sec L2): only the exact `npm run test:guards` as a command of its own counts as the guard run, not a
  // command that merely holds the text (echo test:guards, npm run test:guards:lite).
  if (checks.some((c) => typeof c?.command === 'string' && runsGuardTests(c.command))) return null;
  const GC = require('../../lib/gateClass.js');
  const hit = GC.protectedHit(files ?? [], GC.raiseList(gates, protectedPaths).raise);
  if (!hit) return null;
  return { name: `guard tests (${command}: ${hit.path} is a guard file)`, command, hit };
}

/** `git show <spec>` in `dir`: stdout, or null when it fails. */
function gitShow(spec, dir) {
  const r = spawnSync('git', ['show', spec], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? r.stdout : null;
}

/** The `scripts` of a package.json text, or null (no text, or it does not parse). Pure. */
export function scriptsOf(text) {
  if (text == null) return null;
  try {
    const pkg = JSON.parse(String(text));
    return pkg && typeof pkg.scripts === 'object' ? pkg.scripts : null;
  } catch {
    return null;
  }
}

/**
 * autonomi-RV12 (PRECHECK-GUARDS-2 sec L1): the package.json scripts the guard test decision reads: the base branch's
 * (`git show <base>:package.json`), so a branch that drops its own test:guards script still gets the check (and goes red
 * on the missing script); the worktree's only when the base has none to read (no git, no such file at the base).
 * What the check then runs is the worktree's `npm run test:guards`; package.json is a protected path at merge.
 * BATCH-S26 r1 (sec M2): `<base>:./package.json` is the file in the gate folder `dir` (a subfolder is allowed), not the
 * repo root's. `show(spec, dir)`: git show's stdout or null (tests pass their own).
 */
export function packageScripts(dir, base, show = gitShow) {
  if (base) {
    const fromBase = scriptsOf(show(`${base}:./package.json`, dir));
    if (fromBase) return fromBase;
  }
  try {
    return scriptsOf(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * --precheck. Exit 0 green (or nothing to check), 1 red, 3 no verdict (a check over its time budget, or the guard tests
 * stood still: STALLED), 2 setup error.
 * `changed()`: changedFiles of this run; `runShell`, `writeGateLog`, `logRun`: the run's own (gates.mjs);
 * `logCommand(command, r)`: a command's output into the --log file, quoted (in gates.mjs, where a guard test reads it);
 * `readScripts(cwd, base)`: the package.json scripts for the guard test decision (packageScripts; a test passes its own);
 * `readTask(branch, K)`: the branch's queue task for the test size (taskOnBranch; a test passes its own);
 * `trackTime({ cwd, prefix })`: the track's time line or null (lib/trackClock.js timeLineHere; a test passes its own).
 */
export async function precheckMode({ args, cwd, K, logFile, changed, runShell, writeGateLog, logRun, logCommand, readScripts = null, readTask, trackTime = null }) {
  // The gate log files of the precheck commands that were not green, for the row and the red line.
  const precheckRedLogs = [];
  const builtIn = new Map();
  /** One precheck command: runShell (a built-in check in-process), and the output in its gate log file and the --log file. */
  const runCommand = async (command, { timeoutMs }) => {
    const r = builtIn.get(command)?.run() ?? (await runShell(command, { timeoutMs }));
    const own = writeGateLog(command, `exit ${r.status ?? 'unknown'}${r.timedOut ? ', timeout' : ''}`, r.out);
    if (own && (r.status !== 0 || r.timedOut)) precheckRedLogs.push(own);
    logCommand(command, r);
    return r;
  };
  const P = require('../../lib/gatePrecheck.js');
  const json = args.includes('--json');
  const exists = (rel) => fs.existsSync(path.join(cwd, rel)) || fs.existsSync(path.join(K.root, rel));
  const pathDirs = String(process.env.PATH ?? process.env.Path ?? '')
    .split(path.delimiter)
    .filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  // PATH only (WEEKEND-REVIEW-1 G4): the check runs the bare name, so a tool that is only in .venv would be a false RED.
  const hasTool = (name) => pathDirs.some((dir) => exts.some((ext) => fs.existsSync(path.join(dir, `${name}${ext}`))));
  const checks = P.checksFrom(K.gates, exists, { hasTool });
  const ch = changed();
  if (ch.error) {
    if (json) console.log(JSON.stringify({ ok: false, status: 'ERROR', error: ch.error }));
    else console.error(`precheck: ${ch.error}`);
    return 2;
  }
  const time = json ? null : (trackTime ?? require('../../lib/trackClock.js').timeLineHere)({ cwd, prefix: K.branchPrefix });
  if (time) console.log(time);
  // PRECHECK-GUARDS-2: a branch that changed a guard file also runs the guard tests, last (the cheap checks stop first).
  // Not when the quick gate runs in a container: the guard tests are the project's code too, and receive runs that gate.
  const guard = P.containerGate(K.gates) ? null : guardTestCheck({
    files: ch.touched ?? ch.files,
    gates: K.gates,
    protectedPaths: K.protectedPaths,
    scripts: (readScripts ?? packageScripts)(cwd, ch.base),
    checks,
  });
  const guardChecks = guard ? P.checksFrom({ ...K.gates, precheck: [{ name: guard.name, command: guard.command }] }, exists) : [];
  // Tests over the room: red before the slow guard tests when the setting is stop. Otherwise it is no check of its own, so
  // a precheck where nothing else ran never turns GREEN on it; the lines are printed at the end.
  const room = testRoomCheck(ch, { cwd, K, readTask });
  if (room?.stop) {
    const check = { name: TEST_ROOM_CHECK, command: TEST_ROOM_CHECK, budgetSec: 60, run: () => ({ status: 1, out: room.lines.join('\n') }) };
    builtIn.set(check.command, check);
    checks.push(check);
  }
  checks.push(...guardChecks);
  // H4 (review 18.12): a branch that only deletes a guard file has no file left to check (ch.files is empty), and
  // runPrecheck skips every check when nothing changed, so the guard tests were skipped and the precheck said green.
  // A deletion is a change: then only the guard tests run, against the touched files (nothing else has a file to read).
  const guardOnly = guardChecks.length > 0 && ch.files.length === 0 && (ch.touched ?? []).length > 0;
  // LINT-NODE-1: the unsafe Node patterns on added lines, first (in-process, the cheapest check).
  const nodeSafety = nodeSafetyCheck(ch, { cwd });
  if (nodeSafety) {
    builtIn.set(nodeSafety.command, nodeSafety);
    checks.unshift(nodeSafety);
  }
  // The files the run is about: in the guard-only case the touched (deleted) files, so the header, the log and the JSON
  // name what the guard tests ran on, never "0 changed file(s)" (review FIX-GATES-MERGE-1 security L1).
  const shown = guardOnly ? ch.touched : ch.files;
  if (logFile) fs.writeFileSync(logFile, `gates --precheck in ${cwd} against ${ch.base}\n${shown.join('\n')}\n`);
  const t0 = Date.now();
  const r = await P.runPrecheck(
    guardOnly ? { checks: guardChecks, changed: ch.touched, run: runCommand, root: cwd } : { checks, changed: ch.files, run: runCommand, root: cwd },
  );
  // The whole message, in order: errorLines keeps only the lines that look like an error, and a test title can.
  const roomRow = r.results.find((x) => x.name === TEST_ROOM_CHECK && x.status === 'RED');
  if (roomRow) roomRow.errors = room.lines;
  const totalSec = (Date.now() - t0) / 1000;
  const noVerdict = r.status === 'TIMEOUT' || r.status === 'STALLED';
  const exit = r.ok ? 0 : noVerdict ? 3 : 1;
  const ran = r.results.filter((x) => ['GREEN', 'RED', 'TIMEOUT', 'STALLED'].includes(x.status));
  logRun({
    kind: 'precheck',
    ran: ran.map((x) => x.name),
    failed: ran.filter((x) => x.status !== 'GREEN').map((x) => x.name),
    durationSec: totalSec,
    exit,
    timedOut: noVerdict, // not completed, as gates.mjs logs a stall
    durations: Object.fromEntries(ran.map((x) => [x.name, x.sec])),
    errors: P.rowErrors(r.results),
    logFiles: precheckRedLogs,
  });
  if (json)
    console.log(
      JSON.stringify(
        { ok: r.ok, status: r.status, stoppedAt: r.stoppedAt, base: ch.base, changed: shown, totalSec, checks: r.results, ...(room ? { testSize: room.lines } : {}) },
        null,
        2,
      ),
    );
  else {
    for (const l of P.precheckLines(r, { changedCount: shown.length, base: ch.base, totalSec })) console.log(l);
    if (room && !room.stop) for (const l of room.lines) console.log(l);
    if (!r.ok && logFile) console.log(`full log: ${logFile}`);
    if (!r.ok && precheckRedLogs.length) console.log(`full output: ${precheckRedLogs.join(' ; ')}`);
  }
  return exit;
}
