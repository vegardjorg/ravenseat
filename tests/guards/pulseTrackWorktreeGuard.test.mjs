// Gate (cicd-RV38, from the KS-S22 review, security L2): a pulse-check started from a track worktree must write no
// autonomy state and start no spawn. Its three autonomy steps (auto receive, auto defer, auto hold in plugin/scripts/
// orchestrator/cli/pulseCheck.mjs) each ask fromTrackWorktree() before they take auto-transitions.lock or spawn the
// queue command (that command runs with cwd MAIN_TREE, so its own track check never sees the caller). Before, no test
// held the guard, and it read only the branch name: a track agent that detached its branch at handover passed it.
// SPLIT-PULSE-2: the executors moved to cli/pulse/act.mjs; the source check reads there (or pulseCheck.mjs).
//
// Pure: the verdict (lib/autonomy.js trackWorktreeVerdict) on given git answers, and the source order in cli/pulse/act.mjs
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

// SPLIT-PULSE-2: the executors live in cli/pulse/act.mjs (the pulse's every write); a step is looked up in act.mjs
// first, then in pulseCheck.mjs, so moving one back and forth keeps it held. The body runs to the top-level `}` that
// closes the function (an `export function` too).
// BATCH-AUTO-PACK-1: autoPack (cli/batch.mjs) writes for the pulse step autoPackStep and for fill, so it is read too.
const SOURCES = ['plugin/scripts/orchestrator/cli/pulse/act.mjs', 'plugin/scripts/orchestrator/cli/pulseCheck.mjs', 'plugin/scripts/orchestrator/cli/batch.mjs'].map((f) => ({
  file: f,
  src: fs.readFileSync(path.join(REPO, f), 'utf8'),
}));

/** The source of top-level function `name` (from `function name(` to its closing `}` at column 0), or null. */
function bodyOf(name) {
  for (const { src } of SOURCES) {
    const at = src.indexOf(`\nfunction ${name}(`) >= 0 ? src.indexOf(`\nfunction ${name}(`) : src.indexOf(`\nexport function ${name}(`);
    if (at < 0) continue;
    const end = src.indexOf('\n}\n', at + 1);
    return src.slice(at, end > 0 ? end + 2 : undefined);
  }
  return null;
}

test('each autonomy step asks fromTrackWorktree() before its lock and its spawn', () => {
  for (const name of ['autoReceiveStep', 'autoDeferStep', 'autoFixStep', 'autoHoldStep', 'autoReentryStep']) {
    const body = bodyOf(name);
    assert.ok(body, `${name} is in cli/pulse/act.mjs or cli/pulseCheck.mjs`);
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

// SPLIT-PULSE-1 review (security L2): the other writes in act.mjs that a track worktree must not make are held too:
// runItems marks RUN lines said (PR.runItems), autoOneStep starts the auto merge run (startAutoRun) and
// autoReceiveEndStep ends an auto receive under auto-transitions.lock.
test('the other track-sensitive writes in cli/pulse/act.mjs ask fromTrackWorktree() before they write', () => {
  // PL-FINDING-211: startAutoRun itself asks too, so the batch path of autoBatchStep (no guard of its own) is held.
  // PULSE-SELF-1: the sweep of `orchestrator pulse`; its first write is the sleep marker, its fixes come after it.
  const cases = { pulseSweep: 'sleepLine(readQueue()', runItems: 'PR.runItems(', autoOneStep: 'startAutoRun(', autoReceiveEndStep: 'AU.takeLock(', startAutoRun: 'BM.writeAutoMemory(', autoPackStep: 'autoPack(', autoPack: 'withLock(' };
  for (const [name, write] of Object.entries(cases)) {
    const body = bodyOf(name);
    assert.ok(body, `${name} is in cli/pulse/act.mjs or cli/pulseCheck.mjs`);
    const iGuard = body.indexOf('fromTrackWorktree()) return');
    const iWrite = body.indexOf(write);
    assert.ok(iGuard > 0, `${name} asks fromTrackWorktree()`);
    assert.ok(iWrite > iGuard, `${name}: the guard comes before ${write}`);
  }
});
