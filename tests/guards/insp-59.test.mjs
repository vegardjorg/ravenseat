// Gate INSP-59 (CI rollup ci-ok, signature 5c9128406412): the ci-ok step `echo "dedupe=... lint=... heavy=..."` ended
// with exit 1 in 6 CI runs on 3 commits (CI-ae5b9bc, CI-d9312cb, CI-0c5e4bd, 16.12 to 17.12). ci-ok is the rollup a branch
// rule requires: it fails only when a job it needs failed, so its red is the echo of another job's red (a test, the
// red team, the shards), and that job's own signature is the lesson. A guard on ci-ok cannot stop the cause. What it can
// keep true is that the rollup reads every job: a job left out of `needs`, or a needed job whose result the step never
// checks, would turn ci-ok green on a red run (or red with no job to blame). This file pins that, by reading the text
// of .github/workflows/ci.yml: red on a minimal reproduction (a job dropped from needs, a result not in the step's env),
// green on the real file.
//
// Pure: one file read, no process, no YAML package (the ci.yml layout is two-space jobs, as written).
// Run: node --test tests/guards/insp-59.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CI = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const ROLLUP = 'ci-ok';

/** The jobs of a workflow text: name to its block (the lines up to the next job). */
function jobsOf(text) {
  const body = text.slice(text.search(/^jobs:\s*$/m));
  const out = new Map();
  const heads = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  heads.forEach((m, i) => out.set(m[1], body.slice(m.index, i + 1 < heads.length ? heads[i + 1].index : body.length)));
  return out;
}

/** What is wrong with the rollup in a workflow text: a job it does not need, a needed job whose result it never reads. */
function rollupProblems(text) {
  const jobs = jobsOf(text);
  const block = jobs.get(ROLLUP);
  if (!block) return [`no ${ROLLUP} job`];
  const needs = (/^ {4}needs:\s*\[([^\]]*)\]/m.exec(block)?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const j of jobs.keys()) if (j !== ROLLUP && !needs.includes(j)) out.push(`${j}: not in ${ROLLUP} needs`);
  for (const j of needs) if (!block.includes(`needs.${j}.result`)) out.push(`${j}: ${ROLLUP} never reads its result`);
  if (!/exit 1/.test(block)) out.push(`${ROLLUP}: the step never fails`);
  return out;
}

test('red: a job left out of ci-ok needs, or a needed result the step never reads, fails the check', () => {
  const dropped = CI.replace(/(^ {4}needs:\s*\[[^\]]*?), shards-complete\]/m, '$1]');
  assert.notEqual(dropped, CI, 'the reproduction must drop shards-complete from the needs');
  assert.ok(rollupProblems(dropped).includes(`shards-complete: not in ${ROLLUP} needs`), JSON.stringify(rollupProblems(dropped)));
  const unread = CI.replace(' ${{ needs.shards-complete.result }}', '');
  assert.notEqual(unread, CI, 'the reproduction must drop the shards-complete result from the env');
  assert.deepEqual(rollupProblems(unread), [`shards-complete: ${ROLLUP} never reads its result`]);
});

test('green: the real ci.yml rolls up every job and reads every result', () => {
  assert.ok(jobsOf(CI).size >= 6, 'the scan must find the jobs');
  assert.deepEqual(rollupProblems(CI), []);
});
