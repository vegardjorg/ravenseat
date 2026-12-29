/* e2e-ok: runs worker.mjs, a stand-in client and git as real processes in a temporary folder; a client that lives on without its parent, process groups and reused pids are the operating system's own behaviour */
// =============================================================
// machinesWorker.test.ts:the script on another machine (MACH-WORKER-1), hooks-examples/machines/worker.mjs.
//
// Locks: (1) a client goes on when the session that started it is killed; (2) `read` from a saved position gives exactly
// the rest, also after a cut line; (3) `stop` ends the run's process group and nothing else, never a pid that belongs to
// another program now; (4) work that is not committed becomes one WIP commit after a run that failed, was stopped or
// crashed, and is only named after a clean one; (5) `check` gives no value of a file, a variable or a client; (6) a start
// that fails leaves nothing that blocks the next; (7) a second start and a clean of a live run are refused.
//
// Real processes and real git: what is tested is what the operating system does. The client is a script of this test. On Windows
// a stand-in for its SSH server runs each command as that does: with cmd.exe or PowerShell, in a job that ends all in it with the session.
// =============================================================
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { type Kept, alive, end, endKept, keep } from '../../__tests__/helpers/endKept';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { bringHome } from '../../../../plugin/docs/queue/hooks-examples/machines/home.mjs';
import { ALIAS, gitEnv, run as callThere, writeLink } from '../../../../plugin/docs/queue/hooks-examples/machines/ssh.mjs';
import { BASE_REF, VERBS,bornOf, endRun, familyOf, makeContext, programFor, psProcesses, start, windowsProcesses } from '../../../../plugin/docs/queue/hooks-examples/machines/worker.mjs';

const SOURCE = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'hooks-examples', 'machines', 'worker.mjs');
const WINDOWS = process.platform === 'win32';
const CEILING_MS = 60_000;
const TEST_MS = 120_000;

type Answer = Record<string, unknown> & { ok: boolean; code?: string; why?: string; state?: State; next?: number; data?: string; end?: boolean };
type State = { status: string; reason: string | null; exit_code: number | null; signal: string | null; tip: string | null; uncommitted: boolean | null; problem?: string };
type Procs = { supervisor: { pid: number }; client: { pid: number; born: string } };

const temps: string[] = [];
/** The processes this file started itself: ended through the child, which never reaches another program. */
const children: ChildProcess[] = [];
/** The other processes of the tests. */
const pids: Kept = new Map();
/** Windows says that a process has ended a moment before the pipe it held is gone. */
const gone = (p: { pid: number; born: string }) => !alive(p.pid) && (!WINDOWS || !fs.readdirSync('\\\\.\\pipe\\').includes(p.born));
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  endKept(pids);
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function until<T>(look: () => T, what: string): Promise<NonNullable<T>> {
  for (const stop = Date.now() + CEILING_MS; Date.now() < stop; await new Promise((r) => setTimeout(r, 25))) {
    const v = look();
    if (v) return v;
  }
  throw new Error(`waited too long for: ${what}`);
}

/**
 * The stand-in client. It does the steps it gets as arguments, in order: say=<text> writes an event, fill=<n> one with n letters
 * of two bytes, mission one with what came on stdin, wait=<name> waits for the file <name> beside the worktree, write=<file> leaves an uncommitted file, commit, git=<arguments>, child starts a process in its
 * group that ignores the soft signal, daemon one in a session of its own (its pid in daemon.pid), exit=<code>.
 */
const CLIENT = `
const fs = require('node:fs');
const cp = require('node:child_process');
const say = (o) => fs.writeSync(1, JSON.stringify(o) + '\\n');
(async () => {
  for (const step of process.argv.slice(2)) {
    const [what, value] = step.split('=');
    if (what === 'say') say({ text: value });
    if (what === 'fill') say({ text: 'å'.repeat(Number(value)) });
    if (what === 'mission') say({ mission: fs.readFileSync(0, 'utf8') });
    if (what === 'wait') while (!fs.existsSync('../' + value)) await new Promise((r) => setTimeout(r, 20));
    if (what === 'write') fs.writeFileSync(value, 'half done');
    if (what === 'commit') cp.execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'work'], { windowsHide: true });
    if (what === 'git') cp.execFileSync('git', value.split(' '), { windowsHide: true });
    if (what === 'child') {
      const hold = "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync('../child.pid', String(process.pid)); setInterval(() => {}, 1000)";
      cp.spawn(process.execPath, ['-e', hold], { stdio: 'ignore', windowsHide: true });
    }
    if (what === 'daemon') cp.spawn(process.execPath, ['-e', "require('node:fs').writeFileSync('../daemon.pid', String(process.pid)); setInterval(() => {}, 1000)"], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    if (what === 'exit') process.exit(Number(value));
  }
})();
`;

/** A worker's folder with the project pushed to it. */
function machine() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), WINDOWS ? 'mach me ' : 'mach-')));
  temps.push(home);
  const root = path.join(home, '.ravenseat-worker', 'main1');
  fs.mkdirSync(root, { recursive: true });
  const self = path.join(root, 'worker.mjs');
  fs.copyFileSync(SOURCE, self);
  const client = path.join(home, 'client.cjs');
  fs.writeFileSync(client, CLIENT);
  const env = cleanEnvNoGit({ HOME: home });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv(), windowsHide: true }).trim();

  /** A verb through the real entry. */
  const call = (verb: string, run?: string, input: object = {}) => {
    const child = spawn(process.execPath, [self, verb, ...(run ? [run] : [])], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    child.stdin.end(JSON.stringify(input));
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (text += d));
    const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
    return { child, ended, text: () => text };
  };
  const answers = (text: string) =>
    text
      .split('\n')
      .slice(0, -1) // what comes after the last line end is a line that was cut
      .map((l) => (expect(l.startsWith('RVS1 ')).toBe(true), JSON.parse(l.slice(5)) as Answer));
  const ask = async (verb: string, run?: string, input: object = {}) => {
    const c = call(verb, run, input);
    await c.ended;
    return answers(c.text());
  };
  const one = async (verb: string, run?: string, input: object = {}) => (await ask(verb, run, input))[0];

  const src = path.join(home, 'src');
  copyRepo(src);
  const base = git(src, 'rev-parse', 'HEAD');
  const repo = path.join(root, 'repos', 'demo.git');
  const input = (...steps: string[]) => ({
    project: 'demo',
    branch: 'queue/T-1',
    base,
    mission: 'do it: æøå\n',
    program: process.execPath,
    args: [client, ...steps],
    author: { name: 'Main User', email: 'main@example.invalid' },
  });
  const dir = (run: string) => path.join(root, 'runs', run);
  const procs = (run: string) => {
    const file = path.join(dir(run), 'procs.json');
    const p = JSON.parse(fs.readFileSync(file, 'utf8')) as Procs;
    keep(pids, file, p.supervisor.pid, p.client.pid);
    return p;
  };
  const release = (run: string, name = 'go') => fs.writeFileSync(path.join(dir(run), name), '');
  const events = (run: string) => fs.readFileSync(path.join(dir(run), 'events.jsonl'));
  const ended = (run: string) =>
    until(() => {
      const s = JSON.parse(fs.readFileSync(path.join(dir(run), 'state.json'), 'utf8')) as State;
      return s.status === 'ended' && s;
    }, `the end of ${run}`);
  const ready = async () => {
    expect(await one('prepare', undefined, { project: 'demo' })).toEqual({ ok: true, repo, runs: path.join(root, 'runs') });
    git(src, 'push', '-q', repo, `${base}:refs/heads/queue/T-1`);
  };
  const context = (over: object = {}) => makeContext({ self, home, env, say: async () => {}, ...over });
  return { home, root, src, repo, base, env, git, call, answers, ask, one, input, dir, procs, release, events, ended, ready, context };
}

describe('the cleanup of this file (helpers/endKept.ts)', () => {
  it('ends a process that was kept, and not another program that has the number of one that ended, nor one whose start time cannot be read', async () => {
    const [ours, other, unknown] = [1, 2, 3].map(() => {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: cleanEnvNoGit() });
      child.on('error', () => {});
      children.push(child);
      return child;
    });
    endKept(new Map([[unknown.pid as number, Date.now()]]), { startOf: () => NaN });
    // As when Windows gave the number away: the process that was kept lived half a minute before this one was born.
    const kept: Kept = new Map([[ours.pid as number, Date.now()], [other.pid as number, Date.now() - 30_000]]);
    endKept(kept);
    expect(kept.size).toBe(0);
    await until(() => !alive(ours.pid as number), 'the end of the one that was kept');
    expect([other, unknown].map((c) => alive(c.pid as number))).toEqual([true, true]);
  }, TEST_MS);

  it('a number from a file counts as alive when the file was written, not when it was read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-'));
    temps.push(dir);
    const file = path.join(dir, 'pid');
    fs.writeFileSync(file, '');
    fs.utimesSync(file, 1000, 1000);
    const kept: Kept = new Map();
    keep(kept, file, 11, 12);
    keep(kept, 5, 13);
    expect([...kept]).toEqual([[11, 1_000_000], [12, 1_000_000], [13, 5]]);
  });
});

describe('start', () => {
  it('a client goes on to its end after the session that started it is killed', async () => {
    const m = machine();
    await m.ready();
    // The session: a process that runs `start` and stays, as sshd's shell does, and leads a group that is killed whole.
    const session = spawn(
      process.execPath,
      ['-e', "const c = require('node:child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', windowsHide: true }); c.on('exit', () => {}); setInterval(() => {}, 1000)", path.join(m.root, 'worker.mjs'), 'start', 'T-1-a1'],
      { env: m.env, detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] },
    ) as ChildProcess;
    session.on('error', () => {});
    children.push(session);
    let text = '';
    session.stdout!.on('data', (d) => (text += d));
    session.stdin!.end(JSON.stringify(m.input('mission', 'wait=go', 'say=after', 'exit=0')));
    await until(() => text.includes('\n'), 'the answer of start');
    expect(m.answers(text)[0]).toMatchObject({ ok: true, state: { status: 'running', run: 'T-1-a1', base: m.base } });
    m.procs('T-1-a1');

    const gone = new Promise((resolve) => session.once('exit', resolve));
    process.kill(WINDOWS ? (session.pid as number) : -(session.pid as number), 'SIGKILL');
    await gone;
    m.release('T-1-a1');

    expect(await m.ended('T-1-a1')).toMatchObject({ reason: 'done', exit_code: 0, uncommitted: false, tip: m.base });
    expect(m.events('T-1-a1').toString()).toBe(`${JSON.stringify({ mission: 'do it: æøå\n' })}\n${JSON.stringify({ text: 'after' })}\n`);
  }, TEST_MS);

  it('a second start for the same run starts nothing and says so', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('wait=go', 'exit=0'));
    const before = m.procs('T-1-a1');
    expect(await m.one('start', 'T-1-a1', m.input('exit=0'))).toMatchObject({ ok: false, code: 'exists' });
    expect(m.procs('T-1-a1')).toEqual(before);
    m.release('T-1-a1');
    await m.ended('T-1-a1');
    expect(await m.one('start', 'T-1-a1', m.input('exit=0'))).toMatchObject({ ok: false, code: 'exists' });
  }, TEST_MS);

  it('a full disk: the system\'s words, no half run, and a new try works', async () => {
    const m = machine();
    await m.ready();
    const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    const real = m.context();
    // At each write of start itself, and in git's own.
    for (const at of ['start.json', 'mission.md', 'procs.json']) {
      const write = (file: string, text: string) => {
        if (path.basename(file) === at) throw full();
        real.write(file, text);
      };
      await expect(start(m.context({ write }), 'T-1-a1', m.input('exit=0')), at).rejects.toThrow('no space left on device');
      expect(fs.readdirSync(path.join(m.root, 'runs')), at).toEqual([]);
    }
    const git = (cwd: string, args: string[], author: object) => {
      const r = real.git(cwd, args, author);
      return args[1] === 'add' ? { status: 128, out: '', err: 'fatal: write error: No space left on device' } : r;
    };
    await expect(start(m.context({ git }), 'T-1-a1', m.input('exit=0'))).rejects.toThrow('No space left on device');
    expect(fs.readdirSync(path.join(m.root, 'runs'))).toEqual([]);
    expect(m.git(m.repo, 'worktree', 'list').split('\n')).toHaveLength(1);

    expect(await m.one('start', 'T-1-a1', m.input('exit=0'))).toMatchObject({ ok: true });
    expect(await m.ended('T-1-a1')).toMatchObject({ reason: 'done' });
  }, TEST_MS);

  it('a start that was cut off before the client began does not block, and a missing program leaves nothing', async () => {
    const m = machine();
    await m.ready();
    fs.mkdirSync(m.dir('T-1-a1'), { recursive: true });
    // A pid macOS can have (ps there refuses one over 99999); no process was born at 'x', so it is never the starter.
    fs.writeFileSync(path.join(m.dir('T-1-a1'), 'start.json'), JSON.stringify({ project: 'demo', branch: 'queue/T-1', base: m.base, before: m.base, starter: { pid: 99_998, born: 'x' } }));
    const missing = await m.one('start', 'T-1-a1', { ...m.input(), program: 'no-such-client-here' });
    expect(missing).toMatchObject({ ok: false, code: 'failed', why: expect.stringContaining('ENOENT') });
    expect(fs.existsSync(m.dir('T-1-a1'))).toBe(false);
    expect(m.git(m.repo, 'rev-parse', 'queue/T-1')).toBe(m.base);
  }, TEST_MS);

  // SCAN-SETUP-1 (K3): git lets one worktree have a branch, so the round after one that left a loose file could not start.
  it('the next round of a task starts beside one that left a file here, which stays; one that still runs keeps its branch', async () => {
    const m = machine();
    await m.ready();
    const tree = (run: string) => path.join(m.dir(run), 'tree');
    await m.one('start', 'T-1-a1', m.input('commit', 'write=notes.log', 'exit=0'));
    const first = await m.ended('T-1-a1');
    expect(first).toMatchObject({ reason: 'done', uncommitted: true });
    const next = (...steps: string[]) => ({ ...m.input(...steps), base: first.tip }); // its commit came home

    expect(await m.one('start', 'T-1-a2', next('wait=go', 'commit', 'exit=0'))).toMatchObject({ ok: true, state: { status: 'running' } });
    m.procs('T-1-a2');
    expect(fs.readFileSync(path.join(tree('T-1-a1'), 'notes.log'), 'utf8')).toBe('half done');
    expect(m.git(tree('T-1-a1'), 'rev-parse', 'HEAD')).toBe(first.tip);

    const third = await m.one('start', 'T-1-a3', next('exit=0'));
    expect(third).toMatchObject({ ok: false, why: expect.stringContaining('ravenseat machines sync <task id> --discard') });
    expect(m.git(tree('T-1-a2'), 'symbolic-ref', 'HEAD')).toBe('refs/heads/queue/T-1');

    // The old run is thrown away while the new one works at the same commit: the branch is the new one's now.
    expect(await m.one('clean', 'T-1-a1')).toEqual({ ok: true, removed: true });
    expect(m.git(m.repo, 'rev-parse', 'queue/T-1')).toBe(first.tip);
    m.release('T-1-a2');
    expect(await m.ended('T-1-a2')).toMatchObject({ reason: 'done', uncommitted: false });
    expect(m.git(m.repo, 'rev-parse', 'queue/T-1~1')).toBe(first.tip);
  }, TEST_MS);

  it('refuses names, commits and branches that are not right, before anything is made', async () => {
    const m = machine();
    await m.ready();
    const ctx = m.context();
    const bad = (over: object, run = 'T-1-a1') => start(ctx, run, { ...m.input('exit=0'), ...over });
    for (const run of ['../x', '-x', '.x', '', 'a/b', 'a'.repeat(81)]) await expect(bad({}, run), run).rejects.toMatchObject({ code: 'input' });
    for (const over of [{ project: '../x' }, { branch: '-f' }, { base: 'HEAD' }, { mission: '' }, { program: '--x' }, { args: 'x' }, { author: { name: 'x' } }]) {
      await expect(bad(over), JSON.stringify(over)).rejects.toMatchObject({ code: 'input' });
    }
    await expect(bad({ project: 'other' })).rejects.toMatchObject({ code: 'not-prepared' });
    await expect(bad({ base: '1'.repeat(40) })).rejects.toMatchObject({ code: 'no-commit' });
    m.git(m.src, '-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'not home yet');
    m.git(m.src, 'push', '-q', m.repo, 'HEAD:refs/heads/queue/T-1');
    await expect(bad({})).rejects.toMatchObject({ code: 'branch' });
    expect(fs.readdirSync(path.join(m.root, 'runs'))).toEqual([]);
    expect(() => makeContext({ self: SOURCE })).toThrow('.ravenseat-worker');
  }, TEST_MS);
});

describe('the list (MACH-MANY-1)', () => {
  const onList = (m: ReturnType<typeof machine>, n: number, ...steps: string[]) => ({ ...m.input(...steps), branch: `queue/T-${n}`, list: true });
  const stateNow = (m: ReturnType<typeof machine>, run: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(m.dir(run), 'state.json'), 'utf8')) as Record<string, any>;
    } catch {
      return null; // being written: the caller looks again
    }
  };
  const running = (m: ReturnType<typeof machine>, run: string) => until(() => stateNow(m, run)?.status === 'running', `${run} to run`);
  const statuses = async (m: ReturnType<typeof machine>) => ((await m.one('list')) as Record<string, any>).runs.map((r: { status: string }) => r.status);

  it('with no call from main the next starts by itself, one at a time, also after one that failed and one that could not begin', async () => {
    const m = machine();
    await m.ready();
    expect(await m.one('start', 'T-1-a1', onList(m, 1, 'wait=go', 'exit=3'))).toMatchObject({ ok: true, state: { status: 'running' } });
    expect(await m.one('start', 'T-2-a1', { ...onList(m, 2), program: 'no-such-client-here' })).toMatchObject({ ok: true, state: { status: 'waiting', started_at: null } });
    expect(await m.one('start', 'T-3-a1', onList(m, 3, 'mission', 'commit', 'exit=0'))).toMatchObject({ state: { status: 'waiting' } });
    expect(await m.one('list')).toMatchObject({ ok: true, at_once: 1, runs: [{ run: 'T-1-a1', status: 'running' }, { run: 'T-2-a1', status: 'waiting' }, { run: 'T-3-a1', status: 'waiting' }] });
    expect(await m.one('read', 'T-3-a1', { from: 0 })).toMatchObject({ ok: false, code: 'waiting' });
    m.procs('T-1-a1');

    m.release('T-1-a1'); // from here only files are read
    const third = await m.ended('T-3-a1');
    expect(third).toMatchObject({ reason: 'done', exit_code: 0 });
    expect(stateNow(m, 'T-1-a1')).toMatchObject({ status: 'ended', reason: 'failed', exit_code: 3 });
    expect(stateNow(m, 'T-2-a1')).toMatchObject({ status: 'ended', reason: 'failed', not_started: expect.stringContaining('ENOENT'), uncommitted: false });
    expect(Date.parse(stateNow(m, 'T-3-a1')!.started_at)).toBeGreaterThanOrEqual(Date.parse(stateNow(m, 'T-1-a1')!.ended_at));
    expect(m.events('T-3-a1').toString()).toContain('do it: æøå');
    expect(m.git(m.repo, 'log', '-1', '--format=%s', 'queue/T-3')).toBe('work');
    expect(await m.one('read', 'T-2-a1', { from: 0 })).toMatchObject({ ok: true, end: true, state: { not_started: expect.any(String) } });
  }, TEST_MS);

  it('with the number two, two go at once, and a place that gets free is filled with no call from main', async () => {
    const m = machine();
    await m.ready();
    for (const at_once of [0, 21, 1.5, '2', undefined]) expect(await m.one('limit', undefined, { at_once })).toMatchObject({ ok: false, code: 'input' });
    for (const n of [1, 2, 3, 4]) await m.one('start', `T-${n}-a1`, onList(m, n, 'wait=go', 'exit=0'));
    expect(await statuses(m)).toEqual(['running', 'waiting', 'waiting', 'waiting']);
    // A higher number starts the next at once.
    expect(await m.one('limit', undefined, { at_once: 2 })).toMatchObject({ ok: true, at_once: 2 });
    expect(await statuses(m)).toEqual(['running', 'running', 'waiting', 'waiting']);
    for (const run of ['T-1-a1', 'T-2-a1']) m.procs(run);

    m.release('T-2-a1');
    await m.ended('T-2-a1');
    await running(m, 'T-3-a1');
    expect([stateNow(m, 'T-1-a1')?.status, stateNow(m, 'T-4-a1')?.status]).toEqual(['running', 'waiting']);
    for (const run of ['T-1-a1', 'T-3-a1', 'T-4-a1']) m.release(run);
    for (const run of ['T-1-a1', 'T-3-a1', 'T-4-a1']) expect(await m.ended(run)).toMatchObject({ reason: 'done' });
  }, TEST_MS);

  it('a list that was cut off half sent and is sent again, by several at once, runs each task once', async () => {
    const m = machine();
    await m.ready();
    const send = (n: number) => m.one('start', `T-${n}-a1`, onList(m, n, 'say=here', 'wait=go', 'exit=0'));
    await send(1);
    const cut = m.call('start', 'T-2-a1', onList(m, 2, 'say=here', 'wait=go', 'exit=0'));
    await until(() => fs.existsSync(m.dir('T-2-a1')), 'the second to be on the list');
    cut.child.kill('SIGKILL');
    await cut.ended;
    const again = await Promise.all([send(1), send(2), send(3), send(3), m.one('list'), m.one('list')]);
    expect(again.slice(0, 2)).toMatchObject([{ code: 'exists' }, { code: 'exists' }]);
    expect(again.slice(2, 4).filter((r) => r.ok)).toHaveLength(1);
    for (const run of ['T-1-a1', 'T-2-a1', 'T-3-a1']) m.release(run);
    for (const run of ['T-1-a1', 'T-2-a1', 'T-3-a1']) {
      expect(await m.ended(run)).toMatchObject({ reason: 'done' });
      expect(m.events(run).toString()).toBe('{"text":"here"}\n');
    }
  }, TEST_MS);

  it('many go on the list in one call, with an answer for each: a bad one stops no other, and one that is there is not started again (MACH-MANY-3)', async () => {
    const m = machine();
    await m.ready();
    const add = [1, 2, 3].map((n) => ({ ...onList(m, n, 'say=here', 'wait=go', 'exit=0'), run: `T-${n}-a1` }));
    const bad = { ...add[0], run: 'T-9-a1', author: { name: '', email: '' } };
    const first = (await m.one('list', undefined, { add: [add[0], bad, add[1]] })) as Record<string, any>;
    expect(first.added).toMatchObject({ 'T-1-a1': { ok: true }, 'T-9-a1': { ok: false, code: 'input' }, 'T-2-a1': { ok: true } });
    expect(first.runs.map((r: Record<string, string>) => `${r.run} ${r.status}`)).toEqual(['T-1-a1 running', 'T-2-a1 waiting']);
    const again = (await m.one('list', undefined, { add })) as Record<string, any>;
    expect(again.added).toMatchObject({ 'T-1-a1': { code: 'exists' }, 'T-2-a1': { code: 'exists' }, 'T-3-a1': { ok: true } });
    expect(await m.one('list')).not.toHaveProperty('added');
    for (const { run } of add) m.release(run);
    for (const { run } of add) {
      expect(await m.ended(run)).toMatchObject({ reason: 'done' });
      expect(m.events(run).toString()).toBe('{"text":"here"}\n');
    }
  }, TEST_MS);

  it('a start that failed after the task got a newer main: clean takes its branch away, and the task can be started again', async () => {
    const m = machine();
    await m.ready();
    const newer = m.git(m.src, '-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', `${m.base}^{tree}`, '-p', m.base, '-m', 'main moved');
    m.git(m.src, 'push', '-q', m.repo, `${newer}:${BASE_REF}`);
    const failed = await m.one('start', 'T-2-a1', { ...onList(m, 2), program: 'no-such-client-here' });
    expect(failed).toMatchObject({ ok: true, state: { status: 'ended', not_started: expect.stringContaining('ENOENT') } });
    expect(await m.one('clean', 'T-2-a1')).toEqual({ ok: true, removed: true });
    expect(await m.one('start', 'T-2-a2', onList(m, 2, 'exit=0'))).toMatchObject({ ok: true });
    expect(await m.ended('T-2-a2')).toMatchObject({ reason: 'done', base: newer });
    expect(failed).toMatchObject({ state: { base: newer, tip: newer } });
  }, TEST_MS);

  it('stop takes one that waits off the list, and clean does not', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', onList(m, 1, 'wait=go', 'exit=0'));
    await m.one('start', 'T-2-a1', onList(m, 2, 'exit=0'));
    expect(await m.one('clean', 'T-2-a1')).toMatchObject({ ok: false, code: 'running' });
    expect(await m.one('stop', 'T-2-a1')).toMatchObject({ ok: true, stopped: true, state: { status: 'ended', reason: 'stopped', not_started: expect.any(String) } });
    expect(fs.existsSync(m.dir('T-2-a1'))).toBe(false);
    m.release('T-1-a1');
    await m.ended('T-1-a1');
    expect(await statuses(m)).toEqual(['ended']);
  }, TEST_MS);

  it('after a restart there, or a supervisor that was killed, the next call goes on with the list', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', onList(m, 1, 'wait=never'));
    await m.one('start', 'T-2-a1', onList(m, 2, 'exit=0'));
    const { supervisor, client } = m.procs('T-1-a1');
    for (const { pid } of [supervisor, client]) end(pid);
    await until(() => gone(supervisor) && gone(client), 'both to be gone');
    expect(stateNow(m, 'T-2-a1')?.status).toBe('waiting');
    await m.one('list');
    expect(await m.ended('T-2-a1')).toMatchObject({ reason: 'done' });
  }, TEST_MS);
});

describe('read', () => {
  const bytes = (list: Answer[]) => Buffer.concat(list.filter((a) => a.data !== undefined).map((a) => Buffer.from(a.data as string, 'base64')));

  it('gives exactly the rest from a saved position, also when a line was cut and the client went on meanwhile', async () => {
    const m = machine();
    await m.ready();
    expect(await m.one('start', 'T-1-a1', m.input('say=første', 'wait=go', 'say=andre', 'fill=60000', 'exit=0'))).toMatchObject({ ok: true });
    m.procs('T-1-a1');
    const first = m.call('read', 'T-1-a1', { from: 0 });
    await until(() => first.text().includes('\n'), 'the first piece');
    // The connection drops, and the last answer line was cut in the middle.
    first.child.kill('SIGKILL');
    await first.ended;
    const kept = m.answers(`${first.text()}RVS1 {"ok":true,"at":12,"ne`);
    const saved = kept.at(-1)!.next as number;
    expect(saved).toBe(bytes(kept).length);
    m.release('T-1-a1');

    const second = await m.ask('read', 'T-1-a1', { from: saved });
    await m.ended('T-1-a1');
    const all = m.events('T-1-a1');
    expect(Buffer.concat([bytes(kept), bytes(second)]).equals(all)).toBe(true);
    expect(second.at(-1)).toMatchObject({ ok: true, end: true, next: all.length, state: { status: 'ended', reason: 'done' } });

    // From every kind of place: in the middle of a letter, across a piece, at the end; past the end is refused.
    for (const from of [all.indexOf('ø') + 1, 50_001, all.length]) {
      const rest = await m.ask('read', 'T-1-a1', { from });
      expect(bytes(rest).equals(all.subarray(from)), `from ${from}`).toBe(true);
    }
    expect(await m.one('read', 'T-1-a1', { from: all.length + 1 })).toMatchObject({ ok: false, code: 'position' });
  }, TEST_MS);
});

describe('the end of a run', () => {
  it('a failed run: what was not committed becomes one WIP commit by the author main gave; a clean run only names it', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('commit', 'write=half.txt', 'exit=3'));
    const failed = await m.ended('T-1-a1');
    expect(failed).toMatchObject({ reason: 'failed', exit_code: 3, uncommitted: false });
    expect(m.git(m.repo, 'log', '--format=%s|%an|%ce', `${m.base}..queue/T-1`)).toBe(
      'WIP: T-1-a1 (failed)|Main User|main@example.invalid\nwork|Main User|main@example.invalid',
    );
    expect(failed.tip).toBe(m.git(m.repo, 'rev-parse', 'queue/T-1'));
    expect(m.git(m.repo, 'show', 'queue/T-1:half.txt')).toBe('half done');

    expect(await m.one('clean', 'T-1-a1')).toEqual({ ok: true, removed: true });
    expect(m.git(m.repo, 'for-each-ref')).toBe('');
    await m.one('start', 'T-1-a2', m.input('write=half.txt', 'exit=0'));
    expect(await m.ended('T-1-a2')).toMatchObject({ reason: 'done', uncommitted: true, tip: m.base });
  }, TEST_MS);

  it('commits on another branch or on no branch are named as a problem; those of another run, or from before, are not', async () => {
    const m = machine();
    await m.ready();
    m.git(m.src, 'push', '-q', m.repo, `${m.base}:refs/heads/old`);
    await m.one('start', 'T-2-a1', { ...m.input('commit', 'wait=go', 'exit=0'), branch: 'queue/T-2' });
    m.procs('T-2-a1');
    await until(() => m.git(m.repo, 'rev-parse', 'queue/T-2') !== m.base, 'the commit of the other run');

    await m.one('start', 'T-1-a1', m.input('commit', 'exit=0'));
    expect((await m.ended('T-1-a1')).problem).toBeUndefined();
    expect(await m.one('clean', 'T-1-a1')).toMatchObject({ removed: true });

    await m.one('start', 'T-1-a2', m.input('commit', 'git=checkout -q --detach', 'commit', 'exit=0'));
    expect(await m.ended('T-1-a2')).toMatchObject({ reason: 'done', problem: "commits that are not on the task's branch: no branch (1)" });
    m.release('T-2-a1');
    expect((await m.ended('T-2-a1')).problem).toBeUndefined();
    await m.one('start', 'T-3-a1', { ...m.input('commit', 'git=checkout -q -b side', 'commit', 'commit', 'exit=0'), branch: 'queue/T-3' });
    expect(await m.ended('T-3-a1')).toMatchObject({ reason: 'done', problem: "commits that are not on the task's branch: side (2)" });
  }, TEST_MS);

  it('a loose file in runs/ takes no place, and does not disturb the cleanup of a run, stats or uninstall', async () => {
    const m = machine();
    await m.ready();
    // Windows says ENOENT for a path below a file, where the systems a worker runs on say ENOTDIR.
    const posix = path.join(m.home, 'posix.cjs');
    fs.writeFileSync(
      posix,
      `const fs = require('node:fs'); const path = require('node:path'); const read = fs.readFileSync;
fs.readFileSync = (f, ...a) => {
  try { return read(f, ...a); } catch (e) {
    if (e.code === 'ENOENT' && fs.statSync(path.dirname(String(f)), { throwIfNoEntry: false })?.isFile()) throw Object.assign(new Error('ENOTDIR: not a directory, open'), { code: 'ENOTDIR' });
    throw e;
  }
};`,
    );
    m.env.NODE_OPTIONS = `--require "${posix.replaceAll('\\', '/')}"`;
    for (const name of ['.DS_Store', 'notes.txt']) fs.writeFileSync(path.join(m.root, 'runs', name), 'x');
    // One at a time: a file that counted as a run would leave this one waiting.
    expect(await m.one('start', 'T-1-a1', { ...m.input('commit', 'wait=go', 'exit=0'), list: true })).toMatchObject({ ok: true, state: { status: 'running' } });
    const { supervisor } = m.procs('T-1-a1');
    m.release('T-1-a1');
    expect((await m.ended('T-1-a1')).problem).toBeUndefined();
    await until(() => !alive(supervisor.pid), 'the end of the supervisor');
    expect(await m.one('clean', 'T-1-a1')).toEqual({ ok: true, removed: true });
    expect(fs.readdirSync(path.join(m.root, 'runs')).sort()).toEqual(['.DS_Store', 'notes.txt']);
    expect(await m.one('stats')).toMatchObject({ ok: true, runs: [] });
    expect(await m.one('uninstall')).toEqual({ ok: true, removed: true });
  }, TEST_MS);

  it('work left in git stash is named as a problem; a stash from before the start is not', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('commit', 'write=half.txt', 'git=stash push -q -u', 'exit=0'));
    expect(await m.ended('T-1-a1')).toMatchObject({ reason: 'done', uncommitted: false, problem: "commits that are not on the task's branch: git stash" });
    await m.one('start', 'T-2-a1', { ...m.input('commit', 'exit=0'), branch: 'queue/T-2' });
    expect((await m.ended('T-2-a1')).problem).toBeUndefined();
  }, TEST_MS);

  it('the machine restarted: no process and no end is ended, crashed, with the work saved', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('write=half.txt', 'say=written', 'wait=never'));
    const { supervisor, client } = m.procs('T-1-a1');
    await until(() => m.events('T-1-a1').length, 'the file');
    end(supervisor.pid);
    end(client.pid);
    await until(() => gone(supervisor) && gone(client), 'the end of both');
    // Two at once: one of them writes the end, and there is one commit.
    const [a, b] = await Promise.all([m.one('state', 'T-1-a1'), m.one('state', 'T-1-a1')]);
    expect(a).toMatchObject({ ok: true, state: { status: 'ended', reason: 'crashed', exit_code: null, uncommitted: false } });
    expect(b).toEqual(a);
    expect(m.git(m.repo, 'log', '--format=%s', `${m.base}..queue/T-1`)).toBe('WIP: T-1-a1 (crashed)');
  }, TEST_MS);

  it('the disk is full when the client ends: named as full, not running, and the end is written when there is space', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('commit', 'write=half.txt', 'say=written', 'wait=never'));
    const { supervisor, client } = m.procs('T-1-a1');
    await until(() => m.events('T-1-a1').length, 'the file');
    end(supervisor.pid); // as the supervisor that could not write the end: it is gone, and state.json still says running
    end(client.pid);
    await until(() => gone(supervisor) && gone(client), 'the end of both');

    const real = m.context();
    const write = (file: string, text: string) => {
      if (path.basename(file) === 'state.json') throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      real.write(file, text);
    };
    const git = (cwd: string, args: string[], author: object) => (args[0] === 'commit' ? { status: 128, out: '', err: 'error: unable to write file: No space left on device' } : real.git(cwd, args, author));
    const full = { code: 'disk-full', message: expect.stringMatching(/the disk there is full, so the end of T-1-a1 cannot be written\. Its client has ended.*Make space/) };
    for (const over of [{ git }, { write }]) {
      const ctx = m.context(over);
      for (const verb of ['state', 'read', 'clean', 'uninstall'] as const) await expect((VERBS[verb] as (...a: unknown[]) => unknown)(ctx, 'T-1-a1', {}), verb).rejects.toMatchObject(full);
      expect(fs.existsSync(path.join(m.dir('T-1-a1'), 'end.lock'))).toBe(false);
    }

    expect(await m.one('state', 'T-1-a1')).toMatchObject({ ok: true, state: { status: 'ended', reason: 'crashed', uncommitted: false } });
    expect(m.git(m.repo, 'show', 'queue/T-1:half.txt')).toBe('half done');
  }, TEST_MS);

  it('the time limit ends the run', async () => {
    const m = machine();
    await m.ready();
    await start(m.context({ limitMs: 200 }), 'T-1-a1', m.input('wait=never'));
    m.procs('T-1-a1');
    expect(await m.ended('T-1-a1')).toMatchObject({ reason: 'timeout' });
    expect(fs.readFileSync(SOURCE, 'utf8')).toContain('const LIMIT_MS = 4 * 60 * 60 * 1000;');
  }, TEST_MS);
});

describe('what a stop ends', () => {
  const p = (pid: number, ppid: number, pgid: number, born = `b${pid}`) => ({ pid, ppid, pgid, born });
  const client = { pid: 100, born: 'b100' };
  // 100 the client, 101 its child, 200 in a session of its own with 201 below it, 202 in that group without a parent.
  const RUN = [p(100, 50, 100), p(101, 100, 100), p(200, 101, 200), p(201, 200, 200), p(202, 1, 200)];
  const OTHERS = [p(50, 1, 50), p(300, 1, 300), p(301, 300, 300), p(302, 50, 302)];
  const pidsOf = (list: { pid: number }[]) => list.map((x) => x.pid).sort((a, b) => a - b);

  it('finds the client, all that comes from it and their groups, and nothing of the supervisor or another program', () => {
    expect(pidsOf(familyOf([client], [...OTHERS, ...RUN]))).toEqual([100, 101, 200, 201, 202]);
  });

  it('a pid that was reused by another process, or whose birth is not known, gives nothing', () => {
    const reused = [p(100, 1, 100, 'later'), p(101, 100, 100), ...OTHERS];
    expect(familyOf([client], reused)).toEqual([]);
    expect(familyOf([{ pid: 300, born: null }], OTHERS)).toEqual([]);
  });

  /** endRun on processes that are only in a list. `stubborn` groups end only by SIGKILL. */
  const play = async (all: ReturnType<typeof p>[], { stubborn = [] as number[], also = [] as object[], list = null as null | (() => ReturnType<typeof p>[]) } = {}) => {
    const sent: [number, unknown][] = [];
    let now = all;
    let seen = {};
    const signal = (group: number, s: string | number) => {
      if (!now.some((x) => x.pgid === group)) return false;
      if (s === 0) return true;
      sent.push([group, s]);
      if (s === 'SIGKILL' || !stubborn.includes(group)) now = now.filter((x) => x.pgid !== group);
      return true;
    };
    const unseen = await endRun(client, 250, { also, before: (x) => (seen = { ...x, sent: sent.length }), list: list ?? (() => now), signal });
    return { sent, seen, unseen, left: pidsOf(now) };
  };

  it('the process in its own session is found before the first signal, asked first, and ended by force after the grace', async () => {
    const r = await play([...RUN, ...OTHERS], { stubborn: [200] });
    expect(r.seen).toEqual({ started: expect.arrayContaining(RUN.map(({ pid, born }) => ({ pid, born }))), unseen: null, sent: 0 });
    expect(r.sent).toEqual([[100, 'SIGTERM'], [200, 'SIGTERM'], [200, 'SIGKILL']]);
    expect(r.left).toEqual(pidsOf(OTHERS));
  });

  it('a pid from the note of a stop that was reused is not signalled, and one that is still ours is', async () => {
    const r = await play([p(200, 1, 200), p(300, 1, 300, 'later')], { also: [{ pid: 200, born: 'b200' }, { pid: 300, born: 'b300' }] });
    expect(r.sent).toEqual([[200, 'SIGTERM']]);
    expect(r.left).toEqual([300]);
  });

  it("the client's own pid is not signalled when the list shows it with another birth time, also when that is first seen after the grace", async () => {
    const reused = [p(100, 1, 100, 'later')];
    expect(await play(reused)).toMatchObject({ sent: [], left: [100] });
    let looks = 0;
    const late = await play(reused, { stubborn: [100], list: () => (looks++ ? reused : RUN) });
    expect(late.sent.filter(([, s]) => s === 'SIGKILL')).toEqual([]);
  });

  it("when the client's pid is not in the list, its group is signalled, since children can still live", async () => {
    expect(await play([p(101, 1, 100)])).toMatchObject({ sent: [[100, 'SIGTERM']], left: [] });
  });

  it('when the processes cannot be listed, the client is ended all the same, and why is told', async () => {
    const r = await play(RUN, { list: () => { throw new Error('ps is not here'); } });
    expect(r).toMatchObject({ sent: [[100, 'SIGTERM']], unseen: 'ps is not here', seen: { unseen: 'ps is not here' } });
  });

  it('reads the lines of ps, and leaves out one that has ended', () => {
    expect(psProcesses('  100    50   100 Ss   Sat Dec  6 09:01:02 2026    \n  101   100   100 Z    Sat Dec  6 09:01:03 2026\n\n')).toEqual([p(100, 50, 100, 'Sat Dec  6 09:01:02 2026')]);
  });
});

describe('stop', () => {
  it('ends the client and what it started, also what ignores the soft signal, and nothing else; the work is one WIP commit', async () => {
    const m = machine();
    await m.ready();
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true, env: m.env });
    other.on('error', () => {});
    children.push(other);
    await m.one('start', 'T-1-a1', m.input('write=a.txt', 'write=b.txt', 'child', 'wait=never'));
    await m.one('start', 'T-2-a1', { ...m.input('wait=go', 'exit=0'), branch: 'queue/T-2' });
    const { client } = m.procs('T-1-a1');
    const second = m.procs('T-2-a1');
    const child = Number(await until(() => fs.existsSync(path.join(m.dir('T-1-a1'), 'child.pid')) && fs.readFileSync(path.join(m.dir('T-1-a1'), 'child.pid'), 'utf8'), 'the child'));
    keep(pids, path.join(m.dir('T-1-a1'), 'child.pid'), child);

    expect(await m.one('stop', 'T-1-a1')).toMatchObject({ ok: true, stopped: true, state: { status: 'ended', reason: 'stopped', ...(WINDOWS ? { exit_code: 1 } : { signal: 'SIGTERM' }), uncommitted: false } });
    await until(() => !alive(client.pid) && !alive(child), 'the end of the group');
    expect([other.pid as number, second.client.pid, second.supervisor.pid].map(alive)).toEqual([true, true, true]);
    expect(m.git(m.repo, 'log', '--format=%s', `${m.base}..queue/T-1`)).toBe('WIP: T-1-a1 (stopped)');
    expect(m.git(m.repo, 'show', '--format=', '--name-only', 'queue/T-1')).toBe('a.txt\nb.txt');

    expect(await m.one('stop', 'T-1-a1')).toMatchObject({ ok: true, stopped: false });
    m.release('T-2-a1');
    expect(await m.ended('T-2-a1')).toMatchObject({ reason: 'done' });
  }, TEST_MS);

  it.each([
    ['stop', {}],
    ['the time limit', { limitMs: 8000 }],
  ])('%s ends a process the client started in a session of its own, and leaves one that is not of the run', async (how, over) => {
    const m = machine();
    await m.ready();
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true, env: m.env });
    other.on('error', () => {});
    children.push(other);
    await start(m.context(over), 'T-1-a1', m.input('daemon', 'wait=never'));
    m.procs('T-1-a1');
    const file = path.join(m.dir('T-1-a1'), 'daemon.pid');
    const daemon = Number(await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8'), 'the process in its own session'));
    keep(pids, file, daemon);
    expect(alive(daemon)).toBe(true);
    if (how === 'stop') expect(await m.one('stop', 'T-1-a1')).toMatchObject({ ok: true, stopped: true });
    const state = await m.ended('T-1-a1');
    expect(state.reason).toBe(how === 'stop' ? 'stopped' : 'timeout');
    expect(state.problem).toBeUndefined();
    expect(alive(daemon)).toBe(false);
    expect(alive(other.pid as number)).toBe(true);
  }, TEST_MS);

  it('a process is known by its pid and its birth (/proc on Linux, ps on macOS, its process list on Windows), and one that has ended has none', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: cleanEnvNoGit() });
    const pid = other.pid as number;
    children.push(other);
    const born = bornOf(pid);
    expect(born).toMatch(/\d/);
    expect(bornOf(pid)).toBe(born);
    const gone = new Promise((resolve) => other.once('exit', resolve));
    end(pid);
    await gone;
    expect(bornOf(pid)).toBeNull();
  }, TEST_MS);

  it('a pid that belongs to another program now: nothing is ended', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('wait=never'));
    const started = Date.now();
    const real = m.procs('T-1-a1');
    end(real.supervisor.pid);
    end(real.client.pid);
    await until(() => !alive(real.supervisor.pid) && !alive(real.client.pid), 'the end of both');
    // ps on macOS gives a birth in whole seconds: the next process must be born in a later one than the client.
    await until(() => Date.now() > started + 1000, 'the next second');
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true, env: m.env });
    other.on('error', () => {});
    children.push(other);
    // The same pid, but born at another time than the run's client.
    fs.writeFileSync(path.join(m.dir('T-1-a1'), 'procs.json'), JSON.stringify({ supervisor: real.supervisor, client: { ...real.client, pid: other.pid } }));
    expect(await m.one('stop', 'T-1-a1')).toMatchObject({ ok: true, stopped: false, state: { status: 'ended', reason: 'crashed' } });
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(other.pid as number)).toBe(true);
  }, TEST_MS);
});

describe('Windows (MACH-WIN-1)', () => {
  const ticks = (ms: number) => String(BigInt(ms + 62_135_596_800_000) * 10_000n);
  const lines = (...rows: [number, number, number][]) => rows.map(([pid, ppid, ms]) => `${pid} ${ppid} ${ticks(ms)}\r\n`).join('');
  const T = 1_800_000_000_000;

  it('its process list: a client is known by the moment we started it, and a parent only counts when it is older', () => {
    const client = { pid: 100, born: `${T - 50}-${T + 50}` };
    // 101 comes from the client; 7 is older, and its real parent had the pid 100 before; 102 comes from 101.
    const all = windowsProcesses(lines([100, 1, T], [101, 100, T + 900], [7, 100, T - 9000], [102, 101, T + 1000]), [client]);
    expect(familyOf([client], all).map((p) => p.pid).sort()).toEqual([100, 101, 102]);
    expect(all[0].born).toBe(client.born);
    // The client has ended: what it started is still found. When its pid is another process now, nothing is.
    expect(familyOf([client], windowsProcesses(lines([101, 100, T + 900], [7, 100, T - 9000]), [client])).map((p) => p.pid).sort()).toEqual([100, 101]);
    expect(familyOf([client], windowsProcesses(lines([100, 1, T + 5000], [101, 100, T + 9000]), [client]))).toEqual([]);
  });

  it('a client by its name: an .exe as it is, what a .cmd from npm starts, variables in front, and a batch file we cannot read is refused', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mach me ')));
    temps.push(dir);
    // Joined as the .cmd file writes it: path.join turns \ into the separator on Windows only, and this test also runs on Linux.
    const js = path.join(dir, 'node_modules\\@openai\\codex\\bin\\codex.js');
    fs.writeFileSync(path.join(dir, 'claude.exe'), '');
    fs.writeFileSync(path.join(dir, 'codex.cmd'), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
    fs.writeFileSync(path.join(dir, 'agy.bat'), '@start something\r\n');
    const env = { Path: `relative;"${dir}"`, A: '1' };
    const call = (program: string, ...args: string[]) => programFor(program, args, env, true);
    const text = 'two\nlines "and" %PATH% & more';
    expect(call('claude', text)).toEqual({ file: path.join(dir, 'claude.exe'), args: [text], env });
    expect(call('env', 'RVS_REPORT_FILE=C:\\a b/report.md', 'X=a=b', 'codex', 'exec', '-c', 'k=v', text)).toEqual({ file: process.execPath, args: [js, 'exec', '-c', 'k=v', text], env: { ...env, RVS_REPORT_FILE: 'C:\\a b/report.md', X: 'a=b' } });
    expect(call('missing')).toEqual({ file: 'missing', args: [], env });
    expect(() => call('agy')).toThrow(/agy\.bat is a batch file.*install the client as an \.exe file, or with npm/);
    expect(programFor('env', ['A=1', 'claude'], env, false)).toEqual({ file: 'env', args: ['A=1', 'claude'], env });
  });

  /**
   * A stand-in for ssh and the SSH server of Windows, with the real ssh.mjs, worker.mjs and git. Each session is in a job of its own that
   * ends all in it when the session ends, as that server is taken to do. What git starts itself is not in one.
   */
  async function server(m: ReturnType<typeof machine>) {
    const box = path.join(m.home, 'server');
    fs.mkdirSync(box);
    const file = path.join(box, 'ssh.cjs');
    fs.writeFileSync(
      file,
      `const fs = require('node:fs'); const cp = require('node:child_process'); const path = require('node:path');
const args = process.argv.slice(2);
const config = args[args.indexOf('-F') + 1];
const text = fs.readFileSync(config, 'utf8');
if (/PreferredAuthentications none/.test(text)) {
  fs.writeFileSync(/UserKnownHostsFile "(.*)"/.exec(text)[1], 'ravenseat-machine ssh-ed25519 ' + process.env.FAKE_HOST_KEY + '\\n');
  process.stderr.write('debug1: Remote protocol version 2.0, remote software version OpenSSH_for_Windows_9.5\\nPermission denied (publickey).\\n');
  process.exit(255);
}
const line = args.slice(args.indexOf('-F') + 3).join(' '); // as ssh sends it
const go = () => {
  if (process.env.FAKE_JOB && !fs.existsSync(path.join(__dirname, process.pid + '.go'))) return setTimeout(go, 20);
  const power = process.env.FAKE_SHELL === 'powershell';
  const shell = power ? process.env.SystemRoot + '\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe' : process.env.SystemRoot + '\\\\System32\\\\cmd.exe';
  const rest = power ? ['-NoProfile', '-c', '"' + line.replaceAll('"', '\\\\"') + '"'] : ['/c', '"' + line + '"'];
  cp.spawn(shell, rest, { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: true, cwd: process.env.USERPROFILE }).on('exit', (c) => process.exit(c));
};
go();
`,
    );
    // Holds the jobs: "<pid>" puts a process in a new one, "end <pid>" ends that job.
    const jobs = spawn(
      `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      [
        '-NoProfile', '-NonInteractive', '-Command',
        `$k = Add-Type -PassThru -Name K -Namespace Rvs -MemberDefinition '
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateJobObject(IntPtr a, IntPtr n);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetInformationJobObject(IntPtr j, int c, byte[] i, int n);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(int a, bool i, int p);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);';
$all = @{}; $limits = New-Object byte[] 144; $limits[17] = 0x20;
[Console]::Out.WriteLine('up');
while ($null -ne ($l = [Console]::In.ReadLine())) {
  if ($l -like 'end *') { $id = $l.Substring(4); if ($all[$id]) { [void]$k::CloseHandle($all[$id]); $all.Remove($id) }; [Console]::Out.WriteLine($l); continue }
  $j = $k::CreateJobObject([IntPtr]::Zero, [IntPtr]::Zero); $p = $k::OpenProcess(0x101, $false, [int]$l);
  $ok = $k::SetInformationJobObject($j, 9, $limits, 144) -and $k::AssignProcessToJobObject($j, $p); [void]$k::CloseHandle($p); $all[$l] = $j;
  [Console]::Out.WriteLine("$l $ok")
}`,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'], env: cleanGitEnv(), windowsHide: true },
    );
    children.push(jobs);
    let said = '';
    jobs.stdout!.setEncoding('utf8').on('data', (d: string) => (said += d));
    await until(() => said.includes('up'), 'the holder of the jobs');
    let shell = 'cmd';
    const env = () => ({ ...m.env, USERPROFILE: m.home, FAKE_SHELL: shell, FAKE_HOST_KEY: Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 7)]).toString('base64') });
    const sessions: number[] = [];
    const startThere = (program: string, args: string[], o: object) => {
      if (program !== 'ssh') return spawn(program, args, { env: cleanGitEnv(), ...o });
      const child = spawn(process.execPath, [file, ...args], { ...o, env: { ...env(), FAKE_JOB: '1' } });
      const pid = child.pid as number;
      sessions.push(pid);
      jobs.stdin!.write(`${pid}\n`);
      until(() => said.includes(`${pid} True`), 'the job of a session').then(() => fs.writeFileSync(path.join(box, `${pid}.go`), ''), () => child.kill());
      child.once('exit', () => jobs.stdin!.write(`end ${pid}\n`));
      return child;
    };
    const ended = () => until(() => sessions.every((pid) => said.includes(`end ${pid}\r\n`)), 'the end of the sessions');
    const forGit = (link: object) => {
      const e = gitEnv(link as Parameters<typeof gitEnv>[0]) as Record<string, string>;
      const node = `'${process.execPath.replaceAll('\\', '/')}' '${file.replaceAll('\\', '/')}'`;
      return { ...env(), ...e, GIT_SSH_COMMAND: e.GIT_SSH_COMMAND.replace(/^ssh /, () => `${node} `) };
    };
    return { startThere, ended, forGit, use: (s: string) => (shell = s), close: () => jobs.stdin!.end() };
  }

  it.runIf(WINDOWS)('over a stand-in for its SSH server: two at once and the rest of the list go on after every session has ended with all in it, stop ends one, and the work comes home', async () => {
    const m = machine();
    const s = await server(m);
    const deps = { home: path.join(m.home, 'here'), start: s.startThere as unknown as typeof spawn };
    const first = await writeLink({ name: 'pc', target: 'ola@192.0.2.20' }, deps);
    expect(first).toMatchObject({ code: 'not-approved', system: 'windows' });
    const { link } = await writeLink({ name: 'pc', target: 'ola@192.0.2.20', fingerprint: first.fingerprint }, deps);
    const ask = async (verb: string, run?: string, input?: object, o: object = {}) => (await callThere(link, verb, run, input, { start: deps.start, ...o })) as Answer & Record<string, any>;
    expect(await ask('install', undefined, { source: fs.readFileSync(SOURCE, 'utf8') })).toEqual({ ok: true });

    // The stand-in does end what a session leaves, also what is detached: without that the rest proves nothing.
    const left = path.join(m.home, 'left.pid');
    fs.writeFileSync(path.join(m.home, 'left.cjs'), `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); require('node:fs').writeFileSync('left.pid', String(c.pid));`);
    const plain = s.startThere('ssh', ['-F', path.join(link.dir, 'config'), ALIAS, 'node left.cjs'], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    await new Promise((resolve) => plain.once('exit', resolve));
    await s.ended();
    const control = Number(fs.readFileSync(left, 'utf8'));
    keep(pids, left, control);
    await until(() => !alive(control), 'the end of what a session left');

    const ready = await ask('prepare', undefined, { project: 'demo' });
    expect(ready.repo).toContain('mach me ');
    const remote = `${ALIAS}:${ready.repo}`;
    const push = (n: number) => execFileSync('git', ['push', '-q', remote, `${m.base}:refs/ravenseat/sent/T-${n}-a1`], { cwd: m.src, env: { ...cleanGitEnv(), ...s.forGit(link) }, windowsHide: true });
    const order = (n: number, ...steps: string[]) => ({ ...m.input(...steps), branch: `queue/T-${n}`, list: true, program: 'env', args: [`REPORT=x y`, process.execPath, ...m.input(...steps).args] });
    const dir = (run: string) => path.join(m.home, '.ravenseat-worker', link.main, 'runs', run);
    const state = (run: string) => JSON.parse(fs.readFileSync(path.join(dir(run), 'state.json'), 'utf8')) as State;
    const over = (run: string) => until(() => state(run).status === 'ended' && state(run), `the end of ${run}`);
    push(1);
    expect(await ask('limit', undefined, { at_once: 2 })).toMatchObject({ ok: true, at_once: 2 });
    expect(await ask('start', 'T-1-a1', order(1, 'mission', 'wait=go', 'commit', 'exit=0'))).toMatchObject({ ok: true, state: { status: 'running' } });
    s.use('powershell');
    push(2);
    expect(await ask('start', 'T-2-a1', order(2, 'write=half.txt', 'daemon', 'wait=never'))).toMatchObject({ ok: true, state: { status: 'running' } });
    s.use('cmd');
    push(3);
    expect(await ask('start', 'T-3-a1', order(3, 'commit', 'exit=0'))).toMatchObject({ ok: true, state: { status: 'waiting' } });

    // One more connection, cut while it follows the run.
    const cut = new AbortController();
    expect(await ask('read', 'T-1-a1', { from: 0 }, { signal: cut.signal, onAnswer: () => cut.abort() })).toMatchObject({ code: 'stopped' });
    await s.ended();
    const procs = (run: string) => (JSON.parse(fs.readFileSync(path.join(dir(run), 'procs.json'), 'utf8')) as Procs);
    for (const run of ['T-1-a1', 'T-2-a1']) {
      const p = procs(run);
      keep(pids, path.join(dir(run), 'procs.json'), p.supervisor.pid, p.client.pid);
      expect([p.supervisor.pid, p.client.pid].map(alive), run).toEqual([true, true]);
    }

    // With nobody connected: the first ends, and the third starts by itself.
    fs.writeFileSync(path.join(dir('T-1-a1'), 'go'), '');
    expect(await over('T-1-a1')).toMatchObject({ reason: 'done', exit_code: 0 });
    expect(await over('T-3-a1')).toMatchObject({ reason: 'done', exit_code: 0 });
    expect(fs.readFileSync(path.join(dir('T-1-a1'), 'events.jsonl'), 'utf8')).toContain('do it: æøå');

    const daemon = Number(await until(() => fs.existsSync(path.join(dir('T-2-a1'), 'daemon.pid')) && fs.readFileSync(path.join(dir('T-2-a1'), 'daemon.pid'), 'utf8'), 'the process the client started'));
    keep(pids, path.join(dir('T-2-a1'), 'daemon.pid'), daemon);
    const { client } = procs('T-2-a1');
    expect(await ask('stop', 'T-2-a1')).toMatchObject({ ok: true, stopped: true, state: { reason: 'stopped', uncommitted: false } });
    expect([client.pid, daemon].map(alive)).toEqual([false, false]);

    for (const [n, with_] of [[3, 'cmd'], [2, 'powershell']] as const) {
      s.use(with_);
      m.git(m.src, 'checkout', '-q', '-B', `queue/T-${n}`, m.base);
      const home = await bringHome({ worktree: m.src, branch: `queue/T-${n}`, sentSha: m.base, remoteUrl: remote, remoteBranch: `queue/T-${n}`, runId: `T-${n}-a1`, gitEnv: s.forGit(link) });
      expect(home, JSON.stringify(home)).toMatchObject({ ok: true, tip: state(`T-${n}-a1`).tip });
    }
    expect(m.git(m.src, 'log', '-1', '--format=%s')).toBe('WIP: T-2-a1 (stopped)');
    expect(await ask('uninstall', undefined, { known: ['T-1-a1', 'T-2-a1', 'T-3-a1'] })).toMatchObject({ ok: true, removed: true });
    s.close();
  }, 300_000);

  it.runIf(WINDOWS)('a task that cannot be started outside the session is not started, and the answer says what to turn on', async () => {
    const m = machine();
    await m.ready();
    // PowerShell is looked for in this folder, where it is not. Set after node has started, which needs the real one.
    const file = path.join(m.home, 'elsewhere.cjs');
    fs.writeFileSync(file, `process.env.SystemRoot = ${JSON.stringify(m.home)};\n`);
    Object.assign(m.env, { SSH_CONNECTION: '192.0.2.1 1 192.0.2.2 22', NODE_OPTIONS: `--require "${file.replaceAll('\\', '/')}"` });
    expect(await m.one('start', 'T-1-a1', m.input('exit=0'))).toMatchObject({ ok: false, code: 'outside', why: expect.stringMatching(/would end with the connection.*as administrator: .*Start-Service winmgmt.*allow node\.exe/) });
    expect(fs.readdirSync(path.join(m.root, 'runs'))).toEqual([]);
  }, TEST_MS);
});

describe('clean, report and uninstall', () => {
  it('a run that is still going is not removed; one that has ended is, and then the folder', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('wait=go', 'exit=0'));
    m.procs('T-1-a1');
    expect(await m.one('clean', 'T-1-a1')).toMatchObject({ ok: false, code: 'running' });
    expect(await m.one('uninstall')).toMatchObject({ ok: false, code: 'running' });
    expect(fs.existsSync(path.join(m.dir('T-1-a1'), 'tree', 'README.md'))).toBe(true);

    expect(await m.one('report', 'T-1-a1')).toEqual({ ok: true, found: false });
    fs.writeFileSync(path.join(m.dir('T-1-a1'), 'report.md'), 'RESULT æ');
    expect(await m.one('report', 'T-1-a1')).toEqual({ ok: true, found: true, text: 'RESULT æ', cut: false });
    m.release('T-1-a1');
    await m.ended('T-1-a1');
    await until(() => !alive(m.procs('T-1-a1').supervisor.pid), 'the end of the supervisor');

    expect(await m.one('clean', 'T-1-a1')).toEqual({ ok: true, removed: true });
    expect(await m.one('clean', 'T-1-a1')).toEqual({ ok: true, removed: false });
    expect(await m.one('state', 'T-1-a1')).toMatchObject({ ok: false, code: 'no-run' });
    expect(await m.one('uninstall')).toEqual({ ok: true, removed: true });
    expect(fs.existsSync(path.join(m.home, '.ravenseat-worker'))).toBe(false);
    expect(fs.existsSync(path.join(m.home, 'client.cjs'))).toBe(true);
  }, TEST_MS);

  it('uninstall names a run that ended with work in it before anything is deleted', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('commit', 'exit=0'));
    await m.ended('T-1-a1');
    await until(() => !alive(m.procs('T-1-a1').supervisor.pid), 'the end of the supervisor');
    expect(await m.one('uninstall')).toMatchObject({ ok: false, code: 'left', runs: [{ run: 'T-1-a1', state: { reason: 'done', uncommitted: false } }] });
    expect(await m.one('uninstall', undefined, { known: ['T-2-a1'] })).toMatchObject({ code: 'left' });
    expect(fs.existsSync(m.dir('T-1-a1'))).toBe(true);
    expect(await m.one('uninstall', undefined, { known: ['T-1-a1'] })).toEqual({ ok: true, removed: true });
  }, TEST_MS);

  it.skipIf(WINDOWS)('a report that is a link is not followed (skipped on Windows: a link needs extra rights there)', async () => {
    const m = machine();
    fs.mkdirSync(m.dir('T-1-a1'), { recursive: true });
    fs.symlinkSync(path.join(m.home, 'client.cjs'), path.join(m.dir('T-1-a1'), 'report.md'));
    expect(() => VERBS.report(m.context(), 'T-1-a1')).toThrow('not an ordinary file');
  });
});

describe('check', () => {
  it('gives names, versions and yes or no: no token, key or content of a file', () => {
    const m = machine();
    const secret = 'fake-secret-value';
    fs.mkdirSync(path.join(m.home, '.ssh'));
    fs.writeFileSync(path.join(m.home, '.ssh', 'id_ed25519'), `${secret}-key`);
    fs.mkdirSync(path.join(m.home, '.config', 'gh'), { recursive: true });
    fs.writeFileSync(path.join(m.home, '.config', 'gh', 'hosts.yml'), `oauth_token: ${secret}-gh`);
    const none = { stdout: '', stderr: '', status: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }) };
    const says = (over: Record<string, { stdout?: string; stderr?: string; status: number }>) => (program: string, args: string[]) => {
      const hit = over[`${program} ${args.join(' ')}`];
      return hit ? { stdout: '', stderr: '', ...hit } : none;
    };
    const run = says({
      'git --version': { stdout: `git version 2.51.0 (${secret})`, status: 0 },
      'claude --version': { stdout: `2.1.337 ${secret}`, status: 0 },
      'claude auth status': { stdout: `{"loggedIn": true, "email": "${secret}@example.invalid"}`, status: 0 },
      'codex --version': { stdout: 'codex-cli 0.179.0', status: 0 },
      'codex login status': { stderr: `Not logged in ${secret}`, status: 1 },
    });
    const look = (env: object = {}) => VERBS.check(m.context({ run, env: { PATH: '/usr/bin', ...env } }));
    const answer = look();
    expect(answer).toEqual({
      list: true,
      git: '2.51.0',
      node: process.versions.node,
      clients: { claude: { found: 'yes', version: '2.1.337', signed_in: 'yes' }, codex: { found: 'yes', version: '0.179.0', signed_in: 'no' }, antigravity: { found: 'no' } },
      account: os.userInfo().username,
      platform: process.platform,
      path: '/usr/bin',
      signs: { ssh_keys: 'yes', github_login: 'yes' },
    });
    const withToken = look({ CLAUDE_CODE_OAUTH_TOKEN: `${secret}-env` });
    expect(withToken).toMatchObject({ clients: { claude: { signed_in: 'unknown' } } });
    expect(JSON.stringify([answer, withToken])).not.toContain(secret);
  });

  it('CLIENT-SIGNIN-1: agy login --status answers with its exit code, and a slow one is unknown', () => {
    const m = machine();
    const person = 'fake-person@example.invalid';
    const seen = (status: number | null, over: object = {}, env: object = {}) => {
      const run = (program: string, args: string[]) => {
        if (program !== 'agy') return { stdout: '', stderr: '', status: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }) };
        if (args[0] === '--version') return { stdout: '1.6.4', stderr: '', status: 0 };
        expect(args).toEqual(['login', '--status']);
        return { stdout: `Signed in as ${person} (Google OAuth).`, stderr: '', status, ...over };
      };
      const answer = VERBS.check(m.context({ run, env: { PATH: '/usr/bin', ...env } })) as { clients: { antigravity: { signed_in: string } } };
      expect(JSON.stringify(answer)).not.toContain(person);
      return answer.clients.antigravity.signed_in;
    };
    expect(seen(0)).toBe('yes');
    expect(seen(1)).toBe('no');
    expect(seen(2)).toBe('unknown');
    expect(seen(null, { error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), signal: 'SIGTERM' })).toBe('unknown');
    // docs/machines.md: a key in a variable can work although the status command says no, so the test task decides.
    for (const env of [{ GEMINI_API_KEY: 'fake-key' }, { AGY_ADC_AUTH: 'true' }]) {
      expect(seen(1, {}, env)).toBe('unknown');
      expect(seen(0, {}, env)).toBe('yes');
    }
  });

  it('through the real entry: one answer line, and stdin that is not JSON is not repeated', async () => {
    const m = machine();
    expect(await m.ask('check')).toMatchObject([{ ok: true, node: process.versions.node, signs: { ssh_keys: 'no', github_login: 'no' } }]);
    const c = m.call('nothing');
    await c.ended;
    // panel.mjs knows a worker from before `stats` by these words.
    expect(m.answers(c.text())).toMatchObject([{ ok: false, code: 'input', why: expect.stringMatching(/^unknown verb/) }]);
  }, TEST_MS);
});

describe('stats', () => {
  it('gives load, cores, memory, disk and each run, and writes nothing: no end for a run that is gone, and a broken one hides no other', async () => {
    const m = machine();
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('commit', 'say=made', 'wait=go', 'exit=0'));
    m.procs('T-1-a1');
    await until(() => m.events('T-1-a1').includes('made'), 'the commit');
    const gone = JSON.stringify({ v: 1, run: 'T-2-a1', status: 'running', started_at: '2026-12-28T10:00:00.000Z' });
    for (const [run, text] of [['T-2-a1', gone], ['T-3-a1', '{"status":']]) {
      fs.mkdirSync(m.dir(run));
      fs.writeFileSync(path.join(m.dir(run), 'state.json'), text);
    }
    const a = await m.one('stats');
    expect(a).toMatchObject({ ok: true, platform: process.platform, load: expect.any(Number), cores: os.cpus().length, memory: { free: expect.any(Number), total: os.totalmem() }, disk: { free: expect.any(Number), total: expect.any(Number) } });
    expect(a.runs).toEqual([
      { run: 'T-1-a1', status: 'running', started_at: expect.any(String), commits: 1 },
      { run: 'T-2-a1', status: 'gone', started_at: '2026-12-28T10:00:00.000Z' },
      { run: 'T-3-a1', status: 'unreadable' },
    ]);
    expect(fs.readFileSync(path.join(m.dir('T-2-a1'), 'state.json'), 'utf8')).toBe(gone);
    expect(fs.readdirSync(m.dir('T-2-a1'))).toEqual(['state.json']);
    m.release('T-1-a1');
    await m.ended('T-1-a1');
  }, TEST_MS);

  it('panel.mjs, which shows it on the board, prints one answer from its real entry and ends', () => {
    const home = machine().home;
    const cli = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
    const env = cleanEnvNoGit({ HOME: home, USERPROFILE: home, RAVENSEAT_CLI: cli });
    for (const name of ['machines', 'going-on']) {
      const out = execFileSync(process.execPath, [path.join(path.dirname(SOURCE), 'panel.mjs'), name], { encoding: 'utf8', env, windowsHide: true });
      expect(JSON.parse(out)).toEqual({ kind: 'list', items: ['No machine is added. Add one: ravenseat machines add <name> <user@host>'] });
    }
  }, TEST_MS);

  it('no run yet, and git that fails: an empty list, and commits that are not known', async () => {
    const m = machine();
    expect(VERBS.stats(m.context())).toMatchObject({ runs: [] });
    await m.ready();
    await m.one('start', 'T-1-a1', m.input('wait=go', 'exit=0'));
    m.procs('T-1-a1');
    const git = () => ({ status: 1, out: '', err: 'broken' });
    expect(VERBS.stats(m.context({ git })).runs).toMatchObject([{ run: 'T-1-a1', status: 'running', commits: null }]);
    m.release('T-1-a1');
    await m.ended('T-1-a1');
  }, TEST_MS);
});
