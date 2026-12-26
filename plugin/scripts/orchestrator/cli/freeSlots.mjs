// =============================================================
// cli/freeSlots.mjs: the free slots line (PARALLEL-LOCK-1, lib/queueDiagnose.js freeSlotLine) bound to this queue: the
// same load, usage, triage and quota readings fill uses. A line only: it never refuses, asks or starts anything.
// Used by: cli/taskEdit.mjs (set <id> waiting), cli/run.mjs (fill --ids).
// Tested in: lib/__tests__/queueDiagnose.test.ts (the rules), __tests__/startChecksFlow.test.ts (the two commands).
// =============================================================

import { CH, CONFIG, FOLDER, read, readCursor, require, TIME_LOG, uncommittedPaths } from './context.mjs';
import { dailyUsageFor, measureLoad } from './tracks.mjs';
import { triageState } from './triage.mjs';

/** How many new tracks fill's quota cap allows now, or null without one (notice or off mode, read from the queue alone). */
function quotaLimit(queue) {
  if (CH.settings(queue).mode !== 'cap') return null;
  const active = queue.tasks.filter((o) => o.status === 'running').length;
  const events = require('./lib/store/logBackend.js').usageEventsOf(TIME_LOG);
  return CH.quotaCap(CH.forecast({ queue, events, observed: CH.readObserved(FOLDER) }), active).limit;
}

/** Prints the line when free slots are left empty while tasks are ready; nothing otherwise. */
export function printFreeSlots() {
  try {
    const queue = read();
    const uncommitted = CONFIG.start?.uncommittedCheck === false ? [] : uncommittedPaths();
    const line = require('./lib/queueDiagnose.js').freeSlotLine(queue, {
      load: measureLoad(),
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
