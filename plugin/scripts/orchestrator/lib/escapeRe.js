// =============================================================
// escapeRe.js: the one regex escape for the orchestrator's Node modules (ESCAPE-RE-SHARED-1).
//
// Why: the same one-liner was written again in seven modules, some with String(s) coercion and some without (a number
// or null id then threw). This is the shared copy, always coercing, so a value that is not a string is escaped as its
// text instead of throwing. Board code (queue-board/) runs in the browser without a build step and cannot require it.
// Pure, no I/O. Tested in tests/orchestrator/lib/__tests__/escapeRe.test.ts.
// =============================================================
'use strict';

/** The text of `s` with every regex special character escaped, for use inside `new RegExp(...)`. */
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { escapeRe };
