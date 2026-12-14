// RuleTester for local/no-side-effect-in-exported-script. The first invalid case is the original bug (SHARD-BAL /
// PHASE-RECURSE-1: scripts/test-phases.mjs ran its phases when a test imported it for one export); the first valid case
// is its fix (the run behind an import.meta entry guard).
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-side-effect-in-exported-script.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-side-effect-in-exported-script', rule, {
  valid: [
    // The fix: the entry block runs only when the file is the command.
    `export function phases() { return []; }\nif (import.meta.url === pathToFileURL(process.argv[1]).href) main();`,
    `export const x = 1;\nif (isMain(import.meta.url)) { const r = spawnSync('npx', ['vitest']); process.exit(r.status); }`,
    // A plain command script without exports may run at the top.
    `main();\nspawnSync('git', ['status']);`,
    // Inside a function: runs only when called.
    `export function run() { return spawnSync('git', ['status']); }`,
    // A method named run on an object is not the script's run.
    `export const a = 1;\nconst r = runner.run();`,
  ],
  invalid: [
    // The original bug: importing the file for one export ran the phases.
    { code: `export function phases() { return []; }\nmain();`, errors: [{ messageId: 'sideEffect' }] },
    { code: `export const a = 1;\nawait main().catch(() => process.exit(1));`, errors: [{ messageId: 'sideEffect' }] },
    { code: `export const a = 1;\nconst r = spawnSync('git', ['status']);`, errors: [{ messageId: 'sideEffect' }] },
    { code: `export default 1;\nif (process.env.CI) execSync('npm test');`, errors: [{ messageId: 'sideEffect' }] },
  ],
});
