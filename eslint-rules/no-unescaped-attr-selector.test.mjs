import { createRequire } from 'node:module';
import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';

const require = createRequire(import.meta.url);
const rule = require('./no-unescaped-attr-selector.js');

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022 } });

tester.run('no-unescaped-attr-selector', rule, {
  valid: [
    'el.querySelector(`[data-scroll="${CSS.escape(n)}"]`)',
    'el.querySelector(`[data-key="${escapeAttr(a)}-${escapeAttr(b)}"]`)',
    'el.querySelector(`[data-id="${cssEscape(id)}"]`)',
    'el.querySelector("[data-scroll=top]")',
  ],
  invalid: [
    {
      code: 'el.querySelector(`[data-scroll="${n}"]`)',
      errors: [{ messageId: 'unescaped' }],
    },
    {
      code: 'el.querySelector(`[data-key="${a}-${b}"]`)',
      errors: [{ messageId: 'unescaped' }, { messageId: 'unescaped' }],
    },
    {
      code: 'el.querySelector(`[data-scroll=${n}]`)',
      errors: [{ messageId: 'unescaped' }],
    },
    {
      code: 'el.querySelector(`[data-id="${escapeHtml(id)}"]`)',
      errors: [{ messageId: 'unescaped' }],
    },
  ],
});
