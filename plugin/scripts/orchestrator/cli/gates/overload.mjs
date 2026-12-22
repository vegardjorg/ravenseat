// =============================================================
// cli/gates/overload.mjs: a gate command that stopped itself on an overloaded machine (SUITE-OVERLOAD-1, owner 22.12).
//
// A test runner that is a declared wrapper (lib/trackFlaky.js declaredWrapper) can end a run early when several tests only
// hit their time limit. It then exits 1 with the last verdict line `test-phases: OVERLOADED: <why>`. That says something
// about the machine and nothing about the code, so gates.mjs ends NOT COMPLETED (exit 3, as a wait that gave up): never
// green, and no quick, full or delta evidence, so it is never read as red either. The caller runs the gate again later.
// The line can never make a run green, so a command that prints it falsely only gets itself run again, and only once: a
// second overload stop in a row on the same code is a plain red (repeatedOverload, as JAM-1's repeated budget stop).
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

/**
 * The first of `commands` that an overload already stopped on this code (the same commit, or the same tree: a batch builds
 * its merge commit anew), with no green run of it since; else null. Tests that hang because of the change
 * would otherwise stay without a verdict for ever. Pure.
 * @param {{ commands: string[], entries: object[], sha: string|null, tree: string|null }} o  entries: the evidence store as
 *   it was before the first gate command, oldest first (closeWithoutVerdict writes the notes)
 */
export function repeatedOverload({ commands, entries, sha, tree }) {
  const list = Array.isArray(entries) ? entries : [];
  const noted = (e, c) => e?.kind === 'overloaded' && Array.isArray(e.overloaded) && e.overloaded.includes(c) && Boolean((sha && e.sha === sha) || (tree && e.tree === tree));
  return commands.find((c) => {
    const at = list.findLastIndex((e) => noted(e, c));
    if (at < 0) return false;
    const codes = [sha, list[at].sha].filter(Boolean);
    // Only a green run counts: a red one may have stopped before this command, and says nothing of it.
    return !list.slice(at + 1).some((e) => e?.kind !== 'overloaded' && codes.includes(e?.sha) && e.ok === true && !e.tampered && Array.isArray(e.gates) && e.gates.includes(c));
  }) ?? null;
}

/** Did an overload stop the run for the first time, with nothing else keeping it from green (the rest is only not started)? Pure. */
export function overloadOnly({ failedCount, failedGates, overloadedGates, notStarted, repeated = null }) {
  return !repeated && overloadedGates.size > 0 &&failedCount === failedGates.length && failedGates.every((c) => overloadedGates.has(c) || notStarted.includes(c));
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
  const others = failedCount - overloadedGates.size - notStarted.length;
  if (r.repeated && !others) return `RED: ${stopped} for the second time in a row on this code${rest}: red, not unverified. The tests it stopped on may hang because of the change (${total} s)${log}`;
  return `RED: ${others} of ${gateCount} gate(s) --${mode} failed, and ${stopped}${rest} (${total} s)${log}`;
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
 * so no verdict reader sees it (lib/gateEvidence.js trusted, latest, verdict); repeatedOverload reads it. A changed store is a red run of the kind
 * `mode`, recorded as such. The result has recordEvidence's form (cli/gates/evidence.mjs), with no entry.
 */
export function closeWithoutVerdict({ file, before, mode, sha, tree, clean, overloaded, gates, failed, setupHash, track, branch, mainTree, waitMs }) {
  const none = { recorded: false, tampered: false, covered: '', entry: null };
  if (!file || !before) return none;
  const GE = require('../../lib/gateEvidence.js');
  const note = { time: new Date().toISOString(), by: 'gates.mjs', kind: 'overloaded', of: mode, ok: false, exit: 3, sha, tree, overloaded, ...(track ? { track } : {}), ...(branch ? { branch } : {}) };
  const r = GE.recordRun({ file, before, entry: note, waitMs });
  if (r.tampered)
    GE.append(file, GE.entry({ kind: mode, sha, clean, setupHash, exit: 1, gates, failed, tampered: true, track, branch, mainTree }));
  return { ...none, ...r, recorded: false };
}
