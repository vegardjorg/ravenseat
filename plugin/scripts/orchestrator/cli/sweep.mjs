// =============================================================
// cli/sweep.mjs: `ravenseat sweep` (QUEUE-SWEEP-1, owner 17.12): the queue sweep, read only. It prints one line per
// dependency lock or stuck slot (lib/queueSweep.js sweepFindings) with the fix as a ravenseat command; exit 0 when
// nothing is found, 1 when something is, 2 on a usage error.
// sweepPulseLines is pulse-check's hook: at most every 30 min (a timestamp in the data folder, queue-sweep.json), or
// sooner when a slot is free and nothing starts (lib/queueSweep.js sweepDue); the findings as SWEEP display lines.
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

function readStamp(folder) {
  try {
    return Date.parse(JSON.parse(fs.readFileSync(path.join(folder, STAMP_FILE), 'utf8'))?.at ?? '');
  } catch {
    return NaN;
  }
}

function writeStamp(folder, now, count) {
  try {
    const { writeText } = require('./lib/store/fileBackend.js');
    writeText(path.join(folder, STAMP_FILE), `${JSON.stringify({ at: new Date(now).toISOString(), findings: count })}\n`);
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
    if (!QS.sweepDue({ lastAt: readStamp(folder), now, slotsFree, starting })) return [];
    const found = QS.sweepFindings(queue, { ...factsFor(queue), now });
    writeStamp(folder, now, found.length);
    return found.map((f) => `SWEEP ${QS.findingLine(f)}`);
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
