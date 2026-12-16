'use strict';
// =============================================================
// receivePin.js: RECEIVE-SNAPSHOT-1 (logic review 13.12, LOG-2). `ravenseat receive` takes its facts in steps (intake,
// gates and done command, package, record), and the gates can take minutes. Before, each step read the branch tip again
// by name, so a commit during the gate could give a package with the diff of one commit and the review binding (and the
// recorded attempt sha) of another. Now receive pins the delivery once at its start: the branch tip, the base and the
// merge base (as commit ids, which every later read uses), the task's current attempt and the report it read. Before it
// records anything it compares the pin with what is there now; a difference is a superseded receive: nothing is
// recorded, and one line says to receive again.
// A base that moves is not a difference: the package was read at the pinned base and merge base, so it stays whole; the
// merge checks the base again on its own.
// Pure: the caller reads git, the queue and the file times and passes them in.
//
// Used by: cli/merge/receive.mjs, cli/merge/receiveChecks.mjs, cli/merge/receiveRecord.mjs.
// Tested in: lib/__tests__/receivePin.test.ts (and the flow in __tests__/queueGateEvidence-done.test.ts).
// =============================================================

/**
 * The report as the pin keeps it: path and time, plus its size and content hash when the caller read them (KS-S26,
 * review security#2 L1: a report rewritten within the same mtime tick, or put back with its old mtime, has another
 * size or hash, so the time alone no longer decides).
 * @param {{ path: string, mtimeMs: number, size?: number, hash?: string }|null|undefined} r
 */
const reportFacts = (r) => {
  if (!r?.path) return null;
  const out = { path: r.path, mtimeMs: Number(r.mtimeMs) || 0 };
  if (Number.isFinite(r.size)) out.size = r.size;
  if (typeof r.hash === 'string' && r.hash) out.hash = r.hash;
  return out;
};

/**
 * The pin receive takes at its start.
 * @param {{ branch: string, tip: string, base: string|null, mergeBase: string|null, attempt?: object|null,
 *   report?: { path: string, mtimeMs: number, size?: number, hash?: string }|null }} facts
 */
function pinOf({ branch, tip, base = null, mergeBase = null, attempt = null, report = null }) {
  return {
    branch,
    tip,
    base,
    mergeBase,
    attempt: attempt?.id ?? null,
    round: attempt?.round ?? null,
    report: reportFacts(report),
  };
}

const short = (sha) => (sha ? String(sha).slice(0, 12) : 'none');

/**
 * What changed since the pin, or null when the delivery is still the one receive started with. `now` holds what the
 * caller read just now; a field it leaves out (undefined) is not compared, so a step that cannot read the report time
 * still checks the tip.
 * @param {ReturnType<typeof pinOf>} pin
 * @param {{ tip?: string|null, attempt?: object|null, report?: { path: string, mtimeMs: number }|null }} now
 * @returns {null | { what: 'branch'|'attempt'|'report', why: string }}
 */
function pinProblem(pin, now) {
  if (!pin) return null;
  if (now.tip !== undefined && now.tip !== pin.tip)
    return {
      what: 'branch',
      why: `branch moved during receive, receive again (${pin.branch} was at ${short(pin.tip)} when receive started, now ${now.tip ? `at ${short(now.tip)}` : 'gone'})`,
    };
  if (now.attempt !== undefined) {
    const id = now.attempt?.id ?? null;
    const round = now.attempt?.round ?? null;
    if (id !== pin.attempt || round !== pin.round)
      return {
        what: 'attempt',
        why: `the task's active attempt changed during receive, receive again (${pin.attempt ?? 'none'} when receive started, now ${id ?? 'none'})`,
      };
  }
  if (now.report !== undefined) {
    const was = pin.report;
    const is = reportFacts(now.report);
    // Size and hash are compared only when both sides have them (a caller that read only the time still checks it).
    const differs = (k) => was?.[k] !== undefined && is?.[k] !== undefined && was[k] !== is[k];
    if (
      (was?.path ?? null) !== (is?.path ?? null) ||
      (was?.mtimeMs ?? null) !== (is?.mtimeMs ?? null) ||
      differs('size') ||
      differs('hash')
    )
      return {
        what: 'report',
        why: 'a new report came in during receive, so the one read is not this delivery\'s; receive again',
      };
  }
  return null;
}

/** The stop line of a superseded receive: what changed, that nothing was recorded, and the command to run. */
function supersededMessage(id, problem, { cli = 'ravenseat' } = {}) {
  return `SUPERSEDED: ${id}: ${problem.why}. Nothing was recorded for this receive. Next: ${cli} receive ${id}.`;
}

module.exports = { pinOf, pinProblem, supersededMessage };
