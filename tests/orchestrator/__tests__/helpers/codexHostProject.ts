// =============================================================
// codexHostProject.ts: a queue of its own with a fake codex program first on PATH (CDX-WAKE-1), for the `ravenseat open-codex` and
// wake message cases in ../clientRunner.e2e.test.ts. The fake's server, its terminal and `codex queue` each write what they
// were given to a log. No real codex runs, and nothing outside the project's own folder is read or written.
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

type Seed = NonNullable<Parameters<typeof seedQueue>[1]>;
/** `folder` is the caller's own temp folder. `run` is one ravenseat call, `rows` what the fake codex was given so far. */
export function codexHostProject(folder: string, tasks: object[] = [], after?: Seed['after']) {
  const repo = path.join(folder, 'repo');
  copyRepo(repo);
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
  seedQueue(folder, { projects: {}, tasks, after } as Seed);
  const bin = path.join(folder, 'bin');
  if (process.platform === 'win32') {
    const js = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fs.mkdirSync(path.dirname(js), { recursive: true });
    fs.writeFileSync(js, FAKE);
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '');
  } else {
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'codex'), FAKE, { mode: 0o755 });
  }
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

/** Does the fake server at this address still answer? */
export const serverAnswers = (url: string) => fetch(`${url.replace('ws:', 'http:')}/readyz`).then((r) => r.ok, () => false);
