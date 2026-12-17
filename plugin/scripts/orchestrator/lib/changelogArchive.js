// =============================================================
// lib/changelogArchive.js: the queue changelog entries that fall out of the last CHANGELOG_MAX (lib/logic/edit.js), kept
// for good in changelog-archive.jsonl and its month files (LOG-CHANGELOG-1, reports/LOG-AUDIT-1.md finding 2).
//
// WHY: the archive is the only record of queue changes past the last 20, and it grew about 3.3 MB a day with no cap:
// a review-item change repeated the whole review_items array twice (before and after), about 8.5 of its 14.2 MB. The
// owner's answer (LOG-AUDIT-1-Q2, 16.12): never delete these rows; keep all, compacted, split by month.
//
// COMPACT FORM: a change whose `before` and `after` are both arrays is written as { ...the rest, added, removed }: the
// items of `after` that `before` does not hold, and the items of `before` that `after` does not hold (compared as JSON
// text, counted, so a repeated item is kept as often as it moved). Every added and removed item is kept; what the delta
// drops is only the unchanged items, which the entries before it hold. An order-only change (same items, new order, as
// focus.order) has no delta, so it is written whole. Every other change (text, numbers, an array that
// was null) is written as it is.
//
// MONTHS: rows are appended through lib/store/logBackend.js append with rotate 'monthly' (lib/timeLogArchive.js): the
// first write of a new UTC month renames changelog-archive.jsonl to changelog-archive-<YYYY-MM>.jsonl (the month of its
// last write; a second one for the same month gets .2), then appends. A rename moves rows, it never drops or rewrites
// one. Nothing here deletes a file or a row. Undo is not affected: it reads queue.json and changelog-groups/.
//
// Pure apart from appendDropped (one append). Used by: cli/context.mjs write. Family: 'changelog-archive'
// (lib/store/families.js). Tested in: lib/__tests__/changelogArchive.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/** The file name, from the register (lib/store/families.js), never a literal of its own. */
const FILE = require('./store/families.js').family('changelog-archive').file;

/** The archive file in a data folder (the month files sit next to it). */
const archiveFile = (folder) => path.join(folder, FILE);

/** The items of `a` that `b` does not hold, as a multiset on the JSON text (order of `a` kept). */
function missingFrom(a, b) {
  const left = new Map();
  for (const x of b) {
    const k = JSON.stringify(x);
    left.set(k, (left.get(k) ?? 0) + 1);
  }
  const out = [];
  for (const x of a) {
    const k = JSON.stringify(x);
    const n = left.get(k) ?? 0;
    if (n > 0) left.set(k, n - 1);
    else out.push(x);
  }
  return out;
}

/** One change in the compact form (see COMPACT FORM). A change that is not array to array comes back as it is. */
function compactChange(change) {
  if (!change || typeof change !== 'object' || !Array.isArray(change.before) || !Array.isArray(change.after)) return change;
  const { before, after, ...rest } = change;
  const added = missingFrom(after, before);
  const removed = missingFrom(before, after);
  // Only the order changed (focus.order): the delta would be empty, so the change is kept whole.
  if (!added.length && !removed.length && JSON.stringify(before) !== JSON.stringify(after)) return change;
  return { ...rest, added, removed };
}

/** One changelog entry with its changes in the compact form; the entry itself is never changed. */
function compactEntry(entry) {
  if (!entry || typeof entry !== 'object' || !Array.isArray(entry.changes)) return entry;
  return { ...entry, changes: entry.changes.map(compactChange) };
}

/**
 * Appends the dropped entries to the archive in one write, compacted, rotating monthly first. Throws as the append does
 * (the caller keeps the queue write going).
 * @param {string} folder the data folder
 * @param {object[]} entries the changelog entries the trim dropped
 * @param {{ now?: number }} [o]
 */
function appendDropped(folder, entries, { now = Date.now() } = {}) {
  if (!Array.isArray(entries) || !entries.length) return;
  const text = entries.map((e) => JSON.stringify(compactEntry(e))).join('\n') + '\n';
  require('./store/logBackend.js').append(archiveFile(folder), text, { rotate: 'monthly', now });
}

module.exports = { FILE, archiveFile, compactChange, compactEntry, appendDropped };
