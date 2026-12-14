// =============================================================
// lib/showArgs.js: the flags of `ravenseat show`, checked before the queue is read, and the plain row filter.
//
// Why (TOKEN-14, external review 13.12 L06): `show --full --grep x` ignored the made-up flag and printed the whole
// table (about 28,000 chars) as if it were the answer. An unknown flag now fails in one line with one valid example,
// and `--filter <text>` / `--ids <a,b>` narrow the rows (tasks, proposals, batch groups, outside-queue rows). Zero hits
// print the count and the filter, never the full table. No query language: a plain substring and an exact id list.
//
// Used by: queue.mjs (the check before dispatch), cli/view.mjs cmdShow (the filter).
// Tested in: tests/orchestrator/lib/__tests__/showArgs.test.ts.
// =============================================================
'use strict';

/** The flags show knows: true = takes a value. `--json` is known so show refuses it with its own hint. */
const SHOW_FLAGS = Object.freeze({
  '--full': false,
  '--all': false,
  '--grouped': false,
  '--summary': false,
  '--json': false,
  '--project': true,
  '--filter': true,
  '--ids': true,
});

/** Above this many matching rows a filtered table is cut, and says so. */
const FILTER_MAX = 50;

const EXAMPLE = 'ravenseat show --filter TOKEN';

/**
 * The one-line refusal for show's arguments (the words after `show`), or null when they are fine. `show <id>` (a first
 * word that is no flag) is `info <id>` and has its own flags, so it is not checked here.
 * @param {string[]} args
 * @returns {string|null}
 */
function showArgError(args) {
  const list = Array.isArray(args) ? args.map(String) : [];
  if (list.length && !list[0].startsWith('-')) return null;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (!Object.hasOwn(SHOW_FLAGS, x)) {
      if (x.startsWith('-')) return `show: unknown flag ${x} (known: ${Object.keys(SHOW_FLAGS).join(' ')}). Example: ${EXAMPLE}`;
      return `show: unexpected word "${x}" (one task: ravenseat show <id>). Example: ${EXAMPLE}`;
    }
    if (!SHOW_FLAGS[x]) continue;
    const v = list[i + 1];
    if (v == null || v.startsWith('--') || !v.trim()) return `show: ${x} needs a value. Example: ${EXAMPLE}`;
    if (x === '--ids' && !idList(v).length) return `show: --ids needs task ids (a comma list). Example: ravenseat show --ids A-1,B-2`;
    i++;
  }
  return null;
}

/** `A-1, B-2 C-3` -> ['A-1', 'B-2', 'C-3']. */
function idList(v) {
  return String(v ?? '')
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * The row filter from show's arguments, or null when none is given. `text` matches the id or the title (case does not
 * matter); `ids` is an exact id list. Both given: a row must pass both.
 * @param {string[]} args
 * @returns {{ text: string|null, ids: string[]|null, label: string, test: (o: {id?: string, title?: string}) => boolean }|null}
 */
function rowFilter(args) {
  const list = Array.isArray(args) ? args.map(String) : [];
  const valueOf = (flag) => {
    const i = list.indexOf(flag);
    return i >= 0 ? list[i + 1] : undefined;
  };
  const rawText = valueOf('--filter');
  const text = rawText != null && rawText.trim() ? rawText.trim() : null;
  const ids = list.includes('--ids') ? idList(valueOf('--ids')) : null;
  if (text == null && ids == null) return null;
  const needle = text?.toLowerCase() ?? null;
  const idSet = ids ? new Set(ids.map((x) => x.toLowerCase())) : null;
  const label = [text != null ? `--filter "${text}"` : null, ids ? `--ids ${ids.join(',')}` : null].filter(Boolean).join(' ');
  const test = (o) => {
    const id = String(o?.id ?? '');
    if (idSet && !idSet.has(id.toLowerCase())) return false;
    if (needle != null && !`${id}\n${o?.title ?? ''}`.toLowerCase().includes(needle)) return false;
    return true;
  };
  return { text, ids, label, test };
}

/** The line for a filter that matched nothing: the count looked at and the filter, never the table. */
function zeroLine(filter, looked) {
  return `show: 0 of ${looked} row(s) match ${filter.label}.`;
}

/** The line under a cut table, or null when nothing was cut. */
function cutLine(shown, total) {
  return total > shown ? `… ${total - shown} more matching row(s) not shown (showing ${shown} of ${total}); narrow the filter or use --ids.` : null;
}

module.exports = { SHOW_FLAGS, FILTER_MAX, showArgError, rowFilter, zeroLine, cutLine, idList };
