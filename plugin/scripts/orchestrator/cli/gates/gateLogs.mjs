// =============================================================
// cli/gates/gateLogs.mjs: the gate logs (DEVTEST-LOG-1): each command's full output, by default.
// Owner 12.12: a full gate went red with 0 failed tests and its output was lost, as only --log kept it. Now every run
// writes each command's full output (first runs, reruns, precheck checks) to <dataFolder>/gate-logs/<run id>-<n>.log,
// --log or not; the time log row (`log_files`, the commands still red) and the red closing line name the files.
// Keep rule: the last 20 runs, none older than 7 days (lib/gateLogKeep.js; pruneGateLogs runs it at a run's first log,
// and the shared cleanup, cli/cleanupSweep.mjs, sweeps gate-logs/ with the same rule). The output is redacted before it
// is written. Fail open: a log that cannot be written is no log.
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same files and lines.
//
// Used by: gates.mjs.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { logQuoted } from './output.mjs';

const require = createRequire(import.meta.url);

/**
 * Review M1 (light): before a run's first gate log, the keep rule of lib/gateLogKeep.js (the one cli/cleanupSweep.mjs
 * sweeps with too): files older than 7 days go, and of the rest only the newest runs stay. This run's own files are not
 * written yet, so it keeps one run fewer (reserve 1). Fail open.
 */
export function pruneGateLogs(dir, now = Date.now()) {
  try {
    const GK = require('../../lib/gateLogKeep.js');
    for (const v of GK.verdicts(GK.listGateLogs(dir), { now, reserve: 1 }))
      if (!v.keep) {
        try {
          fs.rmSync(v.file.full, { force: true });
        } catch {
          // error-ignored: removed by the next run
        }
      }
  } catch {
    // error-ignored: housekeeping never changes the run
  }
}

/**
 * The gate logs of one run. `runT0`: when the run was asked for (its id); `cwd()` and `runCwd()`: the gate folder and
 * where the commands run (the clean copy, once it exists), read at each use.
 */
export function makeGateLogs({ runT0, cwd, runCwd }) {
  const runId = `${new Date(runT0).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${process.pid}`;
  const gateLogFiles = new Map(); // command -> the file of its latest run
  let gateLogCount = 0;
  let gateLogDir; // undefined: not asked yet; null: no gate logs in this run
  /**
   * The gate log folder, or null when it would put a file into the tree this run checks: a data folder inside that tree
   * that git does not ignore (a project whose dataFolder is tracked, a test project). An untracked file there would make
   * the run's own tree unclean and show up as a changed file of the precheck. Asked once.
   */
  function gateLogFolder() {
    if (gateLogDir !== undefined) return gateLogDir;
    gateLogDir = null;
    try {
      const dir = path.join(require('../../lib/queueConfig.js').dataFolder(), 'gate-logs');
      const inside = (tree) => {
        const rel = path.relative(tree, dir);
        // Or by the real paths, when one of the two is named through a link (macOS /var is /private/var).
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) || require('../../lib/pathKey.js').inside(dir, tree);
      };
      for (const tree of new Set([cwd(), runCwd()])) {
        if (!inside(tree)) continue;
        // exit 0: ignored. 1: not ignored, 128: not a repo or an error; both leave the logs out.
        const r = spawnSync('git', ['-C', tree, 'check-ignore', '-q', '--no-index', path.join(dir, 'x.log')], { encoding: 'utf8', timeout: 10000, windowsHide: true });
        if (r.status !== 0) return gateLogDir;
      }
      gateLogDir = dir;
    } catch {
      gateLogDir = null; // error-ignored: no gate logs, the run is not affected
    }
    return gateLogDir;
  }
  /** Writes one command run's full output to its own gate log file and gives the path, or null when it cannot. */
  function writeGateLog(command, what, text) {
    try {
      const dir = gateLogFolder();
      if (!dir) return null;
      fs.mkdirSync(dir, { recursive: true });
      if (gateLogCount === 0) pruneGateLogs(dir);
      const file = path.join(dir, `${runId}-${++gateLogCount}.log`);
      // Review M1 (security): redacted before it is written (lib/askBundle.js redact, which also takes the project's own
      // secret literals, lib/secretLiterals.js), as the gate excerpt is (lib/failureSignature.js gateExcerpt): a token a
      // command printed never lands in clear text in gate-logs/. The command line itself is redacted too.
      const { redact } = require('../../lib/askBundle.js');
      const body = `gates ${process.argv.slice(2).join(' ')}\nin ${runCwd()}\n===== ${command} (${what}) =====\n${logQuoted(text)}`;
      fs.writeFileSync(file, redact(body).text);
      gateLogFiles.set(command, file);
      return file;
    } catch {
      return null; // error-ignored: the gate's result never depends on its log
    }
  }
  /** The gate log files of these commands (the latest run of each), for the time log row and the red closing line. */
  function gateLogsOf(commands) {
    return [...new Set(commands.map((c) => gateLogFiles.get(c)).filter(Boolean))];
  }
  return { writeGateLog, gateLogsOf };
}
