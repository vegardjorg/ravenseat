// =============================================================
// codexHost.e2e.test.ts: `ravenseat open-codex` and the wake message of `ravenseat wait`, as real processes (CDX-WAKE-1). The codex
// program is a fake one, first on PATH: its server, its terminal and `codex queue` each write what they were given to a log. No
// real codex runs, and nothing outside the test's own folder is read or written. The logic: lib/__tests__/codexWake.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';
import { THREAD, writeSession } from '../lib/__tests__/codexSessionRows';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const WAKE = 'Ravenseat: the queue changed. Run ravenseat pulse-check.';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

/**
 * The fake codex. As the terminal it does what the session would: it starts a wait and stops it, then starts one that ends by
 * itself. FAKE_QUEUE_EXIT is the exit code of `codex queue`.
 */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, pid: process.pid, auth: process.env.RAVENSEAT_CODEX_AUTH ?? null, ...o }) + '\\n');
const wait = (ms, stop) => new Promise((resolve) => {
  const child = spawn(process.execPath, [process.env.FAKE_CLI, 'wait', '--debounce', '0', '--check-min', '0', '--timeout', String(ms / 3600000)], { env: { ...process.env, CODEX_THREAD_ID: '${THREAD}' } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; if (stop && out.includes('Waiting for the owner')) child.kill(); });
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => { log({ as: stop ? 'stopped wait' : 'wait', out, code }); resolve(); });
});
if (args[0] === 'app-server') {
  log({ as: 'server' });
  const { hostname, port } = new URL(args[args.indexOf('--listen') + 1]);
  require('node:http').createServer((q, r) => r.writeHead(q.url === '/readyz' ? 200 : 404).end()).listen(Number(port), hostname);
} else if (args[0] === 'queue') {
  log({ as: 'queue' });
  process.exit(Number(process.env.FAKE_QUEUE_EXIT ?? 0));
} else {
  log({ as: 'terminal' });
  wait(60000, true).then(() => wait(1000, false)).then(() => process.exit(3));
}
`;

type Seed = NonNullable<Parameters<typeof seedQueue>[1]>;
function project(tasks: object[] = [], after?: Seed['after']) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-host-'));
  temporary.push(folder);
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
  return { folder, repo, run, rows };
}

/** Does the fake server still answer? */
const answers = (url: string) => fetch(`${url.replace('ws:', 'http:')}/readyz`).then((r) => r.ok, () => false);

describe('ravenseat open-codex, with a fake codex program', () => {
  it('acceptance 1 and 2: the terminal is on a local server with a token; a wait that ends sends one message, a stopped one none', async () => {
    const p = project();
    const r = await p.run(['open-codex']);
    const rows = p.rows();
    expect(rows.map((x) => x.as), r.out).toEqual(['server', 'terminal', 'stopped wait', 'queue', 'wait']);
    const [server, terminal, stopped, queue, wait] = rows;
    const url = server.args[server.args.indexOf('--listen') + 1];
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    expect(server.args.slice(-3)).toEqual(['capability-token', '--ws-token-sha256', createHash('sha256').update(server.auth).digest('hex')]);
    expect(terminal.args).toEqual(['--remote', url, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH']);
    expect(terminal.auth).toBe(server.auth);
    expect(stopped.out).toContain('Waiting for the owner');
    expect(queue.args).toEqual(['queue', '--remote', url, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH', '--thread', THREAD, '--message', WAKE]);
    expect(queue.auth).toBe(server.auth);
    expect(wait.out).toContain('Wakeup: leave ravenseat wait running and end the turn');
    expect(wait.out).toMatch(/TIMEOUT, nothing changed[\s\S]*Wakeup: the message was sent\./);
    expect(wait.code).toBe(0);
    // The token is in no argument and no output, the exit code is the terminal's, and the server is gone.
    expect(JSON.stringify(rows.map((x) => [x.args, x.out])) + r.out).not.toContain(server.auth);
    expect(r.code).toBe(3);
    for (let i = 0; i < 50 && (await answers(url)); i++) await new Promise((f) => setTimeout(f, 100));
    expect(await answers(url)).toBe(false);
  }, 90_000);

  it('acceptance 3: a wait without the server, and one whose message fails, say so in one line and end as before', async () => {
    const p = project();
    const short = ['wait', '--debounce', '0', '--check-min', '0', '--timeout', String(1 / 3600)];
    const none = await p.run(short, { CODEX_THREAD_ID: THREAD });
    expect(none.code).toBe(0);
    expect(none.out).toContain('keep the turn open');
    expect(none.out).toContain('No wake message here: this session was not started with ravenseat open-codex.');
    expect(p.rows()).toEqual([]);
    const failed = await p.run(short, { CODEX_THREAD_ID: THREAD, RAVENSEAT_CODEX_SERVER: 'ws://127.0.0.1:9', RAVENSEAT_CODEX_AUTH: 'fake-token', FAKE_QUEUE_EXIT: '1' });
    expect(failed.code).toBe(0);
    expect(failed.out).toContain('Wakeup: no wake message (codex queue ended with exit code 1).');
    expect(p.rows().map((x) => x.as)).toEqual(['queue']);
  }, 60_000);

  it('a run started by hand that ends wakes the wait within seconds, not at the next check', async () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-host-s-'));
    temporary.push(scratch);
    const report = path.join(scratch, 'A', 'track-result.md');
    const p = project([
      {
        id: 'A', title: 'Task A', domain: 'dom-A', class: 'K', status: 'running', branch: 'queue/A', started, mission: 'x', owned_files: ['a.ts'], added_by: 'owner', added_at: started,
      },
    ], (q) => (q.tasks[0].attempts = [{ id: 'A-1', n: 1, state: 'running', client: 'claude', started, artifacts: { report } }]));
    let wrote = false;
    const r = await p.run(['wait', '--pulse', '--timeout', '0.02', '--scratchpad', scratch], { RAVENSEAT_HOST: 'claude' }, (all) => {
      if (wrote || !all.includes('Waiting for the owner')) return;
      wrote = true;
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n\nThe report.\n');
      fs.writeFileSync(path.join(path.dirname(report), 'run-finish-A-1.json'), '{}');
    });
    expect(r.out).toContain('RECEIVE A: track-result.md DONE');
    expect(r.out).not.toContain('TIMEOUT');
    expect(r.out).not.toContain('Wakeup');
    expect(r.code).toBe(0);
    expect(r.sec).toBeLessThan(40);
    expect(p.rows()).toEqual([]);
  }, 90_000);
});
