// =============================================================
// cli/add.mjs: globs in owned_files become exact paths at add and edit (OWN-3, owner answer OWN-TESTS-Q1 choice 1).
//
// The merge guard, write guard, foreign-owner check and fileOverlap match only exact paths and "folder/" entries, while
// scopeNotes and startChecks match globs. A glob in owned_files therefore looked owned at add and was stopped at write
// and merge. So add and edit (cli/tasks.mjs cmdAdd, cli/taskEdit.mjs cmdEdit) expand each glob that matches tracked
// files to those exact paths and store them, with one NOTE line per glob; a glob that matches nothing is refused, so an
// agent never creates a dummy file first. Exact paths and "folder/" entries are kept as they are. The guards stay
// exact-match.
//
// The glob rules are the ones scopeNotes uses (lib/mergeGuard.js globMatch): "*" any characters but "/", "?" one, "**/"
// any folders, and a pattern without "/" matches the file name anywhere.
// =============================================================
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { globMatch } = require('../lib/mergeGuard.js');

/** The exact refusal for a glob without a match (acceptance criterion 2, fixed by the owner). */
export const NO_MATCH = 'glob matched 0 existing files; list new files by exact path.';

/** Above this many matches a glob is refused: owned_files is a list of exact paths, not a copy of the tree. */
export const MAX_MATCHES = 200;

const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');

/** Is the ownership entry a glob (the same test as lib/scopeNotes.js covers)? A "folder/" entry is not. */
export function isGlob(entry) {
  return typeof entry === 'string' && /[*?]/.test(entry);
}

/**
 * Expands the globs in one owned_files list against the tracked files.
 * @param {unknown} list the task's owned_files (anything but an array is returned untouched, for validate to judge)
 * @param {string[]} tracked repo-relative paths with forward slashes (git ls-files)
 * @returns {{ list: unknown, expanded: { glob: string, paths: string[] }[], errors: string[] }}
 */
export function expandList(list, tracked) {
  if (!Array.isArray(list) || !list.some(isGlob)) return { list, expanded: [], errors: [] };
  const out = [];
  const expanded = [];
  const errors = [];
  const add = (p) => {
    if (!out.includes(p)) out.push(p);
  };
  for (const entry of list) {
    if (!isGlob(entry)) {
      add(entry);
      continue;
    }
    const glob = norm(entry);
    const paths = tracked.filter((p) => globMatch(glob, p)).sort();
    if (!paths.length) errors.push(`owned_files "${glob}": ${NO_MATCH}`);
    else if (paths.length > MAX_MATCHES)
      errors.push(`owned_files "${glob}": glob matched ${paths.length} files (over ${MAX_MATCHES}); narrow it or use a folder/ entry.`);
    else {
      expanded.push({ glob, paths });
      for (const p of paths) add(p);
    }
  }
  return { list: out, expanded, errors };
}

/** The tracked files of the repo at root (forward slashes), or null when git cannot list them. */
export function trackedFiles(root) {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return r.stdout.split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/'));
}

/** The tree add and edit run in: QUEUE_GIT (tests) or the tree of the current folder (a track's worktree, or main). */
function defaultRoot() {
  if (process.env.QUEUE_GIT) return process.env.QUEUE_GIT;
  return require('../lib/projectRoot.js').roots().tree;
}

/**
 * Expands the globs in owned_files of each task (or edit field) in place.
 * @param {object[]} tasks the tasks being added, or [field] of an edit
 * @param {{ root?: string, tracked?: string[] | null, label?: string }} [o] tracked: the file list (tests); label: the
 *   name in the lines when a task has no id (edit passes the task id)
 * @returns {{ errors: string[], notes: string[] }} errors: refuse the whole add or edit; notes: one line per expanded glob
 */
/**
 * NEW-EXISTS-1 (FR-71): a path the task marks as new ("lib/x.js (new)" in owned_files, the title or the mission text)
 * that is already a tracked file. Twice on 10.12 a task asked for a new lib file that existed (TIMES-ROTATE-1
 * lib/timeLogArchive.js), so the track would overwrite or duplicate it. Returns one refusal line per such path.
 */
export function newPathsThatExist(tasks, o = {}) {
  const errors = [];
  const NEW_RE = /([\w@.-]+(?:\/[\w@.-]+)+\.[A-Za-z0-9]+)\s*\((?:new|ny)\)/gi;
  let tracked;
  for (const t of tasks ?? []) {
    if (!t || typeof t !== 'object') continue;
    const text = [...(Array.isArray(t.owned_files) ? t.owned_files : []), t.title ?? '', typeof t.mission === 'string' ? t.mission : ''].join('\n');
    const marked = [...new Set([...text.matchAll(NEW_RE)].map((m) => m[1].replace(/^\.\//, '')))];
    if (!marked.length) continue;
    if (tracked === undefined) tracked = o.tracked !== undefined ? o.tracked : trackedFiles(o.root ?? defaultRoot());
    if (!tracked) return errors; // git could not list the files: no refusal on a guess
    const set = new Set(tracked);
    for (const p of marked)
      if (set.has(p)) errors.push(`${t.id ?? '(without id)'}: ${p} is marked (new) but already exists; drop "(new)" and own the existing file, or name a new path.`);
  }
  return errors;
}

export function expandOwnedGlobs(tasks, o = {}) {
  const errors = [];
  const notes = [];
  const withGlobs = (tasks ?? []).filter((t) => t && typeof t === 'object' && Array.isArray(t.owned_files) && t.owned_files.some(isGlob));
  if (!withGlobs.length) return { errors, notes };
  const tracked = o.tracked !== undefined ? o.tracked : trackedFiles(o.root ?? defaultRoot());
  for (const t of withGlobs) {
    const name = t.id ?? o.label ?? '(without id)';
    if (!tracked) {
      errors.push(`${name}: owned_files has a glob, but git could not list the tracked files; list the files by exact path.`);
      continue;
    }
    const r = expandList(t.owned_files, tracked);
    for (const e of r.errors) errors.push(`${name}: ${e}`);
    if (r.errors.length) continue;
    t.owned_files = r.list;
    for (const x of r.expanded)
      notes.push(`${name}: owned_files glob "${x.glob}" stored as ${x.paths.length} exact path${x.paths.length === 1 ? '' : 's'}: ${x.paths.join(', ')}`);
  }
  return { errors, notes };
}
