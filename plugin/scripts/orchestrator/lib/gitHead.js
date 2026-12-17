'use strict';
// =============================================================
// gitHead.js: the current branch read from the repository's HEAD file, without a git spawn (AUD-B3-7, audit bolk 3 C1:
// the push guard spent one `git rev-parse --abbrev-ref HEAD`, about 50-80 ms on Windows, on every push and track add).
// The answer is what that git call prints: the short branch name, 'HEAD' when detached, null when git fails (an unborn
// branch). Any case this reader is not sure of gives undefined, and the caller asks git as before: a git variable in the
// environment, no .git found, a reftable repository, a HEAD that is no branch, or a name git would print longer because
// another ref has the same short name (core.warnAmbiguousRefs, on by default, so every rule is checked).
// Node builtins only, never throws.
// =============================================================
const fs = require('node:fs');
const path = require('node:path');

/** The git variables that move the repository or its lookup: with any of them set git decides. */
const GIT_ENV = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_NAMESPACE'];

/** A file's text, or null when it cannot be read. */
function text(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** True when the path exists (a file or a folder). */
function exists(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false }) != null;
  } catch {
    return true; // not sure: counts as there, so the caller asks git
  }
}

/** A folder (not a file, not missing). */
function isDir(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

/** git's own validity check of a git dir (setup.c is_git_directory): HEAD here, objects/ and refs/ in the common dir. */
function validGitDir(gitDir, commonDir) {
  return text(path.join(gitDir, 'HEAD')) != null && isDir(path.join(commonDir, 'objects')) && isDir(path.join(commonDir, 'refs'));
}

/** The .git file or folder directly in `cwd`, or null (none there, or cwd may itself be a git dir). */
// AUD-B3-7 fix round 2 (security review, owner decision 17.12 option A): no walking up. git's discovery looks at each
// level for .git and for the folder itself as a bare repository (HEAD, objects/, refs/), so a planted bare repo in a
// subfolder would be the repository git uses while a walk up here read the outer .git. Only a .git directly in cwd, with
// cwd itself no git dir, answers; every other case (a subfolder, a bare repo) is null and the caller asks git.
function findDotGit(cwd) {
  const d = path.resolve(cwd);
  if (validGitDir(d, d) || exists(path.join(d, 'HEAD'))) return null; // cwd may itself be a (bare) git dir: git decides
  const g = path.join(d, '.git');
  return exists(g) ? g : null;
}

/**
 * The branch `git -C <cwd> rev-parse --abbrev-ref HEAD` would print: the short name, 'HEAD' (detached), null (git
 * fails: an unborn branch), or undefined when this reader is not sure (ask git).
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|null|undefined}
 */
function headBranch(cwd, env = process.env) {
  try {
    if (GIT_ENV.some((k) => env[k])) return undefined;
    if (!fs.statSync(path.resolve(cwd), { throwIfNoEntry: false })?.isDirectory()) return undefined; // git -C fails its own way
    const dotGit = findDotGit(cwd);
    if (!dotGit) return undefined;
    let gitDir = dotGit;
    if (fs.statSync(dotGit).isFile()) {
      // A .git file is one line, `gitdir: <path>` (git's read_gitfile); any other shape: ask git.
      const m = /^gitdir: ([^\r\n]+?)[ \t]*(?:\r?\n)?$/.exec(text(dotGit) ?? '');
      if (!m) return undefined;
      gitDir = path.resolve(path.dirname(dotGit), m[1]);
    }
    const common = text(path.join(gitDir, 'commondir'));
    const commonDir = common != null ? path.resolve(gitDir, common.trim()) : gitDir;
    // AUD-B3-7 fix round 1 (security review M): git's discovery skips a .git that is no valid git dir (is_git_directory:
    // HEAD, objects/ and refs/) and goes on to the parent, so a planted sub/.git with only a HEAD must not answer here.
    if (!validGitDir(gitDir, commonDir)) return undefined;
    if (exists(path.join(commonDir, 'reftable'))) return undefined;
    const head = text(path.join(gitDir, 'HEAD'));
    if (head == null) return undefined;
    const h = head.trim();
    if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(h)) return 'HEAD';
    const m = /^ref: refs\/heads\/(.+)$/.exec(h);
    if (!m) return undefined;
    const name = m[1];
    const packed = text(path.join(commonDir, 'packed-refs')) ?? '';
    const packedHas = (ref) => packed.split(/\r?\n/).some((l) => !l.startsWith('#') && !l.startsWith('^') && l.slice(l.indexOf(' ') + 1) === ref);
    const refThere = (ref) => exists(path.join(commonDir, ref)) || exists(path.join(gitDir, ref)) || packedHas(ref);
    if (!refThere(`refs/heads/${name}`)) return null; // unborn: git rev-parse fails
    // git's short-name rules besides refs/heads/%s (refs.c ref_rev_parse_rules); one of them taken: git prints longer.
    const others = [name, `refs/${name}`, `refs/tags/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`];
    if (others.some(refThere)) return undefined;
    return name;
  } catch {
    return undefined;
  }
}

module.exports = { headBranch, GIT_ENV };
