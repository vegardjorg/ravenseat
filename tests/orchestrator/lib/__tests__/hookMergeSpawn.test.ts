/* e2e-ok: runs hook-push-guard.mjs as a process in a temporary git project (the folded OWNER-ACK exit path), and the
   playwright-check, page-shots and bundle-size samples as a merge runs them: that a stopped run leaves nothing running shows only with real processes */
// =============================================================
// hookMergeSpawn.test.ts: HOOK-MERGE-1 end to end (review L2). The push guard as a process answers a call without a
// command (Monitor) through the folded OWNER-ACK check and its own exit path (writeThenExit). LOCK-GUARD-1 (owner
// 17.12): the receipt is a note now, never a deny. The decision logic itself is unit-tested in hookMerge.test.ts; this only proves the wiring.
// The project is a temporary folder in os.tmpdir(), never the real queue.
//
// The last describe runs the sample bundle-size.mjs with real builds; its unit tests are in localSamples.test.ts. The one before it (PLUGIN-SHOTS-1) runs the sample page-shots.mjs the same way, in a real git project with a real app process;
// its unit tests are in pageShotsSample.test.ts. The one before it (PLUGIN-GUIDE-1) runs the sample docs/queue/hooks-examples/playwright-check.mjs as a merge does
// (lib/userHooks.js runHook) with a stand-in for Playwright's cli.js. The stand-in starts its children detached: they outlive
// their parent on every system unless the whole tree is ended. The sample's unit tests are in playwrightSample.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanGitEnv, copyRepo, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const HC = require(path.join(LIB, 'hookCatalog.js'));
const UH = require(path.join(LIB, 'userHooks.js'));
const LC = require(path.join(LIB, 'lifecycle.js'));
const { pidAlive } = require(path.join(LIB, 'pidIdentity.js'));
const { killTree } = require(path.join(LIB, 'treeRun.js'));

// hook-env-ok: runs with its cwd and CLAUDE_PROJECT_DIR in a temp git project, and cleanEnv keeps VITEST (no guard row)
const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const J = (o: object) => JSON.stringify(o);

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));

// The other cases of these are unit tests: localSamples.test.ts, advReview.test.ts and pageShotsSample.test.ts.
describe('what only the real git or a real port shows', () => {
  const SAMPLES = path.join(LIB, '..', '..', '..', 'docs', 'queue', 'hooks-examples');
  const gitIn = (args: string[], cwd: string) => execFileSync('git', args, { cwd, env: cleanGitEnv(), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const temp = () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-spawn-')));
    dirs.push(d);
    return d;
  };

  it('bundle-size: a dist folder in .gitignore is measured in the worktree of the task, not in the main folder', async () => {
    const [root, tree] = ['main', 'tree'].map((n) => path.join(temp(), n));
    copyRepoWithWorktree(root, tree, { branch: 'main', files: { '.gitignore': 'dist/\n' }, message: 'start', extraBranch: { name: 'queue/A-1', files: { 'a.txt': 'a\n' }, message: 'a' } });
    for (const [dir, bytes] of [[root, 1024 * 1024], [tree, 2048]] as [string, number][]) {
      fs.mkdirSync(path.join(dir, 'dist'));
      fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'x'.repeat(bytes));
    }
    const { run } = await import(pathToFileURL(path.join(SAMPLES, 'bundle-size.mjs')).href);
    const input = J({ projectRoot: root, baseBranch: 'main', task: { branch: 'queue/A-1' } });
    expect(run({ input, block: true, env: {}, git: gitIn })).toEqual({ note: 'bundle-size: dist/index.js is 2.0 KB, within the limit. Only the limit was checked: the bundle is not committed, and BUNDLE_BUILD is not set' });
    // Committed: a folder and a pattern are added up from git's own list.
    for (const [cwd, bytes] of [[root, 1024], [tree, 3072]] as [string, number][]) {
      fs.mkdirSync(path.join(cwd, 'out', 'deep dir'), { recursive: true });
      for (const f of ['a.js', 'deep dir/b.js']) fs.writeFileSync(path.join(cwd, 'out', f), 'x'.repeat(bytes));
      gitIn(['add', 'out'], cwd);
      gitIn(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'out'], cwd);
    }
    const sum = 'it grew 200.0% (2.0 KB to 6.0 KB), more than 10%. Grew most: ';
    expect(run({ input, env: { BUNDLE_PATH: 'out' }, git: gitIn })).toEqual({ note: `bundle-size: out: ${sum}a.js +2.0 KB, deep dir/b.js +2.0 KB` });
    expect(run({ input, env: { BUNDLE_PATH: 'out/**/*.js' }, git: gitIn })).toEqual({ note: `bundle-size: out/**/*.js: ${sum}out/a.js +2.0 KB, out/deep dir/b.js +2.0 KB` });
  });

  it('the adversarial review lists the files that name a private key from the empty tree, by their literal names', () => {
    const { filesWithKey } = require(path.join(LIB, 'advReview.js'));
    const repo = temp();
    copyRepo(repo, { branch: 'main', files: { '[a].ts': `${['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')}\n`, 'a.ts': 'const a = 1;\n' }, message: 'start' });
    const git = (args: string[]) => gitIn(args, repo);
    const commit = git(['rev-parse', 'HEAD']).trim();
    expect([...filesWithKey({ git }, commit, ['[a].ts', 'a.ts'])]).toEqual(['[a].ts']);
    expect([...filesWithKey({ git }, commit, ['a.ts'])]).toEqual([]);
  });

  it('page-shots: a port answers while a server listens on it, and not after', async () => {
    const { answers } = await import(pathToFileURL(path.join(SAMPLES, 'page-shots.mjs')).href);
    const server = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const at = { host: '127.0.0.1', port: (server.address() as net.AddressInfo).port };
    expect(await answers(at)).toBe(true);
    await new Promise((r) => server.close(r));
    expect(await answers(at)).toBe(false);
  });
});

describe('HOOK-MERGE-1: the push guard process answers a call without a command with OWNER-ACK', () => {
  it('Monitor with ownerQuestions.ack on and an owner message with no receipt: one note, never a deny (LOCK-GUARD-1)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-spawn-'));
    dirs.push(dir);
    // The push guard finds its project through git (lib/projectRoot.js roots), as in every real checkout.
    execFileSync('git', ['init', '-q', dir], { env: cleanEnv(), stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'queue.config.json'), J({ ownerQuestions: { ack: true } }));
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Ser du dette?' } }),
      ].join('\n') + '\n',
    );
    const input = J({ session_id: 's', cwd: dir, transcript_path: tr, hook_event_name: 'PreToolUse', tool_name: 'Monitor', tool_input: {} });
    const env = cleanEnv({ CLAUDE_PROJECT_DIR: dir });
    const first = runNode(HOOK, [], { cwd: dir, env, input, timeoutMs: 30_000 });
    expect(first.code, first.out).toBe(0);
    // LOCK-GUARD-1 (owner 17.12): the receipt is a note once per owner message; the call runs, never a deny to retry.
    // The push guard's no-command exit path writes no additionalContext, so the call runs with an empty answer.
    expect(first.stdout).not.toContain('"deny"');
    // The mark is written: the next call for the same owner message passes too.
    const second = runNode(HOOK, [], { cwd: dir, env, input, timeoutMs: 30_000 });
    expect(second.code, second.out).toBe(0);
    expect(second.stdout).toBe('');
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
const FAILED = { title: 'pays', file: 'e2e/a.spec.ts', line: 1, tests: [{ projectName: 'chromium', status: 'unexpected', results: [{ error: { message: 'expected 2' } }] }] };
const FAILS = `
const report = ${JSON.stringify({ suites: [{ specs: [FAILED] }], errors: [], stats: { expected: 2, unexpected: 1, flaky: 0, skipped: 1 } })};
require('node:fs').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(report));
require('node:fs').writeFileSync('env.json', JSON.stringify(process.env));
process.exit(1);
`;

describe('the playwright-check sample, run as a merge runs it', () => {
  const payload = (root = '/project') => ({ schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: root, baseBranch: 'main', task: { id: 'A-1', branch: 'queue/A-1', files: [] } });
  /** A project whose hook is the sample, and whose worktree of queue/A-1 is the project itself (a hand-written .git). */
  function project(cli: string) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pw-')));
    dirs.push(root);
    const files = {
      'node_modules/@playwright/test/cli.js': cli,
      'playwright.config.js': '',
      '.git/HEAD': 'ref: refs/heads/queue/A-1\n',
      '.git/config': '[core]\n\trepositoryformatversion = 0\n\tbare = false\n',
      '.git/objects/info/x': '',
      '.git/refs/heads/x': '',
      '.git/info/exclude': '*\n', // git status shows a clean worktree
      '.ravenseat/hooks/playwright-check.mjs': fs.readFileSync(path.join(HC.SAMPLE_DIR, 'playwright-check.mjs'), 'utf8'),
    };
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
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
    expect(merge(root)).toMatchObject({ ok: true, note: 'playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium): expected 2' });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'env.json'), 'utf8'))).not.toHaveProperty('GITHUB_TOKEN');
    // The step of a merge itself (lib/lifecycle.js), with the entry that enable --block writes.
    const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/playwright-check.mjs', '--block'], timeoutSec: 60, required: false }] } };
    const step = LC.runSync('before.merge', { task: payload().task }, { cfg, root, folder: root, env: process.env });
    expect(step.stop).toContain('playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium): expected 2');
    // The same worktree with files git does not know.
    fs.writeFileSync(path.join(root, '.git/info/exclude'), '');
    expect(merge(root).note).toBe('playwright-check: the worktree has uncommitted changes, not in the merge. 1 failed: e2e/a.spec.ts:1 pays (chromium): expected 2');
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

// A stand-in for the Playwright library: it asks the app and writes what it answered as the picture.
const LIBRARY = `
const http = require('node:http');
const fs = require('node:fs');
const get = (url) => new Promise((ok, no) => http.get(url, { agent: false }, (r) => { let t = ''; r.on('data', (d) => (t += d)); r.on('end', () => ok({ status: r.statusCode, text: t })); }).on('error', no));
exports.chromium = { launch: async () => ({
  close: async () => {},
  newContext: async ({ viewport }) => ({ close: async () => {}, newPage: async () => { let last; return {
    goto: async (url) => { last = await get(url); return { status: () => last.status }; },
    waitForLoadState: async () => {},
    screenshot: async ({ path }) => fs.writeFileSync(path, last.text + ' ' + viewport.width),
    close: async () => {},
  }; } }),
}) };
`;
// The app: writes its pid and its child's in the file it is given, then serves (or never does, with hangs).
const app = (version: string, pages: string[], hangs: boolean) => `
const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', windowsHide: true, detached: true });
require('node:fs').appendFileSync(process.argv[2], process.pid + ' ' + c.pid + '\\n');
setTimeout(() => {}, 60000);
if (!${hangs}) require('node:http').createServer((q, s) => { s.statusCode = ${J(pages)}.includes(q.url) ? 200 : 404; s.end('${version}' + q.url); }).listen(Number(process.argv[3]), '127.0.0.1');
`;

// A start command that crashes and leaves a server behind it: the server is started in the background, and crash.js ends with an
// error when the server has written its pid.
const LEAVES = {
  'server.js': "require('node:fs').appendFileSync(process.argv[2], process.pid + '\\n'); setTimeout(() => {}, 60000);",
  'crash.js': `
const fs = require('node:fs');
const seen = setInterval(() => {
  if (!fs.existsSync(process.argv[2]) || !fs.readFileSync(process.argv[2], 'utf8').endsWith('\\n')) return;
  clearInterval(seen);
  fs.appendFileSync(process.argv[2], process.pid + '\\n');
  process.exitCode = 3;
  process.stderr.write('boom');
}, 50);
`,
};

describe('the page-shots sample, run as a merge runs it', () => {
  const freePort = () =>
    new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = s.address() as net.AddressInfo;
        s.close(() => resolve(port));
      });
    });

  /** A project with a task in a worktree of its own: its commit adds /cart, and an uncommitted change breaks the app. */
  async function project({ hangs = false, crashes = false } = {}) {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-shots-')));
    dirs.push(top);
    const [root, tree, scratch, pids] = ['project', 'track', 'scratch', 'pids.txt'].map((n) => path.join(top, n));
    const write = (base: string, files: Record<string, string>) => {
      for (const [f, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true });
        fs.writeFileSync(path.join(base, f), text);
      }
    };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: cleanEnv(), windowsHide: true });
    copyRepo(root, { files: { ...LEAVES, 'app.js': app('old', ['/'], hangs), '.gitignore': 'node_modules\nscripts\n.ravenseat\n', 'queue.config.json': '{}' } });
    git(root, 'worktree', 'add', '-q', '-b', 'queue/A-1', tree);
    write(tree, { 'app.js': app('new', ['/', '/cart'], hangs), 'cart.css': 'a{}' });
    git(tree, 'add', '.');
    git(tree, 'commit', '-q', '-m', 'task');
    write(tree, { 'app.js': 'throw new Error("the uncommitted file ran")', 'node_modules/@playwright/test/cli.js': '', 'node_modules/@playwright/test/index.js': LIBRARY });
    write(root, {
      // A hook of the project that would show if a checkout ran it.
      '.git/hooks/post-checkout': `#!/bin/sh\necho ran > "${path.join(top, 'hook-ran').replace(/\\/g, '/')}"\n`,
      'scripts/.queue/queue.json': J({ tasks: [{ id: 'A-1', scratchpad: scratch }] }),
      '.ravenseat/hooks/page-shots.mjs': fs.readFileSync(path.join(HC.SAMPLE_DIR, 'page-shots.mjs'), 'utf8'),
    });
    fs.chmodSync(path.join(root, '.git/hooks/post-checkout'), 0o755);
    const port = await freePort();
    const start = crashes ? `${process.platform === 'win32' ? 'start /b ' : ''}node server.js "${pids}" & node crash.js "${pids}"` : `node app.js "${pids}" ${port}`;
    const worktrees = () => git(root, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
    const state = () => [git(root, 'status', '--porcelain'), git(tree, 'status', '--porcelain')];
    const before = state();
    const merge = ({ timeoutSec = 60, limit = '' } = {}) =>
      UH.runHook('before.merge', { schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: root, baseBranch: 'main', task: { id: 'A-1', branch: 'queue/A-1', files: ['cart.css'] } }, {
        entry: { cmd: [process.execPath, '.ravenseat/hooks/page-shots.mjs'], timeoutSec },
        root,
        env: cleanEnv({ PAGE_SHOTS_PAGES: `http://127.0.0.1:${port}/,http://127.0.0.1:${port}/cart`, PAGE_SHOTS_START: start, PAGE_SHOTS_SEC: limit }),
      });
    /** What is left 20 s after a run at the latest: living processes of the app, and worktrees beyond the two. */
    async function left() {
      const all = fs.readFileSync(pids, 'utf8').split(/\s+/).filter(Boolean).map(Number);
      expect(all.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < 200 && (all.some((p) => pidAlive(p)) || worktrees() > 2); i += 1) await new Promise((r) => setTimeout(r, 100));
      return { alive: all.filter((p) => pidAlive(p)), worktrees: worktrees() - 2 };
    }
    const untouched = () => {
      expect(state()).toEqual(before);
      expect(fs.existsSync(path.join(tree, 'node_modules/@playwright/test/index.js'))).toBe(true); // the link went, not its target
      expect(fs.existsSync(path.join(top, 'hook-ran'))).toBe(false);
    };
    return { merge, left, untouched, port, out: path.join(scratch, 'A-1', 'page-shots') };
  }

  it('takes the committed task and the base, a new page only after, and leaves nothing', async () => {
    const p = await project();
    expect(p.merge().note).toMatch(/^page-shots: 3 pictures in .*Only an after picture, the page is new: \/cart$/);
    expect(fs.readdirSync(p.out)).toContain('index.html');
    const pictures = Object.fromEntries(fs.readdirSync(p.out).filter((f) => f.endsWith('.png')).map((f) => [f, fs.readFileSync(path.join(p.out, f), 'utf8')]));
    expect(pictures).toEqual({ 'home-1440-before.png': 'old/ 1440', 'home-1440-after.png': 'new/ 1440', 'cart-1440-after.png': 'new/cart 1440' });
    expect(await p.left()).toEqual({ alive: [], worktrees: 0 });
    p.untouched();
    // A server that is already there is not photographed. The merge call blocks this process, but the system takes the connection.
    const s = net.createServer().listen(p.port, '127.0.0.1');
    await new Promise((r) => s.once('listening', r));
    try {
      expect(p.merge().note).toMatch(/something already answers at 127\.0\.0\.1:\d+/);
    } finally {
      s.close();
    }
  }, 120_000);

  it('an app that does not start in time is stopped with its child processes', async () => {
    const p = await project({ hangs: true });
    const r = p.merge({ limit: '15' });
    expect(r).toMatchObject({ ok: true, timedOut: false });
    expect(r.note).toBe('page-shots: no pictures: the app did not answer in 6 s and was stopped');
    expect(await p.left()).toEqual({ alive: [], worktrees: 0 });
    p.untouched();
  }, 120_000);

  it('an app that ends before it answers is a note with its error, and the server it left behind is ended', async () => {
    const p = await project({ crashes: true });
    expect(p.merge()).toMatchObject({ ok: true, timedOut: false, note: 'page-shots: no pictures: the app ended with exit 3 before it answered: boom' });
    expect(await p.left()).toEqual({ alive: [], worktrees: 0 });
    p.untouched();
  }, 120_000);

  it('a stopped run leaves no child process and no worktree: when the hook itself is stopped', async () => {
    const p = await project({ hangs: true });
    expect(p.merge({ timeoutSec: 8 })).toMatchObject({ timedOut: true });
    expect(await p.left()).toEqual({ alive: [], worktrees: 0 });
    p.untouched();
  }, 120_000);
});

// A build: writes the bundle, and on the side that is to hang (its worktree is called after or before) a pid file, a child that
// outlives it, and no end.
const BUILD = `
const fs = require('node:fs');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/a.js', 'x'.repeat(Number(fs.readFileSync('size.txt', 'utf8'))));
fs.writeFileSync(process.argv[2] + '.env', String(process.env.GITHUB_TOKEN));
if (fs.existsSync(process.argv[2] + '.' + require('node:path').basename(process.cwd()))) {
  const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', windowsHide: true, detached: true });
  fs.appendFileSync(process.argv[2], process.pid + ' ' + c.pid + '\\n');
  setTimeout(() => {}, 60000);
}
`;

describe('the bundle-size sample with BUNDLE_BUILD, run as a merge runs it', () => {
  /** A project with a task in a worktree: its commit makes the bundle twice as large. hangs: which build never ends. */
  function project(hangs?: 'after' | 'before') {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-bundle-')));
    dirs.push(top);
    const [root, tree, pids] = ['project', 'track', 'pids.txt'].map((n) => path.join(top, n));
    copyRepoWithWorktree(root, tree, {
      branch: 'main',
      files: { 'build.js': BUILD, 'size.txt': '10240', 'dist/.gitkeep': '', '.gitignore': 'dist/*\n!dist/.gitkeep\n.ravenseat\n' },
      message: 'start',
      extraBranch: { name: 'queue/A-1', files: { 'size.txt': '20480' }, message: 'a' },
    });
    if (hangs) fs.writeFileSync(`${pids}.${hangs}`, '');
    fs.writeFileSync(path.join(tree, 'dist', 'a-OLD.js'), 'x'.repeat(90 * 1024)); // from an earlier build: never counted
    fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
    fs.copyFileSync(path.join(HC.SAMPLE_DIR, 'bundle-size.mjs'), path.join(root, '.ravenseat', 'hooks', 'bundle-size.mjs'));
    const payload = { schema: 'ravenseat.hook.v1', event: 'before.merge', projectRoot: root, baseBranch: 'main', task: { id: 'A-1', branch: 'queue/A-1', files: [] } };
    const env = cleanEnv({ BUNDLE_PATH: 'dist', BUNDLE_BUILD: `node build.js "${pids}"`, GITHUB_TOKEN: 'fake-token' });
    const merge = (timeoutSec = 60) => UH.runHook('before.merge', payload, { entry: { cmd: [process.execPath, '.ravenseat/hooks/bundle-size.mjs'], timeoutSec }, root, env });
    /** Starts the hook, and ends it with every process below it once the build hangs, as a merge does on a slow machine. */
    async function endedWhole() {
      const hook = spawn(process.execPath, ['.ravenseat/hooks/bundle-size.mjs'], { cwd: root, env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      const gone = new Promise((r) => hook.on('exit', r));
      hook.stdin.end(J(payload));
      for (let i = 0; i < 600 && !fs.existsSync(pids); i += 1) await new Promise((r) => setTimeout(r, 100));
      killTree(hook.pid);
      await gone;
    }
    /** The hook in this process, with a time limit of its own. */
    const limited = async (limitSec: number) => (await import(pathToFileURL(path.join(HC.SAMPLE_DIR, 'bundle-size.mjs')).href)).run({ input: J(payload), env, limitSec });
    const worktrees = () => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8', env: cleanEnv(), windowsHide: true }).split('\n').filter((l) => l.startsWith('worktree ')).length;
    /** What is left some time after a run: living processes of the build, and worktrees beyond the two. */
    async function left() {
      const all = fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split(/\s+/).filter(Boolean).map(Number) : [];
      for (let i = 0; i < 200 && (all.some((p) => pidAlive(p)) || worktrees() > 2); i += 1) await new Promise((r) => setTimeout(r, 100));
      return { started: all.length, alive: all.filter((p) => pidAlive(p)), worktrees: worktrees() - 2 };
    }
    return { root, tree, pids, merge, endedWhole, limited, left };
  }

  it('builds the task and the base with a dist/.gitkeep committed, without the secrets, and changes nothing in your folders', async () => {
    const p = project();
    expect(p.merge()).toMatchObject({ ok: true, note: 'bundle-size: dist: it grew 100.0% (10.0 KB to 20.0 KB), more than 10%. Grew most: a.js +10.0 KB' });
    expect(fs.readFileSync(`${p.pids}.env`, 'utf8')).toBe('undefined');
    expect([p.root, p.tree].map((dir) => fs.readdirSync(path.join(dir, 'dist')).sort())).toEqual([['.gitkeep'], ['.gitkeep', 'a-OLD.js']]);
    expect(await p.left()).toEqual({ started: 0, alive: [], worktrees: 0 });
  }, 120_000);

  it('at its time limit no build and no worktree is left: the base build is stopped, and the limit is still checked', async () => {
    const p = project('before');
    expect((await p.limited(25)).note).toMatch(/^bundle-size: dist is 20\.0 KB, within the limit\. Only the limit was checked: the build of the base commit was stopped after 25 s with everything it started$/);
    expect(await p.left()).toEqual({ started: 2, alive: [], worktrees: 0 });
  }, 120_000);

  it('when the hook itself is stopped no build and no worktree is left', async () => {
    const p = project('after');
    expect(p.merge(15)).toMatchObject({ timedOut: true });
    expect(await p.left()).toEqual({ started: 2, alive: [], worktrees: 0 });
  }, 120_000);

  it('when the hook is ended with every process below it no build and no worktree is left', async () => {
    const p = project('before');
    await p.endedWhole();
    expect(await p.left()).toEqual({ started: 2, alive: [], worktrees: 0 });
  }, 120_000);
});
