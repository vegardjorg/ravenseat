// =============================================================
// pluginPumpCli.test.ts: smoke test of the plugin event reader through real queue commands (lib/pluginPump.js, queue.mjs,
// PLUGIN-EVENTS-1).
//
// Locks: (1) a plugin that hangs never delays a queue command: the command ends while the plugin still runs; (2) without a
// watching plugin no command starts a reader; (3) two readers started at once: one stays; (4) a hung plugin is ended with the
// program it started. The rules themselves are unit tested in lib/__tests__/pluginPump.test.ts.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const ORCH = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QL = require(path.join(ORCH, 'lib', 'queueLock.js'));
const PP = require(path.join(ORCH, 'lib', 'pluginPump.js'));
const { alive, killTree } = require(path.join(ORCH, 'lib', 'treeRun.js'));

/** The child's env: the parent's without GIT_*, HOME, QUEUE_* and RAVENSEAT_* (hermeticEnv.test.ts), plus `extra`. */
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { ...env, ...extra };
};
const until = async (what: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return what();
};

describe('the plugin event reader and queue commands', () => {
  let root = '';
  const started: number[] = [];
  const setUp = (events: string[]) => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pump-cli-')));
    const dir = path.join(root, '.ravenseat', 'hooks', 'hangs');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(root, 'q'));
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ dataFolder: 'q' }));
    fs.writeFileSync(path.join(root, 'q', 'queue.json'), JSON.stringify({ version: 1, tasks: [] }));
    fs.writeFileSync(
      path.join(dir, 'ravenseat-plugin.json'),
      JSON.stringify({ format: 1, name: 'hangs', version: '1.0.0', title: 'Hangs', description: 'Hangs on every batch.', run: ['node', 'index.mjs'], events, timeoutSec: 60 }),
    );
    fs.writeFileSync(path.join(dir, 'index.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('q/pid', String(process.pid));\nsetInterval(() => {}, 1000);\n");
  };
  const queue = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: 50_000, windowsHide: true, env: childEnv({ QUEUE_ROOT: root, QUEUE_GIT: root }) });

  afterEach(async () => {
    // Only the processes this test started, by the pid each one wrote.
    for (const pid of started.splice(0)) killTree(pid);
    await until(() => !PP.readerRuns(path.join(root, 'q')), 5_000);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it('acceptance 3: a plugin that hangs never delays a queue command', async () => {
    setUp(['*']);
    const folder = path.join(root, 'q');
    const on = queue('plugins', 'enable', 'hangs');
    expect(on.stderr).toBe('');
    expect(on.status).toBe(0);
    expect(await until(() => PP.readerRuns(folder))).toBe(true);
    const reader = QL.holderToken(QL.readState(path.join(folder, PP.LOCK_NAME))).owner.pid;
    started.push(reader);
    fs.appendFileSync(path.join(folder, 'times.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), event: 'gate' })}\n`);
    const pidFile = path.join(folder, 'pid');
    expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '')).toBe(true);
    const plugin = Number(fs.readFileSync(pidFile, 'utf8'));
    started.push(plugin);

    const r = queue('plugins');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('hangs');
    // The command is done, and the plugin still hangs, in the one reader.
    expect(alive(plugin)).toBe(true);
    expect(QL.holderToken(QL.readState(path.join(folder, PP.LOCK_NAME))).owner.pid).toBe(reader);
  }, 120_000);

  it('acceptance 4: with only a direct event no command starts a reader', () => {
    setUp(['after.merge']);
    expect(queue('plugins', 'enable', 'hangs').status).toBe(0);
    expect(queue('plugins').status).toBe(0);
    expect(fs.existsSync(path.join(root, 'q', PP.LOCK_NAME))).toBe(false);
    expect(fs.existsSync(path.join(root, 'q', PP.STATE_DIR))).toBe(false);
  }, 120_000);

  it('two starts at once give one reader, and it ends when the plugin is turned off', async () => {
    setUp(['*']);
    const folder = path.join(root, 'q');
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ hooks: { '*': [{ plugin: 'hangs', cmd: ['node', '.ravenseat/hooks/hangs/index.mjs'] }] } }));
    const args = [path.join(ORCH, 'lib', 'pluginPump.js'), 'run', JSON.stringify({ root, folder, log: path.join(folder, 'times.jsonl'), configFile })];
    const readers = [1, 2].map(() => spawn(process.execPath, args, { cwd: root, env: childEnv({}), stdio: 'ignore', windowsHide: true }));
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
    fs.writeFileSync(path.join(root, 'child.mjs'), 'setInterval(() => {}, 1000);\n');
    fs.writeFileSync(
      path.join(root, 'hang.mjs'),
      "import { spawn } from 'node:child_process';\nimport fs from 'node:fs';\nconst c = spawn(process.execPath, ['child.mjs'], { stdio: 'inherit', windowsHide: true });\nfs.writeFileSync('pid', process.pid + ' ' + c.pid);\nsetInterval(() => {}, 1000);\n",
    );
    const r = await PP.runProgram({ argv: [process.execPath, 'hang.mjs'], input: '{}', cwd: root, env: childEnv({}), timeoutMs: 5_000 });
    expect(r).toMatchObject({ timedOut: true, refused: null });
    const pids = fs.readFileSync(path.join(root, 'pid'), 'utf8').split(' ').map(Number);
    expect(pids).toHaveLength(2);
    expect(await until(() => pids.every((pid) => !alive(pid)), 10_000)).toBe(true);
  }, 60_000);
});
