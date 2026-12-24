// =============================================================
// formatVersion.js: an older Ravenseat does not write a state file a newer one made (queue.json, queue-archive.json and
// plans.json).
//
// WHY: the three files can hold a `version`. A later Ravenseat may change their form; a session that still runs an older
// plugin would then write the file in the old form and lose what it did not know. The check only helps when it is
// installed before the form changes, so it is here while every file still is version 1.
//
// THE RULE: no version means 1. A version above 1, or one that is not a number, stops the write of that file with one
// line; reading and showing go on. Nothing here adds a version to a file.
//
// Used by: cli/context.mjs (write, writePlans, and read under the queue lock), cli/projects.mjs (a rename), lib/queueArchive.js
// (readFresh, archiveDone) and lib/reportJoin.js (setContinuedRunning). Not covered: lib/store/index.js, which finishes a
// stopped commit.
// Tested in: lib/__tests__/formatVersion.test.ts and lib/__tests__/queueArchive.test.ts (the command line, all three files).
// =============================================================
'use strict';

/** The newest form of the three files this Ravenseat knows. */
const KNOWN = 1;

/**
 * The line that stops a write of `file`, or null when this Ravenseat may write it.
 * @param {any} data the file's parsed content
 * @param {string} file the name shown, such as queue.json
 * @returns {string|null}
 */
function newerFormat(data, file) {
  const v = data?.version;
  if (v === undefined || (Number.isFinite(v) && v <= KNOWN)) return null;
  const what = Number.isFinite(v)
    ? `has version ${v}, written by a newer Ravenseat`
    : `has a version that is not a number (${JSON.stringify(v).slice(0, 40)}), so a newer Ravenseat may have written it`;
  return `${file} ${what}: update the plugin. The file was not changed.`;
}

module.exports = { newerFormat };
