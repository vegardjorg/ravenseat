// RuleTester for local/no-unquoted-git-paths. The first invalid case is the original bug (HF-6: a path list from git with
// quoting on, so a path with a non-ASCII letter never matched the owned file); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-unquoted-git-paths.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-unquoted-git-paths', rule, {
  valid: [
    // The fix (HF-6): core.quotepath off in front of the path list.
    `spawnSync('git', ['-c', 'core.quotepath=false', 'diff', '--name-only', range], { encoding: 'utf8' });`,
    `execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' });`,
    `spawnSync('git', [...QUOTE_OFF, 'diff', '--name-only', range]);`,
    // A content diff, a status for "anything changed", and a variable subcommand say nothing about paths.
    `spawnSync('git', ['diff', range]);`,
    `spawnSync('git', ['status', '--porcelain']);`,
    `spawnSync('git', [sub, '--name-only']);`,
    // The repo's git helpers put quotepath off themselves; a helper is only read when named.
    `git(['diff', '--name-only', range]);`,
  ],
  invalid: [
    // The original bug (HF-6): the changed paths read with quoting on.
    { code: `spawnSync('git', ['diff', '--name-only', \`\${base}...\${ref}\`], { encoding: 'utf8' });`, errors: [{ messageId: 'quoted' }] },
    { code: `execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others']);`, errors: [{ messageId: 'quoted' }] },
    { code: `spawnSync('git', ['-C', cwd, 'log', '--format=', '--name-only', range]);`, errors: [{ messageId: 'quoted' }] },
    { code: `spawn('git', ['show', '--name-status', sha]);`, errors: [{ messageId: 'quoted' }] },
    { code: `gitList(['diff-tree', '--name-only', '-r', sha]);`, options: [{ helpers: ['gitList'] }], errors: [{ messageId: 'quoted' }] },
  ],
});
