// Gate INSP-73 (signature b28fd152f0fd, the same as INSP-53): a vi.spyOn in a lib unit test. The rule and its level are
// pinned in insp-46.test.mjs, on .mjs names only. Most lib tests are .ts, and eslint.config.js ignores every .ts file
// first and brings tests/**/*.ts back in a later block: without that block a spy in a .ts test is never linted. This
// file pins that path: red on the spy in a .test.ts, green on the injected dependency.
//
// In process (the ESLint class, lintText on a path that need not exist): no process, no file written.
// Run: node --test tests/guards/insp-73.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(REPO, 'tests/orchestrator/lib/__tests__/insp73Repro.test.ts');
const RULE = 'test-level/no-spawn-in-unit-tests';

const testFile = (body) =>
  [
    "import { expect, it, vi } from 'vitest';",
    "import fs from 'node:fs';",
    'const save = (file: string, text: string, fsImpl: any = fs) => fsImpl.writeFileSync(file, text);',
    "it('writes', () => {",
    '  const write = vi.fn();',
    ...body,
    "  expect(write).toHaveBeenCalledWith('a.json', '{}');",
    '});',
    '',
  ].join('\n');
const SPY = testFile(["  vi.spyOn(fs, 'writeFileSync').mockImplementation(write);", "  save('a.json', '{}');"]);
const FIXED = testFile(["  save('a.json', '{}', { writeFileSync: write });"]);

async function lint(text, options = {}) {
  const [res] = await new ESLint({ cwd: REPO, ...options }).lintText(text, { filePath: FILE });
  return res.messages;
}
const errorsOf = (messages) => messages.filter((m) => m.ruleId === RULE && m.severity === 2);

test('INSP-73 red: a vi.spyOn in a .ts lib unit test is a lint error in the repo config', async () => {
  const errs = errorsOf(await lint(SPY));
  assert.equal(errs.length, 1, `expected one spy error, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /^vi\.spyOn moves every test in this file to the E2E fork pool/);
});

test('INSP-73 green: the dependency passed in has no lint message at all (so the file is linted, not ignored)', async () => {
  assert.deepEqual(await lint(FIXED), []);
});

test('INSP-73: with .ts tests ignored again the same spy gives no error, so the red test above would fail', async () => {
  assert.deepEqual(errorsOf(await lint(SPY, { overrideConfig: [{ ignores: ['tests/**/*.ts'] }] })), []);
});
