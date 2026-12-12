// =============================================================
// hard2ProcessKeys.test.ts: HARD-2 (small process hardening).
//
// Locks: (1) taskkill runs with a time limit (lib/treeRun.js killTree, TASKKILL_TIMEOUT_MS), and a taskkill that times out
// or cannot start falls back to killing the process itself; the wait runner (lib/waitRunner.js) ends its tree through
// killTree, never a raw taskkill. (2) The wait-mode run key of receive and merge (lib/waitMode.js runKey) includes the tip
// of the track branch, so a repeated `receive <id>` after a new commit on the track does not attach to the old run;
// other commands keep the key they always had.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const TR = require(path.join(ORCH, 'lib', 'treeRun.js'));
const W = require(path.join(ORCH, 'lib', 'waitMode.js'));

describe('HARD-2: taskkill with a time limit', () => {
  it('killTree passes a bounded timeout to taskkill on Windows', () => {
    const calls: Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }> = [];
    TR.killTree(999_999_999, 'win32', (cmd: string, args: string[], opts: Record<string, unknown>) => {
      calls.push({ cmd, args, opts });
      return { status: 0 };
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('taskkill');
    expect(calls[0].args).toEqual(['/pid', '999999999', '/T', '/F']);
    expect(calls[0].opts.timeout).toBe(TR.TASKKILL_TIMEOUT_MS);
    expect(TR.TASKKILL_TIMEOUT_MS).toBeGreaterThan(0);
    expect(TR.TASKKILL_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('a taskkill that timed out falls back to killing the process itself', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: cleanEnv() });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const err = Object.assign(new Error('spawnSync taskkill ETIMEDOUT'), { code: 'ETIMEDOUT' });
    TR.killTree(child.pid, 'win32', () => ({ status: null, error: err }));
    await expect(Promise.race([exited.then(() => 'gone'), new Promise((r) => setTimeout(() => r('alive'), 10_000))])).resolves.toBe('gone');
  });

  it('the wait runner ends its tree through killTree, not a raw taskkill without a limit', () => {
    const src = fs.readFileSync(path.join(ORCH, 'lib', 'waitRunner.js'), 'utf8');
    expect(src).not.toMatch(/spawnSync\(\s*'taskkill'/);
    expect(src).toMatch(/killTree\(child\.pid, 'win32'\)/);
    const tree = fs.readFileSync(path.join(ORCH, 'lib', 'treeRun.js'), 'utf8');
    for (const m of tree.matchAll(/spawnSync\(\s*'taskkill'|run\('taskkill'[^\n]*/g)) expect(m[0]).toMatch(/run\('taskkill'.*timeout: TASKKILL_TIMEOUT_MS/);
  });
});

describe('HARD-2: the receive/merge run key includes the track branch tip', () => {
  const repo = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hard2-key-'));
    const g = (args: string[]) => {
      const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: cleanEnv() });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    g(['init', '-q', '-b', 'main']);
    g(['commit', '-q', '--allow-empty', '-m', 'base']);
    g(['branch', 'queue/A']);
    return { dir, g };
  };

  it('a new commit on queue/A gives receive A a new key while the main HEAD stays', () => {
    const { dir, g } = repo();
    const sha = g(['rev-parse', 'HEAD']);
    const before = W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha });
    expect(W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha })).toBe(before);
    const tree = g(['rev-parse', 'queue/A^{tree}']);
    const next = g(['commit-tree', tree, '-p', 'queue/A', '-m', 'track work']);
    g(['update-ref', 'refs/heads/queue/A', next]);
    expect(g(['rev-parse', 'HEAD'])).toBe(sha);
    const after = W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha });
    expect(after).not.toBe(before);
    expect(W.runKey({ command: 'merge', args: ['A'], cwd: dir, sha })).not.toBe(W.runKey({ command: 'merge', args: ['A'], cwd: dir, sha, trackTips: [sha] }));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('other commands keep the key they always had (command, arguments, folder, commit)', () => {
    const { dir, g } = repo();
    const sha = g(['rev-parse', 'HEAD']);
    const folder = process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir);
    const old = crypto.createHash('sha256').update(JSON.stringify(['gates', ['--quick'], folder, sha])).digest('hex').slice(0, 24);
    expect(W.runKey({ command: 'gates', args: ['--quick'], cwd: dir, sha })).toBe(old);
    // A track command given no tips (trackTips []) is the old key too; given tips, it differs.
    const oldReceive = crypto.createHash('sha256').update(JSON.stringify(['receive', ['A'], folder, sha])).digest('hex').slice(0, 24);
    expect(W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha, trackTips: [] })).toBe(oldReceive);
    expect(W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha })).not.toBe(oldReceive);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
