// =============================================================
// ownershipHints.js: better ownership from the start.
//
// `merge` keeps the files a task actually changed on the task (changed_files, changedFilesOf). When a new task is added,
// coChangeHints compares its owned_files with that history: a file that earlier tasks changed together with the new
// task's files, in at least two of them and at least half, is named as a hint. The owner can then add it to owned_files
// before the track starts, instead of meeting it as an ownership stop or drift at merge (lib/mergeGuard.js).
// A hint, never a refusal: history is a guess about the future.
//
// Used by: cli/merge.mjs (changedFilesOf), cli/tasks.mjs add (hintLines).
// Tested in: lib/__tests__/ownershipHints.test.ts.
// =============================================================
'use strict';

const { norm, fileOverlap } = require('./logic/conflicts.js');
const { orNull } = require('./smallHelpers.js');

/** At most this many changed files are kept per task (a huge rename should not bloat queue.json). */
const MAX_CHANGED = 300;
/** A file must have been changed in at least this many of the matching tasks... */
const MIN_SEEN = 2;
/** ...and in at least this share of them. */
const MIN_SHARE = 0.5;
/** At most this many files are named per task. */
const MAX_NAMED = 5;

/** The changed files as merge stores them: normalized, each once, at most MAX_CHANGED. */
function changedFilesOf(names) {
  const out = [];
  const seen = new Set();
  for (const n of names ?? []) {
    const p = norm(String(n ?? '').trim());
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length >= MAX_CHANGED) break;
  }
  return out;
}

/**
 * The files earlier done tasks changed together with this task's owned_files, that this task does not own.
 * A matching task = a done task with changed_files that overlap the new task's owned_files.
 * @returns {{ file: string, seen: number, of: number }[]} most often seen first, then by name
 */
function coChangeHints(o, tasks) {
  const own = (o?.owned_files ?? []).map(norm);
  if (!own.length) return [];
  const owns = (f) => own.some((g) => fileOverlap(f, g));
  let of = 0;
  const count = new Map();
  for (const t of tasks ?? []) {
    if (t?.status !== 'done' || t.id === o.id || !Array.isArray(t.changed_files)) continue;
    const files = t.changed_files.map(norm);
    if (!files.some(owns)) continue;
    of += 1;
    for (const f of new Set(files)) if (!owns(f)) count.set(f, (count.get(f) ?? 0) + 1);
  }
  if (of < MIN_SEEN) return [];
  return [...count]
    .filter(([, n]) => n >= MIN_SEEN && n / of >= MIN_SHARE)
    .map(([file, seen]) => ({ file, seen, of }))
    .sort((a, b) => b.seen - a.seen || a.file.localeCompare(b.file));
}

/** One line per task with hints, for `add` (empty when there is nothing to say). */
function hintLines(o, tasks, { ravenseat = 'ravenseat' } = {}) {
  const h = coChangeHints(o, tasks);
  if (!h.length) return [];
  const named = h.slice(0, MAX_NAMED).map((x) => `${x.file} (${x.seen} of ${x.of})`);
  const more = h.length > MAX_NAMED ? `, and ${h.length - MAX_NAMED} more` : '';
  return [
    `OWNERSHIP HINT ${o.id}: earlier tasks that changed its files also changed ${named.join(', ')}${more}. ` +
      `If this task will touch them, add them now (${ravenseat} edit ${o.id} --files <files>): a file another task owns ` +
      'stops the merge, and one nobody owns is drift.',
  ];
}

// ---- TASKQ-HINTS-1: mirror files, parallel code paths and direct test importers ---------------------------------------
//
// plans/reports/task-failure-patterns-2026-12-18.md (TASKQ-REVIEW-1, section 7): C1 (owned files, callers or tests
// missing), C4 (a mirror or register file forgotten) and C5 (a rule added on one code path, missing on its twin) cause
// most fix rounds. Two add-time hints for them, both advice only (never a refusal):
//   - MIRROR_PAIRS, a small static table of files that change together (checked against the code on 18.12): a task that
//     owns one side and neither owns nor reads the other gets ONE line with a ready `edit --files` fix;
//   - testImporterLine: the existing test files that import an owned source file directly, top 6 by name, in addition to
//     startChecks testFileLine (the <stem>.test.* NOTE) and the history-based OWNERSHIP HINT above.
// A mechanical add (mechanicalAdd: base gate, ci watch, review-item and the other machine writers) gets neither.

/** added_by of a task a machine writes, not a person or the orchestrator: no strict refusal, no new hint lines. */
const MECHANICAL_BY = /^(?:base gate|ci watch|ravenseat review-item|gate agent|checks agent|inspection agent|kickstart agent)$/i;

/** Is the task written by one of the queue's own machine writers (lib/baseHealth.js, ciWatch.js, reviewItems.js ...)? */
function mechanicalAdd(task) {
  return MECHANICAL_BY.test(String(task?.added_by ?? '').trim());
}

const ORCH = 'plugin/scripts/orchestrator/';
/**
 * The files that change together. `a` and `b` are the two sides (repo paths); owning any file of one side and no file
 * of the other (nor reading one) names the other side's files. At most 10 pairs, each with its one-line reason.
 */
const MIRROR_PAIRS = Object.freeze([
  {
    a: [`${ORCH}lib/mergeGuard.js`],
    b: [`${ORCH}lib/controlFiles.js`],
    why: 'both keep a list of guarded paths (the merge guard and the control-file write guard)',
  },
  {
    a: [`${ORCH}merge-track.mjs`, `${ORCH}cli/merge/mergeSteps.mjs`],
    b: [`${ORCH}lib/batchMerge.js`, `${ORCH}cli/merge.mjs`],
    why: 'the solo and the batch merge path: a rule added on one is missing on the other',
  },
  {
    a: ['plugin/hooks/hooks.json'],
    b: ['plugin/settings.queue.json', `${ORCH}lib/setupSources.js`],
    why: 'both ship the same hook set (the plugin install, the queue settings and the sources setup reads)',
  },
  {
    a: [`${ORCH}lib/store/families.js`],
    b: [`${ORCH}lib/writeGuard.js`],
    why: 'a new data file goes in the store register and the write guard',
  },
  {
    a: [`${ORCH}cli/tasks.mjs`],
    b: [`${ORCH}cli/taskEdit.mjs`],
    why: 'the add and the edit path run the same task checks',
  },
]);
/** The env variable rule: a new RAVENSEAT_/QUEUE_/CLAUDE_ variable the tests read must be in vitest.config.mjs KEEP_ENV. */
// A repo file, not a data folder file: lower-case name, so storeRegister.test.ts (DATA-GUARD-1) does not read the
// `const UPPER = '<x>.mjs'` form as a script the queue writes into the data folder.
const keepEnvFile = 'vitest.config.mjs';
const ENV_NAME = /\b(?:RAVENSEAT|QUEUE|CLAUDE)_[A-Z0-9_]+\b/;
const NEW_WORD = /\bnew\b/i;

const strs = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string' && s.trim()) : []);
/** The paths the task owns, reads or shares (any of them counts as "has the other side"). */
const coveredList = (o) =>
  [...strs(o?.owned_files), ...strs(o?.reads), ...strs(o?.shared_patch), ...strs(o?.hotspot_patch)].map((p) => norm(p.trim()));

/**
 * The mirror pairs where the task owns one side and has none of the other (owned, read or shared).
 * Built-in Ravenseat MIRROR_PAIRS and vitest.config.mjs KEEP_ENV apply only when `isPluginSource !== false`;
 * any project may configure its own `mirrorPairs: [{ a, b, why }]`.
 * @returns {{ owned: string[], missing: string[], why: string }[]}
 */
function mirrorHints(o, { isPluginSource = true, mirrorPairs = null } = {}) {
  const own = strs(o?.owned_files).map((p) => norm(p.trim()));
  if (!own.length) return [];
  const lists = coveredList(o);
  const has = (f, list) => list.some((g) => fileOverlap(f, g));
  const custom = Array.isArray(mirrorPairs)
    ? mirrorPairs.filter((p) => p && Array.isArray(p.a) && Array.isArray(p.b) && typeof p.why === 'string' && p.a.length && p.b.length)
    : [];
  const pairs = [...(isPluginSource !== false ? MIRROR_PAIRS : []), ...custom];
  const out = [];
  for (const p of pairs)
    for (const [mine, other] of [[p.a, p.b], [p.b, p.a]]) {
      const owned = mine.filter((f) => has(f, own));
      if (!owned.length || other.some((f) => has(f, lists))) continue;
      out.push({ owned, missing: [...other], why: p.why });
    }
  if (isPluginSource !== false) {
    const text = `${o?.title ?? ''}\n${typeof o?.mission === 'string' ? o.mission : ''}`;
    const envLine = text.split(/\r?\n/).find((l) => ENV_NAME.test(l) && NEW_WORD.test(l));
    if (envLine && !has(keepEnvFile, lists))
      out.push({
        owned: [envLine.match(ENV_NAME)[0]],
        missing: [keepEnvFile],
        why: 'vitest.config.mjs deletes every RAVENSEAT_/QUEUE_/CLAUDE_ variable not in KEEP_ENV from the test run',
      });
  }
  return out;
}

/** TASKQ-HINTS-1: ONE line for all mirror pairs of a task, with a ready `edit --files` fix, or null. Pure. */
function mirrorHintLine(o, { ravenseat = 'ravenseat', isPluginSource = true, mirrorPairs = null } = {}) {
  if (!o?.id || mechanicalAdd(o)) return null;
  const h = mirrorHints(o, { isPluginSource, mirrorPairs });
  if (!h.length) return null;
  const missing = [...new Set(h.flatMap((x) => x.missing))];
  const files = [...new Set([...strs(o.owned_files).map((p) => p.trim()), ...missing])];
  return (
    `MIRROR HINT ${o.id}: ${h.map((x) => `${x.owned.join(', ')} without ${x.missing.join(', ')} (${x.why})`).join('; ')}. ` +
    `If the change reaches them, own them now: ${ravenseat} edit ${o.id} --files ${files.join(',')}`
  );
}

const SOURCE = /\.[cm]?[jt]sx?$/i;
const TEST = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
/** At most this many test importers are named. */
const MAX_TEST_IMPORTERS = 6;
// The forms that name a module: from, import, import(), require(), require.resolve() and the mock calls (vi.mock,
// vi.doMock, vi.importActual, jest.mock, jest.requireActual ...).
const SPEC =
  /(?:\bfrom\s*|\brequire(?:\.resolve)?\s*\(\s*|\bimport\s*\(\s*|\bimport\s+|\b(?:vi|vitest|jest)\.(?:mock|doMock|unmock|doUnmock|importActual|importMock|requireActual|requireMock)\s*(?:<[^>\n]*>)?\s*\(\s*)['"`]([^'"`\n]+)['"`]/g;
const noExt = (p) => p.replace(/\.[cm]?[jt]sx?$/i, '');

/** Does the test file at `testPath` with this text import `source` directly (a relative specifier that resolves to it)? */
function importsFile(testPath, text, source) {
  const path = require('node:path').posix;
  const dir = path.dirname(testPath);
  const want = noExt(source);
  for (const m of String(text ?? '').matchAll(SPEC)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const r = path.normalize(path.join(dir, spec));
    if (r === source || noExt(r) === want) return true;
  }
  return false;
}

/**
 * TASKQ-HINTS-1 (2): the NOTE naming the existing test files that import an owned source file directly and that the task
 * does not own, read or share, top 6 by name, or null. The test named like the source (<stem>.test.*) is left out:
 * startChecks testFileLine names it. The readers are passed in, so this stays pure.
 * @param {{ readText: (p: string) => string | null, filesWith: (word: string) => string[], ravenseat?: string }} r
 */
function testImporterLine(o, { readText, filesWith, ravenseat = 'ravenseat', skip = [] } = {}) {
  if (!o?.id || mechanicalAdd(o) || typeof readText !== 'function' || typeof filesWith !== 'function') return null;
  // `skip`: the files startChecks callerHintLine already prints for this task (callerHintPrinted), one line per file.
  const lists = [...coveredList(o), ...strs(skip).map((p) => norm(p.trim()))];
  const sources = strs(o.owned_files)
    .map((p) => norm(p.trim()))
    .filter((p) => SOURCE.test(p) && !TEST.test(p) && !/[*?[\]]/.test(p));
  const found = new Set();
  for (const src of sources) {
    const stem = noExt(src.split('/').pop());
    if (stem.length < 3) continue;
    for (const raw of filesWith(stem) ?? []) {
      const t = norm(String(raw));
      if (!t || !TEST.test(t) || lists.some((g) => fileOverlap(t, g))) continue;
      const base = t.split('/').pop().toLowerCase();
      if (base.startsWith(`${stem.toLowerCase()}.test.`) || base.startsWith(`${stem.toLowerCase()}.spec.`)) continue;
      if (importsFile(t, readText(t), src)) found.add(t);
    }
  }
  if (!found.size) return null;
  const all = [...found].sort();
  const shown = all.slice(0, MAX_TEST_IMPORTERS);
  const more = all.length > shown.length ? ` and ${all.length - shown.length} more` : '';
  return (
    `NOTE: ${o.id}: test files that import its owned source files directly and the task does not own: ${shown.join(', ')}${more}. ` +
    `If the change breaks what they test: ${ravenseat} edit ${o.id} --add-files ${shown.join(',')}`
  );
}

/**
 * testImporterLine without the files the caller NOTE (startChecks callerHintLine) already prints for the task, with the
 * same readers: a test file is named on one line only. Pure.
 */
function testImporterNote(o, { readText, filesWith, ravenseat = 'ravenseat' } = {}) {
  const skip = require('./startChecks.js').callerHintPrinted(o, { readText, filesWith });
  return testImporterLine(o, { readText, filesWith, ravenseat, skip });
}

/**
 * The readers the hints use on the tree at `root`: readText(path) (null when unreadable) and filesWith(word), the code
 * files that hold the word (`git grep -l -w -F`, once per word). cli/add.mjs callerHints reads with the same ones, so
 * callerHintPrinted above sees the same files as the caller NOTE.
 */
function treeReaders(root) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const cache = new Map();
  return {
    readText: (p) => orNull(() => fs.readFileSync(path.join(root, p), 'utf8')), // an unreadable file is no importer or caller
    filesWith(word) {
      if (cache.has(word)) return cache.get(word);
      const r = spawnSync('git', ['grep', '-l', '-w', '-F', '-e', word, '--', '*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.jsx', '*.mts', '*.cts'], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        // A slow or stuck grep costs the hint, never the add: a timeout leaves status null, so no files.
        timeout: 10_000,
      });
      const out = r.status === 0 && typeof r.stdout === 'string' ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
      cache.set(word, out);
      return out;
    },
  };
}

/**
 * The test importer NOTE lines for tasks, reading the tree at `root` (fs, and `git grep -l -F` for the stem). A hint only:
 * any failure costs the line, never the add or the edit.
 * @param {object[]} tasks
 * @param {{ root: string, ravenseat?: string }} o
 */
function testImporterHints(tasks, { root, ravenseat = 'ravenseat' } = {}) {
  try {
    if (!root) return [];
    const { readText, filesWith } = treeReaders(root);
    const lines = [];
    for (const t of tasks ?? []) {
      const line = t && typeof t === 'object' ? testImporterNote(t, { readText, filesWith, ravenseat }) : null;
      if (line) lines.push(line);
    }
    return lines;
  } catch {
    return []; // error-ignored: advice lines only
  }
}

module.exports = {
  MAX_CHANGED,
  changedFilesOf,
  coChangeHints,
  hintLines,
  MECHANICAL_BY,
  mechanicalAdd,
  MIRROR_PAIRS,
  mirrorHints,
  mirrorHintLine,
  importsFile,
  treeReaders,
  testImporterLine,
  testImporterNote,
  testImporterHints,
};
