// RuleTester for test-level/no-spawn-in-unit-tests and test-level/unit-test-size (TEST-LEVEL-1). The first invalid
// case is the original problem: the head of grantDecision.test.ts before the split (one execFileSync and a helpers/
// import put its 14 pure tests in the E2E fork pool). The first valid case is its fix: the pure file after the split.
import { describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule, { BASELINE, codeMask, configs, plugin, REPO_ROOT, repoPath, signMatches, textParser, topLevelAlternatives } from './no-spawn-in-unit-tests.mjs';
import { isUnitFile, UNIT_SIGNS } from '../scripts/test-pools.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const LIB = 'tests/orchestrator/lib/__tests__';
const tester = new RuleTester({ languageOptions: { parser: textParser } });

// A package import in a code string is written with ${FROM}: scripts/test-pools.mjs reads the plain form in this file's
// text as a real import and would move this RuleTester file out of the unit pool.
const FROM = 'from';
// The spy sign, built: the pool split puts a rule test that names the vi object with a dot in the fork pool.
const SPY = ['vi', 'spyOn'].join('.');
const GRANT_BEFORE = [
  "import { afterEach, describe, expect, it } from 'vitest';",
  `import { execFileSync } ${FROM} 'node:child_process';`,
  `import fs ${FROM} 'node:fs';`,
  "import { cleanEnv } from '../../__tests__/helpers/runNode';",
  'const run = (o: Record<string, unknown>) => execFileSync(process.execPath, [QUEUE_MJS, "add"], { env: cleanEnv({}) });',
].join('\n');
const GRANT_AFTER = [
  "import { describe, expect, it } from 'vitest';",
  "import { createRequire } from 'node:module';",
  'const require = createRequire(import.meta.url);',
  "const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');",
  "it('x', () => expect(GD.grantDecision({}, 'src/app.js', {}).decision).toBe('grant'));",
].join('\n');

tester.run('no-spawn-in-unit-tests', rule, {
  valid: [
    // The fix: grantDecision.test.ts after the split, pure.
    { code: GRANT_AFTER, filename: `${LIB}/grantDecision.test.ts` },
    // The E2E half, marked as such.
    { code: `/* e2e-ok: runs queue.mjs add in a temporary folder */\n${GRANT_BEFORE}`, filename: `${LIB}/grantDecisionAdd.test.ts` },
    // A file in the E2E pool when the rule came.
    { code: GRANT_BEFORE, filename: `${LIB}/${BASELINE[0]}`, options: [{ baseline: BASELINE }] },
    // Outside tests/orchestrator/lib/__tests__ the rule says nothing.
    { code: GRANT_BEFORE, filename: 'tests/orchestrator/__tests__/redteam/x.test.ts' },
    { code: GRANT_BEFORE, filename: `${LIB}/helpers/x.ts` },
    // A method call named exec is no process start (re.exec), as in the pool split.
    { code: 'const m = /a/.exec(s); const t = cp.spawnSync;', filename: `${LIB}/x.test.ts` },
    // P2 (review 13.12): a reason with a * in it is still a mark (a glob, a footnote).
    { code: `/* e2e-ok: spawns git over **/*.ts fixtures */\n${GRANT_BEFORE}`, filename: `${LIB}/globReason.test.ts` },
    // LINT-SIGN-CODE-1 (KS-S41, INSP-53): a sign word in a comment or a string is prose, as in the pool split.
    { code: `// a plain swap: ${SPY} moves a file to the E2E pool\nconst x = 1;`, filename: `${LIB}/x.test.ts` },
    { code: `/* ${SPY}(fs) and spawnSync( */ const s = '${SPY}(fs)'; const d = "execSync(1)";`, filename: `${LIB}/x.test.ts` },
    { code: 'const t = `a ' + SPY + ' b ${x}`; const r = /process\\.chdir/;', filename: `${LIB}/x.test.ts` },
    { code: `// see 'node:child_process' and from '../helpers/x'\nconst x = 1;`, filename: `${LIB}/x.test.ts` },
  ],
  invalid: [
    // The original problem: today's grantDecision.test.ts head.
    {
      code: GRANT_BEFORE,
      filename: `${LIB}/grantDecision.test.ts`,
      errors: [
        { messageId: 'sign', line: 2, data: { sign: "'node:child_process'" } },
        { messageId: 'sign', line: 4, data: { sign: "from '../../__tests__/helpers/" } },
        { messageId: 'sign', line: 5, data: { sign: 'execFileSync(' } },
      ],
    },
    // receiveDedup.test.ts before the split: the redteam project fixture.
    { code: "import { project, task, tmp } from '../../__tests__/redteam/project';", filename: `${LIB}/receiveDedup.test.ts`, errors: [{ messageId: 'sign' }] },
    // An e2e-ok without a reason is no mark.
    { code: `/* e2e-ok: */\nimport { spawnSync } ${FROM} 'child_process';`, filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'sign', line: 2 }] },
    // An empty mark stays no mark, also with a later block comment after it.
    { code: `/* e2e-ok: */ const x = 1; /* later */\nimport { spawnSync } ${FROM} 'child_process';`, filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'sign', line: 2 }] },
    // The other UNIT_SIGNS move a file to the fork pool too.
    { code: 'process.chdir(dir);', filename: `${LIB}/x.test.mjs`, errors: [{ messageId: 'sign', data: { sign: 'process.chdir' } }] },
    { code: 'const x = 1;', filename: LIB + '/' + BASELINE[0], options: [{ baseline: BASELINE }], errors: [{ messageId: 'stale', line: 1 }] },
    // A baseline entry covers only its own file.
    { code: 'runNode(["x"]);', filename: `${LIB}/newThing.test.ts`, options: [{ baseline: BASELINE }], errors: [{ messageId: 'sign' }] },
    // LINT-SIGN-CODE-1: the sign in code is reported at its own place, also after a comment and a string that name it.
    {
      code: `/* ${SPY} */ const s = '${SPY}'; ${SPY}(fs, 'readFileSync');`,
      filename: `${LIB}/x.test.ts`,
      errors: [{ messageId: 'sign', line: 1, column: 38, data: { sign: SPY } }],
    },
    // A module name string and a DOM docblock stay signs, as in the pool split.
    { code: `const r = createRequire(import.meta.url);\nr('child_process');`, filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'sign', line: 2 }] },
    { code: '/** @vitest-environment jsdom */\nconst x = 1;', filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'sign', line: 1 }] },
    // A baseline file whose last sign is in a comment is in the unit pool: a stale entry.
    { code: `// once used ${SPY} here\nconst x = 1;`, filename: LIB + '/' + BASELINE[0], options: [{ baseline: BASELINE }], errors: [{ messageId: 'stale' }] },
  ],
});

const many = (n) => Array.from({ length: n }, (_, i) => `spawnSync('node', ['${i}']);`).join('\n');
tester.run('unit-test-size', plugin.rules['unit-test-size'], {
  valid: [
    { code: many(5), filename: `${LIB}/x.test.ts` },
    { code: 'x;\n'.repeat(599), filename: `${LIB}/x.test.ts` },
    { code: many(9), filename: 'tests/orchestrator/__tests__/x.test.ts' },
    // P2 (review 13.12): a start in a string, a template or a comment is no process start.
    {
      code: [
        many(5),
        "const a = 'spawnSync(1)';",
        'const b = "execSync(2) \\" fork(3)";',
        'const c = `runNode(4) ${x}`;',
        '// spawn(5)',
        '/* exec(6)\n   fork(7) */',
        "const r = /'/; const d = 'spawn(8)';",
      ].join('\n'),
      filename: `${LIB}/x.test.ts`,
    },
  ],
  invalid: [
    { code: many(6), filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'size', data: { lines: 6, starts: 6 } }] },
    // Code inside a template's ${...} is code: its start counts.
    { code: `${many(5)}\nconst t = \`\${spawnSync('x')}\`;`, filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'size', data: { lines: 6, starts: 6 } }] },
    { code: 'x;\n'.repeat(600), filename: `${LIB}/x.test.ts`, errors: [{ messageId: 'size', data: { lines: 601, starts: 0 } }] },
  ],
});

describe('the signs come from scripts/test-pools.mjs', () => {
  it('the top-level split gives back UNIT_SIGNS, and one alternative is the process start', () => {
    const alts = topLevelAlternatives(UNIT_SIGNS.source);
    expect(alts.length).toBeGreaterThan(3);
    expect(new RegExp(alts.join('|')).source).toBe(UNIT_SIGNS.source);
    expect(alts.filter((a) => new RegExp(a).test('spawnSync(') && !new RegExp(a).test("'node:child_process'"))).toHaveLength(1);
  });

  it('the config block brings the .ts lib tests back and wires both rules', () => {
    expect(configs[0].ignores).toEqual([`!${LIB}/*.test.ts`]);
    expect(configs[2].rules['test-level/no-spawn-in-unit-tests'][1].baseline).toBe(BASELINE);
    expect(BASELINE).not.toContain('grantDecision.test.ts');
    expect(BASELINE).not.toContain('receiveDedup.test.ts');
    expect(plugin.meta.version).toMatch(/^0\.0\.0-[0-9a-f]{12}$/);
  });

  it('LINT-SIGN-CODE-1: the mask keeps every position, and the rule and the pool split agree on what is a sign', () => {
    const samples = [
      `// ${SPY} in a comment\nconst x = 1;`,
      `const s = '${SPY}(fs)';`,
      'const t = `a ' + SPY + ' ${b}`;',
      `${SPY}(fs, 'x');`,
      `import { spawnSync } ${FROM} 'node:child_process';`,
      `const r = createRequire(import.meta.url);\nr('child_process');`,
      `const m = 'child_process is a word here';`,
      '/** @vitest-environment jsdom */\nconst x = 1;',
      "const r = /a\\/b['\"]/g; const half = x / 2; spawnSync('q');",
      `import { p } ${FROM} '../../__tests__/redteam/project';`,
    ];
    for (const text of samples) {
      expect(codeMask(text)).toHaveLength(text.length);
      expect(signMatches(text).length > 0, text).toBe(!isUnitFile(`${LIB}/x.test.ts`, text));
    }
  });

  it('P2 (review 13.12): the repo path comes from the repo root, not from where eslint was started', () => {
    const file = `${REPO_ROOT}/${LIB}/x.test.ts`;
    expect(repoPath({ cwd: `${REPO_ROOT}/plugin`, filename: file })).toBe(`${LIB}/x.test.ts`);
    expect(repoPath({ cwd: REPO_ROOT, filename: `${LIB}/x.test.ts` })).toBe(`${LIB}/x.test.ts`);
  });
});
