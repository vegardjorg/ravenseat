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
//   - a commit that adds or changes a test file with no gate row (any kind, red or green) after that commit; with the
//     gates=OK line too (gates run, then the commit), the two are one line, since they have one cause.
// Rows that count: event "gate", this track (the track id, or the branch when the row has no track), written in the
// round (from the task's start, the newest fix round's start when there is one) and not by an evidence run (the
// orchestrator's own run at receive or merge has `evidence: true`). What the log cannot show is skipped: a targeted
// test run outside gates.mjs is not logged, so "red then green" only finds a red GATE row.
//
// Friction: none. Reads the time log and `git log` receive already has (no tokens); a warning that never blocks. On by
// default (receiveChecks.claims): a claim with nothing behind it is what a reviewer most needs to know, and off would
// hide it without saving anything.
//
// LN-2, the hard limits of a fix round: a fix round should stay small and inside its lane. When the delivery comes from
// a fix round (`resumed` reason fix since the last review), its own diff (the delta review's range, lib/deltaReview.js;
// with no clean delta only the gate part runs and one NOTE says why) is checked, each breach one WARN line in the same
// section, never a stop:
//   - the quick gates were not green at receive (receive's own run, gateCheck; the done command is not read here). A
//     project with no quick gates configured (status off) gets no line: it has nothing to run, and the receive output
//     already says that nothing automatic checked the delivery (lib/controls.js noChecksLine);
//   - a file outside the task's owned_files, shared_patch and migration block (lib/mergeGuard.js assessGuard drift; a
//     task that owns nothing has nothing to hold the diff to, so that part is skipped);
//   - a contract change: what the queue calls a contract is a protected path (config().protectedPaths, the floor of
//     lib/mergeGuard.js included), so a touched protected path the task does not own is one line;
//   - more than 200 changed lines (added + removed, default 200: a fix is a few dozen lines;
//     past 200 it is new work that wants its own review, and binary files count 0).
// Friction: none. The numstat and name-status receive reads anyway (0 tokens), a warning only. On
// (receiveChecks.fixRoundLimits): a fix round that grows or leaves its lane is exactly what the delta review can miss.
//
// LN-2 also gives one line when the round changed none of the files its open review findings name (COVERAGE-LEDGER-1;
// lib/reviewItems.js commitCheck decides, so a file the finding's text names, or a commit naming its key, counts).
//
// COVERAGE-LEDGER-1, the mission's points against the track's answers (coverageLines): judgement.json gives one answer
// per acceptance criterion and per bonus line. One WARN line, never a stop, for a point with no answer (or PARTIAL,
// MISSING, NOT MET or UNCLEAR without a reason), and for MET citing `file:line` in a file the branch did not change.
// Why: a mission point with nothing in the diff was found by a paid reviewer when code can see that nobody answered it.
// A declared gap (PARTIAL or MISSING with a reason) is an honest answer and gives no line. Off with receiveChecks.claims.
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
  return {
    claims: s.claims !== false,
    fixRoundLimits: s.fixRoundLimits !== false,
    fixRoundMaxLines: 200, // SETTINGS-CUT-B: receiveChecks.fixRoundMaxLines retired
  };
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
  let gatesLine = null;
  if (/^ok$/i.test(String(result?.gates ?? '').trim())) {
    const onTip = mine.some(
      (r) =>
        r.ok === true &&
        (r.kind === 'quick' || r.kind === 'full') &&
        (r.sha ? r.sha === tip : tipTime != null && ms(r.time) != null && ms(r.time) >= tipTime),
    );
    if (!onTip) {
      gatesLine = `WARN claim (${id}): the RESULT line says gates=OK, but the time log has no green quick or full gate run on the tip ${short(tip)}.`;
      out.push(gatesLine);
    }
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
    if (at != null && !mine.some((r) => ms(r.time) != null && ms(r.time) >= at)) {
      const line = `WARN claim (${id}): commit ${short(testCommit.sha)} adds or changes tests, and the time log has no gate run after it.`;
      // One cause, one line: with no gate run after the test commit there is none on the tip either (the honest
      // "gates --quick, then commit" order), so the gates=OK line is folded into this one.
      if (gatesLine)
        out[out.indexOf(gatesLine)] =
          `WARN claim (${id}): the RESULT line says gates=OK, but the time log has no gate run after commit ${short(testCommit.sha)} (it adds or changes tests), so none on the tip ${short(tip)} either.`;
      else out.push(line);
    }
  }
  return out;
}

/** Is this delivery from a fix round: a `resumed` entry with reason fix, after the last review when there was one? */
function isFixRound(task) {
  const since = ms(task?.review_at);
  return (Array.isArray(task?.resumed) ? task.resumed : []).some(
    (r) => r?.reason === 'fix' && (since == null || (ms(r.time) ?? Infinity) > since),
  );
}

/**
 * The warning lines of a fix round (LN-2), [] when it is not a fix round or it kept to the limits.
 * @param {{ task: object, gates: string|null, changes: Array<{ status: string, paths: string[] }>, lines: number,
 *   noDelta?: string|null, protectedPaths?: string[], migrations?: object|null, config?: object }} x  changes:
 *   lib/mergeGuard.js readDiff of the round's diff; lines: its added + removed lines; gates: the quick gate status at
 *   receive (green, red, off); noDelta: why there is no clean delta (then only the gate part and one NOTE);
 *   message: the round's commit messages (a finding key in one counts as its fix)
 */
function fixRoundWarnings({ task, gates, changes = [], lines = 0, noDelta = null, protectedPaths, migrations = null, config = null, message = '' }) {
  const set = setupOf(config);
  if (!set.fixRoundLimits || !isFixRound(task)) return [];
  const id = task.id;
  const out = [];
  if (gates !== 'green' && gates !== 'off')
    out.push(`WARN fix round (${id}): the gates were not green at receive (${gates ?? 'not run'}), so nothing proved the fix.`);
  // No clean delta (lib/deltaReview.js deltaScope gave the whole package): the round's own diff is not known, and the
  // range since the reviewed tip would hold base changes or the whole track. A guess there gives false lines, so the
  // file and line parts are skipped and the reason is said once.
  if (noDelta) {
    out.push(`NOTE fix round (${id}): no clean diff of the round's own (${noDelta}), so the owned files, contract, line limits and finding files were not checked.`);
    return out;
  }
  const MG = require('./mergeGuard.js');
  const g = MG.assessGuard({
    changes,
    ownedFiles: task.owned_files ?? [],
    sharedPatch: task.shared_patch ?? [],
    migrBlock: task.migr_block ?? null,
    migrations,
    ...(protectedPaths ? { protectedPaths: MG.withPaths(protectedPaths) } : {}),
    dependencyFiles: 'stop',
  });
  const list = (xs) => `${xs.slice(0, 10).join(', ')}${xs.length > 10 ? ` and ${xs.length - 10} more` : ''}`;
  if (g.drift.length) out.push(`WARN fix round (${id}): ${g.drift.length} file(s) outside the task's owned files: ${list(g.drift)}.`);
  if (g.autoOwned?.length) out.push(`NOTE fix round (${id}): ${g.autoOwned.length} new test file(s) counted as owned: ${list(g.autoOwned)}.`);
  if (g.violations.length)
    out.push(`WARN fix round (${id}): a contract change, ${g.violations.length} protected path(s) the task does not own: ${list(g.violations.map((v) => v.path))}.`);
  if (Number(lines) > set.fixRoundMaxLines)
    out.push(`WARN fix round (${id}): ${lines} changed lines, over the limit of ${set.fixRoundMaxLines}.`);
  const missed = untouchedFindings(task, changes, message);
  if (missed.length)
    out.push(`WARN fix round (${id}): the round changed none of the files its findings name: ${list(missed.map((x) => `${x.key} (${x.file})`))}.`);
  return out;
}

/**
 * COVERAGE-LEDGER-1: the round's open review findings with a file, when the round shows no fix for ANY of them; [] when
 * one is touched (a round may leave a finding with a reason, so one untouched finding is no signal) or none has a file.
 */
function untouchedFindings(task, changes, message = '') {
  const RI = require('./reviewItems.js');
  const items = RI.openItems(task).filter((x) => x.file && !x.invalid && x.mark !== 'defer');
  const touched = (changes ?? []).flatMap((c) => c.paths ?? []);
  // The commits are known to be the round's own, so only the evidence part of commitCheck decides here.
  const sha = '0'.repeat(40);
  return items.every((x) => RI.commitCheck(x, { sha, full: sha, inBase: true, touched, message }).error) ? items : [];
}

/** The bonus lines that are a record or a note, not work: owner and orchestrator answers, relays, triage, plan review, queue moves. */
const BONUS_NOTE = /^(OWNER_ANSWER|HOOK_ANSWER|OWNER_RELAY|TRIAGE|PLAN REVIEW|CHANGELOG-FRAG-1:|The owner's answer:|From the orchestrator:|The unfinished rest of )/;

/**
 * The bonus lines the track must answer: { n (its place in task.bonus, from 1), text, k (its place among these), of (how
 * many bonus lines the task has) }. A fix round is asked only for the lines added since the last review: the earlier
 * ones were answered, and reviewed, in the round before.
 */
function bonusAsks(task) {
  const all = Array.isArray(task?.bonus) ? task.bonus : [];
  const since = isFixRound(task) ? ms(task?.review_at) : null;
  return all
    .map((b, i) => ({ n: i + 1, text: String(b?.text ?? '').trim(), time: ms(b?.time), of: all.length }))
    .filter((b) => b.text && !BONUS_NOTE.test(b.text) && (since == null || b.time == null || b.time > since))
    .map(({ n, text, of }, k) => ({ n, text, k, of }));
}

const VERDICT = /\b(NOT MET|MET|PARTIAL|MISSING|UNCLEAR)\b/;
/** `path/file.ext:line` in an answer (a drive or a bracketed folder before it is left out: paths match by their end). */
const CITED = /((?:[\w@.-]+[\\/])*[\w@.-]+\.[A-Za-z]\w{0,7}):\d+/g;
const slashed = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
const samePath = (a, b) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/** What is wrong with one answer, or null: no answer, a gap without a reason, or MET on a file that did not change. */
function answerGap(answer, changed) {
  const s = String(answer ?? '').trim().slice(0, 4000);
  if (!s || /^(todo\b.*|tbd|none|n\/a|[-.?]+)[\s.:]*$/i.test(s)) return 'has no answer';
  const v = VERDICT.exec(s);
  if (!v) return null;
  if (v[1] !== 'MET') return /[\p{L}\d]{2}/u.test(s.slice(v.index + v[1].length)) ? null : `says ${v[1]} without a reason`;
  // No changed files (a report delivery) leaves nothing to hold a cited file against.
  if (!changed.length) return null;
  const off = [...new Set([...s.matchAll(CITED)].map((m) => m[1]))].filter((p) => !changed.some((c) => samePath(slashed(p), c)));
  return off.length ? `says MET but cites ${off.slice(0, 5).join(', ')}, which the branch did not change` : null;
}

/** The answers in a judgement field: a list as it is (an empty place stays), one string as one answer, else none. */
const answersOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);

/**
 * The answer to each bonus line asked for. The track answers every bonus line in the order shown; one that answered only
 * the work lines (as many answers as those, fewer than all) is read in that order.
 */
function bonusAnswers(asks, value) {
  const given = answersOf(value);
  return asks.map((b) => (given.length === asks.length && given.length < b.of ? given[b.k] : given[b.n - 1]));
}

/**
 * The gaps between the mission's points and the track's answers, one text each: draft-result's warnings, and the lines
 * of coverageLines.
 * @param {{ acceptance?: string[]|null, bonus?: object[]|null, judgement: object, changed?: string[] }} x  bonus: bonusAsks
 */
function coverageGaps({ acceptance, bonus, judgement, changed = [] }) {
  const files = changed.map(slashed).filter(Boolean);
  const asks = bonus ?? [];
  const accept = answersOf(judgement?.acceptance);
  const extra = bonusAnswers(asks, judgement?.bonus);
  const rows = [
    ...(Array.isArray(acceptance) ? acceptance : []).map((text, i) => [`acceptance criterion ${i + 1}`, text, accept[i]]),
    ...asks.map((b, i) => [`bonus line ${b.n}`, b.text, extra[i]]),
  ];
  return rows.flatMap(([name, text, answer]) => {
    const gap = answerGap(answer, files);
    return gap ? [`${name} ${gap}: "${String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)}"`] : [];
  });
}

/**
 * COVERAGE-LEDGER-1: the lines at receive, [] when every point has an answer. A PARTIAL delivery gets none (it is not
 * finished), and a judgement file that is missing or broken gives one NOTE, since then nothing says what was answered.
 * @param {{ task: object, judgement: string|null, changed?: string[], result?: object|null, config?: object }} x
 *   judgement: the text of judgement.json beside the track's report; changed: the paths the whole track changed
 */
function coverageLines({ task, judgement, changed = [], result = null, config = null }) {
  if (!setupOf(config).claims || result?.status === 'PARTIAL') return [];
  const acceptance = Array.isArray(task?.acceptance) ? task.acceptance : [];
  const bonus = bonusAsks(task);
  if (!acceptance.length && !bonus.length) return [];
  const j = judgement == null ? null : require('./draftResult.js').parseJudgement(judgement).judgement;
  if (!j)
    return [`NOTE coverage (${task.id}): ${judgement == null ? 'no judgement.json' : 'a judgement.json that cannot be read'} beside the track's report, so its answers to the acceptance criteria and bonus lines were not checked.`];
  return coverageGaps({ acceptance, bonus, judgement: j, changed }).map((g) => `WARN coverage (${task.id}): ${g}`);
}

/** The section of 00-package.md, as lines; [] when there is nothing to say. */
function packageSection(lines) {
  const l = (lines ?? []).filter(Boolean);
  if (!l.length) return [];
  return [
    '',
    '## Claims and fix round limits',
    '',
    "What the track's report says, held against the time log, the mission's points and the diff. Warnings, never a stop: check each one in the diff.",
    '',
    ...l.map((x) => `- ${x}`),
  ];
}

module.exports = { setupOf, trackRows, claimWarnings, isFixRound, fixRoundWarnings, bonusAsks, bonusAnswers, coverageGaps, coverageLines, packageSection };
