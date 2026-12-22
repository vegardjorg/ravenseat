// Gate INSP-74 (signature 70cfefc9687b, the same as INSP-47): a raw fs.renameSync in plugin source. insp-47.test.mjs
// pins the rule on a file with no allow list entry. The message also names a second way out, an entry in
// renameAllowed.baseline.json, and that entry must allow only its own count: this file pins, with the repo's real
// eslint.config.js and the real list, that one more raw rename in a listed file is red and renameWithRetry is green.
//
// In process (the ESLint class, lintText; the linted text is given, not read from disk): no process, no file written.
// Run: node --test tests/guards/insp-74.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULE = 'local/no-direct-tmp-rename';
const LIST = path.join(REPO, 'tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json');
const eslint = new ESLint({ cwd: REPO });
// stateFile.js holds renameWithRetry itself and is exempt from the rule (TMP_RENAME_OK in eslint.config.js).
const LISTED = Object.entries(createRequire(import.meta.url)(LIST).files).filter(([file]) => !file.endsWith('/lib/stateFile.js'));

async function errorsOf(text, file) {
  const [res] = await eslint.lintText(text, { filePath: path.join(REPO, file) });
  return res.messages.filter((m) => m.ruleId === RULE && m.severity === 2);
}
const raw = (n) => "const fs = require('node:fs');\n" + 'fs.renameSync(process.argv[2], process.argv[3]);\n'.repeat(n);

test('INSP-74 red: one raw renameSync more than the allow list says is a lint error, in every listed file', async () => {
  assert.ok(LISTED.length > 0, 'no listed file left: this gate has nothing to check, retire it');
  for (const [file, { count }] of LISTED) {
    const errs = await errorsOf(raw(count + 1), file);
    assert.equal(errs.length, 1, `${file}: expected one error, got ${JSON.stringify(errs)}`);
    assert.match(errs[0].message, /^A raw renameSync fails on Windows while a reader holds the target \(EPERM\)/);
  }
});

test('INSP-74 green: the listed count passes, and so does the extra move through renameWithRetry', async () => {
  for (const [file, { count }] of LISTED) {
    const fixed = `${raw(count)}require('./stateFile.js').renameWithRetry(process.argv[2], process.argv[3]);\n`;
    assert.deepEqual(await errorsOf(fixed, file), [], file);
  }
});
