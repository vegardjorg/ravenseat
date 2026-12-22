// =============================================================
// reviewItemPaths.js: a review finding's file as a repo path before it goes into a task's owned_files
// (DEFER-PATH-RESOLVE-1, FR-135). Pure: the caller passes the base branch's file list.
//
// Why: reviewers often name a file by its bare name (`pushBatch.js:729`). review-item --batch, --defer-all-L and --map
// copied that into the review-rest task's owned_files, and `ravenseat add` refused the whole task ("not on the base
// branch, did you mean plugin/scripts/orchestrator/lib/pushBatch.js?"), so one loose path blocked every other finding.
// Now a name that matches exactly one base file (the whole path, or its last segments) gets that path; a bare name with
// no unique match, or a path `add` would refuse as a typo (lib/startChecks.js nearestPath, strong), is left out of
// owned_files (the finding's text keeps it). A path with a folder and no strong near match stays: it may be a new file.
// Used by cli/reviewItem.mjs. Tested in tests/orchestrator/lib/__tests__/reviewItemsResolve.test.ts.
// =============================================================
'use strict';

/**
 * The owned_files spelling of a path (cicd-RV66: the one canonical helper, lib/ownedFilesAdd.js norm, not a copy):
 * forward slashes, no "." or empty segment, a trailing "/" kept for a folder, a leading "/" and ".." kept for the checks
 * below. Required lazily, so this module stays light for callers that never resolve a path.
 */
const norm = (p) => require('./ownedFilesAdd.js').norm(p);

/**
 * The repo path for one finding file, or null to leave it out of owned_files. `baseFiles` not a list (git could not list
 * the base branch): the file as given, never a guess.
 * @param {string} file the finding's file (already a repo-relative candidate: no absolute path, no "..")
 * @param {string[] | null} baseFiles
 * @returns {{ path: string | null, from: string, how: 'exact' | 'resolved' | 'kept' | 'dropped' }}
 */
function resolveItemPath(file, baseFiles) {
  const f = norm(file);
  if (!f || !Array.isArray(baseFiles)) return { path: f || null, from: f, how: 'kept' };
  const files = baseFiles.map(norm).filter(Boolean);
  if (f.endsWith('/') || files.includes(f) || files.some((x) => x.startsWith(`${f}/`))) return { path: f, from: f, how: 'exact' };
  const tail = `/${f}`.toLowerCase();
  const hits = files.filter((x) => `/${x}`.toLowerCase().endsWith(tail));
  if (hits.length === 1) return { path: hits[0], from: f, how: 'resolved' };
  if (!f.includes('/')) return { path: null, from: f, how: 'dropped' };
  const near = require('./startChecks.js').nearestPath(f, files);
  if (near?.strong) return { path: null, from: f, how: 'dropped' };
  return { path: f, from: f, how: 'kept' };
}

/**
 * The items with their files resolved, for the owned_files step (lib/reviewItems.js ownedPlan reads `file`): a resolved
 * item gets the repo path, a dropped one no file. `text` keeps the items for the mission lines: a resolved path there
 * too, a dropped one as the reviewer wrote it. `notes` are the lines to print (one per resolved or dropped file).
 * @param {object[]} items
 * @param {string[] | null} baseFiles
 * @returns {{ owned: object[], text: object[], notes: string[] }}
 */
function resolveItems(items, baseFiles) {
  const owned = [];
  const text = [];
  const notes = [];
  for (const x of Array.isArray(items) ? items : []) {
    const raw = x?.file;
    const plain = norm(raw);
    if (!plain || plain === '-' || /^([a-z]:)?\//i.test(plain) || plain.split('/').includes('..')) {
      owned.push(x);
      text.push(x);
      continue;
    }
    const r = resolveItemPath(plain, baseFiles);
    if (r.how === 'resolved') {
      owned.push({ ...x, file: r.path });
      text.push({ ...x, file: r.path });
      notes.push(`${x.key ?? 'item'}: ${plain} is ${r.path} (the one base file with that name).`);
    } else if (r.how === 'dropped') {
      owned.push({ ...x, file: null });
      text.push(x);
      notes.push(`${x.key ?? 'item'}: ${plain} names no single file on the base branch, so it is left out of owned_files (the finding keeps it).`);
    } else {
      owned.push(x);
      text.push(x);
    }
  }
  return { owned, text, notes };
}

module.exports = { resolveItemPath, resolveItems };
