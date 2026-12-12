'use strict';
// =============================================================
// zeroTests.js: "green, but no tests ran" (GS-1). Pure: no files, no processes.
//
// A green gate that ran nothing is the quietest false green: a test filter that matches no test, a test folder that moved,
// or a runner that exits 0 when it finds no files. This module reads the TAIL of a green command's output for the
// zero-test line of the common runners and says which runner and which signal it saw.
//
// Where it is used:
//   - gates.mjs: each green quick or full gate command (and a green flaky rerun). The hits go into the gate evidence entry
//     (`zero_tests`, lib/gateEvidence.js) and on screen as a NOTE line.
//   - ravenseat receive (cli/merge.mjs): the hits from the evidence become `gate_check.zeroTests`, a green done command's
//     tail is read the same way into `done_check.zeroTests`; one NOTE line, a section in 00-package.md.
//   - the board (lib/queueBoard.js): a small "no tests ran" badge on the card and a "Tests" fact in the panel.
//   - LR-1: testsSeen gives the count from the same patterns; gates.mjs sums it into the evidence entry's `tests_seen`
//     and receive's gate record, and the light review (lib/controls.js lightReviewReasons) stays on without a positive one.
//
// It is a caveat, never a stop: a docs-only task can be green with no tests at all, and the owner decides what it means.
// That is also why there is no setting: it only adds a line (display), so nothing needs turning off.
//
// What counts as a signal (after colour codes are removed, one line at a time):
//   vitest/jest  "No test files found", "No tests found", a summary "Tests  0 passed" / "Tests: 0 total", or a summary
//                where every test was skipped or todo
//   mocha        "0 passing"
//   pytest       "no tests ran", "collected 0 items"
//   go           "[no test files]", "[no tests to run]", "testing: warning: no tests to run"
//   cargo        "running 0 tests"
//   rspec        "0 examples, 0 failures"
//   unittest     "Ran 0 tests"
//   node --test  "# tests 0" / "ℹ tests 0"
//   dotnet test  "No test is available in", "Total tests: 0", "Passed: 0, Skipped: n, Total: 0", "Zero tests ran"
//   maven        "Tests run: 0, Failures: 0", "No tests to run."
//   phpunit      "No tests executed!"
// A positive count anywhere in the same tail ("12 passed", "Ran 3 tests", "running 5 tests", "4 examples", a go "ok"
// line, dotnet "Passed: 12", maven "Tests run: 12,", phpunit "OK (12 tests," or "Tests: 12,", gradle "> test PASSED"
// lines) cancels the signal: then only some files or packages had no tests, and tests did run. Gradle prints no count
// by default (only with testLogging events on), so a plain gradle run stays unknown, never a guess.
// =============================================================

/** How many lines from the end are read by default. The summary of every runner above is in its last lines. */
const DEFAULT_TAIL_LINES = 80;
/** The gates a hit can come from (which gate, for the texts). */
const GATES = new Set(['quick', 'full', 'done_when']);
const GATE_TEXT = { quick: 'quick gate', full: 'full gate', done_when: 'done command' };
const TEXT_MAX = 200;

/** The zero-test rules, in the order they are tried. `signal` is a fixed label: the output itself is never kept. */
const RULES = [
  { runner: 'vitest', signal: 'No test files found', re: /\bNo test files found\b/i },
  { runner: 'jest', signal: 'No tests found', re: /\bNo tests found\b/i },
  { runner: 'vitest/jest', signal: 'Tests 0', re: /^\s*Tests:?\s+(?:0 passed|0 total|no tests)\b/im },
  {
    runner: 'vitest/jest',
    signal: 'all tests skipped',
    re: /^\s*Tests:?\s+(?:\d+\s+(?:skipped|todo)\b[\s,|]*)+(?:\(\d+\)|\d+\s+total)?\s*$/im,
  },
  { runner: 'mocha', signal: '0 passing', re: /^\s*0 passing\b/im },
  { runner: 'pytest', signal: 'no tests ran', re: /\bno tests ran\b/i },
  { runner: 'pytest', signal: 'collected 0 items', re: /\bcollected 0 items\b/i },
  { runner: 'go', signal: 'no tests to run', re: /\[no tests to run\]|testing: warning: no tests to run/i },
  { runner: 'go', signal: 'no test files', re: /\[no test files\]/i },
  { runner: 'cargo', signal: 'running 0 tests', re: /^\s*running 0 tests\s*$/im },
  { runner: 'rspec', signal: '0 examples', re: /^\s*0 examples, 0 failures\b/im },
  { runner: 'unittest', signal: 'Ran 0 tests', re: /^\s*Ran 0 tests\b/im },
  // node --test: "# tests 0" (TAP) or "ℹ tests 0" (spec reporter)
  { runner: 'node --test', signal: 'tests 0', re: /^\s*(?:#|ℹ)\s*tests 0\s*$/im },
  // U1 (P2): .NET (VSTest and Microsoft.Testing.Platform), Maven Surefire and PHPUnit.
  { runner: 'dotnet', signal: 'No test is available', re: /\bNo test is available in\b/i },
  { runner: 'dotnet', signal: 'Total tests 0', re: /\bTotal tests:\s*0\b|\bPassed:\s+0,\s+Skipped:\s+\d+,\s+Total:\s+0\b/i },
  { runner: 'dotnet', signal: 'Zero tests ran', re: /\bZero tests ran\b/i },
  { runner: 'maven', signal: 'Tests run: 0', re: /\bTests run:\s*0, Failures:/i },
  { runner: 'maven', signal: 'No tests to run', re: /^(?:\[\w+\]\s*)?No tests to run\.\s*$/im },
  { runner: 'phpunit', signal: 'No tests executed', re: /^\s*No tests executed!/im },
];

/** Proof that tests did run: any one of these in the tail cancels a zero-test signal. */
// `lines: true`: the count is the number of matching lines (go names no number); otherwise the number in group 1.
const POSITIVE = [
  { re: /\b([1-9]\d*)\s+(?:passed|passing)\b/gi },
  { re: /^\s*Ran ([1-9]\d*) tests?\b/gim },
  { re: /^\s*running ([1-9]\d*) tests?\b/gim },
  { re: /\b([1-9]\d*) examples?, \d+ failures?\b/gi },
  // go: "ok  <pkg>  0.02s" or "(cached)", but not "ok ... [no tests to run]"
  { re: /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))\s*$/gim, lines: true },
  { re: /^--- PASS\b/gm, lines: true },
  // node --test: "# pass 4" (TAP) or "ℹ pass 4" (spec reporter); AVA: "2 tests passed"
  { re: /^\s*(?:#|ℹ)\s*pass ([1-9]\d*)\s*$/gim },
  { re: /\b([1-9]\d*) tests? passed\b/gi },
  // dotnet: "Passed!  - Failed: 0, Passed: 12, ..." (VSTest) or "succeeded: 12" (Microsoft.Testing.Platform)
  { re: /\bPassed:\s+([1-9]\d*)\b/g },
  { re: /\bsucceeded:\s*([1-9]\d*)\b/gi },
  // maven surefire: "Tests run: 12, Failures: 0, ..."
  { re: /\bTests run:\s*([1-9]\d*),/gi },
  // phpunit: "OK (12 tests, 30 assertions)" or "Tests: 12, Assertions: 30, Failures: 1."
  { re: /^\s*OK \(([1-9]\d*) tests?,/gim },
  { re: /^\s*Tests:\s*([1-9]\d*),\s*Assertions:/gim },
  // gradle with testLogging events: "FooTest > adds() PASSED"
  { re: /^.+ > .+ PASSED\s*$/gm, lines: true },
];

/** Colour codes and other terminal escapes out, CRLF to LF. */
function plain(text) {
  return String(text).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');
}

/** The last `tailLines` lines of the output, plain, or null for no output. */
function tailOf(text, tailLines) {
  if (typeof text !== 'string' || !text) return null;
  const lines = plain(text).replace(/\s+$/, '').split('\n');
  return lines.slice(-Math.max(1, Number(tailLines) || DEFAULT_TAIL_LINES)).join('\n');
}

/**
 * The largest positive count in a tail, or 0. The largest, not a sum: vitest prints "Test Files 3 passed" above
 * "Tests 12 passed", and a lower bound is all the light review needs (is it above 0).
 */
function positiveCount(tail) {
  let n = 0;
  for (const p of POSITIVE) {
    const hits = [...tail.matchAll(p.re)];
    n = Math.max(n, p.lines ? hits.length : Math.max(0, ...hits.map((m) => Number(m[1]))));
  }
  return n;
}

/**
 * The zero-test signal in the tail of one command's output, or null (no signal, or tests did run).
 * @param {string} text the command's output (stdout and stderr)
 * @param {{ tailLines?: number }} [opts]
 * @returns {null | { runner: string, signal: string }}
 */
function detect(text, { tailLines = DEFAULT_TAIL_LINES } = {}) {
  const tail = tailOf(text, tailLines);
  if (tail == null || positiveCount(tail) > 0) return null;
  const hit = RULES.find((r) => r.re.test(tail));
  return hit ? { runner: hit.runner, signal: hit.signal } : null;
}

/**
 * How many tests the tail of one green command's output shows (LR-1, the light review in lib/controls.js): the
 * positive count above (vitest, jest, mocha, pytest, unittest, cargo, rspec, go, node --test, AVA), 0 for a zero-test
 * signal, and null when no runner above is recognised (a linter, a custom runner, no output). Null is "unknown", never
 * a guess.
 * @param {string} text
 * @param {{ tailLines?: number }} [opts]
 * @returns {number|null}
 */
function testsSeen(text, { tailLines = DEFAULT_TAIL_LINES } = {}) {
  const tail = tailOf(text, tailLines);
  if (tail == null) return null;
  const n = positiveCount(tail);
  if (n > 0) return n;
  return RULES.some((r) => r.re.test(tail)) ? 0 : null;
}

/**
 * A gate run's `tests_seen`: the sum of its green commands' counts, or null when none is known. A no-op command
 * (lib/kickstart.js noOpCommands: `echo Tests 5 passed`, a script that is only an echo) never counts, whatever it
 * prints (lr1 fix round 1): otherwise one echo beside a linter would switch the light review off.
 * @param {Iterable<[string, number|null]>} counts [command, testsSeen] per green command
 * @param {string[]} noOps the run's no-op commands
 * @returns {number|null}
 */
function runTestsSeen(counts, noOps = []) {
  const skip = new Set(noOps);
  const known = [...counts].filter(([c, n]) => !skip.has(c) && Number.isInteger(n) && n >= 0).map(([, n]) => n);
  return known.length ? known.reduce((s, n) => s + n, 0) : null;
}

const short = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, TEXT_MAX) : null);

/** The hits list as stored (gate_check.zeroTests, done_check.zeroTests, the evidence entry): known gates, short strings. */
function clean(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const z of list) {
    if (!z || typeof z !== 'object' || !GATES.has(z.gate)) continue;
    const command = short(z.command);
    const signal = short(z.signal);
    if (!command || !signal) continue;
    out.push({ gate: z.gate, command, runner: short(z.runner) ?? '?', signal });
  }
  return out;
}

/** All hits of a task: the gate record and the done command record, only when green (red is red, no caveat needed). */
function ofTask(o) {
  const from = (rec) => (rec && rec.ok === true ? clean(rec.zeroTests) : []);
  return [...from(o?.gate_check), ...from(o?.done_check)];
}

const where = (z) => `${GATE_TEXT[z.gate] ?? z.gate}: ${z.signal}`;

/** The one NOTE line at receive, or null. Never a stop. */
function receiveLine(id, list) {
  const l = clean(list);
  if (!l.length) return null;
  return (
    `NOTE ${id}: green, but no tests ran (${l.map((z) => `${where(z)} in \`${z.command}\``).join('; ')}). ` +
    'Check that the delivery needs no tests, or that the test filter matches them.'
  );
}

/** The section in 00-package.md, as lines; [] for none. */
function packageSection(list) {
  const l = clean(list);
  if (!l.length) return [];
  return [
    '',
    '## Green, but no tests ran',
    '',
    'These commands were green, but their output says no test ran (a filter that matched nothing, or no test files):',
    ...l.map((z) => `- ${GATE_TEXT[z.gate] ?? z.gate} \`${z.command}\`: ${z.runner} said "${z.signal}"`),
    '',
    'A caveat, not a stop. Check whether the change should have tests that ran.',
  ];
}

/** The board's texts (badge, tooltip, panel fact), or null for none. */
function boardText(list) {
  const l = clean(list);
  if (!l.length) return null;
  return {
    badge: 'no tests ran',
    title: `Green, but no tests ran: ${l.map(where).join('; ')}`,
    fact: `Green, but no tests ran (${l.map(where).join('; ')})`,
  };
}

module.exports = { DEFAULT_TAIL_LINES, RULES, detect, testsSeen, runTestsSeen, clean, ofTask, receiveLine, packageSection, boardText };
