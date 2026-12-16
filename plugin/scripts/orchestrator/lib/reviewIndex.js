// =============================================================
// reviewIndex.js: the review package's diff split per file, with a short index (REVIEW-INDEX, load review 10.12
// section 4.3, plans/token-and-load-review-2026-12-10.md).
//
// WHY: reviewers read the whole diff.patch (44k to 57k characters), often several times (one package's was read 6
// times, 153k characters). With one diff file per changed file and an index (file, lines changed, risk hint) a
// reviewer reads the index first and opens only the files it judges, each once.
//
// What `receive` writes next to diff.patch (which stays, whole, for tools and older agents):
//   diff-index.md            one table row per changed file: lines added and removed, risk hint, its diff file
//   diffs/<nnn>-<name>.patch that file's part of the diff, byte for byte; a lockfile's (isLockfile) keeps its header
//                            and one `omitted lockfile diff: +N/-M lines` line instead of its hunks (TRIM-GENERIC-1)
//
// Pure apart from writeReviewIndex (which takes an fs-like object, so tests use a temp folder).
//
//   splitDiff(text)                  [{ file, oldFile, status, added, removed, binary, text }] in diff order
//   diffFileName(i, file)            the file name under diffs/ (numbered, so names never collide)
//   riskHints(entry, signals)        short words: the review signals the file hits, plus new/deleted/binary/large/test/config
//   indexMarkdown(entries, opts)     the text of diff-index.md
//   writeReviewIndex({ folder, diff, riskOf, fs })   writes both, returns { entries, indexFile }
//
// Used by: cli/merge/receive.mjs (wiring). Tested in: lib/__tests__/reviewIndex.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/** At or above this many changed lines a file gets the hint "large". */
const LARGE = 300;
/** The folder and index names inside the review package. */
const DIFFS_DIR = 'diffs';
const INDEX_FILE = 'diff-index.md';

/** The path from a `diff --git a/X b/Y` header when X and Y are the same (the usual case, spaces allowed). */
function headerPath(line) {
  const rest = line.slice('diff --git '.length);
  if ((rest.length - 1) % 2 === 0) {
    const half = (rest.length - 1) / 2;
    const a = rest.slice(0, half);
    const b = rest.slice(half + 1);
    if (a.startsWith('a/') && b.startsWith('b/') && a.slice(2) === b.slice(2)) return { a: a.slice(2), b: b.slice(2) };
  }
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return m ? { a: m[1], b: m[2] } : { a: rest, b: rest };
}

const unquote = (p) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p);

/**
 * A unified diff (git diff output) split into one entry per file. Lines before the first `diff --git` are dropped.
 * `text` is that file's part of the diff, unchanged; joining all `text` values gives the input back.
 */
function splitDiff(text) {
  const src = String(text ?? '');
  if (!src) return [];
  const lines = src.split('\n');
  const out = [];
  let cur = null;
  let start = -1;
  const close = (end) => {
    if (!cur) return;
    cur.text = lines.slice(start, end).join('\n') + (end < lines.length ? '\n' : '');
    out.push(cur);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      close(i);
      const h = headerPath(line);
      cur = { file: unquote(h.b), oldFile: unquote(h.a), status: 'modified', added: 0, removed: 0, binary: false, text: '', inHunk: false };
      start = i;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('@@')) {
      cur.inHunk = true;
      continue;
    }
    if (!cur.inHunk) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('rename to ')) {
        cur.status = 'renamed';
        cur.file = unquote(line.slice('rename to '.length));
      } else if (line.startsWith('rename from ')) cur.oldFile = unquote(line.slice('rename from '.length));
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null') cur.file = unquote(line.slice(4)).replace(/^b\//, '');
      else if (line.startsWith('--- ') && line !== '--- /dev/null') cur.oldFile = unquote(line.slice(4)).replace(/^a\//, '');
      continue;
    }
    if (line.startsWith('+')) cur.added++;
    else if (line.startsWith('-')) cur.removed++;
  }
  close(lines.length);
  return out.map(({ inHunk, ...e }) => e);
}

/**
 * The file name under diffs/: a three-digit number (diff order, so names never collide) and the file's base name,
 * safe on Windows. The index row carries the full path, so the name stays short and the index small.
 */
function diffFileName(i, file) {
  const safe = String(file)
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
    ?.replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(-80);
  return `${String(i + 1).padStart(3, '0')}-${safe || 'file'}.patch`;
}

const TEST_RE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
const CONFIG_RE = /(^|\/)(package(-lock)?\.json|queue\.config\.json|tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|eslint[^/]*|\.github\/.*|hooks\/.*|settings[^/]*\.json)$/i;

// TRIM-GENERIC-1: a lockfile's hunks are machine hashes and URLs; its diff file and index row carry one line instead.
const LOCKFILE_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|uv\.lock|Gemfile\.lock|composer\.lock)$/;

/** Is this path a package manager's lockfile (by its base name, in any folder)? Pure. */
function isLockfile(file) {
  return LOCKFILE_RE.test(String(file ?? '').replace(/\\/g, '/'));
}

/** The one line a lockfile's hunks become. */
const omittedLine = (entry) => `omitted lockfile diff: +${entry.added}/-${entry.removed} lines`;

/**
 * The text of an entry's diff file: the entry's text, or for a lockfile its header lines (up to the first hunk) and
 * one omitted line (diff.patch keeps the hunks whole). Pure.
 */
function reviewText(entry) {
  if (!isLockfile(entry.file) && !isLockfile(entry.oldFile)) return entry.text;
  const lines = String(entry.text ?? '').split('\n');
  const at = lines.findIndex((l) => l.startsWith('@@'));
  if (at < 0) return entry.text; // no hunk (a rename, a mode change, binary): nothing to omit
  return `${lines.slice(0, at).join('\n')}\n${omittedLine(entry)}\n`;
}

/** Short risk words for one entry: the review signals it hits first, then what the diff itself shows. */
function riskHints(entry, signals = []) {
  const out = [...new Set((signals ?? []).filter((s) => typeof s === 'string' && s))];
  if (entry.status === 'added') out.push('new');
  if (entry.status === 'deleted') out.push('deleted');
  if (entry.status === 'renamed') out.push('renamed');
  if (entry.binary) out.push('binary');
  if (entry.added + entry.removed >= LARGE) out.push('large');
  if (TEST_RE.test(entry.file)) out.push('test');
  else if (CONFIG_RE.test(entry.file)) out.push('config');
  if (isLockfile(entry.file)) out.push('lockfile');
  return out;
}

const cell = (s) => String(s).replace(/\|/g, '\\|');

/** The text of diff-index.md. entries carry `diffFile` and `hints` (writeReviewIndex adds them). */
function indexMarkdown(entries, { title = 'Diff index' } = {}) {
  const added = entries.reduce((n, e) => n + e.added, 0);
  const removed = entries.reduce((n, e) => n + e.removed, 0);
  const rows = entries.map(
    (e) =>
      `| ${cell(e.status === 'renamed' ? `${e.oldFile} -> ${e.file}` : e.file)} | +${e.added} | -${e.removed} | ${cell(e.hints.join(', ') || '-')} | ${DIFFS_DIR}/${e.diffFile}${e.omitted ? ` (${omittedLine(e)})` : ''} |`,
  );
  return [
    `# ${title}`,
    '',
    `${entries.length} file(s), +${added} -${removed}. Read this index first, then open only the diff files you judge, each once;`,
    'use Grep on diffs/ or diff.patch for a second look. diff.patch holds the same text whole.',
    '',
    '| File | Added | Removed | Risk hint | Diff file |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

/**
 * Writes diffs/<nnn>-<name>.patch per changed file and diff-index.md into the package folder.
 * riskOf(entry) -> string[] gives the review signals a file hits (receive passes reviewSignals.signalHits per file);
 * a throw there only drops the signal words for that file.
 */
function writeReviewIndex({ folder, diff, riskOf = () => [], fs = require('node:fs'), title } = {}) {
  const entries = splitDiff(diff).map((e, i) => {
    let signals = [];
    try {
      signals = riskOf(e) ?? [];
    } catch {
      signals = [];
    }
    const shown = reviewText(e);
    return { ...e, diffFile: diffFileName(i, e.file), hints: riskHints(e, signals), omitted: shown !== e.text, shown };
  });
  const dir = path.join(folder, DIFFS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const e of entries) fs.writeFileSync(path.join(dir, e.diffFile), e.shown);
  const indexFile = path.join(folder, INDEX_FILE);
  fs.writeFileSync(indexFile, indexMarkdown(entries, { title }));
  return { entries, indexFile };
}

module.exports = { LARGE, DIFFS_DIR, INDEX_FILE, splitDiff, diffFileName, isLockfile, reviewText, riskHints, indexMarkdown, writeReviewIndex };
