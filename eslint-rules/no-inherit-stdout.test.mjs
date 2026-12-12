// RuleTester for local/no-inherit-stdout. The first invalid case is the original bug (cli/pulseCheck.mjs before
// 50f85472); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-inherit-stdout.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-inherit-stdout', rule, {
  valid: [
    // The fix (audit 11.12): piped, the last line carried.
    `const r = spawnSync(process.execPath, [script, '--ci-recheck'], { encoding: 'utf8', stdio: 'pipe', timeout: 30000 });`,
    `spawnSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] });`,
    `const o = { stdio: 'ignore' };`,
    `const o = { other: 'inherit' };`,
  ],
  invalid: [
    // The original bug: the recheck printed straight into the pulse's one-line contract.
    {
      code: `spawnSync(process.execPath, [script, '--ci-recheck'], { stdio: 'inherit', timeout: 30000 });`,
      errors: [{ messageId: 'inherit' }],
    },
    {
      code: `spawn(cmd, args, { stdio: ['ignore', 'inherit', 'pipe'] });`,
      errors: [{ messageId: 'inherit' }],
    },
    {
      code: `execFileSync(cmd, args, { 'stdio': 'inherit' });`,
      errors: [{ messageId: 'inherit' }],
    },
  ],
});
