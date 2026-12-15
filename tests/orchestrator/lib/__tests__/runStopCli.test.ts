// =============================================================
// runStopCli.test.ts: `ravenseat run stop <run-id>` end to end (RUN-STOP-1, cli/runStop.mjs on lib/waitMode.js stopRun).
//
// Locks (acceptance 1): a live wait-mode run started by the real runner (lib/waitRunner.js, its guard, a command that
// starts a grandchild) is stopped with its whole tree: the runner and the grandchild are gone, the done file says exit
// "stopped" with the reason, the key is free and a --wait on it returns at once. A stopped run asked again, and an
// unknown id, give their one line and exit code. The unit cases (a reused pid, the stale run of a moved tip) are in
// waitMode.test.ts; the receive on a moved tip in __tests__/receiveChecks.test.ts.
// Runs cli/runStop.mjs as its own process against a temporary data folder (QUEUE_FOLDER), never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const W = require(path.join(PLUGIN, 'scripts', 'orchestrator', 'lib', 'waitMode.js'));
const PI = require(path.join(PLUGIN, 'scripts', 'orchestrator', 'lib', 'pidIdentity.js'));
const STOP = path.join(PLUGIN, 'scripts', 'orchestrator', 'cli', 'runStop.mjs');

const made: string[] = [];
const pids: number[] = [];
afterAll(() => {
  // Only the pids this file started, never by name.
  for (const p of pids) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  for (const f of made) fs.rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(100);
  }
}

describe('ravenseat run stop <run-id>', () => {
  it('acceptance 1: stops a live run with its whole process tree, marks it stopped and frees the key', async () => {
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-cli-')));
    made.push(data);
    const folder = W.runsFolder(data);
    const grandPidFile = path.join(data, 'grandchild.pid');
    const script = path.join(data, 'tree.js');
    // The command the run runs: starts a grandchild that sleeps, writes its pid, and sleeps itself.
    fs.writeFileSync(
      script,
      [
        "const { spawn } = require('node:child_process');",
        "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        `require('node:fs').writeFileSync(${JSON.stringify(grandPidFile)}, String(c.pid));`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const env = cleanEnv({ QUEUE_FOLDER: data });
    const run = W.startOrAttach({ folder, command: 'gates', args: ['--stop-test'], key: 'stoptest', what: 'ravenseat gates --stop-test', childArgv: [script], cwd: data, hardSec: 600, env });
    const pidFile = path.join(folder, `${run.id}.pid`);
    await until('the runner pid and the grandchild', () => fs.existsSync(pidFile) && fs.existsSync(grandPidFile));
    const runner = Number(fs.readFileSync(pidFile, 'utf8'));
    const grand = Number(fs.readFileSync(grandPidFile, 'utf8'));
    pids.push(runner, grand);
    expect(W.runState(folder, run.id).running).toBe(true);
    expect(PI.pidAlive(grand)).toBe(true);

    const r = runNode(STOP, ['stop', run.id, '--reason', 'botched run'], { env, cwd: data });
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`^STOPPED run ${run.id} \\(ravenseat gates --stop-test\\): its process tree \\(runner pid ${runner}\\) was ended`));
    await until('the tree to be gone', () => !PI.pidAlive(runner) && !PI.pidAlive(grand), 15_000);
    expect(JSON.parse(fs.readFileSync(path.join(folder, `${run.id}.done.json`), 'utf8'))).toMatchObject({ exit: 'stopped', reason: 'botched run' });
    expect(W.runState(folder, run.id)).toMatchObject({ done: true, stopped: true });
    // The key is free: the same key starts a new run instead of attaching to the stopped one.
    expect(W.liveRuns(folder).map((x: { id: string }) => x.id)).not.toContain(run.id);
    const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
    const w = await W.waitFor({ folder, id: run.id, blockSec: 60, stdout: sink, stderr: sink });
    expect(w).toMatchObject({ done: true, exit: 1, stopped: true });

    // Asked again: one line, exit 0. An unknown id: exit 1 with the live runs (none here).
    const again = runNode(STOP, ['stop', run.id], { env, cwd: data });
    expect(again.code, again.out).toBe(0);
    expect(again.stdout.trim()).toBe(`Run ${run.id} has already been stopped; nothing to stop.`);
    const unknown = runNode(STOP, ['stop', 'gates-nosuchrun'], { env, cwd: data });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toMatch(/no run gates-nosuchrun in /);
    expect(unknown.stderr).toMatch(/No run is live\./);
    const usage = runNode(STOP, ['stop'], { env, cwd: data });
    expect(usage.code).toBe(2);
  }, 60_000);
});
