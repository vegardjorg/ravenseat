// =============================================================
// cli/orchestrator.mjs: the orchestrator's session commands: compact, orchestrator (the pulse), handover and follow.
//
// compact (the compaction mode), orchestrator (is one active, the pulse with the delivery warning and the auto-accept),
// handover (the two-part handover note, lib/queueHandover.js) and follow (the "Follow up" entries and their reports,
// lib/queueFollow.js). followLines is also printed by show.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch), cli/view.mjs (followLines).
// Tested in: lib/__tests__/queueOrchestrator.test.ts, queueFollow.test.ts, queueHandover.test.ts, contextGuard.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import {
  a, autoAcceptIn, autoAcceptRules, CONFIG, CLI, CURSOR, cut, die, edit, F, FOLDER, FOLLOW_FILE, FOLLOW_REPORTS, HO, KK,
  KV, L, missionRef, ST, parallelWarning, positional, pulseCursor, read, readCursor, require, val, values, WIDTH, withLock, write,
} from './context.mjs';
import { cloudPulseLines } from './cloudParts.mjs';
import { deliveryWarning, findSilent, findSpinning, findWithoutAgent, loadSlotsLine, measureLoad } from './tracks.mjs';
import { findingsLineNow } from './finding.mjs';
import { inboxLineNow } from './planInbox.mjs';
import { baseHealthLine, heldPushLine } from './baseHealth.mjs';
import { conflictLinesNow, ownershipLinesNow } from './conflicts.mjs';
import { inspectionPulseLines } from './inspection.mjs';
import { logLoad, roundHintLines } from './events.mjs';
import { pulseUpdateLines } from './update.mjs';
import { stuckPiggyback } from './pulseCheck.mjs';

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
 * running. The first pulse after the reset: which tracks to look at, once, and the record goes.
 */
function usageLimitLines() {
  const rec = UL.read(FOLDER);
  if (!rec) return [];
  const running = UL.runningAtLimit(read().tasks, rec);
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

// ---- queue.mjs handover: the ongoing note in two parts ---------------------------------------------------------
/**
 * `handover archive [--dry]`, `handover now` and `handover write --from <file> [--append]`. The orchestrator writes the
 * note with `handover write` (rest6), through a store transaction on the note, so a write never lands past a commit of
 * the note that stopped part way; the archive writes the note and its month files in one store transaction
 * (lib/store/index.js), so a crash midway leaves the lines in exactly one place once the journal is finished. The rules
 * live in lib/queueHandover.js.
 */
export function handoverCommand() {
  const sub = a[1];
  const note = path.join(FOLDER, 'handover-ongoing.md');
  if (HO.handoverJsonCommand(a.slice(1), { folder: FOLDER, cli: CLI, withLock, die, config: CONFIG })) return;
  if (sub === 'write') return handoverWrite();
  if (sub !== 'archive' && sub !== 'now') die(`Use: ${CLI} handover <archive [--dry]|now|write --from <file> [--append]>`);
  let text = '';
  try {
    text = fs.readFileSync(note, 'utf8');
  } catch {
    die(`Could not find ${note}`);
  }
  if (sub === 'now') {
    const part = HO.nowPart(text);
    if (part === null) die('The note has no "## Now" section.');
    console.log(part);
    return;
  }
  const dry = a.includes('--dry');
  const now = new Date();
  let r = HO.archive(text, now);
  if (!dry) {
    // One store transaction (step 7): the note and the month files change together or not at all, under the store lock,
    // and a commit of them that stopped part way is finished first (the note is then read again inside it). Before, a
    // crash after the appends left the lines in both files, and the next run appended them a second time.
    // A journal it cannot finish now (store.journalRecover report) stops it with the way on, never a write past it.
    try {
      ST.openStore({ folder: FOLDER, journalRecover: CONFIG.store?.journalRecover }).transaction(['handover', 'handover-archive'], (tx) => {
        text = tx.text('handover') ?? text;
        r = HO.archive(text, now);
        if (r.moved <= 0) return;
        for (const m of Object.keys(r.archive)) tx.append('handover-archive', `${m}.md`, HO.archiveAddition(r.archive[m], now));
        tx.put('handover', r.keep);
      });
    } catch (e) {
      if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
      throw e;
    }
  }
  const months = Object.keys(r.archive).sort();
  const before = text.replace(/\r\n/g, '\n').split('\n').length;
  const after = r.keep.split('\n').length;
  console.log(
    `${dry ? '(dry run, nothing written) ' : ''}handover archive: ${r.moved} entries ` +
      `(${r.movedLines} lines) ${dry ? 'would be moved' : 'moved'}` +
      (months.length ? ` to handover-archive/${months.map((m) => `${m}.md`).join(', ')}` : '') +
      `; the note ${before} -> ${after} lines; "Now" ${r.nowLines ?? '-'} lines (limit ${HO.NOW_MAX_LINES}).`,
  );
  for (const w of r.warnings) console.log(`WARNING: ${w}`);
}
/**
 * `handover write --from <file> [--append]`: the note replaced by the file's text, or the text added at the end on a
 * line of its own. One store transaction on the 'handover' family, so a commit of the note that stopped part way is
 * finished first, or (store.journalRecover report) the write refuses with the doctor --fix line. An empty file without
 * --append is refused: it would empty the note.
 */
function handoverWrite() {
  const from = val('--from');
  const append = a.includes('--append');
  // TOKEN-7: the usage error names the right form in one line (lib/cliHelp.js handoverWriteHint).
  if (!from || from.startsWith('--')) die(require('./lib/cliHelp.js').handoverWriteHint(a.slice(2), CLI));
  let add;
  try {
    add = fs.readFileSync(path.resolve(from), 'utf8');
  } catch (e) {
    die(`Could not read ${from} (${e?.code ?? e?.message ?? e}). Nothing was written.`);
  }
  if (!add.trim()) die(`${from} is empty${append ? '' : ': it would empty the note'}. Nothing was written.`);
  const withEnd = (t) => (t.endsWith('\n') ? t : `${t}\n`);
  let lines = 0;
  try {
    ST.openStore({ folder: FOLDER, journalRecover: CONFIG.store?.journalRecover }).transaction(['handover'], (tx) => {
      const cur = tx.text('handover') ?? '';
      const sep = cur && !cur.endsWith('\n') ? '\n' : '';
      const next = append ? `${cur}${sep}${withEnd(add)}` : withEnd(add);
      lines = next.replace(/\r\n/g, '\n').split('\n').length - 1;
      tx.put('handover', next);
    });
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    throw e;
  }
  console.log(`handover write: the note ${append ? 'appended to' : 'replaced'} from ${from}; it has ${lines} lines now.`);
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
/** The follow-up lines for show and orchestrator pulse. An error (e.g. a broken follow.json) never stops the command. */
export function followLines({ pulse = false } = {}) {
  if (!KK.featureOn('follow', CONFIG)) return []; // the module is off (features.follow)
  try {
    return F.shortLines(readFollow(), F.dayDate(new Date()), { pulse });
  } catch (e) {
    return [`WARNING: could not read ${FOLLOW_FILE} (${e?.message ?? e}); see ${CLI} follow.`];
  }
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
      input = JSON.parse(fs.readFileSync(file, 'utf8'));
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

/** `ravenseat orchestrator` (the usage is at the top of queue.mjs). */
export function cmdOrchestrator() {
  // ---- Orchestrator cursor ----
  const [under] = positional(1, ['--session', '--event']);
  if (under === 'pulse') {
    const m = pulseCursor(val('--event') ?? 'pulse');
    if (!m) die(`Could not write ${CURSOR}.`);
    console.log(
      `Orchestrator marker: "${m.session}", updated ${m.updated} (expires after 2 h without a new pulse).`,
    );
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
    // Tracks fill marked running whose agent was never started (fill run where nobody read the output).
    for (const l of L.withoutAgentLines(findWithoutAgent(read()))) console.log(l);
    // Tracks with an agent worktree but no sign of life for limits.silentMin minutes.
    const silentList = findSilent(read());
    for (const l of L.silentLines(silentList)) console.log(l);
    // Busy without real work (lib/trackSpin.js): shown, never stopped.
    for (const l of require('./lib/trackSpin.js').spinLines(findSpinning(read(), { silent: silentList }), { cli: CLI })) console.log(l);
    // Follow up: the pulse repeats due entries every time, until the report is written (ravenseat follow report).
    for (const l of followLines({ pulse: true })) console.log(l);
    // Findings the tracks reported outside their scope (ravenseat finding) that nobody has triaged yet.
    const fl = findingsLineNow();
    if (fl) console.log(fl);
    // Plans the owner captured (ravenseat plan capture, the board's "+ New plan") that nobody has sorted yet.
    const il = inboxLineNow();
    if (il) console.log(il);
    // The usage limit: new starts are paused until the reset, and after it the tracks that were running need a look.
    for (const l of usageLimitLines()) console.log(l);
    // Cloud tracks that have finished or stopped: one read of the remote, at most every 5 minutes, and never a stop for the pulse.
    for (const l of cloudPulseLines()) console.log(l);
    // The inspection queue (cli/inspection.mjs): failures that repeat become one proposal; a scan at most once an hour.
    for (const l of inspectionPulseLines()) console.log(l);
    // JAM-9c: the stuck sweep's throttled run (cli/pulseCheck.mjs stuckPiggyback, lib/stuckPiggyback.js): the cheap
    // detectors and safe fixes at most once per stuck.everyMin, and the PULSE STOPPED line when the full sweep's heartbeat
    // is stale. It does not write the heartbeat itself: the heartbeat means "a full sweep ran" (ravenseat pulse-check).
    stuckPiggyback();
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
    // IN-9 #61: the open owner questions in one line the orchestrator repeats in the chat (never a blocking dialog).
    const waiting = require('./lib/ownerWait.js').waitingOnYouLine(read(), { reminder: CONFIG.ownerQuestions?.reminder, quiet: { folder: FOLDER } });
    if (waiting) console.log(waiting);
  } else if (under === 'stop') {
    fs.rmSync(CURSOR, { force: true });
    console.log('The orchestrator cursor is removed: no orchestrator is active.');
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
    die('orchestrator [pulse [--session "<name>"] | stop]');
  }
}
