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
const SIGNS = ["vi.spyOn(fs, 'readFileSync');", "vi.mock('node:fs');", "vi.stubEnv('X', '1');", 'vi.useFakeTimers();'];

async function errorsOf(text, dir, name) {
  const [res] = await eslint.lintText(text, { filePath: path.join(REPO, dir, name) });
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

test('red: the other spy and mock signs are lint errors too', async () => {
  for (const sign of SIGNS) {
    const text = FIXED.replace("import { describe, expect, it } from 'vitest';", `import { describe, expect, it, vi } from 'vitest';\n${sign}`);
    assert.ok((await errorsOf(text, DIRS[0], 'insp53Repro.test.mjs')).length >= 1, `not red: ${sign}`);
  }
});

test('green: the injected dependency passes, and so does a spy in a file marked as an E2E file', async () => {
  for (const dir of DIRS) assert.deepEqual(await errorsOf(FIXED, dir, 'insp53Repro.test.mjs'), []);
  const marked = `/* e2e-ok: spies on the real fs module */\n${REPRO}`;
  assert.deepEqual(await errorsOf(marked, DIRS[0], 'insp53ReproE2e.test.mjs'), []);
});

