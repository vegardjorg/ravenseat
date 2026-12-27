// =============================================================
// cli/orchestrator.mjs: the orchestrator's session commands: compact, orchestrator (the pulse), handover and follow.
//
// compact (the compaction mode), orchestrator (is one active, the pulse with the delivery warning and the auto-accept),
// handover (handover.json, lib/queueHandover.js) and follow (the "Follow up" entries and their reports,
// lib/queueFollow.js). countLines is also printed by show, followLines by show --full.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch), cli/view.mjs (countLines, followLines).
// Tested in: lib/__tests__/queueOrchestrator.test.ts, queueFollow.test.ts, queueHandover.test.ts, contextGuard.test.ts, hostTakeoverLines.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import {
  a, autoAcceptIn, autoAcceptRules, CONFIG, CLI, CURSOR, cut, die, edit, F, FOLDER, FOLLOW_FILE, FOLLOW_REPORTS, GIT_ROOT, HO, KK,
  KV, L, missionRef, parallelWarning, positional, pulseCursor, read, readCursor, require, saysNow, SF, val, values, WIDTH, withLock, write,
} from './context.mjs';
import { cloudPulseLines } from './cloudParts.mjs';
import { deliveryWarning, findSilent, findSpinning, findWithoutAgent, loadSlotsLine, measureLoad } from './tracks.mjs';
import { findingsCountNow, lowsReviewLineNow } from './finding.mjs';
import { inboxCountNow } from './planInbox.mjs';
import { baseHealthLine, heldPushLine } from './baseHealth.mjs';
import { conflictLinesNow, ownershipLinesNow } from './conflicts.mjs';
import { inspectionPulseLines } from './inspection.mjs';
import { logLoad, roundHintLines } from './events.mjs';
import { pulseUpdateLines } from './update.mjs';
import { pulseSweep } from './pulse/act.mjs';
import { issuesPulseLines } from './issues.mjs';

const UL = require('./lib/usageLimit.js');

/**
 * The pulse's lines about the ceilings (LG-1, lib/limitHint.js): measures the load once, writes one load row (command
 * "pulse"), and returns the LOAD line (with the memory commands) when the memory limit cuts slots, then
 * roundHintLines (every slot taken, the over-time hint). Never throws: the pulse goes on without them.
 */
function pulseLimitLines() {
  try {
    const queue = read();
    const load = measureLoad();
    logLoad({ command: 'pulse', queue, load });
    const line = loadSlotsLine(queue, load);
    return [...(line ? [line] : []), ...roundHintLines({ queue, printed: line })];
  } catch {
    return []; // error-ignored: a hint only
  }
}

/**
 * The pulse's lines about the usage limit (lib/usageLimit.js). During the pause: the stop and the tracks that were
 * running. The first pulse after the reset, or after a newer reading below 100 % (UL.dropLifted): which tracks to look
 * at, once, and the record goes.
 */
function usageLimitLines() {
  const rec = UL.read(FOLDER);
  if (!rec) return [];
  const running = UL.runningAtLimit(read().tasks, rec);
  const lift = CONFIG.usageLimit?.pause === false ? null : UL.dropLifted(FOLDER);
  if (lift) {
    const look = running.length ? ` Tracks that were running when it hit: ${running.join(', ')} (a stopped one: ${CLI} resume <id> --reason context).` : '';
    return [`${UL.liftText(lift)}${look}`, ...usageLimitLines()]; // the accounts still paused, if any
  }
  const stop = L.usageLimitGuard();
  if (stop) return [stop.message, ...(running.length ? [`Running when it hit: ${running.join(', ')}.`] : [])];
  // An account's limit under usageLimit.scope account (UL-2) pauses no start: say which, keep the record.
  const accounts = UL.pausedAccounts(rec);
  if (accounts.length && UL.scopeOf(CONFIG) === 'account' && CONFIG.usageLimit?.pause !== false)
    return [`Accounts at their usage limit (the launcher gets them as paused_accounts): ${accounts.map((x) => `${x.account} until ${UL.whenText(x)}`).join(', ')}.`];
  if (UL.isActive(rec) || accounts.length) return []; // turned off in the config: keep the record, say nothing
  UL.clear(FOLDER);
  return running.length
    ? [
        `The usage limit has reset. Tracks that were running when it hit: ${running.join(', ')}. An agent that stopped gets a new ` +
          `one with ${CLI} resume <id> --reason context (not counted as a fix round).`,
      ]
    : ['The usage limit has reset.'];
}

// ---- queue.mjs handover: handover.json (lib/queueHandover.js) ------------------------------------------------------
/**
 * `handover rule|note|drop|show|migrate`, all in lib/queueHandover.js handoverJsonCommand. HANDOVER-LOG-RETIRE-1: the
 * free-text note (handover-ongoing.md) is retired, so `handover now|write|archive` print one retired line there and
 * exit 0; no code here reads or writes the old note or handover-archive/.
 */
export function handoverCommand() {
  if (HO.handoverJsonCommand(a.slice(1), { folder: FOLDER, cli: CLI, withLock, die, config: CONFIG })) return;
  die(`Use: ${CLI} handover <rule "<text>"|note "<text>" [--until <date>]|drop <n>|show|migrate>`);
}
// ---- queue.mjs follow: the "Follow up" entries in <dataFolder>/follow.json under the queue's lock ------------------
// (FOLLOW_FILE and FOLLOW_REPORTS are defined at the top with the other paths: the dispatch above runs before this line.)
function readFollow() {
  if (!fs.existsSync(FOLLOW_FILE)) return F.emptyRegister();
  return F.normalize(JSON.parse(fs.readFileSync(FOLLOW_FILE, 'utf8')));
}
function writeFollow(reg) {
  reg.changed = new Date().toISOString();
  require('./lib/store/fileBackend.js').writeText(FOLLOW_FILE, JSON.stringify(reg, null, 2) + '\n', { mkdir: false });
}
/**
 * Changes the follow-up register under the queue's lock, ALL OR NOTHING: `fn(reg, today)` gives { error, entry }; an error
 * gives exit 1 and no write. Active entries past their end date are stored as to-report in the same write.
 */
function editFollow(fn) {
  return withLock(() => {
    const reg = readFollow();
    const today = F.dayDate(new Date());
    const answer = fn(reg, today);
    if (answer.error?.length) die(`Nothing changed:\n  ${answer.error.join('\n  ')}`);
    F.updateDue(reg, today);
    writeFollow(reg);
    return answer;
  });
}
const followWarning = (e) => `WARNING: could not read ${FOLLOW_FILE} (${e?.message ?? e}); see ${CLI} follow.`;
/** The full follow-up lines for show --full. An error (e.g. a broken follow.json) never stops the command. */
export function followLines() {
  if (!KK.featureOn('follow', CONFIG)) return []; // the module is off (features.follow)
  try {
    return F.shortLines(readFollow(), F.dayDate(new Date()));
  } catch (e) {
    return [followWarning(e)];
  }
}
/**
 * STATUS-CHANGE-1: the count line of show and orchestrator pulse (lib/queueFollow.js countLine), printed when a number
 * changed since the last time and once after a compaction. A broken follow.json gives its warning instead. Findings or
 * captured plans that cannot be read (plans.json) are named after the follow-ups; with no follow-up to say there is no
 * line, and the last state is left alone. `kind`: show has its own record ('counts-show'), so a show in another terminal
 * never uses up the pulse's line.
 */
export function countLines(kind = 'counts') {
  let follow;
  try {
    follow = F.followCounts(KK.featureOn('follow', CONFIG) ? readFollow() : F.emptyRegister(), F.dayDate(new Date()));
  } catch (e) {
    return [followWarning(e)];
  }
  const findings = findingsCountNow();
  const inbox = inboxCountNow();
  const { line, state } = F.countLine({ follow, findings, inbox }, CLI);
  if (!line && (!findings || !inbox)) return [];
  return saysNow(kind, state) && line ? [line] : [];
}
/** The path to the report file, relative to the main tree when it lives there (like the mission field). */
function followReportPath(id) {
  return missionRef(path.join(FOLLOW_REPORTS, `${id}-report.md`));
}
function writeFollowReport(p) {
  fs.mkdirSync(FOLLOW_REPORTS, { recursive: true });
  const file = path.join(FOLLOW_REPORTS, `${p.id}-report.md`);
  require('./lib/store/fileBackend.js').writeText(file, F.reportText(p, { now: new Date().toISOString() }), { mkdir: false });
  return file;
}
/** `follow [add|log|show|report|close|extend]`; the rules live in lib/queueFollow.js. */
export function followCommand() {
  const [sub, id] = positional(1, ['--file', '--text', '--value', '--source', '--decision', '--to']);
  const now = new Date().toISOString();
  const today = F.dayDate(new Date());
  if (!sub) {
    for (const l of F.listLines(readFollow(), today)) console.log(cut(l, WIDTH));
    return;
  }
  if (sub === 'add') {
    const file = val('--file');
    if (!file) die(`Use: ${CLI} follow add --file <json>`);
    let input;
    try {
      input = SF.parseJson(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      die(`Could not read ${file}: ${e?.message ?? e}`);
    }
    const s = editFollow((reg) => F.add(reg, input, { now }));
    console.log(
      `Added ${s.entry.id} (${s.entry.start} -> ${s.entry.end}, ${s.entry.goals.length} goal(s)). ` +
        `Log along the way: ${CLI} follow log ${s.entry.id} --text "..." [--value name=x].`,
    );
    return;
  }
  if (!id) die(`Use: ${CLI} follow ${sub} <id> ...`);
  if (sub === 'show') {
    const p = readFollow().entries.find((x) => x.id === id);
    if (!p) die(`Unknown follow-up entry ${id} (${CLI} follow lists them)`);
    for (const l of F.showLines(p, today)) console.log(l);
  } else if (sub === 'log') {
    const measured = {};
    for (const v of values('--value')) {
      const i = v.indexOf('=');
      if (i <= 0) die(`--value "${v}" must be name=value`);
      measured[v.slice(0, i)] = v.slice(i + 1);
    }
    editFollow((reg) =>
      F.log(reg, id, { text: val('--text'), values: measured, source: val('--source') }, { now }),
    );
    console.log(`Logged in ${id}.`);
  } else if (sub === 'report') {
    // The report file is written under the lock, before the register (status reported); if the write fails, nothing changes.
    const s = editFollow((reg) => {
      const p = reg.entries.find((x) => x.id === id);
      if (!p) return { error: [`Unknown follow-up entry ${id} (${CLI} follow lists them)`] };
      const r = F.markReported(reg, id, followReportPath(id), { now });
      if (!r.error.length) writeFollowReport(p);
      return r;
    });
    console.log(
      `The report is written: ${s.entry.report}. Fill in the sections marked "assessed by the orchestrator", present it ` +
        `to the owner, and close it with ${CLI} follow close ${id} --decision "...".`,
    );
  } else if (sub === 'close') {
    const s = editFollow((reg) => {
      const r = F.close(reg, id, { decision: val('--decision'), cancelled: a.includes('--cancelled') }, { now });
      if (!r.error.length) {
        r.entry.report = followReportPath(id);
        r.entry.reported = r.entry.reported ?? now;
        writeFollowReport(r.entry);
      }
      return r;
    });
    console.log(`${id} is closed (${s.entry.status}); the report with the decision: ${s.entry.report}.`);
    if (s.entry.close_action?.length && s.entry.status !== 'cancelled') {
      console.log('Close action (do it only if the decision calls for it; queue.mjs never does it itself):');
      for (const h of s.entry.close_action) console.log(`  ${h}`);
    }
  } else if (sub === 'extend') {
    const s = editFollow((reg) => F.extend(reg, id, val('--to'), { now }));
    console.log(`${id} is extended to ${s.entry.end}.`);
  } else {
    die(
      `Use: ${CLI} follow [add --file <json> | log <id> | show <id> | report <id> | close <id> | extend <id>]`,
    );
  }
}

/** `ravenseat compact` (the usage is at the top of queue.mjs). */
export function cmdCompact() {
  // ---- Compaction mode for the orchestrator session ----
  // The same lock and validation as `limit autocompact`. The Claude Code side (whether the session compacts by itself) is the
  // owner's setting autoCompactEnabled (plus the 300k window); this command only prints the line and never changes settings files.
  const [, fresh] = a;
  if (fresh) {
    edit((queue) => {
      const r = L.parseLimit('autocompact', fresh);
      if ('error' in r) die(`${r.error}. Use: ravenseat compact [auto|manual]`);
      queue.limits = { ...(queue.limits ?? {}), autocompact: r.val };
      return r;
    });
  }
  const mode = KV.compactMode(read());
  console.log(`Compaction mode: ${KV.modeText(mode)}.`);
  console.log(
    mode === 'auto'
      ? `Claude Code must compact by itself at 300k: Auto-compact is on by default; if you turned it off, run ` +
          `${KV.AUTOCOMPACT_ON} in the orchestrator session (once). The hooks report with a fallback line if it does ` +
          'not happen before the wind-down, and resume the queue after the compaction.'
      : `The hooks give a ready /compact line at about 280k. Claude Code's own compaction must then be off, or it ` +
          `compacts at 300k without asking: run ${KV.AUTOCOMPACT_OFF} (terminal), or set ${KV.AUTOCOMPACT_FILE} ` +
          '(desktop app). /compact keeps working.',
  );
}

/**
 * What `orchestrator programs` prints for a process list: lib/hostProcess.js programLines, or one line when no program is above
 * the command (HOST-CLAIM-1: no output looked like a fault). null: the list cannot be read. `o`: where the walk starts (tests).
 */
export function programsOutput(list, o) {
  const lines = require('./lib/hostProcess.js').programLines(list, o);
  return lines?.length === 0 ? ['No program is found above this command: the one that started it has exited, or a sandbox or container hides it.'] : lines;
}

/**
 * The pulse's SILENT and SPINNING lines. SILENT: tracks with an agent worktree but no sign of life for limits.silentMin
 * minutes, less those the sweep has a line for (`drop`: resumed, or waiting in the gate queue). SPINNING: busy without
 * real work (lib/trackSpin.js), shown and never stopped; every silent track is left out of it, the dropped ones too.
 */
export function silentAndSpinLines(queue, drop, { silent = findSilent, spinning = findSpinning } = {}) {
  const all = silent(queue);
  return [
    ...L.silentLines(all.filter((x) => !drop.has(x.id))),
    ...require('./lib/trackSpin.js').spinLines(spinning(queue, { silent: all }), { cli: CLI }),
  ];
}

/**
 * What the host's adapter says when a session takes over (its takeoverLines; a host without the method says nothing): only when
 * the host or the session is new or the marker had expired, so a pulse every round does not repeat it.
 * @param {object|null} previous the marker before this pulse  @param {{ session: string, host: string }} m the marker now
 */
export function hostTakeoverLines(previous, m, { projectRoot, env, home } = {}) {
  if (previous?.host === m.host && previous.session === m.session && L.orchestratorStatus(previous).active) return [];
  const adapter = require('./lib/clients/index.js').clientFor(m.host);
  if (typeof adapter.takeoverLines !== 'function') return [];
  return adapter.takeoverLines({ hooks: require('./lib/clientPresence.js').hooksSetUp(m.host, { env, home, projectRoot }) });
}

/** `ravenseat orchestrator` (the usage is at the top of queue.mjs). */
export function cmdOrchestrator() {
  // ---- Orchestrator cursor ----
  const [under] = positional(1, ['--session', '--event', '--host']);
  if (under === 'pulse') {
    // HN-1: the pulse records the host client (--host, RAVENSEAT_HOST, the same session's, else the default); a client
    // that cannot host is refused with host()'s message and the cursor is left as it was. HOST-ID-1: so is a claim to be
    // Claude Code from under another client (lib/clients/index.js cursorHost).
    const previous = readCursor();
    let m = null;
    try {
      m = pulseCursor(val('--event') ?? 'pulse', { strict: true });
    } catch (e) {
      die(e.message);
    }
    if (!m) die(`Could not write ${CURSOR}.`);
    console.log(
      `Orchestrator marker: "${m.session}", host ${m.host}, updated ${m.updated} (expires after 2 h without a new pulse).`,
    );
    // HOST-PUSH-1: under another host git refuses a push that is not from the owner's own terminal (lib/agentPushBlock.js).
    const pushWarning = require('./lib/agentPushBlock.js').syncHost(GIT_ROOT, m.host, CURSOR);
    if (pushWarning) console.log(pushWarning);
    for (const l of hostTakeoverLines(previous, m, { projectRoot: require('./lib/projectRoot.js').roots().main })) console.log(l);
    const by = L.windDownGuard(m);
    if (by.stop)
      console.log(
        `${by.message}\n(The usual path is compaction, which lifts the wind-down. If this is still a NEW session ` +
          `(emergency rotation), run pulse with a --session name other than "${m.session}".)`,
      );
    // Adoption: track-result.md files that came since the last pulse (an adopted track does not notify this session).
    deliveryWarning({ update: true });
    for (const l of require('./lib/pluginInstall.js').pulseVersionLines({ projectDir: require('./lib/projectRoot.js').roots().main, stateFile: path.join(FOLDER, 'version-drift.json'), config: CONFIG })) console.log(l);
    for (const l of pulseUpdateLines()) console.log(l);
    // Auto-accept (default off): older proposals that fit the owner's rules now. Only written when something is accepted.
    if (autoAcceptRules(read()).enabled) {
      const acc = withLock(() => {
        const queue = read();
        const r = autoAcceptIn(queue);
        if (r.length) write(queue);
        return r;
      });
      for (const x of acc)
        console.log(`Auto-accepted ${x.id} by the owner's rules (${x.reason}); undo: ${CLI} proposals undo ${x.id}`);
    }
    // PULSE-SELF-1: the full stuck sweep (cli/pulse/act.mjs pulseSweep), the same one pulse-check runs: the safe fixes once
    // each and the heartbeat. Before the track lines below, so they show the queue as it is after the fixes. The
    // orchestrator marker is written above, so a sweep that fails or is slow never costs it.
    const sweep = pulseSweep();
    for (const l of sweep.lines) console.log(l);
    // Tracks fill marked running whose agent was never started (fill run where nobody read the output).
    for (const l of L.withoutAgentLines(findWithoutAgent(read()))) console.log(l);
    for (const l of silentAndSpinLines(read(), sweep.drop)) console.log(l);
    // Follow-ups, new findings and unsorted captured plans in one line, only when a number changed.
    for (const l of countLines()) console.log(l);
    // The deferred Low findings: a review is due (lib/lowsReview.js), at most every 2 days.
    const lows = lowsReviewLineNow();
    if (lows) console.log(lows);
    // The usage limit: new starts are paused until the reset, and after it the tracks that were running need a look.
    for (const l of usageLimitLines()) console.log(l);
    // Cloud tracks that have finished or stopped: one read of the remote, at most every 5 minutes, and never a stop for the pulse.
    for (const l of cloudPulseLines()) console.log(l);
    // The inspection queue (cli/inspection.mjs): failures that repeat become one proposal; a scan at most once an hour.
    for (const l of inspectionPulseLines()) console.log(l);
    // The base branch's health (lib/baseHealth.js): one line every round, so a red base is never missed.
    const baseLine = baseHealthLine();
    if (baseLine) console.log(baseLine);
    // IN-20 FL-4: what is merged and held for the owner's "push", once per new tip, never a question.
    const held = heldPushLine();
    if (held) console.log(held);
    // Predicted merge conflicts between the track tips and the base (lib/conflictPredict.js): cached per sha pair, so
    // a round where no tip moved costs one for-each-ref and no merge-tree.
    for (const l of conflictLinesNow()) console.log(l);
    // A track that changes files another active task owns (lib/mergeGuard.js): the merge would stop on it, so say it early.
    for (const l of ownershipLinesNow()) console.log(l);
    // The pulse runs every loop round, so low parallelism is checked now and then even without fill and receive.
    parallelWarning();
    // LG-1: the ceilings that hold work back this round, with how to change them (lib/limitHint.js): the LOAD line when
    // the memory limit cuts slots, every slot taken while a ready task waits, and the over-time hint. One load row
    // (command "pulse") per round, so the over-time hint counts pulse rounds as well as fill rounds.
    for (const l of pulseLimitLines()) console.log(l);
    for (const l of require('./lib/sessionLogSize.js').pulseLines({ config: CONFIG, folder: FOLDER, session: m.session_id ?? null, mainTree: require('./lib/projectRoot.js').roots().main })) console.log(l);
    // IN-9 #61: the open owner questions in one line the orchestrator repeats in the chat (never a blocking dialog).
    const waiting = require('./lib/ownerWait.js').waitingOnYouLine(read(), { reminder: CONFIG.ownerQuestions?.reminder, quiet: { folder: FOLDER } });
    if (waiting) console.log(waiting);
    // ISSUES-POLL-1: next to it, the new GitHub issues (information, not an owner question); starts the background fetch
    // when issues.poll is on and due. Off: nothing, no gh call.
    for (const l of issuesPulseLines({ kick: true })) console.log(l);
  } else if (under === 'stop') {
    fs.rmSync(CURSOR, { force: true });
    console.log('The orchestrator cursor is removed: no orchestrator is active.');
  } else if (under === 'programs') {
    // HOST-ID-1: what the host check sees above this command, names and process numbers only (lib/hostProcess.js). Read-only.
    const lines = programsOutput(require('./lib/hostProcess.js').readProcesses());
    if (!lines) die('The process list could not be read.');
    for (const l of lines) console.log(l);
  } else if (!under) {
    const s = L.orchestratorStatus(readCursor());
    if (a.includes('--json')) console.log(JSON.stringify(s, null, 2));
    else if (s.active)
      console.log(
        `ACTIVE ORCHESTRATOR: "${s.session}", last updated ${L.ageText(s.age_ms)} ago (${s.event ?? '-'}). ` +
          'Whoever has picked a task delivers: ravenseat deliver <id>.' +
          (L.windDownGuard(readCursor()).stop
            ? ' The session is in WIND_DOWN (no new starts until it is compacted).'
            : ''),
      );
    else
      console.log(
        `NO ACTIVE ORCHESTRATOR (${s.reason}${s.session ? `; last "${s.session}" ${L.ageText(s.age_ms)} ago` : ''}). ` +
          'Whoever has picked a task merges it themselves (the pick skill).',
      );
  } else {
    die('orchestrator [pulse [--session "<name>"] [--host <client>] | stop | programs]');
  }
}
