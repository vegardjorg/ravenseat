// =============================================================
// gateQueueView.js: who holds a slot of the machine queue (lib/gateQueue.js) and who waits, for `ravenseat doctor` and
// `ravenseat pulse-check` (roadmap 0s V12).
//
// Why: a run waiting for a slot printed one line to itself, but nobody else could see the queue. When a track looked stuck
// at night, the orchestrator could not tell "waits for a slot" from "hangs". This reads the same folder the queue uses and
// names each live holder (slot, what it runs, pid, age, last heartbeat) and each live waiter in the order they are served.
//
// Display only, and so no setting: it reads, it never removes a ticket or takes a slot over (readLine prune false), it
// never changes an exit code, and doctor shows it as INFO (never WARN or FAIL). Nothing is shown when nothing is held or
// waited for, or when the queue is off.
//
// Pure apart from snapshot(), which reads the folder. Tested in lib/__tests__/gateQueueView.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const GQ = require('./gateQueue.js');
const { pidAlive } = require('./mergeLock.js');

/** How much of a heavy command a line shows (the command is the agent's own text; a line stays a line). */
const COMMAND_CHARS = 60;

const minutes = (ms) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms / 60_000)) : null);
const seconds = (ms) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null);

/**
 * The live holders and waiters of the queue at `root`. Never throws: a folder that cannot be read is an empty queue.
 * @param {{ root: string, slots: number, now?: number, alive?: (pid: number) => boolean, agingMin?: number }} x
 * @returns {{ holders: object[], waiters: object[] }}
 */
function snapshot({ root, slots, now = Date.now(), alive = pidAlive, agingMin = GQ.DEFAULTS.agingMin }) {
  const holders = [];
  const count = Number.isInteger(slots) && slots >= 1 ? slots : 1;
  for (let i = 0; i < count; i++) {
    const seen = GQ.readSlot(path.join(root, `slot-${i}`));
    if (seen.missing || !seen.holder) continue;
    if (GQ.staleReason(seen.holder, { now, alive, mtimeMs: seen.mtimeMs })) continue;
    const h = seen.holder;
    const progress = GQ.readProgress(path.join(root, `slot-${i}`));
    holders.push({
      slot: i + 1,
      pid: h.pid,
      project: h.project,
      kind: h.kind,
      track: h.track,
      merge: h.merge === true,
      command: h.command,
      ageMin: minutes(now - Date.parse(h.started ?? '')),
      beatAgoSec: Number(h.staleSec) > 0 ? Math.max(0, Math.round((now - seen.mtimeMs) / 1000)) : null,
      stuck: GQ.stuckReason(h, progress, { now }),
      // TOKEN-6: the exact age and the command the holder runs now (progress.json, secrets removed), for `ravenseat
      // status --gates` (lib/statusView.js): planned versus actually running test level.
      ageSec: seconds(now - Date.parse(h.started ?? '')),
      running: typeof progress?.command === 'string' ? progress.command : null,
    });
  }
  let tickets = [];
  try {
    if (fs.existsSync(path.join(root, 'waiting'))) tickets = GQ.readLine(root, { now, alive, prune: false });
  } catch {
    tickets = [];
  }
  const waiters = GQ.orderWaiters(tickets, { now, agingMs: agingMin * 60_000 }).map((t, k) => ({
    position: k + 1,
    pid: t.pid,
    project: t.project,
    kind: t.kind,
    track: t.track,
    command: t.command,
    class: t.class,
    merge: t.merge === true,
    waitMin: minutes(now - Date.parse(t.arrived ?? '')),
    waitSec: seconds(now - Date.parse(t.arrived ?? '')),
  }));
  return { holders, waiters };
}

/** What a holder or waiter runs: "full gates of demo (A-1)", or for `ravenseat heavy` "heavy `npm test` of demo". */
function what(x) {
  const cmd = String(x.command ?? '').replace(/\s+/g, ' ').trim();
  const shown = cmd.length > COMMAND_CHARS ? `${cmd.slice(0, COMMAND_CHARS)}…` : cmd;
  const run = x.kind === 'heavy' ? (shown ? `heavy \`${shown}\`` : 'heavy') : `${x.kind ?? '?'} gates`;
  return `${run} of ${x.project ?? '?'}${x.track ? ` (${x.track})` : ''}`;
}

function holderText(h) {
  const beat = h.beatAgoSec != null ? `, heartbeat ${h.beatAgoSec} s ago` : '';
  return `slot ${h.slot}: ${what(h)}, pid ${h.pid ?? '?'}, ${h.ageMin ?? '?'} min${beat}${h.stuck ? `; ${h.stuck} (the orchestrator decides; nothing is stopped)` : ''}`;
}

function waiterText(w) {
  return `${w.position}. ${w.class ?? '?'} ${what(w)}, pid ${w.pid ?? '?'}, ${w.waitMin ?? '?'} min`;
}

/** The text both views use: the holders, then the waiters in order. null when there is nothing to show. */
function summary(snap, { slots = 1 } = {}) {
  const holders = snap?.holders ?? [];
  const waiters = snap?.waiters ?? [];
  if (!holders.length && !waiters.length) return null;
  const held = holders.length ? holders.map(holderText).join('; ') : `no slot held (${slots} at a time)`;
  const wait = waiters.length ? `waiting: ${waiters.map(waiterText).join('; ')}` : 'nobody waiting';
  return { held, wait, waiting: waiters.length };
}

/**
 * The doctor row: one INFO row with who holds and who waits, or none (nothing held or waited for, the queue off).
 * @param {{ holders: object[], waiters: object[] }} snap snapshot()
 * @param {{ enabled: boolean, slots: number }} o
 */
function doctorRows(snap, { enabled, slots = 1 } = {}) {
  if (!enabled) return [];
  const s = summary(snap, { slots });
  if (!s) return [];
  return [
    {
      status: 'INFO',
      name: 'gatequeue',
      message: `machine queue (${slots} slot${slots === 1 ? '' : 's'}): ${s.held}; ${s.wait}`,
      fix: 'display only; a slot whose process is gone or whose heartbeat stopped is taken over by the next run',
    },
  ];
}

/** A run in the evidence lock's part: "merge quick gates of demo (A-1)" (the merge's gate run says so). */
function lockWhat(x) {
  return `${x.merge ? 'merge ' : ''}${what(x)}`;
}

/**
 * EVLOCK-FAIR-1: the evidence lock's part of the GATE QUEUE line (machineSnapshot's `lock`): who holds it and who waits
 * for it in the order they are served (a merge first, then by arrival), with task, kind and wait time. null when
 * nobody waits for it (a lock held for a moment with nobody behind it is no news).
 */
function lockText(lock) {
  const waiters = lock?.waiters ?? [];
  if (!waiters.length) return null;
  const h = (lock.holders ?? [])[0];
  const held = h ? `held by ${lockWhat(h)}, pid ${h.pid ?? '?'}, ${h.ageMin ?? '?'} min` : 'free, the first in line takes it next';
  const line = waiters.map((w) => `${w.position}. ${lockWhat(w)}, pid ${w.pid ?? '?'}, ${w.waitMin ?? '?'} min`).join('; ');
  return `evidence lock: ${held}; ${waiters.length} waiting for it (${line})`;
}

/**
 * EVLOCK-FAIR-1: what the STUCK line of a quiet run adds when that run (by task) waits for the evidence lock: the lock
 * and its holder. null when the task has no ticket in the lock's line. Pure.
 */
function lockWaitText(lock, track) {
  if (!track) return null;
  const w = (lock?.waiters ?? []).find((x) => x.track === track);
  if (!w) return null;
  const h = (lock.holders ?? [])[0];
  const held = h ? `held by ${lockWhat(h)}, pid ${h.pid ?? '?'}` : 'free, taken next by a run ahead in line';
  return `it waits for the evidence lock of this project (${held}; place ${w.position} in line)`;
}

/** The pulse check's one line, or null. Never an ACTION: waiting for a slot is the queue working. */
function pulseLine(snap, { slots = 1 } = {}) {
  const s = summary(snap, { slots });
  const lock = lockText(snap?.lock);
  if (!s && !lock) return null;
  const held = s?.held ?? `no slot held (${slots} at a time)`;
  const waiting = s?.waiting ?? 0;
  const wait = s?.wait ?? 'waiting: ';
  return `GATE QUEUE: ${held}; ${waiting} waiting${waiting ? ` (${wait.replace(/^waiting: /, '')})` : ''}${lock ? `; ${lock}` : ''}.`;
}

module.exports = { COMMAND_CHARS, snapshot, summary, doctorRows, pulseLine, lockText, lockWaitText };
