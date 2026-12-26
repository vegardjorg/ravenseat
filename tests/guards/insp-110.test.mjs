// Gate INSP-110 (guard tests in the precheck, signature b9ce23f6d2bb): "file started: .../contextPackFailedSearchPartial"
// was the stored error of two unrelated red guard runs (PUSH-AUTO-SETUP-1, BATCH-SMALL-2312-5). It is no error: test:guards
// says which file it starts, that file's name holds "Failed", and lib/gatePrecheck.js took any line with "fail" in it. A
// passing test's title ("a failed importer search says ...") was taken too, so the 12 lines shown could all be green ones.
// The fix: progress lines and passing tests are never error lines, and the row names the file with the red test.
//
// Pure, no process. Run: node --test tests/guards/insp-110.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import P from '../../plugin/scripts/orchestrator/lib/gatePrecheck.js';
import FS from '../../plugin/scripts/orchestrator/lib/failureSignature.js';
import { fileText } from '../../scripts/test-run-reporter.mjs';

const CHECK = 'guard tests (npm run test:guards: plugin/CLAUDE.queue.md is a guard file)';
const INNOCENT = 'tests/guards/contextPackFailedSearchPartial.test.mjs';

/** The output of a test:guards run in which only `file` is red, in the lines the real reporter prints. */
const redRun = (file) =>
  [
    fileText('started', INNOCENT),
    fileText('started', file),
    ...Array.from({ length: 15 }, (_, i) => `✔ a failed importer search says "partly searched", case ${i} (1.2ms)\n`),
    fileText('done', INNOCENT),
    '✖ the limit holds (3.1ms)\n',
    fileText('red', file),
    fileText('done', file),
    `✖ failing tests:\n\ntest at ${file}:12:1\n✖ the limit holds (3.1ms)\n  AssertionError [ERR_ASSERTION]: 6801 is over 6800\n`,
  ].join('');

/** What the precheck shows for that run, and the occurrence the inspection queue counts for its row. */
function seen(out) {
  const errors = P.errorLines(out, '');
  const row = { event: 'gate', kind: 'precheck', track: 'T', failed: [CHECK], errors: P.rowErrors([{ name: CHECK, status: 'RED', errors }]) };
  return { errors, occurrence: FS.fromGateRow(row)[0] };
}

test('INSP-110: the row names the file with the red test, never a file that only started', () => {
  const { occurrence } = seen(redRun('tests/guards/ownBudget.test.mjs'));
  assert.equal(occurrence.excerpt, 'test:guards: red test in: tests/guards/ownBudget.test.mjs');
});

test('INSP-110: two different red files are two signatures', () => {
  assert.notEqual(seen(redRun('tests/guards/a.test.mjs')).occurrence.id, seen(redRun('tests/guards/b.test.mjs')).occurrence.id);
});

test('INSP-110: the lines shown hold the assertion, and no progress line or passing test', () => {
  const { errors } = seen(redRun('tests/guards/ownBudget.test.mjs'));
  assert.ok(errors.some((l) => l.includes('6801 is over 6800')), errors.join('\n'));
  assert.deepEqual(errors.filter((l) => /file started|file done|✔/.test(l)), []);
});

test('INSP-110: a red run with nothing but such lines still shows its last lines', () => {
  assert.deepEqual(P.errorLines(fileText('started', INNOCENT), ''), [`test:guards: file started: ${INNOCENT}`]);
});
