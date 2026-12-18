// ESLint flat config: a minimal lint gate (LINT-1, `npm run lint`). Only rules that catch real bugs: @eslint/js
// recommended (no-undef, no-unused-vars, no-unreachable, no-dupe-keys, no-redeclare, ...), no style rules, no prettier.
// The .ts tests are left out for now: there is no TypeScript parser in the dev dependencies.
const fs = require('node:fs');
const path = require('node:path');
const js = require('@eslint/js');
const globals = require('globals');
const local = require('./eslint-rules/index.js');

const BOARD = 'plugin/scripts/orchestrator/queue-board';

// `_` marks a name that is unused on purpose; a rest sibling (`const { a, ...rest } = x`) is how the code drops a field.
const UNUSED = { ignoreRestSiblings: true, argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' };

// The board's classic scripts share the page's global scope (a top-level name in one is visible in all of them, see
// docs/board.md), so each name declared at column 0 in any of them is a global for all of them. no-undef still catches a
// name that no script declares. Read once per lint run, a few milliseconds.
function boardGlobals() {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        const src = fs.readFileSync(p, 'utf8');
        for (const m of src.matchAll(/^(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) out[m[1]] = 'writable';
      }
    }
  };
  walk(path.join(__dirname, BOARD));
  return out;
}

// LINT-RULES-2: the storage layer renames its own tmp files (fileBackend writes, stateFile retries, the store journal).
const TMP_RENAME_OK = [
  'plugin/scripts/orchestrator/lib/store/fileBackend.js',
  'plugin/scripts/orchestrator/lib/stateFile.js',
  'plugin/scripts/orchestrator/lib/store/index.js',
];
// The raw-rename allow list (count and reason per file), shared with the precheck scan (scripts/precheck-guards.mjs).
function renameAllowed() {
  const file = path.join(__dirname, 'tests', 'orchestrator', '__tests__', 'redteam', 'renameAllowed.baseline.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).files;
}
// A comparison with a client id on either side, or a switch case on one (eslint-rules/client-name-checks.js).
const { CLIENT_NAME_CHECKS } = require('./eslint-rules/client-name-checks.js');

// LINT-GUARD-1 (owner 17.12): the two regressions of 17.12 fail at write time.
// (1) A `detached: true` options object without windowsHide (FIXUSER-4 started a detached gates worker without the hidden
// preload, and every child opened a console window). An object passed straight to hiddenStart(...) is skipped: hiddenStart
// sets windowsHide itself. An object with a `path` field is a record (doneCheck's detached-HEAD worktree), not spawn
// options, which name the folder `cwd`. no-restricted-syntax entries replace each other per file in flat config, so the
// client-name block below repeats this one.
// Known limits (RV83, kept as a choice): both checks read literals only. `detached: flag` (a variable), an options object
// built elsewhere and passed by name, or `maxConcurrency: n` with n a variable are not caught. Covering them needs data
// flow that a selector cannot do; hideWindowsHot.test.ts scans the start sites, and the RAM limit is a review point.
const DETACHED_HIDE = {
  selector:
    "ObjectExpression:has(> Property[key.name='detached'][value.value=true])" +
    ":not(:has(> Property[key.name='windowsHide'])):not(:has(> Property[key.name='path']))" +
    ":not(CallExpression[callee.name='hiddenStart'] > ObjectExpression)" +
    ":not(CallExpression[callee.property.name='hiddenStart'] > ObjectExpression)",
  message:
    'A detached start without windowsHide opens console windows on Windows: use hiddenStart(opts) from lib/hideWindows.cjs (it sets windowsHide and the preload env), or set windowsHide: true.',
};
// (2) vi.setConfig({ maxConcurrency }) above 3: each e2e test is a chain of node processes, 6 at once ran the machine out
// of RAM. The parsed tests (.js/.mjs/.cjs) get the selector; the .ts tests have no parser here, so maxTestConcurrency
// below reads their text.
const MAX_TEST_CONCURRENCY = 3;
const CONCURRENCY_MESSAGE = `At most ${MAX_TEST_CONCURRENCY} concurrent tests per file (RAM, owner 17.12): each e2e test is a chain of node processes.`;
const TEST_CONCURRENCY = {
  selector: `CallExpression[callee.property.name='setConfig'] Property[key.name='maxConcurrency'][value.value>${MAX_TEST_CONCURRENCY}]`,
  message: CONCURRENCY_MESSAGE,
};
/** The .ts twin of TEST_CONCURRENCY: a setConfig({ ... maxConcurrency: N }) in the text, comment lines left out. */
const maxTestConcurrency = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      Program() {
        const text = context.sourceCode.text.replace(/^[ \t]*(?:\/\/|\/\*|\*).*$/gm, (l) => ' '.repeat(l.length));
        for (const m of text.matchAll(/\bsetConfig\(\s*\{[^}]*?\bmaxConcurrency\s*:\s*(\d+)/g)) {
          if (Number(m[1]) <= MAX_TEST_CONCURRENCY) continue;
          const at = m.index + m[0].length - m[1].length;
          context.report({ loc: context.sourceCode.getLocFromIndex(at), message: CONCURRENCY_MESSAGE });
        }
      },
    };
  },
};
// LINT-GUARD-2: local/date-parse-nan-guard is an error with a per-file ratchet. Each file keeps at most its count of
// unguarded Date.parse compares from 18.12 (81 sites in 38 files); a file not listed has 0. Fixing a site lowers the
// file's count here (never raise one; a new file stays at 0). Stale counts: a file under its count is reported by the
// rule (staleBaseline), and an entry for a file that is gone stops the config load (baselineGone below).
// Known limit (review KS-S53, security L2): the count is per file, not per site, so fixing one site and adding a new
// unguarded one in the same file in the same change keeps the count and passes; that swap is a review point.
const DATE_PARSE_BASELINE = {
  'plugin/scripts/orchestrator/cli/ask.mjs': 2,
  'plugin/scripts/orchestrator/cli/cost.mjs': 1,
  'plugin/scripts/orchestrator/cli/machine.mjs': 1,
  'plugin/scripts/orchestrator/cli/merge/evidence.mjs': 2,
  'plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs': 2,
  'plugin/scripts/orchestrator/cli/merge/mergeSteps.mjs': 2,
  'plugin/scripts/orchestrator/cli/tracks.mjs': 2,
  'plugin/scripts/orchestrator/contextMeasure.js': 1,
  'plugin/scripts/orchestrator/lib/approvalWait.js': 1,
  'plugin/scripts/orchestrator/lib/baseHealth.js': 1,
  'plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js': 2,
  'plugin/scripts/orchestrator/lib/costMeasures.js': 3,
  'plugin/scripts/orchestrator/lib/deltaClass.js': 1,
  'plugin/scripts/orchestrator/lib/deltaReview.js': 2,
  'plugin/scripts/orchestrator/lib/findingLog.js': 1,
  'plugin/scripts/orchestrator/lib/fixPlateau.js': 1,
  'plugin/scripts/orchestrator/lib/logic/attempt.js': 9,
  'plugin/scripts/orchestrator/lib/logic/edit.js': 2,
  'plugin/scripts/orchestrator/lib/logic/external.js': 1,
  'plugin/scripts/orchestrator/lib/logic/focus.js': 2,
  'plugin/scripts/orchestrator/lib/logic/monitor.js': 2,
  'plugin/scripts/orchestrator/lib/logic/pick.js': 1,
  'plugin/scripts/orchestrator/lib/logic/results.js': 8,
  'plugin/scripts/orchestrator/lib/pulseSaid.js': 1,
  'plugin/scripts/orchestrator/lib/queueBoard.js': 2,
  'plugin/scripts/orchestrator/lib/queueGit.js': 2,
  'plugin/scripts/orchestrator/lib/queueHelpers.js': 2,
  'plugin/scripts/orchestrator/lib/queuePlan.js': 2,
  'plugin/scripts/orchestrator/lib/queueSchedule.js': 1,
  'plugin/scripts/orchestrator/lib/rescuePulse.js': 1,
  'plugin/scripts/orchestrator/lib/reviewItems.js': 2,
  'plugin/scripts/orchestrator/lib/statisticsSections.js': 2,
  'plugin/scripts/orchestrator/lib/store/logBackend.js': 4,
  'plugin/scripts/orchestrator/lib/stuckSweep.js': 1,
  'plugin/scripts/orchestrator/lib/timeLogRows.js': 3,
  'plugin/scripts/orchestrator/lib/usageLimit.js': 3,
  'plugin/scripts/orchestrator/lib/waitMode.js': 1,
  'plugin/scripts/orchestrator/queue-board/data/statistics.mjs': 4,
};
// cicd-RV109 (review KS-S53, tests L1, gap L2): the rule only sees files that exist, so an entry for a removed or renamed
// file would stay for ever and hand its count to a new file under the old name. The config load stops on one.
const baselineGone = Object.keys(DATE_PARSE_BASELINE).filter((f) => !fs.existsSync(path.join(__dirname, f)));
if (baselineGone.length)
  throw new Error(`DATE_PARSE_BASELINE in eslint.config.js names ${baselineGone.length} file(s) that no longer exist: ${baselineGone.join(', ')}. Remove each entry, or move it to the file's new path.`);

const lintGuard = { meta: { name: 'lint-guard' }, rules: { 'max-test-concurrency': maxTestConcurrency } };

const base = [
  // The gitignored folders too: agent worktrees under .claude/ are full repo copies, the rest is local work.
  { ignores: ['node_modules/**', '**/*.ts', 'coverage/**', '.claude/**', 'demo/**', 'media/**', 'plans/**', 'scripts/.queue/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { ecmaVersion: 'latest', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['error', UNUSED],
      // Off for this repo: the code checks for and strips control characters on purpose (one-line fields, ANSI codes,
      // text sent to GitHub), written as \u escapes (a raw control byte makes git treat the file as binary).
      'no-control-regex': 'off',
    },
  },
  { files: ['**/*.js', '**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  { files: ['**/*.mjs'], languageOptions: { sourceType: 'module' } },
  // The board's client: classic browser scripts loaded with defer from index.html. A top-level name is used by the
  // other scripts, so only local names count as unused, and builtinGlobals is off because each script's own top-level
  // names are in boardGlobals (a name declared twice in one file is still an error).
  {
    files: [`${BOARD}/**/*.js`],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, ...boardGlobals() } },
    rules: {
      'no-redeclare': ['error', { builtinGlobals: false }],
      'no-unused-vars': ['error', { ...UNUSED, vars: 'local' }],
    },
  },
  // GATE-LINT-1: rules from bugs fixed on main (each rule file names its bug, eslint-rules/). A rule with hits in the
  // existing code is 'warn' until those sites are fixed (counts in GATE-LINT-1's report), never mass disables; a rule
  // with none is 'error'. The board's browser client is left out.
  {
    files: ['plugin/scripts/orchestrator/**/*.{js,mjs,cjs}'],
    ignores: [`${BOARD}/**/*.js`],
    plugins: { local },
    rules: {
      'local/no-rm-lock-takeover': 'error',
      'local/no-unchecked-run-out': 'error',
      'local/archive-aware-stats': 'error',
      'local/date-parse-nan-guard': ['error', { baseline: DATE_PARSE_BASELINE }],
    },
  },
  // LINT-RULES-2: bug classes from 11.-12.12 as per-file AST rules, in place of the repo scan tests they replace
  // (renameGuard, claudeFolderGate, part 2 of networkTimeLimits, clientNameGate). The source under plugin/, scripts/ and
  // bench/, tests left out (the scans skipped them too).
  {
    files: ['plugin/**/*.{js,mjs,cjs}', 'scripts/**/*.{js,mjs,cjs}', 'bench/**/*.{js,mjs,cjs}'],
    ignores: [`${BOARD}/**/*.js`, '**/__tests__/**', '**/*.test.*'],
    plugins: { local },
    rules: {
      'local/no-direct-tmp-rename': ['error', { allow: TMP_RENAME_OK, rawAllowed: renameAllowed() }],
      'local/no-unbounded-spawn': 'error',
      'local/no-unquoted-git-paths': 'error',
      'local/no-bare-pid-alive': 'error',
      'local/no-hardcoded-claude-dir': 'error',
    },
  },
  // SHARD-BAL: a repo script with exports runs its command only behind an import.meta entry guard.
  {
    files: ['scripts/**/*.mjs'],
    ignores: ['**/__tests__/**', '**/*.test.*'],
    plugins: { local },
    rules: { 'local/no-side-effect-in-exported-script': 'error' },
  },
  // LINT-GUARD-1: a detached start hides its windows (DETACHED_HIDE above). Before the client-name block, which repeats it.
  {
    files: ['plugin/scripts/**/*.{js,mjs,cjs}', 'scripts/**/*.{js,mjs,cjs}'],
    rules: { 'no-restricted-syntax': ['error', DETACHED_HIDE] },
  },
  // The core never asks for the client name (was clientNameGate.test.ts): outside lib/clients/ no comparison with, or
  // switch case on, a client id. The core asks the adapter (lib/clients/index.js clientFor) for its capabilities.
  {
    files: ['plugin/scripts/orchestrator/**/*.{js,mjs}'],
    ignores: ['plugin/scripts/orchestrator/lib/clients/**', '**/__tests__/**'],
    rules: { 'no-restricted-syntax': ['error', ...CLIENT_NAME_CHECKS, DETACHED_HIDE] },
  },
  // LINT-GUARD-1: at most 3 concurrent tests per file (TEST_CONCURRENCY above).
  {
    files: ['tests/**/*.{js,mjs,cjs}'],
    rules: { 'no-restricted-syntax': ['error', TEST_CONCURRENCY] },
  },
  // A hook answers with one JSON object on stdout and the pulse with its lines: no child writes into them. The pulse's
  // split files under cli/pulse/ too (LINT-GUARD-2: SPLIT-PULSE-1 moved its writes into cli/pulse/act.mjs).
  {
    files: [
      'plugin/scripts/orchestrator/hook-*.mjs',
      'plugin/scripts/orchestrator/cli/pulseCheck.mjs',
      'plugin/scripts/orchestrator/cli/pulse/**/*.mjs',
    ],
    plugins: { local },
    rules: { 'local/no-inherit-stdout': 'error' },
  },
];

// TEST-LEVEL-1: keep unit logic out of the E2E fork pool (eslint-rules/no-spawn-in-unit-tests.mjs). The rule is an ES
// module (it reads UNIT_SIGNS from scripts/test-pools.mjs), and require() of an ES module throws on Node 20 and on 22
// before 22.12 (engines is >=20), so it is loaded with import() and the config is a Promise, which ESLint 9 awaits.
// LINT-GUARD-1: every .ts test comes back in, read as text (textParser, the recommended rules off as for the lib tests)
// for the maxConcurrency check only.
const tsTests = (textParser) => [
  { ignores: ['!tests/**/*.ts'] },
  {
    files: ['tests/**/*.ts'],
    languageOptions: { parser: textParser },
    plugins: { 'lint-guard': lintGuard },
    rules: {
      ...Object.fromEntries(Object.keys(js.configs.recommended.rules).map((r) => [r, 'off'])),
      'lint-guard/max-test-concurrency': 'error',
    },
  },
];
// TEST-HYGIENE-BUGS-1 (test audit 18.12, part 5): the test hygiene rules over every test file (eslint-rules/test-hygiene.mjs,
// text-based like TEST-LEVEL-1), and local/no-bare-pid-alive for the parsed tests (the rule's .ts twin is in that file).
const testHygiene = (configs) => [
  ...configs,
  {
    files: ['tests/**/*.{js,mjs,cjs}'],
    plugins: { local },
    rules: { 'local/no-bare-pid-alive': 'error' },
  },
];
module.exports = Promise.all([import('./eslint-rules/no-spawn-in-unit-tests.mjs'), import('./eslint-rules/test-hygiene.mjs')]).then(
  ([{ configs, textParser }, hygiene]) => [...base, ...tsTests(textParser), ...configs, ...testHygiene(hygiene.configs)],
);
