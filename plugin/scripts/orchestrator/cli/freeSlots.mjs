// =============================================================
// cli/freeSlots.mjs: the free slots line (PARALLEL-LOCK-1, lib/queueDiagnose.js freeSlotLine) bound to this queue: the
// same load, usage, triage and quota readings fill uses. A line only: it never refuses, asks or starts anything.
// Used by: cli/taskEdit.mjs (set <id> waiting), cli/run.mjs (fill --ids), cli/merge/receive.mjs (receive) and
//   cli/merge/mergeSteps.mjs (merge --without-fill), the last two as the process ends (printFreeSlotsLast).
// Tested in: lib/__tests__/queueDiagnose.test.ts (the rules), __tests__/startChecksFlow.test.ts (the four commands).
// =============================================================

import fs from 'node:fs';

import { CH, CONFIG, FILE, FOLDER, readCursor, require, TIME_LOG, uncommittedPaths } from './context.mjs';
import { dailyUsageFor, measureLoad } from './tracks.mjs';
import { triageState } from './triage.mjs';

/** How many new tracks fill's quota cap allows now, or null without one (notice or off mode, read from the queue alone). */
function quotaLimit(queue) {
  if (CH.settings(queue).mode !== 'cap') return null;
  const active = queue.tasks.filter((o) => o.status === 'running').length;
  const events = require('./lib/store/logBackend.js').usageEventsOf(TIME_LOG);
  return CH.quotaCap(CH.forecast({ queue, events, observed: CH.readObserved(FOLDER) }), active).limit;
}

/** Prints the line when free slots are left empty while tasks are ready; nothing otherwise, or when a reading fails. */
export function printFreeSlots() {
  try {
    // Not context.mjs read(): it ends the process on a broken queue, which would change the exit code of a finished command.
    const queue = require('./lib/stateFile.js').parseJson(fs.readFileSync(FILE, 'utf8'));
    const load = measureLoad();
    if (!Number.isFinite(load?.freeMemoryPct)) return; // the load could not be read, so whether a slot is free is not known
    const uncommitted = CONFIG.start?.uncommittedCheck === false ? [] : uncommittedPaths();
    const line = require('./lib/queueDiagnose.js').freeSlotLine(queue, {
      load,
      usage: dailyUsageFor(queue),
      cursor: readCursor(),
      uncommitted,
      skip: triageState(queue, { uncommitted }).skip,
      quotaLimit: () => quotaLimit(queue),
    });
    if (line) console.log(line);
  } catch {
    // error-ignored: a reminder only; the command it follows has already done its work
  }
}

/**
 * PARALLEL-FREE-1: the same line as the last thing a command prints, once it has ended well (exit 0). On exit, since
 * receive prints its summary with the reviewer start lines there: call this after startSummary (cli/merge/receive.mjs).
 */
export function printFreeSlotsLast() {
  process.once('exit', (code) => {
    if (!code) printFreeSlots();
  });
}
