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
// compare. Old entries without the fields never give a plateau, and a round with no recorded agent start is skipped
// (RCV-1, PLATEAU-NOAGENT-1, roundRan): it is no sign that the track is stuck, so the caller prints a restart hint.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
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
    return `${kind}:${doneCheck.exit ?? '-'}:${hashOf((doneCheck.tail ?? []).map(normalizeLine))}${filesPart(doneCheck.tail)}`;
  }
  if (gateCheck) return `gate:${gateCheck.exit ?? '-'}:${hashOf((gateCheck.tail ?? []).map(normalizeLine))}${filesPart(gateCheck.tail)}`;
  const f = typeof findingsText === 'string' ? findingsText.trim() : '';
  if (f) return `findings:${hashOf(f.split(/\r?\n/).map(normalizeLine))}`;
  return null;
}

/** The most failing test files a signature carries; more and it carries none (no load verdict on it). */
const SIGNATURE_MAX_FILES = 10;
const FILES_MARK = '|files=';
/** A file name the signature may carry: plain path characters, so the list splits back on commas. */
const PLAIN_FILE = /^[\w@+./-]+$/;

/**
 * FIXUSER-5 (FR-112): the failing test files the output tail names (lib/deltaClass.js failingTestFiles: only when the
 * output accounts for every failure), as the signature's last part `|files=a,b`; '' when not known. Stored on the
 * round's `resumed` entry with the signature, so the next round can tell a load red (other files on the same commit)
 * from a code red without a new field.
 */
function filesPart(tail) {
  const files = require('./deltaClass.js').failingTestFiles((tail ?? []).join('\n'));
  if (!Array.isArray(files) || !files.length || files.length > SIGNATURE_MAX_FILES || !files.every((f) => PLAIN_FILE.test(f))) return '';
  return `${FILES_MARK}${[...files].sort().join(',')}`;
}

/** The failing test files a signature carries (filesPart), or null. */
function signatureFiles(signature) {
  const s = typeof signature === 'string' ? signature : '';
  const i = s.indexOf(FILES_MARK);
  if (i < 0) return null;
  const files = s.slice(i + FILES_MARK.length).split(',').filter(Boolean);
  return files.length ? files : null;
}

/**
 * Was the red that starts this round a load red (lib/trackFlaky.js loadRedVerdict): the same commit as the previous
 * round's, failing on other test files only? Then it is no sign of being stuck (FR-112).
 */
function loadRound(prev, { tip = null, signature = null } = {}) {
  return require('./trackFlaky.js').loadRedVerdict({
    before: { sha: prev?.tip ?? null, files: signatureFiles(prev?.signature) },
    now: { sha: tip, files: signatureFiles(signature) },
  }).load;
}

/** The owner question id, within the 40-character id rule (like capQuestionId in doneCheck.js). */
function plateauQuestionId(id, n) {
  const suffix = `.plateau${n}`;
  return `${String(id).slice(0, 40 - suffix.length)}${suffix}`;
}

/**
 * Did the agent of a round run? RCV-1 (plans/reports/stops-2026-12-09.md, R2): on 09.12 receive wrote a fix round on a
 * gate that had only timed out; no agent ever ran it, so the tip did not move, and the plateau read that as "committed
 * nothing" and asked the owner. PLATEAU-NOAGENT-1 (CLEANUP-1, 13.12): the same happened for a round with no attempt at
 * all, which used to count. Now a round counts only when the attempts record an agent start for it:
 *   - an attempt of that round (logic/attempt.js: `round`, `started`) has a start, or
 *   - receive read a report the round's own agent wrote (`artifacts.report` in the round's folder, `<id>-r<round>`, as
 *     logic/resume.js findTrackReport names it): without the time log rows (the hook missing, or a row with no label)
 *     no attempt gets `started`, and the report is proof that an agent ran, or
 *   - the round continued an agent (`entry.mode` 'continue', `entry.agent`) whose attempt recorded a start: a continued
 *     round has no attempt of its own, the agent it continued is the one that ran.
 * A round with no such record never ran as far as the queue can tell (a reservation that expired or was superseded, a
 * round receive wrote that no agent picked up, a task from before attempts): it is no sign of being stuck.
 * `id` is the task id; `entry` the round's `resumed` entry (optional).
 */
function roundRan(round, attempts, id = null, entry = null) {
  const list = (Array.isArray(attempts) ? attempts : []).filter(Boolean);
  if (list.some((x) => x.round === round && (x.started || reportOfRound(x.artifacts?.report, id, round)))) return true;
  // AUD-B3-6 (FR-137, LOCK-GUARD-1 17.12): round 2 continued the agent of round 1, which had ended at 10:18; the round
  // was written at 10:20 and never ran, yet that old start counted it. The continued agent counts only when it was
  // still running, or ended, after the round was written.
  const since = Date.parse(entry?.time ?? '');
  const after = (x) => !Number.isFinite(since) || !x.ended || Date.parse(x.ended) >= since;
  return entry?.mode === 'continue' && !!entry.agent && list.some((x) => x.started && x.session_id === entry.agent && after(x));
}

/**
 * The last fix round with the fields whose agent never ran, when it is the newest such round (no plateau is asked for
 * it): the caller prints a restart hint instead of a question. Null otherwise.
 */
function neverRanRound(o, { attempts = undefined } = {}) {
  const fixes = (o?.resumed ?? []).filter((r) => r?.reason === 'fix' && (r.tip || r.signature));
  const last = fixes.at(-1);
  if (!last) return null;
  return roundRan(last.round, attempts ?? o?.attempts, o?.id ?? null, last) ? null : last.round;
}

/** The restart hint for a fix round that never had an agent start (neverRanRound). */
function restartHint(id, round) {
  return (
    `NOTE: fix round ${round} of ${id} has no recorded agent start, so it is not counted as stuck (no plateau question). ` +
    `If its agent was never launched, start that round's agent (the Agent call its resume printed) instead of paying ` +
    `for another round.`
  );
}

/**
 * The findings file of a fix round. One name is written: `findings-<id>-r<N>.md` (cli/run.mjs, docs/orchestration.md).
 * The old name `<id>-findings-r<N>.md` is still read (PLATEAU-NOAGENT-1).
 */
function roundFindingsName(id, round) {
  return `findings-${id}-r${round}.md`;
}

/** The old name, read only. */
function legacyFindingsName(id, round) {
  return `${id}-findings-r${round}.md`;
}

/**
 * The findings file of the round in `dir`: the written name first, then the old one; null when neither exists.
 * `exists` is injected (fs.existsSync in the caller) so this stays pure.
 */
function roundFindingsIn(dir, id, round, exists) {
  if (!dir || !id || !(round > 0) || typeof exists !== 'function') return null;
  for (const name of [roundFindingsName(id, round), legacyFindingsName(id, round)]) {
    const p = path.join(dir, name);
    if (exists(p)) return p;
  }
  return null;
}

/**
 * KS-S7 light review L1: the line resume prints when a fix round reads its own findings file without --findings-file.
 * The file may be left from an earlier attempt of the same round, so the line names it and its age (mtime). Pure.
 * @param {string} file the chosen path
 * @param {number|null} mtimeMs its modification time, or null when unknown
 * @param {number} now
 */
function pickedFindingsLine(file, mtimeMs, now) {
  let age = 'age unknown';
  if (Number.isFinite(mtimeMs) && Number.isFinite(now)) {
    const min = Math.max(0, Math.floor((now - mtimeMs) / 60_000));
    const d = Math.floor(min / 1440);
    const h = Math.floor((min % 1440) / 60);
    const m = min % 60;
    age =
      min < 1 ? 'written under a minute ago' : `written ${d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`} ago`;
  }
  return `Findings: ${file} (${age}; read because no --findings-file was given: pass --findings-file <file> if this is an old one).`;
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
  const prev = [...fixes].reverse().find((r) => (r.tip || r.signature) && roundRan(r.round, known, o?.id ?? null, r));
  if (!prev) return null;
  // FIXUSER-5 (FR-112): the same commit red on other test files is load, not a stuck track: never a plateau.
  if (loadRound(prev, { tip, signature })) return null;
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

module.exports = {
  normalizeLine,
  failureSignature,
  signatureFiles,
  loadRound,
  plateauQuestionId,
  roundRan,
  neverRanRound,
  restartHint,
  roundFindingsName,
  legacyFindingsName,
  roundFindingsIn,
  pickedFindingsLine,
  plateauOf,
  plateauQuestion,
  plateauOn,
};
