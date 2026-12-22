// testLintPack.test.mjs: the test-code lint rules of LINT-PACK-TESTS-1 in eslint.config.js, run through the repo's own
// flat config on a source text with a real path (so the file globs and the wiring are tested too). No process is started.
// T2 no-self-skipping-tests, T4 no-cjs-export-mutation-in-unit-tests, T5 hook-telemetry-isolation. T1, T3 and T6 are
// rules of eslint-rules/test-hygiene.mjs (testHygieneLint.test.ts); here only that this config turns them on.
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

/** Code strings write `name@(` and `sk@ip`, so no scan of this file's own text takes them for real starts or skips. */
const code = (s) => s.replace(/@/g, '');
/** The [line, message start] of each hit of one rule for `src` linted as the repo file `rel`. */
const hits = (src, rel, ruleId) => linter.verify(code(src), config, path.join(REPO, rel)).filter((m) => m.ruleId === ruleId);
const lines = (src, rel, ruleId) => hits(src, rel, ruleId).map((m) => m.line);
const UNIT = 'tests/orchestrator/lib/__tests__/example.test.ts';
const E2E = 'tests/orchestrator/__tests__/example.test.ts';
const GUARD = 'tests/guards/example.test.mjs';

describe('T2 no-self-skipping-tests', () => {
  const T2 = 'test-pack/no-self-skipping-tests';
  it('fails on a runIf, skipIf or skip without a platform check, in .ts and .mjs tests', () => {
    expect(lines("describe.run@If(wired)('x', () => {});", UNIT, T2)).toEqual([1]);
    expect(lines("it.concurrent.sk@ipIf(!tool)('x', () => {});\nit.sk@ip('y', () => {});", GUARD, T2)).toEqual([1, 2]);
    expect(lines("it('x', (ctx) => {\n  if (!tool) ctx.sk@ip();\n});", E2E, T2)).toEqual([2]);
    expect(lines('const maybe = tool ? it : it.sk@ip;', UNIT, T2)).toEqual([1]);
  });
  it('fails on a node:test skip or todo option that is not false', () => {
    expect(lines("test('x', { to@do: OPEN ?? false }, () => {});", GUARD, T2)).toEqual([1]);
    expect(lines("test('x', { timeout: 5, sk@ip: !tool }, () => {});\ntest('y', { sk@ip }, () => {});", GUARD, T2)).toEqual([1, 2]);
  });
  it('passes a platform check, also through a const', () => {
    expect(lines("it.run@If(process.platform === 'win32')('x', () => {});", UNIT, T2)).toEqual([]);
    expect(lines("const WIN = process.platform === 'win32';\nit.sk@ipIf(!WIN)('x', () => {});\ntest('y', { sk@ip: WIN }, () => {});", GUARD, T2)).toEqual([]);
  });
  it('passes a marker with a reason on the line or the line before, never one without a reason', () => {
    expect(lines("// skip-ok: an optional tool\nit.sk@ipIf(!tool)('x', () => {});", UNIT, T2)).toEqual([]);
    expect(lines("it.sk@ipIf(!tool)('x', () => {}); /* skip-ok: an optional tool */", UNIT, T2)).toEqual([]);
    expect(lines("// skip-ok:\nit.sk@ipIf(!tool)('x', () => {});\n/* skip-ok: */ it.sk@ip('y', () => {});", UNIT, T2)).toEqual([2, 3]);
  });
  it('passes skip as data: another object, a body, a string, a comment, false', () => {
    expect(lines("it('x', () => {\n  expect(f({ sk@ip: true })).toEqual({ sk@ip: false, why: 'z' });\n});", UNIT, T2)).toEqual([]);
    expect(lines("// it.sk@ip('x')\nconst s = \"it.sk@ip('x')\";\nreader.sk@ip(4);", UNIT, T2)).toEqual([]);
    expect(lines("test('x', { sk@ip: false }, () => {});\nit.to@do('later');", GUARD, T2)).toEqual([]);
  });
});

describe('T4 no-cjs-export-mutation-in-unit-tests', () => {
  const T4 = 'test-pack/no-cjs-export-mutation-in-unit-tests';
  const HEAD = "import { it } from 'vitest';\nconst QG = require('../queueGit.js') as any;\n";
  it('fails on an export replaced and never put back, or only in afterAll', () => {
    const bad = hits(`${HEAD}it('x', () => {\n  QG.makeGit = () => stub;\n});`, UNIT, T4);
    expect(bad.map((m) => [m.line, m.message.slice(0, 22)])).toEqual([[4, 'QG.makeGit is replaced']]);
    expect(lines(`${HEAD}beforeAll(() => { QG.makeGit = stub; });\nafterAll(() => { QG.makeGit = saved; });`, UNIT, T4)).toEqual([3, 4]);
    // a cast, a namespace import and a require inside a test
    expect(lines("import * as FW from '../fold.js';\n(FW as any).allowed = no;\nit('x', () => {\n  const M = require('../m.js');\n  M.f = no;\n});", UNIT, T4)).toEqual([2, 5]);
  });
  it('fails when the restore is of another export, or comes before the write', () => {
    expect(lines(`${HEAD}it('x', () => {\n  QG.a = no;\n  try { run(); } finally { QG.b = saved; }\n});`, UNIT, T4)).toEqual([4]);
    expect(lines(`${HEAD}it('x', () => {\n  try { run(); } finally { QG.a = saved; }\n  QG.a = no;\n});`, UNIT, T4)).toEqual([5]);
  });
  it('passes with a restore in a finally or afterEach, or a marker', () => {
    expect(lines(`${HEAD}it('x', () => {\n  QG.a = no;\n  try { run(); } finally { QG.a = saved; }\n});`, UNIT, T4)).toEqual([]);
    expect(lines(`${HEAD}it('x', () => {\n  try { QG.a = 3; run(); } finally { Object.assign(QG, saved); }\n});`, UNIT, T4)).toEqual([]);
    expect(lines(`${HEAD}afterEach(() => { QG.a = saved; });\nit('x', () => { QG.a = no; });`, UNIT, T4)).toEqual([]);
    expect(lines(`${HEAD}// cjs-mutation-ok: a counter this file owns\nQG.count = 0;`, UNIT, T4)).toEqual([]);
  });
  it('passes a read, a compare, an object of the file, and a file in the isolated e2e pool', () => {
    expect(lines(`${HEAD}const own = {};\nown.a = 1;\nif (QG.a === 1 || QG.b == 2) run();\nconst f = QG.a;`, UNIT, T4)).toEqual([]);
    expect(lines(`${HEAD}QG.a = no;`, E2E, T4)).toEqual([]);
  });
});

describe('T5 hook-telemetry-isolation', () => {
  const T5 = 'test-pack/hook-telemetry-isolation';
  const HOOK = "const HOOK = path.join(ORCH, 'hook-push-guard.mjs');\n";
  it('fails on a started hook with no data folder of its own, once per file', () => {
    expect(lines(`${HOOK}spawnSync@(process.execPath, [HOOK], { input });`, E2E, T5)).toEqual([1]);
    expect(lines(`${HOOK}runNode@(HOOK, [], { env: { ...process.env } });\nconst other = 'hook-time.mjs';`, GUARD, T5)).toEqual([1]);
    // read or deleted is not given
    expect(lines(`${HOOK}delete env.QUEUE_ROOT;\nif (env.QUEUE_ROOT === 'x') run();\nspawnSync@(node, [HOOK], { env });`, E2E, T5)).toEqual([1]);
    expect(lines(`${HOOK}// QUEUE_ROOT: tmp\nspawnSync@(node, [HOOK], { env });`, E2E, T5)).toEqual([1]);
  });
  it('passes when the file names a place, builds its project with a helper that does, or says why', () => {
    for (const set of ['const env = { QUEUE_ROOT: tmp };', "const env = { 'QUEUE_FOLDER': tmp };", 'env.QUEUE_TIME_LOG = log;', "env['QUEUE_ROOT'] = tmp;"])
      expect(lines(`${HOOK}${set}\nspawnSync@(node, [HOOK], { env });`, E2E, T5), set).toEqual([]);
    expect(lines(`import { project } from './project';\n${HOOK}spawnSync@(node, [HOOK], { env: p.env });`, 'tests/orchestrator/__tests__/redteam/example.test.ts', T5)).toEqual([]);
    expect(lines(`// hook-env-ok: its cwd is a temp project\n${HOOK}spawnSync@(node, [HOOK], { cwd });`, E2E, T5)).toEqual([]);
  });
  it('passes a hook that is imported or only named, and a file that starts no process', () => {
    expect(lines("const m = await import('../hook-time.mjs');\nspawnSync@('git', ['init']);", E2E, T5)).toEqual([]);
    expect(lines("// the 'hook-time.mjs' file\nspawnSync@('git', ['init']);", E2E, T5)).toEqual([]);
    expect(lines(`${HOOK}read(HOOK);`, E2E, T5)).toEqual([]);
  });
});

describe('T1, T3 and T6: the test-hygiene rules are on in this config', () => {
  it.each([
    ['test-hygiene/mkdtemp-cleanup', "const d = fs.mkdtempSync('x');", "const d = fs.mkdtempSync('x');\nafterAll(() => fs.rmSync(d));"],
    ['test-hygiene/no-strip-node-options', "const env = { ...e, NODE_@OPTIONS: '' };", "// node-options-ok: measures without it\nconst env = { ...e, NODE_@OPTIONS: '' };"],
    ['test-hygiene/bare-pid-alive', 'process.kill(pid, 0);', 'holderAlive(holder);'],
  ])('%s fails the bad sample and passes the good one', (rule, bad, good) => {
    expect(lines(bad, E2E, rule)).toEqual([1]);
    expect(lines(good, E2E, rule)).toEqual([]);
  });
});
