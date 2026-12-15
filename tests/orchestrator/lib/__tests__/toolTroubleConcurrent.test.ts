// =============================================================
// toolTroubleConcurrent.test.ts: two writers of tool-trouble.json at the same time keep every row (A4, rest4 item 4).
//
// Why: the hook read the file, added its event and wrote it whole. Two agents whose tools failed at the same moment
// each wrote what they read plus their own event, and the last rename won: the other agent's row was gone, and the
// board missed a looping track. lib/toolTrouble.js update now does the read, add and write under the store lock.
// =============================================================
import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TT_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'toolTrouble.js');
const N = 15;
const STORE_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'store', 'index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TT = require(TT_PATH) as any;
const FAIL = { hook_event_name: 'PostToolUseFailure', agent_id: 'agentC', tool_name: 'Bash' };

/** A child that records N failures for its own agent as fast as it can. */
function writer(folder: string, agent: string) {
  const code = `
    const TT = require(${JSON.stringify(TT_PATH)});
    for (let i = 0; i < ${N}; i++)
      TT.update(${JSON.stringify(folder)}, { hook_event_name: 'PostToolUseFailure', agent_id: ${JSON.stringify(agent)}, tool_name: 'Bash' });
  `;
  return new Promise<number | null>((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve(c) : reject(new Error(`writer ${agent} exited ${c}: ${err.slice(-400)}`))));
  });
}

// Moved from queueToolTrouble.test.ts (TC-1b): the record keeps counts and tool names only, never the reason, the
// command or the error text (they may hold a secret), and ignores the main session and an interrupt.
describe('what toolTrouble.record keeps', () => {
  it('a refusal and a failure count per agent, never the reason, command or error text', () => {
    const t0 = Date.parse('2026-11-10T12:00:00.000Z');
    const denied = { hook_event_name: 'PermissionDenied', agent_id: 'ag1', agent_type: 'track', tool_name: 'Bash', tool_input: { command: 'rm -rf secret-folder' }, reason: 'Auto mode refused' };
    const failed = (agent: string | undefined, extra = {}) => ({ hook_event_name: 'PostToolUseFailure', agent_id: agent, agent_type: 'track', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1: password=hunter2', is_interrupt: false, ...extra });
    let s = TT.record({}, denied, t0);
    s = TT.record(s, failed('ag1'), t0 + 1000);
    s = TT.record(s, failed(undefined), t0 + 2000);
    s = TT.record(s, failed('ag1', { is_interrupt: true }), t0 + 3000);
    expect(Object.keys(s)).toEqual(['ag1']);
    expect(s.ag1.denied).toEqual([{ at: new Date(t0).toISOString(), tool: 'Bash' }]);
    expect(s.ag1.failed).toEqual([{ at: new Date(t0 + 1000).toISOString(), tool: 'Bash' }]);
    expect(JSON.stringify(s)).not.toMatch(/hunter2|secret-folder|refused/);
  });
});

describe('tool-trouble.json with two writers at once', () => {
  it('keeps every row of both agents', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tooltrouble-'));
    try {
      await Promise.all([writer(folder, 'agentA'), writer(folder, 'agentB')]);
      const state = JSON.parse(fs.readFileSync(path.join(folder, 'tool-trouble.json'), 'utf8'));
      expect(state.agentA?.failed?.length).toBe(N);
      expect(state.agentB?.failed?.length).toBe(N);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 60_000);
});

/** A child that takes the store lock, says "held" and keeps the lock for holdMs. */
function holder(folder: string, holdMs: number) {
  const code = `
    const st = require(${JSON.stringify(STORE_PATH)}).openStore({ folder: ${JSON.stringify(folder)} });
    st.withLock(() => {
      process.stdout.write('held');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${holdMs});
    });
  `;
  const p = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise<void>((resolve, reject) => {
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => {
      out += String(d);
      if (out.includes('held')) resolve();
    });
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('close', (c) => reject(new Error(`holder exited ${c} before it held the lock: ${err.slice(-400)}`)));
  });
  const done = new Promise<void>((resolve) => p.on('close', () => resolve()));
  return { ready, done, kill: () => p.kill() };
}

describe('toolTrouble.update and the store lock (fix round 1, finding 2)', () => {
  it('writes the row without the lock when another process holds it longer than lockWaitMs', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tooltrouble-held-'));
    const h = holder(folder, 5000);
    try {
      await h.ready;
      const started = Date.now();
      TT.update(folder, FAIL, { lockWaitMs: 100 });
      // The fallback ran after the short wait, not after the holder let go.
      // Wall time on purpose (the regression is waiting, not CPU): it catches an update that ignores lockWaitMs and
      // blocks until the holder lets go at 5 s. Calm about 130 ms; 4 s is far over 2x that and still under the hold.
      expect(Date.now() - started).toBeLessThan(4000);
      const state = JSON.parse(fs.readFileSync(path.join(folder, 'tool-trouble.json'), 'utf8'));
      expect(state.agentC?.failed?.length).toBe(1);
    } finally {
      h.kill();
      await h.done;
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 30_000);

  it('a throw inside the step under the lock propagates and the step does not run a second time', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tooltrouble-throw-'));
    let tmpWrites = 0;
    const real = fs.writeFileSync;
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: any, ...rest: any[]) => {
      if (String(file).includes('tool-trouble.json.') && String(file).endsWith('.tmp')) {
        tmpWrites++;
        throw Object.assign(new Error('disk says no'), { code: 'EIO' });
      }
      return (real as any)(file, ...rest);
    }) as any);
    try {
      expect(() => TT.update(folder, FAIL, { lockWaitMs: 100 })).toThrow(/disk says no/);
      expect(tmpWrites).toBe(1);
      expect(fs.existsSync(path.join(folder, 'tool-trouble.json'))).toBe(false);
    } finally {
      spy.mockRestore();
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
