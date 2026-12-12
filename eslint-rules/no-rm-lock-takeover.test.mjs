// RuleTester for local/no-rm-lock-takeover. The first invalid case is the original bug (hook-dialog-alert.mjs before
// 50f85472); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-rm-lock-takeover.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-rm-lock-takeover', rule, {
  valid: [
    // The fix (audit 11.12): the dead lock is renamed aside; only the aside copy is removed.
    `function take() {
       try {
         const gone = lock + '.dead-' + process.pid;
         fs.renameSync(lock, gone);
         fs.rmSync(gone, { force: true });
         fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
         return true;
       } catch { return false; }
     }`,
    // A remove with no exclusive create after it.
    `fs.rmSync(lock, { force: true }); fs.writeFileSync(lock, 'x');`,
    // The create in a nested function is another flow.
    `fs.rmSync(lock); later(() => fs.writeFileSync(lock, 'x', { flag: 'wx' }));`,
    // The create first, then the remove (a give-back).
    `fs.writeFileSync(lock, 'x', { flag: 'wx' }); fs.rmSync(lock);`,
  ],
  invalid: [
    // The original bug: a second waiter's remove deleted the lock the first had just taken.
    {
      code: `function take() {
               try {
                 if (alive(lockPid(dir))) return false;
                 fs.rmSync(lock, { force: true });
                 fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
                 return true;
               } catch { return false; }
             }`,
      errors: [{ messageId: 'takeover' }],
    },
    {
      code: `fs.unlinkSync(p); const fd = fs.openSync(p, 'wx');`,
      errors: [{ messageId: 'takeover' }],
    },
    {
      code: `fs.rmSync(path.join(d, 'lock')); if (ok) { fs.writeFileSync(path.join(d, 'lock'), '1', { flag: 'wx' }); }`,
      errors: [{ messageId: 'takeover' }],
    },
  ],
});
