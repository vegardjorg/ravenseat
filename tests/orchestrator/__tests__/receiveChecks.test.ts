// =============================================================
// receiveChecks.test.ts: `ravenseat receive` takes a delivery whose track detached its worktree (FR-29).
//
// Locks: (1) a delivered branch that no worktree holds (the track detached, and its worktree was then removed) is
// received without hand steps: receive adds a worktree for the branch in the queue's worktree folder
// (.claude/worktrees/queue-<id>), runs prepare-track --continue there, says so in one line, and the quick gates and the
// done command run in it on the delivered tip; (2) a taken folder gets a free -<n> suffix; (3) a branch that does not
// exist still stops with the same message, and no worktree is added; (4) RUN-STOP-1: a receive on a moved tip stops the
// stale run, on the same tip it still refuses; `ravenseat run stop <run-id>` ends a real runner's tree.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT), as
// queueGateEvidence.test.ts. Never the main repo or the real queue. The gates are tiny `node -e` scripts.
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnv, runNode } from './helpers/runNode';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
// Green only where the track's file is checked out (the branch has it, the base does not).
const GATE = `node -e "process.exit(require('fs').existsSync('lib/A.ts')?0:1)"`;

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

function project(taskExtra: Record<string, unknown> = {}, configExtra: Record<string, unknown> = {}) {
  // .native: the long form of a Windows 8.3 tmpdir (CI: C:\Users\RUNNER~1\...), as git worktree list prints it.
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-receive-checks-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
    ...taskExtra,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, gates: { quick: [GATE] }, ...configExtra }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.RAVENSEAT_WAIT_RUN; // the receive is never a run of the calling gate's own wait mode (RUN-STOP-1 tests)
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks[0];
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(f, later, later);
  };
  const worktrees = () =>
    g(['worktree', 'list', '--porcelain'])
      .split(/\r?\n/)
      .filter((l) => l.startsWith('worktree '))
      .map((l) => path.resolve(l.slice('worktree '.length)));
  // The track's last steps: detach (git switch --detach, as the protocol says), then its worktree is removed.
  const detachAndRemove = () => {
    g(['switch', '-q', '--detach'], worktree);
    g(['worktree', 'remove', '--force', worktree]);
  };
  return { folder, repo, worktree, scratch, g, run, find, report, worktrees, detachAndRemove };
}

describe('receive: a delivered branch held by no worktree (FR-29)', () => {
  it('adds a worktree for the branch, runs prepare-track there, and receives without hand steps', () => {
    const p = project({ done_when: GATE });
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.error).not.toMatch(/no worktree has queue\/A checked out/);
    const made = path.resolve(p.repo, '.claude', 'worktrees', 'queue-A');
    expect(p.worktrees()).toContain(made);
    expect(p.g(['branch', '--show-current'], made)).toBe('queue/A');
    const told = r.out.split(/\r?\n/).filter((l) => /^No worktree held queue\/A/.test(l));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/prepare-track --continue there: READY A/);
    // git prints the folder with forward slashes on Windows, so the line is matched on its end.
    expect(r.out).toMatch(/GATES \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(r.out).toMatch(/DONE COMMAND \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(p.find().gate_check).toMatchObject({ ok: true });
    expect(p.find().done_check).toMatchObject({ ok: true });
    expect(p.find().status).toBe('review');
  });

  it('takes a free folder name when queue-<id> is already there', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    fs.mkdirSync(path.join(p.repo, '.claude', 'worktrees', 'queue-A'), { recursive: true });
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.worktrees()).toContain(path.resolve(p.repo, '.claude', 'worktrees', 'queue-A-2'));
  });

  it('a branch that does not exist still stops with the same message, and no worktree is added', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    p.g(['branch', '-D', 'queue/A']);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error.trim()).toBe('Branch queue/A does not exist.');
    expect(fs.existsSync(path.join(p.repo, '.claude', 'worktrees'))).toBe(false);
    expect(p.find().status).toBe('running');
  });
});

// FIXUSER-5 (FR-114): a quick gate the wide probe defers still runs its register checks (every command but the wide test
// pick), so a missing register entry is red at receive, not only at merge after the reviewers.
describe('receive: a deferred wide gate still runs the register checks (FR-114)', () => {
  const deferred = (registerOk: boolean) => {
    const p = project({}, { gates: { quick: ['node t.cjs', 'node reg.cjs'] }, receiveChecks: { wideProbe: 'node t.cjs --list' } });
    // The test pick: the probe calls it wide; the gate itself would fail, so a run of it would show.
    fs.writeFileSync(path.join(p.worktree, 't.cjs'), "if (process.argv.includes('--list')) console.log('FULL: every test file'); else process.exit(1);\n");
    fs.writeFileSync(
      path.join(p.worktree, 'reg.cjs'),
      registerOk ? "console.log('registers ok');\n" : "console.error('sink register: no entry for lib/A.ts'); process.exit(1);\n",
    );
    p.g(['add', 't.cjs', 'reg.cjs'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: gate scripts'], p.worktree);
    p.report(`${RES}\n\n# Report A\n`);
    return { p, r: p.run('receive', 'A') };
  };

  it('a red register check is a red gate, though the test pick is deferred', () => {
    const { p, r } = deferred(false);
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide/);
    expect(r.out).toMatch(/REGISTER CHECK RED: A's `node reg\.cjs` failed \(exit 1\)/);
    expect(r.code).not.toBe(0);
    expect(p.find().gate_check).toMatchObject({ ok: false, register_checks: { commands: ['node reg.cjs'], ok: false } });
  });

  it('green register checks: the deferral stands and says which checks ran', () => {
    const { p, r } = deferred(true);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/REGISTER CHECKS green for A at \w+: `node reg\.cjs`/);
    expect(p.find().gate_check).toMatchObject({ ok: null, state: 'deferred', register_checks: { commands: ['node reg.cjs'], ok: true } });
  });
});

// RUN-STOP-1 (acceptance 3): a receive whose task branch moved since a live receive of the same task claimed it stops
// that receive's wait-mode run (its process tree) with one STOPPED line and receives; on the same tip it still refuses
// with ALREADY RECEIVING and stops nothing. The old receive is a planted run whose runner is a sleeping process this
// test started (killed by its pid only).
describe('receive on a moved tip stops the stale run (RUN-STOP-1)', () => {
  // The holder this test started is ended at the end of its own test, and only while it still lives: a pid ended
  // earlier may already belong to another process (Windows hands pids out again quickly).
  const started: number[] = [];
  afterEach(() => {
    for (const pid of started.splice(0)) {
      if (!alive(pid)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };
  /** The old receive: a live run (runs/receive-old1.*) and its claim on `claimTip`, held by a sleeping process. */
  const plantOldReceive = (p: ReturnType<typeof project>, claimTip: string, runTips: string[] = [claimTip]) => {
    // The holder is a grandchild, not a child of this test process: a killed child stays a zombie (kill(pid, 0) still
    // succeeds) until this process reaps it, and it cannot while a synchronous run blocks the event loop. On Linux CI
    // that made the stopped holder look alive to the receive's claim check (ALREADY RECEIVING). A real stale receive
    // is never the new receive's child either.
    const launcher = spawnSync(
      process.execPath,
      ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); process.stdout.write(String(c.pid));"],
      { encoding: 'utf8', windowsHide: true, env: cleanEnv() },
    );
    const pid = Number(launcher.stdout);
    expect(pid, launcher.stderr).toBeGreaterThan(0);
    started.push(pid);
    const now = new Date().toISOString();
    const runs = path.join(p.folder, 'runs');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'receive-old1.json'), JSON.stringify({ id: 'receive-old1', command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: now, hardSec: 3600, tips: runTips }));
    fs.writeFileSync(path.join(runs, 'receive-old1.out'), '');
    fs.writeFileSync(path.join(runs, 'receive-old1.pid'), String(pid));
    const claims = path.join(p.folder, 'receive-claims');
    fs.mkdirSync(claims, { recursive: true });
    // The test project sets no projectName, so the config's default names the claim (as receiveDedup.test.ts).
    fs.writeFileSync(path.join(claims, 'theProject--A.json'), JSON.stringify({ pid, id: 'A', started: now, at: now, tip: claimTip }));
    return pid;
  };

  it('a moved tip: the old run is stopped with the STOPPED line, and this receive goes on', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const tip = p.g(['rev-parse', 'queue/A']);
    const oldTip = p.g(['rev-parse', 'develop']);
    const pid = plantOldReceive(p, oldTip);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain(`STOPPED stale run receive-old1 (gated ${oldTip.slice(0, 12)}, tip is now ${tip.slice(0, 12)})`);
    expect(r.error).not.toMatch(/ALREADY RECEIVING/);
    expect(alive(pid)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'runs', 'receive-old1.done.json'), 'utf8'))).toMatchObject({ exit: 'stopped' });
    expect(p.find().status).toBe('review');
  });

  it("a moved tip, but the live run gates another tip than the claim: not the holder's run, so nothing is stopped", () => {
    // KS-S26 (review security#2 L1): the run stopped must be the stale holder's own (its tips hold the claim's tip).
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const oldTip = p.g(['rev-parse', 'develop']);
    const pid = plantOldReceive(p, oldTip, ['f'.repeat(40)]);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/^ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).not.toMatch(/STOPPED/);
    expect(alive(pid)).toBe(true);
    expect(fs.existsSync(path.join(p.folder, 'runs', 'receive-old1.done.json'))).toBe(false);
  });

  it('the same tip: still ALREADY RECEIVING, and nothing is stopped', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const pid = plantOldReceive(p, p.g(['rev-parse', 'queue/A']));
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/^ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).not.toMatch(/STOPPED/);
    expect(alive(pid)).toBe(true);
    expect(fs.existsSync(path.join(p.folder, 'runs', 'receive-old1.done.json'))).toBe(false);
    expect(p.find().status).toBe('running');
  });
});

// RUN-STOP-1 (acceptance 1): `ravenseat run stop <run-id>` (cli/runStop.mjs, run as its own process against a temporary
// data folder) on a live wait-mode run started by the real runner (lib/waitRunner.js, its guard, a command that starts a
// grandchild): the runner and the grandchild are gone, the done file says exit "stopped" with the reason, the key is
// free and a --wait returns at once. Asked again, an unknown id and no id give their line and exit code. Here, not in a
// file of its own, so the E2E file count stays at its baseline; the unit cases are in lib/__tests__/waitMode.test.ts.
describe('ravenseat run stop <run-id> (RUN-STOP-1)', () => {
  const W = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'waitMode.js'));
  const PI = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'pidIdentity.js'));
  const STOP = path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'runStop.mjs');
  // A test that fails before its stop ends its run the same way (stopRun: by the run's own pid, identity checked, with
  // the tree), never by a bare pid that may have been handed to another process meanwhile.
  const runs: { folder: string; id: string }[] = [];
  afterEach(() => {
    for (const r of runs.splice(0)) W.stopRun({ folder: r.folder, id: r.id, reason: 'test cleanup' });
  });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (what: string, ok: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await pause(100);
    }
  };

  it('acceptance 1: stops a live run with its whole process tree, marks it stopped and frees the key', async () => {
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-cli-')));
    temporary.push(data);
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
    runs.push({ folder, id: run.id });
    const pidFile = path.join(folder, `${run.id}.pid`);
    await until('the runner pid and the grandchild', () => fs.existsSync(pidFile) && fs.existsSync(grandPidFile));
    const runner = Number(fs.readFileSync(pidFile, 'utf8'));
    const grand = Number(fs.readFileSync(grandPidFile, 'utf8'));
    expect(W.runState(folder, run.id).running).toBe(true);
    expect(PI.pidAlive(grand)).toBe(true);

    const r = runNode(STOP, ['stop', run.id, '--reason', 'botched run'], { env, cwd: data });
    expect(r.code, r.out).toBe(0);
    const said = (ext: string) => (fs.existsSync(path.join(folder, `${run.id}.${ext}`)) ? fs.readFileSync(path.join(folder, `${run.id}.${ext}`), 'utf8') : '');
    expect(r.stdout, `${said('err')}${said('out')}`).toMatch(new RegExp(`^STOPPED run ${run.id} \\(ravenseat gates --stop-test\\): its process tree \\(runner pid ${runner}\\) was ended`));
    await until('the tree to be gone', () => !PI.pidAlive(runner) && !PI.pidAlive(grand), 15_000);
    expect(JSON.parse(fs.readFileSync(path.join(folder, `${run.id}.done.json`), 'utf8'))).toMatchObject({ exit: 'stopped', reason: 'botched run' });
    expect(W.runState(folder, run.id)).toMatchObject({ done: true, stopped: true });
    // The key is free: the stopped run is no live run any more, so the same key starts a new run.
    expect(W.liveRuns(folder).map((x: { id: string }) => x.id)).not.toContain(run.id);
    const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
    const w = await W.waitFor({ folder, id: run.id, blockSec: 60, stdout: sink, stderr: sink });
    expect(w).toMatchObject({ done: true, exit: 1, stopped: true });

    // Asked again: one line, exit 0. An unknown id: exit 1 with the live runs (none here). No id: usage, exit 2.
    const again = runNode(STOP, ['stop', run.id], { env, cwd: data });
    expect(again.code, again.out).toBe(0);
    expect(again.stdout.trim()).toBe(`Run ${run.id} has already been stopped; nothing to stop.`);
    const unknown = runNode(STOP, ['stop', 'gates-nosuchrun'], { env, cwd: data });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toMatch(/no run gates-nosuchrun in /);
    expect(unknown.stderr).toMatch(/No run is live\./);
    expect(runNode(STOP, ['stop'], { env, cwd: data }).code).toBe(2);
  }, 60_000);

  it("KS-S26 (review security#3 L2): the real trackHere in a linked worktree refuses another track's run, whatever QUEUE_ROOT says", () => {
    const p = project();
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-track-')));
    temporary.push(data);
    const folder = W.runsFolder(data);
    fs.mkdirSync(folder, { recursive: true });
    // Another track's run, just started (no runner pid yet): nothing here is a process.
    fs.writeFileSync(
      path.join(folder, 'receive-other1.json'),
      JSON.stringify({ id: 'receive-other1', command: 'receive', args: ['B'], what: 'ravenseat receive B', startedAt: new Date().toISOString(), hardSec: 600 }),
    );
    // QUEUE_ROOT and CLAUDE_PROJECT_DIR point at the main tree: they no longer make the worktree count as it.
    const env = cleanEnv({ QUEUE_FOLDER: data, QUEUE_ROOT: p.repo, CLAUDE_PROJECT_DIR: p.repo });
    const fromTrack = runNode(STOP, ['stop', 'receive-other1'], { env, cwd: p.worktree });
    expect(fromTrack.code, fromTrack.out).toBe(1);
    expect(fromTrack.stderr).toContain('run receive-other1 is not a run of track A');
    // From the main tree the same id reaches stopRun (still starting: exit 1 with that line, nothing written).
    const fromMain = runNode(STOP, ['stop', 'receive-other1'], { env, cwd: p.repo });
    expect(fromMain.code, fromMain.out).toBe(1);
    expect(fromMain.stderr).toContain('Run receive-other1 is still starting');
    expect(fs.existsSync(path.join(folder, 'receive-other1.done.json'))).toBe(false);
  });
});
