// =============================================================
// lib/changelogArchive.js: the queue changelog entries that fall out of the last CHANGELOG_MAX (lib/logic/edit.js), kept
// in changelog-archive.jsonl and its month files (LOG-CHANGELOG-1, reports/LOG-AUDIT-1.md finding 2).
//
// WHY: the archive is the only record of queue changes past the last 20, and it grew about 3.3 MB a day with no cap:
// a review-item change repeated the whole review_items array twice (before and after), about 8.5 of its 14.2 MB. The
// owner's answer (LOG-AUDIT-1-Q2, 16.12): keep all, compacted, split by month; since LOG-PRUNE-1 (17.12) old months go
// (PRUNING below).
//
// COMPACT FORM: a change whose `before` and `after` are both arrays is written as { ...the rest, added, removed }: the
// items of `after` that `before` does not hold, and the items of `before` that `after` does not hold (compared as JSON
// text, counted, so a repeated item is kept as often as it moved). Every added and removed item is kept; what the delta
// drops is only the unchanged items, which the entries before it hold. An order-only change (same items, new order, as
// focus.order) has no delta, so it is written whole. Every other change (text, numbers, an array that
// was null) is written as it is.
//
// CHANGED ITEMS (LOG-SLIM-1): closing a review item sets a few fields on it, and the delta repeated all its text in both
// `added` and `removed`. An item with the same own `key` in both is written once, in `changed`: { after: the new item,
// was: { the old values of the fields that changed or went away }, new: [the fields the old item did not have] }. The
// old item is `after` without the `new` fields, with `was` on top, so the row alone still holds both versions. Rows
// written before this have no `changed`; the statistics read only a row's `at`, `by`, `nr` and its changes' `id` and
// `field: status`, which are the same in both forms.
//
// MONTHS: rows are appended through lib/store/logBackend.js append with rotate 'monthly' (lib/timeLogArchive.js): the
// first write of a new UTC month renames changelog-archive.jsonl to changelog-archive-<YYYY-MM>.jsonl (the month of its
// last write; a second one for the same month gets .2), then appends. A rename moves rows, it never drops or rewrites
// one. Undo is not affected: it reads queue.json and changelog-groups/.
//
// PRUNING (LOG-PRUNE-1, owner 17.12, replaces LOG-AUDIT-1-Q2's keep-all): pruneVerdicts says which month files go: those
// that ended more than ARCHIVE_KEEP_DAYS ago, then the oldest first while the month files and the current file together
// are over ARCHIVE_CAP_BYTES. The newest month file and the current changelog-archive.jsonl always stay. Nothing here
// deletes: cli/cleanupSweep.mjs (kind 'changelog-archive') removes what the verdicts drop.
//
// Pure apart from appendDropped (one append) and the statistics read below (readSince). Used by: cli/context.mjs write;
// queue-board/data/statistics.mjs and cli/cost.mjs (statisticsQueue, ST-DATA-1). Family: 'changelog-archive'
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

/** The items with a text `key` of their own in the list, by key (a key that is there twice is left out). */
function byOwnKey(list) {
  const out = new Map();
  for (const x of list) {
    const k = x && typeof x === 'object' && typeof x.key === 'string' ? x.key : null;
    if (k !== null) out.set(k, out.has(k) ? null : x);
  }
  return out;
}

/** CHANGED ITEMS: splits the pairs with the same key out of added and removed. */
function pairChanged(added, removed) {
  const old = byOwnKey(removed);
  const changed = [];
  const paired = new Set();
  for (const [key, after] of byOwnKey(added)) {
    const before = old.get(key);
    if (!after || !before) continue;
    const was = Object.fromEntries(Object.entries(before).filter(([f, v]) => JSON.stringify(v) !== JSON.stringify(after[f])));
    changed.push({ after, was, new: Object.keys(after).filter((f) => !Object.hasOwn(before, f)) });
    paired.add(after).add(before);
  }
  const rest = (list) => list.filter((x) => !paired.has(x));
  return { added: rest(added), removed: rest(removed), ...(changed.length ? { changed } : {}) };
}

/** One change in the compact form (see COMPACT FORM). Every other change comes back as it is, long texts too (owner 21.12). */
function compactChange(change) {
  if (!change || typeof change !== 'object') return change;
  if (Array.isArray(change.before) && Array.isArray(change.after)) {
    const { before, after, ...rest } = change;
    const added = missingFrom(after, before);
    const removed = missingFrom(before, after);
    // Only the order changed (focus.order): the delta would be empty, so the change is kept whole.
    if (!added.length && !removed.length && JSON.stringify(before) !== JSON.stringify(after)) return change;
    return { ...rest, ...pairChanged(added, removed) };
  }
  return change;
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

// ---- Pruning (LOG-PRUNE-1, see PRUNING above) -------------------------------------------------------------------------

/** Month files that ended longer ago than this go. */
const ARCHIVE_KEEP_DAYS = 90;
/** The month files and the current file together stay under this; the oldest month files go first. */
const ARCHIVE_CAP_BYTES = 20 * 1024 * 1024;

/**
 * The month files next to the archive, oldest first ({ file, month, n, endMs, size }, lib/timeLogArchive.js archives),
 * and the current file's size (0 when it is missing).
 * @param {string} folder the data folder
 */
function archiveMonths(folder) {
  const file = archiveFile(folder);
  let currentSize = 0;
  try {
    currentSize = require('node:fs').statSync(file).size;
  } catch {
    // error-ignored: no current file yet
  }
  return { months: require('./timeLogArchive.js').archives(file), currentSize };
}

/**
 * The verdict per month file: { file, keep, reason }. Pure. `list` is oldest first; its last entry (the newest month)
 * always stays.
 * @param {{ file: string, endMs: number, size: number }[]} list
 * @param {{ now?: number, currentSize?: number, keepDays?: number, capBytes?: number }} [o]
 */
function pruneVerdicts(list, { now = Date.now(), currentSize = 0, keepDays = ARCHIVE_KEEP_DAYS, capBytes = ARCHIVE_CAP_BYTES } = {}) {
  const last = list.length - 1;
  const out = list.map((m, i) => {
    if (i === last) return { file: m.file, keep: true, reason: 'the newest month' };
    if (now - m.endMs > keepDays * 86_400_000) return { file: m.file, keep: false, reason: `older than ${keepDays} days` };
    return { file: m.file, keep: true, reason: `under ${keepDays} days and the size cap` };
  });
  let total = (Number(currentSize) || 0) + list.reduce((s, m, i) => s + (out[i].keep ? Number(m.size) || 0 : 0), 0);
  for (let i = 0; i < last && total > capBytes; i += 1) {
    if (!out[i].keep) continue;
    out[i] = { file: list[i].file, keep: false, reason: 'over the size cap (oldest first)' };
    total -= Number(list[i].size) || 0;
  }
  return out;
}

// ---- Reading for the statistics (ST-DATA-1) --------------------------------------------------------------------------
// queue.json keeps the last CHANGELOG_MAX entries only, so the owner interventions, the reopens, the longest stretch
// without the owner and "did the owner touch it" (lib/eventStatistics.js) saw almost nothing. The board
// (queue-board/data/statistics.mjs) and `ravenseat cost` (cli/cost.mjs) read the archive rows of the window here and
// join them to a COPY of the queue (statisticsQueue). Read only: the copy is never written, and the join is never put
// into queueArchive.withArchive (cli/context.mjs writes that queue back).
//
// The archive is large (about 19 MB on a busy queue), so only the month files that end at or after the read start are
// read, and a line is parsed only when it holds one of the `keep` texts (the owner's `by` or a status change): the
// statistics read nothing else from the changelog. The join is complete from `from` on when the archive covers it: an
// older month file exists, or the first row read is older than `from` (or is entry 1).

/** How far before the statistics window the archive is read: a task merged in the window may have started before it. */
const STAT_LEAD_MS = 14 * 86_400_000;

/**
 * The texts a changelog line must hold to matter for the statistics: the owner's `by` (eventStatistics OWNER_BY, also
 * an undo's) or a status change (a reopen). The rows are JSON.stringify output, so there is no space after the colon.
 */
function statsKeep() {
  const owners = [...require('./eventStatistics.js').OWNER_BY];
  return [...owners.map((b) => `"by":${JSON.stringify(b)}`), '"field":"status"'];
}

/**
 * The archive rows with `at` at or after `from` (read only, oldest first). Never parses a line without one of `keep`
 * (null = every line). A broken line is counted, never thrown; a file that cannot be read throws (the caller says so).
 * @param {string} folder the data folder
 * @param {{ from: number, keep?: string[]|null }} o
 * @returns {{ rows: object[], covered: boolean, firstAt: string|null, broken: number, files: number }}
 */
function readSince(folder, { from, keep = null } = {}) {
  const fs = require('node:fs');
  const file = archiveFile(folder);
  const list = require('./timeLogArchive.js').archives(file);
  // A month file that ended before the read start: the archive holds rows older than `from`.
  let covered = list.some((a) => a.endMs < from);
  const scan = [...list.filter((a) => !(a.endMs < from)).map((a) => a.file), file];
  const rows = [];
  let broken = 0;
  let firstAt = null;
  let first = true;
  let files = 0;
  for (const f of scan) {
    let text;
    try {
      text = fs.readFileSync(f, 'utf8');
    } catch (e) {
      if (e?.code === 'ENOENT') continue; // no current file yet, or a month file moved while listing
      throw e;
    }
    files += 1;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      if (first) {
        // The oldest row read says how far back the archive goes (it is read whatever `keep` says).
        first = false;
        try {
          const r = JSON.parse(line);
          const t = Date.parse(r?.at ?? '');
          if (Number.isFinite(t)) firstAt = new Date(t).toISOString();
          if ((Number.isFinite(t) && t < from) || Number(r?.nr) === 1) covered = true;
        } catch {
          // error-ignored: counted below as a broken line when it holds a keep text
        }
      }
      if (keep && !keep.some((k) => line.includes(k))) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        broken += 1;
        continue;
      }
      const t = Date.parse(r?.at ?? '');
      if (!Number.isFinite(t) || !r || !Array.isArray(r.changes)) continue;
      if (t < from) {
        covered = true;
        continue;
      }
      rows.push(r);
    }
  }
  return { rows, covered, firstAt, broken, files };
}

/**
 * A COPY of the queue with the archived entries before its own changelog (an entry the queue still holds, same nr, is
 * not repeated), for the statistics only. `changelog_from` (ISO) is the time from which the joined changelog is
 * complete: `from` when the archive covers it, else the archive's first row, else null (the old rule then applies:
 * only what the kept entries show).
 * @param {object} queue
 * @param {{ rows?: object[], covered?: boolean, firstAt?: string|null }|null} read readSince's answer
 * @param {{ from: number }} o
 */
function withArchivedChangelog(queue, read, { from }) {
  const current = Array.isArray(queue?.changelog) ? queue.changelog : [];
  const nrs = new Set(current.map((e) => e?.nr).filter((n) => n != null));
  const older = (read?.rows ?? []).filter((e) => e && (e.nr == null || !nrs.has(e.nr)));
  const completeFrom = read?.covered ? new Date(from).toISOString() : (read?.firstAt ?? null);
  return { ...(queue ?? {}), changelog: [...older, ...current], changelog_from: completeFrom };
}

/** The read start for a statistics window that starts at `windowFrom`: STAT_LEAD_MS earlier, at the start of its UTC day. */
function statsReadFrom(windowFrom) {
  const t = windowFrom - STAT_LEAD_MS;
  return t - (((t % 86_400_000) + 86_400_000) % 86_400_000);
}

/**
 * The queue for the statistics: a copy with the archived changelog of the window joined (see above). Never throws: on a
 * read error the queue comes back as it was, with `archive.error` set.
 * @param {string} folder the data folder
 * @param {object} queue
 * @param {{ from: number, read?: typeof readSince }} o the statistics window's start (ms); `read` replaces readSince
 *   (the board passes a cached one: the read start moves once a day, the archive only on a queue write)
 * @returns {{ queue: object, archive: { rows: number, covered: boolean, broken: number, error: string|null } }}
 */
function statisticsQueue(folder, queue, { from, read: reader = readSince }) {
  const readFrom = statsReadFrom(from);
  if (!Number.isFinite(readFrom)) return { queue, archive: { rows: 0, covered: false, broken: 0, error: 'no window start' } };
  try {
    const read = reader(folder, { from: readFrom, keep: statsKeep() });
    return {
      queue: withArchivedChangelog(queue, read, { from: readFrom }),
      archive: { rows: read.rows.length, covered: read.covered, broken: read.broken, error: null },
    };
  } catch (e) {
    return { queue, archive: { rows: 0, covered: false, broken: 0, error: String(e?.message ?? e) } };
  }
}

module.exports = {
  FILE,
  archiveFile,
  compactChange,
  compactEntry,
  appendDropped,
  ARCHIVE_KEEP_DAYS,
  ARCHIVE_CAP_BYTES,
  archiveMonths,
  pruneVerdicts,
  STAT_LEAD_MS,
  statsKeep,
  readSince,
  withArchivedChangelog,
  statsReadFrom,
  statisticsQueue,
};
