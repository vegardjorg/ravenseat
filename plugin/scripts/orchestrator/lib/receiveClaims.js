// =============================================================
// receiveClaims.js: at `ravenseat receive`, the track's own claims held against what the time log registered (RA-1).
//
// Why: "evidence, not trust". The RESULT line and track-result.md are written by the track. They can say gates=OK, or
// probe=red->green, for a run that never happened. Receive runs the quick gates on the tip itself (lib/gateEvidence.js),
// so a false claim does not get a delivery merged; but a track that reports runs it did not make is worth one look by
// the reviewer. The time log already has one `gate` row per gates.mjs run (lib/timeLogRows.js), so this costs nothing.
//
// The checks, each one WARN line in the receive output and in the review package, never a stop:
//   - gates=OK with no green quick or full gate row on the tip: a row with `sha` equal to the tip, or a row without sha
//     (HEAD moved during the run) written after the tip commit;
//   - probe=red...green (or any probe value naming red) with no red gate row (any kind, the precheck too) in the round;
//   - a commit that adds or changes a test file with no gate row (any kind, red or green) after that commit.
// Rows that count: event "gate", this track (the track id, or the branch when the row has no track), written in the
// round (from the task's start, the newest fix round's start when there is one) and not by an evidence run (the
// orchestrator's own run at receive or merge has `evidence: true`). What the log cannot show is skipped: a targeted
// test run outside gates.mjs is not logged, so "red then green" only finds a red GATE row.
//
// Friction: none. Reads the time log and `git log` receive already has (no tokens); a warning that never blocks. On by
// default (receiveChecks.claims): a claim with nothing behind it is what a reviewer most needs to know, and off would
// hide it without saving anything.
//
// Pure, no I/O: cli/merge/receive.mjs reads the log and the commits. Tested in lib/__tests__/receiveClaims.test.ts.
// =============================================================
'use strict';

const { isTestFile } = require('./testWeakening.js');

const short = (sha) => String(sha ?? '').slice(0, 12);
const ms = (t) => {
  const n = Date.parse(t ?? '');
  return Number.isFinite(n) ? n : null;
};

/** The settings (receiveChecks in queue.config.json), with the defaults of STANDARD. */
function setupOf(config) {
  const s = config?.receiveChecks ?? {};
  return { claims: s.claims !== false };
}

/** The gate rows of this track in the round, without the orchestrator's evidence runs. */
function trackRows(rows, { id, branch, from = null, to = null }) {
  const f = ms(from);
  const t = ms(to);
  return (rows ?? []).filter((r) => {
    if (r?.event !== 'gate' || r.evidence === true) return false;
    if (r.track != null ? r.track !== id : r.branch !== branch) return false;
    const at = ms(r.time);
    if (f != null && (at == null || at < f)) return false;
    if (t != null && at != null && at > t) return false;
    return true;
  });
}

/**
 * The warning lines (RA-1), [] when every claim has a row behind it.
 * @param {{ id: string, branch: string, tip: string, result: object|null, rows: object[],
 *   commits: Array<{ sha: string, time: string, files: string[] }>, from?: string|null, to?: string|null,
 *   testPaths?: string[], config?: object }} x  commits: the track's commits, newest first (git log order)
 */
function claimWarnings({ id, branch, tip, result, rows, commits = [], from = null, to = null, testPaths = [], config = null }) {
  if (!setupOf(config).claims || result?.status === 'PARTIAL') return [];
  const mine = trackRows(rows, { id, branch, from, to });
  const out = [];
  const tipTime = ms(commits.find((c) => c.sha === tip)?.time ?? commits[0]?.time);
  if (/^ok$/i.test(String(result?.gates ?? '').trim())) {
    const onTip = mine.some(
      (r) =>
        r.ok === true &&
        (r.kind === 'quick' || r.kind === 'full') &&
        (r.sha ? r.sha === tip : tipTime != null && ms(r.time) != null && ms(r.time) >= tipTime),
    );
    if (!onTip)
      out.push(`WARN claim (${id}): the RESULT line says gates=OK, but the time log has no green quick or full gate run on the tip ${short(tip)}.`);
  }
  if (/red/i.test(String(result?.probe ?? '')) && !mine.some((r) => r.ok === false))
    out.push(`WARN claim (${id}): the RESULT line says probe=${result.probe} (red then green), but the time log has no red gate run for the track.`);
  // Only the round's own commits: a test from before a fix round had its runs before the round started.
  const f = ms(from);
  const testCommit = commits.find(
    (c) => (f == null || (ms(c.time) ?? 0) >= f) && (c.files ?? []).some((p) => isTestFile(p, testPaths)),
  );
  if (testCommit) {
    const at = ms(testCommit.time);
    if (at != null && !mine.some((r) => ms(r.time) != null && ms(r.time) >= at))
      out.push(`WARN claim (${id}): commit ${short(testCommit.sha)} adds or changes tests, and the time log has no gate run after it.`);
  }
  return out;
}

/** The section of 00-package.md, as lines; [] when there is nothing to say. */
function packageSection(lines) {
  const l = (lines ?? []).filter(Boolean);
  if (!l.length) return [];
  return [
    '',
    '## Claims and fix round limits',
    '',
    "What the track's report says, held against the time log and the round's diff. Warnings, never a stop: check each one in the diff.",
    '',
    ...l.map((x) => `- ${x}`),
  ];
}

module.exports = { setupOf, trackRows, claimWarnings, packageSection };
