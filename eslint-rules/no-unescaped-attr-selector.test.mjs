import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-unescaped-attr-selector.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'script' } });

tester.run('no-unescaped-attr-selector', rule, {
  valid: [
    'room.querySelector(`[data-scroll="${CSS.escape(n)}"]`);',
    'document.querySelectorAll(`[data-focus="${CSS.escape(k)}"]`);',
    'room.querySelector(`[data-id="${escapeAttr(id)}"]`);',
    'room.querySelector(".plain-class");',
    'room.querySelector(`.${cls}`);',
  ],
  invalid: [
    {
      code: 'room.querySelector(`[data-scroll="${n}"]`);',
      errors: [{ messageId: 'unescaped' }],
    },
    {
      code: "document.querySelectorAll(`[data-entry='${id}']`);",
      errors: [{ messageId: 'unescaped' }],
    },
  ],
});
