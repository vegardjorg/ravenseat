/* e2e-ok: the pulse needs a project and a data folder of its own at load, so it runs as the real command and in one driver process */
// =============================================================
// autoReceiveStart.test.ts: nothing detached is started on a host that ends a run with its command (AGY-WAIT-FOREGROUND-1):
// not the automatic receive (lib/autoReceiveStart.js, cli/pulse/act.mjs autoReceiveStep), nor the pulse's own background
// steps (the stuck sweep's starts, the auto batch and merge of one). Each names the command to run instead. The rules of
// the automatic receive itself are in hookTimeAutoReceive.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanGitEnv, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';

/* eslint-disable @typescript-eslint/no-require-imports */
const AR = require('../../../../plugin/scripts/orchestrator/lib/autoReceiveStart.js');
/* eslint-enable @typescript-eslint/no-require-imports */
const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const WHY = 'this host ends a run when the command that started it ends';

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A project with autonomy safe, whose track A has delivered DONE on its branch tip. `run` starts node with this host. */
function delivered() {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'auto-receive-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  copyRepoWithWorktree(repo, path.join(folder, 'wt-A'), {
    branch: 'main', files: { 'a.txt': 'a\n' }, message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  const tip = spawnSync('git', ['-C', repo, 'rev-parse', 'refs/heads/queue/A'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true }).stdout.trim();
  expect(tip).toMatch(/^[0-9a-f]{40}$/);
  fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), `RESULT status=DONE branch=queue/A head=${tip.slice(0, 12)} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`);
  const task = { id: 'A', title: 'Task A', class: 'K', status: 'running', mission: 'A.', owned_files: ['lib/A.ts'], depends_on: [], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', scratchpad: scratch };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ created: task.started, limits: {}, resolved: [], tasks: [task] }));
  const config = path.join(folder, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', autonomy: { transitions: 'safe' } }));
  const run = (host: string, args: string[], more: Record<string, string> = {}) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'), RAVENSEAT_HOST: host, ...more,
    };
    delete env.QUEUE_SCRATCHPAD;
    const r = spawnSync(process.execPath, args, { cwd: folder, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { folder, run };
}

/** Runs the pulse's background steps with child_process.spawn replaced by a list, and prints what each gave. */
const DRIVER = `
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const started = [];
cp.spawn = (_file, args) => (started.push(args.join(' ')), { pid: 1, on() { return this; }, unref() {} });
syncBuiltinESMExports();
const A = await import(process.env.ACT_URL);
const said = (fn) => { try { fn(); return 'started'; } catch (e) { return e.message; } };
const auto = (ids, extra) => A.startAutoRun(ids, { key: ids.join(), head: 'started', now: Date.now(), none: { started: false, active: false, lines: [], quiet: [] }, extra });
const run = said(() => A.sweepDeps().startRun('receive', ['A']));
const other = said(() => A.sweepDeps().spawn(['push-check', '--watch-ci', 'x']));
const batch = auto(['A', 'B'], {});
const one = auto(['A'], { one: true });
console.log(JSON.stringify({ run, other, batch, one, started: started.length, memory: fs.existsSync(process.env.QUEUE_FOLDER + '/auto-batch.json') }));
`;

describe('AGY-WAIT-FOREGROUND-1: the end of a builder', () => {
  const deps = (runsEnd: boolean, started: unknown[]) => ({
    mode: () => 'safe',
    runsEnd: () => runsEnd,
    queue: () => ({ tasks: [{ id: 'T1', status: 'running' }] }),
    report: () => ({ text: 'RESULT status=DONE gates=OK', folder: path.join('/s', 'T1') }),
    lockHeld: () => false,
    receiving: () => [],
    held: () => false,
    start: (x: unknown) => started.push(x),
  });

  it('starts no receive on such a host, and one on every other', () => {
    const started: unknown[] = [];
    const record = { done: true, task_id: 'T1' };
    expect(AR.autoReceiveFromRun(record, { deps: deps(true, started) })).toEqual({ start: false, started: false, reason: `${WHY}, so the orchestrator runs receive` });
    expect(started).toEqual([]);
    expect(AR.autoReceiveFromRun(record, { deps: deps(false, started) }).started).toBe(true);
    expect(started).toHaveLength(1);
  });
});

describe('AGY-WAIT-FOREGROUND-1: the pulse', () => {
  it('acceptance 2: with Antigravity as host pulse-check starts no receive and prints the one command to run, on every pulse', () => {
    const p = delivered();
    const pulse = () => p.run('antigravity', [path.join(SCRIPTS, 'ravenseat.mjs'), 'pulse-check', '--include-owner']);
    const first = pulse();
    expect(first.all).toContain(`AUTO SKIP`);
    expect(first.all).toContain(WHY);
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

  it('its other background steps start nothing there and name their command; with Claude Code as host each one starts', () => {
    const p = delivered();
    const driver = path.join(p.folder, 'driver.mjs');
    fs.writeFileSync(driver, DRIVER);
    const steps = (host: string) => {
      const r = p.run(host, [driver], { ACT_URL: pathToFileURL(path.join(SCRIPTS, 'cli', 'pulse', 'act.mjs')).href });
      expect(r.code, r.all).toBe(0);
      return JSON.parse(r.out.trim().split('\n').pop()!);
    };
    const refused = `${WHY}, so nothing was started`;
    expect(steps('antigravity')).toMatchObject({
      run: refused, other: refused, started: 0, memory: false,
      batch: { started: false, active: true, items: [expect.stringMatching(/^AUTO BATCH A B: ready, but .* Next: \S.* merge --batch A B$/)] },
      one: { started: false, active: true, items: [expect.stringMatching(/^AUTO MERGE A: ready, but .* Next: \S.* merge A --without-fill$/)] },
    });
    expect(steps('claude')).toMatchObject({ run: 'started', other: 'started', started: 4, memory: true, batch: { started: true }, one: { started: true } });
  }, 120_000);
});
