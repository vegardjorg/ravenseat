// =============================================================
// changelogGroups.js: the group files of `ravenseat apply` batches (APPLY-UNDO-1, LOG-3 of the logic review 13.12).
//
// queue.json keeps only the last CHANGELOG_MAX changelog entries (lib/logic/edit.js; PERF 11.12), so a batch of up to
// MAX_OPS operations (lib/opsBatch.js) would lose its oldest entries from undo. Every entry a batch logs is therefore
// also appended to its group file, <data folder>/changelog-groups/<group>.jsonl (one entry per line, with its nr and
// groupSeq), and undo reads the entries that are no longer in queue.json from it (lib/logic/edit.js undoGroup).
// cli/decide.mjs cmdApply sets RAVENSEAT_CHANGE_GROUP_DIR for its children, so only a real batch writes a file, and
// prunes the files of groups that have left the changelog.
//
// The group id is checked against the same pattern as lib/logic/edit.js GROUP_ID before it is used in a path.
// Tested in tests/orchestrator/lib/__tests__/applyUndoGroup.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** A changelog group id (lib/opsBatch.js newGroupId); the only shape used in a file name. */
const GROUP_ID = /^apply-[a-z0-9]{1,20}-[a-z0-9]{1,8}$/;
/** A group file younger than this is never pruned (its batch may still be writing its first entry). */
const PRUNE_MIN_AGE_MS = 60 * 60 * 1000;

/** The folder the group files are written to while a batch runs (set by cmdApply), or null. */
function writeDir() {
  const d = typeof process !== 'undefined' ? process.env?.RAVENSEAT_CHANGE_GROUP_DIR : null;
  return d ? String(d) : null;
}

/** The folder the group files are read from: the batch's folder, else <data folder>/changelog-groups. */
function readDir() {
  return writeDir() ?? path.join(require('./queueConfig.js').dataFolder(), 'changelog-groups');
}

const fileOf = (dir, group) => (GROUP_ID.test(String(group)) ? path.join(dir, `${group}.jsonl`) : null);

/**
 * The entries in a group file, or null when there is no readable file. A line that does not parse is skipped (a cut
 * last line after a crash); undo then finds the gap in groupSeq and refuses.
 */
function readGroup(group, dir = readDir()) {
  const f = fileOf(dir, group);
  if (!f) return null;
  let text;
  try {
    text = fs.readFileSync(f, 'utf8');
  } catch {
    return null; // error-ignored: no file = no entries; the caller says so
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && e.group === group) out.push(e);
    } catch {
      /* a cut line: skipped, the gap in groupSeq refuses the undo */
    }
  }
  return out;
}

/** How many entries the batch's group file holds (0 when none, or outside a batch). */
function countInGroup(group) {
  const dir = writeDir();
  return dir ? (readGroup(group, dir) ?? []).length : 0;
}

/** Appends one entry to its group file while a batch runs; false outside a batch or on a write error. */
function appendToGroup(entry) {
  const dir = writeDir();
  const f = dir ? fileOf(dir, entry?.group) : null;
  if (!f) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(f, `${JSON.stringify(entry)}\n`);
    return true;
  } catch {
    return false; // error-ignored: undo of a large group then refuses (the gap), never the write of the queue
  }
}

/**
 * Removes the group files of groups no longer in the changelog (`liveGroups`), older than PRUNE_MIN_AGE_MS. A group
 * that has left queue.json's changelog can no longer be reached by undo, so its file is not needed.
 * @returns {string[]} the removed groups
 */
function pruneGroups(dir, liveGroups, now = Date.now()) {
  const live = new Set(liveGroups ?? []);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // error-ignored: no folder = nothing to prune
  }
  const removed = [];
  for (const name of names) {
    const group = name.replace(/\.jsonl$/, '');
    if (!name.endsWith('.jsonl') || !GROUP_ID.test(group) || live.has(group)) continue;
    const f = path.join(dir, name);
    try {
      if (now - fs.statSync(f).mtimeMs < PRUNE_MIN_AGE_MS) continue;
      fs.rmSync(f, { force: true });
      removed.push(group);
    } catch {
      /* left for the next prune */
    }
  }
  return removed;
}

module.exports = { GROUP_ID, PRUNE_MIN_AGE_MS, readDir, readGroup, countInGroup, appendToGroup, pruneGroups };
