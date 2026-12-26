// =============================================================
// cli/unlock.mjs: `ravenseat unlock`, the owner's way to see and release the queue lock (<dataFolder>/.lockState).
//
// A live holder on this machine is never taken over (lib/queueLock.js), so a command that hangs holding the lock stops
// every other command until someone decides. That someone is the owner:
//   ravenseat unlock                      prints the holder, changes nothing
//   ravenseat unlock --force --by owner   releases it. The holder keeps running but stops at its next ownership check: it
//                                  publishes nothing more and leaves the lock alone. Between its check and its rename
//                                  it can still publish once, which is why this is the owner's call and not a rule.
// Like the other owner overrides: --by is owner or theBoard, it is refused from inside a track worktree whatever --by
// says (a track can type --by owner too), and the push guard denies the whole command to queue agents (it is not in
// lib/pushGuard.js AGENT_QUEUE_COMMANDS, and --force and --by owner are denied by themselves).
//
// Used by: queue.mjs. Tested in: lib/__tests__/queueLock.test.ts (the CLI) and lib/__tests__/unlock.test.ts (runsHere,
// trackPlaceOf).
// =============================================================

import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { a, CLI, die, FOLDER, LOCK, PREFIX, require, val } from './context.mjs';

const QL = require('./lib/queueLock.js');
const PI = require('./lib/pidIdentity.js');
const PR = require('./lib/projectRoot.js');
const OWNER_BY = new Set(['owner', 'theBoard']);

/**
 * Why `cwd` counts as a track's place, or null (the same question cli/taskEdit.mjs asks for a locked field).
 * B7-TIDY-SWEEP-SAFE (audit bolk 7, 2.7): a queue branch, and also ANY linked worktree (lib/projectRoot.js gitTree: its
 * .git is a file pointing at another main tree), so a detached HEAD or a worktree-agent-* branch in an agent's worktree
 * is refused too. The owner releases the lock from the main checkout.
 * @param {string} cwd
 * @param {{ prefix?: string, branchOf?: (cwd: string) => string|null }} [o] branchOf: the tests' seam for git
 */
export function trackPlaceOf(cwd, { prefix = PREFIX, branchOf = gitBranch } = {}) {
  const branch = branchOf(cwd);
  if (branch && branch.startsWith(prefix) && branch.length > prefix.length) return `branch ${branch}`;
  const tree = PR.gitTree(cwd);
  if (tree && !PR.samePath(tree.top, tree.main)) return `a linked worktree (${tree.top}${branch && branch !== 'HEAD' ? `, branch ${branch}` : ', detached'})`;
  return null;
}

function gitBranch(cwd) {
  try {
    return execFileSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
    }).trim();
  } catch {
    return null; // Not a git tree: not a track worktree either.
  }
}

/**
 * Does this token's process run on this machine right now? B7-TIDY-SWEEP-SAFE (audit bolk 7, section 3): the pid
 * identity rule (lib/pidIdentity.js holderAlive, the token's pid AND start), not a bare pid: a token from before the last
 * boot whose pid now belongs to another process reads as gone, as lib/queueLock.js itself judges it.
 * @param {{ owner?: { hostname?: string, pid?: unknown, started?: string } | null }} t
 * @param {{ hostname?: string, alive?: (holder: { pid: unknown, started?: string }) => boolean }} [o] seams for tests
 */
export function runsHere(t, { hostname = os.hostname(), alive = (h) => PI.holderAlive(h) } = {}) {
  return t?.owner?.hostname === hostname && alive({ pid: t.owner.pid, started: t.owner.started });
}

/** One line per token in the lock, with whether its pid lives when this machine can tell. */
function holderLines(state) {
  const age = `${Math.round(state.ageMs / 1000)} s old`;
  if (!state.tokens.length) return [`  no readable owner (an old lock, or a holder just starting), ${age}`];
  return state.tokens.map((t) => {
    const here = t.owner?.hostname === os.hostname();
    return `  ${QL.holderText(t)}, ${age}: ${!here ? 'cannot be asked from this host' : runsHere(t) ? 'alive' : 'gone'}`;
  });
}

export function cmdUnlock() {
  const force = a.includes('--force');
  if (force && !OWNER_BY.has(String(val('--by') ?? '').trim()))
    die(`${CLI} unlock --force needs --by owner: releasing the lock is the owner's decision. ` +
        "From chat: --by owner with the owner's chat line in --owner-said passes it (no board or terminal step). Nothing was changed.",
    );
  const track = force ? trackPlaceOf(process.cwd()) : null;
  if (track) die(`${CLI} unlock --force cannot be run from inside a track worktree (${track}); ask the owner (ravenseat question).`);

  const state = QL.readState(LOCK);
  if (!state) {
    console.log(`No lock held on ${FOLDER}.`);
    return;
  }
  console.log(`The lock on ${FOLDER}:`);
  for (const l of holderLines(state)) console.log(l);
  if (!force) {
    console.log(`To release it: ${CLI} unlock --force --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}. A live holder then stops at its next write.`);
    return;
  }
  const running = state.tokens.some((t) => runsHere(t));
  const r = QL.forceRelease(LOCK, state);
  console.log(r.removed ? 'Released.' : `Took out ${r.taken} token(s); another process holds the lock now.`);
  if (running) console.log('The holder is still running: it stops at its next ownership check and writes nothing more.');
}
