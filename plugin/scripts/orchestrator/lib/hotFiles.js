// =============================================================
// hotFiles.js: the hot file warning at receive (HOT-GROW-1). A changed file over LINES lines that had more than
// COMMITS commits in the last DAYS days is "hot": many tracks touch it and it keeps growing, so conflicts and merge
// waits pile up on it. Receive prints ONE line naming such files and suggesting a split. A warning only, never a stop.
//
// Why: keeps hot files from growing back after the splits. The limits are constants here on purpose (owner, 17.12:
// no new setting).
//
// How: one `git log --since=<DAYS>.days.ago --name-only` at the delivered ref gives the commit count per path; only
// the changed files over the commit limit have their text read (`git show <ref>:<path>`) for the line count. Every
// error gives no line (fail open).
//
// Also conflictPaths: the files merge-track.mjs lists under "MUST BE RESOLVED BY HAND", so a mergeConflict row can
// carry the conflicted paths and a split's gain can be counted per file.
//
// Used by: cli/merge/receive.mjs (wired by the orchestrator), cli/merge/afterMerge.mjs (conflictPaths, wired).
// Tested in: lib/__tests__/hotFiles.test.ts.
// =============================================================
'use strict';

const { spawnSync } = require('node:child_process');

/** A file over this many lines can be hot. */
const LINES = 1500;
/** ... when it had more than this many commits ... */
const COMMITS = 30;
/** ... in this many days. */
const DAYS = 14;
/** At most this many hot files are named on the line. */
const MAX_NAMED = 5;

/** Both limits passed, strictly over. */
function isHot({ lines, commits } = {}) {
  return Number.isFinite(lines) && Number.isFinite(commits) && lines > LINES && commits > COMMITS;
}

/** Lines in a text: a last line without a newline counts; null for no text. */
function countLines(text) {
  if (text == null) return null;
  const s = String(text);
  if (!s) return 0;
  const n = (s.match(/\n/g) ?? []).length;
  return s.endsWith('\n') ? n : n + 1;
}

/** The line git log prints before each commit's paths (`--format=<MARK>`); an empty format gives no boundary. */
const MARK = '@@hot-commit';

/** Commit count per path from a `git log --name-only --format=@@hot-commit` output (a path counts once per commit). */
function commitCounts(logOut) {
  const counts = new Map();
  for (const block of String(logOut ?? '').split(MARK)) {
    const paths = new Set(block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    for (const p of paths) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return counts;
}

/** The paths merge-track.mjs lists to resolve by hand ("  <path>: <reason>" under the MUST BE RESOLVED BY HAND line). */
function conflictPaths(out) {
  const found = [];
  let inList = false;
  for (const line of String(out ?? '').split(/\r?\n/)) {
    if (/^MUST BE RESOLVED BY HAND/.test(line.trim())) {
      inList = true;
      continue;
    }
    if (!inList) continue;
    const m = /^ {2}(.+?): /.exec(line);
    if (!m) {
      inList = false;
      continue;
    }
    if (!found.includes(m[1])) found.push(m[1]);
  }
  return found;
}

/** The default git runner: stdout text, or null on any failure. */
function gitRun(args, cwd) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true });
  return r.status === 0 ? String(r.stdout ?? '') : null;
}

/**
 * The hot files among `files` at `ref`: [{ path, lines, commits }], most commits first. `run(args)` returns git's
 * stdout or null (injected in tests).
 */
function hotFilesAt(files, { ref, run }) {
  const changed = [...new Set((files ?? []).map(String).filter(Boolean))];
  if (!changed.length || !ref) return [];
  const counts = commitCounts(run(['-c', 'core.quotepath=off', 'log', `--since=${DAYS}.days.ago`, '--name-only', '--no-renames', `--format=tformat:${MARK}`, ref]));
  const hot = [];
  for (const p of changed) {
    const commits = counts.get(p) ?? 0;
    if (commits <= COMMITS) continue;
    const lines = countLines(run(['show', `${ref}:${p}`]));
    if (isHot({ lines, commits })) hot.push({ path: p, lines, commits });
  }
  return hot.sort((x, y) => y.commits - x.commits || y.lines - x.lines);
}

/**
 * Receive's line: [] or exactly one HOTFILE line. Never throws (a warning, never a stop).
 * @param {string} id the task
 * @param {string[]} files the changed paths
 * @param {{ ref: string|null, cwd?: string, run?: (args: string[]) => string|null }} opts
 */
function receiveLines(id, files, { ref, cwd = process.cwd(), run = null } = {}) {
  try {
    const hot = hotFilesAt(files, { ref, run: run ?? ((args) => gitRun(args, cwd)) });
    if (!hot.length) return [];
    const named = hot.slice(0, MAX_NAMED).map((h) => `${h.path} (${h.lines} lines, ${h.commits} commits in ${DAYS} days)`);
    const more = hot.length > MAX_NAMED ? `, and ${hot.length - MAX_NAMED} more` : '';
    return [
      `HOTFILE: ${id} changes ${hot.length} file(s) over ${LINES} lines with more than ${COMMITS} commits in ${DAYS} days: ` +
        `${named.join(', ')}${more}. Consider a split task so it stops growing (a warning, never a stop).`,
    ];
  } catch {
    return [];
  }
}

module.exports = { LINES, COMMITS, DAYS, MAX_NAMED, MARK, isHot, countLines, commitCounts, conflictPaths, hotFilesAt, receiveLines };
