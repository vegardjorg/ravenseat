// =============================================================
// cli/merge/receive.mjs: `ravenseat receive`, the intake and the review package: the task, the stops before
// anything changes, the delivery read (the track's answer, report and handover; owner questions, assumptions and the
// owner mark), and then the package (diff, files, mission, reviewers and their prompts, the checks' lines and sections).
//
// Why a module: the receive flow in steps (SPLIT-1, see cli/merge.mjs, which runs intake, receiveEvidence, package and
// record in that order). Moved as it was: same output, exit codes and files. The two functions are cmdReceive cut at
// its seams; what one step hands the next is passed as an object, nothing is shared at module level.
//
// Used by: cli/merge.mjs (cmdReceive).
// Tested in: __tests__/queueAdopt.test.ts, lib/__tests__/queueOrchestrator.test.ts,
//   __tests__/redteam/rt08-weakened-test.test.ts, __tests__/queueFixContinue.test.ts, __tests__/redteam/rt16-changed-helper.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, CLI, commitCount, CONFIG, die, edit, editLogged, FOLDER, git, GIT_ROOT, HELP, L, MAIN_TREE, MIGR, positional, pulseCursor, read, require, ROOT, TRACK_BASE, val } from '../context.mjs';
import { attemptRows, gitLarge, gitShowAt, keepResult, lastTrackReply, logTime, missionMark, readTimeLog, reviewReportsFor, scratchpadFor, syncAttempts, taskAgents, trackReport, withWorkRoot } from '../tracks.mjs';
import { printFreeSlotsLast } from '../freeSlots.mjs';
import { notBuildingLines } from '../notBuilding.mjs';
import { doneCommandRed, stopOnDrift, stopOnMovedPin, stopOnOwnerRows } from './evidence.mjs';
import {
  catalogRulesFor, claimReceive, controlFileLines, outsideCliLines, receiveSecretScan, recordCommits, redOnBaseCheck, regressionCheck, reviewNewNames, scopeNotesFor,
  logSecretTestFakes, secretScanLines,
} from './receiveChecks.mjs';
import { commitFixesOf, gateClosesRed } from './receiveRecord.mjs';
import { noteGivenReview, registerBeforeReceive } from '../reviewItem.mjs';

const AT = require('./lib/logic/attempt.js');
const CONTROLS = require('./lib/controls.js');
const CLIENTS = require('./lib/clients/index.js');
const DC = require('./lib/doneCheck.js');
const GUIDANCE = require('./lib/guidance.js');
// The wiring spec as open items that stop done (receive records them, merge's done step checks them).
const WI = require('./lib/wiringItems.js');

// ---- RECEIVE-SUMMARY-1 (FR-143): the summary block at the end of every receive run ----------------------------------
// The orchestrator reads only the tail of a long (background) receive output, never a shell grep on it (a grep -E with |
// on a Temp path raised a permission dialog). So receive ends with one block of COPIES of its key lines: the gates
// verdict, the done command verdict, NOT DONE, the RESULT line, the WIRING line and a fix track's start line. Every such
// line is a line printed above, byte for byte; the frame carries the WIRE count.
// OUTPUT-REPEAT-1: the reviewer start lines are printed once, here and not above: the whole block (its header, each start
// line with the message that binds the review, and the merge line) closes the summary, in one piece, because
// lib/autonomy.js liftReceiveLines lifts it as one. receiveRecord.mjs hands it over with printStartBlock; it is never
// found by reading the output, so a line the track wrote cannot get into it.

/** The key lines the summary copies (each one a line receive or a step it runs prints above). */
const SUMMARY_KEEP = [
  /^Gates (?:GREEN|RED|NOT COMPLETED|green) at /,
  /^(?:BATCH|MERGE) GATE DECIDES: /,
  /^Done command (?:GREEN|RED) /,
  /^NOT DONE: /,
  // The lines receive prints the RESULT line in (never "RESULT status=" in the middle of any other line).
  /^(?:The track says: |\S+: review · |(?:Report delivery|NO REPORT DELIVERY): .*\b)RESULT status=\S/,
  /^WIRING: \d+ open item/,
  // The agent start lines are each client's own (HN-4): summaryKeeps asks the adapters (isDispatchLine), so the
  // Claude `subagent_type=` line and the Antigravity intent (cicd-RV115) are kept as before, and a new client's too.
  // FOLD-2b: the folded parts, which receive printed last before the summary (the UNFOLDED part is a waiting task again).
  /^Parts of \S+ done: /,
  /^UNFOLDED: part /,
  /^E2E-GROWTH: /,
  /^(?:WARN test|Test) size: /, // lib/testRoom.js message and NOT_CHECKED
  // FRIC-RECEIVE-1: a raised ratchet baseline stops the merge until the owner's yes (baselineRaiseLine).
  /^RATCHET BASELINE: /,
  /^REVIEWER BLOCKED: /, // queueHelpers.js blockedReviewerLine
  // CLW-2: a report delivery ends without a merge; this line says what comes instead.
  /^REPORT DELIVERY: /,
  // RESUME-NAMES-1: the start lines follow in the same block; this line says which of them not to use (lib/cutOff.js).
  /^ALREADY REPORTED \S+: /,
  /^ALREADY PRINTED \S+: /, // alreadyPrintedLine
];

/** At most this many copied lines (a long dispatch list stays readable; the frame says how many were left out). */
const SUMMARY_MAX = 40;

// The test files scripts/e2e-growth.mjs checks (its TEST_FILE): a delivery with none of them has nothing to check.
const E2E_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * AUDIT-1812C-CORE-1 (M2): the E2E-GROWTH-GUARD-1 run receive starts, or null when it starts none. Only when the
 * delivery's changed names include a test file, and from the main tree (`root`: MAIN_TREE, as the other receive
 * scripts), never from the tree receive happens to run in. `exists` can be handed in (unit tests). Pure apart from it.
 * @returns {{ script: string, cwd: string } | null}
 */
export function e2eGrowthRun(changedNames, { root, exists = fs.existsSync } = {}) {
  if (!root || !(changedNames ?? []).some((p) => E2E_TEST_FILE.test(String(p ?? '')))) return null;
  const script = path.join(root, 'scripts', 'e2e-growth.mjs');
  return exists(script) ? { script, cwd: root } : null;
}

/** Is this printed line one the summary copies? Pure. */
export function summaryKeeps(line) {
  const l = String(line ?? '');
  return l.length > 0 && l.length <= 4000 && (SUMMARY_KEEP.some((re) => re.test(l)) || Boolean(CLIENTS.dispatchAdapterOf(l)));
}

/**
 * The summary block for the key lines of one receive run, in the order they were printed (a repeated line once). The
 * first and last line are the frame; every line between them is one of `kept`, unchanged, then the `start` block, whole
 * and never cut. Pure.
 * @param {string} id
 * @param {string[]} kept the printed lines summaryKeeps chose, in order
 * @param {{ wire?: number|null, start?: string[] }} [o] wire: the WIRE lines in the track's report (null: not read in
 *   this run); start: the reviewer start block (printStartBlock), printed nowhere else
 * @returns {string[]}
 */
export function summaryBlock(id, kept, { wire = null, start = [] } = {}) {
  const lines = [...new Set((kept ?? []).filter((l) => summaryKeeps(l) && !start.includes(l)))];
  const shown = lines.slice(-SUMMARY_MAX);
  const cut = lines.length - shown.length;
  const wirePart = wire == null ? 'WIRE lines: not read' : `WIRE lines: ${Number(wire) || 0}`;
  const parts = [wirePart, `${shown.length} key line(s) copied from above${cut ? `, the first ${cut} left out` : ''}`];
  if (start.length) parts.push('the start lines are only here');
  return [`SUMMARY ${id} (${parts.join('; ')}):`, ...shown, ...start, `END SUMMARY ${id}`];
}

/**
 * The tap behind the summary: what receive (and every step it runs) writes to stdout passes through it unchanged, and
 * the key lines are kept; when the process ends (a normal end, a die, a red gate's exit) the block is written last. One
 * per process (the CLI runs one receive); module state on purpose, since the steps end the process in many places.
 */
let summaryTap = null;

/**
 * Starts the tap (once per process). `out` and `proc` are for tests; the CLI passes nothing.
 * @returns {{ setWire: (n: number|null) => void, setStart: (lines: string[]) => void, aside: (print: () => void) => void,
 *   flush: () => string[] }} aside: what `print` writes is printed and never kept (printTrackText); setStart: the
 *   reviewer start block, which flush prints (printStartBlock)
 */
export function startSummary(id, { out = process.stdout, proc = process } = {}) {
  if (summaryTap) return summaryTap;
  const kept = [];
  let wire = null;
  let start = [];
  let rest = '';
  let done = false;
  let paused = false;
  const orig = out.write;
  const take = (text) => {
    const parts = (rest + text).split(/\r?\n/);
    rest = parts.pop() ?? '';
    if (rest.length > 8000) rest = ''; // one huge line without an end is no key line
    for (const l of parts) if (summaryKeeps(l)) kept.push(l);
  };
  out.write = function summaryWrite(chunk, ...more) {
    try {
      if (!done && !paused) take(typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : '');
    } catch {
      // error-ignored: the summary is a reading aid; the output itself goes on unchanged
    }
    return orig.call(this, chunk, ...more);
  };
  const flush = () => {
    if (done) return [];
    if (rest && summaryKeeps(rest)) kept.push(rest);
    done = true;
    out.write = orig;
    const block = summaryBlock(id, kept, { wire, start });
    // A line printed without its newline ends first, so the frame starts on a line of its own.
    orig.call(out, `${rest ? '\n' : ''}${block.join('\n')}\n`);
    return block;
  };
  proc.once('exit', flush);
  const aside = (print) => {
    paused = true;
    try {
      print();
    } finally {
      paused = false;
    }
  };
  summaryTap = { setWire: (n) => { wire = n == null ? null : Number(n) || 0; }, setStart: (lines) => { start = [...lines]; }, aside, flush };
  return summaryTap;
}

/**
 * OUTPUT-REPEAT-1: the reviewer start block (L.concurrentBlock's lines, then the merge line when there is one), said once:
 * the summary prints it as its last lines. Without a summary running it is printed at once. `say` is for tests.
 * @param {string[]} lines
 * @param {(text: string) => void} [say]
 */
export function printStartBlock(lines, say = (t) => console.log(t)) {
  if (summaryTap) summaryTap.setStart(lines);
  else for (const l of lines) say(l);
}

/**
 * FIX-REVIEW-1812C-1: prints text the track wrote (its owner questions, its assumptions) past the summary's tap, so a
 * line in it shaped like a key line ("Gates GREEN at ...") is never copied into the block as receive's own. Any new
 * print of whole lines from a track's report or answer goes through here.
 * @param {string} text
 * @param {(text: string) => void} [say] for tests
 */
export function printTrackText(text, say = (t) => console.log(t)) {
  if (summaryTap) summaryTap.aside(() => say(text));
  else say(text);
}

/**
 * Prints the track's owner questions, which would otherwise stay in a file nobody opens. The text is the track's own
 * (printTrackText). `say` is for tests.
 */
export function printQuestion(asked, say = (t) => console.log(t)) {
  say(`Owner question(s) from the track (${asked.count}), also in ${CLI} decide:`);
  printTrackText(asked.text ?? "  (no \"Owner questions\" section: read the track's report and answer)", say);
}

/**
 * What a track asked, for its card (openQuestion below): `registered`, the questions with a card of their own, and
 * `unfilled`, how many it asked in free text.
 * ASK-ONCE-1: only this round's questions count, so an earlier round's never stands in for a new free-text one. One from
 * an earlier round that is still open and listed by its id in the report is a card already, so it is no free text.
 * CLI-QUESTION-READ-1: every listed item that starts with no registered id is free text, with or without a "?", read from
 * the whole section (asked.text is cut for the screen).
 * @param {{ count: number, whole: string|null }} asked L.trackQuestion's answer
 * @returns {{ registered: string[], unfilled: number }}
 */
export function askedInReport(queue, o, asked) {
  const all = L.registeredQuestions(queue, o.id, asked.count).registered;
  const { mine } = roundQuestions(queue, o, all);
  const listed = require('./lib/partialSplit.js').listedQuestions(asked.whole ?? '',(q) => all.includes(q));
  const older = [...listed.matched].filter((q) => !mine.includes(q) && !(queue.resolved ?? []).includes(q));
  const left = Math.max(0, (Number(asked.count) || 0) - mine.length);
  return { registered: [...mine, ...older], unfilled: Math.max(left - older.length, Math.min(left, listed.unnamed)) };
}

/**
 * The line for a receive again on the same commit and review round with the same reviewers, else null: their start lines
 * were printed before, so a second set is not paid for. The rule is reviewRecord's own (it keeps review_at only then).
 * @param {object} o the task as it was before this receive
 * @param {{ tip: string, mergeBase: string|null, reviewers: string[], now?: number }} x
 */
export function alreadyPrintedLine(o, { tip, mergeBase, reviewers, now = Date.now() }) {
  const record = require('./lib/deltaReview.js').reviewRecord({ tip, mergeBase, now: new Date(now).toISOString(), reviewers, prev: o });
  const at = Date.parse(o?.review_at ?? '');
  if (!tip || !record || !Number.isFinite(at) || record.review_at !== o.review_at) return null;
  return (
    `ALREADY PRINTED ${o.id}: the reviewers of this commit and round were printed ${L.ageText(Math.max(0, now - at))} ago, maybe in another chat. ` +
    'Look whether they run or have reported first, and start only the ones that are missing.'
  );
}

/** For tests: forget the tap of this process (the CLI never calls it). */
export function resetSummary() {
  summaryTap = null;
}

/**
 * MACH-FRESH-1: work from another machine was built on the base that machine had, so a text conflict with the base here is
 * looked for now, before the checks and the reviewers. A conflict is a fix round here: the delivery is recorded as with a
 * red done command, and the conflict record puts the files in the fix brief. Returns when there is none; a check that
 * could not run is said and stops nothing, since the merge makes its own trial.
 */
function machineConflictStop({ id, o0, branch, gi, scratch, folder, trackFound, result, attemptLog, pin, freshPackage }) {
  const machine = require('./lib/machineHold.js').machineOf(o0);
  if (!machine) return;
  const PR = require('./lib/parkReentry.js');
  const run = require('./lib/conflictPredict.js').makeRunner(GIT_ROOT);
  const outcome = PR.reenter({ run, task: o0, tasks: read().tasks, base: `refs/heads/${BASE}`, branch, prefix: CONFIG.branchPrefix ?? 'queue/', cli: CLI, sync: false });
  if (outcome.state === 'error') {
    console.log(`NOTE ${id}: whether its work from ${machine} conflicts with ${BASE} could not be checked (${outcome.check.error}). The merge checks it again.`);
    return;
  }
  if (outcome.state !== 'conflict') {
    // An earlier round's conflict is solved.
    if (o0.reentry || o0.merge_conflict?.source === 'reentry') edit((queue) => PR.applyOutcome(queue.tasks.find((x) => x.id === id), outcome));
    return;
  }
  const files = outcome.check.conflicts;
  const lines = [`The work from ${machine} conflicts with ${BASE} in ${files.length} file(s):`, ...files, `Merge ${BASE} into the branch, keep both intents in each file, and run the tests.`];
  const file = path.join(scratch, `conflict-${id}.md`);
  freshPackage(); // first: it makes the folder
  fs.writeFileSync(file, `# Conflict with ${BASE} (${id})\n\n${lines[0]}\n\n${files.map((f) => `- ${f}`).join('\n')}\n\n${lines.at(-1)}\n`);
  edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    stopOnMovedPin(id, pin, { task: o });
    const now = new Date().toISOString();
    if (o.status !== 'review') {
      const s = L.setStatus(o, 'review', now);
      if (s.error) die(s.error);
    }
    if (result) o.result = result;
    recordCommits(o, gi);
    o.review_package = folder;
    require('./lib/logic/pick.js').markReceived(o);
    if (trackFound.report) {
      o.report_received = trackFound.report.mtimeMs;
      o.report_seen = Math.max(Number(o.report_seen ?? 0), trackFound.report.mtimeMs);
    }
    o.t_receive ??= now;
    PR.applyOutcome(o, outcome);
    L.openBlock(o, 'gate-red', { note: `conflicts with ${BASE} at receive (${files.length} file(s))` });
    if (o.attempts?.length) {
      syncAttempts(o, attemptLog);
      o.attempts = AT.recordReceive(o.attempts, {
        sha: pin.tip,
        outcome: AT.receiveOutcome({ status: result?.status ?? null, doneRed: true }),
        evidenceId: null,
        now,
        report: trackFound.report?.path ?? null,
        handover: trackFound.handover?.path ?? null,
        usage: result?.client_usage ?? null,
      });
    }
    return o;
  });
  if (!o0.picked_by) pulseCursor(`receive ${id} conflicts with ${BASE}`);
  doneCommandRed(id, { run: { tail: lines }, file }, { scratch, what: `trial merge with ${BASE}` });
}

/**
 * The first step of `ravenseat receive` (the usage is at the top of queue.mjs): the task, the stops, and the delivery as
 * the track left it. Returns what the later steps read.
 */
export function receiveIntake() {
  // ---- A track has delivered -> review + review package as plain files + reviewer prompts ----
  const id = positional(1, ['--scratchpad', '--result', '--done-cwd'])[0];
  if (!id) die('receive <id> [--scratchpad <folder>] [--result "RESULT ..."] [--force] [--all] [--rerun-gates]');
  const o0 = read().tasks.find((x) => x.id === id);
  if (!o0) die(`Unknown task ${id}`);
  if (!['running', 'picked', 'review'].includes(o0.status))
    die(`${id} has status ${o0.status}; receive applies to running, picked or review.`);
  // Before any git command and any change: a difference in what runs at the next git command is the owner's to settle.
  stopOnDrift(`${CLI} receive ${id}`);
  // The owner rows the task relies on, confirmed against the owner log (owner decision B2), before anything changes.
  stopOnOwnerRows(id, `${CLI} receive ${id} again`);
  const scratch = scratchpadFor(o0.scratchpad ?? null);
  if (!scratch) die('receive needs --scratchpad <folder> (or QUEUE_SCRATCHPAD).');
  const branch = o0.branch ?? branchFor(id);
  // RECEIVE-SNAPSHOT-1 (lib/receivePin.js, LOG-2): the branch tip, the base and the merge base are pinned once, here, as
  // commit ids; the commit count, the diff, the files, the gates, the package and the record all read these, never the
  // branch name again (KS-S26, review gap#2 L2: the count was read by name before the pin).
  const pinTip = git(['rev-parse', '--verify', `refs/heads/${branch}`]);
  if (!pinTip) die(`Branch ${branch} does not exist.`);
  // The full ref, never the bare name: git resolves refs/tags/<name> before refs/heads/<name>, so a tag named like the
  // base (refs are shared across worktrees) would pin the track's own tip and empty the diff and the secret scan. No
  // local base branch is a stop, never a fall back to the bare name (KS-S26, review security#3 L1).
  // PR-FLOW-1: with merge.deliver pull-request the pull request's base is the remote's, so the diff is read against that.
  const remoteBase = require('./lib/pullRequest.js').isOn(CONFIG);
  const pinBase = git(['rev-parse', '--verify', `${remoteBase ? TRACK_BASE : `refs/heads/${BASE}`}^{commit}`]);
  if (!pinBase && remoteBase)
    die(`${id}: ${TRACK_BASE} is not here, so receive cannot pin the base of its pull request. Nothing changed; run git fetch ${CONFIG.remote || 'origin'}, then ${CLI} receive ${id} again.`);
  if (!pinBase)
    die(`${id}: the base branch ${BASE} has no local branch (refs/heads/${BASE}), so receive cannot pin it. Nothing changed; create or fetch it, then run ${CLI} receive ${id} again.`);
  const gi = { exists: true, commits: commitCount(git(['rev-list', '--count', `${pinBase}..${pinTip}`])) };
  // A count git could not make is no empty delivery: nothing is judged on it.
  if (gi.commits === null) die(`${id}: git could not count the commits of ${branch}. Nothing changed; run ${CLI} receive ${id} again.`);
  // LOG-6 (RCV-DEDUP-1): one receive per track, claimed before the first write (the queue, the package folder rev-<id>
  // below), so a second receive of the same id is refused with ALREADY RECEIVING and leaves the live one's package alone.
  claimReceive(id, { tip: pinTip });
  // RECEIVE-SUMMARY-1: from here every line receive prints passes the tap, and the run ends with the summary block.
  startSummary(id);
  /**
   * PS-4 (lib/startChecks.js): ownerQuestions=<n> against the items in the report's owner question section. A mismatch
   * is one NOTE line, never a stop; planChecks.ownerQuestionCount false turns it off.
   */
  const ownerQuestionNote = (v) => {
    const note = require('./lib/startChecks.js').ownerQuestionNote({ ...v, config: CONFIG });
    if (note) console.log(note);
  };
  /** The card in ravenseat decide. The report's path goes with it, since the note holds only the start of the question. */
  // Section 6.3 of plans/autonomi-nivaa-utredning.md: ownerQuestions=<n> against the questions the track registered with
  // `ravenseat question`. What is beyond them was free text, so the card is marked "Not filled in by the agent" and one
  // NOTE line is printed. A complete delivery never gets here with free text while receiveChecks.unregisteredQuestions
  // is on (receiveChecks.mjs unregisteredQuestionStop sends it back first); this is the no-commit, PARTIAL and off path.
  const openQuestion = (queue, o, asked, file) => {
    const reg = askedInReport(queue, o, asked);
    const note = L.registeredQuestionNote(o.id, reg, CLI);
    if (note) console.log(note);
    const opened = L.openBlock(o, 'track-question', { note: asked.note });
    if (opened.block && file) opened.block.file = file;
    if (opened.block) {
      opened.block.unfilled = reg.unfilled;
      opened.block.registered = reg.registered;
    }
  };
  // CLW-2 (LOG-8, build plan B5.4): a class U task's delivery is its report, not commits. Set below when this round's
  // report is there with a finished RESULT line; the gates, the record and the closing lines read it.
  let reportOnly = false;
  // CLW-2 fix round 1 (reviewer-security M1): what the report route decided on (the report found, its text read once,
  // the verdict and its source), so the rest of receive pins and records that same report, never a second read.
  let reportRead = null;
  if (gi.commits === 0) {
    // No commits is no delivery, but the track may have said why: a mission it could not do without the owner's answer.
    // What it said is read first, so the answer does not stay in a file while the task looks like it is running.
    const reply = lastTrackReply(taskAgents(o0));
    const found = trackReport(o0, [scratch, o0.scratchpad ?? null]);
    const file = found.report?.path && fs.existsSync(found.report.path) ? found.report.path : null;
    keepResult(o0, [found.report?.path, found.handover?.path]); // here too: most of these ways end the receive below
    // AUD-B6-5: a report receive took in already, or one from before the last ravenseat resume, has been dealt with.
    // Never report_seen: the pulse saves it when it first lists the report, so it says "seen", not "dealt with".
    const fresh = !file || found.report.mtimeMs > dealtWith(o0);
    const reportText = file && fresh ? fs.readFileSync(file, 'utf8') : null;
    // An explicit --result is the orchestrator's word and is always used; the reply and the report only when fresh.
    const explicit = L.parseResult(val('--result'));
    const both = !explicit && fresh ? saidResult({ reply, reportText, tip: pinTip, id, cli: CLI }) : null;
    const said = explicit ?? both?.result ?? null;
    // CLW-1: another attempt's report opens no question and is not shown as this track's word.
    // A stale reply is never read: not checked for a foreign attempt, so not used for the question text either.
    const freshReply = fresh ? reply : null;
    if (fresh || explicit) stopOnForeignAttempt(o0, { reply: freshReply, reportText, reportPath: file });
    // CLW-2: a report delivery (the task's delivery is report, this round's report, RESULT status=DONE) is taken without --force; the rest
    // of receive runs as for any delivery (no gate: there is no code), and it ends without a merge. Fix round 1 (M1):
    // the verdict is the report's own RESULT line, never the track's reply (a reply saying DONE over a PARTIAL or
    // RESULT-less report took it); an explicit --result stays the orchestrator's override.
    const verdict = reportVerdict({ explicit, reportText });
    verdict.result = require('./lib/trackActivity.js').outputResult(o0, verdict.result, { ravenseat: CLI });
    const kind = reportDelivery({ cls: o0.class, delivery: o0.delivery, commits: gi.commits, hasReport: !!file, fresh, result: verdict.result });
    reportOnly = kind?.take === true;
    if (reportOnly) {
      reportRead = { found, file, text: reportText, result: verdict.result };
      console.log(reportTakenLine(id, verdict.result, { source: verdict.source, task: o0 }));
    }
    else if (!a.includes('--force')) {
      if (both?.note) console.log(both.note);
      noDelivery({ verdict: reportText == null ? null : verdict.result, reportMs: reportText == null ? null : found.report.mtimeMs, handover: found.handover?.path ?? null, id, o0, branch, kind, file, said, reportText, freshReply, printQuestion, ownerQuestionNote, openQuestion });
    }
  }
  // The rest of the pin (tip and base are pinned above): the merge base, and the scope every diff below reads.
  const pinMergeBase = git(['merge-base', pinBase, pinTip]);
  const scope = `${pinBase}...${pinTip}`;
  const folder = path.join(scratch, `rev-${id}`);
  // The track's answer (from the transcript), track-result.md and handover.md from the track folder in the scratchpad.
  const agents = taskAgents(o0);
  // The attempt (lib/logic/attempt.js): its rows are read here, before the lock and after taskAgents wrote any killed
  // agent's row. Every way out of receive below records on it, so the fix round a red check starts is a new attempt.
  const attemptLog = attemptRows([o0]);
  const trackReply = lastTrackReply(agents);
  // Adoption: the newest report in the orchestrator's and the task's scratchpad, also from a fix round (<id>-r<N>/).
  // CLW-2 fix round 1 (M1): a report delivery keeps the report its route was decided on (found, read and timed once).
  const trackFound = reportRead?.found ?? trackReport(o0, [scratch, o0.scratchpad ?? null]);
  const reportPath = reportRead ? reportRead.file : trackFound.report?.path && fs.existsSync(trackFound.report.path) ? trackFound.report.path : null;
  const reportText = reportRead ? reportRead.text : reportPath ? fs.readFileSync(reportPath, 'utf8') : null;
  // SCRATCH-OUT-TEMP: also a result the track wrote by hand (no draft-result) is kept in the data folder.
  keepResult(o0, [trackFound.report?.path, trackFound.handover?.path]);
  // The rest of the pin: the task's active attempt as the queue has it now and the report just read (its time).
  let reportMtime = reportRead ? (reportRead.found.report?.mtimeMs ?? null) : null;
  try {
    if (!reportRead) reportMtime = reportPath ? fs.statSync(reportPath).mtimeMs : null;
  } catch {
    reportMtime = null; // error-ignored: gone since the read, so the pin has no report and the check skips it
  }
  const pin = require('./lib/receivePin.js').pinOf({
    branch, tip: pinTip, base: pinBase, mergeBase: pinMergeBase,
    attempt: AT.current((read().tasks ?? []).find((x) => x.id === id) ?? o0),
    // Size and content hash of the text read above, so a rewrite in the same mtime tick is seen (lib/receivePin.js).
    report:
      reportMtime != null
        ? {
            path: reportPath,
            mtimeMs: reportMtime,
            size: Buffer.byteLength(reportText ?? '', 'utf8'),
            hash: require('node:crypto').createHash('sha256').update(reportText ?? '', 'utf8').digest('hex'),
          }
        : null,
  });
  // A report delivery records the verdict its route was taken on (--result, else the report's RESULT line).
  // Else --result is the orchestrator's word, and without it the reply and the report count together (saidResult).
  let result = reportRead?.result ?? L.parseResult(val('--result'));
  let differ = null;
  if (!result) ({ result, note: differ } = saidResult({ reply: trackReply, reportText, tip: pinTip, id, cli: CLI }));
  // CLW-1: a delivery that names another attempt stops here, before anything is printed as its word or recorded.
  // LOG-6: also before the package folder below is replaced, so a refused delivery leaves the last package as it was.
  stopOnForeignAttempt(o0, { reply: trackReply, reportText, reportPath: trackFound.report?.path ?? null });
  if (differ) console.log(differ);
  if (!reportRead) result = require('./lib/trackActivity.js').outputResult(o0, result, { ravenseat: CLI });
  // DELIVERY-KIND-1: a code-and-report task without its report is PARTIAL (the lines below still say what the track said),
  // and a report task that has commits is said plainly; the commits go on through receive as any delivery.
  const saidStatus = result?.status ?? null;
  result = withoutReport(o0, result, { hasReport: !!reportPath });
  const withCommits = reportCommitsLine(o0, { commits: gi.commits, branch });
  if (withCommits) console.log(withCommits);
  // The whole track diff. WHICH reviewers run, the DB objects, the test-weakening check and the ownership notes always
  // use it, also when the package itself is a delta (below).
  // null is a git call that failed, never "no changes" (FAULT-MERGE-1): it stops here, before the gates and freshPackage.
  // An empty answer is fine: a report delivery has no commits.
  const wholeDiff = (...flags) => {
    const args = ['diff', ...flags, scope];
    const out = gitLarge(args);
    if (out === null)
      die(`${id} is not received: git ${args.join(' ')} failed, so what the track changed cannot be read. Nothing was done. Check it with git ${args.join(' ')}, then run ${CLI} receive ${id} again.`);
    return out;
  };
  const stat = wholeDiff('--stat');
  const diff = wholeDiff();
  const { copy, skipped } = L.packageFiles(wholeDiff('--name-status', '--no-renames'), wholeDiff('--numstat', '--no-renames'));
  const files = {};
  /**
   * AUD-B6-5 (verify-B 3.5): the package folder is made again (a new round after a fix replaces the old one; only files
   * we made ourselves) by the first step that records this delivery: receivePackage after its pin check, or a red
   * gate, done command or question stop in receiveEvidence. Never here, so a receive that stops with "Nothing changed"
   * (a moved pin, no worktree for the gates) leaves the last package as it was. Runs once.
   * DELTA-UNSEEN-1: gives the reports on the last package, for receivePackage's deltaScope, null when they were not read
   * (then: the whole package). Read before the folder goes, since a reviewer in another client reports in a file there;
   * who answered in one is kept on the task, for the receive after a red one.
   */
  let freshDone = false;
  let lastReports = null;
  const freshPackage = () => {
    if (freshDone) return lastReports;
    freshDone = true;
    try {
      // A PARTIAL delivery records no review_sha, only its commit and round in review_rounds.
      if (o0.review_sha || o0.review_rounds?.length) lastReports = reviewReportsFor(o0);
    } catch (err) {
      console.log(`WARN ${id}: the review reports could not be read (${String(err?.message ?? err).slice(0, 200)}).`);
    }
    Object.assign(o0, registerBeforeReceive(o0)); // REVIEW-GATE-GRANT-1: reports finished since the last receive, before their folder goes and a new review is recorded
    const RI = require('./lib/reviewItems.js');
    if (RI.noteAnswered(o0, lastReports))
      edit((queue) => {
        const o = queue.tasks.find((x) => x.id === id);
        if (o) RI.noteAnswered(o, lastReports);
      });
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(path.join(folder, 'files'), { recursive: true });
    if (trackReply) {
      // Agent text: redacted before it is stored, withheld if that fails (lib/storeText.js, lib/sinkRegister.js).
      fs.writeFileSync(path.join(folder, 'trackReply.md'), require('./lib/storeText.js').storeText(trackReply));
      files.trackReply = true;
    }
    for (const [k, measure, n] of [
      [reportPath, 'trackReport.md', 'report'],
      [trackFound.handover?.path, 'handover.md', 'handover'],
    ]) {
      if (k && fs.existsSync(k)) {
        fs.copyFileSync(k, path.join(folder, measure));
        files[n] = true;
      }
    }
    return lastReports;
  };
  const asked = L.trackQuestion({ result, reportText, reply: trackReply });
  // Owner claims without this mission's owner mark (lib/ownerMark.js, roadmap 0æ N4): a line and a package section.
  const OM = require('./lib/ownerMark.js');
  // A cloud mission is built elsewhere and has no mark, so it is not checked.
  const suspicious = OM.suspicious([reportText, trackReply], o0?.cloud ? null : missionMark(o0));
  for (const l of OM.receiveLines(id, suspicious)) console.log(l);
  for (const l of require('./lib/planCopy.js').receivePlans({ cls: o0.class, id, folder: FOLDER, dir: reportPath ? path.dirname(reportPath) : path.join(withWorkRoot([scratch])[0], id) })) console.log(l);
  if (asked) printQuestion(asked);
  ownerQuestionNote({ result, reportText, reply: trackReply });
  // The choices the track made itself: shown here and in the package so the owner reads them before the merge.
  const assumptions = L.assumptionSection(reportText) ?? L.assumptionSection(trackReply);
  if (assumptions)
    printTrackText(
      `Assumptions ${id}'s track made (read them before you merge; to change one: ${CLI} resume ${id} --reason fix --answer "<text>"):\n${assumptions}`,
    );
  // The other live tasks, read once for both fingerprint checks (each parse of queue.json costs about 50 ms).
  let othersCache = null;
  const othersRunning = () =>
    (othersCache ??= read().tasks.filter((x) => x.id !== id && ['running', 'review', 'picked'].includes(x.status)).map((x) => x.id));
  // The owner's own Claude setup: did a listed entry in ~/.claude change while the track ran (lib/claudeFingerprint.js)?
  if (o0.claude_fp && CONFIG?.claudeFingerprint !== false) {
    const CFP = require('./lib/claudeFingerprint.js');
    const changes = CFP.compare(o0.claude_fp, CFP.fingerprint({ dir: o0.claude_fp.dir }));
    const others = othersRunning();
    for (const l of CFP.warningLines(id, changes, { dir: o0.claude_fp.dir, others })) console.log(l);
  }
  // The main tree's control files (lib/controlFiles.js): a change no commit explains while the track ran. Warns only.
  // Always on (SAFETY-ALWAYS-ON-1): controlFiles.fingerprint false in the config is ignored (lib/alwaysOn.js).
  if (o0.control_fp) {
    const others = othersRunning();
    for (const l of controlFileLines(id, o0.control_fp, others)) console.log(l);
  }
  // A weakened setting no setting-weakened row explains: queue.config.json was edited outside the CLI (lib/guardLog.js).
  for (const l of outsideCliLines(`receive ${id}`)) console.log(l);
  const claims = [
    ...claimLines({ id, o0, branch, result, pin }),
    ...coverageOf({ o0, result, reportPath, changed: [...copy, ...skipped.map((h) => h.path)] }),
  ];
  for (const l of claims) console.log(l);
  // IN-16: a missing report is not an unfinished track; uncommitted files in the worktree are named (lines only).
  for (const l of reportMissing({ id, branch, commits: gi.commits, hasReport: !!reportPath && fs.existsSync(reportPath), status: saidStatus }))
    console.log(l);
  if (gi.commits > 0 && result?.status !== 'PARTIAL') machineConflictStop({ id, o0, branch, gi, scratch, folder, trackFound, result, attemptLog, pin, freshPackage });
  return {
    id, o0, scratch, branch, gi, openQuestion, scope, folder, stat, diff, copy, skipped, attemptLog, trackReply, files,
    trackFound, reportText, result, asked, suspicious, assumptions, claims, pin, freshPackage, reportOnly,
  };
}

/**
 * CLW-1 (lib/logic/attempt.js foreignReports): a RESULT line that names another attempt than the task's current one
 * (`attempt=a<N>`, which the hand-run Codex and Antigravity lines ask for) stops receive with the current attempt and
 * its report path. Each source is checked on its own: --result, the track's answer and the report file. A RESULT line
 * without an attempt is read as before (Claude tracks, and every report from before CLW-1).
 */
/**
 * AUD-B6-5 (verify-A 1.4): the time (ms) up to which the task's reports have been dealt with: the last report receive took
 * in (report_received), the last ravenseat resume (resumed[].time) or the last start (started: a task set back to waiting
 * and started again leaves the old report on disk), whichever is later; 0 when none. report_seen is
 * left out on purpose: the pulse sets it to the report's mtime when it lists a delivery, which made a 0-commit track's
 * report look old to receive, so its question never opened.
 */
export function dealtWith(o) {
  const resumed = Array.isArray(o?.resumed) ? o.resumed : [];
  const times = [Number(o?.report_received ?? 0) || 0, Date.parse(o?.started ?? '') || 0, ...resumed.map((r) => Date.parse(r?.time ?? '') || 0)];
  return Math.max(0, ...times);
}

function stopOnForeignAttempt(o0, { reply, reportText, reportPath }) {
  const attempt = AT.current(o0);
  const foreign = AT.foreignReports(attempt, [
    { from: '--result', result: L.parseResult(val('--result')) },
    { from: "the track's answer", result: L.parseResult(reply) },
    { from: reportPath ?? 'the report', result: L.parseResult(reportText) },
  ]);
  if (foreign.length) die(AT.foreignReportMessage(o0.id, attempt, foreign, CLI));
}

// ---- CLW-2 (LOG-8, build plan B5.4): a report delivery, taken without --force ------------------------------------------
// A task whose delivery is report (lib/taskFields.js deliveryOf, DELIVERY-KIND-1: its delivery field, else class U; a
// read-only client such as the Codex and Antigravity hand runs can do no more) hands in track-result.md, never a commit. Receive takes it when the branch has no commits,
// the report is this round's (fresh, and CLW-1's attempt check passed) and its RESULT line says DONE. It then runs as for
// any delivery, except that no quick gate runs (the tip is the base: there is no code) and it ends without a merge. A
// missing report, an old one, one without a RESULT line, an unfinished one and a code task with no commits stay their own
// stops, each with its own line (the old "Nothing to receive" path).

const { deliveryOf } = require('./lib/taskFields.js');

/** Why the report is the delivery, for the lines below: the task's own field, else its class. */
const reportWhy = (task) => (task?.delivery ? `has delivery ${deliveryOf(task)}` : `is class ${task?.class ?? 'U'}`);

/** The line for a task that hands in a report but whose branch has commits, or null. It stops nothing. Pure. */
export function reportCommitsLine(task, { commits, branch }) {
  if (!(Number(commits) > 0) || deliveryOf(task) !== 'report') return null;
  return (
    `REPORT TASK WITH COMMITS: ${task.id} hands in a report (${task.delivery ? 'delivery report' : `class ${task.class}`}), but ${branch} has ${commits} commit(s). ` +
    'Nothing is lost: they stay on the branch and are received as code, with gates, review and a merge. Read them before you merge.'
  );
}

/**
 * The RESULT receive goes on with: PARTIAL for a code-and-report task without its report, whatever the RESULT line says
 * (half of the delivery is missing), else the result as it was. Pure.
 */
export function withoutReport(task, result, { hasReport }) {
  if (hasReport || deliveryOf(task) !== 'code-and-report') return result;
  return { ...(result ?? {}), status: 'PARTIAL' };
}

/**
 * What a delivery with no commits is. Pure.
 * @param {{ cls?: string|null, delivery?: string|null, commits: number, hasReport?: boolean, fresh?: boolean, result?: { status?: string }|null }} v
 *   cls the task's class; delivery its delivery field; commits the branch's commits ahead of the base; hasReport a track-result.md was found; fresh
 *   it is newer than the last receive or resume (dealtWith); result the RESULT line read for this round (or null)
 * @returns {{ take: true }|{ take: false, why: 'missing'|'old'|'no-result'|'unfinished', status?: string }|null}
 *   null when the report rule does not apply (commits, or a task that hands in code)
 */
export function reportDelivery({ cls = null, delivery = null, commits, hasReport = false, fresh = false, result = null } = {}) {
  if (Number(commits) !== 0 || deliveryOf({ class: cls, delivery }) !== 'report') return null;
  if (!hasReport) return { take: false, why: 'missing' };
  if (!fresh) return { take: false, why: 'old' };
  if (!result?.status) return { take: false, why: 'no-result' };
  if (String(result.status).toUpperCase() !== 'DONE') return { take: false, why: 'unfinished', status: String(result.status) };
  return { take: true };
}

/**
 * CLW-2 fix round 1 (reviewer-security M1): the verdict the report route reads. An explicit --result is the orchestrator's
 * override; otherwise only the report's own RESULT line counts, never the track's reply (a reply saying DONE must not
 * carry a PARTIAL or RESULT-less report). Pure.
 * @param {{ explicit?: object|null, reportText?: string|null }} v explicit: the parsed --result (or null)
 * @returns {{ result: object|null, source: '--result'|'report' }} source 'report': the track's report file (read only;
 *   the key is no file name, so the data folder scan sees no new write)
 */
export function reportVerdict({ explicit = null, reportText = null } = {}) {
  if (explicit) return { result: explicit, source: '--result' };
  return { result: L.parseResult(reportText) ?? null, source: 'report' };
}

/**
 * What the track said, from its reply and its report: neither may hide what the other says. When they name different
 * commits and one is the branch tip, that line counts (a corrected report beats an old reply); else the stricter of each
 * field does: PARTIAL first, then any status but DONE, and the higher question count. A line with no finished status (a
 * draft) counts only when it is alone. Pure.
 * @returns {{ result: object|null, note: string|null }} note: one line when the two differ
 */
export function saidResult({ reply = null, reportText = null, tip = null, id = '', cli = 'ravenseat' } = {}) {
  const [a, b] = [L.parseResult(reply), L.parseResult(reportText)];
  const finished = (r) => r?.status && r.status !== 'TODO';
  if (!finished(a) || !finished(b)) return { result: finished(b) ? b : (a ?? b), note: null };
  // A head that is no commit sha (-, HEAD, too short) names no commit: it counts as missing.
  const sha = (r) => (/^[0-9a-f]{7,64}$/.test(r.head ?? '') ? r.head : null);
  const isTip = (r) => sha(r) !== null && String(tip ?? '').toLowerCase().startsWith(r.head);
  const count = (r) => r.ownerQuestions ?? 0;
  const oneHead = !sha(a) || !sha(b) || a.head.startsWith(b.head) || b.head.startsWith(a.head);
  if (oneHead && a.status === b.status && count(a) === count(b)) return { result: a, note: null };
  const byTip = !oneHead && isTip(a) !== isTip(b);
  let result = isTip(b) ? b : a;
  if (!byTip) {
    const rank = (r) => (r.status === 'PARTIAL' ? 2 : r.status === 'DONE' ? 0 : 1);
    result = rank(b) > rank(a) ? b : a;
    const n = Math.max(count(a), count(b));
    // The stored line is shown as the track's word later, so it says the same count.
    if (count(result) !== n) {
      const said = /\bownerQuestions=\S*/i;
      const line = said.test(result.line) ? result.line.replace(said, `ownerQuestions=${n}`) : `${result.line} ownerQuestions=${n}`;
      result = { ...result, ownerQuestions: n, line };
    }
  }
  const word = (r) => `status=${r.status} ownerQuestions=${count(r)}${r.head ? ` head=${r.head.slice(0, 12)}` : ''}`;
  const note =
    `NOTE: ${id}'s reply says ${word(a)} and track-result.md says ${word(b)}; ` +
    `the ${byTip ? 'one of the branch tip' : 'stricter'} counts: ${word(result)}. To overrule: ${cli} receive ${id} --result "RESULT ..."`;
  return { result, note };
}

/** The intake line of a report delivery receive takes; `source` says where the verdict came from. Pure. */
export function reportTakenLine(id, result, { source = 'report', task = null } = {}) {
  const where = source === '--result' ? "the orchestrator's --result" : "this round's track-result.md";
  return (
    `Report delivery: ${id} ${reportWhy(task)} (it only reads), its branch has no commits, and ${where} ` +
    `says ${result?.line ?? 'RESULT status=DONE'}. Taken as the delivery without --force: no quick gate (there is no code), ` +
    'and no merge at the end.'
  );
}

/**
 * The line that says why a report task's report is not taken (the report rule applied and said no), or null. Pure.
 * @param {string} id
 * @param {{ take: boolean, why?: string, status?: string }|null} kind reportDelivery's answer
 * @param {{ file?: string|null, cli?: string, task?: object|null }} [o]
 */
export function reportNotTakenLine(id, kind, { file = null, cli = 'ravenseat', task = null } = {}) {
  if (!kind || kind.take) return null;
  const head = `NO REPORT DELIVERY: ${id} ${reportWhy(task)}, so its delivery is track-result.md, not commits, but`;
  if (kind.why === 'missing')
    return `${head} no track-result.md was found for it (the mission names the folder; a hand run writes it there). Nothing was taken.`;
  if (kind.why === 'old')
    return `${head} ${file ?? 'its track-result.md'} was received already or is from before the last ${cli} resume: this round wrote no new report. Nothing was taken.`;
  if (kind.why === 'no-result')
    return `${head} ${file ?? 'its track-result.md'} has no RESULT line, so it is no finished delivery. It must start with RESULT status=DONE ...; then ${cli} receive ${id} again.`;
  return `${head} its RESULT line says status=${kind.status ?? '?'}: unfinished, so it is not taken as the delivery.`;
}

/**
 * The stop of a delivery with no commits that is not taken (receiveIntake): a code task with no commits, or a report
 * delivery that is missing, old, without a RESULT line or unfinished. The track's word and its owner questions are read
 * first (TRACK-ENDQ-1: only registered questions make the task wait on the owner). Never returns.
 * CLIENT-AUDIT-FIX-1: `verdict` is this round's report as receive reads it and `reportMs` its mtime (null without a new
 * report). A launched run's attempt is closed on its own report first (attempt.js endLaunchedPartial), so the resume or
 * fill named below can start a round; when that report has no RESULT line, the attempt close command is printed.
 */
function noDelivery({ verdict = null, reportMs = null, handover = null, id, o0, branch, kind, file, said, reportText, freshReply, printQuestion, ownerQuestionNote, openQuestion }) {
  const notTaken = reportNotTakenLine(id, kind, { file, cli: CLI, task: o0 });
  if (notTaken) console.log(notTaken);
  if (said) console.log(`The track says: ${said.line}`);
  const over = { attemptId: AT.current(o0)?.id ?? null, result: verdict, now: new Date().toISOString(), report: file, reportMs, handover };
  const noResult = AT.launchedNoResultLine(id, o0.attempts, { ...over, ravenseat: CLI });
  if (noResult) console.log(noResult);
  if (AT.endLaunchedPartial(o0.attempts, over) !== o0.attempts) {
    edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      if (o) o.attempts = AT.endLaunchedPartial(o.attempts, over);
    });
    console.log(`Attempt ${over.attemptId} of ${id} is closed as partial: the launched run reported, and nothing was taken.`);
  }
  const asked = L.trackQuestion({ result: said, reportText, reply: freshReply });
  ownerQuestionNote({ result: said, reportText, reply: freshReply });
  let waitsOn = null;
  if (asked) {
    printQuestion(asked);
    edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      o.result = said;
      openQuestion(queue, o, asked, file);
      waitsOn = waitOnOwner(queue, o);
    });
  }
  // TRACK-ENDQ-1: the track ended with no commits and only registered owner questions, so the task waits on the owner
  // (status waiting, the questions on waiting_on), never running. Resolving them lets fill start a round with the answer.
  if (waitsOn && !waitsOn.open.length)
    die(
      `Nothing to receive: ${branch} has no commits ahead of ${BASE}. ${id}'s track asked the owner and made no commits, ` +
        `and the owner has answered (${waitsOn.answered.join(', ')}), so ${id} is back in the queue (status waiting), not running.\n` +
        `Next: ${CLI} fill starts a new round with the answer (or ${CLI} set ${id} cancelled --remark "<why>").`,
    );
  if (waitsOn)
    die(
      `Nothing to receive: ${branch} has no commits ahead of ${BASE}. ${id}'s track asked the owner and made no commits, ` +
        `so ${id} now waits on you (status waiting, waiting on ${waitsOn.open.join(', ')}), not running.\n` +
        `Next: ${CLI} resolve ${waitsOn.open.join(' ')} --answer "<text>"; ${CLI} fill then starts a new round with the answer ` +
        `(or ${CLI} set ${id} cancelled --remark "<why>").`,
    );
  die(
    `Nothing to receive: ${branch} has no commits ahead of ${BASE}, and ${id} stays ${o0.status}.\n` +
      (kind
        ? `A report delivery is this round's track-result.md with RESULT status=DONE (no commit needed); see the line above.\n`
        : 'The agent may not have committed: look for uncommitted work in its worktree (git worktree list).\n') +
      `Next: ${CLI} resume ${id} --reason context${asked ? ' --answer "<text>"' : ''} for a new round, ${CLI} set ${id} done if the work is already on ${BASE}, ` +
      `or ${CLI} set ${id} cancelled --remark "<why>". --force makes an empty package anyway.`,
  );
}

/**
 * TRACK-ENDQ-1: a track that ended with no commits and asked the owner only through registered questions leaves running
 * for waiting on the owner (mutates the task inside receive's edit): status waiting (L.setStatus, as `set <id> waiting`)
 * with the open registered questions on waiting_on, so the start rules hold it until they are resolved; resolve closes
 * the track-question block (questions.js closeAnsweredBlocks) and fill starts a new round with the answer. A question
 * asked only in free text (unfilled) has no id to wait on, so that task stays running for `resume --answer` as before.
 * Fix round 1 (M1): questions the owner resolved before receive ran (the 14.12 order) close the block at once and the
 * task goes to waiting with nothing open, so fill can start it with the answer.
 * Fix round 2 (M1): openQuestion, just before, put only the questions this report asks on the block, so one from an earlier
 * round, already answered, does not stand in for a new free-text question: the decide card asks for the free text and the
 * task stays running.
 * @returns {{ open: string[], answered: string[] }|null} the questions it waits on and the ones already answered, or null
 *   when the task was left as it was
 */
function waitOnOwner(queue, o) {
  const block = L.openBlockOf(o);
  if (!o || o.status !== 'running' || block?.code !== 'track-question') return null;
  const registered = Array.isArray(block.registered) ? block.registered : [];
  if (Number(block.unfilled) > 0 || !registered.length) return null;
  const resolved = new Set(queue.resolved ?? []);
  const open = registered.filter((q) => !resolved.has(q));
  const answered = registered.filter((q) => resolved.has(q));
  const now = new Date().toISOString();
  const s = L.setStatus(o, 'waiting', now);
  if (s?.error) return null;
  if (open.length) o.waiting_on = [...new Set([...(o.waiting_on ?? []), ...open])];
  else L.closeBlock(o, { now: Date.parse(now) });
  return { open, answered };
}

/** The questions of the task's current round (lib/logic/questions.js), also for cli/pulse/collect.mjs. */
export const { roundQuestions } = require('./lib/logic/questions.js');

/**
 * IN-16 (lib/logic/attempt.js reportMissingLines): the REPORT MISSING and UNCOMMITTED lines. The worktree is the one
 * with the branch checked out; none, or a git command that fails, gives no UNCOMMITTED line (lines only, never a stop).
 */
function reportMissing({ id, branch, commits, hasReport, status }) {
  if (hasReport && status !== 'PARTIAL') return [];
  let where = null;
  let uncommitted = [];
  try {
    where = DC.worktreeFor(git(['worktree', 'list', '--porcelain']), branch);
    if (where) {
      const st = spawnSync('git', ['-C', where, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8' });
      if (st.status === 0) uncommitted = AT.porcelainPaths(st.stdout);
    }
  } catch {
    where = null;
  }
  return AT.reportMissingLines({ id, branch, base: BASE, commits, hasReport, status, where, uncommitted, ravenseat: CLI });
}

/**
 * LN-2 (lib/receiveClaims.js fixRoundWarnings): a fix round's own diff against the gates at receive, the task's owned
 * files, the protected paths and the line limit. The diff is the delta review's (lib/deltaReview.js deltaScope,
 * `picked`): with no clean delta (a base merge git cannot take apart, a rewritten history, ...) review_sha..branch would
 * hold base changes or the whole track, so only the gate part runs and one NOTE says why. When the delta starts before the
 * last package, or is not made, since a reviewer had not reported, the round's own diff is `picked.sinceLast`. WARN lines,
 * never a stop; a read that fails gives none (receiveChecks.fixRoundLimits false: none either).
 */
function fixRoundLines({ o0, picked, gateCheck }) {
  const RC = require('./lib/receiveClaims.js');
  if (!RC.setupOf(CONFIG).fixRoundLimits || !RC.isFixRound(o0)) return [];
  try {
    const delta = picked?.sinceLast ?? picked?.delta ?? null;
    const DR = require('./lib/deltaReview.js');
    const MG = require('./lib/mergeGuard.js');
    const lines = delta ? DR.deltaLines(delta, gitLarge) : 0;
    // A diff git could not read is no delta, never an empty one (it would say the round changed no finding file).
    const names = delta ? DR.deltaNames(delta, ['-M'], gitLarge) : null;
    return RC.fixRoundWarnings({
      task: o0,
      gates: gateCheck?.status ?? null,
      changes: names == null ? [] : MG.readDiff(names),
      lines,
      noDelta: names != null ? null : delta ? 'git could not read it' : (picked?.why ?? 'no delta'),
      message: delta ? (gitLarge(['log', '--format=%B', ...DR.deltaRevs(delta)]) ?? '') : '',
      protectedPaths: Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined,
      migrations: CONFIG.migrations ?? null,
      config: CONFIG,
    });
  } catch {
    return [];
  }
}

/**
 * COVERAGE-LEDGER-1 (lib/receiveClaims.js coverageLines): the acceptance criteria and bonus lines against the answers in
 * the judgement.json beside the track's report. WARN and NOTE lines, never a stop. No report gives none here: the
 * REPORT MISSING line already says it.
 */
export function coverageOf({ o0, result, reportPath, changed }, { fsImpl = fs, reportsFor = reviewReportsFor, config = CONFIG } = {}) {
  if (!reportPath) return [];
  const file = path.join(path.dirname(reportPath), 'judgement.json');
  let judgement = null;
  try {
    judgement = fsImpl.readFileSync(file, 'utf8');
  } catch {
    judgement = null; // error-ignored: a hand-written report has none, and coverageLines says so in one NOTE
  }
  const RC = require('./lib/receiveClaims.js');
  const old = judgement != null && RC.setupOf(config).claims ? olderThanReview({ o0, file, fsImpl, reportsFor }) : null;
  return [...(old ? [old] : []), ...RC.coverageLines({ task: o0, judgement, changed, result, config })];
}

/**
 * OUTSIDE-FIX-1: the NOTE when judgement.json was written before the task's newest review report (it may be left from the
 * round that review read), else null. Held against the reviewers' reports, never track-result.md: draft-result writes
 * that one after judgement.json on every delivery. A time that cannot be read gives null, so receive goes on without it.
 */
function olderThanReview({ o0, file, fsImpl, reportsFor }) {
  try {
    const written = fsImpl.statSync(file).mtimeMs;
    const newest = reportsFor(o0)
      .map((r) => ({ type: r.type, ms: Date.parse(r.time ?? '') })) // node-safety-ok: NaN is left out on the next line
      .filter((r) => Number.isFinite(r.ms))
      .reduce((a, b) => (a && a.ms >= b.ms ? a : b), null);
    if (!newest || !(written < newest.ms)) return null;
    const iso = (t) => new Date(t).toISOString();
    return (
      `NOTE coverage (${o0.id}): judgement.json (${iso(written)}) is older than the newest review report (${newest.type}, ${iso(newest.ms)}), ` +
      'so its answers may be from an earlier round: check them against the diff before you rely on them.'
    );
  } catch {
    return null; // error-ignored: no readable time, so nothing to compare; the answers are checked as before
  }
}

/**
 * RA-1 (lib/receiveClaims.js): the RESULT line's gates=OK and probe red then green, and the tests the round added, held
 * against the track's gate rows in the time log. Read here, before receive runs any gate itself. WARN lines, never a
 * stop; a read that fails gives none (receiveChecks.claims false: none either).
 */
function claimLines({ id, o0, branch, result, pin }) {
  const RC = require('./lib/receiveClaims.js');
  if (!RC.setupOf(CONFIG).claims) return [];
  try {
    // The round: from the newest fix round's start, else the task's start.
    const fix = (o0.resumed ?? []).filter((r) => r?.reason === 'fix' && r.time).at(-1);
    const from = fix?.time ?? o0.started ?? o0.picked_at ?? null;
    const tip = pin.tip;
    // The track's commits, newest first, with their committer time and files (a NUL byte starts each commit). Two dots:
    // for git log, BASE...branch is the symmetric difference and would bring in base commits made after the fork.
    const commits = String(gitLarge(['log', '--format=%x00%H %cI', '--name-only', '--no-renames', `${pin.base ?? `refs/heads/${BASE}`}..${tip}`]) ?? '')
      .split('\0')
      .map((c) => c.trim().split(/\r?\n/))
      .filter((c) => c[0])
      .map(([head, ...files]) => {
        const [sha, time] = head.split(' ');
        return { sha, time, files: files.map((f) => f.trim()).filter(Boolean) };
      });
    return RC.claimWarnings({
      id, branch, tip, result, commits, from, to: new Date().toISOString(),
      rows: readTimeLog({ from }), testPaths: CONFIG.testWeakening?.testPaths ?? [], config: CONFIG,
    });
  } catch {
    return [];
  }
}

/**
 * The review package of `ravenseat receive`, after the gate and done command step: the checks' lines, the package files
 * and the reviewer prompts. Returns what the record and the closing lines read.
 */
/**
 * GRANT-TIER-1: adds the protected files the `text-edit` rule grants from the branch diff (lib/grantDecision.js
 * ruleGrants: a small text edit to CLAUDE.md, CLAUDE.queue.md or a docs/ Markdown file the mission names) to the
 * task's owned_files, without the owner. Logged as every automatic grant (the remark by auto-grant, a
 * "files-auto-granted" time row) and as a changelog entry, so `ravenseat undo` takes it back. Decided again under the
 * lock. A file an earlier receive granted by the rule that the branch now changes beyond it (a fix round added lines
 * or a rule word) is taken back (ruleGrantsBroken), so the OWNER question below asks for it. Updates o0 too, so the
 * ownership lines after it read the task as the queue now has it. Returns the lines.
 */
function grantByRule(o0, changedNames, { diff, protectedPaths, pin = null }) {
  const GD = require('./lib/grantDecision.js');
  // Review M1/L1: no task owns a hotspot, so the rule never grants one (as taskEdit.mjs addFilesPlan); review L1: a
  // mission moved to a file is read as its text.
  const ctx = (tasks) => ({ diff, tasks, protectedPaths, config: CONFIG, ...grantContext() });
  const pending = (o, tasks) => ({ grants: GD.ruleGrants(o, changedNames, ctx(tasks)), broken: GD.ruleGrantsBroken(o, changedNames, ctx(tasks)) });
  // Review L2: the protected files the mission named at add, next to GRANTED BY RULE (one line).
  const named = GD.namedProtectedLine(o0);
  const first = pending(o0, read().tasks ?? []);
  if (!first.grants.length && !first.broken.length) return named ? [named] : [];
  let applied = { grants: [], broken: [] };
  try {
    editLogged('grant-by-rule', (queue) => {
      const now = ruleGrantEdit(queue, o0, { pending, stop: (o) => stopOnMovedPin(o0.id, pin, { task: o }) });
      if (now) applied = now;
    });
  } catch (e) {
    return [`WARNING: ${o0.id}: the text-edit grant was not written (${String(e?.message ?? e)}); receive again.`];
  }
  const lines = [];
  if (applied.grants.length) {
    logTime(o0.id, require('./lib/autoAgreed.js').FILES_GRANTED_EVENT, `rule text-edit at receive: ${applied.grants.map((g) => `${g.path} (${g.lines} lines)`).join(', ')}`);
    lines.push(GD.ruleGrantLine(o0.id, applied.grants, { cli: CLI }));
  }
  if (applied.broken.length)
    lines.push(
      `TAKEN BACK: ${o0.id} ${applied.broken.map((b) => `${b.path} (${b.reason})`).join(', ')}: granted by rule at an earlier receive, ` +
        'but the branch now changes it beyond the text-edit rule, so the owner decides it (the OWNER line below).',
    );
  if (named) lines.push(named);
  return lines;
}

/**
 * The write of grantByRule, under receive's lock (`queue` is the locked copy). AUD-B6-5 (verify-B 3.5): `stop(o)` is the
 * pin check (stopOnMovedPin with the locked task) and runs before the first field is set, as on receive's other writes,
 * so a branch, attempt or report that moved since the pin stops the edit with nothing written. Then the grants are
 * decided again from the locked queue (`pending(o, tasks)`), applied to the task and mirrored on o0.
 * @returns {{ grants: object[], broken: object[] }|null} what was applied, or null when nothing was
 */
export function ruleGrantEdit(queue, o0, { pending, stop }) {
  const o = (queue.tasks ?? []).find((x) => x.id === o0.id);
  if (!o) return null;
  stop(o);
  const now = pending(o, queue.tasks);
  if (!now.grants.length && !now.broken.length) return null;
  const GD = require('./lib/grantDecision.js');
  const OFA = require('./lib/ownedFilesAdd.js');
  const at = new Date().toISOString();
  const gone = new Set(now.broken.map((b) => b.path.toLowerCase()));
  o.owned_files = [...(o.owned_files ?? []).filter((e) => !gone.has(OFA.norm(e).toLowerCase())), ...now.grants.map((g) => g.path)];
  o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : [])];
  if (now.grants.length) o.remarks.push(`${at} ${OFA.grantedRemark(now.grants, { when: 'at receive', by: GD.GRANT_BY })}`);
  if (now.broken.length) o.remarks.push(`${at} rule grant taken back at receive: ${now.broken.map((b) => `${b.path} [${b.reason}]`).join('; ')}`);
  o0.owned_files = [...o.owned_files];
  o0.remarks = [...o.remarks];
  return now;
}

/**
 * GRANT-TIER-1: the receive context of the grant decision beside the diff: the hotspot test (no task owns a hotspot,
 * the same test as cli/taskEdit.mjs `edit --add-files`) and the mission text reader (lib/missionPath.js readMissionText,
 * the rule hook-context.mjs classFor reads it by; a refused path is never read).
 */
function grantContext() {
  const H = require('./lib/hotspots.js');
  const hotspots = H.hotspotsOf(CONFIG);
  const MP = require('./lib/missionPath.js');
  return {
    isHotspot: (p) => H.isHotspot(p, hotspots),
    readMission: (m) => MP.readMissionText(m, { roots: [ROOT, MAIN_TREE], dataFolder: FOLDER }),
  };
}

/**
 * GRANT-AUTO-3 (owner 22.12): files the task got as a review-grant (lib/grantDecision.js) were never the owner's yes, so
 * reviewer-security checks them: it is added to `reviewerList`, or the entry that is there gets the reason. `readGrants`
 * gives the grants; when it fails the reviewer is started all the same and told to read the whole diff.
 * @param {{ type: string, reasons?: string[] }[]} reviewerList changed in place
 * @param {() => { path: string, reason: string }[]} readGrants
 * @returns {string|null} the brief for the package and the reviewer's prompt, or null when there is no review-grant
 */
export function reviewGrantReviewer(reviewerList, readGrants) {
  let grants = null;
  try {
    grants = readGrants();
  } catch {
    grants = null; // error-ignored: fails closed, unknown grants start the reviewer on the whole diff
  }
  const brief = require('./lib/grantDecision.js').reviewGrantBrief(grants);
  if (!brief) return null;
  const reason = grants ? `files granted without the owner (review-grant): ${grants.map((g) => g.path).join(', ')}` : 'the files granted without the owner could not be read (review-grant)';
  const there = reviewerList.find((x) => x.type === 'reviewer-security');
  if (there) {
    there.reasons = [...(there.reasons ?? []), reason];
    delete there.blocks; // a step of a task type that does not block: nobody else checks these files, so it does here
  } else reviewerList.push({ type: 'reviewer-security', fixed: false, raised: true, reasons: [reason] });
  return brief;
}

/**
 * FR-185: the folder of the track's worktree for the reviewer prompts (lib/doneCheck.js trackWorktree), or null: none has
 * the branch, it is gone from disk, git gave no answer, or it is the main folder (which no reviewer should work in).
 * `list`, `exists` and `main` are for tests.
 */
export function reviewerWorktree(branch, tip, { list = () => git(['worktree', 'list', '--porcelain']), exists = fs.existsSync, main = GIT_ROOT } = {}) {
  try {
    const where = DC.trackWorktree(list(), branch, tip)?.path ?? null;
    return where && path.relative(main, where) !== '' && exists(where) ? where : null;
  } catch {
    return null; // error-ignored: the prompt then has the line without a path
  }
}

/**
 * The line for a delivery that raises a ratchet baseline (lib/ratchetMerge.js raises, the check merge stops with), or
 * null. Advice only: a git read that fails gives no line here, and the merge still stops on it (fails closed there).
 * The counts come from the track's file, so control characters are taken out and the line stays one line.
 * `git` (tests): (...args) => { status, stdout, error? }.
 */
export function baselineRaiseLine(id, { tip, base, changedNames, cwd = GIT_ROOT, git: run = null }) {
  const RM = require('./lib/ratchetMerge.js');
  if (!(changedNames ?? []).some((p) => RM.isRatchetBaseline(p))) return null;
  try {
    const ask = run ?? RM.defaultGit(cwd);
    let unread = false;
    const raised = RM.raises({
      id,
      tip,
      base,
      git: (...args) => {
        const r = ask(...args);
        if (!r || r.error || r.status !== 0) unread = true;
        return r;
      },
    });
    if (unread || !raised.length) return null;
    const what = raised.map((r) => `${r.path} (${r.raises.slice(0, 3).join('; ')}${r.raises.length > 3 ? `; ${r.raises.length - 3} more` : ''})`).join(', ');
    const text = what.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, 600);
    return `RATCHET BASELINE: ${id} raises ${text}. The merge stops on it and will need the owner's yes; not intended: a fix round that lowers or keeps the count.`;
  } catch {
    return null; // error-ignored: the merge makes the same check and stops there
  }
}

/**
 * The test size of the delivery (lib/testRoom.js), or null: the setting is off, the delivery is a report, or the diff could
 * not be read (said in one line, never a stop). Over the room with the setting on stop: no reviewer is listed, the task
 * gets the same record as a red done command, and a fix round starts (this never returns then). A PARTIAL delivery is
 * counted as any other: it can be merged, and merge never counts. What the report asked goes into the fix round's file, since
 * the stop comes before the question card.
 */
function testRoomOf({ id, o0, gi, scratch, scope, folder, trackFound, result, asked, recordAttempt, gateCheck, doneCheck, pin, reportOnly }) {
  const TR = require('./lib/testRoom.js');
  const setup = CONFIG.testWeakening;
  const mode = reportOnly ? 'off' : TR.modeOf(setup);
  if (mode === 'off') return null;
  const room = TR.fromDiff(gitLarge(['diff', ...TR.DIFF_ARGS, scope]), { fixRounds: TR.roundsOf(o0), testPaths: setup?.testPaths });
  if (!room) console.log(TR.NOT_CHECKED);
  if (!room?.over) return room;
  const tail = TR.message(room, { stop: mode === 'stop' });
  if (mode !== 'stop') {
    for (const l of tail) console.log(l);
    return room;
  }
  const file = path.join(scratch, `test-room-${id}.md`);
  const question = asked
    ? `\nThe report also asked the owner this. Register what is not registered yet with \`${CLI} question\`:\n\n~~~~\n${String(asked.text ?? asked.note).trim().replace(/~{4,}/g, '~~~')}\n~~~~\n`
    : '';
  fs.writeFileSync(file, `# ${id}: more new test lines than the task has room for\n\n${tail.join('\n')}\n${question}`);
  edit((queue) => {
    const o = queue.tasks.find((x) => x.id === id);
    stopOnMovedPin(id, pin, { task: o }); // again under the lock
    const now = new Date().toISOString();
    if (o.status !== 'review') {
      const s = L.setStatus(o, 'review', now);
      if (s.error) die(s.error);
    }
    if (result) o.result = result;
    recordCommits(o, gi);
    o.review_package = folder;
    require('./lib/logic/pick.js').markReceived(o);
    if (gateCheck.record) o.gate_check = gateCheck.record;
    if (doneCheck) o.done_check = doneCheck.record;
    if (result?.status === 'PARTIAL') o.delivered_partial = true; // as receiveRecord keeps it, which this stop never reaches
    // An open gate-red of another check stays as it is, unless this delivery's green gates end it (as in receiveRecord).
    const own = TR.isSizeBlock(o, L.openBlockOf(o));
    if (!own && result?.status !== 'PARTIAL' && gateClosesRed(gateCheck) && L.openBlockOf(o)?.code === 'gate-red') L.closeBlock(o);
    const block =
      own || L.openBlockOf(o)?.code !== 'gate-red'
        ? L.openBlock(o, 'gate-red', { note: `${TR.BLOCK_NOTE} (${room.use} lines, room for ${room.room})` }).block.from
        : null;
    o.test_room = TR.record(room, { at: now, tip: pin?.tip, task: o, stopped: true, block });
    // The report has been read: the fix round's report is the next new delivery.
    if (trackFound.report) {
      o.report_received = trackFound.report.mtimeMs;
      o.report_seen = Math.max(Number(o.report_seen ?? 0), trackFound.report.mtimeMs);
    }
    o.t_receive ??= now;
    recordAttempt(o, { doneRed: true });
    return o;
  });
  if (!o0.picked_by) pulseCursor(`receive ${id} test size red`);
  return doneCommandRed(id, { run: { tail }, file }, { scratch, what: 'test size' });
}

export function receivePackage({
  id, o0, gi, scratch, branch, scope, folder, stat, diff, copy, skipped, trackFound, trackReply, files, reportText, result, suspicious,
  asked = null, assumptions, gateCheck, doneCheck, recordAttempt, claims = [], pin, freshPackage = null, reportOnly = false,
}) {
  const OM = require('./lib/ownerMark.js');
  // RECEIVE-SNAPSHOT-1: still the pinned delivery before the first write of this step (helpers, signals, grants); every
  // read below is by the pinned commits, so a commit after this point cannot mix into the package (the record checks again).
  stopOnMovedPin(id, pin);
  // AUD-B6-5: the package folder is replaced only now, after the pin check (receiveIntake freshPackage, which reads the
  // reports in the old one first: DELTA-UNSEEN-1, for deltaScope below).
  const reports = freshPackage?.() ?? null;
  const tipRev = pin?.tip ?? branch;
  // Before anything is listed for the reviewers: a delivery over the room goes back to the track.
  const testRoom = testRoomOf({ id, o0, gi, scratch, scope, folder, trackFound, result, asked, recordAttempt, gateCheck, doneCheck, pin, reportOnly });
  // Nothing automatic looked at this delivery (lib/controls.js). A warning, never a stop; a PARTIAL track runs nothing anyway.
  if (result?.status !== 'PARTIAL' && !CONTROLS.commandsOf(CONFIG.gates?.quick).length && !doneCheck)
    console.log(CONTROLS.noChecksLine(id, { quiet: GUIDANCE.isQuiet(read()), cli: CLI }));
  // Green, but no tests ran (lib/zeroTests.js, GS-1): one NOTE line for the quick gate and the done command together.
  // A caveat, never a stop; the package gets a section and the board a small badge.
  const ZT = require('./lib/zeroTests.js');
  const zeroTests = ZT.ofTask({ gate_check: gateCheck.record, done_check: doneCheck?.record });
  const zeroLine = ZT.receiveLine(id, zeroTests);
  if (zeroLine) console.log(zeroLine);
  // The secret scan of the track's own commits (H5): a hit is recorded in the edit below (block secret-found), and the
  // merge stops on it. Said here, where the receive output is read.
  const secretScan = receiveSecretScan(branch, pin);
  for (const l of secretScanLines(id, secretScan)) console.log(l);
  logSecretTestFakes(id, secretScan);
  // QA evidence: the EVIDENCE line (track-result.md first, otherwise the answer) and the warning when a task that needs it
  // (config().qa.evidenceLabels) has none. A warning, not a stop.
  const evidenceRead = L.parseEvidence(reportText) ?? L.parseEvidence(trackReply);
  const evidenceWarn = L.evidenceWarning({
    o: o0,
    evidence: evidenceRead?.evidence ?? null,
    evidenceError: evidenceRead?.error ?? null,
  });
  // The mission (prompt-<id>.md) goes into the package too: reviewer-gap compares the delivery with it, and the helper
  // condition minMissionItems counts its numbered points.
  const missionFile = path.join(scratch, `prompt-${id}.md`);
  let missionText = null;
  if (fs.existsSync(missionFile)) {
    // PERF (11.12): the shared track protocol (about 4,000 tokens) is for the track, not the reviewers, and its numbered
    // points are not the mission's: the review copy keeps the title, the read-first list and the task's own block.
    missionText = require('./lib/sharedProtocol.js').stripSharedProtocol(fs.readFileSync(missionFile, 'utf8'), id);
    fs.writeFileSync(path.join(folder, 'mission.md'), missionText);
    files.mission = true;
  }
  // THE reviewers for the task (lib/queueHelpers.js): the fixed ones for the class and the helpers that are on and hit
  // (class, label, changed paths, plan, mission points). A custom helper only when its agent file is the one the owner
  // approved (sha256, lib/helperFiles.js); one that changed since is turned off here and left out.
  const HF = require('./lib/helperFiles.js');
  const checked = HF.verifiedSetup(CONFIG, read(), MAIN_TREE);
  const stale = HELP.switchesToTurnOff(checked.setup);
  if (stale.length) {
    edit((queue) => {
      for (const s of stale) queue.helpers[s.name] = { ...queue.helpers[s.name], enabled: false };
    });
    for (const s of stale)
      console.log(`Helper agent ${s.name}: turned off and left out (${HELP.REVIEW_TEXT[s.review]}; ravenseat helpers scan ${s.name}).`);
  }
  // The light review's reasons (LR-1, lib/controls.js lightReviewReasons): on until THIS delivery's quick gate ran real
  // tests green, never off on config alone. The push guard and doctor keep CONTROLS.missing().
  // The no-op check reads package.json at the delivered tip, where the gate ran (lr1 fix round 1 #2: a track could make
  // its own test script an echo). Missing: no scripts. Git could not read it: unknown, so the review stays on.
  let packageJson = null;
  let packageJsonUnreadable = false;
  try {
    packageJson = gitShowAt(gateCheck.record?.tip ?? tipRev, 'package.json');
  } catch (e) {
    if (e?.name !== 'GitReadError') throw e;
    packageJsonUnreadable = true;
  }
  // lr2 #1: the same file at the fork point, so a delivery that changed what the quick gate runs (package.json scripts,
  // a file a gate command names) keeps the review on. No fork point or a git error: unknown, so it counts as changed.
  const forkPoint = (pin?.mergeBase ?? git(['merge-base', BASE, tipRev]) ?? '').trim();
  let packageJsonBase = null;
  let packageJsonBaseUnreadable = !forkPoint;
  if (forkPoint) {
    try {
      packageJsonBase = gitShowAt(forkPoint, 'package.json');
    } catch (e) {
      if (e?.name !== 'GitReadError') throw e;
      packageJsonBaseUnreadable = true;
    }
  }
  const lightReasons = CONTROLS.lightReviewReasons({
    config: CONFIG, root: MAIN_TREE, gateRecord: gateCheck.record ?? null, packageJson, packageJsonUnreadable,
    packageJsonBase, packageJsonBaseUnreadable, changedPaths: [...copy, ...skipped.map((h) => h.path)],
  });
  const blockedAsked = [];
  // TYPE-REVIEW-1: what the task's type chose for this round, the round the prompts' binding gets below.
  const typed = {};
  const typeNotes = [];
  const reviewRound = require('./lib/reviewItems.js').roundOf(o0.resumed, new Date().toISOString());
  const standardList = HELP.reviewersForTask(o0, {
    config: CONFIG,
    blockedAsked,
    round: reviewRound,
    typed,
    notes: typeNotes,
    tested: !lightReasons.length, // review.classK off: only a delivery that really ran tests goes without a reviewer
    queue: read(),
    changedPaths: [...copy, ...skipped.map((h) => h.path)],
    missionText,
    hashes: checked.hashes,
    missingControls: lightReasons,
    // The review signals (lib/reviewSignals.js) read what the whole track diff adds.
    diff,
  });
  for (const t of typeNotes) console.log(`Task type ${o0.type ?? typed.type}: ${t}.`);
  // PLUGIN-DECIDE-2: what the picked plugin adds and removes. Before the two below, so a reviewer that a grant without the
  // owner or a test regression needs is there whatever the plugin says.
  const PD = require('./lib/pluginDecide.js');
  const { list: reviewerList, choice: pluginChoice, lines: choiceLines } = PD.chooseReviewers(o0, standardList, {
    config: CONFIG, root: CONFIG.root, folder: FOLDER, queue: read(), files: [...copy, ...skipped.map((h) => h.path)], hashes: checked.hashes,
  });
  for (const l of choiceLines) console.log(l);
  // Who answers the acceptance criteria follows the list after the plugin: the main reviewer when it runs, else the gap one.
  if (pluginChoice) HELP.keepCriteriaAnswered(reviewerList, standardList, o0, { config: CONFIG, queue: read(), hashes: checked.hashes });
  // GRANT-AUTO-3: before the reviewers are listed, so the package, the prompts and the delta choice below know it.
  const ownedProtected = require('./lib/mergeGuard.js').withPaths(CONFIG.protectedPaths);
  const autoGrantOf = () =>
    require('./lib/autoAgreed.js').on(CONFIG) ? require('./lib/autoAgreed.js').grantFor({ ...o0, branch }, { config: CONFIG, protectedPaths: ownedProtected, diff, ...grantContext() }) : null;
  const changedText = gitLarge(['diff', '--name-only', '--no-renames', scope]);
  const changedNames = String(changedText ?? '').split(/\r?\n/).filter(Boolean);
  const grantBrief = reviewGrantReviewer(reviewerList, () => {
    if (changedText == null) throw new Error('git could not list the changed files');
    return require('./lib/grantDecision.js').reviewGrants(o0, changedNames, { tasks: read().tasks ?? [], protectedPaths: ownedProtected, autoGrant: autoGrantOf() });
  });
  const reviewers = reviewerList.map(require('./lib/reviewItems.js').reviewerName);
  // LR-1 #3: the light review is on and its class matches, but nothing is missing: one line says why it was skipped (the
  // added case prints lightReviewLine with its reasons in receiveRecord.mjs).
  // MERGE-RECEIVE-RUNNING-1 (FR-165): not printed here. The regression check below can still add a reviewer, and this
  // line mid-run read as the final review decision; cmdReceive prints it when the record is written.
  const light = checked.setup['reviewer-light'];
  let lightSkipped =
    !lightReasons.length && light?.enabled && light.whenControlsMissing?.includes(String(o0.class)) && !reviewerList.some((x) => x.type === 'reviewer-light')
      ? CONTROLS.lightReviewSkippedLine(id, gateCheck.record?.tests_seen, gateCheck.record)
      : null;
  // The hit rate per signal is measured from this record (the latest receive of the task): `ravenseat helpers`.
  const signalNames = require('./lib/reviewSignals.js')
    .signalHits({ config: CONFIG, changedPaths: [...copy, ...skipped.map((h) => h.path)], diff })
    .map((h) => h.name);
  // MACH-MERGE-1: work built on another machine asks the owner about its merge here, once (lib/machineHold.js); a report
  // has nothing to merge. The line is there until the owner says yes.
  let machineWait = null;
  edit((queue) => {
    const t = (queue.tasks ?? []).find((x) => x.id === id);
    if (!t) return;
    t.review_signals = { at: new Date().toISOString(), hits: signalNames };
    const MACHINE = require('./lib/machineHold.js');
    if (!reportOnly && MACHINE.openIn(queue, t)) machineWait = MACHINE.mergeStop(t, queue, { cli: CLI });
  });
  if (machineWait) console.log(`MERGE WAITS: ${machineWait}.`);
  // ---- The package's diff and files (lib/deltaReview.js): after a fix round, only the commits since the last review,
  // with the findings the fix round got and the whole diff as a context file. Otherwise the whole diff, as before.
  const DR = require('./lib/deltaReview.js');
  const RI = require('./lib/reviewItems.js');
  // RECEIVE-SNAPSHOT-1: the review binding is the pinned tip, the one the diff above was read at (LOG-2).
  // AUD-B6-5 (verify-B 3.5): the regression check may add reviewer-tests to the lists, so it runs before deltaScope
  // decides the package from them (a reviewer the last review did not have gets the whole diff).
  const regression = ['PARTIAL'].includes(result?.status) ? null : regressionCheck(o0, { branch, pin, report: reportText ?? trackReply, reviewerList, reviewers });
  // A type cannot make the reviewer this check asks for one that does not block.
  if (regression && require('./lib/testRegression.js').needsReviewer(regression.record)) delete reviewerList.find((x) => x.type === 'reviewer-tests')?.blocks;
  // The list is complete now: with review.classK off and nobody on it, this line stands in for the light review's.
  // PL-FINDING-483: a reviewer that was asked for and is blocked is named instead, whoever else runs.
  const blockedLine = HELP.blockedReviewerLine(blockedAsked, checked.setup);
  if (blockedLine) lightSkipped = [lightSkipped, blockedLine].filter(Boolean).join('\n');
  else if (!typed.type && o0.class === 'K' && CONFIG.review?.classK === false && !lightReasons.length && !reviewers.length && !pluginChoice?.removed.length)
    lightSkipped = HELP.noReviewerLine(gateCheck.record?.tests_seen);
  // PLUGIN-DECIDE-2: the list is complete now, so what the plugin changed in the end is known.
  const putBack = PD.putBackLine(pluginChoice, reviewers);
  if (putBack) console.log(putBack);
  const reviewChoice = PD.settleChoice(pluginChoice, reviewers);
  const reviewTip = pin?.tip ?? git(['rev-parse', '--verify', `refs/heads/${branch}`]);
  const reviewBase = (pin ? pin.mergeBase : git(['merge-base', `refs/heads/${BASE}`, `refs/heads/${branch}`])) || null;
  let picked = DR.deltaScope({
    o: o0,
    tip: reviewTip,
    mergeBase: reviewBase,
    isAncestor: (x, y) => git(['merge-base', '--is-ancestor', x, y]) != null,
    reviewers,
    full: a.includes('--full-review'),
    // REVIEW-SHA-1: commits after a done review (merge said "review stale") get a delta of only the new commits.
    reviewed: (o) => reports != null && RI.reviewComplete(o, reports),
    // DELTA-UNSEEN-1: a package not every reviewer reported on: the delta starts at the last one they did, or is not made.
    reports,
    forkOf: (sha) => (reviewBase ? git(['merge-base', reviewBase, sha])?.trim() || null : null),
    // BASE-SYNC-DELTA-1: the base merged in since the review: the delta leaves its changes out, or is not made.
    baseSync: (x) => DR.readBaseSync({ ...x, git: gitLarge }),
  });
  // A delta git could not read (null) is never an empty one: the reviewers get the whole diff, which was read above.
  const deltaRead = picked.delta ? DR.readDelta(picked.delta, gitLarge) : null;
  if (picked.delta && !deltaRead) picked = { delta: null, why: `git could not read the changes since the last review (git ${DR.deltaArgs(picked.delta).join(' ')})` };
  const delta = picked.delta;
  if (delta?.unanswered)
    console.log(`NOTE ${id}: not every reviewer reported on the last package (${DR.short(delta.unanswered)}), so this one starts at ${DR.short(delta.from)}, the last commit they all reported on.`);
  const shown = delta ? L.packageFiles(deltaRead.names, deltaRead.counts) : { copy, skipped };
  const packageStat = delta ? deltaRead.stat : stat;
  const packageDiff = require('./lib/worktreeSetup.js').stripCopiedFromDiff(delta ? deltaRead.diff : diff); // ECO-3: copied local files never in the package
  fs.writeFileSync(path.join(folder, 'diff.patch'), packageDiff);
  // REVIEW-INDEX: the same diff split per file (diffs/) with diff-index.md (file, lines changed, risk hint), so a
  // reviewer reads the index first and opens only the files it needs. diff.patch stays whole beside it.
  try {
    const RS = require('./lib/reviewSignals.js');
    require('./lib/reviewIndex.js').writeReviewIndex({
      folder,
      diff: packageDiff,
      riskOf: (e) => RS.signalHits({ config: CONFIG, changedPaths: [e.file], diff: e.text }).map((h) => h.name),
    });
  } catch (err) {
    console.log(`WARN ${id}: diff index not written (${String(err?.message ?? err).slice(0, 200)}); reviewers read diff.patch.`);
  }
  // WEEKEND-REVIEW-1: the track's FIXES claims, for the reviewers here and as a mark on the items (receiveRecord).
  const commitFixes = result?.status === 'PARTIAL' ? { claims: [], skipped: [] } : commitFixesOf(o0, reviewBase, reviewTip);
  if (delta) {
    fs.writeFileSync(path.join(folder, 'diff-full.patch'), require('./lib/worktreeSetup.js').stripCopiedFromDiff(diff));
    // TOKEN-19: the last review's findings (deltaScope never gives a gate brief here); none gives a one-line file, and
    // findings null so the reviewer prompt does not ask to check it. The gate brief of a gate-red round: previous-gate.md.
    if (delta.open) {
      // REVIEW-DELTA-1: no fix round came between, so no findings file: the findings still open on the task.
      fs.writeFileSync(path.join(folder, 'previous-findings.md'), `${DR.openFindingsText(RI.openItems(o0))}\n`);
      files.previousFindings = true;
    }
    if (!delta.stale) {
      // PREV-FINDINGS-1: a recorded findings file that is gone is "unavailable" (with the open review items), never
      // the clean "no findings" line; no recorded file keeps that line.
      const prev = DR.previousFindingsText({
        recorded: !!delta.findings,
        readable: !!delta.findings && fs.existsSync(delta.findings), content: !!delta.findings && fs.existsSync(delta.findings) ? fs.readFileSync(delta.findings, 'utf8') : null,
        items: RI.openItems(o0),
      });
      if (prev.state === 'copied') {
        fs.copyFileSync(delta.findings, path.join(folder, 'previous-findings.md'));
        if (prev.append) fs.appendFileSync(path.join(folder, 'previous-findings.md'), prev.append);
        files.previousFindings = true;
      } else {
        fs.writeFileSync(path.join(folder, 'previous-findings.md'), `${prev.text}\n`);
        if (prev.state === 'unavailable') {
          console.log(`WARN ${id}: the last review's findings file ${delta.findings} could not be read; previous-findings.md lists the open review items instead.`);
          files.previousFindingsUnavailable = true;
          delta.findingsUnavailable = true;
        }
        delta.findings = null;
      }
      const claimLines = RI.claimLines(o0, commitFixes.claims);
      if (claimLines.length) {
        fs.appendFileSync(path.join(folder, 'previous-findings.md'), `${claimLines.join('\n')}\n`);
        if (!files.previousFindingsUnavailable) files.previousFindings = true;
      }
      if (delta.gate && fs.existsSync(delta.gate)) {
        fs.copyFileSync(delta.gate, path.join(folder, 'previous-gate.md'));
        files.previousGate = true;
      }
    }
  }
  const copied = [];
  // Reads at a commit that git failed (lib/gitShow.js): a bad object or a time-out is never read as a missing file. One
  // WARN line below names them, so the owner knows a check ran without that file.
  const readErrors = [];
  const noteReadError = (e) => {
    if (e?.name !== 'GitReadError') throw e;
    if (readErrors.length < 20) readErrors.push(e);
  };
  for (const filePath of require('./lib/worktreeSetup.js').withoutCopiedFiles(shown.copy)) {
    let content = null;
    try {
      content = gitShowAt(tipRev, filePath, { buffer: true });
    } catch (e) {
      noteReadError(e);
      shown.skipped.push({ path: filePath, reason: `git could not read it from the branch (${e.reason}), not a missing file` });
      continue;
    }
    if (content == null) {
      shown.skipped.push({ path: filePath, reason: 'not in the branch tip' });
      continue;
    }
    const templateFile = path.join(folder, 'files', ...filePath.split('/'));
    fs.mkdirSync(path.dirname(templateFile), { recursive: true });
    fs.writeFileSync(templateFile, content);
    copied.push(filePath);
  }
  const customReviewers = new Set(reviewerList.filter((x) => x.custom).map((x) => x.type));
  const dbObjects = L.dbObjectsFromDiff(diff, { folder: MIGR.folder });
  // Test weakening (lib/testWeakening.js): deleted test files and added skip/focus markers. A warning, never a stop.
  const TW = require('./lib/testWeakening.js');
  // The file text at both ends, for a test file emptied of assertions (red team RT-08).
  const weakBase = (pin?.mergeBase ?? git(['merge-base', BASE, tipRev]) ?? '').trim();
  const weak =
    CONFIG.testWeakening?.enabled === false
      ? null
      : TW.assess(diff, CONFIG.testWeakening, {
          // A git failure throws: testWeakening skips that file (no text, no warning), and the WARN line names it.
          read: (side, p) => {
            if (side === 'base' && !weakBase) return null;
            try {
              return gitShowAt(side === 'base' ? weakBase : tipRev, p);
            } catch (e) {
              noteReadError(e);
              throw e;
            }
          },
        });
  const weakLine = weak && TW.summaryLine(weak);
  if (weakLine) console.log(weakLine);
  // Decision signals (lib/decisionSignals.js, phase 1 of plans/autonomi-nivaa-utredning.md): a new package, a migration or
  // schema file, deleted files, unstated choices, each marked "not asked" without a matching owner question. Read from
  // the diff already here (no tokens), one SIGNALS line, stored on the task for "Decided for you". Never a stop.
  // A PARTIAL delivery is unfinished, so it gets none. decisionSignals.enabled false: nothing.
  const DSIG = require('./lib/decisionSignals.js');
  const signalRecord =
    CONFIG.decisionSignals?.enabled === false || result?.status === 'PARTIAL'
      ? null
      : DSIG.record(
          DSIG.detect({
            diff,
            migrations: MIGR,
            testPaths: CONFIG.testWeakening?.testPaths ?? [],
            // A git failure reads as "cannot be told" (null: the item says "<file> changed"), and the WARN line names it.
            read: (side, p) => {
              if (side === 'base' && !weakBase) return null;
              try {
                return gitShowAt(side === 'base' ? weakBase : tipRev, p);
              } catch (e) {
                noteReadError(e);
                return null;
              }
            },
            setup: CONFIG.decisionSignals ?? {},
            report: {
              assumptions,
              questionText: L.ownerQuestionSection(reportText) ?? L.ownerQuestionSection(trackReply),
              ownerQuestions: result?.ownerQuestions ?? null,
            },
          }),
          { tip: pin?.tip ?? git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]), at: new Date().toISOString() },
        );
  const signalLine = DSIG.receiveLine(id, signalRecord);
  if (signalLine) console.log(signalLine);
  if (readErrors.length)
    console.log(
      `WARN git could not read ${readErrors.length} file(s) at a commit, so the checks above ran without them (an error, ` +
        `not a missing file): ${readErrors.map((e) => `${e.path} (${e.reason})`).join('; ')}. Check with \`git show <commit>:<path>\` ` +
        'and receive again.',
    );
  // One time log row per delivery (a second receive of the same tip adds none), read before the edit below replaces it.
  const signalNew = signalRecord && DSIG.isNewDelivery(o0.decision_signals ?? null, signalRecord);
  // Door and blast radius (lib/mergeDanger.js, MS-1): the track's two lines, from the report, else the reply. One DOOR
  // line, a section in the package for the reviewer, merge_danger on the task for Decisions and the PR body. Written by
  // the agent, so NEVER a guard: missing or malformed is "not stated", nothing is blocked or approved by it. A PARTIAL
  // delivery is unfinished, so it gets none. lib/doorShow.js on() is always true since SETTINGS-CUT-B (mergeDanger.show
  // is retired); the doorOn branches below are kept for a later clean-up.
  const MDG = require('./lib/mergeDanger.js');
  const doorOn = require('./lib/doorShow.js').on(CONFIG);
  const dangerValues = result?.status === 'PARTIAL' || !doorOn ? null : MDG.fromTrack({ report: reportText, reply: trackReply });
  if (dangerValues) console.log(MDG.receiveLine(id, dangerValues));
  // Red on base (lib/redOnBase.js): do the new tests fail without the change? Off unless gates.redOnBase is set; a
  // PARTIAL track is unfinished, so not for it. A warning, never a stop.
  const RB = require('./lib/redOnBase.js');
  const redBase = result?.status === 'PARTIAL' ? null : redOnBaseCheck(o0, { branch, pin });
  // A fix needs a red test first (lib/fixTests.js): is this task a fix (its fields, or a GATE line in the report)? The
  // kind goes on the red on base record, so merge's strict mode knows a GATE-line fix without reading the report again.
  const FT = require('./lib/fixTests.js');
  const KBG = require('./lib/knownBugGate.js');
  const fixKind = FT.fixKind(o0, { gateLine: !!(KBG.parseGate(reportText) ?? KBG.parseGate(trackReply)) });
  if (redBase && fixKind) redBase.fix = fixKind;
  // One line, not two: for a fix without a proven red test, the fix line says what the red on base line would, and more.
  // The fix line is always on.
  const fixLine =
    result?.status === 'PARTIAL' ? null : FT.receiveLine(id, { fix: fixKind, task: o0, record: redBase, strict: FT.strictOn(CONFIG), cli: CLI });
  const redBaseLine = fixLine ?? RB.summaryLine(id, redBase);
  if (redBaseLine) console.log(redBaseLine);
  // Files another active task owns (lib/mergeGuard.js foreignOwners): the merge will stop on them, so say it now, while a
  // fix round is still cheap. A note, never a stop here.
  const foreign = require('./lib/mergeGuard.js').foreignOwners(changedNames, o0, read().tasks ?? []);
  // Shared config (hotspots, lib/hotspots.js) the task has not agreed: the merge stops on it too.
  const HS = require('./lib/hotspots.js');
  const hotChanged = HS.unagreed(changedNames, o0, HS.hotspotsOf(CONFIG));
  // A changed file that is large and changes often (lib/hotFiles.js, HOT-GROW-1): one warning line, never a stop.
  for (const l of require('./lib/hotFiles.js').receiveLines(id, changedNames, { ref: pin?.tip ?? null, run: (args) => git(args) })) console.log(l);
  // E2E-GROWTH-GUARD-1: a finding, never a stop; output only from a clean run (status 0).
  // AUDIT-1812C-CORE-1 (M2): only with a test file in the delivery, and from the main tree (e2eGrowthRun).
  const growthRun = e2eGrowthRun(changedNames, { root: MAIN_TREE });
  if (growthRun) {
    const growth = spawnSync(process.execPath, [growthRun.script, '--base', scope.split('...')[0], '--head', tipRev], { cwd: growthRun.cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (growth.status === 0) for (const l of String(growth.stdout ?? '').split(/\r?\n/).filter((x) => x.startsWith('E2E-GROWTH: '))) console.log(l);
  }
  const raised = baselineRaiseLine(id, { tip: tipRev, base: require('./lib/pullRequest.js').isOn(CONFIG) ? TRACK_BASE : `refs/heads/${BASE}`, changedNames });
  if (raised) console.log(raised);
  if (hotChanged.length)
    console.log(
      `HOTSPOT: ${id} changes shared config it has not agreed (hotspot_patch): ${hotChanged.slice(0, 10).join(', ')}. ` +
        "The merge stops on it. A fix round that leaves it alone and puts a wiring spec in the report, or add it to the task's hotspot_patch (--by owner).",
    );
  if (foreign.length)
    console.log(
      `OWNERSHIP: ${id} changes ${foreign.length} file(s) that another active task owns: ` +
        `${foreign.slice(0, 10).map((f) => `${f.path} (${f.owner}${f.via === 'shared_patch' ? ', via shared_patch' : ''})`).join(', ')}${foreign.length > 10 ? ', …' : ''}. ` +
        (CONFIG.ownership?.foreignStop === 'warn'
          ? 'The merge goes on with a warning (ownership.foreignStop is "warn").'
          : `The merge stops on them. A fix round that leaves them alone, or merge the owner task first (${CLI} merge --allow-guard overrides, logged).`),
    );
  // OF-1: the files added during the track, and one ready owner command for protected paths the task does not own.
  // AUTO-MERGE-1: merge.autoAgreed takes the track's own tests and mission files out of the owner question.
  // GRANT-TIER-1: a small text edit to an instruction or doc file the mission names (rule text-edit, from the diff) is
  // granted here, logged as an automatic grant; only what the rule leaves becomes the OWNER question below.
  for (const l of grantByRule(o0, changedNames, { diff, protectedPaths: ownedProtected, pin })) console.log(l);
  for (const l of require('./lib/ownedFilesAdd.js').receiveLines(o0, changedNames, {
    tasks: read().tasks ?? [],
    protectedPaths: ownedProtected,
    cli: CLI,
    autoGrant: autoGrantOf(),
  }))
    console.log(l);
  // The reuse and scope facts (lib/scopeNotes.js, bolk B1 of the scope drift plan): a name the base already defines, a
  // new folder, a second library for the same job, drift in numbers. NOTE lines and a package section, never a stop.
  // M4 of the friction review: each kind of fact is ONE summary line here (the details are in 00-package.md); --all
  // prints the line of each fact. A CATALOG line (an accepted choice broken) asks for something, so it comes first.
  const allNotes = a.includes('--all');
  const scopeFacts = scopeNotesFor(o0, { branch, tip: pin?.tip ?? null, base: weakBase, diff, changedNames, all: allNotes });
  // The check rules of the design choices (lib/catalogChecks.js, bolk B6): a CATALOG line for an accepted choice an added
  // line breaks, a NOTE for a proposed one, and the rules in the package after the scope facts. Never a stop here.
  const CC = require('./lib/catalogChecks.js');
  const catalogCheck = catalogRulesFor(id, diff);
  const catalogLines = CC.receiveLines(catalogCheck.result, { id, cli: CLI, all: allNotes });
  const enforced = catalogLines.filter((l) => !l.startsWith('NOTE '));
  for (const l of [...enforced, ...scopeFacts.lines, ...catalogCheck.lines, ...catalogLines.filter((l) => l.startsWith('NOTE '))]) console.log(l);
  // "Not building" (roadmap 0f, notBuilding.match): the proposals this track added (added_by the track, a fix round
  // too) that read like an entry the owner chose not to build get one INFO line each. Advice only, never a stop.
  const fromTrack = (read().tasks ?? []).filter(
    (x) => x.status === 'proposed' && String(x.added_by ?? '').replace(/-(?:r|round)\d+$/i, '') === id,
  );
  for (const l of notBuildingLines(fromTrack.map((x) => ({ id: x.id, text: [x.title, x.description].filter(Boolean).join(' ') })))) console.log(l);
  const fixLimits = result?.status === 'PARTIAL' ? [] : fixRoundLines({ o0, picked, gateCheck });
  for (const l of fixLimits) console.log(l);
  const ruleSection = CC.packageSection(catalogCheck.result);
  const callerPack = require('./lib/reviewSignals.js').externalCallersOf({ diff: packageDiff, git, tip: reviewTip });
  if (callerPack.markdown) {
    fs.writeFileSync(path.join(folder, 'callers.md'), callerPack.markdown);
    files.callers = true;
  }
  fs.writeFileSync(
    path.join(folder, '00-package.md'),
    L.reviewPackageIndex({
      o: o0,
      branch,
      stat: packageStat,
      dbObjects,
      copied,
      skipped: shown.skipped,
      result,
      files,
      base: BASE,
      migrFolder: MIGR.folder,
      reviewers: reviewerList,
      testWeakening: weak ? TW.packageSection(weak) : null,
      redOnBase: redBase ? RB.packageSection(redBase) : null,
      // The flaky gate commands (lib/trackFlaky.js packageSection); [] when none was flaky.
      flaky: require('./lib/trackFlaky.js').packageSection(gateCheck.record),
      // Green, but no tests ran (lib/zeroTests.js packageSection); [] when every green command ran tests.
      zeroTests: ZT.packageSection(zeroTests),
      suspicious: OM.packageSection(suspicious),
      // RA-1 claims against the time log (lib/receiveClaims.js packageSection); [] when there is nothing to say.
      claims: require('./lib/receiveClaims.js').packageSection([...claims, ...fixLimits]),
      // No rule hit: the section is exactly as before (the package stays byte for byte without a catalog).
      scopeNotes: ruleSection ? [...(scopeFacts.section ?? []), ...ruleSection] : scopeFacts.section,
      // The part of the project catalog that meets the task's files (lib/catalogExcerpt.js, bolk B4), read from the main
      // tree as the mission had it: the reviewer checks the delivery against it (reviewer.md, reviewer-gap.md). With
      // catalog.index on (bolk B5) the code index is refreshed here and the names the delivery defines go along, for the
      // near names (V1b); off, the diff is not read again.
      catalog:
        require('./lib/catalogExcerpt.js').forTask(o0, {
          which: 'review',
          root: MAIN_TREE,
          newNames: require('./lib/catalog.js').setupOf(CONFIG).index ? reviewNewNames(diff) : null,
        })?.lines ?? null,
      assumptions,
      mergeDanger: dangerValues ? MDG.packageSection(dangerValues) : null,
      delta,
      deltaSection: delta ? DR.packageSection(delta, { previousFindings: !!files.previousFindings, previousGate: !!files.previousGate, findingsUnavailable: !!files.previousFindingsUnavailable }) : null,
      preReview: require('./lib/reviewSignals.js').preReviewPackage({ diff, git, base: reviewBase, tip: reviewTip }),
      externalCallers: callerPack.summaryLines,
      missionOverrides: L.missionOverrides(o0, read()),
    }),
  );
  if (testRoom) fs.appendFileSync(path.join(folder, '00-package.md'), `${require('./lib/testRoom.js').packageSection(testRoom).join('\n')}\n`);
  if (grantBrief) fs.appendFileSync(path.join(folder, '00-package.md'), `\n## Files granted without the owner\n\n${grantBrief}\n`);
  if (regression?.section?.length) fs.appendFileSync(path.join(folder, '00-package.md'), `${regression.section.join('\n')}\n`);
  fs.appendFileSync(path.join(folder, '00-package.md'), require('./lib/briefs.js').packageText(o0, { root: MAIN_TREE, queue: read() }));
  // The wiring spec (lib/wiringItems.js): the WIRE lines in track-result.md, the answer when the report has none. Untrusted
  // data: parsed into file + one line of text, never run. Not for a PARTIAL delivery, which is not merged.
  const wiringRead = (() => {
    const fromReport = WI.parseWiring(reportText);
    return fromReport.lines ? { ...fromReport, source: 'report' } : { ...WI.parseWiring(trackReply), source: 'reply' };
  })();
  summaryTap?.setWire(wiringRead.lines ?? 0); // RECEIVE-SUMMARY-1: the WIRE count in the summary's frame
  // review.catchableBy (GF-3, off by default): one more line in each reviewer prompt asking for catchable_by.
  const catchable = require('./lib/findingLine.js').catchableOn(CONFIG);
  // REVIEW-SHA-1: the commit and review round this package covers, as one line in each prompt (RI.bindingLine). The
  // merge gate counts a report only when its prompt carried the task's review_sha and round. The round is the one the
  // record gets (lib/deltaReview.js reviewRecord keeps review_at only while no fix round came since). A step with a name
  // has it in its line: its agent has only the role, which another reviewer of this round can have too.
  const bindingFor = ({ type, name }) => (reviewTip ? RI.bindingLine({ sha: reviewTip, round: reviewRound, ...(name ? { step: name, role: type } : {}) }) : null);
  // RESUME-NAMES-1: the same commit and round again: who has reported, so only the rest is started. Read after the package
  // folder was made anew (a report file it held no longer counts). A reading that fails says nothing: every reviewer starts.
  if (result?.status !== 'PARTIAL') {
    const printed = alreadyPrintedLine(o0, { tip: reviewTip, mergeBase: reviewBase, reviewers });
    if (printed) console.log(printed);
    try {
      const reported = require('./lib/cutOff.js').alreadyReportedLine(o0, { tip: reviewTip, mergeBase: reviewBase, reviewers, reports: () => reviewReportsFor(o0) });
      if (reported) console.log(reported);
    } catch (err) {
      console.log(`WARN ${id}: which reviewers have reported could not be read (${String(err?.message ?? err).slice(0, 200)}).`);
    }
  }
  noteGivenReview(o0, reviewTip); // REVIEW-GATE-GRANT-1: a late HIGH of this review still stops after the next one
  const worktree = reviewers.length ? reviewerWorktree(branch, reviewTip) : null;
  const roles = reviewerList.map((x) => x.type);
  const prompts = reviewerList.map((x) => {
    const { type, name } = x;
    const file = path.join(folder, `reviewer-${RI.reviewerName(x)}.md`);
    const binding = bindingFor(x);
    const text = L.reviewerPrompt({ o: o0, queue: read(), type, folder, base: BASE, delta, door: doorOn, catchable, missionText, diff: delta ? packageDiff : null, custom: customReviewers.has(type), worktree, reviewers: roles });
    fs.writeFileSync(file, `${text}${grantBrief && type === 'reviewer-security' ? `\n${grantBrief}` : ''}${binding ? `\n${binding}` : ''}\n`);
    // The binding goes in the dispatch message too (receiveRecord): a reviewer started with a pointer message reads the
    // file through a tool, and only its first message is kept for the binding (fix round 1, H1).
    return { type, ...(name ? { name } : {}), file, binding };
  });
  // ADV-TRIGGERS-2: the adversarial review of a class U report or a class D+ task, when adversarialReview.starts has it. The
  // start comes after receiveRecord, which runs before this promise goes on: a receive that stops there starts none.
  const AR = require('./lib/advReview.js');
  const ask = AR.deliveryAsk({ config: CONFIG, task: o0, result, report: pin?.report?.path ?? null, from: pin?.mergeBase ?? null, to: tipRev });
  void AR.startAll(ask ? [ask] : [], { load: () => import('../advReview.mjs'), say: (l) => console.log(l) }); // never rejects
  printFreeSlotsLast(); // PARALLEL-FREE-1: after the summary, and only when the record is written (exit 0)
  return {
    secretScan, evidenceRead, evidenceWarn, reviewerList, reviewers, reviewTip, reviewBase, picked, delta, copied,
    customReviewers, dbObjects, weak, signalRecord, signalNew, dangerValues, redBase, fixKind, catalogCheck, wiringRead,
    prompts, commitFixes, lightSkipped, reviewChoice, typed, reviewRound, testRoom,
  };
}
