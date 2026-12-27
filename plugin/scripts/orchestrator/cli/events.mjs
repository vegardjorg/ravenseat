// =============================================================
// cli/events.mjs: the thin I/O for the flow, load and push rows (lib/eventRows.js) the commands append to the time
// log, and the reads the views need (the session state, the subagents per session).
//
// Every function here is fail open: an error is swallowed and the command goes on exactly as without the row. The
// rows are measurement only (ravenseat cost, ravenseat limit, the board's Statistics tab).
//
// Used by: cli/run.mjs (fill, start, resume), cli/merge.mjs (merge), cli/baseHealth.mjs (recordVerdict),
//   cli/triage.mjs (triage --verdict), cli/cost.mjs (cost, limit).
// Tested in: __tests__/eventRowsCli.test.ts, lib/__tests__/eventRows.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { BASE, CONFIG, FOLDER, L, MAIN_TREE, readCursor, REMOTE, require, TIME_LOG, TK, gitRead, uncommittedPaths } from './context.mjs';
import { dailyUsageFor, measureLoad } from './tracks.mjs';
import { triageState } from './triage.mjs'; // triage.mjs imports logEvent from here: both only at call time

const ER = () => require('./lib/eventRows.js');
const TL = () => require('./lib/timeLogRows.js');
const LH = () => require('./lib/limitHint.js');

/** Appends one or more rows. Never throws. */
export function logEvent(rows) {
  try {
    const ok = TL().appendRows(TIME_LOG, rows);
    if (CONFIG.events?.onEventCommand) {
      require('./lib/eventStream.js').dispatchEvents(rows, CONFIG, { root: MAIN_TREE });
    }
    return ok;
  } catch {
    return false; // error-ignored: measurement only
  }
}

/**
 * The load row for `fill` or `start`: what was measured, the slots the adaptive rule allows against maxConcurrent,
 * the running tracks, and the load guard's stop (exit 7) when it stops. `load` null = --over-load / --force (nothing
 * measured, logged with override: true). Written BEFORE the guard can stop the command, so a stop is recorded too.
 */
export function logLoad({ command, queue, load }) {
  try {
    const running = (queue?.tasks ?? []).filter((o) => o.status === 'running').length;
    const slots = L.loadSlotsFor(queue, load);
    const guard = load ? L.loadGuard(queue, load) : null;
    const row = ER().loadRow({ command, load, slots, guard, running, override: !load });
    // LG-1: every slot taken (maxConcurrent) while a ready task waits, for the over-time hint (lib/limitHint.js).
    if (slotsFullNow(queue)) row.full = true;
    logEvent(row);
  } catch {
    // error-ignored: measurement only
  }
}

/** Is every slot taken (maxConcurrent) while a ready task waits? false on any error. */
function slotsFullNow(queue) {
  try {
    return LH().slotsFull(L.spaceUse(queue), queue, (o) => L.blockers(o, queue.tasks, queue.resolved));
  } catch {
    return false; // error-ignored: measurement only
  }
}

/** What limitHeldLine reads of the machine and the project; a test gives its own. */
const HELD_READS = {
  load: () => measureLoad(),
  usage: (queue) => dailyUsageFor(queue),
  cursor: () => readCursor(),
  uncommitted: () => (CONFIG.start?.uncommittedCheck === false ? [] : uncommittedPaths()),
  skip: (queue, o) => triageState(queue, o).skip,
};

/**
 * DOMAIN-CAP-REVIEW-1: lib/logic/explain.js limitWaitLine for this round, or null. `limited`: the round's LOAD line was
 * printed, so the load is measured again for the free slots. Git and the triage are read only when a line would come.
 */
function limitHeldLine(queue, { limited, now, reads }) {
  try {
    const io = { L, now, load: limited ? reads.load() : null, usage: reads.usage(queue), cursor: reads.cursor() };
    const line = (more) => require('./lib/logic/explain.js').limitWaitLine(queue, { ...io, ...more });
    if (!line()) return null;
    const uncommitted = reads.uncommitted();
    return line({ uncommitted, skip: reads.skip(queue, { now, uncommitted }) });
  } catch {
    return null; // error-ignored: a hint only; the round goes on without it
  }
}

/**
 * LG-1: the how-to-change lines for one fill or pulse round (lib/limitHint.js), after the round's own LOAD line
 * (`printed`, which already carries the memory commands when the memory limit cut slots): the maxConcurrent line when
 * every slot is taken while a ready task waits, the task a limit holds while a slot is free, and the over-time hint when a ceiling held work back in K of the last
 * N rounds (the time log of the last window). Each ceiling's commands once per round. Never throws.
 * @param {{ queue: object, printed?: string|null, now?: number, reads?: typeof HELD_READS }} x
 * @returns {string[]}
 */
export function roundHintLines({ queue, printed = null, now = Date.now(), reads = HELD_READS }) {
  const out = [];
  try {
    const done = [];
    if (LH().hasChangeLines(printed)) done.push('memory');
    if (slotsFullNow(queue)) out.push(...LH().fullLines(L.spaceUse(queue).limits.maxConcurrent));
    const held = limitHeldLine(queue, { limited: Boolean(printed), now, reads });
    if (held) out.push(held);
    const from = now - LH().DEFAULTS.windowMin * 60_000;
    // AUD-B1-4: the hint counts only rows inside the window (lib/limitHint.js lastInWindow), so no margin: the current
    // file is read from its end back to the window's start, not whole (about 90 ms per fill on a 7 MB log).
    const rows = TK.readRows(require('./lib/timeLogArchive.js').readText(TIME_LOG, { from, margin: 0 }));
    const queueOwn = L.allSlotsFreeMemoryFor(queue) !== undefined;
    const hint = LH().overTimeHint(rows, { now, printed: done, queueOwn });
    if (hint) out.push(...hint.lines);
    return out;
  } catch {
    return out; // never let the hint stop a command; without a time log yet the lines before the over-time hint stand
  }
}

/**
 * The queue session's start and end (AW-5, lib/eventRows.js queueSessionStep): kind 'active' from start and fill,
 * 'quiet' from a SILENT pulse-check. Writes the row and the small state file (QUEUE_SESSION_FILE) only when the step
 * says so. Fail open, like every row here.
 */
export function logQueueSession({ kind, command = null, queue }) {
  try {
    const file = path.join(FOLDER, ER().QUEUE_SESSION_FILE);
    let prev = null;
    try {
      prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      prev = null; // no file yet, or a broken one: no open session
    }
    const running = (queue?.tasks ?? []).filter((o) => o.status === 'running').length;
    const { row, next } = ER().queueSessionStep(prev, { kind, command, running });
    if (!row) return;
    fs.writeFileSync(file, `${JSON.stringify(next)}\n`);
    logEvent(row);
  } catch {
    // error-ignored: measurement only
  }
}

/** The file that remembers the newest push entry seen (ms) and its tips, so each push is logged once. */
const PUSH_SEEN = path.join(FOLDER, 'push-seen.json');
/** A first run (no state yet) logs the pushes in the reflog from this far back, at most PUSH_BACKFILL_MAX. */
const PUSH_BACKFILL_MS = 28 * 86_400_000;
const PUSH_BACKFILL_MAX = 100;

/**
 * Logs the pushes of the base branch made since the last check (lib/eventRows.js pushesFromReflog: the reflog of
 * refs/remotes/<remote>/<base>, entries "update by push"). One git call when nothing is new; per new push the batch
 * (pushBatch.readBatch on from..tip) and the base health of the pushed tip. Returns the number logged.
 */
export function detectPushes({ now = Date.now() } = {}) {
  try {
    const ref = `refs/remotes/${REMOTE}/${BASE}`;
    const out = gitRead(['reflog', 'show', '--date=unix', `--format=${ER().REFLOG_FORMAT}`, ref, '--']);
    if (out == null) return 0;
    let seen = null;
    try {
      seen = JSON.parse(fs.readFileSync(PUSH_SEEN, 'utf8'));
    } catch {
      seen = null;
    }
    // The reflog has whole seconds, so the state is the newest push entry's time and the tips at that second (not the
    // time of the check): a push in the same second as the last check is still found, and none is logged twice.
    const entries = ER().parseReflog(out);
    const known = Number.isFinite(seen?.last);
    const since = known ? seen.last : now - PUSH_BACKFILL_MS;
    const tipsAt = new Set(known && Array.isArray(seen.tips) ? seen.tips : []);
    let pushes = ER().pushesFromReflog(entries, { since: since - 1 }).filter((p) => !(p.time === since && tipsAt.has(p.tip)));
    if (!known) pushes = pushes.slice(-PUSH_BACKFILL_MAX);
    const byPush = entries.filter((e) => /^update by push/.test(e.subject));
    const newest = Math.max(known ? seen.last : since, ...byPush.map((e) => e.time));
    const tips = byPush.filter((e) => e.time === newest).map((e) => e.sha);
    if (known && newest === seen.last) for (const t of tipsAt) if (!tips.includes(t)) tips.push(t);
    // The state first: two fills at once then log a push at most twice (the readers deduplicate on tip + time).
    fs.mkdirSync(FOLDER, { recursive: true });
    require('./lib/store/fileBackend.js').writeText(
      PUSH_SEEN,
      JSON.stringify({ last: newest, tips, checked: new Date(now).toISOString() }) + '\n',
      { mkdir: false },
    );
    if (!pushes.length) return 0;
    const PB = require('./lib/pushBatch.js');
    const BH = require('./lib/baseHealth.js');
    const setup = PB.pushSetup(CONFIG);
    const state = BH.readState(path.join(FOLDER, 'base-health.json'));
    const rows = pushes.map((p) => {
      const batch = PB.readBatch(gitRead, { from: p.from, to: p.tip, prefix: CONFIG.branchPrefix });
      const health = BH.verdict(state, p.tip);
      const verdict = batch ? PB.batchVerdict({ batch, setup, health, now: p.time }).verdict : null;
      return ER().pushRow({
        time: p.time,
        detectedAt: now,
        remote: REMOTE,
        branch: BASE,
        from: p.from,
        tip: p.tip,
        batch,
        health,
        verdict,
      });
    });
    logEvent(rows);
    // SEAM-4: postPush runs asynchronously with a bounded timeout so detectPushes / fill never stall.
    const MH = require('./lib/mergeHooks.js');
    if (MH.hasHook(CONFIG, 'postPush')) {
      for (const row of rows) {
        const payload = MH.buildHookPayload({ step: 'postPush', baseBranch: BASE, from: row.from, tip: row.tip, root: MAIN_TREE });
        MH.runPostPushAsync(payload, CONFIG, { root: MAIN_TREE });
      }
    }
    return rows.length;
  } catch {
    return 0; // error-ignored: measurement only
  }
}

// The transcripts folder of the orchestrator's own sessions, from the host's adapter (HN-3a, form H:
// lib/eventStatistics.js hostTranscripts; Claude's lib/clients/claude/transcript.js when no host is recorded, and
// QUEUE_TRANSCRIPTS overrides, tests). A host without transcripts gets empty lists, never a Claude folder. cli/cost.mjs
// lists it for the turns report.
export const TR = require('./lib/eventStatistics.js').hostTranscripts();
export const TRANSCRIPTS = TR.transcriptsDir(MAIN_TREE);

/** The subagents each session started (lib/eventStatistics.js readAgentsBySession on the host's transcript folders). */
export function agentsBySession(sessionIds) {
  try {
    if (TR.none) return new Map(); // a host without transcripts: nothing subtracted
    return require('./lib/eventStatistics.js').readAgentsBySession(TRANSCRIPTS, sessionIds, { client: require('./lib/clients/index.js').currentHost() });
  } catch {
    return new Map(); // error-ignored: nothing subtracted
  }
}
