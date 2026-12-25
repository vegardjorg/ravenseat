// =============================================================
// lib/pathKey.js: one comparable form for a path, for every guard that asks "is this the same file" or "is this inside
// that folder" (ARK-1 T4, architecture review C).
//
//   abs(p, { platform })            absolute, "/" separators, no trailing slash; on win32 Git Bash's /c/x is C:/x
//   asOpened(p, { platform })       abs, with each name as Windows opens it (windowsNames: no trailing dot, space or
//                                   stream); on other platforms it is abs
//   readings(p, roots, { platform })  what a write check compares: [p, ...roots] as abs, and on win32 as asOpened too
//   key(p, { platform, real })      abs, then the real path of the longest part that exists (a link or junction into a
//                                   folder compares as that folder), then case folded where the file system folds
//   keys(p, o)                      both forms a guard checks: the folders resolved with the last part as written, and
//                                   the whole path resolved (a file link compares both as its name and as its target);
//                                   on win32 each also as Windows opens it (windowsNames)
//   folds(platform)                 win32 and darwin fold case by default (NTFS, APFS); linux does not
//   rel(p, root, o) / rels(...)     the path below root in key form ("a/b", "" for root itself), or null when outside;
//                                   rels gives it for every form in keys
//   inside(a, b, o)                 a is b or below it (in key form)
//   shown(p, root, o)               the path as a message shows it: below root in the case it was written, else abs
//   localPath(p, platform)          Git Bash's /c/x and a file URL's /c:/x as C:/x, a bare drive as its root
//   localPaths(p, base, o)          every absolute place p can name from the folder base (on win32 /x/... has two)
//
// Why: the guards each lower-cased "on Windows" only, so on macOS a write to `claude.md` passed the protection for
// `CLAUDE.md` in a main tree spelled the same way, and the same for a folder named in another case. `platform` is
// injectable so the tests can run the macOS rules anywhere. The real path uses the host's file system whatever
// `platform` says; `real: false` skips it (a path that is only text).
// Pure apart from fs.realpathSync and fs.lstatSync (no writes); never throws.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Does the platform's default file system fold case? */
const folds = (platform = process.platform) => platform === 'win32' || platform === 'darwin';

/** Absolute with "/" separators and no trailing slash; on win32 Git Bash's /c/x is C:/x. */
function abs(p, { platform = process.platform } = {}) {
  let s = String(p ?? '');
  if (platform === 'win32') {
    const gb = /^\/([a-zA-Z])(\/|$)/.exec(s);
    if (gb) s = `${gb[1]}:/${s.slice(3)}`;
  }
  // win32 rules for a win32 path also when the host is not Windows (a simulated platform in tests, CI on Linux):
  // path.resolve on Linux reads "C:/x" as a relative name. On a Windows host path.win32 is path, so nothing changes.
  const resolve = platform === 'win32' ? path.win32.resolve : path.resolve;
  return resolve(s).replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
}

/**
 * The path as Windows opens it: it drops the dots and spaces at the end of a name, so "queue.json." and "issues /x" are
 * queue.json and issues/x there. A colon after a name starts an NTFS stream of the same file, so it is cut too; the
 * drive's colon stays. Every part is read so on win32 ("." and ".." stay); other platforms keep the path.
 * Give it an absolute path (abs), where ".." is resolved: "a/:x/.." is a, not the folder above it. A part that would
 * become empty or only dots ("..:x") stays as written, so it can never climb out of a guarded folder. A last part of
 * only spaces ("queue.json/ ") is no name, so it goes with its separator.
 */
function windowsNames(p, platform = process.platform) {
  const text = String(p);
  if (platform !== 'win32') return p;
  const drive = /^(?:[\\/]{2}[?.][\\/])?[A-Za-z]:/.exec(text)?.[0] ?? '';
  let end = text.length;
  for (;;) {
    const cut = Math.max(text.lastIndexOf('/', end - 1), text.lastIndexOf('\\', end - 1));
    if (cut <= drive.length || !/^\.? +$/.test(text.slice(cut + 1, end))) break;
    end = cut;
  }
  const name = (part) => part.split(':')[0].replace(/(?<![. ])[. ]+$/, '');
  return drive + text.slice(drive.length, end).replace(/[^\\/]+/g, (part) => (/^[. ]*(?::|$)/.test(part) ? part : name(part)));
}

/**
 * WIN-NAMES-ALL-1: the absolute path of the file a write of `p` opens (abs, then windowsNames); the write checks
 * compare it next to the path as written (readings). A space before the drive is no part of the name, so the path stays
 * absolute.
 */
function asOpened(p, { platform = process.platform } = {}) {
  const text = String(p ?? '');
  return windowsNames(abs(platform === 'win32' ? text.replace(/^\s+(?=[A-Za-z]:[\\/])/, '') : text, { platform }), platform);
}

/**
 * The readings a write check compares, each as [file, ...roots]: as written, and on win32 also as Windows opens it
 * (asOpened) when that differs. Both count: cmd writes CLAUDE.md for "CLAUDE.md.", while Node opens a link named "x." by
 * that very name and so writes to its target. A root that is not set is null.
 */
function readings(p, roots = [], { platform = process.platform } = {}) {
  const by = (form) => [p, ...roots].map((x) => (x ? form(x, { platform }) : null));
  const written = by(abs);
  if (platform !== 'win32') return [written];
  const opened = by(asOpened);
  return opened.every((x, i) => x === written[i]) ? [written] : [written, opened];
}

/** A drive alone, as abs writes its root ("C:"). Read as a path it is the process's own folder on that drive. */
const DRIVE = /^[A-Za-z]:$/;

/**
 * The real path of the longest part of `a` (abs form) that exists, with the rest appended as written. A drive alone is
 * read as its root, and nothing is above it (its dirname is ".", the folder of the process).
 */
function realOf(a) {
  const parts = [];
  let cur = a;
  for (let i = 0; i < 256; i++) {
    const drive = DRIVE.test(cur);
    try {
      const r = fs.realpathSync.native(drive ? `${cur}/` : cur).replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
      return parts.length ? `${r}/${parts.reverse().join('/')}` : r;
    } catch {
      const up = path.posix.dirname(cur);
      if (drive || up === cur || !up) return a; // nothing of it exists: as written
      parts.push(path.posix.basename(cur));
      cur = up;
    }
  }
  return a;
}

/** The comparable form of a path (see the header). */
function key(p, { platform = process.platform, real = true } = {}) {
  const a = abs(p, { platform });
  const r = real ? realOf(a) : a;
  return folds(platform) ? r.toLowerCase() : r;
}

/**
 * Both comparable forms of a file path, without repeats: the folders resolved with the last part as written (a
 * `CLAUDE.md` that is a link to `AGENTS.md` is still named CLAUDE.md), then the whole path resolved (a link that points
 * at a guarded file is that file). On win32 each of them also as Windows opens it (windowsNames), resolved again: a link
 * named "x." is followed by that very name, and a dot, space or stream after it is cut from the file behind the link. A
 * guard checks each; an ordinary path has no more forms than before.
 */
function keys(p, { platform = process.platform, real = true } = {}) {
  const a = abs(p, { platform });
  if (!real) return [key(a, { platform, real: false })];
  const out = new Set();
  const add = (x) => {
    const parent = path.posix.dirname(x);
    const leafAsWritten = parent === x || DRIVE.test(x) ? realOf(x) : `${realOf(parent).replace(/\/$/, '')}/${path.posix.basename(x)}`;
    for (const form of [leafAsWritten, realOf(x)]) {
      if (out.has(form)) continue;
      out.add(form);
      const opened = windowsNames(form, platform);
      if (opened !== form) add(opened);
    }
  };
  add(a);
  return [...new Set([...out].map((s) => (folds(platform) ? s.toLowerCase() : s)))];
}

/** Every form of `p` below `root` (keys), in key form ("" for root itself); empty when it is not inside. */
function rels(p, root, o = {}) {
  if (!p || !root) return [];
  const r = key(root, o);
  const base = r.endsWith('/') ? r : `${r}/`; // a drive root ("c:/") already ends with one
  const out = [];
  for (const k of keys(p, o)) {
    const x = k === r ? '' : k.startsWith(base) ? k.slice(base.length) : null;
    if (x != null && !out.includes(x)) out.push(x);
  }
  return out;
}

/** `p` below `root` in key form ("" for root itself), or null when it is not inside. */
const rel = (p, root, o = {}) => rels(p, root, o)[0] ?? null;

/** `a` is `b` or inside it. */
const inside = (a, b, o = {}) => rel(a, b, o) != null;

/**
 * The path as a message shows it: below root in the case it was written (the same number of trailing parts as rel
 * gives), else the absolute path.
 */
function shown(p, root, o = {}) {
  const r = rel(p, root, o);
  const a = abs(p, o);
  if (r == null || r === '') return a;
  const n = r.split('/').length;
  return a.split('/').slice(-n).join('/');
}

/**
 * A path as Windows opens it: Git Bash's `/c/x` and a file URL's `/c:/x` are `C:/x`, and a bare drive is its root (Node
 * reads `C:` as the hook process's own folder). Other platforms keep the path.
 */
function localPath(p, platform = process.platform) {
  if (platform !== 'win32') return p;
  return p.replace(/^[\\/]+([a-z]:)(?=[\\/]|$)/i, '$1').replace(/^[\\/]([a-z])(?=[\\/]|$)/i, '$1:').replace(/^[a-z]:$/i, '$&/');
}

/** Is the folder there? One that cannot be looked at counts as there. */
function isThere(dir) {
  try {
    fs.lstatSync(dir);
    return true;
  } catch (e) {
    return e?.code !== 'ENOENT';
  }
}

/**
 * Every place a path can name from the folder `base`, absolute: localPath's reading, and for `/x/...` on Windows also the
 * folder `x` on base's own drive, which is what a Windows program opens. A guard judges each and the strictest answer
 * wins. The second counts only when its first folder is there: else it names no file, and an ordinary `/c/...` would be
 * judged as a path outside the project too.
 */
function localPaths(p, base, { platform = process.platform, exists = isThere } = {}) {
  const { resolve, parse, sep } = platform === 'win32' ? path.win32 : path.posix;
  const local = resolve(base, localPath(p, platform));
  const asWritten = resolve(base, p);
  if (platform !== 'win32' || asWritten === local || !/^[\\/][a-z](?:[\\/]|$)/i.test(p)) return [local];
  const { root } = parse(asWritten);
  return exists(root + asWritten.slice(root.length).split(sep)[0]) ? [local, asWritten] : [local];
}

module.exports = { folds, abs, windowsNames, asOpened, readings, key, keys, rel, rels, inside, shown, localPath, localPaths };
