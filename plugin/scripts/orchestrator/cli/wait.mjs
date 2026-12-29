// =============================================================
// cli/wait.mjs: `ravenseat wait`, a background waiter that exits when the owner acts.
//
//   ravenseat wait [--debounce <s>] [--timeout <h>] [--since <log-nr>] [--check-min <n>]
//        blocks until an owner action (lib/ownerWait.js: resolve, approve, qa ok/fail, add, and the logged edits by
//        owner or theBoard) appears after the start point, waits --debounce seconds (default 30) for more, then prints
//        one line "OWNER ACTED: resolve Q12, Q14; approve T-40" (ids only, never the answer text) and the hint
//        "run: ravenseat resolutions --unlogged Q12 Q14" (the answered questions), exit 0. After --timeout hours (default 8) without an action:
//        "TIMEOUT, nothing changed", exit 0 (FB-1 #69: it was exit 10, and Claude Code woke the session as if the command
//        had failed; a timeout is a normal end, so it is now exit 0 like ALREADY WAITING, and no setting is needed).
//        A chat answer in the session does not wake it: only a logged owner action in the queue does.
//        The start point is where the last waiter ended (wait-handover.json), so an answer given while the session worked
//        wakes this one at once, and never twice; with none saved, the queue as it is when it starts. --since <log-nr> sets
//        the changelog number. An answer the session recorded with --owner-said is known to it and wakes nobody.
//        Every --check-min minutes (default 5, 0 = off) it also runs the checks `ravenseat show` runs: a track no agent took, or
//        a silent one, gives "TRACKS NEED A LOOK: ..." and exit 0. Each finding wakes it once (<dataFolder>/wait-tracks-seen.json),
//        so starting it again does not loop on a track the owner has chosen to leave. An owner answer through ravenseat resume
//        (the board) counts as an action; the waiter then says the round still needs its agent.
//
//   ravenseat wait --pulse [--check-min <n>] [--scratchpad <dir>] ...
//        The event pulse (WAIT-PULSE, owner 10.12: 78 of 165 timed pulse turns only answered OK, about $0.21 each). Every
//        --check-min minutes the periodic check is a pulse instead of the track check, and the waiter exits
//        only when it finds an item the orchestrator must handle, one line each with the next command.
//        WAKE-ONCE-1, one wake-up per delivery: each check first runs `wait --pulse-step` (cli/pulseCheck.mjs cmdWakeStep:
//        the automatic steps pulse-check runs, in the same code), which prints what is new: an ended automatic receive
//        with its reviewer lines, its error or READY TO MERGE, a started re-entry fix round, a STUCK or HUNG line. The
//        runs folder is also polled every 2 s, and a receive that ends is checked at once (RECEIVE_GRACE_MS), so the wake
//        comes within 10 s; an automatic receive that ended while no waiter ran is checked at the start. If the waiter
//        dies, the next pulse-check ends the receive and says the same. Then the waiter's own look:
//          RECEIVE <id>    a track delivered (cli/tracks.mjs findDeliveries, the check pulse-check's RECEIVE uses)
//          RUN <id>        a wait-mode run (receive, gates, merge) finished or lost and its output unread, not said by
//                          pulse-check already (lib/pulseRuns.js finishedRuns, pulse-check's own reading;
//                          pulse-check-said.json read, never written)
//          REVIEWERS <id>  a review package made REVIEWERS_GRACE_MIN ago with chosen reviewers and none started
//                          (lib/timeCost.js firstReviewStart on the time log, the check merge uses for t_review)
//          QUESTION <id>   an owner question opened after the waiter started (lib/statisticsSections.js openQuestions)
//          STUCK <id>      a running wait-mode run with no output for stuck.runQuietMin (lib/stuckSweep.js detect, stuckRun;
//                          none while the switch stuck.stuckRun is off), only when the steps above failed
//          NO AGENT / SILENT <id>  the track check above (findWithoutAgent, findSilent)
//          USAGE LIMIT OVER  the usage limit pause was on while this wait ran and has ended (pauseEnd, looked at every 2 s)
//        then `run: ravenseat pulse-check` (left out when only the steps found something) and exit 0 (EXIT_PULSE: not 13, pulse-check's ACTION, nor 11; a wake is a
//        normal end, FB-1 #69). Wait-only states never wake it: no item (SILENT), a run still going (a gate run, or a
//        receive waiting on the lock), a silent track that waits in the gate queue or holds a slot there
//        (stuckSweep.waitingForGate), an open question that was open when it started.
//        Neither half moves the orchestrator cursor or marks a run said; each automatic step has its own once-memory
//        (auto-transitions.json), so the pulse-check the woken session runs next does none twice. Each item wakes once (<dataFolder>/wait-pulse-seen.json { at, keys }, rewritten every pulse), so a restarted waiter does not
//        loop on an item the orchestrator chose to leave; an item that went away and comes back wakes it again.
//        The pure check is lib/pulseWake.js; the runs and the gate queue are read by lib/pulseRuns.js (shared with pulse-check).
//
// A builder that Ravenseat runs for another orchestrator host (HOST-WORK-1, lib/clientRunner.js) leaves a finish file next
// to its report. Both modes look for it every 2 s and exit 0 with "BUILDER DONE <id>: ..." or "BUILDER NOT DONE <id>: <why>"
// and the next command, once per run (kept in the mode's own seen file). While such a builder runs, and when its end has
// been said, its report gives no RECEIVE item: one wake-up per delivery.
// The reviewers and triage helpers Ravenseat starts for such a host (lib/reviewerStart.js) are said the same way: "REVIEWER
// DONE <id> <type>: ...", "TRIAGE NOT DONE <id>: <why>". A triage helper is found only with fill's --scratchpad (HOST-REV-2).
// One that pulse-check has named (cli/pulseCheck.mjs endedHelpers) is not said again (noteEnded, CDX-STATUS-1).
// A run the queue has no launch of (started by hand) leaves the same finish file: with --pulse it is polled for every 2 s and
// gives a check at once, so its delivery wakes within seconds instead of at the next check (CDX-WAKE-1, pollHandRuns).
//
// Why: the orchestrator only runs when an agent finishes or the owner types in the session, so an answer given on the
// board sits unseen while everything waits on the owner. The host wakes the session when this command exits (Claude
// Code starts a new turn when a run_in_background command exits); it only works while the host session is open (also
// via Remote Control), and costs no tokens while it waits. How a host runs it and is woken is that host adapter's
// wakeLines (HN-5; the host is lib/hostSession.js hostClient: RAVENSEAT_HOST, else the takeover's, else Claude Code).
// The start prints them under the "Waiting for the owner" line only when the host's wakeup is not verified
// (readiness.automaticWakeupVerified not true; Claude Code has no readiness: its wakeup is the proven path, so nothing
// extra is printed and its output is as before), and a neutral line when the host has no wakeLines (wakeAdvice).
// A host adapter with `wake` (CDX-WAKE-1: Codex, in a session started with `ravenseat open-codex`) sends its session one message
// when this command has ended by itself: it waits until the session is idle, sends, says in one line how it went and then
// exits (leaver). A stopped waiter, a hand-over and ALREADY WAITING send none. The lock and the heartbeat stay until then.
// When that session is over (its server is gone), the waiter gives the lock and the heartbeat back at once (giveBack), so the next
// session's wait can start. The process ends when a pulse step that holds the auto-transitions lock has finished (endStep).
//
// One waiter at a time: <dataFolder>/.waitLock (a lib/queueLock.js lock, token with pid and startedAt). A second
// `ravenseat wait` while a live one runs prints "ALREADY WAITING (pid n) as <mode>: <next step>" and exits 0 (HF-FLOW-A:
// a `wait --pulse` takes over from a plain waiter instead, see takeLockOrHandover); a lock whose pid is dead, whose
// holder started before the last boot (lib/pidIdentity.js holderAlive), or whose holder has not beaten for
// BEAT_STALE_MS (90 s, 3 beats) is taken over (LH-5: a reaped waiter's pid reused by another process). A wait.lock file
// from an older version is honoured the same way. The lock and the heartbeat are removed on
// exit, SIGINT and SIGTERM. The heartbeat <dataFolder>/wait-heartbeat.json ({ pid, startedAt, beatAt, mode }) is
// rewritten every 30 s; the board shows "Orchestrator listening" while it is fresh, and lib/advReview.js holds a review
// answer only while its mode is 'pulse'.
//
// Watching: fs.watch on the data folder (queue.json is replaced by a rename, so the folder is watched, not the file)
// plus a stat every 2 s, because fs.watch is unreliable on Windows and network drives.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/ownerWait.test.ts, lib/__tests__/waitMode.test.ts (heartbeat, stepHoldsLock),
// lib/__tests__/codexWake.test.ts (leaver, sessionOver, giveBack, endStep),
// __tests__/waitModeFlow.test.ts (the event pulse).
// =============================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, CLI, CONFIG, die, FILE, FOLDER, HERE, L, require, TIME_LOG, TK, val } from './context.mjs';
import { approvalWaits } from './pulse/collect.mjs';
import { findDeliveries, findSilent, findWithoutAgent, readTimeLog } from './tracks.mjs';

const W = require('./lib/ownerWait.js');
const PI = require('./lib/pidIdentity.js');

/** The exit code for TIMEOUT: 0, a normal end (FB-1 #69; it was 10, which woke the session as a failure). */
export const EXIT_TIMEOUT = 0;
/** The exit code when a track needs a look: 0, a normal wake (same as EXIT_TIMEOUT; non-zero woke the session as an error). */
export const EXIT_TRACKS = 0;
const TRACKS_SEEN = path.join(FOLDER, 'wait-tracks-seen.json');
const QL = require('./lib/queueLock.js');
/** The waiter lock, a lib/queueLock.js folder (LAGRING step 6: one lock implementation). */
const LOCK_DIR = path.join(FOLDER, '.waitLock');
/** The lock file of the versions before; a live holder there still counts (takeLock). */
const LEGACY_LOCK = path.join(FOLDER, 'wait.lock');
/** A waiter on another host (a shared data folder) whose pid cannot be checked: taken over after 8 h, the default --timeout. */
const OTHER_HOST_STALE_MS = 8 * 3_600_000;
const HEARTBEAT = path.join(FOLDER, W.HEARTBEAT_FILE);
const BEAT_MS = 30_000;
/** A waiter whose heartbeat is older than this (3 beats) is gone, whatever its pid says. */
const BEAT_STALE_MS = 3 * BEAT_MS;
const POLL_MS = 2_000;

/** A non-negative number from a flag, or the default; anything else stops with exit 1. */
function number(flag, fallback) {
  if (!a.includes(flag)) return fallback;
  const n = Number(val(flag));
  if (!Number.isFinite(n) || n < 0) die(`${flag} needs a number of 0 or more (got ${val(flag) ?? 'nothing'})`);
  return n;
}

/** Reads the queue, or null while it is missing or half written (the next check tries again). */
function readQueue() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return null;
  }
}

/** The findings that have woken a waiter already. Missing or broken: none. */
function readSeen(file = TRACKS_SEEN) {
  try {
    const seen = require('./lib/stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    return Array.isArray(seen) ? seen : [];
  } catch {
    return [];
  }
}

/**
 * Takes the lock: { me } (the token to release), or { held } with the live holder ({ pid, ... }). A dead holder is
 * taken over (lib/queueLock.js: the same rule as the queue lock, one try). A wait.lock file from an older version is
 * still a holder while its pid runs, and removed when it is gone.
 */
function takeLock(startedAt, mode = 'plain') {
  let beat = null;
  try {
    beat = JSON.parse(fs.readFileSync(HEARTBEAT, 'utf8'));
  } catch {
    /* none, or half written: the holder's own age decides (heartbeatStale) */
  }
  const now = Date.now();
  // A waiter lives while its pid is its own (not reused since a reboot) and it still beats.
  const isAlive = (pid, owner) =>
    PI.holderAlive({ pid, started: owner?.started ?? owner?.startedAt }) &&
    !PI.heartbeatStale({ pid, started: owner?.started ?? owner?.startedAt, beat, now, maxAgeMs: BEAT_STALE_MS });
  let old = null;
  try {
    old = JSON.parse(fs.readFileSync(LEGACY_LOCK, 'utf8'));
  } catch {
    /* none, or half written: no holder */
  }
  if (old && old.pid !== process.pid && isAlive(old.pid, old)) return { held: old };
  fs.rmSync(LEGACY_LOCK, { force: true });
  const got = QL.acquire(LOCK_DIR, { waitMs: 0, staleAgeMs: OTHER_HOST_STALE_MS, isAlive, meta: { startedAt, mode } });
  if (got.ok) return { me: got.me };
  // The first token with a usable owner (GATE-5): an unreadable newer token must not hide the live waiter below it.
  const holder = QL.holderToken(got.state)?.owner;
  if (holder) return { held: holder };
  die(`Could not take ${LOCK_DIR} (try again, or look with ${CLI} unlock).`);
}

// ---- Hand-over from a plain waiter to `wait --pulse` (HF-FLOW-A) ----------------------------------------------------
//
// One waiter at a time, but a plain waiter never wakes on RECEIVE, RUN or REVIEWERS. A `wait --pulse` that finds a plain
// waiter (its lock token says mode 'plain') writes <dataFolder>/wait-handover.json { pid, at }; the plain waiter sees it
// on its next 2 s poll, says one HANDED OVER line and exits 0 (its exit handler gives the lock back), and the pulse
// waiter takes the lock within HANDOVER_MS. A holder from an older version (no mode) or another pulse waiter is left.
// The file also holds `base`, what the last waiter knew when it ended (lib/ownerWait.js startBase): the next one starts there.

const HANDOVER = path.join(FOLDER, 'wait-handover.json');
const HANDOVER_MS = 15_000;

/** What the last waiter knew when it ended, or null when nothing readable is saved. */
function readBase() {
  try {
    return require('./lib/stateFile.js').parseJson(fs.readFileSync(HANDOVER, 'utf8'))?.base ?? null;
  } catch {
    return null; // error-ignored: the waiter then starts from the queue as it is now
  }
}

/** Saves it for the next waiter, without the empty fields. A write that fails: the next one may say an action once more. */
function saveBase(base) {
  try {
    require('./lib/store/fileBackend.js').writeText(HANDOVER, `${JSON.stringify({ base }, (_key, v) => (v === null ? undefined : v))}\n`, { mkdir: false });
  } catch {
    /* error-ignored: see above */
  }
}

/** Blocks this thread for `ms` (the start is synchronous; no event loop runs yet). */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The hand-over request, or null when there is none, it is ours, or it is older than HANDOVER_MS. */
function readHandover(now = Date.now()) {
  try {
    const h = JSON.parse(fs.readFileSync(HANDOVER, 'utf8'));
    if (!h || h.pid === process.pid) return null;
    const at = Date.parse(h.at ?? '');
    return Number.isFinite(at) && now - at <= HANDOVER_MS ? h : null;
  } catch {
    return null;
  }
}

/** The ALREADY WAITING line: the holder's mode and the next step for this caller. Exported for tests. */
export function alreadyWaitingLine(holder, { pulse = false, cli = CLI } = {}) {
  const head = `ALREADY WAITING (pid ${holder?.pid ?? '?'})`;
  const pid = holder?.pid ?? '?';
  if (holder?.mode === 'pulse') return `${head} as ${cli} wait --pulse: it wakes on owner actions and on RECEIVE, RUN and REVIEWERS items; nothing to start.`;
  if (holder?.mode === 'plain')
    return pulse
      ? `${head} as a plain ${cli} wait: it did not hand over in time; stop pid ${pid}, then start ${cli} wait --pulse again.`
      : `${head} as a plain ${cli} wait: it wakes on owner actions only; ${cli} wait --pulse takes over from it for RECEIVE, RUN and REVIEWERS wakes.`;
  // A waiter from an older version keeps no mode: the bare line, plus what to do when this caller wanted the pulse.
  return pulse ? `${head} in an unknown mode (an older version, it cannot hand over): stop pid ${pid}, then start ${cli} wait --pulse again.` : head;
}

/**
 * HN-5: the wakeup advice the start prints for the running host: its adapter's wakeLines when its wakeup is not
 * verified (readiness.automaticWakeupVerified not true), none for a host whose wakeup is proven (no readiness: Claude
 * Code), and a neutral line for a host without wakeLines. Exported for tests.
 * @param {object|null} hostAdapter lib/hostSession.js hostClient()
 * @param {{ cli?: string, pulse?: boolean, wake?: object|null }} [o] wake: what the host's adapter can do to wake this session
 * @returns {string[]}
 */
export function wakeAdvice(hostAdapter, { cli = CLI, pulse = false, wake = null } = {}) {
  if (typeof hostAdapter?.wakeLines !== 'function')
    return [`Wakeup: unknown for this host. Do not count on it: check the board, or run ${cli} resolutions --unlogged, yourself.`];
  if (!hostAdapter.readiness || hostAdapter.readiness.automaticWakeupVerified === true) return [];
  return hostAdapter.wakeLines({ cli, command: `${cli} wait${pulse ? ' --pulse' : ''}`, wake });
}

/**
 * The end of a wait that was not stopped: leave(code) exits with the code, and for a host whose adapter can send it (CDX-WAKE-1:
 * Codex) one wake message goes first. That can take as long as the session's turn, so `hold` stops the wait's own looks and a
 * second leave does nothing: never two messages. A signal, a hand-over, ALREADY WAITING and a session that is over exit without it.
 * Exported for tests.
 */
export function leaver({ wake, hold, say, exit }) {
  let left = false;
  return (code) => {
    if (left) return;
    if (!wake?.ok) return exit(code);
    left = true;
    hold();
    wake.send(say).finally(() => exit(code));
  };
}

/**
 * CODEX-QUOTA-PAUSE-1: a look that says once when the usage limit pause has ended (the reset, a lift, `limit usageLimit
 * clear`). Only for a pause this wait saw on: the saved record of an older one is for pulse-check, and would end every wait.
 * @param {() => object|null} stopNow L.usageLimitGuard
 * @returns {() => boolean} true at the first look after the pause
 */
export function pauseEnd(stopNow) {
  let paused = false;
  return () => {
    const on = stopNow() !== null;
    const ended = paused && !on;
    paused = on;
    return ended;
  };
}

/**
 * The lock for this waiter. A `wait --pulse` that finds a plain waiter asks it to hand over and takes the lock once it
 * has gone (up to HANDOVER_MS). Returns takeLock's { me } or { held }.
 */
function takeLockOrHandover(startedAt, pulse) {
  const first = takeLock(startedAt, pulse ? 'pulse' : 'plain');
  if (!first.held || !pulse || first.held.mode !== 'plain') return first;
  const base = readBase();
  try {
    require('./lib/store/fileBackend.js').writeText(HANDOVER, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString(), base })}\n`, { mkdir: false });
  } catch {
    return first; // error-ignored: no request written, so the plain waiter stays (the ALREADY WAITING line says what to do)
  }
  const end = Date.now() + HANDOVER_MS;
  let r = first;
  while (r.held && Date.now() < end) {
    sleepSync(500);
    r = takeLock(startedAt, 'pulse');
  }
  try {
    // Still our request: the plain waiter left no base of its own (it did not answer, or was killed).
    if (require('./lib/stateFile.js').parseJson(fs.readFileSync(HANDOVER, 'utf8'))?.pid === process.pid) {
      if (base) saveBase(base);
      else fs.rmSync(HANDOVER, { force: true });
    }
  } catch {
    /* already gone */
  }
  return r;
}

// ---- The event pulse (--pulse) ------------------------------------------------------------------------------------

/** The exit code when the pulse found work: 0, a normal end (not pulse-check's 13). */
export const EXIT_PULSE = 0;
const PULSE_SEEN = path.join(FOLDER, 'wait-pulse-seen.json');
const PR = require('./lib/pulseRuns.js');
const PW = require('./lib/pulseWake.js');
/** The pure check (lib/pulseWake.js), exported here as before. */
export const { pulseWake, REVIEWERS_GRACE_MIN } = PW;

/** The pulse items seen already ({ at, keys }); missing or broken: none. */
function readPulseSeen(file = PULSE_SEEN) {
  try {
    const s = require('./lib/stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    return Array.isArray(s?.keys) ? s.keys : [];
  } catch {
    return [];
  }
}

/** The keys one kind of waiter has said, in `folder`, and the file they are in. */
function saidKeys(pulse, folder) {
  const file = path.join(folder, path.basename(pulse ? PULSE_SEEN : TRACKS_SEEN));
  return { file, keys: pulse ? readPulseSeen(file) : readSeen(file) };
}

/** The ended runs ({ key, line }) this kind of waiter has not said, and pulse-check has not named (noteEnded). */
export function unsaidEnded(items, { pulse = false, folder = FOLDER } = {}) {
  const { keys } = saidKeys(pulse, folder);
  return items.filter((x) => !keys.includes(x.key));
}

/** Notes ended runs as said, for one kind of waiter. A write that fails: they may be said once more. */
export function noteEnded(items, { pulse = false, folder = FOLDER } = {}) {
  const { file, keys: before } = saidKeys(pulse, folder);
  const fresh = items.map((x) => x.key).filter((k) => !before.includes(k));
  if (!fresh.length) return;
  const keys = [...before, ...fresh];
  try {
    require('./lib/store/fileBackend.js').writeText(file, `${JSON.stringify(pulse ? { at: new Date().toISOString(), keys } : keys)}\n`, { mkdir: false });
  } catch {
    /* error-ignored: then it may wake once more */
  }
}

/** Review packages with chosen reviewers: when receive made it, and when the first reviewer started (null: none yet). Exported for tests. */
export function reviewFacts(queue) {
  const out = [];
  for (const o of queue.tasks ?? []) {
    if (o?.status !== 'review' || !o.review_package) continue;
    const chosen = Array.isArray(o.review_reviewers) ? o.review_reviewers : [];
    const from = o.review_at ?? o.t_receive ?? null;
    if (!chosen.length || !from) continue;
    const types = [...new Set([...L.REVIEWER_TYPES, ...chosen])];
    out.push({ id: o.id, at: from, started: TK.firstReviewStart(readTimeLog({ from }), o.id, { types, from }) ?? require('./lib/reviewerStart.js').reviewStarted(o) });
  }
  return out;
}

/**
 * Everything the pulse looks at, read only (no cursor, no said mark, no sweep). `base` is the waiter's start facts.
 * The runs and the gate queue are read by lib/pulseRuns.js, the same code pulse-check uses.
 */
function pulseFacts(queue, base, now = Date.now()) {
  queue = { ...queue, tasks: (queue.tasks ?? []).filter((o) => !require('./lib/logic/base.js').holdOf(o)) };
  const SS = require('./lib/statisticsSections.js');
  const silent = findSilent(queue);
  // A gate queue that cannot be read is said on stderr (then no silent track counts as waiting there).
  const gate = silent.length
    ? PR.gateSnapshot({ onError: (e) => console.error(`(pulse: the gate queue could not be read: ${e?.message ?? e}; silent tracks count as silent)`) })
    : {};
  const SW = require('./lib/stuckSweep.js');
  const quiet = silent.filter((x) => !SW.waitingForGate(x.id, gate));
  const approvals = approvalWaits(queue, quiet.map((x) => x.id));
  return {
    now,
    // The report's own file name (d.path), so the line reads as pulse-check's; the waiter never reads its text.
    deliveries: findDeliveries(queue).map((d) => ({ id: d.id, status: d.status, mtimeMs: d.mtimeMs, file: path.basename(String(d.path ?? 'report')) })),
    // Read only: the said memory is read, never written (the woken pulse-check marks the runs it says).
    finished: PR.finishedRuns(FOLDER, { said: PR.readSaid(FOLDER), cli: CLI }).items,
    runs: PR.runFacts(FOLDER, now),
    reviews: reviewFacts(queue),
    questions: SS.openQuestions(queue).map((q) => q.id).filter((id) => !base.questions.has(id)),
    noAgent: findWithoutAgent(queue),
    // A track that waits in the gate queue (a live ticket, or a slot it holds) is alive: wait-only, never a wake.
    // One that waits for the owner to approve a call says so (SWEEP-APPROVAL-1).
    silent: quiet.map((x) => (approvals.has(x.id) ? { ...x, approval: approvals.get(x.id) } : x)),
  };
}

/** How long after a receive ended the waiter checks: a `receive` someone waits for by hand marks its output read first. */
const RECEIVE_GRACE_MS = 2_000;
/** How many times an ended automatic receive that another pulse holds is tried again before its RUN line is given. */
const RETRIES = 3;
const WAKE_STEP_MS = 10 * 60_000;
/** How long an owner action waits for the pulse step that runs now before it wakes the session. */
const FINISH_WAIT_MS = 5_000;
/** The pulse step that runs now (a child process), so an owner action can end it; null when none runs. */
let stepChild = null;

/**
 * Does the pulse step that runs now hold <folder>/auto-transitions.lock (lib/autonomy.js takeLock)? Only a missing file or
 * another pid says no. Any other failure (EBUSY or EPERM on Windows, text not written yet) counts as held until the next
 * look, since a wrong no ends a step that holds it; endStep stops asking after LOCK_STALE_MS. Exported for tests.
 */
export function stepHoldsLock({ pid = stepChild?.pid, read = () => fs.readFileSync(path.join(FOLDER, 'auto-transitions.lock'), 'utf8') } = {}) {
  try {
    return require('./lib/stateFile.js').parseJson(read())?.pid === pid;
  } catch (e) {
    return e?.code !== 'ENOENT';
  }
}

/** The automatic receives with a run (auto-transitions.json, read only); [] when there is none or it does not parse. */
function autoReceives() {
  return (require('./lib/autonomy.js').readState(FOLDER) ?? []).filter((e) => e?.kind === 'auto-receive' && e.run);
}

/**
 * WAKE-ONCE-1: runs `wait --pulse-step` (cli/pulseCheck.mjs cmdWakeStep) as its own process, so it reads the config as it
 * is now, a crash there never ends the waiter, and the heartbeat goes on. It prints to this waiter's own output.
 * @returns {Promise<{ acted: boolean, error: string|null }>} acted: it printed items; error: it gave no result
 */
function runWakeStep(scratch) {
  return new Promise((resolve) => {
    const args = [path.join(HERE, 'ravenseat.mjs'), 'wait', '--pulse-step', ...(scratch ? ['--scratchpad', path.resolve(scratch)] : [])];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, timeout: WAKE_STEP_MS });
    stepChild = child;
    const end = (r) => {
      stepChild = null;
      resolve(r);
    };
    child.on('error', (e) => end({ acted: false, error: e.message }));
    child.on('exit', (code, signal) => end({ acted: code === 13, error: code === 0 || code === 13 ? null : `exit ${code ?? signal}` }));
  });
}

/**
 * The end of a wait whose session is over (its server is gone): no wake message, since nobody would get it. `hold` stops the
 * wait's own looks, `free` (giveBack) lets the next session's wait start at once, and `step` (endStep) lets the pulse step that
 * runs now finish before the process ends. Exported for tests.
 */
export function sessionOver({ hold, free, step, say, exit }) {
  return async (line) => {
    hold();
    free();
    say(line);
    await step();
    exit(0);
  };
}

/**
 * Lets the pulse step that runs now end before the wait does, for an owner action and for a session that is over. `pulsing` is
 * the check it belongs to, or null. Exported for tests.
 */
export async function endStep(pulsing, { child = () => stepChild, holds = stepHoldsLock, graceMs = FINISH_WAIT_MS, staleMs = require('./lib/autonomy.js').LOCK_STALE_MS, lookMs = 200, say = console.log } = {}) {
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  // The step's output comes before this waiter ends, but the owner waits at most FINISH_WAIT_MS for it. A step that goes
  // on is ended: it marks a receive's output read only after printing it, so the next pulse-check names what it had not.
  await Promise.race([pulsing, pause(graceMs)]);
  // A step that holds the auto-transitions lock runs a resume or a defer: ended now, its entry would stay "started" and
  // the lock would stand until it is stale. So the lock is waited for, at most as long as it counts as live.
  for (const from = Date.now(); child() && holds() && Date.now() - from < staleMs; ) await pause(lookMs);
  if (!child()) return;
  child().kill();
  say(`(a pulse step was still running and was ended; ${CLI} pulse-check says what it found)`);
}

/** What the heartbeat file holds: this waiter, now, and its mode (a plain waiter runs no pulse). Exported for tests. */
export function heartbeat({ startedAt, pulse }) {
  return { pid: process.pid, startedAt, beatAt: new Date().toISOString(), mode: pulse ? 'pulse' : 'plain' };
}

/** Removes a file only when it is ours (a waiter that took over a stale lock must not lose it to the old one). */
function removeOwn(file) {
  try {
    if (JSON.parse(fs.readFileSync(file, 'utf8'))?.pid === process.pid) fs.rmSync(file, { force: true });
  } catch {
    /* already gone */
  }
}

/**
 * Ends this waiter's hold on the wait: no more beats, then its heartbeat file and its lock go, so another waiter can start.
 * Safe to call again (the exit does, after sessionOver): only what is this waiter's own is removed. Exported for tests.
 */
export function giveBack({ me, beats, lockDir = LOCK_DIR, heartbeatFile = HEARTBEAT }) {
  clearInterval(beats); // first: a beat without the lock says HANDED OVER and exits
  removeOwn(heartbeatFile);
  QL.release(lockDir, me);
}

/**
 * The questions the owner just answered, as words for the run line (" Q12 Q14"), so only the new answers are printed.
 * Empty when none was answered, or when an id needs shell quoting (an id may hold spaces or signs): the plain
 * --unlogged then prints the newest ones. Pure.
 */
export function answeredIds(actions) {
  const ids = actions.filter((x) => x.action === 'resolve').map((x) => x.id);
  return ids.every((id) => /^[\w@./:+=-]+$/.test(id)) ? ids.map((id) => ` ${id}`).join('') : '';
}

/** `ravenseat wait` (the usage is at the top of queue.mjs). */
export async function cmdWait() {
  // One round of the automatic steps and out: no lock, no heartbeat, no waiting (runWakeStep starts it).
  if (a.includes('--pulse-step')) return (await import('./pulseCheck.mjs')).cmdWakeStep({ scratchpad: val('--scratchpad') });
  const debounceMs = number('--debounce', 30) * 1000;
  const timeoutMs = number('--timeout', 8) * 3_600_000;
  const since = a.includes('--since') ? number('--since', 0) : null;
  const checkMs = number('--check-min', 5) * 60_000;
  const pulse = a.includes('--pulse');
  if (pulse && checkMs <= 0) die('--pulse checks every --check-min minutes: give a number above 0');
  if (timeoutMs <= 0) die('--timeout needs a number of hours above 0');
  // setTimeout takes at most about 24 days.
  if (timeoutMs > 2_000_000_000) die('--timeout is at most 500 hours');
  if (!fs.existsSync(FILE)) die(`The queue does not exist. Run: ${CLI} init`);

  const startedAt = new Date().toISOString();
  const { held, me } = takeLockOrHandover(startedAt, pulse);
  if (held) {
    console.log(alreadyWaitingLine(held, { pulse }));
    process.exit(0);
  }
  let beats = null;
  const free = () => giveBack({ me, beats });
  let known = null; // what this waiter has compared with and said, for the next one
  process.on('exit', () => {
    if (known && QL.isHeld(LOCK_DIR, me)) saveBase(known); // while the lock is ours: never over a newer waiter's
    free();
  });
  // process.exit runs the exit handler above; 128 + the signal number, as a shell reports it.
  process.on('SIGINT', () => process.exit(130));
  process.on('SIGTERM', () => process.exit(143));
  process.on('SIGHUP', () => process.exit(129));

  const queue = readQueue();
  if (!queue) die(`Could not read ${FILE}.`);
  const base = W.startBase(queue, readBase(), { since });
  known = base;
  // AUD-B2-2 (9b): a waiter back from a sleep past BEAT_STALE_MS may find its lock taken over by a newer `wait`: it then
  // stops (one line), never overwrites the new waiter's heartbeat, and never wakes the session a second time.
  // SLEEP-GAP-1: after a late beat the machine may have slept. Judged before the beat is written and before any track is
  // called silent, and at the next beats too, since the system can log the wake a moment later (lib/sleepGap.js lookAfter);
  // the next command says it (a waiter's output wakes the session).
  const SG = require('./lib/sleepGap.js');
  const noteSleep = SG.lookAfter({
    watch: SG.watcher({ everyMs: BEAT_MS }),
    look: () => require('./lib/stuckPiggyback.js').noteSleep({ folder: FOLDER, cfg: CONFIG, say: false }),
    everyMs: BEAT_MS,
  });
  // SLEEP-SIGNAL-1: and a sleep row in the time log, so the sleep leaves the task times.
  const sleepRow = require('./lib/sleepSignal.js').sleepSignal({ file: () => TIME_LOG });
  // QUEUE-BACKUP-1 (lib/backup.js): a due backup starts on the beat. The waiter lives on, so it can hold the backup as its
  // own child on a host that ends all a command started. An error never ends the wait: the next beat looks again.
  const startBackup = () => {
    try {
      require('./lib/backup.js').startDue({ root: CONFIG.root, folder: FOLDER, configFile: require('./lib/queueConfig.js').configFile(), carrier: true });
    } catch {
      // error-ignored: ravenseat backup status shows when the last one was
    }
  };
  const beat = () => {
    noteSleep();
    sleepRow();
    startBackup();
    const ok = require('./lib/waitMode.js').lockedBeat({
      held: () => QL.isHeld(LOCK_DIR, me),
      write: () =>
        require('./lib/store/fileBackend.js').writeText(
          HEARTBEAT,
          JSON.stringify(heartbeat({ startedAt, pulse })) + '\n',
          { mkdir: false },
        ),
    });
    if (ok) return;
    console.log(`HANDED OVER: another ${CLI} wait holds the wait lock now; this waiter (pid ${process.pid}) ends. Nothing to do.`);
    process.exit(0);
  };
  beat();
  beats = setInterval(beat, BEAT_MS);
  console.log(
    `Waiting for the owner (pid ${process.pid}, after changelog no. ${base.nr}, ` +
      `debounce ${debounceMs / 1000} s, timeout ${timeoutMs / 3_600_000} h${pulse ? `, pulse every ${checkMs / 60_000} min` : ''}).`,
  );
  const host = require('./lib/hostSession.js').hostClient();
  const wake = host?.wake?.(process.env) ?? null;
  for (const l of wakeAdvice(host, { pulse, wake })) console.log(l);
  // The questions open now are known to the session already: only one opened later is a QUESTION item.
  const pulseBase = { questions: new Set() };
  if (pulse) {
    try {
      for (const q of require('./lib/statisticsSections.js').openQuestions(queue)) pulseBase.questions.add(q.id);
    } catch {
      /* none known: each open question may wake it once */
    }
  }

  let acting = false;
  let first = [];
  let pulsing = null; // --pulse: the check that runs now (a promise)
  let pulseAgain = false;
  const ending = { hold: () => (acting = true), say: (line) => console.log(line), exit: (code) => process.exit(code) };
  const leave = leaver({ wake, ...ending });
  wake?.watch(sessionOver({ ...ending, free, step: () => endStep(pulsing) }));
  const finish = async () => {
    await endStep(pulsing);
    const now = readQueue() ?? queue;
    const acts = W.ownerActions(now, base);
    const all = acts.length ? acts : first;
    console.log(W.actedLine(all));
    console.log(`run: ${CLI} resolutions --unlogged${answeredIds(all)}`);
    for (const x of all.filter((y) => y.action === 'answer'))
      console.log(`${x.id}: the owner answered and the round is ready, but no agent runs. Run ${CLI} resume ${x.id} --reason context and start the agent line it prints.`);
    known = W.snapshot(now);
    if (QL.isHeld(LOCK_DIR, me)) saveBase(known); // now, too: a waiter that is killed while it leaves has said these
    leave(0);
  };
  const check = (waitMs = debounceMs) => {
    if (acting) return;
    const now = readQueue();
    if (!now) return;
    const acts = W.ownerActions(now, base);
    if (!acts.length) return;
    // The first owner action: collect more for the debounce window, then print them all in one line.
    acting = true;
    first = acts;
    setTimeout(finish, waitMs);
  };

  // fs.watch can fire several times per write; one check per burst is enough.
  let soon = null;
  const checkSoon = () => {
    clearTimeout(soon);
    soon = setTimeout(() => check(), 100);
  };
  try {
    const watcher = fs.watch(FOLDER, (_event, name) => {
      if (!name || String(name) === path.basename(FILE)) checkSoon();
    });
    watcher.on('error', () => watcher.close());
  } catch {
    /* no fs.watch here (some network drives): the stat below is enough */
  }
  let seen = '';
  const stamp = () => {
    try {
      const s = fs.statSync(FILE);
      return `${s.mtimeMs} ${s.size}`;
    } catch {
      return '';
    }
  };
  seen = stamp();
  setInterval(() => {
    // HF-FLOW-A: a plain waiter hands over to a `wait --pulse` that asked (wait-handover.json), so its wakes come.
    if (!pulse && !acting) {
      const h = readHandover();
      if (h) {
        console.log(`HANDED OVER: ${CLI} wait --pulse (pid ${h.pid}) waits now, with RECEIVE, RUN and REVIEWERS wakes; this plain waiter ends. Nothing to do.`);
        process.exit(0);
      }
    }
    const s = stamp();
    if (s !== seen) {
      seen = s;
      check();
    }
  }, POLL_MS);
  // HOST-WORK-1: the builders client-runner.mjs runs (lib/clientRunner.js). Their finish files are looked for at every 2 s
  // poll, in both modes; the queue is read again only when it has changed. No such builder: nothing is read or printed.
  // HOST-REV-2: so are the reviewers and triage helpers lib/reviewerStart.js runs. No such run: nothing is printed.
  const CR = require('./lib/clientRunner.js');
  const RVS = require('./lib/reviewerStart.js');
  const scratch = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD ?? null;
  const at = { cli: CLI, scratch: scratch ? path.resolve(scratch) : null };
  let builderQueue = queue;
  let builderStamp = seen;
  const builders = () => {
    if (builderStamp !== seen) {
      builderQueue = readQueue() ?? builderQueue;
      builderStamp = seen;
    }
    return CR.builderRuns(builderQueue);
  };
  // builders() first: it reads the queue again when it has changed.
  const endedItems = () => [...CR.builderItems(builders(), at), ...RVS.helperItems(RVS.helperRuns(builderQueue, at), at)];
  const endedKeys = () => endedItems().map((x) => x.key);
  const pollEnded = () => {
    if (acting || pulsing) return; // the owner's action, or a pulse step that prints now; the next poll says it
    try {
      const fresh = unsaidEnded(endedItems(), { pulse });
      if (!fresh.length) return;
      noteEnded(fresh, { pulse });
      for (const x of fresh) console.log(x.line);
      leave(EXIT_PULSE);
    } catch (e) {
      console.error(`(the runs Ravenseat started could not be read: ${e?.message ?? e}; waiting goes on)`);
    }
  };
  setInterval(pollEnded, POLL_MS);
  // The tracks: a track that never started wakes nobody by itself. Git only runs here, every few minutes, so waiting
  // stays cheap, and no tokens are spent unless something is found.
  const checkTracks = () => {
    if (acting) return;
    noteSleep();
    const now = readQueue();
    if (!now) return;
    // A track waiting in the gate queue is not silent, as pulse-check and the stuck sweep say (audit 11.12).
    let gate = {};
    try {
      gate = require('./lib/pulseRuns.js').gateSnapshot();
    } catch {
      gate = {};
    }
    const SWW = require('./lib/stuckSweep.js');
    const notGated = (list) => (list ?? []).filter((x) => {
      try {
        return !SWW.waitingForGate(x?.id ?? x, gate);
      } catch {
        return true;
      }
    });
    const found = W.trackKeys(notGated(findWithoutAgent(now)), notGated(findSilent(now)));
    const seen = readSeen();
    const fresh = found.filter((k) => !seen.includes(k));
    // A run's end that was said stays said (pollEnded says the new ones).
    const keys = [...found, ...endedKeys().filter((k) => seen.includes(k))];
    // Written also when nothing is new: a finding that went away may wake it again if it comes back.
    if (keys.length !== seen.length || fresh.length) {
      try {
        require('./lib/store/fileBackend.js').writeText(TRACKS_SEEN, `${JSON.stringify(keys)}\n`); // atomic (U2, P0-5.5)
      } catch {
        /* then it may wake once more; waiting goes on */
      }
    }
    if (!fresh.length) return;
    console.log(W.tracksLine(fresh));
    console.log(`run: ${CLI} show`);
    leave(EXIT_TRACKS);
  };
  // The event pulse, every --check-min minutes and when a receive ends: `wait --pulse-step` first (the automatic steps,
  // its new items printed straight to this output), then the waiter's own look. It exits only on an item that is new.
  let receives = null;
  let retries = 0;
  const checkPulse = async () => {
    if (acting) return;
    noteSleep();
    const step = await runWakeStep(scratch);
    if (step.error) console.error(`(pulse steps failed: ${step.error}; this check only looks, waiting goes on)`);
    look(step);
  };
  /** One check at a time; one asked for meanwhile runs right after it. */
  const pulseNow = () => {
    if (pulsing) {
      pulseAgain = true;
      return;
    }
    pulsing = checkPulse()
      .catch((e) => console.error(`(pulse check failed: ${e?.message ?? e}; waiting goes on)`))
      .then(() => {
        pulsing = null;
        if (!pulseAgain) return;
        pulseAgain = false;
        pulseNow();
      });
  };
  /** The 2 s poll of the runs folder: a receive that ended is checked after RECEIVE_GRACE_MS, not at the next check. */
  const pollReceives = () => {
    try {
      const WM = require('./lib/waitMode.js');
      const runs = WM.runsFolder(FOLDER);
      const names = fs.existsSync(runs) ? fs.readdirSync(runs) : [];
      const open = receives ? [] : autoReceives().filter((e) => e.status === 'started').map((e) => e.run);
      const r = PW.receiveEnds(names, receives, (id) => WM.runState(runs, id), { open });
      receives = r.known;
      if (!r.ended.length) return;
      retries = 0;
      setTimeout(pulseNow, RECEIVE_GRACE_MS);
    } catch {
      /* the timed check finds it */
    }
  };
  /** The waiter's own look after the steps ({ acted, error }): read only; exits when it or the steps found something new. */
  const look = ({ acted = false, error = null } = {}) => {
    if (acting) return; // the owner acted meanwhile: finish() prints that too, and exits
    const now = readQueue();
    if (!now) {
      if (acted) leave(EXIT_PULSE);
      return;
    }
    let found;
    try {
      const base = require('./lib/stuckSweep.js').setupFrom(CONFIG);
      // The steps' own sweep says a stuck run.
      const setup = error ? base : { ...base, on: { ...base.on, stuckRun: false } };
      const facts = pulseFacts(now, pulseBase);
      // An automatic receive is said once, by the step that ends it. One that has ended and is still `started` (another
      // pulse held the lock) is tried again soon; after RETRIES, or when the steps failed, its RUN line stands.
      const mine = new Map(autoReceives().map((e) => [e.run, e.status]));
      const left = facts.finished.filter((r) => mine.get(r.id) === 'started');
      const wait = !error && left.length > 0 && retries < RETRIES;
      facts.finished = facts.finished.filter((r) => !mine.has(r.id) || (mine.get(r.id) === 'started' && !wait));
      if (wait) {
        retries += 1;
        setTimeout(pulseNow, RECEIVE_GRACE_MS);
      }
      // One wake-up per delivery: a builder's report counts when its runner has ended, and then pollEnded says it.
      const held = new Set(builders().filter((r) => r.state !== 'dead').map((r) => r.id));
      facts.deliveries = facts.deliveries.filter((x) => !held.has(x.id));
      const seenNow = readPulseSeen();
      found = pulseWake(facts, { seen: seenNow, cli: CLI, scratch: scratch ? path.resolve(scratch) : null, setup });
      found = { ...found, keys: [...found.keys, ...endedKeys().filter((k) => seenNow.includes(k))] };
    } catch (e) {
      // A pulse that cannot read its facts wakes nobody by itself; the next one tries again.
      console.error(`(pulse check failed: ${e?.message ?? e}; waiting goes on)`);
      if (acted) leave(EXIT_PULSE);
      return;
    }
    try {
      // Every pulse: the current keys (an item that went away may wake it again) and the time, which shows the pulse runs.
      require('./lib/store/fileBackend.js').writeText(
        PULSE_SEEN,
        `${JSON.stringify({ at: new Date().toISOString(), keys: found.keys })}\n`,
        { mkdir: false },
      );
    } catch {
      /* then it may wake once more; waiting goes on */
    }
    if (!found.fresh.length) {
      if (acted) leave(EXIT_PULSE); // the steps printed their items with the next command in each line
      return;
    }
    console.log(`${acted ? 'ALSO' : 'PULSE ACTION'}: ${found.fresh.length}`);
    for (const x of found.fresh) console.log(x.line);
    console.log(`run: ${CLI} pulse-check`);
    leave(EXIT_PULSE);
  };
  /** CDX-WAKE-1: a run started by hand that ended is checked soon too (once per finish file), not at the next check. */
  const handSeen = new Set();
  const pollHandRuns = () => {
    try {
      const fresh = require('./lib/pulseRuns.js').handRunEnds(builderQueue).filter((f) => !handSeen.has(f)); // pollEnded keeps the queue fresh
      if (!fresh.length) return;
      for (const f of fresh) handSeen.add(f);
      setTimeout(pulseNow, RECEIVE_GRACE_MS);
    } catch {
      /* the timed check finds it */
    }
  };
  const pauseOver = pauseEnd(L.usageLimitGuard);
  const pollPause = () => {
    if (acting || pulsing || !pauseOver()) return; // what prints now comes first; the next poll says it
    console.log(`PULSE ACTION: 1\nUSAGE LIMIT OVER: the pause has ended, and new work can start.\nrun: ${CLI} pulse-check`);
    leave(EXIT_PULSE);
  };
  if (checkMs > 0) setInterval(pulse ? () => pulsing || pulseNow() : checkTracks, checkMs);
  if (pulse) {
    pollReceives();
    setInterval(pollReceives, POLL_MS);
    pollHandRuns();
    setInterval(pollHandRuns, POLL_MS);
    pollPause();
    setInterval(pollPause, POLL_MS);
  }
  setTimeout(async () => {
    await pulsing; // a check that runs now may still find something
    if (acting) return;
    console.log('TIMEOUT, nothing changed');
    leave(EXIT_TIMEOUT);
  }, timeoutMs);
  // What the owner did since the last waiter (or after --since) is there already: said now, with no debounce.
  check(0);
  pollEnded(); // a run that ended while no waiter ran
}
