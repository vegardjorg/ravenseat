// Gate INSP-32: the CI signature of a red job never is a passing test line. `gh run view --log-failed` writes the
// escape character of a color code as the two characters "^[", so a vitest pass line arrives as
// `^[[32m✓^[[39m title`. orchestratorHelp.firstErrorLine strips only real escapes, so its pass-line filter (GL-1) did
// not see the ✓, and the generic pattern took the line for a word in its title ("missing", "FAIL"). Seen 3 times in CI
// from 12.12 to 13.12 as `✓ mergeHooks real execution red-team cases (pass, hold, fail, timeout, missing, ...) >
// timeout: kills a sleeping hook ...` for shard 1, whatever really failed there (also shard 2 and 3 on 12.12).
// The fix: ciExcerpt (lib/failureSignature.js) strips both color forms from each log line before it picks one.
//
// A unit check (no process): ciExcerpt on a --log-failed fixture with caret colors.
// Run: node --test tests/guards/ciPassLineCaretColor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { ciExcerpt, ciFailures } = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'failureSignature.js'));

const JOB = 'test (windows-latest, node 22, shard 1/3)';
const STEP = 'Run npm test -- --shard=1/3 --reporter=default --reporter=json --outputFile.json=vitest-shard-1.json';
/** One line of `gh run view --log-failed`: job, step and time, then the text. */
const row = (text) => `${JOB}\t${STEP}\t2026-12-13T23:18:58.4760787Z ${text}`;

test('a caret-colored pass line with "missing" in its title is never the CI excerpt', () => {
  const log = [
    row('^[[32m ✓^[[39m tests/orchestrator/lib/__tests__/mergeHooks.test.ts ^[[2m(12 tests)^[[22m^[[33m 5108^[[2mms^[[22m^[[39m'),
    row('   ^[[32m✓^[[39m mergeHooks real execution red-team cases (pass, hold, fail, timeout, missing, env-leak) > timeout: kills a sleeping hook ^[[33m5012^[[2mms^[[22m^[[39m'),
    row('^[[31m × ^[[39mqueueCloudTracks check > a stale track is listed ^[[33m120^[[2mms^[[22m^[[39m'),
    row('##[error]Process completed with exit code 1.'),
  ].join('\n');
  const excerpt = ciExcerpt(log);
  assert.ok(!/^\s*(✓|✔)/.test(excerpt), `the excerpt is a passing line: "${excerpt}"`);
  assert.match(excerpt, /queueCloudTracks check > a stale track is listed/);
});

test('the same through ciFailures, with the job named as the step that failed', () => {
  const log = [
    row('   ^[[32m✓^[[39m ravenseat doctor > a queue.json that does not parse is a FAIL; a missing queue is a WARN ^[[33m640^[[2mms^[[22m^[[39m'),
    row('##[error]Process completed with exit code 1.'),
  ].join('\n');
  const jobs = [{ name: JOB, conclusion: 'failure', steps: [{ name: STEP, conclusion: 'failure' }] }];
  const [f] = ciFailures({ run: { workflowName: 'CI' }, jobs, log });
  assert.ok(f, 'one failure for the red job');
  assert.ok(!/✓|✔/.test(f.excerpt), `the excerpt is a passing line: "${f.excerpt}"`);
});
