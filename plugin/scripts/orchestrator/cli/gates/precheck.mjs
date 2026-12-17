// =============================================================
// cli/gates/precheck.mjs: `gates --precheck`: the cheapest checks on the changed files first, stop at the first red one
// (lib/gatePrecheck.js), and the changed files against the base branch that it (and a file rerun's FLK-2 line) reads.
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output and exit codes.
//
// Used by: gates.mjs.
// =============================================================

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { lines, logQuoted } from './output.mjs';

const require = createRequire(import.meta.url);

/**
 * The changed files against the base branch, relative to the gate folder: committed since the fork point (merge-base
 * of HEAD and the base), staged, unstaged and untracked (not ignored). Deleted files are left out (nothing to check).
 * --track-base/--track-tip (the merge step's arguments, lib/trackDiff.js) give a merged track's own diff instead.
 * `git(...a)`: git in the gate folder `cwd` (stdout or null); `option(name)`: a command line option's value.
 * Returns { base, files } or { error }.
 */
export function changedFiles({ git, cwd, K, option }) {
  const wanted = option('--base') || K.baseBranch;
  const candidates = [wanted, `${K.remote}/${wanted}`];
  const ref = candidates.find((c) => git('rev-parse', '--verify', '--quiet', `${c}^{commit}`) != null);
  if (!ref) return { error: `the base branch ${wanted} was not found (also not ${K.remote}/${wanted}); use --base <ref>` };
  const fork = (git('merge-base', 'HEAD', ref) || '').trim();
  if (!fork) return { error: `no merge base between HEAD and ${ref}` };
  const tracked = git('diff', '--name-only', '--relative', '--diff-filter=d', fork);
  const untracked = git('ls-files', '--others', '--exclude-standard');
  if (tracked == null || untracked == null) return { error: 'git diff failed in the gate folder' };
  let files = [...new Set([...lines(tracked), ...lines(untracked)])];
  const trackBase = option('--track-base');
  if (trackBase) {
    const own = require('../../lib/trackDiff.js').trackChangedFiles({
      git: (...a) => git(...a),
      trackBase,
      trackTip: option('--track-tip'),
      changed: files,
    });
    if (own == null) return { error: `git diff ${trackBase}... failed` };
    files = lines(own.join('\n'));
  }
  return { base: ref, files: files.filter((f) => fs.existsSync(path.join(cwd, f))).sort() };
}

/**
 * --precheck. Exit 0 green (or nothing to check), 1 red, 3 a check over its time budget, 2 setup error.
 * `changed()`: changedFiles of this run; `runShell`, `writeGateLog`, `logRun`: the run's own (gates.mjs).
 */
export async function precheckMode({ args, cwd, K, logFile, changed, runShell, writeGateLog, logRun }) {
  // The gate log files of the precheck commands that were not green, for the row and the red line.
  const precheckRedLogs = [];
  /** One precheck command: runShell, and the output in its gate log file and the --log file. */
  const runCommand = async (command, { timeoutMs }) => {
    const r = await runShell(command, { timeoutMs });
    const own = writeGateLog(command, `exit ${r.status ?? 'unknown'}${r.timedOut ? ', timeout' : ''}`, r.out);
    if (own && (r.status !== 0 || r.timedOut)) precheckRedLogs.push(own);
    if (logFile) fs.appendFileSync(logFile, `\n===== ${command} (exit ${r.status ?? 'unknown'}${r.timedOut ? ', timeout' : ''}) =====\n${logQuoted(r.out)}`);
    return r;
  };
  const P = require('../../lib/gatePrecheck.js');
  const json = args.includes('--json');
  const exists = (rel) => fs.existsSync(path.join(cwd, rel)) || fs.existsSync(path.join(K.root, rel));
  const checks = P.checksFrom(K.gates, exists);
  const ch = changed();
  if (ch.error) {
    if (json) console.log(JSON.stringify({ ok: false, status: 'ERROR', error: ch.error }));
    else console.error(`precheck: ${ch.error}`);
    return 2;
  }
  if (logFile) fs.writeFileSync(logFile, `gates --precheck in ${cwd} against ${ch.base}\n${ch.files.join('\n')}\n`);
  const t0 = Date.now();
  const r = await P.runPrecheck({ checks, changed: ch.files, run: runCommand, root: cwd });
  const totalSec = (Date.now() - t0) / 1000;
  const exit = r.ok ? 0 : r.status === 'TIMEOUT' ? 3 : 1;
  const ran = r.results.filter((x) => ['GREEN', 'RED', 'TIMEOUT'].includes(x.status));
  logRun({
    kind: 'precheck',
    ran: ran.map((x) => x.name),
    failed: ran.filter((x) => x.status !== 'GREEN').map((x) => x.name),
    durationSec: totalSec,
    exit,
    timedOut: r.status === 'TIMEOUT',
    durations: Object.fromEntries(ran.map((x) => [x.name, x.sec])),
    errors: P.rowErrors(r.results),
    logFiles: precheckRedLogs,
  });
  if (json)
    console.log(
      JSON.stringify(
        { ok: r.ok, status: r.status, stoppedAt: r.stoppedAt, base: ch.base, changed: ch.files, totalSec, checks: r.results },
        null,
        2,
      ),
    );
  else {
    for (const l of P.precheckLines(r, { changedCount: ch.files.length, base: ch.base, totalSec })) console.log(l);
    if (!r.ok && logFile) console.log(`full log: ${logFile}`);
    if (!r.ok && precheckRedLogs.length) console.log(`full output: ${precheckRedLogs.join(' ; ')}`);
  }
  return exit;
}
