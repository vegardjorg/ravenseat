// Gate (cicd-RV38, from the KS-S22 review, security L2): a pulse-check started from a track worktree must write no
// autonomy state and start no spawn. Its three autonomy steps (auto receive, auto defer, auto hold in plugin/scripts/
// orchestrator/cli/pulseCheck.mjs) each ask fromTrackWorktree() before they take auto-transitions.lock or spawn the
// queue command (that command runs with cwd MAIN_TREE, so its own track check never sees the caller). Before, no test
// held the guard, and it read only the branch name: a track agent that detached its branch at handover passed it.
//
// Pure: the verdict (lib/autonomy.js trackWorktreeVerdict) on given git answers, and the source order in pulseCheck.mjs
// (no git, no process). Run: node --test tests/guards/pulseTrackWorktreeGuard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AU = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/autonomy.js'));

test('a track branch is a track worktree', () => {
  assert.equal(AU.trackWorktreeVerdict({ trackBranch: 'queue/T-1', head: 'queue/T-1' }), true);
});

test('a detached HEAD in a linked worktree is a track worktree (the branch was detached at handover)', () => {
  const v = AU.trackWorktreeVerdict({
    head: 'HEAD',
    gitDir: '/repo/.git/worktrees/agent-1',
    commonDir: '/repo/.git',
    cwd: '/repo/.claude/worktrees/agent-1',
    caseless: false,
  });
  assert.equal(v, true);
});

test('the main tree is no track worktree: on a branch, and also detached', () => {
  assert.equal(AU.trackWorktreeVerdict({ head: 'main', gitDir: '.git', commonDir: '.git', cwd: '/repo' }), false);
  assert.equal(AU.trackWorktreeVerdict({ head: 'HEAD', gitDir: '.git', commonDir: '.git', cwd: '/repo', caseless: false }), false);
  // Windows: the same folder in another case is the same folder.
  assert.equal(AU.trackWorktreeVerdict({ head: 'HEAD', gitDir: 'C:/Repo/.git', commonDir: 'c:/repo/.git', cwd: 'C:/Repo', caseless: true }), false);
});

test('a linked worktree on a non-track branch (an owner worktree) is no track worktree', () => {
  assert.equal(AU.trackWorktreeVerdict({ head: 'feat/x', gitDir: '/repo/.git/worktrees/x', commonDir: '/repo/.git', cwd: '/x' }), false);
});

test('missing git answers (not a git tree) are no track worktree', () => {
  assert.equal(AU.trackWorktreeVerdict({ head: 'HEAD' }), false);
  assert.equal(AU.trackWorktreeVerdict(), false);
});

test('each autonomy step in pulseCheck.mjs asks fromTrackWorktree() before its lock and its spawn', () => {
  const src = fs.readFileSync(path.join(REPO, 'plugin/scripts/orchestrator/cli/pulseCheck.mjs'), 'utf8');
  for (const name of ['autoReceiveStep', 'autoDeferStep', 'autoFixStep', 'autoHoldStep', 'autoReentryStep']) {
    const at = src.indexOf(`function ${name}(`);
    assert.ok(at > 0, `${name} is in pulseCheck.mjs`);
    const next = src.indexOf('\nfunction ', at + 1);
    const body = src.slice(at, next > 0 ? next : undefined);
    const iGuard = body.indexOf('if (fromTrackWorktree()) return');
    // Every lock of the step comes after the guard, not only the first one.
    assert.ok(!body.slice(0, Math.max(iGuard, 0)).includes('AU.takeLock('), `${name}: no lock before the guard`);
    const iLock = body.indexOf('AU.takeLock(');
    const spawns = [body.indexOf('spawnSync('), body.indexOf('startRun('), body.indexOf('spawn(')].filter((i) => i >= 0);
    assert.ok(iGuard > 0, `${name} asks fromTrackWorktree()`);
    assert.ok(iLock > iGuard, `${name}: the guard comes before AU.takeLock`);
    for (const i of spawns) assert.ok(i > iGuard, `${name}: the guard comes before its spawn`);
  }
});
