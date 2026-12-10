// =============================================================
// dialogAlert.js: one alert when a dialog in the main session has waited past notify.afterMin (AUTO-3).
//
// Why: on 09.12.2026 one approval dialog froze the queue for 4 h 20 min overnight and nobody knew. Claude Code's
// Notification hook fires once when a dialog opens (permission_prompt) and has a short timeout, so it
// cannot wait 5 minutes itself. hook-dialog-alert.mjs therefore saves the wait and starts one detached waiter, which
// polls (a file stat, no tokens), sends ONE alert per wait once the limit is passed, and writes one time log row per
// wait when it ends, so the board's Statistics can count dialog minutes per night.
//
// THE WAIT: one file per waited-on transcript, <dataFolder>/dialog-waits/<key>.json, { start, watch, kind, who,
// alertedAt }. `watch` is the transcript that moves when the dialog is answered: the waiting subagent's, else the main
// session's. The hook only creates a file (never overwrites, so a second prompt keeps the first start); only the
// waiter changes or removes one. A wait ends when its transcript is written after the start (plus SLACK_MS), when the
// session ends (an end marker <key>.end, written by the SessionEnd hook), or at maxMs (capped).
//
// THE ROW: { time, event: "dialog-wait", kind, who, start, end, minutes, alerted[, capped] }. Never a path, a session
// id, a tool argument or the prompt text. THE ALERT: fixed words and minutes (alertText), nothing from the queue.
//
// Pure: every file, clock and channel access goes through the `io` object, so the tests run on a fake clock
// (lib/__tests__/dialogAlert.test.ts). Used by hook-dialog-alert.mjs.
// =============================================================
'use strict';

const crypto = require('node:crypto');

/** The notifications that mean a dialog waits on the owner. Not idle_prompt: that is a finished turn waiting for the
 *  next message, so it would alert every time the owner steps away (defaults review 10.12). */
const KINDS = Object.freeze(['permission_prompt']);
/** notify.afterMin when unset or invalid, and its bounds (one day at most). */
const DEFAULT_AFTER_MIN = 5;
const MAX_AFTER_MIN = 1440;
/** A transcript written this soon after the start does not count as an answer (the prompt's own flush). */
const SLACK_MS = 1500;
/** How often the waiter looks (a stat per wait). */
const POLL_MS = 15_000;
/** A wait nobody closes ends here (a session closed with the dialog open): the row says capped. */
const MAX_MS = 24 * 60 * 60 * 1000;
/** The row's event name. */
const EVENT = 'dialog-wait';

/**
 * The notify settings from the configuration, a bad value replaced by its default.
 * @param {object} cfg the configuration (config())
 * @returns {{ enabled: boolean, afterMs: number, command: string[]|null }}
 */
function settings(cfg) {
  const n = cfg && typeof cfg.notify === 'object' && cfg.notify !== null ? cfg.notify : {};
  const min = typeof n.afterMin === 'number' && Number.isFinite(n.afterMin) && n.afterMin > 0 ? Math.min(n.afterMin, MAX_AFTER_MIN) : DEFAULT_AFTER_MIN;
  const command =
    Array.isArray(n.command) && n.command.length > 0 && n.command.every((x) => typeof x === 'string' && x.length > 0) ? [...n.command] : null;
  return { enabled: n.enabled !== false, afterMs: Math.round(min * 60_000), command };
}

/** The file name of a wait: a short hash of the watched transcript, so no path is in a name. */
function waitKey(file) {
  return crypto.createHash('sha1').update(String(file)).digest('hex').slice(0, 16);
}

/**
 * Saves a wait for a dialog notification. Only creates: a wait already open on the same transcript keeps its start.
 * @param {{ create: Function, now: Function }} io
 * @param {{ notification?: string }} input the hook input (core names)
 * @param {{ watch: string, who: 'main'|'agent' }} where the transcript that moves when the dialog is answered
 * @returns {boolean} true when a new wait was saved
 */
function startWait(io, input, { watch, who }) {
  const kind = input?.notification;
  if (!KINDS.includes(kind) || typeof watch !== 'string' || !watch) return false;
  return io.create(waitKey(watch), { start: io.now(), watch, kind, who: who === 'agent' ? 'agent' : 'main', alertedAt: null }) === true;
}

/**
 * What to do now with the open waits: which ones ended (and when) and which ones need the alert.
 * @param {{ key: string, wait: object }[]} waits
 * @param {{ now: number, afterMs: number, maxMs: number, mtimeOf: (f: string) => number|null, endOf: (k: string) => number|null }} o
 * @returns {{ end: { key: string, wait: object, endMs: number, capped: boolean }[], alert: { key: string, wait: object }[] }}
 */
function tick(waits, { now, afterMs, maxMs = MAX_MS, mtimeOf, endOf }) {
  const end = [];
  const alert = [];
  for (const { key, wait } of waits) {
    const start = Number(wait?.start);
    if (!Number.isFinite(start)) {
      end.push({ key, wait, endMs: now, capped: true, broken: true });
      continue;
    }
    const marker = endOf(key);
    const mtime = mtimeOf(wait.watch);
    let endMs = null;
    if (Number.isFinite(marker)) endMs = marker;
    else if (Number.isFinite(mtime) && mtime > start + SLACK_MS) endMs = mtime;
    if (endMs !== null) end.push({ key, wait, endMs: Math.max(endMs, start), capped: false });
    else if (now - start >= maxMs) end.push({ key, wait, endMs: start + maxMs, capped: true });
    else if (!wait.alertedAt && now - start >= afterMs) alert.push({ key, wait });
  }
  return { end, alert };
}

/** Whole minutes, at least 0. */
const minutesOf = (ms) => Math.max(0, Math.round(ms / 60_000));

/** The alert's text: fixed words and the minutes, never a task, a path or the project. */
function alertText(minutes) {
  const list = [].concat(minutes).map((m) => Math.max(0, Math.round(Number(m) || 0)));
  if (list.length <= 1) return `Ravenseat: a dialog in Claude Code has waited ${list[0] ?? 0} min for you.`;
  return `Ravenseat: ${list.length} dialogs in Claude Code are waiting for you, the oldest for ${Math.max(...list)} min.`;
}

/** The time log row for an ended wait. */
function endRow(wait, endMs, { capped = false, alerted = false } = {}) {
  const start = Number(wait.start);
  return {
    time: new Date(endMs).toISOString(),
    event: EVENT,
    kind: KINDS.includes(wait.kind) ? wait.kind : 'permission_prompt',
    who: wait.who === 'agent' ? 'agent' : 'main',
    start: new Date(start).toISOString(),
    end: new Date(endMs).toISOString(),
    minutes: minutesOf(endMs - start),
    alerted,
    ...(capped ? { capped: true } : {}),
  };
}

/**
 * The waiter: polls until no wait is open. Each round ends the waits that closed (one row each, then the file goes)
 * and sends one alert for all waits that passed the limit since the last round. A failing channel still marks them
 * alerted, so a broken command never repeats every 15 seconds.
 * @param {{ now, sleep, list, markAlerted, remove, mtimeOf, endOf, appendRow, send }} io
 * @param {{ afterMs: number, pollMs?: number, maxMs?: number }} o
 * @returns {Promise<number>} the number of alerts sent
 */
async function runWaiter(io, { afterMs, pollMs = POLL_MS, maxMs = MAX_MS }) {
  let sent = 0;
  // A hard stop well past maxMs, so a store that never empties cannot keep the process forever.
  const rounds = Math.ceil(maxMs / pollMs) + 10;
  for (let i = 0; i < rounds; i += 1) {
    const open = io.list();
    if (!open.length) break;
    const now = io.now();
    const { end, alert } = tick(open, { now, afterMs, maxMs, mtimeOf: io.mtimeOf, endOf: io.endOf });
    for (const e of end) {
      if (!e.broken) io.appendRow(endRow(e.wait, e.endMs, { capped: e.capped, alerted: Boolean(e.wait.alertedAt) }));
      io.remove(e.key);
    }
    if (alert.length) {
      try {
        await io.send(alertText(alert.map((a) => minutesOf(now - Number(a.wait.start)))));
        sent += 1;
      } catch {
        /* the channel failed: still marked, so it is not retried every round */
      }
      for (const a of alert) io.markAlerted(a.key, now);
    }
    if (end.length === open.length) break;
    await io.sleep(pollMs);
  }
  return sent;
}

module.exports = { KINDS, DEFAULT_AFTER_MIN, SLACK_MS, POLL_MS, MAX_MS, EVENT, settings, waitKey, startWait, tick, alertText, endRow, runWaiter };
