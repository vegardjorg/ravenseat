// =============================================================
// statusCli.test.ts: TOKEN-6 smoke test of `ravenseat status` (queue.mjs -> cli/status.mjs) against a temp project with a
// held gate slot, a queued waiter, a finished receive run and a running task. The shaping rules are unit tested in
// lib/__tests__/statusView.test.ts; this only checks that the command reads the queue's own folders and prints them.
// Also PLUGIN-EVENTS-1: the plugin event reader with real processes. A hung plugin never delays a command, no reader without
// a watching plugin, two starts give one reader, a hung plugin is ended with its child. Rules: lib/__tests__/pluginPump.test.ts.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = path.join(path.dirname(QUEUE), 'lib');
const PP = require(path.join(LIB, 'pluginPump.js'));
const QL = require(path.join(LIB, 'queueLock.js'));
const { alive, killTree } = require(path.join(LIB, 'treeRun.js'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-cli-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const data = path.join(root, 'q');
const gq = path.join(root, 'gq');
const started = new Date(Date.now() - 65_000).toISOString();
fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
seedQueue(data, { projects: {}, tasks: [{ id: 'CTX-1', title: 'context', domain: 'queue', mission: 'a running track', status: 'running', class: 'K', started }] });
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.json'), JSON.stringify({ id: 'receive-abc', command: 'receive', args: ['CTX-1'], startedAt: started }));
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.done.json'), JSON.stringify({ exit: 0 }));
fs.mkdirSync(path.join(gq, 'slot-0'), { recursive: true });
// The test process's own pid: alive while the command runs, so the slot is not stale.
fs.writeFileSync(path.join(gq, 'slot-0', 'holder.json'), JSON.stringify({ pid: process.pid, started, project: 'demo', kind: 'quick', track: 'CTX-1' }));
fs.writeFileSync(path.join(gq, 'slot-0', 'progress.json'), JSON.stringify({ command: 'npx vitest run a.test.ts b.test.ts', commandAt: started }));
fs.mkdirSync(path.join(gq, 'waiting'), { recursive: true });
fs.writeFileSync(path.join(gq, 'waiting', `${process.pid}-1.json`), JSON.stringify({ pid: process.pid, arrived: started, project: 'demo', kind: 'full', track: 'FF-1', class: 'track' }));

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k)) delete e[k];
  return { ...e, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl'), QUEUE_GATE_QUEUE_DIR: gq };
};
const run = (args: string[]) => spawnSync(process.execPath, [QUEUE, 'status', ...args], { env: env(), encoding: 'utf8', timeout: 60_000 });

describe('ravenseat status (queue.mjs against a temp project)', () => {
  it('prints the gates, the runs and the agents from the queue folders', () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/GATES 1 running, 1 waiting/);
    expect(r.stdout).toMatch(/CTX-1\s+quick\s+2 files {2}01:0\d {2}slot 1 {2}planned quick, running targeted/);
    expect(r.stdout).toMatch(/FF-1\s+QUEUED .*position 1 {2}planned full/);
    expect(r.stdout).toMatch(/receive-abc {2}receive CTX-1 {2}finished exit 0, output unread .*Next: .* receive --wait receive-abc/);
    expect(r.stdout).toMatch(/AGENTS 1 active/);
    expect(r.stdout).toMatch(/CTX-1 {2}running {2}K .*runs quick gates in slot 1/);
  });

  it('--gates --json gives only the gate part as one object', () => {
    const r = run(['--gates', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(Object.keys(o).sort()).toEqual(['at', 'gates']);
    expect(o.gates.rows[0]).toMatchObject({ track: 'CTX-1', files: 2, actual: 'targeted' });
  });
});

// ---- PLUGIN-EVENTS-1: the plugin event reader next to real queue commands ---------------------------------------------
describe('the plugin event reader (lib/pluginPump.js) and queue commands', () => {
  let home = '';
  const started: number[] = [];
  const childEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k) || k.toUpperCase() === 'HOME') delete e[k];
    return { ...e, ...extra };
  };
  const until = async (what: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return what();
  };
  const holder = () => QL.holderToken(QL.readState(path.join(home, 'q', PP.LOCK_NAME)))?.owner.pid;
  /** A project with one plugin, `hangs`, that writes its pid and never ends. */
  const setUp = (events: string[]) => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'status-pump-')));
    const dir = path.join(home, '.ravenseat', 'hooks', 'hangs');
    fs.mkdirSync(dir, { recursive: true });
    seedQueue(path.join(home, 'q'), { projects: {}, tasks: [] });
    fs.writeFileSync(path.join(home, 'queue.config.json'), JSON.stringify({ dataFolder: 'q' }));
    fs.writeFileSync(
      path.join(dir, 'ravenseat-plugin.json'),
      JSON.stringify({ format: 1, name: 'hangs', version: '1.0.0', title: 'Hangs on every batch', run: ['node', 'index.mjs'], events, timeoutSec: 60 }),
    );
    fs.writeFileSync(path.join(dir, 'index.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('q/pid', String(process.pid));\nsetInterval(() => {}, 1000);\n");
  };
  const queue = (...args: string[]) =>
    spawnSync(process.execPath, [QUEUE, ...args], { cwd: home, encoding: 'utf8', timeout: 60_000, windowsHide: true, env: childEnv({ QUEUE_ROOT: home, QUEUE_GIT: home }) });

  afterEach(async () => {
    // Only the processes this test started, by the pid each one wrote.
    for (const pid of started.splice(0)) killTree(pid);
    await until(() => !PP.readerRuns(path.join(home, 'q')), 5_000);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it('a plugin that hangs never delays a queue command', async () => {
    setUp(['*']);
    const folder = path.join(home, 'q');
    const on = queue('plugins', 'enable', 'hangs');
    expect(on.stderr).toBe('');
    expect(on.status).toBe(0);
    expect(await until(() => PP.readerRuns(folder))).toBe(true);
    const reader = holder();
    started.push(reader);
    fs.appendFileSync(path.join(folder, 'times.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), event: 'gate' })}\n`);
    const pidFile = path.join(folder, 'pid');
    expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '')).toBe(true);
    const plugin = Number(fs.readFileSync(pidFile, 'utf8'));
    started.push(plugin);

    const r = queue('status');
    expect(r.status, r.stderr).toBe(0);
    // The command is done, and the plugin still hangs, in the one reader.
    expect(alive(plugin)).toBe(true);
    expect(holder()).toBe(reader);
  }, 120_000);

  it('with only a direct event no command starts a reader', () => {
    setUp(['after.merge']);
    expect(queue('plugins', 'enable', 'hangs').status).toBe(0);
    expect(queue('status').status).toBe(0);
    expect(fs.existsSync(path.join(home, 'q', PP.LOCK_NAME))).toBe(false);
    expect(fs.existsSync(path.join(home, 'q', PP.STATE_DIR))).toBe(false);
  }, 120_000);

  it('two starts at once give one reader, and it ends when the plugin is turned off', async () => {
    setUp(['*']);
    const folder = path.join(home, 'q');
    const configFile = path.join(home, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ hooks: { '*': [{ plugin: 'hangs', cmd: ['node', '.ravenseat/hooks/hangs/index.mjs'] }] } }));
    const args = [path.join(LIB, 'pluginPump.js'), 'run', JSON.stringify({ root: home, folder, log: path.join(folder, 'times.jsonl'), configFile })];
    const readers = [1, 2].map(() => spawn(process.execPath, args, { cwd: home, env: childEnv(), stdio: 'ignore', windowsHide: true }));
    try {
      await Promise.race(readers.map((r) => new Promise((done) => r.on('exit', done)))); // the one without the lock
      expect(readers.filter((r) => r.exitCode === null)).toHaveLength(1);
      expect(PP.readerRuns(folder)).toBe(true);
      fs.writeFileSync(configFile, '{}');
      expect(await until(() => readers.every((r) => r.exitCode !== null))).toBe(true);
      expect(PP.readerRuns(folder)).toBe(false);
    } finally {
      for (const r of readers) r.kill();
    }
  }, 60_000);

  it('a plugin that starts a program and hangs: both are ended at the time limit', async () => {
    setUp(['*']);
    fs.writeFileSync(path.join(home, 'child.mjs'), 'setInterval(() => {}, 1000);\n');
    fs.writeFileSync(
      path.join(home, 'hang.mjs'),
      "import { spawn } from 'node:child_process';\nimport fs from 'node:fs';\nconst c = spawn(process.execPath, ['child.mjs'], { stdio: 'inherit', windowsHide: true });\nfs.writeFileSync('pid', process.pid + ' ' + c.pid);\nsetInterval(() => {}, 1000);\n",
    );
    const r = await PP.runProgram({ argv: [process.execPath, 'hang.mjs'], input: '{}', cwd: home, env: childEnv(), timeoutMs: 5_000 });
    expect(r).toMatchObject({ timedOut: true, refused: null });
    const pids = fs.readFileSync(path.join(home, 'pid'), 'utf8').split(' ').map(Number);
    expect(pids).toHaveLength(2);
    expect(await until(() => pids.every((pid) => !alive(pid)), 10_000)).toBe(true);
  }, 60_000);
});
