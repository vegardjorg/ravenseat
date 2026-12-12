// =============================================================
// lib/hookQueueRead.js: the in-track hooks' one read of queue.json (HOOK-READ-1; owner 10.12, storage review: the
// smallest safe step of the storage seam).
//
// Why: every hook call is a new node process, and each place in it that wanted the queue parsed the whole queue.json
// (some MB, about 10 ms a parse) on its own. The hooks now read it here, through the Store's file backend
// (lib/store/fileBackend.js readJson, family "queue") with its per-process mtime cache: a second read in the same
// process with the file unchanged is the value parsed before, not a second parse. The cache lives only as long as the
// process, so the gain is the parses after the first in one hook call; there is no cache file on disk.
//
//   queueOf(folder, { fs? })        the parsed queue, or null when it cannot be read (no folder, no file, not JSON,
//                                   an I/O error). Never throws. Read only: the value is shared with every other
//                                   cached reader in the process, so a caller must never change it.
//   taskOf(queue, id, { rounds? })  the task with that id, or null. rounds: true also finds "X-r2" / "X-round2" as X
//                                   (the write guard's rule for a fix round's transcript).
//
// Fail behaviour stays the caller's: null is exactly the case where the old inline JSON.parse threw, so each hook
// keeps its outcome (the write guard: no task, only the test warnings, the deny rules unchanged; the track end gate:
// no own commits known, so it passes).
// Used by: hook-write-guard.mjs (trackWarnings), hook-track-end.mjs (ownCommits).
// Tested in: tests/orchestrator/lib/__tests__/hookQueueRead.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/**
 * The queue (queue.json in the data folder) through the Store's cached read, or null when it cannot be read.
 * @param {string|null|undefined} folder the data folder (lib/queueConfig.js dataFolder)
 * @param {{ fs?: object }} [o] an fs-like object (tests); the real fs by default
 * @returns {any|null}
 */
function queueOf(folder, { fs } = {}) {
  if (!folder || typeof folder !== 'string') return null;
  try {
    // The Store's own read (lib/store/fileBackend.js readJson, the family's file from the register), not openStore: the
    // hook needs no lock, journal or transaction, and lib/store/index.js would load three more modules (index.js,
    // queueLock.js, pidIdentity.js) into every hook process. openStore's readJson is this same call.
    const FB = require('./store/fileBackend.js');
    const file = path.join(folder, require('./store/families.js').family('queue').file);
    // onCorrupt empty + fallback null: a broken file reads as "no queue" here; the hook decides what that means.
    const queue = FB.readJson(file, { cache: true, onCorrupt: 'empty', fallback: null, ...(fs ? { fs } : {}) });
    return queue === undefined ? null : queue;
  } catch {
    return null; // error-ignored: an unreadable queue is null, the same case as the old parse that threw
  }
}

/**
 * The task with `id` in the queue, or null. With rounds, "X-r2" and "X-round2" also find X (first match wins, as in
 * the write guard before).
 * @param {any} queue
 * @param {string|null|undefined} id
 * @param {{ rounds?: boolean }} [o]
 */
function taskOf(queue, id, { rounds = false } = {}) {
  if (!queue || typeof id !== 'string' || !id) return null;
  const tasks = Array.isArray(queue.tasks) ? queue.tasks : [];
  const bare = rounds ? id.replace(/-(?:r|round)\d+$/i, '') : id;
  return tasks.find((o) => o && (o.id === id || o.id === bare)) ?? null;
}

module.exports = { queueOf, taskOf };
