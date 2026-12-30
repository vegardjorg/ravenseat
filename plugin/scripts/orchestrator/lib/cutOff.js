// =============================================================
// lib/cutOff.js: what a cut-off session left half done on a review task, by name: a merge that stopped after it began,
// and the reviewer that has not reported (RESUME-NAMES-1).
//
// Why: a merge killed after its merge commit left the task as "review without commits" in the takeover, and only a new
// `ravenseat merge <id>` named --resume. A review with one of two reports in read as "DELIVERED (review)", and a new
// receive printed the start lines of both reviewers. The facts were on disk (the merge state file, the review binding).
//
// Rules only: the files, git and the agents' transcripts are read through what the caller passes in, except the reviewers
// Ravenseat started itself (runsOf, by default lib/reviewerStart.js reviewRuns: they have no time log row). Writes nothing.
//
// Used by: queue-takeover.mjs, cli/pulseCheck.mjs (cutOffItems), cli/merge/receive.mjs (alreadyReportedLine).
// Tested in: tests/orchestrator/__tests__/queueAdopt.test.ts, tests/orchestrator/lib/__tests__/receiveSummary.test.ts.
// =============================================================
'use strict';

const RI = require('./reviewItems.js');

/** The pulse names a missing reviewer only when nothing has happened in the review for this long (minutes). */
const QUIET_MIN = 15;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
/** A step name from the state file, shown only when it looks like one. */
const stepName = (s) => (/^[a-z][a-z-]{0,30}$/i.test(String(s ?? '')) ? String(s) : null);

/**
 * The merge of a review task that began and does not run now, or null.
 * @param {object} o the task
 * @param {{ state: object|null, running?: boolean, branchTip?: string|null, inBase: (sha: string) => boolean, cli?: string }} x
 *   state: lib/mergeLock.js readState. running: this task's merge is alive. inBase: is the commit in the base branch?
 * @returns {{ id: string, stopped: boolean, merged: boolean, step: string|null, done: string[], next: string, short: string, line: string }|null}
 *   stopped: the merge ended by itself with a stop (it told the session why); false: it was killed or interrupted.
 */
function cutOffMerge(o, { state, running = false, branchTip = null, inBase, cli = 'ravenseat' }) {
  if (o?.status !== 'review' || !state || running) return null;
  const tip = [branchTip, state.track_tip].find((s) => SHA.test(String(s ?? ''))) ?? null;
  if (!tip) return null;
  const merged = inBase(tip);
  // The branch has moved on since that merge: the state is from an earlier round, and a new merge starts over.
  if (!merged && tip !== state.track_tip) return null;
  const done = (Array.isArray(state.steps_done) ? state.steps_done : []).map(stepName).filter(Boolean);
  const stopped = Boolean(state.stopped);
  const step = stepName(state.stopped?.step ?? state.interrupted?.step ?? state.current);
  const next = `${cli} merge ${o.id}${merged ? ' --resume' : ''}`;
  const short = `MERGE ${stopped ? 'STOPPED' : 'CUT OFF'}${step ? ` in the step ${step}` : ''}`;
  const block = stopped ? require('./logic/monitor.js').openBlockOf(o)?.code : null;
  return {
    id: o.id,
    stopped,
    merged,
    step,
    done,
    next,
    short,
    line:
      `MERGE ${stopped ? 'STOPPED' : 'CUT OFF'} ${o.id}: its merge ${stopped ? 'stopped' : 'was cut off'}${step ? ` in the step ${step}` : ''} ` +
      `(steps done: ${done.join(', ') || 'none'}); the branch is ${merged ? '' : 'not '}in the base. ` +
      `${block ? `Its open block ${block} comes first. ` : ''}Next: ${next}`,
  };
}

/**
 * The reports of the task's chosen reviewers, as cli/tracks.mjs reviewReportsFor reads them, but without its write (that
 * one logs a done row for a killed agent). A transcript that cannot be read is no report, as at the merge.
 * @param {object} o the task
 * @param {{ rows: object[], find: (agent: string, row: object) => string|null, files?: object[], clients?: string[],
 *   digest?: (file: string, row: object) => string|null }} x
 *   rows: the time log rows. find: the transcript finder. files, clients: cli/tracks.mjs reviewFiles, fileReportClients
 */
function readReports(o, { rows, find, files = [], clients = [], digest = digestOf }) {
  const L = require('./queueLogic.js');
  const chosen = o.review_reviewers ?? [];
  const roles = RI.stepRoles(o); // which step such an agent answered for is in its text (reportsOf)
  const { secure, uncertainOnes } = L.agentsForTask(rows, o.id, { from: o.started ?? o.picked_at ?? o.added_at ?? null });
  const agents = [];
  for (const [list, sure] of [[secure, true], [uncertainOnes, false]])
    for (const a of list) {
      if (!chosen.includes(a.type) && !roles.has(a.type)) continue;
      const file = find(a.agent, a.row);
      const text = file ? digest(file, a.row) : null;
      if (text && (sure || L.missionNamesTask(text, o.id))) agents.push({ ...a, text });
    }
  return [...RI.reportsOf(agents, chosen, L), ...RI.fileReportsOf(files, chosen, L, { clients })];
}

/** The mission and the last answer of a transcript, streamed; null when it cannot be read. */
function digestOf(file, row) {
  try {
    const { readLines } = require('./clients/index.js').transcriptsOf(row);
    return require('./timeCost.js').transcriptDigest(readLines(file), { client: row }).text || null;
  } catch {
    return null; // error-ignored: no report, as the merge gate reads it
  }
}

/** The reviewer types that Ravenseat runs for this task now, as a command of a client. */
const liveRuns = (o, runsOf, now) => (runsOf ?? require('./reviewerStart.js').reviewRuns)(o, { now }).filter((r) => r.state === 'live').map((r) => r.role);

/** Does the task wait for the reports of a review now: in review, a package with reviewers, and no new round open? */
function awaitsReview(o) {
  return (
    o?.status === 'review' &&
    require('./logic/reviewHold.js').hasReviewers(o) &&
    Number.isFinite(Date.parse(RI.gateOf(o).since ?? '')) &&
    !require('./logic/attempt.js').hasOpen(o.attempts) &&
    !require('./reviewIdle.js').openContinueRound(o)
  );
}

/**
 * The reviewers the merge gate still misses, by name, or null when none is missing (or the task awaits no review).
 * @param {object} o the task
 * @param {{ reports: object[], rows?: object[], runsOf?: Function, tipOf?: () => string|null, exists: (file: string) => boolean, now?: number, cli?: string }} x
 *   tipOf: the branch's tip now, read only when a reviewer is missing. exists: is the reviewer's prompt file there?
 *   runsOf: the runs Ravenseat started for the task (default lib/reviewerStart.js reviewRuns)
 * @returns {{ id: string, missing: string[], total: number, done: number, short: string, line: string }|null}
 */
function missingReviewers(o, { reports, rows = [], runsOf, tipOf = () => null, exists, now = Date.now(), cli = 'ravenseat' }) {
  if (!awaitsReview(o)) return null;
  const gate = RI.gateOf(o);
  const p = RI.progress({ ...gate, reports });
  if (!p?.missing.length) return null;
  const path = require('node:path');
  const live = new Set([...require('./logic/reviewHold.js').reviewerRuns(o, rows, { now }).running.map((r) => r.type), ...liveRuns(o, runsOf, now)]);
  const stepOf = (t) => RI.stepBinding(o, gate.round, t);
  const maybe = p.missing.filter((t) => live.has(t) || live.has(stepOf(t).role));
  const fileOf = (t) => path.join(o.review_package, `reviewer-${t}.md`);
  const tip = tipOf();
  // Commits after the review, or a package that is gone: receive makes the start lines again.
  const ready = gate.sha && (!tip || tip === gate.sha) && p.missing.every((t) => exists(fileOf(t)));
  const next = ready
    ? `start only the missing one(s) again, with this first message: ${p.missing
        .map((t) => `${stepOf(t).step ? `${t} (agent ${stepOf(t).role})` : t}: "${RI.reviewerMessage(fileOf(t), RI.bindingLine({ sha: gate.sha, round: gate.round, ...stepOf(t) }))}"`)
        .join('; ')}`
    : `${cli} receive ${o.id}, then start the reviewers it names`;
  const names = p.missing.join(', ');
  return {
    id: o.id,
    missing: p.missing,
    total: p.total,
    done: p.done,
    short: `${p.done} of ${p.total} reviewers reported, missing ${names}`,
    line:
      `REVIEW MISSING ${o.id}: ${p.done} of ${p.total} reviewers reported; no report that counts from ${names}. ` +
      `${maybe.length ? `${maybe.join(', ')} started a short while ago and may still work: check that first. ` : ''}Next: ${next}`,
  };
}

/**
 * The pulse's items: each merge that was killed (one that stopped by itself has said why and left its block), and each
 * review where a reviewer is missing, none runs and nothing has happened for QUIET_MIN.
 * @param {object} queue
 * @param {{ mergeOf: (o: object) => object|null, reportsOf: (o: object) => object[], rows: () => object[], tipOf: (o: object) => string|null,
 *   runsOf?: Function, exists: (file: string) => boolean, skip?: Set<string>, now?: number, cli?: string }} x mergeOf:
 *   cutOffMerge with the caller's readers. runsOf: as for missingReviewers. skip: the ids another review line names already
 * @returns {{ id: string, line: string, once: { key: string, sig: string, kind: string }|null }[]} once: for lib/pulseSaid.js
 */
function cutOffItems(queue, { mergeOf, reportsOf, rows: rowsOf, runsOf, tipOf, exists, skip = new Set(), now = Date.now(), cli = 'ravenseat' }) {
  const RH = require('./logic/reviewHold.js');
  const { openBlockOf } = require('./logic/monitor.js');
  const out = [];
  for (const o of queue?.tasks ?? []) {
    if (o?.status !== 'review') continue;
    try {
      const cut = mergeOf(o);
      if (cut && !cut.stopped) {
        out.push({ id: o.id, line: cut.line, once: null });
        continue;
      }
      if (cut?.merged || skip.has(o.id) || o.picked_by || openBlockOf(o) || RH.mergeHeld(o, now) || !awaitsReview(o)) continue;
      const rows = rowsOf();
      const quiet = (t) => {
        const ms = Date.parse(t ?? '');
        return !Number.isFinite(ms) || now - ms >= QUIET_MIN * 60_000; // an unreadable time counts as quiet
      };
      if (!quiet(RI.gateOf(o).since) || RH.reviewerRuns(o, rows, { now }).running.length || liveRuns(o, runsOf, now).length) continue;
      const reports = reportsOf(o);
      if (!reports.every((r) => quiet(r.time))) continue;
      const m = missingReviewers(o, { reports, rows, runsOf, tipOf: () => tipOf(o), exists, now, cli });
      if (m) out.push({ id: o.id, line: m.line, once: { key: `review-missing ${o.id}`, sig: m.line, kind: 'stuck' } });
    } catch {
      continue; // error-ignored: this task gives no line; the rest of the pulse goes on
    }
  }
  return out;
}

/**
 * receive again on a commit whose review has begun: which reviewers have reported, so only the rest is started. Null for
 * a new review (another commit, other reviewers or a fix round since), and when nobody has reported.
 * @param {object} o the task as it was before this receive
 * @param {{ tip: string, mergeBase: string|null, reviewers: string[], reports: () => object[], now?: string }} x
 *   reports: read only when the review is the same one
 */
function alreadyReportedLine(o, { tip, mergeBase, reviewers, reports, now = new Date().toISOString() }) {
  const record = require('./deltaReview.js').reviewRecord({ tip, mergeBase, now, reviewers, prev: o });
  if (!tip || !record || record.review_at !== o?.review_at) return null;
  const gate = { ...RI.gateOf({ ...o, ...record }), reports: reports() };
  // One at a time, by the merge's own rule; progress is null for a reviewer the merge never waits for (reviewer-light).
  const answered = (r) => r.report && !r.incomplete && r.bound?.sha === gate.sha && r.bound.round === gate.round;
  const isIn = (t) => {
    const p = RI.progress({ ...gate, required: [t] });
    return p ? p.done === 1 : gate.reports.some((r) => r.type === t && answered(r));
  };
  const inNow = reviewers.filter(isIn);
  if (!inNow.length) return null;
  const rest = reviewers.filter((t) => !inNow.includes(t));
  return (
    `ALREADY REPORTED ${o.id}: ${inNow.join(', ')} (this commit and round; do not start again). ` +
    (rest.length ? `Start only: ${rest.join(', ')}.` : 'Every reviewer has reported.')
  );
}

module.exports = { QUIET_MIN, cutOffMerge, readReports, awaitsReview, missingReviewers, cutOffItems, alreadyReportedLine };
