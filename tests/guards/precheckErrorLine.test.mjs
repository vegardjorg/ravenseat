// Gate INSP-33 (unit part): a red precheck check gives its gate row an error line, so two different failures of one
// check are two signatures. The precheck's gate rows had no `errors`, so every red of a check had the empty excerpt:
// "test-ratchets failed 5 times the same way" (GIT-SIGN-1, CHANGELOG-CURATE-1, CLW-4, EX-S7, PERM-APPLY-1, 13.12 to
// 14.12) was three different ratchets (raw queue seed, hermetic env, raw rename), each fixed alone. Its successor
// repo-guards had 10 empty-excerpt reds in its first day. The fix: lib/gatePrecheck.js rowErrors picks the first error
// line of each red check, skipping a header that ends with ":", and gates.mjs --precheck passes it to the row (the
// end-to-end part: precheckErrorLineE2e.test.mjs).
//
// A unit check (no process). Run: node --test tests/guards/precheckErrorLine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const LIB = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib');
const P = require(path.join(LIB, 'gatePrecheck.js'));
const FS = require(path.join(LIB, 'failureSignature.js'));

const HEADER = 'REPO GUARDS RED (the same checks the guard tests make, caught here before commit):';
/** The red output of scripts/precheck-guards.mjs for one guard. */
const outputs = {
  seed: [HEADER, 'noRawQueueSeed: tests/orchestrator/__tests__/applyCli.test.ts: 1 raw queue write(s), baseline 0', '  Fix: seed the queue with seedQueue from __tests__/helpers/seedQueue.ts, not writeFileSync + JSON.stringify.'],
  rename: [HEADER, 'renameGuard: plugin/scripts/orchestrator/lib/changelogCurate.js:41: 1 raw rename(s), allowed 0', '  Fix: write through renameWithRetry (lib/stateFile.js).'],
};

/** The occurrence the inspection queue counts for one red precheck run of `output` (the row as gates.mjs logs it). */
function occurrence(output) {
  const results = [{ name: 'repo-guards', status: 'RED', command: 'node scripts/precheck-guards.mjs x', errors: P.errorLines(output.join('\n'), REPO) }];
  const row = { event: 'gate', kind: 'precheck', track: 'T', failed: ['repo-guards'], errors: P.rowErrors(results) };
  return FS.fromGateRow(row)[0];
}

test('two different repo-guards reds are two signatures, each naming its guard', () => {
  const seed = occurrence(outputs.seed);
  const rename = occurrence(outputs.rename);
  assert.match(seed.excerpt, /^noRawQueueSeed: /, `the seed excerpt: "${seed.excerpt}"`);
  assert.match(rename.excerpt, /^renameGuard: /, `the rename excerpt: "${rename.excerpt}"`);
  assert.notEqual(seed.id, rename.id);
});

test('the stored line is redacted and short: a token a check printed never reaches the gate row (review M1)', () => {
  // A ghp_-shaped fake, built at run time so no secret-shaped literal sits in the source.
  const token = 'fake-' + 'ghp_' + 'Ab1'.repeat(13);
  const secret = token.slice('fake-'.length);
  const long = 'x'.repeat(400);
  const results = [{ name: 'repo-guards', status: 'RED', errors: [HEADER, `Error: push refused for ${token} ${long}`] }];
  const errors = P.rowErrors(results);
  const row = { event: 'gate', kind: 'precheck', track: 'T', failed: ['repo-guards'], errors };
  assert.ok(errors?.['repo-guards'], 'no error line stored');
  assert.ok(!JSON.stringify(row).includes(secret), `the token is in the row: ${errors['repo-guards']}`);
  assert.ok(errors['repo-guards'].length <= 200, `the stored line is ${errors['repo-guards'].length} characters`);
});

test('only red checks get a line; no red check gives no errors at all', () => {
  const results = [
    { name: 'eslint', status: 'GREEN' },
    { name: 'repo-guards', status: 'RED', errors: [HEADER, 'hermeticEnv: tests/orchestrator/x.test.ts: 1 hit(s), baseline 0'] },
    { name: 'later', status: 'NOT RUN' },
  ];
  // Stored normalized (numbers <n>), as the full gate's excerpt is.
  assert.deepEqual(P.rowErrors(results), { 'repo-guards': 'hermeticEnv: tests/orchestrator/x.test.ts: <n> hit(s), baseline <n>' });
  assert.equal(P.rowErrors([{ name: 'eslint', status: 'GREEN' }]), null);
  assert.deepEqual(P.rowErrors([{ name: 'x', status: 'RED', errors: ['only a header:'] }]), { x: 'only a header:' });
});
