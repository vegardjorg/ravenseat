/* e2e-ok: runs hook-push-guard.mjs as a process in a temporary git project (the folded OWNER-ACK exit path), and the
   playwright-check sample as a merge runs it: that a stopped run leaves nothing running shows only with real processes */
// =============================================================
// hookMergeSpawn.test.ts: HOOK-MERGE-1 end to end (review L2). The push guard as a process answers a call without a
// command (Monitor) through the folded OWNER-ACK check and its own exit path (writeThenExit). LOCK-GUARD-1 (owner
// 17.12): the receipt is a note now, never a deny. The decision logic itself is unit-tested in hookMerge.test.ts; this only proves the wiring.
// The project is a temporary folder in os.tmpdir(), never the real queue.
//
// The last describe (PLUGIN-GUIDE-1) runs the sample docs/queue/hooks-examples/playwright-check.mjs as a merge does
// (lib/userHooks.js runHook) with a stand-in for Playwright's cli.js. The stand-in starts its children detached: they outlive
// their parent on every system unless the whole tree is ended. The sample's unit tests are in playwrightSample.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const HC = require(path.join(LIB, 'hookCatalog.js'));
const UH = require(path.join(LIB, 'userHooks.js'));
const LC = require(path.join(LIB, 'lifecycle.js'));
const { pidAlive } = require(path.join(LIB, 'pidIdentity.js'));

// hook-env-ok: runs with its cwd and CLAUDE_PROJECT_DIR in a temp git project, and cleanEnv keeps VITEST (no guard row)
const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const J = (o: object) => JSON.stringify(o);

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));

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
    expect(merge(root)).toMatchObject({ ok: true, note: 'playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium)' });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'env.json'), 'utf8'))).not.toHaveProperty('GITHUB_TOKEN');
    // The step of a merge itself (lib/lifecycle.js), with the entry that enable --block writes.
    const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/playwright-check.mjs', '--block'], timeoutSec: 60, required: false }] } };
    const step = LC.runSync('before.merge', { task: payload().task }, { cfg, root, folder: root, env: process.env });
    expect(step.stop).toContain('playwright-check: 1 failed: e2e/a.spec.ts:1 pays (chromium)');
    // The same worktree with files git does not know.
    fs.writeFileSync(path.join(root, '.git/info/exclude'), '');
    expect(merge(root).note).toBe('playwright-check: the worktree has uncommitted changes, not in the merge. 1 failed: e2e/a.spec.ts:1 pays (chromium)');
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
