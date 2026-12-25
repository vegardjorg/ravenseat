// =============================================================
// scratchRoots.js: where a task's prompts, work folder and kept results are (SCRATCH-OUT-TEMP).
//
// The default scratchpad is <data folder>/mission/tracks: prompts, review packages and a copy of each result, so a reboot
// or a temp cleanup does not take them. The tracks' own work folders (<root>/<id>/) are then in the temp folder, for every
// track: launched, in the chat or run by hand (owner answers SCRATCH-WRITE-1 and SCRATCH-OUT-TEMP.fixcap0). Any other
// scratchpad (named, or saved on the task) is its own work root, as before.
//
// `at` is { folder: the queue data folder, gitRoot: the main tree } plus ownRunFolder's options.
// Used by: cli/tracks.mjs, hook-after-compact.mjs, hook-time.mjs, prepare-track.mjs, queue-takeover.mjs, lib/tidy.js,
// queue-board/data/tracks.mjs. Tested in tests/orchestrator/lib/__tests__/scratchFolder.test.ts.
// =============================================================
'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Under mission/ (the store family of the files agents read by path), so git and the guards treat it as the data folder.
 * Never a folder named "scratchpad": the shell rules let writes into one through (lib/orchShellRule.js, lib/promptShape.js).
 */
const defaultScratch = (folder) => path.join(folder, 'mission', 'tracks');

/** Is `root` the default scratchpad of this data folder? */
const isDefaultScratch = (root, folder) =>
  typeof root === 'string' && root !== '' && require('./projectRoot.js').samePath(root, defaultScratch(folder));

/**
 * WIN-NAMES-ALL-1: a run folder in the temp folder that only this user can open. Where users share the temp folder (Linux,
 * macOS: `uid` is set) another user can make <tmp>/queue-track/<name> first, and then read or swap the mission. So it is
 * used only when it and its parent are real folders of this user's own, the parent not writable and the folder not open to
 * others; else a new folder with a random name (mode 0700). On Windows the temp folder is the user's own already.
 * `make: false` only looks: nothing is made, and null when the folder is not there or not this user's own.
 * @param {string} name
 * @param {{ tmpdir?: string, uid?: number|null, fsImpl?: object, make?: boolean }} [o] all but `make` for the tests
 */
function ownRunFolder(name, { tmpdir = os.tmpdir(), uid = process.getuid?.() ?? null, fsImpl = fs, make = true } = {}) {
  const parent = path.join(tmpdir, 'queue-track');
  const dir = path.join(parent, name);
  if (uid == null) return dir;
  const own = (p, closed) => {
    try {
      if (make) fsImpl.mkdirSync(p, { mode: 0o700 });
    } catch {
      // error-ignored: there already (the check below), or it cannot be made (then the check fails)
    }
    try {
      const st = fsImpl.lstatSync(p);
      return st.isDirectory() && st.uid === uid && !(st.mode & closed);
    } catch {
      return false; // error-ignored: a folder that cannot be checked is not used
    }
  };
  if (own(parent, 0o022) && own(dir, 0o077)) return dir;
  return make ? fsImpl.mkdtempSync(path.join(tmpdir, 'queue-track-')) : null;
}

/**
 * The temp folder for this project's work folders, one per project. TEMP-ROOT-1: the drive letter counts as a capital one,
 * so a process started in c:\ and one in C:\ have the same folder.
 */
const tempRunFolder = ({ gitRoot, ...o }) => {
  const root = path.resolve(gitRoot).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  return ownRunFolder(`${path.basename(gitRoot)}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`, o);
};

/**
 * The root of the tracks' own work folders (<root>/<id>/, the mission's <folder>) for a scratchpad root. Claude Code
 * refuses an isolated agent's writes in the main checkout, and the data folder lies there.
 */
const workRootFor = (scratch, { folder, ...o }) => (isDefaultScratch(scratch, folder) ? tempRunFolder(o) : scratch);

/**
 * Report roots with the temp work root in front when the default scratchpad is one of them: the track's own folder (its
 * judgement and plans) wins over the copy in the data folder, which is never newer (keepCopies).
 */
function withWorkRoot(roots, at) {
  const list = (roots ?? []).filter(Boolean);
  return list.some((r) => isDefaultScratch(r, at.folder)) ? [tempRunFolder({ ...at, make: false }), ...list].filter(Boolean) : list;
}

/**
 * Is `root` a folder ownRunFolder gives: one in <temp>/queue-track, or <temp>/queue-track-<random>? By its place, not its
 * name in full, so a work folder made with another spelling of the project's path is one too.
 */
function isTempRunFolder(root, { tmpdir = os.tmpdir() } = {}) {
  const { samePath } = require('./projectRoot.js');
  const parent = path.dirname(path.resolve(root));
  return samePath(parent, path.join(tmpdir, 'queue-track')) || (samePath(parent, tmpdir) && /^queue-track-[A-Za-z0-9]+$/.test(path.basename(root)));
}

/**
 * The roots where a round's prompt may be, for prepare-track, which is given the work root: the root itself, then the
 * default scratchpad. Not a temp work folder: every track can write there, so a prompt in it can be another track's. The
 * same for <temp>/queue-track itself (prepare-track with no --scratchpad) when the task has the default scratchpad saved.
 * TEMP-ROOT-1: any other root counts whatever is saved, since `resume --scratchpad X` does not save X.
 */
function promptRoots(root, saved, at) {
  const kept = defaultScratch(at.folder);
  const { samePath } = require('./projectRoot.js');
  const shared = isDefaultScratch(saved, at.folder) && samePath(root, path.join(at.tmpdir ?? os.tmpdir(), 'queue-track'));
  return shared || isTempRunFolder(root, at) || samePath(root, kept) ? [kept] : [root, kept];
}

/** The same path under another root, or null when `file` is not inside `from`. */
function moved(file, from, to) {
  if (!file || !from || !to) return null;
  const rel = path.relative(path.resolve(from), path.resolve(file));
  return rel && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel) ? path.join(to, rel) : null;
}

/**
 * Where keepCopies put the copy of `file`, a result file in a temp work root, or null. Also when that work root is gone
 * (a reboot cleared the temp folder): then the owner check of tempRunFolder finds nothing where users share the temp
 * folder (Linux, macOS), so the work root is the nearest folder above the file that ownRunFolder can give (isTempRunFolder:
 * <temp>/queue-track/<name>, or <temp>/queue-track-<random>). Only a path: nothing in the temp folder is read.
 * @param {string|null|undefined} file
 * @param {{ folder: string, gitRoot: string, tmpdir?: string, uid?: number|null, fsImpl?: object }} at
 */
function keptCopyOf(file, at) {
  if (!file) return null;
  const to = defaultScratch(at.folder);
  const now = tempRunFolder({ ...at, make: false });
  const fromNow = moved(file, now, to);
  if (fromNow) return fromNow;
  for (let dir = path.dirname(path.resolve(file)); path.dirname(dir) !== dir; dir = path.dirname(dir))
    if (isTempRunFolder(dir, at)) return moved(file, dir, to);
  return null;
}

/**
 * The files keepCopies copies: the ones findTrackReport (lib/logic/resume.js) reads, report.md being the old name. The names
 * match exactly, so no other file in the default scratchpad is written over.
 */
const RESULT_FILES = ['track-result.md', 'report.md', 'handover.md'];

/** Is `file` a result file inside task `id`'s own folder under `from`: <id>/ or a fix round's <id>-r<N>/? */
function ownResult(file, from, id) {
  const [folder, ...rest] = path.relative(path.resolve(from), path.resolve(file)).split(path.sep);
  return require('./logic/resume.js').trackFolderRound(folder, id) != null && RESULT_FILES.includes(rest.at(-1));
}

/**
 * Copies a track's result files from its work folder to the same place in the default scratchpad. The track chooses the
 * path (draft-result --out), so only ownResult is copied: never over another track's prompt or result. The copy gets the
 * original's time, rounded down, so the original stays the newest while it is there. Agent text, so it is stored through
 * lib/storeText.js; no link is followed. A copy that fails is one line, never a stop.
 * @param {(string|null|undefined)[]} files @param {{ id: string, from: string|null, to: string, fsImpl?: typeof fs }} o
 * @returns {string[]} the warning lines
 */
function keepCopies(files, { id, from, to, fsImpl = fs }) {
  const warnings = [];
  for (const file of files) {
    const kept = moved(file, from, to);
    if (!kept || !ownResult(file, from, id)) continue;
    try {
      const st = fsImpl.lstatSync(file, { throwIfNoEntry: false });
      if (!st) continue;
      if (!st.isFile()) throw new Error('not a plain file');
      const raw = fsImpl.readFileSync(file, 'utf8');
      const ST = require('./storeText.js');
      const stored = ST.forStore(raw);
      if (raw.length > ST.MAX_INPUT || stored.withheld) throw new Error(stored.withheld ? 'the redaction failed' : 'too large');
      fsImpl.mkdirSync(path.dirname(kept), { recursive: true });
      fsImpl.writeFileSync(kept, stored.text);
      const time = Math.floor(st.mtimeMs) / 1000;
      fsImpl.utimesSync(kept, time, time);
    } catch (e) {
      warnings.push(`Warning: no copy of ${file} in ${path.dirname(kept)}: ${e?.code ?? e?.message ?? e}`);
    }
  }
  return warnings;
}

module.exports = { defaultScratch, isDefaultScratch, ownRunFolder, tempRunFolder, workRootFor, withWorkRoot, promptRoots, moved, keptCopyOf, keepCopies };
