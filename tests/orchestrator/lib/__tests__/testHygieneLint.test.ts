// =============================================================
// testHygieneLint.test.ts: RuleTester for eslint-rules/test-hygiene.mjs (TEST-HYGIENE-BUGS-1, test audit 18.12 part 5).
//
// Each rule's first invalid case is the audit's real site before the fix, and its first valid case the fix:
// mkdtemp-cleanup (autonomyStaleLockTakeover), no-strip-node-options (outputTrim, batchMergeAudit2),
// no-top-level-env-write (queueCapacity), env-restore-guard (secretScan, pulseSpawnCount), fake-timers-restored
// (queueBoardTips), no-source-runif (guardLogHooks-e2e) and bare-pid-alive (doneCheck). The baseline is checked too:
// every listed file still hits its rule (the list only shrinks) and exists.
// In memory: the rules read code strings, no process starts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { Linter, RuleTester } from 'eslint';

import { BASELINE, configs, depthsOf, plugin, rules } from '../../../../eslint-rules/test-hygiene.mjs';
import { REPO_ROOT, textParser } from '../../../../eslint-rules/no-spawn-in-unit-tests.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: textParser } });
const F = 'tests/orchestrator/lib/__tests__/example.test.ts';
// The env name is built, so this file's own code strings are no hit of no-strip-node-options (it reads raw lines).
const NO = ['NODE', 'OPTIONS'].join('_');
// The skip words too: in the code strings they are what the rule reads, never a skip of this file's own tests.
const SKIP_IF = ['skip', 'If'].join('');
const RUN_IF = ['run', 'If'].join('');
// And the fake-timer call without arguments, which tests/guards/fakeTimersKeepSetImmediate reads in any string.
const FAKE = ['useFake', 'Timers'].join('');
const err = (n = 1) => Array.from({ length: n }, () => ({ messageId: 'hit' }));

tester.run('mkdtemp-cleanup', rules['mkdtemp-cleanup'], {
  valid: [
    // The fix: the folders are tracked and removed after the file.
    {
      code: [
        "const made = [];",
        "after(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });",
        "const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-au-lock-')); made.push(d); return d; };",
      ].join('\n'),
      filename: 'tests/guards/autonomyStaleLockTakeover.test.mjs',
    },
    { code: "const folder = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-')));", filename: F },
    // The gate evidence helper removes every folder pushed to `temporary` after the file.
    { code: "registerTempCleanup();\nconst d = fs.mkdtempSync('x');\ntemporary.push(d);", filename: F },
    // A word in a comment or a string is no call.
    { code: "// fs.mkdtempSync( in prose\nconst s = 'mkdtempSync(';", filename: F },
    // A file on the baseline is left to its owner.
    { code: "const d = fs.mkdtempSync('x');", filename: F, options: [{ allow: [F] }] },
  ],
  invalid: [
    // Before: autonomyStaleLockTakeover made 8 folders per run and removed none.
    { code: "const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'au-lock-'));\ntest('a', () => { const d = temp(); });", filename: 'tests/guards/autonomyStaleLockTakeover.test.mjs', errors: err() },
    // The helper imported but never called removes nothing.
    { code: "import { registerTempCleanup } from './helpers/gateEvidenceFlowProject';\nconst d = fs.mkdtempSync('x');", filename: F, errors: err() },
    // A remove call only in a comment does not count.
    { code: "// fs.rmSync(dir)\nconst d = fs.mkdtempSync('x');\nconst e = fs.mkdtempSync('y');", filename: F, errors: err(2) },
  ],
});

tester.run('no-strip-node-options', rules['no-strip-node-options'], {
  valid: [
    // The fix: the run's NODE_OPTIONS (with the preload) stays.
    { code: "const { NO_COLOR: _noColor, ...base } = process.env;\nspawnSync(node, args, { env: { ...base, FORCE_COLOR: '1' }, windowsHide: true });", filename: F },
    { code: "if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;", filename: F },
    { code: `const env = { ${NO}: '--max-old-space-size=4096' };`, filename: F },
    // A file that must measure without the preload says why.
    { code: `/* node-options-ok: measures require.cache, starts no grandchild */\nconst env = { ...process.env, ${NO}: '' };`, filename: F },
    { code: `// ${NO}: '' in a comment line\nconst a = 1;`, filename: F },
  ],
  invalid: [
    // Before: outputTrim blanked it for a nested vitest.
    { code: `const env = { ...base, FORCE_COLOR: '1', ${NO}: '' };`, filename: F, errors: err() },
    // Before: batchMergeAudit2 filtered it out of every child's env.
    { code: `if (/^(GIT_|QUEUE_|RAVENSEAT_|${NO}$)/.test(k)) continue;`, filename: F, errors: err() },
    { code: `delete env.${NO};`, filename: F, errors: err() },
    { code: `env.${NO} = undefined;`, filename: F, errors: err() },
    { code: `const { ${NO}: _n, ...rest } = process.env;`, filename: F, errors: err() },
  ],
});

tester.run('no-top-level-env-write', rules['no-top-level-env-write'], {
  valid: [
    // The fix: queueCapacity sets it in beforeAll and gives it back in afterAll.
    { code: "const PREV = process.env.QUEUE_CONFIG;\nbeforeAll(() => {\n  process.env.QUEUE_CONFIG = '/none.json';\n});", filename: F },
    { code: "beforeAll(() => process.env.A = '1');", filename: F },
    { code: "const on = process.env.A === '1';\nconst copy = { ...process.env };", filename: F },
    { code: "// process.env.A = '1' in prose\nconst s = 'process.env.A = 1';", filename: F },
  ],
  invalid: [
    // Before: queueCapacity wrote it at collect time.
    { code: "const PREV = process.env.QUEUE_CONFIG;\nprocess.env.QUEUE_CONFIG = '/none.json';\nafterAll(() => {});", filename: F, errors: err() },
    { code: 'delete process.env.X;', filename: F, errors: err() },
    { code: "Object.assign(process.env, { A: '1' });", filename: F, errors: err() },
    { code: "if (!process.env.A) process.env.A ??= 'x';", filename: F, errors: err() },
  ],
});

tester.run('env-restore-guard', rules['env-restore-guard'], {
  valid: [
    // The fix: an unset name is deleted again.
    { code: "const prev = process.env.X;\ntry { run(); } finally {\n  if (prev === undefined) delete process.env.X;\n  else process.env.X = prev;\n}", filename: F },
    { code: "const prev = process.env.X;\nif (prev !== undefined) process.env.X = prev;", filename: F },
    { code: "const saved = { env: process.env.F };\nif (saved.env == null) delete process.env.F;\nelse process.env.F = saved.env;", filename: F },
    // Not a saved env value: a folder the test made, or another name's live value.
    { code: "const folder = make();\nprocess.env.QUEUE_FOLDER = folder;", filename: F },
    { code: 'process.env.TEMP = process.env.TMP;', filename: F },
  ],
  invalid: [
    // Before: secretScan put back the string "undefined" when the name was unset.
    { code: "const prev = process.env.QUEUE_SECRET_SCANNER;\ndelete process.env.QUEUE_SECRET_SCANNER;\ntry { run(); } finally {\n  process.env.QUEUE_SECRET_SCANNER = prev;\n}", filename: F, errors: err() },
    { code: "const saved = { env: process.env.QUEUE_FOLDER };\nafterAll(() => { process.env.QUEUE_FOLDER = saved.env; });", filename: F, errors: err() },
  ],
});

tester.run('fake-timers-restored', rules['fake-timers-restored'], {
  valid: [
    // The fix: queueBoardTips puts the real timers back after the file.
    { code: "beforeAll(() => { vi.useFakeTimers({ toFake: ['setTimeout'] }); });\nafterAll(() => { vi.useRealTimers(); });", filename: F },
    { code: `// vi.${FAKE}() in prose\nconst a = 1;`, filename: F },
  ],
  invalid: [
    // Before: queueBoardTips left them on.
    { code: "beforeAll(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });", filename: F, errors: err() },
    { code: `vi.${FAKE}();\n// vi.useRealTimers() only in a comment`, filename: F, errors: err() },
  ],
});

tester.run('no-source-runif', rules['no-source-runif'], {
  valid: [
    // The fix: guardLogHooks-e2e runs the regression test always.
    { code: "it('hook-push-guard: the OWNER FIRST note', () => { expect(run()).toMatch(/OWNER FIRST/); });", filename: F },
    // A platform or tool check is fine.
    { code: `it.${SKIP_IF}(process.platform === 'win32')('posix only', () => {});`, filename: F },
    { code: `const hasTool = probe('gitleaks');\nit.${SKIP_IF}(!hasTool)('with the tool', () => {});`, filename: F },
    // A file's text read for an assertion, not for a skip.
    { code: `const src = fs.readFileSync(p, 'utf8');\nit('pins the call', () => expect(src).toMatch(/x/));\nit.${RUN_IF}(ok)('y', () => {});`, filename: F },
  ],
  invalid: [
    // Before: guardLogHooks-e2e skipped itself on the guard's source text.
    { code: `const guardSrc = fs.readFileSync(path.join(ORCH, 'hook-push-guard.mjs'), 'utf8');\nit.${RUN_IF}(guardSrc.includes('ownerFirstNote'))('x', () => {});`, filename: F, errors: err() },
    { code: `it.${SKIP_IF}(!fs.readFileSync(p, 'utf8').includes('x'))('y', () => {});`, filename: F, errors: err() },
    { code: `const s = fs.readFileSync(p).toString();\ndescribe.${SKIP_IF}(!s.includes('a'))('z', () => {});`, filename: F, errors: err() },
  ],
});

tester.run('bare-pid-alive', rules['bare-pid-alive'], {
  valid: [
    // The fix: doneCheck judges the pid with its start time and wraps the clean-up kill.
    { code: "const alive = () => PI.holderAlive(holder);\nif (alive()) { try { process.kill(holder.pid, 'SIGKILL'); } catch { /* gone */ } }", filename: F },
    { code: '// process.kill(pid, 0) in prose\nconst a = 1;', filename: F },
    { code: 'process.kill(pid, 0);', filename: 'tests/orchestrator/lib/__tests__/pidIdentity.test.ts', options: [{ allow: ['tests/orchestrator/lib/__tests__/pidIdentity.test.ts'] }] },
  ],
  invalid: [
    // Before: doneCheck took EPERM for dead and any live pid for its own process.
    { code: 'const alive = () => {\n  try {\n    process.kill(pid, 0);\n    return true;\n  } catch {\n    return false;\n  }\n};', filename: F, errors: err() },
    { code: 'const ok = (p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } };', filename: F, errors: err() },
  ],
});

describe('test-hygiene: depth, wiring and baseline', () => {
  it('depthsOf: 0 at the top of the file, inside braces, parentheses and brackets more', () => {
    const text = 'a = 1; f(() => { b; }); [c];';
    const d = depthsOf(text);
    expect(d[0]).toBe(0);
    expect(d[text.indexOf('b')]).toBe(2);
    expect(d[text.indexOf('c')]).toBe(1);
    expect(d[text.length]).toBe(0);
  });

  it('the config turns every rule on as an error for the test files, the .ts tests read as text', () => {
    const on = new Map<string, unknown>();
    for (const c of configs as { files?: string[]; rules?: Record<string, unknown> }[]) for (const [r, v] of Object.entries(c.rules ?? {})) on.set(r, { v, files: c.files });
    for (const r of Object.keys(rules)) {
      const got = on.get(`test-hygiene/${r}`) as { v: unknown[]; files: string[] } | undefined;
      expect(got, r).toBeDefined();
      expect(got!.v[0]).toBe('error');
      expect(got!.files.every((f) => f.startsWith('tests/**/*.')), r).toBe(true);
    }
    expect((configs as { files?: string[]; languageOptions?: { parser?: unknown } }[]).some((c) => c.files?.includes('tests/**/*.ts') && c.languageOptions?.parser === textParser)).toBe(true);
    expect(plugin.meta.version).toMatch(/^0\.0\.0-[0-9a-f]{12}$/);
  });

  it('baseline: every listed file exists and still hits its rule (fixed files leave the list, so it only shrinks)', () => {
    const linter = new Linter({ configType: 'flat' });
    for (const [rule, files] of Object.entries(BASELINE as Record<string, string[]>)) {
      expect(Object.keys(rules), rule).toContain(rule);
      for (const file of files) {
        const full = path.join(REPO_ROOT, file);
        expect(fs.existsSync(full), file).toBe(true);
        if (file.endsWith('/pidIdentity.test.ts')) continue; // the permanent exception: the bare check's own tests
        const messages = linter.verify(
          fs.readFileSync(full, 'utf8'),
          [{ files: ['**/*'], languageOptions: { parser: textParser }, plugins: { 'test-hygiene': plugin }, rules: { [`test-hygiene/${rule}`]: 'error' } }],
          { filename: path.join(REPO_ROOT, 'baseline-check', path.basename(file)) },
        );
        expect(messages.length, `${file} no longer hits ${rule}: remove it from BASELINE in eslint-rules/test-hygiene.mjs`).toBeGreaterThan(0);
      }
    }
  });
});
