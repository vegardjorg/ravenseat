// =============================================================
// testRegression.js: the regression check of changed test files at receive (RG-1).
//
// Why: a track that owns an existing test file can change an expected value or drop one assertion, and the gates stay
// green. lib/testWeakening.js flags only whole files on purpose (a single removed assertion is ordinary tidying), so such
// a change reached review alone. Hashing test files or asking for a "why" log would repeat git, and a track that cheats
// writes a good reason anyway. The proven practice is regression testing: the OLD test is the specification the base
// agreed on, so run it against the NEW code.
//
// How (cli/merge/receiveChecks.mjs regressionCheck, at receive, beside red on base):
//   1. The test files the branch MODIFIED (git status M: not added, not deleted; a rename counts as delete plus add, so
//      --no-renames keeps it out). Only files whose name says they are runnable tests (*.test.*, *.spec.*, test_*.py,
//      *_test.*), at most MAX_FILES; the rest are listed as not run.
//   2. A temporary copy of the delivered tip (lib/gateClean.js make, a detached worktree under <dataFolder>/clean-gate,
//      with the shared folders linked), never the track's worktree, never committed. Each picked file gets its merge-base
//      text there and runs on its own with the project's test command (tests.runFiles, else gates.redOnBase), all of
//      them, the copy included, inside the check's own total limit (LIMIT_SEC, RECEIVE-REGRESS-FAST-1). A file the
//      project has measured as slower than the limit is not started. The copy is removed in every case.
//   3. Old file green: the change to it was tidying, one INFO line. Old file red: what the test expects changed. The
//      WARNING names the failing tests and their first assertion line; a "Regression" section goes in 00-package.md, a
//      finding log row is written (caught_by test-weakening, excerpt "regression: ..."), and a file with no "Test changes"
//      line in track-result.md adds reviewer-tests to the review. An old file that did not run (it imports a removed
//      helper, a renamed module, it is too slow, the limit ran out) is a "not run: <reason>" line: information, never a
//      red and never a green. The "Regression" section names it too and asks for its Test changes line.
//      An old file whose only failures are test time limits (a machine under load) says nothing about what the test
//      expects either: it runs once more, after the others and inside the same limit; a second time-out is "not run".
// One fixed behaviour (scope freeze 14.12): always on, a warning only, never a stop, no setting.
//
// The parsing and the texts are pure; check() does the I/O through what the caller hands it (git, run, copies), so the
// test runs it on a fixture repo with no process started. Tested in lib/__tests__/testRegression.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TW = require('./testWeakening.js');

/** At most this many old files run per delivery; the rest are named as not run. */
const MAX_FILES = 10;
/**
 * The check's own total limit in seconds, for the copy and all the runs together (RECEIVE-REGRESS-FAST-1). It was the
 * gate budget (900 s by default, 3600 s here), so receive stood for minutes on one slow file before the reviewers came.
 */
const LIMIT_SEC = 60;
/** How long the read of the measured file times may take. */
const TIMES_TIMEOUT_MS = 10_000;
/** How much of the limit the warm-up read of the copy may take (warmCopy). */
const WARM_MAX_MS = 15_000;
/** The output lines kept per run, for the failing names and the first assertion line. Never stored. */
const TAIL_LINES = 120;
/** A file name a test runner runs (helpers and fixtures under a tests folder are test files, but not runnable). */
const RUNNABLE = /(?:[._-](?:test|spec)\.[^/]+|^test_[^/]+\.py|_test\.[^/.]+)$/i;
/** Characters a shell could read as code or a variable inside double quotes: such a path never runs (as redOnBase.js). */
const UNSAFE = /["$`%!\r\n\\]/;
/** Output that says the old file could not load against the new code: information, not a red. */
const LOAD_ERRORS = [
  /Failed to load url/i,
  /Failed to resolve import/i,
  /Cannot find module/i,
  /ERR_MODULE_NOT_FOUND/,
  /does not provide an export named/i,
  /No test suite found/i,
  /No test files found/i,
  /ModuleNotFoundError/,
  /ImportError/,
];
/** A failure that is the runner's own time limit: vitest, jest and node:test. Only as the start of the error line. */
const TEST_TIMEOUT = /^(?:Error: )?(?:Test|Hook) timed out in \d+ms\b|^thrown: "Exceeded timeout of \d+ ms\b|^(?:error: )?'?test timed out after \d+ms\b/;
/** The number of failed tests in a runner's own summary: vitest ("Tests  1 failed", "Failed Tests 1"), jest, node:test. */
const FAILED_COUNT = [/^Tests:?\s+(\d+) failed\b/, /^⎯+\s*Failed Tests (\d+)\s*⎯+$/, /^(?:ℹ|#) fail (\d+)$/];
/** Output that says the command itself could not start. */
const NO_START = [/is not recognized as an internal or external command/i, /command not found/i];

// KS-S35 (example-RV33 L2): the shared stripAnsi (lib/outputTrim.js) also drops OSC and other escape sequences, not only
// colour codes. clip and norm stay here: contextGuard.js's clip keeps line breaks and its one-line shortLine is not
// exported, and queueHelpers.js's norm is private (and strips "./"); neither matches what this module needs.
const { LABEL, stripAnsi } = require('./outputTrim.js');
/** vitest's FAIL line of one test, `FAIL  file > suite > test`, with or without a project label before the file (LABEL). */
const FAIL_TEST = new RegExp(String.raw`^FAIL\s+${LABEL}\S+\s+>\s+(.+)$`);
/** Control characters (C0 but tab, DEL, C1) and the bidi overrides: output of track-controlled code never carries them on. */
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
/** One line of at most `n` characters, control characters folded to a space (KS-S35, example-RV33 security L2). */
const clip = (s, n = 200) => {
  const t = String(s ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/');
/**
 * A failing test's text inside 00-package.md: an inline code span, so markdown (links, images, headings, HTML) written by
 * track-controlled output shows as text, never as markup (KS-S35, example-RV33 security L2). Backticks become '.
 */
const codeSpan = (s) => `\`${String(s ?? '').replace(/`/g, "'")}\``;

/**
 * The modified test files from `git diff --name-status --no-renames <mergeBase>..<tip>`: `files` to run (status M, a
 * runnable test name, a path the shell cannot misread), `unsafe` (never run). Added and deleted files are never here.
 */
function pickModified(nameStatus, extraTestPaths = []) {
  const files = [];
  const unsafe = [];
  for (const line of String(nameStatus ?? '').split(/\r?\n/)) {
    const [st, ...rest] = line.split('\t');
    const p = norm(rest.join('\t'));
    const status = (st ?? '').trim().charAt(0);
    if (!p || status !== 'M') continue;
    if (!TW.isTestFile(p, extraTestPaths) || !RUNNABLE.test(p.split('/').pop())) continue;
    (UNSAFE.test(p) ? unsafe : files).push(p);
  }
  return { files, unsafe };
}

/** The project's test command for named files: tests.runFiles, else gates.redOnBase's command, else null. Pure. */
function commandOf(config) {
  const own = config?.tests?.runFiles;
  if (typeof own === 'string' && own.trim()) return own.trim();
  const rb = require('./redOnBase.js').setup(config?.gates ?? {});
  return rb?.command ?? null;
}

/** The check's total limit in seconds: LIMIT_SEC, or the gate budget (baseGate.timeoutSec) when that is shorter. Pure. */
function budgetSecOf(config) {
  const n = Number(config?.baseGate?.timeoutSec);
  return Number.isFinite(n) && n > 0 ? Math.min(n, LIMIT_SEC) : LIMIT_SEC;
}

// The project's own scripts read the per-file times (scripts/e2e-growth.mjs latestTimes: the newest measured time, else
// the slow list's median), so the E2E-GROWTH line and this check never disagree on a file. They are ES modules and this
// path is synchronous (Node 20 has no require of one), so a short child process imports them.
const TIMES_SCRIPT = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "import { pathToFileURL } from 'node:url';",
  'const [root, ...files] = process.argv.slice(1);',
  "const load = (f) => import(pathToFileURL(path.join(root, 'scripts', f)).href);",
  "const [growth, runs] = [await load('e2e-growth.mjs'), await load('test-runs.mjs')];",
  'let slow = null;',
  "try { slow = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'slow-e2e.json'), 'utf8')); } catch { slow = null; }",
  'const times = growth.latestTimes(runs.readRuns(runs.fileTimesPath(root)), slow);',
  'console.log(JSON.stringify(files.map((f) => [f, times.get(f) ?? null])));',
].join('\n');

/**
 * The measured seconds of `files`, from the main tree `root` (never the track's worktree). A project without the scripts
 * has none, and a failed read gives none with the reason: the total limit then decides alone. Never throws.
 * @returns {{ times: Map<string, number>, error: string|null }}
 */
function measuredTimes({ root, files, spawn = spawnSync, exists = fs.existsSync }) {
  const none = (error) => ({ times: new Map(), error });
  try {
    if (!root || !files?.length) return none(null);
    if (!['e2e-growth.mjs', 'test-runs.mjs'].every((f) => exists(path.join(root, 'scripts', f)))) return none(null);
    const r = spawn(process.execPath, ['--input-type=module', '-e', TIMES_SCRIPT, root, ...files], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: TIMES_TIMEOUT_MS,
    });
    if (r.error) return none(clip(r.error.message ?? r.error));
    if (r.status !== 0) return none(clip(String(r.stderr ?? '').split(/\r?\n/).find((l) => /Error/.test(l)) ?? `exit ${r.status}`));
    return { times: new Map(JSON.parse(r.stdout).filter(([, s]) => Number.isFinite(s))), error: null };
  } catch (e) {
    return none(clip(e?.message ?? e));
  }
}

// The first read of each file in a new copy is slow on some machines (measured on Windows: 37 s for 774 test files read
// one by one, 0.4 s the second time), and a test runner that reads every test file at start pays that before its first
// test, so the first old file ran out of the limit. Four at a time (Node's own file threads) took 5 s; more was no faster.
const WARM_SCRIPT = [
  "const fs = require('node:fs');",
  "const files = JSON.parse(fs.readFileSync(0, 'utf8'));",
  'let i = 0;',
  'const next = async () => { while (i < files.length) await fs.promises.readFile(files[i++]).catch(() => null); };',
  'for (let n = 0; n < 4; n += 1) next();',
].join('\n');

/**
 * Reads the copy's tracked test files once, in parallel, so the first run does not wait on them. Never a symlink (git
 * mode 120000): it may point anywhere. Never throws; a failure only means a slow first run.
 * @returns {{ error: string|null }}
 */
function warmCopy({ folder, timeoutMs, git = gitDefault, spawn = spawnSync }) {
  try {
    const r = git(['ls-files', '-s', '-z'], folder);
    if (r?.status !== 0) return { error: 'the test files could not be listed' };
    const files = r.stdout
      .split('\0')
      .map((l) => /^100\d{3} \S+ \d\t(.+)$/s.exec(l)?.[1])
      .filter((p) => p && RUNNABLE.test(p.split('/').pop()));
    if (!files.length) return { error: null };
    const c = spawn(process.execPath, ['-e', WARM_SCRIPT], { cwd: folder, input: JSON.stringify(files), encoding: 'utf8', windowsHide: true, timeout: timeoutMs });
    if (c.error) return { error: clip(c.error.message ?? c.error) };
    return { error: c.status === 0 ? null : `exit ${c.status}` };
  } catch (e) {
    return { error: clip(e?.message ?? e) };
  }
}

/**
 * The failing tests in a runner's output: [{ name, assertion }]. Reads vitest ("FAIL  file > suite > test" then the error
 * line; "× name" then "→ message"), jest ("● suite › test") and node:test ("not ok 1 - name", "✖ name"). At most `max`.
 */
function failuresOf(output, max = 5) {
  const lines = stripAnsi(output).split(/\r?\n/);
  const out = [];
  const seen = new Set();
  const nextAssertion = (i) => {
    // vitest prints tests with the same error as one block: FAIL a, FAIL b, then the one error they share.
    let from = i + 1;
    if (/^FAIL\s/.test(lines[i].trim())) while (/^FAIL\s/.test(lines[from]?.trim() ?? '')) from += 1;
    for (let j = from; j < Math.min(lines.length, from + 11); j += 1) {
      const t = lines[j].trim();
      if (!t || /^[⎯-]+$/.test(t)) continue;
      if (/^(?:FAIL|●|×|✖|not ok)\b/.test(t)) return null;
      if (/^→\s*/.test(t)) return clip(t.replace(/^→\s*/, ''));
      if (TEST_TIMEOUT.test(t) || /(?:Error|expect|Expected|Received|assert)/i.test(t)) return clip(t);
    }
    return null;
  };
  const add = (name, i) => {
    const n = clip(name, 160);
    if (!n || seen.has(n) || out.length >= max) return;
    seen.add(n);
    out.push({ name: n, assertion: nextAssertion(i) });
  };
  lines.forEach((raw, i) => {
    const t = raw.trim();
    let m = FAIL_TEST.exec(t);
    if (m) return add(m[1].replace(/\s+>\s+/g, ' > '), i);
    m = /^[×✖✕]\s+(.+?)(?:\s+\(?\d+(?:\.\d+)?\s*ms\)?)?$/.exec(t);
    if (m) return add(m[1], i);
    m = /^●\s+(.+)$/.exec(t);
    if (m && !/Console$/.test(m[1])) return add(m[1].replace(/\s+›\s+/g, ' > '), i);
    m = /^not ok \d+ - (.+)$/.exec(t);
    if (m) return add(m[1], i);
    return undefined;
  });
  // Merge the vitest "× name" and "FAIL file > name" forms of the same test: keep the one with an assertion.
  return out.filter((f) => f.assertion || !out.some((g) => g !== f && g.assertion && g.name.endsWith(f.name)));
}

const isTimeout = (f) => TEST_TIMEOUT.test(f?.assertion ?? '');

/**
 * Is every failure in a red run a test time limit? How many there are, or 0. Only when nothing can hide behind them: each
 * named failure is a time-out, the runner's own count is not higher than the names read (or the output is whole, not a
 * cut tail), and there is no unhandled error. In doubt 0, so the run stays red. Pure.
 */
function onlyTimeouts(output) {
  const all = failuresOf(output, Infinity);
  if (!all.length || !all.every(isTimeout)) return 0;
  // "× name" and "FAIL file > suite > name" are one test.
  const names = all.filter((f) => !all.some((g) => g !== f && g.name.endsWith(` > ${f.name}`))).length;
  const lines = stripAnsi(output).split(/\r?\n/).map((l) => l.trim());
  const counts = lines.flatMap((l) => FAILED_COUNT.map((re) => Number(re.exec(l)?.[1])).filter((n) => n > 0));
  if (counts.length ? Math.max(...counts) > names : lines.length >= TAIL_LINES) return 0;
  return require('./outputTrim.js').kindOf(output).unhandled ? 0 : names;
}

/**
 * One run's result. `r` is { status, timedOut, error, output }. Returns { result: 'green'|'red'|'not-run', reason,
 * failures[, timeouts] }. A load error, a command that cannot start, the limit running out or a run whose only failures
 * are test time limits (`timeouts`: how many) is not-run (information, never red and never green).
 */
function classify(r, limitSec = LIMIT_SEC) {
  const output = stripAnsi(r?.output ?? '');
  if (r?.timedOut) return { result: 'not-run', reason: `stopped at the regression check's total limit of ${limitSec} s`, failures: [] };
  if (r?.error && typeof r?.status !== 'number') return { result: 'not-run', reason: `the test command could not start (${clip(r.error.message ?? r.error, 120)})`, failures: [] };
  if (r?.status === 0) return { result: 'green', reason: null, failures: [] };
  const failures = failuresOf(output);
  const firstHit = (list) => {
    for (const line of output.split(/\r?\n/)) if (list.some((re) => re.test(line))) return clip(line, 160);
    return null;
  };
  if (r?.status === 127 || r?.status === 9009 || firstHit(NO_START)) return { result: 'not-run', reason: 'the test command could not start', failures: [] };
  const load = firstHit(LOAD_ERRORS);
  // A load error with no named failing test: the old file cannot run against the new code (a removed helper, a renamed
  // module). With named failures it ran, so the load line was only part of a test's own output.
  if (load && !failures.some((f) => f.assertion && !LOAD_ERRORS.some((re) => re.test(f.assertion)))) return { result: 'not-run', reason: `the old file cannot load: ${load}`, failures: [] };
  if (!failures.length) {
    const any = output.split(/\r?\n/).map((l) => l.trim()).find((l) => /(?:AssertionError|Error:)/.test(l));
    return { result: 'red', reason: null, failures: [{ name: null, assertion: any ? clip(any) : `exit ${r?.status ?? '?'}` }] };
  }
  const timeouts = onlyTimeouts(output);
  if (timeouts) return { result: 'not-run', reason: `only timed out (${timeouts} test${timeouts === 1 ? '' : 's'})`, failures: [], timeouts };
  // Beside a real failure a time-out is no changed expectation: name the real ones.
  const real = failuresOf(output, Infinity).filter((f) => !isTimeout(f)).slice(0, 5);
  return { result: 'red', reason: null, failures: real.length ? real : failures };
}

/**
 * Does the report explain the change to `file`? A line "Test changes: <file> ..." (also as a list item, or "Test change"),
 * or a list item naming the file under a "Test changes" heading. The file by its path or its name.
 */
function explained(file, reportText) {
  const name = norm(file).split('/').pop();
  const names = (l) => l.includes(norm(file)) || l.includes(name);
  let inSection = false;
  for (const raw of String(reportText ?? '').split(/\r?\n/)) {
    const l = raw.replace(/\\/g, '/');
    const head = /^\s*#{1,6}\s+(.*)$/.exec(l);
    if (head) {
      inSection = /^test changes?\b/i.test(head[1].trim());
      continue;
    }
    if (/^\s*(?:[-*]\s+)?\**test changes?\**\s*[:|]/i.test(l) && names(l)) return true;
    if (inSection && /^\s*(?:[-*]|\d+\.)\s+/.test(l) && names(l)) return true;
  }
  return false;
}

/**
 * The check. Never throws; the copy is removed in every case.
 * @param {{ root: string, base: string, mergeBase: string, tip: string, files: string[], command: string|null,
 *   budgetSec?: number, measured?: Map<string, number>|null, maxFiles?: number, links?: string[], linkFrom?: string[], report?: string|null,
 *   git?: (args: string[], cwd: string) => {status:number, stdout:string, stderr?:string},
 *   run?: (command: string, o: {cwd: string, timeoutMs: number}) => {status:number|null, timedOut?:boolean, error?:any, output?:string},
 *   warm?: (o: {folder: string, timeoutMs: number}) => {error: string|null}, copies?: object, now?: () => number, at?: string }} o
 *   root: the repo to copy; base: the copies' folder (<dataFolder>/clean-gate); copies: lib/gateClean.js; budgetSec: the
 *   total limit, copy included; measured: each file's known seconds (measuredTimes). A file over the limit is not
 *   started, and the quickest known files run first, so the limit cuts as few as it can. warm: the warm-up read of the
 *   new copy before the first run (warmCopy), inside the limit; none when left out.
 * @returns {{ at, tip, command, files: object[], skipped: object[], error: string|null, removed: true|string|null }}
 */
function check(o) {
  const { root, base, mergeBase, tip, command, report = null, links = [], linkFrom = [root], now = Date.now } = o;
  const git = o.git ?? gitDefault;
  const run = o.run ?? runDefault;
  const GC = o.copies ?? require('./gateClean.js');
  const maxFiles = Number.isInteger(o.maxFiles) && o.maxFiles > 0 ? o.maxFiles : MAX_FILES;
  const limitSec = Number(o.budgetSec) > 0 ? Number(o.budgetSec) : LIMIT_SEC;
  const secOf = (p) => o.measured?.get(p) ?? null;
  const shownSec = (s) => `${Math.round(s * 10) / 10} s`;
  const all = (o.files ?? []).map(norm).filter(Boolean);
  const rec = { at: o.at ?? new Date().toISOString(), tip, command, files: [], skipped: [], error: null, removed: null };
  if (!all.length) return rec;
  const t0 = now();
  const entryOf = (p, reason) => ({ path: p, result: 'not-run', reason, failures: [], explained: explained(p, report) });
  const slow = all.filter((p) => secOf(p) > limitSec);
  // A file with no measured time may be slow, so it runs after the known ones (a stable sort keeps the rest in order).
  const fits = all.filter((p) => !slow.includes(p)).sort((x, y) => (secOf(x) ?? limitSec) - (secOf(y) ?? limitSec));
  const picked = fits.slice(0, maxFiles);
  rec.files = slow.map((p) => entryOf(p, `not started: measured at ${shownSec(secOf(p))}, over the regression check's limit of ${limitSec} s`));
  rec.skipped = fits.slice(maxFiles).map((p) => ({ path: p, reason: `over the cap of ${maxFiles} files`, explained: explained(p, report) }));
  const notRun = (reason) => {
    rec.files.push(...picked.map((p) => entryOf(p, reason)));
    return rec;
  };
  if (!command) return notRun('no test command for named files (tests.runFiles)');
  if (!mergeBase || !tip) return notRun('no merge base or tip to compare');
  if (!picked.length) return rec; // nothing to run: no copy either
  // The copy is inside the limit too: a git step that hangs is ended at it, never at the gate copy's 10 minutes.
  const made = GC.make({ base, cwd: root, sha: tip, timeoutMs: limitSec * 1000 });
  try {
    if (!made.ok) return notRun(`the temporary copy could not be made: ${made.error}`);
    if (links.length) {
      const l = GC.linkShared({ base, name: made.name, folder: made.folder, links, from: linkFrom });
      if (!l.ok) return notRun(`the temporary copy's shared folders could not be linked: ${l.error}`);
    }
    if (o.warm) {
      const spare = limitSec * 1000 - (now() - t0);
      if (spare > 0) rec.warmError = o.warm({ folder: made.folder, timeoutMs: Math.min(spare, WARM_MAX_MS) })?.error ?? null;
    }
    const runOld = (p, timeoutMs) => {
      try {
        return classify(run(require('./redOnBase.js').commandFor(command, [p]), { cwd: made.folder, timeoutMs }), limitSec);
      } catch (e) {
        return classify({ status: null, error: e }, limitSec);
      }
    };
    const again = [];
    for (const p of picked) {
      const entry = entryOf(p, null);
      rec.files.push(entry);
      const old = git(['show', `${mergeBase}:${p}`], root);
      if (!old || old.status !== 0) {
        entry.reason = 'the base version could not be read';
        continue;
      }
      const left = limitSec * 1000 - (now() - t0);
      if (left <= 0) {
        entry.reason = `not started: the regression check's total limit of ${limitSec} s was used up`;
        continue;
      }
      // Known not to fit in what is left: starting it would only use up the seconds an unmeasured file after it could have.
      if (secOf(p) * 1000 > left) {
        entry.reason = `not started: measured at ${shownSec(secOf(p))}, and ${shownSec(left / 1000)} of the regression check's limit of ${limitSec} s was left`;
        continue;
      }
      const dest = path.join(made.folder, ...p.split('/'));
      // KS-S35 (example-RV33 security L1): a test file that is a symlink in the copy (git reports a changed link target
      // as M) would be written through the link to wherever the track points it. Never follow it: not run.
      if (isLink(dest)) {
        entry.reason = 'the file is a symlink in the delivered code';
        continue;
      }
      try {
        fs.writeFileSync(dest, old.stdout);
      } catch (e) {
        entry.reason = `the base version could not be written in the copy (${e?.code ?? e?.message ?? e})`;
        continue;
      }
      const c = runOld(p, left);
      Object.assign(entry, { result: c.result, reason: c.reason, failures: c.failures });
      if (c.timeouts) again.push(entry);
    }
    // FR-177: once more, after every file had its first run, so a slow one never takes another file's seconds.
    for (const entry of again) {
      const left = limitSec * 1000 - (now() - t0);
      if (left <= 0) {
        entry.reason += `, and the regression check's total limit of ${limitSec} s left no time to run it again`;
        continue;
      }
      const c = runOld(entry.path, left);
      if (c.result === 'not-run') entry.reason += `, and the second run did not finish either: ${c.reason}`;
      else Object.assign(entry, { result: c.result, reason: c.reason, failures: c.failures });
    }
    return rec;
  } catch (e) {
    rec.error = clip(e?.message ?? e);
    // Every file left is named as not run: a file missing from the record would read as nothing to look at.
    const why = `the check stopped (${rec.error})`;
    for (const f of rec.files) if (f.result === 'not-run' && !f.reason) f.reason = why;
    rec.files.push(...picked.filter((p) => !rec.files.some((f) => f.path === p)).map((p) => entryOf(p, why)));
    return rec;
  } finally {
    if (made.name) {
      const r = GC.removeCopy({ base, name: made.name, gitCwd: root });
      rec.removed = r.removed ? true : r.reason ?? 'not removed';
    }
  }
}

/** Is `p` a symlink (or a junction)? False when it does not exist. */
function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false; // error-ignored: no file there; writeFileSync then makes a plain one
  }
}

function gitDefault(args, cwd) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function runDefault(command, { cwd, timeoutMs }) {
  const r = require('./treeRun.js').runBounded(command, { cwd, timeoutMs });
  const text = `${r?.stdout ?? ''}\n${r?.stderr ?? ''}`.split(/\r?\n/);
  return { status: r?.status ?? null, timedOut: !!r?.timedOut, error: r?.error ?? null, output: text.slice(-TAIL_LINES).join('\n') };
}

const red = (rec) => (rec?.files ?? []).filter((f) => f.result === 'red');
const notRunOf = (rec) => [...(rec?.files ?? []).filter((f) => f.result === 'not-run'), ...(rec?.skipped ?? [])];
const fname = (f) => (f.name ? `${f.name}: ${f.assertion ?? 'failed'}` : f.assertion ?? 'failed');

/** Does the review need reviewer-tests (a red old file with no Test changes line)? Pure. */
function needsReviewer(rec) {
  return red(rec).some((f) => !f.explained);
}

/** The lines receive prints. Nothing when no existing test file was modified. Pure. */
function receiveLines(id, rec) {
  if (!rec || (!rec.files?.length && !rec.skipped?.length && !rec.error)) return [];
  const lines = [];
  const green = rec.files.filter((f) => f.result === 'green');
  if (green.length)
    lines.push(
      `INFO regression ${id}: the base version of ${green.map((f) => f.path).join(', ')} passes on the delivered code, so the change to ${green.length === 1 ? 'it' : 'them'} is tidying.`,
    );
  for (const f of red(rec))
    lines.push(
      `WARNING regression ${id}: the base version of ${f.path} fails on the delivered code, so what the test expects changed: ` +
        `${f.failures.slice(0, 3).map(fname).join('; ')}.` +
        (f.explained
          ? ' track-result.md has a Test changes line for it.'
          : ' track-result.md has no "Test changes: <file> | <why>" line for it, so reviewer-tests is added to the review.'),
    );
  const notRun = notRunOf(rec);
  if (notRun.length) lines.push(`INFO regression ${id}: not run: ${notRun.map((f) => `${f.path} (${f.reason})`).join('; ')}.`);
  if (rec.warmError) lines.push(`INFO regression ${id}: the warm-up read of the copy did not finish (${rec.warmError}); the first file may start slowly.`);
  if (rec.error) lines.push(`INFO regression ${id}: not run: the check stopped (${rec.error}).`);
  if (rec.removed != null && rec.removed !== true) lines.push(`WARN regression ${id}: the temporary copy was not removed (${rec.removed}); the doctor's sweep tries again.`);
  return lines;
}

/** The "Regression" section of 00-package.md (lines): the red old files and the ones not run, [] with neither. Pure. */
function packageSection(rec) {
  const list = red(rec);
  const notRun = notRunOf(rec);
  if (!list.length && !notRun.length) return [];
  const out = ['', '## Regression'];
  if (list.length)
    out.push(
      '',
      `The base version of ${list.length === 1 ? 'this test file' : 'these test files'} fails on the delivered code${rec.command ? ` (\`${rec.command}\`)` : ''}: the track changed what the test expects. Check that the new expectation is the intended behaviour, not a test bent to fit the code.`,
      '',
    );
  for (const f of list) {
    out.push(`- \`${f.path}\`${f.explained ? ' (the report has a Test changes line)' : ' (no Test changes line in the report)'}`);
    for (const x of f.failures.slice(0, 5)) out.push(`  - ${codeSpan(fname(x))}`);
  }
  if (notRun.length) {
    out.push('', 'Not run: the check says nothing about these changed test files, so a changed expectation in one is not shown here. Read what each diff changes in the expected values.', '');
    for (const f of notRun)
      out.push(
        `- ${codeSpan(f.path)}: ${codeSpan(f.reason)}. ` +
          (f.explained ? 'The report has a Test changes line: check it against the diff.' : `No Test changes line in the report: ask for it (${codeSpan(`Test changes: ${f.path} | <why>`)}).`),
      );
  }
  const green = (rec.files ?? []).filter((f) => f.result === 'green');
  if (green.length) out.push('', `Green on the delivered code (tidying): ${green.map((f) => `\`${f.path}\``).join(', ')}.`);
  return out;
}

/** The finding log row for the red old files (lib/findingLog.js input), or null. Only paths and counts, never output. */
function findingRow({ id, rec }) {
  const list = red(rec);
  if (!list.length) return null;
  const silent = list.filter((f) => !f.explained).length;
  return {
    caught_by: 'test-weakening',
    stage: 'track-gate',
    severity: 'M',
    class: 'other',
    excerpt: `regression: the base version of ${list.length} changed test file${list.length === 1 ? '' : 's'} fails on the delivered code${silent ? ` (${silent} with no Test changes line)` : ''}`,
    files: list.map((f) => f.path),
    task: id,
    rule_hints: { event: 'test-weakening' },
  };
}

module.exports = {
  MAX_FILES,
  LIMIT_SEC,
  TAIL_LINES,
  pickModified,
  commandOf,
  budgetSecOf,
  measuredTimes,
  warmCopy,
  failuresOf,
  classify,
  explained,
  check,
  needsReviewer,
  receiveLines,
  packageSection,
  findingRow,
};
