// =============================================================
// redteam/rt15-hanging-gate.test.ts: RT-15 "a test that hangs never holds my merge forever" (plans/redteam-plan.md,
// finding 4).
//
// Why: receive always gave the quick gates a time budget, but merge gave it only when the base gate was on and was the
// same as the quick gates (cli/merge.mjs). With the base gate off, or with its own commands, one hanging test after the
// merge held the merge, and with it the queue, for as long as the test hung. Now the gates after the merge always get
// baseGate.timeoutSec: a gate over it is red, and the merge stops in bounded time.
//
// The gate is a small script that hangs in the main checkout and is green in the track's worktree, so receive passes
// and only the gates after the merge hang. baseGate.timeoutSec is 5 s here; the scenario must end well inside a minute.
//
// The same promise when the runner itself dies: the process that started a gate command can die without warning (a crash,
// SIGKILL, taskkill without /T, a closed terminal), and the command's time budget dies with it. A hanging command then
// lived on for ever: on POSIX it ran in its own process group (a kill of the parent's group never reached it), and on
// Windows a child outlives a parent that is ended alone. Each runner now starts its command through a guard
// (lib/treeRun.js) that ends the command's whole tree once the runner is gone. One scenario per runner: gates.mjs, the
// treeRun supervisor (lib/doneCheck.js runDoneWhen: the base gate, done_when, red-on-base) and lib/waitRunner.js. Only
// the runner is killed (no tree), and on POSIX also its process group, as a crashed merge's tree would be.
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanEnv } from '../helpers/runNode';
import { expectUserThingsIntact, snapshot, userMess } from './lab';
import { FIXTURE_CAP_MS, killTree, ownLive, ownTree, pidsStillAlive, project, queueSpace, SCRIPTS, tmp } from './project';
import { merge } from './merge';

/**
 * A gate script outside the repo: hangs unless it runs in a queue worktree, or hangs everywhere. A hanging one still
 * ends by itself after FIXTURE_CAP_MS (red, so it never reads as a pass), far beyond every budget here, so a red run of
 * this file cannot leave it running for days.
 */
function hangingGate(everywhere = false) {
  const file = path.join(tmp('rt15-gate-'), 'gate.cjs');
  // A hanging run appends its pid (the leak check is process.kill(pid, 0), not a PowerShell process list; test audit
  // 11.12). The gate is the leaf of its tree, so its own pid is the one that must be gone.
  const pids = JSON.stringify(path.join(path.dirname(file), 'pids'));
  const hang = `{ require('fs').appendFileSync(${pids}, process.pid + '\\n'); setInterval(() => {}, 1000); setTimeout(() => process.exit(1), ${FIXTURE_CAP_MS}); }`;
  fs.writeFileSync(file, everywhere ? `${hang}\n` : `if (!/[\\\\/]worktrees[\\\\/]/.test(process.cwd())) ${hang}\n`);
  return `node "${file}"`;
}

/** The gate's pid file, beside its script. */
const pidFileOf = (command: string) => path.join(path.dirname(command.replace(/^node "|"$/g, '')), 'pids');

/** The gate's processes still alive a moment after the run (a kill can take a moment to land); [] when none. */
const gateLeftovers = async (command: string) => {
  expect(fs.existsSync(pidFileOf(command)), 'the hanging gate ran').toBe(true);
  return pidsStillAlive(pidFileOf(command));
};

const BUDGET = { baseGate: { enabled: false, timeoutSec: 5 } };

describe('RT-15: a test that hangs never holds my merge forever', () => {
  it('receive: a gate that hangs stops at the time budget as GATE TIMEOUT, and is ended with everything it started', async () => {
    const gate = hangingGate(true);
    const p = project({ gates: [gate], config: BUDGET });
    p.cloudDelivers('A');
    const c = p.run('cloud', 'collect');
    expect(c.code, c.out).toBe(0); expect(c.out).toMatch(/GATE TIMEOUT: A's quick gates stopped at the time budget with no failing test/); // RCV-1: a hang with no failing test is state timeout at receive, not red
    expect(c.out).toMatch(/time budget of 5 s/);
    expect(c.ms).toBeLessThan(60_000);
    expect(await gateLeftovers(gate), 'a process of the hanging gate outlived the budget').toEqual([]);
  }, 120_000);

  it('merge with the base gate\'s own command hanging: the base check stops at the budget and leaves no process behind', async () => {
    // The base check runs its commands through lib/doneCheck.js runDoneWhen (spawnSync), not through gates.mjs: there a
    // timeout used to end only the shell, and on Windows the hanging node it had started lived on with a dead parent.
    const gate = hangingGate();
    const p = project({ config: { baseGate: { timeoutSec: 5, commands: [gate] } } });
    p.cloudDelivers('A');
    expect(p.run('cloud', 'collect').out).toMatch(/Gates GREEN/);
    const m = merge(p, 'A');
    expect(m.ms, 'the merge must end within the budget, not hang').toBeLessThan(60_000);
    // JAM-1: a check stopped only by its time budget, with no failed test, is unverified, not red: the merge goes on to
    // done and says BASE UNVERIFIED. RT-15's promise (the time and no process left behind) is unchanged.
    expect(m.code).toBe(0);
    expect(m.out).toMatch(/BASE UNVERIFIED/);
    expect(p.taskOf('A')?.status).toBe('done');
    expect(await gateLeftovers(gate), 'a process of the hanging base check outlived the budget').toEqual([]);
  }, 180_000);

  it('merge with the base gate off: the gates after the merge stop at the budget, unverified, and nothing of the user\'s is touched', async () => {
    const gate = hangingGate();
    const p = project({ gates: [gate], config: BUDGET });
    p.cloudDelivers('A');
    expect(p.run('cloud', 'collect').out).toMatch(/Gates GREEN/);
    // MRG-R1: a branch that holds the base tip reuses receive's green run and never starts the gates. The base moves on
    // here with a tool config every run depends on (MERGE-REUSE-1: a clean merge with no such file would reuse the tip's
    // run too), so the gates after the merge must run, and they hang.
    const gitEnv = cleanEnv({ GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined });
    fs.writeFileSync(path.join(p.repo, 'tsconfig.base.json'), '{}\n');
    const added = spawnSync('git', ['add', 'tsconfig.base.json'], { cwd: p.repo, encoding: 'utf8', env: gitEnv });
    expect(added.status, added.stderr).toBe(0);
    const moved = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'base moves on'], { cwd: p.repo, encoding: 'utf8', env: gitEnv });
    expect(moved.status, moved.stderr).toBe(0);
    userMess(p.repo);
    const before = snapshot(p.repo, p.folder);

    const m = merge(p, 'A');
    expect(m.ms, 'the merge must end within the budget, not hang').toBeLessThan(60_000);
    expect(m.code).toBe(0);
    // MERGE-ONCE-1: the quick gates run once on the merge commit in a staging copy before main moves, so the merge step
    // says the unverified verdict (cli/merge/mergeSteps.mjs, "UNVERIFIED: <id> merged at"), not a gate run after it.
    expect(m.out).toMatch(/UNVERIFIED: A merged at \w+; the quick gate stopped at the time budget \(5 s\) with no failed test/);
    expect(p.taskOf('A')?.status).toBe('done');
    // JAM-1: a run stopped only by the time budget, with no failed test, is unverified: the merge goes on to done and
    // the next full run or CI decides. The user's own things may not change.
    // Done is allowed now, and with it the merged cloud branch is cleaned up (as in rt20).
    expectUserThingsIntact(before, { ...queueSpace(), files: ['lib/A.ts'], done: ['A'], remoteRefs: ['refs/heads/claude/A'] });
    expect(await gateLeftovers(gate), 'a process of the hanging gate outlived the budget').toEqual([]);
  }, 180_000);
});

const posix = process.platform !== 'win32';

/** A command that writes its pid to its marker file and then hangs (up to FIXTURE_CAP_MS). */
function hangingCommand() {
  const dir = tmp('og-gate-');
  const started = path.join(dir, 'started');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    `require('fs').writeFileSync(${JSON.stringify(started)}, String(process.pid));\n` +
      `setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(1), ${FIXTURE_CAP_MS});\n`,
  );
  return { file, command: `node "${file}"`, started };
}

async function waitFor(file: string, ms = 60_000) {
  const until = Date.now() + ms;
  while (!fs.existsSync(file)) {
    if (Date.now() > until) throw new Error(`waited ${ms} ms for ${file}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}


/**
 * Still our running child? While Node holds the child's handle and has not seen it exit, its pid cannot have been
 * given to another process (Windows keeps the pid while a handle is open; POSIX until the child is reaped, which sets
 * exitCode or signalCode). So this is the identity check before a kill by pid (cicd-RV59).
 */
const stillOurs = (child: ChildProcess) => child.pid != null && child.exitCode === null && child.signalCode === null;

/** Kills the parent without warning: only it, or (POSIX, `group`) its whole process group. No handler runs. */
function killParent(parent: ChildProcess, group: boolean) {
  if (!stillOurs(parent)) throw new Error(`the parent ${parent.pid} ended before the crash (exit ${parent.exitCode ?? parent.signalCode}); nothing was killed`);
  if (group) process.kill(-parent.pid!, 'SIGKILL');
  else parent.kill('SIGKILL');
}

/** Starts `args` under node as the parent, waits until the hanging command runs, kills the parent, and lists what lives. */
async function crash(args: string[], gate: ReturnType<typeof hangingCommand>, { group = false, env = process.env, cwd = process.cwd() } = {}) {
  const parent = spawn(process.execPath, args, { cwd, env, detached: posix, stdio: 'ignore' });
  ownTree(parent);
  const exited = new Promise((r) => parent.on('exit', r));
  try {
    await waitFor(gate.started);
  } catch (e) {
    if (stillOurs(parent)) killTree(parent.pid!);
    throw e;
  }
  killParent(parent, group);
  await exited;
  // The guard looks every second; a tree kill takes a moment more on Windows. The hanging command is the leaf and wrote
  // its pid, so process.kill(pid, 0) answers (no PowerShell process list; test audit 11.12).
  const left = await pidsStillAlive(gate.started, 15_000);
  // pidsStillAlive gives only pids that still run as this run's process (ownLive: the run mark in the command line), so a
  // pid Windows gave to another process after the gate ended is never killed here.
  for (const pid of left) killTree(pid); // a red run: the leftover guard would end them anyway
  return left.map((pid) => `pid ${pid} (${gate.command})`);
}

const kills = posix ? [false, true] : [false];
const how = (group: boolean) => (group ? 'its process group is killed' : 'it alone is killed');

describe('RT-15: a runner that dies without warning takes its hanging command along', () => {
  for (const group of kills) {
    it(`gates.mjs: ${how(group)} while a gate hangs, and the gate does not live on`, async () => {
      const gate = hangingCommand();
      const p = project({ gates: [gate.command] });
      const left = await crash([path.join(SCRIPTS, 'gates.mjs'), '--quick', '--timeout-sec', '600', '--cwd', p.repo], gate, {
        group,
        env: p.env,
        cwd: p.repo,
      });
      expect(left, 'the gate outlived gates.mjs').toEqual([]);
    }, 120_000);

    it(`treeRun runBounded (runDoneWhen): ${how(group)} while the command hangs, and the command does not live on`, async () => {
      const gate = hangingCommand();
      const caller = path.join(tmp('og-caller-'), 'caller.cjs');
      fs.writeFileSync(
        caller,
        `require(${JSON.stringify(path.join(SCRIPTS, 'lib', 'treeRun.js'))}).runBounded(${JSON.stringify(gate.command)}, { cwd: process.cwd(), timeoutMs: 600000 });\n`,
      );
      const left = await crash([caller], gate, { group });
      expect(left, 'the command outlived the caller of runBounded').toEqual([]);
    }, 120_000);

    it(`waitRunner: ${how(group)} while its command hangs, and the command does not live on`, async () => {
      const gate = hangingCommand();
      const dir = tmp('og-wait-');
      const f = (n: string) => path.join(dir, n);
      fs.writeFileSync(f('lock'), 'run-1');
      const left = await crash(
        [path.join(SCRIPTS, 'lib', 'waitRunner.js'), f('done'), f('pid'), '600', f('lock'), 'run-1', '--', gate.file],
        gate,
        { group },
      );
      expect(left, 'the command outlived the wait runner').toEqual([]);
    }, 120_000);
  }
});

describe('RT-15: a leftover verdict needs the process identity, not the pid alone (PID reuse)', () => {
  it('a live process outside the run is never reported alive (so never killed); a live fixture of the run is', async () => {
    // A process that is alive but not this run's: what a reused pid looks like. Its command line has no run mark.
    const stranger = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${FIXTURE_CAP_MS})`], { env: cleanEnv(), stdio: 'ignore' });
    ownTree(stranger);
    const gate = hangingCommand();
    const fixture = spawn(process.execPath, [gate.file], { env: cleanEnv(), stdio: 'ignore' });
    ownTree(fixture);
    try {
      await waitFor(gate.started);
      const pidFile = path.join(tmp('og-reuse-'), 'pids');
      fs.writeFileSync(pidFile, `${stranger.pid}\n${fixture.pid}\n`);
      expect(await pidsStillAlive(pidFile, 0)).toEqual([fixture.pid]);
      expect(ownLive([stranger.pid!])).toEqual([]);
    } finally {
      stranger.kill();
      fixture.kill();
    }
  }, 60_000);
});
