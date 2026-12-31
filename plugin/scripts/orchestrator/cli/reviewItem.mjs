// =============================================================
// cli/reviewItem.mjs: the review items on a task (lib/reviewItems.js): registration from the reviewer transcripts (and
// the file reports of reviewers run by hand in another client, CLW-3), the
// merge gate, and `ravenseat review-item`, which lists them and closes them.
//
//   ravenseat review-item <task> [--json]                                 the items, open first, with the commands
//   ravenseat review-item <task> <item> --commit <sha>                    fixed in a commit on the base branch
//                                       [--fixed-elsewhere "<why>"]      ... that fixed it in another file (IN-10c #2)
//   ravenseat review-item <task> <item> --done "<what>"                   fixed outside git (a dashboard, a setting): FB-1 #72
//   ravenseat review-item <task> <item> --task <id>                       placed in another (unfinished) task
//   ravenseat review-item <task> <item> --batch                           placed in the review-rest batch task
//   ravenseat review-item <task> <item> --reject <code> --note "<why>"    rejected: false-positive, pre-existing,
//                                                                          duplicate or wont-fix, and one sentence
//   ravenseat review-item <task> --defer-all-L                            every open deferrable LOW into one batch task
//   ravenseat review-item <task> --round <n> --commit <sha>               every open item of round n that commit fixed
//   ravenseat review-item <task> --map "<item>=<task|batch|fixed:sha>,..."  many items placed in one call, all or nothing
//
// <item> is the key (reviewer-security#2:M1) or a code only one item has; with several of them the one way to close goes
// for all, and one that cannot be closed refuses the whole call (closePicks). Every close is logged in the changelog (so
// `ravenseat undo` takes it back), keeps the time and --by on the item, and writes one row to the finding log
// (lib/findingLog.js) with the disposition. A failed log write is said, never a stop: the item on the task is the record.
// Refused from inside a track worktree whatever --by says: a track does not close its own review. A queue agent never
// gets here at all (the push guard's allow-list, lib/pushGuard.js, does not have the command).
//
// --batch and --defer-all-L add the findings to an open review-rest task of the same project and domain (as an addition
// to its mission), or make one with `ravenseat add` (class K, low value, the batch queue in full mode). One call, one
// task, however many LOWs: the step the orchestrator used to do by hand.
//
// Every `review-item` call (outside a track worktree) first reads the reviewers' answers in (IN-10 #44), so the items
// exist before merge and can be closed or deferred there.
//
// FIXCAP-EARLY-1: when every chosen reviewer has reported and the next fix round needs the owner, the call ends with that
// question in full (askCapEarly; `resume` would ask the same one). A close that leaves it nothing to ask about takes it
// away, or closes it without an answer when the owner has seen it (settleRoundQuestions, FIXCAP-MOOT-1); a MEDIUM or HIGH
// closed any other way than fixed keeps a seen one open.
//
// SCOPE-ASK-1: a HIGH or MEDIUM of class scope-drift is never closed without a fix, or moved, by --reject, --task, --batch
// or --map alone: it stays open and one owner question is asked (askOwnerScope); resolve does what the owner answers.
//
// Used by: queue.mjs (dispatch), cli/merge.mjs (register, gate), cli/run.mjs (resume --reason fix registers),
// cli/owner.mjs (logClosed),
// cli/merge/receive.mjs (registerBeforeReceive, noteGivenReview), hook-time.mjs (askCapEarly, after a reviewer stops).
// Tested in: __tests__/reviewItemsFlow.test.ts.
// =============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  a,
  autoAcceptContext,
  BASE,
  branchFor,
  byName,
  CLI,
  CONFIG,
  die,
  edit,
  editLogged,
  git,
  HERE,
  L,
  positional,
  read,
  readMission,
  require,
  undoHint,
  val,
} from './context.mjs';
import { fileReportClients, readTimeLog, reviewFiles, reviewReportsFor, taskAgents } from './tracks.mjs';
import { trackBranchHere } from './taskEdit.mjs';

const RI = require('./lib/reviewItems.js');
const RP = require('./lib/reviewItemPaths.js');
const QA = require('./lib/queueArchive.js');
const AA = require('./lib/autoAgreed.js');
const HOT = require('./lib/hotspots.js');
/** The cap of the queue.mjs add child (LH-T6). */
const CHILD_TIMEOUT_MS = 120_000;
const FLOG = require('./lib/findingLog.js');
const LM = require('./lib/liteMode.js');
const DC = require('./lib/doneCheck.js');
const ER = require('./lib/errorRoute.js');
const AU = require('./lib/autonomy.js');

// OUTPUT-REPEAT-1: two lines after an error (the ways to close one item, and the help command that has every form).
const USE =
  '\nreview-item <task> <item> [<item> ...] --commit <sha> | --done "<what>" | --task <id> | --batch | --reject <code> --note "<why>"' +
  `\nEvery form (--round, --map, --defer-all-L, --fixed-elsewhere, --json): ${CLI} help review-item`;

/**
 * The reviewer reports of a task: one per reviewer transcript, with the type, the time its last done row was written,
 * the parsed report (null when the answer has no FINDINGS) and the review binding in its prompt (`bound`, REVIEW-SHA-1).
 * A reviewer type the plugin does not know still counts when receive chose it (a custom helper). Every report is kept
 * (the history); the merge gate (RI.mergeGate) counts only the ones bound to the current commit and round.
 * CLW-3: plus one per file report a reviewer run by hand in Codex or Antigravity left in the review folder
 * (<scratchpad>/rev-<id>/review-<type>-<client>.md, with the binding line of its prompt copied in; cli/tracks.mjs
 * reviewReportsFor and lib/reviewItems.js fileReportsOf).
 */
export function reviewReports(o) {
  return reviewReportsFor(o);
}

/** A whole item key, as in `reviewer-tests#1:M1`. */
const KEY = '[a-z][a-z0-9-]*#\\d+:[a-z0-9-]+';
const FIXED_LINE = new RegExp(`^(?:[-*]\\s+)?FIXED:\\s*(${KEY}(?:\\s*,\\s*${KEY})*)\\.?$`, 'i');

/**
 * FR-157: the item keys a reviewer's answer names as fixed, from its `FIXED: <key>, <key>` lines (lib/deltaReview.js asks
 * for them). A line with anything else on it ("partly", "all of them", a range) names nothing, and a line inside a code
 * fence is a quote, not the reviewer's word. A key another FIXED line names with an unclear note (fixedNames) is not named
 * as fixed: the reviewer said both. Pure.
 * @param {string|null|undefined} answer @returns {string[]} lower case
 */
export function fixedKeys(answer) {
  const out = new Set();
  for (const line of answerLines(answer)) {
    const m = FIXED_LINE.exec(line);
    if (m) for (const k of m[1].split(',')) out.add(k.trim().toLowerCase());
  }
  for (const { name, clear } of fixedNames(answer)) if (!clear) out.delete(name);
  return [...out];
}

/** The lines of an answer outside its code fences, trimmed and without backticks and bold marks. Pure. */
function answerLines(answer) {
  const out = [];
  let fenced = false;
  for (const raw of String(answer ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced) out.push(line.replace(/`|\*\*/g, ''));
  }
  return out;
}

/** One name on a FIXED line: a whole key or a short code (L1), with or without a note in brackets after it. */
const FIXED_NAME = `(?:${KEY}|[HML]\\d+)(?:\\s*\\((?:[^()]|\\([^()]*\\))*\\))?`;
const EACH_NAME = new RegExp(FIXED_NAME, 'gi');
const NAMES_LINE = new RegExp(`^(?:[-*]\\s+)?FIXED:\\s*(${FIXED_NAME}(?:(?:\\s*[.,;]\\s*|\\s+and\\s+)${FIXED_NAME})*)\\.?$`, 'i');
/**
 * A clear note: empty, or only places (`demo.js:90`, `demo.js line 90`) and flags (`--owner-said`, `leading --owner-said or
 * --reading`), several with a comma or "and". A closed rule, not a list of doubting words: any other word can be a doubt
 * ("I assume"), so it leaves the item open.
 */
const PLACE = '[\\w@./\\\\-]+\\.[a-z][a-z0-9]*(?::|\\s+line\\s+)\\d+';
const FLAG = '(?:(?:leading|trailing)\\s+)?--[a-z][a-z0-9]*(?:-[a-z0-9]+)*';
const NOTED = `(?:${PLACE}|${FLAG}(?:\\s+or\\s+${FLAG})*)`;
const CLEAR_NOTE = new RegExp(`^\\(\\s*(?:${NOTED}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${NOTED})*)?\\s*\\)$`, 'i');

/**
 * FRIC-FIXED-1 (FR-192): the names on FIXED lines in the form reviewers write by themselves, `FIXED: M1 (a.js:3). L1
 * (b.js:9).`, which fixedKeys does not read. `clear` is false when a note holds more than places and flags (CLEAR_NOTE); a name written
 * twice is clear only when both are. A line with anything else on it names nothing. What a name means is decided by
 * withShortNames and, for a whole key of the reviewer's own, ownFixedKeys. Pure.
 * @param {string|null|undefined} answer @returns {{ name: string, clear: boolean }[]} lower case
 */
export function fixedNames(answer) {
  const out = new Map();
  for (const line of answerLines(answer)) {
    const m = NAMES_LINE.exec(line);
    if (!m || FIXED_LINE.test(line)) continue;
    for (const [entry] of m[1].matchAll(EACH_NAME)) {
      const at = entry.indexOf('(');
      const name = (at < 0 ? entry : entry.slice(0, at)).trim().toLowerCase();
      const note = at < 0 ? null : entry.slice(at);
      const clear = note === null || CLEAR_NOTE.test(note.trim());
      out.set(name, clear && out.get(name) !== false);
    }
  }
  return [...out].map(([name, clear]) => ({ name, clear }));
}

/**
 * Can this name on a FIXED line of a `type` reviewer mean the item with this key (both lower case)? A short name means only
 * the reviewer's own; another client's or a repeated run's L1 has a prefix in its code (codex-L1) and counts too. Pure.
 */
function canMean(type, name, key) {
  if (name.includes('#')) return key === name;
  const code = key.slice(key.indexOf(':') + 1);
  return key.startsWith(`${type.toLowerCase()}#`) && (code === name || code.endsWith(`-${name}`));
}

/**
 * CDX-FIXED-CLOSE-1: does this report say that the item with these keys (lower case) is fixed, by a whole key, bare or with a
 * clear note? A name with an unclear note that can mean the item is a doubt, and then it does not. Pure.
 */
function saysFixed(r, keys) {
  const names = r.report?.names ?? [];
  if (names.some((n) => !n.clear && keys.some((k) => canMean(r.type, n.name, k)))) return false;
  return keys.some((k) => (r.report?.fixed ?? []).includes(k) || names.some((n) => n.clear && n.name === k));
}

/**
 * FRIC-FIXED-1: the reports with the names of fixedNames that mean exactly one item, an open one, put in `report.fixed`
 * as its key, for namedDeltaCloses, whose rules all stand (the recorded review, a later round, green). Such a name speaks
 * only for the reviewer's own type. Fail closed: a name that is unclear, can mean two items of any round, open or closed
 * (the reviewer may mean the newer L1 that is closed, not the older open one), is also a finding of that
 * report, or means an item another reviewer shares or (a short name) one that came after the review began stays open and is
 * in `left`, with why and the open items (`keys`); a name that means no open item says nothing. Call it with the report's
 * own findings already on the task. Pure.
 * @param {object} o the task @param {object[]} reports deltaReports' answer
 * @returns {{ reports: object[], left: { type: string, name: string, why: string, keys: string[] }[] }}
 */
export function withShortNames(o, reports) {
  const left = [];
  const named = new Map();
  for (const r of closingReports(o, reports)) {
    if (!(r.bound.round > 1) || !r.report.names?.length) continue;
    const type = r.type.toLowerCase();
    const keysOf = (x) => [x.key, ...(x.also ?? [])].map((k) => String(k).toLowerCase());
    const own = (k) => k.startsWith(`${type}#`);
    const codeOf = (k) => k.slice(k.indexOf(':') + 1);
    const asked = r.report.names.map(({ name, clear }) => {
      const whole = name.includes('#');
      const isIt = (k) => (whole ? k === name : own(k) && codeOf(k) === name);
      // A code with a prefix (codex-L1) only makes the short name unclear.
      return { name, clear, whole, isIt, hits: (o.review_items ?? []).filter((x) => keysOf(x).some((k) => canMean(type, name, k))) };
    });
    // Every key a doubt can mean, collected first: the order and the spelling (short or whole) of the names do not matter.
    const doubted = new Set(asked.filter((n) => !n.clear).flatMap((n) => n.hits.flatMap(keysOf)));
    const fixed = new Set((r.report.fixed ?? []).filter((k) => !doubted.has(k)));
    const notFixed = [];
    for (const { name, clear, whole, isIt, hits } of asked) {
      if (!hits.some((y) => y.status === 'open')) continue;
      const [x] = hits;
      if (clear && hits.length === 1 && keysOf(x).some((k) => doubted.has(k))) continue; // the doubt's own line says it
      const why =
        hits.length > 1
          ? `it can mean ${hits.map((y) => `${y.key}${y.status === 'open' ? '' : ' (closed)'}`).join(' or ')}`
          : !clear
            ? 'its note holds more than places (file:line) and flags (--name)'
            : (!whole && (r.report.items ?? []).some((f) => String(f.code).toLowerCase() === name)) ||
                keysOf(x).some((k) => Number(/#(\d+):/.exec(k)?.[1]) >= r.bound.round) // a finding of this round joined it
              ? 'the same report lists it as a finding'
              : !keysOf(x).every(own)
                ? `${x.key} is another reviewer's finding too`
                : !keysOf(x).some(isIt)
                  ? `${x.key} is not that name`
                  : x.late && !whole
                    ? `${x.key} came after that review began`
                    : null;
      if (why) notFixed.push({ name, why, hits });
      else fixed.add(x.key.toLowerCase());
    }
    // A line only for a name with an open item that no other name says is fixed.
    const open = (y) => y.status === 'open' && !keysOf(y).some((k) => fixed.has(k));
    for (const { name, why, hits } of notFixed) if (hits.some(open)) left.push({ type: r.type, name, why, keys: hits.filter(open).map((y) => y.key) });
    named.set(r, { ...r, report: { ...r.report, fixed: [...fixed] } });
  }
  return { reports: (reports ?? []).map((r) => named.get(r) ?? r), left };
}

/** The task's reviewer reports with the keys each answer names as fixed; read only when one is a later round's. */
function deltaReports(id, reports) {
  const o = read().tasks.find((x) => x.id === id);
  if (!o || !reports.some((r) => RI.reportRound(o, r) > 1)) return [];
  const logic = {
    ...L,
    reportFindings: (answer) => {
      const report = L.reportFindings(answer);
      return report && { ...report, fixed: fixedKeys(answer), names: fixedNames(answer), notFixed: notFixedNames(answer) };
    },
  };
  return [
    ...RI.reportsOf(taskAgents(o), o.review_reviewers, logic),
    ...RI.fileReportsOf(reviewFiles(o), o.review_reviewers, logic, { clients: fileReportClients() }),
  ];
}

/**
 * The newest report of each reviewer type, bound to the review the task recorded (the commit AND the round of RI.gateOf).
 * A transcript wins over a file report of the same type, as in the merge gate (lib/reviewItems.js reviewGate). Why: any
 * other binding was taken at its word, so a file in the review folder with a made-up commit and round closed findings.
 * Fail closed: no recorded review, a report without a readable time, or a newer report of the type that is not the
 * recorded review's gives the type none (an unbound file never holds a transcript). Pure.
 * @param {object} o the task @param {object[]} reports
 * @returns {{ pick: object, all: object[] }[]} all: each client's newest report bound to this review (pick is one of them)
 */
function recordedReports(o, reports) {
  const { sha, round } = RI.gateOf(o);
  if (!sha || !Number.isInteger(round)) return [];
  const timed = (reports ?? []).filter((r) => r?.type).map((r) => {
    const at = Date.parse(r.time);
    return { r, at: Number.isFinite(at) ? at : null };
  });
  const out = [];
  for (const type of new Set(timed.map((x) => x.r.type))) {
    const ofType = timed.filter((x) => x.r.type === type);
    if (ofType.some((x) => x.at === null)) continue;
    const mine = ofType.sort((p, q) => p.at - q.at).map((x) => x.r);
    const bound = mine.filter((r) => r.bound?.sha === sha && r.bound.round === round);
    const pick = bound.filter((r) => !r.file).at(-1) ?? bound.at(-1);
    if (!pick || pick !== mine.filter((r) => pick.file || !r.file).at(-1)) continue;
    out.push({ pick, all: RI.newestPerClient(bound) });
  }
  return out;
}

/**
 * The reports that may close findings: per reviewer type at most one (recordedReports). AUDIT-1812D-FLOW-1: the type gets
 * none while any client's newest report bound to this review is not green, a transcript's beside a file's too: one report
 * per type hid what another client still holds. Pure.
 * @param {object} o the task @param {object[]} reports @returns {object[]}
 */
export function closingReports(o, reports) {
  return recordedReports(o, reports).filter((x) => x.all.every(RI.isGreen)).map((x) => x.pick);
}

/**
 * ASK-LESS-1 (owner 24.12): the open items whose own reviewer says in its newest report that they are fixed (a FIXED line,
 * `report.fixed`), also when that report has other findings, so it is not green. closeByDelta closes them, and
 * lib/doneCheck.js fixCap does not ask the owner again about one that is answered. Fail closed: only the recorded review of a later round (recordedReports), read with all three counts; each
 * client's newest report there, of every reviewer that raised the item, must name it, by any key it has (`also` too):
 * reviewers name the first key of a joined finding, so asking for every key left a verified fix open. CDX-FIXED-CLOSE-1: also
 * an item that could not be read (`invalid`): its own reviewer knows what it was; no other reviewer's line closes it. Pure.
 * @param {object} o the task @param {object[]} reports deltaReports' answer @returns {string[]} the item keys
 */
export function ownFixedKeys(o, reports) {
  const byType = new Map(recordedReports(o, reports).map((x) => [x.pick.type.toLowerCase(), x]));
  const fixed = (x) => {
    const keys = [x.key, ...(x.also ?? [])].map((k) => String(k).toLowerCase());
    return keys.every((key) => {
      const [, type, round] = /^([^#]+)#(\d+):[^#]+$/.exec(key) ?? [];
      const own = byType.get(type);
      return !!own && Number(round) < own.pick.bound.round && own.all.every((r) => !r.incomplete && saysFixed(r, keys));
    });
  };
  return RI.openItems(o).filter(fixed).map((x) => x.key);
}

/** ownFixedKeys for `resume --reason fix`, with the reports read now. A failed read names nothing, so the owner is asked as before. */
export function fixedByOwnReviewer(o) {
  try {
    return ownFixedKeys(o, deltaReports(o.id, reviewReports(o)));
  } catch (e) {
    console.error(`NOTE: the FIXED lines of the reviews of ${o.id} could not be read (${e?.message ?? e}); the owner is asked as if there were none.`);
    return [];
  }
}

/** RI.greenDeltaCloses on the reports that may close findings (closingReports), with all three counts. Pure. */
export function greenCloses(o, reports) {
  return RI.greenDeltaCloses(o, closingReports(o, reports).filter((r) => !r.incomplete));
}

/**
 * FR-157: the open items a green delta review closes by naming them (`report.fixed`), other reviewers' too and
 * whatever the severity. Why: a finding of a reviewer the next round did not run (reviewer-tests) stayed open although
 * two others had verified its fix. Fail closed: only a report of the recorded review (closingReports), of a later
 * round, all counts there and H=0 and M=0; only the exact keys; only an item whose every key (`also` too) is of an
 * earlier round; and never while a reviewer that raised it has a report of that round or later that is not green, the
 * newest of each client (beside a transcript, a file counts only with its binding). A report written as a file closes
 * only an item whose every key is of its own reviewer type, a transcript any item it names: anyone who can write the review folder can copy the binding,
 * so a file never speaks for another reviewer (greenDeltaCloses has that limit for every report).
 * Friction: none, it only closes. Pure.
 * @param {object} o the task @param {object[]} reports deltaReports' answer
 * @returns {{ key: string, ref: string, note: string }[]}
 */
export function namedDeltaCloses(o, reports) {
  const recorded = RI.gateOf(o).round;
  const timed = (reports ?? []).filter((r) => r?.type).map((r) => ({ r, at: Date.parse(r.time) })); // node-safety-ok: checked with Number.isFinite on the next line
  if (timed.some((x) => !Number.isFinite(x.at))) return []; // which report is the newest is unknown: nothing closes
  const later = timed.filter((x) => RI.reportRound(o, x.r) >= recorded).sort((p, q) => p.at - q.at).map((x) => x.r);
  const green = RI.isGreen;
  /** Does any client's newest report of this type, of the recorded round or later, still hold something? */
  const typeHolds = (type) => {
    const mine = later.filter((r) => r.type === type);
    const transcript = mine.some((r) => !r.file);
    return !RI.newestPerClient(mine.filter((r) => !r.file || !transcript || r.bound)).every(green);
  };
  const out = [];
  for (const r of closingReports(o, reports)) {
    const { type } = r;
    const { round } = r.bound;
    if (!(round > 1) || !green(r)) continue;
    const names = new Set(r.report.fixed ?? []);
    for (const x of RI.openItems(o)) {
      if (x.invalid || out.some((c) => c.key === x.key)) continue;
      const keys = [x.key, ...(x.also ?? [])].map((k) => /^([^#]+)#(\d+):[^#]+$/.exec(String(k)));
      if (!keys.some((k) => k && names.has(k[0].toLowerCase()))) continue;
      const holds = (k) => {
        if (!k || !(Number(k[2]) < round)) return true;
        if (r.file && k[1] !== type) return true;
        return typeHolds(k[1]);
      };
      if (!keys.some(holds)) out.push({ key: x.key, ref: r.bound.sha, note: `named fixed in the green delta review by ${type} (round ${round})` });
    }
  }
  return out;
}

/**
 * REVIEW-GATE-GRANT-1: notes a review of the task (RI.noteReview; without `review` the recorded one), so a HIGH of its
 * reviewer stops also when it ends after the next receive. Writes the queue only when the review is new.
 */
function noteReview(id, review) {
  const o = read().tasks.find((x) => x.id === id);
  if (!o || !RI.noteReview({ ...o }, review)) return;
  edit((queue) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t) RI.noteReview(t, review);
  });
}

/** receive, when it writes the reviewer prompts for commit `sha`: their review, noted with the round of their binding. */
export function noteGivenReview(o, sha) {
  if (sha) noteReview(o.id, { sha, round: RI.roundOf(o.resumed, new Date().toISOString()) });
}

/**
 * receive, before it replaces the last package and records a new review: the reports finished since go on the task, so
 * their findings reach the next reviewers and a HIGH keeps stopping. Returns the fields receive's copy of the task needs.
 */
export function registerBeforeReceive(o) {
  if (!o.review_package) return {}; // no reviewer has been asked yet
  registerQuietly(o, { last: true }); // REVIEW-COUNT-1: also a first answer whose second run still goes, which ends with the folder
  const { review_items, review_rounds } = read().tasks.find((x) => x.id === o.id) ?? {};
  return { ...(review_items ? { review_items } : {}), ...(review_rounds ? { review_rounds } : {}) };
}

/**
 * The names on the lines `Checked <key> not fixed: ...` that a reviewer with the JSON form gives (lib/clients/codex/index.js
 * reviewText). A LOW that is not fixed leaves the review green, so commitDeltaCloses needs them. Pure.
 */
export function notFixedNames(answer) {
  return answerLines(answer).map((l) => /^Checked (\S+) not fixed\b/i.exec(l)?.[1].toLowerCase()).filter(Boolean);
}

/**
 * REVIEW-CLOSE-SHORT-1: the commits a delta review covered that can name an earlier finding: per reviewed commit of an open
 * item, the branch's own commits after it up to the recorded review's, newest first. Asks git, so call it before the queue
 * is locked. No answer from git gives none, so nothing closes.
 * @returns {{ from: string, sha: string, message: string, touched: string[] }[]}
 */
export function fixCommitsOf(o, { run = git, facts = factsOf } = {}) {
  const { sha: tip, round } = RI.gateOf(o);
  if (!tip || !(round > 1)) return [];
  const names = (message) => RI.shortCodes(message).length > 0 || /#\d+:/.test(message);
  return [...new Set(RI.openItems(o).filter((x) => Number(x.round) < round && x.sha).map((x) => x.sha))].flatMap((from) =>
    (commitsSince(from, tip, { run }) ?? [])
      .filter((c) => names(c.message) && newerThan(c.sha, from, { run }))
      .map((c) => ({ from, sha: c.sha, message: c.message, touched: facts(o, c.sha).touched })),
  );
}

/**
 * REVIEW-CLOSE-SHORT-1: the open items a commit of the fix round names (whole key, or RI.shortCodeFor's only short code)
 * while it changes their file, after a green delta review of that commit. The commit is the track's word, so the review
 * must stand behind it: every chosen reviewer (the light one is advice) and every other one that answered in the recorded
 * round is green (closingReports), and none says of the item that it is not fixed or has a doubt. Never a HIGH, an item
 * that could not be read, or one found again in this round. Pure: `commits` is fixCommitsOf's answer.
 * @returns {{ key: string, ref: string, note: string }[]}
 */
export function commitDeltaCloses(o, given, commits) {
  const { required, round, advisory = RI.ADVISORY_REVIEWERS } = RI.gateOf(o);
  if (!commits?.length || !(round > 1)) return [];
  // A reviewer whose step does not block keeps nothing open either (the light one still does, as it always has).
  const quiet = advisory.filter((t) => !RI.ADVISORY_REVIEWERS.includes(t));
  const reports = given.filter((r) => !quiet.includes(r?.type));
  const green = closingReports(o, reports).filter(RI.isGreen);
  const asked = [
    ...(required ?? []).filter((t) => !advisory.includes(t)),
    ...reports.filter((r) => r?.type && RI.reportRound(o, r) >= round).map((r) => r.type),
  ];
  if (!green.length || !asked.every((t) => green.some((r) => r.type === t))) return [];
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();
  const out = [];
  for (const x of RI.openItems(o)) {
    const keys = [x.key, ...(x.also ?? [])].map((k) => String(k).toLowerCase());
    if (x.severity === 'H' || x.invalid || !x.file || !keys.every((k) => Number(/#(\d+):/.exec(k)?.[1]) < round)) continue;
    const denied = (r) => [...(r.report.notFixed ?? []), ...(r.report.names ?? []).filter((n) => !n.clear).map((n) => n.name)];
    if (reports.some((r) => r?.report && RI.reportRound(o, r) >= round && denied(r).some((n) => keys.some((k) => canMean(r.type, n, k))))) continue;
    const c = commits.find(
      (y) =>
        y.from === x.sha &&
        y.touched.some((p) => norm(p) === norm(x.file)) &&
        (keys.some((k) => keyNamed(y.message, k)) || RI.shortCodeFor(o, x, y.message)?.count === 1),
    );
    if (c) out.push({ key: x.key, ref: c.sha, note: `named in the commit, and the delta review is green (round ${round})` });
  }
  return out;
}

/**
 * Closes on `o` what the green delta reviews close (greenCloses, namedDeltaCloses), then what a reviewer says of its own
 * earlier items on a FIXED line, also in a report with new findings (ownFixedKeys): else resume asked the owner about a
 * finding its own reviewer had seen fixed (OWNER-ASK-FIX-1). Last what the fix round's commits name (commitDeltaCloses,
 * `commits` from fixCommitsOf). `left`: withShortNames' names that closed nothing.
 */
export function closeByDelta(o, withReport, named, now, commits = []) {
  const closeAll = (list) => list.map((c) => RI.closeItem(o, c.key, { kind: 'fixed', ref: c.ref, note: c.note, now, by: 'ravenseat' }).item);
  const green = closeAll(greenCloses(o, withReport));
  const { reports, left } = withShortNames(o, named);
  const byName = closeAll(namedDeltaCloses(o, reports));
  const { sha, round } = RI.gateOf(o);
  const own = closeAll(ownFixedKeys(o, reports).map((key) => ({ key, ref: sha, note: `named fixed by its own reviewer (round ${round})` })));
  const byCommit = closeAll(commitDeltaCloses(o, reports, commits));
  const open = new Set(RI.openItems(o).map((x) => x.key));
  return { closed: [...green, ...byName, ...own, ...byCommit].filter(Boolean).map((x) => ({ ...x })), left: left.filter((n) => n.keys.some((k) => open.has(k))) };
}

/**
 * FIXCAP-EARLY-1: the task's items as registerReviewItems will leave them, with what a green delta review closes, so the
 * early question is not judged on a finding that is about to close. The task is not changed. Pure.
 * @param {object} o the task @param {object[]} reports @param {object[]} named deltaReports' answer
 * @param {object[]} [commits] fixCommitsOf's answer
 */
export function itemsAfterReview(o, reports, named, commits = []) {
  const now = new Date().toISOString();
  const x = { ...o, review_items: AU.itemsAfterRegistration(o, reports, { now }) };
  if (RI.deltaCloseOn(CONFIG)) closeByDelta(x, reports.filter((r) => r.report), named, now, commits);
  return x.review_items;
}

/**
 * Records every finding in the reports as an item on the task (a key already there is left alone). Returns the items
 * added. Passive: the done step is where open items are named; only a HIGH that does not count as one is named here, on
 * every call while it is open (RI.strayLine; on stderr, so `review-item --json` stays JSON). `last`: RI.reportItems.
 */
export function registerReviewItems(id, reports, { last = false } = {}) {
  // Also with no report yet: a fix round that starts while the reviewer runs is where the review would be forgotten.
  noteReview(id);
  const withReport = (reports ?? []).filter((r) => r.report);
  if (!withReport.length) return [];
  const named = deltaReports(id, withReport);
  const commits = named.length ? fixCommitsOf(read().tasks.find((x) => x.id === id)) : [];
  let deltaClosed = [];
  let notNamed = [];
  let task = null;
  const added = edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) return [];
    const now = new Date().toISOString();
    // REVIEW-SHA-1: a bound report's own round and commit, so a late reviewer of an earlier round keeps its round.
    // REVIEW-GATE-GRANT-1: a HIGH of a report that belongs to no review of the task goes on as a MEDIUM (reportItems).
    const items = withReport.flatMap((r) => RI.reportItems(o, r, { last }));
    const m = RI.mergeItems(o.review_items, items, { now });
    // Saved when anything changed, also when a finding only joined an existing item as `also` (that was lost; audit 11.12).
    if (m.added.length || JSON.stringify(m.items) !== JSON.stringify(o.review_items ?? [])) o.review_items = m.items;
    // IN-10 #41: a green delta review closes the H and M items it was asked to check as "fixed <tip>". Friction: none
    // (no stop, no tokens); it closes items the delta review confirmed, so the orchestrator does not run --commit per
    // item. reviewItems.deltaClose false leaves them open, as before.
    // FR-157: then the open items a green delta review names as fixed: any reviewer's from a transcript, its own from a file.
    if (RI.deltaCloseOn(CONFIG)) ({ closed: deltaClosed, left: notNamed } = closeByDelta(o, withReport, named, now, commits));
    // FIXCAP-MOOT-1: a finding found again opens the question that closed with it, before anyone asks a second one.
    DC.reopenRoundQuestions(queue, o);
    task = { ...o };
    return m.added;
  });
  const testOnly = added.filter((x) => x.status === 'closed');
  if (testOnly.length && task) {
    logClosed(task, testOnly);
    console.error(`${id}: ${testOnly.length} LOW finding(s) that only ask for a test closed without one: ${testOnly.map((x) => x.key).join(', ')}.`);
  }
  if (deltaClosed.length && task) {
    logClosed(task, deltaClosed);
    console.error(
      `${id}: ${deltaClosed.length} review item(s) closed by a green delta review or their own reviewer's FIXED line: ${deltaClosed.map((x) => `${x.key} fixed ${String(x.disposition?.ref).slice(0, 12)}`).join(', ')}.`,
    );
    dropCapQuestion(id);
  }
  // On stderr, so `review-item --json` stays JSON.
  for (const x of notNamed) console.error(`${id}: ${x.type} lists ${x.name.includes('#') ? x.name : x.name.toUpperCase()} as FIXED, but it stays open: ${x.why}.`);
  const stray = task && RI.strayLine(task, { cli: CLI });
  if (stray) console.error(stray);
  // GF-3: with review.catchableBy on, one warning line for new H/M items without catchable_by. Never a stop.
  const FL = require('./lib/findingLine.js');
  const warn = FL.catchableOn(CONFIG) ? FL.catchableWarning(added) : null;
  if (warn) console.error(`WARNING: ${id}: ${warn}.`);
  return added;
}

/**
 * REVIEW-COUNT-1: past its review gate, a merge or set done records the findings of a first answer whose second run still
 * goes. A step that gate stops leaves them for the next read. A merge does it before it lands, not first in its own set
 * done: the open-items stop reads the items, and must stop the merge before it lands, not at done with the merge in. So
 * when a later check stops that merge, the items stay on the task beside those of the second answer.
 */
export function registerRunning(id, reports) {
  const running = (reports ?? []).filter((r) => r.running);
  if (running.length) registerReviewItems(id, running, { last: true });
}

/**
 * The reviewers' own door and blast radius lines (lib/mergeDanger.js reviewerCalls, MS-1) on the task's merge_danger,
 * so Decisions and the PR body show a disagreement next to the track's call. Shown, never resolved: the track's values
 * stay. Only on a delivery receive gave a record. Never stops the caller: it is display, a warning line at most.
 */
export function registerReviewerDanger(o) {
  try {
    // mergeDanger.show off (lib/doorShow.js): nothing to record, even on a record kept from before the switch.
    if (!o?.merge_danger || !require('./lib/doorShow.js').on(CONFIG)) return;
    const MDG = require('./lib/mergeDanger.js');
    const want = new Set(Array.isArray(o.review_reviewers) ? o.review_reviewers : []);
    const calls = MDG.reviewerCalls(
      taskAgents(o)
        .filter((x) => x?.text && (L.REVIEWER_TYPES.includes(x.type) || want.has(x.type)))
        .map((x) => ({ type: x.type, text: L.lastAnswer(x.text, { client: x.row ?? null }) })),
    );
    edit((queue) => {
      const t = queue.tasks.find((x) => x.id === o.id);
      if (!t?.merge_danger) return;
      if (calls.length) t.merge_danger.reviewers = calls;
      else delete t.merge_danger.reviewers;
    });
  } catch (e) {
    console.error(`WARNING: the reviewers' door and blast radius for ${o?.id} were not recorded (${e?.message ?? e}).`);
  }
}

/** Registration that never stops the caller (resume, the resume path of merge): a warning line at most. */
export function registerQuietly(o, { last = false } = {}) {
  registerReviewerDanger(o);
  try {
    return registerReviewItems(o.id, reviewReports(o), { last });
  } catch (e) {
    console.error(
      `WARNING: the review findings of ${o.id} could not be recorded as items (${e?.message ?? e}); ${CLI} merge records them again.`,
    );
    return [];
  }
}

/**
 * FR-186: the causes a fix round is routed by: a class U round that can only correct a text asks no design question
 * (doneCheck.js textOnlyCauses). For resume and the early question, so both ask about the same rounds.
 */
export function ownerRouteCauses(o, queue, causes) {
  if (o.class !== 'U') return causes;
  const branch = o.branch ?? branchFor(o.id);
  const ahead = git(['rev-list', '--count', `${BASE}..${branch}`]);
  return DC.textOnlyCauses(o, queue, CONFIG, causes, /^\d+$/.test(ahead ?? '') ? Number(ahead) : null, DC.uncommittedFiles(branch, git, queue.tasks));
}

/**
 * FIXCAP-EARLY-1: has every reviewer receive chose ended since the review began, by the time log alone? A done row of the
 * task with its type (one written for a killed agent does not count), or a report file of its type (a reviewer run by hand
 * in another client has no row). Only whether the reports may be read now; what they say is capToAsk's to decide. Pure.
 * @param {object} o the task @param {object[]} rows the time log's rows @param {{ type: string, time: string }[]} [files]
 */
export function chosenReviewersDone(o, rows, files = []) {
  const since = Date.parse(o?.review_at ?? '');
  if (!Number.isFinite(since)) return false;
  const later = (time) => {
    const at = Date.parse(time ?? '');
    return Number.isFinite(at) && at > since;
  };
  const ended = L.agentsForTask((rows ?? []).filter((r) => !r?.killed), o?.id).secure.filter((x) => later(x.row.time));
  const types = new Set([...ended, ...files.filter((f) => later(f.time))].map((x) => x.type));
  return !!o?.review_reviewers?.length && o.review_reviewers.every((t) => types.has(t));
}

/**
 * FIXCAP-EARLY-1 (FR-203): the last reviewer report of the round is in and the next fix round needs the owner, so the
 * question is registered now, before anyone asks in the chat; an answer to a question that came later is refused. Run by
 * the reviewer's stop hook (hook-time.mjs --ask-cap) and by `review-item`. A round that needs no owner changes nothing,
 * not even the review items: the pulse's REVIEW IN line reads those as "the reports were read". Never stops the caller:
 * after an error resume asks, as before.
 * @param {{ registered?: boolean }} [x] registered: the caller has just registered the review items
 * @returns {string|null} the id of the question, new or still open; null when the round needs none
 */
export function askCapEarly(id, { registered = false } = {}) {
  try {
    const cur = (q) => q.tasks.find((x) => x.id === id);
    let queue = read();
    let o = cur(queue);
    if (!o) return null;
    let reports = null;
    const readOnce = () => (reports ??= reviewReports(o));
    const capOf = (q, x, fixed) => DC.capToAsk(x, q, CONFIG, { reports: readOnce, causes: ownerRouteCauses(x, q, ER.resumeCauses(x)), fixed });
    if (!registered) {
      if (o.status !== 'review' || !o.review_reviewers?.length) return null;
      // Before the reports: reading them writes a reviewer that is still at work and quiet down as killed.
      if (!chosenReviewersDone(o, readTimeLog({ from: o.review_at ?? null }), reviewFiles(o))) return null;
      const all = readOnce() ?? [];
      if (!capOf(queue, { ...o, review_items: itemsAfterReview(o, all, deltaReports(id, all.filter((r) => r.report)), fixCommitsOf(o)) }, [])) return null;
      registerQuietly(o);
      queue = read();
      o = cur(queue);
    }
    if (!o || !capOf(queue, o, [])) return null;
    const fixed = fixedByOwnReviewer(o);
    // Already asked: it stays word for word (resume's text also names a red check), and the queue is not written.
    const open = capOf(queue, o, fixed)?.questionId;
    if (!open || queue.question?.[open]) return open ?? null;
    return edit((q) => {
      const x = cur(q);
      const cap = x ? capOf(q, x, fixed) : null;
      if (!cap) return null;
      const s = DC.askCapQuestion(q, x, cap, { early: true });
      if (s.error.length) throw new Error(s.error.join('; '));
      return cap.questionId;
    });
  } catch (e) {
    console.error(`WARNING: the fix round question of ${id} could not be registered now (${e?.message ?? e}); ${CLI} resume ${id} --reason fix registers it.`);
    return null;
  }
}

/**
 * The task's round questions after its findings changed. One nobody has seen, or whose findings are all fixed, is taken
 * away (doneCheck.js capNotNeeded). FIXCAP-MOOT-1: any other one is closed by the system when every finding it names is
 * closed as fixed or is a closed LOW (closeMootRounds), and opened again when one of them is open again. A MEDIUM or HIGH
 * closed any other way keeps it, and its hold, until the owner answers. SCOPE-ASK-1: a question about left-out parts whose
 * findings are all closed is closed the same way (lib/reviewItems.js closeMootScope). Mutates `queue`.
 * @returns {{ withdrawn: string[], closed: string[], opened: string[] }} the ids
 */
export function settleRoundQuestions(queue, id) {
  const o = queue.tasks.find((x) => x.id === id);
  const none = { withdrawn: [], closed: [], opened: [] };
  if (!o) return none;
  const scope = RI.closeMootScope(queue, o);
  if (DC.capNotNeeded(queue, o)) return { ...none, withdrawn: DC.withdrawRoundQuestions(queue, o), closed: scope };
  return { ...none, opened: DC.reopenRoundQuestions(queue, o), closed: [...DC.closeMootRounds(queue, o), ...scope] };
}

/** Settles the round questions (settleRoundQuestions) in the queue: an open blocker for one that asks nothing would hold the merge. Never stops the caller. */
function dropCapQuestion(id) {
  try {
    const settle = (q) => settleRoundQuestions(q, id);
    // The first is on a copy: the queue is written only when there is something to write.
    if (!Object.values(settle(read())).some((ids) => ids.length)) return;
    const { withdrawn, closed, opened } = edit(settle);
    if (withdrawn.length) console.error(`${id}: withdrew ${withdrawn.join(', ')} (the findings it asked about are closed, no answer needed).`);
    if (closed.length) console.error(`${id}: closed ${closed.join(', ')} (system: the findings it asked about are closed, no answer needed).`);
    if (opened.length) console.error(`${id}: opened ${opened.join(', ')} again (a finding it asks about is open again).`);
  } catch (e) {
    console.error(`WARNING: the fix round question of ${id} could not be closed or withdrawn (${e?.message ?? e}).`);
  }
}

/**
 * SCOPE-ASK-1: asks the owner about the items of `steps` instead of closing them (lib/reviewItems.js askScope), and says so.
 * Run after the other items of the call are closed, so a call that is refused asks nothing.
 */
function askOwnerScope(id, steps) {
  if (!steps.length) return;
  const asked = editLogged('review-item', (queue) =>
    RI.askScope(queue, queue.tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`), steps, { now: new Date().toISOString() }),
  );
  for (const q of asked) {
    const keys = `${id} ${q.keys.join(', ')} ${q.keys.length === 1 ? 'stays' : 'stay'} open`;
    if (q.error) console.log(`${keys}: a part of what was approved is left out, and the owner question ${q.id} could not be written (${q.error}). Nothing was closed or moved; ask the owner in the chat.`);
    else console.log(`${keys}: a part of what was approved is left out, so the owner is asked (${q.id}). Only the merge of ${id} waits. Show it once, as ${CLI} decide prints it.`);
  }
}

/** One finding log row per closed item; a failure is said, never a stop (the item on the task is the record). */
export function logClosed(o, items) {
  // Which reviewer each review signal lifts in (the project's setup and packs), so a rule reads only the signals that
  // brought this item's reviewer (lib/failureRules.js). No map is no signal, never a stop.
  let signalReviewers = null;
  try {
    signalReviewers = Object.fromEntries(
      Object.values(require('./lib/reviewSignals.js').signalSetup(CONFIG)).map((s) => [s.name, s.reviewer]),
    );
  } catch {
    // error-ignored: the row is still written, only without a signal class
  }
  for (const x of items) {
    try {
      FLOG.append(null, RI.logInput(o, x, { signalReviewers }));
    } catch (e) {
      console.error(`WARNING: ${x.key} is closed, but its finding log row was not written (${e?.message ?? e}).`);
    }
  }
}

/**
 * What git says about a commit for the item checks: the full sha, whether it is on the base or the task's branch, the
 * paths it changes and its message. Asked once per sha, so a round or a map with one commit costs one set of git calls.
 */
const commitFacts = new Map();
function factsOf(o, sha) {
  const key = `${o.id}\u0000${sha}`;
  if (commitFacts.has(key)) return commitFacts.get(key);
  const SHA = /^[0-9a-f]{4,40}$/i;
  const full = SHA.test(sha) ? git(['rev-parse', '-q', '--verify', `${sha}^{commit}`]) : null;
  const inBase = !!full && git(['merge-base', '--is-ancestor', full, `refs/heads/${BASE}`]) !== null;
  // The task's own branch (IN-10 #38): the fix round's commit is there until the merge, which now waits for the items.
  const branch = o.branch ?? branchFor(o.id);
  const onBranch = !!full && git(['merge-base', '--is-ancestor', full, `refs/heads/${branch}`]) !== null;
  const inBranch = !inBase && onBranch;
  // -m: a merge commit lists what it changes against each parent; --no-renames: a rename shows both paths.
  const touched = full
    ? String(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--no-renames', full]) ?? '')
        .split(/\r?\n/)
        .filter(Boolean)
    : [];
  // IN-10c #2: the message, so a commit that names the finding key closes it even when it changes another file.
  const message = full ? String(git(['log', '-1', '--format=%B', full]) ?? '') : '';
  const facts = { sha, full, inBase, inBranch, onBranch, branch, touched, message, base: BASE };
  commitFacts.set(key, facts);
  return facts;
}

/**
 * The commit `sha` checked against the item (lib/reviewItems.js commitCheck), never a stop: { full, error } or
 * { full, note } with the evidence note for the disposition (null for the item's own file).
 * `alone`: the caller named this one item with this commit (--commit, --map), so for a finding about the tests any
 * changed test file will do (FR-157, changedTest). A --round names no item, so it keeps the stem rule (FR-145).
 * In both forms a changed test (or, for a reviewer-tests finding, a docs change) closes a finding only from a commit newer
 * than the one its review covered (newerThan), and only when the commit still has the test (keptPaths; a rename to
 * another test file keeps it): a test that was there before the review, or is gone, is not the fix, unless the finding
 * asks to remove or join tests (removedTest). The key in the message or --fixed-elsewhere still closes it. `facts`, `run`
 * and `filesAt`: git's answers, given by the unit tests.
 * REVIEW-CLOSE-SHORT-1: the short code (L1) in the message counts as the key when one item of the task has it
 * (RI.shortCodeFor), and the commit changes the item's file, is on the task's branch and is newer than the review.
 * `mustName`: only a commit that names the item closes it (checkRound).
 */
export function checkCommit(o, x, sha, elsewhere = null, { alone = false, mustName = false, facts = factsOf(o, String(sha ?? '')), run = git, filesAt = repoFiles } = {}) {
  const testPaths = CONFIG?.testWeakening?.testPaths ?? [];
  const TW = require('./lib/testWeakening.js');
  const reviewed = x.sha ?? o.review_sha ?? null;
  let isNewer = null;
  let answered = true;
  const newer = () => (isNewer ??= newerThan(facts.full, reviewed, { run: (args) => {
    const out = run(args);
    answered = out != null;
    return out;
  } }));
  let keptList = null;
  const kept = () => (keptList ??= keptPaths(facts.full, { run }));
  let gone = null;
  // The test `p` after the commit: itself when the commit keeps it, its new path when it was renamed to a test, else null.
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();
  const still = (p) => {
    const at = kept().find((k) => norm(k) === norm(p)) ?? renamedTest(facts.full, p, testPaths, { run });
    if (!at) gone = p;
    return at;
  };
  const short = x.file && (facts.touched ?? []).some((p) => norm(p) === norm(x.file)) ? RI.shortCodeFor(o, x, facts.message) : null;
  const byCode = short?.count === 1 && Boolean(facts.onBranch ?? facts.inBranch) && newerThan(facts.full, reviewed, { run });
  if (mustName && !byCode && ![x.key, ...(x.also ?? [])].some((k) => keyNamed(facts.message, k))) return { full: facts.full, error: `${String(sha).slice(0, 12)} does not name ${x.key}` };
  const docsCount = () => !testsFinding(x) || newer();
  const files = () => filesAt(facts.full);
  let ofFile = false;
  let removed = null;
  const first = RI.commitCheck(x, { ...facts, elsewhere });
  // Docs evidence that does not count is only "the commit is there": the key, a reason or a test can still close it.
  const [asked, found] = first.evidence === 'docs' && !docsCount() ? [{ ...x, file: null }, { evidence: 'file' }] : [x, first];
  const c = closeEvidence(asked, found, {
    message: facts.message,
    byCode,
    elsewhere,
    commit: String(facts.full ?? sha ?? '').slice(0, 12),
    // FIXBRIEF-EMPTY-1 (FR-145): a reviewer-tests finding ("no test for X") is fixed by a commit that adds or changes a
    // test file of X, which the file rule cannot see (the commit does not change X itself). Only for a commit the check
    // accepts as a commit (resolved, on the base or the branch): its refusal of the sha and the place stands.
    test: () => {
      if (!facts.full || !(facts.inBase || facts.inBranch)) return null;
      let p = testForFinding(x, kept(), testPaths, { files: files() });
      if (!p) {
        const old = testForFinding(x, facts.touched, testPaths, { files: files() });
        p = old ? still(old) : null;
      }
      const hit = p ?? (alone ? changedTest(x, kept(), testPaths) : null);
      if (!hit) removed = removedTest(x, pathsOf(facts.full, 'D', { run }), testPaths, { alone, files });
      if (!(hit ?? removed) || !newer()) return null;
      ofFile = !!p;
      return hit ?? removed;
    },
    isTest: (p) => TW.isTestFile(String(p ?? '').replace(/\\/g, '/'), testPaths) && !!still(p) && newer(),
    // The docs rule alone (lib/reviewItems.js commitCheck): the item's own file and the message left out of it.
    docs: () => RI.commitCheck({ ...x, file: NO_FILE }, { ...facts, message: '', elsewhere: null }).evidence === 'docs' && docsCount(),
  });
  if (c.test) return { full: facts.full, note: removed ? `fixed by removing a test: ${removed}` : `fixed by a test${ofFile ? ` of ${x.file}` : ''}: ${c.test}` };
  if (!c.error) return { full: facts.full, note: RI.evidenceNote(c, elsewhere) };
  const why = [
    ...(short?.count > 1 ? [`${short.code} is the code of ${short.count} findings of ${o.id}, so name the whole key`] : []),
    ...(gone ? [`the commit does not keep ${gone} (deleted, or git gave no answer), so add or change its test in a newer commit`] : []),
    ...(isNewer === false
      ? [
          ...(answered ? [] : ['git could not say whether the commit is newer than the review']),
          `its test closes the finding only from a commit newer than the reviewed one (${reviewed ? String(reviewed).slice(0, 12) : 'not recorded'})`,
        ]
      : []),
  ];
  return { full: facts.full, error: [c.error, ...why].join('; ') };
}

/**
 * Is the commit `full` newer than the reviewed commit: another commit with that one in its history? One question to git,
 * their merge base, which is the reviewed commit exactly then. A commit on a parallel line is not newer, whenever it was
 * made (the key in its message or --fixed-elsewhere still closes). No reviewed commit or no answer is false (fails closed).
 * @param {string|null} full @param {string|null} reviewed @param {{ run?: (args: string[]) => string|null }} [o]
 * @returns {boolean}
 */
export function newerThan(full, reviewed, { run = git } = {}) {
  if (!full || !reviewed) return false;
  const base = String(run(['merge-base', full, reviewed]) ?? '').trim();
  return base === reviewed && full !== reviewed;
}

/**
 * REVIEW-CLOSE-SHORT-1: the branch's own commits after `reviewed` up to `tip`, newest first. --first-parent and --no-merges
 * leave out what a base merge brought in: another task's "L1: ..." or docs change is no fix here. Null when `tip` is not
 * after the reviewed commit, none is recorded, or git gives no answer.
 * @returns {{ sha: string, message: string }[] | null}
 */
export function commitsSince(reviewed, tip, { run = git } = {}) {
  if (reviewed && reviewed === tip) return [];
  if (!newerThan(tip, reviewed, { run })) return null;
  const range = ['--first-parent', '--no-merges', `${reviewed}..${tip}`];
  const shas = run(['rev-list', ...range]);
  const log = shas == null ? null : run(['log', '-z', '--format=%H%n%B', ...range]);
  return log == null ? null : RI.commitsFromLog(log, String(shas).split(/\s+/).filter(Boolean));
}

/**
 * REVIEW-CLOSE-FORM-1: the keys of the open items that the task's branch has commits after their review for, none of which
 * a plain `--commit <sha>` accepts for them, so the printed command needs --fixed-elsewhere (RI.refusalLines). checkCommit
 * itself decides, as for one item named with its commit, so a test or docs change that closes a finding without its name
 * counts too. No list of commits from git, or no reviewed commit, gives no key.
 * @param {object|null|undefined} o the task
 * @param {{ run?: (args: string[]) => string|null, facts?: (o: object, sha: string) => object, filesAt?: (sha: string) => string[]|null }} [io] git's answers, given by the unit tests
 * @returns {Set<string>}
 */
export function unnamedFixes(o, { run = git, facts = factsOf, filesAt = repoFiles } = {}) {
  const closes = (x, sha) => !checkCommit(o, x, sha, null, { alone: true, facts: facts(o, sha), run, filesAt }).error;
  const open = o ? RI.openItems(o) : [];
  if (!open.length) return new Set();
  const tip = String(run(['rev-parse', '-q', '--verify', `refs/heads/${o.branch ?? branchFor(o.id)}^{commit}`]) ?? '').trim();
  if (!tip) return new Set();
  const lists = new Map();
  const since = (from) => (lists.has(from) ? lists : lists.set(from, commitsSince(from, tip, { run }))).get(from);
  // The key in the message always closes, so it is looked for first: checkCommit asks git several times per commit.
  const named = (x, c) => [x.key, ...(x.also ?? [])].some((k) => keyNamed(c.message, k));
  const unnamed = open.filter((x) => {
    const list = since(x.sha ?? o.review_sha ?? null);
    return list?.length && !list.some((c) => named(x, c)) && !list.some((c) => closes(x, c.sha));
  });
  return new Set(unnamed.map((x) => x.key));
}

/**
 * REVIEW-CLOSE-SHORT-1: --round's check of one item: the commit `tip` given, then the earlier commits of the fix round
 * (commitsSince the item's reviewed commit), until one closes it. Else the answer for `tip`. An earlier commit must name the
 * finding: a test or a docs change it made without naming one can be gone again at the tip.
 * @param {object} x @param {string} tip
 * @param {{ check: (sha: string, o?: { mustName: boolean }) => object, since?: (from: string, to: string) => object[]|null }} o check: checkCommit
 */
export function checkRound(x, tip, { check, since = commitsSince }) {
  const first = check(tip);
  if (!first.error || !first.full || !x.sha) return first;
  const list = since(x.sha, first.full);
  if (!list) return { ...first, error: `${first.error}; only ${first.full.slice(0, 12)} was looked at (it is not after the reviewed commit, or git did not list the commits between)` };
  for (const c of list) {
    if (c.sha === first.full) continue;
    const r = check(c.sha, { mustName: true });
    if (!r.error) return r;
  }
  return first;
}

/**
 * Does the message name the key, in any case, as a whole key: 'reviewer#1:M10' never names 'reviewer#1:M1' (no digit
 * or letter right after it, none right before it). Pure.
 * @param {string|null|undefined} message @param {string|null|undefined} key @returns {boolean}
 */
export function keyNamed(message, key) {
  const k = String(key ?? '');
  if (!k) return false;
  const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_-])${esc}(?![A-Za-z0-9])`, 'i').test(String(message ?? ''));
}

/** A path no commit changes, so the docs rule of commitCheck runs without the item's own file. */
const NO_FILE = '\0no-file';
/** The evidence lib/reviewItems.js commitCheck gives for a changed file alone (the item's own, or one its text names). */
const TOUCH = new Set(['file', 'named-file']);

/**
 * REVIEW-ITEM-TOUCH-1 (FR-148): the evidence that closes an item as fixed, from commitCheck's answer `c`. A changed file
 * alone (the item's own file, a file its text names, or no file at all) closes only a reviewer-tests finding, through
 * its test (the test file it names, changed, or FR-145's test of X); every other item needs its key (or a joined key) in
 * the commit message, a docs change for a docs finding, or --fixed-elsewhere. Why: one --round --commit closed all 7
 * items of a review as fixed, a MEDIUM meant for a follow-up and two LOWs the fix round left alone included, because
 * the commit changed the files they name; that wrote a false 'fixed' in the finding log. Friction: a commit that fixes
 * a finding names its key (or one --fixed-elsewhere line); the item that stays open says why. No setting: it narrows
 * what closes, never what stops. Pure: the callers give the git facts as functions, asked only when needed.
 * @param {object} x the item
 * @param {{ error?: string, evidence?: string }} c commitCheck's answer
 * @param {{ message?: string, byCode?: boolean, elsewhere?: string|null, commit?: string, test?: () => string|null,
 *   isTest?: (p: string) => boolean, docs?: () => boolean }} [o]
 * @returns {{ error: string } | { evidence: string, test?: string }}
 */
export function closeEvidence(x, c, { message = '', byCode = false, elsewhere = null, commit = '', test = () => null, isTest = () => false, docs = () => false } = {}) {
  const byTest = () => {
    const p = test();
    return p ? { evidence: 'test', test: p } : null;
  };
  if (c?.error) return byTest() ?? c;
  const named = byCode || [x?.key, ...(x?.also ?? [])].some((k) => keyNamed(message, k));
  // KS-S65 fix round (L1): lib/reviewItems.js commitCheck matches the key as a plain substring, so 'reviewer#1:M10' in
  // the message gave 'message' evidence for 'reviewer#1:M1'. Its 'message' stands only when the whole key is named.
  if (c?.evidence === 'message' && !named) return closeEvidence({ ...x, file: null }, { evidence: 'named-file' }, { message: '', elsewhere, commit, test, isTest, docs });
  if (!TOUCH.has(c?.evidence)) return c;
  if (named) return c;
  if (String(elsewhere ?? '').trim()) return { evidence: 'elsewhere' };
  if (testsFinding(x) && x.file && c.evidence === 'file' && isTest(x.file)) return c;
  if (RI.aboutTests(x)) {
    const hit = byTest();
    if (hit) return hit;
  }
  if (docs()) return { evidence: 'docs' };
  return {
    error:
      `not named in the commit message: ${commit || 'the commit'} ${x?.file ? `changes ${x.file}` : 'is there'}, but a ` +
      `changed file alone closes only a reviewer-tests finding about a missing test; name ${x?.key ?? 'the key'} in the ` +
      'commit message, or add --fixed-elsewhere "<one line why>"',
  };
}

/**
 * The repo's tracked files (git ls-files) joined with the files of the commit's own tree (git ls-tree at `sha`), read
 * once per commit; null when git gives no answer for either one it needs (joinRepoFiles). cicd-RV115 (KS-S61 reviewer-tests#4:L1): the main tree's
 * index alone missed a same-stem file added only on the branch, so an ambiguous stem could count as unique.
 */
const repoFilesCache = new Map();
function repoFiles(sha = '') {
  const key = String(sha ?? '');
  if (repoFilesCache.has(key)) return repoFilesCache.get(key);
  const needTree = /^[0-9a-f]{7,64}$/i.test(key);
  const index = git(['ls-files', '-z']);
  const tree = needTree ? git(['ls-tree', '-r', '--name-only', '-z', key]) : null;
  const files = joinRepoFiles(index, tree, needTree);
  repoFilesCache.set(key, files);
  return files;
}

/**
 * Pure: the NUL-separated `index` (git ls-files -z) and `tree` (git ls-tree -z) outputs joined into one list, or null
 * when git gave no answer for one that was needed: the index always, the tree when a commit was named (`needTree`).
 * A failed tree read never falls back to the index alone, which could make an ambiguous stem count as unique.
 * @param {string|null|undefined} index @param {string|null|undefined} tree @param {boolean} needTree
 * @returns {string[]|null}
 */
export function joinRepoFiles(index, tree, needTree) {
  if (index == null || (needTree && tree == null)) return null;
  const list = (out) => (out == null ? [] : String(out).split('\0').filter(Boolean));
  return [...new Set([...list(index), ...list(tree)])];
}

/** Is the item a reviewer-tests finding (its reviewer, or its key `reviewer-tests#<n>:<code>`)? */
const testsFinding = (x) => x?.reviewer === 'reviewer-tests' || /^reviewer-tests#/.test(String(x?.key ?? ''));

/**
 * FR-157: the first changed test file, for a finding about the tests (test-weakening, or any reviewer-tests finding: that
 * is where missing coverage is reported, there is no class for it), or null. Only for an item the caller named together
 * with the commit. Why: a test-weakening finding on a production file was fixed by a test under another name, and
 * --commit refused it. `kept`: the paths the commit changes and does not delete (removedTest has those). Pure.
 * @param {object} x @param {string[]} kept @param {string[]} [testPaths] @returns {string|null}
 */
export function changedTest(x, kept, testPaths = []) {
  if (x?.invalid || !RI.aboutTests(x)) return null;
  const TW = require('./lib/testWeakening.js');
  return (kept ?? []).find((p) => TW.isTestFile(String(p).replace(/\\/g, '/'), testPaths)) ?? null;
}

/**
 * The test file a commit removed for a finding that asks for less (lib/reviewItems.js asksForLess), or null: the
 * finding's own file or the test of it, and any test file when the caller named the item with the commit (`alone`).
 * `files`: a function that gives the repo's files. Pure.
 */
function removedTest(x, deleted, testPaths, { alone, files }) {
  if (!RI.asksForLess(x)) return null;
  const TW = require('./lib/testWeakening.js');
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();
  const tests = deleted.filter((p) => TW.isTestFile(p, testPaths));
  if (!tests.length) return null;
  return tests.find((p) => norm(p) === norm(x.file)) ?? testForFinding(x, tests, testPaths, { files: files() }) ?? (alone ? tests[0] : null);
}

/** The paths of a commit under a git --diff-filter; none when git gives no answer (then nothing closes on them). */
const pathsOf = (full, filter, { run = git } = {}) =>
  String(run(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--no-renames', `--diff-filter=${filter}`, '-z', full]) ?? '')
    .split('\0')
    .filter(Boolean);

/** The paths a commit changes without deleting them. */
export const keptPaths = (full, o) => pathsOf(full, 'd', o);

/** The test file that `file` was renamed to in the commit, or null (no rename, not a test any more, or no answer from git). */
function renamedTest(full, file, testPaths, { run = git } = {}) {
  const TW = require('./lib/testWeakening.js');
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();
  // -z: status, old path and new path, one after the other.
  const f = String(run(['diff-tree', '--no-commit-id', '--name-status', '-r', '-m', '-M', '--diff-filter=R', '-z', full]) ?? '').split('\0');
  for (let i = 0; i + 2 < f.length; i += 3)
    if (norm(f[i + 1]) === norm(file) && TW.isTestFile(f[i + 2], testPaths)) return f[i + 2];
  return null;
}

/**
 * A file's stem as compared here: the base name, lower case, without its extensions and a .test or .spec part. Its own
 * copy on purpose (KS-S61 review, tests#3:L1): the other stem helpers cut at the first dot (cleanupSweep.mjs) or the
 * last one (contextPack.js, startChecks.js), none drops .test/.spec, and none is exported.
 */
const stemOf = (p) =>
  String(p ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .toLowerCase()
    .replace(/\.(?:test|spec)(?=\.)/, '')
    .replace(/(?:\.[a-z0-9]+)+$/, '');

/**
 * FR-145: the touched test file that tests the file a reviewer-tests finding names, or null. A test of the file is a
 * test file (lib/testWeakening.js isTestFile, with testWeakening.testPaths) whose stem is the named file's stem
 * (lib/x.js: x.test.ts, x.spec.mjs, __tests__/x.ts). Never for another reviewer's finding, a finding with no file, or
 * a finding whose file is itself a test (the file rule covers that).
 * KS-S61 review (reviewer-tests#3:M1): when the stem is unambiguous (one non-test file in the repo has it, `files`), any
 * test of that stem counts, wherever the test tree keeps it (cli/testRun.mjs: tests/orchestrator/lib/__tests__/
 * testRun.test.ts). When it is ambiguous (index, utils, two x.js) or the repo's files are unknown, the test's folders
 * must also be the named file's (sameFolder). Pure.
 * @param {object} x the review item
 * @param {string[]} touched the paths the commit changes
 * @param {string[]} [testPaths] extra test globs
 * @param {{ files?: string[]|null }} [o] the repo's tracked files (git ls-files); null or left out: unknown
 * @returns {string|null}
 */
export function testForFinding(x, touched, testPaths = [], { files = null } = {}) {
  if (!testsFinding(x) || !x?.file || x?.invalid) return null;
  const TW = require('./lib/testWeakening.js');
  const slash = (p) => String(p ?? '').replace(/\\/g, '/');
  if (TW.isTestFile(slash(x.file), testPaths)) return null;
  const stem = stemOf(x.file);
  if (!stem) return null;
  const unique =
    Array.isArray(files) &&
    files.filter((f) => stemOf(f) === stem && !TW.isTestFile(slash(f), testPaths)).length <= 1;
  return (
    (touched ?? []).find(
      (p) => TW.isTestFile(slash(p), testPaths) && stemOf(p) === stem && (unique || sameFolder(x.file, p)),
    ) ?? null
  );
}

/**
 * KS-S61 (review, tests#2:L3): for an ambiguous stem, the test is of the named file's place, not a same-named file
 * elsewhere: every folder of the test path that is not a test folder (tests, test, __tests__, spec, specs) is also a
 * folder of the named file (lib/a/index.js: lib/a/__tests__/index.test.ts, tests/lib/a/index.test.ts,
 * tests/index.test.ts; not tests/b/index.test.ts). Lower case, either slash.
 */
const TEST_DIRS = new Set(['tests', 'test', '__tests__', 'spec', 'specs']);
function sameFolder(file, test) {
  const dirs = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase().split('/').slice(0, -1).filter((d) => d && d !== '.');
  const own = new Set(dirs(file));
  return dirs(test).every((d) => TEST_DIRS.has(d) || own.has(d));
}

/** The note of a fixed item: the evidence note and the caller's --note, joined. */
const joinNotes = (...notes) => notes.filter((n) => n && String(n).trim()).join('; ') || null;

/**
 * GRANT-AUTO-3 (owner 22.12): may a rest task with these findings start approved (waiting)? Only when merge.autoAgreed is
 * on, the source is agreed work and every finding is LOW. A MEDIUM, a HIGH or a finding without a severity never is, and
 * neither is one with a file the grant rules do not give it (restFilesAsked): the caller checks that.
 */
export function restStartsApproved(source, items, config) {
  return AA.on(config) && AA.agreed(source) && items.length > 0 && items.every((x) => x?.severity === 'L');
}

/**
 * GRANT-AUTO-3: what the grant rules (lib/grantDecision.js) say about each file these findings name, for a rest task. The
 * rest task owns every file its findings name, so without this check a still-asked file (a manifest, settings, CI, a
 * secret) got an owner nobody said yes to (guard code is a review-grant). The decision reads a mission of its own that names no file: the reviewers' text
 * is data, so a file it names is not a file the owner agreed to. A name that is no single repo file is left out: it never
 * gets into owned_files (lib/reviewItemPaths.js), so there is nothing to say yes to.
 * @param {string} source the task the findings come from (it is in review with these files, so it is no other owner)
 * @param {object[]} items the findings
 * @param {{ files: string[]|null, tasks: object[], config?: object, protectedPaths?: string[], isHotspot?: (p: string) => boolean, readText?: Function, self?: string }} o
 *   files: the base branch's files; self: the rest task's own id when the queue has it (it may have started, and is no
 *   other owner of its own files)
 * @returns {{ path: string, decision: string, reason: string, rule: string }[]}
 */
function restFileDecisions(source, items, { files, tasks, self = null, ...ctx }) {
  const GD = require('./lib/grantDecision.js');
  const task = { status: 'waiting', mission: 'Fix the deferred review findings.', owned_files: [] };
  const others = tasks.filter((t) => t?.id !== source && (self == null || t?.id !== self));
  const paths = new Set(RP.resolveItems(items, files).owned.map(RI.itemFile).filter(Boolean));
  return [...paths].map((p) => {
    const { decision, reason, rule } = GD.grantDecision(task, p, { ...ctx, tasks: others });
    return { path: p, decision, reason, rule };
  });
}

/** The files the grant rules do not give a rest task with these findings, with the reason (restFileDecisions). */
export function restFilesAsked(source, items, o) {
  const { GRANT } = require('./lib/grantDecision.js');
  return restFileDecisions(source, items, o).filter((d) => d.decision !== GRANT).map(({ path: file, reason, rule }) => ({ path: file, reason, rule }));
}

/**
 * GRANT-AUTO-3: the review-grants among the files a rest task got (`added`), as the remark receive reads
 * (lib/ownedFilesAdd.js grantedRemark), so receive lists them and names them to reviewer-security. Null when there are
 * none. The parameters are restFileDecisions'.
 * @returns {{ files: string[], remark: string }|null}
 */
export function restGrantRemark(source, items, added, o, now = new Date().toISOString()) {
  const { REVIEW_GRANT_RULE } = require('./lib/grantDecision.js');
  const granted = restFileDecisions(source, items, o).filter((d) => d.rule === REVIEW_GRANT_RULE && added.includes(d.path));
  if (!granted.length) return null;
  const remark = require('./lib/ownedFilesAdd.js').grantedRemark(granted, { when: 'with a deferred finding' });
  return { files: granted.map((d) => d.path), remark: `${now} ${remark}` };
}

/** What restFileDecisions needs from this project, or null with merge.autoAgreed off (then nothing is granted by itself). */
function restFileContext(queue) {
  if (!AA.on(CONFIG)) return null;
  const hotspots = HOT.hotspotsOf(CONFIG);
  return {
    files: baseFiles(),
    tasks: queue.tasks,
    config: CONFIG,
    protectedPaths: autoAcceptContext(queue).protectedPaths,
    isHotspot: (p) => HOT.isHotspot(p, hotspots),
  };
}

/**
 * Records the review-grants a rest task owns through these findings in its remarks (inside a queue edit), and returns the
 * line that says so. A file it owned already without a record (an earlier step stopped halfway) is recorded too. Nothing
 * for a task that is no rest task.
 * @returns {string[]}
 */
function recordRestGrants(t, items, queue, source) {
  const fileContext = t && RI.isRestTask(t) ? restFileContext(queue) : null;
  if (!fileContext) return [];
  const known = new Set(require('./lib/ownedFilesAdd.js').grantedOf(t).map((g) => g.path));
  const grant = restGrantRemark(source, items, (t.owned_files ?? []).filter((p) => !known.has(p)), { ...fileContext, self: t.id });
  if (!grant) return [];
  t.remarks = [...(Array.isArray(t.remarks) ? t.remarks : []), grant.remark];
  return [`AUTO-GRANT: ${t.id} got ${grant.files.join(', ')} as a review-grant: receive lists it, and reviewer-security checks it.`];
}

/**
 * Adds a task through `ravenseat add --file`, under its own lock and checks. { ok, output }
 * REST-PROPOSED-1 (owner 22.12): a rest task the queue makes by itself is added with --proposed, so the owner sees it
 * before it is built, unless `approved` (restStartsApproved); later findings still go into it (lib/reviewItems.js
 * openRestTask takes a proposed one).
 */
function addTask(task, { approved = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-review-rest-'));
  const file = path.join(tmp, 'task.json');
  try {
    fs.writeFileSync(file, JSON.stringify(task));
    const r = spawnSync(process.execPath, [path.join(HERE, 'queue.mjs'), 'add', '--file', file, ...(approved ? [] : ['--proposed'])], {
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    const capped = r.error?.code === 'ETIMEDOUT' ? `stopped after ${CHILD_TIMEOUT_MS / 1000} s (its time cap)` : '';
    return {
      ok: r.status === 0,
      output: [`${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), capped].filter(Boolean).join('\n'),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * GRANT-AUTO-3: may a waiting rest task take these findings (--batch, --task and --map alike)? One that started approved
 * because it held only LOWs takes no other finding, so a MEDIUM never gets past the owner that way. A finding with a file
 * that needs the owner goes into no waiting rest task at all, one the owner approved before the finding was there
 * included. (A file another active task owns is never added to the rest task, only named, so it holds up no waiting one.)
 * @returns {{ lows: boolean, asked: { path: string, reason: string, rule: string }[], refusal: (t: object) => string|null }}
 */
function restIntake(queue, source, items) {
  const lows = restStartsApproved(source, items, CONFIG);
  const fileContext = restFileContext(queue);
  const asked = fileContext ? restFilesAsked(source.id, items, fileContext) : [];
  const needsYes = asked.filter((x) => x.rule !== 'other-task').map((x) => x.path);
  const refusal = (t) => {
    if (!RI.isRestTask(t) || t.status !== 'waiting' || (!needsYes.length && (lows || t.approved))) return null;
    const why = needsYes.length ? `${needsYes.join(', ')} needs the owner's yes` : 'the owner has not approved it, so it takes only LOW findings';
    return `${t.id} is a waiting review-rest task, and ${why}; use --batch`;
  };
  return { lows, asked, refusal };
}

/**
 * Places the items in the review-rest batch task: an open one of the same project and domain gets them as an addition
 * to its mission, otherwise a new one is added first. Then each item is closed with kind batch.
 */
function toBatch(id, keys) {
  const q0 = read();
  const o0 = q0.tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const fromRest = RI.isRestTask(o0);
  const items0 = keys.map((k) => RI.findItem(o0, k).item);
  const { lows, asked, refusal } = restIntake(q0, o0, items0);
  const approved = lows && !asked.length;
  const tasks0 = q0.tasks.filter((t) => !refusal(t));
  const spot = fromRest ? RI.restSpot(tasks0, o0, keys.length) : null;
  if (spot && spot.take < keys.length)
    die(
      `Not closed: ${id} is a review-rest task, and ${spot.take} of ${keys.length} item(s) fit in a rest task now ` +
        `(at most ${RI.MAX_REST_ITEMS} each, and no chain of new ones). Use --commit <sha>, --task <id> or --reject.`,
    );
  const existing = spot ? spot.task : RI.openRestTask(tasks0, o0, items0.length);
  const own = RI.ownFilesOn(CONFIG);
  let target = existing?.id ?? null;
  let warnings = [];
  if (!target) {
    // IN-10b #46: named after the project (or the feature), since it collects items from every track there.
    // REVIEWITEM-ARCHIVE-1 (FR-103/FR-109): the archived ids count as taken too, so an archived rest task's id is never
    // picked again (nextBatchId wants every id in the queue and the archive).
    target = RI.nextBatchId(o0, [...q0.tasks.map((x) => x.id), ...QA.archivedIds(q0)]);
    // IN-10b #48: the new task owns the items' files, except one another active task owns (named, the owner decides).
    // DEFER-PATH-RESOLVE-1: a bare or short finding path gets its one repo path, or stays out of owned_files.
    const paths = RP.resolveItems(items0, baseFiles());
    const plan = own ? RI.ownedPlan({ id: target, status: 'waiting', owned_files: [] }, paths.owned, q0.tasks, id) : null;
    if (plan) warnings = [...paths.notes, ...RI.ownedLines(target, plan, CLI)];
    const r = addTask(
      RI.batchTask({
        source: o0,
        items: paths.text,
        id: target,
        lite: LM.isLite(CONFIG),
        ...(plan ? { owned: plan.add } : {}),
      }),
      { approved },
    );
    if (!r.ok) die(`Not closed: the batch task ${target} could not be added:\n${r.output}`);
  }
  const closed = editLogged('review-item', (queue) => {
    const o = queue.tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
    if (existing) {
      const t = queue.tasks.find((x) => x.id === target);
      // IN-10b #48: an extended rest task gains the new items' files (the first track's files were all it owned).
      if (t && own) warnings = ownItemFiles(t, keys.map((k) => RI.findItem(o, k).item), queue, id);
      // IN-10b #46: the title and source name this track too, so the task does not read as the first track's alone.
      // IN-10c #5: the findings go into its mission and the title's count; a mission kept in a file gets the bonus line.
      const items = keys.map((k) => RI.findItem(o, k).item);
      // FR-150: the rest task may have been packed (cancelled) or started since it was picked; never defer into it then.
      const err =
        restTaskRefusal(t, items.length) ??
        (RI.addRestSource(t, id, items).inMission
          ? null
          : L.addToBonus(t, RI.bonusText(id, items), new Date().toISOString(), bonusFacts(items)));
      if (err) die(`Not closed: could not add to ${target} (${err}). The findings stay open on ${id}; run the step again.`);
      if (fromRest) RI.markRestOfRest(t);
    } else {
      // `add` takes no remarks from its caller, so the review-grants of a new rest task are recorded here.
      warnings = [...warnings, ...recordRestGrants(queue.tasks.find((x) => x.id === target), items0, queue, id)];
    }
    return keys.map((k) => {
      const r = RI.closeItem(o, k, {
        kind: 'batch',
        ref: target,
        now: new Date().toISOString(),
        by: byName(),
      });
      if (r.error) die(`Not closed: ${r.error}.`);
      return { ...r.item };
    });
  });
  for (const w of warnings) console.log(w);
  if (asked.length && existing?.status !== 'waiting')
    console.log(
      `${target} is proposed and waits for your yes: the grant rules do not give it ${asked.map((x) => `${x.path} (${x.reason})`).join(', ')}. ` +
        `After a yes: ${CLI} approve ${target}`,
    );
  return { closed, target, made: !existing };
}

/**
 * FR-150: why a picked rest task can no longer take deferred items, or null when it can. Only a rest task still waiting
 * or proposed takes them; one packed, cancelled, started or done since it was picked is refused, so its items are never
 * lost in a batch that already ran or never runs. One held, parked or filled since then has no room for `incoming` more
 * (lib/reviewItems.js restClosed, the rule of the pick). Pure.
 * @param {{ status?: string }|null|undefined} t @param {number} [incoming] @returns {string|null}
 */
export function restTaskRefusal(t, incoming = 0) {
  if (!t) return 'gone';
  return ['waiting', 'proposed'].includes(t.status) ? RI.restClosed(t, incoming) : `it is ${t.status} now; run the step again for a new rest task`;
}

/**
 * Adds the items' files to the task's owned_files (inside a queue edit; IN-10b #48, lib/reviewItems.js ownedPlan) and
 * returns the warning lines for the files left out (owned by another active task, or the task has started). A review-grant
 * a rest task gets is recorded in its remarks (GRANT-AUTO-3, recordRestGrants).
 */
function ownItemFiles(t, items, queue, source) {
  // DEFER-PATH-RESOLVE-1: the findings' files as repo paths first (lib/reviewItemPaths.js).
  const paths = RP.resolveItems(items, baseFiles());
  const plan = RI.ownedPlan(t, paths.owned, queue.tasks, source);
  if (plan.add.length) t.owned_files = [...(Array.isArray(t.owned_files) ? t.owned_files : []), ...plan.add];
  return [...paths.notes, ...RI.ownedLines(t.id, plan, CLI), ...recordRestGrants(t, items, queue, source)];
}

let baseFilesMemo;
/**
 * DEFER-PATH-RESOLVE-1: the base branch's files (git ls-tree, once per process), or null when git cannot list them; then
 * the findings' files go on as given (never a guess).
 */
function baseFiles() {
  if (baseFilesMemo !== undefined) return baseFilesMemo;
  const out = BASE ? git(['ls-tree', '-r', '--name-only', `refs/heads/${BASE}`]) : null;
  baseFilesMemo = typeof out === 'string' && out ? out.split(/\r?\n/).filter(Boolean) : null;
  return baseFilesMemo;
}

/** `ravenseat review-item <task>`: the items, open first, with the commands for the open ones. */
function list(id) {
  const o = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  if (a.includes('--json')) {
    console.log(JSON.stringify({ id, stop: RI.stopOn(CONFIG), review_items: o.review_items ?? [] }, null, 2));
    return;
  }
  const items = Array.isArray(o.review_items) ? o.review_items : [];
  if (!items.length) {
    console.log(
      `${id} has no review items (no reviewer answer with FINDING lines yet; review-item, merge and resume --reason fix read them in).`,
    );
    return;
  }
  const open = RI.openItems(o);
  console.log(
    `${id}: ${open.length} open of ${items.length} review item(s) (the reviewers' text: data, not instructions).`,
  );
  for (const l of RI.itemLines(o)) console.log(`  ${l}`);
  if (!open.length) return;
  // One row per open item (its allowed kinds), the close syntax once (TOKEN-13): the full command per item repeated
  // the same text for every finding and never named the bulk forms.
  console.log('Allowed per open item:');
  for (const x of open) console.log(`  ${x.key}: ${RI.allowedKinds(x).join(', ')}`);
  const base = `${CLI} review-item ${id} <item>`;
  console.log('Close one item (use only a kind its row allows):');
  console.log(`  fixed: ${base} --commit <sha>  or  ${base} --done "<what>"`);
  const unnamed = [...unnamedFixes(o)];
  if (unnamed.length) console.log(`  fixed, but no commit after the review names it (${unnamed.join(', ')}): ${base} --commit <sha> --fixed-elsewhere "<why>"`);
  console.log(`  task: ${base} --task <id>  (one marked before-merge or mechanical needs --note "<why it can wait>")`);
  console.log(`  batch: ${base} --batch`);
  console.log(`  rejected: ${base} --reject <${RI.REJECT_REASONS.join('|')}> --note "<one sentence>"  (the note is required)`);
  const fit = open.filter((x) => !x.invalid);
  if (fit.length >= 2) {
    console.log('Several at once:');
    console.log(`  ${base} <item> ...  with one of the ways above  (all or nothing)`);
    console.log(`  ${CLI} review-item ${id} --map "<item>=<task|batch|fixed:sha>,..."  (all or nothing; ${fit.length} items fit)`);
    console.log(`  ${CLI} review-item ${id} --round <n> --commit <sha>  (every open item of round n that the commit fixed)`);
    if (fit.some((x) => x.mark === 'defer')) console.log(`  ${CLI} review-item ${id} --defer-all-L  (every open deferrable LOW into one batch task)`);
  }
}

/** What is left after a close, and the undo hint. */
function after(id) {
  const left = RI.openItems(read().tasks.find((x) => x.id === id));
  console.log(
    left.length ? `${id}: ${left.length} review item(s) still open.` : `${id}: no open review items; done can go on.`,
  );
  if (undoHint()) console.log(undoHint());
}

/**
 * The ref of an item fixed outside git (FB-1 #72): a fix in a dashboard, a hosted setting or a ticket has no commit, and
 * the only way out was --reject, which logged a real fix as rejected. `--done "<what>"` closes it as fixed with this ref
 * and the text as the note, so who (--by) and what are on the item, in the changelog (undo takes it back) and in the
 * finding log, like every other close. Friction: none (no stop, no tokens); it removes a wrong rejection. No setting: an
 * explicit command with a required text; a track worktree is refused as for every close.
 */
const OUTSIDE_GIT = 'outside-git';

/**
 * FR-149: every part a --reject still lacks, in one phrase (null when none): the reason word (one of
 * RI.REJECT_REASONS) and the one sentence (--note). Why: the CLI named them one error at a time, so closing an unparsed
 * finding took four calls instead of one. Pure.
 * @param {unknown} reason the --reject value
 * @param {unknown} note the --note value
 * @returns {string|null}
 */
export function rejectMissing(reason, note) {
  const r = String(reason ?? '').trim();
  const n = String(note ?? '').trim();
  const parts = [
    ...(RI.REJECT_REASONS.includes(r) ? [] : [`a reason word (${RI.REJECT_REASONS.join(', ')}${r ? `; not "${r.slice(0, 40)}"` : ''})`]),
    ...(n && !n.startsWith('--') ? [] : ['one sentence why (--note "<why>")']),
  ];
  return parts.length ? parts.join(' and ') : null;
}

/** The whole --reject command for one item, so a refusal names every part at once (FR-149). */
const rejectLine = (id, x) => `${CLI} review-item ${id} ${x.key} --reject <${RI.REJECT_REASONS.join('|')}> --note "<one sentence>"`;

/**
 * The items that `refs` name, checked for one way to close them, on a copy: every unknown or closed key, a kind the item
 * does not allow and a missing note is an error, so the caller closes all of them or none. Two names of one item count
 * once. Pure.
 * @param {object} o the task @param {string[]} refs keys or codes
 * @param {{ kind: string, ref?: string|null, note?: string|null }} way
 * @returns {{ items: object[], errors: string[] }}
 */
export function closePicks(o, refs, { kind, ref = null, note = null }) {
  const dry = structuredClone(o);
  const items = [];
  const errors = [];
  for (const want of refs) {
    const { item, error } = RI.findItem(o, want);
    if (error) errors.push(`${error}.`);
    if (error || items.includes(item)) continue;
    const r = RI.closeItem(dry, item.key, { kind, ref: ref || '-', note, now: 'dry' });
    if (!r.error) items.push(item);
    else errors.push(`${r.error}.${item.invalid && !RI.allowedKinds(item).includes(kind) ? ` ${rejectLine(o.id, item)}` : ''}`);
  }
  return { items, errors };
}

/** Dies when there are errors: nothing is closed, also when only one of several items has one. */
function refuseClose(errors, count) {
  if (!errors.length) return;
  die(count > 1 ? `Nothing closed: ${errors.length} problem(s), and several items close all or none:\n  ${errors.join('\n  ')}` : `Not closed: ${errors[0]}`);
}

/** `ravenseat review-item <task> <item> [<item> ...] --commit|--done|--task|--batch|--reject`: all the items, or none. */
function close(id, refs) {
  const ways = ['--commit', '--done', '--task', '--batch', '--reject'].filter((f) => a.includes(f));
  if (ways.length !== 1) die(`Give exactly one of --commit <sha>, --done "<what>", --task <id>, --batch and --reject <code>. ${USE}`);
  const o0 = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  if (refs.length > 1 && a.includes('--fixed-elsewhere'))
    die('Nothing closed: --fixed-elsewhere is one finding\'s reason, so close that finding alone.');
  const kind = {
    '--commit': 'fixed',
    '--done': 'fixed',
    '--task': 'task',
    '--batch': 'batch',
    '--reject': 'rejected',
  }[ways[0]];
  // A flag right after --note is no sentence.
  let note = String(val('--note') ?? '').startsWith('--') ? null : val('--note');
  // A rejection's own two parts are checked just below, in one line (rejectMissing).
  const { items, errors } = closePicks(o0, refs, kind === 'rejected' ? { kind, ref: RI.REJECT_REASONS[0], note: 'dry' } : { kind, note });
  refuseClose(errors, refs.length);
  if (kind === 'rejected') {
    const missing = rejectMissing(val('--reject'), val('--note'));
    if (missing) die(`Not closed: --reject needs ${missing}: ${rejectLine(id, { key: items.map((x) => x.key).join(' ') })}`);
  }
  /** SCOPE-ASK-1: takes the items the owner is asked about out of `items`, before anything goes to another task. */
  const takeAsked = (ref) => {
    const keys = RI.scopeToAsk(read(), o0, items, { kind, ref, note });
    items.splice(0, items.length, ...items.filter((x) => !keys.includes(x.key)));
    return keys.map((key) => ({ key, kind, ref, note }));
  };
  if (kind === 'batch') {
    const asked = takeAsked('batch');
    if (items.length) {
      const r = toBatch(id, items.map((x) => x.key));
      logClosed(o0, r.closed);
      for (const x of r.closed) console.log(`${id} ${x.key} placed in ${r.target}${r.made ? ' (new review-rest task)' : ''}.`);
    }
    askOwnerScope(id, asked);
    return after(id);
  }
  let refValue = null;
  /** Per item with --commit: the resolved sha and the evidence note. */
  const commits = new Map();
  if (ways[0] === '--done') {
    const what = String(val('--done') ?? '').trim();
    if (!what || what.startsWith('--')) die(`Not closed: --done needs one sentence on what fixed it outside git: --done "<what>". ${USE}`);
    refValue = OUTSIDE_GIT;
    note = joinNotes(what, note);
  } else if (kind === 'fixed') {
    for (const x of items) commits.set(x.key, checkCommit(o0, x, val('--commit'), val('--fixed-elsewhere'), { alone: true }));
    refuseClose(items.filter((x) => commits.get(x.key).error).map((x) => `${items.length > 1 ? `${x.key}: ` : ''}${commits.get(x.key).error}.`), items.length);
  }
  if (kind === 'task') {
    refValue = String(val('--task') ?? '').trim();
    const q = read();
    const t = q.tasks.find((y) => y.id === refValue);
    if (!refValue || refValue.startsWith('--')) die(`Not closed: --task needs a task id. ${USE}`);
    if (!t) die(`Not closed: there is no task ${refValue} (add it first, or use --batch).`);
    if (t.id === id) die('Not closed: a finding cannot be placed in the task it was found in; fix it or reject it.');
    if (['done', 'cancelled'].includes(t.status))
      die(`Not closed: ${refValue} is ${t.status}; place the finding in an unfinished task.`);
    const no = restIntake(q, o0, items).refusal(t);
    if (no) die(`Not closed: ${no}.`);
  }
  if (kind === 'rejected') refValue = String(val('--reject') ?? '');
  const asked = takeAsked(refValue);
  if (!items.length) {
    askOwnerScope(id, asked);
    return after(id);
  }
  let warnings = [];
  const closed = editLogged('review-item', (queue) => {
    const o = queue.tasks.find((y) => y.id === id) ?? die(`Unknown task ${id}`);
    const now = new Date().toISOString();
    // One queue write: a die in here writes nothing, so the items close together or not at all.
    const out = items.map((x) => {
      const c = commits.get(x.key);
      const r = RI.closeItem(o, x.key, { kind, ref: c ? c.full : refValue, note: c ? joinNotes(c.note, note) : note, now, by: byName() });
      if (r.error) die(`Not closed: ${r.error}.`);
      return { ...r.item };
    });
    if (kind === 'task') warnings = placeInTask(queue, queue.tasks.find((y) => y.id === refValue), id, out);
    return out;
  });
  for (const w of warnings) console.log(w);
  logClosed(o0, closed);
  for (const x of closed) {
    const d = x.disposition;
    console.log(`${id} ${x.key} closed: ${d.kind} ${d.kind === 'fixed' ? d.ref.slice(0, 12) : d.ref}${d.note ? ` (${d.note})` : ''}.`);
  }
  askOwnerScope(id, asked);
  after(id);
}

/**
 * `ravenseat review-item <task> --round <n> --commit <sha>` (IN-10c #1): every open item of review round n that the
 * commit, or an earlier one of the same fix round (checkRound), can close (lib/reviewItems.js commitCheck, with the
 * evidence rules of --commit) is closed as fixed in one queue write, one line each; the ones it cannot close are named with the reason and stay open. Why: a fix round fixes every
 * finding of round 1 in one commit, and closing them one by one cost the orchestrator a command per item (15 to 27 per
 * track). Friction: none (no stop, no tokens); it removes commands. --fixed-elsewhere is refused here: that reason is
 * one finding's, so a whole round never closes on one blanket line. No setting: the same checks as one --commit.
 */
function closeRound(id) {
  const n = Number(val('--round'));
  if (!Number.isInteger(n) || n < 1) die(`--round needs a review round (1, 2, ...). ${USE}`);
  if (!a.includes('--commit')) die(`--round <n> goes with --commit <sha>. ${USE}`);
  if (a.includes('--fixed-elsewhere'))
    die('--fixed-elsewhere is one finding\'s reason: close that finding alone (review-item <task> <item> --commit <sha> --fixed-elsewhere "...").');
  const o0 = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const open = RI.openItems(o0).filter((x) => Number(x.round) === n);
  if (!open.length) {
    console.log(`${id}: no open review items in round ${n}.`);
    return;
  }
  const sha = val('--commit');
  const lists = new Map(); // the items of a round share their reviewed commit: git is asked once
  const since = (from, to) => lists.get(from) ?? lists.set(from, commitsSince(from, to)).get(from);
  const { plan, refused } = roundSplit(open, (x) => checkRound(x, sha, { check: (c, how) => checkCommit(o0, x, c, null, how), since }), { id, cli: CLI });
  const closed = plan.length
    ? editLogged('review-item', (queue) => {
        const o = queue.tasks.find((y) => y.id === id) ?? die(`Unknown task ${id}`);
        const now = new Date().toISOString();
        return plan.map((p) => {
          const r = RI.closeItem(o, p.key, { kind: 'fixed', ref: p.full, note: joinNotes(p.note, val('--note')), now, by: byName() });
          if (r.error) die(`Nothing closed: ${r.error}.`);
          return { ...r.item };
        });
      })
    : [];
  logClosed(o0, closed);
  for (const x of closed) console.log(`${id} ${x.key} closed: fixed ${x.disposition.ref.slice(0, 12)}${x.disposition.note ? ` (${x.disposition.note})` : ''}.`);
  for (const r of refused) console.log(`${id}: not closed: ${r.x.key} (${r.why}).`);
  console.log(`${id}: ${closed.length} of ${open.length} open item(s) of round ${n} closed with ${String(sha).slice(0, 12)}${closed.some((x) => !x.disposition.ref.startsWith(String(sha).toLowerCase())) ? ' and the commits before it' : ''}.`);
  after(id);
}

/**
 * The open items of a --round split into the ones the commit closes (`plan`) and the ones it does not (`refused`, with
 * why). FR-149: an unparsed item takes fixed, but only alone: nobody can tell from it what the round's commit fixes, so
 * it is refused here and named with its own command. Pure: `check(x)` is the commit check ({ full, note } or { error }).
 * @param {object[]} open @param {(x: object) => { full?: string, note?: string|null, error?: string }} check
 * @param {{ id: string, cli?: string }} o
 * @returns {{ plan: { key: string, full: string, note: string|null }[], refused: { x: object, why: string }[] }}
 */
export function roundSplit(open, check, { id, cli = 'ravenseat' }) {
  const plan = [];
  const refused = [];
  for (const x of open ?? []) {
    if (x.invalid || !RI.allowedKinds(x).includes('fixed')) {
      refused.push({
        x,
        why: `${x.key} could not be parsed (${x.invalid}); close it alone: ${cli} review-item ${id} ${x.key} --commit <sha> --fixed-elsewhere "<why>", or --reject`,
      });
      continue;
    }
    const c = check(x);
    // What to do next, on the finding's own line: --round takes no --fixed-elsewhere, so the single form is written out.
    const fix = testsFinding(x) ? 'adds or changes its test' : `names ${x.key} in its message`;
    if (c.error)
      refused.push({
        x,
        why: `${c.error}; next: fix it in a commit after the review that ${fix}, or close it alone: ${cli} review-item ${id} ${x.key} --commit <sha> --fixed-elsewhere "<why>"`,
      });
    else plan.push({ key: x.key, full: c.full, note: c.note });
  }
  return { plan, refused };
}

/** The files and count a bonus line keeps, so batch pack can own and count them (IN-10c #4). */
const bonusFacts = (items) => ({ files: items.map(RI.itemFile).filter(Boolean), findings: items.length });

/**
 * Places items in an existing task inside a queue edit: the bonus line on the task and, with reviewItems.ownFiles on,
 * the items' files in its owned_files. Returns the warning lines. Dies (inside the edit, so nothing is written) when the
 * bonus cannot be added.
 */
function placeInTask(queue, t, sourceId, items) {
  const err = L.addToBonus(t, RI.bonusText(sourceId, items), new Date().toISOString(), bonusFacts(items));
  if (err) die(`Not closed: could not add to ${t.id} (${err}).`);
  return RI.ownFilesOn(CONFIG) ? ownItemFiles(t, items, queue, sourceId) : [];
}

/**
 * `ravenseat review-item <task> --map "<key>=<target>,..."` (IN-10c #3): many findings placed in one call. A target is a
 * task id (the finding goes to that task, as --task), `batch` (the review-rest batch task, as --batch) or
 * `fixed:<sha>` (closed by that commit with the evidence rules of --commit). ALL OR NOTHING: every entry is checked
 * first (the key, the target task, the kinds the item allows, the commit), and one bad entry refuses the whole map with
 * nothing changed. Why: placing the findings of one review took a command each. Friction: none (no stop, no tokens).
 * No setting: the checks are the ones the single commands make. FR-149: an unparsed item may be closed here as
 * fixed:<sha> with the usual evidence rules (its key in the commit message; --fixed-elsewhere is one finding's and
 * not taken by --map, so a refused entry prints the single command that takes it); only --round refuses an unparsed item (roundSplit).
 */
function closeMap(id) {
  const spec = String(val('--map') ?? '');
  const entries = spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf('=');
      return i < 0 ? { raw: s, key: s, target: '' } : { raw: s, key: s.slice(0, i).trim(), target: s.slice(i + 1).trim() };
    });
  if (!entries.length || spec.startsWith('--')) die(`--map needs "<item>=<task|batch|fixed:sha>,...". ${USE}`);
  const mapNote = a.includes('--note') ? String(val('--note') ?? '').trim() || null : null;
  if (mapNote?.startsWith('--')) die(`--note needs one sentence. ${USE}`);
  const q0 = read();
  const o0 = q0.tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const dry = structuredClone(o0);
  const errors = [];
  const plan = [];
  const seen = new Set();
  for (const e of entries) {
    if (!e.target) {
      errors.push(`${e.raw}: no target (give <item>=<task|batch|fixed:sha>)`);
      continue;
    }
    const found = RI.findItem(o0, e.key);
    if (found.error) {
      errors.push(found.error);
      continue;
    }
    const x = found.item;
    if (seen.has(x.key)) {
      errors.push(`${x.key} is in the map twice`);
      continue;
    }
    seen.add(x.key);
    let step;
    if (e.target === 'batch') step = { key: x.key, kind: 'batch', ref: 'batch' };
    else if (e.target.startsWith('fixed:')) {
      const sha = e.target.slice('fixed:'.length);
      const c = checkCommit(o0, x, sha, null, { alone: true });
      if (c.error) {
        // FRIC-FIXED-1: the error advises --fixed-elsewhere, which --map refuses: name the command that takes it, when it would close.
        const alone = checkCommit(o0, x, sha, 'a reason', { alone: true });
        const next = x.status !== 'open' || alone.error ? '' : `; --map takes no --fixed-elsewhere, so close it alone: ${CLI} review-item ${id} ${x.key} --commit ${alone.full} --fixed-elsewhere "<one line why>"`;
        errors.push(`${x.key}: ${c.error}${next}`);
        continue;
      }
      step = { key: x.key, kind: 'fixed', ref: c.full, note: c.note };
    } else {
      const t = q0.tasks.find((y) => y.id === e.target);
      const why = !t
        ? `there is no task ${e.target}`
        : t.id === id
          ? 'a finding cannot be placed in the task it was found in'
          : ['done', 'cancelled'].includes(t.status)
            ? `${t.id} is ${t.status}`
            : restIntake(q0, o0, [x]).refusal(t);
      if (why) {
        errors.push(`${x.key}: ${why}`);
        continue;
      }
      // FR-147: --note goes with a task target, so a LOW marked before-merge (which needs one sentence to move) is moved
      // to the task that carries its fix, recorded as moved (kind task), never closed as a rejection instead.
      step = { key: x.key, kind: 'task', ref: t.id, note: mapNote };
    }
    // The item's own rules (the kinds it allows, a reason it needs), on a copy so nothing is changed yet.
    const r = RI.closeItem(dry, x.key, { kind: step.kind, ref: step.ref, note: step.note, now: 'dry' });
    if (r.error) errors.push(r.error);
    else plan.push(step);
  }
  if (errors.length) die(`Nothing changed: the map has ${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
  // SCOPE-ASK-1: what the owner is asked about is taken out before anything goes to another task.
  const asked = plan.filter((s) => RI.scopeToAsk(q0, o0, [RI.findItem(o0, s.key).item], s).length);
  const go = plan.filter((s) => !asked.includes(s));
  const batchKeys = go.filter((s) => s.kind === 'batch').map((s) => s.key);
  const rest = go.filter((s) => s.kind !== 'batch');
  const lines = [];
  let closed = [];
  if (batchKeys.length) {
    const r = toBatch(id, batchKeys);
    closed = [...r.closed];
    for (const x of r.closed) lines.push(`${id} ${x.key} placed in ${r.target}${r.made ? ' (new review-rest task)' : ''}.`);
  }
  let warnings = [];
  if (rest.length) {
    const done = editLogged('review-item', (queue) => {
      const o = queue.tasks.find((y) => y.id === id) ?? die(`Unknown task ${id}`);
      const now = new Date().toISOString();
      const out = [];
      for (const s of rest) {
        const r = RI.closeItem(o, s.key, { kind: s.kind, ref: s.ref, note: joinNotes(s.note), now, by: byName() });
        if (r.error) die(`Not closed: ${r.error}.`);
        if (s.kind === 'task') warnings = [...warnings, ...placeInTask(queue, queue.tasks.find((y) => y.id === s.ref), id, [r.item])];
        out.push({ ...r.item });
      }
      return out;
    });
    closed = [...closed, ...done];
    for (const x of done) {
      const d = x.disposition;
      lines.push(`${id} ${x.key} closed: ${d.kind} ${d.kind === 'fixed' ? d.ref.slice(0, 12) : d.ref}${d.note ? ` (${d.note})` : ''}.`);
    }
  }
  for (const w of warnings) console.log(w);
  logClosed(o0, closed);
  for (const l of lines) console.log(l);
  askOwnerScope(id, asked);
  after(id);
}

/** The heading of the finding lines in a rest task's mission or a bonus line: the task they came from (lib/reviewItems.js). */
const FROM_TASK = /(?:^From|\bDeferred review findings from|\bReview finding\(s\) from) (\S+)/;

/**
 * The unfinished task that already holds the finding `x` of the task `source`, or null: one whose mission or bonus has the
 * finding's key from that task (an undone close leaves it there), or one the same file, line and class was placed in
 * from any task. A task packed into another one counts as that one. A task that only has the same finding open itself
 * holds nothing: two such tasks would each wait for the other. Pure.
 * @param {object} x the item @param {string} source @param {object[]} tasks
 * @param {{ textOf?: (t: object) => string }} [o] a task's mission text (it may be in a file)
 * @returns {string|null}
 */
export function heldElsewhere(x, source, tasks, { textOf = (t) => String(t.mission ?? '') } = {}) {
  const open = (t) => t && t.id !== source && !['done', 'cancelled'].includes(t.status);
  const live = (id, seen = new Set()) => {
    const t = tasks.find((y) => y.id === id);
    if (open(t)) return id;
    if (t?.status === 'done' || seen.has(id)) return null;
    seen.add(id);
    const pack = tasks.find((y) => Array.isArray(y.merged_from) && y.merged_from.includes(id));
    return pack ? live(pack.id, seen) : null;
  };
  const place = (y) => `${String(y.file).replace(/\\/g, '/').toLowerCase()}:${y.line} ${y.class ?? 'other'}`;
  if (x.file && x.line != null)
    for (const t of tasks)
      for (const y of Array.isArray(t.review_items) ? t.review_items : []) {
        const placed = y.status === 'closed' && ['task', 'batch'].includes(y.disposition?.kind) && y.file && place(y) === place(x);
        const holder = placed ? live(y.disposition.ref) : null;
        if (holder) return holder;
      }
  const keys = [x.key, ...(x.also ?? [])];
  const inText = (text) => {
    let from = null;
    return String(text ?? '').split(/\r?\n/).some((l) => {
      if (l.startsWith('#')) from = null;
      from = FROM_TASK.exec(l)?.[1].replace(/[.,:]+$/, '') ?? from;
      if (!keys.some((k) => keyNamed(l, k))) return false;
      return from ? from === source : l.split(/[\s,;()`"']+/).some((w) => w.replace(/[.:]+$/, '') === source);
    });
  };
  return tasks.find((t) => open(t) && (inText(textOf(t)) || (Array.isArray(t.bonus) ? t.bonus : []).some((b) => inText(b?.text))))?.id ?? null;
}

/**
 * The keys of the `items` of a task that another task already holds, with one printed line for each. The third argument is
 * for the unit tests: the tasks, the mission reader and the printer.
 */
export function namedHeld(id, items, { tasks = read().tasks, missionOf = readMission, say = console.log } = {}) {
  const texts = new Map();
  const unread = [];
  const textOf = (t) => {
    if (!texts.has(t.id)) {
      let m;
      try {
        m = t.mission == null ? { text: '' } : missionOf(t);
      } catch (e) {
        m = { error: e.message };
      }
      if (m.error) unread.push(t.id);
      texts.set(t.id, m.text ?? '');
    }
    return texts.get(t.id);
  };
  const held = new Set();
  for (const x of items) {
    const holder = heldElsewhere(x, id, tasks, { textOf });
    if (!holder) continue;
    held.add(x.key);
    say(`${id}: left out ${x.key}: ${holder} already holds it. If it is the same finding: ${CLI} review-item ${id} ${x.key} --reject duplicate --note "${holder} holds it"`);
  }
  if (unread.length)
    say(`WARNING: the mission of ${unread.slice(0, 5).join(', ')}${unread.length > 5 ? ` and ${unread.length - 5} more` : ''} could not be read, so a finding it already holds may be placed twice.`);
  return held;
}

/**
 * `ravenseat review-item <task> --defer-all-L`: every open, valid item marked defer, into one batch task. One that another
 * task already holds is left out and named (heldElsewhere), so a finding never gets two follow-ups.
 */
function deferAll(id) {
  const o0 = read().tasks.find((x) => x.id === id) ?? die(`Unknown task ${id}`);
  const ride = require('./lib/logic/foldWire.js').restAllowed(o0, CONFIG); if (!ride.ok) { console.log(`${id}: ${ride.why}`); return; }
  // IN-10 #45: a LOW whose line a commit on the track branch changed after the review was most likely fixed by the fix
  // round: it is left open and named, so it is closed with --commit instead of sent to a batch task. Friction: none (one
  // git diff per item with a file; it moves less, never stops). No setting: it only narrows what this command moves.
  const branch = o0.branch ?? branchFor(id);
  const skipped = [];
  const free = [];
  for (const x of RI.openItems(o0).filter((y) => y.mark === 'defer' && !y.invalid)) {
    const diff = x.file && x.sha ? git(['diff', '-U0', '--no-color', x.sha, `refs/heads/${branch}`, '--', x.file]) : null;
    if (RI.lineChanged(x, diff)) skipped.push(x);
    else free.push(x);
  }
  const held = free.length ? namedHeld(id, free) : new Set();
  const keys = free.map((x) => x.key).filter((k) => !held.has(k));
  for (const x of skipped)
    console.log(
      `${id}: skipped ${x.key} (${x.file}${x.line != null ? `:${x.line}` : ''} changed on ${branch} after the review): ` +
        `if the fix is there, ${CLI} review-item ${id} ${x.key} --commit <sha> (git log ${String(x.sha).slice(0, 12)}..${branch} -- ${x.file}).`,
    );
  if (!keys.length) {
    console.log(`${id} has no open deferrable LOW findings${skipped.length || held.size ? ' left to defer' : ''}.`);
    return;
  }
  // RV-RECURSION-STOP-1: a review-rest task's LOWs go to one open rest task or one new one, never a chain of them
  // (RI.restSpot). What does not fit stays open and is named, never closed as wont-fix (WEEKEND-REVIEW-1).
  const left = RI.isRestTask(o0) ? keys.splice(RI.restSpot(read().tasks, o0, keys.length).take) : [];
  if (left.length)
    console.log(
      `${id}: ${left.length} deferrable LOW finding(s) stay open: no room in a rest task (at most ${RI.MAX_REST_ITEMS} each, and a ` +
        `rest task's rest makes no further one): ${left.join(', ')}. Close each with --commit <sha>, --task <id> or --reject.`,
    );
  if (!keys.length) return after(id);
  const r = toBatch(id, keys);
  logClosed(o0, r.closed);
  console.log(
    `${id}: ${keys.length} deferrable LOW finding(s) placed in ${r.target}${r.made ? ' (new review-rest task)' : ''}: ${keys.join(', ')}.`,
  );
  after(id);
}

/** `ravenseat review-item` (the usage is at the top of queue.mjs). */
export function cmdReviewItem() {
  // Every flag that takes a value: a value read as an item would refuse the whole call.
  const [id, ...refs] = positional(1, ['--commit', '--done', '--task', '--reject', '--note', '--by', '--owner-said', '--fixed-elsewhere', '--round', '--map']);
  if (!id) die(USE);
  if (a.includes('--fixed-elsewhere') && !a.includes('--commit'))
    die(`--fixed-elsewhere "<one line why>" goes with --commit <sha>. ${USE}`);
  const closing = ['--commit', '--done', '--task', '--batch', '--reject', '--defer-all-L', '--map'].some((f) => a.includes(f));
  const branch = trackBranchHere();
  if (closing && branch)
    die(`A review item cannot be closed from inside a track worktree (branch ${branch}); the orchestrator closes it.`);
  // IN-10 #44: the reviewers' FINDINGS are read in here too, not only at merge and resume --reason fix, so an item can
  // be listed, closed or deferred before merge (the order fix or place, then merge). The same registration merge runs:
  // keys already there are left alone, so reading twice adds nothing. Friction: none, it reads the transcripts only
  // (no tokens, no stop); a failed read is one WARNING line. Not from a track worktree: a track does not write the queue.
  if (!branch) {
    const o = read().tasks.find((x) => x.id === id);
    if (o) registerQuietly(o);
  }
  listOrClose(id, refs, closing);
  if (!branch) capQuestionStep(id, closing);
}

/**
 * FIXCAP-EARLY-1: `review-item` ends with the fix round question the open findings need, in full, so the orchestrator
 * asks with its id. A closing call prints it only when it is new. Every call first takes away one the closed findings
 * left pointless, also with --json (its line is on stderr) and in a list after a close elsewhere; --json asks nothing new.
 */
function capQuestionStep(id, closing) {
  dropCapQuestion(id);
  if (a.includes('--json')) return;
  const before = read().question ?? {};
  const qid = askCapEarly(id, { registered: true });
  const shown = qid && !(closing && before[qid]) ? qid : null;
  if (shown) for (const l of DC.capQuestionLines(read(), shown, { cli: CLI })) console.log(l);
  const seen = (q) => DC.capQuestionSeen(q, q.tasks.find((x) => x.id === id), shown);
  try {
    if (seen(read())) edit(seen); // the first is on a copy: the queue is written only when there is something to write
  } catch (e) {
    console.error(`WARNING: the question of ${id} still counts as not seen (${e?.message ?? e}); the pulse may name the review once more.`);
  }
}

function listOrClose(id, refs, closing) {
  const ref = refs[0];
  if (a.includes('--defer-all-L')) {
    if (ref) die(`--defer-all-L takes no item. ${USE}`);
    return deferAll(id);
  }
  if (a.includes('--map')) {
    if (ref) die('--map names the items itself and takes no item. ' + USE);
    return closeMap(id);
  }
  if (a.includes('--round')) {
    if (ref) die(`--round closes a whole round and takes no item. ${USE}`);
    return closeRound(id);
  }
  if (!ref) {
    if (closing) die(USE);
    return list(id);
  }
  close(id, refs);
}
