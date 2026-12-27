/* e2e-ok: runs queue.mjs start, fill and resume in temporary repos with a small `machines` plugin (what a start on another machine leaves in the queue) */
// =============================================================
// machineStart.test.ts: `ravenseat start <id> --machine <name>` (MACH-START-1): one task goes to another machine through the
// plugin `machines`, and every other start stays as it was.
//
// The rules (plan, the launch file, the mission text, the task field) are tested as functions; what the queue looks like
// after a start, a failed start and a resume shows only in the real command, with a small plugin that writes down what it got.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { type Attempt, SCRIPTS, project, registerTempCleanup, task } from '../../__tests__/helpers/queueAttemptProject';

registerTempCleanup();

const require = createRequire(import.meta.url);
type Row = Record<string, unknown>;
type Planned = { d: Row; cfg: Row };
const lib = (name: string) => require(path.join(SCRIPTS, 'lib', name));
const CLN = lib('clientLaunch.js') as {
  plan: (d: Row[], cfg: Row, o?: Row) => { launch: Planned[]; agent: Row[]; held: Row[] };
  applyLaunchFailed: (t: Row, o: Row) => Row;
};
const TL = lib('trackLauncher.js') as { buildLaunchPayload: (d: Row, o?: Row) => Row };
const CLOUD = lib('logic/cloud.js') as {
  machinePackage: (o: Row, queue: Row, v: Row) => string;
  cloudPackage: (o: Row, queue: Row, v: Row) => string;
};
const TF = lib('taskFields.js') as { dropQueueOwned: (t: Row) => string[]; queueOwned: (rule: string) => string[]; KNOWN: string[] };

const DIR = '.ravenseat/hooks/machines';
const OFF = 'ravenseat plugins enable machines';

/** A project with the plugin `machines`: it keeps each launch file, and `how` says how its next launch ends. */
function setUp(tasks = [task('A')], { on = true, config = {} as Row } = {}) {
  const p = project(tasks, { ...(on ? { hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] } } : {}), ...config });
  const dir = path.join(p.folder, ...DIR.split('/'));
  const seen = path.join(p.folder, 'seen.jsonl');
  const how = path.join(p.folder, 'how.txt');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'ravenseat-plugin.json'),
    JSON.stringify({ format: 1, name: 'machines', version: '1.0.0', title: 'Machines', run: ['node', 'index.cjs'], events: ['after.merge'], needs: ['decide'] }),
  );
  fs.writeFileSync(
    path.join(dir, 'index.cjs'),
    [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "if (process.env.RAVENSEAT_HOOK_EVENT !== 'launch') process.exit(0);",
      "const f = JSON.parse(fs.readFileSync(process.env.RAVENSEAT_LAUNCH_FILE, 'utf8'));",
      `fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify(f) + '\\n');`,
      `fs.copyFileSync(${JSON.stringify(path.join(p.folder, 'queue.json'))}, ${JSON.stringify(path.join(p.folder, 'during.json'))});`,
      `const how = fs.existsSync(${JSON.stringify(how)}) ? fs.readFileSync(${JSON.stringify(how)}, 'utf8') : 'ok';`,
      "if (how === 'fail') process.exit(4);",
      "if (how === 'slow') setTimeout(() => {}, 60000);",
      'else {',
      '  const beat = path.join(path.dirname(f.report_file), `run-beat-${f.attempt_id}.json`);',
      '  fs.mkdirSync(path.dirname(beat), { recursive: true });',
      '  fs.writeFileSync(beat, JSON.stringify({ beatAt: new Date().toISOString() }));',
      '  console.log(JSON.stringify({ heartbeat_file: beat }));',
      '}',
      '',
    ].join('\n'),
  );
  const sent = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row) : []);
  const load = (value: string, args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { cwd: p.folder, env: { ...p.env, QUEUE_LOAD: value }, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  return { ...p, sent, load, ends: (word: string) => fs.writeFileSync(how, word) };
}

const descriptor = (id: string, over: Row = {}): Row => ({ task_id: id, track_id: id, attempt_id: 'a1', client: 'claude', class: 'K', ...over });

describe('which start goes to the other machine', () => {
  it('in one launch with two tasks, the one with machine goes to the plugin and the other keeps its agent line', () => {
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], { tracks: { launch: null } }, { hostId: 'claude' });
    expect(got.launch.map((x) => x.d.task_id)).toEqual(['A']);
    expect(got.agent.map((d) => d.task_id)).toEqual(['B']);
    expect(got.launch[0]!.cfg).toMatchObject({ pluginDecides: { launch: 'machines' }, tracks: { launch: null, launchRoles: ['track'] } });
  });

  it("a launcher of the user's own keeps the other task and never gets the one with machine", () => {
    const cfg = { tracks: { launch: ['node', 'own.js'], launchRoles: ['track'] }, pluginDecides: { order: 'mine' } };
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], cfg, { hostId: 'claude' });
    expect(got.launch.map((x) => (x.cfg.tracks as Row).launch)).toEqual([null, ['node', 'own.js']]);
    expect(got.launch[0]!.cfg.pluginDecides).toEqual({ order: 'mine', launch: 'machines' });
    expect(got.launch[1]!.cfg).toBe(cfg);
  });

  it('--no-launch holds the task with machine and gives it no agent line', () => {
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], {}, { noLaunch: true, hostId: 'claude' });
    expect(got.held.map((d) => d.task_id)).toEqual(['A']);
    expect(got.agent.map((d) => d.task_id)).toEqual(['B']);
  });

  it('the launch file names the machine, and has no such field without one', () => {
    expect(TL.buildLaunchPayload(descriptor('A', { machine: 'mac-mini' }))).toMatchObject({ machine: 'mac-mini' });
    expect(TL.buildLaunchPayload(descriptor('A'))).not.toHaveProperty('machine');
  });

  it('a start that failed takes machine off the task', () => {
    const t = { id: 'A', status: 'running', started: 'x', machine: 'mac-mini', attempts: [{ id: 'a1', state: 'reserved' }] };
    expect(CLN.applyLaunchFailed(t, { attemptId: 'a1', now: '2026-12-27T10:00:00.000Z' })).toEqual({
      id: 'A', status: 'waiting', attempts: [{ id: 'a1', state: 'ended', ended: '2026-12-27T10:00:00.000Z', outcome: 'launch-failed' }],
    });
  });
});

describe('the task field machine', () => {
  it('add drops it, and edit leaves it out', () => {
    expect(TF.KNOWN).toContain('machine');
    expect(TF.dropQueueOwned({ id: 'A', machine: 'mac-mini' })).toEqual(['machine']);
    expect(TF.queueOwned('command')).toContain('machine');
  });

  // e2e-ok: that neither command stores the field shows only in the queue file they write
  it('add and edit do not store it', () => {
    const p = setUp();
    const file = path.join(p.folder, 'new.json');
    fs.writeFileSync(file, JSON.stringify({ ...task('N'), machine: 'mac-mini' }));
    p.run(['add', '--file', file]);
    expect(p.find('N')).toMatchObject({ id: 'N' });
    expect(p.find('N')).not.toHaveProperty('machine');
    p.run(['edit', 'A', '--json', '{"machine":"mac-mini","title":"New title"}']);
    expect(p.find('A')).not.toHaveProperty('machine');
  }, 120_000);
});

describe('the mission for the other machine', () => {
  const root = 'C:\\work\\shop';
  const o: Row = {
    ...task('A'), acceptance: ['The page loads'], done_when: 'npx vitest run a.test.ts', bonus: [{ time: 't', text: 'Keep the name.' }], waiting_on: ['Q-1'],
  };
  const part: Row = { ...task('P'), status: 'waiting', folded_into: 'A', fold: { into: 'A', part: 'A.2' } };
  const queue: Row = { tasks: [o, part], resolved: ['Q-1'], question: {}, resolutions: { 'Q-1': { answer: 'Yes', by: 'owner', time: '2026-12-27T10:00:00.000Z' } } };
  const text = `Read ${root}\\docs\\a.md and C:/work/shop/src/b.ts first.`;

  it('has no path on main, no push line and no ravenseat command', () => {
    const got = CLOUD.machinePackage(o, queue, { text, roots: [root] });
    expect(got).not.toMatch(/C:[\\/]+work/i);
    expect(got).toContain('Read docs\\a.md and src/b.ts first.');
    expect(got).not.toMatch(/\bravenseat [a-z]/);
    expect(got).not.toMatch(/git push|git fetch|git checkout|CLOUD-|before push|push (only|it|that|the)/i);
    expect(got).toContain('Nothing is pushed');
    expect(got).toContain('RVS_REPORT_FILE');
    expect(got).toMatch(/RESULT status=DONE\|PARTIAL/);
    for (const kept of ['The page loads', 'npx vitest run a.test.ts', 'Keep the name.', '"Yes"']) expect(got).toContain(kept);
  });

  it('leaves the cloud package as it was', () => {
    const got = CLOUD.cloudPackage(o, queue, { text });
    for (const line of ['Push only branch queue/A to origin', 'and at the end, before push, whatever checks the project has. Ravenseat is not installed in this session', 'CLOUD-DONE A', '`ravenseat edit` refuses'])
      expect(got).toContain(line);
  });
});

describe('start --machine in the real command', () => {
  // e2e-ok: the queue, the launch file and the mission after a real start
  it('sends the task to the plugin, stores the machine, and later fill and resume never start it twice', () => {
    const p = setUp([task('A'), task('B')]);
    const r = p.run(['start', 'A', '--machine', 'mac-mini']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('LAUNCHED A');
    expect(r.out).not.toContain('ravenseat:track');
    expect(p.find('A')).toMatchObject({ status: 'running', machine: 'mac-mini', attempts: [{ state: 'running', launched: { machine: 'mac-mini' } }] });
    const [file] = p.sent();
    expect(file).toMatchObject({ task_id: 'A', machine: 'mac-mini', branch: 'queue/A' });
    const mission = fs.readFileSync(String(file!.prompt_file), 'utf8');
    expect(mission).toContain('Mission text for A.');
    expect(mission).not.toMatch(/\bravenseat [a-z]/);
    expect(mission).not.toContain('prepare-track');
    expect(mission).not.toContain(p.repo);

    // The machine has a task already.
    const busy = p.run(['start', 'B', '--machine', 'mac-mini']);
    expect(busy.code).not.toBe(0);
    expect(busy.error).toContain('mac-mini already has A');
    expect(p.find('B')).toMatchObject({ status: 'waiting' });
    expect(p.find('B')).not.toHaveProperty('machine');

    // New mission files for it would start a second run.
    const again = p.run(['fill', '--ids', 'A']);
    expect(again.code).not.toBe(0);
    expect(again.error).toContain('machines sync A');

    // The run there may still go on.
    const early = p.run(['resume', 'A', '--reason', 'context']);
    expect(early.code).not.toBe(0);
    expect(early.error).toContain('machines sync A');
    expect(p.find('A')).toMatchObject({ machine: 'mac-mini' });
    expect(p.sent()).toHaveLength(1);
  }, 240_000);

  // e2e-ok: the queue file as it is while the launcher runs, which is what a start that is cut off there leaves
  it('the attempt names the machine before the launch, in the same write as launcher_started', () => {
    const p = setUp();
    expect(p.run(['start', 'A', '--machine', 'mac-mini']).code).toBe(0);
    const during = JSON.parse(fs.readFileSync(path.join(p.folder, 'during.json'), 'utf8')) as { tasks: Row[] };
    expect(during.tasks[0]).toMatchObject({ launcher_started: { mode: 'local' }, attempts: [{ id: 'a1', state: 'reserved', launched: { machine: 'mac-mini' } }] });
    // Cut off there: the task is still known as sent away, so no round starts here.
    fs.copyFileSync(path.join(p.folder, 'during.json'), p.file);
    expect(p.run(['resume', 'A', '--reason', 'context']).error).toContain('machines sync A');
  }, 120_000);

  // e2e-ok: the round's own agent line and the task after a real resume
  it('resume after a finished remote round starts the fix round here and leaves machine off the task', () => {
    const p = setUp();
    expect(p.run(['start', 'A', '--machine', 'mac-mini']).code).toBe(0);
    const [file] = p.sent();
    const at = path.dirname(String(file!.report_file));
    fs.writeFileSync(path.join(at, 'run-beat-a1.json'), JSON.stringify({ beatAt: '2026-12-01T10:00:00.000Z' }));
    const finish = { schema: 'ravenseat.run.v1', task_id: 'A', attempt_id: 'a1', outcome: 'crashed', done: false, exit_code: 1, commits: 0, ahead: 0, finished_at: new Date().toISOString() };
    fs.writeFileSync(path.join(at, 'run-finish-a1.json'), JSON.stringify(finish));
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('RESUME A-r1');
    expect(r.out).toContain('ravenseat:track');
    expect(p.find('A')).not.toHaveProperty('machine');
    expect(p.sent()).toHaveLength(1);
  }, 240_000);

  // e2e-ok: only the real command shows that nothing runs here and what the task looks like afterwards
  it('with the plugin off, the task starts nothing here and is waiting afterwards', () => {
    const p = setUp([task('A')], { on: false });
    const r = p.run(['start', 'A', '--machine', 'mac-mini']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('LAUNCH FAILED A');
    expect(r.error).toContain(OFF);
    expect(`${r.out}${r.error}`).not.toContain('is used');
    expect(r.out).not.toContain('ravenseat:track');
    const t = p.find('A');
    expect(t).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });
    for (const f of ['machine', 'started', 'launcher_started']) expect(t).not.toHaveProperty(f);
    expect(t.attempts![0]).not.toHaveProperty('launched');
    expect(p.sent()).toEqual([]);
  }, 120_000);

  // e2e-ok: what is left on the task after a launcher that really exits or is really stopped
  it('a launcher that fails leaves no machine, and one that times out leaves the name on its attempt', () => {
    const p = setUp([task('A')], { config: { tracks: { launchTimeoutSec: 3 } } });
    p.ends('fail');
    const failed = p.run(['start', 'A', '--machine', 'mac-mini']);
    expect(failed.error).toContain('LAUNCH FAILED A: the plugin machines exited 4');
    expect(p.find('A').status).toBe('waiting');
    expect(p.find('A')).not.toHaveProperty('machine');
    expect(p.find('A').attempts!.at(-1)).not.toHaveProperty('launched');

    p.ends('slow');
    const slow = p.run(['start', 'A', '--machine', 'mac-mini']);
    expect(slow.error).toContain('timed out');
    expect(p.find('A').status).toBe('waiting');
    expect(p.find('A')).not.toHaveProperty('machine');
    expect(p.find('A').attempts!.at(-1) as Attempt).toMatchObject({ outcome: 'launch-failed', launched: { machine: 'mac-mini' } });
  }, 240_000);

  // e2e-ok: the guards read the measured load inside the real command
  it('works while the load guard stops a local start, and a blocker, the free-disk floor and a full machine still stop it', () => {
    const p = setUp([task('A'), task('B', { depends_on: ['A'] }), task('C')]);
    const full = 'free=1,disk=100';
    const here = p.load(full, ['start', 'A']);
    expect(here.code, here.error).toBe(7);
    const blocked = p.load(full, ['start', 'B', '--machine', 'mac-mini']);
    expect(blocked.error).toContain('B cannot be started');
    const disk = p.load('free=1,disk=1', ['start', 'A', '--machine', 'mac-mini']);
    expect(disk.code).not.toBe(0);
    expect(disk.error).toMatch(/disk/i);
    expect(p.queue().tasks.map((t) => [t.status, t.machine])).toEqual([['waiting', undefined], ['waiting', undefined], ['waiting', undefined]]);
    const there = p.load(full, ['start', 'A', '--machine', 'mac-mini']);
    expect(there.code, there.error).toBe(0);
    expect(p.find('A')).toMatchObject({ status: 'running', machine: 'mac-mini' });
  }, 240_000);

  // e2e-ok: refused before the queue file is written
  it('refuses a bad name, a missing name and a task with migrations before the queue changes', () => {
    const p = setUp([task('A'), task('M', { migr_tens: 1 })], { config: { migrations: { folder: 'migrations' } } });
    const before = fs.readFileSync(p.file, 'utf8');
    for (const args of [['A', '--machine', '../x'], ['A', '--machine'], ['A', '--machine', '--force'], ['A', '--machine', 'Mac mini']]) {
      const r = p.run(['start', ...args]);
      expect(r.code, args.join(' ')).not.toBe(0);
      expect(r.error, args.join(' ')).toContain('--machine <name>');
    }
    const migr = p.run(['start', 'M', '--machine', 'mac-mini', '--force']);
    expect(migr.error).toContain('migrations');
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);
    expect(p.sent()).toEqual([]);
  }, 240_000);

  // e2e-ok: a host that ends every run with its command is named by the environment of the real process
  it('refuses on a host that ends every run with its command', () => {
    const p = setUp();
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'start', 'A', '--machine', 'mac-mini'], { cwd: p.folder, env: { ...p.env, RAVENSEAT_HOST: 'antigravity' }, encoding: 'utf8', windowsHide: true });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('ends every run');
    expect(p.find('A').status).toBe('waiting');
  }, 120_000);

  // e2e-ok: the whole output, launch file and task of a start and a fill without --machine
  it('without --machine the launch file, the printed lines and the queue have nothing new', () => {
    const p = setUp([task('A'), task('B')], { config: { pluginDecides: { launch: 'machines' } } });
    const r = p.run(['fill', '--max', '1']);
    expect(r.code, r.error).toBe(0);
    const [file] = p.sent();
    expect(Object.keys(file!)).toEqual([
      'schema', 'mode', 'role', 'reason', 'task_id', 'track_id', 'attempt_id', 'client', 'class', 'delivery', 'model', 'effort', 'branch', 'base_branch', 'base_sha',
      'root', 'worktree', 'prompt_file', 'report_file', 'scratchpad', 'work_folder', 'paused_accounts',
    ]);
    expect(path.basename(String(file!.prompt_file))).toBe('prompt-A.md');
    expect(JSON.stringify(p.queue())).not.toContain('"machine"');

    const own = setUp();
    const plain = own.run(['start', 'A']);
    expect(plain.code, plain.error).toBe(0);
    expect(plain.out.split('\n')[0]).toMatch(/^Started A: branch queue\/A, estimate /);
    expect(plain.out).toContain('ravenseat:track');
    expect(plain.out).not.toMatch(/FILLED|LAUNCHED|machine/);
    expect(JSON.stringify(own.queue())).not.toContain('"machine"');
    expect(own.sent()).toEqual([]);
  }, 240_000);
});
