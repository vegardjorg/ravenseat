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
  it('only on the saved user PATH: installed, and a restart is only for typing its name', () => {
    const o = at({}, () => [empty, saved].join(path.delimiter));
    expect(CP.presence('antigravity', o)).toEqual({ bin: 'agy', where: 'saved', dir: saved });
    const row = CP.doctorRow('antigravity', o);
    expect(row.status).toBe('INFO');
    expect(row.message).toContain(`installed, and Ravenseat starts it from ${saved}`);
    expect(row.message).not.toContain('restart');
    expect(row.fix).toMatch(/^only needed to type agy in a terminal: restart /);
  });

  it('only in the known install folder: installed, also when the saved PATH cannot be read', () => {
    const o = at({ LOCALAPPDATA: local }, () => null);
    expect(CP.presence('antigravity', o)).toEqual({ bin: 'agy', where: 'folder', dir: known });
    expect(CP.doctorRow('antigravity', o).message).toContain(`installed, and Ravenseat starts it from ${known}`);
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
    expect(['claude', 'codex', 'antigravity', 'opencode', 'grok'].filter(CP.looksFor)).toEqual(Object.keys(s));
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
    const hooks = () => CP.clientRows({ tasks: [], config: {}, projectRoot: empty, cli: 'ravenseat', configFile: 'c.json', env: {} as NodeJS.ProcessEnv, home }).map((r) => r.hooks);
    expect(hooks()).toEqual([false, false, false, false]);
    const file = path.join(dirWith(path.join('home', '.codex')), 'hooks.json');
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node "C:\\p\\clients\\codex\\bridge.cjs"' }] }] } }));
    expect(hooks()[0]).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node other.cjs' }] }] } }));
    expect(hooks()[0]).toBe(false);
    fs.writeFileSync(file, '{ broken');
    expect(hooks()[0]).toBeNull();
  });

  it('a Codex hook line from before the call operator guards nothing on Windows: not set up', () => {
    const home = dirWith('home-old');
    const file = path.join(dirWith(path.join('home-old', '.codex')), 'hooks.json');
    const own = '"C:\\n\\node.exe" "C:\\p\\clients\\codex\\bridge.cjs" --policy "C:\\p\\clients\\codex\\policyCodex.js"';
    const row = (platform: string, ...commands: string[]) => {
      fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: commands.map((command) => ({ type: 'command', command })) }] } }));
      const [r] = CP.clientRows({ tasks: [], config: {}, projectRoot: empty, cli: 'ravenseat', configFile: 'c.json', env: {} as NodeJS.ProcessEnv, home, platform });
      return r.hooks;
    };
    expect(row('win32', own)).toBe(false);
    expect(row('win32', `& ${own}`, own)).toBe(false); // half replaced: that event has no guard
    expect(row('win32', `& ${own}`)).toBe(true);
    expect(row('linux', own)).toBe(true);
  });
});

describe('the next step init prints (initNext)', () => {
  const CODEX = 'start Codex with ravenseat open-codex';
  const AGY = 'start agy in the project';
  const QUEUE = 'then /ravenseat:queue (or ravenseat fill) to start it.';
  let n = 0;
  const next = (files: Record<string, string>, lite = true) => {
    const base = dirWith(`next-${(n += 1)}`);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
      fs.writeFileSync(path.join(base, rel), text);
    }
    return CP.initNext({ cli: 'ravenseat', lite, env: {} as NodeJS.ProcessEnv, home: path.join(base, 'home'), projectRoot: path.join(base, 'p') });
  };
  const codex = { 'home/.codex/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node /p/clients/codex/bridge.cjs' }] }] } }) };
  const agy = { 'p/.agents/plugins/ravenseat/hooks.json': '{}' };

  it('names the client that is set up, or both, and nothing of Claude Code', () => {
    expect(next(codex)).toContain(`then ${CODEX} and ask it to take over the queue.`);
    expect(next(agy)).toContain(`then ${AGY} and ask it to take over the queue.`);
    expect(next({ ...codex, ...agy })).toContain(`then ${CODEX}, or ${AGY}, and ask it to take over the queue.`);
    for (const files of [codex, agy, { ...codex, ...agy }]) expect(next(files)).not.toContain('/ravenseat:');
  });

  it('no client set up, or a Codex hook file that cannot be read: the line as before', () => {
    expect(next({})).toBe(`Next: ravenseat add "<what you want done>", ${QUEUE}`);
    expect(next({ 'home/.codex/hooks.json': '{ broken' })).toContain(QUEUE);
  });

  it.each([
    ['p/CLAUDE.md', '@CLAUDE.queue.md\n'],
    ['p/CLAUDE.local.md', '@CLAUDE.queue.md\n'],
    ['p/.claude/settings.local.json', '{"permissions":{"allow":["Bash(ravenseat show:*)"]}}'],
    ['p/.claude/settings.json', '{"hooks":"node scripts/orchestrator/hook-push-guard.mjs"}'],
  ])('Claude Code set up in %s keeps its line, with the other client as the second way', (file, text) => {
    expect(next({ [file]: text })).toBe(`Next: ravenseat add "<what you want done>", ${QUEUE}`);
    expect(next({ ...codex, [file]: text })).toBe(`Next: ravenseat add "<what you want done>", ${QUEUE} Or ${CODEX} and ask it to take over the queue.`);
  });

  it('a CLAUDE.md without the import is no setup, and full mode has the line only for another client', () => {
    expect(next({ ...codex, 'p/CLAUDE.md': '# Mine\n', 'p/.claude/settings.json': '{}' })).not.toContain('/ravenseat:');
    expect(next({}, false)).toBeNull();
    expect(next(codex, false)).toBe(`Next: ${CODEX} and ask it to take over the queue.`);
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

describe('CLIENT-SIGNIN-1: is each client in use signed in (signInRows)', () => {
  const task = (id: string, client: string, more: object = {}) => ({ id, status: 'waiting', client, ...more });
  const ALL = [task('A', 'claude'), task('B', 'codex'), task('C', 'antigravity')];
  const LOGIN: [string, string, string][] = [
    ['claude', 'Claude Code', 'claude auth login'],
    ['codex', 'Codex', 'codex login'],
    ['antigravity', 'Antigravity', 'agy login'],
  ];
  /** `says`: the answer per client; one that is not named is signed in. No program is started. */
  const rows = async (tasks: object[], says: Record<string, unknown> = {}, o: object = {}, config: object = {}) => {
    const asked: string[] = [];
    const signedIn = async (id: string) => {
      asked.push(id);
      const answer = id in says ? says[id] : true;
      if (answer instanceof Error) throw answer;
      return answer as boolean | null;
    };
    const list = await CP.signInRows(tasks, config, { host: 'claude', find: (bin: string) => ({ command: bin, pre: [] }), signedIn, ...o });
    return { list, asked };
  };

  it.each(LOGIN)('%s: signed in, not signed in with its own command, or cannot tell', async (id, name, command) => {
    const rowOf = async (answer: unknown) => {
      const { list } = await rows(ALL, { [id]: answer });
      expect(list).toHaveLength(3);
      return list[LOGIN.findIndex(([x]) => x === id)];
    };
    expect(await rowOf(true)).toEqual({ status: 'OK', name: 'sign-in', message: `${name} is signed in`, fix: null });
    const no = await rowOf(false);
    expect(no).toMatchObject({ status: 'WARN', message: expect.stringContaining(`${name} is not signed in`) });
    expect(no.fix).toMatch(new RegExp(`: ${command}$`));
    for (const unclear of [null, new Error('spawn failed')]) {
      expect(await rowOf(unclear)).toMatchObject({ status: 'INFO', message: expect.stringContaining(`cannot tell if ${name} is signed in`) });
    }
  });

  it('a client that is not installed is not asked: cannot tell', async () => {
    const { list, asked } = await rows([task('B', 'codex')], {}, { find: (bin: string) => (bin === 'claude' ? { command: bin, pre: [] } : null) });
    expect(asked).toEqual(['claude']);
    expect(list[1]).toMatchObject({ status: 'INFO', message: 'cannot tell if Codex is signed in: its program was not found' });
  });

  it('asks the client that leads and those in use, and an optional one that no task uses is never WARN', async () => {
    expect((await rows([])).asked).toEqual(['claude']);
    expect((await rows([], {}, { host: 'codex' })).asked).toEqual(['codex']);
    expect((await rows([task('B', 'codex', { status: 'done' })])).asked).toEqual(['claude']);
    for (const config of [{ clientRoutes: { review: 'codex' } }, { clients: { codex: { autoLaunch: true } } }]) {
      const { list, asked } = await rows([], { codex: false }, {}, config);
      expect(asked).toEqual(['claude', 'codex']);
      expect(list[1]).toMatchObject({ status: 'INFO', message: expect.stringContaining('Codex is not signed in') });
    }
  });
});
