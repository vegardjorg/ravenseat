// =============================================================
// scripts/test-run-reporter.mjs: a vitest reporter that only counts (TC-1, 2026-11-19). It prints nothing; the default
// reporter still does all the output, so a run looks and behaves as before.
//
// At the end of a run it has the test count, the failed count and the run time, and then:
//   - RAVENSEAT_TEST_RUN_OUT set (test:changed's own vitest call): writes { tests, failed, modules } as JSON to that file,
//     and test:changed logs the one row of the run (scripts/test-runs.mjs). So a test:changed run is never two rows.
//   - otherwise a plain `npm test` / `npx vitest run`: one row via 'vitest' in the test run log; mode full without file
//     filters on the command line, some with them. Watch mode and CI (env CI) log nothing.
// The main suite of a full run (scripts/test-phases.mjs) also gives it options (SUITE-OVERLOAD-1): then it keeps the run's
// open row up to date and stops the run on an overloaded machine. That stop is the only thing it ever changes in a run.
// In test:guards (RAVENSEAT_TEST_SAY_FILES=1, GUARDS-STALL-1) it prints one line when a test file starts and when it is done.
// Every step is in a try/catch: the log is a convenience and never fails or changes a run.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { overloadWatch } from './test-load.mjs';
import { appendRun, openRun } from './test-runs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The file filters on vitest's command line: the arguments after `run` that are not flags (or a flag's value). */
export function fileFilters(argv) {
  const i = argv.findIndex((a) => a === 'run');
  const args = i >= 0 ? argv.slice(i + 1) : [];
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.startsWith('-')) {
      // `--flag value`: skip the value too (a value never starts with a dash; `--flag=value` holds its own)
      if (!a.includes('=') && args[k + 1] && !args[k + 1].startsWith('-') && !/\.(test|spec)\./.test(args[k + 1])) k++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** Counts the tests of a vitest 3 run: every test case, and the ones in state failed. */
export function countTests(testModules) {
  let tests = 0;
  let failed = 0;
  for (const m of testModules ?? []) {
    for (const t of m.children?.allTests?.() ?? []) {
      tests++;
      if (t.result?.()?.state === 'failed') failed++;
    }
  }
  return { tests, failed, modules: (testModules ?? []).length };
}

/**
 * GUARDS-STALL-1: the lines that say where test:guards is, one form for the vitest step (the reporter below) and the node
 * --test step (scripts/test-phases.mjs guardFileLines): a file started, it is done, it has a red test. Never the words the
 * gate's error excerpt looks for (failed, Error, RED: lib/orchestratorHelp.js firstErrorLine). Pure.
 */
const FILE_WORDS = { started: 'file started', done: 'file done', red: 'red test in' };
export const fileLine = (what, file) => `test:guards: ${FILE_WORDS[what]}: ${file}`;
/** Such a line as it is printed. The red one starts on a line of its own: text without a newline before it must never hide it. */
export const fileText = (what, file) => `${what === 'red' ? '\n' : ''}${fileLine(what, file)}\n`;
/** The { what, file } of such a line, or null. Pure. */
export function fileLineOf(line) {
  const m = /^test:guards: (file started|file done|red test in): (.+)$/.exec(line);
  return m && { what: Object.keys(FILE_WORDS).find((k) => FILE_WORDS[k] === m[1]), file: m[2] };
}

/** How often a full run's open row gets its time and files done. */
const OPEN_ROW_MS = 5_000;
/** How often test:guards looks for an unhandled error: vitest gives a reporter those only at the end, which a hang never reaches. */
const UNHANDLED_MS = 1_000;

export default class TestRunReporter {
  /**
   * Without options (vitest.config.mjs) it only counts. scripts/test-phases.mjs gives the main suite of a full run:
   * `openRow` (the fields of its open row, scripts/test-runs.mjs openRun), `watchOverload` (stop the run on an overloaded
   * machine, scripts/test-load.mjs overloadWatch) and `onOverload(state)` (called once). `log`, `now` and `timers`: tests.
   * `sayFiles(text)` prints each test file's start, end and first red test (fileText): on for test:guards
   * (RAVENSEAT_TEST_SAY_FILES=1).
   */
  constructor({ openRow = null, watchOverload = false, onOverload = () => {}, log = { root: ROOT }, now = Date.now, timers = { setInterval, clearInterval }, sayFiles = process.env.RAVENSEAT_TEST_SAY_FILES === '1' ? (text) => process.stdout.write(text) : null } = {}) {
    this.sayFiles = sayFiles;
    this.redFiles = new Set();
    this.unhandledTimer = null;
    this.now = now;
    this.timers = timers;
    this.t0 = now();
    this.watch = false;
    this.vitest = null;
    this.openRow = openRow;
    this.log = log;
    this.open = null;
    this.timer = null;
    this.total = null;
    this.done = 0;
    this.overload = watchOverload ? overloadWatch() : null;
    this.onOverload = onOverload;
  }

  onInit(vitest) {
    try {
      this.vitest = vitest;
      this.t0 = this.now();
      this.watch = Boolean(vitest?.config?.watch);
    } catch {
      // error-ignored: counting only
    }
  }

  onTestRunStart(specifications) {
    this.total = (specifications ?? []).length;
    if (this.sayFiles) {
      this.unhandledTimer = this.timers.setInterval(() => this.sayUnhandled(), UNHANDLED_MS);
      this.unhandledTimer?.unref?.();
    }
    if (!this.openRow) return;
    this.open = openRun({ ...this.openRow, run_s: 0, files_done: 0, files_total: this.total }, this.log);
    this.timer = this.timers.setInterval(() => this.open?.update({ run_s: this.runSec(), files_done: this.done }), OPEN_ROW_MS);
    this.timer?.unref?.();
  }

  runSec() {
    return Math.round((this.now() - this.t0) / 100) / 10;
  }

  /** A file that ends after the stop was left out by it, so it is not done. Its own errors: a file hook's, or its import's. */
  onTestModuleEnd(module) {
    if (!this.overload?.state()) this.done++;
    this.ownErrors(module, module);
    this.sayFiles?.(fileText('done', this.fileOf(module)));
  }

  /** A suite's own errors are its hooks' (beforeAll, afterAll); a test that failed in it has its own result. */
  onTestSuiteResult(suite) {
    this.ownErrors(suite, suite?.module);
  }

  onTestCaseResult(t) {
    try {
      const r = t?.result?.();
      if (r?.state === 'failed') this.failed(t.module, r.errors);
    } catch {
      // error-ignored: no stop, the run goes on as before
    }
  }

  ownErrors(task, module) {
    try {
      const errors = task?.errors?.() ?? [];
      if (errors.length) this.failed(module, errors);
    } catch {
      // error-ignored: as above
    }
  }

  fileOf(module) {
    return path.relative(this.vitest?.config?.root ?? ROOT, String(module?.moduleId ?? 'unknown')).replace(/\\/g, '/');
  }

  /** Once per file. */
  sayRed(file) {
    if (!this.sayFiles || this.redFiles.has(file)) return;
    this.redFiles.add(file);
    this.sayFiles(fileText('red', file));
  }

  /** An unhandled error makes the run red too (vitest names the file it came from, when it knows it). */
  sayUnhandled() {
    try {
      for (const e of this.vitest?.state?.getUnhandledErrors?.() ?? []) this.sayRed(e?.VITEST_TEST_PATH ? this.fileOf({ moduleId: e.VITEST_TEST_PATH }) : 'no file known (unhandled)');
    } catch {
      // error-ignored: the run's own exit code still says it
    }
  }

  /** One failure into the overload watch; the one that makes it an overload stops the run. */
  failed(module, errors) {
    const file = this.fileOf(module);
    this.sayRed(file);
    if (!this.overload) return;
    if (!this.overload.failed(file, errors)) return;
    this.stop();
    this.onOverload(this.overload.state());
  }

  /**
   * A worker takes the file, before its imports are loaded. vitest cancels one project group at a time and starts the
   * next one's files anyway, so each of those is stopped too.
   */
  onTestModuleQueued(module) {
    this.sayFiles?.(fileText('started', this.fileOf(module)));
    if (this.overload?.state()) this.stop();
  }

  /** Never awaited: vitest ends the running tests first, and it waits for this reporter. */
  stop() {
    Promise.resolve(this.vitest?.cancelCurrentRun?.('test-failure')).catch(() => {}); // error-ignored: the run then goes on, red as before
  }

  /** The fields a full run's own row and verdict line get: files_done, files_total, and overloaded when it stopped itself. */
  progress() {
    return { files_done: this.done, files_total: this.total ?? undefined, overloaded: this.overload?.state() ?? undefined };
  }

  /** The run ended by itself: its open row goes, and the phase's own row follows (scripts/test-phases.mjs). */
  finish() {
    if (this.timer) this.timers.clearInterval(this.timer);
    this.timer = null;
    this.open?.close();
    this.open = null;
  }

  onTestRunEnd(testModules, unhandledErrors) {
    if (this.unhandledTimer) this.timers.clearInterval(this.unhandledTimer);
    this.unhandledTimer = null;
    if (this.sayFiles) this.sayUnhandled();
    try {
      const counts = countTests(testModules);
      const out = process.env.RAVENSEAT_TEST_RUN_OUT;
      if (out) {
        fs.writeFileSync(out, JSON.stringify(counts));
        return;
      }
      if (this.watch || process.env.CI) return;
      const filters = fileFilters(process.argv);
      const errors = (unhandledErrors ?? []).length;
      appendRun(
        {
          time: new Date().toISOString(),
          via: 'vitest',
          mode: filters.length ? 'some' : 'full',
          picked: counts.modules,
          run_s: Math.round((Date.now() - this.t0) / 100) / 10,
          exit: counts.failed || errors ? 1 : 0,
          tests: counts.tests,
          failed: counts.failed,
        },
        { root: ROOT },
      );
    } catch {
      // error-ignored: the log must never fail a run
    }
  }
}
