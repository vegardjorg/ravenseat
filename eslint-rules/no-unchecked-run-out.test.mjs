// RuleTester for local/no-unchecked-run-out. The first invalid case is the original bug (cli/merge.mjs before
// 50f85472); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-unchecked-run-out.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-unchecked-run-out', rule, {
  valid: [
    // The fix (audit 11.12): the code is read before the output.
    `const diffRun = gitRun(['diff', 'a...b']);
     if (diffRun.code !== 0) stop('its diff could not be read');
     const diff = diffRun.out;`,
    `function f() {
       const r = spawnSync('git', ['status'], { encoding: 'utf8' });
       return r.status === 0 ? r.stdout : null;
     }`,
    `const { code, out } = gitRun(['log']); if (code) throw new Error(out);`,
    // Handed on whole: the reader checks it.
    `function f() { const r = gitRun(['log']); return r; }`,
    `const r = gitRun(['log']); report(r); use(r.out);`,
    // Not a run helper.
    `const r = other(['log']); use(r.out);`,
    `const s = gitOut(['log']).trim();`,
    `function f() { const r = gitRun(['log']); if (!r.ok) return; use(r.out); }`,
  ],
  invalid: [
    // The original bug: an unreadable diff read as empty (fail open).
    {
      code: `const diff = gitRun(['diff', 'a...b']).out;`,
      errors: [{ messageId: 'direct' }],
    },
    {
      code: `const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();`,
      errors: [{ messageId: 'direct' }],
    },
    {
      code: `const dirty = spawnSync('git', ['status', '--porcelain']); if ((dirty.stdout ?? '').trim()) stop();`,
      errors: [{ messageId: 'unchecked' }],
    },
    {
      code: `const { out } = gitRun(['diff']); use(out);`,
      errors: [{ messageId: 'unchecked' }],
    },
    {
      code: `async function f() { const out = (await runGit(['x'])).out; return out; }`,
      errors: [{ messageId: 'direct' }],
    },
    {
      code: `const r = cp.spawnSync('git', ['x']); use(r.stdout);`,
      errors: [{ messageId: 'unchecked' }],
    },
  ],
});
