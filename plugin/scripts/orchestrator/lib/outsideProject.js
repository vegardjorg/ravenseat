// =============================================================
// outsideProject.js: is this hook surely outside any Ravenseat project? (Q-U3, owner 12.12)
//
// Why: the plugin's hooks run in EVERY project the user opens, and two of them (the push and write guards) are marked
// `"onFailure": "block"` in hooks/hooks.json. If such a hook cannot load its libraries (a broken install, a bad
// update), a block would stop every Bash, Write and Edit call in projects that never used Ravenseat. So each PreToolUse
// hook asks this first and exits 0 with no output when it says true: no other module of ours is loaded before it.
//
// Conservative: true only when nothing points at a queue. Any QUEUE_* variable, a queue.config.json (or
// .ravenseat/queue.config.json) in the working folder, RAVENSEAT_PROJECT_DIR, CLAUDE_PROJECT_DIR or one of their parent folders, or at the
// vendored location (<project>/scripts/orchestrator, two folders above the scripts), or a working folder inside a
// linked git worktree (its main tree may live elsewhere) gives false, and the hook goes on to its full check
// (lib/projectRoot.js queueActive), as before.
//
// No requires but node builtins, on purpose: this file must load when everything else is broken.
// Tested in __tests__/hooksOutsideProject.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CONFIG_NAMES = ['queue.config.json', path.join('.ravenseat', 'queue.config.json')];

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** A queue config in `dir` or a parent folder, or a linked worktree's .git file on the way up. */
function pointsAtQueue(dir) {
  let d = path.resolve(dir);
  for (let i = 0; i < 64; i++) {
    if (CONFIG_NAMES.some((n) => isFile(path.join(d, n)))) return true;
    if (isFile(path.join(d, '.git'))) return true; // a linked worktree or submodule: let the full check decide
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
  return true; // an absurdly deep path: not sure, so not outside
}

/**
 * True when this process is surely outside a Ravenseat project.
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, scriptDir?: string }} [o]
 */
function outside(o = {}) {
  try {
    const env = o.env ?? process.env;
    if (Object.keys(env).some((k) => k.startsWith('QUEUE_') && env[k])) return false;
    if (pointsAtQueue(o.cwd ?? process.cwd())) return false;
    // HN-7: both project-folder names are tested (not only the first): one more name can only give false, the safe side.
    for (const k of ['RAVENSEAT_PROJECT_DIR', 'CLAUDE_PROJECT_DIR']) if (env[k] && pointsAtQueue(env[k])) return false;
    // Vendored: <project>/scripts/orchestrator (also inside a worktree under .claude/worktrees/<name>).
    const scriptDir = path.resolve(o.scriptDir ?? path.join(__dirname, '..'));
    const vendored = path.resolve(scriptDir, '..', '..');
    if (CONFIG_NAMES.some((n) => isFile(path.join(vendored, n)))) return false;
    const main = vendored.split(`${path.sep}.claude${path.sep}worktrees${path.sep}`)[0];
    if (main !== vendored && CONFIG_NAMES.some((n) => isFile(path.join(main, n)))) return false;
    return true;
  } catch {
    return false; // error-ignored: not sure, so the hook runs its full check
  }
}

module.exports = { outside };
