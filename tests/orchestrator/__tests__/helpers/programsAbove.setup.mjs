// Runs in every test worker (vitest.config.mjs setupFiles). A command a test starts with an environment of its own also
// loads programsAbove.cjs, so it reads the made list of the programs above it, not the machine's.
//
// Why (CI-4aff35e): the config puts the --require in the run's NODE_OPTIONS, but a test that builds its child's environment
// from a short list (ownerWait.test.ts) or sets its own NODE_OPTIONS dropped it. Its owner calls then each started
// PowerShell for the whole process list. Only the --require is added, on a copy; without `env` a child inherits it anyway.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const PART = `--require "${fileURLToPath(new URL('./programsAbove.cjs', import.meta.url)).replace(/\\/g, '/')}"`;
const MARK = Symbol.for('ravenseat.programsAbove');

const withList = (env) => (env.NODE_OPTIONS?.includes('programsAbove.cjs') ? env : { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} ${PART}`.trim() });
const withEnv = (args) => args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) && a.env ? { ...a, env: withList(a.env) } : a));
const wrap = (original) =>
  function (...args) {
    return original.apply(this, withEnv(args));
  };

// The unit project runs many files in one worker: wrapped once.
if (!cp[MARK]) {
  Object.defineProperty(cp, MARK, { value: true });
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const original = cp[name];
    const wrapped = wrap(original);
    // Its marks stay (lib/hideWindows.cjs), and exec and execFile keep their promise form.
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    if (original[promisify.custom]) Object.defineProperty(wrapped, promisify.custom, { value: wrap(original[promisify.custom]), configurable: true });
    cp[name] = wrapped;
  }
  syncBuiltinESMExports();
}
