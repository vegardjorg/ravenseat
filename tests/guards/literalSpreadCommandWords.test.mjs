// Gate GATE-3: in an argument list that starts queue.mjs or ravenseat.mjs, a spread made only of literal lists
// (`...(approved ? ['--approved'] : [])`, `...['--x']`) must be read for its words, not treated as "any word". When
// runWords (scripts/test-changed.mjs) gives up on such a spread it returns null, and the test picker then takes every
// one-word string in the whole file as a command word: a stray `'next'` in `step.state !== 'next'` becomes the `next`
// command, and every test that reaches the file is picked for changes to modules it never runs. That makes the quick
// gate slower and noisier for every track.
// Seen in PLF-27 (scripts/test-changed.mjs:1240 before 839a7057, the `return null` on any spread): kickstart.mjs's
// `[QUEUE_PATH, 'add', '--file', taskFile, ...(approved ? ['--approved'] : [])]` gave kickstart.mjs a false edge to
// cli/run.mjs, and through it hook-push-guard.mjs one to gates.mjs and prepare-track.mjs.
//
// Pure text checks on runWords (no network, no git, no file writes, well under a second):
//   1. a minimal reproduction (the kickstart shape and its small variants) is read: a Set, the list's words in it, the
//      stray word out;
//   2. a spread that cannot be read (a name, a mixed list, a template) still gives null (safety first, no false calm);
//   3. the live file from the finding, plugin/scripts/orchestrator/cli/kickstart.mjs, has its words read.
// Exceptions: none (a file that must keep the "any word" fallback is one with a spread that cannot be read; check 2
// covers that on purpose).
//
// Run: node --test tests/guards/literalSpreadCommandWords.test.mjs
// GATE3_MODULE points the check at another copy of test-changed.mjs, only for the red-first run on the code before
// the fix (for example `git show 839a7057^:scripts/test-changed.mjs`, next to its test-load.mjs and test-runs.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE = process.env.GATE3_MODULE ? path.resolve(process.env.GATE3_MODULE) : path.join(REPO, 'scripts', 'test-changed.mjs');
const { runWords } = await import(pathToFileURL(MODULE).href);

/** A file that starts queue.mjs with the argument list `args`, and a stray one-word string elsewhere. */
const fixture = (args) =>
  [
    "const QUEUE_PATH = fileURLToPath(new URL('../queue.mjs', import.meta.url));",
    `const r = spawnSync(process.execPath, [QUEUE_PATH, ${args}]);`,
    "if (step.state !== 'next') stop();",
  ].join('\n');

const sorted = (set) => [...set].sort();

test('reproduction: a spread of literal lists beside queue.mjs is read, the stray word is no command word', () => {
  const cases = [
    // the kickstart.mjs shape from the finding: a fixed command word, then a literal spread
    ["'add', '--file', taskFile, ...(approved ? ['--approved'] : [])", ['add']],
    ["'add', ...['--approved']", ['add']],
    // the command itself comes from a literal spread: its words are read
    ["...(ok ? ['merge', '--x'] : ['done'])", ['done', 'merge']],
    ["...['show'], id", ['show']],
    ['...((ok) ? [] : [])', []],
  ];
  for (const [args, want] of cases) {
    const words = runWords(fixture(args));
    assert.ok(words instanceof Set, `runWords gave up (null) on [Q, ${args}]: every one-word string in the file would count`);
    assert.deepEqual(sorted(words), want, `words for [Q, ${args}]`);
    assert.ok(!words.has('next'), `the stray 'next' became a command word with [Q, ${args}]`);
  }
});

test('a spread that cannot be read, in the command place, still falls back to "any word" (null)', () => {
  for (const args of ['...args', "...(ok ? ['a'] : more)", "...(ok ? ['--x', b] : [])", '...[`${x}`]', "...(ok) ? ['a'] : (['b'])"]) {
    assert.equal(runWords(fixture(args)), null, `runWords must not claim to know the words of [Q, ${args}]`);
  }
});

test('live: kickstart.mjs (the file from the finding) has its words read, not every one-word string', (t) => {
  const file = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'cli', 'kickstart.mjs');
  const text = fs.readFileSync(file, 'utf8');
  // the shape is still there; if kickstart.mjs drops it, the reproduction above keeps the gate meaningful. The case is
  // then skipped out loud (a skip in the summary), never passed with no assertion (review GATE-3 L1).
  if (!/\.\.\.\(\s*approved\s*\?\s*\[\s*'--approved'\s*\]\s*:\s*\[\s*\]\s*\)/.test(text)) {
    t.skip('kickstart.mjs no longer has the `...(approved ? [\'--approved\'] : [])` spread; the reproduction above still guards');
    return;
  }
  const words = runWords(text);
  assert.ok(words instanceof Set, 'runWords gave up (null) on kickstart.mjs: every one-word string in it counts as a command word');
  assert.ok(!words.has('next'), "kickstart.mjs: 'next' (a state check, not a command it runs) is a command word");
});
