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
//   - npm's notice that a new npm version is out (NPM_UPDATE, exactly those lines);
//   - vitest's RUN header line, and the summary lines (Test Files, Tests, Errors, Start at, Duration), which are folded
//     into the one summary line at the end;
//   - a FAIL block longer than BLOCK_MAX lines loses its tail (the header and the first error lines stay), and a run of
//     blank lines becomes one; vitest's long separator rules shrink to three marks (their [i/n] or title stays).
// Everything else (lint errors, a crash, a stack) is kept as it is.
//
// OUT-TRIM-CAP-1: with many failures the FAIL blocks together stop at BLOCKS_TOTAL_MAX bytes: the first ones stay in full,
// every later one keeps its name line(s), and one line says how many and where their blocks are. The error list stops at
// ERRORS_MAX unique lines and says how many more the full log holds. Only with a log file: without one nothing is cut.
//
// TRIM-GENERIC-1: an unknown runner's output (pytest, cargo test, go test, tsc, a build: no vitest or node:test mark)
// above GENERIC_MAX bytes gets error slices: the first and last lines, every line that names an error, failure, panic,
// traceback, exception or fatal (case-insensitive) with GENERIC_CONTEXT lines around it, a `[... n lines left out ...]`
// line per gap and one `[trimmed X KB -> Y KB | full log: <path>]` line. A non-zero exit with no such line keeps a
// longer tail. Below GENERIC_MAX it is kept as it is (only ANSI and blank runs go). No setting: a constant.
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
/** OUT-TRIM-CAP-1: all FAIL blocks together; the blocks after this many bytes are printed by name only. */
const BLOCKS_TOTAL_MAX = 16 * 1024;
/** OUT-TRIM-CAP-1: the deduplicated error list prints at most this many unique lines. */
const ERRORS_MAX = 30;
/** An error line in the deduplicated list is cut at this many characters. */
const ERROR_MAX = 300;
/** Log files of earlier runs older than this are removed when a new one is made. */
const LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** TRIM-GENERIC-1: an unknown runner's output above this many bytes (ANSI stripped) gets error slices. */
const GENERIC_MAX = 24 * 1024;
/** Lines kept around each matching line, and at the start and end of a sliced output. */
const GENERIC_CONTEXT = 3;
const GENERIC_HEAD = 20;
const GENERIC_TAIL = 20;
/** The tail of a red run (non-zero exit) with no matching line: its cause is most likely at the end. */
const GENERIC_TAIL_RED = 60;
/** A line worth keeping in a sliced output (never hide a failure: the words are broad on purpose). */
const GENERIC_HIT = /error|fail|panic|traceback|exception|fatal/i;
/** A mark of vitest or node:test output: such output keeps the vitest path, whatever its size. */
const KNOWN_RUNNER = [
  /^\s*RUN\s+v\d+\.\d+/, // vitest's RUN header
  /^\s*Test Files\s+\S/, // vitest's summary
  /^\s*(?:✓|√|✔)\s/, // a pass mark (vitest, node:test spec)
  /^\s*(?:stdout|stderr)\s+\|\s+\S/, // vitest's console block header
  /^\s*⎯{3,}/, // vitest's separator rule
  /^test at \S+:\d+:\d+\s*$/, // node:test spec
  /^\s*(?:ℹ|#) (?:tests|pass|fail) \d+\s*$/, // node:test summary (spec and TAP)
];

// CSI sequences (colour, cursor) and OSC sequences (hyperlinks, titles), and lone escapes.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
/** A passing-test line: a pass mark first (vitest's check mark, its Windows fallback, or a plain check). */
const PASS = /^\s*(?:✓|√|✔)\s/;
/** vitest's FAIL header of one failed test or suite: ` FAIL  file > suite > test`. */
const FAIL_HEAD = /^\s*FAIL\s+(\S.*)$/;
/** A line inside a FAIL block that names a failed test of its own (jest's bullet, a cross mark, go test). */
const INNER_NAME = /^\s*(?:●|✕|×|--- FAIL:)\s*\S/;
/** A separator line: vitest's long rule, optionally with [i/n] or a title (Failed Tests 3). */
const RULE = /^\s*⎯{3,}/;
/** The separator after one FAIL block: a rule with nothing but its [i/n]. */
const BLOCK_END = /^\s*⎯+\[\d+\/\d+\]⎯*\s*$/;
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

/** OUTPUT-REPEAT-1: npm's own "a new version of npm is available" notice, line by line; any other npm notice is kept. */
const NPM_UPDATE = /^npm notice(?:\s*$| New (?:major|minor|patch|prerelease) version of npm available!| Changelog: https?:\S+\s*$| To update run: npm )/;

// ---- LOG-FULL-1: the kind line of a red run ------------------------------------------------------------------------
// One machine-readable line at the top of the red gate digest (gates.mjs redDigestLines), and test-phases prints the
// same line before a red phase's summary (from its counts). The format, fixed (GATE-RPC-1 and FAILFAST-RERUN-1 read it):
//   KIND tests-failed <n> | timeout <n> | unhandled <n> (<file>, <file>) | vitest-rpc <n> | infra yes|no
//   tests-failed  the failed tests (vitest's FAIL names, one per test)
//   timeout       the failures that are a test or hook time limit ("Test timed out in 60000ms")
//   unhandled     vitest's unhandled errors that are NOT a Vitest RPC timeout; in brackets the test files they came from
//                 ("This error originated in ... test file"), empty brackets when vitest named none
//   vitest-rpc    vitest's own worker RPC timeouts ("[vitest-worker]: Timeout calling "onTaskUpdate""), the main process
//                 too busy to answer a worker; a timeout of "onUnhandledError" carries a real error and is unhandled
//   infra         yes only when the run's whole red is vitest-rpc: no failed test, no time limit, no other unhandled error
// parseKind(line) reads it back. A node:test todo test's failure (the guard tests print it under "failing tests" with
// its assertion, while node exits 0) is no error line: 'AssertionError removals: []' of the 13.12 full run was the todo
// test F-216 in tests/guards/worktreeCanonicalPath.test.mjs, not a cause of the red.
/** Vitest's worker RPC timeout (vitest/dist rpc: `[vitest-worker]: Timeout calling "<name>"`). */
const VITEST_RPC_TIMEOUT = /\[vitest-(?:worker|pool)\]: Timeout calling "([^"]+)"/;
/** One of vitest's unhandled error banners (`⎯⎯ Unhandled Error ⎯⎯`), not the plural "Unhandled Errors" head. */
const UNHANDLED_HEAD = /^\s*⎯+\s+(Unhandled (?:Error|Rejection|Reporter Error|Source Error)|Uncaught Exception)\s+⎯+\s*$/;
const UNHANDLED_FILE = /This error originated in "([^"]+)" test file/;
// Only as the start of a line, as lib/deltaClass.js CUT_SHORT reads it (P1-6, review 13.12).
const UNHANDLED_TOTAL = /^\s*Vitest caught (\d+) unhandled error/;
/** A bare separator rule: the end of an unhandled error block. */
const BARE_RULE = /^\s*⎯{3,}\s*$/;
const TIMED_OUT = /Error: (?:Test|Hook) timed out in \d+ms/;
/** node:test's spec reporter: `test at <file>:<line>:<col>`, then the test's line; a todo test's line ends in `# <reason>`. */
const NODE_TEST_AT = /^test at \S+:\d+:\d+\s*$/;
const NODE_TODO = /^\s*⚠ .* # \S/;

/** Is this error message a Vitest worker RPC timeout (and not one that carries another error)? Pure. */
function isRpcTimeout(message) {
  const m = VITEST_RPC_TIMEOUT.exec(String(message ?? ''));
  return Boolean(m) && m[1] !== 'onUnhandledError';
}

/** The lines (ANSI stripped) that belong to a node:test todo test's failure block: their indexes. Pure. */
function todoLines(lines) {
  const out = new Set();
  for (let i = 1; i < lines.length; i++) {
    if (!NODE_TODO.test(lines[i]) || !NODE_TEST_AT.test(lines[i - 1])) continue;
    out.add(i);
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]) && lines[j].trim() !== ''; j++) out.add(j);
  }
  return out;
}

/**
 * The kind counts of a run's output (see the block above). A test's console block (`stdout | file > test` or
 * `stderr | ...` up to the next blank line, as trim() reads it) is the test's own output, never the run's: a test that
 * prints a nested run's FAIL or unhandled lines counted them (P1-6, review 13.12). An unhandled block ends at its
 * closing rule. Pure.
 * @returns {{ testsFailed: number, timeout: number, unhandled: number, unhandledFiles: string[], rpc: number, infra: boolean }}
 */
function kindOf(text) {
  const lines = stripAnsi(text).split('\n');
  const names = new Set();
  let timeout = 0;
  let total = 0;
  const blocks = [];
  let cur = null;
  let looseRpc = 0;
  let inConsole = false;
  for (const l of lines) {
    if (inConsole) {
      if (l.trim() === '') inConsole = false;
      continue;
    }
    if (CONSOLE_HEAD.test(l)) {
      inConsole = true;
      continue;
    }
    if (cur && BARE_RULE.test(l)) {
      cur = null;
      continue;
    }
    const f = FAIL_HEAD.exec(l);
    if (f) names.add(nameKey(f[1]));
    if (TIMED_OUT.test(l)) timeout++;
    const t = UNHANDLED_TOTAL.exec(l);
    if (t) total += Number(t[1]);
    if (UNHANDLED_HEAD.test(l)) {
      cur = { rpc: false, file: null, error: false };
      blocks.push(cur);
      continue;
    }
    if (cur) {
      if (!cur.error && ERROR_LINE.test(l)) {
        cur.error = true;
        cur.rpc = isRpcTimeout(l);
      }
      const o = UNHANDLED_FILE.exec(l);
      if (o && !cur.file) cur.file = o[1].replace(/\\/g, '/');
    } else if (ERROR_LINE.test(l) && isRpcTimeout(l)) looseRpc++;
  }
  const rpc = blocks.length ? blocks.filter((b) => b.rpc).length : looseRpc;
  // A caught-count above the banners seen (an error printed in another form) counts as unhandled: never hide one.
  const unhandled = Math.max(blocks.filter((b) => !b.rpc).length, total - rpc, 0);
  const unhandledFiles = [...new Set(blocks.filter((b) => !b.rpc && b.file).map((b) => b.file))];
  const testsFailed = names.size;
  return { testsFailed, timeout, unhandled, unhandledFiles, rpc, infra: testsFailed === 0 && timeout === 0 && unhandled === 0 && rpc > 0 };
}

/** The KIND line of kind counts (kindOf, or test-phases' own counts). Pure. */
function kindLine(k) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const files = Array.isArray(k?.unhandledFiles) ? k.unhandledFiles : [];
  const infra = k?.infra ?? (n(k?.testsFailed) === 0 && n(k?.timeout) === 0 && n(k?.unhandled) === 0 && n(k?.rpc) > 0);
  return `KIND tests-failed ${n(k?.testsFailed)} | timeout ${n(k?.timeout)} | unhandled ${n(k?.unhandled)} (${files.join(', ')}) | vitest-rpc ${n(k?.rpc)} | infra ${infra ? 'yes' : 'no'}`;
}

/** A KIND line read back (from anywhere in a line, e.g. after a `test-phases: ` prefix); null when there is none. Pure. */
function parseKind(line) {
  const m = /KIND tests-failed (\d+) \| timeout (\d+) \| unhandled (\d+) \(([^)]*)\) \| vitest-rpc (\d+) \| infra (yes|no)/.exec(String(line ?? ''));
  if (!m) return null;
  const files = m[4].trim() ? m[4].split(',').map((s) => s.trim()) : [];
  return { testsFailed: Number(m[1]), timeout: Number(m[2]), unhandled: Number(m[3]), unhandledFiles: files, rpc: Number(m[5]), infra: m[6] === 'yes' };
}

// FAILFAST-RERUN-2: the red test files of a scripts/test-phases.mjs run, read from its own lines when lib/deltaClass.js
// failingTestFiles cannot (a line after vitest's summary, as in gate log 20261213T183158Z-38300-2.log, gave 'Red test
// files: unknown' and no file rerun for one load flake). The red verdict of the main suite, the KIND line before it and
// vitest's FAIL lines must agree; anything else gives null and the red stands.
/** test-phases' red verdict line (scripts/test-phases.mjs verdictLine), from its first word on. */
const PHASE_RED = /^\s*test-phases: RED in the (main suite|consistency phase|guard tests)\b(.*)$/;
/** The main suite's red counts: `(<n> failed tests<cause>, <sec> s), after a green consistency phase`. */
const MAIN_RED_COUNTS = /^ \((\d+) failed tests(.*), \d+(?:\.\d+)? s\), after a green consistency phase/;
/**
 * FLAKE-LABEL-1: the optional project label between vitest's mark (FAIL, a check mark, ❯) and the file, as regex source
 * for every reader of those lines (also lib/deltaClass.js and lib/trackFlaky.js). `|unit| ` without colour; in colour
 * vitest prints ` unit ` on a background, so with the colours gone the name has two spaces on each side (`@org/pkg` and
 * `my unit` too). A name never holds `|` or `>`, so a test's name (`file > test`) is never taken for a label.
 */
const LABEL = String.raw`(?:\|[^|]*\|\s+|(?<=\s\s)[^\s|>](?:[^|>]*?[^\s|>])?\s{2,}(?=\S))?`;
/** A FAIL line's name: the project label (LABEL) and a suite form's ` [ file ]` tail left out. */
const FAIL_NAME = new RegExp(String.raw`^\s*FAIL\s+${LABEL}(.+?)(?:\s+\[\s*\S+\s*\])?\s*$`);

/**
 * The test files of a red test-phases run, or null when its lines do not account for every failure: the last red
 * verdict is the main suite's (a red consistency phase or guard phase never ran the main suite, so a green rerun of its
 * files could never stand for a full run), the KIND line before it is not infra (RPC timeouts only with a "Test Files"
 * line after the verdict, CIPROOF-PREPUSH-1) and names the file
 * of each unhandled error, the distinct FAIL test names (outside a test's console block) are the verdict's and the KIND
 * line's failed tests, the FAIL lines without a test name are its failed files, and a "Test Files" line after it counts
 * as many failed files as the FAIL lines name. In the order first named, unhandled error files last. Pure.
 * @param {string} text the whole output of the command
 * @returns {string[] | null}
 */
function phaseFailFiles(text) {
  const lines = stripAnsi(text).split('\n');
  let at = -1;
  let verdict = null;
  for (let i = 0; i < lines.length; i++) {
    const m = PHASE_RED.exec(lines[i]);
    if (m) {
      at = i;
      verdict = m;
    }
  }
  if (!verdict || verdict[1] !== 'main suite') return null;
  const counts = MAIN_RED_COUNTS.exec(verdict[2]);
  if (!counts || /no failed test, unhandled error or failed file/.test(counts[2])) return null;
  const failedTests = Number(counts[1]);
  const failedFiles = Number(/(\d+) failed files? \(/.exec(counts[2])?.[1] ?? 0);
  let kind = null;
  for (let i = at - 1; i >= 0 && !kind; i--) kind = parseKind(lines[i]);
  if (!kind || kind.infra || kind.testsFailed !== failedTests || kind.unhandled !== kind.unhandledFiles.length) return null;
  const tests = new Set();
  const files = [];
  const suiteFiles = new Set();
  const add = (f) => {
    const p = String(f).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!files.includes(p)) files.push(p);
    return p;
  };
  let inConsole = false;
  for (const l of lines.slice(0, at)) {
    if (inConsole) {
      if (l.trim() === '') inConsole = false;
      continue;
    }
    if (CONSOLE_HEAD.test(l)) {
      inConsole = true;
      continue;
    }
    const m = FAIL_HEAD.test(l) ? FAIL_NAME.exec(l) : null;
    if (!m) continue;
    const key = nameKey(m[1]);
    const [file, ...rest] = key.split(' > ');
    if (rest.length) tests.add(key);
    else suiteFiles.add(add(file));
    add(file);
  }
  if (tests.size !== failedTests || suiteFiles.size !== failedFiles) return null;
  const failNamed = files.length;
  const summary = lines.slice(at + 1).find((l) => /^\s*Test Files\s/.test(l));
  // CIPROOF-PREPUSH-1 (gate log 20261216T200042Z-30544-2.log): vitest's worker RPC timeouts (KIND vitest-rpc, never one
  // that carries another error) beside named red files no longer make the files unknown, but only when the "Test Files"
  // line is there to confirm the FAIL lines name every failed file.
  if (kind.rpc > 0 && !summary) return null;
  if (summary && Number(/^\s*Test Files\s+(\d+) failed/.exec(summary)?.[1] ?? -1) !== failNamed) return null;
  for (const f of kind.unhandledFiles) add(f);
  return files.length ? files : null;
}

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
 * TRIM-GENERIC-1: an unknown runner's long output as error slices (see the header). null when it is not one: the output
 * has a vitest or node:test mark, or it is at most GENERIC_MAX bytes. Pure.
 * @param {string[]} lines the output's lines, ANSI stripped
 * @param {{ exitCode?: number|null, logPath?: string|null }} [o]
 * @returns {{ lines: string[], left: number } | null}
 */
function genericSlice(lines, { exitCode = null, logPath = null } = {}) {
  const bytes = Buffer.byteLength(lines.join('\n'));
  if (bytes <= GENERIC_MAX) return null;
  if (lines.some((l) => KNOWN_RUNNER.some((re) => re.test(l)))) return null;
  // A run of blank lines as one, no trailing spaces, no blank line at either end (as the vitest path does).
  const src = [];
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    if (l === '' && (src.length === 0 || src[src.length - 1] === '')) continue;
    src.push(l);
  }
  while (src.length && src[src.length - 1] === '') src.pop();
  const keep = new Uint8Array(src.length);
  const mark = (from, to) => {
    for (let i = Math.max(0, from); i <= Math.min(src.length - 1, to); i++) keep[i] = 1;
  };
  let hits = 0;
  src.forEach((l, i) => {
    if (!GENERIC_HIT.test(l)) return;
    hits++;
    mark(i - GENERIC_CONTEXT, i + GENERIC_CONTEXT);
  });
  const red = exitCode !== null && exitCode !== undefined && Number(exitCode) !== 0;
  mark(0, GENERIC_HEAD - 1);
  mark(src.length - (red && !hits ? GENERIC_TAIL_RED : GENERIC_TAIL), src.length - 1);
  // A gap of one line costs as much as the line: keep it.
  for (let i = 1; i < src.length - 1; i++) if (!keep[i] && keep[i - 1] && keep[i + 1]) keep[i] = 1;
  const out = [];
  let gap = 0;
  let left = 0;
  for (let i = 0; i < src.length; i++) {
    if (!keep[i]) {
      gap++;
      left++;
      continue;
    }
    if (gap) out.push(`[... ${gap} lines left out ...]`);
    gap = 0;
    out.push(src[i]);
  }
  const kb = (n) => (n / 1024).toFixed(1);
  const after = Buffer.byteLength(out.join('\n'));
  out.push(`[trimmed ${kb(bytes)} KB -> ${kb(after)} KB | full log: ${logPath ?? 'run with --verbose for the full output'}]`);
  return { lines: out, left };
}

/**
 * The short form of a command's output.
 * @param {string} text the full output (ANSI and all)
 * @param {{ exitCode?: number|null, logPath?: string|null, blockMax?: number }} [o]
 * @returns {{ text: string, failNames: string[], errors: { line: string, count: number }[], dropped: number, summary: string, kind: object, kindLine: string }}
 */
function trim(text, { exitCode = null, logPath = null, blockMax = BLOCK_MAX } = {}) {
  const all = stripAnsi(text).split('\n');
  const lines = all.filter((l) => !NPM_UPDATE.test(l));
  const todo = todoLines(lines); // LOG-FULL-1: a node:test todo failure is kept as a line, never listed as an error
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
  let dropped = all.length - lines.length;
  let inConsole = null; // null, or { keep: boolean }
  let inFail = null; // null, or { n: number, cut: number, lines: string[] }
  // OUT-TRIM-CAP-1: bytes of the FAIL blocks printed so far, where the names start in `out` (-1: every block is whole so
  // far), and how many blocks are there by name only.
  let failBytes = 0;
  let namesAt = -1;
  let byName = 0;
  let inSummary = false; // after vitest's Test Files line, until a line that is not a summary line
  // The deduplicated error list: error lines of what is kept, and of the cut tail of a long FAIL block (never of a
  // dropped console block of a passing test, which may log errors on purpose).
  const counts = new Map();
  let inTodo = false; // the line in hand belongs to a node:test todo failure (todoLines)
  const note = (l) => {
    if (inTodo || !ERROR_LINE.test(l)) return;
    let e = l.trim();
    if (e.length > ERROR_MAX) e = `${e.slice(0, ERROR_MAX)}...`;
    counts.set(e, (counts.get(e) ?? 0) + 1);
  };
  const keep = (l) => {
    note(l);
    (inFail ? inFail.lines : out).push(l);
  };
  const closeFail = () => {
    if (!inFail) return;
    const { cut, lines: block } = inFail;
    inFail = null;
    if (cut) block.push(`  ... ${cut} more lines of this block in the full log`);
    failBytes += Buffer.byteLength(block.join('\n'));
    // The first block is always whole (BLOCK_MAX lines); from the first one over the limit on, only names.
    if (namesAt < 0 && logPath && failBytes > BLOCKS_TOTAL_MAX && out.some((l) => FAIL_HEAD.test(l))) namesAt = out.length;
    if (namesAt < 0) {
      out.push(...block);
      return;
    }
    byName++;
    out.push(...block.filter((l) => FAIL_HEAD.test(l) || INNER_NAME.test(l)));
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    inTodo = todo.has(i);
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
      inFail = { n: 0, cut: 0, lines: [] };
    } else if (inFail && RULE.test(l)) {
      closeFail();
    }
    // The [i/n] rule and the blank line after a block that is there by name only.
    if (namesAt >= 0 && !inFail && (BLOCK_END.test(l) || (l.trim() === '' && FAIL_HEAD.test(out[out.length - 1] ?? '')))) continue;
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
  if (namesAt >= 0)
    out.splice(
      namesAt,
      0,
      `... the next ${byName} failures by name only (the FAIL blocks above fill the limit of ${BLOCKS_TOTAL_MAX / 1024} KB); their blocks are in the full log: ${logPath}`,
    );

  // A run of blank lines becomes one; no blank lines at the start or end.
  const body = [];
  for (const l of out) {
    if (l.trim() === '' && (body.length === 0 || body[body.length - 1].trim() === '')) continue;
    // vitest's long rules shrink to three marks (their [i/n] or title stays).
    body.push(l.replace(/\s+$/, '').replace(/⎯{4,}/g, '⎯⎯⎯'));
  }
  while (body.length && body[body.length - 1] === '') body.pop();
  // TRIM-GENERIC-1: an unknown runner's long output: error slices of the whole output instead (never of the cut body).
  const generic = genericSlice(lines, { exitCode, logPath });
  if (generic) {
    body.splice(0, body.length, ...generic.lines);
    dropped = generic.left;
    byName = 0;
  }

  const errors = [...counts].map(([line, count]) => ({ line, count }));

  const parts = [];
  if (exitCode !== null && exitCode !== undefined) parts.push(`command exit ${exitCode}`);
  parts.push(...summary);
  const whole = failNames.length - byName;
  if (failNames.length) parts.push(`${whole} FAIL block${whole === 1 ? '' : 's'} above${byName ? `, ${byName} more by name` : ''}`);
  if (dropped) parts.push(`${dropped} passing or noise lines left out`);
  parts.push(logPath ? `full log: ${logPath} (--verbose prints it all)` : 'run with --verbose for the full output');
  const summaryLine = `ravenseat heavy: ${parts.join('; ')}`;

  const text2 = [];
  if (body.length) text2.push(...body, '');
  if (errors.length) {
    const total = errors.reduce((n, e) => n + e.count, 0);
    text2.push(`Errors (${errors.length} unique of ${total}):`);
    const shown = logPath ? errors.slice(0, ERRORS_MAX) : errors;
    for (const e of shown) text2.push(`  ${e.count > 1 ? `${e.count}x ` : ''}${e.line}`);
    const more = errors.length - shown.length;
    if (more) text2.push(`  ... ${more} more unique error${more === 1 ? '' : 's'} in the full log: ${logPath}`);
    text2.push('');
  }
  text2.push(summaryLine);
  const kind = kindOf(text);
  return { text: `${text2.join('\n')}\n`, failNames, errors, dropped, summary: summaryLine, kind, kindLine: kindLine(kind) };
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

module.exports = { LABEL, BLOCK_MAX, GENERIC_MAX, GENERIC_TAIL, GENERIC_TAIL_RED, genericSlice, VITEST_RPC_TIMEOUT, stripAnsi, trim, verboseFlag, logFile, prune, sink, kindOf, kindLine, parseKind, isRpcTimeout, phaseFailFiles };
