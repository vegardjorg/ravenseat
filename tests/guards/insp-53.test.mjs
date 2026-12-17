// Gate INSP-53 (test level, spies): a vi.spyOn (or vi.mock, vi.stubEnv, fake timers) in a test file in
// tests/orchestrator/lib/__tests__ moves every test in it to the E2E fork pool (scripts/test-pools.mjs UNIT_SIGNS). The
// repo's own lint catches it: eslint-rules/no-spawn-in-unit-tests.mjs, wired in eslint.config.js at error level. Seen
// 4 times in the local gates (BATCH-S23, AUD-B5-3, AUD-B4-4, PUSH-CHAT-1, 17.12, signature b28fd152f0fd): each track
// fixed it alone, and the lint gate stopped it every time before a merge.
//
// INSP-46 pins the same rule for a process start; this gate pins the spy and mock signs and the fix that keeps the test
// a unit test: pass the dependency in (an fsImpl or a callback), never patch a module. Known limit (KS-S41 finding): the
// rule reads the raw text, so a spy word in a comment is red in lint although the pool split (codeOnly) ignores it.
//
// In process (the ESLint class, lintText on a path that need not exist): no process, no file written.
// Run: node --test tests/guards/insp-53.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { UNIT_SIGNS } from '../../scripts/test-pools.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIRS = ['tests/orchestrator/lib/__tests__'];
const RULE = 'test-level/no-spawn-in-unit-tests';
const eslint = new ESLint({ cwd: REPO });

// The fix: the dependency passed in, so the test stays in the unit pool.
const FIXED = [
  "import { describe, expect, it } from 'vitest';",
  "import fs from 'node:fs';",
  '',
  'const save = (file, text, fsImpl = fs) => fsImpl.writeFileSync(file, text);',
  '',
  "describe('save', () => {",
  "  it('writes through the injected fs', () => {",
  '    const calls = [];',
  '    save(\'a.json\', \'{}\', { ...fs, writeFileSync: (...a) => calls.push(a) });',
  "    expect(calls).toEqual([['a.json', '{}']]);",
  '  });',
  '});',
  '',
].join('\n');
// The failure: the same test written with a spy on the real module.
const REPRO = FIXED.replace("import { describe, expect, it } from 'vitest';", "import { describe, expect, it, vi } from 'vitest';").replace(
  "    save('a.json', '{}', { ...fs, writeFileSync: (...a) => calls.push(a) });",
  "    vi.spyOn(fs, 'writeFileSync').mockImplementation((...a) => calls.push(a));\n    save('a.json', '{}');",
);
// Each line, and the UNIT_SIGNS match the rule names in its message.
const SIGNS = [
  ["vi.spyOn(fs, 'readFileSync');", 'vi.spyOn'],
  ["vi.mock('node:fs');", 'vi.mock'],
  ["vi.stubEnv('X', '1');", 'vi.stubEnv'],
  ['vi.useFakeTimers();', 'useFakeTimers'],
];
const withSign = (sign) => FIXED.replace("import { describe, expect, it } from 'vitest';", `import { describe, expect, it, vi } from 'vitest';\n${sign}`);

async function errorsOf(text, dir, name, linter = eslint) {
  const [res] = await linter.lintText(text, { filePath: path.join(REPO, dir, name) });
  return res.messages.filter((m) => m.ruleId === RULE && m.severity === 2);
}

test('red: a vi.spyOn in a lib unit test is a lint error in the repo config', async () => {
  assert.notEqual(REPRO, FIXED, 'the reproduction must differ from the fix');
  for (const dir of DIRS) {
    const errs = await errorsOf(REPRO, dir, 'insp53Repro.test.mjs');
    assert.equal(errs.length, 1, `${dir}: expected one spy error, got ${JSON.stringify(errs)}`);
    assert.match(errs[0].message, /vi\.spyOn moves every test in this file to the E2E fork pool/);
  }
});

test('red: the other spy and mock signs are lint errors too, each named by the rule, and each moves the file in the pool split', async () => {
  // cicd-RV87 (KS-S41 reviewer-tests L3): the rule id, the sign and the message per sign, and the pool split itself.
  assert.equal(UNIT_SIGNS.test(FIXED), false, 'the fix must stay in the unit pool');
  for (const [line, sign] of SIGNS) {
    const text = withSign(line);
    const errs = await errorsOf(text, DIRS[0], 'insp53Repro.test.mjs');
    assert.equal(errs.length, 1, `${line}: expected one error, got ${JSON.stringify(errs)}`);
    assert.equal(errs[0].ruleId, RULE);
    assert.ok(errs[0].message.startsWith(`${sign} moves every test in this file to the E2E fork pool`), `${line}: ${errs[0].message}`);
    assert.equal(UNIT_SIGNS.test(text), true, `${line}: the pool split (scripts/test-pools.mjs UNIT_SIGNS) does not move it`);
  }
});

// cicd-RV87 (KS-S41 reviewer-gap L1): what the gate protects against is the rule dropped or lowered to warn. The repo
// config must hold it at error for the lib tests, and the same lint with the rule at warn or off finds no error, so the
// red tests above go red the day the config lowers it.
test('red: the repo config holds the rule at error; at warn or off the reproduction gives no error', async () => {
  const cfg = await eslint.calculateConfigForFile(path.join(REPO, DIRS[0], 'insp53Repro.test.mjs'));
  const level = [].concat(cfg?.rules?.[RULE] ?? [0])[0];
  assert.ok(level === 2 || level === 'error', `the rule is at ${JSON.stringify(level)} in eslint.config.js, not error`);
  for (const lowered of ['warn', 'off']) {
    const weak = new ESLint({ cwd: REPO, overrideConfig: [{ files: [`${DIRS[0]}/**`], rules: { [RULE]: lowered } }] });
    assert.deepEqual(await errorsOf(REPRO, DIRS[0], 'insp53Repro.test.mjs', weak), [], `${lowered}: the lowered rule still gives an error`);
  }
});

test('green: the injected dependency passes, and so does a spy in a file marked as an E2E file', async () => {
  for (const dir of DIRS) assert.deepEqual(await errorsOf(FIXED, dir, 'insp53Repro.test.mjs'), []);
  const marked = `/* e2e-ok: spies on the real fs module */\n${REPRO}`;
  assert.deepEqual(await errorsOf(marked, DIRS[0], 'insp53ReproE2e.test.mjs'), []);
});

