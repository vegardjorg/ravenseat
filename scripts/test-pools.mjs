// =============================================================
// scripts/test-pools.mjs: which test files run in the unit pool (vitest.config.mjs project "unit": threads, no
// isolation). One rule for vitest.config.mjs and for scripts/test-changed.mjs --unit-only (GL-6), so both read the
// same set. Pure: a path and its text in, a yes or no out. Never import a runnable script here (PHASE-RECURSE-1).
//
//   - tests/orchestrator/lib/__tests__/*.test.(ts|mjs) that start no process, mount no DOM, use no shared helper, fake
//     timer, spy or mock (UNIT_SIGNS, P2 test audit 11.12; TC-0: real use only, never a word in a comment or a string);
//   - scripts/__tests__/*.test.(ts|mjs) by the same UNIT_SIGNS rule, and with no direct process.env write either
//     (ENV_WRITE, TEST-LEVEL-3: the pure ones, such as testChangedEstimate, each got an e2e fork of their own). The
//     unit pool has no isolation, so a value a file sets would reach the next file in the same thread. The lib files
//     keep their P2 rule: the ones that write process.env save and restore it, as the audit checked;
//     Known limit (cicd-RV4, TEST-LEVEL-3 review): a text scan sees env writes only. Other shared state (a module
//     singleton a test mutates, files written to the cwd, temp folders never cleaned up) is not visible here; those
//     files rely on the review and on cleaning up in afterEach, as the unit-pool files do today;
//   - eslint-rules/*.test.(ts|mjs) that import only vitest, eslint, node:module and relative files, and use no vi.*
//     (GL-2b: RuleTester runs in memory; the spawn calls in them are code strings the rule reads).
// =============================================================

export const LIB_TESTS = 'tests/orchestrator/lib/__tests__';
export const SCRIPT_TESTS = 'scripts/__tests__';
export const RULE_TESTS = 'eslint-rules';
/** The folders whose test files are read with UNIT_SIGNS (vitest.config.mjs builds the unit list from these). */
export const SIGN_DIRS = [LIB_TESTS, SCRIPT_TESTS];

export const UNIT_SIGNS = new RegExp(
  [
    String.raw`['"](?:node:)?(?:child_process|http|https|net|tls|dgram|worker_threads|cluster)['"]`,
    String.raw`['"](?:jsdom|happy-dom)['"]|@vitest-environment\s+(?:jsdom|happy-dom)|\bnew JSDOM\(`,
    // A plain call, never a method of something else (re.exec(...), cp.spawnSync is caught by its import above).
    String.raw`(?<![\w.$])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|runNode|cliRun|runCli|startServer)\s*\(`,
    String.raw`(?:from\s+|require\(\s*|import\(\s*)['"][^'"]*(?:\/helpers\/|\/fixtures\/|redteam)`,
    String.raw`\bnew Worker\(|useFakeTimers|process\.chdir|vi\.spyOn|vi\.mock|vi\.doMock|vi\.stubGlobal|vi\.stubEnv|globalThis\.|process\.on\(`,
  ].join('|'),
);

/** A direct process.env write: process.env.X = (also ||=, ??=, &&=), process.env[k] =, delete process.env..., or
 *  Object.assign(process.env, ...). A comparison (==, ===) is a read and is not matched; a copy ({ ...process.env }) neither. */
export const ENV_WRITE =
  /process\.env(?:\.[\w$]+|\[[^\]]*\])\s*(?:\|\||\?\?|&&)?=(?!=)|\bdelete\s+process\.env\b|Object\.assign\(\s*process\.env\b/;

const RULE_IMPORTS = /^(?:vitest|eslint|node:module|\.{1,2}\/.+)$/;
const TEST_FILE = /^[^/]+\.test\.(ts|mjs)$/;
const inDir = (p, dir) => p.startsWith(`${dir}/`) && TEST_FILE.test(p.slice(dir.length + 1));

/** Is this test file (a repo path with forward slashes) in the unit pool? Pure. */
export function isUnitFile(file, text) {
  const p = String(file).replace(/\\/g, '/');
  const t = String(text ?? '');
  if (inDir(p, LIB_TESTS)) return !UNIT_SIGNS.test(t);
  if (inDir(p, SCRIPT_TESTS)) return !UNIT_SIGNS.test(t) && !ENV_WRITE.test(t);
  if (inDir(p, RULE_TESTS))
    return !/\bvi\./.test(t) && [...t.matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)].every((m) => RULE_IMPORTS.test(m[1]));
  return false;
}
