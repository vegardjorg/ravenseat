// =============================================================
// waitRunner.test.ts: receive, merge and gates on a host that ends a run with its command (AGY-WAIT-FOREGROUND-1).
//
// Antigravity ends all a command started when the command ends, so a RUNNING line there names a run that is already dead.
// With it as the recorded host each call waits until the run is over and gives its exit code, whatever the block budget
// and the stall limit; a call that is cut off says so and how to go on. The other hosts keep the RUNNING line.
//
// The run files are planted (this process is the live runner), so no process starts. The same rules with the real CLI, the
// real runner and a call that is killed are in __tests__/waitModeFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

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
      command, args: ['--wait', id], childArgv: [], cwd: data, dataFolder: data, cli: 'ravenseat', stdout: stream, stderr: stream, signals, status,
      // Both limits are under the run's own time: only the end of the run may end the wait.
      setup: { blockSec: 1, hardSec: 3600, stallSec: 1, cacheTtlSec: 3600 },
    });
    return { code, printed, running: status.running };
  };
  const end = (exit: number) => fs.writeFileSync(file('done.json'), JSON.stringify({ exit }));
  return { data, id, signals, call, end };
}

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
