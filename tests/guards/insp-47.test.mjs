// Gate INSP-47 (a raw rename): a raw fs.renameSync in plugin source fails on Windows while a reader holds the target
// (EPERM); lib/stateFile.js renameWithRetry retries it. The repo's own lint catches it: eslint-rules/no-direct-tmp-rename.js
// (message id 'raw'), wired in eslint.config.js at error level with the allow list
// tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json. Seen twice in the local gates (STALL-WAKE-1, KS-S22,
// 16.12, signature 70cfefc9687b): each track fixed it alone, and the lint gate stopped it both times before a merge.
//
// This gate pins what keeps that red in `npm run lint` (gates.quick and the precheck): the repo's real eslint.config.js
// lints a plugin lib file with the rule as an error, a raw renameSync there is red, and the fix the message names
// (renameWithRetry) is green. A change that drops the rule, lowers it to a warning or narrows its files is red here.
//
// In process (the ESLint class, lintText on a path that need not exist): no process, no file written.
// Run: node --test tests/guards/insp-47.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = 'plugin/scripts/orchestrator/lib';
const RULE = 'local/no-direct-tmp-rename';
const eslint = new ESLint({ cwd: REPO });

// The failure: a state file written next to its target and moved in with a raw renameSync.
const REPRO = [
  "'use strict';",
  "const fs = require('node:fs');",
  '',
  '/** Writes the state next to its file and moves it in. */',
  'function save(file, text) {',
  "  fs.writeFileSync(`${file}.next`, text);",
  "  fs.renameSync(`${file}.next`, file);",
  '}',
  '',
  'module.exports = { save };',
  '',
].join('\n');
// The fix the message names: the same move through lib/stateFile.js renameWithRetry.
const FIXED = REPRO.replace("const fs = require('node:fs');", "const fs = require('node:fs');\nconst { renameWithRetry } = require('./stateFile.js');").replace(
  'fs.renameSync(`${file}.next`, file);',
  'renameWithRetry(`${file}.next`, file);',
);

async function errorsOf(text, name) {
  const [res] = await eslint.lintText(text, { filePath: path.join(REPO, LIB, name) });
  return res.messages.filter((m) => m.ruleId === RULE && m.severity === 2);
}

test('red: a raw renameSync in a plugin lib file is a lint error in the repo config', async () => {
  const errs = await errorsOf(REPRO, 'insp47Repro.js');
  assert.equal(errs.length, 1, `expected one raw-rename error, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /A raw renameSync fails on Windows while a reader holds the target \(EPERM\)/);
});

test('green: the same move through renameWithRetry passes', async () => {
  assert.deepEqual(await errorsOf(FIXED, 'insp47Repro.js'), []);
});

test('the rule is an error (not a warning) for plugin lib and cli files in eslint.config.js', async () => {
  for (const file of [path.join(REPO, LIB, 'insp47Repro.js'), path.join(REPO, 'plugin/scripts/orchestrator/cli', 'insp47Repro.mjs')]) {
    const cfg = await eslint.calculateConfigForFile(file);
    const level = cfg.rules?.[RULE];
    const first = Array.isArray(level) ? level[0] : level;
    assert.ok(first === 2 || first === 'error', `${file}: got ${JSON.stringify(level)}`);
  }
});
