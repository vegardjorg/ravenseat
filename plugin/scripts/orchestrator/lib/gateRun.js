// =============================================================
// gateRun.js: gates.failFast, a red step stops a full gate run before the slow steps that follow it.
//
// Why: `ravenseat gates --full` runs its commands in order (here `npm run lint`, then `npm test`). A lint that is red
// after 15 s still ran the 24 to 30 min test suite after it, and the run was red anyway (audit NEW-S9, 08.12). With
// failFast on, the first red or timed-out command stops the list: each later command is skipped, gets its own SKIPPED
// line on screen and in the log, and counts against the run, so a skipped run is never green (also not after a flaky
// rerun of the red one turns it green: the skipped commands never ran on this commit).
//
// Scope: only --full. A quick gate (receive's evidence for a track) keeps running every command, so one fix round sees
// all its red lines at once; a delta run picks its own commands. A command that ran nothing on purpose (NOT RUN,
// trackDiff NOT_RUN_EXIT) is not red and stops nothing.
// Setting: gates.failFast (default false = every command runs, as before; true = stop at the first red). gates.mjs also
// stops when QUEUE_GATE_FAIL_FAST=1 (merge --batch). A run that skipped a command gets no file rerun, so a flaky-green
// rerun can never stand in for the commands that never ran (TC-0: npm run redteam only after a green suite).
// Pure, no I/O: gates.mjs reads failFastOn once.
// =============================================================
'use strict';

/** Is failFast on for this run? Only a full run, and only when gates.failFast is true (default off). */
function failFastOn(gatesConfig, mode) {
  return mode === 'full' && gatesConfig?.failFast === true;
}

/**
 * The red command that stops the rest, or null when this command runs. `failed` is the list of red or timed-out
 * commands so far in this run (gates.mjs failedGates plus its timed-out ones), in run order.
 */
function shouldSkip({ on, failed }) {
  if (!on || !Array.isArray(failed) || failed.length === 0) return null;
  return String(failed[0]);
}

/** The one line for a skipped command, on screen and in the log. One line, no control characters. */
function skippedLine(command, redCommand) {
  const one = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return `SKIPPED: \`${one(command)}\` did not run (fail-fast: \`${one(redCommand)}\` is red).`;
}

/** A run with a skipped command is not green, whatever the commands that ran say. */
function verdict({ failedCount, skipped }) {
  const n = Array.isArray(skipped) ? skipped.length : 0;
  return { green: (failedCount ?? 0) === 0 && n === 0, skippedCount: n };
}

module.exports = { failFastOn, shouldSkip, skippedLine, verdict };
