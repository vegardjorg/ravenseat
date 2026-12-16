// WAIT-EXIT-1: a merge that landed (the track tip is in the base branch) but stopped at the done step on open wiring or
// review items prints MERGED and exits 19, never 1, so a caller that reads exit 1 as "nothing landed" is not misled.
// Every other outcome keeps its own code. The decision is pure (plugin/scripts/orchestrator/lib/mergedExit.js);
// cli/merge.mjs cmdMerge does the git check and the process.exit rewrite with it. The exit code table
// (usage/topics/exit-codes.txt) documents 19 and lists the codes in number order.
//
// Unit level: no process, no git. Run: node --test tests/guards/mergedActionExit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const ME = require(path.join(ROOT, 'plugin/scripts/orchestrator/lib/mergedExit.js'));

const yes = () => true;
const no = () => false;

test('a merge that landed and stopped at done is the action case', () => {
  assert.equal(ME.landedWithStepsLeft({ ok: false, stopStep: 'done', landed: yes }), true);
});

test('a merge that did not land, stopped elsewhere, or succeeded keeps its exit', () => {
  assert.equal(ME.landedWithStepsLeft({ ok: false, stopStep: 'done', landed: no }), false);
  assert.equal(ME.landedWithStepsLeft({ ok: false, stopStep: 'gates', landed: yes }), false);
  assert.equal(ME.landedWithStepsLeft({ ok: false, stopStep: undefined, landed: yes }), false);
  assert.equal(ME.landedWithStepsLeft({ ok: true, stopStep: 'done', landed: yes }), false);
  assert.equal(ME.landedWithStepsLeft({ ok: false, stopStep: 'done' }), false);
  assert.equal(ME.landedWithStepsLeft(), false);
});

test('the git check runs only for a stop at done', () => {
  let calls = 0;
  const count = () => {
    calls += 1;
    return true;
  };
  ME.landedWithStepsLeft({ ok: true, stopStep: 'done', landed: count });
  ME.landedWithStepsLeft({ ok: false, stopStep: 'merge', landed: count });
  assert.equal(calls, 0);
  ME.landedWithStepsLeft({ ok: false, stopStep: 'done', landed: count });
  assert.equal(calls, 1);
});

test('in the action case a plain failure becomes 19, other codes stay', () => {
  assert.equal(ME.MERGED_ACTION_EXIT, 19);
  assert.equal(ME.mergedExitCode(1), 19);
  assert.equal(ME.mergedExitCode(undefined), 19);
  assert.equal(ME.mergedExitCode(0), 0);
  assert.equal(ME.mergedExitCode(7), 7);
  assert.equal(ME.mergedExitCode(13), 13);
});

test('the exit code table documents 19 and lists the codes in number order', () => {
  const text = fs.readFileSync(path.join(ROOT, 'plugin/scripts/orchestrator/usage/topics/exit-codes.txt'), 'utf8');
  // Each entry starts a list item: the line start or a comma, then the code and a space ("2 is its usage error" sits
  // inside the 13 entry's parentheses, so a code after "(" or "; " is no entry).
  const codes = [...text.matchAll(/(?:^Exit codes: |,\s+)(\d+) /gm)].map((m) => Number(m[1]));
  assert.ok(codes.includes(ME.MERGED_ACTION_EXIT), `exit ${ME.MERGED_ACTION_EXIT} is not in the table`);
  assert.deepEqual(codes, [...codes].sort((x, y) => x - y), `the codes are out of order: ${codes.join(', ')}`);
});
