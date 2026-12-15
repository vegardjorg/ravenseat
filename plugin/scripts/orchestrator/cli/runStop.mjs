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
// (end to end, a real runner tree) and (stopRun itself) tests/orchestrator/lib/__tests__/waitMode.test.ts.
// =============================================================
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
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

/**
 * The command. `argv`: the words after `run` (`stop <id> [--reason <text>]`). Returns the exit code.
 * @param {string[]} argv
 * @param {{ folder?: string, out?: (line: string) => void, err?: (line: string) => void, cli?: string }} [o]
 */
export function cmdRunStop(argv, { folder = folderOf(), out = (l) => console.log(l), err = (l) => console.error(l), cli = 'ravenseat' } = {}) {
  const words = argv[0] === 'stop' ? argv.slice(1) : argv;
  const ri = words.indexOf('--reason');
  const reason = ri >= 0 && words[ri + 1] != null ? String(words[ri + 1]) : null;
  const id = words.find((w, i) => !String(w).startsWith('--') && !(ri >= 0 && i === ri + 1)) ?? null;
  if (!id) {
    err(USAGE);
    return 2;
  }
  const r = W.stopRun({ folder, id, reason: reason ?? 'stopped by ravenseat run stop' });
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
