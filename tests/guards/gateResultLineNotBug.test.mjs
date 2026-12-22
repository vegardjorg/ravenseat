// Gate GATE-21: a gate result written after `GATE` (a GREEN summary, a TIMEOUT, PASSED, OK) names no failing finding,
// so `ravenseat receive` must never read it as a known bug and propose a gate task from it. Each such false proposal
// is an owner question and an agent round spent on a bug that does not exist (GATE-14 was proposed from
// "GATE: precheck GREEN (eslint 6 s, ...). Targeted tests GREEN: ...", FR-90).
// Seen in KS-S11: plugin/scripts/orchestrator/lib/findingLine.js:269 (the `gateResultLine(head)` filter added in
// ec26ed08; before it, parseGateLine returned the green summary as the failure class).
//
// Three checks, all pure (no process, no network, no git, well under a second):
//   1. the reproduction corpus: the exact GATE-14 summary and the other result shapes (bullets, backticks, `GATE:`,
//      an `@ <place>` and a `| <sentence>` tail) give no known bug through KB.parseGate, the reader receive.mjs and
//      receiveRecord.mjs call; a real failure class (lower-case words about timeouts or green included) still gives one.
//   2. the chain: a track-result.md built by draft-result (lib/draftResult.js buildReport) from a green gate run and a
//      judgement whose `gate` line is a green result gives no known bug, so the draft-result -> receive path is covered.
//   3. one reader: no second GATE-line parser in plugin/scripts (a regex literal that starts `^...GATE`) beside
//      lib/findingLine.js parseGateLine, so a new reader cannot skip the filter. Exceptions only in EXCEPTIONS, one
//      reason each.
//
// Run: node --test tests/guards/gateResultLineNotBug.test.mjs (also in npm run test:guards).
// GATE21_ROOT points the checks at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive ec26ed08^ plugin/scripts` export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE21_ROOT ? path.resolve(process.env.GATE21_ROOT) : REPO;
if (process.env.GATE21_ROOT) console.error(`gateResultLineNotBug: GATE21_ROOT is set, checking ${ROOT} instead of this tree`);
const LIB = path.join(ROOT, 'plugin/scripts/orchestrator/lib');
const req = createRequire(import.meta.url);
const KB = req(path.join(LIB, 'knownBugGate.js'));
const DR = req(path.join(LIB, 'draftResult.js'));

// The exact summary GATE-14 was proposed from (PLAN-1's track, 14.12).
const GATE_14 = 'GATE: precheck GREEN (eslint 6 s, ...). Targeted tests GREEN: 3 files, 41 tests.';

const RESULT_LINES = [
  GATE_14,
  `- ${GATE_14}`,
  '`GATE: precheck GREEN, targeted tests GREEN`',
  "GATE TIMEOUT: A's quick gates stopped at the time budget with no failing test",
  'GATE TIMEOUT after 30 min (receive quick gate)',
  'GATE: quick gate TIMED OUT, no failing test',
  'GATE NOT COMPLETED (exit 3)',
  'GATE: all checks PASSED',
  'GATE precheck OK',
  'GATE precheck GREEN @ scripts/gates.mjs:1 | 41 tests passed',
  '* GATE quick gate TIMEOUT @ - | no failing test',
];

const REAL_LINES = [
  ['GATE a fetch result used without checking the error @ src/api.js:42', 'a fetch result used without checking the error'],
  ['GATE a timeout that hides a red test @ scripts/gates.mjs:10', 'a timeout that hides a red test'],
  ['GATE a green run read from a stale cache', 'a green run read from a stale cache'],
  ['GATE: precheck RED (eslint no-unused-vars @ src/a.js:3) where GREEN was claimed', /RED/],
];

test('the reproduction: no gate result line (GREEN, TIMEOUT, PASSED, OK) is read as a known bug', () => {
  const read = RESULT_LINES.map((line) => [line, KB.parseGate(line)]).filter(([, g]) => g);
  assert.deepEqual(
    read.map(([line, g]) => `${line} -> ${g.title}`),
    [],
    'a gate result read as a known bug (receive would propose a gate task from it; filter it in lib/findingLine.js parseGateLine)',
  );
  assert.equal(KB.parseGate(`# Result\n\n${GATE_14}\n`), null);
});

test('a real failure class still gives a known bug, lower-case words about timeouts or green included', () => {
  for (const [line, title] of REAL_LINES) {
    const g = KB.parseGate(line);
    assert.ok(g, `no known bug read from: ${line}`);
    if (title instanceof RegExp) assert.match(g.title, title);
    else assert.equal(g.title, title);
  }
  const fresh = KB.parseGate('GATE unchecked-error @ src/api.js:42 | the fetch error is dropped');
  assert.equal(fresh?.class, 'unchecked-error');
  assert.equal(fresh?.where, 'src/api.js:42');
});

// The facts draft-result has after a green precheck on the tip.
const FACTS = {
  id: 'X-1',
  branch: 'queue/X-1',
  base: 'main',
  tip: '0123456789abcdef',
  commits: [{ sha: '0123456789ab', subject: 'test: a check' }],
  changed: [{ status: 'A', path: 'tests/guards/x.test.mjs' }],
  gate: {
    value: 'TARGETED',
    kind: 'precheck',
    run: { kind: 'precheck', ok: true, exit: 0, sha: '0123456789abcdef', clean: true, gates: ['eslint', 'repo-guards'], duration_s: 6, time: '2026-12-15T10:00:00Z' },
  },
};

test('the chain: a draft-result report with a green gate run and a green GATE line gives no known bug', () => {
  const judgement = { status: 'DONE', summary: 'GATE: precheck GREEN, all done.', gate: ['GATE precheck GREEN @ scripts/gates.mjs:1 | 41 tests passed'] };
  const { text } = DR.buildReport(FACTS, judgement);
  const g = KB.parseGate(text);
  assert.equal(g, null, `receive would propose a gate task from a green report: ${g?.title}`);
  const real = DR.buildReport(FACTS, { status: 'DONE', gate: ['GATE unchecked-error @ src/api.js:42 | the fetch error is dropped'] });
  assert.equal(KB.parseGate(real.text)?.class, 'unchecked-error');
});

// A regex literal that reads a line starting with GATE: `/^GATE`, `/^[ \t]*...GATE`, `/^(...|GATE|...)`.
const GATE_REGEX = /\/\^[^/'"\n]{0,40}GATE[^\s/]*/g;
const READER = 'plugin/scripts/orchestrator/lib/findingLine.js';

/** `<repo-relative file> | <the matched regex start>` -> reason. Keyed on the text, not the line. */
const EXCEPTIONS = new Map([
  ['plugin/scripts/orchestrator/cli/merge/mergeSteps.mjs | /^GATE', 'reads receive\'s own "GATE SCOPE base-delta" output line, not a track report'],
  ['plugin/scripts/orchestrator/lib/draftResult.js | /^([\\s>*`_-]*)(RESULT|FINDINGS?|GATE|WIRE|EVIDENCE)\\b', 'defuses claim words in free text; reads no known bug'],
  ['plugin/scripts/orchestrator/lib/draftResult.js | /^GATE\\s+\\S.*\\s@\\s*\\S+.*$', 'checks the form of a judgement GATE line before writing it; receive reads it through parseGate'],
  ['plugin/scripts/orchestrator/lib/knownBugGate.js | /^GATE-(\\d+)$', 'reads task ids (GATE-<n>), not report lines'],
  ['plugin/scripts/orchestrator/cli/merge/receive.mjs | /^(?:BATCH|MERGE) GATE', 'picks receive\'s own "BATCH|MERGE GATE DECIDES:" output line for the SUMMARY block, copied verbatim; reads no known bug'],
]);

/** The .js/.mjs/.cjs files under a folder, test folders left out. */
function sources(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__tests__') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(?:m|c)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Every GATE-line regex in plugin/scripts, as `<file> | <snippet>`. */
function gateRegexes(root) {
  const out = [];
  for (const file of sources(path.join(root, 'plugin/scripts'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('GATE')) continue;
    const rel = path.relative(root, file).split(path.sep).join('/');
    for (const m of text.matchAll(GATE_REGEX)) out.push(`${rel} | ${m[0]}`);
  }
  return out;
}

test('the scan catches a second GATE-line reader (the fixture)', () => {
  const FIXTURE = "const m = /^GATE[ \\t]+(.*)$/m.exec(report); if (m) propose(m[1]);\n";
  assert.deepEqual([...FIXTURE.matchAll(GATE_REGEX)].map((m) => m[0]), ['/^GATE[']);
});

test('one GATE-line reader: known bugs are read only through lib/findingLine.js parseGateLine (with the result filter)', () => {
  const found = gateRegexes(ROOT).filter((k) => !k.startsWith(`${READER} | `) && !EXCEPTIONS.has(k));
  assert.deepEqual(
    found,
    [],
    'a second GATE-line parser skips the gate result filter: read known bugs through lib/knownBugGate.js parseGate, ' +
      `or list it in EXCEPTIONS with a reason:\n${found.join('\n')}`,
  );
});

// skip-ok: GATE21_ROOT is set by hand only, for a red-first run on older code, which has other exceptions
test('every exception still matches a regex in the tree (a removed site leaves the list)', { skip: !!process.env.GATE21_ROOT }, () => {
  const seen = new Set(gateRegexes(REPO));
  const stale = [...EXCEPTIONS.keys()].filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], `exceptions with no regex left (remove them):\n${stale.join('\n')}`);
});
