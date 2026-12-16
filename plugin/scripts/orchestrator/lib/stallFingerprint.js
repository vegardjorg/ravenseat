// =============================================================
// stallFingerprint.js: the queue's stall counter (STALL-WAKE-1, owner 16.12: "stable reliability > brittle fancy").
//
// Why: "a slot is free and nothing starts" lived only in the orchestrator's pulse prompt. On 16.12 13 tasks waited
// behind delivered tasks and a task sat "running" with no agent; it was found by hand.
//
// How: pulse-check reduces the queue's moving parts to one fingerprint (a hash of the active tasks with status and
// branch head, the running background runs, the free run slots, the waiting tasks that could start and the open owner
// questions) and keeps it with its first-seen time in <dataFolder>/stall-fingerprint.json. When the fingerprint has
// not changed for stall.minutes (default 20, floor 10, `off` or 0 turns it off) AND there is work that could run (a free
// slot plus a startable task, a delivery nobody received, a task ready to merge, a running task with no live agent),
// pulse-check prints one item `STALL <n> min: ...` (so exit 13). Owner-only waits and an empty queue are no work.
// `ravenseat idle-ok --reason "<why>"` (cli/idleOk.mjs) marks the stored fingerprint as a correct idle: no STALL line
// until the fingerprint changes. Each mark is one row in <dataFolder>/stall-idle-ok.log.jsonl.
// No new process, no scheduler: the existing pulse is the clock.
//
// Pure: no file, clock, git or process access here (cli/pulseCheck.mjs and cli/idleOk.mjs do the IO).
// Tests: tests/orchestrator/lib/__tests__/stallFingerprint.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');

/** The counter's memory in the data folder: { fp, since, idle: { fp, reason, at } | null }. */
const STATE_FILE = 'stall-fingerprint.json';
/** One JSON row per idle-ok mark: { at, fp, reason, by }. */
const IDLE_LOG = 'stall-idle-ok.log.jsonl';
/** stall.minutes when it is not set. */
const DEFAULT_MIN = 20;
/** The lowest stall.minutes: a smaller value reads as this. */
const FLOOR_MIN = 10;
/** At most this many blocker lines on a STALL line, and this many "could run" reasons. */
const MAX_BLOCKERS = 5;
const MAX_WORK = 3;

/**
 * stall.minutes from the config: the limit in whole minutes, or null when it is off (`off`, `false`, `no`, 0).
 * Not set or unreadable: the default. Below the floor: the floor.
 * @param {object} config the merged queue config
 * @returns {number|null}
 */
function stallMinutes(config) {
  const v = config?.stall?.minutes;
  if (v == null || v === '') return DEFAULT_MIN;
  if (v === false) return null;
  const s = String(v).trim().toLowerCase();
  if (['off', 'false', 'no', '0'].includes(s)) return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return DEFAULT_MIN;
  return Math.max(FLOOR_MIN, Math.round(Number(s)));
}

const sortedStrings = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => String(x)))].sort();

/** KS-S30 (cicd-RV46 L2): the idle-ok log is rotated to `.1` (one older file kept) before it would pass this size. */
const IDLE_LOG_MAX_BYTES = 256 * 1024;

/**
 * The fingerprint of the queue's moving parts: the same facts in any order give the same hash; one changed field
 * gives another. KS-S30 (cicd-RV46 L1): `noAgent`, the active tasks with no live agent, is part of it, so an agent that
 * dies after an idle-ok mark (no commit, status unchanged) changes the fingerprint and the STALL counter speaks again.
 * An empty or missing list leaves the hash as it was before the field existed.
 * @param {{ active?: {id:string,status:string,head?:string|null}[], runs?: string[], slotsFree?: number,
 *   startable?: string[], ownerCalls?: string[], noAgent?: string[] }} facts
 * @returns {string} 16 hex characters
 */
function fingerprintOf(facts = {}) {
  const active = sortedStrings((facts.active ?? []).map((t) => `${t.id}|${t.status}|${t.head ?? '-'}`));
  const noAgent = sortedStrings(facts.noAgent);
  const canon = {
    active,
    runs: sortedStrings(facts.runs),
    slotsFree: Number.isFinite(Number(facts.slotsFree)) ? Number(facts.slotsFree) : 0,
    startable: sortedStrings(facts.startable),
    ownerCalls: sortedStrings(facts.ownerCalls),
    ...(noAgent.length ? { noAgent } : {}),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canon)).digest('hex').slice(0, 16);
}

/**
 * KS-S30 (cicd-RV46 L2): whether the idle-ok log is to be rotated before a row of `addBytes` is appended to a file of
 * `size` bytes (an empty file never is, so one oversized row is still written).
 */
function idleLogRotates(size, addBytes, maxBytes = IDLE_LOG_MAX_BYTES) {
  const s = Number(size);
  return Number.isFinite(s) && s > 0 && s + Number(addBytes || 0) > maxBytes;
}

/**
 * The counter's step on one pulse. A new fingerprint starts a new period (since = now, no idle mark) and is never due.
 * The same fingerprint is due once it has stood for `minutes`, unless it is off or idle-ok marked this fingerprint.
 * @param {{ fp: string, state: object|null, now: number, minutes: number|null }} o
 * @returns {{ state: object, changed: boolean, due: boolean, ageMin: number }}
 */
function stallDue({ fp, state, now, minutes }) {
  const same = state && typeof state === 'object' && state.fp === fp && Number.isFinite(Date.parse(state.since));
  if (!same) return { state: { fp, since: new Date(now).toISOString(), idle: null }, changed: true, due: false, ageMin: 0 };
  const ageMs = Math.max(0, now - Date.parse(state.since));
  const ageMin = Math.round(ageMs / 60_000);
  if (minutes == null) return { state, changed: false, due: false, ageMin };
  if (state.idle && state.idle.fp === fp) return { state, changed: false, due: false, ageMin };
  return { state, changed: false, due: ageMs >= minutes * 60_000, ageMin };
}

/**
 * The work that could run now, one short reason each; empty when only the owner can move things (or nothing waits).
 * @param {{ slotsFree?: number, startable?: string[], unreceived?: string[], ready?: string[], noAgent?: string[] }} f
 * @returns {string[]}
 */
function workFrom({ slotsFree = 0, startable = [], unreceived = [], ready = [], noAgent = [] } = {}) {
  const out = [];
  if (slotsFree > 0 && startable.length) out.push(`${startable.length} task(s) can start on ${slotsFree} free slot(s) (${startable.slice(0, 3).join(', ')})`);
  for (const id of sortedStrings(unreceived)) out.push(`${id} delivered, not received`);
  for (const id of sortedStrings(ready)) out.push(`${id} ready to merge`);
  for (const id of sortedStrings(noAgent)) out.push(`${id} running with no live agent`);
  return out;
}

/**
 * The one STALL line, or null when nothing could run.
 * @param {{ ageMin: number, work: string[], blockers?: string[], cli?: string }} o
 */
function stallLine({ ageMin, work, blockers = [], cli = 'ravenseat' }) {
  if (!Array.isArray(work) || !work.length) return null;
  const b = (blockers ?? []).filter(Boolean).slice(0, MAX_BLOCKERS);
  const could = work.slice(0, MAX_WORK).join('; ') + (work.length > MAX_WORK ? `; +${work.length - MAX_WORK} more` : '');
  return (
    `STALL ${ageMin} min: nothing moved; blockers: ${b.length ? b.join(' | ') : 'none named'}. Could run: ${could}. ` +
    `Next: ${cli} show --full; if this idle is correct: ${cli} idle-ok --reason "<why>". ` +
    `I flagged this by default (nothing moved for ${ageMin} min while work could run). ` +
    `To change it: ${cli} settings set stall.minutes <n> (off turns it off).`
  );
}

/**
 * idle-ok: the stored fingerprint marked as a correct idle. Error when there is no stored fingerprint yet or the
 * reason is empty.
 * @param {object|null} state
 * KS-S30 (cicd-RV46 L2): `by` names who made the mark (the session, else the process); it goes in the log row, cut to 80
 * characters.
 * @param {{ reason: string, now: number, by?: string|null }} o
 * @returns {{ state?: object, row?: object, error?: string }}
 */
function markIdle(state, { reason, now, by = null }) {
  const why = String(reason ?? '').replace(/\s+/g, ' ').trim();
  if (!why) return { error: '--reason "<why the idle is correct>" is required' };
  if (!state || typeof state !== 'object' || !state.fp) return { error: 'no fingerprint yet: run pulse-check first' };
  const at = new Date(now).toISOString();
  const idle = { fp: state.fp, reason: why.slice(0, 300), at };
  const who = String(by ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'unknown';
  return { state: { ...state, idle }, row: { at, fp: state.fp, reason: idle.reason, by: who } };
}

module.exports = {
  STATE_FILE,
  IDLE_LOG,
  IDLE_LOG_MAX_BYTES,
  idleLogRotates,
  DEFAULT_MIN,
  FLOOR_MIN,
  stallMinutes,
  fingerprintOf,
  stallDue,
  workFrom,
  stallLine,
  markIdle,
};
