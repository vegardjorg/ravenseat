// Gate INSP-63 (local eslint, signature 99351f86159f): "@vitest-environment jsdom moves every test in this file to the
// E2E fork pool" went red 8 times in 7 tasks (UXD-6, UXD-4, UXD-2, UXD-3, UX-1 and more, 16.12 to 17.12). Each board
// UI track wrote a DOM test into a new or unit-pool file under tests/orchestrator/lib/__tests__ and met the rule at its
// precheck. The rule is right (a jsdom file runs in the E2E fork pool), and the lint is already the earliest gate a
// track runs; what made each hit a round of its own was a fix the track had to work out. This file pins the gate and
// the way out on the real rule (eslint-rules/no-spawn-in-unit-tests.mjs, as eslint.config.js loads it): red on a
// minimal reproduction (a jsdom docblock in a lib test file), green on the fixed form (the same file marked
// /* e2e-ok: <reason> */, the form the five tracks ended with), and the message names both ways out.
//
// Pure: ESLint's Linter in memory, no process, no file written.
// Run: node --test tests/guards/insp-63.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Linter } from 'eslint';
import { configs, REPO_ROOT } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const FILE = path.join(REPO_ROOT, 'tests', 'orchestrator', 'lib', '__tests__', 'queueBoardInsp63.test.ts');
const BODY = "import { it, expect } from 'vitest';\nit('draws', () => { expect(document.body).toBeTruthy(); });\n";
const RULE = 'test-level/no-spawn-in-unit-tests';

/** The rule's messages for a lib test file with this text, through the flat config the repo uses. */
function lint(text) {
  const linter = new Linter({ cwd: REPO_ROOT });
  return linter.verify(text, configs, { filename: FILE }).filter((m) => m.ruleId === RULE);
}

test('red: a jsdom docblock in a lib test file fails the lint, and the message names both ways out', () => {
  const out = lint(`/**\n * @vitest-environment jsdom\n */\n${BODY}`);
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.equal(out[0].severity, 2, 'an error, so the precheck stops');
  assert.match(out[0].message, /@vitest-environment jsdom moves every test in this file to the E2E fork pool/);
  assert.match(out[0].message, /E2E test file/);
  assert.match(out[0].message, /\/\* e2e-ok: <reason> \*\//);
});

test('green: the same DOM test marked e2e-ok passes, and a pure file needs no mark', () => {
  assert.deepEqual(lint(`/* e2e-ok: board DOM test under jsdom */\n/**\n * @vitest-environment jsdom\n */\n${BODY}`), []);
  assert.deepEqual(lint(BODY), []);
});
