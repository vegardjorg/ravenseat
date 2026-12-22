// =============================================================
// cli/gates/overload.mjs: a gate command that stopped itself on an overloaded machine (SUITE-OVERLOAD-1, owner 22.12).
//
// A test runner that is a declared wrapper (lib/trackFlaky.js declaredWrapper) can end a run early when several tests only
// hit their time limit. It then exits 1 with the last verdict line `test-phases: OVERLOADED: <why>`. That says something
// about the machine and nothing about the code, so gates.mjs ends NOT COMPLETED (exit 3, as a wait that gave up): never
// green, and no quick, full or delta evidence, so it is never read as red either. The caller runs the gate again later.
// The line can never make a run green, so a command that prints it falsely only gets itself run again.
// =============================================================
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const VERDICT = 'test-phases: ';
const OVERLOADED = /^test-phases: OVERLOADED: (.+?)(?:, so the main suite .*)?$/;

/**
 * Why the command stopped itself, or null when it did not. Only the last verdict line counts (a test may print a copy of
 * the line, and the run's own verdict comes after it), and never with a vitest summary after it. Pure.
 * @param {string} output  the command's whole output
 */
export function overloadStop(output) {
  const lines = require('../../lib/outputTrim.js').stripAnsi(String(output ?? '')).split(/\r?\n/);
  const at = lines.findLastIndex((l) => l.startsWith(VERDICT));
  const why = at >= 0 ? OVERLOADED.exec(lines[at])?.[1] : null;
  if (!why || lines.slice(at + 1).some((l) => /^\s*(?:Test Files|Tests)\s/.test(l))) return null;
  return why.slice(0, 200);
}

/** Did an overload stop the run, with nothing else keeping it from green (the rest is only not started)? Pure. */
export function overloadOnly({ failedCount, failedGates, overloadedGates, notStarted }) {
  return overloadedGates.size > 0 && failedCount === failedGates.length && failedGates.every((c) => overloadedGates.has(c) || notStarted.includes(c));
}

/**
 * The closing line of a run with an overload stop. `NOT COMPLETED:` first when that is all: receive and merge look for
 * those words on an exit 3 (cli/merge/receiveChecks.mjs waitGaveUp). A real red before it keeps the run RED. Pure.
 */
export function overloadClosing(r) {
  const { failedCount, overloadedGates, notStarted, gateCount, mode, total, log = '' } = r;
  const stopped = [...overloadedGates].map(([c, why]) => `${c} stopped itself on an overloaded machine (${why})`).join(' ; ');
  const rest = notStarted.length ? `, ${notStarted.length} not started after it` : '';
  if (overloadOnly(r)) return `NOT COMPLETED: ${stopped}${rest}; neither green nor red, no evidence recorded. Run the gate again when the machine is calmer (${total} s)${log}`;
  return `RED: ${failedCount - overloadedGates.size - notStarted.length} of ${gateCount} gate(s) --${mode} failed, and ${stopped}${rest} (${total} s)${log}`;
}

/**
 * The run's output for the --log file, each line behind `| `: the time-limit FAIL lines in it are no failed tests of the
 * code, and receive and merge read a FAIL line in that log as red (lib/baseHealth.js failedTestSeen). Pure.
 */
export function overloadLogText(output) {
  return String(output ?? '').split(/\r?\n/).map((l) => `| ${l}`).join('\n');
}

/**
 * Closes the run's window on the evidence store without a verdict, but with its tamper check: a command must not be able
 * to write a green entry of its own and then say OVERLOADED. The note it leaves has a kind and no writer or setup hash,
 * so no verdict reader sees it (lib/gateEvidence.js trusted, latest, verdict). A changed store is a red run of the kind
 * `mode`, recorded as such. The result has recordEvidence's form (cli/gates/evidence.mjs), with no entry.
 */
export function closeWithoutVerdict({ file, before, mode, sha, clean, gates, failed, setupHash, track, branch, mainTree, waitMs }) {
  const none = { recorded: false, tampered: false, covered: '', entry: null };
  if (!file || !before) return none;
  const GE = require('../../lib/gateEvidence.js');
  const note = { time: new Date().toISOString(), by: 'gates.mjs', kind: 'overloaded', of: mode, ok: false, exit: 3, sha, ...(track ? { track } : {}), ...(branch ? { branch } : {}) };
  const r = GE.recordRun({ file, before, entry: note, waitMs });
  if (r.tampered)
    GE.append(file, GE.entry({ kind: mode, sha, clean, setupHash, exit: 1, gates, failed, tampered: true, track, branch, mainTree }));
  return { ...none, ...r, recorded: false };
}
