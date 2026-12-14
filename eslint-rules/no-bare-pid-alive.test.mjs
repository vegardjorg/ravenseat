// RuleTester for local/no-bare-pid-alive. The first invalid case is the original bug (GL-2: a stored holder judged alive
// with process.kill(pid, 0) alone, so a reused pid kept a dead lock); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-bare-pid-alive.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });
const LIB = 'plugin/scripts/orchestrator/lib';

tester.run('no-bare-pid-alive', rule, {
  valid: [
    // The fix (GL-2): the holder judged with its start time, or the one bare check in lib/pidIdentity.js.
    `const PI = require('./pidIdentity.js'); if (!PI.holderAlive(holder)) takeOver();`,
    `const alive = require('./pidIdentity.js').pidAlive(pid);`,
    { code: `try { process.kill(n, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }`, filename: `${LIB}/pidIdentity.js` },
    { code: `process.kill(n, 0);`, filename: `${LIB}/mergeLock.js` },
    // A real signal is not a liveness check.
    `process.kill(pid, 'SIGTERM');`,
    `child.kill(0);`,
  ],
  invalid: [
    // The original bug (GL-2): a reused pid looks alive for ever.
    { code: `function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }`, errors: [{ messageId: 'bare' }] },
    { code: `process.kill(Number(row.pid), 0);`, filename: `${LIB}/queueLock.js`, errors: [{ messageId: 'bare' }] },
  ],
});
