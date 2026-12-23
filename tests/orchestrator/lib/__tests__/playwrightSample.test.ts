// =============================================================
// playwrightSample.test.ts: the sample plugin/docs/queue/hooks-examples/playwright-check.mjs (PLUGIN-GUIDE-1).
//
// Locks: (1) without Playwright, its config, its browsers or a worktree it answers a note that names what is missing, also
// with --block; (2) a failed run is a note with the names, and a block only with --block; (3) a run past the time limit, and a
// hook that is itself stopped, leave no process behind; (4) enable gives it a time limit above its own;
// (5) the tests get the environment of a gate command (lib/gateEnv.js), and the copy of its rules in the sample is the same text.
// The stand-in starts its children detached: they outlive their parent on every system unless the whole tree is ended.
// The last describe runs the hook as a merge does (lib/userHooks.js runHook) with a stand-in for Playwright's cli.js in a
// temp folder: that nothing is left running can only be seen with real processes. Playwright itself is not installed here:
// what it writes is in fixtures/playwright-report-*.json, from a run of 1.66.1.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const HC = require(path.join(LIB, 'hookCatalog.js'));
const UH = require(path.join(LIB, 'userHooks.js'));
const LC = require(path.join(LIB, 'lifecycle.js'));
const { pidAlive } = require(path.join(LIB, 'pidIdentity.js'));
const GV = require(path.join(LIB, 'gateEnv.js'));
const PC = await import('../../../../plugin/docs/queue/hooks-examples/playwright-check.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
/** A worktree with these files. */
function worktree(files: Record<string, string> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pw-')));
  temps.push(dir);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const CLI = 'node_modules/@playwright/test/cli.js';
const installed = (cli = '') => worktree({ [CLI]: cli, 'playwright.config.ts': '' });
const payload = (root = '/project') => ({ schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: root, baseBranch: 'main', task: { id: 'A-1', branch: 'queue/A-1', files: [] } });
const listing = (dir: string) => `worktree /project\nHEAD 1\nbranch refs/heads/main\n\nworktree ${dir}\nHEAD 2\nbranch refs/heads/queue/A-1\n`;

/** A Playwright report with these failed tests: [title, error]. */
const reportOf = (failed: [string, string][], more: Any = {}) => ({
  suites: [{ specs: [], suites: [{ specs: failed.map(([title, message], i) => ({ title, file: 'e2e/a.spec.ts', line: i + 1, tests: [{ projectName: 'chromium', status: 'unexpected', results: [{ error: { message } }] }] })) }] }],
  errors: [],
  stats: { expected: 2, unexpected: failed.length, flaky: 0, skipped: 1 },
  ...more,
});
/** The hook on a worktree, with a stand-in for the run that writes `report` and answers `result`. */
async function hook(dir: string, { report = null, result = {}, block = false, env = {} }: Any = {}) {
  const jobs: Any[] = [];
  const exec = async (job: Any, runEnv: Any) => {
    jobs.push({ job, env: runEnv });
    if (report) fs.writeFileSync(runEnv.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(report));
    return { code: 0, timedOut: false, alive: null, tail: '', ...result };
  };
  const answer = await PC.run({ input: JSON.stringify(payload()), block, env, git: () => listing(dir), exec });
  return { answer, jobs };
}

describe('something is missing: a note, and the merge goes on', () => {
  it('playwright-check gives a note without Playwright, also with --block, and runs nothing', async () => {
    for (const block of [false, true]) {
      const none = await hook(worktree({ 'playwright.config.ts': '' }), { block });
      expect(none.answer).toEqual({ note: 'playwright-check: nothing tested: Playwright is not installed in this project. Install it with: npm install -D @playwright/test' });
      const noConfig = await hook(worktree({ [CLI]: '' }), { block });
      expect(noConfig.answer.note).toMatch(/no playwright\.config file/);
      expect([...none.jobs, ...noConfig.jobs]).toEqual([]);
    }
  });

  it('no worktree, a git that fails, and a payload that is not one each give a note', async () => {
    const run = (o: Any) => PC.run({ input: JSON.stringify(payload()), block: true, env: {}, exec: () => expect.unreachable(), ...o });
    expect((await run({ git: () => 'worktree /project\nbranch refs/heads/queue/A-10\n' })).note).toMatch(/queue\/A-1 has no worktree/);
    const failing = () => {
      throw new Error('git failed');
    };
    expect((await run({ git: failing })).note).toMatch(/git could not list the worktrees/);
    expect((await run({ input: 'x' })).note).toMatch(/not one JSON object/);
    expect((await run({ input: '{}' })).note).toMatch(/no branch/);
  });

  it('missing browsers and no tests are notes with --block too, but one real failure among them is not', async () => {
    const gone = "browserType.launch: Executable doesn't exist at /x";
    const o = { result: { code: 1 }, block: true };
    expect((await hook(installed(), { ...o, report: reportOf([['a', gone]]) })).answer.note).toMatch(/browsers of Playwright are not installed\. Run: npx playwright install/);
    expect((await hook(installed(), { ...o, report: reportOf([], { errors: [{ message: 'Error: No tests found' }] }) })).answer.note).toMatch(/found no tests/);
    expect((await hook(installed(), { ...o, report: reportOf([['a', gone], ['b', 'expected 1']]) })).answer.block).toMatch(/^playwright-check: 2 failed/);
  });
});

describe('"not tested" needs every error to say so', () => {
  const gone = "browserType.launch: Executable doesn't exist at /x";
  const none = 'Error: No tests found';
  const blocked = async (report: Any, result: Any = { code: 1 }) => (await hook(installed(), { report, result, block: true })).answer.block;
  const errors = (...messages: string[]) => reportOf([], { errors: messages.map((message) => ({ message })) });

  it('no tests found next to another error, in either order, or inside one, is a broken run', async () => {
    expect(await blocked(errors('SyntaxError: bad import in b.spec.ts', none))).toMatch(/the run failed \(exit 1\): SyntaxError: bad import/);
    expect(await blocked(errors(none, 'SyntaxError: bad import'))).toMatch(/SyntaxError: bad import/);
    expect(await blocked(errors('Error: the API said: no tests found'))).toMatch(/the API said/);
    expect(await blocked(errors(none, none))).toBeUndefined();
  });

  it('a missing browser next to another error is a broken run: among the errors, in one failed test, and beside the failed tests', async () => {
    expect(await blocked(errors(gone, 'Error: port 3000 is already used'))).toMatch(/the run failed/);
    expect(await blocked(errors(gone))).toBeUndefined();
    const twoErrors = reportOf([['a', gone]]);
    twoErrors.suites[0].suites[0].specs[0].tests[0].results.push({ error: { message: 'expected 1' } });
    expect(await blocked(twoErrors)).toMatch(/1 failed: e2e\/a\.spec\.ts:1 a/);
    expect(await blocked(reportOf([['a', gone]], { errors: [{ message: 'SyntaxError: bad import' }] }))).toMatch(/1 failed/);
    const noReason = reportOf([['a', gone], ['b', '']]);
    noReason.suites[0].suites[0].specs[1].tests[0].results = [];
    expect(await blocked(noReason)).toMatch(/2 failed/);
  });

  it('output without a report never counts as "not tested"', async () => {
    for (const tail of [none, gone, `TypeError: x\n${none}`]) expect(await blocked(null, { code: 1, tail }), tail).toMatch(/the run failed \(exit 1\)/);
  });
});

// Reports that Playwright 1.66.1 wrote (fixtures/), with the paths replaced and only config, stack and snippet cut down.
describe('the reports of a real Playwright', () => {
  const real = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `playwright-report-${name}.json`), 'utf8'));
  /** The mixed report with only the tests of these files. */
  const only = (file: string) => {
    const r = real('mixed');
    return { ...r, suites: r.suites.filter((s: Any) => s.file === file) };
  };
  const both = async (report: Any) => {
    const o = { report, result: { code: 1 } };
    return [(await hook(installed(), o)).answer, (await hook(installed(), { ...o, block: true })).answer];
  };

  it('readReport: failed and nested tests, a flaky one that counts as passed, a skipped one, and a file that cannot load', () => {
    const mixed = PC.readReport(real('mixed'));
    expect(mixed).toMatchObject({ errors: [], passed: 3, skipped: 1 });
    expect(mixed.failed.map((f: Any) => f.name)).toEqual(['needs-browser.spec.js:3 opens a page (no-browser)', 'sample.spec.js:7 fails (no-browser)', 'sample.spec.js:22 nested fails (no-browser)']);
    expect(mixed.failed[1].errors[0]).toBe('Error: expect(received).toBe(expected) // Object.is equality Expected: 3 Received: 2');
    const broken = PC.readReport(real('broken'));
    expect(broken).toMatchObject({ failed: [], passed: 0, skipped: 0 });
    expect(broken.errors).toEqual([expect.stringMatching(/^Error: Cannot find module '\.\/does-not-exist'/), 'Error: No tests found']);
  });

  it('failed tests and a file that cannot load block with --block, and are a note without', async () => {
    const failed = 'playwright-check: 3 failed (1 for lack of a browser): needs-browser.spec.js:3 opens a page (no-browser); sample.spec.js:7 fails (no-browser); sample.spec.js:22 nested fails (no-browser)';
    expect(await both(real('mixed'))).toEqual([{ note: failed }, { block: failed }]);
    const [note, block] = await both(real('broken'));
    expect(note.note).toMatch(/^playwright-check: the run failed \(exit 1\): Error: Cannot find module '\.\/does-not-exist'/);
    expect(block).toEqual({ block: note.note });
  });

  it('a missing browser alone is "not tested", and the failed tests alone are a failed run', async () => {
    const gone = { note: 'playwright-check: nothing tested: the browsers of Playwright are not installed. Run: npx playwright install' };
    expect(await both(only('needs-browser.spec.js'))).toEqual([gone, gone]);
    expect((await both(only('sample.spec.js')))[1].block).toMatch(/^playwright-check: 2 failed: sample/);
  });

  it('only the launch error of Playwright means a missing browser, not a text in a test', async () => {
    const withError = (message: string) => {
      const r = only('needs-browser.spec.js');
      for (const result of r.suites[0].specs[0].tests[0].results) Object.assign(result, { error: { message }, errors: [{ message }] });
      return r;
    };
    // The texts of playwright-core 1.66.1 for a system library and a branded browser that are missing.
    for (const text of [
      'Error: browserType.launch: \n╔════╗\n║ Host system is missing dependencies to run browsers. ║\n╚════╝',
      "Error: browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome\nRun \"npx playwright install chrome\"",
    ])
      expect((await both(withError(text)))[1].note, text).toMatch(/browsers of Playwright are not installed/);
    for (const text of [
      "Error: expect(locator).toHaveText(expected)\n\nLocator: getByText('npx playwright install')",
      "Error: expect(received).toBe(expected)\n\nExpected: \"browserType.launch: Executable doesn't exist at /x\"",
      "Error: Executable doesn't exist at /my/tool",
      'Error: browserType.launch: Target page, context or browser has been closed',
    ])
      expect((await both(withError(text)))[1].block, text).toMatch(/1 failed: needs-browser/);
  });

  it('an error without a text never shows as [object Object]', async () => {
    const r = real('broken');
    r.errors = [{ location: { file: 'a', line: 1, column: 1 } }, { message: { a: 1 } }, null, { value: "'thrown'" }];
    expect((await both(r))[1].block).toBe("playwright-check: the run failed (exit 1): an error without a text an error without a text an error without a text 'thrown'");
  });
});

describe('the environment of the tests', () => {
  const secrets = { GITHUB_TOKEN: 'fake-1', aws_region: 'fake-2', DB_PASSWORD: 'fake-3', STRIPE_TEST_KEY: 'fake-4' };
  const queue = { QUEUE_FOLDER: path.resolve('/data/q'), QUEUE_TIME_LOG: 'x', RAVENSEAT_PROJECT_DIR: '/project', RAVENSEAT_PLUGIN: 'p', NOTES: `${path.resolve('/data/q')}/issues`, INSIDE: path.resolve('/project', '.queue', 'x') };
  const plain = { PATH: '/bin', HOME: '/h', BASE_URL: 'http://localhost', QUEUE_AGENT_ROLE: 'track' };
  const envOf = async (env: Any) => (await hook(installed(), { report: reportOf([]), env })).jobs[0].env;

  it('has no secrets and nothing that points to the queue', async () => {
    const got = await envOf({ ...secrets, ...queue, ...plain });
    const { PLAYWRIGHT_JSON_OUTPUT_NAME: file, ...rest } = got;
    expect(file).toMatch(/report\.json$/);
    expect(rest).toEqual({ ...plain, CI: '1', FORCE_COLOR: '0' });
  });

  it('PLAYWRIGHT_CHECK_ENV brings back the secrets it names, and never the paths of the queue', async () => {
    const got = await envOf({ ...secrets, ...queue, PLAYWRIGHT_CHECK_ENV: 'db_password, STRIPE_TEST_KEY,QUEUE_FOLDER,NOTES,RAVENSEAT_PLUGIN' });
    expect(got).toMatchObject({ DB_PASSWORD: 'fake-3', STRIPE_TEST_KEY: 'fake-4' });
    for (const name of ['GITHUB_TOKEN', 'aws_region', ...Object.keys(queue)]) expect(got, name).not.toHaveProperty(name);
  });

  it('nothing points to the data folder of queue.config.json, in both layouts, with QUEUE_CONFIG and by default', () => {
    const config = JSON.stringify({ dataFolder: 'my/data' });
    const kept = (root: string, folder: string, more: Any = {}) => 'NOTES' in PC.testEnv({ ...more, NOTES: path.join(root, folder, 'x') }, root);
    for (const file of ['queue.config.json', '.ravenseat/queue.config.json', 'other.json']) {
      const root = worktree({ [file]: `\uFEFF${config}` });
      const more = file === 'other.json' ? { QUEUE_CONFIG: path.join(root, file) } : {};
      expect(kept(root, 'my/data', more), file).toBe(false);
      expect(kept(root, 'my/docs', more), file).toBe(true);
    }
    expect(kept(worktree(), 'scripts/.queue')).toBe(false);
  });

  it('a queue.config.json that cannot be read runs no tests, since the data folder is unknown', async () => {
    const root = worktree({ 'queue.config.json': '{' });
    const dir = installed();
    const answer = await PC.run({ input: JSON.stringify(payload(root)), env: {}, git: () => listing(dir), exec: () => expect.unreachable() });
    expect(answer.note).toMatch(/^playwright-check: could not run: queue\.config\.json cannot be read/);
  });

  it('drops what lib/gateEnv.js drops: the rules are the same text, and give the same environment', () => {
    const rules = (file: string) => {
      const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const [from, to] = [text.indexOf('/** Never dropped'), text.indexOf('\n}\n', text.indexOf('\nfunction dropReason('))];
      expect(from > 0 && to > from, file).toBe(true);
      return text.slice(from, to);
    };
    expect(rules(path.join(HC.SAMPLE_DIR, 'playwright-check.mjs'))).toBe(rules(path.join(LIB, 'gateEnv.js')));
    const names = [...GV.KEEP, ...GV.SECRET_NAMES, ...GV.SECRET_PREFIXES.map((p: string) => `${p}X`), ...Object.keys({ ...secrets, ...queue, ...plain })];
    const env = Object.fromEntries(names.map((n) => [n, 'v']));
    expect(PC.testEnv(env, '/project')).toEqual(GV.gateEnv(env).env);
  });
});

describe('the result of a run', () => {
  it('a failed test: the names in a note, and a block only with --block', async () => {
    const o = { report: reportOf([['shows the cart', 'expected 1'], ['pays', 'expected 2']]), result: { code: 1 } };
    const text = 'playwright-check: 2 failed: e2e/a.spec.ts:1 shows the cart (chromium); e2e/a.spec.ts:2 pays (chromium)';
    expect((await hook(installed(), o)).answer).toEqual({ note: text });
    expect((await hook(installed(), { ...o, block: true })).answer).toEqual({ block: text });
    const many = await hook(installed(), { ...o, report: reportOf(Array.from({ length: 9 }, (_, i) => [`${i} ${'long '.repeat(40)}`, 'x'])) });
    expect(many.answer.note).toMatch(/^playwright-check: 9 failed: .* and 5 more$/);
    expect(many.answer.note.length).toBeLessThanOrEqual(UH.NOTE_MAX);
  });

  it('a run that breaks before a test never reads as passed', async () => {
    const error = reportOf([], { errors: [{ message: 'Error: http://localhost:3000 is already used' }] });
    expect((await hook(installed(), { report: error, result: { code: 1 } })).answer.note).toMatch(/the run failed \(exit 1\): .*already used/);
    expect((await hook(installed(), { report: error, result: { code: 1 }, block: true })).answer.block).toMatch(/already used/);
    expect((await hook(installed(), { result: { code: 1, tail: 'SyntaxError: bad config' }, block: true })).answer.block).toMatch(/SyntaxError: bad config/);
    expect((await hook(installed())).answer.note).toMatch(/without a report/);
    expect((await hook(installed(), { result: { code: null, error: 'spawn failed' } })).answer.note).toMatch(/could not start: spawn failed/);
  });

  it('a green run says how many passed, and one that skipped all says that nothing was tested', async () => {
    expect((await hook(installed(), { report: reportOf([]), block: true })).answer).toEqual({ note: 'playwright-check: 2 passed, 1 skipped' });
    expect((await hook(installed(), { report: reportOf([], { stats: { skipped: 3 } }) })).answer.note).toMatch(/nothing tested: 3 skipped/);
  });

  it('the time limit is a note, also with --block; a process that would not end is named', async () => {
    const o = { result: { code: null, timedOut: true }, block: true, env: { PLAYWRIGHT_CHECK_SEC: '20' } };
    expect((await hook(installed(), o)).answer.note).toMatch(/stopped after 20 s/);
    expect((await hook(installed(), { ...o, result: { timedOut: true, alive: 4711 } })).answer.note).toMatch(/end process 4711 yourself/);
  });

  it('runs the cli of the worktree there, with a fresh server and its files in a temp folder that is removed', async () => {
    const dir = installed();
    const { jobs } = await hook(dir, { report: reportOf([]) });
    const [{ job, env }] = jobs;
    expect(job).toMatchObject({ cwd: dir, limitMs: 300_000 });
    expect(job.args.slice(0, 3)).toEqual([path.join(dir, CLI), 'test', '--reporter=json']);
    expect(env.CI).toBe('1');
    expect(path.dirname(env.PLAYWRIGHT_JSON_OUTPUT_NAME)).toBe(job.temp);
    expect(fs.existsSync(job.temp)).toBe(false);
    expect((await hook(dir, { env: { CI: '' } })).jobs[0].env.CI).toBe('');
  });

  it('a limit that is no number above 0 is the default, and a long one is cut', () => {
    expect(['', 'x', '0', '-5', undefined, '12', '9999'].map((v) => PC.limitFrom({ PLAYWRIGHT_CHECK_SEC: v }))).toEqual([300, 300, 300, 300, 300, 12, 570]);
  });
});

describe('enable', () => {
  it('writes a time limit above the longest run, and disable takes the entry away', () => {
    const root = worktree({ 'queue.config.json': '{}' });
    const configFile = path.join(root, 'queue.config.json');
    const o = { root, configFile };
    expect(HC.enableSample('playwright-check', { ...o, block: true }).code).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    expect(hooks).toEqual({ 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/playwright-check.mjs', '--block'], timeoutSec: 600, required: false }] });
    expect(hooks['before.merge'][0].timeoutSec).toBeGreaterThan(PC.limitFrom({ PLAYWRIGHT_CHECK_SEC: '9999' }));
    expect(HC.disableSample('playwright-check', o).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).hooks ?? {}).toEqual({});
  });
});

// A stand-in for Playwright: it starts a "server" that starts a "browser", writes their pids, and hangs (40 s at most) or fails.
const HANGS = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const browser = 'setTimeout(() => {}, 40000)';
const server = "const c = require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(browser) + "], { stdio: 'inherit', windowsHide: true, detached: true }); require('node:fs').writeFileSync('browser.pid', String(c.pid)); setTimeout(() => {}, 40000)";
const s = spawn(process.execPath, ['-e', server], { stdio: 'inherit', windowsHide: true, detached: true });
fs.writeFileSync('server.pid', String(s.pid));
fs.writeFileSync('cli.pid', String(process.pid));
fs.writeFileSync('temp.path', require('node:path').dirname(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME));
setTimeout(() => {}, 40000);
`;
const FAILS = `
const report = ${JSON.stringify(reportOf([['pays', 'expected 2']]))};
require('node:fs').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(report));
require('node:fs').writeFileSync('env.json', JSON.stringify(process.env));
process.exit(1);
`;

describe('the real hook, run as a merge runs it', () => {
  /** A project whose hook is the sample, and whose worktree of queue/A-1 is the project itself (a hand-written .git). */
  function project(cli: string) {
    const root = worktree({
      [CLI]: cli,
      'playwright.config.js': '',
      '.git/HEAD': 'ref: refs/heads/queue/A-1\n',
      '.git/config': '[core]\n\trepositoryformatversion = 0\n\tbare = false\n',
      '.git/objects/info/x': '',
      '.git/refs/heads/x': '',
      '.ravenseat/hooks/playwright-check.mjs': fs.readFileSync(path.join(HC.SAMPLE_DIR, 'playwright-check.mjs'), 'utf8'),
    });
    fs.rmSync(path.join(root, '.git/refs/heads/x'));
    return root;
  }
  const merge = (root: string, { timeoutSec = 60, limit = '', args = [] as string[] } = {}) =>
    UH.runHook('before.merge', payload(root), { entry: { cmd: [process.execPath, '.ravenseat/hooks/playwright-check.mjs', ...args], timeoutSec }, root, env: { ...process.env, GITHUB_TOKEN: 'fake-token', PLAYWRIGHT_CHECK_SEC: limit } });
  /** The pids the stand-in wrote, when all of them are gone within 15 s; else the ones that live. */
  async function left(root: string) {
    const pids = ['cli', 'server', 'browser'].map((n) => Number(fs.readFileSync(path.join(root, `${n}.pid`), 'utf8')));
    expect(pids.every((p) => p > 0)).toBe(true);
    for (let i = 0; i < 150 && pids.some((p) => pidAlive(p)); i += 1) await new Promise((r) => setTimeout(r, 100));
    return pids.filter((p) => pidAlive(p));
  }
  /** Is the temp folder of the run gone within 15 s? */
  async function tempGone(root: string) {
    const temp = fs.readFileSync(path.join(root, 'temp.path'), 'utf8');
    expect(path.basename(temp)).toMatch(/^playwright-check-/);
    for (let i = 0; i < 150 && fs.existsSync(temp); i += 1) await new Promise((r) => setTimeout(r, 100));
    return !fs.existsSync(temp);
  }

  it('a failed test is a note, and stops the merge with --block', () => {
    const root = project(FAILS);
    expect(merge(root)).toMatchObject({ ok: true, note: 'playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium)' });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'env.json'), 'utf8'))).not.toHaveProperty('GITHUB_TOKEN');
    // The step of a merge itself (lib/lifecycle.js), with the entry that enable --block writes.
    const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/playwright-check.mjs', '--block'], timeoutSec: 60, required: false }] } };
    const step = LC.runSync('before.merge', { task: payload().task }, { cfg, root, folder: root, env: process.env });
    expect(step.stop).toContain('playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium)');
  }, 60_000);

  it('a stopped run leaves no child process: at its own time limit', async () => {
    const root = project(HANGS);
    const r = merge(root, { limit: '6', args: ['--block'] });
    expect(r).toMatchObject({ ok: true, timedOut: false });
    expect(r.note).toMatch(/stopped after 6 s with everything it started/);
    expect(await left(root)).toEqual([]);
    expect(await tempGone(root)).toBe(true);
  }, 60_000);

  it('a stopped run leaves no child process: when the hook itself is stopped', async () => {
    const root = project(HANGS);
    expect(merge(root, { timeoutSec: 8 })).toMatchObject({ timedOut: true });
    expect(await left(root)).toEqual([]);
    expect(await tempGone(root)).toBe(true);
  }, 60_000);
});
