// =============================================================
// gitTemplate.ts: shared per-worker git repository templates for fast test fixtures (TSP-2).
//
// Why: running `git init` + `add` + `commit` (plus bare origin + push + fetch) in every test costs 250 to 1,000 ms
// per test on Windows. Building each repository shape ONCE per worker with `git init --template=` (no hook samples)
// and copying it with `fs.cpSync` cuts setup to ~15-25 ms while producing an identical real git repository.
//
// Hermetic: template construction uses a scrubbed env (drops GIT_*, QUEUE_*, RAVENSEAT_*) so it passes HE-1 and never
// inherits parent repository state. Templates live in os.tmpdir() and are removed on worker exit.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// maintenance.auto/gc.auto off: a commit may start `git maintenance run --auto --detach`, whose objects/maintenance.lock
// then appears and vanishes while fs.cpSync copies the template (ENOENT lstat on the Linux CI runner, CI-08a9c23).
const ID = [
  '-c', 'user.name=queue-test',
  '-c', 'user.email=queue-test@example.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'maintenance.auto=false',
  '-c', 'gc.auto=0',
];
const TEMPLATE_ROOTS: string[] = [];
let cleanupRegistered = false;

function registerCleanup() {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.on('exit', () => {
    for (const d of TEMPLATE_ROOTS) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        /* best effort on process exit */
      }
    }
  });
}

/** Scrubbed env for template git calls: never inherits GIT_*, QUEUE_* or RAVENSEAT_* from the calling process. */
export function cleanGitEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    const up = k.toUpperCase();
    if (up.startsWith('GIT_') || up.startsWith('QUEUE_') || up.startsWith('RAVENSEAT_')) continue;
    env[k] = v;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  // The scrub above also dropped scripts/test-env.mjs's GIT_CONFIG_* settings (no gc or maintenance after the many small
  // commits), and NOSYSTEM drops the Windows system core.fscache=true. Set again here, through the environment only
  // (test audit 11.12). NOSYSTEM itself stays: the template must not take core.autocrlf from the machine.
  const settings: [string, string][] = [
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['commit.gpgsign', 'false'],
    ...(process.platform === 'win32' ? ([['core.fscache', 'true']] as [string, string][]) : []),
  ];
  env.GIT_CONFIG_COUNT = String(settings.length);
  settings.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv = cleanGitEnv()) {
  execFileSync('git', ['-C', cwd, ...ID, ...args], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    windowsHide: true,
  });
}

function makeTempDir(prefix: string): string {
  registerCleanup();
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  TEMPLATE_ROOTS.push(dir);
  return dir;
}

function writeFiles(repo: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(repo, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

export type RepoSpec = {
  branch?: string;
  files?: Record<string, string>;
  message?: string;
  /** Optional local git config entries written into .git/config of the template (e.g. user.name). */
  gitConfig?: Record<string, string>;
  /** Optional extra branch created from `branch` with its own files and commit (no worktree checked out yet). */
  extraBranch?: {
    name: string;
    files: Record<string, string>;
    message: string;
  };
};

const plainCache = new Map<string, string>();
const withOriginCache = new Map<string, { repo: string; origin: string; originUrl: string }>();

function specKey(spec: RepoSpec): string {
  const sortObj = (o?: Record<string, string>) => (o ? Object.entries(o).sort(([a], [b]) => a.localeCompare(b)) : null);
  return JSON.stringify({
    branch: spec.branch ?? 'main',
    files: sortObj(spec.files ?? { 'README.md': 'start\n' }),
    message: spec.message ?? 'start',
    gitConfig: sortObj(spec.gitConfig),
    extraBranch: spec.extraBranch
      ? {
          name: spec.extraBranch.name,
          files: sortObj(spec.extraBranch.files),
          message: spec.extraBranch.message,
        }
      : null,
  });
}

/**
 * Copies a pre-built git repository matching `spec` into `dest` (created if needed).
 * Built once per worker using `git init --template=` (zero hook samples, empty `.git/hooks` ensured).
 */
export function copyRepo(dest: string, spec: RepoSpec = {}): void {
  const key = specKey(spec);
  let tpl = plainCache.get(key);
  if (!tpl) {
    tpl = makeTempDir('git-tpl-plain-');
    const branch = spec.branch ?? 'main';
    const files = spec.files ?? { 'README.md': 'start\n' };
    const message = spec.message ?? 'start';
    const env = cleanGitEnv();
    runGit(tpl, ['init', '-q', '--template=', '-b', branch], env);
    fs.mkdirSync(path.join(tpl, '.git', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(tpl, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(tpl, '.git', 'info', 'exclude'), '');
    writeFiles(tpl, files);
    const fileKeys = Object.keys(files);
    if (fileKeys.length) {
      runGit(tpl, ['add', '--', ...fileKeys], env);
      runGit(tpl, ['commit', '-q', '-m', message], env);
    } else {
      runGit(tpl, ['commit', '-q', '--allow-empty', '-m', message], env);
    }
    if (spec.extraBranch) {
      const eb = spec.extraBranch;
      runGit(tpl, ['checkout', '-q', '-b', eb.name], env);
      writeFiles(tpl, eb.files);
      runGit(tpl, ['add', '--', ...Object.keys(eb.files)], env);
      runGit(tpl, ['commit', '-q', '-m', eb.message], env);
      runGit(tpl, ['checkout', '-q', branch], env);
    }
    if (spec.gitConfig) {
      for (const [k, v] of Object.entries(spec.gitConfig)) runGit(tpl, ['config', k, v], env);
    }
    plainCache.set(key, tpl);
  }
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(tpl, dest, { recursive: true });
}

const withWorktreeCache = new Map<string, { repo: string; worktree: string }>();

/**
 * Copies a pre-built repository matching `spec` into `repoDest`, with a linked worktree of `spec.extraBranch.name`
 * checked out at `worktreeDest` (E2E-TEMPLATE-1, 12.12): instead of `git worktree add` per test, the template's repo
 * and worktree are copied and their two path links rewritten (0 spawns):
 *   - <repo>/.git/worktrees/<name>/gitdir: the worktree's .git file, absolute;
 *   - <worktree>/.git: `gitdir: <repo>/.git/worktrees/<name>`.
 * <name> is the worktree folder's base name, as `git worktree add` names it. The index keeps the template's stat data;
 * git refreshes it on the next status, by content.
 */
export function copyRepoWithWorktree(repoDest: string, worktreeDest: string, spec: RepoSpec): void {
  if (!spec.extraBranch) throw new Error('copyRepoWithWorktree needs spec.extraBranch (the branch the worktree checks out)');
  const name = path.basename(worktreeDest);
  const key = `${specKey(spec)}|${name}`;
  let pair = withWorktreeCache.get(key);
  if (!pair) {
    const base = makeTempDir('git-tpl-wt-');
    const repo = path.join(base, 'repo');
    const worktree = path.join(base, name);
    copyRepo(repo, spec);
    runGit(repo, ['worktree', 'add', '-q', worktree, spec.extraBranch.name]);
    pair = { repo, worktree };
    withWorktreeCache.set(key, pair);
  }
  fs.mkdirSync(repoDest, { recursive: true });
  fs.mkdirSync(worktreeDest, { recursive: true });
  fs.cpSync(pair.repo, repoDest, { recursive: true });
  fs.cpSync(pair.worktree, worktreeDest, { recursive: true });
  const slash = (p: string) => p.replace(/\\/g, '/');
  const admin = path.join(repoDest, '.git', 'worktrees', name);
  fs.writeFileSync(path.join(admin, 'gitdir'), `${slash(path.join(worktreeDest, '.git'))}\n`);
  // Git for Windows marks a worktree's .git file hidden (core.hideDotFiles), and writing over a hidden file is EPERM:
  // remove it first.
  const dotGit = path.join(worktreeDest, '.git');
  fs.rmSync(dotGit, { force: true });
  fs.writeFileSync(dotGit, `gitdir: ${slash(admin)}\n`);
}

const starts = new Map<string, string>();

/**
 * Brings the test project in `folder` to the state `make` leaves it in (a real `receive`, for example). `make` runs for
 * the first project of a `key`; a later one becomes a copy of that state. `key` must name all that differs between them.
 */
export function startOnce(key: string, folder: string, make: () => void): void {
  const start = starts.get(key);
  if (start) return copyProjectFolder(start, folder);
  make();
  const kept = makeTempDir('project-start-');
  copyProjectFolder(folder, kept);
  starts.set(key, kept);
}

/**
 * Makes `to` a copy of the whole folder `from`. Every file that names `from` names `to` instead: both need a unique base
 * name (mkdtemp). File times are kept, since the queue compares them.
 */
function copyProjectFolder(from: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
  for (const entry of fs.readdirSync(to, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || file.includes(`${path.sep}objects${path.sep}`)) continue;
    const text = fs.readFileSync(file, 'latin1');
    if (!text.includes(path.basename(from))) continue;
    const { atime, mtime } = fs.statSync(file);
    fs.rmSync(file); // a worktree's .git file is hidden on Windows: writing over it is EPERM
    fs.writeFileSync(file, text.split(path.basename(from)).join(path.basename(to)), 'latin1');
    fs.utimesSync(file, atime, mtime);
  }
}

/**
 * Copies a pre-built (repo, bare origin) pair matching `spec` into `repoDest` and `originDest`,
 * rewiring `remote.origin.url` to `originDest`.
 */
export function copyRepoWithOrigin(repoDest: string, originDest: string, spec: RepoSpec = {}): void {
  const key = specKey(spec);
  let pair = withOriginCache.get(key);
  if (!pair) {
    const base = makeTempDir('git-tpl-origin-');
    const origin = path.join(base, 'origin');
    const repo = path.join(base, 'repo');
    fs.mkdirSync(origin, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    const branch = spec.branch ?? 'main';
    const files = spec.files ?? { 'README.md': 'start\n' };
    const message = spec.message ?? 'start';
    const env = cleanGitEnv();
    runGit(repo, ['init', '-q', '--template=', '-b', branch], env);
    fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '');
    writeFiles(repo, files);
    runGit(repo, ['add', '--', ...Object.keys(files)], env);
    runGit(repo, ['commit', '-q', '-m', message], env);
    // Build the bare origin by copying repo/.git directly and setting core.bare=true: identical git objects/refs
    // without spawning sh.exe (git-receive-pack / git-upload-pack) on Windows.
    fs.cpSync(path.join(repo, '.git'), origin, { recursive: true });
    runGit(origin, ['config', '--bool', 'core.bare', 'true'], env);
    const originUrl = origin.replace(/\\/g, '/');
    runGit(repo, ['remote', 'add', 'origin', originUrl], env);
    runGit(repo, ['update-ref', `refs/remotes/origin/${branch}`, 'HEAD'], env);
    // TEST-HYGIENE-BUGS-1 (audit 18.12, 1.7): extraBranch was part of the cache key but never made. As in copyRepo, a
    // branch from `branch` with its own commit, made after the origin copy, so it is a local branch origin does not have.
    if (spec.extraBranch) {
      const eb = spec.extraBranch;
      runGit(repo, ['checkout', '-q', '-b', eb.name], env);
      writeFiles(repo, eb.files);
      runGit(repo, ['add', '--', ...Object.keys(eb.files)], env);
      runGit(repo, ['commit', '-q', '-m', eb.message], env);
      runGit(repo, ['checkout', '-q', branch], env);
    }
    if (spec.gitConfig) {
      for (const [k, v] of Object.entries(spec.gitConfig)) runGit(repo, ['config', k, v], env);
    }
    pair = { repo, origin, originUrl };
    withOriginCache.set(key, pair);
  }
  fs.mkdirSync(originDest, { recursive: true });
  fs.mkdirSync(repoDest, { recursive: true });
  fs.cpSync(pair.origin, originDest, { recursive: true });
  fs.cpSync(pair.repo, repoDest, { recursive: true });
  // Rewire remote.origin.url in .git/config directly (0 spawns). A path with spaces or non-ASCII is written as a quoted
  // value (forward slashes, so nothing to escape). `git -C <dest> remote set-url` is only the fallback: on the Windows
  // CI runner it said "not a git repository" for an 8.3 temp path (RUNNER~1) with æøå in it (RT-20, CI-e3e3934).
  const normalized = originDest.replace(/\\/g, '/');
  if (!normalized.includes('"')) {
    const cfgPath = path.join(repoDest, '.git', 'config');
    const cfg = fs.readFileSync(cfgPath, 'utf8');
    if (cfg.includes(pair.originUrl)) {
      const plain = /^[\x21-\x7e]+$/.test(normalized);
      fs.writeFileSync(cfgPath, cfg.replace(pair.originUrl, plain ? normalized : `"${normalized}"`));
      return;
    }
  }
  runGit(repoDest, ['remote', 'set-url', 'origin', originDest]);
}
