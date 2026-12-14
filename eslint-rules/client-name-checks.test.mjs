// RuleTester for the client name checks (no-restricted-syntax selectors in client-name-checks.js, was
// clientNameGate.test.ts): a comparison with a client id or a switch case on one fails; paths and prose do not.
import { createRequire } from 'node:module';
import { describe, it } from 'vitest';
import { Linter, RuleTester } from 'eslint';

const require = createRequire(import.meta.url);
const { CLIENT_NAME_CHECKS } = require('./client-name-checks.js');

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const rule = new Linter({ configType: 'eslintrc' }).getRules().get('no-restricted-syntax');
const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const options = CLIENT_NAME_CHECKS;
const err = [{ messageId: 'restrictedSyntax' }];

tester.run('client-name-checks', rule, {
  valid: [
    // The fix: the core asks the adapter, never the name.
    { code: `clientFor(o.client).id === adapter.id;`, options },
    { code: `path.join('.claude', 'worktrees');`, options },
    { code: `const dir = '.claude/worktrees/queue-' + id;`, options },
    { code: `// the Claude Code adapter: if (client === 'claude')`, options },
    { code: `const s = "if (client === 'claude')";`, options },
    { code: 'if (x === `claude-${v}`) f();', options },
  ],
  invalid: [
    { code: `if (client === 'claude') f();`, options, errors: err },
    { code: `if (x.client !== "codex") f();`, options, errors: err },
    { code: `if ('antigravity' == id) f();`, options, errors: err },
    { code: 'switch (c) { case `codex`: break; }', options, errors: err },
    { code: `switch (c) { case 'claude': break; }`, options, errors: err },
    { code: `if (c == 'Claude') f();`, options, errors: err },
  ],
});
