import { createRequire } from 'node:module';
import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';

const require = createRequire(import.meta.url);
const rule = require('./no-new-regexp-in-loop.js');

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022 } });

tester.run('no-new-regexp-in-loop', rule, {
  valid: [
    'const re = new RegExp("foo"); for (const x of items) { re.test(x); }',
    'for (const m of text.matchAll(new RegExp("foo", "g"))) { use(m); }',
    'for (const x of items) { const fn = () => new RegExp("foo"); register(fn); }',
    'for (const KEY of keys) { new RegExp(KEY).test(s); }',
    'for (const x of items) { new RegExp("foo", "g").exec(x); }',
  ],
  invalid: [
    {
      code: 'for (const x of items) { new RegExp("foo").test(x); }',
      errors: [{ messageId: 'hoist' }],
    },
    {
      code: 'items.filter((x) => new RegExp(`^${PREFIX}$`).test(x));',
      errors: [{ messageId: 'hoist' }],
    },
    {
      code: 'for (const x of items) { [...x.matchAll(new RegExp("foo", "g"))]; }',
      errors: [{ messageId: 'hoist' }],
    },
  ],
});
