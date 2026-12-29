// =============================================================
// waitModeFlow.test.ts: the wait mode for long calls (lib/waitMode.js) through the real CLI in a temporary project.
//
// Why: Claude Code's Bash tool stops a call after 120 s by default (600 s at most), so a long gate run was moved to the
// background, and every completion notification cost one more turn with the full context (and a wait over 300 s misses
// the prompt cache). `ravenseat gates`, `receive` and `merge` now block for at most wait.blockSec and otherwise print one
// RUNNING line with the exact next command and Bash timeout; that command waits for the SAME run.
//
// Locks: (1) a run that finishes within the budget prints what gates.mjs prints and keeps its exit code; (2) a slow run
// prints RUNNING (exit 75) and keeps running after the call ended, and the printed next command shows the rest of the
// output once and ends with the run's exit code; (3) the same gates on the same commit are never started twice while one
// runs: a second call waits for the first run; (4) a run over the hard cap is ended and reported red as timed out;
// (5) QUEUE_WAIT=off keeps the old blocking behaviour; (6) an unknown run id is a usage error; (7) HN-5: `wait` and
// `rescue` print the running host's wakeup and schedule text from its adapter; (8) GATE-WRAPPERS-1: the node processes
// around one precheck, counted, and the time limit, the log, the detach and the tree kill they are there for;
// (9) AGY-WAIT-FOREGROUND-1: on a host that ends a run with its command a call waits to the end and the pulse starts nothing;
// (10) AGY-WAIT-REST-1: there a review by another client is a printed command, and a second run of it joins the first.
// Small budgets come from QUEUE_WAIT_BLOCK_SEC and QUEUE_WAIT_HARD_SEC so the tests stay fast.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyRepo, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { batchProject, tempRepo } from './helpers/batchProject';
import { seedQueue } from './helpers/seedQueue';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** A gate command that appends one line to `file` (relative to the repo), sleeps `ms` and exits with `code`. */
const fakeGate = (file: string, ms: number, code = 0) =>
  `node -e "require('fs').appendFileSync('${file}','start ');setTimeout(()=>{require('fs').appendFileSync('${file}','end ');process.exit(${code})},${ms})"`;

function project(gates: string[], extra: object = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-wait-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: gates, full: gates }, ...extra }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_WAIT_EXIT75: '1', // the loops below read exit 75 as "still running" (WAIT-EXIT-1 keeps it behind this flag)
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_WAIT;
  delete env.QUEUE_WAIT_BLOCK_SEC;
  delete env.QUEUE_WAIT_HARD_SEC;
  execFileSync('git', ['-C', repo, ...ID, 'init', '-q', '-b', 'main'], { env, stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\nran*.txt\n');
  execFileSync('git', ['-C', repo, 'add', '-A'], { env, stdio: 'ignore' });
  execFileSync('git', ['-C', repo, ...ID, 'commit', '-q', '-m', 'init'], { env, stdio: 'ignore' });
  seedQueue(folder, { projects: {} });
  const run = (args: string[], more: Record<string, string> = {}) => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env: { ...env, ...more }, cwd: repo });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', sec: (Date.now() - t0) / 1000 };
  };
  // The same call without blocking, so two calls in their own projects can wait side by side (SLEEPS-1).
  const runAsync = (args: string[], more: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, [RAVENSEAT, ...args], { env: { ...env, ...more }, cwd: repo });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += String(d)));
      child.stderr.on('data', (d) => (err += String(d)));
      child.on('error', (e) => (err += `\n${e.message}`));
      child.on('close', (code) => resolve({ code, out, err }));
    });
  const ran =(file: string) => {
    try {
      return fs.readFileSync(path.join(repo, file), 'utf8');
    } catch {
      return '';
    }
  };
  return { run, runAsync, ran, folder, repo, env };
}

/** The RUNNING line's parts: the run id, the next command's arguments (after the CLI name) and the Bash timeout. */
function runningLine(out: string) {
  const line = out.trim().split(/\r?\n/).pop() ?? '';
  const m = /^RUNNING: .+, started .+\. Next: (?:ravenseat|node \S*ravenseat\.mjs) (.+) \(Bash timeout (\d+)\)$/.exec(line);
  expect(m, `no RUNNING line in:\n${out}`).not.toBeNull();
  const next = m![1].split(' ');
  return { next, timeoutMs: Number(m![2]), id: next[next.indexOf('--wait') + 1] };
}

describe('wait mode for long calls', () => {
  it('a run within the budget prints what the gate prints and keeps its exit code', () => {
    const green = project([fakeGate('ran.txt', 50)]);
    const g = green.run(['gates', '--quick']);
    expect(g.code).toBe(0);
    expect(g.out).toMatch(/ALL GREEN: 1 gate\(s\) --quick/);
    expect(g.out).not.toMatch(/RUNNING/);
    const red = project([fakeGate('ran.txt', 50, 3)]);
    const r = red.run(['gates', '--quick']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/RED: 1 of 1 gate\(s\) --quick failed/);
  }, 60_000);

  it('a slow run prints RUNNING; the next command waits for the same run and ends with its result', () => {
    const p = project([fakeGate('ran.txt', 5000)]);
    // WAIT-EXIT-1: RUNNING is progress, so the call exits 0; QUEUE_WAIT_EXIT75=1 (the default of this file's runs) keeps 75.
    const first = p.run(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '1', QUEUE_WAIT_EXIT75: '' });
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^RUNNING: .* Next: /m);
    const legacy = p.run(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '1' });
    expect(legacy.code).toBe(75);
    expect(first.sec).toBeLessThan(4.5);
    const line = runningLine(first.out);
    expect(line.next.slice(0, 2)).toEqual(['gates', '--wait']);
    expect(line.timeoutMs).toBeGreaterThan(1000);
    expect(line.timeoutMs).toBeLessThanOrEqual(600_000);
    // The run goes on after the call ended (the detached runner holds it): the gate is not done yet, and ends below.
    expect(p.ran('ran.txt')).not.toContain('end');
    const second = p.run(line.next, { QUEUE_WAIT_BLOCK_SEC: '30' });
    expect(second.code).toBe(0);
    expect(second.out).toMatch(/ALL GREEN: 1 gate\(s\) --quick/);
    expect(second.out).not.toMatch(/RUNNING/);
    // One gate line in all: what the first call showed is not shown again.
    const both = `${first.out}${second.out}`;
    expect(both.match(/ALL GREEN/g)).toHaveLength(1);
    expect(p.ran('ran.txt')).toBe('start end ');
  }, 60_000);

  it('the same gates on the same commit are not started twice while one runs', () => {
    const p = project([fakeGate('ran.txt', 4000)]);
    const first = p.run(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '1' });
    const { id } = runningLine(first.out);
    const again = p.run(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '30' });
    expect(again.out).toContain(id);
    expect(again.out).toMatch(/already running/i);
    expect(again.code).toBe(0);
    expect(p.ran('ran.txt')).toBe('start end ');
  }, 60_000);

  it('a run over the hard cap is ended and reported red as timed out', () => {
    const p = project([fakeGate('ran.txt', 30_000)]);
    const first = p.run(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '1', QUEUE_WAIT_HARD_SEC: '3' });
    const { id, next } = runningLine(first.out);
    // GEMINI-P2-1: the test assumed one 20 s wait always sees the cap's result, and timed the whole call (node start of
    // the CLI included) against 25 s. Under full-suite load the runner starts late and ending the tree takes long, so
    // the wait could end first (RUNNING, exit 75) or the call pass 25 s though the cap had worked. Now: follow the
    // printed next command as an agent does (the first wait is 1 s on purpose, so that path always runs), and read the
    // proof from the run itself: its done file says the cap ended it (timedOut), which a gate that ran its 30 s never is.
    let second = p.run(next, { QUEUE_WAIT_BLOCK_SEC: '1' });
    let shown = `${second.out}${second.err}`;
    for (let i = 0; i < 6 && second.code === 75; i++) {
      second = p.run(runningLine(second.out).next, { QUEUE_WAIT_BLOCK_SEC: '20' });
      shown += `${second.out}${second.err}`;
    }
    expect(second.code, shown).toBe(1);
    const done = JSON.parse(fs.readFileSync(path.join(p.folder, 'runs', `${id}.done.json`), 'utf8'));
    expect(done).toMatchObject({ exit: 1, timedOut: true });
    expect(shown).toMatch(/RED: .*stopped after the time budget of 3 s/);
    // The gate never reached its end. Under full-suite load its node may not even have started within the 3 s cap
    // (RED-1213: ran.txt was empty), so 'start ' is not required; the RED line above is what proves the cap stopped it.
    expect(p.ran('ran.txt')).toMatch(/^(start )?$/);
  }, 180_000);

  // MERGE-REUSE-1 (owner 13.12): BATCH-S19's merge was ended at the hard cap after a green gate, because the cap counted
  // the time it queued for the gate slot. Here the gate waits 22 s for a held slot under a 20 s cap, then runs 0.3 s:
  // the wait is credited (lib/gateQueue.js creditWait), so the runner lets it finish green.
  it('MERGE-REUSE-1: the time a run queues for the gate slot does not count against the hard cap', async () => {
    const p = project([fakeGate('ran.txt', 300)]);
    // A quick gate that ran long before, so this run needs a slot (gateQueue.heavyAfterSec).
    fs.writeFileSync(path.join(p.folder, 'times.jsonl'), `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 999 })}\n`);
    const root = path.join(p.folder, 'gate-queue');
    const slot = path.join(root, 'slot-0');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(path.join(slot, 'holder.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString(), kind: 'full', project: 'other', beatSec: 30, staleSec: 300 }));
    // The slot frees after the hard cap (22 s > 20 s), so only the credit lets the run finish. The credit counts up to one
    // more hardSec (waitMode.js capSec): the run has 40 s in all, so a loaded machine's slow process starts still fit
    // (with 12 s under a 10 s cap the 8 s left were eaten in a full gate run).
    const release = setTimeout(() => fs.rmSync(slot, { recursive: true, force: true }), 22_000);
    try {
      const more = { QUEUE_WAIT_HARD_SEC: '20', QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: root };
      const first = await p.runAsync(['gates', '--quick'], { ...more, QUEUE_WAIT_BLOCK_SEC: '1' });
      const { id } = runningLine(first.out);
      let last = first;
      let shown = `${first.out}${first.err}`;
      for (let i = 0; i < 12 && last.code === 75; i++) {
        last = await p.runAsync(runningLine(last.out).next, { ...more, QUEUE_WAIT_BLOCK_SEC: '10' });
        shown += `${last.out}${last.err}`;
      }
      expect(last.code, shown).toBe(0);
      const done = JSON.parse(fs.readFileSync(path.join(p.folder, 'runs', `${id}.done.json`), 'utf8'));
      expect(done.timedOut, shown).not.toBe(true);
      expect(p.ran('ran.txt')).toBe('start end ');
      expect(fs.readFileSync(path.join(p.folder, 'runs', `${id}.wait`), 'utf8')).toMatch(/^\d+\n/);
      expect(shown).not.toMatch(/stopped after the time budget/);
    } finally {
      clearTimeout(release);
    }
  }, 180_000);

  it('QUEUE_WAIT=off keeps the old blocking call (wait.blockSec is retired)', async () => {
    const env = project([fakeGate('ran.txt', 2500)]);
    const b = await env.runAsync(['gates', '--quick'], { QUEUE_WAIT: 'off', QUEUE_WAIT_BLOCK_SEC: '1' });
    expect(b.code).toBe(0);
    expect(b.out).toMatch(/ALL GREEN/);
    expect(b.out).not.toMatch(/RUNNING/);
  }, 60_000);

  it('an unknown run id is a usage error', () => {
    const p = project([fakeGate('ran.txt', 50)]);
    const r = p.run(['gates', '--wait', 'gates-nosuchrun']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no run gates-nosuchrun/);
  }, 30_000);

  it('CLI-FRICTION-2: merge X --wait and receive X --wait run the command for X; merge --wait <run id> collects that run', () => {
    const p = project([fakeGate('ran.txt', 50)]);
    // No such task here: the command's own refusal of X shows that it ran, and that --wait never reached it.
    const said = (command: string, args: string[]) => p.run([command, ...args], { QUEUE_WAIT_BLOCK_SEC: '30' });
    for (const command of ['merge', 'receive']) {
      const plain = said(command, ['NO-TASK']);
      const waited = said(command, ['NO-TASK', '--wait']);
      expect(waited.err, command).not.toMatch(/no run/);
      expect(`${plain.out}${plain.err}`, command).toContain('NO-TASK');
      expect(waited, command).toMatchObject({ code: plain.code, out: plain.out, err: plain.err });
    }
    const id = fs.readdirSync(path.join(p.folder, 'runs')).map((f) => /^(merge-[a-z0-9]+)\.done\.json$/.exec(f)?.[1]).find(Boolean) ?? '';
    const collected = said('merge', ['--wait', id]);
    expect(collected.err).not.toMatch(/no run/);
    expect(collected.code).toBe(JSON.parse(fs.readFileSync(path.join(p.folder, 'runs', `${id}.done.json`), 'utf8')).exit);
    const unknown = said('merge', ['--wait', 'merge-nosuchrun']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toMatch(/no run merge-nosuchrun/);
  }, 120_000);
});

// GATE-WRAPPERS-1: the node processes in a row around one precheck (each 20 to 25 MB that only waits), counted on a real
// run, and what each of them is there for: the time limit, the log, and no process left when one of them is killed.
describe('GATE-WRAPPERS-1: the processes around one precheck', () => {
  /** A project with one precheck command (a leaf script), and a trace of every node process the run starts. */
  function precheckProject(leafCode: string, budgetSec = 60) {
    const files = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-chain-'));
    temporary.push(files);
    const slash = (f: string) => path.join(files, f).replace(/\\/g, '/');
    const leafPid = path.join(files, 'leaf.pid');
    fs.writeFileSync(slash('leaf.cjs'), `require('fs').writeFileSync(${JSON.stringify(leafPid)}, String(process.pid));\n${leafCode}\n`);
    // Loaded by every node process below (NODE_OPTIONS): one line each, so no process list is needed.
    fs.writeFileSync(
      slash('trace.cjs'),
      `require('fs').appendFileSync(${JSON.stringify(slash('trace.txt'))}, JSON.stringify({ pid: process.pid, ppid: process.ppid, script: require('path').basename(process.argv[1] || '') }) + '\\n');\n`,
    );
    const p = project([], { gates: { quick: [], full: [], precheck: [{ name: 'leaf', command: `node "${slash('leaf.cjs')}"`, files: ['*.txt'], budgetSec }] } });
    fs.writeFileSync(path.join(p.repo, 'b.txt'), 'b\n'); // the changed file the check is about
    const more = { NODE_OPTIONS: `--require "${slash('trace.cjs')}"` };
    const trace = () =>
      fs.readFileSync(slash('trace.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; ppid: number; script: string });
    return { ...p, more, trace, leafPid, log: path.join(files, 'gates.log') };
  }

  const { pidAlive: alive } = createRequire(import.meta.url)(path.join(path.dirname(RAVENSEAT), 'lib', 'pidIdentity.js')) as { pidAlive: (pid: number) => boolean };
  async function until(what: string, ok: () => boolean, ms = 30_000) {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited ${ms} ms: ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  /** The leaf hangs, and ends by itself after a minute, so a red run leaves nothing behind. */
  const HANG = 'setInterval(() => {}, 1000); setTimeout(() => process.exit(1), 60_000);';

  it('one precheck has five node processes in a row before the command (six before), each the parent of the next', () => {
    const p = precheckProject('');
    const r = p.run(['gates', '--precheck', '--log', p.log], p.more);
    expect(r.code, `${r.out}${r.err}`).toBe(0);
    const chain = p.trace();
    expect(chain.map((x) => x.script)).toEqual(['ravenseat.mjs', 'waitRunner.js', 'treeRun.js', 'gates.mjs', 'treeRun.js', 'leaf.cjs']);
    // Up to the shell that starts the leaf: a real chain, not five processes side by side.
    for (let i = 1; i < 5; i++) expect(chain[i].ppid, chain[i].script).toBe(chain[i - 1].pid);
  }, 60_000);

  it('the time limit: exit 3, a TIMEOUT line, the command in the log file, and the command is ended', async () => {
    const p = precheckProject(`console.log('leaf-said-this'); ${HANG}`, 5);
    const r = p.run(['gates', '--precheck', '--log', p.log], p.more);
    expect(r.code, `${r.out}${r.err}`).toBe(3);
    expect(r.out).toMatch(/TIMEOUT/);
    expect(fs.readFileSync(p.log, 'utf8')).toMatch(/===== node ".*leaf\.cjs" \(exit [^)]*, timeout\) =====\r?\n.*leaf-said-this/);
    const leaf = Number(fs.readFileSync(p.leafPid, 'utf8'));
    await until('the leaf is ended at the time limit', () => !alive(leaf));
  }, 90_000);

  // Every process of the chain that the run does not outlive on purpose: the runner, its guard's child (the gates) and,
  // without the wait mode, the called process itself. The first call may be stopped: the run then goes on (detached).
  for (const [who, index, wait] of [['the wait runner', 1, ''], ['the gates process', 3, ''], ['the called process, without the wait mode', 0, 'off']] as const)
    // Windows only without the wait mode: on Linux and macOS a SIGKILL of ravenseat.mjs does not end its spawnSync child (so before GATE-WRAPPERS-1 too).
    it.skipIf(wait === 'off' && process.platform !== 'win32')(`${who} is killed without warning: the command does not live on`, async () => {
      const p = precheckProject(HANG);
      const call = p.runAsync(['gates', '--precheck'], { ...p.more, ...(wait ? { QUEUE_WAIT: wait } : {}) });
      await until('the leaf runs', () => fs.existsSync(p.leafPid) && fs.readFileSync(p.leafPid, 'utf8') !== '');
      const leaf = Number(fs.readFileSync(p.leafPid, 'utf8'));
      expect(alive(leaf)).toBe(true);
      process.kill(p.trace()[index].pid, 'SIGKILL');
      await until('the leaf is ended', () => !alive(leaf));
      expect((await call).code).not.toBe(0);
    }, 90_000);

  it('the first call is killed: the run goes on (detached) and the command reaches its end', async () => {
    const p = precheckProject(`setTimeout(() => require('fs').writeFileSync(__filename + '.end', 'x'), 3000);`);
    const call = p.runAsync(['gates', '--precheck'], p.more);
    await until('the leaf runs', () => fs.existsSync(p.leafPid));
    process.kill(p.trace()[0].pid, 'SIGKILL');
    await call;
    await until('the leaf reached its end', () => fs.existsSync(path.join(path.dirname(p.leafPid), 'leaf.cjs.end')));
  }, 90_000);
});

// WAIT-PULSE: `ravenseat wait --pulse` replaces the timed pulse prompt. Every --check-min minutes it looks (read only)
// for what the orchestrator must handle and exits only then, naming it; wait-only states keep it waiting.
// Locks: (1) a SILENT pulse, a gate run still going and an owner question open at the start keep it waiting until the
// timeout, and the pulses did run (wait-pulse-seen.json); (2) a delivery exits it (exit 0, not 13 or 11) with the
// RECEIVE line and `run: ravenseat pulse-check`, and a restarted waiter does not wake again on the same delivery;
// (3) WAKE-ONCE-1: the end of an automatic receive wakes it within 10 s with the reviewer lines, once, and it prints
// READY TO MERGE as pulse-check does.
describe('wait --pulse: the event pulse', () => {
  const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
  const CLI_NAME = '(?:ravenseat|node \\S*ravenseat\\.mjs)';
  const task = (id: string, extra: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: `dom-${id}`,
    class: 'K',
    status: 'waiting',
    mission: `The mission for ${id}.`,
    value: 5,
    content_min: 60,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [`lib/${id}.ts`],
    added_by: 'owner',
    added_at: new Date().toISOString(),
    ...extra,
  });
  const pulseProject = (tasks: object[], queueExtra: object = {}) => {
    const p = project([]);
    const scratch = path.join(p.folder, 'scratch');
    fs.mkdirSync(scratch);
    seedQueue(p.folder, { projects: {}, tasks, extra: queueExtra });
    return { ...p, scratch };
  };
  /** Starts the waiter in the background; `onLine` sees each stdout chunk (to act once it waits). */
  const startWait = (env: NodeJS.ProcessEnv, cwd: string, args: string[], onOut: (all: string) => void = () => {}) =>
    new Promise<{ code: number | null; out: string; err: string; sec: number }>((resolve) => {
      const t0 = Date.now();
      const child = spawn(process.execPath, [RAVENSEAT, 'wait', ...args], { env, cwd });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => {
        out += String(d);
        onOut(out);
      });
      child.stderr.on('data', (d) => (err += String(d)));
      child.on('close', (code) => resolve({ code, out, err, sec: (Date.now() - t0) / 1000 }));
    });

  it('a SILENT pulse keeps waiting: a gate run still going and an owner question open at the start never wake it', () => {
    const p = pulseProject([], { question: { Q1: { text: 'Open before the waiter started?', added_at: new Date().toISOString() } } });
    // A wait-mode run still going (a live pid: this test's own process, with its own start time; lib/pidIdentity.js).
    const runs = path.join(p.folder, 'runs');
    fs.mkdirSync(runs);
    fs.writeFileSync(
      path.join(runs, 'gates-run111.json'),
      JSON.stringify({ id: 'gates-run111', command: 'gates', args: ['--quick'], what: 'ravenseat gates --quick', startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() }),
    );
    fs.writeFileSync(path.join(runs, 'gates-run111.pid'), String(process.pid));
    // Pulse every 0.6 s, timeout after 1.8 s (SLEEPS-1: was 3.6 s): several silent pulses, then the normal TIMEOUT end.
    const r = p.run(['wait', '--pulse', '--check-min', '0.01', '--timeout', '0.0005']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/pulse every 0\.01 min/);
    expect(r.out).toContain('TIMEOUT, nothing changed');
    expect(r.out).not.toMatch(/PULSE ACTION|RUN gates-run111|QUESTION Q1|TRACKS NEED A LOOK/);
    const seen = JSON.parse(fs.readFileSync(path.join(p.folder, 'wait-pulse-seen.json'), 'utf8'));
    expect(seen.keys).toEqual([]);
    expect(Date.parse(seen.at)).toBeGreaterThan(Date.now() - 60_000);
  }, 60_000);

  it('a delivery exits it, naming the item and pulse-check; a restarted waiter does not wake again on it', async () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const p = pulseProject([task('A', { status: 'running', branch: 'queue/A', started })]);
    const report = path.join(p.scratch, 'A', 'track-result.md');
    let wrote = false;
    const r = await startWait(p.env, p.repo, ['--pulse', '--check-min', '0.01', '--timeout', '0.01', '--scratchpad', p.scratch], (all) => {
      if (wrote || !/Waiting for the owner/.test(all)) return;
      wrote = true;
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, `${RES}\n\nThe report.\n`);
    });
    expect(wrote).toBe(true);
    expect(r.code).toBe(0);
    // The timeout is 36 s: an end well before it is the pulse, not the timeout.
    expect(r.sec).toBeLessThan(25);
    expect(r.out).not.toContain('TIMEOUT');
    const lines = r.out.trimEnd().split(/\r?\n/);
    const at = lines.findIndex((l) => l.startsWith('PULSE ACTION'));
    expect(lines[at]).toBe('PULSE ACTION: 1');
    expect(lines[at + 1]).toMatch(/^RECEIVE A: track-result\.md DONE, written .+ ago\. Next: /);
    expect(lines[at + 1]).toContain(`receive A --scratchpad ${path.resolve(p.scratch)}`);
    expect(lines[at + 2]).toMatch(new RegExp(`^run: ${CLI_NAME} pulse-check$`));
    // Read only: the waiter left the orchestrator cursor and the said-runs memory alone (the woken pulse-check writes them).
    expect(fs.existsSync(path.join(p.folder, 'orchestrator.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.folder, 'pulse-check-said.json'))).toBe(false);
    // The same delivery, still not received: a restarted waiter keeps waiting (no loop on an item the session left).
    // Pulse every 0.6 s, timeout after 1.8 s: the delivery is seen by several pulses and wakes none.
    const again = p.run(['wait', '--pulse', '--check-min', '0.01', '--timeout', '0.0005', '--scratchpad', p.scratch]);
    expect(again.code).toBe(0);
    expect(again.out).toContain('TIMEOUT, nothing changed');
    expect(again.out).not.toContain('PULSE ACTION');
  }, 90_000);

  it('an owner question opened after the start wakes it; the one open before does not', async () => {
    const queueFile = (p: { folder: string }) => path.join(p.folder, 'queue.json');
    const p = pulseProject([], { question: { Q1: { text: 'Old?', added_at: new Date().toISOString() } } });
    let wrote = false;
    const r = await startWait(p.env, p.repo, ['--pulse', '--check-min', '0.01', '--timeout', '0.01'], (all) => {
      if (wrote || !/Waiting for the owner/.test(all)) return;
      wrote = true;
      const q = JSON.parse(fs.readFileSync(queueFile(p), 'utf8'));
      q.question.Q2 = { text: 'New?', added_at: new Date().toISOString() };
      fs.writeFileSync(queueFile(p), JSON.stringify(q));
    });
    expect(r.code).toBe(0);
    expect(r.sec).toBeLessThan(25);
    expect(r.out).toMatch(/^PULSE ACTION: 1$/m);
    expect(r.out).toMatch(/^QUESTION Q2: a new owner question\./m);
    expect(r.out).not.toContain('QUESTION Q1');
  }, 60_000);

  // WAKE-ONCE-1: a delivered task A whose automatic receive runs (this test's own pid stands in for the run).
  const receiving = () => {
    const p = pulseProject([]);
    const git = (args: string[]) => execFileSync('git', ['-C', p.repo, ...ID, ...args], { env: p.env, encoding: 'utf8' }).trim();
    git(['checkout', '-q', '-b', 'queue/A']);
    fs.writeFileSync(path.join(p.repo, 'b.txt'), 'b\n');
    git(['add', 'b.txt']);
    git(['commit', '-q', '-m', 'A']);
    const tip = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', 'main']);
    const now = new Date().toISOString();
    seedQueue(p.folder, {
      projects: {},
      tasks: [task('A', { status: 'review', branch: 'queue/A', started: now, scratchpad: p.scratch, result: { status: 'DONE', head: tip.slice(0, 12) }, review_sha: tip })],
    });
    fs.writeFileSync(p.env.QUEUE_CONFIG!, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] }, autonomy: { transitions: 'safe' } }));
    const id = 'receive-ab12';
    const file = (ext: string) => path.join(p.folder, 'runs', `${id}${ext}`);
    fs.mkdirSync(path.dirname(file('')));
    fs.writeFileSync(
      file('.json'),
      JSON.stringify({ id, command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(), hardSec: 3600 }),
    );
    fs.writeFileSync(file('.pid'), String(process.pid));
    const state = path.join(p.folder, 'auto-transitions.json');
    const entry = { schema: 'ravenseat.transition.v1', idempotency_key: `receive:A:${tip}`, kind: 'auto-receive', task_id: 'A', head_sha: tip, status: 'started', run: id };
    const begin = () => fs.writeFileSync(state, JSON.stringify({ schema: 'ravenseat.transition.v1', entries: [entry] }));
    begin();
    const end = (out: string, exit = 0) => {
      fs.writeFileSync(file('.out'), out);
      fs.writeFileSync(file('.err'), '');
      fs.writeFileSync(file('.done.json'), JSON.stringify({ exit }));
    };
    return { p, begin, end, file };
  };

  it('WAKE-ONCE-1: a receive that ends wakes the waiter within 10 s with the reviewer lines, once', async () => {
    const { p, end } = receiving();
    let ended = 0;
    let woke = 0;
    // The timed check is 5 min away: only the end of the run can wake it.
    const r = await startWait(p.env, p.repo, ['--pulse', '--timeout', '0.02'], (all) => {
      if (/PULSE ACTION/.test(all)) woke ||= Date.now();
      if (ended || !/Waiting for the owner/.test(all)) return;
      ended = Date.now();
      end(['Start these in the SAME turn:', '  subagent_type=reviewer · message: the content of review-A.md', 'Merge (after an approved review, from Bash): ravenseat merge A', ''].join('\n'));
    });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^PULSE ACTION: 1\r?\nAUTO RECEIVE A: received at head \S+ \(run receive-ab12\); start the reviewers:\r?\nStart these in the SAME turn:\r?\n {2}subagent_type=reviewer · message: the content of review-A\.md$/m);
    expect(woke - ended).toBeLessThan(10_000);
    // One delivery, one wake-up: neither a new waiter nor the next pulse-check says it again.
    const again = p.run(['wait', '--pulse', '--check-min', '0.01', '--timeout', '0.0005']);
    expect(again.out).toContain('TIMEOUT, nothing changed');
    expect(again.out).not.toContain('PULSE ACTION');
    const pulse = p.run(['pulse-check']);
    expect(pulse.out).not.toMatch(/start the reviewers|RUN receive-ab12|output was read already/);
  }, 90_000);

  it('WAKE-ONCE-1: pulse-check and the waiter both print READY TO MERGE for the same task, and a receive that ended while no waiter ran is told at the start', () => {
    const { p, begin, end, file } = receiving();
    end(['Class K: no review (config().reviewers has none for the class, and no helper agent is on and hits).', 'Merge (from Bash): ravenseat merge A  (by hand: x)', ''].join('\n'));
    const READY = /^READY TO MERGE A: .+$/m;
    const pulse = p.run(['pulse-check']);
    begin(); // the same moment for the waiter
    fs.rmSync(file('.shown.json'), { force: true });
    const wait = p.run(['wait', '--pulse', '--timeout', '0.01']);
    expect(wait.code, wait.err).toBe(0);
    expect(pulse.out.match(READY)?.[0]).toBeTruthy();
    expect(wait.out.match(READY)?.[0]).toBe(pulse.out.match(READY)?.[0]);
  }, 90_000);

  it('WAKE-ONCE-1: the waiter dies while a receive runs: the next pulse-check gives its result, and nothing once it was read', async () => {
    const { p, begin, end } = receiving();
    let killed = false; // once, as it says its pid: output that comes later can be from after its end
    const dead = await startWait(p.env, p.repo, ['--pulse', '--timeout', '0.02'], (all) => {
      const pid = /Waiting for the owner \(pid (\d+)/.exec(all)?.[1];
      if (pid && !killed) process.kill(Number(pid), 'SIGKILL');
      killed ||= !!pid;
    });
    expect(dead.out).not.toMatch(/PULSE ACTION|TIMEOUT/);
    end(['Start these in the SAME turn:', '  subagent_type=reviewer · message: the content of review-A.md', 'Merge (after an approved review, from Bash): ravenseat merge A', ''].join('\n'));
    expect(p.run(['pulse-check']).out).toMatch(/^AUTO RECEIVE A: received at head \S+ \(run receive-ab12\); start the reviewers:\r?\nStart these in the SAME turn:$/m);
    // That pulse marked the output read. The entry as if nobody had ended it: it is ended, and no line says so.
    begin();
    expect(p.run(['pulse-check']).out).not.toMatch(/AUTO RECEIVE A|receive-ab12/);
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'auto-transitions.json'), 'utf8')).entries[0]).toMatchObject({ run: 'receive-ab12', status: 'completed' });
  }, 90_000);

  it('WAKE-ONCE-1: an owner action waits only a few seconds for a pulse step that hangs, and the step is ended', async () => {
    const p = pulseProject([], { question: { Q1: { text: 'Which?', added_at: new Date().toISOString() } } });
    // Loaded by every node process: only the pulse step hangs. After 45 s it goes on by itself and says so in a file, so a
    // waiter that waited for it is seen by the order of events, not by the clock.
    const hang = path.join(p.folder, 'hang.cjs');
    const mark = path.join(p.folder, 'step.pid');
    fs.writeFileSync(
      hang,
      `if (process.argv.includes('--pulse-step')) { require('fs').writeFileSync(${JSON.stringify(mark)}, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000); require('fs').writeFileSync(${JSON.stringify(`${mark}.woke`)}, 'x'); }\n`,
    );
    const env = { ...p.env, NODE_OPTIONS: `--require "${hang.replace(/\\/g, '/')}"` };
    let acted = 0;
    const poll = setInterval(() => {
      if (acted || !fs.existsSync(mark)) return;
      acted = Date.now();
      const file = path.join(p.folder, 'queue.json');
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      q.resolved = ['Q1'];
      q.resolutions = { Q1: { time: new Date().toISOString(), answer: 'this one', by: 'owner' } };
      fs.writeFileSync(file, JSON.stringify(q));
    }, 100);
    const r = await startWait(env, p.repo, ['--pulse', '--check-min', '0.01', '--debounce', '0.1', '--timeout', '0.05']).finally(() => clearInterval(poll));
    expect(acted).toBeGreaterThan(0);
    expect(fs.existsSync(`${mark}.woke`)).toBe(false);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^OWNER ACTED: resolve Q1$/m);
    expect(r.out).toMatch(/a pulse step was still running and was ended; .* pulse-check says what it found/);
    expect(() => process.kill(Number(fs.readFileSync(mark, 'utf8')), 0)).toThrow();
  }, 90_000);

  it('an owner action never ends a pulse step that holds the auto-transitions lock: it waits until the lock is given back', async () => {
    const p = pulseProject([], { question: { Q1: { text: 'Which?', added_at: new Date().toISOString() } } });
    const hold = path.join(p.folder, 'hold.cjs');
    const lock = path.join(p.folder, 'auto-transitions.lock');
    // Only the pulse step: it holds the lock for 11 s (more than the waiter's 5 s) and then gives it back. From 4 s to 9 s
    // the file has no text, so the waiter's first looks cannot read whose lock it is (WAIT-LOCK-READ-1). .woke comes
    // first: once the lock is gone the waiter may end the step at any moment.
    fs.writeFileSync(
      hold,
      `if (process.argv.includes('--pulse-step')) { const fs = require('fs'); const lock = ${JSON.stringify(lock)}; const text = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token: 'x' }); const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); fs.writeFileSync(lock, text); sleep(4_000); fs.writeFileSync(lock, ''); sleep(5_000); fs.writeFileSync(lock, text); sleep(2_000); fs.writeFileSync(lock + '.woke', 'x'); fs.rmSync(lock); }\n`,
    );
    const env = { ...p.env, NODE_OPTIONS: `--require "${hold.replace(/\\/g, '/')}"` };
    let acted = 0;
    const poll = setInterval(() => {
      if (acted || !fs.existsSync(lock)) return;
      acted = Date.now();
      const file = path.join(p.folder, 'queue.json');
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      q.resolved = ['Q1'];
      q.resolutions = { Q1: { time: new Date().toISOString(), answer: 'this one', by: 'owner' } };
      fs.writeFileSync(file, JSON.stringify(q));
    }, 100);
    const r = await startWait(env, p.repo, ['--pulse', '--check-min', '0.01', '--debounce', '0.1', '--timeout', '0.05']).finally(() => clearInterval(poll));
    expect(acted).toBeGreaterThan(0);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^OWNER ACTED: resolve Q1$/m);
    expect(fs.existsSync(`${lock}.woke`)).toBe(true);
  }, 90_000);
});

// HN-5: `wait` and `rescue` print the running host's text from its adapter (wakeLines, scheduleLines; the host is
// RAVENSEAT_HOST here). The adapter text itself is locked in lib/__tests__/hostWakeSchedule.test.ts.
describe('HN-5: wait and rescue print the host adapter text', () => {
  it('wait: a Codex host gets its adapter wake line; the Claude host prints no wake line (as before)', async () => {
    const short = ['wait', '--debounce', '0', '--timeout', String(1 / 3600), '--check-min', '0'];
    const codex = project([]);
    const c = await codex.runAsync(short, { RAVENSEAT_HOST: 'codex' });
    expect(c.out).toContain('Waiting for the owner');
    expect(c.out).toContain('Wakeup: Codex promises none when a command ends');
    const claude = project([]);
    const d = await claude.runAsync(short, { RAVENSEAT_HOST: 'claude' });
    expect(d.out).toContain('Waiting for the owner');
    expect(d.out).not.toContain('Wakeup');
    const e = await project([]).runAsync(short, { RAVENSEAT_HOST: 'antigravity' });
    expect(e.out).toContain('set a one-time timer with the schedule tool');
  }, 60_000);

  it('rescue on/off: an Antigravity host gets the schedule tool, the Claude host the /loop and CronDelete lines', () => {
    const ag = project([]);
    const on = ag.run(['rescue', 'on', '--hours', '1'], { RAVENSEAT_HOST: 'antigravity' });
    expect(on.code).toBe(0);
    expect(on.out).toContain('with the schedule tool');
    expect(on.out).not.toContain('CronCreate');
    expect(ag.run(['rescue', 'off'], { RAVENSEAT_HOST: 'antigravity' }).out).toContain('Stop it now: cancel the schedule in Antigravity');
    const claude = project([]);
    expect(claude.run(['rescue', 'on', '--hours', '1'], { RAVENSEAT_HOST: 'claude' }).out).toContain("Start it in the orchestrator session with Claude Code's /loop:");
    expect(claude.run(['rescue', 'off'], { RAVENSEAT_HOST: 'claude' }).out).toContain('Stop it now: CronDelete the job (CronList shows its id), or end the /loop.');
  }, 60_000);
});

// AGY-WAIT-FOREGROUND-1: Antigravity ends all a command started when the command ends. The rules on planted run files are
// in lib/__tests__/waitRunner.test.ts; here the real runner, a call that is killed, and the pulse.
describe('AGY-WAIT-FOREGROUND-1: a host that ends a run with its command', () => {
  const WHY = 'this host ends a run when the command that started it ends';
  const SCRIPTS = path.dirname(RAVENSEAT);

  /** A project with autonomy safe, whose track A has delivered DONE on its branch tip. */
  function delivered() {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-wait-pulse-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    copyRepoWithWorktree(repo, path.join(folder, 'wt-A'), {
      branch: 'main',
      files: { 'a.txt': 'a\n' },
      message: 'start',
      extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
    });
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', autonomy: { transitions: 'safe' } }));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: config,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    const tip = execFileSync('git', ['-C', repo, 'rev-parse', 'refs/heads/queue/A'], { env, encoding: 'utf8' }).trim();
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `RESULT status=DONE branch=queue/A head=${tip.slice(0, 12)} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`);
    seedQueue(folder, {
      projects: {},
      tasks: [{ id: 'A', title: 'Task A', domain: 'dom-A', class: 'D', status: 'running', mission: 'The mission for A.', owned_files: ['lib/A.ts'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', scratchpad: scratch }],
    });
    const run = (host: string, args: string[], more: Record<string, string> = {}) => {
      const r = spawnSync(process.execPath, args, { cwd: folder, env: { ...env, RAVENSEAT_HOST: host, ...more }, encoding: 'utf8' });
      return { code: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    return { folder, run };
  }

  it('acceptance 1: gates longer than the block budget end in the same call with the end line and exit code of a short run', async () => {
    const p = project([fakeGate('ran.txt', 2500, 3)]);
    const r = await p.runAsync(['gates', '--quick'], { QUEUE_WAIT_BLOCK_SEC: '1', RAVENSEAT_HOST: 'antigravity' });
    expect(r.code, `${r.out}${r.err}`).toBe(1);
    expect(r.out).toMatch(/RED: 1 of 1 gate\(s\) --quick failed/);
    expect(r.out).not.toMatch(/RUNNING/);
  }, 60_000);

  // Fix round 1: which calls these are is in lib/__tests__/waitRunner.test.ts (waitsToEnd).
  it('a Claude Code builder under that host keeps the block budget: the RUNNING line, and its command gives the result', async () => {
    const p = project([fakeGate('ran.txt', 5000, 3)]);
    const task = { id: 'T-1', title: 'Task 1', domain: 'dom', class: 'D', status: 'running', mission: 'The mission.', owned_files: ['a.txt'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/T-1' };
    seedQueue(p.folder, { projects: {}, tasks: [task], after: (q) => { q.tasks[0].attempts = [{ id: 1, state: 'running', client: 'claude' }]; } });
    const builder = { RAVENSEAT_HOST: 'antigravity', RAVENSEAT_TASK_ID: 'T-1' };
    const first = await p.runAsync(['gates', '--quick'], { ...builder, QUEUE_WAIT_BLOCK_SEC: '1' });
    expect(first.code, `${first.out}${first.err}`).toBe(75);
    const end = await p.runAsync(runningLine(first.out).next, { ...builder, QUEUE_WAIT_BLOCK_SEC: '60' });
    expect(end.code, `${end.out}${end.err}`).toBe(1);
    expect(end.out).toMatch(/RED: 1 of 1 gate\(s\) --quick failed/);
  }, 90_000);

  it('a call killed while it waits: the same command joins the run if it lives, and one gate run gives the result', async () => {
    const p = project([fakeGate('ran.txt', 6000)]);
    const env = { ...p.env, RAVENSEAT_HOST: 'antigravity' };
    const first = spawn(process.execPath, [RAVENSEAT, 'gates', '--quick'], { env, cwd: p.repo, stdio: 'ignore' });
    const gone = new Promise((resolve) => first.on('close', resolve));
    await expect.poll(() => p.ran('ran.txt'), { timeout: 30_000 }).toBe('start ');
    first.kill('SIGKILL'); // the call only: no handler runs, so it cannot print a line
    await gone;
    const again = await p.runAsync(['gates', '--quick'], { RAVENSEAT_HOST: 'antigravity' });
    expect(again.code, `${again.out}${again.err}`).toBe(0);
    expect(again.out).toContain('ALREADY RUNNING: the same ravenseat gates --quick');
    expect(again.out).toMatch(/ALL GREEN: 1 gate\(s\) --quick/);
    expect(p.ran('ran.txt')).toBe('start end ');
  }, 90_000);

  it('acceptance 2: pulse-check starts no receive and prints the one command to run, on every pulse', () => {
    const p = delivered();
    const pulse = () => p.run('antigravity', [RAVENSEAT, 'pulse-check', '--include-owner']);
    const first = pulse();
    expect(first.all).toContain(`AUTO SKIP A (receive): ${WHY}; run the command on its RECEIVE line`);
    for (const r of [first, pulse()]) {
      // One line with a Next: the sweep's "delivered-slot" line only repeats that the slot is held.
      expect(r.out.match(/^.*Next: .*\breceive A\b.*$/gm), r.all).toEqual([expect.stringMatching(/RECEIVE A: track-result\.md DONE, .* Next: \S.* receive A/)]);
      expect(r.all).not.toMatch(/receive started/);
    }
    // No run was started, and no attempt is recorded: the delivery is still to be received.
    const runs = path.join(p.folder, 'runs');
    expect(fs.existsSync(runs) ? fs.readdirSync(runs).filter((f) => f.startsWith('receive-')) : []).toEqual([]);
    expect(fs.existsSync(path.join(p.folder, 'auto-transitions.json'))).toBe(false);
  }, 120_000);

  // Fix round 1: the pulse's own refusal through the real sweep (lib/__tests__/stuckSweep.test.ts has the rule).
  // --full: without it a STUCK line that has not changed is said once an hour (lib/pulseSaid.js).
  it('the stuck sweep names the receive of an old delivery on every pulse, and records nothing as done', () => {
    const p = delivered();
    const report = path.join(p.folder, 'scratch', 'A', 'track-result.md');
    const old = new Date(Date.now() - 20 * 60_000);
    fs.utimesSync(report, old, old);
    for (const n of [1, 2]) {
      const r = p.run('antigravity', [RAVENSEAT, 'pulse-check', '--full']);
      expect(r.all, `pulse ${n}`).toMatch(new RegExp(`delivered A: .*Not fixed by itself \\(${WHY}, so nothing was started\\)\\. Next: \\S.* receive A\\b`));
      expect(r.all).not.toMatch(/acted once already|tried and failed/);
      // The sweep writes its memory only when it has something to remember.
      const memory = path.join(p.folder, 'stuck-sweep.json');
      expect(fs.existsSync(memory) ? JSON.parse(fs.readFileSync(memory, 'utf8')).done ?? {} : {}).toEqual({});
    }
  }, 120_000);

  // Fix round 1: the batch the pulse would start plans first, so its command is the plan, also when the plan says SOLO.
  it('the AUTO BATCH line names the plan; run as printed on a set that is slower as a batch it says SOLO and the merges one by one', async () => {
    const at = tempRepo('queue-wait-solo-', temporary);
    copyRepo(at.repo, { branch: 'develop' });
    // The full gate is measured far slower than two gates on part of the tests, so a batch does not pay.
    const rows = [
      { time: '2026-12-16T20:51:15.380Z', via: 'test-phases', phase: 'main', mode: 'full', picked: 705, run_s: 3013.8, exit: 0 },
      { time: '2026-12-21T20:51:15.380Z', via: 'test:changed', mode: 'some', gate: true, picked: 9, total: 900, run_s: 30, exit: 0 },
    ];
    fs.writeFileSync(path.join(at.folder, 'test-runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    const p = batchProject(at, {
      config: { gates: { full: ['node check.js'], timeoutSec: 3600 }, autonomy: { transitions: 'safe' }, merge: { autoBatch: 1 } },
      runner: 'process.exit(1);\n',
      vars: { RAVENSEAT_HOST: 'antigravity' },
    });
    p.track('A', { 'a.txt': 'a\n' });
    p.track('B', { 'b.txt': 'b\n' });
    const pulse = await p.run('pulse-check', '--include-owner');
    const line = /^AUTO BATCH .*$/m.exec(pulse.out)?.[0] ?? '';
    expect(line, pulse.out).toMatch(/^AUTO BATCH A B: ready, but .* Next: \S.* merge --batch --plan A B$/);
    const planned = await p.run(...line.slice(line.indexOf(' merge --batch') + 1).split(' '));
    expect(planned.out).toMatch(/^VERDICT: SOLO A B/m);
    expect(planned.out).toMatch(/One at a time: \S.* merge A, then \S.* merge B/);
    expect(['A', 'B'].map((id) => p.find(id).status)).toEqual(['review', 'review']);
  }, 120_000);

  // The steps run in a driver process with child_process.spawn replaced by a list, so nothing real starts.
  it('the other background steps of the pulse start nothing there and name their command; with Claude Code each one starts', () => {
    const p = delivered();
    const driver = path.join(p.folder, 'driver.mjs');
    fs.writeFileSync(
      driver,
      [
        "import cp from 'node:child_process';",
        "import fs from 'node:fs';",
        "import { syncBuiltinESMExports } from 'node:module';",
        'const started = [];',
        "cp.spawn = (_file, args) => (started.push(args.join(' ')), { pid: 1, on() { return this; }, unref() {} });",
        'syncBuiltinESMExports();',
        'const A = await import(process.env.ACT_URL);',
        "const said = (fn) => { try { fn(); return 'started'; } catch (e) { return e.message; } };",
        "const auto = (ids, extra) => A.startAutoRun(ids, { key: ids.join(), head: 'started', now: Date.now(), none: { started: false, active: false, lines: [], quiet: [] }, extra });",
        "const run = said(() => A.sweepDeps().startRun('receive', ['A']));",
        "const other = said(() => A.sweepDeps().spawn(['push-check', '--watch-ci', 'x']));",
        "const batch = auto(['A', 'B'], {});",
        "const one = auto(['A'], { one: true });",
        "console.log(JSON.stringify({ run, other, batch, one, started: started.length, memory: fs.existsSync(process.env.QUEUE_FOLDER + '/auto-batch.json') }));",
        '',
      ].join('\n'),
    );
    const steps = (host: string) => {
      const r = p.run(host, [driver], { ACT_URL: pathToFileURL(path.join(SCRIPTS, 'cli', 'pulse', 'act.mjs')).href });
      expect(r.code, r.all).toBe(0);
      return JSON.parse(r.out.trim().split('\n').pop()!);
    };
    const refused = `${WHY}, so nothing was started`;
    expect(steps('antigravity')).toMatchObject({
      run: refused,
      other: refused,
      started: 0,
      memory: false,
      batch: { started: false, active: true, items: [expect.stringMatching(/^AUTO BATCH A B: ready, but .* Next: \S.* merge --batch --plan A B$/)] },
      one: { started: false, active: true, items: [expect.stringMatching(/^AUTO MERGE A: ready, but .* Next: \S.* merge A --without-fill$/)] },
    });
    expect(steps('claude')).toMatchObject({ run: 'started', other: 'started', started: 4, memory: true, batch: { started: true }, one: { started: true } });
  }, 120_000);
});

// AGY-WAIT-REST-1: a review by another client (cli/advReview.mjs) on such a host. The automatic push is in
// lib/__tests__/waitRest.test.ts and autoPushRun.test.ts; the review with Claude Code as host is in xreviewFlow.test.ts.
describe('AGY-WAIT-REST-1: a review by another client on a host that ends a run with its command', () => {
  const RUN_LINE = /^XREVIEW RUN AR-1 codex: nothing runs it yet, .* Next, as a background command: \S.* xreview run AR-1 codex$/m;

  /** A project with two commits that are not pushed, and a stand-in codex that writes one line per run and answers once `go` is there. */
  function reviewed() {
    const p = project(['node -v'], { mode: undefined, adversarialReview: { starts: ['push'], agents: ['codex'] } });
    const git = (...args: string[]) => execFileSync('git', ['-C', p.repo, ...ID, ...args], { env: p.env, stdio: 'ignore' });
    for (const n of ['one', 'two']) {
      fs.writeFileSync(path.join(p.repo, `${n}.ts`), `export const ${n} = 1;\n`);
      git('add', '--', `${n}.ts`);
      git('commit', '-q', '-m', n);
    }
    git('update-ref', 'refs/remotes/origin/main', 'main~2');
    const bin = path.join(p.folder, 'bin');
    const script = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    const runs = path.join(p.folder, 'codex-runs.txt');
    const go = path.join(p.folder, 'go');
    const body = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] !== 'exec') process.exit(0); // the question if its sandbox starts (clients/codex/index.js sandboxDown) is no run
fs.appendFileSync(${JSON.stringify(runs)}, 'run ');
const row = { severity: 'M', class: 'unchecked-error', file: 'one.ts', line: 1, summary: 'a finding' };
const t = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(go)})) return;
  clearInterval(t);
  fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(row));
}, 100);
`;
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, body);
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '');
    if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'codex'), body, { mode: 0o755 });
    // The host's own program, which checks the findings: only looked for here, never started.
    for (const name of ['agy', 'agy.exe']) fs.writeFileSync(path.join(bin, name), '', { mode: 0o755 });
    const env = { ...p.env, RAVENSEAT_HOST: 'antigravity' } as NodeJS.ProcessEnv;
    // Windows keeps one PATH whatever its case: the test's own goes first.
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
    env.PATH = [bin, process.env.PATH ?? process.env.Path].join(path.delimiter);
    const start = (...args: string[]) => {
      const child = spawn(process.execPath, [RAVENSEAT, ...args], { env, cwd: p.repo, windowsHide: true });
      const r = { out: '', done: new Promise<number | null>((resolve) => child.on('close', resolve)) };
      for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (r.out += String(d)));
      return r;
    };
    const run = async (...args: string[]) => {
      const r = start(...args);
      return { code: await r.done, out: r.out };
    };
    const file = path.join(p.folder, 'adv-review.json');
    const state = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const edit = (fn: (running: { at: string; agents: Record<string, object> }) => void) => {
      const s = state();
      fn(s.running);
      fs.writeFileSync(file, JSON.stringify(s));
    };
    /** The owner changes the settings of the review. */
    const set = (adversarialReview: object) =>
      fs.writeFileSync(p.env.QUEUE_CONFIG!, JSON.stringify({ baseBranch: 'main', gates: { quick: ['node -v'], full: ['node -v'] }, adversarialReview }));
    return { start, run, state, edit, set, go, ran: () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8') : '') };
  }

  it('acceptance 2: nothing is started detached, push-check and every pulse print the command, and a second run of it joins the first', async () => {
    const p = reviewed();
    const push = await p.run('push-check');
    expect(push.out).toMatch(/^XREVIEW commits to push: AR-1 started with codex\. .*push-check does not wait for it: .* xreview run AR-1 codex$/m);
    // The time it has to start counts from the last pulse, so a long receive in between does not end the review.
    p.edit((r) => (r.agents.codex = { ...r.agents.codex, at: new Date(Date.now() - 3_600_000).toISOString() }));
    for (const n of [1, 2]) expect((await p.run('pulse-check')).out, `pulse ${n}`).toMatch(RUN_LINE);
    expect(p.state().running.agents.codex).toMatchObject({ state: 'waiting' });
    expect(p.state().running.agents.codex).not.toHaveProperty('pid');
    expect(p.ran()).toBe('');

    const first = p.start('xreview', 'run', 'AR-1', 'codex');
    await expect.poll(p.ran, { timeout: 40_000 }).toBe('run ');
    expect((await p.run('pulse-check')).out).not.toMatch(/XREVIEW RUN/);
    const second = p.start('xreview', 'run', 'AR-1', 'codex');
    await expect.poll(() => second.out, { timeout: 40_000 }).toMatch(/it runs already in another command, and this one waits for it/);
    fs.writeFileSync(p.go, '');
    expect([await first.done, await second.done], first.out + second.out).toEqual([0, 0]);
    for (const r of [first, second]) expect(r.out).toMatch(/AR-1 codex: answered\nNext: \S.* pulse-check/);
    expect(p.ran()).toBe('run ');
    // XREVIEW-AGY-AUTO-1: the finding is in, and its check is the next command.
    expect((await p.run('pulse-check')).out).toMatch(/^XREVIEW RUN AR-1 check: /m);
  }, 180_000);

  it('a run that was killed never reads as answered, and a command nobody ran for 3 hours ends the wait', async () => {
    const p = reviewed();
    const now = await p.run('xreview', 'now', '--agents', 'codex', '--from', 'main~2');
    expect(now.code, now.out).toBe(0);
    expect(now.out).toMatch(RUN_LINE);
    const old = new Date(Date.now() - 4 * 3_600_000).toISOString();
    p.edit((r) => (r.agents.codex = { state: 'waiting', at: old, pid: 2 ** 30 }));
    const again = await p.run('xreview', 'run', 'AR-1', 'codex');
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/Not run: codex is not waiting to run in AR-1/);
    p.edit((r) => Object.assign(r, { at: old, agents: { codex: { state: 'waiting', at: old } } }));
    const pulse = await p.run('pulse-check');
    expect(pulse.out).not.toMatch(/XREVIEW RUN/);
    expect(pulse.out).toMatch(/XREVIEW AR-1.*its command was not run within 3 hours/);
    expect(p.ran()).toBe('');
  }, 120_000);

  it('fix round 1: xreview now keeps a review whose command nobody has run yet, also an hour after the last pulse', async () => {
    const p = reviewed();
    const now = () => p.run('xreview', 'now', '--agents', 'codex', '--from', 'main~2');
    expect((await now()).out).toMatch(RUN_LINE);
    p.edit((r) => (r.agents.codex = { ...r.agents.codex, at: new Date(Date.now() - 3_600_000).toISOString() }));
    expect((await now()).out).toMatch(/Nothing was started: AR-1 is still running/);
    expect(p.state().running.agents.codex).toMatchObject({ state: 'waiting' });
  }, 120_000);

  it('fix round 1: a review that started by itself is dropped, not sent, once the owner turned its start off or took the agent out; one started by command is not', async () => {
    const p = reviewed();
    fs.writeFileSync(p.go, ''); // a run that starts all the same ends at once
    const PUSH = { starts: ['push'], agents: ['codex'] };
    const OFF = 'this start was turned off in the settings before its command was run';
    expect((await p.run('push-check')).out).toMatch(/AR-1 started with codex/);
    p.set({ ...PUSH, starts: [] });
    const run = await p.run('xreview', 'run', 'AR-1', 'codex');
    expect(run.code).not.toBe(0);
    expect(run.out).toContain(`Not run, and nothing was sent: ${OFF}.`);
    expect((await p.run('pulse-check')).out).toMatch(new RegExp(`XREVIEW AR-1 .*codex \\(${OFF}\\)`));

    // Not sent, so the same commits start again once it is on; now the pulse is the first to see the change.
    p.set(PUSH);
    expect((await p.run('push-check')).out).toMatch(/AR-2 started with codex/);
    p.set({ ...PUSH, agents: ['claude'] });
    const pulse = (await p.run('pulse-check')).out;
    expect(pulse).toMatch(/XREVIEW AR-2 .*codex \(codex was taken out of the settings before its command was run\)/);
    expect(pulse).not.toMatch(/XREVIEW RUN/);

    // By command: the settings name nobody, and it goes on. The same review as one of the count: dropped.
    p.set({});
    expect((await p.run('xreview', 'now', '--agents', 'codex', '--from', 'main~2')).code).toBe(0);
    expect((await p.run('pulse-check')).out).toMatch(/^XREVIEW RUN AR-3 codex: /m);
    p.edit((r) => Object.assign(r, { by: 'auto' }));
    p.set({ enabled: true, agents: ['codex'] });
    expect((await p.run('pulse-check')).out).toMatch(/^XREVIEW RUN AR-3 codex: /m);
    p.set({ enabled: false, agents: ['codex'] });
    const last = (await p.run('pulse-check')).out;
    expect(last).toMatch(new RegExp(`XREVIEW AR-3: .*codex \\(${OFF}\\)`));
    expect(last).not.toMatch(/XREVIEW RUN/);
    expect(p.ran()).toBe('');
  }, 180_000);

  it('fix round 1: a push that is due wakes wait --pulse once there; with Claude Code as host the wait neither wakes nor starts it', () => {
    const p = project([], { push: { mode: 'per-merge' } });
    const file = path.join(p.folder, 'push-async.json');
    const failed = JSON.stringify({ status: 'failed', attempts: 1, error: 'the remote is offline', at: '2026-01-01T00:00:00.000Z' });
    fs.writeFileSync(file, failed);
    const wait = (host: string, timeout: string) => p.run(['wait', '--pulse', '--check-min', '0.01', '--timeout', timeout], { RAVENSEAT_HOST: host });
    expect(wait('claude', '0.0005').out).not.toContain('PULSE ACTION');
    const woke = wait('antigravity', '0.01');
    expect(woke.code, woke.err).toBe(0);
    expect(woke.out).toMatch(/^PULSE ACTION: 1\r?\nPUSH main: the last push failed \(the remote is offline\), .* Next: \S.*autoPush\.mjs"? --run$/m);
    expect(wait('antigravity', '0.0005').out).not.toContain('PULSE ACTION');
    expect(fs.readFileSync(file, 'utf8')).toBe(failed);
  }, 90_000);
});
