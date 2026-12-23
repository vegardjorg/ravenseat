// =============================================================
// lib/pulseSaid.js: what `ravenseat pulse-check` has shown in full, so known CONFLICTS, INSPECTION and STUCK lines are
// said once and then only on change (TOKEN-5, the FR-57 principle of pulse-check-said.json extended to them).
//
// Why (token review 13.12): one INSPECTION line reached the model 93 times and CONFLICTS 106 times with 36 unique texts,
// about 35 % of all ACTION text, because a loop that runs only pulse-check never runs `orchestrator pulse`, which is
// what records them. Now each such line has a stable signature (not the raw text: times and wording change without a
// new decision):
//   CONFLICTS     the set of conflicts (each pair with its files, a pair's order ignored; each base conflict)
//   INSPECTION    the set of entry ids due for a proposal
//   STUCK <state> <id>   the state, the task and the level (line < off < again < failed), so a raised severity is new
// A line whose signature is the one shown last, in the same session, less than remindMin ago, is left out; the pulse
// says one line instead: `Unchanged: N conflicts, M inspections[, K stuck] ...`. Shown is not handled: the line comes
// back in full on any change, after remindMin (a lost receipt or a compaction the pulse cannot see), in a new session
// (the orchestrator marker's session name or bound session id), after forget() (a compaction hook may call it) and with
// --full. A signature no longer present is forgotten, so a conflict that returns is new. Every other line (RECEIVE, a
// block, an owner message, a new delivery, RUN ...) is never touched here.
// The memory is its own file, <dataFolder>/pulse-check-shown.json ({ epoch, shown: { <key>: { sig, at } } }), next to
// pulse-check-said.json: lib/pulseRuns.js rewrites that file with its runs only, which would drop these keys.
// Stores no agent text: keys are kinds, states and task ids, signatures are hashes, plus times.
//
// Used by: cli/pulseCheck.mjs. Tested in: lib/__tests__/pulseSaid.test.ts, __tests__/pulseHungFlow.test.ts.
// =============================================================

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SHOWN_FILE = 'pulse-check-shown.json';
/** Minutes after which an unchanged line is shown in full once more. */
const REMIND_MIN = 60;
const LEVELS = ['line', 'off', 'again', 'failed'];

const hash = (parts) => crypto.createHash('sha1').update([...parts].sort().join('\n')).digest('hex').slice(0, 16);

/** The level of a STUCK line from the sweep's wording (lib/stuckSweep.js act). */
function stuckLevel(text) {
  if (/The sweep tried and failed/.test(text)) return 'failed';
  if (/The sweep acted once already/.test(text)) return 'again';
  if (/Not fixed by itself/.test(text)) return 'off';
  return 'line';
}

/** One conflict part as a signature: a pair's two ids sorted, so `A x B` and `B x A` are one conflict. */
function conflictSig(part) {
  const m = /^PREDICTED CONFLICT (\S+) x (\S+): (.*)$/.exec(part.trim());
  if (!m) return part.trim();
  const [x, y] = [m[1], m[2]].sort();
  return `pair ${x} x ${y}: ${m[3]}`;
}

/**
 * What a pulse line is for this memory: { key, kind, sig, count } or null when it is not one of the three kinds.
 * `count` is how many conflicts, inspection entries or stuck states the line holds (for the Unchanged line).
 */
function describe(line) {
  const s = String(line ?? '');
  if (s.startsWith('CONFLICTS: ')) {
    const body = s.slice('CONFLICTS: '.length).replace(/\. Next: .*$/s, '');
    const parts = body.split('; ').filter((p) => p.trim());
    return { key: 'conflicts', kind: 'conflicts', sig: hash(parts.map(conflictSig)), count: parts.length };
  }
  // The ids are the last (...) before ". Next:" ("recurring failure(s)" has a parenthesis of its own).
  const ins = /^INSPECTION \d+ .*\(([^()]*)\)\.?\s*$/s.exec(s.split('. Next: ')[0]);
  if (ins) {
    const ids = ins[1].split(/,\s*/).filter(Boolean);
    return { key: 'inspections', kind: 'inspections', sig: hash(ids), count: ids.length };
  }
  const st = /^STUCK ([^:]+): (.*)$/s.exec(s);
  if (st) {
    const head = st[1].trim();
    return { key: `stuck ${head}`, kind: 'stuck', sig: hash([head, stuckLevel(st[2])]), count: 1, level: stuckLevel(st[2]) };
  }
  // HF-FLOW-A: a held task that blocks waiting work, and a re-entry conflict: said once per state (the whole line).
  const hb = /^HELD (\S+) blocks /.exec(s);
  if (hb) return { key: `held ${hb[1]}`, kind: 'held', sig: hash([s]), count: 1 };
  const rc = /^REENTRY CONFLICT (\S+): /.exec(s);
  if (rc) return { key: `reentry ${rc[1]}`, kind: 'reentry', sig: hash([s]), count: 1 };
  return null;
}

/** A key only the event pulse writes (kind wake): pulse-check never passes its line. */
const isWakeKey = (key) => key.startsWith('wake ');

/** The session a memory belongs to: the marker's session name and bound session id (lib/logic/commits.js newCursor). */
function epochOf(cursor) {
  return `${cursor?.session ?? ''}|${cursor?.session_id ?? ''}`;
}

/**
 * Pure: which lines to leave out. Returns { hidden: Set<string>, counts: { conflicts, inspections, stuck }, memory }.
 * `memory` is the next memory (the same object shape; compare with JSON to see whether it changed).
 * @param {string[]} lines the pulse's lines (items and display lines; others pass untouched)
 * WAKE-ONCE-1: `once` (line -> { key, sig, kind, label? }, label: what the Unchanged line names) says the same of a line
 * only the caller can judge: an item that only waits on the owner (kind owner, cli/pulse/collect.mjs ownerOnlyLines: no reminder after remindMin, it comes back on
 * change, in a new session and with full) and the event pulse's repeated lines (kind wake). `keep` names the keys this
 * caller has no lines for, so must not forget (pulse-check: the wake keys; the event pulse: all but its own).
 * @param {{ memory?: object, epoch?: string, now?: number, remindMin?: number, full?: boolean,
 *   once?: Map<string, { key: string, sig: string, kind: string, label?: string }>, keep?: (key: string) => boolean }} [opts]
 */
function filter(lines, { memory = {}, epoch = '', now = Date.now(), remindMin = REMIND_MIN, full = false, once = new Map(), keep = isWakeKey } = {}) {
  const sameEpoch = memory && memory.epoch === epoch;
  const before = sameEpoch && memory.shown && typeof memory.shown === 'object' ? memory.shown : {};
  const shown = {};
  const hidden = new Set();
  const counts = { conflicts: 0, inspections: 0, stuck: 0, held: 0, reentry: 0 };
  const at = new Date(now).toISOString();
  for (const line of lines ?? []) {
    const given = once.get(line);
    const d = given ? { ...given, sig: hash([given.sig]), count: 1 } : describe(line);
    if (!d) continue;
    const last = before[d.key];
    const remindMs = d.kind === 'owner' ? Infinity : remindMin * 60_000;
    const fresh = last && last.sig === d.sig && Number.isFinite(Date.parse(last.at)) && now - Date.parse(last.at) < remindMs;
    if (!full && fresh) {
      hidden.add(line);
      counts[d.kind] = (counts[d.kind] ?? 0) + d.count;
      if (d.label) counts.labels = [...(counts.labels ?? []), d.label];
      shown[d.key] = last;
    } else {
      shown[d.key] = { sig: d.sig, at };
    }
  }
  for (const [key, was] of Object.entries(before)) if (!(key in shown) && keep(key)) shown[key] = was;
  return { hidden, counts, memory: { epoch, shown } };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The one line for what was left out, or null when nothing was. */
function unchangedLine(counts, { cli = 'ravenseat' } = {}) {
  const c = counts ?? {};
  if (!((c.conflicts ?? 0) + (c.inspections ?? 0) + (c.stuck ?? 0) + (c.held ?? 0) + (c.reentry ?? 0) + (c.owner ?? 0))) return null;
  const stuck = c.stuck ? `, ${c.stuck} stuck` : '';
  const held = c.held ? `, ${c.held} held blocking` : '';
  const reentry = c.reentry ? `, ${plural(c.reentry, 'reentry conflict')}` : '';
  const owner = c.owner ? `, ${c.owner} waiting on the owner${c.labels?.length ? ` (${c.labels.join(', ')})` : ''}` : '';
  return (
    `Unchanged: ${plural(c.conflicts ?? 0, 'conflict')}, ${plural(c.inspections ?? 0, 'inspection')}${stuck}${held}${reentry}${owner} ` +
    `(shown in full before, still open; ${cli} pulse-check --full prints them, ${cli} orchestrator pulse records them)`
  );
}

/** The memory, {} when there is none or it cannot be read. */
function readMemory(folder) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(folder, SHOWN_FILE), 'utf8'));
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {}; // no memory yet (or unreadable): every line is new
  }
}

/** Writes the memory. Never throws: a lost write means one line shown in full once more. */
function writeMemory(folder, memory) {
  try {
    require('./store/fileBackend.js').writeText(path.join(folder, SHOWN_FILE), `${JSON.stringify(memory, null, 2)}\n`, { mkdir: false });
    return true;
  } catch {
    return false; // error-ignored: the next pulse shows the lines in full once more
  }
}

/** Forgets what was shown (after a compaction), so the next pulse says every line in full. Never throws. */
function forget(folder) {
  try {
    fs.rmSync(path.join(folder, SHOWN_FILE), { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * The pulse's step: read the memory, filter, write it when it changed. Returns { hidden, line }.
 * Nothing is read or written when `skip` is set (a run --once tick is not the orchestrator seeing the lines).
 */
function apply(folder, lines, { cursor = null, now = Date.now(), full = false, skip = false, cli = 'ravenseat', remindMin = REMIND_MIN, once, keep } = {}) {
  if (skip) return { hidden: new Set(), line: null };
  const memory = readMemory(folder);
  const r = filter(lines, { memory, epoch: epochOf(cursor), now, full, remindMin, once, keep });
  const had = Object.keys(memory.shown ?? {}).length > 0;
  if ((had || Object.keys(r.memory.shown).length) && JSON.stringify(r.memory) !== JSON.stringify(memory)) writeMemory(folder, r.memory);
  return { hidden: r.hidden, line: unchangedLine(r.counts, { cli }) };
}

module.exports = { SHOWN_FILE, REMIND_MIN, LEVELS, describe, epochOf, filter, unchangedLine, readMemory, writeMemory, forget, apply };
