// Gates on the repo's own eslint.config.js, one ESLint start for all: INSP-46, INSP-53 and INSP-63 (test level), and at
// the end INSP-47 (a raw rename) and INSP-58 (irregular whitespace), merged here from files of their own that each started
// ESLint again (TEST-JSDOM-CONSOL-1, test audit 18.12).
//
// INSP-46, INSP-53 and INSP-63: one rule, eslint-rules/no-spawn-in-unit-tests.mjs, wired in
// eslint.config.js at error level, keeps a test file in tests/orchestrator/lib/__tests__ out of the E2E fork pool
// (scripts/test-pools.mjs UNIT_SIGNS). TEST-CONSOLIDATE-1 (test audit 18.12) merged the three gate files that each
// started their own ESLint for the same rule: one shared ESLint instance now serves them.
//
// INSP-46 (process start): a test file that imports node:child_process (or starts a process). Seen twice in the local
// gates (BATCH-S20, GATE-AUTO-DEFER, 15.-16.12, signature f55d08551d95): each track fixed it alone, and the lint gate
// stopped it both times before a merge.
//
// INSP-53 (spies): a vi.spyOn (or vi.mock, vi.stubEnv, fake timers). Seen 4 times in the local gates (BATCH-S23,
// AUD-B5-3, AUD-B4-4, PUSH-CHAT-1, 17.12, signature b28fd152f0fd). The fix that keeps the test a unit test: pass the
// dependency in (an fsImpl or a callback), never patch a module. Known limit (KS-S41 finding): the rule reads the raw
// text, so a spy word in a comment is red in lint although the pool split (codeOnly) ignores it.
//
// INSP-63 (jsdom, signature 99351f86159f): "@vitest-environment jsdom moves every test in this file to the E2E fork
// pool" went red 8 times in 7 tasks (UXD-6, UXD-4, UXD-2, UXD-3, UX-1 and more, 16.12 to 17.12). Each board UI track
// wrote a DOM test into a new or unit-pool file and met the rule at its precheck. Pinned on the real rule (as
// eslint.config.js loads it): red on a jsdom docblock in a lib test file, green on the same file marked
// /* e2e-ok: <reason> */, and the message names both ways out.
//
// The rule itself has its RuleTester file (eslint-rules/no-spawn-in-unit-tests.test.mjs). These gates pin what that
// file does not see: the repo's real eslint.config.js lints a lib unit test with the rule as an error, so the red
// stays in `npm run lint` (gates.quick and the precheck), and the fixes the error message names pass.
//
// In process (the ESLint class, lintText on a path that need not exist; ESLint's Linter in memory): no process, no
// file written.
// Run: node --test tests/guards/insp-46.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import { UNIT_SIGNS } from '../../scripts/test-pools.mjs';
import { configs, REPO_ROOT } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = 'tests/orchestrator/lib/__tests__';
const RULE = 'test-level/no-spawn-in-unit-tests';
const PLUGIN_LIB = 'plugin/scripts/orchestrator/lib';
const RENAME_RULE = 'local/no-direct-tmp-rename';
const SPACE_RULE = 'no-irregular-whitespace';
const eslint = new ESLint({ cwd: REPO });

/** The rule's errors (RULE, or the one given) for a file with this text at LIB/name (or dir/name), through the repo's eslint.config.js. */
async function errorsOf(text, name, dir = LIB, linter = eslint, rule = RULE) {
  const [res] = await linter.lintText(text, { filePath: path.join(REPO, dir, name) });
  return res.messages.filter((m) => m.ruleId === rule && m.severity === 2);
}

/** Is the rule at error level for this lib test file name in the repo config? */
async function ruleIsError(name) {
  const cfg = await eslint.calculateConfigForFile(path.join(REPO, LIB, name));
  const level = [].concat(cfg?.rules?.[RULE] ?? [0])[0];
  return { ok: level === 2 || level === 'error', level };
}

// ---------------------------------------------------------------------------------------------------------------------
// INSP-46: a process start
// ---------------------------------------------------------------------------------------------------------------------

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

test('INSP-46 red: a child_process import and a spawn call in a lib unit test are lint errors in the repo config', async () => {
  const errs = await errorsOf(REPRO, 'insp46Repro.test.mjs');
  assert.ok(errs.length >= 2, `expected the import and the call, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /moves every test in this file to the E2E fork pool/);
});

test('INSP-46 green: the pure unit file, and the process test marked as an E2E file, pass', async () => {
  assert.deepEqual(await errorsOf(PURE, 'insp46Repro.test.mjs'), []);
  const marked = `/* e2e-ok: starts node to read its version */\n${REPRO}`;
  assert.deepEqual(await errorsOf(marked, 'insp46ReproE2e.test.mjs'), []);
});

test('INSP-46: the rule is an error (not a warning) for every lib test file in eslint.config.js', async () => {
  const { ok, level } = await ruleIsError('insp46Repro.test.mjs');
  assert.ok(ok, `got ${JSON.stringify(level)}`);
});

// ---------------------------------------------------------------------------------------------------------------------
// INSP-53: spies and mocks
// ---------------------------------------------------------------------------------------------------------------------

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
const SPY = FIXED.replace("import { describe, expect, it } from 'vitest';", "import { describe, expect, it, vi } from 'vitest';").replace(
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

test('INSP-53 red: a vi.spyOn in a lib unit test is a lint error in the repo config', async () => {
  assert.notEqual(SPY, FIXED, 'the reproduction must differ from the fix');
  const errs = await errorsOf(SPY, 'insp53Repro.test.mjs');
  assert.equal(errs.length, 1, `expected one spy error, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /vi\.spyOn moves every test in this file to the E2E fork pool/);
});

test('INSP-53 red: the other spy and mock signs are lint errors too, each named by the rule, and each moves the file in the pool split', async () => {
  // cicd-RV87 (KS-S41 reviewer-tests L3): the rule id, the sign and the message per sign, and the pool split itself.
  assert.equal(UNIT_SIGNS.test(FIXED), false, 'the fix must stay in the unit pool');
  for (const [line, sign] of SIGNS) {
    const text = withSign(line);
    const errs = await errorsOf(text, 'insp53Repro.test.mjs');
    assert.equal(errs.length, 1, `${line}: expected one error, got ${JSON.stringify(errs)}`);
    assert.equal(errs[0].ruleId, RULE);
    assert.ok(errs[0].message.startsWith(`${sign} moves every test in this file to the E2E fork pool`), `${line}: ${errs[0].message}`);
    assert.equal(UNIT_SIGNS.test(text), true, `${line}: the pool split (scripts/test-pools.mjs UNIT_SIGNS) does not move it`);
  }
});

// cicd-RV87 (KS-S41 reviewer-gap L1): what the gate protects against is the rule dropped or lowered to warn. The repo
// config must hold it at error for the lib tests, and the same lint with the rule at warn or off finds no error, so the
// red tests above go red the day the config lowers it.
test('INSP-53 red: the repo config holds the rule at error; at warn or off the reproduction gives no error', async () => {
  const { ok, level } = await ruleIsError('insp53Repro.test.mjs');
  assert.ok(ok, `the rule is at ${JSON.stringify(level)} in eslint.config.js, not error`);
  for (const lowered of ['warn', 'off']) {
    const weak = new ESLint({ cwd: REPO, overrideConfig: [{ files: [`${LIB}/**`], rules: { [RULE]: lowered } }] });
    assert.deepEqual(await errorsOf(SPY, 'insp53Repro.test.mjs', LIB, weak), [], `${lowered}: the lowered rule still gives an error`);
  }
});

test('INSP-53 green: the injected dependency passes, and so does a spy in a file marked as an E2E file', async () => {
  assert.deepEqual(await errorsOf(FIXED, 'insp53Repro.test.mjs'), []);
  const marked = `/* e2e-ok: spies on the real fs module */\n${SPY}`;
  assert.deepEqual(await errorsOf(marked, 'insp53ReproE2e.test.mjs'), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// INSP-63: a jsdom docblock
// ---------------------------------------------------------------------------------------------------------------------

const DOM_FILE = path.join(REPO_ROOT, 'tests', 'orchestrator', 'lib', '__tests__', 'queueBoardInsp63.test.ts');
const DOM_BODY = "import { it, expect } from 'vitest';\nit('draws', () => { expect(document.body).toBeTruthy(); });\n";

/** The rule's messages for a lib test file with this text, through the flat config the repo uses. */
function lintDom(text) {
  const linter = new Linter({ cwd: REPO_ROOT });
  return linter.verify(text, configs, { filename: DOM_FILE }).filter((m) => m.ruleId === RULE);
}

test('INSP-63 red: a jsdom docblock in a lib test file fails the lint, and the message names both ways out', () => {
  const out = lintDom(`/**\n * @vitest-environment jsdom\n */\n${DOM_BODY}`);
  assert.equal(out.length, 1, JSON.stringify(out));
  assert.equal(out[0].severity, 2, 'an error, so the precheck stops');
  assert.match(out[0].message, /@vitest-environment jsdom moves every test in this file to the E2E fork pool/);
  assert.match(out[0].message, /E2E test file/);
  assert.match(out[0].message, /\/\* e2e-ok: <reason> \*\//);
});

test('INSP-63 green: the same DOM test marked e2e-ok passes, and a pure file needs no mark', () => {
  assert.deepEqual(lintDom(`/* e2e-ok: board DOM test under jsdom */\n/**\n * @vitest-environment jsdom\n */\n${DOM_BODY}`), []);
  assert.deepEqual(lintDom(DOM_BODY), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// INSP-47: a raw rename
// ---------------------------------------------------------------------------------------------------------------------
// INSP-47 (a raw rename): a raw fs.renameSync in plugin source fails on Windows while a reader holds the target
// (EPERM); lib/stateFile.js renameWithRetry retries it. The repo's own lint catches it: eslint-rules/no-direct-tmp-rename.js
// (message id 'raw'), wired in eslint.config.js at error level with the allow list
// tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json. Seen twice in the local gates (STALL-WAKE-1, KS-S22,
// 16.12, signature 70cfefc9687b): each track fixed it alone, and the lint gate stopped it both times before a merge.
//
// This gate pins what keeps that red in `npm run lint` (gates.quick and the precheck): the repo's real eslint.config.js
// lints a plugin lib file with the rule as an error, a raw renameSync there is red, and the fix the message names
// (renameWithRetry) is green. A change that drops the rule, lowers it to a warning or narrows its files is red here.

// The failure: a state file written next to its target and moved in with a raw renameSync.
const RAW_RENAME = [
  "'use strict';",
  "const fs = require('node:fs');",
  '',
  '/** Writes the state next to its file and moves it in. */',
  'function save(file, text) {',
  "  fs.writeFileSync(`${file}.next`, text);",
  "  fs.renameSync(`${file}.next`, file);",
  '}',
  '',
  'module.exports = { save };',
  '',
].join('\n');
// The fix the message names: the same move through lib/stateFile.js renameWithRetry.
const RETRIED = RAW_RENAME.replace("const fs = require('node:fs');", "const fs = require('node:fs');\nconst { renameWithRetry } = require('./stateFile.js');").replace(
  'fs.renameSync(`${file}.next`, file);',
  'renameWithRetry(`${file}.next`, file);',
);

test('INSP-47 red: a raw renameSync in a plugin lib file is a lint error in the repo config', async () => {
  const errs = await errorsOf(RAW_RENAME, 'insp47Repro.js', PLUGIN_LIB, eslint, RENAME_RULE);
  assert.equal(errs.length, 1, `expected one raw-rename error, got ${JSON.stringify(errs)}`);
  assert.match(errs[0].message, /A raw renameSync fails on Windows while a reader holds the target \(EPERM\)/);
});

test('INSP-47 green: the same move through renameWithRetry passes', async () => {
  assert.deepEqual(await errorsOf(RETRIED, 'insp47Repro.js', PLUGIN_LIB, eslint, RENAME_RULE), []);
});

test('INSP-47: the rule is an error (not a warning) for plugin lib and cli files in eslint.config.js', async () => {
  for (const file of [path.join(REPO, PLUGIN_LIB, 'insp47Repro.js'), path.join(REPO, 'plugin/scripts/orchestrator/cli', 'insp47Repro.mjs')]) {
    const cfg = await eslint.calculateConfigForFile(file);
    const level = cfg.rules?.[RENAME_RULE];
    const first = Array.isArray(level) ? level[0] : level;
    assert.ok(first === 2 || first === 'error', `${file}: got ${JSON.stringify(level)}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// INSP-58: irregular whitespace
// ---------------------------------------------------------------------------------------------------------------------
// INSP-58 (irregular whitespace, signature 91c65fe62cd0): a literal invisible character in source (a U+FEFF BOM
// in a regex that strips one, a no-break space in a comment or a template) is red in npm run lint (ESLint
// no-irregular-whitespace). Seen 7 times in 6 tasks, 16.12 to 17.12 (B7-BOM-SETUP-SAFETY, B7-SETTINGS-PRUNE-PERMS,
// B7-TIDY-SWEEP-SAFE, AUD-B4-1, FRICTION-SMALL-1), after G-19 (INSP-31) and G-39 (INSP-51) already recorded the lint
// gate: the gate stops it every time, the cost is the fix round. The guard chosen is an instruction line (in the KS-S49
// report): write such a character as its escape (backslash u FEFF, backslash u 00A0) or String.fromCharCode, never
// literally. Why it recurs: a Write or Edit tool input is JSON, so a single-backslash escape typed there arrives in the
// file as the character itself (KS-S49 did it in this very comment); type the backslash twice. This file pins that the
// repo's lint config keeps the rule at error without a skip, so the instruction and the gate agree.

// TEST-SPEED-CLEAN-1: the lintText runs of a literal BOM and no-break space (red) and their escapes (green) were removed:
// they tested ESLint's own built-in rule, not this repo. What is the repo's own choice is pinned below: the rule is at
// error for plugin code, and none of its skip options lets the three literal forms (in a regex, a comment, a template)
// through.
test('INSP-58: the rule is at error for plugin code in eslint.config.js, with no skip for comments, templates or regexes', async () => {
  const cfg = await eslint.calculateConfigForFile(path.join(REPO, PLUGIN_LIB, 'insp58Repro.js'));
  const [level, opts = {}] = [].concat(cfg?.rules?.[SPACE_RULE] ?? [0]);
  assert.ok(level === 2 || level === 'error', `${SPACE_RULE} is at ${JSON.stringify(level)}, not error`);
  for (const skip of ['skipComments', 'skipTemplates', 'skipRegExps'])
    assert.notEqual(opts[skip], true, `${SPACE_RULE} has ${skip}: a literal invisible character there would pass lint`);
});
