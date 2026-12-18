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
    String.raw`\bnew Worker\(|useFakeTimers|process\.chdir|vi\.spyOn|vi\.mock|vi\.doMock|vi\.stubGlobal|vi\.stubEnv|vi\.resetModules|globalThis\.|process\.on\(`,
  ].join('|'),
);

/** A direct process.env write: process.env.X = (also ||=, ??=, &&=), process.env[k] =, delete process.env..., or
 *  Object.assign(process.env, ...). A comparison (==, ===) is a read and is not matched; a copy ({ ...process.env }) neither. */
export const ENV_WRITE =
  /process\.env(?:\.[\w$]+|\[[^\]]*\])\s*(?:\|\||\?\?|&&)?=(?!=)|\bdelete\s+process\.env\b|Object\.assign\(\s*process\.env\b/;

/** A DOM environment set by a docblock comment: a real sign although it is a comment, so it is read on the raw text. */
const DOC_ENV = /@vitest-environment\s+(?:jsdom|happy-dom)/;
/** The code before a string that makes the string a module specifier: `from`, `import`, `require(` or `import(`. */
const SPECIFIER_BEFORE = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*$/;
/**
 * A string that is exactly a process or DOM module name (UNIT_SIGNS' first two module lists): kept wherever it stands,
 * so an indirect specifier (`createRequire(import.meta.url)('node:child_process')`, `const r = createRequire(...);
 * r('child_process')`, a name in a variable) stays a sign as on the raw text (TESTRAM-2 review security L1). A string
 * that only mentions the name among other words is still prose. Bare, only the names no test uses as a plain word
 * (child_process, worker_threads); `'http'`, `'net'` or `'jsdom'` alone are data in many tests (a catalog purpose, an
 * environment name), so those count only with the `node:` prefix or as a specifier.
 */
const SIGN_MODULE = /^(?:node:(?:child_process|http|https|net|tls|dgram|worker_threads|cluster)|child_process|worker_threads)$/;

/**
 * The code of a JS/TS text without its comments and the insides of its strings, regex literals and template text (the
 * code in a template's ${...} stays), so a sign word in a comment or a string is no sign (TC-0, TESTRAM-2). A string
 * that is a module specifier (after from, import, require( or import() keeps its text, so an import sign still matches;
 * so does a string that is exactly a process or DOM module name (SIGN_MODULE), wherever it stands.
 * The same scan as codeOnly in eslint-rules/no-spawn-in-unit-tests.mjs, kept here because that rule imports this file
 * (no import cycle). A regex literal is told from a division by what comes before it. Pure.
 */
export function codeOnly(text) {
  const s = String(text ?? '');
  // The output in parts, and its last few characters apart: slicing a long concatenated string flattens it each time.
  const parts = [];
  let tail = '';
  const emit = (x) => {
    parts.push(x);
    tail = (tail + x).slice(-16);
  };
  let i = 0;
  const stack = []; // open template literals: the brace depth inside each ${...}
  let prev = ''; // the last significant character of code
  const regexCanStart = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev);
  const skipString = (q) => {
    const from = i;
    i++;
    const stop = q === "'" ? SINGLE_END : DOUBLE_END;
    while (i < s.length && s[i] !== q && s[i] !== '\n') {
      if (s[i] === '\\') i += 2;
      else {
        stop.lastIndex = i;
        const m = stop.exec(s);
        i = m ? m.index : s.length;
      }
    }
    i++;
    emit(SPECIFIER_BEFORE.test(tail) || SIGN_MODULE.test(s.slice(from + 1, i - 1)) ? s.slice(from, i) : `${q}${q}`);
    prev = q;
  };
  const templateText = () => {
    // in a template's text: up to its end (`) or the next ${
    while (i < s.length) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '`') {
        i++;
        emit('`');
        prev = '`';
        return;
      } else if (s[i] === '$' && s[i + 1] === '{') {
        i += 2;
        emit('${');
        stack.push(0);
        prev = '{';
        return;
      } else {
        TEMPLATE_STOP.lastIndex = i + 1;
        const m = TEMPLATE_STOP.exec(s);
        i = m ? m.index : s.length;
      }
    }
  };
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      const end = s.indexOf('\n', i);
      i = end < 0 ? s.length : end;
    } else if (c === '/' && d === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 2;
      emit(' ');
    } else if (c === "'" || c === '"') skipString(c);
    else if (c === '`') {
      i++;
      emit('`');
      templateText();
    } else if (c === '/' && regexCanStart()) {
      i++;
      let inClass = false;
      while (i < s.length && s[i] !== '\n' && (inClass || s[i] !== '/')) {
        if (s[i] === '\\') i++;
        else if (s[i] === '[') inClass = true;
        else if (s[i] === ']') inClass = false;
        i++;
      }
      i++;
      emit('/r/');
      prev = '/';
    } else if (c === '}' && stack.length && stack[stack.length - 1] === 0) {
      stack.pop();
      i++;
      emit('}');
      templateText();
    } else {
      if (stack.length && c === '{') stack[stack.length - 1]++;
      else if (stack.length && c === '}') stack[stack.length - 1]--;
      // Plain code up to the next character that may start a comment, string, regex or brace, copied in one piece (it is
      // read for every test file at config load, so a char-by-char copy cost about 0.3 s a run).
      SPECIAL.lastIndex = i + 1;
      const m = SPECIAL.exec(s);
      const j = m ? m.index : s.length;
      const chunk = s.slice(i, j);
      emit(chunk);
      const last = chunk.trimEnd();
      if (last) prev = last[last.length - 1];
      i = j;
    }
  }
  return parts.join('');
}
const SPECIAL = /[/'"`{}]/g;
// The next character that ends a skip in a string or a template's text (searched, not stepped through one by one).
const SINGLE_END = /['\n\\]/g;
const DOUBLE_END = /["\n\\]/g;
const TEMPLATE_STOP = /[`$\\]/g;

/** Does the text show a real UNIT_SIGNS sign (or, with `env`, a real process.env write)? The raw text is read first, so
 *  a file with no sign word at all is never scanned. */
function hasSign(text, env) {
  const raw = UNIT_SIGNS.test(text) || (env && ENV_WRITE.test(text));
  if (!raw) return false;
  if (DOC_ENV.test(text)) return true;
  const code = codeOnly(text);
  return UNIT_SIGNS.test(code) || (env && ENV_WRITE.test(code));
}

const RULE_IMPORTS = /^(?:vitest|eslint|node:module|\.{1,2}\/.+)$/;
const TEST_FILE = /^[^/]+\.test\.(ts|mjs)$/;
const inDir = (p, dir) => p.startsWith(`${dir}/`) && TEST_FILE.test(p.slice(dir.length + 1));

/** Is this test file (a repo path with forward slashes) in the unit pool? Pure. */
export function isUnitFile(file, text) {
  const p = String(file).replace(/\\/g, '/');
  const t = String(text ?? '');
  if (inDir(p, LIB_TESTS)) return !hasSign(t, false);
  if (inDir(p, SCRIPT_TESTS)) return !hasSign(t, true);
  if (inDir(p, RULE_TESTS))
    return !/\bvi\./.test(t) && [...t.matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)].every((m) => RULE_IMPORTS.test(m[1]));
  return false;
}
