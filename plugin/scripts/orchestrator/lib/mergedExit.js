// =============================================================
// lib/mergedExit.js: WAIT-EXIT-1, the exit code of a merge that landed but stopped at the done step.
//
// A merge whose track tip is in the base branch, but whose done step stopped on open items (wiring or review items),
// is not a failed merge: it prints MERGED first and ends with its own action code (19), so a caller that reads exit 1
// as "nothing landed" is not misled. Every other outcome keeps its code. Pure logic: cli/merge.mjs cmdMerge does the
// git check (is the tip in base) and the process.exit rewrite; the decision lives here so it is unit tested.
//
// Used by: cli/merge.mjs (cmdMerge). Tested in: tests/guards/mergedActionExit.test.mjs.
// =============================================================
'use strict';

/** The exit code of a merge that landed with steps left (done and fill not run); documented in usage/topics/exit-codes.txt. */
const MERGED_ACTION_EXIT = 19;

/**
 * Did the merge land and stop at done? `ok`: the merge result's ok, `stopStep`: the step it stopped at, `landed`: a
 * function that answers whether the track tip is in the base branch (a git call, so it runs only when the merge did
 * stop at done). Only all three together are the action case.
 */
function landedWithStepsLeft({ ok, stopStep, landed } = {}) {
  return !ok && stopStep === 'done' && typeof landed === 'function' && landed() === true;
}

/** The exit code to use in the action case: a plain failure (1, or no code) becomes 19; any other code is kept. */
function mergedExitCode(code) {
  return code === 1 || code === undefined ? MERGED_ACTION_EXIT : code;
}

module.exports = { MERGED_ACTION_EXIT, landedWithStepsLeft, mergedExitCode };
