// Gate INSP-81 (local eslint, signature bf999a88b5a6): "Date.parse(...) compared without a NaN guard" went red in 3
// tasks (MERGE-NEWEST-RESULT-1, ADD-QUEUE-FIELDS-1, REVIEW-GATE-HOLES-1, 18.12 to 22.12). Each wrote a new compare on
// a stored time, met the rule at its own gate and fixed it alone. The rule is right (NaN compares false, so a broken
// time silently picks a branch) and the precheck is already the earliest gate. The rule's own tests
// (eslint-rules/date-parse-nan-guard.test.mjs) run it alone; this file pins it in the repo's eslint.config.js: an
// error, with the count baseline, over plugin source. Red on the line ADD-QUEUE-FIELDS-1 wrote first, green on its fix
// (d704b1bef).
//
// Pure: ESLint's Linter in memory, no process, no file written. Run: node --test tests/guards/insp-81.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const RULE = 'local/date-parse-nan-guard';
// A lib file that is not in DATE_PARSE_BASELINE, so its allowed count is 0.
const LIB_FILE = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'insp81Probe.js');

let config;
/** The rule's messages for this text in this file, through the repo's eslint.config.js (a Promise ESLint awaits). */
async function lint(text, file = LIB_FILE) {
  config ??= await require(path.join(REPO, 'eslint.config.js'));
  const messages = new Linter({ cwd: REPO }).verify(text, config, { filename: file });
  assert.equal(messages.find((m) => m.fatal), undefined, 'the fixture does not parse');
  return messages.filter((m) => m.ruleId === RULE);
}

const ORIGINAL = `'use strict';
module.exports = (r, added) => Number.isFinite(added) && !(Date.parse(r?.time ?? '') >= added);
`;
const FIXED = `'use strict';
module.exports = (r, added) => {
  const answered = Date.parse(r?.time ?? '');
  return Number.isFinite(added) && (!Number.isFinite(answered) || answered < added);
};
`;

test('INSP-81 red: a new Date.parse compare in plugin source is a lint error that names the way out', async () => {
  const out = await lint(ORIGINAL);
  assert.equal(out.length, 1, `the unguarded compare passed: ${JSON.stringify(out)}`);
  assert.equal(out[0].severity, 2, 'an error, so the precheck stops');
  assert.match(out[0].message, /^Date\.parse\(\.\.\.\) compared without a NaN guard \(1 in this file, baseline 0\)/);
  assert.match(out[0].message, /check Number\.isFinite first/);
});

test('INSP-81 green: the time kept in a name and checked with Number.isFinite passes', async () => {
  assert.deepEqual(await lint(FIXED), []);
});
