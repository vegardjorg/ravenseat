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

// LINT-GUARD-2: the per-file ratchet. A file may keep its baseline count of unguarded sites; one above it fails with
// every site listed, and a file with no baseline entry has 0.
const TWO = `if (Date.parse(a) < b) go();\nif (Date.parse(c) > d) go();`;
const baseline = (counts) => [{ baseline: counts }];
// An absolute path with the platform's separator (no node:path here: a rule test imports only vitest, eslint and
// relative files, so it stays in the unit pool, scripts/test-pools.mjs).
const ABS = (...parts) => [process.cwd(), ...parts].join(process.platform === 'win32' ? '\\' : '/');
tester.run('date-parse-nan-guard (baseline)', rule, {
  valid: [
    { code: TWO, filename: 'src/old.js', options: baseline({ 'src/old.js': 2 }) },
    { code: `const t = Date.parse(a);`, filename: 'src/new.js', options: baseline({ 'src/old.js': 2 }) },
    // ESLint passes absolute paths (backslashes on Windows): the key is the path relative to cwd with forward slashes.
    { code: TWO, filename: ABS('src', 'deep', 'old.js'), options: baseline({ 'src/deep/old.js': 2 }) },
    { code: TWO, filename: './src/old.js', options: baseline({ 'src/old.js': 2 }) },
  ],
  invalid: [
    {
      code: `${TWO}\nif (Date.parse(e) <= f) go();`,
      filename: ABS('src', 'deep', 'old.js'),
      options: baseline({ 'src/deep/old.js': 2 }),
      errors: [{ messageId: 'overBaseline' }, { messageId: 'overBaseline' }, { messageId: 'overBaseline' }],
    },
    // The baseline only goes down: a file under its count is flagged until the entry is lowered.
    {
      code: `if (Date.parse(a) < b) go();`,
      filename: ABS('src', 'deep', 'old.js'),
      options: baseline({ 'src/deep/old.js': 2 }),
      errors: [{ messageId: 'staleBaseline', data: { count: 1, allowed: 2, file: 'src/deep/old.js' }, line: 1 }],
    },
    {
      code: `const t = Date.parse(a);`,
      filename: 'src/old.js',
      options: baseline({ 'src/old.js': 1 }),
      errors: [{ messageId: 'staleBaseline', data: { count: 0, allowed: 1, file: 'src/old.js' } }],
    },
    {
      code: `${TWO}\nif (Date.parse(e) <= f) go();`,
      filename: 'src/old.js',
      options: baseline({ 'src/old.js': 2 }),
      errors: [{ messageId: 'overBaseline' }, { messageId: 'overBaseline' }, { messageId: 'overBaseline' }],
    },
    {
      code: `if (Date.parse(a) < b) go();`,
      filename: 'src/new.js',
      options: baseline({ 'src/old.js': 2 }),
      errors: [{ messageId: 'overBaseline', data: { count: 1, allowed: 0 } }],
    },
  ],
});
