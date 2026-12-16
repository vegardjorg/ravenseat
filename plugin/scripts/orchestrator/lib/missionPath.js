'use strict';
// =============================================================
// missionPath.js: the one rule for "is a task's one-line mission a file we may read" (MISSION-PATH-1, audit
// AU-SEC-20261211 F-865). Used by the CLI (cli/context.mjs missionFile: ask, batch, triage, run ...) and the board
// (queue-board/data/state.mjs missionFor). Before this, the CLI read any path.resolve(root, mission) that existed, so a
// mission such as an absolute path outside the project, `../../x` or `.env` was read and printed.
//
// The rule, for each root (the tree we run in, then the main tree, then the queue's data folder only when it lies
// outside both, HOTFIX-142):
//   1. names: only .md, .txt or .json; no hidden part (`.env`, `.claude`, `.git`) except under the queue's own mission
//      folders (`scripts/.queue/mission`, `scripts/.queue/missions`, or the data folder's); no .env style file
//      (secretScan.isEnvFile) and no credential, secret or key file name;
//   2. the resolved path lies under the root (stops `..` and absolute paths elsewhere);
//   3. no part under the root is a symlink or junction (lstat), and the real path is exactly the real root + the same
//      parts (catches 8.3 short names, other case and links step 3 did not see; same as /api/doc).
// A refused path is never read: the caller treats the mission as plain text.
// =============================================================
const fs = require('node:fs');
const path = require('node:path');
const { isEnvFile } = require('./secretScan.js');

const EXTENSIONS = /\.(md|txt|json)$/i;
const DEFAULT_HIDDEN_DIRS = ['scripts/.queue/mission', 'scripts/.queue/missions'];
// Credential, secret and key names: a word anywhere in the name for the clear ones, the whole stem for the short ones.
const SECRET_WORD = /(^|[^a-z0-9])(credentials?|private[-_]?keys?|service[-_]?accounts?|id_(rsa|dsa|ecdsa|ed25519))([^a-z0-9]|$)/i;
const SECRET_STEM = /^(secrets?|keys?|tokens?|api[-_]?keys?|apikeys?|passwords?|auth)$/i;

const slash = (p) => String(p).replace(/\\/g, '/');
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * The folders (repo-relative, forward slashes) where hidden parts are allowed: the defaults plus `<dataFolder>/mission`
 * and `<dataFolder>/missions` when the data folder lies under `root`.
 */
function hiddenDirsFor(root, dataFolder) {
  const out = [...DEFAULT_HIDDEN_DIRS];
  if (root && dataFolder) {
    const rel = slash(path.relative(root, dataFolder));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) out.push(`${rel}/mission`, `${rel}/missions`);
  }
  return [...new Set(out)];
}

/**
 * Why the repo-relative path `rel` (forward or back slashes) may not be read as a mission, or null when its names pass.
 * Only names: containment and links are checked by resolveMissionPath.
 */
function nameError(rel, { hiddenDirs = DEFAULT_HIDDEN_DIRS } = {}) {
  const r = slash(rel);
  if (!r) return 'empty path';
  if (/[\u0000-\u001f\u007f]/.test(r)) return 'control characters';
  const parts = r.split('/');
  if (parts.some((d) => d === '' || d === '.' || d === '..')) return '. and .. and empty parts are not allowed';
  const base = parts[parts.length - 1];
  if (!EXTENSIONS.test(base)) return 'only .md, .txt and .json are read';
  if (isEnvFile(base)) return 'an env file is never read';
  const stem = base.replace(EXTENSIONS, '');
  if (SECRET_WORD.test(base) || SECRET_STEM.test(stem)) return 'a credential, secret or key file is never read';
  // Hidden parts are allowed only inside the matched mission folder's own parts (`scripts/.queue/mission`).
  const dir = fold(parts.slice(0, -1).join('/'));
  let allowedParts = 0;
  for (const h of hiddenDirs) {
    const f = fold(slash(h).replace(/\/+$/, ''));
    if (dir === f || dir.startsWith(`${f}/`)) allowedParts = Math.max(allowedParts, f.split('/').length);
  }
  if (parts.some((d, i) => i >= allowedParts && d.startsWith('.'))) return 'hidden files and folders are not read';
  if (parts.some((d) => /~\d/.test(d))) return 'short file names (8.3) are not allowed';
  return null;
}

/**
 * The roots to try: the given ones, then the data folder itself when it lies outside all of them (HOTFIX-142: a queue
 * kept outside the project, such as QUEUE_DIR or a temp copy, writes its mission files there, for example batch pack's
 * `<data>/mission/<id>.md`). Inside a root the data folder adds nothing: the root and hiddenDirsFor cover it.
 */
function rootsFor(roots, dataFolder) {
  const list = [...new Set((roots ?? []).filter(Boolean))];
  if (dataFolder) {
    const data = path.resolve(dataFolder);
    const inside = list.some((r) => {
      const root = fold(path.resolve(r));
      const d = fold(data);
      return d === root || d.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
    });
    if (!inside) list.push(data);
  }
  return list;
}

/**
 * The real path of the mission file `mission` points to, or why not.
 * @param {string} mission the task's mission (a one-line path, or text)
 * @param {{ roots: string[], dataFolder?: string }} opts the roots in order (tree we run in, main tree; then the data
 *   folder when it lies outside them)
 * @returns {{ file: string, root: string } | { refused: string } | null} null: not a one-line path or no such file
 */
function resolveMissionPath(mission, { roots, dataFolder } = {}) {
  const s = String(mission ?? '').trim();
  if (!s || s.includes('\n')) return null;
  let refused = null;
  for (const root of rootsFor(roots, dataFolder)) {
    const filePath = path.resolve(root, s);
    if (!filePath.startsWith(root + path.sep)) {
      refused ??= 'outside the project';
      continue;
    }
    const rel = path.relative(root, filePath);
    const why = nameError(rel, { hiddenDirs: hiddenDirsFor(root, dataFolder) });
    if (why) {
      refused ??= why;
      continue;
    }
    try {
      const realRoot = fs.realpathSync.native(root);
      const parts = rel.split(path.sep);
      let here = realRoot;
      let linked = false;
      for (const d of parts) {
        here = path.join(here, d);
        if (fs.lstatSync(here).isSymbolicLink()) {
          linked = true;
          break;
        }
      }
      if (linked) {
        refused ??= 'a link on the way';
        continue;
      }
      const real = fs.realpathSync.native(here);
      if (real !== path.join(realRoot, ...parts)) {
        refused ??= 'the real path differs';
        continue;
      }
      if (fs.statSync(real).isFile()) return { file: real, root };
    } catch {
      /* does not exist here */
    }
  }
  return refused ? { refused } : null;
}

/**
 * The mission text: the text itself when it spans lines, the file's text when it is a path the rule allows, otherwise
 * null (a refused path, a missing file or an empty mission is never read). Used by hook-context.mjs classFor.
 * @param {string} mission the task's mission (a one-line path, or text)
 * @param {{ roots: string[], dataFolder?: string }} opts as for resolveMissionPath
 * @returns {string | null}
 */
function readMissionText(mission, opts = {}) {
  const s = String(mission ?? '');
  if (s.includes('\n')) return s;
  const found = resolveMissionPath(s, opts);
  if (!found?.file) return null;
  try {
    return fs.readFileSync(found.file, 'utf8');
  } catch {
    return null; // error-ignored: removed between the check and the read; the caller falls back to o.class
  }
}

// nameError, hiddenDirsFor and DEFAULT_HIDDEN_DIRS stay inside: no caller uses them, and their tests go through
// resolveMissionPath (MISSION-PATH-1 review).
module.exports = { resolveMissionPath, readMissionText };
