// WINHIDE-1: no console windows from queue runs. A detached start has no console, so every child below it that is
// started without windowsHide opens a window of its own (owner 17.12: the screen filled with empty consoles during
// receive gates, merges and test runs). The three hot detached starts pass the preload on (hiddenStart), and the shared
// git wrappers pass windowsHide themselves (a CJS `const { spawnSync } = require(...)` is a copy the default never
// reaches). Every spawn here is a stub: no process starts.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const req = createRequire(import.meta.url);
const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const HW = req(path.join(ORCH, 'lib', 'hideWindows.cjs'));

type Call = { name: string; args: unknown[] };

/**
 * Loads a fresh copy of a CJS module while the process calls are recording stubs, then puts the real ones (and the
 * module cache entry) back. The copy keeps the stubs it took at load time.
 */
function loadWithStubs(file: string, calls: Call[], result: (name: string) => unknown) {
  const cp = req('node:child_process');
  const names = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync'];
  const saved: Record<string, unknown> = {};
  for (const n of names) {
    saved[n] = cp[n];
    cp[n] = (...args: unknown[]) => {
      calls.push({ name: n, args });
      return result(n);
    };
  }
  const resolved = req.resolve(file);
  const old = req.cache[resolved];
  delete req.cache[resolved];
  try {
    return req(resolved);
  } finally {
    for (const n of names) cp[n] = saved[n];
    if (old) req.cache[resolved] = old;
    else delete req.cache[resolved];
  }
}

const optionsOf = (c: Call) => c.args.find((x) => typeof x === 'object' && x !== null && !Array.isArray(x)) as Record<string, unknown>;

describe('WINHIDE-1: the shared git wrappers hide their window (stubbed spawn)', () => {
  const spawnResult = (name: string) => (name === 'spawnSync' ? { status: 0, stdout: '', stderr: '' } : '');

  it('queueGit.makeGit passes windowsHide: true', () => {
    const calls: Call[] = [];
    const G = loadWithStubs(path.join(ORCH, 'lib', 'queueGit.js'), calls, spawnResult);
    G.makeGit('.')(['status']);
    expect(calls).toHaveLength(1);
    expect(optionsOf(calls[0]).windowsHide).toBe(true);
  });

  it('gitExecSurface.gitOut passes windowsHide: true', () => {
    const calls: Call[] = [];
    const S = loadWithStubs(path.join(ORCH, 'lib', 'gitExecSurface.js'), calls, spawnResult);
    S.gitOut('.', ['rev-parse', 'HEAD']);
    expect(calls).toHaveLength(1);
    expect(optionsOf(calls[0]).windowsHide).toBe(true);
  });

  it('gitIdentity.readIdentity passes windowsHide: true, with and without a cwd', () => {
    const calls: Call[] = [];
    const I = loadWithStubs(path.join(ORCH, 'lib', 'gitIdentity.js'), calls, spawnResult);
    I.readIdentity();
    I.readIdentity('.');
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(optionsOf(c).windowsHide).toBe(true);
    expect(optionsOf(calls[1]).cwd).toBe('.');
  });

  it("merge-track.mjs's git() and gitOk() wrappers pass windowsHide: true", () => {
    const text = fs.readFileSync(path.join(ORCH, 'merge-track.mjs'), 'utf8');
    for (const name of ['git', 'gitOk']) {
      const line = text.split('\n').find((l) => l.startsWith(`const ${name} = (...a) =>`));
      expect(line, name).toBeDefined();
      expect(line, name).toContain('windowsHide: true');
    }
  });
});

describe('WINHIDE-1: the hot detached starts pass the preload on', () => {
  it('hiddenStart gives a stubbed spawn windowsHide and the preload, and leaves the caller object alone', () => {
    const calls: Call[] = [];
    const spawn = (...args: unknown[]) => calls.push({ name: 'spawn', args });
    const opts = { cwd: '.', detached: true, env: { A: '1', NODE_OPTIONS: '--max-old-space-size=4096' }, windowsHide: false };
    spawn(process.execPath, ['x.mjs'], HW.hiddenStart(opts, 'win32'));
    const got = optionsOf(calls[0]);
    expect(got.windowsHide).toBe(true);
    expect(got.detached).toBe(true);
    expect((got.env as Record<string, string>).A).toBe('1');
    expect((got.env as Record<string, string>).NODE_OPTIONS).toContain('--max-old-space-size=4096');
    expect((got.env as Record<string, string>).NODE_OPTIONS).toContain(`--require "${HW.PRELOAD}"`);
    expect(opts.env).toEqual({ A: '1', NODE_OPTIONS: '--max-old-space-size=4096' });
    expect(opts.windowsHide).toBe(false);
  });

  it('hiddenStart takes process.env when no env is given, and adds no preload off Windows', () => {
    expect(HW.hiddenStart({}, 'win32').env.NODE_OPTIONS).toContain(HW.PRELOAD);
    expect(HW.hiddenStart({ env: { A: '1' } }, 'linux')).toEqual({ env: { A: '1' }, windowsHide: true });
  });

  it('every detached spawn in gates.mjs and pulse/act.mjs goes through hiddenStart, and their envs are hidden', () => {
    const files = { gates: path.join(ORCH, 'gates.mjs'), act: path.join(ORCH, 'cli', 'pulse', 'act.mjs') };
    let starts = 0;
    for (const [name, file] of Object.entries(files)) {
      const text = fs.readFileSync(file, 'utf8');
      let at = text.indexOf('detached: true');
      while (at >= 0) {
        const call = text.lastIndexOf('spawn(', at);
        // Only a real spawn call right before the option (a comment mentioning detached is not a start).
        if (call >= 0 && at - call < 400 && !text.slice(call, at).includes(';')) {
          starts++;
          expect(text.slice(call, at), `${name} @ ${at}`).toContain('hiddenStart(');
        }
        at = text.indexOf('detached: true', at + 1);
      }
    }
    expect(starts).toBe(3);
    const act = fs.readFileSync(files.act, 'utf8');
    expect(act).toMatch(/export const autoEnv = \(\) => HW\.hiddenWindowsEnv\(/);
    expect(act).toMatch(/const env = HW\.hiddenWindowsEnv\(\{ \.\.\.process\.env, QUEUE_STUCK_PIGGYBACK: 'off' \}\)/);
  });

  it('the entry scripts install the hide default', () => {
    for (const f of ['ravenseat.mjs', 'queue.mjs', 'gates.mjs', 'merge-track.mjs']) {
      expect(fs.readFileSync(path.join(ORCH, f), 'utf8'), f).toMatch(/installHideDefault\(\)/);
    }
  });
});
