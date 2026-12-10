// Gate GATE-1: a path built from os.tmpdir() (or any base that is not canonical) and compared with the paths
// `git worktree list` prints must be compared in canonical form (fs.realpathSync.native), because git prints the long,
// resolved path while os.tmpdir() can be an 8.3 short name (C:\Users\RUNNER~1 on the Windows CI runner). A miss leaves
// git's record of a removed copy behind, and every later `git worktree add` on that path fails.
// Seen in CI-08a9c23 (plugin/scripts/orchestrator/lib/gateClean.js:497, removeCopy step 4).
//
// The reproduction does not need 8.3 names (they can be off on a volume): a junction (Windows) or a directory symlink
// (elsewhere) gives the same shape, a base whose realpath differs from its spelling, and fs.realpathSync.native resolves
// both the same way. git is faked, so the check is fast, has no network and needs no git repo.
//
// Run: node --test tests/guards/worktreeCanonicalPath.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// GATE1_MODULE points the check at another copy of gateClean.js, only for the red-first run on the code before the fix.
const gateClean = require(process.env.GATE1_MODULE || '../../plugin/scripts/orchestrator/lib/gateClean.js');

const NAME = '4242-0123abcd-abc123'; // the shape gateClean.parseName accepts
const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/** A real folder and a link to it: `alias` plays the short 8.3 spelling, `real` the long one git prints. */
function aliasedBase(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gate1-')));
  t.after(() => {
    try {
      fs.unlinkSync(path.join(root, 'alias'));
    } catch {
      try {
        fs.rmdirSync(path.join(root, 'alias'));
      } catch {
        // already gone
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const real = path.join(root, 'real-long-name');
  const alias = path.join(root, 'alias');
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(norm(fs.realpathSync.native(alias)), norm(alias), 'the alias must resolve to another spelling');
  return { real, alias };
}

/** A fake git that lists `listed` as worktrees and records every `worktree remove`. */
function fakeGit(listed) {
  const removed = [];
  const runGit = (args) => {
    const i = args.indexOf('worktree');
    if (args[i + 1] === 'list') return { status: 0, stdout: listed.map((p) => `worktree ${p}\nHEAD 0123abcd\ndetached\n`).join('\n') };
    if (args[i + 1] === 'remove') {
      removed.push(args[args.length - 1]);
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  return { runGit, removed };
}

test('removeCopy drops git\'s record by its long path when base is a short alias (folder still there)', (t) => {
  const { real, alias } = aliasedBase(t);
  fs.mkdirSync(path.join(alias, NAME));
  fs.writeFileSync(path.join(alias, NAME, 'file.txt'), 'x');
  const git = fakeGit([path.join(real, NAME)]);
  const r = gateClean.removeCopy({ base: alias, name: NAME, gitCwd: real, runGit: git.runGit });
  assert.equal(r.removed, true, r.reason);
  assert.ok(
    git.removed.some((p) => norm(p) === norm(path.join(real, NAME))),
    `git's record ${path.join(real, NAME)} was never removed (removals: ${JSON.stringify(git.removed)})`,
  );
});

test('removeCopy drops git\'s record by its long path when the folder is already gone', (t) => {
  const { real, alias } = aliasedBase(t);
  const git = fakeGit([path.join(real, NAME)]);
  const r = gateClean.removeCopy({ base: alias, name: NAME, gitCwd: real, runGit: git.runGit });
  assert.equal(r.removed, true, r.reason);
  assert.ok(
    git.removed.some((p) => norm(p) === norm(path.join(real, NAME))),
    `git's record ${path.join(real, NAME)} was never removed (removals: ${JSON.stringify(git.removed)})`,
  );
});

test('removeCopy never removes a record that is not this copy', (t) => {
  const { real, alias } = aliasedBase(t);
  const other = path.join(real, '4242-0123abcd-zzz999');
  const git = fakeGit([other]);
  gateClean.removeCopy({ base: alias, name: NAME, gitCwd: real, runGit: git.runGit });
  assert.deepEqual(git.removed, []);
});

// The same class one step further on: sweep's pass over git's list compares the listed (long) path with `base` (maybe
// short) through isUnder, so a stale record under an aliased base is never pruned (gateClean.js sweep, the isUnder
// call). Reported as a finding, not fixed here (the track does not own gateClean.js); todo until that fix lands, then
// drop the todo flag so it guards that site too.
test('sweep prunes a stale record by its long path when base is a short alias', { todo: 'finding: sweep compares git paths with a non-canonical base' }, (t) => {
  const { real, alias } = aliasedBase(t);
  const git = fakeGit([path.join(real, NAME)]);
  gateClean.sweep({ base: alias, gitCwd: real, runGit: git.runGit, alive: () => false });
  assert.ok(git.removed.some((p) => norm(p) === norm(path.join(real, NAME))), `removals: ${JSON.stringify(git.removed)}`);
});
