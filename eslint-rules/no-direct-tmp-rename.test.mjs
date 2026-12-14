// RuleTester for local/no-direct-tmp-rename. The first invalid case is the original bug (GL-3, 5f512dd3: a tmp renamed
// by hand and left behind when the rename failed); the first valid case is its fix (fileBackend.writeText).
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-direct-tmp-rename.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });
const LIB = 'plugin/scripts/orchestrator/lib';

tester.run('no-direct-tmp-rename', rule, {
  valid: [
    // The fix (GL-3): the storage layer writes the tmp, renames it and removes it on a failure.
    `require('./store/fileBackend.js').writeText(file, text);`,
    // The tmp removed in the catch or the finally of the try around the rename.
    `const tmp = file + '.tmp'; try { fs.writeFileSync(tmp, t); renameWithRetry(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }`,
    `try { fs.writeFileSync(tmp, t); SF.renameWithRetry(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }`,
    // Not a tmp: a lock renamed aside (renameWithRetry), and the storage layer itself.
    `renameWithRetry(file, aside);`,
    { code: `f.renameSync(tmp, file);`, filename: `${LIB}/stateFile.js` },
    { code: `SF.renameWithRetry(tmp, file, { fs: f });`, filename: `${LIB}/store/fileBackend.js` },
    // A raw rename inside the allow list's count.
    {
      code: `fs.renameSync(lock, gone); fs.renameSync(gone, lock);`,
      filename: `${LIB}/gateQueue.js`,
      options: [{ rawAllowed: { [`${LIB}/gateQueue.js`]: { count: 2 } } }],
    },
  ],
  invalid: [
    // The original bug (GL-3): the tmp stays behind when the rename fails.
    {
      code: "const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); renameWithRetry(tmp, file);",
      errors: [{ messageId: 'tmp' }],
    },
    { code: `fs.writeFileSync(file + '.tmp', t); fs.renameSync(file + '.tmp', file);`, errors: [{ messageId: 'tmp' }] },
    // A catch that removes another file does not clean the tmp up.
    { code: `try { renameWithRetry(tmp, file); } catch { fs.rmSync(other); }`, errors: [{ messageId: 'tmp' }] },
    // A raw rename (renameGuard): beyond the allowed count, or in a file without an entry.
    { code: `fs.renameSync(a, b);`, errors: [{ messageId: 'raw' }] },
    {
      code: `fs.renameSync(lock, gone); fs.renameSync(gone, lock); fs.renameSync(x, y);`,
      filename: `${LIB}/gateQueue.js`,
      options: [{ rawAllowed: { [`${LIB}/gateQueue.js`]: { count: 2 } } }],
      errors: [{ messageId: 'raw', line: 1, column: 55 }],
    },
  ],
});
