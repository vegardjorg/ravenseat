// =============================================================
// tidy.test.ts: `ravenseat tidy` (lib/tidy.js and cli/tidy.mjs), roadmap 1b.
//
// Why: tidy deletes folders and branches, which cannot be undone. Each rule that keeps something has its own test
// here, against temporary repos under the OS temp folder (never the real project): dirty, not merged, locked and
// active-task worktrees stay, also with --yes; a junction's target is never followed; a folder with another link inside
// is skipped and named; no terminal and no --yes deletes nothing; only `git branch -d`, so an unmerged branch stays;
// the main checkout is never touched.
// On Windows the links are junctions (fs.symlinkSync, no process), elsewhere directory symlinks: the same rule, the link kind the
// platform has.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as CW from '../../../../plugin/scripts/orchestrator/cleanup-worktree.mjs';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { project as qaProject, registerTempCleanup, task as qaTask } from '../../__tests__/helpers/queueAttemptProject';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/tidy.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QG = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const WIN = process.platform === 'win32';
const temporary: string[] = [];
afterAll(() => {
  // Links first, as links (never a recursive delete through a junction), then the folders.
  for (const m of temporary) {
    try {
      const stack = [m];
      while (stack.length) {
        const d = stack.pop() as string;
        for (const n of fs.readdirSync(d)) {
          const p = path.join(d, n);
          const st = fs.lstatSync(p);
          if (st.isSymbolicLink()) T.removeLinkOnly(p);
          else if (st.isDirectory()) stack.push(p);
        }
      }
      fs.rmSync(m, { recursive: true, force: true });
    } catch {
      // best effort in the temp folder
    }
  }
});

/** A link to a folder: a junction on Windows (as prepare-track makes), a directory symlink elsewhere. */
function link(at: string, target: string) {
  fs.symlinkSync(target, at, WIN ? 'junction' : 'dir');
}

/**
 * Makes a worktree old as a whole: its folder, its HEAD and logs/HEAD and every file in it (never through a link).
 * TIDY-STALE-1: the age rule reads the newest file, so aging only the folder and HEAD no longer makes it old.
 */
function ageTree(wt: string, when: Date) {
  const m = fs.readFileSync(path.join(wt, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/m);
  const gd = path.resolve(wt, (m as RegExpMatchArray)[1].trim());
  for (const f of [path.join(gd, 'HEAD'), path.join(gd, 'logs', 'HEAD')]) if (fs.existsSync(f)) fs.utimesSync(f, when, when);
  const stack = [wt];
  while (stack.length) {
    const d = stack.pop() as string;
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(p);
      else fs.utimesSync(p, when, when);
    }
  }
  fs.utimesSync(wt, when, when);
}

/** The index file of a linked worktree (in the repo's .git/worktrees/<name>/). */
const indexOf = (wt: string) =>
  path.resolve(wt, execFileSync('git', ['rev-parse', '--git-path', 'index'], { cwd: wt, stdio: 'pipe', encoding: 'utf8' }).trim());

/** A temporary project: a repo on main with one commit, a data folder, a config, and a folder for worktrees. */
function project() {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tidy-')));
  temporary.push(top);
  const root = path.join(top, 'repo');
  fs.mkdirSync(root);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe', encoding: 'utf8' });
  // SPD-4: a copy of a per-worker template (main with README.md and .gitignore) instead of init + add + commit.
  copyRepo(root, { branch: 'main', files: { 'README.md': 'x\n', '.gitignore': 'node_modules\ndata/\n' }, message: 'start' });
  // The shared folder the worktrees link to, as the main tree's node_modules, with a sentinel file.
  const shared = path.join(root, 'node_modules');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'sentinel.txt'), 'keep me\n');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', tidy: { minAgeHours: 0 } }));
  const wts = path.join(top, 'tester');
  fs.mkdirSync(wts);

  /** A worktree on a new branch; merged: its commit is merged into main; withLink: a node_modules junction. */
  const worktree = (name: string, { merged = true, commit = true, withLink = true } = {}) => {
    const wt = path.join(wts, name);
    g('worktree', 'add', '-q', wt, '-b', name, 'main');
    const gw = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: wt, stdio: 'pipe' });
    if (commit) {
      fs.writeFileSync(path.join(wt, `${name}.txt`), `${name}\n`);
      gw('add', `${name}.txt`);
      gw('commit', '-q', '-m', name);
      if (merged) g('merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
    }
    if (withLink) link(path.join(wt, 'node_modules'), shared);
    return wt;
  };
  const opts = (extra: object = {}) => ({ main: root, base: 'main', prefix: 'queue/', tasks: [], cwd: root, minAgeHours: 0, sharedLinks: ['node_modules'], dataFolder: data, ...extra });
  const env = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(data, 'times.jsonl') };
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'tidy', ...args], { encoding: 'utf8', env, cwd: root, input: '' });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const branches = () => g('branch', '--format=%(refname:short)').split('\n').map((s) => s.trim()).filter(Boolean);
  return { top, root, g, wts, shared, data, worktree, opts, cli, branches };
}

describe('ravenseat tidy: what is never deleted', () => {
  it('dirty, not merged, locked and active-task worktrees stay; a merged, clean one goes', () => {
    const p = project();
    const gone = p.worktree('queue/done-1'.replace('/', '-'));
    const dirty = p.worktree('dirty-1');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'not committed\n');
    const unmerged = p.worktree('unmerged-1', { merged: false });
    const locked = p.worktree('locked-1');
    p.g('worktree', 'lock', locked);
    const active = p.worktree('queue/A-1'.replace('/', '-'));
    const tasks = [{ id: 'A-1', status: 'running', branch: 'queue-A-1' }];

    const picture = T.scan(p.opts({ tasks }));
    const by = (wt: string) => picture.worktrees.find((w: { path: string }) => w.path.toLowerCase() === wt.toLowerCase());
    expect(by(gone).removable).toBe(true);
    expect(by(dirty).reason).toMatch(/uncommitted/);
    expect(by(unmerged).reason).toBe('not merged');
    expect(by(locked).reason).toBe('locked');
    expect(by(active).reason).toMatch(/active task A-1/);

    const r = T.execute(p.opts({ tasks }));
    expect(fs.existsSync(gone)).toBe(false);
    for (const wt of [dirty, unmerged, locked, active]) expect(fs.existsSync(wt), wt).toBe(true);
    expect(fs.existsSync(path.join(dirty, 'wip.txt'))).toBe(true);
    expect(r.skipped.map((s: { reason: string }) => s.reason).join(' | ')).toMatch(/not merged/);
  });

  it('the same rules hold through the command with --yes', () => {
    const p = project();
    const gone = p.worktree('merged-2');
    const dirty = p.worktree('dirty-2');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'x\n');
    const unmerged = p.worktree('unmerged-2', { merged: false });
    const locked = p.worktree('locked-2');
    p.g('worktree', 'lock', locked);
    const r = p.cli('--execute', '--yes');
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(gone), r.out).toBe(false);
    for (const wt of [dirty, unmerged, locked]) expect(fs.existsSync(wt), `${wt}\n${r.out}`).toBe(true);
    expect(r.out).toMatch(/Removed/);
    expect(r.out).toMatch(/not merged/);
  });

  it('a junction target is never followed: the sentinel in the shared folder survives', () => {
    const p = project();
    const wt = p.worktree('linked-3');
    expect(fs.existsSync(path.join(wt, 'node_modules', 'sentinel.txt'))).toBe(true);
    const r = T.execute(p.opts());
    expect(r.stopped).toBeNull();
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('a folder with another link inside is skipped, named, and left as it was', () => {
    const p = project();
    const wt = p.worktree('extra-4');
    const outside = path.join(p.top, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'other-sentinel.txt'), 'x\n');
    // Under data/ (ignored), so the worktree is clean and only the link can stop it.
    fs.mkdirSync(path.join(wt, 'data'));
    link(path.join(wt, 'data', 'other'), outside);
    const r = T.execute(p.opts());
    const s = r.skipped.find((x: { name: string }) => x.name.includes('extra-4'));
    expect(s?.reason).toMatch(/another link inside: data\/other/);
    expect(fs.existsSync(wt)).toBe(true);
    // Left exactly as it was: its node_modules link is still there too.
    expect(fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(outside, 'other-sentinel.txt'))).toBe(true);
    expect(p.branches()).toContain('extra-4');
  });

  it('no terminal and no --yes: nothing is deleted, and it says so', () => {
    const p = project();
    const wt = p.worktree('merged-5');
    p.g('branch', 'queue/M-5');
    const r = p.cli('--execute');
    expect(r.out).toMatch(/Nothing was deleted/);
    expect(fs.existsSync(wt)).toBe(true);
    expect(p.branches()).toEqual(expect.arrayContaining(['merged-5', 'queue/M-5']));
  });

  it('only git branch -d: an unmerged queue branch stays, a merged one with no worktree goes', () => {
    const p = project();
    p.g('branch', 'queue/M-6');
    p.g('checkout', '-q', '-b', 'queue/U-6');
    fs.writeFileSync(path.join(p.root, 'u6.txt'), 'x\n');
    p.g('add', 'u6.txt');
    p.g('commit', '-q', '-m', 'u6');
    p.g('checkout', '-q', 'main');
    const picture = T.scan(p.opts());
    expect(picture.branches.map((b: { name: string }) => b.name)).toEqual(['queue/M-6']);
    T.execute(p.opts());
    const left = p.branches();
    expect(left).not.toContain('queue/M-6');
    expect(left).toContain('queue/U-6');
    expect(left).toContain('main');
  });

  it('a branch of an active task with no worktree stays', () => {
    const p = project();
    p.g('branch', 'queue/C-7');
    T.execute(p.opts({ tasks: [{ id: 'C-7', status: 'review' }] }));
    expect(p.branches()).toContain('queue/C-7');
  });

  it('the main checkout and the worktree the command runs in are never touched', () => {
    const p = project();
    const here = p.worktree('here-8');
    const before = fs.readdirSync(p.root).sort();
    const picture = T.scan(p.opts({ cwd: here }));
    expect(picture.worktrees[0].isMain).toBe(true);
    expect(picture.worktrees[0].removable).toBe(false);
    const w = picture.worktrees.find((x: { path: string }) => x.path.toLowerCase() === here.toLowerCase());
    expect(w.reason).toBe('the command runs in it');
    T.execute(p.opts({ cwd: here }));
    expect(fs.existsSync(here)).toBe(true);
    expect(fs.readdirSync(p.root).sort()).toEqual(before);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
    expect(p.branches()).toContain('main');
  });

  it('a fresh worktree below tidy.minAgeHours stays (no commits yet looks merged)', () => {
    const p = project();
    const fresh = p.worktree('fresh-9', { commit: false });
    const picture = T.scan(p.opts({ minAgeHours: 3 }));
    const w = picture.worktrees.find((x: { path: string }) => x.path.toLowerCase() === fresh.toLowerCase());
    expect(w.merged).toBe(true);
    expect(w.reason).toMatch(/changed recently/);
  });

  // The next two are known bugs of a similar agent tool: work lost when git status failed, and reads that lock the index.
  it('a worktree whose git status fails stays, with its unsaved work', () => {
    const p = project();
    const wt = p.worktree('broken-10');
    fs.writeFileSync(path.join(wt, 'unsaved.txt'), 'not committed\n');
    fs.writeFileSync(indexOf(wt), 'not an index');
    expect(() => execFileSync('git', ['status', '--porcelain'], { cwd: wt, stdio: 'pipe' })).toThrow();
    const r = T.execute(p.opts());
    expect(fs.readFileSync(path.join(wt, 'unsaved.txt'), 'utf8')).toBe('not committed\n');
    expect(p.branches()).toContain('broken-10');
    expect(r.skipped.map((s: { reason: string }) => s.reason)).toContain('unknown state (git status failed)');
  });

  it('nor does the worktree cleanup, which reads git status with its own runner', () => {
    const p = project();
    const wt = path.join(p.root, '.claude', 'worktrees', 'stale-12'); // the only place it cleans up
    p.g('worktree', 'add', '-q', wt, '-b', 'stale-12', 'main');
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(path.join(wt, 'README.md'), old, old);
    const index = indexOf(wt);
    const before = fs.readFileSync(index);
    const w = CW.worktreeList(p.root).find((x: { path: string }) => path.basename(x.path) === 'stale-12');
    // This answer comes after the git status.
    expect(CW.assess(w, { main: p.root, abandon: true }).reason).toMatch(/^clean and unlocked/);
    expect(fs.readFileSync(index).equals(before), 'the worktree cleanup wrote the index').toBe(true);
  });

  it('the scan and the queue git reader never write a worktree index (no index.lock); a plain git status does', () => {
    const p = project();
    const wt = p.worktree('stale-11');
    // The file's time no longer matches the index, so a plain git status takes index.lock to write the index again.
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(path.join(wt, 'README.md'), old, old);
    const index = indexOf(wt);
    const before = fs.readFileSync(index);
    expect(QG.makeGit(wt)(['status', '--porcelain'])).toBe('');
    expect(fs.readFileSync(index).equals(before), 'the queue git reader wrote the index').toBe(true);
    T.scan(p.opts());
    expect(fs.readFileSync(index).equals(before), 'the tidy scan wrote the index').toBe(true);
    // The control: the index really was stale, so the two checks above could fail.
    const env = { ...process.env };
    delete env.GIT_OPTIONAL_LOCKS;
    execFileSync('git', ['status', '--porcelain'], { cwd: wt, stdio: 'pipe', env });
    expect(fs.readFileSync(index).equals(before)).toBe(false);
  });
});

describe('ravenseat tidy --worktree: one named worktree now (FR-18)', () => {
  it('a second junction inside: refused, named, and the junction target survives', () => {
    const p = project();
    const wt = p.worktree('one-10');
    const outside = path.join(p.top, 'outside-10');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'other-sentinel.txt'), 'keep\n');
    fs.mkdirSync(path.join(wt, 'data'));
    link(path.join(wt, 'data', 'other'), outside);
    const r = T.tidyWorktree(wt, p.opts({ execute: true }));
    expect(r.status).toBe('kept');
    expect(r.reason).toMatch(/another link inside: data\/other/);
    expect(fs.existsSync(wt)).toBe(true);
    expect(fs.readFileSync(path.join(outside, 'other-sentinel.txt'), 'utf8')).toBe('keep\n');
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
    expect(p.branches()).toContain('one-10');
  });

  it('read only without execute; with execute the links go as links, the folder and the merged branch go', () => {
    const p = project();
    const wt = p.worktree('one-11');
    const other = p.worktree('other-11');
    const look = T.tidyWorktree(wt, p.opts());
    expect(look.status).toBe('would-remove');
    expect(fs.existsSync(wt)).toBe(true);
    const r = T.tidyWorktree(wt, p.opts({ execute: true }));
    expect(r.status, r.reason).toBe('removed');
    expect(r.branch).toBe('deleted');
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
    expect(p.branches()).not.toContain('one-11');
    // Only the named one: the other merged worktree stays.
    expect(fs.existsSync(other)).toBe(true);
    expect(p.g('worktree', 'list')).not.toMatch(/one-11/);
  });

  it('skips only the age rule: a recent one goes, a dirty, unmerged, locked or active one stays', () => {
    const p = project();
    const fresh = p.worktree('fresh-12');
    const dirty = p.worktree('dirty-12');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'x\n');
    const unmerged = p.worktree('unmerged-12', { merged: false });
    const locked = p.worktree('locked-12');
    p.g('worktree', 'lock', locked);
    const active = p.worktree('queue-B-12');
    const tasks = [{ id: 'B-12', status: 'running', branch: 'queue-B-12' }];
    const o = p.opts({ execute: true, minAgeHours: 3, tasks });
    expect(T.tidyWorktree(fresh, o).status).toBe('removed');
    expect(T.tidyWorktree(dirty, o).reason).toMatch(/uncommitted/);
    expect(T.tidyWorktree(unmerged, o).reason).toBe('not merged');
    expect(T.tidyWorktree(locked, o).reason).toBe('locked');
    expect(T.tidyWorktree(active, o).reason).toMatch(/active task B-12/);
    expect(T.tidyWorktree(p.root, o).reason).toBe('the main checkout');
    expect(T.tidyWorktree(path.join(p.top, 'nope'), o).status).toBe('unknown');
    for (const wt of [dirty, unmerged, locked, active]) expect(fs.existsSync(wt), wt).toBe(true);
  });

  it('through the command: read only first, then --execute removes it with no question', () => {
    const p = project();
    const wt = p.worktree('cli-13');
    const look = p.cli('--worktree', wt);
    expect(look.code, look.out).toBe(0);
    expect(look.out).toMatch(/can go/);
    expect(look.out).toMatch(/Nothing was changed/);
    expect(fs.existsSync(wt)).toBe(true);
    const r = p.cli('--worktree', wt, '--execute');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/Removed/);
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
    const kept = p.cli('--worktree', path.join(p.top, 'nope'), '--execute');
    expect(kept.code).toBe(1);
    expect(kept.out).toMatch(/not a worktree/);
  });
});

describe('ravenseat tidy: listing, demo folders and the doctor text', () => {
  it('the read-only list removes nothing and gives counts and sizes per group', () => {
    const p = project();
    const wt = p.worktree('merged-10');
    const demo = path.join(p.wts, 'board-demo');
    fs.mkdirSync(demo);
    fs.writeFileSync(path.join(demo, 'a.txt'), 'x'.repeat(2048));
    const r = p.cli();
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(wt)).toBe(true);
    expect(fs.existsSync(demo)).toBe(true);
    expect(r.out).toMatch(/Worktrees that can be removed: 1/);
    expect(r.out).toMatch(/Demo folders: 1/);
    expect(r.out).toMatch(/Nothing was changed/);
  });

  it('demo folders are deleted only with --demo --execute', () => {
    const p = project();
    const wt = p.worktree('merged-11');
    // Demo folders are found next to the worktrees that are left, so one stays (not merged).
    p.worktree('unmerged-11', { merged: false });
    const demo = path.join(p.wts, 'x-shots');
    fs.mkdirSync(demo);
    T.execute(p.opts());
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.existsSync(demo)).toBe(true);
    const r = T.execute(p.opts({ demo: true }));
    expect(r.removed.map((x: { kind: string }) => x.kind)).toEqual(['demo folder']);
    expect(fs.existsSync(demo)).toBe(false);
  });

  it('clean-gate copies are only counted by tidy, never deleted (lib/gateClean.js sweep owns them)', () => {
    const p = project();
    const copies = path.join(p.data, 'clean-gate', '123-abc');
    fs.mkdirSync(copies, { recursive: true });
    const picture = T.scan(p.opts());
    expect(picture.cleanCopies).toMatchObject({ count: 1 });
    expect(picture.cleanCopies.built).toBeUndefined();
    T.execute(p.opts());
    expect(fs.existsSync(copies)).toBe(true);
  });

  it('B7-TIDY-SWEEP-SAFE: a worktree whose node_modules holds only node_modules/.vite is removed', () => {
    const p = project();
    const wt = p.worktree('vite-only', { withLink: false });
    fs.mkdirSync(path.join(wt, 'node_modules', '.vite', 'vitest'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'node_modules', '.vite', 'vitest', 'results.json'), '{}');
    const keeps = p.worktree('real-nm', { withLink: false });
    fs.mkdirSync(path.join(keeps, 'node_modules', 'left-pad'), { recursive: true });
    const r = T.execute(p.opts());
    expect(fs.existsSync(wt)).toBe(false);
    expect(r.removed.map((x: { name: string }) => x.name.toLowerCase())).toContain(wt.toLowerCase());
    expect(fs.existsSync(path.join(keeps, 'node_modules', 'left-pad'))).toBe(true);
    expect(r.skipped.map((x: { reason: string }) => x.reason).join(' | ')).toMatch(/node_modules is a real folder, not a link/);
    expect(fs.existsSync(path.join(p.shared, 'sentinel.txt'))).toBe(true);
  });

  it('B7-TIDY-SWEEP-SAFE: EBUSY on the move aside deletes nothing; the folder, its .git and its link stay, the agent lock is put back on the whole folder', () => {
    const p = project();
    const wt = p.worktree('busy-1');
    p.g('worktree', 'lock', '--reason', 'claude agent agent-abc123 (pid 1)', wt);
    const w = T.scan(p.opts({ unlockAgentLocked: true, agentMinAgeHours: 0, transcriptsDir: null })).worktrees.find(
      (x: { path: string }) => x.path.toLowerCase() === wt.toLowerCase(),
    );
    expect(w.removable).toBe(true);
    const busy = () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    let removeCalled = false;
    const r = T.removeWorktreeFolder(w, p.opts({ unlockAgentLocked: true, renameImpl: busy, removeImpl: () => (removeCalled = true) }));
    expect(r.status).toBe('skipped');
    expect(r.reason).toMatch(/in use \(EBUSY/);
    expect(removeCalled).toBe(false);
    // Whole: the .git file, the tracked file and the node_modules link are all where they were.
    expect(fs.readFileSync(path.join(wt, '.git'), 'utf8')).toMatch(/^gitdir:/);
    expect(fs.readFileSync(path.join(wt, 'busy-1.txt'), 'utf8')).toBe('busy-1\n');
    expect(fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(p.g('-C', wt, 'status', '--porcelain').trim()).toBe('');
    // The agent lock is back, on the untouched folder.
    expect(p.g('worktree', 'list', '--porcelain')).toMatch(/locked claude agent agent-abc123/);
  });

  it('B7-TIDY-SWEEP-SAFE: a delete that stops part way leaves only the moved-aside sibling and never locks the worktree again', () => {
    const p = project();
    const wt = p.worktree('half-1');
    p.g('worktree', 'lock', '--reason', 'claude agent agent-def456 (pid 1)', wt);
    const w = T.scan(p.opts({ unlockAgentLocked: true, agentMinAgeHours: 0, transcriptsDir: null })).worktrees.find(
      (x: { path: string }) => x.path.toLowerCase() === wt.toLowerCase(),
    );
    // A delete that removes .git and then stops on a held file (what rmSync did on Windows in place).
    const halfDelete = (dir: string) => {
      fs.rmSync(path.join(dir, '.git'), { force: true });
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const r = T.removeWorktreeFolder(w, p.opts({ unlockAgentLocked: true, removeImpl: halfDelete }));
    expect(r.status).toBe('removed');
    expect(r.leftover).toBeTruthy();
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.existsSync(path.join(r.leftover, 'half-1.txt'))).toBe(true);
    // No lock on anything: the record is prunable and git worktree prune clears it.
    expect(p.g('worktree', 'list', '--porcelain')).not.toMatch(/locked claude agent agent-def456/);
    p.g('worktree', 'prune');
    expect(p.g('worktree', 'list', '--porcelain').toLowerCase()).not.toContain(wt.toLowerCase().replace(/\\/g, '/'));
    fs.rmSync(r.leftover, { recursive: true, force: true });
  });

  it('B7-TIDY-SWEEP-SAFE: a refusal after the move aside moves the folder back; when that move fails too, the reason names the leftover', () => {
    const p = project();
    // The move aside works, and a link appears inside while it is aside (the check after the links are gone refuses).
    const plantingRename = (failBack: boolean) => {
      let calls = 0;
      return (from: string, to: string) => {
        calls += 1;
        if (calls === 1) {
          fs.renameSync(from, to);
          link(path.join(to, 'pkg'), p.shared);
          return;
        }
        if (failBack) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        fs.renameSync(from, to);
      };
    };
    const find = (wt: string) => T.scan(p.opts()).worktrees.find((x: { path: string }) => x.path.toLowerCase() === wt.toLowerCase());
    const wt = p.worktree('back-1');
    const r = T.removeWorktreeFolder(find(wt), p.opts({ renameImpl: plantingRename(false) }));
    expect(r.status).toBe('skipped');
    expect(r.reason).toMatch(/has another link inside: pkg/);
    expect(r.leftover).toBeUndefined();
    expect(fs.readFileSync(path.join(wt, 'back-1.txt'), 'utf8')).toBe('back-1\n');
    expect(fs.readFileSync(path.join(wt, '.git'), 'utf8')).toMatch(/^gitdir:/);
    const wt2 = p.worktree('back-2');
    const r2 = T.removeWorktreeFolder(find(wt2), p.opts({ renameImpl: plantingRename(true) }));
    expect(r2.status).toBe('skipped');
    expect(r2.reason).toMatch(/could not be moved back \(EBUSY\) and is at /);
    expect(fs.existsSync(path.join(r2.leftover, 'back-2.txt'))).toBe(true);
    expect(fs.existsSync(wt2)).toBe(false);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('B7-TIDY-SWEEP-SAFE: execute prunes the record and deletes the merged branch when a delete leaves a part behind', () => {
    const p = project();
    const wt = p.worktree('queue-LEFT-1');
    const halfDelete = (dir: string) => {
      fs.rmSync(path.join(dir, '.git'), { force: true });
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const r = T.execute(p.opts({ removeImpl: halfDelete }));
    expect(r.removed).toEqual(
      expect.arrayContaining([
        { kind: 'worktree', name: expect.stringMatching(/LEFT-1$/i), leftover: expect.stringMatching(/\.queue-LEFT-1\.tidy-/i) },
        { kind: 'branch', name: 'queue-LEFT-1' },
      ]),
    );
    expect(fs.existsSync(wt)).toBe(false);
    // cicd-RV71: the moved-aside sibling is still on disk with the files the delete did not reach, and it is named among
    // the kept with its reason, so the CLI's Kept list shows where it is.
    const left = r.removed.find((x: { kind: string }) => x.kind === 'worktree').leftover;
    expect(path.dirname(left).toLowerCase()).toBe(path.dirname(wt).toLowerCase());
    expect(fs.readFileSync(path.join(left, 'queue-LEFT-1.txt'), 'utf8')).toBe('queue-LEFT-1\n');
    expect(r.skipped).toEqual(
      expect.arrayContaining([{ kind: 'leftover folder', name: left, reason: expect.stringMatching(/a part is left in .*delete it by hand/) }]),
    );
    fs.rmSync(left, { recursive: true, force: true });
    expect(p.g('worktree', 'list', '--porcelain').toLowerCase()).not.toContain('left-1');
    expect(p.branches()).not.toContain('queue-LEFT-1');
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('the doctor text is null with nothing to remove, and names the command otherwise', () => {
    expect(T.doctorText({ worktrees: 0, branches: 0 })).toBeNull();
    const d = T.doctorText({ worktrees: 2, worktreeBytes: 3 * 1024 * 1024, branches: 1 });
    expect(d.message).toBe('2 merged, clean worktree(s) (3.0 MB) and 1 merged branch(es) with no worktree can be removed');
    expect(d.fix).toMatch(/ravenseat tidy --execute/);
  });

  it('doctor shows one INFO row with the count, and none with tidy.doctor false', () => {
    const p = project();
    p.worktree('merged-12');
    const doctor = () => {
      const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], {
        encoding: 'utf8',
        cwd: p.root,
        env: { ...process.env, QUEUE_ROOT: p.root, QUEUE_FOLDER: p.data, QUEUE_CONFIG: path.join(p.root, 'queue.config.json'), QUEUE_GIT: p.root, QUEUE_TIME_LOG: path.join(p.data, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.data, 'transcripts') },
      });
      return (JSON.parse(r.stdout).checks as { status: string; name: string; message: string }[]).filter((c) => c.name === 'tidy');
    };
    const rows = doctor();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('INFO');
    expect(rows[0].message).toMatch(/^1 merged, clean worktree\(s\)/);
    // tidy.doctor is retired (SETTINGS-CUT-B): a leftover false still gives the row.
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', tidy: { minAgeHours: 0, doctor: false } }));
    expect(doctor()).toHaveLength(1);
  });

  it('tidy.afterMerge removes only the merged branch\'s own worktree', () => {
    const p = project();
    const mine = p.worktree('queue-T-13');
    const other = p.worktree('other-13');
    const lines = T.tidyBranch('queue-T-13', p.opts());
    expect(lines.join('\n')).toMatch(/removed/);
    expect(fs.existsSync(mine)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('parses git worktree list --porcelain', () => {
    const list = T.parseWorktrees(
      'worktree C:/r\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/t/x\nHEAD def\nbranch refs/heads/x\nlocked reason\n\nworktree C:/t/y\nHEAD 123\ndetached\nprunable gitdir file points to non-existent location\n',
    );
    expect(list.map((w: { branch: string | null }) => w.branch)).toEqual(['main', 'x', null]);
    expect(list[1].locked).toBe(true);
    expect(list[2]).toMatchObject({ detached: true, prunable: true });
  });
});

// TIDY-FAST-1: one target inspects one worktree; a track's own track-result.md never keeps a merged worktree; no
// sizes unless asked.
describe('ravenseat tidy: fast paths (TIDY-FAST-1)', () => {
  it('scan with only: the main checkout and the target, nothing else, and no branch or demo walk', () => {
    const p = project();
    const a = p.worktree('merged-a');
    p.worktree('merged-b');
    p.worktree('merged-c');
    const picture = T.scan(p.opts({ only: a, sizes: false }));
    expect(picture.worktrees).toHaveLength(2);
    expect(picture.worktrees[1].path.toLowerCase()).toBe(a.toLowerCase());
    expect(picture.branches).toEqual([]);
    expect(T.tidyWorktree(a, p.opts()).status).toBe('would-remove');
  });

  it('an untracked track-result.md does not keep a merged worktree; any other untracked or a tracked change does; an unmerged one stays', () => {
    const p = project();
    const report = p.worktree('merged-r');
    fs.writeFileSync(path.join(report, 'track-result.md'), 'RESULT status=DONE\n');
    const other = p.worktree('merged-o');
    fs.writeFileSync(path.join(other, 'track-result.md'), 'x\n');
    fs.writeFileSync(path.join(other, 'notes.txt'), 'x\n');
    const tracked = p.worktree('merged-t');
    fs.appendFileSync(path.join(tracked, 'merged-t.txt'), 'changed\n');
    const open = p.worktree('open-u', { merged: false });
    fs.writeFileSync(path.join(open, 'track-result.md'), 'x\n');
    const picture = T.scan(p.opts({ sizes: false }));
    const by = (wt: string) => picture.worktrees.find((w: { path: string }) => w.path.toLowerCase() === wt.toLowerCase());
    expect(by(report).removable).toBe(true);
    expect(by(other).dirty).toBe(1);
    expect(by(tracked).dirty).toBe(1);
    expect(by(open).removable).toBe(false);
    expect(T.scan(p.opts({ sizes: false, ignoreUntracked: [] })).worktrees.find((w: { path: string }) => w.path.toLowerCase() === report.toLowerCase()).dirty).toBe(1);
  });

  it('the command lists without sizes by default and measures them with --sizes', () => {
    const p = project();
    p.worktree('merged-s');
    expect(p.cli().out).toMatch(/size not measured, --sizes/);
    expect(p.cli('--sizes').out).not.toMatch(/size not measured/);
  });
});

describe('ravenseat tidy: Claude Code agent locks (TIDY-LOCK-1)', () => {
  const AGENT = 'claude agent agent-a2c7d591891494877 (pid 4242)';

  it('isAgentLock knows only the agent lock, and the porcelain keeps the lock reason', () => {
    expect(T.isAgentLock(AGENT)).toBe(true);
    expect(T.isAgentLock('owner keeps this one')).toBe(false);
    expect(T.isAgentLock('')).toBe(false);
    const w = T.parseWorktrees(`worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /r/w\nHEAD 2\nlocked ${AGENT}\n`);
    expect(w[1]).toMatchObject({ locked: true, lockReason: AGENT });
  });

  it('an agent lock keeps a merged, clean worktree without the flag; with it the worktree goes and its record is pruned', () => {
    const p = project();
    const wt = p.worktree('agent-1');
    p.g('worktree', 'lock', '--reason', AGENT, wt);
    expect(T.tidyWorktree(wt, p.opts({ execute: true })).reason).toBe('locked');
    expect(fs.existsSync(wt)).toBe(true);
    expect(T.tidyWorktree(wt, p.opts({ execute: true, unlockAgentLocked: true })).status).toBe('removed');
    expect(fs.existsSync(wt)).toBe(false);
    expect(p.g('worktree', 'list')).not.toContain('agent-1');
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('a manual lock, an active task and uncommitted work stay even with the flag', () => {
    const p = project();
    const manual = p.worktree('manual-2');
    p.g('worktree', 'lock', '--reason', 'owner keeps this one', manual);
    const active = p.worktree('queue-C-2');
    p.g('worktree', 'lock', '--reason', AGENT, active);
    const dirty = p.worktree('dirty-2');
    p.g('worktree', 'lock', '--reason', AGENT, dirty);
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'x\n');
    const o = p.opts({ execute: true, unlockAgentLocked: true, tasks: [{ id: 'C-2', status: 'running', branch: 'queue-C-2' }] });
    expect(T.tidyWorktree(manual, o).reason).toBe('locked');
    expect(T.tidyWorktree(active, o).reason).toMatch(/active task C-2/);
    expect(T.tidyWorktree(dirty, o).reason).toMatch(/uncommitted/);
    for (const wt of [manual, active, dirty]) expect(fs.existsSync(wt), wt).toBe(true);
    expect(p.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);
  });

  it('a removal that does not go through locks the worktree again with the original reason', () => {
    const p = project();
    const wt = p.worktree('relock-3', { withLink: false });
    p.g('worktree', 'lock', '--reason', AGENT, wt);
    // A link the tidy rules do not know makes removeFolderSafely refuse.
    link(path.join(wt, 'other-link'), p.shared);
    const r = T.removeWorktreeFolder({ path: wt, agentLock: AGENT, locked: false }, p.opts({ unlockAgentLocked: true, sharedLinks: [] }));
    expect(r.status).not.toBe('removed');
    expect(fs.existsSync(wt)).toBe(true);
    expect(p.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);
  });
});

describe('ravenseat tidy: the sweep after a merge (TIDY-AUTO)', () => {
  const AGENT = 'claude agent agent-b3c7d591891494877 (pid 4343)';

  it('removes every merged, clean worktree anywhere, with its branch; dirty, unmerged, locked, active and fresh ones stay', () => {
    const p = project();
    const gone = p.worktree('swept-1');
    const agent = p.worktree('swept-agent-1');
    p.g('worktree', 'lock', '--reason', AGENT, agent);
    const dirty = p.worktree('dirty-s1');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'not committed\n');
    const unmerged = p.worktree('unmerged-s1', { merged: false });
    const locked = p.worktree('locked-s1');
    p.g('worktree', 'lock', locked);
    const active = p.worktree('queue-S-1');
    const tasks = [{ id: 'S-1', status: 'review', branch: 'queue-S-1' }];

    const lines = T.sweepAfterMerge(p.opts({ tasks }));
    expect(lines.join('\n')).toMatch(/Tidy sweep: 2 merged, clean worktree\(s\)/);
    for (const wt of [gone, agent]) expect(fs.existsSync(wt), wt).toBe(false);
    for (const wt of [dirty, unmerged, locked, active]) expect(fs.existsSync(wt), wt).toBe(true);
    expect(p.branches()).not.toContain('swept-1');
    expect(p.branches()).toContain('unmerged-s1');
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
    expect(JSON.parse(fs.readFileSync(path.join(p.data, T.SWEEP_MARKER), 'utf8'))).toMatchObject({ done: true, worktrees: 2 });
  });

  it('keeps the age rule: a merged worktree changed below tidy.minAgeHours stays', () => {
    const p = project();
    const fresh = p.worktree('fresh-s2');
    expect(T.sweepAfterMerge(p.opts({ minAgeHours: 3 }))).toEqual([]);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('throttled by the marker to once per 30 minutes (a constant, no setting)', () => {
    const p = project();
    expect(T.SWEEP_EVERY_MINUTES).toBe(30);
    const a = p.worktree('throttle-a');
    const now = Date.parse('2026-12-14T12:00:00Z');
    expect(T.sweepAfterMerge(p.opts({ now }))).toHaveLength(1);
    expect(fs.existsSync(a)).toBe(false);
    const b = p.worktree('throttle-b');
    expect(T.sweepAfterMerge(p.opts({ now: now + 10 * 60e3 }))).toEqual([]);
    expect(fs.existsSync(b)).toBe(true);
    expect(T.sweepAfterMerge(p.opts({ now: now + 31 * 60e3 }))).toHaveLength(1);
    expect(fs.existsSync(b)).toBe(false);
  });

  it('lazyStatus gives the same reasons as the full scan', () => {
    const p = project();
    p.worktree('same-1');
    const d = p.worktree('same-dirty');
    fs.writeFileSync(path.join(d, 'wip.txt'), 'x\n');
    p.worktree('same-unmerged', { merged: false });
    const reasons = (o: object) =>
      T.scan(p.opts({ sizes: false, ...o })).worktrees.map((w: { path: string; reason: string }) => `${path.basename(w.path)}=${w.reason}`).sort();
    expect(reasons({ lazyStatus: true })).toEqual(reasons({}));
    expect(reasons({ lazyStatus: true, minAgeHours: 3 })).toEqual(reasons({ minAgeHours: 3 }));
  });

  it('sweepDue: no marker, a broken one or one from the future is due; a recent one is not', () => {
    const p = project();
    const now = Date.now();
    expect(T.sweepDue(p.data, 30, now)).toBe(true);
    fs.writeFileSync(path.join(p.data, T.SWEEP_MARKER), '{broken');
    expect(T.sweepDue(p.data, 30, now)).toBe(true);
    fs.writeFileSync(path.join(p.data, T.SWEEP_MARKER), JSON.stringify({ at: new Date(now - 60e3).toISOString() }));
    expect(T.sweepDue(p.data, 30, now)).toBe(false);
    fs.writeFileSync(path.join(p.data, T.SWEEP_MARKER), JSON.stringify({ at: new Date(now + 3600e3).toISOString() }));
    expect(T.sweepDue(p.data, 30, now)).toBe(true);
  });
});

describe('ravenseat tidy: when an agent lock may be lifted (TIDY-LOCK-1, KO-RYDD-AUTO parity)', () => {
  const AGENT = 'claude agent agent-c4d7d591891494877 (pid 5151)';
  const NOW = Date.parse('2026-12-14T12:00:00Z');

  it('agentFromLockReason reads only "claude agent agent-<id>"; a manual lock gives null', () => {
    expect(T.agentFromLockReason(AGENT)).toBe('c4d7d591891494877');
    expect(T.agentFromLockReason('  claude agent agent-ABC12  ')).toBe('abc12');
    for (const manual of ['owner keeps this one', '', null, undefined, 'claude agent', 'agent-c4d7 by hand', 'locked by claude agent agent-1'])
      expect(T.agentFromLockReason(manual), String(manual)).toBeNull();
  });

  it('canUnlockAgentLock refuses a manual lock, an active task (by agent id or by branch) and a fresh transcript', () => {
    const manual = T.canUnlockAgentLock({ lockReason: 'owner keeps this one', now: NOW });
    expect(manual).toMatchObject({ ok: false, agentId: null });
    expect(manual.reason).toMatch(/manual lock/);

    const byAgent = T.canUnlockAgentLock({ lockReason: AGENT, tasks: [{ id: 'A-1', status: 'running', worktree: 'C:/x/.claude/worktrees/agent-c4d7d591891494877' }], now: NOW });
    expect(byAgent).toMatchObject({ ok: false, agentId: 'c4d7d591891494877' });
    expect(byAgent.reason).toMatch(/active task A-1/);
    const byBranch = T.canUnlockAgentLock({ lockReason: AGENT, branch: 'queue/B-1', tasks: [{ id: 'B-1', status: 'review' }], now: NOW });
    expect(byBranch.reason).toMatch(/active task B-1/);
    const bySession = T.canUnlockAgentLock({ lockReason: AGENT, tasks: [{ id: 'S-1', status: 'running', attempts: [{ id: 'a1', session_id: 'c4d7d591891494877' }] }], now: NOW });
    expect(bySession.reason).toMatch(/active task S-1/);
    // A done task with the same agent does not hold the lock.
    expect(T.canUnlockAgentLock({ lockReason: AGENT, tasks: [{ id: 'D-1', status: 'done', agent: 'agent-c4d7d591891494877' }], now: NOW }).ok).toBe(true);

    const fresh = T.canUnlockAgentLock({ lockReason: AGENT, transcriptMs: NOW - 2 * 3600e3, now: NOW });
    expect(fresh.ok).toBe(false);
    expect(fresh.reason).toMatch(/transcript changed within 3 h/);
    expect(T.canUnlockAgentLock({ lockReason: AGENT, transcriptMs: NOW - 4 * 3600e3, now: NOW }).ok).toBe(true);
    expect(T.canUnlockAgentLock({ lockReason: AGENT, transcriptMs: NOW - 2 * 3600e3, now: NOW, minAgeHours: 1 }).ok).toBe(true);
    expect(T.AGENT_MIN_AGE_HOURS).toBe(3);
  });

  it('scan keeps an agent-locked worktree whose transcript changed within 3 h, and lets it go once the transcript is old', () => {
    const p = project();
    const wt = p.worktree('agent-fresh-1');
    p.g('worktree', 'lock', '--reason', AGENT, wt);
    const transcripts = path.join(p.top, 'transcripts');
    const file = path.join(transcripts, 'session-1', 'subagents', 'agent-c4d7d591891494877.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}\n');
    const now = Date.now();
    fs.utimesSync(file, new Date(now - 3600e3), new Date(now - 3600e3));
    const o = p.opts({ execute: true, unlockAgentLocked: true, transcriptsDir: transcripts, now });
    const kept = T.tidyWorktree(wt, o);
    expect(kept.status).toBe('kept');
    expect(kept.reason).toMatch(/^locked: the agent's transcript changed within 3 h/);
    expect(fs.existsSync(wt)).toBe(true);
    expect(p.g('worktree', 'list', '--porcelain')).toContain(`locked ${AGENT}`);

    fs.utimesSync(file, new Date(now - 5 * 3600e3), new Date(now - 5 * 3600e3));
    expect(T.tidyWorktree(wt, o).status).toBe('removed');
    expect(fs.existsSync(wt)).toBe(false);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it("tidyBranch with onlyAgentLocked (the merge default) removes the merged task's own agent-locked worktree, nothing else", () => {
    const p = project();
    const own = p.worktree('queue-M-1');
    p.g('worktree', 'lock', '--reason', AGENT, own);
    const lines = T.tidyBranch('queue-M-1', p.opts({ minAgeHours: 0, agentMinAgeHours: 0, unlockAgentLocked: true, onlyAgentLocked: true }));
    expect(lines.join('\n')).toMatch(/removed/);
    expect(fs.existsSync(own)).toBe(false);
    expect(p.g('worktree', 'list')).not.toContain('queue-M-1');

    const plain = p.worktree('queue-M-2');
    expect(T.tidyBranch('queue-M-2', p.opts({ minAgeHours: 0, unlockAgentLocked: true, onlyAgentLocked: true }))).toEqual([]);
    expect(fs.existsSync(plain)).toBe(true);
  });
});

describe('ravenseat tidy: the detached background sweep (TIDY-LOCK-1)', () => {
  const AGENT = 'claude agent agent-d5e7d591891494877 (pid 6161)';

  it('startAutoSweep starts one detached child at most every 6 h, marker first, and never throws', () => {
    const p = project();
    const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
    const spawn = (cmd: string, args: string[], opts: Record<string, unknown>) => {
      calls.push({ cmd, args, opts });
      return { pid: 4711, on: () => undefined, unref: () => undefined };
    };
    const now = Date.parse('2026-12-14T12:00:00Z');
    const first = T.startAutoSweep({ dataFolder: p.data, script: 'queue.mjs', cwd: p.root, now, spawn });
    expect(first).toMatchObject({ started: true, pid: 4711 });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['queue.mjs', 'tidy', '--auto-sweep']);
    expect(calls[0].opts).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true });
    expect(JSON.parse(fs.readFileSync(path.join(p.data, T.AUTO_MARKER), 'utf8'))).toMatchObject({ started: true });
    expect(T.AUTO_EVERY_MINUTES).toBe(360);

    expect(T.startAutoSweep({ dataFolder: p.data, script: 'queue.mjs', now: now + 5 * 3600e3, spawn }).started).toBe(false);
    expect(T.startAutoSweep({ dataFolder: p.data, script: 'queue.mjs', now: now + 6 * 3600e3 + 1, spawn }).started).toBe(true);
    expect(calls).toHaveLength(2);

    const broken = T.startAutoSweep({
      dataFolder: p.data,
      script: 'queue.mjs',
      now: now + 13 * 3600e3,
      spawn: () => {
        throw new Error('no node');
      },
    });
    expect(broken).toMatchObject({ started: false });
    expect(broken.reason).toMatch(/no node/);
    // Under the test runner nothing starts without an injected spawn.
    expect(T.startAutoSweep({ dataFolder: p.data, script: 'queue.mjs', now: now + 40 * 3600e3 }).reason).toBe('under the test runner');
  });

  it('runAutoSweep removes stale merged and zero-commit agent leftovers under .claude/worktrees; fresh, dirty and active ones stay', () => {
    const p = project();
    const wtRoot = path.join(p.root, '.claude', 'worktrees');
    fs.mkdirSync(wtRoot, { recursive: true });
    const old = new Date(Date.now() - 4 * 3600e3);
    const age = (wt: string) => ageTree(wt, old);
    // A zero-commit worktree-agent-* branch, agent-locked, and a zero-commit detached one: both old.
    const agentWt = path.join(wtRoot, 'agent-d5e7d591891494877');
    p.g('worktree', 'add', '-q', agentWt, '-b', 'worktree-agent-d5e7d591891494877', 'main');
    p.g('worktree', 'lock', '--reason', AGENT, agentWt);
    const detached = path.join(wtRoot, 'agent-detached-1');
    p.g('worktree', 'add', '-q', '--detach', detached, 'main');
    // A zero-commit one changed just now, and an old one with uncommitted work.
    const fresh = path.join(wtRoot, 'agent-fresh-2');
    p.g('worktree', 'add', '-q', '--detach', fresh, 'main');
    const dirty = path.join(wtRoot, 'agent-dirty-2');
    p.g('worktree', 'add', '-q', '--detach', dirty, 'main');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'x\n');
    // A stale merged queue worktree an active task still uses.
    const active = p.worktree('queue-R-1');
    for (const wt of [agentWt, detached, dirty, active]) age(wt);

    const tasks = [{ id: 'R-1', status: 'running', branch: 'queue-R-1' }];
    const lines = T.runAutoSweep(p.opts({ minAgeHours: 0, transcriptsDir: null, tasks }));
    expect(lines.join('\n')).toMatch(/Tidy sweep: 2 merged, clean worktree\(s\)/);
    for (const wt of [agentWt, detached]) expect(fs.existsSync(wt), wt).toBe(false);
    for (const wt of [fresh, dirty, active]) expect(fs.existsSync(wt), wt).toBe(true);
    expect(p.branches()).not.toContain('worktree-agent-d5e7d591891494877');
    expect(JSON.parse(fs.readFileSync(path.join(p.data, T.AUTO_MARKER), 'utf8'))).toMatchObject({ done: true, worktrees: 2 });
  });

  // KS-S30 (general-RV1, review L2): outside .claude/worktrees/ the background sweep takes only what the queue or an
  // agent made; a hand-made zero-commit worktree there counts as merged but is never the sweep's to delete.
  it('runAutoSweep leaves a hand-made zero-commit worktree outside .claude/worktrees/, and takes a stale merged queue one there', () => {
    const p = project();
    const old = new Date(Date.now() - 4 * 3600e3);
    const hand = path.join(p.wts, 'my-feature');
    p.g('worktree', 'add', '-q', '--detach', hand, 'main');
    const handBranch = path.join(p.wts, 'my-branch');
    p.g('worktree', 'add', '-q', handBranch, '-b', 'my-branch', 'main');
    // The queue prefix as a flat name here (a `/` in it would nest the test's file path).
    const queued = p.worktree('queue-Q-9');
    for (const wt of [hand, handBranch, queued]) ageTree(wt, old);

    const lines = T.runAutoSweep(p.opts({ minAgeHours: 0, transcriptsDir: null, prefix: 'queue-' }));
    expect(lines.join('\n')).toMatch(/Tidy sweep: 1 merged, clean worktree\(s\)/);
    expect(fs.existsSync(queued)).toBe(false);
    for (const wt of [hand, handBranch]) expect(fs.existsSync(wt), wt).toBe(true);
    // tidy --execute (no madeOnly) still takes the hand-made ones: the owner's own run.
    const r = T.execute(p.opts({ minAgeHours: 0, transcriptsDir: null }));
    expect(r.removed.filter((x: { kind: string }) => x.kind === 'worktree')).toHaveLength(2);
  });
});

// KS-S30 (general-RV1, review L1): tidyAfterMerge (cli/merge/afterMerge.mjs) runs no test of its own, since it needs the
// whole merge context. Its wiring is the option names it gives tidyBranch: each must be one lib/tidy.js reads, so a
// misspelt name (which tidy would ignore, and the merge's own agent worktree would stay) is red here.
describe('ravenseat tidy: the options the merge passes to tidyBranch (TIDY-LOCK-1 wiring)', () => {
  it('every option tidyAfterMerge passes is one lib/tidy.js reads', () => {
    const root = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
    const after = fs.readFileSync(path.join(root, 'cli', 'merge', 'afterMerge.mjs'), 'utf8');
    const tidySrc = fs.readFileSync(path.join(root, 'lib', 'tidy.js'), 'utf8');
    const call = /tidyOptions\(\{([^}]*)\}\)[\s\S]{0,200}?tidyBranch\(/.exec(after);
    expect(call, 'the tidyOptions({...}) call before tidyBranch in afterMerge.mjs').not.toBeNull();
    const keys = [...(call as RegExpExecArray)[1].matchAll(/([A-Za-z_]\w*)\s*:/g)].map((m) => m[1]);
    expect(keys).toEqual(expect.arrayContaining(['onlyAgentLocked', 'unlockAgentLocked', 'agentMinAgeHours', 'minAgeHours']));
    for (const k of keys) expect(new RegExp(`\\bo\\.${k}\\b`).test(tidySrc), `lib/tidy.js reads o.${k}`).toBe(true);
  });
});

// TIDY-STALE-1 (owner 14.12): merge-state files of finished tasks, empty lock folders, and the age of a merged worktree
// read from its files, not from what touched its folder (a junction made or removed, a deleted temp file).
describe('ravenseat tidy: stale state files and the age of a worktree (TIDY-STALE-1)', () => {
  const HOUR = 3600e3;

  /** A data folder with merge-state files and lock folders; `old` ones get an mtime an hour back. */
  const plantData = () => {
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tidy-state-')));
    temporary.push(data);
    const old = new Date(Date.now() - HOUR);
    const file = (name: string, aged = true) => {
      fs.writeFileSync(path.join(data, name), '{}\n');
      if (aged) fs.utimesSync(path.join(data, name), old, old);
    };
    const dir = (name: string, { aged = true, holder = false } = {}) => {
      fs.mkdirSync(path.join(data, name));
      if (holder) fs.writeFileSync(path.join(data, name, 'owner-1.json'), '{}\n');
      if (aged) fs.utimesSync(path.join(data, name), old, old);
    };
    for (const n of ['merge-state-DONE-1.json', 'merge-state-GONE-1.json', 'merge-state-ARCH-1.json', 'merge-state-RUN-1.json', 'merge-state-NOPE-1.json', 'merge-state---batch.json']) file(n);
    file('merge-state-NEW-1.json', false);
    dir('gate-evidence.json.lock');
    dir('key-abc.lockState');
    dir('held.json.lock', { holder: true });
    dir('fresh.json.lock', { aged: false });
    dir('not-a-lock');
    const tasks = [
      { id: 'DONE-1', status: 'done' },
      { id: 'GONE-1', status: 'cancelled' },
      { id: 'ARCH-1', status: 'done', archived: true },
      { id: 'RUN-1', status: 'review' },
      { id: 'NEW-1', status: 'done' },
    ];
    return { data, tasks };
  };

  it('lists the merge state of a done or cancelled task and an old empty lock folder; keeps the rest', () => {
    const { data, tasks } = plantData();
    const found = T.staleStateFiles({ dataFolder: data, tasks });
    expect(found.map((x: { name: string }) => x.name).sort()).toEqual(
      ['gate-evidence.json.lock', 'key-abc.lockState', 'merge-state-ARCH-1.json', 'merge-state-DONE-1.json', 'merge-state-GONE-1.json'].sort(),
    );
    expect(found.find((x: { name: string }) => x.name === 'merge-state-GONE-1.json')).toMatchObject({ kind: 'merge state', why: 'task GONE-1 is cancelled' });
    expect(found.find((x: { name: string }) => x.name === 'gate-evidence.json.lock')).toMatchObject({ kind: 'empty lock' });
    // Read only: nothing is gone yet.
    expect(fs.existsSync(path.join(data, 'merge-state-DONE-1.json'))).toBe(true);
    expect(T.staleStateFiles({ dataFolder: null, tasks })).toEqual([]);
  });

  it('removes them; a lock folder that got a holder since the scan is never removed', () => {
    const { data, tasks } = plantData();
    const found = T.staleStateFiles({ dataFolder: data, tasks });
    // A holder takes the lock between the scan and the removal: the non-recursive rmdir refuses it.
    fs.writeFileSync(path.join(data, 'key-abc.lockState', 'owner-1.json'), '{}\n');
    const r = T.removeStaleStateFiles(found);
    expect(r.removed.map((x: { name: string }) => x.name).sort()).toEqual(['gate-evidence.json.lock', 'merge-state-ARCH-1.json', 'merge-state-DONE-1.json', 'merge-state-GONE-1.json'].sort());
    expect(r.skipped.map((x: { name: string }) => x.name)).toEqual(['key-abc.lockState']);
    expect(fs.existsSync(path.join(data, 'key-abc.lockState', 'owner-1.json'))).toBe(true);
    for (const n of ['merge-state-RUN-1.json', 'merge-state-NOPE-1.json', 'merge-state---batch.json', 'merge-state-NEW-1.json', 'held.json.lock', 'fresh.json.lock', 'not-a-lock'])
      expect(fs.existsSync(path.join(data, n)), n).toBe(true);
  });

  it('tidy --execute and the sweep after a merge remove them too, with nothing else to remove', () => {
    const p = project();
    const old = new Date(Date.now() - HOUR);
    fs.writeFileSync(path.join(p.data, 'merge-state-DONE-1.json'), '{}\n');
    fs.utimesSync(path.join(p.data, 'merge-state-DONE-1.json'), old, old);
    fs.mkdirSync(path.join(p.data, 'gate-evidence.json.lock'));
    fs.utimesSync(path.join(p.data, 'gate-evidence.json.lock'), old, old);
    const tasks = [{ id: 'DONE-1', status: 'done' }];
    expect(T.scan(p.opts({ tasks, sizes: false })).totals.stateFiles).toBe(2);
    const lines = T.sweepAfterMerge(p.opts({ tasks, everyMinutes: 0 }));
    expect(lines.join('\n')).toMatch(/Tidy sweep: 2 leftover merge-state file\(s\) or empty lock folder\(s\) removed/);
    expect(fs.existsSync(path.join(p.data, 'merge-state-DONE-1.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'gate-evidence.json.lock'))).toBe(false);
  });

  it('HF2-GATE B2c: a batch state goes only when every task it landed is done or cancelled; one with work left is named with its step', () => {
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tidy-batch-')));
    temporary.push(data);
    const file = path.join(data, 'merge-state---batch.json');
    const old = new Date(Date.now() - HOUR);
    const write = (ids: string[]) => {
      fs.writeFileSync(file, JSON.stringify({ task: '--batch', plan: ['ff', 'verdict', 'done', 'tidy'], steps_done: ['ff', 'verdict'], stopped: { step: 'done' }, landed: ids.map((id) => ({ id })) }));
      fs.utimesSync(file, old, old);
    };
    const tasks = [{ id: 'A', status: 'done' }, { id: 'B', status: 'cancelled' }, { id: 'C', status: 'review' }];
    write(['A', 'C']);
    expect(T.staleStateFiles({ dataFolder: data, tasks })).toEqual([]);
    expect(T.batchStateLine(data, tasks)).toBe(
      'BATCH CUT OFF: a batch merge stopped in the step done with C not done; every merge waits for it. ' +
        'Next: ravenseat merge --batch --resume (or ravenseat merge --batch --resume --skip <id> to finish without one of them).',
    );
    // An id the queue does not know counts as left: kept.
    write(['A', 'X']);
    expect(T.staleStateFiles({ dataFolder: data, tasks })).toEqual([]);
    write(['A', 'B']);
    expect(T.batchStateLine(data, tasks)).toMatch(/^BATCH STATE: merge-state---batch\.json is left over \(every task of the batch, A, B, is done or cancelled\)/);
    expect(T.staleStateFiles({ dataFolder: data, tasks })).toMatchObject([{ kind: 'merge state', name: 'merge-state---batch.json' }]);
    // A file that does not parse is kept.
    fs.writeFileSync(file, '{ half');
    fs.utimesSync(file, old, old);
    expect(T.staleStateFiles({ dataFolder: data, tasks })).toEqual([]);
    fs.rmSync(file);
    expect(T.batchStateLine(data, tasks)).toBeNull();
  });

  it('a merged worktree whose files are old stays old when its folder was touched (a junction made, a file deleted)', () => {
    const p = project();
    const wt = p.worktree('queue-OLD-1', { withLink: false });
    fs.writeFileSync(path.join(wt, 'temp.txt'), 'x\n');
    ageTree(wt, new Date(Date.now() - 48 * HOUR));
    // What touched the folder in the owner's case: the node_modules junction (prepare-track) and a removed file.
    link(path.join(wt, 'node_modules'), p.shared);
    fs.rmSync(path.join(wt, 'temp.txt'));
    expect(Date.now() - fs.statSync(wt).mtimeMs).toBeLessThan(HOUR);
    expect(Date.now() - T.lastChangedMs(wt, { skip: ['node_modules'] })).toBeGreaterThan(47 * HOUR);
    const w = T.scan(p.opts({ minAgeHours: 3, sizes: false })).worktrees.find((x: { path: string }) => x.path === wt);
    expect(w.reason).toBeNull();
    expect(w.removable).toBe(true);
  });

  it('cicd-RV71: removing the node_modules junction does not make an old worktree young again', () => {
    const p = project();
    const wt = p.worktree('queue-OLD-2', { withLink: false });
    link(path.join(wt, 'node_modules'), p.shared);
    ageTree(wt, new Date(Date.now() - 48 * HOUR));
    // The junction goes as a link (what tidy and prepare-track do); the folder's own time is now fresh.
    T.removeLinkOnly(path.join(wt, 'node_modules'));
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(false);
    expect(Date.now() - fs.statSync(wt).mtimeMs).toBeLessThan(HOUR);
    expect(Date.now() - T.lastChangedMs(wt, { skip: ['node_modules'] })).toBeGreaterThan(47 * HOUR);
    const w = T.scan(p.opts({ minAgeHours: 3, sizes: false })).worktrees.find((x: { path: string }) => x.path === wt);
    expect(w.reason).toBeNull();
    expect(w.removable).toBe(true);
    expect(fs.readFileSync(path.join(p.shared, 'sentinel.txt'), 'utf8')).toBe('keep me\n');
  });

  it('a file written in the worktree within tidy.minAgeHours still keeps it (ignored output counts as work too)', () => {
    const p = project();
    const wt = p.worktree('queue-NEW-2');
    ageTree(wt, new Date(Date.now() - 48 * HOUR));
    // An ignored file (git status stays clean), written just now.
    fs.mkdirSync(path.join(wt, 'data'));
    fs.writeFileSync(path.join(wt, 'data', 'out.log'), 'x\n');
    const w = T.scan(p.opts({ minAgeHours: 3, sizes: false })).worktrees.find((x: { path: string }) => x.path === wt);
    expect(w.reason).toMatch(/changed recently/);
    // The shared junction's target is never read: a fresh file there does not make the worktree recent.
    const wt2 = p.worktree('queue-OLD-3');
    fs.writeFileSync(path.join(p.shared, 'fresh.txt'), 'x\n');
    ageTree(wt2, new Date(Date.now() - 48 * HOUR));
    expect(T.scan(p.opts({ minAgeHours: 3, sizes: false })).worktrees.find((x: { path: string }) => x.path === wt2).removable).toBe(true);
  });
});

// TIDY-SCRATCH-1 (17.12 disk report): old scratch entries of finished tasks, and idle agent worktrees after 48 h.
describe('ravenseat tidy --scratch: recorded scratch entries of tasks finished over 7 days ago (TIDY-SCRATCH-1)', () => {
  const DAY = 24 * 3600e3;

  /** Sets the time of a folder and everything in it (never through a link): the entries are as old as their task. */
  const ageScratch = (dir: string, ms: number) => {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) ageScratch(p, ms);
      else if (st.isFile()) fs.utimesSync(p, new Date(ms), new Date(ms));
    }
    fs.utimesSync(dir, new Date(ms), new Date(ms));
  };

  /** A scratchpad root with entries of several tasks, a second root, and a shared folder a link points to. */
  const plantScratch = () => {
    const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tidy-scratch-')));
    temporary.push(top);
    const root = path.join(top, 'scratchpad');
    const other = path.join(top, 'other-root');
    const shared = path.join(top, 'shared');
    for (const d of [root, other, shared]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(shared, 'sentinel.txt'), 'keep me\n');
    const dir = (at: string, name: string) => {
      fs.mkdirSync(path.join(at, name));
      fs.writeFileSync(path.join(at, name, 'notes.md'), `${name}\n`);
    };
    const file = (at: string, name: string) => fs.writeFileSync(path.join(at, name), `${name}\n`);
    for (const n of ['OLD-1', 'OLD-1-r2', 'rev-OLD-1', 'CAN-1', 'NEW-1', 'RUN-1', 'UNREC-1', 'STRAY-1', 'OLD-1-r9']) dir(root, n);
    for (const n of ['prompt-OLD-1.md', 'prompt-OLD-1-r2.md', 'fix-OLD-1-r1.md', 'merge-OLD-1.log', 'OLD-1-notes.md', 'prompt-RUN-1.md']) file(root, n);
    dir(other, 'OLD-1');
    // A link named like a task entry is never a scratch entry, and its target is never touched.
    link(path.join(root, 'OLD-1-r1'), shared);
    const now = Date.now();
    for (const at of [root, other]) ageScratch(at, now - 8 * DAY);
    const iso = (ms: number) => new Date(ms).toISOString();
    const tasks = [
      { id: 'OLD-1', status: 'done', done: iso(now - 8 * DAY), scratchpad: root },
      { id: 'CAN-1', status: 'cancelled', scratchpad: root },
      { id: 'NEW-1', status: 'done', done: iso(now - 3 * DAY), scratchpad: root },
      { id: 'RUN-1', status: 'running', scratchpad: root },
      { id: 'UNREC-1', status: 'done', done: iso(now - 30 * DAY) },
      // A longer id owns the name it matches best: OLD-1-r9 is this open task's folder, not a round of OLD-1.
      { id: 'OLD-1-r9', status: 'waiting', scratchpad: root },
    ];
    const terminalSince = { 'CAN-1': iso(now - 10 * DAY), 'NEW-1': iso(now - 3 * DAY) };
    return { top, root, other, shared, tasks, terminalSince, now };
  };

  const removable = ['OLD-1', 'OLD-1-r2', 'rev-OLD-1', 'prompt-OLD-1.md', 'prompt-OLD-1-r2.md', 'fix-OLD-1-r1.md', 'CAN-1'];
  const kept = ['NEW-1', 'RUN-1', 'prompt-RUN-1.md', 'UNREC-1', 'STRAY-1', 'OLD-1-r9', 'merge-OLD-1.log', 'OLD-1-notes.md', 'OLD-1-r1'];

  it('lists only the recorded entries of tasks done or cancelled over 7 days ago, with sizes, and changes nothing', () => {
    const s = plantScratch();
    const found = T.scratchCandidates({ tasks: s.tasks, terminalSince: s.terminalSince, now: s.now });
    expect(found.map((x: { name: string }) => x.name).sort()).toEqual([...removable].sort());
    for (const x of found) expect(path.dirname(x.path)).toBe(s.root);
    expect(found.find((x: { name: string }) => x.name === 'OLD-1')).toMatchObject({ task: 'OLD-1', status: 'done', kind: 'folder' });
    expect(found.find((x: { name: string }) => x.name === 'OLD-1').bytes).toBeGreaterThan(0);
    // Dry: every entry is still there.
    for (const n of [...removable, ...kept]) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
    // A task with any open record keeps its entries, and a finished task with no known time keeps them too.
    const reopened = [...s.tasks, { id: 'OLD-1', status: 'review', scratchpad: s.root }];
    expect(T.scratchCandidates({ tasks: reopened, terminalSince: s.terminalSince, now: s.now }).some((x: { task: string }) => x.task === 'OLD-1')).toBe(false);
    expect(T.scratchCandidates({ tasks: [{ id: 'CAN-1', status: 'cancelled', scratchpad: s.root }], now: s.now })).toEqual([]);
  });

  it('removes them; a done task under 7 days, an active task, an unrecorded folder, another root and a link stay', () => {
    const s = plantScratch();
    const r = T.removeScratch(T.scratchCandidates({ tasks: s.tasks, terminalSince: s.terminalSince, now: s.now }));
    expect(r.removed.map((x: { name: string }) => x.name).sort()).toEqual([...removable].sort());
    expect(r.skipped).toEqual([]);
    for (const n of removable) expect(fs.existsSync(path.join(s.root, n)), n).toBe(false);
    for (const n of kept) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
    expect(fs.existsSync(path.join(s.other, 'OLD-1'))).toBe(true);
    expect(fs.existsSync(path.join(s.shared, 'sentinel.txt'))).toBe(true);
    expect(fs.existsSync(s.root)).toBe(true);
  });

  it('a task in the default scratchpad: its folder in the temp work root goes too, by the same rules, and only then', () => {
    const s = plantScratch();
    const at = { folder: path.join(s.top, 'data'), gitRoot: path.join(s.top, 'repo'), tmpdir: s.top, uid: null };
    const SCR = require('../../../../plugin/scripts/orchestrator/lib/scratchRoots.js');
    const main = SCR.defaultScratch(at.folder);
    const work = SCR.tempRunFolder(at);
    for (const r of [main, work]) for (const n of ['OLD-1', 'OLD-1-r2', 'NEW-1', 'RUN-1', 'STRAY-1', 'OLD-1-r9']) fs.mkdirSync(path.join(r, n), { recursive: true });
    fs.writeFileSync(path.join(work, 'OLD-1', 'gates.log'), 'x\n');
    link(path.join(work, 'OLD-1-r1'), s.shared);
    for (const r of [main, work]) ageScratch(r, s.now - 8 * DAY);
    const paths = (scratchpad: string) =>
      T.scratchCandidates({ tasks: s.tasks.map((o) => ({ ...o, scratchpad })), terminalSince: s.terminalSince, now: s.now, at }).map((x: { path: string }) => x.path).sort();
    const own = [main, work].flatMap((r) => ['OLD-1', 'OLD-1-r2'].map((n) => path.join(r, n))).sort();
    expect(paths(main)).toEqual(own);
    // Another scratchpad is its own work root: nothing in the temp one is this task's.
    expect(paths(s.other)).toEqual([path.join(s.other, 'OLD-1')]);
    const r = T.removeScratch(T.scratchCandidates({ tasks: s.tasks.map((o) => ({ ...o, scratchpad: main })), terminalSince: s.terminalSince, now: s.now, at }));
    expect(r.skipped).toEqual([]);
    for (const p of own) expect(fs.existsSync(p), p).toBe(false);
    for (const n of ['NEW-1', 'RUN-1', 'STRAY-1', 'OLD-1-r9', 'OLD-1-r1']) expect(fs.existsSync(path.join(work, n)), n).toBe(true);
    expect(fs.existsSync(path.join(s.shared, 'sentinel.txt'))).toBe(true);
  });

  it('a folder that got a link inside since the scan is skipped, named, and its target survives', () => {
    const s = plantScratch();
    const found = T.scratchCandidates({ tasks: s.tasks, terminalSince: s.terminalSince, now: s.now });
    link(path.join(s.root, 'OLD-1', 'nm'), s.shared);
    ageScratch(path.join(s.root, 'OLD-1'), s.now - 8 * DAY); // the link rule alone
    const r = T.removeScratch(found);
    expect(r.skipped.map((x: { name: string }) => x.name)).toEqual(['OLD-1']);
    expect(r.skipped[0].reason).toMatch(/another link inside: nm/);
    expect(fs.existsSync(path.join(s.shared, 'sentinel.txt'))).toBe(true);
  });

  it('TEMP-ROOT-1: an entry that changed within 7 days stays, whatever the queue says of its task, also when it changed after the list was made', () => {
    const s = plantScratch();
    const names = (found: { name: string }[]) => found.map((x) => x.name).sort();
    const list = () => T.scratchCandidates({ tasks: s.tasks, terminalSince: s.terminalSince, now: s.now });
    const at = (ms: number, ...rel: string[]) => fs.utimesSync(path.join(s.root, ...rel), new Date(ms), new Date(ms));
    at(s.now - 6 * DAY, 'OLD-1', 'notes.md'); // a file in the folder
    at(s.now - DAY, 'prompt-OLD-1.md'); // the file itself
    at(s.now - DAY, 'CAN-1'); // a new, still empty folder has only its own time
    const found = list();
    expect(names(found)).toEqual(['OLD-1-r2', 'fix-OLD-1-r1.md', 'prompt-OLD-1-r2.md', 'rev-OLD-1']);
    fs.writeFileSync(path.join(s.root, 'OLD-1-r2', 'notes.md'), 'a live agent wrote this\n');
    const r = T.removeScratch(found);
    expect(names(r.removed)).toEqual(['fix-OLD-1-r1.md', 'prompt-OLD-1-r2.md', 'rev-OLD-1']);
    expect(r.skipped).toEqual([expect.objectContaining({ name: 'OLD-1-r2', reason: 'changed within the last 7 days' })]);
    for (const n of ['OLD-1', 'OLD-1-r2', 'CAN-1']) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
  });

  it('TEMP-ROOT-1: a temp work root, or its queue-track parent, that is a link is skipped with one line, and its target survives', () => {
    const SCR = require('../../../../plugin/scripts/orchestrator/lib/scratchRoots.js');
    for (const linked of ['root', 'parent']) {
      const s = plantScratch();
      const at = { folder: path.join(s.top, 'data'), gitRoot: path.join(s.top, 'repo'), tmpdir: s.top, uid: null };
      const main = SCR.defaultScratch(at.folder);
      const work = SCR.tempRunFolder(at);
      const target = path.join(s.top, 'elsewhere');
      const real = linked === 'root' ? target : path.join(target, path.basename(work));
      for (const d of [path.join(main, 'OLD-1'), path.join(real, 'OLD-1')]) fs.mkdirSync(d, { recursive: true });
      for (const d of [main, target]) ageScratch(d, s.now - 8 * DAY);
      if (linked === 'root') fs.mkdirSync(path.dirname(work));
      link(linked === 'root' ? work : path.dirname(work), target);
      const lines: string[] = [];
      const tasks = ['OLD-1', 'CAN-1'].map((id) => ({ ...s.tasks.find((o) => o.id === id), scratchpad: main }));
      const found = T.scratchCandidates({ tasks, terminalSince: s.terminalSince, now: s.now, at, note: (l: string) => lines.push(l) });
      expect(found.map((x: { path: string }) => x.path), linked).toEqual([path.join(main, 'OLD-1')]);
      expect(lines, linked).toEqual([expect.stringMatching(/^Skipped the temp work folder .*: it, or the folder above it, is a link\.$/)]);
      T.removeScratch(found);
      expect(fs.existsSync(path.join(real, 'OLD-1')), linked).toBe(true);
    }
  });

  it('TEMP-ROOT-1: queue.json cannot be read: --scratch --apply deletes nothing and says why, also with the tasks in the archive', () => {
    const p = project();
    const s = plantScratch();
    fs.writeFileSync(path.join(p.data, 'queue-archive.json'), JSON.stringify({ tasks: s.tasks.filter((o) => o.id === 'OLD-1') }));
    for (const text of ['{"tasks": [', '{"tasks": {}}', null]) {
      if (text === null) fs.rmSync(path.join(p.data, 'queue.json'));
      else fs.writeFileSync(path.join(p.data, 'queue.json'), text);
      const r = p.cli('--scratch', '--apply');
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(/Nothing was removed: .*queue\.json cannot be read/);
      for (const n of removable) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
    }
  });

  it('through the command: dry by default, --apply removes', () => {
    const p = project();
    const s = plantScratch();
    seedQueue(p.data, {
      projects: {},
      extra: { terminal_since: s.terminalSince },
      after: (q: Record<string, any>) => {
        q.tasks.push(...s.tasks);
      },
    });
    const dry = p.cli('--scratch');
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toMatch(/done or cancelled more than 7 days ago: 7 /);
    expect(dry.out).toMatch(/Nothing was changed/);
    for (const n of removable) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
    const run = p.cli('--scratch', '--apply');
    expect(run.code, run.out).toBe(0);
    expect(run.out).toMatch(/Removed: 7/);
    for (const n of removable) expect(fs.existsSync(path.join(s.root, n)), n).toBe(false);
    for (const n of kept) expect(fs.existsSync(path.join(s.root, n)), n).toBe(true);
  });
});

describe('ravenseat tidy --idle-agents: clean agent worktrees idle for 48 h (TIDY-SCRATCH-1)', () => {
  const HOUR = 3600e3;

  /** An agent worktree under <repo>/.claude/worktrees/agent-<id> on worktree-agent-<id>, with a node_modules link. */
  const agentTree = (p: ReturnType<typeof project>, id: string) => {
    const wt = path.join(p.root, '.claude', 'worktrees', `agent-${id}`);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    p.g('worktree', 'add', '-q', wt, '-b', `worktree-agent-${id}`, 'main');
    link(path.join(wt, 'node_modules'), p.shared);
    return wt;
  };

  it('keeps one with a commit, a dirty file, a live agent or under 48 h; removes a clean idle one through the link-safe path', () => {
    const p = project();
    const old = new Date(Date.now() - 49 * HOUR);
    const idle = agentTree(p, 'a1a1');
    const committed = agentTree(p, 'b2b2');
    fs.writeFileSync(path.join(committed, 'work.txt'), 'x\n');
    p.g('-C', committed, 'add', 'work.txt');
    p.g('-C', committed, 'commit', '-q', '-m', 'work');
    const dirty = agentTree(p, 'c3c3');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'x\n');
    const live = agentTree(p, 'd4d4');
    const young = agentTree(p, 'e5e5');
    const linked = agentTree(p, 'f6f6');
    // Ignored by git (so the worktree is clean), but a link tidy never follows.
    fs.mkdirSync(path.join(p.root, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(p.root, '.git', 'info', 'exclude'), '\nextra\n');
    link(path.join(linked, 'extra'), p.shared);
    for (const wt of [idle, committed, dirty, live, linked]) ageTree(wt, old);
    ageTree(young, new Date(Date.now() - 24 * HOUR));
    // A queue worktree outside .claude/worktrees/ is never this rule's.
    const outside = p.worktree('queue-OUT-1');
    ageTree(outside, old);
    const tasks = [{ id: 'L-1', status: 'done', attempts: [{ id: 'a1', state: 'running', session_id: 'd4d4' }] }];
    const opts = p.opts({ tasks, transcriptsDir: null });

    const list = T.idleAgentWorktrees(opts);
    const by = (wt: string) => list.find((w: { path: string }) => w.path === wt);
    expect(list.map((w: { path: string }) => w.path)).not.toContain(outside);
    expect(by(idle)).toMatchObject({ removable: true, reason: null, agentId: 'a1a1' });
    expect(by(committed).reason).toBe('has commits beyond the base');
    expect(by(dirty).reason).toMatch(/uncommitted changes/);
    expect(by(live).reason).toMatch(/live agent: an attempt of L-1 has not ended/);
    expect(by(young).reason).toBe('changed within 48 h');
    expect(by(linked).removable).toBe(true);
    // Read only: nothing is gone yet.
    for (const wt of [idle, linked]) expect(fs.existsSync(wt), wt).toBe(true);

    const r = T.removeIdleAgentWorktrees(opts);
    expect(r.stopped).toBeNull();
    expect(r.removed).toEqual([
      { kind: 'agent worktree', name: idle },
      { kind: 'branch', name: 'worktree-agent-a1a1' },
    ]);
    expect(fs.existsSync(idle)).toBe(false);
    // removeWorktreeFolder: node_modules went as a link (its target survives); another link inside keeps the folder.
    expect(fs.existsSync(path.join(p.shared, 'sentinel.txt'))).toBe(true);
    expect(r.skipped.find((x: { name: string }) => x.name.startsWith(linked)).reason).toMatch(/another link inside: extra/);
    for (const wt of [committed, dirty, live, young, linked, outside]) expect(fs.existsSync(wt), wt).toBe(true);
    expect(p.branches()).not.toContain('worktree-agent-a1a1');
    // The attempt has ended: the agent is no longer live, and the worktree goes.
    const ended = [{ id: 'L-1', status: 'done', attempts: [{ id: 'a1', state: 'ended', session_id: 'd4d4' }] }];
    expect(T.idleAgentWorktrees(p.opts({ tasks: ended, transcriptsDir: null })).find((w: { path: string }) => w.path === live).removable).toBe(true);
    // An active task that points at it keeps it.
    const active = [{ id: 'A-1', status: 'running', worktree: live }];
    expect(T.idleAgentWorktrees(p.opts({ tasks: active, transcriptsDir: null })).find((w: { path: string }) => w.path === live).reason).toMatch(/active task A-1/);
  });
});

/**
 * CANCEL-BRANCH-1: a fake git for dropCancelledBranch. facts: the branch exists, is an ancestor of main, the cherry
 * text, the worktree list. Every call is recorded; a command it does not know fails (null).
 */
function fakeGit(facts: { exists?: boolean; ancestor?: boolean; cherry?: string | null; worktrees?: string | null }) {
  const calls: string[][] = [];
  const run = (args: string[]): string | null => {
    calls.push(args);
    const cmd = args[0] === '-c' ? args[2] : args[0];
    if (cmd === 'worktree') return facts.worktrees === undefined ? 'worktree /repo\nHEAD abc\nbranch refs/heads/main\n' : facts.worktrees;
    if (cmd === 'rev-parse') return facts.exists === false ? null : 'abc\n';
    if (cmd === 'merge-base') return facts.ancestor ? '' : null;
    if (cmd === 'cherry') return facts.cherry === undefined ? null : facts.cherry;
    if (cmd === 'branch') return '';
    return null;
  };
  return { run, calls, deleted: () => calls.filter((c) => c[0] === 'branch') };
}

describe('set <id> cancelled: the task branch (CANCEL-BRANCH-1)', () => {
  it('an empty branch (an ancestor of the base) with no worktree is deleted with git branch -d, in one line', () => {
    const g = fakeGit({ ancestor: true });
    const lines: string[] = [];
    const r = T.dropCancelledBranch({ branch: 'queue/C-1', base: 'main', run: g.run, log: (l: string) => lines.push(l) });
    expect(r.dropped).toBe(true);
    expect(g.deleted()).toEqual([['branch', '-d', 'queue/C-1']]);
    expect(lines).toEqual(['Deleted branch queue/C-1 (no commits ahead of main; git branch -d).']);
  });

  it('a branch whose every commit is on the base as a patch is deleted with git branch -D', () => {
    const g = fakeGit({ ancestor: false, cherry: '- 1111\n- 2222\n' });
    const r = T.dropCancelledBranch({ branch: 'queue/C-2', base: 'main', run: g.run });
    expect(r.dropped).toBe(true);
    expect(g.deleted()).toEqual([['branch', '-D', 'queue/C-2']]);
    expect(r.line).toMatch(/every commit is already on main as a patch; git branch -D/);
  });

  it('a branch with a commit the base lacks is kept, with the count; nothing is deleted', () => {
    const g = fakeGit({ ancestor: false, cherry: '- 1111\n+ 2222\n' });
    const lines: string[] = [];
    const r = T.dropCancelledBranch({ branch: 'queue/C-3', base: 'main', run: g.run, log: (l: string) => lines.push(l) });
    expect(r.dropped).toBe(false);
    expect(r.verdict).toMatchObject({ action: 'keep', unique: 1 });
    expect(g.deleted()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('a branch a worktree uses is kept even when empty; so is one whose worktrees cannot be read', () => {
    const used = fakeGit({ ancestor: true, worktrees: 'worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nHEAD abc\nbranch refs/heads/queue/C-4\n' });
    const r = T.dropCancelledBranch({ branch: 'queue/C-4', base: 'main', run: used.run });
    expect(r.dropped).toBe(false);
    expect(r.verdict.why).toBe('a worktree uses it');
    expect(used.deleted()).toEqual([]);
    const unread = fakeGit({ ancestor: true, worktrees: null });
    expect(T.dropCancelledBranch({ branch: 'queue/C-4', base: 'main', run: unread.run }).dropped).toBe(false);
    expect(unread.deleted()).toEqual([]);
  });

  it('no branch, the base itself, or a failed git cherry: nothing is deleted', () => {
    expect(T.dropCancelledBranch({ branch: 'queue/C-5', base: 'main', run: fakeGit({ exists: false }).run }).verdict.action).toBe('none');
    const base = fakeGit({ ancestor: true });
    expect(T.dropCancelledBranch({ branch: 'main', base: 'main', run: base.run }).dropped).toBe(false);
    expect(base.deleted()).toEqual([]);
    expect(T.dropCancelledBranch({ branch: 'queue/C-6', base: 'main', run: fakeGit({ cherry: null }).run }).verdict.why).toBe('git cherry failed');
  });

  // TIDY-CANCEL-SAFE-1 (review 18.12 #2 H1): cancel keeps, in one line, a branch tidy may not delete; it never refuses.
  it('a branch outside the prefix, a protected one, the main checkout one or one another open task names is kept', () => {
    const outside = fakeGit({ ancestor: true });
    const lines: string[] = [];
    const r = T.dropCancelledBranch({ branch: 'feature/login', base: 'main', run: outside.run, log: (l: string) => lines.push(l) });
    expect(r).toMatchObject({ dropped: false, kept: 'outside the queue prefix queue/' });
    expect(lines).toEqual(['Kept branch feature/login: outside the queue prefix queue/, so cancel does not delete it.']);
    expect(outside.deleted()).toEqual([]);

    const prot = fakeGit({ ancestor: true });
    expect(T.dropCancelledBranch({ branch: 'queue/release', base: 'main', run: prot.run, exclude: ['queue/release'] }).kept).toBe('a protected branch');
    expect(T.dropCancelledBranch({ branch: 'queue/prod', base: 'main', run: prot.run, production: 'queue/prod' }).kept).toBe('a protected branch');
    expect(prot.deleted()).toEqual([]);

    const mainCo = fakeGit({ ancestor: true, worktrees: 'worktree /repo\nHEAD abc\nbranch refs/heads/queue/C-8\n' });
    expect(T.dropCancelledBranch({ branch: 'queue/C-8', base: 'main', run: mainCo.run }).kept).toBe('a protected branch');
    expect(mainCo.deleted()).toEqual([]);

    const shared = fakeGit({ ancestor: true });
    const tasks = [
      { id: 'C-7', status: 'cancelled', branch: 'queue/C-7' },
      { id: 'W-1', status: 'waiting', branch: 'queue/C-7' },
    ];
    expect(T.dropCancelledBranch({ branch: 'queue/C-7', base: 'main', run: shared.run, tasks, selfId: 'C-7' }).kept).toBe('task W-1 (waiting) uses it');
    expect(shared.deleted()).toEqual([]);
    // A done task that names it does not keep it; the task itself does not either.
    const free = fakeGit({ ancestor: true });
    const doneOnly = [{ id: 'C-7', status: 'cancelled' }, { id: 'D-1', status: 'done', branch: 'queue/C-7' }];
    expect(T.dropCancelledBranch({ branch: 'queue/C-7', base: 'main', run: free.run, tasks: doneOnly, selfId: 'C-7' }).dropped).toBe(true);
  });

  // M15 (review 18.12): a detached worktree on a commit of the branch the base lacks holds the branch; one on a commit
  // the base has (or on another branch's commit) does not.
  it('M15: a detached worktree on the branch commits keeps the branch, so the caller says Left behind', () => {
    const list = 'worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /wt\nHEAD d1d1\ndetached\n';
    const fake = (headOnBranch: boolean, headOnBase: boolean) => {
      const g = fakeGit({ ancestor: false, cherry: '- 1111\n', worktrees: list });
      const run = (args: string[]) => {
        if (args[0] === 'merge-base' && args[2] === 'd1d1') return (args[3] === 'main' ? headOnBase : headOnBranch) ? '' : null;
        if (args[0] === 'merge-base') return null;
        return g.run(args);
      };
      return { run, g };
    };
    const held = fake(true, false);
    const r = T.dropCancelledBranch({ branch: 'queue/C-10', base: 'main', run: held.run });
    expect(r.dropped).toBe(false);
    expect(r.kept).toBeUndefined();
    expect(r.verdict.why).toBe('a worktree uses it');
    expect(held.g.deleted()).toEqual([]);
    // On a commit the base already has, or not on the branch at all: the worktree loses nothing, the branch goes.
    for (const [onBranch, onBase] of [[true, true], [false, false]]) {
      const free = fake(onBranch, onBase);
      expect(T.dropCancelledBranch({ branch: 'queue/C-10', base: 'main', run: free.run }).dropped).toBe(true);
    }
  });

  it('M3: -D only while the branch is at the tip the verdict judged', () => {
    const g = fakeGit({ ancestor: false, cherry: '- 1111\n' });
    let n = 0;
    const moving = (args: string[]) => (args[0] === 'rev-parse' ? `tip${(n += 1)}\n` : g.run(args));
    const r = T.dropCancelledBranch({ branch: 'queue/C-9', base: 'main', run: moving });
    expect(r.dropped).toBe(false);
    expect(r.verdict.why).toBe('the branch moved during the check');
    expect(g.deleted()).toEqual([]);
  });

  it('branchKeepReason and forceDeleteAtTip', () => {
    const keep = new Set(['main']);
    expect(T.branchKeepReason('queue/A-1', { keep })).toBeNull();
    expect(T.branchKeepReason('queue/', { keep })).toBe('outside the queue prefix queue/');
    expect(T.branchKeepReason('main', { keep })).toBe('a protected branch');
    expect(T.branchKeepReason('hand', { keep, anyPrefix: true })).toBeNull();
    expect(T.branchKeepReason('queue/A-1', { checkedOut: new Set(['queue/A-1']) })).toBe('a worktree has it checked out');
    expect(T.branchKeepReason('queue/A-1', { tasks: [{ id: 'A-1', status: 'review' }] })).toBe('task A-1 (review) uses it');
    expect(T.branchKeepReason('queue/A-1', { tasks: [{ id: 'A-1', status: 'review' }], selfId: 'A-1' })).toBeNull();
    expect(T.branchKeepReason('queue/x', { tasks: [{ id: 'B', status: 'running', cloud: { branch: 'queue/x' } }] })).toBe('task B (running) uses it');
    const calls: string[][] = [];
    const git = (args: string[]) => (calls.push(args), args[0] === 'rev-parse' ? { ok: true, out: 'new', error: '' } : { ok: true, out: '', error: '' });
    expect(T.forceDeleteAtTip(git, 'queue/A', 'old')).toMatchObject({ ok: false, error: 'the branch moved after the scan' });
    expect(T.forceDeleteAtTip(git, 'queue/A', null).ok).toBe(false);
    expect(calls.filter((c) => c[0] === 'branch')).toEqual([]);
    expect(T.forceDeleteAtTip(git, 'queue/A', 'new').ok).toBe(true);
    expect(calls.filter((c) => c[0] === 'branch')).toEqual([['branch', '-D', 'queue/A']]);
  });

  it('cherryCounts, statusPath and isDataOrLogPath', () => {
    expect(T.cherryCounts('- a\n+ b\n\n')).toEqual({ ahead: 2, unique: 1 });
    expect(T.cherryCounts('')).toEqual({ ahead: 0, unique: 0 });
    expect(T.statusPath('?? logs/run.txt')).toBe('logs/run.txt');
    expect(T.statusPath('R  old.txt -> new.log')).toBe('new.log');
    expect(T.isDataOrLogPath('logs/run.txt')).toBe(true);
    expect(T.isDataOrLogPath('out/trace.jsonl')).toBe(true);
    expect(T.isDataOrLogPath('scripts/.queue/times.json', 'scripts/.queue')).toBe(true);
    expect(T.isDataOrLogPath('src/app.ts', 'scripts/.queue')).toBe(false);
    expect(T.isDataOrLogPath('catalog.ts')).toBe(false);
  });
});

describe('ravenseat tidy: branches of done and cancelled tasks (CANCEL-BRANCH-1)', () => {
  it('a cherry-picked branch goes with -D, one with a unique commit stays and is listed; a data-only worktree is named', () => {
    const p = project();
    const onBranch = (name: string, file: string) => {
      p.g('checkout', '-q', '-b', name, 'main');
      fs.writeFileSync(path.join(p.root, file), `${file}\n`);
      p.g('add', file);
      p.g('commit', '-q', '-m', file);
      p.g('checkout', '-q', 'main');
    };
    onBranch('queue/C-1', 'picked.txt');
    // -x: a new message, so the copy never gets the same hash as the original (same second, same parent).
    p.g('cherry-pick', '-x', 'queue/C-1');
    onBranch('queue/C-2', 'unique.txt');
    // A merged queue worktree whose only change is a log file.
    const logOnly = p.worktree('queue-D-1');
    fs.writeFileSync(path.join(logOnly, 'run.log'), 'x\n');
    const stateTasks = [
      { id: 'C-1', status: 'cancelled', branch: 'queue/C-1' },
      { id: 'C-2', status: 'done', branch: 'queue/C-2' },
    ];

    const picture = T.scan(p.opts({ stateTasks, finished: true }));
    expect(picture.branches.find((b: { name: string }) => b.name === 'queue/C-1')).toMatchObject({ force: true });
    expect(picture.finishedKept).toEqual([{ name: 'queue/C-2', task: 'C-2', status: 'done', unique: 1 }]);
    const wt = picture.worktrees.find((w: { path: string }) => w.path.toLowerCase() === logOnly.toLowerCase());
    expect(wt.reason).toBe('uncommitted changes (1), only data or log files');
    // Without finished, the cherry-picked branch is not touched (the merge sweep's scan).
    expect(T.scan(p.opts({ stateTasks })).branches.map((b: { name: string }) => b.name)).not.toContain('queue/C-1');

    const r = T.execute(p.opts({ stateTasks, finished: true }));
    expect(r.removed).toContainEqual({ kind: 'branch', name: 'queue/C-1' });
    expect(p.branches()).not.toContain('queue/C-1');
    expect(p.branches()).toContain('queue/C-2');
  });

  it('TIDY-CANCEL-SAFE-1: a finished branch another open task names, or a protected one, stays', () => {
    const p = project();
    for (const name of ['queue/C-3', 'queue/C-4']) p.g('branch', name, 'main');
    const stateTasks = [
      { id: 'C-3', status: 'cancelled', branch: 'queue/C-3' },
      { id: 'C-4', status: 'cancelled', branch: 'queue/C-4' },
    ];
    const tasks = [{ id: 'W-1', status: 'waiting', branch: 'queue/C-3' }];
    const r = T.execute(p.opts({ stateTasks, tasks, finished: true, exclude: ['queue/C-4'] }));
    expect(r.removed.filter((x: { kind: string }) => x.kind === 'branch')).toEqual([]);
    expect(p.branches()).toEqual(expect.arrayContaining(['queue/C-3', 'queue/C-4']));
  });
});

// KS-S58 (review rest of KS-S56): the finished-branch scan rules, dataOnly's negatives, the listing, and the cancel caller.
describe('ravenseat tidy: review rest of CANCEL-BRANCH-1 (KS-S58)', () => {
  /** A branch off main with one commit of its own file, main checked out again. */
  const onBranch = (p: ReturnType<typeof project>, name: string, file: string) => {
    p.g('checkout', '-q', '-b', name, 'main');
    fs.writeFileSync(path.join(p.root, file), `${file}\n`);
    p.g('add', file);
    p.g('commit', '-q', '-m', file);
    p.g('checkout', '-q', 'main');
  };
  const names = (list: { name: string }[]) => list.map((b) => b.name);

  it('tests#2 L1: scan keeps a finished branch a worktree has checked out, or one an active task names, out of both lists', () => {
    const p = project();
    // Both are cherry-picked onto main, so without the rule they would go with -D.
    onBranch(p, 'queue/C-5', 'c5.txt');
    p.g('cherry-pick', '-x', 'queue/C-5');
    onBranch(p, 'queue/C-6', 'c6.txt');
    p.g('cherry-pick', '-x', 'queue/C-6');
    onBranch(p, 'queue/C-7', 'c7.txt');
    p.g('cherry-pick', '-x', 'queue/C-7');
    p.g('worktree', 'add', '-q', path.join(p.wts, 'wt-c5'), 'queue/C-5');
    const stateTasks = ['C-5', 'C-6', 'C-7'].map((id) => ({ id, status: 'cancelled', branch: `queue/${id}` }));
    const tasks = [{ id: 'R-1', status: 'running', branch: 'queue/C-6' }];
    const picture = T.scan(p.opts({ stateTasks, tasks, finished: true }));
    expect(names(picture.branches)).not.toContain('queue/C-5');
    expect(names(picture.branches)).not.toContain('queue/C-6');
    expect(names(picture.finishedKept)).toEqual([]);
    // The control: the same shape with no worktree and no active task goes.
    expect(picture.branches.find((b: { name: string }) => b.name === 'queue/C-7')).toMatchObject({ force: true });
  });

  it('tests#2 L3: dataOnly is false for a worktree with a code change beside the log, and for an unmerged one', () => {
    const p = project();
    const mixed = p.worktree('queue-D-2');
    fs.writeFileSync(path.join(mixed, 'run.log'), 'x\n');
    fs.writeFileSync(path.join(mixed, 'app.ts'), 'x\n');
    const unmerged = p.worktree('queue-D-3', { merged: false });
    fs.writeFileSync(path.join(unmerged, 'run.log'), 'x\n');
    const picture = T.scan(p.opts());
    const find = (wt: string) => picture.worktrees.find((w: { path: string }) => w.path.toLowerCase() === wt.toLowerCase());
    expect(find(mixed).dataOnly).toBe(false);
    expect(find(mixed).reason).toBe('uncommitted changes (2)');
    expect(find(unmerged).dataOnly).toBe(false);
    expect(find(unmerged).reason).not.toMatch(/only data or log files/);
  });

  it('tests#2 L2: the tidy listing names a -D branch with its why, and the kept branches with status and count', () => {
    const p = project();
    onBranch(p, 'queue/C-1', 'picked.txt');
    p.g('cherry-pick', '-x', 'queue/C-1');
    onBranch(p, 'queue/C-2', 'unique.txt');
    seedQueue(p.data, {
      projects: {},
      after: (q) => {
        q.tasks.push({ id: 'C-1', title: 'c1', status: 'cancelled', branch: 'queue/C-1' });
        q.tasks.push({ id: 'C-2', title: 'c2', status: 'done', branch: 'queue/C-2' });
      },
    });
    const r = p.cli();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/^ {2}queue\/C-1 \(cancelled task C-1: .+; git branch -D\)$/m);
    expect(r.out).toContain('Branches of done or cancelled tasks with commits main lacks (kept, the owner decides): 1');
    expect(r.out).toMatch(/^ {2}queue\/C-2: done, unmerged commits: 1$/m);
    expect(p.branches()).toEqual(expect.arrayContaining(['queue/C-1', 'queue/C-2']));
  });
});

// KS-S58 (review rest of KS-S56, tests#2 M1): `set <id> cancelled` at its caller deletes a branch main holds as a patch.
describe('set <id> cancelled through the CLI (CANCEL-BRANCH-1 caller)', () => {
  registerTempCleanup();
  it('a cancelled task whose branch is cherry-picked onto main loses the branch, with one line; one with its own work keeps it', () => {
    const p = qaProject([
      qaTask('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() }),
      qaTask('B', { status: 'running', branch: 'queue/B', started: new Date().toISOString() }),
    ]);
    p.branch('A');
    p.g(['cherry-pick', '-x', 'queue/A']);
    p.branch('B');
    const a = p.run(['set', 'A', 'cancelled']);
    expect(a.code, a.error).toBe(0);
    expect(a.out).toMatch(/Deleted branch queue\/A \(.+; git branch -D\)\./);
    expect(p.g(['branch', '--list', 'queue/A'])).toBe('');
    const b = p.run(['set', 'B', 'cancelled']);
    expect(b.out).toMatch(/Left behind: branch queue\/B with 1 commit/);
    expect(p.g(['branch', '--list', 'queue/B'])).toContain('queue/B');
  });
});
