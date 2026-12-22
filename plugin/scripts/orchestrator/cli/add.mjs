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
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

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
  // FIXUSER-7 (FR-71): the path may sit in backticks, quotes or bold ("`lib/x.js` (new)"), and the mark may read
  // "(new file)" / "(ny fil)"; before, only a bare "lib/x.js (new)" was seen.
  const NEW_RE = /([\w@.-]+(?:\/[\w@.-]+)+\.[A-Za-z0-9]+)[`'"*]*\s*\((?:new|ny)(?:\s+(?:file|fil))?\)/gi;
  let tracked;
  let set;
  let top;
  for (const t of tasks ?? []) {
    if (!t || typeof t !== 'object') continue;
    const text = [...(Array.isArray(t.owned_files) ? t.owned_files : []), t.title ?? '', typeof t.mission === 'string' ? t.mission : ''].join('\n');
    const marked = [...new Set([...text.matchAll(NEW_RE)].map((m) => m[1].replace(/^\.\//, '')))];
    if (!marked.length) continue;
    if (tracked === undefined) tracked = o.tracked !== undefined ? o.tracked : trackedFiles(o.root ?? defaultRoot());
    if (!tracked) return errors; // git could not list the files: no refusal on a guess
    if (!set) {
      set = new Set(tracked);
      top = new Set(tracked.filter((p) => p.includes('/')).map((p) => p.split('/')[0]));
    }
    const id = t.id ?? '(without id)';
    for (const p of marked) {
      if (set.has(p)) {
        errors.push(`${id}: ${p} is marked (new) but already exists; drop "(new)" and own the existing file, or name a new path.`);
        continue;
      }
      // FIXUSER-7 (FR-71, TIMES-ROTATE-1 "lib/timeLogArchive.js (new)"): a short form, that is a path whose first folder
      // is no top-level folder of the repo, that is the tail of a tracked file names that file. A full path (it starts
      // with a top-level folder) is taken as written: a file of the same name in another folder is no match.
      if (top.has(p.split('/')[0])) continue;
      const full = tracked.filter((x) => x.endsWith(`/${p}`)).sort();
      if (!full.length) continue;
      const named = full.slice(0, 3).join(', ') + (full.length > 3 ? ` and ${full.length - 3} more` : '');
      errors.push(
        `${id}: ${p} is marked (new) but already exists as ${named}; own the existing file, or write the full path of the new one.`,
      );
    }
  }
  return errors;
}

/**
 * FIXUSER-7 (FR-87): the next free id with the same prefix as `id`. "FIXUSER-7" has the prefix "FIXUSER-" and the
 * number 7; "SETTINGS-CUT-B2" has "SETTINGS-CUT-B" and 2; an id without a trailing number gets "-2", "-3" ... The answer
 * is one above the highest taken number of that prefix (never a gap, which may be a cancelled task's id), compared
 * without case.
 * @param {string} id the refused id
 * @param {Iterable<string>} taken every id that is taken (queue, archived, the other ids of the same add)
 */
export function nextFreeId(id, taken) {
  const s = String(id ?? '').trim();
  const m = /^(.*?)(\d+)$/.exec(s);
  const prefix = m && m[1] ? m[1] : `${s}-`;
  const low = prefix.toLowerCase();
  let max = m && m[1] ? Number(m[2]) : 1;
  for (const x of taken ?? []) {
    const t = String(x ?? '').toLowerCase();
    if (!t.startsWith(low)) continue;
    const rest = t.slice(low.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return `${prefix}${max + 1}`;
}

/**
 * FIXUSER-7 (FR-87): one hint line per new task whose id is taken (a task in the queue or an archived one, as
 * review-item counts archived ids since REVIEWITEM-ARCHIVE-1), naming the next free id with the same prefix. Two
 * refused ids never get the same suggestion. Said with the "already exists" refusal, so a second try does not hit it again.
 * @param {object[]} newOnes the tasks being added
 * @param {{ tasks?: { id?: string }[], archived?: Record<string, unknown> }} queue
 * @returns {string[]}
 */
export function takenIdHints(newOnes, queue) {
  const inQueue = [...(queue?.tasks ?? []).map((x) => x?.id), ...Object.keys(queue?.archived ?? {})].filter((x) => typeof x === 'string');
  const queueSet = new Set(inQueue.map((x) => x.toLowerCase()));
  const taken = [...inQueue, ...(newOnes ?? []).map((n) => n?.id).filter((x) => typeof x === 'string')];
  const lines = [];
  for (const n of newOnes ?? []) {
    const id = n && typeof n === 'object' && typeof n.id === 'string' ? n.id : null;
    if (!id || !queueSet.has(id.toLowerCase())) continue;
    const next = nextFreeId(id, taken);
    taken.push(next);
    lines.push(`${id}: the id is taken (also archived ids count); the next free id with the same prefix is ${next}`);
  }
  return lines;
}

/**
 * TASKQ-ADD-1 (2): the caller-file hint lines for the tasks just added (lib/startChecks.js callerHintLine), reading the
 * tree at root: a file's text with fs, the files that hold a word with `git grep -l -w -F`. A hint only: any failure
 * costs the line, never the add. The tasks carry their mission as text (cli/tasks.mjs withMissionText).
 * @param {object[]} tasks
 * @param {{ root?: string, ravenseat?: string }} [o]
 * @returns {string[]}
 */
export function callerHints(tasks, o = {}) {
  try {
    const root = o.root ?? defaultRoot();
    const SC = require('../lib/startChecks.js');
    const readText = (p) => {
      try {
        return fs.readFileSync(path.join(root, p), 'utf8');
      } catch {
        return null; // error-ignored: an unreadable file is no caller, the line is a hint
      }
    };
    const cache = new Map();
    const filesWith = (word) => {
      if (cache.has(word)) return cache.get(word);
      const r = spawnSync('git', ['grep', '-l', '-w', '-F', '-e', word, '--', '*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.jsx', '*.mts', '*.cts'], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        timeout: 10_000, // a slow grep costs the hint, never the add (as lib/ownershipHints.js testImporterHints)
      });
      const out = r.status === 0 && typeof r.stdout === 'string' ? r.stdout.split(/\r?\n/).filter(Boolean).map((p) => p.replace(/\\/g, '/')) : [];
      cache.set(word, out);
      return out;
    };
    const lines = [];
    for (const t of tasks ?? []) {
      if (!t || typeof t !== 'object') continue;
      const line = SC.callerHintLine(t, { readText, filesWith, ravenseat: o.ravenseat ?? 'ravenseat' });
      if (line) lines.push(line);
    }
    return lines;
  } catch {
    return []; // error-ignored: advice lines; the tasks are already added
  }
}

/** A batched task is not grown past this many files: `batch auto` packs at most this many (cli/batch.mjs, one under its BY_FILE_MAX_FILES). */
export const BATCHED_FILES = 6;

/**
 * OWNED-FILES-AUTO-1: puts the test file that directly tests an owned source file into owned_files of each task just
 * added, in place (the tasks as stored, under the add's lock), with the grant remark receive lists. Which test:
 * lib/grantDecision.js testAtAdd (by name and place, or by name and import; never one another active task owns). A test
 * left out keeps the NOTE of lib/startChecks.js testFileLine.
 * @param {object[]} tasks the stored tasks (owned_files is replaced, remarks gets a line)
 * @param {{ baseFiles: string[]|null, tasks?: object[], protectedPaths?: string[], isHotspot?: (p: string) => boolean,
 *   config?: object, root?: string, readText?: (p: string) => string|null, missionOf?: (t: object) => string, ravenseat?: string }} o
 *   baseFiles: the base branch's files (null: nothing is added); tasks: the whole queue; missionOf: a task's mission text.
 * @returns {{ id: string, granted: { path: string, reason: string }[], line: string }[]}
 */
export function ownTestFiles(tasks, o = {}) {
  const out = [];
  const tests = (o.baseFiles ?? []).map(norm).filter((p) => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p));
  if (!tests.length) return out;
  const GD = require('../lib/grantDecision.js');
  const OFA = require('../lib/ownedFilesAdd.js');
  const readText =
    o.readText ??
    ((p) => {
      try {
        return fs.readFileSync(path.join(o.root ?? defaultRoot(), p), 'utf8');
      } catch (e) {
        if (e?.code === 'ENOENT') return null;
        throw e; // the decision fails closed on it
      }
    });
  const ctx = { tasks: o.tasks ?? [], protectedPaths: o.protectedPaths, isHotspot: o.isHotspot, config: o.config, readText };
  for (const t of tasks ?? []) {
    if (!Array.isArray(t?.owned_files) || !t.owned_files.length) continue;
    const task = { ...t, mission: o.missionOf ? o.missionOf(t) : t.mission };
    const granted = [];
    for (const p of tests) {
      const reason = GD.testAtAdd(task, p, ctx);
      if (reason) granted.push({ path: p, reason });
    }
    if (!granted.length) continue;
    const files = [...t.owned_files, ...granted.map((g) => g.path)];
    if (t.batched === true && files.length > BATCHED_FILES) continue;
    t.owned_files = files;
    t.remarks = [...(Array.isArray(t.remarks) ? t.remarks : []), `${new Date().toISOString()} ${OFA.grantedRemark(granted, { when: 'at add', by: GD.GRANT_BY })}`];
    out.push({
      id: t.id,
      granted,
      line:
        `AUTO-GRANT: ${t.id} also owns the test file(s) of its source files: ${granted.map((g) => g.path).join(', ')} ` +
        `(no other active task owns them). To take one back: ${o.ravenseat ?? 'ravenseat'} edit ${t.id} --files <the list without it>.`,
    });
  }
  return out;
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
