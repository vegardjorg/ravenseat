// =============================================================
// clientPresence.test.ts: a client installed after the session started is not reported missing (SHELL-READ-FP-1, FR-168).
// Real folders in a temp dir; the environment, the platform and the saved PATH reader are passed in, no process starts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as CP from '../../../../plugin/scripts/orchestrator/lib/clientPresence';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'client-presence-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const dirWith = (rel: string, file?: string) => {
  const d = path.join(root, rel);
  fs.mkdirSync(d, { recursive: true });
  if (file) fs.writeFileSync(path.join(d, file), '');
  return d;
};
const empty = dirWith('empty');
const saved = dirWith('saved', 'agy');
const local = path.join(root, 'local');
const known = dirWith(path.join('local', 'agy', 'bin'), 'agy');
const NOWHERE = path.join(root, 'nowhere');
const at = (o: { PATH?: string; LOCALAPPDATA?: string }, savedPath: () => string | null) => ({
  env: { PATH: empty, LOCALAPPDATA: NOWHERE, ...o } as NodeJS.ProcessEnv,
  platform: 'win32',
  savedPath,
});

describe('a client program that is not on this PATH', () => {
  it('only on the saved user PATH: installed, restart to load PATH', () => {
    const o = at({}, () => [empty, saved].join(path.delimiter));
    expect(CP.presence('antigravity', o)).toEqual({ bin: 'agy', where: 'saved', dir: saved });
    const row = CP.doctorRow('antigravity', o);
    expect(row.status).toBe('INFO');
    expect(row.message).toContain('installed, restart to load PATH');
    expect(row.message).toContain(saved);
  });

  it('only in the known install folder: installed, also when the saved PATH cannot be read', () => {
    const o = at({ LOCALAPPDATA: local }, () => null);
    expect(CP.presence('antigravity', o)).toEqual({ bin: 'agy', where: 'folder', dir: known });
    expect(CP.doctorRow('antigravity', o).message).toContain('installed, restart to load PATH');
  });

  it('nowhere, and a saved PATH that cannot be read: not found, as before', () => {
    for (const savedPath of [() => null, () => empty]) {
      const row = CP.doctorRow('antigravity', at({}, savedPath));
      expect(row.message).toMatch(/^agy \(client antigravity\) is not found on PATH/);
      expect(row.message).not.toContain('installed');
    }
  });

  it('on PATH: OK, and the saved PATH is not read', () => {
    const o = at({ PATH: saved }, () => {
      throw new Error('must not be read');
    });
    expect(CP.doctorRow('antigravity', o)).toMatchObject({ status: 'OK', message: 'agy is on PATH (client antigravity)' });
  });
});

describe('the saved user PATH', () => {
  const REG = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %LocalAppData%\\agy\\bin;C:\\Program Files\\x;%NOPE%\\y\r\n\r\n';

  it('is read from reg query with its variables filled in', () => {
    const calls: unknown[] = [];
    const exec = ((...a: unknown[]) => (calls.push(a.slice(0, 2)), REG)) as never;
    expect(CP.savedUserPath({ LOCALAPPDATA: 'C:\\L' } as NodeJS.ProcessEnv, 'win32', exec)).toBe('C:\\L\\agy\\bin;C:\\Program Files\\x;%NOPE%\\y');
    expect(calls).toEqual([['reg.exe', ['query', 'HKCU\\Environment', '/v', 'Path']]]);
  });

  it('is read from a plain REG_SZ value too, and a Path line with no value is null', () => {
    const reg = (line: string) => `\r\nHKEY_CURRENT_USER\\Environment\r\n${line}\r\n\r\n`;
    expect(CP.parseSavedPath(reg('    Path    REG_SZ    C:\\a b;C:\\c'), {})).toBe('C:\\a b;C:\\c');
    for (const type of ['REG_SZ', 'REG_EXPAND_SZ']) expect(CP.parseSavedPath(reg(`    Path    ${type}    `), {})).toBeNull();
  });

  it('is null when reg fails, prints no Path, or it is not Windows', () => {
    const fails = (() => {
      throw new Error('exit 1');
    }) as never;
    expect(CP.savedUserPath({}, 'win32', fails)).toBeNull();
    expect(CP.savedUserPath({}, 'win32', (() => 'nothing here') as never)).toBeNull();
    expect(CP.savedUserPath({}, 'linux', fails)).toBeNull();
  });
});

describe('the state the board shows (presenceStates)', () => {
  const states = (o: { PATH?: string }, readSaved: () => Promise<string | null>) =>
    CP.presenceStates({ env: { PATH: empty, LOCALAPPDATA: NOWHERE, APPDATA: NOWHERE, ...o } as NodeJS.ProcessEnv, platform: 'win32', readSaved });

  it('installed on this PATH, restart when only on the saved one, missing when nowhere', async () => {
    expect((await states({ PATH: saved }, async () => null)).antigravity).toEqual({ state: 'installed', dir: null });
    const s = await states({}, async () => saved);
    expect(s.antigravity).toEqual({ state: 'restart', dir: saved });
    expect(s.codex).toEqual({ state: 'missing', dir: null });
  });

  it('a saved PATH that cannot be read: what is found still counts, the rest is unknown', async () => {
    const s = await states({ PATH: saved }, () => Promise.reject(new Error('timed out')));
    expect([s.antigravity.state, s.codex.state]).toEqual(['installed', 'unknown']);
  });

  it('readSavedPath: exit code 1 is no saved PATH, any other failure rejects, and not Windows starts nothing', async () => {
    const reg = (e: unknown, text = '') => ((...a: any[]) => a[3](e, text)) as never;
    expect(await CP.readSavedPath({}, 'win32', reg(null, '\r\n    Path    REG_SZ    C:\\a\r\n'))).toBe('C:\\a');
    expect(await CP.readSavedPath({}, 'win32', reg({ code: 1 }))).toBeNull();
    await expect(CP.readSavedPath({}, 'win32', reg({ code: null, killed: true }))).rejects.toMatchObject({ killed: true });
    expect(await CP.readSavedPath({}, 'linux', reg(new Error('must not run')))).toBeNull();
  });
});

describe('what the board says about a client (factsOf, clientRows)', () => {
  it('the status line follows the adapter: gone once it is not read-only and every verified flag is true', () => {
    const ready = { readOnlyOnly: false, readiness: { nativeExecutionVerified: true }, capabilities: { resume: true, usage: true } };
    expect(CP.factsOf(ready)).toEqual({ status: null, limits: [] });
    expect(CP.factsOf({ ...ready, readOnlyOnly: true }).status).toBe('Read-only');
    expect(CP.factsOf({ ...ready, readiness: { nativeExecutionVerified: false } }).status).toBe('Not tested in a real session');
    expect(CP.factsOf({}).limits).toHaveLength(2);
  });

  it('hooks: not set up without the files, set up with them, unknown when the file is broken', () => {
    const home = dirWith('home');
    const rows = () => CP.clientRows({ tasks: [], config: {}, projectRoot: empty, cli: 'ravenseat', configFile: 'c.json', env: {} as NodeJS.ProcessEnv, home });
    const hooks = () => rows().map((r) => r.hooks);
    expect(hooks()).toEqual([false, false]);
    expect(rows().map((r) => r.setupLeft)).toEqual([false, false]);
    const file = path.join(dirWith(path.join('home', '.codex')), 'hooks.json');
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node "C:\\p\\clients\\codex\\bridge.cjs"' }] }] } }));
    expect(hooks()[0]).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node other.cjs' }] }] } }));
    expect(hooks()[0]).toBe(false);
    fs.writeFileSync(file, '{ broken');
    expect(hooks()[0]).toBeNull();
    expect(rows()[0].setupLeft).toBe(true); // it may be there, so the undo is shown
  });

  it('a Codex hook line from before the call operator guards nothing on Windows: not set up, and still there to undo', () => {
    const home = dirWith('home-old');
    const file = path.join(dirWith(path.join('home-old', '.codex')), 'hooks.json');
    const own = '"C:\\n\\node.exe" "C:\\p\\clients\\codex\\bridge.cjs" --policy "C:\\p\\clients\\codex\\policyCodex.js"';
    const row = (platform: string, ...commands: string[]) => {
      fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: commands.map((command) => ({ type: 'command', command })) }] } }));
      const [r] = CP.clientRows({ tasks: [], config: {}, projectRoot: empty, cli: 'ravenseat', configFile: 'c.json', env: {} as NodeJS.ProcessEnv, home, platform });
      return [r.hooks, r.setupLeft];
    };
    expect(row('win32', own)).toEqual([false, true]);
    expect(row('win32', `& ${own}`, own)).toEqual([false, true]); // half replaced: that event has no guard
    expect(row('win32', `& ${own}`)).toEqual([true, true]);
    expect(row('linux', own)).toEqual([true, true]);
  });
});

describe('the clients doctor asks about', () => {
  it('those an unfinished task names or that launch by themselves, never the default client', () => {
    const tasks = [{ id: 'A', status: 'waiting', client: 'codex' }, { id: 'B', status: 'done', client: 'antigravity' }, { id: 'C', status: 'waiting' }];
    expect(CP.clientsInUse(tasks, {})).toEqual(['codex']);
    expect(CP.clientsInUse([], { clients: { antigravity: { autoLaunch: true } } })).toEqual(['antigravity']);
    expect(CP.clientsInUse([], {})).toEqual([]);
  });
});
