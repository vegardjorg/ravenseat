// RuleTester for local/no-hardcoded-claude-dir (was claudeFolderGate.test.ts). The first invalid case is the original
// bug (GitHub issue #6: the transcript reader built ~/.claude itself and missed CLAUDE_CONFIG_DIR); the first valid case
// is its fix (claudeDir from lib/clients/claude/folder.js).
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-hardcoded-claude-dir.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });

tester.run('no-hardcoded-claude-dir', rule, {
  valid: [
    // The fix (issue #6): the folder from the one place that knows CLAUDE_CONFIG_DIR.
    `const dir = path.join(require('./clients/claude/folder.js').claudeDir(), 'projects', slug(x));`,
    // A project's own .claude folder, and prose.
    `path.join(root, '.claude', 'settings.json');`,
    `// <home>/.claude/projects/<slug>`,
    'const s = `${root}/.claude/worktrees`;',
    // The home folder's own copy, marked on the line.
    `path.join(home, '.claude', 'x'); // claude-folder-ok: the home folder's own copy`,
    // The helper itself.
    { code: `function claudeDir(env, home = os.homedir()) { return path.join(home, '.claude'); }`, filename: 'plugin/scripts/orchestrator/lib/clients/claude/folder.js' },
  ],
  invalid: [
    // The original bug (issue #6): the transcript reader found no agents with CLAUDE_CONFIG_DIR set.
    { code: `return path.join(home, '.claude', 'projects', slug(x));`, languageOptions: { parserOptions: { ecmaFeatures: { globalReturn: true } } }, errors: [{ messageId: 'home' }] },
    { code: `const d = path.join(os.homedir(), '.claude');`, errors: [{ messageId: 'home' }] },
    { code: 'const d = `${os.homedir()}/.claude/settings.json`;', errors: [{ messageId: 'home' }] },
    { code: `const d = path.resolve(homeDir, '.claude/projects');`, errors: [{ messageId: 'home' }] },
  ],
});
