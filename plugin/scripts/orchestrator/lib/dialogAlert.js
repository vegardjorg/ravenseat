// =============================================================
// dialogAlert.js: one alert when a dialog in the main session has waited past notify.afterMin (AUTO-3).
//
// Why: on 09.12.2026 one approval dialog froze the queue for 4 h 20 min overnight and nobody knew. Claude Code's
// Notification hook fires once when a dialog opens (permission_prompt) and has a short timeout, so it
// cannot wait 5 minutes itself. hook-dialog-alert.mjs therefore saves the wait and starts one detached waiter, which
// polls (a file stat, no tokens), sends ONE alert per wait once the limit is passed, and writes one time log row per
// wait when it ends, so the board's Statistics can count dialog minutes per night.
//
// THE WAIT: one file per dialog, <dataFolder>/dialog-waits/<key>.json, { start, watch, kind, who, calls, message, from,
// alertedAt }. `watch` is the transcript that moves when the dialog is answered: the waiting subagent's, else the main
// session's; `calls` the tool calls in it that had no result when the dialog opened, `message` the model turn they came
// in and `from` the transcript's size then. The hook only creates a file (never overwrites, so a second prompt for the
// same calls keeps the first start); only the waiter changes or removes one.
//
// THE END: when every one of `calls` has its result in the transcript, or the turn they came in is over (answeredAt).
// Not when the file is only written: a background message queued for the main session is a row too, and it silenced the
// alert while the dialog stood open (22.12). The notification does not say which call asked, so all open ones must be
// answered; and nothing is written when the owner says yes, only when the call is done, so an approved command that runs
// past the limit still gives its one alert. With no call known (transcript not readable, dialog not traced) nothing
// says answered: one alert, then the next write ends the wait. Also: the session ends (an end marker <key>.end, written
// by the SessionEnd hook), or maxMs (capped).
//
// THE ROW: { time, event: "dialog-wait", kind, who, start, end, minutes, alerted[, capped] }. Never a path, a session
// id, a tool argument or the prompt text. THE ALERT: fixed words and minutes (alertText), nothing from the queue.
//
// Pure: every file, clock and channel access goes through the `io` object, so the tests run on a fake clock
// (lib/__tests__/dialogAlert.test.ts, lib/__tests__/dialogAlertRace.test.ts). Used by hook-dialog-alert.mjs.
// =============================================================
'use strict';

const crypto = require('node:crypto');

/** The notifications that mean a dialog waits on the owner. Not idle_prompt: that is a finished turn waiting for the
 *  next message, so it would alert every time the owner steps away (defaults review 10.12). */
const KINDS = Object.freeze(['permission_prompt']);
/** notify.afterMin when unset or invalid, and its bounds (one day at most). */
const DEFAULT_AFTER_MIN = 5;
const MAX_AFTER_MIN = 1440;
/** How often the waiter looks (a read of what each transcript got since its dialog opened). */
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

/** The transcript rows in `text` as the client's events, a cut or broken line left out. [] for a client without entries. */
function events(text, client = require('./clients/hookSurface.js').hookClient()) {
  const E = client?.entries;
  if (!E) return [];
  return String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).map((l) => E.parse(l)).filter((j) => j !== undefined).map((j) => E.entry(j));
}

/** Is the turn over with this row (the turn's closing row, or a subagent's handback)? No dialog of it is open then. */
const turnOver = (ev) => (ev.kind === 'system' && ev.subtype === 'turn_duration') || Boolean(ev.handback);

/**
 * The tool calls at the end of a transcript that have no result yet, all of the last model turn: `calls` their ids,
 * `message` that turn's id. The model gets no new turn before every call of the last one has a result, so an older open
 * call was interrupted.
 * @param {string} text the end of the transcript
 * @param {{ client?: object }} [o] the adapter (default: the hook's client)
 * @returns {{ calls: string[], message: string|null }}
 */
function openCalls(text, { client } = {}) {
  const open = new Set();
  let message = null;
  for (const ev of events(text, client)) {
    if (turnOver(ev) || (ev.kind === 'assistant' && ev.messageId && ev.messageId !== message)) open.clear();
    if (ev.kind === 'assistant' && ev.messageId) message = ev.messageId;
    for (const p of ev.parts ?? []) {
      if (p.kind === 'tool' && p.id && !p.handback) open.add(p.id);
      else if (p.kind === 'result') open.delete(p.id);
    }
  }
  return { calls: [...open], message: open.size ? message : null };
}

/**
 * When the wait's dialog was answered, read from what its transcript got since (`text`): the row that gave the last of
 * its calls a result, or the first row that shows their turn is over. Null: still open, or not known.
 * @param {string|null} text @param {object} wait @param {{ client?: object, now?: number }} [o] now: for a row without a time
 * @returns {number|null}
 */
function answeredAt(text, wait, { client, now = Date.now() } = {}) {
  if (typeof text !== 'string' || !Array.isArray(wait?.calls) || !wait.calls.length) return null;
  const open = new Set(wait.calls);
  for (const ev of events(text, client)) {
    for (const p of ev.parts ?? []) if (p.kind === 'result') open.delete(p.id);
    const later = ev.kind === 'assistant' && ev.messageId && wait.message && ev.messageId !== wait.message;
    if (!open.size || later || turnOver(ev)) return ev.at ?? now;
  }
  return null;
}

/**
 * Saves a wait for a dialog notification. Only creates: a wait already open for the same calls keeps its start. A wait
 * still on file for other calls of the transcript (answered, but the waiter has not looked yet) never hides a new dialog.
 * @param {{ create: Function, now: Function, list: Function }} io
 * @param {{ notification?: string }} input the hook input (core names)
 * @param {{ watch: string, who: 'main'|'agent', calls?: string[], message?: string|null, from?: number }} where the
 *   transcript that moves when the dialog is answered, its open calls (openCalls) and its size
 * @returns {boolean} true when a new wait was saved
 */
function startWait(io, input, { watch, who, calls = [], message = null, from = 0 }) {
  const kind = input?.notification;
  if (!KINDS.includes(kind) || typeof watch !== 'string' || !watch) return false;
  const wait = { start: io.now(), watch, kind, who: who === 'agent' ? 'agent' : 'main', calls, message, from, alertedAt: null };
  if (io.create(waitKey(watch), wait) === true) return true;
  if (!calls.length || io.list().some((x) => x.wait?.watch === watch && x.wait.calls?.some?.((c) => calls.includes(c)))) return false;
  return io.create(waitKey(`${watch}\n${calls[0]}`), wait) === true;
}

/**
 * What to do now with the open waits: which ones ended (and when) and which ones need the alert.
 * @param {{ key: string, wait: object }[]} waits
 * @param {{ now: number, afterMs: number, maxMs: number, mtimeOf: (f: string) => number|null, endOf: (k: string) => number|null,
 *   readFrom: (f: string, from: number) => string|null, client?: object }} o readFrom: the transcript's text from a
 *   position on, null when it cannot be read (the wait then stays open)
 * @returns {{ end: { key: string, wait: object, endMs: number, capped: boolean }[], alert: { key: string, wait: object }[] }}
 */
function tick(waits, { now, afterMs, maxMs = MAX_MS, mtimeOf, endOf, readFrom, client }) {
  const end = [];
  const alert = [];
  for (const { key, wait } of waits) {
    const start = Number(wait?.start);
    if (!Number.isFinite(start)) {
      end.push({ key, wait, endMs: now, capped: true, broken: true });
      continue;
    }
    // A second wait on a transcript has its own key; the marker of a finished subagent is under the transcript's.
    const marker = Math.max(endOf(key) ?? 0, endOf(waitKey(wait.watch)) ?? 0);
    let endMs = null;
    // A marker older than the start was left by an earlier wait on the same transcript: it says nothing about this one.
    if (Number.isFinite(marker) && marker >= start) endMs = marker;
    else if (wait.calls?.length) endMs = answeredAt(readFrom(wait.watch, Number(wait.from) || 0), wait, { client, now });
    else if (wait.alertedAt) {
      // No call known: its one alert is out, so the next write ends it, and it does not stand in a later dialog's way.
      const mtime = mtimeOf(wait.watch);
      if (Number.isFinite(mtime) && mtime > wait.alertedAt) endMs = mtime;
    }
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
 * @param {{ now, sleep, list, markAlerted, remove, mtimeOf, endOf, readFrom, appendRow, send }} io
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
    const { end, alert } = tick(open, { now, afterMs, maxMs, mtimeOf: io.mtimeOf, endOf: io.endOf, readFrom: io.readFrom });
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

/** How many times one waiter takes the lock back after a wait came in while it let go (RV-AUTO3). Bounded, so a
 *  wait file that can never be removed cannot keep the process alive forever. */
const MAX_PASSES = 4;

/**
 * The waiter's whole life (RV-AUTO3): runWaiter, then let go of the lock and look once more. A hook that saved a wait
 * after the waiter's last empty look but before the lock went saw a live lock and started no waiter; the look after
 * letting go finds that wait and takes the lock back. A wait saved after that look meets no lock, so its hook starts
 * a waiter itself. The same look picks up a wait left open when runWaiter stopped at its round cap.
 * @param {{ list, release: () => void, acquire: () => boolean }} io runWaiter's io plus the lock: release removes the
 *   lock when it is this waiter's, acquire takes it (false when another live waiter holds it)
 * @param {{ afterMs: number, pollMs?: number, maxMs?: number }} o runWaiter's options
 * @param {{ passes?: number }} [limits]
 * @returns {Promise<number>} the number of alerts sent
 */
async function serve(io, o, { passes = MAX_PASSES } = {}) {
  let sent = 0;
  for (let i = 0; i < passes; i += 1) {
    sent += await runWaiter(io, o);
    io.release();
    if (i === passes - 1 || !io.list().length) break;
    if (!io.acquire()) break; // another waiter took over
  }
  return sent;
}

/**
 * The transcript that moves when this dialog is answered: the waiting subagent's, else the main session's.
 * RV-AUTO3: a main-session guard ask in the last seconds with the main session's own call open makes the prompt the
 * main session's, whatever the running agents have open; the same rule as hook-approval-wait.mjs (PL-FINDING-9).
 * @param {{ transcript?: string, notification?: string }} input the hook input (core names)
 * @param {{ subagentDir, mainSessionPending, recentMainGuardAsk: () => boolean, waitingAgents, promptWaits,
 *   agentFile: (dir: string, agentId: string) => string, exists: (f: string) => boolean }} aw lib/approvalWait.js and
 *   the file checks, injected so this stays pure
 * @returns {{ watch: string, who: 'main'|'agent' }}
 */
function watchedFile(input, aw) {
  const main = input?.transcript;
  const mainOnly = { watch: main, who: 'main' };
  if (input?.notification !== 'permission_prompt') return mainOnly;
  const dir = aw.subagentDir(main);
  if (!dir) return mainOnly;
  const pending = aw.mainSessionPending(main);
  if (pending && aw.recentMainGuardAsk()) return mainOnly;
  const found = aw.promptWaits(aw.waitingAgents(dir), pending);
  if (!found.length) return mainOnly;
  const file = aw.agentFile(dir, found[0].agent_id);
  return aw.exists(file) ? { watch: file, who: 'agent' } : mainOnly;
}

/**
 * Closes an open subagent dialog wait by writing `<key>.end` when `<key>.json` exists for `transcriptPath`.
 * Called from hook-time.mjs on SubagentStop so a finished subagent's dialog wait closes immediately instead of waiting
 * until parent SessionEnd (RESILIENCE-CLEANUP-1).
 * @param {string} dir the dialog-waits folder
 * @param {string} transcriptPath the subagent transcript path
 * @param {{ now?: number, fsMod?: typeof import('node:fs'), pathMod?: typeof import('node:path') }} [o]
 * @returns {boolean} true when an end marker was written
 */
function endSubagentWait(dir, transcriptPath, { now = Date.now(), fsMod = require('node:fs'), pathMod = require('node:path'), platform = process.platform } = {}) {
  if (typeof dir !== 'string' || !dir || typeof transcriptPath !== 'string' || !transcriptPath) return false;
  const norm = (p) => {
    const s = String(p ?? '').replace(/\\/g, '/').replace(/\/+/g, '/');
    return platform === 'win32' ? s.toLowerCase() : s;
  };
  const candidates = [transcriptPath];
  if (typeof pathMod.normalize === 'function') {
    const n = pathMod.normalize(transcriptPath);
    if (n !== transcriptPath) candidates.push(n);
  }
  for (const cand of candidates) {
    const key = waitKey(cand);
    if (fsMod.existsSync(pathMod.join(dir, `${key}.json`))) {
      fsMod.writeFileSync(pathMod.join(dir, `${key}.end`), String(now));
      return true;
    }
  }
  // Fallback for Windows slash/casing differences between hook payload and saved wait.watch path.
  if (typeof fsMod.readdirSync === 'function' && typeof fsMod.readFileSync === 'function') {
    const want = norm(transcriptPath);
    let names = [];
    try {
      names = fsMod.readdirSync(dir);
    } catch {
      return false;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const w = JSON.parse(fsMod.readFileSync(pathMod.join(dir, name), 'utf8'));
        if (w?.watch && norm(w.watch) === want) {
          fsMod.writeFileSync(pathMod.join(dir, `${name.slice(0, -5)}.end`), String(now));
          return true;
        }
      } catch {
        // skip unreadable wait file
      }
    }
  }
  return false;
}

module.exports = {
  KINDS,
  DEFAULT_AFTER_MIN,
  POLL_MS,
  MAX_MS,
  MAX_PASSES,
  EVENT,
  settings,
  waitKey,
  openCalls,
  answeredAt,
  startWait,
  tick,
  alertText,
  endRow,
  runWaiter,
  serve,
  watchedFile,
  endSubagentWait,
};
