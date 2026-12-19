// eslintProdRules.test.mjs: the production lint checks of LINT-PACK-PROD-1 in eslint.config.js, run through the repo's
// own flat config on a source text with a real path (so the file globs are tested too). No process is started.
// G1 DETACHED_HIDE rejects windowsHide: false; P1 GIT_PROMPT_GCM; P3 prod-rules/positional-covers-value-flags.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Linter } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
let config;
const linter = new Linter({ cwd: REPO });
beforeAll(async () => {
  config = await require('../../eslint.config.js');
});

/** A call is written `name@(` so the test-pool split does not read this pure file as one that starts processes. */
const js = (s) => s.replace(/@\(/g, '(');
/** The messages of one rule for `code` linted as the repo file `rel`. */
function hits(code, rel, ruleId) {
  return linter.verify(js(code), config, path.join(REPO, rel)).filter((m) => m.ruleId === ruleId);
}
const LIB = 'plugin/scripts/orchestrator/lib/x.js';
const SCRIPT = 'scripts/x.mjs';
const CLI = 'plugin/scripts/orchestrator/cli/x.mjs';
const RS = 'no-restricted-syntax';

describe('G1: a detached start with windowsHide: false', () => {
  it('fails like a missing windowsHide, in the plugin and the repo scripts', () => {
    for (const rel of [LIB, SCRIPT]) {
      const bad = hits("spawn@('node', [f], { detached: true, windowsHide: false });\n", rel, RS);
      expect(bad.map((m) => m.message.slice(0, 40))).toEqual(['A detached start without windowsHide (or']);
      expect(hits("spawn@('node', [f], { detached: true });\n", rel, RS)).toHaveLength(1);
    }
  });
  it('passes with windowsHide: true, through hiddenStart, or a non-detached start', () => {
    expect(hits("spawn@('node', [f], { detached: true, windowsHide: true });\n", LIB, RS)).toEqual([]);
    expect(hits("spawn@('node', [f], hiddenStart({ detached: true }));\n", LIB, RS)).toEqual([]);
    expect(hits("spawn@('node', [f], { detached: false, windowsHide: false });\n", LIB, RS)).toEqual([]);
  });
});

describe('P1: GIT_TERMINAL_PROMPT needs GCM_INTERACTIVE', () => {
  it('fails on an env object that sets only GIT_TERMINAL_PROMPT (name or string key)', () => {
    for (const rel of [LIB, SCRIPT, CLI]) {
      const bad = hits("const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };\n", rel, RS);
      expect(bad.map((m) => m.message.slice(0, 50))).toEqual(['GIT_TERMINAL_PROMPT without GCM_INTERACTIVE: Git C']);
    }
    expect(hits("const env = { 'GIT_TERMINAL_PROMPT': '0' };\n", LIB, RS)).toHaveLength(1);
  });
  it('passes with both keys, and on other objects', () => {
    expect(hits("const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };\n", LIB, RS)).toEqual([]);
    expect(hits("const env = { 'GCM_INTERACTIVE': 'never', GIT_TERMINAL_PROMPT: '0' };\n", SCRIPT, RS)).toEqual([]);
    expect(hits("const env = { GH_PROMPT_DISABLED: '1' };\n", LIB, RS)).toEqual([]);
  });
});

describe('P3: positional(...) covers the value flags its block reads', () => {
  const P3 = 'prod-rules/positional-covers-value-flags';
  const HEAD = "import { positional, val, values } from './context.mjs';\n";
  it('fails on a val or values flag missing from the list, naming it', () => {
    const bad = hits(`${HEAD}export function run() {\n  const out = val('--out');\n  const [id] = positional(1, ['--by']);\n  return [id, out, val('--by')];\n}\n`, CLI, P3);
    expect(bad.map((m) => [m.line, m.message.slice(0, 40)])).toEqual([[4, 'positional(...) does not list --out, whi']]);
    expect(hits(`${HEAD}export function run() {\n  const ids = positional(1);\n  return [ids, values('--tag')];\n}\n`, CLI, P3)).toHaveLength(1);
    // a const list read by name
    expect(hits(`${HEAD}const WITH = ['--by'];\nexport function run() {\n  return [positional(1, WITH), val('--file')];\n}\n`, CLI, P3)).toHaveLength(1);
    // in a case of a switch
    expect(hits(`${HEAD}export function run(s) {\n  switch (s) {\n    case 'a':\n      return [positional(2), val('--to')];\n  }\n}\n`, CLI, P3)).toHaveLength(1);
  });
  it('passes when the list covers every flag, or when it cannot be read', () => {
    expect(hits(`${HEAD}export function run() {\n  const out = val('--out');\n  return [positional(1, ['--out']), out];\n}\n`, CLI, P3)).toEqual([]);
    // a list with a spread or a variable that is not a const array: not read
    expect(hits(`${HEAD}export function run(more) {\n  return [positional(1, ['--by', ...more]), val('--x')];\n}\n`, CLI, P3)).toEqual([]);
    expect(hits(`${HEAD}let W = [];\nexport function run() {\n  return [positional(1, W), val('--x')];\n}\n`, CLI, P3)).toEqual([]);
    // a val in a nested function, in another block, or a flag that is no literal: not read
    expect(hits(`${HEAD}export function run() {\n  const f = () => val('--x');\n  return [positional(1), f];\n}\n`, CLI, P3)).toEqual([]);
    expect(hits(`${HEAD}export function run(s) {\n  if (s) {\n    return positional(1);\n  }\n  return val('--x');\n}\n`, CLI, P3)).toEqual([]);
    expect(hits(`${HEAD}export function run(n) {\n  return [positional(1), val(n)];\n}\n`, CLI, P3)).toEqual([]);
  });
  it('runs on cli/ only', () => {
    expect(hits(`${HEAD}export function run() {\n  return [positional(1), val('--x')];\n}\n`, 'plugin/scripts/orchestrator/lib/x.mjs', P3)).toEqual([]);
  });
});
