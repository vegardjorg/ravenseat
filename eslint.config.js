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
      'local/date-parse-nan-guard': 'warn', // 70 sites on 12.12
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
  // LINT-RULES-2: the remaining sites are in guard files a queue track may not change (owner grant asked); 'warn' for
  // exactly those files until they are fixed, then this block goes.
  {
    files: ['plugin/scripts/orchestrator/merge-track.mjs'],
    rules: { 'local/no-unchecked-run-out': 'warn' }, // 2 sites: tip.stdout (154) and r.stdout (464) with no status read
  },
  {
    files: ['plugin/scripts/orchestrator/hook-push-guard.mjs'],
    rules: { 'local/no-unquoted-git-paths': 'warn' }, // 1 site: git log --name-only (472) without core.quotepath=false
  },
  {
    files: ['plugin/scripts/orchestrator/hook-dialog-alert.mjs', 'plugin/scripts/orchestrator/lib/processGuard.js'],
    rules: { 'local/no-bare-pid-alive': 'warn' }, // 1 site each: a local alive(pid) beside lib/pidIdentity.js pidAlive
  },
  // SHARD-BAL: a repo script with exports runs its command only behind an import.meta entry guard.
  {
    files: ['scripts/**/*.mjs'],
    ignores: ['**/__tests__/**', '**/*.test.*'],
    plugins: { local },
    rules: { 'local/no-side-effect-in-exported-script': 'error' },
  },
  // The core never asks for the client name (was clientNameGate.test.ts): outside lib/clients/ no comparison with, or
  // switch case on, a client id. The core asks the adapter (lib/clients/index.js clientFor) for its capabilities.
  {
    files: ['plugin/scripts/orchestrator/**/*.{js,mjs}'],
    ignores: ['plugin/scripts/orchestrator/lib/clients/**', '**/__tests__/**'],
    rules: { 'no-restricted-syntax': ['error', ...CLIENT_NAME_CHECKS] },
  },
  // A hook answers with one JSON object on stdout and the pulse with its lines: no child writes into them.
  {
    files: ['plugin/scripts/orchestrator/hook-*.mjs', 'plugin/scripts/orchestrator/cli/pulseCheck.mjs'],
    plugins: { local },
    rules: { 'local/no-inherit-stdout': 'error' },
  },
];

// TEST-LEVEL-1: keep unit logic out of the E2E fork pool (eslint-rules/no-spawn-in-unit-tests.mjs). The rule is an ES
// module (it reads UNIT_SIGNS from scripts/test-pools.mjs), and require() of an ES module throws on Node 20 and on 22
// before 22.12 (engines is >=20), so it is loaded with import() and the config is a Promise, which ESLint 9 awaits.
module.exports = import('./eslint-rules/no-spawn-in-unit-tests.mjs').then(({ configs }) => [...base, ...configs]);
