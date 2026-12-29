// =============================================================
// setupMerge.js: the three-way update of the project's copies (`ravenseat setup --update`).
//
// Why: setup copies the docs and the mission template to docs/queue/ and CLAUDE.queue.md. They are the project's own
// copies and may be edited, and the mission every agent gets is built from the copy. Before this the owner could only
// replace a copy (--overwrite, losing their edits) or keep an old one (agents briefed from old instructions).
//
// How: every time setup writes a copy (or finds it equal to the plugin), it saves the plugin text it wrote as the BASE in
// <dataFolder>/setup-base/<path>. --update then compares three texts per copy: the copy now (LOCAL), the base, and the
// plugin now (UPSTREAM):
//   - no copy: copy the plugin's;              - copy equals the plugin: nothing;
//   - copy equals the base: take the plugin's (nobody edited it);
//   - plugin equals the base: keep the copy (only the owner's edits);
//   - both changed: `git merge-file`; a clean merge is written, a conflict leaves the copy untouched and saves the
//     merge with markers in <dataFolder>/setup-merge/<path> for the owner, and the base is NOT moved on. The copy and the
//     plugin text of that moment are kept beside the base (<path>.conflict.json): when the owner has resolved it since
//     (resolvedBase), that plugin text is the base, so the same conflict does not come back at every update;
//   - no base recorded (a copy from before bases were kept): never touched; --overwrite or an edit by hand.
// Line endings do not count (git may have turned a copy into CRLF). Tested in lib/__tests__/setupMerge.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// A leading BOM does not count either: an editor (Notepad, PowerShell's Out-File) may add one to a copy, and that gave a
// false conflict on line 1.
const noBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
const lf = (s) => noBom(String(s)).replace(/\r\n/g, '\n');
/** The cap of one `git merge-file` (a hung git must not hold setup --update). */
const MERGE_TIMEOUT_MS = 60_000;

/** The merge of three texts with `git merge-file` (temp files), or null when git is missing. */
function mergeFile(local, base, upstream) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-setup-merge-'));
  try {
    const f = (name, text) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, lf(text));
      return p;
    };
    const r = spawnSync(
      'git',
      ['merge-file', '-p', '-L', 'your copy', '-L', 'base', '-L', 'plugin', f('local', local), f('base', base), f('upstream', upstream)],
      { encoding: 'utf8', windowsHide: true, timeout: MERGE_TIMEOUT_MS },
    );
    // Exit 0 = clean, 1..127 = that many conflicts, other = an error.
    if (r.error || r.status == null || r.status < 0 || r.status > 127) return null;
    return { text: r.stdout, conflicts: r.status };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * What --update does with one copy.
 * @param {{ local: string|null, base: string|null, upstream: string }} x
 * @returns {{ action: 'copy'|'same'|'update'|'own-edits'|'merged'|'conflict'|'no-base', text?: string }}
 */
function threeWay({ local, base, upstream }) {
  if (local == null) return { action: 'copy', text: upstream };
  if (lf(local) === lf(upstream)) return { action: 'same' };
  if (base == null) return { action: 'no-base' };
  if (lf(local) === lf(base)) return { action: 'update', text: upstream };
  if (lf(upstream) === lf(base)) return { action: 'own-edits' };
  const m = mergeFile(local, base, upstream);
  if (!m) return { action: 'no-base' }; // without git nothing is merged; the copy stays
  return m.conflicts === 0 ? { action: 'merged', text: m.text } : { action: 'conflict', text: m.text };
}

/** Where the base and a saved conflict of a copy live (rel: the copy's path from the project root). */
const basePath = (dataFolder, rel) => path.join(dataFolder, 'setup-base', ...rel.split('/'));
const conflictPath = (dataFolder, rel) => path.join(dataFolder, 'setup-merge', ...rel.split('/'));

/** The recorded base, or null. */
function readBase(dataFolder, rel) {
  try {
    return fs.readFileSync(basePath(dataFolder, rel), 'utf8');
  } catch {
    return null;
  }
}

const conflictRecord = (dataFolder, rel) => `${basePath(dataFolder, rel)}.conflict.json`;

/** Records the plugin text as the copy's base. An earlier conflict is then over. */
function writeBase(dataFolder, rel, text) {
  const p = basePath(dataFolder, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  fs.rmSync(conflictRecord(dataFolder, rel), { force: true });
}

/** Saves a conflict: the merge with markers for the owner, and the two texts it came from for resolvedBase. */
function writeConflict(dataFolder, rel, { merge, local, upstream }) {
  const p = conflictPath(dataFolder, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, merge);
  const record = conflictRecord(dataFolder, rel);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, JSON.stringify({ local, upstream }));
}

const hasMarkers = (text) => /^(?:<{7}|>{7})(?: |$)/m.test(lf(text));

/**
 * The plugin text a saved conflict was about, when the owner has resolved it since, or null. Resolved: the copy has no
 * conflict markers, and it changed after the conflict or is what the owner made of the saved merge (which can be the copy as
 * it was, when their own line wins). It is the new base, not the plugin text of now: a later version's changes still merge.
 */
function resolvedBase(dataFolder, rel, local) {
  const read = (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null; // error-ignored: nothing saved means nothing resolved, and the base stays
    }
  };
  let was;
  try {
    was = JSON.parse(read(conflictRecord(dataFolder, rel)));
  } catch {
    return null; // error-ignored: a record that does not parse says nothing, and the base stays
  }
  if (typeof was?.local !== 'string' || typeof was.upstream !== 'string' || hasMarkers(local)) return null;
  const saved = read(conflictPath(dataFolder, rel));
  return lf(local) !== lf(was.local) || (saved != null && lf(saved) === lf(local)) ? was.upstream : null;
}

module.exports = { threeWay, mergeFile, basePath, conflictPath, readBase, writeBase, writeConflict, resolvedBase };
