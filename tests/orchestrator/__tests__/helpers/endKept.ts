// =============================================================
// helpers/endKept.ts: how a test ends a process it knows only by its number.
//
// Windows gives the number of a process that ended to a new one, at times within seconds, and a cleanup by a kept number
// then ended a command of another test file (CI 3d2e304be). So: a process the test started itself is ended through its
// child object, which never reaches another program. Any other one is kept here with a time at which it was known to
// live, and ended only when its start time shows that it is still the same one.
// The test is in lib/__tests__/machinesWorker.test.ts (the cleanup of this file).
// =============================================================
import fs from 'node:fs';

import { osStartMs, pidAlive } from '../../../../plugin/scripts/orchestrator/lib/pidIdentity.js';

/** Process numbers, each with a time (epoch ms) at which that process was known to live. */
export type Kept = Map<number, number>;

/** `lived`: that time, or the file the number was read from: its process lived when the file was written, and may have ended since. */
export function keep(kept: Kept, lived: number | string, ...pids: number[]) {
  const at = typeof lived === 'number' ? lived : fs.statSync(lived).mtimeMs;
  for (const pid of pids) kept.set(pid, at);
}

export const alive = (pid: number) => {
  if (!pidAlive(pid)) return false;
  if (process.platform !== 'linux') return true;
  try {
    return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); // one that has ended but is not collected yet still answers
  } catch {
    return false; // it ended just now
  }
};

/** Only for a process that is known to live right now. */
export const end = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // it has ended
  }
};

/**
 * Ends the kept processes that still live, and forgets them all. One born after ours was known to live is another program, and
 * one whose start time cannot be read (NaN) may be: both are left alone. `how` ends one (a whole tree, for example).
 */
export function endKept(kept: Kept, { how = end, startOf = osStartMs }: { how?: (pid: number) => void; startOf?: (pid: number) => number } = {}) {
  for (const [pid, lived] of kept) if (alive(pid) && startOf(pid) <= lived + 2000) how(pid); // 2 s: the start time is in whole seconds on some systems
  kept.clear();
}
