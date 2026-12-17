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
  worktreeList,
} from '../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';
import { execFileSync } from 'node:child_process';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';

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
