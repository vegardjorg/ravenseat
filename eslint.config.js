// ESLint flat config: a minimal lint gate (LINT-1, `npm run lint`). Only rules that catch real bugs: @eslint/js
// recommended (no-undef, no-unused-vars, no-unreachable, no-dupe-keys, no-redeclare, ...), no style rules, no prettier.
// The .ts tests are left out for now: there is no TypeScript parser in the dev dependencies.
const fs = require('node:fs');
const path = require('node:path');
const js = require('@eslint/js');
const globals = require('globals');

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

module.exports = [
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
];
