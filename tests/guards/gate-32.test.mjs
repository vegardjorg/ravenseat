// Gate GATE-32: a lint rule that finds a call by its callee name must read every callee shape. In
// local/no-unbounded-spawn a wrapper read only as f() or o.f() let a gh child with no time limit slip past the rule.
// The computed, optional and comma shapes are cases of eslint-rules/no-unbounded-spawn.test.mjs; the template name is
// tested only here.
//
// Pure: no process, no git. Run: node --test tests/guards/gate-32.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Linter } from 'eslint';

const rule = createRequire(import.meta.url)('../../eslint-rules/no-unbounded-spawn.js');
const CONFIG = [{ plugins: { local: { rules: { 'no-unbounded-spawn': rule } } }, rules: { 'local/no-unbounded-spawn': 'error' } }];

test('the computed template hiddenStart callee is read as the wrapper: reported with no timeout, passes with one', () => {
  const lint = (code) => new Linter({ configType: 'flat' }).verify(code, CONFIG).map((m) => m.ruleId);
  const code = "spawnSync('gh', ['pr', 'view'], hw[`hiddenStart`]({ cwd }));";
  assert.deepEqual(lint(code), ['local/no-unbounded-spawn']);
  assert.deepEqual(lint(code.replace('{ cwd }', '{ cwd, timeout: 30000 }')), []);
});
