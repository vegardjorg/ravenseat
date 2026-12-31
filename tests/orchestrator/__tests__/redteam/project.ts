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
// A file whose folder is still held after its own trees ended lists itself at once (a leak holds it), so that leak fails
// its own file. Known gap of the run-wide mode: a leak that does not hold the folder and ends by itself before the run
// ends (FIXTURE_CAP_MS) is not seen; the per-file mode saw it.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import { copyRepoWithOrigin } from '../fixtures/gitTemplate';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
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

export const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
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

type Started = { pid?: number; exitCode: number | null; signalCode: NodeJS.Signals | null };
const owned: Started[] = [];
/**
 * A process a scenario started: ended with its tree after the file, also when the scenario failed before its own kill
 * (mayEnd). Pass the child itself, never its pid alone: only the child knows that it has ended.
 */
export function ownTree(proc: Started | undefined) {
  if (proc?.pid) owned.push(proc);
  noteInLedger();
}

/**
 * May the tree of this child be ended by its pid? While it has not exited, the pid is its own. After that the pid is free
 * for another process, and an afterAll taskkill /T /F ended one of another test file running in parallel (CI 0c5e4bdd:
 * fixPlateau-cli's receive died right after its GATES line when rt24-cold-restart's file ended). So on Windows: no more
 * (taskkill /T of a pid that is gone ends nothing, so no cleanup is lost). On POSIX kill(-pid) still reaches a group whose
 * leader exited, and the system gives its number to no new process while one is in it: a pid that lives again is another's.
 */
export function mayEnd({ pid, exitCode, signalCode }: Started): boolean {
  if (!pid) return false;
  return (exitCode === null && signalCode === null) || (process.platform !== 'win32' && !pidAlive(pid));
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
  return markedProcesses(mark) ?? [];
}

/**
 * leftovers' listing, or null when the listing itself failed (the lister did not start, exited non-zero, or `ps`, which
 * lists every process, printed nothing). An empty list from a working lister is a real "none" (the Windows filter
 * runs inside CIM, so no match prints nothing).
 */
function markedProcesses(mark: string): { pid: number; name: string; command: string }[] | null {
  const env = { ...process.env, RS_RT_MARK: mark };
  let out = '';
  if (process.platform === 'win32') {
    const script =
      "Get-CimInstance Win32_Process -Filter (\"CommandLine like '%\" + $env:RS_RT_MARK + \"%'\") | " +
      'ForEach-Object { "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }';
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8', windowsHide: true });
    if (r.error || r.status !== 0) return null;
    out = r.stdout ?? '';
  } else {
    const r = spawnSync('ps', ['-eo', 'pid=,comm=,args='], { env, encoding: 'utf8' });
    if (r.error || r.status !== 0 || !(r.stdout ?? '').trim()) return null;
    out = r.stdout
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

/**
 * Is the process whose pid a fixture wrote to `pidFile` still running, after up to 2 s for a kill to land? A fixture
 * that is itself the leaf of the tree writes its pid at start; process.kill(pid, 0) is well under a millisecond, where
 * leftovers() asks PowerShell CIM (3-5 s a call on Windows; test audit 11.12). No file: it never started (false).
 */
export async function pidStillAlive(pidFile: string): Promise<boolean> {
  return (await pidsStillAlive(pidFile)).length > 0;
}

/** Is this pid running? The product's own check (EPERM: it runs, under another user). */
export const { pidAlive } = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js') as { pidAlive: (pid: number) => boolean };

/**
 * The pids among `pids` that still run as a process of this run: alive, and with `mark` in their command line (the
 * leftover guard's identity: every fixture, gate and CLI run of a scenario has a path under the run folder in it). A
 * pid alone is not an identity: on Windows the pid of a process that ended is given to the next one, and a bare
 * process.kill(pid, 0) then calls an unrelated process alive, and a killTree on it ends that process (9a32e7d7, CI
 * 0c5e4bdd). The cheap check goes first: only a pid that answers to signal 0 costs one process listing, so a green run
 * (every pid gone) lists nothing.
 * Fail closed (cicd-RV59): a listing that failed throws instead of reading as "none of ours", so a leak check goes red
 * with the reason (never green on a broken lister) and a caller that kills what this returns kills nothing.
 */
export function ownLive(pids: number[], mark = RUN_MARK): number[] {
  const live = pids.filter(pidAlive);
  if (!live.length) return [];
  const listed = markedProcesses(mark);
  if (listed == null)
    throw new Error(`ownLive: the process listing failed, so ${live.length} live pid(s) (${live.join(', ')}) cannot be told apart from a reused pid; nothing was judged or killed`);
  const ours = new Set(listed.map((p) => p.pid));
  return live.filter((p) => ours.has(p));
}

/**
 * The pids in `pidFile` (one per line: a fixture that may run more than once appends its pid) still running as this
 * run's process after `waitMs` for a kill to land (ownLive: a reused pid is not counted, so never killed). No file: none.
 */
export async function pidsStillAlive(pidFile: string, waitMs = 2000, mark = RUN_MARK): Promise<number[]> {
  let pids: number[] = [];
  try {
    pids = fs
      .readFileSync(pidFile, 'utf8')
      .split(/\r?\n/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    // error-ignored: no pid file means the fixture never ran
    return [];
  }
  const until = Date.now() + waitMs;
  let left = pids.filter(pidAlive);
  while (left.length && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 250));
    left = left.filter(pidAlive);
  }
  return ownLive(left, mark);
}

/** The error a leak check throws: how many, and each one's pid and command line with the mark shortened. */
const leakError = (left: { pid: number; command: string }[], mark: string, where = 'this run') =>
  new Error(
    `${left.length} process(es) of ${where} outlived it (ended now): ` +
      left.map((p) => `${p.pid} ${p.command.split(mark).join('<run>').slice(0, 200)}`).join(' | '),
  );

/** One full turn of the event loop, so the worker reads vitest's RPC answers between blocking calls (see yieldBetweenTests). */
const loopTurn = async () => {
  for (let i = 0; i < 2; i++) await new Promise((r) => setImmediate(r));
};

/**
 * Removes a run folder without blocking the worker: fs.promises.rm retries with timers, where fs.rmSync's retries sleep
 * the whole thread (up to about 27 s with these values), long enough for vitest's 60 s RPC timeout together with a
 * file's blocking spawnSync calls. Returns false when a file was still held after the retries.
 */
export async function removeRunFolder(dir: string, retries = 10) {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: retries, retryDelay: 500 });
    return true;
  } catch {
    return false;
  }
}

if (vt)
  vt.afterAll(async () => {
    // A file that never made a temporary folder or started a process has nothing to check (and skips the listing's cost).
    if (!owned.length && !fs.existsSync(RUN_ROOT)) return;
    for (const child of owned) if (mayEnd(child)) killTree(child.pid!);
    await loopTurn();
    let left: ReturnType<typeof leftovers> = [];
    if (!RUN_ID) {
      // Per file: a moment for processes that are ending anyway, then whatever still runs is a leak.
      left = await stillAlive(RUN_MARK);
    } else if (!(await removeRunFolder(RUN_ROOT, 4))) {
      // Run-wide check wired: no listing here, unless the folder is still held after the owned trees ended. That is
      // the sign of a leak, so the listing runs for this file alone: the leak is ended before the folder is removed,
      // and this file fails with it (not only the run at its end).
      left = await stillAlive(RUN_MARK);
    }
    for (const p of left) killTree(p.pid);
    if (fs.existsSync(RUN_ROOT) && !(await removeRunFolder(RUN_ROOT)))
      // error-ignored: a file still held after the retries (a virus scanner, the indexer) is the system's temp folder's
      // to clear; the run-wide teardown tries again after its own check. The leak check is what this hook is for.
      console.warn(`could not remove ${RUN_ROOT}`);
    if (left.length) throw leakError(left, RUN_MARK);
  }, 90_000);

/**
 * TSTL-7: the temp folder names our tests make: mkdtemp with a ravenseat-, rs- or queue- prefix that ends in "-", then
 * exactly the six random characters mkdtemp adds. Nothing else is ever swept.
 * Known limit (EX-S7 review L1, kept on purpose in EX-S19): os.tmpdir() is shared, so another tool's folder of exactly
 * this shape, untouched for a day, would go too. The folder has no mark of ours to check (mkdtemp makes it empty, and the
 * tests fill it in many ways), the prefixes are ours, the six-character tail and the day without a change make a match
 * by chance unlikely, and the sweep only runs in a test run on a developer or CI machine, never in the product.
 */
export const SWEEP_NAME = /^(ravenseat|rs|queue)-[A-Za-z0-9_.-]*-[A-Za-z0-9]{6}$/;
/**
 * The product's own folders in os.tmpdir() with the same prefixes (track scratchpads, hook state, the gate queue, its own
 * mkdtemp work folders): never swept, however old (review EX-S7 r1 M1). tempSweep.test.ts reads the product code and
 * goes red when a new product temp name could be swept, so a new one is added here.
 */
export const PRODUCT_TEMP = [
  'queue-track', // prepare-track.mjs (the track scratchpads), and queue-track-end, queue-track-context-guard (hook state)
  'queue-write-warn',
  'queue-read-hint',
  'queue-read-first',
  'queue-loop-hint',
  'queue-skill-hint',
  'queue-statusline',
  'ravenseat-heavy',
  'ravenseat-gate-',
  'ravenseat-owner-ack-',
  'ravenseat-base-slot-',
  'ravenseat-no-global-gitignore-',
  'ravenseat-issues-',
  'ravenseat-issue-check-', // lib/issueCheck.js: the copy an issue check reads
  'ravenseat-kickstart-',
  'ravenseat-review-rest-',
  'ravenseat-setup-merge-',
  'ravenseat-restore-', // lib/backupRestore.js: the clone a restore reads from
  'ravenseat-antigravity-', // setup.mjs: the package a dry run builds
  'ravenseat-full', // setup.mjs CI_FULL_NAME: a CI job, not a temp folder
  'ravenseat-no-global-excludes', // setup.mjs: a path in the project's .git, not a temp folder
  'queue-archive', // the archive in the data folder (lib/backupRestore.js names it), not a temp folder
  'rs-away-',
  'rs-batch-',
  'queue-board-',
  'queue-counts',
  'ravenseat-context-warned-',
  'ravenseat-redteam-',
  'ravenseat-test-run-',
  'ravenseat-test-phase-',
  'ravenseat-test-width-', // scripts/lib/testWidth.mjs: the markers of the test runs that are active now, one folder per user
  'ravenseat-plugin.json', // lib/pluginManifest.js MANIFEST_FILE: a file in a plugin's folder, not a temp folder
  'ravenseat-node-compile-cache-', // one per day, tidied by scripts/test-env.mjs (with the old folder without a date)
  'queue-common.md', // with queue-fill.json: files fill writes in the scratchpad (cli/run.mjs), by default under queue-track
  'queue-fill.json',
  'ravenseat-dg', // scripts/lib/storeRegisterScan.mjs DG_FOLDER: a path for the guard calls, never made on disk
];
/** Would the sweep take a folder with this name (age aside)? */
export function sweepTakes(name: string): boolean {
  return SWEEP_NAME.test(name) && !PRODUCT_TEMP.some((p) => name.startsWith(p));
}
/** Only folders untouched for longer than this go: a run that is still going is never older than a day. */
export const SWEEP_AGE_MS = 24 * 3_600_000;

/**
 * Removes the folder without following a link: a symlink or junction inside (a worktree's node_modules link to the main
 * tree) is unlinked, never entered, so nothing outside the folder is touched.
 */
function removeNoFollow(p: string) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) {
    try {
      fs.unlinkSync(p);
    } catch {
      fs.rmdirSync(p); // a Windows junction to a folder
    }
  } else if (st.isDirectory()) {
    for (const name of fs.readdirSync(p)) removeNoFollow(path.join(p, name));
    fs.rmdirSync(p);
  } else fs.unlinkSync(p);
}

/**
 * The newest change time of the folder and the entries directly in it (a write inside a subfolder changes that
 * subfolder's time). A folder that cannot be listed counts as changed now, so it stays.
 */
function newestChange(dir: string, own: number): number {
  let newest = own;
  try {
    for (const name of fs.readdirSync(dir)) {
      try {
        const st = fs.lstatSync(path.join(dir, name));
        // A link's own time is when it was made (and cannot be set on a Windows junction): not activity in the folder.
        if (!st.isSymbolicLink()) newest = Math.max(newest, st.mtimeMs);
      } catch {
        return Infinity;
      }
    }
  } catch {
    return Infinity;
  }
  return newest;
}

/**
 * TSTL-7: the sweep at the start of a test run (setup below): removes the folders directly in `root` that sweepTakes
 * (a test mkdtemp name, never a PRODUCT_TEMP one) and where neither the folder nor an entry directly in it changed in
 * the last `maxAgeMs`. Files, links, other names and newer folders stay.
 * Never throws: a folder that cannot be removed (held by a live process) is listed in `failed` and left.
 */
export function sweepOldTempFolders({ root = os.tmpdir(), now = Date.now(), maxAgeMs = SWEEP_AGE_MS } = {}): { removed: string[]; failed: string[] } {
  const removed: string[] = [];
  const failed: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return { removed, failed };
  }
  for (const name of names) {
    if (!sweepTakes(name)) continue;
    const full = path.join(root, name);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory() || now - newestChange(full, st.mtimeMs) <= maxAgeMs) continue;
    try {
      removeNoFollow(full);
      removed.push(name);
    } catch {
      failed.push(name);
    }
  }
  return { removed, failed };
}

/**
 * The run-wide leak check, as a vitest globalSetup (vitest.config.mjs `globalSetup`): gives the run its id and returns
 * the teardown that lists every process of the run once, after the last file. A run without a red team file (no ledger)
 * skips the listing. A leak is ended, printed with its file, and fails the run (exit code 1 and the thrown error).
 */
export function setup(project: { provide: (key: 'rsRtRun', value: string) => void }) {
  // TSTL-7: a killed run (a time-out) skips every afterAll, so the leftovers of older runs go first. Never throws.
  const swept = sweepOldTempFolders();
  if (swept.removed.length) console.log(`Temp sweep: removed ${swept.removed.length} test folder(s) older than one day.`);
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
    // A folder a file could not remove (a leak held it) goes now that the leaks are ended.
    for (const mark of files.keys()) {
      // Only this run's own marks (a plain name with the run id first), never a path read from the ledger.
      if (!new RegExp(`^${run}-[0-9a-f]{12}$`).test(mark)) continue;
      const dir = path.join(os.tmpdir(), mark);
      if (fs.existsSync(dir) && !(await removeRunFolder(dir))) console.warn(`could not remove ${dir}`);
    }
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
  // The merge helper lives in redteam/merge.ts, so only the scenarios that merge reach the merge command.
  const taskOf = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as { id: string; status: string }[]).find(
      (x) => x.id === id,
    );
  return { repo, folder, configFile, env, g, run, cloudDelivers, localDelivers, worktree, taskOf };
}
