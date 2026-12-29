// =============================================================
// projectRoot.js: finds the project the queue works on, independent of where the scripts themselves live.
//
// Two install modes:
//   - Vendored (install.mjs): the scripts live in <project>/scripts/orchestrator/. The project is two folders up, and
//     queue.config.json lies there. This was the only mode before, and it behaves exactly as before.
//   - Plugin: the scripts live in Claude Code's plugin folder, far away from the project. The project is found from the
//     working directory (cwd) instead, or from RAVENSEAT_PROJECT_DIR (host-neutral, HN-7) or CLAUDE_PROJECT_DIR, which
//     Claude Code sets for hooks.
//
// Two roots are returned:
//   - main: the main tree, where the queue data and queue.config.json live. The same for every worktree of the repo,
//     otherwise each track would get its own empty queue.
//   - tree: the tree we run in. In a worktree (a track) this is the worktree, otherwise the main tree.
//
// The main tree is found with plain file reads (no `git` process), because hooks run on every tool call and must be fast.
// A worktree has a FILE named .git with "gitdir: <main>/.git/worktrees/<name>"; that folder has a file `commondir`
// pointing to <main>/.git.
//
// Order for main: QUEUE_ROOT (tests, backup scripts) -> vendored location -> cwd -> RAVENSEAT_PROJECT_DIR ->
// CLAUDE_PROJECT_DIR -> vendored
// location even without queue.config.json (old behaviour as the last fallback).
// =============================================================
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const WORKTREE_PART = `${path.sep}.claude${path.sep}worktrees${path.sep}`;

/** The long, real form of a path when it exists (a short 8.3 Windows name such as RUNNER~1 becomes the full name), else
 *  the path as written. */
function realOrSelf(p, realpath) {
  try {
    return path.resolve(realpath(p));
  } catch {
    return path.resolve(p);
  }
}

/**
 * Compares two paths; case-insensitive on Windows, where C:\X and c:\x are the same folder. Existing paths are compared
 * in their real form: git writes the long path into a worktree's .git file, while TEMP (and so QUEUE_ROOT) can hold the
 * short 8.3 name, and the two must still count as one folder.
 * @param {{ realpath?: (p: string) => string }} [o] realpath can be replaced in tests
 */
function samePath(a, b, platform = process.platform, o = {}) {
  const realpath = o.realpath ?? fs.realpathSync.native;
  const x = realOrSelf(a, realpath);
  const y = realOrSelf(b, realpath);
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * The start guard of a script that is also imported: was the module at `url` (its import.meta.url) started as the
 * process's own script? Node gives import.meta.url in its real form and argv[1] as it was typed, so a script started
 * through a folder link (macOS /var is /private/var) once exited 0 and did nothing; samePath compares the real paths.
 * @param {string} url
 * @param {string} [script]
 */
function startedAs(url, script = process.argv[1]) {
  return Boolean(script) && samePath(script, fileURLToPath(url));
}

/**
 * The nearest git work tree at or above `start`: { top, main } or null when `start` is not inside a git repo.
 * `top` is the folder that holds .git; `main` is the main tree (the same as `top` unless `top` is a linked worktree).
 * @param {string} start
 * @param {{ fs?: typeof fs }} [o] fs can be replaced in tests
 */
function gitTree(start, o = {}) {
  const f = o.fs ?? fs;
  let dir = path.resolve(start);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try {
      stat = f.statSync(dotGit);
    } catch {
      /* no .git here, go up */
    }
    if (stat?.isDirectory()) return { top: dir, main: dir };
    if (stat?.isFile()) return { top: dir, main: mainFromGitFile(dir, dotGit, f) };
    const up = path.dirname(dir);
    if (up === dir) return null; // reached the drive root
    dir = up;
  }
}

/**
 * The main tree for a .git FILE (linked worktree or submodule). For a worktree, gitdir/commondir points to the shared
 * <main>/.git, whose parent folder is the main tree. A submodule has no commondir and counts as its own main tree.
 */
function mainFromGitFile(top, dotGit, f) {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(f.readFileSync(dotGit, 'utf8'));
    if (!m) return top;
    const gitdir = path.resolve(top, m[1]); // gitdir may be relative (worktree.useRelativePaths)
    const common = path.resolve(gitdir, f.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim());
    return path.basename(common) === '.git' ? path.dirname(common) : top;
  } catch {
    return top; // no commondir: a submodule, or a broken worktree; use the folder itself
  }
}

/** HN-7: the variables that name the project folder, in the order they are read (host-neutral name first). */
const PROJECT_DIR_VARS = ['RAVENSEAT_PROJECT_DIR', 'CLAUDE_PROJECT_DIR'];

/**
 * The project folders the environment names, in PROJECT_DIR_VARS order; an empty, blank or non-string value is left out,
 * so it falls back to the next name. Pure.
 * @param {Record<string, unknown>} [env]
 * @returns {string[]}
 */
function projectDirs(env = process.env) {
  return PROJECT_DIR_VARS.map((k) => env?.[k]).filter((v) => typeof v === 'string' && v.trim() !== '');
}

/**
 * PROJ-DIR-1: the one line for a RAVENSEAT_PROJECT_DIR that names another git repo than the project in use (the folder you
 * stand in wins over the variable, so the queue of the wrong project can be the one that changes). null: nothing to say,
 * which is also the answer for a blank value, a folder that does not exist and a folder outside git. CLAUDE_PROJECT_DIR is
 * set by the app and never gives a line.
 * @param {{ env?: Record<string, string | undefined>, used?: string, fs?: typeof fs }} [o] used = the main tree in use
 * @returns {string | null}
 */
function projectDirNote(o = {}) {
  const f = o.fs ?? fs;
  const dir = (o.env ?? process.env).RAVENSEAT_PROJECT_DIR;
  if (typeof dir !== 'string' || !dir.trim() || !f.existsSync(dir)) return null;
  const named = gitTree(dir, { fs: f })?.main;
  const used = o.used ?? roots().main;
  if (!named || samePath(named, gitTree(used, { fs: f })?.main ?? used)) return null;
  return `NOTE: ravenseat works on ${used}, not on ${named}, which RAVENSEAT_PROJECT_DIR names. For that project, run the command in its folder.`;
}

/**
 * Finds main and tree (see the top of the file).
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, scriptDir?: string, fs?: typeof fs, platform?: string }} [o]
 *   scriptDir = the folder of the orchestrator scripts (default: the folder above lib/). Everything can be replaced in tests.
 * @returns {{ main: string, tree: string, mode: 'env' | 'vendored' | 'cwd' | 'project-dir' | 'fallback' }}
 */
function resolveRoots(o = {}) {
  const f = o.fs ?? fs;
  const env = o.env ?? process.env;
  const cwd = path.resolve(o.cwd ?? process.cwd());
  const platform = o.platform ?? process.platform;
  const scriptDir = path.resolve(o.scriptDir ?? path.join(__dirname, '..'));
  const here = gitTree(cwd, { fs: f });
  // tree = the work tree of cwd when it belongs to the same repo as main, otherwise main itself.
  // In the main checkout tree is main's own text: callers ask "a linked worktree?" with tree !== main, and QUEUE_ROOT can
  // name the same folder through a link (macOS /var is /private/var).
  const treeFor = (main) => (here && here.top !== here.main && samePath(here.main, main, platform) ? here.top : main);

  if (env.QUEUE_ROOT) {
    const main = path.resolve(env.QUEUE_ROOT);
    return { main, tree: treeFor(main), mode: 'env' };
  }

  // Vendored: <project>/scripts/orchestrator/. The tree is where the script lives (also a worktree's own copy), as before.
  const legacyTree = path.resolve(scriptDir, '..', '..');
  const legacyMain = legacyTree.split(WORKTREE_PART)[0];
  // GQ-1 2b: only <project>/scripts/orchestrator or <project>/.claude/worktrees/<name>/scripts/orchestrator is vendored. A
  // plugin checkout in a worktree (<wt>/plugin/scripts/orchestrator) is not, and a run in another project with its own
  // queue.config.json works on that project: neither may share the main project's store or lock by accident.
  // GQ-1-r1: the worktree -> main mapping holds only for a real git worktree of that main tree (its .git file points to
  // <main>/.git through commondir), never for a plain folder that merely sits under .claude/worktrees.
  const rest = legacyTree.slice(legacyMain.length + WORKTREE_PART.length);
  const inWorktreeShape = legacyTree !== legacyMain && rest.length > 0 && !rest.includes(path.sep);
  const realWorktree = inWorktreeShape && samePath(gitTree(legacyTree, { fs: f })?.main ?? legacyTree, legacyMain, platform);
  const vendoredShape = legacyTree === legacyMain || realWorktree;
  const otherProject = here && !samePath(here.main, legacyMain, platform) && configHome(here.main, { fs: f }).exists;
  if (vendoredShape && !otherProject && configHome(legacyMain, { fs: f }).exists) {
    return { main: legacyMain, tree: legacyTree, mode: 'vendored' };
  }

  if (here) return { main: here.main, tree: here.top, mode: 'cwd' };

  // HN-7: the host-neutral RAVENSEAT_PROJECT_DIR first, then CLAUDE_PROJECT_DIR. Each must name a folder inside a git
  // repo, as before; one that does not (or is empty) is skipped, never taken as the root.
  for (const dir of projectDirs(env)) {
    const project = gitTree(dir, { fs: f });
    if (project) return { main: project.main, tree: project.main, mode: 'project-dir' };
  }

  // The last fallback is where the scripts live. Only a vendored-shaped copy maps to the main tree above it; a plugin
  // checkout inside a worktree (<wt>/plugin) stays itself, as it does in the main tree, so a folder outside git is never
  // taken for the main project (noProjectFolder sees the plugin folder and refuses to write).
  if (!vendoredShape) return { main: legacyTree, tree: legacyTree, mode: 'fallback' };
  return { main: legacyMain, tree: legacyTree, mode: 'fallback' };
}

function exists(f, filePath) {
  try {
    return f.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Outside a git repo the last fallback is where the scripts live. In a plugin install that is the plugin's own folder, and
 * nothing may be written there: it is shared by all projects and replaced on an update. Vendored scripts live in the project.
 * @param {{ mode: string, main: string }} r  what resolveRoots returned
 */
function noProjectFolder(r = roots(), o = {}) {
  return r.mode === 'fallback' && exists(o.fs ?? fs, path.join(r.main, '.claude-plugin', 'plugin.json'));
}

let buffer = null;
let bufferKey = null;

/**
 * resolveRoots() for this process, computed once (cwd and the environment do not change while a script runs). Kept
 * per QUEUE_ROOT, RAVENSEAT_PROJECT_DIR, CLAUDE_PROJECT_DIR and cwd: test files that share a worker (isolate: false) set
 * their own (P1).
 */
function roots() {
  const e = process.env;
  const key = `${e.QUEUE_ROOT ?? ''}\0${e.RAVENSEAT_PROJECT_DIR ?? ''}\0${e.CLAUDE_PROJECT_DIR ?? ''}\0${process.cwd()}`;
  if (!buffer || bufferKey !== key) (buffer = resolveRoots()), (bufferKey = key);
  return buffer;
}

/** The variables that point the queue somewhere explicitly (tests and scripts). Other QUEUE_* names do not count. */
const QUEUE_VARIABLES = [
  'QUEUE_ROOT', 'QUEUE_FOLDER', 'QUEUE_FILE', 'QUEUE_CONFIG', 'QUEUE_TIME_LOG', 'QUEUE_GIT', 'QUEUE_SCRATCHPAD',
  'QUEUE_TRANSCRIPTS', 'QUEUE_PLAN_BACKUP', 'QUEUE_PLAN_SOURCE_ROOT', 'QUEUE_INDEX_FILE', 'QUEUE_DOC_ROOT',
  'QUEUE_SKILLS', 'QUEUE_HOOKS', 'QUEUE_SESSION',
];

/** IN-5: the one root folder a project may keep Ravenseat's files in (opt-in, `ravenseat setup --root .ravenseat`). */
const ROOT_FOLDER = '.ravenseat';
/**
 * The CLAUDE.md line that imports the rules for this project's layout: @CLAUDE.queue.md, or @.ravenseat/CLAUDE.queue.md
 * (Claude Code resolves it relative to CLAUDE.md). Only this one counts (review L1): the other layout's line loads a
 * file that is not there, so counting it would hide a missing import. Setup and doctor read it.
 * @param {string} main the main tree
 */
function importLine(main, o = {}) {
  return `@${path.relative(main, configHome(main, o).rulesFile).split(path.sep).join('/')}`;
}

/**
 * IN-5 item 6: WHERE the project's Ravenseat files live. The one place that decides; every reader (the config file, the
 * hooks' first test, the rules file, the docs folder) asks this instead of joining its own path.
 *   root layout (today, the default): <main>/queue.config.json, <main>/CLAUDE.queue.md, <main>/docs/queue/
 *   folder layout (opt-in):           <main>/.ravenseat/queue.config.json, .ravenseat/CLAUDE.queue.md, .ravenseat/queue/
 * The folder layout counts only when its config exists and the root one does not, so an existing project never
 * changes; with both, the root one wins and `both` is true (doctor WARNs). Plain file reads, no git: hooks call it.
 * Friction: opt-in, nothing changes for existing projects, 0 tokens.
 * @param {string} main the main tree
 * @param {{ fs?: typeof fs }} [o]
 * @returns {{ layout: 'root'|'folder', dir: string, configFile: string, rulesFile: string, docsDir: string, exists: boolean, both: boolean }}
 */
function configHome(main, o = {}) {
  const f = o.fs ?? fs;
  const atRoot = path.join(main, 'queue.config.json');
  const inFolder = path.join(main, ROOT_FOLDER, 'queue.config.json');
  const rootHas = exists(f, atRoot);
  const folderHas = exists(f, inFolder);
  const folder = !rootHas && folderHas;
  const dir = folder ? path.join(main, ROOT_FOLDER) : main;
  return {
    layout: folder ? 'folder' : 'root',
    dir,
    configFile: folder ? inFolder : atRoot,
    rulesFile: path.join(dir, 'CLAUDE.queue.md'),
    docsDir: folder ? path.join(dir, 'queue') : path.join(main, 'docs', 'queue'),
    exists: rootHas || folderHas,
    both: rootHas && folderHas,
  };
}

/**
 * Does this project use the queue? True when queue.config.json lies in the main tree (or in its .ravenseat/ folder,
 * configHome), or when one of QUEUE_VARIABLES is
 * set (tests and scripts that point the queue somewhere explicitly). The hooks ask this first and exit at once when it
 * is false: a plugin's hooks run in EVERY project the user opens, and must cost nothing where the queue is not set up.
 * @param {{ env?: NodeJS.ProcessEnv, main?: string, fs?: typeof fs }} [o]
 */
function queueActive(o = {}) {
  const env = o.env ?? process.env;
  if (QUEUE_VARIABLES.some((k) => env[k])) return true;
  return configHome(o.main ?? roots().main, { fs: o.fs }).exists;
}

/** The default data folder (queueConfig.js STANDARD.dataFolder), kept here so a hook need not load queueConfig.js. */
const DEFAULT_DATA_FOLDER = 'scripts/.queue';

/**
 * U3 (audit 12.12 P1-1): queueActive AND a queue.json in the data folder. The hooks whose only work is the queue itself
 * (owner-first, prompt-shape, the read guard) ask this and exit before loading anything else: a project set up but with
 * no queue yet pays one stat and one small JSON read per tool call. The data folder is read from the config file
 * directly (dataFolder, else the default); QUEUE_FOLDER wins. An unreadable config counts as a queue (the hooks run as
 * before), and so does any QUEUE_* variable (tests and scripts point the queue somewhere explicitly).
 * @param {{ env?: NodeJS.ProcessEnv, main?: string, fs?: typeof fs }} [o]
 */
function hasQueue(o = {}) {
  const env = o.env ?? process.env;
  if (QUEUE_VARIABLES.some((k) => env[k])) return true;
  const f = o.fs ?? fs;
  const main = o.main ?? roots().main;
  const home = configHome(main, { fs: f });
  if (!home.exists) return false;
  let folder = DEFAULT_DATA_FOLDER;
  try {
    const own = JSON.parse(String(f.readFileSync(home.configFile, 'utf8')).replace(/^\uFEFF/, ''));
    if (own && typeof own.dataFolder === 'string' && own.dataFolder) folder = own.dataFolder;
  } catch {
    return true; // an unreadable config: the hooks decide as before
  }
  return exists(f, path.resolve(main, folder, 'queue.json'));
}

/**
 * The command to write in hints, missions and handover notes: `ravenseat` in a plugin install (bin/ravenseat is on PATH), and
 * `node scripts/orchestrator/ravenseat.mjs` in a vendored install, where nothing is on PATH. With `fromWorktree`, the vendored
 * form points at the main tree's copy, for commands a track runs inside its worktree.
 * @param {{ fromWorktree?: boolean, mode?: string }} [o]
 */
function cliCommand(o = {}) {
  if ((o.mode ?? roots().mode) !== 'vendored') return CLI_NAME;
  return o.fromWorktree ? 'node <mainTree>/scripts/orchestrator/ravenseat.mjs' : 'node scripts/orchestrator/ravenseat.mjs';
}

/** The plugin's name in .claude-plugin/plugin.json: the prefix of its skills (/ravenseat:queue) and agents (ravenseat:track). */
const { CLI_NAME, PLUGIN_NAME, bareAgentType } = require('./productNames.js');

/**
 * The subagent_type to start an agent with. A plugin's agents are named `<plugin>:<agent>` (ravenseat:track); a vendored
 * install has them in .claude/agents/ under the bare name. Names that already have a prefix are left alone.
 * @param {string} name  bare agent name, e.g. "track" or "reviewer"
 * @param {{ mode?: string }} [o]
 */
function agentRef(name, o = {}) {
  if (!name || String(name).includes(':') || (o.mode ?? roots().mode) === 'vendored') return name;
  return `${PLUGIN_NAME}:${name}`;
}

module.exports = {
  projectDirNote,
  resolveRoots,
  roots,
  noProjectFolder,
  queueActive,
  hasQueue,
  configHome,
  ROOT_FOLDER,
  importLine,
  cliCommand,
  agentRef,
  bareAgentType,
  PLUGIN_NAME,
  gitTree,
  samePath,
  startedAs,
  PROJECT_DIR_VARS,
  projectDirs,
};
