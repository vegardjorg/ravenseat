// =============================================================
// queueAttempt-compat.test.ts: agents cannot edit attempts, and an old queue.json reads as before (compatibility),
// split from queueAttempt.test.ts (TEST-SPLIT-1). Also start --machine (MACH-START-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  RESULT,
  SCRIPTS,
  project,
  registerTempCleanup,
  startPayload,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('agents cannot edit attempts', () => {
  it('edit and add drop the field', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const before = p.find('A').attempts;
    const fake = [{ id: 'a9', state: 'ended' }];
    expect(p.run(['edit', 'A', '--json', JSON.stringify({ attempts: fake, value: 7 }), '--by', 'owner']).code).toBe(0);
    expect(p.find('A').attempts).toEqual(before);
    expect(p.find('A').value).toBe(7);
    const add = p.run(['add', '--json', JSON.stringify(task('N', { attempts: [{ id: 'a1', state: 'running' }], content_min: 120 }))]);
    expect(add.code, add.error).toBe(0);
    expect(p.find('N')).not.toHaveProperty('attempts');
  });

  it('edit-many refuses it', () => {
    const p = project([task('A')]);
    const f = path.join(p.folder, 'many.json');
    fs.writeFileSync(f, JSON.stringify([{ id: 'A', attempts: [] }]));
    const r = p.run(['edit-many', '--file', f]);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/unknown field attempts/);
  });

  it('the push guard denies a queue agent ravenseat attempt, list and close alike', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const G = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js') as {
      assess: (command: string, o: Record<string, unknown>) => { decision?: string; reason?: string } | null;
    };
    for (const command of ['ravenseat attempt close A --outcome abandoned', 'ravenseat attempt list A', 'node scripts/orchestrator/queue.mjs attempt close A']) {
      const v = G.assess(command, {
        baseBranch: 'main',
        migrations: {},
        deployCommands: [],
        guardedTypes: new Set(['track']),
        knownPackage: () => true,
        agentType: 'track',
        branch: 'queue/A',
      });
      expect(v?.decision, command).toBe('deny');
      expect(v?.reason).toMatch(/not for queue agents/);
    }
  });

  it('the mission text does not mention attempts', () => {
    const p = project([task('A')]);
    p.run(['fill']);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A.md'), 'utf8')).not.toMatch(/attempts\b/);
  });
});

// Not about attempts: here so that it needs no new E2E file (the e2eFiles ratchet). The rules are unit tests in
// lib/__tests__/reviewSlots.test.ts; this shows that a real fill prints the line (cli/events.mjs roundHintLines).
describe('DOMAIN-CAP-REVIEW-1: fill names the limit that holds a ready task', () => {
  it('acceptance 3: one line with the task, the limit and its number, and none for an uncommitted file', () => {
    const core = { domain: 'core' };
    const p = project([
      task('A', { ...core, status: 'running', started: new Date().toISOString() }),
      task('R1', { ...core, status: 'review' }),
      task('N1', { ...core, value: 9 }),
      task('N2', core),
      task('N3', { ...core, owned_files: ['README.md'] }),
    ]);
    fs.writeFileSync(p.file, JSON.stringify({ ...p.queue(), limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 1, maxDb: 6 } }));
    // Another session works in N3's file, so not only the limit stops it: it is not counted in the line.
    fs.appendFileSync(path.join(p.repo, 'README.md'), 'changed\n');
    const f = p.run(['fill']);
    expect(f.code, f.error).toBe(0);
    expect(f.out).toContain('Nothing can start now');
    expect(f.out.split(/\r?\n/).filter((l) => l.includes('maxPerDomain'))).toEqual([
      'HELD BY A LIMIT N1: a slot is free, but 1 task(s) in the domain core run already (limit maxPerDomain 1). 1 more ready task(s) wait on a limit too.',
    ]);
  });
});

// Here so that it needs no new E2E file (the e2eFiles ratchet). The rules are unit tests in lib/__tests__/machineStart.test.ts;
// these show what a start on another machine leaves in the queue, with a small plugin that writes down what it got.
describe('MACH-START-1: start --machine', () => {
  type Row = Record<string, unknown>;
  const DIR = '.ravenseat/hooks/machines';

  /** A project with the plugin `machines`: it keeps each launch file and the queue as it was then; `ends` says how its next launch ends. */
  function setUp(tasks = [task('A')], { on = true, config = {} as Row } = {}) {
    const p = project(tasks, { ...(on ? { hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] } } : {}), ...config });
    const dir = path.join(p.folder, ...DIR.split('/'));
    const [seen, how, during] = ['seen.jsonl', 'how.txt', 'during.json'].map((f) => path.join(p.folder, f)) as [string, string, string];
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
        `fs.copyFileSync(${JSON.stringify(p.file)}, ${JSON.stringify(during)});`,
        `const how = fs.existsSync(${JSON.stringify(how)}) ? fs.readFileSync(${JSON.stringify(how)}, 'utf8') : 'ok';`,
        "if (how === 'fail') process.exit(4);",
        "if (how === 'off ' + f.machine) { console.error(f.machine + ' takes no task now: ' + f.machine + ' does not answer'); process.exit(1); }",
        "if (how === 'slow') setTimeout(() => {}, 60000);",
        // A list (MACH-MANY-3): each gets the start file and the state that the real plugin writes, and an answer. 'cut': none has an answer.
        'else if (f.list) {',
        '  const answers = {};',
        '  for (const p of f.list.map((x) => JSON.parse(fs.readFileSync(x, "utf8")))) {',
        '    const at = (n) => path.join(path.dirname(p.report_file), `run-${n}-${p.attempt_id}.json`);',
        '    fs.mkdirSync(path.dirname(at("beat")), { recursive: true });',
        '    fs.writeFileSync(at("start"), JSON.stringify(p));',
        '    if (how === "cut") continue;',
        '    fs.writeFileSync(at("beat"), JSON.stringify({ beatAt: new Date().toISOString() }));',
        '    fs.writeFileSync(at("remote"), JSON.stringify({ asked: true, waits: true, home: null }));',
        "    answers[p.task_id] = { heartbeat_file: at('beat'), note: 'on ' + f.machine + ', waits for its turn there' };",
        '  }',
        "  if (how === 'cut') process.exit(3);",
        '  fs.writeFileSync(f.answers, JSON.stringify(answers));',
        '} else {',
        '  const beat = path.join(path.dirname(f.report_file), `run-beat-${f.attempt_id}.json`);',
        '  fs.mkdirSync(path.dirname(beat), { recursive: true });',
        '  fs.writeFileSync(beat, JSON.stringify({ beatAt: new Date().toISOString() }));',
        "  console.log(JSON.stringify({ heartbeat_file: beat, note: 'on ' + f.machine + ', waits for its turn there' }));",
        '}',
        '',
      ].join('\n'),
    );
    const sent = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row) : []);
    const withEnv = (env: Record<string, string>, args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { cwd: p.folder, env: { ...p.env, ...env }, encoding: 'utf8', windowsHide: true });
      return { code: r.status, out: r.stdout, error: r.stderr };
    };
    return { ...p, during, sent, withEnv, ends: (word: string) => fs.writeFileSync(how, word) };
  }

  type Call = { args: string[]; says: string; host?: string; rm?: string };

  /**
   * Several refused calls of start, fill and resume (the real command functions of cli/run.mjs) in ONE process, since a
   * process each made this file slow. cli/context.mjs keeps the arguments in one array, which each call gets anew, and
   * process.exit ends only that call. `rm`: a file taken away before the call. Each must exit 1, say `says` and start nothing.
   */
  function refusedInOneProcess(p: ReturnType<typeof setUp>, calls: Call[]) {
    const url = (f: string) => JSON.stringify(pathToFileURL(path.join(SCRIPTS, f)).href);
    const file = path.join(p.folder, 'calls.mjs');
    fs.writeFileSync(
      file,
      [
        "import fs from 'node:fs';",
        `const calls = ${JSON.stringify(calls)};`,
        `process.argv = [process.argv[0], ${JSON.stringify(path.join(SCRIPTS, 'queue.mjs'))}, 'start'];`,
        `const { a } = await import(${url('cli/context.mjs')});`,
        `const run = await import(${url('cli/run.mjs')});`,
        'const commands = { start: run.cmdStart, fill: run.cmdFill, resume: run.cmdResume };',
        'const { exit } = process;',
        'const { log, error } = console;',
        'const got = [];',
        'for (const c of calls) {',
        "  const r = { code: null, out: '', error: '' };",
        '  a.splice(0, a.length, ...c.args);',
        '  if (c.host) process.env.RAVENSEAT_HOST = c.host;',
        '  if (c.rm) fs.rmSync(c.rm);',
        "  console.log = (...x) => { r.out += x.join(' ') + '\\n'; };",
        "  console.error = (...x) => { r.error += x.join(' ') + '\\n'; };",
        "  process.exit = (code) => { r.code ??= code; throw new Error('exit'); };",
        '  try { await commands[c.args[0]](); } catch (e) { if (r.code === null) r.error += e.stack; }',
        '  got.push(r);',
        '}',
        'process.exit = exit;',
        'Object.assign(console, { log, error });',
        "console.log('CALLS ' + JSON.stringify(got));",
        '',
      ].join('\n'),
    );
    const r = spawnSync(process.execPath, [file], { cwd: p.folder, env: p.env, encoding: 'utf8', windowsHide: true });
    const line = r.stdout.split('\n').find((l) => l.startsWith('CALLS '));
    expect(line, r.stderr).toBeDefined();
    const got = JSON.parse(line!.slice(6)) as { code: number | null; out: string; error: string }[];
    expect(got).toHaveLength(calls.length);
    for (const [i, c] of calls.entries()) {
      const what = `${c.args.join(' ')}${c.rm ? ' (no finish file)' : ''}`;
      expect.soft(got[i]!.code, what).toBe(1);
      expect.soft(got[i]!.error, what).toContain(c.says);
      expect.soft(got[i]!.out, what).not.toContain('ravenseat:track');
    }
  }

  it('sends the task to the plugin with the machine on its attempt before the launch, and nothing starts it a second time', () => {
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
    expect(mission).not.toMatch(/\bravenseat [a-z]|prepare-track/);
    expect(mission).not.toContain(p.repo);

    // The run there may still go on.
    refusedInOneProcess(p, [
      { args: ['start', 'A', '--machine', 'mac-mini'], says: 'machines sync A' },
      { args: ['fill', '--ids', 'A'], says: 'machines sync A' },
      { args: ['resume', 'A', '--reason', 'context'], says: 'machines sync A' },
    ]);
    expect(p.find('B').status).toBe('waiting');
    expect(p.find('B')).not.toHaveProperty('machine');
    expect(p.find('A').machine).toBe('mac-mini');

    // The queue as it was while the launcher ran: a start that is cut off there is still known as sent away.
    const during = JSON.parse(fs.readFileSync(p.during, 'utf8')) as { tasks: Row[] };
    expect(during.tasks[0]).toMatchObject({ launcher_started: { mode: 'local' }, attempts: [{ id: 'a1', state: 'reserved', launched: { machine: 'mac-mini' } }] });
    fs.copyFileSync(p.during, p.file);
    expect(p.run(['resume', 'A', '--reason', 'context']).error).toContain('machines sync A');
    expect(p.sent()).toHaveLength(1);
  });

  it('one command shares tasks out over three machines, past one that is off and a task that is blocked, and again sends nothing twice', () => {
    const p = setUp([task('A'), task('B'), task('C'), task('E'), task('D', { depends_on: ['X'] }), task('X')]);
    p.ends('off box2');
    // box3 runs three at once, as its folder on this computer says.
    const box3 = path.join(p.folder, 'home', '.ravenseat', 'machines', 'box3');
    fs.mkdirSync(box3, { recursive: true });
    fs.writeFileSync(path.join(box3, 'limit.json'), '{"at_once":3}\n');
    const home = { HOME: path.join(p.folder, 'home'), USERPROFILE: path.join(p.folder, 'home') };
    const send = ['start', 'A', 'B', 'C', 'E', 'D', '--machine', 'box1,box2,box3'];
    const r = p.withEnv(home, send);
    const lines = r.out.trim().split('\n');
    expect(lines.at(-1), r.error).toBe('Sent 4: box1 1, box2 0, box3 3. What runs and what waits there: ravenseat machines status');
    // The machines are sent to at the same time, so the lines come in the order the starts end.
    expect(lines.slice(0, -1).sort()).toEqual([
      'A: sent to box3, waits for its turn there.',
      'B: sent to box3, waits for its turn there.',
      'C: sent to box1, waits for its turn there.',
      expect.stringMatching(/^D: NOT sent: D cannot be started: .*X/),
      'E: sent to box3, waits for its turn there.',
      'box2 takes no task now: box2 does not answer',
    ]);
    expect(r.code).toBe(1);
    expect(['A', 'B', 'C', 'E', 'D'].map((id) => [p.find(id).status, p.find(id).machine])).toEqual([['running', 'box3'], ['running', 'box3'], ['running', 'box1'], ['running', 'box3'], ['waiting', undefined]]);
    // One launch for each machine and round, however many tasks it has, and no worktree before the work comes home.
    const sent = p.sent().filter((f) => f.machine !== 'box2');
    expect(sent.flatMap((f) => (f.list as string[]).map((x) => path.basename(x))).sort()).toEqual(['launch-A.json', 'launch-B.json', 'launch-C.json', 'launch-E.json']);
    for (const f of sent.flatMap((x) => x.list as string[]).map((x) => JSON.parse(fs.readFileSync(x, 'utf8')) as Row)) {
      expect(fs.readFileSync(String(f.prompt_file), 'utf8')).toContain(`Mission text for ${f.task_id}.`);
      expect(f.later_worktree).toBe(true);
      expect(fs.existsSync(String(f.worktree))).toBe(false);
    }
    const before = p.sent().length;
    expect(p.withEnv(home, send).out).toContain('A: is on box3 already, so it was not sent again.');
    expect(p.sent()).toHaveLength(before);
  }, 120_000);

  // e2e-ok: only the real command shows one launch for the list and the same attempts after a cut. The domain rule with 50 tasks: machineStart.test.ts
  it('tasks of one domain go in one launch; after a cut the same command sends the same runs, and local starts go on', () => {
    const ids = ['M-1', 'M-2', 'M-3'];
    const lost = task('BAD', { domain: 'core', mission: 'docs/not-there.md' });
    const p = setUp([...ids.map((id) => task(id, { domain: 'core' })), lost, task('HERE', { domain: 'core' })], { config: { limits: { maxPerDomain: 1 } } });
    const send = ['start', ...ids, 'BAD', '--machine', 'box1'];
    p.ends('cut');
    const cut = p.run(send);
    expect(cut.out).toContain('BAD: NOT sent: BAD: could not find the mission file docs/not-there.md');
    expect(p.sent()).toHaveLength(1);
    expect(p.find('BAD')).toMatchObject({ status: 'waiting' });
    expect(p.find('M-3')).toMatchObject({ status: 'running', machine: 'box1', attempts: [{ id: 'a1' }] });

    p.ends('ok');
    const again = p.run(send);
    expect(again.out, again.error).toContain('Sent 3: box1 3.');
    expect(p.sent().map((f) => (f.list as string[]).length)).toEqual([3, 3]);
    expect(ids.map((id) => (p.find(id).attempts as Row[]).map((x) => `${x.id} ${x.state}`))).toEqual(ids.map(() => ['a1 running']));
    expect(p.run(send).out).toContain('Sent 0: box1 0.');
    expect(p.sent()).toHaveLength(2);

    const local = p.run(['start', 'HERE']);
    expect(local.code, local.error).toBe(0);
  }, 120_000);

  it('a run whose work is not home starts nothing here; once it has ended, resume starts the fix round here and leaves machine off the task', () => {
    const p = setUp();
    expect(p.run(['start', 'A', '--machine', 'mac-mini']).code).toBe(0);
    const at = path.dirname(String(p.sent()[0]!.report_file));
    fs.writeFileSync(path.join(at, 'run-beat-a1.json'), JSON.stringify({ beatAt: '2026-12-01T10:00:00.000Z' }));
    const ends = (outcome: string) => {
      const finish = { schema: 'ravenseat.run.v1', task_id: 'A', attempt_id: 'a1', outcome, done: false, exit_code: 1, commits: 0, ahead: 0, finished_at: new Date().toISOString() };
      fs.writeFileSync(path.join(at, 'run-finish-a1.json'), JSON.stringify(finish));
    };

    // Its run ended, but the work is still on the other machine: only the sync goes on. The last one: its follower here is
    // gone without a finish file (runner-gone).
    ends('not-home');
    refusedInOneProcess(p, [
      { args: ['fill', '--ids', 'A'], says: 'machines sync A' },
      { args: ['fill', '--only-rounds'], says: 'machines sync A' },
      { args: ['resume', 'A', '--reason', 'fix'], says: 'machines sync A' },
      { args: ['resume', 'A', '--reason', 'context'], says: 'machines sync A', rm: path.join(at, 'run-finish-a1.json') },
    ]);
    expect(p.find('A')).toMatchObject({ status: 'running', machine: 'mac-mini', attempts: [{ id: 'a1', state: 'running' }] });

    ends('crashed');
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('RESUME A-r1');
    expect(r.out).toContain('ravenseat:track');
    expect(p.find('A')).not.toHaveProperty('machine');
    expect(p.sent()).toHaveLength(1);
  });

  it('with the plugin off, the task starts nothing here and is waiting afterwards', () => {
    const p = setUp([task('A')], { on: false });
    const r = p.run(['start', 'A', '--machine', 'mac-mini']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('LAUNCH FAILED A');
    expect(r.error).toContain('ravenseat plugins enable machines');
    expect(`${r.out}${r.error}`).not.toMatch(/is used|ravenseat:track/);
    const t = p.find('A');
    expect(t).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });
    for (const f of ['machine', 'started', 'launcher_started']) expect(t).not.toHaveProperty(f);
    expect(t.attempts![0]).not.toHaveProperty('launched');
    expect(p.sent()).toEqual([]);
  });

  it('a launcher that fails leaves no machine, and one that times out leaves the name on its attempt', () => {
    const p = setUp([task('A')], { config: { tracks: { launchTimeoutSec: 3 } } });
    for (const [end, says] of [['fail', 'the plugin machines exited 4'], ['slow', 'timed out']] as const) {
      p.ends(end);
      expect(p.run(['start', 'A', '--machine', 'mac-mini']).error).toContain(says);
      expect(p.find('A')).toMatchObject({ status: 'waiting' });
      expect(p.find('A')).not.toHaveProperty('machine');
      const last = p.find('A').attempts!.at(-1)!;
      expect(last.outcome).toBe('launch-failed');
      expect((last.launched as Row | undefined)?.machine).toBe(end === 'slow' ? 'mac-mini' : undefined);
    }
  });

  it('works while the load guard stops a local start, and a blocker and the free-disk floor still stop it', () => {
    // The guard is off by default on macOS, so the test sets it.
    const p = setUp([task('A'), task('B', { depends_on: ['A'] })], { config: { loadGuard: { minFreeMemoryPct: 10 } } });
    const full = { QUEUE_LOAD: 'free=1,disk=100' };
    expect(p.withEnv(full, ['start', 'A']).code).toBe(7);
    expect(p.withEnv(full, ['start', 'B', '--machine', 'mac-mini']).error).toContain('B cannot be started');
    const disk = p.withEnv({ QUEUE_LOAD: 'free=1,disk=1' }, ['start', 'A', '--machine', 'mac-mini']);
    expect(disk.code).not.toBe(0);
    expect(disk.error).toMatch(/disk/i);
    expect(p.queue().tasks.map((t) => [t.status, t.machine])).toEqual([['waiting', undefined], ['waiting', undefined]]);
    const there = p.withEnv(full, ['start', 'A', '--machine', 'mac-mini']);
    expect(there.code, there.error).toBe(0);
    expect(p.find('A')).toMatchObject({ status: 'running', machine: 'mac-mini' });
  });

  it('a bad name, a task with migrations and a host that ends every run are refused before the queue changes; add and edit do not store the field', () => {
    const p = setUp([task('A'), task('M', { migr_tens: 1 })], { config: { migrations: { folder: 'migrations' } } });
    const before = fs.readFileSync(p.file, 'utf8');
    refusedInOneProcess(p, [
      ...[['../x'], [], ['--force'], ['Mac mini']].map((name) => ({ args: ['start', 'A', '--machine', ...name], says: '--machine <name>' })),
      { args: ['start', 'M', '--machine', 'mac-mini', '--force'], says: 'has migrations' },
      { args: ['start', 'A', '--machine', 'mac-mini'], host: 'antigravity', says: 'ends every run' },
    ]);
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);
    expect(p.sent()).toEqual([]);

    p.run(['add', '--json', JSON.stringify(task('N', { machine: 'mac-mini', content_min: 120 }))]);
    p.run(['edit', 'A', '--json', '{"machine":"mac-mini","value":7}', '--by', 'owner']);
    expect(p.find('A').value).toBe(7);
    for (const id of ['A', 'N']) expect(p.find(id)).not.toHaveProperty('machine');
  });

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
  });
});

describe('compatibility', () => {
  const VIEWS = [['show'], ['show', '--full'], ['state'], ['info', 'A'], ['activeOnes'], ['diagnose'], ['next'], ['deliveries'], ['blockers']];

  it('an old queue.json without attempts reads as before, and nothing writes the field until a start', () => {
    const old = task('A', { status: 'running', started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', migr_block: null });
    const p = project([old, task('B')]);
    for (const v of VIEWS) expect(p.run(v).code, v.join(' ')).toBe(0);
    expect(p.find('A')).not.toHaveProperty('attempts');
    expect(p.find('B')).not.toHaveProperty('attempts');
    expect(p.run(['attempt', 'list', 'A']).out).toMatch(/no attempts/);
    // An old running task delivers: receive works and writes no attempts.
    p.branch('A');
    p.report('A', RESULT('A'));
    expect(p.run(['receive', 'A']).code).toBe(0);
    expect(p.find('A')).not.toHaveProperty('attempts');
    expect(p.find('A').status).toBe('review');
  });

  it('an old running task can still be resumed; the new round is its first attempt', () => {
    const old = task('A', { status: 'running', started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', migr_block: null });
    const p = project([old]);
    p.branch('A');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.round])).toEqual([['a1', 1]]);
  });

  it('a queue.json with attempts reads in every status view and on the board', () => {
    const p = project([task('A'), task('B')]);
    p.run(['fill']);
    p.hook('SubagentStart', startPayload('agent1', p.transcript('agent1', 'A')));
    p.run(['attempt', 'list', 'A']);
    p.run(['attempt', 'close', 'B', '--outcome', 'abandoned']);
    for (const v of VIEWS) {
      const r = p.run(v);
      expect(r.code, `${v.join(' ')}: ${r.error}`).toBe(0);
      expect(r.out).not.toMatch(/undefined|\[object Object\]/);
    }
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const B = require('../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (q: unknown, o?: unknown) => unknown };
    expect(() => JSON.stringify(B.board(p.queue()))).not.toThrow();
    const takeover = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs')], {
      encoding: 'utf8',
      env: p.env,
      cwd: p.folder,
    });
    expect(takeover.status, takeover.stderr).toBe(0);
  });
});
