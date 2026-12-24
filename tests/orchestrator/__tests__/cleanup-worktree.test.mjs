// Unit test for the decision in cleanup-worktree.mjs (vitest; the include pattern covers .test.mjs).
// Only the pure functions are tested here; the cleanup itself has been shown with a real merge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import {
  isUnder,
  fingerprint,
  shouldCleanUp,
  removeLinkOnly,
  removeFolderTree,
  assess,
  agentUnlockFor,
  cleanupRegistered,
  cleanupWorktree,
  worktreeList,
} from '../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';

const requireCjs = createRequire(import.meta.url);

const ok = {
  underWorktreesFolder: true,
  locked: false,
  isCurrentDirectory: false,
  merged: true,
  forNew: false,
  dirty: 0,
  realLinkFolder: null,
};

test('everything in order: clean up', () => {
  expect(shouldCleanUp(ok)).toEqual({ cleanup: true, reason: 'merged, clean and unlocked' });
});

test('a locked worktree is never cleaned up', () => {
  const r = shouldCleanUp({ ...ok, locked: true });
  expect(r.cleanup).toBe(false);
  expect(r.reason).toBe('locked');
});

test('a dirty worktree is not cleaned up (count and boolean)', () => {
  expect(shouldCleanUp({ ...ok, dirty: 3 }).cleanup).toBe(false);
  expect(shouldCleanUp({ ...ok, dirty: 3 }).reason).toMatch(/uncommitted changes \(3\)/);
  expect(shouldCleanUp({ ...ok, dirty: true }).cleanup).toBe(false);
  expect(shouldCleanUp({ ...ok, dirty: false }).cleanup).toBe(true);
});

test('unknown git status (negative or missing) does not count as clean', () => {
  expect(shouldCleanUp({ ...ok, dirty: -1 }).cleanup).toBe(false);
  expect(shouldCleanUp({ ...ok, dirty: undefined }).cleanup).toBe(false);
});

test('not merged: not cleaned up', () => {
  const r = shouldCleanUp({ ...ok, merged: false });
  expect(r.cleanup).toBe(false);
  expect(r.reason).toBe('not merged');
});

test('the current directory is not cleaned up', () => {
  const r = shouldCleanUp({ ...ok, isCurrentDirectory: true });
  expect(r.cleanup).toBe(false);
  expect(r.reason).toBe('is the current directory');
});

test('a real node_modules folder (not a link) stops the cleanup', () => {
  const r = shouldCleanUp({ ...ok, realLinkFolder: 'node_modules' });
  expect(r.cleanup).toBe(false);
  expect(r.reason).toBe('node_modules is not a link');
});

test('outside .claude/worktrees/ is never cleaned up, and that check comes before everything else', () => {
  const r = shouldCleanUp({ ...ok, underWorktreesFolder: false, locked: true });
  expect(r.cleanup).toBe(false);
  expect(r.reason).toBe('not under .claude/worktrees/');
});

test('recently changed (below the minimum age) is not cleaned up', () => {
  expect(shouldCleanUp({ ...ok, forNew: true }).cleanup).toBe(false);
});

test('locked comes before dirty (cheap reason first)', () => {
  expect(shouldCleanUp({ ...ok, locked: true, dirty: 5 }).reason).toBe('locked');
});

test('isUnder: only paths INSIDE the root, never the root itself or a neighbor with the same prefix', () => {
  const root = path.resolve('/x/example/.claude/worktrees');
  expect(isUnder(path.join(root, 'agent-a'), root)).toBe(true);
  expect(isUnder(root, root)).toBe(false);
  expect(isUnder(path.resolve('/x/example/.claude/worktrees-other/agent-a'), root)).toBe(false);
  expect(isUnder(path.resolve('/x/example'), root)).toBe(false);
});


test('fingerprint counts the entries in each shared folder, -1 when it is missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-fp-'));
  try {
    fs.mkdirSync(path.join(root, 'node_modules', 'a'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', 'b'), { recursive: true });
    expect(fingerprint(root, ['node_modules', 'web/node_modules'])).toEqual({
      node_modules: 2,
      'web/node_modules': -1,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- Deleting paths with shell characters (review 2026-11-02, section 4: "folder with & in the path") ----
// `cmd /c rmdir /s /q C:\dev\R&D\...` without quotes splits at `&` and deletes C:\dev\R. The cleanup now uses fs
// (removeLinkOnly, removeFolderTree) with no shell at all. Proven in a temp folder: a sibling "R" that a split command would
// hit, and a link target outside the worktree, both survive.

function shellTrap(name) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-rm-'));
  const victim = path.join(base, 'R'); // what `rmdir /s /q <base>\R&D...` would delete after the split
  fs.mkdirSync(victim);
  fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep');
  const target = path.join(base, 'target'); // the main tree's shared folder
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'shared.txt'), 'shared');
  const wt = path.join(base, name, 'wt');
  fs.mkdirSync(path.join(wt, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'sub', 'f.txt'), 'x');
  const link = path.join(wt, 'node_modules');
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  return { base, victim, target, wt, link };
}

for (const name of ['R&D', 'R&D app æøå (x) 100%', 'a^b!c']) {
  test(`removeLinkOnly and removeFolderTree are safe with "${name}" in the path`, () => {
    const t = shellTrap(name);
    try {
      removeLinkOnly(t.link);
      expect(fs.existsSync(t.link)).toBe(false);
      expect(fs.readFileSync(path.join(t.target, 'shared.txt'), 'utf8')).toBe('shared');
      removeFolderTree(t.wt);
      expect(fs.existsSync(t.wt)).toBe(false);
      expect(fs.readFileSync(path.join(t.victim, 'keep.txt'), 'utf8')).toBe('keep');
      expect(fs.readFileSync(path.join(t.target, 'shared.txt'), 'utf8')).toBe('shared');
    } finally {
      fs.rmSync(t.base, { recursive: true, force: true });
    }
  });
}

test('removeFolderTree removes a link inside the tree as a link and never empties its target', () => {
  const t = shellTrap('R&D');
  try {
    removeFolderTree(t.wt); // the link is still there (deleteRest only runs when no link points out, this is the fallback)
    expect(fs.existsSync(t.wt)).toBe(false);
    expect(fs.readFileSync(path.join(t.target, 'shared.txt'), 'utf8')).toBe('shared');
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test('removeLinkOnly refuses a real folder (never a recursive delete)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-rm-'));
  try {
    const real = path.join(base, 'R&D', 'node_modules');
    fs.mkdirSync(real, { recursive: true });
    fs.writeFileSync(path.join(real, 'a.txt'), 'a');
    expect(() => removeLinkOnly(real)).toThrow();
    expect(fs.readFileSync(path.join(real, 'a.txt'), 'utf8')).toBe('a');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isUnder sees through another spelling of the same folder (a link here, a short 8.3 path on a Windows runner)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-alias-'));
  try {
    const real = path.join(base, 'real');
    const worktree = path.join(real, '.claude', 'worktrees', 'a');
    fs.mkdirSync(worktree, { recursive: true });
    const alias = path.join(base, 'alias');
    fs.symlinkSync(real, alias, 'junction');
    expect(isUnder(worktree, path.join(alias, '.claude', 'worktrees'))).toBe(true);
    expect(isUnder(path.join(base, 'other'), path.join(alias, '.claude', 'worktrees'))).toBe(false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---- TIDY-LOCK-1: --unlock-agent-locked (Claude Code locks each agent worktree and never unlocks it) ----
const AGENT = 'claude agent agent-e6f7d591891494877 (pid 7171)';

/** A temporary repo on main with an agent worktree under .claude/worktrees/ (zero commits, so merged), locked as given. */
function lockedRepo(lockReason) {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-unlock-')));
  const main = path.join(top, 'repo');
  fs.mkdirSync(main);
  copyRepo(main, { branch: 'main', files: { 'README.md': 'x\n', '.gitignore': '.claude/\nnode_modules\n' }, message: 'start' });
  const g = (...args) => execFileSync('git', args, { cwd: main, stdio: 'pipe', encoding: 'utf8', env: cleanGitEnv() });
  const wt = path.join(main, '.claude', 'worktrees', 'agent-e6f7d591891494877');
  g('worktree', 'add', '-q', wt, '-b', 'worktree-agent-e6f7d591891494877', 'main');
  g('worktree', 'lock', '--reason', lockReason, wt);
  const w = worktreeList(main).find((x) => x.path.toLowerCase() === path.resolve(wt).toLowerCase());
  return { top, main, g, wt, w };
}
const okUnlock = { ok: true, agentId: 'e6f7d591891494877', reason: 'a Claude Code agent lock with no live agent' };

test('the porcelain keeps the lock reason; agentUnlockFor refuses a manual lock, an active task and a fresh transcript', () => {
  const r = lockedRepo(AGENT);
  try {
    expect(r.w).toMatchObject({ locked: true, lockReason: AGENT });
    const now = Date.now();
    expect(agentUnlockFor({ ...r.w, lockReason: 'owner keeps this one' }, { main: r.main, tasks: [], times: new Map(), now })).toMatchObject({ ok: false, agentId: null });
    const active = agentUnlockFor(r.w, { main: r.main, tasks: [{ id: 'T-1', status: 'running', agent: 'agent-e6f7d591891494877' }], times: new Map(), now });
    expect(active.ok).toBe(false);
    expect(active.reason).toMatch(/active task T-1/);
    const fresh = agentUnlockFor(r.w, { main: r.main, tasks: [], times: new Map([['e6f7d591891494877', now - 600e3]]), now });
    expect(fresh.reason).toMatch(/transcript changed within 3 h/);
    expect(agentUnlockFor(r.w, { main: r.main, tasks: [], times: new Map(), now }).ok).toBe(true);
    expect(agentUnlockFor({ ...r.w, locked: false }, { main: r.main })).toBeNull();
  } finally {
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('without --unlock-agent-locked an agent-locked worktree stays untouched; a refused agent lock names its reason', () => {
  const r = lockedRepo(AGENT);
  try {
    expect(assess(r.w, { against: 'main', main: r.main }).reason).toBe('locked');
    expect(cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main }).status).toBe('skipped');
    const refused = { ok: false, agentId: 'e6f7d591891494877', reason: 'the agent belongs to the active task T-2' };
    expect(assess(r.w, { against: 'main', main: r.main, unlockAgentLocked: true, unlock: refused }).reason).toBe('locked: the agent belongs to the active task T-2');
    expect(fs.existsSync(r.wt)).toBe(true);
    expect(r.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);
  } finally {
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('a manual lock stays even with --unlock-agent-locked', () => {
  const r = lockedRepo('owner keeps this one');
  try {
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main, unlockAgentLocked: true });
    expect(res.status).toBe('skipped');
    expect(fs.existsSync(r.wt)).toBe(true);
    expect(r.g('worktree', 'list', '--porcelain')).toContain('locked owner keeps this one');
  } finally {
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('with --unlock-agent-locked a merged, clean agent-locked worktree is unlocked and removed, its link target untouched', () => {
  const r = lockedRepo(AGENT);
  try {
    const shared = path.join(r.main, 'node_modules');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'sentinel.txt'), 'keep me\n');
    fs.symlinkSync(shared, path.join(r.wt, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main, unlockAgentLocked: true, unlock: okUnlock });
    expect(res.status, res.message).toBe('removed');
    expect(fs.existsSync(r.wt)).toBe(false);
    expect(r.g('worktree', 'list')).not.toContain('agent-e6f7d591891494877');
    expect(fs.readFileSync(path.join(shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  } finally {
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

// ---- B7-TIDY-SWEEP-SAFE: the out-link check runs before git worktree remove; the age rule ignores the folder's own mtime ----
const junction = (at, target) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

/** lockedRepo without the lock, with the main tree's node_modules (a sentinel) linked into the worktree. */
function plainRepo() {
  const r = lockedRepo(AGENT);
  r.g('worktree', 'unlock', r.wt);
  const shared = path.join(r.main, 'node_modules');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'sentinel.txt'), 'keep me\n');
  junction(path.join(r.wt, 'node_modules'), shared);
  const w = worktreeList(r.main).find((x) => x.path.toLowerCase() === path.resolve(r.wt).toLowerCase());
  return { ...r, shared, w };
}

/** Every file in the worktree (not through a link) and its HEAD and logs/HEAD set back `hours`; the root keeps its mtime. */
function ageFiles(wt, hours) {
  const when = new Date(Date.now() - hours * 3600e3);
  const gd = path.resolve(wt, fs.readFileSync(path.join(wt, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/m)[1].trim());
  for (const f of [path.join(gd, 'HEAD'), path.join(gd, 'logs', 'HEAD')]) if (fs.existsSync(f)) fs.utimesSync(f, when, when);
  const stack = [wt];
  while (stack.length) {
    const d = stack.pop();
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(p);
      else fs.utimesSync(p, when, when);
    }
  }
}

test('a folder link out of the worktree besides the shared links stops it before git worktree remove; nothing is unlinked', () => {
  const r = plainRepo();
  const outside = path.join(r.top, 'package-src');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'index.js'), 'keep\n');
  try {
    // An ignored package link (a monorepo junction), so the worktree stays clean and assess says yes.
    fs.mkdirSync(path.join(r.main, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(r.main, '.git', 'info', 'exclude'), '\npkg\n');
    junction(path.join(r.wt, 'pkg'), outside);
    expect(assess(r.w, { against: 'main', main: r.main }).cleanup).toBe(true);
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main });
    expect(res.status).toBe('skipped');
    expect(res.message).toMatch(/folder link points out of the worktree/);
    expect(res.unlinked).toEqual([]);
    // Untouched: still registered, both links in place, their targets whole.
    expect(r.g('worktree', 'list')).toContain('agent-e6f7d591891494877');
    expect(fs.lstatSync(path.join(r.wt, 'pkg')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(r.wt, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(outside, 'index.js'), 'utf8')).toBe('keep\n');
    // With only the shared link left, the same worktree goes, and the shared folder stays.
    removeLinkOnly(path.join(r.wt, 'pkg'));
    const again = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main });
    expect(again.status, again.message).toBe('removed');
    expect(fs.existsSync(r.wt)).toBe(false);
    expect(fs.readFileSync(path.join(r.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  } finally {
    if (fs.existsSync(path.join(r.wt, 'pkg'))) removeLinkOnly(path.join(r.wt, 'pkg'));
    if (fs.existsSync(path.join(r.wt, 'node_modules'))) removeLinkOnly(path.join(r.wt, 'node_modules'));
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('a git status that really fails keeps the worktree, its links and its unsaved work', () => {
  const r = plainRepo();
  try {
    fs.writeFileSync(path.join(r.wt, 'unsaved.txt'), 'not committed\n');
    const index = execFileSync('git', ['rev-parse', '--git-path', 'index'], { cwd: r.wt, stdio: 'pipe', encoding: 'utf8', env: cleanGitEnv() }).trim();
    fs.writeFileSync(path.resolve(r.wt, index), 'not an index');
    expect(assess(r.w, { against: 'main', main: r.main })).toEqual({ cleanup: false, reason: 'unknown status (git status failed)' });
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main });
    expect(res.status).toBe('skipped');
    expect(fs.lstatSync(path.join(r.wt, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(r.wt, 'unsaved.txt'), 'utf8')).toBe('not committed\n');
  } finally {
    if (fs.existsSync(path.join(r.wt, 'node_modules'))) removeLinkOnly(path.join(r.wt, 'node_modules'));
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('with a minimum age, only a fresh root mtime (a junction just removed) does not keep a worktree; a fresh file does', () => {
  const r = plainRepo();
  try {
    ageFiles(r.wt, 5);
    // A fresh file keeps it (content unchanged, so git status stays clean).
    fs.utimesSync(path.join(r.wt, 'README.md'), new Date(), new Date());
    const kept = assess(r.w, { against: 'main', minAgeHours: 3, main: r.main });
    expect(kept).toMatchObject({ cleanup: false, reason: 'changed recently (below the minimum age)' });
    // Every file old; the root's own mtime is fresh (a sweep just removed and re-made a link in it).
    ageFiles(r.wt, 5);
    fs.utimesSync(r.wt, new Date(), new Date());
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 3, main: r.main });
    expect(res.status, res.message).toBe('removed');
    expect(fs.existsSync(r.wt)).toBe(false);
    expect(fs.readFileSync(path.join(r.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  } finally {
    if (fs.existsSync(path.join(r.wt, 'node_modules'))) removeLinkOnly(path.join(r.wt, 'node_modules'));
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

test('a removal that fails after the unlock locks the worktree again with the original reason', () => {
  const r = lockedRepo(AGENT);
  try {
    let lockedDuring = null;
    const removeImpl = (w) => {
      lockedDuring = r.g('worktree', 'list', '--porcelain').includes(`locked ${AGENT}`);
      return { status: 'skipped', message: `${w.path}: refused` };
    };
    const res = cleanupRegistered(r.w, { against: 'main', minAgeHours: 0, main: r.main, unlockAgentLocked: true, unlock: okUnlock, removeImpl });
    expect(res.status).toBe('skipped');
    expect(lockedDuring).toBe(false);
    expect(fs.existsSync(r.wt)).toBe(true);
    expect(r.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);
  } finally {
    fs.rmSync(r.top, { recursive: true, force: true });
  }
});

// ---- GITFLOW-2B: cleanup after a squash merge (merge.strategy squash) -----------------------------------------------
// A squash commit has one parent, so a merged task's tip is no ancestor of the base; tidy, cleanup-worktree and the
// merge's own branch delete asked `git merge-base --is-ancestor` / `git branch -d` and kept every squash-merged worktree
// and branch. These temp repos lock: (1) tidy removes a squash-merged worktree, its branch and a squash-merged branch
// with no worktree (-D); (2) an unmerged branch and the same squash without merge.strategy squash stay; (3) a branch that
// moved after its squash stays; (4) assess (the merge's cleanup) and deleteMergedBranch (the merge's branch delete).
const TIDY = requireCjs('../../../plugin/scripts/orchestrator/lib/tidy.js');
const BM = requireCjs('../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const SQUASH = { merge: { strategy: 'squash' } };
const PLAIN = { merge: { strategy: 'merge' } };

function squashRepo() {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-squash-')));
  const root = path.join(top, 'repo');
  fs.mkdirSync(root);
  copyRepo(root, { branch: 'main', files: { 'README.md': 'x\n', '.gitignore': 'node_modules\n.claude/\n' }, message: 'start' });
  const run = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8', env: cleanGitEnv() }).trim();
  const g = (...args) => run(root, ...args);
  const wts = path.join(root, '.claude', 'worktrees');
  fs.mkdirSync(wts, { recursive: true });
  /** A worktree on branch `name` with `commits` commits of its own. */
  const worktree = (name, commits = 1) => {
    const wt = path.join(wts, name.replace('/', '-'));
    g('worktree', 'add', '-q', wt, '-b', name, 'main');
    for (let i = 0; i < commits; i++) {
      fs.writeFileSync(path.join(wt, `${name.replace('/', '-')}-${i}.txt`), `${i}\n`);
      run(wt, 'add', '.');
      run(wt, 'commit', '-q', '-m', `${name} ${i}`);
    }
    return { wt, tip: run(wt, 'rev-parse', 'HEAD') };
  };
  /** The queue's squash merge: one commit with one parent on main, Queue-Task and Queue-Tip in its trailer. */
  const squash = (branch, id) => {
    const tip = g('rev-parse', `refs/heads/${branch}`);
    g('merge', '-q', '--squash', branch);
    g('commit', '-q', '-m', BM.withTipTrailer(`Squash ${id} (${id})\n\nQueue-Task: ${id}`, tip));
    return tip;
  };
  const branches = () => g('branch', '--format=%(refname:short)').split('\n').map((s) => s.trim()).filter(Boolean);
  const opts = (config) => ({ main: root, base: 'main', prefix: 'queue/', tasks: [], cwd: root, minAgeHours: 0, sharedLinks: ['node_modules'], config });
  const read = (args) => {
    try {
      return run(root, ...args);
    } catch {
      return null;
    }
  };
  const byPath = (list, p) => list.find((x) => path.resolve(x.path).toLowerCase() === path.resolve(p).toLowerCase());
  return { top, root, g, run, worktree, squash, branches, opts, read, byPath };
}

test('GITFLOW-2B: tidy removes a squash-merged worktree, its branch and a squash-merged branch with no worktree; unmerged ones stay', () => {
  const p = squashRepo();
  try {
    const done = p.worktree('queue/S-1', 2);
    p.squash('queue/S-1', 'S-1');
    const open = p.worktree('queue/U-1');
    const gone = p.worktree('queue/S-2');
    p.g('worktree', 'remove', gone.wt);
    p.squash('queue/S-2', 'S-2');
    p.g('branch', 'queue/U-2', open.tip); // unmerged, no worktree

    const picture = TIDY.scan(p.opts(SQUASH));
    expect(p.byPath(picture.worktrees, done.wt)).toMatchObject({ merged: true, squashTip: done.tip, removable: true });
    expect(p.byPath(picture.worktrees, open.wt).reason).toBe('not merged');
    expect(picture.branches.map((b) => b.name)).toEqual(['queue/S-2']);

    const r = TIDY.execute(p.opts(SQUASH));
    expect(r.stopped).toBeNull();
    expect(fs.existsSync(done.wt)).toBe(false);
    expect(fs.existsSync(open.wt)).toBe(true);
    const left = p.branches();
    expect(left).not.toContain('queue/S-1');
    expect(left).not.toContain('queue/S-2');
    expect(left).toEqual(expect.arrayContaining(['queue/U-1', 'queue/U-2']));
  } finally {
    fs.rmSync(p.top, { recursive: true, force: true });
  }
});

test('GITFLOW-2B: without merge.strategy squash the same squash commit counts for nothing; a branch moved after its squash stays', () => {
  const p = squashRepo();
  try {
    const done = p.worktree('queue/S-3');
    p.squash('queue/S-3', 'S-3');
    const w = p.byPath(TIDY.scan(p.opts(PLAIN)).worktrees, done.wt);
    expect(w).toMatchObject({ merged: false, squashTip: null });
    TIDY.execute(p.opts(PLAIN));
    expect(fs.existsSync(done.wt)).toBe(true);
    expect(p.branches()).toContain('queue/S-3');

    // A commit on the branch after the squash: its new tip is in no squash commit, so it is not merged and -D refuses.
    const tip = done.tip;
    fs.writeFileSync(path.join(done.wt, 'late.txt'), 'late\n');
    p.run(done.wt, 'add', 'late.txt');
    p.run(done.wt, 'commit', '-q', '-m', 'late');
    expect(p.byPath(TIDY.scan(p.opts(SQUASH)).worktrees, done.wt).reason).toBe('not merged');
    const git = (args) => {
      try {
        return { ok: true, out: p.g(...args), error: '' };
      } catch (e) {
        return { ok: false, out: '', error: String(e?.message) };
      }
    };
    const d = TIDY.deleteBranch(git, 'queue/S-3', tip);
    expect(d.ok).toBe(false);
    expect(d.error).toMatch(/moved after its squash merge/);
    expect(p.branches()).toContain('queue/S-3');
  } finally {
    fs.rmSync(p.top, { recursive: true, force: true });
  }
});

test('GITFLOW-2B: assess sees a squash-merged worktree as merged, also a detached one at an older commit (branchTip)', () => {
  const p = squashRepo();
  try {
    const done = p.worktree('queue/S-5', 2);
    const detached = path.join(p.root, '.claude', 'worktrees', 'detached-5');
    p.g('worktree', 'add', '-q', '--detach', detached, p.run(done.wt, 'rev-parse', 'HEAD~1'));
    p.squash('queue/S-5', 'S-5');
    const list = worktreeList(p.root);
    const w = list.find((x) => x.branch === 'queue/S-5');
    const dw = p.byPath(list, detached);
    expect(assess(w, { against: 'main', main: p.root, squashConfig: SQUASH }).cleanup).toBe(true);
    expect(assess(w, { against: 'main', main: p.root, squashConfig: PLAIN }).reason).toBe('not merged');
    expect(assess(dw, { against: 'main', main: p.root, squashConfig: SQUASH }).reason).toBe('not merged');
    expect(assess(dw, { against: 'main', main: p.root, squashConfig: SQUASH, branchTip: done.tip }).cleanup).toBe(true);
  } finally {
    fs.rmSync(p.top, { recursive: true, force: true });
  }
});

test('GITFLOW-2B: deleteMergedBranch (the merge): -d for a merged branch, -D for a squash-merged one, kept otherwise', () => {
  const p = squashRepo();
  try {
    const s = p.worktree('queue/S-6');
    p.g('worktree', 'remove', s.wt);
    p.squash('queue/S-6', 'S-6');
    const u = p.worktree('queue/U-6');
    p.g('worktree', 'remove', u.wt);
    const del = (b, cfg) => TIDY.deleteMergedBranch(p.read, b, { base: 'main', cfg });
    expect(del('queue/U-6', SQUASH)).toEqual({ deleted: false, squash: false });
    expect(del('queue/S-6', PLAIN)).toEqual({ deleted: false, squash: false });
    expect(del('queue/S-6', SQUASH)).toEqual({ deleted: true, squash: true });
    p.g('branch', 'queue/M-6', 'main');
    // A merged branch the config protects is kept, as in every other tidy delete (branchKeepReason).
    expect(del('queue/M-6', { ...SQUASH, excludeBranches: ['queue/M-6'] })).toEqual({ deleted: false, squash: false });
    expect(del('queue/M-6', { ...SQUASH, productionBranch: 'queue/M-6' })).toEqual({ deleted: false, squash: false });
    expect(p.branches()).toContain('queue/M-6');
    expect(del('queue/M-6', SQUASH)).toEqual({ deleted: true, squash: false });
    const left = p.branches();
    expect(left).toContain('queue/U-6');
    expect(left).not.toContain('queue/S-6');
    expect(left).not.toContain('queue/M-6');
  } finally {
    fs.rmSync(p.top, { recursive: true, force: true });
  }
});

// ---- WT-BUSY-1: a live run of the gate queue keeps the worktree it uses ----------------------------------------------
const GQ = requireCjs('../../../plugin/scripts/orchestrator/lib/gateQueue.js');
const DEAD_PID = 2 ** 30; // no process has it (Windows pids stay far lower, Linux ends at 2^22)

/** plainRepo with a gate queue folder of its own; `hold` writes one holder row in slot 0 of the fast lane. */
function busyRepo() {
  const r = plainRepo();
  const root = path.join(r.top, 'gate-queue');
  const before = { QUEUE_GATE_QUEUE: process.env.QUEUE_GATE_QUEUE, QUEUE_GATE_QUEUE_DIR: process.env.QUEUE_GATE_QUEUE_DIR };
  Object.assign(process.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: root });
  // A live process that is neither this one nor its parent (those are the merge's own rows).
  // hermetic-env: it only sleeps; it reads no environment variable and starts nothing.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const slot = path.join(root, 'fast', 'slot-0');
  const hold = (who) => {
    fs.mkdirSync(slot, { recursive: true });
    const row = { project: 'demo', kind: 'heavy', pid: child.pid, started: new Date(Date.now() + 1000).toISOString(), staleSec: 300, ...who };
    fs.writeFileSync(path.join(slot, 'holder.json'), typeof who === 'string' ? who : JSON.stringify(row));
  };
  const end = () => {
    child.kill();
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (fs.existsSync(path.join(r.wt, 'node_modules'))) removeLinkOnly(path.join(r.wt, 'node_modules'));
    fs.rmSync(r.top, { recursive: true, force: true });
  };
  return { ...r, child, slot, hold, end, branch: 'worktree-agent-e6f7d591891494877' };
}

test('WT-BUSY-1: a merged worktree stays while a live run names it or works in it, and the next cleanup after the run removes it', () => {
  const r = busyRepo();
  try {
    const clean = () => cleanupWorktree(r.branch, { against: 'main', main: r.main });
    for (const who of [{ command: `npx vitest run --root ${r.wt}` }, { command: 'npx vitest run a.test.ts', cwd: r.wt }]) {
      r.hold(who);
      const kept = clean(); // the merge gets an answer at once: no throw, no wait
      expect(kept.status).toBe('skipped');
      expect(kept.message).toContain(`a live heavy run (pid ${r.child.pid}) still uses it; the next sweep after the run removes it`);
      expect(kept.message).not.toContain('\n');
      expect(fs.lstatSync(path.join(r.wt, 'node_modules')).isSymbolicLink()).toBe(true);
    }
    fs.rmSync(r.slot, { recursive: true });
    const gone = clean();
    expect(gone.status, gone.message).toBe('removed');
    expect(fs.existsSync(r.wt)).toBe(false);
  } finally {
    r.end();
  }
});

test('WT-BUSY-1: an agent-locked worktree (the merge removes it through tidy) stays for a live run too, still locked', () => {
  const r = busyRepo();
  try {
    r.g('worktree', 'lock', '--reason', AGENT, r.wt);
    r.hold({ cwd: r.wt });
    const o = {
      main: r.main, base: 'main', prefix: 'queue/', tasks: [], cwd: r.main, minAgeHours: 0, agentMinAgeHours: 0,
      sharedLinks: ['node_modules'], unlockAgentLocked: true, onlyAgentLocked: true, transcriptsDir: null, config: null,
    };
    expect(TIDY.tidyBranch(r.branch, o).join('\n')).toMatch(/kept: a live heavy run/);
    expect(r.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);
    fs.rmSync(r.slot, { recursive: true });
    expect(TIDY.tidyBranch(r.branch, o).join('\n')).toMatch(/removed\./);
    expect(fs.existsSync(r.wt)).toBe(false);
  } finally {
    r.end();
  }
});

for (const [what, row] of [
  ['a row whose process is dead', (r) => ({ pid: DEAD_PID, cwd: r.wt })],
  ['a live run in another folder', (r) => ({ command: `npx vitest run --root ${r.wt}b`, cwd: r.main })],
  ['a row that cannot be read', () => 'not json'],
  ['no gate queue at all', null],
])
  test(`WT-BUSY-1: ${what} does not keep the worktree`, () => {
    const r = busyRepo();
    try {
      if (row) r.hold(row(r));
      const res = cleanupWorktree(r.branch, { against: 'main', main: r.main });
      expect(res.status, res.message).toBe('removed');
      expect(fs.existsSync(r.wt)).toBe(false);
    } finally {
      r.end();
    }
  });

test('WT-BUSY-1: busyRun knows the task of the branch and a cut command, and never counts the caller or a stopped heartbeat', () => {
  const wt = path.resolve('/x/demo/.claude/worktrees/agent-abc123');
  const cfg = { projectName: 'demo', branchPrefix: 'queue/' };
  const busy = (row) => TIDY.busyRun(wt, { branch: 'queue/T-1', cfg, rows: [{ pid: DEAD_PID, project: 'demo', ...row }] });
  expect(busy({ track: 'T-1', kind: 'quick' })).toMatch(/a live quick run/);
  expect(busy({ track: 'T-1', project: 'other' })).toBeNull();
  expect(busy({ track: 'T-2' })).toBeNull();
  expect(busy({ command: 'npx vitest run --root C:\\X\\demo\\.claude\\worktrees\\agent-abc…' })).toMatch(/a live test run/);
  expect(busy({ command: 'npx vitest run --root /x/.claude/worktrees/agent-abd…' })).toBeNull();
  expect(busy({ pid: process.pid, cwd: wt })).toBeNull();
  const r = busyRepo();
  try {
    r.hold({ cwd: r.wt });
    expect(TIDY.busyRun(r.wt)).toMatch(/a live heavy run/);
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(path.join(r.slot, 'holder.json'), old, old);
    expect(GQ.heldBy(path.dirname(r.slot), 1)).toEqual([]);
    expect(TIDY.busyRun(r.wt)).toBeNull();
  } finally {
    r.end();
  }
});
