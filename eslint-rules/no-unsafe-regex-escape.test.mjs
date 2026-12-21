import { createRequire } from 'node:module';
import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';

const require = createRequire(import.meta.url);
const rule = require('./no-unsafe-regex-escape.js');

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022 } });

tester.run('no-unsafe-regex-escape', rule, {
  valid: [
    'new RegExp(`\\\\b${escapeRe(name)}\\\\b`)',
    'new RegExp(name.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"))',
    'new RegExp("^foo$")',
  ],
  invalid: [
    {
      code: 'new RegExp(`\\\\b${name.replace(/\\$/g, "\\\\$")}\\\\b`)',
      errors: [{ messageId: 'partialEscape' }],
    },
    {
      code: 'new RegExp("^" + name.replace(/\\./g, "\\\\.") + "$")',
      errors: [{ messageId: 'partialEscape' }],
    },
  ],
});
