import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-sync-io-in-loop.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });

tester.run('no-sync-io-in-loop', rule, {
  valid: [
    'const host = CL.currentHost(); const c = cfg(); items.filter((o) => check(o, host, c));',
    'for (const x of list) { /* sync-io-ok: intentional per-iteration reload */ cfg(); }',
    'function f() { return CL.currentHost(); }',
  ],
  invalid: [
    {
      code: 'tasks.filter((o) => clientWait(o, CL.currentHost()) == null);',
      errors: [{ messageId: 'hoistLookup' }],
    },
    {
      code: 'for (const t of tasks) { const c = cfg(); use(t, c); }',
      errors: [{ messageId: 'hoistLookup' }],
    },
    {
      code: 'tasks.map((t) => QC.config());',
      errors: [{ messageId: 'hoistLookup' }],
    },
  ],
});
