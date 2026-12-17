// =============================================================
// clients/trust.cjs: the one trust check the client bridges share (CLIENT-TRUST-SHARE-1, review rest of CLW-1:
// AG-SEC-1 and CX-SEC-1 had the same code twice, in codex/bridge.cjs and antigravity/bridge.cjs, and two copies drift).
//
// trustedPolicyPath judges a policy module by its REAL path (fs.realpathSync, so a junction or symlink inside the root
// that leads outside is refused): an absolute path, named as a policy host (POLICY_HOST), inside the real root, in no
// test folder on the way (NOT_HOST_DIRS, case folded), and a file when it exists. Two options keep each bridge's own
// rule: `allowMissing` (Codex: a path that does not exist yet passes here, requiring it fails, so the bridge exits 2)
// and `refuseWorktree` (Antigravity: a policy in a git worktree is refused, inWorktree). exitWith ends a bridge process
// once stdout and stderr have flushed. trustedProjectPath is the project-root variant for a user hook's script
// (HOOKS-1, lib/userHooks.js): inside the real project root, a file, in no git worktree. Starts no process, opens no network, writes no file.
// Tested in lib/__tests__/clientTrust.test.ts, and through both bridges in clientCodexHardening, clientCodexSec and
// antigravitySecurity.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The folder a trusted policy module must live in: plugin/scripts/orchestrator (fixtures are kept out by NOT_HOST_DIRS). */
const TRUSTED_ROOT = path.resolve(__dirname, '..', '..');
/** The naming rule for a policy host: policy.js, policyHost.cjs, policyAntigravity.js. */
const POLICY_HOST = /^policy[A-Za-z0-9]*\.c?js$/;
/** Folders whose files are never a policy host, whatever their name: test doubles such as fixtures/policyPass.cjs. */
const NOT_HOST_DIRS = new Set(['fixtures', '__tests__', '__fixtures__']);
/** How long exitWith waits for stdout and stderr to flush before it exits anyway. */
const FLUSH_MS = 500;

/**
 * The real path of file, following every link; a file that does not exist yet keeps its name under its folder's real
 * path. Null when neither can be resolved.
 */
function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    } catch {
      return null;
    }
  }
}

/**
 * True when rel (a path below the trusted root, either separator) names a policy host: the file name matches
 * POLICY_HOST and no folder on the way is a test folder (NOT_HOST_DIRS, case folded).
 */
function isPolicyHost(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!POLICY_HOST.test(parts[parts.length - 1] ?? '')) return false;
  return !parts.slice(0, -1).some((p) => NOT_HOST_DIRS.has(p.toLowerCase()));
}

/**
 * Does the real path lie in a git worktree: under `.claude/worktrees/` (the queue's layout), or below a `.git` FILE that
 * names a `worktrees/` folder (`git worktree add`; a submodule's names `modules/`). A `.git` file that cannot be read
 * counts as a worktree (fail closed).
 */
function inWorktree(real) {
  const parts = real.split(/[\\/]+/).map((p) => p.toLowerCase());
  for (let i = 0; i + 1 < parts.length; i++) if (parts[i] === '.claude' && parts[i + 1] === 'worktrees') return true;
  let dir = path.dirname(real);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try {
      stat = fs.statSync(dotGit);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) return false;
      try {
        return /^gitdir:.*[\\/]worktrees[\\/]/im.test(fs.readFileSync(dotGit, 'utf8').slice(0, 4096));
      } catch {
        return true;
      }
    }
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/**
 * The real path of the policy module when it is a trusted policy host, else null (see the head of this file).
 * @param {unknown} file the --policy argument
 * @param {string} [root] the trusted root (tests give a temp folder)
 * @param {{ allowMissing?: boolean, refuseWorktree?: boolean }} [opts]
 * @returns {string|null}
 */
function trustedPolicyPath(file, root = TRUSTED_ROOT, { allowMissing = false, refuseWorktree = false } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || !POLICY_HOST.test(path.basename(file))) return null;
  const real = realPath(path.resolve(file));
  const realRoot = realPath(path.resolve(root));
  if (!real || !realRoot) return null;
  const rel = path.relative(realRoot, real);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !isPolicyHost(rel)) return null;
  // A path that exists must be a file: require of a folder named policyX.js would load its index.js or package main.
  let stat = null;
  try {
    stat = fs.statSync(real, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
  if (stat ? !stat.isFile() : !allowMissing) return null;
  return refuseWorktree && inWorktree(real) ? null : real;
}

/**
 * The project-root variant (HOOKS-1, owner 17.12: a user hook's script): the real path of file when it is an existing
 * FILE whose REAL path lies inside the real project root (a junction or symlink that leads out is judged by where it
 * leads) and in no git worktree (a track can write the files there), else null. A relative file is taken from the root.
 * No naming rule: a hook may be any script the project keeps (.ravenseat/hooks/ by convention).
 * @param {unknown} file
 * @param {string} root the project root (the main tree)
 * @returns {string|null}
 */
function trustedProjectPath(file, root) {
  if (typeof file !== 'string' || !file || file.includes('\0') || typeof root !== 'string' || !root) return null;
  const real = realPath(path.resolve(root, file));
  const realRoot = realPath(path.resolve(root));
  if (!real || !realRoot) return null;
  const rel = path.relative(realRoot, real);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  let stat = null;
  try {
    stat = fs.statSync(real, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
  if (!stat?.isFile()) return null;
  return inWorktree(real) ? null : real;
}

/** End the process with code once stdout and stderr have flushed (at most FLUSH_MS), whatever handles are still open. */
function exitWith(code) {
  process.exitCode = code;
  let pending = 2;
  const done = () => {
    if (--pending === 0) process.exit(code);
  };
  setTimeout(() => process.exit(code), FLUSH_MS).unref();
  try {
    process.stdout.write('', done);
  } catch {
    done();
  }
  try {
    process.stderr.write('', done);
  } catch {
    done();
  }
}

module.exports = { TRUSTED_ROOT, POLICY_HOST, NOT_HOST_DIRS, FLUSH_MS, realPath, isPolicyHost, inWorktree, trustedPolicyPath, trustedProjectPath, exitWith };
