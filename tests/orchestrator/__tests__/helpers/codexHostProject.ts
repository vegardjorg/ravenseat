// =============================================================
// codexHostProject.ts: a queue of its own with a fake codex program first on PATH (CDX-WAKE-1), for the `ravenseat open-codex` and
// wake message cases in ../clientRunner.e2e.test.ts. The fake's server, its terminal and `codex queue` each write what they
// were given to a log. No real codex runs, and nothing outside the project's own folder is read or written.
// codexOnlyProject is a project with no queue yet and a fake `codex exec` that builds and reviews (CODEX-PATH-TEST-1).
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from '../fixtures/gitTemplate';
import { seedQueue } from './seedQueue';
import { THREAD, writeSession } from '../../lib/__tests__/codexSessionRows';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');

/**
 * The fake codex. As the terminal it does what the session would: it starts a wait and stops it, then starts one that ends by
 * itself. Last it asks the server for one more wait (/wait), which is still running when the terminal ends. As in the real one, the
 * program that is started as the server only starts the server itself and passes signals on, and the session's commands run below
 * that. `detached`: node ends its other children with itself on Windows, the real server does not.
 */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, auth: process.env.RAVENSEAT_CODEX_AUTH ?? null, ...o }) + '\\n');
const left = process.env.FAKE_LOG + '.left';
const startWait = (ms, o) => spawn(process.execPath, [process.env.FAKE_CLI, 'wait', '--debounce', '0', '--check-min', '0', '--timeout', String(ms / 3600000)], { env: { ...process.env, CODEX_THREAD_ID: '${THREAD}' }, windowsHide: true, ...o });
const wait = (ms, stop) => new Promise((resolve) => {
  const child = startWait(ms);
  let out = '';
  child.stdout.on('data', (d) => { out += d; if (stop && out.includes('Waiting for the owner')) child.kill(); });
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => { log({ as: stop ? 'stopped wait' : 'wait', out, code }); resolve(); });
});
const leaveWait = async () => {
  await fetch(process.env.RAVENSEAT_CODEX_SERVER.replace('ws:', 'http:') + '/wait');
  for (let i = 0; i < 300 && !fs.readFileSync(left, 'utf8').includes('Waiting for the owner'); i++) await new Promise((r) => setTimeout(r, 100));
};
if (args[0] === 'app-server' && !process.env.FAKE_INNER) {
  const server = spawn(process.execPath, [__filename, ...args], { stdio: 'inherit', windowsHide: true, env: { ...process.env, FAKE_INNER: '1' } });
  process.on('SIGTERM', () => server.kill('SIGTERM'));
  server.on('exit', (code) => process.exit(code ?? 1));
} else if (args[0] === 'app-server') {
  log({ as: 'server' });
  const { hostname, port } = new URL(args[args.indexOf('--listen') + 1]);
  const serve = (q, r) => {
    if (q.url === '/wait') {
      const file = fs.openSync(left, 'a');
      startWait(120000, { detached: true, stdio: ['ignore', file, file] });
    }
    r.writeHead(q.url === '/readyz' ? 200 : 404).end();
  };
  require('node:http').createServer(serve).listen(Number(port), hostname);
} else if (args[0] === 'queue') {
  log({ as: 'queue' });
} else {
  log({ as: 'terminal' });
  wait(60000, true).then(() => wait(1000, false)).then(leaveWait).then(() => process.exit(3));
}
`;

/** Makes `bin` a folder with this program as codex, the way an npm install leaves it. */
function putCodex(bin: string, program: string) {
  if (process.platform === 'win32') {
    const js = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fs.mkdirSync(path.dirname(js), { recursive: true });
    fs.writeFileSync(js, program);
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '');
  } else {
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'codex'), program, { mode: 0o755 });
  }
}

type Seed = NonNullable<Parameters<typeof seedQueue>[1]>;
/** `folder` is the caller's own temp folder. `run` is one ravenseat call, `rows` what the fake codex was given so far. */
export function codexHostProject(folder: string, tasks: object[] = [], after?: Seed['after']) {
  const repo = path.join(folder, 'repo');
  copyRepo(repo);
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
  seedQueue(folder, { projects: {}, tasks, after } as Seed);
  const bin = path.join(folder, 'bin');
  putCodex(bin, FAKE);
  // A home folder of its own, with the file of a session whose last turn has ended.
  const home = path.join(folder, 'home');
  writeSession(home, [{ type: 'event_msg', payload: { type: 'task_started' } }, { type: 'event_msg', payload: { type: 'task_complete' } }]);
  const own = path.join(folder, 'home.cjs');
  fs.writeFileSync(own, `const os = require('node:os'); const info = os.userInfo; os.userInfo = (...a) => ({ ...info(...a), homedir: ${JSON.stringify(home)} });\n`);
  const log = path.join(folder, 'codex.jsonl');
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const env = cleanGitEnv({
    [pathKey]: `${bin}${path.delimiter}${process.env[pathKey]}`,
    NODE_OPTIONS: `--require "${own.split(path.sep).join('/')}"`,
    FAKE_LOG: log,
    FAKE_CLI: RAVENSEAT,
    RAVENSEAT_HOST: 'codex',
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  });
  for (const name of ['RAVENSEAT_CODEX_SERVER', 'RAVENSEAT_CODEX_AUTH', 'CODEX_THREAD_ID']) delete env[name];
  const run = (args: string[], more: Record<string, string> = {}, onOut: (all: string) => void = () => {}) =>
    new Promise<{ code: number | null; out: string; sec: number }>((resolve) => {
      const t0 = Date.now();
      const child = spawn(process.execPath, [RAVENSEAT, ...args], { env: { ...env, ...more }, cwd: repo });
      let out = '';
      for (const s of [child.stdout, child.stderr])
        s.on('data', (d) => {
          out += String(d);
          onOut(out);
        });
      child.on('close', (code) => resolve({ code, out, sec: (Date.now() - t0) / 1000 }));
    });
  const rows = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  /** What the wait that was left running below the server has printed so far. */
  const leftOut = () => fs.readFileSync(`${log}.left`, 'utf8');
  return { run, rows, leftOut };
}

/**
 * The fake codex as `codex exec` (CODEX-PATH-TEST-1). Builder: a commit in the file its task owns, `first` in round one and
 * `fixed` after it. Reviewer: one finding until the branch has `fixed`, as the JSON the review schema asks for. While the file
 * `limit` is there (the reset, in Unix seconds) a builder ends without quota, with the usage row Codex leaves in its session file.
 */
const execFake = (folder: string) => `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
const at = (name) => path.join(${JSON.stringify(folder)}, name);
const say = (o) => console.log(JSON.stringify(o));
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', windowsHide: true });
const log = (o) => fs.appendFileSync(at('codex.jsonl'), JSON.stringify(o) + '\\n');
process.on('uncaughtException', (e) => { log({ as: 'crash', error: e.message }); process.exit(1); });
if (args[0] === '--version') console.log('codex-cli 0.0.0');
else if (args[0] === 'exec') {
  const input = fs.readFileSync(0, 'utf8');
  const end = (text) => {
    say({ type: 'item.completed', item: { type: 'agent_message', text } });
    say({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } });
  };
  say({ type: 'thread.started', thread_id: 'fake-' + process.pid });
  say({ type: 'turn.started' });
  const role = /^Your role is (\\S+)\\./.exec(input)?.[1];
  if (role) {
    const id = /\\b(?:queue\\/|rev-)(T\\d)\\b/.exec(input)[1];
    const fixed = git('show', 'queue/' + id + ':' + id + '.txt').includes('fixed');
    log({ as: role, id, fixed });
    end(JSON.stringify({
      reviewed: true, criteria: [], previous: [], unverified: [], door: null, blast: null, notes: [],
      findings: fixed ? [] : [{ severity: 'M', mark: 'fix-round', class: 'other', file: id + '.txt', line: 1, text: 'The file says first only; add the line fixed.' }],
    }));
  } else if (fs.existsSync(at('limit'))) {
    const resets_at = Number(fs.readFileSync(at('limit'), 'utf8'));
    log({ as: 'limit', id: process.env.RAVENSEAT_TASK_ID });
    const day = path.join(process.env.CODEX_HOME, 'sessions', '2026', '12', '27');
    fs.mkdirSync(day, { recursive: true });
    const rate_limits = { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at }, secondary: null };
    fs.writeFileSync(path.join(day, 'rollout-limit.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits } }) + '\\n');
    const message = "You've hit your usage limit.";
    say({ type: 'error', message });
    say({ type: 'turn.failed', error: { message } });
    process.exitCode = 1;
  } else {
    const id = process.env.RAVENSEAT_TASK_ID, file = id + '.txt';
    fs.appendFileSync(file, fs.existsSync(file) ? 'fixed\\n' : 'first\\n');
    git('add', '--', file);
    git('commit', '-q', '-m', 'work on ' + id, '--', file);
    log({ as: 'builder', id });
    end('RESULT status=DONE branch=' + process.env.RAVENSEAT_BRANCH + ' commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-');
  }
}
`;

/**
 * A git repo with no queue yet, for a user who has only Codex: the fake above is on PATH, and no folder with claude, agy or a
 * real codex is. The home folder is its own and no QUEUE_ or RAVENSEAT_ variable is set, so setup, init and takeover are the real first steps.
 */
export function codexOnlyProject(folder: string) {
  const [repo, home, bin] = ['repo', 'home', 'bin'].map((n) => path.join(folder, n));
  copyRepo(repo, { gitConfig: { 'user.name': 'Path Owner', 'user.email': 'owner@codex-path.dev', 'core.autocrlf': 'false' } });
  fs.mkdirSync(home);
  putCodex(bin, execFake(folder));
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const clients = ['claude', 'agy', 'codex'].flatMap((n) => [n, `${n}.exe`, `${n}.cmd`]);
  const others = String(process.env[pathKey]).split(path.delimiter).filter((d) => d && !clients.some((f) => fs.existsSync(path.join(d, f))));
  const env = cleanGitEnv({ [pathKey]: [bin, ...others].join(path.delimiter), HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, CODEX_HOME: path.join(home, '.codex'), GIT_CONFIG_GLOBAL: '/dev/null' });
  for (const name of Object.keys(env)) if (/^(?:CLAUDE|CODEX_(?!HOME$)|ANTIGRAVITY)/i.test(name)) delete env[name];
  let printed = '';
  /** One command, as the user or the Codex session runs it. Everything it prints is kept in said(). */
  const start = (...args: string[]) => {
    const child = spawn(process.execPath, [RAVENSEAT, ...args], { env, cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += String(d)));
    const ended = new Promise<{ code: number | null; out: string }>((resolve) =>
      child.on('close', (code) => {
        printed += `$ ravenseat ${args.join(' ')}\n${out}\n`;
        resolve({ code, out });
      }),
    );
    return { ended, out: () => out, kill: () => child.kill('SIGKILL') };
  };
  const run = (...args: string[]) => start(...args).ended;
  const log = path.join(folder, 'codex.jsonl');
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const data = path.join(repo, 'scripts', '.queue');
  return { repo, env, data, start, run, runs, said: () => printed, limit: path.join(folder, 'limit') };
}

/** Does the fake server at this address still answer? */
export const serverAnswers = (url: string) => fetch(`${url.replace('ws:', 'http:')}/readyz`).then((r) => r.ok, () => false);
