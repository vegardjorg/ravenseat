// =============================================================
// outputTrim.js: short test output for agents (OUT-TRIM-1). `ravenseat heavy` writes the whole output of its command to
// a log file and prints a short form instead: ANSI codes stripped, no passing-test lines, every FAIL block, a
// deduplicated error list and one summary line with the full log path. `--verbose` (before `--`) keeps today's output.
//
// Why: most agent tool calls are shell calls, and a raw test run stays in the context and is read again as cache on
// every later turn. A green run of 40 test files is 40 pass lines plus console noise; the agent needs one line.
//
// The rule is "never hide a failure: when unsure, keep the line". Only these are dropped:
//   - ANSI escape codes (colour, cursor), and a line overwritten by a carriage return keeps only its last state;
//   - a line that starts with a pass mark (vitest's check mark or its plain fallback) and nothing else;
//   - a console block (`stdout | file > test` or `stderr | ...` up to the next blank line) of a test that did not fail,
//     known only when the run named its failing tests, or ended with a green summary (neither: every block is kept);
//   - vitest's RUN header line, and the summary lines (Test Files, Tests, Errors, Start at, Duration), which are folded
//     into the one summary line at the end;
//   - a FAIL block longer than BLOCK_MAX lines loses its tail (the header and the first error lines stay), and a run of
//     blank lines becomes one; vitest's long separator rules shrink to three marks (their [i/n] or title stays).
// Everything else (lint errors, a crash, a stack, an unknown runner's output) is kept as it is.
//
// Pure apart from sink() (it writes the log file). Used by cli/heavy.mjs (wiring: track-result of OUT-TRIM-1).
// Tested in lib/__tests__/outputTrim.test.ts (with real vitest output).
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** A FAIL block keeps at most this many lines (its header and first error lines always stay). */
const BLOCK_MAX = 40;
/** An error line in the deduplicated list is cut at this many characters. */
const ERROR_MAX = 300;
/** Log files of earlier runs older than this are removed when a new one is made. */
const LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// CSI sequences (colour, cursor) and OSC sequences (hyperlinks, titles), and lone escapes.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
/** A passing-test line: a pass mark first (vitest's check mark, its Windows fallback, or a plain check). */
const PASS = /^\s*(?:✓|√|✔)\s/;
/** vitest's FAIL header of one failed test or suite: ` FAIL  file > suite > test`. */
const FAIL_HEAD = /^\s*FAIL\s+(\S.*)$/;
/** A separator line: vitest's long rule, optionally with [i/n] or a title (Failed Tests 3). */
const RULE = /^\s*⎯{3,}/;
/** vitest's console block header. */
const CONSOLE_HEAD = /^\s*(?:stdout|stderr)\s+\|\s+(.+)$/;
/** vitest's RUN header line. */
const RUN_HEAD = /^\s*RUN\s+v\d+\.\d+/;
/** vitest's summary lines. */
const SUMMARY = /^\s*(Test Files|Tests|Errors|Type Errors|Start at|Duration)\s{1,}(\S.*)$/;
/** Summary lines that go into the one summary line (Start at does not). */
const SUMMARY_KEEP = new Set(['Test Files', 'Tests', 'Errors', 'Type Errors', 'Duration']);
/** An error line: AssertionError: ..., TypeError: ..., Error: ..., SomeException: ... */
const ERROR_LINE = /^\s*(?:Uncaught\s+)?(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)(?:\s*\[[^\]]*\])?:\s*\S/;

/** The text without ANSI codes; a line with carriage returns keeps what was written last. */
function stripAnsi(text) {
  return String(text ?? '')
    .replace(ANSI, '')
    .split('\n')
    .map((line) => {
      const l = line.endsWith('\r') ? line.slice(0, -1) : line;
      const i = l.lastIndexOf('\r');
      return i >= 0 ? l.slice(i + 1) : l;
    })
    .join('\n');
}

/** Normalise a test name for matching: spacing around `>` as one. */
function nameKey(s) {
  return String(s ?? '')
    .replace(/\s*>\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The short form of a command's output.
 * @param {string} text the full output (ANSI and all)
 * @param {{ exitCode?: number|null, logPath?: string|null, blockMax?: number }} [o]
 * @returns {{ text: string, failNames: string[], errors: { line: string, count: number }[], dropped: number, summary: string }}
 */
function trim(text, { exitCode = null, logPath = null, blockMax = BLOCK_MAX } = {}) {
  const lines = stripAnsi(text).split('\n');
  const failNames = [];
  // A green vitest summary: a Test Files and a Tests line, neither with a failure, and no Errors line.
  const sums = { files: null, tests: null, errors: false };
  for (const l of lines) {
    const m = FAIL_HEAD.exec(l);
    if (m) failNames.push(nameKey(m[1]));
    const s = SUMMARY.exec(l);
    if (s?.[1] === 'Test Files') sums.files = s[2];
    else if (s?.[1] === 'Tests' && sums.files !== null) sums.tests = s[2];
    else if ((s?.[1] === 'Errors' || s?.[1] === 'Type Errors') && sums.files !== null) sums.errors = true;
  }
  const green = sums.files !== null && sums.tests !== null && !sums.errors && !/fail/i.test(`${sums.files} ${sums.tests}`);
  const failSet = new Set(failNames);
  const failFiles = new Set(failNames.map((n) => n.split(' > ')[0]));

  /** Did the console block with this header belong to a failed test (or is it unsure)? */
  const keepConsole = (target) => {
    // No FAIL header: every test passed (a green summary), or it cannot tell and keeps the block.
    if (!failNames.length) return !green;
    const key = nameKey(target);
    if (failSet.has(key)) return true;
    const [file, ...rest] = key.split(' > ');
    if (!rest.length) return failFiles.has(file); // a file-level block: kept with its failed file
    // A suite-level block whose suite holds a failed test.
    return failNames.some((n) => n.startsWith(`${key} > `));
  };

  const out = [];
  const summary = [];
  let dropped = 0;
  let inConsole = null; // null, or { keep: boolean }
  let inFail = null; // null, or { n: number, cut: number }
  let inSummary = false; // after vitest's Test Files line, until a line that is not a summary line
  // The deduplicated error list: error lines of what is kept, and of the cut tail of a long FAIL block (never of a
  // dropped console block of a passing test, which may log errors on purpose).
  const counts = new Map();
  const note = (l) => {
    if (!ERROR_LINE.test(l)) return;
    let e = l.trim();
    if (e.length > ERROR_MAX) e = `${e.slice(0, ERROR_MAX)}...`;
    counts.set(e, (counts.get(e) ?? 0) + 1);
  };
  const keep = (l) => {
    note(l);
    out.push(l);
  };
  const closeFail = () => {
    if (inFail?.cut) out.push(`  ... ${inFail.cut} more lines of this block in the full log`);
    inFail = null;
  };

  for (const l of lines) {
    if (inConsole) {
      if (l.trim() === '') {
        if (inConsole.keep) out.push(l);
        else dropped++;
        inConsole = null;
        continue;
      }
      if (inConsole.keep) keep(l);
      else dropped++;
      continue;
    }
    const c = CONSOLE_HEAD.exec(l);
    if (c) {
      closeFail();
      inSummary = false;
      inConsole = { keep: keepConsole(c[1]) };
      if (inConsole.keep) out.push(l);
      else dropped++;
      continue;
    }
    const s = SUMMARY.exec(l);
    if (s && /^\s{0,8}\S/.test(l) && (s[1] === 'Test Files' || inSummary)) {
      closeFail();
      inSummary = true;
      // Duration keeps its total only (the phase times are in the log).
      const value = s[1] === 'Duration' ? s[2].replace(/\s*\(.*$/, '') : s[2];
      if (SUMMARY_KEEP.has(s[1])) summary.push(`${s[1]} ${value.trim()}`);
      dropped++;
      continue;
    }
    inSummary = false;
    if (RUN_HEAD.test(l) || PASS.test(l)) {
      dropped++;
      continue;
    }
    if (FAIL_HEAD.test(l)) {
      closeFail();
      inFail = { n: 0, cut: 0 };
    } else if (inFail && RULE.test(l)) {
      closeFail();
    }
    if (inFail) {
      inFail.n++;
      if (inFail.n > blockMax) {
        note(l);
        inFail.cut++;
        dropped++;
        continue;
      }
    }
    keep(l);
  }
  closeFail();

  // A run of blank lines becomes one; no blank lines at the start or end.
  const body = [];
  for (const l of out) {
    if (l.trim() === '' && (body.length === 0 || body[body.length - 1].trim() === '')) continue;
    // vitest's long rules shrink to three marks (their [i/n] or title stays).
    body.push(l.replace(/\s+$/, '').replace(/⎯{4,}/g, '⎯⎯⎯'));
  }
  while (body.length && body[body.length - 1] === '') body.pop();

  const errors = [...counts].map(([line, count]) => ({ line, count }));

  const parts = [];
  if (exitCode !== null && exitCode !== undefined) parts.push(`command exit ${exitCode}`);
  parts.push(...summary);
  if (failNames.length) parts.push(`${failNames.length} FAIL block${failNames.length === 1 ? '' : 's'} above`);
  if (dropped) parts.push(`${dropped} passing or noise lines left out`);
  parts.push(logPath ? `full log: ${logPath} (--verbose prints it all)` : 'run with --verbose for the full output');
  const summaryLine = `ravenseat heavy: ${parts.join('; ')}`;

  const text2 = [];
  if (body.length) text2.push(...body, '');
  if (errors.length) {
    const total = errors.reduce((n, e) => n + e.count, 0);
    text2.push(`Errors (${errors.length} unique of ${total}):`);
    for (const e of errors) text2.push(`  ${e.count > 1 ? `${e.count}x ` : ''}${e.line}`);
    text2.push('');
  }
  text2.push(summaryLine);
  return { text: `${text2.join('\n')}\n`, failNames, errors, dropped, summary: summaryLine };
}

/** Does `ravenseat heavy` get --verbose (or -v) before its `--`? Words after `--` belong to the command. */
function verboseFlag(args) {
  const list = Array.isArray(args) ? args.map(String) : [];
  const at = list.indexOf('--');
  const own = at >= 0 ? list.slice(0, at) : list;
  return own.includes('--verbose') || own.includes('-v');
}

/** The folder heavy's logs go in, and a log file name for this run. */
function logFile({ dir = path.join(os.tmpdir(), 'ravenseat-heavy'), now = Date.now(), pid = process.pid } = {}) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  return { dir, file: path.join(dir, `heavy-${stamp}-${pid}.log`) };
}

/** Remove logs of earlier runs older than keepMs (best effort, never throws). */
function prune(dir, { now = Date.now(), keepMs = LOG_KEEP_MS } = {}) {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^heavy-.*\.log$/.test(name)) continue;
      const p = path.join(dir, name);
      try {
        if (now - fs.statSync(p).mtimeMs > keepMs) {
          fs.rmSync(p, { force: true });
          removed++;
        }
      } catch {
        /* another run removed it, or it is in use */
      }
    }
  } catch {
    /* no folder yet */
  }
  return removed;
}

/**
 * Where heavy sends its child's output. verbose: straight through, as before (nothing else happens). Otherwise every
 * chunk goes to a log file (stdout and stderr in the order they came), and end() prints the short form.
 * When the log file cannot be made, the output goes straight through (never lost).
 * @param {{ verbose?: boolean, stdout?: { write(d: any): any }, stderr?: { write(d: any): any }, dir?: string, now?: number }} [o]
 */
function sink({ verbose = false, stdout = process.stdout, stderr = process.stderr, dir, now } = {}) {
  const pass = { out: (d) => stdout.write(d), err: (d) => stderr.write(d), end: () => null, logPath: null };
  if (verbose) return pass;
  const where = logFile({ dir, now });
  let fd;
  try {
    fs.mkdirSync(where.dir, { recursive: true });
    prune(where.dir, { now });
    fd = fs.openSync(where.file, 'w');
  } catch (e) {
    stderr.write(`ravenseat heavy: no log file (${e.message}), so the full output follows.\n`);
    return pass;
  }
  const chunks = [];
  let broken = false;
  const write = (d) => {
    const b = Buffer.isBuffer(d) ? d : Buffer.from(String(d));
    chunks.push(b);
    if (broken) return;
    try {
      fs.writeSync(fd, b);
    } catch {
      broken = true;
    }
  };
  let ended = false;
  return {
    logPath: where.file,
    out: write,
    err: write,
    end(exitCode) {
      if (ended) return where.file;
      ended = true;
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
      const full = Buffer.concat(chunks).toString('utf8');
      if (broken) {
        // The log is incomplete: print everything rather than point at a broken file.
        stdout.write(full);
        stderr.write(`ravenseat heavy: the log file ${where.file} could not be written in full, so the full output is above.\n`);
        return null;
      }
      stdout.write(trim(full, { exitCode, logPath: where.file }).text);
      return where.file;
    },
  };
}

module.exports = { BLOCK_MAX, stripAnsi, trim, verboseFlag, logFile, prune, sink };
