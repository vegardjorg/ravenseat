// RuleTester for local/date-parse-nan-guard. The first invalid case is the original bug
// (lib/clients/claude/ownerPending.js before 50f85472); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './date-parse-nan-guard.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('date-parse-nan-guard', rule, {
  valid: [
    // The fix (audit 11.12): the time is kept and tested before the compare.
    `const live = queued.filter((q) => {
       const t = Date.parse(q.at);
       return Number.isFinite(t) && now - t <= MAX;
     });`,
    `const ok = Number.isFinite(Date.parse(x));`,
    `function f(x) { const t = Date.parse(x); if (Number.isNaN(t)) return; if (t < now) go(); }`,
    `const ms = Date.parse(a) || 0;`,
    `const sorted = rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));`,
    `if (other.parse(x) < 3) go();`,
  ],
  invalid: [
    // The original bug: a broken time compared false, so the entry was kept for ever.
    {
      code: `const live = queued.filter((q) => !(now - Date.parse(q.at) > MAX));`,
      errors: [{ messageId: 'compare' }],
    },
    {
      code: `if (Date.parse(o.at) < cutoff) drop(o);`,
      errors: [{ messageId: 'compare' }],
    },
    {
      code: `if (Date.parse(a) >= Date.parse(b)) go();`,
      errors: [{ messageId: 'compare' }, { messageId: 'compare' }],
    },
    {
      code: `const old = Date.parse(x) + DAY <= now;`,
      errors: [{ messageId: 'compare' }],
    },
  ],
});
