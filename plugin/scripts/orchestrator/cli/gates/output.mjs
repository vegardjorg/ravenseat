// =============================================================
// cli/gates/output.mjs: the pure text helpers of a gate run: git path lines, the last test file a chunk of output names,
// the watchdog's CPU rule, the quoting of NOT COMPLETED lines, the red digest (OUT-TRIM-2), the progress minute and the
// median of the last full runs (DP-4), and the closing line of a run that is not green (GT-1).
//
// Why a module: gates.mjs was about 3,000 lines; it is now the entry point and the run's flow, and the parts live in
// cli/gates/*.mjs (SPLIT-GATES-1, as cli/merge/ did). Moved as they were: same output and exit codes.
//
// Used by: gates.mjs, cli/gates/runner.mjs, cli/gates/gateLogs.mjs, cli/gates/flaky.mjs.
// =============================================================

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Lines of git output (paths with "/"), or [] for null. */
export function lines(s) {
  if (s == null) return [];
  return s
    .split(/\r?\n/)
    .map((l) => l.trim().split('\\').join('/'))
    .filter(Boolean);
}

/** The last test file a chunk of runner output names (vitest or jest per-file lines, FAIL lines), or null. */
export function lastTestFileIn(text) {
  const all = String(text).match(/[\w./\\@-]+\.(?:test|spec)\.[cm]?[jt]sx?/g);
  return all ? all[all.length - 1] : null;
}

/**
 * RV-GWD: the CPU share of one core that counts as progress for the watchdog (5 %, as lib/gateQueue.js MIN_CPU_SHARE for
 * STUCK): a hung test that only waits stays far under it, a step that computes goes far over.
 */
export const STALL_CPU_SHARE = 0.05;

/**
 * RV-GWD: did the process tree use at least STALL_CPU_SHARE of one core between two samples ({ ms, at } from
 * lib/gateQueue.js treeCpuMs)? A missing sample is no progress. Pure.
 */
export function cpuProgress(before, after) {
  if (!before || !after || !(after.at > before.at)) return false;
  return after.ms - before.ms >= STALL_CPU_SHARE * (after.at - before.at);
}

/**
 * RV-GWD r1: a gate command's output as it goes into the --log file, with every line that would read as gates.mjs's own
 * NOT COMPLETED verdict quoted ("> NOT COMPLETED:"). A stall exits 3 too, and the readers of an exit 3 look for that
 * line in the log (cli/merge/mergeChecks.mjs notCompletedWhy, receiveChecks waitGaveUp): a test that printed one and then
 * hung must not pass for a wait that gave up (no repeatedTimeout there). `^` with the m flag also matches after \r and
 * U+2028, as those readers' /^NOT COMPLETED:/m does; leading blanks (not \n) are kept before the quote mark. Pure.
 */
export function logQuoted(text) {
  return String(text ?? '').replace(/^([^\S\n]*)(NOT COMPLETED:)/gm, '$1> $2');
}

/**
 * OUT-TRIM-2: the short digest of a red command's output, appended to the --log file after the raw output. The readers
 * of a red run (receive's gates-<id>.md, merge's base report, the fix brief) take only the log's TAIL (lib/doneCheck.js
 * tailOf, 40 lines by default), where a long vitest run's raw output leaves a summary and the last FAIL block's stack;
 * the digest puts every FAIL name (packed several to a line when there are many) and the first unique error lines
 * there, trimmed by lib/outputTrim.js trim (ANSI stripped, pass lines dropped), and names the full log by path. Never
 * hides a failure: the raw output stays above it in the same log, and a red command whose output shows neither a FAIL
 * name nor an error line gets no digest (its raw tail is the whole story, as before). Pure; [] for no digest.
 */
const DIGEST_ERRORS = 8;
const DIGEST_NAMES_ONE_PER_LINE = 10;
const DIGEST_LINE_CHARS = 360;
export function redDigestLines(command, output, logPath, stillRedFiles = null) {
  let res;
  try {
    res = require('../../lib/outputTrim.js').trim(String(output ?? ''), { logPath });
  } catch {
    return []; // error-ignored: the raw output is in the log already, the digest is only a shortcut
  }
  let names = [...new Set(res.failNames)];
  if (!names.length && !res.errors.length) return [];
  // After a file rerun that accounted for every file (stillRedFiles), a file green on it is left out of the names; when
  // none of the names matches a still-red file (another path form), all stay: a name is never lost to a guess.
  let leftOut = 0;
  if (Array.isArray(stillRedFiles) && stillRedFiles.length) {
    const slash = (s) => String(s).replace(/\\/g, '/');
    const red = stillRedFiles.map(slash);
    const kept = names.filter((n) => {
      const file = slash(n.split(' > ')[0]);
      return red.some((f) => file === f || file.endsWith(`/${f}`));
    });
    if (kept.length) {
      leftOut = names.length - kept.length;
      names = kept;
    }
  }
  const out = [`===== red gate digest: ${command} (lib/outputTrim.js; the full output is above in this log) =====`];
  // LOG-FULL-1: the kind line first (format in lib/outputTrim.js kindLine; GATE-RPC-1 and FAILFAST-RERUN-1 read it), then
  // the test file of each unhandled error vitest named, one per line as the FAIL names, so a file rerun can pick it.
  if (res.kindLine) out.push(res.kindLine);
  for (const f of res.kind?.unhandledFiles ?? []) out.push(`UNHANDLED ${f}`);
  if (leftOut) out.push(`(${leftOut} FAIL name(s) of files green on the file rerun left out)`);
  if (names.length <= DIGEST_NAMES_ONE_PER_LINE) for (const n of names) out.push(`FAIL ${n}`);
  else {
    // Many: every name still, packed to lines that fit the tail reader's line cut (lib/doneCheck.js LINE_MAX 400).
    let cur = '';
    for (const n of names) {
      const next = cur ? `${cur} ; ${n}` : `FAIL ${n}`;
      if (cur && next.length > DIGEST_LINE_CHARS) {
        out.push(cur);
        cur = `FAIL ${n}`;
      } else cur = next;
    }
    if (cur) out.push(cur);
  }
  if (res.errors.length) {
    const total = res.errors.reduce((n, e) => n + e.count, 0);
    out.push(`Errors (${res.errors.length} unique of ${total}):`);
    for (const e of res.errors.slice(0, DIGEST_ERRORS)) out.push(`  ${e.count > 1 ? `${e.count}x ` : ''}${e.line}`);
    if (res.errors.length > DIGEST_ERRORS) out.push(`  +${res.errors.length - DIGEST_ERRORS} more unique error line(s) in the full log`);
  }
  out.push(
    `Digest: ${names.length} FAIL name(s), ${res.errors.length} unique error line(s); ${res.dropped} passing or noise line(s) left out` +
      `${logPath ? `; full log: ${logPath}` : ''}`,
  );
  return out;
}

/** The length of a minute for the progress lines (DP-4): 60 s, or QUEUE_GATE_MINUTE_MS in the tests. */
export function progressMinuteMs() {
  const t = Number(process.env.QUEUE_GATE_MINUTE_MS);
  return Number.isFinite(t) && t > 0 ? t : 60_000;
}

/**
 * The median seconds of the last `n` green full runs in the time log text (gate rows of kind full, exit 0, not NOT
 * RUN), with how many there were; null when there are none (DP-4).
 */
export function medianFullSec(text, n = 5) {
  const rows = require('../../lib/gateHealth.js')
    .rowsFromText(text)
    .filter((r) => r.event === 'gate' && r.kind === 'full' && r.exit === 0 && Number.isFinite(r.duration_s) && !(Array.isArray(r.not_run) && r.not_run.length))
    .slice(-n);
  if (!rows.length) return null;
  const s = rows.map((r) => r.duration_s).sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { sec: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, runs: s.length };
}

/**
 * The closing line of a run that is not green (GT-1): a time-out is said as one. `TIMEOUT: n of m gate(s) --quick
 * stopped at the time budget (900 s)` when only time-outs kept it from green; `RED: x of m gate(s) --quick failed and
 * y stopped at the time budget (900 s)` beside a real failure. Only the words change: the exit code and the recorded
 * fields stay "not green" (a time-out says nothing about the code, but nothing proved it green either).
 * `ownLogs`: the gate log files of the commands still red (DEVTEST-LOG-1). Pure.
 */
export function closingText({ failedGates, failedCount, timedOutGates, stalledGates, skippedAfterStall, gateCount, mode, total, budgetSec, budgetSource, logFile, ownLogs }) {
  // DEVTEST-LOG-1: the gate log files of the commands still red, with or without --log (that file stays named first).
  const log = `${logFile ? `, full log: ${logFile}` : ''}${ownLogs.length ? `, full output: ${ownLogs.join(' ; ')}` : ''}`;
  if (stalledGates.size) {
    // GATE-WD: a stall is said as one, apart from a real failure (not green; exit STALL_EXIT when nothing else failed, see stallOnly).
    // The words "stalled (no output for gates.noProgressMin)" stay as they are: lib/batchMerge.js STALL_LINE matches them.
    const notDone = failedGates.filter((c) => timedOutGates.has(c) || stalledGates.has(c) || skippedAfterStall.includes(c)).length;
    const redOnes = failedCount - notDone;
    const skipped = skippedAfterStall.length ? `, ${skippedAfterStall.length} not started after it` : '';
    const head = redOnes ? `RED: ${redOnes} of ${gateCount} gate(s) --${mode} failed and ` : 'STALLED: ';
    return `${head}${[...stalledGates].join(' ; ')} stalled (no output for gates.noProgressMin)${skipped}; not completed, the slot was freed (${total} s)${log}`;
  }
  const stopped = failedGates.filter((c) => timedOutGates.has(c)).length;
  const red = failedCount - stopped;
  const budget = `the time budget (${budgetSec} s, ${budgetSource})`;
  if (!stopped) return `RED: ${failedCount} of ${gateCount} gate(s) --${mode} failed (${total} s)${log}`;
  if (!red)
    return `TIMEOUT: ${stopped} of ${gateCount} gate(s) --${mode} stopped at ${budget}; not green, but nothing failed before the stop (${total} s)${log}`;
  return `RED: ${red} of ${gateCount} gate(s) --${mode} failed and ${stopped} stopped at ${budget} (${total} s)${log}`;
}
