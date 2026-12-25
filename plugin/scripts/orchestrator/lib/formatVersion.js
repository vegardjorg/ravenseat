// =============================================================
// formatVersion.js: an older Ravenseat does not write a state file a newer one made (queue.json, queue-archive.json and
// plans.json).
//
// WHY: the three files can hold a `version`. A later Ravenseat may change their form; a session that still runs an older
// plugin would then write the file in the old form and lose what it did not know.
//
// THE RULE: no version means 1. A version above the newest one known here (KNOWN), or one that is not a number, stops the
// write of that file with one line; reading and showing go on. Nothing here adds a version to a file.
//
// queue-archive.json is at version 2 since ARCHIVE-SHARDS-1 (the tasks are in one file per month, lib/queueArchive.js), so
// a plugin from before that, which knows version 1 only, stops at it. The month files are version 1 of their own.
//
// Used by: cli/context.mjs (write, writePlans, and read under the queue lock), cli/projects.mjs (a rename), lib/queueArchive.js
// (readFresh, archiveDone) and lib/reportJoin.js (setContinuedRunning). Not covered: lib/store/index.js, which finishes a
// stopped commit.
// Tested in: lib/__tests__/formatVersion.test.ts and lib/__tests__/queueArchive.test.ts (the command line, all three files).
// =============================================================
'use strict';

/** The newest form this Ravenseat knows, per file; a file that is not named here is at 1. */
const KNOWN = Object.freeze({ 'queue-archive.json': 2 });
const known = (file) => (Object.hasOwn(KNOWN, file) ? KNOWN[file] : 1);

/**
 * The line that stops a write of `file`, or null when this Ravenseat may write it.
 * @param {any} data the file's parsed content
 * @param {string} file the name shown, such as queue.json
 * @returns {string|null}
 */
function newerFormat(data, file) {
  const v = data?.version;
  if (v === undefined || (Number.isFinite(v) && v <= known(file))) return null;
  const what = Number.isFinite(v)
    ? `has version ${v}, written by a newer Ravenseat`
    : `has a version that is not a number (${JSON.stringify(v).slice(0, 40)}), so a newer Ravenseat may have written it`;
  return `${file} ${what}: update the plugin. The file was not changed.`;
}

module.exports = { newerFormat };
