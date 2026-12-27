/* e2e-ok: the wait mode with its real runner: each case starts lib/waitRunner.js and a command that outlives the wait block */
// =============================================================
// waitRunner.test.ts: receive, merge and gates on a host that ends a run with its command (AGY-WAIT-FOREGROUND-1).
//
// Antigravity ends all a command started when the command ends, so a RUNNING line there names a run that is already dead.
// With it as the recorded host each call waits until the run is over and gives its exit code, whatever the block budget
// and the stall limit; a call that is cut off says so and how to go on. The other hosts keep the RUNNING line: here in one
// case, and in waitMode.test.ts and waitModeFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
/* eslint-enable @typescript-eslint/no-require-imports */
const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A data folder with this recorded host, and a command that says start, is silent for `ms`, says end and exits with 4. */
function setup(host: string | null, ms = 2500) {
  const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wait-runner-')));
  temporary.push(data);
  if (host) fs.writeFileSync(path.join(data, 'orchestrator.json'), JSON.stringify({ host }));
  const script = path.join(data, 'slow.cjs');
  fs.writeFileSync(script, `console.log('start');\nsetTimeout(() => { console.log('end'); process.exit(4); }, ${ms});\n`);
  const signals = new EventEmitter();
  const call = async (command: string, args: string[] = []) => {
    let printed = '';
    const stream = { write: (s: string | Buffer, cb?: () => void) => ((printed += String(s)), cb?.(), true) };
    const status = { running: false };
    const code = await W.main({
      command, args, childArgv: [script], cwd: data, dataFolder: data, cli: 'ravenseat', stdout: stream, stderr: stream, signals, status,
      // Both limits are under the run's own time: only the end of the run may end the wait.
      setup: { blockSec: 1, hardSec: 600, stallSec: 1, cacheTtlSec: 3600 },
    });
    return { code, printed, running: status.running };
  };
  return { data, folder: W.runsFolder(data) as string, signals, call };
}

const until = async (ok: () => boolean) => {
  const end = Date.now() + 20_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error('waited 20 s');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('AGY-WAIT-FOREGROUND-1: a host that ends a run with its command', () => {
  it('acceptance 1: receive, merge and gates return when the run is over, with its exit code and no RUNNING or STALLED line', async () => {
    const all = await Promise.all(['receive', 'merge', 'gates'].map((command) => setup('antigravity').call(command, command === 'gates' ? ['--quick'] : ['A'])));
    for (const r of all) expect(r).toEqual({ code: 4, printed: expect.stringMatching(/^start\r?\nend\r?\n$/), running: false });
  }, 60_000);

  it('acceptance 3: with Claude Code, Codex or no recorded host the same call ends at the block budget with the RUNNING line', async () => {
    for (const host of [null, 'claude', 'codex']) {
      const p = setup(host);
      const r = await p.call('gates', ['--quick']);
      expect(r).toMatchObject({ code: W.RUNNING_EXIT, running: true });
      expect(r.printed).toMatch(/^RUNNING: ravenseat gates --quick \(run (gates-\w+)\).* Next: ravenseat gates --wait \1 \(Bash timeout 21000\)$/m);
      const id = /\(run (gates-\w+)\)/.exec(r.printed)![1];
      await until(() => W.runState(p.folder, id).done === true);
    }
  }, 60_000);

  it('the host fact is read from the recorded host; an unknown one counts as no', () => {
    expect([null, 'claude', 'codex', 'antigravity', 'nosuchclient'].map((h) => W.endsWithCommand(setup(h).data))).toEqual([false, false, false, true, false]);
  });

  it('cut off while it waits: exit 75 and a CUT OFF line, never the 0 of RUNNING, and the same command joins the run', async () => {
    const p = setup('antigravity', 6000);
    const first = p.call('gates', ['--quick']);
    await until(() => W.liveRuns(p.folder).length === 1 && p.signals.listenerCount('SIGTERM') === 1);
    p.signals.emit('SIGTERM');
    const cut = await first;
    expect(cut).toMatchObject({ code: 75, running: false });
    const id = /^CUT OFF: ravenseat gates --quick \(run (gates-\w+)\) has no result yet\. Not green\. Next: ravenseat gates --wait \1 /m.exec(cut.printed)?.[1];
    expect(id, cut.printed).toBeTruthy();
    expect(cut.printed).not.toMatch(/RUNNING/);
    const again = await p.call('gates', ['--quick']);
    expect(again.printed).toContain(`ALREADY RUNNING: the same ravenseat gates --quick is already running on this commit (run ${id}`);
    expect(again.code).toBe(4);
    expect(W.runIds(p.folder)).toEqual([id]);
  }, 60_000);

  it('the run ended with its command: --wait says so in red, and the same command starts it anew', async () => {
    const p = setup('antigravity', 3000);
    const first = p.call('gates', ['--quick']);
    await until(() => W.liveRuns(p.folder).length === 1 && fs.existsSync(path.join(p.folder, `${W.runIds(p.folder)[0]}.pid`)));
    const id = W.runIds(p.folder)[0];
    // What the host does to the run when the command ends.
    W.killRunTree(Number(fs.readFileSync(path.join(p.folder, `${id}.pid`), 'utf8')));
    expect((await first).code).toBe(1);
    const joined = await p.call('gates', ['--wait', id]);
    expect(joined.code).toBe(1);
    expect(joined.printed).toContain(`RED: the run ${id} ended without a result`);
    const anew = await p.call('gates', ['--quick']);
    expect(anew).toMatchObject({ code: 4, printed: expect.not.stringMatching(/ALREADY RUNNING/) });
    expect(W.runIds(p.folder)).toHaveLength(2);
  }, 60_000);

  it('through the real CLI: a red gate longer than the block budget gives its own exit code and end line', () => {
    const { data } = setup(null);
    const repo = path.join(data, 'repo');
    copyRepo(repo);
    const gate = path.join(data, 'gate.cjs');
    fs.writeFileSync(gate, 'setTimeout(() => process.exit(3), 2500);\n');
    const command = `node "${gate.replace(/\\/g, '/')}"`;
    const config = path.join(data, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [command], full: [command] } }));
    fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify({ tasks: [] }));
    const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: config, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_WAIT_BLOCK_SEC: '1', RAVENSEAT_HOST: 'antigravity' };
    delete env.QUEUE_WAIT;
    const r = spawnSync(process.execPath, [RAVENSEAT, 'gates', '--quick'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(1);
    expect(r.stdout).toMatch(/RED: 1 of 1 gate\(s\) --quick failed/);
    expect(r.stdout).not.toMatch(/RUNNING/);
  }, 60_000);
});
