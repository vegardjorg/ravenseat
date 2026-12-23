// playwright-check: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Runs your project's own Playwright tests in the task's worktree before the merge, when Playwright and a
// playwright.config file are there. It installs nothing: when something is missing, the note says what, and the merge goes on.
// By default it answers { "note": ... } with the names of the failed tests, and the merge goes on. With the argument --block
// (ravenseat hooks enable playwright-check --block) a failed run answers { "block": ... }, which stops the merge. What was
// not tested (something is missing, no tests, the time limit) is a note in both cases.
//   PLAYWRIGHT_CHECK_SEC   the time limit in seconds (default 300, at most 570). The merge waits this long, so keep the
//                          run short, and keep "timeoutSec" in the hook's entry above it (enable sets 600).
// CI=1 is set for the run unless you have set CI, so the usual `reuseExistingServer: !process.env.CI` starts a server of its
// own and never tests a server you have running from another folder.
//
// NOTHING IS LEFT RUNNING. Playwright runs under a small guard (this file with --guard). The guard ends Playwright and
// everything it started, browsers and the dev server too, at the time limit and also when this hook itself is stopped: it
// notices that by its stdin closing, which happens however the hook ends. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_LIMIT = 'PLAYWRIGHT_CHECK_SEC';
const DEFAULT_SEC = 300;
const MAX_SEC = 570;
const SHOWN = 4;
const TAIL_CHARS = 4000;
const WINDOWS = process.platform === 'win32';
const CLIS = ['node_modules/@playwright/test/cli.js', 'node_modules/playwright/cli.js'];
const CONFIGS = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map((ext) => `playwright.config.${ext}`);
const NO_BROWSER = /Executable doesn't exist|playwright install|missing dependencies to run browsers/i;
const NO_TESTS = /no tests found/i;

/** The time limit in seconds; a bad number counts as unset. */
export function limitFrom(env = {}) {
  const n = Number(env[ENV_LIMIT]);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_SEC) : DEFAULT_SEC;
}

/** The folder where a branch is checked out, from `git worktree list --porcelain`, or null. */
export function worktreeOf(listing, branch) {
  for (const part of String(listing).split(/\r?\n\r?\n/)) {
    const lines = part.split(/\r?\n/);
    if (lines.includes(`branch refs/heads/${branch}`)) return lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length) ?? null;
  }
  return null;
}

/** One short line: no colour codes, control characters as spaces. */
const line = (text, max = 160) =>
  [...String(text ?? '').replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')]
    .map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127 ? ' ' : c))
    .join('')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, max);

/** What Playwright's JSON report says: { failed: [{ name, error }], errors, passed, skipped }. */
export function readReport(report) {
  const failed = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests ?? [])
        if (t.status === 'unexpected')
          failed.push({
            name: `${spec.file}:${spec.line} ${spec.title}${t.projectName ? ` (${t.projectName})` : ''}`,
            error: (t.results ?? []).flatMap((r) => [r.error, ...(r.errors ?? [])]).map((e) => e?.message ?? '').join('\n'),
          });
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report?.suites ?? []) walk(s);
  const count = (key) => Number(report?.stats?.[key]) || 0;
  return { failed, errors: (report?.errors ?? []).map((e) => String(e?.message ?? e)), passed: count('expected') + count('flaky'), skipped: count('skipped') };
}

/**
 * The answer for a finished run: { note }, or { block } with block true when the run failed.
 * @param {{ code: number|null, timedOut?: boolean, alive?: number|null, error?: string, tail?: string, report: object|null, limitSec: number }} r
 */
export function answerFor(r, { block = false } = {}) {
  const note = (text) => ({ note: `playwright-check: ${text}` });
  const bad = (text) => (block ? { block: `playwright-check: ${text}` } : note(text));
  if (r.alive) return note(`the run could not be stopped: end process ${r.alive} yourself`);
  if (r.timedOut) return note(`stopped after ${r.limitSec} s with everything it started, so the tests have no result. ${ENV_LIMIT} sets the limit (at most ${MAX_SEC})`);
  if (r.error) return note(`could not start: ${line(r.error)}`);
  const { failed, errors, passed, skipped } = readReport(r.report);
  const said = [...errors, ...(r.report ? [] : [r.tail ?? ''])].join('\n');
  const noBrowser = failed.length ? failed.every((f) => NO_BROWSER.test(f.error)) : NO_BROWSER.test(said);
  if (noBrowser) return note('nothing tested: the browsers of Playwright are not installed. Run: npx playwright install');
  if (failed.length) {
    const more = failed.length > SHOWN ? ` and ${failed.length - SHOWN} more` : '';
    return bad(`${failed.length} failed: ${failed.slice(0, SHOWN).map((f) => line(f.name, 55)).join('; ')}${more}`);
  }
  if (NO_TESTS.test(said)) return note('nothing tested: Playwright found no tests');
  if (r.code !== 0) return bad(`the run failed (exit ${r.code}): ${line(said) || 'no reason given'}`);
  if (!r.report) return note('the run ended without a report, so the tests have no result');
  return note(passed ? `${passed} passed${skipped ? `, ${skipped} skipped` : ''}` : `nothing tested: ${skipped} skipped`);
}

/** Every process below pid (POSIX), parents first. Playwright starts browsers and the server in groups of their own. */
function below(pid) {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  const rows = String(r.stdout ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (let i = 0; i < found.length; i += 1) found.push(...rows.filter(([, parent]) => parent === found[i]).map(([child]) => child));
  return found.slice(1);
}

/** Ends a process that still runs, and everything it started. */
function killTree(pid) {
  if (WINDOWS) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
    return;
  }
  for (const p of [pid, ...below(pid)])
    for (const target of [-p, p])
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // already gone, or no group of its own
      }
}

/** The guard: runs `node <args>` in cwd, and prints { code, timedOut, alive, error, tail } as JSON when it has ended. */
function guard({ cwd, args, limitMs, temp }) {
  let [tail, timedOut, over] = ['', false, false];
  const finish = (r) => {
    if (over) return;
    over = true;
    process.stdout.write(JSON.stringify({ code: null, timedOut, alive: null, tail, ...r }), () => process.exit());
  };
  const child = spawn(process.execPath, args, { cwd, detached: !WINDOWS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (tail = `${tail}${d}`.slice(-TAIL_CHARS)));
  child.on('error', (e) => finish({ error: e.message }));
  // Not only 'close': a process that was left behind could hold the output open.
  child.on('exit', (code) => setTimeout(() => finish({ code }), 500));
  child.on('close', (code) => finish({ code }));
  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) killTree(child.pid);
    setTimeout(() => finish({ alive: child.pid }), 10_000);
  };
  setTimeout(() => {
    timedOut = true;
    stop();
  }, limitMs);
  let gone = false;
  const parentGone = () => {
    if (gone || over) return;
    gone = true;
    stop();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    process.exit();
  };
  process.stdout.on('error', parentGone);
  for (const ev of ['end', 'close', 'error']) process.stdin.on(ev, parentGone);
  process.stdin.resume();
}

/** Starts the guard, detached so that it outlives this hook, and gives its answer. */
function runGuarded(job, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--guard', JSON.stringify(job)], { env, detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdin.on('error', () => {}); // the guard ended first; its answer, or none, is read below
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => resolve({ code: null, error: e.message }));
    child.on('close', () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve({ code: null, error: 'the guard of the run gave no answer' });
      }
    });
  });
}

const gitText = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });

/**
 * The hook on one payload text: the answer object. Never throws.
 * @param {{ input: string, block?: boolean, env?: object, git?: (args: string[], cwd: string) => string, exec?: typeof runGuarded, cwd?: string }} o
 */
export async function run({ input, block = false, env = process.env, git = gitText, exec = runGuarded, cwd = process.cwd() }) {
  const note = (text) => ({ note: `playwright-check: ${text}` });
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return note('stdin was not one JSON object');
  }
  const branch = e?.task?.branch;
  if (typeof branch !== 'string' || !branch) return note('no branch in the payload');
  let folder;
  try {
    folder = worktreeOf(git(['worktree', 'list', '--porcelain'], e.projectRoot || cwd), branch);
  } catch {
    return note('nothing tested: git could not list the worktrees');
  }
  if (!folder || !fs.existsSync(folder)) return note(`nothing tested: ${line(branch, 80)} has no worktree`);
  const cli = CLIS.map((f) => path.join(folder, f)).find((f) => fs.existsSync(f));
  if (!cli) return note('nothing tested: Playwright is not installed in this project. Install it with: npm install -D @playwright/test');
  if (!CONFIGS.some((f) => fs.existsSync(path.join(folder, f)))) return note('nothing tested: there is no playwright.config file at the top of the project');

  let temp = null;
  try {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-check-'));
    const reportFile = path.join(temp, 'report.json');
    const limitSec = limitFrom(env);
    const runEnv = { ...env, CI: env.CI ?? '1', PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile };
    delete runEnv.PLAYWRIGHT_JSON_OUTPUT_FILE;
    delete runEnv.PLAYWRIGHT_JSON_OUTPUT_DIR;
    // Results and report go to a temp folder, so the worktree stays clean.
    const args = [cli, 'test', '--reporter=json', `--output=${path.join(temp, 'results')}`];
    const r = await exec({ cwd: folder, args, limitMs: limitSec * 1000, temp }, runEnv);
    let report = null;
    try {
      report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    } catch {
      report = null; // answerFor says that there is none
    }
    return answerFor({ ...r, report, limitSec }, { block });
  } catch (err) {
    return note(`could not run: ${line(err?.message ?? err)}`);
  } finally {
    try {
      if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file still held for a moment: the system's temp folder is cleaned by the system
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === '--guard') guard(JSON.parse(process.argv[3]));
  else {
    let input = '';
    process.stdin.on('data', (c) => (input += c));
    process.stdin.on('end', async () => process.stdout.write(`${JSON.stringify(await run({ input, block: process.argv.includes('--block') }))}\n`));
  }
}
