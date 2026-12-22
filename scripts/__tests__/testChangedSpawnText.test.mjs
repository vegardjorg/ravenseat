// =============================================================
// testChangedSpawnText.test.mjs: a process start counts only in code (scripts/test-changed.mjs runsProcesses;
// TEST-PICK-SPAWN-1). Pure: a small fake repo, no git, no process; one test reads the real lint rule's text.
//
// Why: eslint-rules/no-spawn-in-unit-tests.mjs names a spawnSync call in a comment and in a string. The pick read the
// rule as a file that starts processes, so every name in its strings was a file it runs, and a README.md change picked
// 823 of 926 test files.
// =============================================================
// The repo file names below are keys and texts of the fake repo: nothing loads or runs them (TSTL-2).
// test-pick: stop at util.js, rule.mjs, vitest.config.mjs, README.md, no-spawn-in-unit-tests.mjs (fake repo names, a text it only judges)
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runsProcesses, selectTests } from '../test-changed.mjs';

const RULE = 'eslint-rules/rule.mjs';
const DOC_TEST = 'tests/orchestrator/__tests__/doc.test.ts';
const RULE_TEST = 'tests/orchestrator/__tests__/rule.test.ts';

/** doc.test.ts reads README.md; the rule names doc.test.ts in a list; rule.test.ts loads the rule. */
function readmePick(ruleHead) {
  const files = new Map(
    Object.entries({
      'vitest.config.mjs': "export default defineConfig({ test: {\n  include: ['tests/orchestrator/**/__tests__/**/*.test.{ts,mjs}'],\n} });",
      'README.md': null,
      [DOC_TEST]: "const ROOT = path.join(__dirname, '..', '..', '..');\nit('d', () => fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'));",
      [RULE]: `${ruleHead}\nexport const BASELINE = ['doc.test.ts'];`,
      [RULE_TEST]: "import { BASELINE } from '../../../eslint-rules/rule.mjs';\nit('r', () => BASELINE);",
    }),
  );
  return selectTests({ changed: [{ path: 'README.md', status: 'M' }], files, maxShare: 1 }).tests;
}

describe('a README.md change and a file that only names a process start', () => {
  it('a start named in a comment or a string picks nothing more', () => {
    expect(readmePick('/** The sign that matches `spawnSync(`. */')).toEqual([DOC_TEST]);
    expect(readmePick("const isStart = (re) => re.test('spawnSync(');")).toEqual([DOC_TEST]);
  });

  it('a file that really starts a process still passes the change on', () => {
    expect(readmePick("import { spawnSync } from 'node:child_process';\nspawnSync('node', ['x']);")).toEqual([DOC_TEST, RULE_TEST]);
    expect(readmePick("run.spawn('node');")).toEqual([DOC_TEST, RULE_TEST]);
  });

  it('the real lint rule starts no process', () => {
    const text = fs.readFileSync(new URL('../../eslint-rules/no-spawn-in-unit-tests.mjs', import.meta.url), 'utf8');
    expect(text).toContain("'spawnSync('"); // the string that misled the pick is still there
    expect(runsProcesses(text)).toBe(false);
  });
});

describe('runsProcesses: a start in code', () => {
  it.each([
    ['a command in a string', "spawnSync('git status');"],
    ['a method', "cp.execFileSync('git', []);"],
    ['a space or a line break before the parenthesis', "fork\n  ('x.mjs');"],
    ['in a template part', 'const v = `v ${execSync("git --version")}`;'],
    ['after a string and a comment on the same line', "const a = 'x'; /* y */ spawn('git');"],
    ['exec from child_process', "const { exec } = require('child_process');\nexec('git status');"],
  ])('%s', (_, text) => expect(runsProcesses(text)).toBe(true));

  it.each([
    ['a line comment', '// spawnSync( is a start\nconst a = 1;'],
    ['a block comment', '/* fork(x) */ const a = 1;'],
    ['a string', 'const a = "execSync(";'],
    ['child_process and exec only in comments', '// child_process: exec(cmd)\nconst m = /a/.exec(s);'],
    ['no start at all', "const a = 'git';"],
  ])('not %s', (_, text) => expect(runsProcesses(text)).toBe(false));
});

describe('runsProcesses: when it cannot tell, the text counts as before (it picks more, never less)', () => {
  const NAMED = '// calls spawnSync( in the end\n';
  it.each([
    ['the process module is loaded, the start has another name', "import { spawnSync as run } from 'node:child_process';\nrun('git');"],
    ['the start is handed on by name', 'const run = deps.run ?? spawnSync;\nrun(cmd);'],
    ['the start is taken by a string key', "const run = proc['spawnSync'];\nrun(cmd);"],
    ['a string is run as code', "eval('spawnSync(1)');"],
    ['a function is made from a string', "new Function('spawnSync(1)')();"],
    ['a worker gets its code as a string', "new Worker('spawnSync(1)', { eval: true });"],
    ['the vm module is loaded', "import vm from 'node:vm';\nvm.runInThisContext(src);"],
    ['a script is written in a template', 'write(`spawnSync("git")`);'],
    ['a string that does not end on its line', "const a = 'x\nrun();"],
    ['a / after a ) may be a regex that holds a quote', "if (a) /'/.test(b) && spawnSync(c);"],
    ['a / after a ) may be a regex that holds a comment start', 'if (a) /[/*]/.test(b) && spawnSync(c);'],
  ])('%s', (_, text) => expect(runsProcesses(NAMED + text)).toBe(true));
});
