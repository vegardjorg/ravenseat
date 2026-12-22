import { createRequire } from 'node:module';
import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';

const require = createRequire(import.meta.url);
const rule = require('./no-sync-io-in-loop.js');

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022 } });

tester.run('no-sync-io-in-loop', rule, {
  valid: [
    'const c = cfg(); for (const x of items) { use(c, x); }',
    'for (const x of cfg().items) { use(x); }',
    'for (const x of items) { const fn = () => cfg(); register(fn); }',
    'for (const x of items) { // sync-io-ok: intentional\n cfg(); }',
  ],
  invalid: [
    {
      code: 'for (const x of items) { cfg(); }',
      errors: [{ messageId: 'hoistLookup' }],
    },
    {
      code: 'items.map((x) => CL.currentHost());',
      errors: [{ messageId: 'hoistLookup' }],
    },
    {
      code: 'items.sort((a, b) => QC.config(opts).order);',
      errors: [{ messageId: 'hoistLookup' }],
    },
    {
      code: 'for (const x of items) { require("./queueConfig.js").config(); }',
      errors: [{ messageId: 'hoistLookup' }],
    },
  ],
});
