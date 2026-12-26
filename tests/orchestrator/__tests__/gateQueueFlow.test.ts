// =============================================================
// gateQueueFlow.test.ts: gates.mjs with the gate queue and the memory sampling, with real processes, and `ravenseat machine`.
//
// Locks: of two concurrent heavy runs the second one waits, says for whom, and has `wait_sec` in its gate row; the time
// budget does not run during the wait; a killed holder does not stop the next run (the pid check); a red run gives its slot
// back; a light run does not queue; a gate command gets the queue turned off; a red run with low free memory says it is
// probably load and stays red.
//
// vitest.config.mjs turns the queue off for the whole test run (QUEUE_GATE_QUEUE=off), so that no other test file queues.
// These tests turn it on and give each run its own temp root in QUEUE_GATE_QUEUE_DIR: they share nothing with the machine's
// real queue or with other test files. Never the main repo or the real queue.
// =============================================================
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { seedQueue } from './helpers/seedQueue';

const HERE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const GATES = path.join(HERE, 'gates.mjs');
const QUEUE = path.join(HERE, 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
/** One running track, the state `machine` reads as "a track runs". */
const RUNNING_A = { id: 'A', title: 'A', domain: 'd', class: 'K', mission: 'A track.', status: 'running' };
const sleepGate = (ms: number) => `node -e "setTimeout(()=>{},${ms})"`;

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

type Options = { quick?: string[]; full?: string[]; lastSec?: number | null; extra?: Record<string, unknown> };

/** A temp git repo with its config, time log and own queue root. */
function project({ quick = [], full = [], lastSec = 500, extra = {} }: Options) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-queue-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  fs.mkdirSync(repo);
  fs.mkdirSync(data);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ gates: { quick, full }, loadGuard: { minFreeMemoryPct: 10 }, ...extra }));
  const timeLog = path.join(folder, 'time.jsonl');
  if (lastSec != null)
    fs.writeFileSync(
      timeLog,
      `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: lastSec })}\n${JSON.stringify({ event: 'gate', kind: 'full', duration_s: lastSec })}\n`,
    );
  const queueRoot = path.join(folder, 'gate-queue');
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_GATE_QUEUE: 'on',
    QUEUE_GATE_QUEUE_DIR: queueRoot,
    QUEUE_LOAD: 'free=50',
  };
  // Hermetic (GQ-1): the run mark of a gate run this test may itself run inside would make every run here nested.
  delete env.RAVENSEAT_GATE_PARENT;
  const lastRow = () => {
    const rows = fs.readFileSync(timeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return rows[rows.length - 1];
  };
  return { folder, repo, data, env, queueRoot, timeLog, lastRow };
}

type Run = { status: number | null; out: string };
/** Starts gates.mjs. `done` resolves with its exit code and output; `child` is there for killing it. */
function start(p: ReturnType<typeof project>, ...args: string[]) {
  const child = spawn(process.execPath, [GATES, ...args, '--cwd', p.repo], { env: p.env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const done = new Promise<Run>((resolve) => child.on('close', (status) => resolve({ status, out })));
  return { child, done, output: () => out };
}

async function until(what: string, ok: () => boolean, ms = 30_000) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const holderFile = (p: ReturnType<typeof project>) => path.join(p.queueRoot, 'slot-0', 'holder.json');

/** Slot-0's holder pid, or null while holder.json is missing or not written out yet (the file exists before its text). */
function holderPid(p: ReturnType<typeof project>): number | null {
  try {
    return JSON.parse(fs.readFileSync(holderFile(p), 'utf8')).pid;
  } catch {
    return null;
  }
}

/** The run's end. Past `ms` it is stopped, and the error shows what it printed and what slot-0 holds. */
async function ended(p: ReturnType<typeof project>, run: ReturnType<typeof start>, ms = 40_000): Promise<Run> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      run.child.kill('SIGKILL');
      const holder = fs.existsSync(holderFile(p)) ? JSON.stringify(fs.readFileSync(holderFile(p), 'utf8')) : 'none';
      reject(new Error(`the run did not end in ${ms} ms; holder.json: ${holder}; its output:\n${run.output()}`));
    }, ms);
  });
  return Promise.race([run.done, late]).finally(() => clearTimeout(timer));
}

describe('two concurrent heavy runs', () => {
  it('a signal that never comes fails the wait within its limit and says what it waited for', async () => {
    await expect(until('a slot nobody frees', () => false, 100)).rejects.toThrow('timed out waiting for: a slot nobody frees');
  });

  it('the second one waits, says for whom, and has wait_sec in its row', async () => {
    // The gate ends when the test makes ../go (at most 60 s), so the first run holds the slot until the second one waits.
    const p = project({ quick: [`node -e "const t=Date.now();const i=setInterval(()=>{if(require('fs').existsSync('../go')||Date.now()-t>60000)clearInterval(i)},50)"`] });
    const first = start(p, '--quick', '--track', 'FIRST');
    const firstPid = first.child.pid;
    await until('the first run holds the slot', () => holderPid(p) === firstPid);

    const second = start(p, '--quick', '--track', 'SECOND');
    await until('the second run says it waits', () => second.output().includes('GATE QUEUE'));
    expect(second.output()).toContain(`pid ${firstPid}`);
    expect(second.output()).toContain('(FIRST)');
    fs.writeFileSync(path.join(p.folder, 'go'), '');

    const [a, b] = await Promise.all([first.done, second.done]);
    expect(a.status).toBe(0);
    expect(b.status).toBe(0);
    expect(a.out).not.toContain('GATE QUEUE');
    const row = p.lastRow();
    expect(row.track).toBe('SECOND');
    expect(row.wait_sec).toBeGreaterThan(0);
    // The wait is not part of the duration: the slot is what kept it out, not the gate.
    expect(row.duration_s).toBeLessThan(row.wait_sec + 30);
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
  }, 90_000);
});

/** Holds slot-0 (or slot `i`) for this test's own process: a living pid that is not the run's. */
function holdForTest(p: ReturnType<typeof project>, i = 0, extra: Record<string, unknown> = {}) {
  fs.mkdirSync(path.join(p.queueRoot, `slot-${i}`), { recursive: true });
  fs.writeFileSync(path.join(p.queueRoot, `slot-${i}`, 'holder.json'), JSON.stringify({ pid: process.pid, kind: 'full', project: 'other', track: 'HOLDER', started: new Date().toISOString(), ...extra }));
}

describe('the time budget', () => {
  // GQ-1 item 1 (incident 07.12: a wait for a lock held for 2 h was outside every budget): every wait has an end. Since
  // U2 the slot wait no longer counts against the budget (budgetAfterWait); with gateQueue.maxWaitMin 0 the budget,
  // counted from the wait's start, is what ends it.
  it('with maxWaitMin 0 the budget ends the wait: NOT COMPLETED (exit 3), naming the holder', async () => {
    const p = project({ quick: [sleepGate(100)], extra: { gateQueue: { maxWaitMin: 0 } } });
    holdForTest(p);
    const log = path.join(p.folder, 'gates.log');
    const t0 = Date.now();
    const r = await start(p, '--quick', '--timeout-sec', '3', '--log', log).done;
    expect(Date.now() - t0, r.out).toBeLessThan(30_000);
    expect(r.status, r.out).toBe(3);
    expect(r.out).toMatch(/NOT COMPLETED: waited \d+ min for a gate queue slot, held by HOLDER of other, pid \d+; the time budget of this run \(3 s/);
    expect(r.out).toContain('neither green nor red');
    expect(fs.readFileSync(log, 'utf8')).toContain('NOT COMPLETED');
    // Not a gate run: no row (so the next run is not judged light or heavy by it), and the held slot is untouched.
    expect(p.lastRow()).toMatchObject({ duration_s: 500 });
    expect(fs.existsSync(holderFile(p))).toBe(true);
  }, 60_000);

  it('without a budget the wait still ends at gateQueue.maxWaitMin', async () => {
    const p = project({ quick: [sleepGate(100)], extra: { gateQueue: { maxWaitMin: 0.05 } } });
    holdForTest(p);
    const r = await start(p, '--quick', '--timeout-sec', '0').done;
    expect(r.status, r.out).toBe(3);
    expect(r.out).toMatch(/NOT COMPLETED: .*gateQueue\.maxWaitMin \(0\.05 min\)/);
  }, 60_000);

  it('still stops a gate over the budget, with the words ravenseat merge looks for', async () => {
    const p = project({ quick: [sleepGate(60_000)], lastSec: null });
    const log = path.join(p.folder, 'gates.log');
    const r = await start(p, '--quick', '--timeout-sec', '2', '--log', log).done;
    expect(r.status).toBe(1);
    expect(fs.readFileSync(log, 'utf8')).toMatch(/time budget/);
  }, 60_000);

  // GQ-PRIO: with gateQueue.priority merge-first the slot wait is outside the budget. gates.mjs reads it (the WIRE lines
  // of GQ-PRIO are in main since 0.31.0); a hard check, not a skip, so a lost wiring goes red (TEST-P0-1).
  const WIRED = fs.readFileSync(GATES, 'utf8').includes('GQ.budgetAfterWait(');
  it('GQ-PRIO: gates.mjs calls GQ.budgetAfterWait', () => {
    expect(WIRED, 'gates.mjs no longer calls GQ.budgetAfterWait(').toBe(true);
  });
  it('merge-first: a wait longer than the budget is not counted; the run is green once the slot is free', async () => {
    const p = project({ quick: [sleepGate(500)], extra: { gateQueue: { priority: 'merge-first', maxWaitMin: 0.5 } } });
    holdForTest(p);
    const run = start(p, '--quick', '--timeout-sec', '2');
    await until('the run says it waits', () => run.output().includes('GATE QUEUE'));
    expect(run.output()).toContain('does not count against the time budget');
    // A run that gives up takes its ticket out of line, so its ticket still there after the 2 s budget shows that it waits on.
    const line = path.join(p.queueRoot, 'waiting');
    await until('the run still waits past its 2 s budget', () =>
      fs.readdirSync(line).filter((f) => f.endsWith('.json')).some((f) => {
        const { pid, arrived } = JSON.parse(fs.readFileSync(path.join(line, f), 'utf8'));
        return pid === run.child.pid && Date.now() - Date.parse(arrived) > 2200;
      }));
    fs.rmSync(path.join(p.queueRoot, 'slot-0'), { recursive: true });
    const r = await run.done;
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/^NOT COMPLETED:/m);
    expect(p.lastRow().wait_sec).toBeGreaterThan(2); // longer than the budget
  }, 60_000);
});

describe('the slot', () => {
  it('is taken over from a holder that was killed (the pid check is the safety net)', async () => {
    const p = project({ quick: [sleepGate(6000)] });
    const first = start(p, '--quick');
    // Not only that the file exists: a run killed before its text is written leaves a slot nobody can name, which the next
    // run counts as one being created for a minute (gateQueue.js CREATING_MS), as long as this test's whole limit.
    await until('the first run holds the slot', () => holderPid(p) === first.child.pid);
    first.child.kill('SIGKILL');
    await ended(p, first);
    expect(holderPid(p)).toBe(first.child.pid); // it had no chance to clean up
    // Lighter gate for the next run, so the test does not wait for the first run's sleeping child.
    fs.writeFileSync(p.env.QUEUE_CONFIG as string, JSON.stringify({ gates: { quick: [sleepGate(10)] } }));
    const r = await ended(p, start(p, '--quick'));
    expect(r.status, r.out).toBe(0);
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
  }, 60_000);

  it('is given back after a red run', async () => {
    const p = project({ quick: ['node -e "process.exit(3)"'] });
    const r = await start(p, '--quick').done;
    expect(r.status).toBe(1);
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
    // No wait on a free slot; taking it can show as 0.1 s on a loaded CI runner.
    expect(p.lastRow().wait_sec).toBeLessThan(1);
  }, 60_000);

  it('is not needed by a run without history', async () => {
    const p = project({ quick: ['node -e "0"'], lastSec: null });
    fs.mkdirSync(path.join(p.queueRoot, 'slot-0'), { recursive: true });
    fs.writeFileSync(holderFile(p), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
    const r = await start(p, '--quick').done;
    expect(r.status).toBe(0);
    expect(r.out).not.toContain('GATE QUEUE');
    expect(p.lastRow()).not.toHaveProperty('wait_sec');
  }, 60_000);

  it('is not needed by a heavy run when turned off in the config', async () => {
    const p = project({ quick: ['node -e "0"'], extra: { gateQueue: { enabled: false } } });
    p.env.QUEUE_GATE_QUEUE = undefined;
    fs.mkdirSync(path.join(p.queueRoot, 'slot-0'), { recursive: true });
    fs.writeFileSync(holderFile(p), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
    const r = await start(p, '--quick').done;
    expect(r.status).toBe(0);
    expect(r.out).not.toContain('GATE QUEUE');
  }, 60_000);

  it('is never asked for by a gate command: it runs with the queue turned off', async () => {
    const p = project({ quick: [`node -e "require('fs').writeFileSync('seen.txt', String(process.env.QUEUE_GATE_QUEUE))"`] });
    const r = await start(p, '--quick').done;
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(p.repo, 'seen.txt'), 'utf8')).toBe('off');
  }, 60_000);

  // MERGE-REUSE-1 review L2: a gate command never gets the wait-mode credit file (gates.mjs childEnvironment), so a
  // project's own gate queue can never move the wait run's hard cap.
  it('a gate command never gets RAVENSEAT_WAIT_CREDIT', async () => {
    const p = project({ quick: [`node -e "require('fs').writeFileSync('credit.txt', String(process.env.RAVENSEAT_WAIT_CREDIT))"`] });
    p.env.RAVENSEAT_WAIT_CREDIT = path.join(p.repo, 'fake-credit.txt');
    const r = await start(p, '--quick').done;
    expect(r.status, r.out).toBe(0);
    expect(fs.readFileSync(path.join(p.repo, 'credit.txt'), 'utf8')).toBe('undefined');
  }, 60_000);
});

describe('GQ-1: no single run freezes the queue', () => {
  // Item 4 (incident 07.12: raising slots 1 -> 2 did not help, every waiter had read the count once).
  it('a run that waits takes a second slot as soon as gateQueue.slots is raised in the config', async () => {
    const p = project({ quick: [sleepGate(100)] });
    holdForTest(p);
    const run = start(p, '--quick');
    await until('the run says it waits', () => run.output().includes('GATE QUEUE'));
    const cfg = JSON.parse(fs.readFileSync(p.env.QUEUE_CONFIG as string, 'utf8'));
    fs.writeFileSync(p.env.QUEUE_CONFIG as string, JSON.stringify({ ...cfg, gateQueue: { slots: 2 } }));
    const r = await run.done;
    expect(r.status, r.out).toBe(0);
    expect(fs.existsSync(holderFile(p))).toBe(true); // slot-0 still held by the test: the run used slot-1
  }, 60_000);

  // Item 2: the parent's mark, even with the queue variable gone.
  it('a nested run (the run mark of a living gate run) never waits for the slot, and says so', async () => {
    const p = project({ quick: [sleepGate(100)] });
    holdForTest(p);
    p.env.QUEUE_GATE_QUEUE = undefined;
    p.env.RAVENSEAT_GATE_PARENT = JSON.stringify({ pids: [process.pid], locks: [] });
    const r = await start(p, '--quick').done;
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/NESTED: this run is inside gate run pid \d+, so it does not wait for the gate queue/);
    expect(r.out).not.toContain('GATE QUEUE: waiting');
  }, 60_000);

  // Item 3: alive, but no output and no child CPU for stuckMin: named in the wait line, never stopped.
  it('a holder without progress for its stuckSec is named STUCK with its pid and command; nothing is stopped', async () => {
    // maxWaitMin 0: the 3 s budget from the wait's start ends the wait (the wait is outside the budget since U2).
    const p = project({ quick: [sleepGate(100)], extra: { gateQueue: { maxWaitMin: 0 } } });
    // `started` is this process's own start: a start 30 min back is before a fresh CI runner's boot (or this pid's own
    // start), and AUD-B2-2's holderAlive then reads the test's pid as reused, so the slot looked free (CI red at
    // ae5b9bc). stuckSec 1, so the holder is silent past it however young the test process is.
    holdForTest(p, 0, { stuckSec: 1, started: new Date(Date.now() - Math.ceil(process.uptime() * 1000) - 2000).toISOString() });
    fs.writeFileSync(
      path.join(p.queueRoot, 'slot-0', 'progress.json'),
      JSON.stringify({ command: 'npx vitest run', commandAt: new Date(Date.now() - 25 * 60_000).toISOString(), outputAt: new Date(Date.now() - 21 * 60_000).toISOString() }),
    );
    const run = start(p, '--quick', '--timeout-sec', '3');
    const r = await run.done;
    expect(r.out).toMatch(/STUCK: pid \d+ is alive but has had no output and no child CPU for \d+ min, command: npx vitest run/);
    expect(r.out).toContain('nothing is stopped automatically');
    expect(fs.existsSync(holderFile(p))).toBe(true);
  }, 60_000);

  it('the holder notes its command and output in the slot while it runs', async () => {
    // A script file, not `node -e`: the slot note redacts an inline script (lib/silentSnapshot.js redactCommand), and
    // it should, since other projects can read the shared slot folder.
    const p = project({ quick: ['node tick.js'] });
    fs.writeFileSync(path.join(p.repo, 'tick.js'), "console.log('tick');setTimeout(()=>{},3000);\n");
    const run = start(p, '--quick');
    const progress = path.join(p.queueRoot, 'slot-0', 'progress.json');
    await until('the holder writes its progress', () => fs.existsSync(progress));
    const note = JSON.parse(fs.readFileSync(progress, 'utf8'));
    expect(note.command).toContain('tick');
    expect(Date.parse(note.commandAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.parse(fs.readFileSync(holderFile(p), 'utf8')).stuckSec).toBe(20 * 60);
    expect((await run.done).status).toBe(0);
  }, 60_000);
});

describe('free memory during the run', () => {
  const RED = 'node -e "process.exit(1)"';

  it('a red run below the limit says it is probably load, with the figure, and stays red', async () => {
    const p = project({ quick: [RED], lastSec: null });
    p.env.QUEUE_LOAD = 'free=5';
    const log = path.join(p.folder, 'gates.log');
    const r = await start(p, '--quick', '--log', log).done;
    expect(r.status).toBe(1);
    expect(r.out).toContain('free memory fell to 5 %');
    expect(r.out).toContain('probably load');
    expect(r.out).toMatch(/RED: 1 of 1/);
    expect(fs.readFileSync(log, 'utf8')).toContain('probably load');
    const row = p.lastRow();
    expect(row.min_free_memory_pct).toBe(5);
    expect(row.exit).toBe(1);
  }, 60_000);

  it('says nothing on a red run above the limit, or on a green run below it', async () => {
    const red = project({ quick: [RED], lastSec: null });
    const r1 = await start(red, '--quick').done;
    expect(r1.status).toBe(1);
    expect(r1.out).not.toContain('probably load');
    expect(red.lastRow().min_free_memory_pct).toBe(50);

    const green = project({ quick: ['node -e "0"'], lastSec: null });
    green.env.QUEUE_LOAD = 'free=5';
    const r2 = await start(green, '--quick').done;
    expect(r2.status).toBe(0);
    expect(r2.out).not.toContain('probably load');
    expect(green.lastRow().min_free_memory_pct).toBe(5);
  }, 60_000);
});

describe('ravenseat machine', () => {
  const machine = (p: ReturnType<typeof project>, ...args: string[]) =>
    spawnSync(process.execPath, [QUEUE, 'machine', ...args], { env: { ...p.env, QUEUE_MACHINE: 'mem=32,cores=8' } as NodeJS.ProcessEnv, encoding: 'utf8' });

  it('shows the cores, the memory, the free memory and the suggestion, and changes nothing', () => {
    const p = project({ full: ['node -e "0"'] });
    const r = machine(p);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('8');
    expect(r.stdout).toContain('32 GB');
    expect(r.stdout).toContain('50 %');
    // Capacity from RAM and CPU: (32 - 8 - 3 - 2) / 0.7 = 27, capped by the 8 cores. "Now" is the queue's load rule
    // (finding #17): with no queue, maxConcurrent is the capacity, and 50 % free is above the 40 % all-slots line.
    expect(r.stdout).toContain('Capacity:    8 parallel track(s) (the fixed estimate from RAM and CPU)');
    expect(r.stdout).toContain('Suggested maxConcurrent: 8 (the capacity)');
    expect(r.stdout).toMatch(/Now: +8 of 8 slots \(what free memory allows at this moment\)/);
    expect(r.stdout).toContain('Estimate');
    expect(fs.existsSync(path.join(p.data, 'queue.json'))).toBe(false);
  }, 60_000);

  it('uses memory and cores, not the free memory, while a track runs', () => {
    const p = project({ full: ['node -e "0"'] });
    seedQueue(p.data, { projects: {}, tasks: [RUNNING_A] });
    const r = spawnSync(process.execPath, [QUEUE, 'machine'], {
      env: { ...p.env, QUEUE_MACHINE: 'mem=16,cores=8', QUEUE_LOAD: 'free=90' } as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    // (16 - 8 - 3 - 2) / 0.7 = 4.3; the 90 % free is not used, since a track is running.
    expect(r.stdout).toContain('Suggested maxConcurrent: 4');
    expect(r.stdout).not.toContain('free now');
  }, 60_000);

  it('--measure refuses with an explanation while a track runs', () => {
    const p = project({ full: [`node -e "require('fs').writeFileSync('ran.txt','x')"`] });
    seedQueue(p.data, { projects: {}, tasks: [RUNNING_A] });
    const r = machine(p, '--measure');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Not measured');
    expect(r.stderr).toContain('A');
    expect(fs.existsSync(path.join(p.repo, 'ran.txt'))).toBe(false);
  }, 60_000);

  it('--measure runs the full check once and shows the time, the lowest free memory and a suggestion', () => {
    const p = project({ full: [`node -e "require('fs').appendFileSync('ran.txt','x')"`], lastSec: null });
    const r = machine(p, '--measure');
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(p.repo, 'ran.txt'), 'utf8')).toBe('x');
    expect(r.stdout).toMatch(/Full check: [\d.]+ s/);
    expect(r.stdout).toContain('50 % before, 50 % at the lowest');
    expect(r.stdout).toContain('for this project on this machine: 8');
    expect(r.stdout).toContain('No quick check is set');
    expect(r.stdout).toContain('Estimate');
  }, 60_000);

  it('--measure also runs the quick check once, first, and counts it per track', () => {
    const p = project({
      quick: [`node -e "require('fs').appendFileSync('ran.txt','q')"`],
      full: [`node -e "require('fs').appendFileSync('ran.txt','f')"`],
      lastSec: null,
    });
    const r = machine(p, '--measure');
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(p.repo, 'ran.txt'), 'utf8')).toBe('qf');
    expect(r.stdout).toMatch(/Quick check: [\d.]+ s/);
    expect(r.stdout).toMatch(/Full check: [\d.]+ s/);
    expect(r.stdout).toContain('one track about 0.1 GB');
  }, 60_000);

  it('--measure stops before the full check when the quick check is red', () => {
    const p = project({
      quick: ['node -e "process.exit(1)"'],
      full: [`node -e "require('fs').appendFileSync('ran.txt','f')"`],
      lastSec: null,
    });
    const r = machine(p, '--measure');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('RED');
    expect(fs.existsSync(path.join(p.repo, 'ran.txt'))).toBe(false);
  }, 60_000);

  it('--measure keeps the exit code of a red check', () => {
    const p = project({ full: ['node -e "process.exit(1)"'], lastSec: null });
    const r = machine(p, '--measure');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('RED');
  }, 60_000);

  it('--measure says so when there is no full check', () => {
    const p = project({ full: [] });
    const r = machine(p, '--measure');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('gates.full is empty');
  }, 60_000);
});

describe('the order among waiters', () => {
  it('a run in the main checkout waits as base, ahead of a track ticket that came first, and leaves the line after', async () => {
    const p = project({ quick: ['node -e "0"'] });
    // The slot is held by this test's own process (a living pid that is not the run's).
    fs.mkdirSync(path.join(p.queueRoot, 'slot-0'), { recursive: true });
    fs.writeFileSync(holderFile(p), JSON.stringify({ pid: process.pid, kind: 'full', project: 'other', started: new Date().toISOString() }));
    // A track run that has waited for a minute, also held by a living pid (this process) with a fresh heartbeat.
    const waiting = path.join(p.queueRoot, 'waiting');
    fs.mkdirSync(waiting, { recursive: true });
    const arrived = Date.now() - 60_000;
    fs.writeFileSync(path.join(waiting, `${process.pid}-${arrived}.json`), JSON.stringify({ pid: process.pid, class: 'track', arrived: new Date(arrived).toISOString(), project: 'demo', kind: 'quick', track: 'T1' }));
    const run = start(p, '--quick');
    await until('the run says it waits', () => run.output().includes('GATE QUEUE'));
    expect(run.output()).toContain('Place 1 in line');
    const own = fs.readdirSync(waiting).filter((n) => !n.startsWith(`${process.pid}-`));
    expect(own).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(waiting, own[0]), 'utf8')).class).toBe('base');
    fs.rmSync(path.join(p.queueRoot, 'slot-0'), { recursive: true });
    const r = await run.done;
    expect(r.status).toBe(0);
    expect(fs.readdirSync(waiting).filter((n) => !n.startsWith(`${process.pid}-`))).toEqual([]);
  }, 60_000);
});

// GQ-PRIO (FR-78: a base check after a merge waited 13+ min behind three track heavy runs). Real waiters on a real
// queue folder, one slot: the order they get the slot in is pinned per gateQueue.priority.
describe('GQ-PRIO: the order in which real waiters get the slot', () => {
  const GQ = require('../../../plugin/scripts/orchestrator/lib/gateQueue.js');
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function served(prio: string) {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'gq-prio-flow-'));
    temporary.push(top);
    const root = path.join(top, 'q');
    const slot0 = path.join(root, 'slot-0');
    fs.mkdirSync(slot0, { recursive: true });
    fs.writeFileSync(path.join(slot0, 'holder.json'), JSON.stringify({ pid: 990001, kind: 'full', project: 'other', started: new Date().toISOString() }));
    const got: string[] = [];
    const waiter = (name: string, cls: string, pid: number) =>
      GQ.acquireWait({
        root,
        slots: 1,
        who: { project: 'demo', kind: 'quick', track: name },
        order: { cls, agingMs: 10 * 60_000, prio },
        pid,
        alive: () => true,
        pollMs: 15,
      }).then(async (r: { slot: unknown }) => {
        got.push(name);
        await pause(20);
        GQ.release(r.slot);
      });
    // Three track runs first, then a receive, then the base gate after a merge.
    const runs: Promise<void>[] = [];
    for (const [name, cls, pid] of [['T1', 'track', 990101], ['T2', 'track', 990102], ['T3', 'track', 990103], ['RCV', 'receive', 990201], ['MERGE', 'base', 990301]] as const) {
      runs.push(waiter(name, cls, pid));
      await pause(10);
    }
    await until('every waiter is in line', () => fs.readdirSync(path.join(root, 'waiting')).length === 5);
    fs.rmSync(slot0, { recursive: true, force: true }); // the holder is done
    await Promise.all(runs);
    return got;
  }

  it('merge-first (and classes): the merge, then the receive, then the track runs first come, first served', async () => {
    expect(await served('merge-first')).toEqual(['MERGE', 'RCV', 'T1', 'T2', 'T3']);
    expect(await served('classes')).toEqual(['MERGE', 'RCV', 'T1', 'T2', 'T3']);
  }, 30_000);

  it('fifo: in the order they came', async () => {
    expect(await served('fifo')).toEqual(['T1', 'T2', 'T3', 'RCV', 'MERGE']);
  }, 30_000);
});
