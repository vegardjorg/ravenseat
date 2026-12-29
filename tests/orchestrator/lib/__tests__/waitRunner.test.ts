// =============================================================
// waitRunner.test.ts: receive, merge and gates on a host that ends a run with its command (AGY-WAIT-FOREGROUND-1).
//
// Antigravity ends all a command started when the command ends, so a RUNNING line there names a run that is already dead.
// With it as the recorded host each call waits until the run is over and gives its exit code, whatever the block budget
// and the stall limit; a call that is cut off says so and how to go on. The other hosts keep the RUNNING line, and so does
// a builder of another client under that host.
//
// The run files are planted (this process is the live runner), so no process starts (but one test of the
// runner's own cap, which starts the real one). The same rules with the real CLI, the
// real runner and a call that is killed are in __tests__/waitModeFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A linked worktree of a main tree under `data`, on `branch`, as git's own files say it (no git process). */
function plantWorktree(data: string, branch: string) {
  const main = path.join(data, 'main', '.git');
  const gitDir = path.join(main, 'worktrees', 'wt');
  const tree = path.join(data, 'wt');
  for (const d of [path.join(main, 'objects'), path.join(main, 'refs', 'heads', 'queue'), gitDir, path.join(tree, 'src')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(main, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(main, 'refs', 'heads', ...branch.split('/')), `${'a'.repeat(40)}\n`);
  fs.writeFileSync(path.join(gitDir, 'HEAD'), `ref: refs/heads/${branch}\n`);
  fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${gitDir.replace(/\\/g, '/')}\n`);
  return tree;
}

/** A data folder with this recorded host and one run of `command`, held by `pid`. `call` waits for it. */
function plant(host: string | null, command = 'gates', pid = process.pid) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-runner-'));
  temporary.push(data);
  if (host) fs.writeFileSync(path.join(data, 'orchestrator.json'), JSON.stringify({ host }));
  const folder = W.runsFolder(data) as string;
  const id = `${command}-aaaa`;
  const file = (ext: string) => path.join(folder, `${id}.${ext}`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file('json'), JSON.stringify({ id, command, startedAt: new Date().toISOString(), what: `ravenseat ${command} A` }));
  fs.writeFileSync(file('out'), 'out\n');
  fs.writeFileSync(file('pid'), String(pid));
  const signals = new EventEmitter();
  const call = async () => {
    let printed = '';
    const stream = { write: (s: string | Buffer, cb?: () => void) => ((printed += String(s)), cb?.(), true) };
    const status = { running: false };
    const code = await W.main({
      command, args: ['--wait', id], childArgv: [], cwd: data, env: {}, dataFolder: data, cli: 'ravenseat', stdout: stream, stderr: stream, signals, status,
      // Both limits are under the run's own time: only the end of the run may end the wait.
      setup: { blockSec: 1, hardSec: 3600, stallSec: 1, cacheTtlSec: 3600 },
    });
    return { code, printed, running: status.running };
  };
  const end = (exit: number) => fs.writeFileSync(file('done.json'), JSON.stringify({ exit }));
  return { data, id, signals, call, end };
}

describe('SCAN-RUN-1: the time the machine is proven to have slept does not count against a run', () => {
  const HOUR = 3_600_000;
  const now = Date.now();
  /** A run started 3 h ago with a cap of 1 h, held by this process, and 2.5 h of proven sleep in stuck-sweep.json. */
  function longRun(sleptHours: number) {
    const p = plant(null);
    const folder = W.runsFolder(p.data) as string;
    const startedAt = new Date(now - 3 * HOUR).toISOString();
    fs.writeFileSync(path.join(folder, `${p.id}.json`), JSON.stringify({ id: p.id, command: 'gates', startedAt, hardSec: 3600 }));
    const start = now - 2.75 * HOUR;
    if (sleptHours) fs.writeFileSync(path.join(p.data, 'stuck-sweep.json'), JSON.stringify({ sleep_gaps: [{ start, end: start + sleptHours * HOUR }], sleep_seen_at: new Date(now).toISOString() }));
    return { ...p, folder };
  }
  const state = (p: { folder: string; id: string }, more = {}) => W.runState(p.folder, p.id, { now, alive: () => true, ...more });

  it('a live run past its cap by the wall clock is running, and its cap moves for the other readers too', () => {
    const s = state(longRun(2.5));
    expect(s).toMatchObject({ running: true });
    expect(s.meta.hardSec).toBeCloseTo(3.5 * 3600, 0);
  });

  it('without proven sleep, with too little of it, or with an unreadable record it is lost as before', () => {
    expect(state(longRun(0))).toMatchObject({ lost: true });
    expect(state(longRun(1))).toMatchObject({ lost: true });
    const p = longRun(2.5);
    fs.writeFileSync(path.join(p.data, 'stuck-sweep.json'), '{ half');
    expect(state(p)).toMatchObject({ lost: true });
  });

  it('a sleep nobody has noted yet is looked up before a live run is called lost, never for a dead one', () => {
    const slept = (_f: string, _from: number, _to: number, { look = true } = {}) => (look ? 2.5 * HOUR : 0);
    expect(state(longRun(0), { slept })).toMatchObject({ running: true });
    expect(state(longRun(0), { slept, alive: () => false })).toMatchObject({ lost: true });
  });

  it('the cap itself moves by the slept time', () => {
    const o = { startMs: 0, hardSec: 3600, creditSec: 0, now: 3 * HOUR };
    expect(W.capLeftMs(o)).toBe(-2 * HOUR);
    expect(W.capLeftMs({ ...o, sleptMs: 2.5 * HOUR })).toBe(HOUR / 2);
  });

  // Fix round 1: the real runner, since its own timer is what ends a run. The command ends by itself after 4 s.
  it('the runner lets a run past its cap go on for proven sleep, and right after a wake; without either it ends it', async () => {
    const run = async ({ gap = false, woke = false }) => {
      const data = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-runner-'));
      temporary.push(data);
      const folder = W.runsFolder(data) as string;
      fs.mkdirSync(folder, { recursive: true });
      // The gap covers the whole run, so no time of it counts.
      const start = Date.now() - HOUR;
      if (gap) fs.writeFileSync(path.join(data, 'stuck-sweep.json'), JSON.stringify({ sleep_gaps: [{ start, end: start + 2 * HOUR }], sleep_seen_at: new Date().toISOString() }));
      // The clock of a machine that slept an hour from 0.5 s into the run, with nothing in its log yet.
      const clock = path.join(data, 'clock.cjs');
      fs.writeFileSync(clock, `const now = Date.now, t0 = now(); Date.now = () => now() + (now() - t0 > 500 ? ${HOUR} : 0);\n`);
      const job = path.join(data, 'job.cjs');
      fs.writeFileSync(job, 'setTimeout(() => process.exit(0), 4000);\n');
      const done = path.join(folder, 'r.done.json');
      const runner = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib/waitRunner.js');
      const child = spawn(process.execPath, [...(woke ? ['-r', clock] : []), runner, done, path.join(folder, 'r.pid'), '1', '-', 'r', '--', job], { cwd: data, env: cleanEnv({ QUEUE_FOLDER: data }), stdio: 'ignore', windowsHide: true });
      await new Promise((resolve) => child.on('close', resolve));
      return JSON.parse(fs.readFileSync(done, 'utf8'));
    };
    const [slept, woke, awake] = await Promise.all([run({ gap: true }), run({ woke: true }), run({})]);
    expect(slept).toEqual({ exit: 0, endedAt: expect.any(String) });
    expect(woke).toEqual({ exit: 0, endedAt: expect.any(String) });
    expect(awake).toMatchObject({ exit: 1, timedOut: true });
  }, 60_000);

  it('a wait does not call the run silent for time it slept', async () => {
    const wait = async (sleptMs: number) => {
      const p = plant(null);
      const quiet = { write: (_s: string | Buffer, cb?: () => void) => (cb?.(), true) };
      setTimeout(() => p.end(0), 2500);
      return W.waitFor({ folder: W.runsFolder(p.data), id: p.id, blockSec: 1, untilDone: true, stallSec: 1, stdout: quiet, stderr: quiet, slept: () => sleptMs });
    };
    expect(await wait(HOUR)).toMatchObject({ done: true, exit: 0 });
    expect(await wait(0)).toMatchObject({ done: false, stalled: true });
  }, 20_000);
});

describe('AGY-WAIT-FOREGROUND-1: a host that ends a run with its command', () => {
  it('acceptance 1: receive, merge and gates return when the run is over, with its exit code and no RUNNING or STALLED line', async () => {
    const all = await Promise.all(
      ['receive', 'merge', 'gates'].map((command) => {
        const p = plant('antigravity', command);
        setTimeout(() => p.end(4), 2500);
        return p.call();
      }),
    );
    for (const r of all) expect(r).toEqual({ code: 4, printed: 'out\n', running: false });
  }, 20_000);

  it('acceptance 3: with Claude Code, Codex or no recorded host the call ends at the block budget with the RUNNING line', async () => {
    const all = await Promise.all([null, 'claude', 'codex'].map((host) => plant(host).call()));
    for (const r of all) {
      expect(r).toMatchObject({ code: W.RUNNING_EXIT, running: true });
      expect(r.printed).toMatch(/^RUNNING: ravenseat gates A \(run gates-aaaa\).* Next: ravenseat gates --wait gates-aaaa \(Bash timeout 21000\)$/m);
    }
  }, 20_000);

  // Fix round 1. The RUNNING line such a builder gets from the real CLI is in __tests__/waitModeFlow.test.ts.
  it('only a builder of another client does not wait to the end: known by its task id, or by the branch of its worktree', () => {
    const { data } = plant('antigravity');
    const task = (client: string, more = {}) => ({ id: `T-${client}`, status: 'running', branch: `queue/T-${client}`, attempts: [{ id: 1, client }], ...more });
    // T-moved names antigravity, but its last attempt runs in Claude Code; T-named has no attempt yet.
    const tasks = [task('claude'), task('codex'), task('antigravity'), task('moved', { client: 'antigravity', attempts: [{ id: 1, client: 'antigravity' }, { id: 2, client: 'claude' }] }), task('named', { client: 'codex', attempts: [] })];
    const waits = (o: { id?: string; cwd?: string; folder?: string }, queue: unknown = { tasks }) =>
      W.waitsToEnd({ dataFolder: o.folder ?? data, cwd: o.cwd ?? data, env: o.id ? { RAVENSEAT_TASK_ID: o.id } : {} }, { queueOf: () => queue });
    for (const id of ['T-claude', 'T-codex', 'T-moved', 'T-named']) expect(waits({ id }), id).toBe(false);
    const tree = plantWorktree(data, 'queue/T-claude');
    for (const cwd of [tree, path.join(tree, 'src')]) expect(waits({ cwd }), cwd).toBe(false);

    // The orchestrator (no task, also in the main tree), a builder of the host client, and what cannot be told.
    expect(waits({})).toBe(true);
    expect(waits({ cwd: path.join(data, 'main') }, { tasks: [task('claude', { branch: 'main' })] })).toBe(true);
    for (const id of ['T-antigravity', 'T-gone']) expect(waits({ id }), id).toBe(true);
    expect(waits({ id: 'T-claude' }, null)).toBe(true);
    // A host that leaves its runs alone: never.
    expect(waits({ folder: plant('claude').data })).toBe(false);
  });

  it('the host fact is read from the recorded host; an unknown one counts as no', () => {
    expect([null, 'claude', 'codex', 'antigravity', 'nosuchclient'].map((h) => W.endsWithCommand(plant(h).data))).toEqual([false, false, false, true, false]);
  });

  it('cut off while it waits: exit 75 with a CUT OFF line that is not green, and its command joins the run', async () => {
    const p = plant('antigravity');
    setTimeout(() => p.signals.emit('SIGTERM'), 300);
    const cut = await p.call();
    // running false: the shell gets 75, never the 0 that a RUNNING line gives.
    expect(cut).toMatchObject({ code: 75, running: false });
    expect(cut.printed).toContain('CUT OFF: ravenseat gates A (run gates-aaaa) has no result yet. Not green. Next: ravenseat gates --wait gates-aaaa (');
    expect(cut.printed).not.toMatch(/RUNNING/);
    p.end(4);
    expect(await p.call()).toMatchObject({ code: 4, running: false });
  }, 20_000);

  it('a run that ended with its command is red, and says to run the command again', async () => {
    const r = await plant('antigravity', 'gates', 999_999_999).call();
    expect(r.code).toBe(1);
    expect(r.printed).toMatch(/RED: the run gates-aaaa ended without a result[^\n]*Run the command again/);
  }, 20_000);
});
