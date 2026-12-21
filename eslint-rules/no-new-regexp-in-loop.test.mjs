import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-new-regexp-in-loop.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });

tester.run('no-new-regexp-in-loop', rule, {
  valid: [
    'const RE = new RegExp(`${AT_START}cat\\b`, "i"); for (const x of list) RE.test(x);',
    'for (const name of names) { const re = new RegExp(`\\\\b${name}\\\\b`); re.test(src); }',
    'items.filter((x) => new RegExp(x.pattern).test(s));',
  ],
  invalid: [
    {
      code: 'for (const x of list) { new RegExp(`${AT_START}cat`, "i").test(x); }',
      errors: [{ messageId: 'hoist' }],
    },
    {
      code: 'items.filter((c) => new RegExp("foo|bar", "i").test(c));',
      errors: [{ messageId: 'hoist' }],
    },
  ],
});
