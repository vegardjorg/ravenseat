// =============================================================
// cli/sweep.mjs: `ravenseat sweep` (QUEUE-SWEEP-1, owner 17.12): the queue sweep, read only. It prints one line per
// dependency lock or stuck slot (lib/queueSweep.js sweepFindings) with the fix as a ravenseat command; exit 0 when
// nothing is found, 1 when something is, 2 on a usage error.
// sweepPulseLines is pulse-check's hook: at most every 30 min (a timestamp in the data folder, queue-sweep.json), or
// sooner when a slot is free and nothing starts (lib/queueSweep.js sweepDue); the findings as SWEEP display lines. A dead
// dependency line comes once a day or when it changes (OUTPUT-REPEAT-1); `ravenseat sweep` itself always lists them all.
// Tested (the pure part) in tests/orchestrator/lib/__tests__/queueSweep.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, CLI, FOLDER, read, require } from './context.mjs';
import { findDeliveries, findWithoutAgent } from './tracks.mjs';

const QS = require('./lib/queueSweep.js');

/** The timestamp file of the last pulse sweep, in the data folder. */
export const STAMP_FILE = 'queue-sweep.json';

/** The facts the pure sweep needs from outside the queue: running tasks with no agent and unreceived deliveries. */
function factsFor(queue) {
  let noAgent = [];
  let delivered = [];
  try {
    noAgent = (findWithoutAgent(queue) ?? []).map((x) => x.id);
  } catch {
    noAgent = []; // error-ignored: no agent facts this run; a gone mark on the attempt still counts
  }
  try {
    delivered = (findDeliveries(queue) ?? []).filter((d) => d.taskStatus === 'running').map((d) => d.id);
  } catch {
    delivered = []; // error-ignored: no delivery facts this run
  }
  return { noAgent, delivered, cli: CLI };
}

/** OUTPUT-REPEAT-1: a dead dependency line that has not changed is said again after this long. */
const DEAD_AGAIN_MS = 24 * 60 * 60_000;

/** The last pulse sweep: its time (NaN: none or unreadable) and when each dead dependency line was last said. */
function readStamp(folder) {
  try {
    const j = require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(folder, STAMP_FILE), 'utf8'));
    const at = Date.parse(j?.at ?? '');
    return { at: Number.isFinite(at) ? at : NaN, dead: j?.dead && typeof j.dead === 'object' && !Array.isArray(j.dead) ? j.dead : {} };
  } catch {
    return { at: NaN, dead: {} };
  }
}

/**
 * OUTPUT-REPEAT-1: the findings a pulse says now, and the dead dependency lines with the time each was last said. A dead
 * dependency is said when it is new or changed (the key is the printed line, so its text and its fix) or was last said a
 * day ago; every other kind is always said. No record of a line, or a time that is not one or lies ahead: said. Pure.
 * @param {{ kind: string, text: string, fix: string }[]} found
 * @param {Record<string, unknown>} said dead dependency line -> the ISO time it was last said
 */
export function deadOnceADay(found, said, now) {
  const dead = {};
  const show = found.filter((f) => {
    if (f.kind !== 'dead-dependency') return true;
    const key = QS.findingLine(f);
    const at = Object.hasOwn(said, key) ? Date.parse(String(said[key])) : NaN;
    const again = !Number.isFinite(at) || at > now || now - at >= DEAD_AGAIN_MS;
    dead[key] = new Date(again ? now : at).toISOString();
    return again;
  });
  return { show, dead };
}

function writeStamp(folder, now, count, dead) {
  try {
    const { writeText } = require('./lib/store/fileBackend.js');
    writeText(path.join(folder, STAMP_FILE), `${JSON.stringify({ at: new Date(now).toISOString(), findings: count, dead })}\n`);
  } catch {
    // error-ignored: without the stamp the next pulse sweeps again; nothing else depends on it
  }
}

/**
 * pulse-check's sweep: SWEEP display lines, or [] when it is not due. Never throws.
 * @param {object} queue the queue as the pulse read it
 * @param {{ slotsFree?: number, starting?: number, now?: number, folder?: string }} [opts]
 */
export function sweepPulseLines(queue, { slotsFree = 0, starting = 0, now = Date.now(), folder = FOLDER } = {}) {
  try {
    const last = readStamp(folder);
    if (!QS.sweepDue({ lastAt: last.at, now, slotsFree, starting })) return [];
    const found = QS.sweepFindings(queue, { ...factsFor(queue), now });
    const { show, dead } = deadOnceADay(found, last.dead, now);
    writeStamp(folder, now, found.length, dead);
    return show.map((f) => `SWEEP ${QS.findingLine(f)}`);
  } catch (e) {
    return [`(queue sweep: ${String(e?.message ?? e).split('\n')[0]})`];
  }
}

/** `ravenseat sweep [--json]`. */
export function cmdSweep() {
  const rest = a.slice(1);
  const bad = rest.find((x) => x !== '--json');
  if (bad) {
    console.error(`ravenseat sweep: unknown argument ${bad}. Use: ${CLI} sweep [--json]`);
    process.exitCode = 2;
    return;
  }
  const queue = read();
  const found = QS.sweepFindings(queue, factsFor(queue));
  if (rest.includes('--json')) console.log(JSON.stringify(found, null, 2));
  else if (!found.length) console.log('sweep: no dependency locks or stuck slots');
  else console.log([`sweep: ${found.length} finding(s)`, ...found.map(QS.findingLine)].join('\n'));
  process.exitCode = found.length ? 1 : 0;
}
