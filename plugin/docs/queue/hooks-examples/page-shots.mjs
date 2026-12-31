// page-shots 1.1.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Takes a picture of the pages you name before and after a task, when the task changed UI files. Before = the commit the task
// started from, after = the last commit of its branch. The pictures land in the task's report folder, in page-shots/, as
// <page>-<width>-before.png and -after.png, with an index.html that shows them side by side. The note has its path: open it in
// your browser. It installs nothing, and it never stops a merge: what is missing or went wrong is a note.
//   PAGE_SHOTS_PAGES    the addresses, with spaces or commas between: http://localhost:3000/ http://localhost:3000/cart
//   PAGE_SHOTS_START    the command that starts your app on that port, such as: npm run dev
//   PAGE_SHOTS_WIDTHS   the widths in pixels (default 1440), such as 1440,390
//   PAGE_SHOTS_FILES    which changed files count as UI, such as web/,*.twig (default: the usual style and template files)
//   PAGE_SHOTS_SEC      the time limit in seconds (default 300, at most 570). The merge waits this long, so keep "timeoutSec"
//                       in the hook's entry above it (enable sets 600). Each start of the app gets 40 % of it.
//   PAGE_SHOTS_ENV      names of variables your app needs although they look like secrets, with commas between.
//
// YOUR FILES ARE LEFT ALONE. Each side runs in a git worktree of its own in the system's temp folder, so uncommitted files are
// neither used nor touched. The folders in `sharedLinks` (node_modules) are linked from the task's worktree, for both sides, and
// the files in `worktree.copyFiles` (.env.local) are copied from the project. Another file git ignores is not there.
//
// THE APP GETS A CLEANED ENVIRONMENT. It is code the task wrote, so what is dropped for a gate command is dropped here:
// variables whose NAME looks like a secret (GITHUB_TOKEN, DB_PASSWORD, AWS_...), and what points to the queue's data. This is
// no sandbox: the app still runs as you.
//
// NOTHING IS LEFT RUNNING. A small guard (this file with --guard) makes the worktrees and starts the app and the browser. It
// ends them all and removes the worktrees when it is done, at the time limit, and also when this hook itself is stopped: it
// notices that by its stdin closing. One limit: a server whose own starter has already ended cannot always be traced. When it
// still answers on the port, the note says so. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_PAGES = 'PAGE_SHOTS_PAGES';
const ENV_START = 'PAGE_SHOTS_START';
const ENV_WIDTHS = 'PAGE_SHOTS_WIDTHS';
const ENV_FILES = 'PAGE_SHOTS_FILES';
const ENV_LIMIT = 'PAGE_SHOTS_SEC';
const ENV_KEEP = 'PAGE_SHOTS_ENV';
const DEFAULT_SEC = 300;
const MAX_SEC = 570;
const START_SHARE = 0.4; // of the limit, for each of the two starts
const HEIGHT = 900;
const TAIL_CHARS = 4000;
const WINDOWS = process.platform === 'win32';
const SELF = fileURLToPath(import.meta.url);
const CLIS = ['node_modules/@playwright/test/cli.js', 'node_modules/playwright/cli.js'];
const UI_FILES = ['*.css', '*.scss', '*.sass', '*.less', '*.html', '*.jsx', '*.tsx', '*.vue', '*.svelte', '*.astro'];
const NOT_UI = /\.(test|spec|stories)\.[^/]+$/i; // of the files UI_FILES names
// The launch error of Playwright itself, from its first word.
export const NO_BROWSER = /^(Error: )?browserType\.launch(PersistentContext)?: \W*(Executable doesn't exist at |Host system is missing dependencies to run browsers|Chromium distribution '[^']*' is not found)/;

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

/** The environment the app gets: the one of a gate command. ENV_KEEP brings back what looks like a secret, never what points to the queue. */
export function testEnv(env, root) {
  const keep = new Set(String(env[ENV_KEEP] ?? '').toUpperCase().split(/[\s,]+/));
  const stores = [env.QUEUE_FOLDER, dataFolder(env, root), '.queue'].filter(Boolean).map((p) => path.resolve(root, p)).filter((p) => p !== path.resolve(root));
  const stays = ([name, value]) => {
    const why = value === undefined ? 'unset' : dropReason(name, value, { storePaths: stores, windows: WINDOWS });
    return why === null || (why === 'secret' && keep.has(name.toUpperCase()));
  };
  return { ...Object.fromEntries(Object.entries(env).filter(stays)), FORCE_COLOR: '0' };
}

/** The time limit in seconds; a bad number counts as unset. */
export function limitFrom(env = {}) {
  const n = Number(env[ENV_LIMIT]);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_SEC) : DEFAULT_SEC;
}

/** The folder where a branch is checked out, from `git worktree list --porcelain`, or null. */
function worktreeOf(listing, branch) {
  for (const part of String(listing).split(/\r?\n\r?\n/)) {
    const lines = part.split(/\r?\n/);
    if (lines.includes(`branch refs/heads/${branch}`)) return lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length) ?? null;
  }
  return null;
}

/**
 * Addresses in a text without what can hold a secret: the user name and password, the query and the hash. An address ends at a
 * space or a ", never at a ', which can be a part of it. The user part goes first and from every address: several can stand
 * together with only a ' and a comma between them.
 */
const bareAddresses = (text) => text.replace(/(https?:\/\/)[^\s/?#"]*@/gi, '$1').replace(/(https?:\/\/[^\s?#"]*)[?#][^\s"]*/gi, '$1');

/** One short line: no colour codes, control characters as spaces, addresses without their query. */
const line = (text, max = 160) =>
  [...bareAddresses(String(text ?? '').replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), ''))]
    .map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127 ? ' ' : c))
    .join('')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, max);

const words = (text) => String(text ?? '').split(/[\s,]+/).filter(Boolean);

/** A pattern as a regular expression: ** is any folders, * and ? stay within one name, "/" at the end is a whole folder. */
function globRe(pattern) {
  const body = pattern.replace(/\*\*\/|\*\*|[*?]|[.+^${}()|[\]\\]/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? `\\${m}`);
  return new RegExp(`^${body}${pattern.endsWith('/') ? '.*' : ''}$`, 'i');
}

/** Did the task change a UI file? A pattern without "/" is a file name in any folder. */
function changedUi(files, patterns) {
  const list = (patterns.length ? patterns : UI_FILES).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, ''));
  const hit = (file) => list.some((p) => globRe(p).test(p.includes('/') ? file : file.split('/').pop()));
  return files.map((f) => String(f).replace(/\\/g, '/')).some((f) => hit(f) && (patterns.length > 0 || !NOT_UI.test(f)));
}

/**
 * The pages: [{ url, path, slug }]. slug names the picture and path names the page in the note; neither is the same for two pages.
 * Both come from the path alone, since a query or a hash can hold a token. Throws on a bad address.
 */
export function pagesFrom(text) {
  const used = new Set();
  const seen = new Map();
  return words(text).map((address, i) => {
    const u = URL.canParse(address) ? new URL(address) : null;
    if (!u || !['http:', 'https:'].includes(u.protocol)) throw new Error(`address ${i + 1} in ${ENV_PAGES} does not start with http:// or https://`);
    const nth = (seen.get(u.pathname) ?? 0) + 1;
    seen.set(u.pathname, nth);
    const base = u.pathname.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 50).replace(/-$/, '') || 'home';
    let slug = base;
    for (let n = 2; used.has(slug); n += 1) slug = `${base}-${n}`;
    used.add(slug);
    return { url: u.href, path: nth > 1 ? `${u.pathname} (${nth})` : u.pathname, slug };
  });
}

function widthsFrom(text) {
  const list = words(text).map(Number);
  if (!list.every((n) => Number.isInteger(n) && n >= 200 && n <= 4000)) throw new Error(`${ENV_WIDTHS} takes whole numbers from 200 to 4000`);
  return list.length ? [...new Set(list)] : [1440];
}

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
 * The task's report folder, or null when the queue does not know one: the round (<id> or <id>-r<N>) with the newest report, else
 * <id>, in the scratchpad the queue saved on the task.
 */
function reportFolder(env, root, id) {
  if (!/^[\w.-]+$/.test(id) || /^\.+$/.test(id)) return null;
  let task;
  try {
    task = JSON.parse(fs.readFileSync(path.join(env.QUEUE_FOLDER ? path.resolve(root, env.QUEUE_FOLDER) : dataFolder(env, root), 'queue.json'), 'utf8')).tasks.find((t) => t?.id === id);
  } catch {
    return null; // the note says that the queue has none
  }
  const scratch = task?.scratchpad || env.QUEUE_SCRATCHPAD;
  if (typeof scratch !== 'string' || !scratch) return null;
  let best = { folder: path.join(path.resolve(root, scratch), id), at: 0 };
  const names = isKind(path.dirname(best.folder), 'dir') ? fs.readdirSync(path.dirname(best.folder)) : [];
  for (const name of names) {
    if (name !== id && !(name.startsWith(`${id}-r`) && /^\d+$/.test(name.slice(id.length + 2)))) continue;
    const folder = path.join(path.dirname(best.folder), name);
    const at = fs.statSync(path.join(folder, 'track-result.md'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (at > best.at) best = { folder, at };
  }
  return best.folder;
}

// ---- The guard: everything that starts a process ------------------------------------------------------------------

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

/** Does something answer on this port? */
export const answers = ({ host, port }) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port, autoSelectFamily: true });
    const done = (yes) => {
      s.destroy();
      resolve(yes);
    };
    s.setTimeout(1000, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });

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

/** The guard: takes both sides and prints { after, before } or why not, as JSON, when nothing it made is left. */
function guard(job) {
  const runs = [];
  const trees = [];
  let [over, gone, appStarted] = [false, false, false];
  const start = (cmd, args, opts) => startIn(runs, () => over, cmd, args, opts);
  const git = (...args) => spawnSync('git', args, { cwd: job.root, encoding: 'utf8', windowsHide: true, timeout: 30_000 });

  /** The first address something answers on, or null. */
  const busy = async () => {
    for (const p of job.ports) if (await answers(p)) return `${p.host}:${p.port}`;
    return null;
  };

  /** Every way out: ends all processes, removes the worktrees, then answers. */
  const end = async (result) => {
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
    // Nothing answered before the app started, so what answers now is most likely a server it left behind.
    let answering = appStarted ? await busy() : null;
    for (let i = 0; i < 10 && answering; i += 1) {
      await wait(200);
      answering = await busy();
    }
    process.stdout.write(JSON.stringify({ ...result, alive, left, answering, unchecked }), leave);
  };

  /** One side: { shots }, { noBrowser }, or { down } with what the app did instead of answering. null when the guard is ending. */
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
    const app = start(job.start, [], { cwd: tree, shell: true });
    appStarted = true;
    let ended = null;
    app.done.then((r) => (ended = r));
    const until = Date.now() + job.startMs;
    let down = null;
    while (!down && !(await Promise.all(job.ports.map(answers))).every(Boolean)) {
      if (over) return null;
      if (ended) down = `ended with exit ${ended.code} before it answered: ${line(ended.why, 100) || 'no output'}`;
      else if (Date.now() > until) down = `did not answer in ${Math.round(job.startMs / 1000)} s and was stopped`;
      else await wait(200);
    }
    if (over) return null; // it can end during the last question to the port
    let result = { down };
    if (!down) {
      const file = path.join(job.temp, `${name}.json`);
      const shot = await start(process.execPath, [SELF, '--shoot', JSON.stringify({ playwright: job.playwright, pages: job.pages, widths: job.widths, dir: job.temp, side: name, file })], { cwd: job.temp }).done;
      if (over) return null;
      if (!fs.existsSync(file)) throw new Error(`the browser run ended with exit ${shot.code}: ${shot.why}`);
      result = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    endAll([app]);
    return result;
  };

  const main = async () => {
    const there = await busy();
    if (there) return end({ busy: there });
    // After first: when the task's own app does not start, there is nothing to compare.
    const after = await side('after');
    if (over) return undefined;
    if (!after.shots) return end({ after });
    for (let i = 0; i < 50 && (await busy()); i += 1) await wait(200);
    const still = await busy();
    if (over) return undefined;
    const before = still ? { down: `could not start: ${still} was still in use` } : await side('before');
    return over ? undefined : end({ after, before });
  };

  setTimeout(() => end({ timedOut: true }), job.limitMs);
  const parentGone = () => {
    gone = true;
    end({});
  };
  process.stdout.on('error', parentGone);
  for (const ev of ['end', 'close', 'error']) process.stdin.on(ev, parentGone);
  process.stdin.resume();
  main().catch((e) => end({ error: e?.message ?? String(e) }));
}

/** The pictures of one side, in a process of its own (--shoot). Writes { shots } or { noBrowser } to file. */
export async function shoot({ playwright, pages, widths, dir, side, file }) {
  const { chromium } = createRequire(path.join(playwright, 'cli.js'))(playwright);
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    if (!NO_BROWSER.test(e?.message ?? '')) throw e;
    fs.writeFileSync(file, JSON.stringify({ noBrowser: true }));
    return;
  }
  const shots = [];
  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: HEIGHT }, ignoreHTTPSErrors: true, reducedMotion: 'reduce' });
    for (const p of pages) {
      const shot = { page: p.path, width };
      const page = await context.newPage();
      try {
        const status = (await page.goto(p.url, { waitUntil: 'load', timeout: 30_000 }))?.status() ?? 200;
        if (status >= 400) shot.status = status;
        else {
          await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {}); // a page that polls is never idle
          const name = `${p.slug}-${width}-${side}.png`;
          await page.screenshot({ path: path.join(dir, name), fullPage: true, animations: 'disabled' });
          shot.file = name;
        }
      } catch (e) {
        shot.error = line(e?.message ?? e, 80);
      }
      shots.push(shot);
      await page.close();
    }
    await context.close();
  }
  await browser.close();
  fs.writeFileSync(file, JSON.stringify({ shots }));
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

/** Of a before picture: the page was not there yet. */
const isNew = (shot) => [404, 410].includes(shot.status);

/** What to say about pages without a picture on one side: a list of sentences. */
function gaps(shots, side) {
  const missing = shots.filter((s) => !s.file);
  const pages = (list, text = () => '') => [...new Set(list.map((s) => `${line(s.page, 40)}${text(s)}`))].join(', ');
  const fresh = missing.filter((s) => side === 'before' && isNew(s));
  const rest = missing.filter((s) => !fresh.includes(s));
  return [
    ...(fresh.length ? [`Only an after picture, the page is new: ${pages(fresh)}`] : []),
    ...(rest.length ? [`${side === 'after' ? 'After' : 'Before'}: ${pages(rest, (s) => ` ${s.status ? `answers ${s.status}` : s.error}`)}`] : []),
  ];
}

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

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.codePointAt(0)};`);

const STYLE = `:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
body { margin: 1.5rem; background: Canvas; color: CanvasText; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; align-items: start; }
figure { margin: 0; }
figcaption { font-weight: 600; }
img { max-width: 100%; border: 1px solid GrayText; }`;

/**
 * The page that shows each page and width with before to the left and after to the right. It loads only the pictures beside
 * it, so it works from disk. said: the sentences of the note about what has no picture.
 */
export function indexHtml({ id, after, before, down, said = [] }) {
  const why = (shot, side) => {
    if (!shot) return side === 'before' && down ? `the app ${down}` : 'not taken';
    if (side === 'before' && isNew(shot)) return 'the page is new';
    return shot.status ? `the page answers ${shot.status}` : shot.error;
  };
  const figure = (shot, side, name) => {
    const src = escapeHtml(shot?.file);
    const body = shot?.file ? `<a href="${src}"><img src="${src}" alt="${escapeHtml(`${name}, ${side}`)}"></a>` : `<p>No picture: ${escapeHtml(why(shot, side))}</p>`;
    return `<figure><figcaption>${side === 'before' ? 'Before' : 'After'}</figcaption>${body}</figure>`;
  };
  const pairs = after.map((shot) => {
    const name = `${shot.page} at ${shot.width} px`;
    const old = before.find((s) => s.page === shot.page && s.width === shot.width);
    return `<section>\n<h2>${escapeHtml(name)}</h2>\n<div class="pair">${figure(old, 'before', name)}${figure(shot, 'after', name)}</div>\n</section>`;
  });
  const title = `${escapeHtml(id)}: before and after`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>
${STYLE}
</style>
</head>
<body>
<h1>${title}</h1>
${said.length ? `<ul>${said.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>\n` : ''}${pairs.join('\n')}
</body>
</html>
`;
}

/** The note for a finished run. Moves its pictures from temp to out, and writes the page that shows them. */
function answerFor(r, { id, temp, out, limitSec }) {
  const first = [
    ...(r.alive?.length ? [`end process ${r.alive.join(', ')} yourself, it could not be stopped`] : []),
    ...leftTexts(r.left),
    ...(r.answering && !r.busy ? [`something still answers at ${r.answering}, most likely a server your app left running: end it yourself`] : []),
    ...(r.unchecked ? ['could not check whether the app left a process running'] : []),
  ];
  const say = (...parts) => [...first, ...parts].join('. ');
  if (r.timedOut) return say(`no pictures: stopped after ${limitSec} s with everything it started. ${ENV_LIMIT} sets the limit (at most ${MAX_SEC})`);
  if (r.error) return say(`no pictures: could not run: ${line(r.error)}`);
  if (r.busy) return say(`no pictures: something already answers at ${r.busy}, and the pictures would be of that. Stop it first`);
  if (r.after?.noBrowser) return say('no pictures: the browsers of Playwright are not installed. Run: npx playwright install');
  if (!r.after?.shots) return say(`no pictures: the app ${r.after?.down ?? 'gave no result'}`);
  const before = r.before?.shots ?? [];
  const files = [...r.after.shots, ...before].filter((s) => s.file).map((s) => s.file);
  if (files.length) fs.mkdirSync(out, { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(temp, f), path.join(out, f));
  const down = r.before?.shots ? null : r.before?.down ?? 'gave no result';
  const said = [...gaps(r.after.shots, 'after'), ...gaps(before, 'before'), ...(down ? [`No before pictures: on the base commit the app ${down}`] : [])];
  if (!files.length) return say('no pictures', ...said);
  const page = path.join(out, 'index.html');
  fs.writeFileSync(page, indexHtml({ id, after: r.after.shots, before, down, said }));
  return say(`${files.length} picture${files.length === 1 ? '' : 's'} in ${page}`, ...said);
}

const gitText = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });

/**
 * The hook on one payload text: { note }. Never throws and never blocks.
 * @param {{ input: string, env?: object, git?: (args: string[], cwd: string) => string, exec?: typeof runGuarded, cwd?: string }} o
 */
export async function run({ input, env = process.env, git = gitText, exec = runGuarded, cwd = process.cwd() }) {
  const note = (text) => ({ note: `page-shots: ${text}` });
  const none = (text) => note(`no pictures: ${text}`);
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return note('stdin was not one JSON object');
  }
  const branch = e?.task?.branch;
  if (typeof branch !== 'string' || !branch) return note('no branch in the payload');
  const files = Array.isArray(e.task.files) ? e.task.files : [];
  if (!files.length) return none('the merge named no changed files');
  const patterns = words(env[ENV_FILES]);
  if (patterns.some((p) => /[{}]/.test(p))) return none(`${ENV_FILES} takes no { }: write each pattern out`);
  if (!changedUi(files, patterns)) return none('the task changed no UI files');
  const unset = [ENV_PAGES, ENV_START].filter((n) => !String(env[n] ?? '').trim());
  if (unset.length) return none(`set ${unset.join(' and ')} where the queue runs`);

  const root = e.projectRoot || cwd;
  let temp = null;
  let keepTemp = false;
  try {
    const pages = pagesFrom(env[ENV_PAGES]);
    const widths = widthsFrom(env[ENV_WIDTHS]);
    let folder;
    let shas;
    try {
      folder = worktreeOf(git(['worktree', 'list', '--porcelain'], root), branch);
      const after = git(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], root).trim();
      shas = { after, before: git(['merge-base', e.baseBranch, after], root).trim() };
    } catch {
      return none('git could not find the worktree or the commits of the task');
    }
    if (!folder || !fs.existsSync(folder)) return none(`${line(branch, 80)} has no worktree`);
    const cli = CLIS.map((f) => path.join(folder, f)).find((f) => fs.existsSync(f));
    if (!cli) return none('Playwright is not installed in this project. Install it with: npm install -D @playwright/test');
    const config = readConfig(env, root);
    const report = reportFolder(env, root, String(e.task.id ?? ''));
    if (!report) return none(`the queue has no report folder for ${line(e.task.id, 40) || 'the task'}`);
    const out = path.join(report, 'page-shots');

    const limitSec = limitFrom(env);
    const runEnv = { ...testEnv(env, root), BROWSER: 'none' }; // many dev servers open your browser without it
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete runEnv[name];
    const ports = [...new Map(pages.map((p) => new URL(p.url)).map((u) => [u.host, { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) }])).values()];
    fs.rmSync(out, { recursive: true, force: true }); // pictures of an earlier run would pass for these
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'page-shots-')));
    const job = {
      root,
      temp,
      shas,
      pages,
      widths,
      ports,
      start: env[ENV_START],
      playwright: path.dirname(cli),
      links: present(config.sharedLinks ?? ['node_modules'], folder, 'dir'),
      copies: present(config.worktree?.copyFiles, root, 'file'),
      limitMs: limitSec * 1000,
      startMs: limitSec * 1000 * START_SHARE,
    };
    const r = await exec(job, runEnv);
    keepTemp = Boolean(r.left?.length);
    return note(answerFor(r, { id: e.task.id, temp, out, limitSec }));
  } catch (err) {
    return none(line(err?.message ?? err));
  } finally {
    try {
      if (temp && !keepTemp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file still held for a moment: the system's temp folder is cleaned by the system
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === '--guard') guard(JSON.parse(process.argv[3]));
  else if (process.argv[2] === '--start') spawn(process.execPath, [SELF, '--guard', process.argv[3]], { detached: true, windowsHide: true, stdio: [3, 'inherit', 'ignore'] }).unref();
  else if (process.argv[2] === '--shoot') await shoot(JSON.parse(process.argv[3]));
  else {
    let input = '';
    process.stdin.on('data', (c) => (input += c));
    process.stdin.on('end', async () => process.stdout.write(`${JSON.stringify(await run({ input }))}\n`));
  }
}
