// WINHIDE-1: no console windows from queue runs. A detached start has no console, so every child below it that is
// started without windowsHide opens a window of its own (owner 17.12: the screen filled with empty consoles during
// receive gates, merges and test runs). The three hot detached starts pass the preload on (hiddenStart), and the entry
// scripts install the hide default. Pure: no process starts here (the shared git wrappers are checked with stubbed
// process calls in hideWindows.test.ts, which runs in an isolated fork).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

const req = createRequire(import.meta.url);
const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const HW = req(path.join(ORCH, 'lib', 'hideWindows.cjs'));

describe('WINHIDE-1: the hot detached starts pass the preload on', () => {
  it('hiddenStart gives a recording start windowsHide and the preload, and leaves the caller object alone', () => {
    const calls: unknown[][] = [];
    const stubStart = (...args: unknown[]) => calls.push(args);
    const opts = { cwd: '.', detached: true, env: { A: '1', NODE_OPTIONS: '--max-old-space-size=4096' }, windowsHide: false };
    stubStart('node', ['x.mjs'], HW.hiddenStart(opts, 'win32'));
    const got = calls[0][2] as { windowsHide: boolean; detached: boolean; env: Record<string, string> };
    expect(got.windowsHide).toBe(true);
    expect(got.detached).toBe(true);
    expect(got.env.A).toBe('1');
    expect(got.env.NODE_OPTIONS).toContain('--max-old-space-size=4096');
    expect(got.env.NODE_OPTIONS).toContain(`--require "${HW.PRELOAD}"`);
    expect(opts.env).toEqual({ A: '1', NODE_OPTIONS: '--max-old-space-size=4096' });
    expect(opts.windowsHide).toBe(false);
  });

  it('hiddenStart takes process.env when no env is given, and adds no preload off Windows', () => {
    expect(HW.hiddenStart({}, 'win32').env.NODE_OPTIONS).toContain(HW.PRELOAD);
    expect(HW.hiddenStart({ env: { A: '1' } }, 'linux')).toEqual({ env: { A: '1' }, windowsHide: true });
  });

  it('every detached start in gates.mjs and pulse/act.mjs goes through hiddenStart, and their envs are hidden', () => {
    const files = { gates: path.join(ORCH, 'gates.mjs'), act: path.join(ORCH, 'cli', 'pulse', 'act.mjs') };
    let starts = 0;
    for (const [name, file] of Object.entries(files)) {
      const text = fs.readFileSync(file, 'utf8');
      let at = text.indexOf('detached: true');
      while (at >= 0) {
        const call = [...text.slice(0, at).matchAll(/spawn\(/g)].pop()?.index ?? -1;
        // Only a real start call right before the option (a comment mentioning detached is not a start).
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

  it("merge-track.mjs's git() and gitOk() wrappers pass windowsHide: true", () => {
    const text = fs.readFileSync(path.join(ORCH, 'merge-track.mjs'), 'utf8');
    for (const name of ['git', 'gitOk']) {
      const line = text.split('\n').find((l) => l.startsWith(`const ${name} = (...a) =>`));
      expect(line, name).toBeDefined();
      expect(line, name).toContain('windowsHide: true');
    }
  });

  // KS-S56 (RV97, RV83 reviewer-gap): the wrappers run with stubbed process calls, so the options they really pass are
  // checked, not only the source text. merge-track.mjs is an entry script (importing it runs a merge), so each wrapper's
  // own line runs in a vm context whose execFileSync and spawnSync record the call; no process starts.
  it("merge-track.mjs's git() and gitOk() pass windowsHide: true and the quotepath switch to the process call (stubbed)", () => {
    const text = fs.readFileSync(path.join(ORCH, 'merge-track.mjs'), 'utf8');
    for (const name of ['git', 'gitOk']) {
      const line = text.split('\n').find((l) => l.startsWith(`const ${name} = (...a) =>`)) as string;
      const calls: unknown[][] = [];
      const record = (...args: unknown[]) => {
        calls.push(args);
        return 'ok';
      };
      const fn = vm.runInNewContext(`${line}\n${name}`, { execFileSync: record, spawnSync: record, QUOTE_OFF: ['-c', 'core.quotepath=off'] });
      expect(fn('status', '--short'), name).toBe('ok');
      expect(calls, name).toHaveLength(1);
      const [cmd, args, opts] = calls[0] as [string, string[], { windowsHide?: boolean }];
      expect(cmd, name).toBe('git');
      expect(args, name).toEqual(['-c', 'core.quotepath=off', 'status', '--short']);
      expect(opts.windowsHide, name).toBe(true);
    }
  });

  it('the entry scripts install the hide default', () => {
    for (const f of ['ravenseat.mjs', 'queue.mjs', 'gates.mjs', 'merge-track.mjs']) {
      expect(fs.readFileSync(path.join(ORCH, f), 'utf8'), f).toMatch(/installHideDefault\(\)/);
    }
  });
});
