// =============================================================
// cli/runStop.mjs: `ravenseat run stop <run-id> [--reason "..."]` (RUN-STOP-1, owner 15.12: "Just stop them. Put into
// code.").
//
// Why: a botched wait-mode run (lib/waitMode.js, a receive on a tip that was about to move) could only be stopped by
// hand (TaskStop of the Bash wrapper, then Stop-Process on the runner), and the hand stop raised a permission dialog.
// A run is a ravenseat object with an id, so ravenseat stops it: lib/waitMode.js stopRun ends the runner's whole process
// tree (taskkill /T /F on Windows, the tree's process groups elsewhere) when lib/pidIdentity.js says the recorded pid is
// still that runner (a reused pid is never killed), and writes the done file { exit: "stopped", reason }, so the key is
// free, `status --runs` shows it as stopped and a `--wait` on it returns at once.
//
// Exit codes: 0 stopped, or already finished or lost (one line); 1 an unknown id (the live runs are listed) or a run
// that has no pid yet; 2 usage. Only the run's own tree is touched, never a process by name.
//
// No queue.mjs context (cli/context.mjs): this file only reads the data folder, so it also runs on its own
// (`node cli/runStop.mjs stop <id>`, the end-to-end test). Tested in tests/orchestrator/__tests__/receiveChecks.test.ts
// (end to end, a real runner tree, and the real trackHere in a temp repo's linked worktree), (stopRun itself)
// tests/orchestrator/lib/__tests__/waitMode.test.ts and (who may stop what, trackHere with a fake git)
// tests/orchestrator/lib/__tests__/runStopCli.test.ts.
// =============================================================
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const W = require('../lib/waitMode.js');

const USAGE = 'Usage: ravenseat run stop <run-id> [--reason "<why>"]';

/** The data folder's runs folder (lib/queueConfig.js dataFolder; the temp folder when there is no config). */
function folderOf() {
  let data = null;
  try {
    data = require('../lib/queueConfig.js').dataFolder();
  } catch {
    // error-ignored: the runs in the temp folder (lib/waitMode.js runsFolder)
  }
  return W.runsFolder(data);
}

/** One git call in `cwd`: its trimmed stdout, or throws. A time limit, so a hung git never holds the stop (security#3 L3). */
const gitIn = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5000 }).trim();

/** Is `dir` (or a folder above it) a linked worktree by its `.git` file (a main tree has a `.git` folder)? No git call. */
function linkedByFile(dir, { exists = fs.existsSync, stat = fs.statSync } = {}) {
  let d = path.resolve(dir);
  for (;;) {
    const g = path.join(d, '.git');
    try {
      if (exists(g)) return stat(g).isFile();
    } catch {
      return false;
    }
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

/**
 * The track this call comes from, read from git in `cwd` only (never QUEUE_ROOT or CLAUDE_PROJECT_DIR, which a caller can
 * set; KS-S26, review security#3 L1): null in the main tree or outside git; in a linked worktree (its git dir lies under
 * `<common>/worktrees/`) { id, tree } on a queue branch (<branchPrefix><id>), else { id: null, tree }: a worktree on
 * another branch (an agent's worktree before prepare-track) is still a track, held to its own tree's runs. Fails closed:
 * when git cannot answer (an error, its 5 s limit) in a folder whose `.git` is a file, it is a track with no id.
 * Computed here, not read from context.mjs, so the stand-alone call (`node cli/runStop.mjs`) is held to the same rule.
 * @param {{ cwd?: string, git?: (args: string[], cwd: string) => string, prefix?: string|null,
 *   linked?: (dir: string) => boolean }} [o] the tests pass git and linked (no process)
 * @returns {{ id: string|null, tree: string } | null}
 */
export function trackHere({ cwd = process.cwd(), git = gitIn, prefix = null, linked = linkedByFile } = {}) {
  let out;
  try {
    out = git(['rev-parse', '--absolute-git-dir', '--show-toplevel', '--abbrev-ref', 'HEAD'], cwd).split(/\r?\n/).map((l) => l.trim());
  } catch {
    return linked(cwd) ? { id: null, tree: path.resolve(cwd) } : null;
  }
  const [gitDir, top, branch] = out;
  if (!gitDir || !top) return linked(cwd) ? { id: null, tree: path.resolve(cwd) } : null;
  // A linked worktree's git dir is <common git dir>/worktrees/<name>; the main tree's is the .git folder itself.
  const gd = path.resolve(gitDir);
  if (path.basename(gd).toLowerCase() === '.git' || path.basename(path.dirname(gd)).toLowerCase() !== 'worktrees') return null;
  let pre = prefix;
  if (pre == null) {
    try {
      pre = require('../lib/queueConfig.js').config().branchPrefix ?? 'queue/';
    } catch {
      pre = 'queue/'; // error-ignored: the default prefix
    }
  }
  const tree = path.resolve(top);
  return branch && branch.startsWith(pre) && branch !== pre ? { id: branch.slice(pre.length), tree } : { id: null, tree };
}

/** How a refusal names the calling track: its id, or its worktree when the branch names none. */
const trackName = (track) => (track?.id ? `track ${track.id}` : `the track in ${track?.tree ?? '?'}`);

/**
 * Whether a run belongs to `track` (RUN-STOP-1 r2, security review M1): its arguments name the track (a receive of it),
 * or it gates the track's own worktree (a gates run started there). A merge run is never a track's: it works in the main
 * tree, and only the orchestrator merges. Pure (samePath reads the real path of an existing folder).
 * @param {object|null|undefined} meta the run's meta file
 * @param {{ id: string, tree?: string|null }} track
 */
export function runOfTrack(meta, track) {
  if (!meta || (!track?.id && !track?.tree)) return false;
  if (meta.command === 'merge') return false;
  if (track.id && Array.isArray(meta.args) && meta.args.some((a) => String(a) === track.id)) return true;
  const where = meta.keyCwd ?? meta.cwd;
  if (!where || !track.tree) return false;
  try {
    return require('../lib/projectRoot.js').samePath(String(where), track.tree);
  } catch {
    return false;
  }
}

/**
 * The command. `argv`: the words after `run` (`stop <id> [--reason <text>]`). Returns the exit code.
 * `track`: the calling track ({ id, tree }, trackHere; id null in a linked worktree off a queue branch) or null for the
 * main tree. From a track only that track's own runs
 * (runOfTrack) can be stopped, and a refusal lists only its own live runs, never another track's or the orchestrator's.
 * `stop` is lib/waitMode.js stopRun (a unit test passes a spy).
 * @param {string[]} argv
 * @param {{ folder?: string, out?: (line: string) => void, err?: (line: string) => void, cli?: string,
 *   track?: { id: string|null, tree?: string|null } | null, stop?: typeof W.stopRun }} [o]
 */
export function cmdRunStop(argv, { folder = folderOf(), out = (l) => console.log(l), err = (l) => console.error(l), cli = 'ravenseat', track = trackHere(), stop = W.stopRun } = {}) {
  const words = argv[0] === 'stop' ? argv.slice(1) : argv;
  const ri = words.indexOf('--reason');
  const reason = ri >= 0 && words[ri + 1] != null ? String(words[ri + 1]) : null;
  const id = words.find((w, i) => !String(w).startsWith('--') && !(ri >= 0 && i === ri + 1)) ?? null;
  if (!id) {
    err(USAGE);
    return 2;
  }
  if (track) {
    const s = /^[a-z]+-[a-z0-9]+$/.test(String(id)) ? W.runState(folder, id) : { missing: true };
    if (!s.missing && !runOfTrack(s.meta, track)) {
      err(`ravenseat: run ${id} is not a run of ${trackName(track)}; a track stops only its own runs (the orchestrator stops the others). Nothing was killed.`);
      return 1;
    }
    if (s.missing) {
      const own = W.liveRuns(folder).filter((x) => runOfTrack(x.meta, track));
      err(`ravenseat: no run ${id} of ${trackName(track)}.`);
      err(own.length ? `Live runs of ${trackName(track)}:\n${own.map((x) => `  ${x.id}  ${x.what}`).join('\n')}` : `No run of ${trackName(track)} is live.`);
      return 1;
    }
  }
  const r = stop({ folder, id, reason: reason ?? 'stopped by ravenseat run stop' });
  if (r.stopped) {
    out(`STOPPED run ${id} (${r.meta?.what ?? id}): its process tree (runner pid ${r.pid}) was ended; the key is free.`);
    return 0;
  }
  if (r.already === 'lost') {
    out(`Run ${id} is already gone (its process ended without a result, or its pid now belongs to another process); nothing was killed.`);
    return 0;
  }
  if (r.already) {
    out(`Run ${id} has already ${r.already === 'stopped' ? 'been stopped' : `finished (exit ${r.exit})`}; nothing to stop.`);
    return 0;
  }
  if (r.survived) { err('ravenseat: run ' + id + ' still runs after the stop (runner pid ' + r.pid + '); it is not marked stopped and its key stays held. Run the stop again, or end pid ' + r.pid + ' by hand.'); return 1; }
  if (r.starting) {
    err(`Run ${id} is still starting (no runner pid yet); run ${cli} run stop ${id} again in a few seconds.`);
    return 1;
  }
  const live = W.liveRuns(folder);
  err(`ravenseat: no run ${id} in ${folder}.`);
  err(live.length ? `Live runs:\n${live.map((x) => `  ${x.id}  ${x.what}`).join('\n')}` : 'No run is live.');
  return 1;
}

/**
 * The queue.mjs dispatch for `ravenseat run stop ...`: reads the words and the CLI name from cli/context.mjs (already
 * loaded by queue.mjs) and exits with cmdRunStop's code.
 */
export async function cmdRunStopDispatch() {
  const { a, CLI } = await import('./context.mjs');
  process.exit(cmdRunStop(a.slice(1), { cli: CLI }));
}

const isMain = (() => {
  try {
    return path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (isMain) process.exit(cmdRunStop(process.argv.slice(2)));
