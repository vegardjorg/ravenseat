// Gate GATE-32: a lint rule that finds a call by its callee name must not read only plain (f()) and dotted (o.f())
// callees. In local/no-unbounded-spawn the hiddenStart({...}) options wrapper was read through such a name check, so
// hw['hiddenStart']({...}), hw?.hiddenStart({...}) and (0, hw.hiddenStart)({...}) were taken for a variable ("the
// caller decides") and a gh child with no time limit slipped past the rule (KS-S60, review KS-S53 cicd-RV109,
// eslint-rules/no-unbounded-spawn.js:40). That rule guards against a merge or watch that hangs for ever.
//
// How: the rule runs through ESLint's Linter on the three callee shapes (each must be reported, as the plain
// hiddenStart({ cwd }) is) and on their bounded and unrelated twins (none reported). Pure: no process, no git, well
// under a second. Exceptions: none.
//
// Run: node --test tests/guards/gate-32.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const rule = require(path.join(REPO, 'eslint-rules', 'no-unbounded-spawn.js'));

const linter = new Linter({ configType: 'flat' });
const CONFIG = [
  {
    plugins: { local: { rules: { 'no-unbounded-spawn': rule } } },
    rules: { 'local/no-unbounded-spawn': 'error' },
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
];

/** The rule's messages on one line of code (a parse error fails the test, it is not a pass). */
function lint(code) {
  const messages = linter.verify(code, CONFIG);
  const fatal = messages.find((m) => m.fatal);
  assert.equal(fatal, undefined, `parse error in the fixture: ${fatal?.message}`);
  return messages.filter((m) => m.ruleId === 'local/no-unbounded-spawn');
}

// The plain name is the baseline the other shapes must match.
const PLAIN = "spawnSync('gh', ['pr', 'view'], hiddenStart({ cwd }));";
const SHAPES = {
  computed: "spawnSync('gh', ['pr', 'view'], hw['hiddenStart']({ cwd }));",
  'computed template': 'spawnSync(\'gh\', [\'pr\', \'view\'], hw[`hiddenStart`]({ cwd }));',
  optional: "spawnSync('gh', ['pr', 'view'], hw?.hiddenStart({ cwd }));",
  comma: "spawnSync('gh', ['pr', 'view'], (0, hw.hiddenStart)({ cwd }));",
};

test('the plain hiddenStart({ cwd }) wrapper is reported (baseline)', () => {
  assert.equal(lint(PLAIN).length, 1);
});

for (const [shape, code] of Object.entries(SHAPES)) {
  test(`the ${shape} hiddenStart callee is read as the wrapper: the gh child with no timeout is reported`, () => {
    assert.equal(lint(code).length, 1, `${shape} callee slipped past no-unbounded-spawn: ${code}`);
  });

  test(`the ${shape} hiddenStart callee with a timeout inside passes`, () => {
    const bounded = code.replace('{ cwd }', '{ cwd, timeout: 30000 }');
    assert.equal(lint(bounded).length, 0, bounded);
  });
}

test('another computed, optional or comma callee stays a variable (no false alarm)', () => {
  for (const code of [
    "spawnSync('gh', ['pr'], hw['other']({ cwd }));",
    "spawnSync('gh', ['pr'], hw?.other({ cwd }));",
    "spawnSync('gh', ['pr'], (0, hw.other)({ cwd }));",
    "spawnSync('gh', ['pr'], hw[name]({ cwd }));",
  ])
    assert.equal(lint(code).length, 0, code);
});
