// bundle-size 1.2.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Names a built bundle that is over its size limit, or grew by more than a share of its size on the base branch, and the files
// that grew most. The settings come from the environment, else from the lines below:
//   BUNDLE_PATH            the bundle, relative to the project root: a file, a folder (dist) or a pattern with * and **
//                          (dist/**/*.js). The sizes of all its files are added up. Default dist/index.js
//   BUNDLE_MAX_KB          the size limit in KB (default 250)
//   BUNDLE_MAX_GROWTH_PCT  the largest growth against the base branch, in percent (default 10)
//   BUNDLE_BUILD           the command that builds the bundle, such as: npm run build. Not set: nothing is built
// With BUNDLE_BUILD the last commit of the task and the commit it started from are both built, each in a git worktree of its own
// in the system's temp folder. So uncommitted files and what an earlier build left are not counted, and your folders stay as
// they are. The folders in `sharedLinks` (node_modules) are linked there and the files in `worktree.copyFiles` (.env.local) are
// copied; another file git ignores is not there. Committed files in the bundle's path are counted with what is built.
// Without BUNDLE_BUILD a bundle that is committed on the task's branch is measured from the commit. Any other, also one with
// only empty files and dotfiles committed (dist/.gitkeep, dist/.gitignore), is read from the task's worktree, as it was last
// built. When the base branch has no committed bundle, only the limit is checked. The build in the main project folder is never used.
// By default it answers { "note": ... }: the merge goes on, and the note is shown in the merge output and in hooks.log.
// With the argument --block (ravenseat hooks enable bundle-size --block) it answers { "block": ... } for a bundle over a
// limit, which stops the merge. A build that fails or takes too long is a note. It never approves or pushes.
//
// THE BUILD GETS A CLEANED ENVIRONMENT, as a gate command does: without the variables whose NAME looks like a secret
// (GITHUB_TOKEN, AWS_...) and without what points to the queue's data. This is no sandbox: the build runs as you.
//
// THE BUILDS ARE ENDED. A small guard (this file with --guard) starts them. It ends them and removes the worktrees when it is
// done, after LIMIT_SEC, and also when this hook itself is stopped: it notices that by its stdin closing. One limit: a process
// whose own starter has already ended, such as the daemon of a build tool, cannot always be traced, and can live on without a
// note. The merge waits for the builds, so keep "timeoutSec" in the hook's entry above LIMIT_SEC (enable sets 600). Plain Node,
// no imports from Ravenseat: edit it freely.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULTS = { path: 'dist/index.js', maxKb: 250, maxGrowthPct: 10 };
const LIMIT_SEC = 300; // for both builds together
const SHOWN = 3;
const TAIL_CHARS = 4000;
const WINDOWS = process.platform === 'win32';
const SELF = fileURLToPath(import.meta.url);

// From here to the end of dropReason: a copy of lib/gateEnv.js, since a hook imports nothing from Ravenseat. A test compares them.
/** Never dropped (upper case; Windows names are compared without case). */
const KEEP = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USER', 'USERNAME', 'LOGNAME', 'SHELL',
  'TEMP', 'TMP', 'TMPDIR', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ', 'CI',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'FORCE_COLOR', 'NO_COLOR',
]);

/** The role marker for a track (plans/client-adapter-plan.md point 4): kept, it only restricts the child further. */
const QUEUE_KEEP = new Set(['QUEUE_AGENT_ROLE', 'QUEUE_ATTEMPT']);

/** Variables that point to the project root (and so to the data folder). */
const LOCATION_NAMES = new Set(['RAVENSEAT_PROJECT_DIR', 'CLAUDE_PROJECT_DIR']);

/** The variables that name a plugin and its command line (lib/userHooks.js chainEnv). */
const PLUGIN_NAMES = new Set(['RAVENSEAT_PLUGIN', 'RAVENSEAT_PLUGIN_COUNTED', 'RAVENSEAT_PLUGIN_DIR', 'RAVENSEAT_CLI']);

/** Known secret names that the generic shapes below do not catch. */
const SECRET_NAMES = new Set([
  'GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITLAB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN',
  'SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_ASKPASS', 'SUDO_ASKPASS', 'GOOGLE_APPLICATION_CREDENTIALS',
  'HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN', 'DOCKER_AUTH_CONFIG', 'KUBECONFIG',
]);

/** Providers whose every variable is dropped (cloud accounts and model APIs). */
const SECRET_PREFIXES = [
  'AWS_', 'AZURE_', 'ARM_', 'GOOGLE_', 'GCLOUD_', 'GCP_', 'CLOUDSDK_', 'ANTHROPIC_', 'OPENAI_', 'GEMINI_',
  'MISTRAL_', 'COHERE_', 'GROQ_', 'DIGITALOCEAN_', 'HEROKU_', 'VERCEL_', 'NETLIFY_', 'CLOUDFLARE_',
  'SUPABASE_', 'STRIPE_', 'TWILIO_', 'SENTRY_AUTH', 'SLACK_', 'DOPPLER_', 'VAULT_',
];

/** Generic secret shapes in a name (upper case). */
const SECRET_SHAPES = [
  /(^|_)TOKEN$/,
  /(^|_)SECRET($|_)/,
  /(^|_)PASSWORD$/,
  /(^|_)PASSWD$/,
  /(^|_)API_?KEY$/,
  /(^|_)ACCESS_KEY(_ID)?$/,
  /(^|_)PRIVATE_KEY$/,
  /(^|_)CREDENTIALS?$/,
  /AUTHTOKEN/,
  /AUTH_TOKEN/,
];

/** Why `name` (with `value`) is dropped, or null when it is kept. Pure. */
function dropReason(name, value, { storePaths = [], windows = false } = {}) {
  const upper = String(name).toUpperCase();
  if (KEEP.has(upper)) return null;
  if (upper.startsWith('QUEUE_') && !QUEUE_KEEP.has(upper)) return 'queue location';
  if (LOCATION_NAMES.has(upper)) return 'queue location';
  if (PLUGIN_NAMES.has(upper)) return 'plugin';
  const norm = (s) => {
    const t = String(s ?? '').split('\\').join('/');
    return windows ? t.toLowerCase() : t;
  };
  const v = norm(value);
  if (storePaths.some((p) => p && v.includes(norm(p)))) return 'points to the evidence store';
  if (SECRET_NAMES.has(upper)) return 'secret';
  if (SECRET_PREFIXES.some((p) => upper.startsWith(p))) return 'secret';
  if (SECRET_SHAPES.some((r) => r.test(upper))) return 'secret';
  return null;
}

/** The project's queue.config.json, or {} when there is none. Throws when it cannot be read. */
function readConfig(env, root) {
  const places = env.QUEUE_CONFIG ? [env.QUEUE_CONFIG] : ['queue.config.json', '.ravenseat/queue.config.json'];
  const file = places.map((f) => path.resolve(root, f)).find((f) => fs.existsSync(f));
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) ?? {};
  } catch {
    throw new Error(`${path.basename(file)} cannot be read, so the queue's data folder is unknown`);
  }
}

/** The queue's data folder, as a full path. */
const dataFolder = (env, root) => path.resolve(root, readConfig(env, root).dataFolder || 'scripts/.queue');

/** The environment the build gets: the one of a gate command. */
export function testEnv(env, root) {
  const stores = [env.QUEUE_FOLDER, dataFolder(env, root), '.queue'].filter(Boolean).map((p) => path.resolve(root, p)).filter((p) => p !== path.resolve(root));
  const stays = ([name, value]) => value !== undefined && dropReason(name, value, { storePaths: stores, windows: WINDOWS }) === null;
  return { ...Object.fromEntries(Object.entries(env).filter(stays)), FORCE_COLOR: '0' };
}

/** The settings from env, each falling back to DEFAULTS (a bad number counts as unset). build: undefined when nothing is built. */
export function settingsFrom(env = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' && Number(v) >= 0 ? Number(v) : d);
  const p = String(env.BUNDLE_PATH ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/+)+/, '').replace(/(?<=[^/])\/+$/, '');
  return {
    path: p && p !== '.' && !p.startsWith('-') ? p : DEFAULTS.path,
    maxKb: num(env.BUNDLE_MAX_KB, DEFAULTS.maxKb),
    maxGrowthPct: num(env.BUNDLE_MAX_GROWTH_PCT, DEFAULTS.maxGrowthPct),
    build: String(env.BUNDLE_BUILD ?? '').trim() || undefined,
  };
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/** One short line: no colour codes, control characters as spaces. */
const line = (text, max = 100) =>
  [...String(text ?? '').replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')]
    .map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127 ? ' ' : c))
    .join('')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, max);

/** A pattern as a regular expression: ** is any folders, * and ? stay within one name, "/" at the end is a whole folder. */
function globRe(pattern) {
  const body = pattern.replace(/\*\*\/|\*\*|[*?]|[.+^${}()|[\]\\]/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? `\\${m}`);
  return new RegExp(`^${body}${pattern.endsWith('/') ? '.*' : ''}$`, 'i');
}

/** The folder where a branch is checked out, from `git worktree list --porcelain`, or null. */
function worktreeOf(listing, branch) {
  for (const part of String(listing).split(/\r?\n\r?\n/)) {
    const lines = part.split(/\r?\n/);
    if (lines.includes(`branch refs/heads/${branch}`)) return lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length) ?? null;
  }
  return null;
}

// ---- The size -----------------------------------------------------------------------------------------------------

const isPattern = (spec) => /[*?]/.test(spec);

/** The part of the path before its first * or ?, as a folder; the whole path when it has none. */
function fixedPart(spec) {
  const parts = spec.split('/');
  const at = parts.findIndex(isPattern);
  return (at < 0 ? parts : parts.slice(0, at)).join('/');
}

/** The files of the bundle that are committed at rev: a Map of name to bytes. Throws when git cannot say. */
function filesAt(git, root, rev, spec) {
  const fixed = fixedPart(spec);
  const wanted = isPattern(spec) ? globRe(spec) : null;
  const rows = String(git(['ls-tree', '-r', '-l', '-z', '--full-tree', rev, ...(fixed ? ['--', fixed] : [])], root)).split('\0');
  const found = new Map();
  for (const row of rows) {
    const [, size, name] = /^100\d{3} blob \S+ +(\d+)\t([^]+)$/.exec(row) ?? []; // no links and no submodules
    if (name && (!wanted || wanted.test(name))) found.set(name, Number(size));
  }
  return found;
}

/**
 * The files of the bundle in a folder: a Map of name to bytes, empty when it is not built, or when the path or a link on the way
 * to it leads out of the folder. A link inside the bundle is not followed. Throws when a folder that is there cannot be read.
 */
export function filesIn(folder, spec) {
  const found = new Map();
  const fixed = fixedPart(spec);
  const wanted = isPattern(spec) ? globRe(spec) : null;
  let top;
  let start;
  try {
    top = fs.realpathSync.native(folder);
    start = fs.realpathSync.native(path.resolve(top, fixed));
  } catch {
    return found; // not built, or the worktree is gone
  }
  if (start !== top && !start.startsWith(top + path.sep)) return found;
  const walk = (at, name) => {
    const stat = fs.lstatSync(at);
    if (stat.isFile() && (!wanted || wanted.test(name))) found.set(name, stat.size);
    if (!stat.isDirectory()) return;
    for (const child of fs.readdirSync(at)) {
      // A pattern such as **/*.js means your files, not what is installed.
      if (child !== '.git' && (child !== 'node_modules' || spec.includes('node_modules'))) walk(path.join(at, child), name ? `${name}/${child}` : child);
    }
  };
  walk(start, fixed);
  return found;
}

/**
 * The bytes of the files, null for no bundle: only empty files and dotfiles, such as dist/.gitkeep and dist/.gitignore. A dotfile
 * that is itself the path (spec) is the bundle.
 */
const total = (files, spec) => {
  const real = [...files].some(([name, bytes]) => bytes > 0 && (name === spec || !path.posix.basename(name).startsWith('.')));
  return real ? [...files.values()].reduce((a, b) => a + b, 0) : null;
};

/**
 * The files that grew most: [{ name, bytes }], the largest first. A name on one side only is compared without the hash a bundler
 * puts in it (index-DiwrgTda.js is index-*.js), so a changed file is not told as a new one.
 */
export function grownFiles(before, after) {
  const key = (name) => (before.has(name) && after.has(name) ? name : name.replace(/([.-])[\w-]{8,}(?=(\.\w+)+$)/, '$1*'));
  const sums = new Map();
  for (const [files, sign] of [[after, 1], [before, -1]]) for (const [name, size] of files) sums.set(key(name), (sums.get(key(name)) ?? 0) + sign * size);
  return [...sums].map(([name, bytes]) => ({ name, bytes })).filter((f) => f.bytes > 0).sort((a, b) => b.bytes - a.bytes);
}

/**
 * The answer: { note } by default, { block } with block true when the bundle is over a limit.
 * @param {{ path: string, maxKb: number, maxGrowthPct: number, build?: string }} s
 * @param {{ before: number|null, after: number|null, grown?: { name: string, bytes: number }[], why?: string }} sizes in bytes; null
 *   when there is no such bundle. why: why there is no size to compare with.
 */
export function answerFor(s, { before, after, grown = [], why = 'the base branch has no such bundle' }, { block = false } = {}) {
  if (after == null) {
    if (s.build) return { note: `bundle-size: nothing checked: BUNDLE_BUILD ran, but there is no ${s.path} after it. Does BUNDLE_PATH name what it writes?` };
    return { note: `bundle-size: not built: no ${s.path} in the task's worktree, so nothing checked. Set BUNDLE_BUILD to the command that builds it` };
  }
  const over = [];
  const compared = before != null && before > 0;
  if (after > s.maxKb * 1024) over.push(`${kb(after)} is over the limit of ${s.maxKb} KB`);
  if (compared) {
    const pct = ((after - before) / before) * 100;
    if (pct > s.maxGrowthPct) over.push(`it grew ${pct.toFixed(1)}% (${kb(before)} to ${kb(after)}), more than ${s.maxGrowthPct}%`);
  }
  const most = (compared ? grown : []).filter((f) => f.name !== s.path).slice(0, SHOWN).map((f) => `${line(f.name.startsWith(`${s.path}/`) ? f.name.slice(s.path.length + 1) : f.name, 60)} +${kb(f.bytes)}`);
  const rest = [...(over.length && most.length ? [`Grew most: ${most.join(', ')}`] : []), ...(compared ? [] : [`Only the limit was checked: ${why}`])];
  if (!over.length) return { note: [`bundle-size: ${s.path} is ${kb(after)}, within the limit${compared ? 's' : ''}`, ...rest].join('. ') };
  const text = [`bundle-size: ${s.path}: ${over.join('; ')}`, ...rest].join('. ');
  return block ? { block: text } : { note: text };
}

// ---- The guard: everything that starts a process. The two parts below are the same text in page-shots.mjs, and a test compares them.

/** Every process below pid (POSIX), parents first. A browser and a dev server can be in groups of their own. */
function below(pid) {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  const rows = String(r.stdout ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (let i = 0; i < found.length; i += 1) found.push(...rows.filter(([, parent]) => parent === found[i]).map(([child]) => child));
  return found.slice(1);
}

const signal = (target) => {
  try {
    process.kill(target, 'SIGKILL');
  } catch {
    // already gone, or no group of its own
  }
};

const hasEnded = (child) => !child.pid || child.exitCode !== null || child.signalCode !== null;

const taskkill = (pid) => spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 }).status === 0;

/**
 * The pids in rows ({ pid, parent, created }) that one of the ended runs ({ pid, from, to }) started. Windows keeps the pid of a
 * parent that has ended and can give it to another process, so only what was created while the run lived is its own.
 */
export const leftBehind = (rows, runs) => rows.filter((p) => runs.some((r) => p.parent === r.pid && p.created >= r.from && p.created <= r.to)).map((p) => p.pid);

/** The living processes whose parent has one of these pids (Windows), or null when Windows did not say. */
export function childrenOf(pids, spawnIt = spawnSync) {
  const list = `Get-CimInstance Win32_Process -ErrorAction Stop -Filter '${pids.map((p) => `ParentProcessId=${p}`).join(' OR ')}' | ForEach-Object { if ($_.CreationDate) { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }; 'end'`;
  const r = spawnIt('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', list], { encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const rows = String(r.stdout ?? '').trim().split(/\r?\n/);
  if (r.status !== 0 || rows.pop() !== 'end') return null;
  return rows.map((l) => l.split(' ').map(Number)).map(([pid, parent, created]) => ({ pid, parent, created }));
}

/**
 * Ends the runs and everything they started: { stuck, unchecked }. Of one that has ended, what is left of its group (POSIX) or what
 * it started itself (Windows); its own pid can be another's by now. stuck: pids that live on. unchecked: Windows did not say.
 * The second argument is for the tests.
 */
export function endAll(runs, { windows = WINDOWS, kill = taskkill, send = signal, under = below, children = childrenOf } = {}) {
  const ended = runs.filter((r) => r.child.pid && hasEnded(r.child));
  for (const { child } of runs.filter((r) => !hasEnded(r.child))) {
    if (windows) kill(child.pid);
    else for (const p of [child.pid, ...under(child.pid)]) [-p, p].forEach((t) => send(t));
  }
  if (!windows) ended.forEach((r) => send(-r.child.pid));
  if (!windows || !ended.length) return { stuck: [], unchecked: false };
  const spans = ended.map((r) => ({ pid: r.child.pid, from: r.from, to: r.to ?? Date.now() }));
  const list = () => children(spans.map((s) => s.pid));
  const rows = list();
  const refused = leftBehind(rows ?? [], spans).filter((p) => !kill(p));
  // A refused one can have ended by itself: ask again. Without an answer it counts as alive.
  const now = refused.length ? list() : [];
  return { stuck: now ? leftBehind(now, spans).filter((p) => refused.includes(p)) : refused, unchecked: !rows };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Is this path in the worktree itself, not behind a link the commit holds? Its folder is made when it is not there. */
export function ownPlace(tree, rel) {
  let at = tree;
  for (const part of rel.split('/').slice(0, -1)) {
    at = path.join(at, part);
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!st) fs.mkdirSync(at);
    else if (!st.isDirectory()) return null; // a file or a link
  }
  const place = path.join(at, rel.split('/').pop());
  return fs.lstatSync(place, { throwIfNoEntry: false }) ? null : place;
}

/** Removes a link and never what it leads to. False when it is still there. rmdir without recursion: a Windows junction that unlink refuses. */
function unlinkOnly(p, io) {
  const there = () => io.lstatSync(p, { throwIfNoEntry: false });
  if (!there()) return true;
  if (!there().isSymbolicLink()) return true; // the app put a folder of its own there
  for (const remove of [io.unlinkSync, io.rmdirSync]) {
    try {
      remove(p);
      break;
    } catch {
      // the next way, or still there below
    }
  }
  return !there();
}

/**
 * Removes a worktree: its links first, so nothing goes through them, then the folder, then git's record of it. Gives null, or
 * { tree, links } with the links that are still there. With one left nothing more is removed: a forced removal by git would go
 * through it and empty the real node_modules.
 */
export function removeTree({ tree, links }, { git, io = fs }) {
  let kept = links;
  try {
    kept = links.filter((p) => !unlinkOnly(p, io));
    if (kept.length) return { tree, links: kept };
    io.rmSync(tree, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    return { tree, links: kept };
  }
  // Twice --force: a worktree git was still making is locked. The folder is gone, so this removes only the record.
  if (git('worktree', 'remove', '--force', '--force', tree).status === 0) return null;
  const list = git('worktree', 'list', '--porcelain');
  const [temp, name] = [path.basename(path.dirname(tree)), path.basename(tree)];
  return list.status === 0 && !list.stdout.includes(`/${temp}/${name}\n`) ? null : { tree, links: [] };
}

/** Starts a process and keeps it in runs. Refuses when the run is over: nothing would end what starts then. */
export function startIn(runs, isOver, cmd, args, opts = {}) {
  if (isOver()) throw new Error('the run is over');
  const from = Date.now();
  const child = spawn(cmd, args, { detached: !WINDOWS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const run = { child, from, to: null, tail: '' };
  runs.push(run);
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (run.tail = `${run.tail}${d}`.slice(-TAIL_CHARS)));
  run.done = new Promise((resolve) => {
    child.on('error', (e) => resolve({ code: null, why: e.message }));
    // Not 'close': a process that was left behind could hold the output open.
    child.on('exit', (code) => {
      run.to = Date.now();
      setTimeout(() => resolve({ code, why: run.tail }), 200);
    });
  });
  return run;
}

/** The guard: builds both sides, each in a worktree of its own, and prints { after, before } as JSON when the worktrees are removed. */
function guard(job) {
  const runs = [];
  const trees = [];
  const result = {};
  let [over, gone] = [false, false];
  const start = (cmd, args, opts) => startIn(runs, () => over, cmd, args, opts);
  const git = (...args) => spawnSync('git', args, { cwd: job.root, encoding: 'utf8', windowsHide: true, timeout: 30_000 });

  /** Every way out: ends all processes, removes the worktrees, then answers. */
  const end = async (more = {}) => {
    if (over) return;
    over = true;
    const { stuck, unchecked } = endAll(runs);
    for (let i = 0; i < 25 && !runs.every((r) => hasEnded(r.child)); i += 1) await wait(200);
    const alive = [...runs.filter((r) => !hasEnded(r.child)).map((r) => r.child.pid), ...stuck];
    const left = trees.map((t) => removeTree(t, { git })).filter(Boolean);
    const leave = () => {
      if (gone && !left.length) fs.rmSync(job.temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      process.exit();
    };
    if (gone) return leave();
    process.stdout.write(JSON.stringify({ ...result, ...more, alive, left, unchecked }), leave);
  };

  /**
   * One side: { files } as [name, bytes] rows, or { failed } with why there are none. null when the guard is ending. Never built
   * in the task's own worktree: files of an earlier build there would count as growth.
   */
  const side = async (name) => {
    const tree = path.join(job.temp, name);
    const links = []; // only those made here: a path the commit has as a link of its own can lead out of the worktree
    trees.push({ tree, links });
    // No hooks: a post-checkout hook of the project could install or change things.
    const added = await start('git', ['-c', `core.hooksPath=${path.join(job.temp, 'no-hooks')}`, 'worktree', 'add', '--detach', tree, job.shas[name]], { cwd: job.root }).done;
    if (over) return null;
    if (added.code !== 0) throw new Error(`git worktree add: ${added.why}`);
    for (const { rel, from } of job.links) {
      const to = ownPlace(tree, rel);
      if (!to) continue;
      fs.symlinkSync(fs.realpathSync(from), to, WINDOWS ? 'junction' : 'dir');
      links.push(to);
    }
    for (const { rel, from } of job.copies) {
      const to = ownPlace(tree, rel);
      if (to) fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    }
    const r = await start(job.build, [], { cwd: tree, shell: true }).done;
    if (over) return null;
    return r.code === 0 ? { files: [...filesIn(tree, job.path)] } : { failed: `ended with exit ${r.code}: ${line(r.why) || 'no output'}` };
  };

  const main = async () => {
    for (const name of ['after', 'before']) {
      const built = await side(name);
      if (over) return undefined;
      result[name] = built;
      if (!built.files?.length) break; // without a bundle of the task there is nothing to compare
    }
    return end();
  };

  setTimeout(() => end({ timedOut: true }), job.limitMs);
  const parentGone = () => {
    gone = true;
    end();
  };
  process.stdout.on('error', parentGone);
  for (const ev of ['end', 'close', 'error']) process.stdin.on(ev, parentGone);
  process.stdin.resume();
  main().catch((e) => end({ error: e?.message ?? String(e) }));
}

/**
 * Starts the guard and gives its answer. It is started by a process that ends at once (--start), and detached: a stopped hook can be
 * ended with every process below it (taskkill /T), and the guard must live on then to clean up. It ends by itself right after.
 */
function runGuarded(job, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SELF, '--start', JSON.stringify(job)], { env, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', 'pipe'] });
    let out = '';
    child.stdio[3].on('error', () => {}); // the guard's stdin, closed when this hook ends. Not child.stdin: Node closes that when the starter ends
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => resolve({ error: e.message }));
    child.on('close', () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve({ error: 'the guard of the run gave no answer' });
      }
    });
  });
}

// ---- The hook -----------------------------------------------------------------------------------------------------

/** A path inside the project as the config names it, or null. */
function inside(entry) {
  const parts = String(entry ?? '').replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  const bad = !parts.length || /^([/\\]|[a-z]:)/i.test(String(entry)) || parts.some((p) => p === '..' || p.toLowerCase() === '.git' || /[*?]/.test(p));
  return bad ? null : parts.join('/');
}

const isKind = (p, kind) => {
  try {
    return kind === 'file' ? fs.lstatSync(p).isFile() : fs.statSync(p).isDirectory();
  } catch {
    return false; // not there
  }
};

/** What of the config's list is there under base: [{ rel, from }]. */
const present = (list, base, kind) =>
  (Array.isArray(list) ? list : [])
    .map(inside)
    .filter(Boolean)
    .map((rel) => ({ rel, from: path.join(base, ...rel.split('/')) }))
    .filter((x) => isKind(x.from, kind));

/**
 * What to do about the worktrees that could not be removed. Those with a link come first, in one sentence with every link in
 * one command: a note is cut at 300 characters, and a second warning would push the second link out of it.
 */
function leftTexts(left = []) {
  const linked = left.filter((t) => t.links?.length);
  const command = `${WINDOWS ? 'cmd /c rmdir' : 'rm'} ${linked.flatMap((t) => t.links).map((l) => `"${l}"`).join(' ')}`;
  return [
    ...(linked.length === 1 ? [`could not remove ${linked[0].tree}, and do not force it: a link in it leads to your real files. First remove only the link: ${command}`] : []),
    ...(linked.length > 1 ? [`could not remove ${linked.length} worktrees. Do not force it: links in them lead to your real files. First remove only the links: ${command}`] : []),
    ...left.filter((t) => !t.links?.length).map(({ tree }) => `could not remove ${tree}: run git worktree remove --force on it`),
  ];
}

/** The default git call: stdout text. */
function gitText(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 1 << 28 });
}

/** Builds both sides with s.build and gives the answer. folder: where the installed packages are linked from. */
async function builtAnswer(s, { folder, base, branch, root, env, git, exec, limitSec, block }) {
  let temp = null;
  let keepTemp = false;
  try {
    const config = readConfig(env, root);
    const runEnv = testEnv(env, root);
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete runEnv[name];
    const after = String(git(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], root)).trim();
    const shas = { after, before: String(git(['merge-base', base, after], root)).trim() };
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-size-')));
    const job = {
      root,
      temp,
      shas,
      build: s.build,
      path: s.path,
      links: present(config.sharedLinks ?? ['node_modules'], folder, 'dir'),
      copies: present(config.worktree?.copyFiles, root, 'file'),
      limitMs: limitSec * 1000,
    };
    const r = await exec(job, runEnv);
    keepTemp = Boolean(r.left?.length);
    const first = [
      ...(r.alive?.length ? [`end process ${r.alive.join(', ')} yourself, it could not be stopped`] : []),
      ...leftTexts(r.left),
      ...(r.unchecked ? ['could not check whether the build left a process running'] : []),
    ];
    const lead = ['bundle-size: ', ...first.map((text) => `${text}. `)].join('');
    const say = (answer) => Object.fromEntries(Object.entries(answer).map(([kind, text]) => [kind, text.replace('bundle-size: ', () => lead)]));
    const stopped = r.timedOut ? `was stopped after ${limitSec} s with everything it started` : null;
    const why = (side) => side?.failed ?? stopped ?? line(r.error ?? 'gave no result');
    if (!r.after?.files) return say({ note: `bundle-size: not built, so nothing checked: BUNDLE_BUILD ${why(r.after)}` });
    const [now, then] = [r.after.files, r.before?.files ?? []].map((files) => new Map(files));
    const none = r.before?.files ? 'the build of the base commit gave no such bundle' : `the build of the base commit ${why(r.before)}`;
    return say(answerFor(s, { before: total(then, s.path), after: total(now, s.path), grown: grownFiles(then, now), why: none }, { block }));
  } catch (err) {
    return { note: `bundle-size: not built, so nothing checked: ${line(err?.message ?? err, 160)}` };
  } finally {
    try {
      if (temp && !keepTemp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file still held for a moment: the system's temp folder is cleaned by the system
    }
  }
}

/**
 * The hook on one payload text: the answer object, or a promise of it when BUNDLE_BUILD has something to build. Never throws.
 * @param {{ input: string, block?: boolean, env?: object, git?: (args: string[], cwd: string) => string, exec?: typeof runGuarded, limitSec?: number, cwd?: string }} o
 */
export function run({ input, block = false, env = process.env, git = gitText, exec = runGuarded, limitSec = LIMIT_SEC, cwd = process.cwd() }) {
  const nothing = (why) => ({ note: `bundle-size: nothing checked: ${why}` });
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return { note: 'bundle-size: stdin was not one JSON object' };
  }
  const branch = e?.task?.branch;
  const base = e?.baseBranch;
  const ref = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');
  if (!ref(branch) || !ref(base)) return { note: 'bundle-size: no usable branch in the payload' };
  const root = e.projectRoot || cwd;
  const s = settingsFrom(env);
  if (/^(\/|[a-z]:)/i.test(s.path) || s.path.split('/').includes('..')) return nothing('BUNDLE_PATH must be a path inside the project');
  let after;
  let before;
  try {
    [after, before] = [branch, base].map((rev) => filesAt(git, root, rev, s.path));
  } catch {
    return nothing('git could not read the files of the branches');
  }
  const answer = (why) => answerFor(s, { before: total(before, s.path), after: total(after, s.path), grown: grownFiles(before, after), why }, { block });
  // With BUNDLE_BUILD a committed file is no sign that the whole bundle is committed: dist/.gitkeep is one too.
  if (total(after, s.path) !== null && !s.build) return answer(`${line(base, 40)} has no such bundle`);
  let folder;
  try {
    folder = worktreeOf(git(['worktree', 'list', '--porcelain'], root), branch);
  } catch {
    return nothing('git could not list the worktrees');
  }
  if (s.build) return builtAnswer(s, { folder: folder && fs.existsSync(folder) ? folder : root, base, branch, root, env, git, exec, limitSec, block });
  try {
    after = folder ? filesIn(folder, s.path) : after;
  } catch (err) {
    return nothing(`the bundle could not be read (${line(err?.code ?? err?.message)})`);
  }
  return answer('the bundle is not committed, and BUNDLE_BUILD is not set');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === '--guard') guard(JSON.parse(process.argv[3]));
  else if (process.argv[2] === '--start') spawn(process.execPath, [SELF, '--guard', process.argv[3]], { detached: true, windowsHide: true, stdio: [3, 'inherit', 'ignore'] }).unref();
  else {
    let input = '';
    process.stdin.on('data', (c) => (input += c));
    process.stdin.on('end', async () => process.stdout.write(`${JSON.stringify(await run({ input, block: process.argv.includes('--block') }))}\n`));
  }
}
