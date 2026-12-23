// playwright-check: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Runs your project's own Playwright tests in the task's worktree before the merge, when Playwright and a
// playwright.config file are there. It installs nothing: when something is missing, the note says what, and the merge goes on.
// By default it answers { "note": ... } with the names of the failed tests, and the merge goes on. With the argument --block
// (ravenseat hooks enable playwright-check --block) a failed run answers { "block": ... }, which stops the merge. What was
// not tested (something is missing, no tests, the time limit) is a note in both cases.
// The tests run on the files in the worktree, and the merge takes the commit: the answer says when there are uncommitted changes.
//   PLAYWRIGHT_CHECK_SEC   the time limit in seconds (default 300, at most 570). The merge waits this long, so keep the
//                          run short, and keep "timeoutSec" in the hook's entry above it (enable sets 600).
//   PLAYWRIGHT_CHECK_ENV   names of variables your tests need although they look like secrets, with commas between, such as
//                          TEST_USER_PASSWORD,STRIPE_TEST_KEY.
//
// THE TESTS GET A CLEANED ENVIRONMENT. They are code the task wrote, so what is dropped for a gate command is dropped here:
// variables whose NAME looks like a secret (GITHUB_TOKEN, DB_PASSWORD, AWS_...), and what points to the queue's data. A secret
// under another name stays (PGPASSWORD, MYSQL_PWD, a DATABASE_URL with a password in it). This is no sandbox: the tests
// still run as you, and can read your files.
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
const ENV_KEEP = 'PLAYWRIGHT_CHECK_ENV';
const DEFAULT_SEC = 300;
const MAX_SEC = 570;
const SHOWN = 4;
const TAIL_CHARS = 4000;
const WINDOWS = process.platform === 'win32';
const CLIS = ['node_modules/@playwright/test/cli.js', 'node_modules/playwright/cli.js'];
const CONFIGS = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map((ext) => `playwright.config.${ext}`);
// The launch error of Playwright itself, from its first word: a test can hold any of these texts further in.
const NO_BROWSER = /^(Error: )?browserType\.launch(PersistentContext)?: \W*(Executable doesn't exist at |Host system is missing dependencies to run browsers|Chromium distribution '[^']*' is not found)/;
const NO_TESTS = /^(error: )?no tests found/i;

// From here to the end of dropReason: a copy of lib/gateEnv.js, since a hook imports nothing from Ravenseat. A test compares them.
/** Never dropped (upper case; Windows names are compared without case). */
const KEEP = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USER', 'USERNAME', 'LOGNAME', 'SHELL',
  'TEMP', 'TMP', 'TMPDIR', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ', 'CI',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'FORCE_COLOR', 'NO_COLOR',
]);

/** The role marker for a track (plans/client-adapter-plan.md point 4): kept, it only restricts the child further. */
const QUEUE_KEEP = new Set(['QUEUE_AGENT_ROLE', 'QUEUE_ATTEMPT']);

/** Variables that point to the project root (and so to the data folder). */
const LOCATION_NAMES = new Set(['RAVENSEAT_PROJECT_DIR', 'CLAUDE_PROJECT_DIR']);

/** The variables that name a plugin and its command line (lib/userHooks.js chainEnv). */
const PLUGIN_NAMES = new Set(['RAVENSEAT_PLUGIN', 'RAVENSEAT_PLUGIN_COUNTED', 'RAVENSEAT_PLUGIN_DIR', 'RAVENSEAT_CLI']);

/** Known secret names that the generic shapes below do not catch. */
const SECRET_NAMES = new Set([
  'GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITLAB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN',
  'SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_ASKPASS', 'SUDO_ASKPASS', 'GOOGLE_APPLICATION_CREDENTIALS',
  'HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN', 'DOCKER_AUTH_CONFIG', 'KUBECONFIG',
]);

/** Providers whose every variable is dropped (cloud accounts and model APIs). */
const SECRET_PREFIXES = [
  'AWS_', 'AZURE_', 'ARM_', 'GOOGLE_', 'GCLOUD_', 'GCP_', 'CLOUDSDK_', 'ANTHROPIC_', 'OPENAI_', 'GEMINI_',
  'MISTRAL_', 'COHERE_', 'GROQ_', 'DIGITALOCEAN_', 'HEROKU_', 'VERCEL_', 'NETLIFY_', 'CLOUDFLARE_',
  'SUPABASE_', 'STRIPE_', 'TWILIO_', 'SENTRY_AUTH', 'SLACK_', 'DOPPLER_', 'VAULT_',
];

/** Generic secret shapes in a name (upper case). */
const SECRET_SHAPES = [
  /(^|_)TOKEN$/,
  /(^|_)SECRET($|_)/,
  /(^|_)PASSWORD$/,
  /(^|_)PASSWD$/,
  /(^|_)API_?KEY$/,
  /(^|_)ACCESS_KEY(_ID)?$/,
  /(^|_)PRIVATE_KEY$/,
  /(^|_)CREDENTIALS?$/,
  /AUTHTOKEN/,
  /AUTH_TOKEN/,
];

/** Why `name` (with `value`) is dropped, or null when it is kept. Pure. */
function dropReason(name, value, { storePaths = [], windows = false } = {}) {
  const upper = String(name).toUpperCase();
  if (KEEP.has(upper)) return null;
  if (upper.startsWith('QUEUE_') && !QUEUE_KEEP.has(upper)) return 'queue location';
  if (LOCATION_NAMES.has(upper)) return 'queue location';
  if (PLUGIN_NAMES.has(upper)) return 'plugin';
  const norm = (s) => {
    const t = String(s ?? '').split('\\').join('/');
    return windows ? t.toLowerCase() : t;
  };
  const v = norm(value);
  if (storePaths.some((p) => p && v.includes(norm(p)))) return 'points to the evidence store';
  if (SECRET_NAMES.has(upper)) return 'secret';
  if (SECRET_PREFIXES.some((p) => upper.startsWith(p))) return 'secret';
  if (SECRET_SHAPES.some((r) => r.test(upper))) return 'secret';
  return null;
}

/** The queue's data folder: `dataFolder` in the project's queue.config.json, or its default. Throws when the file cannot be read. */
function dataFolder(env, root) {
  const places = env.QUEUE_CONFIG ? [env.QUEUE_CONFIG] : ['queue.config.json', '.ravenseat/queue.config.json'];
  const file = places.map((f) => path.resolve(root, f)).find((f) => fs.existsSync(f));
  if (!file) return 'scripts/.queue';
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).dataFolder || 'scripts/.queue';
  } catch {
    throw new Error(`${path.basename(file)} cannot be read, so the queue's data folder is unknown`);
  }
}

/**
 * The environment the tests get: the one of a gate command. ENV_KEEP brings back what looks like a secret, never what points
 * to the queue. root: the project's.
 */
export function testEnv(env, root) {
  const keep = new Set(String(env[ENV_KEEP] ?? '').toUpperCase().split(/[\s,]+/));
  const stores = [env.QUEUE_FOLDER, dataFolder(env, root), '.queue'].filter(Boolean).map((p) => path.resolve(root, p)).filter((p) => p !== path.resolve(root));
  const stays = ([name, value]) => {
    const why = value === undefined ? 'unset' : dropReason(name, value, { storePaths: stores, windows: WINDOWS });
    return why === null || (why === 'secret' && keep.has(name.toUpperCase()));
  };
  return { ...Object.fromEntries(Object.entries(env).filter(stays)), FORCE_COLOR: '0' };
}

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

/** The text of one error in the report; a thrown value that is no Error has `value`. */
const errorText = (e) => line([e?.message, e?.value, e].find((t) => typeof t === 'string') ?? 'an error without a text', 2000);

/** What Playwright's JSON report says: { failed: [{ name, errors }], errors, passed, skipped }. */
export function readReport(report) {
  const failed = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests ?? [])
        if (t.status === 'unexpected')
          failed.push({
            name: `${spec.file}:${spec.line} ${spec.title}${t.projectName ? ` (${t.projectName})` : ''}`,
            errors: (t.results ?? []).flatMap((r) => [r.error, ...(r.errors ?? [])]).filter(Boolean).map(errorText),
          });
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report?.suites ?? []) walk(s);
  const count = (key) => Number(report?.stats?.[key]) || 0;
  return { failed, errors: (report?.errors ?? []).map(errorText), passed: count('expected') + count('flaky'), skipped: count('skipped') };
}

/**
 * The answer for a finished run: { note }, or { block } with block true when the run failed.
 * @param {{ code: number|null, timedOut?: boolean, alive?: number|null, error?: string, tail?: string, report: object|null, limitSec: number, changes?: string }} r
 *   changes: what to say first about uncommitted changes (uncommitted), '' for none
 */
export function answerFor(r, { block = false } = {}) {
  const say = (text) => `playwright-check: ${r.changes ?? ''}${text}`;
  const note = (text) => ({ note: say(text) });
  const bad = (text) => (block ? { block: say(text) } : note(text));
  if (r.alive) return note(`the run could not be stopped: end process ${r.alive} yourself`);
  if (r.timedOut) return note(`stopped after ${r.limitSec} s with everything it started, so the tests have no result. ${ENV_LIMIT} sets the limit (at most ${MAX_SEC})`);
  if (r.error) return note(`could not start: ${line(r.error)}`);
  const { failed, errors, passed, skipped } = readReport(r.report);
  // "Not tested" only when every error in the report says so: one other error is a broken run. Output without a report never is.
  const every = (list, kind) => list.length > 0 && list.every((e) => kind.test(e));
  const browserless = failed.filter((f) => every(f.errors, NO_BROWSER)).length;
  if (browserless === failed.length && every([...failed.flatMap((f) => f.errors), ...errors], NO_BROWSER)) return note('nothing tested: the browsers of Playwright are not installed. Run: npx playwright install');
  if (failed.length) {
    const more = failed.length > SHOWN ? ` and ${failed.length - SHOWN} more` : '';
    const why = browserless ? ` (${browserless} for lack of a browser)` : '';
    return bad(`${failed.length} failed${why}: ${failed.slice(0, SHOWN).map((f) => line(f.name, 55)).join('; ')}${more}`);
  }
  if (every(errors, NO_TESTS)) return note('nothing tested: Playwright found no tests');
  if (r.code !== 0) return bad(`the run failed (exit ${r.code}): ${line(r.report ? errors.join(' ') : r.tail) || 'no reason given'}`);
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

const gitText = (args, cwd, env = process.env) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });

/**
 * What the answer says first when the files the tests run on are not the commit that is merged, else ''. git can start
 * programs its config names (fsmonitor, filters), so it gets the environment of the tests (`env`).
 */
function uncommitted(git, folder, env) {
  try {
    return git(['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain'], folder, env).trim() ? 'the worktree has uncommitted changes, not in the merge. ' : '';
  } catch {
    return 'git could not say if the worktree has uncommitted changes. ';
  }
}

/**
 * The hook on one payload text: the answer object. Never throws.
 * @param {{ input: string, block?: boolean, env?: object, git?: (args: string[], cwd: string, env?: object) => string, exec?: typeof runGuarded, cwd?: string }} o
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
    const runEnv = { ...testEnv(env, e.projectRoot || cwd), CI: env.CI ?? '1', PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile };
    delete runEnv.PLAYWRIGHT_JSON_OUTPUT_FILE;
    delete runEnv.PLAYWRIGHT_JSON_OUTPUT_DIR;
    // Results and report go to a temp folder, so the worktree stays clean.
    const args = [cli, 'test', '--reporter=json', `--output=${path.join(temp, 'results')}`];
    const changes = uncommitted(git, folder, runEnv); // before the run: the tests can write files
    const r = await exec({ cwd: folder, args, limitMs: limitSec * 1000, temp }, runEnv);
    let report = null;
    try {
      report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      readReport(report); // throws on JSON of another shape, which is no report either
    } catch {
      report = null; // answerFor says that there is none
    }
    return answerFor({ ...r, report, limitSec, changes }, { block });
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
