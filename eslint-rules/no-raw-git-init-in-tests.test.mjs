// RuleTester for git-init/no-raw-git-init-in-tests (TEST-TOP-SLOW-1): a test copies a template repo
// (tests/orchestrator/__tests__/fixtures/gitTemplate.ts) instead of running git init, which cost about 1 s per test on
// Windows. The rule reads the text, with textParser as in eslint.config.js. A ratchet: BASELINE holds the counts from the
// day the rule came, a file under its count and an entry for a file that is gone are reported too.
import { describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule, { BASELINE, configs, plugin, rawGitInits } from './no-raw-git-init-in-tests.mjs';
import { textParser } from './no-spawn-in-unit-tests.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: textParser } });
const DIR = 'tests/orchestrator/__tests__';
const FILE = `${DIR}/x.test.ts`;
const TEMPLATE = `${DIR}/fixtures/gitTemplate.ts`;
const RAW = "execFileSync('git', ['init', '-q', repo]);";
const counts = (baseline) => [{ baseline }];

// [code, file?, options?]
const GOOD = [
  ["copyRepo(repo, { branch: 'main' });"],
  // The word in a comment, in the text of a script the test writes, and as a commit message.
  ["// execFileSync('git', ['init'])\nconst x = 1;"],
  ["fs.writeFileSync(f, \"spawnSync('git', ['init', '-q'])\");"],
  ["g(['commit', '-q', '-m', 'init']);"],
  // ravenseat's own init command.
  ["ravenseat(['init', '--yes']);"],
  // Marked with a reason, on the line and on the line before.
  [`${RAW} /* raw-git-init-ok: a repo with no first commit */`],
  [`/* raw-git-init-ok: a repo with no first commit */\n${RAW}`],
  // The file that builds the templates, and a file at its baseline count.
  [RAW, TEMPLATE],
  [`${RAW}\n${RAW}`, FILE, counts({ [FILE]: 2 })],
];

// One error each, on the line given (1 when left out).
const BAD = [
  [RAW],
  ["g(['init']);"],
  ["git(repo, 'init');"],
  ["runGit(['init', repo]);"],
  // The program is git: no flag is needed, with -C before init or nothing at all.
  ["spawnSync('git', ['init']);"],
  ["execFileSync('git', ['-C', dir, 'init']);"],
  ["execFileSync('git', ['-c', 'user.name=t', 'init', dir]);"],
  ["run(['init', '--bare']);"],
  ["run(dir, 'init', '-b', 'main');"],
  ["execSync('git init -q');"],
  ["execSync('git -C repo init');"],
  // A marker with no reason, and one two lines up, mark nothing.
  [`${RAW} /* raw-git-init-ok: */`],
  [`/* raw-git-init-ok: far away */\n\n${RAW}`, 3],
];

describe('a raw git init in a test is a lint error', () => {
  tester.run('no-raw-git-init-in-tests', rule, {
    valid: GOOD.map(([code, filename = FILE, options]) => ({ code, filename, ...(options ? { options } : {}) })),
    invalid: [
      ...BAD.map(([code, line = 1]) => ({ code, filename: FILE, errors: [{ messageId: 'raw', line, data: { count: 1, max: 0 } }] })),
      // A baseline for another file grants nothing here.
      { code: RAW, filename: FILE, options: counts({ [`${DIR}/y.test.ts`]: 1 }), errors: [{ messageId: 'raw' }] },
      // One more than the count: every init is named, so the new one cannot hide.
      { code: `${RAW}\n${RAW}`, filename: FILE, options: counts({ [FILE]: 1 }), errors: [1, 2].map((line) => ({ messageId: 'raw', line, data: { count: 2, max: 1 } })) },
      // Fewer than the count: the entry is stale, so the list only shrinks.
      { code: RAW, filename: FILE, options: counts({ [FILE]: 2 }), errors: [{ messageId: 'stale', data: { file: FILE, count: 1, max: 2 } }] },
      // An entry for a file that is gone is a lint error on the template file, not a config that does not load.
      { code: RAW, filename: TEMPLATE, options: counts({ [`${DIR}/gone.test.ts`]: 1, [TEMPLATE]: 1 }), errors: [{ messageId: 'gone', data: { file: `${DIR}/gone.test.ts` } }] },
    ],
  });
});

describe('rawGitInits', () => {
  it('gives the place of each init in the text, in order', () => {
    const text = `const a = 1;\nexecSync('git init');\n${RAW}`;
    expect(rawGitInits(text).map(([at, length]) => text.slice(at, at + length))).toEqual(["execSync('git init", "'init'"]);
  });
});

describe('the config blocks', () => {
  it('run the rule as an error over every test file with the baseline, the .ts ones read as text', () => {
    const block = configs.find((c) => c.plugins?.['git-init'] === plugin);
    expect(block.files).toEqual(['tests/**/*.{ts,js,mjs,cjs}']);
    expect(block.rules['git-init/no-raw-git-init-in-tests']).toEqual(['error', { baseline: BASELINE }]);
    expect(configs.find((c) => c.files?.includes('tests/**/*.ts')).languageOptions.parser).toBe(textParser);
  });

  it('list only test files, each with a count of at least 1, and never the template file', () => {
    for (const [file, count] of Object.entries(BASELINE)) {
      expect(file.startsWith('tests/'), file).toBe(true);
      expect(Number.isInteger(count) && count >= 1, file).toBe(true);
    }
    expect(BASELINE[TEMPLATE]).toBeUndefined();
  });
});
