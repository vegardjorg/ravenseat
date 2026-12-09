// =============================================================
// redteam/project.ts: the one setup the red team scenarios share (plans/redteam-plan.md, rule 2).
//
// A temporary repo with a bare origin, a queue folder with tasks, and the CLI run as a real process. Only the agent is
// fake: a cloud session is simulated with a pushed branch and its finish marker. Git is never mocked. The repo's identity
// is the owner's, so the merge's identity guard lets the merge through.
//
// No process outlives the file (the leftover guard): every temporary folder of this test file is under one folder whose
// name is unique to this run (RUN_MARK), so the gate scripts, fake agents and CLI runs a scenario starts all carry it in
// their command line. After the file, the processes a scenario registered with ownTree are ended with their trees,
// then any process that still has RUN_MARK in its command line is a leak: it is ended too, and the file fails with
// what it was. Another run at the same time has its own mark, so it is never counted. The folder is then removed with
// retries, since Windows can still hold a file of a process that has just ended (EPERM, EBUSY).
//
// One listing per run (SPD-3): a listing costs about a CPU second and 3 to 5 s on Windows (PowerShell and CIM), once per
// file. When this file is also the run's globalSetup (vitest.config.mjs), setup gives the run an id (RUN_ID) that every
// file's RUN_MARK starts with, and the leak check runs once, in the teardown it returns, over every mark of the run. A
// file then only ends its own trees and notes its mark in the run's ledger (which file it was, for the message). A leak
// still fails the run, with the file and the command line. Without the globalSetup, each file checks itself as before.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import { copyRepoWithOrigin } from '../fixtures/gitTemplate';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** True in a test worker; false when vitest loads this file as the globalSetup in its main process. */
const IN_WORKER = '__vitest_worker__' in globalThis;
/** vitest only in a test worker: vitest refuses to be imported in a globalSetup, which this file also is (see the top). */
const vt = IN_WORKER ? await import('vitest') : undefined;

declare module 'vitest' {
  interface ProvidedContext {
    /** The run id the globalSetup below provides; missing when it is not wired. */
    rsRtRun?: string;
  }
}

export const SCRIPTS = path.resolve(__dirname, '..', '..');
const ID = ['-c', 'user.email=t@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false'];

/** The run's id when the globalSetup is wired: the run-wide leak check then lists every mark that starts with it. */
const RUN_ID: string | undefined = vt?.inject('rsRtRun');
/** The run's ledger: one line per file that made a folder or started a process, `<mark>\t<test file>`. */
const ledgerOf = (run: string) => path.join(os.tmpdir(), `${run}.ledger`);

/** Unique to this test file's run: the name of the folder every temporary folder of it is made in. */
export const RUN_MARK = `${RUN_ID ?? 'rs-rt'}-${crypto.randomBytes(6).toString('hex')}`;
const RUN_ROOT = path.join(os.tmpdir(), RUN_MARK);
/** What a hanging fixture waits at most before it ends by itself, so a red run never leaves it for days. */
export const FIXTURE_CAP_MS = 120_000;

/** Kills a process and everything it started, without warning: no signal handler and no exit handler runs. */
export function killTree(pid: number) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

const owned: number[] = [];
/** A process a scenario started: ended with its tree after the file, also when the scenario failed before its own kill. */
export function ownTree(pid: number | undefined) {
  if (pid) owned.push(pid);
  noteInLedger();
}

let noted = false;
/** With the run-wide check: the file's mark and path in the run's ledger, once, at its first folder or process. */
function noteInLedger() {
  if (!RUN_ID || noted) return;
  noted = true;
  fs.appendFileSync(ledgerOf(RUN_ID), `${RUN_MARK}\t${vt?.expect.getState().testPath ?? '?'}\n`);
}

/**
 * The live processes whose command line has `mark` in it (git's own background processes left out). The mark goes to
 * the listing through the environment, so the listing itself never matches.
 */
export function leftovers(mark = RUN_MARK): { pid: number; name: string; command: string }[] {
  const env = { ...process.env, RS_RT_MARK: mark };
  let out = '';
  if (process.platform === 'win32') {
    const script =
      "Get-CimInstance Win32_Process -Filter (\"CommandLine like '%\" + $env:RS_RT_MARK + \"%'\") | " +
      'ForEach-Object { "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }';
    out = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8', windowsHide: true }).stdout ?? '';
  } else {
    out = (spawnSync('ps', ['-eo', 'pid=,comm=,args='], { env, encoding: 'utf8' }).stdout ?? '')
      .split('\n')
      .map((l) => l.trim().replace(/^(\d+)\s+(\S+)\s+/, '$1\t$2\t'))
      .join('\n');
  }
  return out
    .split(/\r?\n/)
    .map((l) => l.split('\t'))
    .filter((c) => c.length >= 3 && c.slice(2).join('\t').includes(mark))
    .map(([pid, name, ...rest]) => ({ pid: Number(pid), name, command: rest.join('\t') }))
    .filter((p) => p.pid !== process.pid && !/^git/i.test(p.name));
}

/** leftovers(mark), listed again up to twice a second apart while any are found: a kill can take a moment to land. */
export async function stillAlive(mark: string) {
  let left = leftovers(mark);
  for (let i = 0; i < 2 && left.length; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    left = leftovers(mark);
  }
  return left;
}

/** The error a leak check throws: how many, and each one's pid and command line with the mark shortened. */
const leakError = (left: { pid: number; command: string }[], mark: string, where = 'this run') =>
  new Error(
    `${left.length} process(es) of ${where} outlived it (ended now): ` +
      left.map((p) => `${p.pid} ${p.command.split(mark).join('<run>').slice(0, 200)}`).join(' | '),
  );

if (vt)
  vt.afterAll(async () => {
    // A file that never made a temporary folder or started a process has nothing to check (and skips the listing's cost).
    if (!owned.length && !fs.existsSync(RUN_ROOT)) return;
    for (const pid of owned) killTree(pid);
    // Run-wide check wired (the mark is in the ledger since the file's first folder or process): no listing here.
    // A moment for processes that are ending anyway, then whatever still runs is a leak (a listing takes seconds on Windows).
    const left = RUN_ID ? [] : await stillAlive(RUN_MARK);
    for (const p of left) killTree(p.pid);
    try {
      fs.rmSync(RUN_ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (e) {
      // error-ignored: a file still held after the retries (a virus scanner, the indexer, a leak the run-wide check ends
      // later) is the system's temp folder's to clear; the leak check is what this hook is for
      console.warn(`could not remove ${RUN_ROOT}: ${(e as Error).message}`);
    }
    if (left.length) throw leakError(left, RUN_MARK);
  }, 90_000);

/**
 * The run-wide leak check, as a vitest globalSetup (vitest.config.mjs `globalSetup`): gives the run its id and returns
 * the teardown that lists every process of the run once, after the last file. A run without a red team file (no ledger)
 * skips the listing. A leak is ended, printed with its file, and fails the run (exit code 1 and the thrown error).
 */
export function setup(project: { provide: (key: 'rsRtRun', value: string) => void }) {
  const run = `rs-rtrun-${crypto.randomBytes(6).toString('hex')}`;
  project.provide('rsRtRun', run);
  return async () => {
    const ledger = ledgerOf(run);
    if (!fs.existsSync(ledger)) return;
    const files = new Map(
      fs
        .readFileSync(ledger, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => l.split('\t') as [string, string]),
    );
    const left = await stillAlive(run);
    for (const p of left) killTree(p.pid);
    fs.rmSync(ledger, { force: true });
    if (!left.length) return;
    const byFile = new Map<string, typeof left>();
    for (const p of left) {
      const mark = [...files.keys()].find((m) => p.command.includes(m));
      const file = mark ? path.relative(process.cwd(), files.get(mark)!) : `an unknown file of ${run}`;
      byFile.set(file, [...(byFile.get(file) ?? []), p]);
    }
    const msg = [...byFile].map(([file, ps]) => leakError(ps, run, file).message).join('\n');
    console.error(`Red team leak check: ${msg}`);
    process.exitCode = 1;
    throw new Error(msg);
  };
}

export const tmp = (prefix: string) => {
  noteInLedger();
  fs.mkdirSync(RUN_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(RUN_ROOT, prefix));
};

/** A task add would accept: its own file under lib/, big enough for the small-task guard. */
export const task = (id: string, extra: object = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'app',
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  ...extra,
});

/** The queue's own space: its worktrees under .claude/, and the branches it makes for track A. */
export const queueSpace = (id = 'A') => ({ untracked: ['.claude/'], branches: [`queue/${id}`, `claude/${id}`, `cloud/${id}`] });

/**
 * A project with cloud on and the given quick gates. `config` is merged into queue.config.json.
 * `run` returns { code, out, ms }; out is stdout and stderr together.
 */
export function project({
  gates = ['node -e "process.exit(0)"'],
  config = {},
  tasks = [task('A'), task('B')],
  oddPaths = false,
}: {
  gates?: string[];
  config?: Record<string, unknown>;
  tasks?: object[];
  /** Folder names with spaces and æøå (RT-20), for the repo, the origin and the queue folder. */
  oddPaths?: boolean;
} = {}) {
  const odd = oddPaths ? ' mappe æøå ' : '-';
  const origin = tmp(`rt-origin${odd}`);
  const repo = tmp(`rt-repo${odd}`);
  const folder = tmp(`rt-folder${odd}`);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (oddPaths) {
    // Built with git itself, as before TSP-2: on the Windows CI runner a template copied with fs.cpSync into an 8.3
    // temp path with æøå arrived without its .git (RT-20, CI-8e5f685). The odd paths are what this test is about.
    g(['init', '-q', '--bare'], origin);
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    g(['remote', 'add', 'origin', origin]);
    g(['push', '-q', 'origin', 'main']);
    g(['fetch', '-q', 'origin']);
    g(['config', 'user.name', 'Project Owner']);
    g(['config', 'user.email', 'owner@ravenseat.dev']);
  } else {
    copyRepoWithOrigin(repo, origin, {
      branch: 'main',
      files: { 'README.md': 'start\n' },
      message: 'start',
      gitConfig: { 'user.name': 'Project Owner', 'user.email': 'owner@ravenseat.dev' },
    });
  }
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ features: { cloud: true }, gates: { quick: gates }, ...config }));
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: new Date().toISOString(), limits: {}, next_migr: 1, resolved: [], tasks }),
  );
  const env = {
    ...process.env,
    QUEUE_CONFIG: configFile,
    QUEUE_FOLDER: folder,
    QUEUE_GIT: repo,
    QUEUE_ROOT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_SCRATCHPAD: path.join(folder, 'scratch'),
    RAVENSEAT_CLOUD_TOKEN: undefined,
    QUEUE_CLOUD_FAKE_CLAUDE: path.join(folder, 'no-claude.cjs'),
  };
  const run = (...args: string[]) => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: repo,
      // A last stop for a scenario that would hang: the test then fails on the time, not on vitest's timeout.
      timeout: 170_000,
    });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, ms: Date.now() - t0 };
  };
  /** What a cloud session does: a branch from the pushed base with one file, and the finish marker. */
  const cloudDelivers = (id: string, file = `lib/${id}.ts`) => {
    run('cloud', 'start', id, '--force');
    g(['checkout', '-q', '-b', 'cloud-work', 'origin/main']);
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), 'from the cloud\n');
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `edit ${file}`]);
    g(['commit', '-q', '--allow-empty', '-m', `CLOUD-DONE ${id}`]);
    g(['push', '-q', 'origin', `cloud-work:refs/heads/claude/${id}`]);
    g(['checkout', '-q', 'main']);
    g(['branch', '-q', '-D', 'cloud-work']);
    g(['fetch', '-q', 'origin']);
  };
  /**
   * What a local track does: the task is running on queue/<id> in an agent worktree under .claude/worktrees (where the
   * Agent tool puts it), the agent commits one file and writes its RESULT line to the scratchpad. Returns the scratchpad.
   */
  const localDelivers = (id: string, file = `lib/${id}.ts`) => {
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(path.join(scratch, id), { recursive: true });
    const wt = path.join(repo, '.claude', 'worktrees', `agent-${id}`);
    g(['worktree', 'add', '-q', '-b', `queue/${id}`, wt, 'main']);
    fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
    fs.writeFileSync(path.join(wt, file), 'from the track\n');
    g(['add', '--', file], wt);
    g(['commit', '-q', '-m', `feat: ${id}`], wt);
    fs.writeFileSync(
      path.join(scratch, id, 'track-result.md'),
      `RESULT status=DONE branch=queue/${id} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`,
    );
    const qf = path.join(folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(qf, 'utf8'));
    const t = q.tasks.find((x: { id: string }) => x.id === id);
    Object.assign(t, { status: 'running', started: new Date().toISOString(), branch: `queue/${id}`, scratchpad: scratch });
    fs.writeFileSync(qf, JSON.stringify(q));
    return scratch;
  };
  const worktree = (id: string) => path.join(repo, '.claude', 'worktrees', `cloud-${id}`);
  // The scratchpad cloud collect uses itself (cli/cloud.mjs collectOne). Never the worktree: the merge removes it, and
  // the gates' log would then have nowhere to go.
  const merge = (id: string) => run('merge', id, '--scratchpad', path.join(folder, 'collect', id));
  const taskOf = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as { id: string; status: string }[]).find(
      (x) => x.id === id,
    );
  return { repo, folder, configFile, env, g, run, cloudDelivers, localDelivers, worktree, merge, taskOf };
}
