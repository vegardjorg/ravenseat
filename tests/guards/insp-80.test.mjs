// Gate INSP-80 (local eslint, signature 495bb16326b0): "from '../../__tests__/helpers/ moves every test in this file to
// the E2E fork pool" went red in 4 tasks (15.12 to 22.12). Each track wrote a new lib test file and imported a shared
// helper from tests/orchestrator/__tests__/helpers/. Those helpers start processes and build queues, so the pool split
// puts every file that imports one in the E2E pool. The rule is right and `npm run lint` is already registered for this
// signature (INSP-43); INSP-46 and INSP-69 pin its other forms, none pinned the helper import. This file does, on the
// real rule: red on the import in each form, green on the ways out.
// Not caught: a helper re-exported through a file outside helpers/, fixtures/ and redteam/.
//
// Pure: ESLint's Linter in memory, no process, no file written. Run: node --test tests/guards/insp-80.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Linter } from 'eslint';
import { BASELINE, configs, REPO_ROOT } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const LIB = path.join(REPO_ROOT, 'tests', 'orchestrator', 'lib', '__tests__');
const HELPER = '../../__tests__/helpers/queueRepo';
const HEAD = "import { it, expect } from 'vitest';\n";
const CASE = "it('reads a row', () => { expect(row().id).toBe('A-1'); });\n";
const IMPORTED = `${HEAD}import { row } from '${HELPER}';\n${CASE}`;

/** The rule's messages for a lib test file with this name and text, through the flat config the repo uses. */
const lint = (name, text) =>
  new Linter({ cwd: REPO_ROOT })
    .verify(text, configs, { filename: path.join(LIB, name) })
    .filter((m) => m.ruleId === 'test-level/no-spawn-in-unit-tests');

test('red: a helper import in a new lib test file is an error on its line, and the message names both ways out', () => {
  const out = lint('rowsInsp80.test.ts', IMPORTED);
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.equal(out[0].severity, 2);
  assert.equal(out[0].line, 2);
  assert.match(out[0].message, /^from '\.\.\/\.\.\/__tests__\/helpers\/ moves every test in this file to the E2E fork pool/);
  assert.match(out[0].message, /move the test that needs it to an E2E test file, or mark this file \/\* e2e-ok: <reason> \*\//);
});

test('red: require and a dynamic import of a helper count too', () => {
  for (const load of [`const { row } = require('${HELPER}');\n`, `const { row } = await import('${HELPER}');\n`])
    assert.equal(lint('rowsInsp80.test.ts', HEAD + load + CASE).length, 1, load);
});

test('green: the small helper written in the file, an existing E2E file, or the e2e-ok mark', () => {
  assert.deepEqual(lint('rowsInsp80.test.ts', `${HEAD}const row = () => ({ id: 'A-1' });\n${CASE}`), []);
  assert.ok(BASELINE.includes('queueFocus.test.ts'));
  assert.deepEqual(lint('queueFocus.test.ts', IMPORTED), []);
  assert.deepEqual(lint('rowsInsp80.test.ts', `/* e2e-ok: needs a queue repo */\n${IMPORTED}`), []);
});

test('green (near misses): the import named in a comment, and a module with helper in its name', () => {
  assert.deepEqual(lint('rowsInsp80.test.ts', `// was: import { row } from '${HELPER}';\n${HEAD}const row = () => ({ id: 'A-1' });\n${CASE}`), []);
  assert.deepEqual(lint('rowsInsp80.test.ts', `${HEAD}import { row } from '../../../../plugin/scripts/orchestrator/lib/helperFiles.js';\n${CASE}`), []);
});
