// Gate GATE-4 (class unchecked-error, finding F-563 from BASE-SLOT at plugin/scripts/orchestrator/cli/baseHealth.mjs:248,
// and F-581 at cli/merge/mergeChecks.mjs:517): a gate run's exit code read without checking WHICH non-zero it was.
// gates.mjs exits 3 for NOT COMPLETED (its wait for a gate queue slot or the evidence lock ran out, or it lost its hold):
// no gate command ran, so the run proves nothing. Read as plain "exit != 0, red", the base check filed a false base fix
// task and the merge flow started a false fix round. That matters here because a false red base holds every merge.
//
// The check has three parts:
// 1. The classifiers that read an exit 3 (baseHealth.mjs notCompletedLine, receiveChecks waitGaveUp, mergeChecks
//    notCompletedWhy) give "not completed" for a NOT COMPLETED run and null for every red one (a failed test, any other
//    exit, a time-out). One fixture table for all three, so they cannot drift apart.
// 2. The base check applies its classifier before any red verdict: runInSlot marks the run unverified before the
//    time-out rule, and recordVerdict returns for a not-completed run before the fix task is added.
// 3. The fixture table itself catches the original bug: the minimal reproduction `exitIsRed` (exit != 0 is red, as
//    before BASE-SLOT) fails it.
//
// Static source reads for part 2 on purpose: running the base check writes the real queue's base-health.json.
//
// Run: node --test tests/guards/notCompletedNotRed.test.mjs
// Red first: NOT_COMPLETED_BASE_FILE=<a copy of cli/baseHealth.mjs from before BASE-SLOT> checks that file instead of
// this tree's cli/baseHealth.mjs (it says so on stderr). Example: git show eaccc77b^:plugin/scripts/orchestrator/cli/baseHealth.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');
const require = createRequire(import.meta.url);
const BH = require(path.join(ORCH, 'lib', 'baseHealth.js'));

function baseHealthFile(env = process.env) {
  if (!env.NOT_COMPLETED_BASE_FILE) return path.join(ORCH, 'cli', 'baseHealth.mjs');
  const f = path.resolve(env.NOT_COMPLETED_BASE_FILE);
  console.error(`notCompletedNotRed: NOT_COMPLETED_BASE_FILE is set, checking ${f} instead of this tree's cli/baseHealth.mjs`);
  return f;
}
const BASE_SRC = fs.readFileSync(baseHealthFile(), 'utf8');

/** The body of a top-level `function <name>(` or `export function <name>(` up to the first `}` at column 0, or null. */
function functionBody(src, name) {
  const start = new RegExp(`^(?:export )?function ${name}\\(`, 'm').exec(src);
  if (!start) return null;
  const end = src.indexOf('\n}\n', start.index);
  return end < 0 ? null : src.slice(start.index, end + 2);
}

/**
 * baseHealth.mjs's private notCompletedLine (not exported), built from its source with the real lib/baseHealth.js. The
 * text is this repo's own tracked source (or the red-first copy the owner names), the same trust as an import.
 */
function notCompletedLineFromSource(src) {
  const m = /^const notCompletedLine = (\(run\) => \{[\s\S]*?\n\});$/m.exec(src) ?? /^const notCompletedLine = (\(run\) =>[^\n]*(?:\n {2}[^\n]*)*);$/m.exec(src);
  if (!m) return null;
  return new Function('BH', `return (${m[1]});`)(BH);
}

const NC = 'NOT COMPLETED: the wait for a gate queue slot ran out after 900 s; no gate command ran.';
// One table for every reader of a gates.mjs exit code. notCompleted: true means the run must read as "not completed"
// (unverified, never red); false means it must never read so (it stays red or green as it was).
const CASES = [
  { name: 'exit 3 with the NOT COMPLETED line', exit: 3, lines: ['gates: waiting for a slot', NC], notCompleted: true },
  { name: 'exit 3 after a failed test (lost its hold)', exit: 3, lines: [' FAIL  tests/a.test.mjs > adds', NC], notCompleted: false },
  { name: 'exit 3 after a vitest summary with failures', exit: 3, lines: ['      Tests  2 failed | 40 passed (42)', NC], notCompleted: false },
  { name: 'exit 3 with no NOT COMPLETED line (a stall)', exit: 3, lines: ['gates: stalled'], notCompleted: false },
  { name: 'exit 1 that printed NOT COMPLETED itself', exit: 1, lines: [NC], notCompleted: false },
  { name: 'exit 1, a red gate', exit: 1, lines: ['lint: 3 errors'], notCompleted: false },
  { name: 'exit 2, a refused run', exit: 2, lines: ['gates: refused'], notCompleted: false },
  { name: 'exit 0, green', exit: 0, lines: ['all green'], notCompleted: false },
];

/** Each classifier as (case) => truthy when it reads the run as not completed. */
function classifiers({ notCompletedLine, waitGaveUp, notCompletedWhy }) {
  return {
    'cli/baseHealth.mjs notCompletedLine': (c) =>
      notCompletedLine({ ok: c.exit === 0, exit: c.exit, timedOut: false, tail: c.lines }),
    'cli/merge/receiveChecks.mjs waitGaveUp': (c) => waitGaveUp({ record: { exit: c.exit }, log: c.lines.join('\n') }),
    'cli/merge/mergeChecks.mjs notCompletedWhy': (c) => notCompletedWhy(c.exit, c.lines.join('\n')),
  };
}

/** The failures of one classifier against the table: one line per case it reads wrong. */
function misreads(read) {
  return CASES.filter((c) => !!read(c) !== c.notCompleted).map(
    (c) => `${c.name}: read as ${read(c) ? 'not completed' : 'red or green'}, expected ${c.notCompleted ? 'not completed' : 'red or green'}`,
  );
}

const notCompletedLine = notCompletedLineFromSource(BASE_SRC);
const { waitGaveUp } = await import(pathToFileURL(path.join(ORCH, 'cli', 'merge', 'receiveChecks.mjs')).href);
const { notCompletedWhy } = await import(pathToFileURL(path.join(ORCH, 'cli', 'merge', 'mergeChecks.mjs')).href);

test('cli/baseHealth.mjs has a notCompletedLine classifier for gates.mjs exit 3', () => {
  assert.equal(typeof notCompletedLine, 'function', 'cli/baseHealth.mjs has no `const notCompletedLine = (run) => ...;`: an exit 3 run is read as red');
});

for (const [name, read] of Object.entries(classifiers({ notCompletedLine: notCompletedLine ?? (() => null), waitGaveUp, notCompletedWhy }))) {
  test(`${name}: NOT COMPLETED is never red, and a red run is never NOT COMPLETED`, () => {
    assert.deepEqual(misreads(read), []);
  });
}

test('a time-out (timedOut) is never NOT COMPLETED in the base check', () => {
  assert.equal(typeof notCompletedLine, 'function');
  assert.equal(notCompletedLine({ ok: false, exit: 3, timedOut: true, tail: [NC] }), null);
});

test('runInSlot marks a NOT COMPLETED run unverified before the time-out rule', () => {
  const body = functionBody(BASE_SRC, 'runInSlot');
  assert.ok(body, 'cli/baseHealth.mjs has no function runInSlot');
  const call = /const (\w+) = notCompletedLine\(run\);\s*if \(\1\) return \{ \.\.\.run, unverified: true, notCompleted: \1 \};/.exec(body);
  assert.ok(call, 'runInSlot does not return { ...run, unverified: true, notCompleted } for a notCompletedLine hit');
  const timeoutRule = body.indexOf('BH.runTimeoutOnly(run)');
  assert.ok(timeoutRule < 0 || call.index < timeoutRule, 'runInSlot checks NOT COMPLETED after the time-out rule');
});

test('recordVerdict returns for a not-completed run before it adds a base fix task', () => {
  const body = functionBody(BASE_SRC, 'recordVerdict');
  assert.ok(body, 'cli/baseHealth.mjs has no function recordVerdict');
  assert.match(body, /const notCompleted = !ok && !!run\?\.notCompleted;/, 'recordVerdict does not read run.notCompleted');
  const fixTask = body.indexOf('edit((queue)');
  assert.ok(fixTask > 0, 'recordVerdict adds no fix task through edit((queue) => ...): update this check');
  // Every branch that records a not-completed run returns before the fix task is added.
  const branches = [...body.matchAll(/^ {2}if \(([^\n]*\bnotCompleted\b[^\n]*)\) \{/gm)];
  assert.ok(branches.length > 0, 'recordVerdict has no branch for a not-completed run');
  for (const b of branches) assert.ok(b.index < fixTask, `the branch \`if (${b[1]})\` comes after the fix task is added`);
});

test('the fixture table catches the original bug (exit != 0 read as red)', () => {
  // The minimal reproduction: the reading before BASE-SLOT, where every non-zero exit was a red gate, so no run ever
  // read as not completed.
  const exitIsRed = () => null;
  const wrong = misreads(exitIsRed);
  assert.ok(wrong.length > 0, 'the table no longer has a NOT COMPLETED case the old reading gets wrong');
  assert.ok(wrong.every((w) => w.includes('expected not completed')), wrong.join('\n'));
});
