// =============================================================
// fixPlateau.js: the fix-round plateau.
//
// A fix round costs a whole track session. Two signs that the next round will not help:
//   - the branch tip did not move since the previous fix round started (that round committed nothing), or
//   - the failure now is the same as the failure before the previous fix round (same kind, exit and output tail).
// Then the queue asks the owner before the next round, instead of paying for more of the same until the cap.
//
// Pure functions only. cli/run.mjs (cmdResume) reads the tip with git, builds the signature from the same done check
// and gate check it writes into the fix file, and stores both on the new `resumed` entry, so the next round can
// compare. Old entries without the fields never give a plateau, and a round whose agent never ran is skipped (RCV-1,
// roundRan): it is no sign that the track is stuck.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const DC = require('./doneCheck.js');

/**
 * Normalizes one output line so that noise between two runs of the same failure does not count: ANSI colours,
 * durations, clock times, ISO timestamps and hex shas. Plain counts ("2 failed") are kept on purpose: a change there is
 * progress.
 */
function normalizeLine(line) {
  return String(line ?? '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(\.\d+)?z?/g, '#ts')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, '#clock')
    .replace(/\b\d+(\.\d+)?\s?(ms|s|sec|secs|seconds)\b/g, '#t')
    .replace(/\b[0-9a-f]{7,40}\b/g, (m) => (/[a-f]/.test(m) && /\d/.test(m) ? '#h' : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function hashOf(parts) {
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 12);
}

/**
 * A short signature of the failure that starts this fix round, or null without one. The done check wins over the gate
 * check, which wins over review findings, the same order as the fix file. Two equal signatures mean the same failure.
 */
function failureSignature({ doneCheck = null, gateCheck = null, findingsText = null } = {}) {
  if (doneCheck) {
    const kind = doneCheck.timedOut ? 'done-timeout' : 'done';
    return `${kind}:${doneCheck.exit ?? '-'}:${hashOf((doneCheck.tail ?? []).map(normalizeLine))}`;
  }
  if (gateCheck) return `gate:${gateCheck.exit ?? '-'}:${hashOf((gateCheck.tail ?? []).map(normalizeLine))}`;
  const f = typeof findingsText === 'string' ? findingsText.trim() : '';
  if (f) return `findings:${hashOf(f.split(/\r?\n/).map(normalizeLine))}`;
  return null;
}

/** The owner question id, within the 40-character id rule (like capQuestionId in doneCheck.js). */
function plateauQuestionId(id, n) {
  const suffix = `.plateau${n}`;
  return `${String(id).slice(0, 40 - suffix.length)}${suffix}`;
}

/**
 * Did the agent of a round run? RCV-1 (plans/reports/stops-2026-12-09.md, R2): on 09.12 receive wrote a fix round on a
 * gate that had only timed out; no agent ever ran it, so the tip did not move, and the plateau read that as "committed
 * nothing" and asked the owner. A round counts only when an attempt of that round (logic/attempt.js: `round`, `started`,
 * `ended`) has both a start and an end. A round with attempts but none that started and ended never ran (a reservation
 * that expired, was superseded, or was closed by receive without a start). A round with no attempt of its own cannot be
 * told (a continued agent, a client without attempts, a task from before attempts) and counts as before.
 * A round also counts when receive read a report the round's own agent wrote (`artifacts.report` in the round's folder,
 * `<id>-r<round>`, as logic/resume.js findTrackReport names it): without the time log rows (the hook missing, or a row
 * with no label) no attempt ever gets `started`, and the plateau would be off without a word. The report is proof that
 * an agent ran; a never-run round has none of its own (receive then reads an older round's report). `id` is the task id.
 */
function roundRan(round, attempts, id = null) {
  const own = (Array.isArray(attempts) ? attempts : []).filter((x) => x && x.round === round);
  if (!own.length) return true;
  return own.some((x) => (x.started && x.ended) || reportOfRound(x.artifacts?.report, id, round));
}

/** Is `report` (a path) in the round's own folder `<id>-r<round>`? Both separators, as the path came from any client. */
function reportOfRound(report, id, round) {
  if (!id || !report || !(round > 0)) return false;
  const parts = String(report).split(/[\\/]+/).filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 2] === `${id}-r${round}`;
}

/**
 * Is the task on a plateau? Compares the round about to start with the LAST fix round that has the fields and whose
 * agent ran (roundRan).
 * @param o the task (o.resumed holds the earlier rounds, o.attempts the attempts)
 * @param now { tip, signature } for the round about to start; `attempts` replaces o.attempts (the caller's list after
 *   the time log rows, logic/attempt.js deriveRunning, so a stop row not yet in queue.json counts)
 * @returns {{ kind: 'tip'|'failure', previous: number, questionId: string } | null}
 */
function plateauOf(o, { tip = null, signature = null, attempts = undefined } = {}) {
  const fixes = (o?.resumed ?? []).filter((r) => r?.reason === 'fix');
  const known = attempts ?? o?.attempts;
  const prev = [...fixes].reverse().find((r) => (r.tip || r.signature) && roundRan(r.round, known, o?.id ?? null));
  if (!prev) return null;
  const questionId = plateauQuestionId(o.id, fixes.length);
  if (tip && prev.tip && tip === prev.tip) return { kind: 'tip', previous: prev.round, questionId };
  if (signature && prev.signature && signature === prev.signature) return { kind: 'failure', previous: prev.round, questionId };
  return null;
}

/** The owner question (the input for queueLogic.setQuestion) on a plateau. */
function plateauQuestion(o, p) {
  const seen =
    p.kind === 'tip'
      ? `fix round ${p.previous} ended with no new commits on the branch`
      : `the check fails with the same failure as before fix round ${p.previous}`;
  return {
    [p.questionId]: {
      type: 'question',
      text:
        `${o.id} (${o.title ?? ''}) looks stuck: ${seen}. Another round of the same is likely to cost a session without ` +
        'progress. Should the queue start another fix round, or do you take it over, split it or cancel it?',
      recommendation: DC.STUCK_CHOICES[0],
      choices: [...DC.STUCK_CHOICES],
      source: `fix-round plateau (${o.id})`,
      // The card (audit gap 3): the same choices and consequence lines as the fix-round cap (doneCheck.js).
      category: 'technical',
      context:
        `Before each fix round the queue compares it with the last one; ${o.id} made no progress, so another round of ` +
        'the same is likely to cost a session for nothing. Read the last report and the fix file before you answer. ' +
        'Off for the queue: "fixPlateau": false in queue.config.json.',
      ...DC.stuckLines(o.id, p.questionId),
    },
  };
}

/** On unless the config says "fixPlateau": false. */
function plateauOn(cfg = {}) {
  return cfg?.fixPlateau !== false;
}

module.exports = { normalizeLine, failureSignature, plateauQuestionId, roundRan, plateauOf, plateauQuestion, plateauOn };
