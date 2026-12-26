// Gate INSP-107 (local eslint, signature 87372e05d101): "a raw git init" went red in 10 tasks (22.12 to 26.12, among them
// PUSH-HOLD-FLOW-1, FAULT-HOLD-1 and HOST-OWNER-2). Each wrote a new test with its own git init, met the rule in its
// precheck and fixed it alone. The rule is right (an init costs about 1 s per test on Windows) and the precheck is the
// earliest gate. The rule's own tests (eslint-rules/no-raw-git-init-in-tests.test.mjs) run it alone; this file pins it in
// the repo's eslint.config.js: an error, for .ts and .mjs tests, with its three ways out.
//
// Pure: ESLint's Linter in memory, no process, no file written. Run: node --test tests/guards/insp-107.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';

import repoConfig from '../../eslint.config.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULE = 'git-init/no-raw-git-init-in-tests';
// New test files, so not in the rule's BASELINE: 0 allowed.
const FILES = ['tests/orchestrator/__tests__/insp107Probe.test.ts', 'tests/orchestrator/lib/__tests__/insp107Probe.test.ts', 'tests/guards/insp107Probe.test.mjs'];

/** The rule's messages for this text in this file, through the repo's eslint.config.js (a Promise ESLint awaits). */
async function lint(text, file) {
  const messages = new Linter({ cwd: REPO }).verify(text, await repoConfig, { filename: path.join(REPO, file) });
  assert.equal(messages.find((m) => m.fatal), undefined, 'the fixture does not parse');
  return messages.filter((m) => m.ruleId === RULE);
}

const RAW = "execFileSync('git', ['init', '-q', repo]);\n";

test('INSP-107 red: a raw git init in a new test file is a lint error that names the ways out', async () => {
  for (const file of FILES) {
    const out = await lint(RAW, file);
    assert.equal(out.length, 1, `the raw git init passed in ${file}: ${JSON.stringify(out)}`);
    assert.equal(out[0].severity, 2, 'an error, so the precheck stops');
    assert.match(out[0].message, /^a raw git init \(1 in this file, 0 allowed\)/);
    for (const way of ['copyRepo,', 'copyRepoWithOrigin', 'copyRepoWithWorktree', 'fixtures/gitTemplate.ts', 'raw-git-init-ok: <reason>']) assert.ok(out[0].message.includes(way), `the message does not name ${way}`);
  }
});

test('INSP-107 green: a copy of the template repo, or an init marked with its reason, passes', async () => {
  for (const file of FILES) {
    assert.deepEqual(await lint("copyRepo(repo, { branch: 'main' });\n", file), []);
    assert.deepEqual(await lint(`/* raw-git-init-ok: a repo with no first commit */\n${RAW}`, file), []);
  }
});
