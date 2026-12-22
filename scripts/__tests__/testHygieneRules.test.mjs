// =============================================================
// testHygieneRules.test.mjs: eslint-rules/test-hygiene.mjs no-strip-node-options and env-restore-guard run through the
// ESLint Linter on code strings (AUDIT-1812C-TESTHYG-1), and the vi.resetModules sign in scripts/test-pools.mjs
// UNIT_SIGNS. Also the newer cases of eslint-rules/client-for-host.mjs (KS-S68). In memory only: no process starts.
// (Here and not next to the rules: eslint-rules/ is a protected folder.)
// =============================================================
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import { HOOK_LIBRARIES, plugin as hostPlugin } from '../../eslint-rules/client-for-host.mjs';
import { nodeOptionsStrips, plugin } from '../../eslint-rules/test-hygiene.mjs';
import { textParser } from '../../eslint-rules/no-spawn-in-unit-tests.mjs';
import { isUnitFile, UNIT_SIGNS } from '../test-pools.mjs';

const linter = new Linter({ configType: 'flat' });

/** The rule's messages for `code` in a file named `filename` (.ts is read as text, as in eslint.config.js). */
function lint(rule, code, filename = 'tests/x.test.mjs') {
  const config = [
    { files: ['**/*.ts'], languageOptions: { parser: textParser } },
    { files: ['**/*.{ts,mjs}'], plugins: { 'test-hygiene': plugin }, rules: { [`test-hygiene/${rule}`]: 'error' } },
  ];
  return linter.verify(code, config, filename).filter((m) => m.ruleId === `test-hygiene/${rule}`);
}
const strips = (code, filename) => lint('no-strip-node-options', code, filename).length;

describe('no-strip-node-options', () => {
  it('finds env.NODE_OPTIONS = \'\' (the \\b after the quotes missed it) and the other empty values', () => {
    expect(strips("const env = {}; env.NODE_OPTIONS = '';")).toBe(1);
    expect(strips('const env = {}; env.NODE_OPTIONS = "";')).toBe(1);
    expect(strips('const env = {}; env.NODE_OPTIONS = ``;')).toBe(1);
    expect(strips('const env = {}; env.NODE_OPTIONS = undefined;')).toBe(1);
    expect(strips("const env = {}; env['NODE_OPTIONS'] = null")).toBe(1);
    expect(strips("const env = {};\nenv.NODE_OPTIONS = ''\nrun(env);")).toBe(1);
  });

  it('finds an object over several lines with no trailing comma, and a quoted key', () => {
    expect(strips("run({\n  ...process.env,\n  NODE_OPTIONS: ''\n});")).toBe(1);
    expect(strips("run({ ...process.env, 'NODE_OPTIONS': undefined });")).toBe(1);
    expect(strips("run({ NODE_OPTIONS: '', X: '1' });")).toBe(1);
  });

  it('reads the name as the value of a ternary as no strip, an object key inside a ternary as one', () => {
    expect(strips("run({ key: on ? 'NODE_OPTIONS' : undefined });")).toBe(0);
    expect(strips("run([on\n  ? 'NODE_OPTIONS'\n  : null, 'X']);")).toBe(0);
    expect(strips("const env = on ? { NODE_OPTIONS: '' } : undefined;")).toBe(1);
    expect(strips("const env = on ? { ...e, 'NODE_OPTIONS': undefined } : e;")).toBe(1);
  });

  it('finds delete, a destructure that drops it and a regex filter', () => {
    expect(strips('const env = {}; delete env.NODE_OPTIONS;')).toBe(1);
    expect(strips("const env = {}; delete env['NODE_OPTIONS'];")).toBe(1);
    expect(strips('const { NODE_OPTIONS: _n, ...rest } = process.env; run(rest);')).toBe(1);
    expect(strips('const { NODE_OPTIONS, ...rest } = process.env; run(rest);')).toBe(1);
    expect(strips('const keep = Object.keys(process.env).filter((k) => !/^(?:VITEST|NODE_OPTIONS$)/.test(k));')).toBe(1);
  });

  it('gives no hit in a comment, a string or a template text, nor for a kept or set value', () => {
    expect(strips("// env.NODE_OPTIONS = '';\n/* { NODE_OPTIONS: '' } */\nconst a = 1;")).toBe(0);
    expect(strips("const s = \"env.NODE_OPTIONS = ''; delete env.NODE_OPTIONS\";")).toBe(0);
    expect(strips("const t = `{ 'NODE_OPTIONS': '' }`;")).toBe(0);
    expect(strips("const c = '// /NODE_OPTIONS/.test(k)';")).toBe(0);
    expect(strips('// keys.filter((k) => !/^NODE_OPTIONS$/.test(k))\nconst a = 1;')).toBe(0);
    expect(strips('/* keys.filter(\n  (k) => !/^NODE_OPTIONS$/.test(k)) */\nconst a = 1;')).toBe(0);
    expect(strips("run({ ...process.env, NODE_OPTIONS: '--require x' });")).toBe(0);
    expect(strips("const env = {}; env.NODE_OPTIONS = '' + extra;")).toBe(0);
    expect(strips('const env = {}; if (env.NODE_OPTIONS === undefined) run();')).toBe(0);
    expect(strips('const env = {}; env.NODE_OPTIONS = undefinedValue;')).toBe(0);
  });

  it('accepts a node-options-ok marker on the line or the line before', () => {
    expect(strips("const env = {};\n/* node-options-ok: measures without the preload */\nenv.NODE_OPTIONS = '';")).toBe(0);
    expect(strips("const env = {}; env.NODE_OPTIONS = ''; // node-options-ok: input to the function")).toBe(0);
  });

  it('reads a .ts test as text the same way', () => {
    expect(strips("const env: Record<string, string> = {};\nenv.NODE_OPTIONS = '';", 'tests/x.test.ts')).toBe(1);
  });

  it('nodeOptionsStrips reports the index of each hit once', () => {
    const text = "x.NODE_OPTIONS = '';\ndelete x.NODE_OPTIONS;";
    expect(nodeOptionsStrips(text).map(([i]) => i)).toEqual([2, text.indexOf('delete')]);
  });
});

describe('client-for-host: the other ways to the default client (KS-S68)', () => {
  const ORCH = 'plugin/scripts/orchestrator';
  /** The message ids for `code` in this plugin file, with this baseline. */
  const ids = (code, file = `${ORCH}/lib/x.js`, baseline = {}) =>
    linter
      .verify(code, [{ files: ['**/*.js'], plugins: { c: hostPlugin }, rules: { 'c/no-bare-client-for': ['error', { baseline }] } }], file)
      .map((m) => m.messageId ?? m.message);

  it('follows clientFor through a renamed parameter, a nested pattern, a string key, a string name and a re-export', () => {
    expect(ids('const f = ({ clientFor: cf }) => cf();')).toEqual(['bare']);
    expect(ids('function f([{ clientFor: cf }]) { return cf(null); }')).toEqual(['bare']);
    expect(ids("const { ['clientFor']: cf } = C; cf();")).toEqual(['bare']);
    expect(ids("Reflect.get(C, 'clientFor')();")).toEqual(['bare']);
    expect(ids("const k = 'clientFor'; C[k]();")).toEqual(['bare']);
    expect(ids("export { clientFor as cf } from './clients/index.js';")).toEqual(['bare']);
    expect(ids("const f = ({ clientFor: cf }) => cf('codex');")).toEqual([]);
  });

  it('reports worker(), host() and execution() without an id, not with one, with null, or as another word', () => {
    expect(ids('C.worker(); C?.host(undefined); C.execution(...a);')).toEqual(['wrapper', 'wrapper', 'wrapper']);
    expect(ids("const { host: h } = require('./clients/index.js'); h();")).toEqual(['wrapper']);
    expect(ids('C.worker(task.client); C.host(C.currentHost()); C.worker(null);')).toEqual([]);
    expect(ids('const { host } = url; use(host, url.host); const worker = () => 1; worker();')).toEqual([]);
    expect(ids('C.worker();', `${ORCH}/lib/clients/index.js`)).toEqual([]);
  });

  it('follows an ESM import: a named, a renamed and a namespace import, called without an id', () => {
    const from = "from './clients/index.js';";
    for (const name of ['worker', 'host', 'execution']) {
      expect(ids(`import { ${name} } ${from} ${name}();`), name).toEqual(['wrapper']);
      expect(ids(`import { ${name} as x } ${from} x(undefined);`), name).toEqual(['wrapper']);
      expect(ids(`import { ${name} } ${from} ${name}(id);`), name).toEqual([]);
    }
    expect(ids(`import * as C ${from} C.worker();`)).toEqual(['wrapper']);
    expect(ids(`import { clientFor as cf } ${from} cf();`)).toEqual(['bare']);
    expect(ids("import { hookClient as h } from './clients/hookSurface.js'; h();")).toEqual(['hook']);
    // A local of the same name in its own scope is not the import.
    expect(ids(`import { worker } ${from} const f = (worker) => worker(); f(worker(id));`)).toEqual([]);
  });

  it('allows hookClient only in the hook libraries', () => {
    const use = "const c = require('./clients/hookSurface.js').hookClient();";
    expect(ids(use)).toEqual(['hook']);
    expect(ids("const { hookClient: h } = require('./clients/hookSurface.js'); h();")).toEqual(['hook']);
    for (const file of HOOK_LIBRARIES) expect(ids(use, file), file).toEqual([]);
  });

  it('every file in HOOK_LIBRARIES still uses hookClient (else its entry goes)', () => {
    for (const file of HOOK_LIBRARIES) expect(fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), file).toMatch(/\.hookClient\(\)/);
  });

  it('reports a baseline entry above the real count, so a new call cannot take the free place', () => {
    const file = `${ORCH}/lib/x.js`;
    const base = (calls) => ({ [file]: { calls, task: 'HN-X' } });
    expect(ids('C.clientFor();', file, base(1))).toEqual([]);
    expect(ids('C.clientFor();', file, base(2))).toEqual(['staleBaseline']);
    expect(ids('const a = 1;', file, base(1))).toEqual(['staleBaseline']);
  });
});

describe('env-restore-guard', () => {
  const restore = (decl) => lint('env-restore-guard', `${decl}\nafterAll(() => {\n  process.env.X = prev;\n});`, 'tests/x.test.ts').length;

  it('finds a bare restore of a saved value, also when the save has a TS type annotation', () => {
    expect(restore('const prev = process.env.X;')).toBe(1);
    expect(restore('const prev: string | undefined = process.env.X;')).toBe(1);
    expect(restore('let prev: string | undefined;\nbeforeAll(() => { prev = process.env.X; });')).toBe(1);
  });

  it('gives no hit for a guarded restore or a value not read from process.env', () => {
    const guarded = "const prev: string | undefined = process.env.X;\nafterAll(() => {\n  if (prev === undefined) delete process.env.X;\n  else process.env.X = prev;\n});";
    expect(lint('env-restore-guard', guarded, 'tests/x.test.ts')).toHaveLength(0);
    expect(restore("const prev: string = 'fixed';")).toBe(0);
  });
});

describe('UNIT_SIGNS: vi.resetModules', () => {
  const RESET = ['vi', 'resetModules'].join('.');
  it('is a sign, so a file that resets the module registry leaves the shared unit thread', () => {
    expect(UNIT_SIGNS.test(`${RESET}();`)).toBe(true);
    expect(isUnitFile('scripts/__tests__/a.test.mjs', `import { it } from 'vitest';\nit('a', async () => { ${RESET}(); });`)).toBe(false);
    expect(isUnitFile('scripts/__tests__/a.test.mjs', `import { it } from 'vitest';\n// ${RESET} only in a comment\nit('a', () => {});`)).toBe(true);
  });
});
