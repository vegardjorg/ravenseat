// =============================================================
// statusCli.test.ts: TOKEN-6 smoke test of `ravenseat status` (queue.mjs -> cli/status.mjs) against a temp project with a
// held gate slot, a queued waiter, a finished receive run and a running task. The shaping rules are unit tested in
// lib/__tests__/statusView.test.ts; this only checks that the command reads the queue's own folders and prints them.
// Also PLUGIN-EVENTS-1: the plugin event reader with real processes. A hung plugin never delays a command, no reader without
// a watching plugin, two starts give one reader, a hung plugin is ended with its child. Rules: lib/__tests__/pluginPump.test.ts.
// Also PLUGIN-ACT-1: a plugin that acts back, through real commands. Rules: lib/__tests__/pluginActions.test.ts.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { type Kept, endKept, keep } from './helpers/endKept';
import { GATE, RES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

registerTempCleanup();

const QUEUE = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const RAVENSEAT = path.join(path.dirname(QUEUE), 'ravenseat.mjs');
/* eslint-disable @typescript-eslint/no-require-imports */
const LIB= path.join(path.dirname(QUEUE), 'lib');
const PP = require(path.join(LIB, 'pluginPump.js'));
const QL = require(path.join(LIB, 'queueLock.js'));
const { alive, killTree } = require(path.join(LIB, 'treeRun.js'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-cli-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const data = path.join(root, 'q');
const gq = path.join(root, 'gq');
const started = new Date(Date.now() - 65_000).toISOString();
fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
seedQueue(data, { projects: {}, tasks: [{ id: 'CTX-1', title: 'context', domain: 'queue', mission: 'a running track', status: 'running', class: 'K', started }] });
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.json'), JSON.stringify({ id: 'receive-abc', command: 'receive', args: ['CTX-1'], startedAt: started }));
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.done.json'), JSON.stringify({ exit: 0 }));
fs.mkdirSync(path.join(gq, 'slot-0'), { recursive: true });
// The test process's own pid: alive while the command runs, so the slot is not stale.
fs.writeFileSync(path.join(gq, 'slot-0', 'holder.json'), JSON.stringify({ pid: process.pid, started, project: 'demo', kind: 'quick', track: 'CTX-1' }));
fs.writeFileSync(path.join(gq, 'slot-0', 'progress.json'), JSON.stringify({ command: 'npx vitest run a.test.ts b.test.ts', commandAt: started }));
fs.mkdirSync(path.join(gq, 'waiting'), { recursive: true });
fs.writeFileSync(path.join(gq, 'waiting', `${process.pid}-1.json`), JSON.stringify({ pid: process.pid, arrived: started, project: 'demo', kind: 'full', track: 'FF-1', class: 'track' }));

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k)) delete e[k];
  return { ...e, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl'), QUEUE_GATE_QUEUE_DIR: gq };
};
const run = (args: string[]) => spawnSync(process.execPath, [QUEUE, 'status', ...args], { env: env(), encoding: 'utf8', timeout: 60_000 });

describe('ravenseat status (queue.mjs against a temp project)', () => {
  it('prints the gates, the runs and the agents from the queue folders', () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/GATES 1 running, 1 waiting/);
    expect(r.stdout).toMatch(/CTX-1\s+quick\s+2 files {2}01:0\d {2}slot 1 {2}planned quick, running targeted/);
    expect(r.stdout).toMatch(/FF-1\s+QUEUED .*position 1 {2}planned full/);
    expect(r.stdout).toMatch(/receive-abc {2}receive CTX-1 {2}finished exit 0, output unread .*Next: .* receive --wait receive-abc/);
    expect(r.stdout).toMatch(/AGENTS 1 active/);
    expect(r.stdout).toMatch(/CTX-1 {2}running {2}K .*runs quick gates in slot 1/);
  });

  it('--gates --json gives only the gate part as one object', () => {
    const r = run(['--gates', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(Object.keys(o).sort()).toEqual(['at', 'gates']);
    expect(o.gates.rows[0]).toMatchObject({ track: 'CTX-1', files: 2, actual: 'targeted' });
  });

  // e2e-ok: status, pulse-check and wait are separate commands that share files; only the real ones show that they agree
  it('CDX-STATUS-1: a finished builder and a finished reviewer are named, and wait does not name the reviewer again', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    const q = p.queue();
    const review = path.join(p.folder, 'review-R');
    fs.mkdirSync(review);
    fs.writeFileSync(path.join(review, 'reviewer-reviewer.run.json'), JSON.stringify({ schema: 'ravenseat.helper.v1', run: 'r1', client: 'codex' }));
    fs.writeFileSync(path.join(review, 'reviewer-reviewer.state.json'), JSON.stringify({ run: 'r1', pid: 1, outcome: 'done', started_at: started }));
    q.tasks.push({ ...q.tasks[0], id: 'R-1', title: 'In review', status: 'review', branch: null, owned_files: ['lib/R.ts'], review_package: review } as never);
    p.setQueue(q);
    const said = p.run('status', '--agents');
    expect(said.code, said.error).toBe(0);
    expect(said.out).toMatch(/^A {2}running .*delivered \(DONE\), not received yet {2}Next: .*receive A$/m);
    expect(said.out).toMatch(/^SLOTS \d+ of \d+ in use/m);
    expect(p.run('pulse-check').out).toMatch(/^REVIEWER DONE R-1 reviewer: it answered\. Next: read /m);
    expect(p.run('wait', '--timeout', '0.001', '--check-min', '0').out).not.toContain('REVIEWER');
  }, 120_000);
});

// ---- PLUGIN-EVENTS-1: the plugin event reader next to real queue commands ---------------------------------------------
describe('the plugin event reader (lib/pluginPump.js) and queue commands', () => {
  let home = '';
  const kept: Kept = new Map();
  const childEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k) || k.toUpperCase() === 'HOME') delete e[k];
    return { ...e, ...extra };
  };
  const until = async (what: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return what();
  };
  const holder = () => QL.holderToken(QL.readState(path.join(home, 'q', PP.LOCK_NAME)))?.owner.pid;
  /** A project with one plugin, `hangs`, that writes its pid and never ends. */
  const setUp = (events: string[]) => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'status-pump-')));
    const dir = path.join(home, '.ravenseat', 'hooks', 'hangs');
    fs.mkdirSync(dir, { recursive: true });
    seedQueue(path.join(home, 'q'), { projects: {}, tasks: [] });
    fs.writeFileSync(path.join(home, 'queue.config.json'), JSON.stringify({ dataFolder: 'q' }));
    fs.writeFileSync(
      path.join(dir, 'ravenseat-plugin.json'),
      JSON.stringify({ format: 1, name: 'hangs', version: '1.0.0', title: 'Hangs on every batch', run: ['node', 'index.mjs'], events, timeoutSec: 60 }),
    );
    fs.writeFileSync(path.join(dir, 'index.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('q/pid', String(process.pid));\nsetInterval(() => {}, 1000);\n");
  };
  const queue = (...args: string[]) =>
    spawnSync(process.execPath, [QUEUE, ...args], { cwd: home, encoding: 'utf8', timeout: 60_000, windowsHide: true, env: childEnv({ QUEUE_ROOT: home, QUEUE_GIT: home }) });

  afterEach(async () => {
    // Only the processes this test started, by the pid each one wrote: the end of the reader can take the plugin along.
    endKept(kept, { how: killTree });
    await until(() => !PP.readerRuns(path.join(home, 'q')), 5_000);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it('a plugin that hangs never delays a queue command', async () => {
    setUp(['*']);
    const folder = path.join(home, 'q');
    const on = queue('plugins', 'enable', 'hangs');
    expect(on.stderr).toBe('');
    expect(on.status).toBe(0);
    expect(await until(() => PP.readerRuns(folder))).toBe(true);
    const reader = holder();
    keep(kept, Date.now(), reader);
    fs.appendFileSync(path.join(folder, 'times.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), event: 'gate' })}\n`);
    const pidFile = path.join(folder, 'pid');
    expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '')).toBe(true);
    const plugin = Number(fs.readFileSync(pidFile, 'utf8'));
    keep(kept, pidFile, plugin);

    const r = queue('status');
    expect(r.status, r.stderr).toBe(0);
    // The command is done, and the plugin still hangs, in the one reader.
    expect(alive(plugin)).toBe(true);
    expect(holder()).toBe(reader);
  }, 120_000);

  it('with only a direct event no command starts a reader', () => {
    setUp(['after.merge']);
    expect(queue('plugins', 'enable', 'hangs').status).toBe(0);
    expect(queue('status').status).toBe(0);
    expect(fs.existsSync(path.join(home, 'q', PP.LOCK_NAME))).toBe(false);
    expect(fs.existsSync(path.join(home, 'q', PP.STATE_DIR))).toBe(false);
  }, 120_000);

  it('two starts at once give one reader, and it ends when the plugin is turned off', async () => {
    setUp(['*']);
    const folder = path.join(home, 'q');
    const configFile = path.join(home, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ hooks: { '*': [{ plugin: 'hangs', cmd: ['node', '.ravenseat/hooks/hangs/index.mjs'] }] } }));
    const args = [path.join(LIB, 'pluginPump.js'), 'run', JSON.stringify({ root: home, folder, log: path.join(folder, 'times.jsonl'), configFile })];
    const readers = [1, 2].map(() => spawn(process.execPath, args, { cwd: home, env: childEnv(), stdio: 'ignore', windowsHide: true }));
    try {
      await Promise.race(readers.map((r) => new Promise((done) => r.on('exit', done)))); // the one without the lock
      expect(readers.filter((r) => r.exitCode === null)).toHaveLength(1);
      expect(PP.readerRuns(folder)).toBe(true);
      fs.writeFileSync(configFile, '{}');
      expect(await until(() => readers.every((r) => r.exitCode !== null))).toBe(true);
      expect(PP.readerRuns(folder)).toBe(false);
    } finally {
      for (const r of readers) r.kill();
    }
  }, 60_000);

  it('a plugin that starts a program and hangs: both are ended at the time limit', async () => {
    setUp(['*']);
    fs.writeFileSync(path.join(home, 'child.mjs'), 'setInterval(() => {}, 1000);\n');
    fs.writeFileSync(
      path.join(home, 'hang.mjs'),
      "import { spawn } from 'node:child_process';\nimport fs from 'node:fs';\nconst c = spawn(process.execPath, ['child.mjs'], { stdio: 'inherit', windowsHide: true });\nfs.writeFileSync('pid', process.pid + ' ' + c.pid);\nsetInterval(() => {}, 1000);\n",
    );
    const r = await PP.runProgram({ argv: [process.execPath, 'hang.mjs'], input: '{}', cwd: home, env: childEnv(), timeoutMs: 5_000 });
    expect(r).toMatchObject({ timedOut: true, refused: null });
    const pids = fs.readFileSync(path.join(home, 'pid'), 'utf8').split(' ').map(Number);
    expect(pids).toHaveLength(2);
    expect(await until(() => pids.every((pid) => !alive(pid)), 10_000)).toBe(true);
  }, 60_000);
});

// ---- PLUGIN-ACT-1: a plugin acts back, through the real commands (the rules: lib/__tests__/pluginActions.test.ts) ----------
describe('a plugin acts back (lib/pluginActions.js)', () => {
  type Row = Record<string, unknown>;
  /** The merge tests' project with the plugin `bot`, a proposal P-1 and an open question Q-1. */
  const setUp = (may: string[], script = '') => {
    const cmd = ['node', '.ravenseat/hooks/bot/index.mjs'];
    const p = project({ gates: { quick: [GATE] }, review: { missingStop: true }, hooks: { 'owner.needed': [{ plugin: 'bot', cmd, may }] } });
    const dir = path.join(p.folder, '.ravenseat', 'hooks', 'bot');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), script);
    const q = p.queue();
    q.tasks.push(
      { ...q.tasks[0], id: 'P-1', title: 'A proposal', status: 'proposed', started: null, branch: null, owned_files: ['lib/P.ts'] } as never,
      { ...q.tasks[0], id: 'W-1', title: 'Waits', status: 'waiting', started: null, branch: null, owned_files: ['lib/W.ts'], waiting_on: ['Q-1'] } as never,
    );
    Object.assign(q.tasks[0], { class: 'D' }); // a class that wants a review before its merge
    Object.assign(q, { question: { 'Q-1': { text: 'Which vendor?' } } });
    p.setQueue(q);
    const env = (more: Record<string, string> = {}) =>
      cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo, QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_MERGE_RUNNING: path.join(p.folder, 'runner.mjs'), ...more });
    /** A command as the plugin starts it itself. */
    const asPlugin = (args: string[], cwd = p.folder, more: Record<string, string> = {}) => runNode(RAVENSEAT, args, { env: env({ RAVENSEAT_PLUGIN: 'bot', ...more }), cwd });
    const log = (): Row[] => {
      const file = path.join(p.folder, 'hooks.log');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    };
    /** As the queue starts the hooks of an event: its own process, which starts the one that runs the returned list. */
    const fire = async (commands: number): Promise<Row[]> => {
      const file = path.join(p.folder, 'job.json');
      fs.writeFileSync(file, JSON.stringify({ event: 'owner.needed', payload: {}, folder: p.folder, root: p.folder }));
      const fired = runNode(path.join(LIB, 'userHooks.js'), ['fire', file], { env: env(), cwd: p.folder });
      expect(fired.code, fired.out).toBe(0);
      const done = () => log().filter((r) => String(r.result).startsWith('power'));
      const end = Date.now() + 60_000;
      while (done().length < commands && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      return done();
    };
    return { ...p, env, asPlugin, log, fire, task: (id: string) => p.queue().tasks.find((t) => t.id === id) as Row };
  };

  // e2e-ok: the event, its detached runner and a real merge must agree on who acts; only the processes show it
  it('answers, approves, changes a setting and merges, each recorded as hook:bot and none as the owner', async () => {
    const actions = [['resolve', 'Q-1', '--answer', 'Vendor A', '--by', 'owner'], ['approve', 'NOPE-1'], ['approve', 'P-1', '--by', 'owner'], ['settings', 'set', 'limits.maxConcurrent', '3', '--by', 'owner']];
    const own = "import { spawnSync } from 'node:child_process';\nconst r = spawnSync(process.execPath, [process.env.RAVENSEAT_CLI, 'show'], { encoding: 'utf8', windowsHide: true });\nif (r.status !== 0) throw new Error(r.stderr);\n";
    const p = setUp(['queue'], `${own}console.log(${JSON.stringify(JSON.stringify({ actions }))});\n`);
    const done = await p.fire(4);
    expect(p.log()[0]).toMatchObject({ hook: 'bot', result: 'ok' });
    expect(done.map((r) => [r.result, r.by]), JSON.stringify(done)).toEqual([['power', 'hook:bot'], ['power-failed', 'hook:bot'], ['power', 'hook:bot'], ['power', 'hook:bot']]);

    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    const received = p.run('receive', 'A');
    expect(received.code, received.out + received.error).toBe(0);
    // No review was made, so the merge needs its override flag: that is the plugin's too, with the power queue.
    const stopped = p.asPlugin(['merge', 'A', '--without-fill']);
    expect([stopped.code, stopped.stderr]).toEqual([1, expect.stringContaining('--allow-unreviewed')]);
    const merged = p.asPlugin(['merge', 'A', '--without-fill', '--allow-unreviewed']);
    expect(merged.code, merged.out).toBe(0);
    expect(p.g(['merge-base', 'develop', 'queue/A'])).toBe(p.tip()); // a real git merge; the fixture's runner only skips the done step
    expect(p.log().at(-1)).toMatchObject({ result: 'power', by: 'hook:bot', detail: 'ravenseat merge A, started by the plugin itself' });

    const q = p.queue() as Record<string, never>;
    expect(q.resolutions['Q-1']).toMatchObject({ answer: 'Vendor A', by: 'hook:bot' });
    expect(JSON.stringify(p.task('W-1'))).toContain('HOOK_ANSWER Q-1 (hook:bot): Vendor A');
    expect(p.task('P-1')).toMatchObject({ approved_by: 'hook:bot' });
    expect(q.limits).toMatchObject({ maxConcurrent: 3 });
    const times = fs.readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8');
    for (const text of [JSON.stringify(q), times]) expect(text).not.toMatch(/"(by|approved_by)":"(owner|theBoard)"/);
    expect(times).toContain('"by":"hook:bot"');
    expect(times).toContain('"event":"unreviewed-overridden"');
  }, 180_000);

  // e2e-ok: what heavy starts gets the plugin's variables from heavy's own process
  it('a returned command with queue in front, or in heavy, cannot add, turn on or update a plugin', async () => {
    const inHeavy = `node "${RAVENSEAT}" plugins enable bot`;
    const actions = [['queue', 'plugins', 'add', './x', '--yes'], ['queue', 'plugins', 'enable', 'bot'], ['queue', 'hooks', 'enable', 'bot'], ['queue', 'plugins', 'update', 'bot'], ['queue', 'heavy', '--', inHeavy]];
    const p = setUp(['all'], `console.log(${JSON.stringify(JSON.stringify({ actions }))});\n`);
    const config = fs.readFileSync(path.join(p.folder, 'queue.config.json'), 'utf8');
    const done = await p.fire(6); // the one in heavy has a row of its own, before the failed heavy
    expect(done.map((r) => r.result), JSON.stringify(done)).toEqual([...Array(5).fill('power-refused'), 'power-failed']);
    for (const r of done.slice(0, 5)) expect(r.detail).toContain('only you can');
    expect(fs.readFileSync(path.join(p.folder, 'queue.config.json'), 'utf8')).toBe(config);
  }, 120_000);

  // e2e-ok: each command reads its own arguments, so only the real ones show that none finds the owner after --
  it('nothing it does is recorded as the owner: words after --, added_by, and the commands that always write the owner', () => {
    const p = setUp(['all']);
    const before = JSON.stringify(p.queue());
    const refused: [string[], string][] = [
      [['approve', 'P-1', '--', '--by', 'owner'], 'with a bare "--"'],
      [['relay', 'A', 'go on', '--', '--by', 'owner'], 'with a bare "--"'],
      [['relay', 'A', 'go on', '--by', 'owner'], 'needs --by owner'],
      [['settings', 'set', 'limits.maxConcurrent', '3', '--', '--by', 'owner'], 'with a bare "--"'],
      [['plan', 'capture', 'An idea'], 'always recorded as you'],
      [['edit', 'P-1', '--json', '{"added_by":"hook:other"}'], 'cannot set added_by of P-1'],
    ];
    for (const [args, why] of refused) {
      const r = p.asPlugin(args);
      expect([r.code, r.stderr], args.join(' ')).toEqual([1, expect.stringContaining(why)]);
    }
    expect(JSON.stringify(p.queue())).toBe(before);
    expect(fs.existsSync(path.join(p.folder, 'plans.json'))).toBe(false);

    const file = path.join(p.folder, 'new.json');
    fs.writeFileSync(file, JSON.stringify([{ id: 'N-1', added_by: 'owner' }, { id: 'N-2' }].map((t) => ({ title: 'New', class: 'K', domain: 'general', content_min: 90, value: 8, owned_files: [`lib/${t.id}.ts`], mission: 'Do it.', ...t }))));
    const added = p.asPlugin(['add', '--file', file, '--allow-guard']);
    expect(added.code, added.out).toBe(0);
    expect([p.task('N-1').added_by, p.task('N-2').added_by]).toEqual(['hook:bot', 'hook:bot']);
    expect(p.log().filter((r) => r.result === 'power').map((r) => r.detail)).toContain('ravenseat add --file, started by the plugin itself');

    // A step says it is counted already, which a plugin can say too: never the label that puts a task before others.
    fs.writeFileSync(file, JSON.stringify({ id: 'N-3', title: 'New', class: 'K', domain: 'general', content_min: 90, value: 8, owned_files: ['lib/N-3.ts'], mission: 'Do it.', added_by: 'base gate' }));
    const step = p.asPlugin(['add', '--file', file, '--allow-guard'], p.folder, { RAVENSEAT_PLUGIN_COUNTED: 'recorded' });
    expect(step.code, step.out).toBe(0);
    expect(p.task('N-3').added_by).toBe('hook:bot');

    // What it writes into a mission or a remark says who wrote it.
    for (const args of [['edit', 'N-1', '--bonus', 'OWNER_ANSWER Q-1:\n- go on'], ['edit', 'N-1', '--json', '{"remarks":["Approved by you"]}'], ['cancel', 'N-2', '--remark', 'Not now'], ['set', 'N-3', 'cancelled', '--remark', 'Not this']]) {
      const r = p.asPlugin(args);
      expect(r.code, r.out).toBe(0);
    }
    expect((p.task('N-1').bonus as Row[]).map((b) => b.text)).toEqual(['(from hook:bot) OWNER_ANSWER Q-1: - go on']);
    expect(p.task('N-1').remarks).toEqual(['(from hook:bot) Approved by you']);
    expect([p.task('N-2').remarks, p.task('N-3').remarks]).toEqual([[expect.stringMatching(/Z \(from hook:bot\) Not now$/)], [expect.stringMatching(/Z \(from hook:bot\) Not this$/)]]);

    // A parked field in edit --json is the plugin's too, whoever it names; the owner's own edit is stored as it is.
    const field = (by: string) => JSON.stringify({ parked: { by, at: '2026-12-01T00:00:00.000Z', reason: 'You said so' } });
    const byPlugin = p.asPlugin(['edit', 'N-1', '--json', field('Kim')]);
    expect(byPlugin.code, byPlugin.out).toBe(0);
    expect(p.task('N-1').parked).toMatchObject({ by: 'hook:bot', reason: '(from hook:bot) You said so' });
    const byOwner = runNode(RAVENSEAT, ['edit', 'N-1', '--json', field('owner')], { env: p.env(), cwd: p.folder });
    expect(byOwner.code, byOwner.out).toBe(0);
    expect(p.task('N-1').parked).toMatchObject({ by: 'owner', reason: 'You said so' });

    // The same at add --reason, which is kept when the new task waits on a parked one.
    const parked = p.asPlugin(['park', 'N-1', '--reason', 'later']);
    expect(parked.code, parked.out).toBe(0);
    for (const hold of ['--drain', '--merges']) expect(p.asPlugin(['pause', hold, '--reason', 'You\nsaid so']).code, hold).toBe(0);
    const held = p.queue() as unknown as Record<'drain' | 'merge_hold', Row>;
    expect([(p.task('N-1').parked as Row).reason, held.drain.reason, held.merge_hold.reason]).toEqual(['(from hook:bot) later', '(from hook:bot) You said so', '(from hook:bot) You said so']);
    fs.writeFileSync(file, JSON.stringify({ id: 'N-4', title: 'New', class: 'K', domain: 'general', content_min: 90, value: 8, owned_files: ['lib/N-4.ts'], mission: 'Do it.', depends_on: ['N-1'] }));
    const waits = p.asPlugin(['add', '--file', file, '--allow-guard', '--reason', 'Agreed\nby you']);
    expect(waits.code, waits.out).toBe(0);
    expect(p.task('N-4').remarks).toEqual([expect.stringMatching(/\(--reason\): \(from hook:bot\) Agreed by you$/)]);
  }, 120_000);

  // e2e-ok: the merge is a process below heavy, with the environment heavy gives it
  it('without the power, heavy that runs a merge is refused, and so is a plugin that says it is counted already', () => {
    const p = setUp(['approve']);
    const before = JSON.stringify(p.queue());
    const refused = expect.stringContaining('bot may not run "ravenseat merge": its may list has no "queue"');
    const heavy = p.asPlugin(['heavy', '--', `node "${RAVENSEAT}" merge A --without-fill`]);
    expect([heavy.code, heavy.out]).toEqual([1, refused]);
    for (const counted of ['1', 'recorded']) {
      const r = p.asPlugin(['merge', 'A', '--without-fill'], p.folder, { RAVENSEAT_PLUGIN_COUNTED: counted });
      expect([r.code, r.stderr], counted).toEqual([1, refused]);
    }
    expect(p.log().map((r) => [r.result, r.by])).toEqual(Array(3).fill(['power-refused', 'hook:bot']));
    expect(JSON.stringify(p.queue())).toBe(before);
  }, 120_000);

  // e2e-ok: the refusal must come before the real command writes, and the worktree is a real one
  it('without the power, from a track worktree and past the limit a real command is refused and changes nothing', () => {
    const p = setUp(['approve']);
    const before = JSON.stringify(p.queue());
    for (const args of [['merge', 'A', '--without-fill'], ['settings', 'set', 'limits.maxConcurrent', '3'], ['approve', 'P-1']]) {
      const r = p.asPlugin(args);
      expect([r.code, r.stderr], args[0]).toEqual([1, expect.stringContaining('its may list has no "queue"')]);
    }
    // The track's own worktree, with the power in the config and the variables that say it is the main tree.
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), fs.readFileSync(path.join(p.folder, 'queue.config.json'), 'utf8').replace('"approve"', '"all"'));
    const track = p.asPlugin(['approve', 'P-1'], p.worktree);
    expect([track.code, track.stderr]).toEqual([1, expect.stringContaining('a track worktree gets no power from a plugin')]);
    const named = runNode(QUEUE, ['approve', 'P-1', '--by', 'hook:bot'], { env: p.env(), cwd: p.worktree });
    expect([named.code, named.stderr]).toEqual([1, expect.stringContaining('from a track worktree')]);

    fs.writeFileSync(path.join(p.folder, 'plugin-events', 'bot.actions'), `${Date.now()}\n`.repeat(60));
    const over = p.asPlugin(['approve', 'P-1']);
    expect([over.code, over.stderr]).toEqual([1, expect.stringContaining('bot is paused: more than 60 commands in a minute')]);
    expect(JSON.stringify(p.queue())).toBe(before);
  }, 120_000);
});
