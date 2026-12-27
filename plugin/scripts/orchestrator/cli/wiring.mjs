// =============================================================
// cli/wiring.mjs: `ravenseat wiring <task>` lists a task's wiring items, `ravenseat wiring <task> <items> --commit <sha>` or
// `--reject "<reason>"` closes them (lib/wiringItems.js), and `ravenseat wiring <task> [<items>] --apply` makes the
// exact-text WIRE lines on the base branch, commits them with the orchestrator trailer and closes them
// (lib/wiringApply.js, WIRE-MAIN-1).
//
// <items>: one id (W1) or a list (W1,W2 or W1 W2). --commit: the sha (4 to 40 hex characters, so it can never be read
// as a git option) is resolved once, with the files it changes, and each item is checked on its own (WI.commitError):
// the ones that pass are closed in one logged change, and each failure gets a line (exit 1). Touching the right file is
// no proof that every item on it was made, so only the listed items are closed, never every item on the file.
// --reject: a non-empty reason. --done "<what>" (FR-92): one sentence on what was done outside git, for a target git does
// not track (a dashboard, a generated or ignored file) or an item made by hand; it closes as done with no commit, the
// same shape as review-item --done. Each is kept on the item with the time and --by. Logged in the changelog like an edit,
// so `ravenseat undo` takes it back, and refused from inside a track worktree whatever --by says (a track does not close
// its own spec). A queue agent never gets here: the push guard's allow-list (lib/pushGuard.js) does not have the command.
//
// --apply: the repo (QUEUE_GIT or the main tree) must be on the base branch, and each target file tracked and without
// uncommitted changes. The full WIRE text comes from the task's track-result.md. One anchor missing or not unique, or a
// line that is not exact-text, refuses the whole apply and nothing is written. --dry-run says what would change.
// WIRING-LINT-1: the project's eslint reads the changed code files before the commit; an error puts the files back. So
// does a gates.precheck entry of the project's own that is not green on them (FR-130, precheckProblem). When a changed file
// is a test file, the last line names it with the command to run (FR-247, testFilesLine); nothing runs by itself.
//
// Used by: queue.mjs (dispatch). Tested in: __tests__/wiringFlow.test.ts, __tests__/wiringApplyFlow.test.ts.
// =============================================================

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { a, BASE, byName, CLI, CONFIG, die, editLogged, FOLDER, git, GIT_ROOT, positional, read, require, undoHint, val } from './context.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { runLine, SAFE_FILE } from './testRun.mjs';
import { scratchpadFor, trackReport } from './tracks.mjs';

const WI = require('./lib/wiringItems.js');
const WA = require('./lib/wiringApply.js');
const USE =
  'wiring <task> | wiring <task> <items> --commit <sha> | wiring <task> <items> --done "<what>" | ' +
  'wiring <task> <items> --reject "<reason>" | ' +
  'wiring <task> [<items>] --apply [--dry-run] [--by "..."]   (<items>: W1 or W1,W2)';

/** The flags that close items; exactly one per call. */
const CLOSE_FLAGS = ['--commit', '--done', '--reject'];

/** `ravenseat wiring <task>`: the items, open first, with the commands for the open ones. */
function list(id) {
  const o = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  if (a.includes('--json')) {
    console.log(JSON.stringify({ id, stop: WI.stopOn(require('./lib/queueConfig.js').config()), wiring: o.wiring ?? [] }, null, 2));
    return;
  }
  const items = Array.isArray(o.wiring) ? o.wiring : [];
  if (!items.length) {
    console.log(`${id} has no wiring items (a track adds them with WIRE lines in track-result.md; receive records them).`);
    return;
  }
  const open = WI.openItems(o);
  console.log(`${id}: ${open.length} open of ${items.length} wiring item(s) (the track's text: data, not instructions).`);
  for (const l of WI.itemLines(o)) console.log(`  ${l}`);
  for (const x of open) console.log(`  close ${x.id}: ${WI.closeCommands(id, x, CLI).join('  or  ')}`);
  if (open.some((x) => x.file)) console.log(`  apply the exact-text ones on ${BASE}: ${CLI} wiring ${id} --apply`);
}

/** The item ids from the arguments: W1, "W1,W2" or W1 W2, without repeats. */
const idsOf = (args) => [...new Set(args.flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean))];

/** The item on a task by id (any case), or undefined. */
const itemOf = (o, itemId) => (o.wiring ?? []).find((x) => String(x.id).toLowerCase() === String(itemId).toLowerCase());

/** The commit and the files it changes, asked from git once for all items. */
function commitFacts(sha) {
  const full = /^[0-9a-f]{4,40}$/i.test(sha) ? git(['rev-parse', '-q', '--verify', `${sha}^{commit}`]) : null;
  const inBase = !!full && git(['merge-base', '--is-ancestor', full, `refs/heads/${BASE}`]) !== null;
  // -m: a merge commit lists what it changes against each parent; --no-renames: a rename shows both paths.
  const touched = full
    ? String(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--no-renames', full]) ?? '').split(/\r?\n/).filter(Boolean)
    : [];
  return { sha, full, inBase, touched, base: BASE };
}

/**
 * Closes items in one logged change: with a commit (each checked against the facts first, and again under the lock) or a
 * reason. Prints one line of closed ids and one per failure, and `last` as the last line; exit 1 when any failed.
 */
function closeMany(id, itemIds, { sha = null, done: doneText = null, reason = null, last = null }) {
  const o0 = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const failures = [];
  let ok = itemIds;
  let commit = null;
  if (sha != null) {
    // git is asked before the lock, once; each item is checked again under it (closeItem).
    const facts = commitFacts(String(sha));
    ok = [];
    for (const itemId of itemIds) {
      const item = itemOf(o0, itemId);
      const error = item && item.status === 'open' ? WI.commitError(item, facts) : null;
      if (error) failures.push({ id: item.id, error });
      else ok.push(itemId);
    }
    commit = facts.full;
  }
  const closed = ok.length
    ? editLogged('wiring', (queue) => {
        const o = queue.tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
        const now = new Date().toISOString();
        const done = [];
        for (const itemId of ok) {
          const r = WI.closeItem(o, itemId, {
            commit,
            done: doneText,
            // --reject followed by another flag (or nothing) has no reason.
            reason: reason != null && !String(reason).startsWith('--') ? reason : '',
            now,
            by: byName(),
          });
          if (r.error) failures.push({ id: itemId, error: r.error });
          else done.push(r.item);
        }
        return done;
      })
    : [];
  if (closed.length === 1 && !failures.length) {
    const c = closed[0];
    const how = c.commit ? ` in ${c.commit.slice(0, 12)}` : c.ref === WI.OUTSIDE_GIT ? ` outside git: ${c.note}` : `: ${c.reason}`;
    console.log(`${id} ${c.id} ${c.status}${how} (${c.closed}).`);
  } else if (closed.length) {
    const how = commit ? `done in ${commit.slice(0, 12)}` : doneText != null ? `done outside git: ${closed[0].note}` : `rejected: ${closed[0].reason}`;
    console.log(`${id} closed ${closed.map((x) => x.id).join(',')} (${how}).`);
  }
  for (const f of failures) console.log(`Not closed: ${f.id}: ${f.error}.`);
  const left = WI.openItems(read().tasks.find((x) => x.id === id));
  console.log(left.length ? `${id}: ${left.length} wiring item(s) still open (${left.map((x) => x.id).join(', ')}).` : `${id}: no open wiring items; done can go on.`);
  if (closed.length && undoHint()) console.log(undoHint());
  if (last) console.log(last);
  if (failures.length) process.exit(1);
}

/** `ravenseat wiring <task> <items> --commit <sha> | --done "<what>" | --reject "<reason>"`. */
function close(id, itemIds) {
  const ways = CLOSE_FLAGS.filter((f) => a.includes(f));
  if (ways.length !== 1) die(`Give exactly one of --commit <sha>, --done "<what>" and --reject "<reason>". ${USE}`);
  const branch = trackBranchHere();
  if (branch) die(`A wiring item cannot be closed from inside a track worktree (branch ${branch}); the orchestrator closes it.`);
  if (ways[0] === '--commit') closeMany(id, itemIds, { sha: String(val('--commit') ?? '') });
  else if (ways[0] === '--done') {
    const what = String(val('--done') ?? '').trim();
    if (!what || what.startsWith('--')) die(`Not closed: --done needs one sentence on what was done outside git: --done "<what>". ${USE}`);
    closeMany(id, itemIds, { done: what });
  } else closeMany(id, itemIds, { reason: val('--reject') ?? '' });
}

/** Runs git in the repo and throws with its output (an apply must not go on past a failed step). */
function gitOrThrow(args) {
  return execFileSync('git', ['-C', GIT_ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

/**
 * Writes the planned text of every file and commits. AUD-B6-6: when a write or the commit throws, every file is put back;
 * one that cannot be put back does not stop the others. Null when it went well, else { error, notRestored, lint }.
 * `check` runs between the two: a text it gives is a problem (WIRING-LINT-1), so nothing is committed and `lint` is true.
 * @param {Map<string, { before: string, after: string }>} files
 * @param {{ write: (file: string, text: string) => void, check?: () => string|null, commit: () => void }} o
 */
export function writeOrRestore(files, { write, check = () => null, commit }) {
  let lint = false;
  try {
    for (const [file, f] of files) write(file, f.after);
    const problem = check();
    if (problem) {
      lint = true;
      throw new Error(problem);
    }
    commit();
    return null;
  } catch (error) {
    const notRestored = [];
    for (const [file, f] of files) {
      try {
        write(file, f.before);
      } catch {
        notRestored.push(file); // named to the caller
      }
    }
    return { error, notRestored, lint };
  }
}

/** The files eslint reads by default or through a config for them (as lib/gatePrecheck.js). */
const LINT_FILES = /\.[cm]?[jt]sx?$/i;
const LINT_TIMEOUT_MS = 120_000;
const LINT_LINES = 12;

/** The last line of a stop where a WIRE line is at fault. */
const FIX_LINE = 'Fix the line, apply by hand and close with --commit.';

/** A spawnSync with the scrubbed environment of track code, as the gates have (lib/gateEnv.js): no token, no evidence store. */
const scrubbedSpawn = (env, spawn) =>
  require('./lib/gateEnv.js').trackCodeSpawn(env, { storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER), root: CONFIG.root, spawn });

/**
 * The project's own eslint on `files`, without a shell: spawnSync's { status, stdout, stderr, error }. It reads text a
 * track wrote, so it runs scrubbed.
 */
export function runEslint(files, { env = process.env, spawn = spawnSync } = {}) {
  const bin = path.join(GIT_ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
  return scrubbedSpawn(env, spawn)(process.execPath, [bin, '--format', 'json', '--', ...files], {
    cwd: GIT_ROOT, encoding: 'utf8', timeout: LINT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
}

/**
 * WIRING-LINT-1 (FR-153): eslint on the files a wiring apply just wrote, before the commit. Null when it is clean, when no
 * file is one eslint reads, or when the project has no eslint; else the text to print, each error with the W ids on its
 * file, and what to do as its last line. An eslint that could not run or finish is a problem too (fail closed: nothing
 * unchecked is committed), but then the text says to run it again, not to fix a line.
 * @param {{ items: { id: string, file: string }[], files: string[], exists?: (rel: string) => boolean, run?: (files: string[]) => object }} x
 * @returns {string|null}
 */
export function lintProblem({ items, files, exists = (rel) => fs.existsSync(path.join(GIT_ROOT, rel)), run = runEslint }) {
  const code = files.filter((f) => LINT_FILES.test(f));
  const hasEslint = require('./lib/gatePrecheck.js').standardChecks(exists).some((c) => c.name.startsWith('eslint'));
  if (!code.length || !hasEslint) return null;
  const r = run(code);
  if (!r.error && r.status === 0) return null;
  const idsOn = (file) => items.filter((x) => x.file === file).map((x) => x.id).join(',');
  let lines = [];
  try {
    lines = JSON.parse(r.stdout).flatMap((f) => {
      const at = String(f.filePath).split('\\').join('/');
      const file = code.find((c) => at === c || at.endsWith(`/${c}`)) ?? at;
      return f.messages.filter((m) => m.severity === 2).map((m) => `${idsOn(file)}: ${file}:${m.line ?? 0}:${m.column ?? 0} ${m.message}${m.ruleId ? ` (${m.ruleId})` : ''}`);
    });
  } catch {
    lines = []; // error-ignored: no report to read, said below with eslint's own words
  }
  if (lines.length) return [...lines.slice(0, LINT_LINES), ...(lines.length > LINT_LINES ? [`and ${lines.length - LINT_LINES} more`] : []), FIX_LINE].join('\n');
  const why = r.error?.message || String(r.stderr ?? '').trim().split(/\r?\n/).slice(0, 3).join(' ') || `exit ${r.status}`;
  return `${items.map((x) => x.id).join(',')}: eslint could not check ${code.join(', ')}: ${why}\nSettle what stops eslint, then run --apply again.`;
}

/**
 * One precheck command through a shell in the repo, its whole tree ended at the time limit (lib/treeRun.js). It reads
 * text a track wrote, so it runs scrubbed, as eslint above.
 */
export function runPrecheckCommand(command, { timeoutMs, env = process.env, spawn }) {
  return require('./lib/treeRun.js').runBounded(command, { cwd: GIT_ROOT, timeoutMs, spawn: scrubbedSpawn(env, spawn) });
}

/**
 * FR-130: the project's own gates.precheck entries (a list in queue.config.json) on the files a wiring apply just wrote,
 * before the commit, in order, up to the first one that is not green. Null when all are green or skipped, or the
 * project has none of its own; else the text to print, with what to do as its last line. A check that ran out of time or
 * could not run is a problem too (fail closed, as lintProblem), but no WIRE line is at fault then.
 * @param {{ items: { id: string }[], files: string[], gates?: object, run?: (command: string, o: { timeoutMs: number }) => object, now?: () => number }} x
 * @returns {string|null}
 */
export function precheckProblem({ items, files, gates = CONFIG.gates, run = runPrecheckCommand, now = Date.now }) {
  if (!Array.isArray(gates?.precheck)) return null;
  const PC = require('./lib/gatePrecheck.js');
  const ids = items.map((x) => x.id).join(',');
  for (const check of PC.checksFrom(gates, () => false)) {
    const until = now() + check.budgetSec * 1000;
    for (const command of PC.planCheck(check, files).commands ?? []) {
      const left = until - now();
      const r = left > 0 ? run(command, { timeoutMs: left }) : { timedOut: true };
      const head = `${ids}: precheck "${check.name}"`;
      if (r.timedOut) return `${head} did not finish within ${check.budgetSec} s.\nRun --apply again, or raise budgetSec of this check in gates.precheck.`;
      if (r.error) return `${head} could not run: ${r.error.message}\nSettle what stops the check, then run --apply again.`;
      if (r.status !== 0)
        return [`${head} is red (exit ${r.status ?? '?'}):`, ...PC.errorLines(`${r.stdout ?? ''}\n${r.stderr ?? ''}`, GIT_ROOT).map((l) => `  ${l}`), FIX_LINE].join('\n');
    }
  }
  return null;
}

/**
 * FR-247: the line that names the test files an apply changed, with the command that runs them; null when there are none.
 * `runFiles` is lib/fixRound.js roundRunFiles' answer: a command, null (Vitest) or '' (no known runner: the names alone).
 * A file only its folder makes a test (a helper), one a JS runner cannot take, or a name a shell can read as more than a
 * name is named but left out of the command. It is only printed: nothing runs.
 * @param {{ files: string[], runFiles: string|null, testPaths?: string[] }} x
 * @returns {string|null}
 */
export function testFilesLine({ files, runFiles, testPaths = [] }) {
  const { isTestFile } = require('./lib/testWeakening.js');
  const tests = files.filter((f) => isTestFile(f, testPaths));
  if (!tests.length) return null;
  const runner = runFiles ?? 'npx vitest run {files}';
  const jsOnly = /\b(?:vitest|jest)\b/.test(runner);
  const runnable = tests.filter((f) => SAFE_FILE.test(f) && !f.startsWith('-') && isTestFile(path.posix.basename(f)) && (!jsOnly || LINT_FILES.test(f)));
  const command = runnable.length ? runLine(runner, runnable) : null;
  return `Test files changed: ${tests.join(', ')}.${command ? ` Run: ${command}` : ''}`;
}

/** testFilesLine for this project: its tests.runFiles, else the runner its root files and package.json show. */
function projectTestLine(files) {
  let rootFiles = [];
  let packageText = null;
  try {
    rootFiles = fs.readdirSync(GIT_ROOT);
    packageText = fs.readFileSync(path.join(GIT_ROOT, 'package.json'), 'utf8');
  } catch {
    // error-ignored: a project whose runner cannot be read gets the file names without a command
  }
  const runFiles = require('./lib/fixRound.js').roundRunFiles({ runFiles: CONFIG.tests?.runFiles, rootFiles, packageText });
  return testFilesLine({ files, runFiles, testPaths: CONFIG.testWeakening?.testPaths ?? [] });
}

/** `ravenseat wiring <task> [<items>] --apply [--dry-run]`. */
function apply(id, itemIds) {
  const branch = trackBranchHere();
  if (branch) die(`WIRE lines are applied on ${BASE}, never from a track worktree (branch ${branch}); run it from the main tree.`);
  const o = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const open = WI.openItems(o);
  const items = itemIds.length
    ? itemIds.map((w) => {
        const x = itemOf(o, w) ?? die(`${id} has no wiring item ${w}.`);
        return x.status === 'open' ? x : die(`${id} ${x.id} is already ${x.status}.`);
      })
    : open.filter((x) => x.file);
  if (!items.length) die(`${id} has no open wiring item with a target file to apply.`);
  const head = git(['symbolic-ref', '--short', '-q', 'HEAD']);
  if (head !== BASE)
    die(`WIRE lines are applied on ${BASE} after the merge; ${GIT_ROOT} is on ${head ?? 'a detached HEAD'}. Switch it to ${BASE} first.`);
  const found = trackReport(o, [scratchpadFor(o.scratchpad ?? null), o.scratchpad ?? null]);
  const reportPath = found.report?.path && fs.existsSync(found.report.path) ? found.report.path : null;
  if (!reportPath) die(`No track-result.md found for ${id} (the WIRE lines' full text is read from it). Apply by hand and close with --commit.`);
  for (const file of new Set(items.map((x) => x.file).filter(Boolean))) {
    if (!git(['ls-files', '--', file])) die(`${file} is not a tracked file on ${BASE}; apply ${id}'s wiring by hand.`);
    const dirty = git(['status', '--porcelain', '--', file]);
    if (dirty == null || dirty) die(`${file} has uncommitted changes; commit or set them aside first, so the wiring commit holds only the wiring.`);
  }
  const plan = WA.planApply({
    items,
    reportText: fs.readFileSync(reportPath, 'utf8'),
    readFile: (file) => {
      const p = path.join(GIT_ROOT, file);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    },
  });
  if (plan.failures.length) {
    for (const f of plan.failures) console.log(`Not applied: ${f.id}: ${f.error}.`);
    die(`Nothing written: ${plan.failures.length} of ${items.length} item(s) cannot be applied as exact text. Fix the file or apply by hand and close with --commit.`);
  }
  const files = [...plan.files.keys()];
  // The track's text goes into the repo as it is (a redacted line would be wrong code), so a line that looks like a
  // secret refuses the apply instead (lib/sinkRegister.js: the same patterns as lib/askBundle.js redact).
  const { redact } = require('./lib/askBundle.js');
  const secret = WA.secretFiles(plan, (text) => redact(text).count);
  if (secret.length) die(`Nothing written: the WIRE text for ${secret.join(', ')} looks like it holds a secret. Read the report and apply by hand.`);
  if (a.includes('--dry-run')) {
    console.log(`DRY RUN: would apply ${plan.applied.join(', ')} on ${BASE} in ${files.join(', ')} and commit with the orchestrator trailer.`);
    return;
  }
  const message = require('./lib/commitSign.js').withTrailers(WA.commitMessage(id, plan.applied), CONFIG);
  const applied = items.filter((x) => plan.applied.includes(x.id));
  let failed = 'lint is not clean';
  const check = () => {
    const lint = lintProblem({ items: applied, files });
    // Without FIX_LINE eslint found nothing: it timed out or could not run.
    if (lint && !lint.endsWith(FIX_LINE)) failed = 'the lint check did not finish';
    if (lint) return lint;
    failed = 'the precheck is not green';
    return precheckProblem({ items: applied, files });
  };
  const r = writeOrRestore(plan.files, {
    write: (file, text) => fs.writeFileSync(path.join(GIT_ROOT, file), text),
    check,
    commit: () => gitOrThrow(['commit', '-q', '-m', message, '--', ...files]),
  });
  if (r) {
    const back = r.notRestored.length ? `put these back by hand: ${r.notRestored.join(', ')}` : 'the files are back as they were';
    if (r.lint) die(`Nothing committed: ${failed} with the wiring in; ${back}.\n${r.error.message}`);
    die(`The wiring commit failed; ${back}.\n${String(r.error?.stderr ?? r.error?.message ?? r.error).trim()}`);
  }
  const sha = gitOrThrow(['rev-parse', 'HEAD']);
  console.log(`Applied ${plan.applied.join(', ')} on ${BASE} in ${sha.slice(0, 12)} (${files.join(', ')}).`);
  closeMany(id, plan.applied, { sha, last: projectTestLine(files) });
}

/** `ravenseat wiring` (the usage is at the top of queue.mjs). */
export function cmdWiring() {
  const [id, ...rest] = positional(1, [...CLOSE_FLAGS, '--by']);
  if (!id) die(USE);
  const itemIds = idsOf(rest);
  const closing = CLOSE_FLAGS.some((f) => a.includes(f));
  if (a.includes('--apply')) {
    if (closing) die(USE);
    apply(id, itemIds);
  } else if (!itemIds.length) {
    if (closing) die(USE);
    list(id);
  } else close(id, itemIds);
}
