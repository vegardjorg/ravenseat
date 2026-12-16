// Gate INSP-46 (test level): a test file in tests/orchestrator/lib/__tests__ that imports node:child_process (or
// starts a process) moves every test in it to the E2E fork pool (scripts/test-pools.mjs UNIT_SIGNS). The repo's own
// lint catches it: eslint-rules/no-spawn-in-unit-tests.mjs, wired in eslint.config.js at error level. Seen twice in
// the local gates (BATCH-S20, GATE-AUTO-DEFER, 15.-16.12, signature f55d08551d95): each track fixed it alone, and the
// lint gate stopped it both times before a merge.
//
// The rule itself has its RuleTester file (eslint-rules/no-spawn-in-unit-tests.test.mjs). This gate pins what that
// file does not see: the repo's real eslint.config.js lints a lib unit test with the rule as an error, so the red
// stays in `npm run lint` (gates.quick and the precheck), and both fixes the error message names pass.
//
// In process (the ESLint class, lintText on a path that need not exist): no process, no file written.
// Run: node --test tests/guards/insp-46.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = 'tests/orchestrator/lib/__tests__';
const RULE = 'test-level/no-spawn-in-unit-tests';
const eslint = new ESLint({ cwd: REPO });

const PURE = [
  "import { describe, expect, it } from 'vitest';",
  "import { createRequire } from 'node:module';",
  'const require = createRequire(import.meta.url);',
  "const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');",
  "describe('x', () => { it('y', () => expect(AU.modeOf({})).toBe('off')); });",
  '',
].join('\n');
// The failure: one process start added to an otherwise pure unit file.
const REPRO = PURE.replace(
  "import { createRequire } from 'node:module';",
  "import { createRequire } from 'node:module';\nimport { spawnSync } from 'node:child_process';",
).replace("describe('x'", "const r = spawnSync(process.execPath, ['-v']);\ndescribe('x'");

async function errorsOf(text, name) {
  const [res] = await eslint.lintText(text, { filePath: path.join(REPO, LIB, name) });
  return res.messages.filter((m) => m.ruleId === RULE && m.severity === 2);
}

test('red: a child_process import and a spawn call in a lib unit test are lint errors in the repo config', async () => {
  const errs = await errorsOf(REPRO, 'insp46Repro.test.mjs');
  assert.ok(errs.length >= 2, `expected the import and the call, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /moves every test in this file to the E2E fork pool/);
});

test('green: the pure unit file, and the process test marked as an E2E file, pass', async () => {
  assert.deepEqual(await errorsOf(PURE, 'insp46Repro.test.mjs'), []);
  const marked = `/* e2e-ok: starts node to read its version */\n${REPRO}`;
  assert.deepEqual(await errorsOf(marked, 'insp46ReproE2e.test.mjs'), []);
});

test('the rule is an error (not a warning) for every lib test file in eslint.config.js', async () => {
  const cfg = await eslint.calculateConfigForFile(path.join(REPO, LIB, 'insp46Repro.test.mjs'));
  const level = cfg.rules?.[RULE];
  assert.ok(Array.isArray(level) ? level[0] === 2 || level[0] === 'error' : level === 2 || level === 'error', `got ${JSON.stringify(level)}`);
});
