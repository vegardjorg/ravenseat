// =============================================================
// treeRunPipeHeld.test.ts: lib/treeRun.js runBounded returns when its run has ended, also while a process that left the
// run's tree still holds the run's stdout and stderr open.
//
// Locks: (1) the command ended, the leftover lives: the call returns within the grace with the exit code and the output;
// (2) the same at the time limit: timedOut is true; (3) the leftover is not in the tree and is never ended by the run;
// (4) the result of a green run, a red run, a run over the limit and one that cannot start; (5) large output is whole,
// and output over maxBuffer is still an error; (6) output that cannot be passed on is a failed run with that reason.
// Real processes: the bug is in what the operating system does with inherited handles, so a fake spawn cannot show it.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

type Holder = { pid: number; started: number };
type Run = { status: number | null; stdout: string; stderr: string; timedOut: boolean; error?: Error & { code?: string } };
type Spawn = (file: string, args: string[], options: object) => unknown;
/* eslint-disable @typescript-eslint/no-require-imports */
const PI = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js') as { holderAlive: (h: Holder) => boolean };
const TR = require('../../../../plugin/scripts/orchestrator/lib/treeRun.js') as {
  GRACE_MS: number;
  runBounded: (command: string, o: { cwd: string; timeoutMs: number; maxBuffer?: number; spawn?: Spawn }) => Run;
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** How long a leftover lives by itself: far over every bound below, and a red run still ends. */
const HOLD_MS = 45_000;
/** Room for process starts and taskkill on a busy machine. */
const SLACK_MS = 15_000;

const folders: string[] = [];
const holders: string[] = [];
const readHolder = (pidFile: string) => JSON.parse(fs.readFileSync(pidFile, 'utf8')) as Holder;
afterAll(() => {
  for (const f of holders) {
    try {
      const h = readHolder(f);
      if (PI.holderAlive(h)) process.kill(h.pid, 'SIGKILL');
    } catch {
      // error-ignored: it never started, or it ended by itself
    }
  }
  for (const f of folders) fs.rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tmp = () => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pipe-held-'));
  folders.push(f);
  return f;
};
const script = (dir: string, name: string, text: string) => {
  fs.writeFileSync(path.join(dir, name), text);
  return `node ${name}`;
};

/**
 * A folder with leave.cjs: it starts a detached process that inherits stdout and stderr, waits until that one runs, and
 * ends. The process then has a dead parent and its own group, so no tree or group kill reaches it.
 */
const withLeftover = () => {
  const dir = tmp();
  const pidFile = path.join(dir, 'holder.json');
  holders.push(pidFile);
  script(
    dir,
    'hold.cjs',
    `const fs = require('node:fs');
fs.writeFileSync('holder.tmp', JSON.stringify({ pid: process.pid, started: Date.now() - Math.round(process.uptime() * 1000) }));
fs.renameSync('holder.tmp', 'holder.json');
process.chdir(require('node:path').parse(process.cwd()).root); // it holds the output only, not the folder
setTimeout(() => process.exit(0), ${HOLD_MS});
`,
  );
  const leave = script(
    dir,
    'leave.cjs',
    `const fs = require('node:fs');
require('node:child_process')
  .spawn(process.execPath, ['hold.cjs'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
  .unref();
const t = setInterval(() => {
  if (!fs.existsSync('holder.json')) return;
  clearInterval(t);
  console.log('out before the end');
  console.error('err before the end');
  process.exitCode = Number(process.argv[2] || 0);
}, 20);
`,
  );
  return { dir, pidFile, leave };
};

const timed = (run: () => Run) => {
  const from = Date.now();
  const r = run();
  return { r, ms: Date.now() - from };
};

describe('runBounded: a leftover process outside the tree holds stdout and stderr', () => {
  for (const exit of [0, 3])
    it(`the command ended with exit ${exit}: the call returns with that exit code and the output so far`, () => {
      const { dir, pidFile, leave } = withLeftover();
      const { r, ms } = timed(() => TR.runBounded(`${leave} ${exit}`, { cwd: dir, timeoutMs: 20_000 }));
      expect(ms, 'the call waited for the leftover process').toBeLessThan(TR.GRACE_MS + SLACK_MS);
      expect(PI.holderAlive(readHolder(pidFile)), 'the leftover still runs: the run never ends what is not in its tree').toBe(true);
      expect(r).toMatchObject({ status: exit, timedOut: false });
      expect(r.error).toBeUndefined();
      expect(r.stdout.trim()).toBe('out before the end');
      expect(r.stderr.trim()).toBe('err before the end');
    }, 90_000);

  it('the time limit is reached: timedOut is true and the call returns', () => {
    const { dir, pidFile } = withLeftover();
    const hang = script(
      dir,
      'hang.cjs',
      `require('node:child_process').spawnSync(process.execPath, ['leave.cjs'], { stdio: 'inherit', windowsHide: true });
setTimeout(() => {}, ${HOLD_MS});
`,
    );
    const timeoutMs = 6000;
    const { r, ms } = timed(() => TR.runBounded(hang, { cwd: dir, timeoutMs }));
    expect(PI.holderAlive(readHolder(pidFile)), 'the leftover still runs').toBe(true);
    expect(ms, 'the call waited for the leftover process').toBeLessThan(timeoutMs + TR.GRACE_MS + SLACK_MS);
    expect(r.timedOut).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.status).not.toBe(0);
    expect(r.stdout.trim()).toBe('out before the end');
  }, 90_000);
});

describe('runBounded: the result of a run without a leftover', () => {
  it('a green run and a red run: exit code, stdout and stderr apart, no error', () => {
    const dir = tmp();
    const say = script(dir, 'say.cjs', "console.log('to out');console.error('to err');process.exitCode = Number(process.argv[2]);\n");
    for (const exit of [0, 3]) {
      const { r, ms } = timed(() => TR.runBounded(`${say} ${exit}`, { cwd: dir, timeoutMs: 30_000 }));
      expect(r).toMatchObject({ status: exit, stdout: 'to out\n', stderr: 'to err\n', timedOut: false });
      expect(r.error).toBeUndefined();
      expect(ms, 'a normal run does not wait out the grace').toBeLessThan(TR.GRACE_MS);
    }
  }, 60_000);

  it('a run over the limit: timedOut, red, with the output so far', () => {
    const dir = tmp();
    const hang = script(dir, 'hang.cjs', `console.log('started');setTimeout(() => {}, ${HOLD_MS});\n`);
    const r = TR.runBounded(hang, { cwd: dir, timeoutMs: 3000 });
    expect(r).toMatchObject({ status: 1, stdout: 'started\n', timedOut: true });
    expect(r.error).toBeUndefined();
  }, 60_000);

  it('a command that cannot start: a missing folder is an error, an unknown command is red with the reason', () => {
    const dir = tmp();
    const gone = TR.runBounded('node -v', { cwd: path.join(dir, 'gone'), timeoutMs: 30_000 });
    expect(gone).toMatchObject({ status: null, timedOut: false });
    expect(gone.error?.code).toBe('ENOENT');
    const unknown = TR.runBounded('no-such-command-here', { cwd: dir, timeoutMs: 30_000 });
    expect(unknown).toMatchObject({ timedOut: false, stdout: '' });
    expect(unknown.error).toBeUndefined();
    expect(unknown.status).toBeGreaterThan(0);
    expect(unknown.stderr).toContain('no-such-command-here');
  }, 60_000);
});

describe('runBounded: the output', () => {
  const LINES = 200_000;
  const big = (mark: string) => `${mark} æøå 0123456789 0123456789\n`.repeat(LINES);

  it('large output on both streams is whole', () => {
    const dir = tmp();
    const flood = script(
      dir,
      'flood.cjs',
      `const big = (mark) => (mark + ' æøå 0123456789 0123456789\\n').repeat(${LINES});
process.stdout.write(big('out'));
process.stderr.write(big('err'));
`,
    );
    const r = TR.runBounded(flood, { cwd: dir, timeoutMs: 60_000 });
    expect(r).toMatchObject({ status: 0, timedOut: false });
    // compared as booleans: a failing text diff of 7 MB would hide the reason
    expect([r.stdout.length, r.stderr.length]).toEqual([big('out').length, big('err').length]);
    expect(r.stdout === big('out')).toBe(true);
    expect(r.stderr === big('err')).toBe(true);
  }, 90_000);

  it('output over maxBuffer is still an error', () => {
    const dir = tmp();
    const flood = script(dir, 'flood.cjs', "process.stdout.write('x'.repeat(1 << 20));\n");
    const r = TR.runBounded(flood, { cwd: dir, timeoutMs: 30_000, maxBuffer: 1000 });
    expect(r.error?.code).toBe('ENOBUFS');
    expect(r.timedOut).toBe(false);
  }, 60_000);

  it('output that cannot be passed on: a failed run with that reason, never green', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'readonly.txt'), '');
    const fd = fs.openSync(path.join(dir, 'readonly.txt'), 'r');
    try {
      const say = script(dir, 'say.cjs', "console.log('lost');\n");
      const r = TR.runBounded(say, {
        cwd: dir,
        timeoutMs: 30_000,
        // stdout is a file opened for reading only, so every write to it fails
        spawn: (file, args, options) => spawnSync(file, args, { ...options, stdio: ['ignore', fd, 'pipe', 'pipe'] }),
      });
      expect(r.status).not.toBe(0);
      expect(r.timedOut).toBe(false);
      expect(r.error?.message).toMatch(/output of the run could not be passed on/);
    } finally {
      fs.closeSync(fd);
    }
  }, 60_000);
});
