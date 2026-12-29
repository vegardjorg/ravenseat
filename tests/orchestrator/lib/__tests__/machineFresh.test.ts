/* e2e-ok: runs worker.mjs, a stand-in client, git and the ravenseat command as real processes in a temporary folder; that a run starts by itself with nobody connected is the operating system's own behaviour */
// =============================================================
// machineFresh.test.ts: tasks that wait on another machine start from the newest main (MACH-FRESH-1), and what is out of date
// is said here: hooks-examples/machines/launch.mjs and worker.mjs, cli/taskEdit.mjs and cli/merge/receive.mjs.
//
// The other machine is a folder on this one. The follower runs in this process, with a link that starts worker.mjs once a call,
// as ssh would. No SSH and no network.
// =============================================================
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { type Kept, endKept, keep } from '../../__tests__/helpers/endKept';
import { RESULT, project, registerTempCleanup, task } from '../../__tests__/helpers/queueAttemptProject';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { followAll, launchFile } from '../../../../plugin/docs/queue/hooks-examples/machines/launch.mjs';
import { BASE_REF } from '../../../../plugin/docs/queue/hooks-examples/machines/worker.mjs';

const PLUGIN = path.join(__dirname, '..', '..', '..', '..', 'plugin');
const ORCH = path.join(PLUGIN, 'scripts', 'orchestrator');
const WORKER = path.join(PLUGIN, 'docs', 'queue', 'hooks-examples', 'machines', 'worker.mjs');
const CR = createRequire(import.meta.url)(path.join(ORCH, 'lib', 'clientRunner.js'));
const CEILING_MS = 60_000;
const TEST_MS = 120_000;
type Obj = Record<string, any>;

/** The client. A step a line on stdin: wait <file in the box>, commit <file>; then it writes its report and ends well. */
const CLIENT = `
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const out = (o) => fs.writeSync(1, JSON.stringify(o) + '\\n');
const steps = fs.readFileSync(0, 'utf8').split('\\n').filter(Boolean).map((l) => l.split(' '));
(async () => {
  out({ type: 'system', subtype: 'init', session_id: 's-1', model: 'claude-test' });
  for (const [what, value] of steps) {
    if (what === 'wait') while (!fs.existsSync(path.join(__dirname, value))) await new Promise((r) => setTimeout(r, 20));
    if (what === 'commit') {
      fs.writeFileSync(value, 'made there');
      cp.execFileSync('git', ['add', '-A'], { windowsHide: true });
      cp.execFileSync('git', ['commit', '-q', '-m', 'work ' + value], { windowsHide: true });
    }
  }
  fs.writeFileSync(process.argv[2].slice('RVS_REPORT_FILE='.length), 'RESULT status=DONE branch=- commits=1 gates=TARGETED\\n');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'It is made.', session_id: 's-1' });
})();
`;

const temps: string[] = [];
const boxes: string[] = [];
const cliBefore = process.env.RAVENSEAT_CLI;
beforeAll(() => {
  process.env.RAVENSEAT_CLI = path.join(ORCH, 'queue.mjs');
});
afterAll(() => {
  if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
  else process.env.RAVENSEAT_CLI = cliBefore;
  const kept: Kept = new Map();
  for (const runs of boxes)
    for (const run of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
      const file = path.join(runs, run, 'procs.json');
      const procs = readJson(file);
      const ended = readJson(path.join(runs, run, 'state.json'))?.status === 'ended';
      for (const pid of ended ? [] : [procs?.client?.pid, procs?.supervisor?.pid]) if (pid) keep(kept, file, pid);
    }
  endKept(kept);
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
registerTempCleanup();

const readJson = (file: string): Obj | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // not there, or half written: the caller looks again
  }
};
async function until<T>(look: () => T, what: string): Promise<NonNullable<T>> {
  for (const stop = Date.now() + CEILING_MS; Date.now() < stop; await new Promise((r) => setTimeout(r, 25))) {
    const v = look();
    if (v) return v;
  }
  throw new Error(`waited too long for: ${what}`);
}

/** A project here, and another machine that runs one task at a time. */
function world() {
  const box = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mfresh-')));
  temps.push(box);
  const at = (...p: string[]) => path.join(box, ...p);
  const root = at('project');
  copyRepo(root, { files: { 'README.md': 'start\n' }, gitConfig: { 'user.name': 'Main User', 'user.email': 'main@example.invalid', 'commit.gpgsign': 'false' } });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv(), windowsHide: true }).trim();
  const main = git(root, 'symbolic-ref', '--short', 'HEAD');
  const top = at('.ravenseat-worker', 'main1');
  const self = path.join(top, 'worker.mjs');
  fs.mkdirSync(top, { recursive: true });
  fs.copyFileSync(WORKER, self);
  fs.writeFileSync(at('client.cjs'), CLIENT);
  fs.mkdirSync(at('machine'));
  boxes.push(path.join(top, 'runs'));
  const line = { cut: false };

  /** One verb over there. While the line is cut nobody answers. */
  const call = (verb: string, run?: string, input: Obj = {}, { onAnswer, signal }: Obj = {}): Promise<Obj> => {
    if (line.cut) return Promise.resolve({ ok: false, code: 'unreachable', why: 'box1 does not answer' });
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [self, verb, ...(run ? [run] : [])], { env: cleanEnvNoGit({ HOME: box }), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const cut = setInterval(() => (line.cut || signal?.aborted) && child.kill('SIGKILL'), 20);
      let text = '';
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(input));
      child.stdout.setEncoding('utf8').on('data', (d) => (text += d));
      child.on('close', () => {
        clearInterval(cut);
        const answers = text.split('\n').slice(0, -1).map((l) => JSON.parse(l.slice(5)));
        const whole = answers.length && !line.cut && (verb !== 'read' || answers.at(-1).end || !answers.at(-1).ok);
        for (const a of answers) onAnswer?.(a);
        resolve(whole ? answers.at(-1) : { ok: false, code: 'unreachable', why: 'the connection to box1 was lost' });
      });
    });
  };
  const link = {
    name: 'box1',
    dir: at('machine'),
    link: { name: 'box1', main: 'main1' },
    remote: (repo: string) => (line.cut ? at('nowhere') : repo),
    gitEnv: {},
    run(verb: string, run?: string, input: Obj = {}, o: Obj = {}) {
      if (verb === 'check') return Promise.resolve({ ok: true, list: true, git: '2.40.0', clients: { claude: { found: 'yes', version: '2.0.0', signed_in: 'yes' } } });
      return call(verb, run, verb === 'start' ? { ...input, program: process.execPath, args: [at('client.cjs'), ...input.args] } : input, o);
    },
  };
  const times = { poll: 50, pause: 50, pauseMax: 200, stopTry: 1500, sendTry: 5000, look: 60_000, beatWait: 100, wait: 200, pick: 50 };
  const o = { linkOf: () => link, times, isOpen: () => true };

  /** Sends a task from main as it is now. */
  const send = async (id: string, ...steps: string[]) => {
    const [worktree, branch, report] = [at('trees', id), `queue/${id}`, at('scratch', id, 'track-result.md')];
    git(root, 'worktree', 'add', '-q', '-b', branch, worktree, main);
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(at(`${id}.md`), `${steps.join('\n')}\n`);
    fs.writeFileSync(
      at(`${id}.json`),
      JSON.stringify({ schema: 'ravenseat.launch.v1', role: 'track', mode: 'local', machine: 'box1', task_id: id, track_id: id, attempt_id: 'a1', class: 'K', client: 'claude', root, worktree, branch, base_branch: main, prompt_file: at(`${id}.md`), report_file: report, output_file: null, model: null, effort: null }),
    );
    // The follower is this process: what launchFile asks of a child is that it lives.
    const startFollower = (start: string) => {
      followAll(start, o).catch((e: Error) => fs.appendFileSync(at('errors.txt'), `${e.stack}\n`));
      return { pid: process.pid, exitCode: null, signalCode: null, unref() {} };
    };
    await launchFile(at(`${id}.json`), { ...o, readyOf: () => ({ clients: ['claude'] }), startFollower, limitMs: 40_000 });
  };
  const files = (id: string) => CR.runFiles(at('scratch', id, 'track-result.md'), 'a1') as { finish: string; events: string };
  const repo = () => path.join(top, 'repos', fs.readdirSync(path.join(top, 'repos'))[0]);
  return {
    at, root, git, main, line, call, send, repo,
    put: (name: string) => fs.writeFileSync(at(name), ''),
    /** Main moves here. Gives its new commit. */
    move: (name: string) => {
      fs.writeFileSync(path.join(root, name), 'new\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', name);
      return git(root, 'rev-parse', 'HEAD');
    },
    tip: (ref: string) => git(root, 'rev-parse', ref),
    baseThere: () => until(() => fs.existsSync(path.join(top, 'repos')) && repo(), 'the repo').then((r) => execFileSync('git', ['for-each-ref', '--format=%(objectname)', BASE_REF], { cwd: r, encoding: 'utf8', env: cleanGitEnv(), windowsHide: true }).trim()),
    /** The commit a run began from. */
    began: (id: string) => until(() => { const s = readJson(path.join(top, 'runs', `${id}-a1`, 'state.json')); return s && s.status !== 'waiting' && s.base; }, `the start of ${id}`),
    ended: (id: string) => until(() => { const s = readJson(path.join(top, 'runs', `${id}-a1`, 'state.json')); return s?.status === 'ended' && s; }, `the end of ${id} there`),
    finish: (id: string) => until(() => readJson(files(id).finish), `the end of ${id} (${fs.existsSync(at('errors.txt')) ? fs.readFileSync(at('errors.txt'), 'utf8') : 'no error said'})`),
    notes: (id: string) => fs.readFileSync(files(id).events, 'utf8'),
  };
}
const arrives = async (w: ReturnType<typeof world>, sha: string) => {
  for (const stop = Date.now() + CEILING_MS; (await w.baseThere()) !== sha; await new Promise((r) => setTimeout(r, 50))) if (Date.now() > stop) throw new Error('main did not come through');
};

describe('where a task that waited begins', () => {
  it('from the newest main the machine has, also when main changed with no contact, and the next one after the contact; what runs is not touched', async () => {
    const w = world();
    const sent = w.tip(w.main);
    await w.send('T-1', 'wait g1', 'commit made1.txt');
    await w.send('T-2', 'wait g2', 'commit made2.txt');
    await w.send('T-3', 'wait g3');
    const first = w.move('first.txt');
    await arrives(w, first);

    w.line.cut = true;
    const second = w.move('second.txt');
    await until(() => /the newest \S+ is not on box1 yet/.test(w.notes('T-2')), 'the line about main');
    w.put('g1');
    expect(await w.began('T-2')).toBe(first); // it began by itself, with nobody connected
    expect((await w.ended('T-1')).base).toBe(sent);

    w.line.cut = false;
    await arrives(w, second);
    w.put('g2');
    expect(await w.began('T-3')).toBe(second);
    // Main is taken back here. What T-3 got with it is still not its own work.
    w.git(w.root, 'reset', '-q', '--hard', first);
    w.put('g3');

    expect(await w.finish('T-1')).toMatchObject({ outcome: 'done', commits: 1 });
    expect(await w.finish('T-2')).toMatchObject({ outcome: 'done', commits: 1 });
    expect(await w.finish('T-3')).toMatchObject({ done: false, outcome: 'no-commit', commits: 0 });
    expect(w.tip('queue/T-1~1')).toBe(sent);
    expect(w.tip('queue/T-2~1')).toBe(first);
  }, TEST_MS);

  it('from the commit it was sent with when main was rewritten, or when its branch has commits from an earlier round', async () => {
    const w = world();
    const project = 'demo';
    const { repo } = (await w.call('prepare', undefined, { project })) as { repo: string };
    const old = w.tip(w.main);
    const round = w.git(w.root, 'commit-tree', `${old}^{tree}`, '-p', old, '-m', 'round 1');
    const newer = w.move('newer.txt');
    const rewritten = w.git(w.root, 'commit-tree', `${old}^{tree}`, '-m', 'another start');
    const push = (sha: string, ref: string) => w.git(w.root, 'push', '-q', repo, `+${sha}:${ref}`);
    push(old, 'refs/ravenseat/sent/x');
    push(round, 'refs/ravenseat/sent/y');
    push(newer, BASE_REF);
    const start = (id: string, base: string, ...steps: string[]) =>
      w.call('start', `${id}-a1`, { project, branch: `queue/${id}`, base, mission: steps.join('\n'), list: true, program: process.execPath, args: [w.at('client.cjs'), `RVS_REPORT_FILE=${w.at(`${id}.txt`)}`], author: { name: 'Main User', email: 'main@example.invalid' } });
    await start('A', old, 'wait a');
    await start('B', round, 'wait b');
    await start('C', old, 'wait c');
    expect(await w.began('A')).toBe(newer);
    w.put('a');
    expect(await w.began('B')).toBe(round);
    push(rewritten, BASE_REF);
    w.put('b');
    expect(await w.began('C')).toBe(old);
    w.put('c');
    expect(await w.ended('C')).toMatchObject({ reason: 'done', tip: old, base: old });
    expect(await w.ended('B')).toMatchObject({ tip: round });
  }, TEST_MS);
});

const launched = (machine?: string, more: Obj = {}) => ({
  status: 'running',
  attempts: [{ id: 'a1', state: 'running', round: 0, launched: { at: new Date().toISOString(), mode: 'local', ...(machine ? { machine } : {}), ...more } }],
});

describe('what is out of date is said here', () => {
  it('set done or cancelled, and edit, say in one line that the other machine still has the task; not for one that is home, or here', () => {
    const p = project([task('A', launched('mac-mini')), task('B', launched()), task('C', launched('mac-mini')), task('D', launched('mac-mini'))]);
    const report = path.join(p.scratch, 'C', 'track-result.md');
    const files = CR.runFiles(report, 'a1');
    fs.mkdirSync(path.dirname(files.finish), { recursive: true });
    fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'C', attempt_id: 'a1', done: true, outcome: 'done', finished_at: new Date().toISOString() }));
    p.patch('C', (o) => (o.attempts![0].launched = { at: '2026-12-27T12:00:00.000Z', mode: 'local', machine: 'mac-mini', report_file: report, heartbeat_file: files.beat, pid: 999_999_99 }));
    const said = (...args: string[]) => {
      const r = p.run(args);
      expect(r.code, r.error).toBe(0);
      return r.out.split('\n').filter((l) => l.includes('still has the task'));
    };
    const line = (id: string) => expect.stringMatching(new RegExp(`^${id}: mac-mini still has the task as it was sent\\. Next: ravenseat machines stop ${id}`));
    expect(said('edit', 'A', '--description', 'new')).toEqual([line('A')]);
    expect(said('edit', 'A', '--description', 'newer', '--answer-json')).toHaveLength(1);
    expect(said('set', 'A', 'cancelled')).toEqual([line('A')]);
    expect(said('set', 'D', 'done', '--without-cost')).toEqual([line('D')]);
    for (const id of ['B', 'C']) {
      expect(said('edit', id, '--description', 'new'), id).toEqual([]);
      expect(said('set', id, 'cancelled'), id).toEqual([]);
    }
  }, TEST_MS);

  it('a text conflict is found when the work comes home: the delivery is recorded, a fix round is named and no review starts; solved, it is received', () => {
    const p = project([task('A', launched('mac-mini')), task('B', launched())]);
    for (const id of ['A', 'B']) {
      p.branch(id);
      p.report(id, RESULT(id));
      fs.writeFileSync(path.join(p.repo, `${id}.txt`), 'main has its own\n');
      p.g(['add', '-A']);
      p.g(['commit', '-q', '-m', `main ${id}`]);
    }
    const wt = p.worktree('A');
    const a = p.run(['receive', 'A']);
    expect(a.code, a.out).toBe(1);
    expect(a.out).toContain("NOT DONE: A's trial merge with main is red; no review and no merge.");
    expect(a.out).toContain('The work from mac-mini conflicts with main in 1 file(s):');
    expect(a.out).not.toMatch(/reviewer-/);
    const o = p.find('A') as Obj;
    expect(o).toMatchObject({ result: { status: 'DONE' }, merge_conflict: { source: 'reentry', files: [{ file: 'A.txt' }] } });
    expect(o.attempts[0]).toMatchObject({ state: 'ended' });
    expect(o.attempts).toHaveLength(2); // the fix round
    expect(o.review_reviewers).toBeUndefined();

    // Built here: as before, the merge finds it.
    expect(p.run(['receive', 'B']).out).not.toContain('trial merge with main');

    p.g(['switch', '-q', 'queue/A'], wt); // the fix round's start freed the branch
    fs.writeFileSync(path.join(wt, 'A.txt'), 'both\n');
    p.g(['commit', '-q', '-am', 'mine'], wt);
    p.g(['merge', '-q', '-X', 'ours', '-m', 'main in', 'main'], wt);
    p.report('A-r1', RESULT('A').replace('commits=1', 'commits=3'));
    const again = p.run(['receive', 'A']);
    expect(again.out).not.toContain('trial merge with main');
    expect(p.find('A').merge_conflict).toBeUndefined();
    expect(p.find('A').status).toBe('review');
  }, TEST_MS);
});
