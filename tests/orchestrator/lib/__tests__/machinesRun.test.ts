/* e2e-ok: runs the follower, worker.mjs, a stand-in client and git as real processes in a temporary folder; a follower that is killed, two that start at once and a client that lives on are the operating system's own behaviour */
// =============================================================
// machinesRun.test.ts: a task on another machine (MACH-RUN-1), hooks-examples/machines/launch.mjs and control.mjs.
//
// The acceptance criteria and the failure paths of the mission are the names of the tests. The other machine is a folder on this
// one: the link starts worker.mjs as ssh would, one process per call, and can be cut, away or changed by a file. No SSH and no
// network. The client is a script that does the steps in its mission. Stop needs a process group, which Windows does not have,
// so there the link does what the worker does on the other systems.
// =============================================================
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanGitEnv, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { type Kept, endKept, keep } from '../../__tests__/helpers/endKept';
import { RESULT, project, registerTempCleanup, task } from '../../__tests__/helpers/queueAttemptProject';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const MACHINES = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'hooks-examples', 'machines');
const CLI = path.join(ORCH, 'queue.mjs');
const CR = createRequire(import.meta.url)(path.join(ORCH, 'lib', 'clientRunner.js'));
const CEILING_MS = 60_000;
const TEST_MS = 120_000;
const DONE = 'RESULT status=DONE branch=queue/T-1 commits=1 gates=TARGETED\n\nIt is made: æøå.\n';

type Obj = Record<string, any>;
type Mod = Record<string, (...args: any[]) => any>;
let L: Mod;
let C: Mod;
let makeLink: (box: string) => (name: string) => Obj | null;
let shared: string;
const cliBefore = process.env.RAVENSEAT_CLI;

const temps: string[] = [];
const temp = (prefix: string) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

/**
 * Loaded into each worker process. While the file `full` is in the box, state.json cannot be written, as on a full disk.
 */
const FULL = `
const fs = require('node:fs');
const path = require('node:path');
const open = fs.openSync;
fs.openSync = (file, ...a) => {
  if (/state\\.json\\.\\d+\\.tmp$/.test(String(file)) && fs.existsSync(path.join(process.env.HOME, 'full'))) throw Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' });
  return open(file, ...a);
};
`;

/**
 * The link. Files in the box steer it: `away` (no answer), `no-fetch` (it answers, but git finds no repo there), `changed` (another host key), `drops` (how many times `read` loses its
 * connection after an answer), `hold-start` (the start goes out first when the file is gone) and `hold-stop` (the answer to a stop
 * comes first when the file is gone).
 * Everything that is sent is a line in calls.jsonl.
 */
const LINK = `
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const WORKER = ['.ravenseat-worker', 'main1', 'worker.mjs'];
/** When a process started (epoch ms), NaN when that is not known. In a process of its own: the tests run side by side, and the look takes a second. */
const START = ${JSON.stringify(`console.log(require(${JSON.stringify(path.join(ORCH, 'lib', 'pidIdentity.js'))}).osStartMs(Number(process.argv[1])))`)};
const startOf = (pid) => new Promise((resolve) => execFile(process.execPath, ['-e', START, String(pid)], { windowsHide: true }, (e, out) => resolve(e ? NaN : Number(out))));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const linkOf = (box) => (name) => {
  if (name !== 'box1') return null;
  const has = (f) => fs.existsSync(path.join(box, f));
  const self = path.join(box, ...WORKER);
  const down = () =>
    has('changed') ? { ok: false, code: 'identity-changed', why: 'box1 has another host key than before' } : has('away') ? { ok: false, code: 'unreachable', why: 'box1 does not answer' } : null;
  const verb1 = (verb, run, input, { onAnswer, signal } = {}) =>
    new Promise((resolve) => {
      if (down()) return resolve(down());
      const child = spawn(process.execPath, [self, verb, ...(run ? [run] : [])], { env: { ...process.env, HOME: box, NODE_OPTIONS: '--require "' + path.join(box, 'full.cjs').replaceAll('\\\\', '/') + '"' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let last = { ok: false, code: 'no-answer', why: 'box1 gave no answer' };
      let rest = '';
      const cut = (r) => { last = r; child.kill('SIGKILL'); clearInterval(look); resolve(r); };
      const look = setInterval(() => {
        if (signal?.aborted) cut({ ok: false, code: 'stopped', why: 'it was stopped' });
        else if (down()) cut(down());
      }, 20);
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(input));
      child.stdout.setEncoding('utf8').on('data', (d) => {
        const lines = (rest + d).split('\\n');
        rest = lines.pop();
        for (const l of lines) {
          last = JSON.parse(l.slice(5));
          onAnswer?.(last);
          const left = verb === 'read' && last.data ? Number(readJson(path.join(box, 'drops')) ?? 0) : 0;
          if (left > 0) {
            fs.writeFileSync(path.join(box, 'drops'), String(left - 1));
            return cut({ ok: false, code: 'unreachable', why: 'the connection to box1 was lost' });
          }
        }
      });
      child.on('close', () => { clearInterval(look); resolve(last); });
    });
  /** The worker's stop for Windows: notes the stop, ends the client, and waits for the supervisor to write the end. */
  const stopHere = async (run) => {
    const dir = path.join(path.dirname(self), 'runs', run);
    const s = await verb1('state', run, {});
    if (!s.ok || s.state.status === 'ended') return s;
    if (s.state.status === 'waiting') return verb1('stop', run, {});
    fs.writeFileSync(path.join(dir, 'stop'), '');
    const client = readJson(path.join(dir, 'procs.json'))?.client;
    for (let start = NaN; ; ) {
      // The client can have ended while its work is committed, and its number can be another program's then. born: "from-to", the moments around its start.
      if (client && Number.isNaN(start)) {
        start = await startOf(client.pid);
        if (start <= Number(client.born.split('-')[1]) + 2000) try { process.kill(client.pid, 'SIGKILL'); } catch {}
      }
      const now = await verb1('state', run, {});
      if (!now.ok || now.state.status === 'ended') return now;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return {
    name,
    dir: path.join(box, '.ravenseat', 'machines', name),
    link: { name, main: 'main1' },
    remote: (repo) => (fs.appendFileSync(path.join(box, 'remotes.jsonl'), '{}\\n'), has('away') || has('no-fetch') ? path.join(box, 'nowhere') : repo),
    gitEnv: {},
    async run(verb, run, input = {}, o = {}) {
      fs.appendFileSync(path.join(box, 'calls.jsonl'), JSON.stringify({ verb, run, input }) + '\\n');
      if (verb === 'check') return down() ?? { ok: true, list: !has('old'), git: '2.40.0', clients: { claude: { found: 'yes', version: '2.0.0', signed_in: 'yes' }, codex: { found: 'no' } } };
      const held = async (f) => { while (has(f)) await new Promise((r) => setTimeout(r, 20)); };
      if (verb === 'stop') {
        const r = process.platform === 'win32' ? (down() ?? (await stopHere(run))) : await verb1(verb, run, input, o);
        await held('hold-stop');
        return r;
      }
      if (verb === 'start') await held('hold-start');
      // The client over there is ours, whatever the command is.
      const ours = (x) => ({ ...x, program: process.execPath, args: [path.join(box, 'client.cjs'), ...x.args] });
      if (!input.add) return verb1(verb, run, verb === 'start' ? ours(input) : input, o);
      const lost = { ok: false, code: 'unreachable', why: 'the connection to box1 was lost' };
      if (has('cut-before')) return lost; // the list never got there
      // Once: only the first is taken (half-taken), or all are and only the first has an answer (half-said).
      const once = (f) => has(f) && (fs.rmSync(path.join(box, f)), true);
      const r = await verb1(verb, run, { add: (once('half-taken') ? input.add.slice(0, 1) : input.add).map(ours) }, o);
      if (once('half-said')) r.added = Object.fromEntries(Object.entries(r.added).slice(0, 1));
      return has('cut-after') ? lost : r; // it did, and the answer did not come back
    },
  };
};
`;

/**
 * The client. A step a line on stdin: say <text>, big <kilobytes>, wait <file in the box>, write <file>, commit <file>, detach
 * (leaves the branch), branch <name>, report [text], success, codex <final message, | for a line break> (the events of
 * a Codex run that went well), exit <code>. It notes each start and what it was called with.
 */
const CLIENT = `
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const at = (f) => path.join(__dirname, f);
const out = (o) => fs.writeSync(1, JSON.stringify(o) + '\\n');
const [variable, ...args] = process.argv.slice(2);
fs.appendFileSync(at('starts.jsonl'), JSON.stringify({ variable, args }) + '\\n');
const steps = fs.readFileSync(0, 'utf8').split('\\n').filter(Boolean);
(async () => {
  out({ type: 'system', subtype: 'init', session_id: 's-1', model: 'claude-test' });
  for (const s of steps) {
    const what = s.split(' ')[0];
    const value = s.slice(what.length + 1);
    if (what === 'say') out({ type: 'assistant', message: { content: [{ type: 'text', text: value }] } });
    if (what === 'big') out({ type: 'assistant', message: { content: [{ type: 'text', text: 'å'.repeat(Number(value) * 512) }] } });
    if (what === 'wait') while (!fs.existsSync(at(value))) await new Promise((r) => setTimeout(r, 20));
    if (what === 'write' || what === 'commit') fs.writeFileSync(value, 'made there');
    if (what === 'commit') { cp.execFileSync('git', ['add', '-A'], { windowsHide: true }); cp.execFileSync('git', ['commit', '-q', '-m', 'work ' + value], { windowsHide: true }); }
    if (what === 'branch') cp.execFileSync('git', ['checkout', '-q', '-b', value], { windowsHide: true });
    if (what === 'detach') cp.execFileSync('git', ['checkout', '-q', '--detach'], { windowsHide: true });
    if (what === 'report') fs.writeFileSync(variable.slice('RVS_REPORT_FILE='.length), value || ${JSON.stringify(DONE)});
    if (what === 'success') out({ type: 'result', subtype: 'success', is_error: false, result: 'It is made.', session_id: 's-1' });
    if (what === 'codex') {
      const item = { type: 'agent_message', text: value.replaceAll('|', '\\n') };
      for (const e of [{ type: 'thread.started', thread_id: 's-1' }, { type: 'turn.started' }, { type: 'item.completed', item }, { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }]) out(e);
    }
    if (what === 'exit') process.exit(Number(value));
  }
})();
`;

/** The follower as its own process, with the link above. */
const HARNESS = `
import fs from 'node:fs';
import path from 'node:path';
import { follow, followAll } from ${JSON.stringify(pathToFileURL(path.join(MACHINES, 'launch.mjs')).href)};
import { linkOf } from './link.mjs';
const [box, start] = process.argv.slice(2);
const o = JSON.parse(fs.readFileSync(path.join(box, 'follow.json'), 'utf8'));
(o.all ? followAll : follow)(start, { ...o, linkOf: linkOf(box) }).then((r) => process.exit(r?.followed ? 7 : 0), (e) => { fs.appendFileSync(path.join(box, 'errors.txt'), e.stack + '\\n'); process.exit(1); });
`;

beforeAll(async () => {
  process.env.RAVENSEAT_CLI = CLI;
  shared = temp('mrun-');
  fs.writeFileSync(path.join(shared, 'link.mjs'), LINK);
  fs.writeFileSync(path.join(shared, 'harness.mjs'), HARNESS);
  makeLink = (await import(/* @vite-ignore */ pathToFileURL(path.join(shared, 'link.mjs')).href)).linkOf;
  L = (await import('../../../../plugin/docs/queue/hooks-examples/machines/launch.mjs')) as unknown as Mod;
  C = (await import('../../../../plugin/docs/queue/hooks-examples/machines/control.mjs')) as unknown as Mod;
});

registerTempCleanup();
const worlds: ReturnType<typeof world>[] = [];
afterAll(() => {
  for (const w of worlds) w.endAll(); // here, since the tests run side by side: most of their time is waiting
  if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
  else process.env.RAVENSEAT_CLI = cliBefore;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function until<T>(look: () => T, what: string | (() => string)): Promise<NonNullable<T>> {
  for (const stop = Date.now() + CEILING_MS; Date.now() < stop; await new Promise((r) => setTimeout(r, 25))) {
    const v = look();
    if (v) return v;
  }
  throw new Error(`waited too long for: ${typeof what === 'string' ? what : what()}`);
}
const readJson = (file: string): Obj | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // not there, or half written: the caller looks again
  }
};
const linesOf = (file: string): Obj[] =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

/** A project with a task's worktree, a queue where the attempt is open, and another machine. */
function world(steps: string[], { files = {}, follow = {}, look = 100 }: { files?: Record<string, string>; follow?: Obj; look?: number } = {}) {
  const box = temp('mrun-');
  const at = (...p: string[]) => path.join(box, ...p);
  const root = at('project');
  const worktree = at('trees', 'wt1');
  copyRepoWithWorktree(root, worktree, {
    files: { 'README.md': 'start\n', ...files },
    gitConfig: { 'user.name': 'Main User', 'user.email': 'main@example.invalid', 'commit.gpgsign': 'false' },
    extraBranch: { name: 'queue/T-1', files: { 'round1.txt': 'one\n' }, message: 'round 1' },
  });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv(), windowsHide: true }).trim();
  const sent = git(worktree, 'rev-parse', 'HEAD');

  const workerRoot = at('.ravenseat-worker', 'main1');
  fs.mkdirSync(workerRoot, { recursive: true });
  fs.copyFileSync(path.join(MACHINES, 'worker.mjs'), path.join(workerRoot, 'worker.mjs'));
  fs.writeFileSync(at('client.cjs'), CLIENT);
  fs.writeFileSync(at('full.cjs'), FULL);
  const machineDir = at('.ravenseat', 'machines', 'box1');
  fs.mkdirSync(machineDir, { recursive: true });
  const times = { poll: 50, pause: 50, pauseMax: 200, stopTry: 1500, sendTry: 1500, look, beatWait: 100, wait: 200, pick: 100 };
  fs.writeFileSync(at('follow.json'), JSON.stringify({ times, ...follow }));

  const report = at('scratch', 'T-1', 'track-result.md');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(at('mission.md'), `${steps.join('\n')}\n`);
  const payload: Obj = {
    schema: 'ravenseat.launch.v1',
    role: 'track',
    mode: 'local',
    machine: 'box1',
    task_id: 'T-1',
    track_id: 'T-1',
    attempt_id: 'a1',
    class: 'K',
    client: 'claude',
    root,
    worktree,
    branch: 'queue/T-1',
    base_branch: 'main',
    prompt_file: at('mission.md'),
    report_file: report,
    output_file: null,
    model: null,
    effort: null,
  };
  const launchJson = at('launch.json');
  const f = CR.runFiles(report, 'a1') as { start: string; events: string; beat: string; stop: string; finish: string };
  const remote = path.join(path.dirname(f.start), 'run-remote-a1.json');

  const data = at('data');
  const launched: Obj = {};
  const queue = (state = 'running') => ({ tasks: [{ id: 'T-1', class: 'K', attempts: [{ id: 'a1', state, launched: { report_file: report, machine: 'box1', at: new Date().toISOString(), ...launched } }] }] });
  const setQueue = (state: string) => seedQueue(data, { after: (q) => (q.tasks = queue(state).tasks) });
  setQueue('running');

  const mine: ChildProcess[] = [];
  const startFollower = (start: string) => {
    const child = spawn(process.execPath, [path.join(shared, 'harness.mjs'), box, start], { env: cleanEnvNoGit({ RAVENSEAT_CLI: CLI, QUEUE_FOLDER: data }), detached: true, windowsHide: true, stdio: 'ignore' });
    mine.push(child);
    return child;
  };
  const linkOf = makeLink(box);
  const launch = async (over: Obj = {}, o: Obj = {}) => {
    fs.writeFileSync(launchJson, JSON.stringify({ ...payload, ...over }));
    const r = await L.launchFile(launchJson, { linkOf, readyOf: () => ({ clients: ['claude'] }), startFollower, limitMs: 40_000, ...o });
    Object.assign(launched, { pid: r.pid, heartbeat_file: r.heartbeat_file });
    return r;
  };
  const printed: string[] = [];
  const errors: string[] = [];
  const control = (o: Obj = {}) => ({ home: box, root, startFollower, linkOf, readQueue: () => queue('ended'), times: { beatWait: 100 }, print: (t: string) => printed.push(t), printError: (t: string) => errors.push(t), ...o });
  const put = (name: string, text = '') => fs.writeFileSync(at(name), text);
  const drop = (name: string) => fs.rmSync(at(name), { force: true });
  const calls = () => linesOf(at('calls.jsonl'));
  const starts = () => (fs.existsSync(at('starts.jsonl')) ? linesOf(at('starts.jsonl')) : []);
  // As the queue does it: a finish file counts when the process that wrote it has ended.
  const finished = () => until(() => mine.every((c) => c.exitCode !== null || c.signalCode !== null) && readJson(f.finish), `the finish file (${fs.existsSync(at('errors.txt')) ? fs.readFileSync(at('errors.txt'), 'utf8') : 'no error said'})`);
  /** The machine is free: the follower has done all of its work. */
  const free = () => until(() => !fs.existsSync(path.join(machineDir, 'run.json')), 'the machine to be free');
  const gone = (child: ChildProcess) => until(() => child.exitCode !== null || child.signalCode !== null, 'the end of the follower');
  const endAll = () => {
    for (const c of mine) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    const runs = path.join(workerRoot, 'runs');
    const kept: Kept = new Map();
    for (const r of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
      const file = path.join(runs, r, 'procs.json');
      const p = readJson(file);
      const ended = readJson(path.join(runs, r, 'state.json'))?.status === 'ended';
      for (const pid of ended ? [] : [p?.client?.pid, p?.supervisor?.pid]) if (pid) keep(kept, file, pid);
    }
    endKept(kept);
  };
  const w = { box, at, root, worktree, git, sent, report, f, remote, machineDir, workerRoot, payload, queue, setQueue, mine, startFollower, launch, printed, errors, control, put, drop, calls, starts, finished, free, gone, endAll };
  worlds.push(w);
  return w;
}
const tip = (w: ReturnType<typeof world>) => w.git(w.worktree, 'rev-parse', 'queue/T-1');
const REAL_LOOK = 30_000;
const DISCARD = 'ravenseat machines sync T-1 --discard';
const runThere = (w: ReturnType<typeof world>) => path.join(w.workerRoot, 'runs', 'T-1-a1');
const contacted = (w: ReturnType<typeof world>) => until(() => w.starts().length > 0 && readJson(w.remote)?.started_at, 'the client over there');
const texts = (w: ReturnType<typeof world>) => linesOf(path.join(path.dirname(w.f.start), 'run-output-a1.jsonl')).map((e) => e.message?.content[0].text ?? e.type);

describe.concurrent('a task on another machine', { timeout: TEST_MS }, () => {
  it('a task sent with a fake link ends with its commits on the local branch, its report at the report path and a finish file that says done', async () => {
    const w = world(['say hello', 'commit made.txt', 'report', 'success']);
    const r = await w.launch();
    expect(r).toEqual({ pid: w.mine[0].pid, heartbeat_file: w.f.beat, note: 'on box1' });
    expect(await w.finished()).toMatchObject({ done: true, outcome: 'done', commits: 1, report_status: 'DONE', client: 'claude', task_id: 'T-1', attempt_id: 'a1' });
    expect(w.git(w.worktree, 'log', '-1', '--format=%s %an', 'queue/T-1')).toBe('work made.txt Main User');
    expect(fs.readFileSync(path.join(w.worktree, 'made.txt'), 'utf8')).toBe('made there');
    expect(fs.readFileSync(w.report, 'utf8')).toBe(DONE);
    await w.free();
    expect(fs.readdirSync(path.join(w.workerRoot, 'runs'))).toEqual([]);
    const [{ variable, args }] = w.starts();
    expect(variable).toMatch(/^RVS_REPORT_FILE=.*T-1-a1\/report\.md$/);
    expect(args).toContain('--dangerously-skip-permissions');
  });

  it('while the connection is down, the queue shows the run as alive and status shows the time of last contact', async () => {
    const w = world(['say one', 'wait go', 'commit made.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    w.put('away');
    const tried = w.calls().length;
    await until(() => w.calls().length > tried + 2, 'some tries to connect');
    expect(CR.builderRuns(w.queue())).toMatchObject([{ id: 'T-1', state: 'live', machine: 'box1' }]);
    expect(await C.status([], w.control())).toBe(0);
    const at = readJson(w.remote)?.contact_at;
    expect(at).toMatch(/^\d{4}-/);
    expect(w.printed.join('\n')).toContain(`T-1 on box1: running`);
    expect(w.printed.join('\n')).toContain(`(${at})`);
    w.put('go');
    w.drop('away');
    expect(await w.finished()).toMatchObject({ outcome: 'done' });
  });

  it('status says NO CONTACT when the machine has not answered for five minutes, and prints no control character', async () => {
    const w = world(['wait go']);
    await w.launch();
    await contacted(w);
    w.put('away');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    const state = readJson(w.remote) as Obj;
    fs.writeFileSync(w.remote, JSON.stringify({ ...state, home: 'not-home', contact_at: new Date(Date.now() - 6 * 60_000).toISOString() }));
    await C.status([], w.control());
    expect(w.printed.join('\n')).toMatch(/NOT followed, NO CONTACT, last contact 6 min ago/);
    expect(L.plain('a\u001b[2Jb\tc\nd\u0007\u009b\r')).toBe('a[2Jb\tc\nd');
  });

  it('sync after a killed follower brings the same run home, and the client was started once', async () => {
    const w = world(['say one', 'wait go', 'say two', 'commit made.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('one'), 'the first event');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    w.put('go');
    expect(await C.sync([], w.control())).toBe(0);
    expect(await w.finished()).toMatchObject({ outcome: 'done', attempt_id: 'a1', commits: 1 });
    await w.free();
    expect(w.starts()).toHaveLength(1);
    expect(texts(w)).toEqual(['system', 'one', 'two', 'result']);
    expect(w.printed).toEqual(['T-1 on box1: ended (done), 1 commit came home to queue/T-1, and the machine is free. The task is ready for review. Next: ravenseat receive T-1']);
  });

  it('sync says so when the run ended without a new commit, and does not call the task ready', async () => {
    const w = world(['say one', 'wait go', 'report', 'success']);
    await w.launch();
    await contacted(w);
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    w.put('go');
    expect(await C.sync([], w.control())).toBe(0);
    expect(w.printed).toEqual(['T-1 on box1: ended (no-commit), no new commits came home to queue/T-1, and the machine is free.']);
  });

  it('sync says so when the work could not be fetched, and the next sync brings it home', async () => {
    const w = world(['say one', 'wait go', 'commit made.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    w.put('no-fetch');
    w.put('go');
    await C.sync([], w.control());
    expect(w.printed).toHaveLength(1);
    expect(w.printed[0]).toMatch(/^T-1 on box1: not home, no new commits on queue\/T-1, last contact .*: the work could not be fetched: .*Next: ravenseat machines sync T-1$/s);
    expect(w.printed[0]).not.toMatch(/came home|ready for review/);
    expect(tip(w)).toBe(w.sent);
    w.drop('no-fetch');
    w.printed.length = 0;
    await C.sync([], w.control());
    expect(w.printed.join('\n')).toContain('1 commit came home to queue/T-1');
  });

  it.each([
    ['more than one', { commits: 2 }, { home: 'home' }, '2 commits came home to b'],
    ['a count git could not give', { commits: null }, { home: 'home' }, 'the work came home to b, but its commits could not be counted'],
    ['refused work, with commits made here', { commits: 2 }, { home: 'refused' }, 'nothing came home to b'],
    ['an attempt that was closed here', { commits: 0 }, { home: 'closed' }, 'nothing came home to b'],
    ['a client that never started', { commits: null }, { home: 'none' }, 'nothing came home to b'],
    ['files that are gone', null, null, 'it is not known what came home to b'],
  ])('what came home in words: %s', (_what, finish, state, text) => {
    expect(C.cameHome(finish, state, 'b')).toBe(text);
  });

  it('stop ends the remote client, and work it had committed comes home', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    expect(await C.stop(['T-1'], w.control())).toBe(0);
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'stopped', commits: 1 });
    expect(w.git(w.worktree, 'log', '-1', '--format=%s', 'queue/T-1')).toBe('work made.txt');
    expect(w.printed.join('\n')).toContain('T-1 on box1: ended (stopped), 1 commit(s) came home');
    await w.free();
  });

  it("only the task's start commit and its history are pushed, to one branch, and no login, token or remote URL is in what is sent", async () => {
    const w = world(['wait go', 'success']);
    w.git(w.root, 'tag', '-a', 'v1', '-m', 'first', w.sent);
    w.git(w.root, 'config', 'push.followTags', 'true');
    w.git(w.root, 'config', 'remote.origin.url', 'https://someone:fake-token-1@example.invalid/project.git');
    w.git(w.root, 'config', 'http.https://example.invalid/.extraheader', 'fake-token-2');
    fs.writeFileSync(path.join(w.root, 'secret.txt'), 'fake-token-3');
    w.git(w.root, 'add', 'secret.txt');
    w.git(w.root, 'commit', '-q', '-m', 'not of this task');
    const other = w.git(w.root, 'rev-parse', 'HEAD');
    // A hook of the project would run here with the project's own rights, and could stop or change what is sent.
    fs.writeFileSync(path.join(w.root, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await w.launch();
    await contacted(w);
    const repo = readJson(w.remote)?.repo as string;
    expect(w.git(repo, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(`refs/heads/queue/T-1 ${w.sent}`);
    expect(w.git(repo, 'rev-list', '--all', '--count')).toBe('2');
    expect(() => w.git(repo, 'cat-file', '-e', other)).toThrow();
    const all = [JSON.stringify(w.calls()), fs.readFileSync(path.join(repo, 'config'), 'utf8'), JSON.stringify(w.starts())].join('\n');
    expect(all).not.toMatch(/fake-token|example\.invalid\/project|https?:/);
    expect(all).not.toContain(JSON.stringify(w.root).slice(1, -1));
    w.put('go');
    await w.finished();
  });

  it('a connection that drops three times loses no event and repeats none, and the run is done', async () => {
    const w = world(['say one', 'big 200', 'say two', 'commit made.txt', 'report', 'success']);
    w.put('drops', '3');
    await w.launch();
    expect(await w.finished()).toMatchObject({ outcome: 'done' });
    expect(fs.readFileSync(w.at('drops'), 'utf8')).toBe('0');
    expect(texts(w).map((t: string) => (t.length > 1000 ? t.length : t))).toEqual(['system', 'one', 200 * 512, 'two', 'result']);
  });

  it('two syncs at once give one follower', async () => {
    const w = world(['say one', 'wait go', 'success']);
    await w.launch();
    await contacted(w);
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    const both = [w.startFollower(w.f.start), w.startFollower(w.f.start), w.startFollower(w.f.start)];
    await until(() => both.filter((c) => c.exitCode === 7).length === 2, 'two of the three to leave it to the first');
    expect(both.filter((c) => c.exitCode === null)).toHaveLength(1);
    w.put('go');
    await w.finished();
    expect(w.starts()).toHaveLength(1);
  });

  it('a host key that changed during a run stops the tries: the work is not home, and it says why', async () => {
    const w = world(['say one', 'wait go', 'commit made.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    w.put('changed');
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'not-home', error_tail: expect.stringContaining('another host key') });
    await w.gone(w.mine[0]);
    const tries = w.calls().length;
    await C.sync([], w.control({ quiet: true })); // tried just now, so the timer leaves it
    expect(w.calls()).toHaveLength(tries);
    expect([w.printed, w.errors]).toEqual([[], []]);
    w.drop('changed');
    w.put('go');
    expect(await C.sync(['T-1'], w.control())).toBe(0);
    expect(await until(() => readJson(w.f.finish)?.outcome === 'done' && readJson(w.f.finish), 'done')).toMatchObject({ commits: 1 });
    expect(w.starts()).toHaveLength(1);
  });

  it('a stop while the machine is away is shown as not confirmed, and sync repeats it', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.put('away');
    expect(await C.stop(['T-1'], w.control())).toBe(1);
    expect(w.printed.join('\n')).toMatch(/the stop is not confirmed.*Next: ravenseat machines sync T-1/);
    await w.gone(w.mine[0]);
    w.printed.length = 0;
    await C.status([], w.control());
    expect(w.printed.join('\n')).toContain('the stop is not confirmed');
    w.drop('away');
    expect(await C.sync([], w.control())).toBe(0);
    expect(await until(() => readJson(w.f.finish)?.outcome === 'stopped' && readJson(w.f.finish), 'stopped')).toMatchObject({ commits: 1 });
    await w.free();
  });

  it('work that is refused on arrival leaves the branch as it was, and stays on the worker', async () => {
    const w = world(['say one', 'wait go', 'report', 'success']);
    await w.launch();
    await contacted(w);
    // The branch over there gets a commit that has nothing to do with ours.
    const tree = path.join(w.workerRoot, 'runs', 'T-1-a1', 'tree');
    const strange = w.git(tree, '-c', 'user.name=X', '-c', 'user.email=x@example.invalid', 'commit-tree', '-m', 'strange', w.git(tree, 'rev-parse', 'HEAD^{tree}'));
    w.git(tree, 'update-ref', 'refs/heads/queue/T-1', strange);
    w.put('go');
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'refused-work' });
    expect(tip(w)).toBe(w.sent);
    expect(fs.existsSync(w.report)).toBe(false);
    await w.free();
    expect(fs.existsSync(path.join(w.workerRoot, 'runs', 'T-1-a1'))).toBe(true);
  });

  it('an attempt that was closed here in the meantime gets nothing into its branch', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.setQueue('ended');
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'stopped' });
    expect(tip(w)).toBe(w.sent);
    await w.free();
    expect(fs.existsSync(path.join(w.workerRoot, 'runs', 'T-1-a1'))).toBe(true);
  });

  it('a queue that cannot be read brings nothing home, and a later sync does', async () => {
    const w = world(['say one', 'wait go', 'commit made.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    fs.writeFileSync(w.at('data', 'queue.json'), '{');
    w.put('go');
    expect(await w.finished()).toMatchObject({ outcome: 'not-home' });
    expect(tip(w)).toBe(w.sent);
    await w.gone(w.mine[0]);
    w.setQueue('running');
    await C.sync([], w.control());
    await w.free();
    expect(readJson(w.f.finish)).toMatchObject({ outcome: 'done', commits: 1 });
  });

  it('a client that writes more events than the limit is stopped, and what it committed comes home', async () => {
    const w = world(['commit made.txt', 'big 100', 'big 1500', 'big 1500', 'wait never'], { follow: { eventsMax: 1024 * 1024 } });
    await w.launch();
    expect(await w.finished()).toMatchObject({ outcome: 'stopped', commits: 1, error_tail: expect.stringContaining('more than 1 MB of events') });
    expect(fs.statSync(path.join(path.dirname(w.f.start), 'run-output-a1.jsonl')).size).toBeLessThanOrEqual(1024 * 1024);
  });

  it('a run that goes on past the time limit is stopped, and what it committed comes home', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    fs.writeFileSync(w.remote, JSON.stringify({ ...readJson(w.remote), started_at: new Date(Date.now() - 5 * 3_600_000).toISOString() }));
    await C.sync([], w.control());
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'timed-out', commits: 1 });
  });

  it.each(['a stop', 'a closed attempt'])('past the time limit the follower of a machine that is away waits on, and %s ends it', async (how) => {
    const w = world(['commit made.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    fs.writeFileSync(w.remote, JSON.stringify({ ...readJson(w.remote), started_at: new Date(Date.now() - 5 * 3_600_000).toISOString() }));
    w.put('away');
    const follower = w.startFollower(w.f.start);
    await until(() => readJson(w.remote)?.stop === 'asked', 'the stop at the time limit');
    await new Promise((r) => setTimeout(r, 3000)); // twice as long as a stop from the owner is tried
    expect(follower.exitCode).toBeNull();
    if (how === 'a closed attempt') w.setQueue('ended');
    else expect(await C.stop(['T-1'], w.control({ times: { beatWait: 100, stop: 20_000 } }))).toBe(1);
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'not-home', error_tail: expect.stringContaining('the stop is not confirmed') });
    if (how === 'a closed attempt') return;
    w.drop('away');
    expect(await C.sync([], w.control())).toBe(0);
    expect(await until(() => readJson(w.f.finish)?.outcome === 'stopped' && readJson(w.f.finish), 'stopped')).toMatchObject({ commits: 1 });
    await w.free();
  });

  it('work that was not committed after a clean run stays on the worker', async () => {
    const w = world(['write left.txt', 'report', 'success']);
    await w.launch();
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'no-commit', uncommitted: true });
    await w.free();
    expect(fs.existsSync(path.join(w.workerRoot, 'runs', 'T-1-a1', 'tree', 'left.txt'))).toBe(true);
  });

  it.each([
    ['after a commit', ['commit made.txt', 'write left.txt', 'report', 'success'], { outcome: 'done', commits: 1 }],
    ['when the end has a problem', ['commit made.txt', 'detach', 'commit away.txt', 'write left.txt', 'exit 1'], { outcome: 'crashed', commits: 1, error_tail: expect.stringContaining('not on the branch') }],
    ['when the only commit is not on the branch', ['detach', 'commit away.txt', 'write left.txt', 'exit 1'], { outcome: 'crashed', commits: 0, error_tail: expect.stringContaining('not on the branch') }],
  ])('files that were not committed stay on the worker %s, and the reason, the report and --discard say so', async (_when, steps, end) => {
    const w = world(steps);
    await w.launch();
    expect(await w.finished()).toMatchObject(end);
    await w.free();
    expect(fs.existsSync(path.join(runThere(w), 'tree', 'left.txt'))).toBe(true);
    const left = `files that were not committed are left on box1 (to throw them away: ${DISCARD})`;
    expect(readJson(w.remote)?.why).toContain(left);
    const [result, ...rest] = DONE.split('\n');
    if (steps.includes('report')) expect(fs.readFileSync(w.report, 'utf8')).toBe([result, '', `Note: ${left}`, ...rest].join('\n'));

    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(0);
    const said = w.printed.join('\n');
    if (end.outcome === 'done') expect(said).toContain('its commits (they are here too)');
    else {
      expect(said).toContain('the worktree is not on the branch of the task');
      expect(said).toContain('there may be commits there that are NOT here');
      expect(said).not.toContain('they are here too');
    }
  });

  it('a report without a RESULT line gets the line about files that are left at its top', async () => {
    const w = world(['commit made.txt', 'write left.txt', 'report Only words.', 'success']);
    await w.launch();
    await w.finished();
    await w.free();
    expect(fs.readFileSync(w.report, 'utf8')).toBe(`Note: files that were not committed are left on box1 (to throw them away: ${DISCARD})\n\nOnly words.`);
  });

  it('the saved report names commits that are not on the task\'s branch, and says that the run is left', async () => {
    const w = world(['commit made.txt', 'detach', 'commit away.txt', 'report', 'success']);
    await w.launch();
    expect(await w.finished()).toMatchObject({ outcome: 'done', commits: 1 });
    await w.free();
    const left = `commits that are not on the task's branch: no branch (1); the run is left on box1 (to throw it away: ${DISCARD})`;
    const [result, ...rest] = DONE.split('\n');
    expect(fs.readFileSync(w.report, 'utf8')).toBe([result, '', `Note: ${left}`, ...rest].join('\n'));
    expect(readJson(w.remote)?.why).toBe(left);
    expect(fs.existsSync(runThere(w))).toBe(true);
  });

  /** Codex gives its final message, and Claude Code does not. The link's own check has no Codex. */
  const launchCodex = (w: ReturnType<typeof world>) => {
    const linkOf = (name: string) => {
      const link = makeLink(w.box)(name) as Obj;
      const check = { ok: true, git: '2.40.0', clients: { codex: { found: 'yes', signed_in: 'yes' } } };
      return { ...link, run: (verb: string, ...a: unknown[]) => (verb === 'check' ? check : link.run(verb, ...a)) };
    };
    return w.launch({ client: 'codex' }, { linkOf, readyOf: () => ({ clients: ['codex'] }) });
  };

  it.each([
    ['first', 'RESULT status=DONE commits=1|All is made.', (note: string) => `RESULT status=DONE commits=1\n\nNote: ${note}\nAll is made.`],
    ['last', 'All is made.|RESULT status=DONE commits=1', (note: string) => `RESULT status=DONE commits=1\n\nAll is made.\n\nNote: ${note}`],
  ])('without a report file the note is in the final message that is saved as the report, with the RESULT line %s', async (_where, message, saved) => {
    const w = world(['commit made.txt', 'detach', 'commit away.txt', `codex ${message}`]);
    await launchCodex(w);
    expect(await w.finished()).toMatchObject({ outcome: 'done', report_status: 'DONE' });
    await w.free();
    const left = `commits that are not on the task's branch: no branch (1); the run is left on box1 (to throw it away: ${DISCARD})`;
    expect(fs.readFileSync(w.report, 'utf8').trim()).toBe(saved(left));
  });

  it('a final message without a RESULT line is no report, also when work is left there', async () => {
    const w = world(['commit made.txt', 'write left.txt', 'codex All is made.']);
    await launchCodex(w);
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'no-report' });
    expect(fs.existsSync(w.report)).toBe(false);
  });

  it('--discard of a run with only stray commits says which are thrown away, and that a branch stays in the repo there', async () => {
    const w = world(['commit made.txt', 'branch side', 'commit side.txt', 'detach', 'commit away.txt', 'report', 'success']);
    await w.launch();
    await w.finished();
    await w.free();
    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(0);
    expect(w.printed[0]).toMatch(
      /: throwing away commits that are not on the task's branch: no branch \(2\), its commits \(they are here too\), its report and its log\. NOT thrown away, it stays in the project's repo there: side \(1\)\.$/,
    );
    expect(w.printed[0]).not.toContain('files');
    expect(w.git(path.join(w.workerRoot, 'repos', fs.readdirSync(path.join(w.workerRoot, 'repos'))[0]), 'branch', '--list', 'side')).toContain('side');
  });

  it.each([['sync'], ['stop']])('a full disk over there when the client ends: status and %s name it and do not say running, and the run comes home when there is space', async (verb) => {
    const w = world(['commit made.txt', 'say ready', 'wait go', 'report', 'success']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.put('full');
    if (verb === 'sync') w.put('go');
    else expect(await C.stop(['T-1'], w.control())).toBe(1);
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'not-home', error_tail: expect.stringContaining('the disk there is full') });
    if (verb === 'stop') expect(w.printed.at(-1)).toMatch(/it is stopped, but its work is not home yet \(the disk there is full/);
    await C.status([], w.control());
    expect(w.printed.at(-1)).toMatch(/^T-1 on box1: not home, last contact .*the disk there is full.*Its client has ended.*Make space on that machine/);
    expect(await C.sync([], w.control())).toBe(0);
    expect(w.printed.at(-1)).toMatch(/^T-1 on box1: not home, .*the disk there is full/);
    expect(w.printed.join('\n')).not.toMatch(/running|may still run/);
    expect(fs.existsSync(path.join(runThere(w), 'tree', 'made.txt'))).toBe(true);

    w.drop('full');
    expect(await C.sync([], w.control())).toBe(0);
    expect(await w.finished()).toMatchObject({ outcome: verb === 'stop' ? 'stopped' : 'crashed', commits: 1 }); // how it ended was lost with the write
    await w.free();
    expect(w.git(w.worktree, 'log', '-1', '--format=%s', 'queue/T-1')).toBe('work made.txt');
    expect(readJson(w.remote)?.full).toBeNull();
  });

  it('a run whose run.json was deleted here is stopped by its own id, and what it left there is named', async () => {
    const w = world(['commit made.txt', 'write left.txt', 'say ready', 'wait never']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the work over there');
    const stop = (...args: string[]) => C.stop(args, w.control());
    const runJson = path.join(w.machineDir, 'run.json');
    const held = fs.readFileSync(runJson, 'utf8');
    fs.writeFileSync(runJson, JSON.stringify({ ...JSON.parse(held), root: w.box }));
    expect(await stop('T-1-a1', '--machine', 'box1')).toBe(1);
    expect(w.printed.at(-1)).toContain('a task of another project');

    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    fs.rmSync(runJson);
    expect(await stop('T-1')).toBe(1);
    for (const wrong of [['T-1-a1', 'box1'], ['T-1-a1', '--machine'], ['--machine', 'box1']]) {
      expect(await stop(...wrong), wrong.join(' ')).toBe(1);
      expect(w.printed.at(-1)).toContain('Usage: ravenseat machines stop');
    }
    w.put('away');
    expect(await stop('T-1-a1', '--machine', 'box1')).toBe(1);
    expect(w.printed.at(-1)).toMatch(/not confirmed.*box1 does not answer/);
    w.drop('away');

    expect(await stop('T-1-a1', '--machine=box1')).toBe(0);
    expect(w.printed.at(-2)).toMatch(/^T-1-a1 on box1: ended \(stopped\)\. Left there: its commits \(NOT on a branch here\), its report and its log\.$/);
    expect(w.printed.at(-1)).toContain('~/.ravenseat-worker/main1/runs/T-1-a1 on that machine. This deletes it: ravenseat machines remove box1');
    expect(readJson(path.join(runThere(w), 'state.json'))).toMatchObject({ status: 'ended', reason: 'stopped' });
    expect(await stop('T-9-a1', '--machine', 'box1')).toBe(0);
    expect(w.printed.at(-1)).toContain('There is no run T-9-a1 on box1');
  });

  it('stop with a run name never stops another run of the same task; with the task id it stops them all', async () => {
    const box = temp('mrun-');
    const runs = [['box1', 'a1'], ['box2', 'a2'], ['box3', 'a3']].map(([machine, attempt]) => {
      const p = { remote: { run: `T-1-${attempt}` }, report_file: path.join(box, 'track-result.md'), attempt_id: attempt };
      const files = L.filesOf(p) as { start: string; stop: string; finish: string; remote: string };
      fs.writeFileSync(files.start, JSON.stringify(p));
      const dir = path.join(box, '.ravenseat', 'machines', machine);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ run: `T-1-${attempt}`, task: 'T-1', start: files.start, root: box, at: new Date().toISOString() }));
      return files;
    });
    const asked = () => runs.map((f) => fs.existsSync(f.stop));
    const printed: string[] = [];
    // A follower that ends the run at once.
    const startFollower = (start: string) => {
      const files = runs.find((f) => f.start === start)!;
      fs.writeFileSync(files.finish, JSON.stringify({ outcome: 'stopped', commits: 0 }));
      fs.writeFileSync(files.remote, JSON.stringify({ home: 'home' }));
      return { pid: 1, exitCode: 0, signalCode: null, unref: () => {} };
    };
    const linkOf = (name: string) => ({ name, link: { main: 'main1' }, run: async () => ({ ok: false, code: 'no-run', why: 'there is no such run here' }) });
    const stop = async (...args: string[]) => [await C.stop(args, { home: box, root: box, linkOf, startFollower, print: (t: string) => printed.push(t) }), printed.splice(0)];

    expect(await stop('T-1-a9', '--machine', 'box1')).toEqual([0, ['There is no run T-1-a9 on box1. Next: ravenseat machines remove box1']]);
    expect(asked()).toEqual([false, false, false]);
    expect(await stop('T-1-a1', '--machine', 'box1')).toEqual([0, ['T-1 on box1: ended (stopped), 0 commit(s) came home.']]);
    expect(asked()).toEqual([true, false, false]);
    expect((await stop('T-1'))[0]).toBe(0);
    expect(asked()).toEqual([true, true, true]);
  });

  it('a damaged machine.json gives one line from stop and from sync --discard, not a stack trace', async () => {
    const w = world(['success']);
    fs.writeFileSync(path.join(w.machineDir, 'machine.json'), '{');
    const env = cleanEnvNoGit({ RAVENSEAT_CLI: CLI, QUEUE_FOLDER: w.at('data'), HOME: w.box, USERPROFILE: w.box });
    for (const args of [['stop', 'T-1-a1', '--machine', 'box1'], ['sync', 'T-1', '--discard']]) {
      const child = spawn(process.execPath, [path.join(MACHINES, 'index.mjs'), ...args], { cwd: w.root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      w.mine.push(child);
      let said = '';
      for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (said += d));
      const code = await new Promise((r) => child.once('close', r));
      expect(said, args.join(' ')).toMatch(/^machines: The settings of box1 are damaged \(.*machine\.json\)\. Add the machine again\.\n$/);
      expect(code).toBe(1);
    }
  });

  it('files that were not committed stay on the worker when the attempt was closed here', async () => {
    const w = world(['write left.txt', 'wait go', 'success'], { look: REAL_LOOK });
    await w.launch();
    await contacted(w);
    w.setQueue('ended');
    w.put('go');
    expect(await w.finished()).toMatchObject({ outcome: 'stopped', error_tail: expect.stringContaining('files that were not committed are left') });
    await w.free();
    expect(fs.existsSync(path.join(runThere(w), 'tree', 'left.txt'))).toBe(true);
  });

  it('sync --discard says what is thrown away and then removes a run that was left, and sync without it deletes nothing', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait go', 'write left.txt', 'report', 'success']);
    await w.launch();
    await contacted(w);
    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(1);
    expect(w.printed.join('\n')).toContain('not home yet, so nothing is thrown away');
    w.put('go');
    await w.finished();
    await w.free();
    expect(await C.sync(['T-1'], w.control())).toBe(0);
    expect(fs.existsSync(runThere(w))).toBe(true);

    const stateFile = path.join(runThere(w), 'state.json');
    const state = fs.readFileSync(stateFile, 'utf8');
    fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(state), base: 'a'.repeat(40) }));
    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(1);
    expect(w.printed.at(-1)).toContain('another project');
    fs.writeFileSync(stateFile, state);

    w.put('away');
    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(1);
    expect(w.printed.at(-1)).toContain('box1 does not answer');
    w.drop('away');
    expect(await C.sync(['T-1', '--discard'], w.control({ readQueue: () => null }))).toBe(1);
    expect(w.printed.at(-1)).toContain('The queue could not be read');
    expect(fs.existsSync(runThere(w))).toBe(true);

    const said: [string, boolean][] = [];
    expect(await C.sync(['T-1', '--discard'], w.control({ print: (t: string) => said.push([t, fs.existsSync(runThere(w))]) }))).toBe(0);
    expect(said).toEqual([
      [expect.stringMatching(/^T-1-a1 on box1, ended .*: throwing away files that were not committed, its commits \(they are here too\), its report and its log\.$/), true],
      ['T-1-a1 is removed from box1.', false],
    ]);
    expect(await C.sync(['T-1', '--discard'], w.control())).toBe(0);
    expect(w.printed.at(-1)).toBe('Nothing of T-1 is left on another machine.');
    expect(await C.sync(['--discard'], w.control())).toBe(1);
    expect(w.printed.at(-1)).toContain('Usage: ravenseat machines sync <task id> --discard');
  });

  it.each([
    ['before the start gets there', 'hold-start'],
    ['and its answer comes after the client has started', 'hold-stop'],
  ])('a stop that finds no run %s is asked again once the client runs', async (_when, last) => {
    const w = world(['wait never']);
    w.put('hold-start');
    if (last === 'hold-stop') w.put('hold-stop');
    await w.launch();
    await until(() => w.calls().some((c) => c.verb === 'start'), 'the start to be on its way');
    CR.requestStop(w.f.start);
    if (last === 'hold-start') await until(() => readJson(w.remote)?.stop === 'confirmed', 'the first stop to be answered');
    else {
      await until(() => w.calls().some((c) => c.verb === 'stop'), 'the stop to be on its way');
      await new Promise((r) => setTimeout(r, 1500)); // the worker answers it: there is no run
    }
    w.drop('hold-start');
    await contacted(w);
    w.drop('hold-stop');
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'stopped' });
    expect(w.calls().filter((c) => c.verb === 'stop').length).toBeGreaterThan(1);
  });

  it('a run whose start file is missing here keeps the machine until the machine says that there is no such run', async () => {
    const w = world(['commit made.txt', 'say ready', 'wait go', 'success']);
    await w.launch();
    await contacted(w);
    await until(() => texts(w).includes('ready'), 'the commit over there');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    const runJson = path.join(w.machineDir, 'run.json');
    fs.writeFileSync(runJson, JSON.stringify({ ...readJson(runJson), at: new Date(Date.now() - 3_600_000).toISOString() }));
    fs.writeFileSync(w.f.start, '{');
    const sync = async (...args: string[]) => {
      const code = await C.sync(args, w.control());
      return [code, w.printed.at(-1), fs.existsSync(runJson)];
    };
    expect(await sync()).toEqual([1, expect.stringContaining('it still runs there'), true]);
    expect(await sync('T-1', '--discard')).toEqual([1, expect.stringContaining('still runs there, so nothing is thrown away'), true]);
    w.put('away');
    expect(await sync()).toEqual([1, expect.stringContaining('box1 does not answer'), true]);
    w.drop('away');
    w.put('go');
    await until(() => readJson(path.join(runThere(w), 'state.json'))?.status === 'ended', 'the end over there');
    expect(await sync()).toEqual([1, expect.stringContaining(DISCARD), true]);
    const from = w.printed.length;
    expect(await sync('T-1', '--discard')).toEqual([0, 'T-1-a1 is removed from box1.', false]);
    expect(w.printed[from]).toContain('its commits (NOT on a branch here)');

    fs.writeFileSync(runJson, JSON.stringify({ run: 'T-1-a1', task: 'T-1', start: w.f.start, root: w.root, at: '2026-01-01T00:00:00.000Z' }));
    expect(await sync()).toEqual([0, expect.stringContaining('the machine is free again'), false]);
  });
});

describe.concurrent('many tasks on one machine (MACH-MANY-1)', { timeout: TEST_MS }, () => {
  /** A world with `count` tasks, each with its own branch, worktree and mission. */
  function many(count: number, steps: (n: number) => string[]) {
    const w = world(steps(1), { follow: { all: true } });
    const tasks = Array.from({ length: count }, (_x, i) => {
      const n = i + 1;
      const [id, branch] = [`T-${n}`, `queue/T-${n}`];
      const report = w.at('scratch', id, 'track-result.md');
      const over: Obj = { task_id: id, track_id: id, branch, report_file: report };
      if (n > 1) {
        over.worktree = w.at('trees', `wt${n}`);
        w.git(w.root, 'worktree', 'add', '-q', '-b', branch, over.worktree, w.sent);
        over.prompt_file = w.at(`mission${n}.md`);
        fs.writeFileSync(over.prompt_file, `${steps(n).join('\n')}\n`);
        fs.mkdirSync(path.dirname(report), { recursive: true });
      }
      return { id, branch, over, files: CR.runFiles(report, 'a1') as Obj };
    });
    const rows = tasks.map((t) => ({ id: t.id, class: 'K', attempts: [{ id: 'a1', state: 'running', launched: { report_file: t.over.report_file, machine: 'box1', at: new Date().toISOString() } }] }));
    seedQueue(w.at('data'), { after: (q) => (q.tasks = rows) });
    const control = (o: Obj = {}) => w.control({ readQueue: () => ({ tasks: rows }), ...o });
    const finish = (n: number) => until(() => readJson(tasks[n - 1].files.finish), `the end of T-${n}`);
    const began = () => w.starts().map((s) => /(T-\d+)-a1/.exec(s.variable)?.[1]);
    const subject = (n: number) => w.git(w.root, 'log', '-1', '--format=%s', `queue/T-${n}`);
    return { w, tasks, control, finish, began, subject };
  }

  it('two go at once, the rest waits; with the connection cut and nothing following here the list goes on, and all commits come home once', async () => {
    const { w, tasks, control, finish, began, subject } = many(4, (n) => ['say hello', `wait g${n}`, `commit made${n}.txt`, 'report', 'success']);
    expect(await C.limit(['box1', '2'], control())).toBe(0);
    expect(w.printed).toEqual(['box1 runs up to 2 task(s) at the same time.']);
    // machineShare.js weighs by the number that is kept here: from `limit`, and from each answer when a task is sent.
    const kept = path.join(w.machineDir, 'limit.json');
    expect(readJson(kept)).toEqual({ at_once: 2 });
    fs.rmSync(kept);
    const notes = [];
    for (const t of tasks) notes.push((await w.launch(t.over)).note);
    expect(readJson(kept)).toEqual({ at_once: 2 });
    expect(notes).toEqual(['on box1', 'on box1', 'on box1, waits for its turn there', 'on box1, waits for its turn there']);
    expect(w.mine).toHaveLength(1); // one follower for all
    await until(() => began().length === 2, 'two clients');

    w.printed.length = 0;
    expect(await C.status([], control())).toBe(0);
    expect(w.printed.join('\n')).toMatch(/T-1 on box1: running[^\n]*\nT-2 on box1: running[^\n]*\nbox1: 2 wait for their turn there: T-3, T-4\.$/);

    w.put('away');
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    w.put('g1');
    await until(() => began().length === 3, 'the third to start by itself');
    for (const n of [2, 3, 4]) w.put(`g${n}`);
    await until(() => began().length === 4, 'the fourth to start by itself');
    expect(subject(1)).toBe('round 1');

    w.drop('away');
    await C.sync([], control());
    for (const n of [1, 2, 3, 4]) {
      expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1, task_id: `T-${n}` });
      expect(subject(n)).toBe(`work made${n}.txt`);
    }
    await until(() => L.runsOn(w.machineDir).length === 0, 'the machine to be free');
    expect(began().sort()).toEqual(['T-1', 'T-2', 'T-3', 'T-4']);
  });

  it('a machine with an older worker works as before: main moves, and what waits starts from the commit it was sent with', async () => {
    const { w, tasks, finish, subject } = many(2, (n) => [`wait g${n}`, `commit made${n}.txt`, 'report', 'success']);
    const file = path.join(w.workerRoot, 'worker.mjs');
    const now = fs.readFileSync(file, 'utf8');
    const older = now.replace('startCommit(ctx, repo, info.base)', 'info.base');
    expect(older).not.toBe(now);
    fs.writeFileSync(file, older);
    for (const t of tasks) await w.launch(t.over);
    w.git(w.root, 'commit', '-q', '--allow-empty', '-m', 'main moved');
    const repos = path.join(w.workerRoot, 'repos');
    await until(() => w.git(path.join(repos, fs.readdirSync(repos)[0]), 'for-each-ref', 'refs/ravenseat/base'), 'main over there');
    for (const n of [1, 2]) w.put(`g${n}`);
    for (const n of [1, 2]) {
      expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1 });
      expect(subject(n)).toBe(`work made${n}.txt`);
      expect(w.git(w.root, 'rev-parse', `queue/T-${n}~1`)).toBe(w.sent);
    }
  });

  /** Sends a list as `start A B ... --machine box1` does. Tasks after the first have only a branch here, from main. */
  function manyAtOnce(count: number, over: (n: number) => Obj = () => ({})) {
    const m = many(count, (n) => [`wait g${n}`, `commit made${n}.txt`, 'report', 'success']);
    const { w, tasks } = m;
    const list = tasks.map((t, i) => {
      if (i > 0) {
        w.git(w.root, 'worktree', 'remove', '--force', t.over.worktree);
        w.git(w.root, 'branch', '-f', t.branch, 'main');
        t.over.later_worktree = true;
      }
      const file = w.at(`launch-${t.id}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...w.payload, ...t.over, ...over(i + 1) }));
      return file;
    });
    const send = (sentMs = 60_000) => L.launchList({ machine: 'box1', list }, { linkOf: makeLink(w.box), readyOf: () => ({ clients: ['claude'] }), startFollower: w.startFollower, limitMs: 90_000, sentMs });
    const pushes = () => linesOf(w.at('remotes.jsonl')).length;
    const added = () => w.calls().filter((c) => c.input.add);
    return { ...m, send, pushes, added };
  }

  it('a list goes with one push and one call, a bad task is named, and each worktree is made when the work comes home', async () => {
    const { w, tasks, send, pushes, added, finish, began, subject } = manyAtOnce(5, (n) => (n === 5 ? { branch: 'queue/none' } : {}));
    const answers = await send();
    expect(answers['T-5'].error).toContain('queue/none');
    const notes = [1, 2, 3, 4].map((n) => answers[`T-${n}`].note);
    expect(notes[0]).toBe('on box1');
    expect(notes.slice(1)).toEqual(Array(3).fill('on box1, waits for its turn there'));
    expect(pushes()).toBe(1);
    expect(added().map((c) => c.input.add.map((x: Obj) => x.run))).toEqual([['T-1-a1', 'T-2-a1', 'T-3-a1', 'T-4-a1']]);
    expect(w.calls().filter((c) => c.verb === 'start')).toEqual([]);
    expect(w.mine).toHaveLength(1);
    expect(tasks.slice(1, 4).map((t) => fs.existsSync(t.over.worktree))).toEqual([false, false, false]);

    for (const n of [1, 2, 3, 4]) w.put(`g${n}`);
    for (const n of [1, 2, 3, 4]) {
      expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1 });
      expect(subject(n)).toBe(`work made${n}.txt`);
      expect(fs.existsSync(path.join(tasks[n - 1].over.worktree ?? w.worktree,`made${n}.txt`))).toBe(true);
    }
    // The branch with commits of its own was sent with them.
    expect(w.git(w.root, 'rev-parse', 'queue/T-1~1')).toBe(w.sent);
    expect(began().sort()).toEqual(['T-1', 'T-2', 'T-3', 'T-4']);
  });

  it.each([
    ['before the list arrives', 'cut-before', 0],
    ['after the list arrived, before the answer', 'cut-after', 3],
  ])('a cut %s: the same command again sends what is missing, and starts nothing twice', async (_what, cut, there) => {
    const { w, send, finish, began } = manyAtOnce(3);
    w.put(cut);
    const first = send(6000);
    await until(() => fs.existsSync(w.at('calls.jsonl')) && w.calls().some((c) => c.input.add), 'the list on its way');
    const runs = path.join(w.workerRoot, 'runs');
    await until(() => (fs.existsSync(runs) ? fs.readdirSync(runs).filter((x) => x.startsWith('T-')).length : 0) >= Number(there), 'the runs there');
    await until(() => w.mine.length === 1, 'the follower');
    w.put('away'); // no contact at all, and nothing follows here
    w.mine[0].kill('SIGKILL');
    await w.gone(w.mine[0]);
    expect((await first)['T-2'].note).toMatch(/NOT SENT YET|waits for its turn/);

    w.drop(cut);
    w.drop('away');
    const answers = await send();
    expect([1, 2, 3].map((n) => answers[`T-${n}`].error)).toEqual([undefined, undefined, undefined]);
    for (const n of [1, 2, 3]) w.put(`g${n}`);
    for (const n of [1, 2, 3]) expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1 });
    expect(began().sort()).toEqual(['T-1', 'T-2', 'T-3']);
  }, 120_000);

  it.each([
    ['takes only the first', 'half-taken', ['T-2-a1', 'T-3-a1']],
    ['takes all and answers only for the first', 'half-said', []],
  ])('a machine that %s: the same command sends what is missing, and starts nothing twice', async (_what, half, sentAgain) => {
    const { w, send, added, finish, began } = manyAtOnce(3);
    w.put(half);
    const answers = await send();
    expect([1, 2, 3].map((n) => answers[`T-${n}`].note)).toEqual(['on box1', 'on box1, waits for its turn there', 'on box1, waits for its turn there']);
    const [first, ...more] = added().map((c) => c.input.add.map((x: Obj) => x.run));
    expect(first).toEqual(['T-1-a1', 'T-2-a1', 'T-3-a1']);
    expect(more.flat().sort()).toEqual(sentAgain);
    for (const n of [1, 2, 3]) w.put(`g${n}`);
    for (const n of [1, 2, 3]) expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1 });
    expect(began().sort()).toEqual(['T-1', 'T-2', 'T-3']);
  }, 120_000);

  /** Sends the list and kills the follower, as if it was cut off right after it noted that it makes the worktree of each of `cut`. */
  async function cutWhileMaking(m: ReturnType<typeof manyAtOnce>, cut: number[]) {
    await m.send();
    m.w.mine[0].kill('SIGKILL');
    await m.w.gone(m.w.mine[0]);
    for (const n of cut) {
      const file = path.join(path.dirname(m.tasks[n - 1].files.start), 'run-remote-a1.json');
      fs.writeFileSync(file, JSON.stringify({ ...readJson(file), making: true }));
    }
  }
  const ends = (m: ReturnType<typeof manyAtOnce>, n: number, outcome: string) =>
    until(() => {
      const record = readJson(m.tasks[n - 1].files.finish);
      return record?.outcome === outcome && record;
    }, () => `T-${n} to be ${outcome}. Followers: ${m.w.mine.map((c) => `${c.pid} ${c.exitCode ?? c.signalCode ?? 'lives'}`).join(', ')}; ${JSON.stringify(readdirAll(m.w.machineDir))}; T-${n}: ${JSON.stringify(readdirAll(path.dirname(m.tasks[n - 1].files.start)))}`);
  /** The JSON files of a folder with what is in them: said when a wait was too long. */
  const readdirAll = (dir: string) => Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f, readJson(path.join(dir, f))]));

  it('a leftover folder that is no worktree is never reset: the main checkout keeps its uncommitted work, and the task is not home', async () => {
    const m = manyAtOnce(2);
    const { w } = m;
    const folder = path.join(w.root, 'left', 'wt2'); // inside the project, so git finds the main checkout from it
    const launchFile = w.at('launch-T-2.json');
    fs.writeFileSync(launchFile, JSON.stringify({ ...readJson(launchFile), worktree: folder }));
    await cutWhileMaking(m, [2]);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(w.root, 'README.md'), 'not committed\n');
    const main = w.git(w.root, 'rev-parse', 'HEAD');
    for (const n of [1, 2]) w.put(`g${n}`);
    await m.send();
    await ends(m, 2, 'not-home');
    expect(fs.readFileSync(path.join(w.root, 'README.md'), 'utf8')).toBe('not committed\n');
    expect([w.git(w.root, 'rev-parse', 'HEAD'), w.git(w.root, 'symbolic-ref', '--short', 'HEAD')]).toEqual([main, 'main']);
    const state = readJson(path.join(path.dirname(m.tasks[1].files.start), 'run-remote-a1.json'));
    expect(state?.why).toContain(`${folder} is in the way: the worktree of the task is not one of its own`);

    fs.rmSync(folder, { recursive: true });
    await m.send();
    await ends(m, 2, 'done');
    expect(fs.existsSync(path.join(folder, 'made2.txt'))).toBe(true);
    expect(m.began().sort()).toEqual(['T-1', 'T-2']);
  });

  it('a follower that was killed, and whose pid another program has now, is not taken for one that lives: the same command starts a new one', async () => {
    const m = manyAtOnce(2);
    const { w } = m;
    await cutWhileMaking(m, []);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: cleanEnvNoGit(), windowsHide: true, stdio: 'ignore' });
    w.mine.push(other);
    // Windows gives the number of a process that has ended to a new one, at times within a second.
    const started = new Date(Date.now() - 30_000).toISOString();
    const host = fs.readdirSync(w.machineDir).filter((f) => f.startsWith('follower-'));
    expect(host).toHaveLength(1);
    const followed = m.tasks.flatMap((t) => ['run-follow-a1-1.json', 'run-beat-a1.json'].map((f) => path.join(path.dirname(t.files.start), f)));
    for (const file of [path.join(w.machineDir, host[0]), ...followed]) fs.writeFileSync(file, JSON.stringify({ ...readJson(file), pid: other.pid, ...(file.includes('beat') ? {} : { started }) }));
    for (const n of [1, 2]) w.put(`g${n}`);
    await m.send();
    for (const n of [1, 2]) await ends(m, n, 'done');
    expect(other.exitCode).toBe(null);
    expect(m.began().sort()).toEqual(['T-1', 'T-2']);
  });

  it('a worktree that git cannot make leaves the task not home with the reason, and the next try brings it home', async () => {
    const m = manyAtOnce(2);
    const { w } = m;
    w.git(w.root, 'worktree', 'add', '-q', w.at('trees', 'other'), 'queue/T-2'); // git has a branch in one worktree only
    await m.send();
    for (const n of [1, 2]) w.put(`g${n}`);
    await ends(m, 2, 'not-home');
    const state = readJson(path.join(path.dirname(m.tasks[1].files.start), 'run-remote-a1.json'));
    expect(state).toMatchObject({ making: false, home: 'not-home', why: expect.stringContaining('the worktree of T-2 could not be made here: ') });
    expect(m.subject(2)).not.toBe('work made2.txt');

    w.git(w.root, 'worktree', 'remove', w.at('trees', 'other'));
    await m.send();
    await ends(m, 2, 'done');
    expect(m.subject(2)).toBe('work made2.txt');
    expect(m.began().sort()).toEqual(['T-1', 'T-2']);
  });

  it('a cut while the worktree is made: the next try fills a half-made one, or makes the one that is missing', async () => {
    const m = manyAtOnce(3);
    const { w, tasks } = m;
    await cutWhileMaking(m, [2, 3]);
    w.git(w.root, 'worktree', 'add', '-q', tasks[1].over.worktree, 'queue/T-2');
    fs.rmSync(path.join(tasks[1].over.worktree, 'README.md'));
    for (const n of [1, 2, 3]) w.put(`g${n}`);
    await m.send();
    for (const n of [2, 3]) {
      await ends(m, n, 'done');
      expect(['README.md', `made${n}.txt`].map((f) => fs.existsSync(path.join(tasks[n - 1].over.worktree, f)))).toEqual([true, true]);
      expect(w.git(tasks[n - 1].over.worktree, 'status', '--porcelain')).toBe('');
    }
    expect(m.began().sort()).toEqual(['T-1', 'T-2', 'T-3']);
  });

  it('a machine whose script does not know a list gets the tasks one at a time, after the same push', async () => {
    const { w, send, pushes, finish, began } = manyAtOnce(3);
    const file = path.join(w.workerRoot, 'worker.mjs');
    const now = fs.readFileSync(file, 'utf8');
    const older = now.replace('Array.isArray(add)', 'false');
    expect(older).not.toBe(now);
    fs.writeFileSync(file, older);
    const answers = await send();
    expect([1, 2, 3].map((n) => answers[`T-${n}`].error)).toEqual([undefined, undefined, undefined]);
    expect([pushes(), w.calls().filter((c) => c.verb === 'start').length]).toEqual([1, 3]);
    for (const n of [1, 2, 3]) w.put(`g${n}`);
    for (const n of [1, 2, 3]) expect(await finish(n)).toMatchObject({ outcome: 'done', commits: 1 });
    expect(began().sort()).toEqual(['T-1', 'T-2', 'T-3']);
  }, 120_000);

  it('one task sent alone starts from main as it is here now: main was taken back, and then main moved on', async () => {
    const { w, tasks, finish } = manyAtOnce(3);
    const main = () => w.git(w.root, 'rev-parse', 'main');
    const [one, two, three] = tasks.map((t) => t.over);
    const first = main();
    w.put('g1');
    await w.launch(one);
    await finish(1);
    // Main went to a newer commit, the machine got it, and then main was taken back here.
    w.git(w.root, 'commit', '-q', '--allow-empty', '-m', 'taken back later');
    const repos = path.join(w.workerRoot, 'repos');
    w.git(w.root, 'push', '-q', path.join(repos, fs.readdirSync(repos)[0]), '+main:refs/ravenseat/base');
    w.git(w.root, 'reset', '-q', '--hard', first);

    w.put('g2');
    await w.launch(two);
    expect(await finish(2)).toMatchObject({ outcome: 'done', commits: 1 });
    expect(w.git(w.root, 'rev-parse', 'queue/T-2~1')).toBe(first);

    w.git(w.root, 'commit', '-q', '--allow-empty', '-m', 'main moved');
    w.put('g3');
    await w.launch(three);
    expect(await finish(3)).toMatchObject({ outcome: 'done', commits: 1 });
    expect(w.git(w.root, 'rev-parse', 'queue/T-3~1')).toBe(main());
  });

  it('one task whose start point cannot be sent is not started, and the reason is given', async () => {
    const { w, tasks } = manyAtOnce(2);
    w.put('no-fetch');
    await expect(w.launch(tasks[1].over)).rejects.toThrow('the commits could not be sent to box1');
    expect(w.calls().filter((c) => c.verb === 'start')).toEqual([]);
    expect(w.starts()).toEqual([]);
  });

  it('stop on a task that waits takes it off the list, and the others are not touched', async () => {
    const { w, tasks, control, finish, began } = many(3, (n) => [`wait g${n}`, `commit made${n}.txt`, 'report', 'success']);
    for (const t of tasks) await w.launch(t.over);
    // The link of these tests has its own stop on Windows, for a run that goes. One that waits is the worker's.
    const run = path.join(w.workerRoot, 'runs', 'T-2-a1');
    expect(readJson(path.join(run, 'state.json'))?.status).toBe('waiting');
    await C.stop(['T-2'], control());
    expect(await finish(2)).toMatchObject({ done: false, outcome: 'stopped' });
    expect(fs.existsSync(run)).toBe(false);
    for (const n of [1, 3]) w.put(`g${n}`);
    for (const n of [1, 3]) expect(await finish(n)).toMatchObject({ outcome: 'done' });
    expect(began()).toEqual(['T-1', 'T-3']);
  });
});

describe('one command for several machines (MACH-MANY-1), lib/machineShare.js', () => {
  const S = createRequire(import.meta.url)(path.join(ORCH, 'lib', 'machineShare.js'));
  /** A queue and machines; `says` gives why a start fails, or null. `atOnce`: how many a machine runs at once, 1 when not named. */
  async function share(ids: string[], machines: string[], says: (id: string, machine: string, tried: string[]) => string | null = () => null, on: Record<string, string> = {}, atOnce: Record<string, number> = {}, where: Record<string, string> = {}) {
    const lines: string[] = [];
    const tried: string[] = [];
    const busy = new Set<string>();
    let most = 0; // machines that were sent to at the same time
    const code = await S.shareOut({
      ids,
      machines,
      look: (id: string) => ({ status: on[id] ? 'running' : 'waiting', machine: on[id] ?? null, where: where[id] }),
      open: (m: string) => Object.keys(on).filter((id) => on[id] === m),
      places: (m: string) => atOnce[m] ?? 1,
      start: async (list: string[], m: string) => {
        expect(busy.has(m), `two starts at once for ${m}`).toBe(false);
        busy.add(m);
        most = Math.max(most, busy.size);
        tried.push(`${list.join(' ')} ${m}`);
        const answers = list.map((id) => {
          const error = says(id, m, tried);
          if (!error) on[id] = m; // the queue has it before the start has ended
          return [id, error ? { ok: false, error } : { ok: true }];
        });
        await new Promise((r) => setImmediate(r));
        busy.delete(m);
        return Object.fromEntries(answers);
      },
      say: (l: string) => lines.push(l),
    });
    return { code, lines, tried, on, most };
  }

  it('gives each task to the machine with the fewest, and the same command again sends nothing twice', async () => {
    const r = await share(['A', 'B', 'C', 'D', 'E', 'A'], ['m1', 'm2', 'm3'], undefined, { X: 'm1' });
    expect(r.on).toEqual({ X: 'm1', A: 'm2', B: 'm3', C: 'm1', D: 'm2', E: 'm3' });
    expect([r.code, r.most]).toEqual([0, 3]);
    expect(r.tried).toEqual(['A D m2', 'B E m3', 'C m1']); // one list for each machine
    const again = await share(['A', 'B', 'C', 'D', 'E'], ['m1', 'm2', 'm3'], undefined, r.on);
    expect([again.code, again.tried]).toEqual([0, []]);
    expect(again.lines[0]).toBe('A: is on m2 already, so it was not sent again.');
  });

  it('weighs the open tasks by how many a machine runs at once', async () => {
    const r = await share(['A', 'B', 'C', 'D', 'E'], ['m1', 'm2'], undefined, {}, { m1: 4 });
    expect(r.on).toEqual({ A: 'm1', B: 'm1', C: 'm1', D: 'm1', E: 'm2' });
    // Two open on m2 of three places is less than one open on m1, which has one.
    expect((await share(['A'], ['m1', 'm2'], undefined, { X: 'm1', Y: 'm2', Z: 'm2' }, { m2: 3 })).on.A).toBe('m2');
    const dir = temp('mrun-');
    expect(S.placesOf(path.join(dir, 'none'))).toBe(1);
    for (const [text, places] of [['{"at_once":4}', 4], ['{"at_once":0}', 1], ['{"at_once":"4"}', 1], ['{', 1]] as const) {
      fs.writeFileSync(path.join(dir, 'limit.json'), text);
      expect(S.placesOf(dir), text).toBe(places);
    }
  });

  it('a machine that is off is tried once and the others get its tasks; when all are off, one line names what stays in the queue', async () => {
    const off = (m: string) => `LAUNCH FAILED A: the plugin machines exited 1: ${m} takes no task now: ${m} does not answer\n`;
    const one = await share(['A', 'B', 'C'], ['m1', 'm2', 'm3'], (_id, m) => (m === 'm1' ? off(m) : null));
    expect(one.tried).toEqual(['A m1', 'B m2', 'C m3', 'A m2']);
    expect(one.lines.filter((l) => l.includes('takes no task now'))).toHaveLength(1);
    expect([one.code, one.lines[0]]).toEqual([0, 'm1 takes no task now: m1 does not answer']);
    // The second is lost after its first list.
    const all = await share(['A', 'B', 'C'], ['m1', 'm2'], (_id, m, tried) => (m === 'm1' || tried.filter((x) => x.endsWith(' m2')).length > 1 ? off(m) : null));
    expect(all.code).toBe(1);
    expect(all.on).toEqual({ B: 'm2' });
    expect(all.lines.filter((l) => l.startsWith('NOT sent'))).toEqual(['NOT sent, since no machine takes tasks now: A, C. They wait in the queue: run the same command again later.']);
  });

  it('a task that a cut left on its way goes to the same machine again and to no other, and one that is there is not sent', async () => {
    const on = { A: 'm1', B: 'm1', C: 'm2' };
    const r = await share(['A', 'B', 'C', 'D'], ['m1', 'm2'], undefined, { ...on }, { m2: 9 }, { A: 'unsure', B: 'there', C: 'never' });
    expect(r.tried.sort()).toEqual(['A m1', 'C D m2']);
    const off = await share(['A', 'D'], ['m1', 'm2'], (_id, m) => (m === 'm1' ? 'm1 takes no task now: m1 does not answer' : null), { ...on }, {}, { A: 'unsure' });
    expect(off.lines).toContain('A: NOT sent: m1 does not answer');
    expect(off.on).toMatchObject({ A: 'm1', D: 'm2' });
    // One of two is off, and nothing else takes its task: it is named, and the other machine has its own.
    const named = await share(['A', 'E'], ['m1', 'm2'], (_id, m) => (m === 'm1' ? 'm1 takes no task now: m1 does not answer' : null), { A: 'm1' }, {}, { A: 'unsure' });
    expect([named.code, named.on.E]).toEqual([1, 'm2']);
    expect([null, { asked: true, home: null }, { waits: true, home: null }, { started_at: 'x' }, { asked: true, home: 'not-home' }, { asked: false, home: 'none' }, { asked: false, home: 'none', outcome: 'stopped' }, { asked: true, home: 'none' }].map(S.whereIs)).toEqual([
      'unsure', 'unsure', 'there', 'there', 'there', 'never', 'there', 'there',
    ]);
  });

  it('a task that cannot be sent is named with the reason and stops no other, and an unclear end is never tried on another machine', async () => {
    const r = await share(['A', 'B', 'C'], ['m1', 'm2', 'm3'], (id, m) => (id === 'A' ? 'A cannot be started: depends on X, which is not merged' : id === 'B' && m === 'm1' ? 'LAUNCH FAILED B: the follower did not start' : id === 'B' ? `${m} takes no codex task now: codex is not tested on ${m}` : null));
    expect(r.tried).toEqual(['A m1', 'B m2', 'C m3', 'B m1']);
    expect(r.lines.slice(0, 3)).toEqual(['A: NOT sent: A cannot be started: depends on X, which is not merged', 'C: sent to m3.', 'B: NOT sent: the follower did not start']);
    expect(r.code).toBe(1);
    expect(S.namesOf('a,b,a')).toEqual(['a', 'b']);
    for (const bad of ['a,,b', 'A', '-a', '', undefined, 'a b']) expect(S.namesOf(bad)).toBeNull();
  });
});

describe('the real command `start --machine`, and receive', () => {
  const DIR = '.ravenseat/hooks/machines';
  /** A project whose plugin `machines` takes every list, and writes down the tasks of each. */
  function withPlugin(ids: string[], { program = 'node', first = (_queue: string) => '', over = {} as Record<string, Obj> } = {}) {
    const p = project(ids.map((id) => task(id, over[id])), { hooks: { 'after.merge': [{ cmd: [program, `${DIR}/index.cjs`] }] } });
    const dir = path.join(p.folder, ...DIR.split('/'));
    const seen = path.join(p.folder, 'seen.txt');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'machines', version: '1.0.0', title: 'Machines', run: [program, 'index.cjs'], events: ['after.merge'], needs: ['decide'] }));
    fs.writeFileSync(
      path.join(dir, 'index.cjs'),
      `const fs = require('node:fs');
const path = require('node:path');
${first(p.file)}
const f = JSON.parse(fs.readFileSync(process.env.RAVENSEAT_LAUNCH_FILE, 'utf8'));
const answers = {};
for (const p of f.list.map((x) => JSON.parse(fs.readFileSync(x, 'utf8')))) {
  const beat = path.join(path.dirname(p.report_file), 'run-beat-' + p.attempt_id + '.json');
  fs.mkdirSync(path.dirname(beat), { recursive: true });
  fs.writeFileSync(beat, JSON.stringify({ beatAt: new Date().toISOString() }));
  fs.appendFileSync(${JSON.stringify(seen)}, p.task_id + '\\n');
  answers[p.task_id] = { heartbeat_file: beat, note: 'on ' + f.machine };
}
fs.writeFileSync(f.answers, JSON.stringify(answers));
`,
    );
    return { ...p, sent: () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').sort() : []) };
  }

  it('sends all the ids, also those after an option; without an id it says so, exits with an error and changes nothing', () => {
    const p = withPlugin(['A', 'B', 'C', 'D']);
    const before = fs.readFileSync(p.file, 'utf8');
    for (const args of [['--machine', 'box1,box2'], ['--machine', 'box1', '--force'], ['--force', '--machine', 'box1,box2', '--scratchpad', p.scratch]]) {
      const none = p.run(['start', ...args]);
      expect(none.code, args.join(' ')).toBe(1);
      expect(none.error, args.join(' ')).toContain('no task id was given. Nothing was started.');
    }
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);

    const first = p.run(['start', '--machine', 'box1,box2', 'A', 'B']);
    expect(first.out, first.error).toContain('Sent 2: box1 1, box2 1.');
    expect(first.code).toBe(0);
    const mixed = p.run(['start', 'C', '--force', 'D', '--machine', 'box1']);
    expect(mixed.out, mixed.error).toContain('Sent 2: box1 2.');
    expect(p.sent()).toEqual(['A', 'B', 'C', 'D']);
  }, TEST_MS);

  it('a list that is not sent: the launcher mark goes back when the plugin never ran, stays when it did, and a task removed meanwhile stops no save', () => {
    const earlier = { at: '2026-12-01T10:00:00.000Z', mode: 'cloud' };
    const never = withPlugin(['A', 'B'], { program: 'no-such-program', over: { A: { launcher_started: earlier } } });
    const none = never.run(['start', 'A', 'B', '--machine', 'box1', '--one-list']);
    expect(none.out, none.error).toContain('failed to start no-such-program');
    expect(['A', 'B'].map((id) => [never.find(id).status, never.find(id).launcher_started])).toEqual([['waiting', earlier], ['waiting', undefined]]);

    const first = (queue: string) => `const file = ${JSON.stringify(queue)};
const q = JSON.parse(fs.readFileSync(file, 'utf8'));
q.tasks = q.tasks.filter((t) => t.id !== 'A');
fs.writeFileSync(file, JSON.stringify(q));
process.exit(1);`;
    const ran = withPlugin(['A', 'B'], { first });
    const gone = ran.run(['start', 'A', 'B', '--machine', 'box1', '--one-list']);
    expect(gone.out, gone.error).toMatch(/^RESULTS .*"A":\{"ok":false.*"B":\{"ok":false/m);
    expect(ran.queue().tasks.map((t) => [t.id, t.status, Boolean(t.launcher_started)])).toEqual([['B', 'waiting', true]]);
  }, TEST_MS);

  it('a text conflict in work that came home is written down also when the scratchpad folder is not there yet', () => {
    const p = project([task('A', { status: 'running', attempts: [{ id: 'a1', state: 'running', round: 0, launched: { at: new Date().toISOString(), mode: 'local', machine: 'box1' } }] })]);
    p.branch('A');
    fs.writeFileSync(path.join(p.repo, 'A.txt'), 'main has its own\n');
    p.g(['add', '-A']);
    p.g(['commit', '-q', '-m', 'main A']);
    p.worktree('A');
    const scratch = path.join(p.folder, 'not', 'there');
    const r = p.run(['receive', 'A', '--scratchpad', scratch, '--result', RESULT('A')]);
    expect(r.out, r.error).toContain('The work from box1 conflicts with main in 1 file(s):');
    expect(fs.readFileSync(path.join(scratch, 'conflict-A.md'), 'utf8')).toContain('- A.txt');
  }, TEST_MS);
});

describe.concurrent('the launcher', { timeout: TEST_MS }, () => {
  it.each([
    ['git submodules', {}, async (w: ReturnType<typeof world>) => {
      w.git(w.worktree, 'update-index', '--add', '--cacheinfo', `160000,${w.sent},sub`);
      w.git(w.worktree, 'commit', '-q', '-m', 'sub');
    }],
    ['Git LFS', { files: { '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' } }, async () => {}],
  ])('a project with %s is refused before anything is sent', async (what, spec, change) => {
    const w = world(['success'], spec as Obj);
    await change(w);
    await expect(w.launch()).rejects.toThrow(what);
    expect(fs.existsSync(w.at('calls.jsonl'))).toBe(false);
    expect(fs.existsSync(w.f.start)).toBe(false);
  });

  it('says why in one line when the machine is not ready, has not the client, is away, unknown or busy', async () => {
    const w = world(['success']);
    await expect(w.launch({}, { readyOf: () => null })).rejects.toThrow(/box1 is not ready/);
    await expect(w.launch({ client: 'codex' })).rejects.toThrow(/codex is not tested on box1/);
    await expect(w.launch({ client: 'codex' }, { readyOf: () => ({ clients: ['codex'] }) })).rejects.toThrow(/codex was not found on box1/);
    await expect(w.launch({ machine: 'box2' })).rejects.toThrow(/no machine named box2/);
    w.put('away');
    await expect(w.launch()).rejects.toThrow('box1 takes no task now: box1 does not answer');
    w.drop('away');
    fs.writeFileSync(path.join(w.machineDir, 'run.json'), JSON.stringify({ run: 'T-9-a1', task: 'T-9', start: w.at('none.json'), root: w.at('other') }));
    w.put('old'); // its script has no list
    await expect(w.launch()).rejects.toThrow(/^box1 takes no task now: box1 still has T-9-a1, and the script there is too old for more than one task\. Next: ravenseat machines add box1/);
    await C.status([], w.control());
    expect(w.printed).toEqual(['box1 is busy with a task of another project.']);
    expect(fs.existsSync(w.f.start)).toBe(false);
    expect(w.mine).toHaveLength(0);
  });

  it.each([
    ['is asked to stop the run', false, /nothing runs on box1/],
    ['cannot be asked, and it says so', true, /box1 could not be asked to stop the run, so it may still go there/],
  ])('when the follower does not start in time, the other machine %s', async (_what, away, text) => {
    const w = world(['success']);
    const silent = () => {
      if (away) w.put('away');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: cleanEnvNoGit(), detached: true, windowsHide: true, stdio: 'ignore' });
      w.mine.push(child);
      return child;
    };
    await expect(w.launch({}, { startFollower: silent, limitMs: 3000 })).rejects.toThrow(text);
    await w.gone(w.mine[0]);
    expect(w.calls().at(-1)).toMatchObject({ verb: 'stop', run: 'T-1-a1' });
    expect(fs.existsSync(path.join(w.machineDir, 'run.json'))).toBe(true); // the next sync settles it
    w.drop('away');
    w.setQueue('ended');
    await C.sync([], w.control());
    await w.free();
    expect(w.starts()).toHaveLength(0);
  });

  it.each([
    ['still runs is ended', { exitCode: null, signalCode: null }, [4242]],
    ['has exited is left alone, since its number can be another program\'s', { exitCode: 1, signalCode: null }, []],
    ['was ended by a signal is left alone', { exitCode: null, signalCode: 'SIGTERM' }, []],
  ])('a follower that gave no beat and %s, for one task and for a list', async (_what, state, ended) => {
    const killed: number[] = [];
    const o = { startFollower: () => ({ pid: 4242, unref() {}, ...state }), kill: (pid: number) => killed.push(pid), limitMs: 3000 };
    const one = world(['success']);
    await expect(one.launch({}, o)).rejects.toThrow('the follower did not start');
    expect(killed).toEqual(ended);

    killed.length = 0;
    const w = world(['success']);
    const file = w.at('launch-list.json');
    fs.writeFileSync(file, JSON.stringify(w.payload));
    const answers = await L.launchList({ machine: 'box1', list: [file] }, { ...o, linkOf: makeLink(w.box), readyOf: () => ({ clients: ['claude'] }), sentMs: 100 });
    expect(answers['T-1'].note).toContain('NOT SENT YET');
    expect(killed).toEqual(ended);
  });

  it.each([
    ['is closed', (w: ReturnType<typeof world>) => w.setQueue('ended'), { outcome: 'stopped', error_tail: expect.stringContaining('closed here before it was started') }],
    ['cannot be looked up', (w: ReturnType<typeof world>) => fs.writeFileSync(w.at('data', 'queue.json'), '{'), { outcome: 'failed-start', error_tail: expect.stringContaining('the queue could not be read') }],
  ])('a sync after a failed launch starts nothing for an attempt that %s, with the real time between two looks at the queue', async (_what, change, end) => {
    const w = world(['wait never'], { look: REAL_LOOK });
    const silent = () => {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: cleanEnvNoGit(), detached: true, windowsHide: true, stdio: 'ignore' });
      w.mine.push(child);
      return child;
    };
    await expect(w.launch({}, { startFollower: silent, limitMs: 3000 })).rejects.toThrow('the follower did not start');
    change(w);
    await C.sync([], w.control());
    expect(w.calls().filter((c) => c.verb === 'start')).toHaveLength(0);
    expect(await w.finished()).toMatchObject({ done: false, ...end });
    await w.free();
  });

  it('the real entries: launch() says in one line why it cannot send, and the follower program ends when its machine is gone', async () => {
    const w = world(['success']);
    const file = w.at('launch.json');
    fs.writeFileSync(file, JSON.stringify(w.payload));
    const env = cleanEnvNoGit({ RAVENSEAT_CLI: CLI, RAVENSEAT_LAUNCH_FILE: file, HOME: w.box, USERPROFILE: w.box });
    const script = `import(${JSON.stringify(pathToFileURL(path.join(MACHINES, 'launch.mjs')).href)}).then((m) => m.launch()).then((c) => process.exit(c))`;
    const child = spawn(process.execPath, ['-e', script], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    w.mine.push(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    expect(await new Promise((r) => child.once('close', r))).toBe(1);
    expect([out, err]).toEqual(['', 'there is no machine named box1. Next: ravenseat machines add box1 <user@host>\n']);

    fs.mkdirSync(path.dirname(w.f.start), { recursive: true });
    fs.writeFileSync(w.f.start, JSON.stringify({ ...w.payload, machine: 'no-such-box', remote: { run: 'T-1-a1', sent: w.sent, project: 'p', author: {} } }));
    const follower = L.startFollower(w.f.start, w.root) as ChildProcess;
    w.mine.push(follower);
    await w.gone(follower);
    expect(follower.exitCode).toBe(1);
    expect(L.followerEnv({ RAVENSEAT_PLUGIN: 'machines', RAVENSEAT_PLUGIN_DIR: 'x', RAVENSEAT_CLI: 'y' })).toEqual({ RAVENSEAT_CLI: 'y' });
  });

  it('a stop that was asked for before the client was started starts nothing', async () => {
    const w = world(['success']);
    w.put('away');
    await expect(
      w.launch({}, {
        linkOf: (name: string) => ({ ...(makeLink(w.box)(name) as Obj), run: async () => ({ ok: true, git: '2', clients: { claude: { found: 'yes' } } }) }),
        startFollower: (start: string) => {
          CR.requestStop(start);
          return w.startFollower(start);
        },
      }),
    ).rejects.toThrow(/^box1 does not answer$/); // so the queue does not say that it was sent
    w.drop('away');
    expect(await w.finished()).toMatchObject({ done: false, outcome: 'stopped' });
    await w.free();
    expect(w.starts()).toHaveLength(0);
  });
});
