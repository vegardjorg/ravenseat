// LINT-GUARD-1 (owner 17.12): the two regressions of 17.12 fail eslint at write time. (1) a `detached: true` options
// object without windowsHide under plugin/scripts or scripts (every child of such a start opened a console window on
// Windows); (2) vi.setConfig({ maxConcurrency }) above 3 in a test file (each e2e test is a chain of node processes).
// The repo's own eslint.config.js is run through ESLint's API on snippets (lintText, no process start).
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const eslint = new ESLint({ cwd: ROOT, overrideConfigFile: path.join(ROOT, 'eslint.config.js') });

const GUARD_RULES = new Set(['no-restricted-syntax', 'lint-guard/max-test-concurrency']);

/** The errors of the two guard rules for code at the repo-relative path file (other rules, e.g. no-unused-vars, left out). */
async function errors(code: string, file: string): Promise<string[]> {
  const [r] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
  return r.messages.filter((m) => m.fatal || (m.severity === 2 && GUARD_RULES.has(String(m.ruleId)))).map((m) => `${m.ruleId}: ${m.message}`);
}

// Built from parts, so this file's own text holds no setConfig call for the rule to read.
const setConfig = (n: number) => `vi.set${'Config'}({ maxConcurrency: ${n} });`;
const testFile = (n: number) => `import { vi } from 'vitest';\n${setConfig(n)}\n`;

describe('LINT-GUARD-1: a detached start without windowsHide fails eslint', () => {
  it('flags detached: true without windowsHide under plugin/scripts and scripts', async () => {
    const code = "const cp = require('./cp.js');\ncp.spawn('node', [], { detached: true, stdio: 'ignore' });\n";
    for (const file of ['plugin/scripts/orchestrator/lib/x.js', 'plugin/scripts/x.mjs', 'scripts/x.cjs']) {
      const got = await errors(code, file);
      expect(got, file).toHaveLength(1);
      expect(got[0]).toContain('no-restricted-syntax');
      expect(got[0]).toContain('hiddenStart');
    }
  });

  it('a falsy windowsHide counts as missing; true and a variable pass', async () => {
    const got = async (v: string) => (await errors(`const cp = require('./cp.js');\nconst hide = true;\ncp.spawn('node', [], { detached: true, windowsHide: ${v} });\nmodule.exports = hide;\n`, 'plugin/scripts/orchestrator/lib/x.js')).filter((e) => e.includes('no-restricted-syntax'));
    for (const v of ['false', '0', 'null', "''", '""', 'undefined']) expect(await got(v), v).toHaveLength(1);
    for (const v of ['true', 'hide']) expect(await got(v), v).toEqual([]);
  });

  it('passes with windowsHide, as hiddenStart\'s argument, and on a record with a path field', async () => {
    const file = 'plugin/scripts/orchestrator/lib/x.js';
    const HW = "const HW = require('./hideWindows.cjs');\nconst cp = require('./cp.js');\n";
    expect(await errors(`${HW}cp.spawn('node', [], { detached: true, windowsHide: true });\n`, file)).toEqual([]);
    expect(await errors(`${HW}cp.spawn('node', [], HW.hiddenStart({ detached: true }));\n`, file)).toEqual([]);
    expect(await errors('module.exports = (w) => ({ path: w, detached: true });\n', file)).toEqual([]);
  });
});

describe('LINT-GUARD-1: maxConcurrency above 3 in a test file fails eslint', () => {
  it('flags 4 and 6 in a .ts and a .mjs test, passes 3', async () => {
    for (const file of ['tests/orchestrator/lib/__tests__/x.test.ts', 'tests/orchestrator/__tests__/x.test.ts', 'tests/guards/x.test.mjs']) {
      for (const n of [4, 6]) {
        const got = await errors(testFile(n), file);
        expect(got, `${file} ${n}`).toHaveLength(1);
        expect(got[0], file).toContain('At most 3 concurrent tests per file');
      }
      expect(await errors(testFile(3), file), file).toEqual([]);
    }
  });

  it('a commented-out setConfig in a .ts test is not flagged', async () => {
    expect(await errors(`// ${setConfig(6)}\n`, 'tests/orchestrator/__tests__/x.test.ts')).toEqual([]);
  });
});
