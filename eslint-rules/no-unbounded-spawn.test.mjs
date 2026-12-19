// RuleTester for local/no-unbounded-spawn (was part 2 of networkTimeLimits.test.ts). The first invalid case is the
// original bug (ARK-1 T3: gh in gates.mjs with no time limit); the first valid case is its fix (ghSpawn with a cap).
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './no-unbounded-spawn.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-unbounded-spawn', rule, {
  valid: [
    "spawnSync('gh', ['pr'], hw['other']({ cwd }));",
    // The fix (ARK-1 T3): gh through the bounded helper.
    `const r = ghSpawn(['pr', 'view'], { cwd, timeoutMs: 30000 });`,
    `spawnSync('gh', ['run', 'list'], { encoding: 'utf8', timeout: 30000 });`,
    // The helper itself may pass its cap on as a variable.
    `function ghSpawn(args, o) { return spawnSync(o.bin ?? 'gh', args, { timeout: o.timeoutMs }); }`,
    `function gitRemote(args) { return git(['fetch', ...args]); }`,
    // A local git or node child ends; an async spawn does not block; options from a variable are the caller's.
    `spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });`,
    `spawnSync(process.execPath, [script], { encoding: 'utf8' });`,
    `spawn('gh', ['run', 'watch']);`,
    `spawnSync('gh', args, opts);`,
    `spawnSync('gh', args, { ...base });`,
    `git(['fetch', REMOTE], { timeout: 120000 });`,
    `spawnSync('sh', ['-c', cmd], { shell: false });`,
    // LINT-GUARD-2: the object inside a direct hiddenStart(...) is read as the options; one with a timeout passes, a
    // variable inside it stays the caller's.
    `spawnSync('gh', ['pr', 'view'], hiddenStart({ encoding: 'utf8', timeout: 30000 }));`,
    `spawnSync('gh', ['pr', 'view'], hw.hiddenStart({ ...base }));`,
    `spawnSync('gh', ['pr', 'view'], hiddenStart(opts));`,
    `spawnSync('git', ['status'], hiddenStart({ encoding: 'utf8' }));`,
    `git(['fetch', REMOTE], hiddenStart({ timeout: 120000 }));`,
  ],
  invalid: [
    { code: "spawnSync('gh', ['pr'], (0, hw.hiddenStart)({ cwd }));", errors: [{ messageId: 'unbounded' }] },
    { code: "spawnSync('gh', ['pr'], hw?.hiddenStart({ cwd }));", errors: [{ messageId: 'unbounded' }] },
    { code: "spawnSync('gh', ['pr', 'view'], hw['hiddenStart']({ cwd }));", errors: [{ messageId: 'unbounded' }] },
    // The original bug (ARK-1 T3): gh with no time limit holds the merge when it never answers.
    { code: `const r = spawnSync('gh', ['pr', 'view', branch], { encoding: 'utf8' });`, errors: [{ messageId: 'unbounded' }] },
    { code: `spawnSync('git', ['-C', dir, 'fetch', REMOTE], { encoding: 'utf8' });`, errors: [{ messageId: 'unbounded' }] },
    { code: `execFileSync('npx', ['vitest', 'run']);`, errors: [{ messageId: 'unbounded' }] },
    { code: `spawnSync(cmd, { shell: true, encoding: 'utf8' });`, errors: [{ messageId: 'unbounded' }] },
    { code: `execSync('npm test');`, errors: [{ messageId: 'unbounded' }] },
    // cloud done's fetch and the cloud branch delete through the plain git helper (networkTimeLimits part 2).
    { code: `git(['fetch', REMOTE, branch]);`, errors: [{ messageId: 'helper' }] },
    { code: `git(['push', REMOTE, '--delete', branch], { cwd });`, errors: [{ messageId: 'helper' }] },
    // LINT-GUARD-2 (audit 17.12): hiddenStart({...}) hid the options object, so a spawn with no timeout passed.
    { code: `spawnSync('gh', ['pr', 'view'], hiddenStart({ encoding: 'utf8' }));`, errors: [{ messageId: 'unbounded' }] },
    { code: `execFileSync('npx', ['vitest'], hw.hiddenStart({ cwd }));`, errors: [{ messageId: 'unbounded' }] },
    { code: `spawnSync(cmd, hiddenStart({ shell: true }));`, errors: [{ messageId: 'unbounded' }] },
    { code: `execSync('npm test', hiddenStart());`, errors: [{ messageId: 'unbounded' }] },
    { code: `git(['fetch', REMOTE], hiddenStart({ cwd }));`, errors: [{ messageId: 'helper' }] },
  ],
});
